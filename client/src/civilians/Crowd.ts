// City pedestrians: a crowd of simple low-poly people drawn with one
// instanced mesh per body part (9 draw calls for everyone). The server sends
// position, heading and state; this file smooths the motion and animates a
// walk / run / idle cycle, the fall when someone is killed, and bodies thrown
// through the air by blasts and cars.
import * as THREE from "three";
import type { Quality } from "../systems/settings";

export interface CivS {
  x: number;
  y: number;
  z: number;
  yaw: number;
  st: number;
  kind: number;
}

interface MapLike<T> {
  forEach(cb: (v: T, key: string) => void): void;
}

interface Person {
  x: number;
  y: number;
  z: number;
  yaw: number;
  st: number;
  kind: number;
  seen: boolean;
  speed: number;
  phase: number;
  /** 0..1 progress of falling down. */
  fall: number;
  tumble: number;
  init: boolean;
}

// body proportions (metres)
const HIP_Y = 0.94;
const THIGH = 0.45;

const SKIN = ["#f1c9a5", "#e0ac83", "#c68c5f", "#a26a42", "#7a4a2b", "#5a3520"];
const SHIRT = ["#2f5fa8", "#c43c3c", "#e8e4da", "#2d2d33", "#3f8a55", "#d99a2b", "#7c4fa0", "#5f6b75", "#a8c8e8", "#e07a9a", "#1f3a4a", "#8a5a3a"];
const PANTS = ["#24324a", "#2a2a2e", "#5a4a3a", "#6b6f78", "#3a4a2a", "#1c2a3c", "#7a6a55", "#40404a"];
const HAIR = ["#1a1410", "#3a2616", "#6a4222", "#a8743a", "#d8c08a", "#8a8a8a"];

const _m = new THREE.Matrix4();
const _root = new THREE.Matrix4();
const _hip = new THREE.Matrix4();
const _thigh = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

function trs(out: THREE.Matrix4, x: number, y: number, z: number, rx: number, ry: number, rz: number) {
  _e.set(rx, ry, rz, "YXZ");
  _q.setFromEuler(_e);
  return out.compose(_p.set(x, y, z), _q, _s);
}

/** Capsule hanging down from its pivot (the joint) by `len`. */
function limb(r: number, len: number, seg = 6) {
  const g = new THREE.CapsuleGeometry(r, Math.max(0.01, len - 2 * r), 2, seg);
  g.translate(0, -len / 2, 0);
  return g;
}

/** Merge two geometries (position + normal only). */
function mergeTwo(a: THREE.BufferGeometry, b: THREE.BufferGeometry) {
  const A = a.index ? a.toNonIndexed() : a;
  const B = b.index ? b.toNonIndexed() : b;
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal"]) {
    const x = A.getAttribute(name).array as Float32Array;
    const y = B.getAttribute(name).array as Float32Array;
    const arr = new Float32Array(x.length + y.length);
    arr.set(x, 0);
    arr.set(y, x.length);
    out.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  return out;
}

export class Crowd {
  readonly root = new THREE.Group();
  private parts: THREE.InstancedMesh[] = [];
  private people: Person[] = [];
  private mat: THREE.MeshStandardMaterial;
  private range: number;

  constructor(count: number, quality: Quality) {
    this.range = quality === "low" ? 130 : quality === "medium" ? 190 : 240;
    this.mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
    const torso = new THREE.CapsuleGeometry(0.16, 0.34, 3, 8);
    torso.scale(1, 1, 0.68);
    torso.translate(0, 0.33, 0);
    const head = new THREE.SphereGeometry(0.105, 10, 8);
    head.translate(0, 0.73, 0.005);
    const hair = new THREE.SphereGeometry(0.113, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55);
    hair.translate(0, 0.745, 0.018);
    // shin with a shoe at the bottom
    const shoe = new THREE.BoxGeometry(0.1, 0.07, 0.22);
    shoe.translate(0, -0.47, -0.04);
    const shin = mergeTwo(limb(0.06, 0.47), shoe);
    const arm = limb(0.048, 0.6);
    const thigh = limb(0.075, THIGH, 7);
    // order: torso, head, hair, armL, armR, thighL, thighR, shinL, shinR
    const geos = [torso, head, hair, arm, arm, thigh, thigh, shin, shin];
    const shadows = quality !== "low";
    for (const g of geos) {
      const im = new THREE.InstancedMesh(g, this.mat, count);
      im.frustumCulled = false;
      im.castShadow = shadows;
      im.receiveShadow = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < count; i++) {
        im.setMatrixAt(i, ZERO);
        im.setColorAt(i, _c.setRGB(1, 1, 1));
      }
      this.parts.push(im);
      this.root.add(im);
    }
    for (let i = 0; i < count; i++) {
      this.people.push({ x: 0, y: 0, z: 0, yaw: 0, st: 3, kind: -1, seen: false, speed: 0, phase: Math.random() * 6, fall: 0, tumble: 0, init: false });
    }
  }

  private paint(i: number, kind: number) {
    const skin = SKIN[kind % SKIN.length];
    const shirt = SHIRT[(kind >> 2) % SHIRT.length];
    const pants = PANTS[(kind >> 4) % PANTS.length];
    const hair = HAIR[(kind >> 5) % HAIR.length];
    // some wear short sleeves: their arms show skin
    const arm = (kind & 1) === 0 ? shirt : skin;
    const cols = [shirt, skin, hair, arm, arm, pants, pants, pants, pants];
    this.parts.forEach((p, k) => p.setColorAt(i, _c.set(cols[k])));
  }

  /** Follow the server state and animate. */
  update(civs: MapLike<CivS> | undefined, dt: number, camera: THREE.Camera, ground: (x: number, z: number) => number) {
    if (!civs) return;
    for (const p of this.people) p.seen = false;
    let colours = false;
    civs.forEach((c, key) => {
      const i = Number(key);
      const p = this.people[i];
      if (!p) return;
      p.seen = true;
      const tx = c.x / 10;
      const ty = c.y / 10;
      const tz = c.z / 10;
      const tyaw = (c.yaw / 256) * Math.PI * 2;
      if (p.kind !== c.kind) {
        p.kind = c.kind;
        this.paint(i, c.kind);
        colours = true;
      }
      // first sight, or respawned somewhere else: jump there
      const jump = !p.init || Math.hypot(tx - p.x, tz - p.z) > 8 || (p.st >= 2 && c.st < 2);
      if (c.st !== p.st) {
        if (c.st === 2) {
          p.fall = 0;
          p.tumble = 0;
        }
        p.st = c.st;
      }
      if (jump) {
        p.x = tx;
        p.y = ty;
        p.z = tz;
        p.yaw = tyaw;
        p.speed = 0;
        p.init = true;
        return;
      }
      const k = 1 - Math.exp(-10 * dt);
      const ox = p.x;
      const oz = p.z;
      p.x += (tx - p.x) * k;
      p.y += (ty - p.y) * k;
      p.z += (tz - p.z) * k;
      let dy = tyaw - p.yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      p.yaw += dy * (1 - Math.exp(-8 * dt));
      const v = dt > 0 ? Math.hypot(p.x - ox, p.z - oz) / dt : 0;
      p.speed += (v - p.speed) * (1 - Math.exp(-6 * dt));
    });
    const cam = camera.position;
    const r2 = this.range * this.range;
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      const dx = p.x - cam.x;
      const dz = p.z - cam.z;
      if (!p.seen || p.st === 3 || dx * dx + dz * dz > r2) {
        for (const m of this.parts) m.setMatrixAt(i, ZERO);
        continue;
      }
      this.pose(i, p, dt, ground);
    }
    for (const m of this.parts) {
      m.instanceMatrix.needsUpdate = true;
      if (colours && m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  private pose(i: number, p: Person, dt: number, ground: (x: number, z: number) => number) {
    const running = p.st === 1;
    const dead = p.st === 2;
    const g = ground(p.x, p.z);
    const air = Math.max(0, p.y - g);
    // dead: topple over backwards (thrown away from the attacker), tumbling while airborne
    let fallAng = 0;
    if (dead) {
      p.fall = Math.min(1, p.fall + dt / 0.5);
      if (air > 0.4) p.tumble += dt * 7;
      fallAng = (Math.PI / 2) * p.fall * p.fall + p.tumble;
    }
    // lying bodies rest on the shoulder blades, not inside the ground
    trs(_root, p.x, Math.max(p.y, g) + (dead ? 0.12 * p.fall : 0), p.z, fallAng, p.yaw, 0);
    const sp = dead ? 0 : p.speed;
    const stride = running ? 2.1 : 1.35;
    p.phase += (sp / stride) * Math.PI * dt * 2;
    const moving = Math.min(1, sp / 0.6);
    const s = Math.sin(p.phase);
    const legAmp = (running ? 0.75 : 0.42) * moving;
    const armAmp = (running ? 0.95 : 0.38) * moving;
    const lean = running ? 0.22 * moving : 0.03 * moving;
    const bob = Math.abs(Math.cos(p.phase)) * (running ? 0.07 : 0.03) * moving;
    // standing: a slow weight shift
    const idle = (1 - moving) * Math.sin(performance.now() * 0.0007 + i);
    let armSpread = running ? 0.18 : 0.08;
    let legL = s * legAmp;
    let legR = -s * legAmp;
    let kneeL = -Math.max(0, -Math.sin(p.phase - 0.5)) * (running ? 1.3 : 0.55) * moving;
    let kneeR = -Math.max(0, Math.sin(p.phase - 0.5)) * (running ? 1.3 : 0.55) * moving;
    let armL = -s * armAmp;
    let armR = s * armAmp;
    if (dead) {
      // limp: arms flung out, one knee bent
      armSpread = 0.9 + 0.2 * Math.sin(i);
      armL = -0.3;
      armR = 0.4;
      legL = 0.15;
      legR = -0.1;
      kneeL = -0.5;
      kneeR = -0.1;
    }
    trs(_hip, 0, HIP_Y + bob, 0, -lean, 0, idle * 0.03);
    _hip.premultiply(_root);
    // torso, head and hair ride the hips
    this.parts[0].setMatrixAt(i, _hip);
    this.parts[1].setMatrixAt(i, _hip);
    this.parts[2].setMatrixAt(i, _hip);
    // arms from the shoulders
    _m.multiplyMatrices(_hip, trs(_t, -0.215, 0.58, 0, armL, 0, -armSpread));
    this.parts[3].setMatrixAt(i, _m);
    _m.multiplyMatrices(_hip, trs(_t, 0.215, 0.58, 0, armR, 0, armSpread));
    this.parts[4].setMatrixAt(i, _m);
    // legs: thigh from the hip joint, shin from the knee
    _thigh.multiplyMatrices(_hip, trs(_t, -0.09, 0, 0, legL, 0, -0.02));
    this.parts[5].setMatrixAt(i, _thigh);
    _m.multiplyMatrices(_thigh, trs(_t, 0, -THIGH, 0, kneeL, 0, 0));
    this.parts[7].setMatrixAt(i, _m);
    _thigh.multiplyMatrices(_hip, trs(_t, 0.09, 0, 0, legR, 0, 0.02));
    this.parts[6].setMatrixAt(i, _thigh);
    _m.multiplyMatrices(_thigh, trs(_t, 0, -THIGH, 0, kneeR, 0, 0));
    this.parts[8].setMatrixAt(i, _m);
  }

  dispose() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const m of this.parts) {
      if (!seen.has(m.geometry)) m.geometry.dispose();
      seen.add(m.geometry);
      m.dispose();
    }
    this.mat.dispose();
    this.root.removeFromParent();
  }
}
