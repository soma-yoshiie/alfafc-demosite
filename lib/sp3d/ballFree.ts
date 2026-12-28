/**
 * だれも触っていないボールの動き（正本は specs/sp3d-models.md §18-6）。three.js にも盤面の形にも依存しない。
 *
 * ゴールへ入ったボール・枠を外れたボール・頭ではね返したボールを、重力・弾み・転がりのとおりに、1/60 秒の
 * 刻みで前もって計算する（時刻だけで決まる）。ゴールの網は、ボールに押されて膨らみ、ボールを受け止める。
 */
import type { Vec3 } from "./motionPlan";

const FPS = 60;
/** 1 コマを、さらに細かく分けて積み上げる数（網に当たる間は 0.03 秒ほど） */
const SUB = 16;
const H = 1 / (FPS * SUB);
const G = 9.8;
const BALL_R = 0.11;
/** 芝で弾むときに残る速さ（上下・横）と、転がるときの減速（m/s²） */
const BOUNCE = 0.56;
const SKID = 0.8;
const ROLL = 1.5;
/** 空気の抵抗（速さの 2 乗にかける。1/m） */
const DRAG = 0.011;
/** 網のばね（1/s²）・ゆるみ（1/s）。押し返す力は弱い（網は勢いをほとんど吸い取る）。sink = 網に沿って滑るときの減速（1/s） */
const NET = { push: 1100, damp: 12, back: 0.005, sink: 7 };
/**
 * 網の下のふちは地面の棒に、横のふちは後ろの支えに結んである。外へ伸びてよい量は、ふちで m、そこから tall 離れるまでに give までゆるみ、その先は 1m あたり rise。
 * 転がる球は、棒に当たって小さく跳ね、ゆるんだ網に包まれてから、棒の内側へ滑り下りる（球の中心は、棒の真上までしか行かない）。grip：網の引っかかり
 */
const SILL = { m: 0.01, give: 0.14, tall: 0.12, rise: 0.4, grip: 0.2 };
/** ゴールの柱の太さの半分（m） */
const POST_R = 0.06;
/** ゴールの後ろと横の、看板までの距離（m。ピッチの真ん中から）と、看板の高さ */
const BOARDS = { x: 37.4, z: 56.5, y: 1.1 };
/** 倒れた人の体に当たったとき：はね返る割合・押し出す速さの限り（m/s）・こすれて失う割合・上から乗ったとみなす向き */
const BODY = { back: 0.15, push: 1.5, rub: 0.02, top: 0.6 };
/** 止まるまで計算する長さの限り（秒） */
const LONG_S = 5;

export interface GoalSize {
  /** 内のりの幅・高さと、下の奥行き（m） */
  width: number;
  height: number;
  depth: number;
}

/** 転がって返る球が当たる体（倒れたキーパー）：部分の太さと、時刻 t の、骨 2 つの端（ワールド。1 つに 6 つ）。球（x, z）から遠ければ false */
export interface Lying {
  r: readonly number[];
  at: (t: number, x: number, z: number, out: Float32Array) => boolean;
}

/** 網の、ボールに押されている所 */
export interface NetPush {
  /** 押されている所（ワールド）と、押されて動いた量（m） */
  x: number;
  y: number;
  z: number;
  px: number;
  py: number;
  pz: number;
  /** ボールの中心（ワールド）。網は、ボールの内側へは入らない */
  bx: number;
  by: number;
  bz: number;
  /** 初めて当たってからの秒と、いちばん深く押した量（m）。揺れの大きさに使う */
  age: number;
  deep: number;
}

export interface FreeBall {
  start: number;
  end: number;
  /** 1 コマに 3 つ（x, y, z） */
  at: Float32Array;
  /** 網に当たるなら、ゴールの向き（+1 / -1）・当たった時刻・いちばん深い所。押された所は 1 コマに 6 つ */
  net: { goal: 1 | -1; hit: number; deep: number; at: Float32Array } | null;
}

type Side = [number, number, number];
interface NetFace {
  /** 外向きの単位ベクトルと、原点からの距離 */
  n: Side;
  d: number;
  /** 結んであるふち：ふちから中への向き g と、そこから測ったふちの所 c */
  edges: { g: Side; c: number }[];
}
/** ゴールの網の面（ゴールの座標：原点 = 線の真ん中の地面、+z = 奥） */
function netFaces(g: GoalSize): NetFace[] {
  // goal.ts の網の張り方と同じ寸法
  const top = g.height + 0.06;
  const ridgeZ = g.depth * 0.42;
  const ridgeY = top - 0.12;
  const half = g.width / 2 + 0.03;
  const bl = Math.hypot(g.depth - ridgeZ, ridgeY);
  const back: Side = [0, (g.depth - ridgeZ) / bl, ridgeY / bl];
  const tl = Math.hypot(ridgeZ, top - ridgeY);
  const roof: Side = [0, ridgeZ / tl, (top - ridgeY) / tl];
  const ground = { g: [0, 1, 0] as Side, c: 0 };
  // 横の面の、後ろの支え（後ろの面の、ふちでもある）
  const stay = { g: [0, -back[1], -back[2]] as Side, c: -back[2] * g.depth };
  return [
    { n: back, d: back[2] * g.depth + 0.06, edges: [ground, { g: [-1, 0, 0], c: -half }, { g: [1, 0, 0], c: -half }] },
    // 上の面は、押されても、ふちまで届かない
    { n: roof, d: roof[1] * top, edges: [] },
    { n: [1, 0, 0], d: half, edges: [ground, stay] },
    { n: [-1, 0, 0], d: half, edges: [ground, stay] },
  ];
}

/**
 * p から速さ v で飛び出したボール。goal があれば、その網が受け止める（z = ゴールの線）。out = 枠を外れたボールで、
 * 柱に当たるか、網に外から当たる。until = 次にだれかが蹴る時刻（それより先は要らない）。lying = 転がって返る球が当たる体
 */
export function freeBall(start: number, until: number, p: Vec3, v: Vec3, goal: { size: GoalSize; z: number; out?: boolean } | null, lying?: Lying): FreeBall {
  const n = Math.max(2, Math.ceil(Math.min(LONG_S, until - start) * FPS) + 1);
  const at = new Float32Array(n * 3);
  const side: 1 | -1 = goal && goal.z < 0 ? -1 : 1;
  const wide = goal?.out ? goal.size : null;
  const faces = goal && !wide ? netFaces(goal.size) : [];
  const push = goal && !wide ? new Float32Array(n * 6) : null;
  let hit = Infinity;
  let deep = 0;
  // ゴールの座標で積み上げる（奥が +z）
  const gz = goal ? goal.z : 0;
  let [x, y, z] = [p.x * side, p.y, (p.z - gz) * side];
  let [vx, vy, vz] = [v.x * side, v.y, v.z * side];
  if (wide) {
    // 柱に当たっているなら、当たった所の向きへはね返る
    const off = (Math.abs(x) - wide.width / 2 - POST_R) / (POST_R + BALL_R);
    if (Math.abs(off) < 1 && y < wide.height && vz > 0) {
      const [nx, nz] = [off * Math.sign(x), -Math.sqrt(1 - off * off)];
      const into = 1.6 * Math.min(0, vx * nx + vz * nz);
      [vx, vz] = [vx - into * nx, vz - into * nz];
      z = nz * (POST_R + BALL_R);
    }
  }
  let last = n - 1;
  let [now, next] = [new Float32Array(6 * (lying?.r.length ?? 0)), new Float32Array(6 * (lying?.r.length ?? 0))];
  let [here, soon] = [false, false];
  for (let i = 0; i < n; i++) {
    if (lying) {
      [now, next, here] = [next, now, soon];
      soon = lying.at(start + (i + 1) / FPS, x * side, z * side + gz, next);
    }
    at[i * 3] = x * side;
    at[i * 3 + 1] = y;
    at[i * 3 + 2] = z * side + gz;
    if (push) {
      let most = 0;
      for (const f of faces) {
        const pen = x * f.n[0] + y * f.n[1] + z * f.n[2] - f.d + BALL_R;
        if (pen <= most) continue;
        most = pen;
        // 網の面の上の、押されている所
        push[i * 6] = (x + f.n[0] * (BALL_R - pen)) * side;
        push[i * 6 + 1] = y + f.n[1] * (BALL_R - pen);
        push[i * 6 + 2] = (z + f.n[2] * (BALL_R - pen)) * side + gz;
        push[i * 6 + 3] = f.n[0] * pen * side;
        push[i * 6 + 4] = f.n[1] * pen;
        push[i * 6 + 5] = f.n[2] * pen * side;
      }
      if (!most && i) for (let c = 0; c < 3; c++) push[i * 6 + c] = push[i * 6 - 6 + c];
      if (most > 0 && hit === Infinity) hit = start + i / FPS;
      deep = Math.max(deep, most);
    }
    if (!lying && last === n - 1 && y <= BALL_R + 1e-4 && Math.abs(vy) < 0.05 && Math.hypot(vx, vz) < 0.02) last = i;
    for (let s = 0; s < SUB; s++) {
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      let ax = -DRAG * speed * vx;
      let ay = -G - DRAG * speed * vy;
      let az = -DRAG * speed * vz;
      for (const f of faces) {
        const pen = x * f.n[0] + y * f.n[1] + z * f.n[2] - f.d + BALL_R;
        if (pen <= 0) continue;
        const out = vx * f.n[0] + vy * f.n[1] + vz * f.n[2];
        // 網は布のように包むので、勢いを、進んできた向きのまま吸い取る。押し返すのは、横へだけ
        const stop = out > 0.3 ? (NET.push * pen + NET.damp * out) / speed : 0;
        const back = NET.push * NET.back * pen;
        ax -= stop * vx + back * f.n[0] + NET.sink * (vx - out * f.n[0]);
        ay -= stop * vy + NET.sink * 0.35 * (vy - out * f.n[1]);
        az -= stop * vz + back * f.n[2] + NET.sink * (vz - out * f.n[2]);
      }
      vx += ax * H;
      vy += ay * H;
      vz += az * H;
      x += vx * H;
      y += vy * H;
      z += vz * H;
      if (y < BALL_R) {
        y = BALL_R;
        if (vy < -0.5) {
          vy *= -BOUNCE;
          vx *= SKID;
          vz *= SKID;
        } else if (vy < 0) vy = 0;
      }
      for (const f of faces) {
        const pen = x * f.n[0] + y * f.n[1] + z * f.n[2] - f.d + BALL_R;
        if (pen <= 0 || !f.edges.length) continue;
        // いちばん近いふちと、そこからボールの面まで
        let [near, g] = [Infinity, f.edges[0].g];
        for (const e of f.edges) {
          const m = x * e.g[0] + y * e.g[1] + z * e.g[2] - e.c - BALL_R;
          if (m < near) [near, g] = [m, e.g];
        }
        const far = Math.max(0, near);
        const tight = Math.exp(-far / SILL.tall);
        const over = pen - SILL.m - SILL.give * (1 - tight) - SILL.rise * far;
        if (over <= 0) continue;
        const slope = (SILL.give / SILL.tall) * tight + SILL.rise;
        const [wx, wy, wz] = [f.n[0] - slope * g[0], f.n[1] - slope * g[1], f.n[2] - slope * g[2]];
        const size = Math.hypot(wx, wy, wz);
        const [ux, uy, uz] = [wx / size, wy / size, wz / size];
        x -= (over / size) * ux;
        y -= (over / size) * uy;
        z -= (over / size) * uz;
        const into = vx * ux + vy * uy + vz * uz;
        if (into <= 0) continue;
        vx -= into * ux;
        vy -= into * uy;
        vz -= into * uz;
        const along = Math.hypot(vx, vy, vz);
        const k = along > 1e-6 ? Math.max(0, along - SILL.grip * into) / along : 0;
        vx *= k;
        vy *= k;
        vz *= k;
      }
      if (here && soon) hitBody((s + 1) / SUB);
      if (y < BALL_R + 0.004 && vy <= 0.01) {
        // 転がって、だんだん止まる
        const flat = Math.hypot(vx, vz);
        const k = flat > 1e-6 ? Math.max(0, flat - ROLL * H) / flat : 0;
        vx *= k;
        vz *= k;
      }
      if (wide && z > 0 && x * vx < 0) {
        // 網の横の面（奥ほど低い）
        const gap = Math.abs(x) - wide.width / 2 - BALL_R;
        const ridge = wide.depth * 0.42;
        if (gap < 0 && gap > -0.4 && z < wide.depth && y < (z < ridge ? wide.height : (wide.height * (wide.depth - z)) / (wide.depth - ridge))) {
          x -= gap * Math.sign(x);
          vx *= -0.12;
          vz *= 0.6;
        }
      }
      const wz = z * side + gz;
      if (Math.abs(x) > BOARDS.x && y < BOARDS.y && x * vx > 0) vx *= -0.35;
      if (Math.abs(wz) > BOARDS.z && y < BOARDS.y && wz * vz * side > 0) vz *= -0.35;
    }
  }
  const m = last + 1;
  return {
    start,
    end: until,
    at: at.slice(0, m * 3),
    net: push && hit < Infinity ? { goal: side, hit, deep, at: push.slice(0, m * 6) } : null,
  };

  /** 倒れた体に当たっていれば、体の外へ、ゆっくり押し出す（u = コマの中の割合） */
  function hitBody(u: number): void {
    for (let k = 0; k < lying!.r.length; k++) {
      const o = k * 6;
      const mix = (c: number) => now[o + c] + (next[o + c] - now[o + c]) * u;
      const [ax, ay, az] = [mix(0), mix(1), mix(2)];
      const [dx, dy, dz] = [mix(3) - ax, mix(4) - ay, mix(5) - az];
      const [px, pz] = [x * side - ax, z * side + gz - az];
      const l = dx * dx + dy * dy + dz * dz;
      const w = l > 1e-9 ? Math.min(1, Math.max(0, (px * dx + (y - ay) * dy + pz * dz) / l)) : 0;
      const [ex, ey, ez] = [px - dx * w, y - ay - dy * w, pz - dz * w];
      const need = lying!.r[k] + BALL_R;
      const far = Math.hypot(ex, ey, ez);
      if (far >= need) continue;
      // 上から乗った球のほかは、横へだけ押す
      const flat = Math.hypot(ex, ez) || 1e-6;
      const above = ey > far * BODY.top;
      const [nx, ny, nz] = above ? [ex / far, ey / far, ez / far] : [ex / flat, 0, ez / flat];
      const move = Math.min(above ? need - far : Math.sqrt(need * need - ey * ey) - flat, BODY.push * H);
      x += nx * move * side;
      y += ny * move;
      z += nz * move * side;
      // 体の、その所の速さ
      const [bx, by, bz] = [0, 1, 2].map((c) => (next[o + c] - now[o + c]) * (1 - w) + (next[o + 3 + c] - now[o + 3 + c]) * w);
      const body = (bx * nx + by * ny + bz * nz) * FPS;
      const into = (vx * nx + vz * nz) * side + vy * ny;
      if (into >= body) continue;
      const add = Math.min(BODY.push, body + BODY.back * (body - into)) - into;
      const rub = 1 - BODY.rub;
      vx = vx * rub + nx * add * side;
      vy = vy * rub + ny * add;
      vz = vz * rub + nz * add * side;
    }
  }
}

/** 弾み終わる時刻 */
export function freeLands(b: FreeBall): number {
  let i = b.at.length / 3 - 1;
  while (i > 0 && b.at[i * 3 + 1] < BALL_R + 0.05) i--;
  return b.start + i / FPS;
}

/** 止まるまでに、横へ進む距離（m） */
export function freeReach(b: FreeBall): number {
  const n = b.at.length - 3;
  return Math.hypot(b.at[n] - b.at[0], b.at[n + 2] - b.at[2]);
}

/** 時刻 t の場所（終わったあとは、止まった所） */
export function readFree(b: FreeBall, t: number, out: Vec3): void {
  const n = b.at.length / 3;
  const f = Math.min(n - 1, Math.max(0, (t - b.start) * FPS));
  const i = Math.min(n - 2, Math.floor(f));
  const k = f - i;
  out.x = b.at[i * 3] + (b.at[i * 3 + 3] - b.at[i * 3]) * k;
  out.y = b.at[i * 3 + 1] + (b.at[i * 3 + 4] - b.at[i * 3 + 1]) * k;
  out.z = b.at[i * 3 + 2] + (b.at[i * 3 + 5] - b.at[i * 3 + 2]) * k;
}

const ball: Vec3 = { x: 0, y: 0, z: 0 };
/** 時刻 t の、網の押され方。まだ当たっていない・もう揺れ終わったら false */
export function readNet(b: FreeBall, t: number, out: NetPush): boolean {
  const { net } = b;
  if (!net || t < net.hit - 1 / FPS || t >= b.end) return false;
  const n = net.at.length / 6;
  const f = Math.min(n - 1, Math.max(0, (t - b.start) * FPS));
  const i = Math.min(n - 2, Math.floor(f));
  const k = f - i;
  // 押し終わったあとの所は、押された量だけ 0 へ戻す
  const mix = (c: number) => net.at[i * 6 + c] + (net.at[i * 6 + 6 + c] - net.at[i * 6 + c]) * k;
  const first = net.at[i * 6 + 3] === 0 && net.at[i * 6 + 4] === 0 && net.at[i * 6 + 5] === 0;
  const spot = (c: number) => (first ? net.at[i * 6 + 6 + c] : mix(c));
  out.x = spot(0);
  out.y = spot(1);
  out.z = spot(2);
  out.px = mix(3);
  out.py = mix(4);
  out.pz = mix(5);
  readFree(b, t, ball);
  [out.bx, out.by, out.bz] = [ball.x, ball.y, ball.z];
  out.age = t - net.hit;
  out.deep = net.deep;
  return true;
}
