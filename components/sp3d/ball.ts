/**
 * ボール（半径 0.11m）。three.js だけに依存する。正本は specs/sp3d-models.md §8。
 *
 * 絵のファイルは使わない。32 枚（五角形 12・六角形 20）の継ぎ目と自作の柄を塗りの式で描くので、
 * どれだけ寄ってもぼやけない。継ぎ目の溝は、形（頂点）と照り返し（法線）の両方で付ける。
 * 中心が原点。回転は使う側がする。
 */
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Sp3dQuality } from "./matchLight";
import { whiteDot } from "./paint";
import type { EnvTextures } from "./pitch";

export const BALL_RADIUS_M = 0.11;
/** 溝の深さと、縁の丸みの幅（m） */
const GROOVE_DEPTH = 0.0016;
const BEVEL = 0.0048;

interface Face {
  /** 中心の向き */
  n: THREE.Vector3;
  /** 1 / 中心から面までの距離（切頂二十面体の辺を 1 として） */
  k: number;
  pent: boolean;
  /** 柄の向きの基準（面に沿う向き） */
  axis: THREE.Vector3;
}

function buildFaces(): Face[] {
  const p = (1 + Math.sqrt(5)) / 2;
  const pents: number[][] = [];
  const hexes: number[][] = [];
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      pents.push([0, a, b * p], [a, b * p, 0], [b * p, 0, a]);
      hexes.push([0, a * p, b / p], [a * p, b / p, 0], [b / p, 0, a * p]);
      for (const c of [-1, 1]) hexes.push([a, b, c]);
    }
  }
  const unit = (v: number[]) => new THREE.Vector3(v[0], v[1], v[2]).normalize();
  const pv = pents.map(unit);
  const hv = hexes.map(unit);
  const axisToward = (n: THREE.Vector3, others: THREE.Vector3[]) => {
    let best = others[0];
    let bd = -2;
    for (const o of others) {
      const d = n.dot(o);
      if (d > bd && d < 0.999) {
        bd = d;
        best = o;
      }
    }
    return best.clone().addScaledVector(n, -best.dot(n)).normalize();
  };
  return [
    ...pv.map((n) => ({ n, k: 1 / 2.32744, pent: true, axis: axisToward(n, hv) })),
    ...hv.map((n) => ({ n, k: 1 / 2.26728, pent: false, axis: axisToward(n, pv) })),
  ];
}

/** 向き d の点から一番近い継ぎ目までの距離（m） */
function seamDistance(d: THREE.Vector3, faces: Face[], v: THREE.Vector3): number {
  let a = faces[0];
  let b = faces[1];
  let da = -1e9;
  let db = -1e9;
  for (const f of faces) {
    const s = d.dot(f.n) * f.k;
    if (s > da) {
      db = da;
      b = a;
      da = s;
      a = f;
    } else if (s > db) {
      db = s;
      b = f;
    }
  }
  v.copy(a.n).multiplyScalar(a.k).addScaledVector(b.n, -b.k);
  const along = v.dot(d);
  v.addScaledVector(d, -along);
  return (along / v.length()) * BALL_RADIUS_M;
}

function buildGeometry(detail: number, faces: Face[]): THREE.BufferGeometry {
  const ico = new THREE.IcosahedronGeometry(1, detail);
  ico.deleteAttribute("uv");
  ico.deleteAttribute("normal");
  const g = mergeVertices(ico, 1e-5);
  ico.dispose();
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const d = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const normals = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    d.toArray(normals, i * 3);
    const t = THREE.MathUtils.smoothstep(seamDistance(d, faces, tmp), 0, BEVEL);
    d.multiplyScalar(BALL_RADIUS_M - GROOVE_DEPTH * (1 - t));
    pos.setXYZ(i, d.x, d.y, d.z);
  }
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  g.computeBoundingSphere();
  return g;
}

const BALL_GLSL = /* glsl */ `
uniform vec4 uFace[32];  // xyz: 中心の向き × k, w: 1 = 五角形
uniform vec3 uAxis[32];
uniform int uFaces;      // 32。数を式に直に書くと、32 回ぶんに展開されて、初めて描くときの準備が重くなる
varying mat3 vObjToView;
varying vec3 vBall;

float bh(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
/** 細かいむらの傾き（むらの値は使わないので、傾きだけを 1 回で求める） */
vec3 bnoiseSlope(vec3 x) {
  vec3 i = floor(x), w = fract(x);
  vec3 u = w * w * (3.0 - 2.0 * w);
  float a = bh(i), b = bh(i + vec3(1,0,0)), c = bh(i + vec3(0,1,0)), d = bh(i + vec3(1,1,0));
  float e = bh(i + vec3(0,0,1)), f = bh(i + vec3(1,0,1)), g = bh(i + vec3(0,1,1)), h = bh(i + vec3(1,1,1));
  float xy = a - b - c + d, yz = a - c - e + g, zx = a - b - e + f, xyz = -a + b + c - d + e - f - g + h;
  return 6.0 * w * (1.0 - w) * vec3(
    b - a + xy * u.y + zx * u.z + xyz * u.y * u.z,
    c - a + yz * u.z + xy * u.x + xyz * u.z * u.x,
    e - a + zx * u.x + yz * u.y + xyz * u.x * u.y);
}
float fill(float sd, float px) { return clamp(0.5 - sd / px, 0.0, 1.0); }
`;

const BALL_PAINT = /* glsl */ `
vec3 bd = normalize(vBall);
int ia = 0, ib = 1;
float da = -1e9, db = -1e9;
for (int i = 0; i < uFaces; i++) {
  float s = dot(bd, uFace[i].xyz);
  if (s > da) { db = da; ib = ia; da = s; ia = i; }
  else if (s > db) { db = s; ib = i; }
}
vec3 sv = uFace[ia].xyz - uFace[ib].xyz;
float along = dot(sv, bd);
vec3 st = sv - bd * along;
float stl = max(length(st), 1e-5);
float seamM = along / stl * ${BALL_RADIUS_M};
float px = max(length(fwidth(vBall)), 1e-5);

// 面の中の座標（中心からの距離 m と角度）
vec3 fn = normalize(uFace[ia].xyz);
vec3 e1 = uAxis[ia];
vec3 e2 = cross(fn, e1);
float rr = acos(clamp(dot(bd, fn), -1.0, 1.0)) * ${BALL_RADIUS_M};
float ang = atan(dot(bd, e2), dot(bd, e1));

const vec3 WHITE = vec3(0.80, 0.82, 0.84);
const vec3 NAVY = vec3(0.0033, 0.0137, 0.0742); // #0b1f4d
const vec3 BLUE = vec3(0.012, 0.17, 0.74);
const vec3 SILVER = vec3(0.33, 0.37, 0.43);
vec3 bcol = WHITE;
if (uFace[ia].w > 0.5) {
  // 五角形：紺の面に青の輪と、中の五角の星。回転が遠くからでも読める
  float pa = mod(ang, 1.2566371) - 0.6283185;
  float edge = rr * cos(pa) - 0.0245;              // 一回り小さい五角形
  bcol = mix(bcol, NAVY, fill(edge, px));
  float ring = abs(rr * cos(pa) - 0.0172) - 0.0017;
  bcol = mix(bcol, BLUE, fill(ring, px));
  float star = rr - 0.0075 - 0.0042 * cos(5.0 * ang);
  bcol = mix(bcol, SILVER, fill(star, px));
} else {
  // 六角形：中心のまわりを回る 3 本の刃（青）と、その外に細い紺の線
  float u = clamp((rr - 0.007) / 0.028, 0.0, 1.0);
  float turn = ang / 6.2831853 * 3.0 - u * 0.75;
  float wide = 0.2 * (1.0 - u) + 0.02;
  float c = (abs(fract(turn) - 0.5) - wide) * 2.0943951 * max(rr, 0.004);
  float inside = fill(max(0.0085 - rr, rr - 0.0345), px);
  bcol = mix(bcol, BLUE, fill(c, px) * inside);
  float c2 = (abs(fract(turn + 0.5) - 0.5) - 0.035) * 2.0943951 * max(rr, 0.004);
  bcol = mix(bcol, SILVER, fill(c2, px) * inside * step(0.014, rr));
}
// 継ぎ目の溝と、その内側の縫い目
float groove = fill(abs(seamM) - 0.0009, px);
float stitch = fill(abs(seamM - 0.0033) - 0.00028, px) * step(0.45, fract(atan(bd.y, bd.x) * 38.0 + atan(bd.z, bd.y) * 38.0)) * clamp(0.0012 / px, 0.0, 1.0);
bcol *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, ${BEVEL}, seamM));
bcol = mix(bcol, bcol * 0.55, stitch);
bcol = mix(bcol, vec3(0.03, 0.04, 0.065), groove);
diffuseColor.rgb = bcol;
`;

const BALL_NORMAL = /* glsl */ `
{
  float x = clamp(seamM / ${BEVEL}, 0.0, 1.0);
  float slope = ${(GROOVE_DEPTH / BEVEL).toFixed(4)} * 6.0 * x * (1.0 - x) * 1.25;
  // 1 点に収まらないほど細いときは弱める
  slope *= clamp(${BEVEL} / (px * 1.6), 0.0, 1.0);
  vec3 on = bd - st / stl * slope;
  // 革の細かい凹凸
  float fine = clamp(0.0016 / (px * 1.8) - 0.2, 0.0, 1.0);
  if (fine > 0.0) {
    vec3 g = bnoiseSlope(bd * 72.0);
    g -= bd * dot(g, bd);
    on -= g * 0.14 * fine;
  }
  normal = normalize(vObjToView * on);
  nonPerturbedNormal = normal;
}
`;

export interface BallOptions {
  quality: Sp3dQuality;
  /** いまは使わない（ボールは塗りの式で描く） */
  textures?: EnvTextures;
}

export interface Ball {
  mesh: THREE.Mesh;
  /** 接地面の小さな陰（回さない）。使う側が場面に足し、placeContact で置く。使わなくてもよい */
  contact: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  /** ボールの中心の位置を渡すと、陰を真下に置き、高く上がるほど薄くする */
  placeContact(x: number, y: number, z: number): void;
  dispose(): void;
}

/** 芝に触れている所の暗がり。影を落とす光だけでは、ボールが少し浮いて見える */
function buildContact(): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const geometry = new THREE.PlaneGeometry(0.3, 0.3);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: { uStrength: { value: 0.7 } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader:
      "varying vec2 vUv; uniform float uStrength; void main(){ float r = length(vUv - 0.5) * 2.0; float a = (1.0 - smoothstep(0.0, 0.95, r)); gl_FragColor = vec4(0.0, 0.015, 0.0, a * a * uStrength + a * 0.12 * uStrength); }",
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "ballContact";
  mesh.position.y = 0.004;
  mesh.renderOrder = 1;
  return mesh;
}

export function createBall({ quality }: BallOptions): Ball {
  const faces = buildFaces();
  const geometry = buildGeometry(quality === "high" ? 31 : quality === "medium" ? 19 : 11, faces);
  const uniforms = {
    uFace: { value: faces.map((f) => new THREE.Vector4(f.n.x * f.k, f.n.y * f.k, f.n.z * f.k, f.pent ? 1 : 0)) },
    uAxis: { value: faces.map((f) => f.axis) },
    uFaces: { value: faces.length },
  };
  // 抜きの絵（白 1 点）は、影の計算式をゴールや旗と同じ物にするため
  const material = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.36, metalness: 0, alphaMap: whiteDot() });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBall;\nvarying mat3 vObjToView;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBall = position;\nvObjToView = normalMatrix;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${BALL_GLSL}`)
      .replace("#include <map_fragment>", BALL_PAINT)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = mix(roughness, 0.8, groove);")
      .replace("#include <normal_fragment_maps>", BALL_NORMAL);
  };
  material.customProgramCacheKey = () => "sp3d-ball";
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "ball";
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const contact = buildContact();
  return {
    mesh,
    contact,
    placeContact(x, y, z) {
      const lift = Math.max(0, y - BALL_RADIUS_M);
      contact.position.set(x, 0.004, z);
      contact.scale.setScalar(1 + lift * 1.2);
      contact.material.uniforms.uStrength.value = 0.7 / (1 + lift * 5);
    },
    dispose() {
      contact.geometry.dispose();
      contact.material.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
