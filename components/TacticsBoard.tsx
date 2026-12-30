"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import { useBoard } from "./BoardProvider";
import type { SheetType } from "./BoardProvider";
import Header from "./Header";
import FormationBar from "./FormationBar";
import Board3D from "./Board3D";
import Pitch from "./Pitch";
import StatBar from "./StatBar";
import Bench from "./Bench";
import AnimationStudio from "./AnimationStudio";
import FullPlayOverlay from "./FullPlayOverlay";
import Guard3D, { NoViewer } from "./setpiece/Guard3D";
import {
  AssignBody,
  SlotMenuBody,
  OppMenuBody,
  FormationBody,
  SaveBody,
  ShareBody,
} from "./SheetManager";

/** PC(min-width:1024px)判定のブレークポイント。TeamHub.tsx usePc() と同じ値・同じ手法 */
const PC_MQ = "(min-width: 1024px)";

/** PC幅かどうかを追跡するフック（TeamHub.tsx usePc() と同じ手法） */
function usePc(): boolean {
  const [pc, setPc] = useState<boolean>(
    () => typeof window !== "undefined" && window.matchMedia(PC_MQ).matches
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia(PC_MQ);
    const onChange = () => setPc(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return pc;
}

/** PCの戦術ボードで中央ダイアログの代わりに右カラム(.boardside)のパネルに出す種別 */
type BoardPanelType = "assign" | "slotMenu" | "oppMenu" | "formation" | "save" | "share";

function isBoardPanelType(t: SheetType): t is BoardPanelType {
  return (
    t === "assign" ||
    t === "slotMenu" ||
    t === "oppMenu" ||
    t === "formation" ||
    t === "save" ||
    t === "share"
  );
}

const BOARD_PANEL_TITLE: Record<BoardPanelType, string> = {
  assign: "選手を配置",
  slotMenu: "枠メニュー",
  oppMenu: "相手トークン",
  formation: "フォーメーション",
  save: "戦術を保存・送信",
  share: "共有・出力",
};

/** .boardside の通常内容(スタジオ等)の代わりに出すパネル。見た目の器のみ差し替え、
 * シートの状態(board.sheet)自体は SheetManager と共通のまま */
function BoardPanelHost({ type }: { type: BoardPanelType }) {
  const board = useBoard();
  const { sheet } = board;
  let body: React.ReactNode = null;
  switch (type) {
    case "assign":
      body = <AssignBody slot={sheet.slot!} />;
      break;
    case "slotMenu":
      body = <SlotMenuBody slot={sheet.slot!} />;
      break;
    case "oppMenu":
      body = <OppMenuBody index={sheet.opp!} />;
      break;
    case "formation":
      body = <FormationBody />;
      break;
    case "save":
      body = <SaveBody />;
      break;
    case "share":
      body = <ShareBody />;
      break;
  }
  return (
    <div className="bpanel">
      <div className="bpanelhead">
        <button type="button" className="bpanelback" onClick={board.closeSheet}>
          ‹ 戻る
        </button>
        <div className="bpaneltitle">{BOARD_PANEL_TITLE[type]}</div>
      </div>
      <div className="bpanelbody">{body}</div>
    </div>
  );
}

/** 共有リンクで届いた戦術の読み込み確認。PCの戦術ボードでは中央ダイアログではなく
 * 画面上部の1行バナーで出す（確定/破棄の処理自体は SheetManager の ImportSheet と同じ
 * board.applyImport / board.closeSheet を流用）。モバイルは従来どおりシートのまま */
function ImportBanner() {
  const board = useBoard();
  const snap = board.pendingImport;
  if (!snap) return null;
  return (
    <div className="bimport">
      <span className="bimporttext">
        共有された戦術が届いています
        {snap.title ? `「${snap.title}」` : ""}
      </span>
      <div className="bimportbtns">
        <button type="button" className="bimportbtn primary" onClick={board.applyImport}>
          読み込む
        </button>
        <button type="button" className="bimportbtn ghost" onClick={board.discardImport}>
          破棄
        </button>
      </div>
    </div>
  );
}

export default function TacticsBoard() {
  const board = useBoard();
  const pc = usePc();
  const sheetType = board.sheet.type;
  const boardPanelType = pc && isBoardPanelType(sheetType) ? sheetType : null;
  const showImportBanner = pc && board.pendingImport != null;

  /** 3D で見ているか（board-drill-3d §2）。画面を開いたときは、いつも 2D */
  const [view3d, setView3d] = useState(false);
  /** 再生を止めて、始めの形に戻す（戦術アニメでは、見ていた時刻のまま） */
  const rest = () => {
    if (board.mode === "anim") board.stopPlay();
    else board.resetPlay();
  };
  const open3d = () => {
    // 3D に無い道具・選択と、開いているパネルを片付ける
    board.setPenMode(false);
    board.setShapesOpen(false);
    board.setSelStroke(null);
    board.setSelMove(null);
    board.setSelActor(null);
    board.closeSheet();
    rest();
    // 1.5 倍は、3D の速さの欄に無い
    if (board.speed === 1.5) board.setSpeed(1);
    setView3d(true);
  };
  const close3d = () => {
    rest();
    // 0.25 倍は、戦術アニメの速さの欄に無い
    if (board.speed < 0.5) board.setSpeed(0.5);
    setView3d(false);
  };
  // 3D のまま、ほかの画面へ移ったときも、同じ片付けをする
  const leave = useRef(close3d);
  leave.current = view3d ? close3d : () => {};
  useEffect(() => () => leave.current(), []);
  // 戦術アニメに戻ったら、3D で見ていた場面の始まりの形に、丸を置き直す
  const was3d = useRef(false);
  const { mode, viewStep, setActiveStep } = board;
  useLayoutEffect(() => {
    if (was3d.current && !view3d && mode === "anim") setActiveStep(viewStep);
    was3d.current = view3d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view3d]);

  if (view3d)
    return (
      <div className="app boardapp spapp">
        {showImportBanner && <ImportBanner />}
        <Header leave3d={close3d} />
        <FormationBar view3d onToggle3d={close3d} />
        <div className={`spbody${boardPanelType ? " side" : ""}`}>
          <Guard3D
            of={[board.state]}
            fallback={
              <div className="spstage">
                <NoViewer>3D を表示できませんでした。ページを読み込み直すか、「2D に戻る」を押して、図で見てください。</NoViewer>
              </div>
            }
          >
            <Board3D
              wide={pc}
              onMake={() => {
                close3d();
                board.openStudio();
              }}
            />
          </Guard3D>
          {boardPanelType && <BoardPanelHost type={boardPanelType} />}
        </div>
      </div>
    );

  const cls = [
    "app",
    "boardapp",
    board.mode === "anim" ? "anim" : "",
    board.fullplay ? "fullplay" : "",
    board.mode === "anim" && !board.showPaths ? "nopaths" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      {showImportBanner && <ImportBanner />}
      <Header />
      <FormationBar view3d={false} onToggle3d={open3d} />
      <div className="scroll">
        <Pitch />
        <div className="boardside">
          {boardPanelType ? (
            <BoardPanelHost type={boardPanelType} />
          ) : (
            <>
              <StatBar />
              <div className="scrollcue">▾ 下にスクロールでベンチ ▾</div>
              <Bench />
              <AnimationStudio />
            </>
          )}
        </div>
      </div>
      <FullPlayOverlay />
    </div>
  );
}
