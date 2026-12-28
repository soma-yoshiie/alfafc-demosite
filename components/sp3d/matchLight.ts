/**
 * 試合の光（夕暮れ＋照明）。three.js だけに依存する。正本は specs/sp3d-models.md §7。
 *
 * 光は 3 つ：影を落とす主な光・反対側からの弱い光（影なし）・まわりの映り込み（reflection.ts。
 * その場で作る。ファイルは読まない）。影の絵は、見ている所のまわりだけに使って細かくする。
 */
import * as THREE from "three";
import { createReflection } from "./reflection";

export type Sp3dQuality = "high" | "medium" | "mobile";

export const MATCH_LOOK = {
  exposure: 1.0,
  sun: { color: "#fff1dc", intensity: 2.9, dir: [-0.52, 0.78, 0.36] as [number, number, number] },
  fill: { color: "#e2e9f4", intensity: 1.05, dir: [0.62, 0.5, -0.6] as [number, number, number] },
  envIntensity: 0.85,
  /** 見えている空 */
  sky: { top: "#16305c", mid: "#5c7fb4", horizon: "#f3c79d" },
  /** 映り込みの空。見えている空の青をそのまま使うと、白い上着の陰が薄紫に見えるので、色を抑える */
  reflect: { top: "#3a4862", mid: "#8d9db5", horizon: "#f3c79d", ground: "#24482b" },
  fog: "#8fa3bd",
} as const;

export interface MatchLight {
  group: THREE.Group;
  environment: THREE.Texture;
  /** 影の絵を、見ている所（x, z）のまわり半径 r（m）に合わせる */
  focus(x: number, z: number, r: number): void;
  dispose(): void;
}

let drawable: boolean | null = null;

/** この端末で 3D を描けるか（WebGL2 が使えない端末では、描く部品が黙って止まり、準備中のまま終わらない） */
export function canDraw3d(): boolean {
  if (drawable === null) {
    const gl = document.createElement("canvas").getContext("webgl2");
    drawable = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return drawable;
}

let softShadows: boolean | null = null;

/**
 * やわらかい影が、この端末で正しく出るか。やわらかい影は、影の絵の深さとの比べ合わせを GPU に任せるが、
 * いつも「影の中」と答える端末がある（iPhone のシミュレータ）。そのまま使うと、ピッチが全部日陰になる。
 * 小さな絵で 1 度だけ試し、だめなら、計算式の中で比べる影（ふちが硬い）を使う。
 */
export function softShadowsWork(): boolean {
  if (softShadows !== null) return softShadows;
  softShadows = true; // 試せないときは、ふつうに描く
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const gl = canvas.getContext("webgl2");
  if (!gl) return softShadows;

  // 深さが全部 0.5 の、影の絵
  const depth = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, depth);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 8, 8);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
  gl.clearDepth(0.5);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  // それより手前（0.25）は日なたのはず。赤＝比べた答え（日なたが 1）、緑＝描けた印
  const program = gl.createProgram();
  const add = (type: number, body: string) => {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, `#version 300 es\nprecision highp float; precision highp sampler2DShadow;\n${body}`);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  };
  add(gl.VERTEX_SHADER, "void main() { gl_Position = vec4(vec2((gl_VertexID << 2) & 4, (gl_VertexID << 1) & 4) - 1., 0., 1.); }");
  add(
    gl.FRAGMENT_SHADER,
    `uniform sampler2DShadow t; out vec4 c;
    void main() {
      vec2 p = gl_FragCoord.xy / 8.;
      float lit = 1.;
      if (p.x < 1.) lit = texture(t, vec3(p, .25)); // 条件の中で読む（three の影と同じ。外で読むと、描かれない端末がある）
      c = vec4(lit, 1., 0., 1.);
    }`,
  );
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const pixel = new Uint8Array(4);
  gl.readPixels(4, 4, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  softShadows = !(pixel[1] > 127 && pixel[0] < 128);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return softShadows;
}

/** 映り込みは、品質によらず同じ。1 度作ったら使い回す */
let reflection: THREE.Texture | null = null;

export function createMatchLight(quality: Sp3dQuality): MatchLight {
  const group = new THREE.Group();
  group.name = "matchLight";
  const sun = new THREE.DirectionalLight(MATCH_LOOK.sun.color, MATCH_LOOK.sun.intensity);
  const dir = new THREE.Vector3(...MATCH_LOOK.sun.dir).normalize();
  sun.position.copy(dir).multiplyScalar(60);
  if (quality !== "mobile") {
    sun.castShadow = true;
    const size = quality === "high" ? 2048 : 1024;
    sun.shadow.mapSize.set(size, size);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 130;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.02;
    sun.shadow.radius = 2.5;
  }
  group.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(MATCH_LOOK.fill.color, MATCH_LOOK.fill.intensity);
  fill.position.set(...MATCH_LOOK.fill.dir).multiplyScalar(60);
  group.add(fill);

  const environment = (reflection ??= createReflection(MATCH_LOOK.reflect));

  let last = "";
  return {
    group,
    environment,
    focus(x, z, r) {
      if (!sun.castShadow) return;
      // 影の絵の 1 点ぶんの刻みでだけ動かす（少しずつ動かすと影のふちがちらつく）
      const step = Math.max(0.25, (r * 2) / 64);
      const fx = Math.round(x / step) * step;
      const fz = Math.round(z / step) * step;
      const key = `${fx}|${fz}|${r}`;
      if (key === last) return;
      last = key;
      sun.target.position.set(fx, 0, fz);
      sun.position.set(fx + dir.x * 60, dir.y * 60, fz + dir.z * 60);
      const cam = sun.shadow.camera;
      cam.left = cam.bottom = -r;
      cam.right = cam.top = r;
      cam.updateProjectionMatrix();
      sun.target.updateMatrixWorld();
    },
    dispose() {
      environment.dispose(); // 画面の部品のメモリだけ返す（また使うときは three が送り直す）
      sun.shadow.map?.dispose();
    },
  };
}
