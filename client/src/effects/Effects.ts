// Visual effects: a pooled GPU particle system, projectile visuals (driven by
// the synced projectile state), hitscan / lightning beams, explosions with
// flash lights, lingering ability zones, swing lines and channelled beams.
import * as THREE from "three";
import { HEROES, getWorld, isHeroId, type HeroId, type Slot } from "@st/shared";
import type { SoundName } from "../systems/audio";

// ---------------------------------------------------------------------------
// Style table
// ---------------------------------------------------------------------------
export type ProjShape = "orb" | "bolt" | "arrow" | "missile" | "shard" | "fire" | "dagger" | "silk" | "blade" | "crystal" | "mbullet" | "rocket";
export interface FxStyle {
  color: number;
  core: number;
  shape: ProjShape;
  size: number;
  trail: number; // particles per second
  castSound: SoundName;
  impactSound: SoundName;
  lightning?: boolean;
}

function hex(s: string) {
  return new THREE.Color(s).getHex();
}

const BASE: Record<string, Partial<FxStyle>> = {
  "aegis:primary": { shape: "bolt", castSound: "blast", impactSound: "hit" },
  "aegis:secondary": { shape: "missile", castSound: "missile", impactSound: "explosion", trail: 60 },
  "aegis:skill": { castSound: "whoosh" },
  "aegis:ultimate": { castSound: "beam" },
  "aegis:power": { color: 0xff3a48, core: 0xffe6e8, castSound: "laser", impactSound: "hit" },
  "car:boom": { color: 0xff8a2a, core: 0xfff0b0, castSound: "bigboom", impactSound: "bigboom" },
  "goliath:primary": { castSound: "punch", impactSound: "punch" },
  "goliath:secondary": { castSound: "stomp", impactSound: "punch" },
  "goliath:skill": { castSound: "roar", impactSound: "bigboom" },
  "goliath:ultimate": { castSound: "roar" },
  "weaver:primary": { castSound: "slash", impactSound: "punch" },
  "weaver:secondary": { shape: "silk", castSound: "web", impactSound: "web" },
  "weaver:skill": { castSound: "web" },
  "weaver:ultimate": { castSound: "web", impactSound: "explosion" },
  "volt:primary": { castSound: "zap", impactSound: "zap", lightning: true },
  "volt:secondary": { castSound: "zap", impactSound: "zap", lightning: true },
  "volt:skill": { castSound: "blink" },
  "volt:ultimate": { castSound: "zap", impactSound: "zap", lightning: true },
  "frostbite:primary": { shape: "shard", castSound: "ice", impactSound: "ice" },
  "frostbite:secondary": { castSound: "ice", impactSound: "ice" },
  "frostbite:skill": { castSound: "whoosh" },
  "frostbite:ultimate": { shape: "crystal", size: 2.2, castSound: "ice", impactSound: "bigboom", trail: 80 },
  "blaze:primary": { shape: "fire", castSound: "fire", impactSound: "explosion", trail: 70 },
  "blaze:secondary": { castSound: "fire", impactSound: "fire" },
  "blaze:skill": { castSound: "fire" },
  "blaze:ultimate": { castSound: "bigboom", impactSound: "bigboom" },
  "phantom:primary": { shape: "dagger", castSound: "slash", impactSound: "hit" },
  "phantom:secondary": { castSound: "slash", impactSound: "punch" },
  "phantom:skill": { castSound: "blink" },
  "phantom:ultimate": { castSound: "blink" },
  "tempest:primary": { shape: "blade", castSound: "wind", impactSound: "hit" },
  "tempest:secondary": { castSound: "wind", impactSound: "wind" },
  "tempest:skill": { castSound: "wind" },
  "tempest:ultimate": { castSound: "wind", impactSound: "wind" },
  "blur:primary": { castSound: "punch", impactSound: "hit" },
  "blur:secondary": { castSound: "punch", impactSound: "punch" },
  "blur:skill": { castSound: "whoosh", impactSound: "punch" },
  "blur:ultimate": { castSound: "ult" },
  "ranger:primary": { shape: "arrow", castSound: "arrow", impactSound: "hit" },
  "ranger:secondary": { shape: "arrow", castSound: "arrow", impactSound: "hit" },
  "ranger:skill": { castSound: "web" },
  "ranger:ultimate": { castSound: "arrow", impactSound: "explosion" },
  "nullfield:primary": { shape: "orb", size: 1.2, castSound: "gravity", impactSound: "explosion" },
  "nullfield:secondary": { castSound: "gravity", impactSound: "gravity" },
  "nullfield:skill": { castSound: "whoosh" },
  "nullfield:ultimate": { castSound: "gravity", impactSound: "bigboom" },
  "shard:primary": { shape: "crystal", castSound: "ice", impactSound: "hit" },
  "shard:secondary": { castSound: "shield" },
  "shard:skill": { castSound: "whoosh", impactSound: "punch" },
  "shard:ultimate": { shape: "crystal", castSound: "ice", impactSound: "hit" },
  "solara:primary": { castSound: "beam", impactSound: "hit" },
  "solara:secondary": { castSound: "heal" },
  "solara:skill": { castSound: "explosion", impactSound: "hit" },
  "solara:ultimate": { castSound: "heal", impactSound: "bigboom" },
  "m:drone": { shape: "mbullet", color: 0xff4433, core: 0xffd0c0, castSound: "blast", impactSound: "hit", size: 0.8 },
  "m:trooper": { shape: "mbullet", color: 0xffa020, core: 0xfff0c0, castSound: "blast", impactSound: "hit", size: 0.8 },
  "m:brute": { color: 0xff6a2a, core: 0xffffff, castSound: "punch", impactSound: "punch" },
  "m:warden": { shape: "rocket", color: 0xff3020, core: 0xffe0a0, castSound: "missile", impactSound: "explosion", trail: 60, size: 1.3 },
  "m:warden:stomp": { color: 0xff5030, core: 0xffffff, castSound: "stomp", impactSound: "bigboom" },
};

const styleCache = new Map<string, FxStyle>();
export function fxStyle(key: string): FxStyle {
  let s = styleCache.get(key);
  if (s) return s;
  const base = BASE[key] ?? BASE[key.split(":").slice(0, 2).join(":")] ?? {};
  const heroId = key.split(":")[0];
  let color = 0xffffff;
  let core = 0xffffff;
  if (isHeroId(heroId)) {
    color = hex(HEROES[heroId as HeroId].glow);
    core = hex(HEROES[heroId as HeroId].accent);
    core = new THREE.Color(core).lerp(new THREE.Color(0xffffff), 0.6).getHex();
  }
  if (key.startsWith("m:")) {
    color = 0xff3b2b;
    core = 0xffd8c8;
  }
  s = { color, core, shape: "orb", size: 1, trail: 30, castSound: "blast", impactSound: "hit", ...base } as FxStyle;
  styleCache.set(key, s);
  return s;
}

// ---------------------------------------------------------------------------
// Particles
// ---------------------------------------------------------------------------
const MAX_PARTICLES = 4000;

class Particles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  private alpha: Float32Array;
  private next = 0;
  private geo: THREE.BufferGeometry;
  budget: number;

  constructor(budget: number) {
    this.budget = Math.min(MAX_PARTICLES, budget);
    const n = MAX_PARTICLES;
    this.pos = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.col = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.grav = new Float32Array(n);
    this.drag = new Float32Array(n);
    this.alpha = new Float32Array(n);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("color", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("size", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("alpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      uniforms: { uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute float alpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uScale;
        void main() {
          vColor = color;
          vAlpha = alpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / max(0.5, -mv.z);
          gl_Position = projectionMatrix * mv;
          if (alpha <= 0.0) gl_PointSize = 0.0;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d);
          float a = smoothstep(0.5, 0.0, r);
          a = a * a;
          gl_FragColor = vec4(vColor * (1.0 + a * 1.5), a * vAlpha);
        }`,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  setScale(h: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.6;
  }

  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: THREE.Color, size: number, life: number, gravity = 0, drag = 1.5) {
    const i = this.next;
    this.next = (this.next + 1) % this.budget;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.col[i * 3] = color.r;
    this.col[i * 3 + 1] = color.g;
    this.col[i * 3 + 2] = color.b;
    this.size[i] = size;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.grav[i] = gravity;
    this.drag[i] = drag;
    this.alpha[i] = 1;
  }

  update(dt: number) {
    const n = this.budget;
    for (let i = 0; i < n; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) this.alpha[i] = 0;
        continue;
      }
      this.life[i] -= dt;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i * 3] *= k;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt;
      this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const f = Math.max(0, this.life[i] / this.maxLife[i]);
      this.alpha[i] = f < 0.3 ? f / 0.3 : 1;
    }
    for (const name of ["position", "color", "size", "alpha"]) (this.geo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

// ---------------------------------------------------------------------------
// Mist: soft, normal-blended condensation puffs (vapor cones, sonic wisps).
// Unlike the additive sparks these read as real white cloud, not glow.
// ---------------------------------------------------------------------------
const MAX_MIST = 600;

class Mist {
  readonly points: THREE.Points;
  private pos = new Float32Array(MAX_MIST * 3);
  private vel = new Float32Array(MAX_MIST * 3);
  private size = new Float32Array(MAX_MIST);
  private size0 = new Float32Array(MAX_MIST);
  private grow = new Float32Array(MAX_MIST);
  private life = new Float32Array(MAX_MIST);
  private maxLife = new Float32Array(MAX_MIST);
  private alpha = new Float32Array(MAX_MIST);
  private peak = new Float32Array(MAX_MIST);
  private drag = new Float32Array(MAX_MIST);
  private seed = new Float32Array(MAX_MIST);
  private col = new Float32Array(MAX_MIST * 3).fill(1);
  private next = 0;
  private live = 0;
  private geo = new THREE.BufferGeometry();
  budget: number;

  constructor(budget: number) {
    this.budget = Math.min(MAX_MIST, budget);
    for (let i = 0; i < MAX_MIST; i++) this.seed[i] = Math.random() * 100;
    this.geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("size", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("alpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("seed", new THREE.BufferAttribute(this.seed, 1));
    this.geo.setAttribute("tint", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute float alpha;
        attribute float seed;
        attribute vec3 tint;
        varying float vAlpha;
        varying float vSeed;
        varying vec3 vTint;
        uniform float uScale;
        void main() {
          vAlpha = alpha;
          vTint = tint;
          vSeed = seed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = alpha <= 0.0 ? 0.0 : size * uScale / max(0.5, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying float vSeed;
        varying vec3 vTint;
        float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n2(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = length(d) * 2.0;
          if (r > 1.0) discard;
          vec2 q = gl_PointCoord * 3.0 + vSeed;
          float cl = n2(q) * 0.55 + n2(q * 2.1) * 0.3 + n2(q * 4.3) * 0.15;
          // very soft edge so neighbouring puffs merge into one cloud
          float a = pow(clamp(1.0 - r, 0.0, 1.0), 1.6) * (0.6 + 0.55 * cl);
          a *= smoothstep(0.0, 0.35, 1.0 - r + (cl - 0.5) * 0.5);
          // sun from above: lit tops, slightly blue-grey undersides
          vec3 col = vTint * mix(vec3(0.76, 0.8, 0.86), vec3(1.0, 1.0, 0.98), clamp(1.0 - gl_PointCoord.y + cl * 0.3, 0.0, 1.0));
          gl_FragColor = vec4(col, a * vAlpha);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 9;
  }

  setScale(h: number) {
    (this.points.material as THREE.ShaderMaterial).uniforms.uScale.value = h * 0.6;
  }

  /** One puff: size grows by `grow`, opacity peaks at `peak` then dissolves. */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, peak = 0.7, grow = 2.2, drag = 2.5, tint?: THREE.Color) {
    const i = this.next;
    this.next = (this.next + 1) % this.budget;
    const o = i * 3;
    this.col[o] = tint ? tint.r : 1;
    this.col[o + 1] = tint ? tint.g : 1;
    this.col[o + 2] = tint ? tint.b : 1;
    (this.geo.getAttribute("tint") as THREE.BufferAttribute).needsUpdate = true;
    this.pos[o] = x;
    this.pos[o + 1] = y;
    this.pos[o + 2] = z;
    this.vel[o] = vx;
    this.vel[o + 1] = vy;
    this.vel[o + 2] = vz;
    this.size0[i] = size;
    this.size[i] = size;
    this.grow[i] = grow;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.peak[i] = peak;
    this.drag[i] = drag;
    this.alpha[i] = 0.001;
    this.live = Math.max(this.live, 1);
  }

  update(dt: number) {
    if (this.live === 0) return;
    let live = 0;
    for (let i = 0; i < this.budget; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) this.alpha[i] = 0;
        continue;
      }
      live++;
      this.life[i] -= dt;
      const o = i * 3;
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[o] *= k;
      this.vel[o + 1] = this.vel[o + 1] * k + 0.4 * dt;
      this.vel[o + 2] *= k;
      this.pos[o] += this.vel[o] * dt;
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt;
      const f = 1 - Math.max(0, this.life[i] / this.maxLife[i]);
      this.size[i] = this.size0[i] * (1 + (this.grow[i] - 1) * (1 - Math.pow(1 - f, 2)));
      // condense fast, evaporate slowly
      this.alpha[i] = this.peak[i] * Math.min(1, f / 0.08) * Math.pow(1 - f, 1.6);
    }
    this.live = live;
    for (const name of ["position", "size", "alpha"]) (this.geo.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
  }
}

// ---------------------------------------------------------------------------
// Debris: instanced tumbling chunks with gravity and a ground bounce
// ---------------------------------------------------------------------------
class Debris {
  readonly mesh: THREE.InstancedMesh;
  private n: number;
  private next = 0;
  private data: Float32Array; // x y z vx vy vz rx ry rz wx wy wz life size
  private static S = 14;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private c = new THREE.Color();
  ground: (x: number, z: number) => number = () => 0;
  constructor(n: number) {
    this.n = n;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.05 });
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.data = new Float32Array(n * Debris.S);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) {
      this.mesh.setMatrixAt(i, zero);
      this.mesh.setColorAt(i, this.c.setHex(0x888888));
    }
    this.mesh.count = n;
  }
  spawn(x: number, y: number, z: number, nx: number, ny: number, nz: number, count: number, speed: number, color: number) {
    const d = this.data;
    for (let k = 0; k < count; k++) {
      const i = this.next;
      this.next = (this.next + 1) % this.n;
      const o = i * Debris.S;
      const sp = speed * (0.3 + Math.random() * 0.8);
      d[o] = x;
      d[o + 1] = y;
      d[o + 2] = z;
      d[o + 3] = (nx + (Math.random() - 0.5) * 1.4) * sp;
      d[o + 4] = (ny + Math.random() * 0.9) * sp;
      d[o + 5] = (nz + (Math.random() - 0.5) * 1.4) * sp;
      d[o + 6] = Math.random() * 6;
      d[o + 7] = Math.random() * 6;
      d[o + 8] = Math.random() * 6;
      d[o + 9] = (Math.random() - 0.5) * 14;
      d[o + 10] = (Math.random() - 0.5) * 14;
      d[o + 11] = (Math.random() - 0.5) * 14;
      d[o + 12] = 2.5 + Math.random() * 2;
      d[o + 13] = 0.2 + Math.random() * Math.random() * 1.3;
      this.c.setHex(color).multiplyScalar(0.65 + Math.random() * 0.5);
      this.mesh.setColorAt(i, this.c);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  update(dt: number) {
    const d = this.data;
    let any = false;
    for (let i = 0; i < this.n; i++) {
      const o = i * Debris.S;
      if (d[o + 12] <= 0) continue;
      any = true;
      d[o + 12] -= dt;
      d[o + 4] -= 26 * dt;
      d[o] += d[o + 3] * dt;
      d[o + 1] += d[o + 4] * dt;
      d[o + 2] += d[o + 5] * dt;
      d[o + 6] += d[o + 9] * dt;
      d[o + 7] += d[o + 10] * dt;
      d[o + 8] += d[o + 11] * dt;
      const gy = this.ground(d[o], d[o + 2]) + d[o + 13] * 0.35;
      if (d[o + 1] < gy) {
        d[o + 1] = gy;
        if (d[o + 4] < 0) d[o + 4] *= -0.28;
        d[o + 3] *= 0.55;
        d[o + 5] *= 0.55;
        d[o + 9] *= 0.5;
        d[o + 10] *= 0.5;
        d[o + 11] *= 0.5;
      }
      const life = d[o + 12];
      const s = d[o + 13] * Math.min(1, life * 2);
      if (life <= 0) this.m4.makeScale(0, 0, 0);
      else {
        this.e.set(d[o + 6], d[o + 7], d[o + 8]);
        this.q.setFromEuler(this.e);
        this.m4.compose(this.v.set(d[o], d[o + 1], d[o + 2]), this.q, this.sc.set(s, s * 0.7, s * 1.2));
      }
      this.mesh.setMatrixAt(i, this.m4);
    }
    if (any) this.mesh.instanceMatrix.needsUpdate = true;
  }
  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.removeFromParent();
  }
}

// ---------------------------------------------------------------------------
// Shared geometry / materials
// ---------------------------------------------------------------------------
const GEO = {
  sphere: new THREE.SphereGeometry(1, 14, 10),
  lowSphere: new THREE.IcosahedronGeometry(1, 1),
  cone: new THREE.ConeGeometry(1, 1, 8, 1, false).rotateX(-Math.PI / 2),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).rotateX(Math.PI / 2),
  box: new THREE.BoxGeometry(1, 1, 1),
  octa: new THREE.OctahedronGeometry(1, 0),
  ring: new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2),
  disc: new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2),
  column: new THREE.CylinderGeometry(1, 1, 1, 32, 1, true),
};

function glowMat(color: number, opacity = 1) {
  return new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
}

// ---------------------------------------------------------------------------
// Lasers / channelled beams
//
// Each beam is a camera-facing ribbon (so it has the same thickness from any
// angle, including from behind the hero looking down it) with a white-hot core,
// a coloured sheath and energy ripples travelling along it. The segment is
// clipped against the world so it never passes through walls. At the muzzle a
// flare; at the hit point a blinding hot spot, sparks, smoke wisps, heat haze
// and a molten scorch mark that cools down and fades.
// ---------------------------------------------------------------------------
let glowTex: THREE.Texture | null = null;
function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const n = 128;
  const cv = document.createElement("canvas");
  cv.width = cv.height = n;
  const cx = cv.getContext("2d")!;
  const g = cx.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.12, "rgba(255,255,255,0.85)");
  g.addColorStop(0.3, "rgba(255,255,255,0.28)");
  g.addColorStop(0.6, "rgba(255,255,255,0.07)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  cx.fillStyle = g;
  cx.fillRect(0, 0, n, n);
  // thin horizontal lens streak
  const s = cx.createLinearGradient(0, 0, n, 0);
  s.addColorStop(0, "rgba(255,255,255,0)");
  s.addColorStop(0.5, "rgba(255,255,255,0.55)");
  s.addColorStop(1, "rgba(255,255,255,0)");
  cx.fillStyle = s;
  cx.fillRect(0, n / 2 - 1, n, 2);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

let beamGeo: THREE.BufferGeometry | null = null;
/** Ribbon strip: aT along the beam (0..1), aU across (-1..1). */
function beamGeometry(): THREE.BufferGeometry {
  if (beamGeo) return beamGeo;
  const seg = 48;
  const pos = new Float32Array((seg + 1) * 2 * 3);
  const t = new Float32Array((seg + 1) * 2);
  const u = new Float32Array((seg + 1) * 2);
  const idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    t[i * 2] = t[i * 2 + 1] = i / seg;
    u[i * 2] = -1;
    u[i * 2 + 1] = 1;
    if (i < seg) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aT", new THREE.BufferAttribute(t, 1));
  g.setAttribute("aU", new THREE.BufferAttribute(u, 1));
  g.setIndex(idx);
  beamGeo = g;
  return g;
}

function beamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uA: { value: new THREE.Vector3() },
      uB: { value: new THREE.Vector3() },
      uWidth: { value: 0.3 },
      uColor: { value: new THREE.Color() },
      uCore: { value: new THREE.Color() },
      uTime: { value: 0 },
      uGrow: { value: 1 },
      uAmt: { value: 1 },
      uLen: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute float aT;
      attribute float aU;
      uniform vec3 uA;
      uniform vec3 uB;
      uniform float uWidth;
      uniform float uGrow;
      uniform float uTime;
      uniform float uLen;
      varying float vT;
      varying float vU;
      void main() {
        float t = aT * uGrow;
        vec3 p = mix(uA, uB, t);
        vec3 d = normalize(uB - uA + vec3(1e-5));
        vec3 v = normalize(cameraPosition - p);
        vec3 side = cross(d, v);
        float sl = length(side);
        side = sl > 1e-4 ? side / sl : normalize(cross(d, vec3(0.0, 1.0, 0.001)));
        // a little width breathing along the beam (energy surging through)
        float surge = 1.0 + 0.12 * sin(aT * uLen * 1.7 - uTime * 55.0);
        // slightly wider at the muzzle, where the beam has not yet collimated
        float w = uWidth * surge * (1.0 + 0.6 * exp(-aT * uLen * 1.5));
        p += side * aU * w;
        vT = t;
        vU = aU;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uCore;
      uniform float uTime;
      uniform float uAmt;
      uniform float uLen;
      varying float vT;
      varying float vU;
      float h1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
      float n1(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i), h1(i + 1.0), f); }
      void main() {
        float u2 = vU * vU;
        float x = vT * uLen;
        // travelling energy ripples and fine turbulence
        float ripple = 0.75 + 0.25 * sin(x * 2.3 - uTime * 70.0) * sin(x * 0.7 - uTime * 23.0);
        float turb = 0.8 + 0.2 * n1(x * 3.0 - uTime * 90.0);
        float core = exp(-u2 * 90.0);
        float sheath = exp(-u2 * 6.0) * ripple * turb;
        float haze = exp(-u2 * 2.0) * 0.18;
        float flick = 0.92 + 0.08 * h1(floor(uTime * 60.0));
        // saturated coloured sheath around a thin white-hot filament
        vec3 sat = uColor * uColor * 1.6 + uColor * 0.2;
        vec3 col = mix(uCore, vec3(1.0), 0.5) * core * 1.8 + sat * (sheath * 1.6 + haze);
        // fade the very ends softly
        float ends = smoothstep(0.0, 0.012, vT) * smoothstep(1.0, 0.985, vT);
        gl_FragColor = vec4(col * uAmt * flick * mix(1.0, ends, 0.6), 1.0);
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
}

const MAX_SCORCH = 96;
class Scorches {
  readonly mesh: THREE.InstancedMesh;
  private born: THREE.InstancedBufferAttribute;
  private next = 0;
  private mat: THREE.ShaderMaterial;
  constructor() {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.born = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SCORCH).fill(-1e4), 1);
    this.born.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aBorn", this.born);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uHot: { value: new THREE.Color(1, 0.45, 0.12) } },
      vertexShader: /* glsl */ `
        attribute float aBorn;
        varying vec2 vUv;
        varying float vAge;
        varying float vSeed;
        uniform float uTime;
        void main() {
          vUv = uv;
          vAge = uTime - aBorn;
          vSeed = aBorn * 7.13;
          gl_Position = projectionMatrix * viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uHot;
        varying vec2 vUv;
        varying float vAge;
        varying float vSeed;
        float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n2(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        void main() {
          if (vAge < 0.0 || vAge > 9.0) discard;
          vec2 d = vUv - 0.5;
          float r = length(d) * 2.0;
          float n = n2(d * 9.0 + vSeed) * 0.6 + n2(d * 21.0 + vSeed) * 0.4;
          float rr = r + (n - 0.5) * 0.35;
          if (rr > 1.0) discard;
          // molten centre cooling from white-yellow through orange to a dull red, then black
          float heat = exp(-vAge * 1.6) * smoothstep(0.55, 0.0, rr);
          vec3 hot = mix(uHot, vec3(1.0, 0.92, 0.7), clamp(heat * 1.4 - 0.3, 0.0, 1.0));
          float soot = smoothstep(1.0, 0.25, rr) * (0.55 + 0.45 * n);
          float fade = 1.0 - smoothstep(6.0, 9.0, vAge);
          vec3 col = mix(vec3(0.03, 0.025, 0.02), hot * 4.0, clamp(heat * 1.8, 0.0, 1.0));
          float a = max(soot * 0.78 * fade, clamp(heat * 2.0, 0.0, 1.0));
          gl_FragColor = vec4(col, a);
        }`,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, MAX_SCORCH);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SCORCH; i++) this.mesh.setMatrixAt(i, zero);
  }

  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number, time: number) {
    const i = this.next;
    this.next = (this.next + 1) % MAX_SCORCH;
    _sn.set(nx, ny, nz).normalize();
    _sq.setFromUnitVectors(_sz, _sn);
    _sr.setFromAxisAngle(_sz, Math.random() * Math.PI * 2);
    _sq.multiply(_sr);
    _sp.set(x + nx * 0.025, y + ny * 0.025, z + nz * 0.025);
    _ss.set(size, size, 1);
    _sm.compose(_sp, _sq, _ss);
    this.mesh.setMatrixAt(i, _sm);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.born.setX(i, time);
    this.born.needsUpdate = true;
  }

  update(time: number) {
    this.mat.uniforms.uTime.value = time;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
const _sn = new THREE.Vector3();
const _sz = new THREE.Vector3(0, 0, 1);
const _sq = new THREE.Quaternion();
const _sr = new THREE.Quaternion();
const _sp = new THREE.Vector3();
const _ss = new THREE.Vector3();
const _sm = new THREE.Matrix4();

interface Beam {
  ribbon: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  muzzle: THREE.Sprite;
  hot: THREE.Sprite;
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** Surface normal at the hit, when the beam ends on the world. */
  n: THREE.Vector3;
  onSurface: boolean;
  impact: boolean;
  laser: boolean;
  color: THREE.Color;
  core: THREE.Color;
  active: boolean;
  touched: number;
  age: number;
  sparkAcc: number;
  smokeAcc: number;
  lastScorch: THREE.Vector3;
  scorchT: number;
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------
interface ProjVisual {
  group: THREE.Group;
  style: FxStyle;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  trailAcc: number;
  age: number;
}

interface Timed {
  obj: THREE.Object3D;
  t: number;
  life: number;
  update: (f: number, obj: THREE.Object3D, dt: number) => void;
}

interface AreaVisual {
  group: THREE.Group;
  style: FxStyle;
  radius: number;
  key: string;
  x: number;
  y: number;
  z: number;
  emitAcc: number;
  spin: number;
}

const tmpV = new THREE.Vector3();
const _bu = new THREE.Vector3();
const _bv = new THREE.Vector3();
/** Two unit vectors perpendicular to (nx, ny, nz), into _bu / _bv. */
function basis(nx: number, ny: number, nz: number) {
  if (Math.abs(ny) < 0.9) _bu.set(nz, 0, -nx).normalize();
  else _bu.set(1, 0, 0);
  _bv.set(ny * _bu.z - nz * _bu.y, nz * _bu.x - nx * _bu.z, nx * _bu.y - ny * _bu.x).normalize();
}
const tmpC = new THREE.Color();

export class Effects {
  readonly root = new THREE.Group();
  private particles: Particles;
  private projs = new Map<string, ProjVisual>();
  private timed: Timed[] = [];
  private areas = new Map<string, AreaVisual>();
  private lights: { light: THREE.PointLight; t: number; life: number; power: number }[] = [];
  private lines = new Map<string, THREE.Mesh>();
  private beams = new Map<string, Beam>();
  private scorches = new Scorches();
  private clock = 0;
  private debris: Debris;
  private mist: Mist;
  /** Screen-space refraction (shockwaves); set by the game. */
  distort: {
    shock(x: number, y: number, z: number, radius: number, life: number, strength?: number): void;
    addHeat?(x: number, y: number, z: number, r: number, k: number): void;
  } | null = null;
  private ground: (x: number, z: number) => number = () => 0;

  constructor(quality: "low" | "medium" | "high") {
    this.particles = new Particles(quality === "low" ? 1200 : quality === "medium" ? 2500 : 4000);
    this.root.add(this.particles.points);
    this.debris = new Debris(quality === "low" ? 120 : quality === "medium" ? 260 : 420);
    this.root.add(this.debris.mesh);
    this.mist = new Mist(quality === "low" ? 220 : quality === "medium" ? 420 : 600);
    this.root.add(this.mist.points);
    this.root.add(this.scorches.mesh);
    const nLights = quality === "low" ? 0 : 4;
    for (let i = 0; i < nLights; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 30, 2);
      l.visible = false;
      this.root.add(l);
      this.lights.push({ light: l, t: 0, life: 0, power: 0 });
    }
  }

  setViewportHeight(h: number) {
    this.particles.setScale(h);
    this.mist.setScale(h);
  }

  /** Terrain height lookup so debris settles on the ground. */
  setGround(fn: (x: number, z: number) => number) {
    this.debris.ground = fn;
    this.ground = fn;
  }

  // ---- particles ----------------------------------------------------------
  burst(x: number, y: number, z: number, color: number, count: number, speed: number, life = 0.6, size = 0.5, gravity = 0, up = 0) {
    tmpC.setHex(color);
    for (let i = 0; i < count; i++) {
      // random direction on a sphere
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const s = speed * (0.35 + Math.random() * 0.65);
      this.particles.emit(x, y, z, Math.cos(a) * r * s, u * s + up, Math.sin(a) * r * s, tmpC, size * (0.6 + Math.random() * 0.8), life * (0.6 + Math.random() * 0.6), gravity);
    }
  }

  ring(x: number, y: number, z: number, color: number, radius: number, count = 40, life = 0.5) {
    tmpC.setHex(color);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const s = radius / life;
      this.particles.emit(x, y + 0.3, z, Math.cos(a) * s, 0.5, Math.sin(a) * s, tmpC, 0.9, life, 0, 2);
    }
  }

  flash(x: number, y: number, z: number, color: number, power: number, life = 0.25) {
    let best = this.lights[0];
    if (!best) return;
    for (const l of this.lights) if (l.t >= l.life) {
      best = l;
      break;
    }
    best.light.position.set(x, y, z);
    best.light.color.setHex(color);
    best.t = 0;
    best.life = life;
    best.power = power;
    best.light.distance = 12 + power * 3;
    best.light.visible = true;
  }

  private addTimed(obj: THREE.Object3D, life: number, update: Timed["update"]) {
    this.root.add(obj);
    this.timed.push({ obj, t: 0, life, update });
  }

  /** Expanding shock sphere + ring + sparks. */
  explosion(key: string, x: number, y: number, z: number, r: number) {
    const st = fxStyle(key);
    const big = r >= 6;
    const sphere = new THREE.Mesh(GEO.lowSphere, glowMat(st.color, 0.85));
    sphere.position.set(x, y, z);
    this.addTimed(sphere, big ? 0.55 : 0.3, (f, o) => {
      const s = r * (0.3 + 0.9 * Math.sqrt(f));
      o.scale.setScalar(Math.max(0.2, s));
      ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - f) * (1 - f);
    });
    if (big) {
      const ring = new THREE.Mesh(GEO.ring, glowMat(st.core, 0.9));
      ring.position.set(x, y - Math.min(r * 0.4, 2) + 0.2, z);
      this.addTimed(ring, 0.6, (f, o) => {
        o.scale.setScalar(r * (0.2 + 1.1 * f));
        ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - f);
      });
    }
    this.burst(x, y, z, st.color, Math.min(90, 12 + Math.round(r * 6)), 6 + r * 3.5, big ? 0.9 : 0.45, big ? 1.1 : 0.55, 4);
    this.burst(x, y, z, st.core, Math.min(40, 6 + Math.round(r * 2)), 3 + r * 2, 0.5, 0.7, 0);
    if (r > 1.5) this.flash(x, y + 1, z, st.color, Math.min(8, 2 + r * 0.4), big ? 0.45 : 0.25);
  }

  /** Instant hitscan beam (straight or jagged lightning). */
  beam(key: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const st = fxStyle(key);
    const pts: THREE.Vector3[] = [];
    const a = new THREE.Vector3(x0, y0, z0);
    const b = new THREE.Vector3(x1, y1, z1);
    const len = a.distanceTo(b);
    if (st.lightning) {
      const segs = Math.max(3, Math.min(14, Math.round(len / 4)));
      for (let i = 0; i <= segs; i++) {
        const p = a.clone().lerp(b, i / segs);
        if (i > 0 && i < segs) p.add(new THREE.Vector3((Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 1.6));
        pts.push(p);
      }
    } else pts.push(a, b);
    const group = new THREE.Group();
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const l = p0.distanceTo(p1);
      const core = new THREE.Mesh(GEO.cyl, glowMat(st.core, 1));
      core.position.copy(p0).lerp(p1, 0.5);
      core.lookAt(p1);
      core.scale.set(0.06, 0.06, l);
      const glow = new THREE.Mesh(GEO.cyl, glowMat(st.color, 0.6));
      glow.position.copy(core.position);
      glow.quaternion.copy(core.quaternion);
      glow.scale.set(0.22, 0.22, l);
      group.add(core, glow);
    }
    this.addTimed(group, st.lightning ? 0.16 : 0.12, (f, o) => {
      o.traverse((c) => {
        const m = (c as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (m) m.opacity = (1 - f) * (m.color.getHex() === st.core ? 1 : 0.6);
      });
    });
    this.burst(x1, y1, z1, st.color, 8, 6, 0.3, 0.4);
    if (st.lightning) this.flash(x1, y1, z1, st.color, 3, 0.12);
  }

  /** Cone / melee swipe arc in front of a caster. */
  swipe(key: string, x: number, y: number, z: number, yaw: number, radius: number, arcDeg: number) {
    const st = fxStyle(key);
    const geo = new THREE.RingGeometry(radius * 0.25, radius, 24, 1, -arcDeg * 0.5 * THREE.MathUtils.DEG2RAD, arcDeg * THREE.MathUtils.DEG2RAD);
    geo.rotateX(-Math.PI / 2);
    geo.rotateY(Math.PI / 2);
    const m = new THREE.Mesh(geo, glowMat(st.color, 0.7));
    m.material.side = THREE.DoubleSide;
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    this.addTimed(m, 0.22, (f, o) => {
      o.scale.setScalar(0.6 + 0.5 * f);
      ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - f);
      if (f >= 0.99) geo.dispose();
    });
  }

  blinkTrail(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number) {
    tmpC.setHex(color);
    const n = 30;
    for (let i = 0; i < n; i++) {
      const f = i / n;
      this.particles.emit(x0 + (x1 - x0) * f, y0 + 1 + (y1 - y0) * f, z0 + (z1 - z0) * f, (Math.random() - 0.5) * 2, Math.random() * 2, (Math.random() - 0.5) * 2, tmpC, 0.8, 0.5);
    }
    this.burst(x0, y0 + 1, z0, color, 20, 5, 0.4, 0.6);
    this.burst(x1, y1 + 1, z1, color, 20, 5, 0.4, 0.6);
  }

  healPulse(x: number, y: number, z: number, radius: number) {
    this.ring(x, y, z, 0x9dffb0, radius, 50, 0.6);
    tmpC.setHex(0xb8ffc8);
    for (let i = 0; i < 25; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.8;
      this.particles.emit(x + Math.cos(a) * r, y, z + Math.sin(a) * r, 0, 3 + Math.random() * 3, 0, tmpC, 0.6, 1);
    }
  }

  /** Muzzle sparks at a hand position. */
  muzzle(key: string, x: number, y: number, z: number) {
    const st = fxStyle(key);
    this.burst(x, y, z, st.color, 6, 3, 0.18, 0.45);
  }

  // ---- projectiles (synced state) -----------------------------------------
  private makeProj(st: FxStyle): THREE.Group {
    const g = new THREE.Group();
    const s = st.size;
    const add = (geo: THREE.BufferGeometry, color: number, sx: number, sy: number, sz: number, opacity = 1) => {
      const m = new THREE.Mesh(geo, glowMat(color, opacity));
      m.scale.set(sx, sy, sz);
      g.add(m);
      return m;
    };
    switch (st.shape) {
      case "bolt":
        add(GEO.sphere, st.core, 0.18 * s, 0.18 * s, 0.9 * s);
        add(GEO.sphere, st.color, 0.38 * s, 0.38 * s, 1.4 * s, 0.6);
        break;
      case "arrow":
        add(GEO.cyl, st.core, 0.05, 0.05, 1.3);
        add(GEO.cone, st.color, 0.12, 0.12, 0.3).position.z = -0.75;
        add(GEO.sphere, st.color, 0.2, 0.2, 1.2, 0.5);
        break;
      case "missile":
      case "rocket":
        add(GEO.cyl, st.core, 0.12 * s, 0.12 * s, 0.7 * s);
        add(GEO.sphere, st.color, 0.3 * s, 0.3 * s, 0.5 * s, 0.8).position.z = 0.45 * s;
        break;
      case "shard":
      case "crystal":
        add(GEO.octa, st.core, 0.28 * s, 0.28 * s, 0.8 * s);
        add(GEO.octa, st.color, 0.45 * s, 0.45 * s, 1.1 * s, 0.45);
        break;
      case "fire":
        add(GEO.lowSphere, 0xfff0b0, 0.3 * s, 0.3 * s, 0.3 * s);
        add(GEO.lowSphere, st.color, 0.65 * s, 0.65 * s, 0.75 * s, 0.6);
        break;
      case "dagger":
        add(GEO.octa, st.core, 0.08, 0.04, 0.55);
        add(GEO.octa, st.color, 0.2, 0.1, 0.8, 0.5);
        break;
      case "silk":
        add(GEO.lowSphere, 0xffffff, 0.3, 0.3, 0.3);
        add(GEO.lowSphere, st.color, 0.55, 0.55, 0.55, 0.4);
        break;
      case "blade":
        add(GEO.ring, st.core, 0.8, 0.8, 0.8).rotation.x = Math.PI / 2;
        add(GEO.sphere, st.color, 0.6, 0.15, 0.5, 0.5);
        break;
      case "mbullet":
        add(GEO.sphere, st.core, 0.12, 0.12, 0.6);
        add(GEO.sphere, st.color, 0.25, 0.25, 0.9, 0.6);
        break;
      default:
        add(GEO.sphere, st.core, 0.32 * s, 0.32 * s, 0.32 * s);
        add(GEO.sphere, st.color, 0.6 * s, 0.6 * s, 0.6 * s, 0.5);
    }
    return g;
  }

  /** Create/update a projectile visual from synced state. */
  syncProj(id: string, key: string, x: number, y: number, z: number, vx: number, vy: number, vz: number, changed: boolean) {
    let p = this.projs.get(id);
    if (!p) {
      const style = fxStyle(key);
      const group = this.makeProj(style);
      group.position.set(x, y, z);
      this.root.add(group);
      p = { group, style, x, y, z, vx, vy, vz, trailAcc: 0, age: 0 };
      this.projs.set(id, p);
    } else if (changed) {
      // Blend toward the authoritative position.
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = vx;
      p.vy = vy;
      p.vz = vz;
    }
  }

  /** Remove projectile visuals not present in the given set. */
  pruneProjs(alive: Set<string>) {
    for (const [id, p] of this.projs) {
      if (alive.has(id)) continue;
      this.root.remove(p.group);
      p.group.traverse((c) => {
        const m = (c as THREE.Mesh).material as THREE.Material | undefined;
        m?.dispose();
      });
      this.projs.delete(id);
    }
  }

  // ---- lingering areas (synced state) -------------------------------------
  syncArea(id: string, key: string, x: number, y: number, z: number, radius: number) {
    if (this.areas.has(id)) return;
    const style = fxStyle(key);
    const group = new THREE.Group();
    group.position.set(x, y, z);
    const disc = new THREE.Mesh(GEO.disc, glowMat(style.color, 0.18));
    disc.scale.setScalar(radius);
    disc.position.y = 0.15;
    const ring = new THREE.Mesh(GEO.ring, glowMat(style.core, 0.8));
    ring.scale.setScalar(radius);
    ring.position.y = 0.2;
    const colMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(style.color) }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uTime; varying vec2 vUv;
        void main() {
          float stripes = 0.5 + 0.5 * sin((vUv.x * 18.0 + vUv.y * 4.0 - uTime * 3.0) * 3.14159);
          float fade = (1.0 - vUv.y) * smoothstep(0.0, 0.15, vUv.y);
          gl_FragColor = vec4(uColor * 1.6, fade * (0.15 + 0.35 * stripes));
        }`,
    });
    const col = new THREE.Mesh(GEO.column, colMat);
    col.scale.set(radius, Math.min(30, radius * 1.4), radius);
    col.position.y = col.scale.y * 0.5;
    group.add(disc, ring, col);
    this.root.add(group);
    this.areas.set(id, { group, style, radius, key, x, y, z, emitAcc: 0, spin: 0 });
  }

  pruneAreas(alive: Set<string>) {
    for (const [id, a] of this.areas) {
      if (alive.has(id)) continue;
      this.root.remove(a.group);
      a.group.traverse((c) => ((c as THREE.Mesh).material as THREE.Material | undefined)?.dispose());
      this.areas.delete(id);
    }
  }

  // ---- persistent lines (swing lines) and channelled beams ----------------
  setLine(id: string, a: THREE.Vector3 | null, b: THREE.Vector3 | null, color = 0xe8fbff) {
    let m = this.lines.get(id);
    if (!a || !b) {
      if (m) m.visible = false;
      return;
    }
    if (!m) {
      m = new THREE.Mesh(GEO.cyl, glowMat(color, 0.9));
      this.lines.set(id, m);
      this.root.add(m);
    }
    m.visible = true;
    const l = a.distanceTo(b);
    m.position.copy(a).lerp(b, 0.5);
    m.lookAt(b);
    m.scale.set(0.035, 0.035, l);
  }

  /**
   * Channelled beam / laser from a toward b; call every frame while active,
   * with nulls to stop. The beam is clipped against the world, so b is only
   * the aim point: it ends on the first wall in the way.
   */
  setChannel(id: string, a: THREE.Vector3 | null, b: THREE.Vector3 | null, key: string) {
    let e = this.beams.get(id);
    if (!a || !b) {
      if (e && e.active) this.endBeam(e);
      return;
    }
    const st = fxStyle(key);
    const laser = key.endsWith(":power");
    if (!e) {
      const mat = beamMaterial();
      const ribbon = new THREE.Mesh(beamGeometry(), mat);
      ribbon.frustumCulled = false;
      ribbon.renderOrder = 11;
      const sprite = (scale: number) => {
        const sm = new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, transparent: true });
        const sp = new THREE.Sprite(sm);
        sp.scale.setScalar(scale);
        sp.renderOrder = 12;
        return sp;
      };
      e = {
        ribbon, mat, muzzle: sprite(0.6), hot: sprite(1.2),
        a: new THREE.Vector3(), b: new THREE.Vector3(), n: new THREE.Vector3(0, 1, 0),
        onSurface: false, impact: false, laser, color: new THREE.Color(), core: new THREE.Color(),
        active: false, touched: 0, age: 0, sparkAcc: 0, smokeAcc: 0, lastScorch: new THREE.Vector3(1e9, 0, 0), scorchT: 0,
      };
      this.root.add(ribbon, e.muzzle, e.hot);
      this.beams.set(id, e);
    }
    if (!e.active) {
      e.active = true;
      e.age = 0;
      e.lastScorch.set(1e9, 0, 0);
    }
    e.laser = laser;
    e.touched = this.clock;
    e.color.setHex(st.color);
    e.core.setHex(st.core);
    e.a.copy(a);
    // clip against walls / terrain between the emitter and the aim point
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz) || 1e-3;
    const hit = getWorld().raycast(a.x, a.y, a.z, dx / len, dy / len, dz / len, len + 0.75);
    if (hit) {
      e.b.set(hit.x, hit.y, hit.z);
      e.n.set(hit.nx, hit.ny, hit.nz);
      e.onSurface = true;
      e.impact = true;
    } else {
      e.b.copy(b);
      e.onSurface = false;
      // ending in open air far away (nothing hit): no impact splash in mid-air
      e.impact = len < 110;
      e.n.set(-dx / len, -dy / len, -dz / len);
    }
  }

  private endBeam(e: Beam) {
    e.active = false;
    e.ribbon.visible = false;
    e.muzzle.visible = false;
    e.hot.visible = false;
  }

  /** Per-frame beam visuals, sparks, smoke, scorch marks and heat haze. */
  private updateBeams(dt: number, time: number) {
    for (const e of this.beams.values()) {
      if (!e.active) continue;
      // the caller stopped updating (hero vanished): switch it off
      if (this.clock - e.touched > 0.25) {
        this.endBeam(e);
        continue;
      }
      e.age += dt;
      const u = e.mat.uniforms;
      const len = e.a.distanceTo(e.b);
      (u.uA.value as THREE.Vector3).copy(e.a);
      (u.uB.value as THREE.Vector3).copy(e.b);
      (u.uColor.value as THREE.Color).copy(e.color);
      (u.uCore.value as THREE.Color).copy(e.core);
      u.uTime.value = time;
      u.uLen.value = len;
      // the beam shoots out over ~60 ms, then holds
      u.uGrow.value = Math.min(1, e.age / 0.06);
      u.uAmt.value = Math.min(1, e.age / 0.03);
      u.uWidth.value = e.laser ? 0.055 : 0.24;
      e.ribbon.visible = true;
      const flick = 0.85 + 0.15 * Math.sin(time * 61) * Math.sin(time * 23);
      e.muzzle.visible = true;
      e.muzzle.position.copy(e.a);
      e.muzzle.scale.setScalar((e.laser ? 0.55 : 1.4) * flick);
      e.muzzle.material.color.copy(e.color).lerp(e.core, 0.35).multiplyScalar(1.6);
      const grown = e.age >= 0.06;
      e.hot.visible = e.impact && grown;
      if (!e.hot.visible) continue;
      // impact hot spot, pulled slightly toward the emitter so walls do not clip it
      tmpV.copy(e.a).sub(e.b).normalize();
      e.hot.position.copy(e.b).addScaledVector(tmpV, 0.25);
      e.hot.scale.setScalar((e.laser ? 1.1 : 2.6) * (0.85 + 0.3 * Math.random()));
      e.hot.material.color.setRGB(1, 0.86, 0.62).lerp(e.color, 0.25).multiplyScalar(1.8);
      const { x, y, z } = e.b;
      const n = e.n;
      // sparks: thrown out of the surface, falling, orange-white
      e.sparkAcc += dt * (e.laser ? 55 : 80);
      tmpC.setRGB(1, 0.72, 0.36);
      while (e.sparkAcc >= 1) {
        e.sparkAcc -= 1;
        const sp = 4 + Math.random() * 9;
        const rx = (Math.random() - 0.5) * 1.6;
        const ry = (Math.random() - 0.5) * 1.6;
        const rz = (Math.random() - 0.5) * 1.6;
        this.particles.emit(x + n.x * 0.05, y + n.y * 0.05, z + n.z * 0.05, (n.x + rx) * sp, (n.y + ry) * sp + 2, (n.z + rz) * sp, tmpC, 0.1 + Math.random() * 0.14, 0.25 + Math.random() * 0.4, 20, 0.4);
      }
      if (!e.onSurface) continue;
      // smoke wisps curling off the burn
      e.smokeAcc += dt * 9;
      tmpC.setRGB(0.34, 0.32, 0.31);
      while (e.smokeAcc >= 1) {
        e.smokeAcc -= 1;
        this.mist.emit(x + n.x * 0.2, y + n.y * 0.2, z + n.z * 0.2, n.x * 0.8 + (Math.random() - 0.5) * 0.6, 1.2 + Math.random() * 1.2, n.z * 0.8 + (Math.random() - 0.5) * 0.6, 0.35 + Math.random() * 0.4, 1.1 + Math.random() * 0.8, 0.32, 3.2, 1.2, tmpC);
      }
      // heat shimmer over the burn
      this.distort?.addHeat?.(x + n.x * 0.4, y + n.y * 0.4 + 0.3, z + n.z * 0.4, e.laser ? 0.7 : 1.4, 0.8);
      // molten scorch mark: a new one whenever the beam has swept on, or every so often
      e.scorchT -= dt;
      if (e.scorchT <= 0 || e.lastScorch.distanceToSquared(e.b) > (e.laser ? 0.022 : 0.16)) {
        e.scorchT = 0.35;
        e.lastScorch.copy(e.b);
        this.scorches.add(x, y, z, n.x, n.y, n.z, (e.laser ? 0.45 : 1.3) * (0.85 + Math.random() * 0.3), time);
      }
    }
  }

  // ---- frame update -------------------------------------------------------
  update(dt: number, time: number) {
    this.clock += dt;
    this.updateBeams(dt, time);
    this.scorches.update(time);
    for (const p of this.projs.values()) {
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const g = p.group;
      g.position.x += (p.x - g.position.x) * Math.min(1, dt * 20);
      g.position.y += (p.y - g.position.y) * Math.min(1, dt * 20);
      g.position.z += (p.z - g.position.z) * Math.min(1, dt * 20);
      const sp = Math.hypot(p.vx, p.vy, p.vz);
      if (sp > 0.1) {
        tmpV.set(g.position.x + p.vx, g.position.y + p.vy, g.position.z + p.vz);
        g.lookAt(tmpV);
      }
      if (p.style.shape === "blade" || p.style.shape === "orb") g.children[0].rotation.z += dt * 12;
      p.trailAcc += dt * p.style.trail;
      tmpC.setHex(p.style.color);
      while (p.trailAcc >= 1) {
        p.trailAcc -= 1;
        this.particles.emit(g.position.x, g.position.y, g.position.z, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, (Math.random() - 0.5) * 1.5, tmpC, 0.35 * p.style.size + 0.2, 0.35, 0, 3);
      }
    }
    for (const a of this.areas.values()) {
      a.spin += dt;
      const col = a.group.children[2] as THREE.Mesh;
      (col.material as THREE.ShaderMaterial).uniforms.uTime.value = time;
      a.group.children[1].rotation.y += dt * 0.8;
      a.emitAcc += dt * Math.min(60, a.radius * 4);
      tmpC.setHex(a.style.color);
      const swirl = a.key.startsWith("tempest") || a.key.startsWith("nullfield");
      while (a.emitAcc >= 1) {
        a.emitAcc -= 1;
        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * a.radius;
        const px = a.x + Math.cos(ang) * r;
        const pz = a.z + Math.sin(ang) * r;
        if (swirl) this.particles.emit(px, a.y + Math.random() * 3, pz, -Math.sin(ang) * 8 - Math.cos(ang) * 3, 3 + Math.random() * 5, Math.cos(ang) * 8 - Math.sin(ang) * 3, tmpC, 0.7, 0.8);
        else if (a.key.startsWith("ranger") || a.key.startsWith("volt")) this.particles.emit(px, a.y + 22, pz, 0, -60, 0, tmpC, 0.5, 0.36);
        else this.particles.emit(px, a.y + 0.3, pz, 0, 2 + Math.random() * 3, 0, tmpC, 0.6, 0.7);
      }
    }
    for (let i = this.timed.length - 1; i >= 0; i--) {
      const t = this.timed[i];
      t.t += dt;
      const f = Math.min(1, t.t / t.life);
      t.update(f, t.obj, dt);
      if (t.t >= t.life) {
        this.root.remove(t.obj);
        t.obj.traverse((c) => ((c as THREE.Mesh).material as THREE.Material | undefined)?.dispose());
        this.timed.splice(i, 1);
      }
    }
    for (const l of this.lights) {
      if (!l.light.visible) continue;
      l.t += dt;
      const f = l.t / l.life;
      if (f >= 1) {
        l.light.visible = false;
        l.light.intensity = 0;
      } else l.light.intensity = l.power * 60 * (1 - f) * (1 - f);
    }
    this.particles.update(dt);
    this.mist.update(dt);
    this.debris.update(dt);
  }

  // ---- supersonic flight --------------------------------------------------
  /**
   * Transonic flight (called ~20x/s): condensation wisps peel off the body
   * in a ring around the flight path and hang in the air behind; now and
   * then a faint pressure ripple bends the view.
   */
  sonicRing(x: number, y: number, z: number, vx: number, vy: number, vz: number, strength: number) {
    const sp = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / sp;
    const ny = vy / sp;
    const nz = vz / sp;
    basis(nx, ny, nz);
    const n = 2 + Math.round(strength);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.9 + Math.random() * 0.6;
      const ox = (_bu.x * Math.cos(a) + _bv.x * Math.sin(a)) * r;
      const oy = (_bu.y * Math.cos(a) + _bv.y * Math.sin(a)) * r;
      const oz = (_bu.z * Math.cos(a) + _bv.z * Math.sin(a)) * r;
      // left behind in the air: almost no velocity, a slight outward roll
      this.mist.emit(x + ox, y + oy, z + oz, ox * 1.5 + vx * 0.04, oy * 1.5 + vy * 0.04, oz * 1.5 + vz * 0.04, 0.7 + Math.random() * 0.5, 0.35 + Math.random() * 0.3, 0.32 + 0.12 * strength, 2.4, 4);
    }
    if (Math.random() < 0.08 + 0.05 * strength) this.distort?.shock(x, y, z, 7 + 4 * strength, 0.35, 0.25 + 0.15 * strength);
  }

  /**
   * Sonic boom: a refractive pressure shell races outward (screen-space
   * distortion, not a mesh), a Prandtl-Glauert condensation collar flashes
   * into existence around the hero and evaporates, and if it happens near the
   * ground the blast kicks up a ring of dust.
   */
  sonicBoom(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    const sp = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / sp;
    const ny = vy / sp;
    const nz = vz / sp;
    this.distort?.shock(x, y, z, 75, 1.15, 1);
    this.distort?.shock(x - nx * 4, y - ny * 4, z - nz * 4, 32, 0.6, 0.55);
    // condensation collar: a bell of vapor flaring back from the hero, made of
    // big overlapping soft puffs so it reads as one cloud
    basis(nx, ny, nz);
    const count = this.mist.budget < 300 ? 26 : 44;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const back = Math.pow(Math.random(), 1.4) * 4.5;
      const r = (1.6 + back * 0.75) * (0.8 + Math.random() * 0.35);
      const cu = Math.cos(a);
      const sv = Math.sin(a);
      const ox = (_bu.x * cu + _bv.x * sv) * r - nx * back;
      const oy = (_bu.y * cu + _bv.y * sv) * r - ny * back;
      const oz = (_bu.z * cu + _bv.z * sv) * r - nz * back;
      const out = 2.5 + Math.random() * 2.5;
      this.mist.emit(
        x + ox, y + oy, z + oz,
        (ox / r) * out + vx * 0.06, (oy / r) * out + vy * 0.06, (oz / r) * out + vz * 0.06,
        2.6 + Math.random() * 1.6, 0.8 + Math.random() * 0.6, 0.42 - back * 0.04, 2.2, 2.2,
      );
    }
    // the bang: a brief white pop, not a glow ball
    this.flash(x, y, z, 0xeaf4ff, 3, 0.12);
    // blast reaching the ground: a ring of dust racing outward
    const gy = this.ground(x, z);
    const h = y - gy;
    if (h < 30) {
      const k = 1 - h / 30;
      const n = Math.round(12 + 18 * k);
      tmpC.setRGB(0.78, 0.72, 0.64);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.3;
        const sp2 = 12 + Math.random() * 10;
        this.mist.emit(x + Math.cos(a) * 3, gy + 0.8 + Math.random(), z + Math.sin(a) * 3, Math.cos(a) * sp2, 0.6 + Math.random() * 1.5, Math.sin(a) * sp2, 3 + Math.random() * 2, 1.6 + Math.random() * 0.8, 0.3 + 0.25 * k, 2.6, 1.4, tmpC);
      }
    }
  }

  // ---- destruction --------------------------------------------------------
  /** Concrete / glass chunks thrown from an impact point along a normal. */
  debrisBurst(x: number, y: number, z: number, nx: number, ny: number, nz: number, count: number, speed: number, color = 0x8c8a86) {
    this.debris.spawn(x, y, z, nx, ny, nz, count, speed, color);
    this.burst(x, y, z, 0xffd9a0, Math.min(16, count), speed * 0.6, 0.3, 0.4, 8);
  }

  /** Slow, billowing dust/smoke cloud (soft, normal-blended puffs). */
  dust(x: number, y: number, z: number, radius: number, life = 3, color = 0x8a8580) {
    const n = Math.max(4, Math.min(18, Math.round(radius / 2)));
    tmpC.setHex(color);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * radius * 0.7;
      const out = 2 + Math.random() * 4;
      this.mist.emit(
        x + Math.cos(a) * r, y + Math.random() * radius * 0.35, z + Math.sin(a) * r,
        Math.cos(a) * out, 2 + Math.random() * 4, Math.sin(a) * out,
        radius * (0.45 + Math.random() * 0.35), life * (0.7 + Math.random() * 0.6), 0.7, 2.2, 0.8, tmpC,
      );
    }
  }

  /** Water splash: white crown, spray and a ring. */
  splash(x: number, y: number, z: number, strength: number) {
    const s = Math.max(0.3, Math.min(3, strength));
    tmpC.setHex(0xe8f6ff);
    const n = Math.round(20 + s * 30);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const h = (4 + Math.random() * 8) * s;
      const out = (1 + Math.random() * 4) * s;
      this.particles.emit(x, y + 0.2, z, Math.cos(a) * out, h, Math.sin(a) * out, tmpC, 0.5 + Math.random() * 0.5 * s, 0.9 + Math.random() * 0.5, 18, 0.3);
    }
    const ring = new THREE.Mesh(GEO.ring, glowMat(0xdff3ff, 0.6));
    ring.position.set(x, y + 0.08, z);
    this.addTimed(ring, 1.2, (f, o) => {
      o.scale.setScalar(0.5 + f * 5 * s);
      ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - f);
    });
  }

  /** Burst of sparks where something got hit. */
  impact(x: number, y: number, z: number, color: number, big = false) {
    this.burst(x, y, z, color, big ? 18 : 8, big ? 9 : 6, 0.35, big ? 0.6 : 0.4, 6);
  }

  dispose() {
    this.pruneProjs(new Set());
    this.pruneAreas(new Set());
    for (const t of this.timed) this.root.remove(t.obj);
    this.timed = [];
    for (const m of this.lines.values()) (m.material as THREE.Material).dispose();
    this.particles.dispose();
    this.debris.dispose();
    this.mist.dispose();
    for (const e of this.beams.values()) {
      e.mat.dispose();
      e.muzzle.material.dispose();
      e.hot.material.dispose();
    }
    this.beams.clear();
    this.scorches.dispose();
    this.root.removeFromParent();
  }
}

export function slotLabel(slot: Slot) {
  return slot === "primary" ? "LMB" : slot === "secondary" ? "RMB" : slot === "skill" ? "E" : slot === "power" ? "X" : "Q";
}
