// Procedural hero model: a rigid-skinned humanoid rig (shared geometry per
// hero kind, ~4-6 skinned draw calls) animated entirely in code from the
// replicated movement state, plus status visuals (freeze, burn, stun, shield,
// cloak, overclock, rampage, spawn protection, channel) and death fade.
//
// Motion dynamics: the whole body banks into turns (a slightly under-damped
// spring, pivoting at the hips in flight and at the feet on the ground) and
// every limb carries a spring-damper offset excited by the body's angular and
// linear accelerations, so arms, legs, head and cape lag, overshoot and settle
// instead of moving as a rigid statue. Sub-stepped at 120 Hz: stable at any dt.

import * as THREE from "three";
import { abilityOf, FLAG, HEROES, type HeroId, type MoveMode, type Slot } from "@st/shared";
import type { Joints } from "./body";
import { buildDesign, type Design, type Mount, type Style } from "./designs";
import { createFx, type Fx, type FxCtx, type FxHost, type HeatSink } from "./fx";
import { Geo } from "./geom";
import { instantiate, MAT_KEYS, makeMat, type MatKey, RigBuilder, type RigInstance, type RigTemplate } from "./rig";
import { shieldMaterial, statusStars } from "./status";

export interface HeroAnimState {
  /** Horizontal speed m/s. */
  speed: number;
  /** Vertical velocity. */
  vy: number;
  mode: MoveMode;
  onGround: boolean;
  /** Look pitch (radians, + = up) for head/aim. */
  pitch: number;
  /** FLAG bits from @st/shared. */
  flags: number;
  alive: boolean;
  /** Super-leap charge (goliath crouch). */
  charging?: boolean;
  /** Yaw rate (rad/s, + = turning right). Derived from root.rotation.y deltas when omitted. */
  turn?: number;
  /** Flight boost (or sprint) active. Derived from speed vs. the hero's cruise speed when omitted. */
  boost?: boolean;
  /** Local horizontal velocity (m/s): forward along the facing. Derived from root.position deltas when omitted. */
  fwd?: number;
  /** Local horizontal velocity (m/s): to the right of the facing. */
  side?: number;
  /** Forward acceleration (m/s^2). Derived when omitted. */
  accel?: number;
}

/** Weapon mount points for getMountWorld(). */
export type HeroMount = Mount;

type Quality = "low" | "medium" | "high";
type Gesture =
  | "punch" | "slash" | "throw" | "palm" | "palm2" | "bow" | "raise" | "slam" | "flex" | "roar" | "heal"
  | "lunge" | "grapple" | "burst" | "beam" | "clap" | "lasers" | "missiles";

interface HeroTemplate {
  rig: RigTemplate;
  design: Design;
  hull: THREE.BufferGeometry | null;
}

const TEMPLATES = new Map<string, HeroTemplate>();

function getTemplate(id: HeroId, q: Quality): HeroTemplate {
  const key = `${id}:${q}`;
  let t = TEMPLATES.get(key);
  if (!t) {
    const seg = q === "low" ? 8 : q === "high" ? 16 : 12;
    const b = new RigBuilder(new Geo(seg));
    const design = buildDesign(id, b);
    t = { rig: b.build(design.J.top), design, hull: null };
    TEMPLATES.set(key, t);
  }
  return t;
}

/** Inflated copy of the body geometry for the spawn-protection outline. */
function hullOf(t: HeroTemplate): THREE.BufferGeometry {
  if (t.hull) return t.hull;
  const src: THREE.BufferGeometry[] = [];
  for (const k of ["suit", "metal", "clear"] as const) {
    const g = t.rig.geoms[k];
    if (g) src.push(g.index ? g.toNonIndexed() : g.clone());
  }
  const merged = src.length === 1 ? src[0] : mergeAll(src);
  const pos = merged.getAttribute("position") as THREE.BufferAttribute;
  const nor = merged.getAttribute("normal") as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, pos.getX(i) + nor.getX(i) * 0.014, pos.getY(i) + nor.getY(i) * 0.014, pos.getZ(i) + nor.getZ(i) * 0.014);
  }
  merged.computeBoundingSphere();
  t.hull = merged;
  return merged;
}

function mergeAll(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let count = 0;
  for (const g of list) count += g.getAttribute("position").count;
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "color", "skinIndex", "skinWeight"]) {
    const first = list[0].getAttribute(name) as THREE.BufferAttribute;
    const size = first.itemSize;
    const arr = first.array instanceof Uint16Array ? new Uint16Array(count * size) : new Float32Array(count * size);
    let off = 0;
    for (const g of list) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      arr.set(a.array as ArrayLike<number>, off);
      off += a.array.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  for (const g of list) g.dispose();
  return out;
}

// Bone slots driven by the animator.
const BN = [
  "pelvis", "spine", "chest", "neck", "head", "shR", "elR", "haR", "shL", "elL", "haL",
  "thR", "knR", "ftR", "thL", "knL", "ftL", "cape0", "cape1", "cape2",
] as const;
const NB = BN.length;
const PEL = 0, SPN = 1, CHS = 2, NCK = 3, HED = 4, SHR = 5, ELR = 6, HAR = 7, SHL = 8, ELL = 9, HAL = 10;
const THR = 11, KNR = 12, FTR = 13, THL = 14, KNL = 15, FTL = 16, CP0 = 17, CP1 = 18, CP2 = 19;

const clamp = THREE.MathUtils.clamp;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const s01 = (x: number) => smooth(x, 0, 1);
const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

function gestureFor(id: HeroId, slot: Slot): Gesture {
  if (slot === "power") return id === "aegis" ? "lasers" : "palm2";
  if (id === "aegis" && slot === "secondary") return "missiles";
  const ab = abilityOf(HEROES[id], slot);
  if (!ab) return "palm2";
  if (id === "ranger" && (slot === "primary" || slot === "secondary")) return "bow";
  if (id === "goliath" && slot === "secondary") return "clap";
  if (id === "goliath" && slot === "ultimate") return "roar";
  if (id === "phantom" && slot === "secondary") return "slash";
  if (id === "phantom" && slot === "primary") return "throw";
  if (id === "shard" && slot === "primary") return "throw";
  if (id === "frostbite" && slot === "ultimate") return "palm2";
  switch (ab.kind) {
    case "melee": return "punch";
    case "projectile": return "palm";
    case "hitscan": return "palm";
    case "cone": return "palm2";
    case "aoe": return ab.at === "target" ? "raise" : "slam";
    case "buff": return "flex";
    case "heal": return "heal";
    case "beam": return "beam";
    case "burst": return "burst";
    case "grapple": return "grapple";
    default: return "lunge";
  }
}

const ICE_TINT = new THREE.Color(0.62, 0.85, 1.15);
const WHITE = new THREE.Color(1, 1, 1);
const BLACK = new THREE.Color(0, 0, 0);

interface Fade {
  m: THREE.Material;
  base: number;
  tr: boolean;
}

// Secondary-motion spring channels: [bone slot, euler axis, omega (rad/s),
// zeta, parent channel (-1 = none), parent-acceleration coupling, bank
// angular-acceleration coupling]. Parents are listed before their children.
type Chan = readonly [number, number, number, number, number, number, number];
const CH: readonly Chan[] = [
  /* 0 */ [SHR, 0, 9, 0.32, -1, 0, 0],
  /* 1 */ [SHR, 2, 9, 0.34, -1, 0, 0.35],
  /* 2 */ [SHL, 0, 9, 0.32, -1, 0, 0],
  /* 3 */ [SHL, 2, 9, 0.34, -1, 0, 0.35],
  /* 4 */ [ELR, 0, 11, 0.35, 0, -0.45, 0],
  /* 5 */ [ELL, 0, 11, 0.35, 2, -0.45, 0],
  /* 6 */ [HAR, 0, 13, 0.4, 4, -0.3, 0],
  /* 7 */ [HAL, 0, 13, 0.4, 5, -0.3, 0],
  /* 8 */ [THR, 0, 7.5, 0.4, -1, 0, 0],
  /* 9 */ [THR, 2, 7.5, 0.4, -1, 0, 0.3],
  /* 10 */ [THL, 0, 7.5, 0.4, -1, 0, 0],
  /* 11 */ [THL, 2, 7.5, 0.4, -1, 0, 0.3],
  /* 12 */ [THR, 1, 8, 0.5, -1, 0, 0],
  /* 13 */ [THL, 1, 8, 0.5, -1, 0, 0],
  /* 14 */ [KNR, 0, 9, 0.4, 8, -0.5, 0],
  /* 15 */ [KNL, 0, 9, 0.4, 10, -0.5, 0],
  /* 16 */ [FTR, 0, 12, 0.45, 14, -0.3, 0],
  /* 17 */ [FTL, 0, 12, 0.45, 15, -0.3, 0],
  /* 18 */ [PEL, 1, 8, 0.6, -1, 0, 0],
  /* 19 */ [SPN, 1, 8, 0.6, -1, 0, 0],
  /* 20 */ [CHS, 1, 8, 0.6, -1, 0, 0],
  /* 21 */ [SPN, 2, 8, 0.55, -1, 0, -0.12],
  /* 22 */ [NCK, 1, 10, 0.6, -1, 0, 0],
  /* 23 */ [HED, 1, 11, 0.55, -1, 0, 0],
  /* 24 */ [HED, 2, 11, 0.5, -1, 0, -0.22],
  /* 25 */ [CP0, 0, 6, 0.28, -1, 0, 0],
  /* 26 */ [CP0, 2, 6, 0.25, -1, 0, 0.8],
  /* 27 */ [CP1, 0, 7, 0.3, 25, -0.5, 0],
  /* 28 */ [CP2, 0, 8, 0.3, 27, -0.5, 0],
  /* 29 */ [CP1, 2, 7, 0.3, 26, -0.5, 0],
];
const NCH = CH.length;
/** Channel groups for output weighting: 0 arms, 1 legs, 2 torso/head, 3 cape. */
const GROUP = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3]);
const MAX_BANK = 0.96; // ~55 degrees
const FWD_AXIS = new THREE.Vector3(0, 0, -1);
const _v = new THREE.Vector3();
const wrapA = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface MountRef {
  bone: THREE.Bone;
  p: THREE.Vector3;
}

export class HeroModel {
  readonly root: THREE.Group;
  readonly heroId: HeroId;

  private readonly scaler = new THREE.Group();
  private readonly scaleK: number;
  private readonly tpl: HeroTemplate;
  private readonly rig: RigInstance;
  private readonly B: Array<THREE.Bone | null>;
  private readonly pelvisRest: THREE.Vector3;
  private readonly style: Style;
  private readonly J: Joints;
  private readonly height: number;
  private readonly flySpeed: number;
  private readonly flyBoost: number;
  private readonly mats: Partial<Record<MatKey, THREE.MeshStandardMaterial>> = {};
  private readonly baseColor: Partial<Record<MatKey, THREE.Color>> = {};
  private readonly baseEmissive: Partial<Record<MatKey, THREE.Color>> = {};
  private readonly glowMats: Array<{ m: THREE.MeshStandardMaterial; ei: number; key: MatKey }> = [];
  private readonly fades: Fade[] = [];
  private readonly fx: Fx[] = [];
  private readonly fxCtx: FxCtx;
  private readonly mounts: Record<HeroMount, MountRef>;

  private readonly cur = new Float32Array(NB * 3);
  private readonly tgt = new Float32Array(NB * 3);
  private readonly cyc = new Float32Array(NB * 3);
  private readonly out = new Float32Array(NB * 3);
  private readonly curP = new THREE.Vector3();
  private readonly tgtP = new THREE.Vector3();
  private readonly addP = new THREE.Vector3();
  private cycY = 0;

  // secondary motion springs
  private readonly sx = new Float32Array(NCH);
  private readonly sv = new Float32Array(NCH);
  private readonly sT = new Float32Array(NCH);
  private readonly sF = new Float32Array(NCH);
  private readonly sA = new Float32Array(NCH);
  private readonly gW = new Float32Array(4);
  private bank = 0;
  private bankV = 0;
  private bankT = 0;
  private flyBlend = 0;
  private readonly qBank = new THREE.Quaternion();

  // motion estimate (from the state or from root transform deltas)
  private motInit = false;
  private lastX = 0;
  private lastZ = 0;
  private lastYaw = 0;
  private vwx = 0;
  private vwz = 0;
  private awx = 0;
  private awz = 0;
  private mTurn = 0;
  private mYawAcc = 0;
  private mFwd = 0;
  private mSide = 0;
  private mAcc = 0;
  private mLat = 0;
  /** Smoothed vertical velocity / acceleration (m/s, m/s^2). */
  private mVy = 0;
  private mAy = 0;
  private boostAmt = 0;
  // flight pose layers (hover, forward, strafe, climb, descend, dive, backward), blended by weight
  private readonly flyBuf = Array.from({ length: 7 }, () => new Float32Array(NB * 3));
  private readonly flyW = new Float32Array(7);

  // gadgets (aegis: folding missile pods + wrist lasers)
  private readonly gadgets: { podR: THREE.Bone; podL: THREE.Bone; lzR: THREE.Bone; lzL: THREE.Bone; rest: THREE.Vector3[] } | null;
  private podT = 99;
  private podAmt = 0;
  private powT = 99;
  private powDur = 1.6;
  private powAmt = 0;
  private beamAmt = 0;
  private lastSlot: Slot = "primary";

  private snap = true;
  private t = 0;
  private at = 0;
  private phase = 0;
  private climbPh = 0;
  private runW = 0;
  private armSwing = 1;
  private flyAmt = 0;
  private chW = 0;
  private deadT = 0;
  private cloakAmt = 0;
  private castT = 99;
  private castDur = 0.35;
  private castG: Gesture = "palm";
  private castSide: 1 | -1 = 1;
  private nextSide: 1 | -1 = 1;
  private castEnv = 0;
  private castBig = false;
  /** a rapid re-fire that hands over from the other arm (no envelope restart) */
  private castCont = false;
  private lastVis = 1;
  // ground locomotion
  /** smoothed travel direction relative to the torso (0 = forward, +pi/2 = right) */
  private locA = 0;
  /** lower-body yaw toward the travel direction (+ = right); the torso counter-rotates to keep aiming */
  private hipY = 0;
  private turnPh = 0;
  private turnW = 0;

  private stunFx: THREE.Object3D | null = null;
  private shieldFx: THREE.Mesh | null = null;
  private readonly tmpE = new THREE.Color();
  private iceFx: THREE.Mesh | null = null;
  private hullFx: THREE.SkinnedMesh | null = null;
  private readonly extraMats: THREE.Material[] = [];

  constructor(heroId: HeroId, opts?: { quality?: Quality }) {
    this.heroId = heroId;
    this.root = new THREE.Group();
    this.root.name = `hero:${heroId}`;
    const cfg = HEROES[heroId];
    this.tpl = getTemplate(heroId, opts?.quality ?? "medium");
    const d = this.tpl.design;
    this.style = d.style;
    this.J = d.J;
    this.height = cfg.height;
    this.flySpeed = cfg.fly?.speed ?? 30;
    this.flyBoost = cfg.fly?.boost ?? 60;

    for (const k of MAT_KEYS) {
      if (!this.tpl.rig.geoms[k]) continue;
      const m = makeMat(k, d.mats[k] ?? {});
      this.mats[k] = m;
      this.baseColor[k] = m.color.clone();
      this.baseEmissive[k] = m.emissive.clone();
      if (k === "glow" || k === "glow2") this.glowMats.push({ m, ei: m.emissiveIntensity, key: k });
      this.track(m, m.opacity);
    }
    const top = this.tpl.rig.top;
    const sphere = new THREE.Sphere(new THREE.Vector3(0, top * 0.5, 0), top * 0.95);
    this.rig = instantiate(this.tpl.rig, this.scaler, this.mats, sphere);
    this.scaleK = cfg.height / top;
    this.scaler.scale.setScalar(this.scaleK);
    this.root.add(this.scaler);
    this.B = BN.map((n) => this.rig.byName.get(n) ?? null);
    this.pelvisRest = (this.B[PEL] as THREE.Bone).position.clone();
    const team = this.rig.meshes.team;
    if (team) team.visible = false;

    const by = this.rig.byName;
    if (d.gadgets && by.get("podR") && by.get("podL") && by.get("lzR") && by.get("lzL")) {
      const podR = by.get("podR") as THREE.Bone;
      const podL = by.get("podL") as THREE.Bone;
      const lzR = by.get("lzR") as THREE.Bone;
      const lzL = by.get("lzL") as THREE.Bone;
      this.gadgets = { podR, podL, lzR, lzL, rest: [podR, podL, lzR, lzL].map((b) => b.position.clone()) };
      this.powDur = cfg.abilities.power?.duration ?? 1.6;
    } else {
      this.gadgets = null;
    }
    this.mounts = this.resolveMounts(d);

    const glow = new THREE.Color(cfg.glow);
    const accent = new THREE.Color(cfg.accent);
    const host: FxHost = {
      bone: (n) => {
        const b = this.rig.byName.get(n);
        if (!b) throw new Error(`HeroModel: missing bone ${n}`);
        return b;
      },
      headScale: this.J.P.head,
      fistScale: this.J.P.fist,
      glow,
      accent,
      chestBackZ: -this.J.chestFront(0.17),
      track: (m, base) => this.track(m, base),
      boneMatrix: (n, out) => {
        const b = host.bone(n);
        out.copy(b.matrix);
        let p = b.parent;
        while (p && p !== this.scaler) {
          out.premultiply(p.matrix);
          p = p.parent;
        }
        return out;
      },
      holder: this.scaler,
      jets: d.jets ?? [],
      top,
    };
    for (const k of d.fx) this.fx.push(createFx(k, host));
    this.fxCtx = {
      t: 0, dt: 0, fly: 0, flying: false, speed: 0, vy: 0, mode: "ground", cast: 0, visible: true, boost: 0, bank: 0,
    };
    this.update(0, { speed: 0, vy: 0, mode: "ground", onGround: true, pitch: 0, flags: 0, alive: true });
    this.root.updateMatrixWorld(true);
  }

  private resolveMounts(d: Design): Record<HeroMount, MountRef> {
    const J = this.J;
    const by = this.rig.byName;
    const fist = J.P.fist;
    const def: Record<HeroMount, { bone: string; p: readonly [number, number, number] }> = {
      chest: { bone: "chest", p: [0, 0.135, J.chestFront(0.135) - 0.03] },
      wristR: { bone: "haR", p: [0, -0.06 * fist, -0.01] },
      wristL: { bone: "haL", p: [0, -0.06 * fist, -0.01] },
      podR: { bone: "shR", p: [0.03, 0.09, 0.02] },
      podL: { bone: "shL", p: [-0.03, 0.09, 0.02] },
      back: { bone: "chest", p: [0, 0.12, -J.chestFront(0.12) + 0.07] },
    };
    const out = {} as Record<HeroMount, MountRef>;
    for (const k of Object.keys(def) as HeroMount[]) {
      const m = d.mounts?.[k] ?? def[k];
      const bone = by.get(m.bone) ?? (by.get(def[k].bone) as THREE.Bone);
      out[k] = { bone, p: new THREE.Vector3(m.p[0], m.p[1], m.p[2]) };
    }
    return out;
  }

  private track(m: THREE.Material, base: number): void {
    this.fades.push({ m, base, tr: m.transparent });
  }

  // ------------------------------------------------------------------ API
  update(dt: number, s: HeroAnimState): void {
    dt = clamp(dt, 0, 0.1);
    const f = s.flags | 0;
    const frozen = s.alive && (f & FLAG.FREEZE) !== 0;
    this.t += dt;
    const adt = frozen ? 0 : dt * (f & FLAG.SLOW ? 0.75 : 1);
    this.at += adt;
    if (s.alive) this.deadT = 0;
    else this.deadT += dt;

    // 0. motion estimate + boost
    this.motion(dt, s);
    const tot = Math.hypot(s.speed, s.vy);
    const flying = s.alive && s.mode === "fly";
    const boostOn = flying && (s.boost ?? tot > this.flySpeed * 1.25);
    this.boostAmt = damp(this.boostAmt, boostOn ? 1 : 0, boostOn ? 6 : 3, adt);

    // 1. target pose
    this.tgt.fill(0);
    this.cyc.fill(0);
    this.tgtP.set(0, 0, 0);
    this.addP.set(0, 0, 0);
    this.cycY = 0;
    this.armSwing = 1;
    const grounded = this.pose(s, adt, f);

    // 2. damp toward it
    const rate = s.mode === "fly" ? 7 : s.alive ? 12 : 6;
    const k = this.snap ? 1 : 1 - Math.exp(-adt * rate);
    for (let i = 0; i < NB * 3; i++) this.cur[i] += (this.tgt[i] - this.cur[i]) * k;
    this.curP.lerp(this.tgtP, k);

    // 3. body bank + spring-damper secondary motion
    this.dynamics(s, adt, grounded);
    this.snap = false;
    const o = this.out;
    for (let i = 0; i < NB * 3; i++) o[i] = this.cur[i] + this.cyc[i];
    for (let c = 0; c < NCH; c++) o[CH[c][0] * 3 + CH[c][1]] += this.sx[c] * this.gW[GROUP[c]];

    // 4. overlays: channel brace, cast gesture
    this.chW = damp(this.chW, s.alive && f & FLAG.CHANNEL ? 1 : 0, 9, dt);
    if (this.chW > 0.01) {
      const chG: Gesture = this.gadgets && this.lastSlot === "power" ? "lasers" : this.gadgets && this.lastSlot === "ultimate" ? "beam" : "palm2";
      this.gesture(chG, 1, 1, s.pitch, this.chW);
    }
    this.castEnv = 0;
    if (this.castT < this.castDur) {
      this.castT += adt;
      const u = Math.min(1, this.castT / this.castDur);
      const env = u < 0.15 && !this.castCont ? s01(u / 0.15) : u > 0.7 ? 1 - s01((u - 0.7) / 0.3) : 1;
      this.castEnv = env;
      if (s.alive) this.gesture(this.castG, u, this.castSide, s.pitch, env);
    }

    // 5. head / neck look (compensates body pitch)
    if (s.alive) {
      const par = o[PEL * 3] + o[SPN * 3] + o[CHS * 3];
      const comp = clamp(-par, -1.6, 1.6);
      o[NCK * 3] += comp * 0.45 + s.pitch * 0.2;
      o[HED * 3] += comp * 0.35 + clamp(s.pitch, -1.2, 1.2) * 0.45;
    }
    // joint limits (springs may overshoot)
    o[ELR * 3] = Math.max(o[ELR * 3], 0);
    o[ELL * 3] = Math.max(o[ELL * 3], 0);
    o[KNR * 3] = Math.min(o[KNR * 3], 0);
    o[KNL * 3] = Math.min(o[KNL * 3], 0);

    // 6. keep a foot on the ground, soles flat
    let drop = 0;
    if (grounded) {
      const hR = this.legH(o[THR * 3], o[KNR * 3], o[THR * 3 + 2]);
      const hL = this.legH(o[THL * 3], o[KNL * 3], o[THL * 3 + 2]);
      drop = this.J.thighL + this.J.shinL - Math.max(hR, hL);
      o[FTR * 3] = -(o[THR * 3] + o[KNR * 3]) - o[PEL * 3];
      o[FTL * 3] = -(o[THL * 3] + o[KNL * 3]) - o[PEL * 3];
    }

    // 7. write bones + whole-body bank
    for (let i = 0; i < NB; i++) {
      const b = this.B[i];
      if (b) b.rotation.set(o[i * 3], o[i * 3 + 1], o[i * 3 + 2]);
    }
    const pel = this.B[PEL] as THREE.Bone;
    pel.position.copy(this.pelvisRest).add(this.curP).add(this.addP);
    pel.position.y += this.cycY - drop;
    this.gadgetPose(s, adt, f);
    for (const b of this.rig.bones) b.updateMatrix();
    this.qBank.setFromAxisAngle(FWD_AXIS, this.bank);
    this.scaler.quaternion.copy(this.qBank);
    const py = pel.position.y * this.scaleK * this.flyBlend;
    _v.set(0, py, 0).applyQuaternion(this.qBank);
    this.scaler.position.set(-_v.x, py - _v.y, -_v.z);

    // 8. statuses + fx
    this.status(dt, s, f);
    const c = this.fxCtx;
    c.t = this.t;
    c.dt = adt;
    c.fly = s.mode === "fly" ? this.flyAmt : 0;
    c.flying = s.alive && s.mode === "fly";
    c.speed = s.speed;
    c.vy = s.vy;
    c.mode = s.mode;
    c.cast = this.castEnv;
    c.visible = this.lastVis > 0.02;
    c.boost = this.boostAmt;
    c.bank = this.bank;
    for (const fx of this.fx) fx.update(c);
  }

  triggerCast(slot: Slot): void {
    const g = gestureFor(this.heroId, slot);
    this.lastSlot = slot;
    const big = slot === "ultimate" || g === "slam" || g === "burst" || g === "roar" || g === "heal";
    const palm = g === "palm" || g === "palm2";
    // rapid re-fire of a hand blast: hand over between the arms without dropping the pose
    this.castCont = palm && !big && this.castG === g && this.castT < this.castDur && this.castEnv > 0.6;
    this.castBig = palm && big;
    this.castDur = g === "lasers" ? this.powDur : g === "missiles" ? 0.9 : big ? (palm ? 0.8 : 0.62) : g === "punch" ? 0.3 : palm ? 0.42 : 0.36;
    if (g === "punch" || g === "palm" || g === "throw" || g === "slash") {
      this.castSide = this.nextSide;
      this.nextSide = this.nextSide > 0 ? -1 : 1;
    } else {
      this.castSide = 1;
    }
    this.castG = g;
    this.castT = 0;
    if (this.gadgets) {
      if (slot === "secondary") this.podT = 0;
      if (slot === "power") this.powT = 0;
    }
  }

  getHandWorld(out: THREE.Vector3, which: "right" | "left" = "right"): THREE.Vector3 {
    const b = this.B[which === "left" ? HAL : HAR] as THREE.Bone;
    return b.localToWorld(out.set(0, -0.06 * this.J.P.fist, -0.01));
  }

  /**
   * World position of a weapon mount (chest core, wrist emitters, missile pod
   * tubes, back pack). Heroes without the hardware return the matching hand /
   * shoulder / chest point. Requires an up-to-date `root.updateMatrixWorld()`.
   */
  /** Hot exhaust sources (world space) for the heat-haze pass. */
  collectHeat(sink: HeatSink) {
    if (!this.root.visible) return;
    for (const f of this.fx) f.heat?.(sink);
  }

  getMountWorld(out: THREE.Vector3, mount: HeroMount): THREE.Vector3 {
    const m = this.mounts[mount];
    return m.bone.localToWorld(out.copy(m.p));
  }

  setTeamColor(color: number | null): void {
    const tm = this.rig.meshes.team;
    const mat = this.mats.team;
    if (!tm || !mat) return;
    tm.visible = color !== null;
    if (color !== null) {
      mat.color.set(color);
      mat.emissive.set(color);
      mat.emissiveIntensity = 0.9;
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const f of this.fades) f.m.dispose();
    for (const m of this.extraMats) m.dispose();
    this.rig.skeleton.dispose();
    this.fx.length = 0;
  }

  // ------------------------------------------------------------- motion
  /** Smoothed local velocity / acceleration / yaw rate, from the state or the root transform. */
  private motion(dt: number, s: HeroAnimState): void {
    const r = this.root;
    const yaw = r.rotation.y;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    if (!this.motInit || dt < 1e-4) {
      if (!this.motInit) {
        this.lastX = r.position.x;
        this.lastZ = r.position.z;
        this.lastYaw = yaw;
        this.motInit = true;
      }
      return;
    }
    let vx: number;
    let vz: number;
    if (s.fwd !== undefined || s.side !== undefined) {
      const fw = s.fwd ?? 0;
      const sd = s.side ?? 0;
      vx = fx * fw + rx * sd;
      vz = fz * fw + rz * sd;
    } else {
      vx = (r.position.x - this.lastX) / dt;
      vz = (r.position.z - this.lastZ) / dt;
      // teleports / respawns: ignore the jump
      if (vx * vx + vz * vz > 400 * 400) {
        vx = this.vwx;
        vz = this.vwz;
      }
    }
    const turnRaw = s.turn ?? -wrapA(yaw - this.lastYaw) / dt;
    this.lastX = r.position.x;
    this.lastZ = r.position.z;
    this.lastYaw = yaw;
    const kv = 1 - Math.exp(-dt * 14);
    const pvx = this.vwx;
    const pvz = this.vwz;
    this.vwx += (vx - this.vwx) * kv;
    this.vwz += (vz - this.vwz) * kv;
    const ka = 1 - Math.exp(-dt * 9);
    this.awx += (clamp((this.vwx - pvx) / dt, -250, 250) - this.awx) * ka;
    this.awz += (clamp((this.vwz - pvz) / dt, -250, 250) - this.awz) * ka;
    const kt = 1 - Math.exp(-dt * 12);
    const pt = this.mTurn;
    this.mTurn += (clamp(turnRaw, -8, 8) - this.mTurn) * kt;
    this.mYawAcc += (clamp((this.mTurn - pt) / dt, -60, 60) - this.mYawAcc) * (1 - Math.exp(-dt * 10));
    this.mFwd = this.vwx * fx + this.vwz * fz;
    this.mSide = this.vwx * rx + this.vwz * rz;
    // remote heroes send accel 0: derive it from the smoothed velocity instead
    this.mAcc = clamp(s.accel ? s.accel : this.awx * fx + this.awz * fz, -250, 250);
    this.mLat = clamp(this.awx * rx + this.awz * rz, -120, 120);
    const pvy = this.mVy;
    this.mVy += (clamp(s.vy, -400, 400) - this.mVy) * kv;
    this.mAy += (clamp((this.mVy - pvy) / dt, -150, 150) - this.mAy) * ka;
  }

  /**
   * Whole-body bank (a slightly under-damped spring) and per-joint
   * spring-damper offsets driven by the turn and by the body's angular /
   * linear accelerations: limbs lag, overshoot and settle.
   */
  private dynamics(s: HeroAnimState, adt: number, grounded: boolean): void {
    const alive = s.alive;
    const mode = s.mode;
    const fast = smooth(Math.hypot(s.speed, s.vy), 3, 16);
    const glide = mode === "air" && (this.heroId === "nullfield" || this.heroId === "tempest") && s.vy < -0.5 && s.vy > -9;
    // centripetal + strafe acceleration to the right, and the turn rate
    const lat = this.mLat + (mode === "fly" ? this.mFwd * this.mTurn * 0.35 : 0);
    let gain = 0;
    let legG = 1;
    let headG = 1;
    let bankT = 0;
    if (alive && !s.charging) {
      switch (mode) {
        case "fly": {
          gain = 1;
          bankT = clamp(Math.atan2(lat, 9.8 * 0.8), -MAX_BANK, MAX_BANK);
          // sustained strafe: the thrust vector tilts toward the travel side (like a
          // helicopter), less so when the body is already diving forward
          const fwdW = smooth(this.mFwd, 3, 14);
          bankT += 0.42 * Math.tanh(this.mSide / 15) * (1 - 0.75 * fwdW);
          break;
        }
        case "ground":
          gain = 0.55 * this.runW;
          legG = 0.12;
          headG = 0.7;
          // lean into curves only (centripetal = forward speed x turn rate); strafe starts and
          // stops are a weight shift in the torso (pose), not a whole-body tilt
          bankT = clamp(Math.atan2(this.mFwd * this.mTurn, 9.8) * 0.6, -0.26, 0.26) * this.runW * smooth(this.mFwd, 2, 7);
          break;
        case "swing":
          gain = 0.7;
          bankT = clamp(Math.atan2(lat, 9.8) * 0.8, -0.55, 0.55);
          break;
        case "air":
          gain = glide ? 0.8 : 0.4;
          bankT = glide ? clamp(Math.atan2(lat, 9.8), -0.7, 0.7) : clamp(Math.atan2(lat, 9.8) * 0.5, -0.25, 0.25);
          break;
        case "climb":
          gain = 0.15;
          legG = 0.3;
          headG = 0.3;
          break;
        default:
          break;
      }
    }
    this.bankT = clamp(bankT, -MAX_BANK, MAX_BANK);
    const fb = alive && (mode === "fly" || mode === "swing" || (mode === "air" && glide)) ? 1 : 0;
    this.flyBlend = damp(this.flyBlend, fb, 4, adt);
    const gW = this.gW;
    gW[0] = alive ? 1 : 0;
    gW[1] = damp(gW[1], alive ? (grounded ? 0.12 : legG) : 0, 8, adt);
    gW[2] = alive ? 1 : 0;
    gW[3] = 1;

    // ---- steady (deliberate / balance) targets
    const u = clamp(lat / 16, -1, 1) * gain;
    const au = Math.abs(u);
    const ap = Math.max(u, 0);
    const an = Math.max(-u, 0);
    const tn = clamp(this.mTurn / 2.2, -1, 1) * (alive ? headG : 0) * (mode === "climb" ? 0.3 : 1);
    const T = this.sT;
    T[0] = -0.12 * ap + 0.08 * an; // inner arm drops forward a touch
    T[2] = 0.08 * ap - 0.12 * an;
    T[1] = -0.14 * ap + 0.27 * an; // right arm: tucks on a right turn, swings out on a left turn
    T[3] = -0.27 * ap + 0.14 * an; // left arm: mirror
    T[4] = 0.38 * ap - 0.05 * an; // inner elbow bends
    T[5] = 0.38 * an - 0.05 * ap;
    T[6] = -0.25 * au; // wrists open
    T[7] = -0.25 * au;
    T[8] = 0.07 * an;
    T[10] = 0.07 * ap;
    T[9] = -0.12 * u + 0.05 * au; // legs swing out of the turn and splay
    T[11] = -0.12 * u - 0.05 * au;
    T[12] = 0.07 * u; // legs twist opposite to the turn (mostly via the hips)
    T[13] = 0.07 * u;
    T[14] = -0.17 * ap - 0.04 * au;
    T[15] = -0.17 * an - 0.04 * au;
    T[16] = -0.12 * au;
    T[17] = -0.12 * au;
    T[18] = 0.12 * u; // hips counter-rotate, chest leads
    T[19] = -0.14 * u;
    T[20] = -0.12 * u;
    T[21] = 0;
    T[22] = -0.22 * tn; // head leads into the turn
    T[23] = -0.42 * tn;
    T[24] = (mode === "fly" ? 0.62 : 0.4) * this.bank * (alive ? 1 : 0); // and partly levels the horizon
    T[25] = 0;
    T[26] = -0.45 * u; // cape swings to the outside
    T[27] = 0;
    T[28] = 0;
    T[29] = -0.2 * u;

    // ---- inertial excitation (rad/s^2)
    const F = this.sF;
    F.fill(0);
    if (alive) {
      const par = this.cur[PEL * 3] + this.cur[SPN * 3];
      const hz = clamp(-par / 1.4, 0, 1); // 1 = body horizontal (dive)
      const ya = clamp(this.mYawAcc, -40, 40) * (mode === "climb" ? 0.2 : 1);
      const fa = clamp(this.mAcc, -120, 120) * (grounded ? 0.35 : 1);
      // yaw: horizontal bodies swing limbs sideways, upright bodies twist
      F[1] = -0.3 * ya * hz;
      F[3] = -0.3 * ya * hz;
      F[9] = -0.35 * ya * hz;
      F[11] = -0.35 * ya * hz;
      F[12] = 0.2 * ya * (1 - hz);
      F[13] = 0.2 * ya * (1 - hz);
      F[18] = 0.25 * ya;
      F[23] = 0.2 * ya;
      F[26] = -0.6 * ya * hz;
      // forward acceleration: limbs lag behind, brake flings them forward
      F[0] = -0.35 * fa * (1 - hz);
      F[2] = -0.35 * fa * (1 - hz);
      F[8] = -0.3 * fa * (1 - hz);
      F[10] = -0.3 * fa * (1 - hz);
      F[14] = 0.22 * fa * hz;
      F[15] = 0.22 * fa * hz;
      F[4] = -0.15 * fa * hz;
      F[5] = -0.15 * fa * hz;
      F[25] = -0.5 * fa;
      if (mode === "fly") {
        // vertical acceleration: thrusting up loads the limbs (knees straighten, arms drop),
        // braking a climb / starting a drop floats them (knees fold, arms lift)
        const ay = clamp(this.mAy, -80, 80) * (1 - hz);
        F[14] += 0.3 * ay;
        F[15] += 0.3 * ay;
        F[8] -= 0.12 * ay;
        F[10] -= 0.12 * ay;
        F[1] -= 0.16 * ay;
        F[3] += 0.16 * ay;
        F[4] -= 0.1 * ay;
        F[5] -= 0.1 * ay;
        // strafe acceleration: hips lead, legs and arms lag to the other side
        // (only for sideways movement: in fast forward turns the centripetal pull is handled above)
        const la = clamp(this.mLat, -80, 80) * (1 - 0.6 * hz) * (1 - smooth(this.mFwd, 3, 14));
        F[9] -= 0.22 * la;
        F[11] -= 0.22 * la;
        F[1] -= 0.14 * la;
        F[3] -= 0.14 * la;
        F[21] += 0.06 * la;
      }
      for (let i = 0; i < NCH; i++) F[i] = clamp(F[i], -60, 60);
    }

    // ---- integrate (fixed sub-steps: stable at dt spikes)
    if (this.snap) {
      this.bank = this.bankT;
      this.bankV = 0;
      this.sx.set(T);
      this.sv.fill(0);
      return;
    }
    if (adt <= 0) return;
    const n = Math.min(14, Math.ceil(adt * 120));
    const h = adt / n;
    const BW = 6.5;
    const BZ = 0.62;
    const sx = this.sx;
    const sv = this.sv;
    const sA = this.sA;
    for (let it = 0; it < n; it++) {
      const ba = BW * BW * (this.bankT - this.bank) - 2 * BZ * BW * this.bankV;
      this.bankV = clamp(this.bankV + ba * h, -12, 12);
      this.bank = clamp(this.bank + this.bankV * h, -1.25, 1.25);
      const bac = clamp(ba, -80, 80);
      for (let c = 0; c < NCH; c++) {
        const ch = CH[c];
        const w = ch[2];
        let acc = w * w * (T[c] - sx[c]) - 2 * ch[3] * w * sv[c] + F[c] + ch[6] * bac;
        if (ch[4] >= 0) acc += ch[5] * sA[ch[4]];
        sA[c] = acc;
        sv[c] = clamp(sv[c] + acc * h, -30, 30);
        sx[c] = clamp(sx[c] + sv[c] * h, -1.4, 1.4);
      }
    }
  }

  /** Folding missile pods and extending wrist emitters (aegis). */
  private gadgetPose(s: HeroAnimState, adt: number, f: number): void {
    const gd = this.gadgets;
    if (!gd) return;
    this.podT += adt;
    this.powT += adt;
    const chan = s.alive && (f & FLAG.CHANNEL) !== 0;
    const podOn = s.alive && this.podT < 1.15;
    this.podAmt = damp(this.podAmt, podOn ? 1 : 0, podOn ? 11 : 4.5, adt);
    const powOn = s.alive && (this.powT < this.powDur || (chan && this.lastSlot === "power"));
    this.powAmt = damp(this.powAmt, powOn ? 1 : 0, powOn ? 14 : 5, adt);
    const beamOn = s.alive && chan && this.lastSlot === "ultimate";
    this.beamAmt = damp(this.beamAmt, beamOn ? 1 : 0, beamOn ? 10 : 4, adt);
    const k = s01(this.podAmt);
    // unfold: swing up over the shoulder (tubes face forward), lift and splay out
    const k2 = s01((this.podAmt - 0.1) / 0.9);
    gd.podR.rotation.set(-Math.PI * 0.5 * k, 0.22 * k2, 0);
    gd.podL.rotation.set(-Math.PI * 0.5 * k, -0.22 * k2, 0);
    gd.podR.position.copy(gd.rest[0]).add(_v.set(0.072 * k2, 0.07 * k, -0.025 * k));
    gd.podL.position.copy(gd.rest[1]).add(_v.set(-0.072 * k2, 0.07 * k, -0.025 * k));
    const e = s01(this.powAmt) * 0.032;
    gd.lzR.position.copy(gd.rest[2]).y -= e;
    gd.lzL.position.copy(gd.rest[3]).y -= e;
  }

  // ------------------------------------------------------------- posing
  private S(i: number, x: number, y = 0, z = 0): void {
    const j = i * 3;
    this.tgt[j] = x;
    this.tgt[j + 1] = y;
    this.tgt[j + 2] = z;
  }

  /** Both arms, mirrored (z > 0 = outward). */
  private arms(x: number, z: number, el: number, y = 0, hand = 0): void {
    this.S(SHR, x, y, z);
    this.S(SHL, x, -y, -z);
    this.S(ELR, el);
    this.S(ELL, el);
    this.S(HAR, hand);
    this.S(HAL, hand);
  }

  private arm(side: 1 | -1, x: number, z: number, el: number, y = 0, hand = 0): void {
    if (side > 0) {
      this.S(SHR, x, y, z);
      this.S(ELR, el);
      this.S(HAR, hand);
    } else {
      this.S(SHL, x, -y, -z);
      this.S(ELL, el);
      this.S(HAL, hand);
    }
  }

  private legs(th: number, kn: number, z = 0, ft = 0): void {
    this.S(THR, th, 0, z);
    this.S(THL, th, 0, -z);
    this.S(KNR, kn);
    this.S(KNL, kn);
    this.S(FTR, ft, 0, -z);
    this.S(FTL, ft, 0, z);
  }

  private legH(th: number, kn: number, z: number): number {
    const T = this.J.thighL;
    const S = this.J.shinL;
    const a = T * Math.cos(th);
    return Math.cos(z) * Math.max(a, a + S * Math.cos(th + kn));
  }

  private pose(s: HeroAnimState, adt: number, f: number): boolean {
    const st = this.style;
    const T = this.tgt;
    const sp = Math.max(0, s.speed);
    const flying = s.alive && s.mode === "fly";
    this.flyAmt = damp(this.flyAmt, flying ? smooth(Math.hypot(sp, s.vy), 3, 18) : 0, 4, adt);

    let runTarget = 0;
    let grounded = false;
    if (!s.alive) {
      this.poseDead();
      grounded = true;
    } else if (s.charging) {
      this.poseCrouch();
      grounded = true;
    } else {
      switch (s.mode) {
        case "ground":
          runTarget = this.poseGround(sp, adt) ? 1 : 0;
          grounded = true;
          break;
        case "air": {
          const glider = this.heroId === "nullfield" || this.heroId === "tempest";
          if (glider && s.vy < -0.5 && s.vy > -9) this.poseGlide();
          else this.poseAir(s.vy);
          break;
        }
        case "fly":
          this.poseFly(sp, s.vy);
          break;
        case "swing":
          this.poseSwing(sp, s.vy);
          break;
        case "climb":
          this.poseClimb(sp, s.vy, adt);
          break;
        case "drive":
          this.poseSeated();
          break;
      }
    }
    this.runW = damp(this.runW, runTarget, 10, adt);
    if (this.runW > 0.002) this.runCycle(sp, adt);
    this.turnShuffle(s, sp, adt);

    if (s.alive) {
      // weight transfer: lean into acceleration (starting), sit back and bend the knees braking
      if (s.mode === "ground" && !s.charging) {
        const ga = clamp(this.mAcc / 14, -1, 1);
        const gl = clamp(this.mLat / 14, -1, 1);
        T[SPN * 3] -= 0.1 * ga * this.runW;
        T[SPN * 3 + 2] -= 0.1 * gl * smooth(sp, 0.5, 4);
        // braking along the travel direction
        const ca = Math.cos(this.locA);
        const sa = Math.sin(this.locA);
        const brake = clamp(-(this.mAcc * ca + this.mLat * sa) / 30, 0, 1) * smooth(sp, 0.6, 3);
        T[KNR * 3] -= 0.32 * brake;
        T[KNL * 3] -= 0.32 * brake;
        T[THR * 3] += 0.16 * brake;
        T[THL * 3] += 0.16 * brake;
        T[SPN * 3] += 0.08 * brake;
      }
      // hunched brute posture
      if (st.hunch > 0 && s.mode !== "fly") {
        const h = st.hunch;
        T[SPN * 3] -= 0.26 * h;
        T[CHS * 3] -= 0.1 * h;
        T[NCK * 3] += 0.22 * h;
        T[HED * 3] += 0.12 * h;
        T[ELR * 3] += 0.25 * h;
        T[ELL * 3] += 0.25 * h;
        T[KNR * 3] -= 0.12 * h;
        T[KNL * 3] -= 0.12 * h;
        T[THR * 3] += 0.06 * h;
        T[THL * 3] += 0.06 * h;
        T[THR * 3 + 2] += 0.08 * h;
        T[THL * 3 + 2] -= 0.08 * h;
      }
      if (f & FLAG.RAMPAGE) {
        T[SPN * 3] -= 0.14;
        T[SHR * 3 + 2] += 0.22;
        T[SHL * 3 + 2] -= 0.22;
        T[ELR * 3] += 0.35;
        T[ELL * 3] += 0.35;
        T[NCK * 3] += 0.1;
      }
      if (f & FLAG.STUN) {
        T[HED * 3 + 2] += 0.2 * Math.sin(this.t * 6);
        T[SPN * 3 + 2] += 0.06 * Math.sin(this.t * 4.3);
        T[HED * 3] -= 0.15;
      }
      if (f & FLAG.SNARE) {
        T[THR * 3 + 2] *= 0.2;
        T[THL * 3 + 2] *= 0.2;
        T[SHR * 3 + 2] = 0.02 + 0.03 * Math.sin(this.t * 9);
        T[SHL * 3 + 2] = -0.02 - 0.03 * Math.sin(this.t * 9 + 1);
      }
      if (st.bow && s.mode !== "swing" && s.mode !== "climb") {
        T[ELL * 3] = Math.max(T[ELL * 3], 1.25);
        T[SHL * 3] += 0.12;
      }
    }

    // capes trail behind with speed and flutter
    if (this.B[CP0]) {
      const par = T[PEL * 3] + T[SPN * 3] + T[CHS * 3];
      const tot = Math.hypot(sp, s.vy);
      const sf = clamp(tot / 16, 0, 1);
      const bo = this.boostAmt;
      const fl = Math.sin(this.at * (5 + sf * 7 + bo * 12));
      const fl2 = Math.sin(this.at * (6.3 + sf * 8 + bo * 14) + 1.7);
      const lift = s.mode === "fly" ? 1.35 : s.mode === "air" || s.mode === "swing" ? 1.0 : 0.72;
      const world = s.alive ? -(0.06 + lift * sf) + (s.mode === "air" && s.vy < 0 ? -0.5 * clamp(-s.vy / 15, 0, 1) : 0) : 0.05;
      const droop = s.mode === "fly" ? 0.05 * (1 - bo) : 0.22;
      const amp = 1 - 0.5 * bo; // at boost the cape snaps straight, fast small flutter
      T[CP0 * 3] = clamp(world - par, -2.9, -0.04) + 0.05 * fl * (0.3 + sf) * amp;
      T[CP1 * 3] = droop * sf + 0.12 * fl2 * (0.2 + sf) * amp;
      T[CP2 * 3] = droop * 0.8 * sf + 0.16 * Math.sin(this.at * (7 + sf * 9 + bo * 16) + 3.1) * (0.2 + sf) * amp;
      T[CP1 * 3 + 2] = 0.03 * fl2 * sf;
    }
    return grounded;
  }

  private poseGround(sp: number, adt: number): boolean {
    const st = this.style;
    const r = smooth(sp, 0.3, 7);
    const br = Math.sin(this.at * 1.9);
    const fast = clamp((sp - 12) / 20, 0, 1);
    // travel direction relative to the torso (held while nearly still)
    if (Math.hypot(this.mFwd, this.mSide) > 0.6) {
      const ta = Math.atan2(this.mSide, this.mFwd);
      this.locA = wrapA(this.locA + wrapA(ta - this.locA) * (1 - Math.exp(-10 * adt)));
    }
    const a = this.locA;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const runK = smooth(sp, 4, 10);
    const bk = smooth(-ca, 0.15, 0.8) * r; // backpedal
    const sw = Math.abs(sa) * r; // side-stepping
    // the hips turn toward a diagonal (forward or backward) and, at a run, partly into a
    // pure strafe; spine and chest counter-rotate so the shoulders keep facing the aim
    this.hipY = r * (0.42 * Math.sin(2 * a) + (0.16 + 0.3 * runK) * sa * smooth(ca, -0.35, 0.15));
    const hy = this.hipY;
    this.S(PEL, 0, -hy, 0);
    // backpedal: upright, weight a touch back; strafe: slight crouch for balance
    this.S(SPN, -(0.07 + 0.2 * fast) * r * (1 - 1.3 * bk) - 0.04 * sw, hy * 0.55, 0);
    this.S(CHS, 0.025 * br * (1 - r) - 0.03 * r, hy * 0.45, 0);
    // arms: forward-swinging run, wider and lower for balance when side-stepping, held up backing off
    this.arms(0.12 * bk, st.armsOut + 0.02 * br * (1 - r) - 0.06 * r + 0.12 * sw, 0.16 + 0.95 * r * (1 - 0.3 * sw) + 0.25 * bk);
    this.legs(0, -0.04 * (1 - r) - 0.1 * sw * (1 - runK) - 0.06 * bk, 0.055 * (1 - r) + 0.1 * sw * (1 - 0.6 * runK));
    if (this.heroId === "blur" && sp > 18) {
      const h = clamp((sp - 18) / 14, 0, 1) * (1 - bk) * (1 - sw);
      this.tgt[SPN * 3] -= 0.5 * h;
      this.tgt[SHR * 3] = lerp(this.tgt[SHR * 3], -1.15, h);
      this.tgt[SHL * 3] = lerp(this.tgt[SHL * 3], -1.15, h);
      this.tgt[ELR * 3] = lerp(this.tgt[ELR * 3], 0.25, h);
      this.tgt[ELL * 3] = lerp(this.tgt[ELL * 3], 0.25, h);
      this.armSwing = 1 - h;
    }
    return sp > 0.25;
  }

  /**
   * Directional run / walk cycle. The legs swing along the travel direction in the
   * hip frame: forward, backward (shorter, quicker steps) or sideways (side-steps
   * with the swing leg crossing in front at a run), blended for diagonals.
   */
  private runCycle(sp: number, adt: number): void {
    const heavy = this.style.heavy;
    const r = smooth(sp, 0.3, 7);
    const runK = smooth(sp, 4, 10);
    const w = this.runW;
    // swing direction relative to the hips (+lat = toward the right)
    const rel = this.locA - this.hipY;
    const lat = Math.sin(rel);
    const la = Math.abs(lat);
    // sideways steps still carry a forward component: the swing leg passes in front
    const sag = Math.cos(rel) + 0.32 * la;
    const back = clamp(-Math.cos(rel), 0, 1);
    const strideK = 1 - 0.3 * la * (1 - 0.35 * runK) - 0.28 * back;
    const stride = this.height * (1.0 + 0.1 * Math.min(sp, 14)) * strideK;
    const freq = Math.min(sp / stride, heavy ? 2.1 : 4.6 + 0.5 * la);
    this.phase += adt * freq * Math.PI * 2;
    const p = this.phase;
    const s1 = Math.sin(p);
    const c1 = Math.cos(p);
    const C = this.cyc;
    const legA = (0.32 + 0.58 * r) * (heavy ? 0.85 : 1) * w * (1 - 0.28 * back);
    C[THR * 3] = legA * sag * s1;
    C[THL * 3] = -legA * sag * s1;
    // lateral swing (+z = toward the right for either leg); feet roll back flat
    const latA = (0.2 + 0.14 * runK) * (heavy ? 0.8 : 1) * w * lat;
    C[THR * 3 + 2] = latA * s1;
    C[THL * 3 + 2] = -latA * s1;
    C[FTR * 3 + 2] = -0.9 * latA * s1;
    C[FTL * 3 + 2] = 0.9 * latA * s1;
    const kb = (0.1 + 1.25 * r) * w * (1 - 0.5 * back - 0.15 * la);
    C[KNR * 3] = -kb * Math.max(0, Math.cos(p + 0.35)) - 0.05 * r * w;
    C[KNL * 3] = -kb * Math.max(0, Math.cos(p + Math.PI + 0.35)) - 0.05 * r * w;
    // arms counter-swing (in the torso's frame); smaller when side-stepping or backing off
    const armA = (0.28 + 0.5 * r) * this.armSwing * w * (1 - 0.45 * la) * (1 - 0.35 * back);
    C[SHR * 3] = -armA * s1;
    C[SHL * 3] = armA * s1;
    // side-steps: the arms rise and fall a little against the stepping leg for balance
    C[SHR * 3 + 2] = 0.07 * la * w * Math.max(0, -s1);
    C[SHL * 3 + 2] = -0.07 * la * w * Math.max(0, s1);
    C[ELR * 3] = 0.22 * r * w * Math.max(0, -s1);
    C[ELL * 3] = 0.22 * r * w * Math.max(0, s1);
    const sg = clamp(sag, -1, 1);
    // pelvis turns with the swinging leg (right leg forward = right hip forward), shoulders counter-rotate
    C[CHS * 3 + 1] = -0.13 * r * w * s1 * sg;
    C[PEL * 3 + 1] = 0.09 * r * w * s1 * sg;
    C[PEL * 3 + 2] = (0.025 + 0.03 * la) * w * s1 * (heavy ? 2.2 : 1);
    // weight shifts over the stance leg (more when side-stepping)
    this.addP.x -= (0.012 + 0.03 * la * (1 - 0.5 * runK)) * w * c1 * (heavy ? 1.6 : 1);
    this.cycY = 0.022 * r * w * Math.cos(2 * p) * (heavy ? 1.8 : 1) * (1 - 0.35 * back);
  }

  /** Turning on the spot: the hips lag the shoulders and the feet step around. */
  private turnShuffle(s: HeroAnimState, sp: number, adt: number): void {
    const still = 1 - smooth(sp, 0.4, 2.5);
    const on = s.alive && s.mode === "ground" && !s.charging ? smooth(Math.abs(this.mTurn), 0.35, 2.2) * still : 0;
    this.turnW = damp(this.turnW, on, on > this.turnW ? 14 : 5, adt);
    const w = this.turnW;
    if (w < 0.01) return;
    const tn = clamp(this.mTurn / 3, -1, 1);
    this.turnPh += adt * (2.6 + 0.9 * Math.min(4, Math.abs(this.mTurn))) * Math.PI * 2;
    const p = this.turnPh;
    const lR = Math.max(0, Math.sin(p));
    const lL = Math.max(0, -Math.sin(p));
    const T = this.tgt;
    const C = this.cyc;
    // hips lag behind the turn, shoulders and head lead (tn > 0 = turning right)
    T[PEL * 3 + 1] += 0.3 * tn * w;
    T[SPN * 3 + 1] -= 0.17 * tn * w;
    T[CHS * 3 + 1] -= 0.13 * tn * w;
    // alternating little steps: lift, swing toward the turn, plant
    C[THR * 3] += 0.32 * lR * w;
    C[KNR * 3] -= 0.62 * lR * w;
    C[THL * 3] += 0.32 * lL * w;
    C[KNL * 3] -= 0.62 * lL * w;
    C[THR * 3 + 1] -= 0.35 * tn * lR * w;
    C[THL * 3 + 1] -= 0.35 * tn * lL * w;
    C[THR * 3 + 2] += 0.06 * Math.abs(tn) * lR * w;
    C[THL * 3 + 2] -= 0.06 * Math.abs(tn) * lL * w;
    this.addP.x += 0.025 * (lL - lR) * w;
    this.cycY += 0.012 * (lR + lL) * w;
  }

  private poseAir(vy: number): void {
    const st = this.style;
    const u = clamp(vy / 9, -1, 1);
    if (u >= 0) {
      this.S(THR, 0.15 + 0.95 * u);
      this.S(KNR, -(0.2 + 1.25 * u));
      this.S(THL, 0.1 + 0.3 * u);
      this.S(KNL, -(0.2 + 0.6 * u));
      this.arms(0.35 * u, st.armsOut + 0.25 + 0.2 * u, 0.5);
      this.S(SPN, -0.12 * u);
    } else {
      const d = -u;
      this.S(THR, 0.3 - 0.15 * d);
      this.S(KNR, -0.4);
      this.S(THL, -0.05);
      this.S(KNL, -0.25 - 0.25 * d);
      this.arms(0.25, 0.45 + 0.7 * d, 0.35);
      this.S(SPN, 0.05);
    }
    this.S(FTR, -0.35);
    this.S(FTL, -0.35);
  }

  private poseGlide(): void {
    this.arms(0.12, 1.35, 0.12);
    this.S(SPN, -0.2);
    this.S(PEL, -0.35);
    this.legs(-0.12, -0.3, 0.04, -0.5);
  }

  /**
   * Flight is a blend of layered poses chosen from the velocity in the hero's
   * own frame (forward / sideways / vertical), so every direction has its
   * own body language:
   *   - hover: upright, slow bob, small corrective limb motion, palms down;
   *   - forward: the body lines up with the travel direction (cruise -> boost
   *     dive), brakes by flaring up with arms and legs thrown forward;
   *   - strafe: hips lead, legs trail, the trailing arm reaches out and pushes
   *     (the whole body also rolls toward the travel side, see dynamics());
   *   - climb: upright rocket pose, legs trailing, palms pushing down;
   *   - descend: feet first, knees folding as if about to land, arms out;
   *   - dive: a fast vertical drop goes head-first and streamlined;
   *   - backward: leans back, legs forward, palms pushing ahead.
   */
  private poseFly(_sp: number, _vy: number): void {
    const fw = this.mFwd;
    const sd = this.mSide;
    const vy = this.mVy;
    const act = smooth(Math.hypot(fw, sd, vy), 1.5, 10);
    const wF = smooth(fw, 3, 14);
    const rest = 1 - wF;
    const wDive = smooth(-vy, 30, 52) * rest;
    const W = this.flyW;
    W[0] = 1 - act;
    W[1] = wF;
    W[2] = smooth(Math.abs(sd), 1.5, 12) * rest;
    W[3] = smooth(vy, 1.5, 12) * rest;
    W[4] = smooth(-vy, 1.5, 12) * rest * (1 - wDive);
    W[5] = wDive;
    W[6] = smooth(-fw, 2, 10) * rest;
    const T = this.tgt;
    let sum = 0;
    for (let k = 0; k < 7; k++) {
      if (W[k] < 1e-3) continue;
      sum += W[k];
      T.fill(0);
      switch (k) {
        case 0: this.flyHover(); break;
        case 1: this.flyForward(Math.max(fw, 0), vy); break;
        case 2: this.flyStrafe(sd >= 0 ? 1 : -1, smooth(Math.abs(sd), 1.5, 22)); break;
        case 3: this.flyClimb(); break;
        case 4: this.flyDescend(smooth(-vy, 4, 26)); break;
        case 5: this.flyDive(); break;
        default: this.flyBack(); break;
      }
      this.flyBuf[k].set(T);
    }
    T.fill(0);
    if (sum < 1e-3) {
      this.flyHover();
      return;
    }
    for (let k = 0; k < 7; k++) {
      if (W[k] < 1e-3) continue;
      const w = W[k] / sum;
      const B = this.flyBuf[k];
      for (let i = 0; i < NB * 3; i++) T[i] += B[i] * w;
    }
    // hover bob, fading out as the hero gets moving
    this.tgtP.y = 0.03 * Math.sin(this.at * 2.2) * (1 - act);
  }

  private get jetHero(): boolean {
    return this.heroId === "aegis" || this.heroId === "blaze";
  }

  private flyHover(): void {
    const t = this.at;
    // small, uncorrelated corrections: a hovering body is never perfectly still
    const n1 = Math.sin(t * 1.35);
    const n2 = Math.sin(t * 0.9 + 1.3) * 0.6 + Math.sin(t * 2.1 + 0.4) * 0.4;
    const n3 = Math.sin(t * 1.7 + 2.2);
    this.S(PEL, -0.06 + 0.02 * n2);
    this.S(SPN, 0.02 * n3, 0, 0.015 * n2);
    const sw = 0.09 * n1;
    this.S(THR, 0.24 + sw, 0, 0.05);
    this.S(THL, 0.1 - sw, 0, -0.05);
    this.S(KNR, -0.6 + 0.1 * Math.sin(t * 1.35 + 0.8));
    this.S(KNL, -0.3 - 0.1 * Math.sin(t * 1.35 + 0.8));
    const ft = this.jetHero ? -0.15 : -0.45;
    this.S(FTR, ft);
    this.S(FTL, ft);
    if (this.jetHero) {
      // repulsor hover: arms down and a little out, palms to the ground, trimming balance
      this.arm(1, 0.12 + 0.05 * n2, 0.46 + 0.05 * n3, 0.32 + 0.06 * n1, 0, -1.2);
      this.arm(-1, 0.12 - 0.04 * n3, 0.46 - 0.05 * n2, 0.32 - 0.05 * n1, 0, -1.2);
    } else {
      this.arms(0.15 + 0.03 * n2, 0.5 + 0.04 * n3, 0.35, 0, -0.45);
    }
  }

  /** Forward cruise / boost dive (the body follows the climb / dive angle), with brake flare. */
  private flyForward(fw: number, vy: number): void {
    const st = this.style;
    const fast = smooth(Math.hypot(fw, vy), 3, 16);
    const hov = 1 - fast;
    const bo = this.boostAmt * fast;
    const brake = clamp(-this.mAcc / 30, 0, 1) * fast * (1 - 0.6 * bo);
    const push = clamp(this.mAcc / 45, 0, 1) * fast;
    const elev = Math.atan2(vy, Math.max(fw, 0.01));
    const aligned = clamp(-(Math.PI / 2 - elev), -2.7, 0);
    this.S(PEL, lerp(-0.1, aligned * (0.92 + 0.07 * bo), fast) + 0.75 * brake - 0.08 * push);
    // legs: trailing (cruise) -> together, straight (boost); braking swings them forward
    const sw = 0.1 * Math.sin(this.at * 1.35) * hov;
    const spread = 0.04 * hov + 0.035 * fast * (1 - bo);
    this.S(THR, 0.26 * hov + sw - 0.04 * fast + 0.75 * brake, 0, spread);
    this.S(THL, 0.1 * hov - sw - 0.04 * fast + 0.55 * brake, 0, -spread);
    this.S(KNR, -0.62 * hov - 0.14 * fast * (1 - bo) - 0.03 * bo - 0.7 * brake);
    this.S(KNL, -0.3 * hov - 0.08 * fast * (1 - bo) - 0.03 * bo - 0.45 * brake);
    const ft = this.jetHero ? lerp(-0.2, 0.08, fast) : lerp(-0.45, -0.75, fast);
    this.S(FTR, ft);
    this.S(FTL, ft);
    this.S(SPN, -0.05 * fast + 0.06 * bo);
    this.S(CHS, 0.05 * bo);
    const hx = 0.15;
    const hz = 0.5;
    const he = 0.35;
    if (st.fly === "sides") {
      // armoured flier: palms down when slow, along the sides (palms back) at speed
      this.arms(lerp(lerp(hx, -0.3, fast), -0.42, bo), lerp(lerp(hz, 0.2, fast), 0.13, bo), lerp(lerp(he, 0.05, fast), 0.03, bo), 0, lerp(lerp(-0.5, 0.25, fast), 0.45, bo));
    } else if (st.fly === "forward") {
      this.arms(lerp(lerp(hx, 2.95, fast), 3.08, bo), lerp(lerp(hz, 0.12, fast), 0.05, bo), lerp(lerp(he, 0.05, fast), 0.0, bo));
    } else {
      this.arm(1, lerp(lerp(hx, 2.95, fast), 3.08, bo), lerp(lerp(hz, 0.08, fast), 0.04, bo), lerp(lerp(he, 0.05, fast), 0.0, bo));
      this.arm(-1, lerp(lerp(hx, -0.3, fast), -0.4, bo), lerp(lerp(hz, 0.22, fast), 0.12, bo), lerp(lerp(he, 0.25, fast), 0.1, bo));
    }
    if (brake > 0.01) {
      // flare: arms forward and out, palms pushing against the air
      const T = this.tgt;
      const b = brake;
      T[SHR * 3] = lerp(T[SHR * 3], 1.25, b);
      T[SHL * 3] = lerp(T[SHL * 3], 1.25, b);
      T[SHR * 3 + 2] = lerp(T[SHR * 3 + 2], 0.75, b);
      T[SHL * 3 + 2] = lerp(T[SHL * 3 + 2], -0.75, b);
      T[ELR * 3] = lerp(T[ELR * 3], 0.35, b);
      T[ELL * 3] = lerp(T[ELL * 3], 0.35, b);
      T[HAR * 3] = lerp(T[HAR * 3], -0.9, b);
      T[HAL * 3] = lerp(T[HAL * 3], -0.9, b);
    }
  }

  /** Sideways flight toward `sg` (+1 = right): hips lead, legs trail, the trailing arm pushes. */
  private flyStrafe(sg: 1 | -1, k: number): void {
    const lead = sg;
    const trail = -sg as 1 | -1;
    this.S(PEL, -0.1 - 0.05 * k);
    // chest lags behind the hips (the roll itself comes from the bank spring)
    this.S(SPN, -0.03, 0.05 * sg, 0.1 * sg * (0.5 + 0.5 * k));
    this.S(CHS, 0, 0.04 * sg, 0.05 * sg);
    // legs trail away from the motion; the leading knee folds, the trailing leg stays long
    const tz = -0.2 * sg * (0.6 + 0.4 * k);
    const leadTh = 0.28 + 0.1 * k;
    const trailTh = 0.06;
    this.S(lead > 0 ? THR : THL, leadTh, 0, tz + 0.03 * sg);
    this.S(trail > 0 ? THR : THL, trailTh, 0, tz - 0.06 * sg);
    this.S(lead > 0 ? KNR : KNL, -0.75 - 0.15 * k);
    this.S(trail > 0 ? KNR : KNL, -0.18);
    const ft = this.jetHero ? -0.1 : -0.5;
    this.S(FTR, ft);
    this.S(FTL, ft);
    if (this.jetHero) {
      // trailing arm reaches out and down, palm facing away: its repulsor pushes the body sideways
      this.arm(trail, 0.15, 1.05 + 0.2 * k, 0.08, 0, -1.15);
      // leading arm tucks in, forearm across the body for balance
      this.arm(lead, 0.45, 0.18, 1.0, 0.2, -0.2);
    } else {
      this.arm(trail, 0.2, 0.95 + 0.2 * k, 0.2, 0, -0.4);
      this.arm(lead, 0.35, 0.3, 0.7, 0.1, -0.2);
    }
  }

  /** Climbing: upright rocket pose, legs trailing, palms push down (or arms point the way). */
  private flyClimb(): void {
    const st = this.style;
    this.S(PEL, 0.06);
    this.S(SPN, 0.06);
    this.S(HED, 0.22);
    this.S(THR, -0.02, 0, 0.04);
    this.S(THL, -0.1, 0, -0.04);
    this.S(KNR, -0.42);
    this.S(KNL, -0.2);
    const ft = this.jetHero ? 0.05 : -0.6;
    this.S(FTR, ft);
    this.S(FTL, ft);
    if (st.fly === "sides") {
      // palms down and back, elbows nearly straight: the hand jets lift
      this.arms(-0.38, 0.32, 0.12, 0, -1.3);
    } else if (st.fly === "forward") {
      this.arms(3.0, 0.1, 0.05);
    } else {
      this.arm(1, 3.0, 0.08, 0.05);
      this.arm(-1, -0.35, 0.3, 0.15, 0, -0.9);
    }
  }

  /** Controlled descent: feet first, knees folding to land, arms out, body leaning back to brake. */
  private flyDescend(k: number): void {
    this.S(PEL, 0.1 + 0.08 * k);
    this.S(SPN, 0.04);
    this.S(HED, -0.12 * k);
    this.S(THR, 0.55 + 0.25 * k, 0, 0.09);
    this.S(THL, 0.35 + 0.2 * k, 0, -0.09);
    this.S(KNR, -1.0 - 0.35 * k);
    this.S(KNL, -0.7 - 0.3 * k);
    const ft = this.jetHero ? -0.05 : -0.25;
    this.S(FTR, ft);
    this.S(FTL, ft);
    const flap = 0.05 * Math.sin(this.at * 3.1) * k;
    this.arm(1, 0.3 + flap, 0.75 + 0.3 * k, 0.35, 0, this.jetHero ? -1.0 : -0.5);
    this.arm(-1, 0.3 - flap, 0.75 + 0.3 * k, 0.35, 0, this.jetHero ? -1.0 : -0.5);
  }

  /** Fast vertical drop: head-first and streamlined. */
  private flyDive(): void {
    const st = this.style;
    this.S(PEL, -2.72);
    this.S(SPN, 0.04);
    this.legs(-0.02, -0.04, 0, this.jetHero ? 0.1 : 0.5);
    if (st.fly === "sides") this.arms(-0.42, 0.13, 0.03, 0, 0.45);
    else if (st.fly === "forward") this.arms(3.08, 0.05, 0);
    else {
      this.arm(1, 3.08, 0.04, 0);
      this.arm(-1, -0.4, 0.12, 0.1);
    }
  }

  /** Backing away: lean back, legs forward, palms pushing ahead. */
  private flyBack(): void {
    this.S(PEL, 0.32);
    this.S(SPN, 0.05);
    this.S(HED, -0.15);
    this.S(THR, 0.45, 0, 0.06);
    this.S(THL, 0.3, 0, -0.06);
    this.S(KNR, -0.7);
    this.S(KNL, -0.5);
    this.S(FTR, -0.2);
    this.S(FTL, -0.2);
    this.arms(1.0, 0.45, 0.3, 0, this.jetHero ? -1.1 : -0.6);
  }

  private poseSwing(sp: number, vy: number): void {
    const lean = clamp(vy / 12, -1, 1);
    this.S(PEL, -0.15 - 0.35 * clamp(sp / 30, 0, 1));
    this.S(SPN, -0.05);
    this.arm(1, 2.8, 0.2, 0.15);
    this.arm(-1, 0.3, 0.9, 0.45);
    this.S(THR, 0.6 + 0.3 * lean);
    this.S(KNR, -1.1);
    this.S(THL, 0.25 + 0.3 * lean);
    this.S(KNL, -0.55);
    this.S(FTR, -0.4);
    this.S(FTL, -0.4);
  }

  private poseClimb(sp: number, vy: number, adt: number): void {
    const v = Math.max(Math.abs(vy), sp);
    const moving = v > 0.4;
    this.climbPh += adt * (moving ? 1.4 + v * 1.3 : 0.6);
    const m = moving ? 1 : 0.2;
    const s1 = Math.sin(this.climbPh) * m;
    this.S(SPN, -0.1);
    this.arm(1, 2.45 + 0.45 * s1, 0.32, 0.75 - 0.45 * s1);
    this.arm(-1, 2.45 - 0.45 * s1, 0.32, 0.75 + 0.45 * s1);
    this.S(THR, 0.75 - 0.45 * s1, 0, 0.12);
    this.S(KNR, -1.3 + 0.45 * s1);
    this.S(THL, 0.75 + 0.45 * s1, 0, -0.12);
    this.S(KNL, -1.3 - 0.45 * s1);
    this.S(FTR, 0.25);
    this.S(FTL, 0.25);
    this.S(HED, 0.25);
  }

  private poseSeated(): void {
    this.legs(1.45, -1.45, 0.08);
    this.arms(0.95, 0.12, 0.6, 0, 0);
    this.S(SPN, 0.08);
  }

  private poseCrouch(): void {
    const tr = 0.02 * Math.sin(this.t * 40);
    this.S(SPN, -0.5);
    this.S(CHS, -0.12 + tr);
    this.S(NCK, 0.35);
    this.legs(1.45, -2.25, 0.2);
    this.arms(0.4, 0.35, 0.45);
  }

  private poseDead(): void {
    this.S(SPN, -0.45);
    this.S(NCK, -0.25);
    this.S(HED, -0.3);
    this.S(THR, 1.35, 0, 0.05);
    this.S(KNR, -1.45);
    this.S(THL, 0.08, 0, -0.05);
    this.S(KNL, -1.75);
    this.arms(0.15, 0.15, 0.3);
  }

  /** Blend a gesture over the final pose with weight w (u = 0..1 progress). */
  private gesture(g: Gesture, u: number, side: 1 | -1, pitch: number, w: number): void {
    const o = this.out;
    const par = o[PEL * 3] + o[SPN * 3] + o[CHS * 3];
    const aim = Math.PI / 2 + clamp(pitch, -1.2, 1.2) * 0.85 - par;
    const wk = s01((u - 0.08) / 0.2);
    const set = (i: number, x: number, y: number, z: number) => {
      const j = i * 3;
      o[j] += (x - o[j]) * w;
      o[j + 1] += (y - o[j + 1]) * w;
      o[j + 2] += (z - o[j + 2]) * w;
    };
    const add = (i: number, x: number, y = 0, z = 0) => {
      const j = i * 3;
      o[j] += x * w;
      o[j + 1] += y * w;
      o[j + 2] += z * w;
    };
    const arm = (sd: 1 | -1, x: number, z: number, el: number, y = 0, hand = 0) => {
      if (sd > 0) {
        set(SHR, x, y, z);
        set(ELR, el, 0, 0);
        set(HAR, hand, 0, 0);
      } else {
        set(SHL, x, -y, -z);
        set(ELL, el, 0, 0);
        set(HAL, hand, 0, 0);
      }
    };
    const both = (x: number, z: number, el: number, y = 0, hand = 0) => {
      arm(1, x, z, el, y, hand);
      arm(-1, x, z, el, y, hand);
    };
    switch (g) {
      case "punch":
        arm(side, lerp(0.6, aim, wk), lerp(0.25, -0.12, wk), lerp(2.0, 0.08, wk));
        arm((side > 0 ? -1 : 1) as 1 | -1, 0.9, -0.2, 1.9);
        add(CHS, 0, side * lerp(-0.25, 0.45, wk));
        add(SPN, -0.06);
        break;
      case "slash":
        arm(side, lerp(2.3, 1.0, wk), lerp(0.9, -0.7, wk), lerp(0.8, 0.12, wk));
        arm((side > 0 ? -1 : 1) as 1 | -1, -0.3, 0.5, 0.3);
        add(CHS, 0, side * lerp(-0.3, 0.5, wk));
        break;
      case "throw":
        arm(side, lerp(2.7, aim + 0.1, wk), lerp(0.35, -0.1, wk), lerp(1.7, 0.1, wk));
        arm((side > 0 ? -1 : 1) as 1 | -1, aim * 0.6, -0.25, 0.35);
        add(CHS, 0, side * lerp(-0.35, 0.4, wk));
        break;
      case "palm":
      case "palm2": {
        // Hand blast: the arm snaps up onto the crosshair, palm out, fires, and the recoil
        // kicks back through wrist, elbow, shoulder and spine before settling on the aim.
        // Charged (ultimate) blasts first gather the energy at the hip.
        const two = g === "palm2";
        const big = this.castBig;
        const dur = this.castDur;
        const ts = u * dur; // s since the trigger
        const tRel = big ? 0.36 : 0.045; // release
        const aimK = big ? s01((ts - tRel + 0.07) / 0.07) : s01(ts / tRel);
        const tf = ts - tRel;
        const rk = tf > 0 ? Math.exp(-tf * 11) * Math.sin(Math.min(tf * 40, Math.PI * 1.5)) * (big ? 1.5 : 1) : 0;
        const kick = Math.max(0, rk);
        const other = (side > 0 ? -1 : 1) as 1 | -1;
        if (big) {
          // gather: hands cupped together at the firing-side hip, body coiled away
          const gk = s01(ts / 0.14) * (1 - aimK);
          const ax = lerp(0.25, aim + 0.22 * rk, aimK);
          arm(side, lerp(ax, 0.25, gk), lerp(-0.12, 0.28, gk), lerp(0.05 + 0.6 * kick, 1.75, gk), 0, lerp(-0.95 - 0.35 * rk, -0.5, gk));
          arm(other, lerp(two ? aim + 0.22 * rk : 0.55, 0.75, gk), lerp(two ? -0.16 : 0.12, -0.55, gk), lerp(two ? 0.08 + 0.6 * kick : 1.4, 1.65, gk), 0, lerp(two ? -0.95 : 0, -0.5, gk));
          add(CHS, 0, -side * 0.45 * gk + side * 0.25 * aimK * (two ? 0 : 1));
          add(SPN, 0.06 * gk + 0.16 * rk, -side * 0.15 * gk);
          add(HED, 0.04 * rk);
          this.addP.y -= 0.06 * gk * w;
        } else {
          // wind-up from a cocked hand (elbow bent, palm by the shoulder) to full extension
          const ax = lerp(1.05, aim, aimK) + 0.16 * rk;
          const el = lerp(1.35, 0.05, aimK) + 0.45 * kick;
          const hd = lerp(-0.45, -0.95, aimK) - 0.4 * rk;
          arm(side, ax, -0.12, el, 0, hd);
          if (two) {
            arm(other, ax, -0.12, el, 0, hd);
            add(SPN, -0.04 + 0.13 * rk);
          } else if (this.castCont) {
            // the previous hand drops back to a guard as this one comes up
            arm(other, lerp(aim, 0.6, aimK), lerp(-0.12, 0.14, aimK), lerp(0.05, 1.4, aimK), 0, lerp(-0.95, -0.2, aimK));
          } else {
            arm(other, 0.6, 0.14, 1.4, 0, -0.2);
          }
          if (!two) add(CHS, 0, side * (0.3 * aimK - 0.17 * rk));
          add(SPN, 0.07 * rk);
          add(HED, 0.04 * rk);
          // shoulder girdle punches forward with the release, then recoils
          add(side > 0 ? SHR : SHL, 0, 0, -side * 0.06 * rk);
        }
        break;
      }
      case "lasers": {
        // both arms locked forward along the aim, wrists straight, a slow sweep
        const sweep = 0.12 * Math.sin(u * Math.PI * 2);
        both(aim, -0.07, 0.03, 0, 0.08);
        add(CHS, 0, sweep);
        add(SPN, -0.04);
        break;
      }
      case "missiles": {
        // squared shoulders, chest out while the pods fire
        const k = s01(u / 0.25);
        both(lerp(0.2, 0.32, k), lerp(0.3, 0.42, k), lerp(0.3, 0.55, k), 0, -0.3);
        add(CHS, 0.08 * k);
        add(HED, -0.06 * k);
        break;
      }
      case "bow": {
        const draw = s01(u / 0.3);
        arm(-1, aim, -0.02, 0.02, -0.35, 0);
        arm(1, clamp(pitch, -1, 1) * 0.8, 1.45, lerp(1.2, 2.35, draw), -0.45);
        add(CHS, 0, -0.35);
        break;
      }
      case "raise":
        arm(side, 2.9, 0.2, 0.15);
        arm((side > 0 ? -1 : 1) as 1 | -1, 0.6, -0.1, 0.5);
        add(SPN, 0.1);
        add(HED, 0.3);
        break;
      case "slam": {
        const k = s01((u - 0.4) / 0.15);
        both(lerp(2.7, 0.5, k), lerp(0.35, 0.45, k), lerp(0.3, 0.2, k));
        add(SPN, lerp(0.15, -0.35, k));
        this.addP.y -= 0.1 * k * w;
        break;
      }
      case "flex":
        both(0.5, 0.45, 1.6);
        add(CHS, -0.12);
        add(SPN, -0.1);
        add(HED, -0.15);
        this.addP.y -= 0.05 * w;
        break;
      case "roar":
        both(-0.2, 1.1, 0.6);
        add(CHS, 0.25);
        add(HED, 0.35);
        add(SPN, 0.1);
        break;
      case "heal":
        both(0.5, 1.15, 0.25, 0, -0.4);
        add(CHS, 0.12);
        add(HED, 0.25);
        break;
      case "lunge":
        both(-0.7, 0.25, 0.25);
        add(SPN, -0.35);
        break;
      case "grapple":
        arm(side, aim + 0.3, -0.05, 0.05, 0, -0.4);
        add(CHS, 0, side * 0.25);
        break;
      case "burst": {
        const k = s01((u - 0.3) / 0.15);
        both(lerp(0.6, 0.3, k), lerp(0.3, 1.5, k), lerp(1.8, 0.1, k));
        add(SPN, lerp(-0.3, 0.05, k));
        add(CHS, lerp(0, 0.2, k));
        this.addP.y -= 0.1 * (1 - k) * w;
        break;
      }
      case "beam":
        both(-0.35, 0.55, 0.15, 0, -0.6);
        add(CHS, 0.22);
        add(SPN, 0.08);
        add(HED, 0.1);
        break;
      case "clap": {
        const k = s01((u - 0.25) / 0.15);
        both(lerp(1.3, aim, k), lerp(1.25, -0.28, k), lerp(0.2, 0.02, k));
        add(SPN, -0.12 * k);
        break;
      }
    }
  }

  // ------------------------------------------------------------ statuses
  private status(dt: number, s: HeroAnimState, f: number): void {
    const t = this.t;
    const alive = s.alive;
    const frozen = alive && (f & FLAG.FREEZE) !== 0;
    const burn = alive && (f & FLAG.BURN) !== 0;
    const prot = alive && (f & FLAG.PROTECT) !== 0;
    const e = this.tmpE.setRGB(0, 0, 0);
    if (burn) {
      const fl = 0.72 + 0.18 * Math.sin(t * 23) + 0.1 * Math.sin(t * 41 + 2);
      e.r += 0.6 * fl;
      e.g += 0.2 * fl;
      e.b += 0.01 * fl;
    }
    if (prot) {
      const p = 0.12 + 0.1 * (0.5 + 0.5 * Math.sin(t * 5));
      e.r += p;
      e.g += p;
      e.b += p;
    }
    if (frozen) {
      e.r += 0.04;
      e.g += 0.12;
      e.b += 0.22;
    }
    for (const k of ["suit", "metal", "clear"] as const) {
      const m = this.mats[k];
      if (!m) continue;
      const bc = this.baseColor[k] ?? WHITE;
      m.color.copy(bc);
      if (frozen) m.color.multiply(ICE_TINT);
      m.emissive.copy(this.baseEmissive[k] ?? BLACK).add(e);
    }
    const ramp = (f & FLAG.RAMPAGE) !== 0;
    const over = (f & FLAG.OVERCLOCK) !== 0;
    for (const g of this.glowMats) {
      let k = 1;
      if (ramp) k *= 1.9;
      if (over) k *= 1.3 + 0.5 * Math.sin(t * 12);
      if (this.style.flicker === "fire") k *= 0.82 + 0.12 * Math.sin(t * 17) + 0.08 * Math.sin(t * 29 + 1);
      else if (this.style.flicker === "electric" && Math.random() < 0.07) k *= 1.7;
      if (frozen) k *= 0.6;
      if (this.gadgets) {
        if (g.key === "glow2") k *= 1 + 5 * this.powAmt;
        else k *= 1 + 1.4 * this.beamAmt + 0.35 * this.boostAmt;
      }
      g.m.emissiveIntensity = g.ei * k;
    }

    // visibility: cloak shimmer + death fade
    this.cloakAmt = damp(this.cloakAmt, alive && f & FLAG.CLOAK ? 1 : 0, 6, dt);
    let vis = 1 - this.cloakAmt * (0.86 + 0.05 * Math.sin(t * 9) + 0.03 * Math.sin(t * 23));
    if (!alive) vis *= 1 - s01((this.deadT - 0.3) / 0.45);
    this.applyVis(vis);

    // lazily created status attachments
    const stun = alive && (f & FLAG.STUN) !== 0;
    if (stun && !this.stunFx) this.makeStun();
    if (this.stunFx) {
      this.stunFx.visible = stun;
      if (stun) this.stunFx.rotation.y += dt * 5;
    }
    const shield = alive && (f & FLAG.SHIELD) !== 0;
    if (shield && !this.shieldFx) this.makeShield();
    if (this.shieldFx) {
      this.shieldFx.visible = shield && vis > 0.05;
      if (shield) {
        this.shieldFx.rotation.y += dt * 0.5;
        const m = this.shieldFx.material as THREE.ShaderMaterial;
        m.uniforms.opacity.value = (0.85 + 0.15 * Math.sin(t * 4)) * Math.min(1, vis * 2);
        m.uniforms.time.value = t;
      }
    }
    if (frozen && !this.iceFx) this.makeIce();
    if (this.iceFx) this.iceFx.visible = frozen;
    if (prot && !this.hullFx) this.makeHull();
    if (this.hullFx) {
      this.hullFx.visible = prot && vis > 0.3;
      if (prot) (this.hullFx.material as THREE.MeshBasicMaterial).opacity = 0.18 + 0.16 * (0.5 + 0.5 * Math.sin(t * 5));
    }
  }

  private applyVis(vis: number): void {
    const changed = Math.abs(vis - this.lastVis) > 1e-4;
    this.lastVis = vis;
    for (const fd of this.fades) {
      const base = (fd.m.userData.fxOpacity as number | undefined) ?? fd.base;
      fd.m.opacity = base * vis;
      const needT = fd.tr || vis < 0.999;
      if (fd.m.transparent !== needT) {
        fd.m.transparent = needT;
        fd.m.needsUpdate = true;
      }
    }
    if (!changed) return;
    this.scaler.visible = vis > 0.01;
    for (const k of ["suit", "metal", "clear"] as const) {
      const m = this.rig.meshes[k];
      if (m) m.castShadow = vis > 0.6;
    }
  }

  private makeStun(): void {
    const head = this.B[HED] as THREE.Bone;
    const g = statusStars();
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 1.9, 0.6), toneMapped: true });
    this.extraMats.push(m);
    const o = new THREE.Mesh(g, m);
    o.position.set(0, 0.34 * this.J.P.head, 0);
    o.scale.setScalar(Math.max(0.8, this.J.P.head));
    head.add(o);
    this.stunFx = o;
  }

  private makeShield(): void {
    const top = this.tpl.rig.top;
    const g = sharedSphere();
    const m = shieldMaterial(new THREE.Color(0.6, 1.25, 1.5));
    this.extraMats.push(m);
    const o = new THREE.Mesh(g, m);
    const pel = this.B[PEL] as THREE.Bone;
    o.position.set(0, top * 0.5 - this.pelvisRest.y, 0);
    o.scale.setScalar(Math.max(top * 0.6, this.J.P.sh * 2.6));
    o.renderOrder = 3;
    pel.add(o);
    this.shieldFx = o;
  }

  private makeIce(): void {
    const top = this.tpl.rig.top;
    const m = new THREE.MeshStandardMaterial({
      color: "#c9efff",
      transparent: true,
      opacity: 0.42,
      roughness: 0.08,
      metalness: 0.1,
      emissive: "#2a7fb0",
      emissiveIntensity: 0.55,
      flatShading: true,
      depthWrite: false,
    });
    this.extraMats.push(m);
    const o = new THREE.Mesh(iceGeo(), m);
    const pel = this.B[PEL] as THREE.Bone;
    o.position.set(0, top * 0.48 - this.pelvisRest.y, 0);
    const w = Math.max(0.3, this.J.P.sh * 1.75);
    o.scale.set(w, top * 0.56, w * 0.9);
    o.renderOrder = 3;
    pel.add(o);
    this.iceFx = o;
  }

  private makeHull(): void {
    const g = hullOf(this.tpl);
    const m = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.6, 1.6, 1.7),
      side: THREE.BackSide,
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.extraMats.push(m);
    const sm = new THREE.SkinnedMesh(g, m);
    const top = this.tpl.rig.top;
    sm.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, top * 0.5, 0), top);
    this.scaler.add(sm);
    sm.bind(this.rig.skeleton, new THREE.Matrix4());
    sm.renderOrder = 1;
    this.hullFx = sm;
  }
}

let _sphere: THREE.BufferGeometry | null = null;
function sharedSphere(): THREE.BufferGeometry {
  if (!_sphere) _sphere = new THREE.SphereGeometry(1, 28, 18);
  return _sphere;
}

let _ice: THREE.BufferGeometry | null = null;
function iceGeo(): THREE.BufferGeometry {
  if (!_ice) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      // position hash so the duplicated corners of the flat faces move together
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
      const k = 0.88 + (h - Math.floor(h)) * 0.24;
      pos.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    _ice = g;
  }
  return _ice;
}
