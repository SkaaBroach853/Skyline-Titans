// The in-match client. Runs the local hero with client-side prediction
// (shared physics), a collision-aware third-person camera, crosshair aiming
// and ability casting; renders every other hero and machine from the
// authoritative room state with snapshot interpolation; turns server events
// into effects, sounds and HUD updates.
import * as THREE from "three";
import {
  ALL_SLOTS,
  C2S,
  COMBAT,
  FLAG,
  HEROES,
  MACHINES,
  S2C,
  VEHICLE,
  WORLD,
  abilityOf,
  applyBlink,
  applyDash,
  applyGrapple,
  applyImpulse,
  applyLeap,
  applyLaunch,
  applyLevitate,
  collapseBoxes,
  encodePose,
  getCity,
  getWorld,
  isHeroId,
  isWater,
  knockVehicle,
  newBody,
  newVehicleBody,
  padAt,
  fleetColors,
  forwardSpeed,
  CIV,
  restoreBoxes,
  stepBody,
  stepVehicle,
  structureBounds,
  type Body,
  type DriveInput,
  type HeroConfig,
  type HeroId,
  type MachineKind,
  type MatchResult,
  type MoveInput,
  type MoveMode,
  type ProfileView,
  type SimEvent,
  type Slot,
  type VehicleBody,
} from "@st/shared";
import { Crowd, type CivS } from "../civilians/Crowd";
import type { Engine } from "../engine/Engine";
import { Effects, fxStyle } from "../effects/Effects";
import { HeroModel } from "../heroes/HeroModel";
import { MachineModel } from "../machines/MachineModel";
import { Minimap, type MapMarker } from "../hud/Minimap";
import { Overlay, type PlateInfo } from "../hud/Overlay";
import type { HudStore, ScoreRow } from "../hud/store";
import { applyProfile, type NetRoom } from "../net/api";
import { audio } from "../systems/audio";
import { getSettings } from "../systems/settings";
import { VehicleFleet } from "../vehicles/VehicleFleet";
import { SIGNAL_CLOCK } from "../world/street";
import { Input } from "./Input";

// ---------------------------------------------------------------------------
// Reflected room state shapes (Colyseus schema decoded on the client)
// ---------------------------------------------------------------------------
interface HeroS {
  name: string;
  hero: string;
  team: number;
  bot: boolean;
  level: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  mode: string;
  ax: number;
  ay: number;
  az: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawn: number;
  flags: number;
  ult: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  earned: number;
  epoch: number;
  connected: boolean;
  vehicle: number;
}
interface VehicleS {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  steer: number;
  hp: number;
  driver: string;
  wrecked: boolean;
  flipped: boolean;
}
interface MachineS {
  kind: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  hp: number;
  maxHp: number;
  flags: number;
}
interface ProjS {
  key: string;
  owner: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
}
interface AreaS {
  key: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  left: number;
}
interface MapLike<T> {
  get(k: string): T | undefined;
  forEach(cb: (v: T, k: string) => void): void;
  size: number;
}
interface RoomStateS {
  code: string;
  isPrivate: boolean;
  match: {
    mode: string;
    difficulty: string;
    phase: string;
    elapsed: number;
    timeLeft: number;
    wave: number;
    waves: number;
    lives: number;
    intermission: number;
    team0: number;
    team1: number;
    koLimit: number;
    endReason: string;
    winner: string;
    restartIn: number;
    round: number;
  };
  heroes: MapLike<HeroS>;
  machines: MapLike<MachineS>;
  projs: MapLike<ProjS>;
  areas: MapLike<AreaS>;
  vehicles: MapLike<VehicleS>;
  civs?: MapLike<CivS>;
  structures: MapLike<number>;
}

/** Optional Environment features (space, water, destructible buildings). */
interface EnvExtras {
  splash?(x: number, z: number, strength: number): void;
  setStructureDamage?(root: number, frac: number): void;
  collapseStructure?(root: number, animate: boolean): void;
  restoreStructure?(root: number): void;
  resetStructures?(): void;
  addScorch?(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number): void;
  cloudTouch?(key: object, x: number, y: number, z: number, vx: number, vy: number, vz: number, dt: number): number;
}

type Mount = "chest" | "wristL" | "wristR" | "podL" | "podR" | "back";
interface ModelMounts {
  getMountWorld?(out: THREE.Vector3, mount: Mount): THREE.Vector3;
}

interface CarVis {
  buf: Sample[];
  last: { x: number; y: number; z: number; yaw: number };
  pos: THREE.Vector3;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  prevSpeed: number;
}

interface Sample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

interface RemoteHero {
  id: string;
  heroId: HeroId;
  model: HeroModel;
  buf: Sample[];
  last: { x: number; y: number; z: number; yaw: number };
  pos: THREE.Vector3;
  facing: number;
  castAt: number;
  vy: number;
  speed: number;
  /** 3D velocity estimate (for sonic effects and banking). */
  vel: THREE.Vector3;
  turn: number;
  channelSlot: Slot;
  boomArmed: boolean;
  ringT: number;
  wasWet: boolean;
}

interface RemoteMachine {
  id: string;
  kind: MachineKind;
  model: MachineModel;
  buf: Sample[];
  last: { x: number; y: number; z: number; yaw: number };
  pos: THREE.Vector3;
  yaw: number;
  speed: number;
}

const INTERP_MS = 110;
const TEAM_COLORS = ["#4fb3ff", "#ff6b5b"];
const ENEMY_COLOR = "#ff5a4a";
const ALLY_COLOR = "#59d6ff";
const MACHINE_COLOR = "#ff8a3c";

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpM = new THREE.Vector3();
const tmpN = new THREE.Vector3();

/** Sonic effects thresholds (m/s). */
const SONIC_RING = 70;
const SONIC_BOOM = 95;
const SONIC_REARM = 80;

function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function heroOf(s: string): HeroId {
  return isHeroId(s) ? s : "aegis";
}

function sampleAt(buf: Sample[], t: number, out: THREE.Vector3): number {
  // Returns interpolated yaw; writes position.
  if (buf.length === 0) return 0;
  if (t <= buf[0].t) {
    out.set(buf[0].x, buf[0].y, buf[0].z);
    return buf[0].yaw;
  }
  for (let i = buf.length - 1; i >= 0; i--) {
    const a = buf[i];
    if (a.t <= t) {
      const b = buf[i + 1];
      if (!b) {
        // Extrapolate briefly from the last two samples.
        const p = buf[i - 1];
        if (p && t - a.t < 220) {
          const k = (t - a.t) / Math.max(1, a.t - p.t);
          out.set(a.x + (a.x - p.x) * Math.min(k, 3), a.y + (a.y - p.y) * Math.min(k, 3), a.z + (a.z - p.z) * Math.min(k, 3));
        } else out.set(a.x, a.y, a.z);
        return a.yaw;
      }
      const f = (t - a.t) / Math.max(1, b.t - a.t);
      out.set(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f);
      let dy = b.yaw - a.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      return a.yaw + dy * f;
    }
  }
  return buf[0].yaw;
}

function dampAngle(cur: number, target: number, k: number) {
  let d = target - cur;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return cur + d * k;
}

export class Game {
  readonly input: Input;
  private world = getWorld();
  private effects: Effects;
  private overlay: Overlay;
  readonly minimap: Minimap;
  private disposers: (() => void)[] = [];
  private leaving = false;

  // Local hero
  private myId: string;
  private body: Body = newBody();
  private cfg: HeroConfig = HEROES.aegis;
  private myHero: HeroId = "aegis";
  private model: HeroModel | null = null;
  private epoch = -1;
  private cds: Record<Slot, number> = { primary: 0, secondary: 0, skill: 0, ultimate: 0, power: 0 };
  private channelSlot: Slot = "ultimate";
  // Flight feel
  private prevFacing = 0;
  private turnRate = 0;
  private prevSpeed = 0;
  private accel = 0;
  private boomArmed = true;
  private ringT = 0;
  private wasWet = false;
  private launchCd = 0;
  // Driving
  private car: VehicleBody | null = null;
  private carId = -1;
  private carSteerVis = 0;
  /** Smoothed copy of the server match clock (drives the traffic lights). */
  private sigClock = -1;
  private lookIdle = 0;
  private fleet: VehicleFleet;
  private crowd: Crowd;
  private cars = new Map<number, CarVis>();
  // Destruction
  private structKnown = new Map<number, number>();
  private structSynced = false;
  private envRef: EnvExtras | null = null;
  /** Per hero (this = local player, RemoteHero objects): cloud density last frame + wake timer. */
  private cloudState = new WeakMap<object, { d: number; t: number }>();
  private castAt = 0;
  private facing = 0;
  private poseT = 0;
  private alive = true;
  private flags = 0;
  private ult = 0;
  private hp = 1;
  private lastHp = -1;
  private camYaw = 0;
  private camPitch = -0.12;
  private camDist = 6;
  private camPos = new THREE.Vector3();
  private shake = 0;
  private jumpWasDown = false;
  private flyRequested = false;
  private landT = 0;
  private aimPoint = new THREE.Vector3();
  private aimTarget: string | null = null;
  private combatT = 0;

  // Remote
  private heroes = new Map<string, RemoteHero>();
  private machines = new Map<string, RemoteMachine>();
  private projSeen = new Map<string, { x: number; y: number; z: number }>();
  private round = 0;
  private hudT = 0;
  private mapT = 0;

  constructor(
    private engine: Engine,
    private room: NetRoom,
    private hud: HudStore,
    private container: HTMLElement,
    private onExit: () => void,
  ) {
    this.myId = room.sessionId;
    this.input = new Input(engine.renderer.domElement);
    this.input.onLockChange = (locked) => {
      this.hud.draft.locked = locked;
      if (!locked && !this.hud.draft.chatOpen && !this.hud.draft.showHeroes && !this.leaving) this.hud.draft.paused = true;
      if (locked) this.hud.draft.paused = false;
      this.hud.publish();
    };
    this.effects = new Effects(engine.quality);
    this.effects.distort = engine.distort;
    engine.scene.add(this.effects.root);
    this.overlay = new Overlay(container);
    this.fleet = new VehicleFleet(
      fleetColors(),
      engine.quality,
    );
    engine.scene.add(this.fleet.root);
    this.crowd = new Crowd(CIV.COUNT, engine.quality);
    engine.scene.add(this.crowd.root);
    this.effects.setGround((x, z) => this.world.ground(x, z));
    this.minimap = new Minimap(210);
    this.resize();
    window.addEventListener("resize", this.resize);
    this.camYaw = 0;

    // Messages
    room.onMessage(S2C.EVENTS, (evts: SimEvent[]) => this.onEvents(evts));
    room.onMessage(S2C.PROFILE, (p: ProfileView) => {
      applyProfile(p);
      this.hud.draft.credits = p.credits;
    });
    room.onMessage(S2C.CORRECT, (c: { x: number; y: number; z: number; hard: boolean }) => {
      if (this.car) return; // the car body is authoritative from the driver
      const d = Math.hypot(c.x - this.body.x, c.y - this.body.y, c.z - this.body.z);
      if (d > 0.5) {
        this.body.x = c.x;
        this.body.y = c.y;
        this.body.z = c.z;
        if (d > 4) this.body.vx = this.body.vy = this.body.vz = 0;
      }
    });
    room.onMessage(S2C.NOTICE, (n: { kind: "join" | "leave" | "chat" | "info"; text: string; name?: string }) => this.chat(n.kind, n.text, n.name));
    room.onMessage(S2C.CHAT, (c: { name: string; text: string; team: number }) => this.chat("chat", c.text, c.name, c.team));
    room.onMessage(S2C.RESULT, (r: MatchResult) => this.onResult(r));
    room.onLeave((code: number) => {
      if (this.leaving) return;
      this.hud.draft.disconnected = code === 4000 || code === 1000 ? "You left the room." : "Connection to the server was lost.";
      this.input.unlock();
      this.hud.publish();
    });

    // Test hook for the automated browser check (opt-in, read-mostly: it only
    // turns the camera; movement still goes through normal input and physics).
    if (localStorage.getItem("st-test") === "1") {
      const w = window as unknown as { __st?: unknown };
      w.__st = {
        pos: () => ({ x: this.body.x, y: this.body.y, z: this.body.z, mode: this.body.mode, onGround: this.body.onGround }),
        face: (x: number, z: number) => {
          this.camYaw = Math.atan2(-(x - this.body.x), -(z - this.body.z));
          this.camPitch = -0.1;
        },
        nearestCar: () => {
          // prefer a parked car we can walk straight to
          let best: { x: number; z: number; d: number; clear: boolean } | null = null;
          const b = this.body;
          this.state?.vehicles.forEach((v) => {
            if (v.wrecked || v.driver || v.speed > 0.5) return;
            const d = Math.hypot(v.x - b.x, v.z - b.z);
            const clear = Math.abs(v.y - b.y) < 2 && !this.world.segmentBlocked({ x: b.x, y: b.y + 1, z: b.z }, { x: v.x, y: v.y + 1, z: v.z });
            const score = d + (clear ? 0 : 1000);
            if (!best || score < best.d + (best.clear ? 0 : 1000)) best = { x: v.x, z: v.z, d, clear };
          });
          return best;
        },
        pads: () => getCity().pads.map((p) => ({ id: p.id, x: p.x, y: p.y, z: p.z })),
        driving: () => this.carId,
        carSpeed: () => (this.car ? Math.hypot(this.car.vx, this.car.vz) : 0),
        structures: () => this.state?.structures.size ?? 0,
        city: () => {
          let civs = 0;
          let alive = 0;
          let near: { x: number; z: number; d: number } | null = null;
          this.state?.civs?.forEach((c) => {
            civs++;
            if (c.st >= 2) return;
            alive++;
            const d = Math.hypot(c.x / 10 - this.body.x, c.z / 10 - this.body.z);
            if (!near || d < near.d) near = { x: c.x / 10, z: c.z / 10, d };
          });
          let moving = 0;
          this.state?.vehicles.forEach((v) => {
            if (!v.driver && Math.abs(v.speed) > 3) moving++;
          });
          return { civs, alive, near, moving };
        },
      };
      this.disposers.push(() => delete w.__st);
    }
    this.disposers.push(engine.onUpdate((dt, t) => this.update(dt, t)));
    this.disposers.push(engine.onLateUpdate((dt) => this.lateUpdate(dt)));
    this.hud.draft.code = room.roomId;
    this.chat("system", `Entered the city. Room code ${room.roomId}`);
    this.hud.publish();
    audio.startMusic();
  }

  private get env(): EnvExtras | null {
    return this.engine.env as unknown as EnvExtras | null;
  }

  private get state(): RoomStateS | null {
    const s = this.room.state as RoomStateS | undefined;
    return s && s.heroes ? s : null;
  }

  private resize = () => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.overlay.resize(w, h);
    this.effects.setViewportHeight(h * Math.min(window.devicePixelRatio, 1.5));
  };

  // -------------------------------------------------------------------------
  // Commands from the UI
  // -------------------------------------------------------------------------
  sendChat(text: string) {
    const t = text.trim();
    if (t) this.room.send(C2S.CHAT, t);
  }

  switchHero(hero: HeroId) {
    this.room.send(C2S.HERO, hero);
  }

  resume() {
    this.hud.draft.paused = false;
    this.hud.draft.showHeroes = false;
    this.hud.draft.chatOpen = false;
    this.input.enabled = true;
    this.input.lock();
    this.hud.publish();
  }

  setUiOpen(open: boolean) {
    this.input.enabled = !open;
    if (open) {
      this.input.clear();
      this.input.unlock();
    }
  }

  async leave() {
    this.leaving = true;
    try {
      await this.room.leave(true);
    } catch {
      // already gone
    }
    this.onExit();
  }

  // -------------------------------------------------------------------------
  // Main update
  // -------------------------------------------------------------------------
  private update(dt: number, time: number) {
    const st = this.state;
    if (!st) return;
    const now = performance.now();
    const me = st.heroes.get(this.myId);

    // Round change (new match): reset local state.
    if (st.match.round !== this.round) {
      this.round = st.match.round;
      this.hud.draft.result = null;
    }

    // Traffic lights follow the server's match clock, so they match what the
    // traffic AI obeys; run it locally between patches and ease towards it.
    const el = st.match.elapsed;
    if (st.match.phase !== "ended") this.sigClock += dt;
    if (this.sigClock < 0 || Math.abs(this.sigClock - el) > 0.75) this.sigClock = el;
    else this.sigClock += (el - this.sigClock) * Math.min(1, dt * 0.8);
    SIGNAL_CLOCK.value = this.sigClock;

    this.syncStructures(st);
    if (me) this.syncLocal(me, dt, time);
    this.handleGlobalKeys();
    this.syncRemotes(st, now, dt);
    this.syncVehicles(st, now, dt, time);
    this.syncWorldObjects(st);
    this.effects.update(dt, time);
    this.input.endFrame();

    // Music intensity: recent combat or enemies close.
    this.combatT = Math.max(0, this.combatT - dt);
    audio.setIntensity(this.combatT > 0 ? 1 : 0.15);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 1 / 12;
      this.publishHud(st, me ?? null);
    }
  }

  private lateUpdate(dt: number) {
    this.overlay.update(dt, this.engine.camera);
    // jet heat haze (screen-space refraction behind every nearby flier)
    const sink = this.engine.distort.addHeat;
    this.model?.collectHeat(sink);
    for (const r of this.heroes.values()) r.model.collectHeat(sink);
    this.mapT -= dt;
    if (this.mapT <= 0) {
      this.mapT = 1 / 15;
      this.drawMinimap();
    }
  }

  private handleGlobalKeys() {
    const inp = this.input;
    const d = this.hud.draft;
    const board = inp.held("board");
    if (board !== d.showBoard) {
      d.showBoard = board;
      this.hud.publish();
    }
    if (d.showHeroes) {
      // The hero menu disables game input; H or Esc still close it.
      if (inp.rawHit("heroes") || inp.rawKey("Escape")) {
        d.showHeroes = false;
        this.hud.publish();
        this.resume();
      }
    } else if (inp.hit("heroes")) {
      d.showHeroes = true;
      this.setUiOpen(true);
      this.hud.publish();
    }
    if (inp.hit("chat") && inp.locked) {
      d.chatOpen = true;
      this.setUiOpen(true);
      this.hud.publish();
    }
    if (inp.hit("map")) this.minimap.toggleZoom();
  }

  // -------------------------------------------------------------------------
  // Local hero
  // -------------------------------------------------------------------------
  private rebuildLocalModel(hero: HeroId) {
    if (this.model) {
      this.engine.scene.remove(this.model.root);
      this.model.dispose();
    }
    this.myHero = hero;
    this.cfg = HEROES[hero];
    this.model = new HeroModel(hero, { quality: this.engine.quality });
    this.engine.scene.add(this.model.root);
    this.camDist = 4.2 + this.cfg.height * 1.15;
  }

  private mods() {
    const f = this.flags;
    let speedMul = 1;
    if (f & FLAG.SLOW) speedMul *= 0.7;
    if (f & FLAG.RAMPAGE) speedMul *= 1.3;
    if (f & FLAG.OVERCLOCK) speedMul *= 1.6;
    return { speedMul, rooted: !!(f & (FLAG.FREEZE | FLAG.STUN | FLAG.SNARE)), sizeMul: f & FLAG.RAMPAGE ? 1.3 : 1 };
  }

  private syncLocal(me: HeroS, dt: number, time: number) {
    const hero = heroOf(me.hero);
    if (hero !== this.myHero || !this.model) this.rebuildLocalModel(hero);
    // (Re)spawn: teleport to the server's spawn point.
    if (me.epoch !== this.epoch) {
      this.epoch = me.epoch;
      this.body = newBody(me.x, me.y, me.z);
      this.camYaw = me.yaw;
      this.facing = me.yaw;
      this.cds = { primary: 0, secondary: 0, skill: 0, ultimate: 0, power: 0 };
      this.flyRequested = false;
      this.boomArmed = true;
    }
    const wasAlive = this.alive;
    this.alive = me.alive;
    this.flags = me.flags;
    this.ult = me.ult;
    this.hp = me.hp;
    if (this.lastHp >= 0 && me.hp < this.lastHp - 0.5 && me.alive) {
      this.hud.draft.damageAt = performance.now();
      this.combatT = 6;
    }
    this.lastHp = me.hp;
    if (wasAlive && !this.alive) {
      audio.play("koed");
      this.input.clear();
    }

    const inp = this.input;
    const s = getSettings();
    // Camera look
    const sens = 0.0022 * s.sensitivity;
    this.camYaw -= inp.mouseDx * sens;
    if (Math.abs(inp.mouseDx) + Math.abs(inp.mouseDy) > 0.5) this.lookIdle = 0;
    else this.lookIdle += dt;
    // Driving: the chase camera swings back behind the car when the mouse is idle.
    if (this.car && this.lookIdle > 0.5 && Math.hypot(this.car.vx, this.car.vz) > 3) {
      // swing the chase camera in behind the car (heading of travel when reversing too)
      const back = forwardSpeed(this.car) < -1;
      this.camYaw = dampAngle(this.camYaw, this.car.yaw + (back ? Math.PI : 0), 1 - Math.exp(-3.5 * dt));
      this.camPitch += (-0.16 - this.camPitch) * (1 - Math.exp(-2 * dt));
    }
    this.camPitch -= inp.mouseDy * sens * (s.invertY ? -1 : 1);
    this.camPitch = Math.max(-1.35, Math.min(1.25, this.camPitch));

    for (const sl of ALL_SLOTS) this.cds[sl] = Math.max(0, this.cds[sl] - dt * (this.flags & FLAG.OVERCLOCK ? 3 : 1));
    this.launchCd = Math.max(0, this.launchCd - dt);

    // Getting in / out of a car (the server decides; we follow its state).
    const st = this.state;
    if (me.vehicle >= 0 && this.carId !== me.vehicle) {
      const vs = st?.vehicles.get(String(me.vehicle));
      if (vs) {
        this.car = newVehicleBody(vs.x, vs.y, vs.z, vs.yaw);
        this.carId = me.vehicle;
        this.body.mode = "drive";
        this.flyRequested = false;
        audio.play("door", null, 0.8);
        this.effects.setChannel("me", null, null, "");
        this.effects.setChannel("me:R", null, null, "");
      }
    } else if (me.vehicle < 0 && this.carId >= 0) {
      const c = this.car;
      this.carId = -1;
      this.car = null;
      this.body = newBody(me.x, me.y, me.z);
      if (c) {
        this.body.vx = c.vx * 0.5;
        this.body.vz = c.vz * 0.5;
      }
      this.body.mode = "air";
      audio.play("door", null, 0.8);
      audio.setEngine(0, 0);
    }

    let ev = { landed: 0, jumped: false, leapLaunched: false, swingStart: false, swingEnd: false };
    if (this.alive && this.car) {
      this.driveStep(dt);
    } else if (this.alive) {
      const mi: MoveInput = {
        fwd: (inp.held("fwd") ? 1 : 0) - (inp.held("back") ? 1 : 0),
        right: (inp.held("right") ? 1 : 0) - (inp.held("left") ? 1 : 0),
        jump: inp.held("jump"),
        jumpPressed: inp.hit("jump"),
        sprint: inp.held("sprint"),
        down: inp.held("down"),
        flyToggle: inp.hit("fly"),
        yaw: this.camYaw,
        pitch: this.camPitch,
      };
      const wasAir = !this.body.onGround;
      ev = stepBody(this.body, mi, this.cfg, this.world, dt, this.mods());
      if (ev.jumped) audio.play("jump", null, 0.6);
      if (ev.landed > 14) {
        audio.play(ev.landed > 30 || this.cfg.mass > 2 ? "stomp" : "land", null, Math.min(1, ev.landed / 30));
        this.shake = Math.max(this.shake, Math.min(0.6, ev.landed / 60) * (this.cfg.mass > 2 ? 1.6 : 1));
        if (this.cfg.mass > 2) this.effects.ring(this.body.x, this.body.y, this.body.z, 0xd8c8a8, 8, 36, 0.5);
      }
      if (ev.swingStart) audio.play("web", null, 0.7);
      this.checkLaunchPad(wasAir);
      this.handleCasting(time);
      this.jumpWasDown = mi.jump;
    }
    if (inp.hit("car") && this.alive && inp.locked) this.toggleCar();

    // Facing: aim direction while attacking/flying, otherwise movement direction.
    const b = this.body;
    const hs = Math.hypot(b.vx, b.vz);
    const sp3 = Math.hypot(b.vx, b.vy, b.vz);
    const aiming = performance.now() - this.castAt < 900 || (this.flags & FLAG.CHANNEL) !== 0 || this.input.primaryHeld();
    let target = this.facing;
    if (this.car) target = this.car.yaw;
    else if (b.mode === "climb") target = Math.atan2(b.wnx, b.wnz);
    else if (aiming || b.mode === "fly" || (b.mode === "ground" && hs > 1.2 && hs < Math.min(this.cfg.run * 1.15, 16))) target = this.camYaw;
    else if (hs > 1.2) target = Math.atan2(-b.vx, -b.vz);
    this.facing = this.car ? target : dampAngle(this.facing, target, 1 - Math.exp(-14 * dt));

    // Banking inputs: turn rate (+ = turning right), local velocity, acceleration.
    const dYaw = wrapAngle(this.facing - this.prevFacing);
    this.prevFacing = this.facing;
    const turnNow = dt > 0 ? -dYaw / dt : 0;
    this.turnRate += (Math.max(-4, Math.min(4, turnNow)) - this.turnRate) * Math.min(1, dt * 10);
    const fx = -Math.sin(this.facing);
    const fz = -Math.cos(this.facing);
    const fwdV = b.vx * fx + b.vz * fz;
    const sideV = b.vx * -fz + b.vz * fx;
    const accNow = dt > 0 ? (sp3 - this.prevSpeed) / dt : 0;
    this.prevSpeed = sp3;
    this.accel += (accNow - this.accel) * Math.min(1, dt * 6);
    const boosting = b.mode === "fly" && this.input.held("sprint") && !this.car;

    // Model
    const m = this.model!;
    m.root.visible = !this.car;
    m.root.position.set(b.x, b.y, b.z);
    m.root.rotation.y = this.facing;
    m.root.scale.setScalar(this.flags & FLAG.RAMPAGE ? 1.3 : 1);
    m.update(dt, {
      speed: hs,
      vy: b.vy,
      mode: b.mode === "drive" ? "ground" : b.mode,
      onGround: b.onGround,
      pitch: this.camPitch,
      flags: this.flags,
      alive: this.alive,
      charging: b.charge > 0.05,
      turn: this.turnRate,
      boost: boosting,
      fwd: fwdV,
      side: sideV,
      accel: this.accel,
    });
    this.engine.focus.set(b.x, b.y, b.z);

    // Supersonic flight: pressure rings and a boom when crossing the barrier.
    if (!this.car && this.alive) this.sonic(b.x, b.y + this.cfg.height * 0.5, b.z, b.vx, b.vy, b.vz, b.mode === "fly", dt, true);
    if (!this.car && this.alive && b.mode === "fly") { const ww = isWater(b.x, b.z); this.effects.thrustWash(b.x, ww ? WORLD.WATER_Y : this.world.ground(b.x, b.z), b.z, b.y, dt, ww); }
    audio.setThrust(!this.car && b.mode === "fly" ? Math.max(0.15, Math.min(1, (sp3 - 20) / 90)) * (boosting ? 1 : 0.6) : 0);
    // Water entry
    const wet = !this.car && isWater(b.x, b.z) && b.y < WORLD.WATER_Y + 0.4;
    if (wet && !this.wasWet && this.alive) {
      const strength = Math.min(3, Math.abs(b.vy) / 10 + hs / 40 + 0.3);
      this.effects.splash(b.x, WORLD.WATER_Y, b.z, strength);
      this.env?.splash?.(b.x, b.z, strength);
      audio.play("splash", null, Math.min(1, 0.4 + strength / 3));
    }
    this.wasWet = wet;

    // Swing line + channel beams
    m.root.updateMatrixWorld();
    if (b.mode === "swing") this.effects.setLine("me", m.getHandWorld(tmpA, "right"), tmpB.set(b.ax, b.ay, b.az));
    else this.effects.setLine("me", null, null);
    if (this.flags & FLAG.CHANNEL && !this.car) {
      this.computeAim();
      this.drawChannel("me", m, this.myHero, this.channelSlot, this.aimPoint);
    } else {
      this.effects.setChannel("me", null, null, "");
      this.effects.setChannel("me:R", null, null, "");
    }

    // Pose to the server at INPUT_HZ.
    this.poseT -= dt;
    if (this.poseT <= 0 && this.alive) {
      this.poseT = 0.05;
      this.room.send(C2S.POSE, this.pose());
    }
    this.updateCamera(dt);
    audio.setListener(this.engine.camera.position.x, this.engine.camera.position.y, this.engine.camera.position.z, this.camYaw);
  }

  /** Channelled beams: Twin Lasers from both wrists, Core Beam from the chest, others from the hand. */
  private drawChannel(id: string, model: HeroModel, hero: HeroId, slot: Slot, aim: THREE.Vector3) {
    const mm = model as unknown as ModelMounts;
    const key = `${hero}:${slot}`;
    if (slot === "power" && mm.getMountWorld) {
      const l = mm.getMountWorld(tmpM, "wristL").clone();
      const r = mm.getMountWorld(tmpN, "wristR").clone();
      this.effects.setChannel(id, l, aim.clone(), key);
      this.effects.setChannel(`${id}:R`, r, aim.clone(), key);
      return;
    }
    const from = hero === "aegis" && mm.getMountWorld ? mm.getMountWorld(tmpM, "chest") : model.getHandWorld(tmpM, "right");
    this.effects.setChannel(id, from.clone(), aim.clone(), key);
    this.effects.setChannel(`${id}:R`, null, null, "");
  }

  /** Pressure rings above SONIC_RING m/s and a boom when breaking SONIC_BOOM. */
  /**
   * Flying through clouds: the environment carves a tunnel; here the hero
   * throws a bow wave of cloud on the way in, trails vapour while inside and
   * drags a plume of torn cloud out with it.
   */
  private cloudFly(key: object, x: number, y: number, z: number, vx: number, vy: number, vz: number, dt: number) {
    const touch = this.env?.cloudTouch;
    if (!touch || y < 300) return;
    const cam = this.engine.camera.position;
    if (key !== this && (x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2 > 900 * 900) return;
    const d = touch.call(this.env, key, x, y, z, vx, vy, vz, dt);
    let st = this.cloudState.get(key);
    if (!st) this.cloudState.set(key, (st = { d: 0, t: 0 }));
    const sp = Math.hypot(vx, vy, vz);
    if (d > 0.22 && st.d <= 0.22 && sp > 25) this.effects.cloudBurst(x, y, z, vx, vy, vz, false, sp / 90);
    else if (d < 0.12 && st.d >= 0.12 && sp > 25) this.effects.cloudBurst(x, y, z, vx, vy, vz, true, sp / 90);
    st.t -= dt;
    if (d > 0.12 && sp > 18 && st.t <= 0) {
      st.t = 0.035;
      this.effects.cloudWake(x, y, z, vx, vy, vz, d);
    }
    st.d = d;
  }

  private sonic(x: number, y: number, z: number, vx: number, vy: number, vz: number, flying: boolean, dt: number, local: boolean, r?: RemoteHero) {
    if (flying) this.cloudFly(local ? this : (r ?? this), x, y, z, vx, vy, vz, dt);
    const sp = Math.hypot(vx, vy, vz);
    let armed = local ? this.boomArmed : (r?.boomArmed ?? true);
    let ringT = (local ? this.ringT : (r?.ringT ?? 0)) - dt;
    if (flying && sp > SONIC_RING) {
      if (ringT <= 0) {
        // transonic: wisps of condensation peel off the body, and a faint pressure ripple
        ringT = 0.05;
        const k = 1.2 / sp;
        this.effects.sonicRing(x - vx * k, y - vy * k, z - vz * k, vx, vy, vz, Math.min(2, (sp - SONIC_RING) / 30));
      }
      if (armed && sp > SONIC_BOOM) {
        armed = false;
        this.effects.sonicBoom(x, y, z, vx, vy, vz);
        audio.play("sonicboom", local ? null : { x, y, z }, 1);
        const d = Math.hypot(x - this.body.x, y - this.body.y, z - this.body.z);
        if (local) this.shake = Math.max(this.shake, 0.55);
        else if (d < 80) this.shake = Math.max(this.shake, 0.4 * (1 - d / 80));
      }
    }
    if (sp < SONIC_REARM) armed = true;
    if (local) {
      this.boomArmed = armed;
      this.ringT = ringT;
    } else if (r) {
      r.boomArmed = armed;
      r.ringT = ringT;
    }
  }

  private checkLaunchPad(wasAir: boolean) {
    const b = this.body;
    if (this.launchCd > 0) return;
    // standing on the pad, or flying / hovering just above it
    if (!b.onGround && b.mode !== "fly" && b.mode !== "air") return;
    const pad = padAt(b.x, b.y, b.z);
    if (!pad) return;
    void wasAir;
    // the launch carries you: drop out of flight so the ride is not fought by the flight controls
    if (b.mode === "fly") {
      b.mode = "air";
      this.flyRequested = false;
    }
    applyLaunch(b, pad.path, pad.speed, pad.nudge);
    this.launchCd = 4;
    // Send the launch pose right away so the server sees us leave from the pad.
    this.room.send(C2S.POSE, this.pose());
    audio.play("launch");
    this.effects.ring(b.x, b.y + 0.2, b.z, 0x7ee0ff, 7, 60, 0.6);
    this.effects.burst(b.x, b.y + 0.5, b.z, 0xbff0ff, 40, 12, 0.6, 0.8, 0, 8);
    this.shake = Math.max(this.shake, 0.45);
    this.banner(pad.id === 2 ? "DESCENDING" : "LAUNCHING TO ORBIT", pad.label, "cyan", 2.5);
  }

  // -------------------------------------------------------------------------
  // Driving
  // -------------------------------------------------------------------------
  private nearestCar(): number {
    const st = this.state;
    if (!st) return -1;
    let best = -1;
    let bd: number = VEHICLE.ENTER_RANGE - 0.3;
    const b = this.body;
    st.vehicles.forEach((v, key) => {
      if (v.wrecked || v.driver) return;
      const d = Math.hypot(v.x - b.x, v.y - b.y, v.z - b.z);
      if (d < bd) {
        bd = d;
        best = Number(key);
      }
    });
    return best;
  }

  private toggleCar() {
    if (this.car) {
      this.room.send(C2S.CAR, { enter: false });
      return;
    }
    if (this.nearestCar() >= 0) {
      // Flush our position first so the server measures range from where we are.
      this.room.send(C2S.POSE, this.pose());
      this.room.send(C2S.CAR, { enter: true });
    } else audio.play("denied", null, 0.4);
  }

  private driveStep(dt: number) {
    const car = this.car!;
    const inp = this.input;
    const di: DriveInput = {
      throttle: (inp.held("fwd") ? 1 : 0) - (inp.held("back") ? 1 : 0),
      steer: (inp.held("right") ? 1 : 0) - (inp.held("left") ? 1 : 0),
      handbrake: inp.held("jump"),
      nitro: inp.held("sprint"),
    };
    const r = stepVehicle(car, di, this.world, dt);
    // other cars are solid: the physics step only knows the city, so push our
    // car out of any car it drives into (the server handles the other car)
    r.crash = Math.max(r.crash, this.carVsCars(car));
    if (r.crash > 7) {
      audio.play("crash", null, Math.min(1, r.crash / 25));
      this.shake = Math.max(this.shake, Math.min(0.7, r.crash / 40));
      const fx = -Math.sin(car.yaw);
      const fz = -Math.cos(car.yaw);
      this.effects.debrisBurst(car.x + fx * 2, car.y + 0.8, car.z + fz * 2, -fx, 0.4, -fz, Math.min(14, Math.round(r.crash / 3)), 6, 0x9aa0a8);
    }
    if (r.landed > 9) {
      audio.play("land", null, Math.min(1, r.landed / 20));
      this.shake = Math.max(this.shake, Math.min(0.5, r.landed / 40));
    }
    if (car.inWater && !this.wasWet) {
      this.effects.splash(car.x, WORLD.WATER_Y, car.z, 2);
      this.env?.splash?.(car.x, car.z, 2);
      audio.play("splash");
    }
    this.wasWet = car.inWater;
    const b = this.body;
    b.x = car.x;
    b.y = car.y;
    b.z = car.z;
    b.vx = car.vx;
    b.vy = car.vy;
    b.vz = car.vz;
    b.mode = "drive";
    b.onGround = car.onGround;
    const sp = Math.hypot(car.vx, car.vz);
    audio.setEngine(1, Math.min(1.3, sp / VEHICLE.MAX_SPEED + Math.abs(di.throttle) * 0.15 + (di.nitro && di.throttle > 0 ? 0.2 : 0)));
    if (di.nitro && di.throttle > 0 && sp > 20 && Math.random() < dt * 30) {
      const bx = car.x + Math.sin(car.yaw) * 2.3;
      const bz = car.z + Math.cos(car.yaw) * 2.3;
      this.effects.burst(bx, car.y + 0.5, bz, 0x6ec8ff, 2, 3, 0.25, 0.5);
    }
    this.carSteerVis = di.steer;
  }

  /** Separate the local car from the other cars; returns the impact speed (m/s). */
  private carVsCars(car: VehicleBody): number {
    const st = this.state;
    if (!st) return 0;
    let hit = 0;
    const fx = -Math.sin(car.yaw) * 1.4;
    const fz = -Math.cos(car.yaw) * 1.4;
    for (const [i, r] of this.cars) {
      if (i === this.carId) continue;
      const v = st.vehicles.get(String(i));
      if (!v) continue;
      const o = r.pos;
      if (Math.abs(o.x - car.x) > 6 || Math.abs(o.z - car.z) > 6 || Math.abs(o.y - car.y) > 1.6) continue;
      const ox = -Math.sin(r.yaw) * 1.4;
      const oz = -Math.cos(r.yaw) * 1.4;
      // closest pair of the three circles along each car (nose, middle, tail)
      let best = Infinity;
      let nx = 0;
      let nz = 0;
      for (let a = -1; a <= 1; a++) {
        const ax = car.x + fx * a;
        const az = car.z + fz * a;
        for (let c = -1; c <= 1; c++) {
          const dx = ax - (o.x + ox * c);
          const dz = az - (o.z + oz * c);
          const d = Math.hypot(dx, dz);
          if (d < best) {
            best = d;
            nx = d > 1e-4 ? dx / d : 1;
            nz = d > 1e-4 ? dz / d : 0;
          }
        }
      }
      const R = 2.1;
      if (best >= R) continue;
      car.x += nx * (R - best);
      car.z += nz * (R - best);
      // bounce off: equal masses, a little restitution
      const ovx = -Math.sin(r.yaw) * r.speed;
      const ovz = -Math.cos(r.yaw) * r.speed;
      const vn = (car.vx - ovx) * nx + (car.vz - ovz) * nz;
      if (vn < 0) {
        const j = -vn * 0.6;
        car.vx += nx * j;
        car.vz += nz * j;
        car.yawRate += (nx * fz - nz * fx) * vn * 0.02;
        hit = Math.max(hit, -vn);
      }
    }
    return hit;
  }

  private pose() {
    const b = this.body;
    const c = this.car;
    if (c) {
      return encodePose({ x: c.x, y: c.y, z: c.z, vx: c.vx, vy: c.vy, vz: c.vz, yaw: c.yaw, pitch: this.camPitch, mode: "drive", onGround: c.onGround, ax: c.steer, ay: c.pitch, az: c.roll }, this.epoch);
    }
    return encodePose({ x: b.x, y: b.y, z: b.z, vx: b.vx, vy: b.vy, vz: b.vz, yaw: this.camYaw, pitch: this.camPitch, mode: b.mode === "drive" ? "air" : b.mode, onGround: b.onGround, ax: b.ax, ay: b.ay, az: b.az }, this.epoch);
  }

  private updateCamera(dt: number) {
    const cam = this.engine.camera;
    const b = this.body;
    const rampage = this.flags & FLAG.RAMPAGE ? 1.3 : 1;
    const driving = !!this.car;
    const h = driving ? 2.2 : this.cfg.height * rampage;
    // Pivot over the right shoulder (centred over the roof when driving).
    const pivot = tmpA.set(b.x, b.y + h * 0.86 + 0.35, b.z);
    const rx = Math.cos(this.camYaw);
    const rz = -Math.sin(this.camYaw);
    const shoulder = driving ? 0 : 0.55 + this.cfg.radius * 0.8;
    pivot.x += rx * shoulder;
    pivot.z += rz * shoulder;
    const carSp = driving ? Math.hypot(this.car!.vx, this.car!.vz) : 0;
    const dist = driving ? 8.5 + carSp * 0.06 : (this.alive ? this.camDist : this.camDist * 1.8) * rampage;
    const cp = Math.cos(this.camPitch);
    const dir = tmpDir.set(Math.sin(this.camYaw) * cp, -Math.sin(this.camPitch), Math.cos(this.camYaw) * cp).normalize();
    // Collide with the city.
    const hit = this.world.raycast(pivot.x, pivot.y, pivot.z, dir.x, dir.y, dir.z, dist + 0.4);
    const d = hit ? Math.max(0.6, hit.dist - 0.4) : dist;
    const want = tmpB.copy(pivot).addScaledVector(dir, d);
    const ground = this.world.ground(want.x, want.z) + 0.4;
    if (want.y < ground) want.y = ground;
    // Smooth (fast, so aiming stays crisp).
    const k = 1 - Math.exp(-25 * dt);
    if (this.camPos.lengthSq() === 0 || this.camPos.distanceTo(want) > 30) this.camPos.copy(want);
    else this.camPos.lerp(want, k);
    cam.position.copy(this.camPos);
    // Shake
    if (this.shake > 0 && getSettings().cameraShake) {
      const s = this.shake * 0.35;
      cam.position.x += (Math.random() - 0.5) * s;
      cam.position.y += (Math.random() - 0.5) * s;
      cam.position.z += (Math.random() - 0.5) * s;
    }
    this.shake = Math.max(0, this.shake - dt * 1.8);
    const look = tmpDir.set(-Math.sin(this.camYaw) * cp, Math.sin(this.camPitch), -Math.cos(this.camYaw) * cp);
    cam.lookAt(cam.position.x + look.x, cam.position.y + look.y, cam.position.z + look.z);
    // Speed FOV kick
    const sp = Math.hypot(b.vx, b.vy, b.vz);
    const base = getSettings().fov;
    // FOV widens with speed; supersonic flight pushes it further.
    this.engine.setFov(base + Math.min(14, Math.max(0, sp - 14) * 0.35) + Math.min(10, Math.max(0, sp - 70) * 0.12));
  }

  /** Crosshair ray: nearest of world geometry and hostile entities. */
  private computeAim() {
    const cam = this.engine.camera;
    const o = cam.position;
    const dir = tmpDir.set(0, 0, -1).applyQuaternion(cam.quaternion).normalize();
    const max = 320;
    const wall = this.world.raycast(o.x, o.y, o.z, dir.x, dir.y, dir.z, max);
    let best = wall ? wall.dist : max;
    let target: string | null = null;
    const test = (id: string, x: number, y: number, z: number, r: number, hgt: number) => {
      // Ray vs vertical capsule approximated by a sphere stack.
      for (let i = 0; i < 3; i++) {
        const cy = y + hgt * (0.2 + i * 0.3);
        const ox = x - o.x;
        const oy = cy - o.y;
        const oz = z - o.z;
        const t = ox * dir.x + oy * dir.y + oz * dir.z;
        if (t < 1 || t > best) continue;
        const px = o.x + dir.x * t - x;
        const py = o.y + dir.y * t - cy;
        const pz = o.z + dir.z * t - z;
        const rr = r + 0.35;
        if (px * px + py * py + pz * pz <= rr * rr) {
          best = t;
          target = id;
        }
      }
    };
    for (const rh of this.heroes.values()) {
      const c = HEROES[rh.heroId];
      test(rh.id, rh.pos.x, rh.pos.y, rh.pos.z, c.radius, c.height);
    }
    for (const rm of this.machines.values()) {
      const c = MACHINES[rm.kind];
      test(rm.id, rm.pos.x, rm.pos.y, rm.pos.z, c.radius, c.height);
    }
    // Never aim at a point behind the hero (camera is behind the shoulder).
    best = Math.max(best, this.camDist + 1.5);
    this.aimPoint.set(o.x + dir.x * best, o.y + dir.y * best, o.z + dir.z * best);
    this.aimTarget = target;
    return this.aimPoint;
  }

  private handleCasting(time: number) {
    void time;
    if (!this.input.locked) return;
    const inp = this.input;
    if (this.flags & (FLAG.FREEZE | FLAG.STUN)) return;
    if (inp.primaryHeld()) this.tryCast("primary");
    if (inp.secondaryHeld()) this.tryCast("secondary");
    if (inp.hit("skill")) this.tryCast("skill");
    if (inp.hit("ult")) this.tryCast("ultimate");
    if (inp.powerPressed() && abilityOf(this.cfg, "power")) this.tryCast("power");
  }

  private tryCast(slot: Slot) {
    const a = abilityOf(this.cfg, slot);
    if (!a) return;
    if (slot === "ultimate") {
      if (this.ult < COMBAT.ULT_MAX - 0.5) {
        audio.play("denied", null, 0.6);
        return;
      }
      this.ult = 0;
    } else if (this.cds[slot] > 0) return;
    this.cds[slot] = slot === "ultimate" ? 0 : a.cooldown;
    const aim = this.computeAim();
    const b = this.body;
    const h = this.cfg.height;
    const ox = b.x;
    const oy = b.y + h * 0.72;
    const oz = b.z;
    const dir = tmpDir.set(aim.x - ox, aim.y - oy, aim.z - oz);
    const dl = dir.length();
    dir.normalize();
    const d = { x: dir.x, y: dir.y, z: dir.z };
    // Predict self-movement abilities locally (the server only validates them).
    switch (a.kind) {
      case "dash":
        applyDash(b, d, a.distance ?? 30, !!this.cfg.fly);
        audio.play("whoosh");
        break;
      case "blink": {
        const x0 = b.x;
        const y0 = b.y;
        const z0 = b.z;
        applyBlink(b, this.world, this.cfg, d, a.distance ?? 30);
        this.effects.blinkTrail(x0, y0, z0, b.x, b.y, b.z, fxStyle(`${this.myHero}:${slot}`).color);
        break;
      }
      case "grapple": {
        const p = applyGrapple(b, this.world, this.cfg, d, a.distance ?? 70);
        if (!p) audio.play("denied", null, 0.5);
        break;
      }
      case "leap": {
        const reach = Math.min(dl, a.distance ?? 70);
        const tx = ox + d.x * reach;
        const tz = oz + d.z * reach;
        applyLeap(b, tx, this.world.surfaceBelow(tx, tz, oy + d.y * reach + 4, 0.5), tz);
        break;
      }
      case "levitate":
        applyLevitate(b, a.distance ?? 25);
        break;
      case "beam":
        this.channelSlot = slot;
        break;
    }
    this.castAt = performance.now();
    this.facing = this.camYaw;
    this.combatT = Math.max(this.combatT, 5);
    this.room.send(C2S.CAST, { slot, x: aim.x, y: aim.y, z: aim.z, pose: this.pose() });
    this.model?.triggerCast(slot);
    const key = `${this.myHero}:${slot}`;
    const st = fxStyle(key);
    audio.play(slot === "ultimate" ? "ult" : st.castSound, null, slot === "primary" ? 0.7 : 1);
    if (slot === "power") this.shake = Math.max(this.shake, 0.25);
    if (slot === "ultimate") audio.play(st.castSound);
    if (this.model) {
      this.model.root.updateMatrixWorld();
      this.castMuzzle(this.model, this.myHero, slot, key);
    }
    if (a.kind === "melee" || a.kind === "cone") this.effects.swipe(key, b.x, b.y + h * 0.55, b.z, this.camYaw, a.kind === "melee" ? (a.range ?? 4) : (a.radius ?? 12), a.arc ?? 70);
  }

  /** Muzzle flash at the right mount: shoulder pods for missiles, wrists for lasers. */
  private castMuzzle(model: HeroModel, hero: HeroId, slot: Slot, key: string) {
    const mm = model as unknown as ModelMounts;
    if (hero === "aegis" && mm.getMountWorld && (slot === "secondary" || slot === "power")) {
      const pts: Mount[] = slot === "secondary" ? ["podL", "podR"] : ["wristL", "wristR"];
      for (const m of pts) {
        const p = mm.getMountWorld(tmpM, m);
        this.effects.muzzle(key, p.x, p.y, p.z);
        if (slot === "secondary") this.effects.burst(p.x, p.y, p.z, 0xd8d8d8, 6, 3, 0.6, 0.7, -1, 1.5);
      }
      return;
    }
    const hand = model.getHandWorld(tmpM, "right");
    this.effects.muzzle(key, hand.x, hand.y, hand.z);
  }

  // -------------------------------------------------------------------------
  // Remote heroes, machines, projectiles, areas
  // -------------------------------------------------------------------------
  private hostileTo(team: number) {
    const mode = this.state?.match.mode;
    if (mode === "siege") return false;
    const me = this.state?.heroes.get(this.myId);
    if (mode === "team" && me) return team !== me.team;
    return true;
  }

  private syncRemotes(st: RoomStateS, now: number, dt: number) {
    const seen = new Set<string>();
    const rt = now - INTERP_MS;
    st.heroes.forEach((s, id) => {
      if (id === this.myId) return;
      seen.add(id);
      let r = this.heroes.get(id);
      const hid = heroOf(s.hero);
      if (r && r.heroId !== hid) {
        this.engine.scene.remove(r.model.root);
        r.model.dispose();
        this.heroes.delete(id);
        r = undefined;
      }
      if (!r) {
        const model = new HeroModel(hid, { quality: this.engine.quality });
        this.engine.scene.add(model.root);
        r = {
          id,
          heroId: hid,
          model,
          buf: [],
          last: { x: NaN, y: 0, z: 0, yaw: 0 },
          pos: new THREE.Vector3(s.x, s.y, s.z),
          facing: s.yaw,
          castAt: 0,
          vy: 0,
          speed: 0,
          vel: new THREE.Vector3(),
          turn: 0,
          channelSlot: "ultimate",
          boomArmed: true,
          ringT: 0,
          wasWet: false,
        };
        this.heroes.set(id, r);
        if (this.state?.match.mode === "team") model.setTeamColor(new THREE.Color(TEAM_COLORS[s.team] ?? "#ffffff").getHex());
      }
      const L = r.last;
      if (s.x !== L.x || s.y !== L.y || s.z !== L.z || s.yaw !== L.yaw) {
        // Big jumps (respawn, blink) snap instead of sliding across the map.
        if (Number.isFinite(L.x) && Math.hypot(s.x - L.x, s.z - L.z) > 25) r.buf.length = 0;
        r.buf.push({ t: now, x: s.x, y: s.y, z: s.z, yaw: s.yaw });
        if (r.buf.length > 30) r.buf.splice(0, r.buf.length - 30);
        L.x = s.x;
        L.y = s.y;
        L.z = s.z;
        L.yaw = s.yaw;
      }
      const prev = tmpB.copy(r.pos);
      const yaw = sampleAt(r.buf, rt, r.pos);
      const inv = 1 / Math.max(dt, 1e-3);
      const vx = (r.pos.x - prev.x) * inv;
      const vz = (r.pos.z - prev.z) * inv;
      r.vy = (r.pos.y - prev.y) * inv;
      const vk = Math.min(1, dt * 10);
      r.vel.x += (vx - r.vel.x) * vk;
      r.vel.y += (r.vy - r.vel.y) * vk;
      r.vel.z += (vz - r.vel.z) * vk;
      r.speed += (Math.hypot(vx, vz) - r.speed) * vk;
      const mode = s.mode as MoveMode;
      const driving = s.vehicle >= 0 || mode === "drive";
      const aiming = now - r.castAt < 900 || (s.flags & FLAG.CHANNEL) !== 0;
      let target = r.facing;
      if (aiming || mode === "fly" || (mode === "ground" && r.speed > 1.2 && r.speed < Math.min(HEROES[hid].run * 1.15, 16))) target = yaw;
      else if (r.speed > 1.2) target = Math.atan2(-r.vel.x, -r.vel.z);
      const before = r.facing;
      r.facing = dampAngle(r.facing, target, 1 - Math.exp(-12 * dt));
      const turnNow = -wrapAngle(r.facing - before) * inv;
      r.turn += (Math.max(-4, Math.min(4, turnNow)) - r.turn) * vk;
      const m = r.model;
      m.root.visible = !driving;
      if (driving) {
        this.effects.setLine(id, null, null);
        this.effects.setChannel(id, null, null, "");
        this.effects.setChannel(`${id}:R`, null, null, "");
        return;
      }
      m.root.position.copy(r.pos);
      m.root.rotation.y = r.facing;
      m.root.scale.setScalar(s.flags & FLAG.RAMPAGE ? 1.3 : 1);
      const fx = -Math.sin(r.facing);
      const fz = -Math.cos(r.facing);
      const c = HEROES[hid];
      const sp3 = r.vel.length();
      m.update(dt, {
        speed: r.speed,
        vy: r.vy,
        mode,
        onGround: mode === "ground",
        pitch: s.pitch,
        flags: s.flags,
        alive: s.alive,
        turn: r.turn,
        boost: mode === "fly" && !!c.fly && sp3 > c.fly.speed * 1.2,
        fwd: r.vel.x * fx + r.vel.z * fz,
        side: r.vel.x * -fz + r.vel.z * fx,
        accel: 0,
      });
      m.root.updateMatrixWorld();
      if (s.alive) this.sonic(r.pos.x, r.pos.y + c.height * 0.5, r.pos.z, r.vel.x, r.vel.y, r.vel.z, mode === "fly", dt, false, r);
      const wet = isWater(r.pos.x, r.pos.z) && r.pos.y < WORLD.WATER_Y + 0.4;
      if (wet && !r.wasWet && r.pos.distanceToSquared(this.engine.camera.position) < 200 * 200) {
        const strength = Math.min(3, Math.abs(r.vy) / 10 + r.speed / 40 + 0.3);
        this.effects.splash(r.pos.x, WORLD.WATER_Y, r.pos.z, strength);
        this.env?.splash?.(r.pos.x, r.pos.z, strength);
        audio.play("splash", { x: r.pos.x, y: r.pos.y, z: r.pos.z }, 0.7);
      }
      r.wasWet = wet;
      if (mode === "swing") this.effects.setLine(id, m.getHandWorld(tmpA, "right"), tmpB.set(s.ax, s.ay, s.az));
      else this.effects.setLine(id, null, null);
      if (s.flags & FLAG.CHANNEL) {
        const hand = m.getHandWorld(tmpA, "right");
        const cp = Math.cos(s.pitch);
        const dx = -Math.sin(s.yaw) * cp;
        const dy = Math.sin(s.pitch);
        const dz = -Math.cos(s.yaw) * cp;
        const range = abilityOf(c, r.channelSlot)?.range ?? 140;
        const hit = this.world.raycast(hand.x, hand.y, hand.z, dx, dy, dz, range);
        const l = hit ? hit.dist : range;
        this.drawChannel(id, m, hid, r.channelSlot, new THREE.Vector3(hand.x + dx * l, hand.y + dy * l, hand.z + dz * l));
      } else {
        this.effects.setChannel(id, null, null, "");
        this.effects.setChannel(`${id}:R`, null, null, "");
      }
    });
    for (const [id, r] of this.heroes) {
      if (seen.has(id)) continue;
      this.engine.scene.remove(r.model.root);
      r.model.dispose();
      this.effects.setLine(id, null, null);
      this.effects.setChannel(id, null, null, "");
      this.effects.setChannel(`${id}:R`, null, null, "");
      this.heroes.delete(id);
    }

    const mseen = new Set<string>();
    st.machines.forEach((s, id) => {
      mseen.add(id);
      let r = this.machines.get(id);
      if (!r) {
        const kind = (MACHINES[s.kind as MachineKind] ? s.kind : "trooper") as MachineKind;
        const model = new MachineModel(kind);
        this.engine.scene.add(model.root);
        r = { id, kind, model, buf: [], last: { x: NaN, y: 0, z: 0, yaw: 0 }, pos: new THREE.Vector3(s.x, s.y, s.z), yaw: s.yaw, speed: 0 };
        this.machines.set(id, r);
      }
      const L = r.last;
      if (s.x !== L.x || s.y !== L.y || s.z !== L.z || s.yaw !== L.yaw) {
        if (Number.isFinite(L.x) && Math.hypot(s.x - L.x, s.z - L.z) > 25) r.buf.length = 0;
        r.buf.push({ t: now, x: s.x, y: s.y, z: s.z, yaw: s.yaw });
        if (r.buf.length > 20) r.buf.splice(0, r.buf.length - 20);
        L.x = s.x;
        L.y = s.y;
        L.z = s.z;
        L.yaw = s.yaw;
      }
      const prev = tmpB.copy(r.pos);
      const yaw = sampleAt(r.buf, rt, r.pos);
      r.speed += (Math.hypot(r.pos.x - prev.x, r.pos.z - prev.z) / Math.max(dt, 1e-3) - r.speed) * Math.min(1, dt * 8);
      r.yaw = dampAngle(r.yaw, yaw, 1 - Math.exp(-10 * dt));
      r.model.root.position.copy(r.pos);
      r.model.root.rotation.y = r.yaw;
      r.model.update(dt, { speed: r.speed, flags: s.flags, hpFrac: s.hp / Math.max(1, s.maxHp) });
    });
    for (const [id, r] of this.machines) {
      if (mseen.has(id)) continue;
      this.engine.scene.remove(r.model.root);
      r.model.dispose();
      this.machines.delete(id);
    }
  }

  // -------------------------------------------------------------------------
  // Cars
  // -------------------------------------------------------------------------
  private syncVehicles(st: RoomStateS, now: number, dt: number, time: number) {
    if (!st.vehicles) return;
    const rt = now - INTERP_MS;
    st.vehicles.forEach((v, key) => {
      const i = Number(key);
      if (i === this.carId && this.car) {
        const c = this.car;
        const sp = Math.hypot(c.vx, c.vz);
        const inp = this.input;
        this.fleet.set(i, {
          x: c.x,
          y: c.y,
          z: c.z,
          yaw: c.yaw,
          pitch: c.pitch,
          roll: c.roll,
          speed: sp,
          steer: this.carSteerVis,
          brake: inp.held("back") || inp.held("jump"),
          damage: 1 - v.hp / VEHICLE.HP,
          wrecked: false,
          hidden: false,
        });
        return;
      }
      let r = this.cars.get(i);
      if (!r) {
        r = { buf: [], last: { x: NaN, y: 0, z: 0, yaw: 0 }, pos: new THREE.Vector3(v.x, v.y, v.z), yaw: v.yaw, pitch: v.pitch, roll: v.roll, speed: 0, prevSpeed: 0 };
        this.cars.set(i, r);
      }
      const L = r.last;
      if (v.x !== L.x || v.y !== L.y || v.z !== L.z || v.yaw !== L.yaw) {
        if (!Number.isFinite(L.x) || Math.hypot(v.x - L.x, v.z - L.z) > 30) r.buf.length = 0;
        r.buf.push({ t: now, x: v.x, y: v.y, z: v.z, yaw: v.yaw });
        if (r.buf.length > 20) r.buf.splice(0, r.buf.length - 20);
        L.x = v.x;
        L.y = v.y;
        L.z = v.z;
        L.yaw = v.yaw;
      }
      if (r.buf.length > 1) r.yaw = sampleAt(r.buf, rt, r.pos);
      else {
        r.pos.set(v.x, v.y, v.z);
        r.yaw = v.yaw;
      }
      const k = 1 - Math.exp(-12 * dt);
      r.pitch += (v.pitch - r.pitch) * k;
      r.roll += (v.roll - r.roll) * k;
      r.prevSpeed = r.speed;
      r.speed += (v.speed - r.speed) * k;
      this.fleet.set(i, {
        x: r.pos.x,
        y: r.pos.y,
        z: r.pos.z,
        yaw: r.yaw,
        pitch: r.pitch,
        roll: r.roll,
        speed: r.speed,
        steer: v.steer,
        brake: r.speed < r.prevSpeed - 0.05 && r.speed > 2,
        damage: v.wrecked ? 1 : 1 - v.hp / VEHICLE.HP,
        wrecked: v.wrecked,
        hidden: false,
      });
    });
    this.fleet.update(dt, time, this.engine.camera);
    this.crowd.update(st.civs, dt, this.engine.camera, (x, z) => this.world.ground(x, z));
  }

  // -------------------------------------------------------------------------
  // Destructible buildings: mirror the server's damage levels
  // -------------------------------------------------------------------------
  private syncStructures(st: RoomStateS) {
    if (!st.structures) return;
    const env = this.env;
    // The Environment is rebuilt when graphics quality changes: replay the
    // current damage onto the new one without animations.
    if (env !== this.envRef) {
      this.envRef = env;
      for (const [root, lvl] of this.structKnown) {
        if (lvl >= 100) env?.collapseStructure?.(root, false);
        else env?.setStructureDamage?.(root, lvl / 100);
      }
    }
    const animate = this.structSynced;
    const seen = new Set<number>();
    st.structures.forEach((lvl, key) => {
      const root = Number(key);
      seen.add(root);
      const prev = this.structKnown.get(root) ?? 0;
      if (lvl === prev) return;
      this.structKnown.set(root, lvl);
      if (lvl >= 100 && prev < 100) {
        collapseBoxes(this.world.boxes, root);
        env?.collapseStructure?.(root, animate);
      } else if (lvl < 100 && prev >= 100) {
        restoreBoxes(this.world.boxes, root);
        env?.restoreStructure?.(root);
        env?.setStructureDamage?.(root, lvl / 100);
      } else if (lvl < 100) env?.setStructureDamage?.(root, lvl / 100);
    });
    for (const [root, prev] of this.structKnown) {
      if (seen.has(root)) continue;
      this.structKnown.delete(root);
      if (prev >= 100) {
        restoreBoxes(this.world.boxes, root);
        env?.restoreStructure?.(root);
      }
      env?.setStructureDamage?.(root, 0);
    }
    this.structSynced = true;
  }

  private syncWorldObjects(st: RoomStateS) {
    const alive = new Set<string>();
    st.projs.forEach((p, id) => {
      alive.add(id);
      const prev = this.projSeen.get(id);
      const changed = !prev || prev.x !== p.x || prev.y !== p.y || prev.z !== p.z;
      if (changed) this.projSeen.set(id, { x: p.x, y: p.y, z: p.z });
      this.effects.syncProj(id, p.key, p.x, p.y, p.z, p.vx, p.vy, p.vz, changed);
    });
    for (const id of this.projSeen.keys()) if (!alive.has(id)) this.projSeen.delete(id);
    this.effects.pruneProjs(alive);
    const areas = new Set<string>();
    st.areas.forEach((a, id) => {
      areas.add(id);
      this.effects.syncArea(id, a.key, a.x, a.y, a.z, a.radius);
    });
    this.effects.pruneAreas(areas);
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------
  private posOf(id: string): THREE.Vector3 | null {
    if (id === this.myId) return tmpA.set(this.body.x, this.body.y, this.body.z);
    const h = this.heroes.get(id);
    if (h) return h.pos;
    const m = this.machines.get(id);
    if (m) return m.pos;
    return null;
  }

  private nameOf(id: string) {
    return this.state?.heroes.get(id)?.name ?? "";
  }

  private onEvents(evts: SimEvent[]) {
    const d = this.hud.draft;
    let publish = false;
    for (const e of evts) {
      switch (e.t) {
        case "cast": {
          if (e.id === this.myId) break; // already played locally
          const r = this.heroes.get(e.id);
          if (r) {
            r.castAt = performance.now();
            r.model.triggerCast(e.slot);
            const key = `${e.hero}:${e.slot}`;
            const st = fxStyle(key);
            audio.play(e.slot === "ultimate" ? "ult" : st.castSound, { x: e.x, y: e.y, z: e.z }, 0.8);
            r.model.root.updateMatrixWorld();
            this.castMuzzle(r.model, e.hero, e.slot, key);
            const a = abilityOf(HEROES[e.hero], e.slot);
            if (!a) break;
            if (a.kind === "beam") r.channelSlot = e.slot;
            if (a.kind === "melee" || a.kind === "cone") this.effects.swipe(key, r.pos.x, r.pos.y + HEROES[e.hero].height * 0.55, r.pos.z, Math.atan2(-(e.tx - e.x), -(e.tz - e.z)), a.kind === "melee" ? (a.range ?? 4) : (a.radius ?? 12), a.arc ?? 70);
          } else {
            const m = this.machines.get(e.id);
            if (m) {
              m.model.triggerFire();
              const st = fxStyle(`m:${m.kind}`);
              audio.play(st.castSound, { x: e.x, y: e.y, z: e.z }, 0.5);
              const mz = m.model.getMuzzleWorld(tmpA);
              this.effects.muzzle(`m:${m.kind}`, mz.x, mz.y, mz.z);
            }
          }
          break;
        }
        case "hit": {
          const mine = e.by === this.myId;
          const onMe = e.target === this.myId;
          const color = onMe ? 0xff4a3a : mine ? 0xfff0a0 : 0xffffff;
          this.effects.impact(e.x, e.y, e.z, color, e.dmg > 40);
          if (mine) {
            this.overlay.number(e.x, e.y + 0.6, e.z, String(e.dmg), e.dmg >= 50 ? "big" : "");
            d.hitMarkerAt = performance.now();
            audio.play("hit", null, 0.5);
            this.combatT = 6;
            publish = true;
          }
          if (onMe) {
            d.damageAt = performance.now();
            this.shake = Math.max(this.shake, Math.min(0.5, e.dmg / 120));
            audio.play("hurt", null, 0.7);
            this.combatT = 6;
            publish = true;
          }
          break;
        }
        case "ko": {
          const killerHero = this.state?.heroes.get(e.killer);
          const victimHero = this.state?.heroes.get(e.victim);
          const mine = e.killer === this.myId;
          const meVictim = e.victim === this.myId;
          if (!e.machine || mine) {
            d.feed = [
              ...d.feed.slice(-5),
              {
                id: this.hud.id(),
                killer: e.killerName || (e.killer.startsWith("m") ? "Machine" : "The city"),
                killerHero: killerHero ? heroOf(killerHero.hero) : null,
                killerTeam: killerHero?.team ?? -1,
                victim: e.victimName,
                victimHero: victimHero ? heroOf(victimHero.hero) : null,
                victimTeam: victimHero?.team ?? -1,
                machine: !!e.machine,
                mine,
                meVictim,
                at: performance.now(),
              },
            ];
          }
          if (mine) {
            d.killMarkerAt = performance.now();
            audio.play("ko");
          }
          const p = this.posOf(e.victim);
          if (p && !e.machine) this.effects.burst(p.x, p.y + 1, p.z, 0xffffff, 30, 8, 0.7, 0.7);
          if (e.machine === "warden") {
            this.banner("WARDEN DESTROYED", mine ? "Boss bounty earned" : `${e.killerName} brought it down`, "gold", 3.5);
            audio.play("bigboom");
          }
          if (meVictim) this.banner("KNOCKED OUT", e.killerName ? `by ${e.killerName}` : "", "red", 2.5);
          publish = true;
          break;
        }
        case "respawn":
          if (e.id !== this.myId) this.effects.burst(e.x, e.y + 1, e.z, 0x9fe8ff, 30, 5, 0.8, 0.6, -2);
          else this.effects.ring(e.x, e.y, e.z, 0x9fe8ff, 4, 40, 0.6);
          break;
        case "explode": {
          this.effects.explosion(e.key, e.x, e.y, e.z, e.r);
          const st = fxStyle(e.key);
          const dist = Math.hypot(e.x - this.body.x, e.y - this.body.y, e.z - this.body.z);
          if (e.r >= 2) audio.play(e.r >= 12 ? "bigboom" : st.impactSound === "hit" ? "explosion" : st.impactSound, { x: e.x, y: e.y, z: e.z }, Math.min(1, 0.4 + e.r / 15));
          if (dist < 18 + e.r) this.shake = Math.max(this.shake, Math.min(0.8, (e.r / 12) * (1 - dist / (18 + e.r))));
          break;
        }
        case "beam":
          this.effects.beam(e.key, e.x0, e.y0, e.z0, e.x1, e.y1, e.z1);
          break;
        case "blink":
          if (e.id !== this.myId) {
            const r = this.heroes.get(e.id);
            this.effects.blinkTrail(e.x0, e.y0, e.z0, e.x1, e.y1, e.z1, r ? fxStyle(`${r.heroId}:skill`).color : 0xb48cff);
            audio.play("blink", { x: e.x1, y: e.y1, z: e.z1 }, 0.7);
          }
          break;
        case "heal":
          this.effects.healPulse(e.x, e.y - 1.5, e.z, 2.5);
          if (e.id === this.myId) this.overlay.number(e.x, e.y + 0.5, e.z, `+${e.amount}`, "heal");
          break;
        case "impulse":
          if (e.id === this.myId) {
            applyImpulse(this.body, e.x, e.y, e.z);
            this.shake = Math.max(this.shake, Math.min(0.5, Math.hypot(e.x, e.y, e.z) / 60));
          }
          break;
        case "credit":
          if (e.id === this.myId) {
            d.toasts = [...d.toasts.slice(-3), { id: this.hud.id(), text: e.reason, amount: e.amount, at: performance.now() }];
            audio.play("credit", null, 0.8);
            publish = true;
          }
          break;
        case "wave":
          this.banner(`WAVE ${e.wave} / ${e.total}`, `${e.count} machines inbound`, "red", 3);
          audio.play("wave");
          this.combatT = 10;
          break;
        case "waveClear":
          this.banner(`WAVE ${e.wave} CLEARED`, "Regroup and heal up", "green", 3);
          audio.play("victory", null, 0.6);
          break;
        case "boss":
          this.banner("WARDEN MECH DEPLOYED", "A boss machine has entered the city", "red", 4);
          audio.play("alarm");
          this.combatT = 15;
          break;
        case "denied":
          if (e.id === this.myId) {
            if (e.reason === "cooldown") this.cds[e.slot] = Math.max(this.cds[e.slot], 0.12);
            if (e.reason !== "cooldown") audio.play("denied", null, 0.5);
          }
          break;
        case "structHit": {
          const size = Math.max(0.8, Math.min(4.5, e.dmg / 18));
          this.env?.addScorch?.(e.x, e.y, e.z, e.nx, e.ny, e.nz, size);
          const near = Math.hypot(e.x - this.body.x, e.y - this.body.y, e.z - this.body.z) < 260;
          if (near) {
            this.effects.debrisBurst(e.x, e.y, e.z, e.nx, e.ny, e.nz, Math.max(3, Math.min(24, Math.round(e.dmg / 5))), 7 + Math.min(14, e.dmg / 8));
            if (e.dmg > 20) this.effects.dust(e.x + e.nx, e.y, e.z + e.nz, Math.min(6, 1.5 + e.dmg / 25), 1.6);
            audio.play("rubble", { x: e.x, y: e.y, z: e.z }, Math.min(1, 0.35 + e.dmg / 60));
          }
          break;
        }
        case "collapse": {
          const bb = structureBounds(e.root);
          if (bb) {
            const cx = (bb.minX + bb.maxX) / 2;
            const cz = (bb.minZ + bb.maxZ) / 2;
            const w = Math.max(bb.maxX - bb.minX, bb.maxZ - bb.minZ);
            const hgt = bb.maxY - bb.minY;
            this.effects.dust(cx, bb.minY + 2, cz, w * 0.9 + 8, 7, 0x9a948c);
            this.effects.dust(cx, bb.minY + hgt * 0.4, cz, w * 0.7, 5, 0x7d7872);
            for (let i = 0; i < 6; i++) {
              const a = (i / 6) * Math.PI * 2;
              this.effects.debrisBurst(cx + Math.cos(a) * w * 0.5, bb.minY + hgt * (0.2 + Math.random() * 0.6), cz + Math.sin(a) * w * 0.5, Math.cos(a), 0.3, Math.sin(a), 22, 12);
            }
            audio.play("collapse", { x: cx, y: bb.minY, z: cz }, 1);
            const d = Math.hypot(cx - this.body.x, cz - this.body.z);
            if (d < 220) this.shake = Math.max(this.shake, 0.8 * (1 - d / 220));
            if (e.by === this.myId) this.banner("BUILDING DESTROYED", "It will be rebuilt in a few minutes", "gold", 2.5);
          }
          break;
        }
        case "rebuild": {
          const bb = structureBounds(e.root);
          if (bb) {
            const cx = (bb.minX + bb.maxX) / 2;
            const cz = (bb.minZ + bb.maxZ) / 2;
            this.effects.ring(cx, bb.minY + 0.5, cz, 0x7ee0ff, Math.max(bb.maxX - bb.minX, bb.maxZ - bb.minZ) * 0.7, 60, 1);
          }
          break;
        }
        case "civ": {
          // a bystander killed: a thud and a puff of dust where they fall
          this.effects.dust(e.x, e.y - 0.8, e.z, 2.5, 1.6, 0x9a9184);
          audio.play("hurt", { x: e.x, y: e.y, z: e.z }, 0.35);
          break;
        }
        case "car": {
          const pos = { x: e.x, y: e.y, z: e.z };
          if (e.what === "enter" || e.what === "exit") {
            if (e.id !== this.myId) audio.play("door", pos, 0.6);
          } else if (e.what === "explode") {
            this.effects.debrisBurst(e.x, e.y + 0.5, e.z, 0, 1, 0, 26, 14, 0x55585e);
            this.env?.addScorch?.(e.x, this.world.ground(e.x, e.z) + 0.05, e.z, 0, 1, 0, 4);
            const d = Math.hypot(e.x - this.body.x, e.z - this.body.z);
            if (d < 40) this.shake = Math.max(this.shake, 0.6 * (1 - d / 40));
          } else if (e.what === "crash" || e.what === "ram") {
            if (e.id !== this.myId || e.what === "ram") audio.play("crash", pos, Math.min(1, 0.3 + e.amount / 30));
            this.effects.impact(e.x, e.y + 0.6, e.z, 0xffd9a0, e.amount > 15);
          } else if (e.what === "flood") {
            this.effects.splash(e.x, WORLD.WATER_Y, e.z, 1.4);
            this.env?.splash?.(e.x, e.z, 1.4);
            audio.play("splash", pos, 0.7);
          } else if (e.what === "respawn") {
            this.effects.ring(e.x, e.y + 0.2, e.z, 0x7ee0ff, 3, 30, 0.6);
          }
          break;
        }
        case "carImpulse":
          if (e.id === this.myId && this.car) {
            knockVehicle(this.car, e.x, e.y, e.z, e.spin);
            this.shake = Math.max(this.shake, Math.min(0.6, Math.hypot(e.x, e.y, e.z) / 40));
          }
          break;
        case "matchEnd":
          break;
      }
    }
    if (publish) this.hud.publish();
  }

  private banner(title: string, sub: string, tone: "gold" | "red" | "cyan" | "green", duration: number) {
    this.hud.draft.banner = { id: this.hud.id(), title, sub, tone, at: performance.now(), duration };
    this.hud.publish();
  }

  private chat(kind: "join" | "leave" | "chat" | "info" | "system", text: string, name?: string, team?: number) {
    const d = this.hud.draft;
    d.chat = [...d.chat.slice(-30), { id: this.hud.id(), kind, text, name, team, at: performance.now() }];
    this.hud.publish();
  }

  private onResult(r: MatchResult) {
    this.hud.draft.result = r;
    const me = r.players.find((p) => p.id === this.myId);
    const won = r.mode === "siege" ? r.success : r.mode === "team" ? (me && ((me.team === 0 && r.winner === "ALPHA") || (me.team === 1 && r.winner === "BRAVO"))) : me?.name === r.winner;
    audio.play(won ? "victory" : "defeat");
    this.input.unlock();
    this.hud.publish();
  }

  // -------------------------------------------------------------------------
  // HUD
  // -------------------------------------------------------------------------
  private publishHud(st: RoomStateS, me: HeroS | null) {
    const d = this.hud.draft;
    const m = st.match;
    d.code = st.code || this.room.roomId;
    d.isPrivate = st.isPrivate;
    d.match = {
      mode: m.mode as never,
      difficulty: m.difficulty as never,
      phase: m.phase,
      timeLeft: m.timeLeft,
      elapsed: m.elapsed,
      wave: m.wave,
      waves: m.waves,
      lives: m.lives,
      intermission: m.intermission,
      team0: m.team0,
      team1: m.team1,
      koLimit: m.koLimit,
      winner: m.winner,
      endReason: m.endReason,
      restartIn: m.restartIn,
      round: m.round,
    };
    if (me) {
      d.me = {
        id: this.myId,
        name: me.name,
        hero: heroOf(me.hero),
        hp: me.hp,
        maxHp: me.maxHp,
        alive: me.alive,
        respawn: me.respawn,
        ult: Math.min(this.ult, me.ult),
        flags: me.flags,
        kills: me.kills,
        deaths: me.deaths,
        assists: me.assists,
        score: me.score,
        earned: me.earned,
        team: me.team,
        mode: this.body.mode,
        speed: Math.hypot(this.body.vx, this.body.vy, this.body.vz),
        altitude: this.body.y,
        charge: this.body.charge,
      };
    }
    const cds = {} as Record<Slot, { left: number; total: number }>;
    for (const s of ALL_SLOTS) cds[s] = { left: this.cds[s], total: abilityOf(this.cfg, s)?.cooldown || 1 };
    d.cds = cds;
    // Driving panel, context prompt, space indicator
    if (this.car) {
      const vs = st.vehicles?.get(String(this.carId));
      const c = this.car;
      const fwd = -Math.sin(c.yaw) * c.vx - Math.cos(c.yaw) * c.vz;
      d.drive = {
        speed: Math.hypot(c.vx, c.vz),
        hp: vs ? vs.hp : VEHICLE.HP,
        maxHp: VEHICLE.HP,
        nitro: this.input.held("sprint") && this.input.held("fwd"),
        gear: fwd < -0.5 ? "R" : Math.hypot(c.vx, c.vz) < 0.5 ? "N" : `D${Math.min(6, 1 + Math.floor(Math.abs(fwd) / 10))}`,
      };
    } else d.drive = null;
    d.prompt = this.contextPrompt();
    d.space = this.body.y > WORLD.SPACE_ALT;
    const rows: ScoreRow[] = [];
    st.heroes.forEach((h, id) =>
      rows.push({ id, name: h.name, hero: heroOf(h.hero), team: h.team, bot: h.bot, kills: h.kills, deaths: h.deaths, assists: h.assists, score: h.score, me: id === this.myId, alive: h.alive, level: h.level, connected: h.connected }),
    );
    rows.sort((a, b) => b.score - a.score || b.kills - a.kills);
    d.players = rows;
    d.machines = st.machines.size;
    let boss: { name: string; hp: number; maxHp: number } | null = null;
    st.machines.forEach((mc) => {
      if (mc.kind === "warden" && (!boss || mc.hp > boss.hp)) boss = { name: MACHINES.warden.name, hp: mc.hp, maxHp: mc.maxHp };
    });
    d.boss = boss;
    const now = performance.now();
    d.feed = d.feed.filter((f) => now - f.at < 7000);
    d.toasts = d.toasts.filter((t) => now - t.at < 3200);
    if (d.banner && now - d.banner.at > d.banner.duration * 1000) d.banner = null;
    d.fps = Math.round(this.engine.fps);
    d.drawCalls = this.engine.drawCalls;
    d.locked = this.input.locked;
    this.hud.publish();
    this.updatePlates(st);
  }

  private contextPrompt(): string {
    if (this.car || !this.alive) return "";
    if (this.nearestCar() >= 0) return "G  ·  DRIVE";
    const b = this.body;
    for (const pad of getCity().pads) {
      const d = Math.hypot(pad.x - b.x, pad.z - b.z);
      if (d < pad.r + 7 && Math.abs(pad.y - b.y) < 6) return `LAUNCH PAD  ·  ${pad.label}  ·  step on`;
    }
    return "";
  }

  private updatePlates(st: RoomStateS) {
    const list: PlateInfo[] = [];
    const cam = this.engine.camera.position;
    st.heroes.forEach((s, id) => {
      if (id === this.myId || !s.alive) return;
      const r = this.heroes.get(id);
      if (!r) return;
      if (s.flags & FLAG.CLOAK) return;
      const d = r.pos.distanceTo(cam);
      if (d > 110) return;
      const hostile = this.hostileTo(s.team);
      const c = HEROES[r.heroId];
      list.push({
        id,
        x: r.pos.x,
        y: r.pos.y + c.height * (s.flags & FLAG.RAMPAGE ? 1.3 : 1) + 0.5,
        z: r.pos.z,
        name: `${s.name}`,
        hpFrac: s.hp / Math.max(1, s.maxHp),
        color: st.match.mode === "team" ? (TEAM_COLORS[s.team] ?? "#fff") : hostile ? ENEMY_COLOR : ALLY_COLOR,
        alpha: d < 70 ? 1 : 1 - (d - 70) / 40,
      });
    });
    st.machines.forEach((s, id) => {
      const r = this.machines.get(id);
      if (!r) return;
      const d = r.pos.distanceTo(cam);
      const boss = s.kind === "warden";
      if (!boss && (d > 70 || s.hp >= s.maxHp - 0.5)) return;
      if (boss && d > 200) return;
      const c = MACHINES[r.kind];
      list.push({ id, x: r.pos.x, y: r.pos.y + c.height + 0.4, z: r.pos.z, name: boss ? c.name.toUpperCase() : "", hpFrac: s.hp / Math.max(1, s.maxHp), color: MACHINE_COLOR, alpha: 1, boss });
    });
    this.overlay.plates_(list, this.engine.camera);
  }

  private drawMinimap() {
    const st = this.state;
    if (!st) return;
    const markers: MapMarker[] = [];
    st.heroes.forEach((s, id) => {
      if (id === this.myId || !s.alive) return;
      const r = this.heroes.get(id);
      if (!r) return;
      if (s.flags & FLAG.CLOAK) return;
      const hostile = this.hostileTo(s.team);
      markers.push({ x: r.pos.x, z: r.pos.z, color: st.match.mode === "team" ? (TEAM_COLORS[s.team] ?? "#fff") : hostile ? ENEMY_COLOR : ALLY_COLOR, kind: hostile ? "enemy" : "ally" });
    });
    st.machines.forEach((s, id) => {
      const r = this.machines.get(id);
      if (!r) return;
      markers.push({ x: r.pos.x, z: r.pos.z, color: s.kind === "warden" ? "#ff2a2a" : MACHINE_COLOR, kind: s.kind === "warden" ? "boss" : "machine" });
    });
    for (const pad of getCity().pads) if (pad.id !== 2) markers.push({ x: pad.x, z: pad.z, color: "#7ee0ff", kind: "pad" });
    this.minimap.draw(this.body.x, this.body.z, this.camYaw, markers);
  }

  dispose() {
    this.engine.distort.clear();
    for (const d of this.disposers) d();
    window.removeEventListener("resize", this.resize);
    this.input.dispose();
    for (const r of this.heroes.values()) {
      this.engine.scene.remove(r.model.root);
      r.model.dispose();
    }
    for (const r of this.machines.values()) {
      this.engine.scene.remove(r.model.root);
      r.model.dispose();
    }
    if (this.model) {
      this.engine.scene.remove(this.model.root);
      this.model.dispose();
    }
    this.effects.dispose();
    this.overlay.dispose();
    this.engine.scene.remove(this.fleet.root);
    this.fleet.dispose();
    this.crowd.dispose();
    // Buildings destroyed in this room stand again for the next one.
    this.world.reset();
    this.env?.resetStructures?.();
    audio.setEngine(0, 0);
    audio.setThrust(0);
    audio.stopMusic();
  }
}
