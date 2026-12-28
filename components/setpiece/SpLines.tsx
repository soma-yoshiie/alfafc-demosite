"use client";

import { memo } from "react";
import type { PitchDims } from "@/lib/setPiece3d";
import { isOwn, type Flow, type Who } from "@/lib/spFlow";
import { toM } from "@/lib/sp2d/camera";
import { arrowHead, dOf, endGap, HEAD, lineOf, type LineKind } from "@/lib/sp2d/lines";
import type { Point } from "@/lib/types";
import type { Sel } from "./useSpFlow";

/** ピッチの線とゴール（実寸。単位は m） */
export const Markings = memo(function Markings({ d }: { d: PitchDims }) {
  const w = d.pitchWidthM;
  const h = d.pitchLengthM;
  const c = w / 2;
  const dx = Math.sqrt(Math.max(0, d.centerCircleRM ** 2 - (d.paDepthM - d.pkSpotM) ** 2));
  const side = (flip: boolean) => {
    const y = (v: number) => (flip ? h - v : v);
    const box = (width: number, deep: number) => `M${c - width / 2} ${y(0)}V${y(deep)}H${c + width / 2}V${y(0)}`;
    const g = d.goalWidthM / 2;
    const net = -d.goalNetDepthM;
    const cols = Array.from({ length: 7 }, (_, i) => c - g + ((i + 1) * d.goalWidthM) / 8);
    return (
      <g key={flip ? "b" : "t"}>
        <path d={box(d.paWidthM, d.paDepthM)} />
        <path d={box(d.gaWidthM, d.gaDepthM)} />
        <path d={`M${c - dx} ${y(d.paDepthM)}A${d.centerCircleRM} ${d.centerCircleRM} 0 0 ${flip ? 1 : 0} ${c + dx} ${y(d.paDepthM)}`} />
        <circle className="dot" cx={c} cy={y(d.pkSpotM)} r={0.28} />
        <path className="net" d={`${cols.map((x) => `M${x} ${y(0)}V${y(net)}`).join("")}M${c - g} ${y(net / 2)}H${c + g}`} />
        <path className="goal" d={`M${c - g} ${y(0)}V${y(net)}H${c + g}V${y(0)}`} />
      </g>
    );
  };
  const r = d.cornerArcRM;
  return (
    <svg className="spmarks" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <rect x={0} y={0} width={w} height={h} />
      <path d={`M0 ${h / 2}H${w}`} />
      <circle cx={c} cy={h / 2} r={d.centerCircleRM} />
      <circle className="dot" cx={c} cy={h / 2} r={0.28} />
      {side(false)}
      {side(true)}
      <path d={`M${r} 0A${r} ${r} 0 0 1 0 ${r}M${w - r} 0A${r} ${r} 0 0 0 ${w} ${r}M0 ${h - r}A${r} ${r} 0 0 1 ${r} ${h}M${w} ${h - r}A${r} ${r} 0 0 0 ${w - r} ${h}`} />
    </svg>
  );
});

/** 線 1 本。from・to は、端にいる丸のぶんの切りつめ（px） */
export function OneLine({
  path,
  kind,
  k,
  d,
  from,
  to,
  cls = "",
  dot,
}: {
  path: readonly Point[];
  kind: LineKind;
  /** 1m の px */
  k: number;
  d: PitchDims;
  from: number;
  to: number;
  cls?: string;
  dot?: boolean;
}) {
  const m = path.map((p) => toM(p, d));
  const line = lineOf(m, kind, k, from, to);
  if (!line) return null;
  const [len, half] = HEAD[kind];
  return (
    <g className={`spl ${kind}${cls}`}>
      <path className="under" d={dOf(line.body)} />
      <path className="ink" d={dOf(line.ink)} />
      <polygon points={arrowHead(line.whole, len / k, half / k).map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")} />
      {dot && <circle cx={m[0].x} cy={m[0].y} r={3 / k} />}
    </g>
  );
}

export interface LinesProps {
  flow: Flow;
  d: PitchDims;
  k: number;
  disc: number;
  /** この場面だけを濃く見せる（null なら全部） */
  focus: number | null;
  sel: Sel | null;
  /** 描き直している線は、もとの線を出さない */
  hide: Sel[];
  /** いま丸が立っている所（盤面の %） */
  stand: Point[];
  ball: Point | null;
  faint: boolean;
}

/** 流れの線の全部 */
export const SpLines = memo(function SpLines({ flow, d, k, disc, focus, sel, hide, stand, ball, faint }: LinesProps) {
  const gap = (p: Point): number => endGap(p, stand, ball, k, d, disc);
  return (
    <svg className={`splines${faint ? " faint" : ""}`} viewBox={`0 0 ${d.pitchWidthM} ${d.pitchLengthM}`} preserveAspectRatio="none" aria-hidden="true">
      {flow.map((sc, i) => {
        const dim = focus != null && focus !== i;
        const of = (path: readonly Point[], kind: LineKind, who: Who | null, opp: boolean) => {
          if (hide.some((h) => h.k === i && h.who === who)) return null;
          const on = sel?.k === i && sel.who === who;
          const a = gap(path[0]);
          return (
            <OneLine
              key={String(who)}
              path={path}
              kind={kind}
              k={k}
              d={d}
              from={a}
              to={gap(path[path.length - 1])}
              dot={a === 0 && (kind === "run" || kind === "dribble")}
              cls={`${dim ? " dim" : ""}${opp ? " opp" : ""}${on ? " on" : ""}`}
            />
          );
        };
        return (
          <g key={i}>
            {sc.runs.map((r) => of(r.path, "run", r.who, !isOwn(r.who)))}
            {sc.ball && of(sc.ball.path, sc.ball.kind, null, sc.ball.by != null && !isOwn(sc.ball.by))}
          </g>
        );
      })}
    </svg>
  );
});
