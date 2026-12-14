"use client";

import React from "react";
import { IconChevronRight } from "../icons";
import { Data, GoalMarkIcon, Strip, Time, daysUntil } from "./goalParts";
import type { DataItem, StripItem } from "./goalParts";
import type { GoalEditTarget } from "./GoalEditSheet";
import { useGoalData } from "./useGoalData";
import type { GoalRowKey } from "../GoalsProvider";
import { STAGE_GRADES } from "@/lib/types";
import { groupsOfPlayer } from "@/lib/groups";
import {
  MAX_MID,
  MAX_YEAR,
  fmtYM,
  longStats,
  midGoals,
  monthEnd,
  monthOf,
  monthReviewDue,
  monthStats,
  monthWeekScore,
  prevMonthOf,
  reviewTrail,
  schoolYearCells,
  schoolYearEnd,
  weekCellsOf,
  yearGoals,
  yearMatchStats,
  yearMonthCells,
  yearSpan,
} from "@/lib/goals";
import type { LadderRow } from "@/lib/goals";

/**
 * 額縁の 1 段を開いた中身（goal-tab §3-3）。スマホは行の下（GoalFrame の .gf-b の中）、PC は右のペイン（5 本目）。
 * 中身と数字の出し方・条件は goals-nest の GoalNest.tsx から移したもの（式は変えていない）。
 * onEdit が無ければ読むだけ（スタッフ）：鉛筆・「＋」・足した段を押す操作は出さない。
 * 成績表へのリンクは onGrades がある時で、読むだけの時は出さない（GoalNest の今の条件のまま）。
 */

const STAGE_NAME = { elementary: "小学校", junior: "中学", high: "高校" } as const;

export interface GoalLevelProps {
  playerId: string;
  level: GoalRowKey;
  /** 渡さなければ読むだけ（スタッフ） */
  onEdit?: (t: GoalEditTarget) => void;
  /** 先月の見直し（「10 月をふり返る ›」）へ */
  onReview?: (which: "week" | "month") => void;
  /** 週の升（過ぎた週）を押したとき。渡さなければ升は押せない */
  onPickWeek?: (monday: string) => void;
  /** 成績表へ移る（名簿の区画だけ） */
  onGrades?: () => void;
}

/** 大きな目標の「あと N 日」の元：期限の月末が今日より前なら null（出さない）。ちょうど今日なら 0 */
export function longInfo(
  ls: ReturnType<typeof longStats>,
  longDue: string | undefined,
  today: string
): { longEnd: string | null; longOver: boolean; longLeft: number | null } {
  const longEnd = ls.span ? ls.span.end : longDue && longDue.length >= 7 ? monthEnd(monthOf(longDue)) : null;
  const longOver = longEnd != null && longEnd < today;
  const longLeft = longEnd == null || longOver ? null : daysUntil(today, longEnd);
  return { longEnd, longOver, longLeft };
}

export default function GoalLevel({ playerId, level, onEdit, onReview, onPickWeek, onGrades }: GoalLevelProps) {
  const d = useGoalData(playerId);
  const { board, team, profile, pg, rows, today, stage, player } = d;
  const readOnly = !onEdit;
  const gradesLink = onGrades && !readOnly ? onGrades : undefined;

  const longRow = rows.find((r) => r.kind === "long")!;
  const midRows = rows.filter((r) => r.kind === "mid");
  const yearRows = rows.filter((r) => r.kind === "year");
  const monthRow = rows.find((r) => r.kind === "month")!;

  const yearActive = yearGoals(pg).length;
  const lastDoneYear = [...rows].reverse().find((r) => r.kind === "year" && r.done)?.key;
  /** 達成した段の次を書く行を出す条件（GoalNest の今の条件） */
  const nextAfter = (r: LadderRow) =>
    r.done &&
    (r.kind === "long" ||
      r.kind === "month" ||
      r.kind === "week" ||
      (r.kind === "year" && yearActive === 0 && r.key === lastDoneYear));

  const noteLine = (r: LadderRow) =>
    r.staffNote ? (
      <div className="gl-note">
        {r.staffNote.by} ・ {new Date(r.staffNote.ts).getMonth() + 1}/{new Date(r.staffNote.ts).getDate()}：
        {r.staffNote.text}
      </div>
    ) : null;

  const gradeLine = (r: LadderRow, hide: boolean) =>
    r.gradeLine && !hide ? (
      gradesLink ? (
        <button type="button" className="gn-grade" onClick={gradesLink}>
          {r.gradeLine}
        </button>
      ) : (
        <div className="gn-grade">{r.gradeLine}</div>
      )
    ) : null;

  /** 開いた中の目標の文（17px・700）＋達成の札・達成の日・スタッフのひとこと・次を書く行 */
  const goalText = (r: LadderRow) => (
    <div className="gn-g">
      <div className="gf-gt">
        {r.done && <span className="gl-badge">達成</span>}
        {r.text}
      </div>
      {r.done && r.doneLabel && <div className="gl-donelabel">{r.doneLabel}</div>}
      {noteLine(r)}
      {nextAfter(r) && onEdit && (
        <button
          type="button"
          className="gl-add"
          onClick={() => onEdit({ kind: "goal", level: r.kind as "long" | "year" | "month" | "week" })}
        >
          {`＋ 次の${r.label}の目標を書く`}
        </button>
      )}
    </div>
  );

  /** 足した段・ほかの今年の目標：小さな見出し＋文。押すとその目標の直すシート（選手だけ） */
  const subGoal = (r: LadderRow, sub: string) => (
    <div className="gn-mid" key={r.key}>
      <div className="gn-sub">{sub}</div>
      {onEdit && r.goal ? (
        <button
          type="button"
          className="gf-mt"
          onClick={() => onEdit({ kind: "goal", level: r.goal!.level, goal: r.goal })}
        >
          {r.done && <span className="gl-badge">達成</span>}
          {r.text}
        </button>
      ) : (
        <div className="gf-mt">
          {r.done && <span className="gl-badge">達成</span>}
          {r.text}
        </div>
      )}
    </div>
  );

  /* ---------- 高校まで ---------- */
  if (level === "long") {
    const longDue = longRow.goal?.due;
    const ls = longStats(profile, stage, player, today, longDue);
    const { longOver } = longInfo(ls, longDue, today);
    const grade = player?.grade ?? null;
    const gradeCells = schoolYearCells(today, stage, grade, longDue);
    const stageName = STAGE_NAME[stage];
    const stageYears = STAGE_GRADES[stage].length;
    const longRating = ls.rating && !ls.rating.inYear ? ls.rating : null;
    // 「中学の 3 年間」と言うのは、時間の線も卒業の月までのときだけ（期限が同じ年度の別の月なら「期限までの N 年」。文と見出しをそろえる）
    const schoolOnly =
      ls.toGraduation && gradeCells.length === stageYears && gradeCells.every((c) => !/^\d{4}$/.test(c.label));
    const items: DataItem[] = [];
    if (longRating)
      items.push({
        l: "評定の合計",
        v: longRating.now,
        u: `→ ${longRating.target}`,
        s: `${longRating.remaining > 0 ? `あと ${longRating.remaining}` : "届いています"}${longRating.until ? ` ・ ${longRating.until}` : ""}`,
        onClick: gradesLink,
      });
    if (ls.firstChoice) items.push({ l: "第 1 志望", v: ls.firstChoice.school, s: ls.firstChoice.statusLabel });
    const midCount = midGoals(pg).length;
    const cells: StripItem[] = gradeCells.map((c) => ({
      key: String(c.year),
      top: c.label,
      sub: c.sub,
      state: c.now ? "on" : !c.past ? "fut" : undefined,
    }));
    return (
      <div className="gf-lv">
        {goalText(longRow)}
        {gradeLine(longRow, !!longRating)}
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
        <Data items={items} />
        {midRows.map((r) => subGoal(r, r.due ? `${r.label} ・ ${r.due}` : r.label))}
        {onEdit && midCount < MAX_MID && (
          <button type="button" className="gl-add" onClick={() => onEdit({ kind: "goal", level: "mid" })}>
            ＋ ここに段を足す
          </button>
        )}
        {gradeCells.length > 0 && (
          <>
            <div className="gn-sl">
              {schoolOnly ? `${stageName}の ${stageYears} 年間` : `期限までの ${gradeCells.length} 年`}
            </div>
            <Strip items={cells} />
          </>
        )}
      </div>
    );
  }

  /* ---------- 今年 ---------- */
  if (level === "year") {
    const yearRow = yearRows[0];
    const otherYears = yearRows.slice(1);
    const ls = longStats(profile, stage, player, today, longRow.goal?.due);
    const yearRating = ls.rating && ls.rating.inYear ? ls.rating : null;
    const ys = yearSpan(today);
    const myGroupIds = player ? new Set(groupsOfPlayer(player, team.team.groups ?? []).map((g) => g.id)) : null;
    const yst = yearMatchStats(
      team.team.matches ?? [],
      playerId,
      today,
      (m) => !m.groupIds?.length || !myGroupIds || m.groupIds.some((id) => myGroupIds.has(id))
    );
    const trail = reviewTrail(pg, today);
    const items: DataItem[] = [];
    if (yearRating)
      items.push({
        l: "評定の合計",
        v: yearRating.now,
        u: `→ ${yearRating.target}`,
        s: `${yearRating.remaining > 0 ? `あと ${yearRating.remaining}` : "届いています"}${yearRating.until ? ` ・ ${yearRating.until}` : ""}`,
        onClick: gradesLink,
      });
    if (yst.lineupMatches > 0)
      items.push({ l: "先発", v: yst.starts, u: `/ ${yst.lineupMatches} 試合`, s: "試合記録から" });
    if (yst.matches > 0) {
      items.push({ l: "得点", v: yst.goals, u: "点" });
      items.push({ l: "アシスト", v: yst.assists });
    }
    // 先頭の今年の目標の期限の月が、今年度の終わりの月と違うときだけ 1 行（達成した目標・空の段には出さない）
    const yd = yearRow?.goal?.due;
    let dueLine: React.ReactNode = null;
    if (yd && yd.length >= 7 && !yearRow.done && !yearRow.empty && monthOf(yd) !== monthOf(schoolYearEnd(today))) {
      const yEnd = monthEnd(monthOf(yd));
      dueLine = (
        <div className="gn-sub">
          期限 {fmtYM(yd)}
          {yEnd > today ? `（あと ${daysUntil(today, yEnd)} 日）` : yEnd === today ? "（今日まで）" : ""}
        </div>
      );
    }
    const monthCells = yearMonthCells(pg, today);
    const cells: StripItem[] = monthCells.map((c) => ({
      key: c.ym,
      top: c.month,
      sub: c.now ? null : <GoalMarkIcon mark={c.mark} size={12} />,
      state: c.now ? "on" : c.unused ? "pre" : c.ym > monthOf(today) ? "fut" : undefined,
    }));
    return (
      <div className="gf-lv">
        {yearRow && goalText(yearRow)}
        {dueLine}
        {yearRow && gradeLine(yearRow, !!yearRating)}
        <Time
          progress={ys.progress}
          caption={`今年度のうち ${Math.round(ys.progress * 100)}% が過ぎた ・ ${fmtYM(ys.end)}まで`}
        />
        <Data items={items} />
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
        {otherYears.map((r) => subGoal(r, r.due ? `今年 ・ ${r.due}` : r.label))}
        {onEdit && yearActive > 0 && yearActive < MAX_YEAR && (
          <button type="button" className="gl-add" onClick={() => onEdit({ kind: "goal", level: "year" })}>
            ＋ 今年の目標を足す
          </button>
        )}
        <div className="gn-sl">今年度の 12 か月</div>
        <Strip items={cells} />
      </div>
    );
  }

  /* ---------- 今月 ---------- */
  const ym = monthOf(today);
  const mst = monthStats(board.notebook, playerId, today);
  const score = monthWeekScore(pg, ym, today);
  const weekCells = weekCellsOf(pg, ym, today);
  const items: DataItem[] = [
    { l: "ノート", v: mst.notes, u: "件" },
    { l: "意識した日", v: mst.focusDays, u: "日" },
  ];
  if (score.total > 0) items.push({ l: "できた週", v: score.done, u: `/ ${score.total}` });
  const cells: StripItem[] = weekCells.map((c) => ({
    key: c.monday,
    top: c.label,
    sub: c.now ? "今週" : <GoalMarkIcon mark={c.mark} />,
    state: c.now ? "on" : !c.past ? "fut" : undefined,
    onClick: c.past && onPickWeek ? () => onPickWeek(c.monday) : undefined,
    ariaLabel: c.past && onPickWeek ? `${c.label} の週を見る` : undefined,
  }));
  const reviewDue = monthReviewDue(pg, today);
  const prevYm = prevMonthOf(ym);
  return (
    <div className="gf-lv">
      {goalText(monthRow)}
      <Data items={items} />
      <div className="gn-sl">
        {Number(ym.slice(5))} 月の {weekCells.length} 週{onPickWeek ? "（押すとその週へ）" : ""}
      </div>
      <Strip items={cells} />
      {reviewDue && onReview && !readOnly && (
        <button type="button" className="gl-link" onClick={() => onReview("month")}>
          {Number(prevYm.slice(5))} 月をふり返る <IconChevronRight />
        </button>
      )}
    </div>
  );
}
