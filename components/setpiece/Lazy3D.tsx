"use client";

import dynamic from "next/dynamic";

/** 盤面の 3D（セットプレーデザインと戦術ボード）。three.js を含む重い部品なので、3D にしたときに初めて読み込む（ほかの画面のバンドルにも混ざらない） */
const Lazy3D = dynamic(() => import("../SetPiece3D"), {
  ssr: false,
  loading: () => (
    <div className="pitchwrap sp3dwrap">
      <div className="pitch sp3dpitch sp3dloading">3Dビューを読み込み中…</div>
    </div>
  ),
});
export default Lazy3D;
