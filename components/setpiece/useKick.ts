"use client";

/**
 * 3D の「キック調整」（specs/setpiece-touch.md §3-4）。1 つの場面のボールの、行き先・曲がり・高さを直す。
 * 直すと、その場面だけを見せて、もとの瞬間に戻る。受ける人・時間・後ろのつなぎは、2D の「動き」と同じ決まり
 * （lib/spFlow.ts の aimBall）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useBoard } from "../BoardProvider";
import { stepCountOf, stepDur, stepStartTime } from "@/lib/animation";
import { aimBall, bendOf, dimsOf } from "@/lib/spFlow";
import { moveKind, moveTrajectory, type BallTrajectory, type Move, type Point } from "@/lib/types";

export interface KickChange {
  target?: Point;
  /** 進む向きの右へのふくらみ（−0.7〜0.7） */
  curve?: number;
  trajectory?: BallTrajectory;
}

export interface Kick {
  on: boolean;
  open: () => void;
  close: () => void;
  /** 直している場面の番号（閉じている間は、いま見えている場面） */
  step: number;
  /** その場面のキック（まだ線が無ければ null） */
  move: Move | null;
  /** その場面が、キックの場面か、まだボールの線が無い場面か（ドリブルの場面では直せない） */
  able: boolean;
  curve: number;
  height: BallTrajectory;
  /** 直す。show なら、直した後に見せる（つまみを動かしている間は false） */
  aim: (step: number, change: KickChange, show?: boolean) => void;
  /** 直している場面だけを見せる・止める */
  toggle: () => void;
  replay: () => void;
}

/** 蹴り終わった形を見せてから、もとの瞬間に戻るまで（ms） */
const HOLD_MS = 650;

export function useKick(): Kick {
  const board = useBoard();
  const st = board.state;
  const [on, setOn] = useState(false);
  const step = Math.min(on ? board.activeStep : board.viewStep, stepCountOf(st.moves, st.stepCount) - 1);
  const here = st.moves.filter((m) => (m.step ?? 0) === step);
  const move = here.find((m) => m.actor === "ball" && moveKind(m) !== "dribble") ?? null;

  const { isPlaying, playRange, stopPlay, setActiveStep } = board;
  const latest = useRef({ moves: st.moves, step });
  latest.current = { moves: st.moves, step };
  /** 1 つの場面だけを見せている間か */
  const showing = useRef(false);
  const back = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settle = useCallback(() => {
    showing.current = false;
    if (back.current) clearTimeout(back.current);
  }, []);
  const replay = useCallback(() => {
    const { moves, step: k } = latest.current;
    const from = stepStartTime(moves, k);
    const dur = stepDur(moves, k);
    settle();
    if (dur <= 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    showing.current = true;
    playRange(from, from + dur);
  }, [playRange, settle]);
  useEffect(() => {
    if (isPlaying || !showing.current) return;
    showing.current = false;
    back.current = setTimeout(() => setActiveStep(latest.current.step), HOLD_MS);
  }, [isPlaying, setActiveStep]);
  useEffect(() => settle, [settle]);
  // 直した盤面が出来てから見せる（直す前の秒で再生しないように）
  const [asked, ask] = useState(0);
  const replayRef = useRef(replay);
  replayRef.current = replay;
  useEffect(() => {
    if (asked) replayRef.current();
  }, [asked]);

  const aim = (k: number, change: KickChange, show = false) => {
    const done = aimBall(board.stateRef.current, k, change);
    if (!done) return;
    if (show) setActiveStep(k);
    board.editSetPiece(done.patch);
    if (done.dropped) board.toast(`後ろの${done.dropped}つのプレーを消しました`);
    if (show) ask((v) => v + 1);
  };
  return {
    on,
    open: () => {
      settle();
      stopPlay();
      setActiveStep(step);
      setOn(true);
    },
    close: () => {
      settle();
      setOn(false);
    },
    step,
    move,
    able: move != null || !here.some((m) => moveKind(m) === "dribble"),
    curve: move ? bendOf(move.path, dimsOf(st)) : 0,
    height: move ? moveTrajectory(move) : "ground",
    aim,
    toggle: () => {
      if (!isPlaying) return replay();
      settle();
      stopPlay();
    },
    replay,
  };
}
