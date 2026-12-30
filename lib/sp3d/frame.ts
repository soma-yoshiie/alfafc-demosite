/**
 * 計画の座標を、場面のどこに・どの向きで置くか（specs/board-drill-3d.md §5）。
 * 練習メニューは、1 つの場面に、向きの違う計画をいくつも置く。セットプレーと戦術ボードは、計画の座標のまま。
 */
import type { Vec2 } from "./motionPlan";

/** yaw だけ回して（回転 y）、(x, z) へ運ぶ */
export interface Frame {
  yaw: number;
  x: number;
  z: number;
}

/** 計画 → 場面。out は p と同じ物でもよい */
export function toScene<T extends Vec2>(f: Frame, p: Vec2, out: T): T {
  const [c, s] = [Math.cos(f.yaw), Math.sin(f.yaw)];
  const { x, z } = p;
  out.x = f.x + c * x + s * z;
  out.z = f.z - s * x + c * z;
  return out;
}

/** 場面 → 計画 */
export function fromScene(f: Frame, p: Vec2): Vec2 {
  const [c, s] = [Math.cos(f.yaw), Math.sin(f.yaw)];
  const [x, z] = [p.x - f.x, p.z - f.z];
  return { x: c * x - s * z, z: s * x + c * z };
}
