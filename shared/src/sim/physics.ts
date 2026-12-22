// Hero movement physics, shared by the client (local prediction) and the
// server (AI heroes). One step function handles every movement style:
// running, jumping, double jumps, free flight, charged super-leaps,
// line-swinging, wall-climbing, gliding and swimming, plus the movement
// abilities (dash, blink, grapple, leap, levitate) and knockback.
import { PHYS, WORLD } from "../constants";
import type { HeroConfig } from "../config/heroes";
import { clamp, dirFromYawPitch, len3, v3, type Vec3 } from "../math";
import type { CollisionWorld, MoveContacts } from "../world/collision";

export type MoveMode = "ground" | "air" | "fly" | "swing" | "climb" | "drive";

/** Gravity multiplier at altitude y: full in the city, thin in orbit. */
export function gravityScale(y: number): number {
  const t = clamp((y - WORLD.GRAVITY_FADE_START) / (WORLD.GRAVITY_FADE_END - WORLD.GRAVITY_FADE_START), 0, 1);
  return 1 - t * (1 - WORLD.SPACE_GRAVITY);
}

export interface Body {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  mode: MoveMode;
  onGround: boolean;
  jumpsLeft: number;
  /** Line-swing anchor. */
  ax: number;
  ay: number;
  az: number;
  rope: number;
  /** Climb wall normal. */
  wnx: number;
  wnz: number;
  /** Super-leap charge (s). */
  charge: number;
  /** Ability-driven motion timers. */
  dashT: number;
  pullT: number;
  px: number;
  py: number;
  pz: number;
  floatT: number;
  /** Set by a leap ability; cleared on landing (server resolves the slam). */
  leaping: boolean;
  inWater: boolean;
  /** Pull speed override (launch pads), 0 = ability default. */
  pullSp: number;
  /** Remaining launch waypoints after the current pull target. */
  route: { x: number; y: number; z: number }[];
  /** Velocity applied when a launch arrives. */
  nvx: number;
  nvy: number;
  nvz: number;
}

export interface MoveInput {
  /** -1..1 */
  fwd: number;
  right: number;
  jump: boolean;
  jumpPressed: boolean;
  sprint: boolean;
  down: boolean;
  flyToggle: boolean;
  yaw: number;
  pitch: number;
}

export interface MoveMods {
  speedMul: number;
  /** Frozen / snared / stunned: no self-propelled movement. */
  rooted: boolean;
  /** Rampage scale etc. */
  sizeMul: number;
}

export interface StepEvents {
  landed: number;
  jumped: boolean;
  leapLaunched: boolean;
  swingStart: boolean;
  swingEnd: boolean;
}

export function newBody(x = 0, y = 0, z = 0): Body {
  return {
    x,
    y,
    z,
    vx: 0,
    vy: 0,
    vz: 0,
    mode: "ground",
    onGround: true,
    jumpsLeft: 1,
    ax: 0,
    ay: 0,
    az: 0,
    rope: 0,
    wnx: 0,
    wnz: 0,
    charge: 0,
    dashT: 0,
    pullT: 0,
    px: 0,
    py: 0,
    pz: 0,
    floatT: 0,
    leaping: false,
    inWater: false,
    pullSp: 0,
    route: [],
    nvx: 0,
    nvy: 0,
    nvz: 0,
  };
}

export const NO_INPUT: MoveInput = { fwd: 0, right: 0, jump: false, jumpPressed: false, sprint: false, down: false, flyToggle: false, yaw: 0, pitch: 0 };
export const DEFAULT_MODS: MoveMods = { speedMul: 1, rooted: false, sizeMul: 1 };

const contacts: MoveContacts = { ground: false, ceiling: false, wallNX: 0, wallNZ: 0, wallTop: 0 };
const tmpDir = v3();

export function heroRadius(h: HeroConfig, mods: MoveMods) {
  return h.radius * mods.sizeMul;
}
export function heroHeight(h: HeroConfig, mods: MoveMods) {
  return h.height * mods.sizeMul;
}

/** Find a line-swing anchor up and ahead of the body (null if none in reach). */
export function findSwingAnchor(world: CollisionWorld, b: Body, h: HeroConfig, yaw: number, pitch: number): Vec3 | null {
  const eyeY = b.y + h.height * 0.8;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const tries: [number, number][] = [
    [0.62, 0.78],
    [0.4, 0.92],
    [0.85, 0.52],
    [0.15, 0.99],
  ];
  const look = Math.max(0, Math.sin(pitch)) * 0.4;
  for (const [hz, up] of tries) {
    const dx = fx * hz;
    const dz = fz * hz;
    const dy = up + look;
    const l = len3(dx, dy, dz);
    const hit = world.raycast(b.x, eyeY, b.z, dx / l, dy / l, dz / l, PHYS.SWING_RANGE);
    if (hit && hit.box >= 0 && hit.dist > 8 && hit.y > b.y + 6) return { x: hit.x, y: hit.y, z: hit.z };
  }
  return null;
}

/**
 * Advance one body by dt. Returns events (landing impact, jumps, swing
 * attach/release) for audio, effects and ability resolution.
 */
export function stepBody(b: Body, input: MoveInput, h: HeroConfig, world: CollisionWorld, dt: number, mods: MoveMods = DEFAULT_MODS): StepEvents {
  const ev: StepEvents = { landed: 0, jumped: false, leapLaunched: false, swingStart: false, swingEnd: false };
  if (!(dt > 0) || b.mode === "drive") return ev;
  dt = Math.min(dt, 0.1);
  const r = heroRadius(h, mods);
  const ht = heroHeight(h, mods);
  const rooted = mods.rooted;
  const inp = rooted ? { ...NO_INPUT, yaw: input.yaw, pitch: input.pitch } : input;
  const speedMul = mods.speedMul;
  const fx = -Math.sin(inp.yaw);
  const fz = -Math.cos(inp.yaw);
  const rx = Math.cos(inp.yaw);
  const rz = -Math.sin(inp.yaw);
  let wishX = fx * inp.fwd + rx * inp.right;
  let wishZ = fz * inp.fwd + rz * inp.right;
  const wl = Math.hypot(wishX, wishZ);
  if (wl > 1) {
    wishX /= wl;
    wishZ /= wl;
  }
  const water = world.ground(b.x, b.z) < WORLD.WATER_Y - 0.3 && b.y < WORLD.WATER_Y + 0.2;
  b.inWater = water;

  // Flight toggle
  if (h.fly && inp.flyToggle) {
    if (b.mode === "fly") b.mode = b.onGround ? "ground" : "air";
    else {
      b.mode = "fly";
      if (b.onGround) b.vy = Math.max(b.vy, 8);
    }
  }

  // --- Ability-driven motion overrides --------------------------------
  if (b.dashT > 0) {
    b.dashT -= dt;
    if (b.dashT <= 0) {
      b.vx *= 0.3;
      b.vy *= b.mode === "fly" ? 0.3 : 0.15;
      b.vz *= 0.3;
    }
    integrate(b, world, r, ht, dt, ev);
    return ev;
  }
  if (b.pullT > 0) {
    b.pullT -= dt;
    const dx = b.px - b.x;
    const dy = b.py - b.y;
    const dz = b.pz - b.z;
    const d = len3(dx, dy, dz);
    if ((d < 3 || b.pullT <= 0) && b.route.length > 0 && b.pullT > 0) {
      // Launch: continue to the next waypoint.
      const nx = b.route.shift()!;
      b.px = nx.x;
      b.py = nx.y;
      b.pz = nx.z;
    } else if (d < 3 || b.pullT <= 0) {
      b.pullT = 0;
      if (b.pullSp > 0) {
        b.vx = b.nvx;
        b.vy = b.nvy;
        b.vz = b.nvz;
        b.pullSp = 0;
        b.route.length = 0;
      } else {
        b.vx *= 0.4;
        b.vz *= 0.4;
        b.vy = Math.max(b.vy * 0.4, 6);
      }
      if (b.mode !== "fly") b.mode = "air";
    } else {
      // Never overshoot the target in one step.
      const sp = Math.min(b.pullSp > 0 ? b.pullSp : 58, d / dt);
      b.vx = (dx / d) * sp;
      b.vy = (dy / d) * sp;
      b.vz = (dz / d) * sp;
    }
    integrate(b, world, r, ht, dt, ev);
    return ev;
  }

  switch (b.mode) {
    case "fly": {
      const fly = h.fly!;
      const sp = (inp.sprint ? fly.boost : fly.speed) * speedMul;
      const d = dirFromYawPitch(inp.yaw, inp.pitch, tmpDir);
      const tx = (d.x * inp.fwd + rx * inp.right) * sp;
      const ty = d.y * inp.fwd * sp + ((inp.jump ? 1 : 0) - (inp.down ? 1 : 0)) * sp * 0.6;
      const tz = (d.z * inp.fwd + rz * inp.right) * sp;
      const k = 1 - Math.exp(-PHYS.FLY_DRAG * dt * (inp.fwd || inp.right || inp.jump || inp.down ? 1.6 : 1.2));
      b.vx += (tx - b.vx) * k;
      b.vy += (ty - b.vy) * k;
      b.vz += (tz - b.vz) * k;
      integrate(b, world, r, ht, dt, ev);
      // Touch down when descending onto a surface.
      if (b.onGround && (inp.down || b.vy <= 0) && !inp.jump && inp.fwd <= 0) {
        b.mode = "ground";
      }
      break;
    }
    case "swing": {
      if (!inp.jump || rooted) {
        // Release: keep momentum with a little boost.
        b.mode = "air";
        b.vx *= 1.12;
        b.vz *= 1.12;
        b.vy = b.vy * 1.05 + 5;
        ev.swingEnd = true;
        integrate(b, world, r, ht, dt, ev, true);
        break;
      }
      b.vy -= PHYS.GRAVITY * gravityScale(b.y) * dt;
      // Pump toward where the player is heading.
      const pump = 16 * speedMul;
      b.vx += (fx * Math.max(0, inp.fwd) + rx * inp.right * 0.5) * pump * dt;
      b.vz += (fz * Math.max(0, inp.fwd) + rz * inp.right * 0.5) * pump * dt;
      // Reel in slowly to gain height.
      b.rope = Math.max(10, b.rope - 3.5 * dt);
      integrate(b, world, r, ht, dt, ev);
      // Rope constraint
      const cx = b.x - b.ax;
      const cy = b.y + ht * 0.8 - b.ay;
      const cz = b.z - b.az;
      const d = len3(cx, cy, cz);
      if (d > b.rope) {
        const nx = cx / d;
        const ny = cy / d;
        const nz = cz / d;
        b.x -= nx * (d - b.rope);
        b.y -= ny * (d - b.rope);
        b.z -= nz * (d - b.rope);
        const vr = b.vx * nx + b.vy * ny + b.vz * nz;
        if (vr > 0) {
          b.vx -= nx * vr;
          b.vy -= ny * vr;
          b.vz -= nz * vr;
        }
      }
      if (b.onGround) {
        b.mode = "ground";
        ev.swingEnd = true;
      }
      break;
    }
    case "climb": {
      const climbSp = (h.sprint > 30 ? 26 : PHYS.CLIMB_SPEED) * speedMul * (inp.sprint ? 1.35 : 1);
      // Right vector along the wall
      const tx = -b.wnz;
      const tz = b.wnx;
      const lateral = inp.right * (rx * tx + rz * tz >= 0 ? 1 : -1);
      b.vx = tx * lateral * climbSp * 0.6 - b.wnx * 2;
      b.vz = tz * lateral * climbSp * 0.6 - b.wnz * 2;
      b.vy = inp.fwd * climbSp;
      if (inp.jumpPressed) {
        // Wall jump
        b.mode = "air";
        b.vx = b.wnx * 11 + fx * 4;
        b.vz = b.wnz * 11 + fz * 4;
        b.vy = h.jump * 0.9;
        ev.jumped = true;
        integrate(b, world, r, ht, dt, ev, true);
        break;
      }
      integrate(b, world, r, ht, dt, ev, true);
      const still = world.wallAhead(b.x, b.y, b.z, r, ht, -b.wnx, -b.wnz, 0.35);
      if (!still) {
        // Reached the top edge: vault over onto the roof.
        b.mode = "air";
        if (inp.fwd > 0) {
          b.vy = 7;
          b.vx = -b.wnx * 6;
          b.vz = -b.wnz * 6;
        }
      } else if (b.onGround && inp.fwd < 0) {
        b.mode = "ground";
      } else if (inp.down) {
        b.mode = "air";
        b.vx = b.wnx * 3;
        b.vz = b.wnz * 3;
      }
      break;
    }
    case "ground":
    case "air": {
      const grounded = b.mode === "ground";
      let maxSp = (inp.sprint ? h.sprint : h.run) * speedMul;
      if (water) maxSp *= PHYS.WATER_SPEED;
      // Super-leap charging (hold jump on the ground)
      if (h.chargeJump && grounded) {
        if (inp.jump) b.charge = Math.min(1.2, b.charge + dt);
        else if (b.charge > 0) {
          const c = b.charge / 1.2;
          b.charge = 0;
          b.vy = h.jump + c * 30;
          b.vx += fx * c * 28;
          b.vz += fz * c * 28;
          b.mode = "air";
          b.onGround = false;
          ev.jumped = true;
          ev.leapLaunched = c > 0.25;
          integrate(b, world, r, ht, dt, ev, true);
          break;
        }
        if (b.charge > 0) maxSp *= 0.35;
      }
      const accel = grounded ? PHYS.GROUND_ACCEL : PHYS.GROUND_ACCEL * PHYS.AIR_CONTROL;
      const tvx = wishX * maxSp;
      const tvz = wishZ * maxSp;
      if (grounded || wl > 0.01) {
        let dvx = tvx - b.vx;
        let dvz = tvz - b.vz;
        const dl = Math.hypot(dvx, dvz);
        const maxDv = (wl > 0.01 ? accel : grounded ? PHYS.FRICTION * Math.max(4, Math.hypot(b.vx, b.vz)) : 0) * dt;
        if (dl > maxDv && dl > 0) {
          dvx *= maxDv / dl;
          dvz *= maxDv / dl;
        }
        // In the air, never brake momentum below the current speed in the wish direction.
        if (!grounded) {
          const cur = Math.hypot(b.vx, b.vz);
          const nvx = b.vx + dvx;
          const nvz = b.vz + dvz;
          const nl = Math.hypot(nvx, nvz);
          if (nl < cur && cur > maxSp) {
            dvx = 0;
            dvz = 0;
          }
        }
        b.vx += dvx;
        b.vz += dvz;
      }
      // Jumps
      if (inp.jumpPressed && !(h.chargeJump && grounded)) {
        if (grounded || water) {
          b.vy = h.jump * (water ? 0.7 : 1);
          b.mode = "air";
          b.onGround = false;
          ev.jumped = true;
        } else if (h.swing) {
          const a = findSwingAnchor(world, b, h, inp.yaw, inp.pitch);
          if (a) {
            b.mode = "swing";
            b.ax = a.x;
            b.ay = a.y;
            b.az = a.z;
            b.rope = Math.max(10, len3(b.x - a.x, b.y + ht * 0.8 - a.y, b.z - a.z) * 0.95);
            ev.swingStart = true;
            integrate(b, world, r, ht, dt, ev);
            break;
          } else if (b.jumpsLeft > 0) {
            b.jumpsLeft--;
            b.vy = h.jump * 0.9;
            ev.jumped = true;
          }
        } else if (h.doubleJump && b.jumpsLeft > 0) {
          b.jumpsLeft--;
          b.vy = h.jump * 0.92;
          b.vx = b.vx * 0.6 + wishX * maxSp * 0.5;
          b.vz = b.vz * 0.6 + wishZ * maxSp * 0.5;
          ev.jumped = true;
        } else if (h.fly) {
          b.mode = "fly";
          b.vy = Math.max(b.vy, 4);
          break;
        }
      }
      // Gravity (glide / levitate reduce it)
      let g = PHYS.GRAVITY * gravityScale(b.y);
      if (b.floatT > 0) {
        b.floatT -= dt;
        g *= 0.25;
      }
      if (b.mode === "air") {
        b.vy -= g * dt;
        if (h.glide && inp.jump && b.vy < -3) b.vy = Math.max(b.vy, -3.5);
        if (water) b.vy = Math.max(b.vy, -2);
      }
      if (water && b.y < WORLD.WATER_Y - 0.6) b.vy += 30 * dt; // buoyancy
      b.vy = Math.max(b.vy, -PHYS.MAX_FALL);
      integrate(b, world, r, ht, dt, ev);
      // Start climbing when pushing into a wall
      if (h.climb && contacts.wallNX + contacts.wallNZ !== 0 && inp.fwd > 0.3 && (!b.onGround || inp.jump)) {
        const into = -(contacts.wallNX * fx + contacts.wallNZ * fz);
        if (into > 0.5) {
          b.mode = "climb";
          b.wnx = contacts.wallNX;
          b.wnz = contacts.wallNZ;
          b.vx = b.vz = 0;
        }
      }
      break;
    }
  }
  return ev;
}

function integrate(b: Body, world: CollisionWorld, r: number, ht: number, dt: number, ev: StepEvents, forceAir = false) {
  const vyBefore = b.vy;
  const wasGround = b.onGround && !forceAir;
  // Keep a grounded walker glued to the ground (small downward probe).
  const glue = b.mode === "ground" && !forceAir && b.vy <= 0 ? -0.25 : 0;
  world.move(b, r, ht, b.vx * dt, b.vy * dt + glue, b.vz * dt, wasGround, contacts);
  if (contacts.ground) {
    if (b.vy < 0) b.vy = 0;
    if (!b.onGround && vyBefore < -6) ev.landed = -vyBefore;
    if (b.leaping && b.mode !== "fly") {
      ev.landed = Math.max(ev.landed, 12);
      b.leaping = false;
    }
    b.onGround = true;
    b.jumpsLeft = 1;
    if (b.mode === "air") b.mode = "ground";
  } else {
    if (b.onGround && glue !== 0) {
      // Walked off a ledge: undo the probe.
      b.y -= glue;
    }
    b.onGround = false;
    if (b.mode === "ground") b.mode = "air";
  }
  if (contacts.ceiling && b.vy > 0) b.vy = 0;
  if (contacts.wallNX !== 0) b.vx = 0;
  if (contacts.wallNZ !== 0) b.vz = 0;
}

/** Wall contact from the most recent step (used by AI to decide to jump/climb). */
export function lastContacts(): Readonly<MoveContacts> {
  return contacts;
}

// ---------------------------------------------------------------------------
// Movement abilities and knockback
// ---------------------------------------------------------------------------

/** Burst of speed along a direction for ~0.3 s. */
export function applyDash(b: Body, dir: Vec3, distance: number, keepVertical: boolean) {
  const t = 0.3;
  b.vx = (dir.x * distance) / t;
  b.vy = keepVertical || b.mode === "fly" ? (dir.y * distance) / t : Math.max(0, (dir.y * distance) / t) * 0.4;
  b.vz = (dir.z * distance) / t;
  b.dashT = t;
  b.pullT = 0;
  if (b.mode === "swing" || b.mode === "climb") b.mode = "air";
}

/** Instant teleport, stopping short of walls. Returns the distance moved. */
export function applyBlink(b: Body, world: CollisionWorld, h: HeroConfig, dir: Vec3, distance: number): number {
  const midY = b.y + h.height * 0.5;
  const hit = world.raycast(b.x, midY, b.z, dir.x, dir.y, dir.z, distance);
  let d = hit ? Math.max(0, hit.dist - h.radius - 0.6) : distance;
  for (; d > 0.5; d -= 1) {
    const nx = b.x + dir.x * d;
    const ny = Math.max(world.ground(b.x + dir.x * d, b.z + dir.z * d), b.y + dir.y * d);
    const nz = b.z + dir.z * d;
    if (!world.overlap(nx, ny, nz, h.radius, h.height)) {
      b.x = nx;
      b.y = ny;
      b.z = nz;
      b.vx *= 0.2;
      b.vy = Math.max(0, b.vy * 0.2);
      b.vz *= 0.2;
      if (b.mode === "swing" || b.mode === "climb") b.mode = "air";
      return d;
    }
  }
  return 0;
}

/** Fire a line and reel toward the hit point. Returns null when nothing is in reach. */
export function applyGrapple(b: Body, world: CollisionWorld, h: HeroConfig, dir: Vec3, distance: number): Vec3 | null {
  const eyeY = b.y + h.height * 0.85;
  const hit = world.raycast(b.x, eyeY, b.z, dir.x, dir.y, dir.z, distance);
  if (!hit || hit.dist < 4) return null;
  // Aim slightly back out of the surface so we land on/next to it.
  b.px = hit.x + hit.nx * (h.radius + 0.4);
  b.py = hit.y + hit.ny * 0.5 + (hit.ny > 0.5 ? 0.2 : 0);
  b.pz = hit.z + hit.nz * (h.radius + 0.4);
  b.pullT = 1.8;
  b.dashT = 0;
  if (b.mode !== "fly") b.mode = "air";
  b.onGround = false;
  return { x: hit.x, y: hit.y, z: hit.z };
}

/** Ballistic leap to a target point (Meteor Leap). */
export function applyLeap(b: Body, tx: number, ty: number, tz: number) {
  const dx = tx - b.x;
  const dz = tz - b.z;
  const dh = Math.hypot(dx, dz);
  const T = clamp(dh / 42, 0.7, 1.7);
  const g = PHYS.GRAVITY;
  b.vx = dx / T;
  b.vz = dz / T;
  b.vy = (ty - b.y + 0.5 * g * T * T) / T;
  b.mode = "air";
  b.onGround = false;
  b.leaping = true;
  b.dashT = 0;
  b.pullT = 0;
}

/** Launch pad: fly along waypoints at `speed`, then drift with `nudge`. */
export function applyLaunch(b: Body, path: readonly Vec3[], speed: number, nudge: Vec3) {
  if (path.length === 0) return;
  b.px = path[0].x;
  b.py = path[0].y;
  b.pz = path[0].z;
  b.route = path.slice(1).map((p) => ({ x: p.x, y: p.y, z: p.z }));
  b.pullSp = speed;
  b.pullT = 60;
  b.nvx = nudge.x;
  b.nvy = nudge.y;
  b.nvz = nudge.z;
  b.dashT = 0;
  b.leaping = false;
  if (b.mode !== "fly") b.mode = "air";
  b.onGround = false;
}

export function applyLevitate(b: Body, impulse: number) {
  b.vy = Math.max(b.vy, impulse);
  b.floatT = 3;
  if (b.mode !== "fly") b.mode = "air";
  b.onGround = false;
}

/** Knockback impulse (already divided by mass by the caller). */
export function applyImpulse(b: Body, x: number, y: number, z: number) {
  b.vx += x;
  b.vy += y;
  b.vz += z;
  if (y > 2 && b.mode !== "fly") {
    b.mode = "air";
    b.onGround = false;
  }
  if (b.mode === "swing" || b.mode === "climb") b.mode = "air";
  b.dashT = 0;
  b.pullT = 0;
}
