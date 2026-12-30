"use client";

import { useEffect, useRef } from "react";
import type React from "react";
import type { RefObject } from "react";
import { useBoard } from "../BoardProvider";
import { stepDur, stepStartTime } from "@/lib/animation";
import { sceneName } from "@/lib/spFlow";
import { IconFlipH, IconMove, IconPause, IconPlay, IconUndo } from "../icons";
import type { PlacingRequest } from "@/lib/setPieceLayouts";
import type { Kick } from "./useKick";
import type { Moment, SpFlow, Stage } from "./useSpFlow";

function Undo({ flow }: { flow: SpFlow }) {
  return (
    <button type="button" className="spicon spundo" onClick={flow.undo} disabled={!flow.canUndo} aria-label="1つ戻す">
      <IconUndo />
      <span>戻す</span>
    </button>
  );
}

interface Strip3DProps {
  /** いま見えている場面 */
  at: number;
  /** 場面の名前。動きがまだ無ければ空 */
  names: string[];
  /** 名前の前に、番号を付ける */
  numbered?: boolean;
  /** 動きがまだ無いときの 1 行 */
  none: string;
  /** キック調整の間（直している場面だけを再生する） */
  kick?: Kick;
  /** 場面を押したときに飛ぶ所（盤面の秒）。省くと、その頭 */
  startOf?: RefObject<((step: number) => number) | null>;
  children?: React.ReactNode;
}

/** 3D の帯（セットプレーデザインと戦術ボード）。場面を押すと、その頭へ飛ぶ（時刻は 2D と共有） */
export function Strip3D({ at, names, numbered = false, none, kick, startOf, children }: Strip3DProps) {
  const board = useBoard();
  const { moves } = board.state;
  const last = names.length - 1;
  /** 「視差効果を減らす」の設定では、動かさずに、終わった形へ飛ぶ */
  const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const jump = (k: number) => {
    board.setActiveStep(k);
    const start = stepStartTime(moves, k);
    const from = startOf?.current?.(k) ?? start;
    // 場面の境目は次の場面に数えるので、その手前で止める（最後の場面は、ちょうど終わりまで）
    if (calm() && !kick) board.seek(start + stepDur(moves, k) - (k < last ? 0.001 : 0));
    // 頭のままなら、飛び直さない（動きの無い場面は長さが無く、時刻から引くと、隣の場面になる）
    else if (from > start) board.seek(from);
  };
  const toggle = () => {
    if (kick) kick.toggle();
    else if (board.isPlaying) board.stopPlay();
    else if (calm()) jump(last);
    else board.startPlay();
  };
  return (
    <div className="spstrip">
      <PlayButton playing={board.isPlaying} disabled={!names.length} onClick={toggle} />
      {names.length ? (
        <Chips at={at} count={names.length}>
          {names.map((name, i) => (
            <Chip key={i} on={at === i} num={numbered ? i + 1 : undefined} label={name} onClick={() => jump(i)} />
          ))}
        </Chips>
      ) : (
        <p className="spstripnote">{none}</p>
      )}
      {children}
    </div>
  );
}

export function PlayButton({ playing, disabled, onClick }: { playing: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="spplay" onClick={onClick} disabled={disabled} aria-label={playing ? "一時停止" : "再生"}>
      {playing ? <IconPause /> : <IconPlay />}
    </button>
  );
}

export function Chip({ on, num, label, onClick }: { on: boolean; num?: number; label: string; onClick: () => void }) {
  return (
    <button type="button" className={`spchip${on ? " on" : ""}`} aria-current={on ? "true" : undefined} onClick={onClick}>
      {num != null && <i>{num}</i>}
      {label}
    </button>
  );
}

/** 場面の並び。いまの場面が、いつも見える所に来る */
export function Chips({ at, count, children }: { at: Moment; count: number; children: React.ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current;
    const el = box?.querySelector<HTMLElement>("[aria-current]");
    if (!el || !box) return;
    box.scrollTo({ left: Math.max(0, el.offsetLeft - (box.clientWidth - el.offsetWidth) / 2), behavior: "smooth" });
  }, [at, count]);
  return (
    <div className="spchips" ref={row}>
      {children}
    </div>
  );
}

interface SpStripProps {
  flow: SpFlow;
  kick: Kick;
  stage: Stage;
  canEdit: boolean;
  /** 位置を選んでいる間（案内は、ピッチに重ねずに、ここに出す） */
  placing: PlacingRequest | null;
  onCancelPlacing: () => void;
  onReplace: (() => void) | null;
}

/** ピッチの下の帯（specs/setpiece-touch.md §3-2）。動き・3D＝再生と流れ、配置＝配置の道具 */
export default function SpStrip({ flow, kick, stage, canEdit, placing, onCancelPlacing, onReplace }: SpStripProps) {
  const board = useBoard();
  const st = board.state;
  const { w, n, moment, playingAt } = flow;
  const here: Moment = playingAt ?? moment;
  if (stage === "view3d")
    return (
      <Strip3D at={kick.step} names={w.flow.map((_, i) => sceneName(st, w.flow, i))} numbered none={canEdit ? "動きを描くと、再生できます" : "まだ動きがありません"} kick={kick.on ? kick : undefined}>
        {canEdit && <Undo flow={flow} />}
      </Strip3D>
    );

  if (placing) {
    return (
      <div className="spstrip ask">
        <p className="spstripnote" role="status">
          {placing.kind === "fk" ? "キックの位置を押してください" : "サイドラインを押してください"}
        </p>
        <button type="button" className="st-btn ghost" onClick={onCancelPlacing}>
          やめる
        </button>
      </div>
    );
  }

  if (stage === "layout") {
    return (
      <div className="spstrip">
        <div className="sptools">
          <Tool icon={<IconFlipH />} label="左右反転" onClick={board.flipSetPieceX} />
          <Tool icon={<span className="oppdot" />} label="相手を足す" onClick={board.addOpponent} />
          {onReplace && <Tool icon={<IconMove />} label="位置を選び直す" onClick={onReplace} />}
        </div>
        <Undo flow={flow} />
      </div>
    );
  }

  const chip = (m: Moment, label: string, num?: number) => (
    <Chip
      key={String(m)}
      on={here === m}
      num={num}
      label={label}
      onClick={() => {
        flow.setMoment(m);
        flow.setSel(typeof m === "number" ? (w.flow[m].ball ? { k: m, who: null } : { k: m, who: w.flow[m].runs[0].who }) : null);
      }}
    />
  );
  const over = w.flow[n - 1]?.ball?.kind === "shot";
  return (
    <div className="spstrip">
      <PlayButton playing={board.isPlaying} disabled={!n} onClick={flow.toggle} />
      {n ? (
        <Chips at={here} count={n}>
          {chip("start", "はじめ")}
          {w.flow.map((_, i) => chip(i, sceneName(st, w.flow, i), i + 1))}
          {chip("end", over || !canEdit ? "おわり" : "つづき")}
        </Chips>
      ) : (
        <p className="spstripnote">{!canEdit ? "まだ動きがありません" : stage === "draw" ? "ピッチに、線や図形を描けます" : "ボールか選手を、ピッチの上でドラッグ"}</p>
      )}
      {canEdit && <Undo flow={flow} />}
    </div>
  );
}

function Tool({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" className="spicon wide" onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
}
