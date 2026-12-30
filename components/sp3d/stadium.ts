/**
 * スタジアム（specs/sp3d-models.md §9）。読み込んだ GLB（public/models/v2/stadium.glb・
 * stadium-lite.glb）から、場面に置く 1 まとまりを作る。three.js だけに依存する（React を使わない）。
 *
 * - 向きと原点はアプリの座標のまま（回転も拡大もしない）。ピッチの芝・線・ゴール・旗は入っていない。
 * - 静止した面は 4 材質（つや消し・金属・ガラス・光る面）。色と陰（AO）は頂点の色。
 * - 動かす面（AD_N/S/E/W・RIBBON・SCREEN_1/2）の絵は、ここでキャンバスに描いて貼る。
 * - 高：椅子（SEATS）と観客（CROWD）は点の一覧から、簡単な形をまとめて描く。
 * - 中・軽：席は、段ごとの帯（SEATROWS）にキャンバスの絵を貼る。観客は 1 人 1 枚の板（ROW_CROWD）。
 * - 観客は、再生の時刻だけで動く（cheer）。点が入ると、入れた側の人が立って跳ねる。形を動かすのは頂点の計算
 */
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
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
  /** 観客の動き。t = 再生の時刻、since = 点が入ってからの秒（入る前は負、入らないなら NO_GOAL）、side = 入れた側（+1 自分・-1 相手） */
  cheer(t: number, since: number, side: number): void;
  dispose(): void;
}

/** 点が入らない再生のときの since */
export const NO_GOAL = -1e3;
/** 相手を応援する人がまとまって座る所（スタンドを上から見た角度。[まん中, 半分の幅]）と、そこ以外で、どちらも応援しない人の割合 */
const AWAY_BLOCK = [2.5, 0.42];
const NEUTRAL = 0.16;

/** 同じ組を 8 方向に分けて描く（見えない側を省くため） */
const SECTORS = 8;

const SEAT_TONES = ["#172d66", "#1f3d7c", "#273a60", "#c9d8f4"];
/** 観客の服の色（落ち着いた色＋最後がチームの緑）。白は使わない（上がった白い球が、客席に紛れて見えなくなる） */
const CLOTH = [
  "#1f2c47", "#2b2f36", "#5b616a", "#7c8490", "#8d9094", "#3c5a83",
  "#6b5e49", "#82765f", "#833737", "#3f4a3a", "#957637", OWN_KIT_JERSEY,
];
const SKIN = ["#dcae8b", "#c08a66", "#e6bd9c", "#a27454"];

/** crowd = 観客を入れる（練習では、だれもいない） */
export function createStadium(gltf: StadiumGltf, opts: { quality: Sp3dQuality; crowd: boolean }): Stadium {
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
  /** 客席の計算に渡す値：再生の時刻・点が入ってからの秒・入れた側 */
  const play = { value: new THREE.Vector3(0, NO_GOAL, 0) };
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
      if (o.name === "SEATS") group.add(...buildSeats(pts.geometry, keep, play));
      if (o.name === "CROWD" && opts.crowd) group.add(...buildCrowd(pts.geometry, keep, play));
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
      if (opts.crowd) group.add(...buildRowCrowd(src.geometry, src.matrixWorld, keep, play));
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
    cheer(t, since, side) {
      play.value.set(t, since, side);
    },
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
type Play = { value: THREE.Vector3 };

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

/** 同じ点（場所・陰の向き・色・動いた形まで同じ）を 1 つにまとめる。絵は変わらず、点ごとの計算が減る（人は 324 → 107 点、席は 12 → 8 点） */
const weld = (g: THREE.BufferGeometry): THREE.BufferGeometry => mergeVertices(g, 1e-6);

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
 * 観客の動き。aFan = [気付く早さ・くせ・くせ・応援する側（+1 自分・-1 相手・0 どちらでもない）]（人ごと）、
 * uPlay = [再生の時刻・点が入ってからの秒・入れた側]。答えは [立つ・腕を上げる・跳ねる高さ（m）・前へ乗り出す]。
 * 入れた側の人は、1 人ずつずれて立ち上がり（決まりそうな間に、腰を浮かす人もいる）、手を上げて跳ね、だんだん拍手に変わる。
 * 入れられた側の人は、前にうなだれる。ふだんは、ときどき 1 人ずつ、前に乗り出しては戻る
 */
const CROWD_HEAD = `#include <common>
          attribute vec3 aSkin;
          attribute float aAo;
          attribute vec4 aFan;
          uniform vec3 uPlay;
          vec4 crowdMove() {
            float glad = aFan.w * uPlay.z;
            float on = uPlay.y - 0.08 - 0.62 * aFan.x * aFan.x;
            float k = fract(uPlay.x / (9.0 + 7.0 * aFan.x) + aFan.z);
            float lean = smoothstep(0.0, 0.07, k) * (1.0 - smoothstep(0.3, 0.38, k)) * (0.04 + 0.12 * aFan.y);
            if (glad < 0.5) return vec4(0.0, 0.0, 0.0, lean + (glad < -0.5 ? 0.34 * step(0.3, aFan.y) : 0.1) * smoothstep(0.3, 1.5 + aFan.z, on));
            float up = max(0.42 * step(0.6, aFan.y) * smoothstep(-0.75, 0.05, uPlay.y), smoothstep(0.0, 0.36 + 0.24 * aFan.z, on));
            float calm = smoothstep(2.3 + 1.6 * aFan.y, 3.3 + 1.9 * aFan.y, on);
            float beat = uPlay.x * (1.75 + 0.75 * aFan.z) + aFan.y * 7.0;
            float hop = fract(beat);
            float arm = smoothstep(0.12, 0.5, on) * (1.0 - calm) * (0.82 + 0.18 * sin(beat * 6.2832));
            hop = smoothstep(0.3, 0.7, on) * (1.0 - 0.85 * calm) * (0.03 + 0.15 * aFan.y) * max(0.0, 5.2 * hop * (1.0 - hop) - 0.3);
            return vec4(up, arm, hop, lean * (1.0 - up));
          }`;

/** 高：形を動かす（position = 座った形、aStand = 立って手を前に、aUp = 立って手を上に）。片手だけ上げる人もいる */
const CROWD_MOVE = `#include <begin_vertex>
          if (aPart < 2.5) {
            vec4 move = crowdMove();
            float high = max(0.0, position.y - 0.42) * move.w;
            float arm = position.x * (aFan.z - 0.5) > 0.0 && aFan.x > 0.72 ? move.y * 0.12 : move.y;
            arm += (1.0 - arm) * 0.09 * (1.0 + sin(uPlay.x * (19.0 + 7.0 * aFan.z) + aFan.y * 40.0));
            transformed = mix(position, mix(aStand, aUp, arm), move.x);
            transformed.y += move.z - high * move.w * 0.5;
            transformed.z += high;
            // 立つと、ももの面が前を向く
            if (aPart > 1.5 && position.y < 0.6) vNormal = normalize(mix(vNormal, normalize(normalMatrix * (mat3(instanceMatrix) * vec3(position.x * 5.0, 0.1, 1.0))), move.x));
          }`;

/**
 * 席と観客の材質（計算式を 1 本にするため、同じ作り方にする）。形の側の印 aPart で塗り分ける：
 * 0 = 人ごとの服の色、0.75 = そで（人によって服か肌）、1 = 肌、2 = そのままの色、3 = 席（席ごとの色。人の値は使わない）
 */
function standMaterial(keep: Keep, play: Play): THREE.MeshLambertMaterial {
  return floodlit(
    keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })),
    (sh) => {
      sh.uniforms.uPlay = play;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `${CROWD_HEAD}\nattribute float aPart;\nattribute vec3 aStand;\nattribute vec3 aUp;`)
        .replace("#include <begin_vertex>", CROWD_MOVE)
        .replace(
          "#include <color_vertex>",
          `#include <color_vertex>
          vec3 own = instanceColor.rgb * color.rgb;
          vColor.rgb = aPart > 2.5 ? own : (aPart < 0.5 || (aPart < 0.9 && aFan.y > 0.16) ? own : aPart < 1.5 ? aSkin * color.rgb : color.rgb) * aAo;`,
        );
    },
    "-stand",
  );
}

function buildSeats(src: THREE.BufferGeometry, keep: Keep, play: Play): THREE.InstancedMesh[] {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const ao = src.getAttribute("color");
  const tone = src.getAttribute("_region");
  const geo = keep(weld(seatGeometry()));
  const mat = standMaterial(keep, play);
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

/** 手首の側の印（aPart）。長そでの人は服の色、半そでの人は肌の色（ひじの側は、だれでも服の色。肌の棒が胸の前に浮いて見えないように） */
const SLEEVE = 0.75;

/** 人の形の、姿勢で変わる所 */
interface PersonPose {
  /** 胴と頭の、上と前へのずれ */
  up: number;
  ahead: number;
  /** 腕（右）：肩の内・外 → ひじの外・内 → 手の外・内 */
  arm: number[][];
  /** もも：前の上（ひざ）と、後ろ（腰）の [高さ, 前後]。横から見た厚みの下の角 */
  knee: [number, number];
  hip: [number, number];
  under: [number, number];
  /** すね：ひざの裏と、足首の [高さ, 前後] */
  back: [number, number];
  ankle: [number, number];
}
const SIT: PersonPose = {
  up: 0, ahead: 0, knee: [0.55, 0.32], hip: [0.56, -0.02], under: [0.44, -0.02], back: [0.5, 0.19], ankle: [0.05, 0.31],
  arm: [[0.185, 0.93, -0.04], [0.262, 0.86, -0.04], [0.262, 0.62, 0.05], [0.185, 0.6, 0.07], [0.11, 0.58, 0.27], [0.055, 0.6, 0.25]],
};
/** 立って、胸の前で手をたたく */
const STAND: PersonPose = {
  up: 0.5, ahead: 0.23, knee: [0.5, 0.29], hip: [0.97, 0.29], under: [0.93, 0.12], back: [0.5, 0.17], ankle: [0.05, 0.27],
  arm: [[0.185, 1.43, 0.19], [0.262, 1.36, 0.19], [0.305, 1.13, 0.29], [0.23, 1.1, 0.32], [0.075, 1.27, 0.53], [0.012, 1.355, 0.52]],
};
/** 立って、両手を上げる */
const ARMS_UP: PersonPose = {
  ...STAND,
  arm: [[0.175, 1.46, 0.19], [0.262, 1.4, 0.19], [0.375, 1.66, 0.24], [0.3, 1.69, 0.24], [0.385, 1.95, 0.29], [0.322, 1.97, 0.29]],
};

/**
 * 観客（108 三角形）。aPart: 0 = 服（人ごとの色）、SLEEVE = そで（長そでなら服、半そでなら肌）、1 = 肌、2 = そのままの色。
 * 面の数は少ないまま、陰の向き（法線）を丸い体と丸い頭のものにして、角ばって見えないようにする。
 * position = 座った形、aStand = 立って手を前に、aUp = 立って手を上に（点の並びは同じ）
 */
function personGeometry(): THREE.BufferGeometry {
  const sit = personShape(SIT);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(sit.pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(sit.nrm, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(sit.col, 3));
  g.setAttribute("aPart", new THREE.Float32BufferAttribute(sit.part, 1));
  g.setAttribute("aStand", new THREE.Float32BufferAttribute(personShape(STAND).pos, 3));
  g.setAttribute("aUp", new THREE.Float32BufferAttribute(personShape(ARMS_UP).pos, 3));
  return g;
}

function personShape(pose: PersonPose): { pos: number[]; nrm: number[]; col: number[]; part: number[] } {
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
  /** a から b へ、先が細くなる 3 面の筒（腕と手）。p = 両端の印、w・d = 断面の 2 つの軸、ra・rb = 両端の太さ [w, d]。陰は丸い棒のもの。shut = 先を閉じる */
  const tube = (p: [number, number], shade: Rgb, a: P3, b: P3, w: P3, d: P3, ra: [number, number], rb: [number, number], shut = false) => {
    const ring = (q: P3, r: [number, number], k: number): [P3, P3] => {
      const t = (k / 3) * Math.PI * 2 + 0.4;
      const [cw, cd] = [Math.cos(t), Math.sin(t)];
      return [q.map((v, i) => v + w[i] * cw * r[0] + d[i] * cd * r[1]), w.map((v, i) => v * cw + d[i] * cd)];
    };
    const put = (...v: [P3, P3, number][]) => {
      for (const [q, n, o] of v) {
        pos.push(...q);
        nrm.push(...n);
        col.push(...shade);
        part.push(o);
      }
    };
    const near = (k: number): [P3, P3, number] => [...ring(a, ra, k), p[0]];
    const far = (k: number): [P3, P3, number] => [...ring(b, rb, k), p[1]];
    for (let k = 0; k < 3; k++) {
      put(near(k), near(k + 1), far(k + 1));
      put(near(k), far(k + 1), far(k));
    }
    if (shut) put(far(0), far(1), far(2));
  };
  const { up, ahead } = pose;
  const one: Rgb = [1, 1, 1];
  const SIDES = 6;
  /** 輪の i 番目の点（i = 0 が正面の右寄り。角を正面に向けない） */
  const at = (i: number, y: number, rx: number, rz: number, z: number): P3 => {
    const a = ((i + 0.5) / SIDES) * Math.PI * 2;
    return [Math.sin(a) * rx, y + up, Math.cos(a) * rz + z + ahead];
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
      face(0, one, [0, 0.72 + up, -0.05 + ahead], 0.45, at(i, y0, x0, z0, c0), at(i + 1, y0, x0, z0, c0), at(i + 1, y1, x1, z1, c1), at(i, y1, x1, z1, c1));
    }
  }
  // 腕：肩 → ひじ → 手
  for (const s of [-1, 1]) {
    const [sh, out, el, el2, ha, hb] = pose.arm.map(([x, y, z]): P3 => [s * x, y, z]);
    const c: P3 = [s * 0.17, 0.72 + up, -0.06 + ahead];
    face(0, [0.86, 0.86, 0.86], c, 0.6, sh, out, el, el2);
    // 前腕は、手首へ細くなる筒。その先に、平たく厚みのある手
    const mix = (a: P3, b: P3, t: number): P3 => a.map((v, i) => v + (b[i] - v) * t);
    const unit = (v: P3): P3 => v.map((q) => q / (Math.hypot(...v) || 1));
    const [e, h] = [mix(el, el2, 0.5), mix(ha, hb, 0.5)];
    const [ux, uy, uz] = unit(h.map((v, i) => v - e[i]));
    const [sx, sy, sz] = el.map((v, i) => v - el2[i]);
    const along = sx * ux + sy * uy + sz * uz;
    const w = unit([sx - ux * along, sy - uy * along, sz - uz * along]);
    const d = [uy * w[2] - uz * w[1], uz * w[0] - ux * w[2], ux * w[1] - uy * w[0]];
    const [wrist, tip] = [mix(e, h, 0.7), mix(e, h, 1.1)];
    tube([0, SLEEVE], one, e, wrist, w, d, [0.047, 0.047], [0.031, 0.031]);
    tube([1, 1], one, wrist, tip, w, d, [0.031, 0.031], [0.052, 0.03], true);
  }
  // 脚：ももは 1 枚、すねは左右に分ける。横からは、ももとすねの三角で厚みを見せる。
  // すねの丸みの中心は脚の芯に置いて、面を増やさずに円柱のように陰をつける
  const jeans: Rgb = [0.07, 0.085, 0.12];
  const shin: Rgb = [0.05, 0.062, 0.09];
  const { knee, hip, under, back, ankle } = pose;
  face(2, jeans, [0, -0.2, 0], 1, [-0.17, ...knee], [0.17, ...knee], [0.16, ...hip], [-0.16, ...hip]);
  for (const x of [-1, 1]) {
    face(2, shin, [x * 0.09, 0.3, 0.22], 0.15, [x * 0.04, ...ankle], [x * 0.12, ...ankle], [x * 0.17, ...knee], [x * 0.02, ...knee]);
    tri(2, jeans, [x * 0.02, 0.45, 0.12], 0.3, [x * 0.17, ...knee], [x * 0.165, ...hip], [x * 0.165, ...under]);
    tri(2, shin, [x * 0.02, 0.35, 0.24], 0.3, [x * 0.17, ...knee], [x * 0.16, ...back], [x * 0.12, ...ankle]);
  }
  // 頭：あご → ほお → 額 → 頭の丸み → てっぺん。後ろ半分と、額から上は髪（客席は見上げるので、上の面だけを髪にすると見えない）。
  // あごの先は首の中に隠す
  const hair: Rgb = [0.018, 0.012, 0.009];
  const hc: P3 = [0, 1.165 + up, -0.04 + ahead];
  const chin: P3 = [0, 1.0 + up, -0.05 + ahead];
  const top: P3 = [0, 1.3 + up, -0.05 + ahead];
  const skull: [number, number, number, number][] = [
    [1.085, 0.082, 0.096, -0.03],
    [1.2, 0.1, 0.113, -0.042],
    [1.265, 0.072, 0.082, -0.05],
  ];
  for (let i = 0; i < SIDES; i++) {
    const [lo, mid, hi] = skull.map(([y, rx, rz, z]) => at(i, y, rx, rz, z));
    const [lo2, mid2, hi2] = skull.map(([y, rx, rz, z]) => at(i + 1, y, rx, rz, z));
    const rear = i >= 1 && i <= 3; // 左右同じになる 3 面
    tri(1, one, hc, 1, chin, lo2, lo);
    face(rear ? 2 : 1, rear ? hair : one, hc, 1, lo, lo2, mid2, mid);
    face(2, hair, hc, 1, mid, mid2, hi2, hi);
    tri(2, hair, hc, 1, hi, hi2, top);
  }
  return { pos, nrm, col, part };
}

/** 人ごとの、動きのくせと応援する側。服がチームの緑（いちばん後ろの色）の人は、いつも自分の側 */
function fanOf(i: number, x: number, z: number, cloth: number): number[] {
  const away = Math.abs(Math.atan2(z / 80, x / 60) - AWAY_BLOCK[0]) < AWAY_BLOCK[1];
  const side = cloth === CLOTH.length - 1 ? 1 : away ? -1 : hash(i, 5) < NEUTRAL ? 0 : 1;
  return [hash(i, 6), hash(i, 7), hash(i, 8), side];
}

function buildCrowd(src: THREE.BufferGeometry, keep: Keep, play: Play): THREE.InstancedMesh[] {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const ao = src.getAttribute("color");
  const tone = src.getAttribute("_region");
  const base = keep(weld(personGeometry()));
  const mat = standMaterial(keep, play);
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
    for (const name of ["position", "normal", "color", "aPart", "aStand", "aUp"]) geo.setAttribute(name, base.getAttribute(name));
    geo.setIndex(base.getIndex());
    const aSkin = new Float32Array(ids.length * 3);
    const aAo = new Float32Array(ids.length);
    const aFan = new Float32Array(ids.length * 4);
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
      aFan.set(fanOf(i, p.x, p.z, code % 16), k * 4);
    });
    geo.setAttribute("aSkin", new THREE.InstancedBufferAttribute(aSkin, 3));
    geo.setAttribute("aAo", new THREE.InstancedBufferAttribute(aAo, 1));
    geo.setAttribute("aFan", new THREE.InstancedBufferAttribute(aFan, 4));
    mesh.computeBoundingSphere();
    return mesh;
  });
}

/** 中・軽の観客の板：横と縦（m）、帯から前へ出す量（m）、席のうち人がいる割合（[少ない所, 多い所]） */
const CARD_M = [1, 2.1];
const CARD_AHEAD_M = 0.14;
const CARD_RATE = [0.2, 0.56];
/** 服の色（CLOTH）の割合。高の人の一覧（stadium.glb の CROWD）と同じにする */
const CLOTH_RATE = [0.2, 0.15, 0.12, 0.1, 0.08, 0.07, 0.06, 0.045, 0.035, 0.025, 0.015, 0.1];
/** 板の人の明るさ。板はまっすぐ立っていて上からの光を受けにくいので、高の立体の人とそろうまで上げる */
const CARD_BRIGHT = 1.8;
/** 帯の絵 1 枚（12m）の、席の数 */
const ROW_SEATS = 23;

/** 中・軽の観客。段ごとの帯の下のふちに、1 人ずつ板を立てる。絵（drawFans）は 座る・手をたたく・両手を上げる・片手を上げる */
function buildRowCrowd(src: THREE.BufferGeometry, world: THREE.Matrix4, keep: Keep, play: Play): THREE.InstancedMesh[] {
  const pos = src.getAttribute("position");
  const nrm = src.getAttribute("normal");
  const uv = src.getAttribute("uv");
  const ao = src.getAttribute("color");
  const index = src.getIndex()!;
  const spots: number[] = [];
  const yaws: number[] = [];
  const shades: number[] = [];
  const [a, b, n, p] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let t = 0; t < index.count; t += 3) {
    const v = [0, 1, 2].map((k) => index.getX(t + k));
    const floor = Math.max(...v.map((i) => uv.getY(i)));
    const low = v.filter((i) => uv.getY(i) > floor - 0.1).sort((i, j) => uv.getX(i) - uv.getX(j));
    if (low.length !== 2) continue; // 下のふちを持つ三角形だけ（四角 1 つに 1 回）
    const [u0, u1] = low.map((i) => uv.getX(i) * ROW_SEATS - 0.5);
    a.fromBufferAttribute(pos, low[0]).applyMatrix4(world);
    b.fromBufferAttribute(pos, low[1]).applyMatrix4(world);
    n.fromBufferAttribute(nrm, low[0]).transformDirection(world);
    for (let s = Math.ceil(u0); s < u1; s++) {
      p.lerpVectors(a, b, (s - u0) / (u1 - u0));
      const busy = hash(Math.floor(p.x / 7) * 31 + Math.floor(p.z / 7) * 57, 9);
      if (hash(t + s * 7, 10) > CARD_RATE[0] + (CARD_RATE[1] - CARD_RATE[0]) * busy) continue;
      spots.push(p.x + n.x * CARD_AHEAD_M, p.y, p.z + n.z * CARD_AHEAD_M);
      yaws.push(Math.atan2(n.x, n.z));
      shades.push(ao.getX(low[0]));
    }
  }
  const at = new THREE.BufferAttribute(new Float32Array(spots), 3);
  const map = keep(canvasTexture(drawFans(), false));
  map.colorSpace = THREE.NoColorSpace; // 色ではなく、塗り分けの割合
  const mat = floodlit(
    keep(new THREE.MeshLambertMaterial({ map, alphaTest: 0.45, side: THREE.DoubleSide })),
    (sh) => {
      sh.uniforms.uPlay = play;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", `${CROWD_HEAD}\nvarying vec3 vSkin;`)
        .replace("#include <color_vertex>", "#include <color_vertex>\nvColor.rgb *= aAo;\nvSkin = aSkin * aAo;")
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vec4 move = crowdMove();
          float cell = move.x < 0.5 ? 0.0 : move.y < 0.5 ? 1.0 : aFan.x > 0.72 ? 3.0 : 2.0;
          transformed.y += (move.x < 0.5 ? move.x : move.x - 1.0) * 0.5 + move.z - move.w * 0.12;
          vMapUv.x = (cell + (aFan.z < 0.5 ? uv.x : 1.0 - uv.x)) * 0.25;`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vSkin;")
        .replace("#include <map_fragment>", "vec4 fan = texture2D(map, vMapUv);\ndiffuseColor = vec4(vSkin * fan.g + vec3(0.13, 0.15, 0.2) * fan.b, fan.a);")
        .replace("#include <color_fragment>", `diffuseColor.rgb = (diffuseColor.rgb + vColor.rgb * fan.r) * ${CARD_BRIGHT.toFixed(2)};`);
    },
    "-fans",
  );
  const card = keep(new THREE.PlaneGeometry(CARD_M[0], CARD_M[1]).translate(0, CARD_M[1] / 2, 0));
  const cardUv = card.getAttribute("uv");
  for (let i = 0; i < cardUv.count; i++) cardUv.setY(i, 1 - cardUv.getY(i)); // 絵は上が v = 0
  const cloth = CLOTH.map((c) => new THREE.Color(c));
  const skin = SKIN.map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const grow = new THREE.Vector3();
  return sectorsOf(at).map((ids) => {
    const geo = keep(card.clone());
    const aSkin = new Float32Array(ids.length * 3);
    const aAo = new Float32Array(ids.length);
    const aFan = new Float32Array(ids.length * 4);
    const mesh = keep(new THREE.InstancedMesh(geo, mat, ids.length));
    mesh.name = "crowd";
    ids.forEach((i, k) => {
      let kind = 0;
      for (let r = hash(i, 11) - CLOTH_RATE[0]; r > 0 && kind < CLOTH.length - 1; r -= CLOTH_RATE[kind]) kind++;
      m.makeRotationY(yaws[i]).scale(grow.setScalar(0.93 + hash(i, 3) * 0.12)).setPosition(at.getX(i), at.getY(i), at.getZ(i));
      mesh.setMatrixAt(k, m);
      mesh.setColorAt(k, cloth[kind]);
      skin[Math.floor(hash(i, 12) * skin.length)].toArray(aSkin, k * 3);
      aAo[k] = Math.min(1.1, shades[i] * 1.15);
      aFan.set(fanOf(i, at.getX(i), at.getZ(i), kind), k * 4);
    });
    geo.setAttribute("aSkin", new THREE.InstancedBufferAttribute(aSkin, 3));
    geo.setAttribute("aAo", new THREE.InstancedBufferAttribute(aAo, 1));
    geo.setAttribute("aFan", new THREE.InstancedBufferAttribute(aFan, 4));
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
    // ひし形。右端のものは半分が絵の外に出るので、左端にも同じ物を描く（絵は横にくり返す）
    for (const at of [cx + 384, cx + 384 - 1536]) {
      x.save();
      x.translate(at, 30);
      x.rotate(Math.PI / 4);
      x.fillRect(-9, -9, 18, 18);
      x.restore();
    }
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
 * 中・軽の席の帯：横 12m ぶん × 4 段ぶんの、椅子の絵。1 段の帯は高さ 0.82m なので、横と縦で 1m あたりの画素が違う
 */
function drawSeatRows(): HTMLCanvasElement {
  const W = 1024;
  const ROW = 128;
  const [cv, x] = canvas2d(W, ROW * 4);
  if (!x) return cv;
  const mx = W / 12;
  const my = ROW / 0.82;
  for (let row = 0; row < 4; row++) {
    x.save();
    x.beginPath();
    x.rect(0, row * ROW, W, ROW);
    x.clip();
    const Y = (h: number) => (row + 1) * ROW - h * my;
    for (let i = 0; i < ROW_SEATS; i++) {
      const cx = ((i + 0.5) * W) / ROW_SEATS;
      // 背もたれは上が明るく、座面の前のふちが光り、その下は暗い
      const g = x.createLinearGradient(0, Y(0.78), 0, Y(0));
      const tone = hash(i, row);
      g.addColorStop(0, "#5f7fc6");
      g.addColorStop(0.07, tone < 0.6 ? "#28509f" : "#1f3d7c");
      g.addColorStop(0.44, tone < 0.6 ? "#1c3872" : "#172d5e");
      g.addColorStop(0.46, "#35569c");
      g.addColorStop(0.53, "#1c3568");
      g.addColorStop(0.56, "#0d1830");
      g.addColorStop(1, "#0a1226");
      x.fillStyle = g;
      x.beginPath();
      x.moveTo(cx - 0.2 * mx, Y(0));
      x.lineTo(cx - 0.215 * mx, Y(0.7));
      x.quadraticCurveTo(cx - 0.21 * mx, Y(0.78), cx - 0.16 * mx, Y(0.78));
      x.lineTo(cx + 0.16 * mx, Y(0.78));
      x.quadraticCurveTo(cx + 0.21 * mx, Y(0.78), cx + 0.215 * mx, Y(0.7));
      x.lineTo(cx + 0.2 * mx, Y(0));
      x.fill();
    }
    x.restore();
  }
  return cv;
}

/**
 * 中・軽の観客の絵。左から、座る・手をたたく・両手を上げる・片手を上げる（1 人 1m × 2.1m）。
 * 色は塗り分けの割合：赤 = 服（人ごとの色）、緑 = 肌、青 = 髪とズボン。明るさが陰になる
 */
function drawFans(): HTMLCanvasElement {
  const [W, H] = [128, 256];
  const [cv, x] = canvas2d(W * 4, H);
  if (!x) return cv;
  const [px, py] = [W / CARD_M[0], H / CARD_M[1]];
  const ink = (r: number, g: number, b: number) => `rgb(${r * 255}, ${g * 255}, ${b * 255})`;
  [SIT, STAND, ARMS_UP, null].forEach((pose, cell) => {
    const body = pose ?? STAND;
    const X = (m: number) => (cell + 0.5) * W + m * px;
    const Y = (h: number) => H - h * py;
    const up = body.up;
    const shape = (color: string | CanvasGradient, pts: [number, number][]) => {
      x.fillStyle = color;
      x.beginPath();
      pts.forEach(([a, b], i) => (i ? x.lineTo(X(a), Y(b)) : x.moveTo(X(a), Y(b))));
      x.fill();
    };
    const limb = (color: string, width: number, pts: number[][]) => {
      x.strokeStyle = color;
      x.lineWidth = width * px;
      x.lineCap = "round";
      x.lineJoin = "round";
      x.beginPath();
      pts.forEach(([a, b], i) => (i ? x.lineTo(X(a), Y(b)) : x.moveTo(X(a), Y(b))));
      x.stroke();
    };
    // 脚：すね → もも（座ると、ももは手前を向いて短く見える）
    for (const s of [-1, 1]) {
      limb(ink(0, 0, 0.42), 0.1, [[s * 0.085, 0.1], [s * 0.095, 0.5]]);
      limb(ink(0, 0, 0.6), 0.13, up ? [[s * 0.095, 0.5], [s * 0.09, 0.92]] : [[s * 0.1, 0.5], [s * 0.1, 0.52]]);
    }
    // 首 → 胴（なで肩。下のほうほど暗い）
    limb(ink(0, 0.8, 0), 0.1, [[0, 0.98 + up], [0, 1.08 + up]]);
    const g = x.createLinearGradient(0, Y(1.0 + up), 0, Y(0.4 + up));
    g.addColorStop(0, ink(1, 0, 0));
    g.addColorStop(0.55, ink(0.86, 0, 0));
    g.addColorStop(1, ink(0.5, 0, 0));
    shape(g, [[-0.16, 0.42 + up], [-0.205, 0.8 + up], [-0.18, 0.95 + up], [-0.06, 1.03 + up], [0.06, 1.03 + up], [0.18, 0.95 + up], [0.205, 0.8 + up], [0.16, 0.42 + up]]);
    // 腕：肩 → ひじ → 手
    for (const s of [-1, 1]) {
      const arm = (pose ?? (s < 0 ? ARMS_UP : STAND)).arm;
      const mid = (i: number) => [(s * (arm[i][0] + arm[i + 1][0])) / 2, (arm[i][1] + arm[i + 1][1]) / 2];
      const [sh, el, ha] = [mid(0), mid(2), mid(4)];
      limb(ink(0.72, 0, 0), 0.085, [sh, el, [el[0] + (ha[0] - el[0]) * 0.7, el[1] + (ha[1] - el[1]) * 0.7]]);
      limb(ink(0, 0.95, 0), 0.075, [ha, [ha[0], ha[1] + 0.01]]);
    }
    // 頭：髪 → 顔
    x.fillStyle = ink(0, 0, 0.12);
    x.beginPath();
    x.ellipse(X(0), Y(1.185 + up), 0.105 * px, 0.125 * py, 0, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = ink(0, 0.95, 0);
    x.beginPath();
    x.ellipse(X(0), Y(1.145 + up), 0.086 * px, 0.1 * py, 0, 0, Math.PI * 2);
    x.fill();
  });
  return cv;
}
