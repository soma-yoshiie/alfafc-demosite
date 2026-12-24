"use client";

import { useEffect, useRef, useState } from "react";
import type React from "react";
import dynamic from "next/dynamic";
import { useBoard } from "./BoardProvider";
import type { SheetType } from "./BoardProvider";
import Header from "./Header";
import SetPieceBar from "./SetPieceBar";
import Pitch from "./Pitch";
import AnimationStudio from "./AnimationStudio";
import FullPlayOverlay from "./FullPlayOverlay";
import { SaveBody, ShareBody } from "./SheetManager";
import { CAMERA_PRESET_LABEL, CAMERA_PRESET_ORDER, type CameraPresetId } from "@/lib/setPiece3d";
import type { PlacingRequest } from "@/lib/setPieceLayouts";
import type { PitchViewMode, Point } from "@/lib/types";

/**
 * セットプレー3Dビューア本体。three.js/@react-three一式を直接importする重いコンポーネントのため
 * next/dynamic({ssr:false})で遅延ロードする＝import()はユーザーが実際に3D表示を選んで
 * このコンポーネントが初めてレンダーされる瞬間まで発火しない（他画面のバンドルにも混ざらない）。
 * output:"export"（next.config.mjs）の静的書き出しとも、クライアント専用コンポーネントとして
 * 素直に両立する（ssr:false はビルド時にこのチャンクのSSR/プリレンダーを行わないだけで、
 * 静的HTML出力自体は妨げない）。
 */
const SetPiece3D = dynamic(() => import("./SetPiece3D"), {
  ssr: false,
  loading: () => (
    <div className="pitchwrap sp3dwrap">
      <div className="pitch sp3dpitch sp3dloading">3Dビューを読み込み中…</div>
    </div>
  ),
});

/** 操作方法ヘルプパネルの開閉状態を記憶するsessionStorageキー（10項）。タブを閉じるまでの
 * 間だけ記憶する簡易な永続化で、複雑な仕組みは持たない（仕様どおり）。 */
const SP3D_HELP_KEY = "alfa_sp3d_help_open";

/** sessionStorageからヘルプパネルの開閉状態を読む。プライベートブラウズ等でstorageが
 * 使えない環境でも表示切替自体は機能するよう、読み書き失敗は無視する（既定は閉）。 */
function readStoredHelpOpen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(SP3D_HELP_KEY) === "1";
  } catch {
    return false;
  }
}
function writeStoredHelpOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SP3D_HELP_KEY, open ? "1" : "0");
  } catch {
    /* 無視（保存できなくても表示切替自体は機能する） */
  }
}

/** PC(min-width:1024px)判定のブレークポイント。TacticsBoard.tsx usePc() と同じ値・同じ手法 */
const PC_MQ = "(min-width: 1024px)";

/** PC幅かどうかを追跡するフック（TacticsBoard.tsx usePc() と同じ手法） */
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

/**
 * PCのセットプレー画面で中央ダイアログの代わりに右カラム(.boardside)のパネルに出す種別。
 * TacticsBoard.tsx の BoardPanelType と同形だが、セットプレーでは選手配置・枠メニュー・
 * フォーメーション変更は不要なため save/share のみに絞る
 * （SheetManager.tsx の SETPIECE_PANEL_TYPES と対応させること）。
 */
type SpPanelType = "save" | "share";

function isSpPanelType(t: SheetType): t is SpPanelType {
  return t === "save" || t === "share";
}

const SP_PANEL_TITLE: Record<SpPanelType, string> = {
  save: "セットプレーを保存・送信",
  share: "共有・出力",
};

/** .boardside の通常内容(アニメStudio)の代わりに出すパネル。中身はモバイルのシートと共通の
 * SheetManager.tsx の *Body をそのまま使う（TacticsBoard.tsx の BoardPanelHost と同じ考え方） */
function SpPanelHost({ type }: { type: SpPanelType }) {
  const board = useBoard();
  const body: React.ReactNode = type === "save" ? <SaveBody /> : <ShareBody />;
  return (
    <div className="bpanel">
      <div className="bpanelhead">
        <button type="button" className="bpanelback" onClick={board.closeSheet}>
          ‹ 戻る
        </button>
        <div className="bpaneltitle">{SP_PANEL_TITLE[type]}</div>
      </div>
      <div className="bpanelbody">{body}</div>
    </div>
  );
}

/** 共有リンクで届いたセットプレーの読み込み確認。TacticsBoard.tsx の ImportBanner と同じ
 * .bimport 文法（画面上部の1行バナー）をそのまま踏襲する。setPiece メタが無いスナップショット
 * （＝通常の戦術の共有）はここでは扱わない（TacticsBoard側のバナーが対象）*/
function ImportBanner() {
  const board = useBoard();
  const snap = board.pendingImport;
  if (!snap || !snap.setPiece) return null;
  return (
    <div className="bimport">
      <span className="bimporttext">
        共有されたセットプレーが届いています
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

/**
 * 3D表示中に SetPieceBar の代わりに出すカメラプリセットバー（Canvas外のReact UI）。
 * 見た目は SetPieceBar 下段(.spbar-presets)と同じ .fbar/.chip/.fmini 語彙をそのまま使う。
 * 視点のボタンは、いま選んでいるものをもう一度押しても、いまの盤面で視点を合わせ直す（手で回したあと・
 * ボールを動かしたあと。同じ値の state では何も起きないので、押すたびに SetPiece3D 側の resetNonce を進める）。
 * 「リセット」は俯瞰45°のボタンと同じ。
 */
function CameraBar({
  preset,
  onPreset,
  onExit3D,
  onReset,
  helpOpen,
  onToggleHelp,
}: {
  preset: CameraPresetId;
  onPreset: (id: CameraPresetId) => void;
  onExit3D: () => void;
  onReset: () => void;
  helpOpen: boolean;
  onToggleHelp: () => void;
}) {
  return (
    <div className="fbar spbar-presets sp3dbar">
      {CAMERA_PRESET_ORDER.map((id) => (
        <button
          key={id}
          type="button"
          className={`chip${preset === id ? " on" : ""}`}
          onClick={() => onPreset(id)}
        >
          {CAMERA_PRESET_LABEL[id]}
        </button>
      ))}
      <button
        type="button"
        className="fmini"
        title="視点をリセット（操作: ドラッグ=回転 / 右ドラッグ・2本指=移動 / ピンチ・ホイール=ズーム）"
        onClick={onReset}
      >
        <span>リセット</span>
      </button>
      <button type="button" className="fmini" onClick={onExit3D}>
        <span>2Dに戻る</span>
      </button>
      <button
        type="button"
        className={`fmini${helpOpen ? " on" : ""}`}
        title="操作方法（マウス/トラックパッド/キーボード）"
        onClick={onToggleHelp}
      >
        <span>操作方法 ?</span>
      </button>
    </div>
  );
}

export default function SetPieceBoard() {
  const board = useBoard();
  const pc = usePc();
  const sheetType = board.sheet.type;
  const spPanelType = pc && isSpPanelType(sheetType) ? sheetType : null;
  const showImportBanner = pc && board.pendingImport?.setPiece != null;
  // 2D/3D表示切替。コンポーネントローカルstate（既定=2D）。同じ文書(BoardState)の
  // 切替ビューにすぎず、盤面データ(playState/spState)そのものは変えない
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [preset, setPreset] = useState<CameraPresetId>("overhead");
  // 視点のボタンを押すたびに増える値。選んでいる視点と同じボタンでも、SetPiece3D 側に
  // 視点を合わせ直させるためのトリガー（CameraBar/CameraController参照）。
  const [resetNonce, setResetNonce] = useState(0);
  const handlePreset = (id: CameraPresetId) => {
    setPreset(id);
    setResetNonce((n) => n + 1);
  };
  const handleResetCamera = () => handlePreset("overhead");
  // 操作方法ヘルプパネルの開閉。sessionStorageへ記憶する（タブを閉じるまでの簡易な永続化）。
  const [helpOpen, setHelpOpenState] = useState<boolean>(() => readStoredHelpOpen());
  const setHelpOpen = (open: boolean) => {
    setHelpOpenState(open);
    writeStoredHelpOpen(open);
  };
  // 「動かす」3択（両方｜味方だけ｜相手だけ。setpiece-redesign §2）。旧lockOwn/lockOppの
  // 2状態を1つのmodeへ統合。「相手だけ」＝味方を固定（sp-lock-own）、「味方だけ」＝相手を
  // 固定（sp-lock-opp）。CSSクラス経由でpointer-eventsを遮断する実体は従来どおり
  const [moveMode, setMoveMode] = useState<"both" | "own" | "opp">("both");
  // 位置を選ぶモード（setpiece-redesign §3-1）。「FK/スローインを選ぶ」「位置を選び直す」
  // 「（FK/スローインの状態で）新規作成」のいずれからも同じ経路で入る。actionは
  // 位置が決まった後にnewSetPiece（新規文書）かapplySetPieceLayout（現文書へ適用）の
  // どちらを呼ぶかを覚えておくためのもの
  const [placing, setPlacing] = useState<PlacingRequest | null>(null);
  // レビュー指摘(1回目・critical/major): 「やめる」でキャンセルしたときに、位置を選ぶ
  // モードへ入る直前の表示範囲へ戻すための退避（startPlacingがfullへ強制するため）
  const prevViewRef = useRef<PitchViewMode | null>(null);
  const startPlacing = (req: PlacingRequest) => {
    // 位置を選ぶのは 2D のピッチの上（3D を見ているときは戻る）
    setView("2d");
    // ペン・図形が開いたままだとピッチのタップを奪い合うため、位置を選ぶモードに入る際は閉じる
    board.setPenMode(false);
    board.setShapesOpen(false);
    prevViewRef.current = board.state.pitchView ?? null;
    // ピッチを全体表示にする（ズーム中だとタップできる範囲が狭まってしまうため＝§3-1）
    board.setPitchView("full");
    setPlacing(req);
  };
  const cancelPlacing = () => {
    setPlacing(null);
    // レビュー指摘(1回目): 以前はここでsetPlacing(null)しかしておらず、startPlacingが
    // 強制した「全体」表示が戻らないままだった
    const prevView = prevViewRef.current;
    prevViewRef.current = null;
    if (prevView) board.setPitchView(prevView);
  };
  const handlePlaceOrigin = (origin: Point) => {
    if (!placing) return;
    const input = { kind: placing.kind, side: placing.side, format: placing.format, origin };
    if (placing.action === "new") board.newSetPiece(input);
    else board.applySetPieceLayout(input);
    setPlacing(null);
    // 位置が決まったら「ボールの軌道」グループを開く（setpiece-redesign §3-1）。既定の軌道の
    // 自動生成自体は「軌道グループが開いていてまだmoveが無いとき」の条件としてDeliveryLayer
    // 側に寄せた（レビュー指摘(2回目・minor)：位置決め経路に限定すると、CK・旧文書・保存済み
    // 文書を開いた直後など、位置決めを経ない開き方では既定の軌道が作られなかったため）
    board.setSpTrajOpen(true);
  };
  const cls = [
    "app",
    "spapp",
    board.mode === "anim" ? "anim" : "",
    board.fullplay ? "fullplay" : "",
    board.mode === "anim" && !board.showPaths ? "nopaths" : "",
    moveMode === "opp" ? "sp-lock-own" : "",
    moveMode === "own" ? "sp-lock-opp" : "",
    placing ? "sp-placing" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={cls}>
      {showImportBanner && <ImportBanner />}
      <Header onStartPlacing={startPlacing} />
      {view === "2d" ? (
        <SetPieceBar
          onEnter3D={() => setView("3d")}
          moveMode={moveMode}
          onSetMoveMode={setMoveMode}
          onStartPlacing={startPlacing}
          placing={placing}
        />
      ) : (
        <CameraBar
          preset={preset}
          onPreset={handlePreset}
          onExit3D={() => setView("2d")}
          onReset={handleResetCamera}
          helpOpen={helpOpen}
          onToggleHelp={() => setHelpOpen(!helpOpen)}
        />
      )}
      <div className="scroll">
        {view === "2d" ? (
          <Pitch
            placingKind={placing?.kind ?? null}
            onPlaceOrigin={handlePlaceOrigin}
            onCancelPlacing={cancelPlacing}
          />
        ) : (
          <SetPiece3D
            preset={preset}
            onPreset={handlePreset}
            resetNonce={resetNonce}
            onReset={handleResetCamera}
            helpOpen={helpOpen}
            onCloseHelp={() => setHelpOpen(false)}
          />
        )}
        <div className="boardside">
          {spPanelType ? <SpPanelHost type={spPanelType} /> : <AnimationStudio />}
        </div>
      </div>
      <FullPlayOverlay />
    </div>
  );
}
