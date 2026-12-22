// Shared humanoid skeleton + stylised base anatomy (lathed muscle forms) that
// every hero design builds on. All values are NOMINAL units for a ~1.8 m
// figure; HeroModel scales the finished rig to the configured hero height.

import * as THREE from "three";
import { type Prof, profR, scaleProf, twoSided } from "./geom";
import type { MatKey, RigBuilder, Weights } from "./rig";

export interface BodyP {
  /** Shoulder joint half-width. */
  sh: number;
  /** Chest radius multiplier. */
  chest: number;
  /** Chest depth / width ratio. */
  chestD: number;
  waist: number;
  hip: number;
  arm: number;
  fore: number;
  leg: number;
  shin: number;
  head: number;
  legLen: number;
  armLen: number;
  fist: number;
  neck: number;
  foot: number;
}

export const MALE: BodyP = {
  sh: 0.205, chest: 1, chestD: 0.66, waist: 1, hip: 1, arm: 1, fore: 1, leg: 1, shin: 1,
  head: 1, legLen: 1, armLen: 1, fist: 1, neck: 1, foot: 1,
};
export const FEMALE: BodyP = {
  sh: 0.185, chest: 0.9, chestD: 0.68, waist: 0.84, hip: 1.05, arm: 0.84, fore: 0.85, leg: 0.95, shin: 0.9,
  head: 0.97, legLen: 1.04, armLen: 0.98, fist: 0.86, neck: 1.08, foot: 0.9,
};
export function body(base: BodyP, o: Partial<BodyP>): BodyP {
  return { ...base, ...o };
}

// Base profiles (top-down [radius, y]) relative to their bone.
const TORSO: Prof = [
  [0, 0.3], [0.062, 0.292], [0.118, 0.266], [0.158, 0.236], [0.173, 0.19], [0.171, 0.12], [0.161, 0.04],
  [0.146, -0.04], [0.136, -0.1], [0, -0.13],
];
const ABDO: Prof = [[0, 0.21], [0.13, 0.2], [0.134, 0.12], [0.129, 0.04], [0.134, -0.04], [0, -0.07]];
const PELV: Prof = [[0, 0.075], [0.13, 0.065], [0.141, 0.0], [0.138, -0.05], [0.112, -0.094], [0.058, -0.118], [0, -0.125]];
export const HEAD_PROF: Prof = [
  [0, 0.245], [0.055, 0.237], [0.092, 0.205], [0.103, 0.155], [0.099, 0.1], [0.086, 0.05], [0.062, 0.014],
  [0.032, -0.004], [0, -0.01],
];
const UPPER: Prof = [[0, 0.035], [0.057, 0.022], [0.062, -0.04], [0.061, -0.1], [0.053, -0.19], [0.045, -0.26], [0.036, -0.295], [0, -0.31]];
const FORE: Prof = [[0, 0.025], [0.04, 0.015], [0.049, -0.045], [0.046, -0.11], [0.036, -0.21], [0.031, -0.255], [0, -0.27]];
const THIGH: Prof = [[0, 0.08], [0.074, 0.064], [0.093, -0.02], [0.09, -0.12], [0.076, -0.28], [0.059, -0.41], [0.05, -0.45], [0, -0.47]];
const SHIN: Prof = [[0, 0.035], [0.05, 0.025], [0.058, -0.06], [0.056, -0.12], [0.045, -0.25], [0.036, -0.37], [0.034, -0.41], [0, -0.43]];

export const HEAD_DZ = 1.1;
export const HEAD_SHIFT = -0.008;

export interface Joints {
  P: BodyP;
  top: number;
  ankleY: number;
  thighL: number;
  shinL: number;
  upperL: number;
  foreL: number;
  hipX: number;
  torso: Prof;
  abdo: Prof;
  pelv: Prof;
  upper: Prof;
  fore: Prof;
  thigh: Prof;
  shin: Prof;
  dz: number;
  /** Front surface z of the torso (chest-bone local y). */
  chestFront(y: number): number;
  abdoFront(y: number): number;
  pelvFront(y: number): number;
  /** Point on the chest surface: theta 0 = front, + = toward the hero's right (+X). */
  chestSurf(theta: number, y: number, off?: number): [number, number, number];
  abdoSurf(theta: number, y: number, off?: number): [number, number, number];
  limbSurf(p: Prof, theta: number, y: number, off?: number): [number, number, number];
}

/** Create the standard humanoid bones and return the joint metrics. */
export function humanoidBones(b: RigBuilder, P: BodyP): Joints {
  const ankleY = 0.085;
  const shinL = 0.42 * P.legLen;
  const thighL = 0.45 * P.legLen;
  const hipY = ankleY + shinL + thighL;
  const upperL = 0.29 * P.armLen;
  const foreL = 0.26 * P.armLen;
  const hipX = Math.max(0.085 * P.hip, 0.08 * P.leg);
  b.bone("pelvis", null, 0, hipY + 0.05, 0);
  b.bone("spine", "pelvis", 0, 0.11, 0);
  b.bone("chest", "spine", 0, 0.17, 0);
  b.bone("neck", "chest", 0, 0.26 + 0.02 * (P.chest - 1), 0);
  b.bone("head", "neck", 0, 0.075 * P.neck, 0, P.head);
  for (const [s, n] of [[1, "R"], [-1, "L"]] as const) {
    b.bone(`sh${n}`, "chest", s * P.sh, 0.2 + 0.015 * (P.chest - 1), 0);
    b.bone(`el${n}`, `sh${n}`, 0, -upperL, 0);
    b.bone(`ha${n}`, `el${n}`, 0, -foreL, 0, P.fist);
    b.bone(`th${n}`, "pelvis", s * hipX, -0.05, 0);
    b.bone(`kn${n}`, `th${n}`, 0, -thighL, 0);
    b.bone(`ft${n}`, `kn${n}`, 0, -shinL, 0);
  }
  const top = b.rest("head").y + 0.245 * P.head;
  const torso = scaleProf(TORSO, P.chest);
  const abdo = scaleProf(ABDO, P.waist);
  const pelv = scaleProf(PELV, P.hip);
  const upper = scaleProf(UPPER, P.arm, P.armLen);
  const fore = scaleProf(FORE, P.fore, P.armLen);
  const thigh = scaleProf(THIGH, P.leg, P.legLen);
  const shin = scaleProf(SHIN, P.shin, P.legLen);
  const dz = P.chestD;
  const surf = (p: Prof, zs: number, theta: number, y: number, off = 0.004): [number, number, number] => {
    const r = profR(p, y) + off;
    return [Math.sin(theta) * r, y, -Math.cos(theta) * r * zs];
  };
  return {
    P, top, ankleY, thighL, shinL, upperL, foreL, hipX, torso, abdo, pelv, upper, fore, thigh, shin, dz,
    chestFront: (y) => -profR(torso, y) * dz,
    abdoFront: (y) => -profR(abdo, y) * dz * 1.05,
    pelvFront: (y) => -profR(pelv, y) * 0.74,
    chestSurf: (th, y, off) => surf(torso, dz, th, y, off),
    abdoSurf: (th, y, off) => surf(abdo, dz * 1.05, th, y, off),
    limbSurf: (p, th, y, off) => surf(p, 1, th, y, off),
  };
}

export type Paint = readonly [MatKey, string];

export interface Regions {
  pelvis: Paint;
  abdomen: Paint;
  torso: Paint;
  neck: Paint;
  head: Paint;
  deltoid: Paint;
  upperArm: Paint;
  forearm: Paint;
  hand: Paint;
  thigh: Paint;
  shin: Paint;
  foot: Paint;
  /** null = no pec forms (armoured chests). */
  pecs?: Paint | null;
  /** Skip the default head form (designs that build their own). */
  noHead?: boolean;
  noFeet?: boolean;
  noHands?: boolean;
}

export function regions(def: Paint, o: Partial<Regions> = {}): Regions {
  return {
    pelvis: def, abdomen: def, torso: def, neck: def, head: def, deltoid: def, upperArm: def,
    forearm: def, hand: def, thigh: def, shin: def, foot: def, pecs: def, ...o,
  };
}

/** Lathed stylised anatomy for the standard humanoid bones. */
export function humanoidBody(b: RigBuilder, J: Joints, R: Regions): void {
  const g = b.g;
  const P = J.P;
  b.add(R.pelvis[0], "pelvis", g.lathe(J.pelv, { s: [1, 1, 0.74] }), R.pelvis[1]);
  b.add(R.abdomen[0], "spine", g.lathe(J.abdo, { s: [1, 1, J.dz * 1.05] }), R.abdomen[1]);
  b.add(R.torso[0], "chest", g.lathe(J.torso, { s: [1, 1, J.dz] }), R.torso[1]);
  if (R.pecs) {
    for (const s of [1, -1]) {
      const y = 0.135;
      b.add(R.pecs[0], "chest", g.ell(0.082 * P.chest, 0.05 * P.chest, 0.028 * P.chest, {
        p: [s * 0.068 * P.chest, y, J.chestFront(y) + 0.02 * P.chest],
        r: [0.05, -s * 0.25, s * 0.18],
      }), R.pecs[1]);
    }
  }
  const nr = 0.058 * Math.sqrt(P.chest);
  b.add(R.neck[0], "neck", g.cyl(nr * 0.95, nr, 0.13, { p: [0, 0.04, 0] }), R.neck[1]);
  if (!R.noHead) b.add(R.head[0], "head", g.lathe(HEAD_PROF, { s: [1, 1, HEAD_DZ], p: [0, 0, HEAD_SHIFT] }), R.head[1]);
  for (const [s, n] of [[1, "R"], [-1, "L"]] as const) {
    b.add(R.deltoid[0], `sh${n}`, g.ell(0.071 * P.arm, 0.064 * P.arm, 0.074 * P.arm, { p: [s * 0.01, -0.008, 0] }), R.deltoid[1]);
    b.add(R.upperArm[0], `sh${n}`, g.lathe(J.upper, { s: [1, 1, 0.95] }), R.upperArm[1]);
    b.add(R.forearm[0], `el${n}`, g.lathe(J.fore, { s: [1, 1, 0.92] }), R.forearm[1]);
    if (!R.noHands) {
      b.add(R.hand[0], `ha${n}`, g.box(0.07, 0.1, 0.085, { p: [0, -0.055, -0.004] }, 0.022), R.hand[1]);
      b.add(R.hand[0], `ha${n}`, g.box(0.03, 0.055, 0.032, { p: [-s * 0.026, -0.04, -0.04], r: [0.2, 0, s * 0.25] }, 0.012), R.hand[1]);
    }
    b.add(R.thigh[0], `th${n}`, g.lathe(J.thigh, { s: [1, 1, 0.96] }), R.thigh[1]);
    b.add(R.shin[0], `kn${n}`, g.lathe(J.shin, { s: [1, 1, 0.95] }), R.shin[1]);
    if (!R.noFeet) {
      const f = P.foot;
      b.add(R.foot[0], `ft${n}`, g.box(0.098 * f, 0.09, 0.245 * f, { p: [0, -0.038, -0.055 * f] }, 0.032), R.foot[1]);
    }
  }
}

/** Standard team-colour bands on both upper arms. */
export function teamBands(b: RigBuilder, J: Joints, y = -0.12): void {
  const r = profR(J.upper, y) + 0.006;
  for (const n of ["R", "L"]) {
    b.add("team", `sh${n}`, b.g.cyl(r, r, 0.035, { p: [0, y, 0] }, b.g.seg, true), "#ffffff");
  }
  // inner side too (open cylinder seen from inside when arm crosses)
}

export interface CapeOpts {
  len: number;
  wTop: number;
  wBot: number;
  /** World-rest z of the cape top (behind the back). */
  z: number;
  /** Chest-local y of the attachment. */
  y: number;
  curve: number;
  flare: number;
  jag: number;
  mat: MatKey;
  color: string;
  /** Optional second colour band along the bottom edge. */
  hem?: { mat: MatKey; color: string; h: number };
  /** Flame-tongue outline instead of a straight hem. */
  flame?: boolean;
}

/** A three-bone cape hanging from the back of the chest, smoothly skinned. */
export function addCape(b: RigBuilder, o: CapeOpts): void {
  const chest = b.rest("chest");
  b.bone("cape0", "chest", 0, o.y, o.z);
  b.bone("cape1", "cape0", 0, -o.len / 3, 0);
  b.bone("cape2", "cape1", 0, -o.len / 3, 0);
  const i0 = b.idx("cape0");
  const topY = chest.y + o.y;
  const ws = 8;
  const hs = 10;
  const mk = (y0: number, y1: number, jagged: boolean): THREE.BufferGeometry => {
    const geo = new THREE.PlaneGeometry(1, 1, ws, hs);
    const pos = geo.getAttribute("position") as THREE.BufferAttribute;
    for (let v = 0; v < pos.count; v++) {
      const u = pos.getX(v) + 0.5; // 0..1 across
      const t = 0.5 - pos.getY(v); // 0 top .. 1 bottom
      const d = y0 + (y1 - y0) * t;
      const half = (o.wTop + (o.wBot - o.wTop) * d) / 2;
      const x = (u * 2 - 1) * half;
      let y = topY - d * o.len;
      if (jagged && t > 0.999) {
        const col = Math.round(u * ws);
        y += col % 2 === 0 ? 0 : o.jag;
        if (o.flame) y += o.jag * 0.8 * Math.sin(u * Math.PI * 3.3) - o.jag * 0.4;
      }
      if (o.flame && t > 0.5) {
        y += Math.sin(u * 17 + t * 3) * 0.03 * t;
      }
      const z = chest.z + o.z + d * o.flare - o.curve * (x / Math.max(half, 1e-3)) ** 2 * (1 - 0.4 * d);
      pos.setXYZ(v, x, y, z);
    }
    geo.computeVertexNormals();
    return twoSided(geo);
  };
  const weight = (p: THREE.Vector3, out: Weights) => {
    const d = THREE.MathUtils.clamp((topY - p.y) / o.len, 0, 1);
    const u = d * 3 - 0.5;
    const k = Math.floor(u);
    const f = u - k;
    const a = THREE.MathUtils.clamp(k, 0, 2);
    const c = THREE.MathUtils.clamp(k + 1, 0, 2);
    out[0] = i0 + a;
    out[1] = 1 - f;
    out[2] = i0 + c;
    out[3] = f;
  };
  if (o.hem) {
    const split = 1 - o.hem.h / o.len;
    b.addW(o.mat, mk(0, split, false), o.color, weight);
    b.addW(o.hem.mat, mk(split, 1, true), o.hem.color, weight);
  } else {
    b.addW(o.mat, mk(0, 1, true), o.color, weight);
  }
}

/** Glowing almond eyes on the face (head-local). */
export function eyes(
  b: RigBuilder,
  mat: MatKey,
  color: string,
  o: { y?: number; x?: number; w?: number; h?: number; tilt?: number; z?: number } = {},
): void {
  const y = o.y ?? 0.135;
  const x = o.x ?? 0.038;
  const w = o.w ?? 0.026;
  const h = o.h ?? 0.011;
  const z = o.z ?? -0.111;
  for (const s of [1, -1]) {
    b.add(mat, "head", b.g.ell(w, h, 0.012, { p: [s * x, y, z], r: [0, -s * 0.38, -s * (o.tilt ?? 0.18)] }, 8), color);
  }
}
