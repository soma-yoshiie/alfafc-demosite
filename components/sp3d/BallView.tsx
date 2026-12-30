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
import { toScene, type Frame } from "@/lib/sp3d/frame";
import { ballHolder, ballPosition, type MotionPlan, type Vec3 } from "@/lib/sp3d/motionPlan";
import { BALL_RADIUS_M, createBall } from "./ball";
import type { Sp3dQuality } from "./matchLight";
import type { BallHandPosition } from "./PlayerCrowd";

const TRAIL_SECONDS = 1.5;
/** 線の点を置く間隔（秒）。時刻の決まった所に置く（いまの時刻から数えると、曲がり角が再生のあいだゆれる） */
const TRAIL_STEP_S = 1 / 32;
const TRAIL_POINTS = Math.ceil(TRAIL_SECONDS / TRAIL_STEP_S) + 2;
/** 線の幅の半分（m）と、遠くで細くなりすぎないための下限（画面の px） */
const TRAIL_HALF_M = 0.015;
const TRAIL_HALF_PX = 0.55;
const TRAIL_ALPHA = 0.4;
/** 再生が終わったあと、線が消えるまで（秒） */
const TRAIL_FADE_S = 0.6;
/** 1 刻みでこれより飛んだら、置き直し（線も回転もつながない） */
const JUMP_M = 2.5;
const SPIN_FPS = 60;
/** 地面を転がった跡は、芝の上に引く（ボールの中心の高さだと、線が足首を突き抜ける）。浮いた所は、中心を通る */
const trailY = (y: number) => y - 0.088 * (1 - THREE.MathUtils.smoothstep(y, BALL_RADIUS_M + 0.02, 0.6));

export interface BallViewProps {
  plan: MotionPlan;
  /** 計画を場面のどこに置くか。省くと、計画の座標のまま */
  frame?: Frame;
  getTime: () => number;
  /** 指で何かを動かしている間の位置。使わなければ false を返す */
  getDragBall?: (out: Vec3) => boolean;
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

/**
 * 通った線：カメラに向けた 1 枚の帯。
 * 線分をつないで描くと、半透明のつなぎ目が二重に重なって、数珠のような点が並ぶ
 */
function createTrail() {
  const geometry = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 6), 3).setUsage(THREE.DynamicDrawUsage);
  const color = new THREE.BufferAttribute(new Float32Array(TRAIL_POINTS * 8).fill(1), 4).setUsage(THREE.DynamicDrawUsage);
  const index = new THREE.BufferAttribute(new Uint16Array(TRAIL_POINTS * 6), 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", position);
  geometry.setAttribute("color", color);
  geometry.setIndex(index);
  geometry.setDrawRange(0, 0);
  const material = new THREE.MeshBasicMaterial({
    color: 0xffe27a,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.visible = false;
  /** 点の場所・濃さ・1 つ前（ボールに近い側）とつながっているか */
  const at = new Float32Array(TRAIL_POINTS * 3);
  const alpha = new Float32Array(TRAIL_POINTS);
  const linked = new Uint8Array(TRAIL_POINTS);
  const eye = new THREE.Vector3();
  const d1 = new THREE.Vector3();
  const d2 = new THREE.Vector3();
  const side = new THREE.Vector3();
  const last = new THREE.Vector3();
  const seg = (out: THREE.Vector3, i: number, j: number) =>
    out.set(at[j * 3] - at[i * 3], at[j * 3 + 1] - at[i * 3 + 1], at[j * 3 + 2] - at[i * 3 + 2]).normalize();

  /** 点の列を、カメラに向けた帯にする。perPx = 1m 先で 1px にあたる長さ（m） */
  const lay = (count: number, camera: THREE.Vector3, perPx: number) => {
    const pos = position.array as Float32Array;
    const col = color.array as Float32Array;
    const idx = index.array as Uint16Array;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const x = at[i * 3];
      const y = at[i * 3 + 1];
      const z = at[i * 3 + 2];
      const before = linked[i] === 1;
      const after = i + 1 < count && linked[i + 1] === 1;
      if (before) seg(d1, i - 1, i);
      if (after) seg(d2, i, i + 1);
      if (!before) {
        d1.copy(d2);
        last.set(0, 0, 0);
      }
      if (!after) d2.copy(d1);
      // 曲がり角は、両側の線分のまん中の向きに張る（角でも幅が細らないように、そのぶん広げる）
      d2.add(d1);
      const turn = d2.length() / 2;
      eye.set(camera.x - x, camera.y - y, camera.z - z);
      const dist = eye.length();
      side.crossVectors(turn > 0.05 ? d2 : d1, eye);
      // カメラへまっすぐ向かう所・折り返す所では、前の点の向きを使う（帯がねじれない）
      if (side.length() < 1e-3 * dist && last.lengthSq() > 0) side.copy(last);
      side.normalize();
      if (side.dot(last) < 0) side.negate();
      last.copy(side);
      const half = Math.max(TRAIL_HALF_M, TRAIL_HALF_PX * perPx * dist) / Math.max(0.6, Math.min(1, turn));
      // 遠くで幅を広げた帯の下の縁が、芝に埋まらない高さ
      const up = Math.max(y, half * Math.abs(side.y) + 0.005);
      for (let s = 0; s < 2; s++) {
        const o = (i * 2 + s) * 3;
        const k = s ? half : -half;
        pos[o] = x + side.x * k;
        pos[o + 1] = up + side.y * k;
        pos[o + 2] = z + side.z * k;
        col[(i * 2 + s) * 4 + 3] = alpha[i];
      }
      if (before) {
        const v = i * 2;
        idx[n] = v - 2;
        idx[n + 1] = v - 1;
        idx[n + 2] = v;
        idx[n + 3] = v - 1;
        idx[n + 4] = v + 1;
        idx[n + 5] = v;
        n += 6;
      }
    }
    position.needsUpdate = color.needsUpdate = index.needsUpdate = true;
    geometry.setDrawRange(0, n);
    mesh.visible = n > 0;
  };
  return { mesh, geometry, material, at, alpha, linked, lay };
}

export default function BallView({
  plan,
  frame,
  getTime,
  getDragBall,
  handRef,
  positionRef,
  quality,
  onDown,
  onFocus,
}: BallViewProps) {
  const invalidate = useThree((s) => s.invalidate);
  const ball = useMemo(() => createBall({ quality }), [quality]);
  const trail = useMemo(createTrail, []);
  const spin = useMemo(() => spinTable(plan), [plan]);
  const turn = useMemo(() => frame && new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), frame.yaw), [frame]);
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
    invalidate();
  }, [plan, invalidate]);

  // PlayerCrowd（-0.5）が両手の位置を書いたあとに読む
  useFrame(({ camera, size }) => {
    const t = getTime();
    const { p, a, b } = work.current;
    const dragging = getDragBall?.(p) ?? false;
    if (!dragging) {
      ballPosition(plan.ball, t, p);
      if (frame) toScene(frame, p, p);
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
    if (turn) ball.mesh.quaternion.premultiply(turn);

    /* 通った線：直近の 1.5 秒ぶんを、時刻から引き直す。終わりの続きでは消していく（止まった絵の選手に線が重ならないように） */
    const fade = THREE.MathUtils.clamp(1 - (t - plan.total) / TRAIL_FADE_S, 0, 1);
    let count = 0;
    const put = (u: number, joined: boolean) => {
      trail.at[count * 3] = p.x;
      trail.at[count * 3 + 1] = trailY(p.y);
      trail.at[count * 3 + 2] = p.z;
      // しっぽの先は、だんだん薄く
      trail.alpha[count] = TRAIL_ALPHA * fade * THREE.MathUtils.clamp((1 - (t - u) / TRAIL_SECONDS) / 0.4, 0, 1);
      trail.linked[count] = joined ? 1 : 0;
      count++;
    };
    if (!dragging && fade > 0) {
      put(t, false);
      let joined = true;
      for (let k = Math.ceil(t / TRAIL_STEP_S) - 1; k >= 0 && count < TRAIL_POINTS; k--) {
        const u = k * TRAIL_STEP_S;
        if (t - u > TRAIL_SECONDS) break;
        // 手の中にある間は、道すじの上にいない（線を引かず、その前からつなぎ直す）
        if (ballHolder(plan, u) !== null) {
          joined = false;
          continue;
        }
        ballPosition(plan.ball, u, p);
        if (frame) toScene(frame, p, p);
        const o = (count - 1) * 3;
        const d = Math.hypot(p.x - trail.at[o], trailY(p.y) - trail.at[o + 1], p.z - trail.at[o + 2]);
        if (joined && d > JUMP_M) break;
        if (joined && d < 0.01) continue;
        put(u, joined);
        joined = true;
      }
    }
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 40;
    trail.lay(count, camera.position, (2 * Math.tan((fov * Math.PI) / 360)) / Math.max(1, size.height));
  }, -0.25);

  return (
    <>
      <primitive object={ball.mesh} />
      <primitive object={ball.contact} />
      <primitive object={trail.mesh} />
      {/* 当たり判定だけ大きい見えない球（盤の端のボールでもつかみやすくする） */}
      <mesh ref={hitRef} visible={false} onPointerDown={onDown} onDoubleClick={onFocus}>
        <sphereGeometry args={[0.34, 8, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </>
  );
}
