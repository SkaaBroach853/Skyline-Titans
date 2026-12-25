// Procedural city layout for SKYLINE TITANS. Built from a fixed seed so every
// client and the server agree on every wall, roof and spawn point.
//
//   - A 12 x 12 grid of city blocks separated by streets.
//   - Downtown skyscrapers (with stepped setbacks) around the 300 m Apex Tower.
//   - Central Park with a lake, harbor and piers on the east side, a
//     suspension bridge out to Fort Island, and hills on the other edges.
import { WORLD } from "../constants";
import { Rng, clamp, smoothstep } from "../math";
import { LIGHTHOUSE, OBSERVATORY, SEA_X, bayDist, outerGround, roadAt, ROAD_HALF, seaFloor, turbineSites } from "./regions";
import { buildDistricts, onDistrict, type DistrictLayout } from "./districts";

export * from "./regions";
export * from "./districts";

/** "solid" = invisible collider for a landmark that the client draws with its own mesh. */
export type BoxKind = "building" | "setback" | "bridge" | "pylon" | "pier" | "step" | "wall" | "station" | "solid";

export interface Box {
  id: number;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  kind: BoxKind;
  /** Facade style index (client materials). */
  style: number;
}

export interface Prop {
  x: number;
  z: number;
  /** Ground height at the prop. */
  y: number;
  r: number;
  s: number;
}

export interface CityLayout {
  boxes: Box[];
  /** Street centre-line coordinates (same on X and Z). */
  streets: number[];
  trees: Prop[];
  lamps: Prop[];
  cars: (Prop & { color: number })[];
  spawns: { x: number; y: number; z: number }[];
  lake: { x: number; z: number; rx: number; rz: number };
  island: { x: number; z: number; r: number };
  park: { minX: number; maxX: number; minZ: number; maxZ: number };
  apex: { x: number; z: number };
  bridge: { z: number; x0: number; x1: number; y: number };
  /** Orbital station (its boxes have kind "station") and the launch pads that reach it. */
  station: { x: number; y: number; z: number };
  pads: LaunchPad[];
  /** Northgate, Foundry, Sunset Port, Pinewood Heights and Coast Airfield (boxes from districts.firstBox on). */
  districts: DistrictLayout;
}

/**
 * A launch pad: standing on it fires the hero along `path` (waypoints, at
 * `speed` m/s). On arrival the hero gets the `nudge` velocity so they drift
 * onto the landing deck.
 */
export interface LaunchPad {
  id: number;
  x: number;
  y: number;
  z: number;
  r: number;
  path: { x: number; y: number; z: number }[];
  speed: number;
  nudge: { x: number; y: number; z: number };
  label: string;
}

/** Orbital station deck centre (deck top is STATION.y). */
export const STATION = { x: 60, y: 2400, z: 60 } as const;
const PARK_PAD = { x: 110, z: 30 };

const LAKE = { x: 200, z: 120, rx: 72, rz: 48 };
const ISLAND = { x: 628, z: -160, r: 52 };
const PARK = { minX: 80 + 9, maxX: 320 - 9, minZ: 0 + 9, maxZ: 240 - 9 };
/** The hill forest ring was laid out for the original 690 m world: keep it identical. */
const HILL_RING_HALF = 690;

/**
 * Terrain height (ignores buildings). Flat city with the park lake, the
 * harbor bay with Fort Island, and the outer regions (see regions.ts).
 */
export function groundHeight(x: number, z: number): number {
  let h = 0;
  // Lake in Central Park
  const lx = (x - LAKE.x) / LAKE.rx;
  const lz = (z - LAKE.z) / LAKE.rz;
  const ld = lx * lx + lz * lz;
  if (ld < 1.6) h = -5.5 * smoothstep(1.6, 0.55, ld);
  // Harbor / bay to the east, with Fort Island
  if (x > SEA_X - 10) {
    const s = bayDist(x, z);
    if (s > -10) {
      const sea = seaFloor(x, z, s);
      const di = Math.hypot(x - ISLAND.x, z - ISLAND.z);
      const isl = di < ISLAND.r + 30 ? -8 + 12 * smoothstep(ISLAND.r + 30, ISLAND.r - 10, di) : -8;
      h = Math.min(h, Math.max(sea, isl));
    }
  }
  // Everything beyond the city square: hills, mountains, beach, roads.
  const o = outerGround(x, z);
  return o !== null ? o : h;
}

export function isWater(x: number, z: number) {
  return groundHeight(x, z) < WORLD.WATER_Y - 0.2;
}

function inPark(x: number, z: number) {
  return x > PARK.minX - 9 && x < PARK.maxX + 9 && z > PARK.minZ - 9 && z < PARK.maxZ + 9;
}

let cached: CityLayout | null = null;

export function getCity(): CityLayout {
  if (!cached) cached = generateCity();
  return cached;
}

export function generateCity(): CityLayout {
  const rng = new Rng(WORLD.SEED);
  const boxes: Box[] = [];
  const add = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, kind: BoxKind, style: number) => {
    boxes.push({ id: boxes.length, minX, minY, minZ, maxX, maxY, maxZ, kind, style });
  };
  const { CITY, BLOCK, STREET, SIDEWALK } = WORLD;
  const streets: number[] = [];
  for (let s = -CITY; s <= CITY + 0.1; s += BLOCK) streets.push(s);
  const n = streets.length - 1;
  const margin = STREET / 2 + SIDEWALK;
  const apexBlock = { i: 5, j: 5 };
  const apex = { x: streets[5] + BLOCK / 2, z: streets[5] + BLOCK / 2 };

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = streets[i] + margin;
      const x1 = streets[i + 1] - margin;
      const z0 = streets[j] + margin;
      const z1 = streets[j + 1] - margin;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      if (inPark(cx, cz)) continue;
      if (i === apexBlock.i && j === apexBlock.j) {
        // The Apex Tower: three stacked sections, ~300 m.
        add(cx - 22, 0, cz - 22, cx + 22, 130, cz + 22, "building", 6);
        add(cx - 16, 130, cz - 16, cx + 16, 225, cz + 16, "setback", 6);
        add(cx - 10, 225, cz - 10, cx + 10, 296, cz + 10, "setback", 6);
        continue;
      }
      const d = Math.hypot(cx, cz);
      const core = Math.pow(1 - smoothstep(0, 560, d), 1.4);
      const hMax = 22 + 175 * core;
      const pattern = rng.next();
      const lots: [number, number, number, number][] = [];
      const midX = (x0 + x1) / 2 + rng.range(-6, 6);
      const midZ = (z0 + z1) / 2 + rng.range(-6, 6);
      if (pattern < 0.22) lots.push([x0, z0, x1, z1]);
      else if (pattern < 0.45) lots.push([x0, z0, midX - 2, z1], [midX + 2, z0, x1, z1]);
      else if (pattern < 0.68) lots.push([x0, z0, x1, midZ - 2], [x0, midZ + 2, x1, z1]);
      else if (pattern < 0.92) {
        lots.push([x0, z0, midX - 2, midZ - 2], [midX + 2, z0, x1, midZ - 2], [x0, midZ + 2, midX - 2, z1], [midX + 2, midZ + 2, x1, z1]);
      } else {
        // Plaza with a single slim tower
        const w = rng.range(14, 20);
        lots.push([cx - w, cz - w, cx + w, cz + w]);
      }
      for (const [a0, b0, a1, b1] of lots) {
        // Occasionally leave a lot empty (plaza / parking).
        if (lots.length > 1 && rng.chance(0.1)) continue;
        const inset = rng.range(0, 2.5);
        const lx0 = a0 + inset;
        const lz0 = b0 + inset;
        const lx1 = a1 - inset;
        const lz1 = b1 - inset;
        const h = Math.max(9, rng.range(0.35, 1) * hMax);
        const style = rng.int(0, 5);
        add(lx0, 0, lz0, lx1, h, lz1, "building", style);
        // Setbacks on taller buildings
        let top = h;
        let sx0 = lx0, sz0 = lz0, sx1 = lx1, sz1 = lz1;
        for (let k = 0; k < 2 && top > 55 && rng.chance(0.6); k++) {
          const s = rng.range(3, 7);
          sx0 += s;
          sz0 += s;
          sx1 -= s;
          sz1 -= s;
          if (sx1 - sx0 < 8 || sz1 - sz0 < 8) break;
          const extra = rng.range(14, 45);
          add(sx0, top, sz0, sx1, top + extra, sz1, "setback", style);
          top += extra;
        }
      }
    }
  }

  // Bridge to Fort Island: deck, steps up from the street, two pylons.
  const bz = -160; // runs along a street line
  const deckY = 9;
  const bx0 = CITY - 30;
  const bx1 = ISLAND.x - ISLAND.r + 18;
  add(bx0, deckY - 1, bz - 9, bx1, deckY, bz + 9, "bridge", 0);
  // Steps (0.5 m risers, walkable) at both ends
  const steps = Math.round(deckY / 0.5);
  for (let k = 0; k < steps; k++) {
    const y = (k + 1) * 0.5;
    add(bx0 - (steps - k) * 1.6, 0, bz - 9, bx0 - (steps - k - 1) * 1.6, y, bz + 9, "step", 0);
    add(bx1 + (steps - k - 1) * 1.6, groundHeight(bx1 + 4, bz), bz - 9, bx1 + (steps - k) * 1.6, Math.max(y, groundHeight(bx1 + 4, bz) + 0.5), bz + 9, "step", 0);
  }
  const pyl = [bx0 + (bx1 - bx0) * 0.28, bx0 + (bx1 - bx0) * 0.72];
  for (const px of pyl) {
    add(px - 3, -8, bz - 13, px + 3, 72, bz - 9.5, "pylon", 0);
    add(px - 3, -8, bz + 9.5, px + 3, 72, bz + 13, "pylon", 0);
    add(px - 3, 66, bz - 13, px + 3, 72, bz + 13, "pylon", 0);
  }
  // Fort on the island: low walls and a keep
  add(ISLAND.x - 18, 2, ISLAND.z - 18, ISLAND.x + 18, 16, ISLAND.z + 18, "wall", 1);
  add(ISLAND.x - 8, 16, ISLAND.z - 8, ISLAND.x + 8, 34, ISLAND.z + 8, "wall", 1);
  // Harbor piers
  for (let k = 0; k < 5; k++) {
    const pz = 60 + k * 70;
    add(CITY + 20, -6, pz - 5, CITY + 95, 1, pz + 5, "pier", 0);
  }

  // Props -------------------------------------------------------------
  const trees: Prop[] = [];
  const lamps: Prop[] = [];
  const cars: (Prop & { color: number })[] = [];
  const prng = new Rng(WORLD.SEED + 7);
  // Park trees (avoid the lake)
  for (let k = 0; k < 420; k++) {
    const x = prng.range(PARK.minX, PARK.maxX);
    const z = prng.range(PARK.minZ, PARK.maxZ);
    const lx = (x - LAKE.x) / (LAKE.rx + 10);
    const lz = (z - LAKE.z) / (LAKE.rz + 10);
    if (lx * lx + lz * lz < 1.25) continue;
    trees.push({ x, z, y: groundHeight(x, z), r: prng.range(0, Math.PI * 2), s: prng.range(0.8, 1.5) });
  }
  // Hill forest
  for (let k = 0; k < 900; k++) {
    const x = prng.range(-HILL_RING_HALF, HILL_RING_HALF);
    const z = prng.range(-HILL_RING_HALF, HILL_RING_HALF);
    if (Math.max(-x, Math.abs(z)) < 520 || x > SEA_X - 20) continue;
    trees.push({ x, z, y: groundHeight(x, z), r: prng.range(0, Math.PI * 2), s: prng.range(0.9, 1.8) });
  }
  // Island trees
  for (let k = 0; k < 40; k++) {
    const a = prng.range(0, Math.PI * 2);
    const r = prng.range(24, ISLAND.r - 6);
    const x = ISLAND.x + Math.cos(a) * r;
    const z = ISLAND.z + Math.sin(a) * r;
    trees.push({ x, z, y: groundHeight(x, z), r: a, s: prng.range(0.8, 1.3) });
  }
  // Street lamps and parked cars along the curbs
  const curb = STREET / 2 + 1;
  for (const s of streets) {
    for (let t = -CITY + 12; t < CITY - 6; t += 26) {
      if (Math.abs(((t + CITY) % BLOCK) - 0) < 12 || Math.abs(((t + CITY) % BLOCK) - BLOCK) < 12) continue;
      for (const side of [-1, 1]) {
        // Along X-running street (z = s) and Z-running street (x = s)
        const a = { x: t, z: s + side * curb };
        const b = { x: s + side * curb, z: t };
        for (const [p, rot] of [
          [a, side > 0 ? Math.PI : 0],
          [b, side > 0 ? -Math.PI / 2 : Math.PI / 2],
        ] as const) {
          if (inPark(p.x, p.z)) continue;
          lamps.push({ x: p.x, z: p.z, y: 0, r: rot, s: 1 });
        }
        if (prng.chance(0.45)) {
          const off = prng.range(5, 18);
          const xr = prng.chance(0.5);
          const cxp = xr ? t + off : s + side * (curb - 2.4);
          const czp = xr ? s + side * (curb - 2.4) : t + off;
          if (!inPark(cxp, czp)) cars.push({ x: cxp, z: czp, y: 0, r: xr ? 0 : Math.PI / 2, s: 1, color: prng.int(0, 7) });
        }
      }
    }
  }

  // Orbital station, 2.4 km up: a square deck with a hub tower, four arms
  // ending in landing platforms and a docked starship (all walkable).
  {
    const S = STATION;
    const T = 3;
    const deck = (x0: number, z0: number, x1: number, z1: number, style: number) => add(S.x + x0, S.y - T, S.z + z0, S.x + x1, S.y, S.z + z1, "station", style);
    deck(-40, -40, 40, 40, 0); // main deck
    add(S.x - 8, S.y, S.z - 8, S.x + 8, S.y + 32, S.z + 8, "station", 1); // hub tower
    deck(40, -4, 110, 4, 2); // east arm
    deck(-110, -4, -40, 4, 2); // west arm
    deck(-4, -110, 4, -40, 2); // north arm
    deck(-4, 40, 4, 110, 2); // south arm
    deck(110, -15, 140, 15, 0); // east platform
    deck(-140, -15, -110, 15, 0); // west platform
    deck(-15, -140, 15, -110, 0); // north platform
    // Docked starship at the end of the south arm
    add(S.x - 20, S.y - 2, S.z + 110, S.x + 20, S.y + 14, S.z + 200, "station", 3); // hull
    add(S.x - 8, S.y + 14, S.z + 130, S.x + 8, S.y + 21, S.z + 160, "station", 3); // bridge
  }

  // Spawn points: street intersections and a few rooftops
  const spawns: { x: number; y: number; z: number }[] = [];
  for (let i = 1; i < streets.length - 1; i += 2) {
    for (let j = 1; j < streets.length - 1; j += 2) {
      const x = streets[i];
      const z = streets[j];
      if (inPark(x, z)) continue;
      spawns.push({ x, y: 0, z });
    }
  }
  for (let k = 0; k < boxes.length && spawns.length < 64; k += 9) {
    const b = boxes[k];
    if (b.kind !== "building" || b.maxY > 90 || b.maxX - b.minX < 12) continue;
    // Only roofs that are not covered by a setback
    const covered = boxes.some((o) => o.minY >= b.maxY - 0.01 && o.minY <= b.maxY + 0.01 && o.minX < b.maxX && o.maxX > b.minX && o.minZ < b.maxZ && o.maxZ > b.minZ);
    if (covered) continue;
    spawns.push({ x: (b.minX + b.maxX) / 2, y: b.maxY, z: (b.minZ + b.maxZ) / 2 });
  }

  // Outer-world landmarks (appended last: existing box ids never change).
  addLandmarkBoxes(add);
  // Districts on their terraces beyond the city square (appended after the landmarks).
  const districts = buildDistricts((x0, y0, z0, x1, y1, z1, kind, style) => {
    add(x0, y0, z0, x1, y1, z1, kind, style);
    return boxes.length - 1;
  }, boxes.length);

  // Ring trees that a road or the river canyon now runs through are dropped
  // (after all random draws, so nothing else in the layout moves).
  const keptTrees = trees.filter((t) => {
    const r = roadAt(t.x, t.z);
    if (r && r.d < ROAD_HALF + 5) return false;
    if (onDistrict(t.x, t.z, 8)) return false;
    return groundHeight(t.x, t.z) > WORLD.WATER_Y + 0.6;
  });
  for (const t of keptTrees) t.y = groundHeight(t.x, t.z);
  for (const t of districts.trees) keptTrees.push({ x: t.x, z: t.z, y: t.y, r: t.r, s: t.s });

  return {
    boxes,
    streets,
    trees: keptTrees,
    lamps,
    cars,
    spawns,
    lake: LAKE,
    island: ISLAND,
    park: PARK,
    apex,
    bridge: { z: bz, x0: bx0, x1: bx1, y: deckY },
    station: { ...STATION },
    pads: launchPads(apex, boxes),
    districts,
  };
}

type AddBox = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, kind: BoxKind, style: number) => void;

/** Colliders for the outer-world landmarks (the client draws the real shapes). */
function addLandmarkBoxes(add: AddBox) {
  const L = LIGHTHOUSE;
  const ly = groundHeight(L.x, L.z);
  const lr = L.r * 0.78; // square collider inside the round tower
  add(L.x - lr, ly - 2, L.z - lr, L.x + lr, ly + L.h, L.z + lr, "solid", 0); // lighthouse tower
  add(L.x - 5.5, ly - 2, L.z - 5.5, L.x + 5.5, ly + 3, L.z + 5.5, "solid", 0); // keeper's plinth
  for (const t of turbineSites()) {
    const y = groundHeight(t.x, t.z);
    add(t.x - 1.6, y - 2, t.z - 1.6, t.x + 1.6, y + 80, t.z + 1.6, "solid", 1); // turbine tower
  }
  const O = OBSERVATORY;
  const oy = groundHeight(O.x, O.z);
  add(O.x - O.r * 0.8, oy - 3, O.z - O.r * 0.8, O.x + O.r * 0.8, oy + 9, O.z + O.r * 0.8, "solid", 2); // drum
  add(O.x - O.r * 0.68, oy + 9, O.z - O.r * 0.68, O.x + O.r * 0.68, oy + 15, O.z + O.r * 0.68, "solid", 2); // dome
}

function launchPads(apex: { x: number; z: number }, boxes: Box[]): LaunchPad[] {
  const S = STATION;
  // Arrive beside the deck's south-west corner, outside the deck and arms, then drift in.
  const arrive = { x: S.x - 60, y: S.y + 30, z: S.z - 30 };
  const nudge = { x: 12, y: 3, z: 6 };
  const apexTop = boxes.filter((b) => Math.abs((b.minX + b.maxX) / 2 - apex.x) < 1 && Math.abs((b.minZ + b.maxZ) / 2 - apex.z) < 1).reduce((m, b) => Math.max(m, b.maxY), 0);
  const parkY = groundHeight(PARK_PAD.x, PARK_PAD.z);
  return [
    { id: 0, x: PARK_PAD.x, y: parkY, z: PARK_PAD.z, r: 4.5, path: [arrive], speed: 260, nudge, label: "ORBIT LAUNCH" },
    { id: 1, x: apex.x, y: apexTop, z: apex.z, r: 4.5, path: [arrive], speed: 240, nudge, label: "ORBIT LAUNCH" },
    // Return pad on the station deck: hop off the deck edge, then dive to the park pad.
    {
      id: 2,
      x: S.x - 30,
      y: S.y,
      z: S.z - 30,
      r: 4,
      path: [
        { x: S.x - 62, y: S.y + 8, z: S.z - 30 },
        { x: PARK_PAD.x - 9, y: parkY + 6, z: PARK_PAD.z },
      ],
      speed: 260,
      nudge: { x: -6, y: 2, z: 0 },
      label: "RETURN TO CITY",
    },
  ];
}

/**
 * The pad a hero at (x, y, z) is on, if any: standing on it, or flying /
 * hovering low over it (flyers do not have to land first).
 */
export function padAt(x: number, y: number, z: number): LaunchPad | null {
  for (const p of getCity().pads) {
    if (y > p.y - 1.2 && y < p.y + PAD_HOVER && Math.hypot(x - p.x, z - p.z) < p.r) return p;
  }
  return null;
}

/** How high above a launch pad a hovering hero still triggers it (m). */
export const PAD_HOVER = 4;

/** Nearest street centre line coordinate to v. */
export function nearestStreet(v: number): number {
  const { CITY, BLOCK } = WORLD;
  return clamp(Math.round((v + CITY) / BLOCK) * BLOCK - CITY, -CITY, CITY);
}
