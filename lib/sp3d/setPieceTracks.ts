/**
 * 盤面（BoardState）を、動きの割り当て（motionPlan.ts）の入力に直す。時刻は 3D の時刻（timeline.ts）。
 * 選手がどの線の上にいるか・どこで止まるかは、2D の再生（lib/animation.ts）と同じ。速さのため、線は先に並べておく。
 * 2D と違うのは 2 つ：走る・飛ぶ時間（実寸で無理のない長さ）と、受けたあとのボール（2D は記号が
 * 重ならないように、持つ人の 3m 先へ描く。3D は足元）。
 */
import { absStart, alongPath, animTotal } from "../animation";
import { boardToWorld, findOppKeeper, trajectoryHeightM, worldPathLengthM, type PitchDims } from "../setPiece3d";
import { buildSetPieceLayout, toLayoutKind } from "../setPieceLayouts";
import { moveKind, moveTrajectory, type Actor, type BoardState, type Move, type Point } from "../types";
import type { PlanActor, PlanBall, PlanClip, PlanInput, Vec2, Vec3 } from "./motionPlan";
import { buildTimeline, headsAfter, kickAfter, naturalSeconds, turnBackSeconds, type ViewTimeline } from "./timeline";

/** 既定の配置は壁を 2.5〜3.5m 離して置く（見やすさのため。setPieceLayouts.ts）。それも壁とみなす */
const BOARD_WALL_GAP_M = 3.6;
const BALL_R = 0.11;

/** 盤面の動きの、3D での始まりと長さ */
function span(moves: Move[], m: Move, time: ViewTimeline): { start: number; dur: number } {
  const s = absStart(moves, m);
  const start = time.toView(s);
  return { start, dur: Math.max(1e-3, time.toView(s + m.dur) - start) };
}

/**
 * 走る進み方（時間の割合 → 道のりの割合）。両端で加速・減速し、長い距離では途中が一定の速さになる。
 * dash（タメてから一気に）は終わりの近くまで加速し続ける。keep は、終わりに残す速さの割合。
 */
function runPace(ease: Move["ease"], dur: number, keep = 0): (u: number) => number {
  const up = ease === "dash" ? 0.75 : Math.max(0.12, Math.min(0.5, (ease === "linear" ? 0.5 : 1.3) / dur));
  const down = ease === "dash" ? 0.25 : up;
  const top = 1 / (1 - (up + down * (1 - keep)) / 2);
  return (v) => {
    const u = v < 0 ? 0 : v > 1 ? 1 : v;
    if (u < up) return (top * u * u) / (2 * up);
    if (u > 1 - down) return 1 - top * (1 - u) * (keep + ((1 - keep) * (1 - u)) / (2 * down));
    return top * (u - up / 2);
  };
}

/**
 * 走ってきて、止まらずにそのまま蹴る人（着いた所・着いた時刻から、次のボールが出る）が、終わりに残す速さの割合。
 * 走りながら横へ上げるクロスは、ほとんど速さを落とさない。蹴らない人は 0
 */
function runsOn(moves: Move[], m: Move, dims: PitchDims): number {
  const next = kickAfter(m, moves, dims);
  return !next || headsAfter(m, moves) ? 0 : next.turn > 60 ? 0.9 : 0.55;
}

function track(moves: Move[], actor: Actor, base: Point, dims: PitchDims, time: ViewTimeline): (t: number, out: Vec2) => void {
  const segs = moves
    .filter((m) => m.actor === actor && m.path.length >= 1)
    .map((m) => {
      const { start, dur: all } = span(moves, m, time);
      // 折り返して蹴る人は、早めに着いて、回り込んでから蹴る
      const back = turnBackSeconds(m, moves, dims);
      const dur = back ? Math.max(all * 0.5, all - back) : all;
      return { m, start, dur, pace: runPace(m.ease, dur, back ? 0 : runsOn(moves, m, dims)) };
    })
    .sort((a, b) => a.start - b.start);
  return (t, out) => {
    let p: Point = segs.length ? segs[0].m.path[0] : base;
    for (const { m, start, dur, pace } of segs) {
      if (t <= start) break;
      if (t < start + dur) {
        p = alongPath(m.path, pace((t - start) / dur));
        break;
      }
      p = m.path[m.path.length - 1];
    }
    const w = boardToWorld(p, dims);
    out.x = w.x;
    out.z = w.z;
  };
}

let takerKey = "";
let takerSpots: Point[] = [];
/** 既定の配置（setPieceLayouts.ts）で、蹴る人が立つ所（左右を反転した盤面のぶんも） */
function defaultTakerSpots(sp: BoardState["setPiece"], dims: PitchDims): Point[] {
  const kind = toLayoutKind(sp?.kind);
  if (!sp || !kind) return [];
  const key = JSON.stringify([kind, sp.side, sp.format, sp.origin]);
  if (key !== takerKey) {
    const made = buildSetPieceLayout({ kind, side: sp.side, format: sp.format ?? 8, origin: sp.origin });
    const far = (p: Point) => Math.hypot((p.x - made.ball.x) * dims.pitchWidthM, (p.y - made.ball.y) * dims.pitchLengthM);
    const side: Point[] = sp.side === "attack" ? made.slots : made.opps;
    const { x, y } = side.reduce((a, b) => (far(b) < far(a) ? b : a));
    takerKey = key;
    takerSpots = [{ x, y }, { x: 100 - x, y }];
  }
  return takerSpots;
}

/** ゴールの中へ向かう線か（盤面が「ゴールへ」と書くのは、上のゴールだけ） */
const inGoal = (p: Point): boolean => (p.y >= 99 || p.y <= 1) && Math.abs(p.x - 50) <= 5.5;

export function boardTimeline(state: BoardState, dims: PitchDims): ViewTimeline {
  return buildTimeline(state.moves, animTotal(state.moves, state.stepCount), dims);
}

/**
 * id は盤面の Actor をそのまま文字にしたもの（味方 = "0"〜、相手 = "opp0"〜）。
 * 空き枠（pid なし）は含めない。
 */
export function buildPlanInput(
  state: BoardState,
  dims: PitchDims,
  clips: ReadonlyMap<string, PlanClip>,
  time: ViewTimeline = boardTimeline(state, dims)
): PlanInput {
  const { moves, slots } = state;
  const opponents = state.opponents ?? [];
  const actors: PlanActor[] = [];
  const spots = defaultTakerSpots(state.setPiece, dims);
  /** 既定の配置の「蹴る人」ではない選手（置き直した・別の人が蹴る） */
  const placed = (p: Point): boolean => !spots.some((q) => Math.abs(p.x - q.x) < 0.3 && Math.abs(p.y - q.y) < 0.3);
  slots.forEach((s, i) => {
    if (s.pid == null) return;
    actors.push({
      id: String(i),
      side: "own",
      keeper: s.role === "GK",
      number: state.players.find((p) => p.id === s.pid)?.number ?? undefined,
      pos: track(moves, i, s, dims, time),
      placed: placed(s),
      yaw: 0,
    });
  });
  const oppKeeper = findOppKeeper(opponents);
  opponents.forEach((o, i) => {
    actors.push({
      id: `opp${i}`,
      side: "opp",
      keeper: i === oppKeeper,
      number: Number(o.label) || undefined,
      pos: track(moves, `opp${i}`, o, dims, time),
      placed: placed(o),
      yaw: Math.PI,
    });
  });

  const present = new Set(actors.map((a) => a.id));
  const balls: PlanBall[] = [];
  for (const m of moves) {
    if (m.actor !== "ball" || m.path.length < 2) continue;
    const kind = moveKind(m);
    const trajectory = moveTrajectory(m);
    const flying = kind === "pass" || kind === "shot";
    const dist = worldPathLengthM(m.path, dims);
    const at = (p: number, out: Vec3) => {
      const w = boardToWorld(alongPath(m.path, p), dims);
      out.x = w.x;
      out.z = w.z;
      out.y = BALL_R + (flying ? trajectoryHeightM(trajectory, p, dist) : 0);
    };
    const toId = typeof m.to === "number" || (m.to && m.to !== "goal") ? String(m.to) : undefined;
    balls.push({
      from: boardToWorld(m.path[0], dims),
      to: boardToWorld(m.path[m.path.length - 1], dims),
      ...span(moves, m, time),
      flight: flying ? Math.max(m.dur, naturalSeconds(m, moves, dims)) : undefined,
      kind: kind === "shot" ? "shot" : kind === "pass" ? "pass" : "dribble",
      trajectory,
      at,
      pace: flying ? undefined : runPace(m.ease, m.dur),
      toId: toId && present.has(toId) ? toId : undefined,
      toGoal: m.to === "goal" || (flying && m.to === undefined && inGoal(m.path[m.path.length - 1])),
    });
  }

  const firstLine = moves
    .filter((m) => m.actor === "ball" && m.path.length >= 1)
    .sort((a, b) => absStart(moves, a) - absStart(moves, b))[0];

  return {
    actors,
    balls,
    total: time.total,
    clips,
    situation: {
      kind: state.setPiece?.kind ?? "open",
      pct: { x: dims.pitchWidthM / 100, z: dims.pitchLengthM / 100 },
      halfW: dims.pitchWidthM / 2,
      halfL: dims.pitchLengthM / 2,
      goalW: dims.goalWidthM,
      netDepth: dims.goalNetDepthM,
      wallGap: BOARD_WALL_GAP_M,
      takerSide: state.setPiece ? (state.setPiece.side === "attack" ? "own" : "opp") : undefined,
    },
    holder: state.holder === null || state.holder === undefined ? null : String(state.holder),
    ballRest: boardToWorld(firstLine?.path[0] ?? state.ball, dims),
  };
}
