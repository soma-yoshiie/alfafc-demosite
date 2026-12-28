"use client";

import { forwardRef, useImperativeHandle, useState } from "react";
import type { PitchDims } from "@/lib/setPiece3d";
import type { FlowBall } from "@/lib/spFlow";
import type { Point } from "@/lib/types";
import { OneLine } from "./SpLines";

/** 指でつかんでいる間に見せる物（離すまで、盤面は変わらない） */
export interface Draft {
  ball: Pick<FlowBall, "kind" | "path"> | null;
  runs: Point[][];
  /** もとの場所 */
  ghost: Point | null;
  /** 受ける人・入れ替える相手の丸 */
  ring: Point | null;
  /** 明るくするゴール（盤面の y） */
  goals: (0 | 100)[];
  /** シュートになる */
  shot: boolean;
  k: number;
  disc: number;
}
export interface DraftHandle {
  set: (d: Draft | null) => void;
}

/** 離す前の線。なぞるたびに描き直すのは、ここだけ */
export const SpDraft = forwardRef<DraftHandle, { d: PitchDims }>(function SpDraft({ d }, ref) {
  const [x, set] = useState<Draft | null>(null);
  useImperativeHandle(ref, () => ({ set }), []);
  if (!x) return null;
  const at = (p: Point) => ({ left: `${p.x}%`, top: `${100 - p.y}%` });
  return (
    <>
      {x.goals.map((y) => (
        <div
          key={y}
          className={`spgoal${x.shot ? " on" : ""}`}
          style={{
            left: `${50 - (d.goalWidthM / d.pitchWidthM) * 50}%`,
            width: `${(d.goalWidthM / d.pitchWidthM) * 100}%`,
            top: y === 100 ? `${(-d.goalNetDepthM / d.pitchLengthM) * 100}%` : "100%",
            height: `${(d.goalNetDepthM / d.pitchLengthM) * 100}%`,
          }}
        />
      ))}
      {x.ghost && <div className="spghost" style={at(x.ghost)} />}
      <svg className="splines draft" viewBox={`0 0 ${d.pitchWidthM} ${d.pitchLengthM}`} preserveAspectRatio="none" aria-hidden="true">
        {x.runs.map((path, i) => (
          <OneLine key={i} path={path} kind="run" k={x.k} d={d} from={x.disc / 2} to={0} />
        ))}
        {x.ball && <OneLine path={x.ball.path} kind={x.ball.kind} k={x.k} d={d} from={x.ball.kind === "dribble" ? x.disc / 2 : 8} to={x.ball.kind === "dribble" ? x.disc / 2 : 0} />}
      </svg>
      {x.ring && <div className="spring" style={at(x.ring)} />}
    </>
  );
});
