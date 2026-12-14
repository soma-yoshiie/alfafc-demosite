"use client";

import React, { useState } from "react";
import { useGoalData } from "./useGoalData";
import { ExampleChips, GoalMarkIcon, ReviewButtons } from "./goalParts";
import { MONTH_EXAMPLES, weekExamplesFor } from "@/lib/goalTemplates";
import { NOTE_KIND_LABEL } from "@/lib/types";
import { addDaysStr, weekStart } from "@/lib/dates";
import {
  achievementAvg,
  bandGoalFor,
  monthGoalOf,
  dayMarkCounts,
  fmtMonthOnly,
  fmtWeekRange,
  markOf,
  monthEnd,
  monthGoalFor,
  monthOf,
  monthStats,
  noteFocus,
  prevMonthGoal,
  prevWeekGoal,
  weekDays,
  weekGoalFor,
  weekGoalOf,
  weekdayOf,
  weeksOverlappingMonth,
} from "@/lib/goals";
import type { Goal, GoalReview } from "@/lib/goals";

/**
 * 週と月の見直し（goal-tab §4-2。もとは goals.md §2-4）。見直しの帯・「今週の目標を決める」・「10 月をふり返る ›」で開く、目標の画面の中の次の画面。
 * 週：対象はちょうど先週の目標（無ければその面は出さない）。「どうだった？」（押すとすぐ保存）→ 今週がまだ無ければ続ける｜変える・例のチップ・「決める」「あとで」、
 * 今週がもうあれば 1 行「今週：…（決めてあります）」と「終える」だけ。月は今のまま（言葉だけ「手ごたえ」）。
 * 急かす表示・罰・連続の記録は作らない。押さなくても先へ進める。
 * 呼ぶ側は、対象の週（月）が替わる時に key で作り直す（開いた時点で対象を固定する askId のため）。
 */

export default function WeekReview({
  playerId,
  which,
  onDone,
}: {
  playerId: string;
  which: "week" | "month";
  /** 「決める」「終える」「あとで」の後。finished＝決める・終えるを押した（呼ぶ側が、先月の見直しがまだなら月の見直しへ続ける） */
  onDone: (finished: boolean) => void;
}) {
  const { board, goals, pg, today, player } = useGoalData(playerId);
  const week = which === "week";
  const noun = week ? "週" : "月";
  const ym = monthOf(today);
  const mon = weekStart(today);

  const current = week ? weekGoalFor(pg, today) : monthGoalFor(pg, ym);
  // 今週がもうある（続けている物か、達成した物）か。2 つ目の今週の目標ができないように、active だけの current とは別に見る
  // 月は monthGoalOf（続けている物を先に、無ければ達成した物）。goal-tab R-13
  const have = week ? bandGoalFor(pg, today) : monthGoalOf(pg, ym);
  const prev = week ? prevWeekGoal(pg, today) : prevMonthGoal(pg, ym);
  // 見直しを聞く対象：週＝ちょうど先週の目標（見直し済みでも出す。選んだ状態で）／月＝開いた時点でまだ見直していない前の月の目標。開いた時点で固定する（押した後もカードは残す）
  const [askId] = useState<string | null>(() => {
    if (week) return weekGoalOf(pg, addDaysStr(mon, -7))?.id ?? null;
    return prev && !prev.review ? prev.id : null;
  });
  const asked: Goal | undefined = askId ? pg.goals.find((g) => g.id === askId) : undefined;

  const [choice, setChoice] = useState<"keep" | "change">("keep");
  const [text, setText] = useState(current?.text ?? prev?.text ?? "");
  const [ifThen, setIfThen] = useState(current?.ifThen ?? (week ? prev?.ifThen ?? "" : ""));
  const monthLine = week ? monthGoalFor(pg, ym) : undefined;

  // 前の週（月）でなければ、期間で出す（数週間あいたとき）
  const prevMonth = addDaysStr(`${ym}-01`, -1).slice(0, 7);
  const askedHead = !asked?.period
    ? `${week ? "先週" : "先月"}の目標`
    : week
      ? asked.period === addDaysStr(mon, -7)
        ? "先週の目標"
        : `${fmtWeekRange(asked.period)} の週の目標`
      : asked.period === prevMonth
        ? "先月の目標"
        : `${fmtMonthOnly(asked.period)}の目標`;

  // 見直す期間の記録（週＝7 日の棒と今日意識したこと、月＝その月の週の行と数字 3 つ）。数字は今ある記録から計算する
  const askedMonday = asked ? (asked.period ?? addDaysStr(mon, -7)) : null;
  const askedYm = asked ? (asked.period ?? prevMonth) : null;
  const record = (() => {
    if (!asked) return null;
    if (week && askedMonday) {
      const days = weekDays(board.notebook, playerId, askedMonday);
      const ns = days.flatMap((d) => d.notes);
      const avg = achievementAvg(ns);
      const mc = dayMarkCounts(pg, askedMonday);
      const markLine = [
        mc.done > 0 ? `できた ${mc.done} 日` : "",
        mc.half > 0 ? `半分 ${mc.half} 日` : "",
        mc.notyet > 0 ? `まだ ${mc.notyet} 日` : "",
      ]
        .filter(Boolean)
        .join(" ・ ");
      const rows = days.flatMap((d) =>
        d.notes
          .filter((n) => n.kind !== "free" && noteFocus(n))
          .map((n) => ({ d, n }))
      );
      return (
        <div className="gn-rec">
          <div className="gn-bars" aria-label="先週の練習ノートの手ごたえ">
            {days.map((d) => (
              <div key={d.date} className="gn-bar">
                <span className="gn-bv">{typeof d.achievement === "number" ? d.achievement : ""}</span>
                <div className="gn-bt">
                  {typeof d.achievement === "number" ? (
                    <i style={{ height: `${Math.max(4, Math.round(d.achievement * 0.72))}px` }} />
                  ) : d.written ? (
                    <b className="dot" />
                  ) : (
                    <u />
                  )}
                </div>
                <span className="gn-bl">{d.label}</span>
              </div>
            ))}
          </div>
          <div className="gn-sub">
            ノート {ns.length} 件{avg != null ? ` ・ 手ごたえの平均 ${avg}%` : ""}
          </div>
          {markLine && <div className="gn-sub">{markLine}</div>}
          {rows.length > 0 && (
            <>
              <div className="gn-sl">今日意識したこと</div>
              <div className="gn-rrows">
                {rows.slice(0, 3).map(({ d, n }) => (
                  <div key={n.id} className="gn-rrow">
                    <span className="gn-rk">
                      {weekdayOf(d.date)}・{NOTE_KIND_LABEL[n.kind].replace(/ノート$/, "")}
                    </span>
                    <span className="gn-rt">{noteFocus(n)}</span>
                    {n.kind === "practice" && typeof n.achievement === "number" && <b className="gn-ra">{n.achievement}%</b>}
                  </div>
                ))}
                {rows.length > 3 && <div className="gn-sub">ほか {rows.length - 3} 件</div>}
              </div>
            </>
          )}
        </div>
      );
    }
    if (!week && askedYm) {
      const st = monthStats(board.notebook, playerId, `${askedYm}-01`);
      const mondays = weeksOverlappingMonth(askedYm);
      const items: [string, string, string?][] = [
        ["ノート", String(st.notes), "件"],
        ["意識した日", String(st.focusDays), "日"],
      ];
      if (st.achievement != null) items.push(["手ごたえの平均", String(st.achievement), "%"]);
      return (
        <div className="gn-rec">
          <div className="gn-rrows flat">
            {mondays.map((m) => {
              const g = weekGoalOf(pg, m);
              return (
                <div key={m} className="gn-rrow">
                  <span className="gn-rk">
                    {Number(m.slice(5, 7))}/{Number(m.slice(8, 10))}
                  </span>
                  <span className={`gn-rt${g ? "" : " none"}`}>{g ? g.text : "目標なし"}</span>
                  <GoalMarkIcon mark={markOf(g, m < mon)} />
                </div>
              );
            })}
          </div>
          <div className="gn-data">
            {items.map(([l, v, u]) => (
              <div key={l} className="gn-d">
                <div className="gn-dl">{l}</div>
                <div className="gn-dv">
                  <span className="gn-num">{v}</span>
                  <span className="gn-unit">{u}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }
    return null;
  })();

  const review = (v: GoalReview) => {
    if (!asked) return;
    goals.setReview(playerId, asked.id, asked.review === v ? null : v);
  };

  const decide = () => {
    const t = text.trim();
    if (!t) return board.toast(`${week ? "今週" : "今月"}の目標の文を入れてください`);
    const period = week ? mon : ym;
    goals.setGoal(playerId, {
      ...(current ? { id: current.id } : {}),
      level: week ? "week" : "month",
      order: 0,
      text: t,
      due: week ? addDaysStr(mon, 6) : monthEnd(ym),
      period,
      ifThen: week && ifThen.trim() ? ifThen.trim() : undefined,
      status: "active",
    });
    onDone(true);
  };

  return (
    <div className="greview">
      {asked && (
        <div className="gn-card gn-rv">
          <div className="gn-sl first">
            {askedHead}
            {askedMonday && week ? ` ・ ${fmtWeekRange(askedMonday)}` : askedYm && !week ? ` ・ ${fmtMonthOnly(askedYm)}` : ""}
          </div>
          <div className="gn-rtext">{asked.text}</div>
          {record}
        </div>
      )}
      {asked && (
        <div className="gn-card gn-rv">
          <div className="gn-sl first">どうだった？</div>
          <ReviewButtons
            value={asked.review}
            onPick={review}
            ariaLabel={`${week ? "先週" : "先月"}の目標の見直し`}
          />
          <div className="gn-sub">押さなくても先へ進めます</div>
        </div>
      )}
      {have ? (
        <div className="gn-card gn-rv">
          <div className="gn-sl first">{week ? "今週" : "今月"}の目標</div>
          <div className="gn-rtext">
            {have.text}
            <span className="gn-rdone">（決めてあります）</span>
          </div>
          <div className="gn-qbtns">
            <button type="button" className="st-btn" onClick={() => onDone(true)}>
              終える
            </button>
          </div>
        </div>
      ) : (
        <div className="gn-card gn-rv">
          <div className="gn-sl first">{week ? "今週" : "今月"}の目標</div>
          {monthLine && <div className="gn-sub gn-rmonth">今月：{monthLine.text}</div>}
          {prev && !current && (
            <div className="phubseg" role="radiogroup" aria-label={`今${noun}の目標をどうするか`}>
              {(
                [
                  ["keep", "続ける"],
                  ["change", "変える"],
                ] as const
              ).map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={choice === v}
                  className={choice === v ? "on" : ""}
                  onClick={() => {
                    setChoice(v);
                    if (v === "keep" && prev) {
                      setText(prev.text);
                      setIfThen(week ? prev.ifThen ?? "" : "");
                    }
                  }}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
          <textarea
            className="gn-qin light"
            aria-label={`今${noun}の目標`}
            rows={2}
            value={text}
            placeholder="例）受ける前に首を振る"
            onChange={(e) => setText(e.target.value)}
          />
          {week && (
            <>
              <label className="gn-ql" htmlFor="greview-if">
                もし〜なら〜する（任意）
              </label>
              <input
                id="greview-if"
                className="gn-qin light one"
                aria-label="もし〜なら〜する"
                value={ifThen}
                onChange={(e) => setIfThen(e.target.value)}
              />
            </>
          )}
          <ExampleChips
            items={week ? weekExamplesFor(player?.position) : MONTH_EXAMPLES}
            onPick={(x) => {
              setText(x);
              setChoice("change");
            }}
          />
          <div className="gn-qbtns">
            <button type="button" className="st-btn" onClick={decide}>
              決める
            </button>
            <button type="button" className="gn-later" onClick={() => onDone(false)}>
              あとで
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
