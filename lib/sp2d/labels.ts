/** 選手の呼び方と、名前・番号の札の置き場所（specs/setpiece-touch.md §4）。画面にも React にも依存しない */
import { oppIndex, type BoardState, type Point } from "@/lib/types";
import type { PitchDims } from "@/lib/setPiece3d";
import { everyone, isOwn, type Flow, type FlowBase, type Pose, type Who } from "@/lib/spFlow";
import { toM } from "./camera";
import { lengthOf, pointAt } from "./lines";

/** 「9 鈴木」「相手3」 */
export function whoName(st: Pick<BoardState, "slots" | "players" | "opponents">, who: Who | null): string {
  if (who == null) return "";
  if (typeof who !== "number") return `相手${(st.opponents ?? [])[oppIndex(who)]?.label ?? ""}`;
  const s = st.slots[who];
  const p = s?.pid ? st.players.find((x) => x.id === s.pid) : null;
  if (!p) return s?.role ?? "選手";
  const family = p.name.split(/\s+/)[0];
  return p.number != null ? `${p.number} ${family}` : family;
}

/** 「7 高橋 → 9 鈴木」 */
export function sceneWho(st: Pick<BoardState, "slots" | "players" | "opponents">, list: Flow, k: number): string {
  const b = list[k].ball;
  if (!b) return list[k].runs.map((r) => whoName(st, r.who)).join("・");
  const by = whoName(st, b.by) || "こぼれ球";
  if (b.kind === "dribble") return by;
  return `${by} → ${b.to === "goal" ? "ゴール" : b.to != null ? whoName(st, b.to as Who) : "空いた所"}`;
}

/** 名前の札が、ほかの丸・札・ボール・番号・線・ゴールに重ならない人。k は 1m の px、disc は丸の px */
export function clearNames(
  st: BoardState,
  base: FlowBase,
  pose: Pose,
  k: number,
  disc: number,
  d: PitchDims,
  first: (Who | null)[],
  numbers: readonly (Point | null)[],
  lines: readonly (readonly Point[])[]
): Set<Who> {
  const px = (p: Point) => ({ x: (p.x * d.pitchWidthM * k) / 100, y: ((100 - p.y) * d.pitchLengthM * k) / 100 });
  const all = everyone(base).map((who) => ({ who, at: px(pose.at(who) ?? { x: 0, y: 0 }) }));
  /** よける丸：中心と半径。who の札だけは、その人の丸・その人が持っているボールをよけない */
  const round: { who: Who | null; x: number; y: number; r: number }[] = [
    ...all.map((a) => ({ who: a.who, ...a.at, r: disc / 2 })),
    { who: pose.holder, ...px(pose.ball), r: 8 },
    ...numbers.flatMap((p) => (p ? [{ who: null, ...px(p), r: 10 }] : [])),
  ];
  // 線は、4px おきの点で見る
  const dots = lines.flatMap((path) => {
    const m = path.map(px);
    const total = lengthOf(m);
    return Array.from({ length: Math.ceil(total / 4) + 1 }, (_, i) => pointAt(m, Math.min(total, i * 4)).p);
  });
  const out = new Set<Who>();
  const wide = (d.goalWidthM / 2) * k + 2;
  const mid = (d.pitchWidthM * k) / 2;
  const long = d.pitchLengthM * k;
  const net = d.goalNetDepthM * k + 2;
  /** 置いた札と、ゴール 2 つ（枠と網の上の字は読めない） */
  const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [-net, long].map((y) => ({ x0: mid - wide, x1: mid + wide, y0: y, y1: y + net }));
  const rank = (w: Who) => (first.includes(w) ? 0 : 1);
  for (const { who, at } of all.filter((a) => isOwn(a.who)).sort((a, b) => rank(a.who) - rank(b.who))) {
    const name = whoName(st, who).split(" ").pop() ?? "";
    const w = name.length * 12.5 + 2;
    const y = at.y + disc / 2 + 2;
    const b = { x0: at.x - w / 2, x1: at.x + w / 2, y0: y, y1: y + 14 };
    if (round.some((o) => o.who !== who && Math.hypot(o.x - Math.max(b.x0, Math.min(o.x, b.x1)), o.y - Math.max(b.y0, Math.min(o.y, b.y1))) < o.r)) continue;
    if (boxes.some((o) => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0)) continue;
    if (dots.some((p) => p.x > b.x0 - 1 && p.x < b.x1 + 1 && p.y > b.y0 && p.y < b.y1)) continue;
    out.add(who);
    boxes.push(b);
  }
  return out;
}

/** 番号の丸を置く所（盤面の %）。線の真ん中から順に、丸（選手・ボール・ほかの番号）に隠れない所を探す。短い線は、わきへよける */
export function numberAt(path: readonly Point[], k: number, d: PitchDims, disc: number, taken: readonly Point[]): Point {
  const m = path.map((p) => toM(p, d));
  const total = lengthOf(m);
  const off = total * k < 74 ? 17 / k : 0;
  const others = taken.map((p) => toM(p, d));
  const need = disc / 2 + 11;
  let best = { x: 0, y: 0 };
  let room = -1;
  for (const u of [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8]) {
    const { p, dx, dy } = pointAt(m, total * u);
    for (const side of off ? [1, -1] : [0]) {
      const q = { x: p.x - dy * off * side, y: p.y + dx * off * side };
      const free = Math.min(need, ...others.map((o) => Math.hypot(o.x - q.x, o.y - q.y) * k));
      if (free > room + 0.5) {
        best = q;
        room = free;
      }
    }
    if (room >= need) break;
  }
  return { x: (best.x * 100) / d.pitchWidthM, y: 100 - (best.y * 100) / d.pitchLengthM };
}

/** 流れの番号の全部（ボールのプレーの順） */
export function numbersOf(flow: Flow, k: number, d: PitchDims, disc: number, stand: readonly Point[]): (Point | null)[] {
  const taken = [...stand];
  return flow.map((sc) => {
    const path = sc.ball?.path ?? sc.runs[0]?.path;
    if (!path) return null;
    const at = numberAt(path, k, d, disc, taken);
    taken.push(at);
    return at;
  });
}
