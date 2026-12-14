"use client";

import { useEffect } from "react";
import { useBoard } from "./BoardProvider";
import { MobileHeader } from "./MobileHeader";
import GoalBoard from "./goals/GoalBoard";
import { HubEmpty, usePc } from "./hub/common";

/**
 * 選手の「目標」画面（goal-tab §2-1）。下部タブ（スマホ・3 つ目）と PC の左の列（サッカーノートの次）の遷移先。
 * 本体は GoalBoard（mode="tab"）。重ね表示（GoalOverlay）は無くなり、ほかの画面からは openGoals でこの画面へ移る。
 * - スマホ：MobileHeader（題「目標」・戻るなし・右の操作なし）＋ .scroll
 * - PC：マイページと同じ白い帯（題「目標」）＋ 2 ペイン（GoalBoard の .gt-pc。goal-tab §7-3）
 * ルートは .app.goalapp（.app の中で、PC の数字の書体が UI の書体に替わる）。スタッフがここへ来たらホームへ戻す
 */
export default function GoalsScreen() {
  const board = useBoard();
  const pc = usePc();
  const coach = board.auth.role === "coach";
  const playerId = board.auth.playerId ?? null;
  const { setScreen } = board;

  // スタッフにこの画面は無い（下部タブにもレールにも出さない）。CoachingHub が PC でホームへ戻すのと同じ作法
  useEffect(() => {
    if (coach) setScreen("home");
  }, [coach, setScreen]);
  if (coach) return null;

  return (
    <div className={"app goalapp " + (pc ? "pc" : "m")}>
      {pc ? (
        // 左にレール(.conrail)があるため「‹ ホーム」は不要（マイページ・設定と同じ）
        <header>
          <div className="brand">
            <div className="logo">目標</div>
          </div>
        </header>
      ) : (
        // 下部タブ「目標」の直下画面のため戻るは出さない。右の操作も無い
        <MobileHeader title="目標" />
      )}
      {pc ? (
        // PC は 2 ペイン（左右が別々にスクロール）。.scroll は使わず GoalBoard が .gt-pc を直に出す
        playerId ? (
          <GoalBoard playerId={playerId} viewer="player" mode="tab" />
        ) : (
          <div className="scroll">
            <HubEmpty title="選手としてログインすると表示されます" />
          </div>
        )
      ) : (
        <div className="scroll">
          {playerId ? (
            <GoalBoard playerId={playerId} viewer="player" mode="tab" />
          ) : (
            <HubEmpty title="選手としてログインすると表示されます" />
          )}
        </div>
      )}
    </div>
  );
}
