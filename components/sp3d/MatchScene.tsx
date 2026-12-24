"use client";

/**
 * 試合の場面：光・霧・スタジアム・ピッチ・ゴール 2 つ・旗 4 本（specs/sp3d-models.md §7〜§9）。
 * 盤面の形は知らない。空は呼ぶ側で足す。
 *
 * ・どれも部品ごとに作って捨てる。1 つが失敗しても、ほかは出る（console.error は 1 回）
 * ・影の範囲と近くの芝の葉は、毎コマ、カメラの注視点に合わせる（新しい物は作らない）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { PitchDims } from "@/lib/setPiece3d";
import { createMatchLight, MATCH_LOOK, type MatchLight, type Sp3dQuality } from "./matchLight";
import { createPitch, type Pitch } from "./pitch";
import { createCornerFlag, createGoal, type Prop } from "./goal";
import { paint, tint } from "./paint";
import { createStadium, STADIUM_FLOOD, type Stadium } from "./stadium";
import type { Asset, EnvAsset, StadiumAsset } from "./assets";

/** 霧がかかり始める距離と、いちばん濃くなる距離（m） */
const FOG_NEAR_M = 140;
const FOG_FAR_M = 560;
/** 白い上着に、頭の影のふちが砂のように出ないようにする値（光の部品の既定より少し大きい） */
const SHADOW_NORMAL_BIAS = 0.045;
const SHADOW_RADIUS = 3;
/** スタジアムの外の地面（だ円）の、中心からふちまで（m） */
const GROUND_X_M = 150;
const GROUND_Z_M = 170;
const GROUND_COLOR = "#39443c";
/** ふちから外へ向かう濃さ */
const GROUND_ALPHA = [1, 0.82, 0.55, 0.3, 0.12, 0];

/** 作る → 場面に足す → 片付ける。作れなかったら何も出さない。onBuilt は、作り終えて（作れなくても）場面に足したあと */
function useBuilt<T>(
  build: () => T | null,
  dispose: (made: T) => void,
  deps: unknown[],
  label: string,
  onBuilt?: () => void
): T | null {
  const [{ made, tried }, setMade] = useState<{ made: T | null; tried: boolean }>({ made: null, tried: false });
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    let m: T | null = null;
    let failed = false;
    try {
      m = build();
    } catch (error) {
      failed = true;
      console.error(`[SetPiece3D] ${label}を作れませんでした`, error);
    }
    setMade({ made: m, tried: failed || m !== null });
    invalidate();
    return () => {
      if (m) dispose(m);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    if (tried) onBuilt?.();
  }, [tried, onBuilt]);
  return made;
}

function removeProp(p: Prop): void {
  p.group.removeFromParent();
  p.dispose();
}

function Lights({ quality }: { quality: Sp3dQuality }) {
  const { scene, camera, controls } = useThree();
  const light = useBuilt<MatchLight>(
    () => {
      const l = createMatchLight(quality);
      for (const o of l.group.children) {
        const sun = o as THREE.DirectionalLight;
        if (!sun.isDirectionalLight || !sun.castShadow) continue;
        sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
        sun.shadow.radius = SHADOW_RADIUS;
      }
      scene.environment = l.environment;
      scene.environmentIntensity = MATCH_LOOK.envIntensity;
      return l;
    },
    (l) => {
      l.group.removeFromParent();
      if (scene.environment === l.environment) scene.environment = null;
      l.dispose();
    },
    [scene, quality],
    "光"
  );
  const target = useRef(new THREE.Vector3());
  useFrame(() => {
    if (!light) return;
    const c = controls as unknown as { getTarget?: (out: THREE.Vector3, end: boolean) => void } | null;
    if (c?.getTarget) c.getTarget(target.current, false);
    else target.current.set(0, 0, 0);
    // 遠くを見ているときは広く、寄っているときは狭く（影の絵を細かく使う）。刻みでちらつきを防ぐ
    const r = THREE.MathUtils.clamp(Math.ceil((camera.position.distanceTo(target.current) * 0.7) / 5) * 5, 10, 45);
    light.focus(target.current.x, target.current.z, r);
  });
  return (
    <>
      <fog attach="fog" args={[MATCH_LOOK.fog, FOG_NEAR_M, FOG_FAR_M]} />
      {light && <primitive object={light.group} />}
    </>
  );
}

/**
 * 外の地面を先まで続けて、遠くの空の色へ溶かす（ふちが見えると、台に載せた模型のように見える）。
 * from = 内側のふち（スタジアムの地面のふち = 1）。スタジアムが読めなかったときは 0 にして、ピッチの下から敷く
 */
function GroundFade({ from }: { from: number }) {
  const mesh = useMemo(() => {
    const ring = new THREE.RingGeometry(from, 2.4, 72, GROUND_ALPHA.length - 1);
    ring.rotateX(-Math.PI / 2);
    const n = ring.attributes.position.count;
    const rgba = tint(ring, GROUND_COLOR).getAttribute("color");
    for (let i = 0; i < n; i++) rgba.setW(i, GROUND_ALPHA[Math.floor((i * GROUND_ALPHA.length) / n)]);
    // スタジアムの地面と同じ塗り（stadium.ts の matte）
    const m = new THREE.Mesh(ring, paint({ roughness: 0.88, glow: STADIUM_FLOOD, opacity: 1 }));
    m.scale.set(GROUND_X_M, 1, GROUND_Z_M);
    m.position.y = from > 0 ? 0.03 : -0.05;
    m.raycast = () => {};
    return m;
  }, [from]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.material.dispose();
    },
    [mesh]
  );
  return <primitive object={mesh} />;
}

function StadiumView({ asset: { data, failed }, onReady }: { asset: Asset<StadiumAsset>; onReady: () => void }) {
  const stadium = useBuilt<Stadium>(
    () => (data ? createStadium(data.gltf, { quality: data.quality }) : null),
    (s) => s.dispose(),
    [data],
    "スタジアム",
    onReady
  );
  useEffect(() => {
    if (failed) onReady();
  }, [failed, onReady]);
  if (!stadium) return failed ? <GroundFade from={0} /> : null;
  return (
    <>
      <primitive object={stadium.group} />
      <GroundFade from={0.995} />
    </>
  );
}

function PitchView({ dims, env, onReady }: { dims: PitchDims; env: EnvAsset; onReady: () => void }) {
  const { camera, controls } = useThree();
  const pitch = useBuilt<Pitch>(
    () => createPitch({ dims, quality: env.quality, textures: env.textures }),
    (p) => {
      // 先に場面から外す（外さないと、次の描画で捨てた形がもう一度 GPU に載って残る）
      p.group.removeFromParent();
      p.dispose();
    },
    [dims, env],
    "ピッチ",
    onReady
  );
  const goals = useBuilt<Prop[]>(
    () =>
      [1, -1].map((end) => {
        const g = createGoal({ dims, quality: env.quality, textures: env.textures });
        g.group.position.z = (end * dims.pitchLengthM) / 2;
        if (end < 0) g.group.rotation.y = Math.PI;
        return g;
      }),
    (list) => list.forEach(removeProp),
    [dims, env],
    "ゴール"
  );
  const flags = useBuilt<Prop[]>(
    () =>
      [-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) => {
          const f = createCornerFlag({ quality: env.quality });
          f.group.position.set((sx * dims.pitchWidthM) / 2, 0, (sz * dims.pitchLengthM) / 2);
          f.group.rotation.y = 0.5;
          return f;
        })
      ),
    (list) => list.forEach(removeProp),
    [dims, env],
    "コーナーフラッグ"
  );
  const target = useRef(new THREE.Vector3());
  useFrame(() => {
    if (!pitch) return;
    const c = controls as unknown as { getTarget?: (out: THREE.Vector3, end: boolean) => void } | null;
    c?.getTarget?.(target.current, false);
    pitch.update(camera.position, target.current);
  });
  return (
    <>
      {pitch && <primitive object={pitch.group} />}
      {goals?.map((g) => <primitive key={g.group.uuid} object={g.group} />)}
      {flags?.map((f) => <primitive key={f.group.uuid} object={f.group} />)}
    </>
  );
}

export default function MatchScene({
  dims,
  quality,
  env,
  stadium,
  onReady,
}: {
  dims: PitchDims;
  quality: Sp3dQuality;
  /** 芝と網の絵（読み終わるまで null） */
  env: EnvAsset | null;
  stadium: Asset<StadiumAsset>;
  /** ピッチとスタジアムを場面に足し終えた（作れなかったときも呼ぶ） */
  onReady: () => void;
}) {
  const [pitchIn, setPitchIn] = useState(false);
  const [stadiumIn, setStadiumIn] = useState(false);
  const onPitch = useCallback(() => setPitchIn(true), []);
  const onStadium = useCallback(() => setStadiumIn(true), []);
  useEffect(() => {
    if (pitchIn && stadiumIn) onReady();
  }, [pitchIn, stadiumIn, onReady]);
  return (
    <>
      <Lights quality={quality} />
      <StadiumView asset={stadium} onReady={onStadium} />
      {env && <PitchView dims={dims} env={env} onReady={onPitch} />}
    </>
  );
}
