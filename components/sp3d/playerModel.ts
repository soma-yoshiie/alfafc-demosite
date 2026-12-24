/**
 * 選手モデルの組み立て（three.js だけに依存。React と画面には依存しない）。正本は specs/sp3d-models.md §3・§6。
 *
 * ファイル（player.glb）の中は「部品 × 細かさ（L0〜L2）」に分かれている。ここで、選んだ部品
 * （頭・髪・服）を 1 つの形にまとめ、1 人 = 描画 1 回にする。色（ユニフォーム・肌・髪）と背番号は
 * 絵を作り直さず、塗りの式（シェーダー）に渡す数字だけで変える。
 */
import * as THREE from "three";
import { deinterleaveGeometry, mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { JOINT_COUNT, RIG_TABLE, jointIndex } from "@/lib/sp3d/rig";
import type { Pose } from "@/lib/sp3d/pose";

/** 塗り分けの場所。モデルの頂点の属性 _REGION と同じ番号（変えるときはモデルも作り直す） */
export const REGION = {
  skin: 0,
  hair: 1,
  jersey: 2,
  shorts: 3,
  socks: 4,
  boots: 5,
  gloves: 6,
  eyes: 7,
  fixed: 8,
} as const;
const REGION_COUNT = 9;

export type PlayerLod = 0 | 1 | 2;

export interface PlayerParts {
  /** 顔の番号（0〜）。モデルにある数で割った余りを使う */
  head: number;
  /** 髪型の番号（0〜） */
  hair: number;
  /** ゴールキーパーの服（長袖＋手袋） */
  keeper: boolean;
}

export interface PlayerColors {
  skin: string;
  hair: string;
  jersey: string;
  /** 襟・袖口・脇の色 */
  jersey2: string;
  shorts: string;
  shorts2: string;
  socks: string;
  socks2: string;
  boots: string;
  boots2: string;
  gloves: string;
  gloves2: string;
  /** 背番号の色 */
  number: string;
}

type NumberRect = [number, number, number, number];

export interface PlayerAssets {
  /** 部品名_L細かさ → 形 */
  parts: Map<string, THREE.BufferGeometry>;
  heads: string[];
  hairs: string[];
  /** そろっている細かさ（軽いファイルには L0 が無い） */
  lods: PlayerLod[];
  base: THREE.Texture | null;
  normal: THREE.Texture | null;
  /** 赤 = 陰（AO）、緑 = 粗さ */
  orm: THREE.Texture | null;
  /** 赤 = 2 色目、青 = 色を付けない */
  mask: THREE.Texture | null;
  numberRects: NumberRect[];
}

/** 読み込んだファイルから、部品・絵・背番号の場所を取り出す */
export function readPlayerAssets(gltf: { scene: THREE.Object3D }): PlayerAssets {
  const parts = new Map<string, THREE.BufferGeometry>();
  let mat: THREE.MeshStandardMaterial | null = null;
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    parts.set(m.name, m.geometry);
    if (!mat && (m.material as THREE.MeshStandardMaterial).map) mat = m.material as THREE.MeshStandardMaterial;
  });
  const names = [...parts.keys()];
  const kinds = (prefix: string) =>
    [...new Set(names.filter((n) => n.startsWith(prefix)).map((n) => n.replace(/_L\d$/, "")))].sort();
  const lods = ([0, 1, 2] as PlayerLod[]).filter((l) => names.some((n) => n.endsWith(`_L${l}`)));
  const m = mat as THREE.MeshStandardMaterial | null;
  const extras = (gltf.scene.userData ?? {}) as { numberRects?: NumberRect[] };
  return {
    parts,
    heads: kinds("head_"),
    hairs: kinds("hair_"),
    lods,
    base: m?.map ?? null,
    normal: m?.normalMap ?? null,
    orm: m?.roughnessMap ?? null,
    mask: m?.emissiveMap ?? null,
    numberRects: extras.numberRects ?? [],
  };
}

const composed = new WeakMap<PlayerAssets, Map<string, THREE.BufferGeometry>>();

/** 選んだ部品を 1 つの形にまとめる。同じ組み合わせは使い回す */
export function composePlayerGeometry(a: PlayerAssets, p: PlayerParts, lod: PlayerLod): THREE.BufferGeometry {
  const use = a.lods.includes(lod) ? lod : a.lods.reduce((x, y) => (Math.abs(y - lod) < Math.abs(x - lod) ? y : x), a.lods[0]);
  const pick = (list: string[], i: number) => (list.length ? list[((i % list.length) + list.length) % list.length] : "");
  const names = [
    "legs",
    // 長袖の服は腕を覆うので、腕と手は入れない（布の下から肌が突き出るのを防ぐ）
    p.keeper ? "" : "arms",
    pick(a.heads, p.head),
    pick(a.hairs, p.hair),
    p.keeper ? "jersey_gk" : "jersey",
    "shorts",
    "socks",
    "boots",
    p.keeper ? "gloves" : "hands",
  ].filter((n) => n && [0, 1, 2].some((l) => a.parts.has(`${n}_L${l}`)));
  const key = `${names.join("|")}|${use}`;
  let cache = composed.get(a);
  if (!cache) composed.set(a, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const geos: THREE.BufferGeometry[] = [];
  for (const n of names) {
    const g = a.parts.get(`${n}_L${use}`);
    if (g) geos.push(normalizeAttributes(g));
  }
  const merged = mergeGeometries(geos, false) ?? geos[0];
  // 体の動きで形が動いても画面外の判定で消えないように、余裕のある球にする
  merged.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 2.2);
  merged.boundingBox = new THREE.Box3(new THREE.Vector3(-1.4, -0.2, -1.4), new THREE.Vector3(1.4, 2.6, 1.4));
  cache.set(key, merged);
  return merged;
}

/** まとめる前に、属性の種類と並びをそろえる（圧縮されたファイルは部品ごとに形が違うことがある） */
function normalizeAttributes(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = src.clone();
  deinterleaveGeometry(g);
  const want = ["position", "normal", "uv", "skinIndex", "skinWeight", "_region"];
  for (const name of Object.keys(g.attributes)) if (!want.includes(name)) g.deleteAttribute(name);
  const count = g.getAttribute("position").count;
  const toFloat = (name: string, size: number) => {
    const at = g.getAttribute(name);
    const out = new Float32Array(count * size);
    if (at) for (let i = 0; i < count; i++) for (let k = 0; k < size; k++) out[i * size + k] = at.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, size));
  };
  toFloat("position", 3);
  toFloat("normal", 3);
  toFloat("uv", 2);
  toFloat("_region", 1);
  const idx = g.getAttribute("skinIndex");
  const wgt = g.getAttribute("skinWeight");
  const oi = new Uint8Array(count * 4);
  const ow = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      oi[i * 4 + k] = idx.getComponent(i, k);
      ow[i * 4 + k] = wgt.getComponent(i, k);
      sum += ow[i * 4 + k];
    }
    for (let k = 0; k < 4; k++) ow[i * 4 + k] /= sum || 1;
  }
  g.setAttribute("skinIndex", new THREE.BufferAttribute(oi, 4));
  g.setAttribute("skinWeight", new THREE.BufferAttribute(ow, 4));
  if (!g.index) g.setIndex([...Array(count).keys()]);
  g.morphAttributes = {};
  return g;
}

/** 骨を作る（ファイルの骨は使わず、rig.ts の表から作る。基準の姿勢では回転なし） */
export function createPlayerSkeleton(): { root: THREE.Bone; bones: THREE.Bone[]; skeleton: THREE.Skeleton } {
  const bones = RIG_TABLE.map(([name]) => {
    const b = new THREE.Bone();
    b.name = name;
    return b;
  });
  const inverses: THREE.Matrix4[] = [];
  RIG_TABLE.forEach(([, parent, x, y, z], i) => {
    if (parent >= 0) {
      const [, , px, py, pz] = RIG_TABLE[parent];
      bones[i].position.set(x - px, y - py, z - pz);
      bones[parent].add(bones[i]);
    } else bones[i].position.set(x, y, z);
    inverses.push(new THREE.Matrix4().makeTranslation(-x, -y, -z));
  });
  return { root: bones[0], bones, skeleton: new THREE.Skeleton(bones, inverses) };
}

const PELVIS = jointIndex("pelvis");

/** 姿勢を骨に書き込む */
export function applyPose(bones: THREE.Bone[], pose: Pose): void {
  const r = pose.rot;
  for (let j = 0; j < JOINT_COUNT; j++) {
    const o = j * 4;
    bones[j].quaternion.set(r[o], r[o + 1], r[o + 2], r[o + 3]);
  }
  bones[PELVIS].position.set(pose.pel[0], pose.pel[1], pose.pel[2]);
}

export interface PlayerMaterial extends THREE.MeshStandardMaterial {
  userData: { uniforms: PlayerUniforms };
}
interface PlayerUniforms {
  uPal: { value: THREE.Color[] };
  uMask: { value: THREE.Texture | null };
  uNum: { value: THREE.Texture | null };
  uNumRect: { value: THREE.Vector4[] };
  uNumCol: { value: THREE.Color };
  uNumCol2: { value: THREE.Color };
}

const NUMBER_RECTS = 3;

/** 1 人ぶんの塗り。式（プログラム）は全員で 1 つを共有し、色と背番号だけが違う */
export function createPlayerMaterial(a: PlayerAssets, c: PlayerColors, number: THREE.Texture | null): PlayerMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: a.base,
    normalMap: a.normal,
    // 絵の緑は「上が明るい」向き（glTF と同じ）。材質を作り直しているので、読み込みの時に付く反転をここで付ける
    normalScale: new THREE.Vector2(1, -1),
    aoMap: a.orm,
    roughnessMap: a.orm,
    roughness: 1,
    metalness: 0,
    // 袖口・裾・靴のように口の開いた形で、すき間から向こう側が透けたり、影に穴があいたりするのを防ぐ
    side: THREE.DoubleSide,
  }) as PlayerMaterial;
  const pal = Array.from({ length: REGION_COUNT * 2 }, () => new THREE.Color("#ffffff"));
  const set = (r: number, c1: string, c2: string) => {
    pal[r * 2].set(c1);
    pal[r * 2 + 1].set(c2);
  };
  set(REGION.skin, c.skin, c.skin);
  // 髪の 2 色目は、刈り上げで透ける地肌の色
  set(REGION.hair, c.hair, c.skin);
  set(REGION.jersey, c.jersey, c.jersey2);
  set(REGION.shorts, c.shorts, c.shorts2);
  set(REGION.socks, c.socks, c.socks2);
  set(REGION.boots, c.boots, c.boots2);
  set(REGION.gloves, c.gloves, c.gloves2);
  const rects = Array.from({ length: NUMBER_RECTS }, (_, i) => {
    const r = a.numberRects[i];
    return r ? new THREE.Vector4(r[0], r[1], r[2], r[3]) : new THREE.Vector4(-9, -9, -8, -8);
  });
  const uniforms: PlayerUniforms = {
    uPal: { value: pal },
    uMask: { value: a.mask },
    uNum: { value: number },
    uNumRect: { value: rects },
    uNumCol: { value: new THREE.Color(c.number) },
    // ショーツの番号は、上着の番号の色だと同じ色の布に沈むので、ショーツの 2 色目で塗る
    uNumCol2: { value: new THREE.Color(c.shorts2) },
  };
  m.userData = { uniforms };
  const hasMap = !!a.base;
  const hasMask = !!a.mask;
  const hasNum = !!number;
  m.defines = { ...(m.defines ?? {}), ...(hasMask ? { ALFA_MASK: "" } : {}), ...(hasNum ? { ALFA_NUM: "" } : {}) };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float _region;
uniform vec3 uPal[${REGION_COUNT * 2}];
varying vec3 vC1;
varying vec3 vC2;
varying vec2 vAtlas;
varying float vCloth;`
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
int alfaR = int(_region + 0.5);
vC1 = uPal[alfaR * 2];
vC2 = uPal[alfaR * 2 + 1];
vAtlas = uv;
vCloth = (_region > 1.5 && _region < 4.5) ? 1.0 : 0.0;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vC1;
varying vec3 vC2;
varying vec2 vAtlas;
varying float vCloth;
uniform vec3 uNumCol;
uniform vec3 uNumCol2;
#ifdef ALFA_MASK
uniform sampler2D uMask;
#endif
#ifdef ALFA_NUM
uniform sampler2D uNum;
uniform vec4 uNumRect[${NUMBER_RECTS}];
#endif`
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
vec3 alfaTint = vC1;
#ifdef ALFA_MASK
vec3 alfaM = texture2D(uMask, vAtlas).rgb;
alfaTint = mix(mix(vC1, vC2, alfaM.r), vec3(1.0), alfaM.b);
#endif
#ifdef ALFA_NUM
for (int i = 0; i < ${NUMBER_RECTS}; i++) {
  vec2 q = (vAtlas - uNumRect[i].xy) / (uNumRect[i].zw - uNumRect[i].xy);
  if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
    alfaTint = mix(alfaTint, i == 2 ? uNumCol2 : uNumCol, texture2D(uNum, q).r);
  }
}
#endif
diffuseColor.rgb *= alfaTint;
// 服の内側は暗い（袖口や裾から見える裏側）
diffuseColor.rgb *= gl_FrontFacing ? 1.0 : 0.3;`
      )
      .replace(
        "#include <opaque_fragment>",
        `// 布の毛羽の明るさ（縁だけ少し明るくして、体の形を背景から浮かせる）
float alfaRim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
outgoingLight += diffuseColor.rgb * alfaRim * mix(0.10, 0.35, vCloth);
#include <opaque_fragment>`
      );
  };
  m.customProgramCacheKey = () => `alfa-player-${hasMap ? 1 : 0}${hasMask ? 1 : 0}${hasNum ? 1 : 0}`;
  return m;
}

const numberCache = new Map<string, THREE.CanvasTexture>();
/** 背番号の絵（白黒。赤の値 = 濃さ）。同じ番号は使い回す */
export function getNumberInk(label: string): THREE.CanvasTexture {
  const hit = numberCache.get(label);
  if (hit) return hit;
  const W = 256;
  const H = 256;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    let size = 250;
    const font = (s: number) => `800 ${s}px "Avenir Next Condensed", "Helvetica Neue", "Arial Narrow", system-ui, sans-serif`;
    ctx.font = font(size);
    while (ctx.measureText(label).width > W * 0.94 && size > 60) {
      size -= 6;
      ctx.font = font(size);
    }
    const mt = ctx.measureText(label);
    const h = mt.actualBoundingBoxAscent + mt.actualBoundingBoxDescent;
    ctx.fillText(label, W / 2, H / 2 + h / 2 - mt.actualBoundingBoxDescent);
  }
  const t = new THREE.CanvasTexture(cv);
  t.flipY = false;
  t.anisotropy = 4;
  numberCache.set(label, t);
  return t;
}
