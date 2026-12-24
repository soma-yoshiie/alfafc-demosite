"use client";

/**
 * ボール 1 つ：位置・回転・軌跡の線・接地の陰（specs/sp3d-models.md §8・§10）。盤面の形は知らない。
 *
 * どれも時刻だけで決まる（再生バーでどこへ飛んでも、同じ時刻は同じ絵）。
 * 位置は計画（ballPosition）から。手で持つ間は PlayerCrowd が出す両手の位置。
 * 回転は、計画が変わったときに 1/60 秒の刻みで積み上げた表から引く。
 */
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { ballHolder, ballPosition, type MotionPlan, type Vec3 } from "@/lib/sp3d/motionPlan";
import { BALL_RADIUS_M, createBall } from "./ball";
import type { Sp3dQuality } from "./matchLight";
import type { BallHandPosition } from "./PlayerCrowd";

const TRAIL_SECONDS = 1.5;
const TRAIL_POINTS = 48;
/** 再生が終わったあと、線が消えるまで（秒） */
const TRAIL_FADE_S = 0.6;
/** 1 刻みでこれより飛んだら、置き直し（線も回転もつながない） */
const JUMP_M = 2.5;
const SPIN_FPS = 60;

export interface BallViewProps {
  plan: MotionPlan;
  getTime: () => number;
  /** 指で何かを動かしている間の位置。使わなければ false を返す */
  getDragBall: (out: Vec3) => boolean;
  handRef: MutableRefObject<BallHandPosition>;
  /** いま描いている位置を書き出す（注視・追従の先） */
  positionRef: MutableRefObject<Vec3>;
  quality: Sp3dQuality;
  onDown?: (e: ThreeEvent<PointerEvent>) => void;
  onFocus?: (e: ThreeEvent<MouseEvent>) => void;
}

/** 時刻ごとの向き（4 つ組の列）。地面は転がり、浮き球は逆回転、曲がる球は横にも回る */
function spinTable(plan: MotionPlan): Float32Array {
  const n = Math.ceil((plan.end + plan.leadIn) * SPIN_FPS) + 2;
  const out = new Float32Array(n * 4);
  const q = new THREE.Quaternion();
  const step = new THREE.Quaternion();
  const axis = new THREE.Vector3();
  const p = { x: 0, y: 0, z: 0 };
  let px = 0;
  let pz = 0;
  let vx = 0;
  let vz = 0;
  for (let i = 0; i < n; i++) {
    ballPosition(plan.ball, i / SPIN_FPS - plan.leadIn, p);
    if (i > 0) {
      const dx = p.x - px;
      const dz = p.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > 1e-4 && d < JUMP_M) {
        const air = p.y > 0.3;
        // 進む向きに直交する水平の軸。正の向きが「転がる」向き
        axis.set(dz / d, 0, -dx / d);
        const roll = air ? -Math.min(14 / SPIN_FPS, d / BALL_RADIUS_M) * 0.6 : d / BALL_RADIUS_M;
        q.premultiply(step.setFromAxisAngle(axis, roll));
        // 進む向きが曲がっていれば、曲がる側へ横の回転を足す
        const turn = vz * dx - vx * dz;
        const bend = turn / (Math.hypot(vx, vz) * d || 1);
        if (air || d * SPIN_FPS > 8) q.premultiply(step.setFromAxisAngle(axis.set(0, 1, 0), THREE.MathUtils.clamp(bend * 8, -0.4, 0.4)));
        vx = dx;
        vz = dz;
      } else {
        vx = vz = 0;
      }
    }
    px = p.x;
    pz = p.z;
    q.normalize().toArray(out, i * 4);
  }
  return out;
}

function createTrail() {
  const geometry = new LineGeometry();
  geometry.setPositions(new Float32Array(TRAIL_POINTS * 3));
  const material = new LineMaterial({
    color: 0xffe27a,
    linewidth: 0.03,
    worldUnits: true,
    transparent: true,
    opacity: 0.4,
    depthWrite: false,
  });
  const line = new Line2(geometry, material);
  line.frustumCulled = false;
  line.raycast = () => {};
  line.visible = false;
  return { line, geometry, material };
}

export default function BallView({
  plan,
  getTime,
  getDragBall,
  handRef,
  positionRef,
  quality,
  onDown,
  onFocus,
}: BallViewProps) {
  const invalidate = useThree((s) => s.invalidate);
  const size = useThree((s) => s.size);
  const ball = useMemo(() => createBall({ quality }), [quality]);
  const trail = useMemo(createTrail, []);
  const spin = useMemo(() => spinTable(plan), [plan]);
  const hitRef = useRef<THREE.Mesh>(null);
  const work = useRef({ p: { x: 0, y: 0, z: 0 }, a: new THREE.Quaternion(), b: new THREE.Quaternion() });

  useEffect(() => {
    invalidate();
    return () => ball.dispose();
  }, [ball, invalidate]);
  useEffect(
    () => () => {
      trail.geometry.dispose();
      trail.material.dispose();
    },
    [trail]
  );
  useEffect(() => {
    trail.material.resolution.set(size.width, size.height);
    invalidate();
  }, [trail, size, invalidate]);
  useEffect(() => {
    invalidate();
  }, [plan, invalidate]);

  // PlayerCrowd（-0.5）が両手の位置を書いたあとに読む
  useFrame(() => {
    const t = getTime();
    const { p, a, b } = work.current;
    const dragging = getDragBall(p);
    if (!dragging) {
      ballPosition(plan.ball, t, p);
      const hand = handRef.current;
      if (hand.active) {
        const k = hand.weight;
        p.x += (hand.x - p.x) * k;
        p.y += (hand.y - p.y) * k;
        p.z += (hand.z - p.z) * k;
      }
    }
    const at = positionRef.current;
    at.x = p.x;
    at.y = p.y;
    at.z = p.z;
    ball.mesh.position.set(p.x, p.y, p.z);
    ball.placeContact(p.x, p.y, p.z);
    hitRef.current?.position.set(p.x, p.y, p.z);

    const n = spin.length / 4;
    const f = THREE.MathUtils.clamp((t + plan.leadIn) * SPIN_FPS, 0, n - 1);
    const i = Math.floor(f);
    a.fromArray(spin, i * 4);
    b.fromArray(spin, Math.min(n - 1, i + 1) * 4);
    ball.mesh.quaternion.slerpQuaternions(a, b, f - i);

    /* 軌跡：直近の 1.5 秒ぶんを、時刻から引き直す */
    const data = (trail.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute).data;
    const arr = data.array as Float32Array;
    let count = 0;
    let lx = p.x;
    let ly = p.y;
    let lz = p.z;
    let joined = true;
    for (let k = 1; !dragging && k < TRAIL_POINTS; k++) {
      const u = t - (k * TRAIL_SECONDS) / (TRAIL_POINTS - 1);
      if (u < 0) break;
      // 手の中にある間は、道すじの上にいない（線を引かず、その前からつなぎ直す）
      if (ballHolder(plan, u) !== null) {
        joined = false;
        continue;
      }
      ballPosition(plan.ball, u, p);
      if (!joined) {
        joined = true;
        lx = p.x;
        ly = p.y;
        lz = p.z;
        continue;
      }
      const d = Math.hypot(p.x - lx, p.y - ly, p.z - lz);
      if (d > JUMP_M) break;
      if (d < 0.01) continue;
      const o = count * 6;
      arr[o] = lx;
      arr[o + 1] = ly;
      arr[o + 2] = lz;
      arr[o + 3] = p.x;
      arr[o + 4] = p.y;
      arr[o + 5] = p.z;
      lx = p.x;
      ly = p.y;
      lz = p.z;
      count++;
    }
    data.needsUpdate = true;
    trail.geometry.instanceCount = count;
    // 終わりの続きでは消していく（止まった絵の選手に線が重ならないように）
    const fade = THREE.MathUtils.clamp(1 - (t - plan.total) / TRAIL_FADE_S, 0, 1);
    trail.material.opacity = 0.4 * fade;
    trail.line.visible = count > 0 && fade > 0;
  }, -0.25);

  return (
    <>
      <primitive object={ball.mesh} />
      <primitive object={ball.contact} />
      <primitive object={trail.line} />
      {/* 当たり判定だけ大きい見えない球（盤の端のボールでもつかみやすくする） */}
      <mesh ref={hitRef} visible={false} onPointerDown={onDown} onDoubleClick={onFocus}>
        <sphereGeometry args={[0.34, 8, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </>
  );
}
