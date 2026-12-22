// Collision queries against the city: a uniform spatial grid of axis-aligned
// boxes plus the terrain height function. Used for character movement,
// projectiles, line of sight, line-swing anchors and the third-person camera.
import { PHYS, WORLD } from "../constants";
import { clamp } from "../math";
import { getCity, groundHeight, type Box } from "./city";

const CELL = 32;
const DIM = Math.ceil((WORLD.HALF * 2 + 64) / CELL);
const ORIGIN = -WORLD.HALF - 32;

export interface RayHit {
  dist: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  /** Box id, or -1 for terrain. */
  box: number;
}

export interface MoveContacts {
  ground: boolean;
  ceiling: boolean;
  /** Horizontal wall contact normal (0,0 if none). */
  wallNX: number;
  wallNZ: number;
  /** Top of the wall that was hit (for ledge pop-up). */
  wallTop: number;
}

export interface BodyLike {
  x: number;
  y: number;
  z: number;
}

export class CollisionWorld {
  readonly boxes: Box[];
  private grid: number[][] = [];
  private stamp: Uint32Array;
  private stampId = 1;

  /** Each world owns copies of the city boxes (structures can collapse per match). */
  constructor() {
    this.boxes = getCity().boxes.map((b) => ({ ...b }));
    this.stamp = new Uint32Array(this.boxes.length);
    for (let i = 0; i < DIM * DIM; i++) this.grid.push([]);
    for (const b of this.boxes) {
      const c0 = this.cellOf(b.minX);
      const c1 = this.cellOf(b.maxX);
      const r0 = this.cellOf(b.minZ);
      const r1 = this.cellOf(b.maxZ);
      for (let c = c0; c <= c1; c++) for (let r = r0; r <= r1; r++) this.grid[r * DIM + c].push(b.id);
    }
  }

  /** Restore every box to the pristine city layout (undo collapses). */
  reset() {
    const src = getCity().boxes;
    for (let i = 0; i < src.length; i++) Object.assign(this.boxes[i], src[i]);
  }

  private cellOf(v: number) {
    return clamp(Math.floor((v - ORIGIN) / CELL), 0, DIM - 1);
  }

  ground(x: number, z: number) {
    return groundHeight(x, z);
  }

  /** Invoke fn for each box whose XZ footprint may overlap the rectangle. */
  private forBoxes(minX: number, minZ: number, maxX: number, maxZ: number, fn: (b: Box) => boolean | void) {
    const id = ++this.stampId;
    if (id === 0xffffffff) {
      this.stamp.fill(0);
      this.stampId = 1;
    }
    const c0 = this.cellOf(minX);
    const c1 = this.cellOf(maxX);
    const r0 = this.cellOf(minZ);
    const r1 = this.cellOf(maxZ);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        for (const bi of this.grid[r * DIM + c]) {
          if (this.stamp[bi] === this.stampId) continue;
          this.stamp[bi] = this.stampId;
          if (fn(this.boxes[bi]) === true) return;
        }
      }
    }
  }

  /** First box overlapping a body volume, or null. */
  overlap(x: number, y: number, z: number, r: number, h: number): Box | null {
    let hit: Box | null = null;
    this.forBoxes(x - r, z - r, x + r, z + r, (b) => {
      if (x + r > b.minX && x - r < b.maxX && z + r > b.minZ && z - r < b.maxZ && y + h > b.minY && y < b.maxY) {
        hit = b;
        return true;
      }
    });
    return hit;
  }

  /** Highest walkable surface (box top or terrain) at x,z at or below y+step. */
  surfaceBelow(x: number, z: number, y: number, r = 0): number {
    let best = groundHeight(x, z);
    this.forBoxes(x - r, z - r, x + r, z + r, (b) => {
      if (x + r > b.minX && x - r < b.maxX && z + r > b.minZ && z - r < b.maxZ && b.maxY <= y + PHYS.STEP + 0.01 && b.maxY > best) best = b.maxY;
    });
    return best;
  }

  /**
   * Move a vertical box-shaped body by (dx,dy,dz), resolving collisions one
   * axis at a time. Large moves are split so fast heroes cannot tunnel.
   */
  move(b: BodyLike, r: number, h: number, dx: number, dy: number, dz: number, wasGround: boolean, out: MoveContacts): MoveContacts {
    out.ground = false;
    out.ceiling = false;
    out.wallNX = 0;
    out.wallNZ = 0;
    out.wallTop = 0;
    const maxStep = Math.max(0.2, r * 0.9);
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / maxStep));
    for (let i = 0; i < n; i++) {
      this.moveY(b, r, h, dy / n, out);
      this.moveH(b, r, h, dx / n, 0, wasGround || out.ground, out);
      this.moveH(b, r, h, 0, dz / n, wasGround || out.ground, out);
    }
    // Terrain
    const g = groundHeight(b.x, b.z);
    if (b.y <= g + 0.001) {
      if (b.y < g) b.y = g;
      out.ground = true;
    }
    // World bounds
    const lim = WORLD.HALF - r;
    b.x = clamp(b.x, -lim, lim);
    b.z = clamp(b.z, -lim, lim);
    if (b.y > WORLD.CEILING) {
      b.y = WORLD.CEILING;
      out.ceiling = true;
    }
    return out;
  }

  private moveY(b: BodyLike, r: number, h: number, dy: number, out: MoveContacts) {
    if (dy === 0) {
      // Still report standing on a box top.
      this.forBoxes(b.x - r, b.z - r, b.x + r, b.z + r, (bx) => {
        if (b.x + r > bx.minX && b.x - r < bx.maxX && b.z + r > bx.minZ && b.z - r < bx.maxZ && Math.abs(b.y - bx.maxY) < 0.02) out.ground = true;
      });
      return;
    }
    b.y += dy;
    this.forBoxes(b.x - r, b.z - r, b.x + r, b.z + r, (bx) => {
      if (!(b.x + r > bx.minX && b.x - r < bx.maxX && b.z + r > bx.minZ && b.z - r < bx.maxZ && b.y + h > bx.minY && b.y < bx.maxY)) return;
      if (dy < 0) {
        b.y = bx.maxY;
        out.ground = true;
      } else {
        b.y = bx.minY - h - 0.001;
        out.ceiling = true;
      }
    });
  }

  private moveH(b: BodyLike, r: number, h: number, dx: number, dz: number, canStep: boolean, out: MoveContacts) {
    if (dx === 0 && dz === 0) return;
    b.x += dx;
    b.z += dz;
    this.forBoxes(b.x - r, b.z - r, b.x + r, b.z + r, (bx) => {
      if (!(b.x + r > bx.minX && b.x - r < bx.maxX && b.z + r > bx.minZ && b.z - r < bx.maxZ && b.y + h > bx.minY && b.y < bx.maxY)) return;
      // Step up onto low ledges (kerbs, stairs) when walking.
      if (canStep && bx.maxY - b.y <= PHYS.STEP && !this.overlap(b.x, bx.maxY + 0.001, b.z, r, h)) {
        b.y = bx.maxY;
        out.ground = true;
        return;
      }
      if (dx > 0) {
        b.x = bx.minX - r - 0.001;
        out.wallNX = -1;
      } else if (dx < 0) {
        b.x = bx.maxX + r + 0.001;
        out.wallNX = 1;
      } else if (dz > 0) {
        b.z = bx.minZ - r - 0.001;
        out.wallNZ = -1;
      } else {
        b.z = bx.maxZ + r + 0.001;
        out.wallNZ = 1;
      }
      out.wallTop = Math.max(out.wallTop, bx.maxY);
    });
  }

  /** Is there a wall touching the body on the side facing (nx,nz)? */
  wallAhead(x: number, y: number, z: number, r: number, h: number, dirX: number, dirZ: number, reach = 0.25): Box | null {
    return this.overlap(x + dirX * reach, y + 0.05, z + dirZ * reach, r, Math.max(0.2, h - 0.1));
  }

  /**
   * Ray against boxes and terrain. Returns the first hit within maxDist.
   * Direction must be normalised.
   */
  raycast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, maxDist: number): RayHit | null {
    let best: RayHit | null = null;
    let bestT = maxDist;
    // Walk the grid cells the ray crosses (coarse: bounding rectangle of
    // short segments keeps it simple and fast enough for our ray lengths).
    const segLen = CELL * 2;
    const segs = Math.max(1, Math.ceil(maxDist / segLen));
    for (let s = 0; s < segs && !best; s++) {
      const t0 = (s / segs) * maxDist;
      const t1 = ((s + 1) / segs) * maxDist;
      const ax = ox + dx * t0;
      const az = oz + dz * t0;
      const bx = ox + dx * t1;
      const bz = oz + dz * t1;
      this.forBoxes(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz), (b) => {
        const hit = rayBox(ox, oy, oz, dx, dy, dz, b);
        if (hit && hit.t < bestT && hit.t >= 0) {
          bestT = hit.t;
          best = { dist: hit.t, x: ox + dx * hit.t, y: oy + dy * hit.t, z: oz + dz * hit.t, nx: hit.nx, ny: hit.ny, nz: hit.nz, box: b.id };
        }
      });
    }
    // Terrain: march then refine.
    const step = 1.5;
    let prevT = 0;
    if (oy - groundHeight(ox, oz) < 0) return { dist: 0, x: ox, y: oy, z: oz, nx: 0, ny: 1, nz: 0, box: -1 };
    for (let t = step; t <= bestT + step; t += step) {
      const tt = Math.min(t, bestT);
      const x = ox + dx * tt;
      const y = oy + dy * tt;
      const z = oz + dz * tt;
      const above = y - groundHeight(x, z);
      if (above < 0) {
        // Bisection refine
        let a = prevT;
        let c = tt;
        for (let k = 0; k < 8; k++) {
          const m = (a + c) / 2;
          if (oy + dy * m - groundHeight(ox + dx * m, oz + dz * m) < 0) c = m;
          else a = m;
        }
        if (c < bestT) {
          const hx = ox + dx * c;
          const hz = oz + dz * c;
          const e = 0.5;
          const gx = groundHeight(hx + e, hz) - groundHeight(hx - e, hz);
          const gz = groundHeight(hx, hz + e) - groundHeight(hx, hz - e);
          const nl = Math.hypot(gx, 2 * e, gz);
          best = { dist: c, x: hx, y: oy + dy * c, z: hz, nx: -gx / nl, ny: (2 * e) / nl, nz: -gz / nl, box: -1 };
        }
        break;
      }
      prevT = tt;
      if (tt >= bestT) break;
    }
    return best;
  }

  /** True when the straight segment a→b is blocked by a box or terrain. */
  segmentBlocked(a: BodyLike, b: BodyLike): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-6) return false;
    const hit = this.raycast(a.x, a.y, a.z, dx / l, dy / l, dz / l, l);
    return !!hit && hit.dist < l - 0.05;
  }

  /** A safe standing height at x,z (top of whatever is there). */
  spawnHeight(x: number, z: number): number {
    return this.surfaceBelow(x, z, 10000, 0.5);
  }
}

function rayBox(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, b: Box): { t: number; nx: number; ny: number; nz: number } | null {
  let tmin = -Infinity;
  let tmax = Infinity;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const axes: [number, number, number, number, 0 | 1 | 2][] = [
    [ox, dx, b.minX, b.maxX, 0],
    [oy, dy, b.minY, b.maxY, 1],
    [oz, dz, b.minZ, b.maxZ, 2],
  ];
  for (const [o, d, mn, mx, ax] of axes) {
    if (Math.abs(d) < 1e-9) {
      if (o < mn || o > mx) return null;
      continue;
    }
    let t1 = (mn - o) / d;
    let t2 = (mx - o) / d;
    let sign = -1;
    if (t1 > t2) {
      const t = t1;
      t1 = t2;
      t2 = t;
      sign = 1;
    }
    if (t1 > tmin) {
      tmin = t1;
      nx = ax === 0 ? sign : 0;
      ny = ax === 1 ? sign : 0;
      nz = ax === 2 ? sign : 0;
    }
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  if (tmin < 0) return { t: 0, nx: 0, ny: 0, nz: 0 }; // origin inside
  return { t: tmin, nx, ny, nz };
}

let shared: CollisionWorld | null = null;
export function getWorld(): CollisionWorld {
  if (!shared) shared = new CollisionWorld();
  return shared;
}
