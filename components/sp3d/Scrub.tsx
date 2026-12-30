"use client";

import { useEffect, useRef } from "react";

/** 再生の位置のつまみと秒。毎フレーム変わるので、React の state にせず、DOM へじかに書く */
export default function Scrub({ total, getTime, onSeek }: { total: number; getTime: () => number; onSeek: (t: number) => void }) {
  const bar = useRef<HTMLInputElement | null>(null);
  const text = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let raf = 0;
    let last = -1;
    const loop = () => {
      const t = Math.max(0, getTime());
      if (t !== last) {
        last = t;
        if (bar.current) bar.current.value = String(t);
        if (text.current) text.current.textContent = `${t.toFixed(1)} / ${total.toFixed(1)}秒`;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [total, getTime]);
  return (
    <div className="sp3dplay">
      <input
        ref={bar}
        className="sp3dscrub"
        type="range"
        min={0}
        max={Math.max(0.01, total)}
        step="any"
        defaultValue={0}
        aria-label="再生の位置"
        onInput={(e) => onSeek(parseFloat((e.target as HTMLInputElement).value))}
      />
      <span className="sp3dtime" ref={text}>
        0.0 / {total.toFixed(1)}秒
      </span>
    </div>
  );
}
