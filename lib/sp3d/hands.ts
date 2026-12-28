/**
 * 手首のしなりと、指の開き（正本は specs/sp3d-models.md §18）。three.js に依存しない。
 *
 * 動きのファイルの手は、前腕に固まって付いている。そのままだと、腕を速く振っても手が板のように見える。
 * 手の重さのぶんだけ、腕の振りが切り返す所で手が先へ残り、すぐ戻る。その折れを、手首の加速度から足す。
 * 指は、腕が速く動く間は少し開き、人と左右で握りの深さを変える。
 */
import { norm, qAxis, qMul, qRot, solveFK, type Nums } from "./body";
import { blur } from "./footwork";
import { JOINT_COUNT, RIG_TABLE, jointIndex } from "./rig";

const FPS = 60;
const DEG = Math.PI / 180;
/** 手首の加速度 1m/s² あたりの折れ（ラジアン） */
const GIVE = 0.0058;
/** 折れの上限。手のひらの側・甲の側へは大きく、親指・小指の側へは小さく */
const MOST = [17 * DEG, 11 * DEG];
/** 遅れて付いてくる時間（秒） */
const LAG_S = 0.035;
/** 握りの深さの、人と左右での違い（指の付け根の曲げに足す） */
const GRIP = [-15 * DEG, 6 * DEG];
/** 腕が速い間に開くぶん。手首の速さ（m/s。体から見て） */
const OPEN = 15 * DEG;
const OPEN_MPS = [3.8, 7.5];
/** 指先の側の関節は、付け根よりこれだけ大きく曲がる */
const TIP = 1.25;

const CORE = ["Root", "pelvis", "spine_01", "spine_02", "spine_03"].map(jointIndex);
const HANDS = (["l", "r"] as const).map((s, k) => {
  const [hand, near, far] = [`hand_${s}`, `fingers_01_${s}`, `fingers_02_${s}`].map(jointIndex);
  const [a, b] = [RIG_TABLE[hand], RIG_TABLE[near]];
  const unit = (v: number[]) => {
    const l = norm(v[0], v[1], v[2]);
    return v.map((c) => c / l);
  };
  /** 指の向き・手のひらの向き・指を曲げる軸（手から見て） */
  const along = unit([b[2] - a[2], b[3] - a[3], b[4] - a[4]]);
  const side = k ? 1 : -1;
  const face = [side * 0.55, -0.62, -0.2];
  const d = face[0] * along[0] + face[1] * along[1] + face[2] * along[2];
  const palm = unit(face.map((v, c) => v - along[c] * d));
  const hinge = [along[1] * palm[2] - along[2] * palm[1], along[2] * palm[0] - along[0] * palm[2], along[0] * palm[1] - along[1] * palm[0]];
  return { hand, near, far, along, palm, hinge, joints: [...CORE, ...[`clavicle_${s}`, `upperarm_${s}`, `lowerarm_${s}`].map(jointIndex), hand] };
});

const smooth = (v: number): number => {
  const k = v < 0 ? 0 : v > 1 ? 1 : v;
  return k * k * (3 - 2 * k);
};
/** 上限の手前で、なだらかに止める */
const soft = (v: number, most: number): number => Math.sign(v) * most * (1 - Math.exp(-Math.abs(v) / most));

/**
 * rot（1 コマ JOINT_COUNT × 4）の手と指を書き換える。
 * loose = 手をゆるめてよい強さ（0〜1。ボールを持つ・捕る・投げる間は 0）、seed = 人ごとの違い（左右で 0〜1 を 2 つ）
 */
export function loosenHands(rot: Float32Array, pel: Nums, x: Nums, z: Nums, yaw: Nums, loose: Nums, seed: readonly [number, number]): void {
  const n = x.length;
  const G = new Float64Array(JOINT_COUNT * 4);
  const P = new Float64Array(JOINT_COUNT * 3);
  const q = new Float64Array(4);
  const v = new Float64Array(3);
  HANDS.forEach((h, s) => {
    /** 手首の場所（盤面の座標）と、体から見た場所 */
    const at = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    const own = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
    const turn = new Float64Array(n * 4);
    for (let i = 0; i < n; i++) {
      solveFK(rot, i * JOINT_COUNT * 4, pel[i * 3], pel[i * 3 + 1], pel[i * 3 + 2], h.joints, G, P);
      const [px, py, pz] = [P[h.hand * 3], P[h.hand * 3 + 1], P[h.hand * 3 + 2]];
      const [cs, sn] = [Math.cos(yaw[i]), Math.sin(yaw[i])];
      own[0][i] = px;
      own[1][i] = py;
      own[2][i] = pz;
      at[0][i] = x[i] + cs * px + sn * pz;
      at[1][i] = py;
      at[2][i] = z[i] - sn * px + cs * pz;
      qAxis(0, 1, 0, yaw[i], q, 0);
      qMul(q, 0, G, h.hand * 4, turn, i * 4);
    }
    const push = at.map((p) => {
      const a = new Float64Array(n);
      for (let i = 1; i < n - 1; i++) a[i] = (p[i + 1] - 2 * p[i] + p[i - 1]) * FPS * FPS;
      blur(a, 2, 2);
      return a;
    });
    const fast = new Float64Array(n);
    for (let i = 1; i < n; i++) fast[i] = smooth((norm(own[0][i] - own[0][i - 1], own[1][i] - own[1][i - 1], own[2][i] - own[2][i - 1]) * FPS - OPEN_MPS[0]) / (OPEN_MPS[1] - OPEN_MPS[0]));
    blur(fast, 5, 2);

    const follow = 1 - Math.exp(-1 / (FPS * LAG_S));
    let bend = 0;
    let lean = 0;
    for (let i = 0; i < n; i++) {
      // 手から見た加速度。手は、その逆へ残る
      q[0] = -turn[i * 4];
      q[1] = -turn[i * 4 + 1];
      q[2] = -turn[i * 4 + 2];
      q[3] = turn[i * 4 + 3];
      qRot(q, 0, push[0][i], push[1][i], push[2][i], v, 0);
      const back = -(v[0] * h.palm[0] + v[1] * h.palm[1] + v[2] * h.palm[2]) * GIVE;
      const across = -(v[0] * h.hinge[0] + v[1] * h.hinge[1] + v[2] * h.hinge[2]) * GIVE;
      bend += (soft(back, MOST[0]) - bend) * follow;
      lean += (soft(across, MOST[1]) - lean) * follow;
      const w = loose[i];
      if (w <= 0) continue;
      const o = i * JOINT_COUNT * 4;
      // 指の向きを、手のひらの側へ bend・曲げる軸の側へ lean だけ倒す（指の軸まわりには回さない）
      const [bx, by, bz] = [0, 1, 2].map((c) => (h.hinge[c] * bend - h.palm[c] * lean) * w);
      const a = norm(bx, by, bz);
      if (a > 1e-5) {
        qAxis(bx / a, by / a, bz / a, a, q, 0);
        qMul(rot, o + h.hand * 4, q, 0, rot, o + h.hand * 4);
      }
      const t = i / FPS;
      const grip = (GRIP[0] + (GRIP[1] - GRIP[0]) * seed[s] + 4 * DEG * Math.sin(t * (0.9 + seed[s] * 0.7) + seed[s] * 9) - OPEN * fast[i]) * w;
      for (const [j, k] of [[h.near, 1], [h.far, TIP]]) {
        qAxis(h.hinge[0], h.hinge[1], h.hinge[2], grip * k, q, 0);
        qMul(rot, o + j * 4, q, 0, rot, o + j * 4);
      }
    }
  });
}
