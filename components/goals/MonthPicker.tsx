"use client";

import React, { useState } from "react";
import { IconChevronLeft, IconChevronRight } from "../icons";
import { fmtYM, monthEnd, spanOf } from "@/lib/goals";

/**
 * 月を選ぶ部品（specs/goals-nest.md §4-1）。標準の select・input type=month は使わない。
 * value / onChange は月の最後の日（YYYY-MM-DD）。上に候補のボタン（折り返す）、下に年の行（‹ 年 ›）と月の 12 個。
 */
export interface MonthPreset {
  label: string;
  /** 月の最後の日（YYYY-MM-DD） */
  value: string;
}

export default function MonthPicker({
  value,
  onChange,
  presets = [],
  minYear,
  maxYear,
}: {
  value: string;
  onChange: (v: string) => void;
  presets?: MonthPreset[];
  minYear: number;
  maxYear: number;
}) {
  const vy = Number(value.slice(0, 4));
  const vm = Number(value.slice(5, 7));
  const [year, setYear] = useState(vy);
  const lo = Math.min(minYear, vy);
  const hi = Math.max(maxYear, vy);
  const pick = (y: number, m: number) => onChange(monthEnd(`${y}-${String(m).padStart(2, "0")}`));

  return (
    <div className="gn-mp">
      {presets.length > 0 && (
        <div className="gn-mp-pre">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`gn-mp-p${p.value === value ? " on" : ""}`}
              onClick={() => {
                setYear(Number(p.value.slice(0, 4)));
                onChange(p.value);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}
      <div className="gn-mp-yr">
        <button type="button" className="gn-mp-nav" aria-label="前の年" disabled={year <= lo} onClick={() => setYear(year - 1)}>
          <IconChevronLeft />
        </button>
        <span className="gn-mp-y">{year} 年</span>
        <button type="button" className="gn-mp-nav" aria-label="次の年" disabled={year >= hi} onClick={() => setYear(year + 1)}>
          <IconChevronRight />
        </button>
      </div>
      <div className="gn-mp-g" role="radiogroup" aria-label="期限の月">
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
          const on = year === vy && m === vm;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              className={`gn-mp-m${on ? " on" : ""}`}
              onClick={() => pick(year, m)}
            >
              {m} 月
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 期限の行＋押すと開く月の選び方（直すシートと設定の 2 歩目で共通）。
 * 「期限　2027 年 3 月（あと 125 日）　⌄」。「あと N 日」は期限の月末が今日以降のときだけ（ちょうど今日なら「今日まで」）。開閉は中で持つ。
 * 行と開く部分だけを返す（外の箱は呼ぶ側が決める）。
 */
export function DueField({
  value,
  onChange,
  presets,
  minYear,
  maxYear,
  today,
}: {
  value: string;
  onChange: (v: string) => void;
  presets?: MonthPreset[];
  minYear: number;
  maxYear: number;
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const left = value >= today ? spanOf(today, value, today).daysLeft : null;
  return (
    <>
      <button type="button" className="gn-duerow" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="gn-duek">期限</span>
        <span className="gn-duev">
          {fmtYM(value)}
          {left != null && (left === 0 ? "（今日まで）" : `（あと ${left} 日）`)}
        </span>
        <IconChevronRight className={`gn-chev${open ? " open" : ""}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="gn-duepick">
          <MonthPicker value={value} onChange={onChange} presets={presets} minYear={minYear} maxYear={maxYear} />
        </div>
      )}
    </>
  );
}
