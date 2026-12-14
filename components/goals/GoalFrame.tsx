"use client";

import React from "react";
import { IconChevronRight, IconEdit } from "../icons";
import { Left } from "./goalParts";
import GoalLevel, { longInfo } from "./GoalLevel";
import type { GoalEditTarget } from "./GoalEditSheet";
import { useGoalData } from "./useGoalData";
import type { GoalRowKey } from "../GoalsProvider";
import {
  fmtMonthOnly,
  fmtWeekRange,
  longStats,
  monthOf,
  monthSpan,
  weekSpan,
  yearSpan,
} from "@/lib/goals";
import type { LadderRow } from "@/lib/goals";

/**
 * 額縁（goal-tab §3-1〜3-4）：夢の帯 →（band：見直しの帯）→ 高校まで ⊃ 今年 ⊃ 今月 ⊃ 今週の面。
 * 外側の段ほど外に 4px ずつずらした枠で、今週の面を包む。行は 1 行にたたみ、押すとその段だけ開く（開くのは 1 つ）。
 * 表示だけを受け持ち、押した時の動きは props のコールバックで親（GoalBoard）に返す。
 * onEdit を渡さなければ読むだけ（スタッフ）：鉛筆・「＋ 決める」・夢の帯のボタンなどを出さない。
 * 行と開いた中身（GoalLevel）は別の部品：PC の 2 ペイン（5 本目）は selectOnly で「行を押すと選ぶだけ」にして、
 * 選んだ段の GoalLevel を右のペインに出す。
 */

export interface GoalFrameProps {
  playerId: string;
  /** 渡さなければ読むだけ。選手の本人だけが渡す */
  onEdit?: (t: GoalEditTarget) => void;
  /** 今いま開いている段（selectOnly の時は、選んでいる段） */
  openRow: GoalRowKey | null;
  onToggleRow: (k: GoalRowKey) => void;
  /** PC：行は押すと選ぶだけ（下に開かない。選んだ行は青の輪郭と「選択中」）。5 本目が使う */
  selectOnly?: boolean;
  /** 「今週の目標を決める」「10 月をふり返る ›」（見直しの画面へ） */
  onReview?: (which: "week" | "month") => void;
  /** 週の升（過ぎた週）を押したとき。渡さなければ升は押せない */
  onPickWeek?: (monday: string) => void;
  /** 成績表へ移る（名簿の区画だけ。読むだけの時は出ない） */
  onGrades?: () => void;
  /** 夢の帯の下・額縁の上（見直しの帯） */
  band?: React.ReactNode;
  /** 今週の面のいちばん下（今日の箱。今週の目標がある時だけ描く） */
  today?: React.ReactNode;
}

/** 夢の帯（.gf-dream）。選手はボタン（夢を直すシート）、スタッフは読むだけ（夢が空なら出さない） */
export function GoalDream({ playerId, onEdit }: { playerId: string; onEdit?: (t: GoalEditTarget) => void }) {
  const { rows } = useGoalData(playerId);
  const dream = rows.find((r) => r.kind === "dream")!;
  if (dream.empty && !onEdit) return null;
  const body = (
    <>
      <span className="gf-dk">夢</span>
      <span className={`gf-dt${dream.empty ? " add" : ""}`}>{dream.empty ? "＋ 夢を書く" : dream.text}</span>
    </>
  );
  return onEdit ? (
    <button type="button" className="gf-dream" aria-label={dream.empty ? "夢を書く" : `夢：${dream.text}。直す`} onClick={() => onEdit({ kind: "dream" })}>
      {body}
    </button>
  ) : (
    <div className="gf-dream">{body}</div>
  );
}

interface RowProps {
  k: GoalRowKey;
  pill: string;
  row: LadderRow;
  /** 年の「ほか N」 */
  more?: number;
  left: number | null;
  open: boolean;
  selectOnly?: boolean;
  onToggle: () => void;
  onEdit?: (t: GoalEditTarget) => void;
}

/** 額縁の 1 行（44px）：札 → 目標の文（開いている間は中身に出る）→ あと N 日 → 山形。開いている間は鉛筆（選手だけ） */
function FrameRow({ k, pill, row, more, left, open, selectOnly, onToggle, onEdit }: RowProps) {
  if (row.empty) {
    // 目標がまだ無い段：選手は「＋ 決める」（行を押すとその段の新しい目標の直すシート）、スタッフは読むだけ
    return (
      <div className="gf-r">
        {onEdit ? (
          <button type="button" className="gf-rb" onClick={() => onEdit({ kind: "goal", level: k })}>
            <span className="gn-pill">{pill}</span>
            <span className="gf-rt">
              <span className="gf-add">＋ 決める</span>
            </span>
          </button>
        ) : (
          <div className="gf-rb">
            <span className="gn-pill">{pill}</span>
            <span className="gf-rt">
              <span className="gf-none">まだ書いていません</span>
            </span>
          </div>
        )}
      </div>
    );
  }
  const showPen = !!onEdit && open && !selectOnly && !!row.goal;
  return (
    <div className="gf-r">
      <button
        type="button"
        className="gf-rb"
        aria-expanded={selectOnly ? undefined : open}
        aria-pressed={selectOnly ? open : undefined}
        onClick={onToggle}
      >
        <span className="gn-pill">{pill}</span>
        <span className="gf-rt">
          {(!open || selectOnly) && (
            <>
              {row.done && <span className="gl-badge">達成</span>}
              <span className="gf-rtx">{row.text}</span>
              {more != null && more > 0 && <span className="gf-more">ほか {more}</span>}
            </>
          )}
        </span>
        {selectOnly && open ? <span className="gf-sel">選択中</span> : <Left days={left} />}
        {showPen && <span className="gf-pgap" aria-hidden="true" />}
        <IconChevronRight className={`gn-chev${selectOnly ? " side" : open ? " open" : ""}`} aria-hidden="true" />
      </button>
      {showPen && (
        <button
          type="button"
          className="gf-pen row"
          aria-label={`${pill}の目標を直す`}
          onClick={() => onEdit!({ kind: "goal", level: row.goal!.level, goal: row.goal })}
        >
          <IconEdit />
        </button>
      )}
    </div>
  );
}

/** 今週の面（.gf-week）：頭（札・期間・あと N 日・鉛筆）→ 目標の文（20px）→ もし → 7 つの丸 → ひとこと →（今日の箱） */
export function GoalWeekFace({
  playerId,
  onEdit,
  onReview,
  today: todayBox,
}: {
  playerId: string;
  onEdit?: (t: GoalEditTarget) => void;
  onReview?: (which: "week" | "month") => void;
  today?: React.ReactNode;
}) {
  const { rows, days, today, monday } = useGoalData(playerId);
  const weekRow = rows.find((r) => r.kind === "week")!;
  const ws = weekSpan(today);
  const noteLine = weekRow.staffNote ? (
    <div className="gl-note">
      {weekRow.staffNote.by} ・ {new Date(weekRow.staffNote.ts).getMonth() + 1}/{new Date(weekRow.staffNote.ts).getDate()}：
      {weekRow.staffNote.text}
    </div>
  ) : null;
  return (
    <div className="gf-week">
      <div className="gf-wh">
        <span className="gn-pill on">今週</span>
        <span className="gf-wp">{weekRow.due || fmtWeekRange(monday)}</span>
        <Left days={ws.daysLeft} />
        {onEdit && weekRow.goal && (
          <button
            type="button"
            className="gf-pen"
            aria-label="今週の目標を直す"
            onClick={() => onEdit({ kind: "goal", level: "week", goal: weekRow.goal })}
          >
            <IconEdit />
          </button>
        )}
      </div>
      {weekRow.empty ? (
        <>
          <div className="gf-wnone">今週の目標はまだ決めていません</div>
          {onEdit && onReview && (
            <button type="button" className="st-btn gf-wdecide" onClick={() => onReview("week")}>
              今週の目標を決める
            </button>
          )}
        </>
      ) : (
        <>
          <div className="gf-wt">
            {weekRow.done && <span className="gl-badge">達成</span>}
            {weekRow.text}
          </div>
          {weekRow.ifThen && <div className="gf-wif">もし {weekRow.ifThen}</div>}
          {weekRow.done && weekRow.doneLabel && <div className="gl-donelabel">{weekRow.doneLabel}</div>}
          {weekRow.done && onEdit && (
            <button type="button" className="gl-add" onClick={() => onEdit({ kind: "goal", level: "week" })}>
              ＋ 次の今週の目標を書く
            </button>
          )}
        </>
      )}
      {/* 目標が無い週も、丸は出す（目標が無くてもノートは書くので） */}
      <div className="gl-days" aria-label="今週のノート">
        {days.map((x) => (
          <div key={x.date} className={`gl-day${x.written ? " on" : ""}${x.date === today ? " today" : ""}`}>
            <span className="gl-daydot" />
            <span className="gl-daywd">{x.label}</span>
          </div>
        ))}
      </div>
      {noteLine}
      {!weekRow.empty && todayBox}
    </div>
  );
}

export default function GoalFrame({
  playerId,
  onEdit,
  openRow,
  onToggleRow,
  selectOnly,
  onReview,
  onPickWeek,
  onGrades,
  band,
  today: todayBox,
}: GoalFrameProps) {
  const d = useGoalData(playerId);
  const { rows, profile, stage, player, today } = d;
  const longRow = rows.find((r) => r.kind === "long")!;
  const yearRows = rows.filter((r) => r.kind === "year");
  const yearRow = yearRows[0];
  const monthRow = rows.find((r) => r.kind === "month")!;

  const ls = longStats(profile, stage, player, today, longRow.goal?.due);
  const { longLeft } = longInfo(ls, longRow.goal?.due, today);
  const ys = yearSpan(today);
  const ms = monthSpan(today);

  const rowOf: Record<GoalRowKey, LadderRow> = { long: longRow, year: yearRow, month: monthRow };
  // 目標が無い段は開けない（開いたまま目標を消した時は、たたんだ形にする）
  const sel = (k: GoalRowKey) => !!openRow && openRow === k && !rowOf[k].empty;
  const body = (k: GoalRowKey) =>
    !selectOnly && sel(k) ? (
      <div className="gf-b">
        <GoalLevel playerId={playerId} level={k} onEdit={onEdit} onReview={onReview} onPickWeek={onPickWeek} onGrades={onGrades} />
      </div>
    ) : null;
  const cls = (k: GoalRowKey) => (selectOnly && sel(k) ? " sel" : "");

  return (
    <div className="gf">
      <GoalDream playerId={playerId} onEdit={onEdit} />
      {band}
      <section className={`gf-f lv-long${cls("long")}`} aria-label={`${longRow.label}まで`}>
        <FrameRow
          k="long"
          pill={`${longRow.label}まで`}
          row={longRow}
          left={longRow.empty ? null : longLeft}
          open={sel("long")}
          selectOnly={selectOnly}
          onToggle={() => onToggleRow("long")}
          onEdit={onEdit}
        />
        {body("long")}
        <section className={`gf-f lv-year${cls("year")}`} aria-label="今年">
          <FrameRow
            k="year"
            pill="今年"
            row={yearRow}
            more={yearRows.length - 1}
            left={yearRow.empty ? null : ys.daysLeft}
            open={sel("year")}
            selectOnly={selectOnly}
            onToggle={() => onToggleRow("year")}
            onEdit={onEdit}
          />
          {body("year")}
          <section className={`gf-f lv-month${cls("month")}`} aria-label={`${Number(monthOf(today).slice(5))} 月`}>
            <FrameRow
              k="month"
              pill={fmtMonthOnly(monthOf(today))}
              row={monthRow}
              left={monthRow.empty ? null : ms.daysLeft}
              open={sel("month")}
              selectOnly={selectOnly}
              onToggle={() => onToggleRow("month")}
              onEdit={onEdit}
            />
            {body("month")}
            <GoalWeekFace playerId={playerId} onEdit={onEdit} onReview={onReview} today={todayBox} />
          </section>
        </section>
      </section>
    </div>
  );
}
