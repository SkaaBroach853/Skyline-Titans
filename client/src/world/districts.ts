// The districts beyond the city square (layout: shared/world/districts.ts).
// Their buildings are ordinary collision boxes drawn by the city's facade
// shader (styles 16 house, 17 industrial shed), so damage and collapse work
// like downtown. This module draws everything else, one batch per district:
//
//   - pavement: streets, crosswalks, sidewalks, yards, parking, the arena
//     pitch, the port apron, runway/taxiway markings (procedural shader)
//   - props: arena stands and canopies, floodlight masts, chimneys, tanks,
//     silos, gantry cranes, the freighter, control tower, parked airliners
//   - containers (instanced, port yard and ship deck), house roofs
//     (instanced, hidden with their house when it collapses)
//   - lights: floodlights, aviation lights, runway edge lights (shared glows)
//
// Draw calls: at most ~4 per visible district; every batch is hidden beyond a
// quality-dependent range and frustum culled.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { DISTRICT_ZONES, PAVE, structureOf, type CityLayout, type DistrictLayout } from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, patchFog, type AtmoUniforms } from "./shaders";
import type { GlowInstance } from "./props";
import type { Quality } from "./Environment";

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
const UP = new THREE.Vector3(0, 1, 0);

/** Lift of each pavement kind above the terrace (layering without z-fight). */
const LIFT: Record<number, number> = {
  [PAVE.WALK]: 0.04,
  [PAVE.YARD]: 0.045,
  [PAVE.PARKING]: 0.05,
  [PAVE.APRON]: 0.04,
  [PAVE.PITCH]: 0.05,
  [PAVE.STREET]: 0.07,
  [PAVE.LANE]: 0.07,
  [PAVE.RUNWAY]: 0.07,
  [PAVE.TAXI]: 0.075,
  [PAVE.CROSS]: 0.09,
};

/** Which district a point belongs to (nearest rectangle). */
function zoneOf(x: number, z: number): number {
  let best = 0;
  let bd = Infinity;
  DISTRICT_ZONES.forEach((d, i) => {
    const dx = Math.max(d.x0 - x, 0, x - d.x1);
    const dz = Math.max(d.z0 - z, 0, z - d.z1);
    const dd = dx * dx + dz * dz;
    if (dd < bd) {
      bd = dd;
      best = i;
    }
  });
  return best;
}

function bindAtmo(shader: THREE.WebGLProgramParametersWithUniforms, a: AtmoUniforms) {
  shader.uniforms.uSunDir = a.uSunDir;
  shader.uniforms.uHorizon = a.uHorizon;
  shader.uniforms.uZenith = a.uZenith;
  shader.uniforms.uFogCol = a.uFogCol;
  shader.uniforms.uFogD = a.uFogD;
  shader.uniforms.uAlt = a.uAlt;
  shader.uniforms.uTime = a.uTime;
}

// ======================================================================= pavement
const GLSL_PAVE = /* glsl */ `
varying vec4 vPave;
varying float vPaveL;
varying vec3 vStPos;
void stPave(out vec3 albedo, out float rough, out float metal) {
  int k = int(vPave.x + 0.5);
  float ac = vPave.y;        // across, m from the centre line
  float al = vPave.z;        // along, m from the start
  float hw = vPave.w;        // half width
  float L = vPaveL;
  float aac = abs(ac);
  vec2 wp = vStPos.xz;
  float nz = stNoise(wp * 0.6);
  float nz2 = stNoise(wp * 0.045);
  metal = 0.0;
  vec3 asph = vec3(0.075, 0.075, 0.08) * (0.82 + 0.3 * nz) * (0.88 + 0.24 * nz2);
  vec3 conc = vec3(0.36, 0.355, 0.34) * (0.88 + 0.2 * nz) * (0.9 + 0.2 * nz2);
  vec3 white = vec3(0.62, 0.62, 0.6);
  vec3 yel = vec3(0.62, 0.43, 0.06);
  rough = 0.9;
  if (k == 0 || k == 8) {
    // Street: wheel-track polish, double yellow centre, white edge lines.
    albedo = asph * (1.0 - 0.08 * stLine(aac - hw * 0.5, 1.0));
    if (k == 0) {
      float centre = max(stLine(ac - 0.18, 0.08), stLine(ac + 0.18, 0.08));
      float dashF = al / 6.0;
      float lane = stLine(aac - hw * 0.5, 0.07) * stWin(fract(dashF), 0.0, 0.5, fwidth(dashF));
      float edge = stLine(aac - (hw - 0.6), 0.08);
      albedo = mix(albedo, yel, clamp(centre, 0.0, 1.0) * 0.9);
      albedo = mix(albedo, white, clamp(edge + lane, 0.0, 1.0) * 0.85);
    } else {
      // Intersection: zebra crosswalks across all four approaches.
      float band = 3.6;
      float zx = step(hw - band, aac) * step(band, al) * step(al, L - band);
      float zz = (1.0 - step(band, al) * step(al, L - band)) * step(aac, hw - band);
      float sx = stWin(fract(al / 1.2), 0.0, 0.55, fwidth(al / 1.2));
      float sz = stWin(fract(ac / 1.2), 0.0, 0.55, fwidth(ac / 1.2));
      albedo = mix(albedo, white, clamp(zx * sx + zz * sz, 0.0, 1.0) * 0.85);
    }
    rough = 0.88;
  } else if (k == 7) {
    // Residential lane with concrete curbs.
    albedo = asph * 1.2;
    float curb = smoothstep(hw - 0.45, hw - 0.35, aac);
    albedo = mix(albedo, conc * 1.1, curb);
  } else if (k == 1) {
    // Sidewalk / plaza: 1.5 m slabs.
    vec2 g = fract(wp / 1.5);
    float joint = max(stLine(g.x - 0.5, 0.02), stLine(g.y - 0.5, 0.02));
    vec2 id = floor(wp / 1.5);
    albedo = conc * (0.92 + 0.12 * stHash12(id)) * (1.0 - 0.3 * joint);
    rough = 0.85;
  } else if (k == 9 || k == 6) {
    // Yard / apron: large concrete slabs with oil stains (apron: yellow guide lines).
    float s = k == 6 ? 7.5 : 5.0;
    vec2 g = fract(wp / s);
    float joint = max(stLine(g.x - 0.5, 0.012 * 5.0 / s), stLine(g.y - 0.5, 0.012 * 5.0 / s));
    vec2 id = floor(wp / s);
    albedo = conc * 0.9 * (0.9 + 0.14 * stHash12(id)) * (1.0 - 0.35 * joint);
    float stain = smoothstep(0.62, 0.8, stNoise(wp * 0.19 + 3.0));
    albedo *= 1.0 - 0.35 * stain;
    if (k == 6) {
      float guide = stLine(fract(al / 38.0) - 0.5, 0.15 / 38.0) + stLine(ac, 0.08) * step(hw, 30.0);
      albedo = mix(albedo, yel, clamp(guide, 0.0, 1.0) * 0.8);
    }
    rough = 0.88;
  } else if (k == 2) {
    // Parking: two rows of 2.6 m stalls along the long edges.
    albedo = asph * 1.08;
    float row = step(hw - 5.6, aac);
    float stall = stLine(fract(al / 2.6) - 0.5, 0.06 / 2.6) * row;
    float head = stLine(aac - (hw - 5.6), 0.06);
    albedo = mix(albedo, white, clamp(stall + head, 0.0, 1.0) * 0.8);
  } else if (k == 3) {
    // Runway: centre-line dashes, edge lines, threshold piano keys, touchdown bars.
    albedo = asph * 0.85;
    float d = min(al, L - al);
    float centre = stLine(ac, 0.45) * stWin(fract(al / 50.0), 0.0, 0.6, fwidth(al / 50.0)) * step(42.0, d);
    float edge = stLine(aac - (hw - 1.2), 0.45);
    float keys = step(6.0, d) * step(d, 36.0) * stWin(fract(ac / 3.0), 0.2, 0.8, fwidth(ac / 3.0)) * step(aac, hw - 3.0);
    float tdz = step(150.0, d) * step(d, 172.0) * stLine(aac - hw * 0.45, 1.4);
    float rubber = smoothstep(260.0, 60.0, d) * smoothstep(9.0, 2.0, aac) * 0.5;
    albedo *= 1.0 - rubber * (0.6 + 0.4 * nz);
    albedo = mix(albedo, white, clamp(centre + edge + keys + tdz, 0.0, 1.0) * 0.9);
    rough = 0.8;
  } else if (k == 4) {
    // Taxiway: yellow centre line, double yellow edges.
    albedo = asph;
    float c = stLine(ac, 0.15);
    float e = max(stLine(aac - (hw - 0.4), 0.08), stLine(aac - (hw - 0.75), 0.08));
    albedo = mix(albedo, yel, clamp(c + e, 0.0, 1.0) * 0.9);
  } else {
    // Arena pitch: mowing stripes, touchlines, halfway line, centre circle, boxes.
    float stripe = step(0.5, fract(al / 9.2));
    albedo = mix(vec3(0.05, 0.13, 0.03), vec3(0.07, 0.17, 0.04), stripe) * (0.9 + 0.15 * nz);
    float px = 40.0;
    float pz = 26.0;
    float x = al - L * 0.5;
    float ax = abs(x);
    float inP = step(ax, px + 0.06) * step(aac, pz + 0.06);
    float lines = stLine(ax - px, 0.06) * step(aac, pz) + stLine(aac - pz, 0.06) * step(ax, px);
    lines += stLine(x, 0.06) * step(aac, pz);
    lines += stLine(length(vec2(x, ac)) - 8.5, 0.06);
    float bx = px - 14.0;
    lines += (stLine(ax - bx, 0.06) * step(aac, 16.0) + stLine(aac - 16.0, 0.06) * step(bx, ax) * step(ax, px)) ;
    albedo = mix(albedo, vec3(0.62), clamp(lines, 0.0, 1.0) * inP * 0.9);
    // Run-off outside the lines: unstriped, a little darker.
    albedo = mix(albedo, vec3(0.045, 0.11, 0.03) * (0.9 + 0.15 * nz), 1.0 - inP);
    rough = 0.95;
  }
}
`;

function buildPave(list: DistrictLayout["pave"], atmo: AtmoUniforms): THREE.Mesh | null {
  if (!list.length) return null;
  const pos: number[] = [];
  const pv: number[] = [];
  const pl: number[] = [];
  const idx: number[] = [];
  for (const q of list) {
    const y = q.y + (LIFT[q.k] ?? 0.05);
    const b = pos.length / 3;
    const corners: [number, number][] = [
      [q.x0, q.z0],
      [q.x1, q.z0],
      [q.x1, q.z1],
      [q.x0, q.z1],
    ];
    const xc = (q.x0 + q.x1) / 2;
    const zc = (q.z0 + q.z1) / 2;
    const L = q.along === 0 ? q.x1 - q.x0 : q.z1 - q.z0;
    const hw = q.along === 0 ? (q.z1 - q.z0) / 2 : (q.x1 - q.x0) / 2;
    for (const [x, z] of corners) {
      pos.push(x, y, z);
      const across = q.along === 0 ? z - zc : x - xc;
      const along = q.along === 0 ? x - q.x0 : z - q.z0;
      pv.push(q.k, across, along, hw);
      pl.push(L);
    }
    idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  geo.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute("aPave", new THREE.Float32BufferAttribute(pv, 4));
  geo.setAttribute("aPaveL", new THREE.Float32BufferAttribute(pl, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mat.fog = false;
  mat.onBeforeCompile = (shader) => {
    bindAtmo(shader, atmo);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aPave;\nattribute float aPaveL;\nvarying vec4 vPave;\nvarying float vPaveL;\nvarying vec3 vStPos;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvPave = aPave;\nvPaveL = aPaveL;\nvStPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${GLSL_COMMON}\n${GLSL_ATMO}\n${GLSL_PAVE}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\nvec3 stAlb; float stRgh; float stMtl;\nstPave(stAlb, stRgh, stMtl);\ndiffuseColor.rgb = stAlb;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = stRgh;")
      .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = stMtl;")
      .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = stFog(gl_FragColor.rgb, vStPos);");
  };
  mat.customProgramCacheKey = () => "st-pave1";
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "DistrictPave";
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.renderOrder = 4; // before the terrain (flat under it, depth-rejected)
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

// ======================================================================= props
/** Collects coloured primitives into one non-indexed geometry. */
class Batch {
  private parts: THREE.BufferGeometry[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();

  add(geo: THREE.BufferGeometry, color: THREE.Color, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, ry = 0, rz = 0) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
    this.q.setFromEuler(new THREE.Euler(0, ry, rz, "YXZ"));
    this.m.compose(this.p.set(x, y, z), this.q, this.s.set(sx, sy, sz));
    g = g.applyMatrix4(this.m);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) color.toArray(col, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.parts.push(g);
  }

  /** Axis-aligned box from min/max corners. */
  box(color: THREE.Color, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    this.add(GEO.box, color, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0));
  }

  /** Box between two points (a beam), thickness t. */
  beam(color: THREE.Color, ax: number, ay: number, az: number, bx: number, by: number, bz: number, t: number) {
    const a = new THREE.Vector3(ax, ay, az);
    const b = new THREE.Vector3(bx, by, bz);
    const d = b.clone().sub(a);
    const len = d.length();
    const g = GEO.box.clone().scale(t, len, t).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
    this.add(g, color, (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
    g.dispose();
  }

  /** Vertical prism over a convex XZ polygon (points in order of decreasing angle atan2(z, x) about its centre). */
  extrude(color: THREE.Color, pts: [number, number][], y0: number, y1: number) {
    const pos: number[] = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[(i + 1) % n];
      pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
    }
    for (let i = 1; i < n - 1; i++) {
      pos.push(pts[0][0], y1, pts[0][1], pts[i][0], y1, pts[i][1], pts[i + 1][0], y1, pts[i + 1][1]);
      pos.push(pts[0][0], y0, pts[0][1], pts[i + 1][0], y0, pts[i + 1][1], pts[i][0], y0, pts[i][1]);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    this.add(g, color, 0, 0, 0);
    g.dispose();
  }

  get empty() {
    return this.parts.length === 0;
  }

  build(): THREE.BufferGeometry {
    const g = mergeGeometries(this.parts, false);
    for (const p of this.parts) p.dispose();
    this.parts = [];
    if (!g) throw new Error("districts: merge failed");
    g.computeBoundingSphere();
    return g;
  }
}

const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl8: new THREE.CylinderGeometry(1, 1, 1, 8, 1),
  cyl16: new THREE.CylinderGeometry(1, 1, 1, 16, 1),
  cyl24: new THREE.CylinderGeometry(1, 1, 1, 24, 1),
  cone16: new THREE.ConeGeometry(1, 1, 16, 1),
  sphere: new THREE.SphereGeometry(1, 12, 8),
};

const C = {
  concrete: lin(0.34, 0.33, 0.31),
  concreteDark: lin(0.22, 0.215, 0.2),
  white: lin(0.62, 0.62, 0.6),
  offwhite: lin(0.5, 0.49, 0.46),
  steel: lin(0.3, 0.31, 0.33),
  darkSteel: lin(0.08, 0.085, 0.09),
  seatA: lin(0.05, 0.12, 0.32),
  seatB: lin(0.32, 0.05, 0.04),
  glass: lin(0.03, 0.06, 0.1),
  brick: lin(0.3, 0.1, 0.06),
  red: lin(0.45, 0.04, 0.03),
  craneBlue: lin(0.05, 0.16, 0.36),
  craneYel: lin(0.55, 0.38, 0.03),
  hullDark: lin(0.04, 0.06, 0.09),
  hullRed: lin(0.3, 0.05, 0.03),
  lamp: lin(2.2, 2.1, 1.9),
  tankTop: lin(0.4, 0.41, 0.42),
};

function arena(b: Batch, L: DistrictLayout) {
  const A = L.arena;
  const { x, y, z } = A;
  const ox = A.ix + A.depth;
  const oz = A.iz + A.depth;
  // Seating: 9 steps per side, alternating seat colours, rising to the back.
  const steps = 9;
  const top = A.tiers[A.tiers.length - 1] + 1;
  for (let s = 0; s < steps; s++) {
    const d0 = (s / steps) * A.depth;
    const d1 = ((s + 1) / steps) * A.depth;
    const h = 1.2 + ((s + 1) / steps) * (top - 1.2);
    const col = s % 2 === 0 ? C.seatA : lin(0.07, 0.16, 0.4);
    const endCol = s % 2 === 0 ? C.seatB : lin(0.4, 0.07, 0.05);
    b.box(col, x - ox, y, z + A.iz + d0, x + ox, y + h, z + A.iz + d1);
    b.box(col, x - ox, y, z - A.iz - d1, x + ox, y + h, z - A.iz - d0);
    b.box(endCol, x + A.ix + d0, y, z - A.iz, x + A.ix + d1, y + h, z + A.iz);
    b.box(endCol, x - A.ix - d1, y, z - A.iz, x - A.ix - d0, y + h, z + A.iz);
  }
  // Pitch-side wall with an advertising band.
  b.box(C.concreteDark, x - A.ix - 0.3, y, z - A.iz - 0.3, x + A.ix + 0.3, y + 1.3, z - A.iz);
  b.box(C.concreteDark, x - A.ix - 0.3, y, z + A.iz, x + A.ix + 0.3, y + 1.3, z + A.iz + 0.3);
  // Outer facade: concrete base, glazed concourse band, white cladding.
  const ring = (y0: number, y1: number, col: THREE.Color, inset: number) => {
    b.box(col, x - ox - inset, y + y0, z + oz, x + ox + inset, y + y1, z + oz + 1 + inset);
    b.box(col, x - ox - inset, y + y0, z - oz - 1 - inset, x + ox + inset, y + y1, z - oz);
    b.box(col, x + ox, y + y0, z - oz - inset, x + ox + 1 + inset, y + y1, z + oz + inset);
    b.box(col, x - ox - 1 - inset, y + y0, z - oz - inset, x - ox, y + y1, z + oz + inset);
  };
  ring(0, 4.5, C.concrete, 0);
  ring(4.5, 9, C.glass, -0.2);
  ring(9, top + 0.5, C.offwhite, 0.2);
  // Roof canopies on raking supports.
  const r0 = A.roofY;
  const canopy = lin(0.55, 0.56, 0.57);
  b.box(canopy, x - ox - 1, y + r0, z + A.iz + 2, x + ox + 1, y + r0 + 1.2, z + oz + 1);
  b.box(canopy, x - ox - 1, y + r0, z - oz - 1, x + ox + 1, y + r0 + 1.2, z - A.iz - 2);
  b.box(canopy, x + A.ix + 2, y + r0, z - A.iz + 2, x + ox + 1, y + r0 + 1.2, z + A.iz - 2);
  b.box(canopy, x - ox - 1, y + r0, z - A.iz + 2, x - A.ix - 2, y + r0 + 1.2, z + A.iz - 2);
  for (let t = -ox + 8; t <= ox - 8; t += 16) {
    for (const sz of [1, -1]) b.beam(C.steel, x + t, y + top, z + sz * (oz + 0.5), x + t, y + r0, z + sz * (A.iz + 6), 0.7);
  }
  for (let t = -A.iz + 8; t <= A.iz - 8; t += 16) {
    for (const sx of [1, -1]) b.beam(C.steel, x + sx * (ox + 0.5), y + top, z + t, x + sx * (A.ix + 6), y + r0, z + t, 0.7);
  }
}

function masts(b: Batch, L: DistrictLayout) {
  for (const m of L.masts) {
    if (m.h <= 0) continue;
    b.add(GEO.cyl8, C.steel, m.x, m.y + m.h / 2, m.z, 0.45, m.h, 0.45);
    // Lamp head (a bank of floodlights) facing inward.
    b.box(C.darkSteel, m.x - 2.6, m.y + m.h, m.z - 0.6, m.x + 2.6, m.y + m.h + 2.4, m.z + 0.6);
    b.box(C.lamp, m.x - 2.4, m.y + m.h + 0.2, m.z - 0.65, m.x + 2.4, m.y + m.h + 2.2, m.z + 0.65);
  }
}

function cylinders(b: Batch, L: DistrictLayout) {
  for (const c of L.cyls) {
    if (c.kind === 0) {
      // Brick chimney with a concrete cap and red/white aviation bands.
      b.add(GEO.cyl16, C.brick, c.x, c.y + c.h * 0.42, c.z, c.r, c.h * 0.84, c.r);
      b.add(GEO.cyl16, C.white, c.x, c.y + c.h * 0.87, c.z, c.r * 0.92, c.h * 0.06, c.r * 0.92);
      b.add(GEO.cyl16, C.red, c.x, c.y + c.h * 0.94, c.z, c.r * 0.9, c.h * 0.08, c.r * 0.9);
      b.add(GEO.cyl16, C.darkSteel, c.x, c.y + c.h - 0.05, c.z, c.r * 0.7, 0.2, c.r * 0.7);
    } else if (c.kind === 1) {
      // Storage tank: pale shell, banding, low cone roof, a stair rising round it.
      b.add(GEO.cyl24, C.offwhite, c.x, c.y + c.h / 2, c.z, c.r, c.h, c.r);
      b.add(GEO.cyl24, C.steel, c.x, c.y + c.h * 0.33, c.z, c.r + 0.06, 0.3, c.r + 0.06);
      b.add(GEO.cyl24, C.steel, c.x, c.y + c.h * 0.66, c.z, c.r + 0.06, 0.3, c.r + 0.06);
      b.add(GEO.cone16, C.tankTop, c.x, c.y + c.h + 0.9, c.z, c.r * 1.02, 1.8, c.r * 1.02);
      b.beam(C.craneYel, c.x + c.r + 0.6, c.y, c.z, c.x + 0.3, c.y + c.h, c.z + c.r + 0.6, 0.35);
      // Bund wall.
      const w = c.r + 3;
      b.box(C.concreteDark, c.x - w, c.y, c.z - w, c.x + w, c.y + 1, c.z - w + 0.4);
      b.box(C.concreteDark, c.x - w, c.y, c.z + w - 0.4, c.x + w, c.y + 1, c.z + w);
      b.box(C.concreteDark, c.x - w, c.y, c.z - w, c.x - w + 0.4, c.y + 1, c.z + w);
      b.box(C.concreteDark, c.x + w - 0.4, c.y, c.z - w, c.x + w, c.y + 1, c.z + w);
    } else {
      // Concrete silo with a conical hopper roof and a conveyor gallery.
      b.add(GEO.cyl16, C.concrete, c.x, c.y + c.h / 2, c.z, c.r, c.h, c.r);
      b.add(GEO.cone16, C.steel, c.x, c.y + c.h + 1.4, c.z, c.r, 2.8, c.r);
      b.box(C.steel, c.x - 5.3, c.y + c.h + 2.2, c.z - 1, c.x + 5.3, c.y + c.h + 4, c.z + 1);
    }
  }
}

function cranes(b: Batch, L: DistrictLayout) {
  for (const k of L.cranes) {
    const { x, y } = k;
    const top = y + k.h - 2;
    for (const lz of [k.zLand, k.zWater]) {
      for (const sx of [-8, 8]) b.box(C.craneBlue, x + sx - 0.9, y, lz - 0.9, x + sx + 0.9, top, lz + 0.9);
      // Sill beam with the travel bogies.
      b.box(C.craneBlue, x - 9, y + 0.4, lz - 1.1, x + 9, y + 2.4, lz + 1.1);
    }
    // Portal cross beams and bracing.
    for (const sx of [-8, 8]) {
      b.box(C.craneBlue, x + sx - 0.8, top - 2.5, k.zLand, x + sx + 0.8, top, k.zWater);
      b.beam(C.craneBlue, x + sx, y + 3, k.zLand, x + sx, top - 3, k.zWater, 0.5);
      b.beam(C.craneBlue, x + sx, y + 3, k.zWater, x + sx, top - 3, k.zLand, 0.5);
    }
    // Boom (yellow) over the water, back-reach and the trolley machinery house.
    b.box(C.craneYel, x - 2.6, top + 0.2, k.zBack, x - 0.8, top + 3.2, k.zTip);
    b.box(C.craneYel, x + 0.8, top + 0.2, k.zBack, x + 2.6, top + 3.2, k.zTip);
    b.box(C.white, x - 6, top, k.zBack, x + 6, top + 5, k.zBack + 9);
    // A-frame and stays.
    b.beam(C.craneBlue, x - 6, top, k.zWater, x, top + 14, k.zWater - 2, 0.7);
    b.beam(C.craneBlue, x + 6, top, k.zWater, x, top + 14, k.zWater - 2, 0.7);
    b.beam(C.steel, x, top + 14, k.zWater - 2, x, top + 3.2, k.zTip + 4, 0.18);
    b.beam(C.steel, x, top + 14, k.zWater - 2, x, top + 3.2, k.zBack + 4, 0.18);
    // Spreader hanging under the trolley.
    const tz = k.zWater + 22;
    b.box(C.white, x - 1.4, top - 0.4, tz - 1.4, x + 1.4, top + 0.4, tz + 1.4);
    b.beam(C.darkSteel, x, top, tz, x, top - 12, tz, 0.1);
    b.box(C.craneYel, x - 6, top - 13, tz - 1.2, x + 6, top - 12, tz + 1.2);
  }
}

function ship(b: Batch, L: DistrictLayout) {
  const S = L.ship;
  const zc = (S.z0 + S.z1) / 2;
  const w = S.z1 - S.z0;
  // Hull: red below the waterline, dark above; a raked bow and a squared stern.
  b.box(C.hullRed, S.x0 + 8, S.keel, S.z0, S.x1, -1.2, S.z1);
  b.box(C.hullDark, S.x0 + 8, -1.2, S.z0, S.x1, S.deck, S.z1);
  b.box(C.white, S.x0 + 8, S.deck - 0.35, S.z0 - 0.05, S.x1, S.deck, S.z1 + 0.05);
  const bow: [number, number][] = [
    [S.x0 + 8, S.z0],
    [S.x0, zc],
    [S.x0 + 8, S.z1],
  ];
  b.extrude(C.hullRed, bow, S.keel + 1.5, -1.2);
  b.extrude(C.hullDark, bow, -1.2, S.deck);
  // Bridge house with window band, funnel.
  b.box(C.white, S.bx0, S.deck, S.z0 + 1.5, S.bx1, S.bTop, S.z1 - 1.5);
  b.box(C.glass, S.bx0 - 0.05, S.bTop - 3, S.z0 + 1.4, S.bx1 + 0.05, S.bTop - 1.2, S.z1 - 1.4);
  b.box(C.white, S.bx0 - 1, S.bTop - 3.4, S.z0 - 0.5, S.bx0 + 3, S.bTop - 2.8, S.z1 + 0.5);
  b.add(GEO.cyl16, C.red, S.bx1 - 3, S.bTop + 3, zc, 2.2, 6, 2.6);
  b.add(GEO.cyl16, C.darkSteel, S.bx1 - 3, S.bTop + 6.2, zc, 2.25, 0.6, 2.65);
  // Bollards along the quay edge.
  for (let x = 520; x < 760; x += 16) b.add(GEO.cyl8, C.darkSteel, x, 0.35, -497.8, 0.35, 0.7, 0.35);
}

function tower(b: Batch, L: DistrictLayout) {
  const T = L.tower;
  b.add(GEO.cyl16, C.white, T.x, T.y + T.h / 2, T.z, 2.4, T.h, 2.4);
  b.add(GEO.cyl8, C.concrete, T.x, T.y + T.h + 0.4, T.z, 5, 0.8, 5);
  b.add(GEO.cyl8, C.glass, T.x, T.y + T.h + 2.8, T.z, 4.6, 4, 4.6);
  b.add(GEO.cyl8, C.darkSteel, T.x, T.y + T.h + 5.2, T.z, 5.2, 0.8, 5.2);
  b.add(GEO.cyl8, C.steel, T.x, T.y + T.h + 7, T.z, 0.15, 3, 0.15);
}

function airliners(b: Batch, L: DistrictLayout) {
  for (const p of L.planes) {
    const s = p.scale;
    const d = p.dir;
    const y = p.y;
    const len = 38 * s;
    const r = 2.1 * s;
    const fy = y + 4.3 * s;
    // Fuselage (a Y cylinder turned onto X), rounded nose, tapering tail cone.
    b.add(GEO.cyl16, C.white, p.x, fy, p.z, r, len * 0.78, r, 0, Math.PI / 2);
    b.add(GEO.sphere, C.white, p.x + d * len * 0.39, fy, p.z, len * 0.11, r, r);
    b.add(GEO.cone16, C.white, p.x - d * len * 0.47, fy + 0.25 * s, p.z, r, len * 0.16, r, 0, d > 0 ? Math.PI / 2 : -Math.PI / 2);
    b.box(C.glass, p.x - len * 0.3, fy + r * 0.35, p.z - r - 0.02, p.x + len * 0.3, fy + r * 0.55, p.z + r + 0.02);
    // Wings, tailplane, fin.
    b.box(C.offwhite, p.x - 3.2 * s, fy - 1.1 * s, p.z - 17 * s, p.x + 3.2 * s, fy - 0.7 * s, p.z + 17 * s);
    b.box(C.offwhite, p.x - d * (len * 0.45) - 1.8 * s, fy + 0.2 * s, p.z - 6 * s, p.x - d * (len * 0.45) + 1.8 * s, fy + 0.5 * s, p.z + 6 * s);
    b.box(C.craneBlue, p.x - d * (len * 0.45) - 2.6 * s, fy + 0.5 * s, p.z - 0.25 * s, p.x - d * (len * 0.45) + 1.4 * s, fy + 7 * s, p.z + 0.25 * s);
    // Engines under the wings, landing gear.
    for (const ez of [-6.5, 6.5]) b.add(GEO.cyl16, C.steel, p.x + d * 1.5 * s, fy - 2 * s, p.z + ez * s, 1.1 * s, 3.6 * s, 1.1 * s, 0, Math.PI / 2);
    for (const gz of [-2.2, 2.2]) b.box(C.darkSteel, p.x - 0.4 * s, y, p.z + gz * s - 0.4 * s, p.x + 0.4 * s, fy - r, p.z + gz * s + 0.4 * s);
    b.box(C.darkSteel, p.x + d * len * 0.33 - 0.3 * s, y, p.z - 0.3 * s, p.x + d * len * 0.33 + 0.3 * s, fy - r, p.z + 0.3 * s);
  }
}

// ======================================================================= class
const CONTAINER_COLORS = [
  lin(0.05, 0.16, 0.35),
  lin(0.38, 0.05, 0.03),
  lin(0.07, 0.22, 0.09),
  lin(0.55, 0.22, 0.03),
  lin(0.3, 0.31, 0.32),
  lin(0.55, 0.55, 0.52),
  lin(0.24, 0.12, 0.06),
  lin(0.6, 0.42, 0.04),
];
const ROOF_COLORS = [lin(0.06, 0.06, 0.065), lin(0.3, 0.09, 0.04), lin(0.08, 0.1, 0.14), lin(0.14, 0.09, 0.06), lin(0.07, 0.1, 0.07), lin(0.18, 0.17, 0.16)];

interface Group {
  objs: THREE.Object3D[];
  x: number;
  z: number;
  r: number;
}

export class DistrictScenery {
  readonly objects: THREE.Object3D[] = [];
  private groups: Group[] = [];
  private range: number;
  private roofs: THREE.InstancedMesh | null = null;
  private roofBase: Float32Array | null = null;
  private roofByRoot = new Map<number, number[]>();

  constructor(city: CityLayout, quality: Quality, atmo: AtmoUniforms, glows: GlowInstance[]) {
    const L = city.districts;
    this.range = quality === "high" ? 1900 : quality === "medium" ? 1300 : 850;
    const shadows = quality !== "low";
    const nZ = DISTRICT_ZONES.length;
    const byZone: THREE.Object3D[][] = Array.from({ length: nZ }, () => []);

    // Pavement per district.
    const paves: DistrictLayout["pave"][] = Array.from({ length: nZ }, () => []);
    for (const q of L.pave) paves[zoneOf((q.x0 + q.x1) / 2, (q.z0 + q.z1) / 2)].push(q);
    paves.forEach((list, i) => {
      const m = buildPave(list, atmo);
      if (m) byZone[i].push(m);
    });

    // Props per district.
    const propMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.15 });
    patchFog(propMat, atmo, "dprops");
    const batches = Array.from({ length: nZ }, () => new Batch());
    arena(batches[0], L);
    cylinders(batches[1], L);
    cranes(batches[2], L);
    ship(batches[2], L);
    tower(batches[4], L);
    airliners(batches[4], L);
    // Masts go to the district they stand in.
    const mastsBy: DistrictLayout["masts"][] = Array.from({ length: nZ }, () => []);
    for (const m of L.masts) mastsBy[zoneOf(m.x, m.z)].push(m);
    mastsBy.forEach((list, i) => masts(batches[i], { ...L, masts: list }));
    batches.forEach((b, i) => {
      if (b.empty) return;
      const mesh = new THREE.Mesh(b.build(), propMat);
      mesh.name = "DistrictProps";
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.matrixAutoUpdate = false;
      byZone[i].push(mesh);
    });

    // Containers (port yard + ship deck).
    if (L.containers.length) {
      const geo = new THREE.BoxGeometry(12.19, 2.59, 2.44).translate(0, 1.295, 0);
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.35 });
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vCObj;\nvarying vec3 vCN;")
          .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCObj = position;\nvCN = normal;");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vCObj;\nvarying vec3 vCN;")
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            {
              // Corrugated side walls, door bars on the ends, a dark roof seam.
              float side = step(0.5, abs(vCN.z));
              float ends = step(0.5, abs(vCN.x));
              float rib = 0.5 + 0.5 * sin(vCObj.x * 6.2832 / 0.28);
              float fw = fwidth(vCObj.x / 0.28);
              rib = mix(rib, 0.5, smoothstep(0.3, 0.8, fw));
              diffuseColor.rgb *= 1.0 - side * 0.22 * rib;
              float bar = step(0.92, fract((vCObj.z + 1.22) / 0.61)) * ends;
              diffuseColor.rgb *= 1.0 - 0.35 * bar;
              float edge = max(step(1.18, abs(vCObj.z)), step(2.5, vCObj.y));
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.6, edge * (1.0 - step(0.5, vCN.y)));
            }`,
          );
      };
      mat.customProgramCacheKey = () => "st-container1";
      patchFog(mat, atmo, "container");
      const mesh = new THREE.InstancedMesh(geo, mat, L.containers.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      L.containers.forEach((c, i) => {
        q.setFromAxisAngle(UP, c.along === 0 ? 0 : Math.PI / 2);
        m.compose(new THREE.Vector3(c.x, c.y, c.z), q, new THREE.Vector3(1, 1, 1));
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, CONTAINER_COLORS[c.color % CONTAINER_COLORS.length].clone().multiplyScalar(0.85 + ((i * 0.6180339) % 1) * 0.3));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.name = "Containers";
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.matrixAutoUpdate = false;
      byZone[2].push(mesh);
    }

    // House roofs: gable prisms (ridge along local X), hidden with their house.
    if (L.houses.length) {
      // Outward-facing (counter-clockwise) triangles.
      const A = [-0.5, 0, -0.5], B = [0.5, 0, -0.5], D = [-0.5, 0, 0.5], E = [0.5, 0, 0.5], R0 = [-0.5, 1, 0], R1 = [0.5, 1, 0];
      const tris = [A, R1, B, A, R0, R1, D, E, R1, D, R1, R0, A, D, R0, B, R1, E, A, B, E, A, E, D];
      const pos = new Float32Array(tris.flat());
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05, flatShading: true });
      mat.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vRW;")
          .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\n{ vec4 p = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\np = instanceMatrix * p;\n#endif\nvRW = (modelMatrix * p).xyz; }");
        shader.fragmentShader = shader.fragmentShader
          .replace("#include <common>", "#include <common>\nvarying vec3 vRW;")
          .replace(
            "#include <color_fragment>",
            `#include <color_fragment>
            {
              // Shingle courses (by height) with staggered tabs.
              float row = vRW.y / 0.32;
              float fr = fract(row);
              float fw = fwidth(row);
              float course = mix(smoothstep(0.0, 0.12, fr), 0.8, smoothstep(0.3, 0.8, fw));
              float tab = fract((vRW.x + vRW.z) / 0.9 + 0.5 * floor(row));
              diffuseColor.rgb *= (0.78 + 0.22 * course) * (0.92 + 0.08 * step(0.5, tab));
            }`,
          );
      };
      mat.customProgramCacheKey = () => "st-roof1";
      patchFog(mat, atmo, "hroof");
      const mesh = new THREE.InstancedMesh(geo, mat, L.houses.length);
      const m = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      L.houses.forEach((h, i) => {
        const w = h.x1 - h.x0 + 0.8;
        const d = h.z1 - h.z0 + 0.8;
        const along = h.ridge === 0;
        const span = along ? d : w;
        const ridgeH = Math.min(3.2, span * 0.38);
        q.setFromAxisAngle(UP, along ? 0 : Math.PI / 2);
        m.compose(new THREE.Vector3((h.x0 + h.x1) / 2, h.y, (h.z0 + h.z1) / 2), q, new THREE.Vector3(along ? w : d, ridgeH, along ? d : w));
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, ROOF_COLORS[h.roof % ROOF_COLORS.length]);
        const root = structureOf(h.box);
        if (root >= 0) {
          let l = this.roofByRoot.get(root);
          if (!l) this.roofByRoot.set(root, (l = []));
          l.push(i);
        }
      });
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.name = "HouseRoofs";
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.matrixAutoUpdate = false;
      this.roofs = mesh;
      this.roofBase = Float32Array.from(mesh.instanceMatrix.array as Float32Array);
      byZone[3].push(mesh);
    }

    // Lights into the shared glow batch.
    const white = lin(5, 4.8, 4.2);
    const red = lin(4.0, 0.12, 0.05);
    for (const m of L.masts) {
      if (m.h > 0) glows.push({ x: m.x, y: m.y + m.h + 1.2, z: m.z, sx: 4.6, sy: 1.6, sz: 1.4, ry: 0, color: white });
      else glows.push({ x: m.x, y: m.y + 0.5, z: m.z, sx: 0.6, sy: 0.6, sz: 0.6, ry: 0, color: red });
    }
    for (const c of L.cyls) if (c.kind === 0) glows.push({ x: c.x + c.r * 0.8, y: c.y + c.h + 0.3, z: c.z, sx: 0.5, sy: 0.5, sz: 0.5, ry: 0, color: red });
    {
      // Runway edge lights (white), thresholds (green west, red east), taxiway (blue).
      const y = DISTRICT_ZONES[4].y + 0.3;
      for (let x = 846; x <= 1314; x += 30) for (const z of [-1016.2, -983.8]) glows.push({ x, y, z, sx: 0.4, sy: 0.3, sz: 0.4, ry: 0, color: lin(3.2, 3.0, 2.6) });
      for (let z = -1013; z <= -987; z += 3.2) {
        glows.push({ x: 841, y, z, sx: 0.4, sy: 0.3, sz: 0.4, ry: 0, color: lin(0.2, 3.2, 0.5) });
        glows.push({ x: 1319, y, z, sx: 0.4, sy: 0.3, sz: 0.4, ry: 0, color: lin(3.2, 0.15, 0.08) });
      }
      for (let x = 856; x <= 1304; x += 40) for (const z of [-967.6, -954.4]) glows.push({ x, y, z, sx: 0.3, sy: 0.25, sz: 0.3, ry: 0, color: lin(0.25, 0.6, 3.2) });
    }

    // Groups for distance culling.
    byZone.forEach((objs, i) => {
      if (!objs.length) return;
      const d = DISTRICT_ZONES[i];
      const x = (d.x0 + d.x1) / 2;
      const z = (d.z0 + d.z1) / 2;
      this.groups.push({ objs, x, z, r: Math.hypot(d.x1 - d.x0, d.z1 - d.z0) / 2 + 60 });
      for (const o of objs) {
        o.updateMatrix();
        this.objects.push(o);
      }
    });
  }

  /** Hide districts beyond the draw range. */
  update(cam: THREE.Vector3) {
    for (const g of this.groups) {
      const d = Math.hypot(cam.x - g.x, cam.z - g.z) - g.r;
      const vis = d < this.range + Math.max(0, cam.y) * 0.6;
      for (const o of g.objs) o.visible = vis;
    }
  }

  /** Show/hide the roofs of a structure (dy: vertical offset while it sinks/rises). */
  setStructure(root: number, visible: boolean, dy: number) {
    const list = this.roofByRoot.get(root);
    if (!list || !this.roofs || !this.roofBase) return;
    const arr = this.roofs.instanceMatrix.array as Float32Array;
    for (const i of list) {
      for (let k = 0; k < 16; k++) arr[i * 16 + k] = visible ? this.roofBase[i * 16 + k] : 0;
      if (visible) arr[i * 16 + 13] += dy;
    }
    this.roofs.instanceMatrix.needsUpdate = true;
  }
}
