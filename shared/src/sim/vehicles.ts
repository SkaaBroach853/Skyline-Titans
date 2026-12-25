// Drivable cars: arcade driving physics shared by the client (the driver
// predicts their own car) and the server (validation, unoccupied cars knocked
// around by blasts). Cars collide with the city as a short cylinder.
import { PHYS, WORLD } from "../constants";
import { clamp, wrapAngle } from "../math";
import { getCity } from "../world/city";
import type { CollisionWorld, MoveContacts } from "../world/collision";
import { gravityScale } from "./physics";

export const VEHICLE = {
  RADIUS: 1.7,
  HEIGHT: 1.5,
  MAX_SPEED: 46,
  NITRO_SPEED: 68,
  REVERSE_SPEED: 14,
  ACCEL: 21,
  NITRO_ACCEL: 34,
  BRAKE: 42,
  STEER: 2.1,
  GRIP: 9,
  DRIFT_GRIP: 1.4,
  HP: 260,
  /** Knockback divisor (heroes are ~1). */
  MASS: 1.6,
  ENTER_RANGE: 7,
  /** Seconds a wreck burns before the car is replaced at its parking spot. */
  RESPAWN: 40,
  /** Minimum speed (m/s) at which a car hurts what it runs into. */
  RAM_SPEED: 11,
  /** How deep an intact car rides in water (m of the body below the surface). */
  FLOAT_DRAFT: 0.55,
} as const;

export interface VehicleBody {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  /** Visual tilt (radians) and tumble rates while airborne. */
  pitch: number;
  roll: number;
  pitchRate: number;
  rollRate: number;
  yawRate: number;
  steer: number;
  onGround: boolean;
  /** Upside-down / on its side after a tumble. */
  flipped: boolean;
  inWater: boolean;
}

export interface DriveInput {
  /** -1 (brake / reverse) .. 1 (accelerate). */
  throttle: number;
  /** -1 (left) .. 1 (right). */
  steer: number;
  handbrake: boolean;
  nitro: boolean;
}

export interface VehicleStep {
  /** Speed lost against a wall this step (m/s); 0 if none. */
  crash: number;
  /** Downward speed at touchdown (m/s); 0 if none. */
  landed: number;
}

export const NO_DRIVE: DriveInput = { throttle: 0, steer: 0, handbrake: false, nitro: false };

export function newVehicleBody(x: number, y: number, z: number, yaw: number): VehicleBody {
  return { x, y, z, vx: 0, vy: 0, vz: 0, yaw, pitch: 0, roll: 0, pitchRate: 0, rollRate: 0, yawRate: 0, steer: 0, onGround: true, flipped: false, inWater: false };
}

/** Initial parking spots: one per city car (yaw follows three.js conventions). */
export function parkingSpots(): { x: number; y: number; z: number; yaw: number; color: number }[] {
  return getCity().cars.map((c) => ({ x: c.x, y: c.y, z: c.z, yaw: c.r, color: c.color }));
}

/** Forward speed (m/s, negative when reversing). */
export function forwardSpeed(v: VehicleBody): number {
  return -Math.sin(v.yaw) * v.vx + -Math.cos(v.yaw) * v.vz;
}

const contacts: MoveContacts = { ground: false, ceiling: false, wallNX: 0, wallNZ: 0, wallTop: 0 };

/**
 * Archimedes for a car in water: lift grows with how deep the body is
 * submerged, so an intact car settles riding low (FLOAT_DRAFT) and bobs; a
 * wreck has flooded and sinks slowly. Returns the submerged depth (m).
 */
export function vehicleBuoyancy(v: VehicleBody, world: CollisionWorld, g: number, dt: number, sinking: boolean): number {
  if (world.ground(v.x, v.z) > WORLD.WATER_Y - 0.3) return 0;
  const sub = clamp(WORLD.WATER_Y - v.y, 0, VEHICLE.HEIGHT);
  if (sub <= 0) return 0;
  v.vy += g * (sub / VEHICLE.FLOAT_DRAFT) * (sinking ? 0.3 : 1) * dt;
  // Water drag: strong vertically (a damped bob), lighter sideways so a car coasts and drifts.
  v.vy *= Math.exp(-2.4 * dt * (sub / VEHICLE.HEIGHT + 0.3));
  const kh = Math.exp(-1.6 * dt);
  v.vx *= kh;
  v.vz *= kh;
  return sub;
}

/** sinking: the car is a wreck (it floods instead of floating). */
export function stepVehicle(v: VehicleBody, input: DriveInput, world: CollisionWorld, dt: number, sinking = false): VehicleStep {
  const out: VehicleStep = { crash: 0, landed: 0 };
  if (!(dt > 0)) return out;
  dt = Math.min(dt, 0.1);
  const fx = -Math.sin(v.yaw);
  const fz = -Math.cos(v.yaw);
  const rx = Math.cos(v.yaw);
  const rz = -Math.sin(v.yaw);
  let fwd = v.vx * fx + v.vz * fz;
  let lat = v.vx * rx + v.vz * rz;
  const canDrive = v.onGround && !v.flipped && !v.inWater;

  v.steer += (clamp(input.steer, -1, 1) - v.steer) * Math.min(1, dt * 7);
  if (canDrive) {
    const thr = clamp(input.throttle, -1, 1);
    const top = input.nitro ? VEHICLE.NITRO_SPEED : VEHICLE.MAX_SPEED;
    if (thr > 0.05) {
      if (fwd < -0.5) fwd = Math.min(0, fwd + VEHICLE.BRAKE * thr * dt);
      else if (fwd < top) fwd = Math.min(top, fwd + (input.nitro ? VEHICLE.NITRO_ACCEL : VEHICLE.ACCEL) * thr * (1 - (0.55 * Math.max(0, fwd)) / top) * dt);
      else fwd += (top - fwd) * Math.min(1, dt * 1.5);
    } else if (thr < -0.05) {
      if (fwd > 0.5) fwd = Math.max(0, fwd + VEHICLE.BRAKE * thr * dt);
      else fwd = Math.max(-VEHICLE.REVERSE_SPEED, fwd + VEHICLE.ACCEL * 0.6 * thr * dt);
    } else {
      fwd *= Math.max(0, 1 - 0.45 * dt);
      if (Math.abs(fwd) < 0.3) fwd = 0;
    }
    if (input.handbrake) fwd *= Math.max(0, 1 - 1.4 * dt);
    // Steering: tight at low speed, gentler at high speed; reversed when backing up.
    const sp = Math.abs(fwd);
    const steerAmt = VEHICLE.STEER * clamp(sp / 6, 0, 1) * (1 / (1 + sp / 38)) * (input.handbrake ? 1.5 : 1);
    v.yawRate = -v.steer * steerAmt * Math.sign(fwd || 1);
    v.yaw = wrapAngle(v.yaw + v.yawRate * dt);
    const grip = input.handbrake ? VEHICLE.DRIFT_GRIP : VEHICLE.GRIP;
    lat *= Math.exp(-grip * dt);
  } else {
    v.yawRate *= Math.max(0, 1 - 2 * dt);
    v.yaw = wrapAngle(v.yaw + v.yawRate * dt);
    if (v.onGround) {
      // Sliding on its roof or side / stalled in water: heavy friction.
      const k = Math.exp(-(v.inWater ? 3 : 2.2) * dt);
      fwd *= k;
      lat *= k;
    }
  }
  // Recompose velocity in the (possibly rotated) car frame.
  const nfx = -Math.sin(v.yaw);
  const nfz = -Math.cos(v.yaw);
  const nrx = Math.cos(v.yaw);
  const nrz = -Math.sin(v.yaw);
  v.vx = nfx * fwd + nrx * lat;
  v.vz = nfz * fwd + nrz * lat;

  // Gravity, water
  const g = PHYS.GRAVITY * gravityScale(v.y);
  v.vy -= g * dt;
  v.inWater = vehicleBuoyancy(v, world, g, dt, sinking) > 0.2;
  v.vy = Math.max(v.vy, -PHYS.MAX_FALL);

  const vyBefore = v.vy;
  const hBefore = Math.hypot(v.vx, v.vz);
  const wasGround = v.onGround;
  const glue = wasGround && v.vy <= 0 ? -0.3 : 0;
  world.move(v, VEHICLE.RADIUS, VEHICLE.HEIGHT, v.vx * dt, v.vy * dt + glue, v.vz * dt, wasGround, contacts);
  if (contacts.ground) {
    if (!wasGround && vyBefore < -5) out.landed = -vyBefore;
    if (v.vy < 0) v.vy = 0;
    if (!wasGround) settleOnLanding(v);
    v.onGround = true;
  } else {
    if (wasGround && glue !== 0) v.y -= glue;
    v.onGround = false;
  }
  if (contacts.ceiling && v.vy > 0) v.vy = 0;
  // Walls: bounce back a little and report the impact.
  if (contacts.wallNX !== 0 || contacts.wallNZ !== 0) {
    const nx = contacts.wallNX;
    const nz = contacts.wallNZ;
    const into = -(v.vx * nx + v.vz * nz);
    if (into > 0) {
      v.vx += nx * into * 1.35;
      v.vz += nz * into * 1.35;
      v.vx *= 0.7;
      v.vz *= 0.7;
      out.crash = Math.max(out.crash, hBefore - Math.hypot(v.vx, v.vz));
    }
  }

  // Visual tilt: settle on the ground, tumble in the air.
  if (v.onGround) {
    if (!v.flipped) {
      v.pitch += (clamp(forwardAccelTilt(fwd, input), -0.08, 0.08) - v.pitch) * Math.min(1, dt * 6);
      v.roll += (clamp(v.yawRate * Math.abs(fwd) * 0.004, -0.09, 0.09) - v.roll) * Math.min(1, dt * 6);
    }
    v.pitchRate = 0;
    v.rollRate = 0;
  } else {
    v.pitch += v.pitchRate * dt;
    v.roll += v.rollRate * dt;
    v.pitchRate *= Math.max(0, 1 - 0.3 * dt);
    v.rollRate *= Math.max(0, 1 - 0.3 * dt);
  }
  // Afloat: the water rights the car (unless it is on its roof) and damps any tumble.
  if (v.inWater && !v.onGround) {
    const kr = Math.exp(-4 * dt);
    v.pitchRate *= kr;
    v.rollRate *= kr;
    if (!v.flipped) {
      const k = Math.min(1, dt * 2);
      v.pitch -= wrapAngle(v.pitch) * k;
      v.roll -= wrapAngle(v.roll) * k;
    }
  }
  if (v.y > WORLD.CEILING) {
    v.y = WORLD.CEILING;
    v.vy = Math.min(v.vy, 0);
  }
  return out;
}

function forwardAccelTilt(fwd: number, input: DriveInput) {
  // Nose dips under braking, lifts under hard acceleration.
  if (input.throttle < -0.05 && fwd > 1) return -0.06;
  if (input.throttle > 0.05) return input.nitro ? 0.07 : 0.035;
  return 0;
}

/** On touchdown snap the tilt to the nearest resting pose (upright or on its roof). */
function settleOnLanding(v: VehicleBody) {
  const r = Math.abs(wrapAngle(v.roll));
  const p = Math.abs(wrapAngle(v.pitch));
  const upside = r > Math.PI * 0.55 !== p > Math.PI * 0.55;
  v.flipped = upside;
  v.roll = upside ? Math.PI : 0;
  v.pitch = 0;
  v.pitchRate = 0;
  v.rollRate = 0;
}

/** Knock a car (impulse already divided by mass); big hits send it tumbling. */
export function knockVehicle(v: VehicleBody, ix: number, iy: number, iz: number, spin: number) {
  v.vx += ix;
  v.vy += iy;
  v.vz += iz;
  const m = Math.hypot(ix, iy, iz);
  if (iy > 3 || m > 14) {
    v.onGround = false;
    // Spin about the axes perpendicular to the push (spin: deterministic -1..1 jitter).
    const fx = -Math.sin(v.yaw);
    const fz = -Math.cos(v.yaw);
    const side = ix * Math.cos(v.yaw) - iz * Math.sin(v.yaw);
    const along = ix * fx + iz * fz;
    v.rollRate += clamp(side * 0.35, -9, 9);
    v.pitchRate += clamp(-along * 0.25, -7, 7);
    v.yawRate += clamp(spin * m * 0.15, -4, 4);
  }
}

/** Turn a flipped car back onto its wheels (after it has rested for a while). */
export function uprightVehicle(v: VehicleBody) {
  v.flipped = false;
  v.roll = 0;
  v.pitch = 0;
  v.vy = Math.max(v.vy, 4);
  v.onGround = false;
}
