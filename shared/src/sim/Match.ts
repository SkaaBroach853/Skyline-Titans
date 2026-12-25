// Authoritative SKYLINE TITANS simulation: heroes, abilities, projectiles,
// lingering areas, status effects, knockouts, respawns, AI heroes, rogue
// machines, credits and every game mode. Runs on the server; contains no
// rendering code. Human heroes are moved by their clients (validated here);
// AI heroes and machines are moved by this simulation.
import { COMBAT, CREDITS, NET, PHYS, WORLD } from "../constants";
import { ALL_SLOTS, HEROES, HERO_IDS, type Ability, type HeroConfig, type HeroId, type Slot, type StatusApply } from "../config/heroes";
import { DIFFICULTY, MACHINES, MODES, siegeWave, type DifficultyConfig, type MachineConfig, type MachineKind, type MatchSettings, type ModeConfig } from "../config/modes";
import { DEG, Rng, clamp, dirFromYawPitch, len3, segSegDist2, v3, wrapAngle, type Vec3 } from "../math";
import { getCity, padAt } from "../world/city";
import { allStructures, collapseBoxes, restoreBoxes, structureBounds, structureInfo, structureOf } from "../world/structures";
import { VEHICLE, forwardSpeed, knockVehicle, newVehicleBody, parkingSpots, stepVehicle, uprightVehicle, NO_DRIVE, type VehicleBody } from "./vehicles";
import type { CollisionWorld } from "../world/collision";
import { TRAFFIC, trafficColor, trafficDrive, trafficSpawn, type TrafficAI } from "./traffic";
import { CIV, newCiv, scare, shove, stepCiv, type Civ } from "./civilians";
import {
  applyBlink,
  applyDash,
  applyGrapple,
  applyImpulse,
  applyLeap,
  applyLevitate,
  lastContacts,
  newBody,
  stepBody,
  type Body,
  type MoveInput,
  type MoveMode,
  type MoveMods,
} from "./physics";
import { FLAG, type AreaView, type HeroView, type MachineView, type MatchResult, type MatchView, type ProjView, type SimEvent, type VehicleView } from "./types";

// ---------------------------------------------------------------------------
// Internal entity types
// ---------------------------------------------------------------------------
interface Status {
  slow: number;
  slowPow: number;
  freeze: number;
  snare: number;
  stun: number;
  burn: number;
  burnDps: number;
  burnBy: string;
}
interface Buffs {
  rampage: number;
  overclock: number;
  cloak: number;
  shield: number;
}
interface BotBrain {
  target: string | null;
  thinkT: number;
  reactT: number;
  strafe: number;
  strafeT: number;
  stuckT: number;
  lastX: number;
  lastZ: number;
  wander: Vec3 | null;
  jumpHeld: number;
}

export interface SimHero extends HeroView {
  cfg: HeroConfig;
  body: Body;
  input: MoveInput;
  status: Status;
  buffs: Buffs;
  cds: Record<Slot, number>;
  dmgLog: Map<string, { dmg: number; t: number }>;
  protect: number;
  channel: { slot: Slot; t: number } | null;
  pendingLeap: { t: number; a: Ability } | null;
  /** Extra displacement the server accepts from this client (movement abilities, knockback). */
  allowance: number;
  minuteT: number;
  brain: BotBrain | null;
  /** Seconds of launch-pad flight the server still accepts at launch speed. */
  launchT: number;
}

export interface SimVehicle extends VehicleView {
  body: VehicleBody;
  home: { x: number; y: number; z: number; yaw: number };
  color: number;
  /** Simulated by the server (not parked, not driven). */
  awake: boolean;
  restT: number;
  wreckT: number;
  lastBy: string;
  lastByT: number;
  ramLog: Map<string, number>;
  /** Traffic car: driven by the city AI while `ai` is set. */
  traffic: boolean;
  ai: TrafficAI | null;
  /** Seconds a traffic car has been without its AI (abandoned, knocked over). */
  idleT: number;
}

/**
 * Two cars overlap: each is a capsule along its heading (about 4.6 x 2 m),
 * so cars passing side by side in neighbouring lanes do not count as a crash.
 */
function carsTouch(a: VehicleBody, b: VehicleBody) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (dx * dx + dz * dz > 30) return false;
  const half = 1.3;
  const R = 2.0;
  const ax = -Math.sin(a.yaw) * half;
  const az = -Math.cos(a.yaw) * half;
  const bx = -Math.sin(b.yaw) * half;
  const bz = -Math.cos(b.yaw) * half;
  // closest points of segments [a - A, a + A] and [b - B, b + B] (sampled: cheap and plenty here)
  let best = Infinity;
  for (let i = -2; i <= 2; i++) {
    const px = a.x + (ax * i) / 2;
    const pz = a.z + (az * i) / 2;
    for (let j = -2; j <= 2; j++) {
      const qx = b.x + (bx * j) / 2 - px;
      const qz = b.z + (bz * j) / 2 - pz;
      best = Math.min(best, qx * qx + qz * qz);
    }
  }
  return best < R * R;
}

/** Target ids for things that are not heroes or machines. */
const CAR_ID = "#v";
const CIV_ID = "#c";

interface StructureState {
  dmg: number;
  hp: number;
  lastHit: number;
  lastFx: number;
  collapsed: boolean;
  downT: number;
}

/** Structures take this much more damage than heroes (explosives a bit more). */
const STRUCT_MUL = 2;
const STRUCT_AOE_MUL = 2.6;

interface SimMachine extends MachineView {
  cfg: MachineConfig;
  hcfg: HeroConfig;
  body: Body;
  status: Status;
  target: string | null;
  thinkT: number;
  fireT: number;
  stuckT: number;
  lastX: number;
  lastZ: number;
  orbit: number;
  wander: Vec3 | null;
  dmgMul: number;
  dmgLog: Map<string, { dmg: number; t: number }>;
}

interface SimProj extends ProjView {
  ownerTeam: number;
  damage: number;
  aoe: number;
  knock: number;
  knockUp: number;
  status?: StatusApply;
  gravity: number;
  homing: number;
  range: number;
  traveled: number;
  speed: number;
}

interface SimArea extends AreaView {
  owner: string;
  dps: number;
  pull: number;
  status?: StatusApply;
  tick: number;
}

const MACHINE_TEAM = 99;
/** Global spawn epoch counter: unique across matches so a restarted match always forces a client teleport. */
let EPOCH = 1;

function machineHeroCfg(m: MachineConfig): HeroConfig {
  return {
    ...HEROES.goliath,
    hp: m.hp,
    radius: m.radius,
    height: m.height,
    run: m.speed,
    sprint: m.speed * 1.4,
    jump: m.kind === "trooper" ? 15 : 12,
    doubleJump: false,
    fly: undefined,
    climb: false,
    swing: false,
    glide: false,
    chargeJump: false,
    mass: m.kind === "warden" ? 10 : m.kind === "brute" ? 3 : 1,
  };
}

const BOT_NAMES = ["Nova-7", "Kestrel", "Rook", "Vanta", "Ember", "Quill", "Atlas", "Juno", "Sable", "Onyx", "Pike", "Lumen", "Riot", "Halcyon", "Mako", "Zephyr"];

const tmpA = v3();
const tmpB = v3();
const tmpC = v3();
const tmpD = v3();

// ---------------------------------------------------------------------------
export class Match {
  readonly settings: MatchSettings;
  readonly mode: ModeConfig;
  readonly diff: DifficultyConfig;
  readonly rng: Rng;
  readonly heroes = new Map<string, SimHero>();
  readonly machines = new Map<string, SimMachine>();
  readonly projs = new Map<number, SimProj>();
  readonly areas = new Map<number, SimArea>();
  readonly match: MatchView;
  time = 0;

  private events: SimEvent[] = [];
  /** Every car in the city (index = car id). */
  readonly vehicles: SimVehicle[] = [];
  /** City pedestrians (index = id). */
  readonly civs: Civ[] = [];
  private cityRng: Rng;
  /** Damaged / collapsed structures by root box id. */
  readonly structures = new Map<number, StructureState>();
  private nextProj = 1;
  private nextArea = 1;
  private nextMachine = 1;
  private nextBot = 1;
  private pendingHits = new Map<string, { target: string; by: string; dmg: number; x: number; y: number; z: number }>();
  private flushT = 0;
  private spawnT = 0;
  private bossT = 0;
  private waveQueue: MachineKind[] = [];
  private waveActive = false;
  private result: MatchResult | null = null;

  constructor(
    settings: MatchSettings,
    readonly world: CollisionWorld,
  ) {
    this.settings = settings;
    this.mode = MODES[settings.mode];
    this.diff = DIFFICULTY[settings.difficulty];
    this.rng = new Rng(settings.seed);
    this.match = {
      mode: settings.mode,
      difficulty: settings.difficulty,
      phase: "playing",
      elapsed: 0,
      timeLeft: this.mode.timeLimit > 0 ? this.mode.timeLimit : -1,
      wave: 0,
      waves: this.mode.waves,
      lives: this.mode.id === "siege" ? 8 : -1,
      intermission: this.mode.id === "siege" ? 8 : 0,
      team0: 0,
      team1: 0,
      koLimit: this.mode.koLimit,
      endReason: "",
      winner: "",
    };
    this.bossT = 240;
    for (const spot of parkingSpots()) {
      const id = this.vehicles.length;
      const y = this.world.ground(spot.x, spot.z);
      const body = newVehicleBody(spot.x, y, spot.z, spot.yaw);
      this.vehicles.push({
        id,
        x: spot.x,
        y,
        z: spot.z,
        yaw: spot.yaw,
        pitch: 0,
        roll: 0,
        speed: 0,
        steer: 0,
        hp: VEHICLE.HP,
        driver: "",
        wrecked: false,
        flipped: false,
        body,
        home: { x: spot.x, y, z: spot.z, yaw: spot.yaw },
        color: spot.color,
        awake: false,
        restT: 0,
        wreckT: 0,
        lastBy: "",
        lastByT: 0,
        ramLog: new Map(),
        traffic: false,
        ai: null,
        idleT: 0,
      });
    }
    // Traffic: extra cars that drive the streets (ids after the parked ones).
    this.cityRng = new Rng((settings.seed ^ 0x5eed1) >>> 0);
    for (let k = 0; k < TRAFFIC.COUNT; k++) {
      const sp = trafficSpawn(this.cityRng);
      const id = this.vehicles.length;
      const y = this.world.ground(sp.x, sp.z);
      this.vehicles.push({
        id,
        x: sp.x,
        y,
        z: sp.z,
        yaw: sp.yaw,
        pitch: 0,
        roll: 0,
        speed: 0,
        steer: 0,
        hp: VEHICLE.HP,
        driver: "",
        wrecked: false,
        flipped: false,
        body: newVehicleBody(sp.x, y, sp.z, sp.yaw),
        home: { x: sp.x, y, z: sp.z, yaw: sp.yaw },
        color: trafficColor(k),
        awake: true,
        restT: 0,
        wreckT: 0,
        lastBy: "",
        lastByT: 0,
        ramLog: new Map(),
        traffic: true,
        ai: sp.ai,
        idleT: 0,
      });
    }
    for (let k = 0; k < CIV.COUNT; k++) this.civs.push(newCiv(k, this.cityRng, this.world));
  }

  // -------------------------------------------------------------------------
  // Players
  // -------------------------------------------------------------------------
  addHero(id: string, name: string, hero: HeroId, opts: { bot?: boolean; team?: number; level?: number } = {}): SimHero {
    const cfg = HEROES[hero];
    const team = opts.team ?? (this.mode.teams ? this.smallerTeam() : -1);
    const p: SimHero = {
      id,
      name,
      hero,
      team,
      bot: !!opts.bot,
      level: opts.level ?? 1,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,
      mode: "ground",
      ax: 0,
      ay: 0,
      az: 0,
      hp: cfg.hp,
      maxHp: cfg.hp,
      alive: true,
      respawn: 0,
      flags: 0,
      ult: 0,
      kills: 0,
      deaths: 0,
      assists: 0,
      score: 0,
      earned: 0,
      cdP: 0,
      cdS: 0,
      cdK: 0,
      epoch: 0,
      cfg,
      body: newBody(),
      input: { fwd: 0, right: 0, jump: false, jumpPressed: false, sprint: false, down: false, flyToggle: false, yaw: 0, pitch: 0 },
      status: { slow: 0, slowPow: 0, freeze: 0, snare: 0, stun: 0, burn: 0, burnDps: 0, burnBy: "" },
      buffs: { rampage: 0, overclock: 0, cloak: 0, shield: 0 },
      cds: { primary: 0, secondary: 0, skill: 0, ultimate: 0, power: 0 },
      dmgLog: new Map(),
      protect: 0,
      channel: null,
      pendingLeap: null,
      allowance: 0,
      minuteT: 0,
      launchT: 0,
      vehicle: -1,
      brain: opts.bot ? { target: null, thinkT: 0, reactT: 0, strafe: 1, strafeT: 0, stuckT: 0, lastX: 0, lastZ: 0, wander: null, jumpHeld: 0 } : null,
    };
    this.heroes.set(id, p);
    this.respawnHero(p, false);
    if (!p.bot) this.balanceBots();
    return p;
  }

  removeHero(id: string) {
    const p = this.heroes.get(id);
    if (!p) return;
    this.ejectDriver(p, false);
    this.heroes.delete(id);
    if (!p.bot) this.balanceBots();
  }

  /** Change hero (on respawn or immediately when KO'd). */
  switchHero(id: string, hero: HeroId) {
    const p = this.heroes.get(id);
    if (!p || p.hero === hero) return;
    p.hero = hero;
    p.cfg = HEROES[hero];
    p.maxHp = p.cfg.hp;
    p.ult = 0;
    if (p.alive) {
      // Swapping while alive counts as a redeploy.
      this.respawnHero(p, true);
    }
  }

  get humans() {
    let n = 0;
    for (const p of this.heroes.values()) if (!p.bot) n++;
    return n;
  }

  private smallerTeam() {
    let a = 0;
    let b = 0;
    for (const p of this.heroes.values()) {
      if (p.team === 0) a++;
      else if (p.team === 1) b++;
    }
    return a <= b ? 0 : 1;
  }

  /** Keep the room topped up with AI heroes (and remove extras as humans join). */
  balanceBots() {
    if (this.match.phase !== "playing") return;
    const want = this.mode.botFill;
    let total = this.heroes.size;
    // Remove bots while over capacity
    for (const p of [...this.heroes.values()]) {
      if (total <= want || !p.bot) continue;
      if (this.humans >= want) {
        this.heroes.delete(p.id);
        total--;
      } else if (total > want) {
        this.heroes.delete(p.id);
        total--;
      }
    }
    while (total < want && total < NET.MAX_PLAYERS) {
      const id = `bot${this.nextBot++}`;
      const hero = this.rng.pick(HERO_IDS);
      const name = this.botName();
      this.addHero(id, name, hero, { bot: true, level: 1 + this.rng.int(0, 20) });
      total++;
    }
  }

  /** A bot name no current hero uses (falls back to a numbered one). */
  private botName(): string {
    const used = new Set([...this.heroes.values()].map((h) => h.name.toLowerCase()));
    const free = BOT_NAMES.filter((n) => !used.has(n.toLowerCase()));
    return free.length ? this.rng.pick(free) : `Unit-${this.nextBot}`;
  }

  /** Rename any AI hero called `name`, so a joining player can keep it. */
  freeName(name: string) {
    for (const h of this.heroes.values()) {
      if (h.bot && h.name.toLowerCase() === name.toLowerCase()) h.name = this.botName();
    }
  }

  // -------------------------------------------------------------------------
  // Human pose input (client-predicted movement, validated here)
  // -------------------------------------------------------------------------
  validatePose(p: SimHero, x: number, y: number, z: number, dt: number): { x: number; y: number; z: number; corrected: boolean } {
    const cfg = p.cfg;
    const rooted = p.status.freeze > 0 || p.status.stun > 0 || p.status.snare > 0;
    const mods = this.modsFor(p);
    let maxSp = Math.max(cfg.sprint, cfg.fly ? cfg.fly.boost : 0, 26) * mods.speedMul * 1.35 + 10;
    if (p.vehicle >= 0) maxSp = Math.max(maxSp, VEHICLE.NITRO_SPEED * 1.35 + 12);
    // Launch pads fire heroes toward the orbital station at up to 260 m/s.
    if (padAt(p.x, p.y, p.z)) p.launchT = 16;
    if (p.launchT > 0) {
      p.launchT -= Math.max(0.05, dt);
      maxSp = Math.max(maxSp, 300);
    }
    if (rooted && p.vehicle < 0) maxSp = 2;
    const budget = maxSp * Math.max(0.05, dt) + p.allowance + 1;
    let dx = x - p.x;
    let dy = y - p.y;
    let dz = z - p.z;
    const d = len3(dx, dy, dz);
    let corrected = false;
    // Falling is always allowed (gravity), everything else is budgeted.
    const fall = Math.max(0, -dy);
    if (d - Math.min(fall, PHYS.MAX_FALL * Math.max(0.05, dt) + 2) > budget) {
      const k = budget / d;
      dx *= k;
      dy *= k;
      dz *= k;
      corrected = true;
    }
    const nx = p.x + dx;
    const ny = p.y + dy;
    const nz = p.z + dz;
    const midA = { x: p.x, y: p.y + cfg.height * 0.5, z: p.z };
    const midB = { x: nx, y: ny + cfg.height * 0.5, z: nz };
    if (d > 0.05 && this.world.segmentBlocked(midA, midB)) {
      return { x: p.x, y: p.y, z: p.z, corrected: true };
    }
    const vr = p.vehicle >= 0 ? VEHICLE.RADIUS * 0.6 : cfg.radius * 0.6;
    const vh = p.vehicle >= 0 ? VEHICLE.HEIGHT - 0.6 : Math.max(0.4, cfg.height - 0.6);
    if (this.world.overlap(nx, ny + 0.3, nz, vr, vh)) {
      return { x: p.x, y: p.y, z: p.z, corrected: true };
    }
    if (ny < this.world.ground(nx, nz) - 1) return { x: nx, y: this.world.ground(nx, nz), z: nz, corrected: true };
    // Spend allowance proportionally to what was used.
    p.allowance = Math.max(0, p.allowance - Math.max(0, d - maxSp * dt));
    return { x: nx, y: ny, z: nz, corrected };
  }

  setPose(
    id: string,
    pose: { x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw: number; pitch: number; mode: MoveMode; ground: boolean; ax?: number; ay?: number; az?: number },
  ) {
    const p = this.heroes.get(id);
    if (!p) return;
    p.x = p.body.x = pose.x;
    p.y = p.body.y = pose.y;
    p.z = p.body.z = pose.z;
    p.vx = p.body.vx = clamp(pose.vx, -300, 300);
    p.vy = p.body.vy = clamp(pose.vy, -300, 300);
    p.vz = p.body.vz = clamp(pose.vz, -300, 300);
    p.yaw = wrapAngle(pose.yaw);
    p.pitch = clamp(pose.pitch, -1.5, 1.5);
    if (p.vehicle >= 0) {
      // On-foot poses sent before the client noticed it got in are stale.
      if (pose.mode !== "drive") return;
      // Driving: the pose is the car's; ax/ay/az carry steer, pitch and roll.
      const v = this.vehicles[p.vehicle];
      const b = v.body;
      b.x = pose.x;
      b.y = pose.y;
      b.z = pose.z;
      b.vx = p.vx;
      b.vy = p.vy;
      b.vz = p.vz;
      b.yaw = p.yaw;
      b.steer = clamp(pose.ax ?? 0, -1, 1);
      b.pitch = clamp(pose.ay ?? 0, -4, 4);
      b.roll = clamp(pose.az ?? 0, -4, 4);
      b.onGround = pose.ground;
      b.flipped = Math.abs(b.roll) > 2;
      p.mode = "drive";
      p.body.mode = "drive";
      return;
    }
    p.mode = pose.mode === "drive" ? "air" : pose.mode;
    p.body.mode = p.mode;
    p.body.onGround = pose.ground;
    if (pose.mode === "swing" && pose.ax !== undefined) {
      p.ax = pose.ax;
      p.ay = pose.ay ?? 0;
      p.az = pose.az ?? 0;
    }
    // Pending leap slam for a human Goliath resolves on touchdown.
    if (p.pendingLeap && p.pendingLeap.t > 0.4 && pose.ground) this.resolveLeap(p);
  }

  // -------------------------------------------------------------------------
  // Casting
  // -------------------------------------------------------------------------
  /**
   * Cast an ability toward a world-space aim point. Returns false (and emits
   * a "denied" event) when the cast is not allowed.
   */
  cast(id: string, slot: Slot, tx: number, ty: number, tz: number): boolean {
    const p = this.heroes.get(id);
    if (!p || !ALL_SLOTS.includes(slot)) return false;
    const deny = (reason: string) => {
      this.emit({ t: "denied", id, slot, reason });
      return false;
    };
    if (this.match.phase !== "playing") return deny("ended");
    if (!p.alive) return deny("ko");
    if (p.status.freeze > 0 || p.status.stun > 0) return deny("disabled");
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return deny("aim");
    if (p.vehicle >= 0) return deny("driving");
    const ab = p.cfg.abilities[slot];
    if (!ab) return deny("slot");
    const a = ab;
    if (slot === "ultimate") {
      if (p.ult < COMBAT.ULT_MAX - 0.01) return deny("charge");
      p.ult = 0;
    } else {
      if (p.cds[slot] > COMBAT.CAST_TOLERANCE) return deny("cooldown");
      p.cds[slot] = a.cooldown;
    }
    if (p.channel) p.channel = null;
    p.protect = 0;

    // Origin: the hero's hands; direction toward the aim point.
    const h = p.cfg.height * this.sizeMul(p);
    const ox = p.x - Math.cos(p.yaw) * 0;
    const oy = p.y + h * 0.72;
    const oz = p.z;
    let dx = tx - ox;
    let dy = ty - oy;
    let dz = tz - oz;
    let dl = len3(dx, dy, dz);
    if (dl < 0.5) {
      dirFromYawPitch(p.yaw, p.pitch, tmpA);
      dx = tmpA.x;
      dy = tmpA.y;
      dz = tmpA.z;
      dl = 1;
    }
    const dir = { x: dx / dl, y: dy / dl, z: dz / dl };
    const range = a.range ?? 200;
    const aimDist = Math.min(dl, range);
    const aimX = ox + dir.x * aimDist;
    const aimY = oy + dir.y * aimDist;
    const aimZ = oz + dir.z * aimDist;
    this.emit({ t: "cast", id, hero: p.hero, slot, x: ox, y: oy, z: oz, tx: aimX, ty: aimY, tz: aimZ });
    // superpowers going off in the street: bystanders run
    if (p.y < 40) scare(this.civs, p.x, p.z, 26, this.cityRng);
    const key = `${p.hero}:${slot}`;
    const dmgMul = this.damageMul(p);

    switch (a.kind) {
      case "projectile": {
        const n = a.count ?? 1;
        const spread = (a.spread ?? 0) * DEG;
        for (let i = 0; i < n; i++) {
          const off = (i - (n - 1) / 2) * spread;
          const d = rotateYaw(dir, off, tmpB);
          this.spawnProj(p.id, p.team, key, ox + d.x * 0.8, oy + d.y * 0.8, oz + d.z * 0.8, d, a.speed ?? 100, {
            damage: (a.damage ?? 0) * dmgMul,
            aoe: a.radius ?? 0,
            knock: a.knock ?? 0,
            knockUp: a.knockUp ?? 0,
            status: a.status,
            gravity: a.gravity ?? 0,
            homing: a.homing ?? 0,
            range,
            r: a.projRadius ?? 0.4,
          });
        }
        break;
      }
      case "hitscan":
        this.hitscan(p, key, ox, oy, oz, dir, range, (a.damage ?? 0) * dmgMul, a.chain ?? 0);
        break;
      case "melee":
      case "cone": {
        const reach = a.kind === "melee" ? (a.range ?? 4) : (a.radius ?? 12);
        const arc = (a.arc ?? 70) * DEG * 0.5;
        this.forTargets(p.id, (tid, t) => {
          const ex = t.x - p.x;
          const ez = t.z - p.z;
          const ey = t.y + t.h * 0.5 - (p.y + h * 0.5);
          const d = Math.hypot(ex, ez);
          if (d > reach + t.r || Math.abs(ey) > reach * 0.6 + t.h) return;
          const ang = Math.abs(wrapAngle(Math.atan2(-ex, -ez) - Math.atan2(-dir.x, -dir.z)));
          if (d > t.r + 1 && ang > arc) return;
          const kx = d > 0.01 ? ex / d : dir.x;
          const kz = d > 0.01 ? ez / d : dir.z;
          this.damage(tid, (a.damage ?? 0) * dmgMul, p.id, t.x, t.y + t.h * 0.6, t.z, false);
          this.knock(tid, kx * (a.knock ?? 0), a.knockUp ?? 0, kz * (a.knock ?? 0));
          if (a.status) this.applyStatus(tid, a.status, p.id);
        });
        if (a.kind === "cone") this.emit({ t: "explode", key, x: ox + dir.x * reach * 0.5, y: oy, z: oz + dir.z * reach * 0.5, r: reach });
        break;
      }
      case "aoe": {
        const cx = a.at === "target" ? aimX : p.x;
        const cy = a.at === "target" ? aimY : p.y + h * 0.5;
        const cz = a.at === "target" ? aimZ : p.z;
        if (a.duration && a.duration > 0) {
          // Snap target areas to the ground below the aim point.
          const gy = a.at === "target" ? this.world.surfaceBelow(cx, cz, cy + 2, 0) : cy;
          this.spawnArea(p.id, key, cx, Math.max(gy, cy - 30), cz, a.radius ?? 10, ((a.damage ?? 0) * dmgMul) / a.duration, a.duration, a.pull ?? 0, a.status);
        } else {
          this.areaBlast(p.id, key, cx, cy, cz, a.radius ?? 10, (a.damage ?? 0) * dmgMul, a.knock ?? 0, a.knockUp ?? 0, a.status);
        }
        break;
      }
      case "dash": {
        const dist = a.distance ?? 30;
        if (a.pathDamage) {
          const hit = this.world.raycast(p.x, p.y + 1, p.z, dir.x, 0, dir.z, dist);
          const L = hit ? hit.dist : dist;
          tmpC.x = p.x;
          tmpC.y = p.y + 1;
          tmpC.z = p.z;
          tmpD.x = p.x + dir.x * L;
          tmpD.y = p.y + 1;
          tmpD.z = p.z + dir.z * L;
          this.forTargets(p.id, (tid, t) => {
            tmpA.x = t.x;
            tmpA.y = t.y;
            tmpA.z = t.z;
            tmpB.x = t.x;
            tmpB.y = t.y + t.h;
            tmpB.z = t.z;
            const rr = t.r + 2.5;
            if (segSegDist2(tmpC, tmpD, tmpA, tmpB) <= rr * rr) {
              this.damage(tid, (a.pathDamage ?? 0) * dmgMul, p.id, t.x, t.y + t.h * 0.6, t.z, false);
              this.knock(tid, dir.x * (a.knock ?? 10), 5, dir.z * (a.knock ?? 10));
            }
          });
        }
        if (p.bot) applyDash(p.body, dir, dist, !!p.cfg.fly);
        else p.allowance += dist * 1.4 + 6;
        break;
      }
      case "blink": {
        const x0 = p.x;
        const y0 = p.y;
        const z0 = p.z;
        if (p.bot) {
          applyBlink(p.body, this.world, p.cfg, dir, a.distance ?? 30);
          this.syncHeroFromBody(p);
          this.emit({ t: "blink", id, x0, y0, z0, x1: p.x, y1: p.y, z1: p.z });
        } else p.allowance += (a.distance ?? 30) + 6;
        break;
      }
      case "grapple": {
        if (p.bot) applyGrapple(p.body, this.world, p.cfg, dir, a.distance ?? 70);
        else p.allowance += (a.distance ?? 70) * 1.3 + 8;
        break;
      }
      case "leap": {
        p.pendingLeap = { t: 0, a };
        if (p.bot) {
          const reach = Math.min(dl, a.distance ?? 70);
          applyLeap(p.body, ox + dir.x * reach, this.world.surfaceBelow(ox + dir.x * reach, oz + dir.z * reach, oy + dir.y * reach + 4, 0.5), oz + dir.z * reach);
        } else p.allowance += (a.distance ?? 70) * 1.5 + 12;
        break;
      }
      case "levitate":
        if (p.bot) applyLevitate(p.body, a.distance ?? 25);
        else p.allowance += (a.distance ?? 25) * 1.6 + 6;
        break;
      case "buff": {
        const t = a.duration ?? 5;
        if (a.buff === "rampage") p.buffs.rampage = t;
        else if (a.buff === "overclock") p.buffs.overclock = t;
        else if (a.buff === "cloak") p.buffs.cloak = t;
        else if (a.buff === "shield") p.buffs.shield = t;
        if (a.buff === "overclock" || a.buff === "rampage") p.allowance += 30;
        break;
      }
      case "heal": {
        const r = a.radius ?? 12;
        for (const o of this.heroes.values()) {
          if (!o.alive) continue;
          if (o.id !== p.id && !this.allied(p, o)) continue;
          if (len3(o.x - p.x, o.y - p.y, o.z - p.z) > r) continue;
          const amt = Math.min(o.maxHp - o.hp, a.heal ?? 50);
          o.hp += amt;
          if (amt > 0) this.emit({ t: "heal", id: o.id, amount: Math.round(amt), x: o.x, y: o.y + o.cfg.height, z: o.z });
        }
        if (a.damage) this.areaBlast(p.id, key, p.x, p.y + h * 0.5, p.z, r, a.damage * dmgMul, 10, 6, undefined);
        else this.emit({ t: "explode", key, x: p.x, y: p.y + h * 0.5, z: p.z, r });
        break;
      }
      case "beam":
        p.channel = { slot, t: a.duration ?? 2 };
        break;
      case "burst": {
        const n = a.count ?? 12;
        for (let i = 0; i < n; i++) {
          const ang = (i / n) * Math.PI * 2;
          const d = { x: Math.cos(ang), y: 0.05, z: Math.sin(ang) };
          this.spawnProj(p.id, p.team, key, p.x + d.x, oy, p.z + d.z, d, a.speed ?? 80, {
            damage: (a.damage ?? 20) * dmgMul,
            aoe: 0,
            knock: 8,
            knockUp: 3,
            gravity: 0,
            homing: 0,
            range,
            r: a.projRadius ?? 0.4,
          });
        }
        break;
      }
    }
    // Attacking breaks spawn protection.
    p.protect = 0;
    return true;
  }

  private resolveLeap(p: SimHero) {
    const pl = p.pendingLeap;
    if (!pl) return;
    p.pendingLeap = null;
    const a = pl.a;
    this.areaBlast(p.id, `${p.hero}:skill`, p.x, p.y + 1, p.z, a.radius ?? 9, (a.damage ?? 60) * this.damageMul(p), a.knock ?? 20, a.knockUp ?? 8, a.status);
  }

  // -------------------------------------------------------------------------
  // Combat helpers
  // -------------------------------------------------------------------------
  private allied(a: SimHero, b: SimHero) {
    if (a.id === b.id) return true;
    if (this.mode.teams) return a.team === b.team;
    return !this.mode.pvp;
  }

  /** Can entity a damage entity b? */
  hostile(aId: string, bId: string): boolean {
    if (aId === bId) return false;
    const am = this.machines.has(aId);
    const bm = this.machines.has(bId);
    if (am && bm) return false;
    if (am || bm) return true;
    const a = this.heroes.get(aId);
    const b = this.heroes.get(bId);
    if (!a || !b) return false;
    if (!this.mode.pvp) return false;
    if (this.mode.teams) return a.team !== b.team;
    return true;
  }

  /** Iterate damageable entities hostile to `by`. */
  private forTargets(by: string, fn: (id: string, t: { x: number; y: number; z: number; r: number; h: number; hero: SimHero | null }) => void, cars = true) {
    if (cars) {
      for (const v of this.vehicles) {
        if (v.wrecked) continue;
        if (v.driver && (v.driver === by || !this.hostile(by, v.driver))) continue;
        fn(CAR_ID + v.id, { x: v.body.x, y: v.body.y, z: v.body.z, r: 1.9, h: 1.6, hero: null });
      }
    }
    for (const c of this.civs) {
      if (c.st >= 2) continue;
      fn(CIV_ID + c.id, { x: c.x, y: c.y, z: c.z, r: CIV.RADIUS + 0.15, h: CIV.HEIGHT, hero: null });
    }
    for (const o of this.heroes.values()) {
      if (!o.alive || o.vehicle >= 0 || !this.hostile(by, o.id)) continue;
      const s = this.sizeMul(o);
      fn(o.id, { x: o.x, y: o.y, z: o.z, r: o.cfg.radius * s, h: o.cfg.height * s, hero: o });
    }
    for (const m of [...this.machines.values()]) {
      if (m.hp <= 0 || !this.hostile(by, m.id)) continue;
      fn(m.id, { x: m.x, y: m.y, z: m.z, r: m.cfg.radius, h: m.cfg.height, hero: null });
    }
  }

  private sizeMul(p: SimHero) {
    return p.buffs.rampage > 0 ? 1.3 : 1;
  }

  private damageMul(p: SimHero) {
    return (p.buffs.rampage > 0 ? 1.6 : 1) * (p.buffs.cloak > 0 ? 1.5 : 1);
  }

  modsFor(p: SimHero): MoveMods {
    let sp = 1;
    if (p.status.slow > 0) sp *= 1 - p.status.slowPow;
    if (p.buffs.rampage > 0) sp *= 1.3;
    if (p.buffs.overclock > 0) sp *= 1.6;
    return { speedMul: sp, rooted: p.status.freeze > 0 || p.status.stun > 0 || p.status.snare > 0, sizeMul: this.sizeMul(p) };
  }

  /** Apply damage. `quiet` damage (DoT, beams) is batched into fewer hit events. */
  damage(targetId: string, amount: number, by: string, x: number, y: number, z: number, quiet: boolean) {
    if (amount <= 0 || this.match.phase !== "playing") return;
    const attacker = this.heroes.get(by);
    const am = this.machines.get(by);
    if (am) amount *= am.dmgMul;
    if (targetId.charCodeAt(0) === 35 /* # */) {
      const idx = Number(targetId.slice(2));
      if (targetId.startsWith(CAR_ID)) this.damageVehicle(idx, amount, by);
      else this.damageCiv(idx, amount, by, x, y, z);
      return;
    }
    const p = this.heroes.get(targetId);
    if (p) {
      if (!p.alive || p.protect > 0) return;
      if (p.buffs.rampage > 0) amount *= 0.5;
      if (p.buffs.shield > 0) amount *= 0.3;
      amount = Math.min(amount, p.hp);
      p.hp -= amount;
      p.dmgLog.set(by, { dmg: (p.dmgLog.get(by)?.dmg ?? 0) + amount, t: this.time });
      if (p.channel && amount > 30) p.channel = null;
    } else {
      const m = this.machines.get(targetId);
      if (!m || m.hp <= 0) return;
      amount = Math.min(amount, m.hp);
      m.hp -= amount;
      m.dmgLog.set(by, { dmg: (m.dmgLog.get(by)?.dmg ?? 0) + amount, t: this.time });
      if (!m.target || this.rng.chance(0.3)) m.target = by;
    }
    if (attacker && attacker.id !== targetId) attacker.ult = Math.min(COMBAT.ULT_MAX, attacker.ult + amount * COMBAT.ULT_PER_DAMAGE);
    if (quiet) {
      const k = `${targetId}|${by}`;
      const e = this.pendingHits.get(k);
      if (e) {
        e.dmg += amount;
        e.x = x;
        e.y = y;
        e.z = z;
      } else this.pendingHits.set(k, { target: targetId, by, dmg: amount, x, y, z });
    } else this.emit({ t: "hit", target: targetId, by, dmg: Math.max(1, Math.round(amount)), x, y, z });

    if (p && p.hp <= 0.5) this.koHero(p, by);
    else {
      const m = this.machines.get(targetId);
      if (m && m.hp <= 0.5) this.koMachine(m, by);
    }
  }

  private knock(targetId: string, x: number, y: number, z: number) {
    if (x === 0 && y === 0 && z === 0) return;
    if (targetId.charCodeAt(0) === 35 /* # */) {
      const idx = Number(targetId.slice(2));
      if (targetId.startsWith(CAR_ID)) this.knockCar(this.vehicles[idx], x * 1.8, y * 1.8 + 2, z * 1.8, "");
      else {
        const c = this.civs[idx];
        if (c && c.st < 3) shove(c, x * 0.9, y * 0.9 + 1.5, z * 0.9);
      }
      return;
    }
    const p = this.heroes.get(targetId);
    if (p) {
      if (!p.alive) return;
      const mass = p.cfg.mass * (p.buffs.rampage > 0 ? 2 : 1);
      const ix = x / mass;
      const iy = y / Math.max(1, mass * 0.7);
      const iz = z / mass;
      if (p.bot) applyImpulse(p.body, ix, iy, iz);
      else {
        p.allowance += len3(ix, iy, iz) * 1.6 + 3;
        this.emit({ t: "impulse", id: p.id, x: ix, y: iy, z: iz });
      }
      return;
    }
    const m = this.machines.get(targetId);
    if (m) {
      const mass = m.hcfg.mass;
      applyImpulse(m.body, x / mass, y / mass, z / mass);
    }
  }

  private applyStatus(targetId: string, s: StatusApply, by: string) {
    const st = this.heroes.get(targetId)?.status ?? this.machines.get(targetId)?.status;
    if (!st) return;
    const boss = this.machines.get(targetId)?.kind === "warden";
    const t = boss && s.kind !== "burn" && s.kind !== "slow" ? s.time * 0.25 : s.time;
    switch (s.kind) {
      case "slow":
        st.slow = Math.max(st.slow, t);
        st.slowPow = Math.max(st.slowPow, s.power ?? 0.3);
        break;
      case "freeze":
        st.freeze = Math.max(st.freeze, t);
        break;
      case "snare":
        st.snare = Math.max(st.snare, t);
        break;
      case "stun":
        st.stun = Math.max(st.stun, t);
        break;
      case "burn":
        st.burn = Math.max(st.burn, t);
        st.burnDps = Math.max(st.burnDps, s.power ?? 8);
        st.burnBy = by;
        break;
    }
  }

  private areaBlast(owner: string, key: string, x: number, y: number, z: number, radius: number, damage: number, knock: number, knockUp: number, status?: StatusApply) {
    this.emit({ t: "explode", key, x, y, z, r: radius });
    scare(this.civs, x, z, radius * 3 + 20, this.cityRng);
    this.blastStructures(x, y, z, radius, damage, owner);
    this.forTargets(owner, (tid, t) => {
      const cx = t.x - x;
      const cy = t.y + t.h * 0.5 - y;
      const cz = t.z - z;
      const d = len3(cx, cy, cz);
      if (d > radius + t.r) return;
      const f = 1 - 0.4 * clamp(d / radius, 0, 1);
      this.damage(tid, damage * f, owner, t.x, t.y + t.h * 0.6, t.z, false);
      const hd = Math.hypot(cx, cz) || 1;
      this.knock(tid, (cx / hd) * knock * f, knockUp * f + (knock > 0 ? 3 : 0), (cz / hd) * knock * f);
      if (status) this.applyStatus(tid, status, owner);
    });
  }

  private hitscan(p: SimHero, key: string, ox: number, oy: number, oz: number, dir: Vec3, range: number, damage: number, chain: number) {
    const wall = this.world.raycast(ox, oy, oz, dir.x, dir.y, dir.z, range);
    const maxD = wall ? wall.dist : range;
    let best: { id: string; d: number; x: number; y: number; z: number } | null = null;
    tmpC.x = ox;
    tmpC.y = oy;
    tmpC.z = oz;
    tmpD.x = ox + dir.x * maxD;
    tmpD.y = oy + dir.y * maxD;
    tmpD.z = oz + dir.z * maxD;
    this.forTargets(p.id, (tid, t) => {
      tmpA.x = t.x;
      tmpA.y = t.y + t.r;
      tmpA.z = t.z;
      tmpB.x = t.x;
      tmpB.y = t.y + Math.max(t.r, t.h - t.r);
      tmpB.z = t.z;
      const rr = t.r + 0.35;
      if (segSegDist2(tmpC, tmpD, tmpA, tmpB) > rr * rr) return;
      const along = (t.x - ox) * dir.x + (t.y + t.h * 0.5 - oy) * dir.y + (t.z - oz) * dir.z;
      if (along < 0) return;
      if (!best || along < best.d) best = { id: tid, d: along, x: t.x, y: t.y + t.h * 0.55, z: t.z };
    });
    const hit = best as { id: string; d: number; x: number; y: number; z: number } | null;
    const end = hit ? { x: ox + dir.x * hit.d, y: oy + dir.y * hit.d, z: oz + dir.z * hit.d } : { x: tmpD.x, y: tmpD.y, z: tmpD.z };
    this.emit({ t: "beam", key, by: p.id, x0: ox, y0: oy, z0: oz, x1: end.x, y1: end.y, z1: end.z });
    if (!hit) {
      if (wall) this.hitStructure(wall.box, damage * STRUCT_MUL, wall.x, wall.y, wall.z, wall.nx, wall.ny, wall.nz, p.id);
      return;
    }
    this.damage(hit.id, damage, p.id, hit.x, hit.y, hit.z, false);
    // Chain to nearby enemies
    const done = new Set([hit.id]);
    let from = { x: hit.x, y: hit.y, z: hit.z };
    for (let c = 0; c < chain; c++) {
      let next: { id: string; x: number; y: number; z: number; d: number } | null = null;
      this.forTargets(p.id, (tid, t) => {
        if (done.has(tid)) return;
        const d = len3(t.x - from.x, t.y + t.h * 0.5 - from.y, t.z - from.z);
        if (d > 18) return;
        if (!next || d < next.d) next = { id: tid, x: t.x, y: t.y + t.h * 0.55, z: t.z, d };
      });
      const n = next as { id: string; x: number; y: number; z: number; d: number } | null;
      if (!n || this.world.segmentBlocked(from, n)) break;
      done.add(n.id);
      this.emit({ t: "beam", key, by: p.id, x0: from.x, y0: from.y, z0: from.z, x1: n.x, y1: n.y, z1: n.z });
      this.damage(n.id, damage * 0.7, p.id, n.x, n.y, n.z, false);
      from = { x: n.x, y: n.y, z: n.z };
    }
  }

  private spawnProj(
    owner: string,
    ownerTeam: number,
    key: string,
    x: number,
    y: number,
    z: number,
    dir: Vec3,
    speed: number,
    o: { damage: number; aoe: number; knock: number; knockUp: number; status?: StatusApply; gravity: number; homing: number; range: number; r: number },
  ) {
    const id = this.nextProj++;
    this.projs.set(id, {
      id,
      key,
      owner,
      ownerTeam,
      x,
      y,
      z,
      vx: dir.x * speed,
      vy: dir.y * speed,
      vz: dir.z * speed,
      r: o.r,
      damage: o.damage,
      aoe: o.aoe,
      knock: o.knock,
      knockUp: o.knockUp,
      status: o.status,
      gravity: o.gravity,
      homing: o.homing,
      range: o.range,
      traveled: 0,
      speed,
    });
  }

  private spawnArea(owner: string, key: string, x: number, y: number, z: number, radius: number, dps: number, duration: number, pull: number, status?: StatusApply) {
    const id = this.nextArea++;
    this.areas.set(id, { id, key, owner, x, y, z, radius, left: duration, dps, pull, status, tick: 0 });
    this.emit({ t: "explode", key, x, y, z, r: radius * 0.4 });
  }

  // -------------------------------------------------------------------------
  // Knockouts, respawns, credits
  // -------------------------------------------------------------------------
  private grant(p: SimHero | undefined, amount: number, reason: string) {
    if (!p) return;
    const a = Math.round(amount * this.diff.credits);
    if (a <= 0) return;
    p.earned += a;
    if (!p.bot) this.emit({ t: "credit", id: p.id, amount: a, reason });
  }

  private creditors(log: Map<string, { dmg: number; t: number }>, killer: string) {
    const assists: string[] = [];
    for (const [id, e] of log) {
      if (id === killer || this.time - e.t > COMBAT.CREDIT_WINDOW) continue;
      if (this.heroes.has(id)) assists.push(id);
    }
    return assists;
  }

  private koHero(p: SimHero, by: string) {
    if (!p.alive) return;
    this.ejectDriver(p, false);
    p.alive = false;
    p.hp = 0;
    p.deaths++;
    p.respawn = COMBAT.RESPAWN_TIME;
    p.channel = null;
    p.pendingLeap = null;
    p.status = { slow: 0, slowPow: 0, freeze: 0, snare: 0, stun: 0, burn: 0, burnDps: 0, burnBy: "" };
    p.buffs = { rampage: 0, overclock: 0, cloak: 0, shield: 0 };
    // Credit the killer, or the most recent hero attacker.
    let killerId = by;
    if (!this.heroes.has(killerId) && !this.machines.has(killerId)) {
      let bestT = -1;
      for (const [id, e] of p.dmgLog) if (this.heroes.has(id) && this.time - e.t < COMBAT.CREDIT_WINDOW && e.t > bestT) {
        bestT = e.t;
        killerId = id;
      }
    }
    const killer = this.heroes.get(killerId);
    const machine = this.machines.get(killerId);
    const assists = this.creditors(p.dmgLog, killerId);
    if (killer && killer.id !== p.id) {
      killer.kills++;
      killer.score += 100;
      this.grant(killer, p.bot ? CREDITS.KO_BOT_HERO : CREDITS.KO_PLAYER, `KO ${p.name}`);
      if (this.mode.teams) {
        if (killer.team === 0) this.match.team0++;
        else if (killer.team === 1) this.match.team1++;
      }
    }
    for (const aid of assists) {
      const a = this.heroes.get(aid);
      if (!a || a.id === p.id) continue;
      a.assists++;
      a.score += 40;
      this.grant(a, CREDITS.ASSIST, "Assist");
    }
    if (this.mode.id === "siege") this.match.lives = Math.max(0, this.match.lives - 1);
    p.dmgLog.clear();
    this.emit({ t: "ko", victim: p.id, victimName: p.name, killer: killer?.id ?? machine?.id ?? "", killerName: killer?.name ?? machine?.cfg.name ?? "the city", assists });
  }

  private koMachine(m: SimMachine, by: string) {
    if (!this.machines.has(m.id)) return;
    this.machines.delete(m.id);
    let killerId = by;
    if (!this.heroes.has(killerId)) {
      let bestT = -1;
      for (const [id, e] of m.dmgLog) if (this.heroes.has(id) && e.t > bestT) {
        bestT = e.t;
        killerId = id;
      }
    }
    const killer = this.heroes.get(killerId);
    const assists = this.creditors(m.dmgLog, killerId);
    if (killer) {
      killer.score += Math.round(m.cfg.credits * 0.8);
      this.grant(killer, m.cfg.credits, m.cfg.name);
    }
    for (const aid of assists) {
      const a = this.heroes.get(aid);
      if (!a) continue;
      a.score += Math.round(m.cfg.credits * 0.3);
      this.grant(a, m.cfg.credits * 0.4, `${m.cfg.name} assist`);
    }
    this.emit({ t: "explode", key: `m:${m.kind}:ko`, x: m.x, y: m.y + m.cfg.height * 0.5, z: m.z, r: m.cfg.radius * 3 });
    this.emit({ t: "ko", victim: m.id, victimName: m.cfg.name, killer: killer?.id ?? "", killerName: killer?.name ?? "", assists, machine: m.kind });
  }

  private pickSpawn(p: SimHero): { x: number; y: number; z: number } {
    const spawns = getCity().spawns;
    let best = spawns[0];
    let bestScore = -Infinity;
    for (let i = 0; i < 8; i++) {
      const s = this.rng.pick(spawns);
      if (this.mode.teams && ((p.team === 0 && s.x > -40) || (p.team === 1 && s.x < 40))) continue;
      if (this.mode.id === "siege" && Math.hypot(s.x, s.z) > 260) continue;
      let minD = 400;
      for (const o of this.heroes.values()) if (o.alive && o.id !== p.id && this.hostile(o.id, p.id)) minD = Math.min(minD, Math.hypot(o.x - s.x, o.z - s.z));
      for (const m of this.machines.values()) minD = Math.min(minD, Math.hypot(m.x - s.x, m.z - s.z) * 1.5);
      const score = Math.min(minD, 160) + this.rng.next() * 30;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return { x: best.x + this.rng.range(-4, 4), y: best.y, z: best.z + this.rng.range(-4, 4) };
  }

  private respawnHero(p: SimHero, emit: boolean) {
    this.ejectDriver(p, false);
    p.launchT = 0;
    const s = this.pickSpawn(p);
    const y = this.world.surfaceBelow(s.x, s.z, s.y + 1, p.cfg.radius);
    p.body = newBody(s.x, y, s.z);
    p.x = s.x;
    p.y = y;
    p.z = s.z;
    p.vx = p.vy = p.vz = 0;
    p.mode = "ground";
    p.hp = p.maxHp = p.cfg.hp;
    p.alive = true;
    p.respawn = 0;
    p.protect = COMBAT.SPAWN_PROTECTION;
    p.cds = { primary: 0, secondary: 0, skill: 0, ultimate: 0, power: 0 };
    p.allowance = 25;
    p.epoch = EPOCH++; // the client teleports here; poses from the old epoch are ignored
    p.yaw = Math.atan2(s.x, s.z); // face the city centre
    if (emit) this.emit({ t: "respawn", id: p.id, x: p.x, y: p.y, z: p.z });
  }

  private syncHeroFromBody(p: SimHero) {
    const b = p.body;
    p.x = b.x;
    p.y = b.y;
    p.z = b.z;
    p.vx = b.vx;
    p.vy = b.vy;
    p.vz = b.vz;
    p.mode = b.mode;
    p.ax = b.ax;
    p.ay = b.ay;
    p.az = b.az;
  }

  // -------------------------------------------------------------------------
  // Main update
  // -------------------------------------------------------------------------
  drainEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private emit(e: SimEvent) {
    this.events.push(e);
  }

  update(dt: number) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    this.time += dt;
    const m = this.match;
    if (m.phase === "ended") return;
    m.elapsed += dt;
    if (this.mode.timeLimit > 0) {
      m.timeLeft = Math.max(0, this.mode.timeLimit - m.elapsed);
      if (m.timeLeft <= 0) {
        this.endMatch("time");
        return;
      }
    }
    for (const p of this.heroes.values()) this.updateHero(p, dt);
    this.updateProjectiles(dt);
    this.updateAreas(dt);
    for (const mc of [...this.machines.values()]) this.updateMachine(mc, dt);
    this.updateVehicles(dt);
    this.updateCivs(dt);
    this.updateStructures(dt);
    this.updateMode(dt);

    this.flushT += dt;
    if (this.flushT >= 0.25) {
      this.flushT = 0;
      for (const h of this.pendingHits.values()) if (h.dmg >= 0.5) this.emit({ t: "hit", target: h.target, by: h.by, dmg: Math.round(h.dmg), x: h.x, y: h.y, z: h.z });
      this.pendingHits.clear();
    }
  }

  private updateStatus(st: Status, id: string, dt: number, x: number, y: number, z: number) {
    st.slow = Math.max(0, st.slow - dt);
    if (st.slow <= 0) st.slowPow = 0;
    st.freeze = Math.max(0, st.freeze - dt);
    st.snare = Math.max(0, st.snare - dt);
    st.stun = Math.max(0, st.stun - dt);
    if (st.burn > 0) {
      st.burn = Math.max(0, st.burn - dt);
      this.damage(id, st.burnDps * dt, st.burnBy, x, y, z, true);
      if (st.burn <= 0) st.burnDps = 0;
    }
  }

  private updateHero(p: SimHero, dt: number) {
    if (!p.alive) {
      p.respawn -= dt;
      p.flags = 0;
      if (p.respawn <= 0) {
        if (this.mode.id === "siege" && this.match.lives <= 0) {
          p.respawn = 0;
          return;
        }
        this.respawnHero(p, true);
      }
      return;
    }
    const cdRate = p.buffs.overclock > 0 ? 3 : 1;
    for (const s of ALL_SLOTS) if (p.cds[s] > 0) p.cds[s] = Math.max(0, p.cds[s] - dt * cdRate);
    p.cdP = p.cds.primary;
    p.cdS = p.cds.secondary;
    p.cdK = p.cds.skill;
    p.ult = Math.min(COMBAT.ULT_MAX, p.ult + COMBAT.ULT_PER_SEC * dt);
    p.protect = Math.max(0, p.protect - dt);
    p.allowance = Math.max(0, p.allowance - dt * 4);
    for (const k of ["rampage", "overclock", "cloak", "shield"] as const) p.buffs[k] = Math.max(0, p.buffs[k] - dt);
    if (!p.bot) {
      p.minuteT += dt;
      if (p.minuteT >= 60) {
        p.minuteT -= 60;
        this.grant(p, CREDITS.PER_MINUTE, "Time in the city");
      }
    }
    this.updateStatus(p.status, p.id, dt, p.x, p.y + p.cfg.height * 0.6, p.z);
    if (!p.alive) return;

    // Channelled beam (Core Beam)
    if (p.channel) {
      p.channel.t -= dt;
      const a = p.cfg.abilities[p.channel.slot]!;
      const h = p.cfg.height * this.sizeMul(p);
      const d = dirFromYawPitch(p.yaw, p.pitch, tmpA);
      const ox = p.x + d.x * 0.6;
      const oy = p.y + h * 0.68;
      const oz = p.z + d.z * 0.6;
      const range = a.range ?? 120;
      const wall = this.world.raycast(ox, oy, oz, d.x, d.y, d.z, range);
      const maxD = wall ? wall.dist : range;
      let best: { id: string; d: number; x: number; y: number; z: number } | null = null;
      tmpC.x = ox;
      tmpC.y = oy;
      tmpC.z = oz;
      tmpD.x = ox + d.x * maxD;
      tmpD.y = oy + d.y * maxD;
      tmpD.z = oz + d.z * maxD;
      this.forTargets(p.id, (tid, t) => {
        tmpB.x = t.x;
        tmpB.y = t.y + t.r;
        tmpB.z = t.z;
        const top = { x: t.x, y: t.y + Math.max(t.r, t.h - t.r), z: t.z };
        const rr = t.r + 1.1;
        if (segSegDist2(tmpC, tmpD, tmpB, top) > rr * rr) return;
        const along = (t.x - ox) * d.x + (t.y - oy) * d.y + (t.z - oz) * d.z;
        if (!best || along < best.d) best = { id: tid, d: along, x: t.x, y: t.y + t.h * 0.6, z: t.z };
      });
      const hit = best as { id: string; d: number; x: number; y: number; z: number } | null;
      if (hit) this.damage(hit.id, (a.damage ?? 150) * this.damageMul(p) * dt, p.id, hit.x, hit.y, hit.z, true);
      else if (wall) this.hitStructure(wall.box, (a.damage ?? 150) * this.damageMul(p) * dt * STRUCT_MUL * 1.5, wall.x, wall.y, wall.z, wall.nx, wall.ny, wall.nz, p.id);
      if (p.channel && p.channel.t <= 0) p.channel = null;
    }

    if (p.pendingLeap) {
      p.pendingLeap.t += dt;
      if (!p.bot && p.pendingLeap.t > 3.5) this.resolveLeap(p);
    }

    if (p.bot) {
      this.thinkBot(p, dt);
      const ev = stepBody(p.body, p.input, p.cfg, this.world, dt, this.modsFor(p));
      p.input.jumpPressed = false;
      p.input.flyToggle = false;
      if (ev.landed > 0 && p.pendingLeap) this.resolveLeap(p);
      this.syncHeroFromBody(p);
      if (p.y < -30) this.koHero(p, "");
    }

    let f = 0;
    const st = p.status;
    if (st.slow > 0) f |= FLAG.SLOW;
    if (st.freeze > 0) f |= FLAG.FREEZE;
    if (st.snare > 0) f |= FLAG.SNARE;
    if (st.burn > 0) f |= FLAG.BURN;
    if (st.stun > 0) f |= FLAG.STUN;
    if (p.buffs.rampage > 0) f |= FLAG.RAMPAGE;
    if (p.buffs.overclock > 0) f |= FLAG.OVERCLOCK;
    if (p.buffs.cloak > 0) f |= FLAG.CLOAK;
    if (p.buffs.shield > 0) f |= FLAG.SHIELD;
    if (p.channel) f |= FLAG.CHANNEL;
    if (p.protect > 0) f |= FLAG.PROTECT;
    p.flags = f;
  }

  private updateProjectiles(dt: number) {
    for (const pr of [...this.projs.values()]) {
      tmpC.x = pr.x;
      tmpC.y = pr.y;
      tmpC.z = pr.z;
      if (pr.gravity) pr.vy -= pr.gravity * dt;
      if (pr.homing > 0) {
        // Steer toward the nearest hostile in front.
        let best: { x: number; y: number; z: number; d: number } | null = null;
        const sp = len3(pr.vx, pr.vy, pr.vz) || 1;
        this.forTargets(pr.owner, (_tid, t) => {
          const ex = t.x - pr.x;
          const ey = t.y + t.h * 0.5 - pr.y;
          const ez = t.z - pr.z;
          const d = len3(ex, ey, ez);
          if (d > 90) return;
          const cos = (ex * pr.vx + ey * pr.vy + ez * pr.vz) / (d * sp);
          if (cos < 0.6) return;
          if (!best || d < best.d) best = { x: t.x, y: t.y + t.h * 0.5, z: t.z, d };
        }, false);
        const b = best as { x: number; y: number; z: number; d: number } | null;
        if (b) {
          const k = Math.min(1, pr.homing * dt);
          const tx = ((b.x - pr.x) / b.d) * sp;
          const ty = ((b.y - pr.y) / b.d) * sp;
          const tz = ((b.z - pr.z) / b.d) * sp;
          pr.vx += (tx - pr.vx) * k;
          pr.vy += (ty - pr.vy) * k;
          pr.vz += (tz - pr.vz) * k;
          const nl = len3(pr.vx, pr.vy, pr.vz) || 1;
          pr.vx *= sp / nl;
          pr.vy *= sp / nl;
          pr.vz *= sp / nl;
        }
      }
      tmpD.x = pr.x + pr.vx * dt;
      tmpD.y = pr.y + pr.vy * dt;
      tmpD.z = pr.z + pr.vz * dt;
      const sx = tmpD.x - tmpC.x;
      const sy = tmpD.y - tmpC.y;
      const sz = tmpD.z - tmpC.z;
      const step = len3(sx, sy, sz);
      // Entities
      let hitId: string | null = null;
      let hitT = Infinity;
      let hp = { x: 0, y: 0, z: 0 };
      const ss = step * step || 1e-9;
      this.forTargets(pr.owner, (tid, t) => {
        tmpA.x = t.x;
        tmpA.y = t.y + t.r;
        tmpA.z = t.z;
        tmpB.x = t.x;
        tmpB.y = t.y + Math.max(t.r, t.h - t.r);
        tmpB.z = t.z;
        const rr = t.r + pr.r;
        if (segSegDist2(tmpC, tmpD, tmpA, tmpB) > rr * rr) return;
        const tt = clamp(((t.x - tmpC.x) * sx + (t.y + t.h * 0.5 - tmpC.y) * sy + (t.z - tmpC.z) * sz) / ss, 0, 1);
        if (tt < hitT) {
          hitT = tt;
          hitId = tid;
          hp = { x: t.x, y: t.y + t.h * 0.55, z: t.z };
        }
      });
      // World
      const wall = step > 0 ? this.world.raycast(tmpC.x, tmpC.y, tmpC.z, sx / step, sy / step, sz / step, step) : null;
      const wallT = wall ? wall.dist / step : Infinity;
      if (hitId !== null && hitT <= wallT) {
        const ix = tmpC.x + sx * hitT;
        const iy = tmpC.y + sy * hitT;
        const iz = tmpC.z + sz * hitT;
        this.projs.delete(pr.id);
        const hd = Math.hypot(pr.vx, pr.vz) || 1;
        this.damage(hitId, pr.damage, pr.owner, hp.x, hp.y, hp.z, false);
        this.knock(hitId, (pr.vx / hd) * pr.knock, pr.knockUp + (pr.knock > 0 ? 2 : 0), (pr.vz / hd) * pr.knock);
        if (pr.status) this.applyStatus(hitId, pr.status, pr.owner);
        if (pr.aoe > 0) this.areaBlast(pr.owner, pr.key, ix, iy, iz, pr.aoe, pr.damage * 0.6, pr.knock, pr.knockUp, pr.status);
        else this.emit({ t: "explode", key: pr.key, x: ix, y: iy, z: iz, r: 0.6 });
        continue;
      }
      if (wall) {
        this.projs.delete(pr.id);
        this.hitStructure(wall.box, pr.damage * STRUCT_MUL, wall.x, wall.y, wall.z, wall.nx, wall.ny, wall.nz, pr.owner);
        if (pr.aoe > 0) this.areaBlast(pr.owner, pr.key, wall.x, wall.y, wall.z, pr.aoe, pr.damage * 0.6, pr.knock, pr.knockUp, pr.status);
        else this.emit({ t: "explode", key: pr.key, x: wall.x, y: wall.y, z: wall.z, r: 0.4 });
        continue;
      }
      pr.x = tmpD.x;
      pr.y = tmpD.y;
      pr.z = tmpD.z;
      pr.traveled += step;
      if (pr.traveled > pr.range) {
        this.projs.delete(pr.id);
        if (pr.aoe > 0) this.areaBlast(pr.owner, pr.key, pr.x, pr.y, pr.z, pr.aoe, pr.damage * 0.6, pr.knock, pr.knockUp, pr.status);
      }
    }
  }

  private updateAreas(dt: number) {
    for (const a of [...this.areas.values()]) {
      a.left -= dt;
      a.tick += dt;
      if (a.tick >= 0.25) {
        const tick = a.tick;
        a.tick = 0;
        this.forTargets(a.owner, (tid, t) => {
          const cx = a.x - t.x;
          const cy = a.y - (t.y + t.h * 0.5);
          const cz = a.z - t.z;
          const d = len3(cx, cy, cz);
          if (d > a.radius + t.r) return;
          this.damage(tid, a.dps * tick, a.owner, t.x, t.y + t.h * 0.6, t.z, true);
          if (a.status) this.applyStatus(tid, a.status, a.owner);
          if (a.pull > 0 && d > 1.5) this.knock(tid, (cx / d) * a.pull * 0.6, Math.max(0, cy / d) * a.pull * 0.3 + 1, (cz / d) * a.pull * 0.6);
        });
      }
      if (a.left <= 0) this.areas.delete(a.id);
    }
  }

  // -------------------------------------------------------------------------
  // AI heroes
  // -------------------------------------------------------------------------
  private nearestHostile(selfId: string, x: number, y: number, z: number, maxD: number, preferHeroes: boolean) {
    let best: { id: string; x: number; y: number; z: number; h: number; vx: number; vy: number; vz: number; d: number } | null = null;
    for (const o of this.heroes.values()) {
      if (!o.alive || !this.hostile(selfId, o.id)) continue;
      const d = len3(o.x - x, o.y - y, o.z - z);
      if (o.buffs.cloak > 0 && d > 10) continue;
      const score = d * (preferHeroes ? 0.8 : 1);
      if (score < maxD && (!best || score < best.d)) best = { id: o.id, x: o.x, y: o.y, z: o.z, h: o.cfg.height, vx: o.vx, vy: o.vy, vz: o.vz, d: score };
    }
    for (const m of this.machines.values()) {
      if (!this.hostile(selfId, m.id)) continue;
      const d = len3(m.x - x, m.y - y, m.z - z);
      if (d < maxD && (!best || d < best.d)) best = { id: m.id, x: m.x, y: m.y, z: m.z, h: m.cfg.height, vx: m.vx, vy: m.vy, vz: m.vz, d };
    }
    return best;
  }

  private entityPos(id: string): { x: number; y: number; z: number; h: number; vx: number; vy: number; vz: number; alive: boolean } | null {
    const p = this.heroes.get(id);
    if (p) return { x: p.x, y: p.y, z: p.z, h: p.cfg.height, vx: p.vx, vy: p.vy, vz: p.vz, alive: p.alive && !(p.buffs.cloak > 0) };
    const m = this.machines.get(id);
    if (m) return { x: m.x, y: m.y, z: m.z, h: m.cfg.height, vx: m.vx, vy: m.vy, vz: m.vz, alive: m.hp > 0 };
    return null;
  }

  private gauss() {
    return (this.rng.next() + this.rng.next() + this.rng.next() - 1.5) * 1.15;
  }

  private thinkBot(p: SimHero, dt: number) {
    const br = p.brain!;
    const inp = p.input;
    const cfg = p.cfg;
    // Allies in co-op keep a fixed skill: difficulty scales the enemies only.
    const skill = this.mode.pvp ? this.diff : DIFFICULTY.medium;
    br.thinkT -= dt;
    br.reactT -= dt;
    br.strafeT -= dt;
    if (br.thinkT <= 0) {
      br.thinkT = 0.35 + this.rng.next() * 0.2;
      const t = this.nearestHostile(p.id, p.x, p.y, p.z, 260, true);
      const newId = t ? t.id : null;
      if (newId !== br.target) br.reactT = skill.reaction;
      br.target = newId;
      // Stuck detection
      const moved = Math.hypot(p.x - br.lastX, p.z - br.lastZ);
      br.stuckT = moved < 0.6 && inp.fwd !== 0 ? br.stuckT + 0.4 : 0;
      br.lastX = p.x;
      br.lastZ = p.z;
      if (!br.target && (!br.wander || Math.hypot(br.wander.x - p.x, br.wander.z - p.z) < 15)) {
        const s = this.rng.pick(getCity().spawns);
        br.wander = { x: s.x, y: s.y, z: s.z };
      }
    }
    if (br.strafeT <= 0) {
      br.strafeT = 0.8 + this.rng.next() * 1.6;
      br.strafe = this.rng.chance(0.5) ? 1 : -1;
    }
    const tgt = br.target ? this.entityPos(br.target) : null;
    if (br.target && (!tgt || !tgt.alive)) br.target = null;
    const goal = tgt ?? (br.wander ? { ...br.wander, h: 2, vx: 0, vy: 0, vz: 0, alive: true } : null);
    inp.fwd = 0;
    inp.right = 0;
    inp.sprint = false;
    inp.down = false;
    inp.jump = false;
    if (!goal) return;
    const ex = goal.x - p.x;
    const ez = goal.z - p.z;
    const ey = goal.y - p.y;
    const dh = Math.hypot(ex, ez);
    const d3 = len3(ex, ey, ez);
    const prim = cfg.abilities.primary;
    const melee = prim.kind === "melee";
    const want = tgt ? (melee ? 2.2 : prim.kind === "hitscan" ? Math.min(40, (prim.range ?? 60) * 0.55) : 28) : 4;
    const yawTo = Math.atan2(-ex, -ez);
    inp.yaw = yawTo;
    inp.pitch = Math.atan2(ey, dh);
    // Walkers route along the street grid when a building is in the way.
    if (!cfg.fly && !cfg.climb && dh > 12) {
      const wp = this.route(p.x, p.y, p.z, goal.x, goal.y, goal.z);
      inp.yaw = Math.atan2(-(wp.x - p.x), -(wp.z - p.z));
    }
    p.yaw = tgt && d3 < 90 ? yawTo : inp.yaw;
    // Hopelessly stuck (e.g. wedged in a corner): redeploy.
    if (br.stuckT > 9) {
      br.stuckT = 0;
      this.respawnHero(p, true);
      return;
    }
    if (d3 > want + 3) {
      inp.fwd = 1;
      inp.sprint = d3 > 35;
    } else if (d3 < want - 4 && !melee) inp.fwd = -0.6;
    if (tgt && d3 < want + 20) inp.right = br.strafe * 0.7;

    // Vertical navigation
    if (cfg.fly) {
      const wantAlt = goal.y + (tgt ? 6 : 25);
      if (p.body.mode !== "fly" && (ey > 4 || dh > 60 || p.y < wantAlt - 8)) inp.flyToggle = true;
      if (p.body.mode === "fly") {
        inp.pitch = Math.atan2(wantAlt - p.y, Math.max(8, dh));
        if (p.y < wantAlt - 3) inp.jump = true;
        else if (p.y > wantAlt + 6) inp.down = true;
      }
    } else {
      const c = lastContacts();
      const blocked = br.stuckT > 0.7 || ey > 5;
      if (cfg.chargeJump) {
        if (blocked || (dh > 50 && this.rng.chance(0.02))) br.jumpHeld = 0.9;
        if (br.jumpHeld > 0) {
          br.jumpHeld -= dt;
          inp.jump = true;
        }
      } else if (cfg.swing && p.body.mode !== "ground" && dh > 25) {
        inp.jump = true; // hold the line
        if (p.body.mode === "air" && p.body.vy < 0) inp.jumpPressed = true;
      } else if (blocked && p.body.onGround) {
        inp.jumpPressed = true;
        br.stuckT = 0;
      } else if (cfg.doubleJump && p.body.mode === "air" && p.body.vy < 0 && ey > 2) inp.jumpPressed = true;
      if (cfg.swing && p.body.onGround && dh > 40 && this.rng.chance(0.05)) inp.jumpPressed = true;
      void c;
    }

    // Combat
    if (!tgt || br.reactT > 0 || this.match.phase !== "playing") return;
    if (p.status.freeze > 0 || p.status.stun > 0) return;
    const h = cfg.height;
    const ox = p.x;
    const oy = p.y + h * 0.72;
    const oz = p.z;
    const aimY = tgt.y + tgt.h * 0.5;
    const los = !this.world.segmentBlocked({ x: ox, y: oy, z: oz }, { x: tgt.x, y: aimY, z: tgt.z });
    if (!los && d3 > 8) return;
    const aimAt = (a: Ability) => {
      let lead = 0;
      if (a.kind === "projectile" && a.speed) lead = d3 / a.speed;
      const err = skill.aimError * (1 + d3 / 80);
      const tx = tgt.x + tgt.vx * lead;
      const ty = aimY + tgt.vy * lead * 0.5;
      const tz = tgt.z + tgt.vz * lead;
      const dx = tx - ox;
      const dy = ty - oy;
      const dz = tz - oz;
      const dd = len3(dx, dy, dz) || 1;
      const yaw = Math.atan2(-dx, -dz) + this.gauss() * err;
      const pitch = Math.atan2(dy, Math.hypot(dx, dz)) + this.gauss() * err * 0.7;
      const dir = dirFromYawPitch(yaw, pitch, tmpA);
      return { x: ox + dir.x * dd, y: oy + dir.y * dd, z: oz + dir.z * dd };
    };
    const tryCast = (slot: Slot) => {
      const a = cfg.abilities[slot];
      if (!a) return false;
      const t = aimAt(a);
      p.yaw = yawTo;
      return this.cast(p.id, slot, t.x, t.y, t.z);
    };
    const inRange = (a: Ability) => {
      switch (a.kind) {
        case "melee":
          return d3 < (a.range ?? 4) + 1.5;
        case "cone":
          return d3 < (a.radius ?? 12) * 0.8;
        case "aoe":
          return a.at === "self" ? d3 < (a.radius ?? 10) * 0.75 : d3 < (a.range ?? 100);
        case "heal":
          return p.hp < p.maxHp * 0.55 || (!!a.damage && d3 < (a.radius ?? 12) * 0.7);
        case "buff":
          return d3 < 40;
        case "dash":
          return a.pathDamage ? d3 < (a.distance ?? 30) * 0.8 : melee && d3 > 12 && d3 < 60;
        case "blink":
          return melee ? d3 > 10 && d3 < 45 : p.hp < p.maxHp * 0.4;
        case "grapple":
          return ey > 6 && d3 < (a.distance ?? 70);
        case "leap":
          return d3 > 8 && d3 < (a.distance ?? 70);
        case "levitate":
          return ey > 6;
        case "beam":
          return d3 < (a.range ?? 120) * 0.7;
        case "burst":
          return d3 < (a.range ?? 60) * 0.6;
        default:
          return d3 < (a.range ?? 150) * 0.9;
      }
    };
    const agg = skill.aggression;
    if (p.ult >= COMBAT.ULT_MAX && inRange(cfg.abilities.ultimate) && this.rng.chance(0.25 * agg + 0.05)) {
      tryCast("ultimate");
      return;
    }
    for (const slot of ["skill", "secondary", "power"] as const) {
      const ab = cfg.abilities[slot];
      if (ab && p.cds[slot] <= 0 && inRange(ab) && this.rng.chance(0.08 + 0.3 * agg)) {
        if (tryCast(slot)) return;
      }
    }
    if (p.cds.primary <= 0 && inRange(prim) && this.rng.chance(0.5 + 0.5 * agg)) tryCast("primary");
  }

  // -------------------------------------------------------------------------
  // Machines
  // -------------------------------------------------------------------------
  spawnMachine(kind: MachineKind, x: number, z: number): SimMachine {
    const cfg = MACHINES[kind];
    const id = `m${this.nextMachine++}`;
    const y = cfg.flying ? this.world.surfaceBelow(x, z, 1000, 1) + this.rng.range(18, 35) : this.world.surfaceBelow(x, z, 2, cfg.radius);
    const hp = Math.round(cfg.hp * this.diff.enemyHp);
    const m: SimMachine = {
      id,
      kind,
      x,
      y,
      z,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      hp,
      maxHp: hp,
      flags: 0,
      cfg,
      hcfg: machineHeroCfg(cfg),
      body: newBody(x, y, z),
      status: { slow: 0, slowPow: 0, freeze: 0, snare: 0, stun: 0, burn: 0, burnDps: 0, burnBy: "" },
      target: null,
      thinkT: this.rng.next() * 0.5,
      fireT: 1 + this.rng.next() * cfg.fireRate,
      stuckT: 0,
      lastX: x,
      lastZ: z,
      orbit: this.rng.range(0, Math.PI * 2),
      wander: null,
      dmgMul: this.diff.enemyDamage,
      dmgLog: new Map(),
    };
    if (cfg.flying) m.body.mode = "fly";
    this.machines.set(id, m);
    if (kind === "warden") this.emit({ t: "boss", id, x, z });
    return m;
  }

  /**
   * Street-grid routing for walkers: head straight for the goal when the way
   * is clear, otherwise travel along the street lines (which form a complete
   * grid across the city) toward the goal's nearest intersection.
   */
  route(x: number, y: number, z: number, gx: number, gy: number, gz: number): { x: number; z: number } {
    if (!this.world.segmentBlocked({ x, y: y + 1.3, z }, { x: gx, y: gy + 1.3, z: gz })) return { x: gx, z: gz };
    const streets = getCity().streets;
    const half = WORLD.STREET / 2 - 1;
    const sx = nearest(streets, x);
    const sz = nearest(streets, z);
    const tsx = nearest(streets, clamp(gx, -WORLD.CITY, WORLD.CITY));
    const tsz = nearest(streets, clamp(gz, -WORLD.CITY, WORLD.CITY));
    const onX = Math.abs(x - sx) < half; // on a north-south street (constant x)
    const onZ = Math.abs(z - sz) < half; // on an east-west street (constant z)
    if (onX && onZ) {
      if (sx === tsx && sz === tsz) return { x: gx, z: gz };
      if (sx === tsx) return { x: sx, z: tsz };
      if (sz === tsz) return { x: tsx, z: sz };
      return Math.abs(tsz - z) >= Math.abs(tsx - x) ? { x: sx, z: tsz } : { x: tsx, z: sz };
    }
    if (onX) return { x: sx, z: sx === tsx ? gz : tsz };
    if (onZ) return { x: sz === tsz ? gx : tsx, z: sz };
    return Math.abs(x - sx) < Math.abs(z - sz) ? { x: sx, z } : { x, z: sz };
  }

  /** A street point within the city at a distance band from (x,z). */
  private streetPointNear(x: number, z: number, minD: number, maxD: number): { x: number; z: number } {
    const streets = getCity().streets;
    for (let i = 0; i < 30; i++) {
      const a = this.rng.range(0, Math.PI * 2);
      const d = this.rng.range(minD, maxD);
      let px = x + Math.cos(a) * d;
      let pz = z + Math.sin(a) * d;
      // Snap one axis to the nearest street line
      if (this.rng.chance(0.5)) px = nearest(streets, px);
      else pz = nearest(streets, pz);
      px = clamp(px, -WORLD.CITY, WORLD.CITY);
      pz = clamp(pz, -WORLD.CITY, WORLD.CITY);
      if (!this.world.overlap(px, 0.2, pz, 1.2, 3) && this.world.ground(px, pz) > -0.5) return { x: px, z: pz };
    }
    const s = this.rng.pick(getCity().spawns);
    return { x: s.x, z: s.z };
  }

  private updateMachine(m: SimMachine, dt: number) {
    const cfg = m.cfg;
    this.updateStatus(m.status, m.id, dt, m.x, m.y + cfg.height * 0.5, m.z);
    if (!this.machines.has(m.id)) return;
    let f = 0;
    if (m.status.slow > 0) f |= FLAG.SLOW;
    if (m.status.freeze > 0) f |= FLAG.FREEZE;
    if (m.status.snare > 0) f |= FLAG.SNARE;
    if (m.status.burn > 0) f |= FLAG.BURN;
    if (m.status.stun > 0) f |= FLAG.STUN;
    m.flags = f;
    const disabled = m.status.freeze > 0 || m.status.stun > 0;
    m.thinkT -= dt;
    m.fireT -= dt;
    if (m.thinkT <= 0) {
      m.thinkT = 0.5;
      const tgt0 = m.target ? this.entityPos(m.target) : null;
      const t = this.nearestHostile(m.id, m.x, m.y, m.z, this.mode.id === "siege" ? 2000 : 240, false);
      if (t && (!m.target || this.rng.chance(0.3))) m.target = t.id;
      const moved = Math.hypot(m.x - m.lastX, m.z - m.lastZ);
      m.stuckT = moved < 0.5 && !(tgt0 && len3(tgt0.x - m.x, tgt0.y - m.y, tgt0.z - m.z) < m.cfg.range) ? m.stuckT + 0.5 : 0;
      // Wedged machines are redeployed near the action so waves can always be cleared.
      if (m.stuckT > 8 || (this.mode.id === "siege" && m.stuckT > 5)) {
        m.stuckT = 0;
        const anchor = this.nearestHostile(m.id, m.x, m.y, m.z, 5000, true);
        const pt = this.streetPointNear(anchor ? anchor.x : 0, anchor ? anchor.z : 0, 50, 110);
        const y = cfg.flying ? this.world.surfaceBelow(pt.x, pt.z, 1000, 1) + 20 : this.world.surfaceBelow(pt.x, pt.z, 2, cfg.radius);
        m.body.x = pt.x;
        m.body.y = y;
        m.body.z = pt.z;
        m.body.vx = m.body.vy = m.body.vz = 0;
        m.lastX = pt.x;
        m.lastZ = pt.z;
      }
      m.lastX = m.x;
      m.lastZ = m.z;
      if (!m.target && (!m.wander || Math.hypot(m.wander.x - m.x, m.wander.z - m.z) < 12)) {
        const p = this.streetPointNear(m.x, m.z, 40, 140);
        m.wander = { x: p.x, y: 0, z: p.z };
      }
    }
    let tgt = m.target ? this.entityPos(m.target) : null;
    if (m.target && (!tgt || !tgt.alive)) {
      m.target = null;
      tgt = null;
    }
    const goal = tgt ?? (m.wander ? { ...m.wander, h: 2, vx: 0, vy: 0, vz: 0, alive: true } : null);
    const speedMul = (m.status.slow > 0 ? 1 - m.status.slowPow : 1) * (disabled ? 0 : 1);

    if (cfg.flying) {
      let gx = m.x;
      let gy = m.y;
      let gz = m.z;
      if (goal) {
        m.orbit += dt * 0.5;
        const r = tgt ? 22 : 4;
        gx = goal.x + Math.cos(m.orbit) * r;
        gz = goal.z + Math.sin(m.orbit) * r;
        gy = Math.max(goal.y + (tgt ? 11 : 25), this.world.surfaceBelow(gx, gz, 1000, 1) + 8);
      }
      const dx = gx - m.x;
      const dy = gy - m.y;
      const dz = gz - m.z;
      const d = len3(dx, dy, dz) || 1;
      const sp = cfg.speed * speedMul * Math.min(1, d / 6);
      const k = 1 - Math.exp(-2 * dt);
      m.body.vx += ((dx / d) * sp - m.body.vx) * k;
      m.body.vy += ((dy / d) * sp - m.body.vy) * k;
      m.body.vz += ((dz / d) * sp - m.body.vz) * k;
      // Fly over obstacles in the way
      const ahead = this.world.surfaceBelow(m.x + m.body.vx * 1.5, m.z + m.body.vz * 1.5, 1000, 2);
      if (ahead > m.y - 4) m.body.vy = Math.max(m.body.vy, 10);
      const c = { ground: false, ceiling: false, wallNX: 0, wallNZ: 0, wallTop: 0 };
      this.world.move(m.body, cfg.radius, cfg.height, m.body.vx * dt, m.body.vy * dt, m.body.vz * dt, false, c);
    } else {
      const inp: MoveInput = { fwd: 0, right: 0, jump: false, jumpPressed: false, sprint: false, down: false, flyToggle: false, yaw: m.yaw, pitch: 0 };
      if (goal) {
        let dx = goal.x - m.x;
        let dz = goal.z - m.z;
        if (Math.hypot(dx, dz) > 10) {
          const wp = this.route(m.x, m.y, m.z, goal.x, goal.y, goal.z);
          const hd = Math.hypot(dx, dz);
          const wx = wp.x - m.x;
          const wz = wp.z - m.z;
          const wl = Math.hypot(wx, wz) || 1;
          // Keep the true distance for range checks, steer toward the waypoint.
          dx = (wx / wl) * hd;
          dz = (wz / wl) * hd;
        }
        const d = Math.hypot(dx, dz);
        const want = tgt ? (cfg.projSpeed > 0 ? (m.kind === "warden" ? 45 : 28) : cfg.range * 0.6) : 2;
        inp.yaw = Math.atan2(-dx, -dz);
        if (d > want) {
          inp.fwd = 1;
          inp.sprint = d > 60;
        } else if (m.kind === "trooper" && tgt) inp.right = Math.sin(this.time * 0.7 + m.orbit) > 0 ? 0.5 : -0.5;
        if (m.stuckT > 1 && m.body.onGround) {
          inp.jumpPressed = true;
          m.stuckT = 0;
        }
        if (tgt && tgt.y > m.y + 6 && m.body.onGround && d < 30 && m.kind !== "warden") inp.jumpPressed = true;
      }
      stepBody(m.body, inp, m.hcfg, this.world, dt, { speedMul, rooted: disabled || m.status.snare > 0, sizeMul: 1 });
      m.yaw = inp.yaw;
    }
    m.x = m.body.x;
    m.y = m.body.y;
    m.z = m.body.z;
    m.vx = m.body.vx;
    m.vy = m.body.vy;
    m.vz = m.body.vz;
    if (cfg.flying && tgt) m.yaw = Math.atan2(-(tgt.x - m.x), -(tgt.z - m.z));
    if (m.y < -30) {
      this.machines.delete(m.id);
      return;
    }

    // Attacks
    if (!tgt || disabled || m.fireT > 0 || this.match.phase !== "playing") return;
    const oy = m.y + cfg.height * 0.6;
    const ty = tgt.y + tgt.h * 0.5;
    const d = len3(tgt.x - m.x, ty - oy, tgt.z - m.z);
    if (cfg.projSpeed <= 0) {
      if (d < cfg.range + 1.5) {
        m.fireT = cfg.fireRate;
        const dx = tgt.x - m.x;
        const dz = tgt.z - m.z;
        const hd = Math.hypot(dx, dz) || 1;
        this.emit({ t: "cast", id: m.id, hero: "goliath", slot: "primary", x: m.x, y: oy, z: m.z, tx: tgt.x, ty, tz: tgt.z });
        this.damage(m.target!, cfg.damage, m.id, tgt.x, ty, tgt.z, false);
        this.knock(m.target!, (dx / hd) * 16, 7, (dz / hd) * 16);
      }
      return;
    }
    if (d > cfg.range * (m.kind === "warden" ? 1 : 1.2)) return;
    if (this.world.segmentBlocked({ x: m.x, y: oy, z: m.z }, { x: tgt.x, y: ty, z: tgt.z })) return;
    m.fireT = cfg.fireRate * this.rng.range(0.85, 1.2);
    // Warden: stomp when heroes are close, rockets otherwise.
    if (m.kind === "warden" && d < 12) {
      this.areaBlast(m.id, "m:warden:stomp", m.x, m.y + 1, m.z, 13, 40, 28, 10);
      return;
    }
    const lead = d / cfg.projSpeed;
    const err = this.diff.aimError * 1.4 + 0.02;
    const n = m.kind === "warden" ? 3 : 1;
    for (let i = 0; i < n; i++) {
      const tx = tgt.x + tgt.vx * lead;
      const tyy = ty + tgt.vy * lead * 0.4;
      const tz = tgt.z + tgt.vz * lead;
      const yaw = Math.atan2(-(tx - m.x), -(tz - m.z)) + this.gauss() * err + (i - (n - 1) / 2) * 0.06;
      const pitch = Math.atan2(tyy - oy, Math.hypot(tx - m.x, tz - m.z)) + this.gauss() * err * 0.6;
      const dir = dirFromYawPitch(yaw, pitch, { x: 0, y: 0, z: 0 });
      this.spawnProj(m.id, MACHINE_TEAM, `m:${m.kind}`, m.x + dir.x * (cfg.radius + 0.6), oy, m.z + dir.z * (cfg.radius + 0.6), dir, cfg.projSpeed, {
        damage: cfg.damage,
        aoe: m.kind === "warden" ? 4.5 : 0,
        knock: m.kind === "warden" ? 14 : 2,
        knockUp: m.kind === "warden" ? 6 : 0,
        gravity: 0,
        homing: 0,
        range: cfg.range * 1.4,
        r: m.kind === "warden" ? 0.8 : 0.35,
      });
    }
    this.emit({ t: "cast", id: m.id, hero: "aegis", slot: "primary", x: m.x, y: oy, z: m.z, tx: tgt.x, ty, tz: tgt.z });
  }

  // -------------------------------------------------------------------------
  // Mode logic
  // -------------------------------------------------------------------------
  private updateMode(dt: number) {
    const m = this.match;
    const humans = [...this.heroes.values()].filter((p) => !p.bot);
    if (this.mode.id === "freeroam") {
      this.spawnT -= dt;
      const want = Math.min(40, Math.round(this.mode.machines * this.diff.enemyCount * (1 + 0.25 * Math.max(0, humans.length - 1))));
      if (this.spawnT <= 0 && this.machines.size < want) {
        this.spawnT = 1.2;
        const anchor = humans.length ? this.rng.pick(humans) : this.rng.pick([...this.heroes.values()]);
        if (anchor) {
          const pt = this.streetPointNear(anchor.x, anchor.z, 90, 220);
          const roll = this.rng.next();
          this.spawnMachine(roll < 0.4 ? "drone" : roll < 0.82 ? "trooper" : "brute", pt.x, pt.z);
        }
      }
      // Periodic Warden boss
      this.bossT -= dt;
      if (this.bossT <= 0) {
        this.bossT = 300;
        if (![...this.machines.values()].some((mc) => mc.kind === "warden") && humans.length) {
          const anchor = this.rng.pick(humans);
          const pt = this.streetPointNear(anchor.x, anchor.z, 120, 200);
          this.spawnMachine("warden", pt.x, pt.z);
        }
      }
    } else if (this.mode.id === "siege") {
      if (!this.waveActive) {
        m.intermission = Math.max(0, m.intermission - dt);
        if (m.intermission <= 0) {
          m.wave++;
          const w = siegeWave(m.wave);
          const scale = this.diff.enemyCount * (1 + 0.3 * Math.max(0, humans.length - 1));
          this.waveQueue = [];
          for (const k of ["drone", "trooper", "brute"] as const) for (let i = 0; i < Math.max(k === "brute" && w.brute > 0 ? 1 : 0, Math.round(w[k] * scale)); i++) this.waveQueue.push(k);
          for (let i = 0; i < w.warden; i++) this.waveQueue.push("warden");
          this.waveActive = true;
          this.spawnT = 0;
          this.emit({ t: "wave", wave: m.wave, total: m.waves, count: this.waveQueue.length });
        }
      } else {
        this.spawnT -= dt;
        if (this.spawnT <= 0 && this.waveQueue.length) {
          this.spawnT = 0.6;
          const kind = this.waveQueue.shift()!;
          // Spawn on the city edge and march in.
          const edge = this.rng.int(0, 3);
          const s = this.rng.range(-WORLD.CITY + 40, WORLD.CITY - 40);
          const streets = getCity().streets;
          const along = nearest(streets, s);
          const e = WORLD.CITY - 4;
          const [x, z] = edge === 0 ? [-e, along] : edge === 1 ? [e - 30, along] : edge === 2 ? [along, -e] : [along, e];
          this.spawnMachine(kind, x, z);
        }
        if (!this.waveQueue.length && this.machines.size === 0) {
          this.waveActive = false;
          this.emit({ t: "waveClear", wave: m.wave });
          for (const p of this.heroes.values()) {
            p.score += 150;
            this.grant(p, CREDITS.WAVE, `Wave ${m.wave} cleared`);
          }
          if (m.wave >= m.waves) {
            this.endMatch("victory");
            return;
          }
          m.intermission = 10;
        }
      }
      // Defeat: no lives left and nobody standing
      if (m.lives <= 0 && humans.length > 0 && [...this.heroes.values()].every((p) => !p.alive)) this.endMatch("defeat");
    } else {
      // KO limit
      if (this.mode.koLimit > 0) {
        if (this.mode.teams) {
          if (m.team0 >= this.mode.koLimit || m.team1 >= this.mode.koLimit) this.endMatch("kolimit");
        } else {
          for (const p of this.heroes.values()) if (p.kills >= this.mode.koLimit) {
            this.endMatch("kolimit");
            break;
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Cars
  // -------------------------------------------------------------------------
  /** Get into the nearest free car within reach. Returns the car id or -1. */
  enterVehicle(id: string): number {
    const p = this.heroes.get(id);
    if (!p || !p.alive || p.vehicle >= 0 || this.match.phase !== "playing") return -1;
    let best: SimVehicle | null = null;
    let bd: number = VEHICLE.ENTER_RANGE;
    for (const v of this.vehicles) {
      if (v.wrecked || v.driver) continue;
      const d = len3(v.body.x - p.x, v.body.y - p.y, v.body.z - p.z);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (!best) return -1;
    const v = best;
    if (v.body.flipped) uprightVehicle(v.body);
    v.ai = null;
    v.driver = p.id;
    v.awake = false;
    p.vehicle = v.id;
    p.channel = null;
    p.mode = "drive";
    p.body.mode = "drive";
    p.x = p.body.x = v.body.x;
    p.y = p.body.y = v.body.y;
    p.z = p.body.z = v.body.z;
    p.yaw = v.body.yaw;
    p.allowance += 8;
    this.emit({ t: "car", car: v.id, what: "enter", id: p.id, x: v.body.x, y: v.body.y, z: v.body.z, amount: 0 });
    return v.id;
  }

  exitVehicle(id: string) {
    const p = this.heroes.get(id);
    if (p) this.ejectDriver(p, true);
  }

  /** Put a driver back on foot beside (or on top of) their car. */
  private ejectDriver(p: SimHero, emit: boolean) {
    if (p.vehicle < 0) return;
    const v = this.vehicles[p.vehicle];
    p.vehicle = -1;
    if (v && v.driver === p.id) {
      v.driver = "";
      v.awake = true;
      v.restT = 0;
      const b = v.body;
      // Left side of the car, else on the roof.
      const lx = b.x - Math.cos(b.yaw) * 2.6;
      const lz = b.z + Math.sin(b.yaw) * 2.6;
      const free = !this.world.overlap(lx, b.y + 0.3, lz, p.cfg.radius, p.cfg.height - 0.4);
      p.x = p.body.x = free ? lx : b.x;
      p.y = p.body.y = free ? b.y + 0.1 : b.y + VEHICLE.HEIGHT + 0.2;
      p.z = p.body.z = free ? lz : b.z;
      p.vx = p.body.vx = b.vx * 0.5;
      p.vy = p.body.vy = 0;
      p.vz = p.body.vz = b.vz * 0.5;
      if (emit) this.emit({ t: "car", car: v.id, what: "exit", id: p.id, x: p.x, y: p.y, z: p.z, amount: 0 });
    }
    p.mode = "air";
    p.body.mode = "air";
    p.body.onGround = false;
    p.allowance += 12;
  }

  private damageVehicle(idx: number, amount: number, by: string) {
    const v = this.vehicles[idx];
    if (!v || v.wrecked) return;
    v.hp -= amount;
    if (by) {
      v.lastBy = by;
      v.lastByT = this.time;
    }
    // A share of the damage gets through to the driver.
    if (v.driver) {
      const d = this.heroes.get(v.driver);
      if (d && d.alive && d.protect <= 0) {
        const share = Math.min(amount * 0.25, d.hp - 1);
        if (share > 0) {
          d.hp -= share;
          if (by) d.dmgLog.set(by, { dmg: (d.dmgLog.get(by)?.dmg ?? 0) + share, t: this.time });
        }
      }
    }
    if (v.hp <= 0) this.wreckVehicle(v, by, v.body.inWater);
  }

  private knockCar(v: SimVehicle | undefined, x: number, y: number, z: number, by: string) {
    if (!v || v.wrecked && v.body.onGround && y < 4) return;
    const ix = x / VEHICLE.MASS;
    const iy = y / VEHICLE.MASS;
    const iz = z / VEHICLE.MASS;
    const spin = this.rng.range(-1, 1);
    if (by) {
      v.lastBy = by;
      v.lastByT = this.time;
    }
    if (v.driver) {
      const d = this.heroes.get(v.driver);
      if (d && !d.bot) {
        d.allowance += len3(ix, iy, iz) * 1.6 + 4;
        this.emit({ t: "carImpulse", id: d.id, x: ix, y: iy, z: iz, spin });
        return;
      }
    }
    knockVehicle(v.body, ix, iy, iz, spin);
    v.awake = true;
    v.restT = 0;
    // a real hit makes the driver lose it (small nudges do not)
    if (len3(ix, iy, iz) > 4) v.ai = null;
  }

  private wreckVehicle(v: SimVehicle, by: string, flooded = false) {
    if (v.wrecked) return;
    v.wrecked = true;
    v.hp = 0;
    v.wreckT = VEHICLE.RESPAWN;
    const driver = v.driver ? this.heroes.get(v.driver) : undefined;
    if (driver) this.ejectDriver(driver, true);
    const b = v.body;
    if (flooded) {
      // a car that fills with water just goes under: no fire, no blast
      this.emit({ t: "car", car: v.id, what: "flood", id: by, x: b.x, y: b.y, z: b.z, amount: 0 });
      v.awake = true;
      return;
    }
    this.emit({ t: "car", car: v.id, what: "explode", id: by, x: b.x, y: b.y + 0.8, z: b.z, amount: 0 });
    // The fuel tank goes up: the wreck jumps and everything nearby gets hurt.
    knockVehicle(b, this.rng.range(-3, 3), 11, this.rng.range(-3, 3), this.rng.range(-1, 1));
    v.awake = true;
    this.areaBlast(by, "car:boom", b.x, b.y + 0.8, b.z, 7.5, 70, 16, 9);
  }

  private updateVehicles(dt: number) {
    for (const v of this.vehicles) {
      const b = v.body;
      if (v.wrecked) {
        v.wreckT -= dt;
        if (v.wreckT <= 0) this.respawnVehicle(v);
      }
      if (v.driver) {
        const d = this.heroes.get(v.driver);
        if (!d || !d.alive || d.vehicle !== v.id) {
          v.driver = "";
          v.awake = true;
        } else if (d.bot) {
          stepVehicle(b, NO_DRIVE, this.world, dt);
        }
      } else if (v.awake) {
        const input = v.ai && !v.wrecked ? this.driveTraffic(v, v.ai, dt) : NO_DRIVE;
        const st = stepVehicle(b, input, this.world, dt, v.wrecked);
        const impact = Math.max(st.crash, st.landed - 12);
        if (impact > 10 && !v.wrecked) {
          this.damageVehicle(v.id, impact * 2.2, v.lastBy);
          this.emit({ t: "car", car: v.id, what: "crash", id: "", x: b.x, y: b.y + 0.6, z: b.z, amount: Math.round(impact) });
          scare(this.civs, b.x, b.z, 22, this.cityRng);
          v.ai = null;
        }
        // Afloat, a car slowly takes on water (~25 s) before it floods and sinks.
        if (b.inWater && !v.wrecked) this.damageVehicle(v.id, 10 * dt, v.lastBy);
        const moving = Math.hypot(b.vx, b.vy, b.vz) > 0.25 || !b.onGround;
        v.restT = moving ? 0 : v.restT + dt;
        if (b.flipped && !v.wrecked && v.restT > 5) uprightVehicle(b);
        else if (v.restT > 1.5 && !b.flipped && !v.ai) v.awake = false;
      }
      // Abandoned / knocked-out traffic goes back on the road once nobody is watching.
      if (v.traffic && !v.driver && !v.wrecked && (!v.ai || v.ai.stuckT > 12)) {
        v.idleT += dt;
        if (v.idleT > TRAFFIC.RECYCLE && !this.heroNear(b.x, b.z, 90)) this.respawnVehicle(v);
      } else v.idleT = 0;
      // Fast cars hurt whatever they plough into.
      const sp = Math.hypot(b.vx, b.vz);
      if (sp > VEHICLE.RAM_SPEED && (v.driver || v.awake)) this.ram(v, sp);
      v.x = b.x;
      v.y = b.y;
      v.z = b.z;
      v.yaw = b.yaw;
      v.pitch = b.pitch;
      v.roll = b.roll;
      v.speed = forwardSpeed(b);
      v.steer = b.steer;
      v.flipped = b.flipped;
    }
  }

  private ram(v: SimVehicle, sp: number) {
    const b = v.body;
    const by = v.driver || (this.time - v.lastByT < 6 ? v.lastBy : "");
    const hx = b.vx / sp;
    const hz = b.vz / sp;
    const hitOnce = (key: string) => {
      const t = v.ramLog.get(key) ?? -9;
      if (this.time - t < 0.8) return false;
      v.ramLog.set(key, this.time);
      return true;
    };
    const dmg = sp * 1.7;
    for (const o of this.heroes.values()) {
      if (!o.alive || o.vehicle >= 0 || o.id === v.driver) continue;
      if (by && !this.hostile(by, o.id)) continue;
      if (Math.abs(o.y - b.y) > 2.5 || Math.hypot(o.x - b.x, o.z - b.z) > VEHICLE.RADIUS + o.cfg.radius + 0.2) continue;
      if (!hitOnce(o.id)) continue;
      this.damage(o.id, dmg, by, o.x, o.y + 1, o.z, false);
      this.knock(o.id, hx * sp * 0.7, 7 + sp * 0.12, hz * sp * 0.7);
      this.emit({ t: "car", car: v.id, what: "ram", id: o.id, x: o.x, y: o.y + 1, z: o.z, amount: Math.round(dmg) });
    }
    for (const c of this.civs) {
      if (c.st >= 2 || Math.abs(c.y - b.y) > 2.5 || Math.hypot(c.x - b.x, c.z - b.z) > VEHICLE.RADIUS + CIV.RADIUS + 0.3) continue;
      if (!hitOnce(CIV_ID + c.id)) continue;
      this.damageCiv(c.id, dmg * 2, by, c.x, c.y + 1, c.z);
      shove(c, hx * sp * 0.8, 4 + sp * 0.15, hz * sp * 0.8);
    }
    for (const m of [...this.machines.values()]) {
      if (m.hp <= 0 || (by && !this.hostile(by, m.id))) continue;
      if (Math.abs(m.y - b.y) > 3 || Math.hypot(m.x - b.x, m.z - b.z) > VEHICLE.RADIUS + m.cfg.radius + 0.2) continue;
      if (!hitOnce(m.id)) continue;
      this.damage(m.id, dmg, by, m.x, m.y + 1, m.z, false);
      this.knock(m.id, hx * sp * 0.5, 5, hz * sp * 0.5);
    }
    for (const o of this.vehicles) {
      if (o === v || o.driver === by && by) continue;
      const ob = o.body;
      if (Math.abs(ob.y - b.y) > 2 || !carsTouch(b, ob)) continue;
      if (!hitOnce(CAR_ID + o.id)) continue;
      this.knockCar(o, b.vx * 0.9, 3 + sp * 0.08, b.vz * 0.9, by);
      this.damageVehicle(o.id, dmg * 0.7, by);
      if (!v.driver || this.heroes.get(v.driver)?.bot) {
        b.vx *= 0.45;
        b.vz *= 0.45;
      }
      if (!v.wrecked) this.damageVehicle(v.id, dmg * 0.35, by);
      this.emit({ t: "car", car: o.id, what: "crash", id: by, x: (ob.x + b.x) / 2, y: b.y + 0.7, z: (ob.z + b.z) / 2, amount: Math.round(sp) });
    }
  }

  private respawnVehicle(v: SimVehicle) {
    if (v.traffic) {
      let sp = trafficSpawn(this.cityRng);
      for (let k = 0; k < 20 && this.heroNear(sp.x, sp.z, 90); k++) sp = trafficSpawn(this.cityRng);
      const y = this.world.ground(sp.x, sp.z);
      v.home = { x: sp.x, y, z: sp.z, yaw: sp.yaw };
      v.ai = sp.ai;
      v.idleT = 0;
    }
    const h = v.home;
    for (const o of this.heroes.values()) if (o.alive && Math.hypot(o.x - h.x, o.z - h.z) < 5) return;
    for (const o of this.vehicles) if (o !== v && Math.hypot(o.body.x - h.x, o.body.z - h.z) < 4) return;
    v.body = newVehicleBody(h.x, h.y, h.z, h.yaw);
    v.hp = VEHICLE.HP;
    v.wrecked = false;
    v.awake = false;
    v.driver = "";
    v.restT = 0;
    v.lastBy = "";
    if (v.traffic) v.awake = true;
    this.emit({ t: "car", car: v.id, what: "respawn", id: "", x: h.x, y: h.y, z: h.z, amount: 0 });
  }

  private heroNear(x: number, z: number, r: number) {
    for (const o of this.heroes.values()) if (!o.bot && Math.hypot(o.x - x, o.z - z) < r) return true;
    return false;
  }

  /** The traffic AI's view of the road ahead: distance to the nearest blocker in its lane. */
  private driveTraffic(v: SimVehicle, ai: TrafficAI, dt: number) {
    const b = v.body;
    return trafficDrive(ai, b, this.cityRng, dt, (fx, fz, reach, shift, out) => {
      let gap = Infinity;
      let gapSide = 0;
      // r: how far ahead the thing reaches towards us; w: its half width
      const test = (x: number, z: number, r: number, w: number) => {
        const dx = x - b.x;
        const dz = z - b.z;
        if (Math.abs(dx) > reach + 3 || Math.abs(dz) > reach + 3) return;
        const along = dx * fx + dz * fz;
        if (along <= 0 || along > reach + r) return;
        // sideways position (positive = right of us); while pulling out, the
        // shifted path must be clear too (oncoming traffic)
        const side = -dx * fz + dz * fx;
        const lat = shift !== 0 ? Math.min(Math.abs(side), Math.abs(side + shift)) : Math.abs(side);
        if (lat < 1.05 + w && along - r < gap) {
          gap = along - r;
          gapSide = side;
        }
      };
      for (const o of this.vehicles) {
        if (o === v || o.wrecked) continue;
        const ob = o.body;
        if (Math.abs(ob.x - b.x) > reach + 5 || Math.abs(ob.z - b.z) > reach + 5) continue;
        // a car is long: check its nose and tail as well as its middle
        const ox = -Math.sin(ob.yaw) * 1.4;
        const oz = -Math.cos(ob.yaw) * 1.4;
        test(ob.x, ob.z, 1.05, 1.05);
        test(ob.x + ox, ob.z + oz, 1.05, 1.05);
        test(ob.x - ox, ob.z - oz, 1.05, 1.05);
      }
      for (const o of this.heroes.values()) if (o.alive && o.vehicle < 0 && o.y - b.y < 3) test(o.x, o.z, o.cfg.radius, o.cfg.radius + 0.4);
      for (const c of this.civs) if (c.st < 2) test(c.x, c.z, 0.4, 0.7);
      for (const m of this.machines.values()) if (m.y - b.y < 4) test(m.x, m.z, m.cfg.radius, m.cfg.radius);
      out.gap = gap;
      out.side = gapSide;
    }, this.match.elapsed);
  }

  private damageCiv(idx: number, amount: number, by: string, x: number, y: number, z: number) {
    const c = this.civs[idx];
    if (!c || c.st >= 2) return;
    c.hp -= amount;
    if (by) this.emit({ t: "hit", target: CIV_ID + idx, by, dmg: Math.max(1, Math.round(Math.min(amount, c.hp + amount))), x, y, z });
    if (c.hp > 0) {
      scare(this.civs, x, z, 4, this.cityRng);
      return;
    }
    c.st = 2;
    c.t = 0;
    c.fear = 0;
    // knocked off their feet, away from whoever did it
    const a = this.heroes.get(by) ?? this.machines.get(by);
    if (a) {
      const dx = c.x - a.x;
      const dz = c.z - a.z;
      const d = Math.hypot(dx, dz) || 1;
      shove(c, (dx / d) * 3, 2.5, (dz / d) * 3);
      c.yaw = Math.atan2(dx, dz);
    } else shove(c, 0, 1.5, 0);
    this.emit({ t: "civ", id: idx, what: "die", by, x: c.x, y: c.y + 1, z: c.z });
    scare(this.civs, c.x, c.z, 28, this.cityRng);
  }

  private updateCivs(dt: number) {
    for (let i = 0; i < this.civs.length; i++) {
      if (stepCiv(this.civs[i], this.world, this.cityRng, dt) === "respawn") {
        this.civs[i] = newCiv(i, this.cityRng, this.world, (x, z) => this.heroNear(x, z, 70));
      }
    }
  }

  // -------------------------------------------------------------------------
  // Destructible structures
  // -------------------------------------------------------------------------
  /** Damage the structure a box belongs to (no-op for indestructible boxes). */
  private hitStructure(boxId: number, dmg: number, x: number, y: number, z: number, nx: number, ny: number, nz: number, by: string) {
    const root = structureOf(boxId);
    if (root < 0 || !(dmg > 0) || this.match.phase !== "playing") return;
    let st = this.structures.get(root);
    if (!st) {
      st = { dmg: 0, hp: structureInfo(root)!.hp * this.diff.enemyHp ** 0.3, lastHit: 0, lastFx: -9, collapsed: false, downT: 0 };
      this.structures.set(root, st);
    }
    if (st.collapsed) return;
    st.dmg += dmg;
    st.lastHit = this.time;
    if (dmg >= 6 || this.time - st.lastFx > 0.2) {
      st.lastFx = this.time;
      this.emit({ t: "structHit", root, x, y, z, nx, ny, nz, dmg: Math.round(dmg) });
    }
    if (st.dmg >= st.hp) {
      st.collapsed = true;
      st.dmg = st.hp;
      st.downT = 0;
      collapseBoxes(this.world.boxes, root);
      this.emit({ t: "collapse", root, by });
      const att = this.heroes.get(by);
      if (att) this.grant(att, 25, "Building destroyed");
    }
  }

  private structBounds = new Map<number, ReturnType<typeof structureBounds>>();

  /** Explosions damage every structure within reach. */
  private blastStructures(x: number, y: number, z: number, r: number, damage: number, by: string) {
    if (!(damage > 0) || r <= 0) return;
    for (const info of allStructures()) {
      let bb = this.structBounds.get(info.root);
      if (bb === undefined) {
        bb = structureBounds(info.root);
        this.structBounds.set(info.root, bb);
      }
      if (!bb) continue;
      const top = this.structures.get(info.root)?.collapsed ? this.world.boxes[info.root].maxY : bb.maxY;
      const cx = clamp(x, bb.minX, bb.maxX);
      const cy = clamp(y, bb.minY, top);
      const cz = clamp(z, bb.minZ, bb.maxZ);
      const d = len3(x - cx, y - cy, z - cz);
      if (d > r) continue;
      const len = d || 1;
      this.hitStructure(info.root, damage * STRUCT_AOE_MUL * (1 - 0.6 * (d / r)), cx, cy, cz, (x - cx) / len, (y - cy) / len, (z - cz) / len, by);
    }
  }

  private updateStructures(dt: number) {
    for (const [root, st] of this.structures) {
      if (st.collapsed) {
        st.downT += dt;
        if (st.downT < 240) continue;
        // Rebuild when nothing stands inside the footprint.
        const bb = structureBounds(root);
        if (!bb) continue;
        const inside = (x: number, z: number) => x > bb.minX - 2 && x < bb.maxX + 2 && z > bb.minZ - 2 && z < bb.maxZ + 2;
        let blocked = false;
        for (const o of this.heroes.values()) if (o.alive && inside(o.x, o.z)) blocked = true;
        for (const m of this.machines.values()) if (inside(m.x, m.z)) blocked = true;
        for (const v of this.vehicles) if (inside(v.body.x, v.body.z)) blocked = true;
        if (blocked) continue;
        restoreBoxes(this.world.boxes, root);
        this.structures.delete(root);
        this.emit({ t: "rebuild", root });
      } else if (this.time - st.lastHit > 120) {
        st.dmg -= st.hp * 0.01 * dt;
        if (st.dmg <= 0) this.structures.delete(root);
      }
    }
  }

  /** Damage per structure for clients: 0..99, 100 = collapsed. */
  structureLevels(out: Map<number, number>) {
    out.clear();
    for (const [root, st] of this.structures) out.set(root, st.collapsed ? 100 : Math.min(99, Math.floor((st.dmg / st.hp) * 100)));
    return out;
  }

  endMatch(reason: string) {
    const m = this.match;
    if (m.phase === "ended") return;
    m.phase = "ended";
    m.endReason = reason;
    const ranked = [...this.heroes.values()].sort((a, b) => b.score - a.score || b.kills - a.kills);
    let winners: SimHero[] = [];
    if (this.mode.id === "siege") {
      m.winner = reason === "victory" ? "DEFENDERS" : "MACHINES";
      if (reason === "victory") winners = ranked;
    } else if (this.mode.teams) {
      m.winner = m.team0 === m.team1 ? "DRAW" : m.team0 > m.team1 ? "ALPHA" : "BRAVO";
      winners = m.team0 === m.team1 ? [] : ranked.filter((p) => p.team === (m.team0 > m.team1 ? 0 : 1));
    } else if (this.mode.id === "deathmatch") {
      m.winner = ranked[0]?.name ?? "";
      winners = ranked.slice(0, 1);
    }
    for (const p of winners) this.grant(p, CREDITS.WIN, "Victory");
    this.result = {
      mode: this.mode.id,
      difficulty: this.settings.difficulty,
      reason,
      winner: m.winner,
      success: this.mode.id !== "siege" || reason === "victory",
      wave: m.wave,
      team0: m.team0,
      team1: m.team1,
      players: ranked.map((p) => ({ id: p.id, name: p.name, hero: p.hero, team: p.team, bot: p.bot, kills: p.kills, deaths: p.deaths, assists: p.assists, score: p.score, earned: p.earned })),
    };
    this.projs.clear();
    this.areas.clear();
    this.emit({ t: "matchEnd", reason, winner: m.winner });
  }

  getResult(): MatchResult | null {
    return this.result;
  }
}

function nearest(arr: number[], v: number) {
  let best = arr[0];
  for (const a of arr) if (Math.abs(a - v) < Math.abs(best - v)) best = a;
  return best;
}

function rotateYaw(d: Vec3, ang: number, out: Vec3): Vec3 {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  out.x = d.x * c - d.z * s;
  out.y = d.y;
  out.z = d.x * s + d.z * c;
  return out;
}
