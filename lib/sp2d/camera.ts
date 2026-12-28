/**
 * セットプレーのピッチの見せ方（specs/setpiece-touch.md §4）。
 * ピッチはいつも全体の要素で、「1m が何 px か」と「画面の真ん中に来る所」だけを変えて見せる。
 */
import type { PitchDims } from "@/lib/setPiece3d";
import type { BoardState, PitchViewMode, Point } from "@/lib/types";

/** x・y は、画面の真ん中に来る所（m。左上のコーナーが 0,0）。k は 1m の px */
export interface Cam {
  x: number;
  y: number;
  k: number;
}
export interface Size {
  w: number;
  h: number;
}
export type Range = "full" | "goal" | "pa";
/** 画面に出す範囲。wide は、全体だと丸が重なる小さい枠で、全体の代わりに開く形 */
export type Shown = Range | "wide";
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const RANGES: { id: Range; label: string }[] = [
  { id: "full", label: "全体" },
  { id: "goal", label: "ゴール前" },
  { id: "pa", label: "PA" },
];

/** 盤面の %（y は上が 100）⇔ m（左上が 0,0） */
export const toM = (p: Point, d: PitchDims): Point => ({ x: (p.x * d.pitchWidthM) / 100, y: ((100 - p.y) * d.pitchLengthM) / 100 });
export const fromM = (p: Point, d: PitchDims): Point => ({ x: (p.x * 100) / d.pitchWidthM, y: 100 - (p.y * 100) / d.pitchLengthM });

const clamp = (v: number, lo: number, hi: number): number => (hi < lo ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v)));

/** 見せるゴールが上か。蹴る側が攻める方のゴール（昔の種類のゴールキック・PK は、ボールに近い方） */
export function goalTop(st: Pick<BoardState, "ball" | "setPiece">): boolean {
  const sp = st.setPiece;
  return sp && (sp.kind === "ck" || sp.kind === "fk" || sp.kind === "throwin") ? sp.side !== "defense" : st.ball.y >= 50;
}

/** 保存してある表示範囲（pitchView）⇔ 3 つの範囲 */
export function rangeOf(view: PitchViewMode | undefined): Range {
  if (view === "paatk" || view === "padef") return "pa";
  return view === "boxatk" || view === "boxdef" || view === "half" ? "goal" : "full";
}
export function viewOf(range: Range, top: boolean): PitchViewMode {
  if (range === "full") return "full";
  if (range === "pa") return top ? "paatk" : "padef";
  return top ? "boxatk" : "boxdef";
}

/** その範囲で、画面に入れる四角（m）。reach より奥の選手は、ゴール前に入れない（小さい枠で、縮みすぎないように） */
export function rangeRect(range: Range, st: Pick<BoardState, "ball" | "slots" | "opponents" | "setPiece">, d: PitchDims, reach = d.pitchLengthM * 0.36): Rect {
  const w = d.pitchWidthM;
  const h = d.pitchLengthM;
  const behind = d.goalNetDepthM + 0.8;
  if (range === "full") return { x0: -1.6, y0: -behind, x1: w + 1.6, y1: h + behind };
  const top = goalTop(st);
  /** ゴールラインからの深さで書いて、下のゴールの時だけ裏返す */
  const deep = (p: Point) => (top ? toM(p, d).y : h - toM(p, d).y);
  const r: Rect = { x0: w / 2 - d.paWidthM / 2 - 2, x1: w / 2 + d.paWidthM / 2 + 2, y0: -behind, y1: d.paDepthM + 3.2 };
  if (range === "goal") {
    // 自陣から蹴る時は、ボールまで入れると全体と変わらないので、ゴールの前だけにする
    const ball = deep(st.ball) < h * 0.55 ? [st.ball] : [];
    /** ボールの、すぐうしろの人までは、いつも入れる */
    const until = Math.max(reach, ...ball.map((b) => deep(b) + 3));
    const near = [...st.slots.filter((s) => s.pid != null), ...(st.opponents ?? [])].filter((p) => deep(p) < until);
    for (const p of [...ball, ...near]) {
      const x = toM(p, d).x;
      r.x0 = Math.min(r.x0, x - 2.6);
      r.x1 = Math.max(r.x1, x + 2.6);
      r.y1 = Math.max(r.y1, deep(p) + 3.4);
    }
  }
  return top ? r : { ...r, y0: h - r.y1, y1: h - r.y0 };
}

/** ピッチの全部が入る縮尺 */
const wholeK = (size: Size, d: PitchDims): number => Math.min(size.w / (d.pitchWidthM + 3.2), size.h / (d.pitchLengthM + (d.goalNetDepthM + 0.8) * 2));

/** いちばん小さい丸の直径が、ピッチの幅のこの割合になる縮尺 */
const kFor = (part: number, d: PitchDims): number => DISC_MIN / (d.pitchWidthM * part);
/** 丸が、隣の人と重なり始める割合と、ほとんど重ならない割合 */
const CROWDED = 0.105;
const CLEAR = 0.08;
/** 全体を入れると、丸が重なる小さい枠か */
export const tight = (size: Size, d: PitchDims): boolean => wholeK(size, d) < kFor(CROWDED, d);

/** ボールのうしろの人の、丸の半分と名前（px） */
const FOOT_PX = 34;

/** その範囲の見せ方。wide は、丸が重ならない縮尺で、ボール（ball＝いま見ている瞬間の場所）から、攻めるゴールの方を、入るだけ見せる */
export function frame(range: Shown, st: Pick<BoardState, "ball" | "slots" | "opponents" | "setPiece">, size: Size, d: PitchDims, ball: Point = st.ball): Cam {
  const w = d.pitchWidthM;
  const h = d.pitchLengthM;
  const behind = d.goalNetDepthM + 0.8;
  if (range !== "wide") return fit(rangeRect(range, st, d, Math.min(h * 0.36, (size.h - FOOT_PX) / kFor(CLEAR, d) - behind)), size, d);
  const top = goalTop(st);
  /** ゴールラインから、ボールのすぐうしろの蹴る人までの深さ */
  const low = (top ? toM(ball, d).y : h - toM(ball, d).y) + 3;
  const k = clamp((size.h - FOOT_PX) / (low + behind), kFor(CROWDED, d), Math.min(size.w / (w + 3.2), kFor(CLEAR, d)));
  const tall = size.h / k;
  const y = Math.max(-behind, low + FOOT_PX / k - tall) + tall / 2;
  return keepIn({ k, x: w / 2, y: top ? y : h - y }, size, d);
}

/** 四角が全部入る見せ方 */
export function fit(r: Rect, size: Size, d: PitchDims): Cam {
  const k = Math.min(size.w / (r.x1 - r.x0), size.h / (r.y1 - r.y0));
  return keepIn({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, k }, size, d, r);
}

/** 縮めすぎ・広げすぎ・ピッチの外へ行きすぎ、を直す。prefer＝余った所は、この四角のゴール側に寄せる */
export function keepIn(c: Cam, size: Size, d: PitchDims, prefer?: Rect): Cam {
  const w = d.pitchWidthM;
  const h = d.pitchLengthM;
  const behind = d.goalNetDepthM + 0.8;
  const k = clamp(c.k, wholeK(size, d), 46);
  const hw = size.w / 2 / k;
  const hh = size.h / 2 / k;
  let y = c.y;
  if (prefer && hh * 2 > prefer.y1 - prefer.y0) {
    // 高さが余る時は、ゴールの裏ではなく、ピッチの中の方を多く見せる
    y = prefer.y0 < h / 2 && prefer.y1 < h ? prefer.y0 + hh : prefer.y1 > h / 2 && prefer.y0 > 0 ? prefer.y1 - hh : c.y;
  }
  return { k, x: clamp(c.x, -1.6 + hw, w + 1.6 - hw), y: clamp(y, -behind + hh, h + behind - hh) };
}

/** 画面の点（枠の左上からの px）→ 盤面の % */
export const toBoard = (px: number, py: number, c: Cam, size: Size, d: PitchDims): Point =>
  fromM({ x: c.x + (px - size.w / 2) / c.k, y: c.y + (py - size.h / 2) / c.k }, d);
/** 盤面の % → 画面の点（枠の左上からの px） */
export function toScreen(p: Point, c: Cam, size: Size, d: PitchDims): Point {
  const m = toM(p, d);
  return { x: (m.x - c.x) * c.k + size.w / 2, y: (m.y - c.y) * c.k + size.h / 2 };
}

/** 選手の丸の大きさ（px） */
const DISC_MIN = 28;
export const discPx = (k: number): number => Math.round(clamp(3.3 * k, DISC_MIN, 42));
