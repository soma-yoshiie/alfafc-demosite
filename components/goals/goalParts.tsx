"use client";

import React from "react";
import { IconChevronLeft } from "../icons";
import type { GoalMark, GoalReview } from "@/lib/goals";

/**
 * 目標の画面で何度も使う小さな部品（goal-tab §0。GoalNest から移した。式・見た目は変えていない）。
 * 見直しの印・あと N 日・時間の線・数字の行・升の並び。
 */

const MARK_LABEL: Record<Exclude<GoalMark, null>, string> = {
  done: "できた",
  half: "半分",
  notyet: "まだ",
  none: "見直していない",
};

/** 見直しの印の名前（読み上げ用）。印が無ければ null */
export function goalMarkLabel(mark: GoalMark): string | null {
  return mark ? MARK_LABEL[mark] : null;
}

/** 見直しの印：できた＝青のベタにチェック／半分＝青の輪の左半分をベタ／まだ＝灰の輪／見直していない＝灰の点線の輪。緑・赤は使わない */
export function GoalMarkIcon({ mark, size = 14 }: { mark: GoalMark; size?: number }) {
  if (!mark) return null;
  return (
    <svg
      className={`gn-mk ${mark}`}
      width={size}
      height={size}
      viewBox="0 0 14 14"
      role="img"
      aria-label={`見直し：${MARK_LABEL[mark]}`}
    >
      <circle cx="7" cy="7" r="6" />
      {mark === "done" && <path d="M4.3 7l1.92 2.16 3.6-4.32" />}
      {mark === "half" && <path d="M7 1a6 6 0 0 0 0 12z" />}
    </svg>
  );
}

/** a から b までの日数（YYYY-MM-DD。b が前なら 0） */
export function daysUntil(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.max(0, Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000));
}

/** 「あと N 日」（0 は「今日まで」。null は何も出さない） */
export function Left({ days }: { days: number | null }) {
  if (days == null) return null;
  return (
    <span className="gn-left">
      {days === 0 ? (
        "今日まで"
      ) : (
        <>
          あと<b>{days}</b>日
        </>
      )}
    </span>
  );
}

/** 時間の線：時間の経過であって目標の進みではない（棒にしない） */
export function Time({ progress, caption }: { progress: number; caption: string }) {
  const pct = Math.round(progress * 100);
  return (
    <div className="gn-timewrap">
      <div className="gn-time" aria-hidden="true">
        <span className="gn-time-past" style={{ width: `${pct}%` }} />
        {/* 点は線の内側に収める（0% で左端、100% で右端にそろう。幅 14px ぶんを割合で引く） */}
        <span className="gn-time-now" style={{ left: `calc(${pct}% - ${(pct * 0.14).toFixed(2)}px)` }} />
      </div>
      <div className="gn-sub">{caption}</div>
    </div>
  );
}

export interface DataItem {
  l: string;
  v: React.ReactNode;
  u?: string;
  s?: string;
  onClick?: () => void;
}
/** 数字の行：3 つずつ 1 行（goals-nest。数字は 24px・枠ごと） */
export function Data({ items }: { items: DataItem[] }) {
  if (items.length === 0) return null;
  const rows: DataItem[][] = [];
  for (let i = 0; i < items.length; i += 3) rows.push(items.slice(i, i + 3));
  return (
    <>
      {rows.map((row, i) => (
        <div className="gn-data" key={i}>
          {row.map((it) => {
            const inner = (
              <>
                <div className="gn-dl">{it.l}</div>
                <div className="gn-dv">
                  <span className={`gn-num${typeof it.v === "string" ? " txt" : ""}`}>{it.v}</span>
                  {it.u && <span className="gn-unit">{it.u}</span>}
                </div>
                {it.s && <div className="gn-ds">{it.s}</div>}
              </>
            );
            return it.onClick ? (
              <button type="button" key={it.l} className="gn-d" onClick={it.onClick}>
                {inner}
              </button>
            ) : (
              <div key={it.l} className="gn-d">
                {inner}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

export interface StripItem {
  key: string;
  /** 上の段（「11/9」「中2」「4」） */
  top: React.ReactNode;
  /** 下の段（印・「今週」・「済」など） */
  sub?: React.ReactNode;
  /** 青のベタ（今）／薄い字（これから）／点線（使っていない月） */
  state?: "on" | "fut" | "pre";
  /** 渡すと押せる升（button） */
  onClick?: () => void;
  ariaLabel?: string;
}
/** 升の並び（.gn-strip）。押せる升は button、そうでなければ div */
export function Strip({ items }: { items: StripItem[] }) {
  return (
    <div className="gn-strip">
      {items.map((c) => {
        const cls = `gn-c${c.state ? ` ${c.state}` : ""}`;
        const body = (
          <>
            <span>{c.top}</span>
            <span className="gn-cm">{c.sub}</span>
          </>
        );
        return c.onClick ? (
          <button type="button" key={c.key} className={cls} aria-label={c.ariaLabel} onClick={c.onClick}>
            {body}
          </button>
        ) : (
          <div key={c.key} className={cls}>
            {body}
          </div>
        );
      })}
    </div>
  );
}

/** 中の画面のいちばん上の行「‹ 今週へ」（goal-tab §4-3 の 1。白・1px・44px・青の文字） */
export function BackRow({ label = "今週へ", onClick }: { label?: string; onClick: () => void }) {
  return (
    <button type="button" className="gt-back" onClick={onClick}>
      <IconChevronLeft aria-hidden="true" />
      {label}
    </button>
  );
}

/** 先週の見直しの帯（goal-tab §4-1。見直しがまだの時だけ、夢の帯の下・額縁の上に出す） */
export function ReviewBand({ range, onClick }: { range: string; onClick: () => void }) {
  return (
    <div className="gt-band">
      <span className="gt-bandt"><span>先週（{range}）</span><span>をふり返る</span></span>
      <button type="button" className="st-btn gt-bandb" onClick={onClick}>
        ふり返る
      </button>
    </div>
  );
}

/** 例のチップ（goal-tab §4-5。直すシート・見直し・はじめてで同じ物。見出し「例」＋折り返す 44px のチップ。押すと onPick に文が渡る） */
export function ExampleChips({ items, onPick, label = "例" }: { items: string[]; onPick: (text: string) => void; label?: string }) {
  if (items.length === 0) return null;
  return (
    <div className="gt-ex">
      <div className="gt-exh">{label}</div>
      <div className="gt-exc">
        {items.map((x) => (
          <button key={x} type="button" className="gt-exchip" onClick={() => onPick(x)}>
            {x}
          </button>
        ))}
      </div>
    </div>
  );
}

const REVIEW_OPTS: { v: GoalReview; label: string }[] = [
  { v: "done", label: "できた" },
  { v: "half", label: "半分" },
  { v: "notyet", label: "まだ" },
];

/** 「どうだった？」の 3 つのボタン（goal-tab §4-2・§4-3。見直しと過去の週で同じ物。押すとすぐ保存・同じ物をもう一度で外す） */
export function ReviewButtons({ value, onPick, ariaLabel }: { value?: GoalReview; onPick: (v: GoalReview) => void; ariaLabel: string }) {
  return (
    <div className="gn-rbtns" role="radiogroup" aria-label={ariaLabel}>
      {REVIEW_OPTS.map((o) => (
        <button
          key={o.v}
          type="button"
          role="radio"
          aria-checked={value === o.v}
          className={`gn-rbtn${value === o.v ? " on" : ""}`}
          onClick={() => onPick(o.v)}
        >
          <GoalMarkIcon mark={o.v} size={24} />
          {o.label}
        </button>
      ))}
    </div>
  );
}
