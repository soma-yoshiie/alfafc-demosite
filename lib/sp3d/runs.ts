/**
 * 1 本の線を走る進み方（specs/sp3d-models.md §18-1）。three にも画面にも依存しない。
 * 走り出し・曲がり角・止まる所（蹴る所）で、人の体に無理のない速さになるようにする。
 */
export interface Spot {
  x: number;
  z: number;
}

/** 曲がり角で出せる、横への加速 × 曲がるのにかける時間（m/s） */
const CORNER = 4.2;
/** ゆるい弧を走り続けるときの、横への加速の限り（m/s²） */
const ARC_ACC = 9;
/** 曲がり具合を測る幅（m） */
const REACH_M = 0.9;
const STEP_M = 0.12;

/** 走り出しの始めだけ、ゆるく出る（道のりと、その間の加速） */
export interface SoftStart {
  m: number;
  up: number;
}

export interface RunProfile {
  /** 止まらずに走り切るのに要る時間（秒） */
  dur: number;
  /** 道のり（m） */
  length: number;
  /** 時間の割合 u（0〜1）での場所 */
  at: (u: number, out: Spot) => void;
}

/** 角度 a（ラジアン）だけ向きを変えるときに、出していられる速さ */
export const cornerSpeed = (a: number): number => CORNER / Math.max(0.2, Math.abs(a));

/**
 * pts をたどる。v0・v1 は始めと終わりの速さ（m/s）、top は上限、up・down は加速と減速（m/s²）、soft は出だし
 */
export function runProfile(
  pts: readonly Spot[],
  { v0 = 0, v1 = 0, top = 7.4, up = 5, down = 6, soft }: { v0?: number; v1?: number; top?: number; up?: number; down?: number; soft?: SoftStart } = {}
): RunProfile {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const length = cum[cum.length - 1];
  const place = (s: number, out: Spot) => {
    let k = 1;
    while (k < pts.length - 1 && cum[k] < s) k++;
    const a = pts[k - 1];
    const b = pts[k] ?? a;
    const d = (cum[k] ?? 0) - cum[k - 1];
    const r = d > 1e-9 ? Math.min(1, Math.max(0, (s - cum[k - 1]) / d)) : 0;
    out.x = a.x + (b.x - a.x) * r;
    out.z = a.z + (b.z - a.z) * r;
  };
  if (length < 1e-4) return { dur: 0, length: 0, at: (_, out) => place(0, out) };
  const n = Math.max(2, Math.min(600, Math.ceil(length / STEP_M)));
  const ds = length / n;
  const v = new Float64Array(n + 1);
  const o = { x: 0, z: 0 };
  const p = { x: 0, z: 0 };
  const q = { x: 0, z: 0 };
  const w = Math.min(REACH_M, length / 2);
  for (let i = 0; i <= n; i++) {
    const s = i * ds;
    v[i] = top;
    if (s < w * 0.5 || s > length - w * 0.5) continue;
    place(Math.max(0, s - w), o);
    place(s, p);
    place(Math.min(length, s + w), q);
    const a = Math.atan2(p.x - o.x, p.z - o.z);
    const b = Math.atan2(q.x - p.x, q.z - p.z);
    const turn = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
    v[i] = Math.min(top, cornerSpeed(turn), Math.sqrt((ARC_ACC * w) / Math.max(1e-3, turn)));
  }
  v[0] = Math.min(v[0], v0);
  v[n] = Math.min(v[n], v1);
  for (let i = 1; i <= n; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * (soft && i * ds <= soft.m + 1e-6 ? soft.up : up) * ds));
  for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * down * ds));
  const time = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) time[i] = time[i - 1] + (2 * ds) / Math.max(0.05, v[i] + v[i - 1]);
  const dur = time[n];
  return {
    dur,
    length,
    at: (u, out) => {
      const t = Math.min(1, Math.max(0, u)) * dur;
      let lo = 0;
      let hi = n;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (time[m] <= t) lo = m;
        else hi = m;
      }
      // 1 区切りの中は、同じ加速で進む
      const T = time[hi] - time[lo];
      const k = T > 1e-9 ? (t - time[lo]) / T : 0;
      const a = v[lo];
      const b = v[hi];
      place(lo * ds + T * (a * k + ((b - a) * k * k) / 2), out);
    },
  };
}

/** 頭で合わせるとき、走る向きから体を開ける限りと、そこから首を回せる限り（度） */
export const HEAD_OPEN = 72;
export const HEAD_NECK = 42;
/** ボールの来た方から、これより離れた向きへ出すときは、てっぺんですらす（度） */
export const FLICK = 130;
/**
 * 走ってきた勢いのまま跳んで、頭で合わせられるか（ラジアン）。
 * side = ボールを押す向き（出る速さ − 来る速さ）、run = 走る向き、out = ボールの出る向き、from = ボールの来る方
 */
export function headsOnRun(side: number, run: number, out: number, from: number): boolean {
  const apart = (a: number, b: number) => (Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) * 180) / Math.PI;
  return apart(out, from) > FLICK + 11 || apart(side, run) < HEAD_OPEN + HEAD_NECK + 12;
}
