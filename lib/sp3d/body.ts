/**
 * 体の計算：骨の向きと位置（FK）・脚の逆算（IK）・足の裏（正本は specs/sp3d-models.md §18）。three.js に依存しない。
 *
 * 四元数は (x, y, z, w)。どれも配列の「o 番目から」を読み書きするだけで、計算のたびに物を作らない
 * （22 人 × 数百コマぶんを、開いたときにまとめて計算するため）。
 */
import { JOINT_COUNT, JOINT_PARENT, RIG_TABLE, jointIndex } from "./rig";

export type Nums = Float32Array | Float64Array;

/** 親から見た、骨の位置 */
const OFF = (() => {
  const out = new Float64Array(JOINT_COUNT * 3);
  RIG_TABLE.forEach(([, p, x, y, z], i) => {
    const q = p < 0 ? null : RIG_TABLE[p];
    out[i * 3] = x - (q ? q[2] : 0);
    out[i * 3 + 1] = y - (q ? q[3] : 0);
    out[i * 3 + 2] = z - (q ? q[4] : 0);
  });
  return out;
})();

export function qMul(a: Nums, i: number, b: Nums, j: number, out: Nums, o: number): void {
  const ax = a[i];
  const ay = a[i + 1];
  const az = a[i + 2];
  const aw = a[i + 3];
  const bx = b[j];
  const by = b[j + 1];
  const bz = b[j + 2];
  const bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** a の逆 × b */
export function qInvMul(a: Nums, i: number, b: Nums, j: number, out: Nums, o: number): void {
  const ax = -a[i];
  const ay = -a[i + 1];
  const az = -a[i + 2];
  const aw = a[i + 3];
  const bx = b[j];
  const by = b[j + 1];
  const bz = b[j + 2];
  const bw = b[j + 3];
  out[o] = aw * bx + ax * bw + ay * bz - az * by;
  out[o + 1] = aw * by - ax * bz + ay * bw + az * bx;
  out[o + 2] = aw * bz + ax * by - ay * bx + az * bw;
  out[o + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** 向きを回す */
export function qRot(q: Nums, i: number, x: number, y: number, z: number, out: Nums, o: number): void {
  const qx = q[i];
  const qy = q[i + 1];
  const qz = q[i + 2];
  const qw = q[i + 3];
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[o] = x + qw * tx + qy * tz - qz * ty;
  out[o + 1] = y + qw * ty + qz * tx - qx * tz;
  out[o + 2] = z + qw * tz + qx * ty - qy * tx;
}

/** 直交する 3 つの軸（列）→ 四元数 */
function qBasis(
  xx: number, xy: number, xz: number,
  yx: number, yy: number, yz: number,
  zx: number, zy: number, zz: number,
  out: Nums, o: number
): void {
  const tr = xx + yy + zz;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    out[o + 3] = 0.25 / s;
    out[o] = (yz - zy) * s;
    out[o + 1] = (zx - xz) * s;
    out[o + 2] = (xy - yx) * s;
  } else if (xx > yy && xx > zz) {
    const s = 2 * Math.sqrt(1 + xx - yy - zz);
    out[o + 3] = (yz - zy) / s;
    out[o] = 0.25 * s;
    out[o + 1] = (yx + xy) / s;
    out[o + 2] = (zx + xz) / s;
  } else if (yy > zz) {
    const s = 2 * Math.sqrt(1 + yy - xx - zz);
    out[o + 3] = (zx - xz) / s;
    out[o] = (yx + xy) / s;
    out[o + 1] = 0.25 * s;
    out[o + 2] = (zy + yz) / s;
  } else {
    const s = 2 * Math.sqrt(1 + zz - xx - yy);
    out[o + 3] = (xy - yx) / s;
    out[o] = (zx + xz) / s;
    out[o + 1] = (zy + yz) / s;
    out[o + 2] = 0.25 * s;
  }
}

/** 長さ。Math.hypot は、桁あふれを避けるぶん何倍も遅いので、コマごとに回す所では使わない */
export const norm = (x: number, y: number, z = 0, w = 0): number => Math.sqrt(x * x + y * y + z * z + w * w);

/** 軸（x, y, z）のまわりに a ラジアン回す四元数。軸は長さ 1 */
export function qAxis(x: number, y: number, z: number, a: number, out: Nums, o: number): void {
  const s = Math.sin(a / 2);
  out[o] = x * s;
  out[o + 1] = y * s;
  out[o + 2] = z * s;
  out[o + 3] = Math.cos(a / 2);
}

/** joints の順に（親が先）、骨の向き G と位置 P を求める。腰の位置は (px, py, pz) */
export function solveFK(rot: Nums, ro: number, px: number, py: number, pz: number, joints: readonly number[], G: Nums, P: Nums): void {
  for (const j of joints) {
    const p = JOINT_PARENT[j];
    const g = j * 4;
    const v = j * 3;
    if (p < 0) {
      for (let k = 0; k < 4; k++) G[g + k] = rot[ro + g + k];
      P[v] = P[v + 1] = P[v + 2] = 0;
      continue;
    }
    qMul(G, p * 4, rot, ro + g, G, g);
    if (j === PELVIS) {
      P[v] = px;
      P[v + 1] = py;
      P[v + 2] = pz;
      continue;
    }
    qRot(G, p * 4, OFF[v], OFF[v + 1], OFF[v + 2], P, v);
    P[v] += P[p * 3];
    P[v + 1] += P[p * 3 + 1];
    P[v + 2] += P[p * 3 + 2];
  }
}

const PELVIS = jointIndex("pelvis");
const restAt = (n: string): [number, number, number] => {
  const r = RIG_TABLE[jointIndex(n)];
  return [r[2], r[3], r[4]];
};
const sub = (a: number[], b: number[]): number[] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const size = (a: number[]): number => Math.hypot(a[0], a[1], a[2]);

/** 左右の脚（0 = 左、1 = 右） */
export const LEGS = (["l", "r"] as const).map((s) => {
  const thigh = jointIndex(`thigh_${s}`);
  const calf = jointIndex(`calf_${s}`);
  const foot = jointIndex(`foot_${s}`);
  const toe = jointIndex(`ball_${s}`);
  /** 基準の姿勢での、骨の軸（y = 上へ、x = 膝の軸）を作る四元数の逆と、膝の軸 */
  const frame = (from: string, to: string) => {
    const d = sub(restAt(from), restAt(to));
    const l = size(d);
    const [yx, yy, yz] = d.map((v) => v / l);
    // x 軸（1,0,0）を y に直交させる
    let [xx, xy, xz] = [1 - yx * yx, -yx * yy, -yx * yz];
    const n = Math.hypot(xx, xy, xz);
    xx /= n;
    xy /= n;
    xz /= n;
    const zx = xy * yz - xz * yy;
    const zy = xz * yx - xx * yz;
    const zz = xx * yy - xy * yx;
    const q = new Float64Array(4);
    qBasis(xx, xy, xz, yx, yy, yz, zx, zy, zz, q, 0);
    return { inv: Float64Array.of(-q[0], -q[1], -q[2], q[3]), hinge: [xx, xy, xz] as const, len: l };
  };
  return {
    thigh,
    calf,
    foot,
    toe,
    upper: frame(`thigh_${s}`, `calf_${s}`),
    lower: frame(`calf_${s}`, `foot_${s}`),
  };
});

/** 脚を伸ばしきったときの、股関節から足首まで（m） */
export const LEG_REACH_M = (LEGS[0].upper.len + LEGS[0].lower.len) * 0.9985;
/** 腰から下の骨（FK の順） */
export const LOWER_JOINTS: readonly number[] = [0, PELVIS, ...LEGS.flatMap((l) => [l.thigh, l.calf, l.foot, l.toe])];
export const ALL_JOINTS: readonly number[] = RIG_TABLE.map((_, i) => i);

/** 足首から見た、足の裏の決まった点の前後（m。足の裏は足首の 9cm 下） */
export const ANKLE_H = RIG_TABLE[LEGS[0].foot][3];
/** 靴のポイントが芝に刺さる深さ（m）。体は、骨の計算の高さから、このぶん沈めて描く */
export const STUD_M = 0.011;
const HEEL_Z = -0.064;
const BALL_Z = RIG_TABLE[LEGS[0].toe][4] - RIG_TABLE[LEGS[0].foot][4];
const TOE_Z = 0.215;
/** 指の付け根から、つま先の先まで（m） */
export const TOE_LEN = TOE_Z - BALL_Z;
/** 平らに置いた足の裏の中心（足首から前へ） */
export const MID_Z = BALL_Z * 0.32;
const TOE_JOINT_Y = RIG_TABLE[LEGS[0].toe][3] - ANKLE_H;

/** 足の状態。x・z = 地面に触れている点（かかとか指の付け根）から決めた、足の裏の中心の置き場 */
export interface FootState {
  yaw: number;
  /** つま先を下げる向きが + */
  pitch: number;
  x: number;
  z: number;
  /** 足の裏の一番低い点の高さ */
  low: number;
  /** つま先の先が、かかとと指の付け根より、どれだけ低いか（つま先だけで立つ形） */
  sag: number;
}

/** 指が曲がり切ると、つま先の先だけで立つ。指の付け根がこれだけ浮いたら、置き場は、つま先の先で決める（m。間は少しずつ移す） */
const TIP_FROM = 0.007;
const TIP_OVER = 0.012;

const tmp = new Float64Array(12);
export function footState(G: Nums, P: Nums, side: 0 | 1, out: FootState): void {
  const leg = LEGS[side];
  const g = leg.foot * 4;
  const v = leg.foot * 3;
  // 向きは、足の横の軸から決める（つま先が真下を向いても、裏返らない）
  qRot(G, g, 1, 0, 0, tmp, 0);
  out.yaw = Math.atan2(-tmp[2], tmp[0]);
  qRot(G, g, 0, 0, 1, tmp, 0);
  out.pitch = Math.atan2(-tmp[1], tmp[0] * Math.sin(out.yaw) + tmp[2] * Math.cos(out.yaw));
  qRot(G, g, 0, -ANKLE_H, HEEL_Z, tmp, 3);
  qRot(G, g, 0, -ANKLE_H, BALL_Z, tmp, 6);
  qRot(G, leg.toe * 4, 0, -ANKLE_H - TOE_JOINT_Y, TOE_Z - BALL_Z, tmp, 9);
  const toeY = P[leg.toe * 3 + 1] + tmp[10];
  const sole = P[v + 1] + Math.min(tmp[4], tmp[7]);
  out.low = Math.min(sole, toeY);
  out.sag = sole - out.low;
  const heel = out.pitch < 0;
  const k = MID_Z - (heel ? HEEL_Z : BALL_Z);
  const o = heel ? 3 : 6;
  out.x = P[v] + tmp[o] + Math.sin(out.yaw) * k;
  out.z = P[v + 2] + tmp[o + 2] + Math.cos(out.yaw) * k;
  const w = heel ? 0 : Math.min(1, (P[v + 1] + tmp[7] - toeY - TIP_FROM) / TIP_OVER);
  if (w <= 0) return;
  const t = MID_Z - TOE_Z;
  out.x += (P[leg.toe * 3] + tmp[9] + Math.sin(out.yaw) * t - out.x) * w;
  out.z += (P[leg.toe * 3 + 2] + tmp[11] + Math.cos(out.yaw) * t - out.z) * w;
}

/** 靴のかかととつま先の、裏の位置（体から見た m。かかとの x, y, z、つま先の x, y, z の順） */
export function soleEnds(G: Nums, P: Nums, side: 0 | 1, out: Nums): void {
  const leg = LEGS[side];
  qRot(G, leg.foot * 4, 0, -ANKLE_H, HEEL_Z, out, 0);
  qRot(G, leg.toe * 4, 0, -ANKLE_H - TOE_JOINT_Y, TOE_Z - BALL_Z, out, 3);
  for (let k = 0; k < 3; k++) {
    out[k] += P[leg.foot * 3 + k];
    out[3 + k] += P[leg.toe * 3 + k];
  }
}

/** 膝の軸の向き（骨の向き G から） */
export function kneeAxis(G: Nums, side: 0 | 1, out: Nums, o: number): void {
  const leg = LEGS[side];
  const [x, y, z] = leg.upper.hinge;
  qRot(G, leg.thigh * 4, x, y, z, out, o);
}

/**
 * 股関節 H から足首 A へ、脚を曲げて届かせる。hinge = 膝の軸（右 → 左の向き。おおよそでよい）。
 * 届かないときは、伸ばしきった所で止める。腿とすねの向きを G に書き、足首の位置を P に書く
 */
export function solveLeg(
  G: Nums, P: Nums, side: 0 | 1,
  ax: number, ay: number, az: number,
  hx: number, hy: number, hz: number
): void {
  const leg = LEGS[side];
  const a = leg.upper.len;
  const b = leg.lower.len;
  const h = leg.thigh * 3;
  let dx = ax - P[h];
  let dy = ay - P[h + 1];
  let dz = az - P[h + 2];
  let l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
  dx /= l;
  dy /= l;
  dz /= l;
  l = Math.max(0.2, Math.min(LEG_REACH_M, l));
  const c = Math.max(-1, Math.min(1, (a * a + l * l - b * b) / (2 * a * l)));
  const s = Math.sqrt(1 - c * c);
  // 膝の向き = 進む向き × 膝の軸
  let px = dy * hz - dz * hy;
  let py = dz * hx - dx * hz;
  let pz = dx * hy - dy * hx;
  const n = Math.sqrt(px * px + py * py + pz * pz) || 1;
  px /= n;
  py /= n;
  pz /= n;
  // 直した膝の軸
  const jx = py * dz - pz * dy;
  const jy = pz * dx - px * dz;
  const jz = px * dy - py * dx;
  const tx = dx * c + px * s;
  const ty = dy * c + py * s;
  const tz = dz * c + pz * s;
  const k = leg.calf * 3;
  P[k] = P[h] + tx * a;
  P[k + 1] = P[h + 1] + ty * a;
  P[k + 2] = P[h + 2] + tz * a;
  const f = leg.foot * 3;
  P[f] = P[h] + dx * l;
  P[f + 1] = P[h + 1] + dy * l;
  P[f + 2] = P[h + 2] + dz * l;
  bone(-tx, -ty, -tz, jx, jy, jz, leg.upper.inv, G, leg.thigh * 4);
  bone((P[k] - P[f]) / b, (P[k + 1] - P[f + 1]) / b, (P[k + 2] - P[f + 2]) / b, jx, jy, jz, leg.lower.inv, G, leg.calf * 4);
}

const basis = new Float64Array(4);
function bone(yx: number, yy: number, yz: number, xx: number, xy: number, xz: number, inv: Nums, G: Nums, o: number): void {
  const zx = xy * yz - xz * yy;
  const zy = xz * yx - xx * yz;
  const zz = xx * yy - xy * yx;
  qBasis(xx, xy, xz, yx, yy, yz, zx, zy, zz, basis, 0);
  qMul(basis, 0, inv, 0, G, o);
}
