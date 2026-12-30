/**
 * 動きの割り当て（正本は specs/sp3d-models.md §10）。three.js・React・盤面の形に依存しない。
 *
 * 入力（動く人の点の列・ボールの動き・状況）から、全員の位置・向き・動きの重ね方を
 * 1/60 秒の格子で前もって全部計算する。sample() は補間と足し合わせだけなので、
 * 再生バーでどこへ飛んでも、同じ時刻なら必ず同じ結果になる。
 *
 * 座標は rig.ts と同じ（+Y 上。向き yaw は atan2(dx, dz)、yaw = 0 で +Z を向く）。
 * 動きの中の点 (x, z) は、世界では (cos·x + sin·z, -sin·x + cos·z) になる（x+ = 選手の左）。
 */
import { freeBall, freeLands, freeReach, readFree, readNet, type FreeBall, type Lying, type NetPush } from "./ballFree";
import { STUD_M } from "./body";
import { backOff, closeIn, closeOut, haul, jab, press, runBack, runPast, track, type AirBall, type Dash, type Feed, type Nearby, type Spare } from "./closeIn";
import { alertOf, calmsOf, dipOf, followOf, glancesOf, guardOf, type BystanderInput, type Feint, type Follow, type Kick } from "./bystander";
import { clipInfo, footAt, footGap, headAt } from "./clipInfo";
import { beaten, cover, type Act, type Duelist } from "./duel";
import { planDribble, type Touch } from "./dribble";
import { GAITS, MOVE, NG, blur, planFootwork, type FootAction, type Footwork } from "./footwork";
import { celebrate, type Joy, type Runner } from "./joy";
import { beatOf, chooseSave, ENDS, guardLine, IN_M, offSprawl, PART_R, partsAt, setTime, sprawlOf, STEP_M, STEP_S, stretch, type SaveAim, type ShotSeen, type Sprawl } from "./keeper";
import { curve, type ClipMeta } from "./pose";
import { FLICK, HEAD_NECK, HEAD_OPEN, headsOnRun } from "./runs";
import { ONE_TOUCH_S, OPENER_S, SEEN_S, TAKE_KICK_S } from "./timeline";

export interface Vec2 {
  x: number;
  z: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 動きの、割り当てに要る所だけ（lib/sp3d/pose.ts の ClipData はそのまま渡せる） */
export interface PlanClip {
  dur: number;
  meta: ClipMeta;
  frames?: number;
  /** frames × 3（x, z, 向き）。基準点の動き */
  root?: Float32Array | null;
  /** frames × 3。腰の位置（足元の影の大きさに使う） */
  pel?: Float32Array;
  /** frames × 骨 × 4。どの足がいつ着いているかを読み取るのに使う */
  rot?: Float32Array;
}

export interface PlanActor {
  id: string;
  side: "own" | "opp";
  keeper: boolean;
  number?: number;
  /** 時刻 → 位置の関数か、時刻つきの点の列（間は直線） */
  pos: ((t: number, out: Vec2) => void) | readonly { t: number; x: number; z: number }[];
  /** 初めの向き（ボールが真下にあって向きが決められないときに使う） */
  yaw: number;
  /**
   * 場所が、人の決めた物。セットプレーを蹴る人になっても、ボールの後ろへ寄せずにそこで待たせ、そこから助走させる
   * （既定の配置の蹴る人は、ボールの 3m ほど後ろに描いてあるので、寄せる。前からある文書では、もっと遠い）
   */
  placed?: boolean;
  /** 味方が運んでいる間も、付いて走らない（練習メニュー。走る人には、線が引いてある） */
  stays?: boolean;
}

export interface PlanBall {
  from: Vec2;
  to: Vec2;
  start: number;
  dur: number;
  kind: "pass" | "shot" | "throw" | "dribble";
  trajectory: "ground" | "driven" | "lofted";
  /** 道のりの割合 p（0〜1）→ 位置。無ければ from → to の直線 */
  at?: (p: number, out: Vec3) => void;
  /** 道のりの割合 p → 高さ（ボールの中心）。at が無いときに使う */
  height?: (p: number) => number;
  /** 時間の割合 → 道のりの割合。無ければ、蹴った直後がいちばん速く、だんだん遅くなる */
  pace?: (u: number) => number;
  /** 飛ぶのに要る時間。dur がこれより長ければ、そのぶん蹴るのを待つ（着く時刻は変えない） */
  flight?: number;
  /** 盤面が「この人へ」「ゴールへ」と指定しているとき */
  toId?: string;
  toGoal?: boolean;
  /** 走ってきた人が、着いてから回り込んで蹴る（true）か、走る勢いのまま蹴る（false）か。無ければ、向きから決める */
  back?: boolean;
  /** 受けた人が、止めて、間を取ってから蹴る（着いた瞬間には出さない） */
  set?: boolean;
}

export interface PlanSituation {
  /** ck / fk / throwin / open など */
  kind: string;
  /** 盤面 1% が何 m か（蹴る人・受ける人を「盤面の 8% 以内」で探すため） */
  pct: Vec2;
  halfW: number;
  halfL: number;
  goalW: number;
  /** ペナルティエリアの、横の半分と、ゴールの線からの深さ（m） */
  boxW: number;
  boxD: number;
  /** ゴールの高さと、奥行き（m） */
  goalH?: number;
  netDepth?: number;
  /** 壁とみなす隣どうしの間隔（m）。仕様は 1.3。盤面の見やすさのために離して置く配置には大きめを渡す */
  wallGap?: number;
  /** だれも持っていないボールを、始めに蹴る側。分かれば、この側のいちばん近い人が、走ってきて蹴る */
  takerSide?: "own" | "opp";
}

export interface PlanInput {
  actors: PlanActor[];
  balls: PlanBall[];
  total: number;
  still: number;
  clips: ReadonlyMap<string, PlanClip>;
  situation: PlanSituation;
  /** 1 本目が動き出すまで、ボールが置いてある所（無ければ 1 本目の始まり） */
  ballRest?: Vec2;
  /** 再生の前からボールを持っている人 */
  holder?: string | null;
  /** 点が入ったあとに、喜ぶ・悔しがる動きを付けるか（無ければ付ける） */
  celebration?: boolean;
  /**
   * 途中から、置いてある別のボールに替わる所（練習メニュー）。at の順に並べる。x・z = 替わったあとの球の所、
   * holder = それを持っている人（いなければ、だれかが蹴るまで置いてある）。それまでの球は、もう動かさない（残して描くのは呼ぶ側）
   */
  swaps?: BallSwap[];
  /**
   * だれも持っていないボールを、始めに蹴る人（戦術ボード）。無ければ、situation.takerSide の側の、いちばん近い人が蹴る。
   * pos = 離れた所から来て蹴る人の、蹴るまでにいる所（そのときの actors の pos は、蹴る所から続く）
   */
  opener?: { id: string; pos?: (t: number, out: Vec2) => void };
  /** 時刻 0 より前に、動き始める秒。無ければ MAX_LEAD_IN_S まで */
  lead?: number;
}

export interface BallSwap {
  at: number;
  holder: string | null;
  x: number;
  z: number;
}

export interface SampleLayer {
  clip: string;
  time: number;
  weight: number;
  upper: boolean;
  /** 立っている動き（息づかいを足してよい） */
  idle: boolean;
}

export interface PlanSample {
  x: number;
  z: number;
  yaw: number;
  layers: SampleLayer[];
  /** layers のうち使う数 */
  count: number;
  /**
   * 顔の向き（体の向きからの差）。weight = 動きの顔に足す強さ、fix = 動作の間に、動きの顔からここへ向け直す強さ。
   * turn・tip = 頭で合わせる瞬間に、動きの形へ足す左右・上下（上 +）の振り
   */
  look: { yaw: number; pitch: number; weight: number; fix: number; turn: number; tip: number };
  /** 立っている人の、体の小さなくせ（ラジアン）。同じ姿勢が並ばないようにする */
  sway: { twist: number; lean: number; head: number; roll: number };
  /** 走る人の、体のくせ（ラジアン）。胸の前への傾き・腕の開き・肘の曲げ */
  habit: { lean: number; wide: number; bend: number };
  /** 腕を開いて釣り合いを取る割合。左へ回るとき +、右へ回るとき −（−1〜1） */
  flare: number;
  /** 前へ上げた腕を、下げる角度（ラジアン） */
  low: number;
  /** 地面から浮いている高さ（m）。足元の丸い影の大きさに使う */
  lift: number;
  /** 1 回の動作が占める割合（0〜1） */
  action: number;
  /** 立っている割合（0〜1） */
  still: number;
}

export function createSample(): PlanSample {
  return {
    x: 0,
    z: 0,
    yaw: 0,
    layers: Array.from({ length: 18 }, () => ({ clip: "", time: 0, weight: 0, upper: false, idle: false })),
    count: 0,
    look: { yaw: 0, pitch: 0, weight: 0, fix: 0, turn: 0, tip: 0 },
    sway: { twist: 0, lean: 0, head: 0, roll: 0 },
    habit: { lean: 0, wide: 0, bend: 0 },
    flare: 0,
    low: 0,
    lift: 0,
    action: 0,
    still: 0,
  };
}

export interface PlanAction {
  actorId: string;
  clip: string;
  /** 触れる瞬間（跳ぶだけの動きは頂点） */
  contact: number;
  /** 動きの中の時刻 0 にあたる時刻（contact - clip の contact） */
  zero: number;
  end: number;
  /** 触れる瞬間のボールの位置 */
  ball: Vec3 | null;
  /** 触れる瞬間の基準点の位置と向き */
  ax: number;
  az: number;
  yaw: number;
  /** 終わりの姿勢で止まる */
  hold: boolean;
  /** 上半身だけ（位置は変えない） */
  upper: boolean;
  /** 1 = 呼ぶ, 2 = 跳ぶ, 3 = 受ける, 4 = 蹴る, 5 = キーパーが止める（重なったら大きい方を残す） */
  priority: number;
  /** 始まりと終わりの混ぜ */
  inStart: number;
  /** 脚と腰が動きに乗る時刻。inStart より後なら、それまでは上半身だけを乗せて、足は踏んで寄る */
  legs: number;
  outStart: number;
  outEnd: number;
  /** 上半身だけの動きから抜ける時間（秒）。無ければ BLEND_OUT_S */
  fade?: number;
  /** 上半身だけの動きの速さ（走る足に腕を合わせる。無ければ 1） */
  rate?: number;
  /** 位置を動きに合わせ始める時刻（-Infinity = 最初から） */
  approach: number;
  /** セットプレーで最初に蹴る人（盤面では助走の分だけ離れて立っている） */
  taker: boolean;
  /** ボールの行き先が分かる時刻（蹴られる少し前）。受ける人・競る人は、これより前から寄り始めない */
  seen: number;
  /** 盤面が「この人へ」と決めた受け手（遠くても、ボールの所まで行く） */
  sure: boolean;
  /** 走ってきて、そのまま前か横へ蹴る（ボールは止めずに、少し前へ転がして追いつく）。走ってきて跳ぶときも */
  onRun: boolean;
  /** 走ってきた向きと逆へ蹴る（折り返す）人が、体を回す時刻と、回る向き（左 = 1、右 = -1） */
  hook: { at: number; side: number } | null;
  /** 基準点が横へ動く量に掛ける数（横っ跳びの遠さ） */
  reach: number;
  /** 横っ跳びの指先と、ボールの通る所との間（m）。横っ跳びでなければ 0 */
  miss: number;
  /** 入るシュートに、伸ばした手を向ける所（keeper.ts） */
  aim?: SaveAim;
  /** 前の動作から、間をあけずに続く（重なる間に、立つ形・走る形を混ぜない。混ぜると、沈んだ体がいちど浮く） */
  flows?: boolean;
  /** 頭で合わせる瞬間の、顔の振り（左右・上）。動きの形に足す。sweep = 味方へ送る人の胸が、当たる前後で、球の行き先へ回る量（ゴールへ打つ人は null） */
  turned: { yaw: number; tip: number; sweep: number | null } | null;
  /** 競って跳ぶ人の、腕の張り方（−1〜1。負は左、正は右の腕を高く） */
  arms?: number;
  /** 動作の間に進む向き。走ってきて跳ぶ人は、この向きへ跳んで、宙で yaw へ体を開く。ふつうは yaw と同じ */
  way: number;
  /** 頭で合わせた球の、出ていく向き。合わせた人も、競った人も、着いたあと、こちらへ歩き出す */
  goes?: number;
  /** キーパーに捕られて、着いたらすぐ、自分の陣の方へ戻る人か */
  leaves?: boolean;
}

const FPS = 60;
const DT = 1 / FPS;
const MAX_LEAD_IN_S = 2.1;
/** 蹴る人は、助走に入る前に、これだけの間、狙う所を見てからボールへ目を落とす（秒） */
const AIM_S = 0.45;
/** 置き直したキッカーが、遠くから走ってくるときの上限 */
const MAX_RUN_UP_S = 3.2;
/** 遠くから、置いてあるボールの所へ来る人の、始めから終わりまでの平均の速さの限り（m/s） */
const COME_MPS = 5.2;
const MAX_OFFSET_M = 3.5;
/** セットプレーのキッカーは、盤面ではボールの後ろに置かれる（setPieceLayouts.ts では 3m ほど。前からある文書では 6〜11m） */
const MAX_TAKER_OFFSET_M = 18;
/** 1 本目を蹴る（投げる）人を探す範囲（m） */
const TAKER_RANGE_M = 16;
const RETURN_S = 0.8;
/** 受け手がボールへ走る速さ（平均。m/s）と、もう走っている人が、描いた線より速く走れる限り（m/s） */
const RUN_MPS = 3.6;
const RUN_TOP_MPS = 7;
/** 頭で合わせに行くのは、ゴールからこの距離まで（m）。それより遠い浮き球は、落ちてきた所を足で止める */
const HEAD_RANGE_M = 20;
/**
 * 助走の伸び縮み。ゆっくり来た人・回り込んだ人は、動きの助走をこの割合まで縮めて入る（歩幅が小さくなる）。
 * 縮めるのは、踏み込みの足が着く前まで（触れる STRETCH_S[0] 秒前から [1] 秒前へかけて、動きのとおりへ戻す）
 */
const STRETCH = [1, 0.8, 0.62, 0.45, 1.15];
/**
 * 止めて、これより早く（秒）自分で蹴る人は、助走を取りに横へ飛び出さず、立っている所から 1 歩で蹴る。
 * そのときの助走の縮め方と、動作に入ってよい、いちばん遅い時刻（触れる何秒前か）
 */
const SNAP_S = 0.9;
const SNAP_STRETCH = [1, 0.8, 0.62, 0.45, 0.3, 0.15];
const SNAP_JOIN_S = 0.2;
/** 寄り方を比べるときの、加速を測る幅（コマ） */
const JOLT = 4;
/** 足で止めてから、これより短い間（秒）で蹴ると、体が間に合わない（止める足から、蹴る助走へ移れない） */
const HURRY_S = 0.8;
/**
 * 助走へ入るのに要る加速がこれより強ければ（m/s²。[ふつう, シュート]）、反対の足か、立ったまま 1 歩で蹴る形に替える。
 * 替えるのは、これだけ楽になるときだけ
 */
const HASTE: [number, number] = [12, 18];
const HASTE_LESS = 3;
/** 足の内側の小さな振り（pass）に替えるとき、これより速い球（m/s）は、出にくいものとして数える（1m/s あたり） */
const WEAK_MPS = 22;
const WEAK_LESS = 1.2;
const STRETCH_S = [0.46, 0.18];
/** 蹴る前にボールの横を通り過ぎる人は、ボールからこれだけ離れて通る（m） */
const PASS_BY_M = 0.46;
/** そのときに、横へ動く加速の限り（m/s²） */
const PASS_BY_ACC = 9;
/** 動作のあと、盤面の位置へ戻る速さ（平均。m/s）と、戻り始めの加速の限り（m/s²）。盤面の動きに足されるので、ゆっくり */
const BACK_MPS = 1.4;
/** 次のボールがある練習で、止めた・跳んだキーパーが、起き始める・立って、始めの所へ戻り始めるまで（触れてからの秒） */
const NEXT_SAVE_S = { up: 1.1, go: 1.5 };
const BACK_ACC = 4.5;
/** 盤面の走りが、動作の終わる所で折り返しているとき、折り返しと見る加速（m/s²）と、折り返し終わるまで（コマ） */
const BACK_TURN_ACC = 9;
const BACK_TURN = 9;
/** 蹴った足が振り終わるまでは、次の動作へ寄り始めない（触れてからの秒数。間が無ければ、早めてよい） */
const FOLLOW_S = 0.24;
/** これより近ければ、初めから動作の始まる所で待つ（m）。触れるのがこれより後なら、待っている間に立つ所を直す（秒） */
const NEAR_M = 0.8;
const WAIT_S = 2.2;
/** 止めたボールをそのまま運び出すとき、最初の一歩が届く所まで、転がり方を縮める量の限り（m） */
const LIE_M = 0.4;
/** 次に蹴るまでに、これより動かない人（m）は、球を運ばず、足元に置いておく */
const CARRY_M = 0.3;
/** 足の内側で止めたボール：引いた足と一緒に下がり（m・秒）、続けて体の前へ転がる（m・秒。どちらも動き trap のとおり） */
const TRAP = { back: 0.04, backS: 0.06, roll: 0.6, rollS: 0.72 };
/** 走ってきて間に合わせるとき、遅くとも触れる何秒前に動作へ入るか */
const JOIN_S: Record<string, number> = { header: 0.42, header_soft: 0.42, jump: 0.42, jump_late: 0.36, jump_late_b: 0.36, header_run: 0.5, header_run_m: 0.5 };
const JOIN_DEFAULT_S = 0.3;
/** 動作の始まる所へ寄るのにかける時間の候補（秒）。全力で走っている人は、長くかけて少しずつ寄る */
const COME_S = [0.5, 0.8, 1.2, 1.7, 2.4, 3, 4, 5.4];
/** 動作の始まる所へ寄る間に、描いた線から離れてよい量（m）と、それを超えた 1m ごとに引く点。描いたドリブルの角を飛ばさない・外へふくらまない */
const STRAY_M = 0.3;
const STRAY_COST = 14;
/** 動作の始まる所そのものが線から離れている分は、これを掛けて数える（助走は、線の終わりの向きどおりには取れない） */
const STRAY_OWN = 0.5;
/**
 * 足で止めて、その場で味方を待ってから蹴る人は、蹴るこれだけ前（秒）まで、球のそばを離れない。
 * 早くから助走の所へ下がると、相手の前に球を置いたまま離れ、戻ってきて蹴る（止まった球の蹴り直しに見える）
 */
const STAY_BY_S = 1.25;
/** 触れる前の、これだけの間（秒）に描いてある走りを、寄るときの速さの目安にする */
const RUN_BACK_S = 3;
/** これより速く走っていれば、もう走り出している（m/s） */
const RUNNING_MPS = 1.8;
/** 走り終わってから、これだけ（0.2 秒きざみの数）のうちなら、まだ走り終わるところ */
const ENDING_N = 5;
/** 蹴る動きは、最後の 1 歩（踏み込み）の前から見せたい。間に合わないときだけ、これより遅く入る */
const JOIN_KICK_S = 0.5;
/** 置き場から助走する人が、途中で遅くなる分（m/s）に付ける重さ。だんだん速くなる寄り方を選ぶ */
const RUN_UP_SAG = 2;
/**
 * 蹴る足が、触れる前の最後に地面へ着く時刻（触れる何秒前か）。走ってきた足の運びを、この 1 歩に合わせる
 * （移動の動きは、どれも 0 秒 = 左足が着く瞬間、半周 = 右足が着く瞬間）
 */
const LAST_STEP_S: Record<string, number> = { shot: 0.46, kick: 0.46, cross: 0.46, chip: 0.48, pass: 0.56 };
/** 走る向きとボールの出る向きが、これだけ離れていたら、走りながらのクロスの蹴り方にする */
const CROSS_MAX = 132;
/** 走りながら蹴るとき、蹴る所へ着くボールの速さ（m/s）。斜めから入る蹴り方は、軸足の置き場をボールが横切らないように遅くする */
const ARRIVE_MPS: Record<string, number> = { cross: 0.7, kick: 0.9, chip: 1, shot: 2, pass: 2.5 };
/** 足で強く蹴る動き。蹴る人は、当たって EYES_S[0] 秒後まで、球のあった所を見ていて、[1] 秒かけて、飛ぶ球へ顔を上げる */
const STRIKE = /^(kick|shot|cross|chip)_/;
const EYES_S = [0.12, 0.3];
/** 蹴ったあと、振り抜く足とボールの間を確かめるコマ */
const POP_FRAMES = 9;
/** 蹴る動きの、走ってくる向きとボールの出る向きの差（度） */
const KICK_TURN: Record<string, number> = { shot: 32, kick: 47, chip: 20, pass: 16, cross: 73 };
/** 浮き球のうち、これより近い（m）か、平均がこれより遅い（m/s）球は、足先ですくう小さな振り（chip）で蹴る */
const CHIP = { m: 16, mps: 12 };
/** 足の内側の小さな振り（pass）で蹴るのは、これより遅く（平均。m/s）、近い球（m）。転がす球は、もう少し遠くまで */
const PUSH = { mps: 16, m: 18, ground: 22 };
/** 体の向きは、ボールの出る向きから、これだけずれてよい（度） */
const KICK_SLACK = 22;
/**
 * コーナーの旗（components/sp3d/goal.ts）：布は、竿から +X へ CLOTH_M なびいている。体の真ん中が、竿から POLE_M[0]・
 * 布から POLE_M[1] より近いと、体や腕が当たる（m）
 */
const CLOTH_M = 0.42;
const POLE_M = [0.5, 0.4];
/** 旗のそばの球（角からの遠さ。m）と、助走の道を見る長さ（球から。m） */
const POLE_NEAR_M = 2.5;
const POLE_RUN_M = 1.7;
/**
 * 折り返して蹴る：走り終わる所から、蹴る方へボールを戻しておいて、2 歩で追いついて蹴る。蹴るこれだけ前から動きに入り（秒）、
 * そのとき走り終わった所に居られるように、ボールをここまで（m）離す。体を回すのは、蹴るこれだけ前（秒）
 */
const HOOK_IN_S = 0.5;
const HOOK_M = 1.25;
const HOOK_TURN_S = 0.76;
const HOOK_LEAN = 16;
/** 壁を越すボールの、壁の上での高さ（跳んだ頭の上。m） */
const OVER_WALL_M = 2.6;
/** 越えさせるのは、着く所がその人からこれより遠いとき（m） */
const OVER_FAR_M = 1.6;
/** 持ち上げても、これより低い所を通られる人は、跳ばずによける（ボールのすぐ前に 1 人だけ立っている人など） */
const OVER_HEAD_M = 2.3;
/** 盤面の上でこれだけ動いたら、その人は次の動きに入ったとみなす（m） */
const LEAVE_M = 0.3;
/** 受ける人が着くより、これより早く球が着くなら（秒）、蹴ったあとの走りを遅らせてでも、蹴るのを待つ。その人は、次に受ける球より、これだけ早く着いている（秒） */
const PUT_OFF_S = 0.3;
/** そのために、描いた動きの終わりより、これだけ後まで走ってよい（秒） */
const PUT_OFF_OVER_S = 2.5;
const READY_S = 0.35;
/** 受ける人を早めたとき、着いたあとの続きの走りは、もとの速さのこの割合までしか遅くしない */
const BRING_SLOW = 0.6;
/** ボールが着くときにこの速さで動いている受け手は、走りながら受ける（m/s） */
const TAKE_MPS = 0.8;
/** 運び始める時刻と、その球が着いた時刻の差の限り（秒）。[先に着く, あとから触る] */
const FED_S = [0.9, 0.35];
/** 先に着いた球を止めてから蹴るのに、少なくとも要る時間（秒） */
const STRAIGHT_S = 0.95;
/** 走ってきて頭で合わせる：この速さより速ければ、走る向きのまま、片足で踏み切る（m/s）。触れてから、走りへ抜ける時刻 */
const HEAD_RUN_MPS = 1.9;
const HEAD_OUT_S = 0.42;
/** 立って跳んで合わせる動き。着いたら、この時刻（触れてから）に、歩きへ抜ける */
const STAND_HEAD = /^header(_soft)?$/;
const HEAD_LAND_S = 0.5;
/** 頭で合わせた人が、着いたあと、球の出た方へ進む向きを変えてよい限り（度） */
const HEAD_VEER = 55;
/** 投げた球が、手の位置から離れ切るまで（秒）。長いと、振り下ろす手に引かれて、離れたあとで急に速くなる */
const THROW_LEAVE_S = 0.04;
/** スローイン：両足とも、線の上か外に着けて投げる。離すときの両足のつま先（動き throw_in の、体から見た [左, 前]）と、いちばん中のつま先を置く、線の中心からの近さ（m） */
const THROW_TOES = [[0.15, 0.36], [0.1, 0.29], [-0.19, -0.14], [-0.21, -0.23]];
const THROW_LINE_M = 0.03;
/** 離したあと、線をまたいで中へ歩き出す所（離してから。秒） */
const THROW_OUT_S = 0.62;
/** 走ってきて合わせる動きの、出だしのこの秒数は使わない（動きの中の走り出しは急すぎる。盤面の走りのまま、ここから入る） */
const HEAD_SKIP_S = 0.3;
/** 頭のてっぺんですらすとき（runs.ts の FLICK）の、当たる面の上向き（度） */
const FLICK_UP = 64;
/** 頭で味方へ出すボールが、これより遅い（m/s）か、浮かせて送るときは、首を振らずに、勢いを殺して合わせる */
const SOFT_HEAD_MPS = 13;
/** 頭の中心から、当たったときのボールの中心まで（m）と、顔の向きから何度上に当てるか */
const HEAD_BALL_M = 0.203;
const BROW = 38;
/** 味方へ頭で送る人は、ボールの来る方から、これより大きくは体を背けない（残りは首で向ける。度）。当てるのは、額の低い所（BROW の代わり） */
const PASS_OPEN = 50;
const PASS_BROW = 25;
/** 同じく、顔を面の向きへ振り始める所（当たる前）と、またボールを追い始める・追い付く所（当たったあと。秒） */
const PASS_EYES_S = [0.085, 0.05, 0.27];
/** 同じく、胸を行き先へ回す量（行き先までの角度の割合と、限り（度））・その前に逆へためる割合・[ため始め, 振り始め, 振り終わり, 戻り始め, 戻り終わり]（当たる瞬間から。秒） */
const PASS_SWEEP = [0.3, 17];
const PASS_COIL = 0.7;
const PASS_SWEEP_S = [-0.34, -0.1, 0.13, 0.26, 0.7];
/** 同じく、跳び上がる間の腕を、ゴールへ叩く頭より低く張る（体を開くので、上げた手が顔の前へ来る。header_soft は、もとから低い）。下げる角度（度）と、[下げ始め, 下げ終わり, 戻し始め, 戻し終わり]（当たる瞬間から。秒） */
const PASS_ARMS = 30;
const PASS_ARMS_S = [-0.36, -0.22, -0.08, 0.06];
/** 動作の所へ寄るとき、これより速いと進む方を向いて走ることになる（m/s）。それより遅ければ、ボールを向いたまま横や後ろへ動ける */
const FACE_MPS = 2.5;
/** 決まった受け手は、ボールが蹴られるこれだけ前から、寄り始めてよい（秒） */
const EXPECT_S = 1.2;
const BLEND_IN_S = 0.18;
/**
 * キーパーが立ったまま捕る動き。触れるこれだけ前までに寄り切って、脚と腰も動きに乗せる（秒）。
 * LEGS_FROM_M より遠ければ、それまでは足を踏んで寄る（動きの脚は、その場に立っている）
 */
const LEGS_BY: Record<string, number> = { gk_chest: 0.1, gk_scoop: 0.28, gk_catch: 0.5 };
const LEGS_FROM_M = 0.2;
/** 見てから捕るまでに、寄るのに使う時間の少なくとも（秒）。横へ寄る加速の限り（m/s²） */
const LEGS_MIN_S = 0.3;
const SIDE_ACC = 17;
/** 間に合わない分を、打たれる前に直しておく時間（秒）。[かける時間, 打たれる前に終える] */
const SET_S = [1.4, 0.25];
const LEGS_S = 0.16;
const BLEND_OUT_S = 0.25;
/** 走る向きと蹴る向きの差がこれより小さければ、左右どちらの足でも蹴れる（度） */
const EITHER_FOOT = 34;
/** うしろから来る、これより速い球（m/s）を短いパスで流すとき、蹴る足を引く線を、球の線からこれだけ（度）外す。足は外から入れ、体の開きがこれより大きくなるなら内から */
const FROM_BEHIND = { mps: 4, turn: 30, most: 40 };
/** 蹴ったあと、蹴り足が着いたら、動きから抜けてそのまま流れる（触れてからの秒数）。抜けるのにかける時間 */
const KICK_OUT_S: Record<string, number> = { shot: 0.46, kick: 0.46, cross: 0.41, chip: 0.44, pass: 0.42 };
const KICK_FADE_S = 0.5;
/** 蹴ったあとの流れが止まるまでの、減速（m/s²）と時間の範囲（秒） */
const GLIDE_DECEL = 1.7;
const GLIDE_S: [number, number] = [0.5, 1.7];
/** 蹴ったあとの勢いに足す速さ（m/s） */
const CARRY_ON: Record<string, number> = { shot: 0.9, kick: 0.8, cross: 0.7, chip: 0.9, pass: 0.5 };
const CARRY_ON_S = 0.35;
/** 蹴ったあとに流れる間は、行く先に人がいれば、横へそれる。[触れてから（秒）, それてよい割合] */
const SWERVE: [number, number] = [0.1, 0.6];
/** 最後の姿で待っていた人が起き上がる時間 */
const HOLD_OUT_S = 0.5;
const BALL_R = 0.11;
/** 重力（m/s²） */
const G = 9.8;
/** ゴールの線から網の手前まで転がる時間 */
const NET_ROLL_S = 0.6;
/** 横っ跳びの指先と、ボールの通る所との間（m） */
const DIVE_SHORT_M = 0.22;
/** キーパーが、ボールの出る側を見て動き出すまで（打たれてからの秒数） */
const REACT_S = 0.13;
/** キーパーの正面とみなす、横の離れ（m）。これより近ければ捕る */
const CATCH_M = 0.7;
/** 大きく跳ぶのは、これより遠く（m）、動き出してからこれだけの時間があるとき（秒）。足りなければ、その場で倒れ込む */
const DIVE_FROM_M = 1.75;
const DIVE_TIME_S = 0.46;
/** 横っ跳びの動きの中で、跳ぶ側へ動き出す時刻（秒）と、横へ動く量の伸び縮みの範囲 */
const SAVE_GO_S: Record<string, number> = { gk_dive: 0.1, gk_low: 0.1, gk_fall: 0.1 };
const SAVE_REACH: Record<string, [number, number]> = { gk_dive: [0.4, 1.25], gk_low: [0.4, 1.25], gk_fall: [0.3, 1.6] };
/** 指先がボールより遅れてよいのは、ここまで（秒） */
const SAVE_LATE_S = 0.2;
/** まわりの人が寄る、浮いたボール：飛んでいる時間（秒）と、いちばん高い所（m） */
const AIR_S = 0.7;
const AIR_M = 1.6;
/** これより低い球は、立っている人の体に当たる（m） */
const BODY_TOP_M = 1.95;
/** 入るシュートの、ゴールの線での高さ（m）。[低い, 横木の下のすき間]。この中で、キーパーが届かないように見える高さを選ぶ */
const GOAL_LOW_M = 0.28;
const GOAL_TOP_M = 0.3;
/** 網から返る球が、倒れたキーパーの体に当たるかを見る：線を越えてから（秒）と、体の基準点からの近さ（m） */
const LYING_S = 0.3;
const LYING_M = 2.2;
/** 打たれてから、キーパーが動き出すまでの、人・場面ごとの違い（秒） */
const REACT_MORE_S = 0.02;
/** 打たれる瞬間の構え直し（gk_split）は、着くこれだけ前から（秒） */
const SPLIT = "gk_split";
const SPLIT_TWICE_S = 0.75;
/** 捕る手は、触れるこれだけ前には動き出す（秒） */
const HANDS_S = 0.3;
/** ただし、構え直しで両足が着いてから、これだけは待つ（秒）。待たないと、着いた足が芝の上を滑る */
const LANDED_S = 0.07;
/**
 * 構え直しで、球の道から離れる側へ跳ぶ量の限り（m）。[ふつう, 道に近すぎるとき]。大きく跳ぶと、足が芝の上を滑って見えるので、ふつうは小さく。
 * 道まで WRONG_NEAR_M（[その場から跳ぶ, 踏み出してから跳べるほど長く飛ぶ（WRONG_FLY_S 秒）]）に足りないときは、その分だけ大きくする
 */
const WRONG_M = [0.25, 0.45];
const WRONG_NEAR_M = [2.2, 3.4];
const WRONG_FLY_S = 0.9;
/** その横への動き：打たれるこれだけ前に押し始め、これだけ後に止まる（秒） */
const WRONG_S = [0.3, 0.13];
const WRONG_LEAST_S = -0.05;
/** シュートがゴールの線を越えるときの、芝を転がるボールからの高さ（m）。キーパーが届かないときは、選んだ動きに合わせて決め直す */
const SHOT_UP: Record<PlanBall["trajectory"], number> = { ground: 0, driven: 0.9, lofted: 1.6 };
/** 最後の姿で待つ動きは、触れてからこれだけ見せたら再生を終えてよい（秒） */
const HOLD_SEE_S = 1.4;
/** すれ違うときの、体の中心どうしの間（m） */
const CLEAR_M = 0.8;
/** 触らない人の体の真ん中と、飛んでくるボールの間に、これだけ空ける（m）。[足元を抜ける球, 腕の高さの球]。球の道を走って横切る人は、足が前後に開くぶんを足す */
const DODGE_M = [0.6, 0.76];
const DODGE_STRIDE_M = 0.26;
/** 頭ではね返すボールの道が、立っている人から空ける間（m）と、そのために変えてみる向き（度） */
const HEAD_CLEAR_M = 1;
const HEAD_TURNS = [0, 12, -12, 24, -24, 36, -36, 48, -48];
/** 蹴る前に、狙う所を見る時刻（蹴る何秒前か。[遅くとも, 早くとも, なるべく]）と、見ている長さの半分（秒） */
const PEEK_S = [0.5, 1.4, 0.8];
const PEEK_HALF_S = 0.19;
/** 球がこれより近い間（m）・これより速く走っている間（m/s）は、まわりを見回さない */
const STARE_M = 7;
const STARE_MPS = 3.4;
/** 首を振る速さの限り（度/秒）。[ふつう, 体のすぐそばを球が抜けていくとき]。すぐそばとみなす、まわりを球が回る速さ（度/秒。[ここから, ここまで]） */
const LOOK_RATE = [260, 560];
const WHIP = [170, 420];
/** 抜けていく球は、これだけ先の所を見る（コマ） */
const WHIP_LEAD = 5;
/** 競って跳んだ人・壁の人が、宙で、抜けていった球の方へ体をひねる角度の限り（度）と速さ（度/秒）。球が、体の向きからこれより外へ抜けたときだけ。足が離れている間は、大きくは回れない（向き直るのは、着いてから） */
const AIR_TWIST = [12, 90, 55];
/**
 * 壁の跳び方と、いちばん高い所の、球が通る時刻からのずれ（秒）。並んだ順に配る。
 * 踏み切ってから、いちばん高い所までは、wall_jump が 0.27 秒、wall_jump_b が 0.22 秒。踏み切りが、ほぼそろうように置く（差は 0.06 秒まで）
 */
const WALL_JUMPS: [string, number][] = [
  ["wall_jump", 0.02],
  ["wall_jump_b_m", -0.01],
  ["wall_jump_m", 0],
  ["wall_jump_b", 0.01],
];
/** 壁で跳んでから、次にボールへ触るまでに要る間（秒）。足りない人は跳ばない */
const WALL_FREE_S = 1.3;
/** 壁の人の間隔（m） */
const WALL_STEP_M = 0.58;
/** 跳んだ壁の人は、着いて沈んだら（いちばん高い所から。秒）、動きから抜ける */
const WALL_OUT_S = 0.38;
/** 球が横を抜けてから、跳んで着いて、手を下ろすまで（秒） */
const WALL_DOWN_S = 0.42;
/** そのあと、ゴールの方へ走る道のり（m。[下限, 人ごとの差]） */
const WALL_RUN_M = [1.5, 1.1];
/** 壁がほどけるときの、人ごとの遅れ（秒） */
const WALL_LATE_S = 0.5;
/** 蹴られる前に、箱の中の攻める人が、1 歩動いて相手を外す割合 */
const FEINT_ODDS = 0.75;
/** その量（m。[下限, ばらつき]）と、出て戻るのにかかる時間（秒） */
const FEINT_M = [0.65, 0.5];
const FEINT_S = 1.8;
/** 待つ間が長いときに、次の 1 歩まで休む間（秒。[下限, ばらつき]）と、2 回目からの大きさの割合。だれにも付いていない守る人の大きさの割合 */
const FEINT_REST_S = [0.1, 0.7];
const FEINT_AGAIN = 1.15;
const FEINT_ALONE = 0.6;
/** 球が動いている間、これより長く止まったままの人は（秒）、小さく踏み直す。間（秒。[下限, ばらつき]）と、量（m。[下限, ばらつき]）。球がこれより近い人は、しない（m） */
const SHUFFLE_FROM_S = 1.3;
const SHUFFLE_S = [0.45, 0.9];
const SHUFFLE_M = [0.11, 0.13];
const SHUFFLE_BALL_M = 2;
/** 箱へ球が来るまで、これより長い間は、しない（秒） */
const FEINT_SOON_S = 7;
/** 運ぶ人がこの近さ（m）へ来たら、壁はほどけて受けに行く */
const WALL_WAKE_M = 7;
/** 受ける人へ寄るのは、これより長く転がるパス（秒） */
const FEED_S = 0.45;
/** 次に触る・跳ぶ人は、その、これだけ前（秒）には、元の所に戻っている */
const SPARE_S = 1.3;
/** 近くの守る人が付くのは、これより長く走り込む人（m） */
const DASH_M = 3.6;
/** 走り出しで腕を大きく振る、加速（m/s²）の始まりと終わり。この速さ（m/s）からは、走りの動きに任せる */
const DRIVE_ACC: [number, number] = [1.6, 3.6];
const DRIVE_MPS: [number, number] = [4, 5.6];
/** 立つ形の移り変わりにかける時間（秒） */
const SWAP_S = 0.7;
/** 低い構えのまま、相手に付いて動く速さの限り（m/s） */
const GUARD_MPS: [number, number] = [2.4, 4.2];
/** 体のこれだけ近くを（m）、これより速く（m/秒）通る球には、すくむ。腰から頭までの高さ（m）を通る球だけ。足元の球は、見送る */
const FLINCH_M = 0.95;
const FLINCH_MPS = 11;
const FLINCH_Y: [number, number] = [0.9, 2.1];
/** 最後のシュートが入った・外れたあと、続きを見せる時間（秒） */
const AFTER_GOAL_S = 4.8;
const AFTER_SHOT_S = 1.5;
/** セレブレーションを切ってあるときの、入ったあと（秒）。走っていた人が止まり、倒れたキーパーが体を起こして、落ち着く所まで。1.5 秒だと、起き上がる途中で絵が止まる */
const AFTER_QUIET_S = 2.28;
/** そのとき、終わりのうしろに余分に作るコマ。浮いた足は最後の数コマで芝へ下りるので（perform.ts）、足を上げて座り込んだキーパーの、そこを見せない */
const QUIET_SPARE = 2;
/** 走り込んで頭で合わせた人が、流れて止まり、向き直るまで（触れてからの秒数） */
const RUN_ON_S = 2.3;
/** 盤面の終わりまで走る人がいるときに、終わりのあとも見せる時間。追っていた人も、この間に止まる（止まった絵が、走りかけの形で残らない） */
const LAST_RUN_S = 1.2;
/** 呼ぶ動きの中で、手がほとんど下りる時刻 */
const CALL_DOWN_S = 1.45;
/** 点が入ったときの、決めた人に追いつけない味方の喜び方（気付いた順に、1 つずつずらして配る。隣り合う時刻に、同じ動きを始めない。両腕を真上へ上げるのは cheer と clap だけ。両腕を横へ広げる joy_wide は、立っている人がすると棒立ちに見えるので、走る人だけ） */
const GLAD = ["cheer", "joy_pump", "applaud", "joy_point_m", "joy_fist", "clap", "joy_pump_m", "joy_fist_m", "applaud_m", "joy_point"];
/** 追いかける味方の、走りながらの喜び方（近い順に、1 つずつずらして配る）。空の人は、腕を振って走る。両腕を広げるのは、決めた人だけ */
const CHASE_GLAD = ["", "joy_point", "joy_fist", "", "joy_pump"];
/** 決めた人が、走りながら喜ぶ形：両腕を突き上げる・両腕を広げて体を傾ける・指を差す・こぶしを引く */
const HERO_GLAD = ["joy", "joy_wide", "joy_point", "joy_pump"];
/** そのあとに続ける形と、始めの形から移る時刻（秒）。抱き合うまでの残りがこれより短ければ、続けない（秒）。続ける形は、腕を下ろした出だしを飛ばす（秒） */
const HERO_THEN: Record<string, readonly [string, number]> = { joy_pump: ["joy_wide", 1.4], joy_point: ["joy_wide", 1.4], joy_wide: ["joy", 2.05] };
const HERO_THEN_S = 0.5;
const HERO_THEN_SKIP_S = 0.1;
/**
 * 走りながら喜ぶ腕は、足に合わせる（合っていないと、同じ側の手と足が、いっしょに前へ出る）。
 * swing = 右手がいちばん前へ出る・後ろへ引かれる時刻（動きの中の秒。1 つおき）、at = 右手が前へ出る時の足の運び（1 周のうち。左足が着く時が 0）、
 * mps = 数える速さ（ここから、ここまでで満額）、shift = 始めをずらしてよい秒、rate = 動きの速さを変えてよい幅、cost = ずらす・変えることの重さ
 */
const GLAD_STEP = {
  swing: { joy_pump: [0.21, 0.5, 0.89, 1.2], joy_point: [0.5, 0.72, 1] } as Record<string, readonly number[]>,
  at: 0.9,
  mps: [2, 4],
  shift: [-0.12, 0.42],
  rate: [0.8, 1.25],
  cost: [0.06, 0.12],
} as const;
/** それを始めるまで（走り出してから。秒）と、抱き合うまでにこれだけ間がある人だけ（秒） */
const CHASE_GLAD_S = [0.12, 1.5];
/** 寄ってきてからの喜び方（人ごとに違う所から順に、終わりまで続ける）と、間（[短くても, 人ごとに散らす幅]。秒） */
const GLAD_AFTER = ["applaud", "applaud", "joy_pump", "applaud"];
const GLAD_AFTER_S = [0.05, 0.3];
/** それを始める速さ（m/s。寄ってきて、もうこれより速く走らなくなったら）と、手をたたき続ける人が、腕を下ろさずに次の拍へつなぐ所（動き applaud の、抜ける所と入る所。秒） */
const GLAD_NEAR_MPS = 2.2;
const CLAP_ON_S = [2, 0.2];
/** その味方が気付くまで（秒）と、人ごとの間（秒） */
const GLAD_S = [0.08, 0.1];
/** その場で跳び上がった人が、輪の方へ歩き出すまで（跳び始めてから）と、すぐ寄っていく人が動き出すまで（秒。人ごとに散らす） */
const GLAD_GO_S = [2.85, 0.7];
/** 動き cheer の、両手を上げ始める所（秒） */
const CHEER_FROM_S = 1.36;
/** 跳び上がった人が歩き出すとき、その動きから抜けるのにかける時間（秒） */
const CHEER_OUT_S = 0.45;
/** 同じ動きは、これより近い時刻には始めない（秒） */
const SYNC_S = 0.14;
/** 抱き合う動きに、腕が回るこれだけ前から入る（秒）。脚と腰は、寄り切る頃に乗せる（秒） */
const HUG_IN_S = 0.5;
const HUG_LEGS_S = 0.1;
/** 上げている腕を、抱き合う動きへ渡す間（[始め, 終わり]。その動きが腕に乗り始める時から数えた秒）。乗り始めるのと重ねるので、いったん下ろしてまた上げることは無い */
const GIVE_S = [-0.12, 0.45];
/** 決めた人が走り出すまで（秒）と、追いかける味方が走り出すまで（秒。人ごとに散らす幅）・人数・ここまで離れた人（m） */
const JOY_S = 0.18;
const CHASE_S = [0.15, 0.16];
const CHASERS = 3;
const CHASE_M = 33;
/** 最後のパスを出した人は、いちばん早く走り出す（秒） */
const PASSER_S = 0.12;
/** これより近い味方は、輪に入り切れなくても、その場で跳ばずに、走って寄る（m）。走り出すまで（秒。人ごとに散らす幅） */
const RUN_IN_M = 20;
const RUN_IN_S = [0.18, 0.2];
/**
 * 入れられた側の悔しがり方。人数の少ないものから、近い人どうしが違う形になるように配る。
 * act = 重ねる動き（上半身）、body = その場で止まってする動き（脚も使う。輪の近く・壁・動いている人には配らない）、
 * stand = そのあとの立ち方、walk = 歩く長さ（m。0 は歩かない）、after = 気付いてから歩き出すまで（秒）、sky = 天をあおぐ
 */
interface Mood {
  act?: string;
  body?: string;
  stand: string;
  walk: number;
  after?: number;
  sky?: boolean;
}
const MOODS: readonly Mood[] = [
  { act: "rue", stand: "idle_one", walk: 1.6, after: 2.1 },
  { body: "sulk_knees", stand: "idle_stand", walk: 0 },
  { stand: "idle_stand_m", walk: 5, after: 0.15 },
  { act: "rue_c", stand: "idle_stand", walk: 0 },
  { body: "sulk_squat", stand: "idle_one", walk: 0 },
  { stand: "idle_hips", walk: 0, sky: true },
  { act: "rue_b", stand: "idle_one_m", walk: 4, after: 1.5 },
  { stand: "idle_hips_m", walk: 4, after: 0.9 },
  { act: "rue_d", stand: "idle_one", walk: 3, after: 1.4 },
];
/** がっかりしている人が、すれ違う人のためによける割合 */
const LOW_YIELD = 0.12;
/** 遠くから見て同じに見える形の名前（終わりまで続く動きか、立ち方。左右の写しは同じ形）と、同じ場面で同じ形をとってよい人数 */
const lookOf = (m: Mood): string => m.body ?? (m.act === "rue_d" ? m.act : m.stand.replace("_m", ""));
const LOOK_MAX = 2;
const LOOK_OVER_COST = 9;
/** 手を頭へやる形（両手 1・片手 0.5）。上半身が同じに見えるので、これより近い人（m）とは重ねない。1 場面に 2 人まで（3 人目から、1 人ごとの選びにくさ） */
const crownOf = (m: Mood): number => (/^(rue|rue_d|sulk_squat)$/.test(m.body ?? m.act ?? "") ? 1 : m.act === "rue_b" ? 0.5 : 0);
const MOOD_CROWN_M = 10;
const MOOD_CROWN_COST = 14;
const MOOD_CROWD_COST = 1.6;
/** 同じく、気付くまで（秒。人ごとに散らす幅）と、輪の近くにいて、すぐに離れる人が動き出すまで */
const MOOD_S = [0.2, 1];
const MOOD_NEAR_S = 0.32;
/** 同じ形を避ける、近い人（m）と、その場で止まる動きをしてよい、決めた人からの遠さ（m）。1 場面に 1 人だけの動き */
const MOOD_NEAR_M = 14;
const MOOD_STAY_M = 6.5;
const MOOD_ONCE = /^(sulk_squat|rue_d)$/;
/** 壁の人は、みんな歩いて散る。歩かない形をもらった人も、気付いてからこれだけあとに（秒）、これだけ歩く（m） */
const WALL_AFTER_S = 1.6;
const WALL_WALK_M = 1.5;
/** その場で止まる形は、これより遅くなってから始める（m/s）。待つのは、長くてもこれだけ（コマ）。それでも動いている人は、立ったままの形に替える */
const STAY_MPS = 0.5;
const STAY_WAIT = 60;
/** 天をあおいでいる時間（秒） */
const SKY_S = 1.5;
/** 動き終わって悔しがるキーパーの動き。両手を頭へやる形（はじめの 1 つ）は、そばに同じ形の人がいないときだけ */
const RUES = ["rue", "rue_b", "rue_c", "rue_b_m"];
/** 点が入ったあと、その場でする、脚も使う動き。盤面のほかの動作より後ろにあり、だれのじゃまにもならない */
const ON_SPOT = /^(cheer|sulk)/;
/** 競り合って跳ぶ 2 人の間（m。振る腕と、流れる脚が届かない） */
const RIVAL_M = 0.85;
/** うしろの人がこれより近いときは、後ろへ流れる形（jump_late_b）で跳ばない（m） */
const RIVAL_BACK_M = 1;
/** 頭で合わせる人の通り道からは、広げた腕が届かない所まで離れて跳ぶ（m） */
const RIVAL_ARM_M = 0.9;
/** 競る人：立っている所から、落ちる所までの遠さ（m）。[いつも競る, 近い 2 人は必ず競る]。遠い人から競るのは 2 人まで */
const RIVAL_FROM_M = [2, 2.9];
/** ボールが長く飛ぶときは、もっと遠くからも寄って競る。[2 人まで, いちばん近い 1 人だけ, 同じく] の、遠さ（m）と、飛んでいる時間（秒） */
const RIVAL_FAR_M = [3.4, 4.8, 5.8];
const RIVAL_FAR_S = [0.85, 1.35, 1.7];
/** 競る人が、球から目を離して、合わせる人を見る時（球が飛ぶ時間に対する割合）。飛ぶ時間がこれより短ければ、見ない（秒） */
const RIVAL_LOOK = [0.26, 0.62];
const RIVAL_LOOK_S = 0.7;
/** 寄って競るのに要る、ボールが飛んでいる時間（秒）と、寄る量の限り（m） */
const RIVAL_S = 0.85;
const RIVAL_WAY_M = [2.1, 3.8, 4.9];
/** 競る人が、球が蹴られるのを見てから踏み切るまでに、動き出して止まれる速さの変わり方（m/s²）。間に合わない遠さへは行かない */
const RIVAL_ACC = 10;
/** 競る人の、いちばん高い所の時刻（球に触れる時刻から）。合わせる人と同時には跳ばない。早い人は先に跳び、遅い人は、低く、届かない。人数が増えるほど、[2] ずつ離す */
const RIVAL_SOON = [-0.1, 0.04, 0];
const RIVAL_LATE = [0.04, 0.08, 0.1];
/** 競った人は、両足が着いたら（いちばん高い所から。秒）、動きから抜けて、球の出た方へ歩き出す */
const RIVAL_OUT_S: Record<string, number> = { jump: 0.44, jump_late: 0.36, jump_late_b: 0.36 };
/** 競る人ごとの、腕の張り方の違い（釣り合いの腕 FLARE_WIDE に対する割合。右か左の腕だけ、高く張る） */
const RIVAL_ARMS = 0.55;
const RIVAL = /^jump/;
/** キーパーに捕られた相手が、離れ始めるまで（秒。[少なくとも, 人ごとに足す分]） */
const LEFT_S = [0.3, 0.45];
/** その、歩く道のり（m。遠い順に試す。短いと歩かずに足踏みになる）と時間（秒）、盤面の置き場から離れてよい限り（m） */
const RIVAL_GO_M = [1, 0.75, 0.55];
const RIVAL_GO_S = 1.35;
const RIVAL_HOME_M = 2.2;
/** 競る人の体の中心を、飛んでいるボールの道から離す量（m） */
const FROM_PATH_M = 0.42;
/** 盤面で重なって立っている 2 人の、体の中心どうしの間（m） */
const APART_M = 0.55;
/** 体と体が当たる近さ（m） */
const TOUCH_M = 0.62;
/** 倒れた・ひざをついたキーパーの体の端から、[通り過ぎる人, 立っている人] が空ける間（m）と、足りなくても直さない量 */
const SPRAWL_M = [0.6, 0.42];
const SPRAWL_SLACK_M = 0.12;
/** その場にしゃがむ・ひざをつく人が、倒れたキーパーの体から離れている間（m） */
const SPRAWL_SULK_M = 1;
/** 道をあけるために、体の加速がこれより強く（毎秒毎秒 m）なり、前より悪くなる人は、あける前の場所に戻す */
const WAY_ACC = 18;
/** 蹴る人の、振る腕と足に当たらないように、まわりの人があける間（m。[まわり, 蹴った足が出る前に足す分]）と、蹴る前とあとの秒 */
const SWING_ROOM_M = [1.12, 0.45];
const SWING_ROOM_S = [0.12, 0.28];
/** 追ったあとで、球の道からよけるのは、これより深く入っている人だけ（m） */
const LANE_SLACK_M = 0.1;
/** 蹴り方に合わせてふくらんだ運ぶ道が、これより近くを通る味方は、通られる前に横へ道をあける（m）。そのときの加速（m/s²） */
const ASIDE_M = 2.6;
const ASIDE_ACC = 5.5;
/** 再生の終わりに、動いている人が止まるまで（コマ） */
const SETTLE_FRAMES = 36;
/** 同じく、喜んで寄ってくる味方（コマ。人ごとに散らす幅） */
const GLAD_SETTLE = [34, 26];
const DEG = Math.PI / 180;

/** Math.hypot は遅いので、格子を回す所が多いここでは使わない */
const len = (x: number, z: number): number => Math.sqrt(x * x + z * z);
const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap = (a: number): number => {
  if (a >= -Math.PI && a < Math.PI) return a;
  let v = (a + Math.PI) % (Math.PI * 2);
  if (v < 0) v += Math.PI * 2;
  return v - Math.PI;
};
export function hash(text: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** 走りながら受けるボール（触る瞬間と場所は、足の運びが決まってから決める） */
interface Take {
  flight: BallFlight;
  pin: BallPin;
}

/** 止めた足が転がした球（足を離れる時刻・所・向き）と、その足（左 = 0） */
type Rolled = Vec2 & { t: number; yaw: number; side: 0 | 1 };

/** 立つ動きの切り替え（[この時刻から, 力を抜いた動き, 構えた動き]）。構えた動きがあれば、構えの深さで混ぜる */
type IdleSpan = [number, string, string | null];

/** 最後のシュート：打った人・打った時刻・着いた時刻・ゴールの z・結末 */
interface Finish {
  by: string | null;
  start: number;
  at: number;
  z: number;
  result: "goal" | "save" | "out";
}

interface Track {
  id: string;
  dataX: Float32Array;
  dataZ: Float32Array;
  x: Float32Array;
  z: Float32Array;
  yaw: Float32Array;
  /** 速さ（m/s） */
  vx: Float32Array;
  vz: Float32Array;
  moveW: Float32Array;
  phase: Float32Array;
  gait: Float32Array;
  /** 走り出しの数歩で、腕を走りの形で大きく振る割合（0〜1） */
  drive: Float32Array;
  /** 折り返し・急な向き直りで、腕を開く割合（左へ回るとき +、右へ回るとき −） */
  flare: Float32Array;
  /** ボールを運んで相手の横を抜くときの、胸の横への傾き（ラジアン。左へ +）。抜かない人は null */
  shimmy: Float32Array | null;
  /** 立つ・動く・何番目の動作の途中か（footwork.ts の STAND・MOVE・ACT） */
  mode: Uint8Array;
  /** 運んでいるボールに触る瞬間 */
  touches: Touch[];
  lookYaw: Float32Array;
  lookPitch: Float32Array;
  actions: PlanAction[];
  idles: IdleSpan[];
  /** 近くの相手に、低い半身で構える割合（0〜1）と、その動き */
  guard: Float32Array;
  guardClip: string;
  /** 構えの深さ（0〜1）と、蹴る瞬間の沈み（m） */
  alert: Float32Array;
  dip: Float32Array;
  idleRate: number;
  idleOffset: number;
  sway: [number, number, number];
  /** 走る人の、胸の前への傾き・腕の開き・肘の曲げのくせ */
  habit: [number, number, number];
}

export interface BallHold {
  actorId: string;
  from: number;
  to: number;
  /** 手から離れて、盤面の道すじへ戻るまでの時間（秒）。無ければ 0.12 */
  out?: number;
}

/** rise = 届くまでに上がる / fall = 出てから下りる / drop = 落ちて、小さく弾む / bounce = 着いた所から弾む */
export interface BallLift {
  type: "rise" | "fall" | "drop" | "bounce";
  start: number;
  dur: number;
  height: number;
}

/** 1 本ぶんの飛び方 */
export interface BallFlight {
  /** input.balls の何番目か */
  index: number;
  start: number;
  end: number;
  /** 線のどこまで進むか（時間の割合。ふつうは 1。途中で次が蹴られたら、そこまで） */
  reach: number;
  at: (u: number, out: Vec3) => void;
  /** 蹴った直後に、ボールを先へ進ませる秒（1/60 秒ごと。終わったら 0） */
  pop?: Float32Array;
  /** 地面を離れて飛ぶか。飛ぶ球は、始まりと終わりの高さの間を、重力のとおりに飛ぶ（airY） */
  air: boolean;
  /** 手で受け止めるまでの秒数（無ければ、end まで） */
  till?: number;
  /** 壁の上を越える球：道のりのこの割合で、この高さより上を通す（m） */
  over?: [u: number, y: number];
}

/** ボールを (x, z) に置いておく。roll があれば、その秒数をかけて (fx, fz) から転がる */
export interface BallPin {
  start: number;
  end: number;
  x: number;
  z: number;
  fx: number;
  fz: number;
  roll: number;
}

/** 運んでいる間の道すじ（1/60 秒の刻み。x[0] が start） */
export interface BallCarry {
  start: number;
  end: number;
  x: Float32Array;
  z: Float32Array;
}

/** ボールの位置を決める物の全部。盤面のボールの位置は使わない（受けた人の 3m 先に浮いてしまうため） */
export interface BallCourse {
  rest: Vec2;
  flights: BallFlight[];
  pins: BallPin[];
  carries: BallCarry[];
  lifts: BallLift[];
  /** だれも触っていない間（ゴールの網・枠の外・頭ではね返したあと）。ほかの全部より優先する */
  free: FreeBall[];
}

export interface MotionPlan {
  /** 再生の前に足す助走の時間。t は -leadIn から始まる */
  leadIn: number;
  total: number;
  /** 動きが全部終わる時刻（total より後のことがある） */
  end: number;
  clips: ReadonlyMap<string, PlanClip>;
  tracks: Map<string, Track>;
  actions: PlanAction[];
  /** 手でボールを持っている間（スローの振りかぶり・キーパーが捕ったあと） */
  holds: BallHold[];
  /** ボールの道すじ（ballPosition で読む） */
  ball: BallCourse;
  /** 3D だけ肩を並べている壁の人と、いつまでそうしているか。つかんだら、並んだまま動かす */
  walls: { ids: string[]; until: number }[];
  /** 最後のシュートが入る時刻。入らなければ null */
  goalAt: number | null;
  /** 点が入ったあとに、喜ぶ・悔しがる（人と観客） */
  celebration: boolean;
  /** 喜ぶ輪の真ん中になる人（決めた人）。喜ばなければ null */
  hero: string | null;
  frames: number;
}

function actorFn(a: PlanActor): (t: number, out: Vec2) => void {
  if (typeof a.pos === "function") return a.pos;
  const pts = a.pos;
  return (t, out) => {
    let i = 0;
    while (i < pts.length - 2 && t > pts[i + 1].t) i++;
    const p = pts[i];
    const q = pts[Math.min(i + 1, pts.length - 1)];
    const k = q.t > p.t ? clamp((t - p.t) / (q.t - p.t), 0, 1) : 0;
    out.x = p.x + (q.x - p.x) * k;
    out.z = p.z + (q.z - p.z) * k;
  };
}

/** 飛んでいる間に遅くなる割合（始めは平均より速く、終わりは同じだけ遅い） */
const SLOWING: Record<PlanBall["trajectory"], number> = { ground: 0.26, driven: 0.14, lofted: 0.12 };

function ballFn(b: PlanBall): (p: number, out: Vec3) => void {
  if (b.at) return b.at;
  return (u, out) => {
    const k = clamp(u, 0, 1);
    out.x = b.from.x + (b.to.x - b.from.x) * k;
    out.z = b.from.z + (b.to.z - b.from.z) * k;
    out.y = b.height ? b.height(k) : BALL_R;
  };
}

/** 基準点の動き（x, z, 向き）を読む */
function rootAt(clip: PlanClip, u: number, out: number[]): void {
  const r = clip.root;
  if (!r) {
    out[0] = out[1] = out[2] = 0;
    return;
  }
  const n = r.length / 3;
  const f = (clamp(u, 0, clip.dur) / clip.dur) * (n - 1);
  const a = Math.min(n - 1, Math.floor(f));
  curve(f - a, W);
  for (let i = 0; i < 3; i++) out[i] = r[Math.max(0, a - 1) * 3 + i] * W[0] + r[a * 3 + i] * W[1] + r[Math.min(n - 1, a + 1) * 3 + i] * W[2] + r[Math.min(n - 1, a + 2) * 3 + i] * W[3];
}
const W = [0, 0, 0, 0];

const FALLBACK: Record<string, string[]> = {
  cross_r: ["kick_r", "shot_r", "pass_r"],
  cross_l: ["kick_l", "shot_l", "cross_r"],
  chip_r: ["kick_r", "pass_r"],
  chip_l: ["kick_l", "pass_l"],
  kick_r: ["shot_r", "pass_r"],
  kick_l: ["shot_l", "kick_r", "pass_l"],
  shot_r: ["kick_r", "pass_r"],
  shot_l: ["kick_l", "shot_r"],
  pass_l: ["pass_r"],
  trap_l: ["trap_r"],
  gk_dive_l: ["gk_catch"],
  gk_dive_r: ["gk_catch"],
  gk_low_l: ["gk_dive_l", "gk_catch"],
  gk_low_r: ["gk_dive_r", "gk_catch"],
  gk_fall_l: ["gk_low_l", "gk_dive_l", "gk_catch"],
  gk_fall_r: ["gk_low_r", "gk_dive_r", "gk_catch"],
  gk_chest: ["gk_catch", "gk_scoop"],
  gk_catch: ["gk_scoop", "header"],
  gk_scoop: ["gk_catch", "trap_r"],
  wall_jump: ["jump"],
  wall_jump_m: ["wall_jump", "jump"],
  jump_m: ["jump"],
  jump_late: ["jump"],
  jump_late_m: ["jump_late", "jump"],
  jump_late_b: ["jump_late", "jump"],
  jump_late_b_m: ["jump_late_b", "jump_late", "jump"],
  wall_jump_b: ["wall_jump"],
  wall_jump_b_m: ["wall_jump_m"],
  header_soft: ["header"],
  rue_b: ["rue"],
  rue_b_m: ["rue"],
  rue_c: ["rue"],
  rue_d: ["rue"],
  wall: ["idle_ready"],
  taker_wait: ["idle_ready", "idle_stand"],
  gk_set: ["idle_ready"],
  idle_hips: ["idle_stand"],
  idle_one: ["idle_hips", "idle_stand"],
  idle_stand: ["idle_ready"],
  idle_jockey: ["idle_ready"],
};

function pickClip(clips: ReadonlyMap<string, PlanClip>, name: string): string | null {
  if (clips.has(name)) return name;
  for (const f of FALLBACK[name] ?? []) if (clips.has(f)) return f;
  return null;
}

/**
 * 触れる瞬間から 1 コマずつさかのぼった、基準点の動いた道のり（x, z）。STRETCH_S の重みを付けて積み上げる。
 * 助走を g 倍にするには、(g - 1) × これを、もとの場所から引く
 */
const RUN_UPS = new WeakMap<PlanClip, Float32Array>();
function runUpOf(clip: PlanClip, hit: number): Float32Array {
  let out = RUN_UPS.get(clip);
  if (out) return out;
  const n = Math.max(2, Math.ceil(hit * FPS) + 1);
  out = new Float32Array(n * 2);
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  rootAt(clip, hit, a);
  for (let i = 1; i < n; i++) {
    rootAt(clip, hit - i * DT, b);
    const w = smooth(((i - 0.5) * DT - STRETCH_S[1]) / (STRETCH_S[0] - STRETCH_S[1]));
    for (let k = 0; k < 2; k++) {
      out[i * 2 + k] = out[i * 2 - 2 + k] + (a[k] - b[k]) * w;
      a[k] = b[k];
    }
  }
  RUN_UPS.set(clip, out);
  return out;
}

/** 旗に近すぎる量（m） */
function poleLack(pole: Vec2, x: number, z: number): number {
  const dx = x - pole.x;
  const dz = z - pole.z;
  return Math.max(0, POLE_M[0] - len(dx, dz), POLE_M[1] - len(dx - clamp(dx, 0, CLOTH_M), dz));
}

/** 3 次のつなぎ（u = 0〜1、s = かける秒数。v0・v1 は両端の速さ） */
function hermite(u: number, s: number, p0: number, v0: number, p1: number, v1: number): number {
  const u2 = u * u;
  const u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * s * v0 + (3 * u2 - 2 * u3) * p1 + (u3 - u2) * s * v1;
}

/** 全員の動きを前もって計算する */
export function planMotion(input: PlanInput): MotionPlan {
  const { clips, situation: sit } = input;
  /** 描いた走りが全部終わる時刻（蹴るのを待たせた人が、最後に走り終わるのがそれより後なら、延びる） */
  let total = input.still;
  /** いちばん早く動き出す時刻（0 より前の秒） */
  const earliest = Math.max(MAX_LEAD_IN_S, input.lead ?? 0);
  const actorById = new Map(input.actors.map((a) => [a.id, a]));
  const posOf = new Map(input.actors.map((a) => [a.id, actorFn(a)]));
  const balls = input.balls
    .map((b, index) => ({ ...b, index }))
    .filter((b) => b.dur > 0)
    .sort((a, b) => a.start - b.start);
  /** i 番目に蹴る球の前に、別のボールに替わる所（最後の球のあとは i = balls.length） */
  const swapsAt = (i: number): BallSwap[] =>
    (input.swaps ?? []).filter((s) => (i === balls.length || s.at <= balls[i].start + 1e-6) && (i === 0 || s.at > input.balls[balls[i - 1].index].start + 1e-6));
  const swapped = balls.map((_, i) => swapsAt(i));
  const atOf = new Map<PlanBall, (p: number, out: Vec3) => void>(balls.map((b) => [b, ballFn(b)]));
  const tmp: Vec2 = { x: 0, z: 0 };
  const tmp3: Vec3 = { x: 0, y: BALL_R, z: 0 };
  const where = (id: string, t: number): Vec2 => {
    // 受ける所へ寄る人は、時刻 0 より前から動き出す（timeline.ts の REACH_EARLY_S）
    posOf.get(id)!(clamp(t, -earliest, total), tmp);
    return { x: tmp.x, z: tmp.z };
  };
  /**
   * 蹴り出す位置のずれ。盤面の線は、持っている人から離れた所（2D の記号が重ならないための余白）から
   * 始まるので、3D ではいまボールがある所から蹴り、着くまでに線へ合わせる
   */
  const shiftOf = new Map<PlanBall, Vec2>();
  /** 受ける人がいないので、転がって止まるボール */
  const rolling = new Set<PlanBall>();
  /** 線の外から、手で投げる球（スローインの 1 本目）。転がす線でも、着くまでは空中を飛ぶので、減り方は浮き球と同じ */
  const thrown = new Set<PlanBall>(balls.filter((b, i) => b.kind === "throw" || (sit.kind === "throwin" && i === 0 && Math.abs(b.from.x) > sit.halfW - 1.5)));
  const flyTo = (b: PlanBall, u: number, out: Vec3) => {
    const k = thrown.has(b) ? SLOWING.lofted : SLOWING[b.trajectory];
    const p = b.pace ? b.pace(u) : rolling.has(b) ? 1 - (1 - u) ** 1.35 : u + k * u * (1 - u);
    out.y = BALL_R;
    atOf.get(b)!(p, out);
    const s = shiftOf.get(b);
    if (!s) return;
    out.x += s.x * (1 - p);
    out.z += s.z * (1 - p);
  };
  /** u = 時間の割合 */
  const ballPoint = (b: PlanBall, u: number): Vec3 => {
    const o = { x: 0, y: BALL_R, z: 0 };
    flyTo(b, u, o);
    return o;
  };
  const yawTo = (fx: number, fz: number, tx: number, tz: number): number => Math.atan2(tx - fx, tz - fz);

  /** t0 のあと、盤面でその人が動き出す時刻（動かなければ Infinity）。数十 cm の手直しは数えない */
  const leaveAt = (id: string, t0: number): number => {
    const p = where(id, t0);
    let from = t0;
    for (let t = t0; t <= total; t += 2 * DT) {
      const q = where(id, t);
      const d = len(q.x - p.x, q.z - p.z);
      if (d < 0.02) from = t;
      if (d > LEAVE_M) return from;
    }
    return Infinity;
  };
  /** 盤面での動きが、すっかり終わる時刻（動かない人は 0） */
  const doneAt = (id: string): number => {
    const p = where(id, total);
    let t = total;
    for (; t > 0; t -= 0.05) {
      const q = where(id, t - 0.05);
      if (len(q.x - p.x, q.z - p.z) > 0.03) break;
    }
    return Math.max(0, t);
  };
  /** 動いている人が、次に止まる時刻 */
  const stopAt = (id: string, t0: number): number => {
    for (let t = t0; t < total; t += 0.05) {
      const p = where(id, t);
      const q = where(id, t + 0.1);
      if (len(q.x - p.x, q.z - p.z) < 0.01) return t;
    }
    return total;
  };
  /** 盤面の上で進んでいる向き（止まっていれば、その前に進んだ向き） */
  const headingAt = (id: string, t: number, fallback: number): number => {
    const p = where(id, t);
    for (let u = t - 0.1; u > -0.1; u -= 0.1) {
      const q = where(id, u);
      if (len(p.x - q.x, p.z - q.z) > 0.25) return yawTo(q.x, q.z, p.x, p.z);
    }
    return fallback;
  };

  /* ---------- 1. 誰が何をするか ---------- */
  const actions: PlanAction[] = [];
  const holds: BallHold[] = [];
  const lifts: BallLift[] = [];
  const pins: BallPin[] = [];
  const flights: BallFlight[] = [];
  /** 競る人が、合わせる相手を見る時刻 */
  const looks: { id: string; who: string; at: number }[] = [];
  const free: FreeBall[] = [];
  /** 線の終わりから、そのまま飛んでいくボール（ゴールへ入った・枠を外れた）。飛ぶ速さが決まってから計算する */
  const loose: { at: number; until: number; goal: number; out: boolean }[] = [];
  /** 持って運ぶ区間（道すじは、全員の位置が決まってから作る） */
  const runs: { id: string; start: number; go: number; end: number; from: Vec2 | null; to: Vec2 | null; take: Take | null; rolled: Rolled | null }[] = [];
  /** ボールを足元に持っている間（守る側の構えと詰めに使う）。live = 相手が詰めてよくなる時刻（始めのキックを待っている間は、詰めない） */
  const keeping: { id: string; side: string; from: number; to: number; live: number }[] = [];
  /** キーパーへ向かうシュートと、その動作・ボールを上げる分 */
  const shotsSeen: { a: PlanAction; rise: BallLift | null; see: ShotSeen }[] = [];
  /** 最後のシュートの結末 */
  let finish: Finish | null = null;
  const takers = new Map<string, number>();
  const throwHold = new Map<PlanAction, BallHold>();
  /** 受ける人が、ボールの出る前にまわりを見る（出る時刻） */
  const checks = new Map<string, number[]>();

  /** 動作の、球に合う立ち所と時刻 */
  interface Seat {
    clip: string;
    zero: number;
    end: number;
    yaw: number;
    way: number;
    ax: number;
    az: number;
    onRun: boolean;
  }
  const seatOf = (clip: string, contact: number, ball: Vec2, yaw: number): Seat => {
    const c = clips.get(clip)!;
    const zero = contact - (c.meta.contact ?? c.dur * 0.5);
    const [bx, , bz] = c.meta.ball ?? [0, BALL_R, 0.3];
    return { clip, zero, end: zero + c.dur, yaw, way: yaw, ax: ball.x - (Math.cos(yaw) * bx + Math.sin(yaw) * bz), az: ball.z - (-Math.sin(yaw) * bx + Math.cos(yaw) * bz), onRun: false };
  };
  /** 蹴る人の、間が無いときの蹴り方（0 番は、もとの蹴り方）。rough = それぞれの、助走へ入るのに要る加速 / weak = 足の内側の小さな振りでは、球が速すぎる分 */
  const quick = new Map<PlanAction, { seats: Seat[]; n: number; rough: number[]; weak: number }>();

  const add = (
    actorId: string,
    name: string,
    contact: number,
    ball: Vec3 | null,
    yaw: number,
    priority: number,
    opt: { upper?: boolean; start?: number; seen?: number; sure?: boolean; at?: readonly number[] } = {}
  ): PlanAction | null => {
    const use = pickClip(clips, name);
    if (!use) return null;
    const c = clips.get(use)!;
    const hit = c.meta.contact ?? c.dur * 0.5;
    const zero = opt.start ?? contact - hit;
    let ax: number;
    let az: number;
    if (ball) {
      const [bx, , bz] = opt.at ?? c.meta.ball ?? [0, BALL_R, 0.3];
      ax = ball.x - (Math.cos(yaw) * bx + Math.sin(yaw) * bz);
      az = ball.z - (-Math.sin(yaw) * bx + Math.cos(yaw) * bz);
    } else {
      const p = where(actorId, contact);
      ax = p.x;
      az = p.z;
    }
    const a: PlanAction = {
      actorId,
      clip: use,
      contact,
      zero,
      end: zero + c.dur,
      ball,
      ax,
      az,
      yaw,
      hold: c.meta.kind === "hold",
      upper: !!opt.upper,
      priority,
      inStart: zero,
      legs: -Infinity,
      outStart: 0,
      outEnd: 0,
      approach: 0,
      taker: false,
      seen: opt.seen ?? -Infinity,
      sure: !!opt.sure,
      onRun: false,
      hook: null,
      reach: 1,
      miss: 0,
      turned: null,
      way: yaw,
    };
    actions.push(a);
    return a;
  };

  /** キーパーが止めたボールは、次に動くまで手の中に置く（動きは最後の姿のまま待つ） */
  const keepBall = (a: PlanAction, next: { start: number } | undefined) => {
    a.hold = true;
    // 次に蹴るときはその 1 秒前から、歩き出すときはその前に、足元へ下ろす
    const to = Math.min(next ? next.start - 1 : Infinity, leaveAt(a.actorId, a.contact));
    holds.push({ actorId: a.actorId, from: a.contact, to: Math.max(a.contact + 0.1, to), out: 0.5 });
  };

  /** いちばん近い人。遠さは盤面の %（2D の「だれが持つか」と同じ）か、実寸（m） */
  const nearest = (p: Vec2, t: number, skip?: string | null, side?: "own" | "opp", limitM?: number): string | null => {
    let best: string | null = null;
    let bestD = limitM ?? 8;
    const unit = limitM ? { x: 1, z: 1 } : sit.pct;
    for (const a of input.actors) {
      if (a.id === skip || (side && a.side !== side)) continue;
      const q = where(a.id, t);
      const d = len((q.x - p.x) / unit.x, (q.z - p.z) / unit.z);
      if (d < bestD) {
        bestD = d;
        best = a.id;
      }
    }
    return best;
  };
  /** キーパーが守るゴールの z */
  const goalOf = (a: PlanActor): number => (where(a.id, 0).z >= 0 ? sit.halfL : -sit.halfL);
  /** その人が守るゴールか（相手のキーパーがいる方ではない。いなければ、味方のキーパーがいる方） */
  const guards = (a: PlanActor, z: number): boolean => {
    const [foe, mate] = [false, true].map((own) => input.actors.find((o) => o.keeper && (o.side === a.side) === own));
    return foe ? goalOf(foe) !== z : !!mate && goalOf(mate) === z;
  };
  /** そのキーパーが、手を使ってよい所（自分のペナルティエリアの中）か */
  const inBox = (a: PlanActor, p: Vec2): boolean => Math.abs(p.x) <= sit.boxW && Math.abs(p.z - goalOf(a)) <= sit.boxD;

  /** 盤面が「この人へ」と決めて、いまボールを持っている人 */
  let owner: string | null = input.holder && actorById.has(input.holder) ? input.holder : null;

  /**
   * 蹴るのを wait 秒待つ人が、そこまで走ってきていたら、着いてから立ち止まらずに、そのぶんゆっくり走ってきて、
   * 走りの続きで蹴る。got = その前のボールを受けた時刻（それより前は変えない）。out = 蹴る向き
   */
  const slowInto = (id: string, at: number, wait: number, got: number, out: number, back?: boolean) => {
    // 走ってきた向きと逆へ蹴るときは、止まってから回り込んで蹴る。止まる時刻を遅らせる（止まったまま待つと、切り返しが切れて見える）
    let stop = at;
    if (back ?? Math.abs(wrap(out - headingAt(id, at, out))) > CROSS_MAX * DEG) {
      for (; stop > Math.max(got, at - 1.5); stop -= DT) {
        const q = where(id, stop);
        const o = where(id, stop - 0.05);
        if (len(q.x - o.x, q.z - o.z) > 0.004) break;
      }
      if (stop <= Math.max(got, at - 1.5)) return;
    }
    const p = where(id, stop);
    const near = where(id, stop - 0.4);
    if (len(p.x - near.x, p.z - near.z) < 0.15) return;
    let go = stop - 0.4;
    for (; go > 0; go -= 2 * DT) {
      const q = where(id, go);
      const o = where(id, go - 0.1);
      if (len(q.x - o.x, q.z - o.z) < 0.004) break;
    }
    const from = Math.max(0, go, got);
    // 走る時間が短すぎると、のろのろ歩くことになる。そのときは、着いてから待つ
    if (wait > (stop - from) * 1.5) return;
    const base = posOf.get(id)!;
    const k = (stop - from) / (stop + wait - from);
    posOf.set(id, (t, out) => base(t <= from || t >= at + wait ? t : t >= stop + wait ? stop : from + (t - from) * k, out));
  };

  /** t から 0.15 秒の間、止まっているか */
  const stands = (id: string, t: number): boolean => {
    const [p, q] = [where(id, t), where(id, t + 0.15)];
    return len(q.x - p.x, q.z - p.z) < 0.01;
  };

  /**
   * 蹴ってすぐ走り出す人が、受ける人が着くのを待って蹴るなら、その走りも、同じだけ遅らせる（遅らせた秒を返す）。
   * 次に動き出す・次の球を受けるのに間に合う分だけ。それが least に届かなければ、遅らせない（止めた直後に慌てて蹴ることになる）。
   * dry = 遅らせられる秒を見るだけで、まだ遅らせない
   */
  const putOff = (id: string, b: PlanBall, go: number, wait: number, least: number, dry = false): number => {
    let stop = go + 0.3;
    while (stop < total && !stands(id, stop)) stop += 2 * DT;
    // もう動き出さない人は、終わりより後まで走ってよい
    const goes = leaveAt(id, stop);
    let till = goes === Infinity ? total + PUT_OFF_OVER_S : Math.min(total, goes);
    for (const o of balls) if (o.start > b.start && o.toId === id) till = Math.min(till, o.start + Math.min(o.dur, o.flight ?? o.dur) - READY_S);
    const late = Math.min(wait, till - stop);
    if (late < Math.max(0.1, least - 1e-6)) return 0;
    if (dry) return late;
    const base = posOf.get(id)!;
    posOf.set(id, (t, out) => base(t < go + late ? Math.min(t, go) : t < stop + late ? t - late : t, out));
    total = Math.max(total, stop + late);
    return late;
  };

  /**
   * それでも球が by 秒早く着くなら、受ける人の走りを、同じだけ早める（free = 手が空いた時刻。それより前へは早めない）。
   * 着いたあとも続けて走る・運ぶ人は、そのぶんゆっくり進んで、もとの時刻に終える
   */
  const bringOn = (id: string, due: number, by: number, free: number): void => {
    let stop = due;
    while (stop > due - 0.6 && stands(id, stop - 0.15)) stop -= 2 * DT;
    if (stop <= due - 0.6) return;
    let go = stop - 0.15;
    while (go > 0 && !stands(id, go - 0.15)) go -= 2 * DT;
    let clear = go;
    while (clear > Math.max(0, free, go - by) && stands(id, clear - 0.15)) clear -= 2 * DT;
    let [soon, fin] = [Math.min(by, go - Math.max(clear, free)), stop];
    if (!stands(id, stop)) {
      while (fin < total && !stands(id, fin)) fin += 2 * DT;
      soon = Math.min(soon, (fin - stop) * (1 / BRING_SLOW - 1));
    }
    if (soon < 0.1) return;
    const base = posOf.get(id)!;
    const k = (fin - stop) / (fin - stop + soon);
    posOf.set(id, (t, out) => base(t < go - soon || t >= Math.max(fin, stop) ? t : t < stop - soon ? t + soon : stop + (t - stop + soon) * k, out));
  };

  /* 走る人が着くのに合わせて、蹴るのを待つ（蹴る人がすぐ走り出すときは、その走りも遅らせる。遅らせられなければ、その前に蹴る） */
  let kicks = owner;
  let got = 0;
  /** その人が、最後に球に触る時刻 */
  const touchedAt = new Map<string, number>();
  /** 球ごとの、蹴る人と、その人がその前の球を受けた時刻 */
  const byWhom: { from: string | null; got: number }[] = [];
  /** 蹴る（投げる）のを遅らせてよい時間。少し待てば、そのあとの走りも遅らせられるなら、それも足す */
  const spareOf = (from: string | null, b: PlanBall, most: number, least: number, dry = false): number => {
    const out = Math.abs(b.from.x) > sit.halfW - 1.5 ? 0.55 : 0.3;
    const go = from ? leaveAt(from, b.start) : Infinity;
    const wait = Math.min(most, Math.max(0, go - out - b.start));
    return from && most - wait > PUT_OFF_S ? wait + putOff(from, b, go, most - wait, least - wait, dry) : wait;
  };
  for (const [i, b] of balls.entries()) {
    for (const s of swapped[i]) [kicks, got] = [s.holder, s.at];
    const from = kicks ?? nearest(b.from, b.start);
    byWhom.push({ from, got });
    const spare = b.flight ? b.dur - b.flight : 0;
    if (spare > 0.05 && b.flight) {
      // 受けてそのまま打つシュートは、ほかの人が着くのを待たない（待つと、止めた直後に慌てて打つことになる）
      const direct = b.kind === "shot" && !b.set && got > 0 && b.start - got < 0.06;
      // 受けた人が止めてから蹴るなら、その間（TAKE_KICK_S）は残しておく。次の球が、あとで自分から待つ分は、その間に入る
      const next = balls[i + 1];
      const rest = next?.set && next.flight ? spareOf(b.toId && actorById.has(b.toId) ? b.toId : null, next, Math.max(0, next.dur - next.flight), 0, true) : 0;
      const room = next?.set ? next.start + rest - TAKE_KICK_S - b.start : Infinity;
      const wait = direct ? 0 : spareOf(from, b, clamp(room - b.flight, 0, spare), got > 0 && kicks ? TAKE_KICK_S - (b.start - got) : 0);
      if (from && wait > 0.05) slowInto(from, b.start, wait, got, yawTo(b.from.x, b.from.z, b.to.x, b.to.z), b.back);
      const due = b.start + b.dur;
      b.start += wait;
      b.dur = Math.min(b.dur - wait, clamp(room - wait, b.flight, b.flight * 1.3));
      const by = due - b.start - b.dur;
      if (by > PUT_OFF_S && b.toId && actorById.has(b.toId)) bringOn(b.toId, due, by, touchedAt.get(b.toId) ?? 0);
    }
    if (from) touchedAt.set(from, b.start + PUT_OFF_S);
    kicks = b.toId && actorById.has(b.toId) ? b.toId : null;
    got = b.start + b.dur;
    if (kicks) touchedAt.set(kicks, got);
  }
  // 着いた瞬間に頭や足で出す球が待つなら、その前の球を蹴る（投げる）のも待つ。待たせないと、着くのを遅らせるために、球がふわふわ飛ぶ。
  // 受けて短く運んでから出すなら、待たない（運ぶ時間まで待つと、描いた運びが消える）
  for (let i = balls.length - 2; i >= 0; i--) {
    const b = balls[i];
    const gap = balls[i + 1].start - b.start - b.dur;
    const high = b.trajectory === "lofted";
    if (gap < 0.03 || gap > ONE_TOUCH_S[high ? "head" : "foot"] + (i ? 0 : OPENER_S) || !b.flight || !b.toId || byWhom[i + 1].from !== b.toId || (high && actorById.get(b.toId)?.keeper)) continue;
    if (balls[i + 1].set || swapped[i + 1].length || len(balls[i + 1].from.x - b.to.x, balls[i + 1].from.z - b.to.z) > LEAVE_M) continue;
    const { from, got } = byWhom[i];
    const wait = spareOf(from, b, gap, 0);
    if (from && wait > 0.05) slowInto(from, b.start, wait, got, yawTo(b.from.x, b.from.z, b.to.x, b.to.z), b.back);
    const was = b.start;
    b.start += wait;
    if (wait < 0.05 || !from) continue;
    // 蹴られるのを見てから走り出す守る人も、同じだけ待つ
    for (const o of input.actors) {
      if (o.side === actorById.get(from)!.side || o.id === b.toId) continue;
      const go = leaveAt(o.id, was + 0.02);
      if (go > was + 0.1 && go < b.start + SEEN_S) putOff(o.id, b, go, b.start + SEEN_S - go, 0);
    }
  }
  // それでも、止めた直後に慌てて蹴る間が残った球は、着いた瞬間に出せる時刻まで早めて、そのぶんゆっくり飛ばす（着く時刻は変えない）
  for (let i = 1; i < balls.length; i++) {
    const [p, b] = [balls[i - 1], balls[i]];
    const gap = b.start - p.start - p.dur;
    if (gap <= ONE_TOUCH_S.foot || gap > HURRY_S || swapped[i].length || p.trajectory === "lofted" || !p.flight || !b.flight || byWhom[i].from !== p.toId || len(b.from.x - p.to.x, b.from.z - p.to.z) > LEAVE_M) continue;
    const early = gap - ONE_TOUCH_S.foot + 1e-3;
    b.start -= early;
    b.dur += early;
  }

  /* 離れた所から来て、始めに蹴る人は、蹴るまで、盤面で立っている所にいる（助走は、そこから。蹴ったあとは、ボールの所から続ける） */
  const starter = input.opener && balls.length && !owner && actorById.has(input.opener.id) ? input.opener : null;
  if (starter?.pos) {
    const [until, base, at] = [starter.pos, posOf.get(starter.id)!, balls[0].start - 2.5 * DT];
    posOf.set(starter.id, (t, out) => (t < at ? until : base)(t, out));
  }

  /* 壁：FK で、ボールとゴールの間に並んだ守備側（ほどける時刻は、1 本目を蹴る時刻から決める。上で待たせたあとの時刻で） */
  const wallIds = new Set<string>();
  /** 隣の人と肩を並べた人 */
  const packed = new Set<string>();
  const walls: MotionPlan["walls"] = [];
  /** 壁がほどける時刻と、盤面の置き場まで開く量（m）。蹴ってそのままゴールへ向かう球では、跳んで着くまで、ほどけない */
  const loosen = new Map<string, { at: number; dx: number; dz: number }>();
  const spot = input.ballRest ?? (balls.length ? ballPoint(balls[0], 0) : null);
  if (sit.kind === "fk" && spot) {
    // まだ何も描いていなくても、壁は並んで待つ
    const kickAt = balls.length ? balls[0].start : total;
    const from = spot;
    const taking = sit.takerSide ?? "own";
    // 守る側のキーパーがいるゴールへ向かう
    const guard = input.actors.find((a) => a.keeper && a.side !== taking);
    const gz = (guard ? where(guard.id, 0).z : from.z) >= 0 ? sit.halfL : -sit.halfL;
    const goalYaw = yawTo(from.x, from.z, 0, gz);
    const gap = sit.wallGap ?? 1.3;
    /** ゴールの真ん中へ向かう線から、どれだけ横か */
    const aside = (p: Vec2) => Math.abs(wrap(yawTo(from.x, from.z, p.x, p.z) - goalYaw));
    const cand = input.actors
      .filter((a) => a.side !== taking && !a.keeper)
      .map((a) => {
        const p = where(a.id, 0);
        return { id: a.id, p, far: len(p.x - from.x, p.z - from.z) };
      })
      .filter((a) => a.far > 4 && a.far < 12 && aside(a.p) < 35 * DEG);
    const first = balls[0];
    /** その人のすぐ横を、最初の球が抜ける時刻 */
    const passes = (p: Vec2): number => {
      for (let k = 1; k <= 40; k++) {
        const q = ballPoint(first, k / 40);
        if (len(q.x - p.x, q.z - p.z) < 0.9) return first.start + (first.dur * k) / 40;
      }
      return -Infinity;
    };
    /** 受けた人がそのまま運んで来て、この人から WALL_WAKE_M の所へ入る時刻 */
    const comes = (p: Vec2): number => {
      const [t0, end] = [first.start + first.dur, ballPoint(first, 1)];
      const far = (id: string) => len(where(id, t0).x - end.x, where(id, t0).z - end.z);
      const who = input.actors.filter((a) => a.side === taking).sort((a, o) => far(a.id) - far(o.id))[0];
      for (let t = t0; who && t < (balls[1]?.start ?? total); t += 0.05) {
        const q = where(who.id, t);
        if (len(q.x - p.x, q.z - p.z) < WALL_WAKE_M) return t;
      }
      return Infinity;
    };
    /** 短くつないだら、少しずつ遅れてほどける。頭の上やすぐ横を抜ける球では、跳んで着いてから。運ぶ人が来るなら、待たない */
    const loosenAt = (id: string, p: Vec2): number => {
      const late = WALL_LATE_S * hash(id, 50);
      // そのままゴールへ向かう球なら、跳んで着いたら、手を下ろして振り向く（人ごとに、少しずつ遅れて）
      if (first.kind === "shot" || first.toGoal) return Math.max(first.start + 0.3, passes(p)) + WALL_DOWN_S + 0.4 * late;
      const low = first.trajectory === "ground";
      return Math.min(Math.max(first.start + (low ? 0.3 : 1.2), passes(p) + (low ? 0.5 : 1.1)) + late, Math.max(first.start + 0.3, passes(p) + (low ? 0.2 : 0.36), comes(p) - 0.45) + 0.12 * hash(id, 52));
    };
    const left = new Set(cand);
    while (left.size) {
      // 隣どうしの間が gap までの人を、ひとまとまりにする
      const row = [left.values().next().value!];
      left.delete(row[0]);
      for (const a of row) {
        for (const o of left) {
          if (len(a.p.x - o.p.x, a.p.z - o.p.z) > gap) continue;
          left.delete(o);
          row.push(o);
        }
      }
      // ボールからの遠さがそろっている人たちが、壁。1 人だけでも、ゴールへの線の上に立っていれば壁
      const lines = row.map((o) => row.filter((a) => Math.abs(a.far - o.far) < 1.2));
      const all = lines.reduce((p, l) => (l.length > p.length ? l : p));
      for (const a of row) {
        if (!(all.length > 1 && all.includes(a)) && aside(a.p) >= 15 * DEG) continue;
        wallIds.add(a.id);
        const at = first && leaveAt(a.id, 0) === Infinity ? loosenAt(a.id, a.p) : Infinity;
        if (at < Infinity) loosen.set(a.id, { at, dx: 0, dz: 0 });
      }
      // 盤面では記号が大きいので、離して置いてある。3D では、肩の触れる間隔に詰めて、ボールに正対させる
      const line = all.filter((a) => leaveAt(a.id, 0) > kickAt);
      if (line.length < 2) continue;
      const cx = line.reduce((v, a) => v + a.p.x, 0) / line.length;
      const cz = line.reduce((v, a) => v + a.p.z, 0) / line.length;
      const d = len(cx - from.x, cz - from.z) || 1;
      const [nx, nz] = [(cz - from.z) / d, (from.x - cx) / d];
      line.sort((a, o) => (a.p.x - o.p.x) * nx + (a.p.z - o.p.z) * nz);
      const wall = { ids: line.map((a) => a.id), until: Infinity };
      walls.push(wall);
      line.forEach((a, k) => {
        packed.add(a.id);
        const at = (k - (line.length - 1) / 2) * WALL_STEP_M;
        const [dx, dz] = [cx + nx * at - a.p.x, cz + nz * at - a.p.z];
        const base = posOf.get(a.id)!;
        const go = leaveAt(a.id, 0);
        const off = loosen.get(a.id);
        if (off) [off.dx, off.dz] = [-dx, -dz];
        wall.until = Math.min(wall.until, Math.max(go, kickAt + 0.9), off?.at ?? Infinity);
        // 盤面で動き出すときに、盤面の道すじへ戻る
        posOf.set(a.id, (t, out) => {
          base(t, out);
          const w = 1 - smooth((t - Math.max(go, kickAt + 0.9)) / Math.max(0.9, len(dx, dz) / 2));
          out.x += dx * w;
          out.z += dz * w;
        });
      });
    }
  }

  const first: Vec2 = input.ballRest ?? (balls.length ? balls[0].from : { x: 0, z: 0 });
  /** 飛んでいない間にボールがある所と、そこへ来た時刻 */
  let rest: Vec2 | null = owner ? null : { x: first.x, z: first.z };
  /** 止めた足が、いまの球を転がした時刻・所・向き */
  let rolled: Rolled | null = null;
  let since = 0;
  /** 持った人がボールに触れた時刻（頭で落としたボールは、since より前） */
  let touched = 0;
  /** 走りながら受けたなら、そのボール */
  let take: Take | null = null;
  /** 持っている人が t に蹴り出す（運び終わる）所 */
  const feetAt = (id: string, t: number, fallback: number): Vec2 => {
    const p = where(id, t);
    const h = headingAt(id, t, fallback);
    return { x: p.x + Math.sin(h) * 0.55, z: p.z + Math.cos(h) * 0.55 };
  };
  /** 蹴り方の名前（足を付ける前） */
  const kickOf = (b: PlanBall, dist: number): string =>
    b.kind === "shot" ? "shot" : b.trajectory === "lofted" ? (dist < CHIP.m || dist / b.dur < CHIP.mps ? "chip" : "kick") : dist / b.dur > PUSH.mps || dist >= (b.trajectory === "ground" ? PUSH.ground : PUSH.m) ? "kick" : "pass";
  /** 球のそばにある、コーナーの旗の竿 */
  const poleBy = (p: Vec2): Vec2 | null =>
    Math.abs(p.x) > sit.halfW - POLE_NEAR_M && Math.abs(p.z) > sit.halfL - POLE_NEAR_M ? { x: Math.sign(p.x) * sit.halfW, z: Math.sign(p.z) * sit.halfL } : null;
  /** 旗のそばから蹴る人の、蹴る足と、体の向きのずらし方（rad）。助走の道が旗に当たらない組のうち、いつもの足・まっすぐに近い物 */
  const roundPole = (pole: Vec2, name: string, foot: string, from: Vec2, out: number): [string, number] => {
    let best = Infinity;
    let pick: [string, number] = [foot, 0];
    const at = [0, 0, 0];
    for (const f of [foot, foot === "r" ? "l" : "r"]) {
      const c = clips.get(pickClip(clips, `${name}_${f}`) ?? "");
      const by = c?.meta.ball;
      if (!c?.root || !by) continue;
      const hit = c.meta.contact ?? 0;
      const more = runUpOf(c, hit);
      for (const turn of [0, -8, 8, -15, 15, -KICK_SLACK, KICK_SLACK]) {
        const [sin, cos] = [Math.sin(out + turn * DEG), Math.cos(out + turn * DEG)];
        for (const g of [1, 0.62, 0.45, 0.3]) {
          let lack = 0;
          for (let i = 0; i < more.length / 2; i += 3) {
            rootAt(c, hit - i * DT, at);
            const lx = at[0] - (g - 1) * more[i * 2] - by[0];
            const lz = at[1] - (g - 1) * more[i * 2 + 1] - by[2];
            if (len(lx, lz) > POLE_RUN_M) break;
            lack = Math.max(lack, poleLack(pole, from.x + cos * lx + sin * lz, from.z - sin * lx + cos * lz));
          }
          const cost = lack * 6 + Math.abs(turn) / 60 + (f === foot ? 0 : 0.3) + (1 - g) * 0.3;
          if (cost < best - 1e-9) [best, pick] = [cost, [f, turn * DEG]];
        }
      }
    }
    return pick;
  };
  /** 走ってきた向きと逆へ蹴る人の、蹴る足・体の向き・蹴る所。走り終わった所から、そのまま助走に入れるように決める */
  const hookOf = (id: string, b: PlanBall): { foot: string; yaw: number; spot: Vec2 } | null => {
    const p = where(id, b.start);
    const end = ballPoint(b, 1);
    const out = yawTo(p.x, p.z, end.x, end.z);
    const turn = wrap(out - headingAt(id, b.start, out + Math.PI));
    if (!b.back || Math.abs(turn) < 90 * DEG) return null;
    // 左へ回る人は右足で。助走の向きのぶん、回る角度が小さくて済む
    const foot = turn > 0 ? "r" : "l";
    const use = pickClip(clips, `${kickOf(b, len(end.x - p.x, end.z - p.z))}_${foot}`);
    // すくう小さな振りでも、ボールの戻し方は、大きな振りのときと同じ（回る体の横を通す）
    const c = use ? clips.get(use.replace("chip", "kick")) ?? clips.get(use)! : null;
    const by = c?.meta.ball;
    if (!c || !by) return null;
    const yaw = out + HOOK_LEAN * DEG * Math.sign(turn);
    const from = [0, 0, 0];
    rootAt(c, (c.meta.contact ?? 0) - HOOK_IN_S, from);
    const k = Math.min(1, HOOK_M / Math.max(0.1, len(by[0] - from[0], by[2] - from[1])));
    const [x, z] = [(by[0] - from[0]) * k, (by[2] - from[1]) * k];
    return { foot, yaw, spot: { x: p.x + Math.cos(yaw) * x + Math.sin(yaw) * z, z: p.z - Math.sin(yaw) * x + Math.cos(yaw) * z } };
  };
  /** 持っている間（since 〜 until）のボールの場所。次に蹴る所を返す。spot = 蹴る所が決まっているとき */
  const possess = (until: number, aim: Vec2 | null, spot?: Vec2): Vec2 | null => {
    if (!owner) return rest;
    const id = owner;
    const p = where(id, touched);
    const front = aim ? yawTo(p.x, p.z, aim.x, aim.z) : actorById.get(id)!.yaw;
    const go = leaveAt(id, touched);
    if (!actorById.get(id)!.keeper) keeping.push({ id, side: actorById.get(id)!.side, from: touched, to: until, live: rest ? touched : Math.min(until, Math.max(go - 0.25, since)) });
    const fin = Math.min(until, total);
    const moves = [0.25, 0.5, 0.75, 1].some((k) => {
      const q = where(id, go + (fin - go) * k);
      return len(q.x - p.x, q.z - p.z) > CARRY_M;
    });
    if (go < fin && since < until && moves) {
      const to = until < Infinity ? spot ?? feetAt(id, until, front) : null;
      runs.push({ id, start: rest ? since : -Infinity, go: Math.max(go - 0.25, since), end: until, from: rest, to, take, rolled });
      return to;
    }
    if (rest) return rest;
    const at = { x: p.x + Math.sin(front) * 0.45, z: p.z + Math.cos(front) * 0.45 };
    pins.push({ start: -Infinity, end: until, x: at.x, z: at.z, fx: at.x, fz: at.z, roll: 0 });
    return at;
  };
  /** ここから、置いてある別のボール。それまでの球は、持っている人の足元か、止まった所まで */
  const swap = (s: BallSwap, until: number) => {
    possess(s.at, null);
    for (const h of holds) h.to = Math.min(h.to, Math.max(h.from + 0.1, s.at - (h.out ?? 0)));
    owner = s.holder && actorById.has(s.holder) ? s.holder : null;
    rest = { x: s.x, z: s.z };
    since = touched = s.at;
    [take, rolled] = [null, null];
    pins.push({ start: s.at, end: until, x: s.x, z: s.z, fx: s.x, fz: s.z, roll: 0 });
  };
  /** 浮き球をそのまま頭で打つボールと、打つ人（蹴る動きは付けない） */
  const headed = new Map<number, string>();

  balls.forEach((b, i) => {
    swapped[i].forEach((s, k) => swap(s, swapped[i][k + 1]?.at ?? b.start));
    /* 蹴り出す所：盤面の線の始まりではなく、いまボールがある所 */
    const line = ballPoint(b, 0);
    const hook = owner && b.kind !== "dribble" && !headed.has(i) ? hookOf(owner, b) : null;
    const spot = possess(b.start, ballPoint(b, 1), hook?.spot);
    // だれも持っていないボールは、遠くから描かれた線には合わせない（盤面でもそこへ移る）
    if (spot && (owner || len(spot.x - line.x, spot.z - line.z) < 4)) {
      shiftOf.set(b, { x: spot.x - line.x, z: spot.z - line.z });
    }
    const isThrow = thrown.has(b);
    const thrower = isThrow ? clips.get(pickClip(clips, "throw_in") ?? "")?.meta.ball : undefined;
    if (thrower) {
      // つま先が線に掛かる所まで、体ごと外へ下がって投げる。球は、飛ぶ間に、描いた道へ戻る
      const [p, q] = [ballPoint(b, 0), ballPoint(b, 0.05)];
      const yaw = yawTo(p.x, p.z, q.x, q.z);
      const side = Math.sign(p.x);
      const inner = Math.max(...THROW_TOES.map(([l, f]) => sit.halfW - side * (p.x + Math.cos(yaw) * (l - thrower[0]) + Math.sin(yaw) * (f - thrower[2]))));
      const old = shiftOf.get(b) ?? { x: 0, z: 0 };
      // つま先が 1.5m より中に入る球は、線から投げる球ではないので、動かさない
      if (inner < 1.5) shiftOf.set(b, { x: old.x + side * (inner - THROW_LINE_M), z: old.z });
    }
    const swapTo = (i + 1 < balls.length ? swapped[i + 1] : swapsAt(balls.length))[0] as BallSwap | undefined;
    const next = swapTo ? undefined : balls[i + 1];
    /** この球が、着いたあともある所までの時刻 */
    const until = swapTo?.at ?? next?.start ?? Infinity;
    // 着く前に次が始まるときは、そこまでで次に渡す
    const reach1 = next ? clamp((next.start - b.start) / b.dur, 0, 1) : 1;
    const lands = b.start + b.dur * reach1;
    const from = ballPoint(b, 0);
    const near = ballPoint(b, 0.05);
    const end = ballPoint(b, reach1);
    const dist = len(end.x - from.x, end.z - from.z);
    const outYaw = dist > 0.05 ? yawTo(from.x, from.z, near.x, near.z) : 0;
    const seen = b.start - 0.15;
    /** 決まった受け手は、蹴る前から分かって動く（1 本目は、助走を見てから） */
    const expect = b.start - (i ? EXPECT_S : 0.6);
    const taker = i === 0 && !!sit.takerSide && !owner;
    const kicker =
      headed.has(i) || b.kind === "dribble"
        ? null
        : // 置いてあるボールの 1 本目は蹴る側から（配置のキッカーは助走の分だけ後ろにいる）
          owner ?? (taker ? starter?.id ?? nearest(from, b.start - 0.05, b.toId, sit.takerSide, TAKER_RANGE_M) : nearest(from, b.start - 0.05, b.toId));
    if (kicker) {
      takers.set(kicker, Math.min(takers.get(kicker) ?? Infinity, b.start));
      // 前のボールがこの人へ来ると分かってから、蹴る所へ寄る
      const known = !owner || !i ? -Infinity : swapped[i].length ? since : take ? Math.max(since, Math.min(since + 0.3, b.start - SNAP_S)) : balls[i - 1].start - (i > 1 ? EXPECT_S : 0.6);
      if (isThrow) {
        const use = pickClip(clips, "throw_in");
        const by = (use && clips.get(use)!.meta.ball?.[1]) || 2.0;
        const a = add(kicker, "throw_in", b.start, { x: from.x, y: by, z: from.z }, outYaw, 4);
        if (a) {
          a.taker = taker;
          const h: BallHold = { actorId: kicker, from: a.zero, to: b.start, out: THROW_LEAVE_S };
          holds.push(h);
          throwHold.set(a, h);
          lifts.push({ type: "fall", start: b.start, dur: b.dur, height: Math.max(0, by - from.y) });
        }
      } else {
        const base = kickOf(b, dist);
        const p = where(kicker, b.start - 0.05);
        const back = where(kicker, b.start - 0.85);
        let name = base;
        let foot = "r";
        let onRun = false;
        let lean = 0;
        /** どちらの足でも蹴れる（走る向きと蹴る向きが近い・止まっている） */
        let either = true;
        if (hook) {
          either = false;
          foot = hook.foot;
          lean = wrap(hook.yaw - outYaw);
        } else if (len(p.x - back.x, p.z - back.z) > 0.8) {
          // 走ってきた：走る向きの左へ出すなら右足、右へ出すなら左足（まっすぐなら右足）。横へ大きく変えるときは、走りながらのクロス
          const turn = wrap(outYaw - headingAt(kicker, b.start - 0.05, outYaw)) / DEG;
          onRun = b.back === undefined ? Math.abs(turn) < CROSS_MAX : !b.back;
          if (turn < -12 && onRun) foot = "l";
          either = Math.abs(turn) < EITHER_FOOT;
          if (onRun) {
            const off = Math.abs(turn);
            if (Math.abs(off - KICK_TURN.cross) + 8 < Math.abs(off - KICK_TURN[base])) name = "cross";
            // 走ってきた向きに、体の向きを少し残す（回り込みを小さくする）
            lean = -clamp((off - KICK_TURN[name]) * 0.5, -KICK_SLACK, KICK_SLACK) * (foot === "r" ? 1 : -1) * DEG;
          }
        } else {
          // 止まっている：右足が基本。ボールが体の真左にあるときだけ左足
          const dx = from.x - p.x;
          const dz = from.z - p.z;
          const lx = Math.cos(outYaw) * dx - Math.sin(outYaw) * dz;
          const lz = Math.sin(outYaw) * dx + Math.cos(outYaw) * dz;
          if (lx > 0.6 && lx > Math.abs(lz) * 1.5) foot = "l";
          const pole = poleBy(from);
          if (pole) [foot, lean] = roundPole(pole, name, foot, from, outYaw);
        }
        // 来た球を止めずに蹴るとき、球の通り道に軸足が立つ側なら、反対の足で蹴る
        const came = i > 0 && kicker === owner && b.start - touched < 0.35 ? balls[i - 1] : null;
        if (either && came && came.kind !== "dribble") {
          const [o, q] = [ballPoint(came, 0.9), ballPoint(came, 1)];
          const yaw = outYaw + lean;
          const side = (Math.cos(yaw) * (o.x - q.x) - Math.sin(yaw) * (o.z - q.z)) * (foot === "r" ? 1 : -1);
          const ahead = Math.sin(yaw) * (o.x - q.x) + Math.cos(yaw) * (o.z - q.z);
          if (side > 0 && ahead < side * 1.1 && ahead > side * -1.5) {
            foot = foot === "r" ? "l" : "r";
            lean = -lean;
          }
        }
        if (name === "pass" && came && came.kind !== "dribble") {
          const [o, q] = [ballPoint(came, 0.9), ballPoint(came, 1)];
          const line = wrap(yawTo(o.x, o.z, q.x, q.z) - outYaw);
          const open = (foot === "r" ? 1 : -1) * FROM_BEHIND.turn * DEG;
          if (Math.abs(line - lean) < FROM_BEHIND.turn * DEG && len(q.x - o.x, q.z - o.z) > FROM_BEHIND.mps * 0.1 * came.dur) lean = line + (Math.abs(line + open) < FROM_BEHIND.most * DEG ? open : -open);
        }
        const a = add(kicker, `${name}_${foot}`, b.start, from, outYaw + lean, 4, { seen: known, sure: kicker === owner });
        if (a) {
          a.taker = taker;
          a.onRun = onRun;
          if (hook) a.hook = { at: a.contact - HOOK_TURN_S, side: hook.foot === "r" ? 1 : -1 };
          else if (!taker) {
            const { clip, zero, end, yaw, way, ax, az } = a;
            const small = b.trajectory === "lofted" ? "chip" : "pass";
            const near = new Set([base, small].flatMap((c) => ["r", "l"].map((f) => pickClip(clips, `${c}_${f}`))));
            const weak = small === "pass" ? Math.max(0, dist / b.dur - WEAK_MPS) * WEAK_LESS : 0;
            quick.set(a, { seats: [{ clip, zero, end, yaw, way, ax, az, onRun }, ...[...near].filter((c): c is string => !!c && c !== clip).map((c) => seatOf(c, b.start, from, outYaw))], n: 0, rough: [], weak });
          }
        }
      }
      // いちばん狙っている受け手は、蹴る前に手を上げて呼ぶ
      if (i === 0 && sit.kind !== "open") {
        const want = b.toId ?? nearest(end, b.start, kicker);
        const me = actorById.get(kicker);
        const to = want ? actorById.get(want) : undefined;
        if (to && me && to.side === me.side && !to.keeper && want !== kicker) {
          const use = pickClip(clips, "call");
          if (use) {
            // 蹴る前に走り出す人は、走り出すまでに腕を下ろし終える
            const done = Math.min(b.start - 0.15, leaveAt(to.id, 0) + 0.2);
            add(to.id, "call", done, null, 0, 1, { upper: true, start: done - clips.get(use)!.dur });
          }
        }
      }
    }

    /* 受ける・競る・止める */
    /** ゴールへ向かうボール */
    const shot = b.kind === "shot" || !!b.toGoal;
    const shooter = kicker ?? headed.get(i) ?? null;
    const shooterSide = shooter ? actorById.get(shooter)?.side : undefined;
    const atGoal = (gz: number) => Math.abs(end.z - gz) < 4 && Math.abs(end.x) < sit.goalW / 2 + 2;
    let savedBy: string | null = null;
    let caught: { x: number; z: number; at: number } | null = null;
    const shotUp = SHOT_UP[b.trajectory];
    /** このシュートを見ているキーパー */
    let facing: PlanAction | null = null;
    if (shot) {
      const gk = input.actors.find((a) => {
        if (!a.keeper || a.side === shooterSide || !atGoal(goalOf(a))) return false;
        // 蹴る所より前に出ているキーパーは、もう抜かれている
        const p = where(a.id, b.start);
        return (from.x - p.x) * (end.x - from.x) + (from.z - p.z) * (end.z - from.z) < -0.4 * dist;
      });
      if (gk) {
        const kp = where(gk.id, b.start);
        const dx = end.x - from.x;
        const dz = end.z - from.z;
        const l = len(dx, dz) || 1;
        const yaw = Math.atan2(-dx, -dz);
        /** ボールが、キーパーの ahead（m）前を通る時刻（時間の割合） */
        const passAt = (ahead: number): number => {
          for (let k = 1; k <= 200; k++) {
            const q = ballPoint(b, k / 200);
            if ((q.x - kp.x) * dx + (q.z - kp.z) * dz >= -ahead * l) return k / 200;
          }
          return 1;
        };
        let u = passAt(0.4);
        const at = ballPoint(b, u);
        const side = Math.cos(yaw) * (at.x - kp.x) - Math.sin(yaw) * (at.z - kp.z);
        const far = Math.abs(side);
        const dive = far > CATCH_M;
        // 頭で打った球は、まだ落ちきっていない
        const fall = lifts.find((l) => l.type === "fall" && l.start === b.start);
        const y = fall ? BALL_R + fall.height * (1 - u) + (G / 2) * b.dur ** 2 * u * (1 - u) : at.y;
        // 遠くて間があれば跳ぶ。近い・間が無ければ、その場で倒れ込む
        const big = far > DIVE_FROM_M && b.dur * u > REACT_S + DIVE_TIME_S;
        const hand = side > 0 ? "l" : "r";
        const name = !dive
          ? b.trajectory === "ground" || (fall && y < 0.7)
            ? "gk_scoop"
            : y > 1.75
              ? "gk_catch"
              : "gk_chest"
          : `gk_${!big ? "fall" : b.trajectory === "ground" ? "low" : "dive"}_${hand}`;
        const meta = clips.get(pickClip(clips, name) ?? "")?.meta;
        u = passAt(meta?.ball?.[2] ?? 0.4);
        const q = ballPoint(b, u);
        const touch = b.start + b.dur * u;
        // 跳ぶ側へ動くのは、打たれたのを見てから。間に合わなければ、そのぶん遅れて跳ぶ
        const go = SAVE_GO_S[name.slice(0, -2)] ?? 0;
        const late = dive ? clamp(b.start + REACT_S + ((meta?.contact ?? 0) - go) - touch, 0, SAVE_LATE_S) : 0;
        const a = add(gk.id, name, touch + late, q, yaw, 5, { seen: b.start + REACT_S });
        if (a) {
          facing = a;
          savedBy = gk.id;
          const by = clips.get(a.clip)!.meta.ball?.[1];
          if (dive) {
            // 横っ跳びは届かない（盤面ではゴールへ入る）。指先の少し先を通す
            a.miss = DIVE_SHORT_M;
            a.seen = Math.max(a.seen, a.zero + go - 0.06);
          }
          if (!dive) {
            caught = { x: q.x, z: q.z, at: a.contact };
            keepBall(a, next ?? (swapTo && { start: swapTo.at }));
            // 手の高さへ届くように、ボールの道すじを上げ下げする（重力で落ちる分は、捕る時刻までの山として airY が足す）
            if (by !== undefined) lifts.push({ type: "rise", start: b.start, dur: b.dur * u, height: by - q.y - (fall ? fall.height * (1 - u) : 0) });
          }
        }
      }
    }

    // 浮き球は、盤面の落ちる所で頭の高さになるようにボールの高さを足す（lifts）
    const aerial = b.trajectory === "lofted";
    let receiver: string | null = null;
    if (!savedBy && (!shot || aerial)) {
      const rivals = shot && shooterSide ? (shooterSide === "own" ? "opp" : "own") : undefined;
      receiver = b.toId && actorById.has(b.toId) && b.toId !== kicker ? b.toId : nearest(end, lands, kicker, rivals);
    }
    const sure = !!receiver && receiver === b.toId;
    if (sure) checks.set(receiver!, [...(checks.get(receiver!) ?? []), b.start]);
    const nextBy =
      !next || next.kind === "dribble" ? null : sure ? receiver : nearest(ballPoint(next, 0), next.start - 0.05);
    const oneTouch = !!next && !!receiver && nextBy === receiver && next.start - lands <= ONE_TOUCH_S[aerial && !next.set && !actorById.get(receiver)!.keeper ? "head" : "foot"];
    // すぐ蹴り返すときは、足や頭に着く瞬間が次の始まりになるように、ボールを少しゆっくり運ぶ
    const arrive = oneTouch ? next.start : lands;
    const flight: BallFlight = {
      index: b.index,
      start: b.start,
      end: arrive,
      reach: reach1,
      at: (u, out) => flyTo(b, u, out),
      // 手や頭から出た球は、転がす線でも、落ちるまでは飛んでいる
      air: b.trajectory !== "ground" || lifts.some((l) => l.type === "fall" && l.start === b.start),
      till: caught ? caught.at - b.start : undefined,
    };
    flights.push(flight);

    const before = ballPoint(b, Math.max(0, reach1 - 0.04));
    const inYaw = yawTo(end.x, end.z, before.x, before.z);
    /** 着くときの速さ */
    const inSpeed = len(end.x - before.x, end.z - before.z) / Math.max(DT, Math.min(reach1, 0.04) * b.dur);
    const inX = -Math.sin(inYaw);
    const inZ = -Math.cos(inYaw);
    const gz = end.z >= 0 ? sit.halfL : -sit.halfL;
    /** 着いた所から (dx, dz) へ far だけ進んだ所。ピッチの外へは出さない */
    const beyond = (dx: number, dz: number, far: number): Vec2 => {
      let k = far;
      const room = (v: number, d: number, half: number) => (Math.abs(d) < 1e-3 ? Infinity : Math.max(0, (half - v * Math.sign(d)) / Math.abs(d)));
      k = Math.min(k, room(end.x, dx, sit.halfW - 0.5), room(end.z, dz, sit.halfL - 0.6));
      return { x: end.x + dx * k, z: end.z + dz * k };
    };

    const r = receiver ? actorById.get(receiver)! : null;
    const rival = !!r && shooterSide !== undefined && r.side !== shooterSide;
    const distTo = (t: number, q: Vec2) => {
      const p = where(receiver!, t);
      return len(p.x - q.x, p.z - q.z);
    };
    /** 蹴られてから t までに、走って届く距離。もう速く走っている人は、それより速くは、あまり走れない */
    const legs = (t: number): number => {
      const [p, q] = [where(receiver!, t - 0.1), where(receiver!, t)];
      return 0.6 + clamp(RUN_TOP_MPS - len(q.x - p.x, q.z - p.z) / 0.1, 0, RUN_MPS) * Math.max(0, t - b.start - 0.15);
    };
    /** 着いた瞬間に触れられる人か */
    const ready = !!r && distTo(arrive, end) <= (sure ? legs(arrive) : aerial ? Math.min(MAX_OFFSET_M, legs(arrive)) : 0.8);
    /** 受けたあとも、この人がボールを持つ（自分で蹴る・運ぶ） */
    const keeps = sure && (nextBy === receiver || leaveAt(receiver!, arrive) < Math.min(until, total));
    /** キーパーは手で捕る。味方が足で出した球・投げ入れた球と、エリアの外では、手で触れない決まりなので、足で止める（頭で返した球は、捕ってよい） */
    const hands = !!r?.keeper && !oneTouch && (rival || headed.has(i)) && inBox(r, end);
    /** 頭（キーパーは手）で合わせる：そのまま蹴り返すとき・はね返すとき・ゴール前の最後のボール */
    const high =
      !!r &&
      aerial &&
      ready &&
      distTo(arrive, end) <= legs(arrive - 0.3) &&
      (hands || (oneTouch && !next.set) || (!keeps && (rival || (!next && len(end.x, end.z - gz) < HEAD_RANGE_M && !guards(r, gz)))));

    // ゴールへのボールに触れるのは、頭で届く相手だけ。ほかは、そのままゴールへ入る（枠を外れる）
    if (shot && !high) receiver = null;

    /* 着いたあとのボールの場所（既定は、着いた所に残る） */
    let stay: Vec2 = caught ?? { x: end.x, z: end.z };
    let stayRoll = 0;
    const missed = shot && !caught && Math.abs(end.z - gz) < 1.5;
    const rise: BallLift | null = missed && !receiver && shotUp > 0 ? { type: "rise", start: b.start, dur: arrive - b.start, height: shotUp } : null;
    if (rise) lifts.push(rise);
    if (facing) shotsSeen.push({ a: facing, rise, see: { t: b.start, fx: from.x, fz: from.z, tx: end.x, tz: end.z, goal: !caught, fly: arrive - b.start, fixed: !rise, set: setTime(b.start, arrive - b.start) } });
    if (missed && Math.abs(end.x) < sit.goalW / 2 - BALL_R) {
      // ゴールに入ったボールは、網の手前で止まる（盤面では線の上で止まる）
      const depth = Math.max(0.6, (sit.netDepth ?? 1.7) - 0.4);
      const run = Math.abs(end.z - from.z) > 1 ? (end.x - from.x) / Math.abs(end.z - from.z) : 0;
      const side = sit.goalW / 2 - 0.3;
      stay = { x: clamp(end.x + clamp(run, -1, 1) * depth, -side, side), z: gz + Math.sign(gz) * depth };
      stayRoll = clamp((2 * depth) / Math.max(1, inSpeed), 0.12, NET_ROLL_S);
      if (!receiver) loose.push({ at: arrive, until, goal: gz, out: false });
    } else if (missed && !receiver) {
      // 枠を外れたボールは、線の外へ抜ける
      stay = { x: end.x + inX * 3, z: end.z + inZ * 3 };
      stayRoll = 0.6;
      loose.push({ at: arrive, until, goal: gz, out: true });
    } else if (!caught && !ready && !oneTouch && reach1 === 1) {
      // 受ける人がいないボール：転がって止まる。浮き球は、弾んで少し先で止まる
      const room = until - arrive;
      if (!aerial) rolling.add(b);
      else if (room > 0.4) {
        stayRoll = Math.min(1.7, room - 0.05);
        stay = beyond(inX, inZ, next ? Math.min(1.5, stayRoll * 2) : 4);
        lifts.push({ type: "bounce", start: arrive, dur: stayRoll, height: end.y });
      }
    }

    let contactTime = arrive;
    let away = false;
    let set: { from: Vec2; to: Vec2; dur: number; foot: 0 | 1 } | null = null;
    // 受けてそのまま走る人は、止まらずに、走りながら触る（味方の球を受けて運ぶキーパーも）
    const p0 = receiver ? where(receiver, arrive - 0.06) : end;
    const p1 = receiver ? where(receiver, arrive + 0.06) : end;
    const flows = !!r && sure && ready && !high && !oneTouch && keeps && !hands && len(p1.x - p0.x, p1.z - p0.z) / 0.12 > TAKE_MPS && leaveAt(r.id, arrive) < arrive + 0.1;
    if (receiver && r && !flows) {
      if (high) {
        let name = hands ? "gk_catch" : "header";
        let yaw = inYaw;
        /** ボールの出ていく向き */
        let out = inYaw;
        let hit: ReturnType<typeof headerAt> = null;
        if (!hands) {
          // 高さは、頭の高さ（2.1m）へ届いて、そこから出ていくと見て、速さを出す
          const flat = inSpeed;
          const vin = { x: inX * flat, y: (end.y - before.y) / Math.max(DT, Math.min(reach1, 0.04) * b.dur) + (2 * (2.1 - end.y)) / (arrive - b.start), z: inZ * flat };
          let speed = rival ? 10 : 11;
          let vy = rival ? 2.4 : -1.2;
          /** 味方の足元へ、勢いを殺して落とす */
          let soft = false;
          const pass = oneTouch && next.kind !== "shot" && !next.toGoal;
          if (oneTouch) {
            const n = ballPoint(next, 0.3);
            const m = ballPoint(next, 1);
            out = yawTo(end.x, end.z, n.x, n.z);
            speed = (len(m.x - end.x, m.z - end.z) * (1 + SLOWING[next.trajectory])) / next.dur;
            atOf.get(next)!(0.5, tmp3);
            soft = pass && (speed < SOFT_HEAD_MPS || next.trajectory === "lofted");
            vy = (next.trajectory === "lofted" ? 4 * (tmp3.y - BALL_R) : (G / 2) * next.dur ** 2) / next.dur - 2 / next.dur;
          } else {
            const toGoal = yawTo(end.x, end.z, 0, gz);
            // はね返す向きは、来た方から大きくは変えられない。落ちて弾む先に人が立っていれば、いちばん近い空いた向きへ
            const want = inYaw + clamp(wrap((rival ? toGoal + Math.PI : toGoal) - inYaw), -105 * DEG, 105 * DEG);
            const clear = (yaw: number): boolean =>
              input.actors.every((a) => {
                if (a.id === receiver) return true;
                const p = where(a.id, arrive + 0.8);
                const [dx, dz] = [p.x - end.x, p.z - end.z];
                const on = dx * Math.sin(yaw) + dz * Math.cos(yaw);
                return on < 1.5 || on > 7.6 || Math.abs(dx * Math.cos(yaw) - dz * Math.sin(yaw)) > HEAD_CLEAR_M;
              });
            out = want + (HEAD_TURNS.find((k) => (rival || Math.abs(k) < 25) && clear(want + k * DEG)) ?? 0) * DEG;
          }
          // 着く少し前に止まる線でも、直前まで走ってきたなら、走りの勢いで跳ぶ
          const q = where(receiver, arrive - 0.04);
          const p = [0.16, 0.4, 0.75].map((s) => where(receiver, arrive - s));
          const speeds = [0.12, 0.36, 0.71].map((s, k) => len(q.x - p[k].x, q.z - p[k].z) / s);
          const k = speeds.findIndex((v) => v > HEAD_RUN_MPS);
          const run = k < 0 ? null : yawTo(p[k].x, p[k].z, q.x, q.z);
          hit = headerAt(clips, pass, soft, hash(receiver, 31) < 0.5, vin, { x: Math.sin(out) * speed, y: vy, z: Math.cos(out) * speed }, inYaw, run);
          if (hit) {
            name = hit.clip;
            yaw = hit.body;
          } else yaw = inYaw + clamp(wrap(out - inYaw), -75 * DEG, 75 * DEG);
        }
        const use = pickClip(clips, name);
        const by = hit?.at.y ?? ((use && clips.get(use)!.meta.ball?.[1]) || 2.0);
        const a = add(receiver, name, arrive, { x: end.x, y: by, z: end.z }, yaw, 3, { seen: sure ? expect : seen, sure, at: hit ? [hit.at.x, hit.at.y, hit.at.z] : undefined });
        if (a) {
          a.onRun = a.clip.startsWith("header_run");
          if (!hands) a.goes = out;
          if (hit) {
            a.turned = { yaw: hit.yaw, tip: hit.tip, sweep: hit.sweep };
            a.way = hit.way;
          }
          const height = Math.max(0, by - end.y);
          lifts.push({ type: "rise", start: b.start, dur: arrive - b.start, height });
          if (hands) keepBall(a, next ?? (swapTo && { start: swapTo.at }));
          else if (oneTouch) {
            headed.set(i + 1, receiver);
            lifts.push({ type: "fall", start: next.start, dur: next.dur, height });
          } else {
            // 頭に当てたボールは、合わせた向きへ落ちて弾む
            if (!hit) out = yaw;
            stay = beyond(Math.sin(out), Math.cos(out), rival ? 7 : 5.5);
            stayRoll = Math.min(clamp(len(stay.x - end.x, stay.z - end.z) * 0.3, 0.7, 2), Math.max(0.3, until - arrive - 0.05));
            away = true;
            lifts.push({ type: "drop", start: arrive, dur: until - arrive, height });
            // 止まるまでの間があれば、重力と弾みのとおりに飛ばす（着く所は、ほぼ同じ）
            const far = len(stay.x - end.x, stay.z - end.z);
            const off = headOff(arrive, until, { x: end.x, y: by, z: end.z }, Math.sin(out), Math.cos(out), rival ? 2.4 : -1.2, far);
            if (off) {
              free.push(off);
              const n = off.at.length;
              stay = { x: off.at[n - 3], z: off.at[n - 1] };
            }
          }
        }
      } else if (!oneTouch || aerial) {
        // 触れる所：着いた瞬間なら着く所、遅れて寄るなら止まる所
        const spot: Vec2 = ready ? end : stay;
        const close = sure || distTo(arrive, spot) <= 2;
        const limit = close ? (next ? next.start - 0.12 : arrive + 3) : Math.min(next?.start ?? total, arrive + 2.5);
        const there = (t: number) => (close ? distTo(t, spot) <= legs(t) : distTo(t, spot) <= 0.8);
        if (!ready) contactTime = Math.min(Math.max(arrive, limit), arrive + Math.max(0.1, stayRoll));
        while (!there(contactTime) && contactTime + 0.05 <= limit) contactTime += 0.05;
        // 先に着いて転がっている球へ、あとから走ってきてすぐ蹴る人は、止めずに、そのまま蹴る
        const straight = !!next && nextBy === receiver && contactTime > arrive + 0.15 && next.start - contactTime < STRAIGHT_S;
        if (!straight && (there(contactTime) || (sure && distTo(contactTime, spot) < 6))) {
          const p = where(receiver, contactTime);
          // 止まったボールへ寄るときは、来た方からボールを向く
          const late = contactTime > arrive + 0.15 && len(p.x - spot.x, p.z - spot.z) > 0.6;
          let yaw = late ? yawTo(p.x, p.z, spot.x, spot.z) : inYaw;
          if (keeps) {
            // すぐ次へ蹴る・運ぶなら、その向きへ半身で止める
            const go = leaveAt(receiver, contactTime);
            const kicks = next && nextBy === receiver && next.start < go;
            const to = kicks ? ballPoint(next, 0.5) : go < contactTime + 1 ? where(receiver, go + 0.8) : null;
            if (to && (!kicks || next.start < contactTime + 2)) {
              const out = kicks ? yawTo(spot.x, spot.z, to.x, to.z) : yawTo(p.x, p.z, to.x, to.z);
              yaw += clamp(wrap(out - yaw), -70 * DEG, 70 * DEG);
            }
          }
          const lx = Math.cos(yaw) * (p.x - spot.x) - Math.sin(yaw) * (p.z - spot.z);
          const scoops = r.keeper && (rival || headed.has(i)) && inBox(r, spot);
          // 体がボールの右にあるときは、ボールは左側
          const name = scoops ? "gk_scoop" : lx < -0.4 ? "trap_l" : "trap_r";
          const a = add(receiver, name, contactTime, { x: spot.x, y: BALL_R, z: spot.z }, yaw, 3, { seen: sure ? expect : seen, sure });
          if (a && scoops) keepBall(a, next ?? (swapTo && { start: swapTo.at }));
          else if (a?.clip.startsWith("trap")) {
            // 引いた足と一緒に少し下がって、向いた方へ転がる。自分ですぐ運ぶなら、走り出すまでに止まる
            const [fx, fz] = [Math.sin(yaw), Math.cos(yaw)];
            const go = keeps ? leaveAt(receiver, contactTime) : Infinity;
            const dur = go < until ? clamp(go - 0.25 - contactTime - TRAP.backS, 0.3, TRAP.rollS) : TRAP.rollS;
            const line = beyond(fx, fz, (TRAP.roll * dur) / TRAP.rollS);
            const far = len(line.x - end.x, line.z - end.z);
            const from = { x: spot.x - fx * TRAP.back, z: spot.z - fz * TRAP.back };
            set = { from, to: { x: from.x + fx * far, z: from.z + fz * far }, dur, foot: a.clip === "trap_l" ? 0 : 1 };
          }
        }
      }
    }
    const landed: Vec2 = caught ?? end;
    const pin: BallPin = { start: caught?.at ?? arrive, end: until, x: stay.x, z: stay.z, fx: landed.x, fz: landed.z, roll: stayRoll };
    pins.push(pin);
    rolled = null;
    let settled = arrive + stayRoll;
    if (set) {
      const at: Vec2 = ready ? end : stay;
      const { from: p, to: q, dur, foot } = set;
      const go = contactTime + TRAP.backS;
      pins.push({ start: contactTime, end: Math.min(go, pin.end), x: p.x, z: p.z, fx: at.x, fz: at.z, roll: TRAP.backS });
      if (go < pin.end) pins.push({ start: go, end: pin.end, x: q.x, z: q.z, fx: p.x, fz: p.z, roll: dur });
      // 次に蹴るときに、転がっている途中なら、その所から
      const k = 1 - (1 - clamp((pin.end - go) / dur, 0, 1)) ** 2;
      stay = { x: p.x + (q.x - p.x) * k, z: p.z + (q.z - p.z) * k };
      settled = go + dur;
      rolled = { t: go, ...p, yaw: yawTo(p.x, p.z, q.x, q.z), side: foot };
    }
    take = flows ? { flight, pin } : null;
    finish = null;
    if (caught || (missed && !receiver)) {
      finish = { by: shooter, start: b.start, at: caught?.at ?? arrive, z: gz, result: caught ? "save" : Math.abs(end.x) < sit.goalW / 2 - BALL_R ? "goal" : "out" };
    }

    /* 次に持つ人 */
    owner = caught ? savedBy : sure && !away ? receiver : null;
    rest = missed ? null : stay;
    touched = caught?.at ?? Math.max(arrive, owner ? Math.min(contactTime, until) : arrive);
    since = Math.max(touched, settled);

    // 競り合い：頭の高さで合わせる浮き球の、落ちる所の近くにいる相手が、寄って一緒に跳ぶ（足で止める球には跳ばない）
    if (high && !savedBy) {
      const meSide = receiver ? actorById.get(receiver)?.side : shooterSide;
      /** 競る人が離れて跳ぶ線と、その間：来るボール・出ていくボールの道、頭で合わせる人の通り道、先に跳ぶ人 */
      const avoid: [Vec2, Vec2, number][] = [[ballPoint(b, reach1 * Math.max(0.5, 1 - 0.3 / b.dur)), end, FROM_PATH_M]];
      if (oneTouch) avoid.push([end, ballPoint(next, Math.min(0.5, 0.3 / next.dur)), FROM_PATH_M]);
      for (const o of actions) {
        if (o.contact !== contactTime || !/^header/.test(o.clip)) continue;
        const h = o.onRun ? o.way : o.yaw;
        const at = (d: number): Vec2 => ({ x: o.ax + Math.sin(h) * d, z: o.az + Math.cos(h) * d });
        avoid.push([at(-0.7), at(o.onRun ? 1.9 : 0.7), RIVAL_ARM_M]);
      }
      const far = (id: string) => {
        const p = where(id, contactTime);
        return len(p.x - end.x, p.z - end.z);
      };
      const rivals = input.actors
        // 壁の人は、初めのボールには壁の中で跳ぶ
        .filter((a) => a.side !== meSide && !a.keeper && a.id !== shooter && a.id !== receiver && !(b === balls[0] && wallIds.has(a.id)) && !(next?.toId === a.id && next.start + next.dur - contactTime < 1.6))
        .map((a) => ({ a, far: far(a.id) }))
        .filter((o) => leaveAt(o.a.id, contactTime - 0.1) > contactTime + 0.35)
        .sort((p, q) => p.far - q.far)
        .filter((o, k) => o.far <= RIVAL_FROM_M[k < 2 ? 1 : 0] || [k < 2, k < 1, k < 1].some((ok, q) => ok && o.far <= RIVAL_FAR_M[q] && contactTime - b.start > RIVAL_FAR_S[q] && leaveAt(o.a.id, Math.min(contactTime - 0.6, q ? b.start - 0.1 : Infinity)) > contactTime + 0.6));
      // 同じ人でも、競るたびに替わる
      const first = rivals.length ? +(hash(rivals[0].a.id, 53 + Math.round(contactTime * 10)) < 0.5) : 0;
      /** 遅い人の、2 つの形（届かずに前へ折れる・後ろへ反る）。同じ球に遅れて跳ぶ人どうしは、替える */
      let form = rivals.length ? +(hash(rivals[0].a.id, 57 + Math.round(contactTime * 10)) < 0.5) : 0;
      const leaps: PlanAction[] = [];
      for (const [k, { a, far }] of rivals.entries()) {
        // 1 人ずつ、早い・遅いを替える
        const late = k > 1 || (k + first) % 2 === 1;
        const [from, wide, more] = late ? RIVAL_LATE : RIVAL_SOON;
        const at = contactTime + from + hash(a.id, 54) * wide + Math.max(0, k - 1) * more;
        const up = add(a.id, `jump${late ? (form++ % 2 ? "_late_b" : "_late") : ""}${(k + (hash(a.id, 55) < 0.5 ? 1 : 0)) % 2 ? "_m" : ""}`, at, null, inYaw, 2, { seen });
        if (!up) continue;
        up.arms = (hash(a.id, 58 + Math.round(contactTime * 10)) * 2 - 1) * RIVAL_ARMS;
        if (receiver && b.dur > RIVAL_LOOK_S) for (const u of RIVAL_LOOK) looks.push({ id: a.id, who: receiver, at: b.start + b.dur * (u + 0.1 * (hash(a.id, 56) - 0.5)) });
        if (next) {
          const p = ballPoint(next, 0.3);
          up.goes = yawTo(end.x, end.z, p.x, p.z);
        }
        // 落ちる所へ寄って、どの線からも十分に離れた所
        const home = { x: up.ax, z: up.az };
        const able = (RIVAL_ACC * Math.max(0, up.contact - JOIN_S.jump - seen) ** 2) / 4;
        const room = Math.min(able, contactTime - b.start > RIVAL_S ? clamp(far - 0.8, 1.2, RIVAL_WAY_M[k ? 0 : far > RIVAL_FAR_M[1] ? 2 : 1]) : 1.2);
        let least = Infinity;
        for (let r = 0; r <= room; r += 0.12) {
          for (let k = 0; k < (r ? 16 : 1); k++) {
            const x = home.x + Math.sin((k * Math.PI) / 8) * r;
            const z = home.z + Math.cos((k * Math.PI) / 8) * r;
            const c = avoid.reduce((sum, [p, q, need]) => {
              const [dx, dz] = [q.x - p.x, q.z - p.z];
              const u = clamp(((x - p.x) * dx + (z - p.z) * dz) / Math.max(1e-6, dx * dx + dz * dz), 0, 1);
              return sum + Math.max(0, need - len(x - p.x - dx * u, z - p.z - dz * u)) * 8;
            }, r * 0.6 + Math.max(0, len(x - end.x, z - end.z) - 0.9) * 1.2);
            if (c < least - 1e-6) [least, up.ax, up.az] = [c, x, z];
          }
        }
        avoid.push([{ x: up.ax, z: up.az }, { x: up.ax, z: up.az }, RIVAL_M]);
        leaps.push(up);
      }
      // すぐうしろに、ほかの競る人がいるなら、後ろへ流れる形にしない
      const [fx, fz] = [Math.sin(inYaw), Math.cos(inYaw)];
      for (const u of leaps) if (leaps.some((o) => (o.ax - u.ax) * fx + (o.az - u.az) * fz < 0 && len(o.ax - u.ax, o.az - u.az) < RIVAL_BACK_M)) u.clip = u.clip.replace("_late_b", "_late");
    }
  });
  swapsAt(balls.length).forEach((s, k, all) => swap(s, all[k + 1]?.at ?? Infinity));
  possess(Infinity, null);
  /** 線の終わりの速さのまま、重力で落ちる・網に当たる */
  const flyOn = (l: (typeof loose)[number], lying?: Lying): FreeBall => {
    const flight: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
    const [p, q] = [
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
    ];
    ballPosition(flight, l.at - 3 * DT, p);
    ballPosition(flight, l.at - DT / 2, q);
    const dt = 2.5 * DT;
    const v = { x: (q.x - p.x) / dt, y: (q.y - p.y) / dt, z: (q.z - p.z) / dt };
    const size = { width: sit.goalW, height: sit.goalH ?? sit.goalW / 3, depth: sit.netDepth ?? 1.7 };
    return freeBall(l.at - DT / 2, l.until, q, v, { size, z: l.goal, out: l.out }, lying);
  };
  const freeOfLoose = (l: (typeof loose)[number]): number => free.findIndex((f) => Math.abs(f.start - (l.at - DT / 2)) < 1e-6);
  for (const l of loose) free.push(flyOn(l));

  /* 壁が跳ぶ */
  if (wallIds.size && balls.length) {
    const b = balls[0];
    const from = ballPoint(b, 0);
    /** ボールが、その人のいちばん近くを通るところ（時間の割合と、横の離れ） */
    const passing = (p: Vec2): { u: number; gap: number } => {
      let u = 1;
      let gap = Infinity;
      for (let k = 1; k <= 60; k++) {
        const q = ballPoint(b, k / 60);
        const d = len(q.x - p.x, q.z - p.z);
        if (d < gap) {
          gap = d;
          u = k / 60;
        }
      }
      return { u, gap };
    };
    const wall = [...wallIds].map((id) => ({ id, p: where(id, b.start), ...passing(where(id, b.start)) }));
    const hits = wall.filter((w) => w.gap < 0.7);
    if (b.kind === "shot" || b.toGoal || b.trajectory !== "ground" || hits.length) {
      // 低いボールは跳んだ足の下を、ライナーと浮き球は頭の上を通す
      const f = flights[0];
      // 壁の人へ出す球（着く所のすぐ横に立つ人）は、越えさせない
      const goal = ballPoint(b, 1);
      const tops = hits.filter((w) => len(goal.x - w.p.x, goal.z - w.p.z) > OVER_FAR_M);
      if (f.air && tops.length) f.over = [clamp(tops.reduce((x, y) => (x.gap < y.gap ? x : y)).u, 0.1, 0.9), OVER_WALL_M];
      const air: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
      // その球を自分で受ける・合わせる人は、跳ばずに落ちる所へ動く
      const meets = (id: string, at: number) => actions.some((o) => o.actorId === id && !o.upper && o.contact > b.start && o.contact < at + WALL_FREE_S);
      const under = (w: (typeof wall)[number]) => f.air && w.gap < 0.7 && airY(air, f, w.u * (f.end - f.start)) < OVER_HEAD_M;
      // 並んだ人が、そろって同じ形で跳ばないように、端から順に、跳び方と時刻をずらす
      const goes = ballPoint(b, 1);
      const along = (p: Vec2) => p.x * (goes.z - from.z) - p.z * (goes.x - from.x);
      const row = Math.floor(hash(b.kind + sit.halfL, Math.round(from.x * 10)) * WALL_JUMPS.length);
      [...wall]
        .sort((p, q) => along(p.p) - along(q.p))
        .forEach((w, k) => {
          // 低いボールが足の下を通る人は、高く跳ぶ形で、いちばん高い所にいる時に合わせる
          const above = b.trajectory === "ground" && w.gap < 0.9;
          const [name, late] = above ? [k % 2 ? "wall_jump_m" : "wall_jump", 0] : WALL_JUMPS[(k + row) % WALL_JUMPS.length];
          const at = b.start + b.dur * w.u + late + (hash(w.id, 31) - 0.5) * 0.02;
          if (!under(w) && !meets(w.id, at) && leaveAt(w.id, at - 0.1) > at + 0.35) add(w.id, name, at, null, yawTo(w.p.x, w.p.z, from.x, from.z), 3);
        });
    }
  }

  /* 最後のシュートが入ったら、立って見ていた味方が、跳び上がって喜ぶ */
  const last = finish as Finish | null;
  const scorer = last?.by ? actorById.get(last.by) : undefined;
  /** 自分のゴールへ入れた人。喜ぶのは相手で、いちばん近くにいた人が、決めた人の代わりになる */
  const slip = last?.result === "goal" && scorer && last.z > 0 !== (scorer.side === "own") ? scorer.id : null;
  if (last && slip) {
    const far = (a: PlanActor) => {
      const p = where(a.id, last.at);
      return len(p.x, p.z - last.z);
    };
    last.by = input.actors.filter((a) => a.side !== scorer!.side && !a.keeper).sort((a, b) => far(a) - far(b))[0]?.id ?? null;
  }
  /** 入ったあとに、喜ぶ・悔しがる動きを付ける。切ってあれば、外れたときと同じように、走り終わって立つところまで */
  const joyful = last?.result === "goal" && input.celebration !== false;
  /** 決めた人を追いかける味方 */
  const chasers: string[] = [];
  /** 決めた人には追いつけない味方。気付いた順に、始める時刻と動き */
  const fans = new Map<string, { at: number; clip: string; near: boolean }>();
  /** 入れられた側の、悔しがり方と、始める時刻 */
  const moods = new Map<string, { at: number; mood: Mood; x: number; z: number }>();
  const moodTurn = last?.by ? hash(last.by, 40 + Math.round(last.at * 10)) : 0;
  /** (x, z) に立つ人の悔しがり方。いま決まっている人たちと、なるべく違う形。stays = その場で止まる形もできるか、over = 同じ形が 2 人いるときの選びにくさ */
  const dealMood = (id: string, x: number, z: number, stays: boolean, over = LOOK_OVER_COST): Mood => {
    let best = MOODS[0];
    let least = Infinity;
    MOODS.forEach((mood, i) => {
      if (mood.body && !stays) return;
      let [same, crowns] = [0, 0];
      let cost = 0.5 * ((i / MOODS.length + moodTurn * 3) % 1);
      for (const [other, u] of moods) {
        if (other === id) continue;
        const d = len(u.x - x, u.z - z);
        const both = crownOf(u.mood) * crownOf(mood);
        crowns += both;
        cost += MOOD_CROWN_COST * both * Math.max(0, 1 - d / MOOD_CROWN_M);
        if (lookOf(u.mood) !== lookOf(mood)) continue;
        same++;
        cost += 1 + (u.mood === mood ? 0.6 : 0) + 4 * Math.max(0, 1 - d / MOOD_NEAR_M);
      }
      if (same && MOOD_ONCE.test(lookOf(mood))) return;
      if (same >= LOOK_MAX) cost += over;
      cost += MOOD_CROWD_COST * Math.max(0, crowns - 1);
      if (cost < least) [best, least] = [mood, cost];
    });
    return best;
  };
  if (joyful && last?.by) {
    const side = actorById.get(last.by)?.side;
    const hero = where(last.by, last.at);
    const far = (id: string) => {
      const p = where(id, last.at);
      return len(p.x - hero.x, p.z - hero.z);
    };
    chasers.push(
      ...input.actors
        .filter((a) => a.side === side && !a.keeper && a.id !== last.by && far(a.id) < CHASE_M && !actions.some((o) => o.actorId === a.id && !o.upper && o.end > last.at + 0.5))
        .map((a) => a.id)
        .sort((a, b) => far(a) - far(b))
        .slice(0, CHASERS)
    );
    const runsIn = (id: string) => far(id) < RUN_IN_M && !actorById.get(id)!.keeper;
    input.actors
      .filter((a) => a.side === side && a.id !== last.by && !chasers.includes(a.id))
      .sort((a, b) => Number(runsIn(b.id)) - Number(runsIn(a.id)) || hash(a.id, 43) - hash(b.id, 43))
      .forEach((a, k) => {
        const near = runsIn(a.id);
        const at = last.at + GLAD_S[0] + GLAD_S[1] * (k + hash(a.id, 41) * 0.8);
        let clip = near ? CHASE_GLAD[(k + CHASERS + Math.floor(hash(last.by!, 42) * CHASE_GLAD.length)) % CHASE_GLAD.length] : GLAD[(k + Math.floor(hash(last.by!, 41) * GLAD.length)) % GLAD.length];
        if (clip.startsWith("cheer")) {
          // その場で跳び上がるのは、立って見ていた人だけ
          if (a.keeper || actions.some((o) => o.actorId === a.id && o.end > at - 0.3) || leaveAt(a.id, at - 0.8) < Infinity) clip = "joy_mate";
          else {
            const p = where(a.id, at);
            add(a.id, clip, at + 0.5, null, yawTo(p.x, p.z, 0, last.z), 1, { start: at });
          }
        }
        fans.set(a.id, { at, clip, near });
      });
    // 頭を抱えるのは、決めた人に離された人か、いちばん近い人
    input.actors
      .filter((a) => a.side !== side && !a.keeper)
      .sort((a, b) => Number(b.id === slip) - Number(a.id === slip) || far(a.id) - far(b.id))
      .forEach((a, k) => {
        const at = last.at + MOOD_S[0] + MOOD_S[1] * ((moodTurn + k * 0.382) % 1);
        const p = where(a.id, at);
        const stays = far(a.id) > MOOD_STAY_M && !wallIds.has(a.id) && !actions.some((o) => o.actorId === a.id && o.end > at - 0.3) && leaveAt(a.id, at - 0.8) === Infinity;
        const mood = k ? dealMood(a.id, p.x, p.z, stays) : MOODS[0];
        moods.set(a.id, { at, mood, ...p });
        if (mood.body) add(a.id, mood.body, at + 0.5, null, yawTo(p.x, p.z, 0, last.z), 1, { start: at });
      });
  }

  /* ---------- 2. 1 人の中の重なりと、時間の範囲 ---------- */
  const mineOf = new Map<string, PlanAction[]>();
  /** 動作のあと、盤面の位置へ戻り始める時刻と、かける時間。その人が盤面で動き出すまでは、その場に残る */
  const backOf = new Map<PlanAction, { from: number; dur: number; most: number; up?: number }>();
  let lead = 0;
  /** 置き直したキッカーが、ボールまで来るのに要る時間 */
  let runUp = 0;
  /** ボールの後ろに立たせず、盤面の場所から来る人 */
  const comes = (a: PlanAction) => a.taker && a.clip !== "throw_in" && !!actorById.get(a.actorId)!.placed;
  /** 蹴る瞬間に、盤面で立っている所からボールの所へ移る人（input.opener）の、その蹴る動き */
  const jumps = (a: PlanAction) => a.taker && !!starter?.pos && a.actorId === starter.id;
  let end = total;
  for (const actor of input.actors) {
    const mine = actions.filter((a) => a.actorId === actor.id).sort((a, b) => a.contact - b.contact);
    // 近すぎる動作は、大事な方だけ残す
    for (let i = 1; i < mine.length; i++) {
      const p = mine[i - 1];
      const n = mine[i];
      if (p.upper || n.upper || n.contact - p.contact > 0.35) continue;
      mine.splice(n.priority > p.priority ? i - 1 : i, 1);
      i--;
    }
    mineOf.set(actor.id, mine);
    const body = mine.filter((a) => !a.upper);
    for (const a of mine) if (!ON_SPOT.test(a.clip)) end = Math.max(end, a.hold ? Math.min(a.end, a.contact + HOLD_SEE_S) : a.onRun && a.clip.startsWith("header") ? a.contact + RUN_ON_S : a.end);
    body.forEach((a, k) => {
      const aims = a.taker && a.clip !== "throw_in" ? AIM_S : 0;
      lead = Math.max(lead, aims - a.zero);
      const go = leaveAt(actor.id, a.contact);
      const p = where(actor.id, a.contact);
      const home = jumps(a) ? where(actor.id, a.contact - 0.05) : p;
      if (comes(a)) {
        const way = len(a.ax - home.x, a.az - home.z);
        // 盤面で立っている所から来る人は、遠ければ、走れる速さで着くだけの間をとる。始めのキックが先のことなら、その前の時間のうちに来る
        const [most, ahead] = jumps(a) ? [Math.max(MAX_RUN_UP_S, way / COME_MPS), Math.max(0, a.contact)] : [MAX_RUN_UP_S, 0];
        runUp = Math.max(0, Math.min(most, 0.5 + way / 3.4) + aims - ahead);
      }
      // 投げ終わる・着地する・起き上がる・蹴った足を振り終わるまでは、その場にいる
      const free =
        a.clip === "throw_in" ? a.end - 0.15 : a.contact + (a.hold ? 0.5 : /^(header|jump|wall_jump)/.test(a.clip) ? 0.35 : a.priority === 4 ? FOLLOW_S : 0);
      let from = go < Infinity ? Math.max(go, free) : Infinity;
      let room = go < Infinity ? stopAt(actor.id, go) - from + 0.5 : 0;
      // 続けて打つ練習のキーパーは、次のボールまでに、起きて、始めに立っていた所へ戻る
      const nextBall = actor.keeper && a.priority === 5 && go === Infinity ? input.swaps?.find((s) => s.at > a.contact)?.at : undefined;
      const again = nextBall !== undefined && !(body[k + 1]?.contact < nextBall);
      if (again) [from, room] = [a.contact + NEXT_SAVE_S.go, body[k + 1] ? body[k + 1].zero - a.contact - NEXT_SAVE_S.go - 0.2 : 0];
      const far = len(a.ax - p.x, a.az - p.z);
      // 走りながら次のボールを受けるなら、それが着くまでに戻っておく（投げた人・蹴った人へ返すボール）
      const fed = runs.find((r) => r.take && r.id === actor.id && r.take.flight.end > a.contact)?.take?.flight.end ?? Infinity;
      if (fed < Infinity && !a.hold && !(body[k + 1]?.contact < fed)) {
        const least = Math.max(free, a.contact + (a.clip === "throw_in" ? 0 : 0.45));
        const early = Math.max(least, fed - Math.max(far / BACK_MPS, RETURN_S) - 0.2);
        if (early < from && fed - early > 0.5) [from, room] = [early, fed - early];
      }
      const dur = clamp(far / BACK_MPS, Math.min(RETURN_S, Math.max(0.5, room)), Math.max(RETURN_S, room));
      backOf.set(a, { from, dur, most: Math.max(dur, room), up: again ? a.contact + NEXT_SAVE_S.up : undefined });
      if (from < Infinity && k === body.length - 1) end = Math.max(end, from + dur + 0.2);
    });
    // 盤面の終わりまで走っている人が、止まって立つまで
    const last = where(actor.id, total);
    const before = where(actor.id, total - 0.1);
    if (len(last.x - before.x, last.z - before.z) > 0.004) end = Math.max(end, total + LAST_RUN_S);
  }
  // 時刻 0 より前から動き出す人は、動き出す所から見せる
  for (const { id } of input.actors) {
    const to = where(id, 0);
    for (let t = earliest - 0.3; t > lead; t -= 0.05) {
      const p = where(id, -t);
      const q = where(id, -t - 0.05);
      if (len(p.x - q.x, p.z - q.z) > 0.01 && len(to.x - p.x, to.z - p.z) > 0.15) lead = t + 0.3;
    }
  }
  const leadIn = Math.max(Math.min(earliest, lead), runUp);
  for (const p of pins) if (p.roll) end = Math.max(end, p.start + p.roll);
  // 入った・止められたあとの、みなの様子まで見せる
  if (last) end = Math.max(end, last.at + (last.result !== "goal" ? AFTER_SHOT_S : joyful ? AFTER_GOAL_S : AFTER_QUIET_S));
  // ボールが弾み終わるまで見せる
  for (const f of free) if (f.end === Infinity) end = Math.max(end, freeLands(f) + 0.15);
  const frames = Math.ceil((end + leadIn) * FPS) + 2 + (last?.result === "goal" && !joyful ? QUIET_SPARE : 0);
  const timeOf = (i: number) => i * DT - leadIn;
  const frameOf = (t: number) => clamp(Math.round((t + leadIn) * FPS), 0, frames - 1);
  const onGrid = (t: number) => timeOf(frameOf(t));

  /* ---------- 3. 全員の位置を格子に書く ---------- */
  /* 待っている人が見るボール（運んでいる間は、運ぶ人の場所で代わりにする） */
  const roughX = new Float32Array(frames);
  const roughZ = new Float32Array(frames);
  {
    const course: BallCourse = { rest: { x: first.x, z: first.z }, flights, pins, carries: [], lifts: [], free };
    const p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < frames; i++) {
      const t = timeOf(i);
      const r = runs.find((o) => t >= o.start && t < o.end);
      if (r) Object.assign(p, where(r.id, t));
      else ballPosition(course, t, p);
      roughX[i] = p.x;
      roughZ[i] = p.z;
    }
  }
  const kickList: Kick[] = flights.map((f) => {
    const p = { x: 0, y: 0, z: 0 };
    f.at(f.reach, p);
    return { t: f.start, x: p.x, z: p.z, end: f.end };
  });
  const over = flights.length ? Math.max(...flights.map((f) => f.end)) : Infinity;
  const play = keeping.map((k) => ({ from: k.live, to: k.to }));
  const watchers = new Map<string, BystanderInput>(
    input.actors.map((a) => {
      const p = where(a.id, 0);
      const rush = last && !a.keeper && a.id !== last.by ? { t: last.start, z: last.z } : null;
      return [a.id, { frames, leadIn, ballX: roughX, ballZ: roughZ, x: p.x, z: p.z, goal: a.keeper ? goalOf(a) : null, keep: a.keeper ? { halfW: sit.goalW / 2, shots: shotsSeen.filter((s) => s.a.actorId === a.id).map((s) => s.see) } : undefined, kicks: kickList, play, over, rush, dice: (k) => hash(a.id, 1000 + k + (a.number ?? 0)) }];
    })
  );
  /* 箱の中で待つ間：攻める人が 1 歩動いて相手を外し、近くの守る人が、少し遅れて付く。待つ間が長ければ、くり返す */
  const feints = new Map<string, Feint[]>();
  const opener = flights[0];
  const kickerOf = (f: BallFlight | undefined) => f && actions.find((a) => a.ball && !a.upper && Math.abs(a.contact - f.start) < 0.02);
  const kicker = kickerOf(opener);
  {
    /** t から 1 歩出て戻り終えるまで、盤面では動かず、ほかの動作も無いか */
    const clear = (id: string, t: number): boolean => {
      if (mineOf.get(id)!.some((m) => !m.upper && m.zero < t + FEINT_S && m.end > t - 0.1) || feints.get(id)?.some((o) => Math.abs(o.t - t) < FEINT_S + 0.25)) return false;
      const p = where(id, t - 0.1);
      return [0.45, 0.9, 1.35, FEINT_S].every((d) => len(where(id, t + d).x - p.x, where(id, t + d).z - p.z) < LEAVE_M);
    };
    flights.forEach((f, n) => {
      const by = kickerOf(f);
      if (!by) return;
      const side = actorById.get(by.actorId)!.side;
      const foe = input.actors.find((a) => a.keeper && a.side !== side);
      const goalZ = foe ? goalOf(foe) : NaN;
      const boxed = (p: Vec2) => Math.abs(p.x) < 20 && Math.abs(p.z - goalZ) < 18;
      // この球か、そのあとの球が、箱へ来る
      if (!flights.some((o, m) => m >= n && o.start < f.start + FEINT_SOON_S && boxed(kickList[m]))) return;
      const since = n ? flights[n - 1].start + 0.9 : 0.1 - leadIn;
      // 攻める人を先に決めて、付いていない守る人は、そのあとで、小さく動く
      for (const a of [...input.actors.filter((o) => o.side === side), ...input.actors.filter((o) => o.side !== side)]) {
        if (a.keeper || a.id === by.actorId || wallIds.has(a.id) || !boxed(where(a.id, f.start))) continue;
        const alone = a.side !== side;
        let to = f.start - 0.55;
        for (let k = 0; ; k++) {
          const dice = (q: number) => hash(a.id, q + 20 * n + 7 * k);
          // 間に合う、いちばん遅い出だしから、少しだけ早く
          while (to >= since && !clear(a.id, to)) to -= 0.15;
          if (to < since) break;
          const early = to - Math.min(0.9, to - since) * dice(701);
          const t = clear(a.id, early) ? early : to;
          if (dice(700) <= FEINT_ODDS) {
            const [r, turn] = [(FEINT_M[0] + FEINT_M[1] * dice(702)) * (alone ? FEINT_ALONE : k || n ? FEINT_AGAIN : 1), dice(703) * Math.PI * 2];
            const go = { t, x: Math.sin(turn) * r, z: Math.cos(turn) * r };
            const p = where(a.id, t);
            feints.set(a.id, [...(feints.get(a.id) ?? []), go]);
            const [mark] = input.actors
              .filter((o) => o.side !== side && !o.keeper && !wallIds.has(o.id) && clear(o.id, t + 0.28))
              .map((o) => ({ id: o.id, d: len(where(o.id, t).x - p.x, where(o.id, t).z - p.z) }))
              .sort((u, v) => u.d - v.d);
            if (mark && mark.d < 4.2 && !alone) feints.set(mark.id, [...(feints.get(mark.id) ?? []), { t: t + 0.14 + 0.14 * hash(mark.id, 704), x: go.x * 0.65, z: go.z * 0.65 }]);
          }
          to = t - FEINT_S - FEINT_REST_S[0] - FEINT_REST_S[1] * dice(705);
        }
      }
    });
    for (const o of feints.values()) o.sort((u, v) => u.t - v.t);
  }
  /** 盤面で動かさない（動かし終わった）外の選手の、立つ所の直し方 */
  const followHow = (id: string): Follow => {
    const done = doneAt(id);
    const acts = mineOf.get(id)!.reduce((m, a) => (a.upper || ON_SPOT.test(a.clip) ? m : Math.max(m, a.contact + 0.6)), -Infinity);
    const free = Math.max(done > 0 ? done : -Infinity, acts);
    const p = where(id, Math.max(0, done));
    const holder = kicker && actorById.get(kicker.actorId)!.side;
    return { defends: !!holder && actorById.get(id)!.side !== holder, stuck: loosen.get(id)?.at ?? -Infinity, free, x: p.x, z: p.z, feints: feints.get(id) ?? [] };
  };
  const root = [0, 0, 0];
  const places = new Map<string, { dataX: Float32Array; dataZ: Float32Array; x: Float32Array; z: Float32Array; shift: { x: Float32Array; z: Float32Array } | null }>();
  for (const { id } of input.actors) {
    const dataX = new Float32Array(frames);
    const dataZ = new Float32Array(frames);
    const fn = posOf.get(id)!;
    const off = loosen.get(id);
    for (let i = 0; i < frames; i++) {
      fn(clamp(timeOf(i), -earliest, total), tmp);
      const w = off ? smooth((timeOf(i) - off.at) / Math.max(0.8, len(off.dx, off.dz) / 0.7)) : 0;
      dataX[i] = tmp.x + (w ? off!.dx * w : 0);
      dataZ[i] = tmp.z + (w ? off!.dz * w : 0);
    }
    const x = dataX.slice();
    const z = dataZ.slice();
    // 線の角を丸める（折れ線のまま走ると、一瞬で向きが変わる）
    blur(x, 5, 2);
    blur(z, 5, 2);
    // 立っている間は、ボールに合わせて立つ所を直す
    const shift = wallIds.has(id) && !off ? null : actorById.get(id)!.keeper ? guardLine(watchers.get(id)!) : followOf(watchers.get(id)!, followHow(id));
    if (shift) standShift(dataX, dataZ, shift, x, z);
    places.set(id, { dataX, dataZ, x, z, shift });
  }
  /* 盤面で動かさない人も、ボールを持つ相手へ詰め、浮いて来るボールへ寄る。ボールを運ぶ人に抜かれた人は、足を出して追う */
  /** 相手へ詰めている間（コマ）と、構えの低さ（0〜1） */
  const pressing = new Map<string, { from: number; to: number; low: number }[]>();
  /** 走り込む相手を見る間（真ん中の時刻と、見る所） */
  const marking = new Map<string, { at: number; x: number; z: number }[]>();
  /** 運ぶ人といっしょに走る間 */
  const hauls: { id: string; from: number; to: number }[] = [];
  const eyeOn = (id: string, at: number, x: number, z: number) => void marking.set(id, [...(marking.get(id) ?? []), { at, x, z }]);
  for (const { id, who, at } of looks) eyeOn(id, at, where(who, at).x, where(who, at).z);
  {
    const air: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
    const p = { x: 0, y: 0, z: 0 };
    const high: AirBall[] = [];
    /** その側が攻めているゴールの z（相手のキーパーがいなければ、近い方） */
    const targetOf = (side: string | undefined, z: number): number => {
      const foe = input.actors.find((a) => a.keeper && a.side !== side);
      return foe ? goalOf(foe) : z >= 0 ? sit.halfL : -sit.halfL;
    };
    /* 体に当たる高さを、蹴られた球が通っている間の、球の居場所 */
    const low = { x: new Float32Array(frames).fill(NaN), z: new Float32Array(frames).fill(NaN) };
    for (const f of flights) {
      for (let i = frameOf(f.start); i <= frameOf(f.end); i++) {
        ballPosition(air, timeOf(i), p);
        if (p.y < BODY_TOP_M) [low.x[i], low.z[i]] = [p.x, p.z];
      }
    }
    for (const f of flights) {
      // 最後のシュートには、こぼれ球へ詰める動き（bystander.ts）がある
      if (f.end - f.start < AIR_S || (last && Math.abs(f.start - last.start) < 0.02)) continue;
      let top = 0;
      for (let t = f.start; t < f.end; t += 0.05) {
        ballPosition(air, t, p);
        top = Math.max(top, p.y);
      }
      if (top < AIR_M) continue;
      ballPosition(air, f.end - DT / 2, p);
      const side = actions.find((a) => a.ball && !a.upper && Math.abs(a.contact - f.start) < 0.02);
      const by = side && actorById.get(side.actorId)?.side;
      high.push({ start: f.start, end: f.end, x: p.x, z: p.z, side: by, goalZ: targetOf(by, p.z), at: (t, o) => ballPosition(air, t, o) });
    }
    const acts = (id: string, from: number, to: number) => mineOf.get(id)!.some((m) => !m.upper && !ON_SPOT.test(m.clip) && m.contact > from && m.contact < to);
    const people: (Nearby & { id: string })[] = input.actors.map((a) => ({
      ...places.get(a.id)!,
      id: a.id,
      side: a.side,
      home: { x: places.get(a.id)!.dataX, z: places.get(a.id)!.dataZ },
      free: (b) => (a.keeper || acts(a.id, b.start - 0.4, Infinity) ? Infinity : doneAt(a.id)),
      dice: watchers.get(a.id)!.dice,
    }));
    const field = { frames, leadIn, halfW: sit.halfW, halfL: sit.halfL, goalW: sit.goalW };
    // 壁の人は、ほどけてから
    const ready = (id: string) => (wallIds.has(id) ? (loosen.get(id)?.at ?? Infinity) + 0.05 : -Infinity);
    /** from から to の間に、全身の動作の途中になるか */
    const busy = (id: string, from: number, to: number) => mineOf.get(id)!.some((m) => !m.upper && !ON_SPOT.test(m.clip) && m.end > from && m.contact - 0.6 < to);
    /** t から先、動きも動作も無くなる時刻 */
    const calm = (id: string, t: number) => (actorById.get(id)!.keeper || acts(id, t - 0.4, Infinity) ? Infinity : Math.max(ready(id), doneAt(id)));
    /** t から先の、動きも動作も無い間 */
    const spare = (id: string, t: number): Spare => {
      const mine = mineOf.get(id)!.filter((m) => !m.upper && !ON_SPOT.test(m.clip));
      let since = mine.reduce((m, a) => (a.contact < t + 0.5 ? Math.max(m, a.contact + 0.7) : m), Math.max(ready(id), t));
      let go = leaveAt(id, Math.max(0, since));
      // いま走っている人は、止まってから
      if (go < since + 0.05) go = leaveAt(id, (since = stopAt(id, since) + 0.05));
      // 蹴った人・触った人は、その動作で立った所に残っている
      const did = mine.reduce<PlanAction | null>((m, a) => (a.contact < t && a.ball && (!m || a.contact > m.contact) ? a : m), null);
      const { x, z } = places.get(id)!;
      const at = did ? frameOf(did.contact) : 0;
      return { since, until: mine.reduce((m, a) => (a.contact > since ? Math.min(m, a.contact - SPARE_S) : m), go), x: did ? did.ax - x[at] : 0, z: did ? did.az - z[at] : 0 };
    };
    /* 転がるパスを受ける人へ、いちばん近い守る人が寄る */
    const feeds: (Feed & { t: number })[] = [];
    for (const f of flights) {
      const by = actions.find((a) => a.ball && !a.upper && Math.abs(a.contact - f.start) < 0.02);
      const side = by && actorById.get(by.actorId)?.side;
      if (!side || f.end - f.start < FEED_S || high.some((h) => h.start === f.start)) continue;
      ballPosition(air, f.end - DT / 2, p);
      const [x, z] = [p.x, p.z];
      const taker = input.actors.some((a) => a.side === side && a.id !== by.actorId && len(where(a.id, f.end).x - x, where(a.id, f.end).z - z) < 1.6);
      if (taker) feeds.push({ t: f.start, side, start: f.start, end: f.end, x, z, goalZ: targetOf(side, z) });
    }
    /* 球を持たずに走り込む人へ、近くの守る人が付く */
    const sideAt = (t: number): string | undefined => {
      const by = actions.filter((a) => a.ball && !a.upper).reduce<PlanAction | null>((m, a) => (a.contact <= t + 0.3 && (!m || a.contact > m.contact) ? a : m), null);
      return actorById.get((by ?? kicker)?.actorId ?? "")?.side;
    };
    const dashes: (Dash & { t: number; id: string })[] = [];
    for (const a of input.actors) {
      if (a.keeper) continue;
      const { dataX, dataZ } = places.get(a.id)!;
      const pace = (i: number) => len(dataX[Math.min(frames - 1, i + 3)] - dataX[Math.max(0, i - 3)], dataZ[Math.min(frames - 1, i + 3)] - dataZ[Math.max(0, i - 3)]) * 10;
      for (let i = 0; i < frames; i++) {
        if (pace(i) < 1.6) continue;
        const from = i;
        let way = 0;
        for (; i < frames && pace(i) >= 1.6; i++) way += pace(i) * DT;
        const t = timeOf(from);
        // ボールを運ぶ人への寄りは、別にある（press・runPast）
        if (way < DASH_M || sideAt(t) !== a.side || runs.some((r) => r.id === a.id && r.go < timeOf(i) - 0.3 && r.end > t + 0.3 && r.go < t + 0.5)) continue;
        dashes.push({ t, id: a.id, side: a.side, from, to: Math.min(frames - 1, i), x: dataX, z: dataZ, goalZ: targetOf(a.side, dataZ[Math.min(frames - 1, i)]) });
      }
    }
    const events = [
      ...feeds.map((f, n) => ({ t: f.t, run: () => void closeOut(f, n, people, field, low, (p) => calm(p.id, f.start)) })),
      ...dashes.map((d, n) => ({
        t: d.t,
        run: () => {
          const got = track(d, n, people, field, low, (p, from) => calm(p.id, timeOf(from)) <= timeOf(from));
          // 付いて走る人は、走り出した相手を 1 度見る
          for (const { who, from } of got) eyeOn(who.id, timeOf(from) + 0.3, d.x[Math.min(frames - 1, from + 24)], d.z[Math.min(frames - 1, from + 24)]);
        },
      })),
      ...keeping.map((k, n) => ({
        t: k.live,
        run: () => {
          const { x, z } = places.get(k.id)!;
          const to = Math.min(k.to, timeOf(frames - 1));
          const go = runs.find((r) => r.id === k.id && r.go > k.from - 0.3 && r.go < k.to)?.go ?? Infinity;
          const hold = { side: k.side, from: Math.max(-leadIn, k.live), to, x, z, goalZ: targetOf(k.side, z[frameOf(to)]), go };
          const since = (id: string) => (actorById.get(id)!.keeper || acts(id, k.live - 0.4, Infinity) ? Infinity : Math.max(ready(id), doneAt(id)));
          for (const [p, span] of press(hold, n, people, field, low, (p) => since(p.id))) pressing.set(p.id, [...(pressing.get(p.id) ?? []), span]);
        },
      })),
      // 頭の上を抜かれた壁の人は、振り向いて、ゴールの方へ数歩走る
      ...(balls[0] && (balls[0].kind === "shot" || balls[0].toGoal) ? [...loosen] : []).map(([id, off], k) => ({
        t: off.at,
        run: () => {
          const p = people.find((o) => o.id === id)!;
          const far = WALL_RUN_M[0] + WALL_RUN_M[1] * p.dice(490);
          if (calm(id, off.at) <= ready(id)) runBack(p, people, field, low, frameOf(off.at + 0.12), far, ballPoint(balls[0], 1), k);
        },
      })),
      // 捕ったキーパーが次に出すまで、そばに残った相手は、自分の陣の方へ戻る
      ...holds
        .filter((h) => h.from > 0 && h.to < total)
        .map((h) => ({
          t: h.from,
          run: () => {
            /** その人の、いちばん新しい動作（盤面でそのあと動いたなら、そこにはもう居ない） */
            const did = (id: string) => {
              const a = mineOf.get(id)!.findLast((m) => !m.upper && !ON_SPOT.test(m.clip) && m.contact < h.from + 0.2);
              return a && leaveAt(id, a.contact) > h.from ? a : null;
            };
            const off = (p: { id: string }) => {
              const a = did(p.id);
              const { x, z } = places.get(p.id)!;
              return a ? { x: a.ax - x[frameOf(a.contact)], z: a.az - z[frameOf(a.contact)] } : { x: 0, z: 0 };
            };
            /** 競って跳んだ人の、その動作 */
            const jump = (id: string) => {
              const a = did(id);
              return a && RIVAL.test(a.clip) ? a : null;
            };
            const since = (p: { id: string; dice: (k: number) => number }) => {
              if (actorById.get(p.id)!.keeper || acts(p.id, h.from + 0.2, Infinity) || doneAt(p.id) > h.from + 0.2) return Infinity;
              const a = did(p.id);
              const up = jump(p.id);
              return frameOf(Math.max(ready(p.id), h.from + LEFT_S[0] + LEFT_S[1] * p.dice(571), up ? up.contact + RIVAL_OUT_S[up.clip.replace("_m", "")] + 0.05 : a ? a.contact + 0.8 : -Infinity));
            };
            for (const p of backOff(people.find((q) => q.id === h.actorId)!, -Math.sign(goalOf(actorById.get(h.actorId)!)), people, field, low, off, since)) {
              const a = jump(p.id);
              if (a) a.leaves = true;
            }
          },
        })),
      ...high.map((ball, n) => ({ t: ball.start, run: () => closeIn(ball, n, people, field) })),
      // 蹴られた球がすぐそばを通る人は、とっさに 1 歩出る
      ...flights.map((f, n) => ({
        t: f.start + 0.02,
        run: () => {
          const by = actions.find((a) => a.ball && !a.upper && Math.abs(a.contact - f.start) < 0.02);
          const side = by && actorById.get(by.actorId)?.side;
          const b = balls.find((q) => q.index === f.index)!;
          if (side) jab({ side, start: f.start, end: f.end, goal: b.kind === "shot" || b.toGoal ? ballPoint(b, 1) : null }, n, people, field, low, (p, from) => calm(p.id, timeOf(from)) <= timeOf(from));
        },
      })),
      // 運ぶ人のまわりの人は、いっしょに走る
      ...runs.map((r, n) => ({
        t: r.go + 0.01,
        run: () => {
          const { side } = actorById.get(r.id)!;
          const { x, z } = places.get(r.id)!;
          const to = Math.min(r.end, total);
          const engaged = (id: string) => (pressing.get(id) ?? []).some((s) => timeOf(s.to) > r.go + 0.3 && timeOf(s.from) < r.end);
          const along = haul({ side, from: r.go, go: Math.max(-leadIn, r.go), to, x, z, goalZ: targetOf(side, z[frameOf(to)]) }, n, people, field, low, (p) => spare(p.id, r.go), (p) => {
            const a = actorById.get(p.id)!;
            return a.keeper || (!!a.stays && a.side === side) || engaged(p.id);
          });
          // 進む方を向いて、ボールの方へ体を開く
          for (const { who, from, to } of along) hauls.push({ id: who.id, from: timeOf(from), to: timeOf(to) + 0.6 });
        },
      })),
      ...runs.map((r) => ({
        t: r.go,
        run: () => {
          const { x, z } = places.get(r.id)!;
          const standing = people.filter((p) => !actorById.get(p.id)!.keeper && ready(p.id) < r.end);
          const fed = fedOf(flights, r.start);
          const at = { side: actorById.get(r.id)!.side, from: Math.max(-leadIn, r.go), to: Math.min(r.end, total), seen: fed ? fed.start + 0.15 : r.go - 0.35, x, z };
          runPast(at, standing, field, low, (p, from) => from > ready(p.id) && !busy(p.id, from, Infinity) && doneAt(p.id) < from);
        },
      })),
    ];
    for (const e of events.sort((a, b) => a.t - b.t)) e.run();
  }
  /** シュートを見たキーパー：打たれる瞬間に構え直す。入るシュートなら、届かないように見える動きと、球の高さを決め直す */
  const faceShot = ({ a, rise, see }: (typeof shotsSeen)[number], mine: PlanAction[], x: Float32Array, z: Float32Array) => {
    if (!mine.includes(a)) return;
    const put = (clip: string, contact: number, zero: number, reach = 1, until = 0) => {
      const b = add(a.actorId, clip, contact, null, a.yaw, 2, { start: zero });
      if (b?.clip !== clip) return;
      // until があれば、次の動作が始まるその時刻まで、終わりの形のまま待つ
      Object.assign(b, { reach, flows: until > 0, end: Math.max(b.end, until + DT * 2) });
      mine.push(b);
    };
    if (clips.has(SPLIT)) {
      // 長く飛ぶ球なら、打たれた瞬間と、構える所に着いたときの 2 回
      for (const t of see.set > see.t + SPLIT_TWICE_S ? [see.t, see.set] : [see.set]) put(SPLIT, t, t - (clips.get(SPLIT)!.meta.contact ?? 0));
    }
    // すぐ前から打たれて捕るときは、見てからでは手が間に合わない。打つ形を見て、少し先に手を出し始める
    if (!a.miss) a.seen = Math.min(a.seen, Math.max(a.contact - HANDS_S, see.set + LANDED_S));
    if (a.miss) {
      const i = frameOf(see.set);
      const air: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
      const height = rise?.height ?? 0;
      if (rise) rise.height = 0;
      const dice = (k: number) => hash(a.actorId, k + Math.round(see.tx * 97 + see.fx * 31 + see.fz * 53));
      /** 低い球で抜かれるか、頭の上を抜かれるか */
      const sink = dice(73) < 0.5;
      // 球の道に近すぎるときは、構え直しで、逆の側へ小さく跳ぶ（読みが外れた形）
      const l = len(see.tx - see.fx, see.tz - see.fz) || 1;
      const [ux, uz] = [(see.tx - see.fx) / l, (see.tz - see.fz) / l];
      const off = (x[i] - see.fx) * uz - (z[i] - see.fz) * ux;
      const hop = (off < 0 ? -1 : 1) * clamp(beatOf(see) - Math.abs(off), 0, clamp(WRONG_NEAR_M[see.fly > WRONG_FLY_S ? 1 : 0] - Math.abs(off), WRONG_M[0], WRONG_M[1]));
      const still = frameOf(see.set + WRONG_S[1] + DT);
      const seen = see.set + REACT_S + REACT_MORE_S * dice(71);
      const top = (sit.goalH ?? sit.goalW / 3) - GOAL_TOP_M;
      const low = GOAL_LOW_M + 0.5 * dice(72);
      const want = sink ? low : top - 0.6 * dice(74);
      const shot = flights.find((f) => f.over && f.start === see.t);
      const pick = chooseSave({ clips, x: x[still] + uz * hop, z: z[still] - ux * hop, yaw: a.yaw, seen, start: see.t, end: see.t + see.fly, at: (t, o) => ballPosition(air, t, o), high: rise ? [GOAL_LOW_M, top] : null, want, bow: shot && ((r) => bowOf(air, shot, r)) });
      // すぐ動き出すときは、それまでに、逆への跳びを止め切る
      const done = Math.max(WRONG_LEAST_S, Math.min(WRONG_S[1], pick ? pick.go - see.set : Infinity));
      for (let k = Math.max(0, frameOf(see.set - WRONG_S[0])); hop && k < frames; k++) {
        const u = clamp((timeOf(k) - see.set + WRONG_S[0]) / (WRONG_S[0] + done), 0, 1);
        // 半分まで速くなり、半分で止まる
        const w = u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
        x[k] += uz * hop * w;
        z[k] -= ux * hop * w;
      }
      if (pick) {
        const c = clips.get(pick.clip)!;
        Object.assign(a, { clip: pick.clip, zero: pick.zero, contact: pick.zero + (c.meta.contact ?? 0), end: pick.zero + c.dur, hold: c.meta.kind === "hold", reach: pick.reach, seen: pick.go, aim: pick.aim, flows: true });
        pick.steps.forEach((m, k) => {
          // 踏み終わりから、そのまま跳ぶ・倒れる
          const at = seen + pick.wait + k * STEP_S;
          const last = k === pick.steps.length - 1;
          const into = last && pick.into;
          put(`gk_step${into ? "in" : ""}_${pick.clip.slice(-1)}`, at + 0.17, at, m / (into ? IN_M : STEP_M), last ? pick.go : at + STEP_S);
        });
        // ゆっくり来る球で、動き出しまで間があるときは、もう一度構え直して、着いた所から
        const from = pick.steps.length ? seen + pick.wait : pick.go;
        if (from - see.set > SPLIT_TWICE_S) put(SPLIT, from - LANDED_S, from - LANDED_S - (clips.get(SPLIT)?.meta.contact ?? 0));
        if (rise) rise.height = pick.rise;
        for (const l of loose) if (rise && Math.abs(l.at - see.t - see.fly) < DT) free[freeOfLoose(l)] = flyOn(l);
      } else if (rise) rise.height = height;
    }
    mine.sort((p, q) => p.contact - q.contact);
  };
  for (const actor of input.actors) {
    const id = actor.id;
    const mine = mineOf.get(id)!;
    const { dataX, dataZ, x, z, shift } = places.get(id)!;

    /* キーパー：打たれる瞬間の構え直しと、入るシュートに合わせた動き */
    if (actor.keeper) for (const s of shotsSeen) if (s.a.actorId === id) faceShot(s, mine, x, z);

    /* 動作のあいだは、ボールに体が合う所へ寄せる */
    let prevContact = -Infinity;
    let prevYaw: number | null = null;
    let prevKick = false;
    let prevTrap = false;
    for (let k = 0; k < mine.length; k++) {
      const a = mine[k];
      if (a.clip.startsWith("sulk")) {
        // まだ動いている人は、止まってから
        const i0 = frameOf(a.zero);
        let i = i0;
        while (i < Math.min(frames - 1, i0 + STAY_WAIT) && len(x[i] - x[i - 3], z[i] - z[i - 3]) > STAY_MPS * 3 * DT) i++;
        for (const key of ["zero", "contact", "end"] as const) a[key] += (i - i0) * DT;
      }
      const next = mine.slice(k + 1).find((n) => !n.upper);
      if (/^gk_(split|step)/.test(a.clip)) {
        // キーパーの構え直しと、横への 1 歩：いまの所から、動きのとおりに動いて、そこに残る
        a.inStart = a.approach = a.zero;
        a.outStart = next ? Math.min(a.end - 0.02, Math.max(a.zero + 0.1, next.clip.startsWith("gk_step") ? next.zero : Math.max(next.seen, next.zero))) : a.end - BLEND_OUT_S;
        a.outEnd = a.outStart + BLEND_OUT_S;
        prevContact = a.zero;
        const c = clips.get(a.clip)!;
        if (c.root) {
          for (let i = frameOf(a.zero); i < frames; i++) {
            rootAt(c, timeOf(i) - a.zero, root);
            x[i] += Math.cos(a.yaw) * root[0] * a.reach;
            z[i] -= Math.sin(a.yaw) * root[0] * a.reach;
          }
        }
        continue;
      }
      let blend = BLEND_OUT_S;
      a.outStart = a.end - blend;
      const back = backOf.get(a);
      if (a.hold && back) {
        // 最後の姿のまま待つ。盤面でその人が動き出したら起き上がる
        blend = HOLD_OUT_S;
        a.outStart = back.up ?? back.from;
      } else {
        const kickOut = a.priority === 4 ? KICK_OUT_S[a.clip.slice(0, -2)] : undefined;
        if (kickOut !== undefined) {
          a.outStart = Math.min(a.outStart, a.contact + kickOut);
          blend = KICK_FADE_S;
        } else if (a.onRun) {
          a.outStart = Math.min(a.outStart, a.contact + HEAD_OUT_S);
          blend = 0.4;
        } else if (STAND_HEAD.test(a.clip) || a.clip === "throw_in") {
          a.outStart = Math.min(a.outStart, a.contact + (a.clip === "throw_in" ? THROW_OUT_S : HEAD_LAND_S));
          blend = 0.4;
        } else if (a.clip.startsWith("wall_jump")) {
          a.outStart = Math.min(a.outStart, a.contact + WALL_OUT_S);
          blend = 0.4;
        } else if (RIVAL.test(a.clip)) {
          a.outStart = Math.min(a.outStart, a.contact + RIVAL_OUT_S[a.clip.replace("_m", "")]);
          blend = 0.4;
        }
        if (back && back.from < a.outStart) a.outStart = Math.max(a.contact + 0.22, back.from);
      }
      if (next && next.zero < a.outStart + blend) a.outStart = Math.max(a.contact + 0.08, Math.min(a.outStart, next.zero));
      a.outEnd = a.outStart + blend;
      if (a.upper || !back) continue;
      const c = clips.get(a.clip)!;
      // 前の動作でボールに触れる前には、次の動作を始めない
      const runHeader = a.clip.startsWith("header_run");
      const startT = Math.max(a.zero + (runHeader ? HEAD_SKIP_S : 0), -leadIn, prevContact + 0.12, a.hook ? a.contact - HOOK_IN_S : -Infinity);
      a.inStart = Math.max(a.zero, prevContact + 0.08, runHeader ? startT - BLEND_IN_S : -Infinity);
      // それまで動いていなければ、最初から開始の場所で待つ
      let still = prevContact === -Infinity;
      const iz = clamp(Math.ceil((a.zero + leadIn) * FPS), 0, frames - 1);
      for (let i = 1; still && i <= iz; i++) if (len(dataX[i] - dataX[0], dataZ[i] - dataZ[0]) > 0.15) still = false;
      const save = a.priority === 5;
      if (ON_SPOT.test(a.clip)) {
        // いま立っている所で
        const i = frameOf(a.zero);
        a.ax = x[i];
        a.az = z[i];
      }
      if (save) a.seen = timeOf(Math.ceil((a.seen + leadIn) * FPS - 1e-6));
      if (save && a.miss) {
        // 横っ跳び：いま立っている所から跳ぶ。ボールの遠さに、横へ動く量を合わせる
        const i = frameOf(a.seen);
        const [sin, cos] = [Math.sin(a.yaw), Math.cos(a.yaw)];
        rootAt(c, a.seen - a.zero, root);
        const wide = Math.abs(root[0]);
        const far = Math.abs(cos * (a.ball!.x - x[i]) - sin * (a.ball!.z - z[i]));
        const [least, most] = SAVE_REACH[a.clip.slice(0, -2)] ?? [1, 1];
        // 動きを選んであれば（keeper.ts）、そのときの伸び縮みのまま
        if (!shotsSeen.some((s) => s.a === a)) a.reach = clamp((far - Math.abs(c.meta.ball?.[0] ?? 1) - a.miss) / Math.max(0.1, wide), least, most);
        const from = stretch(c, a.seen - a.zero, root[0], a.reach);
        a.ax = x[i] - cos * from;
        a.az = z[i] + sin * from;
      }
      // 触れる瞬間のずれが大きすぎるときは、ずれを縮める（足は届かなくなる）
      const ic = frameOf(a.contact);
      const off = len(a.ax - x[ic], a.az - z[ic]);
      const limit = a.taker ? MAX_TAKER_OFFSET_M : a.sure ? Infinity : RIVAL.test(a.clip) ? RIVAL_WAY_M[2] : MAX_OFFSET_M;
      const keep = off > limit && !save ? limit / off : 1;
      const ax = x[ic] + (a.ax - x[ic]) * keep;
      const az = z[ic] + (a.az - z[ic]) * keep;
      // 走りながら始まる動きは、立って待つことができない
      rootAt(c, 0.1, root);
      const begins = c.root ? len(root[0] - c.root[0], root[1] - c.root[1]) / 0.1 : 0;
      const settled = still && !!a.ball && !save && !comes(a) && begins < 1.5 && (a.taker || (a.contact < WAIT_S && off <= NEAR_M));
      const cs = Math.cos(a.way);
      const sn = Math.sin(a.way);
      // 動きの立ち位置に寄り切る時刻。動きの始まりまでに寄れない（まだ走り込んでいる・受けた直後など）ときは、
      // 触れる直前まで遅らせて、助走の後ろの方から入る
      const kicking = a.clip.slice(0, -2) in LAST_STEP_S;
      const ip = frameOf(prevContact);
      const waits = kicking && prevTrap && len(dataX[ic] - dataX[ip], dataZ[ic] - dataZ[ip]) < 0.3;
      const open = Math.max(-leadIn, prevContact, a.seen, waits ? a.contact - STAY_BY_S : -Infinity);
      const boost = (!a.hold && CARRY_ON[a.clip.slice(0, -2)]) || 0;
      /** 触れたあとの基準点の進む向き（動きの座標） */
      let bx = 0;
      let bz = 0;
      if (boost) {
        const hit = a.contact - a.zero;
        rootAt(c, hit, root);
        const [x0, z0] = root;
        rootAt(c, hit + 0.4, root);
        const l = len(root[0] - x0, root[1] - z0) || 1;
        bx = ((root[0] - x0) / l) * boost;
        bz = ((root[1] - z0) / l) * boost;
      }
      /** 触れるまでの残りの道のり（動きの座標）。縮める所だけの積み上げ */
      let gain = 1;
      const hit = a.contact - a.zero;
      const more = c.root && !settled && !a.hold && !save ? runUpOf(c, hit) : null;
      const clipAt = (t: number): [number, number] => {
        rootAt(c, t - a.zero, root);
        if (more && gain !== 1 && t < a.contact) {
          const f = clamp((a.contact - t) * FPS, 0, more.length / 2 - 1);
          const i = Math.floor(f);
          const j = Math.min(more.length / 2 - 1, i + 1);
          for (let k = 0; k < 2; k++) root[k] -= (gain - 1) * (more[i * 2 + k] + (more[j * 2 + k] - more[i * 2 + k]) * (f - i));
        }
        const u = Math.max(0, t - a.contact);
        // 0 から boost まで、なめらかに速くなる分の道のり
        const on = u < CARRY_ON_S ? (u * u) / (2 * CARRY_ON_S) : u - CARRY_ON_S / 2;
        const lx = stretch(c, t - a.zero, root[0], a.reach) + bx * on;
        const lz = root[1] + bz * on;
        return [ax + cs * lx + sn * lz, az - sn * lx + cs * lz];
      };
      /** 蹴ったあとは、蹴り足で着いた勢いのまま流れて、だんだん止まる */
      const glide = (kicking || a.onRun || STAND_HEAD.test(a.clip) || a.clip === "throw_in" || RIVAL.test(a.clip)) && !a.hold ? a.outStart : Infinity;
      const [gx, gz] = glide < Infinity ? clipAt(glide) : [0, 0];
      const [hx, hz] = glide < Infinity ? clipAt(glide - 0.05) : [0, 0];
      const gv = len(gx - hx, gz - hz) / 0.05;
      const stop = clamp(gv / GLIDE_DECEL, GLIDE_S[0], GLIDE_S[1]);
      /** 競った人が、着いてから、球の出た方へ歩く道のり */
      const way = (RIVAL.test(a.clip) && a.goes !== undefined && RIVAL_GO_M.find((m) => len(gx + Math.sin(a.goes!) * m - dataX[ic], gz + Math.cos(a.goes!) * m - dataZ[ic]) < RIVAL_HOME_M)) || 0;
      const veer = a.goes !== undefined && !RIVAL.test(a.clip) && gv > 0.1 ? 1 : 0;
      const bend = veer ? clamp(wrap(a.goes! - Math.atan2(gx - hx, gz - hz)), -HEAD_VEER * DEG, HEAD_VEER * DEG) : 0;
      const [vc, vs] = [Math.cos(bend) - 1, Math.sin(bend)];
      /** そのあと盤面で動かない人は、流れ終わった所から、また立つ所を直す */
      const calm = shift && !a.hold && back.from === Infinity ? frameOf(glide < Infinity ? glide + (a.leaves ? 0 : way ? RIVAL_GO_S : stop) : a.outEnd) : Infinity;
      /** 壁で跳んだ人は、着いてから、盤面の間隔まで開く */
      const opens = loosen.has(id) ? 1 : 0;
      const target = (t: number): [number, number] => {
        if (t <= glide) return clipAt(t);
        const u = Math.min(t - glide, stop);
        const k = (u - (u * u) / (2 * stop)) / 0.05;
        // 頭で合わせた人は、流れながら、球の出た方へ向きを変えていく（道のりの 2 乗で効かせ、止まる所で、ちょうど bend だけ向く）
        const q = (veer * k * k * 0.05) / stop;
        const [dx, dz] = [gx - hx, gz - hz];
        const w = way && way * smooth((t - glide) / RIVAL_GO_S);
        return [gx + dx * k + (dx * vc + dz * vs) * q + (w && Math.sin(a.goes!) * w), gz + dz * k + (dz * vc - dx * vs) * q + (w && Math.cos(a.goes!) * w)];
      };
      /** 盤面の位置からのずれと、その変わる速さ（m・m/s） */
      const offsetAt = (t: number, side: 1 | -1): [number, number, number, number] => {
        const i = frameOf(t);
        const j = clamp(i + side * 3, 0, frames - 1);
        const [px, pz] = target(timeOf(i));
        const [qx, qz] = target(timeOf(j));
        const dt = (j - i) * DT || 1;
        return [px - x[i], pz - z[i], (qx - x[j] - (px - x[i])) / dt, (qz - z[j] - (pz - z[i])) / dt];
      };
      /** その時刻の、いまの位置と速さ */
      const placeAt = (t: number): [number, number, number, number] => {
        const i = frameOf(t);
        const j = i > 3 ? i - 3 : Math.min(frames - 1, i + 3);
        const dt = (i - j) * DT;
        return [x[i], z[i], (x[i] - x[j]) / dt, (z[i] - z[j]) / dt];
      };
      let full = startT;
      let inS = DT;
      /** 走りに足して寄るか（false）、いまの所から動作の始まる所へまっすぐ向かうか（true） */
      let direct = false;
      /** full までに inS かけて寄るときの、u（0〜1）での位置 */
      const comeIn = (u: number, i: number, o: number[], p: number[] | null): [number, number] =>
        p
          ? [hermite(u, inS, p[0], p[2], o[4], o[6]), hermite(u, inS, p[1], p[3], o[5], o[7])]
          : [x[i] + hermite(u, inS, 0, 0, o[0], o[2]), z[i] + hermite(u, inS, 0, 0, o[1], o[3])];
      /** 動作へ入る所：盤面からのずれとその速さ、続けて、場所そのものとその速さ */
      const entry = (t: number): number[] => {
        // 蹴る動きの始まりから入るときは、先の方で速さを測る（走りながら始まる）
        const side = kicking && t - 3 * DT < a.zero ? 1 : -1;
        const o = offsetAt(t, side);
        const i = frameOf(t);
        const j = clamp(i + side * 3, 0, frames - 1);
        const [px, pz] = target(timeOf(i));
        const [qx, qz] = target(timeOf(j));
        const dt = (i - j) * DT || 1;
        return [...o, px, pz, (px - qx) / dt, (pz - qz) / dt];
      };
      if (save) {
        // キーパーは、打たれたのを見てから動く。跳ぶときは、すぐ動きに乗る。捕るときは、触れる少し前までに寄る
        a.inStart = Math.max(a.inStart, a.seen);
        const by = LEGS_BY[a.clip];
        // 近くから打たれて間が無いときは、触れる瞬間まで寄っている
        const early = by === undefined ? 0.1 : Math.min(by, Math.max(0, a.contact - a.seen - LEGS_MIN_S));
        full = timeOf(clamp(a.miss ? frameOf(a.seen) + 9 : frameOf(a.contact - early), frameOf(a.seen) + 6, frames - 1));
        inS = full - a.seen;
        if (!a.miss) {
          // 見てからでは間に合わない分は、打たれる前に、打つ人とゴールの間へ立つ所を直しておく
          const [ox, oz] = offsetAt(full, -1);
          const way = len(ox, oz);
          const near = way - (inS * inS * SIDE_ACC) / 6;
          if (near > 0.03) {
            const to = a.seen - REACT_S - SET_S[1];
            const from = Math.max(-leadIn, to - SET_S[0]);
            for (let i = 0; i < frames; i++) {
              const w = (smooth((timeOf(i) - from) / Math.max(0.3, to - from)) * (back.from < Infinity ? 1 - smooth((timeOf(i) - back.from) / back.dur) : 1) * near) / way;
              x[i] += ox * w;
              z[i] += oz * w;
            }
          }
          // 立ったまま捕る所まで離れていれば、横へ踏んで寄りながら、腕を構える
          if (by !== undefined && Math.min(way, way - near) > LEGS_FROM_M) a.legs = a.seen + inS * 0.8;
        }
      } else if (!settled) {
        /** 寄り始めるときの体の向き。続けてボールに触る人は、その動作の向き。ほかの人は、ボールの方 */
        const facing = (t: number): number => {
          if (prevYaw !== null && t < prevContact + 1) return prevYaw;
          const i = frameOf(t);
          return Math.atan2(roughX[i] - x[i], roughZ[i] - z[i]);
        };
        /** 盤面の走りの、いちばん速いところ。これより遅く寄れても、得にはしない（描いた走りより早く、そろそろと寄らない） */
        let drawn = 0;
        if (!jumps(a)) for (let i = frameOf(Math.max(open, a.contact - RUN_BACK_S)) + 6; i <= ic; i += 3) drawn = Math.max(drawn, len(x[i] - x[i - 6], z[i] - z[i - 6]) / (6 * DT));
        /** 出だしと終わりの加速（つなぐ相手の速さに、どれだけ急に合わせるか） */
        const joltOf = (at: number, o: number[], p: number[] | null): number => {
          const [s0, s1, e0, e1] = p ? [p[2], p[3], o[6], o[7]] : [0, 0, o[2], o[3]];
          const dx = p ? o[4] - p[0] : o[0];
          const dz = p ? o[5] - p[1] : o[1];
          const [ax0, az0] = [((6 * dx) / inS - 4 * s0 - 2 * e0) / inS, ((6 * dz) / inS - 4 * s1 - 2 * e1) / inS];
          const [ax1, az1] = [((-6 * dx) / inS + 2 * s0 + 4 * e0) / inS, ((-6 * dz) / inS + 2 * s1 + 4 * e1) / inS];
          if (p) return Math.max(len(ax0, az0), len(ax1, az1));
          // 走りに足して寄るときは、もとの走りの加速も入れる
          let most = 0;
          for (let k = 0; k <= 4; k++) {
            const i = clamp(frameOf(at - inS + (inS * k) / 4), JOLT, frames - 1 - JOLT);
            const by = (JOLT * DT) ** 2;
            most = Math.max(most, len(ax0 + ((ax1 - ax0) * k) / 4 + (x[i + JOLT] - 2 * x[i] + x[i - JOLT]) / by, az0 + ((az1 - az0) * k) / 4 + (z[i + JOLT] - 2 * z[i] + z[i - JOLT]) / by));
          }
          return most;
        };
        /** 寄る間の、いちばん速いところ。走ってきてそのまま蹴る人が、途中で遅くなる・戻るなら、そのぶんを足す。助走は、だんだん速くなる */
        const rise = comes(a);
        const effort = (at: number, o: number[], p: number[] | null): number => {
          const n = 12;
          const i0 = frameOf(at - inS);
          const v0 = placeAt(at - inS);
          const into = len(o[6], o[7]);
          const least = a.onRun ? Math.min(len(v0[2], v0[3]), into) * 0.8 : 0;
          let top = 0;
          let way = 0;
          let sag = 0;
          let low = Infinity;
          let lx = x[i0];
          let lz = z[i0];
          for (let k = 0; k <= n; k++) {
            const [px, pz] = comeIn(k / n, frameOf(at - inS + (inS * k) / n), o, p);
            if (k) {
              const v = (len(px - lx, pz - lz) * n) / inS;
              if (v > top) {
                top = v;
                way = Math.atan2(px - lx, pz - lz);
              }
              sag = Math.max(sag, top - v);
              if (into > 0.5) low = Math.min(low, ((((px - lx) * o[6] + (pz - lz) * o[7]) / into) * n) / inS);
            }
            lx = px;
            lz = pz;
          }
          const jolt = joltOf(at, o, p);
          // 速く寄ると、進む方へ向き直り、着いてからまた向き直る。まっすぐ向くより余計に回るぶん
          const [y0, y1] = [facing(at - inS), a.way];
          const round = Math.abs(wrap(way - y0)) + Math.abs(wrap(y1 - way)) - Math.abs(wrap(y1 - y0));
          const spin = clamp((top - FACE_MPS) / 0.8, 0, 1) * Math.max(0, round / (90 * DEG) - 1);
          return Math.max(top, drawn) + Math.max(0, top - 6) * 2 + Math.max(0, jolt - 5) * 0.35 + (least > 1 ? Math.max(0, least - low) * 3 : 0) + spin * 1.6 + (rise ? sag * RUN_UP_SAG : 0);
        };
        /** 寄る道が、描いた線を外れる量（m）。動作の始まる所そのものが線から離れている分は、少しだけ数える */
        const stray = (at: number, o: number[], p: number[] | null): number => {
          const n = 12;
          const from = frameOf(at - inS);
          const way = Array.from({ length: n + 1 }, (_, k) => comeIn(k / n, frameOf(at - inS + (inS * k) / n), o, p));
          for (const k of [0.5, 1]) way.push(target(at + (a.contact - at) * k));
          let own = Infinity;
          for (let i = from; i <= ic; i += 6) own = Math.min(own, len(x[i] - o[4], z[i] - o[5]));
          let most = 0;
          for (let k = 1; k <= n; k++) {
            const i = frameOf(at - inS + (inS * k) / n);
            let near = Infinity;
            for (let j = 1; j < way.length; j++) {
              const [ax, az] = way[j - 1];
              const [ux, uz] = [way[j][0] - ax, way[j][1] - az];
              const w = clamp(((x[i] - ax) * ux + (z[i] - az) * uz) / Math.max(1e-9, ux * ux + uz * uz), 0, 1);
              near = Math.min(near, len(x[i] - ax - ux * w, z[i] - az - uz * w));
            }
            most = Math.max(most, near - (own * k) / n - STRAY_M);
          }
          return most + Math.max(0, own - STRAY_M) * STRAY_OWN;
        };
        // 早く入るほど助走が見える。無理な速さになる・蹴る人が助走のために遠回りするなら、遅く入る
        let best = Infinity;
        let pick = { full, inS, direct, gain };
        const snap = kicking && a.contact - open < SNAP_S;
        const pole = kicking && a.ball ? poleBy(a.ball) : null;
        /** 寄る間と、蹴るまでに、旗に近すぎる量 */
        const graze = (at: number, o: number[], p: number[] | null): number => {
          let lack = 0;
          for (let k = 0; k <= 12; k++) lack = Math.max(lack, poleLack(pole!, ...comeIn(k / 12, frameOf(at - inS + (inS * k) / 12), o, p)));
          for (let t = at; t < a.contact + 0.2; t += 0.05) lack = Math.max(lack, poleLack(pole!, ...target(t)));
          return lack;
        };
        const last = Math.max(startT, a.contact - (snap ? SNAP_JOIN_S : JOIN_S[a.clip] ?? JOIN_DEFAULT_S));
        const swung = prevKick ? prevContact + FOLLOW_S : -Infinity;
        const step = kicking ? a.contact - JOIN_KICK_S : Infinity;
        /** すでに速く走っている人・走り終わるところの人は、ボールが蹴られる前から、走る先を少しずつ合わせておける */
        let first = open;
        if (Number.isFinite(a.seen)) {
          const least = Math.max(-leadIn, prevContact);
          const runs = (t: number) => len(...(placeAt(t).slice(2) as [number, number])) > RUNNING_MPS;
          let t = a.seen;
          for (let k = 0; k < ENDING_N && !runs(t) && t - 0.2 >= least; k++) t -= 0.2;
          if (runs(t)) for (let k = 0; k < 20 && t - 0.2 >= least && runs(t); k++) first = t -= 0.2;
        }
        // 動作へ入る時刻は、格子の上に置く（間に置くと、つなぎ目で 1 コマだけ速さが飛ぶ）
        for (let near = startT; ; near = Math.min(last, near + 0.06)) {
          const at = Math.min(timeOf(frames - 1), timeOf(Math.ceil((near + leadIn) * FPS - 1e-6)));
          for (const g of more ? (snap ? SNAP_STRETCH : STRETCH) : [1]) {
            gain = g;
            const o = entry(at);
            const early = (at - startT) * 2.5 + (kicking ? Math.max(0, at - step) * 8 + Math.max(0, len(o[0], o[1]) - 1.5) * 1.5 : 0) + Math.abs(1 - g) * 1.6;
            for (const want of COME_S) {
              inS = Math.max(0.1, Math.min(want, at - first));
              for (const p of [null, placeAt(at - inS)]) {
                let score = effort(at, o, p) + early + inS * 0.4 + (p ? 0.8 : 0) + Math.max(0, open - at + inS) * 0.8 + Math.max(0, swung - at + inS) * 12 + (pole ? graze(at, o, p) * 12 : 0);
                if ((drawn > 1 || first < open - 1e-6) && score < best - 1e-6) score += stray(at, o, p) * STRAY_COST;
                if (score < best - 1e-6) {
                  best = score;
                  pick = { full: at, inS, direct: !!p, gain };
                }
              }
              if (inS < want) break;
            }
          }
          if (near >= last - 1e-6) break;
        }
        ({ full, inS, direct, gain } = pick);
        const form = quick.get(a);
        if (form) {
          // 間に合わない助走なら、反対の足と小さい振りを 1 つずつ試して、いちばん楽な形にする
          const { seats, rough } = form;
          const [o, p] = [entry(full), direct ? placeAt(full - inS) : null];
          const jolt = joltOf(full, o, p);
          const calm = !form.n && jolt <= HASTE[seats[0].clip.startsWith("shot") || form.weak > 0 ? 1 : 0];
          rough[form.n] = jolt + stray(full, o, p) * STRAY_COST + (form.n ? HASTE_LESS : 0) + (a.clip.startsWith("pass") ? form.weak : 0);
          const n = calm ? 0 : rough.length < seats.length ? rough.length : rough.indexOf(Math.min(...rough));
          if (n !== form.n) {
            form.n = n;
            Object.assign(a, seats[n]);
            k--;
            continue;
          }
        }
        if (full > startT + 1e-6) a.inStart = Math.max(a.inStart, full - BLEND_IN_S);
      }
      a.approach = settled ? -Infinity : full - inS;
      if (settled && a.clip === "throw_in") {
        // 始まる前から、ボールを両手で持って待つ
        a.inStart = -Infinity;
        const h = throwHold.get(a);
        if (h) h.from = -Infinity;
      }
      prevContact = a.contact;
      prevYaw = a.yaw;
      prevKick = kicking;
      prevTrap = a.clip.startsWith("trap");
      // 寄るときも離れるときも、ずれの方をなめらかに足し引きする（走っている間は、走る速さに乗る）
      const on = entry(full);
      if (back.from < Infinity) back.from = onGrid(back.from);
      const from = direct ? placeAt(a.approach) : null;
      if (back.from < Infinity) {
        // 受けた所で折り返す走りは、折り返したあとの速さで、始めから走っていたと見る（折り返しの急な加速を、持ち込まない）
        const i = frameOf(back.from);
        const m = Math.min(i + BACK_TURN, frames - 4);
        if (m > i + 2) {
          const [vx, vz] = [(x[m + 3] - x[m]) / (3 * DT), (z[m + 3] - z[m]) / (3 * DT)];
          if (len(vx - (x[i + 2] - x[i]) / (2 * DT), vz - (z[i + 2] - z[i]) / (2 * DT)) > BACK_TURN_ACC * (m - i) * DT)
            for (let j = i; j < m; j++) [x[j], z[j]] = [x[m] - vx * (m - j) * DT, z[m] - vz * (m - j) * DT];
        }
      }
      const off0 = back.from < Infinity ? offsetAt(back.from, 1) : on;
      // 蹴った勢いと逆へ走り出すときほど、時間をかけて戻る（走り出しの加速に足される）
      if (back.from < Infinity) while (back.dur < back.most && len(6 * off0[0] + 4 * back.dur * off0[2], 6 * off0[1] + 4 * back.dur * off0[3]) > BACK_ACC * back.dur ** 2) back.dur += 0.05;
      for (let i = 0; i < frames; i++) {
        const t = timeOf(i);
        if (t < a.approach || t > back.from + back.dur) continue;
        if (t < full && !settled) {
          [x[i], z[i]] = comeIn((t - a.approach) / inS, i, on, from);
        } else if (t > back.from) {
          const u = (t - back.from) / back.dur;
          x[i] += hermite(u, back.dur, off0[0], off0[2], 0, 0);
          z[i] += hermite(u, back.dur, off0[1], off0[3], 0, 0);
        } else {
          [x[i], z[i]] = target(t);
          if (i > calm) {
            const w = smooth((i - calm) / (a.leaves ? 16 : 50));
            x[i] += (shift!.x[i] - shift!.x[calm] + opens * (dataX[i] - dataX[ic])) * w;
            z[i] += (shift!.z[i] - shift!.z[calm] + opens * (dataZ[i] - dataZ[ic])) * w;
          }
        }
      }
    }
  }

  for (const a of actions) {
    if (a.priority !== 4 || a.taker || !a.ball) continue;
    // そこに、もう球が止まっている間だけ
    const lies = pins.filter((p) => len(p.x - a.ball!.x, p.z - a.ball!.z) < 0.5);
    passBy(a, places.get(a.actorId)!, frameOf(a.approach), frameOf(a.contact), (i) => lies.some((p) => timeOf(i) > p.start - 0.1 && timeOf(i) < p.end));
  }

  /** その場で止まる悔しがり方をやめて、ほかの形にする */
  const moveOn = (id: string, mood: Mood) => {
    moods.get(id)!.mood = mood;
    const own = mineOf.get(id)!;
    const a = own.find((m) => ON_SPOT.test(m.clip));
    if (!a) return;
    own.splice(own.indexOf(a), 1);
    actions.splice(actions.indexOf(a), 1);
  };

  /** 倒れた・ひざをついたキーパーの体の広がり。まわりの人は、手足の先までよけて通る */
  const sprawls = new Map<string, Sprawl>();
  for (const { id } of input.actors.filter((a) => a.keeper)) {
    const own = mineOf.get(id)!.filter((a) => !a.upper);
    const { x, z } = places.get(id)!;
    const low = sprawlOf(x, z, (i) => {
      const t = timeOf(i);
      const a = own.findLast((o) => t >= o.inStart && t < o.outEnd);
      const clip = a && clips.get(a.clip);
      return a && clip ? { clip, u: t - a.zero, yaw: a.yaw } : null;
    });
    if (low) sprawls.set(id, low);
  }
  // すぐそばにキーパーが倒れている人は、その場にしゃがまない
  for (const [id, m] of moods) {
    if (!m.mood.body || !sprawls.size) continue;
    const { x, z } = places.get(id)!;
    const i = frameOf(m.at + 1.2);
    if ([...sprawls.values()].some((s) => s.far[i] && offSprawl(s, i, x[i], z[i]) < SPRAWL_SULK_M)) moveOn(id, dealMood(id, x[i], z[i], false));
  }

  /* 決めた人は、外へ走り抜けて喜ぶ。近くの味方は、追いかけて集まる */
  let joys = new Map<string, Joy>();
  if (joyful && last?.by && places.has(last.by) && !actorById.get(last.by)!.keeper) {
    const runner = (id: string, t: number): Runner => {
      const out = mineOf.get(id)!.reduce((m, a) => (a.upper || a.contact > last.at + 0.3 ? m : Math.max(m, a.outStart + 0.05)), t);
      const from = frameOf(out);
      const { x, z } = places.get(id)!;
      return { id, from, yaw: Math.atan2(roughX[from] - x[from], roughZ[from] - z[from]) };
    };
    /** 最後のパスを出した人 */
    const passer = actions.reduce<PlanAction | null>((m, a) => (a.ball && !a.upper && a.actorId !== last.by && a.contact < last.start && (!m || a.contact > m.contact) ? a : m), null)?.actorId;
    joys = celebrate({
      frames,
      places,
      keepers: new Set(input.actors.filter((a) => a.keeper).map((a) => a.id)),
      sprawls,
      hero: runner(last.by, last.at + JOY_S),
      mates: chasers.map((id) => runner(id, last.at + (id === passer ? PASSER_S : CHASE_S[0] + CHASE_S[1] * hash(id, 43)))),
      far: [...fans]
        .filter(([id]) => !actorById.get(id)!.keeper)
        .map(([id, f]) => {
          const [jump, soon] = GLAD_GO_S;
          if (f.near) return { ...runner(id, last.at + RUN_IN_S[0] + RUN_IN_S[1] * hash(id, 43)), luck: hash(id, 49), near: true };
          const from = frameOf(f.at + (f.clip.startsWith("cheer") ? jump : soon * (0.4 + hash(id, 48))));
          const { x, z } = places.get(id)!;
          return { id, from, yaw: Math.atan2(roughX[from] - x[from], roughZ[from] - z[from]), luck: hash(id, 49), near: false };
        }),
      sad: [...moods].map(([id, { at, mood }]) => ({ ...runner(id, at + (mood.after ?? WALL_AFTER_S)), luck: hash(id, 49), walk: mood.walk || (wallIds.has(id) ? WALL_WALK_M : 0), soon: runner(id, last.at + MOOD_NEAR_S).from })),
      goalZ: last.z,
      goalW: sit.goalW,
      halfW: sit.halfW,
      halfL: sit.halfL,
    });
    // 抱き合う人は、寄り切る少し前から腕を広げて、着いたら、脚と腰も動きに乗せる
    for (const [id, { hug, from }] of joys) {
      // 輪が近くに来た人は、その場で止まらずに、離れていく
      const sad = moods.get(id)?.mood;
      if (sad?.body) moveOn(id, { stand: sad.stand, walk: 1 });
      // その場で跳び上がった人は、歩き出すときに、その動きから抜ける
      for (const a of mineOf.get(id)!) {
        if (!a.clip.startsWith("cheer") || a.outStart < timeOf(from)) continue;
        a.outStart = timeOf(from);
        a.outEnd = a.outStart + CHEER_OUT_S;
      }
      if (!hug) continue;
      const t = timeOf(hug.at);
      const a = add(id, hug.clip, t, null, hug.yaw, 2);
      if (!a) continue;
      a.ax = hug.x;
      a.az = hug.z;
      a.approach = a.inStart = t - HUG_IN_S;
      a.legs = t - HUG_LEGS_S;
      a.outStart = a.outEnd = Infinity;
      mineOf.get(id)!.push(a);
    }
  }

  const dodgeAt = (y: number) => DODGE_M[0] + (DODGE_M[1] - DODGE_M[0]) * smooth((y - 0.4) / 0.4);
  /** どのコマで、どこを、どの高さで球が通るか（飛ぶ・転がる球の全部。x が NaN のコマは、体に当たる高さの球が無い） */
  const passing = (): [Float32Array, Float32Array, Float32Array] => {
    const [allX, allY, allZ] = [new Float32Array(frames).fill(NaN), new Float32Array(frames), new Float32Array(frames)];
    const air: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
    const p = { x: 0, y: 0, z: 0 };
    for (const f of [...flights, ...free]) {
      for (let i = frameOf(f.start) + 4; i < frameOf(f.end); i++) {
        if ("net" in f) readFree(f, timeOf(i), p);
        else ballPosition(air, timeOf(i), p);
        if (p.y < 2) [allX[i], allY[i], allZ[i]] = [p.x, p.y, p.z];
      }
    }
    return [allX, allY, allZ];
  };
  /** 飛んでくる・転がってくるボールの通り道に立っている人は、半歩よける（盤面では、記号の上を線が通っていることがある）。動かした人を返す。soon = 蹴られて何コマ目から見るか、slack = 見のがす量（m） */
  const dodge = (list: (BallFlight | FreeBall)[], still: (id: string) => boolean, soon = 4, slack = 0): Set<string> => {
    const moved = new Set<string>();
    const air: BallCourse = { rest: first, flights, pins: [], carries: [], lifts, free: [] };
    const p = { x: 0, y: 0, z: 0 };
    const [allX, allY, allZ] = passing();
    for (const f of list) {
      const from = frameOf(f.start) + soon;
      const to = frameOf(f.end) - 1;
      const path: [number, number, number][] = [];
      for (let i = from; i <= to; i++) {
        if ("net" in f) readFree(f, timeOf(i), p);
        else ballPosition(air, timeOf(i), p);
        path.push([p.x, p.y, p.z]);
      }
      for (const a of input.actors) {
        if (still(a.id)) continue;
        const mine = mineOf.get(a.id)!;
        // 蹴る人・受ける人・運ぶ人は、ボールに合わせて動いている
        if (mine.some((m) => m.ball && !m.upper && m.contact > f.start - 0.3 && m.contact < f.end + 0.6)) continue;
        if (runs.some((r) => r.id === a.id && r.start < f.end + 0.2 && r.end > f.start - 0.2)) continue;
        const { x, z } = places.get(a.id)!;
        let least = Infinity;
        let m = -1;
        path.forEach(([px, py, pz], k) => {
          const d = len(px - x[from + k], pz - z[from + k]);
          if (d < least && py < 2) [least, m] = [d, from + k];
        });
        // 通る瞬間に跳んでいる（動作の中の）人は、そのまま。あとからよけない
        if (m < 0 || least >= dodgeAt(2) + DODGE_STRIDE_M || freeAt(mine, timeOf(m)) < 0.5) continue;
        const [q0, q1] = [path[Math.max(0, m - from - 2)], path[Math.min(path.length - 1, m - from + 2)]];
        const v = len(q1[0] - q0[0], q1[2] - q0[2]);
        if (v < 0.02) continue;
        const [nx, nz] = [(q1[2] - q0[2]) / v, (q0[0] - q1[0]) / v];
        const [mA, mB] = [Math.max(0, m - 2), Math.min(frames - 1, m + 2)];
        const cross = Math.abs((x[mB] - x[mA]) * nx + (z[mB] - z[mA]) * nz) / ((mB - mA) * DT);
        const need = dodgeAt(path[m - from][1]) + DODGE_STRIDE_M * smooth((cross - 1) / 3);
        if (least >= need) continue;
        const side = (x[m] - path[m - from][0]) * nx + (z[m] - path[m - from][2]) * nz;
        const dir = Math.abs(side) > 0.05 ? Math.sign(side) : hash(a.id, 51) < 0.5 ? -1 : 1;
        const short = need - Math.abs(side);
        if (short <= slack) continue;
        const next = Math.min(frames, ...mine.filter((o) => !o.upper && o.contact > timeOf(m)).map((o) => frameOf(Math.max(o.approach, o.inStart - 0.6))));
        const able = freeOf((i) => freeAt(mine, timeOf(i)), frames);
        if (slack && able[m] < 0.5) continue;
        const step = (move: number, ramp: number, i: number) => move * smooth((i - m + 3 + ramp) / ramp) * (1 - smooth((i - Math.max(m + 6, next - 50)) / 50)) * able[i];
        /* 近い側へよける。その途中や、よけた先で、続けて蹴られる別の球の道に入るなら、反対の側へよけるか、すばやくよける */
        let [move, ramp, least2] = [0, 1, Infinity];
        for (const [to, quick] of [[dir * short, 1], [-dir * (need + Math.abs(side)), 1], [dir * short, 0.62]]) {
          const r = Math.round((0.5 + 0.6 * Math.abs(to)) * quick * FPS);
          let bad = 0;
          for (let i = Math.max(0, m - 3 - r); i < Math.min(frames, m + 60); i++) {
            if (!(allX[i] === allX[i])) continue;
            const w = step(to, r, i);
            bad = Math.max(bad, dodgeAt(allY[i]) - len(allX[i] - x[i] - nx * w, allZ[i] - z[i] - nz * w));
          }
          if (bad < least2 - 0.06) [move, ramp, least2] = [to, r, bad];
        }
        for (let i = Math.max(0, m - 3 - ramp); i < frames; i++) {
          const w = step(move, ramp, i);
          x[i] += nx * w;
          z[i] += nz * w;
        }
        moved.add(a.id);
      }
    }
    return moved;
  };
  /** いちばん強い加速（毎秒毎秒 m。4 コマの前後で） */
  const harsh = (p: { x: Float32Array; z: Float32Array }): number => {
    let m = 0;
    for (let i = 4; i < frames - 4; i++) m = Math.max(m, len(p.x[i + 4] - 2 * p.x[i] + p.x[i - 4], p.z[i + 4] - 2 * p.z[i] + p.z[i - 4]) / (4 * DT) ** 2);
    return m;
  };
  /** だれかがそばを通る、コーナーの旗。動かない、細い物として、よけてもらう */
  const poles = () =>
    [1, -1].flatMap((sx) => [1, -1].map((sz) => [sx * sit.halfW, sz * sit.halfL])).flatMap(([px, pz]) => {
      const near = [...places.values()].some(({ x, z }) => x.some((v, i) => i % 6 === 0 && len(v - px, z[i] - pz) < POLE_M[0]));
      return near ? [{ x: new Float32Array(frames).fill(px), z: new Float32Array(frames).fill(pz), free: () => 0, hugs: Infinity, thin: true }] : [];
    });
  /** 倒れたキーパーの体。本人（of）のほかは、みなよける */
  const lying = () => [...sprawls].map(([id, s]) => ({ x: s.x, z: s.z, free: () => 0, hugs: Infinity, lies: s, of: input.actors.findIndex((a) => a.id === id) }));
  /** がっかりしている人のそばを、喜んで走る人は、大きくよける（low）。それで急に折れる人が出るなら、半分ずつよける形でやり直す */
  const apartAll = () => {
    const was = input.actors.map((a) => ({ x: places.get(a.id)!.x.slice(), z: places.get(a.id)!.z.slice() }));
    const go = (low: boolean) =>
      makeWay([...input.actors.map((a) => ({ ...places.get(a.id)!, free: (i: number) => freeAt(mineOf.get(a.id)!, timeOf(i), true), hugs: joys.get(a.id)?.hug?.near ?? Infinity, low: low && moods.has(a.id) ? frameOf(last!.at + MOOD_S[0]) : Infinity })), ...lying(), ...poles()]);
    go(true);
    if (!moods.size || !input.actors.some((a, k) => harsh(places.get(a.id)!) > Math.max(WAY_ACC, harsh(was[k]) + 1))) return;
    input.actors.forEach((a, k) => {
      places.get(a.id)!.x.set(was[k].x);
      places.get(a.id)!.z.set(was[k].z);
    });
    go(false);
  };
  /** 線も用も無い味方が、運ぶ人に道をあける。近い側へ。道の真ん中にいる人は、人の少ない側へ */
  const stepAside = (r: (typeof runs)[number]) => {
    const { x: rx, z: rz } = places.get(r.id)!;
    const [s, e] = [frameOf(r.go), frameOf(r.end)];
    for (const a of input.actors) {
      if (a.id === r.id || a.keeper || a.side !== actorById.get(r.id)!.side) continue;
      const { x, z } = places.get(a.id)!;
      const gap = (i: number) => len(x[i] - rx[i], z[i] - rz[i]);
      let m = s;
      for (let i = s; i <= e; i += 2) if (gap(i) < gap(m)) m = i;
      const [m0, m1] = [Math.max(0, m - 4), Math.min(frames - 1, m + 4)];
      const [vx, vz] = [rx[m1] - rx[m0], rz[m1] - rz[m0]];
      const v = len(vx, vz);
      const room = m - 8 - s - 12;
      if (gap(m) > ASIDE_M || room < 24 || v < 0.2) continue;
      const mine = mineOf.get(a.id)!.filter((o) => !o.upper);
      const next = Math.min(leaveAt(a.id, Math.max(0, timeOf(m) - 2)), ...mine.filter((o) => o.outEnd > timeOf(m) - 2).map((o) => Math.min(o.approach, o.inStart)));
      if (next < timeOf(m) + 1) continue;
      const [nx, nz] = [vz / v, -vx / v];
      const lat = (x[m] - rx[m]) * nx + (z[m] - rz[m]) * nz;
      const near = lat < 0 ? -1 : 1;
      const crowd = (move: number) => input.actors.reduce((sum, o) => (o.id === a.id || o.id === r.id ? sum : sum + Math.max(0, 1.6 - len(x[m] + nx * move - places.get(o.id)!.x[m], z[m] + nz * move - places.get(o.id)!.z[m]))), Math.abs(move) * 0.3);
      const [to, over] = [near * ASIDE_M - lat, -near * ASIDE_M - lat];
      const want = Math.abs(lat) < 0.5 && crowd(over) < crowd(to) ? over : to;
      const ramp = Math.min(room, Math.round(Math.sqrt((6 * Math.abs(want)) / ASIDE_ACC) * FPS));
      if (ramp < 1) continue;
      const move = Math.sign(want) * Math.min(Math.abs(want), (ASIDE_ACC * (ramp * DT) ** 2) / 6);
      for (let i = m - 8 - ramp; i < frames; i++) {
        const w = move * smooth((i - m + 8 + ramp) / ramp) * (1 - smooth((timeOf(i) - next + 1.4) / 1.3));
        x[i] += nx * w;
        z[i] += nz * w;
      }
    }
  };
  runs.forEach(stepAside);
  dodge([...flights, ...free], () => false);
  apartAll();
  // 人をよけて、球の道へ戻された人は、もう一度
  if (dodge([...flights, ...free], () => false).size) apartAll();
  const [skimX, skimY, skimZ] = passing();
  /** 人の足で出せる速さの変わり方にする */
  const ease = (id: string): void => {
    const mine = mineOf.get(id)!;
    /** そこに立つと、通る球に近すぎる量（m）。自分が触る・運ぶ球は見ない */
    const grazed = (i: number, x: number, z: number): number => {
      if (!(skimX[i] === skimX[i])) return 0;
      const lack = dodgeAt(skimY[i]) - len(skimX[i] - x, skimZ[i] - z);
      return lack <= 0 || mine.some((m) => m.ball && !m.upper && Math.abs(m.contact - timeOf(i)) < 0.6) || runs.some((q) => q.id === id && timeOf(i) > q.start - 0.2 && timeOf(i) < q.end + 0.2) ? 0 : lack;
    };
    gentle(places.get(id)!, (i) => freeAt(mine, timeOf(i)) < 0.5, grazed);
  };
  for (const a of input.actors) {
    const hits = mineOf.get(a.id)!.filter((m) => !m.upper).map((m) => frameOf(m.contact));
    ease(a.id);
    soften(places.get(a.id)!, hits);
    // 抱き合っている人は、終わりまで揺れている。まだ寄ってくる味方は、いっせいに同じ減り方で止まらないように、人ごとに違う長さで止まる
    const joy = joys.get(a.id);
    if (!joy?.hug) settle(places.get(a.id)!, joy?.glad ? Math.round(GLAD_SETTLE[0] + GLAD_SETTLE[1] * hash(a.id, 55)) : SETTLE_FRAMES);
  }

  /* ---------- 4. 足の運びと、運ぶボールの道すじ ---------- */
  const course: BallCourse = { rest: { x: first.x, z: first.z }, flights, pins, carries: [], lifts, free };
  const bx = new Float32Array(frames);
  const by = new Float32Array(frames);
  const bz = new Float32Array(frames);
  const bv = { x: 0, y: BALL_R, z: 0 };
  const seeBall = () => {
    for (let i = 0; i < frames; i++) {
      const t = timeOf(i);
      ballPosition(course, t, bv);
      bx[i] = bv.x;
      // 手で持っているボールは、胸の高さで見る
      by[i] = holds.some((h) => t >= h.from && t < h.to) ? 1.3 : bv.y;
      bz[i] = bv.z;
    }
  };
  /** その人が見る所。ふだんはボール。喜んで走る人は、行く先か、決めた人 */
  const watched = (id: string): { x: Float32Array; z: Float32Array } => {
    const joy = joys.get(id);
    if (!joy) return { x: bx, z: bz };
    const [x, z] = [bx.slice(), bz.slice()];
    const start = joy.from - joy.lead;
    for (let i = Math.max(0, start); i < frames; i++) {
      const w = smooth((i - start) / 20);
      const j = Math.max(i, joy.from);
      x[i] += (joy.lookX[j] - x[i]) * w;
      z[i] += (joy.lookZ[j] - z[i]) * w;
    }
    return { x, z };
  };
  /** 跳んだだけの人は、球が抜けたら、着く前から体をひねって追う（足が宙にある間だけ） */
  const twistOf = (a: PlanAction): FootAction["twist"] => {
    const info = a.ball || !/jump/.test(a.clip) ? null : clipInfo(clips.get(a.clip)!);
    if (!info) return undefined;
    const { x, z } = places.get(a.actorId)!;
    const side = (t: number): number => {
      const i = frameOf(t);
      return wrap(Math.atan2(bx[i] - x[i], bz[i] - z[i]) - a.yaw) / DEG;
    };
    const spans = info.spans.flat();
    const up = spans.reduce((m, s) => (a.zero + s.to < a.contact ? Math.max(m, a.zero + s.to) : m), a.inStart);
    const to = spans.reduce((m, s) => (a.zero + s.from > a.contact ? Math.min(m, a.zero + s.from) : m), a.outStart);
    let from = to;
    while (from > up && Math.abs(side(from)) > AIR_TWIST[2]) from -= DT;
    return Math.abs(side(to)) > AIR_TWIST[2] && to - from > 0.08 ? { from, to, by: Math.sign(side(from + DT)) * Math.min(AIR_TWIST[0], AIR_TWIST[1] * (to - from)) * (0.7 + 0.5 * hash(a.actorId, 71)) * DEG } : undefined;
  };
  const footwork = (actor: PlanActor): Footwork => {
    const { id } = actor;
    const { x, z } = places.get(id)!;
    const eye = watched(id);
    const stiff = actor.keeper || wallIds.has(id);
    return planFootwork({
      frames,
      leadIn,
      x,
      z,
      ballX: eye.x,
      ballZ: eye.z,
      kicks: actor.keeper || !flights.length ? [] : [...flights.map((f) => f.start), over],
      actions: mineOf
        .get(id)!
        .filter((a) => !a.upper)
        .map((a): FootAction => ({ clip: clips.get(a.clip)!, zero: a.zero, contact: a.contact, from: Math.max(a.inStart, a.legs), to: a.outStart, yaw: a.yaw, flows: (a.priority === 4 && !a.hold) || a.onRun || STAND_HEAD.test(a.clip), open: wrap(a.yaw - a.way), steps: a.legs > a.inStart, hook: a.hook, loose: /^(poke|block)/.test(a.clip), twist: twistOf(a) })),
      clips,
      opens: [...runs.filter((r) => r.id === id && r.take).map((r) => ({ from: r.start - 0.9, to: r.start + 0.12 })), ...hauls.filter((h) => h.id === id).map((h) => ({ ...h, along: true }))],
      keeper: actor.keeper,
      tight: stiff,
      jitter: stiff ? 0 : (hash(id, 7) - 0.5) * 44 * DEG,
      yaw0: actor.yaw,
      seed: hash(id, 3),
    });
  };
  const stepsOf = new Map<string, Footwork>();
  const touchesOf = new Map<string, Touch[]>();
  // 運ぶ人の足の運びを先に決めて、その足が届く所でボールに触る
  for (const r of runs) {
    const { x, z } = places.get(r.id)!;
    const start = Math.max(-leadIn, r.start);
    const until = Math.min(r.end, timeOf(frames - 1));
    // 仮の道すじ：体の少し前（立っている間・横へ動く間に、どちらを向くかだけに使う）
    const n = Math.max(2, Math.ceil((until - start) * FPS) + 1);
    const mx = new Float32Array(n);
    const mz = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const t = start + k * DT;
      const i = frameOf(t);
      const h = headingAt(r.id, Math.max(t, r.go + 0.3), actorById.get(r.id)!.yaw);
      const w = r.from ? smooth((t - r.go) / 0.5) : 1;
      mx[k] = (r.from?.x ?? 0) * (1 - w) + (x[i] + Math.sin(h) * 0.7) * w;
      mz[k] = (r.from?.z ?? 0) * (1 - w) + (z[i] + Math.cos(h) * 0.7) * w;
    }
    course.carries.push({ start, end: r.end, x: mx, z: mz });
  }
  seeBall();
  runs.forEach((r, k) => {
    const actor = actorById.get(r.id)!;
    if (!stepsOf.has(r.id)) stepsOf.set(r.id, footwork(actor));
    const { x, z } = places.get(r.id)!;
    const kick = actions.find((a) => a.actorId === r.id && a.contact === r.end);
    let come: Vec2 | null = null;
    if (r.take) {
      const { at, reach } = r.take.flight;
      const [p, q] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
      at(reach * 0.9, p);
      at(reach, q);
      const l = len(q.x - p.x, q.z - p.z) || 1;
      come = { x: (q.x - p.x) / l, z: (q.z - p.z) / l };
    }
    // 止めたボールが転がって待つ所は、走り出しの 1 歩が届く所へ、少しずらす
    const lie = r.from ? pins.find((p) => p.roll > 0.25 && p.start < r.start && len(p.x - r.from!.x, p.z - r.from!.z) < 1e-4) : undefined;
    const made = planDribble({
      leadIn,
      frames,
      x,
      z,
      steps: stepsOf.get(r.id)!,
      start: r.start,
      end: r.end,
      from: r.from,
      go: r.go,
      to: r.to,
      onRun: !!kick?.onRun,
      arrive: kick?.onRun ? ARRIVE_MPS[kick.clip.split("_")[0]] ?? 2 : 0.4,
      foot: kick?.clip.endsWith("_l") ? 0 : 1,
      take: come,
      foe: (t) => {
        const i = frameOf(t);
        return input.actors.reduce((m, o) => (o.side === actor.side ? m : Math.min(m, len(places.get(o.id)!.x[i] - x[i], places.get(o.id)!.z[i] - z[i]))), Infinity);
      },
      loose: lie ? Math.min(LIE_M, len(lie.x - lie.fx, lie.z - lie.fz) * 0.75) : 0,
      rolled: r.rolled,
    });
    if (lie && made.rest) {
      lie.x = made.rest.x;
      lie.z = made.rest.z;
    }
    if (r.take && made.touches.length) {
      // 飛んでくるボールを、最初に触る瞬間と場所に合わせる
      const { flight, pin } = r.take;
      const { at, reach } = flight;
      const q = { x: 0, y: 0, z: 0 };
      at(reach, q);
      const dx = made.x[0] - q.x;
      const dz = made.z[0] - q.z;
      flight.end = pin.start = made.start;
      flight.at = (u, out) => {
        at(u, out);
        out.x += (dx * u) / reach;
        out.z += (dz * u) / reach;
      };
    }
    touchesOf.set(r.id, [...(touchesOf.get(r.id) ?? []), ...made.touches]);
    course.carries[k] = { start: made.start, end: r.end, x: made.x, z: made.z };
  });
  // 走りながら受ける人に合わせて、着く所が変わったボール：その道にいる人は、もう一度よける
  const bent = runs.flatMap((r) => (r.take ? [r.take.flight] : []));
  for (const id of dodge(bent, (id) => stepsOf.has(id))) {
    soften(places.get(id)!, mineOf.get(id)!.filter((m) => !m.upper).map((m) => frameOf(m.contact)));
    if (!joys.get(id)?.hug) settle(places.get(id)!, SETTLE_FRAMES);
  }
  for (const f of flights) {
    const kick = actions.find((a) => Math.abs(a.contact - f.start) < 0.02 && /^(kick|shot|cross|chip|pass)_/.test(a.clip));
    if (kick) f.pop = popOf(f, kick, clips.get(kick.clip)!);
  }
  seeBall();
  /* 運ぶ人・蹴る人のそばの守る人：足を出し、向き直って追い、放す瞬間にふさぐ（duel.ts） */
  {
    const done = new Map(input.actors.map((a) => [a.id, doneAt(a.id)]));
    const duelists: Duelist[] = input.actors.map((a) => {
      const { x, z, dataX, dataZ } = places.get(a.id)!;
      const ready = wallIds.has(a.id) ? (loosen.get(a.id)?.at ?? Infinity) + 0.05 : -Infinity;
      return {
        id: a.id,
        side: a.side,
        keeper: !!a.keeper,
        x,
        z,
        home: { x: dataX, z: dataZ },
        dice: watchers.get(a.id)!.dice,
        hugs: joys.get(a.id)?.hug?.near ?? Infinity,
        open: (from, to) =>
          !a.keeper &&
          from > ready &&
          // 点が入ったあとの、その場でする動きは、追い続けるじゃまにならない
          !mineOf.get(a.id)!.some((m) => !m.upper && (to < Infinity || !ON_SPOT.test(m.clip)) && Math.max(m.approach, m.inStart - 0.6) < to && m.outEnd > from) &&
          (to < Infinity ? leaveAt(a.id, Math.max(0, from)) > to : done.get(a.id)! <= from),
      };
    });
    const ground = { frames, leadIn, halfW: sit.halfW, halfL: sit.halfL, ball: { x: bx, y: by, z: bz }, clips, calm: last?.result === "goal" ? frameOf(last.at + MOOD_S[0]) : Infinity };
    const put = ({ who, lunge: l, low }: Act) => {
      const a = add(who, l.clip, l.t, null, l.yaw, 2);
      if (!a) return;
      const mine = mineOf.get(who)!;
      const from = a.zero + (l.skip ?? 0) * DT;
      Object.assign(a, { ax: l.x, az: l.z, approach: from, inStart: from, outStart: l.out, outEnd: l.out + BLEND_OUT_S, end: l.out + BLEND_OUT_S });
      mine.push(a);
      mine.sort((p, q) => p.contact - q.contact);
      pressing.set(who, [...(pressing.get(who) ?? []), { ...low, low: 1 }]);
    };
    const strikes = actions.filter((a) => a.ball && !a.upper && !a.taker && STRIKE.test(a.clip));
    const chased = new Map<number, Set<string>>();
    for (const r of [...runs].sort((p, q) => p.go - q.go)) {
      const { side } = actorById.get(r.id)!;
      const { x, z } = places.get(r.id)!;
      const fed = fedOf(flights, r.start);
      const keeper = input.actors.find((a) => a.keeper && a.side !== side);
      const goalZ = keeper ? goalOf(keeper) : z[frameOf(r.end)] >= 0 ? sit.halfL : -sit.halfL;
      const { acts, busy } = beaten(
        { id: r.id, side, x, z, from: Math.max(-leadIn, r.go), to: Math.min(r.end, total), seen: fed ? fed.start + 0.15 : r.go - 0.35, goalZ, touches: (touchesOf.get(r.id) ?? []).map((h) => h.t) },
        duelists,
        ground,
        actions.find((a) => a.actorId === r.id && a.priority === 4 && Math.abs(a.contact - r.end) < 0.02) ?? null
      );
      acts.forEach(put);
      chased.set(r.end, busy);
    }
    for (const a of strikes.sort((p, q) => p.contact - q.contact)) {
      const from = flights.filter((f) => f.end < a.contact + 0.02).reduce((m, f) => Math.max(m, f.start), -leadIn);
      const kick = { clip: a.clip, yaw: a.yaw, t: a.contact, seen: from + 0.05, id: a.actorId, side: actorById.get(a.actorId)!.side };
      const busy = chased.get(a.contact) ?? new Set<string>();
      const act = cover(kick, duelists, ground, busy);
      if (act) put(act);
      // すぐそばに、もう 1 人いれば、その人も
      const more = act && cover(kick, duelists, ground, new Set([...busy, act.who]), act);
      if (more) put(more);
    }
    /* 球が動いている間は、だれも、長くは固まっていない：止まったままの間に、小さく踏み直して、もとの所へ戻る */
    for (const a of input.actors) {
      if (a.keeper || stepsOf.has(a.id)) continue;
      const { x, z } = places.get(a.id)!;
      const { dice } = watchers.get(a.id)!;
      const mine = mineOf.get(a.id)!;
      const ready = wallIds.has(a.id) ? (loosen.get(a.id)?.at ?? Infinity) + 0.4 : -Infinity;
      const quiet = (i: number) => timeOf(i) > ready && freeAt(mine, timeOf(i), true) === 1 && len(bx[i] - x[i], bz[i] - z[i]) > SHUFFLE_BALL_M;
      const till = Math.min(frames - 1, frameOf(over));
      for (let i = frameOf(0.15 - leadIn), k = 0; i < till; i++) {
        let j = i;
        while (j < till && quiet(j) && len(x[j] - x[i], z[j] - z[i]) < 0.03) j++;
        if (j - i > SHUFFLE_FROM_S * FPS) {
          /** 次に動き出すまで。球から遠い人ほど、ゆっくり */
          const rest = (at: number) => Math.round((SHUFFLE_S[0] + SHUFFLE_S[1] * dice(500 + k)) * (1 + smooth((len(bx[at] - x[at], bz[at] - z[at]) - 14) / 16)) * FPS);
          let [cx, cz] = [0, 0];
          let from = i + Math.round(rest(i) * (0.3 + 0.5 * dice(480 + k)));
          for (;;) {
            const [r, turn] = [SHUFFLE_M[0] + SHUFFLE_M[1] * dice(520 + k), dice(540 + k) * Math.PI * 2];
            let [tx, tz] = [Math.sin(turn) * r, Math.cos(turn) * r];
            const span = (d: number) => Math.round((0.4 + 0.6 * d) * FPS);
            // 戻る 1 歩が残せなければ、ここで戻る
            const next = from + span(len(tx - cx, tz - cz));
            const back = next + SHUFFLE_S[0] * FPS + span(r) > j - 6;
            if (back) [tx, tz] = [0, 0];
            const to = from + span(len(tx - cx, tz - cz));
            if (to > j - 6 || (back && !cx && !cz)) break;
            for (let n = from + 1; n < j; n++) {
              const w = smooth((n - from) / (to - from));
              x[n] += (tx - cx) * w;
              z[n] += (tz - cz) * w;
            }
            [cx, cz] = [tx, tz];
            k++;
            if (back) break;
            from = Math.min(to + rest(to), j - 6 - span(r));
          }
        }
        i = Math.max(i, j);
      }
    }
    // 追う・戻る・ふさぐ道で、ほかの人の体を通り抜ける所だけ、もう一度、間を広げる。球を運ぶ人は、足の運びが決まっているので動かさない
    // 加速の限り（ease）で戻ってしまう分があるので、触れなくなるまで（5 回まで）
    const able = input.actors.map((a) => new Float64Array(frames).map((_, i) => (stepsOf.has(a.id) ? 0 : freeAt(mineOf.get(a.id)!, timeOf(i), true))));
    for (let n = 0; n < 5; n++) {
      const was = input.actors.map((a) => ({ x: places.get(a.id)!.x.slice(), z: places.get(a.id)!.z.slice() }));
      const all = input.actors.map((a, k) => ({ ...places.get(a.id)!, free: (i: number) => able[k][i], hugs: joys.get(a.id)?.hug?.near ?? Infinity, low: moods.has(a.id) ? frameOf(last!.at + MOOD_S[0]) : Infinity }));
      const moved = makeWay([...all, ...lying()], TOUCH_M);
      for (const a of strikes) giveRoom(all, input.actors.findIndex((o) => o.id === a.actorId), a.yaw, frameOf(a.contact - SWING_ROOM_S[0]), frameOf(a.contact + SWING_ROOM_S[1]), moved);
      // 追って来て、次に蹴られる球の道に残っている人
      for (const id of dodge(flights, (id) => stepsOf.has(id), 1, LANE_SLACK_M)) moved.add(input.actors.findIndex((o) => o.id === id));
      if (!moved.size) break;
      for (const k of moved) {
        ease(input.actors[k].id);
        const now = places.get(input.actors[k].id)!;
        if (harsh(now) <= Math.max(WAY_ACC, harsh(was[k]) + 1)) continue;
        now.x.set(was[k].x);
        now.z.set(was[k].z);
      }
    }
    for (const a of input.actors) if (!stepsOf.has(a.id)) unjolt(places.get(a.id)!, mineOf.get(a.id)!.filter((m) => !m.upper && m.ball).map((m) => frameOf(m.contact)));
    // 追っていて、点のあともまだ動いている人・そばを通る人をよける人は、その場で止まる形をやめて、立ったままの形に替える
    for (const [id, m] of moods) {
      const i = frameOf(m.at + 1);
      [m.x, m.z] = [places.get(id)!.x[i], places.get(id)!.z[i]];
    }
    // 盤面では離れていても、追う・詰める間に近くへ来た人どうしは、手を頭へやる形を重ねない（離された人はそのまま。歩く長さと時刻は、もう決まっているので変えない）
    const [left] = moods.keys();
    for (const [id, m] of moods) {
      const { mood } = m;
      if (id === left || mood.body || ![...moods].some(([other, u]) => other !== id && crownOf(u.mood) * crownOf(mood) > 0 && len(u.x - m.x, u.z - m.z) < MOOD_CROWN_M)) continue;
      const next = dealMood(id, m.x, m.z, false, 0);
      m.mood = { ...next, walk: mood.walk, after: mood.after, sky: next.sky && !mood.walk };
    }
    for (const [id, { mood, ...m }] of moods) {
      const sulk = mood.body && mineOf.get(id)!.find((a) => ON_SPOT.test(a.clip));
      if (!sulk) continue;
      const { x, z } = places.get(id)!;
      let i = frameOf(sulk.zero) + 6;
      while (i < frames - 6 && len(x[i + 6] - x[i], z[i + 6] - z[i]) < STAY_MPS * 6 * DT) i++;
      if (i < frames - 6) moveOn(id, dealMood(id, m.x, m.z, false));
    }
  }

  /* ---------- 5. 1 人ずつ、向き・足の運び・顔の向きを格子に書く ---------- */
  const tracks = new Map<string, Track>();
  /** 喜ぶ・がっかりする動きを始めた時刻（左右の写しは、同じ動きと数える） */
  const begun: { name: string; at: number }[] = [];
  /** ほかの人が、同じ動きを、ほとんど同時に始めるか */
  const synced = (clip: string, at: number): boolean => begun.some((o) => o.name === clip.replace(/_m$/, "") && Math.abs(o.at - at) < SYNC_S);
  /** ほかの人が同じ動きを始めた、すぐあとにならない時刻 */
  const apart = (clip: string, at: number): number => {
    while (synced(clip, at)) at += 0.04;
    begun.push({ name: clip.replace(/_m$/, ""), at });
    return at;
  };
  for (const [, f] of fans) if (f.clip.startsWith("cheer")) apart(f.clip, f.at);
  for (const actor of input.actors) {
    const id = actor.id;
    const mine = mineOf.get(id)!;
    const { dataX, dataZ, x, z } = places.get(id)!;
    const seed = hash(id, actor.number ?? 0);
    const isWall = wallIds.has(id);
    const steps = stepsOf.get(id) ?? footwork(actor);
    const { yaw } = steps;
    // 抱き合ったまま、輪ごと回る
    const spin = joys.get(id)?.hug?.spin;
    if (spin) for (let i = 0; i < frames; i++) yaw[i] += spin[i];
    const touches = touchesOf.get(id) ?? [];
    const lookYaw = new Float32Array(frames);
    const lookPitch = new Float32Array(frames);

    const watch = watchers.get(id)!;
    const alert = alertOf(watch, x, z);
    const guard = guardOf(watch, x, z, keeping.filter((k) => k.side !== actor.side));
    // 詰めている人は、離れていても低く構える
    for (const { from, to, low } of pressing.get(id) ?? []) for (let i = Math.max(0, from - 6); i < Math.min(frames, to + 30); i++) guard[i] = Math.max(guard[i], low * smooth((i - from + 6) / 24) * (1 - smooth((i - to - 2) / 28)));
    if (isWall && packed.has(id)) {
      const at = loosen.get(id)?.at ?? Infinity;
      for (let i = 0; i < frames; i++) guard[i] *= smooth((timeOf(i) - at) / 0.6);
    }
    // 折り返して蹴る人は、触ってから蹴る動きに入るまで、低い姿勢で回る
    for (const { hook, contact } of mine) if (hook) for (let i = 0; i < frames; i++) guard[i] = Math.max(guard[i], smooth((timeOf(i) - hook.at + 0.6) / 0.25) * smooth((contact - timeOf(i)) / 0.3));
    // 球がすぐそばにある人・詰めている人・走っている人は、よそ見をしない
    const near = (t: number) => {
      const i = frameOf(t);
      const [i0, i1] = [Math.max(0, i - 6), Math.min(frames - 1, i + 6)];
      if (len(bx[i] - x[i], bz[i] - z[i]) < STARE_M || len(x[i1] - x[i0], z[i1] - z[i0]) > STARE_MPS * (i1 - i0) * DT) return true;
      return busyAt(mine, t) || touches.some((h) => Math.abs(h.t - t) < 1) || (pressing.get(id) ?? []).some((s) => i > s.from - 12 && i < s.to + 30);
    };
    const glances = glancesOf(watch, checks.get(id) ?? [], near);
    const aimer = mine.find((a) => a.taker && a.clip !== "throw_in");
    /** 蹴る人が、狙う所を見ている間の終わり */
    const aims = aimer && flights.length ? (aimer.approach > -Infinity ? aimer.approach : aimer.zero) - AIM_S * 0.45 : -Infinity;
    const goal = kickList[0];
    /** 流れの中で蹴る人が、蹴る前に顔を上げて、狙う所を見る間（真ん中の時刻と、見る所） */
    const peeks: { at: number; x: number; z: number }[] = [...(marking.get(id) ?? [])];
    for (const a of mine) {
      if (a.upper || a.taker || !/^(shot|kick|cross|chip|pass)_/.test(a.clip)) continue;
      const k = flights.findIndex((f) => Math.abs(f.start - a.contact) < 0.02);
      if (k < 0) continue;
      const before = mine.reduce((m, o) => (!o.upper && o.ball && o.contact < a.contact - 0.01 ? Math.max(m, o.contact) : m), -Infinity);
      let least = Infinity;
      let at = NaN;
      for (let u = PEEK_S[0]; u <= PEEK_S[1]; u += 0.05) {
        const t = a.contact - u;
        // 受けた直後と、運ぶボールに触る前後は、足元を見ている
        const cost = Math.abs(u - PEEK_S[2]) + Math.max(0, before + 0.42 - t) * 6 + touches.reduce((m, h) => Math.max(m, 0.24 - Math.abs(h.t + 0.06 - t)), 0) * 3;
        if (cost < least) [least, at] = [cost, t];
      }
      if (least < 0.9) peeks.push({ at, x: kickList[k].x, z: kickList[k].z });
    }
    const joy = joys.get(id);
    const eye = watched(id);
    /** 強く蹴る瞬間（球のあった所に、目を残す） */
    const strikes = mine.filter((a) => a.ball && STRIKE.test(a.clip));
    const sulk = moods.get(id);
    const droop = sulk ? sulk.at + 0.15 : Infinity;
    let ly = 0;
    let lp = 0;
    const whips = whipOf(x, z, bx, bz);
    /** 自分が触る時刻と、そこで放すか。受けて、運んで、まだ放していない球は、体のまわりを回っても、首を振って追わない */
    const holds = [...mine.filter((a) => !a.upper && a.ball).map((a) => a.contact), ...touches.map((h) => h.t)].sort((a, b) => a - b).map((t) => ({ t, gone: flights.some((f) => Math.abs(f.start - t) < 0.02) }));
    let held = -1;
    for (let i = 0; i < frames; i++) {
      while (held + 1 < holds.length && holds[held + 1].t <= timeOf(i)) held++;
      // すぐそばを抜けていく球は、抜ける前から、首を振って追う
      const whip = held >= 0 && !holds[held].gone ? 0 : whips[i];
      const far = Math.min(frames - 1, i + Math.round(WHIP_LEAD * whip));
      // 顔はボールへ
      const aim = timeOf(i) < aims;
      const peek = whip > 0.3 ? undefined : peeks.find((p) => Math.abs(timeOf(i) - p.at) < PEEK_HALF_S);
      const [sx, sy, sz] = aim ? [goal.x, 1.5, goal.z] : peek ? [peek.x, 1.3, peek.z] : [eye.x[far], joy && i > joy.from ? 1.6 : by[far], eye.z[far]];
      const dist = len(sx - x[i], sz - z[i]);
      let rel = dist > 0.3 ? wrap(Math.atan2(sx - x[i], sz - z[i]) - yaw[i]) : 0;
      // 真後ろでは、首が左右に振れないように今の側を保つ
      if (Math.abs(rel) > 150 * DEG && ly * rel < 0) rel = -rel;
      let wantY = clamp(rel, -75 * DEG, 75 * DEG);
      // 自分が触るボールは、足元まで・頭の上まで追う
      const t0 = timeOf(i);
      const mind = mine.some((a) => !a.upper && a.ball && t0 > a.inStart - 0.25 && t0 < a.outStart + 0.1);
      // 味方へ頭で送る人は、跳んだぶん、目の高さも上がる
      const nods = mine.find((a) => a.turned && a.turned.sweep !== null && t0 > a.zero && t0 < a.end);
      const high = 1.66 + (nods ? riseOf(clips.get(nods.clip)!, t0 - nods.zero) : 0);
      let wantP = clamp(Math.atan2(sy - high, Math.max(dist, mind ? 0.6 : 1)), (mind ? -56 : -30) * DEG, (mind ? 50 : 36) * DEG);
      const hit = strikes.find((a) => t0 > a.contact && t0 < a.contact + EYES_S[0] + EYES_S[1]);
      if (hit) {
        const w = smooth((t0 - hit.contact - EYES_S[0]) / EYES_S[1]);
        const [dx, dz] = [hit.ball!.x - x[i], hit.ball!.z - z[i]];
        const at = clamp(wrap(Math.atan2(dx, dz) - yaw[i]), -75 * DEG, 75 * DEG);
        const low = clamp(Math.atan2(BALL_R - 1.66, Math.max(0.6, len(dx, dz))), -56 * DEG, 0);
        wantY = at + (wantY - at) * w;
        wantP = low + (wantP - low) * w;
      }
      // 喜んで輪へ寄る人は、よそ見をしない
      const g = joy?.glad && i > joy.from ? undefined : glances.find((o) => timeOf(i) >= o.from && timeOf(i) < o.to);
      if (g && whip < 0.3) {
        // まわりを見る。首が回りきらない側なら、反対側を見る
        const side = Math.abs(wantY + g.yaw) > 78 * DEG ? -g.yaw : g.yaw;
        wantY = clamp(wantY + side, -78 * DEG, 78 * DEG);
        wantP *= 0.4;
      }
      if (t0 > droop) {
        // 入れられた側は、しばらくうつむく。先に天をあおぐ人もいる
        const u = t0 - droop - (sulk!.mood.sky ? SKY_S : 0);
        const up = sulk!.mood.sky ? smooth((t0 - droop) / 0.35) * (1 - smooth(u / 0.5)) : 0;
        const w = Math.max(up, smooth(u / 0.35) * (1 - smooth((u - 1.4 - 1.6 * hash(id, 46)) / 0.5)));
        wantP += ((up ? 34 * up - 28 * (1 - up) : -28) * DEG - wantP) * w;
        wantY *= 1 - 0.75 * w;
      }
      if (touches.length && dist < 3 && !peek) {
        // ボールを運ぶ人は、触る前だけ足元を見て、あとは前を見る
        const t = timeOf(i);
        let near = 0;
        for (const h of touches) if (t > h.t - 0.55 && t < h.t + 0.25) near = Math.max(near, t < h.t ? smooth((t - h.t + 0.55) / 0.3) : smooth((h.t + 0.25 - t) / 0.2));
        if (t > touches[0].t && t < touches[touches.length - 1].t + 0.2) wantP += (-6 * DEG - wantP) * (1 - near);
      }
      const most = Math.max(nods && t0 > nods.contact ? 520 : 0, LOOK_RATE[0] + (LOOK_RATE[1] - LOOK_RATE[0]) * whip) * DEG * DT;
      ly = i ? ly + clamp(wantY - ly, -most, most) : wantY;
      const nod = (peeks.some((p) => Math.abs(t0 - p.at) < PEEK_HALF_S + 0.25) ? 300 : mind ? 220 : 120 + 180 * whip) * DEG * DT;
      lp = i ? lp + clamp(wantP - lp, -nod, nod) : wantP;
      lookYaw[i] = ly;
      lookPitch[i] = lp;
    }
    // 首の動き出しと止まりを丸める
    blur(lookYaw, 4, 2);
    blur(lookPitch, 4, 2);

    /* 立っているときの構え */
    const lefty = hash(id, 13) < 0.5;
    const set = actor.keeper ? "gk_set" : lefty ? "idle_ready" : "idle_ready_m";
    let idles: IdleSpan[] = calmsOf(watch).map(([t, n]) => [t, n, set]);
    if (joy || sulk || fans.has(id)) {
      // 気付いたときに、構えを解く
      const from = Math.min(joy ? timeOf(joy.from) : Infinity, sulk?.at ?? Infinity, fans.get(id)?.at ?? Infinity);
      idles = [...idles.filter((o) => o[0] < from), [from, sulk?.mood.stand ?? "idle_stand", null]];
      for (let i = 0; i < frames; i++) {
        const w = 1 - smooth((i - frameOf(from)) / 24);
        alert[i] *= w;
        guard[i] *= w;
      }
    }
    // 得点した側は、そのあと腰に手を当てて立たない（がっかりして見える）
    if (last?.result === "goal" && actorById.get(last.by ?? "")?.side === actor.side) {
      const from = last.at;
      idles = idles.map(([t, n, s], k) => [t, (idles[k + 1]?.[0] ?? Infinity) > from ? n.replace(/_(one|hips)/, "_stand") : n, s]);
    }
    const taken = takers.get(id);
    if (isWall) {
      // 1 人だけの壁も、蹴られるまでは、手を前に組んで待つ
      const t = loosen.get(id)?.at ?? (balls.length ? balls[0].start + balls[0].dur : Infinity);
      idles = [[-Infinity, "wall", null], ...(t < Infinity ? ([[t, "idle_stand", set]] as IdleSpan[]) : []), ...idles.filter((o) => o[0] > t + (loosen.has(id) ? 0.7 : 1.5))];
    } else if (taken !== undefined && !actor.keeper && actions.some((a) => a.taker && a.actorId === id)) {
      idles = [[-Infinity, "taker_wait", null], [taken + 0.5, "idle_stand", set], ...idles.filter((o) => o[0] > taken + 2.5)];
    }
    idles = idles.map(([t, n, s]) => [t, pickClip(clips, n) ?? "idle_ready", s && pickClip(clips, s)]);

    /* 呼んだ手は、次の動作（走り込んで蹴る・受ける）に入るまでに下ろす */
    for (const a of mine) {
      if (!a.clip.startsWith("call")) continue;
      const early = a.zero + CALL_DOWN_S - Math.min(...mine.filter((o) => !o.upper && o.outEnd > a.zero).map((o) => o.inStart));
      if (early > 0) for (const key of ["zero", "contact", "end", "inStart"] as const) a[key] -= early;
    }

    /* 速い球がすぐ横を通る人は、すくんでよける */
    for (const f of flights) {
      if (actor.keeper || (last && last.by === id && f.start === last.start)) continue;
      let least = FLINCH_M;
      let at = -1;
      for (let i = Math.ceil(frameOf(f.start) + 7); i < frameOf(f.end); i++) {
        const d = len(bx[i] - x[i], bz[i] - z[i]);
        if (d >= least || by[i] < FLINCH_Y[0] || by[i] > FLINCH_Y[1] || len(bx[i] - bx[i - 1], bz[i] - bz[i - 1]) * FPS < FLINCH_MPS) continue;
        [least, at] = [d, i];
      }
      // 自分の動作の途中（ボールに触る前後）は、すくまない。蹴り終わって流れている人は、すくむ
      const own = mine.some((a) => !a.upper && timeOf(at) > a.inStart - 0.35 && timeOf(at) < a.outEnd - 0.1);
      if (at < 0 || own || touches.some((h) => Math.abs(h.t - timeOf(at)) < 0.4)) continue;
      const side = Math.cos(yaw[at]) * (bx[at] - x[at]) - Math.sin(yaw[at]) * (bz[at] - z[at]);
      const a = add(id, side > 0 ? "flinch" : "flinch_m", timeOf(at), null, yaw[at], 1, { upper: true, start: Math.max(timeOf(at) - 0.2, f.start + 0.1) });
      if (a) mine.push(a);
    }
    /* 最後のシュートのあと：入れば両手を上げる、入れられた・外した・止められた人は頭を抱える */
    const mate = !!last && actorById.get(last.by ?? "")?.side === actor.side;
    if (last && (joyful || (last.result !== "goal" && (!actor.keeper || mate)))) {
      const me = id === last.by;
      const fan = fans.get(id);
      const jumped = mine.some((a) => a.clip.startsWith("cheer"));
      const glad = last.result === "goal" && mate;
      const sad = me ? last.result !== "goal" : !!sulk?.mood.act;
      const hit = me ? mine.reduce((m, a) => (a.upper || a.clip.startsWith("hug") ? m : Math.max(m, a.contact)), -Infinity) : -Infinity;
      /** 決めた人と、追いかける味方 */
      const runs = !!joy && glad && !fan;
      /** 寄ってきたら（遅くとも終わりの 1.1 秒前から）、手をたたく・こぶしを引く。終わりまで、腕を下げて立ったままにはならない */
      const applaud = (after: number) => {
        let i = Math.max(frameOf(after), joy ? joy.from + 12 : 0);
        // 走って寄る人は、走り終わるところから
        for (let k = i; k < frames - 66; k++) if (len(x[k] - x[k - 1], z[k] - z[k - 1]) * FPS > GLAD_NEAR_MPS) i = k + 1;
        let at = timeOf(i) + GLAD_AFTER_S[0] + GLAD_AFTER_S[1] * hash(id, 53);
        let skip = 0;
        for (let k = Math.floor(hash(id, 54) * GLAD_AFTER.length); at < timeOf(frames - 24); k++) {
          const [name, next] = [GLAD_AFTER[k % GLAD_AFTER.length], GLAD_AFTER[(k + 1) % GLAD_AFTER.length]];
          const a = overlay(name + (lefty ? "" : "_m"), at, skip);
          if (!a) return;
          const on = name === "applaud" && next === name;
          at = on ? a.zero + CLAP_ON_S[0] : a.end - BLEND_OUT_S;
          skip = on ? CLAP_ON_S[1] : 0;
        }
      };
      /** 走っている間の腕の振りが、足と逆にそろう始め方：始める時刻と、動きの速さ */
      const inStep = (name: string, want: number, skip: number): [number, number] => {
        const { swing, at, mps, shift, rate, cost } = GLAD_STEP;
        const beats = swing[name.replace(/_m$/, "")];
        let best: [number, number] = [want, 1];
        if (!beats) return best;
        const { phase, vx, vz } = steps;
        const goal = at + (name.endsWith("_m") ? 0.5 : 0);
        let least = Infinity;
        for (let k = Math.round(shift[0] * FPS); k <= shift[1] * FPS; k++) {
          // あとからずらすと、せっかく合わせた腕が、足とまた外れる
          if (synced(name, want + k * DT)) continue;
          for (let r = rate[0]; r <= rate[1] + 1e-6; r += 0.05) {
            let c = cost[0] * Math.abs(k * DT) + cost[1] * (r - 1) ** 2;
            beats.forEach((b, n) => {
              if (b < skip) return;
              const i = frameOf(want + k * DT + (b - skip) / r);
              const u = phase[i] - goal - n / 2;
              c += smooth((len(vx[i], vz[i]) - mps[0]) / (mps[1] - mps[0])) * (u - Math.round(u)) ** 2;
            });
            if (c < least - 1e-9) [least, best] = [c, [want + k * DT, r]];
          }
        }
        return best;
      };
      const overlay = (name: string, want: number, skip = 0): PlanAction | null => {
        const use = pickClip(clips, name);
        const [first, rate] = inStep(name, want, skip);
        const from = apart(name, first);
        const a = use ? add(id, use, from + 0.5, null, yaw[frameOf(from)], 1, { upper: true, start: from - skip / rate }) : null;
        if (!a) return null;
        a.inStart = from;
        if (rate !== 1) {
          a.rate = rate;
          a.end = a.zero + clips.get(use!)!.dur / rate;
        }
        // 腕が下り切ってから抜ける（上げたまま抜くと、腕が一瞬で裏返る）
        a.end += BLEND_OUT_S;
        mine.push(a);
        return a;
      };
      if (runs) {
        const from = Math.max(hit + 0.42, Math.min(timeOf(joy.from), last.at + (me ? JOY_S : Infinity)));
        const until = joy.hug ? timeOf(joy.hug.at) - HUG_IN_S : Infinity;
        const own = CHASE_GLAD[(chasers.indexOf(id) + Math.floor(hash(last.by!, 42) * CHASE_GLAD.length)) % CHASE_GLAD.length];
        const hero = HERO_GLAD[Math.floor(hash(last.by!, 118 + Math.round(last.at * 10)) * HERO_GLAD.length)];
        // 決めた人と同じ形は、重ねない
        const name = me ? hero : until - from > CHASE_GLAD_S[1] && own !== hero ? own : "";
        let a = name ? overlay(name + (lefty ? "" : "_m"), from + (me ? 0 : CHASE_GLAD_S[0])) : null;
        // 決めた人は、短い形のあと、腕を下ろして待たない。来る味方へ、両腕を開く
        const [then, after] = (me && joy.hug && HERO_THEN[name]) || ["", 0];
        const then0 = a ? a.zero + after / (a.rate ?? 1) : 0;
        if (a && then && until - then0 > HERO_THEN_S) a = overlay(then + (lefty ? "" : "_m"), then0, HERO_THEN_SKIP_S) ?? a;
        // 抱き合う人は、その動きへ渡す。輪に入れなかった人と、だれも間に合わなかった決めた人は、着いてから手をたたく
        if (a && joy.hug && a.end > until + GIVE_S[1]) {
          a.end = until + GIVE_S[1];
          a.fade = GIVE_S[1] - GIVE_S[0];
        }
        else if (!joy.hug) applaud(a ? a.end - 0.2 : from + 0.4);
      } else if (glad && jumped) {
        // 跳び上がって喜んだあと、手をたたきながら輪へ寄る
        if (joy) applaud(timeOf(joy.from) + 0.4);
      } else if (glad) {
        const from = me ? last.at + 0.28 : fan?.at ?? last.at + 0.35;
        // その場で喜ぶ動きを上半身だけに使うときは、両手を上げるところから
        const name = me ? (lefty ? "cheer" : "cheer_m") : fan?.clip ?? "joy_mate";
        const a = overlay(name, from, name.startsWith("cheer") ? CHEER_FROM_S : 0);
        if (!me) applaud(a ? a.end + 0.1 + 0.4 * hash(id, 52) : from + 0.4);
      } else if (sad) {
        overlay(me ? "rue" : sulk!.mood.act! + (sulk!.mood.act === "rue_b" && !lefty ? "_m" : ""), me ? last.at + 0.28 : sulk!.at);
      } else if (actor.keeper && last.result === "goal" && !glad) {
        // 伸び上がって届かず、立ったままのキーパーは、入ったのを見てから悔しがる
        const tip = mine.find((a) => a.priority === 5 && a.clip.startsWith("gk_tip") && a.contact > last.at - 1);
        if (tip) {
          const i = frameOf(tip.end);
          const beside = [...moods.values()].some((m) => crownOf(m.mood) && len(m.x - x[i], m.z - z[i]) < MOOD_CROWN_M);
          const names = beside ? RUES.slice(1) : RUES;
          overlay(names[Math.floor(hash(id, 47 + Math.round(last.at * 10)) * names.length)], tip.end - 0.45);
        }
      }
    }

    tracks.set(id, {
      id,
      dataX,
      dataZ,
      x,
      z,
      ...steps,
      drive: driveOf(steps),
      flare: flareOf(steps, touches.filter((h) => h.cut > 0.3).map((h) => frameOf(h.t))),
      shimmy: null,
      touches,
      lookYaw,
      lookPitch,
      actions: mine,
      idles,
      guard,
      guardClip: pickClip(clips, lefty ? "idle_jockey" : "idle_jockey_m") ?? "idle_ready",
      alert,
      dip: isWall ? new Float32Array(frames) : dipOf(watch, alert, x, z),
      idleRate: 0.85 + seed * 0.3,
      idleOffset: hash(id, 5) * 9,
      sway: [(hash(id, 21) - 0.5) * 12 * DEG, (hash(id, 22) - 0.5) * 7 * DEG, (hash(id, 23) - 0.5) * 16 * DEG],
      habit: [(hash(id, 24) - 0.4) * 8 * DEG, hash(id, 25) * 9 * DEG, (hash(id, 26) - 0.5) * 26 * DEG],
    });
  }

  for (const [id, tr] of tracks) {
    const foes = input.actors.filter((a) => !a.keeper && a.side !== actorById.get(id)!.side).map((a) => tracks.get(a.id)!);
    tr.shimmy = tr.touches.length > 1 ? shimmyOf(tr, foes, leadIn) : null;
  }

  // 網から転がって返る球は、倒れたキーパーの体に当たって止まる
  for (const l of loose) {
    if (l.out) continue;
    for (const tr of tracks.values()) {
      const a = tr.actions.find((o) => o.miss && Math.abs(o.contact - l.at) < 1.5);
      const c = a && clips.get(a.clip);
      if (!a || !c?.rot || !c.pel || !c.frames) continue;
      free[freeOfLoose(l)] = flyOn(l, {
        r: PART_R,
        at: (t, px, pz, out) => {
          const f = clamp((t + leadIn) * FPS, 0, frames - 1.001);
          const i = Math.floor(f);
          const mix = (v: Float32Array) => v[i] + (v[i + 1] - v[i]) * (f - i);
          const [kx, kz] = [mix(tr.x), mix(tr.z)];
          if (t < l.at + LYING_S || t > a.end || len(px - kx, pz - kz) > LYING_M) return false;
          partsAt(c, t - a.zero, kx, kz, mix(tr.yaw), out);
          return true;
        },
      });
    }
  }

  return {
    leadIn,
    total: input.total,
    end,
    clips,
    tracks,
    actions: [...tracks.values()].flatMap((t) => t.actions),
    holds,
    ball: course,
    walls,
    goalAt: last?.result === "goal" ? last.at : null,
    celebration: joyful,
    hero: joyful ? last.by : null,
    frames,
  };
}

/**
 * 頭で合わせるときの、動き・体の向き・首の振りと、ボールの当たる所（動きの中の座標）を決める。
 * ボールは、来る速さ vin から出る速さ vout へ変わる向きに、頭から押される。その向きが、頭の面の向きになる。
 * 正面から横までなら、その向きへ体を開いて額で。後ろへ（前へ）抜ける球は、頭のてっぺんですらす。
 * from = ボールの来る方、run = 走ってくる向き（立っていれば null）、left = 開かずに跳ぶときの踏み切りが左足か、
 * pass = 味方へ送るか、soft = 首を振らずに、味方へ落とすか
 */
function headerAt(
  clips: ReadonlyMap<string, PlanClip>,
  pass: boolean,
  soft: boolean,
  left: boolean,
  vin: Vec3,
  vout: Vec3,
  from: number,
  run: number | null
): { clip: string; way: number; body: number; yaw: number; tip: number; sweep: number | null; at: Vec3 } | null {
  const [dx, dy, dz] = [vout.x - vin.x, vout.y - vin.y, vout.z - vin.z];
  const flat = Math.max(0.01, len(dx, dz));
  const side = Math.atan2(dx, dz);
  /** 0 = 額で合わせる、1 = てっぺんですらす */
  const flick = smooth((Math.abs(wrap(Math.atan2(vout.x, vout.z) - from)) / DEG - FLICK) / 22);
  let up = clamp(Math.max(Math.atan2(dy, flat), FLICK_UP * DEG * flick), 0, 78 * DEG);
  let body: number;
  let way: number | null = null;
  let clip = soft && clips.has("header_soft") ? "header_soft" : "header";
  if (run !== null && clips.has("header_run") && headsOnRun(side, run, Math.atan2(vout.x, vout.z), from)) {
    way = run;
    const most = (HEAD_OPEN - 42 * flick) * DEG;
    const open = clamp(wrap(side - run), -most, most);
    body = run + open;
    // 左へ開くなら左足で踏み切って、右のひざを左へ振り上げる
    clip = (Math.abs(open) < 12 * DEG ? left : open > 0) ? "header_run" : "header_run_m";
  } else {
    const most = pass ? PASS_OPEN - (PASS_OPEN - 40) * flick : 40;
    body = side + wrap(from + clamp(wrap(side - from), -most * DEG, most * DEG) - side) * (pass ? 1 : flick);
  }
  const c = clips.get(clip);
  const u = c?.meta.contact;
  if (!c || u === undefined) return null;
  const yaw = clamp(wrap(side - body), -HEAD_NECK * DEG, HEAD_NECK * DEG) * (1 - flick * 0.85);
  const head = new Float64Array(6);
  if (!headAt(c, u, yaw, 0, head)) return null;
  // 額の、いつも当てる所より上に来るなら、そのぶんあごを上げる
  const tip = clamp(up - (pass ? PASS_BROW : BROW) * DEG - Math.asin(clamp(head[4], -1, 1)), -8 * DEG, 30 * DEG);
  headAt(c, u, yaw, tip, head);
  // 顔より下（鼻や口）には当てない
  up = Math.max(up, Math.asin(clamp(head[4], -1, 1)) + 16 * DEG);
  // 首で向けきれない分は、当たる所を顔の横へずらす（こめかみまで）
  const turn = body + yaw + clamp(wrap(side - body - yaw), -40 * DEG, 40 * DEG) * (1 - flick) + wrap(side - body - yaw) * flick - body;
  const [cu, su] = [Math.cos(up) * HEAD_BALL_M, Math.sin(up) * HEAD_BALL_M];
  const sweep = pass ? clamp(wrap(Math.atan2(vout.x, vout.z) - body) * PASS_SWEEP[0], -PASS_SWEEP[1] * DEG, PASS_SWEEP[1] * DEG) : null;
  return { clip, way: way ?? body, body: wrap(body), yaw, tip, sweep, at: { x: head[0] + Math.sin(turn) * cu, y: head[1] + su - STUD_M, z: head[2] + Math.cos(turn) * cu } };
}

/** 頭ではね返して、far（m）ほど先で止まるボール。until までに止まれないなら null */
function headOff(start: number, until: number, p: Vec3, dx: number, dz: number, vy: number, far: number): FreeBall | null {
  if (far < 1) return null;
  let [lo, hi] = [0.5, 16];
  let out: FreeBall | null = null;
  for (let k = 0; k < 9; k++) {
    const v = (lo + hi) / 2;
    out = freeBall(start, Infinity, p, { x: dx * v, y: vy, z: dz * v }, null);
    if (freeReach(out) > far) hi = v;
    else lo = v;
  }
  if (!out || start + out.at.length / 3 / FPS > until) return null;
  out.end = until;
  return out;
}

/** 時刻 t の、ゴールの網の押され方。揺れていなければ 0、揺れていれば、どちらのゴールか（+1 / -1） */
export function netAt(plan: MotionPlan, t: number, out: NetPush): 1 | -1 | 0 {
  for (const f of plan.ball.free) if (readNet(f, t, out)) return f.net!.goal;
  return 0;
}

/**
 * 盤面の時間で決まるボールは、振り抜く足より遅いことがある。そのままだと、足がボールの中を通るので、
 * 足りないぶんだけ先へ進ませて、着くまでに戻す（蹴った直後が速く、だんだん遅くなる）。
 */
function popOf(f: BallFlight, a: PlanAction, clip: PlanClip): Float32Array | undefined {
  const side = a.clip.endsWith("_l") ? 0 : 1;
  const dur = f.end - f.start;
  const foot = new Float64Array(9);
  const p: Vec3 = { x: 0, y: 0, z: 0 };
  const cs = Math.cos(a.yaw);
  const sn = Math.sin(a.yaw);
  const need = new Float64Array(POP_FRAMES + 1);
  let peak = 0;
  for (let k = 1; k <= POP_FRAMES && k * DT < dur * 0.5; k++) {
    if (!footAt(clip, side, f.start + k * DT - a.zero, foot)) return undefined;
    for (let c = 0; c < 9; c += 3) {
      const [x, z] = [foot[c], foot[c + 2]];
      foot[c] = a.ax + cs * x + sn * z;
      foot[c + 2] = a.az - sn * x + cs * z;
    }
    let e = 0;
    for (; e < 0.12; e += 0.001) {
      f.at(Math.min(1, (k * DT + e) / dur) * f.reach, p);
      if (footGap(foot, 0, p.x, p.y, p.z) >= BALL_R && (p.x - foot[3]) * sn + (p.z - foot[5]) * cs > 0) break;
    }
    need[k] = e;
    if (e > need[peak]) peak = k;
  }
  const most = need[peak];
  if (most <= 0) return undefined;
  const back = Math.round(clamp(dur - peak * DT, 0.1, 0.7) * FPS);
  const out = new Float32Array(peak + back + 1);
  // 0 から、いちばん要る所まで：上に凸（速さは、だんだん落ちる）
  for (let i = 0; i < peak; ) {
    let j = i + 1;
    for (let k = i + 2; k <= peak; k++) if ((need[k] - need[i]) / (k - i) >= (need[j] - need[i]) / (j - i)) j = k;
    for (let k = i + 1; k <= j; k++) out[k] = need[i] + ((need[j] - need[i]) * (k - i)) / (j - i);
    i = j;
  }
  for (let k = 1; k <= back; k++) out[peak + k] = most * (1 - smooth(k / back));
  return out;
}

/** その時刻に運び始める人へ、出されたボール。触れる時刻は、足の運びに合わせて前後する。止めてから運ぶ人には、止める前に着いた球 */
function fedOf(flights: readonly BallFlight[], start: number): BallFlight | undefined {
  let fed: BallFlight | undefined;
  for (const f of flights) if (f.start < start && f.end < start + FED_S[1] && f.end > start - FED_S[0] && (!fed || f.end > fed.end)) fed = f;
  return fed;
}

/** 盤面で止まっている間だけ、立つ所の直し（shift）を足す。止まった所を 0 とし、走り出す前に戻しておく */
function standShift(dataX: Float32Array, dataZ: Float32Array, shift: { x: Float32Array; z: Float32Array }, x: Float32Array, z: Float32Array): void {
  const FADE = 40;
  const HOME_ACC = 4.5;
  const n = dataX.length;
  const way = new Float64Array(n);
  for (let i = 1; i < n; i++) way[i] = way[i - 1] + len(dataX[i] - dataX[i - 1], dataZ[i] - dataZ[i - 1]);
  const still = (i: number) => way[Math.min(n - 1, i + 30)] - way[Math.max(0, i - 30)] < 0.03;
  for (let a = 0; a < n; a++) {
    if (!still(a)) continue;
    let b = a;
    while (b < n && still(b)) b++;
    // 遠くへずれて立っている人（前へ出ているキーパーなど）は、そのぶん早くから戻る
    const home = Math.max(FADE, Math.sqrt((6 * len(shift.x[b - 1] - (a ? shift.x[a] : 0), shift.z[b - 1] - (a ? shift.z[a] : 0))) / HOME_ACC) * FPS);
    for (let i = a; i < b; i++) {
      const w = (a ? smooth((i - a) / FADE) : 1) * (b < n ? smooth((b - i) / home) : 1);
      x[i] += (shift.x[i] - (a ? shift.x[a] : 0)) * w;
      z[i] += (shift.z[i] - (a ? shift.z[a] : 0)) * w;
    }
    a = b;
  }
}

/** 動作の途中（前後の寄る時間も含む）で、場所を動かせない。競り合いで跳ぶだけの人は、ずれてよい */
const busyAt = (list: readonly PlanAction[], t: number): boolean =>
  list.some((a) => !a.upper && (a.ball || !a.clip.startsWith("jump")) && t > Math.max(a.approach, a.contact - 3) - 0.3 && t < a.outEnd + 0.8);

/**
 * どれだけ場所を動かせるか（0〜1）。ボールに触れる動作の間は動かせない（swerve なら、蹴ったあとに流れる間は動かせる）。
 * 競り合い・壁で跳ぶだけの人は、踏み切りから着地までも少しだけ（ボールに触れる人が真横を通るときに、よける）
 */
const freeAt = (list: readonly PlanAction[], t: number, swerve = false): number => {
  let out = 1;
  for (const a of list) {
    if (a.upper) continue;
    if (a.ball || a.clip.startsWith("hug")) {
      if (t <= a.inStart || t >= a.outStart + 0.15) continue;
      if (!swerve || a.hold || t < a.contact + SWERVE[0] || !(a.clip.slice(0, -2) in CARRY_ON)) return 0;
      out = Math.min(out, SWERVE[1]);
    } else if (t > Math.max(a.inStart, a.contact - 0.4) && t < a.outStart) out = 0.2;
  }
  return out;
};

/**
 * 動かせる割合を、コマごとに。動作で動かせない間から出たとたんに、よけた所へ飛ばないように、前後の FREE_RAMP コマで
 * だんだん変える（動かせない間は、そのまま）
 */
const FREE_RAMP = 30;
function freeOf(at: (i: number) => number, n: number): Float64Array {
  const out = new Float64Array(n).fill(1);
  for (const dir of [1, -1]) {
    let [low, far] = [1, 0];
    for (let k = 0; k < n; k++) {
      const i = dir > 0 ? k : n - 1 - k;
      const [v, up] = [at(i), low + (1 - low) * smooth(far / FREE_RAMP)];
      if (v <= up) [low, far] = [v, 0];
      out[i] = Math.min(out[i], v, up);
      far++;
    }
  }
  // 途中の割合（SWERVE）に当たる所で折れないように、ならす。0 のそばは、そのまま
  const soft = out.slice();
  blur(soft, 4, 2);
  for (let i = 0; i < n; i++) out[i] += (soft[i] - out[i]) * smooth((out[i] - 0.15) / 0.2);
  return out;
}

/** つなぎ目に残る、速さの小さな飛びをならす。ボールに触れる前後（hits）は、足や頭が合っているので動かさない */
function soften(p: { x: Float32Array; z: Float32Array }, hits: readonly number[]): void {
  for (const v of [p.x, p.z]) {
    const s = Float32Array.from(v);
    blur(s, 3, 2);
    for (let i = 0; i < v.length; i++) {
      let w = 1;
      for (const h of hits) w = Math.min(w, smooth((Math.abs(i - h) - 7) / 9));
      v[i] += (s[i] - v[i]) * w;
    }
  }
}

/** 1 コマで変わってよい速さ（m/s）。これを超える所が残っていたら、その前後 JOLT_F コマだけをならす。球に触れるころ（hits）は、動かさない */
const JOLT_MPS = 0.35;
const JOLT_F = 14;
function unjolt(p: { x: Float32Array; z: Float32Array }, hits: readonly number[]): void {
  const { x, z } = p;
  const n = x.length;
  const w = new Float64Array(n);
  for (let i = 1; i < n - 1; i++) {
    if (len(x[i + 1] - 2 * x[i] + x[i - 1], z[i + 1] - 2 * z[i] + z[i - 1]) * FPS < JOLT_MPS || hits.some((h) => Math.abs(i - h) < 10)) continue;
    for (let k = Math.max(0, i - JOLT_F); k < Math.min(n, i + JOLT_F + 1); k++) w[k] = Math.max(w[k], smooth(2 - (2 * Math.abs(k - i)) / JOLT_F));
  }
  if (!w.some((v) => v > 0)) return;
  // ならす所が 2 つ並ぶと、間に折れ目ができる
  blur(w, 4, 2);
  for (const v of [x, z]) {
    const soft = Float32Array.from(v);
    blur(soft, 4, 2);
    for (let i = 0; i < n; i++) v[i] += (soft[i] - v[i]) * hits.reduce((m, h) => Math.min(m, smooth((Math.abs(i - h) - 5) / 6)), w[i]);
  }
}

/** 体の加速がこれ（m/s²）を超える所は、前後の道のりごと、なだらかにする */
const HARSH = 8.5;
/** なだらかにするのに使う、前と後ろの長さ（コマ）と、道すじから外れてよい量（m） */
const GENTLE = [8, 16, 26, 38];
const GENTLE_M = 0.35;
/**
 * 人の足では出せない急な止まり方・曲がり方を、その前後の速さをつなぐ、なめらかな道のりに替える。
 * 動作で足が決まっている間（held）は動かさない。通る球へ、いまより近づく道（grazed）にもしない
 */
function gentle(p: { x: Float32Array; z: Float32Array }, held: (i: number) => boolean, grazed: (i: number, x: number, z: number) => number): void {
  const { x, z } = p;
  const n = x.length;
  const R = 4;
  const acc = (i: number) => len(x[i + R] - 2 * x[i] + x[i - R], z[i + R] - 2 * z[i] + z[i - R]) / (R * DT) ** 2;
  for (let i = R + 1; i < n - R - 1; i++) {
    let peak = acc(i);
    if (peak <= HARSH || held(i)) continue;
    let e = i;
    for (let k = i + 1; k < Math.min(n - R - 1, e + 5) && !held(k); k++) {
      const q = acc(k);
      if (q > HARSH) [e, peak] = [k, Math.max(peak, q)];
    }
    let [lo, hi] = [i, e];
    while (lo > 1 && i - lo < GENTLE[GENTLE.length - 1] && !held(lo - 1)) lo--;
    while (hi < n - 2 && hi - e < GENTLE[GENTLE.length - 1] && !held(hi + 1)) hi++;
    let best = peak * 0.92;
    let pick: Float64Array | null = null;
    for (const before of GENTLE) {
      for (const after of GENTLE) {
        const [a, b] = [Math.max(lo, i - before), Math.min(hi, e + after)];
        if (b - a < 10) continue;
        const T = (b - a) * DT;
        const way = new Float64Array((b - a + 1) * 2 + 1);
        way[way.length - 1] = a;
        let [top, off] = [0, 0];
        const ends = [x, z].map((v) => {
          const [va, vb] = [(v[a + 1] - v[a - 1]) / (2 * DT), (v[b + 1] - v[b - 1]) / (2 * DT)];
          const d = v[b] - v[a];
          return { va, vb, from: (6 * d - T * (4 * va + 2 * vb)) / (T * T), to: (-6 * d + T * (2 * va + 4 * vb)) / (T * T) };
        });
        top = Math.max(len(ends[0].from, ends[1].from), len(ends[0].to, ends[1].to));
        if (top >= best) continue;
        let near = false;
        for (let k = a; k <= b && !near; k++) {
          const u = (k - a) / (b - a);
          [x, z].forEach((v, c) => (way[(k - a) * 2 + c] = hermite(u, T, v[a], ends[c].va, v[b], ends[c].vb)));
          off = Math.max(off, len(way[(k - a) * 2] - x[k], way[(k - a) * 2 + 1] - z[k]));
          const lack = grazed(k, way[(k - a) * 2], way[(k - a) * 2 + 1]);
          near = lack > 0.03 && lack > grazed(k, x[k], z[k]) + 0.02;
        }
        if (near || off > GENTLE_M || top + off * 8 >= best) continue;
        [best, pick] = [top + off * 8, way];
      }
    }
    if (pick) {
      const a = pick[pick.length - 1];
      for (let k = 0; k < (pick.length - 1) / 2; k++) [x[a + k], z[a + k]] = [pick[k * 2], pick[k * 2 + 1]];
    }
    i = e + R;
  }
}

/** 終わりの絵で歩きかけのまま止まらないように、最後の span コマで、いまの速さから 0 へ落とす */
function settle(p: { x: Float32Array; z: Float32Array }, span: number): void {
  const n = p.x.length;
  const from = n - 1 - span;
  if (from < 1 || len(p.x[n - 1] - p.x[n - 4], p.z[n - 1] - p.z[n - 4]) < 0.0025) return;
  for (const v of [p.x, p.z]) {
    const s = v.slice(from);
    for (let k = 1; k <= span; k++) {
      const u = k - (k * k) / (2 * span);
      const i = Math.floor(u);
      v[from + k] = s[i] + (s[Math.min(span, i + 1)] - s[i]) * (u - i);
    }
  }
}

/**
 * 走ってきた向きと逆へ蹴る人は、止めたボールを通り過ぎてから回り込む。ボールの上を踏んで通らないように、横へよける。
 * 右足で蹴るなら、ボールを左に見て通る（回り込んだときに、助走の始まる側へ出る）
 */
function passBy(a: PlanAction, p: { x: Float32Array; z: Float32Array }, from: number, contact: number, lies: (i: number) => boolean): void {
  const n = p.x.length;
  const to = contact - 24;
  const gap = (i: number) => len(p.x[i] - a.ball!.x, p.z[i] - a.ball!.z);
  let near = -1;
  for (let i = from; i < to; i++) if (gap(i) < PASS_BY_M && lies(i) && (near < 0 || gap(i) < gap(near))) near = i;
  if (near < 0) return;
  // 近付いて、そのまま蹴るだけなら、よけない
  let far = 0;
  for (let i = near; i < contact; i++) far = Math.max(far, gap(i));
  if (far < PASS_BY_M + 0.06) return;
  const l = Math.max(0, near - 6);
  const h = Math.min(n - 1, near + 2);
  const vx = p.x[h] - p.x[l];
  const vz = p.z[h] - p.z[l];
  const v = len(vx, vz);
  if (v < 0.05) return;
  const ux = vx / v;
  const uz = vz / v;
  // 左 = 進む向きを +90° 回した方（uz, -ux）
  let side = a.clip.endsWith("_l") ? 1 : -1;
  const lat = (p.x[near] - a.ball!.x) * uz - (p.z[near] - a.ball!.z) * ux;
  // 前の動作（止める・蹴る）が触れた所は、動かさない
  const l0 = Math.max(from + 6, near - 42);
  const on = Math.max(12, near - 6 - l0);
  const off = Math.max(12, Math.min(36, contact - 20 - near));
  // 反対側へ回るのに間が足りなければ、いまいる側へよける。それでも足りなければ、よけきれなくてよい（横へ飛ばない）
  const most = (PASS_BY_ACC * (Math.min(on, off) * DT) ** 2) / 6;
  if (PASS_BY_M - lat * side > most && lat * side < 0) side = -side;
  const move = Math.min(PASS_BY_M - lat * side, most);
  if (move <= 0) return;
  for (let i = l0; i < Math.min(contact, near + 42); i++) {
    const w = smooth((i - l0) / on) * (1 - smooth((i - near - 6) / off));
    p.x[i] += uz * side * move * w;
    p.z[i] -= ux * side * move * w;
  }
}

/**
 * すれ違う 2 人が重ならないように、いちばん近づく所で、2 人の間を広げる。立っている人は半歩よけ、走る人は少しふくらんで通る。
 * 動作の間の人（free が 0）は動かさず、もう片方がよける。よけた先でほかの人に近づくことがあるので、何度か繰り返す。
 * 止まっている 2 人が近いのは盤面のとおりにして、体が重なるときだけ離す。抱き合う人どうし（hugs = 当たる少し前のコマから）は、離さない。
 * 点を取られてがっかりしている人（low のコマから）は、よけない。喜んで走る人の方が、ふくらんで通る。
 * touch を渡すと、それより近づく所だけを直す（m）。動かした人（all の中の番号）を返す。
 * 倒れたキーパーの体（lies。of 番目の人の）は、手足の先まで、近い側へよける。
 */
function makeWay(all: { x: Float32Array; z: Float32Array; free: (i: number) => number; hugs: number; low?: number; thin?: boolean; lies?: Sprawl; of?: number }[], touch = Infinity): Set<number> {
  const moved = new Set<number>();
  const STEP = 3;
  const n = all[0]?.x.length ?? 0;
  const free = all.map((a) => freeOf(a.free, n));
  const speed = (a: { x: Float32Array; z: Float32Array }, i: number): Vec2 => {
    const h = Math.min(n - 1, i + 3);
    const l = Math.max(0, i - 3);
    return { x: (a.x[h] - a.x[l]) / ((h - l) * DT), z: (a.z[h] - a.z[l]) / ((h - l) * DT) };
  };
  for (let pass = 0; pass < 5; pass++) {
    let any = false;
    for (let p = 0; p < all.length; p++) {
      for (let q = p + 1; q < all.length; q++) {
        const a = all[p];
        const b = all[q];
        // 倒れた体は、いつも b（人より後ろに並ぶ）
        const lies = b.lies;
        if (a.lies || b.of === p || (lies && b.thin)) continue;
        const hug = lies ? Math.min(a.hugs, b.hugs) : a.thin || b.thin ? Infinity : Math.max(a.hugs, b.hugs);
        const [clear, apart] = lies ? SPRAWL_M : a.thin || b.thin ? [POLE_M[0], POLE_M[0]] : [CLEAR_M, APART_M];
        const gap = (i: number) => (i >= hug || (lies && !lies.far[i]) ? Infinity : len(a.x[i] - b.x[i], a.z[i] - b.z[i]) - (lies ? lies.far[i] : 0));
        for (let i = 0; i < n; i += STEP) {
          if (gap(i) >= clear) continue;
          // 近い間を 1 回と数えて、いちばん近いコマで決める
          let m = i;
          let e = i;
          for (; e < n && gap(e) < clear; e += STEP) if (gap(e) < gap(m)) m = e;
          const from = i;
          i = e;
          const va = speed(a, m);
          const vb = speed(b, m);
          const [sa, sb] = [len(va.x, va.z), len(vb.x, vb.z)];
          const rel = len(va.x - vb.x, va.z - vb.z);
          const passing = Math.max(sa, sb) >= 1 && rel >= 0.4;
          const near = len(a.x[m] - b.x[m], a.z[m] - b.z[m]);
          if (!lies && near >= touch) continue;
          // すれ違う向きの、横へ。立っている 2 人は、2 人を結ぶ向きへ
          const [px, pz] = passing ? [(va.z - vb.z) / rel, (vb.x - va.x) / rel] : near > 0.02 ? [(a.x[m] - b.x[m]) / near, (a.z[m] - b.z[m]) / near] : [1, 0];
          const side = (a.x[m] - b.x[m]) * px + (a.z[m] - b.z[m]) * pz;
          let need = (passing ? clear : apart) - Math.abs(side);
          let dir = side >= 0 ? 1 : -1;
          if (lies) {
            // 体の端まで（右と左）を足して、少なく動く側へ
            let [l, r] = [0, 0];
            for (let k = m * ENDS * 2; k < (m + 1) * ENDS * 2; k += 2) {
              const w = lies.ends[k] * px + lies.ends[k + 1] * pz;
              [l, r] = [Math.min(l, w), Math.max(r, w)];
            }
            const [over, under] = [(passing ? clear : apart) + r - side, (passing ? clear : apart) - l + side];
            [need, dir] = !passing || over <= under ? [over, 1] : [under, -1];
            if (need < SPRAWL_SLACK_M) continue;
          }
          if (need < 0.03) continue;
          // がっかりしている人がよけないのは、走る人の方が動けるときだけ（球を運んだ人は、足の運びが決まっていて動かせない）
          const slow = m >= ((sa < sb ? a : b).low ?? Infinity) && (sa < sb ? free[q] : free[p])[m] > 0.3 ? LOW_YIELD : 0.7;
          const ka = free[p][m] * (sa < sb ? slow : 1 - slow);
          const kb = free[q][m] * (sa < sb ? 1 - slow : slow);
          if (ka + kb < 0.05) continue;
          any = true;
          for (const [o, k, v, f, who] of [
            [a, dir * ka, sa, free[p], p],
            [b, -dir * kb, sb, free[q], q],
          ] as const) {
            const move = (need * k) / (ka + kb);
            if (k) moved.add(who);
            const ramp = Math.round(clamp(Math.abs(move) * 80, 24, 54));
            // 立っている人は、通り過ぎたあともしばらくその場にいる
            const [l, h, back] = v < 1 || !passing ? [from - 4, e + 16, ramp + 24] : [Math.max(from, m - 8), Math.min(e, m + 8), ramp];
            for (let c = Math.max(0, l - ramp); c < Math.min(n, h + back); c++) {
              const w = c < l ? smooth((c - l + ramp) / ramp) : c <= h ? 1 : 1 - smooth((c - h) / back);
              // 跳んでいる間に近づいた人が、着いたとたんに飛びのかないように、近づいた時に動ける割合までにする
              const g = w * Math.min(f[c], f[m]);
              o.x[c] += px * move * g;
              o.z[c] += pz * move * g;
            }
          }
        }
      }
    }
    if (!any) break;
  }
  return moved;
}

/** 球が、その人のすぐそばを抜けていく強さ（0〜1）。球が体のまわりを速く回るほど強い。抜ける少し前から始まり、抜けたあとは弱まる */
function whipOf(x: Float32Array, z: Float32Array, bx: Float32Array, bz: Float32Array): Float64Array {
  const out = new Float64Array(x.length);
  for (let i = 0; i < out.length; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(out.length - 1, i + 7);
    const [ax, az, cx, cz] = [bx[i0] - x[i0], bz[i0] - z[i0], bx[i1] - x[i1], bz[i1] - z[i1]];
    const over = Math.abs(ax * cz - az * cx);
    const along = ax * cx + az * cz;
    if (i) out[i] = out[i - 1] * 0.95;
    if (over * 3 > along) out[i] = Math.max(out[i], smooth((Math.atan2(over, along) / ((i1 - i0) * DT * DEG) - WHIP[0]) / (WHIP[1] - WHIP[0])));
  }
  return out;
}

/** 蹴る人（by。yaw = 蹴る向き）が足と腕を振る間（s〜e コマ）、近くにいる人を、届かない所までまっすぐ離す。動かした人を moved に足す */
function giveRoom(all: { x: Float32Array; z: Float32Array; free: (i: number) => number }[], by: number, yaw: number, s: number, e: number, moved: Set<number>): void {
  const k = all[by];
  for (const [n, o] of all.entries()) {
    if (o === k) continue;
    const gap = (i: number) => len(o.x[i] - k.x[i], o.z[i] - k.z[i]);
    let m = s;
    for (let i = s; i <= e; i += 3) if (gap(i) < gap(m)) m = i;
    const near = gap(m);
    if (near < 0.02) continue;
    const [dx, dz] = [(o.x[m] - k.x[m]) / near, (o.z[m] - k.z[m]) / near];
    const need = (SWING_ROOM_M[0] + SWING_ROOM_M[1] * Math.max(0, dx * Math.sin(yaw) + dz * Math.cos(yaw)) - near) * o.free(m);
    if (need < 0.03) continue;
    const ramp = Math.round(clamp(need * 80, 24, 54));
    let from = s - ramp;
    for (let i = Math.max(0, s - ramp); i <= m; i++) if (o.free(i) < 0.05) from = i;
    for (let i = Math.max(0, from); i < Math.min(o.x.length, e + ramp + 24); i++) {
      const w = need * Math.min(smooth((i - from) / ramp), i < e ? 1 : 1 - smooth((i - e) / (ramp + 24)));
      o.x[i] += dx * w;
      o.z[i] += dz * w;
    }
    moved.add(n);
  }
}

function legWeight(a: PlanAction, t: number): number {
  return a.legs > a.inStart ? smooth((t - a.legs) / LEGS_S + 0.5) : 1;
}

function actionWeight(a: PlanAction, t: number): number {
  let w = smooth((t - a.inStart) / BLEND_IN_S);
  if (a.upper) w *= 1 - smooth((t - (a.end - (a.fade ?? BLEND_OUT_S))) / (a.fade ?? BLEND_OUT_S));
  else if (t > a.outStart) w *= 1 - smooth((t - a.outStart) / Math.max(0.05, a.outEnd - a.outStart));
  return w;
}

/**
 * 動作の間、顔をボールへ向け直す強さ（0〜1）。動きは、正面から来るボールを見て作ってある。盤面では横や後ろからも
 * 来るので、触れる少し前までは、本当に来る方を見せる。触れる前後は、動きのとおり（額や足が、作ったとおりに合う）
 */
function gazeOf(a: PlanAction, t: number): number {
  const u = t - a.contact;
  // 抱き合う間の顔は、動きのとおり（相手の肩の上）。寄る間は、相手を見る
  if (a.clip.startsWith("hug")) return 0.8 * (1 - smooth((u + 0.42) / 0.25));
  if (!a.ball) return 0.8;
  if (a.clip === "throw_in") return smooth((u - 0.35) / 0.5);
  if (a.priority === 5) return 1 - smooth((u + (a.miss ? 0.36 : 0.3)) / 0.2);
  // 強く蹴る人は、当たる間も、見る所（球のあった所 → 飛ぶ球。EYES_S）へ向けておく
  if (STRIKE.test(a.clip)) return 1;
  if (a.turned && a.turned.sweep !== null) return 1 - passNod(u);
  // 触れたあと、またボールを追い始めるまで。蹴った人は、足元に目を残す
  return u < 0 ? 1 - smooth((u + 0.24) / 0.2) : smooth((u - (a.priority === 4 ? 0.3 : 0.24)) / 0.45);
}

/** 頭で合わせる瞬間の、顔の振りの強さ（0〜1）。それまではボールを見ていて、当たる少し前に面を作る */
function nodOf(u: number): number {
  return u < 0 ? smooth((u + 0.24) / 0.18) : 1 - smooth((u - 0.06) / 0.3);
}

/** 味方へ頭で送る人の、同じ強さ。当たる直前までボールを見て、抜けたらすぐ追う */
function passNod(u: number): number {
  const [before, from, to] = PASS_EYES_S;
  return u < 0 ? smooth((u + before) / before) : 1 - smooth((u - from) / (to - from));
}

/** 味方へ頭で送る人の、胸の回り（−PASS_COIL〜1）。いちど逆へためて、当たる瞬間に 0 を通り、行き先へ振り抜く */
function sweepOf(u: number): number {
  const [coil, go, end, back, rest] = PASS_SWEEP_S;
  if (u < go) return -PASS_COIL * smooth((u - coil) / (go - coil));
  return -PASS_COIL + (1 + PASS_COIL) * smooth((u - go) / (end - go)) - smooth((u - back) / (rest - back));
}

/** 味方へ頭で送る人の、腕を低くする割合（0〜1） */
function lowOf(u: number): number {
  const [from, full, back, end] = PASS_ARMS_S;
  return smooth((u - from) / (full - from)) - smooth((u - back) / (end - back));
}

/** 動きの中の時刻 u に、腰が立っているときより上がっている高さ（m） */
function riseOf(clip: PlanClip, u: number): number {
  const n = clip.pel ? clip.pel.length / 3 : 0;
  return n ? Math.max(0, clip.pel![Math.round((u / clip.dur) * (n - 1)) * 3 + 1] - 1) : 0;
}

function push(out: PlanSample, clip: string, time: number, weight: number, upper = false, idle = false): void {
  if (weight <= 0.001 || out.count >= out.layers.length) return;
  const l = out.layers[out.count++];
  l.clip = clip;
  l.time = time;
  l.weight = weight;
  l.upper = upper;
  l.idle = idle;
}

/** 低い構えのまま付いて動く割合（速さ m/s から）。これより速いと、ふつうに走る */
export const guardGo = (v: number): number => 1 - smooth((v - GUARD_MPS[0]) / (GUARD_MPS[1] - GUARD_MPS[0]));

/** 走り出しの数歩で、腕を大きく振る割合。速さが付いてからは、走りの動きそのものの腕に任せる */
function driveOf(s: Footwork): Float32Array {
  const n = s.vx.length;
  const out = new Float32Array(n);
  const speed = Float32Array.from(s.vx, (v, i) => len(v, s.vz[i]));
  for (let i = 0; i < n; i++) {
    if (s.mode[i] !== MOVE) continue;
    // 横や後ろへ踏む間は、振らない
    const ahead = (s.vx[i] * Math.sin(s.yaw[i]) + s.vz[i] * Math.cos(s.yaw[i])) / Math.max(0.3, speed[i]);
    const [a, b] = [Math.max(0, i - 2), Math.min(n - 1, i + 16)];
    const acc = (speed[b] - speed[a]) / ((b - a) * DT);
    out[i] = smooth((acc - DRIVE_ACC[0]) / (DRIVE_ACC[1] - DRIVE_ACC[0])) * smooth((ahead - 0.5) / 0.35) * (1 - smooth((speed[i] - DRIVE_MPS[0]) / (DRIVE_MPS[1] - DRIVE_MPS[0])));
  }
  blur(out, 5, 2);
  return out;
}

/** 腕を開くのは、走りながら、これより速く向きを変えるとき（ラジアン/秒）。cuts = 折り返すひと触りのコマ */
const FLARE_RATE = [190 * DEG, 420 * DEG];
const FLARE_MPS = [1.3, 2.8];
const FLARE_CUT = [8, 24];
function flareOf(s: Footwork, cuts: readonly number[]): Float32Array {
  const n = s.vx.length;
  const out = new Float32Array(n);
  const speed = Float32Array.from(s.vx, (v, i) => len(v, s.vz[i]));
  for (let i = 0; i < n; i++) {
    const [a, b] = [Math.max(0, i - 8), Math.min(n - 1, i + 8)];
    const rate = (s.yaw[b] - s.yaw[a]) / ((b - a) * DT);
    let v = 0;
    for (let k = Math.max(0, i - 18); k < Math.min(n, i + 19); k += 3) v = Math.max(v, speed[k]);
    out[i] = Math.sign(rate) * smooth((Math.abs(rate) - FLARE_RATE[0]) / (FLARE_RATE[1] - FLARE_RATE[0])) * smooth((v - FLARE_MPS[0]) / (FLARE_MPS[1] - FLARE_MPS[0]));
  }
  for (const c of cuts) {
    const turn = s.yaw[Math.min(n - 1, c + 30)] - s.yaw[c];
    for (let i = Math.max(0, c - FLARE_CUT[0]); i < Math.min(n, c + FLARE_CUT[1]); i++) {
      const w = i < c ? smooth((i - c + FLARE_CUT[0]) / FLARE_CUT[0]) : smooth((c + FLARE_CUT[1] - i) / FLARE_CUT[1]);
      if (Math.abs(turn) > 0.5 && w > Math.abs(out[i])) out[i] = Math.sign(turn) * w;
    }
  }
  blur(out, 5, 2);
  return out;
}

/** 体を振って抜くのは、相手との横の間がこれより狭いとき（m） */
const SHIMMY_M = 2.4;
/** 自分がこれより速く、相手がこれより遅いとき（m/秒） */
const SHIMMY_MPS: [number, number] = [2, 2.6];
/** 肩を落とす深さと、抜くときの傾き（度）。続けて抜くときも、合わせてこれまで */
const SHIMMY_DEG: [number, number] = [12, 11];
const SHIMMY_MOST = 14 * DEG;
/** 肩を落とすのは、抜く瞬間のこれだけ前（秒） */
const SHIMMY_S = 0.38;
/** 体が大きく曲がっている間（度/秒）は、足さない（もう傾いている） */
const SHIMMY_TURN: [number, number] = [70, 200];
/**
 * ボールを運んで、立っている相手の横を抜く人の、体の振り：1 歩前に相手の側へ肩を落とし（相手は、そちらへ来ると思う）、
 * 抜くときは反対へ傾いて、相手から球を遠ざける。どちらも、その側の足が着くときに、いちばん深い。
 */
function shimmyOf(tr: Track, foes: readonly Track[], leadIn: number): Float32Array | null {
  const n = tr.x.length;
  const at = (t: number): number => clamp(Math.round((t + leadIn) * FPS), 1, n - 2);
  const [from, to] = [at(tr.touches[0].t), at(tr.touches[tr.touches.length - 1].t)];
  let out: Float32Array | null = null;
  /** side の足が着くコマのうち、want にいちばん近いもの */
  const lands = (side: 0 | 1, want: number, most: number): number => {
    let best = want;
    let least = most;
    for (let i = Math.max(1, want - most); i < Math.min(n - 1, want + most); i++) {
      const o = side ? 0.5 : 0;
      if (tr.moveW[i] > 0.5 && Math.floor(tr.phase[i] - o) !== Math.floor(tr.phase[i - 1] - o) && Math.abs(i - want) < least) [best, least] = [i, Math.abs(i - want)];
    }
    return best;
  };
  for (const foe of foes) {
    let ahead = 0;
    for (let i = from; i <= to; i++) {
      const v = len(tr.vx[i], tr.vz[i]);
      const [rx, rz] = [foe.x[i] - tr.x[i], foe.z[i] - tr.z[i]];
      const past = v > SHIMMY_MPS[0] ? (rx * tr.vx[i] + rz * tr.vz[i]) / v : 0;
      const left = v > SHIMMY_MPS[0] ? (rx * tr.vz[i] - rz * tr.vx[i]) / v : Infinity;
      if (ahead > 0 && past <= 0 && Math.abs(left) < SHIMMY_M && len(foe.vx[i], foe.vz[i]) < SHIMMY_MPS[1]) {
        const side = left > 0 ? 1 : -1;
        out ??= new Float32Array(n);
        const dip = lands(side > 0 ? 0 : 1, i - Math.round(SHIMMY_S * FPS), 12);
        const away = lands(side > 0 ? 1 : 0, Math.max(i, dip + 12), 12);
        for (const [c, half, k] of [[dip, 15, SHIMMY_DEG[0]], [away, 22, -SHIMMY_DEG[1]]] as const) {
          for (let j = Math.max(from, c - half); j < Math.min(n - 1, c + half); j++) {
            const turn = Math.abs(tr.yaw[Math.min(n - 1, j + 6)] - tr.yaw[Math.max(0, j - 6)]) / (12 * DT) / DEG;
            out[j] += side * k * DEG * smooth(1 - Math.abs(j - c) / half) * (1 - smooth((turn - SHIMMY_TURN[0]) / (SHIMMY_TURN[1] - SHIMMY_TURN[0])));
          }
        }
      }
      ahead = past;
    }
  }
  if (!out) return null;
  for (let i = from; i < n; i++) out[i] = clamp(out[i], -SHIMMY_MOST, SHIMMY_MOST);
  blur(out, 3, 2);
  return out;
}

/** 時刻 t の 1 人ぶん。out を書き換えて返す。知らない id は null */
export function sample(plan: MotionPlan, actorId: string, t: number, out: PlanSample): PlanSample | null {
  const tr = plan.tracks.get(actorId);
  if (!tr) return null;
  const f = clamp((t + plan.leadIn) * FPS, 0, plan.frames - 1);
  const a = Math.floor(f);
  const b = Math.min(plan.frames - 1, a + 1);
  const k = f - a;
  const mix = (arr: Float32Array) => arr[a] + (arr[b] - arr[a]) * k;
  const time = f * DT - plan.leadIn;

  // 位置と向きは、姿勢（perform.ts）と同じ曲線で読む（ずれると、着いている足が動く）
  curve(k, W);
  const p = Math.max(0, a - 1);
  const q = Math.min(plan.frames - 1, a + 2);
  out.x = tr.x[p] * W[0] + tr.x[a] * W[1] + tr.x[b] * W[2] + tr.x[q] * W[3];
  out.z = tr.z[p] * W[0] + tr.z[a] * W[1] + tr.z[b] * W[2] + tr.z[q] * W[3];
  const y = tr.yaw[a];
  out.yaw = y + wrap(tr.yaw[p] - y) * W[0] + wrap(tr.yaw[b] - y) * W[2] + wrap(tr.yaw[q] - y) * W[3];
  out.count = 0;
  out.lift = 0;

  let act = 0;
  /** 脚と腰も動きに乗っている割合 */
  let whole = 0;
  let sum = 0;
  let gaze = 0;
  let sweep = 0;
  let low = 0;
  let arms = 0;
  out.look.turn = out.look.tip = 0;
  for (const c of tr.actions) {
    if (c.upper) continue;
    const w = actionWeight(c, time);
    const legs = w * legWeight(c, time);
    act = c.flows ? Math.min(1, act + w) : 1 - (1 - act) * (1 - w);
    whole = c.flows ? Math.min(1, whole + legs) : 1 - (1 - whole) * (1 - legs);
    sum += w;
    if (w <= 0) continue;
    gaze += w * gazeOf(c, time);
    arms += w * (c.arms ?? 0);
    if (!c.turned) continue;
    const u = time - c.contact;
    const k = w * (c.turned.sweep === null ? nodOf(u) : passNod(u));
    if (c.turned.sweep !== null) {
      sweep += w * c.turned.sweep * sweepOf(u);
      if (c.clip !== "header_soft") low += w * lowOf(u);
    }
    out.look.turn += c.turned.yaw * k;
    out.look.tip += c.turned.tip * k;
  }
  out.action = whole;
  const rest = 1 - whole;

  const mw = mix(tr.moveW);
  if (rest > 0.001 && mw > 0.001) {
    const ph = mix(tr.phase);
    for (let g = 0; g < NG; g++) {
      const w = tr.gait[a * NG + g] + (tr.gait[b * NG + g] - tr.gait[a * NG + g]) * k;
      if (w <= 0.001) continue;
      const name = plan.clips.has(GAITS[g]) ? GAITS[g] : "walk";
      const clip = plan.clips.get(name);
      if (clip) push(out, name, ph * clip.dur, rest * mw * w);
    }
  }
  // 球を持つ相手に付いて動く間も、低い構えの腕と胸のまま（腰の低さは perform）。速く走るときは、走りの腕に任せる
  const brace = tr.guard[a] || tr.guard[b] ? mix(tr.guard) * guardGo(len(mix(tr.vx), mix(tr.vz))) : 0;
  if (rest * mw * brace > 0.001 && plan.clips.has(tr.guardClip)) push(out, tr.guardClip, time * tr.idleRate + tr.idleOffset, rest * mw * brace, true);
  const drive = mix(tr.drive) * (1 - brace);
  if (drive > 0.001) {
    const clip = plan.clips.get("run");
    if (clip) push(out, "run", mix(tr.phase) * clip.dur, rest * drive, true);
  }
  const still = rest * (1 - mw);
  out.still = still;
  if (still > 0.001) {
    const clock = time * tr.idleRate + tr.idleOffset;
    const low = mix(tr.guard);
    for (let i = 0; i < tr.idles.length; i++) {
      const [from, name, ready] = tr.idles[i];
      const next = tr.idles[i + 1]?.[0] ?? Infinity;
      const w = (from === -Infinity ? 1 : smooth((time - from) / SWAP_S)) * (next === Infinity ? 1 : 1 - smooth((time - next) / SWAP_S)) * (1 - low);
      if (w <= 0) continue;
      const up = ready ? mix(tr.alert) : 0;
      push(out, name, clock, still * w * (1 - up), false, true);
      if (ready) push(out, ready, clock, still * w * up, false, true);
    }
    push(out, tr.guardClip, clock, still * low, false, true);
  }
  if (sum > 0) {
    for (const c of tr.actions) {
      if (c.upper) continue;
      const w = actionWeight(c, time);
      if (w <= 0.001) continue;
      const clip = plan.clips.get(c.clip)!;
      const u = clamp(time - c.zero, 0, clip.dur);
      push(out, c.clip, u, whole * (w / sum));
      out.lift += riseOf(clip, u) * whole * (w / sum);
    }
    // 足を踏んで寄る間は、上半身だけ先に構える
    if (act - whole > 0.001) {
      for (const c of tr.actions) {
        if (c.upper) continue;
        const w = actionWeight(c, time);
        if (w > 0.001 && legWeight(c, time) < 1) push(out, c.clip, clamp(time - c.zero, 0, plan.clips.get(c.clip)!.dur), (act - whole) / (1 - whole), true);
      }
    }
  }
  // 上半身の重ね（呼ぶ）は、蹴るなどの動作が無いときだけ
  for (const c of tr.actions) {
    if (!c.upper) continue;
    const clip = plan.clips.get(c.clip)!;
    push(out, c.clip, clamp((time - c.zero) * (c.rate ?? 1), 0, clip.dur), actionWeight(c, time) * rest, true);
  }

  out.sway.twist = tr.sway[0] * still + sweep;
  out.sway.lean = tr.sway[1] * still;
  out.sway.head = tr.sway[2] * still;
  out.sway.roll = tr.shimmy ? mix(tr.shimmy) * rest * mw : 0;
  const going = rest * mw;
  out.habit.lean = tr.habit[0] * going;
  out.habit.wide = tr.habit[1] * going;
  out.habit.bend = tr.habit[2] * going;
  out.flare = mix(tr.flare) * rest + arms;
  out.low = PASS_ARMS * DEG * low;
  out.look.yaw = mix(tr.lookYaw);
  out.look.pitch = mix(tr.lookPitch);
  out.look.weight = 1 - act;
  out.look.fix = sum > 0 ? (act * gaze) / sum : 0;
  return out;
}

/** 盤面どおりの位置（ずらす前）。指で動かしている選手に使う */
export function dataPosition(plan: MotionPlan, actorId: string, t: number, out: Vec2): boolean {
  const tr = plan.tracks.get(actorId);
  if (!tr) return false;
  const i = Math.round(clamp((t + plan.leadIn) * FPS, 0, plan.frames - 1));
  out.x = tr.dataX[i];
  out.z = tr.dataZ[i];
  return true;
}

/** 着いた所から、dur 秒のあいだに 1〜3 回、だんだん低く弾む高さ */
function bounceHeight(dur: number, d: number): number {
  const n = dur < 0.8 ? 1 : dur < 1.4 ? 2 : 3;
  let air = dur / (n === 1 ? 1 : n === 2 ? 1.55 : 1.8525);
  let u = d;
  for (let k = 0; k < n; k++) {
    if (u < air) return 4.9 * u * (air - u);
    u -= air;
    air *= 0.55;
  }
  return 0;
}

/** 落ちて、小さく 2 回弾む高さ */
function dropHeight(height: number, d: number): number {
  const fall = Math.sqrt(height / 4.9);
  if (d < fall) return height - 4.9 * d * d;
  let u = d - fall;
  let air = fall * 0.9;
  for (let n = 0; n < 2; n++) {
    if (u < air) return 4.9 * u * (air - u);
    u -= air;
    air *= 0.45;
  }
  return 0;
}

/**
 * 時刻 t のボールの中心（out を書き換える）。いまある所から蹴る・受けたボールはその場に残る・
 * 運ぶ人の足元に付く・スローは手の高さから出る・浮き球は頭や手の高さへ届く。
 * 手で持っている間（ballHolder）は、描く側が両手の位置へ寄せる。
 */
export function ballPosition(ball: BallCourse, t: number, out: Vec3): void {
  out.x = ball.rest.x;
  out.y = BALL_R;
  out.z = ball.rest.z;
  /** 空中を飛んでいる球と、蹴られてからの秒数 */
  let air: BallFlight | null = null;
  let fly = 0;
  for (const f of ball.flights) {
    if (t < f.start || t >= f.end) continue;
    let s = t - f.start;
    if (f.pop) {
      const i = Math.floor(s * FPS);
      const [p, q] = [f.pop[i] ?? 0, f.pop[i + 1] ?? 0];
      s = Math.min(f.end - f.start, s + p + (q - p) * (s * FPS - i));
    }
    f.at((s / (f.end - f.start)) * f.reach, out);
    [air, fly] = [f.air ? f : null, s];
  }
  for (const p of ball.pins) {
    if (t < p.start || t >= p.end) continue;
    const k = p.roll > 0 ? 1 - (1 - clamp((t - p.start) / p.roll, 0, 1)) ** 2 : 1;
    out.x = p.fx + (p.x - p.fx) * k;
    out.z = p.fz + (p.z - p.fz) * k;
    out.y = BALL_R;
    air = null;
  }
  for (const c of ball.carries) {
    if (t < c.start || t >= c.end) continue;
    const f = clamp((t - c.start) * FPS, 0, c.x.length - 1);
    const a = Math.floor(f);
    const b = Math.min(c.x.length - 1, a + 1);
    out.x = c.x[a] + (c.x[b] - c.x[a]) * (f - a);
    out.z = c.z[a] + (c.z[b] - c.z[a]) * (f - a);
    out.y = BALL_R;
    air = null;
  }
  for (const f of ball.free) if (t >= f.start && t < f.end) return readFree(f, t, out);
  if (air) out.y = airY(ball, air, fly);
  else out.y += liftAt(ball, t);
}

/** 時刻 t に、球の高さへ足す量（頭や手へ届ける・頭や手から出る・弾む） */
function liftAt(ball: BallCourse, t: number): number {
  let y = 0;
  for (const l of ball.lifts) {
    const d = t - l.start;
    if (d < 0 || d >= l.dur) continue;
    if (l.type === "rise") y += l.height * (d / l.dur) ** 2;
    else if (l.type === "fall") y += l.height * (1 - d / l.dur);
    else if (l.type === "bounce") y += bounceHeight(l.dur, d);
    // 次に蹴るまでに、弾み終わる
    else y += dropHeight(l.height, d) * Math.min(1, (l.dur - d) / 0.25);
  }
  return y;
}

const edge: Vec3 = { x: 0, y: 0, z: 0 };
/** 飛んでいる球の、始まりの高さ・着くまでに上がる量・着くまでの秒数 */
function climbOf(ball: BallCourse, f: BallFlight): [y0: number, rise: number, dur: number] {
  const whole = f.end - f.start;
  const dur = f.till ?? whole;
  f.at(0, edge);
  const y0 = edge.y + liftAt(ball, f.start);
  f.at((dur / whole) * f.reach, edge);
  return [y0, edge.y + liftAt(ball, f.start + dur - 1e-6) - y0, dur];
}
/** 飛んでいる球を下へ引く強さ（m/s²）。壁の上を越える球だけは、越えられる高さまで上げて、そのぶん強く落とす（縦の回転の掛かった球） */
const pullOf = (f: BallFlight, y0: number, rise: number, dur: number): number =>
  f.over ? Math.max(G, (2 * (f.over[1] - y0 - rise * f.over[0])) / (f.over[0] * (1 - f.over[0]) * dur * dur)) : G;
/** 飛んでいる球の、蹴られて s 秒後の高さ。蹴った所と着く所の高さの間を、重力のとおりに飛ぶ（かかる時間が長いほど、高く上がる） */
function airY(ball: BallCourse, f: BallFlight, s: number): number {
  const [y0, rise, dur] = climbOf(ball, f);
  return Math.max(BALL_R, y0 + (rise * s) / dur + (pullOf(f, y0, rise, dur) / 2) * s * (dur - s));
}
/** 着く所を more（m）高くしたときに、途中の山がふくらむ量（keeper.ts の SaveInput の bow） */
function bowOf(ball: BallCourse, f: BallFlight, more: number): number {
  const [y0, rise, dur] = climbOf(ball, f);
  return ((pullOf(f, y0, rise + more, dur) - pullOf(f, y0, rise, dur)) * dur * dur) / 2;
}

/** 手でボールを持っている選手（いなければ null） */
export function ballHolder(plan: MotionPlan, t: number): string | null {
  for (const h of plan.holds) if (t >= h.from && t < h.to) return h.actorId;
  return null;
}
