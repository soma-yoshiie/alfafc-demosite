/**
 * まわりの映り込み（夕空・照明の帯・芝の照り返し）を、小さな表 1 枚にする。three.js だけに依存する。
 * 正本は specs/sp3d-models.md §7。
 *
 * three の標準のやり方（PMREMGenerator）は使わない。初めて開く端末では、その下ごしらえの計算式の翻訳だけで
 * 3 秒あまり、できた絵を読む長い式が、材質 1 つごとに 0.5 秒かかる（Safari のエンジンで実測）。
 * この景色は、縦の軸のまわりに 30° ごとに同じなので、「30° ぶん × 高さ × 粗さ」の表で足りる。
 *
 * three の材質は、textureCubeUV(絵, 向き, 粗さ) で映り込みを読む。その中身を、表を読む短い式に替えている。
 * 替えるのは three 全体なので、3D の画面では、three の PMREMGenerator の絵（RoomEnvironment など）を使わないこと。
 */
import * as THREE from "three";

export interface ReflectColors {
  top: string;
  mid: string;
  horizon: string;
  ground: string;
}

/** 表の大きさ。横 = 30° ぶん、縦 = 真下から真上まで（向きの y に比例）。それを、粗さの段の数だけ縦に積む */
const COLS = 16;
const ROWS = 96;
const LEVELS = 8;
/** いちばん下の段の粗さ（いちばん上の段は 1）。これより滑らかな物は、この段で代える */
const MIN_ROUGHNESS = 0.1;

/** 照明の帯：ぐるりと 12 枚。中心までの水平の距離・高さ・横幅・縦幅（m）と、明るさ */
const LAMPS = 12;
const LAMP_FAR = 34;
const LAMP_UP = 19;
const LAMP_W = 9;
const LAMP_H = 1.6;
const LAMP_RGB = [9, 9.4, 10];

THREE.ShaderChunk.cube_uv_reflection_fragment = /* glsl */ `
#ifdef ENVMAP_TYPE_CUBE_UV
  vec4 textureCubeUV( sampler2D envMap, vec3 d, float roughness ) {
    float level = clamp( ( roughness - ${MIN_ROUGHNESS} ) * ${((LEVELS - 1) / (1 - MIN_ROUGHNESS)).toFixed(6)}, 0.0, ${LEVELS - 1}.0 - 0.001 );
    float lower = floor( level );
    vec2 uv = vec2( atan( d.z, d.x + 1e-5 ) * ${(LAMPS / 2 / Math.PI).toFixed(7)}, ( d.y * ${(ROWS - 1) / 2} + ${ROWS / 2}.0 + ${ROWS}.0 * lower ) / ${ROWS * LEVELS}.0 );
    vec3 a = texture2D( envMap, uv ).rgb;
    vec3 b = texture2D( envMap, uv + vec2( 0.0, ${1 / LEVELS} ) ).rgb;
    return vec4( mix( a, b, level - lower ), 1.0 );
  }
#endif
`;

/**
 * 1 本の軸のまわりで同じ明るさになる関数を、軸からの角度の表で持つ（赤・緑・青・照明の 4 つ組が N + 1 個）。
 * i 番目は、角度 θ が sin(θ/2) = i / N の所（軸の近くほど細かい）
 */
type Zonal = Float32Array;
const N = 256;

const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);

/** 空と芝（軸 = 真上）と、照明の帯を 6 つに切った 1 つ（軸 = その中心。円に置き換える） */
const LAMP_PARTS = 6;
const PART_R = LAMP_H / 2 / Math.hypot(LAMP_FAR, LAMP_UP);
function sharp(colors: ReflectColors): Zonal {
  const [top, mid, horizon, ground] = [colors.top, colors.mid, colors.horizon, colors.ground].map((c) => new THREE.Color(c).toArray());
  const z = new Float32Array((N + 1) * 4);
  for (let i = 0; i <= N; i++) {
    const y = 1 - 2 * (i / N) ** 2;
    for (let k = 0; k < 3; k++) {
      const sky = THREE.MathUtils.lerp(mid[k], top[k], smooth(0.15, 0.9, y));
      z[i * 4 + k] = y > 0 ? THREE.MathUtils.lerp(horizon[k] * 0.9, sky, smooth(0, 0.28, y)) : ground[k] * (1 - 0.4 * smooth(0, 0.6, -y));
    }
    z[i * 4 + 3] = THREE.MathUtils.clamp(1 - ((2 * Math.asin(i / N) - PART_R) * N) / Math.PI, 0, 1);
  }
  return z;
}

/** 表を、粗さ（GGX の α）のぶんだけぼかす。three の下ごしらえと同じ広がり方 */
function blur(z: Zonal, alpha: number): Zonal {
  const RINGS = 32;
  const SPOKES = 10;
  const out = new Float32Array(z.length);
  const spokes = Array.from({ length: SPOKES }, (_, m) => Math.cos(((m + 0.5) / SPOKES) * Math.PI));
  let total = 0;
  for (let r = 0; r < RINGS; r++) {
    const u = (r + 0.5) / RINGS;
    const tilt = 2 * Math.atan(alpha * Math.sqrt(u / (1 - u)));
    const c = Math.cos(tilt);
    if (c <= 0) continue;
    const s = Math.sin(tilt);
    total += c * SPOKES;
    for (let i = 0; i <= N; i++) {
      const y = 1 - 2 * (i / N) ** 2;
      const side = Math.sqrt(Math.max(0, 1 - y * y)) * s;
      for (const spoke of spokes) {
        const x = Math.sqrt(Math.max(0, (1 - y * c - side * spoke) / 2)) * N;
        const j = Math.min(N - 1, x | 0) * 4;
        const f = (x - j / 4) * c;
        for (let k = 0; k < 4; k++) out[i * 4 + k] += z[j + k] * (c - f) + z[j + 4 + k] * f;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** 軸との角度の cos が c の所の値 */
function read(z: Zonal, c: number, k: number): number {
  const x = Math.sqrt(Math.max(0, (1 - c) / 2)) * N;
  const j = Math.min(N - 1, x | 0);
  return THREE.MathUtils.lerp(z[j * 4 + k], z[j * 4 + 4 + k], x - j);
}

export function createReflection(colors: ReflectColors): THREE.DataTexture {
  const reach = Math.hypot(LAMP_FAR, LAMP_UP);
  const parts: THREE.Vector3[] = [];
  for (let i = 0; i < LAMPS; i++) {
    const a = (i / LAMPS) * Math.PI * 2;
    for (let p = 0; p < LAMP_PARTS; p++) {
      const side = ((p + 0.5) / LAMP_PARTS - 0.5) * LAMP_W;
      parts.push(new THREE.Vector3(Math.cos(a) * LAMP_FAR - Math.sin(a) * side, LAMP_UP, Math.sin(a) * LAMP_FAR + Math.cos(a) * side).normalize());
    }
  }
  // 円に置き換えたときの広さを、もとの帯の広さにそろえる
  const share = (LAMP_W * LAMP_H) / reach ** 2 / LAMP_PARTS / (Math.PI * (PART_R + Math.PI / N / 2) ** 2);

  const data = new Uint16Array(COLS * ROWS * LEVELS * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  let z = sharp(colors);
  let from = 0;
  for (let level = 0; level < LEVELS; level++) {
    const roughness = MIN_ROUGHNESS + ((1 - MIN_ROUGHNESS) * level) / (LEVELS - 1);
    z = blur(z, 0.9 * (roughness ** 2 - from ** 2)); // 0.9 は、three の下ごしらえと同じ明るさになるように合わせた値
    from = roughness;
    const behind = [0, 1, 2].map((k) => read(z, LAMP_UP / reach, k)); // 帯が隠す空
    for (let row = 0; row < ROWS; row++) {
      const y = (row * 2) / (ROWS - 1) - 1;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const sky = [0, 1, 2].map((k) => read(z, y, k));
      for (let col = 0; col < COLS / 2; col++) {
        const a = ((col + 0.5) / COLS) * ((Math.PI * 2) / LAMPS);
        const x = Math.cos(a) * r;
        const w = Math.sin(a) * r;
        let lamp = 0;
        for (const p of parts) lamp += read(z, x * p.x + y * p.y + w * p.z, 3);
        // 30° の中は左右対称（両端に帯の中心がある）
        for (const c of [col, COLS - 1 - col]) {
          const o = ((level * ROWS + row) * COLS + c) * 4;
          for (let k = 0; k < 3; k++) data[o + k] = THREE.DataUtils.toHalfFloat(sky[k] + lamp * share * (LAMP_RGB[k] - behind[k]));
          data[o + 3] = one;
        }
      }
    }
  }
  const texture = new THREE.DataTexture(data, COLS, ROWS * LEVELS, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.name = "sp3d-reflection";
  texture.mapping = THREE.CubeUVReflectionMapping; // three に、textureCubeUV で読ませる印
  texture.wrapS = THREE.RepeatWrapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
