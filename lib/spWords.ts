/**
 * 文章から読み取った動き（lib/tacticsScene.ts の acts）を、セットプレーの流れの後ろに足す（specs/setpiece-touch.md §3-6）。
 * ピッチの上で 1 つずつドラッグした時と、同じ関数を同じ順に呼ぶ。だから、できる物も、描いた時と同じになる。
 */
import { claimLast, drawBall, drawRun, judge, relink, takerOf, type Flow, type FlowBase, type Who } from "./spFlow";
import type { SceneAct } from "./tacticsScene";
import type { Point } from "./types";

export function addActs(base: FlowBase, flow: Flow, acts: readonly SceneAct[]): Flow {
  const start = flow.length;
  let w = relink(flow, base);

  /** ボールのプレーを 1 つ。走りだけ先に描いてある場面があれば、そこへ入れる。runner＝そこへ走り込んで受ける人 */
  const play = (grabbed: "ball" | "body", path: Point[], over: Who | null, runner: Who | null = null): boolean => {
    let n = w.flow.length;
    const tail = w.flow[n - 1];
    if (tail?.ball?.kind === "shot") return false;
    if (tail?.ball && w.poses[n].holder == null) {
      w = relink(claimLast(w.flow, base, w.poses), base);
      n = w.flow.length;
    }
    const open = n > start && !w.flow[n - 1].ball;
    const from = w.poses[n];
    const made = judge(base, from, { grabbed, pts: path, over, slackM: 1 });
    if (!made) return false;
    if (runner != null && runner !== from.holder && over == null && made.ball.kind === "pass") {
      made.ball.to = runner;
      made.receiver = runner;
    }
    const poses = open ? [...w.poses.slice(0, n - 1), from, from] : w.poses;
    w = relink(drawBall(w.flow, poses, open ? n - 1 : n, made).flow, base);
    return true;
  };
  /** その人がボールを持っていなければ、先にその人へ渡す */
  const give = (who: Who | null) => {
    const now = w.poses[w.flow.length];
    const has = now.dead ? takerOf(base) : now.holder;
    const at = who == null ? null : now.at(who);
    if (who != null && who !== has && at) play("ball", [now.ball, at], who);
  };

  acts.forEach((act, i) => {
    const n = w.flow.length;
    if (act.verb === "run") {
      if (act.who != null) w = relink(drawRun(w.flow, act.rel === "par" && n > start ? n - 1 : n, act.who, act.path, false).flow, base);
      return;
    }
    give(act.who);
    const now = w.poses[w.flow.length];
    if (act.verb === "dribble") {
      // 置いてあるボールは運べない。走りとして残す
      if (now.dead && act.who != null) w = relink(drawRun(w.flow, w.flow.length, act.who, act.path, false).flow, base);
      else play("body", act.path, null);
      return;
    }
    const end = act.path[act.path.length - 1];
    // 「クロス、STがシュート」なら、クロスに走り込むのも ST
    const next = acts[i + 1];
    const runner = act.verb === "cross" && next?.verb === "shoot" ? next.who : null;
    play("ball", [now.ball, (act.to != null && now.at(act.to)) || end], act.to, runner);
  });
  return w.flow;
}
