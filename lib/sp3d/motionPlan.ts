/**
 * 動きの割り当て（正本は specs/sp3d-models.md §10）。three.js・React・盤面の形に依存しない。
 *
 * 入力（動く人の点の列・ボールの動き・状況）から、全員の位置・向き・動きの重ね方を
 * 1/60 秒の格子で前もって全部計算する。sample() は補間と足し合わせだけなので、
 * 再生バーでどこへ飛んでも、同じ時刻なら必ず同じ結果になる。
 *
 * 座標は rig.ts と同じ（+Y 上。向き yaw は atan2(dx, dz)、yaw = 0 で +Z を向く）。
 * 動きの中の点 (x, z) は、世界では (cos·x + sin·z, -sin·x + cos·z) になる（x+ = 選手の左）。
 */
import type { ClipMeta } from "./pose";

export interface Vec2 {
  x: number;
  z: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 動きの、割り当てに要る所だけ（lib/sp3d/pose.ts の ClipData はそのまま渡せる） */
export interface PlanClip {
  dur: number;
  meta: ClipMeta;
  frames?: number;
  /** frames × 3（x, z, 向き）。基準点の動き */
  root?: Float32Array | null;
  /** frames × 3。腰の位置（足元の影の大きさに使う） */
  pel?: Float32Array;
}

export interface PlanActor {
  id: string;
  side: "own" | "opp";
  keeper: boolean;
  number?: number;
  /** 時刻 → 位置の関数か、時刻つきの点の列（間は直線） */
  pos: ((t: number, out: Vec2) => void) | readonly { t: number; x: number; z: number }[];
  /** 初めの向き（ボールが真下にあって向きが決められないときに使う） */
  yaw: number;
  /**
   * 場所が、人の決めた物。セットプレーを蹴る人になっても、ボールの後ろへ寄せずにそこで待たせ、そこから助走させる
   * （既定の配置の蹴る人は、見やすいようにボールから 3〜11m 離して描いてあるので、寄せる）
   */
  placed?: boolean;
}

export interface PlanBall {
  from: Vec2;
  to: Vec2;
  start: number;
  dur: number;
  kind: "pass" | "shot" | "throw" | "dribble";
  trajectory: "ground" | "driven" | "lofted";
  /** 道のりの割合 p（0〜1）→ 位置。無ければ from → to の直線 */
  at?: (p: number, out: Vec3) => void;
  /** 道のりの割合 p → 高さ（ボールの中心）。at が無いときに使う */
  height?: (p: number) => number;
  /** 時間の割合 → 道のりの割合。無ければ、蹴った直後がいちばん速く、だんだん遅くなる */
  pace?: (u: number) => number;
  /** 飛ぶのに要る時間。dur がこれより長ければ、そのぶん蹴るのを待つ（着く時刻は変えない） */
  flight?: number;
  /** 盤面が「この人へ」「ゴールへ」と指定しているとき */
  toId?: string;
  toGoal?: boolean;
}

export interface PlanSituation {
  /** ck / fk / throwin / open など */
  kind: string;
  /** 盤面 1% が何 m か（蹴る人・受ける人を「盤面の 8% 以内」で探すため） */
  pct: Vec2;
  halfW: number;
  halfL: number;
  goalW: number;
  /** ゴールの奥行き（m） */
  netDepth?: number;
  /** 壁とみなす隣どうしの間隔（m）。仕様は 1.3。盤面の見やすさのために離して置く配置には大きめを渡す */
  wallGap?: number;
  /** セットプレーで蹴る側。分かれば、最初に蹴る人はこの側から選ぶ */
  takerSide?: "own" | "opp";
}

export interface PlanInput {
  actors: PlanActor[];
  balls: PlanBall[];
  total: number;
  clips: ReadonlyMap<string, PlanClip>;
  situation: PlanSituation;
  /** 1 本目が動き出すまで、ボールが置いてある所（無ければ 1 本目の始まり） */
  ballRest?: Vec2;
  /** 再生の前からボールを持っている人 */
  holder?: string | null;
}

export interface SampleLayer {
  clip: string;
  time: number;
  weight: number;
  upper: boolean;
  /** 立っている動き（息づかいを足してよい） */
  idle: boolean;
}

export interface PlanSample {
  x: number;
  z: number;
  yaw: number;
  layers: SampleLayer[];
  /** layers のうち使う数 */
  count: number;
  look: { yaw: number; pitch: number; weight: number };
  /** 立っている人の、体の小さなくせ（ラジアン）。同じ姿勢が並ばないようにする */
  sway: { twist: number; lean: number; head: number };
  /** 地面から浮いている高さ（m）。足元の丸い影の大きさに使う */
  lift: number;
  /** 1 回の動作が占める割合（0〜1） */
  action: number;
}

export function createSample(): PlanSample {
  return {
    x: 0,
    z: 0,
    yaw: 0,
    layers: Array.from({ length: 12 }, () => ({ clip: "", time: 0, weight: 0, upper: false, idle: false })),
    count: 0,
    look: { yaw: 0, pitch: 0, weight: 0 },
    sway: { twist: 0, lean: 0, head: 0 },
    lift: 0,
    action: 0,
  };
}

export interface PlanAction {
  actorId: string;
  clip: string;
  /** 触れる瞬間（跳ぶだけの動きは頂点） */
  contact: number;
  /** 動きの中の時刻 0 にあたる時刻（contact - clip の contact） */
  zero: number;
  end: number;
  /** 触れる瞬間のボールの位置 */
  ball: Vec3 | null;
  /** 触れる瞬間の基準点の位置と向き */
  ax: number;
  az: number;
  yaw: number;
  /** 終わりの姿勢で止まる */
  hold: boolean;
  /** 上半身だけ（位置は変えない） */
  upper: boolean;
  /** 1 = 呼ぶ, 2 = 跳ぶ, 3 = 受ける, 4 = 蹴る, 5 = キーパーが止める（重なったら大きい方を残す） */
  priority: number;
  /** 始まりと終わりの混ぜ */
  inStart: number;
  outStart: number;
  outEnd: number;
  /** 位置を動きに合わせ始める時刻（-Infinity = 最初から） */
  approach: number;
  /** セットプレーで最初に蹴る人（盤面では助走の分だけ離れて立っている） */
  taker: boolean;
  /** ボールの行き先が分かる時刻（蹴られる少し前）。受ける人・競る人は、これより前から寄り始めない */
  seen: number;
  /** 盤面が「この人へ」と決めた受け手（遠くても、ボールの所まで行く） */
  sure: boolean;
  /** 走ってきて、そのまま前か横へ蹴る（ボールは止めずに、少し前へ転がして追いつく） */
  onRun: boolean;
}

const GAITS = ["walk", "jog", "run", "sprint", "backpedal", "shuffle_l", "shuffle_r"] as const;
const NG = GAITS.length;
const GAIT_ANGLE = [0, 0, 0, 0, Math.PI, Math.PI / 2, -Math.PI / 2];
const GAIT_CYCLE_FALLBACK = [1.5, 2.3, 3.7, 4.9, 1.5, 1.3, 1.3];

const FPS = 60;
const DT = 1 / FPS;
const MAX_LEAD_IN_S = 1.6;
/** 置き直したキッカーが、遠くから走ってくるときの上限 */
const MAX_RUN_UP_S = 3.2;
const MAX_OFFSET_M = 3.5;
/** セットプレーのキッカーは、盤面ではボールの 6〜11m 後ろに置かれる（setPieceLayouts.ts。11 人制ほど遠い） */
const MAX_TAKER_OFFSET_M = 18;
/** 1 本目を蹴る（投げる）人を探す範囲（m） */
const TAKER_RANGE_M = 16;
const RETURN_S = 0.8;
/** 受け手がボールへ走る速さ（平均。m/s） */
const RUN_MPS = 3.6;
/** 頭で合わせに行くのは、ゴールからこの距離まで（m）。それより遠い浮き球は、落ちてきた所を足で止める */
const HEAD_RANGE_M = 20;
/** 動作のあと、盤面の位置へ戻る速さ（平均。m/s）。盤面の動きに足されるので、ゆっくり */
const BACK_MPS = 1.4;
/** これより近ければ、初めから動作の始まる所で待つ（m） */
const NEAR_M = 0.8;
/** 走ってきて間に合わせるとき、遅くとも触れる何秒前に動作へ入るか */
const JOIN_S: Record<string, number> = { header: 0.42, jump: 0.42, gk_catch: 0.5, gk_scoop: 0.35 };
const JOIN_DEFAULT_S = 0.3;
/** 蹴る動きは、最後の 1 歩（踏み込み）の前から見せたい。間に合わないときだけ、これより遅く入る */
const JOIN_KICK_S = 0.5;
/**
 * 蹴る足が、触れる前の最後に地面へ着く時刻（触れる何秒前か）。走ってきた足の運びを、この 1 歩に合わせる
 * （移動の動きは、どれも 0 秒 = 左足が着く瞬間、半周 = 右足が着く瞬間）
 */
const LAST_STEP_S: Record<string, number> = { shot: 0.46, kick: 0.46, cross: 0.46, pass: 0.56 };
/** 走る向きとボールの出る向きが、これだけ離れていたら、走りながらのクロスの蹴り方にする */
const CROSS_MIN = 58;
const CROSS_MAX = 132;
/** 走りながら蹴るとき、蹴る所へボールを押し出してから追いつくまで（秒） */
const PUSH_S = 1.05;
/** 壁を越すボールの、壁の上での高さ（跳んだ頭の上。m） */
const OVER_WALL_M = 2.6;
/** 盤面の上でこれだけ動いたら、その人は次の動きに入ったとみなす（m） */
const LEAVE_M = 0.3;
/** 運ぶときの、体の中心からボールまで（足元 〜 走っているとき。m） */
const DRIBBLE_NEAR_M = 0.42;
const DRIBBLE_FAR_M = 0.95;
/** 1 回のタッチで進む距離（m） */
const TOUCH_M = 3;
const BLEND_IN_S = 0.18;
const BLEND_OUT_S = 0.25;
/** 最後の姿で待っていた人が起き上がる時間 */
const HOLD_OUT_S = 0.5;
const BALL_R = 0.11;
/** ゴールの線から網の手前まで転がる時間 */
const NET_ROLL_S = 0.6;
/** 横っ跳びの指先と、ボールの通る所との間（m） */
const DIVE_SHORT_M = 0.3;
/** 1 コマでこれより飛んだら瞬間移動（歩きや走りと数えない） */
const TELEPORT_M = 0.5;
const DEG = Math.PI / 180;

/** Math.hypot は遅いので、格子を回す所が多いここでは使わない */
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number): number => {
  if (a >= -Math.PI && a < Math.PI) return a;
  let v = (a + Math.PI) % (Math.PI * 2);
  if (v < 0) v += Math.PI * 2;
  return v - Math.PI;
};
const lerpAngle = (a: number, b: number, k: number): number => a + wrap(b - a) * k;
function hash(text: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** 立つ動きの切り替え（[この時刻から, 動き]） */
type IdleSpan = [number, string];

interface Track {
  id: string;
  dataX: Float32Array;
  dataZ: Float32Array;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  moveW: Float32Array;
  phase: Float32Array;
  gait: Float32Array;
  lookYaw: Float32Array;
  lookPitch: Float32Array;
  actions: PlanAction[];
  idles: IdleSpan[];
  idleRate: number;
  idleOffset: number;
  sway: [number, number, number];
}

export interface BallHold {
  actorId: string;
  from: number;
  to: number;
  /** 手から離れて、盤面の道すじへ戻るまでの時間（秒）。無ければ 0.12 */
  out?: number;
}

/** rise = 届くまでに上がる / fall = 出てから下りる / drop = 落ちて、小さく弾む / bounce = 着いた所から弾む / arc = 途中を高くする */
export interface BallLift {
  type: "rise" | "fall" | "drop" | "bounce" | "arc";
  start: number;
  dur: number;
  height: number;
}

/** 1 本ぶんの飛び方 */
export interface BallFlight {
  /** input.balls の何番目か */
  index: number;
  start: number;
  end: number;
  /** 線のどこまで進むか（時間の割合。ふつうは 1。途中で次が蹴られたら、そこまで） */
  reach: number;
  at: (u: number, out: Vec3) => void;
}

/** ボールを (x, z) に置いておく。roll があれば、その秒数をかけて (fx, fz) から転がる */
export interface BallPin {
  start: number;
  end: number;
  x: number;
  z: number;
  fx: number;
  fz: number;
  roll: number;
}

/** 運んでいる間の道すじ（1/60 秒の刻み。x[0] が start） */
export interface BallCarry {
  start: number;
  end: number;
  x: Float32Array;
  z: Float32Array;
}

/** ボールの位置を決める物の全部。盤面のボールの位置は使わない（受けた人の 3m 先に浮いてしまうため） */
export interface BallCourse {
  rest: Vec2;
  flights: BallFlight[];
  pins: BallPin[];
  carries: BallCarry[];
  lifts: BallLift[];
}

export interface MotionPlan {
  /** 再生の前に足す助走の時間。t は -leadIn から始まる */
  leadIn: number;
  total: number;
  /** 動きが全部終わる時刻（total より後のことがある） */
  end: number;
  clips: ReadonlyMap<string, PlanClip>;
  tracks: Map<string, Track>;
  actions: PlanAction[];
  /** 手でボールを持っている間（スローの振りかぶり・キーパーが捕ったあと） */
  holds: BallHold[];
  /** ボールの道すじ（ballPosition で読む） */
  ball: BallCourse;
  frames: number;
}

function actorFn(a: PlanActor): (t: number, out: Vec2) => void {
  if (typeof a.pos === "function") return a.pos;
  const pts = a.pos;
  return (t, out) => {
    let i = 0;
    while (i < pts.length - 2 && t > pts[i + 1].t) i++;
    const p = pts[i];
    const q = pts[Math.min(i + 1, pts.length - 1)];
    const k = q.t > p.t ? clamp((t - p.t) / (q.t - p.t), 0, 1) : 0;
    out.x = p.x + (q.x - p.x) * k;
    out.z = p.z + (q.z - p.z) * k;
  };
}

/** 飛んでいる間に遅くなる割合（始めは平均より速く、終わりは同じだけ遅い） */
const SLOWING: Record<PlanBall["trajectory"], number> = { ground: 0.26, driven: 0.14, lofted: 0.12 };

function ballFn(b: PlanBall): (p: number, out: Vec3) => void {
  if (b.at) return b.at;
  return (u, out) => {
    const k = clamp(u, 0, 1);
    out.x = b.from.x + (b.to.x - b.from.x) * k;
    out.z = b.from.z + (b.to.z - b.from.z) * k;
    out.y = b.height ? b.height(k) : BALL_R;
  };
}

/** 基準点の動き（x, z, 向き）を読む */
function rootAt(clip: PlanClip, u: number, out: number[]): void {
  const r = clip.root;
  if (!r) {
    out[0] = out[1] = out[2] = 0;
    return;
  }
  const n = r.length / 3;
  const f = (clamp(u, 0, clip.dur) / clip.dur) * (n - 1);
  const a = Math.min(n - 1, Math.floor(f));
  const b = Math.min(n - 1, a + 1);
  for (let i = 0; i < 3; i++) out[i] = r[a * 3 + i] + (r[b * 3 + i] - r[a * 3 + i]) * (f - a);
}

const FALLBACK: Record<string, string[]> = {
  cross_r: ["kick_r", "shot_r", "pass_r"],
  cross_l: ["kick_l", "shot_l", "cross_r"],
  kick_r: ["shot_r", "pass_r"],
  kick_l: ["shot_l", "kick_r", "pass_l"],
  shot_r: ["kick_r", "pass_r"],
  shot_l: ["kick_l", "shot_r"],
  pass_l: ["pass_r"],
  trap_l: ["trap_r"],
  gk_dive_l: ["gk_catch"],
  gk_dive_r: ["gk_catch"],
  gk_catch: ["gk_scoop", "header"],
  gk_scoop: ["gk_catch", "trap_r"],
  wall_jump: ["jump"],
  wall: ["idle_ready"],
  taker_wait: ["idle_ready", "idle_stand"],
  gk_set: ["idle_ready"],
  idle_hips: ["idle_stand"],
  idle_stand: ["idle_ready"],
};

function pickClip(clips: ReadonlyMap<string, PlanClip>, name: string): string | null {
  if (clips.has(name)) return name;
  for (const f of FALLBACK[name] ?? []) if (clips.has(f)) return f;
  return null;
}

/** 3 次のつなぎ（u = 0〜1、s = かける秒数。v0・v1 は両端の速さ） */
function hermite(u: number, s: number, p0: number, v0: number, p1: number, v1: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * s * v0 + (3 * u2 - 2 * u3) * p1 + (u3 - u2) * s * v1;
}

/** 全員の動きを前もって計算する */
export function planMotion(input: PlanInput): MotionPlan {
  const { clips, situation: sit, total } = input;
  const actorById = new Map(input.actors.map((a) => [a.id, a]));
  const posOf = new Map(input.actors.map((a) => [a.id, actorFn(a)]));
  const balls = input.balls
    .map((b, index) => ({ ...b, index }))
    .filter((b) => b.dur > 0)
    .sort((a, b) => a.start - b.start);
  const atOf = new Map<PlanBall, (p: number, out: Vec3) => void>(balls.map((b) => [b, ballFn(b)]));
  const tmp: Vec2 = { x: 0, z: 0 };
  const where = (id: string, t: number): Vec2 => {
    posOf.get(id)!(clamp(t, 0, total), tmp);
    return { x: tmp.x, z: tmp.z };
  };
  /**
   * 蹴り出す位置のずれ。盤面の線は、持っている人から離れた所（2D の記号が重ならないための余白）から
   * 始まるので、3D ではいまボールがある所から蹴り、着くまでに線へ合わせる
   */
  const shiftOf = new Map<PlanBall, Vec2>();
  /** 受ける人がいないので、転がって止まるボール */
  const rolling = new Set<PlanBall>();
  const flyTo = (b: PlanBall, u: number, out: Vec3) => {
    const k = SLOWING[b.trajectory];
    const p = b.pace ? b.pace(u) : rolling.has(b) ? 1 - (1 - u) ** 1.35 : u + k * u * (1 - u);
    out.y = BALL_R;
    atOf.get(b)!(p, out);
    const s = shiftOf.get(b);
    if (!s) return;
    out.x += s.x * (1 - p);
    out.z += s.z * (1 - p);
  };
  /** u = 時間の割合 */
  const ballPoint = (b: PlanBall, u: number): Vec3 => {
    const o = { x: 0, y: BALL_R, z: 0 };
    flyTo(b, u, o);
    return o;
  };
  const yawTo = (fx: number, fz: number, tx: number, tz: number): number => Math.atan2(tx - fx, tz - fz);

  /** t0 のあと、盤面でその人が動き出す時刻（動かなければ Infinity）。数十 cm の手直しは数えない */
  const leaveAt = (id: string, t0: number): number => {
    const p = where(id, t0);
    let from = t0;
    for (let t = t0; t <= total; t += 2 * DT) {
      const q = where(id, t);
      const d = len(q.x - p.x, q.z - p.z);
      if (d < 0.02) from = t;
      if (d > LEAVE_M) return from;
    }
    return Infinity;
  };
  /** 動いている人が、次に止まる時刻 */
  const stopAt = (id: string, t0: number): number => {
    for (let t = t0; t < total; t += 0.05) {
      const p = where(id, t);
      const q = where(id, t + 0.1);
      if (len(q.x - p.x, q.z - p.z) < 0.01) return t;
    }
    return total;
  };
  /** 盤面の上で進んでいる向き（止まっていれば、その前に進んだ向き） */
  const headingAt = (id: string, t: number, fallback: number): number => {
    const p = where(id, t);
    for (let u = t - 0.1; u > -0.1; u -= 0.1) {
      const q = where(id, u);
      if (len(p.x - q.x, p.z - q.z) > 0.25) return yawTo(q.x, q.z, p.x, p.z);
    }
    return fallback;
  };

  /* ---------- 1. 誰が何をするか ---------- */
  const actions: PlanAction[] = [];
  const holds: BallHold[] = [];
  const lifts: BallLift[] = [];
  const pins: BallPin[] = [];
  const flights: BallFlight[] = [];
  /** 持って運ぶ区間（道すじは、全員の位置が決まってから作る） */
  const runs: { id: string; start: number; go: number; end: number; from: Vec2 | null; to: Vec2 | null }[] = [];
  const CARRY_IN_S = 0.8;
  const wallIds = new Set<string>();
  const takers = new Map<string, number>();
  const throwHold = new Map<PlanAction, BallHold>();

  const add = (
    actorId: string,
    name: string,
    contact: number,
    ball: Vec3 | null,
    yaw: number,
    priority: number,
    opt: { upper?: boolean; start?: number; seen?: number; sure?: boolean } = {}
  ): PlanAction | null => {
    const use = pickClip(clips, name);
    if (!use) return null;
    const c = clips.get(use)!;
    const hit = c.meta.contact ?? c.dur * 0.5;
    const zero = opt.start ?? contact - hit;
    let ax: number;
    let az: number;
    if (ball) {
      const [bx, , bz] = c.meta.ball ?? [0, BALL_R, 0.3];
      ax = ball.x - (Math.cos(yaw) * bx + Math.sin(yaw) * bz);
      az = ball.z - (-Math.sin(yaw) * bx + Math.cos(yaw) * bz);
    } else {
      const p = where(actorId, contact);
      ax = p.x;
      az = p.z;
    }
    const a: PlanAction = {
      actorId,
      clip: use,
      contact,
      zero,
      end: zero + c.dur,
      ball,
      ax,
      az,
      yaw,
      hold: c.meta.kind === "hold",
      upper: !!opt.upper,
      priority,
      inStart: zero,
      outStart: 0,
      outEnd: 0,
      approach: 0,
      taker: false,
      seen: opt.seen ?? -Infinity,
      sure: !!opt.sure,
      onRun: false,
    };
    actions.push(a);
    return a;
  };

  /** キーパーが止めたボールは、次に動くまで手の中に置く（動きは最後の姿のまま待つ） */
  const keepBall = (a: PlanAction, next: PlanBall | undefined) => {
    a.hold = true;
    // 次に蹴るときはその 1 秒前から、歩き出すときはその前に、足元へ下ろす
    const to = Math.min(next ? next.start - 1 : Infinity, leaveAt(a.actorId, a.contact));
    holds.push({ actorId: a.actorId, from: a.contact, to: Math.max(a.contact + 0.1, to), out: 0.5 });
  };

  /** いちばん近い人。遠さは盤面の %（2D の「だれが持つか」と同じ）か、実寸（m） */
  const nearest = (p: Vec2, t: number, skip?: string | null, side?: "own" | "opp", limitM?: number): string | null => {
    let best: string | null = null;
    let bestD = limitM ?? 8;
    const unit = limitM ? { x: 1, z: 1 } : sit.pct;
    for (const a of input.actors) {
      if (a.id === skip || (side && a.side !== side)) continue;
      const q = where(a.id, t);
      const d = len((q.x - p.x) / unit.x, (q.z - p.z) / unit.z);
      if (d < bestD) {
        bestD = d;
        best = a.id;
      }
    }
    return best;
  };
  /** キーパーが守るゴールの z */
  const goalOf = (a: PlanActor): number => (where(a.id, 0).z >= 0 ? sit.halfL : -sit.halfL);

  /** 盤面が「この人へ」と決めて、いまボールを持っている人 */
  let owner: string | null = input.holder && actorById.has(input.holder) ? input.holder : null;

  /**
   * 蹴るのを wait 秒待つ人が、そこまで走ってきていたら、着いてから立ち止まらずに、そのぶんゆっくり走ってきて、
   * 走りの続きで蹴る。got = その前のボールを受けた時刻（それより前は変えない）。out = 蹴る向き
   */
  const slowInto = (id: string, at: number, wait: number, got: number, out: number) => {
    // 走ってきた向きと逆へ蹴るときは、早く着いて、回り込んでから蹴る
    if (Math.abs(wrap(out - headingAt(id, at, out))) > CROSS_MAX * DEG) return;
    const p = where(id, at);
    const near = where(id, at - 0.4);
    if (len(p.x - near.x, p.z - near.z) < 0.15) return;
    let go = at - 0.4;
    for (; go > 0; go -= 2 * DT) {
      const q = where(id, go);
      const o = where(id, go - 0.1);
      if (len(q.x - o.x, q.z - o.z) < 0.004) break;
    }
    const from = Math.max(0, go, got);
    // 走る時間が短すぎると、のろのろ歩くことになる。そのときは、着いてから待つ
    if (wait > (at - from) * 1.5) return;
    const base = posOf.get(id)!;
    const k = (at - from) / (at + wait - from);
    posOf.set(id, (t, out) => base(t <= from || t >= at + wait ? t : from + (t - from) * k, out));
  };

  /* 走る人が着くのに合わせて、蹴るのを待つ（蹴る人がすぐ走り出すときは、その前に蹴る） */
  let kicks = owner;
  let got = 0;
  for (const b of balls) {
    const from = kicks ?? nearest(b.from, b.start);
    const spare = b.flight ? b.dur - b.flight : 0;
    if (spare > 0.05 && b.flight) {
      // 受けてそのまま打つシュートは、ほかの人が着くのを待たない（待つと、止めた直後に慌てて打つことになる）
      const direct = b.kind === "shot" && got > 0 && b.start - got < 0.06;
      const wait = direct ? 0 : Math.min(spare, from ? Math.max(0, leaveAt(from, b.start) - 0.3 - b.start) : spare);
      if (from && wait > 0.05) slowInto(from, b.start, wait, got, yawTo(b.from.x, b.from.z, b.to.x, b.to.z));
      b.start += wait;
      b.dur = Math.min(b.dur - wait, b.flight * 1.3);
    }
    kicks = b.toId && actorById.has(b.toId) ? b.toId : null;
    got = b.start + b.dur;
  }

  const first: Vec2 = input.ballRest ?? (balls.length ? balls[0].from : { x: 0, z: 0 });
  /** 飛んでいない間にボールがある所と、そこへ来た時刻 */
  let rest: Vec2 | null = owner ? null : { x: first.x, z: first.z };
  let since = 0;
  /** 持った人がボールに触れた時刻（頭で落としたボールは、since より前） */
  let touched = 0;
  /** 持っている人が t に蹴り出す（運び終わる）所 */
  const feetAt = (id: string, t: number, fallback: number): Vec2 => {
    const p = where(id, t);
    const h = headingAt(id, t, fallback);
    return { x: p.x + Math.sin(h) * 0.55, z: p.z + Math.cos(h) * 0.55 };
  };
  /** 持っている間（since 〜 until）のボールの場所。次に蹴る所を返す */
  const possess = (until: number, aim: Vec2 | null): Vec2 | null => {
    if (!owner) return rest;
    const id = owner;
    const p = where(id, touched);
    const front = aim ? yawTo(p.x, p.z, aim.x, aim.z) : actorById.get(id)!.yaw;
    const go = leaveAt(id, touched);
    if (go < Math.min(until, total) && since < until) {
      const to = until < Infinity ? feetAt(id, until, front) : null;
      runs.push({ id, start: rest ? since : -Infinity, go: Math.max(go - 0.25, since), end: until, from: rest, to });
      return to;
    }
    if (rest) return rest;
    const at = { x: p.x + Math.sin(front) * 0.45, z: p.z + Math.cos(front) * 0.45 };
    pins.push({ start: -Infinity, end: until, x: at.x, z: at.z, fx: at.x, fz: at.z, roll: 0 });
    return at;
  };
  /** 浮き球をそのまま頭で打つ（次の蹴る動きは付けない） */
  const headed = new Set<number>();

  balls.forEach((b, i) => {
    /* 蹴り出す所：盤面の線の始まりではなく、いまボールがある所 */
    const line = ballPoint(b, 0);
    const spot = possess(b.start, ballPoint(b, 1));
    // だれも持っていないボールは、遠くから描かれた線には合わせない（盤面でもそこへ移る）
    if (spot && (owner || len(spot.x - line.x, spot.z - line.z) < 4)) {
      shiftOf.set(b, { x: spot.x - line.x, z: spot.z - line.z });
    }
    const next = balls[i + 1];
    // 着く前に次が始まるときは、そこまでで次に渡す
    const reach1 = next ? clamp((next.start - b.start) / b.dur, 0, 1) : 1;
    const lands = b.start + b.dur * reach1;
    const from = ballPoint(b, 0);
    const near = ballPoint(b, 0.05);
    const end = ballPoint(b, reach1);
    const dist = len(end.x - from.x, end.z - from.z);
    const outYaw = dist > 0.05 ? yawTo(from.x, from.z, near.x, near.z) : 0;
    const seen = b.start - 0.15;
    const taker = i === 0 && !!sit.takerSide && !owner;
    const kicker =
      headed.has(i) || b.kind === "dribble"
        ? null
        : // セットプレーの 1 本目は蹴る側から（配置のキッカーは助走の分だけ後ろにいる）
          owner ?? (taker ? nearest(from, b.start - 0.05, null, sit.takerSide, TAKER_RANGE_M) : nearest(from, b.start - 0.05));
    const isThrow = b.kind === "throw" || (sit.kind === "throwin" && i === 0 && Math.abs(from.x) > sit.halfW - 1.5);
    if (kicker) {
      takers.set(kicker, Math.min(takers.get(kicker) ?? Infinity, b.start));
      // 前のボールがこの人へ来ると分かってから、蹴る所へ寄る
      const known = owner && i > 0 ? balls[i - 1].start - 0.15 : -Infinity;
      if (isThrow) {
        const use = pickClip(clips, "throw_in");
        const by = (use && clips.get(use)!.meta.ball?.[1]) || 2.0;
        const a = add(kicker, "throw_in", b.start, { x: from.x, y: by, z: from.z }, outYaw, 4);
        if (a) {
          a.taker = taker;
          const h: BallHold = { actorId: kicker, from: a.zero, to: b.start };
          holds.push(h);
          throwHold.set(a, h);
          lifts.push({ type: "fall", start: b.start, dur: b.dur, height: Math.max(0, by - from.y) });
        }
      } else {
        const fast = dist / b.dur > 16;
        const base = b.kind === "shot" ? "shot" : b.trajectory === "lofted" || fast || dist >= 18 ? "kick" : "pass";
        const p = where(kicker, b.start - 0.05);
        const back = where(kicker, b.start - 0.85);
        let name = base;
        let foot = "r";
        let onRun = false;
        if (len(p.x - back.x, p.z - back.z) > 0.8) {
          // 走ってきた：走る向きの左へ出すなら右足、右へ出すなら左足（まっすぐなら右足）。横へ大きく変えるときは、走りながらのクロス
          const turn = wrap(outYaw - headingAt(kicker, b.start - 0.05, outYaw)) / DEG;
          onRun = Math.abs(turn) < CROSS_MAX;
          if (turn < -12 && onRun) foot = "l";
          if (onRun && base !== "pass" && Math.abs(turn) > CROSS_MIN) name = "cross";
        } else {
          // 止まっている：右足が基本。ボールが体の真左にあるときだけ左足
          const dx = from.x - p.x;
          const dz = from.z - p.z;
          const lx = Math.cos(outYaw) * dx - Math.sin(outYaw) * dz;
          const lz = Math.sin(outYaw) * dx + Math.cos(outYaw) * dz;
          if (lx > 0.6 && lx > Math.abs(lz) * 1.5) foot = "l";
        }
        const a = add(kicker, `${name}_${foot}`, b.start, from, outYaw, 4, { seen: known, sure: kicker === owner });
        if (a) {
          a.taker = taker;
          a.onRun = onRun;
        }
      }
      // いちばん狙っている受け手は、蹴る前に手を上げて呼ぶ
      if (i === 0 && sit.kind !== "open") {
        const want = b.toId ?? nearest(end, b.start, kicker);
        const me = actorById.get(kicker);
        const to = want ? actorById.get(want) : undefined;
        if (to && me && to.side === me.side && !to.keeper && want !== kicker) {
          const use = pickClip(clips, "call");
          if (use) {
            const c = clips.get(use)!;
            add(to.id, "call", b.start - 0.15, null, 0, 1, { upper: true, start: b.start - 0.15 - c.dur });
          }
        }
      }
    }

    /* 受ける・競る・止める */
    const shooterSide = kicker ? actorById.get(kicker)?.side : undefined;
    const atGoal = (gz: number) => Math.abs(end.z - gz) < 4 && Math.abs(end.x) < sit.goalW / 2 + 2;
    let savedBy: string | null = null;
    let caught: { x: number; z: number; at: number } | null = null;
    if (b.kind === "shot" || b.toGoal) {
      const gk = input.actors.find((a) => a.keeper && a.side !== shooterSide && atGoal(goalOf(a)));
      if (gk) {
        // ボールがキーパーの横を通る瞬間
        const kp = where(gk.id, b.start);
        const dx = end.x - from.x;
        const dz = end.z - from.z;
        let u = 1;
        for (let k = 1; k <= 200; k++) {
          const q = ballPoint(b, k / 200);
          if ((q.x - kp.x) * dx + (q.z - kp.z) * dz >= 0) {
            u = k / 200;
            break;
          }
        }
        const q = ballPoint(b, u);
        const yaw = Math.atan2(-dx, -dz);
        const side = Math.cos(yaw) * (q.x - kp.x) - Math.sin(yaw) * (q.z - kp.z);
        const dive = Math.abs(side) > 0.7;
        // 頭で打った球は、まだ落ちきっていない
        const fall = lifts.find((l) => l.type === "fall" && l.start === b.start);
        const y = q.y + (fall ? fall.height * (1 - u) : 0);
        const name = !dive ? (y < 1.2 ? "gk_scoop" : "gk_catch") : side > 0 ? "gk_dive_l" : "gk_dive_r";
        // 横っ跳びは届かない（盤面ではゴールへ入る）。指先の少し先を通す
        const miss = dive ? -DIVE_SHORT_M * Math.sign(side) : 0;
        const aim = { x: q.x + Math.cos(yaw) * miss, y: q.y, z: q.z - Math.sin(yaw) * miss };
        const a = add(gk.id, name, b.start + b.dur * u, aim, yaw, 5);
        if (a) {
          savedBy = gk.id;
          if (!dive) {
            caught = { x: q.x, z: q.z, at: a.contact };
            keepBall(a, next);
            // 手の高さへ届くように、ボールの道すじを上げ下げする
            const by = clips.get(a.clip)!.meta.ball?.[1];
            if (by !== undefined) lifts.push({ type: "rise", start: b.start, dur: b.dur * u, height: by - y });
          }
        }
      }
    }

    // 浮き球は、盤面の落ちる所で頭の高さになるようにボールの高さを足す（lifts）
    const aerial = b.trajectory === "lofted";
    let receiver: string | null = null;
    if (!savedBy && ((b.kind !== "shot" && !b.toGoal) || aerial)) {
      receiver = b.toId && actorById.has(b.toId) && b.toId !== kicker ? b.toId : nearest(end, lands, kicker);
    }
    const sure = !!receiver && receiver === b.toId;
    const nextBy =
      !next || next.kind === "dribble" ? null : sure ? receiver : nearest(ballPoint(next, 0), next.start - 0.05);
    const oneTouch = !!next && !!receiver && nextBy === receiver && next.start - lands <= 0.5;
    // すぐ蹴り返すときは、足や頭に着く瞬間が次の始まりになるように、ボールを少しゆっくり運ぶ
    const arrive = oneTouch ? next.start : lands;
    flights.push({ index: b.index, start: b.start, end: arrive, reach: reach1, at: (u, out) => flyTo(b, u, out) });

    const before = ballPoint(b, Math.max(0, reach1 - 0.04));
    const inYaw = yawTo(end.x, end.z, before.x, before.z);
    /** 着くときの速さ */
    const inSpeed = len(end.x - before.x, end.z - before.z) / Math.max(DT, Math.min(reach1, 0.04) * b.dur);
    const inX = -Math.sin(inYaw);
    const inZ = -Math.cos(inYaw);
    const gz = end.z >= 0 ? sit.halfL : -sit.halfL;
    /** 着いた所から (dx, dz) へ far だけ進んだ所。ピッチの外へは出さない */
    const beyond = (dx: number, dz: number, far: number): Vec2 => {
      let k = far;
      const room = (v: number, d: number, half: number) => (Math.abs(d) < 1e-3 ? Infinity : Math.max(0, (half - v * Math.sign(d)) / Math.abs(d)));
      k = Math.min(k, room(end.x, dx, sit.halfW - 0.5), room(end.z, dz, sit.halfL - 0.6));
      return { x: end.x + dx * k, z: end.z + dz * k };
    };

    const r = receiver ? actorById.get(receiver)! : null;
    const rival = !!r && shooterSide !== undefined && r.side !== shooterSide;
    const distTo = (t: number, q: Vec2) => {
      const p = where(receiver!, t);
      return len(p.x - q.x, p.z - q.z);
    };
    /** 蹴られてから t までに、走って届く距離 */
    const legs = (t: number) => 0.6 + RUN_MPS * Math.max(0, t - b.start - 0.15);
    /** 着いた瞬間に触れられる人か */
    const ready = !!r && distTo(arrive, end) <= (sure ? legs(arrive) : aerial ? Math.min(MAX_OFFSET_M, legs(arrive)) : 0.8);
    /** 受けたあとも、この人がボールを持つ（自分で蹴る・運ぶ） */
    const keeps = sure && (nextBy === receiver || leaveAt(receiver!, arrive) < Math.min(next?.start ?? Infinity, total));
    /** 頭（キーパーは手）で合わせる：そのまま蹴り返すとき・はね返すとき・ゴール前の最後のボール */
    const high =
      !!r &&
      aerial &&
      ready &&
      distTo(arrive, end) <= legs(arrive - 0.3) &&
      (r.keeper || oneTouch || (!keeps && (rival || (!next && len(end.x, end.z - gz) < HEAD_RANGE_M))));

    /* 着いたあとのボールの場所（既定は、着いた所に残る） */
    let stay: Vec2 = caught ?? { x: end.x, z: end.z };
    let stayRoll = 0;
    const missed = (b.kind === "shot" || b.toGoal) && !caught && Math.abs(end.z - gz) < 1.5;
    if (missed && Math.abs(end.x) < sit.goalW / 2 - BALL_R) {
      // ゴールに入ったボールは、網の手前で止まる（盤面では線の上で止まる）
      const depth = Math.max(0.6, (sit.netDepth ?? 1.7) - 0.4);
      const run = Math.abs(end.z - from.z) > 1 ? (end.x - from.x) / Math.abs(end.z - from.z) : 0;
      const side = sit.goalW / 2 - 0.3;
      stay = { x: clamp(end.x + clamp(run, -1, 1) * depth, -side, side), z: gz + Math.sign(gz) * depth };
      stayRoll = clamp((2 * depth) / Math.max(1, inSpeed), 0.12, NET_ROLL_S);
    } else if (missed && !receiver) {
      // 枠を外れたボールは、線の外へ抜ける
      stay = { x: end.x + inX * 3, z: end.z + inZ * 3 };
      stayRoll = 0.6;
    } else if (!caught && !ready && !oneTouch && reach1 === 1) {
      // 受ける人がいないボール：転がって止まる。浮き球は、弾んで少し先で止まる
      const room = (next?.start ?? Infinity) - arrive;
      if (!aerial) rolling.add(b);
      else if (room > 0.4) {
        stayRoll = Math.min(1.7, room - 0.05);
        stay = beyond(inX, inZ, next ? Math.min(1.5, stayRoll * 2) : 4);
        lifts.push({ type: "bounce", start: arrive, dur: stayRoll, height: end.y });
      }
    }

    let contactTime = arrive;
    let away = false;
    if (receiver && r) {
      if (high) {
        const name = r.keeper ? "gk_catch" : "header";
        const use = pickClip(clips, name);
        const by = (use && clips.get(use)!.meta.ball?.[1]) || 2.0;
        // 頭で合わせる向きは出ていく向き。来た向きから大きくは変えられない
        let yaw = inYaw;
        if (!r.keeper) {
          let out: number;
          if (oneTouch) {
            const n = ballPoint(next, 0.15);
            out = yawTo(end.x, end.z, n.x, n.z);
          } else {
            const toGoal = yawTo(end.x, end.z, 0, gz);
            out = rival ? toGoal + Math.PI : toGoal;
          }
          yaw = inYaw + clamp(wrap(out - inYaw), -75 * DEG, 75 * DEG);
        }
        const a = add(receiver, name, arrive, { x: end.x, y: by, z: end.z }, yaw, 3, { seen, sure });
        if (a) {
          const height = Math.max(0, by - end.y);
          lifts.push({ type: "rise", start: b.start, dur: arrive - b.start, height });
          if (r.keeper) keepBall(a, next);
          else if (oneTouch) {
            headed.add(i + 1);
            lifts.push({ type: "fall", start: next.start, dur: next.dur, height });
          } else {
            // 頭に当てたボールは、向いた方へ落ちて弾む
            stay = beyond(Math.sin(yaw), Math.cos(yaw), rival ? 7 : 5.5);
            stayRoll = Math.min(clamp(len(stay.x - end.x, stay.z - end.z) * 0.3, 0.7, 2), Math.max(0.3, (next?.start ?? Infinity) - arrive - 0.05));
            away = true;
            lifts.push({ type: "drop", start: arrive, dur: (next?.start ?? Infinity) - arrive, height });
          }
        }
      } else if (!oneTouch || aerial) {
        // 触れる所：着いた瞬間なら着く所、遅れて寄るなら止まる所
        const spot: Vec2 = ready ? end : stay;
        const close = sure || distTo(arrive, spot) <= 2;
        const limit = close ? (next ? next.start - 0.12 : arrive + 3) : Math.min(next?.start ?? total, arrive + 2.5);
        const there = (t: number) => (close ? distTo(t, spot) <= legs(t) : distTo(t, spot) <= 0.8);
        if (!ready) contactTime = Math.min(Math.max(arrive, limit), arrive + Math.max(0.1, stayRoll));
        while (!there(contactTime) && contactTime + 0.05 <= limit) contactTime += 0.05;
        if (there(contactTime) || (sure && distTo(contactTime, spot) < 6)) {
          const p = where(receiver, contactTime);
          // 止まったボールへ寄るときは、来た方からボールを向く
          const late = contactTime > arrive + 0.15 && len(p.x - spot.x, p.z - spot.z) > 0.6;
          let yaw = late ? yawTo(p.x, p.z, spot.x, spot.z) : inYaw;
          if (keeps) {
            // すぐ次へ蹴る・運ぶなら、その向きへ半身で止める
            const go = leaveAt(receiver, contactTime);
            const kicks = next && nextBy === receiver && next.start < go;
            const to = kicks ? ballPoint(next, 0.5) : go < contactTime + 1 ? where(receiver, go + 0.8) : null;
            if (to && (!kicks || next.start < contactTime + 2)) {
              const out = kicks ? yawTo(spot.x, spot.z, to.x, to.z) : yawTo(p.x, p.z, to.x, to.z);
              yaw += clamp(wrap(out - yaw), -70 * DEG, 70 * DEG);
            }
          }
          const lx = Math.cos(yaw) * (p.x - spot.x) - Math.sin(yaw) * (p.z - spot.z);
          const hands = r.keeper && rival;
          // 体がボールの右にあるときは、ボールは左側
          const name = hands ? "gk_scoop" : lx < -0.4 ? "trap_l" : "trap_r";
          const a = add(receiver, name, contactTime, { x: spot.x, y: BALL_R, z: spot.z }, yaw, 3, { seen, sure });
          if (a && hands) keepBall(a, next);
        }
      }
    }
    const landed: Vec2 = caught ?? end;
    pins.push({ start: caught?.at ?? arrive, end: next?.start ?? Infinity, x: stay.x, z: stay.z, fx: landed.x, fz: landed.z, roll: stayRoll });

    /* 次に持つ人 */
    owner = caught ? savedBy : sure && !away ? receiver : null;
    rest = missed ? null : stay;
    touched = caught?.at ?? Math.max(arrive, owner ? Math.min(contactTime, next?.start ?? Infinity) : arrive);
    since = Math.max(touched, arrive + stayRoll);

    // 競り合い：浮き球の落ちる所から 2m 以内の相手
    if (aerial && !savedBy) {
      const meSide = receiver ? actorById.get(receiver)?.side : shooterSide;
      for (const a of input.actors) {
        if (a.side === meSide || a.keeper || a.id === kicker || a.id === receiver) continue;
        const p = where(a.id, contactTime);
        if (len(p.x - end.x, p.z - end.z) > 2) continue;
        add(a.id, "jump", contactTime, null, inYaw, 2, { seen });
      }
    }
  });
  possess(Infinity, null);

  /* 壁：FK で、ボールとゴールの間に並んだ守備側 */
  if (sit.kind === "fk" && balls.length) {
    const b = balls[0];
    const from = ballPoint(b, 0);
    const kicker = actions.find((a) => a.taker)?.actorId;
    const atk = kicker ? actorById.get(kicker)?.side : "own";
    const gz = from.z >= 0 ? sit.halfL : -sit.halfL;
    const goalYaw = yawTo(from.x, from.z, 0, gz);
    const gap = sit.wallGap ?? 1.3;
    /** ゴールの真ん中へ向かう線から、どれだけ横か */
    const aside = (p: Vec2) => Math.abs(wrap(yawTo(from.x, from.z, p.x, p.z) - goalYaw));
    const cand = input.actors.filter((a) => {
      if (a.side === atk || a.keeper) return false;
      const p = where(a.id, 0);
      const d = len(p.x - from.x, p.z - from.z);
      return d > 4 && d < 12 && aside(p) < 35 * DEG;
    });
    for (const a of cand) {
      const p = where(a.id, 0);
      const mate = cand.some((o) => {
        if (o === a) return false;
        const q = where(o.id, 0);
        return len(p.x - q.x, p.z - q.z) <= gap;
      });
      // 1 人だけでも、ゴールへの線の上に立っていれば壁
      if (mate || aside(p) < 15 * DEG) wallIds.add(a.id);
    }
    /** ボールが、その人のいちばん近くを通るところ（時間の割合と、横の離れ） */
    const passing = (p: Vec2): { u: number; gap: number } => {
      let u = 1;
      let gap = Infinity;
      for (let k = 1; k <= 60; k++) {
        const q = ballPoint(b, k / 60);
        const d = len(q.x - p.x, q.z - p.z);
        if (d < gap) {
          gap = d;
          u = k / 60;
        }
      }
      return { u, gap };
    };
    const wall = [...wallIds].map((id) => ({ id, p: where(id, b.start), ...passing(where(id, b.start)) }));
    const hits = wall.filter((w) => w.gap < 0.7);
    if (b.kind === "shot" || b.toGoal || b.trajectory !== "ground" || hits.length) {
      // 低いボールは跳んだ足の下を、ライナーと浮き球は頭の上を通す
      if (b.trajectory !== "ground" && hits.length) {
        const w = hits.reduce((x, y) => (x.gap < y.gap ? x : y));
        const arc = 4 * w.u * (1 - w.u);
        const more = (OVER_WALL_M - ballPoint(b, w.u).y) / Math.max(0.3, arc);
        if (more > 0) lifts.push({ type: "arc", start: b.start, dur: b.dur, height: more });
      }
      for (const w of wall) add(w.id, "wall_jump", b.start + b.dur * w.u, null, yawTo(w.p.x, w.p.z, from.x, from.z), 3);
    }
  }

  /* ---------- 2. 1 人の中の重なりと、時間の範囲 ---------- */
  const mineOf = new Map<string, PlanAction[]>();
  /** 動作のあと、盤面の位置へ戻り始める時刻と、かける時間。その人が盤面で動き出すまでは、その場に残る */
  const backOf = new Map<PlanAction, { from: number; dur: number }>();
  let lead = 0;
  /** 置き直したキッカーが、ボールまで来るのに要る時間 */
  let runUp = 0;
  /** ボールの後ろに立たせず、盤面の場所から来る人 */
  const comes = (a: PlanAction) => a.taker && a.clip !== "throw_in" && !!actorById.get(a.actorId)!.placed;
  let end = total;
  for (const actor of input.actors) {
    const mine = actions.filter((a) => a.actorId === actor.id).sort((a, b) => a.contact - b.contact);
    // 近すぎる動作は、大事な方だけ残す
    for (let i = 1; i < mine.length; i++) {
      const p = mine[i - 1];
      const n = mine[i];
      if (p.upper || n.upper || n.contact - p.contact > 0.35) continue;
      mine.splice(n.priority > p.priority ? i - 1 : i, 1);
      i--;
    }
    mineOf.set(actor.id, mine);
    const body = mine.filter((a) => !a.upper);
    for (const a of mine) end = Math.max(end, a.end);
    body.forEach((a, k) => {
      lead = Math.max(lead, -a.zero);
      const go = leaveAt(actor.id, a.contact);
      const p = where(actor.id, a.contact);
      if (comes(a)) runUp = Math.min(MAX_RUN_UP_S, 0.5 + len(a.ax - p.x, a.az - p.z) / 3.4);
      // 投げ終わる・着地する・起き上がるまでは、その場にいる
      const free =
        a.clip === "throw_in" ? a.end - 0.15 : a.contact + (a.hold ? 0.5 : /^(header|jump|wall_jump)$/.test(a.clip) ? 0.35 : 0);
      const from = go < Infinity ? Math.max(go, free) : Infinity;
      const room = go < Infinity ? stopAt(actor.id, go) - from + 0.5 : 0;
      const dur = clamp(len(a.ax - p.x, a.az - p.z) / BACK_MPS, RETURN_S, Math.max(RETURN_S, room));
      backOf.set(a, { from, dur });
      if (from < Infinity && k === body.length - 1) end = Math.max(end, from + dur + 0.2);
    });
    // 盤面の終わりまで走っている人が、止まって立つまで
    const last = where(actor.id, total);
    const before = where(actor.id, total - 0.1);
    if (len(last.x - before.x, last.z - before.z) > 0.004) end = Math.max(end, total + 0.5);
  }
  const leadIn = Math.max(Math.min(MAX_LEAD_IN_S, lead), runUp);
  for (const p of pins) if (p.roll) end = Math.max(end, p.start + p.roll);
  const frames = Math.ceil((end + leadIn) * FPS) + 2;
  const timeOf = (i: number) => i * DT - leadIn;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);

  /* ---------- 3. 全員の位置を格子に書く ---------- */
  const root = [0, 0, 0];
  const places = new Map<string, { dataX: Float32Array; dataZ: Float32Array; x: Float32Array; z: Float32Array }>();
  for (const actor of input.actors) {
    const id = actor.id;
    const mine = mineOf.get(id)!;
    const dataX = new Float32Array(frames);
    const dataZ = new Float32Array(frames);
    const fn = posOf.get(id)!;
    for (let i = 0; i < frames; i++) {
      fn(clamp(timeOf(i), 0, total), tmp);
      dataX[i] = tmp.x;
      dataZ[i] = tmp.z;
    }
    const x = dataX.slice();
    const z = dataZ.slice();
    places.set(id, { dataX, dataZ, x, z });

    /* 動作のあいだは、ボールに体が合う所へ寄せる */
    let prevContact = -Infinity;
    for (let k = 0; k < mine.length; k++) {
      const a = mine[k];
      const next = mine.slice(k + 1).find((n) => !n.upper);
      let blend = BLEND_OUT_S;
      a.outStart = a.end - blend;
      const back = backOf.get(a);
      if (a.hold && back) {
        // 最後の姿のまま待つ。盤面でその人が動き出したら起き上がる
        blend = HOLD_OUT_S;
        a.outStart = back.from;
      } else if (back && back.from < a.outStart) a.outStart = Math.max(a.contact + 0.22, back.from);
      if (next && next.zero < a.outStart + blend) a.outStart = Math.max(a.contact + 0.08, Math.min(a.outStart, next.zero));
      a.outEnd = a.outStart + blend;
      if (a.upper || !back) continue;
      const c = clips.get(a.clip)!;
      // 前の動作でボールに触れる前には、次の動作を始めない
      const startT = Math.max(a.zero, -leadIn, prevContact + 0.12);
      a.inStart = Math.max(a.zero, prevContact + 0.08);
      // それまで動いていなければ、最初から開始の場所で待つ
      let still = prevContact === -Infinity;
      const iz = clamp(Math.ceil((a.zero + leadIn) * FPS), 0, frames - 1);
      for (let i = 1; still && i <= iz; i++) if (len(dataX[i] - dataX[0], dataZ[i] - dataZ[0]) > 0.15) still = false;
      // 触れる瞬間のずれが大きすぎるときは、ずれを縮める（足は届かなくなる）
      const ic = frameOf(a.contact);
      const off = len(a.ax - x[ic], a.az - z[ic]);
      const limit = a.taker ? MAX_TAKER_OFFSET_M : a.sure ? Infinity : MAX_OFFSET_M;
      const keep = off > limit && a.priority !== 5 ? limit / off : 1;
      const ax = x[ic] + (a.ax - x[ic]) * keep;
      const az = z[ic] + (a.az - z[ic]) * keep;
      const settled = still && !!a.ball && !comes(a) && (a.taker || a.priority === 5 || off <= NEAR_M);
      const cs = Math.cos(a.yaw);
      const sn = Math.sin(a.yaw);
      // 動きの立ち位置に寄り切る時刻。動きの始まりまでに寄れない（まだ走り込んでいる・受けた直後など）ときは、
      // 触れる直前まで遅らせて、助走の後ろの方から入る
      const open = Math.max(-leadIn, prevContact, a.seen);
      const kicking = a.clip.slice(0, -2) in LAST_STEP_S;
      const target = (t: number): [number, number] => {
        rootAt(c, t - a.zero, root);
        return [ax + cs * root[0] + sn * root[1], az - sn * root[0] + cs * root[1]];
      };
      /** 盤面の位置からのずれと、その変わる速さ（m・m/s） */
      const offsetAt = (t: number, side: 1 | -1): [number, number, number, number] => {
        const i = frameOf(t);
        const j = clamp(i + side * 3, 0, frames - 1);
        const [px, pz] = target(timeOf(i));
        const [qx, qz] = target(timeOf(j));
        const dt = (j - i) * DT || 1;
        return [px - x[i], pz - z[i], (qx - x[j] - (px - x[i])) / dt, (qz - z[j] - (pz - z[i])) / dt];
      };
      /** その時刻の、いまの位置と速さ */
      const placeAt = (t: number): [number, number, number, number] => {
        const i = frameOf(t);
        const j = i > 3 ? i - 3 : Math.min(frames - 1, i + 3);
        const dt = (i - j) * DT;
        return [x[i], z[i], (x[i] - x[j]) / dt, (z[i] - z[j]) / dt];
      };
      let full = startT;
      let inS = DT;
      /** 走りに足して寄るか（false）、いまの所から動作の始まる所へまっすぐ向かうか（true） */
      let direct = false;
      /** full までに inS かけて寄るときの、u（0〜1）での位置 */
      const comeIn = (u: number, i: number, o: number[], p: number[] | null): [number, number] =>
        p
          ? [hermite(u, inS, p[0], p[2], o[4], o[6]), hermite(u, inS, p[1], p[3], o[5], o[7])]
          : [x[i] + hermite(u, inS, 0, 0, o[0], o[2]), z[i] + hermite(u, inS, 0, 0, o[1], o[3])];
      /** 動作へ入る所：盤面からのずれとその速さ、続けて、場所そのものとその速さ */
      const entry = (t: number): number[] => {
        // 蹴る動きの始まりから入るときは、先の方で速さを測る（走りながら始まる）
        const side = kicking && t - 3 * DT < a.zero ? 1 : -1;
        const o = offsetAt(t, side);
        const i = frameOf(t);
        const j = clamp(i + side * 3, 0, frames - 1);
        const [px, pz] = target(timeOf(i));
        const [qx, qz] = target(timeOf(j));
        const dt = (i - j) * DT || 1;
        return [...o, px, pz, (px - qx) / dt, (pz - qz) / dt];
      };
      if (!settled) {
        /** 寄る間の、いちばん速いところ。走ってきてそのまま蹴る人が、途中で遅くなる・戻るなら、そのぶんを足す */
        const effort = (at: number, o: number[], p: number[] | null): number => {
          const n = 12;
          const i0 = frameOf(at - inS);
          const v0 = placeAt(at - inS);
          const into = len(o[6], o[7]);
          const least = a.onRun ? Math.min(len(v0[2], v0[3]), into) * 0.8 : 0;
          let top = 0;
          let low = Infinity;
          let lx = x[i0];
          let lz = z[i0];
          for (let k = 0; k <= n; k++) {
            const [px, pz] = comeIn(k / n, frameOf(at - inS + (inS * k) / n), o, p);
            if (k) {
              top = Math.max(top, (len(px - lx, pz - lz) * n) / inS);
              if (into > 0.5) low = Math.min(low, ((((px - lx) * o[6] + (pz - lz) * o[7]) / into) * n) / inS);
            }
            lx = px;
            lz = pz;
          }
          return top + Math.max(0, top - 6) * 2 + (least > 1 ? Math.max(0, least - low) * 3 : 0);
        };
        // 早く入るほど助走が見える。無理な速さになる・蹴る人が助走のために遠回りするなら、遅く入る
        let best = Infinity;
        let pick = { full, inS, direct };
        const last = Math.max(startT, a.contact - (JOIN_S[a.clip] ?? JOIN_DEFAULT_S));
        const step = kicking ? a.contact - JOIN_KICK_S : Infinity;
        for (let at = startT; ; at = Math.min(last, at + 0.06)) {
          const o = entry(at);
          const early = (at - startT) * 2.5 + (kicking ? Math.max(0, at - step) * 8 + Math.max(0, len(o[0], o[1]) - 1.5) * 1.5 : 0);
          for (const want of [0.5, 0.8, 1.2, 1.7, 2.4, 3]) {
            inS = Math.max(0.1, Math.min(want, at - open));
            for (const p of [null, placeAt(at - inS)]) {
              const score = effort(at, o, p) + early + inS * 0.4 + (p ? 0.8 : 0);
              if (score < best - 1e-6) {
                best = score;
                pick = { full: at, inS, direct: !!p };
              }
            }
            if (inS < want) break;
          }
          if (at >= last - 1e-6) break;
        }
        ({ full, inS, direct } = pick);
        if (full > startT + 1e-6) a.inStart = Math.max(a.inStart, full - BLEND_IN_S);
      }
      a.approach = settled ? -Infinity : full - inS;
      if (settled && a.clip === "throw_in") {
        // 始まる前から、ボールを両手で持って待つ
        a.inStart = -Infinity;
        const h = throwHold.get(a);
        if (h) h.from = -Infinity;
      }
      prevContact = a.contact;
      // 寄るときも離れるときも、ずれの方をなめらかに足し引きする（走っている間は、走る速さに乗る）
      const on = entry(full);
      const from = direct ? placeAt(a.approach) : null;
      const off0 = back.from < Infinity ? offsetAt(back.from, 1) : on;
      for (let i = 0; i < frames; i++) {
        const t = timeOf(i);
        if (t < a.approach || t > back.from + back.dur) continue;
        if (t < full && !settled) {
          [x[i], z[i]] = comeIn((t - a.approach) / inS, i, on, from);
        } else if (t > back.from) {
          const u = (t - back.from) / back.dur;
          x[i] += hermite(u, back.dur, off0[0], off0[2], 0, 0);
          z[i] += hermite(u, back.dur, off0[1], off0[3], 0, 0);
        } else {
          [x[i], z[i]] = target(t);
        }
      }
    }
  }

  /* ---------- 4. 運ぶボールの道すじと、時刻ごとのボールの位置 ---------- */
  const carries: BallCarry[] = runs.map((r) => {
    const { x, z } = places.get(r.id)!;
    const start = Math.max(-leadIn, r.start);
    const n = Math.max(2, Math.ceil((Math.min(r.end, timeOf(frames - 1)) - start) * FPS) + 1);
    const cx = new Float32Array(n);
    const cz = new Float32Array(n);
    const p0 = where(r.id, r.go);
    // 運び出す向き（まだ止まっている間は、これから進む向き）
    let yaw = headingAt(r.id, r.go + 0.3, r.from ? yawTo(p0.x, p0.z, r.from.x, r.from.z) : actorById.get(r.id)!.yaw);
    let way = 0;
    for (let k = 0; k < n; k++) {
      const f = clamp((start + k * DT + leadIn) * FPS, 0, frames - 1);
      const i = Math.floor(f);
      const j = Math.min(frames - 1, i + 1);
      const a = Math.max(0, i - 5);
      const b = Math.min(frames - 1, i + 5);
      const v = len(x[b] - x[a], z[b] - z[a]) / ((b - a) * DT);
      if (v > 0.5) yaw += clamp(wrap(Math.atan2(x[b] - x[a], z[b] - z[a]) - yaw), -420 * DEG * DT, 420 * DEG * DT);
      if (k > 0) way += v * DT;
      // 触るたびに少し前へ出て、追いつく。右足の側へ 8cm
      const u = (way / TOUCH_M) % 1;
      const d = DRIBBLE_NEAR_M + (DRIBBLE_FAR_M - DRIBBLE_NEAR_M) * smooth((v - 0.3) / 3.5) * (0.6 + 1.6 * u * (1 - u));
      cx[k] = x[i] + (x[j] - x[i]) * (f - i) + Math.sin(yaw) * d - Math.cos(yaw) * 0.08;
      cz[k] = z[i] + (z[j] - z[i]) * (f - i) + Math.cos(yaw) * d + Math.sin(yaw) * 0.08;
    }
    const last = n - 1;
    if (r.from) {
      // 置いてある所から、足元へ追いつかせる
      const g = clamp(Math.round((r.go - start) * FPS), 0, last);
      const h = Math.min(last, g + 4);
      const s = Math.max(DT, Math.min(CARRY_IN_S, (last - g) * DT));
      const dt = (h - g) * DT || 1;
      const ox = r.from.x - cx[g];
      const oz = r.from.z - cz[g];
      const wx = (cx[g] - cx[h]) / dt;
      const wz = (cz[g] - cz[h]) / dt;
      for (let k = 0; k <= last; k++) {
        const u = ((k - g) * DT) / s;
        if (u >= 1) break;
        cx[k] = u <= 0 ? r.from.x : cx[k] + hermite(u, s, ox, wx, 0, 0);
        cz[k] = u <= 0 ? r.from.z : cz[k] + hermite(u, s, oz, wz, 0, 0);
      }
    }
    if (r.to) {
      // 次に蹴る所へ先に出して、置いておく（蹴る人は回り込む）。走ってきてそのまま蹴るときは、止めずに前へ転がして追いつく
      const kick = actions.find((a) => a.actorId === r.id && a.contact === r.end);
      const by = kick?.onRun ? r.end - 0.05 : Math.min(r.end - 0.3, (kick?.inStart ?? Infinity) + 0.1);
      const push = kick?.onRun ? PUSH_S : 0.7;
      for (let k = 0; k <= last; k++) {
        const w = smooth((start + k * DT - by + push) / push);
        cx[k] += (r.to.x - cx[k]) * w;
        cz[k] += (r.to.z - cz[k]) * w;
      }
    }
    return { start, end: r.end, x: cx, z: cz };
  });

  const course: BallCourse = { rest: { x: first.x, z: first.z }, flights, pins, carries, lifts };
  const bx = new Float32Array(frames);
  const by = new Float32Array(frames);
  const bz = new Float32Array(frames);
  const bv = { x: 0, y: BALL_R, z: 0 };
  for (let i = 0; i < frames; i++) {
    const t = timeOf(i);
    ballPosition(course, t, bv);
    bx[i] = bv.x;
    // 手で持っているボールは、胸の高さで見る
    by[i] = holds.some((h) => t >= h.from && t < h.to) ? 1.3 : bv.y;
    bz[i] = bv.z;
  }

  /* ---------- 5. 1 人ずつ、向き・足の運び・顔の向きを格子に書く ---------- */
  const cycle = GAITS.map((n, i) => clips.get(n)?.meta.cycleM ?? GAIT_CYCLE_FALLBACK[i]);
  const tracks = new Map<string, Track>();
  for (const actor of input.actors) {
    const id = actor.id;
    const mine = mineOf.get(id)!;
    const { dataX, dataZ, x, z } = places.get(id)!;

    /* 動作の強さ（格子ごと） */
    const act = new Float32Array(frames);
    for (const a of mine) {
      if (a.upper) continue;
      for (let i = 0; i < frames; i++) {
        const w = actionWeight(a, timeOf(i));
        act[i] = 1 - (1 - act[i]) * (1 - w);
      }
    }

    /* 速さと進む向き */
    const vx = new Float32Array(frames);
    const vz = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const a = Math.max(0, i - 3);
      const b = Math.min(frames - 1, i + 3);
      let sx = 0;
      let sz = 0;
      let n = 0;
      for (let j = a; j < b; j++) {
        const dx = x[j + 1] - x[j];
        const dz = z[j + 1] - z[j];
        if (len(dx, dz) > TELEPORT_M) continue;
        sx += dx;
        sz += dz;
        n++;
      }
      if (n) {
        vx[i] = (sx / n) * FPS;
        vz[i] = (sz / n) * FPS;
      }
    }

    /* 動いている区間ごとに、ボールを見たまま横・後ろへ動くかを決める */
    const relative = new Float32Array(frames);
    /** 区間ごとの、いちばん速いところの歩幅の段 */
    const top = new Uint8Array(frames);
    for (let i = 0; i < frames; ) {
      if (len(vx[i], vz[i]) < 0.2) {
        i++;
        continue;
      }
      let j = i;
      let dist = 0;
      let peak = 0;
      while (j < frames && len(vx[j], vz[j]) >= 0.2) {
        const s = len(vx[j], vz[j]);
        dist += s * DT;
        peak = Math.max(peak, s);
        j++;
      }
      top.fill(peak > 6.6 ? 3 : peak > 4.1 ? 2 : peak > 2.2 ? 1 : 0, i, j);
      const m = (i + j) >> 1;
      const moveYaw = Math.atan2(x[j - 1] - x[i], z[j - 1] - z[i]);
      const rel = wrap(moveYaw - Math.atan2(bx[m] - x[m], bz[m] - z[m]));
      if (dist < (actor.keeper ? 6 : 3) && peak < 3.8 && Math.abs(rel) > 55 * DEG) {
        const g = Math.abs(rel) > 125 * DEG ? 4 : rel > 0 ? 5 : 6;
        for (let k = i; k < j; k++) relative[k] = g;
      }
      i = j;
    }

    const seed = hash(id, actor.number ?? 0);
    const isWall = wallIds.has(id);
    const jitter = actor.keeper || isWall ? 0 : (hash(id, 7) - 0.5) * 44 * DEG;
    const yaw = new Float32Array(frames);
    const moveW = new Float32Array(frames);
    const phase = new Float32Array(frames);
    const gait = new Float32Array(frames * NG);
    const lookYaw = new Float32Array(frames);
    const lookPitch = new Float32Array(frames);

    const ballYawAt = (i: number, fallback: number) =>
      len(bx[i] - x[i], bz[i] - z[i]) > 0.6 ? Math.atan2(bx[i] - x[i], bz[i] - z[i]) : fallback;
    let body = ballYawAt(0, actor.yaw) + jitter;
    let turning = false;
    let level = 0;
    let ph = hash(id, 3);
    let ly = 0;
    let lp = 0;
    const gw = new Array<number>(NG).fill(0);
    gw[0] = 1;
    for (let i = 0; i < frames; i++) {
      const s = len(vx[i], vz[i]);
      const mw = smooth((s - 0.1) / 0.6);
      moveW[i] = mw;

      // 歩幅の段。行ったり来たりしないように、上がると下がるで境目を変える
      if (level < 1 && s > 2.2) level = 1;
      if (level < 2 && s > 4.1) level = 2;
      if (level < 3 && s > 6.8) level = 3;
      if (level > 2 && s < 6.2) level = 2;
      if (level > 1 && s < 3.6) level = 1;
      if (level > 0 && s < 1.8) level = 0;
      // 出だしと止まり際で歩幅を何度も替えると足が滑るので、区間の最高の段から 1 つ下までにする
      const g = relative[i] ? relative[i] : mw > 0.02 ? Math.max(level, top[i] - 1) : level;
      for (let k = 0; k < NG; k++) {
        const goal = k === g ? 1 : 0;
        // 止まっているあいだは、次の動き出しに備えてすぐ切り替える
        const step = i === 0 || mw < 0.02 ? 1 : DT / 0.16;
        gw[k] += clamp(goal - gw[k], -step, step);
      }
      let sum = 0;
      for (let k = 0; k < NG; k++) sum += gw[k];
      let cyc = 0;
      for (let k = 0; k < NG; k++) {
        gait[i * NG + k] = gw[k] / sum;
        cyc += (gw[k] / sum) * cycle[k];
      }
      // 足の運びは、進んだ距離で決める（遅いときは歩幅が縮むぶん、回転を上げる）
      if (i > 0 && mw > 0) ph += (s * DT) / (cyc * Math.max(mw, 0.4));
      phase[i] = ph;

      // 向き
      const stand = ballYawAt(i, body) + jitter;
      // 走り出す前に、少し先の進む向きへ体を向けておく（速くなってから回ると足が滑る）
      const j = Math.min(frames - 1, i + 12);
      const ahead = len(vx[j], vz[j]);
      if (mw > 0.05 || ahead > 0.4) {
        const k = ahead > s ? j : i;
        const want = Math.atan2(vx[k], vz[k]) - GAIT_ANGLE[relative[k] ? relative[k] : g];
        const rate = (s < 1.5 ? 800 : 500) * DEG * DT;
        body += i === 0 ? wrap(want - body) : clamp(wrap(want - body), -rate, rate);
        turning = false;
      } else {
        const d = wrap(stand - body);
        const tight = actor.keeper || isWall;
        if (Math.abs(d) > (tight ? 12 : 40) * DEG) turning = true;
        if (turning) {
          body += clamp(d, -100 * DEG * DT, 100 * DEG * DT);
          if (Math.abs(d) < 6 * DEG) turning = false;
        }
      }

      // 動作のあいだは、動きの向きにそろえる（始まる少し前から合わせ始める）
      const t = timeOf(i);
      let out = body;
      let hit = -Infinity;
      for (const a of mine) {
        if (a.upper) continue;
        const startT = Math.max(a.inStart, -leadIn);
        // 前の動作で触れるまでは回り始めない。走り込むときは、走る向きのまま入って、触れる直前までに回る
        const turn = Math.max(a.inStart > a.zero + 0.01 ? startT : startT - 0.3, hit);
        const turned = Math.max(Math.min(turn + 0.3, a.contact - 0.1), turn + 0.1);
        hit = a.contact;
        let w = a.approach === -Infinity && t < startT ? 1 : smooth((t - turn) / (turned - turn));
        if (t > a.outStart) w *= 1 - smooth((t - a.outStart) / Math.max(0.2, a.outEnd - a.outStart));
        if (w <= 0) continue;
        rootAt(clips.get(a.clip)!, t - a.zero, root);
        out = lerpAngle(out, a.yaw + root[2], w);
        if (w > 0.99) body = out;
      }
      yaw[i] = i ? yaw[i - 1] + clamp(wrap(out - yaw[i - 1]), -30 * DEG, 30 * DEG) : out;

      // 顔はボールへ
      const dist = len(bx[i] - x[i], bz[i] - z[i]);
      let rel = dist > 0.3 ? wrap(Math.atan2(bx[i] - x[i], bz[i] - z[i]) - yaw[i]) : 0;
      // 真後ろでは、首が左右に振れないように今の側を保つ
      if (Math.abs(rel) > 150 * DEG && ly * rel < 0) rel = -rel;
      const wantY = clamp(rel, -75 * DEG, 75 * DEG);
      const wantP = clamp(Math.atan2(by[i] - 1.66, Math.max(dist, 1)), -28 * DEG, 30 * DEG);
      ly = i ? ly + clamp(wantY - ly, -260 * DEG * DT, 260 * DEG * DT) : wantY;
      lp = i ? lp + clamp(wantP - lp, -120 * DEG * DT, 120 * DEG * DT) : wantP;
      lookYaw[i] = ly;
      lookPitch[i] = lp;
    }

    /* 走ってきて蹴るときは、最後の 1 歩の足がそろうように、走り出しの足を選び直す（途中では変えないので、足は滑らない） */
    for (const a of mine) {
      const step = a.priority === 4 ? LAST_STEP_S[a.clip.slice(0, -2)] : undefined;
      if (step === undefined || a.upper) continue;
      let j = frameOf(a.inStart);
      if (moveW[j] < 0.3) continue;
      while (j > 0 && moveW[j] > 0.02 && act[j] < 0.98) j--;
      const shift = wrap(((a.clip.endsWith("_r") ? 0.5 : 0) - phase[frameOf(a.contact - step)]) * Math.PI * 2) / (Math.PI * 2);
      for (let k = j; k < frames; k++) phase[k] += shift;
    }

    /* 立っているときの構え */
    let calm = actor.keeper ? "gk_set" : "idle_stand";
    if (!actor.keeper) {
      const p = where(id, 0);
      const nearBall = len(p.x - bx[0], p.z - bz[0]) < 24;
      const r = hash(id, (actor.number ?? 0) + 11);
      calm = nearBall ? (r < 0.62 ? "idle_ready" : r < 0.85 ? "idle_stand" : "idle_hips") : r < 0.5 ? "idle_stand" : r < 0.82 ? "idle_hips" : "idle_ready";
    }
    let idles: IdleSpan[] = [[-Infinity, calm]];
    const taken = takers.get(id);
    if (isWall) {
      const first = balls[0];
      idles = [[-Infinity, "wall"], [first.start + first.dur, calm]];
    } else if (taken !== undefined) {
      idles = [[-Infinity, actor.keeper ? "gk_set" : "taker_wait"], [taken + 0.5, calm]];
    }
    idles = idles.map(([t, n]) => [t, pickClip(clips, n) ?? "idle_ready"]);

    tracks.set(id, {
      id,
      dataX,
      dataZ,
      x,
      z,
      yaw,
      moveW,
      phase,
      gait,
      lookYaw,
      lookPitch,
      actions: mine,
      idles,
      idleRate: 0.85 + seed * 0.3,
      idleOffset: hash(id, 5) * 9,
      sway: [(hash(id, 21) - 0.5) * 12 * DEG, (hash(id, 22) - 0.5) * 7 * DEG, (hash(id, 23) - 0.5) * 16 * DEG],
    });
  }

  return {
    leadIn,
    total,
    end,
    clips,
    tracks,
    actions: [...tracks.values()].flatMap((t) => t.actions),
    holds,
    ball: course,
    frames,
  };
}

function actionWeight(a: PlanAction, t: number): number {
  let w = smooth((t - a.inStart) / BLEND_IN_S);
  if (a.upper) w *= 1 - smooth((t - (a.end - BLEND_OUT_S)) / BLEND_OUT_S);
  else if (t > a.outStart) w *= 1 - smooth((t - a.outStart) / Math.max(0.05, a.outEnd - a.outStart));
  return w;
}

function push(out: PlanSample, clip: string, time: number, weight: number, upper = false, idle = false): void {
  if (weight <= 0.001 || out.count >= out.layers.length) return;
  const l = out.layers[out.count++];
  l.clip = clip;
  l.time = time;
  l.weight = weight;
  l.upper = upper;
  l.idle = idle;
}

/** 時刻 t の 1 人ぶん。out を書き換えて返す。知らない id は null */
export function sample(plan: MotionPlan, actorId: string, t: number, out: PlanSample): PlanSample | null {
  const tr = plan.tracks.get(actorId);
  if (!tr) return null;
  const f = clamp((t + plan.leadIn) * FPS, 0, plan.frames - 1);
  const a = Math.floor(f);
  const b = Math.min(plan.frames - 1, a + 1);
  const k = f - a;
  const mix = (arr: Float32Array) => arr[a] + (arr[b] - arr[a]) * k;
  const time = f * DT - plan.leadIn;

  out.x = mix(tr.x);
  out.z = mix(tr.z);
  out.yaw = lerpAngle(tr.yaw[a], tr.yaw[b], k);
  out.count = 0;
  out.lift = 0;

  let act = 0;
  let sum = 0;
  for (const c of tr.actions) {
    if (c.upper) continue;
    const w = actionWeight(c, time);
    act = 1 - (1 - act) * (1 - w);
    sum += w;
  }
  out.action = act;
  const rest = 1 - act;

  const mw = mix(tr.moveW);
  if (rest > 0.001 && mw > 0.001) {
    const ph = mix(tr.phase);
    for (let g = 0; g < NG; g++) {
      const w = tr.gait[a * NG + g] + (tr.gait[b * NG + g] - tr.gait[a * NG + g]) * k;
      if (w <= 0.001) continue;
      const name = plan.clips.has(GAITS[g]) ? GAITS[g] : "walk";
      const clip = plan.clips.get(name);
      if (clip) push(out, name, ph * clip.dur, rest * mw * w);
    }
  }
  const still = rest * (1 - mw);
  if (still > 0.001) {
    const clock = time * tr.idleRate + tr.idleOffset;
    for (let i = 0; i < tr.idles.length; i++) {
      const [from, name] = tr.idles[i];
      const next = tr.idles[i + 1]?.[0] ?? Infinity;
      const w = (from === -Infinity ? 1 : smooth((time - from) / 0.4)) * (next === Infinity ? 1 : 1 - smooth((time - next) / 0.4));
      push(out, name, clock, still * w, false, true);
    }
  }
  if (sum > 0) {
    for (const c of tr.actions) {
      if (c.upper) continue;
      const w = actionWeight(c, time);
      if (w <= 0.001) continue;
      const clip = plan.clips.get(c.clip)!;
      const u = clamp(time - c.zero, 0, clip.dur);
      push(out, c.clip, u, act * (w / sum));
      if (clip.pel) {
        const n = clip.pel.length / 3;
        const y = clip.pel[Math.round((u / clip.dur) * (n - 1)) * 3 + 1];
        out.lift += Math.max(0, y - 1.0) * act * (w / sum);
      }
    }
  }
  // 上半身の重ね（呼ぶ）は、蹴るなどの動作が無いときだけ
  for (const c of tr.actions) {
    if (!c.upper) continue;
    const clip = plan.clips.get(c.clip)!;
    push(out, c.clip, clamp(time - c.zero, 0, clip.dur), actionWeight(c, time) * rest, true);
  }

  out.sway.twist = tr.sway[0] * still;
  out.sway.lean = tr.sway[1] * still;
  out.sway.head = tr.sway[2] * still;
  out.look.yaw = mix(tr.lookYaw);
  out.look.pitch = mix(tr.lookPitch);
  out.look.weight = 1 - act * 0.9;
  return out;
}

/** 盤面どおりの位置（ずらす前）。指で動かしている選手に使う */
export function dataPosition(plan: MotionPlan, actorId: string, t: number, out: Vec2): boolean {
  const tr = plan.tracks.get(actorId);
  if (!tr) return false;
  const i = Math.round(clamp((t + plan.leadIn) * FPS, 0, plan.frames - 1));
  out.x = tr.dataX[i];
  out.z = tr.dataZ[i];
  return true;
}

/** 着いた所から、dur 秒のあいだに 1〜3 回、だんだん低く弾む高さ */
function bounceHeight(dur: number, d: number): number {
  const n = dur < 0.8 ? 1 : dur < 1.4 ? 2 : 3;
  let air = dur / (n === 1 ? 1 : n === 2 ? 1.55 : 1.8525);
  let u = d;
  for (let k = 0; k < n; k++) {
    if (u < air) return 4.9 * u * (air - u);
    u -= air;
    air *= 0.55;
  }
  return 0;
}

/** 落ちて、小さく 2 回弾む高さ */
function dropHeight(height: number, d: number): number {
  const fall = Math.sqrt(height / 4.9);
  if (d < fall) return height - 4.9 * d * d;
  let u = d - fall;
  let air = fall * 0.9;
  for (let n = 0; n < 2; n++) {
    if (u < air) return 4.9 * u * (air - u);
    u -= air;
    air *= 0.45;
  }
  return 0;
}

/**
 * 時刻 t のボールの中心（out を書き換える）。いまある所から蹴る・受けたボールはその場に残る・
 * 運ぶ人の足元に付く・スローは手の高さから出る・浮き球は頭や手の高さへ届く。
 * 手で持っている間（ballHolder）は、描く側が両手の位置へ寄せる。
 */
export function ballPosition(ball: BallCourse, t: number, out: Vec3): void {
  out.x = ball.rest.x;
  out.y = BALL_R;
  out.z = ball.rest.z;
  for (const f of ball.flights) {
    if (t < f.start || t >= f.end) continue;
    f.at(((t - f.start) / (f.end - f.start)) * f.reach, out);
  }
  for (const p of ball.pins) {
    if (t < p.start || t >= p.end) continue;
    const k = p.roll > 0 ? 1 - (1 - clamp((t - p.start) / p.roll, 0, 1)) ** 2 : 1;
    out.x = p.fx + (p.x - p.fx) * k;
    out.z = p.fz + (p.z - p.fz) * k;
    out.y = BALL_R;
  }
  for (const c of ball.carries) {
    if (t < c.start || t >= c.end) continue;
    const f = clamp((t - c.start) * FPS, 0, c.x.length - 1);
    const a = Math.floor(f);
    const b = Math.min(c.x.length - 1, a + 1);
    out.x = c.x[a] + (c.x[b] - c.x[a]) * (f - a);
    out.z = c.z[a] + (c.z[b] - c.z[a]) * (f - a);
    out.y = BALL_R;
  }
  for (const l of ball.lifts) {
    const d = t - l.start;
    if (d < 0 || d >= l.dur) continue;
    if (l.type === "rise") out.y += l.height * (d / l.dur) ** 2;
    else if (l.type === "fall") out.y += l.height * (1 - d / l.dur);
    else if (l.type === "bounce") out.y += bounceHeight(l.dur, d);
    else if (l.type === "arc") out.y += (l.height * 4 * d * (l.dur - d)) / (l.dur * l.dur);
    // 次に蹴るまでに、弾み終わる
    else out.y += dropHeight(l.height, d) * Math.min(1, (l.dur - d) / 0.25);
  }
}

/** 手でボールを持っている選手（いなければ null） */
export function ballHolder(plan: MotionPlan, t: number): string | null {
  for (const h of plan.holds) if (t >= h.from && t < h.to) return h.actorId;
  return null;
}
