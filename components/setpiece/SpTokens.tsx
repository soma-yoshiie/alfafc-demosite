"use client";

import { memo } from "react";
import type { Who } from "@/lib/spFlow";
import type { OppToken, Player, Slot } from "@/lib/types";

/**
 * 選手とボールの丸。置き場所（left・top）はここでは決めない：BoardProvider の再生と、useSpFlow の
 * 「止まっている時の形」が、要素へ直接書く（React が古い場所へ戻さないように、style に渡さない）。
 */
export const SpTokens = memo(function SpTokens({
  slots,
  opponents,
  players,
  names,
  picked,
  lock,
  empties,
  reg,
}: {
  slots: Slot[];
  opponents: OppToken[];
  players: Player[];
  /** 名前を出す人（ほかの丸に重ならない人だけ） */
  names: Set<Who>;
  picked: Who | null;
  /** 動かさない側（「動かす」で選んだのと反対の側） */
  lock: "own" | "opp" | null;
  /** 空いている枠も出す（配置の段だけ） */
  empties: boolean;
  reg: (who: Who | "ball") => (el: HTMLElement | null) => void;
}) {
  return (
    <>
      {opponents.map((o, i) => {
        const who: Who = `opp${i}`;
        return (
          <div key={who} ref={reg(who)} className={`sptok opp${picked === who ? " on" : ""}${lock === "opp" ? " lock" : ""}`} data-who={who}>
            <div className="spdisc" data-disc="">
              {o.label}
            </div>
          </div>
        );
      })}
      {slots.map((s, i) => {
        const p = s.pid ? players.find((x) => x.id === s.pid) ?? null : null;
        if (!p && !empties) return null;
        return (
          <div key={i} ref={reg(i)} className={`sptok own${p ? "" : " empty"}${picked === i ? " on" : ""}${lock === "own" ? " lock" : ""}`} data-who={i}>
            <div className="spdisc" data-disc="">
              {p ? p.number ?? s.role : "＋"}
            </div>
            {p && names.has(i) && <div className="spname">{p.name.split(/\s+/)[0]}</div>}
          </div>
        );
      })}
      <div ref={reg("ball")} className="spball" data-who="ball">
        <i data-disc="" />
      </div>
    </>
  );
});
