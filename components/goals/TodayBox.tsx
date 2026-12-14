"use client";

import React, { useEffect, useState } from "react";
import { IconCheck, IconChevronRight, IconEdit } from "../icons";
import { GoalMarkIcon, goalMarkLabel } from "./goalParts";
import { useGoalData } from "./useGoalData";
import { localDateStr } from "@/lib/dates";
import { categoryOf } from "@/lib/calendarUtils";
import { focusCandidate, noteFocus, todayEventsFor, todayStarted, weekGoalOf } from "@/lib/goals";
import type { GoalReview } from "@/lib/goals";
import type { NotebookEntry, TeamEvent } from "@/lib/types";

/**
 * 今日の箱（goal-tab §3-5）と書くボタン（§3-6）。
 * 練習の前に「今日意識すること」を押して決める → 練習の後に 1 回押す（できた・半分・まだ）→ ノートを書きに行く。
 * 保存は GoalsProvider.setDay（PlayerGoals.days[YYYY-MM-DD]）。スタッフは読むだけ（readOnly）。
 * 今の時刻は 1 分ごとに読み直す（開始の時刻を過ぎたら B が出る）。押した瞬間の日付は localDateStr() を取り直す。
 */

const MARKS: GoalReview[] = ["done", "half", "notyet"];
const WD = ["日", "月", "火", "水", "木", "金", "土"];

/** 1 分ごとに今の時刻を読み直す（外す時に止める） */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/** 今日の箱と書くボタンが共有する読み出し */
export function useTodayInfo(playerId: string) {
  const d = useGoalData(playerId);
  const { board, team, pg, player, today } = d;
  const now = useNow();
  const events = todayEventsFor(team.team.events, player, team.groups, team.categories, today);
  const ev: TeamEvent | undefined = events[0];
  const log = pg.days?.[today];
  const mine: NotebookEntry[] = board.notebook
    .filter((n) => n.playerId === playerId && n.date === today)
    .sort((a, b) => b.ts - a.ts);
  const cand = focusCandidate(pg, board.notebook, playerId, today);
  const weekText = (weekGoalOf(pg, d.monday)?.text ?? "").trim();
  const decided = log?.focus?.trim() || "";
  const kind: "practice" | "match" = ev?.kind === "match" ? "match" : "practice";
  const sameKind = mine.find((n) => n.kind === kind);
  return { ...d, now, ev, log, mine, cand, weekText, decided, kind, sameKind, started: todayStarted(ev, now) };
}

/** 予定の 1 語と時刻（「練習 17:00」。終日・時刻なしは名前だけ） */
function evLabel(ev: TeamEvent, cats: Parameters<typeof categoryOf>[1]): string {
  const name = categoryOf(ev, cats).label;
  return !ev.allDay && ev.time ? `${name} ${ev.time}` : name;
}

export default function TodayBox({ playerId, readOnly }: { playerId: string; readOnly?: boolean }) {
  const t = useTodayInfo(playerId);
  const { board, goals, team, today, ev, log, mine, cand, weekText, decided, started } = t;
  const mark = log?.mark;
  const written = mine.length > 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [pick, setPick] = useState(false);

  const a1 = !decided && !mark && !written && !started;
  const a2 = !!decided && !mark && !written;
  const noteText = mine.map((n) => noteFocus(n)).find((x) => x) ?? "";
  const shown = decided || noteText || cand.text;
  const showB = !!mark || started || (!ev && !!decided) || written;
  const isMatch = ev?.kind === "match";

  const [, m, dd] = today.split("-").map(Number);
  const wd = WD[new Date(Number(today.slice(0, 4)), m - 1, dd).getDay()];
  const prevDate = cand.date ? cand.date.split("-").map(Number) : null;

  const startEdit = () => {
    setDraft(a2 ? decided : cand.text);
    setEditing(true);
  };
  const decide = (text: string) => {
    const k = localDateStr();
    goals.setDay(playerId, k, { focus: text });
  };
  const saveDraft = () => {
    if (!draft.trim()) return board.toast("今日意識することを入れてください");
    decide(draft.trim());
    setEditing(false);
  };
  const press = (v: GoalReview) => {
    const k = localDateStr();
    goals.setDay(playerId, k, { mark: mark === v ? undefined : v, focus: shown || undefined });
    setPick(false);
  };
  const openNote = () => {
    const n = mine[0];
    if (!n) return;
    board.setNoteIntent({ noteId: n.id });
    board.setScreen("notebook");
  };

  // 見出し行の右：出どころ（A-1 のときだけ）
  const source =
    a1 && !editing
      ? cand.from === "prev" && prevDate
        ? `前回（${prevDate[1]}/${prevDate[2]}）と同じ`
        : cand.from === "week"
          ? "今週の目標から"
          : ""
      : "";

  return (
    <div className="gf-today">
      <div className="gf-th">
        <span>
          今日 ・ {m}/{dd}（{wd}）
        </span>
        {ev && <span>{evLabel(ev, team.categories)}</span>}
      </div>

      {/* A 今日意識すること */}
      <div className="gf-tk">
        <span className="gf-tkh">今日意識すること</span>
        {source && <span className="gf-tks">{source}</span>}
        {a2 && !readOnly && !editing && (
          <button type="button" className="gf-tlink" onClick={startEdit}>
            変える
          </button>
        )}
      </div>
      {readOnly ? (
        <div className={`gf-tt${decided ? "" : " past"}`}>{decided || noteText || "まだ決めていません"}</div>
      ) : editing ? (
        <div className="gf-tedit">
          <input
            className="st-input"
            aria-label="今日意識すること"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && saveDraft()}
          />
          {weekText && weekText !== draft.trim() && (
            <button type="button" className="gf-tchip" onClick={() => setDraft(weekText)}>
              今週の目標：{weekText}
            </button>
          )}
          <div className="gf-tbtns">
            <button type="button" className="st-btn" onClick={saveDraft}>
              決める
            </button>
            <button type="button" className="st-btn ghost" onClick={() => setEditing(false)}>
              やめる
            </button>
          </div>
        </div>
      ) : a1 ? (
        <>
          <div className="gf-tt">{cand.text || "まだ決めていません"}</div>
          <div className="gf-tbtns">
              <button
                type="button"
                className="st-btn"
                disabled={!cand.text}
                onClick={() => decide(cand.text)}
              >
                これでいく
              </button>
              <button type="button" className="st-btn ghost" onClick={startEdit}>
                変える
              </button>
            </div>
        </>
      ) : a2 ? (
        <>
          <div className="gf-tt">{decided}</div>
          {!started && ev && (
            <div className="gf-thint">
              決めました。{isMatch ? "試合" : "練習"}の後に、ここで 1 回押します。
            </div>
          )}
        </>
      ) : (
        <div className="gf-tt past">{shown}</div>
      )}

      {/* B 今日はどうだった？ */}
      {(readOnly ? !!mark : showB) && (
        <div className="gf-tb">
          {mark && !pick ? (
            <div className="gf-tdone">
              <GoalMarkIcon mark={mark} size={20} />
              <span className="gf-tdt">今日は {goalMarkLabel(mark)}</span>
              {!readOnly && (
                <button type="button" className="gf-tlink" onClick={() => setPick(true)}>
                  変える
                </button>
              )}
            </div>
          ) : (
            !readOnly && (
              <>
                <div className="gf-tq">今日はどうだった？</div>
                <div className="gf-marks" role="radiogroup" aria-label="今日はどうだった？">
                  {MARKS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={mark === v}
                      className={`gf-mark${mark === v ? " on" : ""}`}
                      onClick={() => press(v)}
                    >
                      <span aria-hidden="true" className="gf-mk">
                        <GoalMarkIcon mark={v} size={20} />
                      </span>
                      <span className="gf-mn">{goalMarkLabel(v)}</span>
                    </button>
                  ))}
                </div>
              </>
            )
          )}
        </div>
      )}

      {/* C 書いた後：選手は行全体が 1 つのボタン（押すと今日のいちばん新しいノートの詳細へ）。スタッフは読むだけで、山形も出さない */}
      {written &&
        (readOnly ? (
          <div className="gf-twrote">
            <IconCheck aria-hidden="true" />
            <span>今日のノートを書きました</span>
          </div>
        ) : (
          <button type="button" className="gf-twrote btn" aria-label="今日のノートを見る" onClick={openNote}>
            <IconCheck aria-hidden="true" />
            <span>今日のノートを書きました</span>
            <IconChevronRight aria-hidden="true" className="gf-twchev" />
          </button>
        ))}
    </div>
  );
}

/** 書くボタン（goal-tab §3-6）。額縁の下。選手だけ。今日その種類のノートがあれば「今日のノートを見る」 */
export function WriteButton({ playerId }: { playerId: string }) {
  const t = useTodayInfo(playerId);
  const { board, kind, sameKind, decided, cand } = t;
  const label = kind === "match" ? "試合ノートを書く" : "練習ノートを書く";
  const focus = decided || cand.text || undefined;
  if (sameKind) {
    return (
      <button
        type="button"
        className="st-btn ghost gt-write"
        onClick={() => {
          board.setNoteIntent({ noteId: sameKind.id });
          board.setScreen("notebook");
        }}
      >
        今日のノートを見る
      </button>
    );
  }
  return (
    <button
      type="button"
      className="st-btn gt-write"
      onClick={() => {
        board.setNoteIntent({ write: { kind, focus } });
        board.setScreen("notebook");
      }}
    >
      <IconEdit aria-hidden="true" width={18} height={18} />
      <span>{label}</span>
    </button>
  );
}
