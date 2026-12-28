/**
 * 運ぶボール（正本は specs/sp3d-models.md §18-4）。three.js にも盤面の形にも依存しない。
 *
 * ボールは足に付いて動かない。走る人の足の運びから「足が前へ出て、ボールに届く瞬間」を拾い、その中から触る所を
 * 選ぶ。触ったボールは人より速く出て、まっすぐ転がりながら遅くなり、次に触る所で追いつかれる。
 */
import { ACT, MOVE, type Footwork } from "./footwork";

const FPS = 60;
const DT = 1 / FPS;
/** 着地（周の初め）の少し前。前へ出した足が下りてくるところで、つま先が低く、まだ前へ進んでいる */
const TOUCH_AT = 0.88;
/** その瞬間の、体の中心からボールの中心まで（m）。[速さ, 距離] */
const REACH: [number, number][] = [
  [0, 0.46],
  [1.4, 0.52],
  [2.9, 0.68],
  [5.2, 0.79],
  [8, 0.89],
];
/** ボールは、触る足の側へこれだけ寄る（m） */
const SIDE_M = 0.075;
/** この角度（ラジアン）から折り返しとみなし、2 つ目の角度で、体の近く・曲がる側の [前へ, 横へ]（m）で触る。真後ろへ返すほど CUT_BACK に近づく */
const CUT_FROM: [number, number] = [0.9, 1.75];
const CUT_AT: [number, number] = [0.36, 0.11];
const CUT_BACK: [number, number] = [0.23, 0.27];
/** 曲がる側と逆の足（内側で巻く）なら、体の正面から、これだけ曲がる側（m。負 = 逆の側）。ボールが、支える足の外を通って戻る */
const CUT_HOOK_M = -0.06;
/** 折り返して蹴るとき（出る向きが、ラジアンでこれより後ろ）は、これだけ前に（秒）、これより遅くなってから（m/秒）触る */
const HOOK_FROM = 1.9;
const HOOK_S = 1;
const HOOK_MPS = 2.4;
/** 体の向きからこれだけ開いて出す（ラジアン）ときは、足の横で触る。つま先で触るより、これだけ体に近い所になる（m） */
const SIDE_FROM: [number, number] = [0.4, 0.65];
const SIDE_NEAR_M = 0.17;
/** 後ろから来るボールを走りながら受けるときは、体の横を通るように、これだけ外で触る（m） */
const PAST_M = 0.26;
/** 走りながら受けるとき、ボールが着くはずの時刻から、触る瞬間がずれてよい時間（秒） */
const TAKE_S = 0.32;
/** 芝の上で遅くなる割合（m/s²）。蹴る前の、大きく前へ出すひと触りでは KNOCK_DRAG まで */
const DRAG = 3.2;
const KNOCK_DRAG = 7;
/** 止めた足で転がす球が、体の真ん中のこれより近くを通るか（m）、止めた足の向きから大きくそれるなら（角度の cos。80 度）、転がさない */
const UNDER_M = 0.26;
const ROLL_ON = 0.17;
/** 止まっている球へ、足を伸ばして届く量（m） */
const TOUCH_M = 0.15;
/** 前の動作（止める動きなど）が終わってから、足が前へ出てくるまでに要る時間（秒） */
const SWING_S = 0.1;
/** 触った足が着く前に次の動作（蹴る構えなど）に入る所は、足がボールに届きにくいので、選びにくくする重み */
const CUT_SHORT = 6;
/** 途中で前へ出てくる足は、ボールの手前にこれだけ残す（m）。横へこれだけ離れていれば、かまわない */
const CLEAR_M = 0.12;
const ASIDE_M: [number, number] = [0.16, 0.24];

/** 相手がこの近さ（m）へ来るにつれて、触る間を詰めて、ボールを足元に置く。間は、いちばん近いときに TIGHT 倍 */
const TIGHT_M: [number, number] = [3.6, 1.8];
const TIGHT = 0.58;

interface Spot {
  x: number;
  z: number;
}

export interface Touch {
  t: number;
  /** 0 = 左足、1 = 右足 */
  side: 0 | 1;
  /** 触る瞬間のボールの中心 */
  x: number;
  z: number;
  /** ボールの出る向き */
  dx: number;
  dz: number;
  /** どれだけ折り返すか（0 = まっすぐ、1 = 真横より後ろへ） */
  cut: number;
  /** 来た球を受けて、そのまま運び出すひと触りか */
  take: boolean;
  /** 相手がどれだけ近いか（0 = いない、1 = すぐそば） */
  tight: number;
}

export interface DribbleInput {
  leadIn: number;
  frames: number;
  x: Float32Array;
  z: Float32Array;
  steps: Footwork;
  /** 持っている間（秒） */
  start: number;
  end: number;
  /** 止めた所。最初から持っている人は null */
  from: Spot | null;
  /** 人が動き出す時刻 */
  go: number;
  /** 次に蹴る所。蹴らない（運んで終わる）なら null */
  to: Spot | null;
  /** 走ってきて、そのまま蹴る */
  onRun: boolean;
  /** 蹴る所へ着くときの、ボールの速さ（m/s） */
  arrive: number;
  /** よく使う足 */
  foot: 0 | 1;
  /** 走りながら受ける：ボールの来る向き（長さ 1）。start の前後で、足が届く瞬間に触る */
  take?: Spot | null;
  /** 止めた所（from）を、走り出しの足が届く所へずらしてよい量（m） */
  loose?: number;
  /** 止めた足が、球を転がす時刻・所・向きと、その足。すぐ運ぶなら、最初に触る所まで、そのまま転がす */
  rolled?: (Spot & { t: number; yaw: number; side: 0 | 1 }) | null;
  /** その時刻の、いちばん近い相手との間（m） */
  foe?: (t: number) => number;
}

export interface Dribble {
  /** 持ち始める時刻（走りながら受けるときは、最初に触る瞬間） */
  start: number;
  /** start からの、1/60 秒ごとのボールの場所 */
  x: Float32Array;
  z: Float32Array;
  touches: Touch[];
  /** 止めておく所（from からずらした） */
  rest: Spot | null;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const smooth = (v: number): number => {
  const k = clamp(v, 0, 1);
  return k * k * (3 - 2 * k);
};

const reach = (v: number): number => {
  let i = 0;
  while (i < REACH.length - 2 && v > REACH[i + 1][0]) i++;
  const [a, p] = REACH[i];
  const [b, q] = REACH[i + 1];
  return p + (q - p) * clamp((v - a) / (b - a), 0, 1);
};

/** d（m）を T 秒で転がるボールの、τ 秒後の割合。速く出て、遅くなる。end = 着くときの速さ（決めたいときだけ） */
function roll(d: number, T: number, tau: number, end?: number): number {
  if (tau >= T || d < 1e-4) return tau >= T ? 1 : 0;
  const a = clamp(2 * (d / T - (end ?? 0.35)), 0, (end === undefined ? DRAG : KNOCK_DRAG) * T) / T;
  return clamp(((d / T + (a * T) / 2) * tau - (a * tau * tau) / 2) / d, 0, 1);
}

interface Node extends Spot {
  t: number;
  side: 0 | 1;
  /** 触った足が着くまでの間のうち、次の動作に取られる割合（0 = 着いてから次の動作に入る、1 = 触ってすぐ） */
  cut?: number;
}

export function planDribble(q: DribbleInput): Dribble {
  const { x, z, steps, frames } = q;
  const last = (frames - 1) * DT - q.leadIn;
  const end = Math.min(q.end, last);
  const frameOf = (t: number) => clamp((t + q.leadIn) * FPS, 0, frames - 1);
  const at = (a: Float32Array, t: number): number => {
    const f = frameOf(t);
    const i = Math.floor(f);
    const j = Math.min(frames - 1, i + 1);
    return a[i] + (a[j] - a[i]) * (f - i);
  };
  /** その時刻の、人の場所・進む向き・速さ */
  const body = (t: number) => {
    const vx = at(steps.vx, t);
    const vz = at(steps.vz, t);
    const v = len(vx, vz);
    const yaw = steps.yaw[Math.round(frameOf(t))];
    const [dx, dz] = v > 0.6 ? [vx / v, vz / v] : [Math.sin(yaw), Math.cos(yaw)];
    return { x: at(x, t), z: at(z, t), dx, dz, v, along: dx * Math.sin(yaw) + dz * Math.cos(yaw) };
  };
  const ahead = (t: number, d: number, side: 0 | 1, aside = 0): Spot => {
    const b = body(t);
    const s = (side ? -1 : 1) * (SIDE_M + aside);
    // 左 = 進む向きを +90° 回した方
    return { x: b.x + b.dx * d + b.dz * s, z: b.z + b.dz * d - b.dx * s };
  };

  /* ---------- 触れる瞬間の候補 ---------- */
  let start = Math.max(q.start, -q.leadIn);
  /** 止めたあと、しばらく動かないなら、ボールはそこで待つ */
  let waits = !!q.from && (q.go - start > 0.6 || !q.rolled);
  let t0 = waits ? q.go : start;
  let found: Node[] = [];
  let stop = t0;
  for (let i = Math.floor(frameOf(q.take ? t0 - TAKE_S : t0 + 0.12)); i + 1 <= frameOf(end); i++) {
    if (steps.mode[i] !== MOVE || steps.mode[i + 1] !== MOVE) continue;
    const t = i * DT - q.leadIn;
    stop = t;
    for (const side of [0, 1] as const) {
      const o = side ? 0.5 : 0;
      const a = steps.phase[i] - o - TOUCH_AT;
      const b = steps.phase[i + 1] - o - TOUCH_AT;
      if (Math.floor(a) === Math.floor(b)) continue;
      const cycle = DT / Math.max(1e-6, b - a);
      const hit = t + (Math.ceil(a) - a) * cycle;
      if (steps.mode[Math.round(frameOf(hit - SWING_S))] >= ACT) continue;
      const swing = (1 - TOUCH_AT) * cycle + DT;
      let free = Math.floor(swing * FPS);
      for (let k = 1; k <= free; k++) if (steps.mode[Math.round(frameOf(hit + k * DT))] !== MOVE) free = k - 1;
      const cut = steps.mode[Math.round(frameOf(hit + swing))] === MOVE ? 0 : 1 - (free * DT) / swing;
      found.push({ t: hit, side, cut, ...ahead(hit, reach(body(hit).v), side) });
    }
  }
  const from = q.from ? q.rolled : null;
  /** 止まっている球（p）に、最初に届く足（早い 4 つから） */
  const reachOf = (all: Node[], p: Spot): Node => all.slice(0, 4).reduce((a, b) => (len(b.x - p.x, b.z - p.z) < len(a.x - p.x, a.z - p.z) ? b : a));
  if (!waits && q.from && from && found.length) {
    // 転がすと、止めた足や体の下を通るなら（止めた向きと逆の方へ運ぶとき）、足が触るまで、そこで待つ。待っても足が届かないなら、転がす
    const to = found[0];
    let under = Math.cos(Math.atan2(to.x - from.x, to.z - from.z) - from.yaw) < ROLL_ON;
    for (let k = 0; k <= 8 && !under; k++) {
      const p = body(from.t + ((to.t - from.t) * k) / 8);
      const s = roll(len(to.x - from.x, to.z - from.z), 1, k / 8);
      under = len(from.x + (to.x - from.x) * s - p.x, from.z + (to.z - from.z) * s - p.z) < UNDER_M;
    }
    const later = found.filter((f) => f.t >= q.go + 0.12);
    if (under && later.length) {
      const near = reachOf(later, q.from);
      if (len(near.x - q.from.x, near.z - q.from.z) < (q.loose ?? 0) + TOUCH_M) [waits, t0, found] = [true, q.go, later];
    }
  }
  const nodes: Node[] = [];
  let rest: Spot | null = null;
  const late = (f: Node): number => Math.abs(f.t - t0) + (f.cut ? TAKE_S : 0);
  const taken = q.take ? found.filter((f) => Math.abs(f.t - t0) <= TAKE_S).sort((a, b) => late(a) - late(b))[0] : undefined;
  if (taken && q.take) {
    const b = body(taken.t);
    const past = clamp((q.take.x * b.dx + q.take.z * b.dz - 0.2) / 0.5, 0, 1);
    nodes.push({ ...taken, ...ahead(taken.t, reach(b.v), taken.side, PAST_M * past) });
    start = taken.t;
  } else if (waits && q.from && found.length) {
    // 置いてあるボールへ、最初に届く足
    const { x, z } = q.from;
    const near = reachOf(found, q.from);
    const d = len(near.x - x, near.z - z);
    const k = d > 1e-6 ? Math.min(1, (q.loose ?? 0) / d) : 0;
    rest = { x: x + (near.x - x) * k, z: z + (near.z - z) * k };
    nodes.push({ ...near, ...rest });
  } else if (!waits && from) {
    nodes.push({ t: from.t, side: from.side, x: from.x, z: from.z });
    start = from.t;
  } else nodes.push({ t: t0, side: q.foot, ...(q.from ?? ahead(t0, 0.45, q.foot)) });
  const first = nodes[0];
  const goal: Node = q.to
    ? { t: q.end, side: q.foot, ...q.to }
    : { t: Math.min(end, stop + 0.15), side: q.foot, ...ahead(Math.min(end, stop + 0.15), 0.45, q.foot) };
  // 横や後ろを向いて動いている間（回り込みの途中）は、触らない
  for (const f of found) if (f.t > first.t + 0.28 && f.t < goal.t - (q.to ? 0.62 : 0.3) && body(f.t).along > 0.64) nodes.push(f);
  nodes.push(goal);

  /** その時刻の前後で、体がどちらへ回るか（左が +。ラジアン） */
  const spinAt = (t: number): number => {
    let sum = 0;
    for (let i = Math.round(frameOf(t - 0.15)); i < Math.round(frameOf(t + 0.5)); i++) {
      const d = steps.yaw[i + 1] - steps.yaw[i];
      sum += d - Math.round(d / (2 * Math.PI)) * 2 * Math.PI;
    }
    return sum;
  };
  /** a で触ったボールが b へ出る向き。人の進む向きから、左へ +（ラジアン）。真後ろに近いときの左右は、体の回る側に合わせる */
  const turnOf = (a: Node, b: Node): number => {
    const x = b.x - a.x;
    const z = b.z - a.z;
    const p = body(a.t);
    if (len(x, z) < 0.15) return 0;
    const out = Math.atan2(x * p.dz - z * p.dx, x * p.dx + z * p.dz);
    if (Math.abs(out) < 2) return out;
    const spin = spinAt(a.t);
    return Math.abs(spin) > 0.8 && spin > 0 !== out > 0 ? out - Math.sign(out) * 2 * Math.PI : out;
  };

  /* ---------- 触る所を選ぶ ---------- */
  const tightAt = (t: number): number => (q.foe ? smooth((TIGHT_M[0] - q.foe(t)) / (TIGHT_M[0] - TIGHT_M[1])) : 0);
  const price = (a: Node, b: Node): number => {
    const T = b.t - a.t;
    const D = len(b.x - a.x, b.z - a.z);
    const mid = body((a.t + b.t) / 2).v;
    const kick = b === goal && !!q.to;
    // 大きく曲げる・折り返すときは、曲がる側と逆の足の内側で触る（+ = 左へ出る）
    const out = turnOf(a, b);
    const hooks = kick && Math.abs(out) > HOOK_FROM;
    const want = hooks ? HOOK_S : kick ? (q.onRun ? 1.15 : 1.3) : clamp(0.55 + 0.07 * mid, 0.5, 1.05) * (1 - (1 - TIGHT) * tightAt((a.t + b.t) / 2));
    const slow = kick ? q.arrive : undefined;
    let c = ((T - want) / (hooks ? 0.22 : 0.35)) ** 2 + (b !== goal && b.side !== q.foot ? 0.3 : 0) + CUT_SHORT * (b.cut ?? 0) ** 2;
    // 折り返しは、十分に遅くなってから
    if (hooks) c += (Math.max(0, body(a.t).v - HOOK_MPS) / 0.6) ** 2;
    if (Math.abs(out) > 0.7 && out > 0 !== (a.side === 1)) c += Math.abs(out) > 1.4 ? 5 : 1.2;
    if (D / T > 9) c += (D / T - 9) * 2;
    // 途中で、ボールが足元に入り込む・横へ離れる・離れすぎるのを避ける
    for (let k = 1; k < 8; k++) {
      const t = a.t + (T * k) / 8;
      if (kick && t > b.t - 0.45) break;
      const p = body(t);
      const s = roll(D, T, t - a.t, slow);
      const rx = a.x + (b.x - a.x) * s - p.x;
      const rz = a.z + (b.z - a.z) * s - p.z;
      const fwd = rx * p.dx + rz * p.dz;
      const lat = Math.abs(rx * p.dz - rz * p.dx);
      c += (Math.max(0, 0.45 - fwd) / 0.15) ** 2 + (Math.max(0, lat - 0.5) / 0.3) ** 2 + (Math.max(0, fwd - 2) / 0.5) ** 2;
    }
    // 途中で前へ出てくる足（どちらの足も）が、ボールを踏まない
    for (const f of found) {
      if (f.t < a.t + 0.1) continue;
      if (f.t > b.t - (kick ? 0.3 : 0.1)) break;
      const p = body(f.t);
      const s = roll(D, T, f.t - a.t, slow);
      const rx = a.x + (b.x - a.x) * s - f.x;
      const rz = a.z + (b.z - a.z) * s - f.z;
      const gap = rx * p.dx + rz * p.dz;
      const beside = clamp((Math.abs(rx * p.dz - rz * p.dx) - ASIDE_M[0]) / (ASIDE_M[1] - ASIDE_M[0]), 0, 1);
      c += Math.min(9, (Math.max(0, CLEAR_M - gap) / 0.06) ** 2) * (1 - beside);
    }
    return c;
  };
  const m = nodes.length;
  const best = new Float64Array(m).fill(Infinity);
  const back = new Int32Array(m).fill(-1);
  best[0] = 0;
  for (let j = 1; j < m; j++) {
    for (let i = j - 1; i >= 0; i--) {
      if (best[i] === Infinity) continue;
      const T = nodes[j].t - nodes[i].t;
      if (T < 0.25 && !(i === 0 && j === m - 1)) continue;
      if (T > 2.4 && back[j] >= 0) break;
      const c = best[i] + price(nodes[i], nodes[j]);
      if (c < best[j]) {
        best[j] = c;
        back[j] = i;
      }
    }
  }
  const way: Node[] = [];
  for (let k = m - 1; k >= 0; k = back[k]) {
    way.unshift(nodes[k]);
    if (back[k] < 0) break;
  }
  if (way[0] !== first) way.unshift(first);
  // 折り返すひと触りは、体の近くで
  const cuts = way.map(() => 0);
  for (let i = taken || (waits && q.loose) ? 0 : 1; i < way.length - 1; i++) {
    const b = way[i + 1];
    const out = turnOf(way[i], b);
    const w = i || !waits ? smooth((Math.abs(out) - CUT_FROM[0]) / (CUT_FROM[1] - CUT_FROM[0])) : 0;
    const p = body(way[i].t);
    const open = Math.atan2(b.x - way[i].x, b.z - way[i].z) - steps.yaw[Math.round(frameOf(way[i].t))];
    const near = SIDE_NEAR_M * (1 - w) * smooth((Math.abs(open - Math.round(open / (2 * Math.PI)) * 2 * Math.PI) - SIDE_FROM[0]) / (SIDE_FROM[1] - SIDE_FROM[0]));
    way[i] = { ...way[i], x: way[i].x - p.dx * near, z: way[i].z - p.dz * near };
    if (!i && waits) rest = way[i];
    if (!w) continue;
    const a = way[i];
    const back = smooth((Math.abs(out) - 1.9) / 0.9);
    const f = CUT_AT[0] + (CUT_BACK[0] - CUT_AT[0]) * back;
    const s = Math.sign(out) * (out > 0 === (a.side === 1) ? CUT_HOOK_M : CUT_AT[1] + (CUT_BACK[1] - CUT_AT[1]) * back);
    way[i] = {
      ...a,
      x: a.x + (p.x + p.dx * f + p.dz * s - a.x) * w,
      z: a.z + (p.z + p.dz * f - p.dx * s - a.z) * w,
    };
    cuts[i] = w;
  }

  /* ---------- 書き込む ---------- */
  const n = Math.max(2, Math.ceil((end - start) * FPS) + 1);
  const ox = new Float32Array(n);
  const oz = new Float32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = start + i * DT;
    while (k < way.length - 2 && t >= way[k + 1].t) k++;
    const a = way[k];
    const b = way[Math.min(way.length - 1, k + 1)];
    const s = t <= a.t ? 0 : roll(len(b.x - a.x, b.z - a.z), b.t - a.t, t - a.t, b === goal && q.to ? q.arrive : undefined);
    ox[i] = a.x + (b.x - a.x) * s;
    oz[i] = a.z + (b.z - a.z) * s;
  }
  const touches: Touch[] = [];
  for (let i = waits || taken ? 0 : 1; i < way.length - 1; i++) {
    const a = way[i];
    const b = way[i + 1];
    const d = len(b.x - a.x, b.z - a.z) || 1;
    touches.push({ t: a.t, side: a.side, x: a.x, z: a.z, dx: (b.x - a.x) / d, dz: (b.z - a.z) / d, cut: cuts[i], take: !!taken && i === 0, tight: tightAt(a.t + 0.1) });
  }
  return { start, x: ox, z: oz, touches, rest };
}
