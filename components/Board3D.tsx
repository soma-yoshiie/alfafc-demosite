"use client";

/**
 * 戦術ボードの 3D（specs/board-drill-3d.md §2）。3D の窓はセットプレーデザインと同じ物で、盤面と時計も BoardProvider の物をそのまま使う。
 * 窓・再生の帯・見方の欄の 3 つを返す。並べる器（.spbody）は、呼ぶ側にある。
 */
import { useMemo, useRef, useState } from "react";
import { useBoard } from "./BoardProvider";
import SetPiece3D from "./setpiece/Lazy3D";
import { Strip3D } from "./setpiece/SpStrip";
import { useCelebration } from "./setpiece/useCelebration";
import { useKick } from "./setpiece/useKick";
import { useOpenCamera } from "./setpiece/useOpenCamera";
import ViewPanel, { CheerButton } from "./setpiece/ViewPanel";
import { chasesBall, OPEN_PLAY_CAMERAS, sceneOfBoard } from "@/lib/sp3d/openCamera";
import { boardDims } from "@/lib/setPiece3d";

interface Board3DProps {
  /** PC。右の列に、見方をいつも出す */
  wide: boolean;
  /** 2D に戻って、戦術アニメの画面を開く */
  onMake: () => void;
}

export default function Board3D({ wide, onMake }: Board3DProps) {
  const board = useBoard();
  const { slots, opponents, moves } = board.state;
  const canEdit = board.auth.role === "coach";
  // キック調整は、戦術ボードでは開かない（いま見えている場面だけを使う）
  const kick = useKick();
  const dims = boardDims(board.state);
  const scene = useMemo(() => sceneOfBoard(board.state, dims), [board.state, dims]);
  const view = useOpenCamera((id) => chasesBall(scene, id), dims);
  const startOf = useRef<((step: number) => number) | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [celebration, setCelebration] = useCelebration();
  const [scored, setScored] = useState(false);

  const nobody = !opponents?.length && slots.every((s) => s.pid == null);
  const none = nobody ? "選手を配置すると、3D に出ます" : canEdit ? "動きを描くと、3D で再生できます" : "まだ動きがありません";
  return (
    <>
      <div className="spstage">
        <SetPiece3D
          preset={view.preset}
          resetNonce={view.resetNonce}
          onReset={view.reset}
          follow={view.follow}
          close={view.close}
          celebration={celebration}
          onGoal={setScored}
          kick={kick}
          kicker={null}
          startOf={startOf}
          helpOpen={helpOpen && !wide}
          onCloseHelp={() => setHelpOpen(false)}
        />
      </div>
      <Strip3D at={kick.step} startOf={startOf} names={moves.length ? Array.from({ length: board.stepCount }, (_, i) => `場面${i + 1}`) : []} none={none}>
        {!moves.length && !nobody && canEdit && (
          <button type="button" className="st-btn ghost" onClick={onMake}>
            アニメを作る
          </button>
        )}
      </Strip3D>
      <div className="sppanel p-view3d">
        <ViewPanel
          clock={board}
          presets={OPEN_PLAY_CAMERAS}
          preset={view.preset}
          onPreset={view.pick}
          follow={view.follow}
          onFollow={view.toggleFollow}
          helpOpen={helpOpen}
          onHelp={() => setHelpOpen(!helpOpen)}
          canEdit={canEdit}
          wide={wide}
          tools={scored && <CheerButton on={celebration} onClick={() => setCelebration(!celebration)} />}
        />
      </div>
    </>
  );
}
