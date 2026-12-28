/**
 * セットプレーの絵（画像・GIF・動画・印刷・一覧の見本）。画面（components/setpiece/）と同じ寸法・線・丸で描く（specs/setpiece-touch.md §4-1）。
 * 横 400px の画面に並べるつもりで大きさを決め、書き出す大きさに合わせて拡大する。
 */
import { animTotal, stepAtTime, stepStartTime } from "../animation";
import { drawMarks } from "../renderFrame";
import type { PitchDims } from "../setPiece3d";
import { dimsOf, everyone, isOwn, readFlow, sceneName, writeFlow, type Written } from "../spFlow";
import { oppIndex, type Actor, type BoardState, type Point, type SetPieceKind } from "../types";
import { makeTrack, trackPos } from "./ballPos";
import { discPx, fit, rangeOf, rangeRect, toM, toScreen, type Cam, type Size } from "./camera";
import { clearNames, numbersOf, sceneWho } from "./labels";
import { arrowHead, endGap, HEAD, INK, lineOf, type LineKind } from "./lines";

/** 考える時の横の大きさ（px） */
const W = 400;
const C = { ink: "#1d1f24", mut: "#6b7280", rule: "#e3e6ea", grass: "#15803d", white: "#ffffff", opp: "#a03040" };
const KIND: Record<SetPieceKind, string> = { ck: "CK", fk: "FK", gk: "ゴールキック", throwin: "スローイン", pk: "PK" };

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
type Ctx = CanvasRenderingContext2D;

/** 数字とアルファベットはアプリの書体、日本語は端末の書体（Web フォントは、画面に出した字しか読み込まれていない） */
let family = "";
function font(px: number, weight: 400 | 700): string {
  if (!family) family = `${getComputedStyle(document.body).fontFamily.split(",")[0]}, "Hiragino Sans", "Yu Gothic UI", Meiryo, sans-serif`;
  return `${weight} ${px}px ${family}`;
}
/** y は、字の高さの真ん中。書いた幅を返す */
function say(ctx: Ctx, text: string, x: number, y: number, px: number, weight: 400 | 700, color: string, align: CanvasTextAlign = "left", max = Infinity): number {
  ctx.font = font(px, weight);
  let t = text;
  while (t.length > 1 && ctx.measureText(t).width > max) t = `${t.slice(0, t.endsWith("…") ? -2 : -1)}…`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(t, x, y + px * 0.36);
  return ctx.measureText(t).width;
}
function dot(ctx: Ctx, p: Point, r: number, color: string): void {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}
function trace(ctx: Ctx, pts: readonly Point[]): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
}

/** 1 つの文書の、描くのに要る物の全部 */
interface Scene {
  st: BoardState;
  d: PitchDims;
  w: Written;
  cam: Cam;
  size: Size;
  disc: number;
  /** 番号の丸を置く所（盤面の %） */
  numbers: (Point | null)[];
  carry: Point;
  /** 盤面の % → px */
  px: (p: Point) => Point;
}

/** 動きの通る所が、全部入る見せ方にする */
function sceneOf(st: BoardState): Scene {
  const d = dimsOf(st);
  const w = writeFlow(readFlow(st), st);
  const full = rangeOf(st.pitchView) === "full";
  const r = rangeRect(full ? "full" : "goal", st, d);
  if (!full) {
    const behind = d.goalNetDepthM + 0.8;
    for (const p of w.flow.flatMap((sc) => [...(sc.ball?.path ?? []), ...sc.runs.flatMap((x) => x.path)])) {
      const m = toM(p, d);
      r.x0 = Math.max(-1.6, Math.min(r.x0, m.x - 2.6));
      r.x1 = Math.min(d.pitchWidthM + 1.6, Math.max(r.x1, m.x + 2.6));
      r.y0 = Math.max(-behind, Math.min(r.y0, m.y - 2.6));
      r.y1 = Math.min(d.pitchLengthM + behind, Math.max(r.y1, m.y + 2.6));
    }
  }
  const size = { w: W, h: Math.round(W * clamp((r.y1 - r.y0) / (r.x1 - r.x0), 0.66, 1.5)) };
  const cam = fit(r, size, d);
  const disc = discPx(cam.k);
  const stand = everyone(st).flatMap((x) => w.poses[0].at(x) ?? []);
  return {
    st,
    d,
    w,
    cam,
    size,
    disc,
    numbers: numbersOf(w.flow, cam.k, d, disc, stand),
    // 持っている選手の、右上（画面の SpField と同じ所）
    carry: { x: ((disc * 0.275 + 5.5) * 100) / (d.pitchWidthM * cam.k), y: ((disc * 0.375 + 6.5) * 100) / (d.pitchLengthM * cam.k) },
    px: (p) => toScreen(p, cam, size, d),
  };
}

/** ピッチの線とゴール */
function drawPitch(ctx: Ctx, s: Scene): void {
  const { d, cam, size, st } = s;
  ctx.fillStyle = C.grass;
  ctx.fillRect(0, 0, size.w, size.h);
  const w = d.pitchWidthM;
  const h = d.pitchLengthM;
  const c = w / 2;
  const X = (x: number) => (x - cam.x) * cam.k + size.w / 2;
  const Y = (y: number) => (y - cam.y) * cam.k + size.h / 2;
  const line = (pts: [number, number][]) => {
    trace(ctx, pts.map(([x, y]) => ({ x: X(x), y: Y(y) })));
    ctx.stroke();
  };
  const arc = (x: number, y: number, r: number, a: number, b: number) => {
    ctx.beginPath();
    ctx.arc(X(x), Y(y), r * cam.k, a, b);
    ctx.stroke();
  };
  const spot = (y: number) => dot(ctx, { x: X(c), y: Y(y) }, Math.max(1.6, 0.28 * cam.k), C.white);
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  ctx.strokeStyle = C.white;
  ctx.lineWidth = 1.5;
  line([[0, 0], [w, 0], [w, h], [0, h], [0, 0], [w, 0]]);
  line([[0, h / 2], [w, h / 2]]);
  arc(c, h / 2, d.centerCircleRM, 0, Math.PI * 2);
  spot(h / 2);
  const bow = Math.asin(Math.min(1, (d.paDepthM - d.pkSpotM) / d.centerCircleRM));
  for (const flip of [false, true]) {
    const y = (v: number) => (flip ? h - v : v);
    for (const [wide, deep] of [[d.paWidthM, d.paDepthM], [d.gaWidthM, d.gaDepthM]]) {
      line([[c - wide / 2, y(0)], [c - wide / 2, y(deep)], [c + wide / 2, y(deep)], [c + wide / 2, y(0)]]);
    }
    arc(c, y(d.pkSpotM), d.centerCircleRM, flip ? Math.PI + bow : bow, flip ? 2 * Math.PI - bow : Math.PI - bow);
    spot(y(d.pkSpotM));
    const g = d.goalWidthM / 2;
    const net = -d.goalNetDepthM;
    ctx.strokeStyle = "rgba(255,255,255,0.4)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) line([[c - g + (i * d.goalWidthM) / 8, y(0)], [c - g + (i * d.goalWidthM) / 8, y(net)]]);
    line([[c - g, y(net / 2)], [c + g, y(net / 2)]]);
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 3;
    line([[c - g, y(0)], [c - g, y(net)], [c + g, y(net)], [c + g, y(0)]]);
    ctx.lineWidth = 1.5;
  }
  const q = Math.PI / 2;
  arc(0, 0, d.cornerArcRM, 0, q);
  arc(w, 0, d.cornerArcRM, q, 2 * q);
  arc(w, h, d.cornerArcRM, 2 * q, 3 * q);
  arc(0, h, d.cornerArcRM, 3 * q, 4 * q);

  // 5レーン・エリア名（画面の GuideLayer と同じ割り付け）
  const { lanes, zones } = st.guides ?? {};
  const at = (x: number, y: number) => s.px({ x, y });
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4.4]);
  if (lanes) {
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    for (const x of [20, 60]) ctx.fillRect(at(x, 0).x, at(0, 100).y, at(x + 20, 0).x - at(x, 0).x, at(0, 0).y - at(0, 100).y);
    for (const x of [20, 40, 60, 80]) line([[(x * w) / 100, 0], [(x * w) / 100, h]]);
  }
  if (zones) for (const y of [h / 3, (h * 2) / 3]) line([[0, y], [w, y]]);
  ctx.setLineDash([]);
  if (zones) {
    ctx.fillStyle = "rgba(255,255,255,0.06)";
    ctx.fillRect(at(30, 88).x, at(30, 88).y, at(70, 74).x - at(30, 88).x, at(70, 74).y - at(30, 88).y);
    const soft = "rgba(255,255,255,0.7)";
    ["ディフェンディングサード", "ミドルサード", "アタッキングサード"].forEach((t, i) => say(ctx, t, Math.max(8, at(3, 0).x), at(0, (100 * (i + 0.5)) / 3).y, 12, 700, soft));
    say(ctx, "バイタルエリア", at(50, 81).x, at(50, 81).y, 12, 700, soft, "center");
  }
}

/** ペンの線と図形 */
function drawPen(ctx: Ctx, s: Scene, shown: (step: number | undefined) => boolean, at: (a: Actor) => Point): void {
  const fw = s.d.pitchWidthM * s.cam.k;
  const fh = s.d.pitchLengthM * s.cam.k;
  drawMarks(ctx, s.st, shown, {
    x: (v) => s.px({ x: v, y: 0 }).x,
    y: (v) => s.px({ x: 0, y: v }).y,
    w: (v) => (v / 100) * fw,
    h: (v) => (v / 100) * fh,
    line: (v) => v * 3.67,
    s: (v) => v * 0.87,
    at,
  });
}

/** 流れの線と番号。focus の場面だけを濃く（null なら全部） */
function drawFlow(ctx: Ctx, s: Scene, stand: readonly Point[], ball: Point | null, focus: number | null): void {
  const { d, cam, disc, w } = s;
  const k = cam.k;
  const M = (p: Point): Point => ({ x: (p.x - cam.x) * k + s.size.w / 2, y: (p.y - cam.y) * k + s.size.h / 2 });
  const draw = (path: readonly Point[], kind: LineKind, opp: boolean, dim: boolean) => {
    const from = endGap(path[0], stand, ball, k, d, disc);
    const m = path.map((p) => toM(p, d));
    const line = lineOf(m, kind, k, from, endGap(path[path.length - 1], stand, ball, k, d, disc));
    if (!line) return;
    ctx.globalAlpha = dim ? 0.36 : opp ? 0.75 : 1;
    ctx.strokeStyle = C.white;
    ctx.lineWidth = opp ? 1.5 : INK[kind];
    ctx.lineCap = kind === "pass" ? "butt" : "round";
    ctx.lineJoin = "round";
    ctx.setLineDash(kind === "pass" ? [8, 6] : []);
    trace(ctx, line.ink.map(M));
    ctx.stroke();
    ctx.setLineDash([]);
    const [len, half] = HEAD[kind];
    trace(ctx, arrowHead(line.whole, len / k, half / k).map(M));
    ctx.fillStyle = C.white;
    ctx.fill();
    if (from === 0 && (kind === "run" || kind === "dribble")) dot(ctx, M(m[0]), 3, C.white);
    ctx.globalAlpha = 1;
  };
  w.flow.forEach((sc, i) => {
    const dim = focus != null && focus !== i;
    for (const r of sc.runs) draw(r.path, "run", !isOwn(r.who), dim);
    if (sc.ball) draw(sc.ball.path, sc.ball.kind, sc.ball.by != null && !isOwn(sc.ball.by), dim);
  });
  s.numbers.forEach((p, i) => {
    if (!p) return;
    ctx.globalAlpha = focus != null && focus !== i ? 0.4 : 1;
    badge(ctx, s.px(p), i, C.white, C.ink);
    ctx.globalAlpha = 1;
  });
}
/** 場面の番号の丸 */
function badge(ctx: Ctx, p: Point, i: number, fill: string, ink: string): void {
  dot(ctx, p, 10, fill);
  say(ctx, String(i + 1), p.x, p.y, 12, 700, ink, "center");
}

/** 選手とボール */
function drawTokens(ctx: Ctx, s: Scene, at: (a: Actor) => Point, names: Set<Actor> | null): void {
  const { st, disc, cam } = s;
  const text = clamp(disc * 0.44, 14, 17);
  const token = (p: Point, edge: string, fill: string, ink: string, label: string) => {
    dot(ctx, p, disc / 2, edge);
    dot(ctx, p, disc / 2 - 2, fill);
    say(ctx, label, p.x, p.y, text, 700, ink, "center");
  };
  const who = everyone(st);
  for (const a of who) if (!isOwn(a)) token(s.px(at(a)), C.white, C.opp, C.white, (st.opponents ?? [])[oppIndex(a)].label);
  for (const a of who) {
    if (typeof a !== "number") continue;
    const p = s.px(at(a));
    const player = st.players.find((x) => x.id === st.slots[a].pid);
    token(p, C.ink, C.white, C.ink, String(player?.number ?? st.slots[a].role));
    if (names?.has(a) && player) {
      const name = player.name.split(/\s+/)[0];
      const half = name.length * 6 + 4;
      const at: Point = { x: clamp(p.x, half, W - half), y: p.y + disc / 2 + 8 };
      // 下を通る白い線に、字がまぎれないように（画面の .spname と同じ）
      for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) say(ctx, name, at.x + x, at.y + y, 12, 700, C.grass, "center");
      say(ctx, name, at.x, at.y, 12, 700, C.white, "center");
    }
  }
  const b = s.px(at("ball"));
  const r = clamp(1.5 * cam.k, 15, 20) / 2;
  dot(ctx, b, r, C.ink);
  dot(ctx, b, r - 1.5, C.white);
  dot(ctx, b, r * 0.32, C.ink);
}

/** 「CK　攻撃」 */
export const spTitle = (st: Pick<BoardState, "setPiece">): string => (st.setPiece ? `${KIND[st.setPiece.kind]}　${st.setPiece.side === "attack" ? "攻撃" : "守備"}` : "");
/** 場面の 1 行：番号・名前・だれから だれへ */
function sceneRow(ctx: Ctx, s: Scene, k: number, y: number): void {
  badge(ctx, { x: 26, y }, k, C.ink, C.white);
  const at = 44 + say(ctx, sceneName(s.st, s.w.flow, k), 44, y, 14, 700, C.ink) + 10;
  say(ctx, sceneWho(s.st, s.w.flow, k), at, y, 14, 400, C.mut, "left", W - 16 - at);
}
function brand(ctx: Ctx, y: number): void {
  say(ctx, "ALFA FOOTBALL", W - 16, y, 12, 700, C.mut, "right");
}

/** 画像 1 枚：始めの形に、動きの全部を重ね、下に場面を順に並べる */
export function spPicture(st: BoardState): string {
  const s = sceneOf(st);
  const n = s.w.flow.length;
  const top = 60;
  const row = 30;
  const h = top + s.size.h + (n ? 12 + n * row + 8 : 0);
  const canvas = document.createElement("canvas");
  const scale = 3;
  canvas.width = W * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d") as Ctx;
  ctx.scale(scale, scale);
  ctx.fillStyle = C.white;
  ctx.fillRect(0, 0, W, h);
  say(ctx, spTitle(st), 16, 22, 17, 700, C.ink);
  say(ctx, st.teamName ?? "マイチーム", 16, 44, 12, 400, C.mut, "left", 240);
  brand(ctx, 22);

  const start = s.w.poses[0];
  const track = makeTrack(s.w, 0);
  const at = (a: Actor) => trackPos(a, -1e3, track, st, s.carry);
  const lines = s.w.flow.flatMap((sc) => [...(sc.ball ? [sc.ball.path] : []), ...sc.runs.map((r) => r.path)]);
  const names = clearNames(st, st, start, s.cam.k, s.disc, s.d, [start.holder], s.numbers, lines);
  ctx.save();
  ctx.translate(0, top);
  ctx.beginPath();
  ctx.rect(0, 0, s.size.w, s.size.h);
  ctx.clip();
  drawPitch(ctx, s);
  drawPen(ctx, s, () => true, at);
  drawFlow(ctx, s, everyone(st).flatMap((x) => start.at(x) ?? []), start.dead || start.holder == null ? start.ball : null, null);
  drawTokens(ctx, s, at, names);
  ctx.restore();
  s.w.flow.forEach((_, k) => sceneRow(ctx, s, k, top + s.size.h + 12 + row * (k + 0.5)));
  return canvas.toDataURL("image/png");
}

/** 動く絵。時刻 t（秒）の 1 コマを描く */
export interface Movie {
  w: number;
  h: number;
  total: number;
  draw: (ctx: Ctx, t: number) => void;
}

/** width は、書き出す横の px。bare は、ピッチだけ（印刷の、場面ごとの絵） */
export function spMovie(st: BoardState, width: number, bare = false): Movie {
  const s = sceneOf(st);
  const scale = width / W;
  const top = bare ? 0 : 40;
  const foot = bare || !s.w.flow.length ? 0 : 40;
  const h = top + s.size.h + foot;
  const track = makeTrack(s.w, 0);
  const { flow, poses, moves, stepCount } = s.w;
  return {
    w: width,
    // 動画は、奇数の大きさだと書き出せないことがある
    h: Math.round((h * scale) / 2) * 2,
    total: animTotal(moves, stepCount),
    draw: (ctx, t) => {
      const cur = Math.min(stepAtTime(moves, t, stepCount), Math.max(0, flow.length - 1));
      const pose = poses[Math.min(cur, poses.length - 1)];
      const at = (a: Actor) => trackPos(a, t, track, st, s.carry);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = C.white;
      ctx.fillRect(0, 0, W, h + 1);
      if (!bare) {
        say(ctx, spTitle(st), 16, top / 2, 14, 700, C.ink);
        brand(ctx, top / 2);
      }
      ctx.save();
      ctx.translate(0, top);
      ctx.beginPath();
      ctx.rect(0, 0, s.size.w, s.size.h);
      ctx.clip();
      drawPitch(ctx, s);
      drawPen(ctx, s, (step) => step == null || step === cur, at);
      if (flow.length) drawFlow(ctx, s, everyone(st).flatMap((x) => pose.at(x) ?? []), pose.dead || pose.holder == null ? pose.ball : null, cur);
      drawTokens(ctx, s, at, null);
      ctx.restore();
      if (foot) sceneRow(ctx, s, cur, top + s.size.h + foot / 2);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    },
  };
}

/** 印刷用に、場面を 1 枚ずつ（それぞれの場面が始まる瞬間）。見出しは「1 CK　7 小林 → 6 高橋」 */
export function spScenes(st: BoardState): { title: string; png: string }[] {
  const { flow, moves } = writeFlow(readFlow(st), st);
  const movie = spMovie(st, 800, true);
  const canvas = document.createElement("canvas");
  canvas.width = movie.w;
  canvas.height = movie.h;
  const ctx = canvas.getContext("2d") as Ctx;
  return flow.map((_, k) => {
    movie.draw(ctx, stepStartTime(moves, k));
    return { title: `${k + 1} ${sceneName(st, flow, k)}　${sceneWho(st, flow, k)}`, png: canvas.toDataURL("image/png") };
  });
}
