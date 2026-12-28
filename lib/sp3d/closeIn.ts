/**
 * まわりの人の寄り：浮いて来るボール・転がるパスを受ける人・走り込む相手・ボールを持つ人・運ぶ人へ
 * （正本は specs/sp3d-models.md §18-5）。three.js にも盤面の形にも依存しない。
 *
 * クロス・CK・長いボールが飛んでいる間、まわりの人が立ったまま見ていると、置物に見える。
 * 盤面で動かさない人も、落ちる所を見て、守る側は落ちる所とゴールの間へ、攻める側はゴールの前か、
 * こぼれ球の来る所へ寄る。だれが空いているかという盤面の意味が変わらないように、寄る量には限りを付け、
 * ほかの人・ボールの道・合わせる人からは離れておく。
 */
import type { Dice } from "./bystander";

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;

/** 寄る量の限り（m）。[守る側, 攻める側]。盤面で立つ所からは CLOSE_STRAY_M より離れない。運ぶ人に付いて、もうそれより出ている人も、あと少し（CLOSE_MORE_M）は寄る（CLOSE_FAR_M まで） */
const MOST_M = [1.95, 1.5];
const CLOSE_STRAY_M = [3.3, 2.2];
const CLOSE_MORE_M = 1.4;
const CLOSE_FAR_M = 7;
/** 落ちる所から、これだけ離れた人から先は、だんだん寄らない（m） */
const FAR_M = [7, 13];
/** 着いた所から、落ちる所までに残す間（m） */
const ROOM_M = 1.55;
/** ほかの人との間（m） */
const APART_M = 1.05;
/** 低い球の道から離す量（m）と、その高さ */
const PATH_M = 0.95;
const PATH_LOW_M = 2.5;
/** 運ぶ人を追う道から、蹴られた球の道まで（m）。走る足は、体の真ん中から 50cm ほど出る */
const CHASE_PATH_M = 0.8;
/** 寄る速さの限り（ならした速さ。m/s） */
const PACE_MPS = 1.7;
/** 蹴られてから動き出すまで（秒）。人ごとにばらつく */
const NOTICE_S = [0.18, 0.34];

export interface AirBall {
  /** 蹴られる時刻と、着く時刻 */
  start: number;
  end: number;
  /** 着く所 */
  x: number;
  z: number;
  /** 蹴った側と、その側が攻めているゴールの z */
  side: string | undefined;
  goalZ: number;
  at: (t: number, out: { x: number; y: number; z: number }) => void;
}

export interface Nearby {
  side: string;
  /** 仕上がりの場所。ここへ足し込む */
  x: Float32Array;
  z: Float32Array;
  /** 立つ所の直し。動作のあとにも使うので、同じだけ足し込む。動かさない人は null */
  shift: { x: Float32Array; z: Float32Array } | null;
  /** 盤面のとおりの場所 */
  home: { x: Float32Array; z: Float32Array };
  /** 動きも動作も、これから先は終わりまで無い、という時刻（無ければ Infinity） */
  free: (ball: AirBall) => number;
  dice: Dice;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);

/** 0 から 1 へ。出だしの 3 割で速さを付け、終わりの 3 割で止まる */
const EASE = 0.3;
/** 体の加速が 6.5m/s² を超えない、寄る道のり（m）÷ かける時間（秒）の 2 乗 */
const HASTE = 6.5 * EASE * (1 - EASE);
function glide(u: number): number {
  const t = clamp(u, 0, 1);
  const top = 1 / (1 - EASE);
  if (t < EASE) return (top * t * t) / (2 * EASE);
  if (t > 1 - EASE) return 1 - (top * (1 - t) * (1 - t)) / (2 * EASE);
  return top * (t - EASE / 2);
}

/** 寄りたい向きと量。寄らないなら null */
function wish(ball: AirBall, p: { x: number; z: number }, defends: boolean, goalW: number): { x: number; z: number; far: number } | null {
  const [gx, gz] = [-ball.x, ball.goalZ - ball.z];
  const g = len(gx, gz) || 1;
  const near = len(ball.x - p.x, ball.z - p.z);
  const fade = 1 - smooth((near - FAR_M[0]) / (FAR_M[1] - FAR_M[0]));
  if (fade <= 0.05) return null;
  let to: { x: number; z: number };
  if (defends) {
    // 落ちる所の、ゴール側
    const back = Math.min(1.2, g * 0.3);
    to = { x: ball.x + (gx / g) * back, z: ball.z + (gz / g) * back };
  } else if (Math.abs(ball.goalZ - p.z) < Math.abs(gz) + 1.5 && g < 22) {
    // ゴールに近い人は、こぼれ球を押し込める所へ
    to = { x: clamp(p.x * 0.55, -goalW * 0.55, goalW * 0.55), z: ball.goalZ - Math.sign(gz) * 3.6 };
  } else to = { x: ball.x - (gx / g) * 2.6, z: ball.z - (gz / g) * 2.6 };
  const [dx, dz] = [to.x - p.x, to.z - p.z];
  const d = len(dx, dz);
  const far = Math.min(MOST_M[defends ? 0 : 1], d - (defends ? 0.9 : 0.5)) * fade;
  return far > 0.25 ? { x: dx / d, z: dz / d, far } : null;
}

/** 立つ所の直し（bystander.ts の followOf）を、from から to のコマの間だけ止める。止めた分は、そのあとも足さない */
function mute(p: Nearby, from: number, to: number): void {
  const s = p.shift!;
  let [lx, lz] = [0, 0];
  let [px, pz] = [s.x[from], s.z[from]];
  for (let i = from + 1; i < s.x.length; i++) {
    const w = i > to + 12 ? 0 : Math.min(smooth((i - from) / 12), 1 - smooth((i - to) / 12));
    const [x, z] = [s.x[i], s.z[i]];
    lx += (x - px) * w;
    lz += (z - pz) * w;
    [px, pz] = [x, z];
    s.x[i] -= lx;
    s.z[i] -= lz;
    p.x[i] -= lx;
    p.z[i] -= lz;
  }
}

interface Field {
  frames: number;
  leadIn: number;
  halfW: number;
  halfL: number;
}
/** 体に当たる高さを、蹴られた球が通っている間の、球の居場所（そうでない間は NaN） */
interface Low {
  x: Float32Array;
  z: Float32Array;
}

/** 場所と、立つ所の直しの両方へ、from のコマから先、(ex, ez) の w 倍を足し込む */
function push(p: Nearby, from: number, ex: number, ez: number, w: (i: number) => number): void {
  for (let i = from; i < p.x.length; i++) {
    const k = w(i);
    p.x[i] += ex * k;
    p.z[i] += ez * k;
    p.shift!.x[i] += ex * k;
    p.shift!.z[i] += ez * k;
  }
}

/**
 * from から dur コマかけて (ex, ez) だけ動かす。ほかの人・球の道・線の外とぶつかるなら、小さくする。
 * 動けた割合を返す。pass = 間を気にしない相手
 */
function slide(p: Nearby, people: readonly Nearby[], pitch: Field, low: Low, from: number, dur: number, ex: number, ez: number, sizes: readonly number[] = [1, 0.75, 0.5], pass?: Float32Array): number {
  const { frames } = pitch;
  const fits = (k: number): boolean => {
    for (let q = from; q < Math.min(frames, from + dur + 50); q += 5) {
      const w = glide((q - from) / dur) * k;
      const [x, z] = [p.x[q] + ex * w, p.z[q] + ez * w];
      if (Math.abs(x) > pitch.halfW || Math.abs(z) > pitch.halfL - 0.5) return false;
      const l = len(x - low.x[q], z - low.z[q]);
      if (l < CHASE_PATH_M && l < len(p.x[q] - low.x[q], p.z[q] - low.z[q])) return false;
      for (const o of people) {
        if (o === p || o.x === pass) continue;
        const r = len(x - o.x[q], z - o.z[q]);
        if (r < APART_M && r < len(p.x[q] - o.x[q], p.z[q] - o.z[q])) return false;
      }
    }
    return true;
  };
  const k = sizes.find(fits) ?? 0;
  if (k) {
    // その間は、立つ所の小さな直しを止める
    mute(p, from, from + dur);
    push(p, from, ex * k, ez * k, (i) => glide((i - from) / dur));
  }
  return k;
}

/** 盤面の置き場から most（m）を超えないように、(ex, ez) を縮める割合 */
function within(p: Nearby, i: number, ex: number, ez: number, most: number): number {
  const [cx, cz] = [p.x[i] - p.home.x[i], p.z[i] - p.home.z[i]];
  let k = 1;
  while (k > 0.05 && len(cx + ex * k, cz + ez * k) > Math.max(most, len(cx, cz))) k -= 0.05;
  return k;
}

/** n = 何本目のボールか（人ごとのばらつきに使う） */
export function closeIn(ball: AirBall, n: number, people: readonly Nearby[], pitch: { frames: number; leadIn: number; halfW: number; halfL: number; goalW: number }): void {
  const { frames, leadIn } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const at = { x: 0, y: 0, z: 0 };
  {
    const land = frameOf(ball.end);
    const path: number[] = [];
    for (let i = frameOf(ball.start); i <= land; i += 3) {
      ball.at(i * DT - leadIn, at);
      path.push(i, at.x, at.y, at.z);
    }
    const todo = people
      .filter((p) => p.shift)
      .map((p) => ({ p, since: p.free(ball), near: len(p.x[land] - ball.x, p.z[land] - ball.z) }))
      .filter((o) => o.since < ball.end - 0.6)
      .sort((a, b) => a.near - b.near);
    for (const { p, since } of todo) {
      const { dice } = p;
      const defends = p.side !== ball.side;
      const want = wish(ball, { x: p.x[land], z: p.z[land] }, defends, pitch.goalW);
      if (!want) continue;
      const from = frameOf(Math.max(since, ball.start + NOTICE_S[0] + NOTICE_S[1] * dice(400 + n)));
      let to = Math.min(frames - 1, land - 4 + Math.round(10 * dice(410 + n)));
      const time = (to - from) * DT;
      if (time < 0.5) continue;
      // 短い間に寄り切ろうとすると、つんのめるように止まる。ボールが着いた少しあとまでかけてよい
      const late = Math.min(frames - 1, land + 18);
      const far = Math.min(want.far * (0.72 + 0.28 * dice(420 + n)), time * PACE_MPS, HASTE * ((late - from) * DT) ** 2);
      to = clamp(from + Math.ceil(Math.sqrt(far / HASTE) * FPS), to, late);
      let best = 1;
      let pick: [number, number] | null = null;
      for (const scale of [1, 0.75, 0.5, 0.3]) {
        for (const turn of [0, 28, -28, 56, -56]) {
          const cost = (1 - scale) * 0.9 + Math.abs(turn) * 0.006;
          if (cost >= best || far * scale < 0.2) continue;
          const [s, c] = [Math.sin(turn * DEG), Math.cos(turn * DEG)];
          const ox = (want.x * c + want.z * s) * far * scale;
          const oz = (want.z * c - want.x * s) * far * scale;
          const ex = p.x[land] + ox;
          const ez = p.z[land] + oz;
          if (Math.abs(ex) > pitch.halfW || Math.abs(ez) > pitch.halfL - 0.5) continue;
          // 何本続いても、盤面で立つ所からは、決めた量より離れない
          const [hx, hz] = [p.home.x[land], p.home.z[land]];
          const now = len(p.x[land] - hx, p.z[land] - hz);
          if (len(ex - hx, ez - hz) > Math.max(CLOSE_STRAY_M[defends ? 0 : 1], Math.min(CLOSE_FAR_M, now + CLOSE_MORE_M), now)) continue;
          if (len(ex - ball.x, ez - ball.z) < Math.min(ROOM_M, len(p.x[land] - ball.x, p.z[land] - ball.z))) continue;
          let ok = true;
          for (let i = from; ok && i < Math.min(frames, land + 45); i += 6) {
            const k = glide((i - from) / (to - from));
            const [x, z] = [p.x[i] + ox * k, p.z[i] + oz * k];
            for (const o of people) {
              if (o === p) continue;
              const d = len(x - o.x[i], z - o.z[i]);
              if (d < APART_M && d < len(p.x[i] - o.x[i], p.z[i] - o.z[i])) {
                ok = false;
                break;
              }
            }
          }
          for (let q = 0; ok && q < path.length; q += 4) {
            if (path[q] < from || path[q + 2] > PATH_LOW_M) continue;
            const k = glide((path[q] - from) / (to - from));
            if (len(p.x[path[q]] + ox * k - path[q + 1], p.z[path[q]] + oz * k - path[q + 3]) < PATH_M) ok = false;
          }
          if (!ok) continue;
          best = cost;
          pick = [ox, oz];
        }
      }
      if (!pick) continue;
      mute(p, from, to);
      push(p, from, pick[0], pick[1], (i) => glide((i - from) / (to - from)));
    }
  }
}

/* ---------- 足元へのパスを受ける人への寄り ---------- */

/** 蹴られてから出るまで（秒）。[下限, ばらつき] */
const OUT_S = [0.13, 0.13];
/** 盤面の置き場から出てよい量（m）と、受ける人の手前に残す間（m） */
const OUT_M = 2;
const OUT_KEEP_M = 1.55;
/** これより遠い人は、寄らない（m） */
const OUT_FAR_M = 6.5;
/** 球が着いてから、寄り切るまでの長さの限り（コマ） */
const OUT_LATE = 22;

/** 足元へ転がるパス */
export interface Feed {
  side: string;
  start: number;
  end: number;
  /** 受ける所と、受ける側が攻めているゴールの z */
  x: number;
  z: number;
  goalZ: number;
}

/**
 * 転がるパスが出たら、受ける人にいちばん近い守る人が、球が転がっている間に寄って、手前で止まる
 * （受けてすぐ打つ人を、立ったまま見送らないように）。寄った人と、その間（コマ）を返す
 */
export function closeOut<P extends Nearby>(feed: Feed, n: number, people: readonly P[], pitch: Field, low: Low, since: (p: P) => number): { who: P; from: number; to: number } | null {
  const { frames, leadIn } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const end = frameOf(feed.end);
  const g = len(feed.x, feed.goalZ - feed.z) || 1;
  const [gx, gz] = [-feed.x / g, (feed.goalZ - feed.z) / g];
  const todo = people
    .filter((p) => p.side !== feed.side && p.shift)
    .map((p) => ({ p, near: len(p.x[end] - feed.x, p.z[end] - feed.z), since: since(p) }))
    .filter((o) => o.near < OUT_FAR_M && o.since < feed.end - 0.3)
    .sort((a, b) => a.near - b.near);
  for (const { p, near, since: at } of todo.slice(0, 2)) {
    if (near < OUT_KEEP_M + 0.3) return null;
    const from = frameOf(Math.max(at, feed.start + OUT_S[0] + OUT_S[1] * p.dice(460 + n)));
    const last = Math.min(frames - 30, end + OUT_LATE);
    const time = (last - from) * DT;
    if (time < 0.45) continue;
    for (const turn of [0, 25, -25, 50, -50, 80, -80]) {
      const [s, c] = [Math.sin(turn * DEG), Math.cos(turn * DEG)];
      const [dx, dz] = [feed.x + (gx * c + gz * s) * OUT_KEEP_M - p.x[end], feed.z + (gz * c - gx * s) * OUT_KEEP_M - p.z[end]];
      const d = len(dx, dz);
      // 回り込むほど遠くなるなら、まっすぐ寄る方がよい
      if (d > near) continue;
      let far = Math.min(d, OUT_M, HASTE * time * time);
      far *= within(p, end, (dx / d) * far, (dz / d) * far, OUT_M);
      if (far < 0.3) continue;
      const dur = clamp(Math.ceil(Math.max(Math.sqrt(far / HASTE), 0.3 + far / 2.6) * FPS), 24, last - from);
      if (slide(p, people, pitch, low, from, dur, (dx / d) * far, (dz / d) * far, [1, 0.7])) return { who: p, from, to: from + dur };
    }
  }
  return null;
}

/* ---------- 走り込む相手への付き ---------- */

/** 走り出した相手がこの近さなら、付いて走る（m） */
const MARK_NEAR_M = 5.4;
/** 並んで走る量（m）と、相手の走る道のりに対する割合、盤面の置き場からの限り（m） */
const MARK_M = 2.6;
const MARK_PART = 0.45;
const MARK_STRAY_M = 2.9;
/** もう離れた所にいる人も、これだけは付いて走る（m） */
const MARK_MORE_M = 1.2;
/** 相手が走り出してから、動き出すまで（秒）。相手が向かって来るときは、横へ来る、これだけ前（秒）から */
const MARK_S = [0.14, 0.2];
const MARK_LEAD_S = 0.42;
/** 走る速さ（ならした速さ。m/s）と、加速の強さ（ふつうの寄りの何倍か） */
const MARK_MPS = 2.9;
const MARK_HASTE = 1.35;

/** 球を持たずに走り込む人 */
export interface Dash {
  side: string;
  /** 走っている間（コマ） */
  from: number;
  to: number;
  x: Float32Array;
  z: Float32Array;
  /** その人が攻めているゴールの z */
  goalZ: number;
}

/** すぐそばを走り抜けられた人は、ほかに付く人がいても、目で追って 2〜3 歩付いて行く（m） */
const MARK_CLOSE_M = 4;

/**
 * 近くの守る人は、走り込む相手に合わせて走り出し、数歩だけ付いて、味方に受け渡すように止まる。
 * 付いた（目で追った）人と、その間（コマ）を返す
 */
export function track<P extends Nearby>(dash: Dash, n: number, people: readonly P[], pitch: Field, low: Low, still: (p: P, from: number) => boolean): { who: P; from: number }[] {
  const { frames } = pitch;
  const { from: a, to: b } = dash;
  const out: { who: P; from: number }[] = [];
  let led = false;
  const todo = people
    .filter((p) => p.side !== dash.side && p.shift)
    .map((p) => {
      let [near, at] = [Infinity, a];
      for (let i = a; i <= Math.min(b, a + 150); i += 3) {
        const d = len(dash.x[i] - p.x[i], dash.z[i] - p.z[i]);
        if (d < near) [near, at] = [d, i];
      }
      return { p, near, at };
    })
    .filter((o) => o.near < MARK_NEAR_M)
    .sort((p, q) => p.near - q.near);
  for (const [k, { p, near, at }] of todo.entries()) {
    if (near > MARK_CLOSE_M && (led || k > 2)) break;
    const from = Math.max(a + Math.round((MARK_S[0] + MARK_S[1] * p.dice(470 + n)) * FPS), at - Math.round(MARK_LEAD_S * FPS));
    const j = Math.min(b, from + 54);
    const [ux, uz] = [dash.x[j] - dash.x[from], dash.z[j] - dash.z[from]];
    const u = len(ux, uz);
    const way = len(dash.x[b] - dash.x[from], dash.z[b] - dash.z[from]);
    if (u < 0.5 || from > frames - 80) continue;
    if (near < MARK_CLOSE_M) out.push({ who: p, from });
    if (!still(p, from)) continue;
    // 走る向きへ。ゴールの側へ、少し入る
    const [gx, gz] = [-p.x[from], dash.goalZ - p.z[from]];
    const g = len(gx, gz) || 1;
    const [ex, ez] = [ux / u + (gx / g) * 0.3, uz / u + (gz / g) * 0.3];
    const l = len(ex, ez);
    if (l < 0.5) continue;
    let far = Math.min(led ? MARK_M * 0.7 : MARK_M, way * MARK_PART) * (0.82 + 0.18 * p.dice(480 + n));
    far *= within(p, from, (ex / l) * far, (ez / l) * far, Math.max(MARK_STRAY_M, len(p.x[from] - p.home.x[from], p.z[from] - p.home.z[from]) + MARK_MORE_M));
    if (far < 0.5) continue;
    const dur = Math.round(Math.max(0.3 + far / MARK_MPS, Math.sqrt(far / (HASTE * MARK_HASTE))) * FPS);
    if (from + dur > frames - 30) continue;
    if (slide(p, people, pitch, low, from, dur, (ex / l) * far, (ez / l) * far, [1, 0.75, 0.55])) {
      led = true;
      if (near >= MARK_CLOSE_M) out.push({ who: p, from });
    }
  }
  return out;
}

/* ---------- すぐそばを通る球への、とっさの 1 歩 ---------- */

/** 球の道がこの間の近さなら、とっさに 1 歩出る（m）。近すぎる人は出ない（体に当たる・足を出す動きがある） */
const JAB_M = [0.95, 3.7];
/** 蹴られてから出るまで（秒）。[下限, ばらつき] */
const JAB_S = [0.15, 0.1];
/** 出る量の限り（m）と、球の道に残す間（m）、加速の強さ（ふつうの寄りの何倍か） */
const JAB_FAR_M = 0.6;
const JAB_KEEP_M = 0.85;
const JAB_HASTE = 1.4;
/** 1 歩出たあと、抜けたシュートを追ってゴールの方へ戻る量（m）。[下限, ばらつき]。ゴールからこれだけは離れて止まる（m） */
const JAB_BACK_M = [0.9, 0.8];
const JAB_GOAL_M = 3;
/** 球の道を見る長さ（コマ）と、それまでに動いていれば出ない量（m） */
const JAB_SEE = 66;
const JAB_BUSY_M = 0.35;

/** 蹴られた球。goal = シュートなら、着く所 */
export interface Struck {
  side: string;
  start: number;
  end: number;
  goal: { x: number; z: number } | null;
}

/** 相手の蹴った球がすぐそばを通る人は、とっさに球の道の方へ 1 歩出る。シュートなら、そのままゴールの方へ戻る */
export function jab<P extends Nearby>(ball: Struck, n: number, people: readonly P[], pitch: Field, low: Low, still: (p: P, from: number) => boolean): void {
  const { frames, leadIn } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const a = frameOf(ball.start);
  const b = Math.min(frameOf(ball.end), a + JAB_SEE);
  for (const p of people) {
    if (p.side === ball.side || !p.shift) continue;
    let [near, at] = [Infinity, a];
    for (let i = a; i <= b; i++) {
      const d = len(low.x[i] - p.x[i], low.z[i] - p.z[i]);
      if (d < near) [near, at] = [d, i];
    }
    if (near > JAB_M[1] || (near < JAB_M[0] && !ball.goal)) continue;
    const from = a + Math.round((JAB_S[0] + JAB_S[1] * p.dice(520 + n)) * FPS);
    if (from > frames - 90 || !still(p, from)) continue;
    // もう動いている人は、そのまま
    if (len(p.x[from + 34] - p.x[a], p.z[from + 34] - p.z[a]) > JAB_BUSY_M) continue;
    const [dx, dz] = [low.x[at] - p.x[from], low.z[at] - p.z[from]];
    const l = len(dx, dz);
    const far = Math.min(JAB_FAR_M, l - JAB_KEEP_M);
    // 体のすぐ横を抜けた球には、抜けてから向き直る
    let go = near < JAB_M[0] ? Math.max(from, at + 6) : from;
    if (near >= JAB_M[0] && far > 0.2) {
      const dur = Math.ceil(Math.sqrt(far / (HASTE * JAB_HASTE)) * FPS);
      if (slide(p, people, pitch, low, from, dur, (dx / l) * far, (dz / l) * far, [1, 0.7])) go = from + dur - 8;
    }
    if (!ball.goal) continue;
    const [gx, gz] = [ball.goal.x * 0.6 - p.x[go], ball.goal.z - p.z[go]];
    const g = len(gx, gz);
    const back = Math.min(JAB_BACK_M[0] + JAB_BACK_M[1] * p.dice(540 + n), g - JAB_GOAL_M);
    const dur = Math.round(Math.max(0.35 + back / 2.4, Math.sqrt(Math.max(0, back) / HASTE)) * FPS);
    if (back > 0.4 && go + dur < frames - 40) slide(p, people, pitch, low, go, dur, (gx / g) * back, (gz / g) * back, [1, 0.7]);
  }
}

/* ---------- ボールを持っている人への詰め ---------- */

/** 盤面で立つ所から出てよい量（m）と、持っている人との間に残す間（m）。近い人から順に */
const PRESS_M = [3.4, 1.6, 0.9, 0.5];
const PRESS_KEEP_M = [1.8, 2.8, 4, 5];
/** これより遠い人は、詰めない（m） */
const PRESS_FAR_M = 12;
/** 詰めた人が低く構えるのは、持っている人がこの近さまで来るとき（m）。だんだん浅くする */
const PRESS_LOW_M = [8, 12];
/** 持っている人とゴールの間へ、これだけ入った所を目指す（m） */
const PRESS_SIDE_M = 1.1;
/** 詰める・下がる間に、味方からあける間（m） */
const PRESS_APART_M = 1.6;
/** 行きたい所とのずれがこれより小さければ、左右への小さな踏み直しで待つ（m）。[その大きさの下限, ばらつき] */
const CHOP_FROM_M = 0.24;
const CHOP_M = [0.11, 0.1];
/** 1 回動いてから、次に動くまで（秒）。[下限, ばらつき] */
const CHOP_S = [0.1, 0.34];
/** 走ってきた人は、止まりきるこれだけ前（秒）に、これより速ければ（m/s）、止まらずに、そのまま寄る */
const PRESS_ROLL_S = 0.55;
const PRESS_ROLL_MPS = 2;
/** 寄る速さ（m/s）。[近くへ, 1.8m より遠くへ] */
const PRESS_MPS = [2.5, 3.2];
/** 運ぶ人がこれより近くを通る人は、横を抜かれる（m）。足を出せる近さ */
const BEAT_M = 2.05;

/** 相手がボールを足元に持っている間 */
export interface Hold {
  side: string;
  from: number;
  to: number;
  /** 持っている人の場所と、その人が攻めているゴールの z */
  x: Float32Array;
  z: Float32Array;
  goalZ: number;
  /** 持っている人が、運んで走り出す時刻（走らなければ Infinity） */
  go: number;
}

/**
 * 相手がボールを持っている間、近くの守る人は、持っている人とゴールの間へ詰め、間を残して止まり、相手の動きに
 * 合わせて細かく踏み直す。近づいて来られれば、下がりながら受ける。盤面で立つ所からは、決めた量より出ない。
 * 詰めた人と、その間（コマ）・構えの低さを返す。since = その時刻から先、動きも動作も無くなる（無ければ Infinity）
 */
export function press<P extends Nearby>(hold: Hold, n: number, people: readonly P[], pitch: { frames: number; leadIn: number; halfW: number; halfL: number }, low: { x: Float32Array; z: Float32Array }, since: (p: P) => number): Map<P, { from: number; to: number; low: number }> {
  const { frames, leadIn } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const [a, b] = [frameOf(hold.from), frameOf(hold.to)];
  const out = new Map<P, { from: number; to: number; low: number }>();
  const todo = people
    .filter((p) => p.side !== hold.side && p.shift && p.x !== hold.x)
    .map((p) => {
      let [near, at, soon] = [Infinity, a, b];
      for (let i = a; i <= b; i++) {
        const d = len(hold.x[i] - p.x[i], hold.z[i] - p.z[i]);
        if (d < near) [near, at] = [d, i];
        if (d < PRESS_FAR_M) soon = Math.min(soon, i);
      }
      return { p, near, at, soon: soon * DT - leadIn };
    })
    .filter((o) => o.near < PRESS_FAR_M)
    .sort((u, v) => u.near - v.near);
  for (const [k, { p, near, at, soon }] of todo.entries()) {
    const { dice, home } = p;
    const rank = Math.min(k, PRESS_M.length - 1);
    const still = since(p);
    const roll = frameOf(still - PRESS_ROLL_S);
    const runs = roll > 6 && len(p.x[roll] - p.x[roll - 6], p.z[roll] - p.z[roll - 6]) / (6 * DT) > PRESS_ROLL_MPS;
    const wait = 0.1 + 0.26 * dice(450 + n);
    const from = frameOf(Math.max(runs ? still - PRESS_ROLL_S : still + wait, soon + wait));
    let to = Math.min(b + 4, frames - 40);
    // 横を抜かれる人は、抜かれる前まで。そのあとは、足を出して追う（runPast・duel.ts）
    const [j0, j1] = [Math.max(a, at - 6), Math.min(b, at + 6)];
    const speed = len(hold.x[j1] - hold.x[j0], hold.z[j1] - hold.z[j0]) / (Math.max(1, j1 - j0) * DT);
    if (near < BEAT_M && at > a + 18 && at < b - 9 && speed > 2.2) to = Math.min(to, at - 54);
    // 2 人目からは、運び出すまで。そのあとは、いっしょに下がる（haul）
    if (k && hold.go < hold.to) to = Math.min(to, frameOf(hold.go + 0.2));
    if (to - from < 24) continue;
    mute(p, from, to);
    const [most, keep] = [PRESS_M[rank], PRESS_KEEP_M[rank]];
    const [ox, oz] = [new Float32Array(frames), new Float32Array(frames)];
    let [cx, cz] = [0, 0];
    let side = dice(455 + n) < 0.5 ? -1 : 1;
    /** いまの寄りが終わるコマ */
    let done = from;
    /** i から dur コマかけて (ex, ez) だけ動く。人やボールの道とぶつかるなら、小さくする。動けた割合を返す */
    const step = (i: number, dur: number, ex: number, ez: number): number => {
      const fits = (k: number): boolean => {
        for (let q = i; q < Math.min(frames, i + dur + 50); q += 5) {
          const w = glide((q - i) / dur) * k;
          const [x0, z0] = [p.x[q] + cx, p.z[q] + cz];
          const [x, z] = [x0 + ex * w, z0 + ez * w];
          if (Math.abs(x) > pitch.halfW || Math.abs(z) > pitch.halfL - 0.5) return false;
          const l = len(x - low.x[q], z - low.z[q]);
          if (l < CHASE_PATH_M && l < len(x0 - low.x[q], z0 - low.z[q])) return false;
          for (const o of people) {
            if (o === p) continue;
            const r = len(x - o.x[q], z - o.z[q]);
            if (r < (o.side === p.side ? PRESS_APART_M : APART_M) && r < len(x0 - o.x[q], z0 - o.z[q])) return false;
          }
        }
        return true;
      };
      const k = [1, 0.6, 0.3].find(fits) ?? 0;
      for (let q = i; k && q < frames; q++) {
        const w = glide((q - i) / dur) * k;
        ox[q] = cx + ex * w;
        oz[q] = cz + ez * w;
      }
      cx += ex * k;
      cz += ez * k;
      if (k) done = i + dur;
      return k;
    };
    for (let i = from, s = 0; i < to - 14; s++) {
      const luck = (k: number) => dice(5000 + n * 300 + s * 3 + k);
      /* 着くころに、持っている人がいる所を見て決める */
      const lasts = (far: number) => Math.round((0.36 + (far > 0.6 ? 0.06 : 0) + far / (PRESS_MPS[0] + (PRESS_MPS[1] - PRESS_MPS[0]) * smooth(far - 0.8))) * FPS);
      let [j, ex, ez, far] = [i + 34, 0, 0, 0];
      for (let again = 0; again < 2; again++) {
        j = Math.min(b, Math.max(i + 34, i + lasts(far)));
        const [hx, hz, bx, bz] = [hold.x[j], hold.z[j], home.x[j], home.z[j]];
        const g = len(hx, hold.goalZ - hz) || 1;
        const [tx, tz] = [hx - (hx / g) * PRESS_SIDE_M - bx, hz + ((hold.goalZ - hz) / g) * PRESS_SIDE_M - bz];
        const d = len(tx, tz) || 1;
        const reach = clamp(len(hx - bx, hz - bz) - keep, 0, most) / d;
        [ex, ez] = [bx + tx * reach - p.x[j] - cx, bz + tz * reach - p.z[j] - cz];
        // すでに、決めた量より出ている（追ったあとなど）
        if (len(p.x[j] + cx - bx, p.z[j] + cz - bz) > most + 0.4) ex = ez = 0;
        far = len(ex, ez);
      }
      const chop = far < CHOP_FROM_M;
      if (chop) {
        const [dx, dz] = [hold.x[j] - p.x[j] - cx, hold.z[j] - p.z[j] - cz];
        const l = len(dx, dz) || 1;
        // 行きたい側が決まっていれば、その側へ
        const lean = (ez * dx - ex * dz) / l;
        if (Math.abs(lean) > 0.06) side = Math.sign(lean);
        const m = ((CHOP_M[0] + CHOP_M[1] * luck(0)) * side) / l;
        [ex, ez] = [ex * 0.4 - dz * m, ez * 0.4 + dx * m];
        far = len(ex, ez);
        side = -side;
      }
      const dur = lasts(far);
      if (i + dur > frames - 30) break;
      const k = step(i, dur, ex, ez);
      // 大きく寄ったあとは、間をあけずに、もう一度見る
      i += (k ? dur : 0) + (k && far > 1 ? 4 : Math.max(4, Math.round((CHOP_S[0] + CHOP_S[1] * luck(1)) * FPS)));
    }
    // 蹴られたあとは、盤面で立つ所の方へ、戻りながらボールを追う
    const gone = Math.max(done, Math.max(b, to) + Math.round((0.28 + 0.3 * dice(456 + n)) * FPS));
    const [hx, hz] = [(p.x[gone] ?? 0) + cx - (home.x[gone] ?? 0), (p.z[gone] ?? 0) + cz - (home.z[gone] ?? 0)];
    const back = len(hx, hz);
    const dur = Math.round((0.55 + back / 1.7) * FPS);
    if (to >= b && back > 0.45 && gone + dur < frames - 30) step(gone, dur, -hx * 0.85, -hz * 0.85);
    for (let i = from; i < frames; i++) {
      p.x[i] += ox[i];
      p.z[i] += oz[i];
      p.shift!.x[i] += ox[i];
      p.shift!.z[i] += oz[i];
    }
    out.set(p, { from, to, low: (rank < 2 ? 1 : 0.6) * (1 - smooth((near - PRESS_LOW_M[0]) / (PRESS_LOW_M[1] - PRESS_LOW_M[0]))) });
  }
  return out;
}

/* ---------- 運ぶ人といっしょに動く人 ---------- */

/** 運ぶ人からこの近さの人が、いっしょに動く（m）。[ここから減らす, これより遠ければ動かない] */
const HAUL_FAR_M = [8.5, 13];
/** 運び出してから、動き出すまで（秒）。[下限, ばらつき] */
const HAUL_S = [0.26, 0.26];
/** 行きたい所とのずれがこれだけ溜まったら、動き出す（m） */
const HAUL_FROM_M = 0.5;
/** 動き出しと、止まるときの加速（m/s²） */
const HAUL_ACC = 5;
const HAUL_DOWN = 2.6;
/** 次の用へ戻る速さ（m/s） */
const HAUL_BACK_MPS = 2.2;
/** ほかの人から離れ始める間（m）。運ぶ人からは [味方, 守る人] */
const HAUL_APART_M = 1.7;
const HAUL_KEEP_M = [3.7, 2.1];
/** 守る人どうしは、もっと離れる（m）。壁で並んでいた人も、動き出したら、これだけ散る */
const FOE_APART_M = 2.4;
/** 味方：運ぶ人が、この先でこれより近くを通るなら、止まっていても、前もって道をあける（m） */
const HAUL_YIELD_M = 2.6;
/** 放したあとの、低い球の道から離しておく量（m） */
const HAUL_LANE_M = 1.25;
/** 味方：運ぶ道のりの、この割合だけ付いて行く。その限り（m。[下限, 上限]） */
const MATE_PART = 0.5;
const MATE_M = [1.6, 4];
/** 何回かに分けて走る。1 回の長さ（秒。[下限, ばらつき]）・そのうち走っている割合・速さの限り（m/s。[歩く, 小走り]） */
const MATE_BEAT_S = [1.5, 0.9];
const MATE_BUSY = [0.5, 0.35];
const MATE_MPS = [1.4, 3.4];
/** 運ぶ向きからの、走る向きの候補（度）。運ぶ道・人・球の道が空いている、なるべく同じ向きを選ぶ */
const MATE_TURNS = [0, 14, -14, 30, -30, 48, -48, 70, -70, 95, -95, 125, -125, 155, -155];
/** 選ぶときに空けたい間（m）。[運ぶ人, 運ぶ人のこれからの道, ほかの人, 球の道] */
const MATE_CLEAR_M = [3.3, 1.9, 2.3, 1.7];
/** 守る人は、もっと遠くにいても戻る（m）。[ここから減らす, これより遠ければ動かない] */
const FOE_FAR_M = [9.5, 16];
/** 運ぶ人が離れていって、付いていく強さがいちばん強かったときの、この割合を切ったら、そこに残る */
const FOE_LEFT = 0.4;
/** 守る人：盤面の置き場から戻ってよい量（m）・球からゴールの側へ残す間（m。[1 人目, 1 人ごとに足す]）・横へ絞る割合。いちばん近い人ほど、大きく寄せて埋める */
const FOE_M = [6.5, 5, 4];
const FOE_DEEP_M = [3, 0.9];
const FOE_NARROW = [0.62, 0.52, 0.45];
/** ゴールの側へ残す間の、この手前から、少しずつ下がり始める（m） */
const FOE_SOFT_M = 3;
/** 運ぶ人の、これだけ先の所に合わせて戻る（コマ）。抜かれる前から、下がり始める */
const FOE_LEAD = 54;
/** 速さの限り（m/s）。[まだ球よりゴールの側にいる, 抜かれて戻る] */
const FOE_MPS = [3.2, 5.2];
/** 着いて待っている間は、これだけ間をあけて（秒。[下限, ばらつき]）、左右へ小さく踏み直す（m。[下限, ばらつき]）。放してから、この時間まで（秒） */
const FOE_CHOP_S = [0.16, 0.55];
const FOE_CHOP_M = [0.17, 0.15];
const FOE_CHOP_LATE_S = 1.3;

/** 用の無い間（秒）と、いま立っている所の、置き場からのずれ（蹴った人は、蹴った所に残る） */
export interface Spare {
  since: number;
  until: number;
  x: number;
  z: number;
}

/**
 * 相手・味方がボールを運んで走っている間、まわりの人も走る。味方は、少し遅れて、同じ向きへ付いて行く。守る人は、
 * 運ぶ人とゴールの間へ、絞りながら戻る。どちらも、運ぶ人の道・ほかの人・放したあとの球の道をあける。
 * 次に用のある人は、間に合うように戻る。skip = 運ぶ人に足を出す・詰めている人
 */
export function haul<P extends Nearby>(run: Hold, n: number, people: readonly P[], pitch: Field, low: Low, spare: (p: P) => Spare, skip: (p: P) => boolean): { who: P; from: number; to: number }[] {
  const out: { who: P; from: number; to: number }[] = [];
  const { frames, leadIn, halfW, halfL } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const [a, b] = [frameOf(run.go), frameOf(run.to)];
  const [wayX, wayZ] = [run.x[b] - run.x[a], run.z[b] - run.z[a]];
  const way = len(wayX, wayZ);
  if (way < 2 || b - a < 24) return out;
  const lane: [number, number][] = [];
  for (let i = b; i < Math.min(frames, b + 72); i += 3) if (low.x[i] === low.x[i]) lane.push([low.x[i], low.z[i]]);
  const todo = people
    .filter((p) => p.shift && p.x !== run.x && !skip(p))
    .map((p) => {
      let near = Infinity;
      for (let i = a; i <= b; i += 3) near = Math.min(near, len(run.x[i] - p.x[i], run.z[i] - p.z[i]));
      return { p, near };
    })
    // すぐ横を抜かれる人は、足を出して追う（runPast・duel.ts）
    .filter((o) => (o.p.side === run.side ? o.near < HAUL_FAR_M[1] : o.near < FOE_FAR_M[1] && o.near > BEAT_M))
    .sort((u, v) => u.near - v.near);
  let foes = 0;
  const short = (x: number, z: number, m: number) => Math.max(0, 1 - len(x, z) / m);
  for (const { p, near } of todo) {
    const { dice } = p;
    const { since, until, x: sx, z: sz } = spare(p);
    const from = Math.max(a + Math.round((HAUL_S[0] + HAUL_S[1] * dice(500 + n)) * FPS), frameOf(since));
    const stop = until < Infinity ? frameOf(until) : Infinity;
    const mate = p.side === run.side;
    const k = mate ? 0 : foes++;
    if (Math.min(stop - 36, b, frames - 40) - from < 24) continue;
    /** i のコマで行きたい所（いまの置き場からのずれ。x・z は、いまのずれ）と、そのときの速さの限り */
    let aim: (i: number, x: number, z: number) => [number, number];
    /** 運ぶ人に道をあけた分（元へは戻らない） */
    const gave = [0, 0];
    let top = MATE_MPS[1];
    if (mate) {
      const most = clamp(way * MATE_PART, MATE_M[0], MATE_M[1]) * (0.72 + 0.28 * dice(505 + n)) * (1 - smooth((near - HAUL_FAR_M[0]) / (HAUL_FAR_M[1] - HAUL_FAR_M[0])));
      if (most < 0.7) continue;
      const beats = Math.max(1, Math.round((b - a) / ((MATE_BEAT_S[0] + MATE_BEAT_S[1] * dice(515 + n)) * FPS)));
      /** その回に走る所まで、運ぶ人が来ているコマ */
      const endOf = (i: number) => a + Math.round((Math.min(beats, Math.floor(((i - a) / (b - a)) * beats) + 1) * (b - a)) / beats);
      const busy = ((b - a) / beats) * DT * (MATE_BUSY[0] + MATE_BUSY[1] * dice(520 + n));
      const own = (dice(510 + n) - 0.5) * 24;
      let [least, c, s] = [Infinity, 0, 0];
      for (const turn of MATE_TURNS) {
        const [c1, s1] = [(Math.cos((turn + own) * DEG) * most) / way, (Math.sin((turn + own) * DEG) * most) / way];
        let cost = Math.abs(turn + own) / 36;
        let [qx, qz] = [0, 0];
        for (let i = from + 12; i < Math.min(b + 50, frames) && cost < least; i += 12) {
          const j = endOf(Math.min(i, b));
          const [dx, dz] = [run.x[j] - run.x[a], run.z[j] - run.z[a]];
          const [gx, gz] = [dx * c1 + dz * s1 - qx, dz * c1 - dx * s1 - qz];
          const step = Math.min(1, (2.2 * 12 * DT) / (len(gx, gz) || 1));
          [qx, qz] = [qx + gx * step, qz + gz * step];
          const [x, z] = [p.x[i] + sx + qx, p.z[i] + sz + qz];
          const now = Math.min(i, b);
          cost += short(x - run.x[now], z - run.z[now], MATE_CLEAR_M[0]) * 1.4;
          let on = 0;
          for (let k = now; k <= Math.min(b, now + 60); k += 6) on = Math.max(on, short(x - run.x[k], z - run.z[k], MATE_CLEAR_M[1]));
          for (const [lx, lz] of i > b - 30 ? lane : []) on = Math.max(on, short(x - lx, z - lz, MATE_CLEAR_M[3]));
          for (const o of people) if (o !== p && o.x !== run.x) cost += short(x - o.x[i], z - o.z[i], MATE_CLEAR_M[2]) * 0.8;
          cost += on * 1.4 + (Math.abs(x) > halfW - 0.5 || Math.abs(z) > halfL - 0.8 ? 0.6 : 0);
        }
        if (cost < least) [least, c, s] = [cost, c1, s1];
      }
      let was = -1;
      aim = (i, x, z) => {
        const j = endOf(Math.min(i, b));
        const [dx, dz] = [run.x[j] - run.x[a], run.z[j] - run.z[a]];
        const to: [number, number] = [dx * c + dz * s + gave[0], dz * c - dx * s + gave[1]];
        if (j !== was) top = clamp(len(to[0] - x, to[1] - z) / busy, MATE_MPS[0], MATE_MPS[1]);
        was = j;
        return to;
      };
    } else {
      const deep = FOE_DEEP_M[0] + FOE_DEEP_M[1] * k;
      const rank = Math.min(k, FOE_M.length - 1);
      const own = Math.sign(run.goalZ);
      /** 運ぶ人が j のコマの所にいるとき、i のコマの置き場から動きたい量 */
      const spot = (i: number, j: number): [number, number] => {
        const [cx, cz] = [run.x[j], run.z[j]];
        const g = len(cx, run.goalZ - cz) || 1;
        const [gx, gz] = [-cx / g, (run.goalZ - cz) / g];
        const [rx, rz] = [p.x[i] + sx - cx, p.z[i] + sz - cz];
        const [d, e] = [rx * gx + rz * gz, rx * gz - rz * gx];
        const u = clamp((deep - d) / FOE_SOFT_M, -1, 1);
        const down = u < 1 ? (FOE_SOFT_M * (1 + u) ** 2) / 4 : deep - d;
        const [d1, e1] = [Math.min(d + down, Math.max(d, g - 2.5)), e * (1 - FOE_NARROW[rank])];
        return [gx * (d1 - d) + gz * (e1 - e), gz * (d1 - d) - gx * (e1 - e)];
      };
      /** 前へ出てよい量。運び終わりの所で、置き場より前に立ちたい人だけ */
      const ahead = Math.min(0, spot(b, b)[1] * own);
      let most = 0;
      let held: [number, number] = [0, 0];
      aim = (i, x, z) => {
        const j = Math.min(i, b);
        const on = 1 - smooth((len(run.x[j] - p.x[i] - sx - x, run.z[j] - p.z[i] - sz - z) - FOE_FAR_M[0]) / (FOE_FAR_M[1] - FOE_FAR_M[0]));
        most = Math.max(most, on);
        // 通り過ぎて離れていったら、戻った所に残る（置き場へ引き返さない）
        if (on < most * FOE_LEFT) return held;
        const [tx, tz] = spot(i, Math.min(i + FOE_LEAD, b));
        const l = len(tx, tz) || 1;
        const w = (Math.min(l, FOE_M[rank]) / l) * most;
        held = [tx * w, own * Math.max(tz * w * own, ahead || Math.max(0, z * own))];
        return held;
      };
    }
    mute(p, from, Math.min(stop, b + 45));
    const [ox, oz] = [new Float32Array(frames), new Float32Array(frames)];
    let [x, z, vx, vz] = [0, 0, 0, 0];
    let [tx, tz] = [0, 0];
    let going = false;
    /** 待っている間の踏み直し：ずれ・向き・何回目か・次に踏むコマ */
    const chop = [0, 0];
    let [side, chops, next] = [dice(560 + n) < 0.5 ? -1 : 1, 0, Infinity];
    const last = Math.min(b + Math.round(FOE_CHOP_LATE_S * FPS), stop - 45, frames - 60);
    for (let i = from; i < frames; i++) {
      const [hx, hz] = [p.x[i] + sx, p.z[i] + sz];
      const [px, pz] = [hx + x, hz + z];
      /** 自分の線を走り出したあと。よけずに、描いた線へ戻る（ほかの人との間は、makeWay が見る） */
      const own = i >= stop;
      // 戻る所は、描いた所（前に別の人と並んで走ったときのずれが、残っていることがある）
      const [bx, bz] = stop < Infinity ? [p.home.x[i] - p.x[i], p.home.z[i] - p.z[i]] : [0, 0];
      if (own) [tx, tz] = [bx, bz];
      else if ((i - from) % 3 === 0) {
        [tx, tz] = stop - i < (0.5 + len(x - bx, z - bz) / HAUL_BACK_MPS) * FPS ? [bx, bz] : aim(i, x - chop[0], z - chop[1]);
        [tx, tz] = [tx + chop[0], tz + chop[1]];
        if (!mate && i < b) {
          let [gx, gz] = [0, 0];
          for (const o of people) {
            if (o === p || o.side !== p.side) continue;
            const [ex, ez] = [hx + tx - o.x[i], hz + tz - o.z[i]];
            const l = len(ex, ez);
            if (l < FOE_APART_M && l > 1e-3) [gx, gz] = [gx + (ex / l) * (FOE_APART_M - l), gz + (ez / l) * (FOE_APART_M - l)];
          }
          [tx, tz] = [tx + gx, tz + gz];
        }
        // 放したあとの球の道には、立たない
        for (const [lx, lz] of lane) {
          const [ex, ez] = [hx + tx - lx, hz + tz - lz];
          const l = len(ex, ez);
          if (l < HAUL_LANE_M && l > 1e-3 && l < len(hx - lx, hz - lz)) [tx, tz] = [tx + (ex / l) * (HAUL_LANE_M - l), tz + (ez / l) * (HAUL_LANE_M - l)];
        }
        tx = clamp(hx + tx, -halfW + 0.6, halfW - 0.6) - hx;
        tz = clamp(hz + tz, -halfL + 1, halfL - 1) - hz;
      }
      const [dx, dz] = [tx - x, tz - z];
      const d = len(dx, dz);
      const v = len(vx, vz);
      // 運ぶ人が、この先でいちばん近くを通る所
      let [near, nx, nz] = [Infinity, 0, 0];
      for (let k = 0; mate && !own && i < b && k <= 48; k += 8) {
        const j = Math.min(b, i + k);
        const [ex, ez] = [px - run.x[j], pz - run.z[j]];
        const l = len(ex, ez) || 1e-3;
        if (l < near) [near, nx, nz] = [l, ex / l, ez / l];
      }
      const was = going;
      going = near < HAUL_YIELD_M || (going ? d > 0.08 || v > 0.25 : d > (own ? 0.08 : HAUL_FROM_M));
      if (!mate && !own && !going) {
        const luck = (k: number) => dice(9000 + n * 80 + chops * 2 + k);
        if (was || next === Infinity) next = i + Math.round((FOE_CHOP_S[0] + FOE_CHOP_S[1] * luck(0)) * FPS);
        if (i >= next && i < last) {
          const j = Math.min(i, b);
          const [ex, ez] = [run.x[j] - px, run.z[j] - pz];
          const m = ((FOE_CHOP_M[0] + FOE_CHOP_M[1] * luck(1)) * side) / (len(ex, ez) || 1);
          [chop[0], chop[1]] = [-ez * m, ex * m];
          [tx, tz] = [x + chop[0], z + chop[1]];
          side = -side;
          chops++;
          going = true;
        }
      }
      if (!going && v < 0.02 && (own || (i > (mate ? b : last) && stop === Infinity))) {
        ox.fill(x, i);
        oz.fill(z, i);
        break;
      }
      if (!mate) top = FOE_MPS[(run.x[Math.min(i, b)] - px) * -px + (run.z[Math.min(i, b)] - pz) * (run.goalZ - pz) > 0 ? 1 : 0];
      if (own) top = Math.min(top, HAUL_BACK_MPS);
      const want = going ? Math.min(top, Math.sqrt(2 * HAUL_DOWN * d)) : 0;
      let [wx, wz] = d > 1e-6 ? [(dx / d) * want, (dz / d) * want] : [0, 0];
      if (going && !own) {
        const shy = (qx: number, qz: number, m: number) => {
          const [ex, ez] = [px - qx, pz - qz];
          const l = len(ex, ez);
          if (l >= m || l < 1e-3) return;
          const f = ((m - l) * 2.4) / l;
          [wx, wz] = [wx + ex * f, wz + ez * f];
        };
        for (const o of people) if (o !== p && o.x !== run.x) shy(o.x[i], o.z[i], !mate && o.side === p.side ? FOE_APART_M : HAUL_APART_M);
        const j = Math.min(b, i + 14);
        if (i < b + 20) shy(run.x[j], run.z[j], HAUL_KEEP_M[mate ? 0 : 1]);
        if (near < HAUL_YIELD_M) {
          const push = (HAUL_YIELD_M - near) * 2.4;
          [wx, wz] = [wx + nx * push, wz + nz * push];
          const over = (x - tx) * nx + (z - tz) * nz;
          if (over > 0) {
            [tx, tz] = [tx + nx * over, tz + nz * over];
            [gave[0], gave[1]] = [gave[0] + nx * over, gave[1] + nz * over];
          }
        }
      }
      const [ex, ez] = [wx - vx, wz - vz];
      const f = Math.min(1, (HAUL_ACC * DT) / (len(ex, ez) || 1));
      [vx, vz] = [vx + ex * f, vz + ez * f];
      [x, z] = [x + vx * DT, z + vz * DT];
      [ox[i], oz[i]] = [x, z];
    }
    for (let i = from; i < frames; i++) {
      p.x[i] += ox[i];
      p.z[i] += oz[i];
      p.shift!.x[i] += ox[i];
      p.shift!.z[i] += oz[i];
    }
    out.push({ who: p, from, to: b });
  }
  return out;
}

/* ---------- 頭の上を抜かれた壁 ---------- */

/** 振り向いて、球の行った方（goal）へ、far（m）だけ走る。k = 並んだ順（走る先を、少しずつ散らす） */
export function runBack<P extends Nearby>(p: P, people: readonly P[], pitch: Field, low: Low, from: number, far: number, goal: { x: number; z: number }, k: number): void {
  if (!p.shift) return;
  const [dx, dz] = [goal.x - p.x[from], goal.z - p.z[from]];
  const l = len(dx, dz) || 1;
  const turn = ((k % 3) - 1) * 14 * DEG;
  const [ux, uz] = [(dx * Math.cos(turn) + dz * Math.sin(turn)) / l, (dz * Math.cos(turn) - dx * Math.sin(turn)) / l];
  const dur = Math.round((0.5 + far / 3) * FPS);
  if (from + dur < pitch.frames - 30) slide(p, people, pitch, low, from, dur, ux * far, uz * far, [1, 0.8, 0.6]);
}

/* ---------- キーパーに捕られた相手 ---------- */

/** 捕ったキーパーの、これより近くに残った相手は離れる（m）。離れる道のり（m。[少なくとも, 人ごとに足す分]）と速さ（m/秒） */
const LEFT_NEAR_M = 4.6;
const LEFT_M = [4.4, 2.2];
const LEFT_MPS = 2.8;
/** まっすぐ戻る向きから、この順に、それた向きを試す（度。+ はキーパーから離れる側） */
const LEFT_TURN = [12, 32, -10, 54, -34, 76];
/** そのとき、すり抜けてよい、ほかの人との間（m。広い方から試す）と、キーパーが出す球の道との間（m） */
const LEFT_APART_M = [0.8, 0.6];
const LEFT_PATH_M = 0.7;

/**
 * 捕ったキーパー（gk）のそばに残った相手は、背を向けて、自分の陣（z の up の側）へ小走りで戻る。戻る人を返す。
 * off = その人が立っている所の、x・z からのずれ（跳んだ人は、着いた所に残っている）。since = 動き出せるコマ（用があるなら Infinity）
 */
export function backOff<P extends Nearby>(gk: P, up: number, people: readonly P[], pitch: Field, low: Low, off: (p: P) => { x: number; z: number }, since: (p: P) => number): P[] {
  const { frames, halfW, halfL } = pitch;
  const gone: P[] = [];
  const spots = people.map((p) => ({ p, ...off(p) }));
  const g = spots.find((s) => s.p === gk)!;
  for (const { p, x: ox, z: oz } of spots) {
    const from = since(p);
    if (!p.shift || p.side === gk.side || from > frames - 60) continue;
    const dx = p.x[from] + ox - gk.x[from] - g.x;
    if (len(dx, p.z[from] + oz - gk.z[from] - g.z) > LEFT_NEAR_M) continue;
    const far = LEFT_M[0] + LEFT_M[1] * p.dice(570);
    const dur = Math.round((far / LEFT_MPS + 0.45) * FPS);
    /** その向きへ離れる間、ほかの人・低い球・線の外と、ぶつからないか */
    const fits = (apart: number, ux: number, uz: number): boolean => {
      for (let q = from; q < Math.min(frames, from + dur + 40); q += 5) {
        const w = glide((q - from) / dur) * far;
        const [sx, sz] = [p.x[q] + ox, p.z[q] + oz];
        const [x, z] = [sx + ux * w, sz + uz * w];
        if (Math.abs(x) > halfW - 0.5 || Math.abs(z) > halfL) return false;
        const l = len(x - low.x[q], z - low.z[q]);
        if (l < LEFT_PATH_M && l < len(sx - low.x[q], sz - low.z[q])) return false;
        for (const o of spots) {
          if (o.p === p) continue;
          const [tx, tz] = [o.p.x[q] + o.x, o.p.z[q] + o.z];
          const r = len(x - tx, z - tz);
          if (r < apart && r < len(sx - tx, sz - tz)) return false;
        }
      }
      return true;
    };
    const ways = LEFT_TURN.map((deg) => [Math.sin(deg * DEG) * (dx < 0 ? -1 : 1), Math.cos(deg * DEG) * up]);
    const way = LEFT_APART_M.map((apart) => ways.find(([ux, uz]) => fits(apart, ux, uz))).find(Boolean);
    if (!way) continue;
    mute(p, from, from + dur);
    push(p, from, way[0] * far, way[1] * far, (i) => glide((i - from) / dur));
    gone.push(p);
  }
  return gone;
}

/* ---------- 運ぶ人に抜かれる人 ---------- */

/** 足を出せる近さで横を通られる人（m） */
const POKE_NEAR_M = 1.95;
/** 運ぶ人が真横へ来るより、どれだけ前に足を出すか（m） */
const POKE_AHEAD_M = 1.15;

/** 運ぶ人が来る前に、下がりながら待つ：下がる量（m。大きい方から試す）と、運ぶ人の速さに対する割合 */
const BACK_M = [1.9, 1.5, 1.1, 0.7];
const BACK_PACE = 0.6;
/** そのときの、盤面の置き場からの限り（m）と、通り道との間（m。出した足が、運ぶ人の脚に当たらない遠さ） */
const BACK_STRAY_M = 2.2;
const BACK_ASIDE_M = 1.26;
/** 体のすぐ横を通られる人は、来る前に、これだけ離れるまで横へずれる（m）。その時間（秒。長い方から試す） */
const GIVE_M = 1.12;
const GIVE_S = [0.78, 0.62, 0.48, 0.36];
const MATE_GIVE_M = 1.35;
/** 運ぶ人がこれより近くを通るときだけ、動く（m） */
const PAST_M = 4.6;

export interface RunPast {
  side: string;
  /** ボールを運んで走っている間 */
  from: number;
  to: number;
  /** まわりの人に、運んで来ると分かる時刻（その人へのパスが出たあと） */
  seen: number;
  x: Float32Array;
  z: Float32Array;
}

/**
 * 運ぶ人が横を通るときの、立つ所：相手は、下がりながら待ち、横へずれる。味方は、通り道をあける。
 * 足を出す・追うのは、運ぶ人の足の運びが決まってから（duel.ts）。寄る分は x・z に足し込む。
 * low = 体に当たる高さを、蹴られた球が通っている間の、球の居場所（そうでない間は NaN）
 * still = その時刻から先、動きも動作も無いか
 */
export function runPast<P extends Nearby>(run: RunPast, people: readonly P[], pitch: { frames: number; leadIn: number; halfW: number; halfL: number }, low: { x: Float32Array; z: Float32Array }, still: (p: P, from: number) => boolean): void {
  const { frames, leadIn } = pitch;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const [a, b] = [frameOf(run.from), frameOf(run.to)];
  /** 運ぶ人といちばん近づくときの、間とコマ・運ぶ人の速さと向き・通り道からこの人への向き。横を通られないなら null */
  const meet = (p: P) => {
    let near = Infinity;
    let at = -1;
    for (let i = a; i <= b; i++) {
      const d = len(run.x[i] - p.x[i], run.z[i] - p.z[i]);
      if (d < near) [near, at] = [d, i];
    }
    if (near > PAST_M || at < a + 18 || at > b - 9) return null;
    const [i0, i1] = [Math.max(a, at - 6), Math.min(b, at + 6)];
    const speed = len(run.x[i1] - run.x[i0], run.z[i1] - run.z[i0]) / ((i1 - i0) * DT);
    if (speed < 2.2) return null;
    const [ux, uz] = [(run.x[i1] - run.x[i0]) / (speed * (i1 - i0) * DT), (run.z[i1] - run.z[i0]) / (speed * (i1 - i0) * DT)];
    return { near, at, speed, ux, uz, nx: (p.x[at] - run.x[at]) / near, nz: (p.z[at] - run.z[at]) / near };
  };
  const order = people
    .map((p) => ({ p, m: p.shift && p.x !== run.x ? meet(p) : null }))
    .filter((o) => o.m)
    .sort((u, v) => u.m!.at - v.m!.at);
  for (const { p } of order) {
    if (!p.shift) continue;
    let m = meet(p);
    if (!m) continue;
    /** 味方は、通り道をあけるだけ（足は出さない・追わない） */
    const mate = p.side === run.side;
    /* 正面で受ける人は、運ぶ人より遅い速さで下がりながら待つ。通り道の上に立っているなら、斜めに下がって横へ誘う */
    if (!mate && m.near < POKE_NEAR_M) {
      const aside = Math.max(0, BACK_ASIDE_M - m.near);
      for (const far of BACK_M) {
        const stop = m.at * DT - leadIn + (far - POKE_AHEAD_M) / m.speed - 0.13;
        const top = BACK_PACE * m.speed;
        const dur = Math.round(Math.max(len(far, aside) / (top * (1 - EASE)), Math.sqrt(len(far, aside) / HASTE)) * FPS);
        const from = frameOf(stop) - dur;
        const [ex, ez] = [m.ux * far + m.nx * aside, m.uz * far + m.nz * aside];
        if (from < frameOf(run.seen) || from < 6 || !still(p, from * DT - leadIn) || within(p, from, ex, ez, BACK_STRAY_M) < 1) continue;
        if (slide(p, people, pitch, low, from, dur, ex, ez, [1], run.x)) break;
      }
      m = meet(p);
      if (!m) continue;
    }
    const { near, at, nx, nz } = m;
    const pass = at * DT - leadIn;
    const back = (mate ? MATE_GIVE_M : GIVE_M) - near;
    if (back > 0.05 && near > 0.04) {
      const time = GIVE_S.find((s) => still(p, pass - 0.1 - s));
      const f1 = frameOf(pass - 0.1);
      const f0 = time ? frameOf(pass - 0.1 - time) : f1;
      // 間に合う分だけ。残りは、すれ違うときによける（motionPlan.ts の makeWay）
      const move = Math.min(back, HASTE * 1.4 * ((f1 - f0) * DT) ** 2);
      const free = people.every((o) => o === p || o.x === run.x || [f1, frameOf(pass + 0.3)].every((i) => len(p.x[i] + nx * move - o.x[i], p.z[i] + nz * move - o.z[i]) > APART_M));
      if (free && f1 - f0 > 15) push(p, f0, nx * move, nz * move, (i) => glide((i - f0) / (f1 - f0)));
    }
  }
}
