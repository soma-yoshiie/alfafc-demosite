/**
 * 練習メニューの図の 1 場面を、3D で動かすための読み取り（specs/board-drill-3d.md §3-2・§4）。
 * 図（DrillDoc）→ コート・置いてある物・線・組（1 つのボールに関わる人たち）→ 組ごとの動きの計画。
 * three にも画面にも依存しない。
 *
 * 図には「だれの線か」「どの順番か」が書かれていない。ここで決めるのは、だれが・どの順に・何をするかまで。
 * 走り方・蹴り方・時間は、セットプレーと同じ道（spFlow → timeline → motionPlan）が決める。
 *
 * 座標は 3 つ：
 *   図   = 左下が原点の m（x は右、y は上）。読み取りは、全部これで行う
 *   場面 = 3D のワールド（x・z。m）
 *   組   = その組の計画の座標。Frame で場面へ移す（置いたゴールへ打つ組は、そのゴールが +z の端になる向き）
 */
import { animTotal, absStart, pathLen } from "./animation";
import { boardToWorld, worldToBoard, type PitchDims } from "./setPiece3d";
import { arc, bendOf, distM, tidyPath, writeFlow, type FlowBase, type FlowRun, type FlowScene, type Who } from "./spFlow";
import { fromScene, toScene, type Frame } from "./sp3d/frame";
import { ballHolder, ballPosition, planMotion, type BallSwap, type MotionPlan, type PlanClip, type Vec2 } from "./sp3d/motionPlan";
import type { OpenScene } from "./sp3d/openCamera";
import { runProfile } from "./sp3d/runs";
import { buildPlanInput } from "./sp3d/setPieceTracks";
import { buildTimeline, flightSeconds } from "./sp3d/timeline";
import type { BoardState, DrillDoc, DrillItem, DrillLineKind, Move, PitchType, Point, Slot } from "./types";

/** 図の上の点（m） */
type Pt = Point;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const last = <T,>(a: readonly T[]): T => a[a.length - 1];
const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a: Pt, b: Pt, u: number): Pt => ({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
const unit = (a: Pt, b: Pt): Pt => {
  const d = dist(a, b) || 1;
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
};
const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y;
/** to からいちばん近い物。limit（m）より遠ければ、無い */
function closest<T>(list: readonly T[], at: (x: T) => Pt, to: Pt, limit: number): T | null {
  let best: T | null = null;
  let bestD = limit;
  for (const x of list) {
    const d = dist(at(x), to);
    if (d <= bestD) [best, bestD] = [x, d];
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* コート                                                               */
/* ------------------------------------------------------------------ */

const HERE: Frame = { yaw: 0, x: 0, z: 0 };
/** 計画の点 → 場面の点（新しい物を返す） */
const onScene = (f: Frame, p: Vec2): Vec2 => toScene(f, p, { x: 0, z: 0 });

export interface Court {
  type: PitchType;
  /** 図の横と縦（m） */
  w: number;
  h: number;
  /** ピッチの線の寸法。線の無いコートでは、使わない */
  dims: PitchDims;
  /** half = 中央線（z = 0）から先は引かない */
  lines: "all" | "half" | "none";
}

const GOAL = { goalWidthM: 5, goalHeightM: 2.15, goalNetDepthM: 1.7 };
/** 図の線と同じ割合の寸法。w = ゴールの線の長さ、h = 図の上の、その直角の長さ、l = ピッチの長さ、r = センターサークルの半径 */
function marks(w: number, h: number, l: number, r: number): PitchDims {
  const [paWidthM, gaWidthM] = [w * 0.52, w * 0.28];
  return {
    ...GOAL,
    pitchWidthM: w,
    pitchLengthM: l,
    paWidthM,
    paDepthM: h * 0.14,
    paFromPostM: (paWidthM - GOAL.goalWidthM) / 2,
    gaWidthM,
    gaDepthM: h * 0.06,
    gaFromPostM: (gaWidthM - GOAL.goalWidthM) / 2,
    pkSpotM: h * 0.095,
    centerCircleRM: r,
    cornerArcRM: 1,
  };
}
const FULL_L = 500 / 7;
const COURTS: Record<PitchType, Omit<Court, "type">> = {
  half: { w: 32, h: 38.4, dims: marks(32, 38.4, 76.8, 5), lines: "half" },
  full: { w: 50, h: FULL_L, dims: marks(50, FULL_L, FULL_L, 6), lines: "all" },
  fullh: { w: FULL_L, h: FULL_L / 1.6, dims: marks(FULL_L / 1.6, FULL_L, FULL_L, FULL_L * 0.09), lines: "all" },
  blank: { w: 32, h: 38.4, dims: marks(32, 38.4, 38.4, 5), lines: "none" },
};

/** 図の点 → 場面。図の上が +z・図の右が -x（盤面と同じ）。横フルは、図の右が +z・図の上が +x */
function courtToScene(c: Court, p: Pt): Vec2 {
  if (c.type === "fullh") return { x: p.y - c.h / 2, z: p.x - c.w / 2 };
  return { x: c.w / 2 - p.x, z: p.y - (c.type === "half" ? 0 : c.h / 2) };
}
/** 図の向き（長さ 1）→ 場面の向き */
const dirToScene = (c: Court, d: Pt): Vec2 => (c.type === "fullh" ? { x: d.y, z: d.x } : { x: -d.x, z: d.y });

/* ------------------------------------------------------------------ */
/* 図に置いてある物                                                     */
/* ------------------------------------------------------------------ */

interface Goal {
  /** ゴールの線の真ん中と、プレーのある側への向き */
  at: Pt;
  face: Pt;
  /** コートの決まった場所 */
  fixed: boolean;
  /** 図に置いてある（決まった場所のゴールは、置いていなくても立つ） */
  drawn: boolean;
}

interface Stroke {
  kind: "run" | "pass" | "dribble";
  path: Pt[];
  /** 描いたままの線（m） */
  raw: Pt[];
  a: Pt;
  b: Pt;
  /** 描いた順 */
  order: number;
  /** もとの線（つないだ線は 2 本以上） */
  parts: readonly number[];
  used: boolean;
}

interface Person {
  item: DrillItem;
  at: Pt;
  opp: boolean;
  label: string;
  keeper: boolean;
  /** 自分の線（ランとドリブル）。つながる順 */
  legs: Stroke[];
  /** 自分が出すパス。after = 何本目の線を動き終えた所から出すか */
  passes: { s: Stroke; after: number }[];
  /** もう動き終えた線の数 */
  done: number;
  /** ほかの人とぶつからないように、遅れて始める分（秒） */
  wait: number;
}

const placeOf = (p: Person): Pt => (p.done ? p.legs[p.done - 1].b : p.at);

/** 線の始まり・終わりと人が「近い」とみなす限り（図の短い方の辺に対する割合） */
const NEAR = 0.16;
/**
 * 近くにだれもいない線とボールは、ここまで（「近い」の何倍か）の人の物とみなす。図の丸とボールは、どの画面でも同じ大きさ（32px と 20px）なので、
 * 小さい画面で描いた図では、丸に触れて置いたボールでも、m では「近い」より離れている
 */
const NEAR_BALL = { line: 0.8, person: 1.7 };
/** ボールのここまで近くで終わるランは、そのボールへ走っていく線（「近い」の何倍か。線は、丸やボールのふちで止めて描くので、小さい画面では離れる） */
const TO_BALL = 0.8;
/** ボールのここまで近くに立っている人は、ボールを持っている（「近い」の何倍か。小さい画面では、丸に触れて置いたボールでも、このくらい離れる） */
const BESIDE_BALL = 0.85;
/** ボールのここまで近くから始まるドリブルは、そのボールから描いた線（「近い」の何倍か。小さい画面では、ボールの丸のふちでも、このくらい離れる） */
const FROM_BALL = 0.5;
/** ボールのここまで近くは、ボールの上とみなす（「近い」の何倍か。小さい画面で描いた縦フルでは、ボールの丸の半径だけで 2.4m ある） */
const ON_BALL = 0.3;
/** 線は、丸のふちから、進む向きへ出る。始まりの後ろにいる人は近く、前にいる人は遠いとみなす（始まりまでの、線に沿った分に掛ける） */
const REACH = { behind: 0.6, ahead: 1.6 };
/** ボールを回していない側の人は、パスを出す人としては、この分だけ遠いとみなす（m） */
const OTHER_SIDE_M = 1;
/** パスの終わりが、立っている相手から（守る人・横取りする人）ここまでなら、その人が受ける（m）。それより遠ければ、空いた所へ出した球 */
const FOE_M = 5.2;
/** これより短い線は、無かったことにする（m） */
const MIN_M = 0.8;
/** これより短くて、受ける人もいないパスは、描きまちがいとみなす（m） */
const STUB_M = 2.5;
/** ゴールの前のここまでに届く線は、シュート（m） */
const SHOT_NEAR_M = 6.5;
/** ゴールの中とみなす奥行き（m） */
const MOUTH_M = 2.2;
/** 口まで届いた線の終わりが、キーパーより、これだけ後ろなら、キーパーへのパスではない（m） */
const PAST_GK_M = 1.5;
/** 持っている人のランを、その場から打つシュートとみなすのは、ゴールからここまで（m）。それより遠ければ、運んでから打つ */
const SHOT_FAR_M = 20;
/** 運んでから打つ所（ゴールの線から。m）と、ゴールの中まで描いたドリブルを打つ所 */
const CARRY_SHOT_M = 9;
const DRIBBLE_SHOT_M = 5;
/** 置いたゴールの前、ここまでで終わっているドリブルは、打って終わる（m）。上げた球・走り込んで受けた球は、ここまで */
const FINISH_M = 18;
const FINISH_NEAR_M = 12;
/** キーパーが、守っているゴールから、これより遠くへ走る線は、打たれたあとに出て行く線（m） */
const LEAVE_M = 9;
/** 運び終わった所に、次の線を持つ人が立っていれば、この手前で離して渡す（m） */
const HAND_M = 2.4;
/** それぞれのボールを運ぶ人どうしが、これより近くを通る時は、よけ合う（m） */
const PART_M = 0.8;
/** 運ぶ速さの目安（m/s） */
const CARRY_MPS = 3.6;
/** コーンの上に描いてある人が、脇に立つ時の、コーンからの間（m） */
const ASIDE_M = 0.7;
/** 人の前の、ここまでのコーンやマーカーは、出る線・来るパスの上にあれば、よけて立つ（m） */
const AHEAD_M = 1.7;

const GK_LABEL = /^(GK|KP|キーパー|ゴールキーパー)\d*$/i;

/** ゴールから見た、点の奥行き（前が +）と、横のずれ */
function relTo(g: Goal, p: Pt): { deep: number; side: number } {
  const [x, y] = [p.x - g.at.x, p.y - g.at.y];
  return { deep: x * g.face.x + y * g.face.y, side: x * -g.face.y + y * g.face.x };
}

const TIDY = { pitchWidthM: 100, pitchLengthM: 100 } as PitchDims;
/** 指でなぞった線を、なめらかにする（1% = 1m の盤とみなして、セットプレーの線と同じ決まりを使う）。蹴る球の線は、まっすぐか、ひと曲がり */
function tidy(path: Pt[], kind: Stroke["kind"]): Pt[] {
  if (kind !== "pass") return tidyPath(path, TIDY);
  const bend = bendOf(path, TIDY);
  return arc(path[0], last(path), Math.abs(bend) < 0.14 ? 0 : clamp(bend, -0.5, 0.5), TIDY);
}

function goalsOf(c: Court, items: DrillItem[], pt: (p: Point) => Pt, middle: Pt): { goals: Goal[]; moved: { from: Pt; by: Pt }[] } {
  const spots: [Pt, Pt][] =
    c.type === "half"
      ? [[{ x: c.w / 2, y: c.h }, { x: 0, y: -1 }]]
      : c.type === "full"
        ? [
            [{ x: c.w / 2, y: c.h }, { x: 0, y: -1 }],
            [{ x: c.w / 2, y: 0 }, { x: 0, y: 1 }],
          ]
        : c.type === "fullh"
          ? [
              [{ x: c.w, y: c.h / 2 }, { x: -1, y: 0 }],
              [{ x: 0, y: c.h / 2 }, { x: 1, y: 0 }],
            ]
          : [];
  const goals: Goal[] = spots.map(([at, face]) => ({ at, face, fixed: true, drawn: false }));
  /** 決まった場所へ寄せた分（前に立つ GK も、同じだけ寄せる） */
  const moved: { from: Pt; by: Pt }[] = [];
  for (const it of items) {
    if (it.kind !== "goal") continue;
    const at = pt(it);
    const near = goals.find((g) => {
      const r = relTo(g, at);
      return g.fixed && Math.abs(r.side) <= (c.type === "fullh" ? c.h : c.w) * 0.12 && r.deep <= (c.type === "fullh" ? c.w : c.h) * 0.14;
    });
    if (near) {
      near.drawn = true;
      moved.push({ from: at, by: { x: near.at.x - at.x, y: near.at.y - at.y } });
      continue;
    }
    // 口の線に直角の 2 つの向きのうち、プレーのある側
    const turn = ((it.rot || 0) * Math.PI) / 180;
    const n = { x: Math.sin(turn), y: Math.cos(turn) };
    const side = dot({ x: middle.x - at.x, y: middle.y - at.y }, n) >= 0 ? 1 : -1;
    goals.push({ at, face: { x: n.x * side, y: n.y * side }, fixed: false, drawn: true });
  }
  return { goals, moved };
}

/* ------------------------------------------------------------------ */
/* だれの線か（§4-1）                                                    */
/* ------------------------------------------------------------------ */

function deal(people: Person[], strokes: Stroke[], near: number, balls: readonly Pt[], goals: readonly Goal[]): void {
  const moves = strokes.filter((s) => s.kind !== "pass");
  /** 線の始まりと、q に立つ人の近さ（m）。near より遠ければ無限 */
  const reach = (q: Pt, s: Stroke): number => {
    const d = dist(q, s.a);
    if (d > near) return Infinity;
    const dir = unit(s.a, along(s.path, Math.min(1, 2.5 / (pathLen(s.path) || 1))));
    const v = { x: s.a.x - q.x, y: s.a.y - q.y };
    const t = dot(v, dir);
    return Math.min(near, Math.hypot(v.x * dir.y - v.y * dir.x, t * (t > 0 ? REACH.behind : REACH.ahead)));
  };
  /** だれからも遠い線は、始まりのそばに置いてあるボールの、いちばん近くにいる人の物（足元のボールから描いた線） */
  const byBall = (s: Stroke, from: readonly Person[]): Person | null => {
    const b = closest(balls, (q) => q, s.a, near * NEAR_BALL.line);
    return b && closest(from, (p) => p.at, b, near * NEAR_BALL.person);
  };
  /**
   * b に置いてあるボールへ離れた所から走っていく線 o と、そこから運ぶ線 s が、同じ人の物か（走って、拾って、運ぶ）。ボールを持って立つ人が
   * いれば、運ぶのはその人で、o は寄せる線
   */
  const fetches = (o: Stroke, b: Pt, s: Stroke): boolean => {
    const runner = closest(people, (p) => p.at, o.a, near);
    /**
     * 走ってきた味方に、足元のボールを渡すだけの人（コーチの前のボール・手渡し）：味方がボールの上まで走る線を先に描いて、そのボールから運んでいる。
     * コーンを回って、いた所の近くへ戻っただけの味方（走りのリレー）には、渡さない
     */
    const gives = (p: Person) =>
      o.order < s.order && p.opp === runner?.opp && pathLen(o.path) < 4 * dist(o.a, o.b) && dist(o.b, b) < Math.min(near * ON_BALL, dist(o.b, p.at)) && dist(s.a, b) < dist(s.a, p.at);
    /** s の始まりの後ろに立つ人。運ぶ線を先に描いてあれば、ボールのそばに立つ人も（ほかに線があれば、s はその人の物ではない） */
    const has = (p: Person) =>
      (reach(p.at, s) < near / 2 && !gives(p)) ||
      (s.order < o.order && dist(p.at, b) < near * BESIDE_BALL && !moves.some((m) => m !== s && m !== o && reach(p.at, m) < near / 2));
    return o.kind === "run" && dist(o.b, b) < near * TO_BALL && dist(o.a, b) > dist(o.b, b) + 1 && !people.some((p) => p !== runner && has(p));
  };
  /** 線の始まりの近くにいる人・そこで終わる線 */
  const pairs: { s: Stroke; p?: Person; o?: Stroke; d: number }[] = [];
  /** そこに立っている人の物とみた線の、ほかの行き先（その人が、もう別の線で動き出しているときに使う） */
  const spare: typeof pairs = [];
  for (const s of moves) {
    let all: typeof pairs = [...people.map((p) => ({ s, p, d: reach(p.at, s) })), ...moves.filter((o) => o !== s).map((o) => ({ s, o, d: dist(o.b, s.a) + 0.6 }))].filter((c) => c.d <= near);
    if (s.kind === "dribble") {
      // 置いてあるボールから出るドリブルは、そこに立っている人の物（始まりのそばにいなければ、ボールのそばの、ほかに線の無い人）。向かいから来て、そこで終わる線の続きではない
      // 先に描いた線が、ボールより近くで終わっていれば、その続き（持ち出して、向きを変えて運ぶ 2 本目・短いパスを受けて運ぶ線。ランは、寄せる線のこともあるので、1m 遠いとみなす）
      const own = balls.some((b) => dist(b, s.a) < near * FROM_BALL && !strokes.some((m) => m.order < s.order && dist(m.b, s.a) + (m.kind === "run" ? 1 : 0) < dist(b, s.a)));
      const beside = own && !all.some((c) => c.p) ? byBall(s, people) : null;
      // 立っている人がいなければ、そのボールへ走ってきた線の続き（走って、拾って、運ぶ）
      const free = closest(balls, (b) => b, s.a, near * TO_BALL);
      const comes = free ? moves.filter((o) => o !== s && fetches(o, free, s)).map((o) => ({ s, o, d: dist(o.b, free) })) : [];
      // 運んできた線の終わりに、ほかに線の無い人が立っていれば、渡して、その人が運ぶ
      const next = all.some((c) => c.o?.kind === "dribble") && all.some(({ p }) => p && !moves.some((m) => m !== s && dist(m.a, p.at) <= near));
      if (comes.length) all = comes;
      else if ((own || next) && all.some((c) => c.p)) {
        spare.push(...all.filter((c) => c.o));
        all = all.filter((c) => c.p);
      }
      else if (beside && !moves.some((m) => m !== s && reach(beside.at, m) < near)) all = [{ s, p: beside, d: near }];
    } else if (all.some((c) => c.o?.kind === "run")) {
      // 走ってきた線の終わりに、ほかに線の無い人が立っていれば、続きではなく、その人の線（場所の入れ替わり）
      const alone = all.filter(({ p }) => p && !moves.some((m) => m !== s && dist(m.a, p.at) <= near));
      if (alone.length) all = alone;
    }
    const min = Math.min(...all.map((c) => c.d));
    // いちばん近い人がほかの線を先に取っていても、ずっと遠い人には回さない
    pairs.push(...all.filter((c) => c.d <= min + 1.2));
  }
  const step = (d: number) => Math.floor(d / 0.5);
  pairs.sort((a, b) => step(a.d) - step(b.d) || a.s.order - b.s.order || a.d - b.d);
  for (const s of moves) {
    const p = pairs.some((c) => c.s === s) ? null : byBall(s, people);
    if (p) pairs.push({ s, p, d: near });
  }
  const first = new Map<Person, Stroke>();
  const then = new Map<Stroke, Stroke>();
  const taken = new Set<Stroke>();
  const leads = (from: Stroke, to: Stroke): boolean => {
    for (let s: Stroke | undefined = from; s; s = then.get(s)) if (s === to) return true;
    return false;
  };
  for (const { s, p, o } of [...pairs, ...spare.sort((a, b) => a.d - b.d)]) {
    if (taken.has(s)) continue;
    if (p) {
      if (first.has(p)) continue;
      first.set(p, s);
    } else if (o) {
      if (then.has(o) || leads(s, o)) continue;
      then.set(o, s);
    }
    taken.add(s);
  }
  for (const p of people) for (let s = first.get(p); s; s = then.get(s)) p.legs.push(s);

  /* パスを出す人：始まりに、最初からいる人か、動き終わってそこにいる人（何本も走ったあとの人より、始めからそこに立つ人） */
  const passes = strokes.filter((s) => s.kind === "pass");
  const deals = passes.map((s) => {
    /** この線が向かうゴールの前に、GK として立っている */
    const guards = (p: Person, q: Pt): boolean =>
      GK_LABEL.test(p.label) &&
      goals.some((g) => {
        const [a, b, k] = [relTo(g, s.a), relTo(g, s.b), relTo(g, q)];
        return b.deep < SHOT_NEAR_M && Math.abs(b.side) < 5 && k.deep < a.deep && k.deep < 6 && Math.abs(k.side) < 4;
      });
    const list = people.flatMap((p) => [p.at, ...p.legs.map((l) => l.b)].map((q, after) => ({ p, after, d: guards(p, q) ? Infinity : reach(q, s) + (after > 1 ? 1.5 : after ? 0.3 : 0) }))).filter((c) => c.d <= near + 0.3);
    return { s, list, spare: list.length ? null : byBall(s, people.filter((p) => !guards(p, p.at))) };
  });
  /** other = ボールを回していない側（相手なら true）。まだ分からなければ null */
  const passer = ({ list, spare }: (typeof deals)[number], other: boolean | null): { p: Person; after: number } | null => {
    const far = (c: { p: Person; d: number }) => c.d + (c.p.opp === other ? OTHER_SIDE_M : 0);
    return list.length ? list.reduce((a, b) => (far(b) < far(a) - 1e-6 ? b : a)) : spare && { p: spare, after: 0 };
  };
  const plays = [...deals.map((d) => passer(d, null)?.p), ...people.flatMap((p) => p.legs.filter((l) => l.kind === "dribble").map(() => p))].filter((p) => p !== undefined);
  const foes = plays.filter((p) => p.opp).length;
  const other = foes * 2 === plays.length ? null : foes * 2 < plays.length;
  for (const d of deals) {
    const got = passer(d, other);
    got?.p.passes.push({ s: d.s, after: got.after });
  }

  /* 同じ種類の線が続いていて、つなぎ目でパスが出も届きもしなければ、1 本の線にする（角で止まらない） */
  for (const p of people) {
    for (let i = 0; i + 1 < p.legs.length; ) {
      const [a, b] = [p.legs[i], p.legs[i + 1]];
      if (a.kind !== b.kind || p.passes.some((q) => q.after === i + 1) || passes.some((q) => dist(q.b, a.b) < near / 2)) {
        i++;
        continue;
      }
      const joint = lerp(a.b, b.a, 0.5);
      const join = (p: Pt[], q: Pt[]) => [...p.slice(0, -1), joint, ...q.slice(1)];
      p.legs.splice(i, 2, { ...a, path: join(a.path, b.path), raw: join(a.raw, b.raw), b: b.b, parts: [...a.parts, ...b.parts] });
      for (const q of p.passes) if (q.after > i) q.after--;
    }
    p.passes.sort((q, r) => q.after - r.after || q.s.order - r.s.order);
  }
}

/* ------------------------------------------------------------------ */
/* ボールの順番（§4-2・§4-3）                                            */
/* ------------------------------------------------------------------ */

interface Act {
  kind: "dribble" | "pass" | "shot";
  by: Person;
  to: Person | null;
  path: Pt[];
  goal: Goal | null;
  high: boolean;
  /** 図には描いていない（奪われる所）。芝の上の線を引かない */
  unseen?: boolean;
}

interface Run {
  who: Person;
  path: Pt[];
  /** go = 場面の始まり、meet = ボールが着くとき、with = 蹴る（運ぶ）人が、置いてあるボールへ走り出すとき */
  when: "go" | "meet" | "with";
}

/** 1 つのボールの、始めから終わりまで */
interface Chain {
  starter: Person;
  /** ボールの置いてある所。図にボールが無ければ null（その人の足元にある） */
  ball: Pt | null;
  /** 離れた所に置いてあるボールまで走る線（描いてあるとき） */
  pre: Run | null;
  acts: Act[];
  runs: Run[][];
  people: Set<Person>;
}

/** 線の途中、終わりから back（m）手前で切る */
function cutBack(path: Pt[], keep: (p: Pt) => boolean): Pt[] {
  const total = pathLen(path);
  const n = Math.max(2, Math.ceil(total / 0.4));
  const out: Pt[] = [path[0]];
  for (let i = 1; i <= n; i++) {
    const p = along(path, i / n);
    if (!keep(p)) break;
    out.push(p);
  }
  return out;
}
function along(path: Pt[], u: number): Pt {
  let left = pathLen(path) * u;
  for (let i = 1; i < path.length; i++) {
    const d = dist(path[i - 1], path[i]);
    if (left <= d || i === path.length - 1) return lerp(path[i - 1], path[i], d ? clamp(left / d, 0, 1) : 0);
    left -= d;
  }
  return last(path);
}

/** 線が、始まりから reach（m）までの間に、p のどれだけ近くを通るか（m） */
function passesBy(path: Pt[], p: Pt, reach: number): number {
  const total = pathLen(path) || 1;
  let least = Infinity;
  for (let m = 0; m <= Math.min(total, reach); m += 0.4) least = Math.min(least, dist(along(path, m / total), p));
  return least;
}

/** それぞれのボールを同時に運ぶ人どうしが、同じころに同じ所を通るなら、その所を、みんな右に見て回る（向かい合っていても、真ん中で何人も交わっていても、離れてすれちがう） */
function partWays(solo: readonly Person[]): void {
  const drawn = solo.map((p) => p.legs[0].path);
  const hubs: { p: Pt; who: Set<number> }[] = [];
  let now = drawn;
  // よけた先で、ほかの人と近くなることがあるので、くり返す
  for (let round = 0; round < 3; round++) {
    const before = hubs.reduce((n, h) => n + h.who.size, 0);
    now.forEach((a, i) => {
      for (let k = i + 1; k < now.length; k++) {
        const at = meetOf(a, now[k]);
        if (!at) continue;
        let hub = hubs.find((h) => dist(h.p, at) < PART_M * 2);
        if (!hub) hubs.push((hub = { p: at, who: new Set() }));
        hub.who.add(i).add(k);
      }
    });
    if (hubs.reduce((n, h) => n + h.who.size, 0) === before) break;
    // 人が多いほど、大きく回る
    now = drawn.map((path, i) => goRound(path, hubs.filter((h) => h.who.has(i)).map((h) => ({ p: h.p, gap: Math.min(2, 0.75 / Math.sin(Math.PI / h.who.size)), from: 3.5, right: true }))));
  }
  now.forEach((path, i) => (solo[i].legs[0].path = path));
  // 同じ側から同じ所へ来る人は、回っても近い。あとの人が、少し遅れて出る
  now.forEach((path, i) => {
    const gapOf = (wait: number) => Math.min(...now.slice(0, i).map((o, k) => closestOf(o, path, (wait - solo[k].wait) * CARRY_MPS).gap));
    const waits = [0, 0.5, 1].map((wait) => ({ wait, gap: gapOf(wait) }));
    solo[i].wait = (waits.find((w) => w.gap >= PART_M * 1.5) ?? waits.reduce((x, y) => (y.gap > x.gap + 0.1 ? y : x))).wait;
  });
}

/** 同じ速さで進む 2 人が、いちばん近づく所と、その間（m）。late = b が遅れて出る分（m）。abreast = そのとき同じ方へ進んでいる */
function closestOf(a: Pt[], b: Pt[], late: number): { gap: number; at: Pt; abreast: boolean } {
  const [la, lb] = [pathLen(a) || 1, pathLen(b) || 1];
  const on = (path: Pt[], length: number, m: number) => along(path, clamp(m / length, 0, 1));
  let best = { gap: Infinity, at: a[0], abreast: false };
  for (let m = Math.min(0, late); m <= Math.max(la, lb + late); m += 0.2) {
    const [u, v] = [on(a, la, m), on(b, lb, m - late)];
    const gap = dist(u, v);
    if (gap < best.gap) best = { gap, at: lerp(u, v, 0.5), abreast: dot(unit(u, on(a, la, m + 0.6)), unit(v, on(b, lb, m - late + 0.6))) > 0.8 };
  }
  return best;
}

/** 2 人が PART_M より近づく所（無ければ null）。少し早い・少し遅い、の分も見る。同じ方へ並んで進む人どうしは、近くてもよける物が無い */
function meetOf(a: Pt[], b: Pt[]): Pt | null {
  const best = [-0.8, 0, 0.8].map((late) => closestOf(a, b, late)).reduce((x, y) => (y.gap < x.gap ? y : x));
  return best.gap < PART_M && !best.abreast ? best.at : null;
}

/**
 * コーンやマーカーの真上に描いてある人は、その脇に立たせる。すぐ後ろに描いてあって、出る線・来るパスがそのコーンの上を通る人は、横へずらす。
 * 自分が動く道・出すパス・来るパスが、コーンの上を通らない側で、描いた所に近い方
 */
function standAside(people: readonly Person[], stands: readonly Post[], strokes: readonly Stroke[], balls: readonly Pt[]): void {
  const ring = (o: Pt, r: number) => Array.from({ length: 16 }, (_, i) => ({ x: o.x + Math.cos((i * Math.PI) / 8) * r, y: o.y + Math.sin((i * Math.PI) / 8) * r }));
  for (const p of people) {
    /** 線の、この人のそばの 3m。[この人から出る所, その先] */
    const ways = [
      ...[...p.legs.slice(0, 1), ...p.passes.filter((q) => q.after === 0).map((q) => q.s)].map((l) => along(l.path, Math.min(1, 3 / (pathLen(l.path) || 1)))),
      ...strokes.filter((l) => l.kind === "pass" && dist(l.b, p.at) < 2).map((l) => along(l.path, Math.max(0, 1 - 3 / (pathLen(l.path) || 1)))),
    ];
    /** 真上に立っているか */
    const on = (c: Pt) => dist(c, p.at) < ASIDE_M * 0.7;
    const under = closest(stands.filter((c) => on(c.p) || (dist(c.p, p.at) < AHEAD_M && ways.some((far) => fromLine(c.p, p.at, far) < 0.35))), (c) => c.p, p.at, Infinity);
    if (!under) continue;
    const c = under.p;
    const cost = (q: Pt): number => {
      // 止める時・蹴る時は、線の後ろへ 1 歩さがる
      const crossed = ways.reduce((sum, far) => sum + Math.max(0, 0.45 - fromLine(c, lerp(q, far, -1 / (dist(q, far) || 1)), far)) * 10, 0);
      const packed = [...people.filter((o) => o !== p).map((o) => o.at), ...stands.map((o) => o.p), ...balls].reduce((sum, o) => sum + Math.max(0, 0.6 - dist(o, q)) * 4, 0);
      return crossed + packed + dist(q, p.at);
    };
    const spots = on(c) ? ring(c, ASIDE_M) : [0.4, 0.6, 0.8, 1].flatMap((r) => ring(p.at, r));
    p.at = spots.reduce((a, b) => (cost(b) < cost(a) - 1e-6 ? b : a));
    // 動く線は、コーンから離れた所から始める（立っている所からは、まっすぐつなぐ）
    const leg = p.legs[0];
    const out = leg ? leg.path.findIndex((q) => dist(q, c) > ASIDE_M * 2) : -1;
    if (out > 0) leg.path = leg.path.slice(out);
  }
}

/** p から、a–b の間の線までの近さ（m） */
function fromLine(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}

class Reader {
  readonly chains: Chain[] = [];
  /** 自分のボールが、足元に置いてある人 */
  readonly owners = new Set<Person>();
  constructor(
    readonly people: Person[],
    readonly goals: Goal[],
    readonly near: number,
    /** ピッチの全部（両方のゴール）が描いてあるコート */
    readonly whole: boolean
  ) {}

  /** その点へ向かう線が狙っているゴール */
  aimed(path: Pt[]): Goal | null {
    const [a, e] = [path[0], last(path)];
    const dir = unit(a, e);
    let best: Goal | null = null;
    let bestD = Infinity;
    for (const g of this.goals) {
      const { deep, side } = relTo(g, e);
      if (deep < -4 || deep > SHOT_NEAR_M || Math.abs(side) > GOAL.goalWidthM / 2 + (deep <= MOUTH_M ? 1.2 : 2.5)) continue;
      if (dot(dir, g.face) > -0.25) continue;
      if (deep > MOUTH_M) {
        // 口まで届いていない線は、まっすぐ先へのばした所が、口から大きく外れていれば、ゴールの前の人へ上げた球
        const from = relTo(g, a);
        const hit = side + ((side - from.side) * deep) / Math.max(0.01, from.deep - deep);
        if (Math.abs(hit) > GOAL.goalWidthM / 2 + 2.5) continue;
      }
      const d = dist(g.at, e) + (g.drawn ? 0 : 2);
      if (d < bestD) [best, bestD] = [g, d];
    }
    return best;
  }

  /** そのゴールの前に立つキーパー */
  guard(g: Goal): Person | undefined {
    return this.people.find((p) => p.keeper && relTo(g, p.at).deep < 8 && Math.abs(relTo(g, p.at).side) < 6);
  }

  /** もうボールに関わった人（打たれたゴールの前に立つキーパーも） */
  joined(p: Person): boolean {
    return this.chains.some((c) => c.people.has(p) || c.acts.some((a) => a.goal && this.guard(a.goal) === p));
  }

  /** p のそばで受けられる人（立っている人・走り込む人）。キーパーは数えない */
  private anyoneAt(p: Pt, by: Person, limit: number): boolean {
    return this.people.some((o) => o !== by && !o.keeper && (dist(placeOf(o), p) < limit || o.legs.slice(o.done).some((l) => l.kind === "run" && dist(l.b, p) < limit)));
  }

  /** 次に、その場から運ぶか、出す線があるか */
  private plays(p: Person, after: number): boolean {
    return p.legs[after]?.kind === "dribble" || p.passes.some((q) => !q.s.used && q.after === after);
  }

  /** ボールを受けて続ける、味方のキーパーか */
  private builds(o: Person, by: Person): boolean {
    return o.keeper && o !== by && o.opp === by.opp && this.plays(o, o.done);
  }

  /**
   * ゴールへ向かう線が、キーパーへの球なら、そのキーパー。味方のキーパーへ戻すパス（そのゴールへ向かう線が図に 1 本だけか、キーパーの
   * 出す線の方が多いとき。同じ数なら、フルのコートでは戻すパス、ハーフと無地では、打つたびにキーパーが配る練習）と、キーパーが捕って、
   * 蹴った人へ返す練習（蹴った人は、返った球を使わない）。キーパーの後ろの、ゴールの口まで届く線は、シュート
   */
  private home(by: Person, goal: Goal, s: Stroke): Person | null {
    const n = this.people.flatMap((q) => q.passes).filter((q) => this.aimed(q.s.path) === goal).length;
    const end = relTo(goal, s.b).deep;
    const past = (o: Person) => end < MOUTH_M && relTo(goal, placeOf(o)).deep - end > PAST_GK_M;
    const ends = !by.legs[by.done] && by.passes.every((q) => q.s.used || q.s === s);
    const back = (o: Person) => (ends && o.keeper && o !== by ? o.passes.find((q) => !q.s.used && q.after === o.done && this.receiver(o, q.s.b)?.who === by) : undefined);
    const to = closest(this.people.filter((o) => (back(o) || (this.builds(o, by) && (n === 1 || o.passes.length + Number(this.whole) > n))) && !past(o)), placeOf, s.b, this.near);
    // 何人にも返すキーパーは、いま蹴った人へ先に返す
    const reply = to && back(to);
    if (reply) to.passes.sort((a, b) => Number(b === reply) - Number(a === reply));
    return to;
  }

  /** パスを受ける人。leg = 走り込む線の番号（立っているなら -1） */
  private receiver(by: Person, e: Pt): { who: Person; leg: number } | null {
    let best: { who: Person; leg: number } | null = null;
    let bestCost = Infinity;
    for (const o of this.people) {
      if (o === by) continue;
      let d = dist(placeOf(o), e);
      let leg = -1;
      // 線の終わりに立っていた人が、もう走っていったあとなら、そのすぐ後ろの、列の次の人
      const gone = o.done ? null : closest(this.people.filter((q) => q !== o && q.done > 0 && q.opp === o.opp), (q) => q.at, e, this.near);
      if (gone) d = Math.min(d, Math.max(dist(gone.at, e), dist(gone.at, o.at)));
      for (let j = o.done; j < o.legs.length && o.legs[j].kind === "run"; j++) {
        const q = dist(o.legs[j].b, e);
        if (q < d - 0.5) [d, leg] = [q, j];
      }
      if (d > Math.min(this.near, o.keeper && !this.builds(o, by) ? 3 : o.opp !== by.opp ? FOE_M : Infinity)) continue;
      // すぐ隣の人へは、出せない
      if (dist(leg < 0 ? placeOf(o) : o.legs[leg].b, placeOf(by)) < 1.2) continue;
      const at = leg < 0 ? o.done : leg + 1;
      const goesOn = o.legs[at]?.kind === "dribble" || o.passes.some((q) => !q.s.used && q.after >= at);
      // 相手は、遠いとみなす。次に使う線を持つ相手（はね返す人・奪う人・捕って配るキーパー）は、描いたとおりの近さ
      const cost = d + (o.opp !== by.opp ? (goesOn ? 0 : 3) : goesOn ? -1.2 : 0);
      if (cost < bestCost) [best, bestCost] = [{ who: o, leg }, cost];
    }
    return best;
  }

  /** 1 人が、ボールで何かすることがあるか */
  private busy(p: Person): boolean {
    return p.passes.some((q) => !q.s.used) || p.legs.slice(p.done).some((l) => l.kind === "dribble") || (p.legs[p.done] !== undefined && this.aimed(p.legs[p.done].path) !== null);
  }

  /** 出した人に、その場から出る次のランがあれば、出してすぐ走る。受けた人がこの場へ返すなら、待って受ける（列の次の人が後ろにいれば、その人にまかせて走る） */
  private follow(chain: Chain, by: Person, to: Person | null): void {
    const next = by.legs[by.done] as Stroke | undefined;
    if (next?.kind !== "run" || by.passes.some((q) => !q.s.used && q.after === by.done)) return;
    const here = placeOf(by);
    const back = to?.passes.find((q) => !q.s.used && q.after === to.done)?.s.b;
    const queue = this.people.some((o) => o !== by && o !== to && !o.keeper && o.opp === by.opp && dist(placeOf(o), here) < this.near);
    if (back && !queue && dist(back, here) < this.near && dist(back, here) < dist(back, next.b)) return;
    last(chain.runs).push({ who: by, path: this.take(by, by.done + 1), when: "go" });
  }

  /** 立っている所か、次の線の始まりのうち、e に近い方 */
  private ready(p: Person, e: Pt): Pt {
    const a = p.legs[p.done]?.a ?? p.passes.find((q) => !q.s.used && q.after === p.done)?.s.a;
    return a && dist(a, e) < dist(placeOf(p), e) ? a : placeOf(p);
  }

  /** ボールの足りない練習：出したあとも、まだその場に次のパスがあって、受ける人がそれを使う（打つ・運ぶ・つなぐ）なら、次のボールを出す（サーバー・打たれたあとに配るキーパー） */
  again(p: Person): boolean {
    const pass = p.passes.find((q) => !q.s.used && q.after === p.done);
    const to = pass && this.receiver(p, pass.s.b);
    return !!to && (to.who.opp === p.opp || p.keeper) && this.busy(to.who) && this.play(p, null, null);
  }

  /** まだ、その場から出る線（パスか、次の動き）が残っているか */
  private goesOn(p: Person): boolean {
    return p.legs[p.done] !== undefined || p.passes.some((q) => !q.s.used && q.after === p.done);
  }

  /** p が、前 deep（m）までにあるゴール。いちばん近い物 */
  private before(p: Pt, deep: number, drawn = false): Goal | null {
    const list = this.goals.filter((g) => {
      const r = relTo(g, p);
      return (g.drawn || !drawn) && r.deep > 0 && r.deep < deep && Math.abs(r.side) < r.deep + 4;
    });
    return list.sort((a, b) => dist(a.at, p) - dist(b.at, p))[0] ?? null;
  }

  private shot(chain: Chain, by: Person, goal: Goal, from: Pt, toward: Pt): void {
    chain.acts.push({ kind: "shot", by, to: null, path: [from, toward], goal, high: false });
    chain.runs.push([]);
  }

  /**
   * from に立っていた人のランが、離れて置いてあるボールの上を通って、その先まで続くときは、ボールまで走って、そこから運ぶ。
   * ボールは、置いた所から動かさない（足元へ寄せるのは、すぐ横に置いてあるボールだけ）
   */
  private pickUp(chain: Chain, ball: Pt, from: Pt): void {
    const [act] = chain.acts;
    const beside = dist(from, ball) <= this.near && dist(act.path[0], ball) <= this.near * BESIDE_BALL;
    if (act.kind !== "dribble" || beside) return;
    const pts = Array.from({ length: 61 }, (_, i) => along(act.path, i / 60));
    const over = closest(pts, (q) => q, ball, Math.max(1.5, this.near * ON_BALL));
    const i = over ? pts.indexOf(over) : 0;
    if (i < 1 || i > 59) return;
    chain.pre = { who: chain.starter, path: [...pts.slice(0, i), ball], when: "go" };
    act.path = [ball, ...pts.slice(i + 1)];
  }

  /** ボールを持った人から始めて、続くだけ読む */
  play(starter: Person, ball: Pt | null, pre: Pt[] | null): boolean {
    if (!this.busy(starter)) return false;
    const chain: Chain = { starter, ball, pre: pre && { who: starter, path: pre, when: "go" }, acts: [], runs: [], people: new Set([starter]) };
    const from = placeOf(starter);
    const runs = (starter.legs[starter.done] as Stroke | undefined)?.kind === "run";
    let h: Person | null = starter;
    while (h && chain.acts.length < 40) {
      const by: Person = h;
      const here = placeOf(by);
      const open = by.passes.filter((q) => !q.s.used && (q.after === by.done || (q.after < by.done && dist(q.s.a, here) < this.near / 2)));
      const pass = open.find((q) => q.after === by.done) ?? open[0];
      const leg = by.legs[by.done] as Stroke | undefined;
      if (pass) {
        const s = pass.s;
        const goal = this.aimed(s.path);
        const e = s.b;
        const home = goal && this.home(by, goal, s);
        if (goal && !home && !this.anyoneAt(e, by, relTo(goal, e).deep <= MOUTH_M ? 1.5 : 2.5)) {
          s.used = true;
          this.shot(chain, by, goal, here, e);
          break;
        }
        const to = home ? { who: home, leg: -1 } : this.receiver(by, e);
        if (!to && pathLen(s.path) < STUB_M) {
          by.passes.splice(by.passes.indexOf(pass), 1);
          continue;
        }
        s.used = true;
        // サイドからの球は上げる。受けた人が、次へつなぐ（打たない）なら、足元へ
        const on = to?.who.passes.find((q) => !q.s.used && q.after === (to.leg < 0 ? to.who.done : to.leg + 1));
        const spot = to ? (to.leg < 0 ? placeOf(to.who) : to.who.legs[to.leg].b) : e;
        const high = dist(here, spot) > 24 || (this.cross(here, spot) && !(on && !this.aimed(on.s.path)));
        chain.acts.push({ kind: "pass", by, to: to?.who ?? null, path: s.path, goal: null, high });
        chain.runs.push([]);
        h = to?.who ?? null;
        if (!to) {
          this.follow(chain, by, null);
          break;
        }
        chain.people.add(to.who);
        const act = last(chain.acts);
        if (to.leg >= 0) last(chain.runs).push({ who: to.who, path: this.take(to.who, to.leg + 1), when: "meet" });
        this.follow(chain, by, to.who);
        // ゴールの前で、上げた球に合わせる・走り込んで受ける線で終わっていれば、打って終わる。走り込みは、置いたゴールか GK の立つゴールだけ
        const ran = chain.runs.some((list) => list.some((r) => r.who === to.who));
        const front = act.high || ran ? this.before(e, FINISH_NEAR_M, !act.high && !this.people.some((q) => q.keeper)) : null;
        if (front && !to.who.keeper && !this.goesOn(to.who)) {
          this.shot(chain, to.who, front, placeOf(to.who), front.at);
          break;
        }
        continue;
      }
      if (!leg) {
        const foe = ball && this.steal(chain, by, here);
        if (!foe) break;
        h = foe;
        continue;
      }
      leg.used = true;
      by.done++;
      const goal = this.aimed(leg.path);
      const e = leg.b;
      if (leg.kind === "run" && goal && !this.anyoneAt(e, by, 2.5) && !this.starts(e, by)) {
        if (relTo(goal, leg.a).deep <= SHOT_FAR_M) {
          this.shot(chain, by, goal, here, e);
          break;
        }
        const path = cutBack(leg.path, (p) => relTo(goal, p).deep > CARRY_SHOT_M);
        chain.acts.push({ kind: "dribble", by, to: null, path, goal: null, high: false });
        chain.runs.push([]);
        this.shot(chain, by, goal, last(path), e);
        break;
      }
      const into = this.goals.find((g) => {
        const r = relTo(g, e);
        return r.deep > -4 && r.deep < MOUTH_M && Math.abs(r.side) < GOAL.goalWidthM / 2 + 1.2;
      });
      const path = into ? cutBack(leg.path, (p) => relTo(into, p).deep > DRIBBLE_SHOT_M) : leg.path;
      chain.acts.push({ kind: "dribble", by, to: null, path, goal: null, high: false });
      chain.runs.push([]);
      if (into) {
        this.shot(chain, by, into, last(path), e);
        break;
      }
      /* 運び終わった所に、次にボールを使う味方がいれば、渡す。守る人・走るだけの人・自分のボールを持つ人には、渡さない */
      const mates = this.people.filter((o) => o !== by && !o.keeper && o.opp === by.opp && !this.owners.has(o));
      const joins = leg.kind === "dribble" ? this.crosses(by, mates, e) : null;
      if (joins) last(chain.runs).push({ who: joins, path: this.take(joins, joins.done + 1), when: "meet" });
      else if (this.goesOn(by)) continue;
      const mate = joins ?? closest(mates.filter((o) => this.goesOn(o) && this.busy(o)), (o) => this.ready(o, e), e, this.near);
      if (mate) {
        const at = placeOf(mate);
        const way = last(chain.acts);
        const cut = way.path.slice();
        while (cut.length > 2 && dist(last(cut), at) < HAND_M) cut.pop();
        way.path = cut;
        chain.acts.push({ kind: "pass", by, to: mate, path: [last(cut), at], goal: null, high: false });
        chain.runs.push([]);
        chain.people.add(mate);
        h = mate;
        continue;
      }
      const foe = ball && this.steal(chain, by, e);
      if (foe) {
        h = foe;
        continue;
      }
      // 置いたゴールの前まで運んで終わる線は、打って終わる
      const front = this.before(e, FINISH_M, true);
      if (front && leg.kind === "dribble") this.shot(chain, by, front, e, front.at);
      break;
    }
    for (const a of chain.acts) for (const p of [a.by, a.to]) if (p) chain.people.add(p);
    if (!chain.acts.length) return false;
    if (ball && !pre && runs) this.pickUp(chain, ball, from);
    this.chains.push(chain);
    return true;
  }

  /**
   * ボールの終わり e で、奪って続ける人：そこから（か、そこへ走ってきて）運ぶか出す線を持つ、まだ関わっていない相手の人。その人へ
   * 渡して、同じボールで続ける。図にボールが描いてあるときだけ（描いていなければ、その人の足元に、置き忘れたボールがある）
   */
  private steal(chain: Chain, by: Person, e: Pt): Person | null {
    const comes = (o: Person) => !this.plays(o, 0) && o.legs[0]?.kind === "run" && this.plays(o, 1);
    const out = (o: Person) => o.opp === by.opp || o.keeper || o.done > 0 || this.owners.has(o) || chain.people.has(o) || this.chains.some((c) => c.people.has(o));
    const foe = closest(this.people.filter((o) => !out(o) && (this.plays(o, 0) || comes(o))), (o) => (comes(o) ? o.legs[0].b : o.at), e, this.near);
    // まだ何も起きていないボールは、奪いに来るのではなく、走ってきて拾う
    if (!foe || (comes(foe) && !chain.runs.length)) return null;
    if (comes(foe)) last(chain.runs).push({ who: foe, path: this.take(foe, 1), when: "meet" });
    chain.acts.push({ kind: "pass", by, to: foe, path: [e, placeOf(foe)], goal: null, high: false, unseen: true });
    chain.runs.push([]);
    chain.people.add(foe);
    return foe;
  }

  /** すれちがいの受け渡し：運び終わる所へ、ボールなしで走ってきて、そこから運ぶ（出す）人。運んだ人が、まだ運ぶか出すなら、いない */
  private crosses(by: Person, mates: Person[], e: Pt): Person | null {
    if (by.legs[by.done]?.kind === "dribble" || by.passes.some((q) => !q.s.used && q.after === by.done)) return null;
    const next = (o: Person) => o.legs[o.done + 1]?.kind === "dribble" || o.passes.some((q) => !q.s.used && q.after === o.done + 1);
    return mates.find((o) => o.legs[o.done]?.kind === "run" && dist(o.legs[o.done].b, e) < this.near * 0.75 && next(o)) ?? null;
  }

  /** 線の続きを、まとめて 1 本の道にする（upto = 何本目まで） */
  take(p: Person, upto: number): Pt[] {
    const legs = p.legs.slice(p.done, upto);
    for (const l of legs) l.used = true;
    p.done = upto;
    return legs.flatMap((l, i) => (i ? l.path.slice(1) : l.path));
  }

  /** e から、ほかのボールの線が続いているか */
  private starts(e: Pt, by: Person): boolean {
    return by.passes.some((q) => !q.s.used && q.after === by.done) || this.people.some((o) => o !== by && o.passes.some((q) => !q.s.used && dist(q.s.a, e) < 2.5));
  }

  /** サイドから、ゴールの前へ上げる球か */
  private cross(a: Pt, b: Pt): boolean {
    return (
      dist(a, b) > 9 &&
      this.goals.some((g) => {
        const [p, q] = [relTo(g, a), relTo(g, b)];
        return Math.abs(p.side) > 8 && p.deep < 18 && q.deep < 9 && q.deep > 0 && Math.abs(q.side) < 6;
      })
    );
  }

  /** ボールに関わらない走り・関わったあとの走りを、場面に入れる。残りは、ボールの無い走り */
  rest(): Person[] {
    const free: Person[] = [];
    for (const p of this.people) {
      if (p.done >= p.legs.length) continue;
      const e = last(p.legs).b;
      const mine = this.chains.filter((c) => c.people.has(p));
      const chain = last(mine) as Chain | undefined;
      const k = chain ? chain.acts.findLastIndex((a) => a.by === p || a.to === p) : -1;
      // 受けて、次の線が無いまま終わった人は、もう全部読んである。残るのは、出した・打ったあとの走り
      if (chain && k >= 0 && (chain.acts[k].by !== p || chain.runs[k].some((r) => r.who === p))) continue;
      // ゴールを守っているキーパーが出て行くのは（打った人と交代する・列へ戻る）、打たれたあと
      const shot = this.chains.flatMap((c) => c.acts.flatMap((a, i) => (a.goal && this.guard(a.goal) === p && dist(a.goal.at, e) > LEAVE_M && (c !== chain || i > k) ? [{ c, i }] : [])))[0];
      if (shot) {
        shot.c.people.add(p);
        shot.c.runs[shot.i].push({ who: p, path: this.take(p, p.legs.length), when: "go" });
        continue;
      }
      if (chain) {
        chain.runs[k].push({ who: p, path: this.take(p, p.legs.length), when: "go" });
        continue;
      }
      if (!this.chains.length) {
        free.push(p);
        continue;
      }
      // いちばん近いボールの組に入れる。走る先にボールが着くなら、同時に着く。置いてあるボールへ走るなら、蹴る（運ぶ）人と一緒に走る
      let best = { c: this.chains[0], k: 0, d: Infinity, race: false };
      for (const c of this.chains) {
        if (c.pre && c.ball && dist(c.ball, e) < best.d) best = { c, k: 0, d: dist(c.ball, e), race: true };
        c.acts.forEach((a, i) => {
          const end = a.kind === "shot" ? (a.goal as Goal).at : last(a.path);
          const d = dist(end, e);
          if (d < best.d) best = { c, k: i, d, race: false };
        });
      }
      const near = best.d < 4;
      const mate = p.opp === best.c.starter.opp;
      best.c.people.add(p);
      // どのボールの先でもない走りは、始まりと同時。守る人は、ボールが出てから動く
      best.c.runs[near ? best.k : 0].push({ who: p, path: this.take(p, p.legs.length), when: near && best.race ? "with" : near && mate ? "meet" : best.c.pre && mate ? "with" : "go" });
    }
    return free;
  }
}

/* ------------------------------------------------------------------ */
/* コーンをよける（§4-6）                                                */
/* ------------------------------------------------------------------ */

interface Post {
  p: Pt;
  /** 体の真ん中を、これだけ離して通す（m） */
  gap: number;
  /** いつも、これを右に見て回る（無ければ、曲がる向きと、空いている側で決める） */
  right?: boolean;
  /** ここまで近づいたら、よけ始める（m。無ければ gap の 2.4 倍） */
  from?: number;
}

/** 描いたままの線が、物からここまでの所を通っていれば、なめらかにした線が物へ寄っていないかを見る（m） */
const ASTRAY_M = 3;
/** 物のまわりを、これだけしか動かない線は、かすめて返すだけ（ラジアン。54°） */
const GRAZE = 0.3 * Math.PI;

/** posts の上を通る線を、外側を回る道にする。raw = 描いたままの線（なめらかにした線は、角の内側へずれている） */
export function goRound(path: Pt[], posts: readonly Post[], raw: Pt[] = path): Pt[] {
  if (path.length < 2 || !posts.length) return path;
  const total = pathLen(path);
  const n = Math.max(2, Math.round(total / 0.3));
  const step = total / n;
  const pts = Array.from({ length: n + 1 }, (_, i) => along(path, i / n));
  const drawn = Array.from({ length: n + 1 }, (_, i) => along(raw, i / n));
  const w = Math.max(1, Math.round(2.2 / step));
  const hits: { c: Pt; gap: number; i: number; keep?: boolean; wide: number }[] = [];
  for (const { p: c, gap, right: keep, from: wide = gap * 2.4 } of posts) {
    const far = pts.map((p) => dist(p, c));
    for (let i = 0; i <= n; i++) {
      if (far[i] > gap + 0.6 || far[i] > (far[i - 1] ?? Infinity) || far[i] >= (far[i + 1] ?? Infinity)) continue;
      if (drawn.some((p, k) => Math.abs(k - i) <= w && dist(p, c) < ASTRAY_M)) hits.push({ c, gap, i, keep, wide });
    }
  }
  if (!hits.length) return path;
  hits.sort((a, b) => a.i - b.i);
  const out: Pt[] = [];
  /** ここまで写した */
  let from = 0;
  let end = n;
  let flip = true;
  hits.forEach(({ c, gap, i, keep, wide }, k) => {
    // 線の始まりにある物は、置いてある所から出ていくだけ。終わりにある物は、手前で止まる
    if (i * step < gap) return;
    if ((n - i) * step < gap) {
      while (end > from + 1 && dist(pts[end], c) < gap) end--;
      return;
    }
    const [u, v] = [unit(pts[Math.max(0, i - w)], pts[i]), unit(pts[i], pts[Math.min(n, i + w)])];
    const turn = Math.atan2(u.x * v.y - u.y * v.x, dot(u, v));
    const way = unit(pts[Math.max(0, i - 1)], pts[Math.min(n, i + 1)]);
    const off = way.x * (c.y - pts[i].y) - way.y * (c.x - pts[i].x);
    // 描いたままの線が、物の横をはっきり通っていれば、その側（なめらかにすると、小さなジグザグは、まっすぐになる）
    let m = Math.max(0, i - w);
    for (let q = m + 1; q <= Math.min(n, i + w); q++) if (dist(drawn[q], c) < dist(drawn[m], c)) m = q;
    const on = unit(drawn[Math.max(0, m - 1)], drawn[Math.min(n, m + 1)]);
    const side = on.x * (c.y - drawn[m].y) - on.y * (c.x - drawn[m].x);
    // 物の上を通っていれば、曲がる所では外側（右へ曲がるなら、物を右に見て回る）。まっすぐなら、空いている側。真上なら、前の物と反対の側
    const right = keep ?? (Math.abs(side) > 0.35 ? side < 0 : Math.abs(turn) > 0.35 ? turn < 0 : Math.abs(off) > 0.15 ? off < 0 : flip);
    flip = !right;
    let a = i;
    let b = i;
    const lo = Math.max(from, k ? Math.ceil((hits[k - 1].i + i) / 2) : 0);
    const hi = k + 1 < hits.length ? Math.floor((i + hits[k + 1].i) / 2) : n;
    while (a > lo && dist(pts[a], c) < wide) a--;
    while (b < hi && dist(pts[b], c) < wide) b++;
    const angle = (p: Pt) => Math.atan2(p.y - c.y, p.x - c.x);
    /** 点から円への接点までの、角度 */
    const lean = (p: Pt) => Math.acos(Math.min(1, gap / Math.max(1e-6, dist(p, c))));
    /** 線が、t から u までに、物のまわりを動いた角度 */
    const turned = (line: Pt[], t: number, u: number): number => {
      let sum = 0;
      for (let q = t + 1; q <= u; q++) {
        const d = angle(line[q]) - angle(line[q - 1]);
        sum += Math.atan2(Math.sin(d), Math.cos(d));
      }
      return sum;
    };
    let spin = right ? -1 : 1;
    /** 動いた角度（回る向きを正に） */
    let round = spin * turned(pts, a, b);
    // 反対の側を通っている線は、向こうを回す。かすめて返すだけ（手前で切り返す所。描いたままの線も、半周は回っていない）なら、いまの側のまま
    if (round < 0 && round > -GRAZE && Math.abs(turned(drawn, Math.max(0, i - w), Math.min(n, i + w))) < Math.PI) [spin, round] = [-spin, -round];
    const sweep = round + (round < 0 ? 2 * Math.PI : 0) - lean(pts[a]) - lean(pts[b]);
    const start = angle(pts[a]) + spin * lean(pts[a]);
    out.push(...pts.slice(from, a + 1));
    // 0 より小さければ、回るまでもなく、離れて通れる（曲がりの外側にある物・手前で切り返す所）。1 周に近いほどなら、回らない
    const bends = sweep > 0 && sweep < 1.6 * Math.PI ? Math.max(1, Math.ceil((sweep * gap) / 0.25)) : 0;
    // 回らない所は、なめらかにした線のまま。近すぎる点だけ、離す
    for (let q = a + 1; !bends && q < b; q++) {
      const d = dist(pts[q], c);
      const away = d > 0.05 ? unit(c, pts[q]) : { x: -way.x, y: -way.y };
      out.push(d >= gap ? pts[q] : { x: c.x + away.x * gap, y: c.y + away.y * gap });
    }
    for (let m = 0; bends && m <= bends; m++) {
      const t = start + (spin * sweep * m) / bends;
      out.push({ x: c.x + Math.cos(t) * gap, y: c.y + Math.sin(t) * gap });
    }
    from = b;
  });
  out.push(...pts.slice(from, end + 1));
  return out.filter((p, i) => !i || dist(p, out[i - 1]) > 0.02);
}

/* ------------------------------------------------------------------ */
/* 組：盤面に直す                                                       */
/* ------------------------------------------------------------------ */

export type Kit = "own" | "opp" | "gk" | "oppgk";

export interface DrillGroup {
  /** 計画の座標 → 場面 */
  frame: Frame;
  dims: PitchDims;
  /** 計画に渡す盤面（練習の図を、セットプレーと同じ形に直した物） */
  board: BoardState;
  /** 計画の id → 見た目 */
  people: { id: string; label: string; kit: Kit }[];
  keepers: ReadonlySet<Who>;
  /**
   * 途中で替わるボール。step = 替わったあとの、最初の場面の番号。hidden = 使うまで見せない（図に無い、キーパーが次に配るボール）。
   * take = 替わらない。置いてあったそのボールを、holder がここから運ぶ（走ってきて、拾って運ぶ）
   */
  swaps: { step: number; holder: string | null; x: number; z: number; hidden?: boolean; take?: boolean }[];
  /** ボールがあるか（無ければ、走るだけ） */
  ball: boolean;
  /** 計画の +z の端・-z の端にあるゴール（goals の番号。無ければ -1） */
  goals: [number, number];
}

export interface DrillPath {
  kind: DrillLineKind;
  path: Vec2[];
  /** 動く線か（動かない線は、薄く引く） */
  live: boolean;
  /** 矢印を付けるか */
  arrow: boolean;
}

export interface DrillView {
  court: Court;
  /** ゴールの線の真ん中と、網の側への向き（場面） */
  goals: { x: number; z: number; yaw: number }[];
  cones: Vec2[];
  markers: Vec2[];
  /** 動かないボール */
  balls: Vec2[];
  texts: { id: string; text: string; x: number; z: number }[];
  lines: DrillPath[];
  groups: DrillGroup[];
  /** 読めなかった線の本数（ラン・パス・ドリブル。短すぎて読まなかったパスは数えない） */
  idle: number;
  /** その中に、動く線と同じ所から出ている線がある（人やボールに近づけても、動かない） */
  crowded: boolean;
  /** 動く物があるか */
  moves: boolean;
  /** カメラが収める点（場面） */
  points: Vec2[];
}

/** 置いたゴールへ打つ組・線の無いコートの組の、計画の広さ。人が外に出ないだけの大きさ */
const ROOM: PitchDims = { ...GOAL, pitchWidthM: 160, pitchLengthM: 170, paFromPostM: 12, paDepthM: 12, gaFromPostM: 4, gaDepthM: 4, paWidthM: 29, gaWidthM: 13, pkSpotM: 8, centerCircleRM: 7, cornerArcRM: 1 };
/** 走り・ドリブルの速さの目安。練習なので、いっぱいには走らない（m/s・m/s²・それにかける秒の割り増し） */
const RUN = { top: 6.6, up: 4, down: 4.8, slack: 1.1 };
const CARRY = { top: 4.8, up: 3.5, down: 4.8, slack: 1.08 };
/** 線にかかる秒（実寸） */
function secondsOf(dims: PitchDims): NonNullable<FlowBase["seconds"]> {
  const run = (path: Point[], g: typeof RUN) => runProfile(path.map((p) => boardToWorld(p, dims)), g).dur * g.slack;
  return {
    ball: (b) => (b.kind === "dribble" ? run(b.path, CARRY) : flightSeconds(b.trajectory, b.kind === "shot", distM(b.path[0], last(b.path), dims))),
    run: (r) => run(r.path, RUN),
  };
}
/** 次のボールへ替わるまでの間と、始める前に、次のボールの人が構える間（秒） */
const PAUSE_S = 2.2;
const READY_S = 1.1;
/** これより離れて立っている人は、置いてあるボールへ走って蹴る（m） */
const RUN_UP_M = 1.2;
/** 置いてあるボールを拾って運ぶ人が、走り着く所（ボールの手前。m） */
const FETCH_BACK_M = 0.6;
/** ボールのすぐそばにいる人の、これより長いランは、走って戻ってくる線（m） */
const ROUND_TRIP_M = 4;

/** 蹴る人が入ってくる所の、ボールからの間（m）。カメラに入れておく */
const ENTER_M = { pass: 2, shot: 3.5 };

/** 組のゴールが +z の端に来る座標。向かい合うゴールがあれば、-z の端に来る */
function frameOf(court: Court, goals: Goal[], shots: Goal[]): { frame: Frame; dims: PitchDims; ends: [number, number] } {
  const g = shots[0] as Goal | undefined;
  if (!g || g.fixed) {
    if (court.lines === "none") return { frame: HERE, dims: ROOM, ends: [-1, -1] };
    const at = (deep: Pt) => goals.findIndex((o) => o.fixed && o.face.x === deep.x && o.face.y === deep.y);
    return { frame: HERE, dims: court.dims, ends: court.type === "fullh" ? [at({ x: -1, y: 0 }), at({ x: 1, y: 0 })] : [at({ x: 0, y: -1 }), at({ x: 0, y: 1 })] };
  }
  const foe = goals.findIndex((o) => o !== g && !o.fixed && dot(o.face, g.face) < -0.98 && relTo(g, o.at).deep > 8 && Math.abs(relTo(g, o.at).side) < 1.5);
  const length = foe >= 0 ? relTo(g, goals[foe].at).deep : ROOM.pitchLengthM;
  const [at, face] = [courtToScene(court, g.at), dirToScene(court, g.face)];
  const half = length / 2;
  return {
    frame: { yaw: Math.atan2(-face.x, -face.z), x: at.x + face.x * half, z: at.z + face.z * half },
    dims: { ...ROOM, pitchLengthM: length },
    ends: [goals.indexOf(g), foe],
  };
}

/** 置いてあるボールへ寄る道。蹴る向きの後ろにいなければ、ボールの後ろへ回り込む */
function approach(at: Pt, ball: Pt, dir: Pt): Pt[] {
  const from = { x: at.x - ball.x, y: at.y - ball.y };
  const deep = dot(from, dir);
  if (deep < -0.5 * Math.hypot(from.x, from.y)) return [at, ball];
  const left = { x: -dir.y, y: dir.x };
  const side = dot(from, left) >= 0 ? 1 : -1;
  const spot = (back: number, out: number): Pt => ({ x: ball.x - dir.x * back + left.x * out * side, y: ball.y - dir.y * back + left.y * out * side });
  return [at, ...(deep > 0.4 ? [spot(0, 1)] : []), spot(1.1, 0.6), ball];
}

/** at に立っている人が、その線へ入る道。線の形は変えずに、立っている所からつなぐ（行き過ぎている始まりは、省く） */
function lead(at: Pt, path: Pt[]): Pt[] {
  let i = 0;
  while (i < path.length - 2 && dist(at, path[i + 1]) < dist(at, path[i])) i++;
  return dist(at, path[i]) < 0.02 ? [at, ...path.slice(i + 1)] : [at, ...path.slice(i)];
}

function buildGroup(court: Court, goals: Goal[], posts: Post[], members: Person[], chains: Chain[], races: Person[][], traces: Map<Act | Run, Vec2[]>): DrillGroup {
  const shots = chains.flatMap((c) => c.acts.flatMap((a) => (a.goal ? [a.goal] : [])));
  const { frame, dims, ends } = frameOf(court, goals, shots);
  const toBoard = (p: Pt): Point => {
    const w = fromScene(frame, courtToScene(court, p));
    return worldToBoard(w.x, w.z, dims);
  };
  const back = (path: Point[]): Vec2[] => path.map((p) => onScene(frame, boardToWorld(p, dims)));

  /* 計画の上の敵味方：キーパーは、打つ人の相手。ボールを回す人どうしは味方 */
  const players = new Set(chains.flatMap((c) => c.acts.flatMap((a) => (a.to ? [a.by, a.to] : [a.by]))));
  const own = members.filter((p) => !p.keeper && (players.has(p) || !p.opp));
  const opp = members.filter((p) => !own.includes(p));
  const who = new Map<Person, Who>([...own.map((p, i): [Person, Who] => [p, i]), ...opp.map((p, i): [Person, Who] => [p, `opp${i}`])]);
  const now = new Map<Person, Pt>(members.map((p) => [p, p.at]));
  const slots = (): Slot[] => own.map((p, i) => ({ role: "CM", pid: String(i), ...toBoard(now.get(p) as Pt) }));
  const opponents = () => opp.map((p) => ({ ...toBoard(now.get(p) as Pt), label: p.label }));

  const seconds = secondsOf(dims);
  const moves: Move[] = [];
  const swaps: DrillGroup["swaps"] = [];
  let steps = 0;
  const start = { slots: slots(), opponents: opponents() };
  let ballAt: Point = { x: 50, y: 50 };
  let holder: Who | null = null;

  const write = (scenes: FlowScene[], base: FlowBase, sources: (Act | Run | null)[][], pause: number) => {
    const made = writeFlow(scenes, { ...base, dims, seconds, open: true });
    for (const m of made.moves) moves.push({ ...m, step: (m.step ?? 0) + steps, start: m.start + (m.step ? 0 : pause) });
    made.flow.forEach((sc) => {
      const from = sources[sc.src as number];
      if (sc.ball && from[0]) traces.set(from[0], back(sc.ball.path));
      for (const r of sc.runs) {
        const run = from.find((x): x is Run => !!x && "who" in x && who.get(x.who) === r.who);
        if (run) traces.set(run, back(r.path));
      }
    });
    const end = last(made.poses);
    for (const [p, w] of who) {
      const q = end.at(w);
      if (!q) continue;
      now.set(p, sceneToPt(court, onScene(frame, boardToWorld(q, dims))));
    }
    steps += made.moves.length ? made.stepCount : 0;
  };

  chains.forEach((c, n) => {
    const at = now.get(c.starter) as Pt;
    const id = who.get(c.starter) as Who;
    // 図のボールは、丸と重ならないように離して置いてある。運んで始まるなら足元へ、蹴って始まるなら、離れていれば走って蹴る
    const gap = c.ball ? dist(at, c.ball) : 0;
    // 運ぶ人が、ボールのすぐそばにいれば、走ってくるまでもない（コーンを回って戻ってくるような、長い線は別）
    const loose = !!c.ball && (c.acts[0].kind === "dribble" ? !!c.pre && (gap > FETCH_BACK_M + RUN_UP_M || pathLen(c.pre.path) > ROUND_TRIP_M) : !!c.pre || gap > RUN_UP_M);
    const to = c.ball ?? along(c.acts[0].path, Math.min(1, 3 / (pathLen(c.acts[0].path) || 1)));
    const spot = c.ball && (loose || gap <= 0.5) ? c.ball : lerp(at, to, Math.min(1, 0.6 / (dist(at, to) || 1)));
    const base: FlowBase = { slots: slots(), opponents: opponents(), ball: toBoard(spot), holder: loose ? null : id, taker: id };
    if (n === 0) {
      ballAt = base.ball;
      holder = base.holder as Who | null;
    } else {
      const w = boardToWorld(base.ball, dims);
      swaps.push({ step: steps, holder: loose ? null : String(id), x: w.x, z: w.z, hidden: !c.ball && c.starter.keeper });
    }
    const scenes: FlowScene[] = [];
    const sources: (Act | Run | null)[][] = [];
    /** その人が、いま立っている所から始まる道 */
    const go = (p: Person, path: Pt[]): Point[] => {
      const way = lead(now.get(p) as Pt, goRound(path, posts));
      now.set(p, last(way));
      return way.map(toBoard);
    };
    /** 置いてあるボールまで走る秒 */
    let ahead = 0;
    if (loose) {
      let path = c.pre ? lead(at, c.pre.path) : approach(at, spot, unit(spot, c.acts[0].goal?.at ?? last(c.acts[0].path)));
      // 運ぶ人は、ボールの手前に着いて、そのまま運び出す
      if (c.acts[0].kind === "dribble") {
        path = cutBack(path, (q) => dist(q, spot) > FETCH_BACK_M);
        const w = boardToWorld(base.ball, dims);
        swaps.push({ step: steps + 1, holder: String(id), x: w.x, z: w.z, take: true });
      }
      now.set(c.starter, last(path));
      const run: FlowRun = { who: id, path: path.map(toBoard), pace: 1, when: "go" };
      ahead = seconds.run(run);
      scenes.push({ ball: null, runs: [run], src: 0 });
      sources.push([null, c.pre]);
    }
    c.acts.forEach((a, k) => {
      const by = who.get(a.by) as Who;
      const goal = a.goal;
      const end = goal && (goals.indexOf(goal) === ends[0] ? 100 : goals.indexOf(goal) === ends[1] ? 0 : null);
      let line = a.kind === "dribble" ? go(a.by, a.path) : a.path.map(toBoard);
      if (goal && end !== null) line = [line[0], { x: aimX(line[0], last(line), end, dims, a), y: end }];
      else if (goal) line = [line[0], toBoard({ x: goal.at.x - goal.face.x * 0.9, y: goal.at.y - goal.face.y * 0.9 })];
      const shot = goal && end !== null;
      const runs = c.runs[k].map((r): FlowRun => ({ who: who.get(r.who) as Who, path: go(r.who, r.path), pace: 1, ...(r.when === "with" ? { when: "go", late: -ahead } : { when: r.when }) }));
      // 離れて置いてあるボールまで出て配ったキーパーは、始めに立っていた所へ戻る（描いていない走りなので、芝の上の線は引かない）
      const from = now.get(a.by) as Pt;
      if (a.by.keeper && a.kind === "pass" && !a.by.legs.length && dist(from, a.by.at) > 1) runs.push({ who: by, path: go(a.by, [from, a.by.at]), pace: 1, when: "go" });
      scenes.push({
        ball: { kind: a.kind === "shot" ? (shot ? "shot" : "pass") : a.kind, by, to: a.to ? (who.get(a.to) as Who) : shot ? "goal" : null, path: line, trajectory: a.kind === "shot" ? "driven" : a.high ? "lofted" : "ground", pace: 1 },
        runs,
        src: scenes.length,
      });
      sources.push([a, ...c.runs[k]]);
    });
    write(scenes, base, sources, n ? PAUSE_S : c.starter.wait);
  });

  if (!chains.length && races.length) {
    // 走るだけ：ボールは無い。組の真ん中を見る
    const all = members.flatMap((p) => [p.at, ...p.legs.map((l) => l.b)]);
    ballAt = toBoard({ x: all.reduce((s, p) => s + p.x, 0) / all.length, y: all.reduce((s, p) => s + p.y, 0) / all.length });
    const runs = races.map((list) => list.map((p): Run => ({ who: p, path: p.legs.flatMap((l, i) => (i ? l.path.slice(1) : l.path)), when: "go" })));
    for (const p of races.flat()) for (const l of p.legs) l.used = true;
    write(
      runs.map((list, k) => ({ ball: null, runs: list.map((r) => ({ who: who.get(r.who) as Who, path: lead(r.who.at, goRound(r.path, posts)).map(toBoard), pace: 1, when: "go" as const })), src: k })),
      { slots: slots(), opponents: opponents(), ball: ballAt, holder: null },
      runs,
      0
    );
  }

  const board = {
    teamName: null,
    formation: "",
    players: [],
    captain: null,
    ...start,
    ball: ballAt,
    holder,
    moves,
    stepCount: Math.max(1, steps),
  } satisfies BoardState;
  return {
    frame,
    dims,
    board,
    people: members.map((p) => ({ id: String(who.get(p)), label: p.label, kit: p.keeper ? (p.opp ? "oppgk" : "gk") : p.opp ? "opp" : "own" })),
    keepers: new Set(members.filter((p) => p.keeper).map((p) => who.get(p) as Who)),
    swaps,
    ball: chains.length > 0,
    goals: ends,
  };
}

/** 場面 → 図 */
function sceneToPt(c: Court, p: Vec2): Pt {
  if (c.type === "fullh") return { x: p.z + c.w / 2, y: p.x + c.h / 2 };
  return { x: c.w / 2 - p.x, y: p.z + (c.type === "half" ? 0 : c.h / 2) };
}

/** 枠の中の、狙う所（盤面の x）。線の向きのまま伸ばす。真ん中へ打つ線は、少しどちらかへ寄せる */
function aimX(a: Point, b: Point, end: 0 | 100, d: PitchDims, act: Act): number {
  const per = 100 / d.pitchWidthM;
  const straight = Math.abs(b.y - a.y) > 0.5 ? a.x + ((b.x - a.x) * (end - a.y)) / (b.y - a.y) : b.x;
  let side = (straight - 50) / per;
  const room = d.goalWidthM / 2 - 0.55;
  if (Math.abs(side) < 1.2) {
    const seed = Math.sin(act.by.at.x * 12.9 + act.by.at.y * 78.2 + act.path[0].x * 3.7) * 43758.5;
    side = (side || (seed - Math.floor(seed) < 0.5 ? -1 : 1)) > 0 ? 1.6 : -1.6;
  }
  return 50 + clamp(side, -room, room) * per;
}

/* ------------------------------------------------------------------ */
/* 読む                                                                 */
/* ------------------------------------------------------------------ */

export function readDrill(doc: Pick<DrillDoc, "pitchType" | "items" | "lines">, scene: number): DrillView {
  const court: Court = { type: doc.pitchType, ...COURTS[doc.pitchType] };
  const pt = (p: Point): Pt => ({ x: (p.x / 100) * court.w, y: (p.y / 100) * court.h });
  const near = Math.min(court.w, court.h) * NEAR;
  const items = doc.items.filter((it) => (it.step ?? 0) === scene);
  const drawn = doc.lines.filter((l) => (l.step ?? 0) === scene && l.path.length > 1);

  const strokes: Stroke[] = [];
  const dead: DrillPath[] = [];
  drawn.forEach((l, order) => {
    const raw = l.path.map(pt);
    if (l.kind === "line" || pathLen(raw) < MIN_M) {
      dead.push({ kind: l.kind, path: raw.map((p) => courtToScene(court, p)), live: l.kind === "line", arrow: l.kind !== "line" });
      return;
    }
    const path = tidy(raw, l.kind);
    strokes.push({ kind: l.kind, path, raw, a: path[0], b: last(path), order, parts: [order], used: false });
  });

  const folk = items.filter((it) => it.kind === "player" || it.kind === "oppo");
  const spots = [...folk.map(pt), ...items.filter((it) => it.kind === "ball").map(pt), ...strokes.flatMap((s) => [s.a, s.b])];
  const middle = spots.length ? { x: spots.reduce((s, p) => s + p.x, 0) / spots.length, y: spots.reduce((s, p) => s + p.y, 0) / spots.length } : { x: court.w / 2, y: court.h / 2 };
  const { goals, moved } = goalsOf(court, items, pt, middle);
  const people: Person[] = folk.map((it) => ({ item: it, at: pt(it), opp: it.kind === "oppo", label: (it.label ?? "").normalize("NFKC").trim(), keeper: false, legs: [], passes: [], done: 0, wait: 0 }));
  deal(people, strokes, near, items.filter((it) => it.kind === "ball").map(pt), goals);
  const stands = [
    ...items.filter((it) => it.kind === "cone").map((it) => ({ p: pt(it), gap: 0.75 })),
    ...items.filter((it) => it.kind === "marker").map((it) => ({ p: pt(it), gap: 0.6 })),
  ];
  // ボールは体より内側を通るので、運ぶときは少し大きく回る
  const wide = stands.map((c) => ({ ...c, gap: c.gap + 0.12 }));
  for (const p of people) for (const l of p.legs) l.path = goRound(l.path, l.kind === "dribble" ? wide : stands, l.raw);

  /* GK：名前か、ゴールの前に、線を持たずに立っている人 */
  for (const p of people) p.keeper = GK_LABEL.test(p.label);
  for (const g of goals) {
    const shift = moved.find((m) => dist({ x: m.from.x + m.by.x, y: m.from.y + m.by.y }, g.at) < 0.01);
    const at = shift ? shift.from : g.at;
    const front = (p: Person) => relTo({ ...g, at }, p.at);
    const here = people.filter((p) => {
      const r = front(p);
      return r.deep > -1.5 && r.deep < 4.2 && Math.abs(r.side) < 3;
    });
    if (!here.some((p) => p.keeper)) {
      // 味方から、口の手前で終わるパスが来る人は、GK ではなく、合わせる人
      const target = (q: Person) => people.some((o) => o !== q && o.opp === q.opp && o.passes.some((r) => dist(r.s.b, q.at) < near && relTo({ ...g, at }, r.s.b).deep > MOUTH_M));
      const p = here.filter((q) => !q.legs.length && !q.passes.length && !target(q)).sort((a, b) => front(a).deep - front(b).deep)[0];
      if (p) p.keeper = true;
    }
    // ゴールを決まった場所へ寄せた分だけ、前に立つ GK も寄せる
    for (const p of here) {
      if (!p.keeper || !shift || p.legs.length) continue;
      p.at = { x: p.at.x + shift.by.x, y: p.at.y + shift.by.y };
    }
  }

  /* ボールごとに読む */
  const reader = new Reader(people, goals, near, court.lines === "all");
  const balls = items.filter((it) => it.kind === "ball").map((it) => ({ at: pt(it), used: false }));
  standAside(people.filter((p) => !p.keeper), stands, strokes, balls.map((b) => b.at));
  /** ほかの人のパスを受けてから、ボールを使う人 */
  const fed = (p: Person): boolean => strokes.some((s) => s.kind === "pass" && dist(s.b, p.at) < near * 0.8 && !p.passes.some((q) => q.s === s));
  /** ボールの持ち主。自分の線がボールの上を通る人、その場でボールを使う人（出す・運ぶ）、受けずに始められる人の順に、近いとみなす */
  const ownerOf = (at: Pt, strict: boolean): Person | null => {
    let best: Person | null = null;
    let bestD = near * 1.3;
    for (const p of people) {
      const d = dist(p.at, at);
      if (d > near * 1.3) continue;
      const first = [...p.legs.slice(0, 1).filter((l) => l.kind === "dribble"), ...p.passes.filter((q) => q.after === 0).map((q) => q.s)];
      const by = Math.min(...first.map((l) => passesBy(l.path, at, near)));
      // 向かい合う 2 人の線が、どちらもボールの上を通るときは、先に描いた線の人
      const over = by < Math.max(1.5, near / 4) ? Math.min(d, 1) + Math.min(...first.map((l) => l.order)) * 0.02 + (strict ? by * 0.3 : 0) : d;
      const cost = over + (first.length ? 0 : near * 0.7) + (fed(p) ? near * 0.5 : 0);
      if (cost < bestD) [best, bestD] = [p, cost];
    }
    return best ?? closest(people, (p) => p.at, at, near * NEAR_BALL.person);
  };
  let queue = balls.map((b) => ({ b, p: ownerOf(b.at, false) }));
  // 並んだ人の足元に 1 個ずつあるのに、1 人が 2 個の持ち主になったときは、線がボールの真上に近い人の物
  if (new Set(queue.map((q) => q.p)).size < queue.length) queue = balls.map((b) => ({ b, p: ownerOf(b.at, true) }));
  for (const { p } of queue) if (p) reader.owners.add(p);
  partWays([...reader.owners].filter((p) => p.legs[0]?.kind === "dribble"));
  // 先に、パスを受けずに始められる人から（ほかの人のボールを受けてから出す人は、あと）
  queue.sort((x, y) => Number(!!x.p && fed(x.p)) - Number(!!y.p && fed(y.p)));
  /** 離れた所のボールへ走っていって、そこから蹴る・運ぶ人（助走の線が描いてある。ボールは、始めから足元にはない） */
  const comes = (p: Person, at: Pt): boolean => {
    const [leg] = p.legs;
    const d = dist(p.at, at);
    if (p.done > 0 || leg?.kind !== "run" || d <= RUN_UP_M || dist(leg.b, at) >= Math.min(near * TO_BALL, d * 0.6)) return false;
    const long = pathLen(leg.path);
    // ボールの上を通り過ぎて、その先まで行く線は、運ぶ線。次の線が、終わりよりボールの近くから出ていれば、描きすぎただけの助走。行って戻る線は、助走
    const steps = Array.from({ length: 61 }, (_, i) => dist(along(leg.path, i / 60), at));
    const over = steps.indexOf(Math.min(...steps));
    const next = [...p.passes.filter((q) => q.after === 1).map((q) => q.s), ...p.legs.slice(1, 2)];
    if (long < 2 * dist(leg.a, leg.b) && steps[over] < 1.5 && (1 - over / 60) * long > Math.max(1.5, near * ON_BALL) && !next.some((q) => dist(q.a, at) < dist(q.a, leg.b))) return false;
    return p.passes.every((q) => q.after > 0) && p.legs.length + p.passes.length > 1;
  };
  for (const { b, p } of queue) {
    if (p && comes(p, b.at)) continue;
    if (p && p.done === 0 && !reader.chains.some((c) => c.people.has(p) && c.starter !== p)) b.used = reader.play(p, b.at, null);
    else if (p && dist(placeOf(p), b.at) < near) b.used = reader.play(p, b.at, null);
  }
  /* まだだれも使わないボールへ、走っていく人（助走の線が描いてある時も） */
  for (const b of balls) {
    if (b.used) continue;
    // 出したあと、このボールの所まで走ってきていて、ここから出す・運ぶ人
    const here = people.find((q) => q.done > 0 && dist(placeOf(q), b.at) < near * TO_BALL && (q.legs[q.done]?.kind === "dribble" || q.passes.some((r) => !r.s.used && r.after === q.done)));
    if (here) {
      b.used = reader.play(here, b.at, null);
      continue;
    }
    const goes = people.filter((q) => q.legs[q.done]?.kind === "run" && (q.legs[q.done + 1] || q.passes.some((r) => r.after === q.done + 1)));
    const p = goes.find((q) => dist(q.legs[q.done].b, b.at) < near * TO_BALL);
    if (p) {
      const path = reader.take(p, p.done + 1);
      b.used = reader.play(p, b.at, [...path.slice(0, -1), b.at]);
      continue;
    }
    // ボールの上を走り抜けて、その先から出す・運ぶ人は、そこで拾う
    const past = goes.find((q) => passesBy(q.legs[q.done].path, b.at, Infinity) < Math.max(1.5, near * ON_BALL));
    if (past) b.used = reader.play(past, b.at, null);
  }
  /* 1 つのボールで描いた、次々に出す練習。受ける人の線を、置き忘れたボールの物と読まないように、先に */
  const feed = () => {
    for (const p of people) while (reader.joined(p) && reader.again(p));
  };
  feed();
  /* 図にボールが無い（置き忘れた）パスとドリブル：まだボールに関わっていない人の足元から */
  const waits = people.filter((p) => !reader.chains.some((c) => c.people.has(p)) && (p.legs[p.done]?.kind === "dribble" || p.passes.some((q) => !q.s.used && q.after === p.done)));
  waits.sort((x, y) => Number(fed(x)) - Number(fed(y)));
  for (const p of waits) if (!reader.chains.some((c) => c.people.has(p))) reader.play(p, null, null);
  feed();
  const free = reader.rest();

  /* 組に分ける：関わる人（狙うゴールの GK も）が重なるボールは、同じ組で、順に */
  const teams: { chains: Chain[]; people: Set<Person> }[] = [];
  for (const c of reader.chains) {
    for (const a of c.acts) {
      if (!a.goal) continue;
      const gk = reader.guard(a.goal);
      if (gk) c.people.add(gk);
    }
    const mates = teams.filter((t) => [...c.people].some((p) => t.people.has(p)));
    const team = { chains: [...mates.flatMap((t) => t.chains), c], people: new Set([...mates.flatMap((t) => [...t.people]), ...c.people]) };
    for (const t of mates) teams.splice(teams.indexOf(t), 1);
    teams.push(team);
  }
  /* どのボールにも関わらない人は、いちばん近い組を見る */
  const idlers = people.filter((p) => !teams.some((t) => t.people.has(p)));
  if (teams.length) {
    for (const p of idlers) {
      const far = (t: (typeof teams)[number]) => Math.min(...t.chains.flatMap((c) => c.acts.flatMap((a) => [a.path[0], last(a.path)])).map((q) => dist(q, p.at)));
      teams.reduce((a, b) => (far(b) < far(a) ? b : a)).people.add(p);
    }
  }

  /** 使わないボールも、よけて通る */
  const posts = balls.filter((b) => !b.used).map((b) => ({ p: b.at, gap: 0.7 }));
  const traces = new Map<Act | Run, Vec2[]>();
  const groups = teams.map((t) => buildGroup(court, goals, posts, people.filter((p) => t.people.has(p)), t.chains, [], traces));
  if (!teams.length && people.length) groups.push(buildGroup(court, goals, posts, people, [], relay(free), traces));

  /* 芝の上の線：動く線は、実際に通る道を引く */
  const lines: DrillPath[] = [...dead];
  /** 蹴る人が入ってくる所。斜めから入ることもあるので、左右に少し広く取る */
  const entries: Vec2[] = [];
  for (const t of teams) {
    for (const c of t.chains) {
      // 走るまでもない、すぐそばのボールへの線は、描いた所に引く
      const before = c.pre && (traces.get(c.pre) ?? c.pre.path.map((p) => courtToScene(court, p)));
      if (before) lines.push({ kind: "run", path: before, live: true, arrow: true });
      c.acts.forEach((a, k) => {
        const path = traces.get(a);
        if (path && !a.unseen) lines.push({ kind: a.kind === "dribble" ? "dribble" : a.kind === "shot" ? "pass" : a.kind, path, live: true, arrow: true });
        if (path && a.kind !== "dribble") {
          const [p, q] = path;
          const length = Math.hypot(q.x - p.x, q.z - p.z) || 1;
          const [dx, dz] = [(q.x - p.x) / length, (q.z - p.z) / length];
          for (const s of [-1, 1]) entries.push({ x: p.x - dx * ENTER_M[a.kind] - dz * s, z: p.z - dz * ENTER_M[a.kind] + dx * s });
        }
        for (const r of c.runs[k]) {
          const way = traces.get(r);
          if (way) lines.push({ kind: "run", path: way, live: true, arrow: true });
        }
      });
    }
  }
  if (!teams.length) for (const [r, path] of traces) if ("who" in r) lines.push({ kind: "run", path, live: true, arrow: true });
  /* 動かない線：だれの物でもない線と、読まずに終わった線 */
  const legs = people.flatMap((p) => p.legs);
  const owned = new Set(legs.flatMap((l) => l.parts));
  const unread = [...legs, ...strokes.filter((x) => !owned.has(x.order))].filter((x) => !x.used);
  for (const x of unread) lines.push({ kind: x.kind, path: x.raw.map((p) => courtToScene(court, p)), live: false, arrow: true });
  const missed = unread.filter((x) => x.kind !== "pass" || pathLen(x.raw) >= STUB_M || !people.some((p) => dist(p.at, x.a) < near));

  const at = (kind: DrillItem["kind"]) => items.filter((it) => it.kind === kind).map((it) => courtToScene(court, pt(it)));
  const shownGoals = goals.map((g) => {
    const [p, f] = [courtToScene(court, g.at), dirToScene(court, g.face)];
    return { ...p, yaw: Math.atan2(-f.x, -f.z) };
  });
  const points = [
    ...people.map((p) => courtToScene(court, p.at)),
    ...entries,
    ...items.filter((it) => it.kind !== "goal").map((it) => courtToScene(court, pt(it))),
    ...lines.flatMap((l) => l.path),
    ...goals.filter((g) => g.drawn || reader.chains.some((c) => c.acts.some((a) => a.goal === g))).flatMap((g) => [-1, 1].map((s) => courtToScene(court, { x: g.at.x - g.face.y * 2.5 * s, y: g.at.y + g.face.x * 2.5 * s }))),
  ];
  return {
    court,
    goals: shownGoals,
    cones: at("cone"),
    markers: at("marker"),
    balls: balls.filter((b) => !b.used).map((b) => courtToScene(court, b.at)),
    texts: items.filter((it) => it.kind === "text" && it.label?.trim()).map((it) => ({ id: it.id, text: (it.label as string).trim(), ...courtToScene(court, pt(it)) })),
    lines,
    groups,
    idle: missed.reduce((n, x) => n + x.parts.length, 0),
    crowded: missed.some((x) => [...legs, ...strokes].some((s) => s.used && dist(s.a, x.a) < near)),
    moves: groups.some((g) => g.board.moves.length > 0),
    points,
  };
}

/** ボールの無い走り：前の人が着く所に立っている人は、着いてから走る。ぐるりとつながっていれば、みんな一緒に走る */
function relay(runners: Person[]): Person[][] {
  const end = (p: Person) => last(p.legs).b;
  const level = new Map<Person, number>();
  const of = (p: Person, seen: Person[]): number => {
    if (seen.includes(p)) return NaN;
    const known = level.get(p);
    if (known !== undefined) return known;
    const before = runners.filter((o) => o !== p && dist(end(o), p.at) < 2.5);
    const n = before.length ? Math.max(...before.map((o) => of(o, [...seen, p]))) + 1 : 0;
    level.set(p, n);
    return n;
  };
  const levels = runners.map((p) => of(p, []));
  if (levels.some(Number.isNaN)) return runners.length ? [runners] : [];
  return Array.from({ length: Math.max(-1, ...levels) + 1 }, (_, k) => runners.filter((_p, i) => levels[i] === k));
}

/* ------------------------------------------------------------------ */
/* 計画                                                                 */
/* ------------------------------------------------------------------ */

export interface GroupPlan {
  group: DrillGroup;
  plan: MotionPlan;
}
export interface RestBall extends Vec2 {
  /** この間だけ、置いてあるボールとして見せる（秒） */
  from: number;
  to: number;
}
export interface DrillPlan {
  groups: GroupPlan[];
  /** 待っているボールと、使い終わったボール（場面） */
  waiting: RestBall[];
  /** 全部の組の、いちばん早い始まりと、いちばん遅い終わり（秒） */
  from: number;
  end: number;
}

export function planDrill(view: DrillView, clips: ReadonlyMap<string, PlanClip>): DrillPlan {
  const waiting: RestBall[] = [];
  const groups = view.groups.map((group): GroupPlan => {
    const { board, dims, frame } = group;
    const time = buildTimeline(board.moves, animTotal(board.moves, board.stepCount), dims, false, group.keepers, () => 1);
    const input = buildPlanInput(board, dims, clips, time);
    const swaps = group.swaps.map((s): BallSwap => {
      const first = board.moves.filter((m) => m.step === s.step && (!s.take || String(m.actor) === s.holder));
      const at = Math.min(...first.map((m) => time.toView(absStart(board.moves, m)))) - (s.take ? 0 : READY_S);
      return { at, holder: s.holder, x: s.x, z: s.z };
    });
    const plan = planMotion({
      ...input,
      // 線の無い味方は、運ぶ人に付いて走らない（練習の図では、走る人には線が引いてある）
      actors: input.actors.map((a) => ({ ...a, keeper: group.keepers.has(a.id.startsWith("opp") ? (a.id as Who) : Number(a.id)), stays: a.side === "own" })),
      // 「盤面の 8% 以内の人」を、コートの広さに関わらず、同じくらいの近さで探す。
      // 始めに蹴る人は、図から決まっていて、もうボールの所まで走っている（キーパーでも、守る側でも）
      situation: { ...input.situation, pct: { x: 0.4, z: 0.5 }, takerSide: undefined },
      swaps: swaps.length ? swaps : undefined,
      ballRest: boardToWorld(board.ball, dims),
      celebration: false,
    });
    const p = { x: 0, y: 0, z: 0 };
    swaps.forEach((s, i) => {
      if (group.swaps[i].take) return;
      if (!group.swaps[i].hidden) waiting.push({ ...onScene(frame, s), from: -Infinity, to: s.at });
      // 止めたキーパーが手に持っているボールは、片付ける
      if (ballHolder(plan, s.at - 0.6)) return;
      ballPosition(plan.ball, s.at - 0.02, p);
      waiting.push({ ...onScene(frame, p), from: s.at, to: Infinity });
    });
    return { group, plan };
  });
  return {
    groups,
    waiting,
    from: Math.min(0, ...groups.map((g) => -g.plan.leadIn)),
    end: Math.max(0, ...groups.map((g) => g.plan.end)),
  };
}

/* ------------------------------------------------------------------ */
/* カメラ                                                               */
/* ------------------------------------------------------------------ */

/** 映したい所。views = 全部の場面（場面を替えても、同じ所から見ているように）、first = 追うボールの組 */
export function sceneOfDrill(views: readonly DrillView[], first?: GroupPlan): OpenScene {
  const { court } = views[0];
  const seen = views.flatMap((v) => v.points);
  const corners = [0, 1].flatMap((i) => [0, 1].map((k) => courtToScene(court, { x: court.w * i, y: court.h * k })));
  const ballAt = (g: GroupPlan, t: number): Vec2 => {
    const p = { x: 0, y: 0, z: 0 };
    ballPosition(g.plan.ball, t, p);
    return onScene(g.group.frame, p);
  };
  return {
    dims: court.dims,
    // 何も置いていなければ、コートの全部
    seen: seen.length ? seen : corners,
    ball: first && { from: ballAt(first, 0), to: ballAt(first, first.plan.end) },
    goals: views[0].goals,
    turned: court.type === "fullh",
  };
}
