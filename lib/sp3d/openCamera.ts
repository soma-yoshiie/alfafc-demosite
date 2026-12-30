/**
 * 流れの中のプレー（戦術ボード・練習メニュー）を見る視点（specs/board-drill-3d.md §2-3）。three にも画面にも依存しない。
 * セットプレーの視点（lib/setPiece3d.ts の computeCameraPreset）は、止まっているボールと狙うゴールから決まる。
 * こちらは、置いてある人と線（seen）と、いまのボールの場所から決める。
 */
import { absStart, actorPos, animTotal } from "../animation";
import {
  boardToWorld,
  CAMERA_PRESET_FOV,
  CAMERA_PRESET_ORDER,
  computeCameraPreset,
  findOppKeeper,
  findOwnKeeper,
  STADIUM_VIEW,
  standClearanceY,
  type CameraPose,
  type CameraPresetId,
  type PitchDims,
} from "../setPiece3d";
import type { BoardState, Point } from "../types";
import type { Vec2 } from "./motionPlan";

/** 決まったキッカーがいないので、「キッカー目線」と「GK目線」は無い */
export const OPEN_PLAY_CAMERAS: readonly CameraPresetId[] = CAMERA_PRESET_ORDER.filter((id) => id !== "kicker" && id !== "gk");

export interface OpenPose extends CameraPose {
  /** ボールを追うとき、見ている所を、ボールからこれだけ先に保つ（m） */
  lead?: Vec2;
}

export interface OpenScene {
  dims: PitchDims;
  /** 画面に入れたい所：選手・ボール・線の点（1 つ以上） */
  seen: readonly Vec2[];
  /** ボールの始まりと終わり（ボールが無ければ省く） */
  ball?: { from: Vec2; to: Vec2 };
  /** ゴールの線の真ん中と、網の側への向き */
  goals: readonly { x: number; z: number; yaw: number }[];
  /** 練習メニューの横フル：図の上が +x、右が +z。ほかは、上が +z、右が −x */
  turned?: boolean;
}

/** キーパーが下がって構える所の、ゴールの線からの間（ゴールの幅に対する割合） */
const KEEPER_AT = 0.65;

/** 始めに蹴る人が、助走で入ってくる所の、ボールからの間（m） */
const RUN_IN_M = 3.6;

/** 戦術ボードで、映したい所：いる人とボール、描いてある動きの全部、始めに蹴る人が助走で入ってくる所、キーパーが下がる所 */
export function sceneOfBoard(st: BoardState, dims: PitchDims): OpenScene {
  const at = (p: Point): Vec2 => boardToWorld(p, dims);
  const ball = (t: number) => at(actorPos("ball", t, st.moves, st.slots, st.ball, st.opponents, st.holder));
  const [from, to] = [ball(0), ball(animTotal(st.moves, st.stepCount))];
  const own = st.slots.filter((s) => s.pid != null);
  const others = st.opponents ?? [];
  const home = dims.pitchLengthM / 2 - dims.goalWidthM * KEEPER_AT;
  const kick = st.moves.filter((m) => m.actor === "ball").sort((a, b) => absStart(st.moves, a) - absStart(st.moves, b))[0]?.path.map(at) ?? [];
  const [p, q] = [kick[0], kick[kick.length - 1]];
  const back = p ? RUN_IN_M / (Math.hypot(q.x - p.x, q.z - p.z) || 1) : 0;
  const keepers: Vec2[] = [...(findOwnKeeper(st) < 0 ? [] : [{ x: 0, z: -home }]), ...(findOppKeeper(st) < 0 ? [] : [{ x: 0, z: home }])];
  return {
    dims,
    seen: [...[...own, ...others].map(at), ...keepers, ...st.moves.flatMap((m) => m.path.map(at)), ...(p ? [{ x: p.x - (q.x - p.x) * back, z: p.z - (q.z - p.z) * back }] : []), from, to],
    ball: { from, to },
    goals: [0, 1].map((k) => ({ x: 0, z: (0.5 - k) * dims.pitchLengthM, yaw: k * Math.PI })),
  };
}

/** 窓の形。height は px */
export interface Window3D {
  aspect: number;
  height: number;
}

/** 窓のふちとの間（px）。番号の丸（FarTags）が、端と、右上の画質のボタン（under・underWidth）に隠れないように */
const EDGE_PX = { bottom: 20, side: 20, top: 30, under: 80, underWidth: 202 };
/** これより低い窓では、画質のボタンをたたむ（Viewer3D）。そのときの、ボタンの幅 */
export const LOW_WINDOW_PX = 240;
const FOLDED_WIDTH_PX = 96;
/** 丸の付く高さ（m） */
const HEAD_M = 1.9;
/** 人のいる所が、真ん中からこれより広ければ、近くの視点に全員は入れない（m）。1 人ずつが小さすぎて、動きが見えない */
const WIDE_M = 14;
/** 放送カメラは遠くから見るので、ボールのまわり（BROADCAST.halfWidth）より狭ければ、全員を入れるほうが大きく映る：横（ピッチの長い方）・奥行き（m） */
const WIDE_TV_M = { along: 21, across: 28 };
/** back = ボールを追うときの、水平の離れ（m）。大きい窓では、まわりの人まで入るように下がる */
const REPLAY = { downDeg: 36, turnDeg: 36, back: [15, 21], minM: 14 };
/** near = これより前へは出ない。ahead = ボールを追うとき、ボールのどれだけ先を見るか（m） */
const GROUND = { eye: 1.7, near: 4.5, overBall: 2.4, behindBall: 8, ahead: 10 };
/** ボールを追うときの、映す幅の半分と、その距離（m） */
const BROADCAST = { halfWidth: 24, at: 62, fov: [18, 66] };

const rad = (deg: number): number => (deg * Math.PI) / 180;
/** 図の上の向き */
const upOf = (scene: OpenScene): Vec2 => (scene.turned ? { x: 1, z: 0 } : { x: 0, z: 1 });
/** h を向いて立つ人の、右 */
const rightOf = (h: Vec2): Vec2 => ({ x: -h.z, z: h.x });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.z * b.z;

const clamp = (v: number, [lo, hi]: readonly number[]): number => Math.min(hi, Math.max(lo, v));

/** 広すぎて、全員を大きくは映せないか。そのときの放送・地上・リプレイは、ボールのまわりを映して、ボールを追う */
export function chasesBall({ seen, ball }: OpenScene, id: CameraPresetId): boolean {
  if (!ball || id === "overhead" || id === "exterior") return false;
  const half = (v: number[]) => (Math.max(...v) - Math.min(...v)) / 2;
  const [x, z] = [half(seen.map((p) => p.x)), half(seen.map((p) => p.z))];
  return id === "broadcast" ? z > WIDE_TV_M.along || x > WIDE_TV_M.across : Math.hypot(x, z) > WIDE_M;
}

/**
 * 向き（heading）と見下ろす角度（down）を決めて、points がぜんぶ、番号の丸まで窓に入る所まで下がる。
 * 窓のふちまでの条件は、カメラの右・上・前で測れば、どれも下がる距離の一次式になるので、じかに解ける。
 * wall = 手前の客席までの間（m）。窓の縦が余るときは、手前の客席の屋根ではなく、奥の客席が映るように上げる
 */
function fit(points: readonly Vec2[], heading: Vec2, down: number, fov: number, { aspect, height }: Window3D, minM: number, wall = Infinity): CameraPose {
  const [sin, cos] = [Math.sin(down), Math.cos(down)];
  const width = height * aspect;
  const tan = Math.tan(rad(fov) / 2);
  const inside = (px: number, whole: number) => (1 - (2 * px) / whole) * tan;
  const side = inside(EDGE_PX.side, width) * aspect;
  const low = inside(EDGE_PX.bottom, height);
  const right = rightOf(heading);
  const underWidth = height < LOW_WINDOW_PX ? FOLDED_WIDTH_PX : EDGE_PX.underWidth;
  /** 地面の点の、高さ y の所を、カメラの右・上・前で測る */
  const seen = (p: Vec2, y: number) => ({ r: dot(p, right), u: dot(p, heading) * sin + y * cos, f: dot(p, heading) * cos - y * sin });
  const feet = points.map((p) => seen(p, 0));
  const heads = points.map((p) => ({ ...seen(p, HEAD_M), top: inside(EDGE_PX.top, height) }));
  const all = [...feet, ...heads];
  const leftEnd = Math.max(...all.map((p) => p.r - side * p.f));
  const rightEnd = Math.min(...all.map((p) => p.r + side * p.f));
  const lowEnd = Math.min(...feet.map((p) => p.u + low * p.f));
  const across = (leftEnd + rightEnd) / 2;
  let back = 0;
  let above = 0;
  for (;;) {
    back = Math.max(1 - Math.min(...heads.map((p) => p.f)), (leftEnd - rightEnd) / (2 * side), ...heads.map((p) => (p.u - p.top * p.f - lowEnd) / (p.top + low)));
    above = (Math.max(...heads.map((p) => p.u - p.top * (p.f + back))) + lowEnd + low * back) / 2;
    // 画質のボタンに隠れる頭は、ボタンの下に出るように決め直す
    const under = inside(EDGE_PX.under, height);
    const hidden = heads.filter((p) => p.top > under && p.u - above > under * (p.f + back) && (p.r - across) / ((p.f + back) * tan * aspect) > 1 - (2 * underWidth) / width);
    if (!hidden.length) break;
    for (const p of hidden) p.top = under;
  }
  if (wall < Infinity) {
    const near = { u: -wall * sin, f: -wall * cos };
    above = Math.max(above, Math.min(near.u + tan * (near.f + back), lowEnd + low * back));
  }
  const y = above * cos + back * sin;
  const reach = y / sin;
  const along = above * sin - back * cos + reach * cos;
  const target: Vec2 = { x: right.x * across + heading.x * along, z: right.z * across + heading.z * along };
  const far = Math.max(minM, reach);
  return { position: [target.x - heading.x * cos * far, sin * far, target.z - heading.z * cos * far], target: [target.x, 0, target.z], fov };
}

/** 俯瞰：2D と同じ向き。45° で見下ろし、手前のスタンドの中に入ってしまうときだけ、もっと上から見る */
function overhead(scene: OpenScene, win: Window3D): CameraPose {
  let pose: CameraPose | null = null;
  const wall = scene.turned ? STADIUM_VIEW.innerHalfX : STADIUM_VIEW.innerHalfZ;
  for (let deg = 45; deg <= 70; deg += 2.5) {
    pose = fit(scene.seen, upOf(scene), rad(deg), CAMERA_PRESET_FOV.overhead, win, 22, wall);
    const [x, y, z] = pose.position;
    if (y >= standClearanceY(x, z)) break;
  }
  return pose!;
}

/**
 * 放送カメラ：メインスタンドの台から。いつも同じ側（攻める向きが画面の右。横フルの図とも同じ向き）に置く。
 * ボールを追うときは、そのまわりだけ
 */
function broadcast(scene: OpenScene, { aspect }: Window3D, chase?: Vec2): CameraPose {
  const { x, y, z } = STADIUM_VIEW.broadcast;
  const fovOf = (tan: number) => clamp((Math.atan(tan) * 360) / Math.PI, BROADCAST.fov);
  if (chase) return { position: [x, y, z], target: [chase.x, 0.6, chase.z], fov: fovOf(BROADCAST.halfWidth / BROADCAST.at / aspect) };
  // 台からの向きと、いるだけの広がり
  const seen = scene.seen.map((p) => ({ x: p.x - x, z: p.z - z }));
  let aim: Vec2 = { x: 0, z: 0 };
  for (const p of seen) aim = { x: aim.x + p.x / seen.length, z: aim.z + p.z / seen.length };
  let half = { r: 0, u: 0 };
  for (let k = 0; k < 6; k++) {
    // 向きを直しながら、左右・上下の広がりの真ん中へ寄せる
    const flat = Math.hypot(aim.x, aim.z);
    const long = Math.hypot(flat, y);
    const h = { x: aim.x / flat, z: aim.z / flat };
    const [cos, sin] = [flat / long, y / long];
    const spots = seen.flatMap((p) => [0, HEAD_M].map((up) => {
      const [on, r, over] = [dot(p, h), dot(p, rightOf(h)), up - y];
      const f = on * cos - over * sin;
      return { r: r / f, u: (on * sin + over * cos) / f };
    }));
    const [rs, us] = [spots.map((p) => p.r), spots.map((p) => p.u)];
    const mid = { r: (Math.min(...rs) + Math.max(...rs)) / 2, u: (Math.min(...us) + Math.max(...us)) / 2 };
    half = { r: Math.max(...rs) - mid.r, u: Math.max(...us) - mid.u };
    const down = Math.max(0.02, Math.atan2(sin, cos) - Math.atan(mid.u));
    const right = rightOf(h);
    const far = y / Math.tan(down);
    aim = { x: (h.x + (right.x * mid.r) / cos) * far, z: (h.z + (right.z * mid.r) / cos) * far };
    const fit = far / Math.hypot(aim.x, aim.z);
    aim = { x: aim.x * fit, z: aim.z * fit };
  }
  return { position: [x, y, z], target: [x + aim.x, 0, z + aim.z], fov: fovOf(Math.max(half.u / 0.84, half.r / 0.88 / aspect)) };
}

/** リプレイ：図の左下のななめ上から。ボールを追うときは、そのまわりだけ */
function replay(scene: OpenScene, win: Window3D, chase?: Vec2): CameraPose {
  const up = upOf(scene);
  const right = rightOf(up);
  // ボールを追うときは、ピッチの内側から外を向く（手前に客席が入らないように）
  const across = Math.cos(rad(REPLAY.turnDeg)) * (chase && dot(chase, right) < 0 ? -1 : 1);
  const on = Math.sin(rad(REPLAY.turnDeg));
  const heading = { x: right.x * across + up.x * on, z: right.z * across + up.z * on };
  const fov = CAMERA_PRESET_FOV.replay;
  const down = rad(REPLAY.downDeg);
  if (!chase) return fit(scene.seen, heading, down, fov, win, REPLAY.minM);
  const back = clamp(11 + win.height / 75, REPLAY.back);
  return { position: [chase.x - heading.x * back, 1 + back * Math.tan(down), chase.z - heading.z * back], target: [chase.x, 1, chase.z], fov };
}

/** 地上：並びの長い方の端から、全員を見通す。ボールを追うときは、その後ろに立って、ボールの行く先を見る */
function ground(scene: OpenScene, { aspect }: Window3D, chase?: Vec2): OpenPose {
  const { seen, dims, goals } = scene;
  const up = upOf(scene);
  const fov = aspect < 0.9 ? 58 : 46;
  /** ゴールの中か、網のすぐ後ろ */
  const netted = (p: Vec2) =>
    goals.some((g) => {
      const net = { x: Math.sin(g.yaw), z: Math.cos(g.yaw) };
      const off = { x: p.x - g.x, z: p.z - g.z };
      const deep = dot(off, net);
      return deep > -0.4 && deep < dims.goalNetDepthM + 1.5 && Math.abs(dot(off, rightOf(net))) < dims.goalWidthM / 2 + 1;
    });
  const spot = (h: Vec2, from: Vec2, back: number, y: number, on: number): CameraPose => {
    const behind = (m: number): Vec2 => ({ x: from.x - h.x * m, z: from.z - h.z * m });
    const inNet = (m: number) => netted(behind(m));
    /** 客席の前の壁の、1m 手前より後ろか */
    const walled = (m: number) => {
      const p = behind(m + 1);
      return standClearanceY(p.x, p.z) > 0;
    };
    let m = GROUND.near;
    while (m < back && !walled(m + 0.25)) m += 0.25;
    // ゴールの前では、網の後ろまで下がる（網は透けて見える）。そこが壁なら、前へ出る
    let past = m;
    while (inNet(past)) past += 0.25;
    if (!walled(past)) m = past;
    while (m > GROUND.near && inNet(m)) m -= 0.25;
    const at = behind(m);
    return { position: [at.x, y, at.z], target: [from.x + h.x * on, 0.7, from.z + h.z * on], fov };
  };
  if (chase && scene.ball) {
    const { from, to } = scene.ball;
    const gone = { x: to.x - from.x, z: to.z - from.z };
    const far = Math.hypot(gone.x, gone.z);
    const h = far > 10 ? { x: gone.x / far, z: gone.z / far } : { x: 0, z: 1 };
    return { ...spot(h, chase, GROUND.behindBall, GROUND.overBall, GROUND.ahead), lead: { x: h.x * GROUND.ahead, z: h.z * GROUND.ahead } };
  }
  const span = (h: Vec2) => {
    const v = seen.map((p) => dot(p, h));
    return { first: Math.min(...v), last: Math.max(...v) };
  };
  const [tall, wide] = [span(up), span(rightOf(up))];
  const h = tall.last - tall.first >= wide.last - wide.first ? up : rightOf(up);
  const { first, last } = span(h);
  const right = rightOf(h);
  const side = Math.tan(rad(fov) / 2) * aspect * 0.86;
  const leftEnd = Math.max(...seen.map((p) => dot(p, right) - side * dot(p, h)));
  const rightEnd = Math.min(...seen.map((p) => dot(p, right) + side * dot(p, h)));
  const across = (leftEnd + rightEnd) / 2;
  const front = { x: h.x * first + right.x * across, z: h.z * first + right.z * across };
  return spot(h, front, Math.max(GROUND.near, first + (leftEnd - rightEnd) / (2 * side)), GROUND.eye, Math.max(4, (last - first) / 2));
}

/** 視点の位置と向き。chase = ボールを追う視点（chasesBall）なら、いま描いているボールの所 */
export function openPose(id: CameraPresetId, scene: OpenScene, win: Window3D, chase?: Vec2): OpenPose {
  if (id === "overhead") return overhead(scene, win);
  if (id === "replay") return replay(scene, win, chase);
  if (id === "ground") return ground(scene, win, chase);
  if (id === "broadcast") return broadcast(scene, win, chase);
  // 全景は、盤面によらない
  return computeCameraPreset(id, { teamName: null, formation: "", players: [], captain: null, slots: [], ball: { x: 50, y: 50 }, moves: [] }, scene.dims);
}
