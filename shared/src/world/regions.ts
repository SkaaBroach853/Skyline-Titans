// Outer regions of the SKYLINE TITANS world (everything beyond the city
// square). Deterministic, shared by the server physics and the client
// renderer:
//
//   - Harbor Bay: the harbor opens east into a widening bay. Its north shore
//     is a fjord coast under the mountains; its south shore is Sunset Beach,
//     a long sandy crescent ending at Beacon Point and its lighthouse.
//   - Frostpeak Range (north): snow-capped ridges. Silver Falls drops ~120 m
//     from a plateau into a plunge pool, and a river canyon winds from it
//     down to the bay.
//   - Pinewood (west): forested hills around Mirror Lake, rising into the
//     Westwall mountains.
//   - The Downs (south-west): rolling grass ridges with a wind farm.
//   - Three roads leave the city: the West Highway (Mirror Lake and the
//     wind farm), Falls Road (canyon lookout) and the Coast Road (beach and
//     lighthouse). Roads cut and fill the terrain so cars can drive them.
//
// Nothing here changes the ground inside the city square [-500, 500]^2.
import { WORLD } from "../constants";
import { Noise2D, clamp, lerp, smoothstep } from "../math";

export interface Pt {
  x: number;
  z: number;
}

/** Same seed as the city hills, so the foothills keep their shape. */
const cityNoise = new Noise2D(WORLD.SEED);
const rn = new Noise2D(WORLD.SEED + 404);

/** Harbor sea starts east of this x. */
export const SEA_X = 505;

/** Silver Falls: plunge pool centre/radius and the lip of the falls (on the cliff north of the pool). */
export const FALLS = { x: 330, z: 1010, poolR: 44, lipZ: 1074, plateau: 128 } as const;
/** Beacon Point lighthouse (tower base centre). */
export const LIGHTHOUSE = { x: 1405, z: -742, r: 4.2, h: 34 } as const;
/** Mirror Lake in the Pinewood valley. */
export const MIRROR_LAKE = { x: -1165, z: -255, rx: 112, rz: 72 } as const;
/** Canyon lookout at the end of Falls Road. */
export const LOOKOUT = { x: 440, z: 770 } as const;
/** Frostpeak observatory on the western spur of the range. */
export const OBSERVATORY = { x: -720, z: 1180, r: 9 } as const;

/** River from the plunge pool to the bay (polyline). */
export const RIVER: readonly Pt[] = [
  { x: 330, z: 1010 },
  { x: 395, z: 905 },
  { x: 490, z: 815 },
  { x: 590, z: 715 },
  { x: 670, z: 600 },
  { x: 735, z: 470 },
];
/** Mountain stream across the plateau, feeding the falls (polyline, lip first). */
export const STREAM: readonly Pt[] = [
  { x: 330, z: 1077 },
  { x: 327, z: 1130 },
  { x: 314, z: 1200 },
  { x: 294, z: 1275 },
  { x: 286, z: 1350 },
];
/** Stream bed depth below the plateau and channel half-width. */
export const STREAM_DEPTH = 2.4;
export const STREAM_HALF = 5;

const RIVER_W = 15;
const RIVER_BANK = 26;
const RIVER_BED = -4.5;

// ------------------------------------------------------------------ districts
/**
 * Built-up districts outside the city square (see districts.ts for what is
 * built on them). Each one is a graded, perfectly flat terrace at height `y`
 * inside its rectangle that blends back into the natural land over `margin`
 * metres. Order matters: districts.ts refers to them by index.
 */
export interface DistrictZone {
  name: string;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  y: number;
  margin: number;
}

export const DISTRICT_ZONES: readonly DistrictZone[] = [
  // North of the city: a satellite high-rise cluster and the arena (street level).
  { name: "Northgate", x0: -470, x1: 108, z0: 500, z1: 745, y: 0, margin: 110 },
  // South of the city: warehouses, factories, a tank farm and silos (street level).
  { name: "Foundry", x0: -470, x1: 200, z0: -745, z1: -500, y: 0, margin: 120 },
  // The bay's south shore: quay, cranes, a container yard and a moored freighter.
  { name: "Sunset Port", x0: 470, x1: 790, z0: -660, z1: -501, y: 0, margin: 45 },
  // A graded hillside terrace in Pinewood: the suburb.
  { name: "Pinewood Heights", x0: -884, x1: -640, z0: -474, z1: -128, y: 52, margin: 75 },
  // On the coastal plain behind Sunset Beach: the regional airfield.
  { name: "Coast Airfield", x0: 822, x1: 1330, z0: -1040, z1: -860, y: 10, margin: 60 },
];

/** Outside distance from a district rectangle (0 inside). */
function zoneDist(d: DistrictZone, x: number, z: number): number {
  const dx = Math.max(d.x0 - x, 0, x - d.x1);
  const dz = Math.max(d.z0 - z, 0, z - d.z1);
  return dx === 0 && dz === 0 ? 0 : Math.hypot(dx, dz);
}

/** The district whose flat terrace contains (x, z), if any. */
export function districtAt(x: number, z: number, pad = 0): DistrictZone | null {
  for (const d of DISTRICT_ZONES) if (x >= d.x0 - pad && x <= d.x1 + pad && z >= d.z0 - pad && z <= d.z1 + pad) return d;
  return null;
}

/** Grade the land toward each district terrace. */
function levelDistricts(x: number, z: number, h: number): number {
  for (const d of DISTRICT_ZONES) {
    if (x < d.x0 - d.margin || x > d.x1 + d.margin || z < d.z0 - d.margin || z > d.z1 + d.margin) continue;
    const k = 1 - smoothstep(0, d.margin, zoneDist(d, x, z));
    if (k > 0) h = lerp(h, d.y, k);
  }
  return h;
}

// ------------------------------------------------------------------ the bay
/** z of the bay's north shore at x (fjord coast). */
function bayN(x: number): number {
  return 510 + 330 * smoothstep(760, 1500, x) + 26 * cityNoise.noise(x * 0.012, 3.3) * smoothstep(700, 900, x);
}
/** z of the bay's south shore at x (Sunset Beach crescent + Beacon Point). */
function bayS(x: number): number {
  const t = clamp((x - 760) / 600, 0, 1);
  const point = 150 * Math.exp(-(((x - LIGHTHOUSE.x) / 46) ** 2));
  return -510 - 350 * smoothstep(760, 1500, x) - 120 * Math.sin(Math.PI * t) + point;
}

/** Signed distance-ish to the bay shore: > 0 in the sea, < 0 on land. */
export function bayDist(x: number, z: number): number {
  return Math.min(x - SEA_X, bayN(x) - z, z - bayS(x));
}

/** 0..1: how much of a sandy beach the shore at (x, z) is. */
export function beachK(x: number, z: number): number {
  if (z > 0) return 0;
  return smoothstep(640, 780, x) * (1 - smoothstep(1360, 1395, x) * (1 - smoothstep(1440, 1480, x)));
}

/** 0..1: the low coastal plain behind Sunset Beach (hills kept low there). */
function lowlandK(x: number, z: number): number {
  if (z > 0) return 0;
  return smoothstep(600, 780, x) * (1 - smoothstep(-1000, -1250, z));
}

/** Width over which the sea floor drops to full depth (wide shelf off the beach). */
function seaShelf(x: number, z: number): number {
  return lerp(40, 160, beachK(x, z));
}

/** Sea floor height for a point in the bay (s = bayDist > 0). */
export function seaFloor(x: number, z: number, s: number): number {
  return -8 * smoothstep(0, seaShelf(x, z), s);
}

// ------------------------------------------------------------------ land
/** The original foothills ring around the city (without the old rim wall). */
function foothills(x: number, z: number): number {
  const m = Math.max(-x, Math.abs(z));
  if (m <= 500) return 0;
  const n = cityNoise.fbm(x * 0.006, z * 0.006, 4);
  return smoothstep(500, 690, m) * (48 + 34 * n);
}

/**
 * Eroded ridged multifractal (0..~1): crests are rounded (soft |n|) and every
 * octave is weighted by the one before it, so fine relief sits on the ridges
 * while flanks and valleys stay smooth - massifs and arêtes instead of the
 * needle peaks a plain ridged sum gives.
 */
function eroded(x: number, z: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let w = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const v = rn.noise(x * freq, z * freq);
    let n = 1 - Math.sqrt(v * v + 0.015);
    n = n * n * w;
    w = clamp(n * 1.9, 0, 1);
    sum += n * amp;
    norm += amp;
    freq *= 2.02;
    amp *= 0.42;
  }
  return sum / (norm * 0.77);
}

/** Mountain relief: warped eroded ridges over a broad massif swell. */
function mountains(x: number, z: number, f: number, ox: number, oz: number): number {
  const wx = x + rn.fbm(x * 0.0011 + ox, z * 0.0011, 2) * 160;
  const wz = z + rn.fbm(x * 0.0011, z * 0.0011 + oz, 2) * 160;
  const e = eroded(wx * f + ox, wz * f + oz, 5);
  const massif = 0.75 + 0.5 * (rn.fbm(x * 0.0007 + oz, z * 0.0007 + ox, 2) + 0.5);
  return Math.pow(clamp(e, 0, 1.2), 1.55) * massif;
}

/** Region relief beyond the foothills. */
function regional(x: number, z: number): number {
  let h = 0;
  // Noisy region edges (no straight terraces along the old square ring).
  const wz = z + rn.fbm(x * 0.0026 + 2, 5.1, 3) * 150;
  const wx = x + rn.fbm(7.3, z * 0.0026 + 1, 3) * 150;
  // North: Frostpeak range.
  const nk = smoothstep(640, 1050, wz);
  if (nk > 0) {
    const base = 40 + 120 * smoothstep(700, 1200, z);
    // A hanging valley carries the falls' feeder stream down from the range.
    const valley = 0.25 + 0.75 * smoothstep(40, 260, streamDist(x, z));
    const peaks = mountains(x, z, 0.0019, 1.7, 4.2) * 440 * valley * smoothstep(850, 1380, wz);
    h = Math.max(h, nk * (base + peaks + rn.fbm(x * 0.01, z * 0.01, 3) * 14));
  }
  // West: Pinewood hills rising into the Westwall mountains.
  const wk = smoothstep(600, 860, -wx);
  if (wk > 0) {
    const hills = 34 + 60 * (rn.fbm(x * 0.0032 + 9, z * 0.0032, 4) + 0.5);
    const mtn = mountains(x, z, 0.0024, 3, 7) * 330 * smoothstep(1120, 1460, -wx);
    h = Math.max(h, wk * (hills + mtn));
  }
  // South: the Downs, falling away toward Sunset Beach in the east.
  const sk = smoothstep(600, 860, -wz);
  if (sk > 0) {
    const downs = 26 + 70 * (rn.fbm(x * 0.0026 + 4, z * 0.0026 + 2, 4) + 0.5);
    const far = mountains(x, z, 0.0021, 6, 1) * 230 * smoothstep(1200, 1480, -wz);
    const toCoast = 1 - 0.78 * smoothstep(240, 760, x);
    h = Math.max(h, sk * (downs * toCoast + far));
  }
  return h;
}

let obsPad: number | null = null;
/** Height of the observatory's levelled pad: the mean of the spur around it. */
function obsPadY(): number {
  if (obsPad !== null) return obsPad;
  const O = OBSERVATORY;
  const raw = (x: number, z: number) => Math.max(foothills(x, z), regional(x, z));
  let sum = raw(O.x, O.z) * 2;
  let n = 2;
  for (const r of [18, 36]) for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    sum += raw(O.x + Math.cos(a) * r, O.z + Math.sin(a) * r);
    n++;
  }
  obsPad = sum / n;
  return obsPad;
}

/** Land height (before carving), or -Infinity where the bay owns the point. */
function land(x: number, z: number): number {
  const m = Math.max(-x, Math.abs(z));
  if (m <= 500) return -Infinity;
  const bk = beachK(x, z);
  let h = Math.max(foothills(x, z) * (1 - 0.72 * lowlandK(x, z)), regional(x, z));
  // Silver Falls plateau: the mountains are cut to a shelf around the falls,
  // so the river drops off a clean cliff into the pool.
  const df = Math.hypot(x - FALLS.x, (z - FALLS.z) * 0.8);
  const capK = 1 - smoothstep(170, 330, df);
  if (capK > 0) {
    const target = FALLS.plateau + rn.fbm(x * 0.02, z * 0.02, 2) * 8 + Math.max(0, h - FALLS.plateau) * 0.12;
    h = lerp(h, target, capK);
  }
  // Frostpeak observatory: a levelled summit pad (mean height of the spur).
  const dob = Math.hypot(x - OBSERVATORY.x, z - OBSERVATORY.z);
  if (dob < 80) h = lerp(h, obsPadY() + rn.fbm(x * 0.05, z * 0.05, 2) * 1.5 * smoothstep(14, 40, dob), 1 - smoothstep(22, 80, dob));
  // Beacon Point: a rocky knoll under the lighthouse.
  const dl = Math.hypot(x - LIGHTHOUSE.x, z - LIGHTHOUSE.z);
  if (dl < 120) h = Math.max(h, 19 * (1 - smoothstep(10, 70, dl)) + 4 * (1 - smoothstep(60, 120, dl)));
  // Coast: sea where the bay is, a beach or a steep shore otherwise.
  if (x > SEA_X - 10) {
    const s = bayDist(x, z);
    if (s >= 0) return -Infinity;
    const d = -s;
    // Low shore (sand berm or rocky lip) that gives way to the land behind it.
    const w = lerp(30, 240, bk);
    const rise = lerp(Math.min(d * 0.25, 4), Math.min(d * 0.045, 2.6), bk) * (1 - smoothstep(w * 0.5, w, d));
    h = rise + h * smoothstep(0, w, d);
  }
  return levelDistricts(x, z, h);
}

/** Distance from p to segment ab, and the segment parameter. */
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { d: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1) : 0;
  return { d: Math.hypot(px - ax - dx * t, pz - az - dz * t), t };
}

/** Distance to the river centre line (Infinity when far). */
export function riverDist(x: number, z: number): number {
  if (x < 240 || x > 800 || z < 400 || z > 1110) return Infinity;
  let best = Infinity;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i];
    const b = RIVER[i + 1];
    best = Math.min(best, segDist(x, z, a.x, a.z, b.x, b.z).d);
  }
  return best;
}

/** Distance to the plateau stream (Infinity when far). */
export function streamDist(x: number, z: number): number {
  if (x < 250 || x > 370 || z < 1070 || z > 1370) return Infinity;
  let best = Infinity;
  for (let i = 0; i < STREAM.length - 1; i++) {
    const a = STREAM[i];
    const b = STREAM[i + 1];
    best = Math.min(best, segDist(x, z, a.x, a.z, b.x, b.z).d);
  }
  return best;
}

/** Ground without roads (physics + renderer use groundHeight, which adds them). */
function rawOuter(x: number, z: number): number {
  let h = land(x, z);
  if (h === -Infinity) return h;
  // Stream groove across the plateau (stops at the lip of the falls).
  const ds = streamDist(x, z);
  if (ds < STREAM_HALF + 7) h -= STREAM_DEPTH * (1 - smoothstep(STREAM_HALF * 0.6, STREAM_HALF + 7, ds)) * smoothstep(1074, 1082, z);
  // River canyon and plunge pool.
  const dr = riverDist(x, z);
  if (dr < RIVER_W + RIVER_BANK) h = Math.min(h, lerp(RIVER_BED, h, smoothstep(RIVER_W * 0.55, RIVER_W + RIVER_BANK, dr)));
  const dp = Math.hypot(x - FALLS.x, z - FALLS.z);
  if (dp < FALLS.poolR + RIVER_BANK) h = Math.min(h, lerp(-6, h, smoothstep(FALLS.poolR * 0.6, FALLS.poolR + RIVER_BANK, dp)));
  // Mirror Lake basin.
  const ex = (x - MIRROR_LAKE.x) / MIRROR_LAKE.rx;
  const ez = (z - MIRROR_LAKE.z) / MIRROR_LAKE.rz;
  const e = ex * ex + ez * ez;
  if (e < 2.4) h = Math.min(h, lerp(-6, h, smoothstep(0.7, 2.2, e)));
  return h;
}

// ------------------------------------------------------------------ roads
export interface RoadSample {
  x: number;
  y: number;
  z: number;
  /** Distance along the road (m). */
  s: number;
}

export interface Road {
  name: string;
  samples: RoadSample[];
}

/** Half-width of the paved road (m). */
export const ROAD_HALF = 6;
const ROAD_STEP = 4;

interface RoadDef {
  name: string;
  pts: Pt[];
  /** Snap the first point onto an earlier road and start at its height (a junction). */
  joinStart?: boolean;
  /** Pin the last point to this height (where the road enters a district terrace). */
  endY?: number;
}

const ROAD_CTRL: RoadDef[] = [
  {
    name: "West Highway",
    pts: [
      { x: -470, z: 80 },
      { x: -560, z: 82 },
      { x: -700, z: 110 },
      { x: -850, z: 70 },
      { x: -950, z: -80 },
      { x: -980, z: -250 },
      { x: -1030, z: -415 },
      { x: -1150, z: -500 },
      { x: -1250, z: -650 },
      { x: -1200, z: -850 },
      { x: -1060, z: -980 },
      { x: -900, z: -1060 },
    ],
  },
  {
    name: "Falls Road",
    pts: [
      { x: 160, z: 470 },
      { x: 160, z: 560 },
      { x: 205, z: 660 },
      { x: 320, z: 725 },
      { x: LOOKOUT.x, z: LOOKOUT.z },
    ],
  },
  {
    name: "Coast Road",
    pts: [
      { x: 240, z: -470 },
      { x: 240, z: -560 },
      { x: 300, z: -680 },
      { x: 430, z: -740 },
      { x: 600, z: -700 },
      { x: 760, z: -690 },
      { x: 920, z: -770 },
      { x: 1070, z: -810 },
      { x: 1240, z: -815 },
      { x: 1360, z: -790 },
    ],
  },
  // Branch roads (appended: the roads above keep their exact profiles).
  {
    name: "Heights Road",
    joinStart: true,
    endY: 52,
    pts: [
      { x: -724, z: 100 },
      { x: -730, z: 40 },
      { x: -742, z: -40 },
      { x: -756, z: -104 },
      { x: -764, z: -136 },
    ],
  },
  {
    name: "Airport Road",
    joinStart: true,
    endY: 10,
    pts: [
      { x: 1098, z: -806 },
      { x: 1098, z: -840 },
      { x: 1098, z: -868 },
    ],
  },
];

/** Catmull-Rom through the control points, resampled every ROAD_STEP metres. */
function sampleSpline(pts: Pt[]): Pt[] {
  const dense: Pt[] = [];
  const P = (i: number) => pts[clamp(i, 0, pts.length - 1)];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = P(i - 1);
    const p1 = P(i);
    const p2 = P(i + 1);
    const p3 = P(i + 2);
    const n = Math.max(4, Math.ceil(Math.hypot(p2.x - p1.x, p2.z - p1.z) / 1.5));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push({ x: f(p0.x, p1.x, p2.x, p3.x), z: f(p0.z, p1.z, p2.z, p3.z) });
    }
  }
  dense.push(pts[pts.length - 1]);
  // Resample by arc length.
  const out: Pt[] = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    const a = dense[i - 1];
    const b = dense[i];
    let seg = Math.hypot(b.x - a.x, b.z - a.z);
    let ax = a.x;
    let az = a.z;
    while (acc + seg >= ROAD_STEP) {
      const t = (ROAD_STEP - acc) / seg;
      ax += (b.x - ax) * t;
      az += (b.z - az) * t;
      out.push({ x: ax, z: az });
      seg = Math.hypot(b.x - ax, b.z - az);
      acc = 0;
    }
    acc += seg;
  }
  const last = dense[dense.length - 1];
  if (Math.hypot(last.x - out[out.length - 1].x, last.z - out[out.length - 1].z) > 0.5) out.push(last);
  return out;
}

const inCity = (x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) <= 505;

function buildRoad(name: string, ctrl: Pt[], startY?: number, endY?: number): Road {
  const pts = sampleSpline(ctrl);
  const raw = pts.map((p) => (inCity(p.x, p.z) ? 0 : Math.max(0.6, rawOuter(p.x, p.z))));
  // Pinned heights: street level in the city, junctions and terrace ends.
  const pinY: (number | null)[] = pts.map((p) => (inCity(p.x, p.z) ? 0 : null));
  if (startY !== undefined) pinY[0] = startY;
  if (endY !== undefined) pinY[pts.length - 1] = endY;
  const pinned = pinY.map((v) => v !== null);
  for (let i = 0; i < raw.length; i++) if (pinY[i] !== null) raw[i] = pinY[i]!;
  // Smooth the profile (gentle grades), keep the pinned points where they are.
  let y = raw.slice();
  const win = 14;
  for (let pass = 0; pass < 4; pass++) {
    const next = y.slice();
    for (let i = 0; i < y.length; i++) {
      if (pinned[i]) {
        next[i] = pinY[i]!;
        continue;
      }
      let sum = 0;
      let n = 0;
      for (let k = -win; k <= win; k++) {
        const j = clamp(i + k, 0, y.length - 1);
        sum += y[j];
        n++;
      }
      next[i] = sum / n;
    }
    y = next;
  }
  // Limit the grade to ~14 % (forward and backward passes), over the real
  // sample spacing (the last segment of a road is usually shorter).
  const gap = (i: number) => 0.14 * Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  for (let i = 1; i < y.length; i++) if (!pinned[i]) y[i] = clamp(y[i], y[i - 1] - gap(i), y[i - 1] + gap(i));
  for (let i = y.length - 2; i >= 0; i--) if (!pinned[i]) y[i] = clamp(y[i], y[i + 1] - gap(i + 1), y[i + 1] + gap(i + 1));
  const samples: RoadSample[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    samples.push({ x: pts[i].x, y: pinned[i] ? pinY[i]! : Math.max(0.6, y[i]), z: pts[i].z, s });
  }
  return { name, samples };
}

const CELL = 40;
let roads: Road[] | null = null;
let roadGrid: Map<number, number[]> | null = null;
/** Flat list of segments: road index, sample index. */
let segs: Int32Array | null = null;

function ensureRoads() {
  if (roads) return;
  const built: Road[] = [];
  for (const def of ROAD_CTRL) {
    let pts = def.pts;
    let startY: number | undefined;
    if (def.joinStart) {
      // Snap the junction onto the nearest sample of an earlier road.
      let best: RoadSample | null = null;
      let bd = Infinity;
      for (const r of built) for (const q of r.samples) {
        const d = Math.hypot(q.x - pts[0].x, q.z - pts[0].z);
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
      if (best && bd < 40) {
        pts = [{ x: best.x, z: best.z }, ...pts.slice(1)];
        startY = best.y;
      }
    }
    built.push(buildRoad(def.name, pts, startY, def.endY));
  }
  roads = built;
  const list: number[] = [];
  const grid = new Map<number, number[]>();
  const reach = ROAD_HALF + 40;
  roads.forEach((r, ri) => {
    for (let i = 0; i < r.samples.length - 1; i++) {
      const a = r.samples[i];
      const b = r.samples[i + 1];
      const id = list.length / 2;
      list.push(ri, i);
      const x0 = Math.floor((Math.min(a.x, b.x) - reach) / CELL);
      const x1 = Math.floor((Math.max(a.x, b.x) + reach) / CELL);
      const z0 = Math.floor((Math.min(a.z, b.z) - reach) / CELL);
      const z1 = Math.floor((Math.max(a.z, b.z) + reach) / CELL);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const key = cx * 8192 + cz;
          let cell = grid.get(key);
          if (!cell) grid.set(key, (cell = []));
          cell.push(id);
        }
      }
    }
  });
  segs = Int32Array.from(list);
  roadGrid = grid;
}

/** All roads (dense samples with the final profile). */
export function getRoads(): readonly Road[] {
  ensureRoads();
  return roads!;
}

export interface RoadHit {
  /** Distance from the road centre line (m). */
  d: number;
  /** Road surface height at the nearest centre-line point. */
  y: number;
  /** Distance along the road. */
  s: number;
  road: number;
}

const hit: RoadHit = { d: 0, y: 0, s: 0, road: 0 };

/** Nearest road within ROAD_HALF + 40 m, or null. (Returns a shared object.) */
export function roadAt(x: number, z: number): RoadHit | null {
  ensureRoads();
  const cell = roadGrid!.get(Math.floor(x / CELL) * 8192 + Math.floor(z / CELL));
  if (!cell) return null;
  let best = Infinity;
  for (const id of cell) {
    const r = roads![segs![id * 2]];
    const i = segs![id * 2 + 1];
    const a = r.samples[i];
    const b = r.samples[i + 1];
    const q = segDist(x, z, a.x, a.z, b.x, b.z);
    if (q.d < best) {
      best = q.d;
      hit.d = q.d;
      hit.y = lerp(a.y, b.y, q.t);
      hit.s = lerp(a.s, b.s, q.t);
      hit.road = segs![id * 2];
    }
  }
  return best <= ROAD_HALF + 40 ? hit : null;
}

/**
 * Ground height beyond the city square (null inside it or in the bay, where
 * the caller's own city/harbor terrain applies). Includes the road cut/fill.
 */
export function outerGround(x: number, z: number): number | null {
  const h = rawOuter(x, z);
  if (h === -Infinity) return null;
  const r = roadAt(x, z);
  if (!r) return h;
  const blend = clamp(8 + 0.9 * Math.abs(h - r.y), 8, 38);
  if (r.d >= ROAD_HALF + blend) return h;
  return lerp(r.y, h, smoothstep(ROAD_HALF, ROAD_HALF + blend, r.d));
}

/** Height of the top of Silver Falls (where the water leaves the cliff). */
export function fallsLipY(): number {
  const h = rawOuter(FALLS.x, FALLS.lipZ);
  return h === -Infinity ? FALLS.plateau : h;
}

/** Wind turbine sites along the Downs ridge (ground positions). */
export function turbineSites(): Pt[] {
  const out: Pt[] = [];
  const a = { x: -840, z: -800 };
  const b = { x: -1400, z: -1220 };
  const n = 9;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    let bx = lerp(a.x, b.x, t) + rn.noise(i * 1.7, 0.3) * 40;
    let bz = lerp(a.z, b.z, t) + rn.noise(0.7, i * 1.3) * 40;
    // Nudge uphill a little so they stand on the crest.
    for (let k = 0; k < 6; k++) {
      let best = rawOuter(bx, bz);
      let mx = bx;
      let mz = bz;
      for (const [dx, dz] of [[12, 0], [-12, 0], [0, 12], [0, -12]] as const) {
        const hh = rawOuter(bx + dx, bz + dz);
        if (hh > best) {
          best = hh;
          mx = bx + dx;
          mz = bz + dz;
        }
      }
      bx = mx;
      bz = mz;
    }
    // Keep clear of the road.
    const r = roadAt(bx, bz);
    if (r && r.d < ROAD_HALF + 14) continue;
    if (out.some((o) => Math.hypot(o.x - bx, o.z - bz) < 70)) continue;
    out.push({ x: bx, z: bz });
  }
  return out;
}
