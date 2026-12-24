/**
 * 塗りの材質。スタジアム・ゴール（枠・綱・網）・旗・外の地面が、1 本の計算式（シェーダー）を使い回す。
 * three.js だけに依存する。正本は specs/sp3d-models.md §11。
 *
 * 材質の作り方が少しでも違うと、three は別の計算式を作る。初めて開く端末では 1 本 0.2〜0.6 秒かかるので、
 * 違いを式ではなく値で持たせる。次の約束を守ると、同じ 1 本になる：
 * ・色は頂点の色（RGBA の 4 つ組。tint で付ける）。材質の color は使わない
 * ・自分で光る分（glow）は、頂点の色に掛ける（three の emissive は足すだけなので、式を 1 か所だけ替える）
 * ・抜きの絵（alphaMap）は必ず付ける。抜かない物は、白 1 点の絵
 * ・両面から見える物は、裏返した面を足す（twoSided）。side は変えない
 * ・透けない物は NoBlending にする（three の既定だと、アルファを 1 に固定する別の式になる）。頂点の色の A は 1 にする
 */
import * as THREE from "three";

export interface PaintOptions {
  roughness: number;
  metalness?: number;
  /** 自分で光る強さ（頂点の色に掛ける。0 = 光らない） */
  glow?: number;
  /** 照らされない（光る物。色は頂点の色 × glow だけ） */
  unlit?: boolean;
  /** 抜きの絵。付けた物は透ける物として描く */
  alphaMap?: THREE.Texture | null;
  /** 透ける物（1 = 頂点の色の A と抜きの絵だけで決まる） */
  opacity?: number;
  envMapIntensity?: number;
}

let white: THREE.DataTexture | null = null;
/** 抜かない物に付ける、白 1 点の絵 */
export function whiteDot(): THREE.DataTexture {
  if (!white) {
    white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
  }
  return white;
}

export function paint(o: PaintOptions): THREE.MeshStandardMaterial {
  const clear = o.opacity !== undefined;
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: o.roughness,
    metalness: o.metalness ?? 0,
    alphaMap: o.alphaMap ?? whiteDot(),
    opacity: o.opacity ?? 1,
    transparent: clear,
    depthWrite: !clear,
    blending: clear ? THREE.NormalBlending : THREE.NoBlending,
    envMapIntensity: o.unlit ? 0 : (o.envMapIntensity ?? 1),
  });
  if (o.unlit) m.color.setScalar(0);
  m.emissive.setScalar(o.glow ?? 0);
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", "totalEmissiveRadiance *= vColor.rgb;");
  };
  m.customProgramCacheKey = () => "sp3d-paint";
  return m;
}

/** 全部の頂点に同じ色を付ける */
export function tint(g: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const rgba = new Float32Array(g.getAttribute("position").count * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    c.toArray(rgba, i);
    rgba[i + 3] = 1;
  }
  g.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
  return g;
}

/** 裏からも見えるように、裏返した面を足す（番号付きの形だけ。元の形は書き換えない） */
export function twoSided(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = g.getIndex()!;
  const n = g.getAttribute("position").count;
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const sign = name === "normal" ? -1 : 1;
    const src = a.array as Float32Array;
    const both = new Float32Array(src.length * 2);
    both.set(src);
    for (let i = 0; i < src.length; i++) both[src.length + i] = src[i] * sign;
    out.setAttribute(name, new THREE.BufferAttribute(both, a.itemSize));
  }
  const idx: number[] = Array.from(index.array);
  for (let i = 0; i < index.count; i += 3) idx.push(index.getX(i) + n, index.getX(i + 2) + n, index.getX(i + 1) + n);
  out.setIndex(idx);
  return out;
}
