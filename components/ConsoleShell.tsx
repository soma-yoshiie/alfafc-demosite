"use client";

import { Fragment, type ReactNode, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { loadNotifPrefs, loadNotifSeen } from "@/lib/storage";
import { chatBadge, noteBadge } from "@/lib/badges";
import { PLAN_INFO } from "@/lib/types";
import { useBoard } from "./BoardProvider";
import { useTeam } from "./TeamProvider";
import { useChatBadgeInput } from "./useChatBadgeInput";
import LogoMark from "./Logo";
import { useGoals } from "./GoalsProvider";
import { localDateStr } from "@/lib/dates";
import { weekReviewDue } from "@/lib/goals";
import {
  IconCalendarCheck,
  IconChat,
  IconPitch,
  IconTarget,
  IconCog,
  IconCone,
  IconFolder,
  IconLab,
  IconMatchup,
  IconMore,
  IconNote,
  IconSetPiece,
  IconUser,
  IconWhistle,
} from "./icons";

/* ===================== サブナビ（画面側からレールへ登録） ===================== */

/** サイドバーのチーム名：語の途中で折れないよう、「FC」「クラブ」などの直後（無ければ最初の空白の後ろ）に折り位置を入れる。
 *  FC／SC／AC は前後に英字が続かないとき（語として独立しているとき）だけ折り位置にする（SCORPIONS の SC では折らない）。
 *  折り位置が 1 つも無い（空白も FC も無い長い和名）ときは broken=false を返し、呼び出し側が 2 行の省略（.nobreak）に戻す */
function breakTeamName(name: string): { node: ReactNode; broken: boolean } {
  const m = name.match(/^(.*?(?:(?<![A-Za-z])(?:FC|SC|AC)(?![A-Za-z])|ＦＣ|クラブ))(\s*)(\S.*)$/);
  if (m) {
    return {
      broken: true,
      node: (
        <>
          {m[1]}
          {m[2]}
          <wbr />
          {m[3]}
        </>
      ),
    };
  }
  const i = name.search(/\s/);
  if (i > 0) {
    const rest = name.slice(i).trimStart();
    if (rest) {
      return {
        broken: true,
        node: (
          <>
            {name.slice(0, i)}{" "}
            <wbr />
            {rest}
          </>
        ),
      };
    }
  }
  return { node: name, broken: false };
}

export type ConsoleSubnavItem = {
  key: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  on: boolean;
  onSelect: () => void;
};

/** anchor はレール項目の key かつ board.screen の値と一致している必要がある（両方に一致しないと描画されない） */
type ScreenKey = ReturnType<typeof useBoard>["screen"];

export type ConsoleSubnav = { anchor: ScreenKey; items: ConsoleSubnavItem[] };

type ConsoleShellCtxValue = { setSubnav: (sub: ConsoleSubnav | null) => void };

const ConsoleShellContext = createContext<ConsoleShellCtxValue | null>(null);

/**
 * 現在の画面が、指定した anchor（レール項目の key = board.screen 値）の直下に
 * サブメニューを出したいとき呼ぶ。ConsoleShell の Provider が無い場合（テスト等）は no-op。
 * 登録の解除はアンマウント時のみ（更新のたびに null を挟まないので、
 * 非メモ化オブジェクトを渡しても setSubnav 側の同値比較で吸収され、レンダーループしない）。
 * 注意: 同値比較は key/label/badge/on/anchor のみ。onSelect は比較されないため、
 * 安定関数（useState セッター等）か ref 経由で最新を参照する形で渡すこと。
 */
export function useConsoleSubnav(sub: ConsoleSubnav | null): void {
  const ctx = useContext(ConsoleShellContext);
  useEffect(() => {
    if (ctx) ctx.setSubnav(sub);
  }, [ctx, sub]);
  useEffect(() => {
    if (!ctx) return;
    return () => ctx.setSubnav(null);
  }, [ctx]);
}

/* ===================== レール用ローカルアイコン ===================== */

function IconHome() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 11.5 12 4l9 7.5" />
      <path d="M5 10v10a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V10" />
    </svg>
  );
}

/** 下部タブ(.mtab)の1項目の定義。screens=このタブがアクティブになる画面、
 * target=タップ時の遷移先画面（mobile-redesign-v2 §1）。
 * スタッフ／選手それぞれ1つの配列にまとめ、順序・所属をここ1箇所で変えられるようにする */
type MtabDef = {
  key: string;
  label: string;
  icon: React.ReactNode;
  screens: ReadonlySet<ScreenKey>;
  target: ScreenKey;
};

/** スタッフ（コーチ）用：ホーム／コーチング／ノート／チーム／その他 の5つ（mobile-redesign-v2 §1） */
const STAFF_MTAB: readonly MtabDef[] = [
  { key: "home", label: "ホーム", icon: <IconHome />, target: "home", screens: new Set(["home"]) },
  {
    key: "coaching",
    label: "コーチング",
    icon: <IconWhistle />,
    target: "coaching",
    screens: new Set(["coaching", "board", "setpiece", "drill", "library"]),
  },
  { key: "notebook", label: "ノート", icon: <IconNote />, target: "notebook", screens: new Set(["notebook"]) },
  {
    key: "team",
    label: "チーム",
    icon: <IconCalendarCheck />,
    target: "team",
    screens: new Set(["team", "chat"]),
  },
  {
    key: "other",
    label: "その他",
    icon: <IconMore />,
    target: "other",
    screens: new Set(["other", "articles", "settings", "matchup"]),
  },
];

/** 選手・保護者用：ホーム／ノート／目標／チーム／マイページ／その他 の6つ（コーチングタブが無い。mobile-redesign-v2 §1。
 *  マイページ（内部の key は profile）は右から2番目＝player-hub §2-2。目標は goal-tab §2-2） */
const PLAYER_MTAB: readonly MtabDef[] = [
  {
    key: "home",
    label: "ホーム",
    icon: <IconHome />,
    target: "home",
    // mobile-redesign Phase D-1(C2-minor 観点1/§8-5-26)を踏襲：ホームから到達できる
    // board/drill/library もホーム扱いにして「現在地不明」を防ぐ（setpieceは「その他」へ）
    screens: new Set(["home", "board", "drill", "library"]),
  },
  { key: "notebook", label: "ノート", icon: <IconNote />, target: "notebook", screens: new Set(["notebook"]) },
  { key: "goals", label: "目標", icon: <IconTarget />, target: "goals", screens: new Set(["goals"]) },
  {
    key: "team",
    label: "チーム",
    icon: <IconCalendarCheck />,
    target: "team",
    screens: new Set(["team", "chat"]),
  },
  { key: "profile", label: "マイページ", icon: <IconUser />, target: "profile", screens: new Set(["profile"]) },
  {
    key: "other",
    label: "その他",
    icon: <IconMore />,
    target: "other",
    screens: new Set(["other", "articles", "settings", "setpiece"]),
  },
];

/** 同じタブの再タップ時、現在の画面のスクロールコンテナを先頭へ戻す（§8-5-27）。
 * 各画面はそれぞれ .scroll（または .libpane/.libmain 等）を主要な可動域として持つため、
 * body/windowではなくそれらの scrollTop をリセットする */
function scrollActiveScreenToTop(): void {
  if (typeof document === "undefined") return;
  const root = document.querySelector(".conmain") ?? document;
  root.querySelectorAll<HTMLElement>(".scroll, .libpane, .libmain").forEach((el) => {
    el.scrollTop = 0;
  });
  window.scrollTo(0, 0);
}

/* ===================== 本体 ===================== */

export default function ConsoleShell({ children }: { children: React.ReactNode }) {
  const board = useBoard();
  const goalsCtx = useGoals();
  const teamCtx = useTeam();
  const coach = board.auth.role === "coach";

  const [subnav, setSubnavState] = useState<ConsoleSubnav | null>(null);
  const lastSubnavRef = useRef<ConsoleSubnav | null>(null);
  const ctxValue = useRef<ConsoleShellCtxValue>({
    // 同値の再登録では setState しない（登録側の依存設計に依らず再レンダーループを防ぐ）
    setSubnav: (sub) => {
      const prev = lastSubnavRef.current;
      const same =
        prev === sub ||
        (!!prev &&
          !!sub &&
          prev.anchor === sub.anchor &&
          prev.items.length === sub.items.length &&
          prev.items.every(
            (p, i) =>
              p.key === sub.items[i].key &&
              p.label === sub.items[i].label &&
              p.badge === sub.items[i].badge &&
              p.on === sub.items[i].on
          ));
      if (same) return;
      lastSubnavRef.current = sub;
      setSubnavState(sub);
    },
  }).current;

  // 通知の既読はlocalStorage書き込みのみで状態が変わらないため、
  // saveNotifSeen が発火するイベントを購読してバッジを再計算する
  // 通知の設定（設定 §3-6）も同じ作法で購読する。ノートの通知を切ると数字は 0
  const [seenVer, setSeenVer] = useState(0);
  useEffect(() => {
    const bump = () => setSeenVer((v) => v + 1);
    window.addEventListener("alfa-notifseen", bump);
    window.addEventListener("alfa-notifprefs", bump);
    return () => {
      window.removeEventListener("alfa-notifseen", bump);
      window.removeEventListener("alfa-notifprefs", bump);
    };
  }, []);

  // ノートの入口の数字（lib/badges.ts。スタッフ＝未読の提出、選手・保護者＝未読のコメント＋未回答の配信）。
  // 通知の設定でノートを切っていれば 0
  const noteUnread = useMemo(() => {
    const identity = coach ? "coach" : "p:" + (board.auth.playerId ?? "");
    return noteBadge({
      role: board.auth.role,
      notebook: board.notebook,
      deliverables: board.deliverables,
      players: board.state.players,
      groups: teamCtx.groups,
      notifPrefs: loadNotifPrefs(),
      playerId: coach ? null : board.auth.playerId ?? null,
      seen: loadNotifSeen()[identity] ?? 0,
    });
  }, [coach, board.auth.role, board.auth.playerId, board.notebook, board.deliverables, board.state.players, teamCtx.groups, seenVer]);

  // チャットの入口の数字（PC レールのチャット・スマホ下部タブのチーム。lib/badges.ts）
  const chatInput = useChatBadgeInput();
  const chatUnread = useMemo(() => chatBadge(chatInput), [chatInput]);

  // goal-tab §2-3: 先週の見直しがまだの時、「目標」のタブとレールに青い点（選手だけ。帯と同じ weekReviewDue）
  const goalsPid = coach ? null : board.auth.playerId ?? null;
  const goalsPg = goalsPid ? goalsCtx.get(goalsPid) : null;
  const todayStr = localDateStr();
  const goalsDot = useMemo(() => !!goalsPg && !!weekReviewDue(goalsPg, todayStr), [goalsPg, todayStr]);

  // 下部タブ(.mtab)。項目数はスタッフ5・選手/保護者6（mobile-redesign-v2 §1・player-hub §2-2・goal-tab §2-2）。
  // 「ノート」はノートの数字、「チーム」はチャットの数字。STAFF_MTAB/PLAYER_MTABの並びが
  // そのままタブの並びになる（並び替えは配列の並びを変えるだけで済む）
  type MtabItem = {
    key: string;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    /** 青い点（数字なし。goal-tab §2-3） */
    dot?: boolean;
    on: boolean;
    onSelect: () => void;
  };
  const mtabItems: MtabItem[] = (coach ? STAFF_MTAB : PLAYER_MTAB).map((d) => ({
    key: d.key,
    label: d.label,
    icon: d.icon,
    badge: d.key === "notebook" ? noteUnread : d.key === "team" ? chatUnread : undefined,
    dot: d.key === "goals" && goalsDot,
    on: d.screens.has(board.screen),
    onSelect: () => board.setScreen(d.target),
  }));

  type Item = {
    key: string;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    dot?: boolean;
    onSelect: () => void;
  };
  type Entry = { sec?: string; item: Item };

  const entries: Entry[] = coach
    ? [
        { item: { key: "home", label: "ホーム", icon: <IconHome />, onSelect: () => board.setScreen("home") } },
        { sec: "コーチング", item: { key: "board", label: "戦術ボード", icon: <IconPitch />, onSelect: () => board.setScreen("board") } },
        { item: { key: "drill", label: "練習メニュー", icon: <IconCone />, onSelect: () => board.setScreen("drill") } },
        { item: { key: "setpiece", label: "セットプレーデザイン", icon: <IconSetPiece />, onSelect: () => board.setScreen("setpiece") } },
        { item: { key: "library", label: "ライブラリ", icon: <IconFolder />, onSelect: () => board.setScreen("library") } },
        { sec: "チーム", item: { key: "notebook", label: "サッカーノート", icon: <IconNote />, badge: noteUnread, onSelect: () => board.setScreen("notebook") } },
        { item: { key: "team", label: "チーム運営", icon: <IconCalendarCheck />, onSelect: () => board.setScreen("team") } },
        { item: { key: "chat", label: "チャット", icon: <IconChat />, badge: chatUnread, onSelect: () => board.setScreen("chat") } },
        // matchup-demo §1: 「その他」の先頭（スタッフだけ）
        { sec: "その他", item: { key: "matchup", label: "練習試合", icon: <IconMatchup />, onSelect: () => board.setScreen("matchup") } },
        { item: { key: "articles", label: "コーチラボ", icon: <IconLab />, onSelect: () => board.setScreen("articles") } },
        { item: { key: "settings", label: "設定", icon: <IconCog />, onSelect: () => board.setScreen("settings") } },
      ]
    : [
        { item: { key: "home", label: "ホーム", icon: <IconHome />, onSelect: () => board.setScreen("home") } },
        { item: { key: "notebook", label: "サッカーノート", icon: <IconNote />, badge: noteUnread, onSelect: () => board.setScreen("notebook") } },
        // goal-tab §2-2: サッカーノートの次。見直しがまだの時は右端に青い点
        { item: { key: "goals", label: "目標", icon: <IconTarget />, dot: goalsDot, onSelect: () => board.setScreen("goals") } },
        // ラベルはHomeMenuの選手向けタイルと揃える
        { item: { key: "team", label: "チーム", icon: <IconCalendarCheck />, onSelect: () => board.setScreen("team") } },
        // player-hub §2-2: チームの後・チャットの前（goal-tab §2-2: 表示名は「マイページ」。key は profile のまま）
        { item: { key: "profile", label: "マイページ", icon: <IconUser />, onSelect: () => board.setScreen("profile") } },
        { item: { key: "chat", label: "チャット", icon: <IconChat />, badge: chatUnread, onSelect: () => board.setScreen("chat") } },
        // settings-plan-a §5: 選手・保護者にも設定（アカウント・通知）。末尾
        { item: { key: "settings", label: "設定", icon: <IconCog />, onSelect: () => board.setScreen("settings") } },
      ];

  return (
    // 全画面再生(fullplay)中はレールを畳み、ビューポート基準のオーバーレイとズレないようにする
    <div className={`conshell${board.fullplay ? " fp" : ""}`}>
      <nav className="conrail" aria-label="メインナビゲーション">
        <div className="conbrand">
          {board.teamLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="conemblem" src={board.teamLogo} alt="" />
          ) : (
            // 未設定時は製品マークではなくクラブ名の頭文字（下部のALFA FOOTBALLと重複させない）
            <div className="conemblem empty" aria-hidden="true">
              {(board.state.teamName ?? "マイチーム").trim().charAt(0)}
            </div>
          )}
          <div className="conbrandtx">
            <div className={`conclub${breakTeamName(board.state.teamName ?? "マイチーム").broken ? "" : " nobreak"}`} title={board.state.teamName ?? "マイチーム"}>
              {breakTeamName(board.state.teamName ?? "マイチーム").node}
            </div>
            {coach && <div className="conbrand-team">{PLAN_INFO[board.plan].name}プラン</div>}
          </div>
        </div>

        {entries.map((e) => (
          <Fragment key={e.item.key}>
            {e.sec && <div className="connavsec">{e.sec}</div>}
            <button
              type="button"
              className={`conrail-item${board.screen === e.item.key ? " on" : ""}`}
              aria-current={board.screen === e.item.key ? "page" : undefined}
              onClick={e.item.onSelect}
            >
              {e.item.icon}
              <span>{e.item.label}</span>
              {!!e.item.badge && e.item.badge > 0 && (
                <span className="conrail-badge">{e.item.badge > 9 ? "9+" : e.item.badge}</span>
              )}
              {e.item.dot && <span className="conrail-dot" role="img" aria-label="ふり返りがあります" />}
            </button>
            {/* notebook-staff-redesign §2: items が空（スタッフのサッカーノート）なら枠ごと出さない */}
            {subnav && subnav.items.length > 0 && subnav.anchor === e.item.key && board.screen === subnav.anchor && (
              <div className="conrail-sub">
                {subnav.items.map((it) => (
                  <button
                    key={it.key}
                    type="button"
                    className={`conrail-item sub${it.on ? " on" : ""}`}
                    aria-current={it.on ? "page" : undefined}
                    onClick={it.onSelect}
                  >
                    {it.icon}
                    <span>{it.label}</span>
                    {!!it.badge && it.badge > 0 && (
                      <span className="conrail-badge">{it.badge > 9 ? "9+" : it.badge}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </Fragment>
        ))}

        <div className="conproduct">
          <span aria-hidden="true">
            <LogoMark uid="railprod" className="rail-mark" />
          </span>
          <div className="logo">ALFA<b> FOOTBALL</b></div>
        </div>

        <div className="conuser">
          {board.auth.name} ・ {coach ? "管理者" : "選手"}
        </div>
      </nav>
      <div className="conmain">
        <ConsoleShellContext.Provider value={ctxValue}>{children}</ConsoleShellContext.Provider>
      </div>
      {/* 下部タブ（スマホ常設）。PCでは打ち消しリセット(.mtab{display:none})で隠す。
          全画面再生(FullPlayOverlay/.fp)中は隠す（mobile-redesign §1-1） */}
      {!board.fullplay && (
        <nav className="mtab" aria-label="主要メニュー">
          {mtabItems.map((it) => (
            <button
              key={it.key}
              type="button"
              className={`mtab-item${it.on ? " on" : ""}`}
              aria-current={it.on ? "page" : undefined}
              aria-label={it.badge ? `${it.label} 未読${it.badge}件` : it.dot ? `${it.label} ふり返りがあります` : it.label}
              onClick={() => {
                // 「コーチング」「ホーム」はboard/setpiece等の下位画面も含めて
                // アクティブ表示になるため、再タップ判定は遷移先そのもの(=キー)と
                // board.screen の厳密一致で行う（下位画面からタブを押したときは
                // その集約画面へ遷移させ、既にその画面にいるときだけ先頭へ戻す）
                // hub-tiles §0-3: 同じタブの再タップは受け手（TeamHub／NotebookScreen）へも知らせる。
                // 先の画面・詳細にいれば目次へ戻り、目次にいれば何もしない（先頭へのスクロールはここ）
                if (board.screen === it.key) {
                  window.dispatchEvent(new CustomEvent("alfa-tabreselect", { detail: { key: it.key } }));
                  scrollActiveScreenToTop();
                  return;
                }
                it.onSelect();
              }}
            >
              {it.icon}
              <span>{it.label}</span>
              {!!it.badge && it.badge > 0 && (
                <span className="mtab-badge" aria-hidden="true">{it.badge > 9 ? "9+" : it.badge}</span>
              )}
              {it.dot && <span className="mtab-dot" aria-hidden="true" />}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
