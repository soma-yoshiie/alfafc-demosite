"use client";

// 練習メニューの 3D（specs/board-drill-3d.md §3）。図の 1 場面を読んで、組（1 つのボールに関わる人たち）ごとに動かす。
// 見るだけで、図は変えない。three.js を含む重い部品なので、DrillEditor.tsx から next/dynamic で読み込む
// （読み取りの lib/drill3d.ts も、ここからだけ使う）。
// 窓・再生の帯・見方の欄の 3 つを返す。並べる器（.spbody）は、呼ぶ側にある。

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { drillSceneCount, type DrillDoc } from "@/lib/types";
import { planDrill, readDrill, sceneOfDrill, type DrillPlan, type DrillView, type GroupPlan } from "@/lib/drill3d";
import type { Sp3dQuality } from "@/lib/setPiece3d";
import type { Vec3 } from "@/lib/sp3d/motionPlan";
import { chasesBall, OPEN_PLAY_CAMERAS, openPose } from "@/lib/sp3d/openCamera";
import type { ClipData } from "@/lib/sp3d/pose";
import { NoViewer } from "./setpiece/Guard3D";
import { PlayButton } from "./setpiece/SpStrip";
import { useOpenCamera } from "./setpiece/useOpenCamera";
import ViewPanel from "./setpiece/ViewPanel";
import { useEnvTextures, useMotions, usePlayerAssets, useStadiumAsset, type Asset } from "./sp3d/assets";
import BallView from "./sp3d/BallView";
import DrillProps from "./sp3d/DrillProps";
import FarTags, { BALL_TAG, type TagCrew } from "./sp3d/FarTags";
import { canDraw3d } from "./sp3d/matchLight";
import MatchScene, { type Ground, type ScenePlay } from "./sp3d/MatchScene";
import PlayerCrowd, { type BallHandPosition } from "./sp3d/PlayerCrowd";
import type { PlayerAssets } from "./sp3d/playerModel";
import { crowdPlayer, FallbackPlayers } from "./sp3d/players";
import Scrub from "./sp3d/Scrub";
import Viewer3D, { focusWorldPoint, useViewer } from "./sp3d/Viewer3D";

/** 始めから再生するとき、全員の姿勢が出来るまで待つ限り（秒） */
const HOLD_S = 1.6;
const NOTHING: DrillPlan = { groups: [], waiting: [], from: 0, end: 0 };

/** 組の時刻。全部の組が、同じ時計で動く（助走の短い組は、始まるまで立って待つ） */
const clockOf =
  ({ plan }: GroupPlan, now: () => number) =>
  () =>
    Math.min(plan.end, Math.max(-plan.leadIn, now()));

/** 再生の時計（3D の秒）。いちばん早い助走の始まり（from）から、いちばん遅い終わり（end）まで */
function useClock(plan: DrillPlan, calm: boolean, invalidateRef: RefObject<(() => void) | null>, posed: () => boolean) {
  const [isPlaying, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const at = useRef(plan.from);
  const latest = useRef({ plan, speed, posed });
  latest.current = { plan, speed, posed };
  // 図や場面が替わったら、始めに戻して止める
  useEffect(() => {
    at.current = plan.from;
    setPlaying(false);
    invalidateRef.current?.();
  }, [plan, invalidateRef]);
  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let last = performance.now();
    let held = 0;
    const step = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const { plan: p, speed: rate, posed: ready } = latest.current;
      if (at.current <= p.from && held < HOLD_S && !ready()) held += dt;
      else at.current = Math.min(p.end, at.current + dt * rate);
      invalidateRef.current?.();
      if (at.current >= p.end) setPlaying(false);
      else raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, invalidateRef]);
  const now = useCallback(() => at.current, []);
  const seek = (t: number) => {
    setPlaying(false);
    at.current = t;
    invalidateRef.current?.();
  };
  const toggle = () => {
    const over = at.current >= plan.end - 0.01;
    // 「視差効果を減らす」の設定では、動かさずに、終わった形と始めの形を行き来する
    if (calm) return seek(over ? plan.from : plan.end);
    if (!isPlaying && over) seek(plan.from);
    setPlaying(!isPlaying);
  };
  return { isPlaying, speed, setSpeed, now, seek, toggle };
}

interface CrewProps {
  part: GroupPlan;
  /** 選手の見た目と、選手とボールのいる所を書く先 */
  crew: TagCrew;
  now: () => number;
  clips: ReadonlyMap<string, ClipData>;
  assets: Asset<PlayerAssets>;
  quality: Sp3dQuality;
  reducedMotion: boolean;
  readyRef: RefObject<boolean>;
  onFocus: (id: string, e: { stopPropagation: () => void }) => void;
}

/** 組 1 つ：選手たちと、使っているボール */
function Crew({ part, crew: { players, places, ball }, now, clips, assets, quality, reducedMotion, readyRef, onFocus }: CrewProps) {
  const { group, plan } = part;
  const { frame } = group;
  const getTime = useMemo(() => clockOf(part, now), [part, now]);
  const handRef = useRef<BallHandPosition>({ active: false, weight: 0, x: 0, y: 0, z: 0 });
  return (
    <>
      {assets.data && (
        <PlayerCrowd
          assets={assets.data}
          clips={clips}
          plan={plan}
          frame={frame}
          players={players}
          getTime={getTime}
          quality={quality}
          onFocus={onFocus}
          reducedMotion={reducedMotion}
          ballHandRef={handRef}
          places={places}
          readyRef={readyRef}
        />
      )}
      {assets.failed && <FallbackPlayers plan={plan} frame={frame} players={players} getTime={getTime} places={places} onFocus={onFocus} />}
      {ball && (
        <BallView
          plan={plan}
          frame={frame}
          getTime={getTime}
          handRef={handRef}
          positionRef={ball}
          quality={quality}
          onFocus={(e) => onFocus(BALL_TAG, e)}
        />
      )}
    </>
  );
}

interface Drill3DProps {
  doc: DrillDoc;
  scene: number;
  /** PC。右の列に、見方をいつも出す */
  wide: boolean;
}

export default function Drill3D(props: Drill3DProps) {
  const [drawable] = useState(canDraw3d);
  if (drawable) return <Stage {...props} />;
  return (
    <div className="spstage">
      <NoViewer>この端末では、3D を表示できません。「2D に戻る」を押して、図で見てください。</NoViewer>
    </div>
  );
}

function Stage({ doc, scene, wide }: Drill3DProps) {
  const viewer = useViewer();
  const { controlsRef, invalidateRef, reducedMotion, quality } = viewer;
  const playerAsset = usePlayerAssets(quality);
  const motions = useMotions();
  const env = useEnvTextures(quality);
  const stadium = useStadiumAsset(quality);
  const [sceneReady, setSceneReady] = useState(false);
  const onSceneReady = useCallback(() => setSceneReady(true), []);

  const { pitchType, items, lines } = doc;
  const count = drillSceneCount(doc);
  const views = useMemo((): DrillView[] => Array.from({ length: count }, (_, k) => readDrill({ pitchType, items, lines }, k)), [pitchType, items, lines, count]);
  const view = views[Math.min(scene, count - 1)];
  const plan = useMemo(() => (motions ? planDrill(view, motions) : NOTHING), [view, motions]);

  const ready = useRef<RefObject<boolean>[]>([]);
  const readyOf = (i: number) => (ready.current[i] ??= { current: true });
  const clock = useClock(plan, reducedMotion, invalidateRef, () => ready.current.every((r) => r.current));
  const { now } = clock;
  const { from } = plan;
  const shownTime = useCallback(() => now() - from, [now, from]);
  const plays = useMemo(
    (): ScenePlay[] => plan.groups.filter((g) => g.group.ball).map((g) => ({ plan: g.plan, getTime: clockOf(g, now), lengthM: g.group.dims.pitchLengthM, ends: g.group.goals })),
    [plan, now]
  );
  // 場面を替えても、ゴールが同じ所なら、コートは作り直さない
  const { court } = view;
  const goals = JSON.stringify(view.goals);
  const ground = useMemo((): Ground => ({ lines: court.lines, stripeM: 4, goals: JSON.parse(goals) }), [court.lines, goals]);

  /* ボール：追うのは、最初の組の物 */
  const balls = useRef<RefObject<Vec3>[]>([]);
  const ballOf = (i: number) => (balls.current[i] ??= { current: { x: 0, y: 0.11, z: 0 } });
  const first = view.groups.findIndex((g) => g.ball);
  const crews = useMemo(
    () =>
      plan.groups.map(({ group }, i): TagCrew => ({
        players: group.people.map((p, k) => crowdPlayer(p.id, p.kit, p.label, k)),
        places: new Map(),
        ball: group.ball ? ballOf(i) : undefined,
      })),
    [plan]
  );

  const scenery = useMemo(() => sceneOfDrill(views, plan.groups[first]), [views, plan, first]);
  const poseKey = motions && views;
  const camera = useOpenCamera((id) => chasesBall(scenery, id), poseKey);
  // ボールのまわりを映す視点のまま、ボールの無い場面へ替えたら、全員が入る所に決め直す
  const lost = camera.close && first < 0;
  useEffect(() => {
    if (lost) camera.pick(camera.preset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);
  const [helpOpen, setHelpOpen] = useState(false);
  /** ダブルクリックした人か、ボールを、真ん中に見る */
  const lookAt = (id: string, e: { stopPropagation: () => void }, i: number) => {
    e.stopPropagation();
    const { places, ball } = crews[i];
    const at = id === BALL_TAG ? ball?.current : places.get(id);
    if (!at || !controlsRef.current) return;
    focusWorldPoint(controlsRef.current, at.x, 1, at.z, !reducedMotion);
    invalidateRef.current?.();
  };

  const intent = doc.sceneIntents?.[scene]?.trim();
  const still = "ラン・パス・ドリブルを描くと動きます";
  return (
    <>
      <div className="spstage">
        <Viewer3D
          viewer={viewer}
          preset={camera.preset}
          resetNonce={camera.resetNonce}
          onReset={camera.reset}
          poseOf={(id, win) => openPose(id, scenery, win, camera.close && first >= 0 ? ballOf(first).current : undefined)}
          poseKey={poseKey}
          follow={camera.follow && first >= 0}
          chase={camera.follow && first >= 0}
          watch={() => ballOf(Math.max(0, first)).current}
          focus={() => (first < 0 ? null : ballOf(first).current)}
          ready={sceneReady && motions !== null && (playerAsset.data !== null || playerAsset.failed)}
          helpOpen={helpOpen && !wide}
          onCloseHelp={() => setHelpOpen(false)}
          canEdit={false}
          court={court.dims}
          below={view.moves && <Scrub total={plan.end - from} getTime={shownTime} onSeek={(t) => clock.seek(t + from)} />}
        >
          <MatchScene dims={court.dims} ground={ground} quality={quality} env={env} stadium={stadium} plays={plays} onReady={onSceneReady} />
          <DrillProps view={view} waiting={plan.waiting} getTime={now} quality={quality} />
          {motions &&
            plan.groups.map((part, i) => (
              <Crew
                key={i}
                part={part}
                crew={crews[i]}
                now={now}
                clips={motions}
                assets={playerAsset}
                quality={quality}
                reducedMotion={reducedMotion}
                readyRef={readyOf(i)}
                onFocus={(id, e) => lookAt(id, e, i)}
              />
            ))}
          <FarTags crews={crews} nearOnly={camera.preset === "exterior"} onFocus={lookAt} />
        </Viewer3D>
      </div>
      <div className="spstrip">
        <PlayButton playing={clock.isPlaying} disabled={!view.moves || !motions} onClick={clock.toggle} />
        <p className="spstripnote">{intent || (view.moves ? doc.title : still)}</p>
      </div>
      <div className="sppanel p-view3d">
        <ViewPanel
          clock={clock}
          presets={OPEN_PLAY_CAMERAS}
          preset={camera.preset}
          onPreset={camera.pick}
          follow={first < 0 ? null : camera.follow}
          onFollow={camera.toggleFollow}
          helpOpen={helpOpen}
          onHelp={() => setHelpOpen(!helpOpen)}
          canEdit={false}
          wide={wide}
        />
        {view.idle > 0 ? (
          <p className="spnote">
            {view.crowded ? "薄い線は動きません。同じ所から出る線は、1 本だけ動きます。ほかの線は、場面を分けると動きます" : "薄い線は動きません。線の始まりを、選手かボールに近づけると動きます"}
          </p>
        ) : (
          intent && !view.moves && <p className="spnote">{still}</p>
        )}
      </div>
    </>
  );
}
