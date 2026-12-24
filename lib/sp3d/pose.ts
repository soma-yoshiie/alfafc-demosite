/**
 * 動き（クリップ）から、ある瞬間の姿勢を作る純粋な計算。three.js に依存しない。
 *
 * three の AnimationMixer を使わないのは、再生バーでどこへ飛んでも同じ時刻なら必ず同じ姿勢に
 * するため（ミキサーは「前のコマからの積み上げ」で姿勢が決まる）と、22 人ぶんを軽く回すため。
 */
import { JOINT_COUNT, UPPER_BODY } from "./rig";

/** 動きの付録（ボールに触れる瞬間・歩幅など）。モデルのファイルの extras に入れてある */
export interface ClipMeta {
  /** くり返す動きか */
  loop: boolean;
  /** 種類（loco = 移動 / idle = 立つ / act = 1 回の動作 / hold = 終わりの姿勢で止まる動作） */
  kind: "loco" | "idle" | "act" | "hold";
  /** 1 周で進む距離（m）と、そのときの速さ（m/s）。移動の動きだけ */
  cycleM?: number;
  speed?: number;
  /** 体の向きに対して進む向き（移動の動きだけ） */
  dir?: "f" | "b" | "l" | "r";
  /** ボールに触れる瞬間（秒）と、そのときのボールの位置（足元の基準点から。x=左, y=高さ, z=前） */
  contact?: number;
  ball?: [number, number, number];
}

export interface ClipData {
  name: string;
  dur: number;
  frames: number;
  /** frames × 骨 × 4（x, y, z, w） */
  rot: Float32Array;
  /** frames × 3。腰の位置（足元の基準点から） */
  pel: Float32Array;
  /** frames × 3。足元の基準点の動き（x, z, 向き）。その場の動きは null */
  root: Float32Array | null;
  meta: ClipMeta;
}

export interface PoseLayer {
  clip: ClipData;
  /** クリップの中の時刻（秒）。くり返す動きは自動で巻き戻す */
  time: number;
  weight: number;
  /** 上半身だけに重ねる */
  upper?: boolean;
}

export interface Pose {
  rot: Float32Array;
  pel: Float32Array;
}

export function createPose(): Pose {
  const rot = new Float32Array(JOINT_COUNT * 4);
  for (let j = 0; j < JOINT_COUNT; j++) rot[j * 4 + 3] = 1;
  return { rot, pel: new Float32Array([0, 0.97, 0]) };
}

/** クリップの中の時刻 → コマの番号と間の割合 */
function frameAt(clip: ClipData, time: number): [number, number, number] {
  const last = clip.frames - 1;
  if (last <= 0) return [0, 0, 0];
  let t = time;
  if (clip.meta.loop) {
    t = t % clip.dur;
    if (t < 0) t += clip.dur;
  } else if (t < 0) t = 0;
  else if (t > clip.dur) t = clip.dur;
  const f = (t / clip.dur) * last;
  const a = Math.min(last, Math.floor(f));
  return [a, Math.min(last, a + 1), f - a];
}

/** 足元の基準点の動き（x, z, 向き）を読む。無い動きは 0 */
export function sampleRoot(clip: ClipData, time: number, out: [number, number, number]): void {
  if (!clip.root) {
    out[0] = out[1] = out[2] = 0;
    return;
  }
  const [a, b, k] = frameAt(clip, time);
  for (let i = 0; i < 3; i++) {
    const p = clip.root[a * 3 + i];
    out[i] = p + (clip.root[b * 3 + i] - p) * k;
  }
}

const acc = new Float32Array(JOINT_COUNT * 4);
const wsum = new Float32Array(JOINT_COUNT);

/**
 * いくつかの動きを重みで混ぜて、1 つの姿勢にする。重みの合計は 1 でなくてよい（骨ごとに正規化）。
 * 上半身だけの重ね（upper）は、上半身の骨では「それまでの姿勢を、その重みのぶんだけ置き換える」。
 */
export function samplePose(layers: readonly PoseLayer[], out: Pose): void {
  acc.fill(0);
  wsum.fill(0);
  let px = 0;
  let py = 0;
  let pz = 0;
  let pw = 0;
  for (const L of layers) {
    if (L.weight <= 0.0005 || L.upper) continue;
    addLayer(L, L.weight, null);
    const [a, b, k] = frameAt(L.clip, L.time);
    const pel = L.clip.pel;
    px += (pel[a * 3] + (pel[b * 3] - pel[a * 3]) * k) * L.weight;
    py += (pel[a * 3 + 1] + (pel[b * 3 + 1] - pel[a * 3 + 1]) * k) * L.weight;
    pz += (pel[a * 3 + 2] + (pel[b * 3 + 2] - pel[a * 3 + 2]) * k) * L.weight;
    pw += L.weight;
  }
  normalizeAcc();
  for (const L of layers) {
    if (L.weight <= 0.0005 || !L.upper) continue;
    const w = Math.min(1, L.weight);
    for (let j = 0; j < JOINT_COUNT; j++) {
      if (!UPPER_BODY[j]) continue;
      const o = j * 4;
      for (let i = 0; i < 4; i++) acc[o + i] *= 1 - w;
      wsum[j] = 1 - w;
    }
    addLayer(L, w, UPPER_BODY);
    normalizeAcc();
  }
  out.rot.set(acc);
  if (pw > 0) {
    out.pel[0] = px / pw;
    out.pel[1] = py / pw;
    out.pel[2] = pz / pw;
  }
}

function addLayer(L: PoseLayer, w: number, mask: readonly boolean[] | null): void {
  const [a, b, k] = frameAt(L.clip, L.time);
  const r = L.clip.rot;
  const A = a * JOINT_COUNT * 4;
  const B = b * JOINT_COUNT * 4;
  for (let j = 0; j < JOINT_COUNT; j++) {
    if (mask && !mask[j]) continue;
    const o = j * 4;
    const ax = r[A + o];
    const ay = r[A + o + 1];
    const az = r[A + o + 2];
    const aw = r[A + o + 3];
    let bx = r[B + o];
    let by = r[B + o + 1];
    let bz = r[B + o + 2];
    let bw = r[B + o + 3];
    if (ax * bx + ay * by + az * bz + aw * bw < 0) {
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    let x = ax + (bx - ax) * k;
    let y = ay + (by - ay) * k;
    let z = az + (bz - az) * k;
    let q = aw + (bw - aw) * k;
    // それまでに足した向きと同じ側へそろえてから足す（逆側だと打ち消し合う）
    const s = acc[o] * x + acc[o + 1] * y + acc[o + 2] * z + acc[o + 3] * q < 0 ? -w : w;
    x *= s;
    y *= s;
    z *= s;
    q *= s;
    acc[o] += x;
    acc[o + 1] += y;
    acc[o + 2] += z;
    acc[o + 3] += q;
    wsum[j] += w;
  }
}

function normalizeAcc(): void {
  for (let j = 0; j < JOINT_COUNT; j++) {
    const o = j * 4;
    const n = Math.hypot(acc[o], acc[o + 1], acc[o + 2], acc[o + 3]);
    if (n < 1e-6) {
      acc[o] = acc[o + 1] = acc[o + 2] = 0;
      acc[o + 3] = 1;
      continue;
    }
    acc[o] /= n;
    acc[o + 1] /= n;
    acc[o + 2] /= n;
    acc[o + 3] /= n;
  }
}

/** 骨 j の回転に、モデルの軸での回転（オイラー角 x→y→z の小さな角度）を前から掛ける。首の向き・体の傾きの微調整用 */
export function addRotation(pose: Pose, j: number, rx: number, ry: number, rz: number): void {
  const cx = Math.cos(rx / 2);
  const sx = Math.sin(rx / 2);
  const cy = Math.cos(ry / 2);
  const sy = Math.sin(ry / 2);
  const cz = Math.cos(rz / 2);
  const sz = Math.sin(rz / 2);
  // q = Qy * Qx * Qz（向き → 前後 → 左右の順）
  const x = cy * sx * cz + sy * cx * sz;
  const y = sy * cx * cz - cy * sx * sz;
  const z = cy * cx * sz - sy * sx * cz;
  const w = cy * cx * cz + sy * sx * sz;
  const o = j * 4;
  const r = pose.rot;
  const bx = r[o];
  const by = r[o + 1];
  const bz = r[o + 2];
  const bw = r[o + 3];
  r[o] = w * bx + x * bw + y * bz - z * by;
  r[o + 1] = w * by - x * bz + y * bw + z * bx;
  r[o + 2] = w * bz + x * by - y * bx + z * bw;
  r[o + 3] = w * bw - x * bx - y * by - z * bz;
}
