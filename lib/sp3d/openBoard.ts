/**
 * 戦術ボードの盤面を、3D の動きの計画のために読み直す（specs/board-drill-3d.md §2-6）。three にも画面にも依存しない。
 *
 * 2D で指でなぞったボールの線には、だれが出して、だれが受けるかが書かれていない（保存の `to` が付くのは、持っている人を
 * 決めて、味方かゴールを押した線だけ）。2D では印が動くだけなので困らないが、3D では、だれかが蹴って、だれかが受ける。
 * そこで、線を 1 本ずつではなく、始めから終わりまでまとめて見て、いちばん無理のない持ち主の並びを選ぶ。
 * 盤面・2D の再生・保存・場面の長さ・線の並びは変えない（線の番号で、画面の線と 3D のボールをつないでいるため）。
 */
import { absStart, actorPos, alongPath, animTotal, carryPos, stepDur } from "../animation";
import { findOppKeeper, findOwnKeeper, worldPathLengthM, type PitchDims } from "../setPiece3d";
import { goalPoint, isCross } from "../spFlow";
import { isOppActor, moveKind, type Actor, type BoardState, type Move, type Point } from "../types";
import { chosenPace } from "./timeline";

export type Person = Exclude<Actor, "ball">;

export interface OpenBoard extends BoardState {
  /**
   * だれも持っていないボールを、始めに蹴る・運ぶ人と、ボールの所。離れている（apart）なら、since（盤面の秒。1 本目の線の始まり）
   * までは、盤面で立っている所にいて、そのあとの自分の線は、ボールの所から続く。
   * way = 運ぶ人が、ボールの手前まで来る道（蹴る人の助走は、計画が作る）
   */
  opener?: { who: Person; at: Point; since: number; apart: boolean; way?: Point[] };
  /** 道を変えた線・足した線の、人が選んだ速さ（timeline.ts の chosenPace。もとの線のとおり・足した線は、ふつう） */
  paces?: ReadonlyMap<Move, number>;
  /** 描いてある線の本数（moves の前から。そのあとは、描いていない走りで、芝の上に引かない） */
  drawn?: number;
  /** 途中の人が受けて出す線（もとの番号 → 分けた最後の線の番号と、途中の人・その人の足元にある点の番号） */
  relays?: ReadonlyMap<number, Relays>;
}

export interface Relays {
  last: number;
  via: { who: Person; at: number }[];
}

/** 線の終わりにいて、そのまま受ける人の遠さ（m） */
const TAKE_M = 5.5;
/** 描いていなくても、走っていって受ける・こぼれたボールを蹴る人の遠さ（m。motionPlan.ts の TAKER_RANGE_M と同じ）と、始めに置いてあるボールの所へ来る人の遠さ */
const FETCH_M = 16;
const FIRST_M = 45;
/** 相手のボールの着く所から、これより近くで終わる走りの線がある人は、奪いに行く人（m） */
const STEAL_M = 3;
/** ボールと並んで走って、同じ所で終わる人は、運んでいる（m。始まりと終わりのずれ） */
const BESIDE_M = [5, 6];
/** ゴールの前で終わる線をシュートと読む、ゴールの線までの遠さ（m）。[その先が枠の近くへ向かう, 指で描ける端（97%）で終わる, キーパーの所で終わる, 「シュート」と決めてある] */
const SHOT_M = [6.5, 3.4, 12, 30];
/** 「ワードで作成」が書く、シュートの終わり（lib/tacticsScene.ts）。打つ人をゴールの横まで動かして、線の向きが枠から外れても、シュート */
const WORD_SHOT: Point = { x: 50, y: 96 };
/** 枠の外へ、これだけ外れていてもよい（m） */
const WIDE_M = [2.5, 1.6, 2.5, 6];
/** 浮かせるパスの長さ（m。lib/spFlow.ts の既定と同じ）。ゴールの線の近くから、後ろへ折り返す球は転がす（ゴールの線からの遠さ・戻す長さ） */
const LOFT_M = 28;
const CUT_BACK_M = [5, 4];
/**
 * 読み方の、無理の大きさ（m にそろえる）。foe = 相手に渡る。loose = だれも受けない（最後の線・途中の線）。
 * dribble = 描いていないのに運ぶ（ここまでの長さ m と、それより長い 1m ごと）。later = あとで走る線のある人を、先に動かす。
 * unknown = だれも蹴らない（途中の線・始めの線）。start = 置いてあるボールまでの、遠さ 1m ごと。busy = ほかへ走る線のある人が、
 * その前に蹴る。gone = 前の場面で、ボールと関わりのない所へ走る線のある人が、その線をやめて蹴る
 */
const COST = { foe: 3.5, loose: [5.5, 14], shot: 2, dribble: [5, 15, 0.6], keeper: 4, later: 1.5, unknown: [8, 60], start: 0.5, busy: 1, gone: 10 };
/** 始めに蹴る人が、ボールからこれより遠ければ、そこまで来る（m） */
const APART_M = 1.5;
/** 運ぶ人が、始めに立つ、ボールの手前（m）と、ボールの向こうから来るときに、踏まないように横へふくらむ量（m） */
const BEHIND_M = 0.5;
const ROUND_M = 1.5;
/** 描いてある所と、いまいる所が、これより離れていれば、球の着く所まで走る（m） */
const OFF_M = 1;
/** 走り込む人の線の終わりが、球の着く所と、これより離れていれば、そこへ着くように曲げる（m） */
const MEET_M = 0.6;
/** 線の途中の角が、人の足元と、これより近ければ、その人が受けて出す（m）と、分けた線の短さの限り（m） */
const FEET_M = 0.05;
const RELAY_M = 3;

/** 1 本の線の読み方。前の線の読み方につながる */
interface Reading {
  i: number;
  cost: number;
  /** 出した人・そのあと持っている人（いなければ null） */
  by: Person | null;
  who: Person | null;
  as: "pass" | "shot" | "carry" | "loose";
  /** 描いていないが、線の終わりまで走る人 */
  walk: Person | null;
  prev: Reading | null;
}

/**
 * 「ワードで作成」は、同じ場面で続くパスを、1 本の線につないで書く（lib/tacticsScene.ts）。途中の角が、そこにいる人の足元と
 * ぴったり同じなら（指でなぞった線では起きない）、その人が受けて出したと読んで、線を分ける。1 本目はもとの番号に、続きは後ろに置く
 */
function splitRelays(state: BoardState, dims: PitchDims): { moves: Move[]; relays: Map<number, Relays> } {
  const moves = [...state.moves];
  const relays = new Map<number, Relays>();
  const far = (p: Point, q: Point) => worldPathLengthM([p, q], dims);
  const people: Person[] = [...state.slots.flatMap((s, i) => (s.pid == null ? [] : [i])), ...(state.opponents ?? []).map((_, i): Person => `opp${i}`)];
  state.moves.forEach((m, index) => {
    const { path } = m;
    if (m.actor !== "ball" || m.to !== undefined || path.length < 3 || moveKind(m) === "dribble") return;
    const start = absStart(state.moves, m);
    const all = worldPathLengthM(path, dims);
    const cuts: { who: Person; at: number; t: number }[] = [];
    for (let at = 1; at < path.length - 1; at++) {
      const from = cuts[cuts.length - 1];
      const done = worldPathLengthM(path.slice(0, at + 1), dims);
      if (worldPathLengthM(path.slice(from?.at ?? 0, at + 1), dims) < RELAY_M || all - done < RELAY_M) continue;
      for (const who of people) {
        const run = state.moves.find((r) => r.actor === who && (r.step ?? 0) === (m.step ?? 0) && r.path.length > 1);
        const [first, last] = run ? [run.path[0], run.path[run.path.length - 1]] : [actorPos(who, start, state.moves, state.slots, state.ball, state.opponents), null];
        const ends = last !== null && far(last, path[at]) < FEET_M;
        if (!ends && far(first, path[at]) >= FEET_M) continue;
        // 走る線のある人は、走り終わって受けるか、受けて走り出す
        const t = run ? run.start + (ends ? run.dur : 0) : m.start + (m.dur * done) / all;
        cuts.push({ who, at, t: Math.max((from?.t ?? m.start) + 0.1, Math.min(m.start + m.dur - 0.1, t)) });
        break;
      }
    }
    if (!cuts.length) return;
    const knots = [{ at: 0, t: m.start }, ...cuts, { at: path.length - 1, t: m.start + m.dur }];
    const parts = cuts.map((c, k): Move => ({ ...m, path: path.slice(c.at, knots[k + 2].at + 1), start: c.t, dur: Math.max(0.1, knots[k + 2].t - c.t) }));
    moves[index] = { ...m, path: path.slice(0, cuts[0].at + 1), dur: cuts[0].t - m.start, ...(moveKind(m) === "shot" && { kind: "pass" as const }) };
    moves.push(...parts.map((p, k): Move => (k < parts.length - 1 && moveKind(p) === "shot" ? { ...p, kind: "pass" } : p)));
    relays.set(index, { last: moves.length - 1, via: cuts.map(({ who, at }) => ({ who, at })) });
  });
  return { moves, relays };
}

export function openBoard(state: BoardState, dims: PitchDims): OpenBoard {
  if (state.setPiece) return state;
  const { opponents, ball } = state;
  const { moves, relays } = splitRelays(state, dims);
  const keeper = findOwnKeeper(state);
  // 2D の役割は置いた所で決まるので、ゴールの前まで戻った人もみな GK になる。3D では 1 人だけにする
  const slots = state.slots.map((s, i) => (i === keeper ? { ...s, role: "GK" as const } : s.role === "GK" ? { ...s, role: "CB" as const } : s));
  const board: OpenBoard = { ...state, slots };
  const lines = moves
    .filter((m) => m.actor === "ball" && m.path.length >= 2 && m.dur > 0)
    .map((m) => ({ m, start: absStart(moves, m), from: m.path[0], to: m.path[m.path.length - 1], length: worldPathLengthM(m.path, dims) }))
    .sort((a, b) => a.start - b.start);

  const people: Person[] = [...slots.flatMap((s, i) => (s.pid == null ? [] : [i])), ...(opponents ?? []).map((_, i): Person => `opp${i}`)];
  const far = (p: Point, q: Point) => Math.hypot(((p.x - q.x) * dims.pitchWidthM) / 100, ((p.y - q.y) * dims.pitchLengthM) / 100);
  const runs = moves.filter((m) => m.actor !== "ball" && m.path.length >= 2);
  /** 直した線（もとの線 → 直した線） */
  const read = new Map<Move, Move>();
  const paces = new Map<Move, number>();
  // 前の場面に、あとから線を足すと、次の線の始まりが、着いた所から離れたまま残る。着いた所から走り出す
  for (const p of people) {
    const own = runs.filter((q) => q.actor === p).sort((a, b) => absStart(moves, a) - absStart(moves, b));
    own.slice(1).forEach((q, k) => {
      const was = own[k].path[own[k].path.length - 1];
      if (far(was, q.path[0]) > OFF_M) read.set(q, { ...q, path: [was, ...q.path.slice(1)] });
    });
  }
  /** 直した線を、もとの番号のまま並べる。速さは、人が選んだとおり */
  const written = (): Move[] => {
    for (const m of runs) if (read.has(m)) paces.set(read.get(m)!, chosenPace(m));
    return moves.map((m) => read.get(m) ?? m);
  };
  if (!lines.length) return { ...board, paces, moves: written() };

  const holder = people.find((p) => p === state.holder) ?? null;
  const oppKeeper: Person = `opp${findOppKeeper(state)}`;
  const isKeeper = (p: Person) => p === keeper || p === oppKeeper;
  const foes = (a: Person, b: Person) => isOppActor(a) !== isOppActor(b);
  const whereAt = (t: number) => new Map(people.map((p) => [p, actorPos(p, t, moves, slots, ball, opponents)]));
  const runIn = (p: Person, step: number) => runs.find((r) => r.actor === p && (r.step ?? 0) === step);
  const end = animTotal(moves, state.stepCount);
  /** 線ごとの、出るとき・着くとき・次の線が出るときの、みんなの場所 */
  const seen = lines.map((l, i) => ({ start: whereAt(l.start), land: whereAt(l.start + l.m.dur), next: whereAt(lines[i + 1]?.start ?? end) }));

  /** 足した走りのあとの場所。そのあとに自分の走る線があれば、描いてある場所 */
  const spot = (at: ReadonlyMap<Person, Point>, t: number, p: Person, past: Reading | null): Point => {
    for (let r = past; r; r = r.prev) {
      if (r.walk !== p) continue;
      const since = lines[r.i].start;
      return runs.some((m) => m.actor === p && absStart(moves, m) > since && absStart(moves, m) < t) ? at.get(p)! : lines[r.i].to;
    }
    return at.get(p)!;
  };

  /** 出す人が攻めるゴールへの線なら、枠の中まで伸ばした道 */
  const shotPath = (i: number, up: boolean): Point[] | null => {
    const { m, to, length } = lines[i];
    const back = alongPath(m.path, Math.max(0, 1 - 4 / length));
    const rest = ((up ? 100 - to.y : to.y) * dims.pitchLengthM) / 100;
    const ahead = ((to.y - back.y) * (up ? 1 : -1) * dims.pitchLengthM) / 100;
    const wide = ((to.x - 50) * dims.pitchWidthM) / 100;
    /** 終わりの向きへ、ゴールの線までまっすぐ伸ばした所 */
    const hit = ahead > 0.2 ? wide + ((((to.x - back.x) * dims.pitchWidthM) / 100) * rest) / ahead : Infinity;
    const gk = up ? oppKeeper : keeper;
    const saved = seen[i].land.get(gk);
    const out = (x: number) => Math.abs(x) - dims.goalWidthM / 2;
    const on =
      (rest <= SHOT_M[0] && out(hit) <= WIDE_M[0]) ||
      (rest <= SHOT_M[1] && out(wide) <= WIDE_M[1]) ||
      (rest <= SHOT_M[2] && out(hit) <= WIDE_M[2] && !!saved && far(saved, to) <= 3) ||
      (moveKind(m) === "shot" && rest <= SHOT_M[3] && out(hit) <= WIDE_M[3]) ||
      (up && far(to, WORD_SHOT) < FEET_M);
    if (!on) return null;
    const goal = goalPoint(50 + ((out(hit) <= WIDE_M[3] ? hit : wide) / dims.pitchWidthM) * 100, up ? 100 : 0, dims);
    return [...(rest < 0.3 ? m.path.slice(0, -1) : m.path), goal];
  };

  let front: Reading[] = [{ i: -1, cost: 0, by: null, who: holder, as: "loose", walk: null, prev: null }];
  lines.forEach(({ m, start, from, to, length }, i) => {
    const best = new Map<Person | null, Reading>();
    const put = (r: Reading) => {
      if (r.cost < (best.get(r.who)?.cost ?? Infinity) - 1e-9) best.set(r.who, r);
    };
    const step = m.step ?? 0;
    const next = lines[i + 1];
    const kind = moveKind(m);
    const sure = m.to === undefined || m.to === "goal" ? undefined : people.find((p) => p === m.to);
    const shots = [false, true].map((up) => shotPath(i, up));
    for (const prev of front) {
      const past = prev.i < 0 ? null : prev;
      /** だれも持っていないボールは、近くの人が蹴る */
      const kickers: [Person | null, number][] = prev.who !== null ? [[prev.who, 0]] : [[null, COST.unknown[i ? 0 : 1]]];
      if (prev.who === null) {
        for (const p of people) {
          const off = far(spot(seen[i].start, start, p, past), from);
          if (off > (i ? FETCH_M : FIRST_M)) continue;
          // 始めの線では、置いてあるボールの所へ、まだ何もしていない人が来る。先に描いた線の終わりがボールのそばなら、その人が蹴る
          const gone = !i && runs.some((q) => q.actor === p && absStart(moves, q) < start - 1e-6);
          kickers.push([p, off * COST.start + (off > BESIDE_M[0] ? (runIn(p, step) ? COST.busy : 0) + (gone ? COST.gone : 0) : 0)]);
        }
      }
      for (const [by, begin] of kickers) {
        const add = (as: Reading["as"], who: Person | null, cost: number, walk: Person | null = null) => put({ i, cost: prev.cost + begin + cost, by, who, as, walk, prev: past });
        /** 出す人と q が敵味方。だれも持っていないボールは、受ける側・ゴールを攻める側の人が蹴る */
        const against = (q: Person) => (by !== null && foes(q, by) ? COST.foe * (prev.who === null ? 2 : 1) : 0);
        if (m.to === "goal") {
          add("shot", null, by !== null && isOppActor(by) === to.y > 50 ? COST.foe * 2 : 0);
          continue;
        }
        if (sure !== undefined) {
          add("pass", sure, by === sure ? 20 : against(sure));
          continue;
        }
        const ups = by === null ? [true, false] : [!isOppActor(by)];
        for (const up of ups) if (shots[+up] && kind !== "dribble") add("shot", null, kind === "shot" ? 0 : COST.shot);
        // 「シュート」「ドリブル」と決めてある線は、ほかの読み方をしにくくする
        const other = kind === "shot" || kind === "dribble" ? 6 : 0;
        if (by !== null && kind !== "shot") {
          const run = runIn(by, step);
          if (run) {
            const fin = run.path[run.path.length - 1];
            const apart = Math.min(far(fin, to), far(carryPos(fin), to));
            if (Math.abs(run.start - m.start) < 0.3 && far(spot(seen[i].start, start, by, past), from) <= BESIDE_M[0] && apart <= BESIDE_M[1]) add("carry", by, kind === "dribble" ? 0 : apart);
          } else if (next || kind === "dribble") {
            const long = COST.dribble[0] + Math.max(0, length - COST.dribble[1]) * COST.dribble[2];
            const later = runs.some((r) => r.actor === by && (r.step ?? 0) > step);
            add("carry", by, (kind === "dribble" ? 0 : long) + (isKeeper(by) ? COST.keeper : 0) + (later ? COST.later : 0), by);
          }
        }
        for (const q of people) {
          if (q === by) continue;
          const [land, then] = [far(spot(seen[i].land, start + m.dur, q, past), to), far(spot(seen[i].next, next?.start ?? end, q, past), to)];
          const d = Math.min(land, then);
          // 相手のボールの着く所まで走る線を描いた人は、奪いに行く。前の場面で、出す人のすぐそばまで奪いに来た人が、そこからまた走り出すのは、奪って運ぶ所
          const dash = runIn(q, step);
          /** 奪いに行く人が走り出す所の、出す人との離れ */
          const gap = dash && by !== null ? far(dash.path[0], spot(seen[i].start, start, by, past)) : 0;
          const came = dash && gap <= STEAL_M && far(dash.path[0], from) <= BESIDE_M[0] && runs.some((r) => r.actor === q && (r.step ?? 0) < step && far(r.path[r.path.length - 1], from) <= BESIDE_M[0]);
          // ただし、球の着く所に、出した人の味方か、そこまで自分で運んできた人がいれば、まだ奪っていない（寄せて、出された球や、運ばれる球を、追って奪う）
          const met = came && by !== null && people.some((p) => (p !== by || (gap > APART_M && !!runIn(p, step))) && p !== q && !foes(p, by) && far(spot(seen[i].land, start + m.dur, p, past), to) <= STEAL_M);
          const steals = dash && (!came || met) && far(dash.path[dash.path.length - 1], to) <= STEAL_M && far(dash.path[0], to) > APART_M;
          const foe = against(q) * (steals ? 0.5 : 1);
          // 次の線が出るときに離れている人より、そこにいる人が受けた
          if (d <= TAKE_M) add("pass", q, other + foe + d + (next ? 0.3 * Math.min(10, then) : 0));
          if (next && d <= FETCH_M && !runIn(q, step)) {
            const later = runs.some((r) => r.actor === q && (r.step ?? 0) > step);
            add("pass", q, other + foe + d + 0.5 + (isKeeper(q) ? COST.keeper : 0) + (later ? COST.later : 0), q);
          }
        }
        add("loose", null, other + COST.loose[next ? 1 : 0]);
      }
    }
    front = [...best.values()];
  });

  const chain: Reading[] = [];
  for (let r: Reading | null = front.reduce((a, b) => (b.cost < a.cost ? b : a)); r; r = r.prev) chain.unshift(r);

  /* 選んだ読み方を、線に書く */
  const added: Move[] = [];
  /** 盤面とちがう所にいる人（始めに蹴りに来た人・描いていないのに走った人）の、いる所と、そこへ来た時刻 */
  const moved = new Map<Person, { at: Point; since: number }>();
  /** その人が、次に走る線（t から） */
  const nextRun = (p: Person, t: number) => runs.filter((q) => q.actor === p && absStart(moves, q) > t - 1e-6).sort((a, b) => absStart(moves, a) - absStart(moves, b))[0];
  /** 盤面とちがう所へ移る。あとで走る線は、そこから走り出す */
  const shift = (p: Person, at: Point, since: number, after: number) => {
    moved.set(p, { at, since });
    const later = nextRun(p, after);
    if (later) read.set(later, { ...later, path: [at, ...later.path.slice(1)] });
  };
  /** t に、ほんとうにいる所（盤面とちがわなければ null） */
  const away = (p: Person, t: number): Point | null => {
    const s = moved.get(p);
    return !s || runs.some((q) => q.actor === p && absStart(moves, q) > s.since - 1e-6 && absStart(moves, q) < t - 1e-6) ? null : s.at;
  };

  /** p から、m を運び始める所（ボールの手前）へ来る道 */
  const wayTo = (p: Point, m: Move): Point[] => {
    const [kx, ky] = [100 / dims.pitchWidthM, 100 / dims.pitchLengthM];
    const next = alongPath(m.path, Math.min(1, BEHIND_M / Math.max(0.1, worldPathLengthM(m.path, dims))));
    const [dx, dy] = [(next.x - m.path[0].x) / kx / BEHIND_M, (next.y - m.path[0].y) / ky / BEHIND_M];
    const at = { x: m.path[0].x - dx * BEHIND_M * kx, y: m.path[0].y - dy * BEHIND_M * ky };
    const [ox, oy] = [(p.x - at.x) / kx, (p.y - at.y) / ky];
    const side = (ox * dy - oy * dx < 0 ? -1 : 1) * ROUND_M * Math.max(0, (ox * dx + oy * dy) / Math.max(0.1, Math.hypot(ox, oy)));
    const by = { x: at.x + dy * side * kx, y: at.y - dx * side * ky };
    return Array.from({ length: 9 }, (_, i) => {
      const [u, v] = [i / 8, 1 - i / 8];
      return { x: v * v * p.x + 2 * u * v * by.x + u * u * at.x, y: v * v * p.y + 2 * u * v * by.y + u * u * at.y };
    });
  };

  const [first] = chain;
  let opener: OpenBoard["opener"];
  if (holder === null && first.by !== null) {
    const { m, start, from } = lines[0];
    const home = seen[0].start.get(first.by)!;
    const apart = far(home, from) > APART_M;
    if (first.as !== "carry") {
      opener = { who: first.by, at: from, since: start, apart };
      if (apart) shift(first.by, from, start, start);
    } else if (apart) {
      const way = wayTo(home, m);
      opener = { who: first.by, at: from, since: start, apart, way };
      shift(first.by, way[8], start, start);
      // その前に時間があれば、その間にボールの所へ行く
      if (start > 0) {
        const step = (m.step ?? 0) - (m.start > 0.1 ? 0 : 1);
        const run = runs.find((q) => q.actor === first.by && (q.step ?? 0) === step && absStart(moves, q) < start - 1e-6);
        if (run) read.set(run, { ...run, path: [...(read.get(run) ?? run).path, ...way.slice(1)] });
        else added.push({ actor: first.by, kind: "run", path: way, start: 0, dur: m.start > 0.1 ? m.start : stepDur(moves, step), step });
      }
    }
  }
  for (const r of chain) {
    const { m, start, from, to, length } = lines[r.i];
    const { step } = m;
    const up = r.by === null ? to.y > 50 : !isOppActor(r.by);
    const got = r.as === "pass" ? r.who : r.walk;
    const off = got === null ? null : away(got, start);
    if (got !== null && !runIn(got, step ?? 0) && (r.walk !== null || (off && far(off, to) > OFF_M))) {
      const at = off ?? seen[r.i].start.get(got)!;
      added.push({ actor: got, kind: r.as === "carry" ? "dribble" : "run", path: r.as === "carry" ? [at, ...m.path.slice(1)] : [at, to], start: m.start, dur: m.dur, step });
      shift(got, to, start, start + 1e-3);
    }
    if (r.as === "carry") {
      const run = r.walk === null ? runIn(r.by!, step ?? 0) : undefined;
      if (run) read.set(run, { ...(read.get(run) ?? run), kind: "dribble" });
      read.set(m, { ...m, kind: "dribble", to: r.by! });
      continue;
    }
    if (r.as === "shot") {
      read.set(m, { ...m, kind: "shot", to: "goal", path: (m.to === undefined && shotPath(r.i, up)) || m.path });
      continue;
    }
    const line: Move = { ...m, to: r.who ?? undefined };
    if (line.trajectory === undefined) {
      const gy = up ? 100 : 0;
      const depth = (p: Point) => (Math.abs(gy - p.y) * dims.pitchLengthM) / 100;
      const cutBack = depth(from) < CUT_BACK_M[0] && depth(to) - depth(from) > CUT_BACK_M[1];
      if (length > LOFT_M || (isCross(from, to, gy, dims) && !cutBack)) line.trajectory = "lofted";
    }
    // 走り込む人へのパスは、走り終わるときに着くように、出すのを待つ（出した人が、すぐ走り出すときは、その走りも同じだけ待つ）
    const run = r.who === null || r.walk !== null ? undefined : runIn(r.who, step ?? 0);
    if (run) {
      // 指でなぞった線どうしは、終わりが数 m ずれる。走る道を少しずつ曲げて、球の着く所で受けるようにする
      const { path } = read.get(run) ?? run;
      const e = path[path.length - 1];
      if (far(e, to) > MEET_M && run.start < m.start + m.dur - 0.06) {
        const all = worldPathLengthM(path, dims) || 1;
        const bent = path.map((p, k) => {
          const w = k === path.length - 1 ? 1 : (worldPathLengthM(path.slice(0, k + 1), dims) / all) ** 2;
          return { x: p.x + (to.x - e.x) * w, y: p.y + (to.y - e.y) * w };
        });
        read.set(run, { ...(read.get(run) ?? run), path: bent });
        shift(r.who!, to, absStart(moves, run) + 1e-3, absStart(moves, run) + 1e-3);
      }
    }
    const landing = m.start + m.dur;
    if (run && run.start < landing - 0.06 && far(run.path[run.path.length - 1], to) < far(run.path[0], to)) {
      const room = (lines[r.i + 1]?.start ?? Infinity) - start - m.dur;
      const wait = Math.max(0, Math.min(run.start + run.dur - landing, room));
      line.start = m.start + wait;
      const own = wait > 0 && r.by !== null ? runIn(r.by, step ?? 0) : undefined;
      if (own && own.start + own.dur > m.start + 0.06) {
        // 場面の長さは、変えない
        const at = own.start + wait;
        read.set(own, { ...(read.get(own) ?? own), start: at, dur: Math.max(0.1, Math.min(own.dur, stepDur(moves, step ?? 0) - at)) });
      }
      // 受けた人が、走り終わる前に次を出すなら、球の着くときまでに走り終わる（3D の秒は、計画がのばす）
      const [lands, ends] = [line.start + m.dur, run.start + run.dur];
      if (chain[r.i + 1]?.by === r.who && ends > Math.max(lands, m.start + lines[r.i + 1].start - start) + 0.01) {
        const dash = read.get(run) ?? run;
        read.set(run, { ...dash, dur: Math.max(0.1, lands - run.start) });
        // ここでも、場面の長さは変えない（1 点だけの線は、だれも動かさない）
        added.push({ actor: r.who!, kind: "run", path: dash.path.slice(-1), start: lands, dur: ends - lands, step });
      }
    }
    read.set(m, line);
  }
  for (const m of added) paces.set(m, 1);
  return {
    ...board,
    paces,
    // 足元のボールを運ぶ人は、始めから持っている
    holder: holder === null && first.as === "carry" && !opener ? first.by : state.holder,
    opener,
    moves: [...written(), ...added],
    drawn: moves.length,
    relays,
  };
}
