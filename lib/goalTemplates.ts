/**
 * 目標の例（goal-tab §4-5）。白紙で決めさせないための文。
 * どれも、やることが 1 つで、練習で試せる形（「〜する」）。勝ち負け・順位・人との比べは入れない。
 */

import type { Position } from "./types";

export type WeekExampleArea = "attack" | "defense" | "body" | "mind";

export const WEEK_EXAMPLE_AREAS: { key: WeekExampleArea; label: string }[] = [
  { key: "attack", label: "攻撃" },
  { key: "defense", label: "守備" },
  { key: "body", label: "体づくり" },
  { key: "mind", label: "気持ち" },
];

/** 今週の目標の例：分野 4 つに 6 つずつ */
export const WEEK_EXAMPLES: Record<WeekExampleArea, string[]> = {
  attack: [
    "受ける前に首を振る",
    "左足でも前を向く",
    "1 対 1 で仕掛ける",
    "ボールを止めてから前を向くまでを速くする",
    "パスを出したら次の場所へ動く",
    "シュートは枠をねらって打つ",
  ],
  defense: [
    "ボールを持った相手に、先に寄せる",
    "声を出して味方と守る",
    "ボールを奪われたら、すぐ追いかける",
    "相手と体の間に入って守る",
    "ゴールとボールを結ぶ線に立つ",
    "最後まであきらめずに戻る",
  ],
  body: [
    "練習の前に、ストレッチを 10 分する",
    "毎日、ボールを 100 回つく",
    "寝る前に、体幹を 1 分する",
    "水筒を持って、こまめに水を飲む",
    "ダッシュのあとに、しっかり息を整える",
    "朝ごはんを、毎日食べる",
  ],
  mind: [
    "ミスをしても、すぐ次のプレーをする",
    "仲間に、自分から声をかける",
    "練習の前に、やることを 1 つ決める",
    "うまくいったことを、ノートに 1 つ書く",
    "苦手なプレーを、1 回は試す",
    "最後の 1 分まで、全力でやる",
  ],
};

/** ポジション（GK／DF／MF／FW）ごとの 3 つ。MF は仕様で決めた 3 つ */
const WEEK_BY_POSITION: Record<string, string[]> = {
  GK: ["シュートの前に、構えをつくる", "声を出して守備を動かす", "足元のボールを、しっかり止めて蹴る"],
  DF: ["ボールを持った相手に、先に寄せる", "ボールを奪われたら、すぐ追いかける", "ゴールとボールを結ぶ線に立つ"],
  MF: ["受ける前に首を振る", "左足でも前を向く", "1 対 1 で仕掛ける"],
  FW: ["シュートは枠をねらって打つ", "パスを出したら次の場所へ動く", "1 対 1 で仕掛ける"],
};

/** 細かいポジション（CB・LB・CM・ST など）を GK／DF／MF／FW の 4 つにまとめる。分からなければ MF */
export function positionGroupOf(position: Position | string | undefined | null): "GK" | "DF" | "MF" | "FW" {
  switch (position) {
    case "GK":
      return "GK";
    case "CB":
    case "LB":
    case "RB":
    case "LWB":
    case "RWB":
    case "DF":
      return "DF";
    case "LW":
    case "RW":
    case "ST":
    case "CF":
    case "FW":
      return "FW";
    default:
      return "MF";
  }
}

export function weekExamplesFor(position: Position | string | undefined | null): string[] {
  return WEEK_BY_POSITION[positionGroupOf(position)];
}

/** 夢・大きな目標の例（GoalSetup.tsx の今の 3 つずつ） */
export const DREAM_EXAMPLES: string[] = ["プロサッカー選手になる", "日本代表でプレーする", "海外のクラブでプレーする"];
export const LONG_EXAMPLES: string[] = ["強い高校に合格する", "県トレセンに選ばれる", "J クラブのユースに入る"];

/** 今年・今月の例（3 つずつ） */
export const YEAR_EXAMPLES: string[] = [
  "試合に出られる体力をつける",
  "左右どちらの足でも、パスを出せるようになる",
  "練習ノートを、毎週書く",
];
export const MONTH_EXAMPLES: string[] = [
  "毎日、ボールにさわる",
  "ドリブルで、相手をかわす回数を増やす",
  "練習の前に、今日意識することを決める",
];
