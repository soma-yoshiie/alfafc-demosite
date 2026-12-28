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

/** 左右を入れかえた写しも使う動き（名前の後ろに _m が付く）。ファイルには入れず、読んだあとに作る */
const MIRRORED = ["header_run", "idle_stand", "idle_hips", "idle_one", "idle_ready", "idle_jockey", "flinch", "cheer", "joy", "joy_mate", "gk_down_r", "jump", "jump_late", "jump_late_b", "wall_jump", "wall_jump_b", "poke", "block", "rue_b", "joy_fist", "joy_point", "joy_wide", "joy_pump", "applaud", "hug_a", "hug_b", "hug_c", "hug_d"];
/** 右（_r）だけを入れてある動き。左（_l）は、その写し */
const SIDED = ["gk_dive", "gk_high", "gk_low", "gk_fall", "gk_tip", "gk_step", "gk_stepin", "gk_block"];
/** キーパーが倒れる動きの後ろに、芝をたたいて体を起こし、座る動き（gk_down_r と、その写し）をつなぐ。[倒れる動き, つなぐ所（秒）] */
const DOWN: [string, number][] = [
  ["gk_dive", 2.1],
  ["gk_high", 2.28],
  ["gk_low", 1.97],
  ["gk_fall", 1.86],
];
/** つなぎ目を混ぜる時間（秒） */
const JOIN_S = 0.25;
/** 反対側の骨 */
const TWIN = JOINT_NAMES.map((n) => JOINT_NAMES.indexOf(n.endsWith("_l") ? `${n.slice(0, -2)}_r` : n.endsWith("_r") ? `${n.slice(0, -2)}_l` : n));

function mirror(c: ClipData): ClipData {
  const rot = new Float32Array(c.rot.length);
  for (let i = 0; i < rot.length; i += 4) {
    const j = (i >> 2) % JOINT_COUNT;
    const s = i + (TWIN[j] - j) * 4;
    rot[i] = c.rot[s];
    rot[i + 1] = -c.rot[s + 1];
    rot[i + 2] = -c.rot[s + 2];
    rot[i + 3] = c.rot[s + 3];
  }
  const { ball } = c.meta;
  return {
    ...c,
    name: `${c.name}_m`,
    rot,
    pel: c.pel.map((v, i) => (i % 3 ? v : -v)),
    root: c.root && c.root.map((v, i) => (i % 3 === 1 ? v : -v)),
    meta: ball ? { ...c.meta, ball: [-ball[0], ball[1], ball[2]] } : c.meta,
  };
}

/** a の at 秒から先を、b に置き換える。基準点は、a のその場に残る */
function join(a: ClipData, b: ClipData, at: number): ClipData {
  const step = a.dur / (a.frames - 1);
  const cut = Math.round(at / step);
  const count = Math.round(b.dur / step);
  const frames = cut + count + 1;
  const mix = Math.max(1, Math.round(JOIN_S / step));
  const rot = new Float32Array(frames * JOINT_COUNT * 4);
  const pel = new Float32Array(frames * 3);
  const root = a.root && new Float32Array(frames * 3);
  for (let f = 0; f < frames; f++) {
    const from = Math.min(a.frames - 1, f);
    const to = Math.round((Math.max(0, f - cut) / count) * (b.frames - 1));
    const u = Math.min(1, Math.max(0, f - cut) / mix);
    const w = u * u * (3 - 2 * u);
    for (let i = 0; i < 3; i++) {
      pel[f * 3 + i] = a.pel[from * 3 + i] * (1 - w) + b.pel[to * 3 + i] * w;
      if (root && a.root) root[f * 3 + i] = a.root[Math.min(from, cut + mix) * 3 + i];
    }
    for (let j = 0; j < JOINT_COUNT; j++) {
      const p = (from * JOINT_COUNT + j) * 4;
      const q = (to * JOINT_COUNT + j) * 4;
      const o = (f * JOINT_COUNT + j) * 4;
      let dot = 0;
      for (let k = 0; k < 4; k++) dot += a.rot[p + k] * b.rot[q + k];
      const s = dot < 0 ? -w : w;
      for (let k = 0; k < 4; k++) rot[o + k] = a.rot[p + k] * (1 - w) + b.rot[q + k] * s;
      const n = Math.hypot(rot[o], rot[o + 1], rot[o + 2], rot[o + 3]) || 1;
      for (let k = 0; k < 4; k++) rot[o + k] /= n;
    }
  }
  return { ...a, dur: (frames - 1) * step, frames, rot, pel, root };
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
  for (const name of MIRRORED) {
    const c = out.get(name);
    if (c) out.set(`${name}_m`, mirror(c));
  }
  for (const name of SIDED) {
    const c = out.get(`${name}_r`);
    if (c) out.set(`${name}_l`, { ...mirror(c), name: `${name}_l` });
  }
  for (const [name, at] of DOWN) {
    for (const [side, down] of [["r", "gk_down_r"], ["l", "gk_down_r_m"]]) {
      const a = out.get(`${name}_${side}`);
      const b = out.get(down);
      if (a && b) out.set(a.name, join(a, b, at));
    }
  }
  return out;
}
