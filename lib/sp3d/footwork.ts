/**
 * 1 人ぶんの「体の向き・足の運びの速さ・どの足がいつ着くか」を、位置の線から決める（正本は specs/sp3d-models.md §18-3）。
 * three.js にも盤面の形にも依存しない。どれも 1/60 秒の刻みの配列で、前後の時間を見て決めてよい（再生の前に全部計算する）。
 */
import { clipInfo, landing, type InfoClip } from "./clipInfo";

export const GAITS = ["walk", "jog", "run", "sprint", "backpedal", "shuffle_l", "shuffle_r"] as const;
export const NG = GAITS.length;
const CYCLE_FALLBACK = [1.5, 2.1, 3.5, 4.5, 1.2, 1.1, 1.1];
const SPEED_FALLBACK = [1.4, 2.9, 5.2, 8, 2.2, 2.4, 2.4];

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;

/** 動き出したとみなす・止まったとみなす速さ（m/s） */
const START_MPS = 0.3;
const STOP_MPS = 0.18;
/** 止まるときは、歩きの足の運びをここで終えて、後ろの足を前の足へそろえる。[速さ m/s, 残りの長さ m, 残りの時間 秒] */
const CLOSE = [0.95, 0.3, 0.75];
/** 動作へ入る前の、これより短い間に着いた足は、「いま着いた足」とみなす（秒） */
const JUST_S = 0.1;
/** 立っている所からの 1 歩目は、足が体の横を通る所から始める（周の割合）。残した足は、もう体の下にあるので、その分だけ早く着く */
const FIRST_STEP = 0.17;
/** これより短い立ち止まりは、前の歩きの続きとして足を選ぶ（コマ） */
const BRIEF_FRAMES = 40;
/** 動作の重みが、乗り切るまで（コマ） */
const JOIN_FRAMES = 11;
/** これより短い移動は、歩きにせず、立ったままの踏み直しで済ませる（m） */
const SHORT_M = 0.5;
/** 止まろうとしている間に、走り方を下げる割合 */
const BRAKE_GEAR = 0.3;
/** 歩幅を縮めても、足の運びはこれより遅くしない（1 秒あたりの周の数） */
const MIN_CADENCE = 0.78;
/** 小刻みに踏むときも、足の運びはここまで（1 秒あたりの周の数。1 周で 2 歩）。横へ速く動く人は、超える分の一部だけ速く踏み、残りは歩幅で進む */
const MAX_CADENCE = 2.5;
const OVER_CADENCE = 0.35;
/** 向きを変える速さの上限（ラジアン/秒）。[立っている・遅い, 走っている]。大きく変えるときは、前後に振り分ける */
const TURN_RATE = [260 * DEG, 460 * DEG];
/** 折り返して蹴る人が、ひと息に回る速さ（ラジアン/秒）と、その前後の時間（秒） */
const HOOK_TURN = [430 * DEG, 0.35];
/** 蹴ったあと、進む向きへ戻るときの上限 */
const AFTER_TURN = 230 * DEG;
/** これより遅い動きは、ボールの方を向いたまま動く（m/s）。[入る, 抜ける] */
const SLOW_MPS = [2.3, 3.1];
/** ただし、長く動くときは、進む方を向く（m）。[横へ, ボールから下がる, キーパー] */
const SLOW_M = [1.7, 3.2, 6];
/** 球がそばを通っていく間は、これだけの道のりを、球を向いたまま歩く（m）。数えるのは、進む向きが球の方からこれより離れている所だけ */
const PAST_M = 5;
const OFF_TURN = 60 * DEG;
/** これより近くで球が蹴られるときも、球を向いたまま歩く（m）。最後の球が止まってから、これだけたったら、行く方を向く（秒） */
const WATCH_M = 13;
const WATCH_S = 0.4;
/** 次の動作（頭で合わせる・蹴る）へ寄るときは、ここまでボールを向いたまま動く（m） */
const SLOW_IN_M = 4.5;
/** ボールから下がるとみなす、進む向きとボールの向きの間 */
const BACK_OFF = 125 * DEG;
/** 進む方を向いて歩くときに、ボールの方へ体を開く角度 */
const WALK_OPEN = 22 * DEG;
/** 体の回る速さの限り（ラジアン/秒）。動作と動作の間が短くても、一瞬では回らない */
const SPIN_MAX = 640 * DEG;
/** 動作の向きへ入る所で、回る速さが 1 コマでこれより変わるときは（ラジアン）、前のこの間（コマ）から、速さごと、なめらかにつなぎ直す */
const EASE_KINK = 0.7 * DEG;
const EASE_FRAMES = 34;
/** 触れる瞬間のこれだけ前（コマ）からは、動きのファイルの向きを動かさない。それより前なら、入ってからも、これだけは（コマ）回り終えていなくてよい */
const EASE_HOLD = 14;
const EASE_ROOM = 8;
/** 続けて同じ側へ回ってよい角度と、それを数える長さ（秒）。超える人は、途中の向き直りを逆回りにしてみる */
const WHIRL = [215 * DEG, 1.5];
/** ボールが横を抜けた側を見る、さかのぼるコマ */
const PASSED = 21;
/** 逆回りにしてみる、向き直りの大きさ */
const WHIRL_TURN = 95 * DEG;
/** 数えるときに、これより速い回り方は、そのぶん多く数える */
const WHIRL_RATE = 520 * DEG;
/** 動作と動作の間がこれより短ければ、進む向きを見ずに、次の動作の向きへ直に回る（秒） */
const STAY_S = 1.3;
/** 体は、いまのボールではなく、これから SEE_S 秒のボールの、だいたいの場所へ向ける。頭の上や横を抜けるだけのボールで、体ごと回らない */
const SEE_S = 0.75;
/** 走ってきて止まるときに、進む向きからボールの方へ体を開くのはここまで。残りは、止まってから */
const ARRIVE_TURN = 80 * DEG;
/** 蹴ったあと、進む向きが体の向きからこれより離れていたら、向き直らずに、ボールの方を向いたまま下がる */
const RETREAT = 95 * DEG;
/** 走りながら受けるとき、進む向きからボールの方へ体を開く角度。[歩く速さ, 走る速さ] */
const OPEN_TURN = [68 * DEG, 34 * DEG];
/** 立ったまま向き直る速さの目安 */
const STAND_TURN_RATE = 190 * DEG;
/** 足を出して外された人は、これだけ速く向き直る。出した足が着くまでの時間（秒） */
const BEATEN_RATE = 300 * DEG;
const LUNGE_S = 0.2;
/** 立っている人が、ボールの動きに気付いてから向き直り始めるまで（秒）。人ごとに違うので、並んだ人が同時に回らない */
const TURN_LATE_S = [0.03, 0.3];

/** 動作の途中で抜けるとき、宙にある足が着くまでの時間は、動きのとおりの長さのこの割合まで縮めてよい */
const LAND_HURRY = 0.6;

export const STAND = 0;
export const MOVE = 1;
/** mode がこれ以上なら、actions の（mode - ACT）番目の動作の途中 */
export const ACT = 2;

export interface FootAction {
  clip: InfoClip;
  zero: number;
  contact: number;
  /** 動作に入る・抜ける時刻 */
  from: number;
  to: number;
  /** 動きの座標の向き */
  yaw: number;
  /** 抜けたあとも、勢いのまま前へ流れる（蹴る動き） */
  flows: boolean;
  /** 進む向きから、触れる瞬間の体の向きまで、宙で開く角度 */
  open: number;
  /** 入る前に、ボールを向いたまま、足を踏んで寄る（キーパー） */
  steps: boolean;
  /** 走ってきた向きと逆へ蹴る人が、体を回す時刻と、回る向き（左 = 1、右 = -1） */
  hook: { at: number; side: number } | null;
  /** 足を出して外された人：出した足が着いたら、体はもう、抜けていった球の方へ回り始める */
  loose?: boolean;
  /** 跳んだだけの人が、宙で、抜けていった球の方へ体をひねる（始まり・着く時刻と、角度） */
  twist?: { from: number; to: number; by: number };
}

export interface FootworkInput {
  frames: number;
  leadIn: number;
  x: Float32Array;
  z: Float32Array;
  ballX: Float32Array;
  ballZ: Float32Array;
  /** 球が蹴られる時刻と、最後の球が止まる時刻（時間の順） */
  kicks: readonly number[];
  /** 体の動作（時間の順。重ならない） */
  actions: readonly FootAction[];
  clips: ReadonlyMap<string, InfoClip>;
  keeper: boolean;
  /** 小さなずれでも向き直す人（キーパー・壁） */
  tight: boolean;
  /** 走りながら受ける間：進む向きと、来るボールの間へ、体を開く。along = 運ぶ人といっしょに動く間（球を向いたまま歩ける所では、開かずに球を向く） */
  opens: readonly { from: number; to: number; along?: boolean }[];
  /** ボールの方からずらして立つ向き */
  jitter: number;
  yaw0: number;
  seed: number;
}

export interface Footwork {
  yaw: Float32Array;
  vx: Float32Array;
  vz: Float32Array;
  /** 移動の動きの強さ（0 = 立つ、1 = 歩く・走る） */
  moveW: Float32Array;
  phase: Float32Array;
  gait: Float32Array;
  mode: Uint8Array;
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
/** -0.5 〜 0.5 周 */
const wrap1 = (a: number): number => a - Math.round(a);

/** 前後 r コマの平均を times 回かける（端は、その値が続くとみなす） */
export function blur(a: Float32Array | Float64Array, r: number, times: number): void {
  const n = a.length;
  if (r < 1 || n < 2) return;
  const src = new Float64Array(n);
  const w = 2 * r + 1;
  for (let k = 0; k < times; k++) {
    src.set(a);
    let sum = src[0] * r;
    for (let i = 0; i <= r; i++) sum += src[Math.min(n - 1, i)];
    for (let i = 0; i < n; i++) {
      a[i] = sum / w;
      sum += src[Math.min(n - 1, i + r + 1)] - src[Math.max(0, i - r)];
    }
  }
}

/** これから n コマの平均（終わりと、次に蹴られる所から先は、その値が続くとみなす） */
function ahead(a: Float32Array, n: number, kicks: readonly number[]): Float32Array {
  const last = a.length - 1;
  const out = new Float32Array(a.length);
  const sum = new Float64Array(a.length + 1);
  for (let i = 0; i <= last; i++) sum[i + 1] = sum[i] + a[i];
  for (let i = last, k = kicks.length - 1, stop = last; i >= 0; i--) {
    while (k >= 0 && kicks[k] >= i) stop = Math.min(last, kicks[k--]);
    const m = Math.min(i + n, stop + 1);
    out[i] = (sum[m] - sum[i] + (i + n - m) * a[m - 1]) / n;
  }
  return out;
}

interface Seg {
  kind: number;
  from: number;
  /** この番号は含まない */
  to: number;
}

export function planFootwork(q: FootworkInput): Footwork {
  const { frames: n, x, z, ballX: bx, ballZ: bz, actions } = q;
  const timeOf = (i: number) => i * DT - q.leadIn;
  const cycle = GAITS.map((g, i) => q.clips.get(g)?.meta.cycleM ?? CYCLE_FALLBACK[i]);
  const pace = GAITS.map((g, i) => q.clips.get(g)?.meta.speed ?? SPEED_FALLBACK[i]);

  /* ---------- 速さ ---------- */
  const vx = new Float32Array(n);
  const vz = new Float32Array(n);
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 2);
    const b = Math.min(n - 1, i + 2);
    vx[i] = (x[b] - x[a]) / ((b - a) * DT);
    vz[i] = (z[b] - z[a]) / ((b - a) * DT);
    speed[i] = len(vx[i], vz[i]);
  }

  /* ---------- 立つ・動く・動作の区間 ---------- */
  const mode = new Uint8Array(n);
  let go = false;
  for (let i = 0; i < n; i++) {
    go = speed[i] > (go ? STOP_MPS : START_MPS);
    mode[i] = go ? MOVE : STAND;
  }
  const runsOf = (): Seg[] => {
    const out: Seg[] = [];
    for (let i = 0; i < n; ) {
      let j = i;
      while (j < n && mode[j] === mode[i]) j++;
      out.push({ kind: mode[i], from: i, to: j });
      i = j;
    }
    return out;
  };
  // 一瞬の止まりは続きとみなし、ほんの少しの動きは立ったままにする
  for (const s of runsOf()) if (s.kind === STAND && s.from > 0 && s.to < n && s.to - s.from < 8) mode.fill(MOVE, s.from, s.to);
  for (const s of runsOf()) {
    if (s.kind !== MOVE) continue;
    let d = 0;
    for (let i = s.from + 1; i < s.to; i++) d += len(x[i] - x[i - 1], z[i] - z[i - 1]);
    const steps = actions.some((a) => a.steps && a.from > timeOf(s.from) && a.from < timeOf(s.to) + 0.1);
    if (d < (steps ? SHORT_M * 0.35 : SHORT_M)) mode.fill(STAND, s.from, s.to);
  }
  actions.forEach((a, k) => {
    for (let i = 0; i < n; i++) {
      const t = timeOf(i);
      if (t >= a.from && t < a.to) mode[i] = ACT + k;
    }
  });
  runsOf().forEach((s, k, all) => {
    if (s.kind !== MOVE || (k < all.length - 1 && all[k + 1].kind !== STAND)) return;
    let e = s.to;
    let left = 0;
    while (e > s.from && speed[e - 1] < CLOSE[0] && left < CLOSE[1] && s.to - e < CLOSE[2] * FPS) {
      e--;
      left += speed[e] * DT;
    }
    mode.fill(STAND, e, s.to);
  });
  const segs = runsOf();

  /* ---------- 向き ---------- */
  const see = Math.round(SEE_S * FPS);
  // 次に蹴られた球が、どこへ行くかは、蹴られるまで分からない（守る人が、打たれる前からゴールの方を向かない）
  const kicked = q.kicks.map((t) => Math.round((t + q.leadIn) * FPS));
  const calm = kicked.length ? kicked[kicked.length - 1] + Math.round(WATCH_S * FPS) : -1;
  const seeX = ahead(bx, see, kicked);
  const seeZ = ahead(bz, see, kicked);
  const ballYaw = (i: number, fallback: number): number =>
    len(seeX[i] - x[i], seeZ[i] - z[i]) > 0.6 ? Math.atan2(seeX[i] - x[i], seeZ[i] - z[i]) : fallback;
  /** 足を出して外された人が向き直る側：球が、実際に抜けていった側 */
  const lunges = actions.filter((a) => a.loose).map((a) => {
    const c = clamp(Math.round((a.contact + q.leadIn) * FPS), 1, n - 1);
    let sum = 0;
    for (let i = Math.max(1, c - 12); i < Math.min(n, c + 24); i++) if (len(bx[i] - x[i], bz[i] - z[i]) > 0.2) sum += wrap(Math.atan2(bx[i] - x[i], bz[i] - z[i]) - Math.atan2(bx[i - 1] - x[i - 1], bz[i - 1] - z[i - 1]));
    return { from: c + 6, to: c + 54, side: Math.sign(sum) };
  });
  /** 体の向きを、初めから終わりまで決める。against = 逆回りにする、大きな向き直りのコマ */
  const aim = (against: number[]): { yaw: Float32Array; big: number[] } => {
    /** 大きな向き直りを始めたコマ */
    const big: number[] = [];
    const around = (to: number, i: number): number => {
      const d = to - cur;
      if (Math.abs(d) < WHIRL_TURN) return to;
      if (!big.length || i > big[big.length - 1] + 3) big.push(i);
      return against.includes(i) ? to - Math.sign(d) * Math.PI * 2 : to;
    };
    /** 向きたい方。前のコマから続く角度 */
    const want = new Float64Array(n);
    /** 動かせない所（動作の途中） */
    const pin = new Uint8Array(n);
    let cur = ballYaw(0, q.yaw0) + q.jitter;
    /** 前の向きから、次の向きへ。大きく変えるときは、ボールに背を向けない方へ回る */
    const turnTo = (to: number, i: number): number => {
      const d = wrap(to - cur);
      const other = d - Math.sign(d) * Math.PI * 2;
      const l = lunges.find((o) => i >= o.from && i < o.to);
      if (l && Math.abs(d) > 70 * DEG) return Math.sign(d) === l.side ? cur + d : cur + other;
      if (Math.abs(d) < 145 * DEG) return cur + d;
      // 横を抜けていったボールは、抜けた側から目で追う（真後ろへ行ってからでは、どちら側か決まらない）
      const ball = ballYaw(Math.max(0, i - PASSED), cur);
      return Math.abs(wrap(cur + other / 2 - ball)) < Math.abs(wrap(cur + d / 2 - ball)) ? cur + other : cur + d;
    };
    segs.forEach((s, k) => {
      const next = segs[k + 1];
      if (s.kind === STAND) {
        let turn: { from: number; to: number; a: number; b: number } | null = null;
        let rest = 0;
        let due = -1;
        const prev = segs[k - 1];
        const done = prev && prev.kind >= ACT ? actions[prev.kind - ACT] : null;
        const beaten = !!done && (!!done.loose || !!done.twist);
        const late = q.keeper || done?.loose ? 0 : Math.round((TURN_LATE_S[0] + (TURN_LATE_S[1] - TURN_LATE_S[0]) * ((q.seed * 7.3) % 1)) * FPS * (beaten ? 0.5 : 1));
        const limit = (q.tight ? 13 : 34) * DEG;
        for (let i = s.from; i < s.to; i++) {
          if (turn) {
            cur = turn.a + (turn.b - turn.a) * smooth((i - turn.from) / (turn.to - turn.from));
            if (i >= turn.to) {
              turn = null;
              rest = i + 14;
            }
          } else if (i >= rest) {
            const to = turnTo(ballYaw(Math.min(n - 1, i + 6), cur) + q.jitter, i);
            if (Math.abs(to - cur) <= limit) due = -1;
            else if (due < 0 && late) due = i + late;
            else if (i >= due) {
              due = -1;
              // 終わりまでに向き終える。間に合わない向き直りは、始めない
              const b = around(to, i);
              const need = Math.min(n - 8 - i, Math.round(clamp(Math.abs(b - cur) / (beaten ? BEATEN_RATE : STAND_TURN_RATE), 0.42, Math.abs(b - cur) > Math.PI ? 1.4 : 1.1) * FPS));
              // すぐ走り出すなら、そちらへの向き直りに任せる
              if (need > 0.3 * FPS && (!next || next.kind === STAND || i + need * 0.7 < s.to)) turn = { from: i, to: i + need, a: cur, b };
            }
          }
          want[i] = cur;
        }
        return;
      }
      if (s.kind >= ACT) {
        const a = actions[s.kind - ACT];
        const set = timeOf(s.from) + Math.min(0.2, Math.max(0, a.contact - 0.15 - timeOf(s.from)));
        for (let i = s.from; i < s.to; i++) {
          const air = a.twist ? a.twist.by * smooth((timeOf(i) - a.twist.from) / (a.twist.to - a.twist.from)) : 0;
          cur = around(turnTo(a.yaw + rootYaw(a.clip, timeOf(i) - a.zero) - closed(a, timeOf(i)) + air, i), i);
          want[i] = cur;
          if ((!s.from || timeOf(i) >= set) && !(a.loose && timeOf(i) > a.contact + LUNGE_S)) pin[i] = 1;
        }
        return;
      }
      // 進む向き。遅い所（出だし・止まり際）は、近くの速い所の向きを使う
      const way = Math.atan2(x[s.to - 1] - x[s.from], z[s.to - 1] - z[s.from]);
      const travel = new Float64Array(s.to - s.from).fill(Number.NaN);
      let hold = Number.NaN;
      for (let i = s.from; i < s.to; i++) {
        if (speed[i] > 0.7) hold = Math.atan2(vx[i], vz[i]);
        travel[i - s.from] = hold;
      }
      for (let i = s.to - 1; i >= s.from; i--) {
        if (Number.isNaN(travel[i - s.from])) travel[i - s.from] = Number.isNaN(hold) ? way : hold;
        else hold = travel[i - s.from];
      }
      const after = segs[k - 1]?.kind ?? STAND;
      const flows = after >= ACT && actions[after - ACT].flows;
      /** 受けてすぐ蹴るなど、足元のボールのそばで、短い間だけ動く */
      const brief = after >= ACT && !!next && next.kind >= ACT && (s.to - s.from) * DT < STAY_S;
      const act = next && next.kind >= ACT ? actions[next.kind - ACT] : null;
      const hook = act?.hook;
      /** 次の動作の、始まりの向き */
      const ready = act ? act.yaw + rootYaw(act.clip, timeOf(next.from) + 0.2 - act.zero) - closed(act, timeOf(next.from) + 0.2) : 0;
      for (let i = s.from; i < s.to; ) {
        // 遅い所が続く間は、ボールの方を向いたまま、横・後ろへ動く
        let j = i;
        let d = 0;
        let slow = speed[i] < SLOW_MPS[0] || !!act?.steps;
        const kind = slow;
        while (j < s.to) {
          if (j === calm && j > i) break;
          slow = speed[j] < (kind ? SLOW_MPS[1] : SLOW_MPS[0]) || !!act?.steps;
          if (slow !== kind) break;
          d += speed[j] * DT;
          j++;
        }
        const m = (i + j) >> 1;
        // 足元に球がある人か（区間の大半）、すぐそばを球が通っていくだけの人か
        let own = 0;
        let by = 0;
        /** 球のない方へ歩く道のり */
        let off = 0;
        for (let k = i; k < j; k++) {
          if (Math.abs(wrap(travel[k - s.from] - ballYaw(k, travel[k - s.from]))) > OFF_TURN) off += speed[k] * DT;
          const r = len(bx[k] - x[k], bz[k] - z[k]);
          if (r <= 1.2) own++;
          if (r <= 4) by++;
        }
        const mine = own > (j - i) * 0.6;
        const past = !act && !flows && !mine && (by > 12 || kicked.some((f) => f >= i && f < j && len(bx[f] - x[f], bz[f] - z[f]) < WATCH_M));
        const near = len(bx[m] - x[m], bz[m] - z[m]) <= 1.2 && (!!act || mine);
        const away = Math.abs(wrap(travel[m - s.from] - ballYaw(m, travel[m - s.from])));
        const retreats = flows && i === s.from && Math.abs(wrap(travel[m - s.from] - cur)) > RETREAT;
        const face = kind && (!flows || retreats) && (past ? off < PAST_M : d < (act ? Math.max(SLOW_IN_M, SLOW_M[q.keeper ? 2 : 0]) : SLOW_M[q.keeper ? 2 : away > BACK_OFF ? 1 : 0])) && !near;
        const most = i > s.from && !q.keeper ? ARRIVE_TURN : Math.PI;
        // 足元のボールを蹴る前に、踏み直して回り込む間：行ったり来たりの向きではなく、蹴る向きへ直に回る
        const turns = kind && near && act && j >= s.to - 2 && (i > s.from || brief);
        const opens = kind && !flows && !near && d > 0.8;
        const start = i;
        for (; i < j; i++) {
          const go = travel[i - s.from];
          const t = timeOf(i);
          if (hook && t > hook.at - 1.2) {
            // 折り返す人は、触るまでは進む向きのまま。触ったら、決めた側へひと息に回る
            const d = wrap((t < hook.at ? go : ready) - cur);
            cur = t < hook.at ? around(cur + d, i) : cur + (d * hook.side < -0.5 ? d + hook.side * Math.PI * 2 : d);
            want[i] = cur;
            continue;
          }
          // 蹴られる球を見ている人は、止まりきる前に、後ろ歩きまで回ってよい
          const wide = past ? most + (Math.PI - most) * smooth((i - start) / 30) : most;
          let to = turns ? ready : face ? go + clamp(wrap(ballYaw(i, cur) + q.jitter * 0.5 - go), -wide, wide) : go;
          if (opens && !face && !turns) to = go + clamp(wrap(ballYaw(i, go) - go), -WALK_OPEN, WALK_OPEN) * smooth((SLOW_MPS[1] - speed[i]) / 0.8);
          if (q.opens.some((o) => t >= o.from && t < o.to && !(o.along && face))) {
            const most = OPEN_TURN[0] + (OPEN_TURN[1] - OPEN_TURN[0]) * smooth((speed[i] - 1.2) / 2.8);
            to = go + clamp(wrap(ballYaw(i, go) - go), -most, most);
          }
          cur = around(turnTo(to, i), i);
          want[i] = cur;
        }
      }
    });
    /* 回る速さに限りを付ける。向きを変える所の前と後に、同じだけ振り分ける。動作の途中は動かさない */
    const r = new Float64Array(n);
    for (let i = 0; i < n; i++) r[i] = (TURN_RATE[0] + (TURN_RATE[1] - TURN_RATE[0]) * smooth((speed[i] - 0.6) / 2)) * DT;
    for (const { hook } of actions) if (hook) for (let i = 0; i < n; i++) if (Math.abs(timeOf(i) - hook.at) < HOOK_TURN[1]) r[i] = Math.max(r[i], HOOK_TURN[0] * DT);
    blur(r, 6, 1);
    // 動作が終わった所から、回る速さを少しずつ上げる（1 コマで、体ごと回り出さないように）
    for (let i = 1; i < n; i++) if (pin[i - 1] && !pin[i]) for (let k = 0; k < 10 && i + k < n && !pin[i + k]; k++) r[i + k] *= smooth((k + 1) / 10);
    // 蹴ったあとは、流れながら、ゆっくり進む向きへ戻る
    segs.forEach((s, k) => {
      const p = segs[k - 1];
      if (s.kind !== MOVE || !p || p.kind < ACT || !actions[p.kind - ACT].flows) return;
      for (let i = s.from; i < Math.min(s.to, s.from + 42); i++) r[i] = Math.min(r[i], AFTER_TURN * DT);
    });
    const fore = Float64Array.from(want);
    const aft = Float64Array.from(want);
    const lo = new Float64Array(n);
    const hi = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i && !pin[i]) fore[i] = fore[i - 1] + clamp(want[i] - fore[i - 1], -r[i], r[i]);
      lo[i] = pin[i] ? want[i] : i ? lo[i - 1] - r[i] : -Infinity;
      hi[i] = pin[i] ? want[i] : i ? hi[i - 1] + r[i] : Infinity;
    }
    for (let i = n - 2; i >= 0; i--) {
      if (!pin[i]) aft[i] = aft[i + 1] + clamp(want[i] - aft[i + 1], -r[i], r[i]);
      lo[i] = Math.max(lo[i], lo[i + 1] - r[i]);
      hi[i] = Math.min(hi[i], hi[i + 1] + r[i]);
    }
    const turned = new Float64Array(n);
    for (let i = 0; i < n; i++) turned[i] = lo[i] > hi[i] ? (lo[i] + hi[i]) / 2 : clamp((fore[i] + aft[i]) / 2, lo[i], hi[i]);
    // 角を丸める。動作の途中（触れる前後）は、動きの向きのまま
    const soft = Float64Array.from(turned);
    blur(soft, 5, 2);
    const free = new Float64Array(n);
    for (let i = 0; i < n; i++) free[i] = 1 - pin[i];
    blur(free, 4, 1);
    const yaw = new Float32Array(n);
    for (let i = 0; i < n; i++) yaw[i] = turned[i] + (soft[i] - turned[i]) * (1 - pin[i]) * free[i];
    const hits = actions.map((a) => clamp(Math.round((a.contact + q.leadIn) * FPS), 0, n - 1));
    // 動作の向きへ入る所は、角で曲がらない。前は、回り切れていない分を、入る 1 コマで、体ごと回っていた（最大 11 度）
    for (const s of segs) {
      if (s.kind < ACT) continue;
      let p = s.from;
      while (p < s.to && !pin[p]) p++;
      if (p < 3 || p >= Math.min(s.to, n - 2) || pin[p - 1]) continue;
      const kink = (i: number): number => Math.abs(yaw[i + 1] - 2 * yaw[i] + yaw[i - 1]);
      if (Math.max(kink(p), kink(p - 1)) < EASE_KINK) continue;
      let back = 0;
      while (back < EASE_FRAMES && p - back > 2 && !pin[p - back - 1]) back++;
      const room = clamp(hits[s.kind - ACT] - EASE_HOLD - p, 0, EASE_ROOM);
      let best = Infinity;
      let span = [0, 0];
      for (let late = 0; late <= room; late += 2) {
        const b = p + late;
        const v1 = yaw[b + 1] - yaw[b];
        for (let w = 3; w <= back; w++) {
          const a = p - w;
          const v0 = yaw[a] - yaw[a - 1];
          const d = yaw[b] - yaw[a];
          const m = b - a;
          const jolt = Math.max(Math.abs((6 * d) / m - 4 * v0 - 2 * v1), Math.abs((-6 * d) / m + 2 * v0 + 4 * v1)) / m;
          const cost = jolt + (w + late) * 0.004 * DEG;
          if (cost < best) [best, span] = [cost, [a, b]];
        }
      }
      const [a, b] = span;
      const m = b - a;
      if (m < 2) continue;
      const [y0, y1, v0, v1] = [yaw[a], yaw[b], yaw[a] - yaw[a - 1], yaw[b + 1] - yaw[b]];
      for (let i = a + 1; i < b; i++) {
        const u = (i - a) / m;
        const w = u * u * (3 - 2 * u);
        yaw[i] = y0 + (y1 - y0) * w + m * u * (1 - u) * (v0 * (1 - u) - v1 * u);
      }
    }
    // 動作の間が短くて回り切れないときも、一瞬では回さない。触れる瞬間の向きから、前後へたどる
    hits.forEach((h, k) => {
      const a = k ? (hits[k - 1] + h) >> 1 : 0;
      const b = k < hits.length - 1 ? (h + hits[k + 1]) >> 1 : n;
      for (let i = h - 1; i >= a; i--) yaw[i] = yaw[i + 1] + clamp(yaw[i] - yaw[i + 1], -SPIN_MAX * DT, SPIN_MAX * DT);
      for (let i = h + 1; i < b; i++) yaw[i] = yaw[i - 1] + clamp(yaw[i] - yaw[i - 1], -SPIN_MAX * DT, SPIN_MAX * DT);
    });
    return { yaw, big };
  };
  /** 続けて同じ側へ回った角度のうち、いちばん大きいもの */
  const whirl = (yaw: Float32Array): number => {
    let most = 0;
    let fast = 0;
    for (let i = 0; i < n; i += 3) {
      for (let k = i + 3; k < Math.min(n, i + WHIRL[1] * FPS); k += 3) most = Math.max(most, Math.abs(yaw[k] - yaw[i]));
      if (i > 5) fast = Math.max(fast, Math.abs(yaw[i] - yaw[i - 6]) / (6 * DT));
    }
    return most + Math.max(0, fast - WHIRL_RATE) * 0.4;
  };
  let facing = aim([]);
  let most = whirl(facing.yaw);
  // ボールを目で追ったあと、逆の方へ走り出す人など：行きと同じ側へ回り続けて 1 回転しないように、回る側を選び直す
  for (const against: number[] = []; most > WHIRL[0] && against.length < 2; ) {
    let found = -1;
    for (const i of facing.big) {
      if (against.includes(i) || lunges.some((l) => i >= l.from && i < l.to)) continue;
      const other = aim([...against, i]);
      const m = whirl(other.yaw);
      if (m > most - 25 * DEG) continue;
      most = m;
      found = i;
    }
    if (found < 0) break;
    against.push(found);
    facing = aim(against);
  }
  const { yaw } = facing;

  /* ---------- 歩幅の段と、動きの強さ ---------- */
  const gait = new Float32Array(n * NG);
  const moveW = new Float32Array(n);
  const rate = new Float32Array(n);
  const parts = GAITS.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    // 止まろうとしている間は、その速さより 1 段下の走り方（脚を後ろへ跳ね上げず、細かく踏む）
    const [p, q] = [Math.max(0, i - 6), Math.min(n - 1, i + 6)];
    const s = speed[i] * (1 - BRAKE_GEAR * smooth(((speed[p] - speed[q]) / ((q - p) * DT) - 1.5) / 3));
    let f = 1;
    let b = 0;
    let side = 0;
    if (s > 0.12) {
      const loc = wrap(Math.atan2(vx[i], vz[i]) - yaw[i]);
      const c = Math.cos(loc);
      side = Math.sin(loc);
      f = c > 0 ? c * c : 0;
      b = c < 0 ? c * c : 0;
    }
    let g = 0;
    while (g < 2 && s > pace[g + 1]) g++;
    const up = clamp((s - pace[g]) / (pace[g + 1] - pace[g]), 0, 1);
    parts[g][i] += f * (1 - up);
    parts[g + 1][i] += f * up;
    parts[4][i] = b;
    parts[side > 0 ? 5 : 6][i] = side * side;
  }
  for (const p of parts) blur(p, 4, 2);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (const p of parts) sum += p[i];
    let L = 0;
    let V = 0;
    for (let k = 0; k < NG; k++) {
      const w = parts[k][i] / (sum || 1);
      gait[i * NG + k] = w;
      L += w * cycle[k];
      V += w * pace[k];
    }
    const s = speed[i];
    // 遅いときは、歩幅も回転も小さくする。ただし回転は、足を引きずって見えない所まで
    const amp = clamp(Math.min(Math.sqrt(s / V), s / (MIN_CADENCE * L)), 0, 1);
    moveW[i] = mode[i] === STAND ? 0 : amp;
    // 走り出し・止まり際・向きを変える間は、小刻みに踏む
    const a = Math.max(0, i - 6);
    const c = Math.min(n - 1, i + 6);
    const change = Math.abs(speed[c] - speed[a]) / ((c - a) * DT);
    const spin = Math.abs(yaw[c] - yaw[a]) / ((c - a) * DT);
    const own = Math.max(s / Math.max(L * amp, 0.12), mode[i] === STAND ? 0 : MIN_CADENCE);
    const busy = own * (1 + 0.22 * clamp((change - 1.5) / 4, 0, 1)) * (1 + 0.45 * clamp((spin / DEG - 60) / 240, 0, 1));
    rate[i] = Math.min(busy, MAX_CADENCE + OVER_CADENCE * Math.max(0, own - MAX_CADENCE));
  }
  blur(moveW, 3, 2);

  /* ---------- 足の運び（0 = 左足が着く、0.5 = 右足が着く） ---------- */
  const phase = new Float32Array(n);
  const inc = (i: number) => rate[i] * DT;
  let ph = q.seed;
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    if (s.kind !== MOVE) {
      if (s.kind >= ACT) {
        const a = actions[s.kind - ACT];
        // 入るところは、それまでの続き。抜けるところは、最後に着いた足から数える
        for (let i = s.from; i < s.to; i++) phase[i] = ph + (phaseSum(s.from, i));
        const info = clipInfo(a.clip);
        const out = timeOf(s.to) - a.zero;
        const last = info && landing(info, out, true);
        if (last) {
          const turn = Math.max(rate[s.to - 1], MIN_CADENCE);
          let at = (out - last.at) * turn;
          // まだ宙にある足（球を止めた足）は、動きの中で着くはずの時刻より、あまり早くは着けない
          const land = landing(info, out);
          if (land && land.side !== last.side) at = Math.min(at, 0.5 - (land.at - out) * LAND_HURRY * turn);
          at += last.side ? 0.5 : 0;
          // 数え直すのは、動作に乗り切ってから（短い動作で、入りかけに数え直すと、腕の振りが 1 コマで跳ぶ）
          const m = Math.max(s.from, s.to - 24, Math.min(s.from + JOIN_FRAMES, s.to - 4));
          let v = at;
          for (let i = s.to - 1; i >= m; i--) {
            phase[i] = v;
            v -= inc(i);
          }
          ph = at;
        } else ph = phase[s.to - 1];
      } else {
        for (let i = s.from; i < s.to; i++) phase[i] = ph;
      }
      continue;
    }
    const total = phaseSum(s.from, s.to);
    const prev = segs[k - 1];
    const next = segs[k + 1];
    const open = !prev || prev.kind === STAND;
    /** 次の動作で、次に着く足と時刻に合う足の運び */
    let want = Number.NaN;
    if (next && next.kind >= ACT) {
      const a = actions[next.kind - ACT];
      const info = clipInfo(a.clip);
      const u = timeOf(next.from) - a.zero;
      // 入るところで、ちょうど足が着いたばかりなら、その足に合わせる
      const just = info && landing(info, u + 0.02, true);
      const land = just && u - just.at < JUST_S ? just : info && landing(info, u + 0.02);
      if (land && land.at - u < 0.5) want = (land.side ? 0.5 : 0) - (land.at - u) * rate[next.from];
    }
    // 立っている所からの 1 歩目は、進む側の足から出す
    let start = ph;
    if (open) {
      const m = Math.min(s.to - 1, s.from + 12);
      const side = Math.sin(wrap(Math.atan2(vx[m], vz[m]) - yaw[m]));
      const straight = Math.abs(side) <= 0.3;
      // すぐに歩き出すときは、後ろに残った足を引き寄せる時間しか無いので、前にあった足から出す
      const brief = straight && !!prev && segs[k - 2]?.kind === MOVE && prev.to - prev.from < BRIEF_FRAMES;
      const left = brief ? (((ph + 0.08) % 1) + 1) % 1 < 0.5 : straight ? q.seed >= 0.5 : side > 0;
      start = left ? 0.5 + FIRST_STEP : FIRST_STEP;
      if (!Number.isNaN(want) && Math.abs(wrap1(want - start - total)) > 0.25 && !(brief && total > 2)) start += 0.5;
    }
    let scale = 1;
    if (!Number.isNaN(want) && total > 0.05) {
      let miss = wrap1(want - start - total);
      if (open) {
        const slack = clamp(miss, -0.07, 0.07);
        start += slack;
        miss -= slack;
      }
      scale = clamp((total + miss) / total, 0.8, 1.25);
    }
    // 立つ動きと混ざり始める前（まだ重みが 0 の間）に、最初の一歩の形へ替えておく
    if (prev?.kind === STAND) phase.fill(start, Math.max(s.from - 13, prev.from ? (prev.from + prev.to) >> 1 : 0), s.from);
    let v = start;
    for (let i = s.from; i < s.to; i++) {
      phase[i] = v;
      v += inc(i) * scale;
    }
    ph = v;
  }

  function phaseSum(a: number, b: number): number {
    let sum = 0;
    for (let i = a; i < b; i++) sum += inc(i);
    return sum;
  }

  return { yaw, vx, vz, moveW, phase, gait, mode };
}

/** 走ってきて跳ぶ人が、まだ開いていない角度。踏み切ってから触れるまでに開き、触れたあとは、半分だけ戻しながら下りる */
function closed(a: FootAction, t: number): number {
  const u = t - a.contact;
  return a.open ? a.open * (u < 0 ? 1 - smooth((u + 0.28) / 0.26) : 0.5 * smooth(u / 0.32)) : 0;
}

function rootYaw(clip: InfoClip, u: number): number {
  const r = clip.root;
  if (!r) return 0;
  const n = r.length / 3;
  const f = (clamp(u, 0, clip.dur) / clip.dur) * (n - 1);
  const a = Math.min(n - 1, Math.floor(f));
  const b = Math.min(n - 1, a + 1);
  return r[a * 3 + 2] + (r[b * 3 + 2] - r[a * 3 + 2]) * (f - a);
}
