/**
 * 動き（クリップ）の中で、足がいつ・どこで地面に着いているかを読み取る（正本は specs/sp3d-models.md §18-2）。
 * three.js に依存しない。動きのファイルには書かれていないので、骨から計算して 1 回だけ覚えておく。
 */
import { ALL_JOINTS, ANKLE_H, LEGS, LOWER_JOINTS, MID_Z, footState, qRot, solveFK, type FootState } from "./body";
import { J, JOINT_COUNT } from "./rig";
import { createPose, turnFace, type ClipMeta } from "./pose";

/** 読み取りに要る所だけ（ClipData はそのまま渡せる） */
export interface InfoClip {
  dur: number;
  meta: ClipMeta;
  frames?: number;
  rot?: Float32Array;
  pel?: Float32Array;
  root?: Float32Array | null;
}

export interface FootSpan {
  /** 着く・離れる時刻（動きの中の秒） */
  from: number;
  to: number;
  /** 足の裏の中心の置き場と向き（動きの中の座標） */
  x: number;
  z: number;
  yaw: number;
}

export interface ClipInfo {
  /** 左・右の、足が地面にある間（時間の順） */
  spans: [FootSpan[], FootSpan[]];
  /** 1 周のうち、片足が地面にある割合（移動の動きだけ） */
  duty: number;
  /** 動きの長さ（秒） */
  dur: number;
}

const GROUND_M = 0.022;
const SLIDE_MPS = 0.6;
const DIR = { f: [0, 1], b: [0, -1], l: [1, 0], r: [-1, 0] } as const;

const known = new WeakMap<object, ClipInfo | null>();

/** 骨の値が無い動き（検査用の作り物）は null */
export function clipInfo(clip: InfoClip): ClipInfo | null {
  const had = known.get(clip);
  if (had !== undefined) return had;
  const made = read(clip);
  known.set(clip, made);
  return made;
}

function read(clip: InfoClip): ClipInfo | null {
  const { rot, pel, root, dur, meta } = clip;
  const n = clip.frames ?? 0;
  if (!rot || !pel || n < 3) return null;
  const dt = dur / (n - 1);
  const G = new Float64Array(JOINT_COUNT * 4);
  const P = new Float64Array(JOINT_COUNT * 3);
  const f: FootState = { yaw: 0, pitch: 0, x: 0, z: 0, low: 0, sag: 0 };
  const [dx, dz] = DIR[meta.dir ?? "f"];
  const v = meta.kind === "loco" ? meta.speed ?? 0 : 0;
  const at = [0, 1].map(() => ({ x: new Float64Array(n), z: new Float64Array(n), yaw: new Float64Array(n), low: new Float64Array(n) }));
  for (let i = 0; i < n; i++) {
    solveFK(rot, i * JOINT_COUNT * 4, pel[i * 3], pel[i * 3 + 1], pel[i * 3 + 2], LOWER_JOINTS, G, P);
    const rx = (root ? root[i * 3] : 0) + dx * v * i * dt;
    const rz = (root ? root[i * 3 + 1] : 0) + dz * v * i * dt;
    const ry = root ? root[i * 3 + 2] : 0;
    const c = Math.cos(ry);
    const s = Math.sin(ry);
    for (const k of [0, 1] as const) {
      footState(G, P, k, f);
      at[k].x[i] = rx + c * f.x + s * f.z;
      at[k].z[i] = rz - s * f.x + c * f.z;
      at[k].yaw[i] = ry + f.yaw;
      at[k].low[i] = f.low;
    }
  }
  const spans = at.map((a) => {
    const on = (i: number): boolean => {
      const p = Math.max(0, i - 1);
      const q = Math.min(n - 1, i + 1);
      return a.low[i] < GROUND_M && Math.hypot(a.x[q] - a.x[p], a.z[q] - a.z[p]) / ((q - p) * dt) < SLIDE_MPS;
    };
    const out: FootSpan[] = [];
    for (let i = 0; i < n; i++) {
      if (!on(i)) continue;
      let j = i;
      while (j + 1 < n && on(j + 1)) j++;
      const m = (i + j) >> 1;
      if (j > i || i === 0 || i === n - 1) out.push({ from: i * dt, to: j * dt, x: a.x[m], z: a.z[m], yaw: a.yaw[m] });
      i = j;
    }
    return out;
  }) as [FootSpan[], FootSpan[]];
  const first = spans[0][0];
  return { spans, duty: meta.loop && first ? (first.to - first.from + dt * 0.4) / dur : 1, dur };
}

/** 足の形：かかと・指の付け根・つま先の 3 点を結ぶ、太さのある線（m） */
export const FOOT_R = [0.042, 0.036] as const;
const HEEL: readonly [number, number, number] = [0, 0.04 - ANKLE_H, -0.03];
const BALL: readonly [number, number, number] = [0, 0.04 - ANKLE_H, 0.1265];
const TOE: readonly [number, number, number] = [0, 0.012, 0.075];
/** 指を伸ばしたときの、つま先の点（足首の骨の座標） */
const TIP: readonly [number, number, number] = [0.004, -0.052, 0.2015];

/** 骨の向きと位置から、足の 3 点（9 個の数）を out の o 番目から書く */
export function footShape(G: Float64Array, P: Float64Array, side: 0 | 1, out: Float64Array, o: number): void {
  const { foot, toe } = LEGS[side];
  for (const [k, j, p] of [
    [0, foot, HEEL],
    [3, foot, BALL],
    [6, toe, TOE],
  ] as const) {
    qRot(G, j * 4, p[0], p[1], p[2], out, o + k);
    for (let c = 0; c < 3; c++) out[o + k + c] += P[j * 3 + c];
  }
}

/** 足首の骨の向きと位置だけから、足の 3 点を書く（指は曲げていないものとする） */
export function footPoints(q: Float64Array, qo: number, x: number, y: number, z: number, out: Float64Array, o: number): void {
  for (const [k, p] of [
    [0, HEEL],
    [3, BALL],
    [6, TIP],
  ] as const) {
    qRot(q, qo, p[0], p[1], p[2], out, o + k);
    out[o + k] += x;
    out[o + k + 1] += y;
    out[o + k + 2] += z;
  }
}

const near = (f: Float64Array, a: number, b: number, x: number, y: number, z: number): number => {
  const [dx, dy, dz] = [f[b] - f[a], f[b + 1] - f[a + 1], f[b + 2] - f[a + 2]];
  const l = dx * dx + dy * dy + dz * dz;
  const k = l ? Math.min(1, Math.max(0, ((x - f[a]) * dx + (y - f[a + 1]) * dy + (z - f[a + 2]) * dz) / l)) : 0;
  return Math.hypot(x - f[a] - dx * k, y - f[a + 1] - dy * k, z - f[a + 2] - dz * k);
};

/** すねの太さの半分（m） */
const SHIN_R = 0.048;
/** 脚 1 本ぶんの点（足の 3 点・足首・膝。15 個の数）を、太さのある棒 3 本とみなす。[始まり, 終わり, 太さの半分] */
const LEG_RODS = [
  [0, 3, FOOT_R[0]],
  [3, 6, FOOT_R[1]],
  [9, 12, SHIN_R],
] as const;

/** 2 本の線分の間（m） */
function between(a: Float64Array, i: number, j: number, b: Float64Array, k: number, l: number): number {
  const [ux, uy, uz] = [a[j] - a[i], a[j + 1] - a[i + 1], a[j + 2] - a[i + 2]];
  const [vx, vy, vz] = [b[l] - b[k], b[l + 1] - b[k + 1], b[l + 2] - b[k + 2]];
  const [wx, wy, wz] = [a[i] - b[k], a[i + 1] - b[k + 1], a[i + 2] - b[k + 2]];
  const uu = ux * ux + uy * uy + uz * uz;
  const vv = vx * vx + vy * vy + vz * vz;
  const uv = ux * vx + uy * vy + uz * vz;
  const uw = ux * wx + uy * wy + uz * wz;
  const vw = vx * wx + vy * wy + vz * wz;
  const den = uu * vv - uv * uv;
  const unit = (v: number) => Math.min(1, Math.max(0, v));
  let s = den > 1e-9 ? unit((uv * vw - uw * vv) / den) : 0;
  let t = (uv * s + vw) / vv;
  if (t < 0 || t > 1) {
    t = unit(t);
    s = unit((uv * t - uw) / uu);
  }
  return Math.hypot(wx + ux * s - vx * t, wy + uy * s - vy * t, wz + uz * s - vz * t);
}

const soles = [new Float64Array(9), new Float64Array(9)];
/** 芝に平らに置いた 2 つの足の、すき間（m。重なっていれば負）。x・z は足の裏の中心、yaw は足の向き */
export function soleGap(a: { x: number; z: number; yaw: number }, b: { x: number; z: number; yaw: number }): number {
  [a, b].forEach((f, k) => {
    const [sn, cs] = [Math.sin(f.yaw), Math.cos(f.yaw)];
    [HEEL[2], BALL[2], TIP[2]].forEach((z, i) => {
      soles[k][i * 3] = f.x + sn * (z - MID_Z);
      soles[k][i * 3 + 2] = f.z + cs * (z - MID_Z);
    });
  });
  let gap = 9;
  for (const [i, r] of [[0, FOOT_R[0]], [3, FOOT_R[1]]] as const) for (const [k, o] of [[0, FOOT_R[0]], [3, FOOT_R[1]]] as const) gap = Math.min(gap, between(soles[0], i, i + 3, soles[1], k, k + 3) - r - o);
  return gap;
}
/** 左右の脚（膝から下）の表面どうしの間（m）。重なっていれば負 */
export function legGap(a: Float64Array, b: Float64Array): number {
  let gap = 9;
  for (const [i, j, r] of LEG_RODS) for (const [k, l, o] of LEG_RODS) gap = Math.min(gap, between(a, i, j, b, k, l) - r - o);
  return gap;
}

/** 足の表面から、点までの間（m）。中に入っていれば負 */
export const footGap = (f: Float64Array, o: number, x: number, y: number, z: number): number =>
  Math.min(near(f, o, o + 3, x, y, z) - FOOT_R[0], near(f, o + 3, o + 6, x, y, z) - FOOT_R[1]);

/** 動きの中の時刻 u の、足の 3 点（動きの中の座標） */
export function footAt(clip: InfoClip, side: 0 | 1, u: number, out: Float64Array): boolean {
  const { rot, pel, root, dur } = clip;
  const n = clip.frames ?? 0;
  if (!rot || !pel || n < 2) return false;
  const f = Math.min(n - 1, Math.max(0, (u / dur) * (n - 1)));
  const i = Math.min(n - 2, Math.floor(f));
  const k = f - i;
  const mix = (a: Float32Array, w: number, c: number) => a[i * w + c] + (a[(i + 1) * w + c] - a[i * w + c]) * k;
  const NQ = JOINT_COUNT * 4;
  const q = new Float64Array(NQ);
  for (let j = 0; j < NQ; j += 4) {
    let dot = 0;
    for (let c = 0; c < 4; c++) dot += rot[i * NQ + j + c] * rot[(i + 1) * NQ + j + c];
    let l = 0;
    for (let c = 0; c < 4; c++) {
      q[j + c] = rot[i * NQ + j + c] * (1 - k) + rot[(i + 1) * NQ + j + c] * (dot < 0 ? -k : k);
      l += q[j + c] * q[j + c];
    }
    l = 1 / Math.sqrt(l || 1);
    for (let c = 0; c < 4; c++) q[j + c] *= l;
  }
  const G = new Float64Array(NQ);
  const P = new Float64Array(JOINT_COUNT * 3);
  solveFK(q, 0, mix(pel, 3, 0), mix(pel, 3, 1), mix(pel, 3, 2), LOWER_JOINTS, G, P);
  footShape(G, P, side, out, 0);
  const [rx, rz, ry] = root ? [mix(root, 3, 0), mix(root, 3, 1), mix(root, 3, 2)] : [0, 0, 0];
  const [cs, sn] = [Math.cos(ry), Math.sin(ry)];
  for (let p = 0; p < 9; p += 3) {
    const [x, z] = [out[p], out[p + 2]];
    out[p] = rx + cs * x + sn * z;
    out[p + 2] = rz - sn * x + cs * z;
  }
  return true;
}

/** 動きの中の時刻 u に、その足が地面にあるか */
/** 頭の骨から見た、頭の中心（目の高さ） */
const HEAD_AT = [0, 0.1, 0.015] as const;

/**
 * 時刻 u に、顔を yaw（左 +）・tip（上 +）だけ振ったときの、頭の中心（out の 0〜2）と、顔の向き（3〜5 の単位ベクトル）。
 * 動きの中の座標。骨の値が無ければ false
 */
export function headAt(clip: InfoClip, u: number, yaw: number, tip: number, out: Float64Array): boolean {
  const { rot, pel, root, dur } = clip;
  const n = clip.frames ?? 0;
  if (!rot || !pel || n < 3) return false;
  const f = Math.min(n - 1.001, Math.max(0, (u / dur) * (n - 1)));
  const a = Math.floor(f);
  const k = f - a;
  const pose = createPose();
  const at = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    pose.pel[c] = pel[a * 3 + c] * (1 - k) + pel[a * 3 + 3 + c] * k;
    if (root) at[c] = root[a * 3 + c] * (1 - k) + root[a * 3 + 3 + c] * k;
  }
  for (let j = 0; j < JOINT_COUNT; j++) {
    const o = (a * JOINT_COUNT + j) * 4;
    const p = o + JOINT_COUNT * 4;
    const side = rot[o] * rot[p] + rot[o + 1] * rot[p + 1] + rot[o + 2] * rot[p + 2] + rot[o + 3] * rot[p + 3] < 0 ? -k : k;
    let l = 0;
    for (let c = 0; c < 4; c++) l += (pose.rot[j * 4 + c] = rot[o + c] * (1 - k) + rot[p + c] * side) ** 2;
    for (let c = 0; c < 4; c++) pose.rot[j * 4 + c] /= Math.sqrt(l);
  }
  turnFace(pose, yaw, -tip);
  const G = new Float64Array(JOINT_COUNT * 4);
  const P = new Float64Array(JOINT_COUNT * 3);
  solveFK(pose.rot, 0, pose.pel[0], pose.pel[1], pose.pel[2], ALL_JOINTS, G, P);
  qRot(G, J.head * 4, HEAD_AT[0], HEAD_AT[1], HEAD_AT[2], out, 0);
  qRot(G, J.head * 4, 0, 0, 1, out, 3);
  const x = P[J.head * 3] + out[0];
  const z = P[J.head * 3 + 2] + out[2];
  const [cs, sn] = [Math.cos(at[2]), Math.sin(at[2])];
  out[0] = at[0] + cs * x + sn * z;
  out[1] += P[J.head * 3 + 1];
  out[2] = at[1] - sn * x + cs * z;
  const [fx, fz] = [out[3], out[5]];
  out[3] = cs * fx + sn * fz;
  out[5] = -sn * fx + cs * fz;
  return true;
}

export function planted(info: ClipInfo, side: 0 | 1, u: number): boolean {
  // 始まるのを待つ間・終わったあとは、端の形のまま止まっている
  const t = Math.min(info.dur, Math.max(0, u));
  for (const s of info.spans[side]) if (t >= s.from - 1e-3 && t <= s.to + 1e-3) return true;
  return false;
}

/** u のあと（before なら前）の、いちばん近い「足が着く」時刻と、その足 */
export function landing(info: ClipInfo, u: number, before = false): { side: 0 | 1; at: number } | null {
  let best: { side: 0 | 1; at: number } | null = null;
  for (const side of [0, 1] as const) {
    for (const s of info.spans[side]) {
      if (before ? s.from > u || s.from <= 0 : s.from <= u) continue;
      if (!best || (before ? s.from > best.at : s.from < best.at)) best = { side, at: s.from };
    }
  }
  return best;
}
