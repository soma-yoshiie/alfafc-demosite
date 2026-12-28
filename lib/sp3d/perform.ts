/**
 * 通しの演技（正本は specs/sp3d-models.md §18）。割り当て（motionPlan.ts）と動きのファイルから、1 人ずつ、
 * 最初から最後までの姿勢を 1/60 秒の刻みで前もって作る。three.js に依存しない。
 *
 * 動きの重ね合わせだけだと、足が芝の上を滑り、向きが足踏みなしに回り、体が速さの変化に反応しない。
 * そこで、重ね合わせた姿勢を下書きにして、次を足す：
 *   1. 足の置き場を 1 歩ずつ決め、地面に着いている間は動かさない（脚は逆算する）
 *   2. 立ったまま向きを変える・少しずれるときは、足を踏み替える
 *   3. 走り出す・止まる・曲がるときは、体を傾け、その分だけ足を反対側へ着く
 * 前後を見て決めるので、1 人ぶんをまとめて計算する。時刻だけで決まる（再生バーでどこへ飛んでも同じ姿勢）。
 */
import {
  ALL_JOINTS,
  ANKLE_H,
  LEGS,
  LEG_REACH_M,
  LOWER_JOINTS,
  MID_Z,
  TOE_LEN,
  footState,
  kneeAxis,
  norm,
  qAxis,
  qInvMul,
  qMul,
  qRot,
  solveFK,
  solveLeg,
  type FootState,
} from "./body";
import { FOOT_R, clipInfo, footGap, footPoints, legGap, planted, soleGap, type ClipInfo } from "./clipInfo";
import { ACT, GAITS, MOVE, NG, STAND, blur } from "./footwork";
import { loosenHands } from "./hands";
import { aimArms } from "./keeper";
import { ballPosition, createSample, guardGo, hash, sample, type MotionPlan } from "./motionPlan";
import { addRotation, createPose, curve, mixPose, samplePose, turnFace, type ClipData, type Pose, type PoseLayer } from "./pose";
import { J, JOINT_COUNT, jointIndex } from "./rig";

const FPS = 60;
const DT = 1 / FPS;
const DEG = Math.PI / 180;
const NQ = JOINT_COUNT * 4;
const Q15 = 32767;

/** 立ったまま踏み直す目安：置き場のずれ（m）と、向きのずれ */
const STEP_M = 0.075;
const STEP_TURN = 17 * DEG;
/** 体だけが回って、足先との向きの差が開いたら、指の付け根を軸に足を回す。[回し始める差, 開いてよい限り] と、そのときに上げるかかと（毎秒 1 回転の速さで） */
const PIVOT = [24 * DEG, 44 * DEG];
const PIVOT_HEEL = 22 * DEG;
/** 踏み直す足が、着く先を見越してよい、体の回り */
const SEE_TURN = 26 * DEG;
/** 動作の中（両足が着いている間）で踏み直すのは、ずれが上の目安の何倍からか。[キーパーが捕ったあと, そのほか] と、その 1 歩のコマ */
const STEP_IN = [1.6, 2.4];
const STEP_IN_FRAMES = 16;
/** 横へ倒れる間は、置いた足がこれだけ体から離れたら、引きずらずに離す（m） */
const SLIP_M = 0.12;
/** 踏み直す足を反対の足に替えるのは、反対の足のずれが、これより大きい割合のときだけ（[近い足, 遠くに残った足]） */
const FAR_FOOT = [0.4, 0.8];
/** 終わりの間際の踏み直しは、ここまで速くしてよい（コマ） */
const LAST_STEP = 15;
/** 踏み直した足は、少なくともこれだけ着いてから、次の 1 歩に出す（コマ） */
const SET_FRAMES = 12;
/** 両足が着いているとき、腰からこれより後ろに残った足は、すぐ離す（m。足首から股関節まで） */
const LEFT_BEHIND_M = 0.44;
/** 左右の足の裏の中心の、横の間の下限（m）。立っているとき・歩いているとき */
const APART_M = 0.15;
const APART_WALK = 0.1;
/** 着いたばかりの足を待って踏み直す、歩き出すまでの余り（コマ） */
const WAIT_ROOM = 36;
/** 踏み直しの置き場を、反対の足から離すために、外へずらす量の限り（m） */
const APART_MOST = 0.16;
/** 歩いていて、前後に開いて着くときの横の間（m） */
const APART_STRIDE = 0.03;
/** 向きを変えながら着く足が、着いている足に重ならないように残すすき間（m） */
const SOLE_GAP = 0.012;
/** 足が着いてから、反対の足がその横を抜けるまで（コマ） */
const PASS_FRAMES = 10;
/** 宙の脚が、着いている脚をよけるときに残すすき間と、ずらす量の限り（m） */
const LEG_GAP = 0.006;
const LEG_DODGE = 0.16;
/** よけ始め・よけ終わりにかけるコマ数と、よけた量に合わせて足を高く上げる割合 */
const LEG_RAMP = 4;
const LEG_OVER = 0.2;
/** よけてもまだ重なるとき（重なりの 2 乗の和）は、体といっしょに回り込む道を試す。その道へ移る・戻るコマ数と、体の回り（ラジアン） */
const LEG_LEFT = 0.0008;
const ROUND_FRAMES = 6;
const ROUND_TURN = 0.35;
/** 走り出す・止まる・曲がるときに、足を反対側へずらして着く量（加速 1G あたり m）と、その限り（m） */
const PLANT_M = 0.5;
const PLANT_MAX = 0.17;
/** 体を、加速の向きへ倒す割合（1 なら、足から重心への線が力の向きと同じになる） */
const LEAN = 0.62;
/** ゆっくり動いている間は、あまり倒さない：倒す角度の限り（ラジアン。[歩く速さまで, 走る速さから]）と、その速さ（m/s） */
const LEAN_MOST = [14 * DEG, 32 * DEG];
const LEAN_MPS = [1.6, 5];
/**
 * 曲がる間（横への加速が、始まりの値から終わりの値まで。G）は、外の足をもっと体の外へ着き（加速 1G あたりの m と、その限り）、
 * 腰を落として（m）、体をもっと内へ倒す（割合）
 */
const TURN_G = [0.16, 0.5];
const TURN_M = 0.78;
const TURN_MAX = 0.3;
const TURN_SINK = 0.05;
const TURN_LEAN = 0.72;
/** 球を持つ相手に、低い構えで付いて動く間の、腰の沈み（m） */
const GUARD_SINK = 0.075;
/**
 * 走りながら止まろうとする間（減速が、始まりの値から終わりの値まで。G）は、足をもっと前へ着き（加速 1G あたりの m と、その限り）、
 * 腰を落とし（m）、つま先を上げてかかとから着き（角度）、離れるまでかかとを上げない（割合）
 */
const BRAKE_G = [0.14, 0.42];
const BRAKE_M = 0.8;
const BRAKE_MAX = 0.36;
const BRAKE_SINK = 0.085;
const BRAKE_TOE = 15 * DEG;
/** そのときに、膝へ余分に残す曲がり（脚の長さに対する割合） */
const BRAKE_BEND = 0.024;
const BRAKE_FLAT = 0.7;
/** 止まる強さが、消え始める速さと、消える速さ（m/s）。沈んだ腰が、止まったあとに戻るまでの時間（秒） */
const BRAKE_MPS = [1.45, 0.35];
const BRAKE_RISE_S = 0.42;
/** 地面にある足は、脚がここまで伸びたら離す */
const REACH = LEG_REACH_M * 0.978;
/** 遅い人が、反対の足が着くまで足を離さずに待てる、届く長さの足りなさ（m） */
const WAIT_REACH = 0.05;
/** 宙の脚は、ここから先はやわらかく伸び止まる。[始まり, 限り] */
const STRETCH = [LEG_REACH_M * 0.955, LEG_REACH_M * 0.996];
/** 足を着く瞬間に、膝にこれだけの余りを残す（脚の長さに対する割合）。伸び切って着くと、次のコマで膝が急に折れる */
const LAND_REACH = LEG_REACH_M * 0.992;
/** 着く前後の膝の折れ方の限り（1 コマあたり。ラジアン） */
const FOLD = 11 * DEG;
/**
 * 足が芝を離れる前後・着く前の膝：曲がる速さの跳びがこれより大きい所だけ（1 コマに）、いちばんなめらかな曲線でつなぎ直す。
 * FRAMES = 宙のコマ数・HOLD = もとの形を守る強さ・CLEAR = 足の裏を芝から離しておく高さ（m。離れて・着く前の、1・2・3・4 コマから先）・
 * EARLY = 離れる 1・2・3 コマ前に、足を先に浮かせてよい高さ（m）
 */
const OFF_KINK = 9 * DEG;
const OFF_FRAMES = 7;
const OFF_HOLD = 0.1;
const OFF_CLEAR_M = [0.01, 0.02, 0.03, 0.04];
const OFF_EARLY_M = [0.016, 0.007, 0.002];
/** かかとを上げたまま着くのは、この角度まで（ラジアン） */
const TOE_LAND = 10 * DEG;
/** 着いている足のかかとが上がる限り：[体の下にある間, 後ろに残ったとき]。足の裏の中心が体の真ん中より後ろにある長さ（m）で、間をつなぐ。横へ動く間は、これだけ */
const HEEL_UP = [12 * DEG, 64 * DEG];
const HEEL_BACK = [0.05, 0.55];
const HEEL_SIDE = 34 * DEG;
/** つま先の先が、指の付け根よりこれだけ低い間に、つま先を寝かせる（m） */
const SAG_M = [0.012, 0.03];
/** 片足が宙にある長さの限り（コマ）。[歩く・ゆっくり走る, 速く走る] */
const LONG_SWING = [27, 38];
/** 離れたあと・着く前の、この間（コマ）で、置いてある足と下書きの足のずれを、速さごとつなぐ */
const LEAVE_FRAMES = 6;
const LAND_FRAMES = 5;
/** 着く時に、下書きの足がまだ高いときは、その高さ（m）× この数だけ、長い間でつなぐ（コマ） */
const LATE_FRAMES = 70;
/** 下書きの足が、着いている間の低さからこれだけ上がったら、離れたことにする（m） */
const OFF_M = 0.012;
/** 競って跳ぶ人・足を出す人の足は、下書きの足がここまで上がってから、動きのファイルの形へ戻す（m）。足を出す人は、球に届くこれだけ前（コマ）までに */
const FREE_CLIP = /^(jump|header|block|poke)/;
const FREE_M = 0.03;
const FREE_LEAD = 14;
/** 足の置き場が大事な動き：抱き合う前の最後の 1 歩・キーパーの構え直しと、横への 1 歩。球を蹴る脚と違い、動きの中でも、足は、離れた所から次の置き場へ運ぶ */
const PLACED_CLIP = /^(hug|gk_split|gk_step)/;
/** 運ぶ足の裏と芝の、いちばん高い所のすき間（m。下書きの足がこれより低いときだけ持ち上げる） */
const CLEAR_M = [0.025, 0.034];
/** 速く運んでいる足は、芝からこれだけは離す（m）。[この速さから, この速さで いちばん高く]（m/秒） */
const SKIM_M = 0.048;
const SKIM_MPS = [0.8, 6.5];
/** 離れて・着くまでの間、この範囲（コマ）でだんだん効かせる。ボールに触る前後は、効かせない（足を切り返して触る前は、短い間だけ） */
const SKIM_IN = 5;
const SKIM_BALL = [7, 14];
const SKIM_CUT = [2, 7];
/** 終わりまでに下ろせない足は、上げない（コマ） */
const LAST_FRAMES = 15;
/** 跳んで着いた足は、この間（コマ）は離さない */
const LANDED_FRAMES = 8;
/** 足が届かないときに、腰を落としてよい量（m）。それより届かなければ、足を先に離す */
const SINK_M = 0.03;
/**
 * 離れる前の足は、脚が伸び切る前に、かかとをさらに上げる（膝が一瞬で突っ張らないように）。
 * かかとがこの角度の間で始まり、足すのは HEEL_MORE、合わせて HEEL_MAX まで。脚は HEEL_REACH より伸ばさない（m）
 */
const HEEL_FROM = [8 * DEG, 30 * DEG];
const HEEL_MORE = 26 * DEG;
const HEEL_MAX = 80 * DEG;
const HEEL_REACH = LEG_REACH_M * 0.964;
/**
 * 後ろへ残った足は、かかとを上げて、指の付け根で体を送る。腰が足首よりこれだけ先へ行く間に始まり（m）、
 * 脚の届く長さを TRAIL_REACH まで足せる（m）。上げてよい角度は TRAIL_HEEL まで
 */
const TRAIL_M = [0.05, 0.2];
const TRAIL_REACH = 0.08;
const TRAIL_HEEL = 50 * DEG;
const TRAIL_MPS = [2.8, 4.6];
/** これより遅い間は、反対の足が着くまで、足を離さない（m/秒）。上の値までは、宙の間を AIR_FRAMES まで許す */
const GROUNDED_MPS = [2.1, 3.1];
const AIR_FRAMES = 5;
/** 倒れ込むキーパーの足が、置き場のずれを消すまで（コマ） */
const SAVE_SPAN = 20;
/** 足で球を止めてから、その足を下ろすまで（コマ） */
const TRAP_DOWN = 9;
/** 足を運ぶのに、これより短くしない（コマ）。近い所へは、この速さ（m/s）で運べる間まで */
const SHORT_SWING = 10;
const SHORT_SWING_MPS = 5;
/** 離れるのがこれだけ遅れた足は（コマ。[ここから, この幅で]）、下書きの足を追わずに、置き場から置き場へまっすぐ運ぶ */
const LATE_OFF = [1, 4];
/** 支える足が届かなくなる前に着く 1 歩の、いちばん短い振り（コマ） */
const QUICK_SWING = 13;
/** かかとを上げ足すのと、離れてから戻すのにかけるコマ */
const HEEL_IN = 9;
const HEEL_OUT = 7;
/** 着いている脚の膝が、1 コマに伸びてよい角度と、かかとを上げて試す刻み */
const UNBEND = 7 * DEG;
const HEEL_TRY = 1.5 * DEG;
/** つま先の先（足首の骨の座標）と、ボールに触る高さ・ボールの中心までの間（m） */
const TIP: [number, number, number] = [0.005, -0.055, 0.237];
/** 足の内側・外側で触るときの、当てる所（足首の骨の座標。x は体の外側へ向かって +） */
const INSIDE: [number, number, number] = [-0.049, -0.03, 0.085];
const OUTSIDE: [number, number, number] = [0.063, -0.045, 0.12];
/** ボールの出る向きが、足の内側へこれより開いたら内側で、外側へこれより開いたら外側で触る */
const TO_INSIDE = 35 * DEG;
const TO_OUTSIDE = -30 * DEG;
/** そのとき、つま先を内へ・外へ向けてよい角度 */
const FACE_IN = 45 * DEG;
const FACE_OUT = 35 * DEG;
/** 足首から、足の裏の中心・指の付け根まで（前へ。m） */
const BALL_AHEAD = 0.1265;
/** 足の裏の中心から、指の付け根まで（m） */
const PIVOT_AT = BALL_AHEAD - MID_Z;
const TIP_Y = 0.085;
const TIP_GAP = 0.107;
/** ボールへ足を伸ばす・戻すのにかけるコマと、つま先を下げる角度 */
const POKE_IN = 11;
const POKE_OUT = 6;
const POKE_TIP = 20 * DEG;
/** ボールへ運ぶ足の裏と、芝との間（m） */
const POKE_CLEAR = 0.03;
/** 触ってから着くまでに、足が前へ流れる量（走る速さ × 秒） */
const POKE_FLOW = 0.034;
/** 触ってから着くまでの、いちばん長い間（コマ） */
const POKE_LAND = 14;
/** ボールへ伸ばす脚の、股関節から足首までの限り（m） */
const POKE_REACH = LEG_REACH_M * 0.972;
/** 折り返すひと触りで、腰を落とす量（m）と、その前後のコマ */
const CUT_SINK = 0.075;
const CUT_FRAMES = [15, 22];
/** 来た球を受けるひと触りで、腰を落とす量（m）と、落とし始め・落とし終わり・戻し終わりのコマ */
const TAKE_SINK = 0.08;
const TAKE_FRAMES = [27, 9, 14];
/** 相手のそばを運ぶ人が、腰を落とす量（m）と、触る前後の長さ（コマ） */
const TIGHT_SINK = 0.055;
const TIGHT_FRAMES = 34;
/** 前のボールへ足を伸ばすときに、足りないぶん、支える膝を曲げて腰を落とす量の限り（m） */
const POKE_SINK = 0.075;
/** 折り返す足が、ボールの向こうへ回るときの、外へのふくらみと高さ（m） */
const CUT_ROUND = 0.12;
const CUT_OVER = 0.07;
/** 折り返す足が、触れる前・触れたあとに宙にいる長さ（コマ）と、その前に着いている長さ。歩きの決まりのままだと 0.15 秒で 1 m 運ぶことになり、足だけが飛んで見える */
const CUT_SWING = [14, 6];
const CUT_STANCE = 9;
/** ボールの半径と、足との間に残すすき間（m） */
const BALL_R = 0.11;
const BALL_GAP = 0.006;
/** ボールをよけて足をずらす量の限り（m。置いた足・宙の足・蹴るときに支える足。支える足は、来るボールを体の前へ通す）と、宙の足がよけ始める・戻すのにかけるコマ */
const DODGE_MAX = 0.17;
const DODGE_AIR = 0.24;
const DODGE_PIVOT = 0.34;
/** 止めた足と、転がり出した球が、これより深く重なるなら（m）、横へよけずに、足を上げて球の上をまたぐ。上げ始めて上がり切るまでの、いちばん短い間（コマ）と、上げる高さの限り（m） */
const STEP_OVER_M = 0.05;
const STEP_OVER_FRAMES = 6;
const STEP_OVER_TOP = 0.3;
/** 置いた足の上を「横切る」とみなす、ボールの速さ（m/秒） */
const PASSING_MPS = 3;
const DODGE_FRAMES = 8;

const CLAVICLES = [jointIndex("clavicle_l"), jointIndex("clavicle_r")];

/**
 * 運ぶボールに、足のどこで触るか。まっすぐ出すならつま先、折り返すなら足の内側（外へ出すなら外側）で、
 * 当てる所がボールの出る向きを向くように、つま先を回す。
 * at = 当てる所（足首の骨の座標）、turn = 足の向きへ足す角度、nx・nz = 当てる所の向く方（世界の向き）、
 * way = ボールの向こうへ回る側（体の左が +。まっすぐなら 0）
 */
function faceOf(h: { side: 0 | 1; dx: number; dz: number }, yaw: number): { at: [number, number, number]; turn: number; nx: number; nz: number; way: number } {
  // 右足の内側は左（+）、左足の内側は右（-）
  const inner = h.side ? 1 : -1;
  const open = wrap(Math.atan2(h.dx, h.dz) - yaw) * inner;
  if (open <= TO_INSIDE && open >= TO_OUTSIDE) return { at: TIP, turn: 0, nx: h.dx, nz: h.dz, way: 0 };
  const inside = open > 0;
  const base = inside ? 90 * DEG : -90 * DEG;
  const turn = clamp(open - base, -FACE_OUT, FACE_IN);
  const n = yaw + (turn + base) * inner;
  const p = inside ? INSIDE : OUTSIDE;
  return { at: [-inner * p[0], p[1], p[2]], turn: turn * inner, nx: Math.sin(n), nz: Math.cos(n), way: inside ? -inner : inner };
}

/** 足が体の後ろに残っている割合（走りでは、動きのファイルの蹴り出しに任せる）。dx・dz = 股関節から足首まで（体の座標）、yaw = 体から見た足の向き、mps = 速さ */
const trailing = (dx: number, dz: number, yaw: number, mps: number): number =>
  smooth((-(dx * Math.sin(yaw) + dz * Math.cos(yaw)) - TRAIL_M[0]) / (TRAIL_M[1] - TRAIL_M[0])) * (1 - smooth((mps - TRAIL_MPS[0]) / (TRAIL_MPS[1] - TRAIL_MPS[0])));

/** 膝の曲がり（伸び切って 0）。a・b = 腿とすねの長さ、d = 股関節から足首まで */
const kneeBend = (a: number, b: number, d: number): number => Math.acos(clamp((d * d - a * a - b * b) / (2 * a * b), -1, 1));

const legLength = (a: number, b: number, bend: number): number => Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(bend));

/** 足の裏の、かかと・指の付け根・つま先（足首の骨の座標の、高さと前後） */
const SOLE = [
  [-ANKLE_H, -0.064],
  [-ANKLE_H, BALL_AHEAD],
  [TIP[1], TIP[2]],
];

/** 蹴り出しで反ったつま先を、離れてから戻すコマ */
const TOE_BACK = 9;

/** ならす重み（前後 1〜4 コマ） */
const EASE = [
  [1, 2, 1],
  [1, 4, 6, 4, 1],
  [1, 6, 15, 20, 15, 6, 1],
  [1, 8, 28, 56, 70, 56, 28, 8, 1],
].map((l) => l.map((v) => v / l.reduce((a, b) => a + b)));

/** 0 で始まって 0 で終わり、出だしの傾きが 1 の線（速さの差を、少しずつ消すのに使う） */
const kick = (k: number): number => (k <= 0 || k >= 1 ? 0 : k * (1 - k) * (1 - k));

/** 立ったままの踏み直しの、かかとの角度：かかとから離れ、つま先を少し上げて着く */
const peel = (u: number): number =>
  u < 0.38 ? smooth(u / 0.38) : u < 0.8 ? 1 - 1.32 * smooth((u - 0.38) / 0.42) : -0.32 * (1 - smooth((u - 0.8) / 0.2));

interface Baked {
  rot: Int16Array;
  /** 腰の位置（x, y, z） */
  pel: Float32Array;
}

export interface Performance {
  /** 時刻 t の姿勢。まだ作っていない人なら、ここで作る。知らない id は false */
  read(id: string, t: number, out: Pose): boolean;
  /**
   * read と同じ。まだ作っていない人は、作らずに、下書き（動きを重ね合わせただけの姿勢）を返す。
   * rough = 作り終わった人にも混ぜる、下書きの割合（作り終わった瞬間に、足が跳ばないように）
   */
  glance(id: string, t: number, out: Pose, rough: number): boolean;
  /** まだ作っていない人のぶんを、少しだけ作り進める。残りの人数を返す */
  work(): number;
  /** 作り終わった人の一覧（作り直すときに、動きの変わらない人のぶんを引き継ぐ） */
  done: ReadonlyMap<string, Baked>;
  plan: MotionPlan;
  clips: ReadonlyMap<string, ClipData>;
}

const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v);
const smooth = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
};
/** 端の速さも加速も 0 */
const smoother = (v: number): number => {
  const t = clamp(v, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const wrap = (a: number): number => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

/** 中身が同じか（数・文字・配列・入れ子） */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (ArrayBuffer.isView(a) || Array.isArray(a)) {
    const [p, q] = [a as ArrayLike<unknown>, b as ArrayLike<unknown>];
    if (p.length !== q.length) return false;
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i] && !same(p[i], q[i])) return false;
    return true;
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** 首と胸で、動きの顔から向け直してよい角度の限り */
const FACE_TURN = 72 * DEG;
const FACE_NOD = 48 * DEG;
const ARMS = [["upperarm_l", "lowerarm_l"], ["upperarm_r", "lowerarm_r"]].map((a) => a.map(jointIndex));
/** 釣り合いを取る腕の開きと肘の曲げ。曲がる側の腕は、外側の腕の、この割合 */
const FLARE_WIDE = 34 * DEG;
const FLARE_BEND = 26 * DEG;
const FLARE_IN = 0.55;
const HEAD_CHAIN = ["pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head"].map(jointIndex);

/** 下書き：動きを重ね合わせた姿勢に、体のくせと、顔の向きを足す */
function createDraft(plan: MotionPlan, clips: ReadonlyMap<string, ClipData>) {
  const S = createSample();
  const chain = new Float64Array(8);
  const face = new Float64Array(3);
  const layers: PoseLayer[] = [];
  const pool: PoseLayer[] = Array.from({ length: S.layers.length }, () => ({ clip: null as unknown as ClipData, time: 0, weight: 0, upper: false }));
  return (id: string, t: number, pose: Pose): number => {
    if (!sample(plan, id, t, S)) return 0;
    layers.length = 0;
    for (let k = 0; k < S.count; k++) {
      const l = S.layers[k];
      const clip = clips.get(l.clip);
      if (!clip) continue;
      const p = pool[k];
      p.clip = clip;
      p.time = l.time;
      p.weight = l.weight;
      p.upper = l.upper;
      layers.push(p);
    }
    samplePose(layers, pose);
    // 横への傾きは、顔までは倒さない
    addRotation(pose, J.spine2, S.sway.lean + S.habit.lean, S.sway.twist, -S.sway.roll);
    if (S.sway.roll) addRotation(pose, J.neck, 0, 0, S.sway.roll * 0.7);
    ARMS.forEach(([upper, lower], s) => {
      const out = Math.abs(S.flare) * (S.flare > 0 === (s === 1) ? 1 : FLARE_IN);
      const wide = S.habit.wide + FLARE_WIDE * out;
      addRotation(pose, upper, S.low, 0, s ? -wide : wide);
      addRotation(pose, lower, -S.habit.bend - FLARE_BEND * out, 0, 0);
    });
    let yaw = S.look.yaw * S.look.weight;
    let pitch = -S.look.pitch * S.look.weight;
    if (S.look.fix > 0.001) {
      // 動きの中の顔の向きを読んで、見る所までの残りを足す
      for (let c = 0; c < 4; c++) chain[c] = pose.rot[HEAD_CHAIN[0] * 4 + c];
      for (let k = 1; k < HEAD_CHAIN.length; k++) {
        qMul(chain, 0, pose.rot, HEAD_CHAIN[k] * 4, chain, 4);
        for (let c = 0; c < 4; c++) chain[c] = chain[4 + c];
      }
      qRot(chain, 0, 0, 0, 1, face, 0);
      const turn = clamp(wrap(S.look.yaw - Math.atan2(face[0], face[2])), -FACE_TURN, FACE_TURN);
      const nod = clamp(S.look.pitch - Math.asin(clamp(face[1], -1, 1)), -FACE_NOD, FACE_NOD);
      yaw += turn * S.look.fix;
      pitch -= nod * S.look.fix;
    }
    turnFace(pose, yaw + S.look.turn, pitch - S.look.tip);
    addRotation(pose, J.head, 0, S.sway.head * (1 - S.look.weight * 0.6), 0);
    return S.action;
  };
}

/** 止めて見ている間の息づかい。立っている人の胸と肩だけを、ゆっくり動かす。seed・amount は 0〜1 */
export function breathe(pose: Pose, clock: number, seed: number, amount: number): void {
  const u = (clock / (2.7 + seed * 0.9) + seed * 5) % 1;
  // 吸う方が短く、吐く方が長い
  const b = (0.5 - 0.5 * Math.cos(Math.PI * (u < 0.4 ? u / 0.4 : 1 + (u - 0.4) / 0.6))) * amount * DEG;
  addRotation(pose, J.spine3, -2.6 * b, 0, 0);
  addRotation(pose, J.neck, 1.6 * b, 0, 0);
  addRotation(pose, CLAVICLES[0], 0, 0, 2.6 * b);
  addRotation(pose, CLAVICLES[1], 0, 0, -2.4 * b);
}

/** previous を渡すと、動きの変わらない人のぶんは作り直さない */
/** 足がボールをよけるのは、これより近い所だけ（m） */
const BALL_NEAR_M = 1.6;

/** 前の計画と比べて、その人の近くを通るボールの道すじが変わっていないか（足は、ボールをよけて動く） */
function sameBall(a: MotionPlan, b: MotionPlan): (id: string) => boolean {
  const [p, q] = [a, b].map((plan) => {
    const out = new Float32Array(plan.frames * 3);
    const o = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < plan.frames; i++) {
      ballPosition(plan.ball, i / FPS - plan.leadIn, o);
      out.set([o.x, o.y, o.z], i * 3);
    }
    return out;
  });
  const moved: number[] = [];
  for (let i = 0; i < b.frames; i++) if (norm(p[i * 3] - q[i * 3], p[i * 3 + 1] - q[i * 3 + 1], p[i * 3 + 2] - q[i * 3 + 2]) > 0.002) moved.push(i);
  return (id) => {
    const tr = b.tracks.get(id);
    return !!tr && !moved.some((i) => [p, q].some((c) => norm(c[i * 3] - tr.x[i], c[i * 3 + 2] - tr.z[i]) < BALL_NEAR_M));
  };
}

export function createPerformance(plan: MotionPlan, clips: ReadonlyMap<string, ClipData>, previous?: Performance | null): Performance {
  const done = new Map<string, Baked>();
  const weights = new Float64Array(4);
  /** 作る順番：ボールに触る人から、触る時刻の早い順に。作り終わる前に再生しても、見ている所が先に仕上がる */
  const turn = new Map([...plan.tracks].map(([id, tr]) => [id, Math.min(999, ...tr.touches.map((h) => h.t), ...tr.actions.map((a) => (a.upper ? 999 : a.contact)))]));
  const ids = [...plan.tracks.keys()].sort((a, b) => turn.get(a)! - turn.get(b)!);
  if (previous && previous.clips === clips && previous.plan.frames === plan.frames && previous.plan.leadIn === plan.leadIn) {
    const ballStays = sameBall(previous.plan, plan);
    for (const [id, b] of previous.done) if (same(previous.plan.tracks.get(id), plan.tracks.get(id)) && ballStays(id)) done.set(id, b);
  }
  const draft = createDraft(plan, clips);
  const loose = createPose();
  /** 作りかけの人 */
  let half: { id: string; steps: Generator<undefined, Baked> } | null = null;
  const get = (id: string): Baked | null => {
    const b = done.get(id);
    if (b || !plan.tracks.has(id)) return b ?? null;
    const steps = half?.id === id ? half.steps : bake(plan, clips, id);
    if (half?.id === id) half = null;
    let r = steps.next();
    while (!r.done) r = steps.next();
    done.set(id, r.value);
    return r.value;
  };
  const self: Performance = {
    done,
    plan,
    clips,
    glance(id, t, out, rough) {
      if (!plan.tracks.has(id)) return false;
      if (!done.has(id)) draft(id, t, out);
      else {
        self.read(id, t, out);
        if (rough > 0) {
          draft(id, t, loose);
          mixPose(out, loose, smooth(rough));
        }
      }
      return true;
    },
    read(id, t, out) {
      const b = get(id);
      if (!b) return false;
      const f = clamp((t + plan.leadIn) * FPS, 0, plan.frames - 1);
      const i = Math.floor(f);
      curve(f - i, weights);
      const { rot, pel } = b;
      const M = i * NQ;
      out.rot.fill(0);
      out.pel.fill(0);
      for (let m = 0; m < 4; m++) {
        const v = weights[m];
        if (!v) continue;
        const e = clamp(i + m - 1, 0, plan.frames - 1);
        const A = e * NQ;
        for (let o = 0; o < NQ; o += 4) {
          const dot = rot[M + o] * rot[A + o] + rot[M + o + 1] * rot[A + o + 1] + rot[M + o + 2] * rot[A + o + 2] + rot[M + o + 3] * rot[A + o + 3];
          const w = dot < 0 ? -v : v;
          for (let c = 0; c < 4; c++) out.rot[o + c] += rot[A + o + c] * w;
        }
        for (let c = 0; c < 3; c++) out.pel[c] += pel[e * 3 + c] * v;
      }
      for (let o = 0; o < NQ; o += 4) {
        const l = 1 / (Math.sqrt(out.rot[o] ** 2 + out.rot[o + 1] ** 2 + out.rot[o + 2] ** 2 + out.rot[o + 3] ** 2) || 1);
        for (let c = 0; c < 4; c++) out.rot[o + c] *= l;
      }
      return true;
    },
    work() {
      const id = half?.id ?? ids.find((i) => !done.has(i));
      if (id === undefined) return 0;
      half ??= { id, steps: bake(plan, clips, id) };
      const r = half.steps.next();
      if (r.done) {
        done.set(id, r.value);
        half = null;
      }
      return ids.length - done.size;
    },
  };
  return self;
}

/** 片足ぶんの下書き（コマごと）。base = 足の裏の中心の置き場（世界の座標） */
interface FootTrack {
  /** 足首（体の座標） */
  ax: Float64Array;
  ay: Float64Array;
  az: Float64Array;
  /** 股関節（体の座標） */
  hx: Float64Array;
  hy: Float64Array;
  hz: Float64Array;
  /** 足の向き（体の座標の四元数） */
  q: Float64Array;
  /** 膝の軸（体の座標） */
  knee: Float64Array;
  bx: Float64Array;
  bz: Float64Array;
  yaw: Float64Array;
  low: Float64Array;
  /** つま先の先が、指の付け根より低い分。仕上がりでは、指の付け根で立つ割合（tread）だけ、つま先を芝に着ける */
  sag: Float64Array;
  tread: Float64Array;
  /** 足の角度（つま先を下げる向きが +） */
  pitch: Float64Array;
  /** 着いた足のかかとを下ろす角度 */
  flat: Float64Array;
  /** 予定では地面にある */
  on: Uint8Array;
  /** 仕上がりで、下書きからずらす量（世界の座標） */
  ex: Float64Array;
  ez: Float64Array;
  ey: Float64Array;
  /** 足の裏と地面の、最低のすき間 */
  up: Float64Array;
  /** 離れる・着く前後で、下書きの高さに足す量（地面の高さから、急に飛ばないようにする） */
  dy: Float64Array;
  /** つま先を下げる角度の追加 */
  tip: Float64Array;
  /** 仕上がりで地面にある */
  held: Uint8Array;
  /** 脚を逆算する割合。0 なら、下書きの関節の角度のまま（蹴る脚の振りを変えない） */
  fit: Float64Array;
}

const footTrack = (n: number): FootTrack => ({
  ax: new Float64Array(n),
  ay: new Float64Array(n),
  az: new Float64Array(n),
  hx: new Float64Array(n),
  hy: new Float64Array(n),
  hz: new Float64Array(n),
  q: new Float64Array(n * 4),
  knee: new Float64Array(n * 3),
  bx: new Float64Array(n),
  bz: new Float64Array(n),
  yaw: new Float64Array(n),
  low: new Float64Array(n),
  sag: new Float64Array(n),
  tread: new Float64Array(n),
  pitch: new Float64Array(n),
  flat: new Float64Array(n),
  on: new Uint8Array(n),
  ex: new Float64Array(n),
  ez: new Float64Array(n),
  ey: new Float64Array(n),
  up: new Float64Array(n),
  dy: new Float64Array(n),
  tip: new Float64Array(n),
  held: new Uint8Array(n),
  fit: new Float64Array(n).fill(1),
});

/** 1 人ぶんを作る。重いので、ところどころで手を止められるようにしてある（yield。遅い端末でも、作っている間の画面が引っかからない） */
function* bake(plan: MotionPlan, clips: ReadonlyMap<string, ClipData>, id: string): Generator<undefined, Baked> {
  const tr = plan.tracks.get(id)!;
  const n = plan.frames;
  const { mode, x: X, z: Z, yaw: Y, vx, vz, phase, gait, moveW } = tr;
  const timeOf = (i: number) => i * DT - plan.leadIn;
  const frameAt = (t: number) => Math.round((t + plan.leadIn) * FPS);
  const body = tr.actions.filter((a) => !a.upper);
  const infoOf = (name: string): ClipInfo | null => {
    const c = clips.get(name);
    return c ? clipInfo(c) : null;
  };
  const duty = GAITS.map((g) => infoOf(g)?.duty ?? 0.4);

  /* ---------- 1. 下書き：動きを重ね合わせた姿勢 ---------- */
  const rot = new Float32Array(n * NQ);
  const pel = new Float64Array(n * 3);
  const act = new Float32Array(n);
  const draft = createDraft(plan, clips);
  const pose = createPose();
  const feet: [FootTrack, FootTrack] = [footTrack(n), footTrack(n)];
  const G = new Float64Array(NQ);
  const P = new Float64Array(JOINT_COUNT * 3);
  const f: FootState = { yaw: 0, pitch: 0, x: 0, z: 0, low: 0, sag: 0 };
  for (let i = 0; i < n; i++) {
    if (i % 60 === 59) yield;
    act[i] = draft(id, timeOf(i), pose);
    rot.set(pose.rot, i * NQ);
    for (let c = 0; c < 3; c++) pel[i * 3 + c] = pose.pel[c];
    solveFK(pose.rot, 0, pose.pel[0], pose.pel[1], pose.pel[2], LOWER_JOINTS, G, P);
    const cs = Math.cos(Y[i]);
    const sn = Math.sin(Y[i]);
    for (const s of [0, 1] as const) {
      const t = feet[s];
      const v = LEGS[s].foot * 3;
      footState(G, P, s, f);
      t.ax[i] = P[v];
      t.ay[i] = P[v + 1];
      t.az[i] = P[v + 2];
      const h = LEGS[s].thigh * 3;
      t.hx[i] = P[h];
      t.hy[i] = P[h + 1];
      t.hz[i] = P[h + 2];
      for (let c = 0; c < 4; c++) t.q[i * 4 + c] = G[LEGS[s].foot * 4 + c];
      kneeAxis(G, s, t.knee, i * 3);
      t.bx[i] = X[i] + cs * f.x + sn * f.z;
      t.bz[i] = Z[i] - sn * f.x + cs * f.z;
      t.yaw[i] = Y[i] + f.yaw;
      t.low[i] = f.low;
      t.sag[i] = f.sag;
      t.pitch[i] = f.pitch;
    }
  }

  yield;

  /* ---------- 2. 体の傾き（走り出す・止まる・曲がる） ---------- */
  const lx = new Float64Array(n);
  const lz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 3);
    const b = Math.min(n - 1, i + 3);
    lx[i] = (vx[b] - vx[a]) / ((b - a) * DT * 9.81);
    lz[i] = (vz[b] - vz[a]) / ((b - a) * DT * 9.81);
    const l = norm(lx[i], lz[i]);
    const k = (l > 0.6 ? 0.6 / l : 1) * (1 - act[i]);
    lx[i] *= k;
    lz[i] *= k;
  }
  blur(lx, 4, 2);
  blur(lz, 4, 2);
  /** 止まろうとしている強さ（0〜1） */
  const brake = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = norm(vx[i], vz[i]);
    if (mode[i] !== MOVE || v < 0.5) continue;
    const g = -(lx[i] * vx[i] + lz[i] * vz[i]) / v;
    brake[i] = smooth((g - BRAKE_G[0]) / (BRAKE_G[1] - BRAKE_G[0])) * smooth((v - BRAKE_MPS[1]) / (BRAKE_MPS[0] - BRAKE_MPS[1]));
  }
  blur(brake, 5, 2);
  /** 曲がっている強さ（0〜1）。横への加速だけを見る */
  const turn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = norm(vx[i], vz[i]);
    if (mode[i] !== MOVE || v < 0.8) continue;
    const g = Math.abs(lx[i] * vz[i] - lz[i] * vx[i]) / v;
    turn[i] = smooth((g - TURN_G[0]) / (TURN_G[1] - TURN_G[0])) * smooth((v - 1.2) / 1.2);
  }
  blur(turn, 6, 2);
  /** 止まる勢い・曲がる勢いで、腰が沈む量（m）。止まったあと、だんだん戻る */
  const dip = brake.map((b, i) => Math.max(b * BRAKE_SINK, turn[i] * TURN_SINK, tr.guard[i] ? GUARD_SINK * tr.guard[i] * moveW[i] * (1 - act[i]) * guardGo(norm(vx[i], vz[i])) : 0));
  for (let i = 1; i < n; i++) dip[i] = Math.max(dip[i], (dip[i - 1] - (BRAKE_SINK * DT) / BRAKE_RISE_S) * (1 - act[i]));
  blur(dip, 6, 2);

  /* ---------- 3. 足の置き場 ---------- */
  for (let i = 0; i < n; i++) {
    const m = mode[i];
    let d = 0;
    if (m === MOVE) for (let g = 0; g < NG; g++) d += gait[i * NG + g] * duty[g];
    d = Math.min(0.78, d + (1 - moveW[i]) * 0.18);
    for (const s of [0, 1] as const) {
      let on = 1;
      if (m === MOVE) {
        const u = phase[i] - (s ? 0.5 : 0);
        on = u - Math.floor(u) < d ? 1 : 0;
      } else if (m >= ACT) {
        const a = body[m - ACT];
        const info = infoOf(a.clip);
        on = !info || planted(info, s, timeOf(i) - a.zero) ? 1 : 0;
      }
      feet[s].on[i] = on;
    }
  }
  // 動きの混ざり方で、離れる時刻は少し変わる：下書きの足が芝を離れたら、そこで離す
  for (const t of feet) {
    for (let i = 0; i < n; i++) {
      if (!t.on[i] || mode[i] !== MOVE) continue;
      let e = i;
      while (e + 1 < n && t.on[e + 1] && mode[e + 1] === MOVE) e++;
      if (e + 1 < n && mode[e + 1] === MOVE) {
        let base = 9;
        for (let k = i + ((e - i) >> 2); k <= (i + e) >> 1; k++) base = Math.min(base, t.low[k]);
        for (let k = ((i + e) >> 1) + 1; k <= e; k++) {
          if (t.low[k] - base < OFF_M || moveW[k] < 0.7) continue;
          t.on.fill(0, k, e + 1);
          break;
        }
      }
      i = e;
    }
  }
  // 蹴ったあと抜けるところ：動きの中で離れる足は、歩きの決まりより先に離す（後ろに残って、脚が伸び切らないように）
  for (const a of body) {
    const info = infoOf(a.clip);
    const i0 = frameAt(a.outStart);
    if (!info || i0 <= 0 || i0 >= n || mode[i0] !== MOVE) continue;
    for (const s of [0, 1] as const) {
      if (planted(info, s, timeOf(i0) + 0.05 - a.zero)) continue;
      for (let i = i0; i < n && feet[s].on[i] && mode[i] === MOVE; i++) feet[s].on[i] = 0;
    }
  }
  for (const t of feet) {
    // 一瞬だけ離れる・一瞬だけ着く所をならす
    for (let i = 1; i < n; i++) {
      if (t.on[i] === t.on[i - 1]) continue;
      let j = i;
      while (j < n && t.on[j] === t.on[i]) j++;
      if (t.on[i] && mode[i] >= ACT && j < n && mode[j] === MOVE && j - i < LANDED_FRAMES) {
        t.on.fill(1, j, Math.min(n, i + LANDED_FRAMES));
        continue;
      }
      if (j < n ? j - i < (t.on[i] ? 3 : 6) : !t.on[i] && j - i < LAST_FRAMES) t.on.fill(t.on[i - 1], i, j);
    }
  }
  interface Swing {
    from: number;
    to: number;
    /** 置き場のずれを、これだけの間に運び終える（コマ） */
    span: number;
    e0: [number, number, number];
    e1: [number, number, number];
    /** 立ったままの踏み直し */
    small: boolean;
    /** 置き場から置き場へまっすぐ運ぶ割合。踏み直し・立ち止まる最後の 1 歩と、下書きの足がまだ速く動いているうちに着く（早めに下ろす）とき */
    direct: number;
    p0: { x: number; z: number };
    p1: { x: number; z: number };
    /** 踏み直しの間に、足が回る角度（体の回る側へ回す） */
    spin: number;
    lift: number;
    /** かかとを上げる角度（踏み直し） */
    peel: number;
    /** 離れる・着くときの、下書きの足の高さ */
    y0: number;
    y1: number;
    /** 離れる前・着いたあとの、下書きの足の速さ（1 コマあたり。x・z・向き・高さ）。下書きでも足が止まっていれば 0 */
    v0: [number, number, number, number];
    v1: [number, number, number, number];
    /** 球を止めた足は、止めたあと、ここから上げ直して次の置き場へ運ぶ（コマ。無ければ -1） */
    again: number;
  }
  const lock = feet.map((t) => ({ x: t.bx[0], z: t.bz[0], yaw: t.yaw[0] }));
  /** 下書きの足の向きを、1 周しても飛ばないように積み上げた物 */
  const wound = feet.map((t) => {
    const out = Float64Array.from(t.yaw);
    for (let i = 1; i < n; i++) out[i] = out[i - 1] + wrap(t.yaw[i] - t.yaw[i - 1]);
    return out;
  });
  const swing: (Swing | null)[] = [null, null];
  const since = [-99, -99];
  /** 反対の足が着くのを待って、離れるのが遅れているコマ数 */
  const wait = [0, 0];
  const err = (s: 0 | 1, at: { x: number; z: number; yaw: number }, i: number): [number, number, number] => {
    const t = feet[s];
    return [at.x - t.bx[i], at.z - t.bz[i], wrap(at.yaw - t.yaw[i])];
  };
  /** j から始まる接地の置き場。脚が届く所までに詰める */
  const place = (s: 0 | 1, j: number): { x: number; z: number; yaw: number } => {
    let at = spot(s, j);
    if (mode[j] === STAND) return clear(s, spread(s, at, Y[j], APART_M), Y[j]);
    if (mode[j] !== MOVE) return at;
    // 遅い間は、反対の足をまたいで着かない（ボールを運んでいる間は、ボールに合わせた置き場のまま。止まりかけたら、もう直す）
    const pace = smooth((norm(vx[j], vz[j]) - 1.8) / 1.4);
    const q = lock[s ? 0 : 1];
    // 横の間は、次に反対の足が横を抜けるころの向きで見る（曲がりながら歩くと、着いたときは間があっても、抜けるときに脚が交差する）
    const facing = Y[Math.min(n - 1, j + PASS_FRAMES)];
    if (pace < 1 && !tr.touches.some((h) => j > frameAt(h.t) - 12 && j < frameAt(h.t) + (h.cut || pace < 0.3 ? 12 : 30)))
      for (const yaw of [Y[j], facing]) {
        const front = Math.abs(Math.sin(yaw) * (at.x - q.x) + Math.cos(yaw) * (at.z - q.z));
        at = clear(s, spread(s, at, yaw, APART_WALK + (APART_STRIDE - APART_WALK) * smooth((front - 0.12) / 0.2) - 0.3 * pace), yaw);
      }
    const t = feet[s];
    const [ex, ez] = err(s, at, j);
    const cs = Math.cos(Y[j]);
    const sn = Math.sin(Y[j]);
    const dx = t.ax[j] + cs * ex - sn * ez - t.hx[j];
    const dz = t.az[j] + sn * ex + cs * ez - t.hz[j];
    const dy = t.hy[j] - dip[j] - (t.ay[j] - t.low[j]);
    const most = Math.sqrt(Math.max(0, (LAND_REACH * (1 - BRAKE_BEND * brake[j])) ** 2 - dy * dy));
    const far = norm(dx, dz);
    if (far <= most) return at;
    const k = (most - far) / far;
    return { x: at.x + (cs * dx + sn * dz) * k, z: at.z + (cs * dz - sn * dx) * k, yaw: at.yaw };
  };
  /** s の足を at に着いたときの、反対の足との横の間（体の向き yaw で見る。またいでいれば負） */
  const apart = (s: 0 | 1, at: { x: number; z: number }, yaw: number): number => {
    const q = lock[s ? 0 : 1];
    return (Math.cos(yaw) * (at.x - q.x) - Math.sin(yaw) * (at.z - q.z)) * (s ? -1 : 1);
  };
  /** 横の間が least より狭い置き場を、体の外側へ広げる */
  const spread = (s: 0 | 1, at: { x: number; z: number; yaw: number }, yaw: number, least: number, k = 1): { x: number; z: number; yaw: number } => {
    const short = (least - apart(s, at, yaw)) * k;
    if (short <= 0) return at;
    const w = s ? -short : short;
    return { x: at.x + Math.cos(yaw) * w, z: at.z - Math.sin(yaw) * w, yaw: at.yaw };
  };
  /** 着く足が、着いている反対の足に重なるなら、重ならない所まで、体の外側へずらす（回りながら着くと、向きの違う足が重なる） */
  const clear = (s: 0 | 1, at: { x: number; z: number; yaw: number }, yaw: number): { x: number; z: number; yaw: number } => {
    let out = at;
    for (let k = 0; k < 4; k++) {
      const gap = soleGap(out, lock[s ? 0 : 1]);
      if (gap >= SOLE_GAP) break;
      const w = (s ? -1 : 1) * (SOLE_GAP - gap + 0.003);
      out = { x: out.x + Math.cos(yaw) * w, z: out.z - Math.sin(yaw) * w, yaw: at.yaw };
    }
    return out;
  };
  /** 立っている間に着く足が、見る先のコマ。止まり際でまだ流れている間は、止まる所を見る（着いたときより大きく回った先は見ない） */
  const settled = (j: number, ahead: number): number => {
    let m = Math.min(n - 1, j + ahead);
    if (mode[j] !== STAND) return m;
    const near = (k: number) => Math.abs(wrap(Y[k] - Y[j])) < SEE_TURN;
    while (m > j && !near(m)) m--;
    for (let k = 0; k < 18 && m < n - 1 && mode[m + 1] === STAND && near(m + 1) && norm(vx[m], vz[m]) > 0.1; k++) m++;
    return m;
  };
  const spot = (s: 0 | 1, j: number): { x: number; z: number; yaw: number } => {
    const t = feet[s];
    if (mode[j] === STAND) {
      const m = settled(j, 6);
      return { x: t.bx[m], z: t.bz[m], yaw: t.yaw[m] };
    }
    let k = j;
    while (k < n - 1 && t.on[k + 1] && mode[k + 1] !== STAND) k++;
    // 動作の中の足は、動きの置き場のとおり（勢いを残して跳ぶときは、体が足の上を通り過ぎるので、着いている間のまん中）
    let a = j;
    while (a < k && mode[a] < ACT) a++;
    if (mode[a] >= ACT && body[mode[a] - ACT].turned) {
      let e = a;
      while (e < k && mode[e + 1] === mode[a]) e++;
      const h = (a + e) >> 1;
      return { x: t.bx[h], z: t.bz[h], yaw: t.yaw[h] };
    }
    // 着いてすぐの間の、まん中（遅くなりながら着く足は、長く着いたままになるので、終わりまでは見ない）
    const m = mode[a] >= ACT ? Math.min(k, a + 3) : (j + Math.min(k, j + 18)) >> 1;
    if (mode[a] < ACT && k < n - 1 && mode[k + 1] === STAND) {
      const h = settled(k + 1, 6);
      return { x: t.bx[h], z: t.bz[h], yaw: t.yaw[h] };
    }
    if (mode[m] !== MOVE) return { x: t.bx[m], z: t.bz[m], yaw: t.yaw[m] };
    // ボールに触った足は、触った所のすぐ先に着く
    const h = tr.touches.find((o) => o.side === s && frameAt(o.t) <= j + 1 && frameAt(o.t) > j - 9);
    if (h) {
      const f = faceOf(h, t.yaw[m]);
      const w = t.yaw[m] + f.turn;
      const [px, pz] = [f.at[0], f.at[2] - MID_Z];
      const flow = POKE_FLOW * (1 - h.cut);
      const x = h.x - f.nx * TIP_GAP - Math.cos(w) * px - Math.sin(w) * pz + vx[m] * flow;
      const z = h.z - f.nz * TIP_GAP + Math.sin(w) * px - Math.cos(w) * pz + vz[m] * flow;
      const d = norm(x - t.bx[m], z - t.bz[m]);
      const k = d > 0.38 ? 0.38 / d : 1;
      return { x: t.bx[m] + (x - t.bx[m]) * k, z: t.bz[m] + (z - t.bz[m]) * k, yaw: w };
    }
    // 体を傾ける分だけ、反対側へ着く
    const per = PLANT_M + Math.max((BRAKE_M - PLANT_M) * brake[m], (TURN_M - PLANT_M) * turn[m]);
    const most = PLANT_MAX + Math.max((BRAKE_MAX - PLANT_MAX) * brake[m], (TURN_MAX - PLANT_MAX) * turn[m]);
    let sx = -per * lx[m];
    let sz = -per * lz[m];
    const l = norm(sx, sz);
    if (l > most) {
      sx *= most / l;
      sz *= most / l;
    }
    return { x: t.bx[m] + sx, z: t.bz[m] + sz, yaw: t.yaw[m] };
  };
  /** いまの速さで、両足が宙にあってよいコマ数 */
  const airOf = (i: number): number => {
    const v = (norm(vx[i], vz[i]) - GROUNDED_MPS[0]) / (GROUNDED_MPS[1] - GROUNDED_MPS[0]);
    return v >= 1 ? n : Math.round(AIR_FRAMES * Math.max(0, v));
  };
  /** 置いたままの足に、腰を SINK_M 落としても届かない（more：届かない長さがこれ以内なら、届くとみなす。m） */
  const lost = (s: 0 | 1, i: number, more = 0): boolean => {
    const t = feet[s];
    const [ex, ez] = err(s, lock[s], i);
    const cs = Math.cos(Y[i]);
    const sn = Math.sin(Y[i]);
    const dx = t.ax[i] + cs * ex - sn * ez - t.hx[i];
    const dz = t.az[i] + sn * ex + cs * ez - t.hz[i];
    const dy = t.hy[i] - SINK_M - dip[i] - (t.ay[i] - t.low[i]);
    const most = REACH + more + TRAIL_REACH * trailing(dx, dz, lock[s].yaw - Y[i], norm(vx[i], vz[i]));
    return dx * dx + dy * dy + dz * dz > most * most;
  };
  /** 置いたままの足首が、股関節よりどれだけ後ろにあるか（体の向きで、m） */
  const behind = (s: 0 | 1, i: number): number => {
    const t = feet[s];
    const [ex, ez] = err(s, lock[s], i);
    return t.hz[i] - (t.az[i] + Math.sin(Y[i]) * ex + Math.cos(Y[i]) * ez);
  };
  /** open：終わりまでに着かない足。動きの足のとおりに、宙のまま終わる */
  const begin = (s: 0 | 1, i: number, to: number, target: { x: number; z: number; yaw: number }, small: boolean, open = false) => {
    const d = norm(target.x - lock[s].x, target.z - lock[s].z);
    // ボールに触れる脚の振りは、動きのファイルのまま（逆算しない）。振り終わったら、着く所へ運ぶ
    const save = mode[i] >= ACT && body[mode[i] - ACT].priority === 5;
    const hit = mode[i] >= ACT && !save && !PLACED_CLIP.test(body[mode[i] - ACT].clip) ? frameAt(body[mode[i] - ACT].contact) : -1;
    const touch = hit > i && hit < to;
    const stops = touch && body[mode[i] - ACT].clip.startsWith("trap");
    // 競って跳ぶ人・足を出す人の足は、下書きの足が上がるまで、置いた所に残す（すぐに戻すと、芝の上を引きずる）。球に届く形には、間に合わせる
    let free = i;
    const late = touch ? FREE_CLIP.exec(body[mode[i] - ACT].clip) : null;
    if (late) while (free < hit - (/^[jh]/.test(late[0]) ? 0 : FREE_LEAD) && feet[s].low[free] < FREE_M) free++;
    // 球を止めた足は、止めた所から、そのまま下ろす（again）
    if (touch) for (let k = i; k < (stops ? hit + 1 : to); k++) feet[s].fit[k] = 1 - smooth((k - free) / 7) * (stops ? 1 : smooth((Math.min(to, hit + 21) - k) / 8));
    const t = feet[s];
    const e = Math.min(n - 1, to);
    // 歩きの決まりより、どれだけ早く着くか（周の割合）
    const lap = phase[e] - (s ? 0.5 : 0);
    const early = mode[e] === MOVE && lap - Math.floor(lap) > 0.5 ? Math.ceil(lap) - lap : 0;
    // 置いてある最後のコマから数える
    const a = Math.max(0, i - 1);
    const e0 = err(s, lock[s], a);
    const e1 = err(s, target, e);
    const pace = (a: number, b: number): [number, number, number, number] => {
      const v: [number, number, number, number] = [t.bx[b] - t.bx[a], t.bz[b] - t.bz[a], wrap(t.yaw[b] - t.yaw[a]), t.low[b] - t.low[a]];
      const l = norm(v[0], v[1]);
      if (l > 0.12) for (const c of [0, 1]) v[c] *= 0.12 / l;
      v[2] = clamp(v[2], -0.12, 0.12);
      return v;
    };
    swing[s] = {
      from: a,
      to,
      // 倒れ込むキーパーの足は、着くまでが長い。ずれは、離れてすぐに消す
      span: save ? Math.min(to - a, SAVE_SPAN) : to - a,
      e0,
      e1,
      small,
      // 倒れ込む足は、倒れ切った所の置き場へまっすぐ運ぶと、脚が体の下に残る
      // 遅れて離れた足は、下書きではもう先へ行っている。追いかけさせると、離れた瞬間に飛び出すので、置き場から置き場へ運ぶ
      direct: small ? 1 : save || (open && mode[e] === MOVE) ? 0 : mode[e] === STAND ? 1 : mode[a] === MOVE && mode[e] >= ACT ? 1 - smooth((norm(vx[e], vz[e]) - 2.2) / 1.2) : Math.max(smooth((early - 0.05) / 0.12), smooth((wait[s] - LATE_OFF[0]) / LATE_OFF[1])),
      p0: lock[s],
      p1: target,
      spin: wound[s][e] - wound[s][a] + wrap(e1[2] - e0[2]),
      lift: small ? clamp(0.022 + d * 0.12, 0.025, 0.06) : clamp(0.022 + d * 0.008, CLEAR_M[0], CLEAR_M[1]),
      peel: clamp(13 + d * 70, 13, 26) * DEG,
      y0: t.low[a],
      y1: open ? 0 : t.low[e],
      v0: pace(Math.max(0, a - 1), a),
      v1: pace(e, Math.min(n - 1, e + 1)),
      again: stops ? hit + 1 : -1,
    };
    lock[s] = target;
  };
  for (const h of tr.touches) {
    const c = frameAt(h.t);
    if (h.cut < 0.3 || c < CUT_SWING[0] || c >= n - CUT_SWING[1]) continue;
    const { on } = feet[h.side];
    let off = c;
    while (off > 0 && !on[off - 1]) off--;
    let set = off;
    while (set > 0 && on[set - 1]) set--;
    for (let i = Math.max(set + CUT_STANCE, c - CUT_SWING[0]); i < c + CUT_SWING[1]; i++) if (mode[i] === MOVE) on[i] = 0;
  }
  const drawn = feet.map((t) => Uint8Array.from(t.on));
  /** これから球に触る足が、触ったあとに着いてよいコマ（触ってすぐ着くと、足だけが飛んで見える） */
  const after = (s: 0 | 1, i: number, most: number) => {
    let e = 0;
    for (const h of tr.touches) {
      const c = frameAt(h.t);
      if (h.side === s && c > i && c < most) e = Math.max(e, Math.min(most, c + (h.cut < 0.3 ? 3 : CUT_SWING[1])));
    }
    return e;
  };
  const longest = (i: number) => Math.round(LONG_SWING[0] + (LONG_SWING[1] - LONG_SWING[0]) * smooth((norm(vx[i], vz[i]) - 2) / 2.5));
  for (let i = 0; i < n; i++) {
    for (const s of [0, 1] as const) {
      const w = swing[s];
      if (!w || i < w.to) continue;
      swing[s] = null;
      since[s] = i;
    }
    for (const s of [0, 1] as const) {
      if (swing[s] || mode[i] === STAND) continue;
      const { on } = feet[s];
      const o = s ? 0 : 1;
      // 遅い間は、反対の足が着くまで離さない（少し届かないだけなら、腰を落として待つ）
      const alone = !!swing[o] && mode[i] === MOVE && swing[o].to - i > airOf(i);
      if (on[i] && mode[i] >= ACT && body[mode[i] - ACT].clip.startsWith("gk_fall")) {
        const e = err(s, lock[s], i);
        if (norm(e[0], e[1]) < SLIP_M) continue;
        for (let k = i; k < n && on[k] && mode[k] === mode[i]; k++) on[k] = 0;
      }
      // 蹴ったあと、蹴った足が着いたら、後ろに残った足はすぐ離す（踏み込んだ形のまま止まらない）
      const kicked = mode[i] >= ACT ? body[mode[i] - ACT] : null;
      if (on[i] && kicked?.priority === 4 && timeOf(i) > kicked.contact + 0.2 && !swing[s ? 0 : 1] && i - since[s ? 0 : 1] >= 3 && behind(s, i) > LEFT_BEHIND_M) {
        for (let k = i; k < n && on[k]; k++) on[k] = 0;
      }
      if (on[i]) {
        wait[s] = 0;
        // 伸び切る足は、予定より先に離す
        if (mode[i] !== MOVE || i - since[s] < 4 || !lost(s, i, alone ? WAIT_REACH : 0)) continue;
        // 下書きの次の着地までで止める（その先まで消すと、下書きの足が宙にある間に着くことになり、つま先で立って見える）
        for (let k = i; k < n && on[k] && mode[k] === MOVE && !(k - i >= SHORT_SWING / 2 && drawn[s][k] && !drawn[s][k - 1]); k++) on[k] = 0;
        if (on[i]) continue;
      }
      if (alone && !lost(s, i, WAIT_REACH)) {
        on[i] = 1;
        wait[s]++;
        continue;
      }
      let j = i;
      while (j < n && !on[j]) j++;
      if (j < n && j - i < SHORT_SWING && mode[j] !== STAND) {
        // 反対の足を待って遅れて離れた足・動作の始まりですぐ着くことになった足は、着く時刻を遅らせる（2〜3 コマで運ぶと、芝の上を飛んで見える）
        const at = place(s, j);
        const least = Math.min(n - 1, i + Math.min(SHORT_SWING, 2 + Math.round((norm(at.x - lock[s].x, at.z - lock[s].z) / SHORT_SWING_MPS) * FPS)));
        if (j < least) {
          on.fill(0, j, least);
          j = least;
          while (j < n && !on[j]) j++;
        }
      }
      if (j < n && mode[j] === STAND) {
        j = Math.max(j, i + 15);
        // 球に触って、そのまま立ち止まるときも
        for (const h of tr.touches) if (h.side === s && frameAt(h.t) > i && frameAt(h.t) <= j) j = Math.max(j, after(s, i, frameAt(h.t) + CUT_SWING[1]));
        // 終わりまでに下ろせない足は、上げない
        if (j >= n) {
          on.fill(1, i);
          continue;
        }
      }
      // 球を止める足は、止めてから、間を取って下ろす
      const stop = mode[i] >= ACT && body[mode[i] - ACT].clip === (s ? "trap_r" : "trap_l") ? frameAt(body[mode[i] - ACT].contact) + TRAP_DOWN : 0;
      if (stop - TRAP_DOWN > i && j < stop && stop < n) {
        on.fill(0, j, stop);
        j = stop;
        while (j < n && !on[j]) j++;
      }
      if (j < n && mode[i] === MOVE && j - i > longest(i)) {
        // 遅くなって、足が宙に残りすぎるときは、早めに下ろす（ボールに触る足は、触ってから）
        let e = Math.max(i + longest(i), after(s, i, j));
        while (e < j && mode[e] >= ACT) e++;
        on.fill(1, e, j);
        j = e;
      }
      if (mode[j < n ? j : n - 1] === MOVE) {
        // 支えている足（まだ宙にあるなら、着いたあとの足）が届かなくなる前に着く。速く走っているときは、宙の間があってよい
        let e = Math.max(i + QUICK_SWING, swing[o]?.to ?? 0);
        while (e < j && (mode[e] !== MOVE || !lost(o, e))) e++;
        e += e < j ? airOf(e) : 0;
        e = Math.max(e, after(s, i, j));
        if (e < j && mode[e] === MOVE) {
          on.fill(1, e, j);
          j = e;
        }
      }
      if (j >= n) {
        // 終わりまでに着かない足を、最後のコマに着かせると、足だけが飛んで、その形で絵が止まる
        const e = n - 1;
        const t = feet[s];
        if (mode[e] === MOVE) begin(s, i, Math.max(n, i + SHORT_SWING), { x: t.bx[e], z: t.bz[e], yaw: t.yaw[e] }, false, true);
        else if (e > i) begin(s, i, e, place(s, e), false, true);
      } else if (j > i) begin(s, i, j, place(s, j), false);
    }
    // キーパーが捕ったあとは、動きの中でも、開いたままの足を引き寄せる
    const inside = mode[i] >= ACT ? body[mode[i] - ACT] : null;
    const caught = !!inside && inside.priority === 5 && !inside.miss && timeOf(i) > inside.contact + 0.2;
    // 歩いてきて動作に入り、足が開いたまま残ったときも、動きの中で両足が着いている間に、1 歩で引き寄せる
    const both = !!inside && feet.every((t) => t.on[i] && t.on[Math.min(n - 1, i + STEP_IN_FRAMES)]);
    if ((mode[i] === STAND || caught || both) && !swing[0] && !swing[1]) {
      // 立っている：置き場のずれが大きい方の足から踏み直す
      const j = Math.min(n - 1, i + 9);
      let best: 0 | 1 | null = null;
      let score = inside ? STEP_IN[caught ? 0 : 1] : 1;
      const turn = wrap(Y[Math.min(n - 1, i + 18)] - Y[i]);
      /** 歩き出す・動作に入るコマ（立っている間だけ） */
      let rest = i;
      while (rest < n && mode[rest] === STAND) rest++;
      if (rest === i) rest = n;
      for (const s of [0, 1] as const) {
        if (i - since[s] < 5) continue;
        // もうすぐ 1 歩目に出す足は、引き寄せずに、そのまま待つ
        let off = rest;
        while (off < n && feet[s].on[off]) off++;
        if (off - i < LAST_STEP + SET_FRAMES && off < n) continue;
        const e = err(s, lock[s], j);
        // 向きを変えるときは、回る側の足から開く
        const lead = Math.abs(turn) > 0.1 && (turn > 0) === (s === 0) ? 1.35 : 1;
        const v = (norm(e[0], e[1]) / STEP_M + Math.abs(e[2]) / STEP_TURN) * lead;
        if (v > score) {
          score = v;
          best = s;
        }
      }
      if (best !== null) {
        const quick = smooth((Math.abs(turn) - 0.35) / 0.5);
        /** その足の 1 歩：着くコマと置き場、反対の足との横の間 */
        const step = (s: 0 | 1) => {
          const e = err(s, lock[s], j);
          let to = Math.min(i + (inside && !caught ? STEP_IN_FRAMES : Math.round((clamp(0.36 + norm(e[0], e[1]) * 0.4, 0.36, 0.48) - 0.08 * quick) * FPS)), Math.max(i + LAST_STEP, n - 2));
          // すぐに歩き出す・動作に入るときは、間に合う速さで引き寄せる
          if (to > rest) to = Math.max(rest, i + LAST_STEP);
          const m = settled(Math.min(n - 1, to), 10);
          const t = feet[s];
          const at = { x: t.bx[m], z: t.bz[m], yaw: t.yaw[m] };
          const late = err(s, lock[s], m);
          return { s, to, at, yaw: Y[m], gap: Math.min(apart(s, at, Y[m]), apart(s, at, Y[Math.min(n - 1, to)])), off: norm(late[0], late[1]) / STEP_M + Math.abs(late[2]) / STEP_TURN };
        };
        let go = step(best);
        // 反対の足をまたぐ 1 歩になるなら、反対の足から出る（寄る側・回る側の足から）。それも要らないなら、またがない所に着く。
        // 遠くに残った足は、またぐ形でも先に引き寄せる
        const o = best ? 0 : 1;
        // 反対の足がいま着いたばかりなら、少し待つ（待つと間に合わないなら、待たずにこの足で出る）
        let hold = false;
        if (go.gap < APART_M) {
          const other = step(o);
          const far = FAR_FOOT[0] + (FAR_FOOT[1] - FAR_FOOT[0]) * smooth((go.off - 4) / 3);
          const fresh = i - since[o] < 5;
          if (other.off > Math.max(0.6, go.off * far) && other.gap > go.gap && !(fresh && rest - i < WAIT_ROOM)) {
            hold = fresh;
            go = other;
          }
        }
        const t = feet[go.s];
        // 終わりまで・走り出すまでに踏み切れない 1 歩は、始めない
        let still = go.to < n && !hold;
        for (let k = i; still && k <= go.to; k++) still = (mode[k] === mode[i] || k >= rest) && t.on[k] === 1 && (!inside || caught || feet[go.s ? 0 : 1].on[k] === 1);
        if (still) {
          // 反対の足が、回る前の所に残っていても、体から離れた所までは広げない（両足が体の片側に寄って、傾いたまま浮く）。
          // すぐに歩き出すときは、次の 1 歩で直るので、脚がぶつからない方を取る
          const wide = spread(go.s, go.at, go.yaw, APART_M);
          const k = Math.min(1, APART_MOST / Math.max(1e-6, norm(wide.x - go.at.x, wide.z - go.at.z)));
          begin(go.s, i, go.to, clear(go.s, { x: go.at.x + (wide.x - go.at.x) * k, z: go.at.z + (wide.z - go.at.z) * k, yaw: wide.yaw }, go.yaw), true);
        }
      }
    }
    for (const s of [0, 1] as const) {
      const t = feet[s];
      let w = swing[s];
      if (w && i === w.again) {
        // 動きのファイルのまま振ってきた足は、ずれの全部は足していない。いま足がある所から始める
        const a = i - 1;
        for (let k = w.from; k < i; k++) {
          for (const v of [t.ex, t.ez, t.ey, t.up, t.dy, t.tip]) v[k] *= t.fit[k];
          t.fit[k] = 1;
        }
        w = swing[s] = { ...w, from: a, span: w.to - a, e0: [t.ex[a], t.ez[a], t.ey[a]], v0: [0, 0, 0, 0], p0: { x: t.bx[a] + t.ex[a], z: t.bz[a] + t.ez[a] }, lift: Math.max(w.lift, 0.045), y0: 0, again: -1 };
      }
      if (!w) {
        const e = err(s, lock[s], i);
        t.ex[i] = e[0];
        t.ez[i] = e[1];
        t.ey[i] = e[2];
        t.held[i] = 1;
        continue;
      }
      const len = w.to - w.from;
      const u = Math.min(1, (i - w.from) / w.span);
      // 踏み直しは、かかとが上がってから運ぶ
      const k = w.small ? smoother((u - 0.15) / 0.77) : smooth(u);
      const f0 = Math.min(LEAVE_FRAMES + Math.max(0, w.y0 - 0.01) * LATE_FRAMES, len * 0.45);
      const f1 = Math.min(LAND_FRAMES + Math.max(0, w.y1 - 0.02) * LATE_FRAMES, len * 0.55);
      const k0 = (i - w.from) / f0;
      const k1 = (w.to - i) / f1;
      const [a, b] = [f0 * kick(k0), f1 * kick(k1)];
      t.ex[i] = w.e0[0] + (w.e1[0] - w.e0[0]) * k - w.v0[0] * a + w.v1[0] * b;
      t.ez[i] = w.e0[1] + (w.e1[1] - w.e0[1]) * k - w.v0[1] * a + w.v1[1] * b;
      if (w.direct) {
        t.ex[i] += (w.p0.x + (w.p1.x - w.p0.x) * k - t.bx[i] - t.ex[i]) * w.direct;
        t.ez[i] += (w.p0.z + (w.p1.z - w.p0.z) * k - t.bz[i] - t.ez[i]) * w.direct;
      }
      t.ey[i] = w.e0[2] + (w.small ? w.spin * k - (wound[s][i] - wound[s][w.from]) : (w.e1[2] - w.e0[2]) * k - w.v0[2] * a + w.v1[2] * b);
      t.up[i] = w.lift * Math.sin(Math.PI * clamp(w.small ? (u - 0.12) / 0.88 : u, 0, 1)) ** 2;
      t.dy[i] = -w.y0 * (1 - smooth(k0)) - w.v0[3] * a - w.y1 * (1 - smooth(k1)) + w.v1[3] * b;
      if (w.small) t.tip[i] = w.peel * peel(u);
    }
  }

  yield;

  /* 速く運んでいる足が、芝の上を滑って見えないように、速さに合わせて持ち上げる（振り向く 1 歩・蹴ったあとに下ろす足） */
  for (const [s, t] of feet.entries()) {
    const up = new Float64Array(n);
    for (let i = 1, off = 0; i < n - 1; i++) {
      off = t.held[i] ? 0 : off + 1;
      // 倒れ込むキーパーの足・ボールを蹴る脚の振りは、動きのファイルのまま
      if (!off || (mode[i] >= ACT && body[mode[i] - ACT].priority === 5)) continue;
      let left = 1;
      while (left < SKIM_IN && i + left < n && !t.held[i + left]) left++;
      const v = (norm(t.bx[i + 1] + t.ex[i + 1] - t.bx[i - 1] - t.ex[i - 1], t.bz[i + 1] + t.ez[i + 1] - t.bz[i - 1] - t.ez[i - 1]) * FPS) / 2;
      let k = smooth(off / SKIM_IN) * smooth(left / SKIM_IN) * t.fit[i];
      for (const h of tr.touches) {
        if (h.side !== s) continue;
        const [a, b] = h.cut >= 0.3 && i < frameAt(h.t) ? SKIM_CUT : SKIM_BALL;
        k *= smooth((Math.abs(i - frameAt(h.t)) - a) / (b - a));
      }
      up[i] = SKIM_M * k * smooth((v - SKIM_MPS[0]) / (SKIM_MPS[1] - SKIM_MPS[0]));
    }
    blur(up, 2, 2);
    for (let i = 0; i < n; i++) if (!t.held[i]) t.up[i] = Math.max(t.up[i], up[i]);
  }

  /* 体が回っても、足先だけが取り残されない：差が開いた足は、指の付け根を軸に回る */
  for (const t of feet) {
    const heel = new Float64Array(n);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const e = t.ey[i];
      const m = Math.abs(e);
      const room = PIVOT[1] - PIVOT[0];
      const to = m > PIVOT[0] ? Math.sign(e) * (PIVOT[0] + room * (1 - Math.exp((PIVOT[0] - m) / room))) : e;
      const add = to - e;
      if (i && t.held[i] && t.held[i - 1]) heel[i] = Math.min(1, (Math.abs(add - last) * FPS) / (2 * Math.PI)) * PIVOT_HEEL;
      last = add;
      if (!add) continue;
      const [a, b] = [t.yaw[i] + e, t.yaw[i] + to];
      t.ex[i] += (Math.sin(a) - Math.sin(b)) * PIVOT_AT;
      t.ez[i] += (Math.cos(a) - Math.cos(b)) * PIVOT_AT;
      t.ey[i] = to;
    }
    blur(heel, 4, 2);
    for (let i = 0; i < n; i++) t.tip[i] += heel[i];
  }

  /* かかとを上げたまま着く足は、着く前後で、かかとを下ろす */
  for (const t of feet) {
    for (let i = 1; i < n; i++) {
      if (!t.held[i] || t.held[i - 1] || t.pitch[i] <= TOE_LAND) continue;
      // 着いている間の、前の半分で戻す（後ろの半分では、かかとが上がっていく）
      let len = 1;
      while (i + len < n && t.held[i + len]) len++;
      const back = clamp(Math.round(len * 0.55), 4, 16);
      for (let k = Math.max(0, i - 8); k < Math.min(n, i + back); k++) {
        const w = k < i ? smooth((k - i + 9) / 9) : smooth((i + back - k) / back);
        t.flat[k] = Math.max(0, t.pitch[k] - TOE_LAND) * w;
      }
    }
  }

  /* 止まろうとしている足は、かかとから着いて、足の裏を芝に着けたまま踏ん張る */
  for (const t of feet) {
    for (let i = 1; i < n; i++) {
      if (t.held[i] && brake[i] > 0.02) t.flat[i] = Math.max(t.flat[i], t.pitch[i] * BRAKE_FLAT * brake[i]);
      const peak = t.flat[i - 1];
      if (!t.held[i] && t.held[i - 1] && brake[i] > 0.02 && peak > 0) for (let k = 0; k < 9 && i + k < n && !t.held[i + k]; k++) t.flat[i + k] = Math.max(t.flat[i + k], peak * (1 - smooth((k + 1) / 10)));
    }
    for (let i = 1; i < n; i++) {
      if (!t.held[i] || t.held[i - 1] || brake[i] < 0.02 || mode[i] !== MOVE) continue;
      const more = Math.min(0, -BRAKE_TOE * brake[i] - Math.min(TOE_LAND, t.pitch[i]));
      for (let k = Math.max(0, i - 8); k < Math.min(n, i + 7); k++) t.tip[k] += more * (k < i ? smooth((k - i + 9) / 9) : 1 - smooth((k - i) / 7));
    }
  }

  /* 下書きの足が宙にある間に着いている足は、つま先の先ではなく、指の付け根で立つ */
  for (const [s, t] of feet.entries()) {
    for (let i = 0; i < n; i++) if (t.held[i] && !drawn[s][i] && mode[i] < ACT) t.tread[i] = 1;
    blur(t.tread, 3, 2);
    for (let i = 0; i < n; i++) {
      if (!t.tread[i]) continue;
      t.tread[i] *= smooth((t.sag[i] - SAG_M[0]) / (SAG_M[1] - SAG_M[0]));
      // つま先を寝かせるぶん、指の付け根が前へ出ないようにする
      const l = Math.min(TOE_LEN, t.sag[i]);
      const back = (TOE_LEN - Math.sqrt(TOE_LEN * TOE_LEN - l * l)) * t.tread[i];
      const y = t.yaw[i] + t.ey[i];
      t.ex[i] -= Math.sin(y) * back;
      t.ez[i] -= Math.cos(y) * back;
    }
  }

  /* 着いている足のかかとは、足が体の後ろへ残ったぶんだけ上がる。下書きの足が宙にある間に着いている足も、つま先だけで立たない */
  for (const t of feet) {
    const down = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = norm(vx[i], vz[i]);
      if (!t.held[i] || mode[i] !== MOVE || v < 0.3) continue;
      const back = ((X[i] - t.bx[i] - t.ex[i]) * vx[i] + (Z[i] - t.bz[i] - t.ez[i]) * vz[i]) / v;
      const ahead = smooth((Math.cos(Math.atan2(vx[i], vz[i]) - Y[i]) - 0.5) / 0.3);
      const most = HEEL_SIDE + (HEEL_UP[0] + (HEEL_UP[1] - HEEL_UP[0]) * smooth((back - HEEL_BACK[0]) / (HEEL_BACK[1] - HEEL_BACK[0])) - HEEL_SIDE) * ahead;
      down[i] = Math.max(0, t.pitch[i] - t.flat[i] - most);
    }
    blur(down, 2, 1);
    for (let i = 1; i < n; i++) if (!t.held[i] && t.held[i - 1] && down[i - 1] > 0) for (let k = 0, left = down[i - 1]; k < 9 && i + k < n && !t.held[i + k]; k++) down[i + k] = Math.max(down[i + k], left * (1 - smooth((k + 1) / 10)));
    for (let i = 0; i < n; i++) t.flat[i] += down[i];
  }

  /* 着いている間、つま先は下がるだけ。動きのファイルより早く着いた足では、「かかとから着く形」が着いたあとに来て、かかとで立ってしまう */
  for (const t of feet) {
    let top = 0;
    for (let i = 0; i < n; i++) {
      const e = t.pitch[i] - t.flat[i];
      const start = !i || !t.held[i - 1];
      if (t.held[i]) {
        top = start ? e : Math.max(top, e);
        const more = Math.max(0, Math.min(0, top) - e) * (1 - act[i]);
        t.flat[i] -= more;
      } else if (!start && t.flat[i - 1] < 0) {
        // 上げないまま離れた足は、宙で少しずつ動きのファイルへ戻す
        const left = t.flat[i - 1];
        for (let k = 0; k < 9 && i + k < n && !t.held[i + k]; k++) t.flat[i + k] += left * (1 - smooth((k + 1) / 10));
      }
    }
  }

  yield;

  /* ---------- 4. 腰：傾きと、脚が届く高さ ---------- */
  // 着いている足が、下書きで浮いている（沈んでいる）ぶんだけ、腰を下げる（上げる）。重ね合わせた動きの足は、ちょうど芝の高さにはならないので、
  // 足だけを芝へ着けると、着くたびに膝が伸びて、すぐ曲がる
  const level = new Float64Array(n);
  {
    let last = -1;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let all = 0;
      for (const t of feet) {
        if (!t.held[i]) continue;
        let g = 1;
        while (g < 6 && i - g >= 0 && t.held[i - g]) g++;
        let h = 1;
        while (h < 6 && i + h < n && t.held[i + h]) h++;
        // 下書きの足が宙にある間に着いている足は、数えない（腰だけが沈む）
        const w = Math.min(i < g ? 6 : g, i + h >= n ? 6 : h) * (1 - smooth((t.low[i] - 0.045) / 0.03));
        if (w <= 0) continue;
        sum += t.low[i] * w;
        all += w;
      }
      if (!all) continue;
      level[i] = clamp((sum / all) * (1 - act[i]), -0.04, 0.05);
      // 両足が宙にある間は、前後をつなぐ
      if (last < 0) level.fill(level[i], 0, i);
      else for (let k = last + 1; k < i; k++) level[k] = level[last] + (level[i] - level[last]) * smooth((k - last) / (i - last));
      last = i;
    }
    if (last >= 0) level.fill(level[last], last + 1);
    blur(level, 2, 2);
    for (let i = 0; i < n; i++) pel[i * 3 + 1] -= level[i];
  }
  /** 足が地面にある割合（着く・離れる前後で、少しずつ変わる） */
  const firm = feet.map((t) => {
    const out = Float64Array.from(t.held);
    blur(out, 3, 1);
    return out;
  });
  const q = new Float64Array(8);
  const drop = new Float64Array(n);
  /** 仕上がりの足首（体の座標） */
  const ankle = [new Float64Array(n * 3), new Float64Array(n * 3)];
  const footQ = [new Float64Array(n * 4), new Float64Array(n * 4)];
  const v3 = new Float64Array(3);
  for (let i = 0; i < n; i++) {
    const cs = Math.cos(Y[i]);
    const sn = Math.sin(Y[i]);
    /* 体の傾き（体の座標）：前 = +z、左 = +x */
    const fx = cs * lx[i] - sn * lz[i];
    const fz = sn * lx[i] + cs * lz[i];
    const most = LEAN_MOST[0] + (LEAN_MOST[1] - LEAN_MOST[0]) * smooth((norm(vx[i], vz[i]) - LEAN_MPS[0]) / (LEAN_MPS[1] - LEAN_MPS[0]));
    const tilt = most * Math.tanh((Math.atan(norm(fx, fz)) * (LEAN + (TURN_LEAN - LEAN) * turn[i])) / most);
    if (tilt > 1e-4) {
      const l = norm(fx, fz);
      // 前へ倒す = x 軸で +、左へ倒す = z 軸で -
      qAxis(fz / l, 0, -fx / l, tilt, q, 0);
      const o = i * NQ + J.pelvis * 4;
      qMul(q, 0, rot, o, q, 4);
      for (let c = 0; c < 4; c++) rot[o + c] = q[4 + c];
    }
    for (const s of [0, 1] as const) {
      const t = feet[s];
      const a = ankle[s];
      const o = i * 4;
      // 足の向き：下書き ＋ 踏み直しのつま先の角度 ＋ 置き場の向き
      let ax = t.ax[i];
      let ay = t.ay[i];
      let az = t.az[i];
      const Q = footQ[s];
      for (let c = 0; c < 4; c++) Q[o + c] = t.q[o + c];
      if (t.tip[i]) {
        // つま先を軸に、かかとを上げる
        qAxis(1, 0, 0, t.tip[i], q, 0);
        qMul(Q, o, q, 0, q, 4);
        qRot(Q, o, 0, -ANKLE_H, t.tip[i] > 0 ? 0.13 : -0.06, v3, 0);
        const [px, py, pz] = v3;
        qRot(q, 4, 0, -ANKLE_H, t.tip[i] > 0 ? 0.13 : -0.06, v3, 0);
        ax += px - v3[0];
        ay += py - v3[1];
        az += pz - v3[2];
        for (let c = 0; c < 4; c++) Q[o + c] = q[4 + c];
      }
      if (t.flat[i]) {
        // 指の付け根を軸に、かかとを下ろす（つま先が上がっている足は、かかとを軸に、つま先を下ろす）
        const at = t.flat[i] > 0 ? BALL_AHEAD : -0.06;
        qAxis(1, 0, 0, -t.flat[i], q, 0);
        qMul(Q, o, q, 0, q, 4);
        qRot(Q, o, 0, -ANKLE_H, at, v3, 0);
        const [px, py, pz] = v3;
        qRot(q, 4, 0, -ANKLE_H, at, v3, 0);
        ax += px - v3[0];
        ay += py - v3[1];
        az += pz - v3[2];
        for (let c = 0; c < 4; c++) Q[o + c] = q[4 + c];
      }
      // 置き場の向きは、足の裏の中心のまわりに回す
      const e = t.ey[i];
      if (Math.abs(e) > 1e-5) {
        const wx = t.bx[i] - X[i];
        const wz = t.bz[i] - Z[i];
        const lxb = cs * wx - sn * wz;
        const lzb = sn * wx + cs * wz;
        const c = Math.cos(e);
        const d = Math.sin(e);
        const rx = ax - lxb;
        const rz = az - lzb;
        ax = lxb + c * rx + d * rz;
        az = lzb - d * rx + c * rz;
        qAxis(0, 1, 0, e, q, 0);
        qMul(q, 0, Q, o, Q, o);
      }
      ax += cs * t.ex[i] - sn * t.ez[i];
      az += sn * t.ex[i] + cs * t.ez[i];
      // 地面にある足は芝に着け、宙の足はこすらない高さにする
      const low = t.low[i] + t.sag[i] * t.tread[i];
      if (t.held[i]) ay -= low;
      else {
        const h = low + t.dy[i];
        const up = t.up[i];
        ay += (h + up + norm(h - up, up * 0.4)) / 2 - low;
      }
      a[i * 3] = ax;
      a[i * 3 + 1] = ay;
      a[i * 3 + 2] = az;
    }
  }
  /** 腰の骨の向きから、股関節の位置（腰からのずれ） */
  const hip = (i: number, s: 0 | 1) => {
    solveFK(rot, i * NQ, pel[i * 3], pel[i * 3 + 1], pel[i * 3 + 2], [0, J.pelvis, LEGS[s].thigh], G, P);
    return LEGS[s].thigh * 3;
  };
  yield;

  /* 止まろうとしている間・来た球を受けるひと触り・折り返すひと触り・相手のそばを運ぶ間は、腰を落とす */
  const crouch = dip;
  for (const h of tr.touches) {
    const c = frameAt(h.t);
    if (h.tight > 0.05) for (let i = Math.max(0, c - TIGHT_FRAMES); i < Math.min(n, c + TIGHT_FRAMES); i++) crouch[i] = Math.max(crouch[i], TIGHT_SINK * h.tight * smooth((TIGHT_FRAMES - Math.abs(i - c)) / (TIGHT_FRAMES * 0.6)));
    if (h.take) for (let i = Math.max(0, c - TAKE_FRAMES[0]); i < Math.min(n, c + TAKE_FRAMES[2]); i++) {
      const w = Math.min(smooth((i - c + TAKE_FRAMES[0]) / (TAKE_FRAMES[0] - TAKE_FRAMES[1])), smooth((c + TAKE_FRAMES[2] - i) / TAKE_FRAMES[2]));
      crouch[i] = Math.max(crouch[i], TAKE_SINK * w);
    }
    if (!h.cut) continue;
    for (let i = Math.max(0, c - CUT_FRAMES[0]); i < Math.min(n, c + CUT_FRAMES[1]); i++) {
      const w = i < c ? smooth((i - c + CUT_FRAMES[0]) / CUT_FRAMES[0]) : smooth((c + CUT_FRAMES[1] - i) / CUT_FRAMES[1]);
      crouch[i] = Math.max(crouch[i], CUT_SINK * h.cut * w);
    }
  }
  /**
   * 左右の脚がすり抜けない：宙の脚を、着いている脚の横へよける。よける側は 1 歩の間は変えず、
   * 両側を試して、重なりがいちばん残らない方にする（どちらも良くならなければ、動かさない）。
   * keep = ボールに触る足を、触る所から動かさない
   */
  const partLegs = (keep: boolean) => {
    const legs = [new Float64Array(15), new Float64Array(15)];
    const bent = new Float64Array(3);
    /** 足首を (wx, wz)（世界の向き）だけずらした脚の形 */
    const shape = (s: 0 | 1, i: number, wx: number, wz: number) => {
      const cs = Math.cos(Y[i]);
      const sn = Math.sin(Y[i]);
      const a = ankle[s];
      const t = feet[s];
      const [x, y, z] = [a[i * 3] + cs * wx - sn * wz, a[i * 3 + 1], a[i * 3 + 2] + sn * wx + cs * wz];
      footPoints(footQ[s], i * 4, x, y, z, legs[s], 0);
      qAxis(0, 1, 0, t.ey[i] * 0.55, q, 0);
      qRot(q, 0, t.knee[i * 3], t.knee[i * 3 + 1], t.knee[i * 3 + 2], bent, 0);
      solveLeg(G, P, s, x, y, z, bent[0], bent[1], bent[2]);
      for (let c = 0; c < 3; c++) {
        legs[s][9 + c] = P[LEGS[s].foot * 3 + c];
        legs[s][12 + c] = P[LEGS[s].calf * 3 + c];
      }
    };
    const world = (s: 0 | 1, i: number): [number, number] => {
      const a = ankle[s];
      const [cs, sn] = [Math.cos(Y[i]), Math.sin(Y[i])];
      return [X[i] + cs * a[i * 3] + sn * a[i * 3 + 2], Z[i] - sn * a[i * 3] + cs * a[i * 3 + 2]];
    };
    for (const s of [0, 1] as const) {
      const o = s ? 0 : 1;
      const { held, fit } = feet[s];
      const a = ankle[s];
      for (let b = 1; b < n; b++) {
        if (held[b] || !held[b - 1]) continue;
        const from = b;
        while (b < n && !held[b]) b++;
        const e = Math.min(b, n - 1);
        /** 反対の脚を作ってから、(wx, wz) だけずらしたときの、脚どうしの間（m） */
        const gapAt = (i: number, wx: number, wz: number, fresh: boolean): number => {
          if (fresh) {
            solveFK(rot, i * NQ, pel[i * 3], pel[i * 3 + 1] - crouch[i], pel[i * 3 + 2], [0, J.pelvis, LEGS[0].thigh, LEGS[1].thigh], G, P);
            shape(o, i, 0, 0);
          }
          shape(s, i, wx, wz);
          return legGap(legs[0], legs[1]);
        };
        const near = (i: number) => fit[i] >= 1 && norm(ankle[0][i * 3] - ankle[1][i * 3], ankle[0][i * 3 + 2] - ankle[1][i * 3 + 2]) <= 0.45;
        const gaps = new Float64Array(e - from).fill(9);
        /** 足の道を、コマごとにずらしておく量（世界の向き、m） */
        const base = [new Float64Array(e - from), new Float64Array(e - from)];
        /** いまの道での、重なりの 2 乗の和 */
        const crash = () => {
          let sum = 0;
          for (let i = from; i < e; i++) sum += near(i) ? Math.max(0, LEG_GAP - (gaps[i - from] = gapAt(i, base[0][i - from], base[1][i - from], true))) ** 2 : 0;
          return sum;
        };
        let least = crash();
        if (!least) continue;
        // 足の道すじに直角な向き。ほとんど動かない足は、体の横の向き
        const [px, pz] = world(s, from - 1);
        const [qx, qz] = world(s, e);
        const mid = (from + e) >> 1;
        let [nx, nz] = [qz - pz, px - qx];
        const l = norm(nx, nz);
        if (l < 0.06) [nx, nz] = [Math.cos(Y[mid]), -Math.sin(Y[mid])];
        else [nx, nz] = [nx / l, nz / l];
        /** 触る前後は、足をずらさない */
        const hold = (by: Float64Array) => {
          if (!keep) return;
          for (const h of tr.touches) {
            const c = frameAt(h.t);
            if (h.side === s && c >= from - 8 && c < e + 8) for (let i = from; i < e; i++) by[i - from] *= smooth((Math.abs(i - c) - 1) / 6);
          }
        };
        /** よける向きを 8 つ試して、重なりがいちばん残らない物を選ぶ */
        const dodge = (): { wide: Float64Array; x: number; z: number } | null => {
          let out = null;
          for (let k = 0; k < 8; k++) {
            const [cw, sw] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
            const [wx, wz] = [nx * cw + nz * sw, nz * cw - nx * sw];
            const wide = new Float64Array(e - from);
            for (let i = from; i < e; i++) {
              if (gaps[i - from] >= LEG_GAP) continue;
              let top = gaps[i - from];
              let need = 0;
              for (let d = 0.01; d <= LEG_DODGE; d += 0.01) {
                const g = gapAt(i, base[0][i - from] + wx * d, base[1][i - from] + wz * d, d === 0.01);
                if (g > top + 1e-4) [top, need] = [g, d];
                if (g >= LEG_GAP) break;
              }
              if (need) for (let r = Math.max(from, i - DODGE_FRAMES); r < Math.min(e, i + DODGE_FRAMES + 1); r++) wide[r - from] = Math.max(wide[r - from], need * smooth(1 - Math.abs(r - i) / (DODGE_FRAMES + 1)));
            }
            blur(wide, 2, 1);
            // 離れてすぐ・着く前に、芝の上を横へ滑らないように
            const ramp = Math.min(LEG_RAMP, wide.length / 2);
            for (let r = 0; r < wide.length; r++) wide[r] *= smooth((r + 1) / ramp) * smooth((wide.length - r) / ramp);
            hold(wide);
            let left = 0;
            for (let i = from; i < e; i++) if (near(i)) left += Math.max(0, LEG_GAP - (wide[i - from] ? gapAt(i, base[0][i - from] + wx * wide[i - from], base[1][i - from] + wz * wide[i - from], true) : gaps[i - from])) ** 2;
            if (left >= least * 0.9) continue;
            least = left;
            out = { wide, x: wx, z: wz };
          }
          return out;
        };
        let best = dodge();
        const spun = Y[e] - Y[from - 1];
        let pin = from;
        while (pin < e && !feet[o].held[pin]) pin++;
        if (least > LEG_LEFT && Math.abs(spun) > ROUND_TURN && pin < e) {
          // 体が回る間の 1 歩は、まっすぐ運ぶと、着いている脚を突き抜けることがある。着いている足を軸に、体といっしょに回り込ませる
          const kept = { least, best };
          const [ox, oz] = world(o, pin);
          const local = (i: number, x: number, z: number) => [Math.cos(Y[i]) * (x - ox) - Math.sin(Y[i]) * (z - oz), Math.sin(Y[i]) * (x - ox) + Math.cos(Y[i]) * (z - oz)];
          const [a0, a1] = [local(from - 1, px, pz), local(e, qx, qz)];
          const path = [0];
          for (let i = from, [lx0, lz0] = [px, pz]; i <= e; i++) {
            const [x, z] = world(s, i);
            path.push(path[path.length - 1] + norm(x - lx0, z - lz0));
            [lx0, lz0] = [x, z];
          }
          for (let i = from; i < e; i++) {
            const r = i - from;
            const k = path[r + 1] / Math.max(1e-6, path[path.length - 1]);
            const [lx, lz] = [a0[0] + (a1[0] - a0[0]) * k, a0[1] + (a1[1] - a0[1]) * k];
            const [x, z] = world(s, i);
            const w = smooth((r + 1) / ROUND_FRAMES) * smooth((e - i) / ROUND_FRAMES);
            base[0][r] = (ox + Math.cos(Y[i]) * lx + Math.sin(Y[i]) * lz - x) * w;
            base[1][r] = (oz - Math.sin(Y[i]) * lx + Math.cos(Y[i]) * lz - z) * w;
          }
          base.forEach(hold);
          gaps.fill(9);
          least = crash();
          best = dodge();
          if (least > kept.least * 0.5) {
            best = kept.best;
            for (const b of base) b.fill(0);
          }
        }
        for (let i = from; i < e; i++) {
          const d = best ? best.wide[i - from] : 0;
          const [wx, wz] = [base[0][i - from] + (best ? best.x * d : 0), base[1][i - from] + (best ? best.z * d : 0)];
          const far = norm(wx, wz);
          if (!far) continue;
          const [cs, sn] = [Math.cos(Y[i]), Math.sin(Y[i])];
          a[i * 3] += cs * wx - sn * wz;
          a[i * 3 + 1] += Math.min(far, LEG_DODGE) * LEG_OVER;
          a[i * 3 + 2] += sn * wx + cs * wz;
        }
      }
    }
  };
  partLegs(false);

  /** 折り返す足が、ボールの外側を回って向こうへ行く間のコマ */
  const round = [new Int8Array(n), new Int8Array(n)];
  yield;

  /* 運んでいるボールに触る足：つま先が、ちょうどボールに届くようにする（投げ入れを走りながら受けるときは、まだ宙にある球の高さまで上げる） */
  const met = { x: 0, y: 0, z: 0 };
  for (const h of tr.touches) {
    const c = frameAt(h.t);
    if (c < 1 || c >= n - 1) continue;
    const a = ankle[h.side];
    const Q = footQ[h.side];
    const held = feet[h.side].held;
    const cs = Math.cos(Y[c]);
    const sn = Math.sin(Y[c]);
    // 足の向き（足首の骨の、前の向き）
    qRot(Q, c * 4, 0, 0, 1, v3, 0);
    const f = faceOf(h, Y[c] + Math.atan2(v3[0], v3[2]));
    const tip = f.way ? 0 : POKE_TIP;
    const wx = h.x - f.nx * TIP_GAP - X[c];
    const wz = h.z - f.nz * TIP_GAP - Z[c];
    /** 足の向きを、つま先の角度とひねりの w 倍だけ変える（q の 4 番目から） */
    const bend = (i: number, w: number) => {
      qAxis(1, 0, 0, tip * w, q, 0);
      qMul(Q, i * 4, q, 0, q, 4);
      if (!f.turn) return;
      qAxis(0, 1, 0, f.turn * w, q, 0);
      qMul(q, 0, q, 4, q, 4);
    };
    bend(c, 1);
    qRot(q, 4, f.at[0], f.at[1], f.at[2], v3, 0);
    let mx = cs * wx - sn * wz - v3[0] - a[c * 3];
    ballPosition(plan.ball, h.t, met);
    let my = TIP_Y + Math.max(0, met.y - BALL_R) - v3[1] - a[c * 3 + 1];
    let mz = sn * wx + cs * wz - v3[2] - a[c * 3 + 2];
    const l = norm(mx, my, mz);
    const cut = l > 0.4 ? 0.4 / l : 1;
    mx *= cut;
    my *= cut;
    mz *= cut;
    // 膝を伸ばし切ってまでは届かせない（一瞬で突っ張って見える）
    const o = hip(c, h.side);
    const hx = a[c * 3] + mx - P[o];
    const hy = a[c * 3 + 1] + my - P[o + 1] + crouch[c];
    const hz = a[c * 3 + 2] + mz - P[o + 2];
    const flat = norm(hx, hz);
    const sink = clamp(-hy - Math.sqrt(Math.max(0, POKE_REACH * POKE_REACH - flat * flat)), 0, POKE_SINK);
    if (sink) {
      const low = crouch[c] + sink;
      for (let i = Math.max(0, c - CUT_FRAMES[0]); i < Math.min(n, c + CUT_FRAMES[1]); i++) {
        const w = i < c ? smooth((i - c + CUT_FRAMES[0]) / CUT_FRAMES[0]) : smooth((c + CUT_FRAMES[1] - i) / CUT_FRAMES[1]);
        crouch[i] = Math.max(crouch[i], low * w);
      }
    }
    const most = Math.sqrt(Math.max(0, POKE_REACH * POKE_REACH - (hy + sink) ** 2));
    if (flat > most) {
      mx -= hx * (1 - most / flat);
      mz -= hz * (1 - most / flat);
    }
    /** 触る前の、下書きの足の道（前へ出た所・高さ・つま先の下がり） */
    let off = c;
    while (off > 0 && !held[off - 1]) off--;
    const ahead = [a[c * 3] + mx - a[off * 3], a[c * 3 + 2] + mz - a[off * 3 + 2]];
    const along = norm(ahead[0], ahead[1]);
    const swing: [number, number, number][] = [];
    const reachOf = (i: number) => (a[i * 3] * ahead[0] + a[i * 3 + 2] * ahead[1]) / along;
    const noseOf = (i: number) => {
      qRot(Q, i * 4, 0, 0, 1, v3, 0);
      return -Math.asin(clamp(v3[1], -1, 1));
    };
    if (!h.cut && along > 0.1) for (let i = off; i < n && !held[i]; i++) swing.push([reachOf(i), a[i * 3 + 1], noseOf(i)]);
    /** ボールへ早く伸ばす足は、前へ出たぶんだけ、低く・つま先を起こして運ぶ（下書きの高さのまま前へ出すと、ひざが腰まで上がる） */
    const settle = () => {
      const [top, nose] = [a[c * 3 + 1], noseOf(c)];
      for (let i = c - 1; i >= off && swing.length; i--) {
        const s = reachOf(i);
        let k = i - off;
        if (s <= swing[k][0]) continue;
        while (k + 1 < swing.length && swing[k + 1][0] < s && swing[k + 1][0] >= swing[k][0]) k++;
        const [from, to] = [swing[k], swing[Math.min(k + 1, swing.length - 1)]];
        const u = to[0] > from[0] ? clamp((s - from[0]) / (to[0] - from[0]), 0, 1) : 0;
        const now = noseOf(i);
        const up = now - Math.max(nose, from[2] + (to[2] - from[2]) * u + now - swing[i - off][2]);
        if (up > 0) {
          qAxis(1, 0, 0, -up, q, 0);
          qMul(Q, i * 4, q, 0, Q, i * 4);
        }
        let y = Math.max(top, from[1] + (to[1] - from[1]) * u);
        for (const [high, front] of SOLE) {
          qRot(Q, i * 4, 0, high, front, v3, 0);
          y = Math.max(y, POKE_CLEAR - v3[1]);
        }
        a[i * 3 + 1] = Math.min(a[i * 3 + 1], y);
      }
    };
    // 着くまでに、足を元の道すじへ戻し切る
    let out = 1;
    while (out < POKE_OUT && c + out < n - 1 && !held[c + out]) out++;
    for (let i = Math.max(0, c - POKE_IN); i <= Math.min(n - 1, c + out); i++) {
      if (held[i]) continue;
      const w = i <= c ? smooth((i - c + POKE_IN) / POKE_IN) : smooth((c + out - i) / out);
      a[i * 3] += mx * w;
      a[i * 3 + 1] += my * w;
      a[i * 3 + 2] += mz * w;
      if (h.cut && i < c) {
        const r = h.cut * Math.sin(Math.PI * smooth((i - c + POKE_IN) / POKE_IN));
        round[h.side][i] = f.way;
        a[i * 3] += f.way * CUT_ROUND * r;
        a[i * 3 + 1] += CUT_OVER * r;
      }
      bend(i, w);
      for (let k = 0; k < 4; k++) Q[i * 4 + k] = q[4 + k];
    }
    // 触ったあとの足は、前へ流れて、遅くなりながら着く。触る前は、その速さになるまで、遅くしながら寄せる
    let land = c + 1;
    while (land < n - 1 && !held[land] && land - c < POKE_LAND) land++;
    if (!held[land] || land - c < 3) continue;
    const spotAt = (i: number): [number, number] => {
      const [ci, si] = [Math.cos(Y[i]), Math.sin(Y[i])];
      return [X[i] + ci * a[i * 3] + si * a[i * 3 + 2], Z[i] - si * a[i * 3] + ci * a[i * 3 + 2]];
    };
    const shift = (i: number, dx: number, dz: number) => {
      const [ci, si] = [Math.cos(Y[i]), Math.sin(Y[i])];
      a[i * 3] += ci * dx - si * dz;
      a[i * 3 + 2] += si * dx + ci * dz;
    };
    const [px, pz] = spotAt(c);
    const [bx, bz] = spotAt(c - 1);
    const [lx1, lz1] = spotAt(land);
    const [dx, dz] = [lx1 - px, lz1 - pz];
    const m = land - c;
    for (let i = c + 1; i < land; i++) {
      const u = (i - c) / m;
      const k = f.way ? smooth(u) : u * (2 - u);
      const [x, z] = spotAt(i);
      shift(i, px + dx * k - x, pz + dz * k - z);
    }
    if (f.way) {
      // 折り返す足は、通り道はそのまま、ゆっくり離れて、ボールの向こうで止まる
      let from = c - 1;
      while (from > 0 && !held[from]) from--;
      const path = Array.from({ length: c - from + 1 }, (_, k) => spotAt(from + k));
      const run = [0];
      for (let k = 1; k < path.length; k++) run.push(run[k - 1] + norm(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]));
      for (let i = from + 1, k = 1; i < c; i++) {
        const want = run[c - from] * smooth((i - from) / (c - from));
        while (k < c - from && run[k] < want) k++;
        const u = (want - run[k - 1]) / Math.max(1e-6, run[k] - run[k - 1]);
        const [x, z] = path[i - from];
        shift(i, path[k - 1][0] + (path[k][0] - path[k - 1][0]) * u - x, path[k - 1][1] + (path[k][1] - path[k - 1][1]) * u - z);
      }
      settle();
      continue;
    }
    const go = 2 / m;
    for (let i = c - 1; i > c - POKE_IN && i > 0 && !held[i]; i--) {
      const k = kick((c - i) / POKE_IN) * POKE_IN;
      shift(i, (px - bx - go * dx) * k, (pz - bz - go * dz) * k);
    }
    settle();
  }

  yield;

  // ボールに触るために動かした足どうしも、もう一度
  if (tr.touches.length) partLegs(true);
  yield;

  /* 足がボールを踏まない・通り抜けない：重なるぶんだけ、置き場と振り足を外へずらす */
  if (tr.touches.length || body.some((a) => a.ball)) {
    const ball = { x: 0, y: 0, z: 0 };
    const at = new Float64Array(n * 3);
    const close = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      ballPosition(plan.ball, timeOf(i), ball);
      const dx = ball.x - X[i];
      const dz = ball.z - Z[i];
      if (ball.y > 0.4 || dx * dx + dz * dz > 1.7) continue;
      const cs = Math.cos(Y[i]);
      const sn = Math.sin(Y[i]);
      close[i] = 1;
      at[i * 3] = cs * dx - sn * dz;
      at[i * 3 + 1] = ball.y;
      at[i * 3 + 2] = sn * dx + cs * dz;
    }
    const pts = new Float64Array(9);
    /** 足を (mx, mz)（世界の向き）だけずらし、my だけ上げたとき、まだ要るずれ（世界の向き。要らなければ 0） */
    const push: [number, number] = [0, 0];
    const over = (s: 0 | 1, i: number, mx: number, mz: number, my = 0): number => {
      const cs = Math.cos(Y[i]);
      const sn = Math.sin(Y[i]);
      const a = ankle[s];
      footPoints(footQ[s], i * 4, a[i * 3] + cs * mx - sn * mz, a[i * 3 + 1] + my, a[i * 3 + 2] + sn * mx + cs * mz, pts, 0);
      const [x, y, z] = [at[i * 3], at[i * 3 + 1], at[i * 3 + 2]];
      const pen = BALL_R + BALL_GAP - footGap(pts, 0, x, y, z);
      if (pen <= 0) return 0;
      if (round[s][i]) {
        push[0] = round[s][i] * cs;
        push[1] = -round[s][i] * sn;
        return pen * 1.2;
      }
      // ボールの中心から、足の軸のいちばん近い所へ向かって、水平に押す
      let best = 9;
      let nx = 0;
      let nz = 0;
      for (const o of [0, 3]) {
        const [ax, az, bx, bz] = [pts[o], pts[o + 2], pts[o + 3], pts[o + 5]];
        const l = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
        const k = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l, 0, 1);
        const [px, pz] = [ax + (bx - ax) * k - x, az + (bz - az) * k - z];
        const d = norm(px, pz) - FOOT_R[o ? 1 : 0];
        if (d < best) [best, nx, nz] = [d, px, pz];
      }
      let l = norm(nx, nz);
      // 真上に乗っているときは、体の外側へ
      if (l < 0.012) [nx, nz, l] = [s ? -1 : 1, 0, 1];
      push[0] = (cs * nx + sn * nz) / l;
      push[1] = (cs * nz - sn * nx) / l;
      return pen;
    };
    /**
     * 置いた足の上を、ボールが横切るときのずらし方。ボールの道に直角な向きへ、触れなくなるまで出す。
     * 蹴る動きなら、ボールの出る向きの反対（後ろ）へ。ボールは体の前を通る。hit = 触れるコマ（無ければ -1）
     */
    const aside = (s: 0 | 1, i: number, e: number, hit: number, most: number, fit: Float64Array): [number, number] => {
      let from = -1;
      let to = -1;
      for (let k = i; k <= e; k++) {
        if (!close[k] || fit[k] < 1 || !over(s, k, 0, 0)) continue;
        if (from < 0) from = k;
        to = k;
      }
      if (from < 0) return [0, 0];
      const world = (k: number, o: { x: number; y: number; z: number }) => ballPosition(plan.ball, timeOf(clamp(k, 0, n - 1)), o);
      const [p, q] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
      const last = hit > from ? Math.min(to + 1, hit) : to + 1;
      world(from - 1, p);
      world(last, q);
      const [ux, uz] = [q.x - p.x, q.z - p.z];
      const l = norm(ux, uz);
      if (l < PASSING_MPS * DT * (last - from + 1)) return [0, 0];
      let side = 0;
      if (hit >= 0) {
        world(hit, p);
        world(hit + 3, q);
        side = Math.sign(uz * (q.x - p.x) - ux * (q.z - p.z));
      }
      let best: [number, number] = [0, 0];
      let least = most + 1;
      for (const w of side ? [-side] : [1, -1]) {
        const [nx, nz] = [(w * uz) / l, (-w * ux) / l];
        for (let d = 0.01; d <= most; d += 0.01) {
          let clear = true;
          for (let k = Math.max(i, from - 2); clear && k <= Math.min(e, to + 2); k++) if (close[k] && fit[k] >= 1 && over(s, k, nx * d, nz * d)) clear = false;
          if (!clear) continue;
          if (d < least) [least, best] = [d, [nx * d, nz * d]];
          break;
        }
      }
      return best;
    };
    for (const s of [0, 1] as const) {
      const { held, fit } = feet[s];
      const a = ankle[s];
      const mx = new Float64Array(n);
      const mz = new Float64Array(n);
      let any = false;
      const spans: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        if (!held[i]) continue;
        let e = i;
        while (e + 1 < n && held[e + 1]) e++;
        spans.push([i, e]);
        const kick = body.find((o) => o.ball && frameAt(o.contact) >= i && frameAt(o.contact) <= e);
        const most = kick ? DODGE_PIVOT : DODGE_MAX;
        let [dx, dz] = aside(s, i, e, kick ? frameAt(kick.contact) : -1, most, fit);
        // いちばん深く重なるコマから順に、外へ出す
        for (let r = 0; r < 6; r++) {
          let deep = 0;
          let px = 0;
          let pz = 0;
          for (let k = i; k <= e; k++) {
            if (!close[k] || fit[k] < 1) continue;
            const v = over(s, k, dx, dz);
            if (v > deep) [deep, px, pz] = [v, push[0], push[1]];
          }
          if (!deep) break;
          dx += px * deep;
          dz += pz * deep;
        }
        const l = norm(dx, dz);
        const k = l > most ? most / l : 1;
        if (l) any = true;
        mx.fill(dx * k, i, e + 1);
        mz.fill(dz * k, i, e + 1);
        i = e;
      }
      // 宙の間は、前の置き場から次の置き場へつなぐ
      for (let k = 0; k + 1 < spans.length; k++) {
        const [, p] = spans[k];
        const [q] = spans[k + 1];
        for (let i = p + 1; i < q; i++) {
          const w = smooth((i - p) / (q - p));
          mx[i] = mx[p] + (mx[q] - mx[p]) * w;
          mz[i] = mz[p] + (mz[q] - mz[p]) * w;
        }
      }
      // 球を止めた足は、転がり出した球の上をまたぐ
      const up = new Float64Array(n);
      for (const o of body) {
        if (o.clip !== (s ? "trap_r" : "trap_l")) continue;
        const hit = frameAt(o.contact);
        let land = hit + 1;
        while (land < n - 1 && !held[land]) land++;
        const cross: number[] = [];
        let deep = 0;
        for (let i = hit + 4; i < land; i++) {
          const v = close[i] ? over(s, i, mx[i], mz[i]) : 0;
          if (v > 0) cross.push(i);
          deep = Math.max(deep, v);
        }
        if (deep < STEP_OVER_M) continue;
        any = true;
        for (const i of cross) {
          let h = 0.02;
          while (h < STEP_OVER_TOP && over(s, i, mx[i], mz[i], h)) h += 0.01;
          for (let k = hit + 1; k < land; k++) {
            const w = Math.min(smooth(1 - Math.abs(k - i) / (DODGE_FRAMES + 1)), smooth((k - hit) / Math.max(STEP_OVER_FRAMES, i - hit)), smooth((land - k) / Math.max(STEP_OVER_FRAMES, land - i)));
            up[k] = Math.max(up[k], h * w);
          }
        }
      }
      // 宙の足が、まだ重なるコマ
      const ax = new Float64Array(n);
      const az = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        if (held[i] || !close[i] || fit[i] < 1 || up[i]) continue;
        let dx = 0;
        let dz = 0;
        for (let r = 0; r < 5; r++) {
          const v = over(s, i, mx[i] + dx, mz[i] + dz);
          if (!v) break;
          dx += push[0] * v;
          dz += push[1] * v;
        }
        const l = norm(dx, dz);
        if (!l) continue;
        any = true;
        const cut = l > DODGE_AIR ? DODGE_AIR / l : 1;
        // よけた分は、離れてから広げ、着く所までに戻し切る（残っていると、着いた瞬間に足が飛ぶ）
        let [off, land] = [i, i];
        while (off > 0 && i - off <= DODGE_FRAMES && !held[off]) off--;
        while (land < n - 1 && land - i <= DODGE_FRAMES && !held[land]) land++;
        for (let k = Math.max(off + 1, i - DODGE_FRAMES); k <= Math.min(land - 1, i + DODGE_FRAMES); k++) {
          const w = cut * Math.min(smooth(1 - Math.abs(k - i) / (DODGE_FRAMES + 1)), k > i && held[land] ? smooth((land - k) / (land - i)) : 1, k < i && held[off] ? smooth((k - off) / (i - off)) : 1);
          if (l * w > norm(ax[k], az[k])) [ax[k], az[k]] = [dx * w, dz * w];
        }
      }
      if (!any) continue;
      blur(ax, 2, 1);
      blur(az, 2, 1);
      blur(up, 2, 1);
      for (let i = 0; i < n; i++) {
        a[i * 3 + 1] += held[i] ? 0 : up[i];
        const [wx, wz] = held[i] ? [mx[i], mz[i]] : [mx[i] + ax[i], mz[i] + az[i]];
        if (!wx && !wz) continue;
        const cs = Math.cos(Y[i]);
        const sn = Math.sin(Y[i]);
        a[i * 3] += cs * wx - sn * wz;
        a[i * 3 + 2] += sn * wx + cs * wz;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    let need = 0;
    for (const s of [0, 1] as const) {
      // 宙の足が届かないぶんは、脚が伸び切るだけにする（腰は落とさない）
      if (!feet[s].held[i]) continue;
      const h = hip(i, s);
      const a = ankle[s];
      const dx = P[h] - a[i * 3];
      const dy = P[h + 1] - a[i * 3 + 1];
      const dz = P[h + 2] - a[i * 3 + 2];
      const flat = dx * dx + dz * dz;
      const most = REACH + (mode[i] === MOVE ? TRAIL_REACH * trailing(-dx, -dz, feet[s].yaw[i] + feet[s].ey[i] - Y[i], norm(vx[i], vz[i])) : 0);
      const room = most * most - flat;
      need = Math.max(need, dy - (room > 0 ? Math.sqrt(room) : 0));
    }
    drop[i] = Math.max(crouch[i], Math.min(need, 0.12));
  }
  // 前後のコマの、いちばん大きい値でつないでから、なめらかにする
  const wide = Float64Array.from(drop);
  for (let i = 0; i < n; i++) for (let k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 4); k++) wide[i] = Math.max(wide[i], drop[k]);
  blur(wide, 4, 2);
  // だれかが蹴る瞬間の、軽い沈み
  for (let i = 0; i < n; i++) wide[i] += tr.dip[i] * (1 - moveW[i]) * (1 - act[i]);

  yield;

  /* 離れる前の足は、脚が伸び切らないように、かかとをさらに上げる */
  /** 指の付け根を軸に、かかとを m だけ上げたときの、足首の位置（v3）と足の向き（q の 4 番目から） */
  const lift = (s: 0 | 1, i: number, m: number) => {
    const Q = footQ[s];
    const a = ankle[s];
    qRot(Q, i * 4, 0, -ANKLE_H, BALL_AHEAD, v3, 0);
    const [px, py, pz] = [a[i * 3] + v3[0], a[i * 3 + 1] + v3[1], a[i * 3 + 2] + v3[2]];
    qAxis(1, 0, 0, m, q, 0);
    qMul(Q, i * 4, q, 0, q, 4);
    qRot(q, 4, 0, -ANKLE_H, BALL_AHEAD, v3, 0);
    v3[0] = px - v3[0];
    v3[1] = py - v3[1];
    v3[2] = pz - v3[2];
  };
  /** 歩いている割合。動作に入る前と、抜けたあとの、短い間で変わる */
  const free = Float64Array.from(mode, (m) => (m >= ACT ? 0 : 1));
  for (let i = 1; i < n; i++) free[i] = Math.min(free[i], free[i - 1] + 1 / HEEL_IN);
  for (let i = n - 2; i >= 0; i--) free[i] = Math.min(free[i], free[i + 1] + 1 / HEEL_IN);
  const heel = [new Float64Array(n), new Float64Array(n)];
  for (const s of [0, 1] as const) {
    const t = feet[s];
    const a = ankle[s];
    const out = heel[s];
    const root = new Float64Array(n * 3);
    /** 股関節から、かかとを m だけ上げた足首まで */
    const far = (i: number, m: number) => {
      lift(s, i, m);
      return norm(v3[0] - root[i * 3], v3[1] - root[i * 3 + 1], v3[2] - root[i * 3 + 2]);
    };
    /** 足首までが most に収まる、いちばん小さいかかとの角度（top まで） */
    const raise = (i: number, most: number, from: number, top: number) => {
      let lo = from;
      let hi = Math.max(from, top);
      for (let r = 0; r < 8 && far(i, hi) < most; r++) {
        const mid = (lo + hi) / 2;
        if (far(i, mid) > most) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    for (let i = 0; i < n; i++) {
      if (!t.held[i]) continue;
      // 動きの中でかかとが上がっていく足は、離れる前の 5 コマ。後ろへ残った足は、いつでも
      let left = 1;
      while (left < 6 && i + left < n && t.held[i + left]) left++;
      const pitch = t.pitch[i] - t.flat[i];
      const h = hip(i, s);
      const [hx, hy, hz] = [P[h], P[h + 1] - wide[i], P[h + 2]];
      root.set([hx, hy, hz], i * 3);
      const back = mode[i] === MOVE ? smooth(free[i]) * trailing(a[i * 3] - hx, a[i * 3 + 2] - hz, t.yaw[i] + t.ey[i] - Y[i], norm(vx[i], vz[i])) : 0;
      const rise = Math.max(left < 6 && i + left < n ? smooth((pitch - HEEL_FROM[0]) / (HEEL_FROM[1] - HEEL_FROM[0])) : 0, back);
      if (rise <= 0) continue;
      const most = LEG_REACH_M * 0.999 * (1 - rise) + HEEL_REACH * rise;
      if (far(i, 0) <= most) continue;
      const hi = raise(i, most, 0, Math.min(Math.max(HEEL_MORE, TRAIL_HEEL * back), HEEL_MAX - pitch));
      // 着いてすぐ要るときは、着く前から上げておく
      for (let k = i, air = false; k >= Math.max(0, i - HEEL_IN) && !(air && t.held[k]); k--) {
        air ||= !t.held[k];
        out[k] = Math.max(out[k], hi * smooth((k - i + HEEL_IN) / HEEL_IN));
      }
    }
    const { upper, lower } = LEGS[s];
    for (const soft of [2, 1]) {
      // 離れる直前に、膝が急に伸び切らないようにする（伸びる速さの限りを超える分は、かかとを上げる）
      for (let i = 1, was = -1; i < n; i++) {
        if (!t.held[i] || !t.held[i - 1] || mode[i] !== MOVE) {
          was = -1;
          continue;
        }
        if (was < 0) was = kneeBend(upper.len, lower.len, far(i - 1, out[i - 1]));
        const most = legLength(upper.len, lower.len, was - UNBEND);
        // 体の前に残った足では、かかとを上げても脚は縮まない（そのままにする）
        let least = far(i, out[i]);
        if (was > UNBEND && least > most) {
          const top = Math.min(out[i] + HEEL_MORE, HEEL_MAX - t.pitch[i] + t.flat[i]);
          for (let m = out[i] + HEEL_TRY; m <= top && least > most; m += HEEL_TRY) {
            const l = far(i, m);
            if (l > least - 5e-4) break;
            [least, out[i]] = [l, m];
          }
        }
        was = kneeBend(upper.len, lower.len, far(i, out[i]));
      }
      for (let i = 1; i < n; i++) {
        const peak = out[i - 1];
        if (t.held[i] || !t.held[i - 1] || !peak) continue;
        for (let k = i; k < Math.min(n, i + HEEL_OUT - 1) && !t.held[k]; k++) out[k] = Math.max(out[k], peak * (1 - smooth((k - i + 1) / HEEL_OUT)));
      }
      // 離れる間際は、動きのファイルのかかとも速く上がるので、足す角度が 1 コマごとに揺れる
      blur(out, soft, soft);
    }
  }

  yield;

  /* ---------- 5. 宙にある脚をならす ---------- */
  /** 股関節から足首への向き（長さ 1）と、膝の曲がり（ラジアン） */
  const way = [new Float64Array(n * 3), new Float64Array(n * 3)];
  const bend = [new Float64Array(n), new Float64Array(n)];
  const hipY = [new Float64Array(n), new Float64Array(n)];
  const hips = [0, J.pelvis, LEGS[0].thigh, LEGS[1].thigh];
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    solveFK(rot, i * NQ, pel[p], pel[p + 1] - wide[i], pel[p + 2], hips, G, P);
    for (const s of [0, 1] as const) {
      const leg = LEGS[s];
      const a = ankle[s];
      const more = heel[s][i];
      if (more > 1e-4) {
        lift(s, i, more);
        for (let c = 0; c < 3; c++) a[p + c] = v3[c];
        for (let c = 0; c < 4; c++) footQ[s][i * 4 + c] = q[4 + c];
      }
      const h = leg.thigh * 3;
      const [x, y, z] = [a[p] - P[h], a[p + 1] - P[h + 1], a[p + 2] - P[h + 2]];
      let d = norm(x, y, z) || 1e-6;
      hipY[s][i] = P[h + 1];
      for (const [c, v] of [x, y, z].entries()) way[s][p + c] = v / d;
      // 伸び切る手前で、少しずつ止める
      const g = firm[s][i];
      const from = STRETCH[0] + (REACH - STRETCH[0]) * g;
      if (d > from) {
        const slack = STRETCH[1] + (LEG_REACH_M * 0.999 - STRETCH[1]) * g - from;
        d = from + slack * (1 - Math.exp((from - d) / slack));
      }
      bend[s][i] = kneeBend(leg.upper.len, leg.lower.len, d);
    }
  }
  for (const s of [0, 1] as const) {
    const t = feet[s];
    /** 動かさないコマ：地面にある足・動きのファイルのままの脚・ボールに触る瞬間 */
    const fixed = Uint8Array.from(t.held, (v, i) => (v || t.fit[i] < 1 ? 1 : 0));
    for (const h of tr.touches) if (h.side === s && frameAt(h.t) >= 0 && frameAt(h.t) < n) fixed[frameAt(h.t)] = 1;
    const near = new Int32Array(n);
    for (let i = 0, k = EASE.length; i < n; i++) near[i] = k = fixed[i] ? 0 : Math.min(k + 1, EASE.length);
    for (let i = n - 1, k = EASE.length; i >= 0; i--) near[i] = Math.min(near[i], (k = fixed[i] ? 0 : Math.min(k + 1, EASE.length)));
    const b0 = bend[s].slice();
    const w0 = way[s].slice();
    const Q = footQ[s];
    const q0 = Q.slice();
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const r = Math.min(near[i], i, n - 1 - i);
      if (!r) continue;
      let b = 0;
      let x = 0;
      let y = 0;
      let z = 0;
      sum.fill(0);
      for (let k = -r; k <= r; k++) {
        const w = EASE[r - 1][k + r];
        const o = (i + k) * 4;
        const m = i * 4;
        const v = q0[m] * q0[o] + q0[m + 1] * q0[o + 1] + q0[m + 2] * q0[o + 2] + q0[m + 3] * q0[o + 3] < 0 ? -w : w;
        for (let c = 0; c < 4; c++) sum[c] += q0[o + c] * v;
        b += b0[i + k] * w;
        x += w0[(i + k) * 3] * w;
        y += w0[(i + k) * 3 + 1] * w;
        z += w0[(i + k) * 3 + 2] * w;
      }
      const l = norm(x, y, z) || 1;
      bend[s][i] = b;
      way[s][i * 3] = x / l;
      way[s][i * 3 + 1] = y / l;
      way[s][i * 3 + 2] = z / l;
      const m = norm(sum[0], sum[1], sum[2], sum[3]) || 1;
      for (let c = 0; c < 4; c++) Q[i * 4 + c] = sum[c] / m;
    }
    // 着く前に、膝を曲げ始めておく（伸びたまま着くと、次のコマで膝が急に折れる）
    for (let i = n - 2; i >= 0; i--) {
      if (!t.held[i + 1] || t.held[i] || t.fit[i] < 1) continue;
      const soft = Math.max(bend[s][i + 1], Math.min(bend[s][Math.min(n - 1, i + 2)], bend[s][i + 1] + FOLD) - FOLD * 0.5);
      for (let k = i, b = soft; k >= Math.max(0, i - 5) && !fixed[k]; k--) bend[s][k] = Math.max(bend[s][k], (b -= FOLD));
    }
    // ならして低くなった足は、運ぶ高さへ戻す
    const { upper, lower } = LEGS[s];
    const rise = new Float64Array(n);
    const sole = (K: Float64Array, W: Float64Array, b: number, i: number) => {
      let low = 9;
      for (const [y, z] of SOLE) {
        qRot(K, i * 4, 0, y, z, v3, 0);
        low = Math.min(low, v3[1]);
      }
      return hipY[s][i] + W[i * 3 + 1] * legLength(upper.len, lower.len, b) + low;
    };
    for (let i = 0; i < n; i++) if (near[i]) rise[i] = Math.max(0, Math.min(sole(q0, w0, b0[i], i), t.up[i]) - sole(Q, way[s], bend[s][i], i));
    blur(rise, 2, 1);
    for (let i = 0; i < n; i++) {
      if (!near[i] || rise[i] < 1e-4) continue;
      const d = legLength(upper.len, lower.len, bend[s][i]);
      const [x, y, z] = [way[s][i * 3] * d, way[s][i * 3 + 1] * d + rise[i], way[s][i * 3 + 2] * d];
      const l = norm(x, y, z);
      for (const [c, v] of [x, y, z].entries()) way[s][i * 3 + c] = v / l;
      bend[s][i] = kneeBend(upper.len, lower.len, l);
    }
  }

  yield;

  /* つま先の関節：動きのファイルの曲げに、足の裏の前の方を芝に着けておくぶんを足す。離れたあとは、反りをゆるやかに戻す */
  const toes = [new Float64Array(n), new Float64Array(n)];
  for (const s of [0, 1] as const) {
    const t = feet[s];
    const a = toes[s];
    for (let i = 0; i < n; i++) {
      const k = i * NQ + LEGS[s].toe * 4;
      const g = rot[k + 3] < 0 ? -1 : 1;
      a[i] = 2 * Math.atan2(rot[k] * g, rot[k + 3] * g) + Math.max(0, t.flat[i]) - heel[s][i] - Math.max(0, t.tip[i]) * (1 - smooth(t.up[i] / 0.03)) - Math.asin(Math.min(1, t.sag[i] / TOE_LEN)) * t.tread[i];
    }
    for (let i = 1; i < n; i++) {
      if (t.held[i] || !t.held[i - 1]) continue;
      const from = a[i - 1];
      for (let k = 0; k < TOE_BACK && i + k < n && !t.held[i + k]; k++) a[i + k] = Math.min(a[i + k], from * (1 - smooth((k + 1) / (TOE_BACK + 1))));
    }
    blur(a, 1, 1);
    // 足が離れる所・着く所で、伸びていた膝を一気に曲げない。反ったままのつま先が、芝をこすらない範囲で
    const { upper, lower } = LEGS[s];
    const low = (b: number, i: number): number => {
      const [c, d] = [Math.cos(a[i]), Math.sin(a[i])];
      const [y, z] = [TIP[1] + ANKLE_H, TIP[2] - BALL_AHEAD];
      let m = 9;
      for (const [py, pz] of [SOLE[0], SOLE[1], [y * c - z * d - ANKLE_H, y * d + z * c + BALL_AHEAD]]) {
        qRot(footQ[s], i * 4, 0, py, pz, v3, 0);
        m = Math.min(m, v3[1]);
      }
      return hipY[s][i] + way[s][i * 3 + 1] * legLength(upper.len, lower.len, b) + m;
    };
    const b = bend[s];
    /** from 〜 to のコマの膝を、いちばんなめらかな曲線でつなぎ直す（跳びの大きい所だけ）。off = 足が離れるコマ */
    const even = (from: number, to: number, off: number) => {
      let kink = 0;
      for (let k = from; k <= Math.min(to, n - 2); k++) kink = Math.max(kink, Math.abs(b[k - 1] - 2 * b[k] + b[k + 1]));
      if (kink < OFF_KINK) return;
      const plan = b.slice(from, to);
      const least = plan.map((v, j) => {
        const k = from + j;
        if (k < off) return v;
        const clear = Math.min(OFF_CLEAR_M[Math.min(OFF_CLEAR_M.length, k - off + 1, to - k) - 1], low(v, k));
        let [lo, hi] = [0, v];
        for (let c = 0; c < 8; c++) {
          const m = (lo + hi) / 2;
          if (low(m, k) < clear) lo = m;
          else hi = m;
        }
        return hi;
      });
      const most = plan.map((v, j) => (from + j < off ? kneeBend(upper.len, lower.len, legLength(upper.len, lower.len, v) - OFF_EARLY_M[off - from - j - 1]) : Math.PI));
      for (let c = 0; c < 40; c++)
        for (let k = from; k < to; k++) b[k] = clamp((4 * (b[k - 1] + b[k + 1]) - b[k - 2] - b[k + 2] + OFF_HOLD * plan[k - from]) / (6 + OFF_HOLD), least[k - from], most[k - from]);
    };
    const loose = (k: number) => k > 1 && k < n - 2 && t.fit[k] >= 1;
    for (let i = 5; i < n - 2; i++) {
      if (t.held[i] === t.held[i - 1]) continue;
      let from = i;
      let to = i;
      if (t.held[i]) {
        while (from > i - OFF_FRAMES && !t.held[from - 1] && loose(from - 1)) from--;
        if (from < to) even(from, to, from);
      } else {
        while (from > i - OFF_EARLY_M.length && t.held[from - 1] && loose(from - 1)) from--;
        while (to < i + OFF_FRAMES && !t.held[to] && loose(to)) to++;
        if (i < to) even(from, to, i);
      }
    }
  }

  yield;

  /* 届かないキーパーの手を、球の通る所へ向ける */
  for (const { aim } of body) {
    if (!aim) continue;
    for (let i = Math.max(0, frameAt(aim.t) - 20); i < Math.min(n, frameAt(aim.t) + 32); i++) aimArms(aim, timeOf(i), rot, i * NQ, pel[i * 3], pel[i * 3 + 1], pel[i * 3 + 2], X[i], Z[i], Y[i]);
  }

  /* 手首のしなりと、指の開き。ボールを手で扱う間は、動きのファイルのまま */
  {
    const loose = new Float64Array(n).fill(1);
    for (const a of body) if (/^(gk_|throw_in)/.test(a.clip)) loose.fill(0, clamp(frameAt(a.inStart), 0, n), clamp(frameAt(a.outEnd), 0, n));
    for (const h of plan.holds) if (h.actorId === id) loose.fill(0, clamp(frameAt(h.from) - 6, 0, n), clamp(frameAt(h.to) + 6, 0, n));
    blur(loose, 5, 2);
    loosenHands(rot, pel, X, Z, Y, loose, [hash(id, 71), hash(id, 72)]);
  }

  yield;

  /* ---------- 6. 脚を逆算して、書き込む ---------- */
  const out: Baked = { rot: new Int16Array(n * NQ), pel: new Float32Array(n * 3) };
  const knee = new Float64Array(3);
  const inv = new Float64Array(4);
  const chains = LEGS.map((leg) => [
    [leg.thigh, J.pelvis],
    [leg.calf, leg.thigh],
    [leg.foot, leg.calf],
  ]);
  /** 向き G にした脚を、o から始まるコマの関節の角度へ、割合 k だけ写す */
  const write = (s: 0 | 1, o: number, k: number) => {
    for (const [child, parent] of chains[s]) {
      qInvMul(G, parent * 4, G, child * 4, inv, 0);
      const c0 = o + child * 4;
      const w = rot[c0] * inv[0] + rot[c0 + 1] * inv[1] + rot[c0 + 2] * inv[2] + rot[c0 + 3] * inv[3] < 0 ? -1 : 1;
      for (let c = 0; c < 4; c++) rot[c0 + c] += (inv[c] * w - rot[c0 + c]) * k;
      const l = norm(rot[c0], rot[c0 + 1], rot[c0 + 2], rot[c0 + 3]) || 1;
      for (let c = 0; c < 4; c++) rot[c0 + c] /= l;
    }
  };
  for (let i = 0; i < n; i++) {
    const o = i * NQ;
    const p = i * 3;
    solveFK(rot, o, pel[p], pel[p + 1] - wide[i], pel[p + 2], LOWER_JOINTS, G, P);
    for (const s of [0, 1] as const) {
      const leg = LEGS[s];
      const t = feet[s];
      const fit = t.fit[i];
      qAxis(1, 0, 0, toes[s][i], rot, o + leg.toe * 4);
      if (fit > 0) {
        // 膝は、つま先の向きへ半分付いていく
        qAxis(0, 1, 0, t.ey[i] * 0.55, q, 0);
        qRot(q, 0, t.knee[p], t.knee[p + 1], t.knee[p + 2], knee, 0);
        const h = leg.thigh * 3;
        const Q = footQ[s];
        const d = legLength(leg.upper.len, leg.lower.len, bend[s][i]);
        const ax = P[h] + way[s][p] * d;
        const ay = P[h + 1] + way[s][p + 1] * d;
        const az = P[h + 2] + way[s][p + 2] * d;
        solveLeg(G, P, s, ax, ay, az, knee[0], knee[1], knee[2]);
        for (let c = 0; c < 4; c++) G[leg.foot * 4 + c] = Q[i * 4 + c];
        write(s, o, fit);
      }
      if (fit >= 1) continue;
      // 動きのファイルの角度のまま振る脚は、腰を落としたぶんだけ、足が芝に潜ることがある。潜るぶんを持ち上げる。
      // 足を出す人の足は、出すときも戻すときも、動きのファイルの高さを保つ（芝の上を引きずらない）
      const clear = mode[i] >= ACT && !t.held[i] && body[mode[i] - ACT].clip.startsWith("poke") ? clamp(t.low[i], 0, SKIM_M) : 0;
      solveFK(rot, o, pel[p], pel[p + 1] - wide[i], pel[p + 2], LOWER_JOINTS, G, P);
      footState(G, P, s, f);
      if (f.low >= clear) continue;
      const v = leg.foot * 3;
      kneeAxis(G, s, knee, 0);
      solveLeg(G, P, s, P[v], P[v + 1] - f.low + clear, P[v + 2], knee[0], knee[1], knee[2]);
      write(s, o, 1);
    }
    for (const j of ALL_JOINTS) {
      const k = o + j * 4;
      const l = norm(rot[k], rot[k + 1], rot[k + 2], rot[k + 3]) || 1;
      for (let c = 0; c < 4; c++) out.rot[k + c] = Math.round((rot[k + c] / l) * Q15);
    }
    out.pel[p] = pel[p];
    out.pel[p + 1] = pel[p + 1] - wide[i];
    out.pel[p + 2] = pel[p + 2];
  }
  return out;
}
