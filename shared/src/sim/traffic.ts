// City traffic: AI drivers that cruise the street grid in the right-hand lane,
// turn at intersections, slow for corners and brake for anything in front of
// them. The AI only produces a DriveInput; the car itself is driven by the
// same physics as a player's car (stepVehicle), so traffic can be rammed,
// knocked over, blown up or hijacked like any other car.
import { WORLD } from "../constants";
import { clamp, wrapAngle, type Rng } from "../math";
import { getCity, groundHeight, isWater } from "../world/city";
import type { DriveInput, VehicleBody } from "./vehicles";
import { forwardSpeed, parkingSpots } from "./vehicles";

export const TRAFFIC = {
  /** Cars that drive around the city on their own. */
  COUNT: 24,
  /** Lane centre offset from the street centre line (parked cars sit at ~7.6 m). */
  LANE: 3.6,
  CRUISE: 15,
  TURN_SPEED: 7,
  /** Pure-pursuit look-ahead (m). */
  LOOK: 8,
  /** Seconds an abandoned / knocked traffic car waits before it is recycled. */
  RECYCLE: 25,
} as const;

/**
 * Traffic signals. Both the server (traffic AI) and the client (lamp shader in
 * world/street.ts) derive the lights from the synced match clock, so every
 * player sees the same colours the cars obey.
 */
export const SIGNAL = {
  /** Seconds for one full cycle. */
  PERIOD: 28,
  /** Fraction of a half-cycle... phase < GREEN is green, < AMBER amber, else red. */
  GREEN: 0.42,
  AMBER: 0.5,
  /** Intersections within this distance of the centre (on both axes) have lights. */
  RANGE: 320,
  /** Stop line: distance from the intersection centre to a stopped car's centre. */
  STOP_LINE: 14.5,
} as const;

function fract(x: number) {
  return x - Math.floor(x);
}

/** Intersection at (X, Z) has traffic lights (same rule the client uses to build them). */
export function hasSignal(X: number, Z: number): boolean {
  if (Math.max(Math.abs(X), Math.abs(Z)) > SIGNAL.RANGE) return false;
  const p = getCity().park;
  if (X > p.minX - 9 && X < p.maxX + 9 && Z > p.minZ - 9 && Z < p.maxZ + 9) return false;
  return Math.abs(groundHeight(X, Z)) < 0.25;
}

/** Per-intersection phase offset (0..1); the GLSL in street.ts uses the same formula. */
export function signalOffset(X: number, Z: number): number {
  const cx = Math.round(X / WORLD.BLOCK);
  const cz = Math.round(Z / WORLD.BLOCK);
  return fract(cx * 0.618034 + cz * 0.414214);
}

/** Light shown to traffic travelling along X (alongX) or Z: 0 green, 1 amber, 2 red. */
export function signalState(X: number, Z: number, t: number, alongX: boolean): 0 | 1 | 2 {
  let ph = fract(t / SIGNAL.PERIOD + signalOffset(X, Z));
  if (alongX) ph = fract(ph + 0.5);
  return ph < SIGNAL.GREEN ? 0 : ph < SIGNAL.AMBER ? 1 : 2;
}

/** Directions on the grid: +X, +Z, -X, -Z. */
const DX = [1, 0, -1, 0];
const DZ = [0, 1, 0, -1];

export interface TrafficAI {
  /** Intersection the car is driving towards. */
  i: number;
  j: number;
  /** Direction it is travelling in. */
  dir: number;
  /** Planned lane points (x, z pairs), consumed from the front. */
  wps: number[];
  cruise: number;
  /** Seconds spent blocked (no progress). */
  stuckT: number;
  /** Seconds stopped behind something that is not moving. */
  blockT: number;
  /** Sideways offset (m, + = left) used to pull out around a stopped obstacle. */
  nudge: number;
  /** Seconds to keep the offset after the way ahead is clear. */
  nudgeT: number;
  nudgeSide: number;
}

const _blk = { gap: Infinity, side: 0 };

function streets() {
  return getCity().streets;
}

/** A street segment from intersection (i, j) one block in `dir` exists and is a real road. */
export function segmentOk(i: number, j: number, dir: number): boolean {
  const s = streets();
  const ni = i + DX[dir];
  const nj = j + DZ[dir];
  if (ni < 0 || nj < 0 || ni >= s.length || nj >= s.length) return false;
  const mx = (s[i] + s[ni]) / 2;
  const mz = (s[j] + s[nj]) / 2;
  // streets that run through Central Park are lawn and lake, not road
  const p = getCity().park;
  if (mx > p.minX && mx < p.maxX && mz > p.minZ && mz < p.maxZ) return false;
  return !isWater(mx, mz);
}

/** Point on the right-hand lane: `along` metres past intersection (i, j) in `dir`. */
function lanePoint(i: number, j: number, dir: number, along: number, out: number[]) {
  const s = streets();
  // right of heading (dx, dz) in three.js coords is (-dz, dx)
  out.push(s[i] + DX[dir] * along - DZ[dir] * TRAFFIC.LANE, s[j] + DZ[dir] * along + DX[dir] * TRAFFIC.LANE);
}

/** Choose the next direction at an intersection: mostly straight, never a U-turn unless forced. */
function pickTurn(i: number, j: number, dir: number, rng: Rng): number {
  const back = (dir + 2) % 4;
  const opts: number[] = [];
  for (let d = 0; d < 4; d++) {
    if (d === back || !segmentOk(i, j, d)) continue;
    opts.push(d);
    // straight ahead is three times as likely as a turn
    if (d === dir) opts.push(d, d);
  }
  if (opts.length === 0) return segmentOk(i, j, back) ? back : dir;
  return opts[rng.int(0, opts.length - 1)];
}

/** Append the path through intersection (i, j) and point the car at the next one. */
function planNode(ai: TrafficAI, rng: Rng) {
  const { i, j, dir } = ai;
  const e = pickTurn(i, j, dir, rng);
  const s = streets();
  const L = TRAFFIC.LANE;
  const stop = WORLD.STREET / 2 + 2;
  // entry, a rounded corner, exit
  lanePoint(i, j, dir, -stop, ai.wps);
  if (e !== dir) {
    if (e === (dir + 2) % 4) {
      // U-turn at the edge of the city: swing across the intersection
      lanePoint(i, j, dir, 2, ai.wps);
      ai.wps.push(s[i], s[j]);
    } else {
      // where the two lanes cross, pulled back towards the entry for a smooth arc
      const cx = s[i] - DZ[dir] * L - DZ[e] * L;
      const cz = s[j] + DX[dir] * L + DX[e] * L;
      const ex = s[i] - DZ[dir] * L - DX[dir] * stop * 0.35;
      const ez = s[j] + DX[dir] * L - DZ[dir] * stop * 0.35;
      ai.wps.push((cx * 2 + ex) / 3, (cz * 2 + ez) / 3);
    }
  }
  lanePoint(i, j, e, stop, ai.wps);
  ai.i = i + DX[e];
  ai.j = j + DZ[e];
  ai.dir = e;
}

/** Random lane position (and its AI) for a new traffic car. */
export function trafficSpawn(rng: Rng): { x: number; z: number; yaw: number; ai: TrafficAI } {
  const s = streets();
  for (let tries = 0; tries < 400; tries++) {
    const i = rng.int(0, s.length - 1);
    const j = rng.int(0, s.length - 1);
    const dir = rng.int(0, 3);
    if (!segmentOk(i, j, dir)) continue;
    const along = rng.range(WORLD.STREET, WORLD.BLOCK - WORLD.STREET);
    const p: number[] = [];
    lanePoint(i, j, dir, along, p);
    const ai: TrafficAI = { i: i + DX[dir], j: j + DZ[dir], dir, wps: [], cruise: TRAFFIC.CRUISE * rng.range(0.8, 1.15), stuckT: 0, blockT: 0, nudge: 0, nudgeT: 0, nudgeSide: 1 };
    return { x: p[0], z: p[1], yaw: Math.atan2(-DX[dir], -DZ[dir]), ai };
  }
  const ai: TrafficAI = { i: 1, j: 0, dir: 0, wps: [], cruise: TRAFFIC.CRUISE, stuckT: 0, blockT: 0, nudge: 0, nudgeT: 0, nudgeSide: 1 };
  return { x: s[0] + 20, z: s[0] + TRAFFIC.LANE, yaw: -Math.PI / 2, ai };
}

const _in: DriveInput = { throttle: 0, steer: 0, handbrake: false, nitro: false };

/**
 * What is in front of a traffic car: distance along the heading to the
 * nearest blocker (Infinity if clear) and which side of our centre line it is
 * on (+ = right).
 */
export interface Blocker {
  gap: number;
  side: number;
}

/**
 * One driving decision. `blockedAhead(fx, fz, reach, shift, out)` fills `out`
 * for the car's path, also checking the path shifted `shift` m to the left.
 */
export function trafficDrive(
  ai: TrafficAI,
  b: VehicleBody,
  rng: Rng,
  dt: number,
  blockedAhead: (fx: number, fz: number, reach: number, shift: number, out: Blocker) => void,
  sigT = -1,
): DriveInput {
  while (ai.wps.length < 10) planNode(ai, rng);
  const fx = -Math.sin(b.yaw);
  const fz = -Math.cos(b.yaw);
  // drop points we reached or already passed
  while (ai.wps.length > 4) {
    const dx = ai.wps[0] - b.x;
    const dz = ai.wps[1] - b.z;
    if (dx * dx + dz * dz < 36 || dx * fx + dz * fz < 0) ai.wps.splice(0, 2);
    else break;
  }
  // pure pursuit: aim at the first point at least LOOK metres away
  let tx = ai.wps[0];
  let tz = ai.wps[1];
  for (let k = 0; k < ai.wps.length; k += 2) {
    tx = ai.wps[k];
    tz = ai.wps[k + 1];
    if (Math.hypot(tx - b.x, tz - b.z) >= TRAFFIC.LOOK) break;
  }
  // pulling out around a stopped obstacle: aim beside the lane
  if (ai.nudge !== 0) {
    tx += fz * ai.nudge;
    tz += -fx * ai.nudge;
  }
  const want = Math.atan2(-(tx - b.x), -(tz - b.z));
  const err = wrapAngle(want - b.yaw);
  _in.steer = clamp(-err * 2.4, -1, 1);
  // slow down for a corner coming up
  let bend = 0;
  if (ai.wps.length >= 6) {
    const a1 = Math.atan2(ai.wps[2] - ai.wps[0], ai.wps[3] - ai.wps[1]);
    const a2 = Math.atan2(ai.wps[4] - ai.wps[2], ai.wps[5] - ai.wps[3]);
    bend = Math.abs(wrapAngle(a2 - a1));
  }
  const toCorner = Math.hypot(ai.wps[0] - b.x, ai.wps[1] - b.z);
  let target = ai.cruise;
  if (bend > 0.5 && toCorner < 26) target = Math.min(target, TRAFFIC.TURN_SPEED + toCorner * 0.3);
  if (Math.abs(err) > 0.6) target = Math.min(target, TRAFFIC.TURN_SPEED);
  const fwd = forwardSpeed(b);
  // traffic lights: stop at the line on red, and on amber if there is room to stop
  const red = sigT >= 0 ? redLightAhead(b, fx, fz, sigT, fwd) : Infinity;
  if (red < Infinity) target = Math.min(target, Math.max(0, red * 0.55 - 0.3));
  // queueing at a red light (or behind cars that are): never try to pull out
  const queued = sigT >= 0 && red < 75;
  // brake for whatever is in front: roughly a 1.4 s gap plus a few metres
  const reach = 9 + Math.max(0, fwd) * 1.4;
  blockedAhead(fx, fz, reach, ai.nudge, _blk);
  const gap = _blk.gap;
  if (gap < reach) target = Math.min(target, Math.max(0, (gap - 6) * 0.7));
  // stopped behind something that does not move off: wait, then edge out around it
  if (queued) ai.blockT = 0;
  else if (gap < reach && fwd < 1.5) ai.blockT += dt;
  else ai.blockT = Math.max(0, ai.blockT - dt * 0.5);
  if (ai.blockT > 2.5) {
    // pull out on the side away from the obstacle (left if it is dead ahead)
    if (ai.nudge === 0) ai.nudgeSide = _blk.side > 0.3 ? 1 : _blk.side < -0.3 ? -1 : 1;
    ai.nudge = ai.nudgeSide * Math.min(3.4, Math.abs(ai.nudge) + dt * 1.5);
    ai.nudgeT = 3;
    // creep past: far too slow to hurt anything
    target = Math.max(target, 2.5);
  } else if (ai.nudge !== 0 && gap >= reach) {
    ai.nudgeT -= dt;
    if (ai.nudgeT <= 0) {
      const m = Math.max(0, Math.abs(ai.nudge) - dt * 1.2);
      ai.nudge = ai.nudgeSide * m;
    }
  }
  _in.handbrake = false;
  _in.nitro = false;
  if (target < 0.5) _in.throttle = fwd > 0.4 ? -1 : 0;
  else _in.throttle = clamp((target - fwd) * 0.35, -1, 1);
  // not moving although nothing is in the way: count it so the caller can recycle the car
  ai.stuckT = queued ? 0 : fwd < 0.5 && target > 2 ? ai.stuckT + dt : gap < reach ? ai.stuckT + dt * 0.25 : 0;
  return _in;
}

/**
 * Distance (m) the car may still roll before its stop line if the next
 * intersection ahead shows red (or an amber it can stop for); Infinity if it
 * may go. Only applies while the car is driving straight along a street.
 */
export function redLightAhead(b: VehicleBody, fx: number, fz: number, t: number, fwd: number): number {
  const alongX = Math.abs(fx) > Math.abs(fz);
  const dirA = alongX ? fx : fz;
  // heading must be close to the street axis (not mid-turn)
  if (Math.abs(dirA) < 0.9) return Infinity;
  const s = streets();
  const pos = alongX ? b.x : b.z;
  const cross = alongX ? b.z : b.x;
  // the street we are on
  let lane = s[0];
  for (const v of s) if (Math.abs(v - cross) < Math.abs(lane - cross)) lane = v;
  if (Math.abs(lane - cross) > 8) return Infinity;
  // next intersection ahead whose stop line we have not passed
  let next = NaN;
  for (const v of s) {
    const d = (v - pos) * Math.sign(dirA);
    if (d > SIGNAL.STOP_LINE - 1.5 && (Number.isNaN(next) || d < (next - pos) * Math.sign(dirA))) next = v;
  }
  if (Number.isNaN(next)) return Infinity;
  const X = alongX ? next : lane;
  const Z = alongX ? lane : next;
  if (!hasSignal(X, Z)) return Infinity;
  const st = signalState(X, Z, t, alongX);
  if (st === 0) return Infinity;
  const left = Math.abs(next - pos) - SIGNAL.STOP_LINE;
  // amber: carry on if braking (about 5 m/s²) would not stop us before the line
  if (st === 1 && fwd > 0 && (fwd * fwd) / 10 > left) return Infinity;
  // the light turned red with the car almost at the line: too late to stop safely
  if (st === 2 && fwd > 0 && (fwd * fwd) / 18 > left + 1) return Infinity;
  return Math.max(0, left);
}

/** Paint of traffic car k (palette index). */
export function trafficColor(k: number) {
  return (k * 3 + 1) % 8;
}

/** Colours of every car in the city, in car-id order: parked cars, then traffic. */
export function fleetColors(): number[] {
  const out = parkingSpots().map((c) => c.color);
  for (let k = 0; k < TRAFFIC.COUNT; k++) out.push(trafficColor(k));
  return out;
}
