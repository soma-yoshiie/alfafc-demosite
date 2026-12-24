/**
 * 盤面の時刻と、3D で見る時刻の対応（specs/sp3d-models.md §10-2）。three にも画面にも依存しない。
 *
 * 盤面の動きの時間は「線の長さ ÷ 22%/秒」で付く。記号を動かす 2D ではちょうどよいが、実寸にすると
 * 10m を 0.6 秒で走ることになる。3D では、走る・飛ぶのに無理のない時間になるまで、その間だけ時計を
 * 遅く進める。盤面のデータと 2D の再生は変えない。動きどうしの前後も入れ替わらない。
 */
import { absStart, durFromPath } from "../animation";
import { trajectoryApexM, worldPathLengthM, type PitchDims } from "../setPiece3d";
import { moveKind, moveTrajectory, type BallTrajectory, type Move } from "../types";

/** 走る速さの上限（m/s）と、出だし・止まりの加速（m/s²） */
const TOP_SPEED = 7.8;
const ACCEL = 6;
const GRAVITY = 9.8;
/** 走ってきた人が、すぐ蹴るときの踏み込みに要る時間（秒） */
const SET_UP_S = 0.5;

export interface ViewTimeline {
  /** 盤面の長さ・3D の長さ（秒） */
  boardTotal: number;
  total: number;
  toView: (t: number) => number;
  toBoard: (v: number) => number;
  /** 盤面の時刻 t で、盤面の 1 秒が 3D の何秒にあたるか（1 以上） */
  slope: (t: number) => number;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 止まった所から止まる所まで、その距離を走るのに要る時間 */
export function runSeconds(distM: number): number {
  const ramp = (TOP_SPEED * TOP_SPEED) / ACCEL;
  return distM <= ramp ? 2 * Math.sqrt(distM / ACCEL) : distM / TOP_SPEED + TOP_SPEED / ACCEL;
}

/** 蹴ったボールが、その距離を飛ぶ・転がるのに要る時間。浮き球は、高さと重力から決まる */
export function flightSeconds(trajectory: BallTrajectory, shot: boolean, distM: number): number {
  if (trajectory === "lofted") {
    return Math.max(2 * Math.sqrt((2 * trajectoryApexM(trajectory, distM)) / GRAVITY), distM / 30);
  }
  const speed =
    trajectory === "driven"
      ? clamp((shot ? 18 : 14) + 0.4 * distM, shot ? 20 : 15, shot ? 29 : 27)
      : clamp((shot ? 14 : 9) + 0.3 * distM, shot ? 16 : 10, shot ? 23 : 18);
  return Math.max(0.35, distM / speed);
}

const isKick = (m: Move): boolean => m.actor === "ball" && moveKind(m) !== "dribble";

/** 盤面の動き 1 つに、3D で要る時間 */
export function naturalSeconds(m: Move, moves: Move[], dims: PitchDims): number {
  let dist = worldPathLengthM(m.path, dims);
  if (m.actor === "ball") {
    const kind = moveKind(m);
    if (kind === "pass" || kind === "shot") return flightSeconds(moveTrajectory(m), kind === "shot", dist);
  }
  const start = absStart(moves, m);
  const end = start + m.dur;
  let setUp = 0;
  let got: { t: number; to: Move["to"]; at: Move["path"][number] } | null = null;
  for (const b of moves) {
    if (!isKick(b) || b.path.length < 2) continue;
    const s = absStart(moves, b);
    if (s < start + 0.1 && (!got || s > got.t)) got = { t: s, to: b.to, at: b.path[b.path.length - 1] };
  }
  if (got && got.to === m.actor) {
    // 少し離れた所で受けたなら、そこから走り出す
    dist = Math.max(dist, worldPathLengthM([got.at, m.path[m.path.length - 1]], dims));
    if (moves.some((b) => isKick(b) && Math.abs(absStart(moves, b) - end) < SET_UP_S)) setUp = SET_UP_S;
  }
  // 「速く・ゆっくり」を選んだぶんは、3D でも少し残す
  const chosen = clamp(Math.sqrt(m.dur / durFromPath(m.path)), 0.88, 1.8);
  return runSeconds(dist) * chosen + setUp;
}

export function buildTimeline(moves: Move[], boardTotal: number, dims: PitchDims): ViewTimeline {
  const spans = moves
    .filter((m) => m.path.length >= 2 && m.dur > 0)
    .map((m) => {
      const start = absStart(moves, m);
      return { start, end: start + m.dur, rate: naturalSeconds(m, moves, dims) / m.dur };
    });
  const marks = [0, boardTotal];
  for (const s of spans) marks.push(s.start, s.end);
  const board = [...new Set(marks.map((t) => clamp(t, 0, boardTotal)))].sort((a, b) => a - b);
  const view = [0];
  const rate: number[] = [];
  for (let i = 0; i + 1 < board.length; i++) {
    const mid = (board[i] + board[i + 1]) / 2;
    let k = 1;
    for (const s of spans) if (s.start <= mid && mid < s.end) k = Math.max(k, s.rate);
    rate.push(k);
    view.push(view[i] + (board[i + 1] - board[i]) * k);
  }
  const n = rate.length;
  const find = (at: number[], v: number): number => {
    let i = 0;
    while (i + 1 < n && v >= at[i + 1]) i++;
    return i;
  };
  return {
    boardTotal,
    total: view[n] ?? 0,
    toView: (t) => {
      const u = clamp(t, 0, boardTotal);
      const i = find(board, u);
      return n ? view[i] + (u - board[i]) * rate[i] : 0;
    },
    toBoard: (v) => {
      const u = clamp(v, 0, view[n] ?? 0);
      const i = find(view, u);
      return n ? Math.min(boardTotal, board[i] + (u - view[i]) / rate[i]) : 0;
    },
    slope: (t) => (n ? rate[find(board, clamp(t, 0, boardTotal))] : 1),
  };
}
