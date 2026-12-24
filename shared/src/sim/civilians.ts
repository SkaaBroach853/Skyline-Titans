// City pedestrians: people walking the sidewalks around the blocks, crossing
// at corners, running from fights and explosions. They can be hit by
// anything (blasts, beams, cars); a dead body is thrown by the hit, lies on the
// street for a while, then a new pedestrian appears somewhere out of sight.
import { PHYS, WORLD } from "../constants";
import { clamp, type Rng } from "../math";
import { getCity, isWater } from "../world/city";
import type { CollisionWorld } from "../world/collision";

export const CIV = {
  COUNT: 64,
  HP: 30,
  WALK: 1.35,
  RUN: 5.4,
  RADIUS: 0.35,
  HEIGHT: 1.75,
  /** Seconds a body stays on the ground. */
  BODY: 20,
  /** Seconds before a dead pedestrian is replaced (out of sight of players). */
  RESPAWN: 30,
  /** Distance of the sidewalk line from the street centre line. */
  WALKWAY: WORLD.STREET / 2 + WORLD.SIDEWALK / 2,
} as const;

/** 0 walking, 1 running (scared), 2 dead, 3 gone (waiting to respawn), 4 standing. */
export type CivState = 0 | 1 | 2 | 3 | 4;

export interface Civ {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  st: CivState;
  hp: number;
  /** Look variety (clothes / skin / hair); 0..255. */
  kind: number;
  /** Block the walker circles and the corner (0..3) it is walking to. */
  bi: number;
  bj: number;
  corner: number;
  /** +1 / -1: direction around the block. */
  way: number;
  speed: number;
  fear: number;
  fleeX: number;
  fleeZ: number;
  vx: number;
  vy: number;
  vz: number;
  /** Time in the current state (dead / gone / standing). */
  t: number;
  pause: number;
}

function blockOk(bi: number, bj: number) {
  const city = getCity();
  const s = city.streets;
  if (bi < 0 || bj < 0 || bi >= s.length - 1 || bj >= s.length - 1) return false;
  const cx = (s[bi] + s[bi + 1]) / 2;
  const cz = (s[bj] + s[bj + 1]) / 2;
  const p = city.park;
  if (cx > p.minX && cx < p.maxX && cz > p.minZ && cz < p.maxZ) return false;
  return !isWater(cx, cz);
}

/** Corner k of the sidewalk ring around block (bi, bj): 0 (-x,-z), 1 (+x,-z), 2 (+x,+z), 3 (-x,+z). */
export function cornerPoint(bi: number, bj: number, k: number): { x: number; z: number } {
  const s = getCity().streets;
  const w = CIV.WALKWAY;
  return { x: k === 0 || k === 3 ? s[bi] + w : s[bi + 1] - w, z: k < 2 ? s[bj] + w : s[bj + 1] - w };
}

/** Crossing the street at corner k: [neighbour block i, j, its corner]. */
const CROSS: [number, number, number][][] = [
  [[-1, 0, 1], [0, -1, 3]],
  [[1, 0, 0], [0, -1, 2]],
  [[1, 0, 3], [0, 1, 1]],
  [[-1, 0, 2], [0, 1, 0]],
];

export function newCiv(id: number, rng: Rng, world: CollisionWorld, avoid?: (x: number, z: number) => boolean): Civ {
  const s = getCity().streets;
  let bi = 0;
  let bj = 0;
  let k = 0;
  let along = 0;
  for (let tries = 0; tries < 300; tries++) {
    bi = rng.int(0, s.length - 2);
    bj = rng.int(0, s.length - 2);
    k = rng.int(0, 3);
    along = rng.next();
    if (!blockOk(bi, bj)) continue;
    const a = cornerPoint(bi, bj, k);
    const b = cornerPoint(bi, bj, (k + 1) % 4);
    const x = a.x + (b.x - a.x) * along;
    const z = a.z + (b.z - a.z) * along;
    if (avoid && avoid(x, z)) continue;
    break;
  }
  const a = cornerPoint(bi, bj, k);
  const b = cornerPoint(bi, bj, (k + 1) % 4);
  const x = a.x + (b.x - a.x) * along;
  const z = a.z + (b.z - a.z) * along;
  return {
    id,
    x,
    y: world.ground(x, z),
    z,
    yaw: Math.atan2(-(b.x - a.x), -(b.z - a.z)),
    st: 0,
    hp: CIV.HP,
    kind: rng.int(0, 255),
    bi,
    bj,
    corner: (k + 1) % 4,
    way: 1,
    speed: CIV.WALK * rng.range(0.8, 1.2),
    fear: 0,
    fleeX: 0,
    fleeZ: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    t: 0,
    pause: 0,
  };
}

/** Scare everyone within `r` of a point: they run away from it. */
export function scare(civs: readonly Civ[], x: number, z: number, r: number, rng: Rng) {
  const r2 = r * r;
  for (const c of civs) {
    if (c.st >= 2) continue;
    const dx = c.x - x;
    const dz = c.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 > r2) continue;
    const d = Math.sqrt(d2) || 1;
    // a little panic noise so a crowd scatters instead of moving as one
    const a = Math.atan2(dz, dx) + rng.range(-0.5, 0.5);
    c.fleeX = Math.cos(a);
    c.fleeZ = Math.sin(a);
    c.fear = Math.max(c.fear, 5 + 5 * (1 - d / r));
    c.st = 1;
  }
}

/** Throw a body (dead or alive) with an impulse. */
export function shove(c: Civ, ix: number, iy: number, iz: number) {
  c.vx += ix;
  c.vy += iy;
  c.vz += iz;
  c.y += 0.05;
}

/** Re-attach a walker to the sidewalk ring of the block it is standing beside. */
function rejoin(c: Civ) {
  const s = getCity().streets;
  const B = WORLD.BLOCK;
  const bi = clamp(Math.floor((c.x - s[0]) / B), 0, s.length - 2);
  const bj = clamp(Math.floor((c.z - s[0]) / B), 0, s.length - 2);
  if (!blockOk(bi, bj)) return false;
  c.bi = bi;
  c.bj = bj;
  let best = 0;
  let bd = Infinity;
  for (let k = 0; k < 4; k++) {
    const p = cornerPoint(bi, bj, k);
    const d = Math.hypot(p.x - c.x, p.z - c.z);
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  c.corner = best;
  return true;
}

/** Step one pedestrian. Returns true when it just finished respawning (caller picks a new spot). */
export function stepCiv(c: Civ, world: CollisionWorld, rng: Rng, dt: number): "respawn" | void {
  if (c.st === 3) {
    c.t += dt;
    return c.t > CIV.RESPAWN - CIV.BODY ? "respawn" : undefined;
  }
  // ballistic: thrown by a blast or a car (alive or dead)
  const g = world.ground(c.x, c.z);
  const airborne = c.y > g + 0.05 || c.vy > 0.01;
  if (airborne || Math.abs(c.vx) + Math.abs(c.vz) > 0.3 && c.st === 2) {
    c.vy -= PHYS.GRAVITY * dt;
    const nx = c.x + c.vx * dt;
    const nz = c.z + c.vz * dt;
    if (!world.overlap(nx, c.y + 0.2, nz, CIV.RADIUS, 1.2)) {
      c.x = nx;
      c.z = nz;
    } else {
      c.vx *= -0.3;
      c.vz *= -0.3;
    }
    c.y += c.vy * dt;
    const gg = world.ground(c.x, c.z);
    if (c.y <= gg) {
      c.y = gg;
      c.vy = 0;
      // sliding to a stop on the tarmac
      const k = Math.max(0, 1 - 6 * dt);
      c.vx *= k;
      c.vz *= k;
    }
    if (c.st === 2) {
      c.t += dt;
      if (c.t > CIV.BODY) {
        c.st = 3;
        c.t = 0;
      }
      return;
    }
    if (airborne) return;
  }
  if (c.st === 2) {
    c.t += dt;
    if (c.t > CIV.BODY) {
      c.st = 3;
      c.t = 0;
    }
    return;
  }
  // scared: run straight away from the danger, sliding along walls
  if (c.fear > 0) {
    c.fear -= dt;
    c.st = 1;
    const sp = CIV.RUN;
    let mx = c.fleeX * sp * dt;
    let mz = c.fleeZ * sp * dt;
    if (world.overlap(c.x + mx, c.y + 0.3, c.z + mz, CIV.RADIUS, 1.3)) {
      // try the two axis-aligned slides, else turn
      if (!world.overlap(c.x + mx, c.y + 0.3, c.z, CIV.RADIUS, 1.3)) mz = 0;
      else if (!world.overlap(c.x, c.y + 0.3, c.z + mz, CIV.RADIUS, 1.3)) mx = 0;
      else {
        const a = Math.atan2(c.fleeZ, c.fleeX) + (rng.chance(0.5) ? 1.6 : -1.6);
        c.fleeX = Math.cos(a);
        c.fleeZ = Math.sin(a);
        mx = 0;
        mz = 0;
      }
    }
    c.x += mx;
    c.z += mz;
    if (isWater(c.x, c.z)) {
      c.x -= mx;
      c.z -= mz;
      c.fleeX = -c.fleeX;
      c.fleeZ = -c.fleeZ;
    }
    c.y = world.ground(c.x, c.z);
    if (mx || mz) c.yaw = Math.atan2(-mx, -mz);
    if (c.fear <= 0) {
      c.fear = 0;
      // calm down where you are, then find the sidewalk again
      c.st = 4;
      c.t = 0;
      c.pause = rng.range(2, 5);
      if (!rejoin(c)) c.fear = 2;
    }
    return;
  }
  // standing (looking around / catching breath)
  if (c.st === 4) {
    c.t += dt;
    if (c.t < c.pause) return;
    c.st = 0;
  }
  // walking around the block
  const p = cornerPoint(c.bi, c.bj, c.corner);
  const dx = p.x - c.x;
  const dz = p.z - c.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.4) {
    const opts = CROSS[c.corner].filter(([di, dj]) => blockOk(c.bi + di, c.bj + dj));
    if (opts.length && rng.chance(0.3)) {
      // cross the street to the next block
      const [di, dj, k] = opts[rng.int(0, opts.length - 1)];
      c.bi += di;
      c.bj += dj;
      c.corner = k;
    } else {
      c.corner = (c.corner + c.way + 4) % 4;
      if (rng.chance(0.08)) {
        c.st = 4;
        c.t = 0;
        c.pause = rng.range(1.5, 6);
      }
    }
    return;
  }
  const step = Math.min(d, c.speed * dt);
  c.x += (dx / d) * step;
  c.z += (dz / d) * step;
  c.y = world.ground(c.x, c.z);
  c.yaw = Math.atan2(-dx, -dz);
  c.st = 0;
}
