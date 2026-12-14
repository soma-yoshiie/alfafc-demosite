"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useBoard } from "../BoardProvider";
import { useTeam } from "../TeamProvider";
import { useProfiles } from "../ProfileProvider";
import { useGoals } from "../GoalsProvider";
import type { GoalNav } from "../GoalsProvider";
import { localDateStr, weekStart } from "@/lib/dates";
import { ladderRows, weekDays } from "@/lib/goals";

/** 目標の各画面が共有する読み出し（選手・プロフィール・目標・今日・段の並び・今週の 7 日） */
export function useGoalData(playerId: string) {
  const board = useBoard();
  const team = useTeam();
  const profiles = useProfiles();
  const goals = useGoals();
  const today = localDateStr();
  const stage = team.team.schoolStage ?? "elementary";
  const player = board.state.players.find((p) => p.id === playerId);
  const profile = profiles.get(playerId);
  const pg = goals.get(playerId);
  const rows = useMemo(() => ladderRows(pg, profile, player, today, stage), [pg, profile, player, today, stage]);
  const monday = weekStart(today);
  const days = useMemo(() => weekDays(board.notebook, playerId, monday), [board.notebook, playerId, monday]);
  return { board, team, profile, goals, today, stage, player, pg, rows, monday, days };
}

/**
 * 目標の画面の「見ている所」（goal-tab §5-3）。タブ（mode="tab"）は GoalsProvider の nav（タブを移って戻っても覚えている）、
 * 名簿の区画（mode="section"）は同じ形を部品の中に持つ（区画を出るとリセット）。
 */
const NAV_START: GoalNav = { view: "top", row: null };
export function useGoalNav(mode: "tab" | "section") {
  const g = useGoals();
  const [local, setLocal] = useState<GoalNav>(NAV_START);
  const setNavLocal = useCallback((patch: Partial<GoalNav>) => setLocal((n) => ({ ...n, ...patch })), []);
  const resetLocal = useCallback(() => setLocal(NAV_START), []);
  return mode === "tab"
    ? { nav: g.nav, setNav: g.setNav, resetNav: g.resetNav }
    : { nav: local, setNav: setNavLocal, resetNav: resetLocal };
}

/** 日付が替わったら描き直す（1 分ごとに今日の日付を読み、替わった時だけ状態が変わる） */
export function useDayTick(): string {
  const [day, setDay] = useState(() => localDateStr());
  useEffect(() => {
    const t = window.setInterval(() => setDay(localDateStr()), 60000);
    return () => window.clearInterval(t);
  }, []);
  return day;
}
