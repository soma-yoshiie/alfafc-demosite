/**
 * ピッチの上の、丸とボールの置き場所（specs/setpiece-touch.md §4・§10）。
 * 選手は actorPos のとおり。ボールは、持っている選手の丸の右上に置き、蹴る時と受ける時に、なめらかに離れる・寄る。
 */
import { absStart, actorPos, alongPath, easeBy } from "@/lib/animation";
import type { Written } from "@/lib/spFlow";
import type { Actor, BoardState, Move, Point } from "@/lib/types";

/** 秒の並びを、頭からの絶対の秒に直した動き */
export interface Track {
  /** 選手の動き（場面は 0 にまとめ、start を絶対秒にした物） */
  moves: Move[];
  plays: { from: number; to: number; kind: "pass" | "shot" | "dribble"; by: Actor | null; receiver: Actor | null; path: Point[]; ease: Move["ease"] }[];
}

/** この番号より前の場面は、もう終わった形にする（途中の場面から再生しても、選手が跳ばない） */
export function makeTrack(w: Written, settled: number): Track {
  const past = (step: number) => (step < settled ? 1e4 : 0);
  return {
    moves: w.moves
      .filter((m) => m.actor !== "ball")
      .map((m) => ({ ...m, start: absStart(w.moves, m) - past(m.step ?? 0), step: 0 })),
    plays: w.flow.flatMap((sc, k) => {
      const b = sc.ball;
      if (!b) return [];
      const { from, to } = w.spans[k];
      return [
        {
          from: from - past(k),
          to: to - past(k),
          kind: b.kind,
          by: b.by,
          receiver: b.kind === "pass" ? (b.to as Actor | null) : b.kind === "dribble" ? b.by : null,
          path: b.path,
          ease: b.ease,
        },
      ];
    }),
  };
}

/** 丸からボールまでのずれ（盤面の %） */
export type Carry = Point;

const FADE = 0.28;
const smooth = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

export function trackPos(actor: Actor, t: number, track: Track, st: BoardState, carry: Carry): Point {
  if (actor !== "ball") return actorPos(actor, t, track.moves, st.slots, st.ball, st.opponents);
  const held = (who: Actor): Point => {
    const p = actorPos(who, t, track.moves, st.slots, st.ball, st.opponents);
    return { x: p.x + carry.x, y: p.y + carry.y };
  };
  let now: Track["plays"][number] | null = null;
  let dead = st.holder == null || st.holder === "ball";
  let first = true;
  for (const p of track.plays) {
    if (t < p.from) break;
    if (now) first = false;
    now = p;
  }
  if (!now) return dead ? { ...st.ball } : held(st.holder as Actor);
  dead = dead && first;
  if (now.kind === "dribble") return held(now.by as Actor);
  if (t >= now.to) return now.receiver != null ? held(now.receiver) : { ...now.path[now.path.length - 1] };
  const u = (t - now.from) / (now.to - now.from);
  const q = alongPath(now.path, easeBy(now.ease, u));
  const near = Math.max(dead ? 0 : 1 - smooth(u / FADE), now.receiver != null ? 1 - smooth((1 - u) / FADE) : 0);
  return { x: q.x + carry.x * near, y: q.y + carry.y * near };
}
