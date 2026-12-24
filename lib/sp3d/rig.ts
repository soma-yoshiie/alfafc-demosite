/**
 * 選手モデルの骨格（29 本）。three.js に依存しない（正本は specs/sp3d-models.md §3）。
 *
 * どの骨も「基準の姿勢では回転なし・軸はモデルの軸と同じ」にそろえてある（公開用に組み直す
 * ときに向きをそろえる）。だから動きは「基準からの回転」だけで書けて、画面側で首や腰を
 * 少し動かすときも、軸の向きを気にしなくてよい。
 *   +Y = 上 / +Z = 前（顔の向き） / +X = 選手の左手側。単位は m、足の裏（スパイクの底）が y=0。
 * 基準の姿勢は、腕を斜め下に下げて立った形（A ポーズ）。
 */

/** [名前, 親の番号（-1 = なし）, 基準の姿勢での位置 x, y, z] */
export const RIG_TABLE: readonly (readonly [string, number, number, number, number])[] = [
  ["Root", -1, 0, 0, 0],
  ["pelvis", 0, 0.0, 0.9687, 0.0032],
  ["spine_01", 1, 0.0, 1.055, -0.0286],
  ["spine_02", 2, 0.0, 1.1195, -0.0196],
  ["spine_03", 3, 0.0, 1.1809, -0.0271],
  ["clavicle_l", 4, 0.023, 1.4525, 0.026],
  ["upperarm_l", 5, 0.1993, 1.4215, 0.0169],
  ["lowerarm_l", 6, 0.3704, 1.2278, 0.0168],
  ["hand_l", 7, 0.5037, 1.1003, 0.2064],
  ["thumb_01_l", 8, 0.5051, 1.0937, 0.2552],
  ["fingers_01_l", 8, 0.5516, 1.0429, 0.2829],
  ["fingers_02_l", 10, 0.5588, 1.0206, 0.301],
  ["clavicle_r", 4, -0.023, 1.4525, 0.026],
  ["upperarm_r", 12, -0.1993, 1.4215, 0.0169],
  ["lowerarm_r", 13, -0.3704, 1.2278, 0.0168],
  ["hand_r", 14, -0.5037, 1.1003, 0.2064],
  ["thumb_01_r", 15, -0.5051, 1.0937, 0.2552],
  ["fingers_01_r", 15, -0.5516, 1.0429, 0.2829],
  ["fingers_02_r", 17, -0.5588, 1.0206, 0.301],
  ["neck_01", 4, 0.0, 1.5262, 0.0109],
  ["head", 19, 0.0, 1.6241, 0.0486],
  ["thigh_l", 1, 0.1091, 0.9643, -0.0071],
  ["calf_l", 21, 0.1471, 0.5268, 0.0304],
  ["foot_l", 22, 0.1974, 0.0902, 0.012],
  ["ball_l", 23, 0.2013, 0.0262, 0.1385],
  ["thigh_r", 1, -0.1091, 0.9643, -0.0071],
  ["calf_r", 25, -0.1471, 0.5268, 0.0304],
  ["foot_r", 26, -0.1974, 0.0902, 0.012],
  ["ball_r", 27, -0.2013, 0.0262, 0.1385],
];

export const JOINT_COUNT = RIG_TABLE.length;
export const JOINT_NAMES: readonly string[] = RIG_TABLE.map((r) => r[0]);
export const JOINT_PARENT: readonly number[] = RIG_TABLE.map((r) => r[1]);

const INDEX = new Map(RIG_TABLE.map((r, i) => [r[0], i]));
/** 骨の名前 → 番号。無い名前は -1 */
export function jointIndex(name: string): number {
  return INDEX.get(name) ?? -1;
}

/** 腰から上（上半身だけに別の動きを重ねるときに使う） */
export const UPPER_BODY: readonly boolean[] = (() => {
  const root = jointIndex("spine_01");
  return RIG_TABLE.map((_, i) => {
    let k = i;
    while (k >= 0) {
      if (k === root) return true;
      k = JOINT_PARENT[k];
    }
    return false;
  });
})();

export const J = {
  root: jointIndex("Root"),
  pelvis: jointIndex("pelvis"),
  spine1: jointIndex("spine_01"),
  spine2: jointIndex("spine_02"),
  spine3: jointIndex("spine_03"),
  neck: jointIndex("neck_01"),
  head: jointIndex("head"),
} as const;
