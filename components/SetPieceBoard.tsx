"use client";

/**
 * セットプレーデザイン（specs/setpiece-touch.md）。
 * 上から「配置｜動き｜描く｜3D」の切り替え・ピッチ・流れの帯・段ごとの操作。スマホも PC も同じ部品を、
 * CSS の並べ方だけ変えて出す（PC は右の列に、切り替えと操作）。
 */
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useBoard } from "./BoardProvider";
import type { SheetType } from "./BoardProvider";
import Header from "./Header";
import { SaveBody, ShareBody } from "./SheetManager";
import { Sheet } from "./team/Sheet";
import SpField from "./setpiece/SpField";
import SpFullPlay from "./setpiece/SpFullPlay";
import SpStrip from "./setpiece/SpStrip";
import { DrawPanel, LayoutPanel, MovePanel, useDrawTools, ViewPanel, WordsBox } from "./setpiece/SpPanels";
import { useCelebration } from "./setpiece/useCelebration";
import { useKick } from "./setpiece/useKick";
import { useSpFlow, type Stage } from "./setpiece/useSpFlow";
import { IconChat, IconExpand } from "./icons";
import type { CameraPresetId } from "@/lib/setPiece3d";
import { toLayoutKind, type PlacingRequest } from "@/lib/setPieceLayouts";
import type { Point, SetPieceMeta } from "@/lib/types";

/** 3D 表示。three.js を含む重い部品なので、「3D」を押したときに初めて読み込む（ほかの画面のバンドルにも混ざらない） */
const SetPiece3D = dynamic(() => import("./SetPiece3D"), {
  ssr: false,
  loading: () => (
    <div className="pitchwrap sp3dwrap">
      <div className="pitch sp3dpitch sp3dloading">3Dビューを読み込み中…</div>
    </div>
  ),
});

/** PC(min-width:1024px)判定。TacticsBoard.tsx usePc() と同じ値・同じ手法 */
const PC_MQ = "(min-width: 1024px)";
function usePc(): boolean {
  const [pc, setPc] = useState<boolean>(() => typeof window !== "undefined" && window.matchMedia(PC_MQ).matches);
  useEffect(() => {
    const mql = window.matchMedia(PC_MQ);
    const onChange = () => setPc(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return pc;
}

/** PC で、中央のダイアログの代わりに右の列に出す物（SheetManager.tsx の SETPIECE_PANEL_TYPES と対応） */
type SpPanelType = "save" | "share";
const isSpPanelType = (t: SheetType): t is SpPanelType => t === "save" || t === "share";
const SP_PANEL_TITLE: Record<SpPanelType, string> = { save: "セットプレーを保存・送信", share: "共有・出力" };

function SpPanelHost({ type }: { type: SpPanelType }) {
  const board = useBoard();
  return (
    <div className="bpanel">
      <div className="bpanelhead">
        <button type="button" className="bpanelback" onClick={board.closeSheet}>
          ‹ 戻る
        </button>
        <div className="bpaneltitle">{SP_PANEL_TITLE[type]}</div>
      </div>
      <div className="bpanelbody">{type === "save" ? <SaveBody /> : <ShareBody />}</div>
    </div>
  );
}

/** 共有リンクで届いたセットプレーの読み込み確認（TacticsBoard.tsx の ImportBanner と同じ形）。
 * 通常の戦術の共有は、TacticsBoard 側のバナーが扱う */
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

const STAGES: { id: Stage; label: string }[] = [
  { id: "layout", label: "配置" },
  { id: "move", label: "動き" },
  { id: "draw", label: "描く" },
  { id: "view3d", label: "3D" },
];

export default function SetPieceBoard() {
  const board = useBoard();
  const st = board.state;
  const pc = usePc();
  // 直せるのはスタッフだけ（選手は、見ることと再生だけ）
  const canEdit = board.auth.role === "coach";
  const opening = (): Stage => (st.moves.length || !canEdit ? "move" : "layout");
  const [stage, setStage] = useState<Stage>(opening);
  const [placing, setPlacing] = useState<PlacingRequest | null>(null);
  // 3D のキック調整と、見方の重ね表示（スマホ）。段を替えたら閉じる
  const kick = useKick();
  const [helpOpen, setHelpOpen] = useState(false);
  const closeView = () => {
    kick.close();
    setHelpOpen(false);
  };
  // 別の文書に替わったら、その文書に合う段で開く
  const [doc, setDoc] = useState(board.spDocSeq);
  if (doc !== board.spDocSeq) {
    setDoc(board.spDocSeq);
    setStage(opening());
    setPlacing(null);
    closeView();
  }

  const carry = useRef<Point>({ x: 0, y: 0 });
  const flow = useSpFlow(stage, carry);
  const [moveMode, setMoveMode] = useState<"both" | "own" | "opp">("both");
  // 見る範囲の「全体」を押した、そのセットプレー（位置を選び直したら、また選ぶ）
  const [whole, setWhole] = useState<SetPieceMeta | null | undefined>(null);
  const [tool, setTool] = useState<"pen" | "shape">("pen");
  useDrawTools(stage === "draw" && !board.fullplay, tool);
  const [words, setWords] = useState(false);

  const go = (to: Stage) => {
    if (to === stage) return;
    flow.settle();
    flow.setSel(null);
    setPlacing(null);
    setWords(false);
    closeView();
    setStage(to);
  };

  // ---- 位置を選ぶ（FK・スローインの種類を選んだ時、選び直す時、新しく作る時） ----
  const startPlacing = (req: PlacingRequest) => {
    go("layout");
    setPlacing(req);
  };
  const place = (origin: Point) => {
    if (!placing) return;
    const input = { kind: placing.kind, side: placing.side, format: placing.format, origin };
    if (placing.action === "new") board.newSetPiece(input);
    else board.applySetPieceLayout(input);
    setPlacing(null);
  };
  const kind = toLayoutKind(st.setPiece?.kind);
  const replace =
    kind === "fk" || kind === "throwin"
      ? () => startPlacing({ kind, side: st.setPiece?.side ?? "attack", format: st.setPiece?.format ?? 8, action: "apply" })
      : null;

  // ---- 3D の視点。同じ視点をもう一度押しても合わせ直すように、押すたびに数を進める ----
  const [preset, setPreset] = useState<CameraPresetId>("overhead");
  const [resetNonce, setResetNonce] = useState(0);
  const pickPreset = (id: CameraPresetId) => {
    setPreset(id);
    setResetNonce((v) => v + 1);
  };
  const [follow, setFollow] = useState(false);
  const [celebration, setCelebration] = useCelebration();
  const [scored, setScored] = useState(false);

  const playFull = () => {
    if (!flow.n) return board.toast("先に、ピッチの上で動きを描いてください");
    if (stage !== "view3d") go("move");
    closeView();
    board.enterFullplay();
    flow.playAll();
  };
  const openWords = () => {
    go("move");
    setWords(true);
  };

  const sheet = board.sheet.type;
  // キーボード：Delete で選んでいる線を消す、⌘Z（Ctrl+Z）で 1 つ戻す（描き込みの Delete は BoardProvider が扱う）
  const onKey = (e: KeyboardEvent) => {
    const at = document.activeElement as HTMLElement | null;
    if (!canEdit || placing || sheet || board.fullplay || (at && (at.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)))) return;
    if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (flow.canUndo) flow.undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && stage === "move" && flow.sel) {
      e.preventDefault();
      flow.erase(flow.sel);
    }
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const key = (e: KeyboardEvent) => keyRef.current(e);
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  const side = pc && isSpPanelType(sheet) ? sheet : null;
  const stages = canEdit ? STAGES : STAGES.filter((s) => s.id === "move" || s.id === "view3d");
  return (
    <div className={`app spapp${board.fullplay ? " fullplay" : ""}`}>
      {pc && board.pendingImport?.setPiece != null && <ImportBanner />}
      <Header onStartPlacing={startPlacing} onWords={openWords} onFullPlay={playFull} />
      <div className={`spbody${side ? " side" : ""}`}>
        <div className="spstages" role="group" aria-label="作る段">
          {stages.map((s) => (
            <button key={s.id} type="button" className={`mseg-item${stage === s.id ? " on" : ""}`} aria-pressed={stage === s.id} onClick={() => go(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="spstage">
          {stage === "view3d" ? (
            <SetPiece3D preset={preset} resetNonce={resetNonce} onReset={() => pickPreset("overhead")} follow={follow} celebration={celebration} onGoal={setScored} kick={kick} kicker={flow.w.poses[kick.step]?.holder ?? null} helpOpen={helpOpen && !pc} onCloseHelp={() => setHelpOpen(false)} />
          ) : (
            <SpField flow={flow} carry={carry} stage={stage} canEdit={canEdit} moveMode={moveMode} whole={whole === st.setPiece} onWhole={() => setWhole(st.setPiece)} placing={placing} onPlace={place} />
          )}
        </div>
        <SpStrip flow={flow} kick={kick} stage={stage} canEdit={canEdit} placing={placing} onCancelPlacing={() => setPlacing(null)} onReplace={replace} />
        <div className={`sppanel p-${stage}`}>
          {stage === "layout" && <LayoutPanel moveMode={moveMode} onMoveMode={setMoveMode} placing={placing} onStartPlacing={startPlacing} onNext={() => go("move")} />}
          {stage === "move" && <MovePanel flow={flow} canEdit={canEdit} wide={pc} />}
          {stage === "draw" && <DrawPanel tool={tool} onTool={setTool} onClose={() => go("move")} />}
          {stage === "view3d" && (
            <ViewPanel
              flow={flow}
              kick={kick}
              preset={preset}
              onPreset={pickPreset}
              follow={follow}
              onFollow={() => setFollow(!follow)}
              celebration={scored ? celebration : null}
              onCelebration={() => setCelebration(!celebration)}
              helpOpen={helpOpen}
              onHelp={() => setHelpOpen(!helpOpen)}
              canEdit={canEdit}
              wide={pc}
            />
          )}
          {pc && stage === "move" && canEdit && (
            <div className="spmore">
              {words ? (
                <WordsBox flow={flow} onDone={() => setWords(false)} />
              ) : (
                <button type="button" className="sptool" onClick={() => setWords(true)}>
                  <IconChat />
                  文章で作る
                </button>
              )}
              <button type="button" className="sptool" onClick={playFull}>
                <IconExpand />
                全画面で再生
              </button>
            </div>
          )}
        </div>
        {side && <SpPanelHost type={side} />}
      </div>
      {!pc && (
        <Sheet open={words} onClose={() => setWords(false)}>
          <h2>文章で作る</h2>
          <WordsBox flow={flow} onDone={() => setWords(false)} />
        </Sheet>
      )}
      <SpFullPlay flow={flow} view3d={stage === "view3d"} />
    </div>
  );
}
