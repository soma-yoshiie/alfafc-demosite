"use client";

/**
 * 流れ（lib/spFlow.ts）と画面をつなぐ：いま見ている瞬間・選んでいる物・再生・1つ戻す（specs/setpiece-touch.md §3-2・§6）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useBoard } from "../BoardProvider";
import { eraseBall, eraseRun, flowPatch, readFlow, sameMoves, writeFlow, type Flow, type FlowBase, type Pose, type Who, type Written } from "@/lib/spFlow";
import type { BoardState, Move, Point } from "@/lib/types";
import { makeTrack, trackPos, type Track } from "@/lib/sp2d/ballPos";

/** start = 最初の形、数字 = その場面が始まる瞬間、end = 全部が終わった形 */
export type Moment = "start" | "end" | number;
/** 選んでいる物。who が null なら、その場面のボールのプレー */
export interface Sel {
  k: number;
  who: Who | null;
}
export type Stage = "layout" | "move" | "draw" | "view3d";

const NOTHING: Track = { moves: [], plays: [] };

export interface SpFlow {
  /** つなぎ直した流れと、その秒 */
  w: Written;
  n: number;
  moment: Moment;
  setMoment: (m: Moment) => void;
  sel: Sel | null;
  setSel: (s: Sel | null) => void;
  /** いま見えている瞬間の形 */
  pose: Pose;
  /** 通しで再生している場面（止まっている時と、1 つの場面だけを見せている時は null） */
  playingAt: number | null;
  /** 再生の途中で止めてある */
  paused: boolean;
  /** 1 つの場面を見せ終わって、もとの瞬間に戻る前 */
  holding: boolean;
  /** いま見えている丸・ボールの場所 */
  shownPos: (actor: Who | "ball") => Point;
  edit: (flow: Flow, next: { moment?: Moment; sel?: Sel | null; play?: number; base?: Partial<FlowBase> }) => void;
  erase: (s: Sel) => void;
  toggle: () => void;
  playAll: () => void;
  /** 再生をやめて、いまの瞬間の形に戻す */
  settle: () => void;
  /** 丸を、いま見せている形に置き直す（縮尺を変えた時・つかむのをやめた時） */
  repose: () => void;
  undo: () => void;
  canUndo: boolean;
}

const TRACKED = ["slots", "opponents", "ball", "holder", "moves", "stepCount", "drawings", "shapes", "setPiece", "guides"] as const;

/** 直した所を覚えて、1 つずつ戻す。画面を開いている間だけ。新しく作った時・届いた物を読み込んだ時は、その前の盤面まで戻せる
 * （ライブラリの物を開いた時は、そこから。前の盤面へ戻すと、開いた物を上書きしてしまう）。
 * bunch＝続けて変わった物を、ひとまとめにする（3D のキック調整は、指を動かすたびに盤面が変わる） */
function useUndo(bunch: boolean): { undo: () => boolean; canUndo: boolean; quiet: () => void } {
  const board = useBoard();
  const st = board.state;
  const seq = board.spDocSeq;
  const id = board.currentSetPieceId;
  const last = useRef({ st, seq, id });
  /** doc は、別の文書へ戻る時だけ：その文書の保存の id */
  const stack = useRef<{ st: BoardState; doc?: string | null }[]>([]);
  const skip = useRef(false);
  const at = useRef(0);
  const [depth, setDepth] = useState(0);
  useEffect(() => {
    const was = last.current;
    last.current = { st, seq, id };
    if (was.seq !== seq) {
      stack.current = id == null ? [{ st: was.st, doc: was.id }] : [];
      skip.current = false;
      setDepth(stack.current.length);
      return;
    }
    const changed = TRACKED.filter((k) => was.st[k] !== st[k]);
    if (!changed.length) return;
    if (skip.current) {
      skip.current = false;
      return;
    }
    const now = performance.now();
    // 図形を引っぱっている間・文字を打っている間も、続けて変わる
    const shaping = changed.length === 1 && changed[0] === "shapes" && was.st.shapes?.length === st.shapes?.length;
    const running = (bunch || shaping) && now - at.current < 600;
    at.current = now;
    if (running && stack.current.length) return;
    stack.current = [...stack.current.slice(-59), { st: was.st }];
    setDepth(stack.current.length);
  }, [st, seq, id, bunch]);
  const { rewindSetPiece } = board;
  const undo = useCallback(() => {
    const back = stack.current.pop();
    if (!back) return false;
    skip.current = true;
    rewindSetPiece(back.st, back.doc);
    setDepth(stack.current.length);
    return true;
  }, [rewindSetPiece]);
  /** 次の変化は、覚えない */
  const quiet = useCallback(() => void (skip.current = true), []);
  return { undo, canUndo: depth > 0, quiet };
}

/** carry = 丸からボールまでのずれ（盤面の %）。縮尺で変わるので、ピッチが書き込む */
export function useSpFlow(stage: Stage, carry: React.RefObject<Point>): SpFlow {
  const board = useBoard();
  const st = board.state;
  const shown = stage !== "view3d";
  const { moves, stepCount, slots, opponents, ball, holder, setPiece } = st;
  const w = useMemo(
    () => writeFlow(readFlow({ moves, stepCount, slots, opponents, ball, holder, setPiece }), { slots, opponents, ball, holder, setPiece }),
    [moves, stepCount, slots, opponents, ball, holder, setPiece]
  );
  const n = w.flow.length;
  const [momentRaw, setMomentRaw] = useState<Moment>("end");
  const moment: Moment = n === 0 ? "end" : typeof momentRaw === "number" && momentRaw >= n ? "end" : momentRaw;
  const [selRaw, setSelRaw] = useState<Sel | null>(null);
  const sel = selRaw && w.flow[selRaw.k] && (selRaw.who == null ? w.flow[selRaw.k].ball : w.flow[selRaw.k].runs.some((r) => r.who === selRaw.who)) ? selRaw : null;
  const settled = moment === "end" ? n : moment === "start" ? 0 : moment;
  const momentRef = useRef(moment);
  momentRef.current = moment;
  const pose = w.poses[settled];

  const track = useRef<Track>(NOTHING);
  const wRef = useRef(w);
  wRef.current = w;
  const [playingAt, setPlayingAt] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  /** いまの再生：全部（null）か、1 つの場面だけか */
  const only = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---- 丸の置き場所の決め方を、BoardProvider の再生に渡す ----
  const { fieldView, placeActor, poseMoves, stateRef, getTime } = board;
  const locate = useCallback(
    (actor: Who | "ball", t: number, s: BoardState) => trackPos(actor, t > 1e5 ? -1 : t, track.current, s, carry.current ?? { x: 0, y: 0 }),
    [carry]
  );
  useLayoutEffect(() => {
    if (!shown) return;
    fieldView.current = "full";
    placeActor.current = (actor, t, _moves, s) => locate(actor, t, s);
    return () => {
      fieldView.current = null;
      placeActor.current = null;
      poseMoves.current = null;
    };
  }, [shown, fieldView, placeActor, poseMoves, locate]);
  useLayoutEffect(() => {
    if (shown) poseMoves.current = w.moves;
  }, [shown, w, poseMoves]);

  // ---- 「アニメ」のモード：場面だけの描き込みと、共通の再生が使う ----
  const wantAnim = (stage === "move" || stage === "draw") && n > 0;
  const { mode, openStudio, closeStudio, setActiveStep, showPose, stopPlay, isPlaying, playRange, startPlay } = board;
  useEffect(() => {
    if (wantAnim && mode !== "anim") openStudio();
    if (!wantAnim && mode === "anim") closeStudio();
  }, [wantAnim, mode, openStudio, closeStudio]);
  // 画面を離れる時は、ほかの画面が使う元の形に戻す
  const leave = useRef(closeStudio);
  leave.current = closeStudio;
  useEffect(() => () => leave.current(), []);

  // ---- 止まっている時の形 ----
  const still = !isPlaying && !paused && !holding;
  /** 直した物が盤面に入ってから、見せるプレー */
  const pending = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!shown || !still) return;
    if (mode === "anim") setActiveStep(Math.min(n - 1, settled));
    // すぐ後にそのプレーを見せる時は、始まる前の形で待つ
    track.current = stage === "layout" ? NOTHING : makeTrack(w, pending.current ?? settled);
    showPose(st, w.moves);
  }, [shown, still, stage, w, settled, st, mode, n, setActiveStep, showPose]);

  // ---- 再生 ----
  const setPause = (v: boolean) => {
    pausedRef.current = v;
    setPaused(v);
  };
  const run = useCallback(
    (from: number, one: boolean) => {
      const now = wRef.current;
      if (!now.flow.length) return;
      setPause(false);
      if (hold.current) clearTimeout(hold.current);
      only.current = one ? from : null;
      track.current = makeTrack(now, from);
      setHolding(one);
      setPlayingAt(one ? null : from);
      playRange(from === 0 && !one ? 0 : now.spans[from].first, one ? now.spans[from].end : null);
    },
    [playRange]
  );
  // 再生が終わった時（自分で止めた時は、その場で止めたまま）
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !isPlaying && !pausedRef.current) {
      setPlayingAt(null);
      if (only.current == null) setMomentRaw("end");
      // 途中の場面だけを見せた時は、終わった形を少し見せてから、もとの瞬間に戻る
      else hold.current = setTimeout(() => setHolding(false), typeof momentRef.current === "number" ? 650 : 0);
    }
    was.current = isPlaying;
  }, [isPlaying]);
  // いま、どの場面を再生しているか
  const { onTick } = board;
  useEffect(() => {
    if (!shown) return;
    onTick.current = (t) => {
      if (only.current != null) return;
      const spans = wRef.current.spans;
      let k = 0;
      while (k + 1 < spans.length && t >= spans[k + 1].from) k++;
      setPlayingAt((v) => (v == null || v === k ? v : k));
    };
    return () => {
      onTick.current = null;
    };
  }, [shown, onTick]);

  const settle = useCallback(() => {
    stopPlay();
    setPause(false);
    setPlayingAt(null);
    if (hold.current) clearTimeout(hold.current);
    setHolding(false);
  }, [stopPlay]);
  useEffect(() => () => void (hold.current && clearTimeout(hold.current)), []);
  const setMoment = useCallback(
    (m: Moment) => {
      settle();
      setMomentRaw(m);
    },
    [settle]
  );

  useEffect(() => {
    const k = pending.current;
    pending.current = null;
    if (k != null && k < w.flow.length && mode === "anim") run(k, true);
    else if (k != null && k < w.flow.length) pending.current = k;
  }, [w, mode, run]);

  const { editSetPiece } = board;
  const edit = useCallback<SpFlow["edit"]>(
    (flow, next) => {
      settle();
      const { written, ...patch } = flowPatch(stateRef.current, flow, next.base);
      pending.current = next.play ?? null;
      editSetPiece(patch);
      if (next.moment !== undefined) setMomentRaw(written.flow.length ? next.moment : "end");
      if (next.sel !== undefined) setSelRaw(next.sel);
    },
    [settle, stateRef, editSetPiece]
  );

  const { toast } = board;
  const erase = useCallback(
    (s: Sel) => {
      const now = wRef.current;
      if (s.who != null) {
        edit(eraseRun(now.flow, s.k, s.who), { sel: null });
        return;
      }
      const { flow, dropped } = eraseBall(now.flow, stateRef.current, s.k);
      edit(flow, { sel: null, moment: "end" });
      if (dropped) toast(`後ろの${dropped}つのプレーも消しました`);
    },
    [edit, stateRef, toast]
  );

  // 3D は、BoardProvider の時刻をそのまま進める（止めた所・押した場面から）
  const { seek } = board;
  const playAll = useCallback(() => {
    if (shown) return run(0, false);
    seek(0);
    startPlay();
  }, [shown, run, seek, startPlay]);
  const toggle = useCallback(() => {
    if (!shown) return isPlaying ? stopPlay() : startPlay();
    if (isPlaying) {
      setPause(true);
      stopPlay();
      return;
    }
    if (pausedRef.current) {
      setPause(false);
      only.current = null;
      startPlay();
      return;
    }
    run(typeof moment === "number" ? moment : 0, false);
  }, [shown, isPlaying, stopPlay, startPlay, run, moment]);

  const history = useUndo(!shown);
  // 3D は、盤面の moves をそのまま読む。つなぎ直した物と違う時（前の作り方の文書・3D で置き直した後）は、盤面をそろえる
  // （同じ盤面を 2 度は書かない。人やボールを置き直した時は、動きの並びが同じでも、そろえ直す）
  const wrote = useRef<{ moves: Move[]; slots: unknown; opponents: unknown; ball: unknown } | null>(null);
  const { quiet } = history;
  useEffect(() => {
    if (shown || sameMoves(w.moves, moves)) return;
    const was = wrote.current;
    if (was && was.moves === moves && was.slots === slots && was.opponents === opponents && was.ball === ball) return;
    const { written, ...patch } = flowPatch(st, w.flow);
    wrote.current = { moves: written.moves, slots, opponents, ball };
    quiet();
    editSetPiece(patch);
  }, [shown, w, moves, slots, opponents, ball, st, quiet, editSetPiece]);
  const undo = useCallback(() => {
    settle();
    if (history.undo()) {
      setSelRaw(null);
      setMomentRaw((m) => (m === "start" ? m : "end"));
    }
  }, [settle, history]);

  const shownPos = useCallback((actor: Who | "ball") => locate(actor, still ? 1e6 : getTime(), stateRef.current), [locate, still, getTime, stateRef]);
  const { applyPlayhead } = board;
  const repose = useCallback(() => {
    if (still) showPose(stateRef.current, wRef.current.moves);
    else if (!isPlaying) applyPlayhead(getTime());
  }, [still, isPlaying, showPose, applyPlayhead, getTime, stateRef]);

  return {
    w,
    n,
    moment,
    setMoment,
    sel,
    setSel: setSelRaw,
    pose,
    playingAt: isPlaying || paused ? playingAt : null,
    paused,
    holding,
    shownPos,
    edit,
    erase,
    toggle,
    playAll,
    settle,
    repose,
    undo,
    canUndo: history.canUndo,
  };
}
