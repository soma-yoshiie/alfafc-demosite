"use client";

import type { ReactNode } from "react";
import { Html } from "@react-three/drei";

/** 芝の上に浮かべる文字。いつも画面の大きさで、カメラへ正対する。
 * drei の Text（troika）は既定の書体を外から読むので、アプリの書体で描く Html を使う（書き出した静的なファイルだけで動くように） */
export default function FloorText({
  x,
  z,
  px,
  color,
  above = false,
  children,
}: {
  x: number;
  z: number;
  px: number;
  color: string;
  /** 書いた所の上に立てる（すぐ手前にいる人の番号の丸を、隠さないように） */
  above?: boolean;
  children: ReactNode;
}) {
  return (
    <Html position={[x, 0.06, z]} center pointerEvents="none" zIndexRange={[10, 0]}>
      <div className="sp3d-zonetext" style={{ fontSize: px, borderColor: color, color, transform: above ? "translateY(-50%)" : undefined }}>
        {children}
      </div>
    </Html>
  );
}
