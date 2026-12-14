"use client";

import React from "react";
import GoalBoard from "../goals/GoalBoard";
import type { HubSectionProps } from "./common";

/**
 * セクション「目標」：GoalBoard を置くだけ（mode="section"）。名簿の個人ページでスタッフが見る、額縁（読むだけ）とひとことの入力。
 */
export default function GoalsSection({ p, viewer, go }: HubSectionProps) {
  return (
    <section className="phubsec" aria-label="目標">
      <GoalBoard playerId={p.id} viewer={viewer} mode="section" onGrades={() => go("grades")} onCareer={() => go("career")} />
    </section>
  );
}
