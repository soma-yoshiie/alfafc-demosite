// セットプレーデザインの「基本配置」を種別×攻守×人数（×位置）から作る生成関数。
// setpiece-redesign §1・§3。検証（Nodeから直接呼ぶ・tscで一時出力する等）をしやすくする
// ため、型以外のimportを持たない純粋関数のモジュールにする（lib/setPiecePresets.ts等の
// 他モジュールには依存しない＝旧プリセットの座標が必要な箇所はこのファイル内に複製して持つ）。

import type { Point, PitchViewMode, Position } from "./types";

/** このモジュールが生成を担当する種別（ゴールキック・PKは対象外＝setpiece-redesign §1） */
export type LayoutKind = "ck" | "fk" | "throwin";

/** 種類の並び（配置の段の切り替え） */
export const LAYOUT_KIND_ORDER: LayoutKind[] = ["ck", "fk", "throwin"];

/** 文字列がLayoutKind（ck/fk/throwin）かどうかを判定して絞り込む。旧種別
 * （gk/pk）や未設定はnull（種別チップがどれも選択されない状態として扱う） */
export function toLayoutKind(k: string | undefined | null): LayoutKind | null {
  return k === "ck" || k === "fk" || k === "throwin" ? k : null;
}

export interface SetPieceLayoutInput {
  kind: LayoutKind;
  side: "attack" | "defense";
  format: 8 | 11;
  /** キック/スローの起点（§3-2の生成規則で使用）。FK・スローインのみ使用。
   * 未指定時はDEFAULT_ORIGINへフォールバックする（CKでは無視） */
  origin?: Point;
}

/**
 * 「新規作成」「種別チップ」から位置を選ぶモードへ入るための依頼（setpiece-redesign
 * §3-1・§7）。位置が決まったら action:"new" は newSetPiece、"apply" は
 * applySetPieceLayout を呼ぶ（Header.tsx / SetPieceBoard.tsx / setpiece/ で共有する型）
 */
export interface PlacingRequest {
  kind: "fk" | "throwin";
  side: "attack" | "defense";
  format: 8 | 11;
  action: "new" | "apply";
}

export interface SetPieceLayout {
  ball: Point;
  view: PitchViewMode;
  slots: { x: number; y: number; role: Position }[];
  opps: { x: number; y: number }[];
}

/** 新規文書の既定入力（CK・攻撃・8人制） */
export const DEFAULT_SETPIECE_LAYOUT_INPUT: SetPieceLayoutInput = {
  kind: "ck",
  side: "attack",
  format: 8,
};

interface LayoutRecord {
  ball: Point;
  view: PitchViewMode;
  slots: { x: number; y: number; role: Position }[];
  opps: { x: number; y: number }[];
}

type BySideFormat = Record<"attack" | "defense", Record<8 | 11, LayoutRecord>>;

/* ------------------------------------------------------------------ */
/* CK（コーナーキック）: 既存プリセット ck-near-attack（攻撃）・ck-zone-defense（守備）と
   各-11の座標だけを複製する（ゾーンの網掛け・「ニア」「キッカー」等の図形・メモは付けない）。
   origin は右コーナー固定（左は既存の「左右反転」で作る＝setpiece-redesign §1） */
/* ------------------------------------------------------------------ */
const CK_LAYOUTS: BySideFormat = {
  attack: {
    8: {
      ball: { x: 99, y: 99 },
      view: "boxatk",
      slots: [
        { role: "RW", x: 97, y: 96 },
        { role: "CM", x: 85, y: 88 },
        { role: "ST", x: 60, y: 95 },
        { role: "CF", x: 55, y: 90 },
        { role: "LW", x: 40, y: 93 },
        { role: "AM", x: 50, y: 86 },
        { role: "DM", x: 50, y: 76 },
        { role: "GK", x: 50, y: 42 },
      ],
      opps: [
        { x: 50, y: 98 },
        { x: 58, y: 96 },
        { x: 42, y: 96 },
        { x: 61, y: 93 },
        { x: 56, y: 88 },
        { x: 39, y: 91 },
        { x: 49, y: 84 },
        { x: 50, y: 78 },
      ],
    },
    11: {
      ball: { x: 99, y: 99 },
      view: "boxatk",
      slots: [
        { role: "RW", x: 97, y: 96 },
        { role: "CM", x: 85, y: 89 },
        { role: "RM", x: 78, y: 83 },
        { role: "ST", x: 60, y: 95 },
        { role: "LW", x: 40, y: 93 },
        { role: "AM", x: 50, y: 87 },
        { role: "CF", x: 50, y: 91 },
        { role: "DM", x: 50, y: 77 },
        { role: "CB", x: 60, y: 62 },
        { role: "CB", x: 40, y: 62 },
        { role: "GK", x: 50, y: 40 },
      ],
      opps: [
        { x: 50, y: 98 },
        { x: 58, y: 96 },
        { x: 42, y: 96 },
        { x: 61, y: 93 },
        { x: 53, y: 90 },
        { x: 56, y: 87 },
        { x: 39, y: 91 },
        { x: 49, y: 84 },
        { x: 50, y: 79 },
        { x: 60, y: 67 },
        { x: 40, y: 67 },
      ],
    },
  },
  defense: {
    8: {
      ball: { x: 99, y: 1 },
      view: "boxdef",
      slots: [
        { role: "CB", x: 58, y: 4 },
        { role: "CB", x: 50, y: 6 },
        { role: "LB", x: 44, y: 5 },
        { role: "RB", x: 62, y: 6 },
        { role: "DM", x: 46, y: 14 },
        { role: "CM", x: 54, y: 14 },
        { role: "RM", x: 87, y: 11 },
        { role: "GK", x: 50, y: 2 },
      ],
      opps: [
        { x: 97, y: 3 },
        { x: 85, y: 10 },
        { x: 60, y: 5 },
        { x: 55, y: 9 },
        { x: 40, y: 6 },
        { x: 50, y: 13 },
        { x: 50, y: 22 },
        { x: 50, y: 58 },
      ],
    },
    11: {
      ball: { x: 99, y: 1 },
      view: "boxdef",
      slots: [
        { role: "CB", x: 58, y: 4 },
        { role: "CB", x: 50, y: 6 },
        { role: "LB", x: 44, y: 5 },
        { role: "RB", x: 62, y: 6 },
        { role: "DM", x: 46, y: 13 },
        { role: "CM", x: 54, y: 13 },
        { role: "LM", x: 38, y: 11 },
        { role: "RM", x: 62, y: 7 },
        { role: "AM", x: 33, y: 8 },
        { role: "RWB", x: 88, y: 12 },
        { role: "GK", x: 50, y: 2 },
      ],
      opps: [
        { x: 97, y: 3 },
        { x: 85, y: 10 },
        { x: 80, y: 15 },
        { x: 60, y: 5 },
        { x: 40, y: 6 },
        { x: 50, y: 9 },
        { x: 53, y: 7 },
        { x: 50, y: 16 },
        { x: 60, y: 38 },
        { x: 40, y: 38 },
        { x: 50, y: 60 },
      ],
    },
  },
};

/* ------------------------------------------------------------------ */
/* 並びの作り方（setpiece-touch.md §10-1。setpiece-redesign §3-2 の考え方を、実寸のピッチに直した）     */
/* ------------------------------------------------------------------ */
/* 実寸（m）で置いて、最後に盤面の % へ直す。攻撃＝蹴る側を味方、守備＝同じ形を上下反転して味方と相手を
   入れ替える。2 段：
   (1) 行のテンプレート：ゴール前の列・こぼれ球の列・後方の列を、読める間隔で置く。
   (2) 近すぎる点を離す：ボール・壁・キッカーなど動かせない点の近くに来た点だけを、いちばん近い空きへ動かす。 */

interface Dims {
  w: number;
  h: number;
  /** ペナルティエリアの横（半分）と深さ・ゴールの横（半分） */
  paHalf: number;
  paDeep: number;
  goalHalf: number;
}
/** lib/setPiece3d.ts の getPitchDims と同じ寸法（このファイルは、ほかを読み込まない） */
const DIMS: Record<8 | 11, Dims> = {
  8: { w: 50, h: 68, paHalf: 14.5, paDeep: 12, goalHalf: 2.5 },
  11: { w: 68, h: 105, paHalf: 20.16, paDeep: 16.5, goalHalf: 3.66 },
};

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type Team = "own" | "opp";
/** 置く点（m。x は左から、y は「守るゴールから」の深さ＝0 がゴールライン） */
interface Tok {
  x: number;
  y: number;
  team: Team;
  role: Position;
  /** 動かさない点（ボールの近くの決まりごと：壁・蹴る人） */
  fixed?: boolean;
  /** 壁の一員（壁どうしは肩を並べる） */
  wall?: boolean;
  /** 線の上に立つ点（スローワー・コーナーを蹴る人・ゴールのポスト番） */
  edge?: boolean;
}

/** 点どうしの、いちばん近い間隔（m）。ゴール前の表示で、丸がほとんど重ならない距離 */
const SPACE_M: Record<8 | 11, number> = { 8: 3, 11: 3.8 };
/** ピッチの全体で開く並びは、縮尺のわりに丸が大きいので、そのぶん広く空ける */
const SPACE_FULL = 1.45;
/** ボールのまわりに空ける距離（m） */
const BALL_SPACE_M = 3;

/** 探すずらし量（近い順）。1 度だけ作って使い回す */
const OFFSETS: Point[] = (() => {
  const out: { x: number; y: number; c: number }[] = [];
  for (let dx = -14; dx <= 14; dx += 0.5) for (let dy = -14; dy <= 14; dy += 0.5) out.push({ x: dx, y: dy, c: Math.hypot(dx, dy * 1.3) });
  out.sort((p, q) => p.c - q.c);
  return out.map(({ x, y }) => ({ x, y }));
})();

/** gap より近い点を離す。tokens は優先度の高い順（先の点は、なるべく動かない） */
function settle(tokens: Tok[], ball: Point, d: Dims, gap: number): Tok[] {
  const out: (Tok | null)[] = tokens.map(() => null);
  /** 足りない間隔の合計（0 なら、だれとも近すぎない） */
  const lack = (c: Tok, skip: number): number => {
    let n = Math.max(0, BALL_SPACE_M - Math.hypot(c.x - ball.x, c.y - ball.y));
    out.forEach((q, j) => {
      if (!q || j === skip) return;
      const need = q.team !== c.team ? gap * 0.86 : gap;
      n += Math.max(0, need - Math.hypot(c.x - q.x, c.y - q.y));
    });
    return n < 1e-6 ? 0 : n;
  };
  const place = (i: number): number => {
    const tk = tokens[i];
    if (tk.fixed) {
      out[i] = { ...tk };
      return 0;
    }
    const pad = tk.edge ? 0.4 : 1.6;
    const keep = (x: number, y: number): Tok => ({ ...tk, x: clamp(x, pad, d.w - pad), y: clamp(y, pad, d.h - pad) });
    let best = keep(tk.x, tk.y);
    let worst = lack(best, i);
    for (const o of OFFSETS) {
      if (worst === 0) break;
      const cand = keep(tk.x + o.x, tk.y + o.y);
      const n = lack(cand, i);
      if (n < worst - 1e-6) {
        best = cand;
        worst = n;
      }
    }
    out[i] = best;
    return worst;
  };
  tokens.forEach((_, i) => place(i));
  // 後から来た点に挟まれた点を、もう一度置き直す
  for (let round = 0; round < 3; round++) {
    let left = 0;
    tokens.forEach((t, i) => {
      if (!t.fixed && lack(out[i]!, i) > 0) left += place(i);
    });
    if (left === 0) break;
  }
  return out.map((q) => q!);
}

const round1 = (v: number): number => Math.round(v * 10) / 10;

/** この割合より守るゴールに近ければ、ゴール前の表示で開く */
const BOX_VIEW_DEEP = 0.3;

/** 「守るゴールから」の m で作った並びを、実際の攻守の盤面（%）へ直す */
function finish(ballM: Point, att: Tok[], def: Tok[], order: Tok[], side: "attack" | "defense", format: 8 | 11): SetPieceLayout {
  const d = DIMS[format];
  const near = ballM.y <= d.h * BOX_VIEW_DEEP;
  const settled = settle(order, ballM, d, SPACE_M[format] * (near ? 1 : SPACE_FULL));
  const at = new Map<Tok, Tok>(order.map((t, i) => [t, settled[i]]));
  const toBoard = (p: Point): Point => {
    const y = 100 - (p.y / d.h) * 100;
    return { x: round1((p.x / d.w) * 100), y: round1(side === "attack" ? y : 100 - y) };
  };
  const own = side === "attack" ? att : def;
  const opp = side === "attack" ? def : att;
  return {
    ball: toBoard(ballM),
    view: near ? (side === "attack" ? "boxatk" : "boxdef") : "full",
    slots: own.map((t) => ({ ...toBoard(at.get(t)!), role: t.role })),
    opps: opp.map((t) => toBoard(at.get(t)!)),
  };
}

const A = (x: number, y: number, role: Position, extra: Partial<Tok> = {}): Tok => ({ x, y, role, team: "own", ...extra });
const D = (x: number, y: number, role: Position, extra: Partial<Tok> = {}): Tok => ({ x, y, role, team: "opp", ...extra });

/** 横一列の x（lo〜hi に等間隔。1 人なら真ん中） */
function rowXs(n: number, lo: number, hi: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [(lo + hi) / 2];
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}

/** 盤面の % の起点 → 「守るゴールから」の m */
const originM = (o: Point, side: "attack" | "defense", d: Dims): Point => ({
  x: (o.x / 100) * d.w,
  y: ((side === "attack" ? 100 - o.y : o.y) / 100) * d.h,
});

/** CK の球を、2 本の線から離して置く量（m） */
const CK_BALL_M = 0.62;

/** CK。役割ごとの場所は、上の表（% の座標）を使い、近すぎる所だけを離す */
function buildCkLayout(side: "attack" | "defense", format: 8 | 11): SetPieceLayout {
  const d = DIMS[format];
  const src = CK_LAYOUTS[side][format];
  const spot = originM(src.ball, side, d);
  // 球は、コーナーの弧（1m）の中に置く。11 人制は、上の表の 1% だと弧の外になる
  const ball: Point = { x: Math.max(spot.x, d.w - CK_BALL_M), y: Math.min(spot.y, CK_BALL_M) };
  const isOwnKick = side === "attack";
  const tok = (p: Point, team: Team, role: Position): Tok => {
    const m = originM(p, side, d);
    return { ...m, team, role, edge: m.y < 2.4 };
  };
  const own = src.slots.map((s) => tok(s, "own", s.role));
  const opp = src.opps.map((o) => tok(o, "opp", "CB"));
  // 蹴る人は、サイドラインの上でボールの後ろ
  const taker = (isOwnKick ? own : opp)[0];
  Object.assign(taker, { x: d.w - 0.4, y: spot.y + 2.7, fixed: true, edge: true });
  const keeper = isOwnKick ? opp[0] : own[own.length - 1];
  keeper.fixed = true;
  const kicking = isOwnKick ? own : opp;
  const guarding = isOwnKick ? opp : own;
  const order = [taker, keeper, ...kicking.filter((t) => t !== taker), ...guarding.filter((t) => t !== keeper)];
  // finish は「蹴る側」「守る側」の順で受け取る
  return finish(ball, kicking, guarding, order, side, format);
}

/**
 * FK。origin（盤面の %）から、壁・キッカー・ゴール前の列・こぼれ球・後方を作る。
 * team:"own"＝蹴る側、"opp"＝守る側（finish が実際の攻守へ読み替える）
 */
function buildFkLayout(side: "attack" | "defense", format: 8 | 11, origin: Point): SetPieceLayout {
  const d = DIMS[format];
  const big = format === 11;
  const mid = d.w / 2;
  const o = originM(origin, side, d);
  const ball: Point = { x: clamp(o.x, 1, d.w - 1), y: clamp(o.y, 1.5, d.h - 2) };
  // ペナルティエリアの中は FK ではなく PK になるので、エリアの外へ出す
  if (Math.abs(ball.x - mid) < d.paHalf + 0.6 && ball.y < d.paDeep + 0.8) ball.y = d.paDeep + 0.8;
  const goalM = Math.hypot(ball.x - mid, ball.y);
  const wide = Math.abs(ball.x - mid) > d.w * 0.25;
  const wallSize = goalM > (big ? 32 : 24) ? 1 : wide ? (big ? 2 : 1) : big ? (goalM <= 24 ? 4 : 3) : 2;

  // ゴール前の列：エリアの中ほど。ボールが遠い時は、その手前に上がる
  const far = goalM > d.h * 0.42;
  const frontY = far ? clamp(ball.y - d.h * 0.24, d.paDeep * 0.9, d.h * 0.5) : d.paDeep * 0.62;
  const reboundY = far ? frontY + d.h * 0.09 : d.paDeep + (big ? 5 : 4.5);
  const restY = far ? clamp(ball.y + d.h * 0.16, 0, d.h * 0.82) : clamp(Math.max(ball.y, reboundY) + (big ? 14 : 10), 0, d.h * 0.62);
  const ownGkY = clamp(restY + d.h * 0.2, 0, d.h - 5);

  const goalDir = { x: (mid - ball.x) / (goalM || 1), y: -ball.y / (goalM || 1) };
  const roomSign = ball.x < mid ? 1 : -1;
  // 蹴る人：ボールの後ろ 2.8m、少し外（右足で蹴る形）
  const kicker = A(
    clamp(ball.x - goalDir.x * 2.7 - goalDir.y * 0.8, 0.6, d.w - 0.6),
    clamp(ball.y - goalDir.y * 2.7 + goalDir.x * 0.8, 0.6, d.h - 1.6),
    "AM",
    { fixed: true }
  );
  const shorts = Array.from({ length: big ? 1 : 0 }, () => A(ball.x + roomSign * 8, ball.y + 1.5, "CM"));
  const frontRoles: Position[] = big ? ["LW", "ST", "CF", "RW"] : ["LW", "ST", "RW"];
  const spread = d.paHalf * 0.72;
  const fronts = rowXs(frontRoles.length, mid - spread, mid + spread).map((x, i) => A(x, frontY, frontRoles[i]));
  // こぼれ球を拾う人。8 人制は 1 人なので、ボールと反対の側へ。遠い時は前の列のすぐ後ろになるので、2 人の間に立つ
  const rebounds = (big ? rowXs(2, mid - d.paHalf * 0.5, mid + d.paHalf * 0.5) : [mid + roomSign * (far ? spread / 2 : Math.abs(ball.x - mid) < 9 ? 8 : 0)]).map((x, i) =>
    A(x, reboundY, (["CM", "DM"] as Position[])[i])
  );
  const rests = [A(mid - d.w * 0.17, restY, "CB"), A(mid + d.w * 0.17, restY, "CB")];
  const ownGk = A(mid, ownGkY, "GK");
  const att: Tok[] = [kicker, ...shorts, ...fronts, ...rebounds, ...rests, ownGk];

  // 壁：ボールとニアポストを結ぶ線の上 9.15m（8 人制は 7m）。並びは線に直角
  const post = { x: mid + (ball.x < mid ? -1 : 1) * d.goalHalf, y: 0 };
  const pl = Math.hypot(post.x - ball.x, post.y - ball.y) || 1;
  const wd = { x: (post.x - ball.x) / pl, y: (post.y - ball.y) / pl };
  const wallM = Math.min(big ? 9.15 : 7, pl - 1.2);
  const wallRoles: Position[] = ["CM", "CB", "DM", "CM"];
  const walls = Array.from({ length: wallSize }, (_, i) => {
    const off = (i - (wallSize - 1) / 2) * (big ? 2.8 : 2.4);
    return D(clamp(ball.x + wd.x * wallM - wd.y * off, 0.8, d.w - 0.8), clamp(ball.y + wd.y * wallM + wd.x * off, 0.8, d.h - 1), wallRoles[i], {
      fixed: true,
      wall: true,
    });
  });
  const oppGk = D(mid + (ball.x < mid ? 0.6 : -0.6), 1.2, "GK", { fixed: true, edge: true });
  // 付く人は、相手とゴールのあいだ
  const mark = big ? 4 : 3.2;
  const fMarkRoles: Position[] = big ? ["LB", "CB", "CB", "RB"] : ["LB", "CB", "RB"];
  const fMarks = fronts.map((f, i) => D(f.x + Math.sign(mid - f.x) * 0.8, f.y - mark, fMarkRoles[i]));
  const rMarks = rebounds.map((r, i) => D(r.x, r.y - mark, (["DM", "CM"] as Position[])[i]));
  const fwdN = Math.max(0, format - 1 - wallSize - fMarks.length - rMarks.length);
  // 前に残る人は、ボールと反対の側から
  const fwdXs = [mid + roomSign * d.w * 0.3, mid, mid - roomSign * d.w * 0.3, mid + roomSign * d.w * 0.15].slice(0, fwdN);
  const fwds = fwdXs.map((x, i) => D(x, restY - (big ? 5.5 : 4.5), (["ST", "LW", "RW", "CF"] as Position[])[i % 4]));
  // 相手の番号は、この順に 1 から付く。キーパーを 1 番に
  const def: Tok[] = [oppGk, ...walls, ...fMarks, ...rMarks, ...fwds];

  const order: Tok[] = [...walls, kicker, oppGk, ...fronts, ...fMarks, ...rebounds, ...rMarks, ...rests, ownGk, ...shorts, ...fwds];
  return finish(ball, att, def, order, side, format);
}

/** スローイン。x は、近い側のサイドラインへ寄せる */
function buildThrowinLayout(side: "attack" | "defense", format: 8 | 11, origin: Point): SetPieceLayout {
  const d = DIMS[format];
  const big = format === 11;
  const o = originM(origin, side, d);
  const left = o.x < d.w / 2;
  const by = clamp(o.y, 1.5, d.h - 1.5);
  const ball: Point = { x: left ? d.w * 0.008 : d.w * 0.992, y: by };
  /** サイドラインからの m → x */
  const X = (u: number): number => (left ? u : d.w - u);
  const k = big ? 1.12 : 1;
  const Y = (y: number): number => clamp(y, 3, d.h - 4);

  // 投げる人は、線の外側に立つ形（盤面では、ボールのすぐ後ろ）
  const thrower = A(X(0.4), Y(by + 2.7), left ? "LB" : "RB", { edge: true, fixed: true });
  // ゴールに近い時は、奥へ走る場所が無いので、ゴール前に入る
  const deep = by < (big ? 26 : 19);
  const near1 = A(X(8 * k), Y(by - 7 * k), "CM");
  const near2 = A(X(9 * k), Y(by + 6 * k), "DM");
  const runner = deep ? A(X(d.w * 0.44), d.paDeep * 0.45, "ST") : A(X(10 * k), Y(by - 16 * k), "ST");
  const c1 = A(X(18 * k), Y(by - 1.5), "AM");
  const restY = clamp(by + 15 * k, 0, d.h - 13);
  const d1 = A(X(d.w * 0.3), restY, "CB");
  const d2 = A(X(d.w * 0.68), restY, "CB");
  const ownGk = A(d.w / 2, clamp(by + 30 * k, 0, d.h - 4), "GK");
  const extra: Tok[] = big
    ? [
        deep ? A(X(d.w * 0.6), d.paDeep * 0.55, "CF") : A(X(24), Y(by - 15), "CF"),
        A(X(46), deep ? d.paDeep * 0.95 : Y(by - 8), left ? "RW" : "LW"),
        A(X(27), Y(by + 9), "DM"),
      ]
    : [];
  const outfield: Tok[] = [thrower, near1, near2, runner, c1, ...extra, d1, d2];
  const att: Tok[] = [...outfield, ownGk];

  const oppGk = D(d.w / 2, 1.8, "GK", { edge: true, fixed: true });
  const mark = big ? 4 : 3.2;
  const mRoles: Position[] = [left ? "RM" : "LM", "CM", "DM", "CB", "CM", "CB", left ? "LB" : "RB", left ? "LW" : "RW", "ST", "CF"];
  const marks = outfield.map((a, i) =>
    a === thrower
      ? D(X(5), Y(by - 2.5), mRoles[i]) // 投げる人の前に立つ
      : D(a.x + (left ? 1 : -1) * 1.2, Y(a.y - mark), mRoles[i % mRoles.length])
  );
  const def: Tok[] = [oppGk, ...marks];

  const order: Tok[] = [thrower, oppGk, ...outfield.filter((a) => a !== thrower), ownGk, ...marks];
  return finish(ball, att, def, order, side, format);
}

/** originが未指定のときのフォールバック（通常は位置を選ぶモードが先に起点を決めるため
 * 使われないが、純粋関数として呼ばれたときにも破綻しないための既定値） */
const DEFAULT_ORIGIN: Record<"fk" | "throwin", Record<"attack" | "defense", Point>> = {
  fk: { attack: { x: 78, y: 78 }, defense: { x: 22, y: 22 } },
  throwin: { attack: { x: 0.8, y: 65 }, defense: { x: 99.2, y: 35 } },
};

/**
 * 種別×攻守×人数（×起点）から、セットプレーの基本配置を作る（setpiece-redesign §1・§3）。
 * CK は役割ごとの場所の表から、FK／スローインは origin（キック／スローの位置）から作る。
 * どれも人数ぴったり・ピッチの中・近すぎる点なし（setpiece-touch.md §10）。
 */
export function buildSetPieceLayout(input: SetPieceLayoutInput): SetPieceLayout {
  if (input.kind === "ck") return buildCkLayout(input.side, input.format);
  const origin = input.origin ?? DEFAULT_ORIGIN[input.kind][input.side];
  return input.kind === "fk"
    ? buildFkLayout(input.side, input.format, origin)
    : buildThrowinLayout(input.side, input.format, origin);
}
