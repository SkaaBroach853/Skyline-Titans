// Built-up districts outside the city square, on the graded terraces of
// DISTRICT_ZONES (regions.ts). Deterministic (fixed seed), shared by the
// server physics and the client renderer:
//
//   - Northgate: a satellite high-rise cluster continuing the city's street
//     grid north, around the Northgate Arena.
//   - Foundry: warehouses, factory halls with chimneys, a tank farm and silos.
//   - Sunset Port: a quay with gantry cranes, a moored container freighter,
//     piers, transit sheds and a container yard.
//   - Pinewood Heights: houses with pitched roofs and yards on a hillside terrace.
//   - Coast Airfield: runway, taxiway, apron, terminal, hangars, control tower.
//
// Every collidable thing is an axis-aligned box appended AFTER the city and
// landmark boxes, so existing box ids never change. Buildings (kind
// "building") are destructible structures like the city's; containers,
// cranes, tanks, the arena stands and the like are indestructible "solid"
// colliders that the client draws with its own meshes.
import { WORLD } from "../constants";
import { Rng, smoothstep } from "../math";
import { DISTRICT_ZONES } from "./regions";

export type DistrictBoxKind = "building" | "setback" | "solid" | "pier" | "step";
/** Appends a collision box and returns its id. */
export type AddDistrictBox = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, kind: DistrictBoxKind, style: number) => number;

/** Facade styles for district buildings (the city uses 0..6). */
export const DSTYLE = { HOUSE: 16, SHED: 17 } as const;

/** Paved surface kinds (the client's district ground shader). */
export const PAVE = {
  STREET: 0,
  WALK: 1,
  PARKING: 2,
  RUNWAY: 3,
  TAXI: 4,
  PITCH: 5,
  APRON: 6,
  LANE: 7,
  CROSS: 8,
  YARD: 9,
} as const;

export interface Pave {
  k: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  y: number;
  /** 0: runs along X, 1: runs along Z (orients markings). */
  along: 0 | 1;
}

/** Vertical cylinder: 0 chimney, 1 tank, 2 silo. */
export interface Cyl {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  kind: 0 | 1 | 2;
}

/** A 40 ft container standing at (x, y, z) (centre of its base). */
export interface Container {
  x: number;
  y: number;
  z: number;
  along: 0 | 1;
  color: number;
}

export interface Crane {
  x: number;
  y: number;
  /** Leg rows: land side and water side (z). */
  zLand: number;
  zWater: number;
  /** Boom tip (z) over the water and back-reach (z) over the land. */
  zTip: number;
  zBack: number;
  h: number;
}

export interface House {
  box: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /** Eave height (top of the walls). */
  y: number;
  /** Ridge direction: 0 along X, 1 along Z. */
  ridge: 0 | 1;
  roof: number;
}

export interface Arena {
  x: number;
  y: number;
  z: number;
  /** Pitch half extents. */
  px: number;
  pz: number;
  /** Inner edge of the stands (half extents) and stand depth. */
  ix: number;
  iz: number;
  depth: number;
  /** Tier heights (front to back) and the roof canopy height. */
  tiers: number[];
  roofY: number;
}

export interface Ship {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  deck: number;
  keel: number;
  /** Bridge superstructure (stern). */
  bx0: number;
  bx1: number;
  bTop: number;
}

export interface Airliner {
  x: number;
  y: number;
  z: number;
  /** Nose direction: +1 = +X, -1 = -X. */
  dir: number;
  scale: number;
}

export interface DistrictLayout {
  pave: Pave[];
  cyls: Cyl[];
  containers: Container[];
  cranes: Crane[];
  houses: House[];
  arena: Arena;
  ship: Ship;
  tower: { x: number; y: number; z: number; h: number };
  planes: Airliner[];
  /** Floodlight / mast tops (x, y, z) for aviation and stadium lights. */
  masts: { x: number; y: number; z: number; h: number }[];
  trees: { x: number; y: number; z: number; r: number; s: number }[];
  /** First box id that belongs to the districts. */
  firstBox: number;
}

const STREET_HALF = WORLD.STREET / 2;
const WALK = WORLD.SIDEWALK;
const EDGE = STREET_HALF + WALK; // street centre -> lot edge

/**
 * Build every district: appends their boxes through `add` and returns what
 * the client needs to draw the non-box parts.
 */
export function buildDistricts(add: AddDistrictBox, firstBox: number): DistrictLayout {
  const rng = new Rng(WORLD.SEED + 5150);
  const L: DistrictLayout = {
    pave: [],
    cyls: [],
    containers: [],
    cranes: [],
    houses: [],
    arena: null as unknown as Arena,
    ship: null as unknown as Ship,
    tower: { x: 0, y: 0, z: 0, h: 0 },
    planes: [],
    masts: [],
    trees: [],
    firstBox,
  };
  const pave = (k: number, x0: number, z0: number, x1: number, z1: number, y: number, along: 0 | 1 = 0) => {
    L.pave.push({ k, x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), z1: Math.max(z0, z1), y, along });
  };
  const bld = (x0: number, z0: number, x1: number, z1: number, y0: number, h: number, style: number, setbacks = true) => {
    const id = add(x0, y0, z0, x1, y0 + h, z1, "building", style);
    let top = y0 + h;
    let sx0 = x0, sz0 = z0, sx1 = x1, sz1 = z1;
    for (let k = 0; setbacks && k < 2 && top - y0 > 55 && rng.chance(0.6); k++) {
      const s = rng.range(3, 7);
      sx0 += s;
      sz0 += s;
      sx1 -= s;
      sz1 -= s;
      if (sx1 - sx0 < 8 || sz1 - sz0 < 8) break;
      const extra = rng.range(14, 40);
      add(sx0, top, sz0, sx1, top + extra, sz1, "setback", style);
      top += extra;
    }
    return id;
  };
  /** Collider for a vertical cylinder (square inscribed-ish) and its draw record. */
  const cyl = (x: number, y: number, z: number, r: number, h: number, kind: 0 | 1 | 2) => {
    const q = r * 0.82;
    add(x - q, y - 0.5, z - q, x + q, y + h, z + q, "solid", 0);
    L.cyls.push({ x, y, z, r, h, kind });
  };
  const tree = (x: number, y: number, z: number, s = 1) => L.trees.push({ x, y, z, r: rng.range(0, Math.PI * 2), s: s * rng.range(0.8, 1.25) });

  /** Street grid pavement: streets, intersections and sidewalks around blocks. */
  const grid = (y: number, xs: number[], zs: number[], xSpan: [number, number], zSpan: [number, number], skipX: (sx: number, z0: number, z1: number) => boolean, skipZ: (sz: number, x0: number, x1: number) => boolean) => {
    // N-S streets, split at every E-W street.
    for (const sx of xs) {
      const cuts = [zSpan[0], ...zs.filter((z) => z > zSpan[0] && z < zSpan[1]).sort((p, q) => p - q), zSpan[1]];
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i] + (i > 0 ? STREET_HALF : 0);
        const b = cuts[i + 1] - (i < cuts.length - 2 ? STREET_HALF : 0);
        if (b - a < 0.5 || skipX(sx, a, b)) continue;
        pave(PAVE.STREET, sx - STREET_HALF, a, sx + STREET_HALF, b, y, 1);
      }
    }
    for (const sz of zs) {
      const cuts = [xSpan[0], ...xs.filter((x) => x > xSpan[0] && x < xSpan[1]).sort((p, q) => p - q), xSpan[1]];
      for (let i = 0; i < cuts.length - 1; i++) {
        const a = cuts[i] + (i > 0 ? STREET_HALF : 0);
        const b = cuts[i + 1] - (i < cuts.length - 2 ? STREET_HALF : 0);
        if (b - a < 0.5 || skipZ(sz, a, b)) continue;
        pave(PAVE.STREET, a, sz - STREET_HALF, b, sz + STREET_HALF, y, 0);
      }
      for (const sx of xs) {
        if (sx <= xSpan[0] || sx >= xSpan[1] || skipX(sx, sz - 1, sz + 1)) continue;
        pave(PAVE.CROSS, sx - STREET_HALF, sz - STREET_HALF, sx + STREET_HALF, sz + STREET_HALF, y);
      }
    }
  };
  /** Sidewalk ring around a block interior (x0..x1, z0..z1 = lot area). */
  const walkRing = (x0: number, z0: number, x1: number, z1: number, y: number, fill: number | null) => {
    if (fill !== null) {
      pave(fill, x0 - WALK, z0 - WALK, x1 + WALK, z1 + WALK, y);
      return;
    }
    pave(PAVE.WALK, x0 - WALK, z0 - WALK, x1 + WALK, z0, y, 0);
    pave(PAVE.WALK, x0 - WALK, z1, x1 + WALK, z1 + WALK, y, 0);
    pave(PAVE.WALK, x0 - WALK, z0, x0, z1, y, 1);
    pave(PAVE.WALK, x1, z0, x1 + WALK, z1, y, 1);
  };

  // ================================================================ Northgate
  {
    const Z = DISTRICT_ZONES[0];
    const y = Z.y;
    const xs = [-400, -320, -240, -160, -80, 0, 80];
    const zs = [560, 640, 720];
    const arena = { x0: -400, x1: -240, z0: 560, z1: 720 };
    const inArena = (x: number, z: number) => x > arena.x0 + 1 && x < arena.x1 - 1 && z > arena.z0 + 1 && z < arena.z1 - 1;
    grid(
      y,
      xs,
      zs,
      [-400 - STREET_HALF, 80 + STREET_HALF],
      [500, 720 + STREET_HALF],
      (sx, a, b) => inArena(sx, (a + b) / 2),
      (sz, a, b) => inArena((a + b) / 2, sz),
    );
    // Arena plaza and the arena itself.
    pave(PAVE.WALK, arena.x0 + STREET_HALF, arena.z0 + STREET_HALF, arena.x1 - STREET_HALF, arena.z1 - STREET_HALF, y);
    const ax = (arena.x0 + arena.x1) / 2;
    const az = (arena.z0 + arena.z1) / 2;
    const A: Arena = { x: ax, y, z: az, px: 40, pz: 26, ix: 46, iz: 32, depth: 18, tiers: [4, 9, 14], roofY: 23 };
    L.arena = A;
    pave(PAVE.PITCH, ax - A.ix, az - A.iz, ax + A.ix, az + A.iz, y);
    const tierW = A.depth / A.tiers.length;
    for (let t = 0; t < A.tiers.length; t++) {
      const i0 = t * tierW;
      const i1 = (t + 1) * tierW;
      const ox = A.ix + A.depth;
      // Long stands (north/south) span the full width, ends fit between them.
      add(ax - ox, y, az + A.iz + i0, ax + ox, y + A.tiers[t], az + A.iz + i1, "solid", 3);
      add(ax - ox, y, az - A.iz - i1, ax + ox, y + A.tiers[t], az - A.iz - i0, "solid", 3);
      add(ax + A.ix + i0, y, az - A.iz, ax + A.ix + i1, y + A.tiers[t], az + A.iz, "solid", 3);
      add(ax - A.ix - i1, y, az - A.iz, ax - A.ix - i0, y + A.tiers[t], az + A.iz, "solid", 3);
    }
    // Roof canopies over the stands (walkable).
    {
      const ox = A.ix + A.depth;
      const oz = A.iz + A.depth;
      const r0 = A.roofY;
      const r1 = A.roofY + 1.2;
      add(ax - ox, r0, az + A.iz + 2, ax + ox, r1, az + oz, "solid", 3);
      add(ax - ox, r0, az - oz, ax + ox, r1, az - A.iz - 2, "solid", 3);
      add(ax + A.ix + 2, r0, az - A.iz + 2, ax + ox, r1, az + A.iz - 2, "solid", 3);
      add(ax - ox, r0, az - A.iz + 2, ax - A.ix - 2, r1, az + A.iz - 2, "solid", 3);
      // Floodlight masts at the corners.
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const mx = ax + sx * (ox + 3);
        const mz = az + sz * (oz + 3);
        add(mx - 0.8, y, mz - 0.8, mx + 0.8, y + 42, mz + 0.8, "solid", 0);
        L.masts.push({ x: mx, y, z: mz, h: 42 });
      }
    }
    // Towers: tallest toward the cluster centre near Falls Road.
    const cx = 20;
    const cz = 615;
    const rows: [number, number][] = [
      [500 + 5, 560 - EDGE],
      [560 + EDGE, 640 - EDGE],
      [640 + EDGE, 720 - EDGE],
    ];
    const styles = [0, 1, 3, 4, 0, 1, 4];
    for (let i = 0; i < xs.length - 1; i++) {
      for (let j = 0; j < rows.length; j++) {
        const x0 = xs[i] + EDGE;
        const x1 = xs[i + 1] - EDGE;
        const [z0, z1] = rows[j];
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        if (inArena(mx, mz)) continue;
        walkRing(x0, z0, x1, z1, y, PAVE.WALK);
        const d = Math.hypot(mx - cx, mz - cz);
        const core = Math.pow(1 - smoothstep(0, 420, d), 1.3);
        const hMax = 26 + 150 * core;
        const pattern = rng.next();
        const lots: [number, number, number, number][] = [];
        const midX = mx + rng.range(-5, 5);
        if (pattern < 0.3 || z1 - z0 < 46) lots.push([x0, z0, midX - 2, z1], [midX + 2, z0, x1, z1]);
        else if (pattern < 0.55) lots.push([x0, z0, x1, z1]);
        else {
          const midZ = mz + rng.range(-5, 5);
          lots.push([x0, z0, midX - 2, midZ - 2], [midX + 2, z0, x1, midZ - 2], [x0, midZ + 2, midX - 2, z1], [midX + 2, midZ + 2, x1, z1]);
        }
        for (const [a0, b0, a1, b1] of lots) {
          if (lots.length > 2 && rng.chance(0.15)) continue;
          const inset = rng.range(0.5, 3);
          const h = Math.max(12, rng.range(0.4, 1) * hMax);
          bld(a0 + inset, b0 + inset, a1 - inset, b1 - inset, y, h, styles[rng.int(0, styles.length - 1)]);
        }
        // Street trees along the long sides.
        for (let t = x0 + 6; t < x1 - 4; t += 13) {
          tree(t, y, z0 - WALK * 0.5, 0.9);
          tree(t, y, z1 + WALK * 0.5, 0.9);
        }
      }
    }
  }

  // ================================================================ Foundry
  {
    const Z = DISTRICT_ZONES[1];
    const y = Z.y;
    const xs = [-400, -240, -80, 80];
    const zs = [-620, -720];
    grid(y, xs, zs, [-400 - STREET_HALF, 200], [-720 - STREET_HALF, -500], () => false, () => false);
    const cols: [number, number][] = [
      [-400 + EDGE, -240 - EDGE],
      [-240 + EDGE, -80 - EDGE],
      [-80 + EDGE, 80 - EDGE],
      [80 + EDGE, 188],
    ];
    const rows: [number, number][] = [
      [-620 + EDGE, -505],
      [-720 + EDGE, -620 - EDGE],
    ];
    const plan = [
      ["tanks", "warehouses", "factory", "depot"],
      ["silos", "distribution", "works", "truckyard"],
    ];
    const shedStyle = () => DSTYLE.SHED;
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < cols.length; c++) {
        const [x0, x1] = cols[c];
        const [z0, z1] = rows[r];
        walkRing(x0, z0, x1, z1, y, null);
        const w = x1 - x0;
        const d = z1 - z0;
        const mx = (x0 + x1) / 2;
        const mz = (z0 + z1) / 2;
        switch (plan[r][c]) {
          case "tanks": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            const nx = 3;
            const nz = 2;
            for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
              const tx = x0 + ((i + 0.5) / nx) * w;
              const tz = z0 + ((k + 0.5) / nz) * d;
              cyl(tx, y, tz, rng.range(9, 12.5), rng.range(11, 16), 1);
            }
            break;
          }
          case "warehouses": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            bld(x0 + 4, z0 + 8, mx - 4, z1 - 10, y, rng.range(11, 15), shedStyle(), false);
            bld(mx + 4, z0 + 8, x1 - 4, z1 - 10, y, rng.range(10, 14), shedStyle(), false);
            break;
          }
          case "factory": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            bld(x0 + 4, z0 + 6, x1 - 34, z1 - 6, y, 18, shedStyle(), false);
            bld(x1 - 28, z1 - 26, x1 - 4, z1 - 4, y, 16, 3, false);
            cyl(x1 - 16, y, z0 + 16, 2.6, 52, 0);
            cyl(x1 - 16, y, z0 + 34, 2.2, 44, 0);
            break;
          }
          case "depot": {
            pave(PAVE.PARKING, x0, z0, x1, mz - 6, y);
            pave(PAVE.YARD, x0, mz - 6, x1, z1, y);
            bld(x0 + 4, mz, x1 - 4, z1 - 4, y, 12, shedStyle(), false);
            break;
          }
          case "silos": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            for (let i = 0; i < 5; i++) cyl(x0 + 12 + i * 10.5, y, z0 + 14, 4.6, 30, 2);
            bld(x0 + 66, z0 + 4, x1 - 4, z1 - 4, y, 13, shedStyle(), false);
            break;
          }
          case "distribution": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            bld(x0 + 6, z0 + 14, x1 - 6, z1 - 6, y, 13, shedStyle(), false);
            break;
          }
          case "works": {
            pave(PAVE.YARD, x0, z0, x1, z1, y);
            bld(x0 + 4, z0 + 4, mx + 14, z1 - 4, y, 20, shedStyle(), false);
            cyl(mx + 30, y, mz, 3, 60, 0);
            bld(mx + 40, z0 + 6, x1 - 4, z0 + 30, y, 10, 2, false);
            break;
          }
          default: {
            pave(PAVE.PARKING, x0, z0, x1, z1, y);
            bld(x1 - 22, z0 + 4, x1 - 4, z0 + 18, y, 7, 3, false);
          }
        }
      }
    }
  }

  // ================================================================ Sunset Port
  {
    const Z = DISTRICT_ZONES[2];
    const y = Z.y;
    // Apron (the shore runs along z = -510 from x = 505 to 760), and the
    // city's harbour street x = 480 continued south into the port.
    pave(PAVE.APRON, Z.x0 + 2, Z.z0 + 2, Z.x1 - 4, -510, y);
    pave(PAVE.STREET, 480 - STREET_HALF, -510, 480 + STREET_HALF, -500, y, 1);
    // Quay wall along the shore (its face stands in deep enough water).
    add(506, -7, -512, 760, y, -497, "step", 0);
    pave(PAVE.APRON, 506, -510, 760, -497, y);
    // Two piers.
    for (const px of [541, 601]) add(px - 6, -6, -497, px + 6, y, -425, "pier", 0);
    // Moored freighter alongside the east quay.
    const S: Ship = { x0: 652, x1: 772, z0: -495, z1: -476, deck: 6, keel: -5, bx0: 752, bx1: 766, bTop: 21 };
    L.ship = S;
    add(S.x0, S.keel, S.z0, S.x1, S.deck, S.z1, "solid", 0);
    add(S.bx0, S.deck, S.z0 + 1.5, S.bx1, S.bTop, S.z1 - 1.5, "solid", 0);
    // Deck cargo: 6 rows x 7 bays, three high (one collider).
    {
      const n = 7;
      const x0 = 662;
      const rowsZ = 6;
      const zc = (S.z0 + S.z1) / 2;
      for (let b = 0; b < n; b++) for (let r = 0; r < rowsZ; r++) for (let t = 0; t < 3; t++) {
        L.containers.push({ x: x0 + 6.1 + b * 12.7, y: S.deck + t * 2.6, z: zc + (r - (rowsZ - 1) / 2) * 2.55, along: 0, color: rng.int(0, 7) });
      }
      add(x0, S.deck, zc - 7.7, x0 + n * 12.7, S.deck + 7.8, zc + 7.7, "solid", 0);
    }
    // Gantry cranes on rails behind the quay edge.
    for (const cx of [676, 712, 748]) {
      const C: Crane = { x: cx, y, zLand: -524, zWater: -500, zTip: -452, zBack: -536, h: 44 };
      L.cranes.push(C);
      for (const lz of [C.zLand, C.zWater]) for (const sx of [-8, 8]) add(cx + sx - 0.9, y, lz - 0.9, cx + sx + 0.9, y + C.h - 2, lz + 0.9, "solid", 0);
      add(cx - 9, y + C.h - 2, C.zBack, cx + 9, y + C.h + 1.5, C.zTip, "solid", 0);
      L.masts.push({ x: cx, y: y + C.h + 1.5, z: C.zTip + 1, h: 0 });
    }
    // Container yard: three blocks of six rows, stacks one to four high.
    const colors = () => rng.int(0, 7);
    for (let blk = 0; blk < 3; blk++) {
      const zTop = -548 - blk * 26;
      for (let c = 0; c < 9; c++) {
        const x = 646 + c * 15 + 6.1;
        for (let half = 0; half < 2; half++) {
          const hgt = rng.int(1, 4);
          const zA = zTop - half * 3 * 2.74;
          for (let r = 0; r < 3; r++) {
            const z = zA - r * 2.74 - 1.22;
            for (let t = 0; t < hgt; t++) L.containers.push({ x, y: y + t * 2.6, z, along: 0, color: colors() });
          }
          add(x - 6.1, y, zA - 3 * 2.74 + 0.3, x + 6.1, y + hgt * 2.6, zA, "solid", 0);
        }
      }
    }
    // Transit sheds, port office and the truck park on the west side.
    bld(522, -578, 584, -546, y, 14, DSTYLE.SHED, false);
    bld(594, -592, 632, -546, y, 12, DSTYLE.SHED, false);
    bld(522, -646, 552, -612, y, 19, 3, false);
    pave(PAVE.PARKING, 562, -650, 632, -604, y);
    // Light masts over the yard.
    for (const [mx, mz] of [[640, -560], [640, -620], [786, -600]] as const) {
      add(mx - 0.6, y, mz - 0.6, mx + 0.6, y + 30, mz + 0.6, "solid", 0);
      L.masts.push({ x: mx, y, z: mz, h: 30 });
    }
  }

  // ================================================================ Pinewood Heights
  {
    const Z = DISTRICT_ZONES[3];
    const y = Z.y;
    const LANE_HALF = 4;
    const lanesZ = [-162, -252, -342, -432];
    const lanesX = [-660, -764, -868];
    for (const lz of lanesZ) pave(PAVE.LANE, -868 - LANE_HALF, lz - LANE_HALF, -660 + LANE_HALF, lz + LANE_HALF, y, 0);
    for (const lx of lanesX) {
      const zTop = lx === -764 ? Z.z1 : lanesZ[0];
      for (let i = 0; i < lanesZ.length; i++) {
        const a = i === 0 ? zTop : lanesZ[i - 1] - LANE_HALF;
        const b = lanesZ[i] + LANE_HALF;
        if (a - b > 0.5) pave(PAVE.LANE, lx - LANE_HALF, b, lx + LANE_HALF, a, y, 1);
      }
    }
    const roofCols = 6;
    for (const lz of lanesZ) {
      for (const side of [1, -1]) {
        for (let x = -858; x < -664; x += 19.5) {
          if (lanesX.some((lx) => Math.abs(x - lx) < 13)) continue;
          // The park block between the middle lanes.
          if (x > -764 && ((lz === -252 && side < 0) || (lz === -342 && side > 0))) continue;
          if (rng.chance(0.08)) continue;
          const w = rng.range(9, 12.5);
          const dd = rng.range(8, 10.5);
          const front = lz + side * (LANE_HALF + 6.5);
          const zA = front;
          const zB = front + side * dd;
          const hx0 = x - w / 2;
          const hx1 = x + w / 2;
          const storeys = rng.chance(0.6) ? 2 : 1;
          const eave = y + (storeys === 2 ? 6 : 3.4);
          const id = add(hx0, y, Math.min(zA, zB), hx1, eave, Math.max(zA, zB), "building", DSTYLE.HOUSE);
          L.houses.push({ box: id, x0: hx0, z0: Math.min(zA, zB), x1: hx1, z1: Math.max(zA, zB), y: eave, ridge: rng.chance(0.75) ? 0 : 1, roof: rng.int(0, roofCols - 1) });
          // Driveway to the lane and a yard tree or two behind.
          const dx = x + (rng.chance(0.5) ? w / 2 - 2.2 : -w / 2 + 2.2);
          pave(PAVE.YARD, dx - 1.6, lz + side * LANE_HALF, dx + 1.6, front, y, 1);
          const back = front + side * (dd + rng.range(4, 9));
          tree(x + rng.range(-4, 4), y, back, 0.85);
          if (rng.chance(0.4)) tree(x + rng.range(-6, 6), y, front - side * 2.5, 0.7);
        }
      }
    }
    // A small park in the middle of the terrace.
    pave(PAVE.WALK, -712, -310, -704, -284, y, 1);
    pave(PAVE.WALK, -752, -301, -672, -293, y, 0);
    for (let i = 0; i < 14; i++) tree(rng.range(-752, -670), y, rng.range(-334, -260), 1.1);
  }

  // ================================================================ Coast Airfield
  {
    const Z = DISTRICT_ZONES[4];
    const y = Z.y;
    pave(PAVE.RUNWAY, 842, -1015, 1318, -985, y, 0);
    pave(PAVE.TAXI, 852, -967, 1308, -955, y, 0);
    for (const tx of [872, 1090, 1288]) pave(PAVE.TAXI, tx - 6, -985, tx + 6, -967, y, 1);
    pave(PAVE.APRON, 860, -955, 1262, -914, y, 0);
    pave(PAVE.PARKING, 1036, -892, 1164, -862, y, 0);
    pave(PAVE.APRON, 860, -914, 1020, -872, y, 0);
    // Terminal (glass).
    bld(1040, -912, 1160, -894, y, 12, 0, false);
    // Hangars facing the apron.
    for (const hx of [868, 920, 972]) bld(hx, -912, hx + 44, -874, y, 15, DSTYLE.SHED, false);
    // Control tower.
    {
      const tx = 1192;
      const tz = -902;
      add(tx - 2.6, y, tz - 2.6, tx + 2.6, y + 30, tz + 2.6, "solid", 0);
      add(tx - 4.8, y + 30, tz - 4.8, tx + 4.8, y + 36.5, tz + 4.8, "solid", 0);
      L.tower = { x: tx, y, z: tz, h: 30 };
      L.masts.push({ x: tx, y: y + 38.5, z: tz, h: 0 });
    }
    // Parked airliners on the apron (fuselage colliders).
    for (const [px, pz, dir, sc] of [[1074, -934, 1, 1], [1136, -934, 1, 1], [940, -936, -1, 0.55]] as const) {
      L.planes.push({ x: px, y, z: pz, dir, scale: sc });
      const len = 38 * sc;
      add(px - len / 2, y + 2.2 * sc, pz - 2.1 * sc, px + len / 2, y + 6.4 * sc, pz + 2.1 * sc, "solid", 0);
    }
  }

  return L;
}

/** True when (x, z) is on a district terrace (with `pad` metres around it). */
export function onDistrict(x: number, z: number, pad = 0): boolean {
  for (const d of DISTRICT_ZONES) if (x >= d.x0 - pad && x <= d.x1 + pad && z >= d.z0 - pad && z <= d.z1 + pad) return true;
  return false;
}
