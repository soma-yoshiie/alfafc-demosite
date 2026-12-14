/**
 * デモの目標（goals §1-2）。佐藤 蒼空（p08）だけ。日付は今日から計算する（今週の月曜・先週の月曜・今月・今の年度の終わり）。
 * 夢は進路の将来の目標（sampleProfiles の p08）をそのまま出すので、ここには持たない。
 * 投入は GoalsProvider の初回マウントだけ（保存が空・マーカー無し・名簿に p08 がいるとき）
 */

import type { Goal, GoalDay, GoalNote, PlayerGoals } from "./goals";
import { monthEnd, monthOf, prevMonthOf, schoolYearEnd } from "./goals";
import type { GoalReview } from "./goals";
import { addDaysStr, localDateStr, weekStart } from "./dates";

export function sampleGoals(): Record<string, PlayerGoals> {
  const today = localDateStr();
  const now = Date.now();
  const mon = weekStart(today);
  const prevMon = addDaysStr(mon, -7);
  const ym = monthOf(today);
  const mk = (g: Partial<Goal> & Pick<Goal, "id" | "level" | "text">): Goal => ({
    order: 0,
    status: "active",
    createdAt: now,
    updatedAt: now,
    updatedBy: "player",
    ...g,
  });
  const goals: Goal[] = [
    mk({ id: "goal_p08_long", level: "long", text: "サッカーの強い高校に合格する", due: "2028-03-31" }),
    mk({ id: "goal_p08_year", level: "year", text: "A チームで全試合に先発する", due: schoolYearEnd(today) }),
    mk({ id: "goal_p08_month", level: "month", text: "ファーストタッチを前向きに置く", period: ym, due: monthEnd(ym) }),
    mk({
      id: "goal_p08_week",
      level: "week",
      text: "受ける前に 2 回、首を振る",
      period: mon,
      due: addDaysStr(mon, 6),
      ifThen: "味方にボールが入ったら、首を振る",
    }),
    mk({
      id: "goal_p08_week_prev",
      level: "week",
      text: "逆足でトラップする",
      period: prevMon,
      due: addDaysStr(prevMon, 6),
      // goal-tab §5-4: 先週の見直しはまだ（開いた直後に、見直しの帯とタブの青い点が出る）
    }),
    // goals-nest §5: 過去の週の目標 7 つ（8 週前〜2 週前）と先月の目標。createdAt・updatedAt はその週の月曜の時刻
    ...(
      [
        [8, "パスを受ける前に声を出す", "done"],
        [7, "逆サイドを 1 回見る", "half"],
        [6, "逆サイドを 1 回見る", "done"],
        [5, "左足のインサイドで止める", "notyet"],
        [4, "左足のインサイドで止める", "half"],
        [3, "左足のインサイドで止める", "done"],
        [2, "逆足でトラップする", "notyet"],
      ] as [number, string, GoalReview][]
    ).map(([k, text, review]) => {
      const m = addDaysStr(mon, -7 * k);
      const [y, mo, d] = m.split("-").map(Number);
      const t = new Date(y, mo - 1, d).getTime();
      return mk({
        id: `goal_p08_week_m${k}`,
        level: "week",
        text,
        period: m,
        due: addDaysStr(m, 6),
        review,
        createdAt: t,
        updatedAt: t,
      });
    }),
    mk({
      id: "goal_p08_month_prev",
      level: "month",
      text: "左足のインサイドで止める",
      period: prevMonthOf(ym),
      due: monthEnd(prevMonthOf(ym)),
      review: "half",
      createdAt: new Date(Number(prevMonthOf(ym).slice(0, 4)), Number(prevMonthOf(ym).slice(5)) - 1, 1).getTime(),
      updatedAt: new Date(Number(prevMonthOf(ym).slice(0, 4)), Number(prevMonthOf(ym).slice(5)) - 1, 1).getTime(),
    }),
  ];
  // goal-tab §5-4: スタッフのひとこと（先週の目標に 1 件。先週の日曜）
  const sun = addDaysStr(prevMon, 6);
  const [sy, sm, sd] = sun.split("-").map(Number);
  const staffNotes: GoalNote[] = [
    {
      id: "gn_p08_prev1",
      goalId: "goal_p08_week_prev",
      text: "逆足でも止められるようになってきた。次は、止めてから前を向くまでを速く。",
      by: "岡本監督",
      ts: new Date(sy, sm - 1, sd, 18, 0).getTime(),
    },
  ];
  // goal-tab §5-4: 先週の火・木・土（練習ノートのある日）の今日の箱。focus はその週の目標の文
  const prevText = "逆足でトラップする";
  const days: Record<string, GoalDay> = {
    [addDaysStr(prevMon, 1)]: { focus: prevText, mark: "half", at: now },
    [addDaysStr(prevMon, 3)]: { focus: prevText, mark: "done", at: now },
    [addDaysStr(prevMon, 5)]: { focus: prevText, mark: "half", at: now },
  };
  return { p08: { playerId: "p08", goals, staffNotes, days, setupDone: true, updatedAt: now } };
}
