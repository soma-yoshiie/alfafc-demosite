"use client";

import React, { useState } from "react";
import { IconChevronRight } from "../icons";
import { useGoalData } from "./useGoalData";
import { STAGE_GRADES, gradeLabel } from "@/lib/types";
import { groupsOfPlayer } from "@/lib/groups";
import {
  MAX_MID,
  dreamStats,
  fiscalYearOf,
  fmtMonthOnly,
  fmtWeekRange,
  fmtYM,
  isBlank,
  longStats,
  midGoals,
  monthEnd,
  monthOf,
  monthSpan,
  monthStats,
  monthWeekCells,
  reviewTrail,
  schoolYearCells,
  schoolYearEnd,
  weekSpan,
  yearGoals,
  yearMatchStats,
  yearMonthCells,
  yearSpan,
} from "@/lib/goals";
import type { GoalMark, LadderRow } from "@/lib/goals";

/**
 * 目標の画面の最初の画面：夢の面 → 入れ子の枠（高校まで ⊃ 今年 ⊃ 今月 ⊃ 今週）（specs/goals-nest.md §2）。
 * 表示だけを受け持ち、押したときの動きは props のコールバックで親（GoalBoard）に返す。
 * 渡されなければその操作は出さない（スタッフの表示は何も渡さない＝読むだけ）。
 * compact＝スタッフ。onSelect を渡すと目標のある行が押せ、selectedKey の行に青い輪郭が付く（ひとことの送り先）。
 */

export interface GoalNestProps {
  playerId: string;
  compact?: boolean;
  onSelect?: (row: LadderRow) => void;
  /** 選んでいる行の key（LadderRow.key） */
  selectedKey?: string | null;
  onAdd?: (kind: "dream" | "long" | "mid" | "year" | "month" | "week") => void;
  onReview?: (which: "week" | "month") => void;
  onSetup?: () => void;
  onWeekLog?: () => void;
  onGrades?: () => void;
  /** 今月の週の升（過去と今週）を押したとき。その週の「今週のノート」へ */
  onPickWeek?: (monday: string) => void;
}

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

function daysUntil(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.max(0, Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000));
}

function Left({ days }: { days: number | null }) {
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

function Time({ progress, caption }: { progress: number; caption: string }) {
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

interface DataItem {
  l: string;
  v: React.ReactNode;
  u?: string;
  s?: string;
  onClick?: () => void;
}
function Data({ items }: { items: DataItem[] }) {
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

function Head({
  pill,
  now,
  period,
  left,
  open,
  onToggle,
}: {
  pill: string;
  now?: boolean;
  period: string;
  left: number | null;
  open?: boolean;
  onToggle?: () => void;
}) {
  const body = (
    <>
      <span className={`gn-pill${now ? " on" : ""}`}>{pill}</span>
      <span className="gn-period">{period}</span>
      <Left days={left} />
      {onToggle && <IconChevronRight className={`gn-chev${open ? " open" : ""}`} aria-hidden="true" />}
    </>
  );
  return onToggle ? (
    <button type="button" className="gn-h" aria-expanded={!!open} onClick={onToggle}>
      {body}
    </button>
  ) : (
    <div className="gn-h">{body}</div>
  );
}

function Frame({
  cls,
  label,
  notch,
  children,
}: {
  cls: string;
  label: string;
  notch: number | null;
  children: React.ReactNode;
}) {
  return (
    <section className={`gn-f ${cls}`} aria-label={label}>
      {notch != null && <i className="gn-n" style={{ left: `calc(${notch}% - 6px)` }} aria-hidden="true" />}
      {children}
    </section>
  );
}

const pos = (i: number, n: number) => ((i + 0.5) / n) * 100;
const STAGE_NAME = { elementary: "小学校", junior: "中学", high: "高校" } as const;

export default function GoalNest({
  playerId,
  compact = false,
  onSelect,
  selectedKey,
  onAdd,
  onReview,
  onSetup,
  onWeekLog,
  onGrades,
  onPickWeek,
}: GoalNestProps) {
  const d = useGoalData(playerId);
  const { board, team, profile, pg, rows, today, stage, player, days } = d;
  const [openLong, setOpenLong] = useState(false);
  const [openYear, setOpenYear] = useState(false);
  const [openMonth, setOpenMonth] = useState(false);

  if (isBlank(pg, profile)) {
    return (
      <div className="gn-blank">
        {/* スタッフは読むだけなので「決められます」は出さない */}
        <p>{compact ? "目標はまだありません。" : "目標はまだありません。夢から今週までの目標を決められます。"}</p>
        {onSetup && (
          <button type="button" className="st-btn" onClick={onSetup}>
            目標を決める
          </button>
        )}
      </div>
    );
  }

  const dreamRow = rows.find((r) => r.kind === "dream")!;
  const longRow = rows.find((r) => r.kind === "long")!;
  const midRows = rows.filter((r) => r.kind === "mid");
  const yearRows = rows.filter((r) => r.kind === "year");
  const monthRow = rows.find((r) => r.kind === "month")!;
  const weekRow = rows.find((r) => r.kind === "week")!;
  const todayRow = rows.find((r) => r.kind === "today")!;
  const todayDay = days.find((x) => x.date === today);

  const longDue = longRow.goal?.due;
  const ls = longStats(profile, stage, player, today, longDue);
  const ys = yearSpan(today);
  const ms = monthSpan(today);
  const ws = weekSpan(today);
  const grade = player?.grade ?? null;
  const gradeCells = schoolYearCells(today, stage, grade, longDue);
  const monthCells = yearMonthCells(pg, today);
  const weekCells = monthWeekCells(pg, today);
  const mst = monthStats(board.notebook, playerId, today);
  const myGroupIds = player ? new Set(groupsOfPlayer(player, team.team.groups ?? []).map((g) => g.id)) : null;
  const yst = yearMatchStats(
    team.team.matches ?? [],
    playerId,
    today,
    (m) => !m.groupIds?.length || !myGroupIds || m.groupIds.some((id) => myGroupIds.has(id))
  );
  const trail = reviewTrail(pg, today);
  const dst = dreamStats(pg, board.notebook, playerId, today);

  // 期限の月末が今日より前なら「あと N 日」を出さない（null）。ちょうど今日なら 0（「今日まで」）
  const longEnd = ls.span ? ls.span.end : longDue && longDue.length >= 7 ? monthEnd(monthOf(longDue)) : null;
  const longOver = longEnd != null && longEnd < today;
  const longLeft = longEnd == null || longOver ? null : daysUntil(today, longEnd);
  const stageName = STAGE_NAME[stage];
  const stageYears = STAGE_GRADES[stage].length;
  const longRating = ls.rating && !ls.rating.inYear ? ls.rating : null;
  const yearRating = ls.rating && ls.rating.inYear ? ls.rating : null;

  const midCount = midGoals(pg).length;
  const yearActive = yearGoals(pg).length;
  const lastDoneYear = [...rows].reverse().find((r) => r.kind === "year" && r.done)?.key;
  const nextAfter = (r: LadderRow) =>
    r.done &&
    (r.kind === "long" ||
      r.kind === "month" ||
      r.kind === "week" ||
      (r.kind === "year" && yearActive === 0 && r.key === lastDoneYear));

  const pressable = (r: LadderRow) => !!onSelect && !(compact && !r.goal);

  const noteLine = (r: LadderRow) =>
    r.staffNote ? (
      <div className="gl-note">
        {r.staffNote.by} ・ {new Date(r.staffNote.ts).getMonth() + 1}/{new Date(r.staffNote.ts).getDate()}：{r.staffNote.text}
      </div>
    ) : null;

  const gradeLine = (r: LadderRow, hide: boolean) =>
    r.gradeLine && !hide ? (
      onGrades && !compact ? (
        <button type="button" className="gn-grade" onClick={onGrades}>
          {r.gradeLine}
        </button>
      ) : (
        <div className="gn-grade">{r.gradeLine}</div>
      )
    ) : null;

  /** 目標の文（空の段は「＋ …」）。week は 17px。noNote＝スタッフのひとことをここに出さない（今週の枠は別の位置に出す） */
  const goalText = (r: LadderRow, week = false, noNote = false) => {
    if (r.empty) {
      if (r.kind === "week") {
        return (
          <div className="gn-g">
            <div className="gn-none">今週の目標はまだ決めていません</div>
            {onReview && (
              <button type="button" className="st-btn gn-decide" onClick={() => onReview("week")}>
                今週の目標を決める
              </button>
            )}
          </div>
        );
      }
      if (r.kind === "month" && onReview) {
        return (
          <button type="button" className="gl-add" onClick={() => onReview("month")}>
            今月の目標を決める
          </button>
        );
      }
      if (onAdd) {
        return (
          <button type="button" className="gl-add" onClick={() => onAdd(r.kind as "long" | "year" | "month")}>
            {`＋ ${r.label}の目標を書く`}
          </button>
        );
      }
      return <div className="gn-none">まだ書いていません</div>;
    }
    const sel = selectedKey != null && selectedKey === r.key;
    const cls = `gn-t${week ? " wk" : ""}${sel ? " sel" : ""}`;
    const inner = (
      <>
        {r.text}
        {r.done && <span className="gl-badge">達成</span>}
      </>
    );
    return (
      <div className="gn-g">
        {pressable(r) ? (
          <button type="button" className={cls} aria-pressed={compact ? sel : undefined} onClick={() => onSelect!(r)}>
            {inner}
          </button>
        ) : (
          <div className={cls}>{inner}</div>
        )}
        {r.done && r.doneLabel && <div className="gl-donelabel">{r.doneLabel}</div>}
        {!noNote && noteLine(r)}
        {nextAfter(r) && onAdd && (
          <button type="button" className="gl-add" onClick={() => onAdd(r.kind as "long" | "year" | "month" | "week")}>
            {`＋ 次の${r.label}の目標を書く`}
          </button>
        )}
      </div>
    );
  };

  /* ---------- 夢の面 ---------- */
  const dream = (
    <div className="gn-dream">
      <div className="gn-dk">夢</div>
      {dreamRow.empty ? (
        onAdd ? (
          <button type="button" className="gn-dt add" onClick={() => onAdd("dream")}>
            ＋ 夢を書く
          </button>
        ) : (
          <div className="gn-dt mut">まだ書いていません</div>
        )
      ) : !compact && onSelect ? (
        <button type="button" className="gn-dt" onClick={() => onSelect(dreamRow)}>
          {dreamRow.text}
        </button>
      ) : (
        <div className="gn-dt">{dreamRow.text}</div>
      )}
      {dst && (
        <div className="gn-dline">
          目標を始めて {dst.weeks} 週 ・ ノート {dst.notes} 件 ・ 意識した日 {dst.focusDays} 日
        </div>
      )}
    </div>
  );

  /* ---------- 今週の枠 ---------- */
  const weekNow = weekCells.findIndex((c) => c.now);
  const ach = todayDay?.achievement;
  const writtenDays = days.filter((x) => x.written).length;
  const weekFrame = (
    <Frame cls="lv-week" label="今週" notch={weekNow >= 0 ? pos(weekNow, weekCells.length) : null}>
      <Head pill="今週" now period={weekRow.due || fmtWeekRange(d.monday)} left={ws.daysLeft} />
      {goalText(weekRow, true, true)}
      {!weekRow.empty && weekRow.ifThen && <div className="gn-if">もし {weekRow.ifThen}</div>}
      {/* 目標が無い週も、丸と「書いた日」は出す（目標が無くてもノートは書くので） */}
      <div className="gl-days" aria-label="今週のノート">
        {days.map((x) => (
          <div key={x.date} className={`gl-day${x.written ? " on" : ""}${x.date === today ? " today" : ""}`}>
            <span className="gl-daydot" />
            <span className="gl-daywd">{x.label}</span>
          </div>
        ))}
      </div>
      <div className="gn-row">
        <span>
          書いた日 <b>{writtenDays}</b> / 7 日
        </span>
        {!compact && onWeekLog && (
          <button type="button" className="gl-link" onClick={onWeekLog}>
            今週のノートを見る <IconChevronRight />
          </button>
        )}
      </div>
      {noteLine(weekRow)}
      <div className="gn-today">
        <div className="gn-today-bd">
          <div className="gn-sub">今日 ・ {todayRow.due}</div>
          {todayDay?.focus ? (
            <div className="gn-today-t">{todayDay.focus}</div>
          ) : todayDay?.written ? (
            <div className="gn-none">今日意識したことは、まだ書いていません</div>
          ) : (
            <div className="gn-none">今日のノートはまだありません</div>
          )}
        </div>
        {ach != null && (
          <span className="gn-ring" role="img" aria-label={`今日の達成度 ${ach}%`}>
            <svg width="48" height="48" viewBox="0 0 48 48">
              <circle cx="24" cy="24" r="21" className="bg" />
              <circle
                cx="24"
                cy="24"
                r="21"
                className="fg"
                strokeDasharray={`${(Math.min(100, Math.max(0, ach)) / 100) * 131.95} 131.95`}
                transform="rotate(-90 24 24)"
              />
            </svg>
            <b>{ach}%</b>
          </span>
        )}
      </div>
    </Frame>
  );

  /* ---------- 今月の枠 ---------- */
  const monthNow = monthCells.findIndex((c) => c.now);
  const monthItems: DataItem[] = [
    { l: "ノート", v: mst.notes, u: "件" },
    { l: "意識した日", v: mst.focusDays, u: "日" },
  ];
  if (mst.achievement != null)
    monthItems.push({
      l: "達成度の平均",
      v: mst.achievement,
      u: "%",
      s: mst.prevAchievement != null ? `${Number(mst.prevYm.slice(5))} 月は ${mst.prevAchievement}%` : undefined,
    });
  const monthFrame = (
    <Frame cls="lv-month" label="今月" notch={openYear && monthNow >= 0 ? pos(monthNow, monthCells.length) : null}>
      <Head pill="今月" period={monthRow.due || fmtMonthOnly(monthOf(today))} left={ms.daysLeft} open={openMonth} onToggle={() => setOpenMonth(!openMonth)} />
      {goalText(monthRow)}
      {openMonth && <Data items={monthItems} />}
      <div className="gn-sl">
        {Number(mst.ym.slice(5))} 月の {weekCells.length} 週
      </div>
      <div className="gn-strip">
        {weekCells.map((c) => {
          const cls = `gn-c${c.now ? " on" : ""}${!c.now && !c.past ? " fut" : ""}`;
          const body = (
            <>
              <span>{c.label}</span>
              <span className="gn-cm">{c.now ? "今週" : <GoalMarkIcon mark={c.mark} />}</span>
            </>
          );
          return (c.now || c.past) && onPickWeek ? (
            <button
              type="button"
              key={c.monday}
              className={cls}
              aria-label={`${c.label} の週のノートを見る`}
              onClick={() => onPickWeek(c.monday)}
            >
              {body}
            </button>
          ) : (
            <div key={c.monday} className={cls}>
              {body}
            </div>
          );
        })}
      </div>
      {weekFrame}
    </Frame>
  );

  /* ---------- 今年の枠 ---------- */
  const yearRow = yearRows[0];
  const otherYears = yearRows.slice(1);
  const yearItems: DataItem[] = [];
  const yearRatingItem: DataItem[] = yearRating
    ? [
        {
          l: "評定の合計",
          v: yearRating.now,
          u: `→ ${yearRating.target}`,
          s: `${yearRating.remaining > 0 ? `あと ${yearRating.remaining}` : "届いています"}${yearRating.until ? ` ・ ${yearRating.until}` : ""}`,
          onClick: onGrades && !compact ? onGrades : undefined,
        },
      ]
    : [];
  if (yst.lineupMatches > 0)
    yearItems.push({ l: "先発", v: yst.starts, u: `/ ${yst.lineupMatches} 試合`, s: "試合記録から" });
  if (yst.matches > 0) {
    yearItems.push({ l: "得点", v: yst.goals, u: "点" });
    yearItems.push({ l: "アシスト", v: yst.assists });
  }
  // 先頭の今年の目標の期限の月が、今年度の終わりの月と違うときだけ 1 行（達成した目標・空の段には出さない）
  const yd = yearRow.goal?.due;
  let yearDueLine: React.ReactNode = null;
  if (yd && yd.length >= 7 && !yearRow.done && !yearRow.empty && monthOf(yd) !== monthOf(schoolYearEnd(today))) {
    const yEnd = monthEnd(monthOf(yd));
    yearDueLine = (
      <div className="gn-sub">
        期限 {fmtYM(yd)}
        {yEnd > today ? `（あと ${daysUntil(today, yEnd)} 日）` : yEnd === today ? "（今日まで）" : ""}
      </div>
    );
  }
  const yearFrame = (
    <Frame cls="lv-year" label="今年" notch={openLong && gradeCells.length > 0 ? pos(gradeCells.findIndex((c) => c.now), gradeCells.length) : null}>
      <Head
        pill="今年"
        period={`${fiscalYearOf(today)} 年度${grade != null ? `（${gradeLabel(stage, grade)}）` : ""}`}
        left={ys.daysLeft}
        open={openYear}
        onToggle={() => setOpenYear(!openYear)}
      />
      {goalText(yearRow)}
      {yearDueLine}
      {gradeLine(yearRow, !!yearRating && openYear)}
      {!openYear && otherYears.length > 0 && <div className="gn-sub">ほか {otherYears.length} つ</div>}
      {openYear && (
        <>
          <Time
            progress={ys.progress}
            caption={`今年度のうち ${Math.round(ys.progress * 100)}% が過ぎた ・ ${fmtYM(ys.end)}まで`}
          />
          <Data items={[...yearRatingItem, ...yearItems]} />
          {trail.items.length > 0 && (
            <div className="gn-row">
              <span>週の見直し（{trail.items.length} 週）</span>
              <span className="gn-trail">
                {trail.items.map((t) => (
                  <GoalMarkIcon key={t.monday} mark={t.mark} />
                ))}
              </span>
            </div>
          )}
          {otherYears.map((r) => (
            <div className="gn-mid" key={r.key}>
              <div className="gn-sub">{r.due ? `今年 ・ ${r.due}` : r.label}</div>
              {goalText(r)}
            </div>
          ))}
          <div className="gn-sl">今年度の 12 か月</div>
          <div className="gn-strip">
            {monthCells.map((c) => (
              <div key={c.ym} className={`gn-c${c.now ? " on" : ""}${c.unused ? " pre" : ""}${!c.now && !c.unused && c.ym > monthOf(today) ? " fut" : ""}`}>
                <span>{c.month}</span>
                <span className="gn-cm">{c.now ? null : <GoalMarkIcon mark={c.mark} size={12} />}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {monthFrame}
    </Frame>
  );

  /* ---------- 高校までの枠 ---------- */
  // 「中学の 3 年間」と言うのは、時間の線も卒業の月までのときだけ（期限が同じ年度の別の月なら「期限までの N 年」。文と見出しをそろえる）
  const schoolOnly = ls.toGraduation && gradeCells.length === stageYears && gradeCells.every((c) => !/^\d{4}$/.test(c.label));
  const longItems: DataItem[] = [];
  if (longRating)
    longItems.push({
      l: "評定の合計",
      v: longRating.now,
      u: `→ ${longRating.target}`,
      s: `${longRating.remaining > 0 ? `あと ${longRating.remaining}` : "届いています"}${longRating.until ? ` ・ ${longRating.until}` : ""}`,
      onClick: onGrades && !compact ? onGrades : undefined,
    });
  if (ls.firstChoice) longItems.push({ l: "第 1 志望", v: ls.firstChoice.school, s: ls.firstChoice.statusLabel });

  const longFrame = (
    <Frame cls="lv-long" label={`${longRow.label}まで`} notch={null}>
      <Head
        pill={`${longRow.label}まで`}
        period={longRow.due}
        left={longRow.empty ? null : longLeft}
        open={openLong}
        onToggle={() => setOpenLong(!openLong)}
      />
      {goalText(longRow)}
      {gradeLine(longRow, !!longRating && openLong)}
      {!openLong && midRows.length > 0 && <div className="gn-sub">そのために {midRows.length} つ</div>}
      {openLong && (
        <>
          {ls.span && (
            <Time
              progress={ls.span.progress}
              caption={
                longOver
                  ? "期限を過ぎています"
                  : ls.toGraduation
                    ? `${stageName} ${stageYears} 年間のうち ${Math.round(ls.span.progress * 100)}% が過ぎた`
                    : `入学から期限までのうち ${Math.round(ls.span.progress * 100)}% が過ぎた`
              }
            />
          )}
          <Data items={longItems} />
          {midRows.map((r) => (
            <div className="gn-mid" key={r.key}>
              <div className="gn-sub">{r.due ? `${r.label} ・ ${r.due}` : r.label}</div>
              {goalText(r)}
            </div>
          ))}
          {onAdd && midCount < MAX_MID && (
            <button type="button" className="gl-add" onClick={() => onAdd("mid")}>
              ＋ ここに段を足す
            </button>
          )}
          {gradeCells.length > 0 && (
            <>
              <div className="gn-sl">
                {schoolOnly ? `${stageName}の ${stageYears} 年間` : `期限までの ${gradeCells.length} 年`}
              </div>
              <div className="gn-strip">
                {gradeCells.map((c) => (
                  <div key={c.year} className={`gn-c${c.now ? " on" : ""}${!c.now && !c.past ? " fut" : ""}`}>
                    <span>{c.label}</span>
                    <span className="gn-cm">{c.sub}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
      {yearFrame}
    </Frame>
  );

  return (
    <div className="gn">
      {dream}
      {longFrame}
    </div>
  );
}
