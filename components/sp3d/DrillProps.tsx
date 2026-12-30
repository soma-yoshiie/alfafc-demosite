"use client";

/**
 * 練習の道具と、芝の上の線（specs/board-drill-3d.md §3-2）。場面の座標で受け取り、図の形は知らない。
 * コーン・マーカー・線は、それぞれまとめて 1 回で描く（置いた数だけ描く回数が増えないように）。
 */
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { DrillPath, DrillView, RestBall } from "@/lib/drill3d";
import { LINE_COLORS } from "@/lib/drillDraw";
import type { Vec2 } from "@/lib/sp3d/motionPlan";
import { BALL_RADIUS_M, createBall } from "./ball";
import FloorText from "./FloorText";
import type { Sp3dQuality } from "./matchLight";
import { paint, tint } from "./paint";

/* ------------------------------------------------------------------ */
/* コーン・マーカー                                                      */
/* ------------------------------------------------------------------ */

const CONE = { height: 0.46, foot: 0.32, color: "#ff5a12" };
const DISC = { radius: 0.17, color: "#ffc81f" };
/** 芝に触れている所の暗がり（道具の半分の幅の、何倍まで広がるか・真ん中の濃さ） */
const SHADE = { spread: 1.75, alpha: 0.5 };

const lathe = (points: [number, number][], seg: number) => new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), seg).toNonIndexed();

/** ふちの丸い四角の台に、先の丸い円すい */
function coneGeometry(seg: number): THREE.BufferGeometry {
  const { height: h, foot } = CONE;
  const half = foot / 2 - 0.004;
  const r = 0.05;
  const base = new THREE.Shape();
  base.moveTo(-half + r, -half);
  for (const [x, y, a] of [
    [half - r, -half + r, -Math.PI / 2],
    [half - r, half - r, 0],
    [-half + r, half - r, Math.PI / 2],
    [-half + r, -half + r, Math.PI],
  ])
    base.absarc(x, y, r, a, a + Math.PI / 2, false);
  const plate = new THREE.ExtrudeGeometry(base, { depth: 0.012, curveSegments: seg > 20 ? 4 : 2, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1 });
  plate.rotateX(-Math.PI / 2).translate(0, 0.004, 0);
  const body = lathe(
    [
      [0.128, 0.018],
      [0.118, 0.03],
      [0.036, h - 0.014],
      [0.029, h - 0.002],
      [0.02, h],
      [0.014, h - 0.012],
    ],
    seg
  );
  return tint(mergeGeometries([plate, body]), CONE.color);
}

/** 真ん中に穴のあいた、平たい円ばん */
const discGeometry = (seg: number): THREE.BufferGeometry =>
  tint(
    lathe(
      [
        [DISC.radius, 0.002],
        [DISC.radius - 0.006, 0.012],
        [0.075, 0.052],
        [0.058, 0.056],
        [0.05, 0.05],
      ],
      seg
    ),
    DISC.color
  );

/** 1 つの形を、置いてある所ぜんぶに写して、1 つにまとめる */
function spread(shape: THREE.BufferGeometry, spots: readonly Vec2[], turned: boolean): THREE.BufferGeometry {
  // 台の向きが全部そろうと、並べた絵に見える
  const out = mergeGeometries(spots.map((p, i) => shape.clone().rotateY(turned ? Math.sin(i * 12.9 + p.x) * 0.5 : 0).translate(p.x, 0, p.z)));
  shape.dispose();
  return out;
}

/** 芝に触れている所の暗がり。真ん中から外へ、だんだん薄く */
function shadeGeometry(spots: readonly { at: Vec2; r: number }[]): THREE.BufferGeometry {
  return mergeGeometries(
    spots.map(({ at, r }) => {
      const g = tint(new THREE.CircleGeometry(r * SHADE.spread, 20).rotateX(-Math.PI / 2).translate(at.x, 0.006, at.z), "#00140a");
      const rgba = g.getAttribute("color");
      for (let i = 0; i < rgba.count; i++) rgba.setW(i, i ? 0 : SHADE.alpha);
      return g;
    })
  );
}

/* ------------------------------------------------------------------ */
/* 線                                                                   */
/* ------------------------------------------------------------------ */

/** 線の高さ（芝の葉に埋まらないだけ上）と、太さの半分：近くは m、遠くは画面の px で決まる */
const LINE_Y_M = 0.02;
const HALF_M = 0.045;
const HALF_PX = 0.95;
/** 動く線・動かない線の濃さ */
const LIVE = 0.85;
const IDLE = 0.32;
/** パスの破線（描く長さと間。m）・ドリブルの波（ふれ幅・波の長さ・始まりと終わりのまっすぐな所。m） */
const DASH = { on: 1.05, off: 0.65 };
const WAVE = { amp: 0.3, length: 1.7, calm: 0.7 };
/** 矢印の長さと、幅の半分（太さの半分の何倍か） */
const HEAD = { long: 6, half: 3.6 };

/** 道の、始まりから d（m）の所 */
function spotAt(path: readonly Vec2[], d: number): Vec2 {
  let left = Math.max(0, d);
  for (let i = 1; ; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    if (left > l && i < path.length - 1) {
      left -= l;
      continue;
    }
    const u = l ? Math.min(1, left / l) : 0;
    return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u };
  }
}
/** a から b への向き（長さ 1） */
function toward(a: Vec2, b: Vec2): Vec2 {
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: (b.x - a.x) / l, z: (b.z - a.z) / l };
}

/** ドリブルの波：道の d（m）の所を、横へずらす。曲がり角では小さく（コーンを回る所で、波が重なってこぶに見えないように） */
function waveAt(path: readonly Vec2[], d: number, total: number): Vec2 {
  const p = spotAt(path, d);
  const calm = Math.min(1, Math.max(0, d - 0.1) / WAVE.calm, Math.max(0, total - 0.5 - d) / WAVE.calm);
  const [from, to] = [toward(spotAt(path, d - 1), p), toward(p, spotAt(path, Math.min(total, d + 1)))];
  const straight = Math.max(0.12, from.x * to.x + from.z * to.z);
  const dir = toward(spotAt(path, d - 0.5), spotAt(path, Math.min(total, d + 0.5)));
  const side = WAVE.amp * calm * straight * Math.sin((d / WAVE.length) * Math.PI * 2);
  return { x: p.x + dir.z * side, z: p.z - dir.x * side };
}

/** 全部の線を、1 枚の帯の集まりにする。頂点の aOut × 太さの半分だけ、描くときに外へ出す */
function lineGeometry(lines: readonly DrillPath[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const out: number[] = [];
  const rgba: number[] = [];
  const idx: number[] = [];
  const color = new THREE.Color();
  for (const { kind, path, live, arrow } of lines) {
    const total = path.reduce((s, p, i) => (i ? s + Math.hypot(p.x - path[i - 1].x, p.z - path[i - 1].z) : 0), 0);
    if (total < 0.2) continue;
    color.set(LINE_COLORS[kind]);
    const put = (p: Vec2, ox: number, oz: number) => {
      pos.push(p.x, LINE_Y_M, p.z);
      out.push(ox, oz);
      rgba.push(color.r, color.g, color.b, live ? LIVE : IDLE);
      return out.length / 2 - 1;
    };
    const thin = kind === "line" ? 0.6 : 1;
    /** from から to（m）まで。back = 終わりを、太さの半分の何倍だけ手前で止めるか（矢印の下に隠す） */
    const band = (from: number, to: number, back: number) => {
      const n = Math.max(1, Math.ceil((to - from) / 0.16));
      const pts = Array.from({ length: n + 1 }, (_, i) => {
        const d = from + ((to - from) * i) / n;
        return kind === "dribble" ? waveAt(path, d, total) : spotAt(path, d);
      });
      pts.forEach((p, i) => {
        const { x: ux, z: uz } = toward(pts[Math.max(0, i - 1)], pts[Math.min(n, i + 1)]);
        const cut = i === n ? back : 0;
        const v = put(p, uz * thin - ux * cut, -ux * thin - uz * cut);
        put(p, -uz * thin - ux * cut, ux * thin - uz * cut);
        if (i) idx.push(v - 2, v - 1, v, v - 1, v + 1, v);
      });
    };
    const back = arrow ? HEAD.long - 1.5 : 0;
    if (kind === "pass") {
      // 描く長さで始まり、描く長さで終わるように、間を少し伸び縮みさせる
      const n = Math.max(1, Math.round((total + DASH.off) / (DASH.on + DASH.off)));
      const k = total / (n * (DASH.on + DASH.off) - DASH.off);
      for (let i = 0; i < n; i++) band(i * (DASH.on + DASH.off) * k, (i * (DASH.on + DASH.off) + DASH.on) * k, i === n - 1 ? back : 0);
    } else band(0, total, back);
    if (!arrow) continue;
    const tip = spotAt(path, total);
    const { x: ux, z: uz } = toward(spotAt(path, total - 0.7), tip);
    const v = put(tip, ux * 0.5, uz * 0.5);
    put(tip, -ux * HEAD.long + uz * HEAD.half, -uz * HEAD.long - ux * HEAD.half);
    put(tip, -ux * HEAD.long - uz * HEAD.half, -uz * HEAD.long + ux * HEAD.half);
    idx.push(v, v + 1, v + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aOut", new THREE.Float32BufferAttribute(out, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(rgba, 4));
  g.setIndex(idx);
  return g;
}

/** 線の材質。色は図と同じに見せたいので、明るさの変換（トーンマッピング）を通さない */
function lineMaterial(): { material: THREE.MeshBasicMaterial; perPx: THREE.IUniform<number> } {
  const perPx = { value: 0.001 };
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uPerPx = perPx;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aOut;\nuniform float uPerPx;")
      .replace("#include <begin_vertex>", `vec3 transformed = position;\ntransformed.xz += aOut * max(${HALF_M}, ${HALF_PX} * uPerPx * distance(cameraPosition, position));`);
  };
  material.customProgramCacheKey = () => "sp3d-drill-line";
  return { material, perPx };
}

/* ------------------------------------------------------------------ */

/** 作った物を、場面に出している間だけ持つ */
function useMade<T>(make: () => T, dispose: (made: T) => void, deps: unknown[]): T {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const made = useMemo(make, deps);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => dispose(made), [made]);
  return made;
}

function still(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.raycast = () => {};
  return m;
}
const drop = (list: THREE.Mesh[]) => {
  for (const m of list) {
    m.geometry.dispose();
    (m.material as THREE.Material).dispose();
  }
};

function Lines({ lines }: { lines: readonly DrillPath[] }) {
  const made = useMade(
    () => {
      const { material, perPx } = lineMaterial();
      const mesh = still(lineGeometry(lines), material);
      mesh.frustumCulled = false;
      return { mesh, perPx };
    },
    ({ mesh }) => drop([mesh]),
    [lines]
  );
  useFrame(({ camera, size }) => {
    const fov = (camera as THREE.PerspectiveCamera).fov ?? 40;
    made.perPx.value = (2 * Math.tan((fov * Math.PI) / 360)) / Math.max(1, size.height);
  });
  return <primitive object={made.mesh} />;
}

function Things({ view, quality }: { view: DrillView; quality: Sp3dQuality }) {
  const { cones, markers } = view;
  const made = useMade(
    () => {
      const seg = quality === "high" ? 28 : quality === "medium" ? 18 : 12;
      const list: THREE.Mesh[] = [];
      if (cones.length) list.push(still(spread(coneGeometry(seg), cones, true), paint({ roughness: 0.55 })));
      if (markers.length) list.push(still(spread(discGeometry(seg), markers, false), paint({ roughness: 0.5 })));
      for (const m of list) m.castShadow = m.receiveShadow = true;
      const spots = [...cones.map((at) => ({ at, r: CONE.foot / 2 })), ...markers.map((at) => ({ at, r: DISC.radius }))];
      if (spots.length) {
        const shade = still(shadeGeometry(spots), paint({ roughness: 1, unlit: true, opacity: 1 }));
        shade.renderOrder = 1;
        list.push(shade);
      }
      return list;
    },
    drop,
    [cones, markers, quality]
  );
  return (
    <>
      {made.map((m) => (
        <primitive key={m.uuid} object={m} />
      ))}
    </>
  );
}

/** 置いてあるボール。どれも同じ形と塗りを使い回す */
function RestBalls({ balls, getTime, quality }: { balls: readonly RestBall[]; getTime: () => number; quality: Sp3dQuality }) {
  const made = useMade(
    () => {
      const one = createBall({ quality });
      const turn = new THREE.Euler();
      const list = balls.map((b, i) => {
        const group = new THREE.Group();
        const mesh = still(one.mesh.geometry, one.mesh.material as THREE.Material);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.position.set(b.x, BALL_RADIUS_M, b.z);
        mesh.setRotationFromEuler(turn.set(i * 2.1 + b.x, i * 1.3 + b.z, i * 0.7));
        const shade = still(one.contact.geometry, one.contact.material);
        shade.position.set(b.x, 0.004, b.z);
        shade.renderOrder = 1;
        group.add(mesh, shade);
        return group;
      });
      return { list, dispose: () => one.dispose() };
    },
    (m) => m.dispose(),
    [balls, quality]
  );
  const now = useRef(balls);
  now.current = balls;
  useFrame(() => {
    const t = getTime();
    made.list.forEach((g, i) => {
      const b = now.current[i];
      g.visible = !b || (t >= b.from && t < b.to);
    });
  });
  return (
    <>
      {made.list.map((g) => (
        <primitive key={g.uuid} object={g} />
      ))}
    </>
  );
}

export default function DrillProps({
  view,
  waiting,
  getTime,
  quality,
}: {
  view: DrillView;
  /** 待っているボールと、使い終わったボール */
  waiting: readonly RestBall[];
  getTime: () => number;
  quality: Sp3dQuality;
}) {
  const balls = useMemo(() => [...view.balls.map((b): RestBall => ({ ...b, from: -Infinity, to: Infinity })), ...waiting], [view, waiting]);
  return (
    <>
      {view.lines.length > 0 && <Lines lines={view.lines} />}
      <Things view={view} quality={quality} />
      {balls.length > 0 && <RestBalls balls={balls} getTime={getTime} quality={quality} />}
      {view.texts.map((t) => (
        <FloorText key={t.id} x={t.x} z={t.z} px={14} color="#ffffff" above>
          {t.text}
        </FloorText>
      ))}
    </>
  );
}
