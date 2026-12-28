"use client";
/**
 * 見る範囲のボタン「全体｜ゴール前｜PA」（specs/setpiece-touch.md §4）。ピッチの隅に重ねる。
 * 低い枠では 1 つにまとめ、押すと 3 つが開く（開いたままだと、後ろの選手が下に隠れるため）。
 */
import { useEffect, useRef, useState } from "react";
import { RANGES, type Range, type Shown } from "@/lib/sp2d/camera";

export interface SpRangeProps {
  showing: Shown | null;
  /** 1 つにまとめる */
  small: boolean;
  /** 置く隅（low＝下、left＝左） */
  low: boolean;
  left: boolean;
  onPick: (r: Range) => void;
}

export default function SpRange({ showing, small, low, left, onPick }: SpRangeProps) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const shut = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", shut, true);
    return () => document.removeEventListener("pointerdown", shut, true);
  }, [open]);

  const chosen = RANGES.find((r) => r.id === showing);
  return (
    <div ref={box} className={`sprange${low ? " low" : ""}${left ? " left" : ""}`} data-ui="" role="group" aria-label="見る範囲">
      {small && !open ? (
        <button type="button" aria-expanded={false} aria-label={`見る範囲${chosen ? `：${chosen.label}` : ""}`} className={chosen ? "on" : ""} onClick={() => setOpen(true)}>
          {chosen?.label ?? "範囲"}
        </button>
      ) : (
        RANGES.map((r) => (
          <button
            key={r.id}
            type="button"
            aria-pressed={showing === r.id}
            className={showing === r.id ? "on" : ""}
            onClick={() => {
              setOpen(false);
              onPick(r.id);
            }}
          >
            {r.label}
          </button>
        ))
      )}
    </div>
  );
}
