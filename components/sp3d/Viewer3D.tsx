"use client";

/**
 * 3D の窓：Canvas・カメラ・操作・画質・案内・準備中の画面（正本は specs/sp3d-models.md §11、specs/board-drill-3d.md §5）。
 * セットプレーデザインと戦術ボード（components/SetPiece3D.tsx）・練習メニュー（components/Drill3D.tsx）が使う。
 * 盤面も練習の図も知らない。中に描く物は children で受け取る。
 *
 * frameloop="demand" のままで、止まっている間は描かない。重いので、next/dynamic で読み込む側からだけ使う。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { CameraControls, CameraControlsImpl } from "@react-three/drei";
import {
  CAMERA_TUNING,
  classifyWheelGesture,
  exteriorFitDistanceM,
  insideStand,
  STADIUM_VIEW,
  standClearanceY,
  type CameraPresetId,
  type PitchDims,
  type Sp3dQuality,
} from "@/lib/setPiece3d";
import type { Vec2 } from "@/lib/sp3d/motionPlan";
import { LOW_WINDOW_PX, type OpenPose, type Window3D } from "@/lib/sp3d/openCamera";
import { SkyFollow } from "../SetPiece3DEnv";
import Sp3dHelp from "../setpiece/Sp3dHelp";
import { MATCH_LOOK, softShadowsWork } from "./matchLight";
import RenderGate from "./RenderGate";

/** 後退の限界と奥の切り取り面（スタジアムの大きさから。読み込みの前後で変わらない） */
const MAX_DISTANCE_M = exteriorFitDistanceM(STADIUM_VIEW.radiusH) * CAMERA_TUNING.exteriorMaxDistanceMult;
const CAMERA_FAR_M = MAX_DISTANCE_M + STADIUM_VIEW.radiusH + CAMERA_TUNING.exteriorFarMarginM;
/** 注視点の水平移動を許す半径（m） */
const PAN_RADIUS_M = STADIUM_VIEW.radiusH + CAMERA_TUNING.panTargetRadiusMarginM;
/** 注視点が動ける範囲。ここから出すと、カメラが芝の下へもぐったり、場外へ出て戻れなくなったりする。
 * 指・マウス・キーの平行移動とズームは、CameraControls がこの箱の中に収める */
const TARGET_BOUNDS = new THREE.Box3(
  new THREE.Vector3(-PAN_RADIUS_M, CAMERA_TUNING.panTargetMinYM, -PAN_RADIUS_M),
  new THREE.Vector3(PAN_RADIUS_M, CAMERA_TUNING.panTargetMaxYM, PAN_RADIUS_M)
);
/** 描くカメラの高さの下限（m）。これより低いと、芝が真横から見えて消える */
const CAMERA_MIN_Y_M = 0.25;
/** 描き始める奥行き（m） */
const CAMERA_NEAR_M = 0.1;
/** 手前の客席を切り取るときに、ピッチのいちばん近い角の、これだけ手前から描く（m） */
const CUT_MARGIN_M = 4;
/** これより奥から描くことになる所（スタジアムを外から見ている所）では、切り取らない（m） */
const CUT_MAX_M = 170;

const REDUCED_MOTION_MQ = "(prefers-reduced-motion: reduce)";

/** OS/ブラウザの「視差効果を減らす」設定を追跡する（TacticsBoard.tsx usePc() と同じ手法） */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(
    () => typeof window !== "undefined" && window.matchMedia(REDUCED_MOTION_MQ).matches
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia(REDUCED_MOTION_MQ);
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** 指で触る端末か（押す所の大きさと、案内の言葉を変える） */
function useTouchDevice(): boolean {
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
  return touch;
}

/* ============================================================
   品質トグル（高/中/軽の3段）。localStorageに記憶する。段ごとの違いは specs/sp3d-models.md §11
   ============================================================ */

const SP3D_QUALITY_KEY = "alfa_sp3d_quality";

/** タッチデバイス（pointer:coarse）または幅<1024pxの端末は「軽量(mobile)」を既定にする
 * （localStorageに保存済みの明示選択が無いとき限定で使う判定。TeamHub.tsx usePc() 等と
 * 同じ1024pxブレークポイントに合わせている）。それ以外（PC相当）は「高(high)」を既定にする。 */
function detectDefaultQuality(): Sp3dQuality {
  if (typeof window === "undefined") return "high";
  const isTouch = window.matchMedia("(pointer: coarse)").matches;
  const isNarrow = !window.matchMedia("(min-width: 1024px)").matches;
  return isTouch || isNarrow ? "mobile" : "high";
}

function readStoredQuality(): Sp3dQuality {
  if (typeof window === "undefined") return "high";
  try {
    const raw = window.localStorage.getItem(SP3D_QUALITY_KEY);
    if (raw === "high" || raw === "medium" || raw === "mobile") return raw;
    // 旧2段階("standard"/"light")の保存値は新3段階へ移行する（high/mobileへの単純写像。
    // "medium"は新規追加の中間段のため旧値からは絶対に出てこない＝移行漏れの心配は無い）。
    // 移行後にsetQualityが呼ばれれば新値("high"/"medium"/"mobile")で上書き保存されるため、
    // この分岐は「旧値が残っている間だけ」通る一時的なものでよい。
    if (raw === "standard") return "high";
    if (raw === "light") return "mobile";
    // 未設定（初回訪問）のときだけデバイス判定で既定を決める。ユーザーが一度でも切り替えれば
    // 以後は明示的な値がstorageに残るため、この分岐には二度と入らない
    // （＝ユーザー切替は従来どおり記憶される）
    return detectDefaultQuality();
  } catch {
    return "high";
  }
}

/** 品質トグルのstate＋localStorage永続化。プライベートブラウズ等でstorageが使えない環境でも
 * 表示切替自体は機能するよう、保存失敗は無視する（機能に支障なし）。 */
function useSp3dQuality(): [Sp3dQuality, (q: Sp3dQuality) => void] {
  const [quality, setQualityState] = useState<Sp3dQuality>(() => readStoredQuality());
  const setQuality = (q: Sp3dQuality) => {
    setQualityState(q);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(SP3D_QUALITY_KEY, q);
    } catch {
      /* 無視（保存できなくても表示は切り替わる） */
    }
  };
  return [quality, setQuality];
}

const QUALITY_LABEL: Record<Sp3dQuality, string> = { high: "高", medium: "中", mobile: "軽" };

function QualityToggle({
  quality,
  onChange,
  fold,
}: {
  quality: Sp3dQuality;
  onChange: (q: Sp3dQuality) => void;
  /** 低い窓。絵を隠さないように、押すまでは今の画質だけを出す */
  fold: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (fold && !open)
    return (
      <div className="sprange">
        <button type="button" aria-expanded={false} onClick={() => setOpen(true)}>
          画質 {QUALITY_LABEL[quality]}
        </button>
      </div>
    );
  return (
    <div className="sprange" role="group" aria-label="画質">
      <span>画質</span>
      {(["high", "medium", "mobile"] as const).map((q) => (
        <button
          key={q}
          type="button"
          className={quality === q ? "on" : ""}
          aria-pressed={quality === q}
          onClick={() => {
            onChange(q);
            setOpen(false);
          }}
        >
          {QUALITY_LABEL[q]}
        </button>
      ))}
    </div>
  );
}

/* ============================================================
   初めて 3D を開いた時の、短い案内（指で触る端末だけ。PC は、右の列に見方をいつも出している）
   ============================================================ */

/** 出したかどうかの覚え。人を置き直せる画面（戦術ボード）は、言うことが違うので、別に覚える */
const SP3D_HINT_KEY = { look: "alfa_sp3d_hint_shown", move: "alfa_sp3d_hint_move_shown" };
/** 初回ヒントトーストを表示している時間（ms） */
const SP3D_HINT_DURATION_MS = 6000;

/** 3Dを開いたセッション初回のみtrueを返し、約6秒後に自動でfalseへ戻すフック。
 * sessionStorageに一度でも記録があれば以後は常にfalse（タブを閉じるまで再表示しない）。
 * プライベートブラウズ等でstorageが使えない環境でも表示自体は機能するよう、
 * 読み書き失敗は無視する（＝毎回表示されるだけで、機能に支障はない）。
 * 開発用のサーバーでは、React の StrictMode が effect を 2 回動かす。2 回目が「もう出した」と
 * 読んでそのまま終わると、消す時計が無くなって出たままになるので、自分が出したことを ref で覚える。 */
function useFirst3dHint(key: string): boolean {
  const [show, setShow] = useState(false);
  const mine = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!mine.current) {
      let alreadyShown = false;
      try {
        alreadyShown = window.sessionStorage.getItem(key) === "1";
      } catch {
        alreadyShown = false;
      }
      if (alreadyShown) return;
      mine.current = true;
      try {
        window.sessionStorage.setItem(key, "1");
      } catch {
        /* 無視（保存できなくても今回の表示自体はそのまま行う） */
      }
    }
    setShow(true);
    const timer = window.setTimeout(() => setShow(false), SP3D_HINT_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [key]);
  return show;
}

/** ワールド座標(tx,ty,tz)へカメラをフォーカスする。今の見る向きを保ったまま、
 * CAMERA_TUNING.focusMaxDistanceM まで寄る（それより近ければ距離はそのまま）。 */
export function focusWorldPoint(
  controls: CameraControlsImpl,
  tx: number,
  ty: number,
  tz: number,
  enableTransition: boolean
): void {
  const camPos = new THREE.Vector3();
  const oldTarget = new THREE.Vector3();
  controls.getPosition(camPos);
  controls.getTarget(oldTarget);
  const dir = camPos.sub(oldTarget);
  const curDist = dir.length();
  if (curDist < 1e-6) return;
  dir.divideScalar(curDist);
  const nextDist = Math.max(controls.minDistance, Math.min(curDist, CAMERA_TUNING.focusMaxDistanceM));
  void controls.setLookAt(tx + dir.x * nextDist, ty + dir.y * nextDist, tz + dir.z * nextDist, tx, ty, tz, enableTransition);
}

/** 視点の位置と向き */
type PoseOf = (id: CameraPresetId, win: Window3D) => OpenPose;
/** ボールを追うとき、見ている所は、ふつうはボールそのもの */
const AT_BALL: Vec2 = { x: 0, z: 0 };
/** 窓の大きさが、まだ分からないときの形 */
const FIRST_WINDOW: Window3D = { aspect: 1.55, height: 640 };

/* ============================================================
   カメラ制御（プリセット間をdrei CameraControls.setLookAt(...)のsmoothTime内蔵イージングで
   移動。reduced-motionはenableTransition=falseで即時ジャンプ）。位置/注視点の遷移自体は
   CameraControls側の毎フレームupdate()に任せるため、ここでは「遷移先を1回セットするだけ」
   （自前のlerpループは持たない）。fovだけはcamera-controlsが扱わないため、既存どおり短い
   cubicイージングをuseFrameで維持する。
   replayプリセットは遷移完了後、orbit（セットプレー）で、reduced-motion でない間だけ毎フレーム controls.rotate(...) で
   注視点まわりに自動オービットする（reduced-motionでは仕様どおり無効＝開始姿勢のまま静止）。
   drei CameraControlsは内部でupdate/wake/control系イベントを自動購読してinvalidate()する
   （node_modules/@react-three/drei/core/CameraControls.js実装で確認済み）ため、遷移中・
   オービット中の継続invalidateはdrei任せでよい。ここでの明示invalidate()は「遷移を開始した
   最初の1フレーム」を確実に描画させるためのキック役（frameloop="demand"は最初のinvalidate()
   が無いと何も始まらない）。
   ============================================================ */

function CameraController({
  preset,
  poseOf,
  poseKey,
  chase,
  orbit,
  reducedMotion,
  controlsRef,
  leadRef,
  onHeight,
  resetNonce,
}: {
  preset: CameraPresetId;
  poseOf: PoseOf;
  poseKey: unknown;
  chase: boolean;
  /** リプレイの間、ゆっくり回る */
  orbit: boolean;
  reducedMotion: boolean;
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  leadRef: React.RefObject<Vec2>;
  /** 窓の高さ（px）が変わった */
  onHeight: (px: number) => void;
  /** 視点のボタン・「リセット」・「キック調整」を押すたびに増える値。presetが同値のままでも、
   * これが変わればプリセット遷移を強制的に再適用する（React stateの同値bailoutを迂回する）。 */
  resetNonce: number;
}) {
  const { camera, invalidate, size } = useThree();
  useEffect(() => {
    onHeight(size.height);
    const controls = controlsRef.current;
    if (!controls) return;
    controls.azimuthRotateSpeed = controls.polarRotateSpeed = Math.min(1, size.height / CAMERA_TUNING.rotateMinHeightPx);
  }, [controlsRef, onHeight, size.height]);
  // 視点の式は、いまの盤面を読む。依存配列には入れない（盤面が変わっただけでは、視点を動かさない）
  const poseRef = useRef(poseOf);
  poseRef.current = poseOf;
  // 実際のCanvas実寸（px）。プリセットの画角と位置を決める縦横比の元。sizeは
  // useThree()のstore経由でリサイズのたびに新しい値になるが、下の遷移用useEffectの
  // 依存配列には入れない（プリセット切替時にのみ再計算したいため）のでrefで最新値を保持する。
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // プリセットごとのFOV遷移（three.jsのCamera型はPerspective/Orthographicの合併型のため、
  // このCanvasは常にPerspectiveCameraで構成している前提でキャストする）
  const fromFov = useRef(50);
  const toFov = useRef(50);
  const t = useRef(1);
  const mounted = useRef(false);
  /** プリセットで決めた姿勢。いまの姿勢と違えば、人が動かしている */
  const posed = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const now = useRef({ position: new THREE.Vector3(), target: new THREE.Vector3() });

  const applyPreset = (id: CameraPresetId, enableTransition: boolean) => {
    const { width, height } = sizeRef.current;
    const pose = poseRef.current(id, height > 0 ? { aspect: width / height, height } : FIRST_WINDOW);
    leadRef.current = { ...(pose.lead ?? AT_BALL) }; // いつも新しい物にする（FollowBallController が、決め直したことを知る）
    const controls = controlsRef.current;
    const pcam = camera as THREE.PerspectiveCamera;
    // プリセット姿勢の距離をminDistance/maxDistanceへ事前クランプする。setLookAt()は
    // 半径をクランプしない一方dollyTo()はクランプするため、姿勢が制限外のままだと
    // 「適用直後の最初のホイール1ノッチでいきなり制限値まで飛ぶ」実測不具合になる
    // （例: 地上カメラの距離1.82<min2、フォールバック時の俯瞰45°170.8>旧max120）。
    let [px, py, pz] = pose.position;
    const [tx, ty, tz] = pose.target;
    if (controls) {
      const dx = px - tx;
      const dy = py - ty;
      const dz = pz - tz;
      const d = Math.hypot(dx, dy, dz) || 1;
      const lo = controls.minDistance + 0.2;
      const hi = Math.max(lo, controls.maxDistance - 0.5);
      const cd = Math.min(hi, Math.max(lo, d));
      if (cd !== d) {
        const s = cd / d;
        px = tx + dx * s;
        py = ty + dy * s;
        pz = tz + dz * s;
      }
    }
    void controls?.setLookAt(px, py, pz, tx, ty, tz, enableTransition);
    if (controls) {
      posed.current = {
        position: controls.getPosition(new THREE.Vector3(), true),
        target: controls.getTarget(new THREE.Vector3(), true),
      };
    }
    if (enableTransition) {
      fromFov.current = pcam.fov;
      toFov.current = pose.fov;
      t.current = 0;
    } else {
      pcam.fov = pose.fov;
      pcam.updateProjectionMatrix();
      t.current = 1;
    }
    invalidate();
  };

  useEffect(() => {
    controlsRef.current?.setBoundary(TARGET_BOUNDS);
  }, [controlsRef]);

  useEffect(() => {
    if (!mounted.current) {
      // 初回マウント：Canvasの初期カメラ位置・画角と揃えるだけなので遷移させない
      mounted.current = true;
      applyPreset(preset, false);
      return;
    }
    applyPreset(preset, !reducedMotion);
    // preset・poseKey（ピッチの広さなど）・resetNonce が変わった瞬間にだけ決め直す
    // （盤面のほかの変化には付いていかない。resetNonce は、同じ視点のボタンをもう一度
    // 押したときに合わせ直すため）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, reducedMotion, camera, controlsRef, invalidate, poseKey, resetNonce]);

  // Canvas の大きさが変わったとき（スマホの回転・ウィンドウの伸び縮み）は、選んでいるプリセットを
  // 新しい縦横比で決め直す。人が視点を動かしたあとは、そのまま変えない。
  // 「実際に大きさが変わった時」だけ動かすこと：プリセットの切り替えでもこの effect は動くので、
  // 前の大きさと比べないと、切り替えのなめらかな移動を即時の移動で上書きしてしまう
  const prevSizeRef = useRef<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const prev = prevSizeRef.current;
    prevSizeRef.current = { w: size.width, h: size.height };
    if (!prev || (prev.w === size.width && prev.h === size.height)) return;
    const controls = controlsRef.current;
    const was = posed.current;
    if (!controls || !was || (preset === "replay" && orbit)) return;
    const { position, target } = now.current;
    controls.getPosition(position, true);
    controls.getTarget(target, true);
    const stood = position.distanceTo(was.position) < 0.05;
    // ボールを追っている間は、見ている所が動いている。立っている所か、見ている所からの離れが、決めたときのままかを見る
    const same = chase ? stood || position.sub(target).add(was.target).distanceTo(was.position) < 0.05 : stood && target.distanceTo(was.target) < 0.05;
    if (same) applyPreset(preset, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.width, size.height, preset, poseKey, camera, controlsRef, invalidate]);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (t.current < 1) {
      t.current = Math.min(1, t.current + delta / 0.7);
      const e = 1 - Math.pow(1 - t.current, 3);
      const pcam = camera as THREE.PerspectiveCamera;
      pcam.fov = fromFov.current + (toFov.current - fromFov.current) * e;
      pcam.updateProjectionMatrix();
      invalidate();
    }
    if (preset === "replay" && orbit && !reducedMotion && controls) {
      void controls.rotate(delta * CAMERA_TUNING.replayOrbitAngularSpeedRadPerSec, 0, false);
      invalidate();
    }
  });

  return null;
}
/* ============================================================
   客席の中と芝の下へ入らないようにする。前の壁より外へ出たカメラは、席の傾き（その先は屋根）より上へ上げる。
   描く位置だけを直す（操作の側の値は変えないので、戻せば元の高さへ戻る）。
   court があれば、手前の客席か屋根がピッチを隠す所では、ピッチの手前までを切り取って描く。
   ============================================================ */
function StadiumGuard({ controlsRef, court }: { controlsRef: React.RefObject<CameraControlsImpl | null>; court?: PitchDims }) {
  const target = useRef(new THREE.Vector3());
  useFrame(({ camera }) => {
    const p = camera.position;
    const minY = Math.max(CAMERA_MIN_Y_M, standClearanceY(p.x, p.z));
    if (p.y < minY && controlsRef.current) {
      p.y = minY;
      controlsRef.current.getTarget(target.current, false);
      camera.lookAt(target.current);
      camera.updateMatrixWorld();
    }
    const pcam = camera as THREE.PerspectiveCamera;
    const near = court ? cutNear(pcam, court) : CAMERA_NEAR_M;
    if (Math.abs(near - pcam.near) < 0.01) return;
    pcam.near = near;
    pcam.updateProjectionMatrix();
  }, -0.9);
  return null;
}

const ahead = new THREE.Vector3();
/** 描き始める奥行き（m）。ピッチが手前の客席か屋根に隠れる所では、ピッチのすぐ手前から */
function cutNear(camera: THREE.PerspectiveCamera, { pitchWidthM, pitchLengthM }: PitchDims): number {
  const { x, y, z } = camera.position;
  if (Math.abs(x) < STADIUM_VIEW.innerHalfX && Math.abs(z) < STADIUM_VIEW.innerHalfZ) return CAMERA_NEAR_M;
  camera.getWorldDirection(ahead);
  let near = Infinity;
  let hidden = false;
  for (const sx of [-1, 0, 1]) {
    for (const sz of [-1, 0, 1]) {
      const [px, pz] = [(sx * pitchWidthM) / 2, (sz * pitchLengthM) / 2];
      if (sx && sz) near = Math.min(near, (px - x) * ahead.x - y * ahead.y + (pz - z) * ahead.z);
      // ピッチのふちから、カメラまでたどる
      const step = 2 / Math.hypot(x - px, z - pz);
      for (let k = step; k < 1 && !hidden; k += step) hidden = insideStand(px + (x - px) * k, y * k, pz + (z - pz) * k);
    }
  }
  near -= CUT_MARGIN_M;
  return hidden && near > CAMERA_NEAR_M && near < CUT_MAX_M ? near : CAMERA_NEAR_M;
}

/* ============================================================
   wheel正規化層（トラックパッド1級対応、2項）。drei CameraControlsはmouseButtons.wheel=NONE
   にしているためwheelイベントを一切処理しない（node_modules/camera-controls側の実装でも
   wheel===NONEのときevent.preventDefault()すら呼ばれないことを確認済み）。ここで独自に
   canvas要素へ直接(passive:false, capture)wheelリスナーを張り、classifyWheelGesture（three
   非依存の純粋関数、lib/setPiece3d.ts）で分類してからcontrols.dolly系/truck系を呼び分ける。
   canvas上のイベントなので常にpreventDefault()してよい（ページスクロールへは波及しない）。
   ドラッグ中（トークンドラッグでcontrols.enabled=falseの間）は無視する（7項と同じ排他）。
   ============================================================ */
function WheelNormalizer({ controlsRef }: { controlsRef: React.RefObject<CameraControlsImpl | null> }) {
  const { gl, camera, invalidate } = useThree();
  // 直近のwheelイベント時刻（ms）。classifyWheelGestureへ「直近連続イベントか」を渡すための
  // 状態はrefで管理する（判定ヘルパー自体は純粋関数のまま、状態を持たせない）。
  const lastEventTimeRef = useRef(0);
  // レイキャスト用の使い回しオブジェクト（毎イベントの生成を避ける）
  const scratchRef = useRef({
    raycaster: new THREE.Raycaster(),
    groundPlane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    hit: new THREE.Vector3(),
    target: new THREE.Vector3(),
    ndc: new THREE.Vector2(),
  });

  useEffect(() => {
    const canvas = gl.domElement;
    const onWheel = (e: WheelEvent) => {
      // canvas上のホイールは常にページスクロールへ渡さない
      e.preventDefault();
      const controls = controlsRef.current;
      if (!controls || !controls.enabled) return;
      const now = performance.now();
      const recentContinuous = now - lastEventTimeRef.current < CAMERA_TUNING.wheelContinuousWindowMs;
      lastEventTimeRef.current = now;
      const kind = classifyWheelGesture(e, recentContinuous);
      if (kind === "trackpadPan") {
        // 2本指パン: 距離比例のtruck（近距離で精密・遠距離で速い）
        const k = controls.distance * CAMERA_TUNING.trackpadPanFactorPerDistance;
        void controls.truck(e.deltaX * k, e.deltaY * k, false);
      } else {
        // pinch（Ctrl+ホイール）・wheelZoom（通常マウスホイール）とも乗算dolly（距離比例・過冲なし）。
        // pinchのdeltaYはdeltaModeでpx換算に正規化する（deltaMode=1のCtrl+マウスホイールが
        // px入力の約1/8の速度になっていた実測不具合の対策）。
        const dyNorm =
          e.deltaY *
          (e.deltaMode === 1 ? CAMERA_TUNING.wheelDeltaLinePx : e.deltaMode === 2 ? CAMERA_TUNING.wheelDeltaPagePx : 1);
        const factor =
          kind === "pinch"
            ? Math.exp(dyNorm * CAMERA_TUNING.wheelCtrlPinchFactor)
            : Math.exp((e.deltaY > 0 ? 1 : -1) * CAMERA_TUNING.wheelMouseDollyFactor);
        // ズームイン時はカーソル直下の地面点へ注視点を引き寄せる（dolly-to-cursor相当）。
        // これが無いと「全景」など注視点が空中・遠方にある状態から寄り切っても
        // 何もない空間に着地する（実測: 全景→ズームインでセンターサークル上空17mの空中）。
        // ズームアウト時は注視点を動かさない（一般的なdolly-to-cursorと同じ非対称）。
        if (factor < 1) {
          const s = scratchRef.current;
          const rect = canvas.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            s.ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -(((e.clientY - rect.top) / rect.height) * 2 - 1));
            s.raycaster.setFromCamera(s.ndc, camera);
            const hit = s.raycaster.ray.intersectPlane(s.groundPlane, s.hit);
            if (hit && Number.isFinite(hit.x) && Math.abs(hit.x) <= PAN_RADIUS_M && Math.abs(hit.z) <= PAN_RADIUS_M) {
              controls.getTarget(s.target);
              // setTarget は範囲を見ないので、ここで収める
              TARGET_BOUNDS.clampPoint(s.target.lerp(hit, (1 - factor) * 0.9), s.target);
              void controls.setTarget(s.target.x, s.target.y, s.target.z, false);
            }
          }
        }
        // setTargetで距離（=カメラ-注視点間）が変わるため、dollyToは現在値から掛け直す。
        // dollyTo()自体がminDistance/maxDistanceへ内部クランプするため追加クランプは不要。
        void controls.dollyTo(controls.distance * factor, false);
      }
      invalidate();
    };
    canvas.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => canvas.removeEventListener("wheel", onWheel, { capture: true });
  }, [gl, camera, controlsRef, invalidate]);

  return null;
}
/* ============================================================
   キーボードフリーカメラ（Camera UX Overhaul V3、3項）。W/A/S/D=前後左右・Q/E=上下・
   Shift=高速・R=視点リセット・F=ボールへフォーカス。3D を開いている間だけ
   windowへkeydown/keyupを登録する（Canvasやcanvas要素へフォーカスを当てる操作をユーザーに
   要求しない＝V3仕様「小さな見えないフォーカスターゲットをクリックさせない」を満たす）。
   ============================================================ */

/** キー移動として扱うキー（WASD/QE+矢印）のcode集合。preventDefault対象でもある
 * （矢印はページスクロールを止める必要があるが、編集要素にフォーカスがあるときは
 * isEditableEventTargetで弾かれるためこのSetへは到達しない＝編集要素では絶対に
 * preventDefaultしない、という要求を自然に満たす）。 */
const KEY_MOVE_CODES = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "KeyQ",
  "KeyE",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/** イベントターゲット（またはその祖先）が編集可能要素かどうか。input/textarea/select/
 * contenteditable=true/role=textboxのいずれかを祖先方向へ辿って判定する（子孫要素に
 * フォーカスがあるケース＝target自身がそれらでなくても、それらの内部にある場合を含む）。
 * キーボードカメラ操作はテキスト入力中には絶対に発火してはならないため、この判定にヒットした
 * keydownはpreventDefaultも一切せずそのまま無視する。 */
function isEditableEventTarget(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  while (el) {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (el.getAttribute("contenteditable") === "true") return true;
    if (el.getAttribute("role") === "textbox") return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * キーボードでのフリーカメラ移動＋リセット＋フォーカス。押下状態はrefのSet（KeyW/KeyA/…の
 * event.code）で保持し、useFrame内で速度ベクトルへ変換→camera-controlsのforward/truck/elevateへ
 * 直接書き込む（Reactの再レンダーは一切発生させない＝WheelNormalizer/CameraControllerと同じ
 * 「refとuseFrameで完結させ、stateを更新しない」流儀。13項の性能要件）。
 *
 * 無視条件（該当時は何もせず、preventDefaultもしない）: e.repeat（自動リピート。連続移動は
 * このコンポーネント自身のuseFrameで作るため、ブラウザのキーリピートは使わない）・
 * e.isComposing（IME変換中）・イベントターゲットが編集可能要素/その子孫
 * （isEditableEventTarget）。R（視点リセット）だけはこれらのうちcontrols.enabled===false
 * （トークンドラッグ中）の判定を通過させる＝ドラッグ中断でcontrols.enabledがstaleに
 * なった場合の回復役も兼ねるため。それ以外（WASD/QE/矢印/F）はcontrols.enabled===falseの間
 * （ドラッグ中）は無視する（7項と同じ排他）。
 *
 * 速度: base = clamp(controls.distance × keySpeedPerDistance, keySpeedMinMps, keySpeedMaxMps)、
 * Shift押下でkeyShiftMult倍。目標速度への追従は時定数keyAccelTimeSの一次遅れ
 * （v += (vTarget-v) × min(1, delta/keyAccelTimeS)）でハードな加減速を避ける。
 * 注視点は TARGET_BOUNDS の中に収まる（CameraControls 側で効く）。
 */
function KeyboardFlyController({
  controlsRef,
  focus,
  reducedMotion,
  onReset,
}: {
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  focus: () => Vec2 | null;
  reducedMotion: boolean;
  /** R押下時に呼ぶ（「視点を戻す」と同じ） */
  onReset: () => void;
}) {
  const { invalidate } = useThree();
  // 押下中キー（event.code）の集合。Reactの再レンダーを経由しない（useFrameから直接読む） */
  const pressedRef = useRef<Set<string>>(new Set());
  const shiftRef = useRef(false);
  const velocityRef = useRef(new THREE.Vector3());
  // 最新propsをrefへミラーする（CameraControllerのstateRef.current = board.stateと同じ手法）。
  // これによりwindowリスナー登録useEffectの依存配列を空のままにでき、
  // reducedMotion/onResetが変わるたびにリスナーを張り直さずに済む。
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;

  // F: 呼ぶ側が決めた所（ボール）へ
  const doFocus = () => {
    const controls = controlsRef.current;
    const at = focus();
    if (!controls || !at) return;
    focusWorldPoint(controls, at.x, 1.0, at.z, !reducedMotionRef.current);
    invalidate();
  };
  const doFocusRef = useRef(doFocus);
  doFocusRef.current = doFocus;

  useEffect(() => {
    const clearAll = () => {
      pressedRef.current.clear();
      shiftRef.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      // Shiftは押されているキーに関わらず毎keydownで最新値を反映する（後からShiftを
      // 押し足す/離す操作が、既に押しっぱなしのWASDへ即座に反映されるようにするため）
      shiftRef.current = e.shiftKey;
      if (e.repeat || e.isComposing) return;
      if (isEditableEventTarget(e.target)) return;
      // ⌘S・Ctrl+R などは、ブラウザのもの
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const code = e.code;
      if (code === "KeyR") {
        // Rはcontrols.enabled===falseの間（ドラッグ中断でstaleになったケース含む）でも
        // 常に処理する＝視点リセットが回復手段を兼ねる
        onResetRef.current();
        const controls = controlsRef.current;
        if (controls) controls.enabled = true;
        invalidate();
        return;
      }
      const controls = controlsRef.current;
      if (!controls || !controls.enabled) return; // ドラッグ中は無視（7項と同じ排他）
      if (code === "KeyF") {
        doFocusRef.current();
        return;
      }
      if (KEY_MOVE_CODES.has(code)) {
        pressedRef.current.add(code);
        e.preventDefault(); // 矢印のページスクロールを防止
        invalidate(); // frameloop="demand": 押下開始のフレームを確実にキックする
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      shiftRef.current = e.shiftKey;
      // keyupはisEditableEventTarget判定をしない: フォーカスが入力欄へ移った後にkeyupが
      // 来ても必ずpressedRef から取り除く（そうしないと「離しても動き続ける」スタックの
      // 原因になる。Setからの削除は未追加キーに対しても無害なno-op）
      pressedRef.current.delete(e.code);
      // ⌘ を押している間に離したキーは、離したことが届かない
      if (e.key === "Meta") pressedRef.current.clear();
    };
    const onBlur = () => clearAll();
    const onVisibility = () => {
      if (document.hidden) clearAll();
    };
    // window.blur・visibilitychange(hidden)・pointercancelで全クリア（スタック防止）
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointercancel", clearAll);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointercancel", clearAll);
      pressedRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame((_, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const pressed = pressedRef.current;
    const hasInput = pressed.size > 0;
    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (hasInput) {
      if (pressed.has("KeyW") || pressed.has("ArrowUp")) tz += 1;
      if (pressed.has("KeyS") || pressed.has("ArrowDown")) tz -= 1;
      if (pressed.has("KeyD") || pressed.has("ArrowRight")) tx += 1;
      if (pressed.has("KeyA") || pressed.has("ArrowLeft")) tx -= 1;
      if (pressed.has("KeyE")) ty += 1;
      if (pressed.has("KeyQ")) ty -= 1;
      const len = Math.hypot(tx, ty, tz);
      if (len > 1e-6) {
        tx /= len;
        ty /= len;
        tz /= len;
      }
    }
    const base = Math.max(
      CAMERA_TUNING.keySpeedMinMps,
      Math.min(CAMERA_TUNING.keySpeedMaxMps, controls.distance * CAMERA_TUNING.keySpeedPerDistance)
    );
    const speed = base * (shiftRef.current ? CAMERA_TUNING.keyShiftMult : 1);
    const v = velocityRef.current;
    // タブ非表示から復帰した最初のフレームはdeltaが非表示中の経過時間ぶん巨大になり、
    // 1フレームで数百m飛ぶ（実測: 注視点が場外z≈-227mへ）。0.5秒超は「復帰フレーム」と
    // みなして速度を捨て、通常フレームも0.1秒で頭打ちにして移動量を有界にする。
    if (delta > 0.5) {
      v.set(0, 0, 0);
      // 止まっていた絵を、キーで動かし始めるときも、ここを通る。次のコマから動く
      if (hasInput) invalidate();
      return;
    }
    const dt = Math.min(delta, 0.1);
    const damp = Math.min(1, dt / CAMERA_TUNING.keyAccelTimeS);
    v.x += (tx * speed - v.x) * damp;
    v.y += (ty * speed - v.y) * damp;
    v.z += (tz * speed - v.z) * damp;
    // 停止判定は|v|<0.05m/s（keyup後の惰性を体感0.3秒程度で打ち切る）
    if (!hasInput && v.lengthSq() < 0.0025) {
      if (v.x !== 0 || v.y !== 0 || v.z !== 0) v.set(0, 0, 0);
      return; // 完全停止・入力なし: このフレームはinvalidateし続けない（性能予算）
    }
    // camera-controlsのforward/truck/elevateはカメラと注視点を同時に動かす（オービット復帰時に
    // スナップしない）。forward=水平前後、truck(x,0)=左右ストレイフ（yを渡さないことで
    // カメラのローカルupへは動かさない＝世界水平面内のストレイフになる）、elevate=世界上下。
    if (v.z !== 0) void controls.forward(v.z * dt, false);
    if (v.x !== 0) void controls.truck(v.x * dt, 0, false);
    if (v.y !== 0) void controls.elevate(v.y * dt, false);
    invalidate();
  });

  return null;
}
function ThreeBridge({ invalidateRef }: { invalidateRef: React.RefObject<(() => void) | null> }) {
  const { invalidate } = useThree();
  useEffect(() => {
    invalidateRef.current = invalidate;
    return () => {
      invalidateRef.current = null;
    };
  }, [invalidate, invalidateRef]);
  return null;
}

/**
 * ボールを追う。見ている所を、ボールへなめらかに寄せる。
 * 見下ろす視点は、角度と距離を保ってカメラごと動かす（moveTo）。首だけ振る（setTarget）と、コートが回って見える。
 * ほかの視点は、立っている所を変えずに、目で追う（放送カメラ・人の目の高さの視点）。
 * 追っている間も、指で角度や寄りを変えられる（選手やボールをつかんでいる間だけ、視点は動かない）。
 * loose なら、横へ動かした分を、ボールからのずれとして保つ（視点のボタンを押すと、真ん中に戻る）。
 */
function FollowBallController({
  on,
  along,
  loose,
  controlsRef,
  leadRef,
  watch,
}: {
  on: boolean;
  /** カメラごとボールに付いていく */
  along: boolean;
  loose: boolean;
  controlsRef: React.RefObject<CameraControlsImpl | null>;
  /** 見ている所を、ボールからどれだけ先に保つか */
  leadRef: React.RefObject<Vec2>;
  watch: () => Vec2;
}) {
  const { invalidate } = useThree();
  const currentTarget = useRef(new THREE.Vector3());
  /** 人が横へ動かした分。last = 前のコマの終わりに、見ている所（向かう先） */
  const hand = useRef<{ lead: Vec2 | null; x: number; z: number; last: THREE.Vector3 }>({ lead: null, x: 0, z: 0, last: new THREE.Vector3() });
  useFrame((_, delta) => {
    const h = hand.current;
    if (!on) h.lead = null;
    const controls = controlsRef.current;
    if (!on || !controls || !controls.enabled) return;
    if (h.lead !== leadRef.current) {
      // 追い始めたか、視点を決め直した
      h.lead = leadRef.current;
      h.x = h.z = 0;
    } else if (loose) {
      controls.getTarget(currentTarget.current, true);
      h.x += currentTarget.current.x - h.last.x;
      h.z += currentTarget.current.z - h.last.z;
    }
    const at = watch();
    const wx = at.x + leadRef.current.x + h.x;
    const wz = at.z + leadRef.current.z + h.z;
    // receiveEndValue=falseで「今まさに描画されている」現在値を読む（この直前まで慣性が
    // 残っていた場合でも、そこから連続的に寄せる。末端値を読むと動き始めに一瞬飛んで見える）。
    controls.getTarget(currentTarget.current, false);
    if (
      Math.abs(wx - currentTarget.current.x) >= 0.005 ||
      Math.abs(wz - currentTarget.current.z) >= 0.005
    ) {
      const k = 1 - Math.exp(-6 * Math.min(delta, 0.05));
      const nx = currentTarget.current.x + (wx - currentTarget.current.x) * k;
      const nz = currentTarget.current.z + (wz - currentTarget.current.z) * k;
      if (along) void controls.moveTo(nx, currentTarget.current.y, nz, false);
      else void controls.setTarget(nx, currentTarget.current.y, nz, false);
      invalidate();
    }
    controls.getTarget(h.last, true);
  });
  return null;
}
/* ============================================================
   窓
   ============================================================ */

/** 窓の中に描く物と、窓が分け合う物 */
export interface Viewer {
  controlsRef: RefObject<CameraControlsImpl | null>;
  /** 描き直しを頼む口（Canvas の外から） */
  invalidateRef: RefObject<(() => void) | null>;
  reducedMotion: boolean;
  quality: Sp3dQuality;
  setQuality: (q: Sp3dQuality) => void;
}

export function useViewer(): Viewer {
  const reducedMotion = usePrefersReducedMotion();
  const [quality, setQuality] = useSp3dQuality();
  const controlsRef = useRef<CameraControlsImpl | null>(null);
  const invalidateRef = useRef<(() => void) | null>(null);
  return { controlsRef, invalidateRef, reducedMotion, quality, setQuality };
}

interface Viewer3DProps {
  viewer: Viewer;
  preset: CameraPresetId;
  /** 視点のボタンを押すたびに増える値。同じ視点をもう一度押したときも合わせ直す（CameraController） */
  resetNonce: number;
  /** キーボードの R。「視点を戻す」と同じ */
  onReset: () => void;
  poseOf: PoseOf;
  /** 替わったら、視点を決め直す（ピッチの広さ・練習の場面） */
  poseKey: unknown;
  /** ボールを追う */
  follow: boolean;
  /**
   * 戦術ボードと練習メニューで、ボールを追っている間。地上の視点も、カメラごとボールに付いていく
   */
  chase?: boolean;
  /** ボールを追うときに見る所（今描いているボールの所） */
  watch: () => Vec2;
  /** キーボードの F で、真ん中に見る所 */
  focus: () => Vec2 | null;
  /** 描くのに要る物が、全部そろった */
  ready: boolean;
  /** 画質のボタンと案内を出さない */
  quiet?: boolean;
  /** 操作方法を重ねる（スマホだけ。PC は、右の列にいつも出している） */
  helpOpen: boolean;
  onCloseHelp: () => void;
  /** 選手とボールを置き直せるか（操作方法に出す） */
  canEdit: boolean;
  /** 初めて開いたときの案内（指で触る端末）。省くと、見方だけ */
  hint?: string;
  /**
   * 戦術ボードと練習メニューの、ピッチの大きさ。引いて全体を見る画面なので、手前の客席がピッチを隠す所では、
   * 客席を切り取る。低い窓では、画質のボタンをたたむ。リプレイは回らない（全員が窓に入ったまま、攻める向きも変わらない）
   */
  court?: PitchDims;
  /** 窓の上に重ねる物 */
  overlay?: ReactNode;
  /** 窓の下に置く物（再生の位置のつまみなど） */
  below?: ReactNode;
  /** 窓の中に描く物。カメラを直す物のあと、カメラを動かす物の前に入る */
  children: ReactNode;
}

export default function Viewer3D({
  viewer,
  preset,
  resetNonce,
  onReset,
  poseOf,
  poseKey,
  follow,
  chase = false,
  watch,
  focus,
  ready,
  quiet = false,
  helpOpen,
  onCloseHelp,
  canEdit,
  hint,
  court,
  overlay,
  below,
  children,
}: Viewer3DProps) {
  const { controlsRef, invalidateRef, reducedMotion, quality, setQuality } = viewer;
  const showHint = useFirst3dHint(hint ? SP3D_HINT_KEY.move : SP3D_HINT_KEY.look);
  const touch = useTouchDevice();
  // 初回フレーム描画までの「準備中」オーバーレイ。RenderGate が最初の1コマで true にする
  const [booted, setBooted] = useState(false);
  const [slow, setSlow] = useState(false);
  const [low, setLow] = useState(false);
  const onHeight = useCallback((px: number) => setLow(px < LOW_WINDOW_PX), []);
  // 初回マウント時のカメラ位置・画角のみに使う（以後はCameraControllerが管理）
  const [initialPose] = useState(() => poseOf(preset, FIRST_WINDOW));
  const leadRef = useRef<Vec2>(AT_BALL);
  return (
    <div className="pitchwrap sp3dwrap">
      <div className={`pitch sp3dpitch${touch ? " touch" : ""}`}>
        <Canvas
          // percentage はやわらかい影、basic はふちの硬い影。軽は影を落とさず、足元の丸い影で代える
          shadows={quality === "mobile" ? false : softShadowsWork() ? "percentage" : "basic"}
          // 画面の細かさ。描くのが間に合わない端末では 1 倍に下げる
          dpr={slow ? 1 : [1, 1.5]}
          // 静止時は再描画しない
          frameloop="demand"
          gl={{
            antialias: true,
            alpha: true,
            // 3Dシーンのスクリーンショット取得(canvas.toDataURL)用。描画バッファを保持する
            preserveDrawingBuffer: true,
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: MATCH_LOOK.exposure,
          }}
          camera={{ fov: initialPose.fov, near: CAMERA_NEAR_M, far: CAMERA_FAR_M, position: initialPose.position }}
        >
          {/* カメラを直す物を先に置く（空や選手は、直したあとの位置を読む） */}
          <StadiumGuard controlsRef={controlsRef} court={preset === "exterior" ? undefined : court} />
          <SkyFollow />
          {children}
          <FollowBallController
            on={follow}
            along={preset === "overhead" || preset === "replay" || (chase && preset === "ground")}
            loose={chase}
            controlsRef={controlsRef}
            leadRef={leadRef}
            watch={watch}
          />
          <ThreeBridge invalidateRef={invalidateRef} />
          {/* drei CameraControls（camera-controlsパッケージ）。OrbitControlsから全面置換
              （二重制御系にしない＝OrbitControlsは未importに戻した）。
              マウス: left=ROTATE / right=TRUCK(パン) / middle=DOLLY(ズーム) / wheel=NONE
              （ホイールは下のWheelNormalizerが正規化して処理するため、ここでは必ずNONEにする）。
              タッチ: one=TOUCH_ROTATE / two=TOUCH_DOLLY_TRUCK（2本指ピンチ+パン） /
              three=TOUCH_TRUCK（3本指パン）。minDistance/極角/dollyToCursor/infinityDollyは
              lib/setPiece3d.ts CAMERA_TUNINGに集中定義した値を使う。maxDistanceだけは
              スタジアムの大きさから決める MAX_DISTANCE_M。 */}
          <CameraControls
            ref={controlsRef}
            makeDefault
            smoothTime={CAMERA_TUNING.smoothTime}
            draggingSmoothTime={CAMERA_TUNING.draggingSmoothTime}
            minDistance={CAMERA_TUNING.minDistance}
            maxDistance={MAX_DISTANCE_M}
            minPolarAngle={(CAMERA_TUNING.minPolarAngleDeg * Math.PI) / 180}
            maxPolarAngle={(CAMERA_TUNING.maxPolarAngleDeg * Math.PI) / 180}
            dollyToCursor
            infinityDolly={false}
            mouseButtons={{
              left: CameraControlsImpl.ACTION.ROTATE,
              right: CameraControlsImpl.ACTION.TRUCK,
              middle: CameraControlsImpl.ACTION.DOLLY,
              wheel: CameraControlsImpl.ACTION.NONE,
            }}
            touches={{
              one: CameraControlsImpl.ACTION.TOUCH_ROTATE,
              two: CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK,
              three: CameraControlsImpl.ACTION.TOUCH_TRUCK,
            }}
          />
          <WheelNormalizer controlsRef={controlsRef} />
          <CameraController
            preset={preset}
            reducedMotion={reducedMotion}
            controlsRef={controlsRef}
            poseOf={poseOf}
            poseKey={poseKey}
            chase={chase}
            orbit={!court}
            leadRef={leadRef}
            onHeight={onHeight}
            resetNonce={resetNonce}
          />
          <KeyboardFlyController
            controlsRef={controlsRef}
            focus={focus}
            reducedMotion={reducedMotion}
            onReset={onReset}
          />
          <RenderGate ready={ready} onFirstFrame={() => setBooted(true)} onSlow={() => setSlow(true)} />
        </Canvas>
        {!booted && (
          <div className="sp3dboot" aria-hidden="true">
            <div className="sp3dboot-ring" />
            <div className="sp3dboot-brand">ALFA FOOTBALL</div>
            <div className="sp3dboot-title">3D STADIUM</div>
            <div className="sp3dboot-bar" />
            <div className="sp3dboot-sub">スタジアムを準備しています…</div>
          </div>
        )}
        {!quiet && !helpOpen && <QualityToggle quality={quality} onChange={setQuality} fold={!!court && low} />}
        {showHint && touch && !helpOpen && !quiet && (
          <div className="sp3dhint" role="status">
            {hint ?? "1本指で回す・2本指で動かす"}
          </div>
        )}
        {helpOpen && (
          <div className="spplace sp3dhelp" role="dialog" aria-label="操作方法">
            <div>
              <Sp3dHelp canEdit={canEdit} />
            </div>
            <button type="button" className="st-btn" onClick={onCloseHelp}>
              閉じる
            </button>
          </div>
        )}
        {overlay}
      </div>
      {below}
    </div>
  );
}
