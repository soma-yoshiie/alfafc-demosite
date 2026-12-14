"use client";

import React, { useState } from "react";
import { HubSheet, Seg, SheetDelete, SheetSave } from "../hub/common";
import { DueField } from "./MonthPicker";
import type { MonthPreset } from "./MonthPicker";
import { ExampleChips } from "./goalParts";
import { useGoalData } from "./useGoalData";
import {
  DREAM_EXAMPLES,
  LONG_EXAMPLES,
  MONTH_EXAMPLES,
  WEEK_EXAMPLES,
  WEEK_EXAMPLE_AREAS,
  YEAR_EXAMPLES,
  weekExamplesFor,
} from "@/lib/goalTemplates";
import type { WeekExampleArea } from "@/lib/goalTemplates";
import { addDaysStr, weekStart } from "@/lib/dates";
import {
  LEVEL_LABEL,
  MAX_MID,
  MAX_YEAR,
  defaultLongDue,
  fmtMonthOnly,
  fmtWeekRange,
  longLabelOf,
  midGoals,
  monthEnd,
  monthOf,
  schoolYearEnd,
  yearGoals,
} from "@/lib/goals";
import type { Goal, GoalLevel } from "@/lib/goals";
import type { GoalInput } from "../GoalsProvider";

/**
 * 直すシート（goal-tab §4-4。もとは goals.md §2-3・goals-nest.md §4-1：白い面に載せ、期限は月を選ぶ部品）。
 * 今のプロフィールの編集と同じ HubSheet。上から：「続ける｜変える｜達成した」（今ある続けている目標のときだけ）→ 目標（文）→
 * （今週）もし〜なら〜する → 例のチップ（今週は「ほかの例」も）→ 期限（大きな目標は、その下に段の名前）→「決める」。
 * 夢は進路の将来の目標を直す。保存の分かれ方（続ける＝上書き・変える・達成した）は変えていない。
 */

export type GoalEditTarget = { kind: "dream" } | { kind: "goal"; level: GoalLevel; goal?: Goal };

type Mode = "keep" | "change" | "done";

const BAD_END = /優勝|勝つ|合格|選ばれる/;

function dueParts(due: string | undefined, fallbackY: number, fallbackM: number): [number, number] {
  const m = /^(\d{4})-(\d{2})/.exec(due ?? "");
  return m ? [Number(m[1]), Number(m[2])] : [fallbackY, fallbackM];
}

export default function GoalEditSheet({
  playerId,
  target,
  onClose,
}: {
  playerId: string;
  target: GoalEditTarget;
  onClose: () => void;
}) {
  const { board, goals, profile, pg, stage, today, player } = useGoalData(playerId);
  const isDream = target.kind === "dream";
  const level: GoalLevel = target.kind === "goal" ? target.level : "long";
  const goal = target.kind === "goal" ? target.goal : undefined;
  const existing = !!goal;

  const curDream = (profile.career.futureGoal ?? "").trim();
  const [text, setText] = useState(isDream ? curDream : goal?.text ?? "");
  const [nextText, setNextText] = useState("");
  const [ifThen, setIfThen] = useState(goal?.ifThen ?? "");
  const [mode, setMode] = useState<Mode>("keep");
  const [label, setLabel] = useState(longLabelOf(pg, stage));

  const [ty, tm] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  // 期限の既定：大きな目標＝今の学校を卒業する年の 3 月、今年＝今の年度の終わり、足した段＝1 年後の同じ月
  const [fbY, fbM] =
    level === "long"
      ? defaultLongDue(today, stage, player?.grade)
      : level === "year"
        ? [Number(schoolYearEnd(today).slice(0, 4)), 3]
        : [ty + 1, tm];
  const [dueY0, dueM0] = dueParts(goal?.due, fbY, fbM);
  const [dueY, setDueY] = useState(dueY0);
  const [dueM, setDueM] = useState(dueM0);

  const period =
    goal?.period ?? (level === "week" ? weekStart(today) : level === "month" ? monthOf(today) : undefined);
  const periodic = level === "week" || level === "month";
  const dueStr = periodic
    ? level === "week"
      ? addDaysStr(period!, 6)
      : monthEnd(period!)
    : `${dueY}-${String(dueM).padStart(2, "0")}-${String(new Date(dueY, dueM, 0).getDate()).padStart(2, "0")}`;

  // 候補：N か月後の月末
  const afterMonths = (n: number) => {
    const t = ty * 12 + (tm - 1) + n;
    return monthEnd(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`);
  };
  const fmtDue = (v: string) => `${Number(v.slice(0, 4))} 年 ${Number(v.slice(5, 7))} 月`;
  const presets: MonthPreset[] =
    level === "long"
      ? [
          { label: `卒業（${fmtDue(monthEnd(`${fbY}-${String(fbM).padStart(2, "0")}`))}）`, value: monthEnd(`${fbY}-${String(fbM).padStart(2, "0")}`) },
          { label: "1 年後", value: afterMonths(12) },
        ]
      : level === "year"
        ? [{ label: "今年度の終わり", value: schoolYearEnd(today) }]
        : [
            { label: "半年後", value: afterMonths(6) },
            { label: "1 年後", value: afterMonths(12) },
          ];

  const [moreOpen, setMoreOpen] = useState(false);
  const [area, setArea] = useState<WeekExampleArea>("attack");

  const baseLabel = isDream
    ? "夢"
    : level === "long"
      ? longLabelOf(pg, stage)
      : level === "mid"
        ? "そのため"
        : LEVEL_LABEL[level];
  const title = isDream
    ? curDream
      ? "夢を直す"
      : "夢を書く"
    : `${baseLabel}の目標${existing ? "を直す" : "を決める"}`;

  const orderForNew = (): number => {
    if (level === "mid") return Math.max(-1, ...midGoals(pg).map((g) => g.order)) + 1;
    if (level === "year") return Math.max(-1, ...yearGoals(pg).map((g) => g.order)) + 1;
    return 0;
  };

  // fresh＝「達成した」の次の目標。前の目標の「もし〜なら」は引き継がない（欄を出していないので、見えないまま付くのを避ける）
  const build = (t: string, withId?: string, fresh = false): GoalInput => ({
    ...(withId ? { id: withId } : {}),
    level,
    order: goal?.order ?? orderForNew(),
    text: t,
    due: dueStr,
    period,
    ifThen: level === "week" && !fresh && ifThen.trim() ? ifThen.trim() : undefined,
    // 達成した目標を何も変えずに保存しても、続けている目標に戻さない（新しい目標は常に続けている）
    status: withId && goal ? goal.status : "active",
  });

  const warn = (m: string) => board.toast(m);

  const save = () => {
    const t = text.trim();
    if (isDream) {
      if (!t) return warn("夢の文を入れてください");
      goals.setDream(playerId, t);
      return onClose();
    }
    // 段の名前は、目標の保存が通るときだけ一緒に保存する（文が空で止まったときに名前だけ変わらないように）
    const saveLabel = () => {
      if (level === "long" && label.trim() !== longLabelOf(pg, stage)) goals.setLongLabel(playerId, label);
    };
    if (!goal) {
      if (!t) return warn("目標の文を入れてください");
      if (level === "year" && yearGoals(pg).length >= MAX_YEAR) return warn("今年の目標は 3 つまでです");
      if (level === "mid" && midGoals(pg).length >= MAX_MID) return warn("段は 3 つまで足せます");
      saveLabel();
      goals.setGoal(playerId, build(t));
      return onClose();
    }
    if (mode === "done") {
      const n = nextText.trim();
      saveLabel();
      goals.completeGoal(playerId, goal.id, n ? build(n, undefined, true) : undefined);
      return onClose();
    }
    if (!t) return warn("目標の文を入れてください");
    saveLabel();
    if (mode === "change") goals.changeGoal(playerId, goal.id, build(t));
    else goals.setGoal(playerId, { ...goal, ...build(t, goal.id) });
    onClose();
  };

  const canDelete =
    !!goal && (level === "mid" || (level === "year" && yearGoals(pg).findIndex((g) => g.id === goal.id) > 0));
  const del = () => {
    if (goal && window.confirm("この目標を消しますか？（元に戻せません）")) {
      goals.removeGoal(playerId, goal.id);
      onClose();
    }
  };

  const examples = isDream
    ? DREAM_EXAMPLES
    : level === "week"
      ? weekExamplesFor(player?.position)
      : level === "month"
        ? MONTH_EXAMPLES
        : level === "year"
          ? YEAR_EXAMPLES
          : level === "long"
            ? LONG_EXAMPLES
            : [];

  const showSeg = existing && !isDream && goal!.status === "active";
  const doneMode = showSeg && mode === "done";
  const bad = periodic && BAD_END.test(text);
  const putExample = (x: string) => (doneMode ? setNextText(x) : setText(x));
  const chips = (
    <>
      <ExampleChips items={examples} onPick={putExample} />
      {level === "week" && !isDream && (
        <>
          <button
            type="button"
            className="gn-sheetmore"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
          >
            ほかの例
          </button>
          {moreOpen && (
            <div className="gn-sheetex">
              <Seg<WeekExampleArea>
                ariaLabel="例の分野"
                value={area}
                onChange={(v) => v && setArea(v)}
                options={WEEK_EXAMPLE_AREAS.map((a) => ({ value: a.key, label: a.label }))}
              />
              {WEEK_EXAMPLES[area].map((x) => (
                <button
                  key={x}
                  type="button"
                  className="gn-sheetexrow"
                  onClick={() => {
                    putExample(x);
                    setMoreOpen(false);
                  }}
                >
                  {x}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );

  return (
    <HubSheet title={title} onClose={onClose}>
      {showSeg && (
        <div className="gn-sheetcard">
          <Seg<Mode>
            ariaLabel="この目標をどうするか"
            value={mode}
            onChange={(v) => v && setMode(v)}
            options={[
              { value: "keep", label: "続ける" },
              { value: "change", label: "変える" },
              { value: "done", label: "達成した" },
            ]}
          />
        </div>
      )}
      <div className="gn-sheetcard">
        {isDream ? (
          <>
            <textarea
              className="gn-sheetta"
              aria-label="夢"
              rows={3}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="gn-sheethint">進路の『将来の目標』と同じものです</div>
          </>
        ) : doneMode ? (
          <>
            <div className="gn-sheethint first">次の目標（任意）</div>
            <textarea
              className="gn-sheetta"
              aria-label="次の目標"
              rows={2}
              value={nextText}
              onChange={(e) => setNextText(e.target.value)}
            />
          </>
        ) : (
          <>
            <textarea
              className="gn-sheetta"
              aria-label="目標"
              rows={2}
              value={text}
              placeholder={periodic ? "例）受ける前に首を振る" : undefined}
              onChange={(e) => setText(e.target.value)}
            />
            {bad && <div className="gn-sheethint">そのために今週やることは？</div>}
          </>
        )}
        {!isDream && level === "week" && !doneMode && (
          <div className="gn-sheetlab">
            <label htmlFor="gn-if">もし〜なら〜する（任意）</label>
            <input
              id="gn-if"
              className="gn-sheetin"
              aria-label="もし〜なら〜する"
              value={ifThen}
              onChange={(e) => setIfThen(e.target.value)}
            />
          </div>
        )}
        {!isDream && periodic && (
          <div className="gn-sheethint">
            期限：{level === "week" ? fmtWeekRange(period!) : fmtMonthOnly(period!)}（自動）
          </div>
        )}
        {chips}
      </div>
      {!isDream && !periodic && (
        <div className="gn-sheetcard flush">
          <DueField
            value={dueStr}
            onChange={(v) => {
              setDueY(Number(v.slice(0, 4)));
              setDueM(Number(v.slice(5, 7)));
            }}
            presets={presets}
            minYear={ty - 1}
            maxYear={ty + 12}
            today={today}
          />
          {level === "long" && (
            <div className="gn-sheetlab in">
              <label htmlFor="gn-label">段の名前</label>
              <input
                id="gn-label"
                className="gn-sheetin"
                aria-label="段の名前"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="高校"
              />
            </div>
          )}
        </div>
      )}
      <SheetSave onClick={save} label="決める" />
      {canDelete && <SheetDelete onClick={del} label="この目標を消す" />}
    </HubSheet>
  );
}
