/**
 * 盤面（BoardState）を、動きの割り当て（motionPlan.ts）の入力に直す。時刻は 3D の時刻（timeline.ts）。
 * 選手がどの線の上にいるか・どこで止まるかは、2D の再生（lib/animation.ts）と同じ。速さのため、線は先に並べておく。
 * 2D と違うのは 2 つ：走る・飛ぶ時間（実寸で無理のない長さ。手の空いた人は、場面の前から走り出す）と、
 * 受けたあとのボール（2D は記号が重ならないように、持つ人の 3m 先へ描く。3D は足元）。
 */
import { absStart, alongPath, animTotal } from "../animation";
import { boardToWorld, findOppKeeper, trajectoryHeightM, worldPathLengthM, type PitchDims } from "../setPiece3d";
import { buildSetPieceLayout, toLayoutKind } from "../setPieceLayouts";
import { isOppActor, moveKind, moveTrajectory, type Actor, type BoardState, type Move, type Point } from "../types";
import type { PlanActor, PlanBall, PlanClip, PlanInput, Vec2, Vec3 } from "./motionPlan";
import type { OpenBoard, Person } from "./openBoard";
import { buildTimeline, chosenPace, type ViewTimeline } from "./timeline";

/** 既定の配置は壁を 2.5〜3.5m 離して置く（見やすさのため。setPieceLayouts.ts）。それも壁とみなす */
const BOARD_WALL_GAP_M = 3.6;
const BALL_R = 0.11;
/** 流れの中で、落ちてきた球を、頭でそのまま出すのは、ここまで（m。落とす・ゴール前で合わせる）。それより遠くへは、止めてから蹴る */
const OPEN_HEAD_FAR_M = 13;
/** 置いてあるボールを運びに来る人が、時刻 0 までにかける時間（[足す秒, 速さ m/s, 限り]） */
const FETCH_S = [0.7, 3.4, 3.6];

/** 盤面の動きの、3D での始まりと長さ */
function span(moves: Move[], m: Move, time: ViewTimeline): { start: number; dur: number } {
  const s = absStart(moves, m);
  const start = time.toView(s);
  return { start, dur: Math.max(1e-3, time.toView(s + m.dur) - start) };
}

/** 転がして運ぶボールの進み方（時間の割合 → 道のりの割合）。両端で加速・減速する */
function rollPace(ease: Move["ease"], dur: number): (u: number) => number {
  const up = ease === "dash" ? 0.75 : Math.max(0.12, Math.min(0.5, (ease === "linear" ? 0.5 : 1.3) / dur));
  const down = ease === "dash" ? 0.25 : up;
  const top = 1 / (1 - (up + down) / 2);
  return (v) => {
    const u = v < 0 ? 0 : v > 1 ? 1 : v;
    if (u < up) return (top * u * u) / (2 * up);
    if (u > 1 - down) return 1 - (top * (1 - u) * (1 - u)) / (2 * down);
    return top * (u - up / 2);
  };
}

/** 1 人の、時刻ごとの場所（走り方は timeline.ts） */
function track(moves: Move[], actor: Actor, base: Point, dims: PitchDims, time: ViewTimeline): (t: number, out: Vec2) => void {
  const own = moves.filter((m) => m.actor === actor && m.path.length >= 1).sort((a, b) => absStart(moves, a) - absStart(moves, b));
  const rest = boardToWorld(own.length ? own[0].path[0] : base, dims);
  const legs = own.map((m) => time.runs.get(m)).filter((r) => r !== undefined);
  return (t, out) => {
    out.x = rest.x;
    out.z = rest.z;
    for (const r of legs) {
      if (t <= r.start) break;
      r.at(Math.min(t, r.start + r.dur), out);
    }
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

/** 前の画面で描いたシュートは、ゴールの 2〜3m 手前や、柱のすぐ外で終わっていることがある。ゴールの中まで届かせる */
function toGoalLine(path: Point[], dims: PitchDims): Point[] {
  const [a, b] = [path[path.length - 2], path[path.length - 1]];
  const y = b.y > 50 ? 100 : 0;
  const rest = y - b.y;
  const half = ((dims.goalWidthM / 2 - 0.35) / dims.pitchWidthM) * 100;
  const inside = (x: number) => Math.min(50 + half, Math.max(50 - half, x));
  if (Math.abs(rest) > 5) return path;
  if (Math.abs(rest) < 0.3 || (b.y - a.y) * rest <= 0) return inside(b.x) === b.x ? path : [...path.slice(0, -1), { x: inside(b.x), y: b.y }];
  return [...path, { x: inside(b.x + ((b.x - a.x) * rest) / (b.y - a.y)), y }];
}

export function boardTimeline(state: OpenBoard, dims: PitchDims): ViewTimeline {
  const keepers = new Set<Move["to"]>([`opp${findOppKeeper(state)}`]);
  state.slots.forEach((s, i) => s.role === "GK" && keepers.add(i));
  const { paces } = state;
  const pace = paces && ((m: Move) => paces.get(m) ?? chosenPace(m));
  return buildTimeline(state.moves, animTotal(state.moves, state.stepCount), dims, state.setPiece?.kind === "throwin", keepers, pace, state.setPiece ? undefined : OPEN_HEAD_FAR_M);
}

/**
 * id は盤面の Actor をそのまま文字にしたもの（味方 = "0"〜、相手 = "opp0"〜）。
 * 空き枠（pid なし）は含めない。
 */
export function buildPlanInput(
  state: OpenBoard,
  dims: PitchDims,
  clips: ReadonlyMap<string, PlanClip>,
  time: ViewTimeline = boardTimeline(state, dims)
): PlanInput {
  const { moves, slots, opener } = state;
  const opponents = state.opponents ?? [];
  const actors: PlanActor[] = [];
  /** 離れた所から来て、置いてあるボールを始めに蹴る・運ぶ人（openBoard.ts）が、来る前にいる所 */
  let comes: PlanInput["opener"];
  let swaps: PlanInput["swaps"];
  let lead: number | undefined;
  const pathOf = (who: Person, base: Point): PlanActor["pos"] => {
    if (opener?.who !== who) return track(moves, who, base, dims, time);
    if (!opener.apart) {
      comes = { id: String(who) };
      return track(moves, who, base, dims, time);
    }
    const early = (m: Move) => absStart(moves, m) < opener.since - 1e-6;
    const own = moves.filter((m) => m.actor === who);
    if (!opener.way) {
      comes = { id: String(who), pos: track(own.filter(early), who, base, dims, time) };
      return track(own.filter((m) => !early(m)), who, opener.at, dims, time);
    }
    const spot = boardToWorld(opener.at, dims);
    swaps = [{ at: time.toView(opener.since), holder: String(who), x: spot.x, z: spot.z }];
    // その前に時間があれば、その間に来る（openBoard.ts が、線を足してある）。無ければ、時刻 0 までに来る
    if (opener.since > 0) return track(moves, who, base, dims, time);
    const { way } = opener;
    const line = track(own, who, way[way.length - 1], dims, time);
    const s = Math.min(FETCH_S[2], FETCH_S[0] + worldPathLengthM(way, dims) / FETCH_S[1]);
    lead = s;
    return (t, out) => {
      if (t >= 0) return line(t, out);
      const u = Math.max(0, 1 + t / s);
      const p = boardToWorld(alongPath(way, u * u * (3 - 2 * u)), dims);
      out.x = p.x;
      out.z = p.z;
    };
  };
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
      pos: pathOf(i, s),
      placed: placed(s),
      yaw: 0,
    });
  });
  const oppKeeper = findOppKeeper(state);
  opponents.forEach((o, i) => {
    actors.push({
      id: `opp${i}`,
      side: "opp",
      keeper: i === oppKeeper,
      number: Number(o.label) || undefined,
      pos: pathOf(`opp${i}`, o),
      placed: placed(o),
      yaw: Math.PI,
    });
  });

  const present = new Set(actors.map((a) => a.id));
  const balls: PlanBall[] = [];
  for (const m of moves) {
    if (m.actor !== "ball" || m.path.length < 2) continue;
    const kind = moveKind(m);
    const flying = kind === "pass" || kind === "shot";
    const trajectory = flying ? moveTrajectory(m) : "ground";
    const path = m.to === "goal" ? toGoalLine(m.path, dims) : m.path;
    const dist = worldPathLengthM(path, dims);
    const at = (p: number, out: Vec3) => {
      const w = boardToWorld(alongPath(path, p), dims);
      out.x = w.x;
      out.z = w.z;
      out.y = BALL_R + (flying ? trajectoryHeightM(trajectory, p, dist) : 0);
    };
    const toId = typeof m.to === "number" || (m.to && m.to !== "goal") ? String(m.to) : undefined;
    balls.push({
      from: boardToWorld(path[0], dims),
      to: boardToWorld(path[path.length - 1], dims),
      ...span(moves, m, time),
      // 戦術ボードで、だれかが運ぶ線（openBoard.ts）。その人の足元に付いていくので、蹴る球には数えない（番号は残す）
      ...(!state.setPiece && kind === "dribble" && toId !== undefined && { dur: 0 }),
      flight: flying ? Math.max(m.dur, time.flights.get(m) ?? 0) : undefined,
      kind: kind === "shot" ? "shot" : kind === "pass" ? "pass" : "dribble",
      trajectory,
      at,
      pace: flying ? undefined : rollPace(m.ease, m.dur),
      toId: toId && present.has(toId) ? toId : undefined,
      toGoal: m.to === "goal" || (flying && m.to === undefined && inGoal(m.path[m.path.length - 1])),
      back: time.strikes.get(m),
      set: time.sets.has(m),
    });
  }

  /** だれも持っていないボールを、始めに蹴る側。戦術ボードでは、受け取る人の側か、そのゴールへ攻める側（どちらでもなければ味方） */
  const kickingSide = (): "own" | "opp" => {
    if (state.setPiece) return state.setPiece.side === "attack" ? "own" : "opp";
    if (opener) return isOppActor(opener.who) ? "opp" : "own";
    const kick = balls.reduce((a, b) => (b.start < a.start ? b : a), balls[0]);
    if (kick?.toGoal) return kick.to.z > 0 ? "own" : "opp";
    return actors.find((a) => a.id === kick?.toId)?.side ?? "own";
  };

  const firstLine = moves
    .filter((m) => m.actor === "ball" && m.path.length >= 1)
    .sort((a, b) => absStart(moves, a) - absStart(moves, b))[0];

  return {
    actors,
    balls,
    total: time.total,
    still: time.still,
    clips,
    situation: {
      kind: state.setPiece?.kind ?? "open",
      pct: { x: dims.pitchWidthM / 100, z: dims.pitchLengthM / 100 },
      halfW: dims.pitchWidthM / 2,
      halfL: dims.pitchLengthM / 2,
      goalW: dims.goalWidthM,
      boxW: dims.paWidthM / 2,
      boxD: dims.paDepthM,
      goalH: dims.goalHeightM,
      netDepth: dims.goalNetDepthM,
      wallGap: BOARD_WALL_GAP_M,
      takerSide: kickingSide(),
    },
    holder: state.holder === null || state.holder === undefined ? null : String(state.holder),
    opener: comes,
    swaps,
    lead,
    ballRest: boardToWorld(firstLine?.path[0] ?? state.ball, dims),
  };
}
