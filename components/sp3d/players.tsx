"use client";

/** 選手の見た目の割り当て（色・顔・髪）と、選手のファイルが読めなかったときの簡単な人の形。盤面の形は知らない */
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { OWN_KIT_JERSEY } from "@/lib/setPiece3d";
import { toScene, type Frame } from "@/lib/sp3d/frame";
import { createSample, sample, type MotionPlan } from "@/lib/sp3d/motionPlan";
import type { CrowdPlayer, Places } from "./PlayerCrowd";
import { getNumberInk, type PlayerColors } from "./playerModel";

export type KitName = "own" | "opp" | "gk" | "oppgk";
const KITS: Record<KitName, Pick<PlayerColors, "jersey" | "jersey2" | "shorts" | "shorts2" | "socks" | "socks2" | "number">> = {
  own: { jersey: OWN_KIT_JERSEY, jersey2: "#f2f4f6", shorts: "#eef1f5", shorts2: OWN_KIT_JERSEY, socks: "#12402c", socks2: "#f2f4f6", number: "#ffffff" },
  opp: { jersey: "#f4f6f8", jersey2: "#1c2733", shorts: "#1c2733", shorts2: "#f4f6f8", socks: "#f4f6f8", socks2: "#1c2733", number: "#16212c" },
  gk: { jersey: "#ffd23f", jersey2: "#20242b", shorts: "#20242b", shorts2: "#ffd23f", socks: "#ffd23f", socks2: "#20242b", number: "#16212c" },
  oppgk: { jersey: "#ff7a1a", jersey2: "#20242b", shorts: "#20242b", shorts2: "#ff7a1a", socks: "#ff7a1a", socks2: "#20242b", number: "#16212c" },
};
const SKIN = ["#e8b894", "#d39b73", "#a5714c"];
const HAIR = ["#241c17", "#3a281d", "#5a3d2a"];
const GEAR = { boots: "#1b1e24", boots2: "#e9edf2", gloves: "#f2f4f6", gloves2: "#1f6bff" };

/** チームと背番号だけで決まる見た目。同じ番号の選手は、どの盤面でも同じ顔になる（番号が無ければ、並びの番号 index から） */
export function crowdPlayer(id: string, kit: KitName, number: string, index: number): CrowdPlayer {
  const seed = (parseInt(number, 10) || index) + (kit === "opp" || kit === "oppgk" ? 11 : 0);
  return {
    id,
    number,
    colors: { ...KITS[kit], ...GEAR, skin: SKIN[[0, 0, 1, 0, 1, 2, 0, 1][seed % 8]], hair: HAIR[(seed * 5 + 1) % 7 % HAIR.length] },
    parts: { head: (seed * 7 + 2) % 3, hair: (seed * 3 + 1) % 5, keeper: kit === "gk" || kit === "oppgk" },
  };
}

/** 選手のファイルが読めなかったときの人の形（胴・頭・背番号） */
export function FallbackPlayers({
  plan,
  frame,
  players,
  getTime,
  places,
  onDown,
  onFocus,
}: {
  plan: MotionPlan;
  /** 計画を場面のどこに置くか。省くと、計画の座標のまま */
  frame?: Frame;
  players: CrowdPlayer[];
  getTime: () => number;
  /** 今いる所を書く先（番号の丸が読む） */
  places?: Places;
  onDown?: (id: string, e: ThreeEvent<PointerEvent>) => void;
  onFocus?: (id: string, e: ThreeEvent<MouseEvent>) => void;
}) {
  const groups = useRef(new Map<string, THREE.Group>());
  const out = useMemo(createSample, []);
  useFrame(() => {
    for (const p of players) {
      const g = groups.current.get(p.id);
      const s = g && sample(plan, p.id, getTime(), out);
      if (!g || !s) continue;
      if (frame) toScene(frame, s, s);
      g.position.set(s.x, 0, s.z);
      g.rotation.y = s.yaw + (frame?.yaw ?? 0);
      places?.set(p.id, { x: s.x, z: s.z });
    }
  }, -0.5);
  return (
    <>
      {players.map((p) => (
        <group
          key={p.id}
          ref={(g) => {
            if (g) groups.current.set(p.id, g);
            else groups.current.delete(p.id);
          }}
          onPointerDown={onDown && ((e) => onDown(p.id, e))}
          onDoubleClick={onFocus && ((e) => onFocus(p.id, e))}
        >
          <mesh position-y={0.75} castShadow>
            <capsuleGeometry args={[0.23, 0.95, 4, 12]} />
            <meshStandardMaterial color={p.colors.jersey} />
          </mesh>
          <mesh position-y={1.62} castShadow>
            <sphereGeometry args={[0.15, 16, 12]} />
            <meshStandardMaterial color={p.colors.skin} />
          </mesh>
          {p.number && (
            <mesh position={[0, 1.05, -0.235]} scale-y={-1}>
              <planeGeometry args={[0.3, 0.3]} />
              <meshBasicMaterial color={p.colors.number} alphaMap={getNumberInk(p.number)} transparent side={THREE.DoubleSide} />
            </mesh>
          )}
        </group>
      ))}
    </>
  );
}
