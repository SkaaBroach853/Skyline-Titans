// Terrain and water geometry for the city environment.
//
// Inside the playable world the terrain samples groundHeight() exactly (that is
// what the physics uses). Outside the world bounds we are free to shape it: the
// hills keep rising toward the backdrop mountains, and on the east side they
// slope down into the sea so the coastline reaches the horizon cleanly.
import * as THREE from "three";
import { MIRROR_LAKE, Noise2D, ROAD_HALF, WORLD, groundHeight, roadAt, smoothstep } from "@st/shared";

/** Half-extent of the terrain mesh (m). Beyond this the far-land disc takes over. */
export const TERRAIN_EXTENT = 2400;

/** Terrain height for rendering (exact groundHeight inside the playable world). */
export function terrainHeight(x: number, z: number): number {
  const h = groundHeight(x, z);
  const m = Math.max(Math.abs(x), Math.abs(z));
  if (m <= WORLD.HALF) return h;
  // Beyond the playable edge the land keeps climbing toward the backdrop
  // ranges (the bay stays open to the sea in the east).
  const rise = smoothstep(WORLD.HALF, TERRAIN_EXTENT, Math.max(-x, Math.abs(z))) * 170;
  return h + rise * smoothstep(-1, 8, h);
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

/** Outer-ring LOD bounds: fine spacing inside R_FINE (and over the falls canyon). */
const R_FINE = 780;
const FALLS_RECT = { x0: 180, x1: 560, z0: R_FINE, z1: 1140 } as const;

function inFineLod(x: number, z: number): boolean {
  if (Math.abs(x) <= R_FINE && Math.abs(z) <= R_FINE) return true;
  return x >= FALLS_RECT.x0 && x <= FALLS_RECT.x1 && z >= FALLS_RECT.z0 && z <= FALLS_RECT.z1;
}

/** Terrain mesh vertex spacing around (x, z) for a quality's base spacing. */
export function terrainSpacingAt(spacing: number, x: number, z: number): number {
  if (inFineLod(x, z)) return spacing;
  if (Math.max(Math.abs(x), Math.abs(z)) <= WORLD.HALF + 30) return spacing * 2;
  return Math.max(spacing * 5, 40);
}

/**
 * One tensor-grid patch. Heights are evaluated once per vertex; interior
 * normals come from grid differences, border normals analytically (so they
 * match the neighbouring patch). Cells for which skip() is true are left out,
 * and every border between kept cells and anything else gets a skirt hanging
 * below the surface: it hides the T-junction cracks between LOD levels.
 */
function addPatch(
  g: GridData,
  xs: number[],
  zs: number[],
  spacing: number,
  skip: (x0: number, x1: number, z0: number, z1: number) => boolean,
) {
  const T = terrainHeight;
  const nx = xs.length;
  const nz = zs.length;
  const hgt = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i];
      const z = zs[j];
      hgt[j * nx + i] = Math.abs(x) < 499 && Math.abs(z) < 499 ? 0 : T(x, z);
    }
  }
  const kept = new Uint8Array((nx - 1) * (nz - 1));
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) kept[j * (nx - 1) + i] = skip(xs[i], xs[i + 1], zs[j], zs[j + 1]) ? 0 : 1;
  const base = g.pos.length / 3;
  const press = ROAD_HALF + spacing * 1.5;
  const eps = Math.max(1, spacing * 0.5);
  const nrm: number[] = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = xs[i];
      const z = zs[j];
      let h = hgt[j * nx + i];
      let dx: number;
      let dz: number;
      if (i > 0 && i < nx - 1 && j > 0 && j < nz - 1) {
        dx = (hgt[j * nx + i + 1] - hgt[j * nx + i - 1]) / (xs[i + 1] - xs[i - 1]);
        dz = (hgt[(j + 1) * nx + i] - hgt[(j - 1) * nx + i]) / (zs[j + 1] - zs[j - 1]);
      } else if (Math.abs(x) <= 500 && Math.abs(z) <= 500) {
        dx = 0;
        dz = 0;
      } else {
        dx = (T(x + eps, z) - T(x - eps, z)) / (2 * eps);
        dz = (T(x, z + eps) - T(x, z - eps)) / (2 * eps);
      }
      if (Math.max(Math.abs(x), Math.abs(z)) > 500) {
        const r = roadAt(x, z);
        if (r && r.d < press) h = Math.min(h, r.y - 0.35);
      }
      const l = Math.hypot(dx, 1, dz);
      g.pos.push(x, h, z);
      nrm.push(-dx / l, 1 / l, -dz / l);
    }
  }
  for (const v of nrm) g.nrm.push(v);
  const drop = 3 + spacing * 0.7;
  const skirt = (a: number, b: number) => {
    const k = g.pos.length / 3;
    for (const v of [a, b]) {
      g.pos.push(g.pos[v * 3], g.pos[v * 3 + 1] - drop, g.pos[v * 3 + 2]);
      g.nrm.push(g.nrm[v * 3], g.nrm[v * 3 + 1], g.nrm[v * 3 + 2]);
    }
    // Both windings: the skirt is seen from whichever side the crack opens.
    g.idx.push(a, k, b, b, k, k + 1, a, b, k, b, k + 1, k);
  };
  const keptAt = (i: number, j: number) => i >= 0 && j >= 0 && i < nx - 1 && j < nz - 1 && kept[j * (nx - 1) + i] === 1;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      if (!keptAt(i, j)) continue;
      const a = base + j * nx + i;
      const b2 = a + 1;
      const c = a + nx;
      const d = c + 1;
      g.idx.push(a, c, b2, b2, c, d);
      // Skirts on borders, except along the flat city seam (h = 0 on both sides).
      const city = (x0: number, x1: number, z0: number, z1: number) => Math.max(Math.abs(x0), Math.abs(x1)) <= 500.01 && Math.max(Math.abs(z0), Math.abs(z1)) <= 500.01;
      if (!keptAt(i, j - 1) && !city(xs[i], xs[i + 1], zs[j], zs[j])) skirt(a, b2);
      if (!keptAt(i, j + 1) && !city(xs[i], xs[i + 1], zs[j + 1], zs[j + 1])) skirt(c, d);
      if (!keptAt(i - 1, j) && !city(xs[i], xs[i], zs[j], zs[j + 1])) skirt(a, c);
      if (!keptAt(i + 1, j) && !city(xs[i + 1], xs[i + 1], zs[j], zs[j + 1])) skirt(b2, d);
    }
  }
}

/**
 * Terrain: a flat-city piece ([-500, 500]^2, coarse except around the lake)
 * plus nested LOD patches outside it: fine spacing out to R_FINE (and over
 * the Silver Falls canyon), double spacing to the playable edge, coarse to
 * the extent. Patch borders are aligned (shared break points) and skirted.
 * The city-to-grid seam lies on h = 0, so T-junctions there cannot crack.
 * Under the roads the mesh is pressed just below the road surface: the road
 * ribbon (outer.ts) is drawn on top.
 */
export function buildTerrainGeometry(spacing: number): THREE.BufferGeometry {
  const E = TERRAIN_EXTENT;
  const H = WORLD.HALF + 30;
  const s2 = spacing * 2;
  const coarse = Math.max(spacing * 5, 40);
  const g: GridData = { pos: [], nrm: [], idx: [] };
  const eps = Math.max(1, spacing * 0.5);
  const T = terrainHeight;
  const R = R_FINE;
  const F = FALLS_RECT;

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
  addGrid(g, cx, cz, T, eps);

  const inside = (x0: number, x1: number, z0: number, z1: number, a: number, b: number, c: number, d: number) =>
    x0 >= a - 0.01 && x1 <= b + 0.01 && z0 >= c - 0.01 && z1 <= d + 0.01;
  // Fine ring around the city.
  addPatch(
    g,
    axis([[-R, -500, spacing], [-500, F.x0, spacing], [F.x0, 500, spacing], [500, F.x1, spacing], [F.x1, R, spacing]]),
    axis([[-R, -500, spacing], [-500, 500, spacing], [500, R, spacing]]),
    spacing,
    (x0, x1, z0, z1) => inside(x0, x1, z0, z1, -500, 500, -500, 500),
  );
  // Silver Falls canyon.
  addPatch(g, axis([[F.x0, 500, spacing], [500, F.x1, spacing]]), axis([[F.z0, F.z1, spacing]]), spacing, () => false);
  // Middle ring to the playable edge.
  addPatch(
    g,
    axis([[-H, -R, s2], [-R, F.x0, s2], [F.x0, F.x1, s2], [F.x1, R, s2], [R, H, s2]]),
    axis([[-H, -R, s2], [-R, R, s2], [R, F.z1, s2], [F.z1, H, s2]]),
    s2,
    (x0, x1, z0, z1) => inside(x0, x1, z0, z1, -R, R, -R, R) || inside(x0, x1, z0, z1, F.x0, F.x1, F.z0, F.z1),
  );
  // Coarse backdrop out to the extent.
  addPatch(
    g,
    axis([[-E, -H, coarse], [-H, H, coarse], [H, E, coarse]]),
    axis([[-E, -H, coarse], [-H, H, coarse], [H, E, coarse]]),
    coarse,
    (x0, x1, z0, z1) => inside(x0, x1, z0, z1, -H, H, -H, H),
  );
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
        // Cells entirely on dry land (all corners > 1.5 m above the water) are hidden anyway.
        if (Math.max(dep[a], dep[a + 1], dep[a + w], dep[a + w + 1]) < -1.5) continue;
        idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      }
    }
  };
  const depth = (x: number, z: number) => Y - terrainHeight(x, z);
  const fine = Math.min(spacing, 5);

  // Lake.
  grid(axis([[105, 295, fine]]), axis([[55, 185, fine]]), depth);
  // Bay inside the terrain extent (finer near the harbor, island and shores).
  const H = WORLD.HALF;
  const sx = axis([
    [495, 720, Math.max(fine, 5)],
    [720, H, 10],
    [H, E, 30],
  ]);
  const sz = axis([
    [-E, -H, 30],
    [-H, -720, 10],
    [-720, 720, Math.max(fine, 5) * 1.6],
    [720, H, 10],
    [H, E, 30],
  ]);
  grid(sx, sz, depth);
  // Silver River canyon and its plunge pool.
  grid(axis([[262, 495, Math.max(fine, 4)]]), axis([[440, 1062, Math.max(fine, 4)]]), depth);
  // Mirror Lake.
  const L = MIRROR_LAKE;
  grid(axis([[L.x - L.rx * 1.45, L.x + L.rx * 1.45, Math.max(fine, 5)]]), axis([[L.z - L.rz * 1.45, L.z + L.rz * 1.45, Math.max(fine, 5)]]), depth);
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
const RING_R = [2350, 2500, 2650, 2820, 3000, 3190, 3400, 3550, 3900, 4600];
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
  const land = THREE.MathUtils.lerp(ring, hills + ranges, smoothstep(3700, 5500, r));
  // Ocean to the east, widening with distance; a noisy coastline.
  const c0 = THREE.MathUtils.lerp(0.6, -0.2, smoothstep(2200, 16000, r));
  const coast = n.fbm(x * 0.00035 + 2, z * 0.00035 + 2, 4) * 0.45;
  const sea = smoothstep(c0 - 0.05, c0 + 0.05, ca + coast);
  // Near the city the old headland taper (opening between ~40 and ~72 degrees).
  const nearOpen = THREE.MathUtils.smoothstep(ca, Math.cos((50 * Math.PI) / 180), Math.cos((22 * Math.PI) / 180)) * (1 - smoothstep(3600, 4400, r));
  const s = Math.max(sea, nearOpen);
  const depth = -14 - Math.min(r * 0.003, 70);
  let h = THREE.MathUtils.lerp(land, depth, s);
  // Islands scattered in the ocean.
  if (s > 0.5 && r > 4200) {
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
 * Polar far-land disc from just inside the terrain extent to FAR_RADIUS. Vertex y is clamped to the
 * sea surface; aH carries the true ground height for shading (sea vs land).
 */
export function buildFarLandGeometry(segments: number, nearStep: number): THREE.BufferGeometry {
  const radii: number[] = [];
  const r0 = TERRAIN_EXTENT - 150;
  for (let r = r0; r < 4500; r += nearStep) radii.push(r);
  for (let r = 4500; r < FAR_RADIUS; r *= 1.055) radii.push(r);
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
