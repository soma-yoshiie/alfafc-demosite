"use client";

// セットプレー3Dビューア本体（R3F/three.js を直接importする重いコンポーネント）。
// SetPieceBoard.tsx から next/dynamic({ssr:false}) 経由でのみ読み込む
// （このファイルを他画面から静的importしないこと＝バンドル分離を保つ）。
//
// ここにあるのは Canvas・カメラ・操作・キック調整・再生バー・重ね表示だけ（正本は specs/sp3d-models.md）。
//   選手 = components/sp3d/PlayerCrowd.tsx、ボール = BallView.tsx、光・スタジアム・ピッチ・ゴール・旗 = MatchScene.tsx
//   盤面 → 動きの割り当ての入力 = lib/sp3d/setPieceTracks.ts（2D の再生と同じ位置の式を使う）
// 再生の時計は BoardProvider の共有の物（board.getTime() ほか）。3D は見る時刻（助走と、終わりの続き）だけを
// 自前で持つ（useViewClock）。frameloop="demand" のままで、静止中は描かない。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { CameraControls, CameraControlsImpl, Html, Line } from "@react-three/drei";
import { useBoard } from "./BoardProvider";
import { actorColor } from "@/lib/colors";
import { absStart, actorPos, simplify, stepAtTime, stepDur, stepStartTime, straightenIfLine } from "@/lib/animation";
import { buildDeliveryMove } from "@/lib/setPieceDelivery";
import type { Actor, BallTrajectory, Move, Point, Shape, TextShape } from "@/lib/types";
import { moveKind, moveTrajectory, oppIndex } from "@/lib/types";
import { IconPause, IconPlay } from "./icons";
import {
  boardToWorld,
  boardXToWorldX,
  boardYToWorldZ,
  CAMERA_TUNING,
  classifyWheelGesture,
  computeCameraPreset,
  exteriorFitDistanceM,
  findOppKeeper,
  getPitchDims,
  OWN_KIT_JERSEY,
  STADIUM_VIEW,
  standClearanceY,
  worldToBoard,
  type CameraPresetId,
  type PitchDims,
  type Sp3dQuality,
} from "@/lib/setPiece3d";
import { createSample, planMotion, sample, type BallFlight, type MotionPlan, type Vec2, type Vec3 } from "@/lib/sp3d/motionPlan";
import { boardTimeline, buildPlanInput } from "@/lib/sp3d/setPieceTracks";
import type { ViewTimeline } from "@/lib/sp3d/timeline";
import { SkyFollow } from "./SetPiece3DEnv";
import MatchScene from "./sp3d/MatchScene";
import BallView from "./sp3d/BallView";
import PlayerCrowd, { type BallHandPosition, type CrowdPlayer } from "./sp3d/PlayerCrowd";
import { useEnvTextures, useMotions, usePlayerAssets, useStadiumAsset } from "./sp3d/assets";
import RenderGate from "./sp3d/RenderGate";
import { trajectoryLabels } from "./SetPieceBar";
import { getNumberInk, type PlayerColors } from "./sp3d/playerModel";
import { MATCH_LOOK, softShadowsWork } from "./sp3d/matchLight";
import type { ClipData } from "@/lib/sp3d/pose";

/** 後退の限界と奥の切り取り面（スタジアムの大きさから。読み込みの前後で変わらない） */
const MAX_DISTANCE_M = exteriorFitDistanceM(STADIUM_VIEW.radiusH) * CAMERA_TUNING.exteriorMaxDistanceMult;
const CAMERA_FAR_M = MAX_DISTANCE_M + STADIUM_VIEW.radiusH + CAMERA_TUNING.exteriorFarMarginM;
/** 注視点の水平移動を許す半径（m） */
const PAN_RADIUS_M = STADIUM_VIEW.radiusH + CAMERA_TUNING.panTargetRadiusMarginM;
/** 注視点が動ける範囲。ここから出すと、カメラが芝の下へもぐったり、場外へ出て戻れなくなったりする。
 * 指・マウス・キーの平行移動とズームは、CameraControls がこの箱の中に収める */
const TARGET_BOUNDS = new THREE.Box3(
  new THREE.Vector3(-PAN_RADIUS_M, CAMERA_TUNING.panTargetMinYM, -PAN_RADIUS_M),
  new THREE.Vector3(PAN_RADIUS_M, CAMERA_TUNING.panTargetMaxYM, PAN_RADIUS_M)
);
/** 描くカメラの高さの下限（m）。これより低いと、芝が真横から見えて消える */
const CAMERA_MIN_Y_M = 0.25;

/** 今見えている位置（選手は助走のぶんずれ、ボールは手の中にもある）を out へ */
type Locate = (actor: Actor, out: Vec3) => void;

const REDUCED_MOTION_MQ = "(prefers-reduced-motion: reduce)";

/** OS/ブラウザの「視差効果を減らす」設定を追跡する（TacticsBoard.tsx usePc() と同じ手法） */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(
    () => typeof window !== "undefined" && window.matchMedia(REDUCED_MOTION_MQ).matches
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia(REDUCED_MOTION_MQ);
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** 再生バーが 1 段に収まらない幅（px）。これより狭いときは 2 段に組み替える */
const COMPACT_WIDTH_PX = 620;

/** 3D の表示の幅が狭いか。画面の幅ではなく、置かれた場所の幅で決める（どの画面に置いても使えるように） */
function useCompact(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setCompact(el.clientWidth > 0 && el.clientWidth < COMPACT_WIDTH_PX);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return compact;
}

/** 指で触る端末か（ボタンの大きさと、操作の案内を変える） */
function useTouchDevice(): boolean {
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
  return touch;
}

/* ============================================================
   品質トグル（高/中/軽の3段）。localStorageに記憶する。段ごとの違いは specs/sp3d-models.md §11
   ============================================================ */

const SP3D_QUALITY_KEY = "alfa_sp3d_quality";

/** タッチデバイス（pointer:coarse）または幅<1024pxの端末は「軽量(mobile)」を既定にする
 * （localStorageに保存済みの明示選択が無いとき限定で使う判定。TeamHub.tsx usePc() 等と
 * 同じ1024pxブレークポイントに合わせている）。それ以外（PC相当）は「高(high)」を既定にする。 */
function detectDefaultQuality(): Sp3dQuality {
  if (typeof window === "undefined") return "high";
  const isTouch = window.matchMedia("(pointer: coarse)").matches;
  const isNarrow = !window.matchMedia("(min-width: 1024px)").matches;
  return isTouch || isNarrow ? "mobile" : "high";
}

function readStoredQuality(): Sp3dQuality {
  if (typeof window === "undefined") return "high";
  try {
    const raw = window.localStorage.getItem(SP3D_QUALITY_KEY);
    if (raw === "high" || raw === "medium" || raw === "mobile") return raw;
    // 旧2段階("standard"/"light")の保存値は新3段階へ移行する（high/mobileへの単純写像。
    // "medium"は新規追加の中間段のため旧値からは絶対に出てこない＝移行漏れの心配は無い）。
    // 移行後にsetQualityが呼ばれれば新値("high"/"medium"/"mobile")で上書き保存されるため、
    // この分岐は「旧値が残っている間だけ」通る一時的なものでよい。
    if (raw === "standard") return "high";
    if (raw === "light") return "mobile";
    // 未設定（初回訪問）のときだけデバイス判定で既定を決める。ユーザーが一度でも切り替えれば
    // 以後は明示的な値がstorageに残るため、この分岐には二度と入らない
    // （＝ユーザー切替は従来どおり記憶される）
    return detectDefaultQuality();
  } catch {
    return "high";
  }
}

/** 品質トグルのstate＋localStorage永続化。プライベートブラウズ等でstorageが使えない環境でも
 * 表示切替自体は機能するよう、保存失敗は無視する（機能に支障なし）。 */
function useSp3dQuality(): [Sp3dQuality, (q: Sp3dQuality) => void] {
  const [quality, setQualityState] = useState<Sp3dQuality>(() => readStoredQuality());
  const setQuality = (q: Sp3dQuality) => {
    setQualityState(q);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(SP3D_QUALITY_KEY, q);
    } catch {
      /* 無視（保存できなくても表示は切り替わる） */
    }
  };
  return [quality, setQuality];
}

const QUALITY_LABEL: Record<Sp3dQuality, string> = { high: "高", medium: "中", mobile: "軽" };

function QualityToggle({
  quality,
  onChange,
}: {
  quality: Sp3dQuality;
  onChange: (q: Sp3dQuality) => void;
}) {
  return (
    <div className="sp3dquality" role="group" aria-label="3D表示品質">
      {(["high", "medium", "mobile"] as const).map((q) => (
        <button
          key={q}
          type="button"
          className={`sp3dqbtn${quality === q ? " on" : ""}`}
          onClick={() => onChange(q)}
        >
          {QUALITY_LABEL[q]}
        </button>
      ))}
    </div>
  );
}

/* ============================================================
   操作方法ヘルプUI（Camera UX Overhaul V3、10項）。開閉状態そのものはSetPieceBoard.tsx
   （CameraBar末尾の「操作方法 ?」ボタン。このファイルからは編集できない親コンポーネント）が
   sessionStorageと合わせて保持し、helpOpen/onCloseHelp propsとしてSetPiece3Dへ渡す
   （＝完全な制御コンポーネント。ここではsessionStorageに触れない）。パネル自体はQualityToggle・
   sp3dkickと同じ流儀で.sp3dpitch内のオーバーレイとして描画する（Canvas内の3Dシーンではなく
   普通のDOM）。初回ヒント(useFirst3dHint)はこのパネルの開閉とは独立に、3Dを開いたセッション
   初回だけ自動表示するトーストのための小さな状態で、SetPiece3D本体がローカルに持つ。
   ============================================================ */

const SP3D_HINT_KEY = "alfa_sp3d_hint_shown";
/** 初回ヒントトーストを表示している時間（ms） */
const SP3D_HINT_DURATION_MS = 6000;

/** 3Dを開いたセッション初回のみtrueを返し、約6秒後に自動でfalseへ戻すフック。
 * sessionStorageに一度でも記録があれば以後は常にfalse（タブを閉じるまで再表示しない）。
 * プライベートブラウズ等でstorageが使えない環境でも表示自体は機能するよう、
 * 読み書き失敗は無視する（＝毎回表示されるだけで、機能に支障はない）。
 * 開発用のサーバーでは、React の StrictMode が effect を 2 回動かす。2 回目が「もう出した」と
 * 読んでそのまま終わると、消す時計が無くなって出たままになるので、自分が出したことを ref で覚える。 */
function useFirst3dHint(): boolean {
  const [show, setShow] = useState(false);
  const mine = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!mine.current) {
      let alreadyShown = false;
      try {
        alreadyShown = window.sessionStorage.getItem(SP3D_HINT_KEY) === "1";
      } catch {
        alreadyShown = false;
      }
      if (alreadyShown) return;
      mine.current = true;
      try {
        window.sessionStorage.setItem(SP3D_HINT_KEY, "1");
      } catch {
        /* 無視（保存できなくても今回の表示自体はそのまま行う） */
      }
    }
    setShow(true);
    const timer = window.setTimeout(() => setShow(false), SP3D_HINT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return show;
}

/** 操作方法ヘルプパネル本体。仕様10章どおり「マウス/トラックパッド/キーボード」の3見出し
 * （指で触る端末では、指の操作だけを出す）。
 * キーボード行はキーキャップ風の.sp3dkbdスパンで表す。右上の×で閉じる（onClose、任意）。
 * open=falseのときは何も描画しない（親のhelpOpenで完全に制御される） */
function HelpPanel({ open, touch, onClose }: { open: boolean; touch: boolean; onClose?: () => void }) {
  if (!open) return null;
  if (touch) {
    return (
      <div className="sp3dhelp" role="dialog" aria-label="操作方法">
        <button type="button" className="sp3dhelp-close" onClick={onClose} aria-label="閉じる">
          ×
        </button>
        <div className="sp3dhelp-h">指の操作</div>
        <div className="sp3dhelp-row">1本指で動かす — 視点回転</div>
        <div className="sp3dhelp-row">2本指で動かす — 平行移動</div>
        <div className="sp3dhelp-row">2本指を広げる／縮める — ズーム</div>
        <div className="sp3dhelp-row">選手・ボールを押したまま動かす — 位置を変える</div>
      </div>
    );
  }
  return (
    <div className="sp3dhelp" role="dialog" aria-label="操作方法">
      <button type="button" className="sp3dhelp-close" onClick={onClose} aria-label="閉じる">
        ×
      </button>
      <div className="sp3dhelp-h">マウス</div>
      <div className="sp3dhelp-row">左ドラッグ — 視点回転</div>
      <div className="sp3dhelp-row">右ドラッグ — 平行移動</div>
      <div className="sp3dhelp-row">ホイール／中ボタンドラッグ — ズーム</div>
      <div className="sp3dhelp-row">ダブルクリック — 選手/ボールへフォーカス</div>
      <div className="sp3dhelp-row">選手/ボールを左ドラッグ — 位置を変える</div>
      <div className="sp3dhelp-h">トラックパッド</div>
      <div className="sp3dhelp-row">クリック＋1本指ドラッグ — 視点回転</div>
      <div className="sp3dhelp-row">2本指移動 — 平行移動</div>
      <div className="sp3dhelp-row">ピンチ — ズーム</div>
      <div className="sp3dhelp-note">MacBookトラックパッド／Windowsタッチパッド対応</div>
      <div className="sp3dhelp-h">キーボード</div>
      <div className="sp3dhelp-row">
        <span className="sp3dkbd">W</span>
        <span className="sp3dkbd">A</span>
        <span className="sp3dkbd">S</span>
        <span className="sp3dkbd">D</span>
        <span>前後左右へ移動（↑↓←→でも可）</span>
      </div>
      <div className="sp3dhelp-row">
        <span className="sp3dkbd">Q</span>
        <span className="sp3dkbd">E</span>
        <span>上下移動</span>
      </div>
      <div className="sp3dhelp-row">
        <span className="sp3dkbd">Shift</span>
        <span>高速移動</span>
      </div>
      <div className="sp3dhelp-row">
        <span className="sp3dkbd">R</span>
        <span>視点リセット</span>
      </div>
      <div className="sp3dhelp-row">
        <span className="sp3dkbd">F</span>
        <span>選択中の選手/ボールへフォーカス</span>
      </div>
    </div>
  );
}

const TEXT_PX: Record<string, number> = { s: 11, m: 14, l: 18 };

/** テキスト図形の床ビルボード。drei Text(troika)はデフォルトフォントをCDNから取得するため、
 * このアプリの自己完結な静的書き出し（next.config.mjs の output:"export"）方針に合わせ、
 * アプリ既存フォントで描く drei Html を使う（ネットワーク非依存・常にカメラへ正対） */
function TextShapeLabel({ shape, dims }: { shape: TextShape; dims: PitchDims }) {
  const x = boardXToWorldX(shape.x, dims);
  const z = boardYToWorldZ(shape.y, dims);
  const col = shape.color ?? "#ffe27a";
  return (
    <Html position={[x, 0.06, z]} center pointerEvents="none" zIndexRange={[10, 0]}>
      <div className="sp3d-zonetext" style={{ fontSize: TEXT_PX[shape.size ?? "m"], borderColor: col, color: col }}>
        {shape.text}
      </div>
    </Html>
  );
}

function useVisibleShapes(): Shape[] {
  const board = useBoard();
  return (board.state.shapes ?? []).filter((s) => s.step == null || s.step === board.viewStep);
}

function ShapesFloor({ dims }: { dims: PitchDims }) {
  const shapes = useVisibleShapes();
  return (
    <group>
      {shapes.map((s) => {
        // ゾーンの塗りは 3D では出さない（芝と選手が見えにくくなるため）。文字だけを床の上に出す
        if (s.kind === "text") return <TextShapeLabel key={s.id} shape={s} dims={dims} />;
        return null;
      })}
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
}: {
  move: Move;
  color: string;
  dims: PitchDims;
  /** ボールの線は、3D のボールが実際に通る所へ引く（盤面の線は、持つ人の 3m 先から始まるため） */
  flight?: BallFlight;
}) {
  // drei の Line は、点の並びが新しくなるたびに材質も捨てて作り直す。線が変わったときだけ、新しい並びを渡す
  const pts = useMemo(() => {
    if (!flight) return move.path.map((p) => floorPoint(boardToWorld(p, dims)));
    const at = { x: 0, y: 0, z: 0 };
    return Array.from({ length: FLIGHT_POINTS + 1 }, (_, i) => {
      flight.at((flight.reach * i) / FLIGHT_POINTS, at);
      return floorPoint(at);
    });
  }, [move.path, flight, dims]);
  if (pts.length < 2) return null;
  const dashed = moveKind(move) === "pass";
  return (
    <Line
      points={pts}
      color={color}
      lineWidth={0.05}
      worldUnits
      dashed={dashed}
      dashSize={dashed ? 1.1 : undefined}
      gapSize={dashed ? 0.7 : undefined}
      transparent
      opacity={0.65}
    />
  );
}

function MovesFloor({ dims, plan }: { dims: PitchDims; plan: MotionPlan }) {
  const board = useBoard();
  const moves = board.state.moves.filter((m) => (m.step ?? 0) === board.viewStep);
  // 3Dドラッグで描いている途中のルート（tempDraw）もライブで床に描く
  const temp = board.tempDrawRef.current;
  return (
    <group>
      {moves.map((m, i) => (
        <MoveLine3D
          key={i}
          move={m}
          color={actorColor(m.actor, board.state.slots)}
          dims={dims}
          flight={flightOf(plan, ballMovesOf(board.state.moves).indexOf(m))}
        />
      ))}
      {temp && temp.pts.length > 1 && (
        <Line
          points={temp.pts.map((pt) => {
            const w = boardToWorld(pt, dims);
            return [w.x, 0.018, w.z] as [number, number, number];
          })}
          color="#ffe27a"
          lineWidth={0.06}
          worldUnits
          transparent
          opacity={0.9}
        />
      )}
    </group>
  );
}

/* ============================================================
   選手：色・顔と髪の割り当て。読み込めなかったときの簡単な人の形
   ============================================================ */

type KitName = "own" | "opp" | "gk" | "oppgk";
const KITS: Record<KitName, Pick<PlayerColors, "jersey" | "jersey2" | "shorts" | "shorts2" | "socks" | "socks2" | "number">> = {
  own: { jersey: OWN_KIT_JERSEY, jersey2: "#f2f4f6", shorts: "#eef1f5", shorts2: OWN_KIT_JERSEY, socks: "#12402c", socks2: "#f2f4f6", number: "#ffffff" },
  opp: { jersey: "#f4f6f8", jersey2: "#1c2733", shorts: "#1c2733", shorts2: "#f4f6f8", socks: "#f4f6f8", socks2: "#1c2733", number: "#16212c" },
  gk: { jersey: "#ffd23f", jersey2: "#20242b", shorts: "#20242b", shorts2: "#ffd23f", socks: "#ffd23f", socks2: "#20242b", number: "#16212c" },
  oppgk: { jersey: "#ff7a1a", jersey2: "#20242b", shorts: "#20242b", shorts2: "#ff7a1a", socks: "#ff7a1a", socks2: "#20242b", number: "#16212c" },
};
const SKIN = ["#e8b894", "#d39b73", "#a5714c"];
const HAIR = ["#241c17", "#3a281d", "#5a3d2a"];
const GEAR = { boots: "#1b1e24", boots2: "#e9edf2", gloves: "#f2f4f6", gloves2: "#1f6bff" };

/** seed（並びの番号）だけで決まる見た目。同じ選手はいつも同じ顔になる */
function crowdPlayer(id: string, kit: KitName, number: string, seed: number): CrowdPlayer {
  return {
    id,
    number,
    colors: { ...KITS[kit], ...GEAR, skin: SKIN[[0, 0, 1, 0, 1, 2, 0, 1][seed % 8]], hair: HAIR[(seed * 5 + 1) % 7 % HAIR.length] },
    parts: { head: (seed * 7 + 2) % 3, hair: (seed * 3 + 1) % 5, keeper: kit === "gk" || kit === "oppgk" },
  };
}

/** 選手のファイルが読めなかったときの人の形（胴・頭・背番号） */
function FallbackPlayers({
  plan,
  players,
  getTime,
  onDown,
  onFocus,
}: {
  plan: MotionPlan;
  players: CrowdPlayer[];
  getTime: () => number;
  onDown: (id: string, e: ThreeEvent<PointerEvent>) => void;
  onFocus: (id: string, e: ThreeEvent<MouseEvent>) => void;
}) {
  const groups = useRef(new Map<string, THREE.Group>());
  const out = useMemo(createSample, []);
  useFrame(() => {
    for (const p of players) {
      const g = groups.current.get(p.id);
      const s = g && sample(plan, p.id, getTime(), out);
      if (!g || !s) continue;
      g.position.set(s.x, 0, s.z);
      g.rotation.y = s.yaw;
    }
  }, -0.5);
  return (
    <>
      {players.map((p) => (
        <group
          key={p.id}
          ref={(g) => {
            if (g) groups.current.set(p.id, g);
            else groups.current.delete(p.id);
          }}
          onPointerDown={(e) => onDown(p.id, e)}
          onDoubleClick={(e) => onFocus(p.id, e)}
        >
          <mesh position-y={0.75} castShadow>
            <capsuleGeometry args={[0.23, 0.95, 4, 12]} />
            <meshStandardMaterial color={p.colors.jersey} />
          </mesh>
          <mesh position-y={1.62} castShadow>
            <sphereGeometry args={[0.15, 16, 12]} />
            <meshStandardMaterial color={p.colors.skin} />
          </mesh>
          {p.number && (
            <mesh position={[0, 1.05, -0.235]} scale-y={-1}>
              <planeGeometry args={[0.3, 0.3]} />
              <meshBasicMaterial color={p.colors.number} alphaMap={getNumberInk(p.number)} transparent side={THREE.DoubleSide} />
            </mesh>
          )}
        </group>
      ))}
    </>
  );
}

/* ============================================================
   見る時刻（3D の秒）。盤面の時計（BoardProvider）は共有のまま、3D だけが読み替える
   ・再生中：盤面の時刻を 3D の時刻へ（timeline.ts。人が走る間は、盤面の時計をゆっくり進める）
   ・再生の前：助走のぶん -leadIn → 0（待たせる口 preRoll。時刻の表示は 0.0 のまま）
   ・止まっていて時計が 0：-leadIn（助走の前の立ち方）
   ・終わり：時計が total で止まったら total → plan.end まで進めて止める
   ============================================================ */
function useViewClock(
  plan: MotionPlan,
  time: ViewTimeline,
  reducedMotion: boolean,
  invalidateRef: React.RefObject<(() => void) | null>
) {
  const board = useBoard();
  const latest = useRef({ board, plan, time, reducedMotion });
  latest.current = { board, plan, time, reducedMotion };
  const view = useRef(board.getTime() > 0 ? time.toView(board.getTime()) : -plan.leadIn);
  const wait = useRef<{ elapsed: number; go: () => void } | null>(null);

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
      if (latest.current.plan.leadIn > 0) wait.current = { elapsed: 0, go };
      else go();
    };
    return () => {
      preRoll.current = null;
      // 待たせたまま 3D を閉じたら、2D はすぐ始める
      wait.current?.go();
      wait.current = null;
    };
  }, [preRoll]);
  useEffect(() => {
    if (!board.isPlaying) wait.current = null; // 待っている間の停止
  }, [board.isPlaying]);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let tail = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const { board: b, plan: p, time: map, reducedMotion: still } = latest.current;
      const t = b.getTime();
      let v = map.toView(t);
      let ended = false;
      const w = wait.current;
      if (w && t === 0) {
        w.elapsed += dt * b.speed;
        if (w.elapsed >= p.leadIn) {
          wait.current = null;
          w.go();
        } else v = w.elapsed - p.leadIn;
      } else if (!b.isPlaying) {
        wait.current = null;
        if (t <= 0) v = -p.leadIn;
        else if (t >= map.boardTotal - 1e-6) {
          ended = true;
          tail = still ? p.end - p.total : Math.min(p.end - p.total, tail + dt * b.speed);
          v = p.total + Math.max(0, tail);
        }
      }
      if (!ended) tail = 0;
      if (v !== view.current) {
        view.current = v;
        invalidateRef.current?.();
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [invalidateRef]);

  return useMemo(() => () => view.current, []);
}

/** ワールド座標(tx,ty,tz)へカメラをフォーカスする。今の見る向きを保ったまま、
 * CAMERA_TUNING.focusMaxDistanceM まで寄る（それより近ければ距離はそのまま）。 */
function focusWorldPoint(
  controls: CameraControlsImpl,
  tx: number,
  ty: number,
  tz: number,
  enableTransition: boolean
): void {
  const camPos = new THREE.Vector3();
  const oldTarget = new THREE.Vector3();
  controls.getPosition(camPos);
  controls.getTarget(oldTarget);
  const dir = camPos.sub(oldTarget);
  const curDist = dir.length();
  if (curDist < 1e-6) return;
  dir.divideScalar(curDist);
  const nextDist = Math.max(controls.minDistance, Math.min(curDist, CAMERA_TUNING.focusMaxDistanceM));
  void controls.setLookAt(tx + dir.x * nextDist, ty + dir.y * nextDist, tz + dir.z * nextDist, tx, ty, tz, enableTransition);
}

/* ============================================================
   ダブルクリックで注視点を移動する透明な地面プレーン。カメラ位置自体は動かさず、
   CameraControls.setTarget(...)のsmoothTime内蔵イージングで注視点だけを移動する
   （reduced-motionはenableTransition=falseで即時ジャンプ。自前のlerpループは持たない）。
   ============================================================ */

const CLICK_PLANE_GEOM = new THREE.PlaneGeometry(400, 400);
const CLICK_PLANE_MAT = new THREE.MeshBasicMaterial({ visible: false });
const rayScratch = { caster: new THREE.Raycaster(), ndc: new THREE.Vector2() };

/** 選手・ボールをつかんでいる間の状態。放すまで盤面は変えない（絵だけを指の下で動かす） */
export interface Drag3DState {
  actor: Actor;
  mode: "move" | "route";
  /** つかんだ指。ほかの指では動かない */
  pointerId: number;
  /** 押した所（画面の px）。slop より動いて初めて、つかんだとみなす */
  down: { x: number; y: number; slop: number };
  /** 指のいまの所（画面の px） */
  now: { x: number; y: number };
  moved: boolean;
  /** 描いている線（盤面の %） */
  pts: Point[];
  /** つかんだ所の高さと、足元からの横のずれ（m）。動かしている間、つかんだ所を指の下に保つ */
  grab: Vec3;
  /** 始めに見えていた所と、いま指の下で見せている所（m） */
  seen: Vec2;
  at: Vec2;
  /** タッチラインに沿ってだけ動かす（スローインの人とボール） */
  alongLine: boolean;
}

/** キック調整で押した所。放すまでに動いたら、視点の操作とみなす */
interface KickPress {
  pointerId: number;
  down: { x: number; y: number; slop: number };
  target: Point;
}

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
  /** 動かした先で放した */
  onPlace: (d: Drag3DState) => void;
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
      if (d.mode === "move") onDragging(d.actor);
    }
    const rect = gl.domElement.getBoundingClientRect();
    rayScratch.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2);
    rayScratch.caster.setFromCamera(rayScratch.ndc, camera);
    const at = grabbedPoint(rayScratch.caster.ray, d.grab);
    if (!at) return;
    const bp = worldToBoardPct(at.x, at.z, dims);
    if (d.mode === "route") {
      const last = d.pts[d.pts.length - 1];
      if (Math.hypot(bp.x - last.x, bp.y - last.y) > 2.2) {
        d.pts.push(bp);
        board.setTempDraw({ actor: d.actor, pts: d.pts.slice() });
      }
    } else {
      const w = boardToWorld(bp, dims);
      if (!d.alongLine) d.at.x = w.x;
      d.at.z = w.z;
    }
    invalidate();
  };

  /** 放した（commit）・取り消した */
  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    dragRef.current = null;
    if (d.mode === "route") {
      const path = straightenIfLine(simplify(d.pts));
      if (commit && path.length >= 2) board.addMove(d.actor, path);
      board.setTempDraw(null);
    } else if (commit && d.moved) onPlace(d);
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
/* ============================================================
   カメラ制御（プリセット間をdrei CameraControls.setLookAt(...)のsmoothTime内蔵イージングで
   移動。reduced-motionはenableTransition=falseで即時ジャンプ）。位置/注視点の遷移自体は
   CameraControls側の毎フレームupdate()に任せるため、ここでは「遷移先を1回セットするだけ」
   （自前のlerpループは持たない）。fovだけはcamera-controlsが扱わないため、既存どおり短い
   cubicイージングをuseFrameで維持する。
   replayプリセットは遷移完了後、reduced-motionでない間だけ毎フレーム controls.rotate(...) で
   注視点まわりに自動オービットする（reduced-motionでは仕様どおり無効＝開始姿勢のまま静止）。
   drei CameraControlsは内部でupdate/wake/control系イベントを自動購読してinvalidate()する
   （node_modules/@react-three/drei/core/CameraControls.js実装で確認済み）ため、遷移中・
   オービット中の継続invalidateはdrei任せでよい。ここでの明示invalidate()は「遷移を開始した
   最初の1フレーム」を確実に描画させるためのキック役（frameloop="demand"は最初のinvalidate()
   が無いと何も始まらない）。
   ============================================================ */

function CameraController({
  preset,
  reducedMotion,
  controlsRef,
  dims,
  resetNonce,
}: {
  preset: CameraPresetId;
  reducedMotion: boolean;
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  dims: PitchDims;
  /** 視点のボタン・「リセット」・「キック調整」を押すたびに増える値。presetが同値のままでも、
   * これが変わればプリセット遷移を強制的に再適用する（React stateの同値bailoutを迂回する）。 */
  resetNonce: number;
}) {
  const board = useBoard();
  const { camera, invalidate, size } = useThree();
  // 遷移開始時点の最新state("s"を読むためだけ。依存配列には入れず、preset変更時にのみ読む)
  const stateRef = useRef(board.state);
  stateRef.current = board.state;
  // 実際のCanvas実寸（px）。プリセットの画角と位置を決める縦横比の元。sizeは
  // useThree()のstore経由でリサイズのたびに新しい値になるが、下の遷移用useEffectの
  // 依存配列には入れない（プリセット切替時にのみ再計算したいため）のでrefで最新値を保持する。
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // プリセットごとのFOV遷移（three.jsのCamera型はPerspective/Orthographicの合併型のため、
  // このCanvasは常にPerspectiveCameraで構成している前提でキャストする）
  const fromFov = useRef(50);
  const toFov = useRef(50);
  const t = useRef(1);
  const mounted = useRef(false);
  /** プリセットで決めた姿勢。いまの姿勢と違えば、人が動かしている */
  const posed = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const now = useRef({ position: new THREE.Vector3(), target: new THREE.Vector3() });

  const applyPreset = (id: CameraPresetId, enableTransition: boolean) => {
    const aspect = sizeRef.current.height > 0 ? sizeRef.current.width / sizeRef.current.height : undefined;
    const pose = computeCameraPreset(id, stateRef.current, dims, aspect);
    const controls = controlsRef.current;
    const pcam = camera as THREE.PerspectiveCamera;
    // プリセット姿勢の距離をminDistance/maxDistanceへ事前クランプする。setLookAt()は
    // 半径をクランプしない一方dollyTo()はクランプするため、姿勢が制限外のままだと
    // 「適用直後の最初のホイール1ノッチでいきなり制限値まで飛ぶ」実測不具合になる
    // （例: 地上カメラの距離1.82<min2、フォールバック時の俯瞰45°170.8>旧max120）。
    let [px, py, pz] = pose.position;
    const [tx, ty, tz] = pose.target;
    if (controls) {
      const dx = px - tx;
      const dy = py - ty;
      const dz = pz - tz;
      const d = Math.hypot(dx, dy, dz) || 1;
      const lo = controls.minDistance + 0.2;
      const hi = Math.max(lo, controls.maxDistance - 0.5);
      const cd = Math.min(hi, Math.max(lo, d));
      if (cd !== d) {
        const s = cd / d;
        px = tx + dx * s;
        py = ty + dy * s;
        pz = tz + dz * s;
      }
    }
    void controls?.setLookAt(px, py, pz, tx, ty, tz, enableTransition);
    if (controls) {
      posed.current = {
        position: controls.getPosition(new THREE.Vector3(), true),
        target: controls.getTarget(new THREE.Vector3(), true),
      };
    }
    if (enableTransition) {
      fromFov.current = pcam.fov;
      toFov.current = pose.fov;
      t.current = 0;
    } else {
      pcam.fov = pose.fov;
      pcam.updateProjectionMatrix();
      t.current = 1;
    }
    invalidate();
  };

  useEffect(() => {
    controlsRef.current?.setBoundary(TARGET_BOUNDS);
  }, [controlsRef]);

  useEffect(() => {
    if (!mounted.current) {
      // 初回マウント：Canvasの初期カメラ位置・画角と揃えるだけなので遷移させない
      mounted.current = true;
      applyPreset(preset, false);
      return;
    }
    applyPreset(preset, !reducedMotion);
    // preset切替の瞬間・dims(format)切替の瞬間・resetNonce変化の瞬間にのみ再計算する
    // （board.state の他の変化には追従させない設計。dimsはformatが変わらない限り同一
    // オブジェクト参照のまま＝getPitchDimsが固定テーブルを返すため、通常のboard.state更新
    // では再発火しない。resetNonceは、同じ視点のボタンをもう一度押したときに合わせ直すための
    // トリガー）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, reducedMotion, camera, controlsRef, invalidate, dims, resetNonce]);

  // Canvas の大きさが変わったとき（スマホの回転・ウィンドウの伸び縮み）は、選んでいるプリセットを
  // 新しい縦横比で決め直す。人が視点を動かしたあとは、そのまま変えない。
  // 「実際に大きさが変わった時」だけ動かすこと：プリセットの切り替えでもこの effect は動くので、
  // 前の大きさと比べないと、切り替えのなめらかな移動を即時の移動で上書きしてしまう
  const prevSizeRef = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const prev = prevSizeRef.current;
    prevSizeRef.current = { w: size.width, h: size.height };
    if (!prev || (prev.w === size.width && prev.h === size.height)) return;
    const controls = controlsRef.current;
    const was = posed.current;
    if (!controls || !was || preset === "replay") return;
    const { position, target } = now.current;
    controls.getPosition(position, true);
    controls.getTarget(target, true);
    if (position.distanceTo(was.position) > 0.05 || target.distanceTo(was.target) > 0.05) return;
    applyPreset(preset, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height, preset, dims, camera, controlsRef, invalidate]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (t.current < 1) {
      t.current = Math.min(1, t.current + delta / 0.7);
      const e = 1 - Math.pow(1 - t.current, 3);
      const pcam = camera as THREE.PerspectiveCamera;
      pcam.fov = fromFov.current + (toFov.current - fromFov.current) * e;
      pcam.updateProjectionMatrix();
      invalidate();
    }
    if (preset === "replay" && !reducedMotion && controls) {
      void controls.rotate(delta * CAMERA_TUNING.replayOrbitAngularSpeedRadPerSec, 0, false);
      invalidate();
    }
  });

  return null;
}
/* ============================================================
   客席の中と芝の下へ入らないようにする。前の壁より外へ出たカメラは、席の傾き（その先は屋根）より上へ上げる。
   描く位置だけを直す（操作の側の値は変えないので、戻せば元の高さへ戻る）。
   ============================================================ */
function StadiumGuard({ controlsRef }: { controlsRef: React.RefObject<CameraControlsImpl | null> }) {
  const target = useRef(new THREE.Vector3());
  useFrame(({ camera }) => {
    const p = camera.position;
    const minY = Math.max(CAMERA_MIN_Y_M, standClearanceY(p.x, p.z));
    if (p.y >= minY || !controlsRef.current) return;
    p.y = minY;
    controlsRef.current.getTarget(target.current, false);
    camera.lookAt(target.current);
    camera.updateMatrixWorld();
  }, -0.9);
  return null;
}

/* ============================================================
   wheel正規化層（トラックパッド1級対応、2項）。drei CameraControlsはmouseButtons.wheel=NONE
   にしているためwheelイベントを一切処理しない（node_modules/camera-controls側の実装でも
   wheel===NONEのときevent.preventDefault()すら呼ばれないことを確認済み）。ここで独自に
   canvas要素へ直接(passive:false, capture)wheelリスナーを張り、classifyWheelGesture（three
   非依存の純粋関数、lib/setPiece3d.ts）で分類してからcontrols.dolly系/truck系を呼び分ける。
   canvas上のイベントなので常にpreventDefault()してよい（ページスクロールへは波及しない）。
   ドラッグ中（トークンドラッグでcontrols.enabled=falseの間）は無視する（7項と同じ排他）。
   ============================================================ */
function WheelNormalizer({ controlsRef }: { controlsRef: React.RefObject<CameraControlsImpl | null> }) {
  const { gl, camera, invalidate } = useThree();
  // 直近のwheelイベント時刻（ms）。classifyWheelGestureへ「直近連続イベントか」を渡すための
  // 状態はrefで管理する（判定ヘルパー自体は純粋関数のまま、状態を持たせない）。
  const lastEventTimeRef = useRef(0);
  // レイキャスト用の使い回しオブジェクト（毎イベントの生成を避ける）
  const scratchRef = useRef({
    raycaster: new THREE.Raycaster(),
    groundPlane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    hit: new THREE.Vector3(),
    target: new THREE.Vector3(),
    ndc: new THREE.Vector2(),
  });

  useEffect(() => {
    const canvas = gl.domElement;
    const onWheel = (e: WheelEvent) => {
      // canvas上のホイールは常にページスクロールへ渡さない
      e.preventDefault();
      const controls = controlsRef.current;
      if (!controls || !controls.enabled) return;
      const now = performance.now();
      const recentContinuous = now - lastEventTimeRef.current < CAMERA_TUNING.wheelContinuousWindowMs;
      lastEventTimeRef.current = now;
      const kind = classifyWheelGesture(e, recentContinuous);
      if (kind === "trackpadPan") {
        // 2本指パン: 距離比例のtruck（近距離で精密・遠距離で速い）
        const k = controls.distance * CAMERA_TUNING.trackpadPanFactorPerDistance;
        void controls.truck(e.deltaX * k, e.deltaY * k, false);
      } else {
        // pinch（Ctrl+ホイール）・wheelZoom（通常マウスホイール）とも乗算dolly（距離比例・過冲なし）。
        // pinchのdeltaYはdeltaModeでpx換算に正規化する（deltaMode=1のCtrl+マウスホイールが
        // px入力の約1/8の速度になっていた実測不具合の対策）。
        const dyNorm =
          e.deltaY *
          (e.deltaMode === 1 ? CAMERA_TUNING.wheelDeltaLinePx : e.deltaMode === 2 ? CAMERA_TUNING.wheelDeltaPagePx : 1);
        const factor =
          kind === "pinch"
            ? Math.exp(dyNorm * CAMERA_TUNING.wheelCtrlPinchFactor)
            : Math.exp((e.deltaY > 0 ? 1 : -1) * CAMERA_TUNING.wheelMouseDollyFactor);
        // ズームイン時はカーソル直下の地面点へ注視点を引き寄せる（dolly-to-cursor相当）。
        // これが無いと「全景」など注視点が空中・遠方にある状態から寄り切っても
        // 何もない空間に着地する（実測: 全景→ズームインでセンターサークル上空17mの空中）。
        // ズームアウト時は注視点を動かさない（一般的なdolly-to-cursorと同じ非対称）。
        if (factor < 1) {
          const s = scratchRef.current;
          const rect = canvas.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            s.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -(((e.clientY - rect.top) / rect.height) * 2 - 1));
            s.raycaster.setFromCamera(s.ndc, camera);
            const hit = s.raycaster.ray.intersectPlane(s.groundPlane, s.hit);
            if (hit && Number.isFinite(hit.x) && Math.abs(hit.x) <= PAN_RADIUS_M && Math.abs(hit.z) <= PAN_RADIUS_M) {
              controls.getTarget(s.target);
              // setTarget は範囲を見ないので、ここで収める
              TARGET_BOUNDS.clampPoint(s.target.lerp(hit, (1 - factor) * 0.9), s.target);
              void controls.setTarget(s.target.x, s.target.y, s.target.z, false);
            }
          }
        }
        // setTargetで距離（=カメラ-注視点間）が変わるため、dollyToは現在値から掛け直す。
        // dollyTo()自体がminDistance/maxDistanceへ内部クランプするため追加クランプは不要。
        void controls.dollyTo(controls.distance * factor, false);
      }
      invalidate();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => canvas.removeEventListener("wheel", onWheel, { capture: true });
  }, [gl, camera, controlsRef, invalidate]);

  return null;
}
/* ============================================================
   キーボードフリーカメラ（Camera UX Overhaul V3、3項）。W/A/S/D=前後左右・Q/E=上下・
   Shift=高速・R=視点リセット・F=選択中トークン/ボールへフォーカス。SetPiece3Dマウント中のみ
   windowへkeydown/keyupを登録する（Canvasやcanvas要素へフォーカスを当てる操作をユーザーに
   要求しない＝V3仕様「小さな見えないフォーカスターゲットをクリックさせない」を満たす）。
   ============================================================ */

/** キー移動として扱うキー（WASD/QE+矢印）のcode集合。preventDefault対象でもある
 * （矢印はページスクロールを止める必要があるが、編集要素にフォーカスがあるときは
 * isEditableEventTargetで弾かれるためこのSetへは到達しない＝編集要素では絶対に
 * preventDefaultしない、という要求を自然に満たす）。 */
const KEY_MOVE_CODES = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyQ",
  "KeyE",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/** イベントターゲット（またはその祖先）が編集可能要素かどうか。input/textarea/select/
 * contenteditable=true/role=textboxのいずれかを祖先方向へ辿って判定する（子孫要素に
 * フォーカスがあるケース＝target自身がそれらでなくても、それらの内部にある場合を含む）。
 * キーボードカメラ操作はテキスト入力中には絶対に発火してはならないため、この判定にヒットした
 * keydownはpreventDefaultも一切せずそのまま無視する。 */
function isEditableEventTarget(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el) {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.getAttribute("contenteditable") === "true") return true;
    if (el.getAttribute("role") === "textbox") return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * キーボードでのフリーカメラ移動＋リセット＋フォーカス。押下状態はrefのSet（KeyW/KeyA/…の
 * event.code）で保持し、useFrame内で速度ベクトルへ変換→camera-controlsのforward/truck/elevateへ
 * 直接書き込む（Reactの再レンダーは一切発生させない＝WheelNormalizer/CameraControllerと同じ
 * 「refとuseFrameで完結させ、stateを更新しない」流儀。13項の性能要件）。
 *
 * 無視条件（該当時は何もせず、preventDefaultもしない）: e.repeat（自動リピート。連続移動は
 * このコンポーネント自身のuseFrameで作るため、ブラウザのキーリピートは使わない）・
 * e.isComposing（IME変換中）・イベントターゲットが編集可能要素/その子孫
 * （isEditableEventTarget）。R（視点リセット）だけはこれらのうちcontrols.enabled===false
 * （トークンドラッグ中）の判定を通過させる＝ドラッグ中断でcontrols.enabledがstaleに
 * なった場合の回復役も兼ねるため。それ以外（WASD/QE/矢印/F）はcontrols.enabled===falseの間
 * （ドラッグ中）は無視する（7項と同じ排他）。
 *
 * 速度: base = clamp(controls.distance × keySpeedPerDistance, keySpeedMinMps, keySpeedMaxMps)、
 * Shift押下でkeyShiftMult倍。目標速度への追従は時定数keyAccelTimeSの一次遅れ
 * （v += (vTarget-v) × min(1, delta/keyAccelTimeS)）でハードな加減速を避ける。
 * 注視点は TARGET_BOUNDS の中に収まる（CameraControls 側で効く）。
 */
function KeyboardFlyController({
  controlsRef,
  locate,
  reducedMotion,
  onReset,
}: {
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  locate: Locate;
  reducedMotion: boolean;
  /** R押下時に呼ぶ（SetPieceBoard側がresetNonceを進める既存のリセット経路）。任意（未指定時はR
   * を押してもcontrols.enabled復帰のみ行う） */
  onReset?: () => void;
}) {
  const board = useBoard();
  const { invalidate } = useThree();
  // 押下中キー（event.code）の集合。Reactの再レンダーを経由しない（useFrameから直接読む） */
  const pressedRef = useRef<Set<string>>(new Set());
  const shiftRef = useRef(false);
  const velocityRef = useRef(new THREE.Vector3());
  // 最新propsをrefへミラーする（CameraControllerのstateRef.current = board.stateと同じ手法）。
  // これによりwindowリスナー登録useEffectの依存配列を空のままにでき、
  // reducedMotion/onResetが変わるたびにリスナーを張り直さずに済む。
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;

  // F: 選択中トークン（selActorがslot番号 or opp文字列）があればその現在位置、
  // 無ければ（未選択、またはselActorが"ball"）ボール位置へ。実際のカメラ操作は
  // focusWorldPoint（トークンdblclickフォーカスと共用）へ委譲する。
  const doFocus = () => {
    const controls = controlsRef.current;
    if (!controls) return;
    const sel = board.selActor;
    const focusActor: Actor =
      typeof sel === "number" || (typeof sel === "string" && sel.startsWith("opp")) ? sel : "ball";
    const at = { x: 0, y: 0, z: 0 };
    locate(focusActor, at);
    focusWorldPoint(controls, at.x, 1.0, at.z, !reducedMotionRef.current);
    invalidate();
  };
  const doFocusRef = useRef(doFocus);
  doFocusRef.current = doFocus;

  useEffect(() => {
    const clearAll = () => {
      pressedRef.current.clear();
      shiftRef.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Shiftは押されているキーに関わらず毎keydownで最新値を反映する（後からShiftを
      // 押し足す/離す操作が、既に押しっぱなしのWASDへ即座に反映されるようにするため）
      shiftRef.current = e.shiftKey;
      if (e.repeat || e.isComposing) return;
      if (isEditableEventTarget(e.target)) return;
      const code = e.code;
      if (code === "KeyR") {
        // Rはcontrols.enabled===falseの間（ドラッグ中断でstaleになったケース含む）でも
        // 常に処理する＝視点リセットが回復手段を兼ねる
        onResetRef.current?.();
        const controls = controlsRef.current;
        if (controls) controls.enabled = true;
        invalidate();
        return;
      }
      const controls = controlsRef.current;
      if (!controls || !controls.enabled) return; // ドラッグ中は無視（7項と同じ排他）
      if (code === "KeyF") {
        doFocusRef.current();
        return;
      }
      if (KEY_MOVE_CODES.has(code)) {
        pressedRef.current.add(code);
        e.preventDefault(); // 矢印のページスクロールを防止
        invalidate(); // frameloop="demand": 押下開始のフレームを確実にキックする
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      shiftRef.current = e.shiftKey;
      // keyupはisEditableEventTarget判定をしない: フォーカスが入力欄へ移った後にkeyupが
      // 来ても必ずpressedRef から取り除く（そうしないと「離しても動き続ける」スタックの
      // 原因になる。Setからの削除は未追加キーに対しても無害なno-op）
      pressedRef.current.delete(e.code);
    };
    const onBlur = () => clearAll();
    const onVisibility = () => {
      if (document.hidden) clearAll();
    };
    // window.blur・visibilitychange(hidden)・pointercancelで全クリア（スタック防止）
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointercancel", clearAll);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointercancel", clearAll);
      pressedRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const pressed = pressedRef.current;
    const hasInput = pressed.size > 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (hasInput) {
      if (pressed.has("KeyW") || pressed.has("ArrowUp")) tz += 1;
      if (pressed.has("KeyS") || pressed.has("ArrowDown")) tz -= 1;
      if (pressed.has("KeyD") || pressed.has("ArrowRight")) tx += 1;
      if (pressed.has("KeyA") || pressed.has("ArrowLeft")) tx -= 1;
      if (pressed.has("KeyE")) ty += 1;
      if (pressed.has("KeyQ")) ty -= 1;
      const len = Math.hypot(tx, ty, tz);
      if (len > 1e-6) {
        tx /= len;
        ty /= len;
        tz /= len;
      }
    }
    const base = Math.max(
      CAMERA_TUNING.keySpeedMinMps,
      Math.min(CAMERA_TUNING.keySpeedMaxMps, controls.distance * CAMERA_TUNING.keySpeedPerDistance)
    );
    const speed = base * (shiftRef.current ? CAMERA_TUNING.keyShiftMult : 1);
    const v = velocityRef.current;
    // タブ非表示から復帰した最初のフレームはdeltaが非表示中の経過時間ぶん巨大になり、
    // 1フレームで数百m飛ぶ（実測: 注視点が場外z≈-227mへ）。0.5秒超は「復帰フレーム」と
    // みなして速度を捨て、通常フレームも0.1秒で頭打ちにして移動量を有界にする。
    if (delta > 0.5) {
      v.set(0, 0, 0);
      return;
    }
    const dt = Math.min(delta, 0.1);
    const damp = Math.min(1, dt / CAMERA_TUNING.keyAccelTimeS);
    v.x += (tx * speed - v.x) * damp;
    v.y += (ty * speed - v.y) * damp;
    v.z += (tz * speed - v.z) * damp;
    // 停止判定は|v|<0.05m/s（keyup後の惰性を体感0.3秒程度で打ち切る）
    if (!hasInput && v.lengthSq() < 0.0025) {
      if (v.x !== 0 || v.y !== 0 || v.z !== 0) v.set(0, 0, 0);
      return; // 完全停止・入力なし: このフレームはinvalidateし続けない（性能予算）
    }
    // camera-controlsのforward/truck/elevateはカメラと注視点を同時に動かす（オービット復帰時に
    // スナップしない）。forward=水平前後、truck(x,0)=左右ストレイフ（yを渡さないことで
    // カメラのローカルupへは動かさない＝世界水平面内のストレイフになる）、elevate=世界上下。
    if (v.z !== 0) void controls.forward(v.z * dt, false);
    if (v.x !== 0) void controls.truck(v.x * dt, 0, false);
    if (v.y !== 0) void controls.elevate(v.y * dt, false);
    invalidate();
  });

  return null;
}
/** キック調整: 始点→終点を「巻き」量で曲げた2次ベジェのサンプル列(9点)にする。
 * bendは-60..60(%)で、経路長に比例した横オフセットに写す(正=進行方向右へ膨らむ) */
function makeBentPath(start: Point, end: Point, bend: number): Point[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const off = (bend / 100) * len * 0.6;
  const mx = (start.x + end.x) / 2 + nx * off;
  const my = (start.y + end.y) / 2 + ny * off;
  const pts: Point[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    const a = (1 - t) * (1 - t);
    const b = 2 * (1 - t) * t;
    const c = t * t;
    pts.push({ x: a * start.x + b * mx + c * end.x, y: a * start.y + b * my + c * end.y });
  }
  return pts;
}

/** 既存パスから「巻き」量を逆算する（makeBentPath の逆。中ほどの点の横のずれは、曲げた量の 2t(1−t) 倍） */
function estimateBend(path: Point[]): number {
  const n = path.length;
  const i = Math.floor(n / 2);
  if (n < 3 || i >= n - 1) return 0;
  const s0 = path[0];
  const e0 = path[n - 1];
  const t = i / (n - 1);
  const dx = e0.x - s0.x;
  const dy = e0.y - s0.y;
  const len = Math.hypot(dx, dy) || 1;
  const off = ((path[i].x - s0.x - dx * t) * -dy + (path[i].y - s0.y - dy * t) * dx) / len / (2 * t * (1 - t));
  return Math.max(-60, Math.min(60, Math.round((off / (len * 0.6)) * 100)));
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

function ThreeBridge({ invalidateRef }: { invalidateRef: React.RefObject<(() => void) | null> }) {
  const { invalidate } = useThree();
  useEffect(() => {
    invalidateRef.current = invalidate;
    return () => {
      invalidateRef.current = null;
    };
  }, [invalidate, invalidateRef]);
  return null;
}

/* ============================================================
   3Dバーの再生コントロール（再生/停止・場面送り）。CameraBar(.sp3dbar)と同じく
   components/SetPieceBoard.tsx（このタスクでは編集不可）が親を描画しているため直接は
   差し込めず、QualityToggleと同じ「.sp3dpitch内に浮かせるオーバーレイ」として実装する。
   board（screen==="setpiece"のときspStateを指す共有の盤面）のisPlaying/setActiveStep等を
   そのまま使うため、2DのAnimationStudioと状態を共有する（どちらから操作しても両方の表示に
   反映される）。場面の番号と‹ ›は、いま見えている場面（viewStep）で決める。編集する場面
   （activeStep）は再生では進まないので、番号に使うと終わりまで見ても「場面1/3」のままになる。
   reduced-motion時は「コマ送り」動作：連続再生の代わりに場面の最終状態へ即時ジャンプする
   （2Dの再生ボタン自体はBoardProvider.tsx側の実装のため対象外。ここは自前の3Dローカル
   ボタンにのみ適用する）。
   ============================================================ */
function PlaybackBar({
  time,
  reducedMotion,
  follow,
  onToggleFollow,
  compact,
}: {
  /** 盤面の時刻と 3D の時刻の対応。つまみと秒の表示は 3D の秒 */
  time: ViewTimeline;
  reducedMotion: boolean;
  follow: boolean;
  onToggleFollow: () => void;
  /** 幅が狭いとき。速さは、押すたびに変わる 1 つのボタンにする */
  compact: boolean;
}) {
  const board = useBoard();
  const moves = board.state.moves;
  const steps = board.stepCount;
  const step = board.viewStep;
  const total = time.total;

  // スクラブ位置・時刻表示は毎フレーム変わるためReact stateにせず、rAFでDOMへ直接書く
  // （このバーは3D表示中のみマウント＝ポーリングも3D中のみ。値が変わらない間は書き込まない）
  const scrubRef = useRef<HTMLInputElement | null>(null);
  const timeRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let raf = 0;
    let last = -1;
    const loop = () => {
      const t = board.getTime();
      if (t !== last) {
        last = t;
        const v = time.toView(t);
        if (scrubRef.current) scrubRef.current.value = String(v);
        if (timeRef.current) timeRef.current.textContent = `${v.toFixed(1)}s / ${total.toFixed(1)}s`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time, total]);

  const jumpToStepEnd = (s: number) => {
    const t0 = stepStartTime(moves, s);
    const d = stepDur(moves, s);
    board.setActiveStep(s);
    board.seek(t0 + d);
  };
  // 「全体をそのまま再生/一時停止」を主ボタンにする
  // （場面単位の頭出しは‹ ›が担う）。reduced-motionはコマ送り＝最終状態へ即時ジャンプ
  const playAll = () => {
    if (board.isPlaying) {
      board.stopPlay();
      return;
    }
    if (reducedMotion) {
      jumpToStepEnd(steps - 1);
      return;
    }
    board.startPlay();
  };
  const goStep = (dir: 1 | -1) => {
    const next = Math.min(steps - 1, Math.max(0, step + dir));
    if (next === step) return;
    board.stopPlay();
    if (reducedMotion) {
      jumpToStepEnd(next);
    } else {
      board.setActiveStep(next);
      board.seek(stepStartTime(moves, next));
    }
  };
  const onScrub = (view: number) => {
    const v = time.toBoard(view);
    // setActiveStepは内部で「その場面の先頭時刻」へseekし直すため、先にseek(v)してしまうと
    // 直後のsetActiveStepがそのseekを上書きし、シークバーをどこへドラッグしても常に場面の
    // 先頭へ戻ってしまう（＝スクラブが実質動かない）不具合があった。setActiveStepを先に
    // 呼んでその場面内へ切り替えたうえで、board.seek(v)を最後に呼んで実際の位置を確定させる。
    board.setActiveStep(stepAtTime(moves, v, steps));
    board.seek(v);
  };

  const SPEEDS: [number, string][] = [
    [0.25, "0.25x"],
    [0.5, "0.5x"],
    [1, "1x"],
  ];

  return (
    <div className="sp3dplay" role="group" aria-label="3D再生コントロール">
      <button
        type="button"
        className="sp3dpbtn"
        disabled={step <= 0}
        title="前の場面"
        onClick={() => goStep(-1)}
      >
        ‹
      </button>
      <button
        type="button"
        className={`sp3dpbtn main${board.isPlaying ? " on" : ""}`}
        title={board.isPlaying ? "一時停止" : "最初から通しで再生"}
        onClick={playAll}
      >
        {board.isPlaying ? <IconPause /> : <IconPlay />}
      </button>
      <button
        type="button"
        className="sp3dpbtn"
        disabled={step >= steps - 1}
        title="次の場面"
        onClick={() => goStep(1)}
      >
        ›
      </button>
      <input
        ref={scrubRef}
        className="sp3dscrub"
        type="range"
        min={0}
        max={Math.max(0.01, total)}
        step="any"
        defaultValue={0}
        aria-label="再生位置"
        onInput={(e) => onScrub(parseFloat((e.target as HTMLInputElement).value))}
      />
      <span className="sp3dtime" ref={timeRef}>
        0.0s / {total.toFixed(1)}s
      </span>
      <span className="sp3dspeed" role="group" aria-label="再生速度">
        {compact && (
          <button
            type="button"
            className={`sp3dpbtn spd${board.speed !== 1 ? " on" : ""}`}
            title="再生速度を変える"
            onClick={() => {
              const i = SPEEDS.findIndex(([v]) => v === board.speed);
              board.setSpeed(SPEEDS[(i + 1) % SPEEDS.length][0]);
            }}
          >
            速さ {SPEEDS.find(([v]) => v === board.speed)?.[1] ?? `${board.speed}x`}
          </button>
        )}
        {!compact && SPEEDS.map(([v, label]) => (
          <button
            key={v}
            type="button"
            className={`sp3dpbtn spd${board.speed === v ? " on" : ""}`}
            title={`再生速度 ${label}`}
            onClick={() => board.setSpeed(v)}
          >
            {label}
          </button>
        ))}
      </span>
      <button
        type="button"
        className={`sp3dpbtn follow${follow ? " on" : ""}`}
        title="カメラがボールを追いかける"
        onClick={onToggleFollow}
      >
        ボール追従
      </button>
      <span className="sp3dpstep">
        場面{step + 1}/{steps}
      </span>
    </div>
  );
}

/** ボール追従カメラ。注視点をボールへ滑らかに寄せる。
 * drei CameraControlsは position = target + spherical(距離・角度) という内部モデルを持つため
 * （node_modules/camera-controls/dist/camera-controls.module.js update()参照）、setTarget()で
 * 注視点だけを動かせば、距離・角度（＝球面座標オフセット）が変わらない限りカメラ位置も
 * 自動的に同じ差分だけ追従する＝「見ている角度・距離」を保ったまま追いかける、という
 * 旧実装（target/position両方を手動で同量シフト）と同じ結果を1回のAPI呼び出しで得られる。
 * enableTransition=falseで呼ぶ（このuseFrame自身が毎フレームk倍率で寄せる自前の補間を
 * 持っているため、CameraControls側のsmoothTimeを二重に掛けない）。追従中でもドラッグで
 * 角度・ズームを変えられる（controls.enabledは選手やボールをつかんでいる間だけfalse）。 */
function FollowBallController({
  on,
  controlsRef,
  ballRef,
}: {
  on: boolean;
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  /** 今描いているボールの位置（BallView が書く） */
  ballRef: React.RefObject<Vec3>;
}) {
  const { invalidate } = useThree();
  const currentTarget = useRef(new THREE.Vector3());
  useFrame((_, delta) => {
    if (!on) return;
    const controls = controlsRef.current;
    if (!controls) return;
    const wx = ballRef.current.x;
    const wz = ballRef.current.z;
    // receiveEndValue=falseで「今まさに描画されている」現在値を読む（この直前まで慣性が
    // 残っていた場合でも、そこから連続的に寄せる。末端値を読むと動き始めに一瞬飛んで見える）。
    controls.getTarget(currentTarget.current, false);
    if (
      Math.abs(wx - currentTarget.current.x) < 0.005 &&
      Math.abs(wz - currentTarget.current.z) < 0.005
    ) {
      return;
    }
    const k = Math.min(1, delta * 6);
    const nx = currentTarget.current.x + (wx - currentTarget.current.x) * k;
    const nz = currentTarget.current.z + (wz - currentTarget.current.z) * k;
    void controls.setTarget(nx, currentTarget.current.y, nz, false);
    invalidate();
  });
  return null;
}
/* ============================================================
   本体
   ============================================================ */

export default function SetPiece3D({
  preset,
  onPreset,
  resetNonce = 0,
  onReset,
  helpOpen = false,
  onCloseHelp,
}: {
  preset: CameraPresetId;
  onPreset?: (id: CameraPresetId) => void;
  /** 視点のボタン（SetPieceBoard.tsx CameraBar）を押すたびに増える値。同じ視点をもう一度
   * 押したときも合わせ直すためのトリガー（CameraController参照）。 */
  resetNonce?: number;
  /** キーボードR（KeyboardFlyController）が呼ぶリセット関数。「リセット」ボタン
   * （SetPieceBoard.tsx CameraBar）のonClickと同じ関数（俯瞰45°のボタンと同じ経路）を
   * 親から渡してもらう＝ロジックの重複実装をしない。 */
  onReset?: () => void;
  /** 操作方法ヘルプパネルの開閉状態。開閉状態自体・sessionStorage永続化はSetPieceBoard側が
   * 保持する（完全な制御コンポーネント。HelpPanel参照）。 */
  helpOpen?: boolean;
  /** ヘルプパネルの×ボタンから呼ぶ（親がhelpOpenをfalseへ）。 */
  onCloseHelp?: () => void;
}) {
  const board = useBoard();
  const reducedMotion = usePrefersReducedMotion();
  const [quality, setQuality] = useSp3dQuality();
  const showHint = useFirst3dHint();
  const boxRef = useRef<HTMLDivElement | null>(null);
  const compact = useCompact(boxRef);
  const touch = useTouchDevice();
  // ボール追従カメラのON/OFF。PlaybackBar(トグルUI)とCanvas内の
  // FollowBallControllerで共有する
  const [follow, setFollow] = useState(false);
  // 3D直接操作(ドラッグ移動/ルート描き)の共有状態
  const dragRef = useRef<Drag3DState | null>(null);
  const pointersRef = useRef(new Set<number>());
  const pressRef = useRef<KickPress | null>(null);
  // キック調整(TPS)モード
  const [kickEdit, setKickEdit] = useState(false);
  const [kickBend, setKickBend] = useState(0);
  /** 着地点を決める前に選んだボールの種類（線ができたあとは、線の種類を使う） */
  const [nextTrajectory, setNextTrajectory] = useState<BallTrajectory>("ground");
  // 初回フレーム描画までの「準備中」オーバーレイ。RenderGate が最初の1コマで true にする
  const [booted, setBooted] = useState(false);
  const [slow, setSlow] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const onSceneReady = useCallback(() => setSceneReady(true), []);
  const isCoach = board.auth.role === "coach";
  const setPieceKind = board.state.setPiece?.kind;
  // スローインには曲がりが無い（2D の「ボールの軌道」と同じ）
  const throwIn = setPieceKind === "throwin";
  const kickName = throwIn ? "スローイン調整" : "キック調整";

  // 現在の場面のボールmove(パス/シュート)のindex。キック調整の編集対象
  const ballMoveIdx = board.state.moves.findIndex(
    (m) =>
      m.actor === "ball" &&
      (m.step ?? 0) === board.activeStep &&
      (moveKind(m) === "pass" || moveKind(m) === "shot")
  );
  const ballMove = ballMoveIdx >= 0 ? board.state.moves[ballMoveIdx] : null;

  /** 調整しているボールが着くとき（線がまだ無ければ、いまの場面の始まり）の、その人の場所 */
  const landingSpotOf = (actor: Actor): Point => {
    const st = board.state;
    const m = st.moves[ballMoveIdx];
    const t = m ? absStart(st.moves, m) + m.dur : stepStartTime(st.moves, board.activeStep);
    const p = actorPos(actor, t, st.moves, st.slots, st.ball, st.opponents, st.holder);
    return { x: p.x, y: p.y };
  };
  /** ボールの線を作り直す。受け手・時間・種類の決め方は、2D の「ボールの軌道」と同じ */
  const aimKick = (index: number, change: { target?: Point; bend?: number; trajectory?: BallTrajectory }) => {
    const st = board.state;
    const m = index >= 0 ? st.moves[index] : null;
    const step = board.activeStep;
    const start =
      m?.path[0] ??
      (step > 0
        ? actorPos("ball", stepStartTime(st.moves, step), st.moves, st.slots, st.ball, st.opponents, st.holder)
        : { x: st.ball.x, y: st.ball.y });
    const target = change.target ?? m?.path[m.path.length - 1];
    if (!target) return;
    const trajectory = change.trajectory ?? (m ? moveTrajectory(m) : nextTrajectory);
    // 受け手は、着くときにいる場所で選ぶ
    const lands = m ? absStart(st.moves, m) + m.dur : stepStartTime(st.moves, step);
    const there = st.slots.map((s, i) => ({ ...s, ...actorPos(i, lands, st.moves, st.slots, st.ball, st.opponents, st.holder) }));
    const made = buildDeliveryMove({ from: start, target, trajectory, bend: 0, slots: there });
    const path =
      m && !change.target && change.bend === undefined
        ? m.path
        : makeBentPath(start, target, change.bend ?? (m ? estimateBend(m.path) : kickBend));
    if (m) {
      const aim = change.target ? { kind: made.kind, to: made.to } : {};
      board.updateMove(index, { path, dur: made.dur, trajectory, ...aim });
      return;
    }
    // ボールの線がまだ無ければ、いまのボールの位置から作る
    board.addMove("ball", path);
    board.updateMove(st.moves.length, { dur: made.dur, trajectory, kind: made.kind, to: made.to });
  };
  const onKickTarget = (p: Point) => aimKick(ballMoveIdx, { target: p, bend: kickBend });
  const onKickPress = (e: ThreeEvent<PointerEvent>, target: Point) => {
    if (!kickEdit || !isCoach || e.button !== 0 || pointersRef.current.size > 1) return;
    e.stopPropagation();
    pressRef.current = {
      pointerId: e.pointerId,
      down: { x: e.clientX, y: e.clientY, slop: slopOf(e.pointerType) },
      target,
    };
  };
  const onKickBend = (b: number) => {
    setKickBend(b);
    if (ballMoveIdx >= 0) aimKick(ballMoveIdx, { bend: b });
  };
  const onKickTrajectory = (tr: BallTrajectory) => {
    setNextTrajectory(tr);
    if (ballMoveIdx >= 0) aimKick(ballMoveIdx, { trajectory: tr });
  };
  const toggleKickEdit = () => {
    const next = !kickEdit;
    setKickEdit(next);
    if (next) {
      // キッカーTPS視点へ。既存moveがあれば曲がりの初期値を推定
      onPreset?.("kicker");
      if (ballMove) setKickBend(estimateBend(ballMove.path));
    }
  };

  // 何人制シナリオかに応じたピッチ寸法一式。getPitchDimsは固定テーブル参照を返すため
  // （format 8|11の2値しか無い）、format不変の間はレンダーをまたいで同一オブジェクト参照になる
  // ＝下流のuseMemo([dims])はformat切替時だけ再計算される。
  const format = board.state.setPiece?.format ?? 8;
  const dims = getPitchDims(format);

  const playerAsset = usePlayerAssets(quality);
  const motions = useMotions();
  const env = useEnvTextures(quality);
  const stadium = useStadiumAsset(quality);

  /* 動きの割り当て：配置や動きが変わったときだけ作り直す（指で動かしている間は、盤面が変わらない） */
  const [dragging, setDragging] = useState<Actor | null>(null);
  const { moves, slots, ball, holder, stepCount, setPiece, players } = board.state;
  const opponents = board.state.opponents;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const time = useMemo(() => boardTimeline(board.state, dims), [moves, stepCount, dims]);
  const plan = useMemo(
    // stateRef は 1 回前の盤面のことがある（描画のあとに写される）ので、いまの state から作る
    () => planMotion(buildPlanInput(board.state, dims, motions ?? new Map<string, ClipData>(), time)),
    // 時刻や選択だけの変化では作り直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [time, slots, opponents, ball, holder, setPiece, players, motions]
  );

  const invalidateRef = useRef<(() => void) | null>(null);
  const getTime = useViewClock(plan, time, reducedMotion, invalidateRef);
  const controlsRef = useRef<CameraControlsImpl | null>(null);

  /* 見た目の一覧（味方は盤面の枠の番号、相手は opp＋番号。空き枠は出さない） */
  const crowd = useMemo(() => {
    const list: CrowdPlayer[] = [];
    slots.forEach((s, i) => {
      if (s.pid == null) return;
      const number = players.find((p) => p.id === s.pid)?.number;
      list.push(crowdPlayer(String(i), s.role === "GK" ? "gk" : "own", number == null ? "" : String(number), i));
    });
    const keeper = findOppKeeper(opponents ?? []);
    (opponents ?? []).forEach((o, i) => list.push(crowdPlayer(`opp${i}`, i === keeper ? "oppgk" : "opp", o.label, i + 11)));
    return list;
  }, [slots, players, opponents]);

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
  const getDragBall = (out: Vec3) => {
    const d = dragRef.current;
    if (!d || !d.moved || d.actor !== "ball" || d.mode !== "move") return false;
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
    // 飛んでいる途中のボールはつかめない
    if (grabbed === "ball" && plan.ball.flights.some((f) => t > f.start && t < f.end)) return;
    e.stopPropagation();
    const st = board.state;
    const mode = board.mode === "anim" && board.animTool === "draw" ? "route" : "move";
    // 投げる前のボールは手の中にある。人ごと、タッチラインに沿って動かす
    const thrower = plan.actions.find((a) => a.taker && a.clip === "throw_in" && t < a.contact);
    const throwing = !!thrower && mode === "move" && (grabbed === "ball" || String(grabbed) === thrower.actorId);
    const actor = throwing ? actorOf(thrower.actorId) : grabbed;
    const at = { x: 0, y: 0, z: 0 };
    locate(actor, at);
    const p0 = actorPos(actor, board.getTime(), st.moves, st.slots, st.ball, st.opponents, st.holder);
    dragRef.current = {
      actor,
      mode,
      pointerId: e.pointerId,
      down: { x: e.clientX, y: e.clientY, slop: slopOf(e.pointerType) },
      now: { x: e.clientX, y: e.clientY },
      moved: false,
      alongLine: throwing,
      pts: [{ x: p0.x, y: p0.y }],
      grab: { x: e.point.x - at.x, y: e.point.y, z: e.point.z - at.z },
      seen: { x: at.x, z: at.z },
      at: { x: at.x, z: at.z },
    };
    if (controlsRef.current) controlsRef.current.enabled = false;
  };

  /** 放した所を盤面へ書く */
  const placeActor = (d: Drag3DState) => {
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
        aimKick(st.moves.indexOf(move), { target: shift(move.path[move.path.length - 1], 0.5) });
      } else {
        const p = st.holder != null ? to : shift(st.ball, 0.5);
        if (st.holder != null) board.setHolder(null);
        board.setBall(p.x, p.y);
      }
      if (d.actor === "ball") return;
    }

    const own = typeof d.actor === "number";
    const base = own ? st.slots[d.actor as number] : (st.opponents ?? [])[oppIndex(d.actor)];
    if (!base) return;
    // 蹴る人は、見えていた所（ボールの後ろ）が盤面の位置とは違うので、放した所をそのまま盤面の位置にする
    const spot = shift(kicks ? from : base, 1);
    if (own) board.moveSlot(d.actor as number, spot.x, spot.y, st.slots[d.actor as number].role);
    else board.moveOpponent(oppIndex(d.actor), spot.x, spot.y);
    // 走る線も一緒に動かす（蹴る人・投げる人は、走り出す所だけ）
    const mine = st.moves.filter((m) => m.actor === d.actor).sort((a, b) => absStart(st.moves, a) - absStart(st.moves, b));
    mine.forEach((m, k) => {
      if (taking && k > 0) return;
      const path = taking ? [kicks ? spot : shift(m.path[0], 0.5), ...m.path.slice(1)] : m.path.map((p) => shift(p, 0.5));
      board.updateMove(st.moves.indexOf(m), { path });
    });
  };

  const actorOf = (id: string): Actor => (id.startsWith("opp") ? (id as Actor) : Number(id));
  const onPlayerDown = (id: string, e: ThreeEvent<PointerEvent>) => {
    const actor = actorOf(id);
    if (kickEdit) onKickPress(e, landingSpotOf(actor)); // 選手を押したら、その人へ
    else beginActorDrag(actor, e);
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

  // 初回マウント時のカメラ位置・画角のみに使う（以後はCameraControllerが管理）
  const [initialPose] = useState(() => computeCameraPreset(preset, board.state, dims));
  const ready = sceneReady && motions !== null && (playerAsset.data !== null || playerAsset.failed);

  return (
    <div className="pitchwrap sp3dwrap">
      <div ref={boxRef} className={`pitch sp3dpitch${compact ? " compact" : ""}${touch ? " touch" : ""}`}>
        <Canvas
          // percentage はやわらかい影、basic はふちの硬い影。軽は影を落とさず、足元の丸い影で代える
          shadows={quality === "mobile" ? false : softShadowsWork() ? "percentage" : "basic"}
          // 画面の細かさ。描くのが間に合わない端末では 1 倍に下げる
          dpr={slow ? 1 : [1, 1.5]}
          // 静止時は再描画しない
          frameloop="demand"
          gl={{
            antialias: true,
            alpha: true,
            // 3Dシーンのスクリーンショット取得(canvas.toDataURL)用。描画バッファを保持する
            preserveDrawingBuffer: true,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: MATCH_LOOK.exposure,
          }}
          camera={{ fov: initialPose.fov, near: 0.1, far: CAMERA_FAR_M, position: initialPose.position }}
        >
          {/* カメラを直す物を先に置く（空や選手は、直したあとの位置を読む） */}
          <StadiumGuard controlsRef={controlsRef} />
          <SkyFollow />
          <MatchScene dims={dims} quality={quality} env={env} stadium={stadium} onReady={onSceneReady} />
          <ShapesFloor dims={dims} />
          <MovesFloor dims={dims} plan={plan} />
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
              reducedMotion={reducedMotion}
              ballHandRef={handRef}
            />
          )}
          {playerAsset.failed && (
            <FallbackPlayers plan={plan} players={crowd} getTime={getTime} onDown={onPlayerDown} onFocus={onPlayerFocus} />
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
          <InteractionPlane
            controlsRef={controlsRef}
            reducedMotion={reducedMotion}
            dims={dims}
            dragRef={dragRef}
            pointersRef={pointersRef}
            pressRef={pressRef}
            kickEdit={kickEdit && isCoach}
            onKickPress={onKickPress}
            onKickTarget={onKickTarget}
            locate={locate}
            onDragging={setDragging}
            onPlace={placeActor}
          />
          {kickEdit && ballMove && <KickTargetMarker path={ballMove.path} dims={dims} />}
          <FollowBallController on={follow} controlsRef={controlsRef} ballRef={ballRef} />
          <ThreeBridge invalidateRef={invalidateRef} />
          {/* drei CameraControls（camera-controlsパッケージ）。OrbitControlsから全面置換
              （二重制御系にしない＝OrbitControlsは未importに戻した）。
              マウス: left=ROTATE / right=TRUCK(パン) / middle=DOLLY(ズーム) / wheel=NONE
              （ホイールは下のWheelNormalizerが正規化して処理するため、ここでは必ずNONEにする）。
              タッチ: one=TOUCH_ROTATE / two=TOUCH_DOLLY_TRUCK（2本指ピンチ+パン） /
              three=TOUCH_TRUCK（3本指パン）。minDistance/極角/dollyToCursor/infinityDollyは
              lib/setPiece3d.ts CAMERA_TUNINGに集中定義した値を使う。maxDistanceだけは
              スタジアムの大きさから決める MAX_DISTANCE_M。 */}
          <CameraControls
            ref={controlsRef}
            makeDefault
            smoothTime={CAMERA_TUNING.smoothTime}
            draggingSmoothTime={CAMERA_TUNING.draggingSmoothTime}
            minDistance={CAMERA_TUNING.minDistance}
            maxDistance={MAX_DISTANCE_M}
            minPolarAngle={(CAMERA_TUNING.minPolarAngleDeg * Math.PI) / 180}
            maxPolarAngle={(CAMERA_TUNING.maxPolarAngleDeg * Math.PI) / 180}
            dollyToCursor
            infinityDolly={false}
            mouseButtons={{
              left: CameraControlsImpl.ACTION.ROTATE,
              right: CameraControlsImpl.ACTION.TRUCK,
              middle: CameraControlsImpl.ACTION.DOLLY,
              wheel: CameraControlsImpl.ACTION.NONE,
            }}
            touches={{
              one: CameraControlsImpl.ACTION.TOUCH_ROTATE,
              two: CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK,
              three: CameraControlsImpl.ACTION.TOUCH_TRUCK,
            }}
          />
          <WheelNormalizer controlsRef={controlsRef} />
          <CameraController
            preset={preset}
            reducedMotion={reducedMotion}
            controlsRef={controlsRef}
            dims={dims}
            resetNonce={resetNonce}
          />
          <KeyboardFlyController
            controlsRef={controlsRef}
            locate={locate}
            reducedMotion={reducedMotion}
            onReset={onReset}
          />
          <RenderGate ready={ready} onFirstFrame={() => setBooted(true)} onSlow={() => setSlow(true)} />
        </Canvas>
        {!booted && (
          <div className="sp3dboot" aria-hidden="true">
            <div className="sp3dboot-ring" />
            <div className="sp3dboot-brand">ALFA FOOTBALL</div>
            <div className="sp3dboot-title">3D STADIUM</div>
            <div className="sp3dboot-bar" />
            <div className="sp3dboot-sub">スタジアムを準備しています…</div>
          </div>
        )}
        <QualityToggle quality={quality} onChange={setQuality} />
        <HelpPanel open={helpOpen} touch={touch} onClose={onCloseHelp} />
        {showHint && !helpOpen && (
          <div className="sp3dhint" role="status">
            {touch ? "1本指で回す / 2本指で移動・ズーム" : "WASDで移動 / ドラッグで視点操作 / 操作方法 ?"}
          </div>
        )}
        {isCoach && (
          <div className="sp3dkick" role="group" aria-label={kickName}>
            <div className="sp3dkick-row">
              {kickEdit && <span className="sp3dkick-hint">{touch ? "ピッチをタップ＝着地点" : "ピッチをクリック＝着地点"}</span>}
              <button type="button" className={`sp3dqbtn${kickEdit ? " on" : ""}`} onClick={toggleKickEdit}>
                {kickName}
              </button>
            </div>
            {kickEdit && (
              <div className="sp3dkick-row">
                {!throwIn && (
                  <label className="sp3dkick-bend">
                    巻き
                    <input
                      type="range"
                      min={-60}
                      max={60}
                      step={2}
                      value={kickBend}
                      onChange={(e) => onKickBend(parseInt(e.target.value, 10))}
                    />
                  </label>
                )}
                <div className="sp3dkick-types">
                  {(["ground", "driven", "lofted"] as BallTrajectory[]).map((tr) => (
                    <button
                      key={tr}
                      type="button"
                      className={`sp3dqbtn${(ballMove ? moveTrajectory(ballMove) : nextTrajectory) === tr ? " on" : ""}`}
                      onClick={() => onKickTrajectory(tr)}
                    >
                      {trajectoryLabels(setPieceKind)[tr]}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        <PlaybackBar
          time={time}
          reducedMotion={reducedMotion}
          follow={follow}
          onToggleFollow={() => setFollow((v) => !v)}
          compact={compact}
        />
      </div>
    </div>
  );
}
