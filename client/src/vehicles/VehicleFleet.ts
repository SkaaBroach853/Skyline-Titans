// Every drivable car of the city in a handful of instanced draw calls:
//   1 body (paint + trim, per-car paint colour, damage dents / soot / char)
//   2 glass (dark reflective, shatters when wrecked)
//   3 wheels (4 instances per car: rolling with speed, front wheels steer)
//   4 lights (head / tail / brake / indicators, emissive)
//   5 fire + smoke billboards for burning wrecks (pooled, nearest cars only)
// Body, glass and lights share ONE per-car instance-matrix buffer and ONE
// per-car state buffer, so a car that changes costs one matrix write.
//
// Conventions: car origin at ground centre, forward = -Z at yaw 0, Euler order
// YXZ (yaw, then pitch about the car's right axis, then roll about its forward
// axis). Pitch / roll pivot at the centre of mass (0, PIVOT_Y, 0) so a car
// lying upside-down at the same y rests on its roof.

import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { fallbackEnv } from "../heroes/env";
import { addRim } from "../engine/rim";
import { WORLD, isWater } from "@st/shared";
import { swellAt, type SwellSample } from "../world/water";
import { terrainHeight } from "../world/terrain";

const _swell: SwellSample = { h: 0, sx: 0, sz: 0 };

export interface CarVisual {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Forward speed (m/s, negative when reversing): spins the wheels. */
  speed: number;
  /** Steering input -1 (left) .. 1 (right), as VehicleBody.steer. */
  steer: number;
  brake: boolean;
  /** 0..1 */
  damage: number;
  wrecked: boolean;
  hidden: boolean;
}

type Quality = "low" | "medium" | "high";

/** Centre-of-mass height used as the pitch / roll pivot. */
export const PIVOT_Y = 0.72;
const WHEEL_R = 0.36;
const WHEEL_X = 0.82;
const WHEEL_Z = 1.4;
const MAX_STEER = 0.52;
const SPIN_RANGE = 160;
const FX_RANGE = 250;

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
/** Paint palette (linear), matching the city's parked-car palette. */
export const CAR_PALETTE: readonly THREE.Color[] = [
  lin(0.62, 0.62, 0.6), // white
  lin(0.02, 0.02, 0.025), // black
  lin(0.32, 0.33, 0.35), // silver
  lin(0.45, 0.03, 0.03), // red
  lin(0.03, 0.09, 0.32), // blue
  lin(0.75, 0.48, 0.02), // amber
  lin(0.03, 0.14, 0.08), // green
  lin(0.62, 0.17, 0.02), // orange
];

// ------------------------------------------------------------------ geometry
interface Part {
  g: THREE.BufferGeometry;
  /** Vertex colour (linear). Paint parts use white. */
  c: THREE.Color;
  paint: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

function tf(g: THREE.BufferGeometry, p: [number, number, number], r: [number, number, number] = [0, 0, 0]): THREE.BufferGeometry {
  _e.set(r[0], r[1], r[2]);
  _q.setFromEuler(_e);
  _m.compose(_p.set(p[0], p[1], p[2]), _q, _s.set(1, 1, 1));
  return g.applyMatrix4(_m);
}

/** Side-profile (z, y) polygon extruded across the car's width (x), centred. */
function sideExtrude(pts: Array<[number, number]>, width: number, bevel: number, bevelSize: number, segs: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const depth = Math.max(0.01, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize,
    bevelSegments: segs,
    curveSegments: 6,
  });
  // shape (x = car z, y) extruded along +Z  ->  car: z = shape x, x = -shape z
  g.rotateY(-Math.PI / 2);
  g.translate(depth / 2, 0, 0);
  return g;
}

function arch(pts: Array<[number, number]>, c: number, r: number, n: number): void {
  pts.push([c + r, 0.27]);
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI;
    pts.push([c + r * Math.cos(a), 0.36 + r * Math.sin(a)]);
  }
  pts.push([c - r, 0.27]);
}

/** Width scale of the car at height y / length z: tumblehome, rocker tuck, tapered nose / tail. */
function widthK(y: number, z: number): number {
  const ss = THREE.MathUtils.smoothstep;
  let k = 1;
  k *= 1 - 0.075 * ss(Math.abs(z), 1.55, 2.4); // plan-view taper at the bumpers
  k *= 1 - 0.045 * ss(y, 0.62, 1.0); // shoulder tumble
  k *= 1 - 0.16 * ss(y, 1.0, 1.46); // greenhouse tumblehome
  k *= 1 - 0.035 * ss(-y, -0.45, -0.25); // rocker tuck
  return k;
}

/** Sculpt every car part the same way (x scaled by widthK). */
function shapeCar(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) * widthK(pos.getY(i), pos.getZ(i)));
  return g;
}

function prep(p: Part, extra?: (g: THREE.BufferGeometry) => void): THREE.BufferGeometry {
  let g = p.g.index ? p.g.toNonIndexed() : p.g;
  for (const k of Object.keys(g.attributes)) if (k !== "position") g.deleteAttribute(k);
  g.clearGroups();
  // remember the flat side faces (|n.x| ~ 1) before sculpting: the big extruded side caps are
  // triangulated in long slivers, so after the width sculpt they would shade as visible facets.
  // Give them the analytic normal of the sculpted surface x = x0 * widthK(y, z) instead.
  g.computeVertexNormals();
  const n0 = (g.getAttribute("normal") as THREE.BufferAttribute).array.slice() as Float32Array;
  const x0 = (g.getAttribute("position") as THREE.BufferAttribute).array.slice() as Float32Array;
  g = toCreasedNormals(shapeCar(g), 0.75);
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const nor = g.getAttribute("normal") as THREE.BufferAttribute;
  const n = pos.count;
  const e = 0.01;
  for (let i = 0; i < n; i++) {
    const nx = n0[i * 3];
    if (Math.abs(nx) < 0.97) continue;
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(x0[i * 3]);
    const ky = (widthK(y + e, z) - widthK(y - e, z)) / (2 * e);
    const kz = (widthK(y, z + e) - widthK(y, z - e)) / (2 * e);
    const sg = Math.sign(nx);
    const ny = -ax * ky;
    const nz = -ax * kz;
    const l = Math.hypot(1, ny, nz);
    nor.setXYZ(i, sg / l, ny / l, nz / l);
  }
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) p.c.toArray(col, i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setAttribute("aPaint", new THREE.BufferAttribute(new Float32Array(n).fill(p.paint), 1));
  extra?.(g);
  return g;
}

function mergeParts(parts: Part[]): THREE.BufferGeometry {
  const list = parts.map((p) => prep(p));
  const m = mergeGeometries(list, false);
  for (const l of list) l.dispose();
  if (!m) throw new Error("car merge failed");
  m.computeBoundingSphere();
  return m;
}

function slab(len: number, w: number, th: number, a: [number, number], b: [number, number], out: number): THREE.BufferGeometry {
  // a glass / trim plate spanning (z, y) a -> b, width w across x, offset `out` along its outward normal
  const dz = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = Math.hypot(dz, dy);
  const g = new THREE.BoxGeometry(w, th, len > 0 ? len : L);
  const ang = Math.atan2(dy, dz);
  // box length along local z; rotate about x so it follows the slope
  g.rotateX(-ang);
  // outward normal in (z, y): rotate the direction by +90 deg -> (-dy, dz)
  const nz = -dy / L;
  const ny = dz / L;
  g.translate(0, (a[1] + b[1]) / 2 + ny * out, (a[0] + b[0]) / 2 + nz * out);
  return g;
}

interface CarGeoms {
  body: THREE.BufferGeometry;
  glass: THREE.BufferGeometry;
  lights: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry;
}

const GEOMS = new Map<Quality, CarGeoms>();

function buildGeoms(q: Quality): CarGeoms {
  const hit = GEOMS.get(q);
  if (hit) return hit;
  const segs = q === "low" ? 1 : q === "high" ? 3 : 2;
  const arcN = q === "low" ? 6 : 10;
  const WHITE = lin(1, 1, 1);
  const BLACK = lin(0.018, 0.019, 0.021);
  const DARK = lin(0.045, 0.047, 0.05);
  const CHROME = lin(0.62, 0.63, 0.65);
  const PLATE = lin(0.78, 0.78, 0.74);

  // ---- lower body side profile (z forward-negative, y up)
  const prof: Array<[number, number]> = [
    [-2.25, 0.3], [-2.33, 0.42], [-2.34, 0.6], [-2.28, 0.7], [-2.13, 0.775],
    [-1.6, 0.865], [-1.0, 0.93], [0.2, 0.985], [1.05, 1.0], [1.6, 1.0], [2.02, 0.985],
    [2.24, 0.93], [2.32, 0.8], [2.34, 0.58], [2.3, 0.35], [2.2, 0.28],
  ];
  arch(prof, WHEEL_Z, 0.47, arcN);
  prof.push([0.9, 0.27], [-0.9, 0.27]);
  arch(prof, -WHEEL_Z, 0.47, arcN);
  prof.push([-2.18, 0.27]);
  const body: Part[] = [];
  body.push({ g: sideExtrude(prof, 1.9, 0.08, 0.05, segs), c: WHITE, paint: 1 });
  // ---- greenhouse (painted), windows are separate glass panels
  const gh: Array<[number, number]> = [[-1.0, 0.9], [-0.98, 0.95], [-0.3, 1.33], [-0.12, 1.37], [0.78, 1.37], [0.98, 1.33], [1.62, 1.0], [1.64, 0.9]];
  body.push({ g: sideExtrude(gh, 1.7, 0.07, 0.055, segs), c: WHITE, paint: 1 });
  // shark-fin antenna
  body.push({ g: tf(new THREE.BoxGeometry(0.05, 0.06, 0.18), [0, 1.44, 0.72], [0.25, 0, 0]), c: BLACK, paint: 0 });
  // bumpers / grille / diffuser / skirts
  body.push({ g: tf(new THREE.BoxGeometry(1.62, 0.11, 0.16), [0, 0.32, -2.27]), c: BLACK, paint: 0 });
  body.push({ g: tf(new THREE.BoxGeometry(0.98, 0.16, 0.05), [0, 0.5, -2.37]), c: DARK, paint: 0 });
  for (let i = 0; i < 4; i++) body.push({ g: tf(new THREE.BoxGeometry(0.9, 0.012, 0.02), [0, 0.45 + i * 0.033, -2.395]), c: CHROME, paint: 0 });
  body.push({ g: tf(new THREE.BoxGeometry(1.58, 0.12, 0.14), [0, 0.33, 2.29]), c: BLACK, paint: 0 });
  for (const s of [1, -1]) {
    body.push({ g: tf(new THREE.CylinderGeometry(0.045, 0.045, 0.06, 10).rotateX(Math.PI / 2), [s * 0.45, 0.3, 2.36]), c: CHROME, paint: 0 });
    body.push({ g: tf(new THREE.BoxGeometry(0.05, 0.09, 1.72), [s * 0.925, 0.31, 0]), c: BLACK, paint: 0 });
    // door seams + handles
    for (const z of [-0.93, 0.22, 1.1]) body.push({ g: tf(new THREE.BoxGeometry(0.012, 0.55, 0.012), [s * 0.955, 0.67, z]), c: DARK, paint: 0 });
    for (const z of [-0.18, 0.78]) body.push({ g: tf(new THREE.BoxGeometry(0.03, 0.035, 0.16), [s * 0.962, 0.86, z]), c: CHROME, paint: 0 });
    // mirrors
    body.push({ g: tf(new THREE.BoxGeometry(0.17, 0.1, 0.13), [s * 1.0, 1.02, -0.74], [0, s * 0.15, 0]), c: WHITE, paint: 1 });
    body.push({ g: tf(new THREE.BoxGeometry(0.1, 0.04, 0.06), [s * 0.9, 0.99, -0.72]), c: BLACK, paint: 0 });
    // window surround trim at the beltline
    body.push({ g: tf(new THREE.BoxGeometry(0.02, 0.025, 2.3), [s * 0.845, 0.995, 0.26]), c: CHROME, paint: 0 });
    // B-pillar (black)
    body.push({ g: tf(new THREE.BoxGeometry(0.03, 0.34, 0.1), [s * 0.86, 1.17, 0.19]), c: BLACK, paint: 0 });
  }
  body.push({ g: tf(new THREE.BoxGeometry(0.52, 0.12, 0.02), [0, 0.42, -2.39]), c: PLATE, paint: 0 });
  body.push({ g: tf(new THREE.BoxGeometry(0.52, 0.12, 0.02), [0, 0.52, 2.39], [-0.15, 0, 0]), c: PLATE, paint: 0 });
  // under-tray (dark, hides the inside of the shell from low angles)
  body.push({ g: tf(new THREE.BoxGeometry(1.7, 0.04, 4.3), [0, 0.29, 0]), c: BLACK, paint: 0 });
  const bodyG = mergeParts(body);

  // ---- glass panels (shaped with the same tumblehome)
  const glass: Part[] = [];
  const GL = lin(1, 1, 1);
  glass.push({ g: slab(0, 1.5, 0.012, [-0.96, 0.96], [-0.31, 1.32], 0.072), c: GL, paint: 0 });
  glass.push({ g: slab(0, 1.48, 0.012, [0.98, 1.32], [1.6, 1.0], 0.072), c: GL, paint: 0 });
  const win = (pts: Array<[number, number]>, s: number) => {
    const sh = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    g.translate(s * 0.868 + (s > 0 ? 0.012 : 0), 0, 0);
    return g;
  };
  for (const s of [1, -1]) {
    glass.push({ g: win([[-0.84, 1.0], [-0.3, 1.3], [0.13, 1.3], [0.13, 1.0]], s), c: GL, paint: 0 });
    glass.push({ g: win([[0.25, 1.0], [0.25, 1.3], [0.78, 1.3], [1.36, 1.01]], s), c: GL, paint: 0 });
  }
  const glassG = mergeParts(glass);

  // ---- lights (vertex colour encodes the kind: head white, tail red, amber)
  const HEAD = lin(1, 0.96, 0.86);
  const TAIL = lin(1, 0.04, 0.03);
  const AMB = lin(1, 0.45, 0.02);
  const lights: Part[] = [];
  for (const s of [1, -1]) {
    lights.push({ g: tf(new THREE.BoxGeometry(0.44, 0.085, 0.1), [s * 0.6, 0.695, -2.29], [0.35, s * 0.22, 0]), c: HEAD, paint: 0 });
    lights.push({ g: tf(new THREE.BoxGeometry(0.4, 0.022, 0.08), [s * 0.62, 0.635, -2.31], [0, s * 0.22, 0]), c: HEAD, paint: 0 });
    lights.push({ g: tf(new THREE.BoxGeometry(0.1, 0.05, 0.05), [s * 0.86, 0.66, -2.16], [0, s * 0.6, 0]), c: AMB, paint: 0 });
    lights.push({ g: tf(new THREE.BoxGeometry(0.42, 0.1, 0.08), [s * 0.6, 0.845, 2.3], [-0.5, -s * 0.18, 0]), c: TAIL, paint: 0 });
  }
  lights.push({ g: tf(new THREE.BoxGeometry(0.76, 0.025, 0.06), [0, 0.87, 2.29], [-0.5, 0, 0]), c: TAIL, paint: 0 });
  lights.push({ g: tf(new THREE.BoxGeometry(0.22, 0.03, 0.05), [0, 1.385, 1.12], [-0.6, 0, 0]), c: TAIL, paint: 0 });
  const lightG = mergeParts(lights);

  // ---- wheel: rounded tyre + 5-spoke rim (both faces, axle along X)
  const wseg = q === "low" ? 12 : q === "high" ? 24 : 18;
  const tyreProf: THREE.Vector2[] = [];
  const tw = 0.125;
  const pts: Array<[number, number]> = [
    [0.245, -tw], [0.3, -tw], [0.34, -tw + 0.015], [0.36, -tw + 0.045], [0.362, 0], [0.36, tw - 0.045], [0.34, tw - 0.015], [0.3, tw], [0.245, tw],
  ];
  for (const [r, y] of pts) tyreProf.push(new THREE.Vector2(r, y));
  const wparts: Part[] = [];
  const TYRE = lin(0.022, 0.022, 0.024);
  const RIM = lin(0.55, 0.56, 0.58);
  const HUB = lin(0.08, 0.08, 0.085);
  wparts.push({ g: new THREE.LatheGeometry(tyreProf, wseg).rotateZ(Math.PI / 2), c: TYRE, paint: 0 });
  wparts.push({ g: new THREE.CylinderGeometry(0.246, 0.246, 0.2, wseg, 1, true).rotateZ(Math.PI / 2), c: RIM, paint: 0 });
  wparts.push({ g: new THREE.CylinderGeometry(0.2, 0.2, 0.16, wseg).rotateZ(Math.PI / 2), c: HUB, paint: 0 });
  for (const s of [1, -1]) {
    wparts.push({ g: new THREE.TorusGeometry(0.228, 0.018, 4, wseg).rotateY(Math.PI / 2).translate(s * 0.1, 0, 0), c: RIM, paint: 0 });
    wparts.push({ g: new THREE.CylinderGeometry(0.05, 0.06, 0.03, 10).rotateZ(Math.PI / 2).translate(s * 0.095, 0, 0), c: RIM, paint: 0 });
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      const sp = new THREE.BoxGeometry(0.025, 0.2, 0.045);
      sp.translate(0, 0.12, 0);
      sp.rotateX(a);
      sp.translate(s * 0.092, 0, 0);
      wparts.push({ g: sp, c: RIM, paint: 0 });
    }
  }
  const wl = wparts.map((p) => {
    let g = p.g.index ? p.g.toNonIndexed() : p.g;
    for (const k of Object.keys(g.attributes)) if (k !== "position") g.deleteAttribute(k);
    g.clearGroups();
    g = toCreasedNormals(g, 0.8);
    const n = g.getAttribute("position").count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) p.c.toArray(col, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return g;
  });
  const wheelG = mergeGeometries(wl, false);
  for (const l of wl) l.dispose();
  if (!wheelG) throw new Error("wheel merge failed");
  const out = { body: bodyG, glass: glassG, lights: lightG, wheel: wheelG };
  GEOMS.set(q, out);
  return out;
}

// ------------------------------------------------------------------ shaders
const NOISE_GLSL = /* glsl */ `
float vfHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vfNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(vfHash(i), vfHash(i + vec3(1,0,0)), f.x), mix(vfHash(i + vec3(0,1,0)), vfHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(vfHash(i + vec3(0,0,1)), vfHash(i + vec3(1,0,1)), f.x), mix(vfHash(i + vec3(0,1,1)), vfHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}`;

function bodyMaterial(env: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.45, envMap: env, envMapIntensity: 1.0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute float aPaint;
attribute vec3 aCol;
attribute vec4 aState;
varying float vPaint;
varying vec3 vCol;
varying vec4 vState;
varying vec3 vLocal;
${NOISE_GLSL}`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vPaint = aPaint; vCol = aCol; vState = aState; vLocal = position;
if (aState.x > 0.01) {
  float dn = vfNoise(position * 2.1 + aState.w * 13.0);
  float dent = smoothstep(0.45, 0.95, dn) * aState.x;
  transformed -= normal * dent * 0.11 * aPaint;
}`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying float vPaint;
varying vec3 vCol;
varying vec4 vState;
varying vec3 vLocal;
${NOISE_GLSL}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, vCol, vPaint);
float soot = vfNoise(vLocal * 3.3 + vState.w * 7.0);
diffuseColor.rgb *= 1.0 - vState.x * 0.7 * smoothstep(0.3, 0.8, soot);
vec3 charred = vec3(0.028, 0.024, 0.021) * (0.6 + 0.8 * vfNoise(vLocal * 9.0));
charred += vec3(0.16, 0.05, 0.01) * smoothstep(0.82, 0.95, vfNoise(vLocal * 4.0 + 3.0)); // rust / glowing embers
diffuseColor.rgb = mix(diffuseColor.rgb, charred, vState.y);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
roughnessFactor = mix(mix(0.55, 0.26, vPaint), 0.93, vState.y) + vState.x * 0.08 * smoothstep(0.3, 0.8, soot);`,
      )
      .replace(
        "#include <metalnessmap_fragment>",
        `#include <metalnessmap_fragment>
metalnessFactor = mix(mix(0.25, 0.18, vPaint), 0.05, vState.y);`,
      );
  };
  return m;
}

function glassMaterial(env: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: lin(0.035, 0.045, 0.06), roughness: 0.06, metalness: 0.85, envMap: env, envMapIntensity: 1.4,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aState;\nvarying vec4 vState;\nvarying vec3 vLocal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvState = aState; vLocal = position;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec4 vState;\nvarying vec3 vLocal;\n${NOISE_GLSL}`)
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
if (vState.y > 0.5) {
  float cr = vfNoise(vLocal * 14.0);
  if (cr > 0.42) discard;
  diffuseColor.rgb *= 0.3;
}
float crack = (1.0 - smoothstep(0.0, 0.018, abs(vfNoise(vLocal * 7.0 + vState.w) - 0.5))) * step(0.45, vState.x);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55), crack * 0.55);`,
      );
  };
  return m;
}

function lightMaterial(): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aState;\nvarying vec4 vState;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvState = aState;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec4 vState;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
float isTail = step(vColor.g, 0.2);
float isAmber = step(0.3, vColor.g) * step(vColor.g, 0.6);
float k = mix(2.2, 0.55 + 3.2 * vState.z, isTail);
k = mix(k, 1.2, isAmber);
k *= 1.0 - 0.97 * vState.y;
k *= 1.0 - 0.6 * smoothstep(0.6, 1.0, vState.x);
diffuseColor.rgb *= k;`,
      );
  };
  return m;
}

// fire + smoke billboards (premultiplied alpha: fire is additive, smoke is "over")
function fxMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute vec3 iPos;
      attribute vec4 iData; // seed, kind (0 fire, 1 smoke, 2 light smoke), size, intensity
      uniform float uTime;
      varying vec2 vUv;
      varying float vLife;
      varying float vKind;
      varying float vI;
      varying float vSeed;
      void main() {
        float seed = iData.x;
        float kind = iData.y;
        float rate = kind < 0.5 ? 1.7 : 0.32;
        float life = fract(uTime * rate + seed);
        float rise = kind < 0.5 ? 1.1 * life : 5.5 * life * (0.6 + 0.4 * life);
        vec3 drift = vec3(sin(seed * 40.0 + uTime * 0.7), 0.0, cos(seed * 23.0 + uTime * 0.5)) * (kind < 0.5 ? 0.12 : 1.4 * life);
        float size = iData.z * (kind < 0.5 ? (1.0 - 0.55 * life) : (0.55 + 2.2 * life));
        vec4 mv = viewMatrix * vec4(iPos + drift + vec3(0.0, rise, 0.0), 1.0);
        // flames stay upright (a little sway); smoke turns slowly
        float ang = kind < 0.5 ? sin(uTime * 1.3 + seed * 20.0) * 0.08 : seed * 6.28 + uTime * 0.4;
        vec2 p = position.xy * (kind < 0.5 ? vec2(1.0, 1.6) : vec2(1.0));
        if (kind < 0.5) p.y += 0.3;
        p = vec2(p.x * cos(ang) - p.y * sin(ang), p.x * sin(ang) + p.y * cos(ang));
        mv.xy += p * size;
        vSeed = seed;
        gl_Position = projectionMatrix * mv;
        vUv = uv;
        vLife = life;
        vKind = kind;
        vI = iData.w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying float vLife;
      varying float vKind;
      varying float vI;
      varying float vSeed;
      float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n2(vec2 p) {
        vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float fbm(vec2 p) { return n2(p) * 0.5 + n2(p * 2.07 + 7.3) * 0.3 + n2(p * 4.3 + 3.1) * 0.2; }
      void main() {
        vec2 c = vUv - 0.5;
        float seed = vSeed * 31.7 + vKind * 5.1;
        if (vKind < 0.5) {
          // flame tongues: noise scrolling upward, licking narrower toward the top
          float n = fbm(vec2(c.x * 3.2 + seed, c.y * 2.4 - uTime * 2.6 - vLife * 1.5));
          float w = 0.55 - (c.y + 0.5) * 0.32;
          float shape = 1.0 - length(vec2(c.x / max(w, 0.05), (c.y + 0.1) * 1.3));
          float fl = clamp(shape * 1.6 + (n - 0.5) * 1.4, 0.0, 1.0);
          if (fl <= 0.002) discard;
          float T = fl * (1.0 - vLife * 0.6);
          vec3 col = vec3(smoothstep(0.0, 0.35, T), smoothstep(0.2, 0.75, T) * 0.7, smoothstep(0.65, 1.0, T) * 0.45) * (0.4 + T * 2.2);
          float a = fl * (1.0 - vLife) * vI;
          gl_FragColor = vec4(col * a, 0.0);
        } else {
          float d = length(c) * 2.0;
          vec2 q = c * 2.2 + seed;
          float n = fbm(q + vec2(uTime * 0.12, -uTime * 0.2));
          float dens = clamp((1.0 - d) * 1.7 - 0.25 + (n - 0.5) * 1.5, 0.0, 1.0);
          if (dens <= 0.002) discard;
          float nl = fbm(q + vec2(uTime * 0.12, -uTime * 0.2) + vec2(0.0, 0.15));
          float lit = clamp(0.65 + (n - nl) * 2.4 + c.y * 0.6, 0.2, 1.3);
          float g = vKind < 1.5 ? 0.06 : 0.22;
          float a = dens * 0.9 * (1.0 - vLife) * smoothstep(0.0, 0.12, vLife) * vI;
          gl_FragColor = vec4(vec3(g) * lit * a, a);
        }
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
}

// ------------------------------------------------------------------ fleet
const _mat = new THREE.Matrix4();
const _mat2 = new THREE.Matrix4();
const _rot = new THREE.Matrix4();
const _pivA = new THREE.Matrix4().makeTranslation(0, PIVOT_Y, 0);
const _pivB = new THREE.Matrix4().makeTranslation(0, -PIVOT_Y, 0);
const _eu = new THREE.Euler(0, 0, 0, "YXZ");
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _cam = new THREE.Vector3();
const _c = new THREE.Color();
const WHEEL_POS: ReadonlyArray<[number, number, number, boolean]> = [
  [WHEEL_X, WHEEL_R, -WHEEL_Z, true],
  [-WHEEL_X, WHEEL_R, -WHEEL_Z, true],
  [WHEEL_X, WHEEL_R, WHEEL_Z, false],
  [-WHEEL_X, WHEEL_R, WHEEL_Z, false],
];

export class VehicleFleet {
  readonly root = new THREE.Group();
  private readonly n: number;
  private readonly body: THREE.InstancedMesh;
  private readonly glass: THREE.InstancedMesh;
  private readonly lights: THREE.InstancedMesh;
  private readonly wheels: THREE.InstancedMesh;
  private readonly fx: THREE.Mesh;
  private readonly fxGeo: THREE.InstancedBufferGeometry;
  private readonly fxPos: THREE.InstancedBufferAttribute;
  private readonly fxData: THREE.InstancedBufferAttribute;
  private readonly fxMat: THREE.ShaderMaterial;
  private readonly fxCars: number;
  private readonly state: THREE.InstancedBufferAttribute;
  private readonly mats: THREE.Material[] = [];
  private readonly ownGeoms: THREE.BufferGeometry[] = [];

  // per-car state
  private readonly pose: Float32Array; // x y z yaw pitch roll
  private readonly speed: Float32Array;
  private readonly steer: Float32Array;
  private readonly spin: Float32Array;
  private readonly flags: Uint8Array; // 1 hidden, 2 wrecked, 4 brake
  private readonly damage: Float32Array;
  private readonly dirty: Uint8Array; // 1 pose, 2 state, 4 wheels
  private readonly carM: Float32Array;
  /** 1 while car i floats on open water (it rides the rendered waves). */
  private readonly afloat: Uint8Array;
  /** Water is flat on low quality: no bobbing. */
  waves = true;
  private anyDirty = true;
  private stateDirty = true;
  private readonly cand: Array<{ i: number; d: number }> = [];

  constructor(colors: number[], quality: Quality, envMap?: THREE.Texture | null) {
    const n = Math.max(1, colors.length);
    this.n = n;
    this.waves = quality !== "low";
    this.root.name = "VehicleFleet";
    const G = buildGeoms(quality);
    const env = envMap ?? fallbackEnv();
    // per-fleet geometry wrappers: shared vertex buffers, per-fleet instanced attributes
    const wrap = (src: THREE.BufferGeometry) => {
      const g = new THREE.BufferGeometry();
      for (const k of Object.keys(src.attributes)) g.setAttribute(k, src.getAttribute(k));
      g.boundingSphere = src.boundingSphere;
      this.ownGeoms.push(g);
      return g;
    };
    const bodyG = wrap(G.body);
    const glassG = wrap(G.glass);
    const lightG = wrap(G.lights);
    const wheelG = wrap(G.wheel);
    const col = new Float32Array(n * 3);
    const stateArr = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      CAR_PALETTE[((colors[i] ?? 0) % 8 + 8) % 8].toArray(col, i * 3);
      stateArr[i * 4 + 3] = Math.random();
    }
    bodyG.setAttribute("aCol", new THREE.InstancedBufferAttribute(col, 3));
    this.state = new THREE.InstancedBufferAttribute(stateArr, 4);
    this.state.setUsage(THREE.DynamicDrawUsage);
    for (const g of [bodyG, glassG, lightG]) g.setAttribute("aState", this.state);

    const bm = addRim(bodyMaterial(env), 0.32);
    const gm = glassMaterial(env);
    const lm = lightMaterial();
    const wm = addRim(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.45, envMap: env, envMapIntensity: 0.8 }), 0.2);
    this.mats.push(bm, gm, lm, wm);
    this.body = new THREE.InstancedMesh(bodyG, bm, n);
    this.glass = new THREE.InstancedMesh(glassG, gm, n);
    this.lights = new THREE.InstancedMesh(lightG, lm, n);
    this.wheels = new THREE.InstancedMesh(wheelG, wm, n * 4);
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.wheels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.glass.instanceMatrix = this.body.instanceMatrix;
    this.lights.instanceMatrix = this.body.instanceMatrix;
    for (let i = 0; i < n * 4; i++) this.wheels.setColorAt(i, _c.setRGB(1, 1, 1));
    this.body.castShadow = true;
    this.body.receiveShadow = true;
    this.wheels.castShadow = quality !== "low";
    this.wheels.receiveShadow = true;
    this.glass.castShadow = false;
    this.lights.castShadow = false;
    this.body.name = "cars:body";
    this.glass.name = "cars:glass";
    this.lights.name = "cars:lights";
    this.wheels.name = "cars:wheels";
    for (const m of [this.body, this.glass, this.lights, this.wheels]) {
      m.frustumCulled = false;
      this.root.add(m);
    }

    // fire / smoke pool
    this.fxCars = quality === "low" ? 6 : quality === "high" ? 20 : 12;
    const per = 9;
    const fg = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    fg.index = quad.index;
    fg.setAttribute("position", quad.getAttribute("position"));
    fg.setAttribute("uv", quad.getAttribute("uv"));
    this.fxPos = new THREE.InstancedBufferAttribute(new Float32Array(this.fxCars * per * 3), 3);
    this.fxData = new THREE.InstancedBufferAttribute(new Float32Array(this.fxCars * per * 4), 4);
    this.fxPos.setUsage(THREE.DynamicDrawUsage);
    this.fxData.setUsage(THREE.DynamicDrawUsage);
    fg.setAttribute("iPos", this.fxPos);
    fg.setAttribute("iData", this.fxData);
    fg.instanceCount = 0;
    this.fxGeo = fg;
    this.ownGeoms.push(fg, quad);
    this.fxMat = fxMaterial();
    this.mats.push(this.fxMat);
    this.fx = new THREE.Mesh(fg, this.fxMat);
    this.fx.frustumCulled = false;
    this.fx.renderOrder = 5;
    this.fx.name = "cars:fx";
    this.root.add(this.fx);

    this.pose = new Float32Array(n * 6);
    this.speed = new Float32Array(n);
    this.steer = new Float32Array(n);
    this.spin = new Float32Array(n);
    this.flags = new Uint8Array(n).fill(1); // hidden until set()
    this.damage = new Float32Array(n);
    this.dirty = new Uint8Array(n).fill(7);
    this.carM = new Float32Array(n * 16);
    this.afloat = new Uint8Array(n);
  }

  /** Store pose / state for car i (cheap; matrices are written in update()). */
  set(i: number, v: CarVisual): void {
    if (i < 0 || i >= this.n) return;
    const p = this.pose;
    const o = i * 6;
    let d = this.dirty[i];
    if (p[o] !== v.x || p[o + 1] !== v.y || p[o + 2] !== v.z || p[o + 3] !== v.yaw || p[o + 4] !== v.pitch || p[o + 5] !== v.roll) {
      p[o] = v.x;
      p[o + 1] = v.y;
      p[o + 2] = v.z;
      p[o + 3] = v.yaw;
      p[o + 4] = v.pitch;
      p[o + 5] = v.roll;
      d |= 1;
    }
    const fl = (v.hidden ? 1 : 0) | (v.wrecked ? 2 : 0) | (v.brake ? 4 : 0);
    const dmg = THREE.MathUtils.clamp(v.damage, 0, 1);
    if (fl !== this.flags[i] || Math.abs(dmg - this.damage[i]) > 0.004) {
      if ((fl & 1) !== (this.flags[i] & 1)) d |= 1;
      this.flags[i] = fl;
      this.damage[i] = dmg;
      d |= 2;
    }
    const st = THREE.MathUtils.clamp(v.steer, -1, 1);
    if (Math.abs(st - this.steer[i]) > 1e-3) {
      this.steer[i] = st;
      d |= 4;
    }
    this.speed[i] = v.speed;
    if (d !== this.dirty[i]) {
      this.dirty[i] = d;
      this.anyDirty = true;
    }
  }

  update(dt: number, time: number, camera: THREE.Camera): void {
    const n = this.n;
    camera.getWorldPosition(_cam);
    const bodyArr = this.body.instanceMatrix.array as Float32Array;
    const stArr = this.state.array as Float32Array;
    let matDirty = false;
    let wheelDirty = false;
    const r2 = SPIN_RANGE * SPIN_RANGE;
    for (let i = 0; i < n; i++) {
      const d = this.dirty[i];
      const fl = this.flags[i];
      const hidden = (fl & 1) !== 0;
      const o = i * 6;
      const p = this.pose;
      if (d & 1) {
        const y = p[o + 1];
        const wy = WORLD.WATER_Y;
        this.afloat[i] = this.waves && !hidden && y < wy + 0.05 && y > wy - 1.4 && terrainHeight(p[o], p[o + 2]) < wy - 0.3 ? 1 : 0;
      }
      const bob = this.afloat[i] === 1;
      if ((d & 1) || bob) {
        if (hidden) {
          _mat.copy(_zero);
        } else if (bob) {
          // Ride the swell: lift with the wave height, pitch / roll with its slope
          // (a little less than the water itself: the hull spans several metres).
          swellAt(p[o], p[o + 2], time, _cam.x, _cam.z, _swell);
          const yaw = p[o + 3];
          const along = -Math.sin(yaw) * _swell.sx - Math.cos(yaw) * _swell.sz;
          const across = Math.cos(yaw) * _swell.sx - Math.sin(yaw) * _swell.sz;
          _eu.set(p[o + 4] + Math.atan(along * 0.75), yaw, p[o + 5] + Math.atan(across * 0.75), "YXZ");
          _rot.makeRotationFromEuler(_eu);
          _mat.makeTranslation(p[o], p[o + 1] + _swell.h * 0.85, p[o + 2]).multiply(_pivA).multiply(_rot).multiply(_pivB);
        } else {
          _eu.set(p[o + 4], p[o + 3], p[o + 5], "YXZ");
          _rot.makeRotationFromEuler(_eu);
          _mat.makeTranslation(p[o], p[o + 1], p[o + 2]).multiply(_pivA).multiply(_rot).multiply(_pivB);
        }
        _mat.toArray(bodyArr, i * 16);
        _mat.toArray(this.carM, i * 16);
        matDirty = true;
      }
      if (d & 2) {
        stArr[i * 4] = this.damage[i];
        stArr[i * 4 + 1] = fl & 2 ? 1 : 0;
        stArr[i * 4 + 2] = fl & 4 ? 1 : 0;
        this.stateDirty = true;
        const w = fl & 2 ? 0.22 : 1 - this.damage[i] * 0.3;
        for (let k = 0; k < 4; k++) this.wheels.setColorAt(i * 4 + k, _c.setRGB(w, w, w));
        if (this.wheels.instanceColor) this.wheels.instanceColor.needsUpdate = true;
      }
      // wheels: rewrite when the car moved / steered / bobbed, or while rolling nearby
      let wd = (d & 5) !== 0 || bob;
      const sp = this.speed[i];
      if (!hidden && Math.abs(sp) > 0.05) {
        const dx = this.pose[o] - _cam.x;
        const dz = this.pose[o + 2] - _cam.z;
        if (dx * dx + dz * dz < r2) {
          this.spin[i] = (this.spin[i] - (sp * dt) / WHEEL_R) % (Math.PI * 2);
          wd = true;
        }
      }
      if (wd) {
        this.writeWheels(i, hidden);
        wheelDirty = true;
      }
      this.dirty[i] = 0;
    }
    this.anyDirty = false;
    if (matDirty) this.body.instanceMatrix.needsUpdate = true;
    if (wheelDirty) this.wheels.instanceMatrix.needsUpdate = true;
    if (this.stateDirty) {
      this.state.needsUpdate = true;
      this.stateDirty = false;
    }
    this.updateFx(time);
  }

  private writeWheels(i: number, hidden: boolean): void {
    const arr = this.wheels.instanceMatrix.array as Float32Array;
    if (hidden) {
      for (let k = 0; k < 4; k++) _zero.toArray(arr, (i * 4 + k) * 16);
      return;
    }
    _mat.fromArray(this.carM, i * 16);
    const steerA = -this.steer[i] * MAX_STEER;
    const spin = this.spin[i];
    const wreck = (this.flags[i] & 2) !== 0;
    for (let k = 0; k < 4; k++) {
      const [x, y, z, front] = WHEEL_POS[k];
      _eu.set(spin, front ? steerA : 0, wreck ? (k % 2 ? -0.12 : 0.12) : 0, "YXZ");
      _rot.makeRotationFromEuler(_eu);
      _mat2.makeTranslation(x, wreck ? y + 0.05 : y, z).multiply(_rot);
      _mat2.premultiply(_mat);
      _mat2.toArray(arr, (i * 4 + k) * 16);
    }
  }

  private updateFx(time: number): void {
    this.fxMat.uniforms.uTime.value = time;
    const cand = this.cand;
    cand.length = 0;
    const R2 = FX_RANGE * FX_RANGE;
    for (let i = 0; i < this.n; i++) {
      const fl = this.flags[i];
      if (fl & 1) continue;
      if (!(fl & 2) && this.damage[i] < 0.7) continue;
      const o = i * 6;
      // nothing burns under water
      if (this.pose[o + 1] < WORLD.WATER_Y + 0.2 && isWater(this.pose[o], this.pose[o + 2])) continue;
      const dx = this.pose[o] - _cam.x;
      const dy = this.pose[o + 1] - _cam.y;
      const dz = this.pose[o + 2] - _cam.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < R2) cand.push({ i, d });
    }
    if (cand.length > this.fxCars) cand.sort((a, b) => a.d - b.d);
    const cnt = Math.min(cand.length, this.fxCars);
    const P = this.fxPos.array as Float32Array;
    const D = this.fxData.array as Float32Array;
    let s = 0;
    const put = (x: number, y: number, z: number, seed: number, kind: number, size: number, inten: number) => {
      P[s * 3] = x;
      P[s * 3 + 1] = y;
      P[s * 3 + 2] = z;
      D[s * 4] = seed;
      D[s * 4 + 1] = kind;
      D[s * 4 + 2] = size;
      D[s * 4 + 3] = inten;
      s++;
    };
    for (let c = 0; c < cnt; c++) {
      const i = cand[c].i;
      const o = i * 6;
      const x = this.pose[o];
      const y = this.pose[o + 1];
      const z = this.pose[o + 2];
      const yaw = this.pose[o + 3];
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const wreck = (this.flags[i] & 2) !== 0;
      const up = Math.cos(this.pose[o + 5]) * Math.cos(this.pose[o + 4]) < 0 ? 0.35 : 1.0;
      const seed = (i * 0.6180339) % 1;
      const ex = x + fx * 1.45;
      const ez = z + fz * 1.45;
      if (wreck) {
        // engine bay and cabin ablaze, a thick black column above
        put(ex, y + 0.75 * up + 0.2, ez, seed, 0, 1.1, 1);
        put(ex + 0.35, y + 0.7 * up + 0.2, ez - 0.25, (seed + 0.37) % 1, 0, 0.9, 1);
        put(x, y + 1.0 * up + 0.15, z, (seed + 0.71) % 1, 0, 1.15, 0.95);
        put(x - fx * 0.9, y + 0.9 * up + 0.1, z - fz * 0.9, (seed + 0.53) % 1, 0, 0.8, 0.85);
        for (let k = 0; k < 5; k++) put(x + fx * (1.4 - k * 0.55), y + 1.2 * up, z + fz * (1.4 - k * 0.55), (seed + k * 0.2) % 1, 1, 1.8, 1);
      } else {
        const dmg = (this.damage[i] - 0.7) / 0.3;
        for (let k = 0; k < 3; k++) put(ex, y + 0.9, ez, (seed + k * 0.33) % 1, 2, 0.9, 0.5 + 0.5 * dmg);
        if (this.damage[i] > 0.9) put(ex, y + 0.85, ez, seed, 0, 0.55, 0.7);
      }
    }
    this.fxGeo.instanceCount = s;
    this.fx.visible = s > 0;
    if (s > 0) {
      this.fxPos.needsUpdate = true;
      this.fxData.needsUpdate = true;
    }
  }

  /** Optional: use the game's prefiltered sky instead of the fallback reflection map. */
  setEnvMap(env: THREE.Texture | null): void {
    for (const m of this.mats) {
      if (m instanceof THREE.MeshStandardMaterial) {
        m.envMap = env ?? fallbackEnv();
        m.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const m of this.mats) m.dispose();
    for (const g of this.ownGeoms) g.dispose();
    this.body.dispose();
    this.glass.dispose();
    this.lights.dispose();
    this.wheels.dispose();
  }
}
