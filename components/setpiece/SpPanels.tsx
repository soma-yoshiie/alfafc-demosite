"use client";

/** 段ごとの操作（specs/setpiece-touch.md §3）。スマホはピッチの下、PC は右の列 */
import { useEffect, useState } from "react";
import { useBoard } from "../BoardProvider";
import PenControls from "../PenControls";
import ShapesBar from "../ShapesBar";
import Sp3dHelp from "./Sp3dHelp";
import { IconBook, IconCheer, IconCurvedArrow, IconExpand, IconRotate, IconTarget, IconTrash } from "../icons";
import { CAMERA_PRESET_LABEL, CAMERA_PRESET_ORDER, type CameraPresetId } from "@/lib/setPiece3d";
import { LAYOUT_KIND_ORDER, toLayoutKind, type LayoutKind, type PlacingRequest } from "@/lib/setPieceLayouts";
import { sceneWho, whoName } from "@/lib/sp2d/labels";
import { editBall, editRun, HEIGHTS, heightLabels, PACE, paceId, sceneName, swapKind, type PaceId } from "@/lib/spFlow";
import { addActs } from "@/lib/spWords";
import { sceneClient } from "@/lib/tacticsScene";
import type { Kick } from "./useKick";
import type { SpFlow } from "./useSpFlow";

/** 横に並んだ切り替え */
export function Seg<T extends string | number>({ label, value, items, onPick }: { label: string; value: T | null; items: readonly (readonly [T, string])[]; onPick: (v: T) => void }) {
  return (
    <div className="spseg" role="group" aria-label={label}>
      {items.map(([v, text]) => (
        <button key={v} type="button" className={`mseg-item${value === v ? " on" : ""}`} aria-pressed={value === v} onClick={() => onPick(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

const KINDS: Record<LayoutKind, string> = { ck: "CK", fk: "FK", throwin: "スローイン" };
const OLD_KINDS: Record<string, string> = { gk: "ゴールキック", pk: "PK" };

/** 配置 */
export function LayoutPanel({
  moveMode,
  onMoveMode,
  placing,
  onStartPlacing,
  onNext,
}: {
  moveMode: "both" | "own" | "opp";
  onMoveMode: (m: "both" | "own" | "opp") => void;
  placing: PlacingRequest | null;
  onStartPlacing: (req: PlacingRequest) => void;
  onNext: () => void;
}) {
  const board = useBoard();
  const meta = board.state.setPiece;
  // 位置を選んでいる間は、これから作る物を見せる（やめれば、いまの盤面の値に戻る）
  const kind = placing ? placing.kind : toLayoutKind(meta?.kind);
  const side = placing ? placing.side : meta?.side ?? "attack";
  const format = placing ? placing.format : meta?.format ?? 8;
  const change = (k: LayoutKind | null, s: "attack" | "defense", f: 8 | 11) => {
    // 前のプリセットから作った文書は、同じ値でも作り直せる
    if (!k || (k === kind && s === side && f === format && meta?.presetId == null)) return;
    if (k !== "ck" && (k !== kind || meta?.origin == null || placing)) return onStartPlacing({ kind: k, side: s, format: f, action: placing?.action ?? "apply" });
    // 攻守が変わったら、置く所も反対のゴールの前へ
    const origin = meta?.origin && s !== side ? { x: meta.origin.x, y: 100 - meta.origin.y } : meta?.origin;
    board.applySetPieceLayout({ kind: k, side: s, format: f, origin });
  };
  return (
    <>
      {!kind && meta && <p className="spnote">{OLD_KINDS[meta.kind] ?? "この種別"}：この種別は新しい作り方の対象外です</p>}
      <Seg label="種類" value={kind} items={LAYOUT_KIND_ORDER.map((k) => [k, KINDS[k]] as const)} onPick={(k) => change(k, side, format)} />
      <div className="sprow">
        <Seg label="攻守" value={side} items={[["attack", "攻撃"], ["defense", "守備"]] as const} onPick={(s) => change(kind, s, format)} />
        <Seg label="人数" value={format} items={[[8, "8人"], [11, "11人"]] as const} onPick={(f) => change(kind, side, f)} />
      </div>
      <div className="sprow">
        <span className="splead">動かす</span>
        <Seg label="動かす側" value={moveMode} items={[["both", "両方"], ["own", "味方"], ["opp", "相手"]] as const} onPick={onMoveMode} />
        <button type="button" className="st-btn spnext" onClick={onNext}>
          動きを描く
        </button>
      </div>
    </>
  );
}

const LEGEND: { kind: "pass" | "shot" | "dribble" | "run"; name: string; how: string }[] = [
  { kind: "pass", name: "パス", how: "ボールをドラッグ" },
  { kind: "shot", name: "シュート", how: "ボールをゴールへ" },
  { kind: "dribble", name: "ドリブル", how: "持つ選手をドラッグ" },
  { kind: "run", name: "走る", how: "ほかの選手をドラッグ" },
];

/** 線の見本 */
function LineSample({ kind }: { kind: "pass" | "shot" | "dribble" | "run" }) {
  return (
    <svg viewBox="0 0 34 14" className={`spline ${kind}`} aria-hidden="true">
      <path d={kind === "dribble" ? "M1 7c2-6 4-6 6 0s4 6 6 0 4-6 6 0c1 3 2 4 4 3" : "M1 7H25"} />
      <path className="tip" d="M33 7 24 2.8V11.2Z" />
    </svg>
  );
}

/** 描き方（線の見本つき） */
export function Legend() {
  return (
    <ul className="splegend">
      {LEGEND.map((x) => (
        <li key={x.kind}>
          <LineSample kind={x.kind} />
          <b>{x.name}</b>
          <span>{x.how}</span>
        </li>
      ))}
    </ul>
  );
}

/** 動き */
export function MovePanel({ flow, canEdit, wide }: { flow: SpFlow; canEdit: boolean; wide: boolean }) {
  const board = useBoard();
  const st = board.state;
  const { w, sel, erase, edit } = flow;
  const throwIn = st.setPiece?.kind === "throwin";
  const speed = (
    <div className="sprow">
      <Seg label="再生の速さ" value={board.speed} items={[[0.5, "0.5倍"], [1, "1倍"], [2, "2倍"]] as const} onPick={board.setSpeed} />
      <button
        type="button"
        className="sptool"
        disabled={!flow.n}
        onClick={() => {
          board.enterFullplay();
          flow.playAll();
        }}
      >
        <IconExpand />
        全画面
      </button>
    </div>
  );
  if (!canEdit || flow.playingAt != null) {
    const k = flow.playingAt;
    return (
      <>
        <p className="spwhat">
          <span>
            {flow.n > 0 && <b>{k != null ? `${k + 1} ${sceneName(st, w.flow, k)}` : "動き"}</b>}
            <span>{k != null ? sceneWho(st, w.flow, k) : flow.n ? "再生ボタンで、動きを見られます" : "スタッフが描くと、ここで見られます"}</span>
          </span>
        </p>
        {speed}
      </>
    );
  }
  if (!sel) return <Legend />;

  const sc = w.flow[sel.k];
  const b = sc.ball;
  const run = sel.who != null ? sc.runs.find((r) => r.who === sel.who) : null;
  const paces = (value: number, onPick: (p: number) => void) => (
    <Seg label="速さ" value={paceId(value)} items={[["slow", "遅め"], ["normal", "ふつう"], ["fast", "速め"]] as const} onPick={(p: PaceId) => onPick(PACE[p])} />
  );
  /** ドリブル ⇔ パス */
  const other = run || !b ? null : b.kind === "dribble" ? "pass" : b.kind === "pass" && !w.poses[sel.k].dead ? "dribble" : null;
  const receives = b?.kind === "pass" && b.to === sel.who;
  const labels = heightLabels(throwIn && w.flow.findIndex((x) => x.ball) === sel.k);
  return (
    <>
      <p className="spwhat">
        <span>
          <b>{run ? `${sel.k + 1} 走る` : `${sel.k + 1} ${sceneName(st, w.flow, sel.k)}`}</b>
          <span>{run ? `${whoName(st, run.who)}${receives ? "　受ける" : ""}` : sceneWho(st, w.flow, sel.k)}</span>
        </span>
        {other && (
          <button
            type="button"
            className="spicon wide"
            onClick={() => {
              const r = swapKind(w.flow, st, w.poses, sel.k);
              edit(r.flow, { sel: { k: sel.k, who: null }, play: sel.k });
            }}
          >
            <LineSample kind={other} />
            <span>{other === "pass" ? "パスにする" : "ドリブルにする"}</span>
          </button>
        )}
        <button type="button" className="spicon" onClick={() => erase(sel)}>
          <IconTrash />
          <span>消す</span>
        </button>
      </p>
      <div className="sprow">
        {run ? (
          <>
            {b && !receives && b.by !== run.who && (
              <Seg
                label="出だし"
                value={run.when}
                items={[["go", "すぐ出る"], ["meet", "合わせる"]] as const}
                onPick={(when) => edit(editRun(w.flow, sel.k, run.who, { when }), {})}
              />
            )}
            {paces(run.pace, (pace) => edit(editRun(w.flow, sel.k, run.who, { pace }), {}))}
          </>
        ) : b?.kind === "dribble" ? (
          paces(b.pace, (pace) => edit(editBall(w.flow, sel.k, { pace }), {}))
        ) : b ? (
          <Seg label="高さ" value={b.trajectory} items={HEIGHTS.map((h) => [h, labels[h]] as const)} onPick={(trajectory) => edit(editBall(w.flow, sel.k, { trajectory }), {})} />
        ) : null}
      </div>
      {wide && typeof flow.moment === "number" && !run && b && (
        <p className="spnote">{b.kind === "dribble" ? "線の先の丸で、行き先を直せます。" : "線の先の丸で行き先を、真ん中の丸で曲がりを直せます。"}ピッチの上で、描き直すこともできます。</p>
      )}
    </>
  );
}

/** 描く（ペン・図形） */
export function DrawPanel({ tool, onTool, onClose }: { tool: "pen" | "shape"; onTool: (t: "pen" | "shape") => void; onClose: () => void }) {
  return (
    <>
      <Seg label="描く道具" value={tool} items={[["pen", "ペン"], ["shape", "図形"]] as const} onPick={onTool} />
      {tool === "pen" ? <PenControls onClose={onClose} /> : <ShapesBar onClose={onClose} />}
    </>
  );
}

/** 3D：視点と、見方の切り替え（specs/setpiece-touch.md §3-4） */
export function ViewPanel({
  flow,
  kick,
  preset,
  onPreset,
  follow,
  onFollow,
  celebration,
  onCelebration,
  helpOpen,
  onHelp,
  canEdit,
  wide,
}: {
  flow: SpFlow;
  kick: Kick;
  preset: CameraPresetId;
  onPreset: (id: CameraPresetId) => void;
  follow: boolean;
  onFollow: () => void;
  /** 点が入ったあとのセレブレーション。null = 点が入らない盤面（切り替えを出さない） */
  celebration: boolean | null;
  onCelebration: () => void;
  helpOpen: boolean;
  onHelp: () => void;
  canEdit: boolean;
  /** PC。速さと見方を、いつも出す */
  wide: boolean;
}) {
  const board = useBoard();
  const st = board.state;
  const labels = heightLabels(st.setPiece?.kind === "throwin" && kick.step === 0);
  const height = kick.move ? (
    <Seg label="高さ" value={kick.height} items={HEIGHTS.map((h) => [h, labels[h]] as const)} onPick={(trajectory) => kick.aim(kick.step, { trajectory }, true)} />
  ) : (
    <p className="spnote sprow">{flow.n ? "直すキックを、上の帯から選んでください" : "押した所へのキックが、最初の動きになります"}</p>
  );
  const chase = (
    <button type="button" className={`spicon wide${follow ? " on" : ""}`} aria-pressed={follow} onClick={onFollow}>
      <IconTarget />
      <span>ボールを追う</span>
    </button>
  );
  const speed = <Seg label="再生の速さ" value={board.speed} items={[[0.25, "0.25倍"], [0.5, "0.5倍"], [1, "1倍"], [2, "2倍"]] as const} onPick={board.setSpeed} />;
  return (
    <>
      <div className="spcams" role="group" aria-label="視点">
        {CAMERA_PRESET_ORDER.map((id) => (
          <button key={id} type="button" className={`mseg-item${preset === id ? " on" : ""}`} aria-pressed={preset === id} onClick={() => onPreset(id)}>
            {CAMERA_PRESET_LABEL[id]}
          </button>
        ))}
      </div>
      {kick.on && height}
      {kick.on && !wide ? null : board.isPlaying && !wide ? (
        <div className="sprow">
          {chase}
          {speed}
        </div>
      ) : (
        <div className="sptools">
          {chase}
          <button type="button" className="spicon wide" onClick={() => onPreset("overhead")}>
            <IconRotate />
            <span>視点を戻す</span>
          </button>
          {canEdit && (
            <button
              type="button"
              className={`spicon wide${kick.on ? " on" : ""}`}
              aria-pressed={kick.on}
              onClick={() => {
                if (kick.on) return kick.close();
                kick.open();
                // 最初のキックは、蹴る人の後ろから
                if (kick.step === 0) onPreset("kicker");
              }}
            >
              <IconCurvedArrow />
              <span>キック調整</span>
            </button>
          )}
          {celebration !== null && (
            <button type="button" className={`spicon wide spcheer${celebration ? " on" : ""}`} aria-pressed={celebration} onClick={onCelebration}>
              <IconCheer />
              <span>セレブレーション</span>
            </button>
          )}
          {!wide && (
            <button type="button" className={`spicon wide${helpOpen ? " on" : ""}`} aria-pressed={helpOpen} onClick={onHelp}>
              <IconBook />
              <span>操作方法</span>
            </button>
          )}
        </div>
      )}
      {wide && speed}
      {wide && <Sp3dHelp canEdit={canEdit} />}
    </>
  );
}

const EXAMPLES = ["STがニアに走って、CMがSTにパス", "CMにパス、CMがドリブルしてクロス、STがシュート"];

/** 文章で作る。いまの終わりの形から、続きの動きを足す */
export function WordsBox({ flow, onDone }: { flow: SpFlow; onDone: () => void }) {
  const board = useBoard();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const { w } = flow;
  const make = async () => {
    const txt = text.trim();
    if (!txt) return board.toast("動きを文章で入力してください");
    setBusy(true);
    const st = board.stateRef.current;
    const pose = w.poses[w.poses.length - 1];
    const slots = st.slots.map((s, i) => ({ ...s, ...(pose.at(i) ?? {}) }));
    const res = await sceneClient.buildScene(txt, { slots, players: st.players, ball: pose.ball, goal: st.setPiece?.side === "defense" ? 0 : 100 });
    setBusy(false);
    if (res.warnings.length) board.toast(res.warnings[0]);
    const list = addActs(st, w.flow, res.acts);
    if (!res.acts.length || list.length === w.flow.length) return;
    flow.edit(list, { moment: "end", sel: null, play: w.flow.length });
    setText("");
    onDone();
  };
  return (
    <div className="spwords">
      <textarea className="st-input" rows={2} value={text} placeholder="例）STがニアに走ってCMがSTにパス" onChange={(e) => setText(e.target.value)} />
      <div className="spwordsex">
        {EXAMPLES.map((x) => (
          <button key={x} type="button" className="sptool" onClick={() => setText(x)}>
            {x}
          </button>
        ))}
      </div>
      <button type="button" className="st-btn" disabled={busy} onClick={make}>
        動きを作る
      </button>
    </div>
  );
}

/** ペンの段：開いている間だけ、ペン・図形を使えるようにする */
export function useDrawTools(on: boolean, tool: "pen" | "shape"): void {
  const { setPenMode, setShapesOpen, mode } = useBoard();
  useEffect(() => {
    setPenMode(on && tool === "pen");
    setShapesOpen(on && tool === "shape");
    // 「アニメ」のモードに入る時に閉じられるので、そのあとでもう一度開く
  }, [on, tool, mode, setPenMode, setShapesOpen]);
}
