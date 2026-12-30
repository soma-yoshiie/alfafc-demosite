/**
 * 戦術ボードの 3D で、人かボールを引っぱって置いたあとの盤面（specs/board-drill-3d.md §2-2）。
 * 2D の「移動」と同じく、配置とその人の線を、同じだけずらす。ボールの線は、その人が出す・受ける側の端だけがついてくる。
 * 画面にも three にも依存しない。
 */
import { absStart, actorPos, carryPos } from "./animation";
import type { OpenBoard } from "./sp3d/openBoard";
import { oppIndex, type Actor, type BoardState, type Move, type Point } from "./types";

type Person = Exclude<Actor, "ball">;
export interface Placed {
  /** 置いた所 */
  at: Point;
  /** 直した線（盤面の moves の番号と、新しい道） */
  lines: { index: number; path: Point[] }[];
  /** いっしょに動いた、だれも持っていないボール */
  ball?: Point;
}

const inside = (v: number) => Math.min(98, Math.max(2, v));
/** by の k 倍だけずらす。動かさない点（ゴールの中の終わりなど）は、ピッチの内側へも寄せない */
const shift = (p: Point, by: Point, k = 1): Point => (k === 0 ? p : { x: inside(p.x + by.x * k), y: inside(p.y + by.y * k) });

/** 線の、節（両端と、途中で受けて出す人の足元）のうち、その人の所だけを by だけ動かす。ほかの節は動かさず、間はなめらかに */
function pull(path: Point[], by: Point, knots: { at: number; own: boolean }[]): Point[] {
  return path.map((p, i) => {
    const k = Math.max(1, knots.findIndex((q) => q.at >= i));
    const [a, b] = [knots[k - 1], knots[k]];
    const u = (i - a.at) / (b.at - a.at);
    return shift(p, by, Number(a.own) * (1 - u) + Number(b.own) * u);
  });
}

const baseOf = (st: BoardState, who: Person): Point => (typeof who === "number" ? st.slots[who] : st.opponents![oppIndex(who)]);

/**
 * ボールの線を、出る順に。who = 節ごとの人（出す人・途中で受けて出す人・受ける人）。出す人は、ひとつ前の線を受けた人（最初の線は、
 * 始めに持っている人。持っている人を決めていなければ、3D が、始めに運ぶと読んだ人。蹴りに来るだけの人は、置いてあるボールの所へ来る）。
 * 受ける人は、3D が読んだとおり（read。指でなぞった線には、受ける人が書かれていない。線の番号は同じ）
 */
function ballLines(st: BoardState, read: OpenBoard): { m: Move; knots: { at: number; who: Actor | null }[] }[] {
  let from: Actor | null = st.holder ?? read.holder ?? (read.opener?.way ? read.opener.who : null);
  return st.moves
    .map((m, index) => ({ m, index }))
    .filter(({ m }) => m.actor === "ball" && m.path.length >= 2)
    .sort((a, b) => absStart(st.moves, a.m) - absStart(st.moves, b.m))
    .map(({ m, index }) => {
      const relays = read.relays?.get(index);
      const { to } = read.moves[relays?.last ?? index];
      const knots = [{ at: 0, who: from }, ...(relays?.via ?? []), { at: m.path.length - 1, who: to === undefined || to === "goal" ? null : to }];
      from = knots[knots.length - 1].who;
      return { m, knots };
    });
}

/** 人を by だけ動かす */
export function movePerson(st: BoardState, who: Person, by: Point, read: OpenBoard = st): Placed {
  const at = shift(baseOf(st, who), by);
  const moved = new Map<Move, Point[]>();
  for (const m of st.moves) if (m.actor === who) moved.set(m, m.path.map((p) => shift(p, by)));
  const balls = ballLines(st, read);
  for (const { m, knots } of balls) if (knots.some((k) => k.who === who)) moved.set(m, pull(m.path, by, knots.map((k) => ({ at: k.at, own: k.who === who }))));
  // 始めに運ぶ人を動かすと、置いてあるボールも、線の始まりといっしょに動く
  const first = balls[0]?.knots[0].who === who ? balls[0].m : undefined;
  const lies = first && (st.holder ?? null) === null && Math.hypot(first.path[0].x - st.ball.x, first.path[0].y - st.ball.y) < 0.5;
  return { at, lines: [...moved].map(([m, path]) => ({ index: st.moves.indexOf(m), path })), ...(lies && { ball: moved.get(first)![0] }) };
}

/** まだだれも蹴っていないボールを、at か、holder の足元に置く */
export function moveBall(st: BoardState, at: Point, holder: Person | null, read: OpenBoard = st): Placed {
  const ball = holder === null ? shift(at, { x: 0, y: 0 }) : carryPos(baseOf(st, holder));
  const { m: first, knots } = ballLines(st, read)[0] ?? {};
  // 同じ人の足元に戻したときは、何も変えない
  if (!first || (holder !== null && holder === (st.holder ?? null))) return { at: ball, lines: [] };
  // 渡した人が、先に走ってから出すこともある。線は、出すときにその人がいる所から始める
  const from = holder === null ? ball : carryPos(actorPos(holder, absStart(st.moves, first), st.moves, st.slots, st.ball, st.opponents));
  const [p] = first.path;
  return { at: ball, lines: [{ index: st.moves.indexOf(first), path: pull(first.path, { x: from.x - p.x, y: from.y - p.y }, knots.map((k, i) => ({ at: k.at, own: !i }))) }] };
}
