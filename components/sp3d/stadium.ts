/**
 * スタジアム（specs/sp3d-models.md §9）。読み込んだ GLB（public/models/v2/stadium.glb・
 * stadium-lite.glb）から、場面に置く 1 まとまりを作る。three.js だけに依存する（React を使わない）。
 *
 * - 向きと原点はアプリの座標のまま（回転も拡大もしない）。ピッチの芝・線・ゴール・旗は入っていない。
 * - 静止した面は 4 材質（つや消し・金属・ガラス・光る面）。色と陰（AO）は頂点の色。
 * - 動かす面（AD_N/S/E/W・RIBBON・SCREEN_1/2）の絵は、ここでキャンバスに描いて貼る。
 * - 高：椅子（SEATS）と観客（CROWD）は点の一覧から、簡単な形をまとめて描く。
 * - 中・軽：席と観客は、段ごとの帯（SEATROWS）にキャンバスの絵を貼る。
 */
import * as THREE from "three";
import { LED_BG_COLOR, LED_TEXT_COLOR, OWN_KIT_JERSEY, STADIUM_VIEW } from "@/lib/setPiece3d";
import type { Sp3dQuality } from "./matchLight";
import { paint } from "./paint";

export interface StadiumGltf {
  scene: THREE.Object3D;
}

export interface Stadium {
  group: THREE.Group;
  /** radiusH = 原点から外壁までのおよその半径、topY = 一番高い所（どちらも m） */
  bounds: { radiusH: number; topY: number };
  /** 放送カメラの位置（GLB の ANCHOR_BROADCAST。無ければ null） */
  broadcast: THREE.Vector3 | null;
  dispose(): void;
}

/** 同じ組を 8 方向に分けて描く（見えない側を省くため） */
const SECTORS = 8;

const SEAT_TONES = ["#172d66", "#1f3d7c", "#273a60", "#c9d8f4"];
/** 観客の服の色（落ち着いた色＋最後がチームの緑） */
const CLOTH = [
  "#1f2c47", "#2b2f36", "#6d737c", "#c9cdd3", "#e8e6e0", "#41618c",
  "#7a6a55", "#b4a68c", "#8e3b3b", "#3f4a3a", "#c39a46", OWN_KIT_JERSEY,
];
const SKIN = ["#dcae8b", "#c08a66", "#e6bd9c", "#a27454"];

export function createStadium(gltf: StadiumGltf, opts: { quality: Sp3dQuality }): Stadium {
  const group = new THREE.Group();
  group.name = "stadium";
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T): T => {
    disposables.push(x);
    return x;
  };

  const materials: Record<string, THREE.Material> = {
    matte: keep(paint({ roughness: 0.88, glow: STADIUM_FLOOD })),
    metal: keep(paint({ roughness: 0.42, metalness: 0.55 })),
    glass: keep(paint({ roughness: 0.12, metalness: 0.75, envMapIntensity: 2.2 })),
    // 照明と部屋のあかり。1.0 を少し超えるくらい（白く飛ばさない）
    glow: keep(paint({ roughness: 1, glow: 1.7, unlit: true })),
  };

  let broadcast: THREE.Vector3 | null = null;
  const lengths: Record<string, number> = { AD_N: 99, AD_S: 69, AD_E: 62, AD_W: 62 };
  const screenTexture = keep(canvasTexture(drawScreen(), false));
  const adCanvas = drawLed(false);
  const ribbonCanvas = drawLed(true);

  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (o.name === "ANCHOR_BROADCAST") broadcast = o.getWorldPosition(new THREE.Vector3());
    if ((o as THREE.Points).isPoints) {
      const pts = o as THREE.Points;
      if (opts.quality !== "high") return;
      if (o.name === "SEATS") group.add(...buildSeats(pts.geometry, keep));
      if (o.name === "CROWD") group.add(...buildCrowd(pts.geometry, keep));
      return;
    }
    const src = o as THREE.Mesh;
    if (!src.isMesh) return;
    keep(src.geometry);
    let material = materials[src.name];
    if (src.name in lengths || src.name === "RIBBON") {
      const ribbon = src.name === "RIBBON";
      const tex = keep(canvasTexture(ribbon ? ribbonCanvas : adCanvas, true));
      // 絵 1 枚 = 横 24m。長さに合わせてくり返す
      tex.repeat.x = ribbon ? 18 : lengths[src.name] / 24;
      material = keep(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: new THREE.Color(0.92, 0.92, 0.92) }));
    } else if (src.name === "SCREEN_1" || src.name === "SCREEN_2") {
      material = keep(new THREE.MeshBasicMaterial({ map: screenTexture, toneMapped: false }));
    } else if (src.name === "SEATROWS") {
      const tex = keep(canvasTexture(drawSeatRows(), true));
      material = keep(floodlit(new THREE.MeshLambertMaterial({ map: tex, vertexColors: true, alphaTest: 0.4 })));
    }
    if (!material) return;
    const mesh = new THREE.Mesh(src.geometry, material);
    mesh.name = src.name;
    mesh.applyMatrix4(src.matrixWorld);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  });

  return {
    group,
    bounds: { radiusH: STADIUM_VIEW.radiusH, topY: STADIUM_VIEW.topY },
    broadcast,
    dispose() {
      group.removeFromParent();
      group.clear();
      for (const d of disposables) d.dispose();
      disposables.length = 0;
    },
  };
}

/**
 * 場内の照明の代わり。光を増やさず、面の色（陰を焼き込んだ頂点の色・絵を掛けたあと）を
 * 少しだけ自分で光らせる。暗い所は暗いまま、客席全体が沈まない。
 */
export const STADIUM_FLOOD = 0.28;
/** 席・観客・席の帯（絵や人ごとの色を使うので、paint とは別の材質）を、同じ強さで光らせる */
function floodlit<T extends THREE.Material>(mat: T, extra?: (sh: THREE.WebGLProgramParametersWithUniforms) => void, key = ""): T {
  mat.onBeforeCompile = (sh) => {
    extra?.(sh);
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * ${STADIUM_FLOOD.toFixed(2)};`,
    );
  };
  mat.customProgramCacheKey = () => `sp3d-flood${key}`;
  return mat;
}

/* ------------------------------------------------------------------ 点の一覧 → まとめて描く */

type Keep = <T extends { dispose(): void }>(x: T) => T;

function sectorsOf(pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number[][] {
  const out: number[][] = Array.from({ length: SECTORS }, () => []);
  for (let i = 0; i < pos.count; i++) {
    const a = Math.atan2(pos.getZ(i) / 80, pos.getX(i) / 60) / (Math.PI * 2) + 0.5 + 0.5 / SECTORS;
    out[Math.floor(a * SECTORS) % SECTORS].push(i);
  }
  return out.filter((s) => s.length > 0);
}

/** 点の番号から決まる 0..1 のばらつき（いつも同じになる） */
const hash = (i: number, k: number) => {
  const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

function quad(out: number[], a: number[], b: number[], c: number[], d: number[]) {
  out.push(...a, ...b, ...c, ...a, ...c, ...d);
}

/** 椅子 1 脚（4 三角形。ピッチ側から見える背もたれと座面だけ）。前（ピッチ側）が +Z */
function seatGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const w = 0.215;
  quad(pos, [-w, 0.44, -0.14], [w, 0.44, -0.14], [w, 0.82, -0.23], [-w, 0.82, -0.23]); // 背もたれ
  quad(pos, [-w, 0.4, 0.2], [w, 0.4, 0.2], [w, 0.44, -0.14], [-w, 0.44, -0.14]); // 座面
  // 明るさは頂点の色で：背もたれは上ほど明るく、座面の前は暗く
  const shade = [0.8, 0.8, 1.35, 0.8, 1.35, 1.35, 0.7, 0.7, 1.1, 0.7, 1.1, 1.1];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(shade.flatMap((v) => [v, v, v]), 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(shade.map(() => 3), 1));
  g.computeVertexNormals();
  return g;
}

/**
 * 席と観客の材質（計算式を 1 本にするため、同じ作り方にする）。形の側の印 aPart で塗り分ける：
 * 0 = 人ごとの服の色、1 = 肌、2 = そのままの色、3 = 席（席ごとの色。aSkin・aAo は使わない）
 */
function standMaterial(keep: Keep): THREE.MeshLambertMaterial {
  return floodlit(
    keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })),
    (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aPart;\nattribute vec3 aSkin;\nattribute float aAo;")
        .replace(
          "#include <color_vertex>",
          `#include <color_vertex>
          vec3 own = instanceColor.rgb * color.rgb;
          vColor.rgb = aPart > 2.5 ? own : (aPart < 0.5 ? own : aPart < 1.5 ? aSkin : color.rgb) * aAo;`,
        );
    },
    "-stand",
  );
}

function buildSeats(src: THREE.BufferGeometry, keep: Keep): THREE.InstancedMesh[] {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const ao = src.getAttribute("color");
  const tone = src.getAttribute("_region");
  const geo = keep(seatGeometry());
  const mat = standMaterial(keep);
  const colors = SEAT_TONES.map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  return sectorsOf(pos as THREE.BufferAttribute).map((ids) => {
    const mesh = keep(new THREE.InstancedMesh(geo, mat, ids.length));
    mesh.name = "seats";
    ids.forEach((i, k) => {
      m.makeRotationY(Math.atan2(nrm.getX(i), nrm.getZ(i)));
      m.setPosition(pos.getX(i), pos.getY(i), pos.getZ(i));
      mesh.setMatrixAt(k, m);
      mesh.setColorAt(k, c.copy(colors[tone.getX(i)] ?? colors[0]).multiplyScalar(ao.getX(i) * 1.15));
    });
    mesh.computeBoundingSphere();
    return mesh;
  });
}

/**
 * 座った人（74 三角形）。aPart: 0 = 服（人ごとの色）、1 = 肌、2 = そのままの色。
 * 面の数は少ないまま、陰の向き（法線）を丸い体と丸い頭のものにして、角ばって見えないようにする
 */
function personGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const col: number[] = [];
  const part: number[] = [];
  type P3 = number[];
  type Rgb = [number, number, number];
  /** 三角形を足す。c = 丸みの中心（法線はそこから外向き）。y方向は sy 倍に弱める */
  const tri = (p: number, shade: Rgb, c: P3, sy: number, ...v: P3[]) => {
    for (const q of v) {
      const n = [q[0] - c[0], (q[1] - c[1]) * sy, q[2] - c[2]];
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      pos.push(q[0], q[1], q[2]);
      nrm.push(n[0] / l, n[1] / l, n[2] / l);
      col.push(...shade);
      part.push(p);
    }
  };
  const face = (p: number, shade: Rgb, c: P3, sy: number, a: P3, b: P3, d: P3, e: P3) => {
    tri(p, shade, c, sy, a, b, d);
    tri(p, shade, c, sy, a, d, e);
  };
  const one: Rgb = [1, 1, 1];
  const SIDES = 6;
  /** 輪の i 番目の点（i = 0 が正面の右寄り。角を正面に向けない） */
  const at = (i: number, y: number, rx: number, rz: number, z: number): P3 => {
    const a = ((i + 0.5) / SIDES) * Math.PI * 2;
    return [Math.sin(a) * rx, y, Math.cos(a) * rz + z];
  };
  // 胴：腰 → 胸 → 肩 → 首の付け根（肩はなだらかに落とす）
  const torso: [number, number, number, number][] = [
    [0.4, 0.165, 0.12, -0.03],
    [0.82, 0.215, 0.125, -0.045],
    [0.965, 0.185, 0.09, -0.055],
    [1.05, 0.066, 0.064, -0.045],
  ];
  for (let k = 0; k < 3; k++) {
    const [y0, x0, z0, c0] = torso[k];
    const [y1, x1, z1, c1] = torso[k + 1];
    for (let i = 0; i < SIDES; i++) {
      const back = i === 2 || i === 3;
      if (back && k === 0) continue; // 背もたれに隠れる所
      face(0, one, [0, 0.72, -0.05], 0.45, at(i, y0, x0, z0, c0), at(i + 1, y0, x0, z0, c0), at(i + 1, y1, x1, z1, c1), at(i, y1, x1, z1, c1));
    }
  }
  // 腕：肩 → ひじ → ひざの上の手
  for (const s of [-1, 1]) {
    const sh: P3 = [s * 0.185, 0.93, -0.04];
    const out: P3 = [s * 0.262, 0.86, -0.04];
    const el: P3 = [s * 0.262, 0.62, 0.05];
    const el2: P3 = [s * 0.185, 0.6, 0.07];
    const ha: P3 = [s * 0.11, 0.58, 0.27];
    const hb: P3 = [s * 0.055, 0.6, 0.25];
    const c: P3 = [s * 0.17, 0.72, -0.06];
    face(0, [0.86, 0.86, 0.86], c, 0.6, sh, out, el, el2);
    tri(0, [0.8, 0.8, 0.8], c, 0.6, el2, el, ha);
    tri(1, one, c, 0.6, el2, ha, hb);
  }
  // 脚：ももは上の面 1 枚、すねは左右に分ける。横からは、ももとすねの三角で厚みを見せる。
  // すねの丸みの中心は脚の芯に置いて、面を増やさずに円柱のように陰をつける
  const jeans: Rgb = [0.07, 0.085, 0.12];
  const shin: Rgb = [0.05, 0.062, 0.09];
  face(2, jeans, [0, -0.2, 0], 1, [-0.17, 0.55, 0.32], [0.17, 0.55, 0.32], [0.16, 0.56, -0.02], [-0.16, 0.56, -0.02]);
  for (const x of [-1, 1]) {
    face(2, shin, [x * 0.09, 0.3, 0.22], 0.15, [x * 0.04, 0.05, 0.31], [x * 0.12, 0.05, 0.31], [x * 0.17, 0.55, 0.32], [x * 0.02, 0.55, 0.32]);
    tri(2, jeans, [x * 0.02, 0.45, 0.12], 0.3, [x * 0.17, 0.55, 0.32], [x * 0.165, 0.56, -0.02], [x * 0.165, 0.44, -0.02]);
    tri(2, shin, [x * 0.02, 0.35, 0.24], 0.3, [x * 0.17, 0.55, 0.32], [x * 0.16, 0.5, 0.19], [x * 0.12, 0.05, 0.31]);
  }
  // 頭：あご → ほお → 額 → 頭のてっぺん。後ろ半分と上は髪。あごの先は首の中に隠す
  const hair: Rgb = [0.018, 0.012, 0.009];
  const hc: P3 = [0, 1.165, -0.04];
  const chin: P3 = [0, 1.0, -0.05];
  const top: P3 = [0, 1.292, -0.045];
  for (let i = 0; i < SIDES; i++) {
    const lo = at(i, 1.09, 0.088, 0.1, -0.03);
    const lo2 = at(i + 1, 1.09, 0.088, 0.1, -0.03);
    const hi = at(i, 1.235, 0.102, 0.114, -0.045);
    const hi2 = at(i + 1, 1.235, 0.102, 0.114, -0.045);
    const back = i >= 1 && i <= 3; // 左右同じになる 3 面
    tri(1, one, hc, 1, chin, lo2, lo);
    face(back ? 2 : 1, back ? hair : one, hc, 1, lo, lo2, hi2, hi);
    tri(2, hair, hc, 1, hi, hi2, top);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  return g;
}

function buildCrowd(src: THREE.BufferGeometry, keep: Keep): THREE.InstancedMesh[] {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const ao = src.getAttribute("color");
  const tone = src.getAttribute("_region");
  const base = keep(personGeometry());
  const mat = standMaterial(keep);
  const cloth = CLOTH.map((c) => new THREE.Color(c));
  const skin = SKIN.map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const axis = new THREE.Vector3(0, 1, 0);
  return sectorsOf(pos as THREE.BufferAttribute).map((ids) => {
    // 人ごとの値（肌・陰）は組ごとに持つので、形は組ごとに作る（頂点は共有）
    const geo = keep(new THREE.BufferGeometry());
    for (const name of ["position", "normal", "color", "aPart"]) geo.setAttribute(name, base.getAttribute(name));
    const aSkin = new Float32Array(ids.length * 3);
    const aAo = new Float32Array(ids.length);
    const mesh = keep(new THREE.InstancedMesh(geo, mat, ids.length));
    mesh.name = "crowd";
    ids.forEach((i, k) => {
      const code = tone.getX(i);
      q.setFromAxisAngle(axis, Math.atan2(nrm.getX(i), nrm.getZ(i)) + (hash(i, 1) - 0.5) * 0.7);
      p.set(pos.getX(i), pos.getY(i) + (hash(i, 2) - 0.5) * 0.06, pos.getZ(i));
      const size = 0.92 + hash(i, 3) * 0.14;
      s.set(size, size * (0.95 + hash(i, 4) * 0.12), size);
      mesh.setMatrixAt(k, m.compose(p, q, s));
      mesh.setColorAt(k, cloth[code % 16] ?? cloth[0]);
      skin[Math.floor(code / 16) % skin.length].toArray(aSkin, k * 3);
      aAo[k] = Math.min(1.1, ao.getX(i) * 1.15);
    });
    geo.setAttribute("aSkin", new THREE.InstancedBufferAttribute(aSkin, 3));
    geo.setAttribute("aAo", new THREE.InstancedBufferAttribute(aAo, 1));
    mesh.computeBoundingSphere();
    return mesh;
  });
}

/* ------------------------------------------------------------------ 画面で描く絵 */

function canvas2d(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D | null] {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  return [cv, cv.getContext("2d")];
}

function canvasTexture(cv: HTMLCanvasElement, repeat: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // UV は glTF の向き（上が v = 0）
  t.anisotropy = 8;
  if (repeat) t.wrapS = THREE.RepeatWrapping;
  return t;
}

const FONT = "system-ui, -apple-system, sans-serif";

/** 電光の看板（横 24m ぶん）。ribbon = 中段の光る帯 */
function drawLed(ribbon: boolean): HTMLCanvasElement {
  const [cv, x] = canvas2d(1536, 64);
  if (!x) return cv;
  x.fillStyle = ribbon ? "#0a1f4d" : LED_BG_COLOR;
  x.fillRect(0, 0, 1536, 64);
  x.fillStyle = OWN_KIT_JERSEY;
  x.fillRect(0, 56, 1536, 8);
  x.textBaseline = "middle";
  x.textAlign = "center";
  const words = ribbon ? ["ALFA FOOTBALL", "PLAY SMARTER"] : ["ALFA FOOTBALL", "TACTICAL STUDIO"];
  words.forEach((t, i) => {
    const cx = 384 + i * 768;
    x.fillStyle = LED_TEXT_COLOR;
    x.font = `800 ${ribbon ? 36 : 42}px ${FONT}`;
    x.fillText(t, cx, 31, 620);
    x.fillStyle = "#6fa0ff";
    x.save();
    x.translate(cx + 384 - 1, 30);
    x.rotate(Math.PI / 4);
    x.fillRect(-9, -9, 18, 18);
    x.restore();
    if (i === 1) x.fillRect(0, 21, 6, 18);
  });
  return cv;
}

function drawScreen(): HTMLCanvasElement {
  const W = 1024;
  const H = 470;
  const [cv, x] = canvas2d(W, H);
  if (!x) return cv;
  x.fillStyle = "#0a1a33";
  x.fillRect(0, 0, W, H);
  x.fillStyle = "#102850";
  x.fillRect(24, 110, W - 48, 250);
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.font = `800 54px ${FONT}`;
  x.fillText("ALFA FOOTBALL", W / 2, 60);
  x.fillStyle = OWN_KIT_JERSEY;
  x.fillRect(60, 160, 170, 150);
  x.fillStyle = "#e9edf2";
  x.fillRect(W - 230, 160, 170, 150);
  x.fillStyle = "#ffffff";
  x.font = `800 190px ${FONT}`;
  x.fillText("0 - 0", W / 2, 242);
  x.fillStyle = "#ffe27a";
  x.font = `700 62px ${FONT}`;
  x.fillText("00:00", W / 2, 416);
  return cv;
}

/**
 * 中・軽の席の帯：横 12m ぶん × 4 段ぶんの絵（椅子と、ところどころの観客）。
 * 1 段の帯は高さ 0.82m なので、横と縦で 1m あたりの画素が違う（頭がつぶれないように別々に測る）
 */
function drawSeatRows(): HTMLCanvasElement {
  const W = 1024;
  const ROW = 128;
  const SEATS = 23;
  const [cv, x] = canvas2d(W, ROW * 4);
  if (!x) return cv;
  const mx = W / 12;
  const my = ROW / 0.82;
  const HAIR = ["#17120f", "#2a1d14", "#0f0e10", "#4a3a2c", "#8d8a86"];
  for (let row = 0; row < 4; row++) {
    x.save();
    x.beginPath();
    x.rect(0, row * ROW, W, ROW);
    x.clip();
    const floor = (row + 1) * ROW;
    const Y = (h: number) => floor - h * my;
    for (let i = 0; i < SEATS; i++) {
      const cx = ((i + 0.5) * W) / SEATS;
      // 椅子（背もたれは上が明るく、すきまは暗い）
      const g = x.createLinearGradient(0, Y(0.44), 0, floor);
      const tone = hash(i, row);
      g.addColorStop(0, "#6c8bd0");
      g.addColorStop(0.1, tone < 0.6 ? "#28509f" : "#1f3d7c");
      g.addColorStop(1, "#12214a");
      x.fillStyle = g;
      x.beginPath();
      x.moveTo(cx - 0.215 * mx, floor);
      x.lineTo(cx - 0.215 * mx, Y(0.38));
      x.quadraticCurveTo(cx - 0.21 * mx, Y(0.44), cx - 0.16 * mx, Y(0.44));
      x.lineTo(cx + 0.16 * mx, Y(0.44));
      x.quadraticCurveTo(cx + 0.21 * mx, Y(0.44), cx + 0.215 * mx, Y(0.38));
      x.lineTo(cx + 0.215 * mx, floor);
      x.fill();
    }
    for (let i = 0; i < SEATS; i++) {
      if (hash(i + 40, row) > 0.44) continue;
      const cx = ((i + 0.5) * W) / SEATS + (hash(i + 60, row) - 0.5) * 0.1 * mx;
      const up = (hash(i + 20, row) - 0.5) * 0.05;
      const cloth = CLOTH[Math.floor(hash(i + 80, row) * CLOTH.length)];
      const skin = SKIN[Math.floor(hash(i + 120, row) * SKIN.length)];
      // 脚（高の人と同じ色）：左右のすね（下ほど細い）→ もも
      x.fillStyle = "#3f4655";
      for (const s of [-1, 1]) {
        x.beginPath();
        x.moveTo(cx + s * 0.04 * mx, Y(0.02));
        x.lineTo(cx + s * 0.125 * mx, Y(0.02));
        x.lineTo(cx + s * 0.175 * mx, Y(0.29 + up));
        x.lineTo(cx + s * 0.015 * mx, Y(0.29 + up));
        x.fill();
      }
      x.fillStyle = "#4b5261";
      x.fillRect(cx - 0.175 * mx, Y(0.34 + up), 0.35 * mx, 0.06 * my);
      // 首 → 肩と胴（なで肩）
      x.fillStyle = skin;
      x.fillRect(cx - 0.05 * mx, Y(0.62 + up), 0.1 * mx, 0.14 * my);
      x.fillStyle = cloth;
      x.beginPath();
      x.moveTo(cx - 0.17 * mx, Y(0.31 + up));
      x.lineTo(cx - 0.225 * mx, Y(0.44 + up));
      x.quadraticCurveTo(cx - 0.23 * mx, Y(0.52 + up), cx - 0.07 * mx, Y(0.555 + up));
      x.lineTo(cx + 0.07 * mx, Y(0.555 + up));
      x.quadraticCurveTo(cx + 0.23 * mx, Y(0.52 + up), cx + 0.225 * mx, Y(0.44 + up));
      x.lineTo(cx + 0.17 * mx, Y(0.31 + up));
      x.fill();
      // 体の下のほうの陰と、腕の影
      const sh = x.createLinearGradient(0, Y(0.52), 0, Y(0.3));
      sh.addColorStop(0, "rgba(0,0,0,0)");
      sh.addColorStop(1, "rgba(0,0,0,0.4)");
      x.fillStyle = sh;
      x.fill();
      x.fillStyle = "rgba(0,0,0,0.22)";
      x.fillRect(cx - 0.15 * mx, Y(0.45 + up), 0.018 * mx, 0.13 * my);
      x.fillRect(cx + 0.132 * mx, Y(0.45 + up), 0.018 * mx, 0.13 * my);
      // ひざの上の手
      x.fillStyle = skin;
      x.fillRect(cx - 0.09 * mx, Y(0.345 + up), 0.07 * mx, 0.04 * my);
      x.fillRect(cx + 0.02 * mx, Y(0.345 + up), 0.07 * mx, 0.04 * my);
      // 頭：髪 → 顔
      const hy = Y(0.675 + up);
      x.fillStyle = HAIR[Math.floor(hash(i + 160, row) * HAIR.length)];
      x.beginPath();
      x.ellipse(cx, hy - 0.014 * my, 0.1 * mx, 0.122 * my, 0, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = skin;
      x.beginPath();
      x.ellipse(cx + (hash(i + 200, row) - 0.5) * 0.03 * mx, hy + 0.022 * my, 0.08 * mx, 0.092 * my, 0, 0, Math.PI * 2);
      x.fill();
    }
    x.restore();
  }
  return cv;
}
