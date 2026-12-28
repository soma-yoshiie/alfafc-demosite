"use client";

/**
 * 3D の絵を描く係（specs/sp3d-models.md §11）。
 *
 * three は、材質ごとの計算式（シェーダー）を、初めて描くときに 1 本ずつ翻訳する。初めて開く端末では
 * 合わせて何秒もかかり、そのあいだ画面が固まる（2 回目からは、ブラウザが覚えていて速い）。
 * ここでは、描く前に翻訳をまとめて頼み、見えている物のぶんが終わるまで描かずに待つ。待つあいだも画面は動く。
 *
 * ・開いたとき：物が届くたびに、見えている物のぶんを頼む → 全部そろう（ready）→ 残りを待つ →
 *   最初の 1 コマ（onFirstFrame）→ 見えていない物のぶんを、裏で頼む
 * ・あとから物が増えたとき・光が替わったとき（品質の切り替え）：同じように待つ。そのあいだは前の絵のまま
 * ・光が無いあいだは描かない（光が無い場面用の、使わない計算式まで作ってしまう）
 *
 * 続けて描いているときに、コマが遅れてばかりなら onSlow で知らせる（受けた側が、画面の細かさを下げる）。
 */
import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";

/** 翻訳が終わったかを見に行く間隔（ミリ秒） */
const POLL_MS = 24;
/** これより長くは待たない（終わったと返事をしない端末のため。描けば必ず終わる） */
const MAX_WAIT_MS = 20000;
/** 続けて描いた 60 コマのうち 7 割が、これより長くかかったら「遅い」（1 秒 38 コマ） */
const SLOW_FRAME_MS = 26;
const SPEED_SAMPLES = 60;

const materialOf = (o: THREE.Object3D) => (o as THREE.Mesh).material as THREE.Material | undefined;

/** 影を描く計算式も先に頼めるように、影を落とす物の代わりを作る（形は同じ、材質だけ影用。同じ式になる物は 1 つ） */
function shadowStandIns(casters: THREE.Object3D[]): THREE.Object3D[] {
  const found = new Map<string, THREE.Object3D>();
  for (const o of casters) {
    const src = materialOf(o) as THREE.MeshStandardMaterial;
    const key = `${(o as THREE.SkinnedMesh).isSkinnedMesh}|${!!src.map}|${!!src.alphaMap}|${src.side}`;
    if (found.has(key)) continue;
    const side = src.side === THREE.FrontSide ? THREE.BackSide : src.side; // three の影の描き方と同じ
    const material = new THREE.MeshDepthMaterial({ map: src.map, alphaMap: src.alphaMap, side });
    found.set(key, Object.assign(Object.create(o) as THREE.Mesh, { material }));
  }
  return [...found.values()];
}

export default function RenderGate({
  ready,
  onFirstFrame,
  onSlow,
}: {
  ready: boolean;
  onFirstFrame: () => void;
  onSlow: () => void;
}) {
  const { gl, scene, invalidate } = useThree();
  /** 翻訳を頼んだ材質 */
  const known = useRef(new WeakSet<THREE.Material>());
  const lightKey = useRef("");
  /** 翻訳を頼んだまま、まだ終わっていない物 */
  const pending = useRef<THREE.Object3D[]>([]);
  const waitFrom = useRef(0);
  const drawn = useRef(false);
  const speed = useRef({ at: 0, goesOn: false, all: 0, slow: 0 });

  useEffect(() => {
    if (ready) invalidate();
  }, [ready, invalidate]);
  // ほかのアプリから戻ったときなど、端末が描く面を作り直したら、止まっていても描き直す
  useEffect(() => {
    const el = gl.domElement;
    const again = () => invalidate();
    el.addEventListener("webglcontextrestored", again);
    return () => el.removeEventListener("webglcontextrestored", again);
  }, [gl, invalidate]);

  /** 光の数・影の有無・映り込み（無ければ空）。替わると、全部の材質が別の計算式になる */
  const lights = (): string => {
    let key = "";
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight) key += o.castShadow ? "S" : "L";
    });
    return key && `${key}${scene.environment?.id}`;
  };

  /** まだ翻訳を頼んでいない物（当たり判定だけで描かない物は数えない） */
  const fresh = (): THREE.Object3D[] => {
    const list: THREE.Object3D[] = [];
    scene.traverse((o) => {
      const m = materialOf(o);
      if (m?.visible && !known.current.has(m)) list.push(o);
    });
    return list;
  };

  /** まだ描けないので、少しあとにもう一度見る。待ちすぎたら false（そのまま描く） */
  const hold = (): boolean => {
    waitFrom.current ||= performance.now();
    if (performance.now() - waitFrom.current > MAX_WAIT_MS) return false;
    window.setTimeout(invalidate, POLL_MS);
    return true;
  };

  const request = (list: THREE.Object3D[], camera: THREE.Camera) => {
    const batch = new THREE.Object3D();
    batch.children = list; // 一覧として渡すだけ（親は替えない）
    for (const m of gl.compile(batch, camera, scene)) {
      known.current.add(m);
      // 絵も、待つあいだに GPU へ送っておく
      const { uniforms } = gl.properties.get(m) as { uniforms?: Record<string, { value: unknown }> };
      for (const u of Object.values(uniforms ?? {})) {
        const t = u.value as THREE.Texture | null;
        if (t?.isTexture && !t.isRenderTargetTexture && t.image) gl.initTexture(t);
      }
    }
  };

  const requestShadows = (list: THREE.Object3D[], camera: THREE.Camera) => {
    if (!gl.shadowMap.enabled) return;
    const target = new THREE.WebGLRenderTarget(1, 1);
    const { fog } = scene;
    scene.fog = null; // 影は、霧の無い場面として描かれる
    gl.setRenderTarget(target);
    request(shadowStandIns(list.filter((o) => o.castShadow)), camera);
    gl.setRenderTarget(null);
    scene.fog = fog;
    target.dispose();
  };

  const isReady = (o: THREE.Object3D): boolean => {
    const { programs } = gl.properties.get(materialOf(o)) as { programs?: Map<string, { isReady(): boolean }> };
    return !programs || [...programs.values()].every((p) => p.isReady());
  };

  /** goesOn = 次のコマもすぐに描く。その間隔だけを数える（止まっていた時間は数えない） */
  const watchSpeed = (goesOn: boolean) => {
    const s = speed.current;
    const now = performance.now();
    const gap = now - s.at;
    if (s.goesOn && gap < 1000) {
      s.all++;
      if (gap > SLOW_FRAME_MS) s.slow++;
    }
    s.at = now;
    s.goesOn = goesOn;
    if (s.all < SPEED_SAMPLES) return;
    if (s.slow > s.all * 0.7) onSlow();
    s.all = s.slow = 0;
  };

  // 優先順位が 1 以上の useFrame があると、R3F は自分では描かない。ここが描く
  useFrame(({ camera, internal }) => {
    const key = lights();
    const changed = key !== lightKey.current;
    if (changed) {
      lightKey.current = key;
      known.current = new WeakSet();
      pending.current = [];
    }
    // 光が替わった直後は、ほかの物もまだ入れ替わる途中。次のコマまで待ってから頼む
    if ((changed || !key) && hold()) return;

    let added = fresh();
    if (added.length > 0 || pending.current.length > 0) {
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const frustum = new THREE.Frustum().setFromProjectionMatrix(m);
      const inView = (o: THREE.Object3D): boolean => {
        for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
        return !o.frustumCulled || frustum.intersectsObject(o);
      };
      if (!drawn.current) added = added.filter(inView); // 残りは、最初の 1 コマのあとに
      if (added.length > 0) {
        request(added, camera);
        requestShadows(added, camera);
        pending.current.push(...added);
      }
      pending.current = pending.current.filter((o) => !isReady(o));
      if (ready && pending.current.some(inView) && hold()) return;
    }
    waitFrom.current = 0;
    if (!ready) return;
    gl.render(scene, camera);
    watchSpeed(internal.frames > 1);
    if (drawn.current) return;
    drawn.current = true;
    onFirstFrame();
    invalidate();
  }, 1);
  return null;
}
