"use client";

import React, { useEffect, useRef, useState } from "react";
import GoalFrame from "./GoalFrame";
import GoalData from "./GoalData";
import GoalEditSheet from "./GoalEditSheet";
import type { GoalEditTarget } from "./GoalEditSheet";
import WeekReview from "./WeekReview";
import GoalWeek from "./GoalWeek";
import TodayBox, { WriteButton } from "./TodayBox";
import { BackRow, ExampleChips, ReviewBand } from "./goalParts";
import { useDayTick, useGoalData, useGoalNav } from "./useGoalData";
import { staffIdentity } from "@/lib/chat";
import { addDaysStr } from "@/lib/dates";
import { Seg, usePc } from "../hub/common";
import GoalLevel from "./GoalLevel";
import { IconEdit } from "../icons";
import { weekExamplesFor } from "@/lib/goalTemplates";
import { fmtMonthOnly, fmtWeekRange, isBlank, monthOf, monthReviewDue, weekReviewDue } from "@/lib/goals";
import type { LadderRow } from "@/lib/goals";
import type { GoalRowKey } from "../GoalsProvider";

/**
 * 目標の画面の中身（goal-tab §3・§4。1 画面目は額縁：夢の帯 →（見直しの帯）→ 額縁 → 数字の区画）。置き場は 2 つ：
 * 選手の下部タブ「目標」（mode="tab"。GoalsScreen。見ている所は GoalsProvider の nav に持つので、タブを移って戻っても覚えている）と、
 * スタッフが見る個人ページの区画「目標」（mode="section"。同じ形の state を部品の中に持つ。読むだけ）。
 *
 * 中の画面は nav.view で切り替える：top（額縁）・week（過去の週。nav.monday）・review（見直し。nav.which）。
 * 目標が 1 つも無い選手は、はじめて（今週の目標を 1 つ決める。§3-8）の白い面 1 枚。
 * 同じタブの再タップ（alfa-tabreselect）は最初の画面に戻し、開いた段をたたむ。
 * 直すシート（GoalEditSheet）は選手だけ。スタッフは読むだけで、額縁の下の入力 1 行からひとことを送る。
 */

export interface GoalBoardProps {
  playerId: string;
  viewer: "staff" | "player";
  /** section＝個人ページの区画／tab＝選手の下部タブ「目標」 */
  mode?: "section" | "tab";
  /** 成績表へ移る（成績の目標の行。プロフィールの区画から渡す） */
  onGrades?: () => void;
  /** 進路の区画へ移る（スタッフの「面談の記録を見る」。プロフィールの区画から渡す） */
  onCareer?: () => void;
}

export default function GoalBoard({ playerId, viewer, mode = "section", onGrades, onCareer }: GoalBoardProps) {
  useDayTick();
  const d = useGoalData(playerId);
  const { board, pg, profile, rows, today } = d;
  const tab = mode === "tab";
  const pc = usePc();
  const pcTab = tab && pc;
  const staff = viewer === "staff";
  const { nav, setNav, resetNav } = useGoalNav(mode);
  const [edit, setEdit] = useState<GoalEditTarget | null>(null);
  const blank = isBlank(pg, profile);
  const due = staff ? undefined : weekReviewDue(pg, today);

  // goal-tab §2-4: 同じタブの再タップ（ConsoleShell が alfa-tabreselect を送る）＝最初の画面に戻し、開いた段をたたむ。直すシートが開いていれば閉じる
  const reselectRef = useRef<() => void>(() => {});
  reselectRef.current = () => {
    setEdit(null);
    resetNav();
  };
  useEffect(() => {
    if (!tab) return;
    const on = (e: Event) => {
      if ((e as CustomEvent<{ key?: string }>).detail?.key === "goals") reselectRef.current();
    };
    window.addEventListener("alfa-tabreselect", on);
    return () => window.removeEventListener("alfa-tabreselect", on);
  }, [tab]);

  const toTop = () => setNav({ view: "top" });

  const toggleRow = (k: GoalRowKey) => setNav({ row: nav.row === k ? null : k });
  const review = (which: "week" | "month") => setNav({ view: "review", which, monday: undefined });
  const pickWeek = (monday: string) => setNav({ view: "week", monday });
  // 見直しを終えた後：先月の見直しがまだなら続けて月の見直しへ。それ以外は最初の画面へ
  const afterReview = (finished: boolean) => {
    if (finished && nav.which !== "month" && monthReviewDue(pg, today)) setNav({ view: "review", which: "month" });
    else toTop();
  };
  const openNote = (id: string) => {
    board.setNoteIntent({ noteId: id });
    board.setScreen("notebook");
  };

  const lastMonday = addDaysStr(d.monday, -7);

  if (pcTab) {
    return (
      <div className="gb gb-tabpc gt-pc" data-one={blank && nav.view === "top" ? "1" : undefined}>
        {renderPc()}
        {edit && <GoalEditSheet playerId={playerId} target={edit} onClose={() => setEdit(null)} />}
      </div>
    );
  }

  return (
    <div className={`gb gb-${mode}`}>
      {!tab && !staff && nav.view === "top" && (
        <div className="phubh">
          <div>
            <h3>目標</h3>
          </div>
        </div>
      )}
      <div className="gb-body">
        {renderScreen()}
      </div>
      {edit && !staff && <GoalEditSheet playerId={playerId} target={edit} onClose={() => setEdit(null)} />}
    </div>
  );

  /** PC の 2 ペイン（goal-tab §7-3）：左＝全体（額縁・今週・書くボタン）、右＝選んだ段／過去の週／見直し */
  function renderPc() {
    if (nav.view === "top" && blank) {
      return (
        <div className="gt-pane">
          <FirstGoal playerId={playerId} />
        </div>
      );
    }
    // goal-tab R-4: 既定の選択は、押した段（目標があれば）→ 今月 → 今年 → 高校まで の順で、目標のある最初の段。3 つとも空なら今月
    const rowOfKey = (k: GoalRowKey) => rows.find((r) => r.kind === k)!;
    const selKey: GoalRowKey =
      nav.row && !rowOfKey(nav.row).empty
        ? nav.row
        : (["month", "year", "long"] as GoalRowKey[]).find((k) => !rowOfKey(k).empty) ?? "month";
    const selRow = rows.find((r) => r.kind === selKey)!;
    const names: Record<GoalRowKey, string> = {
      long: `${rows.find((r) => r.kind === "long")!.label}まで`,
      year: "今年",
      month: fmtMonthOnly(monthOf(today)),
    };
    const rightHead = nav.view === "week" ? "過去の週" : nav.view === "review" ? (nav.which === "month" ? "先月のふり返り" : "先週のふり返り") : selRow.empty ? names[selKey] : `選んだ段：${names[selKey]}`;
    return (
      <>
        <div className="gt-pane gt-left">
          <h2 className="gt-h">全体（押した段が、右に開く）</h2>
          <GoalFrame
            playerId={playerId}
            onEdit={setEdit}
            openRow={nav.view === "top" ? selKey : null}
            onToggleRow={(k) => setNav({ row: k, view: "top" })}
            selectOnly
            onReview={review}
            onPickWeek={pickWeek}
            onGrades={onGrades}
            band={due ? <ReviewBand range={fmtWeekRange(lastMonday)} onClick={() => review("week")} /> : undefined}
            today={<TodayBox playerId={playerId} />}
          />
          <WriteButton playerId={playerId} />
        </div>
        <div className="gt-pane gt-right">
          <h2 className="gt-h">{rightHead}</h2>
          {nav.view === "review" && (
            <div className="gt-narrow">
              <BackRow onClick={toTop} />
              <WeekReview
                key={`${nav.which === "month" ? "month" : "week"}-${lastMonday}`}
                playerId={playerId}
                which={nav.which === "month" ? "month" : "week"}
                onDone={afterReview}
              />
            </div>
          )}
          {nav.view === "week" && (
            <div className="gt-narrow">
              <BackRow onClick={toTop} />
              <GoalWeek
                key={nav.monday ?? d.monday}
                playerId={playerId}
                monday={nav.monday ?? d.monday}
                onPickWeek={(m) => setNav({ monday: m })}
                onToday={toTop}
                onOpenNote={openNote}
              />
            </div>
          )}
          {nav.view === "top" && (
            <>
              {selRow.empty ? (
                <section className="gt-panel">
                  <p className="gt-panel-none">{names[selKey]}の目標はまだ決めていません</p>
                  <button type="button" className="st-btn" onClick={() => setEdit({ kind: "goal", level: selKey })}>
                    {names[selKey]}の目標を決める
                  </button>
                </section>
              ) : (
                <section className="gt-panel">
                  {selRow.goal && (
                    <button
                      type="button"
                      className="gf-pen gt-panel-pen"
                      aria-label={`${names[selKey]}の目標を直す`}
                      onClick={() => setEdit({ kind: "goal", level: selRow.goal!.level, goal: selRow.goal })}
                    >
                      <IconEdit />
                    </button>
                  )}
                  <GoalLevel
                    playerId={playerId}
                    level={selKey}
                    onEdit={setEdit}
                    onReview={review}
                    onPickWeek={pickWeek}
                    onGrades={onGrades}
                  />
                </section>
              )}
              <GoalData playerId={playerId} onPickWeek={pickWeek} />
            </>
          )}
        </div>
      </>
    );
  }

  function renderScreen() {
    if (nav.view === "review") {
      return (
        <>
          <BackRow onClick={toTop} />
          <WeekReview
            key={`${nav.which === "month" ? "month" : "week"}-${lastMonday}`}
            playerId={playerId}
            which={nav.which === "month" ? "month" : "week"}
            onDone={afterReview}
          />
        </>
      );
    }
    if (nav.view === "week") {
      return (
        <>
          <BackRow onClick={toTop} />
          <GoalWeek
            key={nav.monday ?? d.monday}
            playerId={playerId}
            monday={nav.monday ?? d.monday}
            readOnly={staff}
            onPickWeek={(m) => setNav({ monday: m })}
            onToday={toTop}
            onOpenNote={openNote}
          />
        </>
      );
    }

    // 目標が 1 つも無い（goal-tab §3-8）：選手は今週の目標を 1 つ決める白い面、スタッフは今のまま
    if (blank) {
      return staff ? (
        <div className="gn-blank">
          <p>目標はまだありません。</p>
        </div>
      ) : (
        <FirstGoal playerId={playerId} />
      );
    }

    // 選手だけ onEdit・onReview を渡す（渡さなければ額縁は読むだけ）。成績表へのリンクもスタッフには出さない
    return (
      <>
        <GoalFrame
          playerId={playerId}
          onEdit={staff ? undefined : setEdit}
          openRow={nav.row}
          onToggleRow={toggleRow}
          onReview={staff ? undefined : review}
          onPickWeek={pickWeek}
          onGrades={staff ? undefined : onGrades}
          band={due ? <ReviewBand range={fmtWeekRange(lastMonday)} onClick={() => review("week")} /> : undefined}
          today={<TodayBox playerId={playerId} readOnly={staff} />}
        />
        {!staff && <WriteButton playerId={playerId} />}
        {staff && <StaffInput playerId={playerId} onCareer={onCareer} />}
        <GoalData playerId={playerId} onPickWeek={pickWeek} />
      </>
    );
  }
}

/** はじめて（goal-tab §3-8）：目標が 1 つも無い選手の、今週の目標を 1 つ決める白い面。夢・今年などは、あとから額縁で足す */
function FirstGoal({ playerId }: { playerId: string }) {
  const { board, goals, player, monday } = useGoalData(playerId);
  const [text, setText] = useState("");
  const decide = () => {
    const t = text.trim();
    if (!t) return board.toast("今週の目標を入れてください");
    goals.setGoal(playerId, {
      level: "week",
      order: 0,
      text: t,
      due: addDaysStr(monday, 6),
      period: monday,
      status: "active",
    });
  };
  return (
    <section className="gf-first" aria-label="今週の目標を決める">
      <h3 className="gf-fh">今週の目標を 1 つ決める</h3>
      <p className="gf-fp">夢や今年の目標は、あとから足せます。</p>
      <input
        className="st-input"
        aria-label="今週の目標"
        value={text}
        placeholder="例）受ける前に首を振る"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && decide()}
      />
      <ExampleChips items={weekExamplesFor(player?.position)} onPick={setText} />
      <button type="button" className="st-btn" onClick={decide}>
        決める
      </button>
    </section>
  );
}

/** スタッフのひとこと：送り先の切り替え（目標のある段だけ。既定は今週、無ければいちばん下の段）・入力 1 行・「送る」 */
function StaffInput({ playerId, onCareer }: { playerId: string; onCareer?: () => void }) {
  const { board, team, goals, rows, today } = useGoalData(playerId);
  const [text, setText] = useState("");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  // 送り先：今週・今月・今年（先頭の 1 つ）・大きな目標。足した段（mid）は含めない
  const targets = (["week", "month", "year", "long"] as const)
    .map((k) => rows.find((r) => r.kind === k && r.goal && !r.empty))
    .filter((r): r is LadderRow => !!r);
  const target = targets.find((r) => r.key === pickedKey) ?? targets[0];
  const nameOf = (r: LadderRow) => (r.kind === "month" ? fmtMonthOnly(monthOf(today)) : r.label);
  const send = () => {
    if (!target?.goal || !text.trim()) return;
    const ident = staffIdentity(board.auth.name, team.team.coaches);
    if (goals.addStaffNote(playerId, target.goal.id, text, `${ident.name}${ident.role}`)) {
      setText("");
      board.toast("送りました");
    }
  };
  return (
    <div className="gstaff gn-card">
      {target && (
        <>
          {targets.length > 1 && (
            <Seg<string>
              ariaLabel="ひとことの送り先"
              value={target.key}
              onChange={(v) => v && setPickedKey(v)}
              options={targets.map((r) => ({ value: r.key, label: nameOf(r) }))}
            />
          )}
          <div className="gstaff-form">
            <input
              className="st-input"
              aria-label="目標にひとこと"
              value={text}
              placeholder={`${nameOf(target)}の目標にひとこと`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()}
            />
            <button type="button" className="st-btn gstaff-send" onClick={send}>
              送る
            </button>
          </div>
        </>
      )}
      <p className="gstaff-note">目標を直せるのは本人だけ（将来の目標と成績の目標は、進路・成績表で直せます）</p>
      {onCareer && (
        <button type="button" className="gl-link gstaff-link" onClick={onCareer}>
          面談の記録を見る ›
        </button>
      )}
    </div>
  );
}
