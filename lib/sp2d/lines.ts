/** ピッチに引く線の形（specs/setpiece-touch.md §4）。単位は m。画面にも React にも依存しない */
import type { PitchDims } from "@/lib/setPiece3d";
import type { FlowBall } from "@/lib/spFlow";
import type { Point } from "@/lib/types";

/** 走る・パス・ドリブル・シュート。線の約束（実線・破線・波線・太い線）は、これで決まる */
export type LineKind = "run" | FlowBall["kind"];
/** 矢じりの、長さと半分の幅（px） */
export const HEAD: Record<LineKind, [number, number]> = { run: [9, 4.2], pass: [11, 5], dribble: [11, 5], shot: [14, 7] };
/** 線の太さ（px） */
export const INK: Record<LineKind, number> = { run: 2, pass: 2.5, dribble: 2.5, shot: 4 };

const seg = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
export const lengthOf = (p: readonly Point[]): number => p.reduce((sum, q, i) => (i ? sum + seg(p[i - 1], q) : 0), 0);

/** 頭から at の所の点と、進む向き */
export function pointAt(path: readonly Point[], at: number): { p: Point; dx: number; dy: number } {
  let left = Math.max(0, at);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const l = seg(a, b);
    if (l > 1e-9 && (left <= l || i === path.length - 1)) {
      const u = Math.min(1, left / l);
      return { p: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }, dx: (b.x - a.x) / l, dy: (b.y - a.y) / l };
    }
    left -= l;
  }
  return { p: { ...path[path.length - 1] }, dx: 0, dy: -1 };
}

/** 頭と先を切りつめる（丸の下に、線の端がもぐらないように） */
export function trim(path: readonly Point[], head: number, tail: number): Point[] {
  const total = lengthOf(path);
  const a = Math.min(head, total * 0.45);
  const b = total - Math.min(tail, total * 0.45);
  const out: Point[] = [pointAt(path, a).p];
  let run = 0;
  for (let i = 1; i < path.length - 1; i++) {
    run += seg(path[i - 1], path[i]);
    if (run > a + 1e-6 && run < b - 1e-6) out.push({ ...path[i] });
  }
  out.push(pointAt(path, b).p);
  return out;
}

/** ドリブルの波線。端は、まっすぐに入ってまっすぐに出る */
export function wave(path: readonly Point[], amp: number, len: number): Point[] {
  const total = lengthOf(path);
  if (total < len * 1.2) return path.slice() as Point[];
  const n = Math.min(400, Math.ceil((total / len) * 10));
  return Array.from({ length: n + 1 }, (_, i) => {
    const s = (total * i) / n;
    const { p, dx, dy } = pointAt(path, s);
    const off = amp * Math.sin((s / len) * Math.PI * 2) * Math.min(1, s / (len * 0.6), (total - s) / (len * 0.8));
    return { x: p.x - dy * off, y: p.y + dx * off };
  });
}

export const dOf = (p: readonly Point[]): string => p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(2)} ${q.y.toFixed(2)}`).join("");

/** 矢じり（三角の 3 点） */
export function arrowHead(path: readonly Point[], len: number, half: number): Point[] {
  const total = lengthOf(path);
  const tip = path[path.length - 1];
  const back = pointAt(path, Math.max(0, total - len)).p;
  const l = seg(back, tip) || 1;
  const ux = (tip.x - back.x) / l;
  const uy = (tip.y - back.y) / l;
  const b = { x: tip.x - ux * len, y: tip.y - uy * len };
  return [tip, { x: b.x - uy * half, y: b.y + ux * half }, { x: b.x + uy * half, y: b.y - ux * half }];
}

/** 線 1 本ぶんの形。path は m、from・to は端にいる丸のぶんの切りつめ（px）、k は 1m の px。短すぎる線は出さない */
export function lineOf(path: readonly Point[], kind: LineKind, k: number, from: number, to: number): { whole: Point[]; body: Point[]; ink: Point[] } | null {
  if (lengthOf(path) * k < 6) return null;
  const whole = trim(path, from / k, to / k);
  const body = trim(whole, 0, (HEAD[kind][0] * 0.7) / k);
  return { whole, body, ink: kind === "dribble" ? wave(body, 3.6 / k, 14 / k) : body };
}

/** 線の端を、そこに立っている丸・置いてあるボールのぶん、どれだけ切りつめるか（px）。stand・ball・p は盤面の % */
export function endGap(p: Point, stand: readonly Point[], ball: Point | null, k: number, d: PitchDims, disc: number): number {
  const px = (q: Point) => Math.hypot(((p.x - q.x) * d.pitchWidthM * k) / 100, ((p.y - q.y) * d.pitchLengthM * k) / 100);
  return stand.some((q) => px(q) < 7) ? disc / 2 + 2 : ball && px(ball) < 7 ? 10 : 0;
}

/** 点から線までの、いちばん近い距離 */
export function distTo(path: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t));
  }
  return best;
}
