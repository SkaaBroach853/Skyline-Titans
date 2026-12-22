// Terrain and water geometry for the city environment.
//
// Inside the playable world the terrain samples groundHeight() exactly (that is
// what the physics uses). Outside the world bounds we are free to shape it: the
// hills keep rising toward the backdrop mountains, and on the east side they
// slope down into the sea so the coastline reaches the horizon cleanly.
import * as THREE from "three";
import { Noise2D, WORLD, groundHeight, smoothstep } from "@st/shared";

/** Half-extent of the terrain mesh (m). Beyond this the backdrop ring takes over. */
export const TERRAIN_EXTENT = 1300;

/** Terrain height for rendering (exact groundHeight inside the world). */
export function terrainHeight(x: number, z: number): number {
  const h = groundHeight(x, z);
  const m = Math.max(Math.abs(x), Math.abs(z));
  if (m <= 700) return h;
  // East: lower the coastal hills into the sea.
  const east = smoothstep(720, 1050, x);
  // West / north / south: rise toward the distant mountains.
  const rise = smoothstep(700, TERRAIN_EXTENT, Math.max(-x, Math.abs(z))) * 70;
  return THREE.MathUtils.lerp(h + rise, -10, east);
}

/** Build a sorted list of sample coordinates with per-range spacing. */
function axis(ranges: [number, number, number][]): number[] {
  const out: number[] = [];
  for (const [a, b, step] of ranges) {
    const n = Math.max(1, Math.round((b - a) / step));
    for (let i = 0; i <= n; i++) out.push(a + ((b - a) * i) / n);
  }
  out.sort((p, q) => p - q);
  const uniq: number[] = [];
  for (const v of out) if (!uniq.length || v - uniq[uniq.length - 1] > 0.01) uniq.push(v);
  return uniq;
}

const clip = (a: number[], lo: number, hi: number) => a.filter((v) => v >= lo - 0.01 && v <= hi + 0.01);

interface GridData {
  pos: number[];
  nrm: number[];
  idx: number[];
}

/** Append a tensor-product grid patch (xs x zs) sampled with heightFn. */
function addGrid(g: GridData, xs: number[], zs: number[], heightFn: (x: number, z: number) => number, eps: number) {
  const base = g.pos.length / 3;
  for (const z of zs) {
    for (const x of xs) {
      const h = heightFn(x, z);
      g.pos.push(x, h, z);
      // Analytic normal from central differences: identical on both sides of
      // patch seams, so there is no lighting crease between pieces.
      const dx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps);
      const dz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps);
      const l = Math.hypot(dx, 1, dz);
      g.nrm.push(-dx / l, 1 / l, -dz / l);
    }
  }
  const w = xs.length;
  for (let j = 0; j < zs.length - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = base + j * w + i;
      const b = a + 1;
      const c = a + w;
      const d = c + 1;
      g.idx.push(a, c, b, b, c, d);
    }
  }
}

function toGeometry(g: GridData): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(g.nrm, 3));
  const big = g.pos.length / 3 > 65535;
  geo.setIndex(big ? new THREE.Uint32BufferAttribute(g.idx, 1) : new THREE.Uint16BufferAttribute(g.idx, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Terrain: a flat-city piece ([-500, 500]^2, coarse except around the lake)
 * plus four outer strips that share one global sample axis, so the hilly seams
 * between strips have matching vertices. The city-to-strip seams lie on h = 0
 * exactly, so T-junctions there cannot crack.
 */
export function buildTerrainGeometry(spacing: number): THREE.BufferGeometry {
  const E = TERRAIN_EXTENT;
  const coarse = Math.max(spacing * 4, 22);
  const A = axis([
    [-E, -740, coarse],
    [-740, 740, spacing],
    [740, E, coarse],
  ]);
  const g: GridData = { pos: [], nrm: [], idx: [] };
  const eps = Math.max(1, spacing * 0.5);
  const H = terrainHeight;

  // City piece: fine only over the lake bowl.
  const lake = Math.min(spacing, 5);
  const cx = axis([
    [-500, 100, 40],
    [100, 300, lake],
    [300, 500, 40],
  ]);
  const cz = axis([
    [-500, 40, 40],
    [40, 200, lake],
    [200, 500, 40],
  ]);
  addGrid(g, cx, cz, H, eps);

  // Outer strips.
  addGrid(g, A, clip(A, 500, E), H, eps); // north (+z)
  addGrid(g, A, clip(A, -E, -500), H, eps); // south (-z)
  addGrid(g, clip(A, -E, -500), clip(A, -500, 500), H, eps); // west
  addGrid(g, clip(A, 500, E), clip(A, -500, 500), H, eps); // east (sea floor + island)
  return toGeometry(g);
}

/**
 * Water: a lake patch and a sea patch carrying the water depth per vertex
 * (the shader discards where the terrain is above water, which also avoids
 * z-fighting with the flat ground at long range), plus far quads that carry
 * the sea to the horizon.
 */
export function buildWaterGeometry(spacing: number): THREE.BufferGeometry {
  const E = TERRAIN_EXTENT;
  const pos: number[] = [];
  const dep: number[] = [];
  const idx: number[] = [];
  const Y = WORLD.WATER_Y;

  const grid = (xs: number[], zs: number[], depthFn: (x: number, z: number) => number) => {
    const base = pos.length / 3;
    for (const z of zs) for (const x of xs) {
      pos.push(x, Y, z);
      dep.push(depthFn(x, z));
    }
    const w = xs.length;
    for (let j = 0; j < zs.length - 1; j++) {
      for (let i = 0; i < w - 1; i++) {
        const a = base + j * w + i;
        idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      }
    }
  };
  const depth = (x: number, z: number) => Y - terrainHeight(x, z);
  const fine = Math.min(spacing, 5);

  // Lake.
  grid(axis([[105, 295, fine]]), axis([[55, 185, fine]]), depth);
  // Sea inside the terrain extent (finer around the island and shore).
  const sx = axis([
    [495, 720, Math.max(fine, 5)],
    [720, E, 25],
  ]);
  const sz = axis([
    [-E, -720, 25],
    [-720, 720, Math.max(fine, 5) * 1.6],
    [720, E, 25],
  ]);
  grid(sx, sz, depth);
  // (Beyond the terrain extent the far-land disc draws the open sea.)
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("aDepth", new THREE.Float32BufferAttribute(dep, 1));
  geo.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------- far land
const farNoise = new Noise2D(WORLD.SEED + 101);
const RING_R = [1150, 1300, 1450, 1620, 1800, 1990, 2200, 2350, 2700, 3400];
const RING_LIFT = [-40, 10, 50, 85, 95, 80, 48, 30, 28, 30];
const RING_AMP = [0, 0.3, 0.6, 0.85, 1.0, 0.95, 0.7, 0.35, 0.3, 0.25];

function ringProfile(r: number, arr: number[]): number {
  if (r <= RING_R[0]) return arr[0];
  for (let i = 1; i < RING_R.length; i++) {
    if (r <= RING_R[i]) {
      const t = (r - RING_R[i - 1]) / (RING_R[i] - RING_R[i - 1]);
      return THREE.MathUtils.lerp(arr[i - 1], arr[i], t * t * (3 - 2 * t));
    }
  }
  return arr[arr.length - 1];
}

/** Natural far landscape: mountain ring, rolling country, distant ranges, the eastern ocean. */
function naturalFar(x: number, z: number): number {
  const n = farNoise;
  const r = Math.hypot(x, z);
  const ca = x / Math.max(r, 1);
  // The old backdrop ring (mountains around the city, open toward the sea).
  const ridge = n.ridged(x * 0.0014 + 5, z * 0.0014 + 5, 5) * 360 + n.fbm(x * 0.005, z * 0.005, 3) * 45;
  const ring = ringProfile(r, RING_LIFT) + ringProfile(r, RING_AMP) * ridge;
  // Rolling country and big distant ranges.
  const hills = 30 + n.fbm(x * 0.0005 + 11, z * 0.0005, 4) * 150 + n.fbm(x * 0.002, z * 0.002 + 3, 3) * 35;
  const mask = smoothstep(-0.05, 0.3, n.fbm(x * 0.00008, z * 0.00008 + 4, 2));
  const ranges = n.ridged(x * 0.00025 + 3, z * 0.00025 + 9, 5) * 1100 * mask * smoothstep(3800, 8000, r);
  const land = THREE.MathUtils.lerp(ring, hills + ranges, smoothstep(2500, 4300, r));
  // Ocean to the east, widening with distance; a noisy coastline.
  const c0 = THREE.MathUtils.lerp(0.6, -0.2, smoothstep(2200, 16000, r));
  const coast = n.fbm(x * 0.00035 + 2, z * 0.00035 + 2, 4) * 0.45;
  const sea = smoothstep(c0 - 0.05, c0 + 0.05, ca + coast);
  // Near the city the old headland taper (opening between ~40 and ~72 degrees).
  const nearOpen = THREE.MathUtils.smoothstep(ca, Math.cos((72 * Math.PI) / 180), Math.cos((40 * Math.PI) / 180)) * (1 - smoothstep(2400, 3200, r));
  const s = Math.max(sea, nearOpen);
  const depth = -14 - Math.min(r * 0.003, 70);
  let h = THREE.MathUtils.lerp(land, depth, s);
  // Islands scattered in the ocean.
  if (s > 0.5 && r > 3000) {
    const isl = n.fbm(x * 0.0011 + 7, z * 0.0011 + 1, 4);
    if (isl > 0.28) h = Math.max(h, (isl - 0.28) * 700 - 12);
  }
  return h;
}

/** Far-land height: continuous with terrainHeight at the terrain edge, hidden under it inside. */
export function farHeight(x: number, z: number): number {
  const E = TERRAIN_EXTENT;
  const sq = Math.max(Math.abs(x), Math.abs(z));
  if (sq <= E) return terrainHeight(x, z) - 1.5;
  const bx = THREE.MathUtils.clamp(x, -E, E);
  const bz = THREE.MathUtils.clamp(z, -E, E);
  return THREE.MathUtils.lerp(terrainHeight(bx, bz), naturalFar(x, z), smoothstep(0, 500, sq - E));
}

/** Outer radius of the far-land disc (m). */
export const FAR_RADIUS = 34000;

/**
 * Polar far-land disc from r = 1050 to FAR_RADIUS. Vertex y is clamped to the
 * sea surface; aH carries the true ground height for shading (sea vs land).
 */
export function buildFarLandGeometry(segments: number, nearStep: number): THREE.BufferGeometry {
  const radii: number[] = [];
  for (let r = 1050; r < 3300; r += nearStep) radii.push(r);
  for (let r = 3300; r < FAR_RADIUS; r *= 1.055) radii.push(r);
  radii.push(FAR_RADIUS);
  const E = TERRAIN_EXTENT;
  const Y = WORLD.WATER_Y;
  const w = segments + 1;
  const pos = new Float32Array(radii.length * w * 3);
  const hgt = new Float32Array(radii.length * w);
  let k = 0;
  for (let ri = 0; ri < radii.length; ri++) {
    const r = radii[ri];
    for (let s = 0; s <= segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = farHeight(x, z);
      // Inside the terrain square the near water mesh owns the surface: sink the far sea well below it.
      const inside = 1 - smoothstep(0, 40, Math.max(Math.abs(x), Math.abs(z)) - E);
      const sea = Y - 0.05 - 3 * inside;
      pos[k * 3] = x;
      pos[k * 3 + 1] = Math.max(h, sea);
      pos[k * 3 + 2] = z;
      hgt[k] = h;
      k++;
    }
  }
  const idx: number[] = [];
  for (let ri = 0; ri < radii.length - 1; ri++) {
    for (let s = 0; s < segments; s++) {
      const a = ri * w + s;
      idx.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aH", new THREE.BufferAttribute(hgt, 1));
  geo.setIndex(k > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}
