/**
 * 動き（クリップ）から、ある瞬間の姿勢を作る純粋な計算。three.js に依存しない。
 *
 * three の AnimationMixer を使わないのは、再生バーでどこへ飛んでも同じ時刻なら必ず同じ姿勢に
 * するため（ミキサーは「前のコマからの積み上げ」で姿勢が決まる）と、22 人ぶんを軽く回すため。
 */
import { qMul, qRot } from "./body";
import { J, JOINT_COUNT, UPPER_BODY } from "./rig";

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
  /** 横へ跳ぶ・倒れる動きで、押す足が芝を離れる瞬間（秒）。横へ動く量の伸び縮みは、これより後だけに掛ける */
  off?: number;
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

/** 姿勢 out を、姿勢 to へ割合 k だけ近づける（腰の位置も） */
export function mixPose(out: Pose, to: Pose, k: number): void {
  const [a, b] = [out.rot, to.rot];
  for (let o = 0; o < a.length; o += 4) {
    const w = a[o] * b[o] + a[o + 1] * b[o + 1] + a[o + 2] * b[o + 2] + a[o + 3] * b[o + 3] < 0 ? -k : k;
    let n = 0;
    for (let c = o; c < o + 4; c++) n += (a[c] = a[c] * (1 - k) + b[c] * w) ** 2;
    n = 1 / Math.sqrt(n || 1);
    for (let c = o; c < o + 4; c++) a[c] *= n;
  }
  for (let c = 0; c < 3; c++) out.pel[c] += (to.pel[c] - out.pel[c]) * k;
}

/**
 * 4 つのコマを通る、なめらかな曲線の重み（k = 真ん中の 2 つの間の割合）。
 * まっすぐ結ぶと、ゆっくり再生したときに、コマの変わり目ごとに速さが飛ぶ（蹴る足がカクカク見える）
 */
export function curve(k: number, out: Float64Array | number[]): void {
  const k2 = k * k;
  const k3 = k2 * k;
  out[0] = -0.5 * k3 + k2 - 0.5 * k;
  out[1] = 1.5 * k3 - 2.5 * k2 + 1;
  out[2] = -1.5 * k3 + 2 * k2 + 0.5 * k;
  out[3] = 0.5 * k3 - 0.5 * k2;
}

const at4: [number, number, number, number] = [0, 0, 0, 0];
const w4 = new Float64Array(4);

/** クリップの中の時刻 → 前後 4 つのコマの番号（at4）と、その重み（w4） */
function framesAt(clip: ClipData, time: number): void {
  const [a, b, k] = frameAt(clip, time);
  const last = clip.frames - 1;
  // くり返す動きは、終わりのコマ = 始まりのコマ
  at4[0] = a > 0 ? a - 1 : clip.meta.loop ? Math.max(0, last - 1) : 0;
  at4[1] = a;
  at4[2] = b;
  at4[3] = b < last ? b + 1 : clip.meta.loop ? Math.min(1, last) : last;
  curve(k, w4);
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

const acc = new Float32Array(JOINT_COUNT * 4);
const wsum = new Float32Array(JOINT_COUNT);

/** 走りながら上半身の動きを重ねる間も残す、走りの胸のねじれの割合 */
const CHEST_KEEP = 0.6;
const link = new Float64Array(8);
const side = new Float64Array(3);
/** 移動の動きの、腰の向き・傾きと、胸の向き・傾き（ラジアン。基準の点から見て） */
const swing = new Float64Array(4);

/** 混ぜ終わった移動の姿勢（acc）から、swing を読む。k = 移動の割合 */
function readSwing(k: number): void {
  const put = (o: number) => {
    qRot(link, 0, 1, 0, 0, side, 0);
    swing[o] = Math.atan2(-side[2], side[0]) * k;
    swing[o + 1] = Math.asin(Math.max(-1, Math.min(1, side[1]))) * k;
  };
  for (let c = 0; c < 4; c++) link[c] = acc[J.pelvis * 4 + c];
  put(0);
  for (const j of [J.spine1, J.spine2, J.spine3]) {
    qMul(link, 0, acc, j * 4, link, 4);
    for (let c = 0; c < 4; c++) link[c] = link[4 + c];
  }
  put(2);
}

/**
 * いくつかの動きを重みで混ぜて、1 つの姿勢にする。重みの合計は 1 でなくてよい（骨ごとに正規化）。
 * 上半身だけの重ね（upper）は、上半身の骨では「それまでの姿勢を、その重みのぶんだけ置き換える」。
 * 重ねる動きは、腰を止めて作ってある。走る腰に載せると、胸と頭が腰といっしょに左右へ振れるので、
 * 腰の振れを胸で打ち消して、走りの胸のねじれ（腰と逆）を少し足す
 */
export function samplePose(layers: readonly PoseLayer[], out: Pose): void {
  acc.fill(0);
  wsum.fill(0);
  let px = 0;
  let py = 0;
  let pz = 0;
  let pw = 0;
  let going = 0;
  let over = 0;
  for (const L of layers) {
    if (L.weight <= 0.0005) continue;
    if (L.upper) {
      if (L.clip.meta.kind !== "loco") over = 1 - (1 - over) * (1 - Math.min(1, L.weight));
      continue;
    }
    if (L.clip.meta.kind === "loco") going += L.weight;
    addLayer(L, L.weight, null);
    // at4・w4 は、addLayer が決めた物
    const pel = L.clip.pel;
    for (let f = 0; f < 4; f++) {
      const w = w4[f] * L.weight;
      const o = at4[f] * 3;
      px += pel[o] * w;
      py += pel[o + 1] * w;
      pz += pel[o + 2] * w;
    }
    pw += L.weight;
  }
  normalizeAcc();
  const sways = over > 0.001 && going > 0.001;
  if (sways) readSwing((over * going) / pw);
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
  if (sways) {
    const [yaw, roll] = [swing[2] * CHEST_KEEP, swing[3] * CHEST_KEEP];
    addRotation(out, J.spine1, 0, yaw - swing[0], roll - swing[1]);
    addRotation(out, J.neck, 0, -yaw, -roll);
  }
}

function addLayer(L: PoseLayer, w: number, mask: readonly boolean[] | null): void {
  framesAt(L.clip, L.time);
  const r = L.clip.rot;
  // 1 人ぶんを作る間に何十万回も通るので、4 つのコマを並べて書く（くり返しにすると 2 倍かかる）
  const F0 = at4[0] * JOINT_COUNT * 4;
  const M = at4[1] * JOINT_COUNT * 4;
  const F2 = at4[2] * JOINT_COUNT * 4;
  const F3 = at4[3] * JOINT_COUNT * 4;
  const k0 = w4[0];
  const k1 = w4[1];
  const k2 = w4[2];
  const k3 = w4[3];
  for (let j = 0; j < JOINT_COUNT; j++) {
    if (mask && !mask[j]) continue;
    const o = j * 4;
    const ax = r[M + o];
    const ay = r[M + o + 1];
    const az = r[M + o + 2];
    const aw = r[M + o + 3];
    const bx = r[F0 + o];
    const by = r[F0 + o + 1];
    const bz = r[F0 + o + 2];
    const bw = r[F0 + o + 3];
    const cx = r[F2 + o];
    const cy = r[F2 + o + 1];
    const cz = r[F2 + o + 2];
    const cw = r[F2 + o + 3];
    const dx = r[F3 + o];
    const dy = r[F3 + o + 1];
    const dz = r[F3 + o + 2];
    const dw = r[F3 + o + 3];
    // どのコマも、真ん中のコマと同じ側へそろえる
    const v0 = ax * bx + ay * by + az * bz + aw * bw < 0 ? -k0 : k0;
    const v2 = ax * cx + ay * cy + az * cz + aw * cw < 0 ? -k2 : k2;
    const v3 = ax * dx + ay * dy + az * dz + aw * dw < 0 ? -k3 : k3;
    let x = bx * v0 + ax * k1 + cx * v2 + dx * v3;
    let y = by * v0 + ay * k1 + cy * v2 + dy * v3;
    let z = bz * v0 + az * k1 + cz * v2 + dz * v3;
    let q = bw * v0 + aw * k1 + cw * v2 + dw * v3;
    // 同じ側へそろえてから足す（逆側だと打ち消し合う）。どの動きも、骨の回りは基準の姿勢から 158 度までなので、
    // いつも w ≧ 0 の側にする。それまでに足した物に合わせると、上げた腕と下ろした腕（180 度近い差）の間で、回る向きが 1 コマで入れ替わる
    const s = q < 0 ? -w : w;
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
    const n = Math.sqrt(acc[o] ** 2 + acc[o + 1] ** 2 + acc[o + 2] ** 2 + acc[o + 3] ** 2);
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

/** 顔を yaw（左 +）・pitch（下 +）だけ振る。胸の上・首・頭に分ける */
export function turnFace(pose: Pose, yaw: number, pitch: number): void {
  addRotation(pose, J.spine3, 0, yaw * 0.2, 0);
  addRotation(pose, J.neck, pitch * 0.4, yaw * 0.35, 0);
  addRotation(pose, J.head, pitch * 0.6, yaw * 0.45, 0);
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
