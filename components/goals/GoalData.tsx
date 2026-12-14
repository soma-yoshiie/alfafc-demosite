"use client";

import React from "react";
import { useGoalData } from "./useGoalData";
import { GoalMarkIcon, goalMarkLabel } from "./goalParts";
import { IconChevronRight } from "../icons";
import { useWidth } from "../ProfileCharts";
import { achievementTrend, dreamStats, weeklyAchievement, writeGrid } from "@/lib/goals";
import type { WeekAchievement, WriteRow } from "@/lib/goals";

/**
 * 数字の区画（specs/goals-nest.md §3・goal-tab §3-7）：額縁の下の白い面 3 枚。手ごたえの動き（週の平均）・書いた日（9 週）・積み上げ。
 * 週の目標が 1 つも無いときは 3 枚とも出さない。数字はどれも本人の過去の値だけ。
 */

const md = (date: string) => {
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}`;
};
/** 書いた日の 1 週ぶんの読み上げ：升 1 つずつではなく、週ごとに 1 つにまとめる（9 週 × 7 升を 1 つずつ読ませない） */
const rowLabel = (r: WriteRow) => {
  const written = r.days.filter((x) => x.level != null && x.level > 0).length;
  const high = r.days.filter((x) => x.level === 3).length;
  const mark = goalMarkLabel(r.mark);
  return [
    `${md(r.monday)} の週`,
    `書いた日 ${written} 日`,
    ...(high > 0 ? [`手ごたえ 70% 以上 ${high} 日`] : []),
    ...(mark ? [`見直し：${mark}`] : []),
  ].join("、");
};
const LEGEND = { 1: "書いた", 2: "今日意識したことも", 3: "手ごたえ 70% 以上" } as const;
const WD = ["月", "火", "水", "木", "金", "土", "日"];

export default function GoalData({ playerId, onPickWeek }: { playerId: string; onPickWeek?: (monday: string) => void }) {
  const { board, pg, today, monday } = useGoalData(playerId);
  const dst = dreamStats(pg, board.notebook, playerId, today);
  if (!dst) return null;
  const series = weeklyAchievement(board.notebook, playerId, today, 9);
  const trend = achievementTrend(series);
  const withValue = series.filter((s) => s.avg != null).length;
  const grid = writeGrid(pg, board.notebook, playerId, today, 9);
  // goal-tab R-12: 今週より前の、週の目標のあるいちばん新しい週（過去の週を開く 2 つ目の入り口）
  const lastWeek = pg.goals
    .filter((g) => g.level === "week" && !!g.period && g.status !== "changed" && (g.period as string) < monday)
    .map((g) => g.period as string)
    .sort()
    .pop();

  return (
    <div className="gn-datawrap">
      <section className="gn-panel" aria-label="手ごたえの動き">
        <div className="gn-ph">
          <span>手ごたえの動き（週の平均）</span>
          {trend && <span className="gn-pr gn-pill">{trend}</span>}
        </div>
        {withValue < 2 ? (
          <p className="gn-pnote">練習ノートに手ごたえを付けると、ここに動きが出ます</p>
        ) : (
          <>
            <Line series={series} />
            <div className="gn-pnote">自分の前の週とだけ比べています</div>
          </>
        )}
      </section>

      <section className="gn-panel" aria-label="書いた日">
        <div className="gn-ph">
          <span>書いた日（9 週）</span>
        </div>
        <div className="gn-grid">
          <div className="gn-grow head" aria-hidden="true">
            <span className="gn-gl" />
            {WD.map((w) => (
              <span key={w} className="gn-gwd">
                {w}
              </span>
            ))}
          </div>
          {grid.map((r) => (
            <div className="gn-grow" key={r.monday} role="img" aria-label={rowLabel(r)}>
              <span className="gn-gl">{md(r.monday)}</span>
              {r.days.map((x) => (
                <span key={x.date} className={`gn-gc ${x.level == null ? "fut" : `lv${x.level}`}`} />
              ))}
              <span className="gn-gm">
                <GoalMarkIcon mark={r.mark} size={18} />
              </span>
            </div>
          ))}
        </div>
        <ul className="gn-legend">
          {([1, 2, 3] as const).map((lv) => (
            <li key={lv}>
              <span className={`gn-gc lv${lv}`} aria-hidden="true" />
              {LEGEND[lv]}
            </li>
          ))}
        </ul>
        {grid.some((r) => r.mark != null) && <div className="gn-pnote">右の印は、その週の見直し</div>}
        {onPickWeek && lastWeek && (
          <button type="button" className="gl-link" onClick={() => onPickWeek(lastWeek)}>
            これまでの週を見る
            <IconChevronRight aria-hidden="true" />
          </button>
        )}
      </section>

      <section className="gn-panel" aria-label="積み上げ">
        <div className="gn-ph">
          <span>積み上げ</span>
          <span className="gn-pr">{md(dst.since)} から</span>
        </div>
        <div className="gn-data first">
          <div className="gn-d">
            <div className="gn-dl">ノート</div>
            <div className="gn-dv">
              <span className="gn-num">{dst.notes}</span>
              <span className="gn-unit">件</span>
            </div>
          </div>
          <div className="gn-d">
            <div className="gn-dl">意識した日</div>
            <div className="gn-dv">
              <span className="gn-num">{dst.focusDays}</span>
              <span className="gn-unit">日</span>
            </div>
          </div>
          <div className="gn-d">
            <div className="gn-dl">見直した週</div>
            <div className="gn-dv">
              <span className="gn-num">{dst.reviewedWeeks}</span>
              <span className="gn-unit">週</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

/** 週の平均の折れ線（0〜100。値の無い週は線を切る）。色は --accent、軸の字は 12px */
function Line({ series }: { series: WeekAchievement[] }) {
  const [ref, w] = useWidth<HTMLDivElement>(300);
  const H = 140;
  const L = 28;
  const R = 10;
  const top = 10;
  const bottom = 118;
  const n = series.length;
  const x = (i: number) => L + ((w - L - R) * i) / Math.max(1, n - 1);
  const y = (v: number) => bottom - ((bottom - top) * v) / 100;
  const segs: { i: number; v: number }[][] = [];
  let cur: { i: number; v: number }[] = [];
  series.forEach((s, i) => {
    if (s.avg == null) {
      if (cur.length) segs.push(cur);
      cur = [];
    } else cur.push({ i, v: s.avg });
  });
  if (cur.length) segs.push(cur);
  const first = series.find((s) => s.avg != null);
  const last = [...series].reverse().find((s) => s.avg != null);
  return (
    <div ref={ref} className="gn-line">
      <svg
        width={w}
        height={H}
        viewBox={`0 0 ${w} ${H}`}
        role="img"
        aria-label={`週ごとの手ごたえの平均。${first ? `${first.avg}%` : ""}から${last ? `${last.avg}%` : ""}`}
      >
        {[0, 50, 100].map((g) => (
          <g key={g}>
            <line x1={L} x2={w - R} y1={y(g)} y2={y(g)} className="gn-grid-line" />
            <text x={L - 6} y={y(g) + 4} textAnchor="end" className="gn-axis">
              {g}
            </text>
          </g>
        ))}
        {[0, 2, 4, 6, 8].map((i) => (
          <text key={i} x={x(i)} y={H - 5} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} className="gn-axis">
            {i === n - 1 ? "今週" : md(series[i].monday)}
          </text>
        ))}
        {segs.map((sg, k) =>
          sg.length > 1 ? (
            <path
              key={`a${k}`}
              d={`M${x(sg[0].i)} ${y(sg[0].v)}${sg.slice(1).map((p) => `L${x(p.i)} ${y(p.v)}`).join("")}L${x(sg[sg.length - 1].i)} ${bottom}L${x(sg[0].i)} ${bottom}Z`}
              className="gn-area"
            />
          ) : null
        )}
        {segs.map((sg, k) =>
          sg.length > 1 ? (
            <path
              key={`l${k}`}
              d={`M${x(sg[0].i)} ${y(sg[0].v)}${sg.slice(1).map((p) => `L${x(p.i)} ${y(p.v)}`).join("")}`}
              className="gn-path"
            />
          ) : null
        )}
        {segs.flat().map((p) => (
          <circle key={p.i} cx={x(p.i)} cy={y(p.v)} r={p.i === n - 1 ? 4.5 : 3} className="gn-pt" />
        ))}
      </svg>
    </div>
  );
}
