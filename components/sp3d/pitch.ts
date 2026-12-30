/**
 * ピッチ（芝・刈り目・線・近くの葉）。three.js だけに依存する。正本は specs/sp3d-models.md §8。
 *
 * 面は 1 枚の円（半径 100m）。線は板を重ねず、塗りの式の中で「左右・上下の対称」を使って距離を
 * 計算して描く（どれだけ寄っても継ぎ目とぼやけが出ない）。線の寸法は lib/setPiece3d.ts の
 * PitchDims に合わせてある。ペナルティアークはここで足している。
 * 芝の絵は Blender で葉を 1 本ずつ植えて焼いた 0.5m 四方（public/models/v2/grass-*.webp）。
 */
import * as THREE from "three";
import type { PitchDims } from "@/lib/setPiece3d";
import type { Sp3dQuality } from "./matchLight";

export type EnvTextureKey = "grassColor" | "grassNormal" | "grassOrm" | "net";
/** 読み込んだ絵。無いもの（読み込みに失敗したもの）は、単色などで代える */
export type EnvTextures = Partial<Record<EnvTextureKey, THREE.Texture>>;

const LITE: Record<EnvTextureKey, string> = {
  grassColor: "grass-color-lite.webp",
  grassNormal: "grass-normal-lite.webp",
  grassOrm: "grass-orm.webp",
  net: "net-lite.webp",
};

/** 品質 → public/models/v2/ の中のファイル名。ボールは絵を使わない（塗りの式で描く） */
export const ENV_TEXTURES: Record<Sp3dQuality, Record<EnvTextureKey, string>> = {
  high: { grassColor: "grass-color.webp", grassNormal: "grass-normal.webp", grassOrm: "grass-orm.webp", net: "net.webp" },
  medium: LITE,
  mobile: LITE,
};

/** 絵の色の扱い・くり返し・斜めから見たときの細かさをそろえる */
export function prepareEnvTexture(tex: THREE.Texture, key: EnvTextureKey, quality: Sp3dQuality): THREE.Texture {
  const space = key === "grassColor" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  const aniso = quality === "high" ? 8 : quality === "medium" ? 6 : 4;
  if (tex.colorSpace !== space || tex.wrapS !== THREE.RepeatWrapping || tex.anisotropy !== aniso) {
    tex.colorSpace = space;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = aniso;
    if (tex.image) tex.needsUpdate = true;
  }
  return tex;
}

/** ENV_TEXTURES を読み込む。baseUrl は相対（例 "models/v2/"）。失敗した絵は抜けたまま返す。捨てるのは呼んだ側 */
export async function loadEnvTextures(quality: Sp3dQuality, baseUrl: string): Promise<EnvTextures> {
  const loader = new THREE.TextureLoader();
  const keys = Object.keys(ENV_TEXTURES[quality]) as EnvTextureKey[];
  const out: EnvTextures = {};
  await Promise.all(
    keys.map(async (k) => {
      try {
        out[k] = prepareEnvTexture(await loader.loadAsync(baseUrl + ENV_TEXTURES[quality][k]), k, quality);
      } catch {
        /* 抜けた絵は createPitch / createGoal 側で代わりを使う */
      }
    })
  );
  return out;
}

/** 焼いた色の絵の平均（線形の色）。textures.py の出力（ALBEDO_MEAN_LINEAR）と合わせる */
const GRASS_MEAN = new THREE.Vector3(0.0615, 0.1439, 0.018);
/** 絵の色に掛けて、光の下で芝らしい緑にする */
const GRASS_TINT = new THREE.Vector3(1.04, 1.02, 1.12);
const TILE_M = 0.5;
const PITCH_RADIUS_M = 100;
const LINE_HALF_M = 0.06;
const SPOT_R_M = 0.11;
/** 芝の面の外（ここに置いた線は見えない） */
const FAR_M = 1000;

/** ピッチと近くの葉で同じ色・同じ線になるように、塗りの式を共有する */
const COMMON_GLSL = /* glsl */ `
uniform vec4 uHalf;   // x: 幅の半分, y: 長さの半分, z: PA の幅の半分, w: PA の奥行
uniform vec4 uArea;   // x: GA の幅の半分, y: GA の奥行, z: PK マーク, w: センターサークル半径
uniform float uCornerR;
uniform float uStripe; // 刈り目の幅
uniform float uFrom;   // 線を引くのは、z がこれより大きい所だけ
uniform vec3 uMean;
uniform vec3 uTint;

float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
}
/** 大きさの違う 2 つのむら（くり返しを隠す） */
vec3 macroTint(vec2 p) {
  float a = vnoise(p / 8.7 + 3.1);
  float b = vnoise(p / 2.3 + 17.0);
  float c = vnoise(p / 0.9 + 5.0);
  float v = 1.0 + (a - 0.5) * 0.22 + (b - 0.5) * 0.14 + (c - 0.5) * 0.07;
  float y = smoothstep(0.55, 0.85, vnoise(p / 5.3 + 41.0)); // 少し黄色い所
  return v * mix(vec3(1.0), vec3(1.13, 1.02, 0.85), y * 0.6);
}
/** 刈り目の縞。ゴールラインから数える。-1〜1 */
float stripeWave(vec2 p, float fw) {
  float u = (uHalf.y - abs(p.y)) / uStripe;
  fw = max(fw, 0.002);
  float a = abs(mod(u + fw * 0.5, 2.0) - 1.0);
  float b = abs(mod(u - fw * 0.5, 2.0) - 1.0);
  return clamp((a - b) / fw, -1.0, 1.0) * (1.0 - smoothstep(0.7, 1.6, fw));
}
/** 見る向きで明るい帯と暗い帯が入れ替わる。toCam = 地面の点からカメラへの水平の向き */
float stripeGain(vec2 p, vec2 toCam, float fw) {
  return 1.0 + stripeWave(p, fw) * (0.055 + 0.105 * toCam.y);
}
/** ピッチの外は少し暗い芝 */
float outsideGain(vec2 p) {
  vec2 q = abs(p) - uHalf.xy - 2.0;
  float d = max(q.x, q.y);
  return mix(1.0, 0.74, smoothstep(-0.05, 0.05, d)) * mix(1.0, 0.92, smoothstep(6.0, 16.0, d));
}
/** 中心線からの距離 d の線が、幅 f の 1 点を覆う割合 */
float band(float d, float f) { return clamp((min(d + f * 0.5, ${LINE_HALF_M}) - max(d - f * 0.5, -${LINE_HALF_M})) / f, 0.0, 1.0); }
/** 区間 [a, b] が 1 点を覆う割合 */
float seg(float t, float a, float b, float f) { return clamp((min(t + f * 0.5, b) - max(t - f * 0.5, a)) / f, 0.0, 1.0); }
/** 全部の線を覆う割合。p = 地面の (x, z)、dx・dy = 画面の 1 点ぶんの p の変化 */
float lineCover(vec2 p, vec2 dx, vec2 dy) {
  const float H = ${LINE_HALF_M};
  const float B = 1000.0;
  vec2 a = abs(p);
  float fx = max(abs(dx.x) + abs(dy.x), 0.003);
  float fz = max(abs(dx.y) + abs(dy.y), 0.003);
  float W = uHalf.x, L = uHalf.y;
  float c = band(a.x - W, fx) * seg(a.y, -B, L + H, fz);                    // タッチライン
  c = max(c, band(a.y - L, fz) * seg(a.x, -B, W + H, fx));                   // ゴールライン
  c = max(c, band(p.y, fz) * seg(a.x, -B, W + H, fx));                       // 中央線
  c = max(c, band(a.x - uHalf.z, fx) * seg(a.y, L - uHalf.w - H, L + H, fz)); // ペナルティエリア
  c = max(c, band(a.y - (L - uHalf.w), fz) * seg(a.x, -B, uHalf.z + H, fx));
  c = max(c, band(a.x - uArea.x, fx) * seg(a.y, L - uArea.y - H, L + H, fz)); // ゴールエリア
  c = max(c, band(a.y - (L - uArea.y), fz) * seg(a.x, -B, uArea.x + H, fx));
  // 丸い線
  float r = max(length(p), 0.001);
  vec2 n = p / r;
  float fr = max(abs(dot(n, dx)) + abs(dot(n, dy)), 0.003);
  c = max(c, band(r - uArea.w, fr));                                          // センターサークル
  c = max(c, clamp((${SPOT_R_M} - r) / fr + 0.5, 0.0, 1.0) * min(1.0, 0.25 / fr)); // センターマーク
  vec2 q = vec2(p.x, a.y - (L - uArea.z));
  float rq = max(length(q), 0.001);
  vec2 nq = vec2(q.x, q.y * sign(p.y)) / rq;
  float fq = max(abs(dot(nq, dx)) + abs(dot(nq, dy)), 0.003);
  c = max(c, clamp((${SPOT_R_M} - rq) / fq + 0.5, 0.0, 1.0) * min(1.0, 0.25 / fq)); // ペナルティマーク
  c = max(c, band(rq - uArea.w, fq) * seg(a.y, -B, L - uHalf.w, fz));          // ペナルティアーク
  vec2 k = a - uHalf.xy;
  float rk = max(length(k), 0.001);
  vec2 nk = k * sign(p) / rk;
  float fk = max(abs(dot(nk, dx)) + abs(dot(nk, dy)), 0.003);
  c = max(c, band(rk - uCornerR, fk) * seg(a.x, -B, W, fx) * seg(a.y, -B, L, fz)); // コーナーアーク
  return c * clamp((p.y - uFrom) / fz + 0.5, 0.0, 1.0);
}
const vec3 PAINT = vec3(0.66, 0.69, 0.64);
`;

/**
 * 日の影を、物のすぐ下から出す。影の「ずらし」（上着に影の砂目が出るのを防ぐ値）が付いたままだと、
 * 高さ 8cm までの物が芝に影を落とさず、靴が浮いて見える。芝は影を落とす側ではないので、ずらしは要らない
 */
const CLOSE_SHADOW = /* glsl */ `#include <shadowmap_vertex>
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  vDirectionalShadowCoord[ 0 ] = directionalShadowMatrix[ 0 ] * worldPosition;
  vDirectionalShadowCoord[ 0 ].z -= directionalLightShadows[ 0 ].shadowBias;
#endif`;

/** 線を引く範囲。half = 中央線から +z の側だけ、none = 引かない（外を暗くもしない） */
export type PitchLines = "all" | "half" | "none";

export interface PitchOptions {
  dims: PitchDims;
  quality: Sp3dQuality;
  textures?: EnvTextures;
  /** 省くと全部 */
  lines?: PitchLines;
  /** 刈り目の幅（m）。省くと、PA の奥行の 1/3（11 人制 5.5m・8 人制 4m） */
  stripeM?: number;
}

export interface Pitch {
  group: THREE.Group;
  /** カメラの位置と見ている所を渡す（近くの葉の置き場。高だけ、高さ 3m 未満で出る） */
  update(cameraPosition: THREE.Vector3, focus: THREE.Vector3): void;
  dispose(): void;
}

function solidTexture(r: number, g: number, b: number, color: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export function createPitch({ dims, quality, textures, lines = "all", stripeM = dims.paDepthM / 3 }: PitchOptions): Pitch {
  const fallbacks: THREE.Texture[] = [];
  const pick = (key: EnvTextureKey, rgb: [number, number, number], color: boolean) => {
    const t = textures?.[key];
    if (t) return prepareEnvTexture(t, key, quality);
    const s = solidTexture(rgb[0], rgb[1], rgb[2], color);
    fallbacks.push(s);
    return s;
  };
  const bare = lines === "none";
  const uniforms = {
    uHalf: { value: new THREE.Vector4(bare ? FAR_M : dims.pitchWidthM / 2, bare ? FAR_M : dims.pitchLengthM / 2, dims.paWidthM / 2, dims.paDepthM) },
    uArea: { value: new THREE.Vector4(dims.gaWidthM / 2, dims.gaDepthM, dims.pkSpotM, dims.centerCircleRM) },
    uCornerR: { value: dims.cornerArcRM },
    uStripe: { value: stripeM },
    uFrom: { value: bare ? FAR_M : lines === "half" ? -LINE_HALF_M : -FAR_M },
    uMean: { value: GRASS_MEAN },
    uTint: { value: GRASS_TINT },
  };
  const maps = {
    uGrass: { value: pick("grassColor", [70, 106, 36], true) },
    uGrassN: { value: pick("grassNormal", [128, 128, 255], false) },
    uGrassO: { value: pick("grassOrm", [128, 225, 0], false) },
  };

  const material = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 1, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, maps);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGround;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xyz;")
      .replace("#include <shadowmap_vertex>", CLOSE_SHADOW);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nvarying vec3 vGround;\nuniform sampler2D uGrass;\nuniform sampler2D uGrassN;\nuniform sampler2D uGrassO;\n${COMMON_GLSL}`
      )
      .replace(
        "#include <map_fragment>",
        /* glsl */ `
        vec2 gp = vGround.xz;
        vec2 gdx = dFdx(gp), gdy = dFdy(gp);
        // くり返しを隠す：場所ごとにずらした 2 つを混ぜる
        vec2 guv = vec2(gp.x, -gp.y) / ${TILE_M};
        vec2 ux = vec2(gdx.x, -gdx.y) / ${TILE_M}, uy = vec2(gdy.x, -gdy.y) / ${TILE_M};
        float gk = vnoise(gp * 0.9) * 7.0;
        float gi = floor(gk), gf = fract(gk);
        vec2 offA = sin(vec2(3.0, 7.0) * gi), offB = sin(vec2(3.0, 7.0) * (gi + 1.0));
        float gm = smoothstep(0.3, 0.7, gf);
        vec3 cA = textureGrad(uGrass, guv + offA, ux, uy).rgb, cB = textureGrad(uGrass, guv + offB, ux, uy).rgb;
        vec3 grass = mix(cA, cB, gm);
        vec3 gN = mix(textureGrad(uGrassN, guv + offA, ux, uy).xyz, textureGrad(uGrassN, guv + offB, ux, uy).xyz, gm) * 2.0 - 1.0;
        vec3 gO = mix(textureGrad(uGrassO, guv + offA, ux, uy).rgb, textureGrad(uGrassO, guv + offB, ux, uy).rgb, gm);
        // 大きい刻みで同じ絵をもう一度重ね、遠目のまだらを作る
        vec2 buv = mat2(0.8, 0.6, -0.6, 0.8) * gp / 4.3;
        float big = texture2D(uGrass, buv).g / uMean.g;
        float blade = grass.g / uMean.g; // 葉の明るさ（線の塗料にも使う）
        float gDist = length(cameraPosition - vGround);
        // 遠くは葉の明暗を弱める（模様が散らつかない）
        grass = mix(grass, uMean, smoothstep(6.0, 40.0, gDist) * 0.6);
        vec2 toCam = normalize(cameraPosition.xz - gp + vec2(1e-4));
        float su = (abs(gdx.y) + abs(gdy.y)) / uStripe;
        vec3 col = grass * uTint * macroTint(gp) * mix(1.0, big, 0.4) * stripeGain(gp, toCam, su) * outsideGain(gp);
        // 線。近くでは葉のでこぼこに合わせて、ふちが少し不ぞろいになる
        vec2 jit = vec2(blade - 1.0, gN.x) * 0.01 * (1.0 - smoothstep(3.0, 14.0, gDist));
        float line = lineCover(gp + jit, gdx, gdy);
        float wear = vnoise(gp * 3.1) * 0.6 + vnoise(gp * 13.0) * 0.4;
        // 塗料は葉の上に乗る。葉の間のくぼみは少し緑が透ける
        float nearK = 1.0 - smoothstep(4.0, 25.0, gDist);
        vec3 paint = PAINT * mix(1.0, clamp(0.45 + 0.6 * blade, 0.4, 1.25), 0.45 + 0.55 * nearK) * (0.88 + 0.24 * wear);
        col = mix(col, paint, line * (1.0 - nearK * 0.4 * (1.0 - smoothstep(0.35, 0.95, blade))));
        diffuseColor.rgb = col;
        `
      )
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp(gO.g, 0.6, 1.0);")
      .replace(
        "#include <normal_fragment_maps>",
        /* glsl */ `
        float nk = mix(0.85, 0.2, smoothstep(4.0, 30.0, gDist)) * (1.0 - line * 0.6);
        float lean = stripeWave(gp, su) * 0.1;
        vec3 wn = normalize(vec3(gN.x * nk, max(gN.z, 0.35), -gN.y * nk + lean));
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        `
      )
      .replace(
        "#include <aomap_fragment>",
        /* glsl */ `
        float gao = mix(1.0, clamp(gO.r * 1.5 + 0.25, 0.0, 1.0), mix(0.8, 0.0, smoothstep(5.0, 30.0, gDist)));
        reflectedLight.indirectDiffuse *= gao;
        reflectedLight.directDiffuse *= mix(1.0, gao, 0.5);
        // 芝は照り返さない（斜めから見ても白っぽくならないように）
        reflectedLight.directSpecular *= 0.25;
        reflectedLight.indirectSpecular *= 0.18;
        `
      );
  };
  material.customProgramCacheKey = () => "sp3d-pitch";

  const geometry = new THREE.CircleGeometry(PITCH_RADIUS_M, 96);
  geometry.rotateX(-Math.PI / 2);
  const ground = new THREE.Mesh(geometry, material);
  ground.name = "pitchGround";
  ground.receiveShadow = true;
  const group = new THREE.Group();
  group.name = "pitch";
  group.add(ground);

  const blades = quality === "high" ? createBlades(uniforms) : null;
  if (blades) group.add(blades.mesh);

  return {
    group,
    update(cameraPosition, focus) {
      blades?.update(cameraPosition, focus);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      blades?.dispose();
      for (const t of fallbacks) t.dispose();
    },
  };
}

/* ============================================================
   カメラが低いときの、立体の葉（まとめて描く）
   ============================================================ */
const BLADE_TILE_M = 8;
const BLADE_TUFTS = 12000;
const BLADE_REACH_M = 6.5;
const BLADE_MAX_CAMERA_Y = 3;

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 葉 3 本の株。position.y は高さ、aT は根元 0 → 先 1 */
function tuftGeometry(rand: () => number): THREE.BufferGeometry {
  const pos: number[] = [];
  const t: number[] = [];
  const idx: number[] = [];
  for (let b = 0; b < 3; b++) {
    const a = b * 2.1 + rand() * 1.2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const ox = (rand() - 0.5) * 0.05;
    const oz = (rand() - 0.5) * 0.05;
    const h = 0.028 + rand() * 0.02;
    const lean = 0.3 + rand() * 0.7;
    const w = 0.0016 + rand() * 0.0009;
    const base = pos.length / 3;
    const mx = ox + dx * h * lean * 0.3;
    const mz = oz + dz * h * lean * 0.3;
    pos.push(ox - dz * w, 0, oz + dx * w, ox + dz * w, 0, oz - dx * w);
    pos.push(mx - dz * w * 0.8, h * 0.62, mz + dx * w * 0.8, mx + dz * w * 0.8, h * 0.62, mz - dx * w * 0.8);
    pos.push(ox + dx * h * lean, h, oz + dz * h * lean);
    t.push(0, 0, 0.6, 0.6, 1);
    idx.push(base, base + 1, base + 3, base, base + 3, base + 2, base + 2, base + 3, base + 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aT", new THREE.Float32BufferAttribute(t, 1));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

function createBlades(shared: Record<string, THREE.IUniform>) {
  const rand = seeded(20261224);
  const base = tuftGeometry(rand);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = base.index;
  for (const k of ["position", "normal", "aT"]) geometry.setAttribute(k, base.getAttribute(k));
  const inst = new Float32Array(BLADE_TUFTS * 4);
  const side = Math.ceil(Math.sqrt(BLADE_TUFTS));
  const cell = BLADE_TILE_M / side;
  for (let i = 0; i < BLADE_TUFTS; i++) {
    inst[i * 4] = ((i % side) + rand()) * cell;
    inst[i * 4 + 1] = (Math.floor(i / side) + rand()) * cell;
    inst[i * 4 + 2] = rand() * Math.PI * 2;
    inst[i * 4 + 3] = rand();
  }
  geometry.setAttribute("aTuft", new THREE.InstancedBufferAttribute(inst, 4));
  geometry.instanceCount = BLADE_TUFTS;

  const own = { uCenter: { value: new THREE.Vector2() }, uFade: { value: 1 } };
  const material = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, own);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>\nattribute vec4 aTuft;\nattribute float aT;\nuniform vec2 uCenter;\nuniform float uFade;\nvarying vec3 vBlade;\n${COMMON_GLSL}`
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        vec2 root = mod(aTuft.xy - uCenter + ${(BLADE_TILE_M / 2).toFixed(2)}, ${BLADE_TILE_M.toFixed(2)}) - ${(BLADE_TILE_M / 2).toFixed(2)} + uCenter;
        vec2 rel = abs(root - uCenter);
        float fade = (1.0 - smoothstep(1.6, ${BLADE_REACH_M.toFixed(2)}, distance(root, cameraPosition.xz)))
          * (1.0 - smoothstep(${(BLADE_TILE_M * 0.34).toFixed(2)}, ${(BLADE_TILE_M * 0.5).toFixed(2)}, max(rel.x, rel.y)))
          * smoothstep(0.12, 0.35, distance(root, cameraPosition.xz)) * uFade;
        float cs = cos(aTuft.z), sn = sin(aTuft.z);
        float grow = step(0.02, fade);
        float line = lineCover(root, vec2(0.02, 0.0), vec2(0.0, 0.02));
        float tall = position.y * (0.35 + 0.65 * fade) * (0.8 + 0.4 * aTuft.w) * mix(1.0, 0.4, line);
        vec3 local = vec3(cs * position.x - sn * position.z, tall, sn * position.x + cs * position.z) * grow;
        vec3 transformed = vec3(root.x + local.x, local.y, root.y + local.z);
        vec2 toCam = normalize(cameraPosition.xz - root + vec2(1e-4));
        vec3 green = uMean * uTint * macroTint(root) * stripeGain(root, toCam, 0.02) * outsideGain(root);
        green *= mix(vec3(1.0), vec3(1.25, 1.12, 0.7), step(0.9, aTuft.w));
        vBlade = mix(green * (0.5 + 1.45 * aT) * (0.82 + 0.36 * fract(aTuft.w * 7.3)), PAINT * (0.78 + 0.2 * aT), line);
        `
      )
      .replace("#include <shadowmap_vertex>", CLOSE_SHADOW);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBlade;")
      .replace("#include <map_fragment>", "diffuseColor.rgb = vBlade;")
      // 両面とも、地面と同じ「上向き」で照らす（裏が黒くならないように）
      .replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;")
      .replace(
        "#include <aomap_fragment>",
        "reflectedLight.directSpecular *= 0.2;\nreflectedLight.indirectSpecular *= 0.15;"
      );
  };
  material.customProgramCacheKey = () => "sp3d-blades";
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "pitchBlades";
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return {
    mesh,
    update(cameraPosition: THREE.Vector3, focus: THREE.Vector3) {
      const fade = 1 - THREE.MathUtils.smoothstep(cameraPosition.y, BLADE_MAX_CAMERA_Y - 0.8, BLADE_MAX_CAMERA_Y);
      mesh.visible = fade > 0;
      own.uFade.value = fade;
      let dx = focus.x - cameraPosition.x;
      let dz = focus.z - cameraPosition.z;
      const len = Math.hypot(dx, dz);
      if (len > 1e-3) {
        dx /= len;
        dz /= len;
      }
      own.uCenter.value.set(cameraPosition.x + dx * 2.6, cameraPosition.z + dz * 2.6);
    },
    dispose() {
      geometry.dispose();
      base.dispose();
      material.dispose();
    },
  };
}
