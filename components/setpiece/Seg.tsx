"use client";

/** 横に並んだ切り替え */
export default function Seg<T extends string | number>({ label, value, items, onPick }: { label: string; value: T | null; items: readonly (readonly [T, string])[]; onPick: (v: T) => void }) {
  return (
    <div className="spseg" role="group" aria-label={label}>
      {items.map(([v, text]) => (
        <button key={v} type="button" className={`mseg-item${value === v ? " on" : ""}`} aria-pressed={value === v} onClick={() => onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
