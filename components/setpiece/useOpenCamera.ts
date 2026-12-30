"use client";

import { useState } from "react";
import type { CameraPresetId } from "@/lib/setPiece3d";

/**
 * 戦術ボードと練習メニューの 3D の、視点の選び方（specs/board-drill-3d.md §2-3）。
 * chases = その視点では、広くて全員を大きくは映せないか。そのときは、ボールのまわりを映し、ボールを追う所から始める
 * （「ボールを追う」を押せば、追うのをやめられる）。
 * poseKey = これが替わると、視点を決め直す（Viewer3D と同じ値）。広いかどうかも、決め直すときにだけ見る
 * （人を置き直すたびに見ると、放した瞬間に視点が動く）。
 */
export function useOpenCamera(chases: (id: CameraPresetId) => boolean, poseKey: unknown) {
  const [preset, setPreset] = useState<CameraPresetId>("overhead");
  /** 視点のボタンを押すたびに増える。同じ視点をもう一度押したときも、合わせ直す */
  const [resetNonce, setResetNonce] = useState(0);
  const [follow, setFollow] = useState(false);
  /** ボールのまわりを映す視点か */
  const [close, setClose] = useState(false);
  /** その間だけの、追う・追わない */
  const [chase, setChase] = useState(true);
  const [seenKey, setSeenKey] = useState(poseKey);
  if (seenKey !== poseKey) {
    setSeenKey(poseKey);
    setClose(chases(preset));
  }
  const pick = (id: CameraPresetId) => {
    setPreset(id);
    setResetNonce((v) => v + 1);
    setClose(chases(id));
    setChase(true);
  };
  return {
    preset,
    resetNonce,
    pick,
    reset: () => pick("overhead"),
    close,
    follow: close ? chase : follow,
    toggleFollow: () => (close ? setChase(!chase) : setFollow(!follow)),
  };
}
