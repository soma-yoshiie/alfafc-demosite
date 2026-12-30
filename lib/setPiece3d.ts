// セットプレー3Dビューア用の座標変換・寸法定数・カメラプリセット計算。
// three.js には依存しない純粋な数値計算のみを持つ（SetPiece3D.tsx からのみ使う重い依存を
// このファイルに持ち込まない＝lib/setPiece3d.ts は誰がimportしても軽いままにする）。
// SetPieceBoard.tsx はカメラプリセットの「ラベル一覧」だけをここから読み、
// 3D本体(SetPiece3D.tsx)は next/dynamic で遅延ロードする（バンドル分離のため）。

import type { BallTrajectory, BoardState, Point } from "./types";

/* ============================================================
   ピッチ寸法（メートル）。8人制(JFA)/11人制の2セットを持ち、format→寸法セットの
   関数(getPitchDims)で切り替える。x（幅）/y（縦・ゴール間、y=100が敵陣ゴールライン・
   y=0が自陣ゴールライン。lib/pitchView.ts の yToTop/topToY と同じデータ座標の向き）。
   8人制: 幅50m×縦68m。ゴール5m×2.15m。PA=ポスト内側から12m・奥行12m。
   GA=ポスト内側から4m・奥行4m。PKマーク8m。センターサークル半径7m。コーナーアーク半径1m。
   11人制: 幅68m×縦105m。ゴール7.32m×2.44m。PA=16.5m(全幅40.32)。GA=5.5m(全幅18.32)。
   PKマーク11m。センターサークル半径9.15m。コーナーアーク半径1m。
   （本タスクの仕様にペナルティアーク「D」の半径指定は無いため描画対象に含めない）
   ============================================================ */

/** 何人制のピッチか */
export type PitchFormat = 8 | 11;

/* ============================================================
   3D表示品質（3段階）。段ごとの違いは specs/sp3d-models.md §11
   ============================================================ */
export type Sp3dQuality = "high" | "medium" | "mobile";

/** 1フォーマットぶんのピッチ寸法一式（メートル） */
export interface PitchDims {
  pitchWidthM: number;
  pitchLengthM: number;
  goalWidthM: number;
  goalHeightM: number;
  goalNetDepthM: number;
  paFromPostM: number;
  paDepthM: number;
  gaFromPostM: number;
  gaDepthM: number;
  /** ペナルティエリア全幅（ポストの内側からpaFromPostM×左右2 + ゴール幅） */
  paWidthM: number;
  /** ゴールエリア全幅（ポストの内側からgaFromPostM×左右2 + ゴール幅） */
  gaWidthM: number;
  pkSpotM: number;
  centerCircleRM: number;
  cornerArcRM: number;
}

function makeDims(
  base: Omit<PitchDims, "paWidthM" | "gaWidthM">
): PitchDims {
  return {
    ...base,
    paWidthM: base.goalWidthM + base.paFromPostM * 2,
    gaWidthM: base.goalWidthM + base.gaFromPostM * 2,
  };
}

const PITCH_DIMS_BY_FORMAT: Record<PitchFormat, PitchDims> = {
  8: makeDims({
    pitchWidthM: 50,
    pitchLengthM: 68,
    goalWidthM: 5,
    goalHeightM: 2.15,
    goalNetDepthM: 1.7,
    paFromPostM: 12,
    paDepthM: 12,
    gaFromPostM: 4,
    gaDepthM: 4,
    pkSpotM: 8,
    centerCircleRM: 7,
    cornerArcRM: 1,
  }),
  11: makeDims({
    pitchWidthM: 68,
    pitchLengthM: 105,
    goalWidthM: 7.32,
    goalHeightM: 2.44,
    goalNetDepthM: 2.0,
    paFromPostM: 16.5,
    paDepthM: 16.5,
    gaFromPostM: 5.5,
    gaDepthM: 5.5,
    pkSpotM: 11,
    centerCircleRM: 9.15,
    cornerArcRM: 1,
  }),
};

/** format(8|11、既定8)→寸法セット。SetPiece3D側はここからdimsを取り、以降は選ぶだけにする */
export function getPitchDims(format: PitchFormat = 8): PitchDims {
  return PITCH_DIMS_BY_FORMAT[format];
}

/** 盤面のピッチの寸法。戦術ボードは、枠の数で決める */
export function boardDims({ setPiece, slots }: Pick<BoardState, "setPiece" | "slots">): PitchDims {
  return getPitchDims(setPiece ? setPiece.format ?? 8 : slots.length <= 8 ? 8 : 11);
}

/** 8人制の寸法（既定値。以下の後方互換エイリアス群のベース） */
const DEFAULT_DIMS = PITCH_DIMS_BY_FORMAT[8];

/** ワールドXZ平面上の点（three.js: Y-up。x=幅方向 / z=縦方向） */
export interface WorldPoint2 {
  x: number;
  z: number;
}

/**
 * データ x(0-100, 盤面の左=0・右=100) → ワールドx（メートル、中心0）。盤面の右が -x。
 * 敵陣（+z）を向いた人の右手は -x なので、こうしないと 3D だけ左右が逆になる（右コーナーが左コーナーに見える）。
 * dims省略＝8人制（後方互換）
 */
export function boardXToWorldX(x: number, dims: PitchDims = DEFAULT_DIMS): number {
  return (0.5 - x / 100) * dims.pitchWidthM;
}
/** ワールド(x, z) → データ座標。boardToWorld の逆 */
export function worldToBoard(x: number, z: number, dims: PitchDims = DEFAULT_DIMS): Point {
  return { x: (0.5 - x / dims.pitchWidthM) * 100, y: (z / dims.pitchLengthM + 0.5) * 100 };
}
/** データ y(0-100, 0=自陣ゴールライン/100=敵陣ゴールライン) → ワールドz（メートル、中心0。
 * +z側が敵陣）。dims省略＝8人制（後方互換） */
export function boardYToWorldZ(y: number, dims: PitchDims = DEFAULT_DIMS): number {
  return (y / 100 - 0.5) * dims.pitchLengthM;
}
/** データ座標(Point) → ワールドXZ（まとめて変換）。dims省略＝8人制（後方互換） */
export function boardToWorld(p: Point, dims: PitchDims = DEFAULT_DIMS): WorldPoint2 {
  return { x: boardXToWorldX(p.x, dims), z: boardYToWorldZ(p.y, dims) };
}
/* ============================================================
   カメラプリセット
   ============================================================ */
export type CameraPresetId = "overhead" | "broadcast" | "kicker" | "gk" | "ground" | "replay" | "exterior";

export const CAMERA_PRESET_ORDER: CameraPresetId[] = [
  "overhead",
  "broadcast",
  "kicker",
  "gk",
  "ground",
  "replay",
  "exterior",
];

export const CAMERA_PRESET_LABEL: Record<CameraPresetId, string> = {
  overhead: "俯瞰45°",
  broadcast: "放送カメラ",
  kicker: "キッカー目線",
  gk: "GK目線",
  ground: "地上カメラ",
  replay: "リプレイ",
  exterior: "全景",
};

/* ============================================================
   カメラUXチューニング定数（Camera UX Overhaul V2）。three非依存の数値のみを持ち、
   components/SetPiece3D.tsx側（drei CameraControlsの各種props・wheel正規化層・
   動的境界計算）がここをimportして使う。単位: 距離=m、角度=度(Deg。使用側でラジアンへ変換)、
   時間=秒（smoothTime系）・ms（wheel連続イベント判定）。
   ============================================================ */
export const CAMERA_TUNING = {
  // --- drei CameraControls 基本設定 ---
  /** 通常時の慣性（smoothTime、秒） */
  smoothTime: 0.12,
  /** ドラッグ中の慣性（秒。通常よりキビキビ追従させる） */
  draggingSmoothTime: 0.05,
  /** 回す速さは、画面の高さに合わせて決まる（高さの分だけ動かすと 1 周）。スマホの低い画面で回りすぎないように、高さをこれより低く数えない（px） */
  rotateMinHeightPx: 640,
  /** 最小距離（m） */
  minDistance: 2,
  /** 極角の下限・上限（度）。ピッチ下・裏返り防止。
   * 上限89.5°: GK目線/キッカー目線のプリセット姿勢が実測89.2°前後（ほぼ水平の目線）のため、
   * 88°だと適用直後の最初のドラッグで1.2°の「吸着」が起きる。89.5°なら目線姿勢を包含しつつ
   * カメラは常に注視点平面より上（cos89.5°>0）に留まり、パン側の注視点y下限クランプ
   * （panTargetMinYM）と合わせて地面下への潜り込みは引き続き防止される。 */
  minPolarAngleDeg: 3,
  maxPolarAngleDeg: 89.5,

  // --- wheel正規化層（トラックパッド1級対応） ---
  /** 「直近連続イベント」とみなす時間窓（ms） */
  wheelContinuousWindowMs: 150,
  /** Ctrl+ホイール（トラックパッドのピンチズーム相当）の距離比例係数 */
  wheelCtrlPinchFactor: 0.005,
  /** 通常マウスホイール1ノッチあたりの距離倍率の指数（e^0.12≒1.127＝約12%変化） */
  wheelMouseDollyFactor: 0.12,
  /** トラックパッド2本指パンの距離比例係数（truck量 = distance × deltaX/Y × この値） */
  trackpadPanFactorPerDistance: 0.0009,
  /** deltaMode正規化: deltaMode===1(行単位。Windowsのマウスホイールや一部ブラウザの
   * Ctrl+ホイール)のdeltaYへ掛けるpx換算係数。これが無いとCtrl+ホイールのズームが
   * ピクセル単位入力の約1/8の速度になる（実測1ノッチ1.5%）。 */
  wheelDeltaLinePx: 16,
  /** deltaMode===2(ページ単位)のpx換算係数 */
  wheelDeltaPagePx: 400,
  /** パン(truck)後の注視点クランプ: yの下限/上限(m)。2本指スワイプを続けても注視点が
   * 地面下・上空へ逃げないようにする（実測: クランプ無しだと約1.2秒の下スワイプで
   * カメラがピッチ下へ潜り復帰不能になった）。x/zは「スタジアム水平半径+この余白」まで。 */
  panTargetMinYM: 0.4,
  panTargetMaxYM: 60,
  panTargetRadiusMarginM: 40,

  // --- 後退の限界と奥の切り取り面（STADIUM_VIEW の大きさから求める） ---
  /** 「外観フィット」半画角（度）。fitDist = radiusH / tan(この角度) */
  exteriorFitHalfAngleDeg: 23,
  /** maxDistance = fitDist × この倍率 */
  exteriorMaxDistanceMult: 1.35,
  /** camera.far = maxDistance + radiusH + このマージン（m） */
  exteriorFarMarginM: 100,
  // --- 「全景」プリセット自体の構図 ---
  /** カメラ距離 = 外観フィット距離 × この倍率。
   * 0.8: Box3半径は周辺プラザ床まで含むため1.15ではスタジアムが画面の約39%にしかならず
   * 構図が緩かった（実測）。0.8でスタンド本体＋屋根＋プラザが程よく収まる。 */
  exteriorPresetDistMult: 0.8,
  /** 方位角・仰角（度） */
  exteriorAzimuthDeg: 45,
  exteriorElevationDeg: 35,
  /** 注視点の高さ = スタジアム全高 × この比率。
   * 0.12: 0.35だと注視点が上空16.8mになり、全景からピンチ/ホイールで寄り切った着地点が
   * 「センターサークル上空17mの空中」になる実測不具合があった。地面寄りに下げることで
   * ズームインの着地点がピッチ面になる（構図上の見え方は仰角35°でほぼ不変）。 */
  exteriorTargetHeightRatio: 0.12,

  // --- ダブルクリック/トークンフォーカス ---
  /** フォーカス後の最大距離（m）。現在距離がこれを超えていればここまで寄せる（現在距離が
   * これ未満ならそのまま維持＝無用な寄せ直しをしない） */
  focusMaxDistanceM: 10,

  // --- リプレイ自動オービット ---
  /** 自動オービットの角速度（rad/秒） */
  replayOrbitAngularSpeedRadPerSec: 0.12,

  // --- キーボードフリーカメラ(WASD/QE、Camera UX Overhaul V3)。速度は現在のcontrols.distance
  // （カメラ-注視点間の距離）に比例させ、ピッチ近景では精密に・スタジアム外観では速く動ける
  // ようにする。components/SetPiece3D.tsx の KeyboardFlyController のみが参照する。 ---
  /** 基準速度 = controls.distance × この係数（m/秒）。keySpeedMinMps/keySpeedMaxMpsでクランプする */
  keySpeedPerDistance: 0.35,
  /** 基準速度の下限（m/秒）。minDistance(2m)付近の近接視点でも実用速度を確保する */
  keySpeedMinMps: 5,
  /** 基準速度の上限（m/秒）。スタジアム外観相当の最大距離でも暴走しない上限 */
  keySpeedMaxMps: 160,
  /** Shift押下時の速度倍率（ピッチ⇔スタジアム外観の移動を短時間で終えられるようにする） */
  keyShiftMult: 3.5,
  /** 目標速度への追従にかける時定数（秒）。v += (vTarget - v) × min(1, delta/この値) で
   * 押下開始/解放の瞬間が硬い一瞬停止/急発進にならないよう軽く慣らす（急な始動/停止ではなく
   * 緩やかな加減速にする） */
  keyAccelTimeS: 0.08,
} as const;

/** 外観フィット距離（m）: 半径radiusHの円/球を、半画角CAMERA_TUNING.exteriorFitHalfAngleDeg
 * （度）でちょうど収める距離。SetPiece3D.tsx側の動的maxDistance算出と、下の
 * computeCameraPresetの"exterior"分岐の両方が使う共通式（three非依存の純粋関数）。 */
export function exteriorFitDistanceM(radiusH: number): number {
  return radiusH / Math.tan((CAMERA_TUNING.exteriorFitHalfAngleDeg * Math.PI) / 180);
}

export type WheelGestureKind = "pinch" | "trackpadPan" | "wheelZoom";

/**
 * wheelイベント1件を3種のジェスチャーへ分類する純粋関数（three非依存・単体テストしやすい形に
 * 分離）。SetPiece3D.tsx側のwheel正規化層（canvasへ直接張るwheelリスナー）が使う。
 * - (a) e.ctrlKey===true → "pinch"（macOS/Windows Precision Touchpadのピンチズームは、
 *   ブラウザがwheelイベントへ合成的にctrlKey=trueを付与する共通規約に依拠する）。
 * - (b) e.deltaMode===0（ピクセル単位）かつ、横方向の動きがある／小数点のdeltaYを持つ／
 *   直前のイベントから連続的に来ている（recentContinuous）のいずれか → "trackpadPan"。
 * - (c) それ以外（deltaMode!==0、または粗い整数deltaYの単発イベント）→ "wheelZoom"（通常マウス）。
 * @param recentContinuous 直前のwheelイベントからCAMERA_TUNING.wheelContinuousWindowMs以内かどうか
 *   （呼び出し側がrefでイベント間隔を追跡して渡す。この関数自身はイベント列の状態を持たない）。
 * 既知の限界: フリースピン対応の高速マウスホイールを回し続けると、その連打自体が
 * 「直近150ms以内に連続イベント」に該当し"trackpadPan"に誤判定されることがある。
 * マウスの物理ホイールとトラックパッドを確実に区別する手段はブラウザのWheelEvent APIには
 * 存在しないため、この誤判定は既知の限界として許容している。
 */
export function classifyWheelGesture(
  e: { ctrlKey: boolean; deltaMode: number; deltaX: number; deltaY: number },
  recentContinuous: boolean
): WheelGestureKind {
  if (e.ctrlKey) return "pinch";
  if (
    e.deltaMode === 0 &&
    (Math.abs(e.deltaX) > 0 || (Math.abs(e.deltaY) < 50 && !Number.isInteger(e.deltaY)) || recentContinuous)
  ) {
    return "trackpadPan";
  }
  return "wheelZoom";
}

/** カメラの位置・注視点（ワールド座標・メートル・Y-up） */
export interface CameraPose {
  position: [number, number, number];
  target: [number, number, number];
  /** プリセットごとの画角(度)。CameraController(SetPiece3D.tsx)がcamera.fovへ遷移補間する */
  fov: number;
}

/** プリセットごとのカメラ画角(度)。overhead/kicker/gk/ground/replayは素直な値、
 * broadcastだけ「望遠」の狭画角にする（実際のCanvasカメラfovと一致させ、下のbroadcast分岐の
 * 距離フィット計算もこの値を使う＝見た目と自動フィットがずれない） */
export const CAMERA_PRESET_FOV: Record<CameraPresetId, number> = {
  overhead: 46,
  broadcast: 30,
  kicker: 40,
  gk: 42,
  ground: 44,
  replay: 40,
  exterior: 46,
};

const EYE_HEIGHT_M = 1.7;
/**
 * kicker: ボールから何 m 後ろ・どの高さにカメラを置くか。助走の構えの人（ボールの 3〜4m 後ろ、身長 1.7m まで）が
 * 目の前をふさがないように、その後ろから見下ろす。
 */
const KICKER_BACK_M = 8;
const KICKER_EYE_M = 2.6;
/** kicker: ボールが写る高さ（画面の真ん中 = 0、下の端 = -1） */
const KICKER_BALL_Y = -0.42;
/** ground: タッチライン外側からの離れ（m）。ライン際すれすれの臨場感を優先し浅めに取る */
const GROUND_CAM_OFFSET_M = 1.0;
/** ground: 目線の高さ（m、仕様どおり1.2m） */
const GROUND_EYE_HEIGHT_M = 1.2;
/** replay: 周回の半径と高さ（m） */
const REPLAY_ORBIT_DIST_M = 15;
const REPLAY_ORBIT_HEIGHT_M = 12;
/** broadcast: fovフィット計算(下のbroadcastRequiredHalfAngles)が前提とする画面アスペクト比
 * （横/縦）。実際のCanvasの実アスペクトとは一致しないことがあるが、水平画角を垂直画角
 * （three.jsのPerspectiveCamera.fovは垂直画角）へ換算するための固定値として使う。 */
const BROADCAST_ASSUMED_ASPECT = 1.55;
/** broadcast: fovフィットへ掛ける余白係数（必要画角ちょうどだと選手・ボールが画面端ぎりぎりに
 * なるため、一回り広げてから18〜40度にクランプする） */
const BROADCAST_FOV_MARGIN = 1.12;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 現在配置されている全トークン（選手・相手・ボール）のワールドXZ座標一覧。
 * broadcastカメラの簡易フィット計算にのみ使う（描画自体は別途TokensLayer側が行う）。 */
function collectTokenWorldPoints(state: BoardState, dims: PitchDims): WorldPoint2[] {
  const pts: WorldPoint2[] = [];
  const ball = state.ball ?? { x: 50, y: 50 };
  pts.push(boardToWorld(ball, dims));
  for (const s of state.slots) {
    if (s.pid != null) pts.push(boardToWorld(s, dims));
  }
  for (const o of state.opponents ?? []) {
    pts.push(boardToWorld(o, dims));
  }
  return pts;
}

/** 点群を包含する円（中心・半径）。トークンが1点しか無ければ半径0を返す */
function boundingCircle(pts: WorldPoint2[]): { cx: number; cz: number; r: number } {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  let r = 0;
  for (const p of pts) {
    r = Math.max(r, Math.hypot(p.x - cx, p.z - cz));
  }
  return { cx, cz, r };
}

/**
 * broadcastのfovフィット計算（C-2項）。旧実装は「水平バウンディング円半径 ÷ カメラ→中心の
 * 3D距離」のatanを画面全体の必要半画角として扱っていたが、これは実質「対角方向の半画角」を
 * 「水平半画角」として過大評価するもので、常に上限40度へクランプされ選手が小さく写りすぎて
 * いた。正しくは、各トークン位置をカメラのローカル空間（forward=注視点方向、right/upは
 * world-upから作った正規直交基底）へ個別に投影し、水平方向・垂直方向それぞれで実際に必要な
 * 半画角の最大値を別々に求める。three.jsのPerspectiveCamera.fovは垂直画角のため、水平側の
 * 必要半画角はBROADCAST_ASSUMED_ASPECT(想定アスペクト比)で垂直画角相当へ換算してから
 * 垂直側と比較する。トークンは接地点(y=0)として扱う（選手モデルの身長ぶんの見込み角は
 * BROADCAST_FOV_MARGINの余白で吸収する）。 */
function broadcastRequiredHalfAngles(
  points: WorldPoint2[],
  cam: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number }
): { hHalf: number; vHalf: number } {
  const fx = target.x - cam.x;
  const fy = target.y - cam.y;
  const fz = target.z - cam.z;
  const flen = Math.hypot(fx, fy, fz) || 1;
  const fwd = { x: fx / flen, y: fy / flen, z: fz / flen };
  // world up(0,1,0)からright/upの正規直交基底を作る（broadcastのカメラ位置関係上、forwardが
  // ほぼ真上/真下を向くことは無く、この外積が退化することは無い）
  const crossX = fwd.y * 0 - fwd.z * 1;
  const crossY = fwd.z * 0 - fwd.x * 0;
  const crossZ = fwd.x * 1 - fwd.y * 0;
  const rlen = Math.hypot(crossX, crossY, crossZ) || 1;
  const right = { x: crossX / rlen, y: crossY / rlen, z: crossZ / rlen };
  const up = {
    x: right.y * fwd.z - right.z * fwd.y,
    y: right.z * fwd.x - right.x * fwd.z,
    z: right.x * fwd.y - right.y * fwd.x,
  };
  let hHalf = 0;
  let vHalf = 0;
  for (const p of points) {
    const dx = p.x - cam.x;
    const dy = 0 - cam.y; // トークンは接地点(y=0)として扱う
    const dz = p.z - cam.z;
    const xc = dx * right.x + dy * right.y + dz * right.z;
    const yc = dx * up.x + dy * up.y + dz * up.z;
    const depth = Math.max(1e-3, dx * fwd.x + dy * fwd.y + dz * fwd.z); // カメラ前方向の深度
    hHalf = Math.max(hHalf, Math.abs(Math.atan(xc / depth)));
    vHalf = Math.max(vHalf, Math.abs(Math.atan(yc / depth)));
  }
  return { hHalf, vHalf };
}

/** broadcastRequiredHalfAnglesの水平/垂直半画角から、垂直fov(度)を求める（余白倍率込み・
 * 18〜40度クランプ前の「本当に必要なfov」）。aspect省略時はBROADCAST_ASSUMED_ASPECTを使う。 */
function rawBroadcastFovDeg(
  points: WorldPoint2[],
  cam: { x: number; y: number; z: number },
  target: { x: number; y: number; z: number },
  aspect: number = BROADCAST_ASSUMED_ASPECT
): number {
  const { hHalf, vHalf } = broadcastRequiredHalfAngles(points, cam, target);
  const vFull = vHalf * 2;
  const hFullAsVertical = 2 * Math.atan(Math.tan(hHalf) / aspect);
  const fovRad = Math.max(vFull, hFullAsVertical) * BROADCAST_FOV_MARGIN;
  return fovRad * (180 / Math.PI);
}

/**
 * スタジアム（public/models/v2/stadium*.glb）の大きさ。作った物の実測値を、ここ 1 か所に置く。
 * 読み込みの前後でカメラの限界が変わらないように、画面側はいつもこの値を使う。
 */
export const STADIUM_VIEW = {
  /** 原点から外壁までのおよその半径・一番高い所（m） */
  radiusH: 108,
  topY: 36,
  /** 放送カメラの台（GLB の ANCHOR_BROADCAST）。反対側から撮るときは x を反転する */
  broadcast: { x: -56, y: 20.4, z: 0 },
  /** 客席の前の壁（角の丸い四角）の半分の幅・長さと、そこから屋根の外の縁までの奥行き */
  innerHalfX: 41,
  innerHalfZ: 60.5,
  depthM: 43,
} as const;
/** 輪の角の丸さ：前の壁 → 下の段の上の端 → 屋根の外の縁。[前の壁から外へ出た距離 m, |x/a|^n + |z/b|^n = 1 の 1/n] */
const BOWL_SHAPE: readonly (readonly [number, number])[] = [
  [0, 1 / 9],
  [19.2, 1 / 4],
  [STADIUM_VIEW.depthM, 1 / 2.45],
];
/** 客席の前の壁から外へ出た距離（m）。ピッチの側は 0、屋根の外の縁より外は Infinity。輪の形は作ったモデルと同じ式 */
function bowlOutM(x: number, z: number): number {
  const beyond = (out: number): boolean => {
    const [a, b] = out < BOWL_SHAPE[1][0] ? [BOWL_SHAPE[0], BOWL_SHAPE[1]] : [BOWL_SHAPE[1], BOWL_SHAPE[2]];
    const n = 1 / (a[1] + ((b[1] - a[1]) * (out - a[0])) / (b[0] - a[0]));
    return (Math.abs(x) / (STADIUM_VIEW.innerHalfX + out)) ** n + (Math.abs(z) / (STADIUM_VIEW.innerHalfZ + out)) ** n > 1;
  };
  if (!beyond(0)) return 0;
  if (beyond(STADIUM_VIEW.depthM)) return Infinity;
  let lo = 0;
  let hi: number = STADIUM_VIEW.depthM;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (beyond(mid)) lo = mid;
    else hi = mid;
  }
  return hi;
}
/** その場所で、客席や屋根に入らないカメラの高さ（m）。ピッチの側と、スタジアムの外では 0 */
export function standClearanceY(x: number, z: number): number {
  const out = bowlOutM(x, z);
  if (out === 0 || out === Infinity) return 0;
  return out <= 16 ? 2.8 + 0.55 * out : Math.min(STADIUM_VIEW.topY + 2, 11.6 + (out - 16) * 4.4);
}
/** その点が、客席か、前へ張り出した屋根の中か（手前にあってピッチを隠すかを調べる） */
export function insideStand(x: number, y: number, z: number): boolean {
  if (y > STADIUM_VIEW.topY) return false;
  const out = bowlOutM(x, z);
  if (out === 0 || out === Infinity) return false;
  return y < (out < 18 ? 1.3 + 0.5 * out : 17.2 + 0.63 * (out - 18)) || (y > 30 && out > 9);
}
/** 放送カメラを後ろへ下げる限界（|x|。これより外は上の段の客席の中） */
const BROADCAST_LIMIT_X_M = 56.5;

/** 相手のキーパーとみなす、相手のゴールの真ん中からの遠さ（盤面の %）。戦術ボードでは、味方のキーパーの始めの所を裏返した所（8〜9）まで入れる */
const OPP_KEEPER_PCT = { setPiece: 8, open: 11 };
/**
 * 相手には役割が無いので、相手のゴール（y = 100）の前の中央にいる 1 人をキーパーにする。
 * こちらのゴールの前にいる相手は攻めている人なので、数えない（守備の CK で 2 人目のキーパーが出ないように）
 */
export function findOppKeeper({ opponents, setPiece }: Pick<BoardState, "opponents" | "setPiece">): number {
  let best = -1;
  let bestD = setPiece ? OPP_KEEPER_PCT.setPiece : OPP_KEEPER_PCT.open;
  opponents?.forEach((o, i) => {
    const d = Math.hypot(o.x - 50, o.y - 100);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** 味方の枠 0（フォーメーションの GK の枠）の人が、これより前（盤面の %）にいれば、キーパーではなく、フィールドの人として使っている */
const OWN_KEEPER_Y = 35;
/**
 * 戦術ボードの、味方のキーパー（枠の番号。いなければ -1）。2D の役割は、置いた所で決まる（自分のゴールの前に置けば GK）ので、
 * 引いて守る盤面では GK が何人にもなり、前へ出したキーパーは GK でなくなる。3D では、いつも 1 人だけにする
 */
export function findOwnKeeper({ slots }: Pick<BoardState, "slots">): number {
  if (slots[0]?.pid != null && slots[0].y < OWN_KEEPER_Y) return 0;
  let best = -1;
  slots.forEach((s, i) => {
    if (s.pid != null && s.role === "GK" && (best < 0 || Math.hypot(s.x - 50, s.y) < Math.hypot(slots[best].x - 50, slots[best].y))) best = i;
  });
  return best;
}

/** overhead: 画面の中で選手を収める範囲（-1〜1）。上は、右上の画質のボタンのぶん空ける */
const OVERHEAD_SAFE = { bottom: -0.88, top: 0.8, side: 0.92 };
const OVERHEAD_MIN_DIST_M = 22;

/**
 * 俯瞰：2D の盤面と同じ向き（画面の上 = 敵陣、画面の右 = 盤面の右）で、いる人とボールが収まる所まで寄る。
 * セットプレーは、狙うゴール・ボール・ゴールの側に続いている人・動きの通り道が入ればよい（9m より離れて
 * 後ろに残っている人や、自分のキーパーまで入れると、みんなが点になる）。
 */
function overheadPose(state: BoardState, dims: PitchDims, aspect: number): CameraPose {
  const fov = CAMERA_PRESET_FOV.overhead;
  let pts = collectTokenWorldPoints(state, dims);
  if (state.setPiece) {
    const goalZ = boardYToWorldZ(state.setPiece.side === "defense" ? 0 : 100, dims);
    const deep = (p: WorldPoint2) => Math.abs(goalZ - p.z);
    let limit = Math.max(dims.paDepthM, deep(pts[0]));
    for (const z of pts.map(deep).sort((a, b) => a - b)) if (z <= limit + 9) limit = Math.max(limit, z);
    pts = pts.filter((p) => deep(p) <= limit);
    for (const m of state.moves) for (const p of m.path) pts.push(boardToWorld(p, dims));
    for (const s of [-1, 1]) pts.push({ x: (s * dims.goalWidthM) / 2, z: goalZ + Math.sign(goalZ) * dims.goalNetDepthM });
  }
  const xs = pts.map((p) => p.x);
  const zs = pts.map((p) => p.z);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const near = Math.min(...zs);
  const far = Math.max(...zs);
  const tanV = Math.tan((fov * Math.PI) / 360);
  const tanH = tanV * aspect;
  let pose: CameraPose | null = null;
  // 45° で見下ろす。手前のスタンドの中に入ってしまうときだけ、もっと上から見る
  for (let deg = 45; deg <= 70; deg += 2.5) {
    const sin = Math.sin((deg * Math.PI) / 180);
    const cos = Math.cos((deg * Math.PI) / 180);
    const depth = (z: number, h: number, d: number, tz: number) => d + (z - tz) * cos - h * sin;
    const ndcY = (z: number, h: number, d: number, tz: number) => (h * cos + (z - tz) * sin) / (depth(z, h, d, tz) * tanV);
    for (let d = OVERHEAD_MIN_DIST_M; ; d += 1) {
      // 手前の人の足と、奥の人の頭が、使ってよい範囲の真ん中に来る注視点
      let lo = near - d;
      let hi = far + d;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        const below = ndcY(near, 0, d, mid) - OVERHEAD_SAFE.bottom;
        const above = OVERHEAD_SAFE.top - ndcY(far, 2, d, mid);
        if (below > above) lo = mid;
        else hi = mid;
      }
      const tz = (lo + hi) / 2;
      const fits =
        ndcY(near, 0, d, tz) >= OVERHEAD_SAFE.bottom &&
        pts.every((p) => Math.abs(p.x - cx) + 0.6 <= OVERHEAD_SAFE.side * tanH * depth(p.z, 1, d, tz));
      if (!fits && d < dims.pitchLengthM * 2) continue;
      pose = { position: [cx, d * sin, tz - d * cos], target: [cx, 0, tz], fov };
      break;
    }
    const behind = Math.abs(pose!.position[2]) - STADIUM_VIEW.innerHalfZ;
    if (behind < 12 || pose!.position[1] > STADIUM_VIEW.topY + 8) break;
  }
  return pose!;
}

/**
 * カメラプリセットの位置・注視点を算出する（純粋関数。現在の BoardState から一度だけ計算し、
 * 以降のトークン移動などには追従させない＝プリセット選択時にのみ視点を切り替える設計）。
 * dims省略＝8人制（後方互換）。11人制ピッチで計算するときは
 * computeCameraPreset(id, state, getPitchDims(11)) のように渡す（SetPiece3D側が
 * state.setPiece.format から選んで渡すだけにする＝この関数自身はstateのformatを見ない）。
 * - overhead: 2D の盤面と同じ向きの 45° 俯瞰。今いる人とボールが収まる所まで寄る（overheadPose）。
 * - broadcast: 実際のテレビ中継と同じ「メインスタンド中腹に固定設置されたカメラ」。
 *   X側は被写体フィット中心と逆サイドへ回り込む「逆アングル方式」（C-1項）で選ぶため、
 *   距離自体は伸縮させないまま常に被写体との間に十分な距離を確保する（片側固定だと
 *   手前側のCK/FKでカメラのすぐ近くに被写体が来てフレーム外に出ていたバグの対策）。
 *   画角(fov)は現在配置されている全トークン（選手・相手・ボール）をカメラ空間へ投影した
 *   実際の必要半画角から求める「ズーム」（C-2項、rawBroadcastFovDeg）。アンカーが常に
 *   ボウル内側（外壁より内）に収まるため、引きすぎてスタジアム外へ出ることがない。実測では
 *   フレーム下端は芝の内側に着弾する＝手前スタンド上空・ボウル内側から見下ろす画になり、
 *   手前スタンド自体が画面に写り込むことはない（カメラがそこに設置されているため）。
 * - kicker: ボールの 8m 後ろ・高さ 2.6m（蹴る人の肩ごし）。コーナーはペナルティスポット、ほかは攻める
 *   ゴール（setPiece.side==="defense" なら y0 側、それ以外は y100 側）の方を向く。
 * - gk: 狙われるゴールを守る人（攻撃のセットプレーは相手の、ほかは自分たちのキーパー）の目で、ボールを見る。
 * - ground: ボールに近い側のタッチライン際に立つ目線1.2mの地上カメラ。スローインは投げる人の斜め後ろ、
 *   コーナーは中盤の側へ離れてタッチラインの外から。
 * - replay: ボールと狙うゴールの中間を 12m の高さから見下ろし、中盤の側からゆっくり回り始める
 *   （周回そのものは SetPiece3D.tsx 側。reduced-motion 時は静止したこの初期姿勢のまま）。
 * @param aspect 実際の画面アスペクト比(横/縦)。broadcast と overhead の寄り引きと、kicker の縦長の画面の
 *   直しに使う。省略時は BROADCAST_ASSUMED_ASPECT（従来の固定値）。
 */
export function computeCameraPreset(
  id: CameraPresetId,
  state: BoardState,
  dims: PitchDims = DEFAULT_DIMS,
  aspect?: number
): CameraPose {
  const ball = state.ball ?? { x: 50, y: 50 };
  const ballW = boardToWorld(ball, dims);

  if (id === "overhead") return overheadPose(state, dims, aspect ?? BROADCAST_ASSUMED_ASPECT);
  if (id === "broadcast") {
    // 実中継方式: カメラはスタジアムの放送の台（STADIUM_VIEW.broadcast）に固定し、画角で寄り引きする
    const rxMag = Math.abs(STADIUM_VIEW.broadcast.x);
    const ry = STADIUM_VIEW.broadcast.y;
    const { cx, cz } = boundingCircle(collectTokenWorldPoints(state, dims));
    // 逆アングル方式（C-1項）: アンカーのX側を被写体フィット中心cxと逆サイドに選ぶ。
    // 旧実装は常にX<0側（rx=-rxMag）固定だったため、被写体もたまたまX<0側（cx<=0、カメラと
    // 同じ側＝手前側）に寄るCK/FKでは距離が十分に取れず（ピッチ幅ぶんしか離れられない）、
    // 必要画角が18〜40度の上限を超えてフレーム外に出ていた（下のrawBroadcastFovDegを
    // 精密化しても、そもそも上限40では足りない距離だった）。cx<=0(手前側)ならX>0側へ回り込み、
    // cx>0(奥側。旧実装のX<0固定でも距離は元々十分だった)ならX<0側のまま＝どちらの場合も
    // アンカーは被写体と逆サイドになり、ピッチ幅+スタンド奥行ぶんの距離が常に確保される。
    const rx = (cx <= 0 ? 1 : -1) * rxMag;
    const rz = STADIUM_VIEW.broadcast.z;
    const target: [number, number, number] = [cx, 0.6, cz];
    const points = collectTokenWorldPoints(state, dims);
    const fitAspect = aspect ?? BROADCAST_ASSUMED_ASPECT;
    // 画角(fov)をズームとして使う（C-2項）: 全トークン位置をカメラ空間へ投影し、実際に必要な
    // 水平/垂直半画角からfovを求める（rawBroadcastFovDeg。旧実装の「水平バウンディング円半径
    // ÷3D距離」のatanは対角方向の半画角を水平半画角として過大評価しており、常に上限40へ
    // クランプされ選手が小さく写りすぎていた）。aspectは実際のCanvasアスペクト比
    // （SetPiece3D.tsx側から渡す。省略時はBROADCAST_ASSUMED_ASPECT）で、水平→垂直画角換算に使う。
    let camX = rx;
    let camY = ry;
    let camZ = rz;
    // 境界律速（後退がボウル内周で頭打ちになった）かどうか。trueのときだけfov上限を40度から
    // 必要値まで開放する（下記）。
    let boundaryLimited = false;
    const rawFovDeg = rawBroadcastFovDeg(points, { x: camX, y: camY, z: camZ }, { x: target[0], y: target[1], z: target[2] }, fitAspect);
    if (rawFovDeg > 40) {
      // C-2-bフォールバック: スマホ縦長など実アスペクトが想定より狭いと、必要fovが上限40を
      // 超えてトークンがフレーム外に出る。target→アンカー方向へカメラを後退させ距離を伸ばし、
      // 必要半画角そのものを縮める（後退倍率=tan(必要fov/2)/tan(40°/2)）。
      // 後退しすぎてスタジアムのボウル外（背面壁より外）へ出ないよう、倍率そのものを
      // 「|camX|がボウル内周（背面壁内側-2m相当。broadcastBowlInnerBoundaryXM参照）に達する
      // 倍率」で頭打ちにしてから x/y/z へ一括適用する。camXだけを事後クランプすると
      // target→カメラの直線から外れて俯角が急変するため、必ず倍率側を制限する。
      let factor = Math.tan((rawFovDeg * Math.PI / 180) / 2) / Math.tan((40 * Math.PI / 180) / 2);
      const dx = rx - target[0];
      if (dx !== 0) {
        const fMax = (Math.sign(dx) * BROADCAST_LIMIT_X_M - target[0]) / dx;
        if (factor > fMax) {
          factor = Math.max(1, fMax);
          boundaryLimited = true;
        }
      }
      camX = target[0] + dx * factor;
      camY = target[1] + (ry - target[1]) * factor;
      camZ = target[2] + (rz - target[2]) * factor;
    }
    // 後退後の実際のカメラ位置で最終fovを求め直す。通常は18〜40度クランプだが、
    // 後退が境界律速で距離を伸ばしきれなかったケースに限り、フレームアウトさせないことを
    // 優先して上限を必要値（最大66度）まで開放する（広角の歪みより選手が写らないことの
    // ほうが致命的）。実UIのCanvasはヘッダー/バー込みでアスペクト比≳0.6となり、
    // 0.6で必要fov≈63のため66で実機の全ケースを収容できる（Node計算で確認）。
    // それ未満の合成的な極端縦長は66度で妥協する。
    const finalRawFov = rawBroadcastFovDeg(
      points,
      { x: camX, y: camY, z: camZ },
      { x: target[0], y: target[1], z: target[2] },
      fitAspect
    );
    const fovDeg = boundaryLimited
      ? clamp(finalRawFov, 18, 66)
      : clamp(finalRawFov, 18, 40);
    return {
      position: [camX, camY, camZ],
      target,
      fov: fovDeg,
    };
  }
  if (id === "kicker") {
    const attackGoalY = state.setPiece?.side === "defense" ? 0 : 100;
    const goalZ = boardYToWorldZ(attackGoalY, dims);
    const dir = Math.sign(goalZ - ballW.z) || (attackGoalY >= 50 ? 1 : -1);
    // 蹴る人の肩ごし：ボールから狙う所と反対へ下がる。助走の構え（ボールの 3〜4m 後ろ）の人より後ろ・上。
    // コーナーは狙いがペナルティスポット、ほかはゴールの中央
    const corner = Math.abs(goalZ - ballW.z) < 3 && Math.abs(ballW.x) > dims.pitchWidthM / 4;
    const aimZ = corner ? goalZ - dir * dims.pkSpotM : goalZ;
    const dx = ballW.x;
    const dz = ballW.z - aimZ;
    const d = Math.hypot(dx, dz) || 1;
    const ux = d > 0.5 ? dx / d : 0;
    const uz = d > 0.5 ? dz / d : -dir;
    // 縦長の画面は横が狭いので、助走の人が入るように下がって、画角も広げる
    const tall = (aspect ?? 1) < 0.9;
    let back = tall ? KICKER_BACK_M + 3 : KICKER_BACK_M;
    // 客席の前の壁の手すりが手前に写らないよう、壁の内側に収まる所まで近づく（11 人制のコーナー）
    const outside = (m: number) => standClearanceY(ballW.x + ux * m, ballW.z + uz * m) > 0;
    while (back > 5 && outside(back + 0.6)) back -= 0.25;
    // 縦長で近づいたときは、左後ろに立つ助走の人が外れるので、画角をさらに広げて少し左へ向ける
    const close = tall && back < KICKER_BACK_M;
    const fov = CAMERA_PRESET_FOV.kicker + (close ? 22 : tall ? 6 : 0);
    const turn = close ? 0.11 : 0;
    const px = ballW.x + ux * back;
    const pz = ballW.z + uz * back;
    const py = Math.max(KICKER_EYE_M, standClearanceY(px, pz));
    // ボールが再生バーに隠れないよう、画面の KICKER_BALL_Y の高さに写る向きへ見下ろす
    const down = Math.atan2(py, back) + Math.atan(KICKER_BALL_Y * Math.tan((fov * Math.PI) / 360));
    const reach = Math.min(d + back, py / Math.tan(Math.max(0.03, down)));
    return {
      position: [px, py, pz],
      target: [px - (ux * Math.cos(turn) + uz * Math.sin(turn)) * reach, 0, pz - (uz * Math.cos(turn) - ux * Math.sin(turn)) * reach],
      fov,
    };
  }
  if (id === "ground") {
    // タッチライン際、ボールに近い側に立つ簡易ピッチサイドカメラ（目線1.2m）。
    // 他プリセットと同じく、プリセット選択時に一度だけ計算する（ボールの以後の移動には追従しない）。
    const side = ballW.x >= 0 ? 1 : -1;
    const x = side * (dims.pitchWidthM / 2 + GROUND_CAM_OFFSET_M);
    // コーナーは、蹴る人の足だけが大写しにならないように、中盤の側へ 6.5m 離れてタッチラインの外から
    if (Math.abs(ballW.x) > dims.pitchWidthM / 2 - 1.5 && Math.abs(ballW.z) >= dims.pitchLengthM / 2 - 3) {
      return {
        position: [side * (dims.pitchWidthM / 2 + 1.6), GROUND_EYE_HEIGHT_M, ballW.z - Math.sign(ballW.z) * 6.5],
        target: [ballW.x - side * 0.6, 0.95, ballW.z],
        fov: CAMERA_PRESET_FOV.ground,
      };
    }
    // スローイン（ボールがタッチライン上で、コーナーではない）は、投げる人が目の前をふさぐので斜め後ろへずらす
    if (Math.abs(ballW.x) > dims.pitchWidthM / 2 - 1.5) {
      const dir = state.setPiece?.side === "defense" ? -1 : 1;
      return {
        position: [side * (dims.pitchWidthM / 2 + 3), 1.6, ballW.z - dir * 6],
        target: [ballW.x - side * 3, 0.9, ballW.z + dir],
        fov: CAMERA_PRESET_FOV.ground,
      };
    }
    return {
      position: [x, GROUND_EYE_HEIGHT_M, ballW.z],
      target: [ballW.x, 0.5, ballW.z],
      fov: CAMERA_PRESET_FOV.ground,
    };
  }
  if (id === "replay") {
    const angle0 = Math.PI / 5;
    // 周回中心はボールと狙うゴールの間（人が集まる所）。横はほぼ中央
    const goalZ = boardYToWorldZ(state.setPiece?.side === "defense" ? 0 : 100, dims);
    const cx = ballW.x * 0.2;
    // ゴールの前に立つ人が画面の中ほどに来るように、中間からさらに中盤の側へ 6m
    const cz = (ballW.z + goalZ) / 2 - Math.sign(goalZ || 1) * 6;
    // カメラは中盤の側から撮る（ゴール際でも客席の前へ出ない）
    const radius = REPLAY_ORBIT_DIST_M;
    return {
      position: [cx + radius * Math.cos(angle0), REPLAY_ORBIT_HEIGHT_M, cz - Math.sign(goalZ || 1) * radius * Math.sin(angle0)],
      target: [cx, 1.0, cz],
      fov: CAMERA_PRESET_FOV.replay,
    };
  }
  if (id === "exterior") {
    const dist = exteriorFitDistanceM(STADIUM_VIEW.radiusH) * CAMERA_TUNING.exteriorPresetDistMult;
    const azRad = (CAMERA_TUNING.exteriorAzimuthDeg * Math.PI) / 180;
    const elRad = (CAMERA_TUNING.exteriorElevationDeg * Math.PI) / 180;
    const horiz = dist * Math.cos(elRad);
    const targetY = STADIUM_VIEW.topY * CAMERA_TUNING.exteriorTargetHeightRatio;
    return {
      position: [
        horiz * Math.cos(azRad),
        targetY + dist * Math.sin(elRad),
        horiz * Math.sin(azRad),
      ],
      target: [0, targetY, 0],
      fov: CAMERA_PRESET_FOV.exterior,
    };
  }
  // gk: 狙われるゴールを守る人の目で、ボールを見る（攻撃のセットプレーは相手の、ほかは自分たちのキーパー）
  const theirs = state.setPiece?.side === "attack";
  const goalZ = boardYToWorldZ(theirs ? 100 : 0, dims);
  const token = theirs ? state.opponents?.[findOppKeeper(state)] : state.slots.find((s) => s.pid != null && s.role === "GK");
  const keeper = token && boardToWorld(token, dims);
  const eye = keeper && Math.hypot(keeper.x, keeper.z - goalZ) < 9 ? keeper : { x: 0, z: goalZ - Math.sign(goalZ) * 1.7 };
  return {
    position: [eye.x, EYE_HEIGHT_M, eye.z],
    target: [ballW.x, 0.3, ballW.z],
    fov: CAMERA_PRESET_FOV.gk,
  };
}

/* ============================================================
   色（チームのキット・電光の看板）
   ============================================================ */
/** 味方フィールドプレイヤーの3D固定ユニフォーム色。2Dトークンはポジション別色(GK=金/FW=橙等)だが、
 * 3Dでそのまま使うとFW橙・GK金と味方GK(蛍光黄)が被って見分けづらいため、3Dは
 * 「味方=単一のチームジャージ色」に統一する(クラブカラーの深緑。白ショーツ+白背番号で芝と分離) */
export const OWN_KIT_JERSEY = "#0c6e37";
export const LED_BG_COLOR = "#0d2f6b";
export const LED_TEXT_COLOR = "#ffffff";

/* ============================================================
   ボールの弾道
   ============================================================ */
/** ルート（ピッチ%座標の点列）のワールド長(m)。lib/animation.ts の pathLen は x/y(%) を
 * 等価な距離として扱う簡易長さのため、x/y でメートル換算比が異なるピッチ寸法（dims）を
 * 考慮したい弾道計算ではこちらを使う（boardToWorldで実座標へ写してから合算）。dims省略＝8人制 */
export function worldPathLengthM(path: Point[], dims: PitchDims = DEFAULT_DIMS): number {
  let L = 0;
  for (let i = 1; i < path.length; i++) {
    const a = boardToWorld(path[i - 1], dims);
    const b = boardToWorld(path[i], dims);
    L += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return L;
}

/** 弾道ごとの最高点(m)。ground=0（転がり） / driven=近いほど低く、25m から先は1.5m /
 * lofted=距離に比例し最大4mでクランプ（近距離のロブでもうっすら弧が見えるよう最低1mは確保） */
export function trajectoryApexM(trajectory: BallTrajectory, distanceM: number): number {
  if (trajectory === "ground") return 0;
  if (trajectory === "driven") return Math.min(1.5, 0.25 + distanceM * 0.05);
  return Math.min(4, 1 + distanceM * 0.12);
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 弾道の進捗progress（0-1）における追加の高さ(m)。
 * 対称放物線（progress=0.5で最高点、0/1で地面）。ground・進捗0/1付近では常に0に近い */
export function trajectoryHeightM(trajectory: BallTrajectory, progress: number, distanceM: number): number {
  const apex = trajectoryApexM(trajectory, distanceM);
  if (apex <= 0) return 0;
  const p = clamp01(progress);
  return apex * 4 * p * (1 - p);
}
