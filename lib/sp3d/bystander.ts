/**
 * ボールに関わっていない人の動き（正本は specs/sp3d-models.md §18-5）。three.js にも盤面の形にも依存しない。
 *
 * 盤面で動かさない人を、同じ姿勢のくり返しで立たせておくと、人形に見える。実際の選手は、
 *   - ボールが近づくと構え、離れると力を抜く
 *   - ボールの動きに合わせて、立つ所を直す（守る人は 1.65m、攻める人は 0.95m まで。キーパーは keeper.ts）
 *   - 始めのキックを待つ間も、足を踏み替え、出ようとして戻る
 *   - だれかが蹴る瞬間に、軽く沈む
 *   - ときどきボールから目を離して、まわりを見る。片脚から片脚へ、体重を移す
 *   - ボールを持った相手がすぐ近くにいれば、低い半身で構える
 *   - 最後のシュートのあとは、こぼれ球へ 1〜2 歩詰める
 * のをくり返している。盤面で決めた場所の意味が変わらないように、立つ所の直しには限りを付ける（球を持った人への寄り・走る相手への付き方は closeIn.ts）。
 * どれも時刻だけで決まる（再生バーでどこへ飛んでも同じ）。
 */
import { blur } from "./footwork";
import type { ShotSeen } from "./keeper";

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;

/** 立つ所を直す量の限り（m）。キーパーは keeper.ts */
const SHIFT_MAX = 0.42;
/** ボールが動いた道のりの、この割合だけ付いていく */
const SHIFT_GAIN = 0.032;
/** ときどきの踏み直し（m） */
const FIDGET_M = 0.15;
/** その間（秒。[下限, ばらつき]）。球が動いている間と、決着のあと */
const FIDGET_S = { play: [0.7, 1.5], over: [1.2, 2.4] };
/** 球が動いている間の、いちばん浅い構え（遠くの人も、ひざとひじをゆるめて待つ） */
const PLAY_ALERT = 0.32;
/**
 * 外の選手が、盤面で立つ所から離れてよい量（m）と、球の動いた量のうち付いていく割合（横・前後）。
 * 守る側は、球の動いた方へまとまって寄る。攻める側は、少しだけ付いていく。
 */
const FOLLOW = { defend: { most: 1.65, x: 0.085, z: 0.068 }, attack: { most: 0.95, x: 0.034, z: 0.05 } };
/** 蹴られる球の着く所から、これより近い人は、蹴られるまで細かく踏み直す（m） */
const AWAIT_M = 17;
/** ずれがこれだけ溜まったら、まとめて寄る（m）。[下限, ばらつき] */
const FOLLOW_FROM_M = [0.24, 0.3];
/** 寄るのにかける時間（秒）。[出だしと止まり, 1m ごと]（守る側・攻める側） */
const FOLLOW_S = { defend: [0.42, 0.62], attack: [0.5, 0.85] };
/** 相手を外す・それに付く 1 歩の時間（秒。[出だしと止まり, 1m ごと]）と、遅れてよいコマ数 */
const FEINT_STEP_S = [0.42, 0.42];
const FEINT_LATE = 20;
/** だれかがボールを運んでいる間、近くの人は、じっとしていない：踏み直しを早める割合と、その近さ（m） */
const RESTLESS = 2.4;
const RESTLESS_M = [5, 13];
/** 最後のシュートのあとに詰める量（m） */
const RUSH_M = 1.05;
/** 低い半身で構える、ボールまでの近さ（m） */
const GUARD_M = [3.4, 5];
/** もっと離れていても、相手が持っている間は、浅く構える：その深さと、近さ（m） */
const SET_LOW = 0.42;
const SET_M = [10, 18];
/** 蹴る瞬間に沈む深さ（m） */
const DIP_M = 0.034;
/** 蹴られた球がすぐそばを通る人は、もっと深く沈む：何倍深くするかと、球の道までの近さ（m） */
const DIP_NEAR = 1.7;
const DIP_NEAR_M = [2, 4.4];

export interface Kick {
  t: number;
  /** 着く所と、着く時刻 */
  x: number;
  z: number;
  end?: number;
}

/** 0〜1 の決まった乱数。k 番目 */
export type Dice = (k: number) => number;

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const smoother = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);

export interface BystanderInput {
  frames: number;
  leadIn: number;
  ballX: Float32Array;
  ballZ: Float32Array;
  /** 立つ所（盤面のとおり） */
  x: number;
  z: number;
  /** キーパーなら、守るゴールの z */
  goal: number | null;
  /** キーパーなら、ゴールの幅の半分と、そこへ来るシュート */
  keep?: { halfW: number; shots: readonly ShotSeen[] };
  kicks: readonly Kick[];
  /** 流れの中で、だれかがボールを足元に持っている間 */
  play: readonly { from: number; to: number }[];
  /** 最後のボールが着いた時刻。ここから、みな力を抜いていく */
  over: number;
  /** 最後のシュートのあと、ゴールの方へ詰める（打たれた時刻と、ゴールの真ん中）。打った人・キーパーには無い */
  rush: { t: number; z: number } | null;
  dice: Dice;
}

/** 外の選手の、立つ所の直し方 */
export interface Follow {
  /** 球を持っていない側か */
  defends: boolean;
  /** この時刻までは、1 歩も動かない（組んでいる壁の人） */
  stuck: number;
  /** 自分の動きや動作が、この時刻まで残っている。それまでは、小さな直しだけにする */
  free: number;
  /** 自分の動きが終わったあとに立つ所 */
  x: number;
  z: number;
  /** 箱の中で待つ間に、1 歩動いて戻る（相手を外す・それに付く）。早い順に */
  feints: readonly Feint[];
}

/** 出だしの時刻と、動く量（m） */
export interface Feint {
  t: number;
  x: number;
  z: number;
}

/**
 * 外の選手の、立つ所の直し（盤面の場所からのずれ。m）。球が動いた方へ、守る側は大きく、攻める側は小さく付いていく。
 * ずれが溜まるまでは待ち、溜まったら数歩でまとめて寄る。始まりは 0（止まっている絵は、盤面のとおり）
 */
export function followOf(q: BystanderInput, how: Follow): { x: Float32Array; z: Float32Array } {
  const { frames: n, ballX, ballZ, dice } = q;
  const role = how.defends ? "defend" : "attack";
  const big = FOLLOW[role];
  const frameOf = (t: number): number => clamp(Math.round((t + q.leadIn) * FPS), 0, n - 1);
  const [stuck, free] = [frameOf(how.stuck), frameOf(Math.max(how.free, how.stuck))];
  const wx = new Float64Array(n);
  const wz = new Float64Array(n);
  {
    /** 付いていく強さの、人ごとの違い */
    const luck = 0.65 + 0.7 * dice(1);
    const lean = (dice(9) - 0.5) * 0.4;
    /** a のコマからの球の動きに、most を頭打ちにして付いていく */
    const drag = (i: number, a: number, gx: number, gz: number, most: number): [number, number] => {
      const [dx, dz] = [(ballX[i] - ballX[a]) * gx * luck, (ballZ[i] - ballZ[a]) * gz * luck];
      const d = len(dx, dz);
      const k = d > 1e-6 ? (most * Math.tanh(d / most)) / d : 0;
      return [(dx + dz * lean) * k, (dz - dx * lean) * k];
    };
    for (let i = stuck; i < n; i++) {
      const [ax, az] = drag(Math.min(i, free), stuck, SHIFT_GAIN, SHIFT_GAIN, SHIFT_MAX);
      const [bx, bz] = i > free ? drag(i, free, big.x, big.z, big.most) : [0, 0];
      [wx[i], wz[i]] = [ax + bx, az + bz];
    }
  }
  // 人が気付いて動き出すまでの遅れと、なめらかさ
  blur(wx, 14, 2);
  blur(wz, 14, 2);
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const late = Math.round((0.1 + 0.3 * dice(2)) * FPS);
  let [cx, cz] = [0, 0];
  let move: { from: number; to: number; ax: number; az: number; bx: number; bz: number } | null = null;
  let rest = stuck + Math.round((0.1 + 0.9 * dice(3)) * FPS);
  let next = rest + Math.round((0.3 + 1.5 * dice(4)) * FPS);
  // シュートを見て、こぼれ球の来そうな所へ詰める（ゴールに近い人ほど大きく）
  const rush = { from: Infinity, x: 0, z: 0 };
  if (q.rush) {
    const [gx, gz] = [-how.x, q.rush.z - how.z];
    const d = len(gx, gz);
    const m = Math.min(RUSH_M * (0.55 + 0.45 * dice(7)) * (1 - smooth((d - 9) / 13)), Math.max(0, d - 3));
    if (m > 0.2) Object.assign(rush, { from: Math.round((q.rush.t + 0.24 + 0.3 * dice(8) + q.leadIn) * FPS), x: (gx / d) * m, z: (gz / d) * m });
  }
  let [fx, fz] = [0, 0];
  let count = 0;
  /** 相手を外す数歩の、出だしのコマ */
  const trips = how.feints.map(({ t, x, z }) => ({ x, z, from: frameOf(t) }));
  let trip = 0;
  /** 戻る数歩の、出だしのコマ（出ていなければ -1） */
  let back = -1;
  for (let i = 0; i < n; i++) {
    const t = i * DT - q.leadIn;
    // 相手が近くで持っている間と、蹴られる前の球の来る所では、じっと立たない
    const held = q.play.some((o) => t > o.from && t < o.to) ? 1 - smooth((len(ballX[i] - how.x, ballZ[i] - how.z) - RESTLESS_M[0]) / (RESTLESS_M[1] - RESTLESS_M[0])) : 0;
    const waits = q.kicks.some((k) => t > k.t - 2.4 && t < k.t && len(k.x - how.x, k.z - how.z) < AWAIT_M) ? 0.75 : 0;
    const hot = Math.max(held, waits);
    next -= RESTLESS * hot;
    // 前の動きが終わってから出る。遅れ過ぎたら、出ない
    if (back < 0 && trips[trip] && i > trips[trip].from + FEINT_LATE) trip++;
    const go = trips[trip];
    if (go && (back < 0 ? i >= go.from && !move : i >= back)) {
      const out = back < 0;
      [fx, fz] = out ? [go.x, go.z] : [0, 0];
      // 出るときは、いま立っている所から。戻るときは、そのあいだに球が動いた分も合わせる
      const [bx, bz] = out ? [cx + fx, cz + fz] : [wx[i], wz[i]];
      const dur = Math.round((FEINT_STEP_S[0] + FEINT_STEP_S[1] * len(bx - cx, bz - cz)) * FPS);
      move = { from: i, to: i + dur, ax: cx, az: cz, bx, bz };
      next = i + dur + Math.round((0.8 + 1.4 * dice(12)) * FPS);
      back = out ? i + dur + Math.round((0.04 + 0.1 * dice(11 + 13 * trip)) * FPS) : -1;
      if (!out) trip++;
    }
    if (move) {
      const k = smoother((i - move.from) / (move.to - move.from));
      cx = move.ax + (move.bx - move.ax) * k;
      cz = move.az + (move.bz - move.az) * k;
      if (i >= move.to) {
        move = null;
        rest = i + Math.round((0.12 + 0.6 * dice(20 + count)) * FPS);
      }
    } else if (i >= rest && i >= stuck) {
      const fidget = i >= next;
      if (fidget) {
        // ときどき、その場で踏み直す
        const a = dice(40 + count) * Math.PI * 2;
        const r = FIDGET_M * (0.75 + 0.75 * dice(60 + count)) * (1 + 0.5 * held + 1.2 * waits);
        fx = Math.sin(a) * r;
        fz = Math.cos(a) * r;
        const [least, more] = FIDGET_S[t < q.over ? "play" : "over"];
        next = i + Math.round((least + more * dice(80 + count)) * FPS);
      }
      const rushes = i >= rush.from;
      const j = Math.max(0, i - late);
      const d = len(wx[j] + fx + (rushes ? rush.x : 0) - cx, wz[j] + fz + (rushes ? rush.z : 0) - cz);
      // 蹴られた直後は、小さなずれでも動く
      const awake = q.kicks.some((k) => t > k.t + 0.12 && t < k.t + 0.7);
      const [s0, s1] = FOLLOW_S[role];
      const dur = Math.round((s0 + d * (rushes && d > 0.3 ? 0.5 : s1)) * FPS);
      const from = fidget || awake ? 0.09 : FOLLOW_FROM_M[0] + FOLLOW_FROM_M[1] * dice(100 + count);
      // 終わりまでに直し切れない一歩は、始めない（最後の絵が、踏み出したまま止まらないように）
      if (d > from && i + dur < n - (d > 0.3 ? 42 : 8) && back < 0 && !(go && i + dur > go.from)) {
        count++;
        const e = Math.min(n - 1, Math.max(0, i + dur - late));
        move = { from: i, to: i + dur, ax: cx, az: cz, bx: wx[e] + fx + (rushes ? rush.x : 0), bz: wz[e] + fz + (rushes ? rush.z : 0) };
      }
    }
    x[i] = cx;
    z[i] = cz;
  }
  return { x, z };
}

/**
 * 構えの深さ（0 = 力を抜いて立つ、1 = すぐ動ける）。ボールが近いほど、蹴られる前後ほど深い。
 * x・z = その人の、仕上がりの場所
 */
export function alertOf(q: BystanderInput, x: Float32Array, z: Float32Array): Float32Array {
  const { frames: n, ballX, ballZ, dice } = q;
  const keeper = q.goal !== null;
  const out = new Float32Array(n);
  const self = keeper ? dice(5) * 0.2 : (dice(5) - 0.5) * 0.34;
  const near = keeper ? [24, 48] : [5, 17];
  const first = keeper || !q.kicks.length ? Infinity : q.kicks[0].t;
  for (let i = 0; i < n; i++) {
    const t = i * DT - q.leadIn;
    const d = keeper ? len(ballX[i], ballZ[i] - q.goal!) : len(ballX[i] - x[i], ballZ[i] - z[i]);
    let v = Math.max(PLAY_ALERT * smooth((t - first + 0.3 + 0.6 * dice(740)) / 0.8), (keeper ? 0.62 : 0.55) * (1 - smooth((d - near[0]) / (near[1] - near[0]))));
    for (const [n, k] of q.kicks.entries()) {
      const u = t - k.t;
      // 構え始めは、人ごと・キックごとに違う（全員が同じ時に腰を落とさない）
      const lead = keeper ? 1.1 : 0.55 + 1.05 * dice(700 + n);
      if (u < -lead || u > 2) continue;
      const e = keeper ? len(k.x, k.z - q.goal!) : len(k.x - x[i], k.z - z[i]);
      const w = smooth((u + lead) / (keeper ? 0.8 : Math.min(lead, 0.4 + 0.5 * dice(720 + n)))) * (1 - smooth((u - 0.8) / 1.2));
      v = Math.max(v, v * (1 - w) + w * (1 - 0.75 * smooth((e - 6) / 20)));
    }
    const calm = smooth((t - q.over - 0.35 - 0.5 * dice(6)) / (keeper ? 2.2 : 1.5));
    out[i] = clamp((v + self) * (1 - 0.85 * calm), 0, 1);
  }
  blur(out, 16, 2);
  return out;
}

/** 低い半身の構え（0〜1）。ボールを持った相手が近くにいる間。foes = 相手が持っている間 */
export function guardOf(q: BystanderInput, x: Float32Array, z: Float32Array, foes: readonly { from: number; to: number }[]): Float32Array {
  const out = new Float32Array(q.frames);
  if (q.goal !== null || !foes.length) return out;
  for (let i = 0; i < q.frames; i++) {
    const t = i * DT - q.leadIn;
    if (!foes.some((f) => t > f.from - 0.25 && t < f.to + 0.1)) continue;
    const d = len(q.ballX[i] - x[i], q.ballZ[i] - z[i]);
    out[i] = Math.max(1 - smooth((d - GUARD_M[0]) / (GUARD_M[1] - GUARD_M[0])), SET_LOW * (1 - smooth((d - SET_M[0]) / (SET_M[1] - SET_M[0]))));
  }
  blur(out, 13, 2);
  return out;
}

/**
 * 力を抜いて立つ形の移り変わり：[始まり, 名前]。体重を、片脚から片脚へ移す。
 * 立ち方を変える・腰に手を当てるのは、決着がついたあとだけ（プレーの最中に見物しているように見せない）
 */
export function calmsOf(q: BystanderInput): [number, string][] {
  const { dice, frames, leadIn } = q;
  const pick = (k: number) => (dice(k) < 0.5 ? 0 : dice(k + 1) < 0.55 ? 1 : 2);
  let style = pick(300);
  let left = dice(302) < 0.5;
  const name = (at: number) => `${["idle_stand", "idle_one", "idle_hips"][at < q.over ? 0 : style]}${left ? "" : "_m"}`;
  let t = -leadIn + 0.25 + 1.7 * dice(303);
  const out: [number, string][] = [[-Infinity, name(-leadIn)]];
  for (let n = 0; t < frames * DT - leadIn - 1; n++) {
    left = !left;
    if (dice(310 + n) < 0.34) style = pick(330 + n * 2);
    out.push([t, name(t)]);
    t += 1.8 + 2.7 * dice(360 + n);
  }
  return out;
}

/** 蹴る瞬間の、軽い沈み（m。腰を下げる量）。球の道に近い人ほど深い。x・z = その人の、仕上がりの場所 */
export function dipOf(q: BystanderInput, alert: Float32Array, x: Float32Array, z: Float32Array): Float32Array {
  const out = new Float32Array(q.frames);
  q.kicks.forEach((k, n) => {
    const at = k.t + (q.dice(100 + n) - 0.5) * 0.12;
    const i0 = clamp(Math.round((k.t + q.leadIn) * FPS), 0, q.frames - 1);
    const [ux, uz] = [k.x - q.ballX[i0], k.z - q.ballZ[i0]];
    const [px, pz] = [x[i0] - q.ballX[i0], z[i0] - q.ballZ[i0]];
    const u = clamp((px * ux + pz * uz) / Math.max(1e-6, ux * ux + uz * uz), 0, 1);
    const by = 1 - smooth((len(px - ux * u, pz - uz * u) - DIP_NEAR_M[0]) / (DIP_NEAR_M[1] - DIP_NEAR_M[0]));
    const deep = DIP_M * (0.6 + 0.8 * q.dice(120 + n)) * (1 + (DIP_NEAR - 1) * by);
    const from = Math.max(0, Math.round((at - 0.3 + q.leadIn) * FPS));
    const to = Math.min(q.frames - 1, Math.round((at + 0.45 + q.leadIn) * FPS));
    for (let i = from; i <= to; i++) {
      const u = i * DT - q.leadIn - at;
      const w = u < 0 ? smooth((u + 0.3) / 0.3) : 1 - smooth(u / 0.45);
      out[i] = Math.max(out[i], deep * w * smooth((alert[i] - 0.3) / 0.5));
    }
  });
  return out;
}

export interface Glance {
  from: number;
  to: number;
  /** ボールの方から、これだけ横を見る（ラジアン。+ = 左） */
  yaw: number;
}

/**
 * まわりを見る時間。ボールを受ける人は、来る前に肩ごしに後ろを見る。
 * busy = ボールから目を離せない時間（自分が触る前後）
 */
export function glancesOf(q: BystanderInput, checks: readonly number[], busy: (t: number) => boolean): Glance[] {
  const out: Glance[] = [];
  const end = q.frames * DT - q.leadIn;
  const { dice } = q;
  checks.forEach((c, n) => {
    const from = c - 0.95 - 0.35 * dice(200 + n);
    if (from > -q.leadIn + 0.1) out.push({ from, to: from + 0.42 + 0.14 * dice(210 + n), yaw: (dice(220 + n) < 0.5 ? -1 : 1) * (52 + 26 * dice(230 + n)) * DEG });
  });
  const keeper = q.goal !== null;
  let t = -q.leadIn + (keeper ? 0.8 + 3.4 * dice(140) : 0.15 + 1.3 * dice(140));
  for (let n = 0; t < end; n++) {
    const dur = 0.5 + 0.5 * dice(150 + n);
    const clear = !busy(t) && !busy(t + dur) && !q.kicks.some((k) => t + dur > k.t - (keeper ? 0.5 : 0.28) && t < k.t + 0.55) && !out.some((g) => t < g.to + 0.8 && t + dur > g.from - 0.8);
    if (clear) out.push({ from: t, to: t + dur, yaw: (dice(160 + n) < 0.5 ? -1 : 1) * (24 + 34 * dice(170 + n)) * DEG });
    t += (clear ? (keeper ? 2.6 : 1.7) : 0.4) + (keeper ? 3.6 : 2.6) * dice(180 + n) * (clear ? 1 : 0.3);
  }
  return out;
}
