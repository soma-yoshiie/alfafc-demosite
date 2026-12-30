"use client";

// 盤面の 3D（R3F/three.js を直接importする重いコンポーネント）。セットプレーデザインと戦術ボードが使う。
// setpiece/Lazy3D.tsx（next/dynamic）経由でのみ読み込む
// （このファイルを他画面から静的importしないこと＝バンドル分離を保つ）。
//
// ここにあるのは、盤面とのつなぎ（動きの割り当て・置き直し・動線・時刻のつまみ）だけ（正本は specs/sp3d-models.md。
// 再生・視点・速さ・キック調整のボタンは、画面の側が置く＝specs/setpiece-touch.md §3-5・specs/board-drill-3d.md §2）。
// 戦術ボードの盤面（setPiece が無い）で違うのは、人数の決め方・置き直しの決まり・視点・番号の丸・動きの線の太さ。
//   窓 = components/sp3d/Viewer3D.tsx（Canvas・カメラ・操作・画質）
//   選手 = PlayerCrowd.tsx、ボール = BallView.tsx、光・スタジアム・ピッチ・ゴール・旗 = MatchScene.tsx
//   盤面 → 動きの割り当ての入力 = lib/sp3d/setPieceTracks.ts（2D の再生と同じ位置の式を使う）
// 再生の時計は BoardProvider の共有の物（board.getTime() ほか）。3D は見る時刻（助走と、終わりの続き）だけを
// 自前で持つ（useViewClock）。

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { Line, type CameraControlsImpl } from "@react-three/drei";
import { useBoard } from "./BoardProvider";
import { actorColor } from "@/lib/colors";
import { roleFromXY } from "@/lib/formations";
import { moveBall, movePerson } from "@/lib/boardPlace";
import { absStart, actorPos, stepAtTime, stepStartTime } from "@/lib/animation";
import type { Actor, Move, Point, TextShape } from "@/lib/types";
import { moveKind, oppIndex } from "@/lib/types";
import {
  boardDims,
  boardToWorld,
  boardXToWorldX,
  boardYToWorldZ,
  computeCameraPreset,
  findOppKeeper,
  worldToBoard,
  type CameraPresetId,
  type PitchDims,
} from "@/lib/setPiece3d";
import { createSample, planMotion, sample, type BallFlight, type MotionPlan, type Vec2, type Vec3 } from "@/lib/sp3d/motionPlan";
import { openBoard, type OpenBoard } from "@/lib/sp3d/openBoard";
import { openPose, sceneOfBoard } from "@/lib/sp3d/openCamera";
import { boardTimeline, buildPlanInput } from "@/lib/sp3d/setPieceTracks";
import type { ViewTimeline } from "@/lib/sp3d/timeline";
import Viewer3D, { focusWorldPoint, useViewer } from "./sp3d/Viewer3D";
import FloorText from "./sp3d/FloorText";
import MatchScene, { type ScenePlay } from "./sp3d/MatchScene";
import BallView from "./sp3d/BallView";
import FarTags, { BALL_TAG, TAG_AT_M, TAG_LIFT_PX } from "./sp3d/FarTags";
import PlayerCrowd, { type BallHandPosition, type CrowdPlayer, type Places } from "./sp3d/PlayerCrowd";
import { crowdPlayer, FallbackPlayers } from "./sp3d/players";
import Scrub from "./sp3d/Scrub";
import { useEnvTextures, useMotions, usePlayerAssets, useStadiumAsset } from "./sp3d/assets";
import { NoViewer } from "./setpiece/Guard3D";
import { KickBar, KickBend } from "./setpiece/KickBar";
import type { Kick } from "./setpiece/useKick";
import { canDraw3d } from "./sp3d/matchLight";
import type { ClipData } from "@/lib/sp3d/pose";

/** 今見えている位置（選手は助走のぶんずれ、ボールは手の中にもある）を out へ */
type Locate = (actor: Actor, out: Vec3) => void;

const TEXT_PX: Record<string, number> = { s: 11, m: 14, l: 18 };

/** いまの場面の図形。ゾーンの塗りは 3D では出さない（芝と選手が見えにくくなるため）。文字だけを芝の上に出す */
function ShapesFloor({ dims }: { dims: PitchDims }) {
  const board = useBoard();
  if (board.mode === "anim" && !board.showDrawings) return null; // 戦術アニメの「描き込み」を消している
  const texts = (board.state.shapes ?? []).filter((s): s is TextShape => s.kind === "text" && (s.step == null || s.step === board.viewStep));
  return (
    <group>
      {texts.map((s) => (
        <FloorText key={s.id} x={boardXToWorldX(s.x, dims)} z={boardYToWorldZ(s.y, dims)} px={TEXT_PX[s.size ?? "m"]} color={s.color ?? "#ffe27a"}>
          {s.text}
        </FloorText>
      ))}
    </group>
  );
}

/** 線を持つボールの動き。並びは buildPlanInput の balls と同じ */
const ballMovesOf = (moves: Move[]): Move[] => moves.filter((m) => m.actor === "ball" && m.path.length >= 2);
const flightOf = (plan: MotionPlan, index: number): BallFlight | undefined =>
  plan.ball.flights.find((f) => f.index === index);
const FLIGHT_POINTS = 24;
const floorPoint = (w: { x: number; z: number }): [number, number, number] => [w.x, 0.016, w.z];

/* ============================================================
   動線（moves）: パス=破線 / ラン・ドリブル・シュート=実線
   ============================================================ */

function MoveLine3D({
  move,
  color,
  dims,
  flight,
  stale,
  thin,
}: {
  move: Move;
  color: string;
  dims: PitchDims;
  /** ボールの線は、3D のボールが実際に通る所へ引く（盤面の線は、持つ人の 3m 先から始まるため） */
  flight?: BallFlight;
  /** flight が、いまの線より古い（つまみで曲げている間）。ボールの出る所だけを合わせて、盤面の線を引く */
  stale: boolean;
  /** 芝の上の実寸の太さ（5cm）で引く。ピッチ全体を引いて見る戦術ボードでは見えないので、画面の 2px で引く */
  thin: boolean;
}) {
  // drei の Line は、点の並びが新しくなるたびに材質も捨てて作り直す。線が変わったときだけ、新しい並びを渡す
  const pts = useMemo(() => {
    if (!flight) return move.path.map((p) => floorPoint(boardToWorld(p, dims)));
    const at = { x: 0, y: 0, z: 0 };
    if (stale) {
      const line = move.path.map((p) => boardToWorld(p, dims));
      flight.at(0, at);
      const [dx, dz] = [at.x - line[0].x, at.z - line[0].z];
      return line.map((p, i) => {
        const k = 1 - i / Math.max(1, line.length - 1);
        return floorPoint({ x: p.x + dx * k, z: p.z + dz * k });
      });
    }
    return Array.from({ length: FLIGHT_POINTS + 1 }, (_, i) => {
      flight.at((flight.reach * i) / FLIGHT_POINTS, at);
      return floorPoint(at);
    });
  }, [move.path, flight, stale, dims]);
  if (pts.length < 2) return null;
  const dashed = moveKind(move) === "pass";
  return (
    <Line
      points={pts}
      color={color}
      lineWidth={thin ? 0.05 : 2}
      worldUnits={thin}
      dashed={dashed}
      dashSize={dashed ? 1.1 : undefined}
      gapSize={dashed ? 0.7 : undefined}
      transparent
      opacity={0.65}
    />
  );
}

/** count = 描いてある線の数（openBoard が後ろに足した走りは、描いていないので引かない） */
function MovesFloor({ board, count, dims, plan, step, stale }: { board: OpenBoard; count: number; dims: PitchDims; plan: MotionPlan; step: number; stale: boolean }) {
  const moves = board.moves.slice(0, count).filter((m) => (m.step ?? 0) === step);
  return (
    <group>
      {moves.map((m, i) => (
        <MoveLine3D
          key={i}
          move={m}
          color={actorColor(m.actor, board.slots)}
          dims={dims}
          flight={flightOf(plan, ballMovesOf(board.moves).indexOf(m))}
          stale={stale}
          thin={!!board.setPiece}
        />
      ))}
    </group>
  );
}

/* ============================================================
   見る時刻（3D の秒）。盤面の時計（BoardProvider）は共有のまま、3D だけが読み替える
   ・再生中：盤面の時刻を 3D の時刻へ（timeline.ts。人が走る間は、盤面の時計をゆっくり進める）
   ・再生の前：助走のぶん -leadIn → 0（待たせる口 preRoll。時刻の表示は 0.0 のまま）
   ・止まっていて時計が 0：-leadIn（助走の前の立ち方）
   ・終わり：時計が total で止まったら total → plan.end まで進めて止める。
     終わりの絵のままセレブレーションを入れたら、点が入った所から見せ直す
   ・始めから再生するとき、全員の姿勢がまだ出来ていなければ、出来るまで待ってから動かす（HOLD_S まで）
   ============================================================ */
const HOLD_S = 1.6;
function useViewClock(
  plan: MotionPlan,
  time: ViewTimeline,
  reducedMotion: boolean,
  invalidateRef: React.RefObject<(() => void) | null>,
  readyRef: React.RefObject<boolean>
) {
  const board = useBoard();
  const latest = useRef({ board, plan, time, reducedMotion });
  latest.current = { board, plan, time, reducedMotion };
  const view = useRef(board.getTime() > 0 ? time.toView(board.getTime()) : -plan.leadIn);
  const wait = useRef<{ elapsed: number; held: number; go: () => void } | null>(null);

  const playRate = board.playRate;
  useEffect(() => {
    playRate.current = (t) => 1 / latest.current.time.slope(t);
    return () => {
      playRate.current = null;
    };
  }, [playRate]);

  const preRoll = board.preRoll;
  useEffect(() => {
    preRoll.current = (go) => {
      if (latest.current.plan.leadIn > 0 || !readyRef.current) wait.current = { elapsed: 0, held: 0, go };
      else go();
    };
    return () => {
      preRoll.current = null;
      // 待たせたまま 3D を閉じたら、2D はすぐ始める
      wait.current?.go();
      wait.current = null;
    };
  }, [preRoll, readyRef]);
  useEffect(() => {
    if (!board.isPlaying) wait.current = null; // 待っている間の停止
  }, [board.isPlaying]);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let tail = 0;
    let drawn = latest.current.plan;
    /** 見せ直す前に、作り直した姿勢がそろうのを待つ残り（秒） */
    let hold = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const { board: b, plan: p, time: map, reducedMotion: still } = latest.current;
      const t = b.getTime();
      let v = map.toView(t);
      let ended = false;
      const w = wait.current;
      if (w && t === 0) {
        if (!readyRef.current && w.held < HOLD_S) w.held += dt;
        else w.elapsed += dt * b.speed;
        if (w.elapsed >= p.leadIn && (readyRef.current || w.held >= HOLD_S)) {
          wait.current = null;
          w.go();
        } else v = w.elapsed - p.leadIn;
      } else if (!b.isPlaying) {
        wait.current = null;
        if (t <= 0) v = -p.leadIn;
        else if (t >= map.boardTotal - 1e-6) {
          ended = true;
          if (p.celebration && !drawn.celebration && drawn.goalAt !== null) {
            // 描いた走りが点のあとも続く盤面では、total より前に戻る
            tail = p.goalAt! - p.total;
            hold = HOLD_S;
          }
          // 新しい計画が選手まで届くのに 1〜2 コマかかるので、はじめの 0.15 秒は、そろっていても待つ
          if (hold > 0 && (hold > HOLD_S - 0.15 || !readyRef.current)) hold -= dt;
          else {
            hold = 0;
            tail = tail + dt * b.speed;
          }
          tail = still ? p.end - p.total : Math.min(p.end - p.total, tail);
          v = p.total + tail;
        }
      }
      if (!ended) tail = hold = 0;
      drawn = p;
      if (v !== view.current) {
        view.current = v;
        invalidateRef.current?.();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [invalidateRef, readyRef]);

  return useMemo(() => () => view.current, []);
}

/* ============================================================
   ダブルクリックで注視点を移動する透明な地面プレーン。カメラ位置自体は動かさず、
   CameraControls.setTarget(...)のsmoothTime内蔵イージングで注視点だけを移動する
   （reduced-motionはenableTransition=falseで即時ジャンプ。自前のlerpループは持たない）。
   ============================================================ */

const CLICK_PLANE_GEOM = new THREE.PlaneGeometry(400, 400);
const CLICK_PLANE_MAT = new THREE.MeshBasicMaterial({ visible: false });
const rayScratch = { caster: new THREE.Raycaster(), ndc: new THREE.Vector2(), point: new THREE.Vector3() };

/** 選手・ボールをつかんでいる間の状態。放すまで盤面は変えない（絵だけを指の下で動かす） */
export interface Drag3DState {
  actor: Actor;
  /** つかんだ指。ほかの指では動かない */
  pointerId: number;
  /** 押した所（画面の px）。slop より動いて初めて、つかんだとみなす */
  down: { x: number; y: number; slop: number };
  touch: boolean;
  /** 指のいまの所（画面の px） */
  now: { x: number; y: number };
  moved: boolean;
  /** つかんだ所の高さと、足元からの横のずれ（m）。動かしている間、つかんだ所を指の下に保つ */
  grab: Vec3;
  /** 始めに見えていた所と、いま指の下で見せている所（m） */
  seen: Vec2;
  at: Vec2;
  /** タッチラインに沿ってだけ動かす（スローインの人とボール） */
  alongLine: boolean;
  /** 一緒に動かす人（3D の壁は、盤面より詰めて並べているので、並んだまま動かす） */
  mates: string[];
}

/** キック調整で押した所。放すまでに動いたら、視点の操作とみなす */
interface KickPress {
  pointerId: number;
  down: { x: number; y: number; slop: number };
  target: Point;
}

/** 戦術ボードで、ボールをここまで近くに置けば、その人が持つ（足元から番号の丸までの、画面での近さ。px） */
const HOLD_PX = { mouse: 12, touch: 16 };
/** 点が入ってから、喜ぶ人たちのほうへ目を移し始めるまで（秒）と、移す長さ（秒。遠ければ、mps の速さで） */
const CHEER_LOOK = { after: 0.5, over: 1.2, mps: 20 };
type ToPx = (x: number, y: number, z: number) => { x: number; y: number };

/** 押しただけとみなす動き（px）。指は、押すだけでも数 px ずれる */
const slopOf = (pointerType: string): number => (pointerType === "mouse" ? 5 : 8);

/** 画面の線が、つかんだ高さの面と交わる所から、足元の位置を求める。空を指しているときは null */
function grabbedPoint(ray: THREE.Ray, grab: Vec3): Vec2 | null {
  const t = (grab.y - ray.origin.y) / ray.direction.y;
  if (!Number.isFinite(t) || t <= 0) return null;
  return { x: ray.origin.x + ray.direction.x * t - grab.x, z: ray.origin.z + ray.direction.z * t - grab.z };
}

function worldToBoardPct(x: number, z: number, dims: PitchDims): Point {
  const p = worldToBoard(x, z, dims);
  return { x: Math.min(99.5, Math.max(0.5, p.x)), y: Math.min(99.5, Math.max(0.5, p.y)) };
}

/**
 * ドラッグ・キック調整・ダブルクリック注視の受け皿になる透明な地面プレーン。
 * 押したあとの動きは window で受ける（指がピッチや画面の外へ出ても、途切れず・取り残されない）。
 */
function InteractionPlane({
  controlsRef,
  reducedMotion,
  dims,
  dragRef,
  pointersRef,
  pressRef,
  kickEdit,
  onKickPress,
  onKickTarget,
  locate,
  onDragging,
  onPlace,
}: {
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  reducedMotion: boolean;
  dims: PitchDims;
  dragRef: React.RefObject<Drag3DState | null>;
  /** いま画面に付いている指 */
  pointersRef: React.RefObject<Set<number>>;
  pressRef: React.RefObject<KickPress | null>;
  kickEdit: boolean;
  onKickPress: (e: ThreeEvent<PointerEvent>, target: Point) => void;
  onKickTarget: (p: Point) => void;
  locate: Locate;
  /** 選手・ボールを実際に動かし始めた／放した */
  onDragging: (actor: Actor | null) => void;
  /** 動かした先で放した。toPx = 場面の点が、画面のどこに見えているか */
  onPlace: (d: Drag3DState, toPx: ToPx) => void;
}) {
  const board = useBoard();
  const { invalidate, camera, gl, events } = useThree();

  const handleDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    if (dragRef.current || kickEdit) return;
    e.stopPropagation();
    const controls = controlsRef.current;
    if (!controls) return;
    // 近傍トークンへの委譲: 俯瞰45°(距離170m)では選手が画面上6px程度しかなく、選手を狙った
    // ダブルクリックでも地面プレーンが拾ってしまう（実測）。ヒット点の近傍（距離比例の閾値:
    // 170mで約2m、近距離で1.5m）にトークンがあればトークンのdblclickと同じフォーカス処理へ回す。
    const st = board.state;
    const thr = Math.max(1.5, controls.distance * 0.012);
    let best: { x: number; z: number } | null = null;
    let bestD = thr;
    const at = { x: 0, y: 0, z: 0 };
    const consider = (actor: Actor) => {
      locate(actor, at);
      const d = Math.hypot(at.x - e.point.x, at.z - e.point.z);
      if (d < bestD) {
        bestD = d;
        best = { x: at.x, z: at.z };
      }
    };
    st.slots.forEach((s, i) => s.pid != null && consider(i));
    (st.opponents ?? []).forEach((_, i) => consider(`opp${i}`));
    consider("ball");
    if (best) {
      const b: { x: number; z: number } = best;
      focusWorldPoint(controls, b.x, 1.0, b.z, !reducedMotion);
      invalidate();
      return;
    }
    void controls.setTarget(e.point.x, Math.max(0.3, e.point.y + 0.3), e.point.z, !reducedMotion);
    invalidate();
  };

  const far = (e: PointerEvent, down: { x: number; y: number; slop: number }) =>
    Math.hypot(e.clientX - down.x, e.clientY - down.y) >= down.slop;

  const onMove = (e: PointerEvent) => {
    const p = pressRef.current;
    if (p?.pointerId === e.pointerId && far(e, p.down)) pressRef.current = null;
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    d.now = { x: e.clientX, y: e.clientY };
    if (!d.moved) {
      if (!far(e, d.down)) return;
      d.moved = true;
      onDragging(d.actor);
    }
    const rect = gl.domElement.getBoundingClientRect();
    rayScratch.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2);
    rayScratch.caster.setFromCamera(rayScratch.ndc, camera);
    const at = grabbedPoint(rayScratch.caster.ray, d.grab);
    if (!at) return;
    const w = boardToWorld(worldToBoardPct(at.x, at.z, dims), dims);
    if (!d.alongLine) d.at.x = w.x;
    d.at.z = w.z;
    invalidate();
  };

  const toPx: ToPx = (x, y, z) => {
    const p = rayScratch.point.set(x, y, z).project(camera);
    const rect = gl.domElement.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height };
  };

  /** 放した（commit）・取り消した */
  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    if (commit && d.moved) onPlace(d, toPx);
    onDragging(null);
    const controls = controlsRef.current;
    if (controls) controls.enabled = true;
    invalidate();
  };

  const surface = events.connected as HTMLElement | undefined;
  const latest = useRef({ onMove, endDrag, onKickTarget, surface });
  latest.current = { onMove, endDrag, onKickTarget, surface };
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!e.isTrusted) return; // 下で送り直した 1 本目
      const pointers = pointersRef.current;
      if (e.isPrimary) pointers.clear();
      pointers.add(e.pointerId);
      if (pointers.size < 2) return;
      // 2 本目の指が付いたら、つかむのも着地点もやめて、視点の操作に渡す
      pressRef.current = null;
      const d = dragRef.current;
      if (!d) return;
      latest.current.endDrag(false);
      // 視点の操作は、つかんでいた 1 本目の指を知らない。教えておくと、そのまま 2 本指の操作になる
      const { pointerId, now } = d;
      const first = { pointerId, pointerType: "touch", clientX: now.x, clientY: now.y, button: 0, buttons: 1 };
      latest.current.surface?.dispatchEvent(new PointerEvent("pointerdown", first));
    };
    const up = (e: PointerEvent) => {
      pointersRef.current.delete(e.pointerId);
      const ok = e.type === "pointerup";
      if (dragRef.current?.pointerId === e.pointerId) latest.current.endDrag(ok);
      const p = pressRef.current;
      if (p?.pointerId !== e.pointerId) return;
      pressRef.current = null;
      if (ok) latest.current.onKickTarget(p.target);
    };
    const move = (e: PointerEvent) => latest.current.onMove(e);
    // 視点の操作（CameraControls）より先に受ける
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragRef, pointersRef, pressRef]);

  return (
    <mesh
      geometry={CLICK_PLANE_GEOM}
      material={CLICK_PLANE_MAT}
      position={[0, 0.001, 0]}
      rotation-x={-Math.PI / 2}
      onDoubleClick={handleDoubleClick}
      onPointerDown={(e) => onKickPress(e, worldToBoardPct(e.point.x, e.point.z, dims))}
    />
  );
}
/** キック調整中の着地点マーカー(地面のリング) */
function KickTargetMarker({ path, dims }: { path: Point[]; dims: PitchDims }) {
  const end = path[path.length - 1];
  const x = boardXToWorldX(end.x, dims);
  const z = boardYToWorldZ(end.y, dims);
  return (
    <mesh position={[x, 0.03, z]} rotation-x={-Math.PI / 2}>
      <ringGeometry args={[0.45, 0.62, 32]} />
      <meshBasicMaterial color="#ffd23f" transparent opacity={0.9} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

/* ============================================================
   本体
   ============================================================ */

interface SetPiece3DProps {
  preset: CameraPresetId;
  /** 視点のボタンを押すたびに増える値。同じ視点をもう一度押したときも合わせ直す（CameraController） */
  resetNonce: number;
  /** キーボードの R。「視点を戻す」と同じ */
  onReset: () => void;
  /** ボールを追う */
  follow: boolean;
  /** 戦術ボードで、全員ではなく、ボールのまわりを映す視点か（useOpenCamera） */
  close?: boolean;
  /** 点が入ったあとのセレブレーションを見せる */
  celebration: boolean;
  /** 最後のシュートが入るか（セレブレーションの切り替えは、入る盤面にだけ出す） */
  onGoal: (scored: boolean) => void;
  /** キック調整（ボタンは操作の欄。ここでは、ピッチを押した所へ蹴る） */
  kick: Kick;
  /** いま直している場面で蹴る人（押しても、その後ろのピッチを押したことにする） */
  kicker: Actor | null;
  /** 場面のボタンで飛ぶ所（盤面の秒）を、呼ぶ側へ渡す口 */
  startOf?: React.RefObject<((step: number) => number) | null>;
  /** 操作方法を重ねる（スマホだけ。PC は、右の列にいつも出している） */
  helpOpen: boolean;
  onCloseHelp: () => void;
}

export default function SetPiece3D(props: SetPiece3DProps) {
  const [drawable] = useState(canDraw3d);
  const { setPiece } = useBoard().state;
  if (drawable) return <Stage3D {...props} />;
  const instead = setPiece ? "「動き」の段で、同じ動きを上から見られます。" : "「2D に戻る」を押して、図で見てください。";
  return <NoViewer>{`この端末では、3D を表示できません。${instead}`}</NoViewer>;
}

function Stage3D({ preset, resetNonce, onReset, follow, close, celebration, onGoal, kick, kicker, startOf, helpOpen, onCloseHelp }: SetPiece3DProps) {
  const board = useBoard();
  const viewer = useViewer();
  const { controlsRef, invalidateRef, reducedMotion, quality } = viewer;
  // 選手・ボールをつかんで動かす間の状態
  const dragRef = useRef<Drag3DState | null>(null);
  const pointersRef = useRef(new Set<number>());
  const pressRef = useRef<KickPress | null>(null);
  const [sceneReady, setSceneReady] = useState(false);
  const onSceneReady = useCallback(() => setSceneReady(true), []);
  const isCoach = board.auth.role === "coach";
  const kickEdit = kick.on && isCoach;
  const throwIn = board.state.setPiece?.kind === "throwin" && kick.step === 0;
  const ballMove = kick.move;

  /** 調整しているボールが着くとき（線がまだ無ければ、いまの場面の始まり）の、その人の場所 */
  const landingSpotOf = (actor: Actor): Point => {
    const st = board.state;
    const t = ballMove ? absStart(st.moves, ballMove) + ballMove.dur : stepStartTime(st.moves, kick.step);
    const p = actorPos(actor, t, st.moves, st.slots, st.ball, st.opponents, st.holder);
    return { x: p.x, y: p.y };
  };
  const onKickTarget = (p: Point) => kick.able && kick.aim(kick.step, { target: p }, true);
  const onKickPress = (e: ThreeEvent<PointerEvent>, target: Point) => {
    if (!kickEdit || e.button !== 0 || pointersRef.current.size > 1) return;
    e.stopPropagation();
    pressRef.current = {
      pointerId: e.pointerId,
      down: { x: e.clientX, y: e.clientY, slop: slopOf(e.pointerType) },
      target,
    };
  };
  // 何人制シナリオかに応じたピッチ寸法一式。boardDimsは固定テーブル参照を返すため
  // （format 8|11の2値しか無い）、format不変の間はレンダーをまたいで同一オブジェクト参照になる
  // ＝下流のuseMemo([dims])はformat切替時だけ再計算される
  const { setPiece } = board.state;
  const dims = boardDims(board.state);

  const playerAsset = usePlayerAssets(quality);
  const motions = useMotions();
  const env = useEnvTextures(quality);
  const stadium = useStadiumAsset(quality);

  /* 動きの割り当て：配置や動きが変わったときだけ作り直す（指で動かしている間は、盤面が変わらない。
     キック調整のつまみを動かしている間は、線だけを変えて、割り当ては離すまで前のまま） */
  const [dragging, setDragging] = useState<Actor | null>(null);
  const { players, opponents } = board.state;
  const acted = useRef(board.state);
  // stateRef は 1 回前の盤面のことがある（描画のあとに写される）ので、いまの state から作る
  if (!kick.tuning) acted.current = board.state;
  const from = acted.current;
  // 戦術ボードは、だれが出して、だれが受けるかを読んだ盤面で計画する（セットプレーは、そのまま）。時刻や選択だけの変化では作り直さない
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const read = useMemo(() => openBoard(from, dims), [from.moves, from.stepCount, from.slots, from.opponents, from.ball, from.holder, from.setPiece, from.players, dims]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const time = useMemo(() => boardTimeline(read, dims), [read.moves, read.stepCount, dims]);
  // ボタンの色は押したらすぐ変え、割り当ての作り直し（重い）は、そのあとに回す
  const joyful = useDeferredValue(celebration);
  const plan = useMemo(
    () => planMotion({ ...buildPlanInput(read, dims, motions ?? new Map<string, ClipData>(), time), celebration: joyful }),
    [read, dims, time, motions, joyful]
  );
  /** 3D に見せる盤面。セットプレーでは、キック調整の間も、いまの線 */
  const shown = setPiece ? board.state : read;
  const { slots } = shown;
  // 動きのファイルが届く前の計画では、キーパーが捕る球も入ってしまうので、届いてから知らせる
  const scored = motions !== null && plan.goalAt !== null;
  useEffect(() => onGoal(scored), [scored, onGoal]);

  const posedRef = useRef(true);
  const getTime = useViewClock(plan, time, reducedMotion, invalidateRef, posedRef);
  const plays = useMemo((): ScenePlay[] => [{ plan, getTime, lengthM: dims.pitchLengthM, ends: [0, 1] }], [plan, getTime, dims]);

  /* 見た目の一覧（味方は盤面の枠の番号、相手は opp＋番号。空き枠は出さない） */
  const crowd = useMemo(() => {
    const list: CrowdPlayer[] = [];
    slots.forEach((s, i) => {
      if (s.pid == null) return;
      const number = players.find((p) => p.id === s.pid)?.number;
      list.push(crowdPlayer(String(i), s.role === "GK" ? "gk" : "own", number == null ? "" : String(number), i));
    });
    const keeper = findOppKeeper({ opponents, setPiece });
    (opponents ?? []).forEach((o, i) => list.push(crowdPlayer(`opp${i}`, i === keeper ? "oppgk" : "opp", o.label, i)));
    return list;
  }, [slots, players, opponents, setPiece]);

  const [places] = useState<Places>(() => new Map());
  const handRef = useRef<BallHandPosition>({ active: false, weight: 0, x: 0, y: 0, z: 0 });
  const ballRef = useRef<Vec3>({ x: 0, y: 0.11, z: 0 });
  /** 指で動かしている間は、指の下に見せる */
  const getDragPosition = (_id: string, out: Vec2) => {
    const d = dragRef.current;
    if (!d) return false;
    out.x = d.at.x;
    out.z = d.at.z;
    return true;
  };
  const getDragShift = (id: string, out: Vec2) => {
    const d = dragRef.current;
    if (!d || !d.mates.includes(id)) return false;
    out.x = d.at.x - d.seen.x;
    out.z = d.at.z - d.seen.z;
    return true;
  };
  const getDragBall = (out: Vec3) => {
    const d = dragRef.current;
    if (!d || !d.moved || d.actor !== "ball") return false;
    out.x = d.at.x;
    out.y = 0.11;
    out.z = d.at.z;
    return true;
  };
  const locateOut = useMemo(createSample, []);
  const locate: Locate = (actor, out) => {
    if (actor === "ball") {
      Object.assign(out, ballRef.current);
      return;
    }
    const s = sample(plan, String(actor), getTime(), locateOut);
    if (!s) return;
    out.x = s.x;
    out.z = s.z;
  };

  /** 最初に蹴る（投げる）人の、まだ触れていないときの動作 */
  const takingOf = (actor: Actor) =>
    plan.actions.find((a) => a.taker && a.actorId === String(actor) && getTime() < a.contact);

  const beginActorDrag = (grabbed: Actor, e: ThreeEvent<PointerEvent>) => {
    if (!isCoach || kickEdit || board.isPlaying || e.button !== 0 || pointersRef.current.size > 1) return;
    const t = getTime();
    // 飛んでいる途中のボールはつかめない。戦術ボードでは、始めのボールだけ（蹴った先は、2D の線で決める）
    if (grabbed === "ball" && (setPiece ? plan.ball.flights.some((f) => t > f.start && t < f.end) : t > 0)) return;
    e.stopPropagation();
    // 投げる前のボールは手の中にある。人ごと、タッチラインに沿って動かす
    const thrower = plan.actions.find((a) => a.taker && a.clip === "throw_in" && t < a.contact);
    const throwing = !!thrower && (grabbed === "ball" || String(grabbed) === thrower.actorId);
    const actor = throwing ? actorOf(thrower.actorId) : grabbed;
    const at = { x: 0, y: 0, z: 0 };
    locate(actor, at);
    dragRef.current = {
      actor,
      pointerId: e.pointerId,
      down: { x: e.clientX, y: e.clientY, slop: slopOf(e.pointerType) },
      touch: e.pointerType !== "mouse",
      now: { x: e.clientX, y: e.clientY },
      moved: false,
      alongLine: throwing,
      mates: plan.walls.find((w) => t < w.until && w.ids.includes(String(actor)))?.ids.filter((id) => id !== String(actor)) ?? [],
      grab: { x: e.point.x - at.x, y: e.point.y, z: e.point.z - at.z },
      seen: { x: at.x, z: at.z },
      at: { x: at.x, z: at.z },
    };
    if (controlsRef.current) controlsRef.current.enabled = false;
  };

  /** 放したボールが、だれかに重なって見えるか（足元から番号の丸まで。いちばん近い人） */
  const personUnder = (d: Drag3DState, toPx: ToPx) => {
    const p = toPx(d.at.x, 0.11, d.at.z);
    let within = d.touch ? HOLD_PX.touch : HOLD_PX.mouse;
    let best: Exclude<Actor, "ball"> | null = null;
    for (const { id } of crowd) {
      const s = sample(plan, id, getTime(), locateOut);
      if (!s) continue;
      const foot = toPx(s.x, 0, s.z);
      const top = toPx(s.x, TAG_AT_M, s.z).y - TAG_LIFT_PX;
      const far = Math.hypot(p.x - foot.x, p.y - Math.min(foot.y, Math.max(top, p.y)));
      if (far >= within) continue;
      within = far;
      best = actorOf(id) as Exclude<Actor, "ball">;
    }
    return best;
  };
  /** 放した所で、足元が重なって見える、ほかの味方の枠。いなければ -1 */
  const mateUnder = (d: Drag3DState, toPx: ToPx): number => {
    const p = toPx(d.at.x, 0, d.at.z);
    let within = d.touch ? HOLD_PX.touch : HOLD_PX.mouse;
    let best = -1;
    slots.forEach((s, i) => {
      const at = s.pid != null && i !== d.actor ? sample(plan, String(i), getTime(), locateOut) : null;
      if (!at) return;
      const q = toPx(at.x, 0, at.z);
      const far = Math.hypot(p.x - q.x, p.y - q.y);
      if (far < within) [within, best] = [far, i];
    });
    return best;
  };
  /** 戦術ボードで、放した所を盤面へ書く（役割は、2D と同じく置いた所で決まる。味方の上に放したら、2D と同じく入れ替える） */
  const placeOnBoard = (d: Drag3DState, toPx: ToPx) => {
    const st = board.state;
    const to = worldToBoardPct(d.at.x, d.at.z, dims);
    const mate = typeof d.actor === "number" ? mateUnder(d, toPx) : -1;
    if (typeof d.actor === "number" && mate >= 0) {
      board.swapSlots(d.actor, mate);
      board.toast("選手を入れ替えました");
      return;
    }
    if (d.actor === "ball") {
      const holder = personUnder(d, toPx);
      const { at, lines } = moveBall(st, to, holder, read);
      board.setHolder(holder);
      if (holder === null) board.setBall(at.x, at.y);
      for (const { index, path } of lines) board.updateMove(index, { path });
      return;
    }
    const from = worldToBoard(d.seen.x, d.seen.z, dims);
    const { at, lines, ball } = movePerson(st, d.actor, { x: to.x - from.x, y: to.y - from.y }, read);
    if (typeof d.actor === "number") board.moveSlot(d.actor, at.x, at.y, roleFromXY(at.x, at.y));
    else board.moveOpponent(oppIndex(d.actor), at.x, at.y);
    if (ball) board.setBall(ball.x, ball.y);
    for (const { index, path } of lines) board.updateMove(index, { path });
  };

  /** 放した所を盤面へ書く */
  const placeActor = (d: Drag3DState, toPx: ToPx) => {
    if (!setPiece) return placeOnBoard(d, toPx);
    const st = board.state;
    const from = worldToBoard(d.seen.x, d.seen.z, dims);
    const to = worldToBoard(d.at.x, d.at.z, dims);
    const shift = (p: Point, edge: number): Point => ({
      x: Math.min(100 - edge, Math.max(edge, p.x + to.x - from.x)),
      y: Math.min(100 - edge, Math.max(edge, p.y + to.y - from.y)),
    });
    const taking = takingOf(d.actor);
    const kicks = !!taking && taking.clip !== "throw_in";

    // ボール（スローインを投げる人は、ボールと一緒に動かす）
    if (d.actor === "ball" || d.alongLine) {
      const t = getTime();
      const landed = plan.ball.flights.filter((f) => f.end <= t).pop();
      const move = landed && ballMovesOf(st.moves)[landed.index];
      if (move) {
        // 蹴ったあとのボールを動かすのは、着地点を変えること
        kick.aim(move.step ?? 0, { target: shift(move.path[move.path.length - 1], 0.5) });
      } else {
        const p = st.holder != null ? to : shift(st.ball, 0.5);
        if (st.holder != null) board.setHolder(null);
        board.setBall(p.x, p.y);
      }
      if (d.actor === "ball") return;
    }

    for (const who of [d.actor, ...d.mates.map(actorOf)]) {
      const own = typeof who === "number";
      const base = own ? st.slots[who] : (st.opponents ?? [])[oppIndex(who)];
      if (!base) continue;
      // 蹴る人は、見えていた所（ボールの後ろ）が盤面の位置とは違うので、放した所をそのまま盤面の位置にする
      const spot = shift(kicks ? from : base, 1);
      if (own) board.moveSlot(who, spot.x, spot.y, st.slots[who].role);
      else board.moveOpponent(oppIndex(who), spot.x, spot.y);
      // 走る線も一緒に動かす（蹴る人・投げる人は、走り出す所だけ）
      const mine = st.moves.filter((m) => m.actor === who).sort((a, b) => absStart(st.moves, a) - absStart(st.moves, b));
      mine.forEach((m, k) => {
        if (taking && k > 0) return;
        const path = taking ? [kicks ? spot : shift(m.path[0], 0.5), ...m.path.slice(1)] : m.path.map((p) => shift(p, 0.5));
        board.updateMove(st.moves.indexOf(m), { path });
      });
    }
  };

  const actorOf = (id: string): Actor => (id.startsWith("opp") ? (id as Actor) : Number(id));
  const onPlayerDown = (id: string, e: ThreeEvent<PointerEvent>) => {
    const actor = actorOf(id);
    if (!kickEdit) beginActorDrag(actor, e);
    // 選手を押したら、その人へ。蹴る人は目の前に大きく立っているので、通り抜けて後ろのピッチへ
    else if (actor !== kicker) onKickPress(e, landingSpotOf(actor));
  };
  /** ダブルクリックでの注目（目の高さの少し下へ） */
  const focusActor = (actor: Actor, e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    const controls = controlsRef.current;
    if (!controls) return;
    const at = { x: 0, y: 0, z: 0 };
    locate(actor, at);
    focusWorldPoint(controls, at.x, 1.0, at.z, !reducedMotion);
    invalidateRef.current?.();
  };
  const onPlayerFocus = (id: string, e: ThreeEvent<MouseEvent>) => focusActor(actorOf(id), e);
  /** ボールを追うときに見る所。戦術ボードでは、点が入ると、網の中のボールから、喜ぶ人たちへ移る */
  const watched = (): Vec2 => {
    const ball = ballRef.current;
    const hero = !setPiece && plan.goalAt !== null && plan.hero ? places.get(plan.hero) : undefined;
    if (!hero) return ball;
    const way = { x: hero.x - ball.x, z: hero.z - ball.z };
    const over = Math.max(CHEER_LOOK.over, Math.hypot(way.x, way.z) / CHEER_LOOK.mps);
    const k = Math.min(1, Math.max(0, (getTime() - plan.goalAt! - CHEER_LOOK.after) / over));
    const u = k * k * (3 - 2 * k);
    return { x: ball.x + way.x * u, z: ball.z + way.z * u };
  };
  const { getTime: boardTime } = board;
  /** 盤面の時計を、3D の秒で */
  const shownTime = useCallback(() => time.toView(boardTime()), [time, boardTime]);
  const { moves } = board.state;
  const seek = (view: number) => {
    const t = time.toBoard(view);
    // setActiveStep はその場面の頭へ飛ぶので、先に呼んでから、押した時刻へ合わせる
    board.setActiveStep(stepAtTime(moves, t, board.stepCount));
    board.seek(t);
  };
  useEffect(() => {
    if (!startOf) return;
    // 前の場面のパスが、受ける人の都合で遅れて出て、まだ飛んでいることがある。そのときは、届いた所へ
    startOf.current = (step) => {
      const start = stepStartTime(moves, step);
      const before = ballMovesOf(shown.moves).map((m) => (m.step ?? 0) < step);
      const landed = Math.max(-Infinity, ...plan.ball.flights.filter((f) => before[f.index]).map((f) => f.end));
      const next = step + 1 < board.stepCount ? stepStartTime(moves, step + 1) - 0.001 : time.boardTotal;
      return landed > time.toView(start) ? Math.max(start, Math.min(next, time.toBoard(landed))) : start;
    };
    return () => {
      startOf.current = null;
    };
  }, [startOf, moves, shown.moves, plan, time, board.stepCount]);
  // 戦術アニメの場面の頭から 3D にしたときも、場面のボタンと同じ所から見せる（動きのファイルが届いて、着く時刻が決まってから 1 回だけ）
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || motions === null) return;
    opened.current = true;
    const { mode, viewStep, isPlaying } = board;
    const t = boardTime();
    if (setPiece || mode !== "anim" || isPlaying || t <= 0 || Math.abs(t - stepStartTime(moves, viewStep)) > 0.002) return;
    const at = startOf?.current?.(viewStep) ?? t;
    if (at > t) board.seek(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [motions]);
  const slider = moves.length > 0 && <Scrub total={time.total} getTime={shownTime} onSeek={seek} />;

  return (
    <Viewer3D
      viewer={viewer}
      preset={preset}
      resetNonce={resetNonce}
      onReset={onReset}
      poseOf={(id, win) =>
        setPiece ? computeCameraPreset(id, board.state, dims, win.aspect) : openPose(id, sceneOfBoard(board.state, dims), win, close ? ballRef.current : undefined)
      }
      poseKey={dims}
      follow={follow}
      chase={!setPiece && follow}
      watch={watched}
      focus={() => ballRef.current}
      ready={sceneReady && motions !== null && (playerAsset.data !== null || playerAsset.failed)}
      quiet={kick.on}
      helpOpen={helpOpen}
      onCloseHelp={onCloseHelp}
      canEdit={isCoach}
      hint={!setPiece && isCoach ? "1本指で回す・選手を引くと置き直す" : undefined}
      court={setPiece ? undefined : dims}
      overlay={kick.on && <KickBar kick={kick} throwIn={throwIn} />}
      below={kick.on && ballMove && !throwIn ? <KickBend kick={kick} /> : slider}
    >
      <MatchScene dims={dims} quality={quality} env={env} stadium={stadium} plays={plays} onReady={onSceneReady} />
      <ShapesFloor dims={dims} />
      {(board.mode !== "anim" || board.showPaths) && (
        <MovesFloor board={shown} count={read.drawn ?? moves.length} dims={dims} plan={plan} step={kick.step} stale={kick.tuning} />
      )}
      {playerAsset.data && motions && (
        <PlayerCrowd
          assets={playerAsset.data}
          clips={motions}
          plan={plan}
          players={crowd}
          getTime={getTime}
          quality={quality}
          onDown={onPlayerDown}
          onFocus={onPlayerFocus}
          dragId={dragging === null || dragging === "ball" ? null : String(dragging)}
          getDragPosition={getDragPosition}
          getDragShift={getDragShift}
          reducedMotion={reducedMotion}
          ballHandRef={handRef}
          places={places}
          readyRef={posedRef}
        />
      )}
      {playerAsset.failed && (
        <FallbackPlayers plan={plan} players={crowd} getTime={getTime} places={places} onDown={onPlayerDown} onFocus={onPlayerFocus} />
      )}
      <BallView
        plan={plan}
        getTime={getTime}
        getDragBall={getDragBall}
        handRef={handRef}
        positionRef={ballRef}
        quality={quality}
        onDown={(e) => beginActorDrag("ball", e)}
        onFocus={(e) => focusActor("ball", e)}
      />
      {!setPiece && (
        <FarTags
          crews={[{ players: crowd, places, ball: ballRef }]}
          nearOnly={preset === "exterior"}
          onDown={(id, e) => (id === BALL_TAG ? beginActorDrag("ball", e) : onPlayerDown(id, e))}
          onFocus={(id, e) => focusActor(id === BALL_TAG ? "ball" : actorOf(id), e)}
        />
      )}
      <InteractionPlane
        controlsRef={controlsRef}
        reducedMotion={reducedMotion}
        dims={dims}
        dragRef={dragRef}
        pointersRef={pointersRef}
        pressRef={pressRef}
        kickEdit={kickEdit}
        onKickPress={onKickPress}
        onKickTarget={onKickTarget}
        locate={locate}
        onDragging={setDragging}
        onPlace={placeActor}
      />
      {kickEdit && ballMove && <KickTargetMarker path={ballMove.path} dims={dims} />}
    </Viewer3D>
  );
}
