"use client";

import { useState } from "react";

const KEY = "alfa_sp3d_celebration";

function read(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

/** 3D で、点が入ったあとのセレブレーションを見せるか。画質と同じく、端末ごとに覚える（保存できなくても、切り替えは効く） */
export function useCelebration(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(read);
  return [
    on,
    (next) => {
      setOn(next);
      try {
        window.localStorage.setItem(KEY, next ? "on" : "off");
      } catch {
        /* 無視 */
      }
    },
  ];
}
