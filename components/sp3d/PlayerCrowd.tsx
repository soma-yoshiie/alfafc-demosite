"use client";

/**
 * 選手全員をまとめて描く部品（正本は specs/sp3d-models.md §6・§10・§11）。盤面の形を知らない。
 *
 * ・1 人 = SkinnedMesh 1 つ。全員を 1 つの useFrame で動かす
 * ・姿勢は motionPlan の sample()（時刻だけで決まる）→ pose.ts で混ぜる → 骨に書く
 * ・細かさ L0・L1・L2 はカメラからの距離で形を差し替える（境目に幅を持たせる）
 * ・クリックの当たりは見えない円柱（骨で動く形は raycast しない）
 * ・影は高と中だけ。軽は、足元の丸い影と、日の向きに伸びるだ円の影を、全員ぶん 1 回の描画にまとめる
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
import { addRotation, createPose, samplePose, type ClipData, type PoseLayer } from "@/lib/sp3d/pose";
import { ballHolder, createSample, dataPosition, sample, type MotionPlan, type Vec2 } from "@/lib/sp3d/motionPlan";
import { jointIndex, J } from "@/lib/sp3d/rig";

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

export interface PlayerCrowdProps {
  assets: PlayerAssets;
  clips: ReadonlyMap<string, ClipData>;
  plan: MotionPlan;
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
  reducedMotion?: boolean;
  ballHandRef?: MutableRefObject<BallHandPosition>;
}

/** 仕様 §11：開いた直後と操作の直後、この秒数だけ立っている人が息をする */
const IDLE_WINDOW_S = 6;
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
const HAND_L = jointIndex("hand_l");
const HAND_R = jointIndex("hand_r");
const FINGERS_L = jointIndex("fingers_01_l");
const FINGERS_R = jointIndex("fingers_01_r");
/** 手の中のボールは、手首から指の付け根へ向かってこの割合の所（左右の中点） */
const PALM = 0.75;
/** 持ち始める前と、放したあとに、ボールの道すじとつなぐ時間（秒） */
const HAND_IN_S = 0.15;
const HAND_OUT_S = 0.12;
const SPINE_2 = J.spine2;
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

export default function PlayerCrowd({
  assets,
  clips,
  plan,
  players,
  getTime,
  quality,
  onDown,
  onFocus,
  dragId,
  getDragPosition,
  reducedMotion = false,
  ballHandRef,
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
        return { id: p.id, group, mesh, bones, skeleton, material, parts: p.parts, number: p.number, lod: 1 as PlayerLod, geometries: [] };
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

  const work = useMemo(
    () => ({
      sample: createSample(),
      pose: createPose(),
      pool: Array.from({ length: 24 }, () => ({ clip: null as unknown as ClipData, time: 0, weight: 0, upper: false })),
      layers: [] as PoseLayer[],
      drag: { x: 0, z: 0 },
      matrix: new THREE.Matrix4(),
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
      palm: new THREE.Vector3(),
      used: 0,
    }),
    []
  );

  const push = (clip: ClipData, time: number, weight: number, upper: boolean) => {
    const l = work.pool[work.used++];
    l.clip = clip;
    l.time = time;
    l.weight = weight;
    l.upper = upper;
    work.layers.push(l);
  };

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
    i.left = Math.max(0, i.left - dt);
    const goal = breathing && i.left > 0 ? 1 : 0;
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

    for (let n = 0; n < bodies.length; n++) {
      const body = bodies[n];
      const s = sample(plan, body.id, t, work.sample);
      body.group.visible = !!s;
      if (!s) {
        if (blobs) {
          work.matrix.makeScale(0, 0, 0);
          blobs.mesh.setMatrixAt(n * 2, work.matrix);
          blobs.mesh.setMatrixAt(n * 2 + 1, work.matrix);
        }
        continue;
      }
      let x = s.x;
      let z = s.z;
      const grabbed = dragId === body.id;
      if (grabbed) {
        if (getDragPosition?.(body.id, work.drag) || dataPosition(plan, body.id, t, work.drag)) {
          x = work.drag.x;
          z = work.drag.z;
        }
      }

      /* 姿勢。立っている動きには、息づかいのぶんを別の時刻で重ねる（0 に戻れば元の姿勢そのまま） */
      work.used = 0;
      work.layers.length = 0;
      // つかんでいる間は、動作の途中の姿にせず立たせる
      const ready = grabbed ? clips.get("idle_ready") : undefined;
      if (ready) push(ready, 0, 1, false);
      for (let k = 0; !ready && k < s.count; k++) {
        const l = s.layers[k];
        const clip = clips.get(l.clip);
        if (!clip) continue;
        if (l.idle && i.amount > 0) {
          push(clip, l.time, l.weight * (1 - i.amount), l.upper);
          push(clip, l.time + i.clock, l.weight * i.amount, l.upper);
        } else push(clip, l.time, l.weight, l.upper);
      }
      const pose = work.pose;
      samplePose(work.layers, pose);
      addRotation(pose, SPINE_2, s.sway.lean, s.sway.twist, 0);
      // 顔をボールへ（首と胸で分ける）
      const yaw = s.look.yaw * s.look.weight;
      const pitch = -s.look.pitch * s.look.weight;
      addRotation(pose, J.spine3, 0, yaw * 0.2, 0);
      addRotation(pose, J.neck, pitch * 0.4, yaw * 0.35, 0);
      addRotation(pose, J.head, pitch * 0.6, yaw * 0.45 + s.sway.head * (1 - s.look.weight * 0.6), 0);
      applyPose(body.bones, pose);
      body.group.position.set(x, 0, z);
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

    // 時刻が進んでいる間と、息をしている間だけ描き続ける
    if (moved || i.amount > 0 || goal > 0) state.invalidate();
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
    </group>
  );
}
