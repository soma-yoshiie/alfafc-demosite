/**
 * 動きのファイル（public/models/v2/motions.bin）を読む。three.js に依存しない。
 *
 * 中身は「見出し（JSON）＋ 圧縮した回転と位置」。glTF のアニメーションにしないのは、骨 29 本 ×
 * 動き 30 個ぶんの索引だけで 200KB を超えるため（この形なら全部で 200KB 前後）。
 *   先頭 4 バイト "ALM1" / 次の 4 バイト = 見出しの長さ / 見出し / 4 バイト境界から中身
 * 回転は「骨ごとに、時間の順」に並べて圧縮してある（となり合う値が近いほどよく縮む）。
 */
import { JOINT_COUNT, JOINT_NAMES } from "./rig";
import type { ClipData, ClipMeta } from "./pose";

/** meshoptimizer の復号器のうち、使う関数だけ */
export interface MeshoptLike {
  ready: Promise<unknown>;
  decodeGltfBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, mode: string, filter?: string): void;
}

/** [中身の先頭からの位置, 圧縮後の長さ, 個数] */
type Block = [number, number, number];
interface ClipEntry {
  name: string;
  dur: number;
  frames: number;
  meta: ClipMeta;
  rot: Block;
  pel: Block;
  root: Block | null;
}
export interface MotionHeader {
  version: 1;
  joints: string[];
  clips: ClipEntry[];
}

export async function parseMotions(buf: ArrayBuffer, decoder: MeshoptLike): Promise<Map<string, ClipData>> {
  await decoder.ready;
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "ALM1") throw new Error("動きのファイルの形式が違います");
  const len = view.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len))) as MotionHeader;
  const start = (8 + len + 3) & ~3;
  const order = JOINT_NAMES.map((n) => head.joints.indexOf(n));
  const nj = head.joints.length;
  const read = (b: Block, size: number, filter: string): Uint8Array => {
    const out = new Uint8Array(b[2] * size);
    decoder.decodeGltfBuffer(out, b[2], size, new Uint8Array(buf, start + b[0], b[1]), "ATTRIBUTES", filter);
    return out;
  };
  const vec3 = (b: Block): Float32Array => new Float32Array(read(b, 12, "EXPONENTIAL").buffer);
  const out = new Map<string, ClipData>();
  for (const c of head.clips) {
    const q = new Int16Array(read(c.rot, 8, "QUATERNION").buffer);
    const rot = new Float32Array(c.frames * JOINT_COUNT * 4);
    for (let j = 0; j < JOINT_COUNT; j++) {
      const s = order[j];
      for (let f = 0; f < c.frames; f++) {
        const o = (f * JOINT_COUNT + j) * 4;
        if (s < 0) {
          rot[o + 3] = 1;
          continue;
        }
        const i = (s * c.frames + f) * 4;
        const n = Math.hypot(q[i], q[i + 1], q[i + 2], q[i + 3]) || 1;
        for (let k = 0; k < 4; k++) rot[o + k] = q[i + k] / n;
      }
    }
    if (nj * c.frames !== c.rot[2]) throw new Error(`動き ${c.name} の長さが合いません`);
    out.set(c.name, {
      name: c.name,
      dur: c.dur,
      frames: c.frames,
      rot,
      pel: vec3(c.pel),
      root: c.root ? vec3(c.root) : null,
      meta: c.meta,
    });
  }
  return out;
}
