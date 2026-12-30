"use client";

import { useBoard } from "./BoardProvider";
import PenControls from "./PenControls";
import ShapesBar from "./ShapesBar";
import View3DButton from "./View3DButton";
import {
  IconFilm,
  IconGhost,
  IconHalfPitch,
  IconPen,
  IconPlusSquare,
  IconRotate,
  IconRoute,
  IconShapes,
} from "./icons";

type BoardCtx = ReturnType<typeof useBoard>;

/** 道具列（PC）とヘッダーの「…」（スマホ）が同じ処理を呼ぶための共通関数（ui-fix-2026-11-06 §5-2） */
export function boardToolActions(board: BoardCtx, view3d: boolean) {
  return {
    newPlay: () => board.newPlay(),
    align: () => {
      board.resetPositions();
      board.toast("フォーメーション位置を整列しました");
    },
    addOpponent: () => {
      const count = (board.state.opponents ?? []).length;
      board.addOpponent();
      if (count === 0)
        board.toast(view3d ? "相手を配置しました（ドラッグで移動）" : "相手トークンを配置しました（ドラッグで移動・押して編集）");
    },
    toggleHalf: () => {
      const next = board.state.pitchView === "half" ? "full" : "half";
      board.setPitchView(next);
      board.toast(next === "half" ? "ハーフコート表示" : "フルコート表示");
    },
    toggleRoute: () => board.setShowPaths(!board.showPaths),
    toggleDrawings: () => {
      const next = !board.showDrawings;
      board.setShowDrawings(next);
      if (!next) {
        // 非表示にした描き込みが選択状態のまま残らないようにする
        board.setSelShape(null);
        board.setSelStroke(null);
      }
    },
    toggleGhost: () => board.setShowGhost(!board.showGhost),
  };
}

export function useBoardTools(view3d: boolean) {
  const board = useBoard();
  return boardToolActions(board, view3d);
}

export default function FormationBar({ view3d, onToggle3d }: { view3d: boolean; onToggle3d: () => void }) {
  const board = useBoard();
  const act = boardToolActions(board, view3d);
  const to3d = <View3DButton on={view3d} onClick={onToggle3d} />;
  // 編集系コントロールはスタッフのみ（選手は共有戦術の閲覧と、3D だけ）
  if (board.auth.role !== "coach") return <div className="fbar">{to3d}</div>;
  const isAnim = board.mode === "anim";

  // ペン・図形・ハーフは編集/アニメ両モードで共通のボタン
  const penBtn = (
    <button
      className={`fmini pen${board.penMode ? " on" : ""}`}
      title="ペンでピッチに描き込む"
      onClick={() => board.setPenMode(!board.penMode)}
    >
      <IconPen />
      <span>ペン</span>
    </button>
  );
  const shapesBtn = (
    <button
      className={`fmini shapes${board.shapesOpen ? " on" : ""}`}
      title="図形をピッチに配置"
      onClick={() => board.setShapesOpen(!board.shapesOpen)}
    >
      <IconShapes />
      <span>図形</span>
    </button>
  );
  const halfBtn = (
    <button
      className={`fmini half${board.state.pitchView === "half" ? " on" : ""}`}
      title="敵陣ハーフを拡大表示"
      onClick={act.toggleHalf}
    >
      <IconHalfPitch />
      <span>ハーフ</span>
    </button>
  );

  return (
    <>
      <div className="fbar">
        {isAnim ? (
          <>
            {!view3d && (
              <>
                {penBtn}
                {shapesBtn}
                {halfBtn}
              </>
            )}
            <button
              className={`fmini${board.showPaths ? " on" : ""}`}
              title="ルート矢印の表示/非表示"
              onClick={act.toggleRoute}
            >
              <IconRoute />
              <span>ルート表示</span>
            </button>
            {!view3d && (
              <>
                <button
                  className={`fmini${board.showDrawings ? " on" : ""}`}
                  title="ペン・図形の描き込みの表示/非表示"
                  onClick={act.toggleDrawings}
                >
                  <IconShapes />
                  <span>描き込み</span>
                </button>
                <button
                  className={`fmini${board.showGhost ? " on" : ""}`}
                  title="残像（前の場面の開始位置）の表示/非表示"
                  onClick={act.toggleGhost}
                >
                  <IconGhost />
                  <span>残像</span>
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <button
              className="formbtn"
              aria-label="フォーメーション変更"
              onClick={() => board.openSheet({ type: "formation" })}
            >
              <span className="fb-label">フォーメーション変更</span>
              <span className="fb-cur">{board.state.formation}</span>
              <span className="fb-caret">▾</span>
            </button>
            <button
              className="fmini"
              title="新しい戦術を作成"
              onClick={() => {
                if (view3d) onToggle3d(); // 新しい盤面には、まだだれもいない
                act.newPlay();
              }}
            >
              <IconPlusSquare />
              <span>新規</span>
            </button>
            <button
              className="fmini"
              title="フォーメーション位置を整列"
              onClick={act.align}
            >
              <IconRotate />
              <span>整列</span>
            </button>
            <button
              className="fmini opp"
              title="相手チームのトークンを配置"
              onClick={act.addOpponent}
            >
              <span className="oppdot" />
              <span>＋相手</span>
            </button>
            {!view3d && (
              <>
                {penBtn}
                {shapesBtn}
                {halfBtn}
                <button
                  className="fmini"
                  title="アニメーションを作成"
                  onClick={board.openStudio}
                >
                  <IconFilm />
                  <span>アニメ</span>
                </button>
              </>
            )}
          </>
        )}
        {to3d}
      </div>
      {board.penMode && (
        <div className="fbarpen">
          <PenControls />
        </div>
      )}
      {board.shapesOpen && (
        <div className="fbarshapes">
          <ShapesBar />
        </div>
      )}
    </>
  );
}
