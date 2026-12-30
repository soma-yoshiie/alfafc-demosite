/**
 * 盤面の時刻と、3D で見る時刻の対応（specs/sp3d-models.md §10-2・§18-1）。three にも画面にも依存しない。
 *
 * 盤面の動きの時間は「線の長さ ÷ 22%/秒」で付く。記号を動かす 2D ではちょうどよいが、実寸にすると
 * 10m を 0.6 秒で走ることになる。3D では、走る・飛ぶのに無理のない時間になるまで、その間だけ時計を
 * 遅く進める。盤面のデータと 2D の再生は変えない。動きどうしの前後も入れ替わらない。
 *
 * 人の線は、手が空いていれば、その場面が始まる前から走り出す（ボールを持つ人を待たせず、着いたボールに
 * ちょうど間に合う）。場面を延ばすのは、それでも足りない分だけ。
 */
import { absStart, durFromPath } from "../animation";
import { boardToWorld, trajectoryApexM, worldPathLengthM, type PitchDims } from "../setPiece3d";
import { isOppActor, moveKind, moveTrajectory, type BallTrajectory, type Move, type Point } from "../types";
import { cornerSpeed, headsOnRun, runProfile, type RunProfile, type Spot } from "./runs";

/** 走る速さの上限（m/s）。ボールを運ぶときは遅い */
const TOP_MPS = 7.4;
const CARRY_MPS = 6.3;
const GRAVITY = 9.8;
/** 走ってきた向きと逆の方へ蹴る（折り返す）人が、着いてから回り込んで蹴るまでの時間（秒） */
const TURN_BACK_S = 0.9;
/** 走る向きと蹴る向きが、これより離れていたら折り返し（度） */
const TURN_BACK_DEG = 132;
/** 着いてそのまま蹴る人の、触れるときの速さ（m/s）。[蹴る向きが近い, 横へ上げる]。蹴る動きの助走に合わせる */
const STRIKE_MPS = [2.1, 2.9];
/** 頭で合わせる人の、触れるときの速さ（m/s）。[向きを変えて合わせる, 走る向きのまま合わせる] */
const HEAD_MPS = [1.6, 2.7];
/** 走る向きと、頭で出す向きが、これより離れていたら、止まってから跳ぶ（度）。近ければ、体を開けるか（headsOnRun）で決める */
const HEAD_ON_DEG = 140;
/** 向きを変えて頭で合わせる人は、これだけ早く落ちる所に着き、踏み切って待つ（秒）。落ちる所の近く（m）へ走り込んで、競って跳ぶ人も */
const HEAD_WAIT_S = 0.5;
const DUEL_M = 2.2;
/** 蹴る・頭で合わせる前の減速（m/s²）。歩幅を詰めて、蹴る形へ入る */
const SETTLE = 4;
/** 走ってきて止まる人の減速（m/s²） */
const STOP_DOWN = 4.8;
/** 走ってきて、立ち止まって受ける人は、ボールより、これだけ早く着く（秒）。球の方へ向き直って、止める形を作る間 */
const SET_S = 0.35;
/** 受けて、そのまま次へ走る人の、受けるときの速さの上限（m/s） */
const THROUGH_MPS = 4;
/** 折り返しが急で、受けるときに進む速さがこれより遅くなる（m/s）なら、着いて、向き直ってから受ける（motionPlan.ts の TAKE_MPS より少し上） */
const FOLD_MPS = 1.25;
/** 場面が始まる前に、走り出してよい時間（秒） */
const EARLY_S = 2.2;
/** 蹴ったあと・線の外から投げたあと、次に走り出すまで（秒） */
const AFTER_KICK_S = 0.45;
const AFTER_THROW_S = 0.65;
/** 立っていて受ける人は、ボールが着く前に動き出し、この道のりだけ進んだ所で、走りながら触る（m）。その間の加速（m/s²） */
const MEET = { m: 0.5, up: 2.2 };
const MEET_S = Math.sqrt((2 * MEET.m) / MEET.up);
/** 後ろ（走り出す向きと、この角度より近い向き）から来る浮き球は、走りながら受けると体に当たる。止めてから、この秒数のあとに走り出す */
const BEHIND = (80 * Math.PI) / 180;
const CONTROL_S = 0.55;
/** 受けてから、短く運んで蹴るまでの、少なくとも要る時間（秒） */
export const TAKE_KICK_S = 1.1;
/** 受けた所で蹴る人が、ほかの人の走りを待つ間が、これより長く TAKE_KICK_S より短い（秒）と、止めた直後に慌てて蹴ることになる */
export const ONE_TOUCH_S = { foot: 0.5, head: 0.8 };
/** 頭で飛ばせるのは、ここまで（m。使う側が短くできる）。浮き球が着いた瞬間に、それより遠くへ出すように描いてあれば、止めてから、足で蹴る（キーパーは、近くへ出すときも、手で捕ってから） */
const HEAD_FAR_M = 25;
/** そのときの、止めてから蹴るまで（秒）。大きく振る分、いつもより長い */
const TAKE_FAR_S = 1.3;
/** セットプレーの 1 本目は、蹴る（投げる）のを遅らせられるので、その球を着いた瞬間に出す人は、これだけ長く待ってよい（秒） */
export const OPENER_S = 0.6;
/** 出してすぐ走り、返しを受ける人は、出すのを遅らせられない。その球が宙を飛ぶなら、着いた瞬間に返してよいのは、余る時間がここまでのとき（秒。余る分だけ、ふわりと高く上がる） */
const RETURN_AIR_S = 0.3;
/** 時間が余っているとき、ゆっくり走るのはここまで。それより余れば、遅れて走り出す */
const EASY = 1.35;
/** 走りの勢いで合わせるのでない、短い移動（m）は、間に合う中で、いちばん遅い速さ（m/s）で動く。そのために、これだけ早く動き出してよい（秒） */
const CALM_M = 6;
const CALM_MPS = [1.5, 2, 2.5, 3, 3.8];
const CALM_EARLY_S = 0.4;
/**
 * 受ける所が、次に走り出す所から離れているとき、そこへ寄る速さの目安（m/s）。ボールより、これだけ早く着く（秒）。
 * 初めのボールなら、蹴られるより、これだけ前から動き出してよい（秒）
 */
const REACH_MPS = 2.6;
const REACH_WAIT_S = 0.25;
/** その間の、いちばん強い加速（m/s²）。短い道のりほど、時間をかける */
const REACH_ACC = 6.5;
const REACH_EARLY_S = 1.4;
/** 守る人は、相手が蹴るのを見てから走り出す（蹴られてから。秒） */
export const SEEN_S = 0.2;
/**
 * 運び終わってから次に蹴るまで間がある（味方が走るのを待つ）ときは、そのぶんゆっくり運んで、止まらずに蹴る。
 * 平均がこれより遅くなる（m/s）なら、ふつうに運んで、止まって待つ
 */
const LINGER_MPS = 2.2;

export interface RunSpan {
  start: number;
  dur: number;
  /** 時刻 t での場所（ワールド） */
  at: (t: number, out: Spot) => void;
}

export interface ViewTimeline {
  /** 盤面の長さ・3D の長さ（秒） */
  boardTotal: number;
  total: number;
  /** 描いた走りが全部終わる時刻（蹴られてから走る人は、total より後まで走る） */
  still: number;
  toView: (t: number) => number;
  toBoard: (v: number) => number;
  /** 盤面の時刻 t で、盤面の 1 秒が 3D の何秒にあたるか（1 以上） */
  slope: (t: number) => number;
  /** 人の線の走り方 */
  runs: ReadonlyMap<Move, RunSpan>;
  /** 走ってきた人が蹴るボール → 着いてから回り込んで蹴る（折り返し）か */
  strikes: ReadonlyMap<Move, boolean>;
  /** 受けた人が、止めて、間を取ってから蹴るボール（着いた瞬間には出さない） */
  sets: ReadonlySet<Move>;
  /** 蹴ったボール → 飛ぶ・転がるのに要る時間（秒） */
  flights: ReadonlyMap<Move, number>;
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** 手や頭から出る浮き球の、上へ出る角度の傾き（30 度）。もう人の高さにあるので、地面から上げる球ほどは上がらない */
const HELD_SLOPE = Math.tan(Math.PI / 6);
/** 手から投げて、味方の足元へ落とす球の、上へ出る角度の傾き（20 度）と、離す高さから地面まで（m） */
const THROW_SLOPE = Math.tan(Math.PI / 9);
const THROW_DROP_M = 1.9;

/** 蹴ったボールが、その距離を飛ぶ・転がるのに要る時間。浮き球は、高さと重力から決まる。held = 手や頭から出る */
export function flightSeconds(trajectory: BallTrajectory, shot: boolean, distM: number, held = false): number {
  if (trajectory === "lofted") {
    if (held) return Math.max(0.5, Math.sqrt((2 * distM * HELD_SLOPE) / GRAVITY));
    return Math.max(2 * Math.sqrt((2 * trajectoryApexM(trajectory, distM)) / GRAVITY), distM / 30);
  }
  // 足で蹴るパスほど、速くも平らにも投げられない
  if (held) return Math.max(0.5, Math.sqrt((2 * (THROW_DROP_M + distM * THROW_SLOPE)) / GRAVITY));
  const speed =
    trajectory === "driven"
      ? clamp((shot ? 18 : 14) + 0.4 * distM, shot ? 20 : 15, shot ? 29 : 27)
      : clamp((shot ? 14 : 9) + 0.3 * distM, shot ? 16 : 10, shot ? 23 : 18);
  return Math.max(0.35, distM / speed);
}

/** 頭で出したボールが、その距離を飛ぶのに要る時間。足で蹴ったボールより遅い。味方へ落とすときは、勢いを殺すので、もっと遅い */
const headedSeconds = (distM: number, shot: boolean): number => Math.max(0.35, distM / (shot ? clamp(11 + 0.35 * distM, 12, 17) : clamp(5.6 + 0.55 * distM, 7, 16)));

const isKick = (m: Move): boolean => m.actor === "ball" && moveKind(m) !== "dribble" && m.path.length >= 2;
const angle = (a: Spot, b: Spot, c: Spot, d: Spot): number => {
  const t = Math.atan2(b.x - a.x, b.z - a.z) - Math.atan2(d.x - c.x, d.z - c.z);
  return Math.abs(Math.atan2(Math.sin(t), Math.cos(t)));
};

const near = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.z - b.z);

interface Run {
  m: Move;
  start: number;
  end: number;
  shape: RunProfile;
  /** 走り切るのに要る時間（選んだ速さをかけたあと） */
  need: number;
  /** 着いてから、回り込んで蹴るまで */
  back: number;
  /** ボールを持って走る・前の線から続けて走る（早く出られない） */
  fixed: boolean;
  /** 受けて走り出す人へ来るボール。MEET の分だけ先に動き出す */
  meets: { start: number } | null;
  /** 受けて止めてから、走り出すまで */
  wait: number;
  /** 短い移動の、遅い走り方（遅い順） */
  calm: RunProfile[];
  /** 受ける所が走り出す所から離れているときの、立っていた所・受ける所・寄るのに要る時間と、そこへ来るボール */
  reach: { from: Spot; to: Spot; start: number; need: number } | null;
  /** 相手が蹴ってから走り出す守る人の線と、その続きの線 */
  late: boolean;
}

/** 人が選んだ速さ（1 = ふつう。大きいほど、ゆっくり） */
export const chosenPace = (m: Move): number => m.dur / durFromPath(m.path);

/** thrown = 1 本目のボールは、線の外から投げる。keepers = キーパー（浮き球は、手で捕ってから出す）。pace = 線ごとの、選んだ速さ。headFar = 頭で飛ばせる遠さ（m） */
export function buildTimeline(
  moves: Move[],
  boardTotal: number,
  dims: PitchDims,
  thrown = false,
  keepers: ReadonlySet<Move["to"]> = new Set(),
  pace: (m: Move) => number = chosenPace,
  headFar = HEAD_FAR_M
): ViewTimeline {
  const stops = new Set<Move>();
  const sets = new Set<Move>();
  for (;;) {
    const slow: Move[] = [];
    const held: Move[] = [];
    const made = build(moves, boardTotal, dims, thrown, keepers, pace, headFar, stops, sets, slow, held);
    if (!slow.length && !held.length) return made;
    for (const m of slow) stops.add(m);
    for (const m of held) sets.add(m);
  }
}

/**
 * stops = 運び終わって止まる線、sets = 走り終わって、止めて受けてから蹴る線と、その球。slow へ、次に蹴るまでかけて運ぶと遅くなりすぎる線を、
 * held へ、そのまま蹴るはずが、ほかの人を待つので、止めてから蹴ることになる線を書き足す
 */
function build(
  moves: Move[],
  boardTotal: number,
  dims: PitchDims,
  thrown: boolean,
  keepers: ReadonlySet<Move["to"]>,
  pace: (m: Move) => number,
  headFar: number,
  stops: ReadonlySet<Move>,
  sets: ReadonlySet<Move>,
  slow: Move[],
  held: Move[]
): ViewTimeline {
  const used = moves.filter((m) => m.path.length >= 2 && m.dur > 0).map((m) => ({ m, start: absStart(moves, m), end: absStart(moves, m) + m.dur }));
  const kicks = used.filter((u) => isKick(u.m)).sort((a, b) => a.start - b.start);
  const legs = used.filter((u) => u.m.actor !== "ball").sort((a, b) => a.start - b.start);
  const world = (p: Point): Spot => boardToWorld(p, dims);
  /** 走り出しまでに、最後に蹴られたボール */
  const gotAt = (start: number) => kicks.filter((k) => k.start < start + 0.1).pop();
  /** ボールを持って走る線か：最後に蹴られたボールがこの人に着いている（まだ飛んでいるなら、走り込んで受ける人） */
  const carrying = (m: Move, start: number): boolean => {
    const got = gotAt(start);
    return moveKind(m) === "dribble" || (!!got && got.m.to === m.actor && got.end < start + 0.1);
  };
  /** 相手が蹴るのと同時に始まる、守る人の線 → そのボール。先に走って着いて、ボールが来る間は立っている、にしない */
  const reacts = new Map<Move, (typeof kicks)[number]>();
  for (const u of legs) {
    const foe = (to: Move["to"]) => to !== undefined && to !== "ball" && to !== "goal" && isOppActor(to) !== isOppActor(u.m.actor);
    const kick = kicks.find((k) => Math.abs(k.start - u.start) < 0.06 && foe(k.m.to));
    // 自分がボールに触る人は、間に合うように走る
    if (kick && !kicks.some((k) => k.m.to === u.m.actor)) reacts.set(u.m, kick);
  }
  /** a のあと、立ち止まらずに b へ続ける線か */
  const joins = (a: (typeof legs)[number], b: (typeof legs)[number]): boolean =>
    a !== b && a.m.actor === b.m.actor && (Math.abs(b.start - a.end) < 0.06 || (b.start > a.end - 0.06 && b.start < (reacts.get(a.m)?.end ?? -1) + 0.06));
  const lingers = new Set<Move>();
  for (const u of legs) {
    if (stops.has(u.m) || !carrying(u.m, u.start)) continue;
    const next = kicks.find((k) => k.start > u.end - 0.06);
    if (!next || next.start < u.end + 0.06 || legs.some((o) => o !== u && o.m.actor === u.m.actor && o.end > u.end - 0.06 && o.start < next.start - 0.06)) continue;
    const a = world(u.m.path[u.m.path.length - 1]);
    const b = world(next.m.path[0]);
    if (next.m.to === u.m.actor || Math.hypot(a.x - b.x, a.z - b.z) > 4) continue;
    u.end = next.start;
    lingers.add(u.m);
  }
  const strikes = new Map<Move, boolean>();
  const flights = new Map<Move, number>();
  /** 体に当たる高さを通って来る球（浮き球・頭で出した球・投げ入れ） */
  const airborne = new Set<Move>();
  for (const k of kicks) {
    const far = worldPathLengthM(k.m.path, dims);
    const from = world(k.m.path[0]);
    // 浮き球が着いた瞬間に、そこから出るボールは、頭で打っている（間を取って、足で蹴ると決めた球は別）
    const headed = !sets.has(k.m) && kicks.some((o) => {
      if (o === k || moveTrajectory(o.m) !== "lofted" || Math.abs(o.end - k.start) > 0.06) return false;
      const p = world(o.m.path[o.m.path.length - 1]);
      return Math.hypot(p.x - from.x, p.z - from.z) < 4;
    });
    const lofted = moveTrajectory(k.m) === "lofted";
    const hurled = thrown && k === kicks[0] && Math.abs(from.x) > dims.pitchWidthM / 2 - 1.5;
    if (lofted || headed || hurled) airborne.add(k.m);
    flights.set(k.m, headed && !lofted ? headedSeconds(far, moveKind(k.m) === "shot") : flightSeconds(moveTrajectory(k.m), moveKind(k.m) === "shot", far, headed || hurled));
  }

  const tail = (p: Spot[]): [Spot, Spot] => [p[Math.max(0, p.length - 3)], p[p.length - 1]];
  const head = (p: Spot[]): [Spot, Spot] => [p[0], p[Math.min(p.length - 1, 2)]];
  /** 続けて走る 2 本のつなぎ目の速さ */
  const joint = (a: Spot[], b: Spot[]) => Math.min(THROUGH_MPS, cornerSpeed(angle(...tail(a), ...head(b))));
  /** 走り出す向きの後ろから来る、体に当たる高さの球か */
  const behind = (k: (typeof kicks)[number], p: Spot[]) => airborne.has(k.m) && angle(...tail(k.m.path.map(world)), ...head(p)) < BEHIND;
  /** この線の終わりで、この人が受けるボール・そこから蹴るボール */
  const takes = (u: (typeof legs)[number]) => kicks.find((k) => k.m.to === u.m.actor && Math.abs(k.end - u.end) < 0.06);
  const strikeOf = (u: (typeof legs)[number]) => {
    const last = world(u.m.path[u.m.path.length - 1]);
    return kicks.find((k) => {
      const from = world(k.m.path[0]);
      return k.m.to !== u.m.actor && Math.abs(k.start - u.end) < 0.06 && Math.hypot(from.x - last.x, from.z - last.z) < 4;
    });
  };
  /** a のあと b へ走る人が、つなぎ目で受けるボール。走り抜けながら受けられない（折り返しが急・後ろから来る浮き球）なら、着いて、向き直ってから受ける */
  const plants = (a: (typeof legs)[number], b: (typeof legs)[number]) => {
    const got = takes(a);
    if (!got || strikeOf(a)) return undefined;
    const [p, q] = [a.m.path.map(world), b.m.path.map(world)];
    return behind(got, q) || joint(p, q) * Math.cos(angle(...tail(p), ...head(q)) / 2) < FOLD_MPS ? got : undefined;
  };

  const runs: Run[] = legs.map((u) => {
    const { m, start, end } = u;
    const pts = m.path.map(world);
    const last = pts[pts.length - 1];
    const prior = legs.find((o) => joins(o, u));
    const before = prior && !plants(prior, u) ? prior : undefined;
    const after = legs.find((o) => joins(u, o));
    const took = takes(u);
    const got = gotAt(start);
    const carries = carrying(m, start);
    let reach: Run["reach"] = null;
    if (carries && got) {
      // 少し離れた所で受けたなら、そこから走り出す（受けてからもう運んだ人は、いまの所から）
      const at = world(got.m.path[got.m.path.length - 1]);
      const moved = legs.some((o) => o !== u && o.m.actor === m.actor && o.end > got.end + 0.06 && o.start < start - 1e-6);
      if (!moved && got.m.to === m.actor && Math.hypot(at.x - last.x, at.z - last.z) > Math.hypot(pts[0].x - last.x, pts[0].z - last.z) + 0.5) {
        const way = Math.hypot(at.x - pts[0].x, at.z - pts[0].z);
        reach = { from: pts[0], to: at, start: got.start, need: Math.max(0.3, way / REACH_MPS, Math.sqrt((6 * way) / REACH_ACC)) };
        pts.unshift(at);
      }
    }
    let v1 = 0;
    let back = 0;
    const strike = sets.has(m) ? undefined : strikeOf(u);
    const heads = took && moveTrajectory(took.m) === "lofted" && !sets.has(m) && (strike || !after) ? took : undefined;
    const plant = after && !strike ? plants(u, after) : undefined;
    const turn = strike ? (angle(...tail(pts), world(strike.m.path[0]), world(strike.m.path[1])) * 180) / Math.PI : 0;
    if (heads) {
      let on = !!strike && turn < HEAD_ON_DEG;
      if (on) {
        // 走りの勢いのまま跳べるのは、ボールを押す向きへ体を開けるときだけ（motionPlan.ts の headerAt と同じ決まり）
        const flat = (k: (typeof kicks)[number]): [number, number] => {
          const [p, q] = tail(k.m.path.map(world));
          const v = worldPathLengthM(k.m.path, dims) / flights.get(k.m)! / Math.max(0.01, Math.hypot(q.x - p.x, q.z - p.z));
          return [(q.x - p.x) * v, (q.z - p.z) * v];
        };
        const [vin, vout] = [flat(heads), flat(strike!)];
        const [p, q] = tail(pts);
        on = headsOnRun(Math.atan2(vout[0] - vin[0], vout[1] - vin[1]), Math.atan2(q.x - p.x, q.z - p.z), Math.atan2(vout[0], vout[1]), Math.atan2(-vin[0], -vin[1]));
      }
      v1 = HEAD_MPS[on ? 1 : 0];
      if (!on) back = HEAD_WAIT_S;
    } else if (strike) {
      strikes.set(strike.m, turn > TURN_BACK_DEG);
      if (turn > TURN_BACK_DEG) back = TURN_BACK_S;
      else v1 = turn > 58 ? STRIKE_MPS[1] : STRIKE_MPS[0];
    } else if (after && plant) back = SET_S + (behind(plant, after.m.path.map(world)) ? 0 : MEET_S * 0.6);
    else if (after) v1 = joint(pts, after.m.path.map(world));
    else if (took) back = SET_S;
    // 近くへ落ちてくる浮き球を、ほかの人と競る人は、着いてから跳ぶ
    else if (kicks.some((k) => moveTrajectory(k.m) === "lofted" && Math.abs(k.end - end) < 0.06 && k.m.to !== m.actor && near(world(k.m.path[k.m.path.length - 1]), last) < DUEL_M)) back = HEAD_WAIT_S;
    const fresh = !!got && got.m.to === m.actor && Math.abs(got.end - start) < 0.06;
    const wait = carries && fresh && behind(got, pts) ? CONTROL_S : 0;
    const v0 = before && !wait ? joint(before.m.path.map(world), pts) : 0;
    const length = pts.reduce((d, p, i) => (i ? d + Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) : 0), 0);
    const meets = carries && !before && !reach && fresh && !wait && length > MEET.m * 3 ? got : null;
    const gears = { v0, v1, top: carries ? CARRY_MPS : TOP_MPS, down: heads || (strike && !back) ? SETTLE : STOP_DOWN, up: m.ease === "dash" ? 6.5 : 5, soft: meets ? MEET : undefined };
    const shape = runProfile(pts, gears);
    // 「速く・ゆっくり」を選んだぶんは、3D でも少し残す
    const chosen = clamp(Math.sqrt(pace(m)), 0.88, 1.8);
    // 走りの勢いのまま蹴る・頭で合わせる人と、ボールを運ぶ人は、遅くしない
    const calm =
      length > CALM_M || carries || before || after || m.ease === "dash" || ((strike || heads) && !back)
        ? []
        : CALM_MPS.map((top) => runProfile(pts, { ...gears, v1: Math.min(v1, top), top, up: 4 }));
    return { m, start, end, shape, need: Math.max((shape.dur - (meets ? MEET_S : 0)) * chosen + wait, carries && fresh && strike ? TAKE_KICK_S - back : 0), back, fixed: carries || !!before, meets, wait, calm, reach, late: reacts.has(m) || (!!before && reacts.has(before.m)) };
  });

  /* 場面の境目ごとに、間の長さを決めていく */
  const marks = [0, boardTotal];
  for (const u of used) marks.push(u.start, u.end);
  const board = [...new Set(marks.map((t) => clamp(t, 0, boardTotal)))].sort((a, b) => a - b);
  const view = [0];
  const rate: number[] = [];
  const n = board.length - 1;
  const find = (at: number[], v: number): number => {
    let i = 0;
    while (i + 1 < rate.length && v >= at[i + 1]) i++;
    return i;
  };
  const toView = (t: number): number => {
    const u = clamp(t, 0, boardTotal);
    const i = find(board, u);
    return rate.length ? view[i] + (u - board[i]) * rate[i] : 0;
  };
  /** その人の手が空いた時刻（前の線の終わり・蹴ったあと）。何もしていなければ free0。at = 立っている所 */
  const freeAt = (r: Run, at: Spot, free0: number): number => {
    let free = free0;
    for (const o of runs) if (o !== r && o.m.actor === r.m.actor && o.end <= r.start + 1e-6) free = Math.max(free, toView(o.end));
    for (const k of kicks) {
      if (k.start > r.start + 1e-6) break;
      if (k.m.to === r.m.actor) continue;
      const p = world(k.m.path[0]);
      if (Math.hypot(p.x - at.x, p.z - at.z) > 5) continue;
      // この人が蹴ったかもしれない。蹴る人は、着く時刻から逆算して蹴る
      const fly = flights.get(k.m)!;
      free = Math.max(free, Math.max(toView(k.start), toView(Math.min(k.end, r.start)) - fly * 1.3) + (Math.abs(p.x) > dims.pitchWidthM / 2 - 1.5 ? AFTER_THROW_S : AFTER_KICK_S));
    }
    return free;
  };
  /** 走り出す前に使ってよい時間。蹴った・投げたのと同時に走り出す線では、終わるまで待つ分だけ、負になる */
  const spare = (r: Run): number => {
    if (r.fixed || r.start <= 1e-6) return 0;
    const at = { x: 0, z: 0 };
    r.shape.at(0, at);
    return clamp(toView(r.start) - freeAt(r, at, 0), -AFTER_THROW_S, EARLY_S);
  };
  const early = new Map<Run, number>();
  for (let i = 0; i < n; i++) {
    const mid = (board[i] + board[i + 1]) / 2;
    let k = 1;
    for (const r of runs) {
      if (r.start > mid || mid >= r.end || r.late) continue;
      if (!early.has(r)) early.set(r, spare(r));
      k = Math.max(k, Math.max(r.need + r.back - early.get(r)!, 0.3 * r.need + r.back) / (r.end - r.start));
    }
    for (const b of kicks) if (b.start <= mid && mid < b.end) k = Math.max(k, flights.get(b.m)! / b.m.dur);
    // 受ける所が離れている人は、ボールが来るまでに、無理なく寄れるだけ
    for (const { reach, start } of runs) if (reach && reach.start <= mid && mid < start) k = Math.max(k, (reach.need + REACH_WAIT_S - (reach.start <= 1e-6 ? REACH_EARLY_S : 0)) / (start - reach.start));
    rate.push(k);
    view.push(view[i] + (board[i + 1] - board[i]) * k);
  }
  /* 受けた所で蹴る人の、止めてから蹴るまでの間を取る */
  for (const b of kicks) {
    const got = kicks.find((k) => k !== b && Math.abs(k.end - b.start) < 0.06);
    if (!got || b.m.to === got.m.to) continue;
    const [p, q] = [world(got.m.path[got.m.path.length - 1]), world(b.m.path[0])];
    if (Math.hypot(p.x - q.x, p.z - q.z) > 4) continue;
    const high = moveTrajectory(got.m) === "lofted";
    const far = high && (keepers.has(got.m.to) || worldPathLengthM(b.m.path, dims) > headFar);
    const fly = Math.max(b.m.dur, flights.get(b.m)!);
    const long = toView(b.end) - toView(b.start);
    const first = got === kicks[0];
    /** 出した人が、そのまま走って、返しを受けるか */
    const back = legs.some((u) => u.m.actor === b.m.to && u.start > got.start - 0.06 && u.start < b.start - 0.06 && near(world(u.m.path[0]), world(got.m.path[0])) < 4);
    /** 球が着いてから、蹴るまでに余る時間 */
    const idle = long - fly + (back ? Math.max(0, toView(got.end) - toView(got.start) - flights.get(got.m)!) : 0);
    const most = back && (high || (thrown && first)) ? RETURN_AIR_S : ONE_TOUCH_S[high ? "head" : "foot"] + (first && !back ? OPENER_S : 0);
    if (!far && (moveKind(b.m) === "shot" || idle <= most)) continue;
    for (const u of legs) if (u.m.actor === got.m.to && Math.abs(u.end - b.start) < 0.06 && !sets.has(u.m) && strikeOf(u) === b) held.push(u.m);
    if (!sets.has(b.m)) held.push(b.m);
    const rest = far ? TAKE_FAR_S : TAKE_KICK_S;
    if (idle >= rest) continue;
    for (let i = 0; i < n; i++) {
      if (board[i] > b.start - 1e-6 && board[i + 1] < b.end + 1e-6) rate[i] *= (long + rest - idle) / long;
      view[i + 1] = view[i] + (board[i + 1] - board[i]) * rate[i];
    }
  }

  const spans = new Map<Move, RunSpan>();
  for (const r of runs) {
    const end = toView(r.end) - r.back;
    const start = toView(r.start);
    let dur = Math.max(0.1, end - start - r.wait);
    if (lingers.has(r.m) && r.shape.length < dur * LINGER_MPS) slow.push(r.m);
    if (r.meets) {
      // ボールが蹴られる少し前から、着くまでに動き出す
      const lead = clamp(start - toView(r.meets.start) + 0.15, 0.2, MEET_S);
      const k = MEET_S / r.shape.dur;
      spans.set(r.m, {
        start: start - lead,
        dur: dur + lead,
        at: (t, out) => r.shape.at(t < start ? k * (1 - (start - t) / lead) : k + ((1 - k) * (t - start)) / dur, out),
      });
      continue;
    }
    let { shape } = r;
    if (!r.fixed) {
      const room = Math.min(dur + spare(r), Math.max(dur, r.need) + CALM_EARLY_S);
      const slow = r.calm.find((c) => c.dur <= room);
      if (slow) shape = slow;
      dur = slow ? slow.dur : clamp(dur, r.need, r.need * EASY);
    }
    const from = end - dur;
    if (r.reach) {
      // 受ける所へは、手が空いてから、ボールが来るまでに寄っておく（走り出しで場所が飛ばないように）
      const { from: a, need } = r.reach;
      const b = r.reach.to;
      const room = Math.max(0.3, from - r.wait - freeAt(r, a, -REACH_EARLY_S));
      const got = from - r.wait - Math.min(REACH_WAIT_S, room * 0.2);
      const lead = Math.min(need, Math.max(0.3, room - (from - r.wait - got)));
      spans.set(r.m, {
        start: got - lead,
        dur: end - got + lead,
        at: (t, out) => {
          if (t >= from) return shape.at((t - from) / dur, out);
          const u = clamp(1 - (got - t) / lead, 0, 1);
          const k = u * u * (3 - 2 * u);
          out.x = a.x + (b.x - a.x) * k;
          out.z = a.z + (b.z - a.z) * k;
        },
      });
      continue;
    }
    spans.set(r.m, { start: from, dur, at: (t, out) => shape.at((t - from) / dur, out) });
  }
  /* 蹴られてから走り出す人。続きの線は、立ち止まらずに走る。そのあとの線も、前の線が終わってから */
  const done = new Map<Move["actor"], number>();
  for (const r of runs) {
    const kick = reacts.get(r.m);
    const free = kick ? Math.max(toView(kick.end) - flights.get(kick.m)! + SEEN_S, done.get(r.m.actor) ?? -Infinity) : done.get(r.m.actor);
    if (free === undefined) continue;
    const s = spans.get(r.m)!;
    const from = r.late ? free : Math.max(free, s.start);
    const dur = r.late ? clamp(s.start + s.dur - from, r.need, r.need * EASY) : s.dur;
    const { shape } = r;
    const by = from - s.start;
    spans.set(r.m, { start: from, dur, at: r.late ? (t, out) => shape.at((t - from) / dur, out) : (t, out) => s.at(t - by, out) });
    done.set(r.m.actor, from + dur);
  }

  return {
    boardTotal,
    total: view[n] ?? 0,
    still: Math.max(view[n] ?? 0, ...done.values()),
    toView,
    toBoard: (v) => {
      const u = clamp(v, 0, view[n] ?? 0);
      const i = find(view, u);
      return n > 0 ? Math.min(boardTotal, board[i] + (u - view[i]) / rate[i]) : 0;
    },
    slope: (t) => (n > 0 ? rate[find(board, clamp(t, 0, boardTotal))] : 1),
    runs: spans,
    strikes,
    sets,
    flights,
  };
}
