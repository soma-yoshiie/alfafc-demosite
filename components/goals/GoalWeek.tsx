"use client";

import React, { useMemo, useState } from "react";
import { IconChevronLeft, IconChevronRight } from "../icons";
import { GoalMarkIcon, ReviewButtons, Strip, goalMarkLabel } from "./goalParts";
import type { StripItem } from "./goalParts";
import { useGoalData } from "./useGoalData";
import { NOTE_KIND_LABEL } from "@/lib/types";
import { addDaysStr } from "@/lib/dates";
import {
  achievementAvg,
  dayMarkCounts,
  fmtDayWd,
  fmtWeekRange,
  markOf,
  monthOf,
  noteFocus,
  weekCellsOf,
  weekDays,
  weekGoalOf,
  weekMonthOf,
} from "@/lib/goals";
import type { FreeNote, NotebookEntry } from "@/lib/types";
import type { GoalReview } from "@/lib/goals";

/**
 * 過去の週（goal-tab §4-3。もとは今週のノート WeekLog）。額縁の今月の升・見直しの帯から開く、目標の画面の中の画面。
 * 白い面 1：頭（札・期間・見直しの印）→ 目標の文 → 「この週はどうだった？」→ 7 つの丸と数字 → 書いたノートの行 → スタッフのひとこと。
 * 白い面 2：「11 月の 4 週」と升（見ている週は青のベタ。‹ › で月を替える）。
 * 「‹ 今週へ」の行は呼ぶ側（GoalBoard）が上に置く。読むだけ（readOnly＝スタッフ）は 3 つのボタンなし・ノートの行は押せない。
 * 呼ぶ側は、見ている週（monday）が替わる時に key で作り直す（見直しのボタンを開いた状態を週ごとに持つため）。
 */

export interface GoalWeekProps {
  playerId: string;
  /** 見ている週の月曜 */
  monday: string;
  readOnly?: boolean;
  /** 升を押した（過ぎた週へ） */
  onPickWeek: (monday: string) => void;
  /** 今週の升を押した（最初の画面へ） */
  onToday: () => void;
  /** ノートの行を押した（本人だけ） */
  onOpenNote?: (noteId: string) => void;
}

export default function GoalWeek({ playerId, monday, readOnly, onPickWeek, onToday, onOpenNote }: GoalWeekProps) {
  const { board, goals, pg, today, monday: thisMonday } = useGoalData(playerId);
  const goal = weekGoalOf(pg, monday);
  const days = useMemo(() => weekDays(board.notebook, playerId, monday), [board.notebook, playerId, monday]);
  const over = monday < thisMonday;
  const mark = markOf(goal, over);
  const [open, setOpen] = useState(!goal?.review);
  const [ym, setYm] = useState(weekMonthOf(monday));

  const lastMonday = addDaysStr(thisMonday, -7);
  const pill = monday === thisMonday ? "今週" : monday === lastMonday ? "先週" : "";
  const counts = dayMarkCounts(pg, monday);
  const markLine = [
    counts.done > 0 ? `できた ${counts.done} 日` : "",
    counts.half > 0 ? `半分 ${counts.half} 日` : "",
    counts.notyet > 0 ? `まだ ${counts.notyet} 日` : "",
  ]
    .filter(Boolean)
    .join(" ・ ");
  const written = days.filter((d) => d.written).length;
  const avg = achievementAvg(days.flatMap((d) => d.notes));
  // note-free §4: 自由ノートには「今日意識したこと」の欄が無いので、この一覧には出さない
  const rows = days.flatMap((d) =>
    d.notes.filter((n): n is Exclude<NotebookEntry, FreeNote> => n.kind !== "free").map((n) => ({ d, n }))
  );
  const staffNotes = goal ? pg.staffNotes.filter((n) => n.goalId === goal.id).sort((a, b) => a.ts - b.ts) : [];

  const review = (v: GoalReview) => {
    if (!goal) return;
    goals.setReview(playerId, goal.id, goal.review === v ? null : v);
  };

  // 升の月の範囲：いちばん古い週の目標の月から今月まで
  const nowYm = monthOf(today);
  const firstYm = useMemo(() => {
    const ps = pg.goals.filter((g) => g.level === "week" && g.period).map((g) => weekMonthOf(g.period!));
    return ps.length > 0 ? ps.reduce((a, b) => (a < b ? a : b)) : nowYm;
  }, [pg.goals, nowYm]);
  const stepMonth = (dir: -1 | 1) => {
    const [y, m] = ym.split("-").map(Number);
    const t = y * 12 + (m - 1) + dir;
    setYm(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`);
  };
  const cells = weekCellsOf(pg, ym, today);
  const strip: StripItem[] = cells.map((c) => {
    const viewing = c.monday === monday;
    if (viewing) return { key: c.monday, top: c.label, sub: "見ている", state: "on" };
    if (c.now) return { key: c.monday, top: c.label, sub: "今週", onClick: onToday, ariaLabel: `${c.label} 今週へ` };
    if (c.past) {
      return {
        key: c.monday,
        top: c.label,
        sub: <GoalMarkIcon mark={c.mark} />,
        onClick: () => onPickWeek(c.monday),
        ariaLabel: `${c.label} の週を見る`,
      };
    }
    return { key: c.monday, top: c.label, state: "fut" };
  });

  const markName = goalMarkLabel(mark === "none" ? null : mark);

  return (
    <div className="gw">
      <section className="gn-card gw-card" aria-label="この週">
        <div className="gw-h">
          {pill && <span className="gn-pill">{pill}</span>}
          <span className="gw-range">{fmtWeekRange(monday)}</span>
          {goal && over && (
            <span className="gw-state">
              {goal.review ? (
                readOnly ? (
                  <span className="gw-stateb static">
                    <GoalMarkIcon mark={mark} size={20} />
                    <b>{markName}</b>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="gw-stateb"
                    aria-expanded={open}
                    aria-label={`見直し：${markName}。押すと付け直せます`}
                    onClick={() => setOpen((v) => !v)}
                  >
                    <GoalMarkIcon mark={mark} size={20} />
                    <b>{markName}</b>
                  </button>
                )
              ) : goal.status === "done" ? (
                <span className="gw-stateb static">
                  <GoalMarkIcon mark="done" size={20} />
                  <b>達成した</b>
                </span>
              ) : (
                <span className="gw-none">まだふり返っていません</span>
              )}
            </span>
          )}
        </div>

        {goal ? (
          <>
            <div className="gw-goal">{goal.text}</div>
            {goal.ifThen && <div className="gw-if">もし {goal.ifThen}</div>}
          </>
        ) : (
          <div className="gw-goal none">この週の目標はありません</div>
        )}

        {goal && !readOnly && over && open && (
          <div className="gw-rv">
            <div className="gn-sl">この週はどうだった？</div>
            <ReviewButtons value={goal.review} onPick={review} ariaLabel="この週の目標の見直し" />
          </div>
        )}

        <div className="gl-days gw-days" aria-label="この週のノート">
          {days.map((d) => (
            <div key={d.date} className={`gl-day${d.written ? " on" : ""}${d.date === today ? " today" : ""}`}>
              <span className="gl-daydot" />
              <span className="gl-daywd">{d.label}</span>
            </div>
          ))}
        </div>
        <div className="gw-sum">
          書いた日 <b>{written}</b> / 7 日{avg != null && <> ・ 手ごたえの平均 <b>{avg}</b>%</>}
        </div>
        {markLine && <div className="gw-sum2">今日の 3 択：{markLine}</div>}

        <div className="gw-sl">{rows.length > 0 ? `書いたノート ${rows.length} 件` : "この週のノートはありません"}</div>
        {rows.length > 0 && (
          <div className="gw-rows">
            {rows.map(({ d, n }) => {
              const focus = noteFocus(n);
              const ach = n.kind === "practice" && typeof n.achievement === "number" ? n.achievement : undefined;
              const body = (
                <>
                  <span className="gw-rd">{fmtDayWd(d.date).replace("（", " ").replace("）", "")}</span>
                  <span className="gw-rt">
                    <span className="gw-rx">{focus ? focus : <span className="gw-none">（意識したことの記入なし）</span>}</span>
                    <span className="gw-rk">{NOTE_KIND_LABEL[n.kind].replace(/ノート$/, "")}</span>
                  </span>
                  {ach != null && <span className="gw-ra">{ach}%</span>}
                </>
              );
              return !readOnly && onOpenNote ? (
                <button key={n.id} type="button" className="gw-row" onClick={() => onOpenNote(n.id)}>
                  {body}
                </button>
              ) : (
                <div key={n.id} className="gw-row">
                  {body}
                </div>
              );
            })}
          </div>
        )}

        {staffNotes.length > 0 && (
          <div className="gw-staff">
            <div className="gw-sl">スタッフのひとこと</div>
            {staffNotes.map((n) => (
              <div key={n.id}>
                <div className="gw-staffx">{n.text}</div>
                <div className="gw-staffby">{n.by}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="gn-card gw-card" aria-label="月の週">
        <div className="gw-mh">
          <div className="gn-sl first">
            {Number(ym.slice(5))} 月の {cells.length} 週
          </div>
          <div className="gw-nav">
            <button type="button" aria-label="前の月" disabled={ym <= firstYm} onClick={() => stepMonth(-1)}>
              <IconChevronLeft aria-hidden="true" />
            </button>
            <button type="button" aria-label="次の月" disabled={ym >= nowYm} onClick={() => stepMonth(1)}>
              <IconChevronRight aria-hidden="true" />
            </button>
          </div>
        </div>
        <Strip items={strip} />
      </section>
    </div>
  );
}
