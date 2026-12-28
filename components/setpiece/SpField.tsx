"use client";

/**
 * セットプレーのピッチ（specs/setpiece-touch.md §2・§4）。
 * 実寸の比のピッチを、縮尺を変えて見せる。つかんだ物と、離した所で、ドリブル・パス・シュート・走りが決まる。
 * 指の扱いは、丸ごとではなくピッチの側でまとめて受ける（小さい丸でも、いちばん近い物をつかむ）。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { useBoard } from "../BoardProvider";
import FormatBar from "../FormatBar";
import GuideLayer from "../GuideLayer";
import PenLayer from "../PenLayer";
import ShapesLayer from "../ShapesLayer";
import { carryPos } from "@/lib/animation";
import { classifyWheelGesture } from "@/lib/setPiece3d";
import type { PlacingRequest } from "@/lib/setPieceLayouts";
import {
  ballName,
  bendOf,
  claimLast,
  dimsOf,
  distM,
  drawBall,
  drawRun,
  everyone,
  goalY,
  isOwn,
  judge,
  kickerOf,
  moveEnd,
  relink,
  setBend,
  tidyPath,
  type FlowBall,
  type FlowBase,
  type Pose,
  type Who,
} from "@/lib/spFlow";
import { oppIndex, type Point } from "@/lib/types";
import { discPx, frame, fromM, goalTop, keepIn, rangeOf, tight, toBoard, toM, toScreen, viewOf, type Cam, type Shown, type Size } from "@/lib/sp2d/camera";
import { distTo, lengthOf, pointAt } from "@/lib/sp2d/lines";
import { clearNames, numbersOf, whoName } from "@/lib/sp2d/labels";
import { SpDraft, type DraftHandle } from "./SpDraft";
import { Markings, SpLines } from "./SpLines";
import SpRange from "./SpRange";
import { SpTokens } from "./SpTokens";
import type { Sel, SpFlow, Stage } from "./useSpFlow";

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const last = <T,>(a: readonly T[]): T => a[a.length - 1];
const away = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
/** これより低い枠では、見る範囲のボタンを 1 つにまとめる（スマホのブラウザ） */
const LOW_VIEW = 420;

type Hit = { type: "ball" } | { type: "who"; who: Who } | { type: "end" | "bend"; k: number } | { type: "line"; sel: Sel };

/** つかんでいる間のふるまい。f は、枠の左上からの指の場所（px） */
interface Drag {
  move: (f: Point) => void;
  drop: () => void;
}

export interface SpFieldProps {
  flow: SpFlow;
  carry: React.RefObject<Point>;
  stage: Stage;
  canEdit: boolean;
  /** 「動かす」で選んだ側（配置の段だけ） */
  moveMode: "both" | "own" | "opp";
  /** 「全体」を押したか。押すまでは、小さい枠では wide で開く（3D から戻っても残るように、外で持つ） */
  whole: boolean;
  onWhole: () => void;
  placing: PlacingRequest | null;
  onPlace: (p: Point) => void;
}

export default function SpField({ flow, carry, stage, canEdit: mayEdit, moveMode, whole, onWhole, placing, onPlace }: SpFieldProps) {
  const board = useBoard();
  const st = board.state;
  const { stateRef, drawCenter, pitchRef, registerToken, fullplay } = board;
  const canEdit = mayEdit && !fullplay;
  const d = dimsOf(st);
  const { w, moment, pose } = flow;

  /* ---------------- 見せる範囲 ---------------- */
  const view = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  const [cam, setCam] = useState<Cam | null>(null);
  const camRef = useRef<Cam | null>(null);
  /** 見せている範囲。手で動かした・広げた後は null */
  const [range, setRange] = useState<Shown | null>(() => rangeOf(st.pitchView));
  const glide = useRef(0);
  const { repose } = flow;

  const paint = useCallback(
    (c: Cam) => {
      camRef.current = c;
      const f = pitchRef.current;
      const s = sizeRef.current;
      if (!f) return;
      const disc = discPx(c.k);
      f.style.width = `${d.pitchWidthM * c.k}px`;
      f.style.height = `${d.pitchLengthM * c.k}px`;
      f.style.transform = `translate(${s.w / 2 - c.x * c.k}px, ${s.h / 2 - c.y * c.k}px)`;
      f.style.setProperty("--d", `${disc}px`);
      f.style.setProperty("--b", `${Math.round(clamp(1.5 * c.k, 15, 20))}px`);
      carry.current = {
        x: ((disc * 0.275 + 5.5) * 100) / (d.pitchWidthM * c.k),
        y: ((disc * 0.375 + 6.5) * 100) / (d.pitchLengthM * c.k),
      };
      const mid = fromM(c, d);
      drawCenter.current = { x: clamp(mid.x, 12, 88), y: clamp(mid.y, 8, 90) };
    },
    [d, carry, pitchRef, drawCenter]
  );
  useEffect(() => () => void (drawCenter.current = null), [drawCenter]);

  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    const measure = () => setSize((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const showing: Shown | null = placing ? "full" : range === "full" && !whole && size.h > 0 && tight(size, d) ? "wide" : range;
  // 一度 wide で開いたら、段を替えて枠の高さが少し変わっても、そのまま
  useEffect(() => {
    if (showing === "wide" && range !== "wide") setRange("wide");
  }, [showing, range]);
  /** 見る範囲のボタンを、左の隅に置くか。ボールと反対の側。そこに丸が隠れて、もう一方が空いていれば、もう一方 */
  const [left, setLeft] = useState(st.ball.x > 50);
  const corner = (c: Cam): boolean => {
    const s = now.current;
    const y = goalTop(s) ? size.h - 30 : 30;
    const r = discPx(c.k) * 0.2;
    const all = [...everyone(s), "ball" as const].map((x) => toScreen(rest(x), c, size, d));
    const w = size.h < LOW_VIEW ? 68 : 157;
    const hides = (onLeft: boolean) => {
      const x = onLeft ? 8 + w / 2 : size.w - 8 - w / 2;
      return all.some((p) => Math.hypot(Math.max(0, Math.abs(p.x - x) - w / 2), Math.max(0, Math.abs(p.y - y) - 22)) < r);
    };
    const far = s.ball.x > 50;
    return hides(far) && !hides(!far) ? !far : far;
  };
  const seen = useRef<Shown | null>(null);
  const now = useRef(st);
  now.current = st;
  useLayoutEffect(() => {
    sizeRef.current = size;
    if (!size.w || !size.h) return;
    cancelAnimationFrame(glide.current);
    const was = camRef.current;
    const to = showing || !was ? frame(showing ?? "full", now.current, size, d, rest("ball")) : keepIn(was, size, d);
    setLeft(corner(to));
    const slide = was != null && seen.current !== showing && showing != null;
    seen.current = showing;
    if (!slide) {
      paint(to);
      setCam(to);
      return;
    }
    // 範囲を選んだ時は、どこを見ているか分かるように、なめらかに寄る
    const t0 = performance.now();
    const go = (now: number) => {
      const u = Math.min(1, Math.max(0, (now - t0) / 220));
      const e = 1 - (1 - u) ** 3;
      paint({ x: was.x + (to.x - was.x) * e, y: was.y + (to.y - was.y) * e, k: was.k * (to.k / was.k) ** e });
      repose();
      if (u < 1) glide.current = requestAnimationFrame(go);
      else setCam(to);
    };
    glide.current = requestAnimationFrame(go);
    // repose と rest は毎回作り直されるので、並べない（呼ぶ時の物で足りる）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, showing, st.setPiece, d, paint]);
  useEffect(() => () => cancelAnimationFrame(glide.current), []);
  const ballRight = st.ball.x > 50;
  useEffect(() => {
    if (camRef.current) setLeft(corner(camRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ballRight]);
  // 文書や種類が変わったら、その範囲に合わせる
  useEffect(() => setRange(rangeOf(st.pitchView)), [st.pitchView, st.setPiece]);

  const k = cam?.k ?? 5;
  const disc = discPx(k);
  const toB = (x: number, y: number): Point => toBoard(x, y, camRef.current!, sizeRef.current, d);
  const toS = (p: Point): Point => toScreen(p, camRef.current!, sizeRef.current, d);

  /* ---------------- 丸 ---------------- */
  const els = useRef(new Map<Who | "ball", HTMLElement>());
  const regs = useRef(new Map<Who | "ball", (el: HTMLElement | null) => void>());
  const reg = useCallback(
    (who: Who | "ball") => {
      let f = regs.current.get(who);
      if (!f) {
        f = (el) => {
          if (el) els.current.set(who, el);
          else els.current.delete(who);
          registerToken(who, el);
        };
        regs.current.set(who, f);
      }
      return f;
    },
    [registerToken]
  );
  const put = (who: Who | "ball", p: Point) => {
    const el = els.current.get(who);
    if (!el) return;
    el.style.left = `${p.x}%`;
    el.style.top = `${100 - p.y}%`;
  };
  /** 止まっている時の場所 */
  const rest = (a: Who | "ball"): Point => {
    if (stage === "layout") {
      if (a !== "ball") return (typeof a === "number" ? st.slots[a] : (st.opponents ?? [])[oppIndex(a)]) ?? { x: 50, y: 50 };
      const h = st.holder != null && st.holder !== "ball" ? rest(st.holder) : null;
      return h ? { x: h.x + carry.current.x, y: h.y + carry.current.y } : st.ball;
    }
    if (a !== "ball") return pose.at(a) ?? { x: 50, y: 50 };
    return ballOf(pose);
  };
  const ballOf = (p: Pose): Point => {
    const h = !p.dead && p.holder != null ? p.at(p.holder) : null;
    return h ? { x: h.x + carry.current.x, y: h.y + carry.current.y } : p.ball;
  };

  const layoutPose = useMemo<Pose>(
    () => ({ at: (x) => (typeof x === "number" ? st.slots[x] : (st.opponents ?? [])[oppIndex(x)]) ?? null, holder: st.holder != null && st.holder !== "ball" ? st.holder : null, dead: st.holder == null, ball: st.ball }),
    [st.slots, st.opponents, st.holder, st.ball]
  );
  /** いま見せている形と、そこに立っている丸 */
  const shown = stage === "layout" ? layoutPose : pose;
  const stand = useMemo(() => everyone(st).flatMap((x) => shown.at(x) ?? []), [st, shown]);
  const numbers = useMemo(() => numbersOf(w.flow, k, d, disc, stand), [w, k, d, disc, stand]);

  /* ---------------- 直す丸（いま見ている場面の、線の先と真ん中） ---------------- */
  const moving = board.isPlaying || flow.paused || flow.holding;
  const editing = stage === "move" && canEdit && !placing;
  const handles = useMemo(() => {
    if (!editing || typeof moment !== "number") return [];
    const b = w.flow[moment]?.ball;
    if (!b) return [];
    const m = b.path.map((p) => toM(p, d));
    const total = lengthOf(m);
    const feet = b.kind === "pass" && b.to != null && !w.flow[moment].runs.some((r) => r.who === b.to);
    const out: { type: "end" | "bend"; k: number; at: Point }[] = [];
    if (!feet) out.push({ type: "end", k: moment, at: last(b.path) });
    if (b.kind !== "dribble" && total * k > 70) out.push({ type: "bend", k: moment, at: fromM(pointAt(m, total / 2).p, d) });
    return out;
  }, [editing, moment, w, d, k]);

  /* ---------------- つかむ ---------------- */
  const locked = (who: Who) => (moveMode === "own" ? !isOwn(who) : moveMode === "opp" ? isOwn(who) : false);
  const hitAt = (p: Point, pos: (a: Who | "ball") => Point): Hit | null => {
    let best: Hit | null = null;
    let score = 1;
    const look = (h: Hit, q: Point, r: number) => {
      const v = away(toS(q), p) / r;
      if (v < score) {
        score = v;
        best = h;
      }
    };
    if (stage === "layout" || stage === "move") {
      if (!moving) for (const h of handles) look({ type: h.type, k: h.k }, h.at, 22);
      look({ type: "ball" }, pos("ball"), 20);
      const r = Math.max(26, disc / 2 + 4);
      for (const who of everyone(st)) if (stage !== "layout" || !locked(who)) look({ type: "who", who }, pos(who), r);
      if (stage === "layout") st.slots.forEach((s, i) => s.pid == null && look({ type: "who", who: i }, s, r));
    }
    if (best || stage !== "move") return best;
    // 線は、指で押して選ぶだけ
    let near = 14;
    const lines = w.flow.flatMap((sc, i) => [
      ...(sc.ball ? [{ sel: { k: i, who: null }, path: sc.ball.path }] : []),
      ...sc.runs.map((r) => ({ sel: { k: i, who: r.who }, path: r.path })),
    ]);
    for (const { sel, path } of lines) {
      const lineM = path.map(toS);
      const num = sel.who == null ? numbers[sel.k] : null;
      const v = Math.min(distTo(lineM, p), num ? away(toS(num), p) - 6 : Infinity);
      if (v < near) {
        near = v;
        best = { type: "line", sel };
      }
    }
    return best;
  };
  /** 離した所にいる人（同じ側を先に見る） */
  const underAt = (points: Point[], p: Pose, by: Who | null, both = true): Who | null => {
    const r = Math.max(24, disc / 2 + 8);
    let best: Who | null = null;
    let score = 1;
    for (const who of everyone(st)) {
      const q = p.at(who);
      if (who === by || !q) continue;
      const mate = by == null || isOwn(who) === isOwn(by);
      if (!mate && !both) continue;
      const v = Math.min(...points.map((f) => away(toS(q), f))) / (mate ? r : disc * 0.35);
      if (v < score) {
        score = v;
        best = who;
      }
    }
    return best;
  };

  const draft = useRef<DraftHandle>(null);
  const label = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [hide, setHide] = useState<Sel[]>([]);
  const say = (text: string | null, f: Point) => {
    const el = label.current;
    if (!el) return;
    el.style.display = text ? "" : "none";
    if (!text) return;
    el.textContent = text;
    const s = sizeRef.current;
    const half = el.offsetWidth / 2;
    // 指の上。上に入らない時は、わきへ
    const up = f.y - 62 >= 6;
    const side = f.x < s.w / 2 ? 1 : -1;
    const x = up ? f.x : f.x + side * (half + 34);
    el.style.transform = `translate(${Math.round(clamp(x, half + 6, s.w - half - 6) - half)}px, ${Math.round(up ? f.y - 62 : Math.max(6, f.y - 14))}px)`;
  };
  const title = (b: FlowBall, first: boolean): string => {
    const name = first && b.kind === "shot" ? "直接シュート" : ballName(st, b, first);
    return typeof b.to === "number" || (b.to != null && b.to !== "goal") ? `${name} → ${whoName(st, b.to as Who)}` : name;
  };

  /** 配置：選手とボールを動かす */
  const moveToken = (actor: Who | "ball", start: Point): Drag => {
    const from = rest(actor);
    const c = toS(from);
    const off = { x: c.x - start.x, y: c.y - start.y };
    const base = stateRef.current;
    const here: Pose = { at: (x) => rest(x), holder: null, dead: true, ball: base.ball };
    let at = from;
    let over: Who | null = null;
    return {
      move: (f) => {
        const q = toB(f.x + off.x, f.y + off.y);
        const lim = actor === "ball" ? 0.5 : 0.3;
        at = { x: clamp(q.x, lim, 100 - lim), y: clamp(q.y, lim, 100 - lim) };
        const spot = toS(at);
        over = null;
        for (const who of everyone(base)) {
          if (who === actor || (actor !== "ball" && (typeof actor !== "number" || typeof who !== "number"))) continue;
          if (away(toS(here.at(who) as Point), spot) < (actor === "ball" ? disc / 2 + 3 : disc * 0.5)) over = who;
        }
        put(actor, at);
        draft.current?.set({ ball: null, runs: [], ghost: from, ring: over != null ? rest(over) : null, goals: [], shot: false, k: camRef.current!.k, disc });
        say(over == null ? null : actor === "ball" ? `${whoName(st, over)}が持つ` : `${whoName(st, over)}と入れ替え`, f);
      },
      drop: () => {
        const list = w.flow;
        if (actor === "ball") {
          const held = base.holder != null;
          const to: Partial<FlowBase> = over != null ? { holder: over, ball: carryPos(rest(over)) } : { holder: null, ball: at };
          flow.edit(list, { base: to });
          if (over != null) board.toast(`${whoName(st, over)}にボールを持たせました`);
          else if (held) board.toast("ボールを離しました");
        } else if (over != null) {
          board.swapSlots(actor as number, over as number);
          repose();
          board.toast("選手を入れ替えました");
        } else {
          const ball = base.holder === actor ? { ball: carryPos(at) } : {};
          const to: Partial<FlowBase> =
            typeof actor === "number"
              ? { slots: base.slots.map((s, i) => (i === actor ? { ...s, ...at } : s)), ...ball }
              : { opponents: (base.opponents ?? []).map((o, i) => (i === oppIndex(actor) ? { ...o, ...at } : o)), ...ball };
          flow.edit(list, { base: to });
        }
      },
    };
  };

  /** いまの瞬間から、どの場面に、どの形から描くか */
  const n = w.flow.length;
  const nowK = moment === "end" ? n : moment === "start" ? 0 : moment;
  const staysAt = n === 0 ? "end" : moment === "start" ? 0 : moment;

  /** 動き：ボールのプレー（パス・シュート・ドリブル） */
  const drawPlay = (who: Who | "ball", start: Point): Drag | null => {
    const base = stateRef.current;
    let list = w.flow;
    let poses = w.poses;
    let at = nowK;
    let from = poses[at];
    const tail = list[n - 1];
    if (at === n && tail) {
      if (!tail.ball) {
        // 走りだけ先に描いてある場面に、ボールのプレーを入れる
        at = n - 1;
        poses = [...poses.slice(0, n - 1), poses[n], poses[n]];
      } else if (tail.ball.kind === "shot") {
        // シュートのあとのボールをつかんだら、そのシュートを描き直す
        at = n - 1;
        from = poses[at];
      } else if (from.holder == null) {
        // だれも受けていないボールは、いちばん近い味方が受けたことにする
        const r = relink(claimLast(list, base, poses), base);
        list = r.flow;
        poses = r.poses;
        from = poses[n];
      }
    }
    const grabbed = who === "ball" || from.dead ? "ball" : "body";
    const token = grabbed === "ball" ? "ball" : who;
    const origin = from.dead || from.holder == null ? from.ball : (from.at(from.holder) as Point);
    const c = toS(who === "ball" ? rest("ball") : rest(who));
    const off = grabbed === "ball" && who !== "ball" ? { x: 0, y: 0 } : { x: c.x - start.x, y: c.y - start.y };
    const first = !list.slice(0, at).some((sc) => sc.ball);
    // 曲がりは、なぞった線だけで測る（ボールは選手の右上に見えているので、選手の真ん中から測ると、まっすぐ引いても曲がる）
    const trail: Point[] = [toB(start.x + off.x, start.y + off.y)];
    let made: ReturnType<typeof judge> = null;
    const by = kickerOf(base, from);
    const goals: (0 | 100)[] = by == null ? [100, 0] : [goalY(by)];
    const old = list[at]?.ball;
    setHide(old ? [{ k: at, who: null }, ...(old.kind === "pass" && old.to != null ? [{ k: at, who: old.to as Who }] : [])] : []);
    return {
      move: (f) => {
        const spot = { x: f.x + off.x, y: f.y + off.y };
        const q = toB(spot.x, spot.y);
        if (away(toS(last(trail)), spot) >= 3) trail.push(q);
        const over = underAt([f, spot], from, from.holder);
        made = judge(base, from, { grabbed, pts: [...trail, q], over, slackM: 14 / camRef.current!.k });
        put(token, { x: clamp(q.x, -1, 101), y: clamp(q.y, -2, 102) });
        const b = made?.ball ?? null;
        const to = made?.receiver ?? null;
        draft.current?.set({
          ball: b,
          runs: b && to != null ? [[from.at(to) as Point, last(b.path)]] : [],
          ghost: grabbed === "body" ? origin : null,
          ring: to != null ? (from.at(to) as Point) : over != null ? (from.at(over) as Point) : null,
          goals,
          shot: b?.kind === "shot",
          k: camRef.current!.k,
          disc,
        });
        say(b ? title(b, first) : null, f);
      },
      drop: () => {
        if (!made) return repose();
        const r = drawBall(list, poses, at, made);
        flow.edit(r.flow, { moment: staysAt, sel: { k: r.at, who: null }, play: r.at });
        if (r.dropped) board.toast(`後ろの${r.dropped}つのプレーを消しました。「戻す」で戻せます`);
      },
    };
  };

  /** 動き：ボールを持っていない人の走り */
  const runWith = (who: Who, start: Point): Drag => {
    const from = w.poses[nowK].at(who) as Point;
    const c = toS(rest(who));
    const off = { x: c.x - start.x, y: c.y - start.y };
    const i = nowK >= n ? n - 1 : nowK;
    const pass = w.flow[i]?.ball;
    const land = pass?.kind === "pass" && pass.by !== who ? last(pass.path) : null;
    const trail: Point[] = [];
    let path: Point[] = [from, from];
    let takes = false;
    if (nowK < n) setHide([{ k: i, who }]);
    return {
      move: (f) => {
        const spot = { x: f.x + off.x, y: f.y + off.y };
        const q0 = toB(spot.x, spot.y);
        const q = { x: clamp(q0.x, 0, 100), y: clamp(q0.y, 0, 100) };
        if (!trail.length || away(toS(last(trail)), spot) >= 3) trail.push(q);
        takes = land != null && Math.min(away(toS(land), spot), away(toS(land), f)) < Math.max(22, disc / 2 + 6);
        path = tidyPath([from, ...trail, takes ? (land as Point) : q], d);
        put(who, q);
        draft.current?.set({ ball: null, runs: [path], ghost: from, ring: takes ? land : null, goals: [], shot: false, k: camRef.current!.k, disc });
        say(takes ? `${whoName(st, who)}が受ける` : "走る", f);
      },
      drop: () => {
        if (distM(from, last(path), d) < 1 && lengthOf(path.map((p) => toM(p, d))) < 3) return repose();
        const r = drawRun(w.flow, nowK, who, path, takes);
        flow.edit(r.flow, { moment: staysAt, sel: { k: r.at, who }, play: r.at });
      },
    };
  };

  /** 線の先・真ん中の丸で直す */
  const fixLine = (hit: { type: "end" | "bend"; k: number }, start: Point): Drag => {
    const base = stateRef.current;
    const b = w.flow[hit.k].ball as FlowBall;
    const from = b.path[0];
    const end = last(b.path);
    const c = toS(handles.find((h) => h.type === hit.type)?.at ?? end);
    const off = { x: c.x - start.x, y: c.y - start.y };
    let res: { flow: typeof w.flow; dropped: number } = { flow: w.flow, dropped: 0 };
    const first = !w.flow.slice(0, hit.k).some((sc) => sc.ball);
    setHide([{ k: hit.k, who: null }, ...(hit.type === "end" && b.kind === "pass" && b.to != null ? [{ k: hit.k, who: b.to as Who }] : [])]);
    return {
      move: (f) => {
        const spot = { x: f.x + off.x, y: f.y + off.y };
        const q = toB(spot.x, spot.y);
        if (hit.type === "end") {
          const over = b.kind === "dribble" ? null : underAt([spot], w.poses[hit.k], b.by, false);
          res = moveEnd(w.flow, base, w.poses, hit.k, q, over, 14 / camRef.current!.k);
        } else {
          const v = bendOf([from, q, end], d);
          res = { flow: setBend(w.flow, base, hit.k, Math.abs(v) < 0.07 ? 0 : v), dropped: 0 };
        }
        const sc = res.flow[hit.k];
        const nb = sc.ball as FlowBall;
        const run = hit.type === "end" && nb.kind === "pass" ? sc.runs.find((r) => r.who === nb.to) : null;
        draft.current?.set({
          ball: nb,
          runs: run ? [run.path] : [],
          ghost: null,
          ring: nb.kind === "pass" && nb.to != null ? (w.poses[hit.k].at(nb.to as Who) as Point) : null,
          goals: hit.type === "end" && nb.kind !== "dribble" ? (nb.by == null ? [100, 0] : [goalY(nb.by)]) : [],
          shot: nb.kind === "shot",
          k: camRef.current!.k,
          disc,
        });
        say(title(nb, first), f);
      },
      drop: () => {
        flow.edit(res.flow, { moment: hit.k, sel: { k: hit.k, who: null } });
        if (res.dropped) board.toast(`後ろの${res.dropped}つのプレーを消しました。「戻す」で戻せます`);
      },
    };
  };

  const begin = (hit: Hit, start: Point): Drag | null => {
    if (!canEdit || placing) return null;
    if (stage === "layout") return hit.type === "ball" ? moveToken("ball", start) : hit.type === "who" ? moveToken(hit.who, start) : null;
    if (stage !== "move") return null;
    if (hit.type === "end" || hit.type === "bend") return fixLine({ type: hit.type, k: hit.k }, start);
    if (hit.type === "ball") return drawPlay("ball", start);
    if (hit.type === "who") return hit.who === w.poses[nowK].holder ? drawPlay(hit.who, start) : runWith(hit.who, start);
    return null;
  };

  /* ---------------- 指 ---------------- */
  const fingers = useRef(new Map<number, Point>());
  const press = useRef<{ id: number; at: Point; hit: Hit | null; slop: number } | null>(null);
  const drag = useRef<Drag | null>(null);
  const slide = useRef<{ from: Point; cam: Cam } | null>(null);
  const pinch = useRef<{ far: number; mid: Point; cam: Cam } | null>(null);
  const box = useRef({ left: 0, top: 0 });
  const finger = useRef<Point>({ x: 0, y: 0 });
  const edge = useRef(0);

  const lift = (on: boolean) => {
    setBusy(on);
    view.current?.classList.toggle("holding", on);
  };
  const clear = () => {
    cancelAnimationFrame(edge.current);
    drag.current = null;
    slide.current = null;
    pinch.current = null;
    press.current = null;
    draft.current?.set(null);
    if (label.current) label.current.style.display = "none";
    setHide([]);
    lift(false);
  };
  /** つかむのをやめて、もとの形へ */
  const cancel = () => {
    const had = drag.current != null;
    clear();
    if (had) repose();
  };
  const moveCam = (c: Cam) => {
    cancelAnimationFrame(glide.current);
    const to = keepIn(c, sizeRef.current, d);
    const zoomed = to.k !== camRef.current?.k;
    paint(to);
    if (zoomed) repose();
  };
  /** 手で動かした・広げた後は、選んだ範囲から外れる。端までなぞって送っただけなら、wide のまま */
  const settleCam = (byHand = true) => {
    setCam(camRef.current);
    if (!byHand && range === "wide") return;
    setRange(null);
    seen.current = null;
  };
  // 範囲を選んでいない時は、再生中と、見る瞬間を変えた時に、ボールが枠の端に寄ったらピッチを送る
  const roam = stage !== "layout" && (showing === "wide" || showing == null);
  const { shownPos } = flow;
  const { isPlaying } = board;
  useEffect(() => {
    if (!roam) return;
    let id = 0;
    let last = 0;
    const chase = (t: number) => {
      const c = camRef.current;
      const s = sizeRef.current;
      // 1 コマで寄せる割合（最初のコマは、時刻の基準が無いので 60 分の 1 秒とみなす）
      const share = 1 - Math.exp(-(last ? t - last : 16) / 140);
      last = t;
      let on = isPlaying;
      if (c && s.h && !fingers.current.size) {
        const b = toScreen(shownPos("ball"), c, s, d);
        const m = Math.min(64, s.h * 0.25);
        const off = (p: number, max: number) => (p < m ? p - m : p > max - m ? p - max + m : 0);
        const to = keepIn({ ...c, x: c.x + (off(b.x, s.w) * share) / c.k, y: c.y + (off(b.y, s.h) * share) / c.k }, s, d);
        if (away(to, c) * c.k > 0.1) {
          paint(to);
          on = true;
        }
      }
      if (on) id = requestAnimationFrame(chase);
    };
    id = requestAnimationFrame(chase);
    return () => cancelAnimationFrame(id);
  }, [roam, isPlaying, moment, shownPos, d, paint]);
  /** 枠の端までなぞったら、ピッチを送る */
  const follow = () => {
    cancelAnimationFrame(edge.current);
    const f = finger.current;
    const s = sizeRef.current;
    const m = 26;
    const v = (p: number, max: number) => clamp(p < m ? p - m : p > max - m ? p - max + m : 0, -m, m) * 0.3;
    const vx = v(f.x, s.w);
    const vy = v(f.y, s.h);
    if (!drag.current || (!vx && !vy)) return;
    edge.current = requestAnimationFrame(() => {
      const c = camRef.current!;
      const to = keepIn({ ...c, x: c.x + vx / c.k, y: c.y + vy / c.k }, s, d);
      if (away(to, c) * c.k < 0.05) return;
      paint(to);
      drag.current?.move(f);
      follow();
    });
  };
  const spotOf = (e: { clientX: number; clientY: number }): Point => ({ x: e.clientX - box.current.left, y: e.clientY - box.current.top });

  const [penKey, setPenKey] = useState(0);
  const startPinch = () => {
    cancel();
    const [a, b] = [...fingers.current.values()];
    pinch.current = { far: Math.max(20, away(a, b)), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, cam: camRef.current! };
  };
  /** 描く段では、ペンと図形が指を先に受け取る。2 本目の指だけ、ここで横取りして、広げる・動かすにする */
  const onDownFirst = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage !== "draw" || e.pointerType === "mouse" || (e.target as Element).closest("[data-ui], .formatbar") || !camRef.current) return;
    const r = view.current!.getBoundingClientRect();
    box.current = { left: r.left, top: r.top };
    fingers.current.set(e.pointerId, spotOf(e));
    if (fingers.current.size !== 2) return;
    e.stopPropagation();
    // 描きかけの線は捨てる
    setPenKey((v) => v + 1);
    startPinch();
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("[data-ui], .formatbar") || (e.pointerType === "mouse" && e.button !== 0) || !camRef.current) return;
    const r = view.current!.getBoundingClientRect();
    box.current = { left: r.left, top: r.top };
    const p = spotOf(e);
    fingers.current.set(e.pointerId, p);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 一部の環境では使えない。そのまま続ける */
    }
    if (fingers.current.size === 2) return startPinch();
    if (fingers.current.size > 2) return;
    let hit: Hit | null = null;
    if (!placing && !fullplay) {
      hit = (moving ? hitAt(p, flow.shownPos) : null) ?? hitAt(p, rest);
      // 動いている途中でつかんだら、そのプレーが終わった形から続ける
      if (moving && editing && hit && hit.type !== "line") flow.settle();
    }
    press.current = { id: e.pointerId, at: p, hit, slop: e.pointerType === "mouse" ? 4 : 8 };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!fingers.current.has(e.pointerId)) return;
    const p = spotOf(e);
    fingers.current.set(e.pointerId, p);
    const pi = pinch.current;
    if (pi) {
      const [a, b] = [...fingers.current.values()];
      if (!a || !b) return;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      zoomTo(pi.cam, pi.mid, mid, away(a, b) / pi.far);
      return;
    }
    const pr = press.current;
    if (!pr || pr.id !== e.pointerId) return;
    if (!drag.current && !slide.current) {
      if (away(p, pr.at) < pr.slop) return;
      drag.current = pr.hit ? begin(pr.hit, pr.at) : null;
      if (drag.current) {
        lift(true);
        flow.setSel(null);
      } else slide.current = { from: pr.at, cam: camRef.current! };
    }
    finger.current = p;
    if (drag.current) {
      drag.current.move(p);
      follow();
    } else if (slide.current) {
      const { from, cam: c } = slide.current;
      moveCam({ ...c, x: c.x - (p.x - from.x) / c.k, y: c.y - (p.y - from.y) / c.k });
    }
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!fingers.current.delete(e.pointerId)) return;
    const pr = press.current;
    const held = drag.current;
    if (pinch.current || slide.current) {
      if (!pinch.current || fingers.current.size === 0) {
        clear();
        settleCam();
      }
      return;
    }
    if (!pr || pr.id !== e.pointerId) return;
    const k0 = cam?.k;
    const moved = held && camRef.current && cam && away(camRef.current, cam) * camRef.current.k > 1;
    clear();
    if (held) {
      held.drop();
      if (moved || camRef.current?.k !== k0) settleCam(false);
    } else tap(pr.hit, pr.at);
  };
  const onCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    fingers.current.delete(e.pointerId);
    if (slide.current || pinch.current) settleCam();
    cancel();
  };
  const zoomTo = (c: Cam, from: Point, to: Point, by: number) => {
    const s = sizeRef.current;
    const under = { x: c.x + (from.x - s.w / 2) / c.k, y: c.y + (from.y - s.h / 2) / c.k };
    const nk = keepIn({ ...c, k: c.k * by }, s, d).k;
    moveCam({ k: nk, x: under.x - (to.x - s.w / 2) / nk, y: under.y - (to.y - s.h / 2) / nk });
  };

  const tap = (hit: Hit | null, p: Point) => {
    if (placing) {
      const q = toB(p.x, p.y);
      if (q.x < -4 || q.x > 104 || q.y < -4 || q.y > 104) return;
      onPlace(placing.kind === "throwin" ? { x: q.x < 50 ? 0 : 100, y: clamp(q.y, 1, 99) } : { x: clamp(q.x, 0, 100), y: clamp(q.y, 0, 100) });
      return;
    }
    if (stage === "draw") {
      if (board.pendingShapeRef.current) {
        const who = underAt([p], pose, null);
        if (who != null) board.pendingShapeTap(who);
      }
      return;
    }
    if (!canEdit) return;
    if (stage === "layout") {
      if (hit?.type !== "who") return;
      if (typeof hit.who !== "number") board.openSheet({ type: "oppMenu", opp: oppIndex(hit.who) });
      else board.openSheet({ type: st.slots[hit.who].pid == null ? "assign" : "slotMenu", slot: hit.who });
      return;
    }
    if (!hit) return flow.setSel(null);
    if (hit.type === "line") return flow.setSel(hit.sel);
    if (hit.type === "end" || hit.type === "bend") return flow.setSel({ k: hit.k, who: null });
    // 選手・ボール：いま見ている場面（終わりなら、後ろから順に）の、その人の線を選ぶ
    const order = typeof moment === "number" ? [moment] : w.flow.map((_, i) => n - 1 - i);
    const who = hit.type === "who" ? hit.who : null;
    for (const i of order) {
      const sc = w.flow[i];
      if (who == null ? sc.ball : sc.ball?.kind === "dribble" && sc.ball.by === who) return flow.setSel({ k: i, who: null });
      if (who != null && sc.runs.some((r) => r.who === who)) return flow.setSel({ k: i, who });
    }
    board.toast(hit.type === "ball" ? "ボールをドラッグすると、パスやシュートになります" : "選手をドラッグすると、動きを描けます");
  };

  // つかんでいる途中の Esc
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) cancelRef.current();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  // 段が変わったら、つかんでいた物を離す
  useEffect(() => {
    fingers.current.clear();
    if (drag.current) cancelRef.current();
  }, [stage, placing]);

  // ホイール・トラックパッド（ページが動かないように、passive でない聞き方をする）
  const wheel = useRef<(e: WheelEvent) => void>(() => {});
  const lastWheel = useRef(0);
  const wheelEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  wheel.current = (e) => {
    if (!camRef.current || drag.current) return;
    e.preventDefault();
    const r = view.current!.getBoundingClientRect();
    box.current = { left: r.left, top: r.top };
    const now = performance.now();
    const how = classifyWheelGesture(e, now - lastWheel.current < 150);
    lastWheel.current = now;
    const c = camRef.current;
    if (how === "trackpadPan") moveCam({ ...c, x: c.x + e.deltaX / c.k, y: c.y + e.deltaY / c.k });
    else {
      const p = spotOf(e);
      zoomTo(c, p, p, Math.exp(-e.deltaY * (how === "pinch" ? 0.011 : e.deltaMode ? 0.06 : 0.0018)));
    }
    if (wheelEnd.current) clearTimeout(wheelEnd.current);
    wheelEnd.current = setTimeout(() => settleCam(), 140);
  };
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", on, { passive: false });
    // 指を離したあとに、ブラウザがもう一度「クリック」を送ってくる。押して開いたシートの幕に当たって、すぐ閉じてしまうので止める
    const lifted = (e: TouchEvent) => {
      if (e.cancelable && !el.classList.contains("st-draw") && !(e.target as Element).closest("[data-ui]")) e.preventDefault();
    };
    el.addEventListener("touchend", lifted, { passive: false });
    return () => {
      el.removeEventListener("wheel", on);
      el.removeEventListener("touchend", lifted);
      if (wheelEnd.current) clearTimeout(wheelEnd.current);
    };
  }, []);

  /* ---------------- 描く ---------------- */
  const showLines = stage === "layout" || board.showPaths;
  const names = useMemo(() => {
    const drawn = stage !== "layout" && showLines;
    const lines = drawn ? w.flow.flatMap((sc) => [...(sc.ball ? [sc.ball.path] : []), ...sc.runs.map((r) => r.path)]) : [];
    return clearNames(st, st, shown, k, disc, d, [shown.holder, flow.sel?.who ?? null], drawn ? numbers : [], lines);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.slots, st.players, st.opponents, shown, k, disc, d, flow.sel, w, numbers, stage, showLines]);
  const focus = typeof moment === "number" && stage !== "layout" ? moment : flow.playingAt;
  const top = goalTop(st);
  const thin = 367 / (d.pitchWidthM * k);
  const free = n === 0 && editing && !busy;

  return (
    <div
      ref={view}
      className={`spview st-${stage}${moving ? " moving" : ""}${placing ? ` placing ${placing.kind}` : ""}${canEdit ? "" : " still"}`}
      onPointerDownCapture={onDownFirst}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onCancel}
    >
      <div ref={pitchRef} className="spfield">
        <Markings d={d} />
        {placing?.kind === "throwin" && (
          <>
            <div className="sptouch l" />
            <div className="sptouch r" />
          </>
        )}
        <GuideLayer view="full" />
        {cam && !placing && (
          <>
            <ShapesLayer view="full" thin={thin} />
            {showLines && (
              <SpLines hide={hide} flow={w.flow} d={d} k={k} disc={disc} focus={focus} sel={flow.sel} stand={stand} ball={shown.dead || shown.holder == null ? shown.ball : null} faint={stage === "layout"} />
            )}
            {showLines && !busy && stage !== "layout" &&
              numbers.map(
                (p, i) =>
                  p && (
                    <div key={i} className={`spnum${focus != null && focus !== i ? " dim" : ""}${flow.sel?.k === i && flow.sel.who == null ? " on" : ""}`} style={{ left: `${p.x}%`, top: `${100 - p.y}%` }}>
                      {i + 1}
                    </div>
                  )
              )}
          </>
        )}
        <SpTokens
          slots={st.slots}
          opponents={st.opponents ?? []}
          players={st.players}
          names={names}
          picked={flow.sel?.who ?? null}
          lock={stage !== "layout" || moveMode === "both" ? null : moveMode === "own" ? "opp" : "own"}
          empties={stage === "layout"}
          reg={reg}
        />
        {free && <div className="spstart" style={{ left: `${shown.ball.x}%`, top: `${100 - shown.ball.y}%` }} />}
        {!busy && !moving && handles.map((h) => <div key={h.type} className={`sphandle ${h.type}`} style={{ left: `${h.at.x}%`, top: `${100 - h.at.y}%` }} />)}
        <SpDraft ref={draft} d={d} />
        {!placing && <PenLayer key={penKey} view="full" thin={thin} />}
        {board.selStroke && <FormatBar />}
      </div>
      <div ref={label} className="splabel" style={{ display: "none" }} role="status" />
      {!placing && (
        <SpRange
          showing={showing}
          small={size.h < LOW_VIEW}
          low={top}
          left={left}
          onPick={(r) => {
            if (r === "full") onWhole();
            setRange(r);
            board.setPitchView(viewOf(r, top));
          }}
        />
      )}
    </div>
  );
}
