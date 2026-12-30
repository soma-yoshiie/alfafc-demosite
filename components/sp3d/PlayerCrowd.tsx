"use client";

/**
 * 選手全員をまとめて描く部品（正本は specs/sp3d-models.md §6・§10・§11）。盤面の形を知らない。
 *
 * ・1 人 = SkinnedMesh 1 つ。全員を 1 つの useFrame で動かす
 * ・姿勢は perform.ts が、最初から最後までを前もって作る（時刻だけで決まる）。画面を止めないように、
 *   1 人ずつ裏で作り、できるまでは下書きの姿勢を出す
 * ・細かさ L0・L1・L2 はカメラからの距離で形を差し替える（境目に幅を持たせる）
 * ・クリックの当たりは見えない円柱（骨で動く形は raycast しない）
 * ・影は高と中だけ。軽は、足元の丸い影と、日の向きに伸びるだ円の影を、全員ぶん 1 回の描画にまとめる
 * ・靴の下の暗がりは、どの品質でも出す（全員ぶんで 1 回の描画）
 */

import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import {
  applyPose,
  composePlayerGeometry,
  createPlayerMaterial,
  createPlayerSkeleton,
  getNumberInk,
  type PlayerAssets,
  type PlayerColors,
  type PlayerLod,
  type PlayerMaterial,
  type PlayerParts,
} from "./playerModel";
import { MATCH_LOOK, type Sp3dQuality } from "./matchLight";
import { createPose, samplePose, type ClipData } from "@/lib/sp3d/pose";
import { breathe, createPerformance, type Performance } from "@/lib/sp3d/perform";
import { toScene, type Frame } from "@/lib/sp3d/frame";
import { ballHolder, createSample, dataPosition, sample, type MotionPlan, type Vec2 } from "@/lib/sp3d/motionPlan";
import { LOWER_JOINTS, STUD_M, soleEnds, solveFK } from "@/lib/sp3d/body";
import { JOINT_COUNT, jointIndex } from "@/lib/sp3d/rig";

export interface CrowdPlayer {
  /** motionPlan の actor の id と同じ */
  id: string;
  colors: PlayerColors;
  parts: PlayerParts;
  /** 背番号の表示（空なら番号なし） */
  number: string;
}

/**
 * 手でボールを持っている間の、両手の中ほどの位置（持っていなければ active = false）。
 * weight は、ボールの道すじから手の位置へ寄せる割合（持ち始め・放したあとは 0〜1 でつなぐ）
 */
export interface BallHandPosition {
  active: boolean;
  weight: number;
  x: number;
  y: number;
  z: number;
}

/** 選手の id → いま描いている所（場面の座標） */
export type Places = Map<string, Vec2>;

export interface PlayerCrowdProps {
  assets: PlayerAssets;
  clips: ReadonlyMap<string, ClipData>;
  plan: MotionPlan;
  /** 計画を場面のどこに置くか。省くと、計画の座標のまま（指で動かす画面では使わない） */
  frame?: Frame;
  players: CrowdPlayer[];
  /** 再生の時刻（秒）。助走のぶんは -plan.leadIn から */
  getTime: () => number;
  quality: Sp3dQuality;
  onDown?: (id: string, e: ThreeEvent<PointerEvent>) => void;
  onFocus?: (id: string, e: ThreeEvent<MouseEvent>) => void;
  /** 指で動かしている選手。盤面の位置をそのまま使う */
  dragId?: string | null;
  /** 動かしている間の位置（計画を作り直さずに追わせるとき） */
  getDragPosition?: (id: string, out: Vec2) => boolean;
  /** 一緒に動く人（壁）の、動かした量 */
  getDragShift?: (id: string, out: Vec2) => boolean;
  reducedMotion?: boolean;
  ballHandRef?: MutableRefObject<BallHandPosition>;
  /** 描いた所を、毎コマここへ書く（番号の丸 FarTags が読む） */
  places?: Places;
  /** 全員の通しの姿勢が出来ているか（再生は、出来るまで少し待つ） */
  readyRef?: MutableRefObject<boolean>;
}

/** 仕様 §11：開いた直後と操作の直後、この秒数だけ立っている人が息をする */
const IDLE_WINDOW_S = 6;
/**
 * 通しの姿勢を裏で作るとき、続けて使ってよい時間（ミリ秒）。1 人ぶんを細かく分けて進め、超えたところで画面に譲る。
 * [絵が動いている間, 止まっている間]。最後に描いてから BAKE_STILL_MS たったら、止まっているとみなす
 */
const BAKE_SLICE_MS = [8, 24];
const BAKE_STILL_MS = 60;
/** 姿勢を作っている組。この部品がいくつあっても、一度に作るのは 1 組だけ（画面を止める時間が、組の数だけ延びないように） */
let baking: Performance | null = null;
/** 作り終わった人が、下書きの姿勢から移るまで（秒） */
const FADE_S = 0.2;
/** [近づいたときに細かくする距離, 離れたときに粗くする距離] */
const LOD_NEAR: [number, number] = [8.5, 9.8];
const LOD_FAR: [number, number] = [27, 30];
const HIT_GEOMETRY = new THREE.CylinderGeometry(0.42, 0.42, 1.9, 8);
/** これより近いカメラは、その人の中にいるとみなす（m） */
const INSIDE_M = 0.7;

const HIT_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });
const BLOB_RADIUS_M = 0.42;
/** 日の光で伸びる影の、地面での向きと、高さ 1m あたりの長さ */
const SHADE = (() => {
  const [x, y, z] = MATCH_LOOK.sun.dir;
  const flat = Math.hypot(x, z);
  return { x: -x / flat, z: -z / flat, perM: flat / y, yaw: Math.atan2(z, -x), halfWidth: 0.27 };
})();
/** 靴の下の暗がり：幅と、靴の前後からはみ出す長さ（m）・地面に着いているときの濃さ・薄くなっていく高さ（m） */
const SOLE_WIDTH_M = 0.25;
const SOLE_SPILL_M = 0.09;
const SOLE_DARK = 0.82;
const SOLE_FADE_M = 0.022;
const HAND_L = jointIndex("hand_l");
const HAND_R = jointIndex("hand_r");
const FINGERS_L = jointIndex("fingers_01_l");
const FINGERS_R = jointIndex("fingers_01_r");
/** 手の中のボールは、手首から指の付け根へ向かってこの割合の所（左右の中点） */
const PALM = 0.75;
/** 持ち始める前と、放したあとに、ボールの道すじとつなぐ時間（秒） */
const HAND_IN_S = 0.15;
const HAND_OUT_S = 0.12;
const noRaycast = () => {};

interface Body {
  id: string;
  group: THREE.Group;
  mesh: THREE.SkinnedMesh;
  bones: THREE.Bone[];
  skeleton: THREE.Skeleton;
  material: PlayerMaterial;
  parts: PlayerParts;
  number: string;
  lod: PlayerLod;
  /** 細かさごとの形（毎コマ組み合わせを作らないように持っておく） */
  geometries: (THREE.BufferGeometry | undefined)[];
  /** 見せている姿勢の、下書きの割合（作り終わったら、少しの間で 0 にする） */
  rough: number;
}

function nextLod(current: PlayerLod, d: number): PlayerLod {
  if (current === 0) return d > LOD_FAR[1] ? 2 : d > LOD_NEAR[1] ? 1 : 0;
  if (current === 1) return d < LOD_NEAR[0] ? 0 : d > LOD_FAR[1] ? 2 : 1;
  return d < LOD_NEAR[0] ? 0 : d < LOD_FAR[0] ? 1 : 2;
}

function createBlobTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(6,10,14,0.72)");
    g.addColorStop(0.55, "rgba(6,10,14,0.42)");
    g.addColorStop(1, "rgba(6,10,14,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** 靴の下の暗がり。足 1 つに 1 枚。かかと側とつま先側を、地面からの高さで別々に薄くする（aDark） */
function createSoles(count: number) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  geometry.rotateX(-Math.PI / 2);
  const dark = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);
  dark.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("aDark", dark);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: `attribute vec2 aDark; varying vec2 vUv; varying float vDark;
      void main() { vUv = uv; vDark = mix(aDark.y, aDark.x, uv.y); gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 vUv; varying float vDark;
      void main() { vec2 p = abs(vUv - 0.5) * 2.0; float r = sqrt(sqrt(p.x * p.x * p.x * p.x + p.y * p.y * p.y * p.y)); float a = 1.0 - smoothstep(0.22, 1.0, r); gl_FragColor = vec4(0.0, 0.012, 0.0, a * vDark); }`,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = "soles";
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.raycast = noRaycast;
  mesh.renderOrder = 1;
  return { mesh, geometry, material, dark };
}

export default function PlayerCrowd({
  assets,
  clips,
  plan,
  frame,
  players,
  getTime,
  quality,
  onDown,
  onFocus,
  dragId,
  getDragPosition,
  getDragShift,
  reducedMotion = false,
  ballHandRef,
  places,
  readyRef,
}: PlayerCrowdProps) {
  const { gl, invalidate } = useThree();
  const shadows = quality !== "mobile";

  // 見た目が変わったときだけ作り直す（players の配列は毎回新しくてよい）
  const signature = players.map((p) => `${p.id}:${p.number}:${JSON.stringify(p.parts)}:${JSON.stringify(p.colors)}`).join("|");
  const bodies = useMemo<Body[]>(
    () =>
      players.map((p) => {
        const material = createPlayerMaterial(assets, p.colors, p.number ? getNumberInk(p.number) : null);
        const geometry = composePlayerGeometry(assets, p.parts, 1);
        const mesh = new THREE.SkinnedMesh(geometry, material);
        const { root, bones, skeleton } = createPlayerSkeleton();
        mesh.add(root);
        mesh.bind(skeleton, new THREE.Matrix4());
        // 画面の外かどうかは、余裕のある球で見る（毎回の計算はしない）
        mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 2.2);
        mesh.boundingBox = new THREE.Box3(new THREE.Vector3(-1.4, -0.2, -1.4), new THREE.Vector3(1.4, 2.6, 1.4));
        mesh.raycast = noRaycast;
        mesh.castShadow = mesh.receiveShadow = shadows; // 最初の 1 コマの前に決めておく（RenderGate が影の式を先に頼む）
        const hit = new THREE.Mesh(HIT_GEOMETRY, HIT_MATERIAL);
        hit.position.y = 0.95;
        const group = new THREE.Group();
        group.name = `player-${p.id}`;
        group.add(mesh, hit);
        return { id: p.id, group, mesh, bones, skeleton, material, parts: p.parts, number: p.number, lod: 1 as PlayerLod, geometries: [], rough: 0 };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assets, signature]
  );

  useEffect(() => {
    for (const b of bodies) b.mesh.castShadow = b.mesh.receiveShadow = shadows;
    invalidate();
  }, [bodies, shadows, invalidate]);

  // 片付け：材質・骨の絵・背番号の絵・まとめた形（どれも、また使うときは three が作り直す）
  const usedGeometries = useRef(new Set<THREE.BufferGeometry>());
  useEffect(
    () => () => {
      for (const b of bodies) {
        b.material.dispose();
        b.skeleton.dispose();
        if (b.number) getNumberInk(b.number).dispose();
      }
    },
    [bodies]
  );
  useEffect(() => {
    const used = usedGeometries.current;
    return () => {
      for (const g of used) g.dispose();
      used.clear();
    };
  }, [assets]);

  /* ---------- 足元の丸い影と、伸びる影（軽） ---------- */
  const blobs = useMemo(() => {
    if (shadows || bodies.length === 0) return null;
    const texture = createBlobTexture();
    const geometry = new THREE.PlaneGeometry(2, 2);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false });
    const mesh = new THREE.InstancedMesh(geometry, material, bodies.length * 2);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.raycast = noRaycast;
    mesh.renderOrder = 1;
    return { mesh, texture, geometry, material };
  }, [shadows, bodies]);
  useEffect(
    () => () => {
      blobs?.mesh.dispose();
      blobs?.geometry.dispose();
      blobs?.material.dispose();
      blobs?.texture.dispose();
    },
    [blobs]
  );

  /* ---------- 靴の下の暗がり ---------- */
  const soles = useMemo(() => (bodies.length > 0 ? createSoles(bodies.length * 2) : null), [bodies]);
  useEffect(
    () => () => {
      soles?.mesh.dispose();
      soles?.geometry.dispose();
      soles?.material.dispose();
    },
    [soles]
  );

  /* ---------- 息づかい（idleClock） ---------- */
  const idle = useRef({ clock: 0, left: 0, amount: 0, lastT: Number.NaN });
  const breathing = shadows && !reducedMotion;
  const wake = useCallback(() => {
    idle.current.left = IDLE_WINDOW_S;
    invalidate();
  }, [invalidate]);
  useEffect(() => {
    if (!breathing) return;
    wake();
    const el = gl.domElement;
    const events = ["pointerdown", "pointerup", "wheel", "touchstart"] as const;
    for (const e of events) el.addEventListener(e, wake, { passive: true });
    return () => {
      for (const e of events) el.removeEventListener(e, wake);
    };
  }, [breathing, wake, gl, plan]);

  useEffect(() => {
    invalidate();
  }, [plan, dragId, invalidate]);

  /** 全員の、通しの姿勢。割り当てが変わったら作り直す（動きの変わらない人のぶんは引き継ぐ） */
  const before = useRef<Performance | null>(null);
  const acting = useMemo(() => createPerformance(plan, clips, before.current), [plan, clips]);
  /** 最後に描いた時刻（ミリ秒） */
  const drawnAt = useRef(0);
  useEffect(() => {
    before.current = acting;
    let timer = 0;
    const step = () => {
      const from = performance.now();
      const slice = BAKE_SLICE_MS[from - drawnAt.current < BAKE_STILL_MS ? 0 : 1];
      let left = 1;
      if (!baking || baking === acting) {
        baking = acting;
        while (left > 0 && performance.now() - from < slice) left = acting.work();
      }
      if (readyRef) readyRef.current = left === 0;
      // 描き直すのは、全員ぶんが出来たときだけ（1 人出来るたびに描くと、その間は作れない）
      if (left > 0) timer = window.setTimeout(step, 0);
      else {
        baking = null;
        invalidate();
      }
    };
    step();
    return () => {
      window.clearTimeout(timer);
      if (baking === acting) baking = null;
      if (readyRef) readyRef.current = true;
    };
  }, [acting, invalidate, readyRef]);

  const work = useMemo(
    () => ({
      sample: createSample(),
      pose: createPose(),
      drag: { x: 0, z: 0 },
      matrix: new THREE.Matrix4(),
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
      palm: new THREE.Vector3(),
      G: new Float64Array(JOINT_COUNT * 4),
      P: new Float64Array(JOINT_COUNT * 3),
      ends: new Float64Array(6),
    }),
    []
  );

  // カメラの更新（-1）のあと、ボール（-0.25）より前に動かす
  useFrame((state, delta) => {
    const t = getTime();
    const i = idle.current;
    const dt = Math.min(delta, 0.05);
    const moved = i.lastT !== t;
    if (moved) {
      // 再生を止めた・再生バーで飛んだあとも、少しの間は息をする
      if (breathing && !Number.isNaN(i.lastT)) i.left = IDLE_WINDOW_S;
      i.lastT = t;
    }
    drawnAt.current = performance.now();
    // 息は、全員の姿勢が出来てから（出来るまでは描き直さず、作る方を急ぐ）
    const made = acting.done.size >= plan.tracks.size;
    if (made) i.left = Math.max(0, i.left - dt);
    // 再生している間は、動きの中の息だけにする
    const goal = breathing && !moved && made && i.left > 0 ? 1 : 0;
    i.amount += THREE.MathUtils.clamp(goal - i.amount, -dt, dt);
    if (i.amount > 0) i.clock += dt;

    let holder: string | null = null;
    let handWeight = 0;
    if (ballHandRef) {
      ballHandRef.current.active = false;
      holder = ballHolder(plan, t);
      if (holder) handWeight = 1;
      else {
        for (const h of plan.holds) {
          const w =
            t < h.from ? 1 - (h.from - t) / HAND_IN_S : t >= h.to ? 1 - (t - h.to) / (h.out ?? HAND_OUT_S) : 0;
          if (w > handWeight) {
            handWeight = w;
            holder = h.actorId;
          }
        }
      }
    }

    let fading = false;
    for (let n = 0; n < bodies.length; n++) {
      const body = bodies[n];
      const s = sample(plan, body.id, t, work.sample);
      body.group.visible = !!s;
      if (!s) {
        places?.delete(body.id);
        soles?.dark.setXY(n * 2, 0, 0).setXY(n * 2 + 1, 0, 0);
        if (blobs) {
          work.matrix.makeScale(0, 0, 0);
          blobs.mesh.setMatrixAt(n * 2, work.matrix);
          blobs.mesh.setMatrixAt(n * 2 + 1, work.matrix);
        }
        continue;
      }
      if (frame) {
        toScene(frame, s, s);
        s.yaw += frame.yaw;
      }
      let x = s.x;
      let z = s.z;
      const grabbed = dragId === body.id;
      if (grabbed) {
        if (getDragPosition?.(body.id, work.drag) || dataPosition(plan, body.id, t, work.drag)) {
          x = work.drag.x;
          z = work.drag.z;
        }
      } else if (dragId && getDragShift?.(body.id, work.drag)) {
        x += work.drag.x;
        z += work.drag.z;
      }

      /* 姿勢。つかんでいる間は、動作の途中の姿にせず立たせる */
      const pose = work.pose;
      const ready = grabbed ? clips.get("idle_ready") : undefined;
      if (ready) samplePose([{ clip: ready, time: 0, weight: 1 }], pose);
      else {
        // 止まっている間は、全員ぶんが出来てから、まとめてなじませる
        if (!acting.done.has(body.id)) body.rough = 1;
        else if (body.rough && (made || moved)) {
          body.rough = Math.max(0, body.rough - dt / FADE_S);
          fading = true;
        }
        acting.glance(body.id, t, pose, body.rough);
      }
      const still = ready ? 1 : s.still;
      if (i.amount * still > 0.01) breathe(pose, i.clock, (n * 0.618) % 1, i.amount * still);
      applyPose(body.bones, pose);
      body.group.position.set(x, -STUD_M, z);
      if (places) {
        const at = places.get(body.id) ?? { x: 0, z: 0 };
        at.x = x;
        at.z = z;
        places.set(body.id, at);
      }
      body.group.rotation.y = s.yaw;

      /* 細かさ */
      const distance = state.camera.position.distanceTo(work.a.set(x, 1, z));
      body.lod = nextLod(body.lod, distance);
      let geometry = body.geometries[body.lod];
      if (!geometry) {
        geometry = body.geometries[body.lod] = composePlayerGeometry(assets, body.parts, body.lod);
        usedGeometries.current.add(geometry);
      }
      if (body.mesh.geometry !== geometry) body.mesh.geometry = geometry;
      // その人の目の所にカメラがある間（GK目線）は、体の内側が大写しになるので描かない
      const eye = state.camera.position;
      body.mesh.visible = eye.y > 2.2 || Math.hypot(eye.x - x, eye.z - z) > INSIDE_M;

      if (soles) {
        const { G, P, ends } = work;
        const cos = Math.cos(s.yaw);
        const sin = Math.sin(s.yaw);
        solveFK(pose.rot, 0, pose.pel[0], pose.pel[1], pose.pel[2], LOWER_JOINTS, G, P);
        for (const side of [0, 1] as const) {
          soleEnds(G, P, side, ends);
          const dx = ends[3] - ends[0];
          const dz = ends[5] - ends[2];
          const mx = (ends[0] + ends[3]) / 2;
          const mz = (ends[2] + ends[5]) / 2;
          work.matrix
            .makeRotationY(s.yaw + Math.atan2(dx, dz))
            .scale(work.a.set(SOLE_WIDTH_M, 1, Math.hypot(dx, dz) + SOLE_SPILL_M * 2))
            .setPosition(x + mx * cos + mz * sin, 0.004, z - mx * sin + mz * cos);
          soles.mesh.setMatrixAt(n * 2 + side, work.matrix);
          const dark = (y: number) => (body.mesh.visible ? SOLE_DARK / (1 + (Math.max(0, y) / SOLE_FADE_M) ** 2) : 0);
          soles.dark.setXY(n * 2 + side, dark(ends[1]), dark(ends[4]));
        }
      }
      if (blobs) {
        const hips = pose.pel[1];
        const lift = Math.max(0, hips - 1);
        const r = BLOB_RADIUS_M * Math.max(0.55, 1 - lift * 0.8);
        work.matrix.makeScale(r, 1, r).setPosition(x, 0.012, z);
        blobs.mesh.setMatrixAt(n * 2, work.matrix);
        // 腰の高さから背の高さを見積もる（寝ているときは短い）。跳んでいる間は、足元から離れる
        const half = Math.max(0.35, (hips - lift) * 0.9 * SHADE.perM);
        const far = half + lift * SHADE.perM;
        work.matrix
          .makeRotationY(SHADE.yaw)
          .scale(work.a.set(half, 1, SHADE.halfWidth))
          .setPosition(x + SHADE.x * far, 0.011, z + SHADE.z * far);
        blobs.mesh.setMatrixAt(n * 2 + 1, work.matrix);
      }

      if (ballHandRef && holder === body.id) {
        body.group.updateMatrixWorld(true);
        body.bones[HAND_L].getWorldPosition(work.a);
        body.bones[HAND_R].getWorldPosition(work.b);
        // 左右の手のひら（手首 → 指の付け根の 75%）の中点
        body.bones[FINGERS_L].getWorldPosition(work.palm);
        work.a.lerp(work.palm, PALM);
        body.bones[FINGERS_R].getWorldPosition(work.palm);
        work.b.lerp(work.palm, PALM);
        const hand = ballHandRef.current;
        hand.active = true;
        hand.weight = handWeight * handWeight * (3 - 2 * handWeight);
        hand.x = (work.a.x + work.b.x) / 2;
        hand.y = (work.a.y + work.b.y) / 2;
        hand.z = (work.a.z + work.b.z) / 2;
      }
    }
    if (blobs) blobs.mesh.instanceMatrix.needsUpdate = true;
    if (soles) soles.mesh.instanceMatrix.needsUpdate = soles.dark.needsUpdate = true;

    // 時刻が進んでいる間・息をしている間・下書きから移っている間だけ描き続ける
    if (moved || i.amount > 0 || (made && i.left > 0) || fading) state.invalidate();
  }, -0.5);

  return (
    <group>
      {bodies.map((body) => (
        <primitive
          key={body.mesh.uuid}
          object={body.group}
          onPointerDown={onDown ? (e: ThreeEvent<PointerEvent>) => onDown(body.id, e) : undefined}
          onDoubleClick={onFocus ? (e: ThreeEvent<MouseEvent>) => onFocus(body.id, e) : undefined}
        />
      ))}
      {blobs && <primitive object={blobs.mesh} />}
      {soles && <primitive object={soles.mesh} />}
    </group>
  );
}
