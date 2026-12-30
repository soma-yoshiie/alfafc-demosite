"use client";

/** 図を 3D で見る・図に戻る（specs/board-drill-3d.md §2・§3）。戦術ボードの道具の列と、練習メニューの場面の列の、右の端に置く */
export default function View3DButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`fmini to3d${on ? " on" : ""}`} onClick={onClick}>
      {on ? "2D に戻る" : "3D"}
    </button>
  );
}
