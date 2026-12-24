/**
 * 3D で使うファイル（public/models/v2/）の一覧と読み込み。正本は specs/sp3d-models.md §4-3・§11。
 *
 * ・読み込むのは 3D を開いたときだけ。URL は相対（公開サイトのサブパスでも解決できる）
 * ・読んだ中身は持っておく（2D と往復しても読み直さない）。GPU に載せた分は、出している所が無くなったら返す
 * ・品質を切り替えた直後は、次のファイルが届くまで前の品質の物を出し続ける（画面が抜けない）
 * ・読めなかった部品は failed = true。呼ぶ側が簡単な形に置き換える（console.error は 1 回）
 */
import { useEffect, useState } from "react";
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { ClipData } from "@/lib/sp3d/pose";
import { parseMotions } from "@/lib/sp3d/motionFile";
import { readPlayerAssets, type PlayerAssets } from "./playerModel";
import { ENV_TEXTURES, loadEnvTextures, type EnvTextures } from "./pitch";
import type { Sp3dQuality } from "./matchLight";

const BASE = "models/v2/";

export const sp3dFiles = (quality: Sp3dQuality) => ({
  player: `${BASE}${quality === "high" ? "player" : "player-lite"}.glb`,
  stadium: `${BASE}${quality === "high" ? "stadium" : "stadium-lite"}.glb`,
  motions: `${BASE}motions.bin`,
});

export interface Asset<T> {
  data: T | null;
  failed: boolean;
}

interface Entry {
  promise: Promise<unknown>;
  data?: unknown;
  release?: () => void;
  /** いま画面に出している所の数。0 になったら GPU から返す */
  users: number;
}

const cache = new Map<string, Entry>();

interface Loader<T> {
  load: () => Promise<T>;
  release: (data: T) => void;
  /** 一部が欠けて届いた（次に開いたときに読み直す） */
  partial?: (data: T) => boolean;
}

function request<T>(key: string, { load, release, partial }: Loader<T>): Entry {
  const hit = cache.get(key);
  if (hit) return hit;
  const entry: Entry = { promise: Promise.resolve(), users: 0 };
  entry.promise = load().then(
    (data) => {
      entry.data = data;
      entry.release = () => release(data);
      if (partial?.(data)) cache.delete(key);
      return data;
    },
    (error) => {
      cache.delete(key); // 次に開いたときは読み直す
      console.error(`[SetPiece3D] 読み込みに失敗しました: ${key}`, error);
      throw error;
    }
  );
  cache.set(key, entry);
  return entry;
}

/** 使い終わってから GPU の物を返すまで（次の品質の物に替わる・画面が片付くのを待つ） */
const RELEASE_MS = 1000;

function useAsset<T>(key: string, loader: Loader<T>): Asset<T> {
  const [state, setState] = useState<Asset<T> & { key: string; entry: Entry | null }>(() => {
    const hit = cache.get(key);
    const data = (hit?.data as T | undefined) ?? null;
    return { key, entry: data ? hit! : null, data, failed: false };
  });
  useEffect(() => {
    let alive = true;
    const entry = request(key, loader);
    entry.promise.then(
      (data) => alive && setState({ key, entry, data: data as T, failed: false }),
      () => alive && setState({ key, entry: null, data: null, failed: true })
    );
    return () => {
      alive = false;
    };
    // loader は key で決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const { entry } = state;
  useEffect(() => {
    if (!entry) return;
    entry.users++;
    return () => {
      entry.users--;
      window.setTimeout(() => {
        if (entry.users === 0) entry.release?.();
      }, RELEASE_MS);
    };
  }, [entry]);
  return { data: state.data, failed: state.failed && state.key === key };
}

const loadGltf = (url: string): Promise<GLTF> => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url);

/** GPU に載せた形と絵を返す（中身は残るので、次に使うときは three が載せ直す） */
function releaseObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mat = m.material as THREE.MeshStandardMaterial | undefined;
    for (const t of [mat?.map, mat?.normalMap, mat?.roughnessMap, mat?.emissiveMap]) t?.dispose();
  });
}

export function usePlayerAssets(quality: Sp3dQuality): Asset<PlayerAssets> {
  const url = sp3dFiles(quality).player;
  return useAsset(url, {
    load: () => loadGltf(url).then((gltf) => readPlayerAssets(gltf)),
    release: (a) => {
      for (const t of [a.base, a.normal, a.orm, a.mask]) t?.dispose();
    },
  });
}

export interface StadiumAsset {
  gltf: GLTF;
  /** このファイルを読んだときの品質（切り替えの途中で、形と作り方がずれないように） */
  quality: Sp3dQuality;
}

export function useStadiumAsset(quality: Sp3dQuality): Asset<StadiumAsset> {
  const url = sp3dFiles(quality).stadium;
  const kind: Sp3dQuality = quality === "high" ? "high" : "mobile";
  return useAsset(url, {
    load: () => loadGltf(url).then((gltf) => ({ gltf, quality: kind })),
    release: (s) => releaseObject(s.gltf.scene),
  });
}

/** 動きが読めなかったときは空の一覧（選手は立った姿勢のまま滑って動く） */
const NO_CLIPS: ReadonlyMap<string, ClipData> = new Map();

export function useMotions(): ReadonlyMap<string, ClipData> | null {
  const url = sp3dFiles("high").motions;
  const asset = useAsset<ReadonlyMap<string, ClipData>>(url, {
    load: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status}`);
      return parseMotions(await res.arrayBuffer(), MeshoptDecoder);
    },
    release: () => {},
  });
  return asset.failed ? NO_CLIPS : asset.data;
}

export interface EnvAsset {
  textures: EnvTextures;
  quality: Sp3dQuality;
}

/** 芝と網の絵。読めなかった絵は抜けたまま返る（色だけで描く） */
export function useEnvTextures(quality: Sp3dQuality): EnvAsset | null {
  const missing = (e: EnvAsset) => Object.keys(e.textures).length < Object.keys(ENV_TEXTURES[quality]).length;
  return useAsset<EnvAsset>(`${BASE}env:${quality}`, {
    load: async () => {
      const made = { textures: await loadEnvTextures(quality, BASE), quality };
      if (missing(made)) console.error("[SetPiece3D] 芝か網の絵が読めませんでした（色だけで描きます）");
      return made;
    },
    release: (e) => {
      for (const t of Object.values(e.textures)) t?.dispose();
    },
    partial: missing,
  }).data;
}
