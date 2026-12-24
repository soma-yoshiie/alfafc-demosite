/**
 * ゴールとコーナーフラッグ。three.js だけに依存する。正本は specs/sp3d-models.md §8。
 *
 * ゴール：原点 = ゴールラインの中央、+Z がゴールの奥。反対側のゴールは rotation.y = Math.PI で置く。
 * ポストとバーは直径 0.12m の丸い管、後ろの支えと地面の枠は細い管。網はたるんだ面に、
 * 網目 11cm の絵（白い所が糸）を透明の抜きとして貼る。
 * 旗：原点 = 竿の根元。旗は +X へなびく。
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { PitchDims } from "@/lib/setPiece3d";
import type { Sp3dQuality } from "./matchLight";
import { paint, tint, twoSided } from "./paint";
import { prepareEnvTexture, type EnvTextures } from "./pitch";

const POST_R = 0.06;
const STAY_R = 0.022;
/** 網の絵 1 枚ぶんの長さ（4 目 × 11cm） */
const NET_REPEAT_M = 0.44;
const NET_COLOR = "#dde2e8";

export interface GoalOptions {
  dims: PitchDims;
  quality: Sp3dQuality;
  textures?: EnvTextures;
}

export interface Prop {
  group: THREE.Group;
  dispose(): void;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** 点の列の角を丸める。曲がる所にだけ点を多く置く */
function rounded(points: THREE.Vector3[], radius: number, steps: number): THREE.Vector3[] {
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const a = p.clone().add(points[i - 1].clone().sub(p).setLength(radius));
    const b = p.clone().add(points[i + 1].clone().sub(p).setLength(radius));
    out.push(...new THREE.QuadraticBezierCurve3(a, p, b).getPoints(steps));
  }
  out.push(points[points.length - 1]);
  return out;
}

/** 点の列に沿った丸い管（向きを少しずつ受け渡すので、曲がりでねじれない） */
function sweep(path: THREE.Vector3[], r: number, radial: number): THREE.BufferGeometry {
  const n = path.length;
  const tan = path.map((_, i) => {
    const a = i > 0 ? path[i].clone().sub(path[i - 1]).normalize() : V(0, 0, 0);
    const b = i < n - 1 ? path[i + 1].clone().sub(path[i]).normalize() : V(0, 0, 0);
    return a.add(b).normalize();
  });
  const side = Math.abs(tan[0].y) < 0.9 ? V(0, 1, 0) : V(1, 0, 0);
  side.addScaledVector(tan[0], -side.dot(tan[0])).normalize();
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const q = new THREE.Quaternion();
  for (let i = 0; i < n; i++) {
    if (i > 0) side.applyQuaternion(q.setFromUnitVectors(tan[i - 1], tan[i]));
    const up = tan[i].clone().cross(side);
    for (let k = 0; k <= radial; k++) {
      const a = (k / radial) * Math.PI * 2;
      const d = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
      nor.push(d.x, d.y, d.z);
      pos.push(path[i].x + d.x * r, path[i].y + d.y * r, path[i].z + d.z * r);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < radial; k++) {
      const a = i * (radial + 1) + k;
      idx.push(a, a + 1, a + radial + 2, a, a + radial + 2, a + radial + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  return g;
}

/** u, v が 0〜1 の面を作る。UV は面の上の長さ（m）から割り出すので、網目の大きさがそろう */
function netSheet(
  nu: number,
  nv: number,
  at: (u: number, v: number) => THREE.Vector3,
  uvAt: (u: number, v: number) => [number, number]
): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const p = at(i / nu, j / nv);
      pos.push(p.x, p.y, p.z);
      const t = uvAt(i / nu, j / nv);
      uv.push(t[0] / NET_REPEAT_M, t[1] / NET_REPEAT_M);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      idx.push(a, a + 1, a + nu + 2, a, a + nu + 2, a + nu + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return out;
}

export function createGoal({ dims, quality, textures }: GoalOptions): Prop {
  const radial = quality === "high" ? 18 : quality === "medium" ? 12 : 8;
  const seg = quality === "high" ? 2 : 1;
  const half = dims.goalWidthM / 2 + POST_R; // 内のりが goalWidthM
  const top = dims.goalHeightM + POST_R; // 内のりが goalHeightM
  const depth = dims.goalNetDepthM;
  const topDepth = depth * 0.42; // 上の支えが後ろへ伸びる長さ
  const backY = top - 0.12;

  // 前の枠（2 本のポストとバー）
  const frameGeo = merged([
    sweep(rounded([V(-half, 0, 0), V(-half, top, 0), V(half, top, 0), V(half, 0, 0)], 0.085, 8 * seg), POST_R, radial),
    ...[-1, 1].map((s) => new THREE.CylinderGeometry(POST_R * 1.12, POST_R * 1.12, 0.035, radial).translate(s * half, 0.0175, 0)),
  ]);
  // 後ろの支えと、地面の枠
  const stayParts: THREE.BufferGeometry[] = [];
  /** 上の支えと後ろの斜めの支え（1 本の管）。網のふちもこの線に合わせる */
  const stayLine = rounded([V(0, top, 0.03), V(0, backY, topDepth), V(0, STAY_R, depth)], 0.24, 12 * seg);
  for (const s of [-1, 1]) {
    const x = s * half;
    stayParts.push(sweep(stayLine.map((p) => V(x, p.y, p.z)), STAY_R, radial));
    stayParts.push(sweep([V(x, STAY_R, 0.03), V(x, STAY_R, depth)], STAY_R, radial));
  }
  stayParts.push(sweep([V(-half - STAY_R, STAY_R, depth), V(half + STAY_R, STAY_R, depth)], STAY_R, radial));
  const stayGeo = merged(stayParts);

  // 網
  const inner = half - 0.012;
  const S = Math.sin;
  const PI = Math.PI;
  const bendAt = 1 + 6 * seg; // stayLine の、曲がりの中ほど
  const bend = stayLine[bendAt];
  /** 上の面の奥のふち（左右の端は支えに結ばれ、中ほどが垂れる） */
  const ridge = (t: number): THREE.Vector3 => {
    const k = Math.pow(Math.max(0, S(PI * t)), 0.6);
    return V(-inner + 2 * inner * t, bend.y - 0.012 - 0.09 * k - 0.008 * S(t * 23) * k, bend.z - 0.01 + 0.07 * k);
  };
  const nu = 40 * seg;
  const topNet = netSheet(
    nu,
    8 * seg,
    (u, v) => {
      const a = V(-inner + 2 * inner * u, top - 0.01, 0.035);
      const p = a.lerp(ridge(u), v);
      p.y -= 0.055 * S(PI * v) * (0.4 + 0.6 * S(PI * u)) + 0.006 * S(u * 31) * S(PI * v);
      return p;
    },
    (u, v) => [u * 2 * inner, v * topDepth * 1.04]
  );
  const backLen = Math.hypot(backY, depth - topDepth);
  const backNet = netSheet(
    nu,
    18 * seg,
    (u, v) => {
      const a = ridge(u);
      const b = V(-inner + 2 * inner * u, 0.035, depth - 0.015);
      const p = a.lerp(b, v);
      const k = S(PI * v) * Math.pow(S(PI * u), 0.5);
      p.z += 0.1 * k * (0.5 + v) + 0.018 * S(u * 19 + v * 3) * k;
      p.y = Math.max(0.03, p.y - 0.1 * k);
      return p;
    },
    (u, v) => [u * 2 * inner, topDepth * 1.04 + v * backLen]
  );
  // 横の面：前はポスト、下は地面の枠、後ろと上は支えの線。4 つのふちから中を埋める
  const along = (pts: THREE.Vector3[]) => {
    const c = new THREE.CurvePath<THREE.Vector3>();
    for (let i = 0; i < pts.length - 1; i++) c.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
    return (t: number) => c.getPointAt(Math.min(1, Math.max(0, t)));
  };
  const rear = along(stayLine.slice(bendAt).reverse()); // 地面 → 曲がり
  const upper = along(stayLine.slice(0, bendAt + 1)); // ポストの上 → 曲がり
  const front = (v: number) => V(0, 0.03 + v * (top - 0.04), 0.035);
  const floor = (u: number) => V(0, 0.03, 0.035 + (depth - 0.035) * u);
  const sides = [-1, 1].map((s) => {
    const at = (u: number, v: number) => {
      const p = front(v).multiplyScalar(1 - u).addScaledVector(rear(v), u);
      p.addScaledVector(floor(u), 1 - v).addScaledVector(upper(u), v);
      p.addScaledVector(front(0), -(1 - u) * (1 - v));
      p.addScaledVector(rear(0), -u * (1 - v));
      p.addScaledVector(front(1), -(1 - u) * v);
      p.addScaledVector(rear(1), -u * v);
      p.x = s * (inner + 0.004 - 0.045 * S(PI * u) * S(PI * v) - 0.006 * S(v * 17) * S(PI * u) * S(PI * v));
      return p;
    };
    return netSheet(16 * seg, 20 * seg, at, (u, v) => {
      const p = at(u, v);
      return [p.z, p.y];
    });
  });
  const oneSide = merged([topNet, backNet, ...sides]);
  const netGeo = twoSided(oneSide);
  oneSide.dispose();

  // 網のふちに通した綱
  const cordPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 24; i++) cordPts.push(ridge(i / 24));
  const cordGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cordPts), 48, 0.006, 5, false);

  const frameMat = paint({ roughness: 0.3, metalness: 0.08, glow: 0.03 });
  const stayMat = paint({ roughness: 0.42, metalness: 0.2, glow: 0.027 });
  // 細い綱が影の向きで黒い線に見えないように、強めに光らせる
  const cordMat = paint({ roughness: 0.9, glow: 0.3 });
  const map = textures?.net ? prepareEnvTexture(textures.net, "net", quality) : null;
  // 絵が読めなかったときは、うすい膜で代える
  const netMat = paint({ roughness: 0.9, glow: 0.107, alphaMap: map, opacity: map ? 0.92 : 0.12 });

  const group = new THREE.Group();
  group.name = "goal";
  const add = (g: THREE.BufferGeometry, m: THREE.Material, name: string, shadow: boolean) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.name = name;
    mesh.castShadow = shadow;
    mesh.receiveShadow = shadow;
    group.add(mesh);
    return mesh;
  };
  add(tint(frameGeo, "#f1f3f6"), frameMat, "goalFrame", true);
  add(tint(stayGeo, "#c3c9d1"), stayMat, "goalStays", true);
  add(tint(cordGeo, NET_COLOR), cordMat, "goalCord", false);
  add(tint(netGeo, NET_COLOR), netMat, "goalNet", false).renderOrder = 2;

  return {
    group,
    dispose() {
      for (const g of [frameGeo, stayGeo, netGeo, cordGeo]) g.dispose();
      for (const m of [frameMat, stayMat, cordMat, netMat]) m.dispose();
    },
  };
}

export function createCornerFlag({ quality }: { quality: Sp3dQuality }): Prop {
  const radial = quality === "mobile" ? 8 : 14;
  const H = 1.5;
  // 竿（少しだけしなる）
  const poleCurve = new THREE.QuadraticBezierCurve3(V(0, 0.09, 0), V(-0.006, 0.8, 0), V(0.012, H - 0.012, 0));
  const poleGeo = merged([
    new THREE.TubeGeometry(poleCurve, quality === "mobile" ? 6 : 14, 0.0155, radial, false),
    new THREE.SphereGeometry(0.0195, radial, 8).translate(0.012, H - 0.008, 0),
  ]);
  // 根元（受け皿とばね）
  const baseParts: THREE.BufferGeometry[] = [new THREE.CylinderGeometry(0.038, 0.046, 0.014, radial).translate(0, 0.007, 0)];
  for (let i = 0; i < 6; i++) {
    baseParts.push(new THREE.TorusGeometry(0.0165, 0.0055, 6, radial).rotateX(Math.PI / 2).translate(0, 0.02 + i * 0.012, 0));
  }
  baseParts.push(new THREE.CylinderGeometry(0.0185, 0.0185, 0.03, radial).translate(0, 0.095, 0));
  const baseGeo = merged(baseParts);
  // 旗の布：竿から +X へ。波打ちながら先が少し垂れる
  const W = 0.44;
  const FH = 0.3;
  // 上 2/3 が黄、下 1/3 が青。色の境目がにじまないように、2 枚に分けて作ってからつなぐ
  const nx = quality === "mobile" ? 10 : 24;
  const strip = (h: number, mid: number, rows: number, color: string) =>
    tint(new THREE.PlaneGeometry(W, h, nx, rows).translate(W / 2, mid, 0), color);
  const sheet = merged([strip((FH * 2) / 3, FH / 6, 8, "#ffc61a"), strip(FH / 3, -FH / 3, 4, "#1747c4")]);
  const p = sheet.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) / W;
    const v = p.getY(i) / FH + 0.5;
    const wave = Math.sin(u * 8.6 - v * 1.7);
    p.setXYZ(
      i,
      0.012 + u * W * 0.95 + 0.008 * u * Math.sin(v * 3.1),
      H - 0.035 - FH + v * FH * (1 - 0.04 * u) - 0.085 * u * u + 0.012 * u * Math.sin(u * 7 + 1),
      0.052 * u * wave + 0.012 * u * u * Math.sin(v * 6)
    );
  }
  sheet.computeVertexNormals();
  const cloth = twoSided(sheet);
  sheet.dispose();

  const poleMat = paint({ roughness: 0.32, metalness: 0.05 });
  const baseMat = paint({ roughness: 0.55, metalness: 0.4 });
  // 布は薄いので、日の当たらない面も少し透けて明るい
  const clothMat = paint({ roughness: 0.72, glow: 0.16 });
  const group = new THREE.Group();
  group.name = "cornerFlag";
  for (const [g, m] of [
    [tint(poleGeo, "#e9ecf0"), poleMat],
    [tint(baseGeo, "#22262d"), baseMat],
    [cloth, clothMat],
  ] as const) {
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = true;
    mesh.receiveShadow = m !== clothMat;
    group.add(mesh);
  }
  return {
    group,
    dispose() {
      for (const g of [poleGeo, baseGeo, cloth]) g.dispose();
      for (const m of [poleMat, baseMat, clothMat]) m.dispose();
    },
  };
}
