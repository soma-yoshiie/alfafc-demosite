/**
 * 運ぶ人・蹴る人の、すぐそばの守る人（正本は specs/sp3d-models.md §18）：抜かれるときに足を出し、向き直って追い、
 * 放す瞬間に足を伸ばしてふさぎに行く。どれも届かない。
 * 運ぶ人の足の運びとボールの道が決まったあとに計算する（触る瞬間と、通る所が分かっていないと、空を切る足を置けない）。
 */
import { footAt, footGap, type InfoClip } from "./clipInfo";

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;

interface Way {
  x: Float32Array;
  z: Float32Array;
}
export interface Duelist extends Way {
  id: string;
  side: string;
  keeper: boolean;
  /** 盤面で立つ所 */
  home: Way;
  dice: (n: number) => number;
  /** その間、動作も盤面の走りも無いか */
  open: (from: number, to: number) => boolean;
  /** 点を入れて抱き合う人の、輪に着くコマ（抱き合わない人は無限） */
  hugs: number;
}
export interface Ground {
  frames: number;
  leadIn: number;
  halfW: number;
  halfL: number;
  ball: Way & { y: Float32Array };
  clips: ReadonlyMap<string, InfoClip>;
  /** 点が入って、だれも急がなくなるコマ（入らなければ無限） */
  calm: number;
}
/** 足を出す動作：始まるコマ、触れるはずの時刻、基準点の置き場と向き、動作から抜ける時刻 */
export interface Lunge {
  clip: string;
  zero: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
  out: number;
  /** 動きの初めを飛ばす量（コマ） */
  skip?: number;
}
/** ボールを運ぶ間。touches = 触る時刻 */
export interface Carry extends Way {
  id: string;
  side: string;
  from: number;
  to: number;
  /** まわりの人に、運んで来ると分かる時刻 */
  seen: number;
  goalZ: number;
  touches: readonly number[];
}
/** 蹴る動作（蹴ったあとの足が、どこを通るかを見る） */
export interface Strike {
  clip: string;
  yaw: number;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);

/* ---------- 動きの中の足と基準点 ---------- */

interface Table {
  n: number;
  hit: number;
  /** 1 コマに 18 個：左の足の 3 点、右の足の 3 点（動きの中の座標） */
  feet: Float64Array;
  /** 1 コマに 2 個：基準点 */
  root: Float64Array;
}
const known = new WeakMap<object, Table>();
/** 動きのファイルが届く前（または、古いファイル）で、その動きが無ければ null */
function tableOf(clip: InfoClip | undefined): Table | null {
  if (!clip) return null;
  const had = known.get(clip);
  if (had) return had;
  const n = Math.round(clip.dur * FPS) + 1;
  const made: Table = { n, hit: Math.round((clip.meta.contact ?? 0) * FPS), feet: new Float64Array(n * 18), root: new Float64Array(n * 2) };
  const one = new Float64Array(9);
  for (let i = 0; i < n; i++) {
    for (const side of [0, 1] as const) {
      if (!footAt(clip, side, i * DT, one)) return null;
      made.feet.set(one, i * 18 + side * 9);
    }
    if (!clip.root) continue;
    const f = clamp((i * DT * ((clip.frames ?? 2) - 1)) / clip.dur, 0, (clip.frames ?? 2) - 1.001);
    const a = Math.floor(f);
    for (let c = 0; c < 2; c++) made.root[i * 2 + c] = clip.root[a * 3 + c] + (clip.root[a * 3 + 3 + c] - clip.root[a * 3 + c]) * (f - a);
  }
  known.set(clip, made);
  return made;
}
/** 出す足の、つま先（触れるはずの瞬間。動きの中の座標） */
const toeOf = (t: Table, side: 0 | 1): [number, number] => [t.feet[t.hit * 18 + side * 9 + 6], t.feet[t.hit * 18 + side * 9 + 8]];

/* ---------- 足を出した所の確かめ ---------- */

/** 出した足のつま先の、球の通り道からの遠さ（m）。探し直すごとに */
const POKE_GAP_M = [[0.24, 0.3], [0.25, 0.36], [0.25, 0.36, 0.5]];
/** 遠すぎる、の限りをゆるめる量（m）。探し直すごとに */
const POKE_FAR_M = [0, 0.25, 0.25];
/** 足とボールのすき間（m）。出した足は、この間に収める。[近すぎる, ねらい, 遠すぎる] */
const MISS_M = [0.055, 0.13, 0.27];
/** 体の真ん中どうしの、いちばん近い間（m）。[相手, ほかの人] */
const BODY_M = [0.8, 0.85];
/** キーパーは、横へ倒れて手を伸ばすので、よけいにあける（m） */
const DIVE_M = 0.4;
/** 体の真ん中と、体に当たる高さを通るボールの間（m） */
const HULL_M = 0.42;
const HULL_TOP_M = 1.95;
/** 横へ開いた腕の高さ（これより上）と、そこを通るボールからの間（m） */
const ARM_LOW_M = 0.6;
const HULL_ARM_M = 1.05;

/**
 * その置き場で足を出すと、ボールにどこまで近づくか。足に当たる・両足の間を抜ける・だれかと重なるなら null。
 * 値は、出した足とボールの間（m）
 */
function missOf(p: Duelist, all: readonly Duelist[], rival: Way, g: Ground, t: Table, side: 0 | 1, l: Omit<Lunge, "clip" | "t" | "out">, until: number, tight: number, skip = 0): number | null {
  const [cs, sn] = [Math.cos(l.yaw), Math.sin(l.yaw)];
  let [least, was] = [9, 0];
  for (let k = skip; k < until; k++) {
    const i = l.zero + k;
    if (i < 0 || i >= g.frames) break;
    const o = Math.min(t.n - 1, k);
    const [rx, rz] = [t.root[o * 2], t.root[o * 2 + 1]];
    const [dx, dz] = [g.ball.x[i] - l.x, g.ball.z[i] - l.z];
    // ボールを、動きの中の座標へ
    const [bx, by, bz] = [cs * dx - sn * dz, g.ball.y[i], sn * dx + cs * dz];
    if (by < HULL_TOP_M && len(bx - rx, bz - rz) < (by > ARM_LOW_M ? HULL_ARM_M : HULL_M)) return null;
    if (by < 1.5 && len(bx - rx, bz - rz) < 2.9) {
      for (const s of [0, 1] as const) {
        const gap = footGap(t.feet, o * 18 + s * 9, bx, by, bz) - 0.11;
        if (gap < MISS_M[0]) return null;
        if (s === side) least = Math.min(least, gap);
      }
      // 両足を結ぶ線の、どちら側にあるか（足もとを転がる球だけ）
      const [lx, lz, qx, qz] = [t.feet[o * 18 + 3], t.feet[o * 18 + 5], t.feet[o * 18 + 12], t.feet[o * 18 + 14]];
      const [ux, uz] = [qx - lx, qz - lz];
      const now = by < 0.6 ? Math.sign(ux * (bz - lz) - uz * (bx - lx)) : 0;
      const u = ((bx - lx) * ux + (bz - lz) * uz) / (ux * ux + uz * uz || 1);
      if (was && now && now !== was && u > 0.02 && u < 0.98) return null;
      was = now;
    } else was = 0;
    if (k % 3) continue;
    const [px, pz] = [l.x + cs * rx + sn * rz, l.z - sn * rx + cs * rz];
    if (Math.abs(px) > g.halfW + 1 || Math.abs(pz) > g.halfL + 0.4) return null;
    for (const q of all) if (q.id !== p.id && len(q.x[i] - px, q.z[i] - pz) < (q.x === rival.x ? BODY_M[0] : BODY_M[1]) + (q.keeper ? DIVE_M : 0) - tight) return null;
  }
  return least;
}

/* ---------- 抜かれるときに足を出す ---------- */

/** 運ぶ人がこれより近くを通るなら、足を出す（m） */
const MEET_M = 2.05;
/** ゴールから遠い側へ回って足を出すのを、これだけ嫌う */
const POKE_OUTER = 0.35;
/** 足が伸び切る、これだけ前に、球がつま先の横を抜ける（コマ）。まだ動いている足の先を、抜けていく */
const POKE_LATE = 3;
/** 足を出すのは、ボールに触る、これだけ前（秒）。出し始めてからでは止まれない */
const BEFORE_TOUCH_S = 0.08;
/** 足を出す所を探す間（秒）。いちばん近づく時刻の、前とあと */
const POKE_WHEN_S = [0.75, 0.5];
/** 足を出すときの、来る方への体の向け方（度） */
const POKE_LEAN = [10, 25, 40, 55, 70, 85];
/** 盤面の置き場から離れてよい量（m）。もうそれより出ている人は、いまいる所から */
const POKE_STRAY_M = 2.7;
const POKE_STEP_M = 0.7;
/** 寄る・下がる速さの限り（m/s）と、加速の限り（m/s²） */
const POKE_PACE = 2.4;
const POKE_ACC = 6;
/** 寄るときの加速の限り（m/s²）。探し直すごとに */
const POKE_JOLT = [10, 10.9, 10.9];
/** 足を出してから、体重が戻って追い始めるまで（秒） */
const POKE_OUT_S = 0.28;
/** 出した 0.4 秒あとに、運ぶ人がこれより先にいる所では、なるべく出さない（m） */
const POKE_LEFT_M = 1.2;

/** 動き出しと止まりを、同じ長さで（真ん中は一定の速さ） */
const EASE = 0.32;
function glide(u: number): number {
  const t = clamp(u, 0, 1);
  const v = 1 / (1 - EASE);
  if (t < EASE) return (v * t * t) / (2 * EASE);
  if (t > 1 - EASE) return 1 - (v * (1 - t) * (1 - t)) / (2 * EASE);
  return v * (t - EASE / 2);
}

/** もともとの動きに、置き場（x・z）へ寄る分を足したときの、いちばん大きな加速（m/s²） */
function joltOf(p: Duelist, from: number, zero: number, x: number, z: number): number {
  const R = 4;
  const at = (i: number): [number, number] => {
    const w = glide((i - from) / (zero - from));
    const j = clamp(i, 0, p.x.length - 1);
    return i >= zero ? [x, z] : [p.x[j] + (x - p.x[j]) * w, p.z[j] + (z - p.z[j]) * w];
  };
  let most = 0;
  for (let i = from; i <= zero; i += 3) {
    const [[ax, az], [bx, bz], [cx, cz]] = [at(i - R), at(i), at(i + R)];
    most = Math.max(most, len(ax - 2 * bx + cx, az - 2 * bz + cz) / (R * DT) ** 2);
  }
  return most;
}

function pokeAt(run: Carry, p: Duelist, all: readonly Duelist[], g: Ground, free: number, strike: Strike | null): (Lunge & { from: number }) | null {
  const frameOf = (t: number) => clamp(Math.round((t + g.leadIn) * FPS), 0, g.frames - 1);
  const [a, b] = [frameOf(run.from), frameOf(run.to)];
  let [near, at] = [Infinity, -1];
  for (let i = a; i <= b; i++) {
    const d = Math.min(len(run.x[i] - p.x[i], run.z[i] - p.z[i]), len(g.ball.x[i] - p.x[i], g.ball.z[i] - p.z[i]) + 0.2);
    if (d < near) [near, at] = [d, i];
  }
  if (near > MEET_M || at < a + 14 || at > b - 6) return null;
  const right = tableOf(g.clips.get("poke"));
  const left = tableOf(g.clips.get("poke_m") ?? g.clips.get("poke"));
  if (!right || !left) return null;
  const { ball } = g;
  const sweep = strike ? sweepOf(strike, b, run, g) : [];
  const end = Math.round((right.hit * DT + POKE_OUT_S + 0.12) * FPS);
  // 良い置き場が無ければ、限りをゆるめて探し直す（球から遠い所で空を切るくらいなら、出さずに追う）
  for (const loose of [0, 1, 2]) {
    let best = Infinity;
    let pick: (Lunge & { from: number }) | null = null;
    for (let hit = Math.max(a + 10, at - Math.round(POKE_WHEN_S[0] * FPS)); hit <= Math.min(b - 8, at + Math.round(POKE_WHEN_S[1] * FPS)); hit += 3) {
      const zero = hit - right.hit;
      const time = (zero - free) * DT;
      if (time < 0.05 || !p.open(zero * DT - g.leadIn, (hit + 30) * DT - g.leadIn)) continue;
      const [j0, j1] = [Math.max(0, hit - 4), Math.min(g.frames - 1, hit + 8)];
      const [vx, vz] = [(run.x[j1] - run.x[j0]) / ((j1 - j0) * DT), (run.z[j1] - run.z[j0]) / ((j1 - j0) * DT)];
      const v = len(vx, vz);
      if (v < 1.2) continue;
      // もう詰めて出ている人は、いまいる所から
      const stray = Math.max(POKE_STRAY_M, len(p.x[zero] - p.home.x[zero], p.z[zero] - p.home.z[zero]) + POKE_STEP_M);
      const [ux, uz] = [vx / v, vz / v];
      const m = hit - POKE_LATE;
      const gone = Math.min(b, hit + 24);
      const t = hit * DT - g.leadIn;
      const early = run.touches.reduce((n, h) => Math.min(n, Math.abs(h - BEFORE_TOUCH_S - t)), 0.4);
      const [ox, oz] = [p.x[zero] - ball.x[m], p.z[zero] - ball.z[m]];
      const lat = ox * uz - oz * ux;
      /** 通り道から見て、ゴールのある側 */
      const inner = Math.sign(-ball.x[m] * uz - (run.goalZ - ball.z[m]) * ux);
      for (const s of Math.abs(lat) < 0.7 ? [Math.sign(lat) || 1, -(Math.sign(lat) || 1)] : [Math.sign(lat)]) {
        // 守る人から見た、通り道への向き
        const [nx, nz] = [-uz * s, ux * s];
        for (const lean of POKE_LEAN) {
          const [c, k] = [Math.cos(lean * DEG), Math.sin(lean * DEG)];
          const [fx, fz] = [nx * c - ux * k, nz * c - uz * k];
          const yaw = Math.atan2(fx, fz);
          // 通り道のある側の足
          const useLeft = nx * Math.cos(yaw) - nz * Math.sin(yaw) > 0;
          const tab = useLeft ? left : right;
          const side = useLeft ? 0 : 1;
          const [tx, tz] = toeOf(tab, side);
          for (const gap of POKE_GAP_M[loose]) {
            const x = ball.x[m] - nx * gap - (Math.cos(yaw) * tx + Math.sin(yaw) * tz);
            const z = ball.z[m] - nz * gap - (-Math.sin(yaw) * tx + Math.cos(yaw) * tz);
            const move = len(x - p.x[zero], z - p.z[zero]);
            if (len(x - p.home.x[zero], z - p.home.z[zero]) > stray + Math.min(1, loose) * 0.5) continue;
            const dur = Math.max(0.36, Math.sqrt(move / (POKE_ACC * EASE * (1 - EASE))), move / (POKE_PACE * (1 - EASE)));
            if (dur > time * (loose ? 1.12 : 1) && move > 0.05) continue;
            // 下がりながら待った分は、良い
            const back = (x - p.x[zero]) * ux + (z - p.z[zero]) * uz;
            // 外されたあとに、置いて行かれない所で出す
            const left = Math.max(0, len(run.x[gone] - x, run.z[gone] - z) - POKE_LEFT_M);
            const rough = move * 0.5 + early * 2.2 + Math.abs(lean - 45) * 0.006 - clamp(back, -0.5, 0.9) * 0.35 + left * 0.8 + (s === inner ? 0 : POKE_OUTER);
            if (rough >= best) continue;
            const from = Math.max(free, zero - Math.ceil(dur * FPS));
            if (joltOf(p, from, zero, x, z) > POKE_JOLT[loose]) continue;
            const l = { zero, x, z, yaw };
            const miss = missOf(p, all, run, g, tab, side, l, end, Math.min(1, loose) * 0.1);
            if (miss === null || miss > MISS_M[2] + POKE_FAR_M[loose] || struck(sweep, tab, l)) continue;
            const cost = rough + Math.abs(miss - MISS_M[1]) * 1.5;
            if (cost >= best) continue;
            best = cost;
            pick = { ...l, clip: useLeft ? "poke_m" : "poke", t, out: t + POKE_OUT_S, from };
          }
        }
      }
    }
    if (pick) return pick;
  }
  return null;
}

/* ---------- 向き直って追う ---------- */

/** 追う速さの上限（m/s）。[下限, 人ごとの差] */
const CHASE_MPS = [5.6, 1.2];
const CHASE_ACC = 8;
/** 追い付くまで、運ぶ人よりこれだけ速く走ってよい（m/s） */
const CHASE_GAIN_MPS = 2.6;
/** 運ぶ人の、どれだけ後ろ（m。[下限, 人ごとの差]）・ゴールの側へどれだけ入った所（m）を目指すか */
const CHASE_BACK_M = [0.95, 0.5];
const CHASE_IN_M = 0.7;
/** 運ぶ人の行く先が、ゴールの真ん中からこれより外れたら、ゴールの側へ回る。まっすぐ向かう間は、いま居る側のまま（m） */
const CHASE_SWAP_M = 3.5;
/** ほかの人が付いているときは、もっと後ろを、横へずれて（m）。放す前の 1 秒で、これだけ詰める（m） */
const CHASE_SECOND_M = 1.3;
const CHASE_SHUT_M = 1.1;
/** 前を追っている味方と、横にもこれだけずれて付く（m）。いま居る側のまま（前で入れ替わらない） */
const CHASE_ASIDE_M = 1.7;
/** 追う間に、ほかの人からあける間（m）。[味方, 相手] */
const CHASE_APART_M = [1.4, 1.15];
/** 蹴る前の 0.4 秒は、蹴る人の振る腕と足の分、よけいにあける（m） */
const CHASE_SWING_M = 0.3;
/** 追う道で、ほかの人とこれより近づくなら、後ろから回る道に替える（m） */
const CHASE_TIGHT_M = 0.52;
/** 後ろを追う人は、置き場からこれより離れたら、あきらめて緩む（m）。[緩み始め, 限り]。先頭の人は、放されるまで緩めない */
const CHASE_STRAY_M = [11, 14];
/** 前から出て行く人が、運ぶ人とゴールの間に残す間（m）と、止まるときの減速（m/s²） */
const RUSH_KEEP_M = 1.9;
const RUSH_ACC = 5;
/** 放す前のこの間は、蹴られる球の道へ踏み込める所へ寄る（コマ）。道の、蹴る所からの遠さと、道から離れる量（m） */
const CUT_IN = 62;
const CUT_AT_M = [0.6, 2.15];
/** 放したあと、緩んで止まるまで（秒。速いほど長い：いちばん短い長さと、平均の減速 m/s²） */
const EASE_OFF_S = 1.1;
const EASE_OFF_ACC = 3.3;

interface State {
  x: number;
  z: number;
  vx: number;
  vz: number;
}

const restOf = (s: State): number => Math.max(EASE_OFF_S, len(s.vx, s.vz) / EASE_OFF_ACC);

/** 道のりの上で、ほかの人といちばん近づく間（m）。始まりは数えない */
const tight = (path: readonly State[], p: Duelist, all: readonly Duelist[], from: number): number => {
  let least = Infinity;
  for (let k = 12; k < path.length; k += 3) for (const q of all) if (q.id !== p.id) least = Math.min(least, len(path[k].x - q.x[from + k], path[k].z - q.z[from + k]));
  return least;
};

/** from コマから to コマまで、運ぶ人を追う道のり。path[k] = from + k コマ。front = 前を追っている味方（その後ろに付く）。rush = ゴールの側から出て行く */
function chase(run: Carry, p: Duelist, all: readonly Duelist[], g: Ground, from: number, to: number, at: State, second: boolean, front: Duelist | null = null, rush = false): State[] {
  const out: State[] = [at];
  // 線の外で足を出した人は、そこから走って戻る（線の上へ飛ばない）
  const [edgeX, edgeZ] = [Math.max(g.halfW, Math.abs(at.x)), Math.max(g.halfL, Math.abs(at.z))];
  const top = CHASE_MPS[0] + CHASE_MPS[1] * p.dice(441);
  const back = CHASE_BACK_M[0] + CHASE_BACK_M[1] * p.dice(442) + (second ? CHASE_SECOND_M : 0);
  let s = at;
  let [ux, uz] = [0, 0];
  const after = Math.min(g.frames - 1, to + 6);
  const [ox, oz] = [g.ball.x[after] - g.ball.x[to], g.ball.z[after] - g.ball.z[to]];
  const o = len(ox, oz);
  /** 運ぶ人の、どちら側に付くか・蹴られる球の道の、どちら側から踏み込むか・前の味方の、どちら側に付くか */
  let [inner, cut, flank] = [0, 0, 0];
  for (let i = from + 1; i <= to; i++) {
    const j = Math.min(to, i + 8);
    const [cx, cz] = [run.x[j], run.z[j]];
    const [vx, vz] = [(run.x[j] - run.x[j - 6]) / (6 * DT), (run.z[j] - run.z[j - 6]) / (6 * DT)];
    const v = len(vx, vz);
    if (v > 0.8 || !(ux || uz)) {
      const w = ux || uz ? 0.12 : 1;
      [ux, uz] = [ux + (vx / (v || 1) - ux) * w, uz + (vz / (v || 1) - uz) * w];
    }
    const lag = back - (second ? CHASE_SHUT_M * smooth((i - to + 60) / 60) : 0);
    const [gx, gz] = [-cx, run.goalZ - cz];
    const off = gx * uz - gz * ux;
    if (Math.abs(off) > CHASE_SWAP_M) inner = Math.sign(off) * (second ? -1 : 1);
    else inner ||= Math.sign((s.x - cx) * uz - (s.z - cz) * ux) || 1;
    let [tx, tz] = [cx - ux * lag + uz * inner * CHASE_IN_M, cz - uz * lag - ux * inner * CHASE_IN_M];
    let pull = 2.4;
    if (rush) {
      const k = RUSH_KEEP_M / (len(gx, gz) || 1);
      [tx, tz] = [cx + gx * k, cz + gz * k];
      pull = Math.min(pull, Math.sqrt((2 * RUSH_ACC) / (len(tx - s.x, tz - s.z) || 0.01)));
    }
    if (front) {
      const [dx, dz] = [tx - front.x[j], tz - front.z[j]];
      flank ||= Math.sign((s.x - front.x[i]) * uz - (s.z - front.z[i]) * ux) || 1;
      const over = Math.max(0, dx * ux + dz * uz + CHASE_SECOND_M);
      const aside = Math.max(0, CHASE_ASIDE_M - (dx * uz - dz * ux) * flank) * flank;
      [tx, tz] = [tx - ux * over + uz * aside, tz - uz * over - ux * aside];
    }
    let [wx, wz] = [vx + (tx - s.x) * pull, vz + (tz - s.z) * pull];
    if (!second && o > 0.25 && i > to - CUT_IN) {
      const [kx, kz] = [ox / o, oz / o];
      cut ||= Math.sign((s.x - g.ball.x[to]) * kz - (s.z - g.ball.z[to]) * kx) || 1;
      const w = smooth((i - to + CUT_IN) / 24);
      const [qx, qz] = [g.ball.x[to] + kx * CUT_AT_M[0] + kz * cut * CUT_AT_M[1] - s.x, g.ball.z[to] + kz * CUT_AT_M[0] - kx * cut * CUT_AT_M[1] - s.z];
      // 踏み込みを始める所に、踏み込む速さで着く
      const left = Math.max(0.2, (to - 20 - i) * DT);
      [wx, wz] = [wx + (qx / left - wx) * w, wz + (qz / left - wz) * w];
    }
    const stray = front ? len(s.x - p.home.x[i], s.z - p.home.z[i]) : 0;
    const most = (rush ? top : Math.min(top, Math.max(v + CHASE_GAIN_MPS, 3.4))) * (1 - smooth((stray - CHASE_STRAY_M[0]) / (CHASE_STRAY_M[1] - CHASE_STRAY_M[0])));
    // 人と、ボールの通り道から離れる
    const shy = (x: number, z: number, m: number) => {
      const [dx, dz] = [s.x - x, s.z - z];
      const d = len(dx, dz) || 0.01;
      if (d < m) [wx, wz] = [wx + (dx / d) * (m - d) * 9, wz + (dz / d) * (m - d) * 9];
    };
    for (const q of all) {
      if (q.id === p.id) continue;
      shy(q.x[Math.min(g.frames - 1, i + 6)], q.z[Math.min(g.frames - 1, i + 6)], CHASE_APART_M[q.side === p.side ? 0 : 1] + (q.id === run.id && o > 0.25 ? CHASE_SWING_M * smooth((i - to + 30) / 18) : 0));
      // 0.35 秒先でぶつかる人は、早めに横へよける
      const k = Math.min(g.frames - 1, i + 21);
      const [dx, dz] = [s.x + s.vx * 0.35 - q.x[k], s.z + s.vz * 0.35 - q.z[k]];
      const d = len(dx, dz);
      const v = len(s.vx, s.vz);
      if (d > 1.05 || v < 1) continue;
      const side = Math.sign((s.x - q.x[k]) * s.vz - (s.z - q.z[k]) * s.vx) || 1;
      [wx, wz] = [wx + ((s.vz * side) / v) * (1.05 - d) * 7, wz - ((s.vx * side) / v) * (1.05 - d) * 7];
    }
    shy(g.ball.x[i], g.ball.z[i], 1.05);
    const w = len(wx, wz);
    if (w > most) [wx, wz] = [(wx / w) * most, (wz / w) * most];
    // 線の外へは走り出ない：線までの残りで止まれる速さまで
    const hold = (v: number, at: number, edge: number) => (Math.sign(v) === Math.sign(at) ? Math.sign(v) * Math.min(Math.abs(v), Math.sqrt(7 * Math.max(0, edge - 0.25 - Math.abs(at)))) : v);
    [wx, wz] = [hold(wx, s.x, g.halfW), hold(wz, s.z, g.halfL)];
    let [ax, az] = [(wx - s.vx) * 7, (wz - s.vz) * 7];
    const a = len(ax, az);
    // 踏み出しの 2 歩は、だんだん強く
    const can = CHASE_ACC * (0.75 + 0.25 * smooth((i - from) / 14));
    if (a > can) [ax, az] = [(ax / a) * can, (az / a) * can];
    const [nx, nz] = [s.vx + ax * DT, s.vz + az * DT];
    s = { x: clamp(s.x + nx * DT, -edgeX, edgeX), z: clamp(s.z + nz * DT, -edgeZ, edgeZ), vx: nx, vz: nz };
    out.push(s);
  }
  return out;
}

/* ---------- 放す瞬間に、足を伸ばしてふさぐ ---------- */

const BLOCK = "block";
/** 動きの始まりへつなぐ長さ（コマ）と、そのときの速さ・加速の限り */
const JOIN = [24, 32, 42, 54, 68, 84, 104];
const JOIN_MPS = 6.6;
const JOIN_ACC = 11;
/** 動きの初めを飛ばして入る量（コマ）。すぐ横まで来ている人は、踏み込みから */
const SKIP = [0, 7, 14];
/** 触れるはずの瞬間を、球が道のその所を通る瞬間から、ずらす量（コマ。負なら、足が先に伸びて待つ） */
const BLOCK_WHEN = [-7, -3, 1, 4];
/** 蹴った球の道の、どこへ足を伸ばすか（蹴る所からの m） */
const BLOCK_ALONG_M = [0.25, 0.5, 0.8, 1.15, 1.6, 2.1, 2.7, 3.5, 4.5];
/** 出した足と、球の道の間（m） */
const BLOCK_SHORT_M = [0.3, 0.45, 0.7];
/** 球の道を横切る向きか（1 = 直角）。[これより沿うなら、しない, これより沿うなら、なるべく選ばない] */
const BLOCK_ACROSS = [0.16, 0.42];
/** ふさぐときに、よけいにあける体の間（m） */
const BLOCK_CLEAR_M = 0.12;
/** 動きから抜ける時刻（触れるはずの瞬間から。秒） */
const BLOCK_OUT_S = 0.72;
/** 蹴った足は、体の前を横切って腰の高さまで上がる。守る人の脚・体を、その道から離す量（m）。[脚, 体, まだ立っている体] */
const SWING_M = [0.2, 0.32, 0.42];
/** その道を見る間（蹴る瞬間からのコマ） */
const SWING_K = [-2, 22];
/** 足を伸ばした人の、腰の高さ（m） */
const HIP_M = 0.75;
/** 動きから抜けるころは、次の 1 歩がもう前へ出ている。抜けて間もなく（コマ）まで、続けて蹴られた球が、体のこれより近くを通るなら、しない（m） */
const LEAVE_M = 0.65;
const LEAVE_FRAMES = 36;
/** ふさぎ方：[動き, 抜ける時刻, 走り込む形を選びたい度合い]。踏み込む間の無い人は、立ったまま足を伸ばす */
const BLOCKS: [string, number, number][] = [
  [BLOCK, BLOCK_OUT_S, 0],
  ["poke", 0.34, 0.9],
];
/** 2 人目が、1 人目と同じ形・同じ瞬間を選びにくくする度合い（形・左右・1 コマの近さ） */
const BLOCK_ALIKE = [0.5, 0.35, 0.05];

const hermite = (u: number, T: number, p: number, v: number, q: number, w: number): number => {
  const [a, b] = [u * u, u * u * u];
  return (2 * b - 3 * a + 1) * p + (b - 2 * a + u) * T * v + (3 * a - 2 * b) * q + (b - a) * T * w;
};

/** 蹴る足の、かかととつま先の通る所：[コマ, x, 高さ, z] */
function sweepOf(strike: Strike, kick: number, rival: Way, g: Ground): [number, number, number, number][] {
  const t = tableOf(g.clips.get(strike.clip));
  if (!t) return [];
  const [cs, sn] = [Math.cos(strike.yaw), Math.sin(strike.yaw)];
  const side = strike.clip.endsWith("_l") ? 0 : 1;
  const out: [number, number, number, number][] = [];
  for (let k = SWING_K[0]; k <= SWING_K[1]; k += 2) {
    const [i, o] = [clamp(kick + k, 0, g.frames - 1), clamp(t.hit + k, 0, t.n - 1)];
    for (const c of [0, 6]) {
      const f = o * 18 + side * 9 + c;
      const [x, z] = [t.feet[f] - t.root[o * 2], t.feet[f + 2] - t.root[o * 2 + 1]];
      out.push([i, rival.x[i] + cs * x + sn * z, t.feet[f + 1], rival.z[i] - sn * x + cs * z]);
    }
  }
  return out;
}

/** 蹴った足が、足を伸ばした人の脚か体に当たるか */
function struck(sweep: readonly [number, number, number, number][], t: Table, l: Omit<Lunge, "clip" | "t" | "out">, skip = 0, join = 0, path: readonly State[] = []): boolean {
  const [cs, sn] = [Math.cos(l.yaw), Math.sin(l.yaw)];
  return sweep.some(([i, x, y, z]) => {
    const k = i - l.zero;
    if (k < skip) {
      const s = path[clamp(i - join, 0, path.length - 1)];
      return !!s && len(x - s.x, z - s.z) < SWING_M[2];
    }
    // 動きの中の座標で見る
    const o = Math.min(t.n - 1, k);
    const [px, pz] = [cs * (x - l.x) - sn * (z - l.z), sn * (x - l.x) + cs * (z - l.z)];
    const [rx, rz] = [t.root[o * 2], t.root[o * 2 + 1]];
    if (y > HIP_M - 0.1 && len(px - rx, pz - rz) < SWING_M[1]) return true;
    return [0, 9].some((c) => {
      const f = o * 18 + c;
      const [ax, ay, az] = [t.feet[f] - rx, t.feet[f + 1] - HIP_M, t.feet[f + 2] - rz];
      const [bx, by, bz] = [px - rx, y - HIP_M, pz - rz];
      const u = clamp((bx * ax + by * ay + bz * az) / (ax * ax + ay * ay + az * az || 1), 0, 1);
      return Math.sqrt((bx - ax * u) ** 2 + (by - ay * u) ** 2 + (bz - az * u) ** 2) < SWING_M[0];
    });
  });
}

/** stateAt(i) = そのまま動いていた場合の、i コマの場所と速さ。free より前の道は変えない */
function blockAt(strike: Strike, kick: number, rival: Way, p: Duelist, all: readonly Duelist[], g: Ground, free: number, stray: number, stateAt: (i: number) => State, first: Lunge | null = null): { l: Lunge; join: number; path: State[] } | null {
  const { ball } = g;
  const later = Math.min(g.frames - 1, kick + 6);
  const [dx, dz] = [ball.x[later] - ball.x[kick], ball.z[later] - ball.z[kick]];
  const d = len(dx, dz);
  if (d < 0.25) return null;
  const forms = BLOCKS.flatMap(([name, out, worse]) =>
    [name, name + "_m"].flatMap((clip, k) => {
      const tab = tableOf(g.clips.get(clip));
      return tab ? [{ clip, tab, side: (k ? 0 : 1) as 0 | 1, out, worse }] : [];
    })
  );
  const [ux, uz] = [dx / d, dz / d];
  const sweep = sweepOf(strike, kick, rival, g);
  let best = Infinity;
  let pick: { l: Lunge; join: number; path: State[] } | null = null;
  let pass = kick;
  for (const along of BLOCK_ALONG_M) {
    while (pass < g.frames - 1 && pass < kick + 40 && len(ball.x[pass] - ball.x[kick], ball.z[pass] - ball.z[kick]) < along) pass++;
    // 頭の上を越えていく所では、足を出さない
    if (ball.y[pass] > 1.5) break;
    for (const late of BLOCK_WHEN) {
      const hit = pass + late;
      if (hit - 20 < free || hit + 20 >= g.frames) continue;
      const now = stateAt(hit - 24);
      const [px, pz] = [ball.x[pass], ball.z[pass]];
      const [ox, oz] = [px - now.x, pz - now.z];
      const straight = Math.atan2(ox, oz);
      // 道の、体のある側から
      const s = Math.sign(-ox * uz + oz * ux) || 1;
      for (const turn of [0, 20, -20, 42, -42, 65, -65]) {
        const yaw = straight + turn * DEG;
        const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
        // 球の道へ、ななめに寄り過ぎない（足が道に沿うと、届いて見える）
        const across = (-fx * uz + fz * ux) * s;
        if (across < BLOCK_ACROSS[0]) continue;
        for (const { clip, tab, side, out, worse } of forms) {
          const zero = hit - tab.hit;
          // 先に足を伸ばした味方がいれば、違う足・違う瞬間を選ぶ
          const [one, same] = [first ? first.zero + (tableOf(g.clips.get(first.clip))?.hit ?? 0) : 0, first?.clip.replace("_m", "") === clip.replace("_m", "")];
          const alike = first ? (same ? BLOCK_ALIKE[0] + (first.clip === clip ? BLOCK_ALIKE[1] : 0) : 0) + Math.max(0, 8 - Math.abs(hit - one)) * BLOCK_ALIKE[2] : 0;
          // 蹴った人は、そのまま前へ出てくる。抜けたあとの 0.3 秒も、体を離しておく
          const until = tab.hit + Math.round((out + 0.3) * FPS);
          const [tx, tz] = toeOf(tab, side);
          const [cs, sn] = [Math.cos(yaw), Math.sin(yaw)];
          for (const short of BLOCK_SHORT_M) {
            // 道から、体のある側へ short だけ手前
            const x = px + uz * s * short - (cs * tx + sn * tz);
            const z = pz - ux * s * short - (-sn * tx + cs * tz);
            if (len(x - p.home.x[hit], z - p.home.z[hit]) > stray) continue;
            for (const skip of worse ? [0] : SKIP) {
              const o = skip * 2;
              const [ex, ez] = [x + cs * tab.root[o] + sn * tab.root[o + 1], z - sn * tab.root[o] + cs * tab.root[o + 1]];
              const ix = (tab.root[o + 8] - tab.root[o]) / (4 * DT);
              const iz = (tab.root[o + 9] - tab.root[o + 1]) / (4 * DT);
              const [ew, eq] = [cs * ix + sn * iz, -sn * ix + cs * iz];
              const rough = worse + alike + Math.max(0, BLOCK_ACROSS[1] - across) * 2 + Math.abs(turn) * 0.006 + short + along * 0.22 + (late > 0 ? 0.09 : 0.04) * Math.abs(late) + Math.abs(hit - kick) * 0.015 + skip * 0.045;
              if (rough >= best) break;
              for (const n of JOIN) {
                const join = zero + skip - n;
                if (join < free) break;
                const from = stateAt(join);
                const T = n * DT;
                const jolt = Math.max(
                  len((6 * (ex - from.x)) / T - 4 * from.vx - 2 * ew, (6 * (ez - from.z)) / T - 4 * from.vz - 2 * eq),
                  len((-6 * (ex - from.x)) / T + 2 * from.vx + 4 * ew, (-6 * (ez - from.z)) / T + 2 * from.vz + 4 * eq)
                ) / T;
                if (jolt > JOIN_ACC) continue;
                const mid = len((ex - from.x) / T, (ez - from.z) / T);
                const cost = rough + jolt * 0.05 + mid * 0.02;
                if (cost >= best || mid > JOIN_MPS) continue;
                const path: State[] = [];
                let ok = true;
                for (let k = 0; ok && k <= n; k++) {
                  const o = { x: hermite(k / n, T, from.x, from.vx, ex, ew), z: hermite(k / n, T, from.z, from.vz, ez, eq), vx: 0, vz: 0 };
                  if (k) ok = len(o.x - path[k - 1].x, o.z - path[k - 1].z) < JOIN_MPS * DT * 1.1;
                  path.push(o);
                  if (!ok || k % 4) continue;
                  const i = join + k;
                  if (ball.y[i] < HULL_TOP_M && len(ball.x[i] - o.x, ball.z[i] - o.z) < 0.7) ok = false;
                  for (const q of all) if (q.id !== p.id && len(q.x[i] - o.x, q.z[i] - o.z) < BODY_M[1]) ok = false;
                }
                if (!ok) continue;
                const l = { zero, x, z, yaw };
                const miss = missOf(p, all, rival, g, tab, side, l, until, -BLOCK_CLEAR_M, skip);
                if (miss === null || miss > 2.1) break;
                if (struck(sweep, tab, l, skip, join, path)) continue;
                for (let k = tab.hit + Math.round((out - 0.25) * FPS); ok && k < until + LEAVE_FRAMES; k++) {
                  const [i, r] = [Math.min(g.frames - 1, zero + k), Math.min(tab.n - 1, k) * 2];
                  if (ball.y[i] < 1.5 && len(ball.x[i] - x - cs * tab.root[r] - sn * tab.root[r + 1], ball.z[i] - z + sn * tab.root[r] - cs * tab.root[r + 1]) < LEAVE_M) ok = false;
                }
                if (!ok) continue;
                best = cost;
                const t = hit * DT - g.leadIn;
                pick = { l: { ...l, clip, t, out: t + out, skip }, join, path };
              }
            }
          }
        }
      }
    }
  }
  return pick;
}

/* ---------- 道のりを書く ---------- */

/** 盤面で走る人が、その線へ戻る速さ（m/s） */
const HOME_MPS = 4.2;
/** 球の通り道から離れておく量（m） */
const PATH_M = 0.75;
/** 点を入れて抱き合う相手の輪からは、もっと離れて歩く（m） */
const HUG_ROOM_M = 1.5;
/** 止まりながら、味方からあける間（m） */
const MATE_ROOM_M = 1.5;
/** 人をよけて動く速さの限りと、点が入ったあとの、歩く分も合わせた限り（m/s） */
const ASIDE_MPS = 1.6;
const CALM_MPS = 1.45;
/** i0 コマの速さ v から、span 秒で止まり、そのあとは、もともとの動き（base）に続ける。人とは離れる */
function easeOff(p: Duelist, all: readonly Duelist[], g: Ground, base: Way, i0: number, s: State, span: number, home = false): void {
  const [bx, bz] = [base.x[i0], base.z[i0]];
  const T = Math.max(1, Math.round(span * FPS));
  let [ax, az] = [0, 0];
  let [px, pz] = [0, 0];
  let [ox, oz] = [0, 0];
  const back = Math.max(80, (len(s.x + (s.vx * span) / 3 - bx, s.z + (s.vz * span) / 3 - bz) * 1.5 * FPS) / HOME_MPS);
  for (let i = i0; i < g.frames; i++) {
    const u = Math.min(1, (i - i0) / T);
    const way = T * DT * (u - u * u + (u * u * u) / 3);
    // もともとの動きへは、止まりながら入る
    const w = smooth((i - i0) / 40);
    if (i > i0) [ox, oz] = [ox + (base.x[i] - base.x[i - 1]) * w, oz + (base.z[i] - base.z[i - 1]) * w];
    let [x, z] = [s.x + s.vx * way + ox, s.z + s.vz * way + oz];
    // このあと盤面で走る人は、その線へ戻る
    const r = home ? smooth((i - i0 - T / 2) / back) : 0;
    [x, z] = [x + (base.x[i] - x) * r, z + (base.z[i] - z) * r];
    let [wx, wz] = [0, 0];
    for (const q of all) {
      if (q.id === p.id) continue;
      if (len(x + ax - q.x[i], z + az - q.z[i]) > 6) continue;
      // 走って来る人は、通る前から、その道をあける
      let [dx, dz, d] = [0, 0, Infinity];
      for (let k = 0; k <= 40; k += 5) {
        const j = Math.min(g.frames - 1, i + k);
        const [ex, ez] = [x + ax - q.x[j], z + az - q.z[j]];
        const e = len(ex, ez) || 0.01;
        if (e < d) [dx, dz, d] = [ex, ez, e];
      }
      const m = (q.side === p.side ? MATE_ROOM_M : 1.15 + HUG_ROOM_M * smooth((i - q.hugs + 90) / 60)) + (q.keeper ? DIVE_M : 0);
      if (d < m) [wx, wz] = [wx + (dx / d) * (m - d) * 4, wz + (dz / d) * (m - d) * 4];
    }
    // 低く飛んでくる球の道も、あけておく
    if (r < 1) {
      let [near, nx, nz] = [PATH_M, 0, 0];
      for (let k = 0; k <= 60; k += 3) {
        const j = Math.min(g.frames - 1, i + k);
        const [dx, dz] = [x + ax - g.ball.x[j], z + az - g.ball.z[j]];
        const d = len(dx, dz) || 0.01;
        if (g.ball.y[j] < HULL_TOP_M && d < near) [near, nx, nz] = [d, dx / d, dz / d];
      }
      [wx, wz] = [wx + nx * (PATH_M - near) * 7, wz + nz * (PATH_M - near) * 7];
    }
    const l = len(wx, wz);
    const most = i < g.calm || !i ? ASIDE_MPS : Math.max(0.2, CALM_MPS - len(base.x[i] - base.x[i - 1], base.z[i] - base.z[i - 1]) * FPS);
    if (l > most) [wx, wz] = [(wx / l) * most, (wz / l) * most];
    // よける速さも、急には変えない
    const [cx, cz] = [wx - px, wz - pz];
    const c = Math.min(1, (6 * DT) / (len(cx, cz) || 1));
    [px, pz] = [px + cx * c, pz + cz * c];
    [ax, az] = [ax + px * DT, az + pz * DT];
    p.x[i] = x + ax * (1 - r);
    p.z[i] = z + az * (1 - r);
  }
}

/** 動作の間の基準点を書き、抜けるときの場所と速さを返す */
function ride(p: Duelist, g: Ground, l: Lunge): { i: number; s: State } {
  const t = tableOf(g.clips.get(l.clip))!;
  const [cs, sn] = [Math.cos(l.yaw), Math.sin(l.yaw)];
  const end = Math.min(g.frames - 1, Math.round((l.out + g.leadIn) * FPS));
  for (let i = l.zero + (l.skip ?? 0); i <= end; i++) {
    const o = Math.min(t.n - 1, i - l.zero) * 2;
    p.x[i] = l.x + cs * t.root[o] + sn * t.root[o + 1];
    p.z[i] = l.z - sn * t.root[o] + cs * t.root[o + 1];
  }
  const k = Math.max(l.zero, end - 4);
  const T = Math.max(1, end - k) * DT;
  return { i: end, s: { x: p.x[end], z: p.z[end], vx: (p.x[end] - p.x[k]) / T, vz: (p.z[end] - p.z[k]) / T } };
}

/* ---------- 1 回の運びぶん ---------- */

export interface Act {
  who: string;
  lunge: Lunge;
  /** 低く構えて寄っていた間（コマ） */
  low: { from: number; to: number };
}

/** 足を出したあと、追うのは、放すまでの時間がこれより長く残っているとき（秒） */
const CHASE_LEFT_S = 0.35;
/** 次の用がある人が追う時間と、それに要る、用までの間（秒） */
const CHASE_BRIEF_S = [0.85, 3.6];
/** 放す所まで付いて行けた、と見る、運ぶ人との間（m）と、そのときの速さ（m/s） */
const CHASE_WITH_M = 2.8;
const CHASE_WITH_MPS = 1.2;
/** 抜かれなくても、これより近くを運ばれた人は、追う（m） */
const CHASE_NEAR_M = 3.4;
/** 運んで来た人が蹴るとき、これより近くにだれもいなければ、いちばん近い、手の空いた人が出て行く（m）。これより遠い人は行かない（m） */
const RUSH_FROM_M = 4;
const RUSH_FAR_M = 20;
/** 運ぶ人へボールが出たと見てから、出て行くまで（秒）。[下限, 人ごとの差] */
const RUSH_S = [0.15, 0.2];
/** 遠くにいる人は、運ぶ人がここまで来てから出る（m）。ただし、蹴る所まで走る間（m/s）と、寄り切る間（秒）は残す */
const RUSH_NEAR_M = 14;
const RUSH_RUN = [4.5, 1.3];

/** 運ぶ人に抜かれる人：足を出し、追い、放す瞬間にふさぐ。足を出した・追った人を返す */
export function beaten(run: Carry, all: readonly Duelist[], g: Ground, kick: Strike | null): { acts: Act[]; busy: Set<string> } {
  const frameOf = (t: number) => clamp(Math.round((t + g.leadIn) * FPS), 0, g.frames - 1);
  const [a, b] = [frameOf(run.from), frameOf(run.to)];
  const acts: Act[] = [];
  const busy = new Set<string>();
  const foes = all
    .filter((p) => p.side !== run.side)
    .map((p) => {
      let [near, at] = [Infinity, a];
      for (let i = a; i <= b; i += 2) {
        const d = len(run.x[i] - p.x[i], run.z[i] - p.z[i]);
        if (d < near) [near, at] = [d, i];
      }
      return { p, near, at };
    })
    .filter((o) => o.near < CHASE_NEAR_M)
    .sort((u, v) => u.at - v.at);
  /** すぐ横に付くのは 1 人（あとから抜かれた人）。先に抜かれた人は、その後ろを、いま居る側のまま、横へずれて追う */
  const lead = foes.filter((o) => o.near < 1.6 && o.at > a + 14 && b - o.at > (CHASE_LEFT_S + 0.4) * FPS && o.p.open(o.at * DT - g.leadIn, b * DT - g.leadIn + 0.5)).pop()?.p.id;
  /** だれも抜かれない運びなら、始めにいちばん近くにいた人が、置いて行かれずに追う */
  const beside = foes.some((o) => o.at >= a + 14 && o.at <= b - 20) ? undefined : foes.filter((o) => o.at < a + 14).sort((u, v) => u.near - v.near)[0]?.p;
  let chasing: string | null = null;
  let front: Duelist | null = null;
  const behind: { p: Duelist; base: Way; i0: number; still: State }[] = [];
  /** 放される瞬間に、足を伸ばした人の動き */
  let first: Lunge | null = null;
  /** いまの動きのままの、場所と速さ */
  const moving = (p: Duelist, i: number): State => {
    const [i1, i2] = [Math.max(0, i - 2), Math.min(g.frames - 1, i + 2)];
    const T = (i2 - i1) * DT;
    return { x: p.x[i], z: p.z[i], vx: (p.x[i2] - p.x[i1]) / T, vz: (p.z[i2] - p.z[i1]) / T };
  };
  /** 足を伸ばしてふさぐ道を書き、そのあとは止まって、もとの動きへ戻る */
  const stretch = (p: Duelist, got: { l: Lunge; join: number; path: State[] }, others: readonly Duelist[], base: Way): void => {
    got.path.forEach((s, k) => ([p.x[got.join + k], p.z[got.join + k]] = [s.x, s.z]));
    const done = ride(p, g, got.l);
    acts.push({ who: p.id, lunge: got.l, low: { from: got.join, to: got.l.zero + (got.l.skip ?? 0) } });
    easeOff(p, others, g, base, done.i, done.s, 0.8);
  };
  /** 先頭で、放されるまで付いて行き、放す瞬間にふさぐ。rush = ゴールの側から出て行く */
  const follow = (p: Duelist, base: Way, i0: number, still: State, rush = false): void => {
    front = p;
    // 後ろを追う人は、あとで、この人に合わせてよける
    const others = all.filter((q) => !behind.some((o) => o.p === q));
    let path = chase(run, p, others, g, i0, b, still, false, null, rush);
    const gap = tight(path, p, others, i0);
    if (gap < CHASE_TIGHT_M && !rush) {
      // 行く手に人がいて、すぐ横へは付けない：後ろから回る
      const round = chase(run, p, others, g, i0, b, still, true);
      if (tight(round, p, others, i0) > gap) path = round;
    }
    const stateAt = (i: number) => path[clamp(i - i0, 0, path.length - 1)];
    const got = kick ? blockAt(kick, b, run, p, others, g, i0 + 8, Infinity, stateAt) : null;
    for (let i = i0; i <= b; i++) [p.x[i], p.z[i]] = [stateAt(i).x, stateAt(i).z];
    if (got) {
      first = got.l;
      stretch(p, got, others, base);
    } else easeOff(p, others, g, base, b, stateAt(b), restOf(stateAt(b)));
    // 放す所まで付いて行けなかった人は、あとから抜かれた人に任せる
    const end = stateAt(b);
    if (got || (len(run.x[b] - end.x, run.z[b] - end.z) < CHASE_WITH_M && len(end.vx, end.vz) > CHASE_WITH_MPS)) chasing = p.id;
  };
  for (const { p, near, at } of foes) {
    const base = { x: p.x.slice(), z: p.z.slice() };
    const l = pokeAt(run, p, all, g, frameOf(run.seen), kick);
    let i0 = Math.max(at + 6, a + 14);
    if (l) {
      const w = (i: number) => glide((i - l.from) / (l.zero - l.from));
      for (let i = l.from; i < l.zero; i++) {
        p.x[i] = base.x[i] + (l.x - base.x[i]) * w(i);
        p.z[i] = base.z[i] + (l.z - base.z[i]) * w(i);
      }
      i0 = ride(p, g, l).i;
      acts.push({ who: p.id, lunge: l, low: { from: l.from, to: l.zero } });
      busy.add(p.id);
    } else if ((at < a + 14 && p !== beside) || at > b - 20 || chasing) continue;
    const go = i0 * DT - g.leadIn;
    // 足を出した人は止まった所から、ほかの人は、いまの動きのまま追い始める
    const still = l ? { x: p.x[i0], z: p.z[i0], vx: 0, vz: 0 } : moving(p, i0);
    /** このあと、盤面の走りや、別の動作がある人：間に合う間だけ追って、戻る */
    const called = !p.open(go, Infinity);
    if ((called && !p.open(go, go + CHASE_BRIEF_S[1])) || b - i0 < CHASE_LEFT_S * FPS || (chasing && near > 1.6)) {
      if (l) easeOff(p, all, g, base, i0, still, 0.4, called);
      continue;
    }
    if (called) {
      const stop = Math.min(b, i0 + Math.round(CHASE_BRIEF_S[0] * FPS));
      const path = chase(run, p, all, g, i0, stop, still, true);
      path.forEach((s, k) => ([p.x[i0 + k], p.z[i0 + k]] = [s.x, s.z]));
      easeOff(p, all, g, base, stop, path[path.length - 1], restOf(path[path.length - 1]), true);
      busy.add(p.id);
      continue;
    }
    busy.add(p.id);
    if (chasing || (lead && lead !== p.id)) {
      behind.push({ p, base, i0, still });
      continue;
    }
    follow(p, base, i0, still);
  }
  // 蹴る所のそばに、だれもいない
  const far = (q: Duelist) => len(q.x[b] - run.x[b], q.z[b] - run.z[b]);
  const rest = all.filter((q) => q.side !== run.side && !q.keeper).sort((u, v) => far(u) - far(v));
  if (kick && rest.length && far(rest[0]) > RUSH_FROM_M) {
    const go = (q: Duelist): number => {
      let i = frameOf(run.seen + RUSH_S[0] + RUSH_S[1] * q.dice(443));
      const last = frameOf(run.to - far(q) / RUSH_RUN[0] - RUSH_RUN[1]);
      while (i < last && len(run.x[i] - q.x[i], run.z[i] - q.z[i]) > RUSH_NEAR_M) i += 3;
      return i * DT - g.leadIn;
    };
    const p = rest.find((q) => far(q) < RUSH_FAR_M && go(q) < run.to - CHASE_LEFT_S && !busy.has(q.id) && q.open(go(q), Infinity));
    if (p) {
      busy.add(p.id);
      follow(p, { x: p.x.slice(), z: p.z.slice() }, frameOf(go(p)), moving(p, frameOf(go(p))), true);
    }
  }
  // 後ろを追う人の道は、前の人の道が決まってから
  for (const { p, base, i0, still } of behind) {
    const path = chase(run, p, all, g, i0, b, still, true, front);
    path.forEach((s, k) => ([p.x[i0 + k], p.z[i0 + k]] = [s.x, s.z]));
    // 届く所まで来ていれば、この人も、放される瞬間に足を伸ばす
    const got: ReturnType<typeof blockAt> = kick ? blockAt(kick, b, run, p, all, g, i0 + 8, Infinity, (i) => path[clamp(i - i0, 0, path.length - 1)], first) : null;
    if (got) stretch(p, got, all, base);
    else easeOff(p, all, g, base, b, path[path.length - 1], restOf(path[path.length - 1]));
    first ??= got?.l ?? null;
  }
  return { acts, busy };
}

/** 蹴る瞬間に、寄ってふさぎに行ってよい、置き場からの遠さ（m）と、蹴る人との始めの遠さ（m） */
const COVER_STRAY_M = 4;
const COVER_FAR_M = 9;
/** 2 人目は、蹴る人のこれより近くにいるときだけ（m） */
const COVER_TWO_M = 3.6;
/** 蹴ったあと、これだけは次の用が無い人から選ぶ（秒）。そのあとに用がある人は、そのころの居場所が、ふさいだ所からこれより遠ければ選ばない（m。走って戻ることになる） */
const COVER_FREE_S = 1.3;
const COVER_BACK_M = 3.2;

/** シュート・クロスを蹴る瞬間に、いちばん近い守る人が、寄って足を伸ばす。first = 先に決まった 1 人（あれば、すぐそばの 2 人目を探す） */
export function cover(at: Strike & { t: number; seen: number; id: string; side: string }, all: readonly Duelist[], g: Ground, skip: ReadonlySet<string>, first: Act | null = null): Act | null {
  const frameOf = (t: number) => clamp(Math.round((t + g.leadIn) * FPS), 0, g.frames - 1);
  const kick = frameOf(at.t);
  const rival = all.find((p) => p.id === at.id)!;
  const near = all
    .filter((p) => p.side !== at.side && !skip.has(p.id))
    .map((p) => ({ p, d: len(p.x[kick] - g.ball.x[kick], p.z[kick] - g.ball.z[kick]) }))
    .filter((o) => o.d < (first ? COVER_TWO_M : COVER_FAR_M))
    .sort((u, v) => u.d - v.d);
  for (const { p } of near.slice(0, 3)) {
    let free = frameOf(at.seen);
    while (free < kick - 26 && !p.open(free * DT - g.leadIn, at.t + COVER_FREE_S)) free += 6;
    if (free >= kick - 26) continue;
    const base = { x: p.x.slice(), z: p.z.slice() };
    const stateAt = (i: number): State => {
      const [h, l] = [Math.min(g.frames - 1, i + 2), Math.max(0, i - 2)];
      return { x: base.x[i], z: base.z[i], vx: (base.x[h] - base.x[l]) / ((h - l) * DT), vz: (base.z[h] - base.z[l]) / ((h - l) * DT) };
    };
    const got = blockAt(at, kick, rival, p, all, g, free, COVER_STRAY_M, stateAt, first?.lunge);
    if (!got) continue;
    got.path.forEach((s, k) => ([p.x[got.join + k], p.z[got.join + k]] = [s.x, s.z]));
    const done = ride(p, g, got.l);
    const back = frameOf(at.t + COVER_FREE_S);
    if (!p.open(at.t, Infinity) && len(base.x[back] - done.s.x, base.z[back] - done.s.z) > COVER_BACK_M) {
      p.x.set(base.x);
      p.z.set(base.z);
      continue;
    }
    easeOff(p, all, g, base, done.i, done.s, 0.8, !p.open(done.i * DT - g.leadIn, Infinity));
    return { who: p.id, lunge: got.l, low: { from: got.join, to: got.l.zero + (got.l.skip ?? 0) } };
  }
  return null;
}
