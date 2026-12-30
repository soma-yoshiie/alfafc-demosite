/**
 * セットプレーの「流れ」（specs/setpiece-touch.md §5）。
 * 盤面の moves・stepCount を「場面（ボールのプレー 1 つ＋走り）」の並びとして読み、直して、書き戻す。
 * 端のつなぎ直しと、時間の割り当ては、ここだけで行う。画面にも React にも依存しない。
 */
import { absStart, durFromPath, pathLen, stepCountOf } from "./animation";
import { getPitchDims, type PitchDims } from "./setPiece3d";
import {
  moveKind,
  moveTrajectory,
  oppIndex,
  type Actor,
  type BallTrajectory,
  type BoardState,
  type Move,
  type Point,
} from "./types";

/** 盤面の人（味方の枠の番号・相手） */
export type Who = Exclude<Actor, "ball">;

export interface FlowRun {
  who: Who;
  path: Point[];
  /** 決まりの秒数に対する割合（1 = ふつう。大きいほど、ゆっくり） */
  pace: number;
  /** go = ボールが出る時に出る／meet = ボールが着く時に着く */
  when: "go" | "meet";
  /** 前の作り方の文書の、決まりに当てはまらない出だし（ボールのプレーの始まりからの秒） */
  late?: number;
  ease?: Move["ease"];
}

export interface FlowBall {
  kind: "pass" | "shot" | "dribble";
  /** 蹴る人・運ぶ人 */
  by: Who | null;
  to: Who | "goal" | null;
  path: Point[];
  trajectory: BallTrajectory;
  pace: number;
  ease?: Move["ease"];
}

export interface FlowScene {
  ball: FlowBall | null;
  runs: FlowRun[];
  /** 読んだ時の場面の番号（描き込みの付け替えに使う）。新しく描いた場面は null */
  src: number | null;
}

export type Flow = FlowScene[];

/**
 * 流れを置く土台（配置）。盤面ではない図（練習メニュー）は、自分の寸法 dims・置いてあるボールを最初に蹴る人 taker・
 * 線にかかる秒 seconds も渡す（盤面の秒は、線の長さ ÷ 22%/秒。図では、実寸で走る・飛ぶ秒を使う）。
 * open = 線が 0〜100 の外にも出る（図では、ゴールの裏にも人がいる）
 */
export type FlowBase = Pick<BoardState, "slots" | "opponents" | "ball" | "holder" | "setPiece"> & {
  dims?: PitchDims;
  taker?: Who;
  seconds?: { ball: (b: FlowBall) => number; run: (r: FlowRun) => number };
  open?: boolean;
};

export const PACE = { slow: 1.4, normal: 1, fast: 0.72 } as const;
export type PaceId = keyof typeof PACE;

/** 蹴ったあと、自分が走り出すまで（秒） */
const AFTER_KICK_S = 0.12;
/** これより短い走り・ドリブルは、無かったことにする（m） */
const MIN_RUN_M = 0.8;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const last = <T,>(a: readonly T[]): T => a[a.length - 1];
const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function dimsOf(base: Pick<FlowBase, "setPiece" | "dims">): PitchDims {
  return base.dims ?? getPitchDims(base.setPiece?.format ?? 8);
}

/** 実寸の距離（m） */
export function distM(a: Point, b: Point, d: PitchDims): number {
  return Math.hypot(((a.x - b.x) * d.pitchWidthM) / 100, ((a.y - b.y) * d.pitchLengthM) / 100);
}

function lenM(path: readonly Point[], d: PitchDims): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += distM(path[i - 1], path[i], d);
  return sum;
}

/** 配置での位置。いない人（空き枠・消えた相手）は null */
export function basePos(base: FlowBase, who: Who): Point | null {
  if (typeof who === "number") {
    const s = base.slots[who];
    return s && s.pid != null ? { x: s.x, y: s.y } : null;
  }
  const o = (base.opponents ?? [])[oppIndex(who)];
  return o ? { x: o.x, y: o.y } : null;
}

export const isOwn = (who: Who): boolean => typeof who === "number";

/** 盤面にいる人みんな */
export function everyone(base: FlowBase): Who[] {
  const own = base.slots.flatMap((s, i): Who[] => (s.pid != null ? [i] : []));
  return [...own, ...(base.opponents ?? []).map((_, i): Who => `opp${i}`)];
}

function nearest(base: FlowBase, list: Who[], p: Point, d: PitchDims, at: (w: Who) => Point | null = (w) => basePos(base, w)): Who | null {
  let best: Who | null = null;
  let bestM = Infinity;
  for (const w of list) {
    const q = at(w);
    if (!q) continue;
    const m = distM(q, p, d);
    if (m < bestM) {
      bestM = m;
      best = w;
    }
  }
  return best;
}

/** near のそばの、だれも立っていない所（相手を足す時に使う）。混んでいたら、間を詰めて探す */
export function freeSpot(base: FlowBase, near: Point): Point {
  const d = dimsOf(base);
  const taken = [...everyone(base).flatMap((w) => basePos(base, w) ?? []), base.ball];
  for (const gapM of [5, 3.5, 2.2]) {
    for (let r = 0; r <= 8; r += 2) {
      for (let a = 0; a < (r ? 12 : 1); a++) {
        const p = {
          x: clamp(near.x + (Math.cos((a * Math.PI) / 6) * r * 100) / d.pitchWidthM, 3, 97),
          y: clamp(near.y + (Math.sin((a * Math.PI) / 6) * r * 100) / d.pitchLengthM, 3, 97),
        };
        if (taken.every((q) => distM(p, q, d) >= gapM)) return p;
      }
    }
  }
  return near;
}

/** 最初のキック（スロー）をする人。ボールを持って始まるなら、その人 */
export function takerOf(base: FlowBase): Who | null {
  if (base.holder != null && base.holder !== "ball" && basePos(base, base.holder)) return base.holder;
  if (base.taker != null) return base.taker;
  const all = everyone(base);
  const ownKick = (base.setPiece?.side ?? "attack") === "attack";
  const d = dimsOf(base);
  return nearest(base, all.filter((w) => isOwn(w) === ownKick), base.ball, d) ?? nearest(base, all, base.ball, d);
}

/** 置いてあるボールを蹴って始まるか（選手がボールを持って始まるのではない） */
export const startsDead = (base: FlowBase): boolean => base.holder == null || base.holder === "ball";

/* ------------------------------------------------------------------ */
/* 秒数                                                                 */
/* ------------------------------------------------------------------ */

function ballSeconds(b: FlowBall): number {
  if (b.kind === "dribble") return durFromPath(b.path) * b.pace;
  return flightNatural(b.path, b.trajectory, b.kind === "shot") * b.pace;
}

/** 蹴ったボールが 30m 飛ぶ秒。短いパスも長いキックも、0.5〜3 秒に収める */
const PER_30M: Record<BallTrajectory, number> = { ground: 1, driven: 0.8, lofted: 1.4 };

function flightNatural(path: Point[], trajectory: BallTrajectory, shot: boolean): number {
  const a = path[0];
  const b = last(path);
  const s = clamp((Math.hypot((a.x - b.x) * 0.68, (a.y - b.y) * 1.05) / 30) * PER_30M[trajectory], 0.5, 3);
  return shot ? Math.max(0.35, s * 0.85) : s;
}

const runSeconds = (r: FlowRun): number => durFromPath(r.path) * r.pace;

/** 割合が、決まりの 3 つに近ければそろえる */
function tidyPace(v: number): number {
  for (const p of Object.values(PACE)) if (Math.abs(v - p) < 0.02) return p;
  return clamp(r3(v), 0.2, 6);
}

/** いまの速さに、いちばん近いボタン */
export function paceId(pace: number): PaceId {
  return pace > 1.18 ? "slow" : pace < 0.85 ? "fast" : "normal";
}

/* ------------------------------------------------------------------ */
/* 読む                                                                 */
/* ------------------------------------------------------------------ */

const EPS = 0.004;

/** 盤面 → 流れ */
export function readFlow(st: Pick<BoardState, "moves" | "stepCount"> & FlowBase): Flow {
  const moves = st.moves.filter((m) => m.path.length >= 1);
  const steps = stepCountOf(moves, st.stepCount);
  const d = dimsOf(st);
  /** 読み終えた所までの、その人の場所 */
  const now = new Map<Who, Point>();
  const flow: Flow = [];
  let holder: Who | null = startsDead(st) ? null : (st.holder as Who);
  /** その人の足元にボールが着く時刻 */
  let since = 0;
  let first = true;
  for (let s = 0; s < steps; s++) {
    const here = moves
      .filter((m) => (m.step ?? 0) === s)
      .map((m) => ({ m, t: absStart(moves, m) }))
      .sort((a, b) => a.t - b.t);
    if (!here.length) continue;
    // ボールのプレー：ボールの線と、ボールを持っている人の線（ボールは持つ人について動く）
    const plays: { m: Move; t: number; ball: FlowBall }[] = [];
    let h = holder;
    for (const { m, t } of here) {
      if (m.actor === "ball") {
        const shot = moveKind(m) === "shot" || m.to === "goal";
        const to = shot ? "goal" : m.to != null && m.to !== "ball" ? (m.to as Who) : null;
        const by: Who | null = h ?? (first ? takerOf(st) : null);
        const path = m.path.length > 1 ? m.path : [m.path[0], m.path[0]];
        const trajectory = moveTrajectory(m);
        plays.push({
          m,
          t,
          ball: {
            kind: shot ? "shot" : "pass",
            by,
            to,
            path,
            trajectory,
            pace: tidyPace(m.dur / flightNatural(path, trajectory, shot)),
            ease: m.ease,
          },
        });
        h = shot ? null : (to as Who | null);
        since = t + m.dur;
        first = false;
      } else if (h === m.actor && t > since - EPS && m.path.length > 1 && !here.some((o) => o.m.actor === "ball" && Math.abs(o.t - t) < EPS)) {
        plays.push({
          m,
          t,
          ball: { kind: "dribble", by: m.actor, to: null, path: m.path, trajectory: "ground", pace: tidyPace(m.dur / durFromPath(m.path)), ease: m.ease },
        });
        first = false;
      }
    }
    holder = h;
    const used = new Set(plays.map((p) => p.m));
    const scenes = (plays.length ? plays : [null]).map((p, i): FlowScene => {
      const next = plays[i + 1];
      const tb = p?.t ?? here[0].t;
      const te = p ? p.t + p.m.dur : Math.max(...here.map((x) => x.t + x.m.dur));
      const runs = here
        .filter(({ m, t }) => !used.has(m) && m.actor !== "ball" && m.path.length > 1 && (i === 0 || t >= tb - EPS) && (!next || t < next.t - EPS))
        .map(({ m, t }): FlowRun => {
          const run: FlowRun = { who: m.actor as Who, path: m.path, pace: tidyPace(m.dur / durFromPath(m.path)), when: "go", ease: m.ease };
          const receives = p?.ball.kind === "pass" && p.ball.to === m.actor;
          if (receives) return { ...run, when: "meet" };
          if (m.sync) return { ...run, when: m.sync };
          if (Math.abs(t - tb) < 0.03) return run;
          if (p && Math.abs(t + m.dur - te) < 0.03) return { ...run, when: "meet" };
          const passer = p && p.ball.kind !== "dribble" && p.ball.by === m.actor;
          const late = r3(t - tb - (passer ? AFTER_KICK_S : 0));
          return Math.abs(late) < 0.03 ? run : { ...run, late };
        });
      const b = p?.ball ?? null;
      if (b?.kind === "pass" && b.to != null && !runs.some((r) => r.who === b.to)) {
        // 受ける人から離れた所へのパスは、そこまで行って受ける（前の作り方では、着いたボールが足元へ飛んでいた）
        const at = now.get(b.to as Who) ?? basePos(st, b.to as Who);
        if (at && distM(at, last(b.path), d) > MIN_RUN_M) runs.push({ who: b.to as Who, path: [at, last(b.path)], pace: 1, when: "meet" });
      }
      for (const r of runs) now.set(r.who, last(r.path));
      if (b?.kind === "dribble" && b.by != null) now.set(b.by, last(b.path));
      return { ball: b, runs, src: s };
    });
    flow.push(...scenes);
  }
  return flow;
}

/* ------------------------------------------------------------------ */
/* つなぎ直し                                                           */
/* ------------------------------------------------------------------ */

const onPitch = (p: Point): Point => ({ x: clamp(p.x, 0, 100), y: clamp(p.y, 0, 100) });

/** 線の形を保ったまま、始まりと終わりを合わせる（end を省くと、終わりはそのまま）。open = 0〜100 の外に出てよい */
function rePath(path: Point[], start: Point, end?: Point | null, open = false): Point[] {
  const a = path[0];
  const b = last(path);
  const to = end ?? b;
  if (path.length < 3) return [{ ...start }, { ...to }];
  const da = { x: start.x - a.x, y: start.y - a.y };
  const db = { x: to.x - b.x, y: to.y - b.y };
  if (Math.abs(da.x) + Math.abs(da.y) + Math.abs(db.x) + Math.abs(db.y) < 1e-6) return path;
  const total = pathLen(path) || 1;
  let run = 0;
  const out = path.map((p, i) => {
    if (i) run += Math.hypot(p.x - path[i - 1].x, p.y - path[i - 1].y);
    const u = run / total;
    const q = { x: p.x + da.x * (1 - u) + db.x * u, y: p.y + da.y * (1 - u) + db.y * u };
    return open ? q : onPitch(q);
  });
  out[0] = { ...start };
  out[out.length - 1] = { ...to };
  return out;
}

/** ある瞬間の盤面（だれがどこにいて、だれがボールを持っているか） */
export interface Pose {
  at: (who: Who) => Point | null;
  holder: Who | null;
  /** 置いてあるボールを、これから蹴る */
  dead: boolean;
  /** ボールのある所（持っている人がいれば、その人の足元） */
  ball: Point;
}

/** 頭から順に置き直す。成り立たない物は外す。poses は、各場面が始まる瞬間（最後は、全部が終わった形） */
export function relink(flow: Flow, base: FlowBase): { flow: Flow; poses: Pose[] } {
  const d = dimsOf(base);
  let now = new Map<Who, Point>();
  const at = (who: Who): Point | null => now.get(who) ?? basePos(base, who);
  let holder: Who | null = takerOf(base);
  let dead = startsDead(base);
  let ballAt: Point = dead || holder == null ? { ...base.ball } : (at(holder) as Point);
  const poses: Pose[] = [];
  const snap = () => {
    const m = new Map(now);
    poses.push({ at: (w) => m.get(w) ?? basePos(base, w), holder, dead, ball: { ...ballAt } });
  };
  const out: Flow = [];
  for (const sc of flow) {
    let b = sc.ball;
    const runs: FlowRun[] = [];
    if (b) {
      if (base.open && b.kind === "dribble" && b.by != null && (holder == null || dead) && distM(at(b.by) ?? { x: Infinity, y: 0 }, ballAt, d) < 1.5) {
        // 練習の図：置いてあるボールまで走ってきた人は、拾って、そのまま運ぶ
        holder = b.by;
        dead = false;
      }
      // だれも持っていない（こぼれた・シュートのあと）時は、すぐそばにいる人
      const by: Who | null = holder ?? closeTo(base, at, ballAt, d);
      const before = out[out.length - 1];
      if (holder == null && by != null && before?.ball?.kind === "pass" && before.ball.by !== by) {
        // こぼれた所にいた人が、続けてプレーするなら、その人へのパスだったことにする
        holder = by;
        ballAt = { ...(at(by) as Point) };
        out[out.length - 1] = { ...before, ball: { ...before.ball, to: by, path: rePath(before.ball.path, before.ball.path[0], ballAt, base.open) } };
      }
      if (b.kind === "dribble" && (holder == null || dead)) {
        // 置いてあるボールは運べない。走りとして残す
        if (b.by != null && at(b.by) && b.by !== by) runs.push({ who: b.by, path: b.path, pace: b.pace, when: "go", ease: b.ease });
        b = null;
      } else if (b.kind === "pass" && b.to != null && (b.to === by || !at(b.to as Who))) {
        b = b.to === by ? null : { ...b, by, to: null };
      } else {
        b = { ...b, by };
      }
    }
    for (const r of [...runs.splice(0), ...sc.runs]) {
      const start = at(r.who);
      if (!start || runs.some((x) => x.who === r.who)) continue;
      if (b?.kind === "dribble" && b.by === r.who) continue;
      const path = rePath(r.path, start, null, base.open);
      if (lenM(path, d) < MIN_RUN_M) continue;
      if (!b && !dead && r.who === holder) {
        // ボールを持っている人が走れば、ドリブル
        b = { kind: "dribble", by: r.who, to: null, path, trajectory: "ground", pace: r.pace, ease: r.ease };
        continue;
      }
      runs.push(path === r.path ? r : { ...r, path });
    }
    if (b) {
      const start = dead || holder == null ? ballAt : (at(holder) as Point);
      let end: Point | null = null;
      if (b.kind === "pass" && b.to != null) {
        const run = runs.find((r) => r.who === b!.to);
        end = run ? last(run.path) : (at(b.to as Who) as Point);
      }
      const path = rePath(b.path, start, end, base.open);
      if (b.kind === "dribble" && lenM(path, d) < MIN_RUN_M) b = null;
      else b = path === b.path ? b : { ...b, path };
    }
    if (!b && !runs.length) continue;
    snap();
    out.push({ ball: b, runs, src: sc.src });
    now = new Map(now);
    for (const r of runs) now.set(r.who, last(r.path));
    if (b) {
      if (b.kind === "dribble") now.set(b.by as Who, last(b.path));
      else {
        dead = false;
        holder = b.kind === "pass" ? (b.to as Who | null) : null;
      }
      ballAt = { ...last(b.path) };
    }
  }
  snap();
  return { flow: out, poses };
}

/** ボールのすぐそば（2.5m）にいる人 */
function closeTo(base: FlowBase, at: (w: Who) => Point | null, ball: Point, d: PitchDims): Who | null {
  let best: Who | null = null;
  let bestM = 2.5;
  for (const w of everyone(base)) {
    const p = at(w);
    const m = p ? distM(p, ball, d) : Infinity;
    if (m < bestM) {
      bestM = m;
      best = w;
    }
  }
  return best;
}

/**
 * 最後のパスを受ける人がいない（遠すぎた）時に、いちばん近い味方が受けに行くことにする。
 * こぼれたままのボールを、続けてつかんだ時に使う
 */
export function claimLast(flow: Flow, base: FlowBase, poses: Pose[]): Flow {
  const k = flow.length - 1;
  const b = flow[k]?.ball;
  if (!b || b.kind !== "pass" || b.to != null) return flow;
  const own = b.by == null || isOwn(b.by);
  const d = dimsOf(base);
  const end = last(b.path);
  const list = everyone(base).filter((w) => isOwn(w) === own && w !== b.by && poses[k].at(w));
  const near = (w: Who) => distM(poses[k + 1].at(w) as Point, end, d);
  if (!list.length) return flow;
  const who = list.reduce((a, w) => (near(w) < near(a) ? w : a));
  return patch(flow, k, (sc) => withReceiver({ ...sc, ball: { ...b, to: who } }, poses[k], who));
}

/* ------------------------------------------------------------------ */
/* 書く                                                                 */
/* ------------------------------------------------------------------ */

export interface Written {
  /** 置き直した後の流れ */
  flow: Flow;
  poses: Pose[];
  moves: Move[];
  stepCount: number;
  /** 各場面のボールのプレーの、始まりと終わり（絶対秒）。走りだけの場面は、走りの始まりと終わり */
  spans: { from: number; to: number; first: number; end: number }[];
}

/** 流れ → 盤面の moves・stepCount（時間はここで決める） */
export function writeFlow(input: Flow, base: FlowBase): Written {
  const { flow, poses } = relink(input, base);
  const seconds = base.seconds ?? { ball: ballSeconds, run: runSeconds };
  const moves: Move[] = [];
  const spans: Written["spans"] = [];
  const free = new Map<Who, number>();
  const freeAt = (w: Who | null): number => (w == null ? 0 : Math.max(0, free.get(w) ?? 0));
  /** ボールを次に出せる時刻・いまの場面の始まり（保存の形での） */
  let ready = 0;
  let origin = 0;
  flow.forEach((sc, step) => {
    const b = sc.ball;
    const list: { move: Omit<Move, "start" | "dur" | "step">; t: number; dur: number }[] = [];
    let from = ready;
    let to = ready;
    if (b) {
      const dur = seconds.ball(b);
      const run = b.kind === "pass" ? sc.runs.find((r) => r.who === b.to) : undefined;
      from = Math.max(ready, freeAt(b.by));
      // 受ける人が、ボールと同時に着けるまで待つ（前の場面の走りの途中なら、その終わりに合わせる）
      if (b.kind === "pass" && b.to != null) from = Math.max(from, freeAt(b.to as Who) + (run ? seconds.run(run) : 0) - dur);
      to = from + dur;
      const move: Omit<Move, "start" | "dur" | "step"> =
        b.kind === "dribble"
          ? { actor: b.by as Who, path: b.path, kind: "dribble" }
          : { actor: "ball", path: b.path, kind: b.kind, trajectory: b.trajectory, ...(b.to != null ? { to: b.to } : {}) };
      list.push({ move: b.ease ? { ...move, ease: b.ease } : move, t: from, dur });
    }
    for (const r of sc.runs) {
      const dur = seconds.run(r);
      const own = b != null && b.kind !== "dribble" && b.by === r.who;
      const receives = b?.kind === "pass" && b.to === r.who;
      let t = receives
        ? to - dur
        : r.when === "meet" && b && !own
          ? to - dur
          : from + (own ? AFTER_KICK_S : 0) + (r.late ?? 0);
      t = Math.max(t, freeAt(r.who));
      free.set(r.who, t + dur);
      list.push({
        move: { actor: r.who, path: r.path, kind: "run", ...(receives ? {} : { sync: r.when }), ...(r.ease ? { ease: r.ease } : {}) },
        t,
        dur,
      });
    }
    // 走りだけの場面は、走り終わってから次へ
    if (!b) to = Math.max(from, ...list.map((x) => x.t + x.dur));
    if (b?.by != null) free.set(b.by, Math.max(freeAt(b.by), b.kind === "dribble" ? to : from));
    if (b?.kind === "pass" && b.to != null) free.set(b.to as Who, Math.max(freeAt(b.to as Who), to));
    let len = 0;
    for (const x of list) {
      const start = r3(x.t - origin);
      const dur = Math.max(0.05, r3(x.dur));
      moves.push({ ...x.move, start, dur, step });
      len = Math.max(len, start + dur);
    }
    spans.push({ from, to, first: Math.min(...list.map((x) => x.t)), end: Math.max(...list.map((x) => x.t + x.dur)) });
    origin += len;
    ready = to;
  });
  return { flow, poses, moves, stepCount: Math.max(1, flow.length), spans };
}

/** 盤面を、流れで置き換えた差分にする（場面だけの描き込み・図形は、元の場面について行く。場面が消えたら、全部の場面の物にする） */
export function flowPatch(
  st: BoardState,
  flow: Flow,
  base: Partial<FlowBase> = {}
): Pick<BoardState, "moves" | "stepCount" | "drawings" | "shapes"> & Partial<FlowBase> & { written: Written } {
  const written = writeFlow(flow, { ...st, ...base });
  const stepOf = (old: number): number | undefined => {
    const i = written.flow.findIndex((sc) => sc.src === old);
    return i < 0 ? undefined : i;
  };
  return {
    ...base,
    moves: written.moves,
    stepCount: written.stepCount,
    drawings: (st.drawings ?? []).map((x) => (x.step == null ? x : { ...x, step: stepOf(x.step) })),
    shapes: (st.shapes ?? []).map((x) => (x.step == null ? x : { ...x, step: stepOf(x.step) })),
    written,
  };
}

/* ------------------------------------------------------------------ */
/* 線の形                                                               */
/* ------------------------------------------------------------------ */

/** 曲げたボールの線（bend = 進む向きの右へのふくらみ ÷ 長さ × 2。0 はまっすぐ） */
export function arc(from: Point, to: Point, bend: number, d: PitchDims): Point[] {
  if (Math.abs(bend) < 0.05) return [{ ...from }, { ...to }];
  const kx = d.pitchWidthM / 100;
  const ky = d.pitchLengthM / 100;
  const dx = (to.x - from.x) * kx;
  const dy = (to.y - from.y) * ky;
  const c = { x: (from.x + to.x) / 2 + (dy * bend) / kx, y: (from.y + to.y) / 2 - (dx * bend) / ky };
  const n = 12;
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return onPitch(lerp(lerp(from, c, t), lerp(c, to, t), t));
  });
}

/** 線のふくらみ（arc の逆。なぞった線にも使う） */
export function bendOf(path: readonly Point[], d: PitchDims): number {
  if (path.length < 3) return 0;
  const a = path[0];
  const b = last(path);
  const kx = d.pitchWidthM / 100;
  const ky = d.pitchLengthM / 100;
  const dx = (b.x - a.x) * kx;
  const dy = (b.y - a.y) * ky;
  const len = Math.hypot(dx, dy);
  if (len < 1) return 0;
  let area = 0;
  let abs = 0;
  let peak = 0;
  let prev = 0;
  let prevU = 0;
  for (const p of path) {
    const px = (p.x - a.x) * kx;
    const py = (p.y - a.y) * ky;
    const off = (px * dy - py * dx) / len;
    const u = (px * dx + py * dy) / len;
    area += ((off + prev) / 2) * (u - prevU);
    abs += Math.abs(((off + prev) / 2) * (u - prevU));
    if (Math.abs(off) > Math.abs(peak)) peak = off;
    prev = off;
    prevU = u;
  }
  // 右へ左へふらついた線は、曲げたつもりではない
  if (abs < 1e-6 || Math.abs(area) / abs < 0.75) return 0;
  return clamp((2 * peak) / len, -0.7, 0.7);
}

/** 指でなぞった線を、なめらかな線にする。まっすぐに近ければ 2 点 */
export function tidyPath(raw: readonly Point[], d: PitchDims): Point[] {
  const kx = d.pitchWidthM / 100;
  const ky = d.pitchLengthM / 100;
  const m = raw.map((p) => ({ x: p.x * kx, y: p.y * ky }));
  const thin = rdp(m, 0.55);
  const a = thin[0];
  const b = last(thin);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const back = (p: Point): Point => onPitch({ x: p.x / kx, y: p.y / ky });
  const off = Math.max(0, ...thin.map((p) => offLine(p, a, b)));
  if (thin.length < 3 || (off < Math.max(0.7, len * 0.05) && pathLen(thin) < len * 1.1)) return [back(a), back(b)];
  // 角を丸める（Catmull-Rom）。1.4m ごと、多くて 28 点
  const n = clamp(Math.round(pathLen(thin) / 1.4), 4, 27);
  const seg = thin.length - 1;
  const dense: Point[] = [];
  for (let i = 0; i < seg; i++) {
    const p0 = thin[Math.max(0, i - 1)];
    const p1 = thin[i];
    const p2 = thin[i + 1];
    const p3 = thin[Math.min(seg, i + 2)];
    for (let k = 0; k < 10; k++) {
      const t = k / 10;
      const q = (u: number, v: number, w: number, z: number) =>
        0.5 * (2 * v + (w - u) * t + (2 * u - 5 * v + 4 * w - z) * t * t + (3 * v - u - 3 * w + z) * t * t * t);
      dense.push({ x: q(p0.x, p1.x, p2.x, p3.x), y: q(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  dense.push(b);
  const total = pathLen(dense);
  const out: Point[] = [];
  let i = 1;
  let run = 0;
  for (let k = 0; k <= n; k++) {
    const goal = (total * k) / n;
    while (i < dense.length - 1 && run + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y) < goal) {
      run += Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y);
      i++;
    }
    const s = Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y) || 1;
    out.push(back(lerp(dense[i - 1], dense[i], clamp((goal - run) / s, 0, 1))));
  }
  out[0] = back(a);
  out[out.length - 1] = back(b);
  return out;
}

function offLine(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0, 1) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

function rdp(pts: Point[], tol: number): Point[] {
  if (pts.length < 3) return pts.slice();
  let far = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const o = offLine(pts[i], pts[0], last(pts));
    if (o > far) {
      far = o;
      at = i;
    }
  }
  if (far <= tol) return [pts[0], last(pts)];
  return [...rdp(pts.slice(0, at + 1), tol).slice(0, -1), ...rdp(pts.slice(at), tol)];
}

/* ------------------------------------------------------------------ */
/* つかんで離した時に、何になるか（§2・§5-4）                             */
/* ------------------------------------------------------------------ */

/** 攻めるゴールの y（味方は 100、相手は 0） */
export const goalY = (who: Who | null): 0 | 100 => (who != null && !isOwn(who) ? 0 : 100);

/** いまのボールを蹴る人。置いてあるボールなら、キックする人 */
export const kickerOf = (base: FlowBase, pose: Pose): Who | null => pose.holder ?? (pose.dead ? takerOf(base) : null);

/** ゴールの中へ離したか。slackM = 指の太さのぶんの余り（m） */
export function goalAt(p: Point, d: PitchDims, slackM: number): 0 | 100 | null {
  const x = (Math.abs(p.x - 50) * d.pitchWidthM) / 100;
  if (x > d.goalWidthM / 2 + Math.min(1.2, slackM)) return null;
  const top = ((100 - p.y) * d.pitchLengthM) / 100;
  const bottom = (p.y * d.pitchLengthM) / 100;
  if (top <= Math.min(2.2, slackM)) return 100;
  if (bottom <= Math.min(2.2, slackM)) return 0;
  return null;
}

/** ゴールの枠の中の、狙った所 */
export function goalPoint(x: number, y: 0 | 100, d: PitchDims): Point {
  const half = ((d.goalWidthM / 2 - 0.35) / d.pitchWidthM) * 100;
  return { x: clamp(x, 50 - half, 50 + half), y };
}

/** サイドから、相手のペナルティエリアへ入れるボールか */
export function isCross(from: Point, to: Point, gy: 0 | 100, d: PitchDims): boolean {
  const depth = (p: Point) => (Math.abs(gy - p.y) * d.pitchLengthM) / 100;
  const side = (p: Point) => (Math.abs(p.x - 50) * d.pitchWidthM) / 100;
  return (
    side(from) >= d.paWidthM / 2 - 2.5 && depth(from) <= d.pitchLengthM * 0.36 && side(to) <= d.paWidthM / 2 && depth(to) <= d.paDepthM + 1
  );
}

/** 空いている所へのパスを受ける、いちばん近い味方（GK は除く） */
export function autoReceiver(base: FlowBase, pose: Pose, by: Who | null, to: Point, d: PitchDims): Who | null {
  const own = by == null || isOwn(by);
  const reach = d.pitchLengthM * (d.pitchLengthM > 90 ? 0.23 : 0.25);
  const list = everyone(base).filter((w) => isOwn(w) === own && w !== by && !isKeeper(base, w));
  let best: Who | null = null;
  let bestM = reach;
  for (const w of list) {
    const p = pose.at(w);
    if (!p) continue;
    const m = distM(p, to, d);
    if (m < bestM) {
      bestM = m;
      best = w;
    }
  }
  return best;
}

/** GK か。相手は、自分のゴールにいちばん近い人 */
export function isKeeper(base: FlowBase, who: Who): boolean {
  if (typeof who === "number") return base.slots[who]?.role === "GK";
  const opps = base.opponents ?? [];
  const d = dimsOf(base);
  const goal = { x: 50, y: 100 };
  const me = opps[oppIndex(who)];
  return me != null && distM(me, goal, d) < 9 && opps.every((o) => distM(o, goal, d) >= distM(me, goal, d) - 1e-9);
}

/** 自分が守るゴールの前で離した時に、キーパーへ戻すとみなす、キーパーからの離れ（m） */
const BACK_M = 8;

export interface Drop {
  /** ball = ボールをつかんだ／body = ボールを持っている人をつかんだ */
  grabbed: "ball" | "body";
  /** なぞった線（盤面の %。始まりから、離した所まで） */
  pts: Point[];
  /** 離した所にいる人 */
  over: Who | null;
  slackM: number;
}

/** ボールのプレーを決める（receiver は、空いている所へ走り込んで受ける人）。短すぎる時は null */
export function judge(base: FlowBase, pose: Pose, drop: Drop): { ball: FlowBall; receiver: Who | null } | null {
  const d = dimsOf(base);
  const by = pose.holder;
  const from = pose.dead || by == null ? pose.ball : (pose.at(by) as Point);
  const end = last(drop.pts);
  const goal = goalAt(end, d, drop.slackM);
  // ゴールの前で離しても、シュートにしない時が 2 つある：蹴る側が守るゴール（そこのキーパーへ戻す）と、味方のキーパーの上（相手の球を捕る）
  const kicker = kickerOf(base, pose);
  const home = goal != null && kicker != null && goal !== goalY(kicker);
  const gk = goal == null ? null : (everyone(base).find((w) => w !== by && isOwn(w) === (goal === 0) && isKeeper(base, w)) ?? null);
  const held = drop.over != null && drop.over !== by ? drop.over : null;
  if (goal != null && !home && !(goal === 0 && held != null && held === gk)) {
    const to = goalPoint(end.x, goal, d);
    const shot: FlowBall = { kind: "shot", by, to: "goal", path: arc(from, to, bend(drop.pts, d), d), trajectory: "driven", pace: 1, ease: "linear" };
    return { ball: shot, receiver: null };
  }
  const near = home && drop.grabbed === "ball" && gk != null ? pose.at(gk) : undefined;
  const over = held ?? (near && distM(near, end, d) < BACK_M ? gk : null);
  if (distM(from, end, d) < Math.max(1.2, drop.slackM * 0.8)) return null;
  if (over == null && drop.grabbed === "body" && !pose.dead && by != null) {
    const path = tidyPath([from, ...drop.pts], d);
    return { ball: { kind: "dribble", by, to: null, path, trajectory: "ground", pace: 1 }, receiver: null };
  }
  const receiver = over ?? autoReceiver(base, pose, by, end, d);
  const to = over != null ? (pose.at(over) as Point) : onPitch(end);
  return {
    ball: {
      kind: "pass",
      by,
      to: receiver,
      path: arc(from, to, bend(drop.pts, d), d),
      trajectory: defaultHeight(base, pose, from, to, d),
      pace: 1,
      ease: "linear",
    },
    receiver: over == null ? receiver : null,
  };
}

/** なぞった線から読む曲がり。少しのふくらみは、まっすぐとみなす */
function bend(pts: readonly Point[], d: PitchDims): number {
  const b = bendOf(pts, d);
  return Math.abs(b) < 0.14 ? 0 : clamp(b, -0.5, 0.5);
}

/** 高さの既定。長いボールとクロスは浮き球。ゴールラインの近くからの折り返しはグラウンダー */
function defaultHeight(base: FlowBase, pose: Pose, from: Point, to: Point, d: PitchDims): BallTrajectory {
  const m = distM(from, to, d);
  const gy = goalY(pose.holder);
  if (pose.dead && base.setPiece?.kind === "throwin") return m < 13 ? "ground" : "lofted";
  const depth = (p: Point) => (Math.abs(gy - p.y) * d.pitchLengthM) / 100;
  if (isCross(from, to, gy, d)) return !pose.dead && depth(from) < 5 && depth(to) - depth(from) > 4 ? "ground" : "lofted";
  if (pose.dead) return m > 18 ? "lofted" : "ground";
  return m > 28 ? "lofted" : "ground";
}

/* ------------------------------------------------------------------ */
/* 直す（どれも、新しい流れを返す。つなぎ直しは writeFlow が行う）          */
/* ------------------------------------------------------------------ */

const scene = (ball: FlowBall | null, runs: FlowRun[] = []): FlowScene => ({ ball, runs, src: null });
const patch = (flow: Flow, k: number, f: (sc: FlowScene) => FlowScene): Flow => flow.map((sc, i) => (i === k ? f(sc) : sc));

/** 走り込んで受ける人の走りを足す（すでに走っていれば、終わりをのばす） */
function withReceiver(sc: FlowScene, pose: Pose, who: Who | null): FlowScene {
  if (who == null || !sc.ball) return sc;
  const end = last(sc.ball.path);
  const mine = sc.runs.find((r) => r.who === who);
  const start = pose.at(who);
  if (!start) return sc;
  const path = mine ? [...mine.path, { ...end }] : [{ ...start }, { ...end }];
  const run: FlowRun = { who, path, pace: mine?.pace ?? 1, when: "meet" };
  return { ...sc, runs: [...sc.runs.filter((r) => r.who !== who), run] };
}

/** 受ける人が変わった時に、前の人の「受けに行く走り」を外す */
function withoutReceiver(sc: FlowScene): FlowScene {
  const to = sc.ball?.kind === "pass" ? sc.ball.to : null;
  return to == null ? sc : { ...sc, runs: sc.runs.filter((r) => r.who !== to) };
}

/**
 * k 番目の瞬間に、ボールのプレーを描く。k が終わり（flow.length）なら、つづきに足す。
 * dropped = 成り立たなくなって消した、後ろのプレーの数
 */
export function drawBall(
  flow: Flow,
  poses: Pose[],
  k: number,
  made: { ball: FlowBall; receiver: Who | null }
): { flow: Flow; at: number; dropped: number } {
  const { ball, receiver } = made;
  const count = (list: Flow) => list.filter((sc) => sc.ball).length;
  const cur = flow[k];
  const pose = poses[k];
  if (!cur) return { flow: [...flow, withReceiver(scene(ball), pose, receiver)], at: flow.length, dropped: 0 };
  // まだボールのプレーが無い場面（走りだけ先に描いた）に入る
  if (!cur.ball) return { flow: patch(flow, k, (sc) => withReceiver({ ...sc, ball }, pose, receiver)), at: k, dropped: 0 };
  const old = cur.ball;
  if (ball.kind === "dribble" && old.kind !== "dribble") {
    return { flow: [...flow.slice(0, k), scene(ball), ...flow.slice(k)], at: k, dropped: 0 };
  }
  const same = ball.kind === old.kind && ball.to === old.to;
  const bare = ball.kind === "pass" || old.kind === "pass" ? withoutReceiver(cur) : cur;
  const redrawn = withReceiver({ ...bare, ball }, pose, receiver);
  const rest = same ? flow.slice(k + 1) : [];
  return { flow: [...flow.slice(0, k), redrawn, ...rest], at: k, dropped: same ? 0 : count(flow.slice(k + 1)) };
}

/** 走りの出だしの既定。ボールが飛ぶ間は「合わせる」、ドリブルの間と、出した本人は「すぐ出る」 */
const defaultWhen = (ball: FlowBall | null, who: Who): FlowRun["when"] =>
  !ball || (ball.kind === "pass" && ball.by !== who) ? "meet" : "go";

/**
 * 走りを描く。k 番目の瞬間なら、その場面の走りを描き直す。
 * つづき（k = flow.length）なら、いま描いたばかりの場面に加える（もう走っている人は、その先へのばす）。
 * takes = その場面のボールを、この人が受けるようにする
 */
export function drawRun(flow: Flow, k: number, who: Who, path: Point[], takes: boolean): { flow: Flow; at: number } {
  const end = k >= flow.length;
  const i = end ? flow.length - 1 : k;
  if (i < 0) return { flow: [scene(null, [{ who, path, pace: 1, when: "meet" }])], at: 0 };
  return {
    at: i,
    flow: patch(flow, i, (sc) => {
      const base = takes && sc.ball?.kind === "pass" && sc.ball.to !== who ? withoutReceiver(sc) : sc;
      const mine = base.runs.find((r) => r.who === who);
      const run: FlowRun = {
        who,
        path: end && mine ? [...mine.path, ...path.slice(1)] : path,
        pace: mine?.pace ?? 1,
        when: mine?.when ?? defaultWhen(sc.ball, who),
      };
      const ball = takes && base.ball?.kind === "pass" ? { ...base.ball, to: who } : base.ball;
      return { ...base, ball, runs: [...base.runs.filter((r) => r.who !== who), run] };
    }),
  };
}

/** ボールのプレーを消す。最初のキックを消したら、後ろも全部消す */
export function eraseBall(flow: Flow, base: FlowBase, k: number): { flow: Flow; dropped: number } {
  const first = flow.findIndex((sc) => sc.ball);
  const sc = flow[k];
  if (!sc?.ball) return { flow, dropped: 0 };
  const bare = { ...withoutReceiver(sc), ball: null };
  if (k === first && startsDead(base)) {
    return { flow: [...flow.slice(0, k), bare], dropped: flow.slice(k + 1).filter((x) => x.ball).length };
  }
  // 残った走りは、となりの場面へ移す（1 人 1 本）
  const next = flow[k + 1];
  const prev = flow[k - 1];
  const free = (to: FlowScene | undefined) => (to ? bare.runs.filter((r) => !to.runs.some((x) => x.who === r.who) && to.ball?.by !== r.who) : []);
  const out = flow.slice();
  if (next) out[k + 1] = { ...next, runs: [...free(next), ...next.runs] };
  else if (prev) out[k - 1] = { ...prev, runs: [...prev.runs, ...free(prev)] };
  if (next || prev) out.splice(k, 1);
  else out[k] = bare;
  return { flow: out, dropped: 0 };
}

export function eraseRun(flow: Flow, k: number, who: Who): Flow {
  return patch(flow, k, (sc) => ({ ...sc, runs: sc.runs.filter((r) => r.who !== who) }));
}

export function editBall(flow: Flow, k: number, change: Partial<Pick<FlowBall, "trajectory" | "pace" | "path">>): Flow {
  return patch(flow, k, (sc) => (sc.ball ? { ...sc, ball: { ...sc.ball, ...change } } : sc));
}

export function editRun(flow: Flow, k: number, who: Who, change: Partial<Pick<FlowRun, "pace" | "when">>): Flow {
  return patch(flow, k, (sc) => ({
    ...sc,
    runs: sc.runs.map((r) => (r.who === who ? { ...r, ...change, late: change.when ? undefined : r.late } : r)),
  }));
}

/** パス ⇔ ドリブル（空いている所へ出したのか、運んだのかを取り違えた時） */
export function swapKind(flow: Flow, base: FlowBase, poses: Pose[], k: number): { flow: Flow; dropped: number } {
  const b = flow[k]?.ball;
  const pose = poses[k];
  if (!b || b.kind === "shot" || !pose || pose.dead) return { flow, dropped: 0 };
  const d = dimsOf(base);
  const from = b.path[0];
  const end = last(b.path);
  const made =
    b.kind === "dribble"
      ? judge(base, pose, { grabbed: "ball", pts: [from, end], over: null, slackM: 0.5 })
      : judge(base, pose, { grabbed: "body", pts: b.path, over: null, slackM: 0.5 });
  if (!made || distM(from, end, d) < MIN_RUN_M) return { flow, dropped: 0 };
  const sc = withReceiver({ ...withoutReceiver(flow[k]), ball: made.ball }, pose, made.receiver);
  // 後ろは「いま持っている人」のプレーとして残す
  return { flow: patch(flow, k, () => sc), dropped: 0 };
}

/** 線の先・曲がりの丸で直す。受ける人は、別の人の上で離した時だけ変わる */
export function moveEnd(flow: Flow, base: FlowBase, poses: Pose[], k: number, end: Point, over: Who | null, slackM: number): { flow: Flow; dropped: number } {
  const b = flow[k]?.ball;
  const pose = poses[k];
  if (!b || !pose) return { flow, dropped: 0 };
  const d = dimsOf(base);
  const from = b.path[0];
  if (b.kind === "dribble") {
    if (distM(from, end, d) < MIN_RUN_M) return { flow, dropped: 0 };
    return { flow: editBall(flow, k, { path: rePath(b.path, from, onPitch(end)) }), dropped: 0 };
  }
  const curve = bendOf(b.path, d);
  const made = judge(base, pose, { grabbed: "ball", pts: [from, end], over, slackM });
  if (!made) return { flow, dropped: 0 };
  const keeps = made.ball.kind === "pass" && b.kind === "pass" && over == null && b.to != null;
  const to = keeps ? (b.to as Who) : made.receiver;
  const ball: FlowBall = {
    ...made.ball,
    to: keeps ? (b.to as Who) : made.ball.to,
    path: arc(from, last(made.ball.path), curve, d),
    trajectory: made.ball.kind === b.kind ? b.trajectory : made.ball.trajectory,
    pace: b.pace,
  };
  const count = flow.slice(k + 1).filter((sc) => sc.ball).length;
  if (keeps) {
    // 受ける人の走りの終わりを、新しい所へ
    const mine = flow[k].runs.find((r) => r.who === to);
    const start = pose.at(to as Who) as Point;
    const run: FlowRun = { who: to as Who, path: mine ? rePath(mine.path, start, last(ball.path)) : [start, last(ball.path)], pace: mine?.pace ?? 1, when: "meet" };
    return { flow: patch(flow, k, (sc) => ({ ...sc, ball, runs: [...sc.runs.filter((r) => r.who !== to), run] })), dropped: 0 };
  }
  const sc = withReceiver({ ...withoutReceiver(flow[k]), ball }, pose, made.receiver);
  const same = ball.kind === b.kind && ball.to === b.to;
  return { flow: [...flow.slice(0, k), sc, ...(same ? flow.slice(k + 1) : [])], dropped: same ? 0 : count };
}

/** 曲がりだけを直す（-0.7〜0.7） */
export function setBend(flow: Flow, base: FlowBase, k: number, value: number): Flow {
  const b = flow[k]?.ball;
  if (!b || b.kind === "dribble") return flow;
  return editBall(flow, k, { path: arc(b.path[0], last(b.path), clamp(value, -0.7, 0.7), dimsOf(base)) });
}

/** 3D の「キック調整」：step 番の場面のボールの、行き先・曲がり・高さを直す。まだボールの線が無ければ、target へ蹴る線を作る */
export function aimBall(
  st: BoardState,
  step: number,
  change: { target?: Point; curve?: number; trajectory?: BallTrajectory }
): { patch: Partial<BoardState>; dropped: number } | null {
  const w = writeFlow(readFlow(st), st);
  const d = dimsOf(st);
  const k = Math.min(step, w.flow.length);
  const cur = w.flow[k]?.ball;
  const kicks = cur != null && cur.kind !== "dribble";
  const by = w.poses[k].holder;
  /** 選手を押した時は、その人の（場面の終わりの）足元へ */
  const after = w.poses[Math.min(k + 1, w.poses.length - 1)];
  const mate = (p: Point): Who | null => {
    const near = nearest(st, everyone(st).filter((x) => x !== by && (by == null || isOwn(x) === isOwn(by))), p, d, (x) => after.at(x));
    return near != null && distM(after.at(near) as Point, p, d) < 1.2 ? near : null;
  };
  let flow = w.flow;
  let dropped = 0;
  let at = k;
  if (change.target) {
    const over = mate(change.target);
    if (kicks) ({ flow, dropped } = moveEnd(flow, st, w.poses, k, change.target, over, 1));
    else {
      const from = w.poses[k].dead || by == null ? w.poses[k].ball : (w.poses[k].at(by) as Point);
      const made = judge(st, w.poses[k], { grabbed: "ball", pts: [from, change.target], over, slackM: 1 });
      if (!made) return null;
      ({ flow, at, dropped } = drawBall(flow, w.poses, k, made));
    }
  } else if (!kicks) return null;
  if (change.curve !== undefined) flow = setBend(flow, st, at, change.curve);
  if (change.trajectory) flow = editBall(flow, at, { trajectory: change.trajectory });
  const { written, ...patch } = flowPatch(st, flow);
  return written.flow.length ? { patch, dropped } : null;
}

/** 2 つの動きの並びが、同じ物か（読み直して書いただけの、ごく小さな違いは同じとみなす） */
export function sameMoves(a: readonly Move[], b: readonly Move[]): boolean {
  const near = (x: number, y: number, tol: number) => Math.abs(x - y) <= tol;
  // 同じ場面の中の並び順は、動きに関係しない
  const lined = (list: readonly Move[]) =>
    [...list].sort((p, q) => (p.step ?? 0) - (q.step ?? 0) || String(p.actor).localeCompare(String(q.actor)) || p.start - q.start);
  const other = lined(b);
  return (
    a.length === b.length &&
    lined(a).every((m, i) => {
      const o = other[i];
      return (
        m.actor === o.actor &&
        (m.step ?? 0) === (o.step ?? 0) &&
        m.kind === o.kind &&
        m.to === o.to &&
        m.trajectory === o.trajectory &&
        m.sync === o.sync &&
        near(m.start, o.start, 0.002) &&
        near(m.dur, o.dur, 0.002) &&
        m.path.length === o.path.length &&
        m.path.every((p, j) => near(p.x, o.path[j].x, 0.02) && near(p.y, o.path[j].y, 0.02))
      );
    })
  );
}

/* ------------------------------------------------------------------ */
/* 名前                                                                 */
/* ------------------------------------------------------------------ */

const KIND_LABEL: Record<string, string> = { ck: "CK", fk: "FK", throwin: "スローイン", gk: "ゴールキック", pk: "PK" };

/** ボールのプレーの名前（first = 流れの最初のボールのプレー） */
export function ballName(base: FlowBase, b: FlowBall, first: boolean): string {
  if (first && startsDead(base) && base.setPiece) return KIND_LABEL[base.setPiece.kind] ?? "キック";
  if (b.kind === "dribble") return "ドリブル";
  if (b.kind === "shot") return "シュート";
  return isCross(b.path[0], last(b.path), goalY(b.by), dimsOf(base)) ? "クロス" : "パス";
}

export function sceneName(base: FlowBase, flow: Flow, k: number): string {
  const b = flow[k]?.ball;
  if (!b) return "走り";
  return ballName(base, b, flow.findIndex((sc) => sc.ball) === k);
}

const HEIGHT_LABEL: Record<BallTrajectory, string> = { ground: "グラウンダー", driven: "ライナー", lofted: "浮き球" };
const THROW_LABEL: Record<BallTrajectory, string> = { ground: "足元へ", driven: "速く", lofted: "山なり" };
/** ボールの高さの名前。スローインだけ言い方が違う */
export const heightLabels = (throwIn: boolean): Record<BallTrajectory, string> => (throwIn ? THROW_LABEL : HEIGHT_LABEL);
export const HEIGHTS: BallTrajectory[] = ["ground", "driven", "lofted"];
