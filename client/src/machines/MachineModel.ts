// Procedural rogue-city machines: hunter drone, riot trooper, crusher brute
// and the Warden boss mech. Built with the same rigid-skinned rig builder as
// the heroes (shared geometry per kind, ~3-5 draw calls per machine).

import * as THREE from "three";
import { FLAG, MACHINES, type MachineKind } from "@st/shared";
import { body, humanoidBones, type Joints, MALE } from "../heroes/body";
import { Geo, type V3 } from "../heroes/geom";
import { instantiate, MAT_KEYS, makeMat, type MatKey, type MatSpec, RigBuilder, type RigInstance, type RigTemplate } from "../heroes/rig";
import { statusStars } from "../heroes/status";

export interface MachineAnimState {
  speed: number;
  flags: number;
  hpFrac: number;
}

interface MachineTemplate {
  rig: RigTemplate;
  J: Joints | null;
  mats: Partial<Record<MatKey, MatSpec>>;
  sparkBone: string;
  sparkOff: V3;
  flashColor: THREE.Color;
  flashSize: number;
}

const PI = Math.PI;
const SIDES = [[1, "R"], [-1, "L"]] as const;
const TEMPLATES = new Map<MachineKind, MachineTemplate>();

const clamp = THREE.MathUtils.clamp;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const s01 = (x: number) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

// ------------------------------------------------------------------ DRONE
function buildDrone(b: RigBuilder): MachineTemplate {
  const g = b.g;
  const RED = MACHINES.drone.color;
  const DRED = "#7d2416";
  const DK = "#272a31";
  const MID = "#3b4049";
  const LITE = "#c9ced6";
  b.bone("base", null, 0, 0, 0);
  b.bone("body", "base", 0, 0.42, 0);
  b.bone("gun", "body", 0, -0.14, -0.17);
  b.bone("muzzle", "gun", 0, 0, -0.25);
  const rotors: Array<[number, number]> = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
  rotors.forEach(([sx, sz], i) => b.bone(`rotor${i}`, "body", sx * 0.5, 0.11, sz * 0.5));
  // core + armour shells
  b.add("metal", "body", g.sphere(0.25), DK);
  b.add("suit", "body", g.dome(0.278, 1.2), RED);
  b.add("suit", "body", g.dome(0.268, 0.95, { r: [PI, 0, 0] }), DRED);
  b.add("metal", "body", g.torus(0.27, 0.022, { r: [PI / 2, 0, 0] }, PI * 2, 5, 28), MID);
  // sensor eye
  b.add("metal", "body", g.cyl(0.09, 0.105, 0.09, { p: [0, 0.0, -0.235], r: [PI / 2, 0, 0] }, 14), DK);
  b.add("suit", "body", g.torus(0.078, 0.012, { p: [0, 0, -0.282] }, PI * 2, 5, 16), RED);
  b.add("glow", "body", g.sphere(0.062, { p: [0, 0, -0.27], s: [1, 1, 0.55] }), "#ff3020");
  // arms + ducts + hubs
  for (const [sx, sz] of rotors) {
    b.add("metal", "body", g.box(0.055, 0.035, 0.5, { p: [sx * 0.25, 0.09, sz * 0.25], r: [0, Math.atan2(sx, sz), 0] }, 0.01), MID);
    b.add("metal", "body", g.torus(0.19, 0.022, { p: [sx * 0.5, 0.11, sz * 0.5], r: [PI / 2, 0, 0] }, PI * 2, 5, 22), MID);
    b.add("suit", "body", g.torus(0.19, 0.006, { p: [sx * 0.5, 0.135, sz * 0.5], r: [PI / 2, 0, 0] }, PI * 2, 3, 22), RED);
    b.add("metal", "body", g.cyl(0.035, 0.04, 0.07, { p: [sx * 0.5, 0.09, sz * 0.5] }, 8), DK);
  }
  rotors.forEach((_, i) => {
    b.add("metal", `rotor${i}`, g.box(0.34, 0.008, 0.04, { p: [0, 0.035, 0] }), LITE);
    b.add("metal", `rotor${i}`, g.box(0.04, 0.008, 0.34, { p: [0, 0.035, 0] }), LITE);
    b.add("metal", `rotor${i}`, g.sphere(0.022, { p: [0, 0.04, 0] }, 8, 5), DK);
  });
  // under-slung gun
  b.add("metal", "gun", g.box(0.08, 0.06, 0.1, {}, 0.015), MID);
  b.add("metal", "gun", g.cyl(0.024, 0.03, 0.22, { p: [0, 0, -0.12], r: [PI / 2, 0, 0] }, 8), DK);
  // antenna + tail light, landing skids
  b.add("metal", "body", g.cyl(0.006, 0.006, 0.16, { p: [0.06, 0.32, 0.08] }, 4), DK);
  b.add("glow", "body", g.sphere(0.016, { p: [0.06, 0.4, 0.08] }, 6, 4), "#ff3020");
  for (const s of [1, -1]) {
    b.add("metal", "body", g.box(0.025, 0.16, 0.025, { p: [s * 0.13, -0.28, 0], r: [0, 0, s * 0.25] }), DK);
    b.add("metal", "body", g.box(0.03, 0.03, 0.36, { p: [s * 0.16, -0.36, 0] }, 0.01), MID);
  }
  return {
    rig: b.build(0.76),
    J: null,
    mats: { suit: { rough: 0.45, metal: 0.2 }, metal: { rough: 0.4, metal: 0.45 }, glow: { color: "#ff3020", ei: 3 } },
    sparkBone: "body",
    sparkOff: [0, 0.05, 0],
    flashColor: new THREE.Color(1.0, 0.45, 0.25),
    flashSize: 0.7,
  };
}

// ------------------------------------------------------------------ TROOPER
function buildTrooper(b: RigBuilder): MachineTemplate {
  const g = b.g;
  const Y = MACHINES.trooper.color;
  const DK = "#2b2e35";
  const MID = "#4a4f5a";
  const P = body(MALE, { sh: 0.24, chest: 1.15, legLen: 1.02, armLen: 1.02 });
  const J = humanoidBones(b, P);
  b.bone("muzzle", "elR", 0, -0.6, 0);
  b.add("metal", "pelvis", g.box(0.3, 0.15, 0.2, { p: [0, -0.02, 0] }, 0.03), DK);
  b.add("suit", "pelvis", g.box(0.14, 0.13, 0.04, { p: [0, -0.05, -0.11] }, 0.015), Y);
  b.add("metal", "spine", g.cyl(0.1, 0.12, 0.22, { p: [0, 0.08, 0] }, 10), MID);
  b.add("suit", "chest", g.box(0.44, 0.34, 0.28, { p: [0, 0.13, 0] }, 0.05), Y);
  b.add("metal", "chest", g.box(0.2, 0.1, 0.03, { p: [0, 0.09, -0.142] }, 0.01), DK);
  for (let i = 0; i < 3; i++) b.add("metal", "chest", g.box(0.16, 0.012, 0.01, { p: [0, 0.07 + i * 0.022, -0.158] }), MID);
  b.add("metal", "chest", g.box(0.3, 0.26, 0.12, { p: [0, 0.12, 0.18] }, 0.03), DK);
  b.add("glow", "chest", g.box(0.2, 0.02, 0.02, { p: [0, 0.03, 0.242] }), "#ff4630");
  b.add("metal", "neck", g.cyl(0.05, 0.06, 0.1, { p: [0, 0.03, 0] }, 8), MID);
  // helmet with visor slit
  b.add("suit", "head", g.box(0.17, 0.17, 0.19, { p: [0, 0.1, 0] }, 0.045), Y);
  b.add("metal", "head", g.box(0.15, 0.05, 0.03, { p: [0, 0.11, -0.092] }, 0.01), DK);
  b.add("glow", "head", g.box(0.12, 0.018, 0.02, { p: [0, 0.112, -0.105] }), "#ff3a22");
  b.add("metal", "head", g.box(0.08, 0.05, 0.03, { p: [0, 0.035, -0.09] }, 0.01), DK);
  b.add("metal", "head", g.cyl(0.006, 0.006, 0.16, { p: [0.08, 0.22, 0.04] }, 4), DK);
  for (const [s, n] of SIDES) {
    b.add("suit", `sh${n}`, g.box(0.2, 0.12, 0.24, { p: [s * 0.04, 0.04, 0], r: [0, 0, -s * 0.25] }, 0.035), Y);
    b.add("metal", `sh${n}`, g.box(0.09, 0.26, 0.09, { p: [0, -0.14, 0] }, 0.02), MID);
    b.add("metal", `th${n}`, g.box(0.13, 0.38, 0.14, { p: [0, -0.2, 0] }, 0.03), MID);
    b.add("suit", `th${n}`, g.box(0.1, 0.24, 0.03, { p: [0, -0.18, -0.08] }, 0.01), Y);
    b.add("suit", `kn${n}`, g.box(0.11, 0.1, 0.08, { p: [0, 0, -0.06] }, 0.02), Y);
    b.add("suit", `kn${n}`, g.box(0.13, 0.36, 0.15, { p: [0, -0.2, -0.01] }, 0.03), Y);
    b.add("metal", `kn${n}`, g.cyl(0.018, 0.018, 0.28, { p: [0, -0.18, 0.09] }, 6), "#9aa0aa");
    b.add("metal", `ft${n}`, g.box(0.16, 0.08, 0.28, { p: [0, -0.045, -0.05] }, 0.02), DK);
  }
  // shoulder lamp (left)
  b.add("metal", "shL", g.cyl(0.042, 0.048, 0.09, { p: [-0.05, 0.13, -0.02], r: [PI / 2, 0, 0] }, 10), DK);
  b.add("glow2", "shL", g.cyl(0.036, 0.036, 0.01, { p: [-0.05, 0.13, -0.068], r: [PI / 2, 0, 0] }, 10), "#fff2c0");
  // left claw arm
  b.add("suit", "elL", g.box(0.1, 0.24, 0.11, { p: [0, -0.13, 0] }, 0.02), Y);
  b.add("metal", "haL", g.box(0.08, 0.1, 0.09, { p: [0, -0.05, 0] }, 0.02), DK);
  // right rifle arm
  b.add("metal", "elR", g.box(0.12, 0.22, 0.13, { p: [0, -0.1, 0] }, 0.025), DK);
  b.add("suit", "elR", g.box(0.06, 0.12, 0.06, { p: [0, -0.12, 0.08] }, 0.01), Y);
  b.add("metal", "elR", g.cyl(0.026, 0.026, 0.36, { p: [0, -0.38, 0] }, 8), DK);
  b.add("metal", "elR", g.cyl(0.036, 0.036, 0.06, { p: [0, -0.55, 0] }, 8), MID);
  b.add("glow", "elR", g.box(0.012, 0.14, 0.012, { p: [0.065, -0.12, 0] }), "#ff3a22");
  return {
    rig: b.build(J.top),
    J,
    mats: { suit: { rough: 0.5, metal: 0.25 }, metal: { rough: 0.45, metal: 0.4 }, glow: { color: "#ff3a22", ei: 2.8 }, glow2: { color: "#fff2c0", ei: 2.6 } },
    sparkBone: "chest",
    sparkOff: [0.08, 0.15, -0.12],
    flashColor: new THREE.Color(1.0, 0.7, 0.3),
    flashSize: 0.9,
  };
}

// ------------------------------------------------------------------ BRUTE
function buildBrute(b: RigBuilder): MachineTemplate {
  const g = b.g;
  const GR = MACHINES.brute.color;
  const DK = "#2a2d33";
  const MID = "#50555f";
  const HZ = "#e2b21e";
  const PIST = "#c8ccd3";
  const P = body(MALE, { sh: 0.36, chest: 1.8, legLen: 0.72, armLen: 1.6, neck: 0.4, head: 1 });
  const J = humanoidBones(b, P);
  b.bone("muzzle", "chest", 0, -0.35, -0.75);
  b.add("metal", "pelvis", g.box(0.36, 0.2, 0.28, { p: [0, -0.02, 0] }, 0.04), DK);
  b.add("metal", "spine", g.box(0.34, 0.24, 0.28, { p: [0, 0.08, 0] }, 0.05), MID);
  b.add("suit", "chest", g.box(0.66, 0.48, 0.46, { p: [0, 0.15, 0.02] }, 0.1), GR);
  // hazard band
  b.add("suit", "chest", g.box(0.5, 0.075, 0.02, { p: [0, 0.3, -0.215] }), HZ);
  for (let i = 0; i < 6; i++) b.add("metal", "chest", g.box(0.025, 0.09, 0.02, { p: [-0.21 + i * 0.084, 0.3, -0.222], r: [0, 0, 0.7] }), "#15161a");
  b.add("metal", "chest", g.box(0.3, 0.16, 0.03, { p: [0, 0.1, -0.235] }, 0.02), DK);
  b.add("glow", "chest", g.box(0.22, 0.025, 0.02, { p: [0, 0.1, -0.252] }), "#ff3a22");
  for (const s of [1, -1]) {
    b.add("metal", "chest", g.cyl(0.04, 0.05, 0.3, { p: [s * 0.13, 0.42, 0.18], r: [-0.3, 0, 0] }, 8), DK);
    b.add("glow2", "chest", g.cyl(0.03, 0.03, 0.01, { p: [s * 0.13, 0.57, 0.225], r: [-0.3, 0, 0] }, 8), "#ff8a2a");
  }
  // small sunken head
  b.add("metal", "neck", g.box(0.14, 0.1, 0.14, { p: [0, 0.0, -0.02] }, 0.02), MID);
  b.add("suit", "head", g.box(0.2, 0.15, 0.2, { p: [0, 0.07, -0.03] }, 0.04), GR);
  for (const s of [1, -1]) b.add("glow", "head", g.box(0.045, 0.022, 0.02, { p: [s * 0.045, 0.08, -0.135], r: [0, 0, s * 0.2] }), "#ff3a22");
  b.add("metal", "head", g.box(0.12, 0.04, 0.03, { p: [0, 0.025, -0.13] }, 0.01), DK);
  for (const [s, n] of SIDES) {
    b.add("suit", `sh${n}`, g.dome(0.2, 1.3, { p: [s * 0.04, 0.02, 0], s: [1.1, 0.85, 1.1], r: [0, 0, -s * 0.3] }, 10), GR);
    b.add("suit", `sh${n}`, g.box(0.04, 0.2, 0.2, { p: [s * 0.2, -0.04, 0], r: [0, 0, -s * 0.3] }), HZ);
    b.add("metal", `sh${n}`, g.cyl(0.075, 0.07, 0.42, { p: [0, -0.24, 0] }, 10), MID);
    b.add("metal", `sh${n}`, g.cyl(0.02, 0.02, 0.4, { p: [s * 0.03, -0.24, -0.09] }, 6), PIST);
    b.add("suit", `el${n}`, g.box(0.24, 0.44, 0.26, { p: [0, -0.24, 0] }, 0.06), GR);
    b.add("metal", `el${n}`, g.cyl(0.022, 0.022, 0.36, { p: [0, -0.22, -0.15] }, 6), PIST);
    b.add("suit", `el${n}`, g.box(0.26, 0.05, 0.28, { p: [0, -0.05, 0] }, 0.02), HZ);
    b.add("metal", `ha${n}`, g.box(0.24, 0.2, 0.26, { p: [0, -0.1, -0.01] }, 0.05), DK);
    b.add("suit", `ha${n}`, g.box(0.26, 0.06, 0.08, { p: [0, -0.15, -0.12] }, 0.02), GR);
    b.add("metal", `th${n}`, g.box(0.2, 0.32, 0.22, { p: [0, -0.16, 0] }, 0.05), MID);
    b.add("suit", `kn${n}`, g.box(0.22, 0.34, 0.25, { p: [0, -0.18, 0] }, 0.05), GR);
    b.add("metal", `kn${n}`, g.cyl(0.02, 0.02, 0.26, { p: [0, -0.16, 0.14] }, 6), PIST);
    b.add("metal", `ft${n}`, g.box(0.26, 0.1, 0.34, { p: [0, -0.04, -0.05] }, 0.03), DK);
  }
  return {
    rig: b.build(J.top),
    J,
    mats: { suit: { rough: 0.55, metal: 0.3 }, metal: { rough: 0.45, metal: 0.4 }, glow: { color: "#ff3a22", ei: 3 }, glow2: { color: "#ff8a2a", ei: 2.5 } },
    sparkBone: "chest",
    sparkOff: [-0.15, 0.3, -0.1],
    flashColor: new THREE.Color(1.0, 0.8, 0.5),
    flashSize: 1.2,
  };
}

// ------------------------------------------------------------------ WARDEN
function buildWarden(b: RigBuilder): MachineTemplate {
  const g = b.g;
  const RED = MACHINES.warden.color;
  const DRED = "#a3221f";
  const DK = "#23262c";
  const MID = "#3e434d";
  const PIST = "#b9bec7";
  const P = body(MALE, { sh: 0.4, chest: 1.9, legLen: 1.05, armLen: 1.0, neck: 0.3, head: 0.8 });
  const J = humanoidBones(b, P);
  b.bone("muzzle", "elR", 0, -0.62, 0);
  b.add("metal", "pelvis", g.box(0.46, 0.22, 0.34, { p: [0, -0.02, 0] }, 0.04), DK);
  for (const s of [1, -1]) b.add("suit", "pelvis", g.box(0.2, 0.16, 0.36, { p: [s * 0.2, -0.04, 0], r: [0, 0, s * 0.2] }, 0.03), RED);
  b.add("metal", "spine", g.cyl(0.17, 0.2, 0.22, { p: [0, 0.07, 0] }, 14), MID);
  // cockpit torso
  b.add("metal", "chest", g.box(0.74, 0.44, 0.52, { p: [0, 0.14, 0] }, 0.06), DK);
  b.add("suit", "chest", g.box(0.66, 0.2, 0.06, { p: [0, 0.27, -0.25], r: [0.35, 0, 0] }, 0.03), RED);
  b.add("suit", "chest", g.box(0.66, 0.14, 0.05, { p: [0, -0.02, -0.26], r: [-0.2, 0, 0] }, 0.02), DRED);
  for (const s of [1, -1]) b.add("suit", "chest", g.box(0.06, 0.38, 0.46, { p: [s * 0.385, 0.14, 0] }, 0.02), RED);
  b.add("metal", "chest", g.box(0.5, 0.08, 0.04, { p: [0, 0.13, -0.268] }, 0.015), "#101114");
  b.add("glow", "chest", g.box(0.44, 0.04, 0.02, { p: [0, 0.13, -0.29] }), "#ff2a1a");
  b.add("metal", "chest", g.box(0.4, 0.2, 0.1, { p: [0, 0.18, 0.3] }, 0.03), MID);
  for (let i = 0; i < 3; i++) b.add("glow2", "chest", g.box(0.08, 0.02, 0.02, { p: [-0.12 + i * 0.12, 0.1, 0.355] }), "#ff7a3a");
  // sensor head
  b.add("metal", "head", g.dome(0.12, 1.4, { p: [0, 0.03, 0] }, 12), MID);
  b.add("glow", "head", g.box(0.12, 0.025, 0.03, { p: [0, 0.07, -0.11] }), "#ff2a1a");
  for (const [s, n] of SIDES) {
    // rocket pods
    b.add("suit", `sh${n}`, g.box(0.26, 0.22, 0.32, { p: [s * 0.1, 0.2, 0.02] }, 0.03), RED);
    b.add("metal", `sh${n}`, g.box(0.24, 0.18, 0.02, { p: [s * 0.1, 0.2, -0.145] }), DK);
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        b.add("glow2", `sh${n}`, g.cyl(0.022, 0.022, 0.012, { p: [s * 0.1 + (c - 1) * 0.07, 0.24 - r * 0.08, -0.158], r: [PI / 2, 0, 0] }, 8), "#ff7a3a");
      }
    }
    b.add("metal", `sh${n}`, g.box(0.16, 0.3, 0.17, { p: [0, -0.14, 0] }, 0.03), MID);
    b.add("metal", `sh${n}`, g.cyl(0.02, 0.02, 0.26, { p: [s * 0.06, -0.14, 0.1] }, 6), PIST);
    // arm cannons
    b.add("metal", `el${n}`, g.box(0.2, 0.32, 0.22, { p: [0, -0.15, 0] }, 0.04), DK);
    b.add("suit", `el${n}`, g.box(0.22, 0.1, 0.24, { p: [0, -0.06, 0] }, 0.02), RED);
    for (const dx of [-0.045, 0.045]) {
      b.add("metal", `el${n}`, g.cyl(0.03, 0.035, 0.32, { p: [dx, -0.44, 0] }, 8), MID);
      b.add("metal", `el${n}`, g.cyl(0.04, 0.04, 0.05, { p: [dx, -0.58, 0] }, 8), DK);
    }
    // legs
    b.add("metal", `th${n}`, g.box(0.26, 0.44, 0.28, { p: [0, -0.22, 0] }, 0.05), MID);
    b.add("suit", `th${n}`, g.box(0.22, 0.3, 0.05, { p: [0, -0.2, -0.16] }, 0.02), RED);
    b.add("suit", `kn${n}`, g.box(0.2, 0.16, 0.14, { p: [0, 0.0, -0.1] }, 0.04), RED);
    b.add("metal", `kn${n}`, g.box(0.28, 0.46, 0.32, { p: [0, -0.24, 0] }, 0.05), DK);
    b.add("metal", `kn${n}`, g.cyl(0.026, 0.026, 0.36, { p: [s * 0.09, -0.22, 0.17] }, 6), PIST);
    b.add("suit", `kn${n}`, g.box(0.24, 0.12, 0.04, { p: [0, -0.34, -0.17] }, 0.015), DRED);
    b.add("metal", `ft${n}`, g.box(0.36, 0.12, 0.52, { p: [0, -0.03, -0.08] }, 0.04), DK);
    for (const dx of [-0.11, 0, 0.11]) b.add("suit", `ft${n}`, g.box(0.08, 0.07, 0.12, { p: [dx, -0.05, -0.36], r: [0.25, 0, 0] }, 0.02), RED);
  }
  return {
    rig: b.build(J.top),
    J,
    mats: { suit: { rough: 0.45, metal: 0.3 }, metal: { rough: 0.45, metal: 0.45 }, glow: { color: "#ff2a1a", ei: 3.2 }, glow2: { color: "#ff7a3a", ei: 2.4 } },
    sparkBone: "chest",
    sparkOff: [0.2, 0.25, -0.2],
    flashColor: new THREE.Color(1.0, 0.55, 0.3),
    flashSize: 1.0,
  };
}

function getTemplate(kind: MachineKind): MachineTemplate {
  let t = TEMPLATES.get(kind);
  if (!t) {
    const b = new RigBuilder(new Geo(kind === "warden" ? 16 : 10));
    t = kind === "drone" ? buildDrone(b) : kind === "trooper" ? buildTrooper(b) : kind === "brute" ? buildBrute(b) : buildWarden(b);
    TEMPLATES.set(kind, t);
  }
  return t;
}

let _flashGeo: THREE.BufferGeometry | null = null;
function flashGeo(): THREE.BufferGeometry {
  if (!_flashGeo) {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const p = new THREE.PlaneGeometry(0.1, 0.32);
      p.translate(0, -0.12, 0);
      p.rotateY((i * PI) / 3);
      parts.push(p);
    }
    const disc = new THREE.CircleGeometry(0.08, 10);
    disc.rotateX(PI / 2);
    parts.push(disc);
    for (const p of parts) p.deleteAttribute("uv");
    let n = 0;
    for (const p of parts) n += p.getAttribute("position").count;
    const pos = new Float32Array(n * 3);
    const idx: number[] = [];
    let off = 0;
    for (const p of parts) {
      pos.set(p.getAttribute("position").array as Float32Array, off * 3);
      const ix = p.index;
      if (ix) for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + off);
      off += p.getAttribute("position").count;
      p.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    _flashGeo = g;
  }
  return _flashGeo;
}

let _sparkGeo: THREE.BufferGeometry | null = null;
function sparkGeo(): THREE.BufferGeometry {
  if (!_sparkGeo) {
    const g = new THREE.BufferGeometry();
    const pos: number[] = [];
    let seed = 11;
    const r = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647 - 0.5;
    };
    for (let i = 0; i < 14; i++) {
      const cx = r() * 0.1;
      const cy = r() * 0.1;
      const cz = r() * 0.1;
      const dx = r() * 0.12;
      const dy = Math.abs(r()) * 0.16;
      const dz = r() * 0.12;
      pos.push(cx, cy, cz, cx + dx, cy + dy, cz + dz, cx + dx * 0.5 + 0.008, cy + dy * 0.5, cz + dz * 0.5 + 0.008);
    }
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    _sparkGeo = g;
  }
  return _sparkGeo;
}

const ICE = new THREE.Color(0.6, 0.85, 1.15);

export class MachineModel {
  readonly root: THREE.Group;
  readonly kind: MachineKind;

  private readonly scaler = new THREE.Group();
  private readonly tpl: MachineTemplate;
  private readonly rig: RigInstance;
  private readonly bone: (n: string) => THREE.Bone;
  private readonly mats: Partial<Record<MatKey, THREE.MeshStandardMaterial>> = {};
  private readonly baseColor: Partial<Record<MatKey, THREE.Color>> = {};
  private readonly glowBase: Array<{ m: THREE.MeshStandardMaterial; ei: number }> = [];
  private readonly extra: THREE.Material[] = [];
  private readonly muzzle: THREE.Bone;
  private readonly flash: THREE.Mesh;
  private readonly sparks: THREE.Mesh;
  private readonly pelvisRest: THREE.Vector3 | null;
  private stun: THREE.Mesh | null = null;
  private readonly seed = Math.random() * 100;
  private t = 0;
  private at = 0;
  private phase = 0;
  private fireT = 99;
  private walkW = 0;
  private sparkTick = 0;
  private readonly rot = new Map<string, THREE.Vector3>();

  constructor(kind: MachineKind) {
    this.kind = kind;
    this.root = new THREE.Group();
    this.root.name = `machine:${kind}`;
    this.tpl = getTemplate(kind);
    for (const k of MAT_KEYS) {
      if (!this.tpl.rig.geoms[k]) continue;
      const m = makeMat(k, this.tpl.mats[k] ?? {});
      this.mats[k] = m;
      this.baseColor[k] = m.color.clone();
      if (k === "glow" || k === "glow2") this.glowBase.push({ m, ei: m.emissiveIntensity });
    }
    const top = this.tpl.rig.top;
    const sphere = new THREE.Sphere(new THREE.Vector3(0, top * 0.5, 0), top * 0.9);
    this.rig = instantiate(this.tpl.rig, this.scaler, this.mats, sphere);
    const cfg = MACHINES[kind];
    this.scaler.scale.setScalar(cfg.height / top);
    this.root.add(this.scaler);
    this.bone = (n) => {
      const b = this.rig.byName.get(n);
      if (!b) throw new Error(`MachineModel: bone ${n}`);
      return b;
    };
    this.pelvisRest = this.rig.byName.get("pelvis")?.position.clone() ?? null;
    this.muzzle = this.bone("muzzle");

    const fm = new THREE.MeshBasicMaterial({
      color: this.tpl.flashColor.clone().multiplyScalar(3),
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.extra.push(fm);
    this.flash = new THREE.Mesh(flashGeo(), fm);
    this.flash.visible = false;
    this.flash.scale.setScalar(this.tpl.flashSize);
    this.muzzle.add(this.flash);

    const sm = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 1.6, 0.6),
      side: THREE.DoubleSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.extra.push(sm);
    this.sparks = new THREE.Mesh(sparkGeo(), sm);
    this.sparks.visible = false;
    const so = this.tpl.sparkOff;
    this.sparks.position.set(so[0], so[1], so[2]);
    this.bone(this.tpl.sparkBone).add(this.sparks);
    this.update(0, { speed: 0, flags: 0, hpFrac: 1 });
    this.root.updateMatrixWorld(true);
  }

  // ------------------------------------------------------------------ API
  update(dt: number, s: MachineAnimState): void {
    dt = clamp(dt, 0, 0.1);
    const f = s.flags | 0;
    const frozen = (f & FLAG.FREEZE) !== 0;
    const stunned = (f & FLAG.STUN) !== 0;
    this.t += dt;
    const adt = frozen ? 0 : dt * (f & FLAG.SLOW ? 0.6 : 1);
    this.at += adt;
    this.fireT += adt;
    const sp = frozen ? 0 : Math.max(0, s.speed);
    for (const v of this.rot.values()) v.set(0, 0, 0);
    if (this.kind === "drone") this.animDrone(adt, sp, stunned);
    else this.animWalker(adt, sp, stunned);
    for (const [n, v] of this.rot) {
      const b = this.rig.byName.get(n);
      if (b) b.rotation.set(v.x, v.y, v.z);
    }

    // muzzle flash
    const fl = this.fireT < 0.07;
    this.flash.visible = fl;
    if (fl) {
      this.flash.rotation.y = Math.random() * PI;
      this.flash.scale.setScalar(this.tpl.flashSize * (0.8 + Math.random() * 0.5));
    }

    // statuses: freeze tint, burn flicker, damage flicker
    const burn = (f & FLAG.BURN) !== 0;
    const e = new THREE.Color(0, 0, 0);
    if (burn) {
      const k = 0.5 + 0.3 * Math.sin(this.t * 23) + 0.2 * Math.sin(this.t * 37);
      e.setRGB(0.8 * k, 0.26 * k, 0.03 * k);
    }
    if (frozen) e.add(new THREE.Color(0.04, 0.12, 0.22));
    for (const k of ["suit", "metal"] as const) {
      const m = this.mats[k];
      if (!m) continue;
      m.color.copy(this.baseColor[k] ?? m.color);
      if (frozen) m.color.multiply(ICE);
      m.emissive.copy(e);
    }
    const hp = clamp(s.hpFrac, 0, 1);
    const dmg = hp < 0.35 ? (0.35 - hp) / 0.35 : 0;
    for (const g of this.glowBase) {
      let k = 1;
      if (dmg > 0 && Math.random() < 0.12 + dmg * 0.3) k *= 0.15;
      if (stunned) k *= Math.random() < 0.5 ? 0.2 : 1.2;
      if (frozen) k *= 0.5;
      g.m.emissiveIntensity = g.ei * k;
    }
    this.sparkTick -= dt;
    if (this.sparkTick <= 0) {
      this.sparkTick = 0.05;
      const on = dmg > 0 && Math.random() < 0.25 + dmg * 0.6;
      this.sparks.visible = on;
      if (on) {
        this.sparks.rotation.set(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3);
        this.sparks.scale.setScalar(0.7 + Math.random() * 0.8);
      }
    }
    if (stunned && !this.stun) {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 0.6) });
      this.extra.push(m);
      this.stun = new THREE.Mesh(statusStars(), m);
      const top = this.tpl.rig.top;
      this.stun.position.set(0, top * 1.05, 0);
      this.stun.scale.setScalar(top * 0.9);
      this.scaler.add(this.stun);
    }
    if (this.stun) {
      this.stun.visible = stunned;
      if (stunned) this.stun.rotation.y += dt * 5;
    }
  }

  triggerFire(): void {
    this.fireT = 0;
  }

  getMuzzleWorld(out: THREE.Vector3): THREE.Vector3 {
    return this.muzzle.localToWorld(out.set(0, 0, 0));
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const m of Object.values(this.mats)) m?.dispose();
    for (const m of this.extra) m.dispose();
    this.rig.skeleton.dispose();
  }

  // ------------------------------------------------------------ animation
  private R(n: string, x: number, y = 0, z = 0): void {
    let v = this.rot.get(n);
    if (!v) {
      v = new THREE.Vector3();
      this.rot.set(n, v);
    }
    v.set(x, y, z);
  }

  private animDrone(adt: number, sp: number, stunned: boolean): void {
    const t = this.at + this.seed;
    const body = this.bone("body");
    body.position.y = 0.42 + 0.045 * Math.sin(t * 2.6) + (stunned ? -0.03 : 0);
    const tilt = -clamp(sp * 0.022, 0, 0.38);
    const fire = this.fireT < 0.25 ? 1 - this.fireT / 0.25 : 0;
    this.R("body", tilt + 0.12 * fire + (stunned ? 0.2 * Math.sin(this.t * 17) : 0), 0, 0.05 * Math.sin(t * 1.7) + (stunned ? 0.25 * Math.sin(this.t * 13) : 0));
    const spin = this.at * (38 + sp * 2);
    for (let i = 0; i < 4; i++) this.R(`rotor${i}`, 0, i % 3 === 0 ? spin : -spin, 0);
    const gun = this.bone("gun");
    gun.position.z = -0.17 + 0.05 * fire;
    void adt;
  }

  private animWalker(adt: number, sp: number, stunned: boolean): void {
    const J = this.tpl.J as Joints;
    const k = this.kind;
    const heavy = k === "warden";
    const brute = k === "brute";
    const height = MACHINES[k].height;
    const stride = height * (heavy ? 0.75 : brute ? 0.9 : 1.1);
    const freq = Math.min(sp / stride, heavy ? 0.8 : 2.4);
    this.phase += adt * freq * PI * 2;
    this.walkW = damp(this.walkW, sp > 0.2 ? 1 : 0, 6, adt);
    const w = this.walkW;
    const p = this.phase;
    const s1 = Math.sin(p);
    const t = this.at + this.seed;
    const br = Math.sin(t * 1.6);
    const fire = this.fireT;
    let leanX = 0;
    let dropAdd = 0;

    // legs
    const legA = (brute ? 0.4 : heavy ? 0.38 : 0.5) * w;
    const thR = legA * s1;
    const thL = -legA * s1;
    const kb = (heavy ? 0.7 : 0.9) * w;
    const knR = -kb * Math.max(0, Math.cos(p + 0.35)) - 0.05;
    const knL = -kb * Math.max(0, Math.cos(p + PI + 0.35)) - 0.05;
    const splay = heavy ? 0.13 : 0.04;
    this.R("thR", thR, 0, splay);
    this.R("thL", thL, 0, -splay);
    this.R("knR", knR);
    this.R("knL", knL);

    if (k === "trooper") {
      const kick = fire < 0.15 ? 1 - fire / 0.15 : 0;
      const aim = fire < 1.2 ? 1 : 0.6;
      this.R("spine", -0.05 * w, 0.08 * s1 * w, 0);
      this.R("chest", 0.02 * br, 0.1, 0);
      this.R("shR", lerp(0.9, 1.5, aim) - 0.12 * kick, 0, 0.05);
      this.R("elR", lerp(0.5, 0.05, aim) + 0.08 * kick);
      this.R("shL", 0.3 * s1 * w + 0.25, 0, -0.15);
      this.R("elL", 0.5 + 0.2 * w);
      this.R("head", 0, -0.1, 0);
    } else if (brute) {
      // knuckle-walking crusher; triggerFire = raise both fists and slam
      leanX = -0.55;
      const u = fire / 0.8;
      let armX = 0.62 - 0.32 * s1 * w;
      let armXL = 0.62 + 0.32 * s1 * w;
      let el = 0.25;
      if (u < 1) {
        const up = s01(u / 0.5);
        const down = s01((u - 0.55) / 0.12);
        const rel = s01((u - 0.75) / 0.25);
        const a = lerp(lerp(0.62, 2.9, up), 0.75, down);
        armX = lerp(a, armX, rel);
        armXL = armX;
        el = lerp(lerp(0.25, 0.7, up), 0.15, down);
        leanX = lerp(lerp(-0.55, -0.1, up), -0.8, down);
        leanX = lerp(leanX, -0.55, rel);
        dropAdd = 0.08 * down * (1 - rel);
      }
      this.R("spine", leanX * 0.6, 0.06 * s1 * w, 0.03 * s1 * w);
      this.R("chest", leanX * 0.4 + 0.02 * br);
      this.R("neck", -leanX * 0.6);
      this.R("head", -leanX * 0.3);
      this.R("shR", armX, 0, 0.18);
      this.R("shL", armXL, 0, -0.18);
      this.R("elR", el);
      this.R("elL", el);
      this.R("haR", -0.3);
      this.R("haL", -0.3);
    } else {
      // warden: heavy stomping mech, cannons forward
      const kick = fire < 0.25 ? 1 - fire / 0.25 : 0;
      this.R("spine", -0.04, 0.07 * s1 * w, 0.03 * s1 * w);
      this.R("chest", 0.015 * br + 0.06 * kick);
      this.R("shR", 1.3 - 0.2 * kick, 0, 0.12);
      this.R("shL", 1.3 - 0.1 * kick, 0, -0.12);
      this.R("elR", 0.25 + 0.15 * kick);
      this.R("elL", 0.25);
      this.R("head", 0.05 * Math.sin(t * 0.7), 0.3 * Math.sin(t * 0.4), 0);
    }
    if (stunned) {
      this.R("head", 0.2 * Math.sin(this.t * 9), 0, 0.2 * Math.sin(this.t * 7));
      const sp2 = this.rot.get("spine");
      if (sp2) sp2.z += 0.08 * Math.sin(this.t * 11);
    }
    // ground contact: keep the planted foot on the floor, soles flat
    const legH = (th: number, kn: number) => {
      const a = J.thighL * Math.cos(th);
      return Math.max(a, a + J.shinL * Math.cos(th + kn));
    };
    const drop = J.thighL + J.shinL - Math.max(legH(thR, knR), legH(thL, knL));
    this.R("ftR", -(thR + knR), 0, -splay);
    this.R("ftL", -(thL + knL), 0, splay);
    const pel = this.bone("pelvis");
    if (this.pelvisRest) {
      const stomp = heavy ? 0.03 * Math.abs(Math.cos(p)) * w : 0;
      pel.position.copy(this.pelvisRest);
      pel.position.y += -drop - dropAdd - stomp + (brute ? -0.05 : 0) + 0.015 * w * Math.cos(2 * p);
    }
    this.R("pelvis", brute ? 0 : -0.02 * w, (heavy ? 0.05 : 0.08) * -s1 * w, (heavy ? 0.04 : 0.02) * s1 * w);
  }
}
