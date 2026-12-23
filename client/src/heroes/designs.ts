// The thirteen ORIGINAL SKYLINE TITANS hero designs. Each design builds the
// shared humanoid skeleton + base anatomy, then layers its own armour, cloth,
// crystal and emissive detail. Colours come from the shared hero config.

import { HEROES, type HeroId } from "@st/shared";
import { addCape, body, eyes, FEMALE, HEAD_DZ, HEAD_PROF, HEAD_SHIFT, humanoidBody, humanoidBones, type Joints, MALE, regions, teamBands } from "./body";
import type { JetMount } from "./fx";
import { type Geo, type Prof, profR, type Pts2, type TF, twoSided, type V3, xf } from "./geom";
import type { MatKey, MatSpec, RigBuilder } from "./rig";

export type FlyArms = "sides" | "forward" | "oneForward";
export type FxKind = "thrusters" | "sparks" | "flameHair" | "flameJets" | "wind" | "orbs" | "halo" | "wings";
export type Mount = "chest" | "wristL" | "wristR" | "podL" | "podR" | "back";
export interface MountDef {
  bone: string;
  p: V3;
}

export interface Style {
  fly: FlyArms;
  /** 0..1 hunched brute posture. */
  hunch: number;
  heavy: boolean;
  /** Idle arm abduction (radians). */
  armsOut: number;
  /** Holds a bow in the left hand. */
  bow: boolean;
  flicker: "fire" | "electric" | null;
}

export interface Design {
  J: Joints;
  mats: Partial<Record<MatKey, MatSpec>>;
  style: Style;
  fx: FxKind[];
  /** Thruster nozzles for the "thrusters" / "flameJets" fx. */
  jets?: JetMount[];
  /** Weapon mounts (defaults are derived from the skeleton). */
  mounts?: Partial<Record<Mount, MountDef>>;
  /** Folding shoulder pods + wrist lasers (bones podR/podL/lzR/lzL). */
  gadgets?: boolean;
}

const STYLE: Style = { fly: "forward", hunch: 0, heavy: false, armsOut: 0.13, bow: false, flicker: null };
const PI = Math.PI;
const SIDES = [[1, "R"], [-1, "L"]] as const;

/** Sub-profile between y0 > y1 sampled from p and pushed out by `add`. */
function band(p: Prof, y0: number, y1: number, add: number, n = 5): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i <= n; i++) {
    const y = y0 + (y1 - y0) * (i / n);
    out.push([profR(p, y) + add, y]);
  }
  return out;
}

function mirror(pts: Pts2): Array<[number, number]> {
  return pts.map(([x, y]) => [-x, y] as [number, number]).reverse();
}

function grow(pts: Pts2, k: number): Array<[number, number]> {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of pts) {
    cx += x / pts.length;
    cy += y / pts.length;
  }
  return pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k] as [number, number]);
}

const backZ = (J: Joints, y: number) => -J.chestFront(y);

export interface PlateOpts {
  /** Plate thickness. */
  th?: number;
  /** Edge bevel. */
  bev?: number;
  /** Profile samples between the bevels. */
  n?: number;
  /** Lathe segments across the arc. */
  seg?: number;
  t?: TF;
}

/**
 * Thick bevelled armour plate following profile p between y0 > y1, offset by
 * `off` from the surface: a partial lathe of a closed outline (outer face,
 * bevelled top/bottom edges, inner face), centred on `ctr` with arc `w`.
 */
function plate(g: Geo, p: Prof, y0: number, y1: number, off: number, ctr: number, w: number, o: PlateOpts = {}) {
  const th = o.th ?? 0.012;
  const bev = o.bev ?? Math.min(0.007, (y0 - y1) * 0.22, th * 0.6);
  const n = o.n ?? 4;
  const r = (y: number) => profR(p, y) + off;
  const pts: Array<[number, number]> = [];
  pts.push([r(y0) - th, y0]);
  pts.push([r(y0) - bev, y0]);
  for (let i = 0; i <= n; i++) {
    const y = y0 - bev + (y1 + bev - (y0 - bev)) * (i / n);
    pts.push([r(y), y]);
  }
  pts.push([r(y1) - bev, y1]);
  pts.push([r(y1) - th, y1]);
  pts.push([r(y0) - th, y0]);
  return g.shell(pts, ctr, w, o.t, o.seg ?? 6);
}

/** Add a bevelled armour plate to a bone (module-level shorthand for plate()). */
function pl0(b: RigBuilder, mat: MatKey, bone: string, p: Prof, y0: number, y1: number, off: number, ctr: number, w: number, col: string, o: PlateOpts = {}): void {
  b.add(mat, bone, plate(b.g, p, y0, y1, off, ctr, w, o), col);
}

// ---------------------------------------------------------------- AEGIS
// Layered powered armour over a dark flexible undersuit: every plate is a
// thick bevelled shell with real gaps (panel lines) so the undersuit shows at
// the seams and joints. Back pack carries twin shoulder-blade thrusters and two
// folding missile pods (own bones), the forearm housings carry wrist lasers.
function aegis(b: RigBuilder): Design {
  const c = HEROES.aegis;
  const g = b.g;
  const P = body(MALE, { sh: 0.215, chest: 1.05, arm: 1.06, fore: 1.12, leg: 1.05, shin: 1.08, foot: 1.12 });
  const J = humanoidBones(b, P);
  const GM = "#5a6880"; // gunmetal plates (lighter than the base colour so plates read against the undersuit)
  const SIL = c.accent; // brushed silver
  const MID = "#77839a";
  const DK = "#171b22"; // recesses / undersuit
  const UND = "#262b34";
  const RED = "#c3242a";
  const GL = c.glow;
  humanoidBody(b, J, regions(["suit", UND], {
    hand: ["metal", GM], pecs: null, noHead: true, noFeet: true,
  }));
  const dzS: TF = { s: [1, 1, J.dz] };
  const dzA: TF = { s: [1, 1, J.dz * 1.05] };
  const dzP: TF = { s: [1, 1, 0.74] };
  const pl = (bone: string, p: Prof, y0: number, y1: number, off: number, ctr: number, w: number, col: string, o: PlateOpts = {}) =>
    b.add("metal", bone, plate(g, p, y0, y1, off, ctr, w, o), col);

  // ---- torso: split pec plates, rib plates, flanks, back plate
  for (const s of [1, -1]) {
    pl("chest", J.torso, 0.262, 0.122, 0.02, s * 0.62, 1.16, SIL, { t: dzS, th: 0.016, seg: 7 });
    pl("chest", J.torso, 0.108, -0.035, 0.017, s * 0.56, 1.02, GM, { t: dzS, seg: 6 });
    pl("chest", J.torso, 0.2, -0.06, 0.013, s * 1.5, 0.72, MID, { t: dzS, seg: 4 });
    pl("chest", J.torso, 0.297, 0.252, 0.016, s * 0.95, 0.95, GM, { t: dzS, seg: 5, th: 0.01 });
    // cyan accent seam under the pec plates
    b.add("glow", "chest", g.tube([0.2, 0.45, 0.7, 0.95].map((t) => J.chestSurf(s * t, 0.116 + 0.01 * t, 0.008)), 0.0035, undefined, 3), GL);
  }
  pl("chest", J.torso, 0.27, -0.07, 0.018, PI, 2.3, GM, { t: dzS, seg: 9, th: 0.016 });
  // gorget rings
  b.add("metal", "chest", g.lathe([[0.072, 0.335], [0.084, 0.322], [0.104, 0.3], [0.118, 0.28], [0.108, 0.28]], { s: [1, 1, 0.92] }, 14), GM);
  b.add("metal", "chest", g.torus(0.09, 0.007, { p: [0, 0.322, 0], r: [PI / 2, 0, 0], s: [1, 0.92, 1] }, PI * 2, 4, 20), SIL);

  // ---- arc-reactor chest core: recessed housing, bezel, segmented ring, lens
  const cy = 0.135;
  const cz = J.chestFront(cy) - 0.021;
  b.add("suit", "chest", g.cyl(0.056, 0.056, 0.03, { p: [0, cy, cz + 0.012], r: [PI / 2, 0, 0] }, 14), DK);
  b.add("metal", "chest", g.torus(0.056, 0.009, { p: [0, cy, cz - 0.004] }, PI * 2, 6, 22), SIL);
  b.add("metal", "chest", g.torus(0.04, 0.004, { p: [0, cy, cz - 0.003] }, PI * 2, 4, 20), MID);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * PI * 2;
    b.add("glow", "chest", g.box(0.016, 0.009, 0.008, { p: [Math.cos(a) * 0.047, cy + Math.sin(a) * 0.047, cz - 0.004], r: [0, 0, a + PI / 2] }), GL);
  }
  b.add("glow", "chest", g.cyl(0.032, 0.03, 0.012, { p: [0, cy, cz - 0.002], r: [PI / 2, 0, 0] }, 16), GL);
  b.add("glow2", "chest", g.sphere(0.017, { p: [0, cy, cz - 0.008], s: [1, 1, 0.5] }, 10, 7), "#e8fdff");

  // ---- abdomen: three segmented bands + oblique side plates
  for (let i = 0; i < 3; i++) {
    const y = 0.168 - i * 0.066;
    for (const s of [1, -1]) pl("spine", J.abdo, y + 0.027, y - 0.027, 0.014, s * 0.42, 0.78, i === 0 ? GM : MID, { t: dzA, seg: 4, n: 2 });
  }
  for (const s of [1, -1]) pl("spine", J.abdo, 0.19, -0.02, 0.01, s * 1.35, 0.85, GM, { t: dzA, seg: 4 });
  pl("spine", J.abdo, 0.19, -0.03, 0.012, PI, 2.2, MID, { t: dzA, seg: 6 });
  // ---- pelvis: belt, buckle, codpiece, hip tassets
  pl("pelvis", J.pelv, 0.08, 0.025, 0.012, 0, PI * 2 - 0.01, DK, { t: dzP, seg: 16, n: 2 });
  b.add("metal", "pelvis", g.box(0.07, 0.04, 0.02, { p: [0, 0.052, J.pelvFront(0.052) - 0.014] }, 0.006), SIL);
  b.add("glow", "pelvis", g.box(0.04, 0.012, 0.01, { p: [0, 0.052, J.pelvFront(0.052) - 0.025] }), GL);
  pl("pelvis", J.pelv, 0.018, -0.12, 0.012, 0, 1.6, GM, { t: dzP, seg: 6 });
  // seat plate + side hip plates: no undersuit showing between the legs
  pl("pelvis", J.pelv, 0.018, -0.12, 0.012, PI, 1.9, MID, { t: dzP, seg: 6 });
  for (const s of [1, -1]) pl("pelvis", J.pelv, 0.02, -0.09, 0.011, s * PI / 2, 1.4, GM, { t: dzP, seg: 4 });
  for (const s of [1, -1]) {
    b.add("metal", "pelvis", g.box(0.025, 0.13, 0.12, { p: [s * 0.15, -0.03, 0], r: [0, 0, s * 0.12] }, 0.01), GM);
    b.add("metal", "pelvis", g.box(0.012, 0.1, 0.08, { p: [s * 0.165, -0.03, 0], r: [0, 0, s * 0.12] }, 0.004), SIL);
  }

  // ---- back pack: spine housing + twin shoulder-blade thrusters
  const bz = backZ(J, 0.12);
  b.add("metal", "chest", g.box(0.085, 0.3, 0.06, { p: [0, 0.1, bz + 0.035] }, 0.018), GM);
  b.add("metal", "chest", g.box(0.05, 0.22, 0.02, { p: [0, 0.11, bz + 0.068] }, 0.006), SIL);
  for (let i = 0; i < 4; i++) b.add("glow", "chest", g.box(0.03, 0.006, 0.006, { p: [0, 0.03 + i * 0.045, bz + 0.08] }), GL);
  const thrZ = backZ(J, 0.0) + 0.05;
  for (const s of [1, -1]) {
    const T: TF = { p: [s * 0.092, 0.005, thrZ], r: [-0.35, 0, 0] };
    b.add("metal", "chest", xf(g.box(0.07, 0.11, 0.06, { p: [0, 0.035, -0.01] }, 0.016), T), GM);
    b.add("metal", "chest", xf(g.cyl(0.03, 0.036, 0.05, { p: [0, -0.03, 0] }, 12), T), MID);
    b.add("metal", "chest", xf(g.torus(0.034, 0.006, { p: [0, -0.055, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 14), T), SIL);
    b.add("glow", "chest", xf(g.cyl(0.026, 0.026, 0.006, { p: [0, -0.052, 0] }, 12), T), GL);
  }

  // ---- folding missile pods (own bones). Rest: flat on the upper back with
  // the launch tubes (bone-local +Y face) at shoulder height.
  const podZ = backZ(J, 0.24) + 0.06;
  for (const [s, n] of SIDES) {
    b.bone(`pod${n}`, "chest", s * 0.098, 0.292, podZ);
    const bone = `pod${n}`;
    b.add("metal", bone, g.box(0.088, 0.205, 0.058, { p: [0, -0.1, 0.004] }, 0.014), GM);
    b.add("metal", bone, g.box(0.07, 0.17, 0.012, { p: [0, -0.105, 0.036] }, 0.005), SIL);
    b.add("glow", bone, g.box(0.006, 0.12, 0.008, { p: [s * 0.046, -0.11, 0.0] }), GL);
    b.add("metal", bone, g.cyl(0.016, 0.016, 0.1, { p: [0, -0.2, 0.0], r: [0, 0, PI / 2] }, 10), MID);
    // hinge strut (hidden against the back when folded, holds the pod up when deployed)
    b.add("metal", bone, g.box(0.036, 0.05, 0.07, { p: [0, -0.03, -0.045] }, 0.01), MID);
    b.add("metal", bone, g.cyl(0.014, 0.014, 0.05, { p: [0, -0.01, -0.07], r: [0, 0, PI / 2] }, 10), SIL);
    b.add("suit", bone, g.box(0.078, 0.01, 0.048, { p: [0, 0.0, 0.004] }, 0.003), DK);
    for (let k = -1; k <= 1; k++) {
      b.add("suit", bone, g.cyl(0.0125, 0.0125, 0.016, { p: [k * 0.025, 0.002, 0.004] }, 10), "#0b0d11");
      b.add("metal", bone, g.cone(0.0085, 0.016, { p: [k * 0.025, 0.006, 0.004] }, 8), RED);
    }
  }

  for (const [s, n] of SIDES) {
    // ---- layered pauldron: cap + two overlapping lames wrapping the upper arm
    b.add("metal", `sh${n}`, g.dome(0.094, 1.75, { p: [s * 0.016, -0.004, 0], s: [1.02, 0.86, 1.06], r: [0, 0, -s * 0.3] }, 10), SIL);
    b.add("glow", `sh${n}`, g.torus(0.06, 0.004, { p: [s * 0.04, 0.05, 0], r: [PI / 2, 0, -s * 0.3], s: [1, 1.06, 1] }, PI * 0.9, 3, 14), GL);
    pl(`sh${n}`, J.upper, 0.012, -0.04, 0.036, s * PI / 2, 2.7, GM, { seg: 7, n: 2, th: 0.012 });
    pl(`sh${n}`, J.upper, -0.036, -0.082, 0.028, s * PI / 2, 2.45, MID, { seg: 7, n: 2, th: 0.012 });
    // upper arm: outer + inner plates wrap the whole arm from the pauldron down
    // to the elbow (only thin panel seams left), closed by an elbow-top ring
    const uL = J.upperL;
    pl(`sh${n}`, J.upper, -0.07, -(uL - 0.03), 0.012, s * PI / 2, 3.45, GM, { seg: 8 });
    pl(`sh${n}`, J.upper, -0.075, -(uL - 0.035), 0.01, -s * PI / 2, 2.95, MID, { seg: 7 });
    b.add("metal", `sh${n}`, g.lathe(band(J.upper, -(uL - 0.04), -(uL + 0.004), 0.016, 2), undefined, 14), GM);
    // elbow: joint ring under the cop, so no undersuit gap when the arm bends
    b.add("metal", `el${n}`, g.lathe(band(J.fore, 0.012, -0.045, 0.012, 3), undefined, 14), MID);
    b.add("metal", `el${n}`, g.dome(0.042, 1.1, { p: [0, 0.0, 0.035], r: [-PI / 2, 0, 0], s: [1, 1, 0.75] }, 8), SIL);
    // forearm housing: two half-shells with side seams + wrist cuff
    pl(`el${n}`, J.fore, -0.035, -0.205, 0.016, 0, 2.95, SIL, { th: 0.018, seg: 6 });
    pl(`el${n}`, J.fore, -0.035, -0.205, 0.016, PI, 2.95, GM, { th: 0.018, seg: 6 });
    pl(`el${n}`, J.fore, -0.212, -0.25, 0.012, 0, PI * 2 - 0.01, GM, { seg: 12, n: 1 });
    b.add("glow", `el${n}`, g.box(0.006, 0.11, 0.01, { p: [s * (profR(J.fore, -0.12) + 0.019), -0.12, 0] }), GL);
    // wrist laser emitter on the thumb side (own bone so it can extend)
    const wr = profR(J.fore, -0.19) + 0.016;
    b.bone(`lz${n}`, `el${n}`, 0, -0.19, -wr - 0.012);
    b.add("metal", `lz${n}`, g.box(0.032, 0.085, 0.026, { p: [0, 0.0, 0] }, 0.008), GM);
    b.add("suit", `lz${n}`, g.cyl(0.0095, 0.0095, 0.05, { p: [0, -0.05, -0.002] }, 10), DK);
    b.add("metal", `lz${n}`, g.torus(0.011, 0.003, { p: [0, -0.072, -0.002], r: [PI / 2, 0, 0] }, PI * 2, 4, 12), SIL);
    b.add("glow2", `lz${n}`, g.cyl(0.0075, 0.0075, 0.006, { p: [0, -0.076, -0.002] }, 10), "#ffffff");
    b.add("glow", `lz${n}`, g.box(0.02, 0.006, 0.004, { p: [0, 0.02, -0.014] }), GL);
    // gauntlet: knuckle plate, back-of-hand plate, palm repulsor
    b.add("metal", `ha${n}`, g.box(0.075, 0.03, 0.06, { p: [0, -0.1, -0.008] }, 0.008), SIL);
    b.add("metal", `ha${n}`, g.box(0.012, 0.07, 0.07, { p: [s * 0.037, -0.055, -0.004] }, 0.004), SIL);
    b.add("suit", `ha${n}`, g.cyl(0.027, 0.027, 0.006, { p: [-s * 0.036, -0.058, -0.004], r: [0, 0, PI / 2] }, 12), DK);
    b.add("glow", `ha${n}`, g.cyl(0.021, 0.021, 0.008, { p: [-s * 0.038, -0.058, -0.004], r: [0, 0, PI / 2] }, 12), GL);

    // ---- thighs: hip ring, then front / outer / back / inner plates wrapping
    // the whole thigh down to the knee ring
    const tL = J.thighL;
    b.add("metal", `th${n}`, g.lathe(band(J.thigh, 0.035, -0.03, 0.016, 3), { s: [1, 1, 0.96] }, 16), MID);
    pl(`th${n}`, J.thigh, -0.02, -(tL - 0.04), 0.014, 0, 2.05, GM, { seg: 6 });
    pl(`th${n}`, J.thigh, 0.02, -(tL - 0.07), 0.017, s * PI / 2, 1.5, SIL, { seg: 5 });
    pl(`th${n}`, J.thigh, -0.04, -(tL - 0.04), 0.012, PI, 1.95, MID, { seg: 6 });
    pl(`th${n}`, J.thigh, -0.04, -(tL - 0.05), 0.011, -s * PI / 2, 1.25, GM, { seg: 4 });
    b.add("glow", `th${n}`, g.box(0.006, 0.18, 0.008, { p: [s * (profR(J.thigh, -0.15) + 0.022), -0.15, 0] }), GL);
    // knee: joint ring (bridges thigh and shin armour) + layered cop
    b.add("metal", `kn${n}`, g.lathe(band(J.shin, 0.07, -0.09, 0.017, 4), undefined, 16), GM);
    b.add("metal", `kn${n}`, g.box(0.088, 0.09, 0.04, { p: [0, 0.0, -0.066], r: [0.12, 0, 0] }, 0.016), SIL);
    b.add("metal", `kn${n}`, g.box(0.07, 0.05, 0.03, { p: [0, -0.055, -0.07], r: [0.3, 0, 0] }, 0.012), GM);
    // shin greave + calf plate wrap the whole shin; ankle cuff closes it at the boot
    const sL = J.shinL;
    pl(`kn${n}`, J.shin, -0.07, -(sL - 0.06), 0.015, 0, 3.3, SIL, { seg: 8, th: 0.016 });
    pl(`kn${n}`, J.shin, -0.06, -(sL - 0.065), 0.012, PI, 3.15, GM, { seg: 8 });
    b.add("metal", `kn${n}`, g.lathe(band(J.shin, -(sL - 0.075), -(sL + 0.005), 0.02, 2), undefined, 14), GM);
    b.add("glow", `kn${n}`, g.box(0.008, 0.13, 0.008, { p: [0, -0.21, -(profR(J.shin, -0.21) + 0.032)] }), GL);
    // ---- armoured boots with sole thrusters
    const f = P.foot;
    b.add("metal", `ft${n}`, g.box(0.1 * f, 0.095, 0.245 * f, { p: [0, -0.034, -0.05 * f] }, 0.042), GM);
    b.add("metal", `ft${n}`, g.box(0.092 * f, 0.052, 0.1 * f, { p: [0, -0.016, -0.14 * f], r: [0.28, 0, 0] }, 0.024), SIL);
    b.add("metal", `ft${n}`, g.box(0.07 * f, 0.05, 0.06, { p: [0, -0.02, 0.055], r: [-0.2, 0, 0] }, 0.02), SIL);
    // boot collar around the ankle (foot-bone local: the ankle is the origin)
    const ar = profR(J.shin, -(sL - 0.01));
    b.add("metal", `ft${n}`, g.lathe([[ar + 0.016, 0.05], [ar + 0.026, 0.02], [ar + 0.028, -0.01], [ar + 0.022, -0.035]], undefined, 14), SIL);
    b.add("suit", `ft${n}`, g.box(0.09 * f, 0.012, 0.225 * f, { p: [0, -0.082, -0.05 * f] }, 0.005), DK);
    for (const z of [-0.012, -0.11 * f]) {
      b.add("metal", `ft${n}`, g.torus(0.026, 0.006, { p: [0, -0.094, z], r: [PI / 2, 0, 0] }, PI * 2, 4, 14), MID);
      b.add("glow", `ft${n}`, g.cyl(0.021, 0.021, 0.006, { p: [0, -0.093, z] }, 12), GL);
    }
  }

  // ---- helmet: shell, faceplate with slit eyes, brow, chin vents, crest, ear modules
  const H = HEAD_PROF;
  const hT: TF = { s: [1, 1, HEAD_DZ], p: [0, 0, HEAD_SHIFT] };
  b.add("suit", "head", g.lathe(H, hT), DK);
  b.add("metal", "head", plate(g, H, 0.25, 0.03, 0.012, PI, 4.3, { t: hT, seg: 12, th: 0.014, n: 6 }), GM);
  b.add("metal", "head", plate(g, H, 0.21, 0.012, 0.018, 0, 2.0, { t: hT, seg: 9, th: 0.012, n: 6 }), SIL);
  b.add("metal", "head", plate(g, H, 0.25, 0.168, 0.021, 0, 1.25, { t: hT, seg: 6, th: 0.01, n: 3 }), GM);
  const fz = (y: number, off: number) => -(profR(H, y) + off) * HEAD_DZ + HEAD_SHIFT;
  const slit: Pts2 = [[0.008, 0.006], [0.046, 0.013], [0.056, 0.002], [0.048, -0.006], [0.012, -0.004]];
  for (const s of [1, -1]) {
    const pts = s > 0 ? slit : mirror(slit);
    b.add("suit", "head", g.ext(grow(pts, 1.4), 0.012, { p: [0, 0.137, fz(0.137, 0.018)], r: [0, -s * 0.33, 0] }), DK);
    b.add("glow", "head", g.ext(pts, 0.012, { p: [0, 0.137, fz(0.137, 0.022)], r: [0, -s * 0.33, 0] }), "#dffbff");
    // cheek seams + chin vents
    b.add("suit", "head", g.box(0.004, 0.09, 0.012, { p: [s * 0.062, 0.075, fz(0.075, 0.012) + 0.012], r: [0, -s * 0.7, s * 0.25] }), DK);
    for (let k = 0; k < 3; k++) b.add("suit", "head", g.box(0.016, 0.0045, 0.008, { p: [s * 0.022, 0.052 - k * 0.011, fz(0.052, 0.02)], r: [0, -s * 0.2, 0] }), DK);
    // ear modules
    b.add("metal", "head", g.cyl(0.036, 0.04, 0.026, { p: [s * 0.102, 0.128, 0.006], r: [0, 0, PI / 2] }, 14), GM);
    b.add("metal", "head", g.torus(0.026, 0.005, { p: [s * 0.116, 0.128, 0.006], r: [0, PI / 2, 0] }, PI * 2, 4, 14), SIL);
    b.add("glow", "head", g.cyl(0.009, 0.009, 0.008, { p: [s * 0.117, 0.128, 0.006], r: [0, 0, PI / 2] }, 10), GL);
  }
  // low crest ridge running over the top of the helmet
  b.add("metal", "head", g.torus(0.118, 0.011, { p: [0, 0.135, 0.0], r: [0, PI / 2, PI * 0.33], s: [1, 1.0, 1.08] }, PI * 0.72, 4, 18), SIL);
  teamBands(b, J);
  const fist = P.fist;
  return {
    J,
    mats: {
      suit: { rough: 0.78, metal: 0.18, env: 0.25 },
      metal: { rough: 0.3, metal: 0.72, env: 1.0 },
      glow: { color: GL, ei: 2.6 },
      glow2: { color: "#bff6ff", ei: 1.6 },
    },
    style: { ...STYLE, fly: "sides" },
    fx: ["thrusters"],
    gadgets: true,
    jets: [
      { bone: "ftR", p: [0, -0.096, -0.012], len: 1.05 },
      { bone: "ftL", p: [0, -0.096, -0.012], len: 1.05 },
      { bone: "ftR", p: [0, -0.096, -0.11 * P.foot], w: 0.85, len: 0.9, boostOnly: true },
      { bone: "ftL", p: [0, -0.096, -0.11 * P.foot], w: 0.85, len: 0.9, boostOnly: true },
      { bone: "haR", p: [0, -0.12 * fist, -0.004], w: 0.8, len: 0.7, hot: 0.85 },
      { bone: "haL", p: [0, -0.12 * fist, -0.004], w: 0.8, len: 0.7, hot: 0.85 },
      { bone: "chest", p: [0.092, -0.052 * Math.cos(0.35) + 0.005, thrZ + 0.052 * Math.sin(0.35)], r: [-0.35, 0, 0], w: 1.15, len: 1.15, hot: 1.1 },
      { bone: "chest", p: [-0.092, -0.052 * Math.cos(0.35) + 0.005, thrZ + 0.052 * Math.sin(0.35)], r: [-0.35, 0, 0], w: 1.15, len: 1.15, hot: 1.1 },
    ],
    mounts: {
      chest: { bone: "chest", p: [0, cy, cz - 0.02] },
      wristR: { bone: "lzR", p: [0, -0.08, -0.002] },
      wristL: { bone: "lzL", p: [0, -0.08, -0.002] },
      podR: { bone: "podR", p: [0, 0.012, 0.004] },
      podL: { bone: "podL", p: [0, 0.012, 0.004] },
      back: { bone: "chest", p: [0, 0.1, bz + 0.09] },
    },
  };
}

// ---------------------------------------------------------------- GOLIATH
function goliath(b: RigBuilder): Design {
  const c = HEROES.goliath;
  const g = b.g;
  const P = body(MALE, {
    sh: 0.34, chest: 1.85, chestD: 0.74, waist: 1.5, hip: 1.38, arm: 1.85, fore: 2.05, leg: 1.6, shin: 1.5,
    head: 0.82, legLen: 0.8, armLen: 1.12, fist: 1.85, neck: 0.45, foot: 1.18,
  });
  const J = humanoidBones(b, P);
  const S = c.color;
  const L = "#858296";
  const D = "#55526a";
  const V = "#4a4358";
  const G = c.glow;
  humanoidBody(b, J, regions(["suit", S], { pelvis: ["suit", c.accent], hand: ["suit", "#5f5c70"], foot: ["suit", "#5f5c70"] }));
  const rock = (bone: string, r: number, t: TF, col = L) => b.add("suit", bone, g.dodec(r, t), col);
  const crack = (bone: string, pts: V3[]) => b.add("glow", bone, g.tube(pts, 0.0055, undefined, 3), G);
  const cs = (th: number, y: number) => J.chestSurf(th, y, 0.002);
  for (const s of [1, -1]) {
    crack("chest", [[0.05, 0.03], [0.22, 0.08], [0.15, 0.13], [0.38, 0.17], [0.55, 0.2]].map(([t, y]) => cs(s * t, y)));
    crack("chest", [[PI - 0.15, 0.24], [PI - 0.4, 0.15], [PI - 0.2, 0.06], [PI - 0.45, -0.04]].map(([t, y]) => cs(s * t, y)));
    rock("chest", 0.09, { p: [s * 0.11, 0.18, backZ(J, 0.18) + 0.005], s: [1, 1, 0.45] });
    rock("chest", 0.08, { p: [s * 0.13, 0.04, backZ(J, 0.04) + 0.005], s: [1, 1, 0.45] }, D);
  }
  crack("spine", [[0.06, 0.18], [-0.1, 0.11], [0.07, 0.04], [-0.05, -0.03]].map(([t, y]) => J.abdoSurf(t, y, 0.002)));
  for (const [s, n] of SIDES) {
    rock(`sh${n}`, 0.09, { p: [s * 0.07, 0.08, 0], s: [1.15, 0.5, 1], r: [0, 0, -s * 0.45] });
    rock(`sh${n}`, 0.065, { p: [s * 0.14, -0.02, -0.03], s: [0.55, 1, 1], r: [0.3, 0, 0] }, D);
    rock(`sh${n}`, 0.06, { p: [s * 0.09, 0.03, 0.09], s: [1, 0.6, 0.8] });
    rock(`el${n}`, 0.065, { p: [s * 0.088, -0.1, 0], s: [0.45, 1, 1] }, D);
    rock(`el${n}`, 0.055, { p: [s * 0.075, -0.2, 0.03], s: [0.45, 1, 1] });
    rock(`el${n}`, 0.05, { p: [0, -0.14, 0.088], s: [1, 1, 0.45] });
    rock(`ha${n}`, 0.03, { p: [0, -0.095, -0.036], s: [1.5, 0.7, 0.8] }, D);
    rock(`th${n}`, 0.08, { p: [s * 0.13, -0.14, 0], s: [0.45, 1, 1] });
    rock(`kn${n}`, 0.07, { p: [0, -0.12, -0.078], s: [1, 1.2, 0.45] }, D);
    crack(`sh${n}`, [[0.25, -0.04], [-0.1, -0.11], [0.2, -0.18], [0.0, -0.25]].map(([t, y]) => J.limbSurf(J.upper, s * t, y, 0.002)));
    crack(`el${n}`, [[1.2, -0.02], [1.65, -0.08], [1.3, -0.14], [1.6, -0.21]].map(([t, y]) => J.limbSurf(J.fore, s * t, y, 0.002)));
    crack(`th${n}`, [[0.5, -0.04], [0.2, -0.13], [0.55, -0.22], [0.3, -0.32]].map(([t, y]) => J.limbSurf(J.thigh, s * t, y, 0.002)));
    crack(`kn${n}`, [[0.45, -0.05], [0.15, -0.15], [0.45, -0.26]].map(([t, y]) => J.limbSurf(J.shin, s * t, y, 0.002)));
  }
  // rock belt + front stone plate (no cloth)
  const pr = profR(J.pelv, 0.06);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * PI * 2;
    rock("pelvis", 0.055, { p: [Math.sin(a) * pr, 0.065, -Math.cos(a) * pr * 0.74], s: [1, 0.7, 1], r: [0, a, 0] }, V);
  }
  b.add("suit", "pelvis", g.box(0.2, 0.17, 0.035, { p: [0, -0.07, J.pelvFront(-0.04) - 0.012], r: [0.14, 0, 0] }, 0.012), V);
  // head: heavy jaw, brow, ember eyes
  b.add("suit", "head", g.box(0.15, 0.07, 0.12, { p: [0, 0.035, -0.035] }, 0.025), S);
  b.add("suit", "head", g.box(0.175, 0.038, 0.06, { p: [0, 0.152, -0.088], r: [0.35, 0, 0] }, 0.012), D);
  eyes(b, "glow", G, { y: 0.125, x: 0.036, w: 0.022, h: 0.009, tilt: -0.3, z: -0.11 });
  rock("head", 0.045, { p: [0.04, 0.225, 0.02], s: [1, 0.5, 1] }, D);
  rock("head", 0.04, { p: [-0.05, 0.205, 0.05], s: [1, 0.5, 1] });
  // detail: knuckle rocks, chest slabs, shin plates, more glowing fissures
  for (const [s, n] of SIDES) {
    for (let k = -1; k <= 1; k++) rock(`ha${n}`, 0.022, { p: [k * 0.024, -0.1, -0.045], s: [1, 0.8, 0.9] }, k ? D : L);
    rock("chest", 0.075, { p: [s * 0.1, 0.16, J.chestFront(0.16) + 0.03], s: [1.2, 0.75, 0.42], r: [0, -s * 0.3, 0] }, s > 0 ? L : D);
    rock(`kn${n}`, 0.06, { p: [s * 0.05, -0.27, -0.06], s: [0.9, 1.4, 0.5] }, L);
    rock(`th${n}`, 0.07, { p: [0, -0.3, -0.07], s: [1, 1.2, 0.5] }, D);
    rock(`sh${n}`, 0.05, { p: [s * 0.03, 0.12, -0.04], s: [1, 0.6, 1] }, D);
    crack(`kn${n}`, [[-0.6, -0.05], [-0.9, -0.15], [-0.6, -0.27]].map(([t, y]) => J.limbSurf(J.shin, s * t, y, 0.002)));
    crack(`el${n}`, [[0.2, -0.03], [-0.1, -0.12], [0.15, -0.22]].map(([t, y]) => J.limbSurf(J.fore, s * t, y, 0.002)));
    crack("chest", [[0.95, 0.05], [1.2, 0.12], [1.05, 0.2]].map(([t, y]) => cs(s * t, y)));
  }
  b.add("glow", "chest", g.ico(0.03, { p: [0, 0.12, J.chestFront(0.12) - 0.002], s: [1, 1.3, 0.5] }), G);
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.9, metal: 0.02 }, glow: { color: G, ei: 2.6 } },
    style: { ...STYLE, hunch: 1, heavy: true, armsOut: 0.3 },
    fx: [],
  };
}

// ---------------------------------------------------------------- WEAVER
function weaver(b: RigBuilder): Design {
  const c = HEROES.weaver;
  const g = b.g;
  const P = body(MALE, { sh: 0.195, chest: 0.94, arm: 0.9, fore: 0.9, leg: 0.95, shin: 0.92, waist: 0.92 });
  const J = humanoidBones(b, P);
  const T = c.color;
  const K = c.accent;
  const W = c.glow;
  const HOOD = "#0d5a60";
  humanoidBody(b, J, regions(["suit", T], { pelvis: ["suit", K], hand: ["suit", K], foot: ["suit", K], neck: ["suit", K], head: ["suit", K] }));
  // black flanks
  for (const s of [1, -1]) {
    b.add("suit", "chest", g.shell(band(J.torso, 0.2, -0.115, 0.003), s * PI / 2, 0.95, { s: [1, 1, J.dz] }, 5), K);
    b.add("suit", "spine", g.shell(band(J.abdo, 0.2, -0.05, 0.003), s * PI / 2, 1.1, { s: [1, 1, J.dz * 1.05] }, 5), K);
  }
  for (const [s, n] of SIDES) {
    b.add("suit", `th${n}`, g.shell(band(J.thigh, 0.03, -0.43, 0.003), s * PI / 2, 0.8, undefined, 4), K);
    b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.2, -0.42, 0.004), 0, PI * 2, undefined, 10), K);
    b.add("suit", `el${n}`, g.shell(band(J.fore, -0.17, -0.26, 0.003), 0, PI * 2, undefined, 10), K);
  }
  // flowing silk-thread lines
  const silk = (bone: string, pts: V3[]) => b.add("glow", bone, g.tube(pts, 0.0032, undefined, 3), W);
  for (const s of [1, -1]) {
    for (let k = 0; k < 3; k++) {
      const front: V3[] = [];
      const rear: V3[] = [];
      for (let i = 0; i <= 6; i++) {
        const y = 0.25 - i * 0.052 - k * 0.025;
        front.push(J.chestSurf(s * (1.35 - i * 0.2 - k * 0.28), y, 0.002));
        rear.push(J.chestSurf(PI - s * (1.25 - i * 0.18 - k * 0.3), y, 0.002));
      }
      silk("chest", front);
      silk("chest", rear);
    }
    for (let k = 0; k < 2; k++) {
      const ab: V3[] = [];
      for (let i = 0; i <= 5; i++) ab.push(J.abdoSurf(s * (0.15 + i * 0.16 + k * 0.4), 0.19 - i * 0.045, 0.002));
      silk("spine", ab);
    }
  }
  for (const [s, n] of SIDES) {
    const up: V3[] = [];
    for (let i = 0; i <= 7; i++) up.push(J.limbSurf(J.upper, s * (PI / 2 + 0.2) - s * i * 0.55, -i * 0.037, 0.002));
    silk(`sh${n}`, up);
    for (let k = 0; k < 2; k++) {
      const fo: V3[] = [];
      for (let i = 0; i <= 6; i++) fo.push(J.limbSurf(J.fore, s * PI / 2 + k * PI + s * i * 0.5, -0.02 - i * 0.026, 0.002));
      silk(`el${n}`, fo);
    }
    const th: V3[] = [];
    for (let i = 0; i <= 7; i++) th.push(J.limbSurf(J.thigh, s * (PI / 2) - s * i * 0.42, 0.02 - i * 0.058, 0.002));
    silk(`th${n}`, th);
    const sh: V3[] = [];
    for (let i = 0; i <= 4; i++) sh.push(J.limbSurf(J.shin, s * (PI / 2 + 0.3) - s * i * 0.35, -0.02 - i * 0.045, 0.002));
    silk(`kn${n}`, sh);
    // wrist spinners
    const wr = profR(J.fore, -0.2) + 0.012;
    b.add("suit", `el${n}`, g.cyl(wr, wr, 0.045, { p: [0, -0.2, 0] }, 10), K);
    b.add("glow", `el${n}`, g.torus(wr + 0.002, 0.0045, { p: [0, -0.2, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 16), W);
    b.add("glow", `el${n}`, g.box(0.014, 0.02, 0.016, { p: [-s * 0.012, -0.215, -wr - 0.004] }), W);
  }
  // sternum spindle emblem
  const star: Pts2 = [[0, 0.045], [0.01, 0.01], [0.032, 0], [0.01, -0.01], [0, -0.045], [-0.01, -0.01], [-0.032, 0], [-0.01, 0.01]];
  b.add("glow", "chest", g.ext(star, 0.008, { p: [0, 0.14, J.chestFront(0.14) - 0.002] }), W);
  // hood + angular lenses
  b.add("suit", "head", g.ell(0.113, 0.13, 0.12, { p: [0, 0.135, 0.024] }), HOOD);
  b.add("suit", "head", g.torus(0.09, 0.012, { p: [0, 0.128, -0.074], s: [1, 1.22, 1] }, PI * 2, 5, 18), HOOD);
  b.add("suit", "head", g.cone(0.11, 0.16, { p: [0, -0.02, 0.06], r: [0.35, 0, 0] }, 10), HOOD);
  const lens: Pts2 = [[0.004, 0.006], [0.02, 0.034], [0.07, 0.04], [0.084, 0.006], [0.064, -0.03], [0.016, -0.024]];
  for (const s of [1, -1]) {
    const pts = s > 0 ? lens : mirror(lens);
    b.add("glow2", "head", g.ext(pts, 0.01, { p: [0, 0.128, -0.122], r: [0, -s * 0.36, 0] }), W);
    b.add("suit", "head", g.ext(grow(pts, 1.22), 0.01, { p: [0, 0.128, -0.117], r: [0, -s * 0.36, 0] }), "#050608");
  }
  // detail: web lines across the mask, belt + buckle, back spindle, knee pads, spinner housings
  for (const s of [1, -1]) {
    for (let k = 0; k < 3; k++) {
      const pts: V3[] = [];
      for (let i = 0; i <= 5; i++) {
        const th = s * (0.25 + k * 0.42) + s * i * 0.05;
        const y = 0.2 - i * 0.03 - k * 0.01;
        const r = profR(HEAD_PROF, y) * 1.07 + 0.022;
        pts.push([Math.sin(th) * r, y, -Math.cos(th) * r * 1.02 + 0.024]);
      }
      b.add("glow2", "head", g.tube(pts, 0.0022, undefined, 3), W);
    }
  }
  pl0(b, "metal", "pelvis", J.pelv, 0.08, 0.035, 0.01, 0, PI * 2 - 0.01, "#1b2a2e", { t: { s: [1, 1, 0.74] }, seg: 14, n: 2 });
  b.add("metal", "pelvis", g.box(0.05, 0.036, 0.016, { p: [0, 0.058, J.pelvFront(0.058) - 0.014] }, 0.006), "#9fb7bb");
  b.add("glow", "pelvis", g.oct(0.01, { p: [0, 0.058, J.pelvFront(0.058) - 0.024], s: [1, 1.4, 0.5] }), W);
  b.add("glow", "chest", g.ext(star, 0.008, { p: [0, 0.16, backZ(J, 0.16) + 0.002], s: [1.6, 1.6, 1] }), W);
  for (const [, n] of SIDES) {
    b.add("suit", `kn${n}`, g.box(0.07, 0.075, 0.03, { p: [0, -0.01, -0.058], r: [0.12, 0, 0] }, 0.014), K);
    b.add("metal", `el${n}`, g.torus(profR(J.fore, -0.2) + 0.016, 0.006, { p: [0, -0.178, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 16), "#9fb7bb");
  }
  teamBands(b, J);
  return { J, mats: { suit: { rough: 0.5, metal: 0.1 }, metal: { rough: 0.25, metal: 0.8 }, glow: { color: W, ei: 1.9 }, glow2: { color: W, ei: 1.15 } }, style: { ...STYLE }, fx: [] };
}

// ---------------------------------------------------------------- VOLT
function volt(b: RigBuilder): Design {
  const c = HEROES.volt;
  const g = b.g;
  const P = body(MALE, { sh: 0.2, chest: 0.98, leg: 0.97 });
  const J = humanoidBones(b, P);
  const N = c.color;
  const Y = c.accent;
  const B = c.glow;
  const DK = "#15172f";
  humanoidBody(b, J, regions(["suit", N], { hand: ["suit", Y], foot: ["suit", Y], neck: ["suit", DK] }));
  // boots + gloves cuffs
  for (const [s, n] of SIDES) {
    b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.17, -0.43, 0.004), 0, PI * 2, undefined, 10), Y);
    b.add("suit", `el${n}`, g.shell(band(J.fore, -0.19, -0.27, 0.005), 0, PI * 2, undefined, 10), Y);
    // zig-zag bolt stripes down the outer limbs
    const zig = (p: Prof, y0: number, y1: number, n2: number): V3[] => {
      const pts: V3[] = [];
      for (let i = 0; i <= n2; i++) pts.push(J.limbSurf(p, s * (PI / 2 + (i % 2 ? 0.32 : -0.32)), y0 + ((y1 - y0) * i) / n2, 0.002));
      return pts;
    };
    b.add("glow2", `th${n}`, g.tube(zig(J.thigh, 0.0, -0.42, 6), 0.0065, undefined, 3), Y);
    b.add("glow2", `sh${n}`, g.tube(zig(J.upper, -0.02, -0.27, 4), 0.0055, undefined, 3), Y);
    // shoulder yoke piping
    b.add("glow2", "chest", g.tube([0, 1, 2, 3, 4].map((i) => J.chestSurf(s * (0.25 + i * 0.25), 0.235 - i * 0.012, 0.002)), 0.005, undefined, 3), Y);
  }
  // big chest bolt
  const bolt: Pts2 = [[0.03, 0.11], [-0.045, 0.0], [0.0, 0.0], [-0.03, -0.1], [0.055, 0.025], [0.01, 0.025], [0.045, 0.11]];
  b.add("glow2", "chest", g.ext(bolt, 0.02, { p: [0, 0.125, J.chestFront(0.125) + 0.002], s: [1.35, 1.25, 1] }), Y);
  // belt
  b.add("suit", "pelvis", g.shell(band(J.pelv, 0.075, 0.03, 0.008, 2), 0, PI * 2, { s: [1, 1, 0.74] }, 12), Y);
  // goggles + strap
  b.add("suit", "head", g.torus(0.104, 0.008, { p: [0, 0.138, -0.006], r: [PI / 2, 0, 0], s: [1, 1.1, 1] }, PI * 2, 4, 20), DK);
  for (const s of [1, -1]) {
    b.add("glow2", "head", g.cyl(0.03, 0.03, 0.016, { p: [s * 0.04, 0.138, -0.118], r: [PI / 2, -s * 0.35, 0] }, 10), Y);
    b.add("suit", "head", g.torus(0.031, 0.007, { p: [s * 0.04, 0.138, -0.118], r: [0, -s * 0.35, 0] }, PI * 2, 4, 12), DK);
  }
  // spiky storm hair
  const spikes: Array<[number, number, number, number, number, number]> = [
    [0, 0.235, -0.02, 0.7, 0, 0.13], [0.045, 0.225, 0.0, 0.85, -0.4, 0.12], [-0.045, 0.225, 0.0, 0.85, 0.4, 0.12],
    [0, 0.215, 0.05, 1.2, 0, 0.15], [0.07, 0.19, 0.03, 1.1, -0.7, 0.11], [-0.07, 0.19, 0.03, 1.1, 0.7, 0.11],
    [0.035, 0.17, 0.085, 1.55, -0.3, 0.1], [-0.035, 0.17, 0.085, 1.55, 0.3, 0.1],
  ];
  for (const [x, y, z, rx, rz, len] of spikes) {
    const L = len * 1.6;
    const dy = Math.cos(rx) * Math.cos(rz) * L * 0.3;
    const dz = Math.sin(rx) * L * 0.3;
    const dx = -Math.sin(rz) * L * 0.3;
    b.add("glow", "head", g.cone(0.03, L, { p: [x + dx, y + dy, z + dz], r: [rx, 0, rz] }, 5), B);
  }
  // detail: twin power cells on the back, harness straps, knee pads, gauntlet plates
  const vbz = backZ(J, 0.12);
  for (const s of [1, -1]) {
    b.add("metal", "chest", g.cyl(0.03, 0.03, 0.17, { p: [s * 0.055, 0.12, vbz + 0.035] }, 12), "#2a2d45");
    b.add("glow", "chest", g.cyl(0.022, 0.022, 0.11, { p: [s * 0.055, 0.12, vbz + 0.052] }, 10), B);
    for (const y of [0.04, 0.2]) b.add("metal", "chest", g.torus(0.031, 0.006, { p: [s * 0.055, y, vbz + 0.035], r: [PI / 2, 0, 0] }, PI * 2, 4, 14), "#b9bdd0");
    b.add("suit", "chest", g.tube([0, 1, 2, 3, 4].map((i) => J.chestSurf(s * (0.45 - i * 0.05), 0.24 - i * 0.055, 0.006)), 0.008, undefined, 4), DK);
  }
  b.add("metal", "chest", g.box(0.13, 0.02, 0.03, { p: [0, 0.205, vbz + 0.03] }, 0.006), "#b9bdd0");
  for (const [s, n] of SIDES) {
    b.add("metal", `kn${n}`, g.box(0.075, 0.08, 0.03, { p: [0, -0.01, -0.06], r: [0.12, 0, 0] }, 0.014), "#2a2d45");
    b.add("glow2", `kn${n}`, g.box(0.04, 0.008, 0.006, { p: [0, -0.01, -0.077], r: [0.12, 0, 0] }), Y);
    b.add("metal", `el${n}`, g.box(0.02, 0.09, 0.05, { p: [s * (profR(J.fore, -0.21) + 0.008), -0.21, 0] }, 0.006), "#2a2d45");
  }
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.5, metal: 0.12 }, metal: { rough: 0.28, metal: 0.75 }, glow: { color: B, ei: 2.8 }, glow2: { color: Y, ei: 1.5 } },
    style: { ...STYLE, flicker: "electric" },
    fx: ["sparks"],
  };
}

// ---------------------------------------------------------------- FROSTBITE
function frostbite(b: RigBuilder): Design {
  const c = HEROES.frostbite;
  const g = b.g;
  const P = body(MALE, { sh: 0.2 });
  const J = humanoidBones(b, P);
  const W = c.color;
  const B = c.accent;
  const I = "#bfefff";
  const I2 = "#e6fbff";
  humanoidBody(b, J, regions(["suit", W], {
    abdomen: ["suit", B], pelvis: ["suit", B], forearm: ["suit", B], shin: ["suit", B], head: ["suit", B], neck: ["suit", B],
  }));
  for (const [s, n] of SIDES) {
    // crystalline shoulder spikes
    b.add("clear", `sh${n}`, g.ico(0.07, { p: [s * 0.03, 0.04, 0] }), I);
    b.add("clear", `sh${n}`, g.cone(0.042, 0.26, { p: [s * 0.09, 0.13, 0], r: [0, 0, -s * 0.6] }, 5), I2);
    b.add("clear", `sh${n}`, g.cone(0.03, 0.18, { p: [s * 0.04, 0.12, 0.06], r: [0.45, 0, -s * 0.25] }, 5), I);
    b.add("clear", `sh${n}`, g.cone(0.028, 0.16, { p: [s * 0.1, 0.06, -0.05], r: [-0.4, 0, -s * 0.95] }, 5), I);
    // forearm ice shards
    for (let i = 0; i < 3; i++) {
      b.add("clear", `el${n}`, g.oct(0.032, { p: [s * 0.042, -0.06 - i * 0.065, 0.01], s: [1, 2.1, 1], r: [0, 0, -s * 0.35] }), i % 2 ? I2 : I);
    }
    b.add("clear", `kn${n}`, g.ico(0.045, { p: [0, 0, -0.05] }), I);
    b.add("clear", "pelvis", g.oct(0.05, { p: [s * 0.14, -0.04, 0], s: [1, 1.8, 1], r: [0, 0, -s * 0.2] }), I);
    // frost cuffs on boots
    b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.33, -0.43, 0.006, 2), 0, PI * 2, undefined, 10), W);
  }
  // collar of ice
  for (let i = 0; i < 7; i++) {
    const a = ((i - 3) / 7) * PI * 1.4;
    b.add("clear", "chest", g.cone(0.022, 0.1, { p: [Math.sin(a) * 0.09, 0.29, -Math.cos(a) * 0.07], r: [-Math.cos(a) * 0.45, 0, -Math.sin(a) * 0.45] }, 4), I2);
  }
  // snowflake emblem
  const fy = 0.14;
  for (let i = 0; i < 3; i++) {
    b.add("glow", "chest", g.box(0.008, 0.1, 0.006, { p: [0, fy, J.chestFront(fy) - 0.003], r: [0, 0, (i * PI) / 3] }), c.glow);
  }
  b.add("glow", "chest", g.oct(0.016, { p: [0, fy, J.chestFront(fy) - 0.006] }), c.glow);
  // ice crown on a blue circlet
  b.add("suit", "head", g.torus(0.103, 0.009, { p: [0, 0.19, -0.004], r: [PI / 2, 0, 0], s: [1, 1.08, 1] }, PI * 2, 4, 20), "#2f6a9c");
  for (let i = -2; i <= 2; i++) {
    const a = i * 0.42;
    const len = i === 0 ? 0.2 : 0.14 - Math.abs(i) * 0.015;
    b.add("clear", "head", g.cone(0.022, len, {
      p: [Math.sin(a) * 0.09, 0.2 + len * 0.4, -Math.cos(a) * 0.09],
      r: [-0.25 * Math.cos(a), 0, -Math.sin(a) * 0.55],
    }, 4), i === 0 ? I2 : I);
  }
  eyes(b, "glow", c.glow, { tilt: 0.1 });
  // detail: layered ice breastplate, ice gauntlets, frost belt, shin crystals
  for (const s of [1, -1]) {
    b.add("clear", "chest", g.oct(0.09, { p: [s * 0.075, 0.17, J.chestFront(0.17) + 0.03], s: [1.1, 0.8, 0.3], r: [0, -s * 0.3, s * 0.2] }), I2);
    b.add("clear", "chest", g.oct(0.07, { p: [s * 0.08, 0.05, J.chestFront(0.05) + 0.025], s: [1, 0.9, 0.3], r: [0, -s * 0.25, -s * 0.2] }), I);
  }
  for (const [s, n] of SIDES) {
    b.add("clear", `ha${n}`, g.oct(0.03, { p: [0, -0.1, -0.03], s: [1.4, 0.8, 1.2] }), I2);
    b.add("clear", `kn${n}`, g.oct(0.03, { p: [s * 0.045, -0.2, -0.02], s: [0.8, 2.2, 0.8], r: [0, 0, -s * 0.2] }), I);
  }
  pl0(b, "suit", "pelvis", J.pelv, 0.08, 0.03, 0.01, 0, PI * 2 - 0.01, "#2f6a9c", { t: { s: [1, 1, 0.74] }, seg: 14, n: 2 });
  b.add("glow", "pelvis", g.oct(0.02, { p: [0, 0.055, J.pelvFront(0.055) - 0.016], s: [1, 1, 0.5] }), c.glow);
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.55, metal: 0.1 }, clear: { opacity: 0.8, emissive: "#1d5670" }, glow: { color: c.glow, ei: 2.5 } },
    style: { ...STYLE },
    fx: [],
  };
}

// ---------------------------------------------------------------- BLAZE
function blaze(b: RigBuilder): Design {
  const c = HEROES.blaze;
  const g = b.g;
  const P = body(MALE, { sh: 0.2, chest: 0.98 });
  const J = humanoidBones(b, P);
  const C = c.color;
  const O = c.accent;
  const G = c.glow;
  humanoidBody(b, J, regions(["suit", C], { hand: ["glow2", O], foot: ["suit", "#22100b"], head: ["suit", "#2a140e"] }));
  const vein = (bone: string, pts: V3[], r = 0.005) => b.add("glow2", bone, g.tube(pts, r, undefined, 3), O);
  for (const s of [1, -1]) {
    vein("chest", [[0.08, -0.08], [0.18, 0.02], [0.12, 0.1], [0.35, 0.18], [0.7, 0.22]].map(([t, y]) => J.chestSurf(s * t, y, 0.002)));
    vein("chest", [[PI - 0.1, -0.08], [PI - 0.3, 0.06], [PI - 0.15, 0.16], [PI - 0.5, 0.23]].map(([t, y]) => J.chestSurf(s * t, y, 0.002)));
    vein("spine", [[0.1, -0.03], [0.25, 0.07], [0.12, 0.19]].map(([t, y]) => J.abdoSurf(s * t, y, 0.002)));
  }
  for (const [s, n] of SIDES) {
    vein(`sh${n}`, [[0.9, 0.0], [1.3, -0.1], [1.0, -0.19], [1.4, -0.28]].map(([t, y]) => J.limbSurf(J.upper, s * t, y, 0.002)));
    vein(`el${n}`, [[1.0, 0.0], [1.5, -0.1], [1.1, -0.2]].map(([t, y]) => J.limbSurf(J.fore, s * t, y, 0.002)));
    vein(`th${n}`, [[0.2, -0.02], [0.5, -0.14], [0.2, -0.27], [0.45, -0.4]].map(([t, y]) => J.limbSurf(J.thigh, s * t, y, 0.002)));
    vein(`kn${n}`, [[0.3, -0.02], [0.05, -0.14], [0.3, -0.28]].map(([t, y]) => J.limbSurf(J.shin, s * t, y, 0.002)));
    // charred shoulder plates
    b.add("suit", `sh${n}`, g.dome(0.095, 1.15, { p: [s * 0.02, 0.0, 0], s: [1, 0.8, 1], r: [0, 0, -s * 0.4] }, 7), "#2a140e");
    b.add("glow2", `sh${n}`, g.torus(0.087, 0.004, { p: [s * 0.055, -0.035, 0], r: [PI / 2, 0, -s * 0.4] }, PI * 2, 3, 16), O);
  }
  // furnace core
  const cy = 0.14;
  b.add("suit", "chest", g.cyl(0.048, 0.05, 0.03, { p: [0, cy, J.chestFront(cy) + 0.004], r: [PI / 2, 0, 0] }, 10), "#1c0b07");
  b.add("glow", "chest", g.sphere(0.034, { p: [0, cy, J.chestFront(cy) - 0.008], s: [1, 1, 0.5] }, 10, 8), G);
  b.add("glow2", "chest", g.torus(0.046, 0.007, { p: [0, cy, J.chestFront(cy) - 0.012] }, PI * 2, 4, 16), O);
  // belt
  b.add("suit", "pelvis", g.shell(band(J.pelv, 0.075, 0.025, 0.008, 2), 0, PI * 2, { s: [1, 1, 0.74] }, 12), "#1c0b07");
  b.add("glow2", "pelvis", g.box(0.05, 0.03, 0.02, { p: [0, 0.05, J.pelvFront(0.05) - 0.01] }), O);
  eyes(b, "glow", "#fff2b0", { tilt: 0.25, h: 0.01 });
  b.add("glow2", "head", g.box(0.05, 0.006, 0.01, { p: [0, 0.055, -0.098] }), O);
  addCape(b, {
    len: 0.86, wTop: 0.28, wBot: 0.5, y: 0.22, z: backZ(J, 0.22) + 0.01, curve: 0.06, flare: 0.12, jag: 0.12,
    mat: "glow2", color: O, flame: true,
  });
  // detail: charred metal bracers + greaves with ember seams, belt plates
  for (const [s, n] of SIDES) {
    pl0(b, "metal", `el${n}`, J.fore, -0.1, -0.235, 0.012, 0, PI * 2 - 0.01, "#2b1a14", { seg: 10 });
    b.add("glow2", `el${n}`, g.torus(profR(J.fore, -0.12) + 0.014, 0.0035, { p: [0, -0.12, 0], r: [PI / 2, 0, 0] }, PI * 2, 3, 14), O);
    pl0(b, "metal", `kn${n}`, J.shin, -0.06, -0.3, 0.012, 0, 2.4, "#2b1a14", { seg: 6 });
    b.add("glow2", `kn${n}`, g.box(0.006, 0.18, 0.006, { p: [0, -0.18, -(profR(J.shin, -0.18) + 0.026)] }), O);
  }
  for (let i = -2; i <= 2; i++) {
    const a = i * 0.42;
    const r = profR(J.pelv, 0.0) + 0.02;
    b.add("metal", "pelvis", g.box(0.045, 0.06, 0.012, { p: [Math.sin(a) * r, 0.0, -Math.cos(a) * r * 0.74], r: [0, -a, 0] }, 0.004), "#2b1a14");
  }
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.92, metal: 0 }, metal: { rough: 0.45, metal: 0.6 }, glow: { color: G, ei: 3 }, glow2: { color: O, ei: 2.3 } },
    style: { ...STYLE, fly: "oneForward", flicker: "fire" },
    fx: ["flameHair", "flameJets"],
    jets: [
      { bone: "ftR", p: [0, -0.088, -0.03] },
      { bone: "ftL", p: [0, -0.088, -0.03] },
      // boost: twin calf jets (doubles the booster count; never fire forward like fist jets would)
      { bone: "knR", p: [0, -0.2, 0.05], r: [-0.3, 0, 0], w: 0.8, len: 0.85, hot: 0.95, boostOnly: true },
      { bone: "knL", p: [0, -0.2, 0.05], r: [-0.3, 0, 0], w: 0.8, len: 0.85, hot: 0.95, boostOnly: true },
    ],
  };
}

// ---------------------------------------------------------------- PHANTOM
function phantom(b: RigBuilder): Design {
  const c = HEROES.phantom;
  const g = b.g;
  const P = body(MALE, { sh: 0.195, chest: 0.95, arm: 0.92, fore: 0.92, leg: 0.95, shin: 0.92 });
  const J = humanoidBones(b, P);
  const D = c.color;
  const V = c.accent;
  const CL = "#241b33";
  humanoidBody(b, J, regions(["suit", D], { head: ["suit", "#050407"], hand: ["suit", "#0e0b14"] }));
  // hood with violet rim, face in shadow
  b.add("suit", "head", g.ell(0.12, 0.142, 0.128, { p: [0, 0.14, 0.014] }), CL);
  b.add("suit", "head", g.cone(0.05, 0.13, { p: [0, 0.22, 0.1], r: [1.25, 0, 0] }, 8), CL);
  b.add("suit", "head", g.torus(0.089, 0.012, { p: [0, 0.128, -0.082], s: [1, 1.25, 1] }, PI * 2, 5, 18), V);
  eyes(b, "glow", c.glow, { tilt: 0.28, w: 0.028, h: 0.01 });
  // capelet mantle
  const mantle: Prof = [[0.075, 0.31], [0.16, 0.27], [0.235, 0.19], [0.26, 0.11]];
  b.add("suit", "chest", g.lathe(mantle, { s: [1, 1, 0.82] }, 12), CL);
  b.add("suit", "chest", g.lathe([[0.0, 0.11], [0.26, 0.11]], { s: [1, 1, 0.82] }, 12), CL);
  b.add("suit", "chest", g.torus(0.262, 0.008, { p: [0, 0.11, 0], r: [PI / 2, 0, 0], s: [1, 0.82, 1] }, PI * 2, 4, 28), V);
  // sash + leg wraps + bracers
  b.add("suit", "spine", g.shell(band(J.abdo, 0.02, -0.05, 0.008, 2), 0, PI * 2, { s: [1, 1, J.dz * 1.05] }, 12), V);
  for (const [s, n] of SIDES) {
    for (let i = 0; i < 3; i++) b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.12 - i * 0.09, -0.15 - i * 0.09, 0.005, 1), 0, PI * 2, undefined, 10), CL);
    b.add("suit", `el${n}`, g.shell(band(J.fore, -0.04, -0.24, 0.007, 3), 0, PI * 2, undefined, 8), CL);
    b.add("glow", `el${n}`, g.box(0.006, 0.16, 0.008, { p: [s * (profR(J.fore, -0.13) + 0.01), -0.13, 0] }), c.glow);
    // twin shadow daggers
    const blade: Pts2 = [[-0.016, 0], [0.016, 0], [0.01, -0.19], [0, -0.25], [-0.01, -0.19]];
    b.add("metal", `ha${n}`, g.box(0.05, 0.012, 0.022, { p: [0, -0.108, -0.004] }, 0.004), "#3a3050");
    b.add("glow", `ha${n}`, g.ext(blade, 0.007, { p: [0, -0.112, -0.004], r: [0, PI / 2, 0] }), c.glow);
  }
  addCape(b, {
    len: 1.0, wTop: 0.34, wBot: 0.64, y: 0.25, z: backZ(J, 0.25) + 0.015, curve: 0.11, flare: 0.2, jag: 0.07,
    mat: "suit", color: CL, hem: { mat: "suit", color: "#3d2575", h: 0.07 },
  });
  // detail: belt with pouches, thigh knife sheath, mantle clasp, mask straps
  pl0(b, "suit", "pelvis", J.pelv, 0.075, 0.035, 0.01, 0, PI * 2 - 0.01, "#120e18", { t: { s: [1, 1, 0.74] }, seg: 14, n: 2 });
  for (const a of [-1.1, 1.1, 2.4]) {
    const r = profR(J.pelv, 0.04) + 0.022;
    b.add("suit", "pelvis", g.box(0.045, 0.05, 0.03, { p: [Math.sin(a) * r, 0.04, -Math.cos(a) * r * 0.74], r: [0, -a, 0] }, 0.008), "#2a2238");
  }
  b.add("metal", "chest", g.cyl(0.026, 0.026, 0.012, { p: [0, 0.255, J.chestFront(0.255) - 0.03], r: [PI / 2, 0, 0] }, 12), "#8a7aa8");
  b.add("glow", "chest", g.oct(0.012, { p: [0, 0.255, J.chestFront(0.255) - 0.04] }), c.glow);
  b.add("suit", "thR", g.box(0.03, 0.17, 0.05, { p: [0.09, -0.15, -0.02], r: [0, 0, -0.1] }, 0.008), "#2a2238");
  b.add("metal", "thR", g.box(0.012, 0.05, 0.03, { p: [0.095, -0.04, -0.02], r: [0, 0, -0.1] }, 0.004), "#8a7aa8");
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.78 }, metal: { rough: 0.25, metal: 0.8 }, glow: { color: c.glow, ei: 2.6 } },
    style: { ...STYLE },
    fx: [],
  };
}

// ---------------------------------------------------------------- TEMPEST
function tempest(b: RigBuilder): Design {
  const c = HEROES.tempest;
  const g = b.g;
  const P = FEMALE;
  const J = humanoidBones(b, P);
  const PL = c.color;
  const T = c.accent;
  const HAIR = "#f2f4ff";
  const SKIN = "#d8a888";
  humanoidBody(b, J, regions(["suit", PL], {
    abdomen: ["suit", T], head: ["suit", SKIN], neck: ["suit", SKIN], shin: ["suit", "#d2cae0"], foot: ["suit", T],
  }));
  // flared robe skirt
  const skirt: Prof = [[0.146, 0.05], [0.16, -0.03], [0.18, -0.12], [0.205, -0.21]];
  b.add("suit", "pelvis", twoSided(g.lathe(skirt, { s: [1, 1, 0.82] }, 14)), PL);
  b.add("suit", "pelvis", twoSided(g.lathe([[0.2, -0.19], [0.207, -0.215]], { s: [1, 1, 0.82] }, 14)), T);
  // sash ties on the left hip
  b.add("suit", "pelvis", g.box(0.04, 0.26, 0.012, { p: [-0.16, -0.08, -0.02], r: [0.05, 1.3, 0.1] }, 0.004), T);
  b.add("suit", "pelvis", g.box(0.035, 0.2, 0.012, { p: [-0.16, -0.06, 0.03], r: [-0.1, 1.5, 0.05] }, 0.004), T);
  for (const [s, n] of SIDES) {
    b.add("metal", `el${n}`, g.shell(band(J.fore, -0.1, -0.24, 0.006, 3), 0, PI * 2, undefined, 10), T);
    b.add("metal", "chest", g.cyl(0.032, 0.032, 0.014, { p: [s * 0.12, 0.235, J.chestFront(0.235) - 0.005], r: [PI / 2 - 0.3, 0, 0] }, 10), T);
    b.add("glow", "chest", g.sphere(0.012, { p: [s * 0.12, 0.237, J.chestFront(0.235) - 0.014] }, 8, 6), c.glow);
  }
  // hair, domino mask, circlet
  b.add("suit", "head", g.ell(0.11, 0.122, 0.12, { p: [0, 0.158, 0.014] }), HAIR);
  b.add("suit", "head", g.cone(0.08, 0.44, { p: [0, -0.04, 0.1], r: [PI - 0.28, 0, 0] }, 10), HAIR);
  for (const s of [1, -1]) {
    b.add("suit", "head", g.box(0.085, 0.042, 0.02, { p: [s * 0.04, 0.135, -0.11], r: [0, -s * 0.42, 0] }, 0.008), T);
  }
  eyes(b, "glow", c.glow, { z: -0.122, w: 0.022, h: 0.009 });
  b.add("metal", "head", g.torus(0.102, 0.006, { p: [0, 0.19, -0.004], r: [PI / 2, 0, 0], s: [1, 1.1, 1] }, PI * 2, 4, 20), T);
  b.add("glow", "head", g.oct(0.016, { p: [0, 0.2, -0.115], s: [1, 1.4, 0.6] }), c.glow);
  addCape(b, {
    len: 1.1, wTop: 0.3, wBot: 0.62, y: 0.24, z: backZ(J, 0.24) + 0.012, curve: 0.08, flare: 0.2, jag: 0.05,
    mat: "suit", color: "#f4f1f9", hem: { mat: "suit", color: T, h: 0.08 },
  });
  // detail: upper-arm bands, chest brooch, calf wraps, belt gem
  for (const [s, n] of SIDES) {
    b.add("metal", `sh${n}`, g.torus(profR(J.upper, -0.08) + 0.006, 0.007, { p: [0, -0.08, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 16), T);
    for (let i = 0; i < 3; i++) b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.24 - i * 0.05, -0.27 - i * 0.05, 0.006, 1), 0, PI * 2, undefined, 12), T);
  }
  b.add("metal", "chest", g.cyl(0.026, 0.026, 0.01, { p: [0, 0.215, J.chestFront(0.215) - 0.008], r: [PI / 2 - 0.3, 0, 0] }, 12), T);
  b.add("glow", "chest", g.oct(0.014, { p: [0, 0.217, J.chestFront(0.215) - 0.016], s: [1, 1.3, 0.6] }), c.glow);
  b.add("glow", "pelvis", g.oct(0.016, { p: [0, 0.05, J.pelvFront(0.05) - 0.012], s: [1, 1.3, 0.6] }), c.glow);
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.7 }, metal: { rough: 0.22, metal: 0.8 }, glow: { color: c.glow, ei: 2.2 } },
    style: { ...STYLE, fly: "forward" },
    fx: ["wind"],
  };
}

// ---------------------------------------------------------------- BLUR
function blur(b: RigBuilder): Design {
  const c = HEROES.blur;
  const g = b.g;
  const P = body(MALE, { sh: 0.195, chest: 0.95, arm: 0.92, fore: 0.9, leg: 1.02, shin: 0.96, legLen: 1.02 });
  const J = humanoidBones(b, P);
  const CO = c.color;
  const LI = c.accent;
  const DK = "#132a70";
  humanoidBody(b, J, regions(["suit", CO], { hand: ["suit", DK], foot: ["suit", "#e9eef8"], neck: ["suit", DK] }));
  const chev = (bone: string, pts: V3[], r = 0.011) => b.add("glow2", bone, g.tube(pts, r, undefined, 4), LI);
  for (let k = 0; k < 2; k++) {
    const y0 = 0.225 - k * 0.07;
    for (const s of [1, -1]) chev("chest", [0, 1, 2, 3].map((i) => J.chestSurf(s * (1.05 - i * 0.35), y0 - i * 0.04, 0.003)));
  }
  for (const [s, n] of SIDES) {
    for (let k = 0; k < 2; k++) {
      const y0 = -0.1 - k * 0.07;
      for (const t of [1, -1]) chev(`th${n}`, [0, 1, 2].map((i) => J.limbSurf(J.thigh, s * 0.3 + t * (0.6 - i * 0.3), y0 - i * 0.03, 0.003)), 0.008);
    }
    b.add("glow2", `el${n}`, g.torus(profR(J.fore, -0.2) + 0.004, 0.007, { p: [0, -0.2, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 16), LI);
    b.add("glow2", `ft${n}`, g.box(0.1, 0.018, 0.25, { p: [0, -0.074, -0.055] }, 0.006), LI);
    // lightning-free speed fins on the calves
    b.add("suit", `kn${n}`, g.ext([[0, 0], [0.09, 0.01], [0, 0.05]], 0.008, { p: [s * 0.05, -0.12, 0.02], r: [0, -PI / 2, 0] }), "#3a62d8");
  }
  // streamlined helmet: swept crest + fins + wrap visor
  b.add("suit", "head", g.ell(0.1, 0.095, 0.13, { p: [0, 0.168, 0.035], r: [0.25, 0, 0] }), CO);
  for (const s of [1, -1]) {
    b.add("suit", "head", g.ext([[0, 0], [0.13, 0.02], [0.0, 0.06]], 0.01, { p: [s * 0.1, 0.13, -0.02], r: [0, -PI / 2, 0] }), "#3a62d8");
  }
  b.add("glow2", "head", g.torus(0.104, 0.017, { p: [0, 0.137, -0.006], r: [-PI / 2, 0, -0.12], s: [1, 1.12, 1] }, PI + 0.24, 5, 20), LI);
  b.add("suit", "head", g.box(0.05, 0.03, 0.03, { p: [0, 0.05, -0.1] }, 0.01), DK);
  // detail: earpieces, wrist bands, knee guards, sternum emblem
  for (const [s, n] of SIDES) {
    b.add("metal", "head", g.cyl(0.03, 0.034, 0.024, { p: [s * 0.102, 0.13, 0.0], r: [0, 0, PI / 2] }, 12), "#c9d2e6");
    b.add("metal", `el${n}`, g.shell(band(J.fore, -0.17, -0.235, 0.008, 2), 0, PI * 2 - 0.01, undefined, 12), "#c9d2e6");
    b.add("suit", `kn${n}`, g.box(0.07, 0.08, 0.028, { p: [0, -0.01, -0.056], r: [0.12, 0, 0] }, 0.014), DK);
  }
  b.add("metal", "chest", g.ext([[0, 0.05], [0.04, -0.03], [-0.04, -0.03]], 0.008, { p: [0, 0.13, J.chestFront(0.13) - 0.004] }), "#c9d2e6");
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.32, metal: 0.25 }, metal: { rough: 0.2, metal: 0.85 }, glow: { color: c.glow, ei: 2 }, glow2: { color: LI, ei: 1.7 } },
    style: { ...STYLE },
    fx: [],
  };
}

// ---------------------------------------------------------------- RANGER
function ranger(b: RigBuilder): Design {
  const c = HEROES.ranger;
  const g = b.g;
  const P = body(FEMALE, { sh: 0.19 });
  const J = humanoidBones(b, P);
  const OL = c.color;
  const TN = c.accent;
  const LE = "#3b2a17";
  const OD = "#2f3721";
  const SKIN = "#c8956c";
  humanoidBody(b, J, regions(["suit", OL], {
    pelvis: ["suit", OD], thigh: ["suit", OD], shin: ["suit", "#5a3f22"], foot: ["suit", LE], forearm: ["suit", TN],
    hand: ["suit", LE], head: ["suit", SKIN], neck: ["suit", SKIN],
  }));
  // hood + cowl + bandana
  b.add("suit", "head", g.ell(0.117, 0.136, 0.124, { p: [0, 0.142, 0.02] }), OL);
  b.add("suit", "head", g.torus(0.09, 0.012, { p: [0, 0.13, -0.078], s: [1, 1.25, 1] }, PI * 2, 5, 18), OD);
  b.add("suit", "head", g.ell(0.088, 0.05, 0.07, { p: [0, 0.058, -0.06] }), OD);
  eyes(b, "glow", c.glow, { w: 0.02, h: 0.008, tilt: 0.1 });
  const cowl: Prof = [[0.08, 0.31], [0.15, 0.275], [0.205, 0.215], [0.225, 0.16]];
  b.add("suit", "chest", g.lathe(cowl, { s: [1, 1, 0.8] }, 12), OL);
  b.add("suit", "chest", g.lathe([[0.0, 0.16], [0.225, 0.16]], { s: [1, 1, 0.8] }, 12), OL);
  // harness straps + belt + pouches
  const strap = (pts: V3[]) => b.add("suit", "chest", g.tube(pts, 0.011, undefined, 4), TN);
  strap([0, 1, 2, 3, 4, 5].map((i) => J.chestSurf(0.95 - i * 0.36, 0.235 - i * 0.065, 0.004)));
  strap([0, 1, 2, 3, 4, 5].map((i) => J.chestSurf(PI - 0.95 + i * 0.36, 0.235 - i * 0.065, 0.004)));
  b.add("suit", "pelvis", g.shell(band(J.pelv, 0.075, 0.03, 0.008, 2), 0, PI * 2, { s: [1, 1, 0.74] }, 12), TN);
  for (const a of [-0.9, 0.9, 1.5]) {
    const r = profR(J.pelv, 0.03) + 0.02;
    b.add("suit", "pelvis", g.box(0.055, 0.06, 0.035, { p: [Math.sin(a) * r, 0.025, -Math.cos(a) * r * 0.74], r: [0, -a, 0] }, 0.01), LE);
  }
  // quiver with energy arrows
  const bz = backZ(J, 0.1);
  const Q: TF = { p: [0.07, 0.07, bz + 0.065], r: [0.22, 0, -0.42] };
  b.add("suit", "chest", xf(g.cyl(0.05, 0.042, 0.44, undefined, 10), Q), TN);
  b.add("suit", "chest", xf(g.torus(0.05, 0.008, { p: [0, 0.22, 0], r: [PI / 2, 0, 0] }, PI * 2, 4, 14), Q), LE);
  for (let i = 0; i < 5; i++) {
    const dx = Math.cos(i * 1.3) * 0.024;
    const dz = Math.sin(i * 1.3) * 0.024;
    b.add("metal", "chest", xf(g.cyl(0.004, 0.004, 0.14, { p: [dx, 0.27, dz] }, 4), Q), "#d9d2c0");
    b.add("glow", "chest", xf(g.box(0.003, 0.045, 0.024, { p: [dx, 0.32, dz], r: [0, i, 0] }), Q), c.glow);
  }
  // compound bow in the left hand (limbs along hand-local Z)
  const bow: V3[] = [[0, 0.03, -0.56], [0, 0.05, -0.47], [0, 0.0, -0.32], [0, -0.045, -0.16], [0, -0.062, 0], [0, -0.045, 0.16], [0, 0.0, 0.32], [0, 0.05, 0.47], [0, 0.03, 0.56]];
  b.add("metal", "haL", g.tube(bow, 0.011, undefined, 5), "#2b2a26");
  b.add("suit", "haL", g.box(0.032, 0.036, 0.2, { p: [0, -0.062, 0] }, 0.01), TN);
  b.add("glow", "haL", g.tube([[0, 0.03, -0.56], [0, 0.03, 0], [0, 0.03, 0.56]], 0.0025, undefined, 3), c.glow);
  for (const z of [-0.55, 0.55]) b.add("metal", "haL", g.cyl(0.026, 0.026, 0.014, { p: [0, 0.035, z], r: [0, 0, PI / 2] }, 10), "#55524a");
  for (const [, n] of SIDES) b.add("suit", `kn${n}`, g.shell(band(J.shin, -0.02, -0.08, 0.008, 1), 0, PI * 2, undefined, 10), LE);
  // detail: archer's bracer, left shoulder pad, knee pads, belt buckle
  pl0(b, "suit", "elL", J.fore, -0.06, -0.22, 0.012, 0, PI * 2 - 0.01, LE, { seg: 10 });
  for (let i = 0; i < 3; i++) b.add("metal", "elL", g.sphere(0.008, { p: [-0.05, -0.09 - i * 0.05, -0.02] }, 6, 4), "#b3a37e");
  b.add("suit", "shL", g.dome(0.085, 1.2, { p: [-0.02, 0.0, 0], s: [1, 0.8, 1], r: [0, 0, 0.35] }, 10), LE);
  for (const [, n] of SIDES) b.add("suit", `kn${n}`, g.box(0.07, 0.075, 0.028, { p: [0, -0.01, -0.056], r: [0.12, 0, 0] }, 0.014), LE);
  b.add("metal", "pelvis", g.box(0.05, 0.04, 0.012, { p: [0, 0.055, J.pelvFront(0.055) - 0.014] }, 0.006), "#b3a37e");
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.8 }, metal: { rough: 0.35, metal: 0.7 }, glow: { color: c.glow, ei: 2.1 } },
    style: { ...STYLE, bow: true },
    fx: [],
  };
}

// ---------------------------------------------------------------- NULLFIELD
function nullfield(b: RigBuilder): Design {
  const c = HEROES.nullfield;
  const g = b.g;
  const P = body(MALE, { sh: 0.205 });
  const J = humanoidBones(b, P);
  const D = c.color;
  const V = c.accent;
  const MID = "#2f3344";
  humanoidBody(b, J, regions(["suit", D], { abdomen: ["suit", MID], hand: ["suit", MID], foot: ["suit", MID] }));
  // high collar
  b.add("suit", "chest", twoSided(g.lathe([[0.072, 0.35], [0.082, 0.32], [0.105, 0.28], [0.13, 0.25]], { s: [1, 1, 0.85] }, 12)), MID);
  // gravity-well emblem
  const ey = 0.14;
  const ez = J.chestFront(ey) - 0.006;
  b.add("glow", "chest", g.torus(0.052, 0.006, { p: [0, ey, ez] }, PI * 2, 4, 20), c.glow);
  b.add("glow2", "chest", g.torus(0.03, 0.006, { p: [0, ey, ez] }, PI * 2, 4, 16), V);
  b.add("glow", "chest", g.ico(0.013, { p: [0, ey, ez - 0.004] }), c.glow);
  for (const [s, n] of SIDES) {
    // shoulder discs
    b.add("metal", `sh${n}`, g.cyl(0.072, 0.072, 0.022, { p: [s * 0.08, 0.01, 0], r: [0, 0, PI / 2] }, 14), MID);
    b.add("glow2", `sh${n}`, g.torus(0.06, 0.005, { p: [s * 0.093, 0.01, 0], r: [0, PI / 2, 0] }, PI * 2, 3, 18), V);
    // straight violet lines + rings
    b.add("glow2", `sh${n}`, g.box(0.006, 0.2, 0.008, { p: [s * (profR(J.upper, -0.14) + 0.004), -0.14, 0] }), V);
    for (const y of [-0.08, -0.17]) b.add("glow", `el${n}`, g.torus(profR(J.fore, y) + 0.004, 0.0045, { p: [0, y, 0], r: [PI / 2, 0, 0] }, PI * 2, 3, 14), c.glow);
    b.add("glow2", `th${n}`, g.box(0.006, 0.36, 0.008, { p: [s * (profR(J.thigh, -0.2) + 0.003), -0.2, 0] }), V);
    for (const y of [-0.12, -0.22]) b.add("glow", `kn${n}`, g.torus(profR(J.shin, y) + 0.004, 0.0045, { p: [0, y, 0], r: [PI / 2, 0, 0] }, PI * 2, 3, 14), c.glow);
  }
  // helmet: glossy face plate + orbit band
  b.add("metal", "head", g.ell(0.088, 0.06, 0.05, { p: [0, 0.128, -0.088] }), "#0b0c11");
  b.add("glow2", "head", g.torus(0.112, 0.005, { p: [0, 0.135, -0.006], r: [PI / 2, 0, 0], s: [1, 1.1, 1] }, PI * 2, 3, 24), V);
  eyes(b, "glow", c.glow, { z: -0.128, w: 0.024, h: 0.007, tilt: 0.05 });
  // coat tails
  addCape(b, {
    len: 0.68, wTop: 0.3, wBot: 0.44, y: -0.04, z: backZ(J, -0.04) + 0.008, curve: 0.1, flare: 0.06, jag: 0,
    mat: "suit", color: MID, hem: { mat: "glow2", color: V, h: 0.025 },
  });
  // detail: gauntlets, chest panel lines, belt with emitter
  for (const [s, n] of SIDES) {
    pl0(b, "metal", `el${n}`, J.fore, -0.13, -0.235, 0.01, 0, PI * 2 - 0.01, "#1a1c25", { seg: 10 });
    b.add("glow2", "chest", g.tube([0, 1, 2, 3].map((i) => J.chestSurf(s * (0.35 + i * 0.12), 0.06 + i * 0.05, 0.003)), 0.0025, undefined, 3), V);
  }
  pl0(b, "metal", "pelvis", J.pelv, 0.08, 0.035, 0.01, 0, PI * 2 - 0.01, "#1a1c25", { t: { s: [1, 1, 0.74] }, seg: 14, n: 2 });
  b.add("glow", "pelvis", g.cyl(0.016, 0.016, 0.01, { p: [0, 0.058, J.pelvFront(0.058) - 0.014], r: [PI / 2, 0, 0] }, 12), c.glow);
  teamBands(b, J);
  return {
    J,
    mats: {
      suit: { rough: 0.55, metal: 0.2 }, metal: { rough: 0.18, metal: 0.4 },
      glow: { color: c.glow, ei: 2.4 }, glow2: { color: V, ei: 2.1 },
    },
    style: { ...STYLE },
    fx: ["orbs"],
  };
}

// ---------------------------------------------------------------- SHARD
function shard(b: RigBuilder): Design {
  const c = HEROES.shard;
  const g = b.g;
  const P = body(MALE, {
    sh: 0.25, chest: 1.3, chestD: 0.72, waist: 1.22, hip: 1.18, arm: 1.35, fore: 1.42, leg: 1.32, shin: 1.28,
    head: 0.95, legLen: 0.95, armLen: 1.03, fist: 1.35, neck: 0.75, foot: 1.2,
  });
  const J = humanoidBones(b, P);
  const DP = c.accent;
  const C1 = c.color;
  const C2 = "#9ff3ea";
  humanoidBody(b, J, regions(["suit", DP], { head: ["suit", "#0f2a35"] }));
  const xtal = (bone: string, gg: ReturnType<typeof g.oct>, col = C1) => b.add("clear", bone, gg, col);
  for (const [s, n] of SIDES) {
    xtal(`sh${n}`, g.oct(0.12, { p: [s * 0.05, 0.05, 0], s: [1.1, 1.4, 1], r: [0, 0.4, -s * 0.4] }));
    xtal(`sh${n}`, g.oct(0.06, { p: [s * 0.11, 0.17, -0.02], s: [0.8, 2.2, 0.8], r: [0, 0, -s * 0.5] }), C2);
    xtal(`sh${n}`, g.oct(0.05, { p: [s * 0.03, 0.16, 0.06], s: [0.8, 2.0, 0.8], r: [0.45, 0, -s * 0.2] }));
    xtal("chest", g.oct(0.12, { p: [s * 0.085, 0.13, J.chestFront(0.13) + 0.032], s: [1, 0.9, 0.35], r: [0, -s * 0.35, 0] }), s > 0 ? C1 : C2);
    xtal(`el${n}`, g.oct(0.075, { p: [s * 0.04, -0.12, 0], s: [0.9, 2.0, 0.9], r: [0, 0, -s * 0.12] }));
    xtal(`el${n}`, g.cone(0.035, 0.13, { p: [0, 0.0, 0.07], r: [1.9, 0, 0] }, 4), C2);
    xtal(`ha${n}`, g.ico(0.05, { p: [0, -0.078, -0.03] }), C2);
    xtal(`th${n}`, g.oct(0.085, { p: [0, -0.16, -0.065], s: [1, 1.8, 0.6] }));
    xtal(`th${n}`, g.oct(0.06, { p: [s * 0.08, -0.08, 0], s: [0.6, 1.6, 1] }), C2);
    xtal(`kn${n}`, g.ico(0.055, { p: [0, 0, -0.06] }), C2);
    xtal(`kn${n}`, g.oct(0.07, { p: [0, -0.17, -0.05], s: [1, 2.2, 0.6] }));
    xtal("spine", g.oct(0.05, { p: [s * 0.06, 0.12, J.abdoFront(0.12) + 0.02], s: [1, 1, 0.5] }), C2);
    xtal("spine", g.oct(0.045, { p: [s * 0.055, 0.03, J.abdoFront(0.03) + 0.018], s: [1, 1, 0.5] }));
  }
  for (let i = 0; i < 4; i++) {
    const y = 0.24 - i * 0.085;
    xtal("chest", g.cone(0.05, 0.17 - i * 0.02, { p: [0, y, backZ(J, y) + 0.04], r: [1.15, 0, 0] }, 4), i % 2 ? C1 : C2);
  }
  // glowing core under the plates
  b.add("glow", "chest", g.ico(0.05, { p: [0, 0.12, J.chestFront(0.12) + 0.03] }), c.glow);
  // faceted helm over a dark face with bright eyes
  eyes(b, "glow", c.glow, { w: 0.028, h: 0.01, tilt: 0.2 });
  xtal("head", g.ico(0.142, { p: [0, 0.13, 0.0], s: [0.92, 1.05, 1.0] }), "#7fe6dc");
  xtal("head", g.oct(0.04, { p: [0, 0.29, 0.0], s: [0.7, 2.2, 0.7] }), C2);
  xtal("head", g.oct(0.03, { p: [0.07, 0.25, 0.0], s: [0.7, 2.0, 0.7], r: [0, 0, -0.5] }));
  xtal("head", g.oct(0.03, { p: [-0.07, 0.25, 0.0], s: [0.7, 2.0, 0.7], r: [0, 0, 0.5] }));
  // detail: back crystal cluster, crystal knuckles, forearm spikes
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * PI * 2;
    xtal("chest", g.oct(0.045, { p: [Math.cos(a) * 0.07, 0.15 + Math.sin(a) * 0.06, backZ(J, 0.15) + 0.03], s: [0.7, 1.8, 0.7], r: [0.9, a, 0] }), i % 2 ? C1 : C2);
  }
  for (const [s, n] of SIDES) {
    for (let k = -1; k <= 1; k++) xtal(`ha${n}`, g.oct(0.02, { p: [k * 0.03, -0.11, -0.05], s: [0.8, 1.3, 0.8], r: [-0.6, 0, 0] }), C2);
    xtal(`el${n}`, g.cone(0.025, 0.1, { p: [s * 0.06, -0.15, 0.02], r: [0, 0, -s * 1.2] }, 4), C1);
  }
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.6, metal: 0.15 }, clear: { opacity: 0.74, emissive: "#1a5c58", rough: 0.06, metal: 0.2, env: 1.2 }, glow: { color: c.glow, ei: 2.6 } },
    style: { ...STYLE, armsOut: 0.22 },
    fx: [],
  };
}

// ---------------------------------------------------------------- SOLARA
function solara(b: RigBuilder): Design {
  const c = HEROES.solara;
  const g = b.g;
  const P = FEMALE;
  const J = humanoidBones(b, P);
  const CR = c.color;
  const AU = c.accent;
  const HAIR = "#f1cf78";
  const SKIN = "#d9a77f";
  humanoidBody(b, J, regions(["suit", CR], {
    forearm: ["metal", AU], shin: ["metal", AU], foot: ["metal", AU], head: ["suit", SKIN], neck: ["suit", SKIN],
  }));
  // gold gorget, belt, shoulder caps
  b.add("metal", "chest", twoSided(g.lathe([[0.075, 0.315], [0.12, 0.285], [0.168, 0.235], [0.172, 0.21]], { s: [1, 1, 0.78] }, 14)), AU);
  b.add("metal", "pelvis", g.shell(band(J.pelv, 0.078, 0.03, 0.008, 2), 0, PI * 2, { s: [1, 1, 0.74] }, 14), AU);
  for (const [s, n] of SIDES) {
    b.add("metal", `sh${n}`, g.dome(0.085, 1.15, { p: [s * 0.015, 0.0, 0], s: [1, 0.75, 1], r: [0, 0, -s * 0.3] }, 10), AU);
    b.add("glow", `el${n}`, g.torus(profR(J.fore, -0.03) + 0.006, 0.005, { p: [0, -0.03, 0], r: [PI / 2, 0, 0] }, PI * 2, 3, 14), c.glow);
  }
  // sun emblem
  const sy = 0.15;
  const sz = J.chestFront(sy) - 0.004;
  b.add("glow", "chest", g.cyl(0.03, 0.03, 0.01, { p: [0, sy, sz], r: [PI / 2, 0, 0] }, 12), c.glow);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * PI * 2;
    b.add("metal", "chest", g.ext([[-0.009, 0], [0.009, 0], [0, 0.03]], 0.008, { p: [Math.sin(a) * 0.036, sy + Math.cos(a) * 0.036, sz + 0.002], r: [0, 0, -a] }), AU);
  }
  // hair + tiara
  b.add("suit", "head", g.ell(0.109, 0.12, 0.12, { p: [0, 0.16, 0.014] }), HAIR);
  b.add("suit", "head", g.cone(0.078, 0.4, { p: [0, -0.02, 0.1], r: [PI - 0.3, 0, 0] }, 10), HAIR);
  b.add("metal", "head", g.torus(0.103, 0.007, { p: [0, 0.192, -0.004], r: [PI / 2, 0, 0], s: [1, 1.1, 1] }, PI * 2, 4, 20), AU);
  b.add("metal", "head", g.cone(0.022, 0.06, { p: [0, 0.22, -0.11] }, 6), AU);
  b.add("glow", "head", g.sphere(0.011, { p: [0, 0.2, -0.118] }, 8, 6), c.glow);
  eyes(b, "glow", c.glow, { w: 0.02, h: 0.008, tilt: 0.12 });
  // detail: gold bodice plates, bracers, knee caps, sun-ray belt
  for (const s of [1, -1]) {
    pl0(b, "metal", "chest", J.torso, 0.2, 0.06, 0.014, s * 0.55, 0.9, AU, { t: { s: [1, 1, J.dz] }, seg: 5 });
  }
  for (const [, n] of SIDES) {
    b.add("metal", `kn${n}`, g.dome(0.05, 1.3, { p: [0, 0.0, -0.035], r: [-PI / 2, 0, 0], s: [1, 1, 0.7] }, 10), AU);
    b.add("glow", `kn${n}`, g.sphere(0.008, { p: [0, 0.0, -0.075] }, 6, 4), c.glow);
  }
  for (let i = -3; i <= 3; i++) {
    const a = i * 0.3;
    const r = profR(J.pelv, 0.0) + 0.012;
    b.add("metal", "pelvis", g.ext([[-0.012, 0], [0.012, 0], [0, -0.06]], 0.006, { p: [Math.sin(a) * r, 0.03, -Math.cos(a) * r * 0.74], r: [0.25, -a, 0] }), AU);
  }
  teamBands(b, J);
  return {
    J,
    mats: { suit: { rough: 0.55 }, metal: { rough: 0.22, metal: 0.85 }, glow: { color: c.glow, ei: 2.5 } },
    style: { ...STYLE, fly: "forward" },
    fx: ["halo", "wings"],
  };
}

const BUILDERS: Record<HeroId, (b: RigBuilder) => Design> = {
  aegis, goliath, weaver, volt, frostbite, blaze, phantom, tempest, blur, ranger, nullfield, shard, solara,
};

export function buildDesign(id: HeroId, b: RigBuilder): Design {
  return BUILDERS[id](b);
}
