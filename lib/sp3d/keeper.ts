/**
 * キーパーの動き（正本は specs/sp3d-models.md §18-9）。three.js にも盤面の形にも依存しない。
 *
 *   - 立つ所：球とゴールを結ぶ線（両ポストへの角度の真ん中の線）の上へ、球を向いたまま動き続ける。打たれる前に止まる
 *   - 打たれる瞬間：小さく浮いて、両足で着く（gk_split）
 *   - 入るシュート：届かないように見える動きを、球の高さと横の離れ・残りの時間から選ぶ。動きの体の形をコマごとに読み、
 *     ゴールの面に写したときの、伸ばした手の先と球のすき間が 0.27m より空く組み合わせ（動き・横へ動く量・球の高さ・横への歩数）を探す。
 *     いちばん近いのは、いつも手の先。球が通るころ、腕を球の通る所へ向ける（aimArms）。踏み切って跳ぶのがふつうで、
 *     その場で崩れるだけの形（gk_fall）は、体のすぐ横の低い球か、時間が無いときだけ。転がる球は、低い跳び（gk_low）が、少し間に合わない
 *     （ゆっくりなら、見えるのが遅れた形に。球の上を跳び越えない）
 *   - すぐ前から打たれたとき：足を横へすべらせて、低く面を作る（gk_block）
 * どれも時刻だけで決まる（再生バーでどこへ飛んでも同じ）。
 */
import { ALL_JOINTS, qAxis, qInvMul, qMul, qRot, solveFK } from "./body";
import type { BystanderInput } from "./bystander";
import type { InfoClip } from "./clipInfo";
import { JOINT_COUNT, jointIndex } from "./rig";

const FPS = 60;
const DT = 1 / FPS;
const BALL_R = 0.11;

/** 盤面の置き場から離れてよい量（m）。1 本目が蹴られてからは、これだけかけて（秒）、これだけ増やす（m） */
const FAR_MAX = 1.8;
const ROAM = [2.5, 1.2];
/** 立つ所を追う速さ・加速の限り（m/s・m/s²）と、追う強さ（1/秒） */
const FOLLOW_MPS = 2.5;
const FOLLOW_ACC = 8;
const FOLLOW_W = 5.4;
/** 1 本目が蹴られるまでは、盤面の置き場にいる。そのあと、これだけかけて線の上へ移り始める（秒） */
const JOIN_LINE_S = 0.8;
/** 味方どうしのパスの間に、着く所へ目当てを移す時間（秒）。[蹴られてから, かける時間] */
const READ_S = [0.12, 0.4];
/** 打たれる、これだけ前から、打つ所に合わせて立ち（秒）、これだけ前に止まる */
const SHOT_READ_S = [1.35, 0.75];
export const SET_STILL_S = 0.27;
const SET_SLOW_S = 0.35;
/** ゴールの柱から離れる（m） */
const POST_M = 0.6;
/** 球がこれだけ横（ゴールの奥行きに対する割合）なら、クロスの構え：近いポストの方へ寄る割合 */
const WIDE = [0.75, 1.7];
const CROSS_SPOT = 0.33;
const CROSS_OUT_M = 1.7;
/** 入るシュートの道から、少なくともこれだけ横に立つ（m）。[近くから, 遠くから]。球が長く飛ぶほど、広く（本当に跳んでも、届かない所） */
const BEAT_M = [1.25, 2.4];
/** 上の 2 つの間を決める、飛ぶ時間（秒）。[近い, 遠い] */
const BEAT_S = [0.3, 0.9];
/** とても長く飛ぶ球（見てから動いて構える）の道からは、これだけ（m）。広くとると、球から離れて歩いて見える */
const LOB_BEAT_M = 2.2;
/** 高さを選べない球からは、さらにこれだけ（m） */
const FIXED_M = 0.2;
/** 置き場から離れられる量が足りなくても、道からこれだけは離れたい（m） */
const CLEAR_M = 1.25;
/** とても長く飛んで入る球を待つ所の、ゴールの線からの間（m） */
const BACK_M = 0.9;
/**
 * 斜めから入る球は、横を抜けたあと、ゴールの線までに、逆の側へ流れる。体の後ろを抜けて見えないように、線を越える所から、
 * これだけ逆の側に立つ（m。[少なくとも, 跳んで横へ動く分]）。足りない 1m ごとの選びたくなさは BEHIND
 */
const INSIDE_M = [0.3, 0.9];
const BEHIND = 4;
/** 球のコースを外して立つ所の選びたくなさ：打つ所に合った立ち位置から 1m 離れるごとと、ゴールの、球と反対の側の半分へ 1m 入るごと。小さいと、打たれる前に球から離れていき、近い側を空けて見える */
const OFF_SPOT = 0.8;
const FAR_HALF = 2;
/** 待つ所の候補：ふつうに立つ所の、ゴールの線からの間に対する割合。いちばん近くて LINE_M */
const NEARER = [1, 0.75, 0.55, 0.4];
const LINE_M = 0.6;
/** 目当てまでのうち、打たれるまでに動ける割合：[近いとき, 遠いとき]・その間の、目当てまで（m）・目当てを決めてから止まるまでに要る間（秒） */
const REACHED = [0.95, 0.6];
const REACHED_M = [0.6, 2.1];
const REACHED_S = 1.08;
/** 捕るシュートの道から、これより離れて立たない（m） */
const HOLD_M = 0.22;

const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};

/** キーパーのゴールへ来るシュート：打たれた時刻・打つ所・ゴールの線での所・入るか・線まで飛ぶ時間 */
export interface ShotSeen {
  t: number;
  fx: number;
  fz: number;
  tx: number;
  tz: number;
  goal: boolean;
  fly: number;
  /** 高さを選べない球（転がる球など） */
  fixed: boolean;
  /** 止まって構える時刻。長く飛ぶ球なら、打たれたあとも動いてから構える */
  set: number;
}

/** 止まって構えるのは、打たれる瞬間。長く飛ぶ球（秒）だけは、見てから動いて、来るこれだけ前（秒） */
const SET_LONG_S = 2;
const SET_AHEAD_S = 1.2;
/** とても長く飛ぶ球を待つ間は、前へ小さく出ては戻る。[1 回の長さ（秒）, 出る量（m）, 構える前に終える（秒）]。1 回に足りない間なら、短い分だけ小さく */
const WAIT_STEP = [1.3, 0.6, 0.55];
/** 飛ぶ時間に合わせた、球の道からの離れ（m） */
export const beatOf = (s: ShotSeen): number => (s.set > s.t ? LOB_BEAT_M : BEAT_M[0] + (BEAT_M[1] - BEAT_M[0]) * clamp((s.fly - BEAT_S[0]) / (BEAT_S[1] - BEAT_S[0]), 0, 1)) + (s.fixed && s.fly > BLOCK_FLY_S ? FIXED_M : 0);
export const setTime = (start: number, fly: number): number => start + (fly > SET_LONG_S ? fly - SET_AHEAD_S : 0);

/** 立つ所の直し（盤面の場所からのずれ。m） */
export function guardLine(q: BystanderInput): { x: Float32Array; z: Float32Array } {
  const { frames: n, ballX, ballZ, leadIn } = q;
  const gz = q.goal!;
  const { halfW: R, shots } = q.keep!;
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const out = Math.sign(q.z - gz) || -Math.sign(gz) || 1;
  /** ゴールから出ている量は、盤面のとおり */
  const far = clamp(len(q.x, q.z - gz), 0.9, 6);
  const first = q.kicks[0]?.t ?? Infinity;
  /** (bx, bz) に球がある時に、立ちたい所。cross = クロスに構える割合 */
  const spot = (bx: number, bz: number, cross: number): [number, number] => {
    const dz = (bz - gz) * out;
    const [n1, n2] = [len(bx - R, dz), len(bx + R, dz)];
    const mid = R - (2 * R * n1) / (n1 + n2 || 1);
    const l = len(bx - mid, dz) || 1;
    let px = mid + ((bx - mid) / l) * far;
    let pz = Math.max(0.5, (dz / l) * far);
    const wide = cross * smooth((Math.abs(bx) / Math.max(1, dz) - WIDE[0]) / (WIDE[1] - WIDE[0])) * smooth((Math.abs(bx) - R - 2) / 6);
    px += (Math.sign(bx) * R * CROSS_SPOT - px) * wide;
    pz += (Math.min(far, CROSS_OUT_M) - pz) * wide;
    const side = R - POST_M * smooth((1.6 - pz) / 0.8);
    return [clamp(px, -side, side) - q.x, gz + out * pz - q.z];
  };
  /** 打たれる瞬間に立つ所。入る球なら、少し外した所（読みが外れた形）で、いまいる所 (cx, cz) に近い側。捕る球なら、道の上 */
  const setAt = (s: ShotSeen, t: number, cx: number, cz: number): [number, number] => {
    let [px, pz] = spot(s.fx, s.fz, 0);
    // とても長く飛ぶ球は、上から急に落ちてくる。前にいると頭の上をはるかに越えるので、線の前まで下がる
    if (s.goal && s.set > s.t && (gz + out * BACK_M - q.z - pz) * out < 0) pz = gz + out * BACK_M - q.z;
    const l = len(s.tx - s.fx, s.tz - s.fz) || 1;
    const [ux, uz] = [(s.tx - s.fx) / l, (s.tz - s.fz) / l];
    // 球の道から、横へどれだけ離れているか（道の左を + に）
    const off = (q.x + px - s.fx) * uz - (q.z + pz - s.fz) * ux;
    const least = beatOf(s);
    const now = (q.x + cx - s.fx) * uz - (q.z + cz - s.fz) * ux;
    const quick = clamp((s.set - SET_STILL_S - t) / REACHED_S, 0, 1) ** 1.5;
    /** 道の side の側の、(x, z) を目当てにする（置き場から離れられる所まで）。bad = 打たれるときに着いている所の、選びたくなさ */
    const stand = (x: number, z: number, side: number) => {
      const v = cut([x - q.x, z - q.z], s.set);
      if ((q.z + v[1] - gz) * out < LINE_M) v[1] = gz + out * LINE_M - q.z;
      const d = len(v[0] - cx, v[1] - cz);
      const w = quick * (REACHED[0] + (REACHED[1] - REACHED[0]) * clamp((d - REACHED_M[0]) / (REACHED_M[1] - REACHED_M[0]), 0, 1));
      const [kx, kz] = [q.x + cx + (v[0] - cx) * w, q.z + cz + (v[1] - cz) * w];
      const clear = ((kx - s.fx) * uz - (kz - s.fz) * ux) * side;
      const behind = Math.max(0, INSIDE_M[0] + INSIDE_M[1] * Math.abs(uz) - (kx - s.tx) * side * Math.sign(uz));
      const bad = Math.max(0, CLEAR_M - clear) * 6 + Math.max(0, least - clear) + Math.max(0, Math.abs(kx) - R) * 3 + behind * BEHIND + Math.abs(side * least - now * 0.6 - off * 0.4) * 0.5 + len(v[0] - px, v[1] - pz) * OFF_SPOT + Math.max(0, -kx * Math.sign(s.fx) - 0.1) * smooth((Math.abs(s.fx) - 0.8) / 1.5) * FAR_HALF;
      return { v, behind, bad };
    };
    if (s.goal && (Math.abs(off) < least || stand(q.x + px, q.z + pz, Math.sign(off)).behind > 0)) {
      // 右と左の、置き場から離れてよい所まで動いて、道からよく離れられる方。同じくらいなら、いまいる所に近い側
      const deep = (pz + q.z - gz) * out;
      const all = [-1, 1].flatMap((side) => [
        stand(q.x + px + (side * least - off) * uz, q.z + pz - (side * least - off) * ux, side),
        // 線へ寄りながら、線に沿って横へずれた所
        ...NEARER.flatMap((k) =>
          [CLEAR_M, (CLEAR_M + least) / 2, least].map((away) => {
            const z = gz + out * Math.max(Math.min(LINE_M, deep), deep * k);
            return stand(s.fx + ((z - s.fz) * ux + side * away) / uz, z, side);
          }),
        ),
      ]);
      return all.reduce((a, b) => (b.bad < a.bad ? b : a)).v;
    }
    const to = s.goal ? off : clamp(off, -HOLD_M, HOLD_M);
    px += (to - off) * uz;
    pz -= (to - off) * ux;
    return [px, pz];
  };
  const spots = new Map<ShotSeen, [number, number]>();
  const cut = (v: [number, number], t: number): [number, number] => {
    const d = len(v[0], v[1]);
    const more = FAR_MAX - 1.2 + ROAM[1] * smooth((t - first) / ROAM[0]);
    const k = d > 1e-6 ? Math.min(d, 1.2 + more * Math.tanh(Math.max(0, d - 1.2) / more)) / d : 1;
    return [v[0] * (d > 1.2 ? k : 1), v[1] * (d > 1.2 ? k : 1)];
  };
  const direct = shots.some((s) => Math.abs(s.t - first) < 0.05);
  let [cx, cz, vx, vz] = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const t = i * DT - leadIn;
    let [bx, bz] = [ballX[i], ballZ[i]];
    let cross = 1;
    for (const k of q.kicks) {
      if (t < k.t || t > k.t + 3) continue;
      const w = smooth((t - k.t - READ_S[0]) / READ_S[1]) * (len(k.x, k.z - gz) < 2 ? 0 : 1);
      if (t < (k.end ?? k.t)) [bx, bz] = [bx + (k.x - bx) * w, bz + (k.z - bz) * w];
    }
    const near = shots.find((s) => t < s.set + 0.6);
    if (near) cross = 1 - smooth((t - near.set + SHOT_READ_S[0]) / 0.4);
    let [tx, tz] = spot(bx, bz, cross);
    if (near) {
      // とても長く飛ぶ球なら、打たれたのを見てから動く
      const from = Math.max(near.set - SHOT_READ_S[0], near.set > near.t ? near.t + 0.05 : -Infinity);
      const w = smooth((t - from) / (SHOT_READ_S[0] - SHOT_READ_S[1]));
      if (w > 0 && !spots.has(near)) spots.set(near, setAt(near, t, cx, cz));
      const s = spots.get(near) ?? [tx, tz];
      tx += (s[0] - tx) * w;
      tz += (s[1] - tz) * w;
    }
    if (near?.goal && t > near.t) {
      const span = near.set - near.t - WAIT_STEP[2];
      const u = clamp((t - near.t) / Math.max(0.1, span), 0, 1);
      if (span > 0) tz += out * WAIT_STEP[1] * Math.min(1, Math.sqrt(span / WAIT_STEP[0])) * (0.5 - 0.5 * Math.cos(2 * Math.PI * Math.max(1, Math.round(span / WAIT_STEP[0])) * u));
    }
    [tx, tz] = cut([tx, tz], t);
    // 始まりは、盤面のとおり。1 本目がシュートなら、助走の間に合わせておく
    const on = direct ? smooth((t + leadIn - 0.1) / 0.5) : smooth((t - first) / JOIN_LINE_S);
    if (i && on > 0) {
      const [ax, az] = [FOLLOW_W * FOLLOW_W * (tx * on - cx) - 2 * FOLLOW_W * vx, FOLLOW_W * FOLLOW_W * (tz * on - cz) - 2 * FOLLOW_W * vz];
      const a = len(ax, az);
      const k = a > FOLLOW_ACC ? FOLLOW_ACC / a : 1;
      vx += ax * k * DT;
      vz += az * k * DT;
      const v = len(vx, vz);
      if (v > FOLLOW_MPS) [vx, vz] = [(vx * FOLLOW_MPS) / v, (vz * FOLLOW_MPS) / v];
      cx += vx * DT;
      cz += vz * DT;
    }
    x[i] = cx;
    z[i] = cz;
  }
  // 打たれる前に、なめらかに止まる。打たれたあとは、そのまま（動作が決める）。まだ続くなら、また線の上へ
  for (const s of shots) {
    const a = clamp((s.set - SET_STILL_S - SET_SLOW_S + leadIn) * FPS, 0, n - 1);
    const read = (v: Float32Array, f: number): number => {
      const i = Math.min(n - 1, Math.floor(f));
      return v[i] + (v[Math.min(n - 1, i + 1)] - v[i]) * (f - i);
    };
    const span = SET_SLOW_S * FPS;
    const [hx, hz] = [read(x, a + span / 2), read(z, a + span / 2)];
    const [sx, sz] = [x.slice(), z.slice()];
    for (let i = Math.ceil(a); i < n; i++) {
      const u = i - a;
      const back = smooth((i * DT - leadIn - s.t - s.fly - 0.3) / 1);
      const last = s === shots[shots.length - 1];
      const p = u < span ? a + u - (u * u) / (2 * span) : a + span / 2;
      const [px, pz] = u < span ? [read(sx, p), read(sz, p)] : [hx, hz];
      x[i] = last ? px : px + (sx[i] - px) * back;
      z[i] = last ? pz : pz + (sz[i] - pz) * back;
    }
  }
  return { x, z };
}

/* ---------- 伸ばした手を、球の通る所へ向ける ---------- */

/** 向け直してよい角度の限り（ラジアン）。[球の側の手, 反対の手] */
const AIM_MOST = [0.8, 0.5];
/** 球が通る、これだけ前から向け始め、これだけ前に向け切り、これだけ後から戻し始め、これだけ後に戻る（秒） */
const AIM_S = [0.3, 0.07, 0.08, 0.36];
/** 腕の根元と、指先。[左, 右] */
const ARM = ([["clavicle_l", "upperarm_l", "fingers_02_l"], ["clavicle_r", "upperarm_r", "fingers_02_r"]] as const).map((a) => a.map((n) => jointIndex(n)));

/** 手を向ける所と、球がそこを通る時刻。both = 両手とも */
export interface SaveAim {
  t: number;
  x: number;
  y: number;
  z: number;
  side: 0 | 1;
  both: boolean;
}

const aimWeight = (t: number, at: number): number => smooth((t - at + AIM_S[0]) / (AIM_S[0] - AIM_S[1])) * (1 - smooth((t - at - AIM_S[2]) / (AIM_S[3] - AIM_S[2])));

/** 腕の向き (ax, ay, az) を、(bx, by, bz) の向きへ回す四元数（most ラジアンまで。その w 倍）。返すのは、回し切っても残る角度 */
function turnTo(ax: number, ay: number, az: number, bx: number, by: number, bz: number, most: number, w: number, out: Float64Array): number {
  const [nx, ny, nz] = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
  const a = Math.atan2(l, ax * bx + ay * by + az * bz);
  if (l < 1e-6) out.set([0, 0, 0, 1]);
  else qAxis(nx / l, ny / l, nz / l, Math.min(a, most) * w, out, 0);
  return Math.max(0, a - most);
}

/** 1 コマ分の姿勢（rot の o から。腰は (px, py, pz)）の腕を、球の通る所へ向ける。(x, z, yaw) は、体の場所と向き */
export function aimArms(aim: SaveAim, t: number, rot: Float32Array, o: number, px: number, py: number, pz: number, x: number, z: number, yaw: number): void {
  const w = aimWeight(t, aim.t);
  if (w <= 0) return;
  const [G, P, q, r] = [new Float64Array(JOINT_COUNT * 4), new Float64Array(JOINT_COUNT * 3), new Float64Array(4), new Float64Array(4)];
  solveFK(rot, o, px, py, pz, ALL_JOINTS, G, P);
  const [cs, sn] = [Math.cos(yaw), Math.sin(yaw)];
  const [bx, bz] = [cs * (aim.x - x) - sn * (aim.z - z), sn * (aim.x - x) + cs * (aim.z - z)];
  ARM.forEach(([root, arm, tip], s) => {
    const near = s === aim.side;
    if (!near && !aim.both) return;
    const [sx, sy, sz] = [P[arm * 3], P[arm * 3 + 1], P[arm * 3 + 2]];
    turnTo(P[tip * 3] - sx, P[tip * 3 + 1] - sy, P[tip * 3 + 2] - sz, bx - sx, aim.y - sy, bz - sz, AIM_MOST[near ? 0 : 1], w, q);
    qMul(q, 0, G, arm * 4, r, 0);
    qInvMul(G, root * 4, r, 0, rot, o + arm * 4);
  });
}

/* ---------- 横へ動く量の伸び縮み ---------- */

/** 押す足が芝を離れる（meta.off）、これだけ前から後まで（秒）で、伸び縮みを効かせ始める */
const OFF_S = [0.06, 0.04];
const leads = new WeakMap<object, Float32Array>();

/** 動きの中の u 秒で、横へ動いた量（x。m）を、reach 倍したもの。押す足が芝を離れてからの分だけを伸び縮みさせる（着いた足は、滑らせない） */
export function stretch(c: InfoClip, u: number, x: number, reach: number): number {
  const { off } = c.meta;
  const { root } = c;
  if (off === undefined || !root) return x * reach;
  const n = root.length / 3;
  const step = c.dur / (n - 1);
  let lead = leads.get(c);
  if (!lead) {
    lead = new Float32Array(n);
    for (let f = 1; f < n; f++) lead[f] = lead[f - 1] + (root[f * 3] - root[f * 3 - 3]) * smooth(((f - 0.5) * step - off + OFF_S[0]) / (OFF_S[0] + OFF_S[1]));
    leads.set(c, lead);
  }
  const f = clamp(u / step, 0, n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  return x + (reach - 1) * (lead[i] + (lead[i + 1] - lead[i]) * (f - i));
}

/* ---------- 入るシュートに、届かない動きを選ぶ ---------- */

/** 体の部分：骨 2 つと太さ。手が先頭 */
const PARTS = (
  [
    ["hand_r", "fingers_02_r", 0.045],
    ["hand_l", "fingers_02_l", 0.045],
    ["lowerarm_r", "hand_r", 0.045],
    ["lowerarm_l", "hand_l", 0.045],
    ["upperarm_r", "lowerarm_r", 0.055],
    ["upperarm_l", "lowerarm_l", 0.055],
    ["head", "head", 0.13],
    ["spine_03", "neck_01", 0.14],
    ["pelvis", "spine_03", 0.14],
    ["thigh_r", "calf_r", 0.08],
    ["thigh_l", "calf_l", 0.08],
    ["calf_r", "ball_r", 0.055],
    ["calf_l", "ball_l", 0.055],
  ] as const
).map(([a, b, r]) => [jointIndex(a) * 3, jointIndex(b) * 3, r] as const);
const HEAD = jointIndex("head") * 3;
/** PARTS のうち、手と腕の数（右と左が、交互に並ぶ）・腰から始まるもの */
const LIMBS = 6;
const HIP = 8;

interface Body {
  n: number;
  /** コマごとの、PARTS の両端（基準点の中） */
  p: Float32Array;
  root: Float32Array;
}
const known = new WeakMap<object, Body>();

function bodyOf(c: InfoClip): Body {
  let out = known.get(c);
  if (out) return out;
  const frames = c.frames!;
  const n = Math.min(frames, Math.round(((c.meta.contact ?? 0.5) + 0.7) * FPS) + 1);
  out = { n, p: new Float32Array(n * PARTS.length * 6), root: new Float32Array(n * 3) };
  const [G, P] = [new Float64Array(JOINT_COUNT * 4), new Float64Array(JOINT_COUNT * 3)];
  const step = c.dur / (frames - 1);
  for (let i = 0; i < n; i++) {
    const f = Math.min(frames - 1, Math.round((i * DT) / step));
    solveFK(c.rot!, f * JOINT_COUNT * 4, c.pel![f * 3], c.pel![f * 3 + 1], c.pel![f * 3 + 2], ALL_JOINTS, G, P);
    const yaw = c.root ? c.root[f * 3 + 2] : 0;
    const [cs, sn] = [Math.cos(yaw), Math.sin(yaw)];
    if (c.root) for (let k = 0; k < 3; k++) out.root[i * 3 + k] = c.root[f * 3 + k];
    PARTS.forEach(([a, b], k) => {
      const o = (i * PARTS.length + k) * 6;
      for (const [j, e] of [[a, 0], [b, 3]] as const) {
        const up = j === HEAD ? 0.09 : 0;
        out!.p[o + e] = cs * P[j] + sn * P[j + 2];
        out!.p[o + e + 1] = P[j + 1] + up;
        out!.p[o + e + 2] = -sn * P[j] + cs * P[j + 2];
      }
    });
  }
  known.set(c, out);
  return out;
}

/** PARTS の太さ（m） */
export const PART_R = PARTS.map((p) => p[2]);
const [FK_G, FK_P] = [new Float64Array(JOINT_COUNT * 4), new Float64Array(JOINT_COUNT * 3)];
/** 動きの u 秒の体を (x, z, yaw) に置いて、PARTS の両端（ワールド。1 つに 6 つ）を out へ書く */
export function partsAt(c: InfoClip, u: number, x: number, z: number, yaw: number, out: Float32Array): void {
  const f = Math.round(clamp(u / c.dur, 0, 1) * (c.frames! - 1));
  solveFK(c.rot!, f * JOINT_COUNT * 4, c.pel![f * 3], c.pel![f * 3 + 1], c.pel![f * 3 + 2], ALL_JOINTS, FK_G, FK_P);
  const [cs, sn] = [Math.cos(yaw), Math.sin(yaw)];
  PARTS.forEach(([a, b], k) => {
    for (const [j, e] of [[a, 0], [b, 3]] as const) {
      out[k * 6 + e] = x + cs * FK_P[j] + sn * FK_P[j + 2];
      out[k * 6 + e + 1] = FK_P[j + 1] + (j === HEAD ? 0.09 : 0);
      out[k * 6 + e + 2] = z - sn * FK_P[j] + cs * FK_P[j + 2];
    }
  });
}

/** 倒れた・ひざをついたキーパーの体が、芝の上で占める所：コマごとの真ん中と、そこから見た骨の端（x, z）・いちばん遠い端まで（m）。立っている間は、基準点だけ */
export interface Sprawl {
  x: Float32Array;
  z: Float32Array;
  ends: Float32Array;
  far: Float32Array;
}
/** 1 コマの骨の端の数 */
export const ENDS = PARTS.length * 2;
/** 腰がこの高さ（m）より低くなるにつれて、体の広がりを数え始める（[数えない, ぜんぶ数える]）。これより高い所の骨は数えない・何コマおきに計算するか */
const SPRAWL = { pel: [0.86, 0.68], top: 1.15, every: 3 };
/** 基準点の道（x, z）と、その時刻にしている動き（does。無ければ null）から、体の占める所を作る。低くならなければ null */
export function sprawlOf(x: Float32Array, z: Float32Array, does: (i: number) => { clip: InfoClip; u: number; yaw: number } | null): Sprawl | null {
  const n = x.length;
  const out: Sprawl = { x: x.slice(), z: z.slice(), ends: new Float32Array(n * ENDS * 2), far: new Float32Array(n) };
  const parts = new Float32Array(PARTS.length * 6);
  let any = false;
  for (let i = 0; i < n; i += SPRAWL.every) {
    const a = does(i);
    if (!a?.clip.rot || !a.clip.pel || !a.clip.frames) continue;
    const f = Math.round(clamp(a.u / a.clip.dur, 0, 1) * (a.clip.frames - 1));
    const w = smooth((SPRAWL.pel[0] - a.clip.pel[f * 3 + 1]) / (SPRAWL.pel[0] - SPRAWL.pel[1]));
    if (!w) continue;
    any = true;
    partsAt(a.clip, a.u, 0, 0, a.yaw + (a.clip.root ? a.clip.root[f * 3 + 2] : 0), parts);
    let [x0, x1, z0, z1] = [0, 0, 0, 0];
    for (let k = 0; k < ENDS; k++) {
      if (parts[k * 3 + 1] > SPRAWL.top) continue;
      x0 = Math.min(x0, parts[k * 3]);
      x1 = Math.max(x1, parts[k * 3]);
      z0 = Math.min(z0, parts[k * 3 + 2]);
      z1 = Math.max(z1, parts[k * 3 + 2]);
    }
    const [cx, cz] = [(x0 + x1) / 2, (z0 + z1) / 2];
    for (let j = i; j < Math.min(n, i + SPRAWL.every); j++) {
      out.x[j] += cx * w;
      out.z[j] += cz * w;
      for (let k = 0; k < ENDS; k++) {
        if (parts[k * 3 + 1] > SPRAWL.top) continue;
        const [ex, ez] = [(parts[k * 3] - cx) * w, (parts[k * 3 + 2] - cz) * w];
        out.ends[(j * ENDS + k) * 2] = ex;
        out.ends[(j * ENDS + k) * 2 + 1] = ez;
        out.far[j] = Math.max(out.far[j], Math.sqrt(ex * ex + ez * ez));
      }
    }
  }
  return any ? out : null;
}
/** 点（x, z）から、i コマ目の体までの間（骨の端までの、いちばん近い所。m） */
export function offSprawl(s: Sprawl, i: number, x: number, z: number): number {
  const [dx, dz] = [x - s.x[i], z - s.z[i]];
  let m = dx * dx + dz * dz;
  if (!s.far[i]) return Math.sqrt(m);
  for (let k = i * ENDS * 2; k < (i + 1) * ENDS * 2; k += 2) m = Math.min(m, (dx - s.ends[k]) ** 2 + (dz - s.ends[k + 1]) ** 2);
  return Math.sqrt(m);
}

/**
 * 動きごとの、横へ動く量の伸び縮みの候補・選びたくなさ・横を通る球の高さの範囲（high。m）・両手で行くか・
 * 伸び切る時刻から、球が通るまでにずれてよい量（slack。秒。[伸び切る前に抜かれる, 後]）・動きの頭の、飛ばしてよい所（skip。秒。構えの続きなので、いきなり踏み出してよい）
 */
const TRIES: Record<string, { reach: readonly number[]; cost: number; high: readonly [number, number]; both: boolean; slack: readonly [number, number]; skip: readonly number[] }> = {
  gk_tip: { reach: [0.6, 0.8, 1], cost: 0, high: [1.9, 9], both: false, slack: [0.17, 0.08], skip: [0.03] },
  gk_high: { reach: [0.5, 0.65, 0.8, 1, 1.15], cost: 0, high: [1.45, 9], both: true, slack: [0.26, 0.17], skip: [0.02, 0.1, 0.17] },
  gk_dive: { reach: [0.5, 0.65, 0.8, 1, 1.15], cost: 0, high: [0.8, 1.75], both: true, slack: [0.26, 0.16], skip: [0.02, 0.1, 0.17] },
  gk_low: { reach: [0.5, 0.65, 0.8, 1, 1.15], cost: 0, high: [-9, 0.7], both: true, slack: [0.26, 0.1], skip: [0.02, 0.1, 0.17] },
  gk_fall: { reach: [0.5, 0.75, 1, 1.2], cost: 0.1, high: [-9, 1], both: true, slack: [0.3, 0.14], skip: [0.03] },
  gk_block: { reach: [1], cost: 0, high: [-9, 1.15], both: false, slack: [0.04, 0.2], skip: [0.03] },
};
/** すぐ前から打たれて、飛ぶ時間がこれより短い（秒）なら、足をすべらせて面を作る（gk_block）。見てからではなく、打たれるこれだけ後（秒）に始める */
const BLOCK = "gk_block";
const BLOCK_FLY_S = 0.5;
const BLOCK_GO_S = 0.02;
/** その場で崩れるだけの形（gk_fall）は、球の道がこれより近い（m）か、見てから球が通るまでが短い（秒。[使ってよい, 使わない]）ときだけ。遠いときの、1m ごとの選びたくなさ */
const FALL = "gk_fall";
const FALL_NEAR_M = 1.1;
const FALL_QUICK_S = [0.15, 0.3];
const FALL_FAR = 6;
/** 足で着く、片手を伸ばすだけの跳び方（gk_tip）は、頭の上へ来る球だけ：いま立つ所から球の道まで（m）。これより遠いと、1m ごとにこれだけ選びたくない */
const TIP = "gk_tip";
const TIP_NEAR_M = 1.4;
const TIP_FAR = 6;
/** 横への 1 歩のあとは、もう少し先から入る（秒） */
const STEP_SKIP_S = 0.1;
/** 横への 1 歩（gk_step）の、次の 1 歩・跳びへ移るまで（秒）と幅（m）、踏む幅の候補（その割合） */
export const STEP_S = 0.32;
export const STEP_M = 0.42;
const STEPS = [0.35, 0.6, 0.85, 1.15];
/** 跳ぶ前の、最後の 1 歩（gk_stepin）：近い足を球の側へ出し、腰をその足の上へ運んで、止まらずに踏み切る。跳ぶ動きへ移るまで（秒）と、腰が動く量（m）・その割合の候補・跳ぶ動きの入り口（秒）・踏み出すのを待ってよい間（秒） */
const IN_S = 0.42;
export const IN_M = 0.6;
const INS = [0.85, 1];
const IN_SKIP_S = 0.2;
const IN_WAIT_S = 0.14;
/** これの無い、横への 1 歩だけで跳ぶ形の、選びたくなさ */
const SHUFFLE = 1;
/** 踏んだあと、球にはまだ早ければ、低く乗ったまま待つ：いちばん長く・これより長いと間が空いて見える（秒） */
const LOAD_S = [0.34, 0.08];
/** 踏み終わってから、球が来るまでに、これだけは要る（秒） */
const STEP_LEFT_S = 0.18;
/** 正面から見た（ゴールの面に写した）、手の先と球の面のすき間：狙い・これより詰めない（m） */
const GAP_M = [0.45, 0.27];
/** 伸ばした腕の、肩から指先までは、少なくともこれだけ（m） */
const ARM_M = 0.6;
/** 手は、肩より少し前で、球の道を指す（m） */
const FRONT_M = 0.12;

/** 倒れ切った体が、ゴールの線より奥へ入ってよい量（m）と、それを超える 1m ごとの点（網の中へ跳び込まない） */
const IN_NET_M = 0.2;
const IN_NET = 10;
/** これより点の大きい動きしか無ければ、手を球へ向けない（すぐ前から打たれて、球の道が体に近すぎる。向けると、手が球に重なる） */
const WORST = 20;

/** くわしく見る組み合わせの数（多くても）と、そのうち、高さだけが違うものの数 */
const FINALS = 600;
const SAME = 3;
/** 選ぶ点（小さいほどよい）：低く乗ったまま、LOAD_S より長く待つ、1 秒ごと */
const LOADED = 2.5;
/** 伸び切るころに、腕が ARM_M より縮んでいる・手の先が、球に近すぎる（1m ごと） */
const BENT = 14;
const OUT_GAP = 22;
/** 手を球へ向けた形で、球に近すぎる・手より先に、ほかの所が近づく（1m ごと）。球がこれより遠くを通るなら（m）、どこが近くてもよい */
const OUT_BODY = 40;
const APART_M = 0.6;
/** 球が通るのが、伸び切るより [前, 後, 踏んでから跳ぶのに前] にずれる 1 秒ごとの点。間が無くて、伸び切る前に抜かれるのは、自然な形なので、軽い。BEAT_IN_S より早く抜かれるときは、腕の伸びと、球までの遠さを問わない */
const OFF_BEAT = [2.4, 3, 10];
const BEAT_IN_S = 0.1;
/** 使いたい高さから、1m 離れるごとの点 */
const WANT = 3;
/** 球が横を通るとき・体が伸び切るときの、球の高さが、その動きの範囲（TRIES の high）から外れる 1m ごとの点。[球の方が高い, 球の方が低い（手が、球の上を通ってしまう）] */
const HIGH = [5, 14];
/** 高さを選べない球では、この点がこれより大きい動きは、はじめから見ない */
const HIGH_MOST = 5;
/** 高さを選べない球（転がる球など）は、すき間を高さで作れないので、動き出しを遅らせてもよい（秒の候補）と、1 秒ごとの点。間に合わずに抜かれた形になる */
const LATE_S = [0, 0.1, 0.2];
const LATE = 3;
/** ゆっくり転がってきて、それでも早く着きすぎるときは、伸び切るこれだけ前に抜かれるように、動き出しを待つ（秒の候補） */
const BEHIND_S = [0.12, 0.2, 0.28, 0.36, 0.44];
/** 抜けた球が、正面のカメラから見て、手と腕に重なる 1m ごとの点。カメラの高さと、体の前への離れ（m。立つ所の前と、跳んだ体の前の 2 つから見る）、球が通ってから見ておく間（秒）、あけておくすき間（m） */
const VEIL = 14;
const EYE_M = [1.4, 7];
const VEIL_S = 0.25;
const VEIL_M = 0.1;
/** 手より奥へ行くほど、球は小さく、離れて見えるので、軽くする：[手のすぐ奥での重さ, 0 へ下がる奥行き（m）, いちばん軽いとき] */
const VEIL_FAR = [1.3, 3, 0.4];
/** 球が線を越えるとき、正面から見て、腰より跳ぶ側へ、これだけは離れていてほしい（m）。足りない 1m ごとの点（体の後ろを抜けて、逆の側へ入ると、逆へ跳んだように見える） */
const AHEAD_M = 0.4;
const BACKWARD = 5;
/** ゴールの面に写して比べるのは、奥行きの差がこれより小さい間（m）。角度の無い所からのシュートでは、面を、体の向きからこれだけ（ラジアン）までにとどめる */
const FLAT_M = 0.9;
const FLAT_RAD = 0.5;

/** 球の道を、ゴールの線の先まで見る長さ（秒）と、網までの奥行き（m。[芝の上で, 1m 高くなるごとに浅く]） */
const OVER_LINE_S = 0.08;
const NET_M = [2, 0.48];
/** 線の先へ延ばすときに、速さを測る間（秒） */
const LAST_S = 0.02;

export interface SaveInput {
  clips: ReadonlyMap<string, InfoClip>;
  /** 立っている所と、体の向き */
  x: number;
  z: number;
  yaw: number;
  /** 動き出してよい時刻 */
  seen: number;
  /** 打たれた時刻・ゴールの線に着く時刻 */
  start: number;
  end: number;
  /** 球の中心（ゴールへ向けて上げる分を足す前） */
  at: (t: number, out: { x: number; y: number; z: number }) => void;
  /** ゴールの線での、球の高さの範囲。転がる球なら、上げない */
  high: readonly [number, number] | null;
  /** 使いたい高さ */
  want: number;
  /** ゴールの線で rise（m）上げたときに、途中の山がふくらむ量（m。割合 u の所で、これの u(1−u) 倍）。壁を越えるシュートは、壁の上の高さが決まっているので、0 でない */
  bow?: (rise: number) => number;
}

export interface SaveChoice {
  clip: string;
  /** 動きの時刻 0 */
  zero: number;
  /** その動きに入る時刻 */
  go: number;
  reach: number;
  /** ゴールの線で、球を上げる量（m）。転がる球なら 0 */
  rise: number;
  /** 先に踏む、横の 1 歩の長さ（m） */
  steps: number[];
  /** 踏み出すまで待つ間（秒）。最後の 1 歩が、止まらずに踏み切る形（gk_stepin）か */
  wait: number;
  into: boolean;
  aim: SaveAim | null;
}

interface Try {
  score: number;
  clip: string;
  both: boolean;
  b: Body;
  zero: number;
  go: number;
  x0: number;
  reach: number;
  rise: number;
  steps: number[];
  wait: number;
  into: boolean;
  /** 手を向ける、球の道の点（path の番号） */
  k: number;
}

/** 球の道の点：時刻・体の向きでの場所（左 +・高さ・前 +）・蹴られてから線までの割合（足す高さに掛ける）・盤面での場所 */
interface Spot {
  t: number;
  x: number;
  y: number;
  z: number;
  w: number;
  wx: number;
  wz: number;
}

const over = (v: number, a: number, b: number): number => Math.max(0, a - v, v - b);
/** 球の高さ y が、動きの範囲 [a, b] に合わない点 */
const offHigh = (y: number, [a, b]: readonly [number, number]): number => Math.max(0, (y - b) * HIGH[0], (a - y) * HIGH[1]);
/** 点 (x, y) から、(ax, ay) と (bx, by) を結ぶ線まで */
const toLine = (x: number, y: number, ax: number, ay: number, bx: number, by: number): number => {
  const [dx, dy] = [bx - ax, by - ay];
  const l = dx * dx + dy * dy;
  const u = l > 1e-9 ? clamp(((x - ax) * dx + (y - ay) * dy) / l, 0, 1) : 0;
  return len(x - ax - dx * u, y - ay - dy * u);
};

export function chooseSave(q: SaveInput): SaveChoice | null {
  const o = { x: 0, y: 0, z: 0 };
  const [cs, sn] = [Math.cos(q.yaw), Math.sin(q.yaw)];
  /** 体の向きの場所（左・前）を、ゴールの面の横へ写す */
  const slant = Math.asin(sn * Math.sign(cs));
  const skew = clamp(slant, -FLAT_RAD, FLAT_RAD);
  const [ux, uz] = [Math.cos(skew), Math.sin(skew)];
  const e = { x: 0, y: 0, z: 0 };
  q.at(q.end - LAST_S, e);
  q.at(q.end - 1e-3, o);
  /** ゴールの線での、球の高さと、奥へ進む速さ */
  const base = o.y;
  const inward = Math.max(2, Math.abs(o.z - e.z) / (LAST_S - 1e-3));
  const spotAt = (t: number): Spot => {
    q.at(Math.min(t, q.end - 1e-3), o);
    // 線を越えたあとも、同じ速さで、落ちながら先へ（角度の無い所からの球は、キーパーの横を線の先で通る）
    const late = Math.max(0, t - q.end + 1e-3);
    const past = late / (LAST_S - 1e-3);
    const [wx, wz] = [o.x + (o.x - e.x) * past, o.z + (o.z - e.z) * past];
    const [dx, dz] = [wx - q.x, wz - q.z];
    const fly = q.end - q.start;
    return { t, x: cs * dx - sn * dz, y: o.y + (o.y - e.y) * past - 4.9 * late * late, z: sn * dx + cs * dz, w: (t - q.start) / fly, wx, wz };
  };
  // 球の道を、体の向きで。体の 1.3m 前から 0.7m 後ろまで
  const path: Spot[] = [];
  for (let t = q.start + 0.04; t <= q.end + OVER_LINE_S; t += DT / 1.5) {
    const s = spotAt(t);
    if (s.z < 1.3 && s.z > -0.7) path.push(s);
  }
  if (!path.length) return null;
  /** (x, FRONT_M) に、いちばん近い点 */
  const nearest = (x: number): number => {
    let [best, k] = [Infinity, 0];
    path.forEach((s, i) => {
      const d = (s.x - x) ** 2 + (s.z - FRONT_M) ** 2;
      if (d < best) [best, k] = [d, i];
    });
    return k;
  };
  const first = path[nearest(0)];
  const line = spotAt(q.end);
  /** 奥行きの差が FLAT_M までの、球の道の両端（path の番号） */
  const ends = path.map((s) => [path.findIndex((p) => p.z < s.z + FLAT_M), path.reduce((m, p, k) => (p.z > s.z - FLAT_M ? k : m), 0)]);
  /** 横を抜けたあとの球（高さを足す量ごと）。網に着いたら、そこまで */
  const tails = new Map<number, Spot[]>();
  const tailOf = (rise: number): Spot[] => {
    let out = tails.get(rise);
    if (out) return out;
    const net = q.end + (NET_M[0] - NET_M[1] * (base + rise)) / inward;
    out = Array.from({ length: 9 }, (_, k) => first.t + (VEIL_S * k) / 8).map((t) => ({ ...spotAt(Math.min(t, net)), t }));
    tails.set(rise, out);
    return out;
  };
  const bows = new Map<number, number>();
  /** ゴールの線で rise だけ上げたときの、その点での球の高さ */
  const up = (s: Spot, rise: number): number => {
    let bow = bows.get(rise);
    if (bow === undefined) bows.set(rise, (bow = q.bow?.(rise) ?? 0));
    return s.y + rise * s.w + bow * s.w * (1 - s.w);
  };
  const side = first.x > 0 ? 1 : -1;
  const hand = side > 0 ? 1 : 0;
  const rises: number[] = [];
  if (q.high) for (let h = q.high[0]; h <= q.high[1] + 1e-6; h += (q.high[1] - q.high[0]) / 10) rises.push(h - base);
  else rises.push(0);
  const found: Try[] = [];
  /** 動き出しを遅らせる量の候補 */
  const latesOf = (n: number, skip: number, contact: number): readonly number[] => {
    if (q.high) return LATE_S.slice(0, 1);
    const idle = first.t - q.seen - n * STEP_S - (n && skip === IN_SKIP_S ? IN_S - STEP_S : 0) + skip - contact;
    return idle + BEHIND_S[0] > LATE_S[2] ? [...LATE_S, ...BEHIND_S.map((d) => idle + d)] : LATE_S;
  };
  /** 見てから球が通るまでに間があるのに、遠い球へ、その場で崩れる */
  const lazy = Math.max(0, Math.abs(first.x) - FALL_NEAR_M) * FALL_FAR * smooth((first.t - q.seen - FALL_QUICK_S[0]) / (FALL_QUICK_S[1] - FALL_QUICK_S[0]));
  for (let n = 0; n <= 3; n++) {
    if (n && first.t - q.seen - n * STEP_S < STEP_LEFT_S) break;
    for (const [name, { reach: reaches, cost, high, both, slack, skip: skips }] of Object.entries(TRIES)) {
      const clip = `${name}_${side > 0 ? "l" : "r"}`;
      const c = q.clips.get(clip);
      const block = name === BLOCK;
      if (!c?.rot || !c.pel || (block && (n || q.end - q.start > BLOCK_FLY_S)) || (!q.high && offHigh(first.y, high) > HIGH_MOST)) continue;
      const b = bodyOf(c);
      const contact = c.meta.contact ?? 0;
      for (const skip of !n ? skips : skips.length > 1 && q.clips.has(clip.replace(name, "gk_stepin")) ? [STEP_SKIP_S, IN_SKIP_S] : [STEP_SKIP_S]) for (const late of latesOf(n, skip, contact)) {
        const into = n > 0 && skip === IN_SKIP_S;
        const leave = q.seen + late + n * STEP_S + (into ? IN_S - STEP_S : 0);
        const early = first.t - leave + skip - contact;
        const load = n ? clamp(early, 0, into ? IN_WAIT_S : LOAD_S[0]) : 0;
        const zero = block ? q.start + BLOCK_GO_S : leave + load - skip;
        const plan = zero + contact;
        // 球が通るころに伸び切る。ずれすぎる組み合わせは、見ない
        const least = -slack[0] - Math.min(late, LATE_S[2]);
        if (over(first.t - plan, least - 0.12, slack[1] + 0.12) > 0) continue;
        const go = Math.round(skip * FPS);
        // 伸び切るころの、球の高さ（抜かれたあとなら、ゴールの線で）
        const then = spotAt(Math.min(Math.max(plan, first.t), q.end));
        for (const share of !n ? [1] : into ? INS : STEPS) {
          const m = STEP_M * share;
          const steps = Array.from({ length: n }, (_, k) => (into && k === n - 1 ? IN_M * share : m));
          const x0 = side * steps.reduce((a, b) => a + b, 0);
          for (const reach of reaches) {
            const arm = (i: number) => (i * PARTS.length + 4 + hand) * 6;
            const frame = (t: number) => clamp(Math.round((t - zero) * FPS), 0, b.n - 1);
            const place = (i: number) => x0 + stretch(c, i * DT, b.root[i * 3], reach) - stretch(c, go * DT, b.root[go * 3], reach);
            let k = nearest(side * 0.6 + x0);
            let i = frame(path[k].t);
            k = nearest(b.p[arm(i)] + place(i));
            const s = path[k];
            i = frame(s.t);
            const tip = (i * PARTS.length + hand) * 6 + 3;
            const [sx, sy, sz] = [b.p[arm(i)], b.p[arm(i) + 1], b.p[arm(i) + 2]];
            const [ax, ay, az] = [b.p[tip] - sx, b.p[tip + 1] - sy, b.p[tip + 2] - sz];
            const long = Math.sqrt(ax * ax + ay * ay + az * az);
            const [bx, bz] = [s.x - place(i) - sx, s.z - b.root[i * 3 + 1] - sz];
            const spare = s.t - plan;
            const beaten = spare < -BEAT_IN_S;
            // 球が線を越えるときの、腰から球まで（正面から見て、跳ぶ側へ +）
            const last = frame(q.end);
            const hip = (last * PARTS.length + HIP) * 6;
            const ahead = side * (Math.cos(slant) * (line.x - place(last) - b.p[hip]) + Math.sin(slant) * (line.z - b.root[last * 3 + 1] - b.p[hip + 2]));
            const down = b.n - 1;
            const inside = (q.z - sn * place(down) + cs * b.root[down * 3 + 1] - line.wz) * Math.sign(line.wz);
            const still =
              Math.max(0, inside - IN_NET_M) * IN_NET +
              cost + (name === FALL ? lazy : name === TIP ? Math.max(0, Math.abs(first.x - x0) - TIP_NEAR_M) * TIP_FAR : 0) + (n ? 0 : skips.indexOf(skip) * 0.12) + (into ? load : Math.max(0, load - LOAD_S[1])) * LOADED + (n && !into && skips.length > 1 ? SHUFFLE : 0) +
              Math.max(0, -0.03 - spare) * OFF_BEAT[n ? 2 : 0] + Math.max(0, spare - 0.05) * OFF_BEAT[1] + over(spare, least, slack[1]) * 16 + late * LATE +
              (beaten ? 0 : Math.max(0, ARM_M - long) * BENT) + Math.max(0, AHEAD_M - ahead) * BACKWARD * Math.cos(slant) ** 2 + (reach < 1 ? (1 - reach) * 2 : (reach - 1) * 0.35) + Math.abs(share - 0.85) * 0.4;
            // ゴールの面に写した、肩から球へと、球の道の両端
            const fx = ux * bx + uz * bz;
            const [p0, p1] = ends[k].map((e) => path[e]);
            const [x1, x2] = [p0, p1].map((p) => ux * (p.x - place(i) - sx) + uz * (p.z - b.root[i * 3 + 1] - sz));
            const same: Try[] = [];
            for (const rise of rises) {
              const y = up(s, rise);
              const by = y - sy;
              const d = Math.sqrt(bx * bx + by * by + bz * bz);
              const turn = Math.acos(clamp((ax * bx + ay * by + az * bz) / (d * long || 1), -1, 1));
              // 手を球へ向けたときの、指先から球の道まで（ゴールの面に写して）
              const u = long / (d || 1);
              const gap = Math.min(toLine(fx * u, by * u, x1, up(p0, rise) - sy, fx, by), toLine(fx * u, by * u, x2, up(p1, rise) - sy, fx, by)) - PARTS[0][2] - BALL_R;
              const score = still + Math.abs(gap - GAP_M[0]) * (beaten ? 0.7 : gap > GAP_M[0] ? 1.2 : 2.5) + Math.max(0, GAP_M[1] - gap) * OUT_GAP + Math.max(0, turn - 0.4) * 1.2 + Math.max(0, turn - AIM_MOST[0]) * (beaten ? 1 : 5) + Math.max(offHigh(y, high), offHigh(up(then, rise), high)) + Math.abs(base + rise - q.want) * WANT;
              same.push({ score, clip, both, b, zero, go: zero + skip, x0, reach, rise, steps, wait: late + (into ? load : 0), into, k });
            }
            // 高さだけが違うものは、よい方からいくつかだけ
            found.push(...same.sort((a, b) => a.score - b.score).slice(0, SAME));
          }
        }
      }
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => a.score - b.score);
  let best: Try | null = null;
  let least = Infinity;
  for (const f of found.slice(0, FINALS)) {
    // 点の順なので、くわしく見る前の点が、いちばんよい組み合わせに届かなければ、もう出てこない
    if (f.score >= least) break;
    const score = f.score + check(f);
    if (score < least) [least, best] = [score, f];
  }
  if (!best) return null;
  const s = path[best.k];
  return { clip: best.clip, zero: best.zero, go: best.go, reach: best.reach, rise: best.rise, steps: best.steps, wait: best.wait, into: best.into, aim: least > WORST ? null : { t: s.t, x: s.wx, y: up(s, best.rise), z: s.wz, side: side > 0 ? 0 : 1, both: best.both } };

  /**
   * 手を向けた形で、球の道の間じゅう、いちばん近い所を見る。手より先に、ほかの所が近づくもの・ゴールの面に写すと手の先に重なるもの・
   * 抜けたあとの球が、正面のカメラから手や腕に重なるものは、選ばない（点。小さいほどよい）
   */
  function check(f: Try): number {
    const [turn, v] = [new Float64Array(4), new Float64Array(3)];
    const at = path[f.k];
    const c = q.clips.get(f.clip)!;
    const ends = new Float64Array(6);
    const go = Math.round((f.go - f.zero) * FPS);
    const from = stretch(c, go * DT, f.b.root[go * 3], f.reach);
    const hit = clamp(Math.round((at.t - f.zero) * FPS), 0, f.b.n - 1);
    const eyes = [0, f.x0 + stretch(c, hit * DT, f.b.root[hit * 3], f.reach) - from];
    let [all, tip, flat, veil] = [9, 9, 9, 0];
    const look = (s: Spot, after: boolean) => {
      const i = clamp(Math.round((s.t - f.zero) * FPS), 0, f.b.n - 1);
      const [rx, rz] = [f.x0 + stretch(c, i * DT, f.b.root[i * 3], f.reach) - from, f.b.root[i * 3 + 1]];
      const [x, y, z] = [s.x - rx, Math.max(BALL_R, up(s, f.rise)), s.z - rz];
      const w = aimWeight(s.t, at.t);
      const o = i * PARTS.length * 6;
      for (let k = 0; k < (after ? 4 : PARTS.length); k++) {
        for (let c = 0; c < 6; c++) ends[c] = f.b.p[o + k * 6 + c];
        const near = k % 2 === hand;
        if (k < LIMBS && w > 0 && (near || f.both)) {
          const [a, t] = [o + (4 + (k % 2)) * 6, o + (k % 2) * 6 + 3];
          const [sx, sy, sz] = [f.b.p[a], f.b.p[a + 1], f.b.p[a + 2]];
          turnTo(f.b.p[t] - sx, f.b.p[t + 1] - sy, f.b.p[t + 2] - sz, at.x - rx - sx, up(at, f.rise) - sy, at.z - rz - sz, AIM_MOST[near ? 0 : 1], w, turn);
          for (const c of [0, 3]) {
            qRot(turn, 0, ends[c] - sx, ends[c + 1] - sy, ends[c + 2] - sz, v, 0);
            [ends[c], ends[c + 1], ends[c + 2]] = [v[0] + sx, v[1] + sy, v[2] + sz];
          }
        }
        const [dx, dy, dz] = [ends[3] - ends[0], ends[4] - ends[1], ends[5] - ends[2]];
        const l = dx * dx + dy * dy;
        if (after) {
          // 手の奥行きに写した球（遠い球は、小さく、カメラの正面へ寄る）
          const far = (EYE_M[1] - rz - ends[2]) / (EYE_M[1] - rz - z);
          for (const eye of eyes) {
            const [px, py] = [eye + (x + rx - eye) * far - rx - ends[0], EYE_M[0] + (y - EYE_M[0]) * far - ends[1]];
            const u = l > 1e-9 ? clamp((px * dx + py * dy) / l, 0, 1) : 0;
            veil = Math.max(veil, (VEIL_M - (Math.sqrt((px - dx * u) ** 2 + (py - dy * u) ** 2) - PARTS[k][2] - BALL_R * far)) * clamp(VEIL_FAR[0] - (ends[2] - z) / VEIL_FAR[1], VEIL_FAR[2], 1));
          }
          continue;
        }
        const [ex, ey, ez] = [x - ends[0], y - ends[1], z - ends[2]];
        const u = l + dz * dz > 1e-9 ? clamp((ex * dx + ey * dy + ez * dz) / (l + dz * dz), 0, 1) : 0;
        const g = Math.sqrt((ex - dx * u) ** 2 + (ey - dy * u) ** 2 + (ez - dz * u) ** 2) - PARTS[k][2] - BALL_R;
        if (g < all) all = g;
        if (k < 2 && g < tip) tip = g;
        if (Math.abs(ez - dz * u) < FLAT_M) {
          const [hx, gx] = [ux * dx + uz * dz, ux * ex + uz * ez];
          const h = hx * hx + dy * dy;
          const u = h > 1e-9 ? clamp((gx * hx + ey * dy) / h, 0, 1) : 0;
          flat = Math.min(flat, Math.sqrt((gx - hx * u) ** 2 + (ey - dy * u) ** 2) - PARTS[k][2] - BALL_R);
        }
      }
    };
    for (const s of path) look(s, false);
    for (const s of tailOf(f.rise)) look(s, true);
    return (Math.max(0, GAP_M[1] - Math.min(all, flat)) + Math.max(0, Math.min(tip, APART_M) - all)) * OUT_BODY + veil * VEIL;
  }
}
