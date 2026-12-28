"use client";

/** 3D のキック調整（specs/setpiece-touch.md §3-4）。高さは、操作の欄（SpPanels の ViewPanel）に出す */
import { useEffect, useRef } from "react";
import type { Kick } from "./useKick";

/** 絵の上の案内 */
export function KickBar({ kick, throwIn }: { kick: Kick; throwIn: boolean }) {
  return (
    <div className="spplace" role="group" aria-label="キック調整">
      <span>{kick.able ? `ピッチを押すと、そこへ${throwIn ? "投げます" : "蹴ります"}` : "ドリブルの場面です。キックの場面を選んでください"}</span>
      <button type="button" className="st-btn" onClick={kick.close}>
        終わる
      </button>
    </div>
  );
}

/** 曲がりのつまみ。調整の間は、再生の位置のつまみの代わりに、同じ場所へ出す。
 * 動かしている間は線だけを変え、離したら蹴って見せる（「離した」は、React の onChange では取れない） */
export function KickBend({ kick }: { kick: Kick }) {
  const input = useRef<HTMLInputElement>(null);
  const { replay } = kick;
  useEffect(() => {
    const el = input.current;
    el?.addEventListener("change", replay);
    return () => el?.removeEventListener("change", replay);
  }, [replay]);
  return (
    <label className="sp3dplay spbend">
      曲がり
      <span>左</span>
      <input ref={input} className="sp3dscrub" type="range" aria-label="曲がり" min={-0.7} max={0.7} step={0.02} value={kick.curve} onChange={(e) => kick.aim(kick.step, { curve: parseFloat(e.target.value) })} />
      <span>右</span>
    </label>
  );
}
