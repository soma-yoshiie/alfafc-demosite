/**
 * 目標（夢から今日までを 6 段でつなぐ。specs/goals.md §1）の型と純粋な関数。
 * - 夢は進路の「将来の目標」（PlayerProfile.career.futureGoal）そのもの。ここには写しを持たない。
 * - 成績の目標（PlayerProfile.gradeGoal）は写さずに読んで出す（ladderRows の gradeLine）。
 * - 週は月曜始まり（lib/dates.ts の weekStart）。日付は端末の時刻（YYYY-MM-DD の文字列）で扱う。
 */

import type { EventCategory, NotebookEntry, Player, SchoolStage, MatchRecord, TeamEvent, TeamGroup } from "./types";
import { STAGE_GRADES, gradeLabel } from "./types";
import { addDaysStr, weekStart } from "./dates";
import { eventNoteTarget, eventPhase, eventStartKey, occursOn } from "./calendarUtils";
import { eventTargetsPlayer } from "./groups";
import type { ChoiceStatus, PlayerProfile } from "./profile";
import { gradeTermLabel, ratingSum, neededSumFor, compareCards, CHOICE_STATUS_LABEL } from "./profile";

export type GoalLevel = "long" | "mid" | "year" | "month" | "week";
export type GoalStatus = "active" | "done" | "changed";
export type GoalReview = "done" | "half" | "notyet";

export interface Goal {
  id: string;
  level: GoalLevel;
  /** 同じ段の中の並び（今年の 3 つ、足した段の順） */
  order: number;
  text: string;
  /** YYYY-MM-DD */
  due?: string;
  /** 今週＝その週の月曜（YYYY-MM-DD）、今月＝YYYY-MM */
  period?: string;
  /** 今週だけ */
  ifThen?: string;
  /** 続けている・達成した・変えた（変えた物も消さずに残す） */
  status: GoalStatus;
  /** 週・月の見直しの結果（できた・半分・まだ） */
  review?: GoalReview;
  doneAt?: number;
  createdAt: number;
  updatedAt: number;
  /** "player" か "staff:名前"（プロフィールと同じ書き方） */
  updatedBy: string;
}

/** スタッフのひとこと */
export interface GoalNote {
  id: string;
  goalId: string;
  text: string;
  by: string;
  ts: number;
}

/** goal-tab §5-1: 日ごとの記録（今日の箱）。focus＝その日に決めた「今日意識すること」、mark＝練習の後の 3 択、at＝最後に直した時刻 */
export interface GoalDay {
  focus?: string;
  mark?: GoalReview;
  at?: number;
}

export interface PlayerGoals {
  playerId: string;
  /** 大きな目標の段の表示名（無ければ学校区分の既定） */
  longLabel?: string;
  goals: Goal[];
  staffNotes: GoalNote[];
  /** はじめての設定を終えたか */
  setupDone?: boolean;
  /** はじめての設定を「あとで書く」で途中にしたか（続きの入口の名前を「続きを書く」にする。終えたら消す） */
  setupStarted?: boolean;
  /** 目標の画面の見せ方（試作の切り替え。既定 ladder） */
  view?: "ladder" | "stairs";
  /** goal-tab §5-1: 日ごとの記録（キーは YYYY-MM-DD）。古い保存には無い */
  days?: Record<string, GoalDay>;
  updatedAt: number;
}

/** 足せる段（「そのために」）・今年の目標の上限 */
export const MAX_MID = 3;
export const MAX_YEAR = 3;

export const LEVEL_LABEL: Record<GoalLevel, string> = {
  long: "高校",
  mid: "そのために",
  year: "今年",
  month: "今月",
  week: "今週",
};

export function emptyGoals(playerId: string): PlayerGoals {
  return { playerId, goals: [], staffNotes: [], updatedAt: 0 };
}

const LEVELS: GoalLevel[] = ["long", "mid", "year", "month", "week"];

/** 保存から読んだ値の形の壊れを補う（配列が無ければ空。捨てずに残す） */
export function normalizeGoals(raw: unknown, playerId: string): PlayerGoals {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  const num = (v: unknown, d: number): number => (typeof v === "number" && isFinite(v) ? v : d);
  const goals = (Array.isArray(r.goals) ? r.goals : []).filter(
    (g): g is Goal =>
      !!g && typeof g === "object" && typeof (g as Goal).id === "string" && LEVELS.includes((g as Goal).level)
  );
  const staffNotes = (Array.isArray(r.staffNotes) ? r.staffNotes : []).filter(
    (n): n is GoalNote =>
      !!n &&
      typeof n === "object" &&
      typeof (n as GoalNote).id === "string" &&
      typeof (n as GoalNote).text === "string" &&
      typeof (n as GoalNote).goalId === "string"
  );
  // goal-tab §5-1: 日ごとの記録。キーが日付の形・focus は空でない文字列・mark は 3 つのどれか、だけ残す。中身の無い日は捨てる
  const daysRaw = r.days && typeof r.days === "object" && !Array.isArray(r.days) ? (r.days as Record<string, unknown>) : {};
  const days: Record<string, GoalDay> = {};
  for (const [k, v] of Object.entries(daysRaw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const focus = typeof o.focus === "string" && o.focus.trim() ? o.focus : undefined;
    const mark = o.mark === "done" || o.mark === "half" || o.mark === "notyet" ? o.mark : undefined;
    if (!focus && !mark) continue;
    days[k] = { focus, mark, at: typeof o.at === "number" && isFinite(o.at) ? o.at : undefined };
  }
  return {
    playerId,
    longLabel: typeof r.longLabel === "string" && r.longLabel ? r.longLabel : undefined,
    goals: goals.map((g) => ({
      ...g,
      text: typeof g.text === "string" ? g.text : "",
      order: num(g.order, 0),
      due: str(g.due),
      period: str(g.period),
      ifThen: str(g.ifThen),
      review: g.review === "done" || g.review === "half" || g.review === "notyet" ? g.review : undefined,
      doneAt: typeof g.doneAt === "number" ? g.doneAt : undefined,
      createdAt: num(g.createdAt, 0),
      updatedAt: num(g.updatedAt, 0),
      updatedBy: str(g.updatedBy) ?? "player",
      status: g.status === "done" || g.status === "changed" ? g.status : "active",
    })),
    staffNotes: staffNotes.map((n) => ({ ...n, by: str(n.by) ?? "", ts: num(n.ts, 0) })),
    setupDone: r.setupDone === true ? true : undefined,
    setupStarted: r.setupStarted === true ? true : undefined,
    view: r.view === "stairs" ? "stairs" : r.view === "ladder" ? "ladder" : undefined,
    days: Object.keys(days).length > 0 ? days : undefined,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
  };
}

export function newGoalId(): string {
  return "goal_" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

/* ===================== 日付 ===================== */

/** その日が入る年度の終わり（3/31）。1〜3 月はその年の 3/31、4 月以降は翌年の 3/31 */
export function schoolYearEnd(today: string): string {
  const [y, m] = today.split("-").map(Number);
  return `${m <= 3 ? y : y + 1}-03-31`;
}

/**
 * 大きな目標の期限の既定（年と月）：今の学校を卒業する年の 3 月。
 * 中2 の 11 月なら、今の年度の終わり（翌年 3 月）の 1 年後。学年が分からないときは今の年度の終わりの 1 年後
 */
export function defaultLongDue(today: string, stage: SchoolStage, grade: number | null | undefined): [number, number] {
  const endY = Number(schoolYearEnd(today).slice(0, 4));
  const last = stage === "elementary" ? 6 : 3;
  const left = typeof grade === "number" && grade >= 1 && grade <= last ? last - grade : 1;
  return [endY + left, 3];
}

/** YYYY-MM-DD → YYYY-MM */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

/** その月の末日（YYYY-MM-DD） */
export function monthEnd(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
}

const WD = ["日", "月", "火", "水", "木", "金", "土"];
export function weekdayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return WD[new Date(y, m - 1, d).getDay()];
}

/** 「2028 年 3 月」 */
export function fmtYM(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return `${y} 年 ${m} 月`;
}
/** 「11 月」 */
export function fmtMonthOnly(ym: string): string {
  return `${Number(ym.split("-")[1])} 月`;
}
/** 「11/23〜11/29」（月曜から日曜） */
export function fmtWeekRange(monday: string): string {
  const s = monday.split("-").map(Number);
  const e = addDaysStr(monday, 6).split("-").map(Number);
  return `${s[1]}/${s[2]}〜${e[1]}/${e[2]}`;
}
/** 「11/26（木）」 */
export function fmtDayWd(date: string): string {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}（${weekdayOf(date)}）`;
}

/* ===================== 選び出し（どれも status:"active" の物） ===================== */

const byOrder = (a: Goal, b: Goal) => a.order - b.order || a.createdAt - b.createdAt;
const active = (pg: PlayerGoals, level: GoalLevel) =>
  pg.goals.filter((g) => g.level === level && g.status === "active");

export function weekGoalFor(pg: PlayerGoals, date: string): Goal | undefined {
  const mon = weekStart(date);
  return active(pg, "week").find((g) => g.period === mon);
}
/** その日が入る週の目標（続けている物と、達成した物。「変えた」は除く。ノートの帯と goalId 用） */
export function bandGoalFor(pg: PlayerGoals, date: string): Goal | undefined {
  const mon = weekStart(date);
  const w = pg.goals.filter((g) => g.level === "week" && g.period === mon && g.status !== "changed");
  return w.find((g) => g.status === "active") ?? w.find((g) => g.status === "done");
}
export function monthGoalFor(pg: PlayerGoals, ym: string): Goal | undefined {
  return active(pg, "month").find((g) => g.period === ym);
}
export function longGoal(pg: PlayerGoals): Goal | undefined {
  return active(pg, "long").sort(byOrder)[0];
}
export function midGoals(pg: PlayerGoals): Goal[] {
  return active(pg, "mid").sort(byOrder);
}
/** 画面に出す足した段：続けている物に、3 つまでに収まるぶんの達成した物を足す（今年の段と同じ補い） */
export function midShown(pg: PlayerGoals): Goal[] {
  const a = midGoals(pg);
  const d = pg.goals
    .filter((g) => g.level === "mid" && g.status === "done")
    .sort((x, y) => (y.doneAt ?? 0) - (x.doneAt ?? 0))
    .slice(0, Math.max(0, MAX_MID - a.length))
    .sort(byOrder);
  return [...a, ...d].sort(byOrder);
}
export function yearGoals(pg: PlayerGoals): Goal[] {
  return active(pg, "year").sort(byOrder);
}

/** その週より前でいちばん新しい週の目標（「変えた」は除く。見直しの対象） */
export function prevWeekGoal(pg: PlayerGoals, date: string): Goal | undefined {
  const mon = weekStart(date);
  return pg.goals
    .filter((g) => g.level === "week" && g.status !== "changed" && g.period && g.period < mon)
    .sort((a, b) => (a.period! < b.period! ? 1 : a.period! > b.period! ? -1 : b.updatedAt - a.updatedAt))[0];
}
/** その月より前でいちばん新しい月の目標 */
export function prevMonthGoal(pg: PlayerGoals, ym: string): Goal | undefined {
  return pg.goals
    .filter((g) => g.level === "month" && g.status !== "changed" && g.period && g.period < ym)
    .sort((a, b) => (a.period! < b.period! ? 1 : a.period! > b.period! ? -1 : b.updatedAt - a.updatedAt))[0];
}

/** 今週の目標が無い（見直しを出す） */
export function needsWeekReview(pg: PlayerGoals, today: string): boolean {
  return !weekGoalFor(pg, today);
}
export function needsMonthReview(pg: PlayerGoals, today: string): boolean {
  return !monthGoalFor(pg, monthOf(today));
}

/** 大きな目標の段の既定の表示名（学校区分から） */
export function defaultLongLabel(stage: SchoolStage): string {
  return stage === "elementary" ? "中学" : stage === "junior" ? "高校" : "卒業後";
}
export function longLabelOf(pg: PlayerGoals, stage: SchoolStage): string {
  return pg.longLabel || defaultLongLabel(stage);
}

/* ===================== ノートとのつなぎ ===================== */

/** そのノートの「今日意識したこと」（練習は goalPre、試合・自主練は focus） */
export function noteFocus(n: NotebookEntry): string {
  // note-free §4: 自由ノートには「今日意識したこと」の欄が無い（空を返す）
  const t = n.kind === "practice" ? n.goalPre : n.kind === "free" ? undefined : n.focus;
  return (t ?? "").trim();
}

export interface WeekDay {
  date: string;
  /** 月〜日 */
  label: string;
  /** その日のその選手のノート（提出済みの物） */
  notes: NotebookEntry[];
  /** ノートを書いた日 */
  written: boolean;
  /** その日の今日意識したこと（最初に入っている物。無ければ空） */
  focus: string;
  /** 練習ノートの達成度（無ければ undefined） */
  achievement?: number;
}

/** 月曜から日曜の 7 日ぶん：その日のノート・今日意識したこと・達成度 */
export function weekDays(notes: NotebookEntry[], playerId: string, monday: string): WeekDay[] {
  const mine = notes.filter((n) => n.playerId === playerId);
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDaysStr(monday, i);
    const dn = mine.filter((n) => n.date === date).sort((a, b) => a.ts - b.ts);
    const focus = dn.map(noteFocus).find((t) => t) ?? "";
    const ach = dn.find((n) => n.kind === "practice" && typeof n.achievement === "number");
    return {
      date,
      label: WD[(i + 1) % 7],
      notes: dn,
      written: dn.length > 0,
      focus,
      achievement: ach && ach.kind === "practice" ? ach.achievement : undefined,
    };
  });
}

/* ===================== 画面の段の並び ===================== */

export type LadderKind = "dream" | "long" | "mid" | "year" | "month" | "week" | "today";

export interface LadderRow {
  key: string;
  kind: LadderKind;
  /** ラベル（「夢」「高校」「そのために」「今年」「今月」「今週」「今日」） */
  label: string;
  /** 文（空の段は空） */
  text: string;
  /** 期限の表示（「2028 年 3 月」「11 月」「11/23〜11/29」「11/26（木）」。無ければ空） */
  due: string;
  /** この段の目標（夢・今日には無い） */
  goal?: Goal;
  /** 空の段（「＋ 高校の目標を書く」の行になる） */
  empty: boolean;
  /** 達成した目標の段 */
  done: boolean;
  /** 達成の日（「11/20 に達成」） */
  doneLabel?: string;
  /** 成績の目標の 1 行（成績表の目標。押すと成績表へ） */
  gradeLine?: string;
  /** 今週の「もし〜なら」 */
  ifThen?: string;
  /** その段（目標）に付いたスタッフのひとこと（最新の 1 件） */
  staffNote?: GoalNote;
}

function gradeGoalLine(profile: PlayerProfile, stage: SchoolStage): string {
  const gg = profile.gradeGoal;
  if (gg.targetAvg == null) return "";
  const avg = `評定平均 ${gg.targetAvg.toFixed(1)}`;
  if (gg.deadlineGrade != null) return `${avg}（${gradeTermLabel(stage, gg.deadlineGrade, gg.deadlineTerm)}まで）`;
  return `${avg}（成績表の目標）`;
}

/** 成績の目標の分け方（一覧用）：文「評定平均 3.4」・期限「中3 2学期まで」・今の学年の「今年」に置くか */
export function gradeGoalParts(
  profile: PlayerProfile,
  stage: SchoolStage,
  player: Player | undefined
): { text: string; due: string; inYear: boolean } | null {
  const gg = profile.gradeGoal;
  if (gg.targetAvg == null) return null;
  return {
    text: `評定平均 ${gg.targetAvg.toFixed(1)}`,
    due: gg.deadlineGrade != null ? `${gradeTermLabel(stage, gg.deadlineGrade, gg.deadlineTerm)}まで` : "",
    inYear: player?.grade != null && gg.deadlineGrade === player.grade,
  };
}

/**
 * 画面に出す段の並び：夢 → 大きな目標 → 足した段 → 今年 → 今月 → 今週 → 今日。
 * 空の段も 1 行として返す（夢・大きな目標・今年・今月・今週。足した段は無ければ出さない）。
 * 今日の段の文は呼ぶ側が weekDays から入れる（ノートを持たないため。text は空で返す）
 */
export function ladderRows(
  pg: PlayerGoals,
  profile: PlayerProfile,
  player: Player | undefined,
  today: string,
  stage: SchoolStage = "junior"
): LadderRow[] {
  const rows: LadderRow[] = [];
  const noteFor = (g?: Goal) =>
    g ? [...pg.staffNotes].filter((n) => n.goalId === g.id).sort((a, b) => b.ts - a.ts)[0] : undefined;
  const doneLabel = (g: Goal) => {
    if (g.status !== "done" || !g.doneAt) return undefined;
    const d = new Date(g.doneAt);
    return `${d.getMonth() + 1}/${d.getDate()} に達成`;
  };
  const mk = (kind: LadderKind, g: Goal | undefined, due: string, extra: Partial<LadderRow> = {}): LadderRow => ({
    key: g ? g.id : kind,
    kind,
    label: kind === "long" ? longLabelOf(pg, stage) : LEVEL_LABEL[kind as GoalLevel] ?? "",
    text: g?.text ?? "",
    due: g ? due : "",
    goal: g,
    empty: !g,
    done: g?.status === "done",
    doneLabel: g ? doneLabel(g) : undefined,
    staffNote: noteFor(g),
    ...extra,
  });

  // 成績の目標：期限の学年が今の学年なら「今年」、それより先（または期限なし）なら大きな目標の段
  const gradeLine = gradeGoalLine(profile, stage);
  const gradeInYear =
    gradeLine !== "" && player?.grade != null && profile.gradeGoal.deadlineGrade === player.grade;

  // 夢（進路の将来の目標）
  const dream = (profile.career.futureGoal ?? "").trim();
  rows.push({ key: "dream", kind: "dream", label: "夢", text: dream, due: "", empty: !dream, done: false });

  // 大きな目標（active が無ければ、達成した最新の物）
  const lg = longGoal(pg) ?? latestDone(pg, "long");
  rows.push(
    mk("long", lg, lg?.due ? fmtYM(lg.due) : "", {
      gradeLine: gradeLine && !gradeInYear ? gradeLine : undefined,
    })
  );

  // 足した段
  for (const g of midShown(pg)) rows.push(mk("mid", g, g.due ? fmtYM(g.due) : ""));

  // 今年：active と、達成した物（3 つまでに収まるぶん）
  const ya = yearGoals(pg);
  const yd = pg.goals
    .filter((g) => g.level === "year" && g.status === "done")
    .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
    .slice(0, Math.max(0, MAX_YEAR - ya.length));
  const ys = [...ya, ...yd];
  if (ys.length === 0) {
    rows.push(mk("year", undefined, "", { gradeLine: gradeInYear ? gradeLine : undefined }));
  } else {
    ys.forEach((g, i) =>
      rows.push(mk("year", g, g.due ? fmtYM(g.due) : "", { gradeLine: gradeInYear && i === 0 ? gradeLine : undefined }))
    );
  }

  // 今月・今週（その期間の active。無ければ、その期間に達成した物）
  const ym = monthOf(today);
  const mg = monthGoalFor(pg, ym) ?? pg.goals.find((g) => g.level === "month" && g.status === "done" && g.period === ym);
  rows.push(mk("month", mg, fmtMonthOnly(ym)));
  const mon = weekStart(today);
  const wg = weekGoalFor(pg, today) ?? pg.goals.find((g) => g.level === "week" && g.status === "done" && g.period === mon);
  rows.push(mk("week", wg, fmtWeekRange(mon), { ifThen: wg?.ifThen }));

  // 今日
  rows.push({ key: "today", kind: "today", label: "今日", text: "", due: fmtDayWd(today), empty: false, done: false });
  return rows;
}

function latestDone(pg: PlayerGoals, level: GoalLevel): Goal | undefined {
  return pg.goals
    .filter((g) => g.level === level && g.status === "done")
    .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))[0];
}

/** はじめての設定がまだ終わっていないか（終えておらず、今週の目標をまだ 1 つも書いていない。何か書いてあるとき） */
export function setupUnfinished(pg: PlayerGoals, profile: PlayerProfile): boolean {
  if (pg.setupDone) return false;
  if (pg.goals.some((g) => g.level === "week")) return false;
  return !!(profile.career.futureGoal ?? "").trim() || pg.goals.length > 0;
}
/**
 * 設定の入口の名前：途中まで書いた（「あとで書く」を押した・目標を 1 つでも保存した）なら「続きを書く」、
 * 進路の夢があるだけで設定を始めていなければ「目標を決める」（判断 18・27）
 */
export function setupEntryLabel(pg: PlayerGoals): string {
  return pg.setupStarted || pg.goals.length > 0 ? "続きを書く" : "目標を決める";
}

/** 何も無いか（夢が無く、「変えた」以外の目標も 1 つも無い。「目標はまだありません」。判断 13） */
export function isBlank(pg: PlayerGoals, profile: PlayerProfile): boolean {
  const dream = (profile.career.futureGoal ?? "").trim();
  return !dream && !pg.goals.some((g) => g.status !== "changed");
}


/* ===================== 入れ子の枠（goals-nest） ===================== */
/*
 * 目標の画面の「入れ子の枠＋数字」（specs/goals-nest.md）が使う純粋な関数。
 * どれも引数で受け取った物だけから計算する（Date.now()・localStorage を読まない。今日は today: string）。
 * 数字はどれも本人の過去の値だけ（順位・平均との差・連続は出さない）。
 */

const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (date: string): [number, number, number] => {
  const [y, m, d] = date.split("-").map(Number);
  return [y, m, d];
};
/** 日付どうしの日数の差（b − a）。夏時間に左右されないよう UTC で数える */
function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = ymd(a);
  const [by, bm, bd] = ymd(b);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}
const avgRound = (xs: number[]): number | null =>
  xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null;

/* ---------- 年度・期間 ---------- */

/** その日が入る年度の始まりの年（4〜12 月はその年、1〜3 月は前の年） */
export function fiscalYearOf(date: string): number {
  const [y, m] = ymd(date);
  return m >= 4 ? y : y - 1;
}
/** その日が入る年度の始め（4/1）。終わり（3/31）は既存の schoolYearEnd */
export function schoolYearStart(today: string): string {
  return `${fiscalYearOf(today)}-04-01`;
}
export interface Span {
  /** 始め・終わり（どちらもその日を含む。YYYY-MM-DD） */
  start: string;
  end: string;
  /** 過ぎた割合 0〜1（始めより前は 0、終わりより後は 1）。時間の経過であって目標の進みではない */
  progress: number;
  /** 終わりまでの日数（終わりの日は 0。過ぎたら 0） */
  daysLeft: number;
}
/** 期間のうち過ぎた割合＝今日より前の日数 ÷ 期間の日数（始めの日は 0。今日の分は数えない。終わりの日の次の日から 1） */
export function spanOf(start: string, end: string, today: string): Span {
  const total = Math.max(1, dayDiff(start, end) + 1);
  const passed = dayDiff(start, today);
  return {
    start,
    end,
    progress: Math.min(1, Math.max(0, passed / total)),
    daysLeft: Math.max(0, dayDiff(today, end)),
  };
}
/** 今年度（4/1〜3/31）の期間 */
export function yearSpan(today: string): Span {
  return spanOf(schoolYearStart(today), schoolYearEnd(today), today);
}
/** 今月の期間（1 日〜末日） */
export function monthSpan(today: string): Span {
  const ym = monthOf(today);
  return spanOf(`${ym}-01`, monthEnd(ym), today);
}
/** 今週の期間（月曜〜日曜） */
export function weekSpan(today: string): Span {
  const mon = weekStart(today);
  return spanOf(mon, addDaysStr(mon, 6), today);
}
/** 大きな目標の期限（YYYY-MM-DD。月だけの期限は月末にそろえる）まで・今の学校の入学の年度の 4/1 からの時間の線。学年が分からなければ null。期限が無ければ null（既定の期限は longStats が決める） */
export function longSpan(
  today: string,
  grade: number | null | undefined,
  due: string | undefined
): Span | null {
  if (typeof grade !== "number" || grade < 1) return null;
  if (!due || due.length < 7) return null;
  const startY = fiscalYearOf(today) - (grade - 1);
  return spanOf(`${startY}-04-01`, monthEnd(monthOf(due)), today);
}

/** その月（YYYY-MM）の前の月 */
export function prevMonthOf(ym: string): string {
  return monthOf(addDaysStr(`${ym}-01`, -1));
}
/** その月（YYYY-MM）と 1 日でも重なる週の月曜の一覧（月曜始まり。4〜6 個） */
export function weeksOverlappingMonth(ym: string): string[] {
  const end = monthEnd(ym);
  const out: string[] = [];
  for (let m = weekStart(`${ym}-01`); m <= end; m = addDaysStr(m, 7)) out.push(m);
  return out;
}

/* ---------- 週・月の目標と見直しの印 ---------- */

/** 見直しの印：できた・半分・まだ・見直していない（none）。目標が無い・まだ見直す時でない物は null */
export type GoalMark = GoalReview | "none" | null;

/** その週（月曜）の目標：続けている物を先に、無ければ達成した物（「変えた」は除く） */
export function weekGoalOf(pg: PlayerGoals, monday: string): Goal | undefined {
  const w = pg.goals.filter((g) => g.level === "week" && g.period === monday && g.status !== "changed");
  return w.find((g) => g.status === "active") ?? w.find((g) => g.status === "done");
}
/** その月（YYYY-MM）の目標：続けている物を先に、無ければ達成した物 */
export function monthGoalOf(pg: PlayerGoals, ym: string): Goal | undefined {
  const w = pg.goals.filter((g) => g.level === "month" && g.period === ym && g.status !== "changed");
  return w.find((g) => g.status === "active") ?? w.find((g) => g.status === "done");
}
/** 見直しの印。見直しがあればその結果。無くても「達成した」で閉じた目標は done。それ以外は「目標があって期間が過ぎている」ときだけ none、ほかは null */
export function markOf(goal: Goal | undefined, over: boolean): GoalMark {
  if (!goal) return null;
  if (goal.review) return goal.review;
  if (goal.status === "done") return "done";
  return over ? "none" : null;
}

/* ---------- 区切りの升 ---------- */

/** (a) 学校の年度の升 */
export interface YearCell {
  /** 年度の始まりの年（2026 年度なら 2026） */
  year: number;
  /** 「中1」。学校の区分をこえる年度は西暦 4 桁 */
  label: string;
  /** 下の段：「済」「今年度」。先は空 */
  sub: "済" | "今年度" | "";
  now: boolean;
  past: boolean;
}
/**
 * 今の学校の 1 年生の年度から、大きな目標の期限が入る年度までの升（多くて 6。今の年度は必ず入れる）。
 * 学年が無ければ空。期限が無いときは今の学校の卒業の年度まで
 */
export function schoolYearCells(
  today: string,
  stage: SchoolStage,
  grade: number | null | undefined,
  longDue: string | undefined
): YearCell[] {
  const last = STAGE_GRADES[stage].length;
  if (typeof grade !== "number" || grade < 1 || grade > last) return [];
  const now = fiscalYearOf(today);
  const first = now - (grade - 1);
  let end = longDue && longDue.length >= 7 ? fiscalYearOf(`${longDue.slice(0, 7)}-01`) : now + (last - grade);
  if (end < now) end = now;
  let from = first;
  if (end - from + 1 > 6) {
    // 6 升に収める：今の年度が入る範囲で、前から落とす
    from = Math.min(now, end - 5);
    end = from + 5;
  }
  const cells: YearCell[] = [];
  for (let y = from; y <= end; y++) {
    const n = y - first + 1;
    cells.push({
      year: y,
      label: n <= last ? gradeLabel(stage, n) : String(y),
      sub: y < now ? "済" : y === now ? "今年度" : "",
      now: y === now,
      past: y < now,
    });
  }
  return cells;
}

/** (b) 今年度の 12 か月の升 */
export interface MonthCell {
  /** YYYY-MM */
  ym: string;
  /** 4〜12・1〜3 */
  month: number;
  now: boolean;
  /** いちばん古い目標の月より前（「使う前」。点線の枠・薄い字） */
  unused: boolean;
  goal?: Goal;
  /** 見直しの印（目標があって見直していなければ none。今月・先の月は見直し済みのときだけ） */
  mark: GoalMark;
}
/** いちばん古い月・週の目標の月（YYYY-MM）。無ければ undefined */
export function firstGoalMonth(pg: PlayerGoals): string | undefined {
  let best: string | undefined;
  for (const g of pg.goals) {
    if ((g.level !== "month" && g.level !== "week") || !g.period) continue;
    const ym = g.period.slice(0, 7);
    if (!best || ym < best) best = ym;
  }
  return best;
}
/** 今年度の 4 月〜3 月の 12 升 */
export function yearMonthCells(pg: PlayerGoals, today: string): MonthCell[] {
  const y = fiscalYearOf(today);
  const cur = monthOf(today);
  const first = firstGoalMonth(pg) ?? cur;
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((i + 3) % 12) + 1;
    const ym = `${m >= 4 ? y : y + 1}-${pad2(m)}`;
    const goal = monthGoalOf(pg, ym);
    return { ym, month: m, now: ym === cur, unused: ym < first, goal, mark: markOf(goal, ym < cur) };
  });
}

/** (c) 今月の週の升 */
export interface WeekCell {
  /** 月曜（YYYY-MM-DD） */
  monday: string;
  /** 「11/23」 */
  label: string;
  now: boolean;
  past: boolean;
  goal?: Goal;
  mark: GoalMark;
}
/** 今月と重なる週の升（過去と今週は押せる＝呼ぶ側が now || past で決める） */
export function monthWeekCells(pg: PlayerGoals, today: string): WeekCell[] {
  const cur = weekStart(today);
  return weeksOverlappingMonth(monthOf(today)).map((monday) => {
    const goal = weekGoalOf(pg, monday);
    const [, m, d] = ymd(monday);
    return { monday, label: `${m}/${d}`, now: monday === cur, past: monday < cur, goal, mark: markOf(goal, monday < cur) };
  });
}

/* ---------- 枠ごとの数字 ---------- */

/** その本人の、その期間（両端を含む）のノート */
function myNotesIn(notes: NotebookEntry[], playerId: string, from: string, to: string): NotebookEntry[] {
  return notes.filter((n) => n.playerId === playerId && n.date >= from && n.date <= to);
}
/** 練習ノートの達成度の平均（四捨五入。達成度の付いた練習ノートが無ければ null） */
export function achievementAvg(ns: NotebookEntry[]): number | null {
  return avgRound(ns.flatMap((n) => (n.kind === "practice" && typeof n.achievement === "number" ? [n.achievement] : [])));
}
/** 今日意識したことのある日の数 */
export function focusDayCount(ns: NotebookEntry[]): number {
  return new Set(ns.filter((n) => noteFocus(n)).map((n) => n.date)).size;
}

/** 今月の数字：ノートの数・意識した日・練習ノートの達成度の平均と前の月の平均 */
export interface MonthStats {
  ym: string;
  notes: number;
  focusDays: number;
  /** 練習ノートの達成度の平均（無ければ null＝升を出さない） */
  achievement: number | null;
  prevYm: string;
  /** 前の月の平均（無ければ null） */
  prevAchievement: number | null;
}
export function monthStats(notes: NotebookEntry[], playerId: string, today: string): MonthStats {
  const ym = monthOf(today);
  const prevYm = prevMonthOf(ym);
  const cur = myNotesIn(notes, playerId, `${ym}-01`, monthEnd(ym));
  const prev = myNotesIn(notes, playerId, `${prevYm}-01`, monthEnd(prevYm));
  return {
    ym,
    notes: cur.length,
    focusDays: focusDayCount(cur),
    achievement: achievementAvg(cur),
    prevYm,
    prevAchievement: achievementAvg(prev),
  };
}

/** 今年度の試合の数字（試合記録から） */
export interface YearMatchStats {
  /** 今年度の試合の数 */
  matches: number;
  /** 並び（lineup）のある試合の数（先発の分母。0 なら先発は出さない） */
  lineupMatches: number;
  /** そのうち本人が先発の数 */
  starts: number;
  goals: number;
  assists: number;
}
export function yearMatchStats(
  matches: MatchRecord[],
  playerId: string,
  today: string,
  /** その試合が本人の対象か（先発の分母だけを絞る。得点・アシスト・試合数は絞らない） */
  targets?: (m: MatchRecord) => boolean
): YearMatchStats {
  const from = schoolYearStart(today);
  // 今日までの試合だけ（先の日付の試合は数えない）
  const ms = matches.filter((m) => m.date >= from && m.date <= today);
  const withLineup = ms.filter(
    (m) => m.lineup && m.lineup.length > 0 && (!targets || targets(m) || m.lineup.some((l) => l.playerId === playerId))
  );
  return {
    matches: ms.length,
    lineupMatches: withLineup.length,
    starts: withLineup.filter((m) => m.lineup!.some((l) => l.playerId === playerId)).length,
    goals: ms.reduce((s, m) => s + m.goals.filter((g) => g.playerId === playerId).length, 0),
    assists: ms.reduce((s, m) => s + m.goals.filter((g) => g.assistPlayerId === playerId).length, 0),
  };
}

/** 週の見直しの並びの 1 つ */
export interface ReviewTrailItem {
  monday: string;
  goal: Goal;
  /** できた・半分・まだ・見直していない（過去の週なので none になりうる） */
  mark: GoalMark;
}
/** 今週より前の週の目標の、新しい方から max 個を古い順に（1 週に 1 つ。「変えた」は除く） */
export function reviewTrail(pg: PlayerGoals, today: string, max = 8): { items: ReviewTrailItem[] } {
  const cur = weekStart(today);
  const mondays = [...new Set(pg.goals.filter((g) => g.level === "week" && g.period && g.period < cur).map((g) => g.period!))].sort();
  const items: ReviewTrailItem[] = [];
  for (const monday of mondays) {
    const goal = weekGoalOf(pg, monday);
    if (goal) items.push({ monday, goal, mark: markOf(goal, true) });
  }
  return { items: items.slice(-max) };
}

/** 高校の枠の数字：時間の線・評定・第 1 志望 */
export interface LongStats {
  /** 時間の線（学年が分からなければ null＝出さない） */
  span: Span | null;
  /** 時間の線の終わりが、今の学校の卒業（3 月）と同じか。違えば見出しを「入学から期限まで」にする */
  toGraduation: boolean;
  /** 評定の合計。成績の目標があり通知表が 1 枚以上あるときだけ */
  rating: {
    /** いちばん新しい通知表の合計 */
    now: number;
    /** 目指す合計（neededSumFor） */
    target: number;
    /** あと何点（届いていれば 0） */
    remaining: number;
    /** 「中3 2学期まで」（期限が無ければ空） */
    until: string;
    /** 期限が今の学年なら true（ladderRows が成績の目標を今年の段に置く。数字は今年の枠に出す） */
    inYear: boolean;
  } | null;
  /** 第 1 志望（志望校の順位がいちばん上。無ければ null） */
  firstChoice: { school: string; status: ChoiceStatus; statusLabel: string } | null;
}
export function longStats(
  profile: PlayerProfile,
  stage: SchoolStage,
  player: Player | undefined,
  today: string,
  longDue: string | undefined
): LongStats {
  const gg = profile.gradeGoal;
  const cards = [...profile.reportCards].sort(compareCards);
  const latest = cards[cards.length - 1];
  const rating =
    gg.targetAvg != null && latest
      ? (() => {
          const now = ratingSum(latest);
          const target = neededSumFor(gg.targetAvg);
          return {
            now,
            target,
            remaining: Math.max(0, target - now),
            until: gg.deadlineGrade != null ? `${gradeTermLabel(stage, gg.deadlineGrade, gg.deadlineTerm)}まで` : "",
            inYear: player?.grade != null && gg.deadlineGrade === player.grade,
          };
        })()
      : null;
  const top = [...profile.career.choices].filter((c) => c.school.trim()).sort((a, b) => a.rank - b.rank)[0];
  const [gy, gm] = defaultLongDue(today, stage, player?.grade);
  const gradEnd = monthEnd(`${gy}-${pad2(gm)}`); // 今の学校を卒業する年の 3 月の末日
  const end = longDue && longDue.length >= 7 ? monthEnd(monthOf(longDue)) : gradEnd;
  return {
    span: longSpan(today, player?.grade, end),
    toGraduation: end === gradEnd,
    rating,
    firstChoice: top ? { school: top.school, status: top.status, statusLabel: CHOICE_STATUS_LABEL[top.status] } : null,
  };
}

/* ---------- 夢の面と積み上げ ---------- */

export interface DreamStats {
  /** いちばん古い週の目標の週の月曜 */
  since: string;
  /** そこから今週までの週の数（その週を 1 と数える） */
  weeks: number;
  /** その月曜から今日までの、本人のノートの数（全部の種類） */
  notes: number;
  /** そのうち今日意識したことのある日の数 */
  focusDays: number;
  /** 見直しの結果が付いた週の数（週ごとに 1 と数える） */
  reviewedWeeks: number;
}
/** 週の目標が 1 つも無ければ null（1 行を出さない） */
export function dreamStats(pg: PlayerGoals, notes: NotebookEntry[], playerId: string, today: string): DreamStats | null {
  const periods = pg.goals.filter((g) => g.level === "week" && g.period && g.status !== "changed").map((g) => g.period!);
  if (periods.length === 0) return null;
  const since = [...periods].sort()[0];
  const cur = weekStart(today);
  const mine = myNotesIn(notes, playerId, since, today);
  return {
    since,
    weeks: Math.max(1, Math.round(dayDiff(since, cur) / 7) + 1),
    notes: mine.length,
    focusDays: focusDayCount(mine),
    reviewedWeeks: new Set(pg.goals.filter((g) => g.level === "week" && g.period && g.review && g.status !== "changed").map((g) => g.period)).size,
  };
}

/* ---------- 達成度の動き・書いた日 ---------- */

export interface WeekAchievement {
  monday: string;
  /** 練習ノートの達成度のその週の平均（無い週は null＝線を切る） */
  avg: number | null;
}
/** 直近 weeks 週（今週を含む）の週ごとの達成度の平均。古い順 */
export function weeklyAchievement(notes: NotebookEntry[], playerId: string, today: string, weeks = 9): WeekAchievement[] {
  const cur = weekStart(today);
  return Array.from({ length: weeks }, (_, i) => {
    const monday = addDaysStr(cur, -7 * (weeks - 1 - i));
    return { monday, avg: achievementAvg(myNotesIn(notes, playerId, monday, addDaysStr(monday, 6))) };
  });
}
/**
 * 札：値のある週が 4 つ以上あるとき、新しい方の半分の平均 − 古い方の半分の平均（週の数は半分ずつ。奇数なら真ん中は除く）。
 * 5 以上高ければ「のびている」、−5 より大きく 5 未満なら「たもっている」、5 以上低ければ札なし
 */
export function achievementTrend(series: WeekAchievement[]): "のびている" | "たもっている" | null {
  const v = series.flatMap((s) => (s.avg == null ? [] : [s.avg]));
  if (v.length < 4) return null;
  const h = Math.floor(v.length / 2);
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const diff = mean(v.slice(v.length - h)) - mean(v.slice(0, h));
  return diff >= 5 ? "のびている" : diff > -5 ? "たもっている" : null;
}

/** 書いた日の濃さ：0 書いていない／1 書いた／2 今日意識したことも書いた／3 達成度 70% 以上。まだ来ていない日は null */
export type WriteLevel = 0 | 1 | 2 | 3 | null;
export interface WriteRow {
  monday: string;
  mark: GoalMark;
  /** 月〜日 */
  days: { date: string; level: WriteLevel }[];
}
/** 直近 weeks 週（今週を含む）の 週 × 7 日。古い順（上が古い） */
export function writeGrid(pg: PlayerGoals, notes: NotebookEntry[], playerId: string, today: string, weeks = 9): WriteRow[] {
  const cur = weekStart(today);
  return Array.from({ length: weeks }, (_, i) => {
    const monday = addDaysStr(cur, -7 * (weeks - 1 - i));
    const days = weekDays(notes, playerId, monday).map((d) => ({
      date: d.date,
      level: (d.date > today
        ? null
        : !d.written
        ? 0
        : (d.achievement ?? -1) >= 70
        ? 3
        : d.focus
        ? 2
        : 1) as WriteLevel,
    }));
    return { monday, mark: markOf(weekGoalOf(pg, monday), monday < cur), days };
  });
}


/* ===================== 目標のタブ（goal-tab §5-2） ===================== */
/*
 * 先週の見直し・月の週の数え方・今日の箱の候補など。どれも引数だけから計算する（今日は today: string）。
 * 今ある関数の中身は変えない（weeksOverlappingMonth・monthWeekCells は残す。使わなくなった物も消さない）。
 */

/** 先週の見直しがまだの目標（ちょうど先週の目標が active で review が無い）。無ければ undefined */
export function weekReviewDue(pg: PlayerGoals, today: string): Goal | undefined {
  const g = weekGoalOf(pg, addDaysStr(weekStart(today), -7));
  return g && g.status === "active" && !g.review ? g : undefined;
}
/** 先月の見直しがまだの目標（先月の目標が active で review が無い）。無ければ undefined */
export function monthReviewDue(pg: PlayerGoals, today: string): Goal | undefined {
  const g = monthGoalOf(pg, prevMonthOf(monthOf(today)));
  return g && g.status === "active" && !g.review ? g : undefined;
}

/** その週の木曜の月（YYYY-MM）。週は、日数の多い方の月に入れる */
export function weekMonthOf(monday: string): string {
  return monthOf(addDaysStr(monday, 3));
}
/** 木曜がその月にある週の月曜（4 つか 5 つ）。月をまたぐ週が 2 つの月に出ない */
export function weeksOfMonth(ym: string): string[] {
  const end = monthEnd(ym);
  const out: string[] = [];
  for (let m = addDaysStr(weekStart(`${ym}-01`), -7); m <= end; m = addDaysStr(m, 7)) {
    if (weekMonthOf(m) === ym) out.push(m);
  }
  return out;
}
/** weeksOfMonth の升。ym が今日の月で今週がその並びに無ければ（月の変わり目）、今週を足す */
export function weekCellsOf(pg: PlayerGoals, ym: string, today: string): WeekCell[] {
  const cur = weekStart(today);
  const mondays = weeksOfMonth(ym);
  if (ym === monthOf(today) && !mondays.includes(cur)) mondays.push(cur);
  mondays.sort();
  return mondays.map((monday) => {
    const goal = weekGoalOf(pg, monday);
    const [, m, d] = ymd(monday);
    return { monday, label: `${m}/${d}`, now: monday === cur, past: monday < cur, goal, mark: markOf(goal, monday < cur) };
  });
}
/** 「できた週 x / y」：升のうち、過ぎた週で目標のある週の数（total）と、そのうち見直しが「できた」の数（done） */
export function monthWeekScore(pg: PlayerGoals, ym: string, today: string): { done: number; total: number } {
  const cells = weekCellsOf(pg, ym, today).filter((c) => c.past && c.goal);
  return { total: cells.length, done: cells.filter((c) => c.mark === "done").length };
}
/** その週の 7 日の、今日の箱の 3 択の数 */
export function dayMarkCounts(pg: PlayerGoals, monday: string): { done: number; half: number; notyet: number } {
  const out = { done: 0, half: 0, notyet: 0 };
  for (let i = 0; i < 7; i++) {
    const m = pg.days?.[addDaysStr(monday, i)]?.mark;
    if (m) out[m] += 1;
  }
  return out;
}
/**
 * 今日の箱の候補の文。今週の月曜から昨日までを新しい順に見て、その日のノートの「今日意識したこと」→
 * 無ければ days[日].focus の、最初に見つかった文（from:"prev"）。見つからなければ今週の目標の文（from:"week"）。
 * 見つかった文が今週の目標と同じなら from:"week"。今週の目標も無ければ none
 */
export function focusCandidate(
  pg: PlayerGoals,
  notes: NotebookEntry[],
  playerId: string,
  today: string
): { text: string; from: "prev" | "week" | "none"; date?: string } {
  const mon = weekStart(today);
  const wg = weekGoalOf(pg, mon);
  const wtext = (wg?.text ?? "").trim();
  const days = weekDays(notes, playerId, mon)
    .filter((d) => d.date < today)
    .reverse();
  for (const d of days) {
    const t = (d.focus || pg.days?.[d.date]?.focus || "").trim();
    if (!t) continue;
    return t === wtext ? { text: t, from: "week" } : { text: t, from: "prev", date: d.date };
  }
  return wtext ? { text: wtext, from: "week" } : { text: "", from: "none" };
}
/** その日にかかる・その選手が対象・ノートの対象の種類の予定を、開始の順に */
export function todayEventsFor(
  events: TeamEvent[],
  player: Player | undefined,
  groups: TeamGroup[],
  cats: EventCategory[],
  ymdStr: string
): TeamEvent[] {
  return events
    .filter((e) => occursOn(e, ymdStr) && (!player || eventTargetsPlayer(e, player, groups)) && eventNoteTarget(e, cats))
    .sort((a, b) => (eventStartKey(a) < eventStartKey(b) ? -1 : eventStartKey(a) > eventStartKey(b) ? 1 : 0));
}

/** 今日の箱：予定があって、開始の時刻を過ぎたか（終日・時刻なしは 0:00 から。予定が無ければ false） */
export function todayStarted(ev: TeamEvent | undefined, now: Date): boolean {
  return !!ev && eventPhase(ev, now) !== "before";
}
