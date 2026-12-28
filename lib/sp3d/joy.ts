/**
 * ゴールが決まったあとの、みんなの道すじ（正本は specs/sp3d-models.md §18-5）。three.js にも盤面の形にも依存しない。
 * 決めた人は、角の方へ走り抜けて（それではだれとも会えないときは、味方の方へ走って）、追いついた味方の方へ向き直る。早く着く 2 人のうち、よく向き合える味方と抱き合い、次の 2 人は、うしろから背中へ乗る。
 * 遠くの味方は、その場で喜んでから寄ってくる。入れられた側は、少し立ち尽くしてから、とぼとぼ歩き出す。
 */

import { offSprawl, type Sprawl } from "./keeper";

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;

interface Pace {
  /** いちばん速い所（m/s）と、速くなる・遅くなる加速（m/s²） */
  top: number;
  up: number;
  down: number;
  /** 曲がる速さの上限（ラジアン/秒）と、曲がるときに横へかかる加速の上限（m/s²） */
  turn: readonly [number, number];
}
const HERO: Pace = { top: 6.2, up: 5.4, down: 4.2, turn: [3.4, 5.6] };
const MATE: Pace = { top: 6.8, up: 5.8, down: 4.4, turn: [4.8, 5.8] };
/** 近いのに輪へ入り切れない味方。まわりまで走って寄る。速さは人ごとに散らす（m/s） */
const NEAR: Pace = { top: 0, up: 4.8, down: 3, turn: [4.2, 5.2] };
const NEAR_MPS = [4.3, 5.6];
/** 遠くから寄ってくる味方。速さは人ごとに散らす（m/s） */
const FAR: Pace = { top: 0, up: 2.6, down: 2.2, turn: [2.6, 3.6] };
const FAR_MPS = [2.1, 4.4];
/** 同じく、緩める急さ（m/s²）と、終わりまでに行ける道のりのどこまでを目当てにするか（割合。1 を超える人は、終わりにもまだ寄っている） */
const FAR_DOWN = [1.4, 2.8];
const FAR_SHARE = [0.45, 1.1];
/** とぼとぼ歩く人の速さ（m/s。人ごとに散らす）と、喜んでいる輪から離れる人の速さ・短くても歩く長さ（m） */
const SAD_MPS = [0.95, 1.4];
const SAD_LEAVE_MPS = 1.5;
const SAD_LEAVE_M = 3.4;
/** 同じく、曲がる速さ（ラジアン/秒）と横の加速（m/s²）の上限。歩きで速く曲がると、脚が交差する */
const SAD_TURN = [1.4, 1] as const;
/** 立っている人は、動き出すこれだけ前から、行く方へ向き直る（コマ） */
const TURN_LEAD = 24;
/** 点が入って駆け寄る味方は、走り出しながら向き直る（コマ） */
const MATE_LEAD = 9;
/** これより速ければ、もう動いている（m/s） */
const MOVING_MPS = 0.5;
/** 曲がり始めの急さ（ラジアン/秒²） */
const TURN_UP = 16;
/** 大きく向きを変えている間は、速さをこれだけ落とす（割合）。逆へ戻る人は、ほとんど止まってから向きを変える */
const TURN_SLOW = 0.55;
const TURN_BACK = 0.3;
/** 終わりのコマより、これだけ前に止まり終える（秒） */
const REST_S = 0.35;
/** ほかの人・倒れているキーパー・ゴールの柱から、これだけ離れて通る（m）。キーパーは体が長いので、重く見る */
const CLEAR = { man: 1.25, keeper: 1.9, post: 0.9 };
const KEEPER_COST = 3;
/** 倒れた・ひざをついたキーパーの体（手足の先まで）から、これだけ離れて通る（m。[近いほど選ばない, またぐことになるので選ばない]）と、その重さ */
const SPRAWL_OFF = { m: [1.15, 0.6], cost: [3, 5] };
const THROUGH_M = 0.75;
/** 体の広がりを見るのは、キーパーの基準点がこれより近いときだけ（m） */
const SPRAWL_NEAR_M = 3.4;
/** 輪に加わる道の通りにくさが、これより大きいなら（だれかの体を通り抜ける）、加わらずに、まわりへ行く */
const THROUGH_MAX = 6;
/** 決めた人のまわりで、味方が止まる所（m）と、味方どうしの間の角度 */
const RING_M = 1.35;
const RING_STEP_M = 0.2;
const RING_GAP = 58 * DEG;
/** 遠くから寄る味方が止まる所と、走って寄る味方が止まる所（輪の真ん中から。m） */
const FAR_RING_M = [2.3, 4.6];
const NEAR_RING_M = [1.8, 2.6];
/**
 * 抱き合う 2 人の立ち方。決めた人から見た、飛び込む味方の基準点（左へ x、前へ z）と、あとから乗る人の立つ所
 * （join。2 人のそれぞれから見て、右のうしろ・左のうしろ。そこから内へ yaw だけ向く）。動き hug_a〜hug_d と同じ寸法（m）
 */
const HUG = { x: -0.155, z: 0.47 };
const JOIN = [
  { form: "c", x: -0.33, z: -0.35, yaw: 34 * DEG },
  { form: "d", x: 0.3, z: -0.3, yaw: -30 * DEG },
] as const;
/** 走って来た勢いで、受けた人がさがる量（m）と、止まるまで（秒）。あとから乗る人が、着いてから進む量（m） */
const PUSH = { m: 0.28, s: 0.52, side: 0.2 };
/** 受けた人は、当たるこれだけ前からさがり始めて、同じだけあとに、飛び込んだ人と同じ速さになる（コマ） */
const TAKE_F = 11;
/** 抱き付く人が、当たるこれだけ前（コマ）に、決めた人の正面をまたいで左側（左右を返した形では、右側）にいるときと、走って来た向きが、組む向きからこれだけ外れているときの、選びにくさ（1m・1 ラジアンあたり） */
const CROSS = { f: 12, turn: 25 * DEG, cost: 4 };
/** 抱き付く人は、相手の右（左右を返した形では、左）の肩の前（組むときの横の位置より、これだけ外。m）を通る。頭と頭がぶつかる所を通らない。[寄り始め, 戻り始め（当たる前）, 戻り終わり（当たった後）]（コマ） */
const ASIDE = { f: [44, 14, 14], m: 0.175 };
/** 抱き付く人は、当たるまで緩めない（減速。m/s²） */
const LEAP_DOWN = 5.6;
/** あとから乗られた輪が、押されて戻る量（m）と、[押される, 止まっている, 戻る] 時間（秒） */
const SHOVE = { m: 0.12, s: [0.3, 0.05, 0.6] };
/** 組んだあと、左右に揺れる量（m）・始まり・1 往復の長さ（秒。動き hug_a・hug_b の踏み替えと同じ拍。左右を返した形では、逆の側から）と、輪ごと回る速さ（ラジアン/秒）・始まり（秒） */
const SWAY = { m: 0.05, from: 1.8, dur: 1.36 };
const ROLL = { rate: 12 * DEG, from: 0.4 };
/** 抱き合う相手どうしは、当たるこれだけ前から、近付いてよい（コマ）。それまでは、ほかの人と同じようによける */
const HUG_NEAR = 34;
/** 3 人目からが乗るのは、2 人が受け止め終わってから（当たってから。コマ） */
const JOIN_F = 34;
/** あとから乗る人は、走って来た向きのまま腕を伸ばし、当たる前から後ろへかけて、組む向きへ回る（[当たる前, 後ろ]。コマ）。そのうち、この間に回る割合 */
const JOIN_TURN = { f: [30, 12], part: 0.8 };
/** 決めた人が、走り出してから止まるまで（秒）。この中から、味方の着く頃に合うものを選ぶ */
const HERO_S = [1, 1.3, 1.6, 1.9, 2.2, 2.6, 3.1];
/** 決めた人の行く先は、味方がこの速さで走って着く所を選ぶ（m/s。[決めた人があまり走らない, よく走る]。よく走るなら、並んで追う人も速い）。足りない 1m/s あたりの、選びにくさ */
const CHASE_MPS = [4, 3.3];
const STROLL_COST = 0.5;
/** 決めた人は、これだけは走り抜ける（m）。足りない 1m あたりの、選びにくさ */
const DASH = { m: 10, cost: 0.36 };
/** 会うのは、走り出してからこの頃まで（秒）。それまでと、それを過ぎてからの、1 秒あたりの選びにくさ */
const MEET = { s: 2.4, before: 0.12, after: 0.9 };
/** 輪になる所は、相手から離れた所を選ぶ。[離れたい長さ（m）, 足りない 1m あたりの選びにくさ] */
const APART = { keeper: [6, 0.35], man: [3.4, 0.3] } as const;
/** 倒れているキーパーのすぐ横（これより近い所。m）では、輪にならない。足りない 1m あたりの選びにくさ */
const BESIDE = { m: 3.2, cost: 3 };
/** 抱き付いた人の道すじを、当たるコマの前後でならす幅（コマ） */
const SOFT_F = 6;
/** 抱き合える道が見つかるまで、決めた人の道を、よい順にいくつまで試すか */
const TRY_MAX = 10;
/** 味方の方へ走る道は、ほかの道をみんな試したあとに（選びにくさの足し） */
const TOWARD_COST = 100;
/** 抱き合ってから見せる時間（秒）。[2 人, あとから乗る人]。これより残りが短ければ、まわりに集まるだけ */
const HUG_SEE_S = [1, 0.5];
/** 2 人のまわりを回って加わるときに、2 人の真ん中から離れて通る量（m） */
const ROUND_M = 1.05;
/** 入れられた側が、喜んでいる輪の真ん中から離れる量（m） */
const SAD_AWAY_M = 4.2;
/** 歩き出してからこれだけたったら（コマ）、輪の近くにいない道を選ぶ */
const SAD_CLEAR_F = 70;

export interface Place {
  x: Float32Array;
  z: Float32Array;
}

export interface Runner {
  id: string;
  /** 走り始めるコマ */
  from: number;
  /** そのとき立っていれば、向いている方 */
  yaw: number;
}

export interface JoyInput {
  frames: number;
  places: ReadonlyMap<string, Place>;
  keepers: ReadonlySet<string>;
  /** 倒れた・ひざをついたキーパーの体の広がり */
  sprawls: ReadonlyMap<string, Sprawl>;
  hero: Runner;
  /** 追いかける味方 */
  mates: readonly Runner[];
  /** 輪に入らない味方。luck（0〜1）で、速さと止まる所を散らす。near = 近くにいた人は、走って寄る */
  far: readonly (Runner & { luck: number; near: boolean })[];
  /** 入れられた側。luck で、向きと速さを散らす。walk = 歩く長さ（m。0 の人は歩かない）。輪が近い人は、soon のコマから離れる */
  sad: readonly (Runner & { luck: number; walk: number; soon: number })[];
  /** 決まったゴールの線と、ゴールの幅・ピッチの半分の大きさ（m） */
  goalZ: number;
  goalW: number;
  halfW: number;
  halfL: number;
}

/** 抱き合う形は、左右を入れかえたもの（_m）と、来る側に合う方を使う */
type HugClip = `hug_${"a" | "b" | "c" | "d"}${"" | "_m"}`;
/** 抱き合う人の、動きの名前・当たるコマ・立つ所と向き。spin = 輪ごと回る分の、向きの足し（コマごと） */
export interface Hug {
  clip: HugClip;
  at: number;
  x: number;
  z: number;
  yaw: number;
  /** このコマからは、輪の中の人どうしが近付いてよい */
  near: number;
  spin: Float32Array;
}

/** 走って喜ぶ人（glad）・とぼとぼ歩く人の、動き始めるコマと、そのあと目を向ける所 */
export interface Joy {
  glad: boolean;
  from: number;
  /** 動き出す前に、行く方へ向き直る（コマ） */
  lead: number;
  lookX: Float32Array;
  lookZ: Float32Array;
  hug: Hug | null;
}

interface Spot {
  x: number;
  z: number;
}

const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number): number => {
  let v = (a + Math.PI) % (Math.PI * 2);
  if (v < 0) v += Math.PI * 2;
  return v - Math.PI;
};
/** 基準点 p で yaw の方を向く人から見て、左へ x・前へ z の所 */
const beside = (p: Spot, yaw: number, x: number, z: number): Spot => ({ x: p.x + Math.cos(yaw) * x + Math.sin(yaw) * z, z: p.z - Math.sin(yaw) * x + Math.cos(yaw) * z });

interface Path extends Place {
  heading: Float32Array;
  /** 曲がった角度の合計（ラジアン） */
  bend: number;
}

/** いまの速さ（m/s）と、進んでいる向き */
function going(p: Place, i: number): [number, number] {
  const b = Math.max(0, i - 4);
  const dt = Math.max(1, i - b) * DT;
  const [vx, vz] = [(p.x[i] - p.x[b]) / dt, (p.z[i] - p.z[b]) / dt];
  return [len(vx, vz), Math.atan2(vx, vz)];
}

interface RunOptions {
  /** 動き出す前に、行く方へ向き直っている */
  turned?: boolean;
  /** このコマまでに止まる */
  until?: number;
  /** 目当てがこの円の向こうなら、まわりを回る */
  round?: Spot;
}

/** いまの速さと向きから、目当て（to）へ向かって走り、終わりまでに止まる。from のコマから終わりまで */
function run(p: Place, r: Runner, frames: number, to: Spot, pace: Pace, o: RunOptions = {}): Path {
  const n = frames - r.from;
  const out: Path = { x: new Float32Array(n), z: new Float32Array(n), heading: new Float32Array(n), bend: 0 };
  let x = p.x[r.from];
  let z = p.z[r.from];
  const [speed, way] = going(p, r.from);
  let s = speed;
  let h = s > MOVING_MPS ? way : o.turned ? Math.atan2(to.x - x, to.z - z) : r.yaw;
  let w = 0;
  /** 後ろへ向き直っている間は、始めに選んだ側へ回り続ける */
  let side = 0;
  /** 着いた。行き過ぎても、戻らずに、そこで止まる */
  let there = false;
  let was = Infinity;
  const until = o.until ?? frames - 1 - REST_S * FPS;
  for (let k = 0; k < n; k++) {
    out.x[k] = x;
    out.z[k] = z;
    out.heading[k] = h;
    const left = len(to.x - x, to.z - z);
    let aim = Math.atan2(to.x - x, to.z - z);
    if (o.round) {
      const [cx, cz] = [o.round.x - x, o.round.z - z];
      // 円の、目当てのある側へ出るまでは、円に触れる向きへ
      const off = wrap(Math.atan2(-cx, -cz) - Math.atan2(to.x - o.round.x, to.z - o.round.z));
      const open = Math.asin(Math.min(1, ROUND_M / Math.max(0.1, len(cx, cz))));
      const c = Math.atan2(cx, cz);
      if (Math.abs(off) > 50 * DEG && Math.abs(wrap(aim - c)) < open) aim = c + (off > 0 ? open : -open);
    }
    there ||= left < 0.1 || (left < 0.45 && left > was);
    was = left;
    let d = left > 0.25 && !there ? wrap(aim - h) : 0;
    if (Math.abs(d) < 70 * DEG) side = 0;
    else if (!side && Math.abs(d) > 100 * DEG) side = Math.sign(d);
    if (side * d < 0) d += side * Math.PI * 2;
    const rest = Math.max(0, (until - r.from - k) * DT);
    // 近くの目当てへは、曲がり切れる速さで（速すぎると、まわりを回り続ける）
    const fit = (pace.turn[0] * 0.8 * left) / (2 * Math.max(0.05, Math.sin(Math.min(Math.abs(d), Math.PI / 2))));
    const most = there ? 0 : Math.min(pace.top, fit, pace.down * 0.92 * rest, Math.sqrt(2 * pace.down * 0.85 * left));
    s += clamp(most * (1 - TURN_SLOW * smooth((Math.abs(d) - 35 * DEG) / (70 * DEG)) - TURN_BACK * smooth((Math.abs(d) - 95 * DEG) / (45 * DEG))) - s, -pace.down * DT, pace.up * DT);
    const rate = Math.min(pace.turn[0], pace.turn[1] / Math.max(s, 0.6));
    w += clamp(clamp(d * 4.5, -rate, rate) - w, -TURN_UP * DT, TURN_UP * DT);
    h += w * DT;
    out.bend += Math.abs(w) * DT;
    x += Math.sin(h) * s * DT;
    z += Math.cos(h) * s * DT;
  }
  return out;
}

/** ぐるっと回る道すじは選ばない（目当てが近いと、そのまわりを回り続けることがある） */
const loops = (path: Path): number => Math.max(0, path.bend - 110 * DEG) * 0.8;

/** 勢いのまま当たるコマ（道すじの中の番号）：目当て to の、reach 手前。着かなければ -1 */
function strike(path: Path, to: Spot, reach: number): number {
  for (let k = 0; k < path.x.length; k++) if (len(path.x[k] - to.x, path.z[k] - to.z) <= reach) return k;
  return -1;
}

/** 当たるコマ k を want まで遅らせる：ゆっくり走ったことにして、道すじの時間を伸ばす */
function delay(path: Path, k: number, want: number): void {
  if (want <= k || k < 2) return;
  const [x, z, h] = [path.x.slice(), path.z.slice(), path.heading.slice()];
  const n = x.length;
  // 走り始めと当たるときの速さは、なるべく変えない
  const at = (i: number): number => {
    const u = i / want;
    return i >= want ? i - want + k : want * u * (1 - u) * (1 - 2 * u) + k * u * u * (3 - 2 * u);
  };
  for (let i = 0; i < n; i++) {
    const f = clamp(at(i), 0, n - 1);
    const a = Math.floor(f);
    const b = Math.min(n - 1, a + 1);
    path.x[i] = x[a] + (x[b] - x[a]) * (f - a);
    path.z[i] = z[a] + (z[b] - z[a]) * (f - a);
    path.heading[i] = h[a];
  }
}

/** 当たるコマ k に from、そのあと to で止まるように、道すじを直す（当たるときの速さは変えない） */
function land(path: Path, k: number, from: Spot, to: Spot): void {
  const [ex, ez] = [from.x - path.x[k], from.z - path.z[k]];
  const b = Math.max(0, k - 3);
  const [vx, vz] = [(path.x[k] - path.x[b]) / Math.max(1, k - b), (path.z[k] - path.z[b]) / Math.max(1, k - b)];
  for (let i = Math.max(0, k - 40); i < k; i++) {
    const w = smooth((i - k + 40) / 40);
    path.x[i] += ex * w;
    path.z[i] += ez * w;
  }
  const n = PUSH.s * FPS;
  for (let i = k; i < path.x.length; i++) {
    const u = Math.min(1, (i - k) / n);
    const w = smooth(u);
    const go = u * (1 - u) * (1 - u) * n;
    path.x[i] = from.x + (to.x - from.x) * w + vx * go;
    path.z[i] = from.z + (to.z - from.z) * w + vz * go;
  }
}

/** 当たるコマ k の前後の道を、yaw を向いて待つ人の、右の肩の前へ寄せる（at = 当たる所。hand = -1 なら左の肩） */
function aside(path: Path, k: number, at: Spot, yaw: number, hand: number): void {
  const [c, s] = [Math.cos(yaw) * hand, Math.sin(yaw) * hand];
  const [from, back, end] = ASIDE.f;
  for (let i = Math.max(0, k - from); i < Math.min(path.x.length, k + end); i++) {
    const want = ASIDE.m * smooth((k + end - i) / (back + end));
    // 当たったあとは、前後の動きだけを残して、横は want のとおりに
    const over = i < k ? (path.x[i] - at.x) * c - (path.z[i] - at.z) * s + want : want;
    // もう外にいる人は、寄せない（境目で向きが折れないように、なめらかに）
    const w = ((over + Math.hypot(over, want)) / 2) * smooth((i - k + from) / (from - back));
    path.x[i] -= c * w;
    path.z[i] += s * w;
  }
}

/** 当たるコマ k の前後をならす。斜めに来た人は、当たったとたんに横の速さが消えて、体ががくんと折れる */
function soften(path: Path, k: number): void {
  const n = path.x.length;
  const [x, z] = [path.x.slice(), path.z.slice()];
  for (let i = Math.max(SOFT_F, k - 2 * SOFT_F); i < Math.min(n - SOFT_F, k + 2 * SOFT_F); i++) {
    let [sx, sz] = [0, 0];
    for (let j = i - SOFT_F; j <= i + SOFT_F; j++) {
      sx += x[j];
      sz += z[j];
    }
    // 端へ行くほど、もとの道に戻す
    const w = smooth(2 - Math.abs(i - k) / SOFT_F);
    path.x[i] += (sx / (2 * SOFT_F + 1) - x[i]) * w;
    path.z[i] += (sz / (2 * SOFT_F + 1) - z[i]) * w;
  }
}

/** 抱き付く味方と、その道すじ・当たるコマ・向き・当たる所と行き着く所 */
interface Pick {
  r: Runner;
  path: Path;
  at: number;
  yaw: number;
  /** 1 = 決めた人の右の肩の側に頭を通す形、-1 = 左右を入れかえた形 */
  hand: 1 | -1;
  hit: Spot;
  to: Spot;
  cost: number;
}

export function celebrate(q: JoyInput): Map<string, Joy> {
  const { frames, places, hero } = q;
  const out = new Map<string, Joy>();
  const inside = Math.sign(q.goalZ) || 1;
  /** 道すじの通りにくさ：ほかの人・柱に近い所と、ピッチの外 */
  const trouble = (id: string, r: Runner, path: Path, skip: ReadonlySet<string>, until = 0): number => {
    // skip の人は、until のコマからあとは数えない（抱き合いに行く相手。そこまでは、ほかの人と同じようによける）
    let sum = 0;
    for (let k = 0; k < path.x.length; k += 4) {
      const [x, z] = [path.x[k], path.z[k]];
      for (const [other, o] of places) {
        if (other === id || (skip.has(other) && r.from + k >= until)) continue;
        const gk = q.keepers.has(other);
        const clear = gk ? CLEAR.keeper : CLEAR.man;
        const d = len(x - o.x[r.from + k], z - o.z[r.from + k]);
        // 走り始めから近くにいる人は、離れるまで数えない
        if (d < clear) sum += (1 - d / clear) * (1 - d / clear) * Math.min(1, k / 24) * (gk ? KEEPER_COST : 0.8);
        // 体が重なるほど近い所は、通らない
        if (d < THROUGH_M) sum += (1 - d / THROUGH_M) * Math.min(1, k / 24) * 4;
        const low = gk && d < SPRAWL_NEAR_M ? q.sprawls.get(other) : undefined;
        if (low?.far[r.from + k]) {
          const off = offSprawl(low, r.from + k, x, z);
          SPRAWL_OFF.m.forEach((m, j) => {
            if (off < m) sum += (1 - off / m) * SPRAWL_OFF.cost[j] * Math.min(1, k / 24);
          });
        }
      }
      for (const side of [-1, 1]) {
        const d = len(x - (side * q.goalW) / 2, z - q.goalZ);
        if (d < CLEAR.post) sum += (1 - d / CLEAR.post) * 1.5;
      }
      sum += Math.max(0, Math.abs(x) - q.halfW - 0.4) * 0.6 + Math.max(0, z * inside - (q.goalZ * inside - 0.5)) * 1.2;
    }
    return sum;
  };
  const write = (r: Runner, path: Path, glad: boolean, lead: number, lookX: Float32Array, lookZ: Float32Array, hug: Hug | null = null) => {
    const p = places.get(r.id)!;
    p.x.set(path.x, r.from);
    p.z.set(path.z, r.from);
    out.set(r.id, { glad, from: r.from, lead, lookX, lookZ, hug });
  };
  /** 行く先の、ずっと向こう */
  const beyond = (r: Runner, path: Path): [Float32Array, Float32Array] => {
    const lookX = new Float32Array(frames);
    const lookZ = new Float32Array(frames);
    for (let i = r.from; i < frames; i++) {
      const k = i - r.from;
      lookX[i] = path.x[k] + Math.sin(path.heading[k]) * 12;
      lookZ[i] = path.z[k] + Math.cos(path.heading[k]) * 12;
    }
    return [lookX, lookZ];
  };

  const me = places.get(hero.id);
  if (!me || hero.from > frames - 40) return out;
  const x0 = me.x[hero.from];
  const z0 = me.z[hero.from];
  const b = Math.max(0, hero.from - 4);
  const v0 = [me.x[hero.from] - me.x[b], me.z[hero.from] - me.z[b]];
  const facing = len(v0[0], v0[1]) > 0.5 * 4 * DT ? Math.atan2(v0[0], v0[1]) : hero.yaw;
  const mates = q.mates.filter((r) => places.has(r.id) && r.from <= frames - 40);
  /** その味方が、そこへ着くコマの見当 */
  const guess = (r: Runner, to: Spot): number => {
    const p = places.get(r.id)!;
    return r.from + (len(p.x[r.from] - to.x, p.z[r.from] - to.z) / (MATE.top * 0.92) + 0.65) * FPS;
  };

  const foes = new Set([...q.keepers, ...q.sad.map((o) => o.id)].filter((id) => id !== hero.id && places.has(id)));
  /* 決めた人の行く先と、止まるコマ。味方の着く頃に、ちょうど止まる所を選ぶ */
  const courses: { path: Path; cost: number; until: number }[] = [];
  const plot = (to: Spot, extra: number) => {
    const turn = Math.abs(wrap(Math.atan2(to.x - x0, to.z - z0) - facing));
    const base = turn * 0.25 + len(to.x - x0, to.z - z0) * 0.02 + Math.max(0, 6 - len(to.x - x0, to.z - z0)) * 0.3 + extra;
    for (const s of mates.length ? HERO_S : [Infinity]) {
      const until = Math.min(frames - 1 - REST_S * FPS, hero.from + s * FPS);
      const path = run(me, hero, frames, to, HERO, { until });
      const n = path.x.length;
      const end = { x: path.x[n - 1], z: path.z[n - 1] };
      let cost = base + trouble(hero.id, hero, path, new Set()) + loops(path) * 0.3;
      if (mates.length) {
        const first = Math.min(...mates.map((r) => guess(r, end)));
        // 待ちぼうけも、追いつかれてから走り続けるのも、選ばない。早く会えるほどよい
        const wait = (Math.max(first, until) - hero.from) * DT;
        cost += (Math.max(0, first - until) * 0.7 + Math.max(0, until - first) * 0.6) * DT + wait * MEET.before + Math.max(0, wait - MEET.s) * MEET.after;
        // 味方が、歩いて間に合ってしまう所は選ばない（遠い人は、もともと走る）
        const met = Math.max(first, until);
        const dash = len(end.x - x0, end.z - z0);
        const chase = CHASE_MPS[0] + (CHASE_MPS[1] - CHASE_MPS[0]) * smooth((dash - 3) / 3);
        mates.forEach((r) => {
          const p = places.get(r.id)!;
          const mps = len(p.x[r.from] - end.x, p.z[r.from] - end.z) / Math.max(0.3, (met - r.from) * DT + (guess(r, end) > first ? JOIN_F * DT : 0));
          cost += Math.max(0, chase - mps) * STROLL_COST;
        });
        // 走り抜ける所も見せたい
        cost += Math.max(0, DASH.m - dash) * DASH.cost;
        // 倒れている相手キーパーや、立ち尽くす相手のそばでは、喜ばない
        for (const id of foes) {
          const [m, c] = q.keepers.has(id) ? APART.keeper : APART.man;
          const o = places.get(id)!;
          const near = len(end.x - o.x[Math.round(until)], end.z - o.z[Math.round(until)]);
          cost += Math.max(0, m - near) * c + (q.keepers.has(id) ? Math.max(0, BESIDE.m - near) * BESIDE.cost : 0);
        }
      }
      courses.push({ path, cost, until });
      if (until >= frames - 1 - REST_S * FPS) break;
    }
  };
  for (const side of [-1, 1]) for (const back of [4, 9, 15, 22]) plot({ x: side * (q.halfW - 1.5), z: q.goalZ - inside * back }, 0);
  // 角へ走ると、だれとも会えないときは、味方の方へ走る
  for (const r of mates) plot({ x: places.get(r.id)!.x[hero.from], z: places.get(r.id)!.z[hero.from] }, TOWARD_COST);
  courses.sort((a, b) => a.cost - b.cost);
  let { path: course, until: stop } = courses[0];
  const n = course.x.length;
  let spot = { x: 0, z: 0 };
  /** 着く順の味方 */
  let order: { r: Runner; at: number }[] = [];
  /** 決めた人を、k 番目の道で走らせる */
  const lead = (k: number) => {
    ({ path: course, until: stop } = courses[k]);
    spot = { x: course.x[n - 1], z: course.z[n - 1] };
    write(hero, course, true, 0, ...beyond(hero, course));
    order = mates.map((r) => ({ r, at: guess(r, spot) })).sort((a, b) => a.at - b.at);
  };

  /* 早く着く 2 人のうち、よく向き合える味方と、抱き合う。向き合えるように、決めた人は、来る方へ向き直る */
  /** 輪の中の人 */
  const group = new Set([hero.id]);
  /** あとから乗る人の立つ所・向き・動きと、だれの背中か（0 = 決めた人、1 = 飛び込んだ人） */
  let sides: (Spot & { yaw: number; clip: Hug["clip"]; on: number })[] = [];
  /** 正面から来る人とは、点ごとに違う側で組む */
  const luck = Math.sin(x0 * 3.7 + z0 * 1.9 + q.goalZ) < 0 ? -1 : 1;
  /** 2 人が当たるコマ */
  let pair = Infinity;
  /** あとから乗られたコマと、押される向き */
  const shoves: { at: number; x: number; z: number }[] = [];
  /** 今の道の終わりで、早く着く 2 人のうち、よく向き合える方を選ぶ。だれも合わなければ null */
  const meet = (): Pick | null => {
    let pick: Pick | null = null;
    for (const { r } of order.slice(0, 2)) {
      const p = places.get(r.id)!;
      const come = Math.atan2(p.x[r.from] - spot.x, p.z[r.from] - spot.z);
      for (const off of [0, 25, -25, 50, -50]) {
        const yaw = come + off * DEG;
        // 右から来る人とは右で、左から来る人とは左で組む
        const hand = off ? (Math.sign(off) as 1 | -1) : luck;
        const hit = beside(spot, yaw, HUG.x * hand, HUG.z);
        const to = beside(hit, yaw, 0, -PUSH.m);
        for (const top of [MATE.top, 5, 4.3, 3.6, 3]) {
          const path = run(p, r, frames, to, { ...MATE, top, down: LEAP_DOWN }, { turned: true });
          const k = strike(path, to, PUSH.m);
          if (k < 0) break;
          // 決めた人が止まるまでは、当たらない
          const at = Math.max(r.from + k, stop - 2);
          const wait = at - r.from - k;
          // 待つ分を入れた道すじで、すれ違いを見る
          delay(path, k, at - r.from);
          // 組む側から来る（反対から来ると、当たる前に、顔と顔がすれ違う）
          const b = Math.max(0, at - r.from - CROSS.f);
          const cross = Math.max(0, ((path.x[b] - spot.x) * Math.cos(yaw) - (path.z[b] - spot.z) * Math.sin(yaw)) * hand - HUG.x);
          // 走って来た向きのまま当たる（横を通り過ぎてから振り向いて抱き付くことにならない）
          const bias = Math.abs(wrap(path.heading[Math.min(n - 1, at - r.from)] - yaw - Math.PI));
          const cost = trouble(r.id, r, path, group, at - HUG_NEAR) + loops(path) + cross * CROSS.cost + Math.max(0, bias - CROSS.turn) * CROSS.cost + Math.abs(off) * 0.008 + (at - stop) * DT * 0.8 + wait * DT * 1.5 + Math.max(0, Math.abs(wrap(yaw - course.heading[n - 1])) - 100 * DEG) * 0.35;
          if (frames - at > HUG_SEE_S[0] * FPS && bias < 60 * DEG && path.bend < 230 * DEG && wait < k * 0.9 && (!pick || cost < pick.cost)) pick = { r, path, at, yaw, hand, hit, to, cost };
          // もう間に合っていれば、これより遅くは走らない
          if (!wait) break;
        }
      }
    }
    return pick;
  };
  // 向きの合う味方がいなければ、決めた人が、次によい道を走る
  let pick: Pick | null = null;
  const toward = courses.findIndex((c) => c.cost > TOWARD_COST);
  for (let k = 0; !pick && mates.length && k < courses.length; k++) {
    if (k >= TRY_MAX && k < toward) continue;
    lead(k);
    pick = meet();
  }
  if (!pick) lead(0);
  /** 輪の真ん中 */
  let middle: Spot = spot;
  /** 輪の中の人の、輪が動く前の道すじと、当たるコマ、そのころに回る角度 */
  const members: { id: string; x: Float32Array; z: Float32Array; at: number; turn: number }[] = [];
  const join = (id: string, at: number, turn = 0) => members.push({ id, x: places.get(id)!.x.slice(), z: places.get(id)!.z.slice(), at, turn });
  if (pick) {
    const { r, path, at, yaw, hand, hit, to } = pick;
    const form = (c: "a" | "b" | "c" | "d"): HugClip => `hug_${c}${hand > 0 ? "" : "_m"}`;
    land(path, at - r.from, hit, to);
    aside(path, at - r.from, hit, yaw, hand);
    soften(path, at - r.from);
    const near = at - HUG_NEAR;
    write(r, path, true, MATE_LEAD, me.x, me.z, { clip: form("b"), at, near, ...to, yaw: wrap(yaw + Math.PI), spin: new Float32Array(frames) });
    // 受けた人は、飛び込んだ人の勢いのまま、いっしょにさがる
    const back = beside(spot, yaw, 0, -PUSH.m);
    const p = places.get(r.id)!;
    // 当たる少し前からさがり始め、当たるときに半分、そのあと同じ速さになる
    let [bx, bz] = [0, 0];
    const lean = at - TAKE_F;
    for (let i = lean; i < frames; i++) {
      const w = smooth((i - lean) / (2 * TAKE_F));
      bx += (p.x[i] - p.x[i - 1]) * w;
      bz += (p.z[i] - p.z[i - 1]) * w;
      me.x[i] += bx;
      me.z[i] += bz;
    }
    // さがり終わりの立つ所を合わせる
    const [ex, ez] = [back.x - me.x[frames - 1], back.z - me.z[frames - 1]];
    for (let i = lean; i < frames; i++) {
      const w = smooth((i - lean) / (PUSH.s * FPS + TAKE_F));
      me.x[i] += ex * w;
      me.z[i] += ez * w;
    }
    const { lookX, lookZ } = out.get(hero.id)!;
    // 止まる少し前から、来る味方を見る
    for (let i = Math.max(hero.from, stop - 50); i < frames; i++) {
      const w = smooth((i - stop + 50) / 26);
      lookX[i] += (p.x[i] - lookX[i]) * w;
      lookZ[i] += (p.z[i] - lookZ[i]) * w;
    }
    out.get(hero.id)!.hug = { clip: form("a"), at, near, ...back, yaw: wrap(yaw), spin: new Float32Array(frames) };
    group.add(r.id);
    pair = at;
    middle = beside(back, yaw, (HUG.x / 2) * hand, HUG.z / 2);
    [{ p: back, way: yaw }, { p: to, way: yaw + Math.PI }].forEach(({ p, way }, on) => {
      for (const j of JOIN) sides.push({ ...beside(p, way, j.x * hand, j.z), yaw: wrap(way + j.yaw * hand), clip: form(j.form), on });
    });
    join(hero.id, at);
    join(r.id, at);
  }

  /* 次に着く人は、うしろから 2 人の背中へ、勢いのまま乗る。もう空きが無い・間に合わない人は、まわりに集まる */
  const ahead = pick ? pick.yaw : course.heading[n - 1];
  const taken: number[] = [];
  order.forEach(({ r }, j) => {
    if (r === pick?.r) return;
    const p = places.get(r.id)!;
    let found: { path: Path; at: number; cost: number; s: number } | null = null;
    // 先に加わる人とすれ違うときは、速さを変えて、ぶつからない間を選ぶ
    sides.forEach((to, s) => {
      for (const top of [MATE.top, 4.9, 4.1, 3.4, 2.8]) {
        const path = run(p, r, frames, to, { ...MATE, top, down: LEAP_DOWN }, { turned: true, round: middle });
        const k = strike(path, to, PUSH.side);
        if (k < 0) break;
        const at = Math.max(r.from + k, pair + JOIN_F + 7 * j);
        const wait = at - r.from - k;
        // 待つ分を入れた道すじで、すれ違いを見る
        delay(path, k, at - r.from);
        const block = trouble(r.id, r, path, group, at - HUG_NEAR);
        if (block > THROUGH_MAX) continue;
        // 早く、待たずに、走って来た向きのまま乗れる所を選ぶ
        const cost = block + loops(path) + (at - pair) * DT * 0.5 + wait * DT * 1.5 + Math.abs(wrap(path.heading[at - r.from] - to.yaw)) * 0.3;
        if (frames - at > HUG_SEE_S[1] * FPS && path.bend < 250 * DEG && wait < k * 0.9 && (!found || cost < found.cost)) found = { path, at, cost, s };
      }
    });
    const side = found as { path: Path; at: number; s: number } | null;
    if (side) {
      const to = sides[side.s];
      // 1 人の背中には、1 人だけ
      sides = sides.filter((o) => o.on !== to.on);
      const { path, at } = side;
      const near = at - HUG_NEAR;
      const k = at - r.from;
      const l = len(path.x[k] - to.x, path.z[k] - to.z) || 1;
      land(path, k, { x: to.x + ((path.x[k] - to.x) / l) * PUSH.side, z: to.z + ((path.z[k] - to.z) / l) * PUSH.side }, to);
      write(r, path, true, MATE_LEAD, me.x, me.z, { clip: to.clip, at, near, x: to.x, z: to.z, yaw: to.yaw, spin: new Float32Array(frames) });
      group.add(r.id);
      join(r.id, at, wrap(to.yaw - path.heading[Math.max(0, k - JOIN_TURN.f[0])]) * JOIN_TURN.part);
      shoves.push({ at, x: Math.sin(to.yaw), z: Math.cos(to.yaw) });
      return;
    }
    const from = Math.atan2(p.x[r.from] - middle.x, p.z[r.from] - middle.z);
    let near: { path: Path; cost: number; at: number } | null = null;
    const ring = RING_M + RING_STEP_M * j + (pick ? 0.3 : 0);
    // 遠くて着き切らない人は、ほかの人のいない横へふくらんで走る
    const wide = len(p.x[r.from] - middle.x, p.z[r.from] - middle.z) > 6 ? [0, 2.5, -2.5, 5, -5] : [0];
    for (const off of [0, 30, -30, 60, -60, 95, -95, 130, -130]) {
      const at = from + off * DEG;
      if (taken.some((o) => Math.abs(wrap(o - at)) < RING_GAP)) continue;
      for (const w of wide) {
        const to = { x: middle.x + Math.sin(at) * ring + Math.cos(from) * w, z: middle.z + Math.cos(at) * ring - Math.sin(from) * w };
        // 間に合わない人は、終わりのコマに合わせて止まらない（みんなが同じ減り方で止まってしまう）
        const path = run(p, r, frames, to, { ...MATE, down: MATE.down - 0.7 * j }, { turned: true, until: frames + 4 * FPS });
        // 決めた人の目の前は空けておく
        const cost = trouble(r.id, r, path, new Set([hero.id])) + loops(path) + Math.abs(off) * 0.006 + Math.abs(w) * 0.12 + (pick ? 0 : Math.max(0, 1 - Math.abs(wrap(at - ahead)) / (55 * DEG)) * 1.5);
        if (!near || cost < near.cost) near = { path, cost, at };
      }
    }
    // 逆へ走っていて大回りになる人は、追いかけずに、その場で喜ぶ
    if (!near || near.path.bend > 215 * DEG) return;
    taken.push(near.at);
    write(r, near.path, true, MATE_LEAD, me.x, me.z);
  });

  /* 輪ごと、左右に揺れながら、ゆっくり回る。背中に乗られると、押されて戻る */
  if (pick) {
    const way = Math.sin(pick.yaw * 7.1) < 0 ? -1 : 1;
    const [ax, az] = [Math.cos(pick.yaw), -Math.sin(pick.yaw)];
    const turnAt = (i: number): number => {
      const u = Math.max(0, (i - pair) * DT - ROLL.from);
      return way * ROLL.rate * (u < 0.6 ? (u * u) / 1.2 : u - 0.3);
    };
    for (const m of members) {
      const { x, z } = places.get(m.id)!;
      const { hug } = out.get(m.id)!;
      for (let i = Math.max(0, m.at - HUG_NEAR); i < frames; i++) {
        const a = turnAt(i);
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const t = (i - pair) * DT - SWAY.from;
        const sway = SWAY.m * pick.hand * Math.sin((t * Math.PI * 2) / SWAY.dur) * smooth(t / 0.3);
        const [dx, dz] = [m.x[i] - middle.x + ax * sway, m.z[i] - middle.z + az * sway];
        let [px, pz] = [middle.x + c * dx + s * dz, middle.z - s * dx + c * dz];
        for (const o of shoves) {
          const u = (i - o.at) * DT;
          const w = SHOVE.m * smooth(u / SHOVE.s[0]) * (1 - smooth((u - SHOVE.s[0] - SHOVE.s[1]) / SHOVE.s[2]));
          px += (c * o.x + s * o.z) * w;
          pz += (c * o.z - s * o.x) * w;
        }
        const w = smooth((i - m.at + HUG_NEAR) / HUG_NEAR);
        x[i] = m.x[i] + (px - m.x[i]) * w;
        z[i] = m.z[i] + (pz - m.z[i]) * w;
        hug!.spin[i] = a;
      }
      // 当たるまでに、もう回っている分は、向きに入れておく
      const first = turnAt(m.at);
      hug!.yaw = wrap(hug!.yaw + first - m.turn);
      const [before, after] = JOIN_TURN.f;
      for (let i = 0; i < frames; i++) hug!.spin[i] = (i < m.at ? 0 : hug!.spin[i] - first) + m.turn * smooth((i - m.at + before) / (before + after));
    }
  }

  /* 遠くの味方。輪の方へ寄ってきて、少し離れた所で止まる */
  for (const r of q.far) {
    const p = places.get(r.id);
    if (!p || r.from > frames - 50) continue;
    const from = Math.atan2(p.x[r.from] - middle.x, p.z[r.from] - middle.z);
    const [r0, r1] = r.near ? NEAR_RING_M : FAR_RING_M;
    const ring = r0 + (r1 - r0) * r.luck;
    if (len(p.x[r.from] - middle.x, p.z[r.from] - middle.z) < ring + (r.near ? 0.4 : 1)) continue;
    const of = (range: readonly number[], k: number): number => range[0] + (range[1] - range[0]) * ((r.luck * k + Math.abs(p.x[r.from]) * 0.37) % 1);
    const pace = r.near ? { ...NEAR, top: of(NEAR_MPS, 5.3) } : { ...FAR, top: of(FAR_MPS, 5.3), down: of(FAR_DOWN, 13.7) };
    // 止まる時刻と所を散らす：終わりまでに行ける道のりの、人ごとに違う割合の所まで
    const reach = r.near ? Infinity : pace.top * Math.max(0.5, (frames - r.from) * DT - pace.top / (2 * FAR.up)) * of(FAR_SHARE, 9.1);
    let near: { path: Path; cost: number } | null = null;
    for (const off of [0, 18, -18, 36, -36]) {
      const at = from + off * DEG;
      const [dx, dz] = [middle.x + Math.sin(at) * ring - p.x[r.from], middle.z + Math.cos(at) * ring - p.z[r.from]];
      const part = Math.min(1, reach / Math.max(0.1, len(dx, dz)));
      const path = run(p, r, frames, { x: p.x[r.from] + dx * part, z: p.z[r.from] + dz * part }, pace, { turned: true, until: frames + 4 * FPS });
      const cost = trouble(r.id, r, path, new Set()) + loops(path) + Math.abs(off) * 0.004;
      if (!near || cost < near.cost) near = { path, cost };
    }
    if (near && near.path.bend < (r.near ? 230 : 170) * DEG) write(r, near.path, true, r.near ? MATE_LEAD : TURN_LEAD, me.x, me.z);
  }

  /* とぼとぼ歩く人。いま向いている方から、人のいない方へ。喜んでいる輪のそばの人は、離れていく */
  for (const o of q.sad) {
    const p = places.get(o.id);
    if (!p) continue;
    const near = len(p.x[o.soon] - middle.x, p.z[o.soon] - middle.z) < SAD_AWAY_M;
    const r = near ? { ...o, from: o.soon } : o;
    if ((!r.walk && !near) || r.from > frames - 50) continue;
    const pace: Pace = { top: near ? SAD_LEAVE_MPS : SAD_MPS[0] + (SAD_MPS[1] - SAD_MPS[0]) * ((r.luck * 7.3) % 1), up: near ? 2 : 1.7, down: 1.5, turn: SAD_TURN };
    const [ox, oz] = [p.x[r.from] - middle.x, p.z[r.from] - middle.z];
    let away: { path: Path; cost: number } | null = null;
    const [speed, way] = going(p, r.from);
    const walking = speed > MOVING_MPS;
    // もう歩いている人は、大きくは曲がらない
    for (const off of walking ? [-60, -35, -15, 15, 35, 60] : [-150, -110, -75, -45, -20, 20, 45, 75, 110, 150]) {
      const at = (walking ? way : r.yaw) + off * DEG;
      // 輪の近くからは、離れ切る所まで
      const out = ox * Math.sin(at) + oz * Math.cos(at);
      const far = near ? Math.max(r.walk, SAD_LEAVE_M, Math.sqrt(Math.max(0, out * out + SAD_AWAY_M ** 2 - ox * ox - oz * oz)) - out) : r.walk;
      const path = run(p, r, frames, { x: p.x[r.from] + Math.sin(at) * far, z: p.z[r.from] + Math.cos(at) * far }, pace, { turned: true, until: frames + 4 * FPS });
      // 歩き出して少しあとから終わりまでで、輪にいちばん近い所
      let close = SAD_AWAY_M;
      for (let i = SAD_CLEAR_F; i < path.x.length; i += 6) close = Math.min(close, len(path.x[i] - middle.x, path.z[i] - middle.z));
      const cost =
        trouble(r.id, r, path, new Set()) +
        loops(path) +
        Math.abs(Math.abs(off) - 20 - (walking ? 40 : 90) * ((r.luck * 3.7) % 1)) * 0.004 +
        (off < 0 === r.luck < 0.5 ? 0 : 0.12) +
        (SAD_AWAY_M - close) * 0.8 +
        (near ? far * 0.25 : 0);
      if (!away || cost < away.cost) away = { path, cost };
    }
    if (away) write(r, away.path, false, TURN_LEAD, ...beyond(r, away.path));
  }
  return out;
}
