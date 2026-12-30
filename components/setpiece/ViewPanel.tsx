"use client";

/** 3D の、視点と見方の操作（specs/setpiece-touch.md §3-4）。スマホは絵の下、PC は右の列。
 * セットプレー・戦術ボード・練習メニューが使う。何を再生しているかは知らない */
import type { ReactNode } from "react";
import { IconBook, IconCheer, IconRotate, IconTarget } from "../icons";
import { CAMERA_PRESET_LABEL, type CameraPresetId } from "@/lib/setPiece3d";
import Seg from "./Seg";
import Sp3dHelp from "./Sp3dHelp";

const SPEEDS = [
  [0.25, "0.25倍"],
  [0.5, "0.5倍"],
  [1, "1倍"],
  [2, "2倍"],
] as const;

/** 再生の時計のうち、この欄が使う所（盤面の時計も、この形をしている） */
export interface PanelClock {
  isPlaying: boolean;
  speed: number;
  setSpeed: (v: number) => void;
}

export interface ViewPanelProps {
  clock: PanelClock;
  presets: readonly CameraPresetId[];
  preset: CameraPresetId;
  onPreset: (id: CameraPresetId) => void;
  /** null = 追うボールが無い（ボタンを出さない） */
  follow: boolean | null;
  onFollow: () => void;
  helpOpen: boolean;
  onHelp: () => void;
  /** 選手とボールを置き直せるか（操作方法に出す） */
  canEdit: boolean;
  /** PC。速さと見方を、いつも出す */
  wide: boolean;
  /** 視点のボタンのすぐ下に足す物 */
  children?: ReactNode;
  /** スマホで、見方のボタンの行をしまう */
  bare?: boolean;
  /** 見方のボタンに足す物 */
  tools?: ReactNode;
}

export default function ViewPanel({ clock, presets, preset, onPreset, follow, onFollow, helpOpen, onHelp, canEdit, wide, children, bare = false, tools }: ViewPanelProps) {
  const chase = follow !== null && (
    <button type="button" className={`spicon wide${follow ? " on" : ""}`} aria-pressed={follow} onClick={onFollow}>
      <IconTarget />
      <span>ボールを追う</span>
    </button>
  );
  const speed = <Seg label="再生の速さ" value={clock.speed} items={SPEEDS} onPick={clock.setSpeed} />;
  return (
    <>
      <div className="spcams" role="group" aria-label="視点">
        {presets.map((id) => (
          <button key={id} type="button" className={`mseg-item${preset === id ? " on" : ""}`} aria-pressed={preset === id} onClick={() => onPreset(id)}>
            {CAMERA_PRESET_LABEL[id]}
          </button>
        ))}
      </div>
      {children}
      {bare && !wide ? null : clock.isPlaying && !wide ? (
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
          {tools}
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

/** 「セレブレーション」の切り替え。点が入る盤面にだけ出す */
export function CheerButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`spicon wide spcheer${on ? " on" : ""}`} aria-pressed={on} onClick={onClick}>
      <IconCheer />
      <span>セレブレーション</span>
    </button>
  );
}
