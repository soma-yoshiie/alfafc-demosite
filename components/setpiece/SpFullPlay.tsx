"use client";

import { useBoard } from "../BoardProvider";
import PenControls from "../PenControls";
import { IconPause, IconPen, IconPlay, IconRotate, IconRoute } from "../icons";
import type { SpFlow } from "./useSpFlow";

/** 全画面の再生。見せるための画面なので、置くのは再生・最初から・ペン・線の表示だけ（3D には、ペンと線の表示は無い） */
export default function SpFullPlay({ flow, view3d }: { flow: SpFlow; view3d: boolean }) {
  const board = useBoard();
  if (!board.fullplay) return null;
  const close = () => {
    flow.settle();
    board.setPenMode(false);
    board.exitFullplay();
  };
  return (
    <div className="fpover on">
      <div className="fptop">
        <button type="button" className="fpback" onClick={close}>
          ‹ 戻る
        </button>
      </div>
      <div className="fpbottom">
        {board.penMode && (
          <div className="fppen">
            <PenControls />
          </div>
        )}
        <div className="fpctrl">
          {!view3d && (
            <div className="fpgroup">
              <button type="button" className={`fpbtn fpsmall${board.penMode ? " act" : ""}`} aria-label="ペン" aria-pressed={board.penMode} onClick={() => board.setPenMode(!board.penMode)}>
                <IconPen />
              </button>
              <button type="button" className={`fpbtn fpsmall${board.showPaths ? " act" : ""}`} aria-label="線を見せる" aria-pressed={board.showPaths} onClick={() => board.setShowPaths(!board.showPaths)}>
                <IconRoute />
              </button>
            </div>
          )}
          <div className="fpgroup">
            <button type="button" className="fpbtn fpsmall" aria-label="最初から" onClick={flow.playAll}>
              <IconRotate />
            </button>
            <button type="button" className="fpbtn fplay" onClick={flow.toggle}>
              {board.isPlaying ? <IconPause /> : <IconPlay />}
              {board.isPlaying ? "停止" : "再生"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
