"use client";

/** 3D の見方（specs/setpiece-touch.md §3-4）。PC は右の列にいつも出し、スマホは「操作方法」を押した時だけ重ねる */

type Row = readonly [how: string, what: string];

const PLACE = "置き直す";
const TOUCH: Row[] = [
  ["1本指で動かす", "回す"],
  ["2本指で動かす", "横へ動かす"],
  ["2本指を広げる・縮める", "近づく・離れる"],
  ["選手・ボールを引っぱる", PLACE],
];
const MOUSE: Row[] = [
  ["ドラッグ", "回す"],
  ["右ボタンでドラッグ", "横へ動かす"],
  ["ホイール", "近づく・離れる"],
  ["選手・ボールをドラッグ", PLACE],
  ["選手・ボールをダブルクリック", "真ん中に見る"],
];
const PAD: Row[] = [
  ["2本指で動かす", "横へ動かす"],
  ["ピンチ", "近づく・離れる"],
];
const KEYS: Row[] = [
  ["W A S D・矢印", "前後左右へ動く"],
  ["Q・E", "下・上へ動く"],
  ["Shift", "速く動く"],
  ["R", "視点を戻す"],
  ["F", "選んだ選手・ボールを真ん中に"],
];

function Rows({ title, rows }: { title?: string; rows: Row[] }) {
  return (
    <>
      {title && <p className="splead">{title}</p>}
      <dl className="sp3dkeys">
        {rows.map(([how, what]) => (
          <div key={how}>
            <dt>{how}</dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export default function Sp3dHelp({ canEdit }: { canEdit: boolean }) {
  const touch = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  const allowed = (rows: Row[]) => (canEdit ? rows : rows.filter((r) => r[1] !== PLACE));
  if (touch) return <Rows rows={allowed(TOUCH)} />;
  return (
    <>
      <Rows title="マウス" rows={allowed(MOUSE)} />
      <Rows title="トラックパッド" rows={PAD} />
      <Rows title="キーボード" rows={KEYS} />
    </>
  );
}
