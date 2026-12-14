"use client";

import React, { useState } from "react";
import { E } from "../Emoji";
import { useBoard } from "../BoardProvider";
import { IconChevronRight } from "../icons";
import { useGoals } from "../GoalsProvider";
import GoalEditSheet from "./GoalEditSheet";
import { addDaysStr, localDateStr, weekStart } from "@/lib/dates";
import { bandGoalFor, fmtMonthOnly, fmtWeekRange, monthGoalOf, monthOf, weekDays, weekMonthOf } from "@/lib/goals";

/**
 * ノートの今週の目標の帯（specs/goals.md §4-2。goal-tab §2-5 で「その場で開く面」になった）。
 * 練習・試合・自主練の作成フォームのいちばん上と、詳細の上に置く。そのノートの日が入る週の目標を 1 行で見せ、
 * 押すと帯のすぐ下に小さな面が開く（もう一度押すと閉じる。画面は移らない）。面の中：その週の目標の文・「もし …」・
 * 7 つの丸・「今月：…」。tabLink が true の時（本人が新しく書く時／本人が自分のノートの詳細を見る時）だけ、
 * 面の下に「目標タブで開く ›」（押すとタブへ）。既にあるノートを直している時・スタッフが見ている時は出さない。
 * その週の目標が無いときは、ノートの日が今週で、見ているのが選手本人のときだけ「今週の目標を決める」
 * （押すとその場で直すシート＝今週の新しい目標）。それ以外は何も出さない。
 */
export default function GoalBand({
  playerId,
  date,
  viewer = "player",
  tabLink = false,
}: {
  playerId: string;
  date: string;
  viewer?: "staff" | "player";
  /** 面の下に「目標タブで開く ›」を出すか（本人が新しく書く時・本人が自分のノートの詳細を見る時だけ true） */
  tabLink?: boolean;
}) {
  const goals = useGoals();
  const board = useBoard();
  const [open, setOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const pg = goals.get(playerId);
  const thisMon = weekStart(localDateStr());
  const mon = weekStart(date);
  const g = bandGoalFor(pg, date);

  if (!g) {
    if (mon !== thisMon || viewer === "staff") return null;
    return (
      <>
        <button type="button" className="goalband" onClick={() => setDeciding(true)}>
          <span className="goalband-ic">
            <E n="target" />
          </span>
          <span className="goalband-tx">
            <span className="goalband-decide">今週の目標を決める</span>
          </span>
          <IconChevronRight className="goalband-chev" width={20} height={20} aria-hidden="true" />
        </button>
        {deciding && <GoalEditSheet playerId={playerId} target={{ kind: "goal", level: "week" }} onClose={() => setDeciding(false)} />}
      </>
    );
  }

  const label =
    mon === thisMon
      ? "今週の目標"
      : mon === addDaysStr(thisMon, -7)
        ? `先週の目標 ・ ${fmtWeekRange(mon)}`
        : `${fmtWeekRange(mon)} の週の目標`;
  const today = localDateStr();
  const days = weekDays(board.notebook, playerId, mon);
  const ym = weekMonthOf(mon);
  const mg = monthGoalOf(pg, ym);
  return (
    <div className="goalband-wrap">
      <button type="button" className="goalband" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="goalband-ic">
          <E n="target" />
        </span>
        <span className="goalband-tx">
          <span className="goalband-lb">{label}</span>
          <span className="goalband-t">{g.text}</span>
        </span>
        <IconChevronRight className={`goalband-chev${open ? " open" : ""}`} width={20} height={20} aria-hidden="true" />
      </button>
      {open && (
        <div className="goalband-face">
          <div className="goalband-ft">{g.text}</div>
          {g.ifThen && <div className="goalband-fif">もし {g.ifThen}</div>}
          <div className="gl-days" aria-label="その週のノート">
            {days.map((d) => (
              <div key={d.date} className={`gl-day${d.written ? " on" : ""}${d.date === today ? " today" : ""}`}>
                <span className="gl-daydot" />
                <span className="gl-daywd">{d.label}</span>
              </div>
            ))}
          </div>
          {mg && (
            <div className="goalband-fm">
              {ym === monthOf(today) ? "今月" : fmtMonthOnly(ym)}：{mg.text}
            </div>
          )}
          {tabLink && (
            <button type="button" className="gl-link" onClick={() => goals.openGoals(playerId)}>
              目標タブで開く <IconChevronRight aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
