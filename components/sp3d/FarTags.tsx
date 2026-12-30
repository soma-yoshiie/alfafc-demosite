"use client";

/**
 * 遠くから見ている間の目印（specs/board-drill-3d.md §2-4）：選手の頭の上に番号の丸、ボールの所にボールの印。
 * ピッチ全体を映すと、選手は 10px ほど、ボールは 1〜2px にしかならず、だれがどこにいるかが分からないため。
 * 近づいて、服の番号が読める大きさになったら消える。盤面の形は知らない。
 *
 * 大きさは画面の px で決め、全員ぶんを 1 回で描く。丸を押すのは、その人を押すのと同じ（指では、体が小さすぎてつかめない）。
 */
import { useEffect, useMemo, type RefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import type { Vec3 } from "@/lib/sp3d/motionPlan";
import type { CrowdPlayer, Places } from "./PlayerCrowd";

/** ボールの印の id */
export const BALL_TAG = "ball";

/** 丸の高さ・文字の大きさ・頭との間・ボールの印の大きさ（px） */
const TAG_PX = 20;
const TEXT_PX = 12;
const GAP_PX = 2;
const BALL_PX = 12;
const LINE_PX = 1.5;
/** 丸を付ける高さ（m）。跳んだり倒れたりしても、上下させない */
export const TAG_AT_M = 1.9;
/** 頭の上の点から、丸の真ん中まで（px） */
export const TAG_LIFT_PX = GAP_PX + TAG_PX / 2;
/** 立っている人の背が、画面で何 px になったら [薄れ始め, 消える] か。背番号は背中にしか無いので、こちらを向いた人の番号も分かるように、大きく映るまで出しておく */
const NEAR_PX = [112, 120];
/** 「全景」（スタジアムを外から見る）では、寄ってから出す：カメラからの距離（m）で [全部見える, 見え始め] */
const SKYLINE_M = [90, 125];
/** 丸が重なったら、これだけ離れるまで、お互いに押し合う。もとの場所からは、これより離れない（px） */
const APART_PX = { gap: 1, most: 9, rounds: 4 };
/** 丸の外側でも、押したとみなす幅（px）。広げると、回そうとした指が人をつかんでしまう */
const REACH_PX = 2;

/** 1 つのボールに関わる人たちと、そのボール */
export interface TagCrew {
  players: CrowdPlayer[];
  places: Places;
  /** いま描いているボールの位置。ボールが無ければ省く */
  ball?: RefObject<Vec3>;
}

interface Tag {
  /** 組の番号と、その中の人（か BALL_TAG） */
  crew: number;
  id: string;
  w: number;
  h: number;
  /** 頭の上の点から、丸の真ん中までの高さ（px） */
  lift: number;
  /** 絵の中の場所（0〜1）：左・上・右・下 */
  uv: [number, number, number, number];
  /** 画面での真ん中（px）・重ならないように動かした分・濃さ・カメラからの距離（m） */
  x: number;
  y: number;
  dx: number;
  dy: number;
  alpha: number;
  depth: number;
}

/** 番号の丸とボールを 1 枚の絵に並べる。scale = 画面の細かさ（絵の 1 点を、画面の 1 点に写す） */
function drawTags(crews: readonly TagCrew[], scale: number): { texture: THREE.CanvasTexture; tags: Tag[] } {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = `700 ${TEXT_PX}px ${getComputedStyle(document.body).fontFamily}`;
  ctx.font = font;
  const all = crews.flatMap(({ players, ball }, crew) => [
    ...players.map((p) => ({ crew, id: p.id, p, w: Math.max(TAG_PX, 2 * Math.ceil(ctx.measureText(textOf(p)).width / 2 + 5)), h: TAG_PX, x: 0, y: 0 })),
    ...(ball ? [{ crew, id: BALL_TAG, p: null, w: BALL_PX, h: BALL_PX, x: 0, y: 0 }] : []),
  ]);
  const [W, row] = [256, TAG_PX + 2];
  let [x, y] = [1, 1];
  for (const c of all) {
    if (x + c.w + 1 > W) [x, y] = [1, y + row];
    [c.x, c.y] = [x, y];
    x += c.w + 2;
  }
  const H = y + row;
  canvas.width = Math.ceil(W * scale);
  canvas.height = Math.ceil(H * scale);
  ctx.scale(scale, scale);
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.lineWidth = LINE_PX;
  for (const c of all) {
    const r = c.h / 2;
    const [cx, cy] = [c.x + c.w / 2, c.y + r];
    const inner = r - LINE_PX / 2;
    ctx.fillStyle = c.p ? c.p.colors.jersey : "#ffffff";
    ctx.strokeStyle = c.p ? c.p.colors.number : "#16212c";
    ctx.beginPath();
    ctx.arc(c.x + r, cy, inner, Math.PI / 2, -Math.PI / 2);
    ctx.arc(c.x + c.w - r, cy, inner, -Math.PI / 2, Math.PI / 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    if (c.p) {
      // 背番号の無い人の「–」も、数字と同じ高さの真ん中に
      const text = textOf(c.p);
      const m = ctx.measureText(text);
      ctx.fillText(text, cx, cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = false;
  texture.premultiplyAlpha = true;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return {
    texture,
    tags: all.map((c) => ({ crew: c.crew, id: c.id, w: c.w, h: c.h, lift: c.p ? GAP_PX + c.h / 2 : 0, uv: [(c.x - 1) / W, (c.y - 1) / H, (c.x + c.w + 1) / W, (c.y + c.h + 1) / H], x: 0, y: 0, dx: 0, dy: 0, alpha: 0, depth: 0 })),
  };
}

/** 丸の中の文字。背番号の無い人は、2D の丸と同じ「–」 */
const textOf = (p: CrowdPlayer): string => p.number || "–";

/** 重なった丸を、少しずつ離す。ボールの印は動かさず、丸のほうがよける */
function spread(tags: readonly Tag[]) {
  const shown = tags.filter((t) => t.alpha > 0);
  for (const t of shown) t.dx = t.dy = 0;
  for (let round = 0; round < APART_PX.rounds; round++) {
    for (let i = 0; i < shown.length; i++) {
      for (let k = 0; k < i; k++) {
        const [a, b] = [shown[i], shown[k]];
        const x = a.x + a.dx - b.x - b.dx;
        const y = a.y + a.dy - b.y - b.dy;
        const need = (a.w + b.w) / 2 + APART_PX.gap;
        const d = Math.hypot(x, y);
        if (d >= need) continue;
        // ぴったり重なっているときは、横へ
        const [ux, uy] = d > 0.01 ? [x / d, y / d] : [1, 0];
        const [fa, fb] = a.id === BALL_TAG ? [0, b.id === BALL_TAG ? 0 : 1] : b.id === BALL_TAG ? [1, 0] : [0.5, 0.5];
        a.dx += ux * (need - d) * fa;
        a.dy += uy * (need - d) * fa;
        b.dx -= ux * (need - d) * fb;
        b.dy -= uy * (need - d) * fb;
      }
    }
    for (const t of shown) {
      const far = Math.hypot(t.dx, t.dy);
      if (far > APART_PX.most) [t.dx, t.dy] = [(t.dx / far) * APART_PX.most, (t.dy / far) * APART_PX.most];
    }
  }
  for (const t of shown) [t.x, t.y] = [t.x + t.dx, t.y + t.dy];
}

function createTags(crews: readonly TagCrew[], scale: number) {
  const { texture, tags } = drawTags(crews, scale);
  const n = tags.length;
  // 場所は、画面の座標（−1〜1）をじかに書く。z は濃さ
  const place = new THREE.BufferAttribute(new Float32Array(n * 12), 3).setUsage(THREE.DynamicDrawUsage);
  const uv = new THREE.BufferAttribute(new Float32Array(n * 8), 2).setUsage(THREE.DynamicDrawUsage);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", place);
  geometry.setAttribute("uv", uv);
  geometry.setIndex(Array.from({ length: n }, (_, i) => [0, 2, 1, 1, 2, 3].map((k) => i * 4 + k)).flat());
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: texture } },
    transparent: true,
    premultipliedAlpha: true,
    depthTest: false,
    depthWrite: false,
    vertexShader: `varying vec2 vUv; varying float vAlpha;
      void main() { vUv = uv; vAlpha = position.z; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying float vAlpha;
      void main() { gl_FragColor = texture2D(map, vUv) * vAlpha; }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "far-tags";
  mesh.frustumCulled = false;
  mesh.renderOrder = 30; // 人や線の手前に

  const head = new THREE.Vector3();
  const drawn = [...tags];
  const view = { w: 1, h: 1 };
  const lay = (camera: THREE.PerspectiveCamera, w: number, h: number, now: readonly TagCrew[], nearOnly: boolean) => {
    view.w = w;
    view.h = h;
    camera.updateMatrixWorld();
    /** 1m 先に立つ人の背（px） */
    const tallAt1m = (1.8 * h) / (2 * Math.tan((camera.fov * Math.PI) / 360));
    for (const tag of tags) {
      const { places, ball } = now[tag.crew];
      const at = places.get(tag.id);
      tag.alpha = 0;
      if (tag.id === BALL_TAG && ball) head.copy(ball.current);
      else if (at) head.set(at.x, TAG_AT_M, at.z);
      else continue;
      tag.depth = -head.applyMatrix4(camera.matrixWorldInverse).z;
      if (tag.depth <= camera.near) continue;
      tag.alpha = 1 - THREE.MathUtils.smoothstep(tallAt1m / tag.depth, NEAR_PX[0], NEAR_PX[1]);
      if (nearOnly) tag.alpha *= 1 - THREE.MathUtils.smoothstep(tag.depth, SKYLINE_M[0], SKYLINE_M[1]);
      head.applyMatrix4(camera.projectionMatrix);
      tag.x = ((head.x + 1) / 2) * w;
      tag.y = ((1 - head.y) / 2) * h - tag.lift;
    }
    spread(tags);
    // 遠い人から描いて、近い人を手前に。ボールの印は、いちばん手前
    drawn.sort((a, b) => Number(a.id === BALL_TAG) - Number(b.id === BALL_TAG) || b.depth - a.depth);
    drawn.forEach((tag, i) => {
      // 絵の点と画面の点をそろえる（ずれると、文字がにじむ）
      const left = Math.round((tag.x - tag.w / 2 - 1) * scale) / scale;
      const top = Math.round((tag.y - tag.h / 2 - 1) * scale) / scale;
      for (let k = 0; k < 4; k++) {
        const x = left + (k % 2) * (tag.w + 2);
        const y = top + (k >> 1) * (tag.h + 2);
        place.setXYZ(i * 4 + k, (x / w) * 2 - 1, 1 - (y / h) * 2, tag.alpha);
        uv.setXY(i * 4 + k, tag.uv[(k % 2) * 2], tag.uv[(k >> 1) * 2 + 1]);
      }
    });
    place.needsUpdate = uv.needsUpdate = true;
  };

  const press = new THREE.Vector3();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  mesh.raycast = (caster, hits) => {
    caster.ray.at(1, press).project(caster.camera);
    const x = ((press.x + 1) / 2) * view.w;
    const y = ((1 - press.y) / 2) * view.h;
    let best = -1;
    let near = Infinity;
    tags.forEach((tag, i) => {
      if (tag.alpha < 0.5 || Math.abs(x - tag.x) > tag.w / 2 + REACH_PX || Math.abs(y - tag.y) > tag.h / 2 + REACH_PX) return;
      const d = Math.hypot(x - tag.x, y - tag.y);
      if (d < near) [near, best] = [d, i];
    });
    if (best < 0) return;
    // つかんだ所は、頭の高さの面と、押した線の交わる所（空を向いているときは、面と交わらない）
    ground.constant = tags[best].id === BALL_TAG ? 0 : -TAG_AT_M;
    const point = caster.ray.intersectPlane(ground, new THREE.Vector3());
    if (point) hits.push({ distance: 0, point, object: mesh, index: best });
  };
  return { mesh, geometry, material, texture, tags, lay };
}

interface FarTagsProps {
  /** 組がいくつあっても、丸どうしがよけ合うように、まとめて渡す */
  crews: readonly TagCrew[];
  /** 遠くの丸を出さない（「全景」。スタジアムを見せる視点なので、寄ってから出す） */
  nearOnly: boolean;
  onDown?: (id: string, e: ThreeEvent<PointerEvent>) => void;
  onFocus?: (id: string, e: ThreeEvent<MouseEvent>, crew: number) => void;
}

export default function FarTags({ crews, nearOnly, onDown, onFocus }: FarTagsProps) {
  const dpr = useThree((s) => s.viewport.dpr);
  const invalidate = useThree((s) => s.invalidate);
  const signature = crews.map((c) => [...c.players.map((p) => `${p.id}:${p.number}:${p.colors.jersey}`), c.ball ? BALL_TAG : ""].join("|")).join("/");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const made = useMemo(() => createTags(crews, dpr), [signature, dpr]);
  useEffect(() => {
    invalidate();
    return () => {
      made.geometry.dispose();
      made.material.dispose();
      made.texture.dispose();
    };
  }, [made, invalidate]);
  // カメラ（-1）・選手（-0.5）・ボール（-0.25）のあと
  useFrame(({ camera, size }) => made.lay(camera as THREE.PerspectiveCamera, size.width, size.height, crews, nearOnly), -0.2);
  const tagOf = (e: { index?: number }) => made.tags[e.index!];
  return (
    <primitive
      object={made.mesh}
      onPointerDown={onDown && ((e: ThreeEvent<PointerEvent>) => onDown(tagOf(e).id, e))}
      onDoubleClick={onFocus && ((e: ThreeEvent<MouseEvent>) => onFocus(tagOf(e).id, e, tagOf(e).crew))}
    />
  );
}
