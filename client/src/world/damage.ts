// Structure damage visuals for SKYLINE TITANS: per-instance damage on the
// city box InstancedMesh (scorch, cracks, shattered windows, fires: see
// stWallDamage in shaders.ts), smoke/fire emitters on burning structures,
// the collapse animation (sink + shake, dust cloud, falling debris), rubble
// piles and lingering smoke columns, and the restore (rebuild) animation.
import * as THREE from "three";
import { Rng, groundHeight, rubbleTop, structureInfo, type Box, type CityLayout } from "@st/shared";
import { FX_DUST, FX_EMBER, FX_FIRE, FX_SMOKE, type Fx } from "./fx";
import { patchFog, type AtmoUniforms } from "./shaders";
import type { Quality } from "./Environment";

const COLLAPSE_S = 2.6;
const RESTORE_S = 1.0;
const GRAV = 26;

interface SState {
  root: number;
  members: number[];
  /** Pristine top of the whole structure. */
  top: number;
  stump: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  ground: number;
  frac: number;
  collapsed: boolean;
  /** Collapse / restore animation start (time), or -1. */
  anim: number;
  restoring: boolean;
  rubble: number[];
  /** Emitter points: x, y, z, nx, nz per point. */
  pts: Float32Array | null;
  accSmoke: number;
  accFire: number;
  accEmber: number;
  accCol: number;
  listed: boolean;
  dist2: number;
  style: number;
}

const RUBBLE_TINTS = [
  [0.3, 0.29, 0.27],
  [0.36, 0.35, 0.33],
  [0.3, 0.12, 0.07],
  [0.38, 0.36, 0.32],
  [0.12, 0.12, 0.13],
  [0.45, 0.4, 0.32],
];

export interface DestructionOptions {
  boxes: THREE.InstancedMesh;
  /** aBox attribute (style, seed, damage, collapsed) per box instance. */
  attr: THREE.InstancedBufferAttribute;
  city: CityLayout;
  fx: Fx;
  quality: Quality;
  atmo: AtmoUniforms;
  /** Show/hide the aviation lights that sit on a structure. */
  setGlows: (root: number, visible: boolean, dy: number) => void;
}

export class Destruction {
  readonly chunks: THREE.InstancedMesh;
  private readonly o: DestructionOptions;
  private readonly boxes: Box[];
  private readonly states = new Map<number, SState>();
  private readonly active: SState[] = [];
  private readonly animating: SState[] = [];
  private readonly pick: SState[] = [];
  private readonly maxEmit: number;
  private readonly rubbleCap: number;
  private readonly debrisCap: number;
  private readonly rubbleOwner: Int32Array;
  private rubbleNext = 0;
  // Debris simulation (slots after the rubble slots).
  private readonly dPos: Float32Array;
  private readonly dVel: Float32Array;
  private readonly dRot: Float32Array; // axis xyz, angle, speed
  private readonly dSize: Float32Array;
  private readonly dState: Float32Array; // 0 dead, 1 flying, 2 resting (value = rest time)
  private debrisNext = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly ax = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private chunksDirty = false;
  private boxesDirty = false;
  private attrDirty = false;
  private time = 0;
  private readonly scale: number;

  constructor(o: DestructionOptions) {
    this.o = o;
    this.boxes = o.city.boxes;
    this.maxEmit = o.quality === "high" ? 6 : o.quality === "medium" ? 4 : 2;
    this.scale = o.quality === "high" ? 1 : o.quality === "medium" ? 0.75 : 0.45;
    this.rubbleCap = o.quality === "high" ? 1800 : o.quality === "medium" ? 1200 : 600;
    this.debrisCap = o.quality === "high" ? 140 : o.quality === "medium" ? 90 : 45;
    this.rubbleOwner = new Int32Array(this.rubbleCap).fill(-1);
    this.dPos = new Float32Array(this.debrisCap * 3);
    this.dVel = new Float32Array(this.debrisCap * 3);
    this.dRot = new Float32Array(this.debrisCap * 5);
    this.dSize = new Float32Array(this.debrisCap);
    this.dState = new Float32Array(this.debrisCap);

    // Irregular concrete chunk shared by rubble and debris.
    const g = new THREE.IcosahedronGeometry(1, 0);
    const pa = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pa.count; i++) {
      const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
      const h = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453;
      const j = 0.75 + (h - Math.floor(h)) * 0.5;
      pa.setXYZ(i, x * j, y * j * 0.8, z * j);
    }
    g.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0, flatShading: true });
    patchFog(mat, o.atmo, "rubble");
    const n = this.rubbleCap + this.debrisCap;
    this.chunks = new THREE.InstancedMesh(g, mat, n);
    this.chunks.name = "Rubble";
    for (let i = 0; i < n; i++) {
      this.chunks.setMatrixAt(i, this.zero);
      this.chunks.setColorAt(i, this.col.setRGB(0.3, 0.3, 0.3));
    }
    this.chunks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chunks.castShadow = o.quality !== "low";
    this.chunks.receiveShadow = o.quality !== "low";
    this.chunks.frustumCulled = false;
    this.chunks.matrixAutoUpdate = false;
    this.chunks.visible = false;
  }

  // ---------------------------------------------------------------- API
  setDamage(root: number, frac: number): void {
    const st = this.state(root);
    if (!st) return;
    st.frac = Math.min(1, Math.max(0, frac));
    if (!st.collapsed && !st.restoring) this.writeDamage(st, st.frac, 0);
    this.relist(st);
  }

  collapse(root: number, animate: boolean): void {
    const st = this.state(root);
    if (!st || st.collapsed) return;
    st.collapsed = true;
    st.restoring = false;
    st.frac = 1;
    this.writeDamage(st, 1, 0);
    this.o.setGlows(root, false, 0);
    this.o.fx.clearScorchIn(st.minX, st.minZ, st.maxX, st.maxZ, st.stump + 0.4);
    if (animate) {
      st.anim = this.time;
      if (!this.animating.includes(st)) this.animating.push(st);
      this.dustBurst(st, 1);
      this.spawnDebris(st, Math.round(this.debrisCap * 0.6));
    } else {
      this.finishCollapse(st);
    }
    this.relist(st);
  }

  restore(root: number): void {
    const st = this.states.get(root);
    if (!st) return;
    const wasCollapsed = st.collapsed;
    st.frac = 0;
    st.collapsed = false;
    this.clearRubble(st);
    this.writeDamage(st, 0, 0);
    if (wasCollapsed) {
      st.restoring = true;
      st.anim = this.time;
      if (!this.animating.includes(st)) this.animating.push(st);
      this.dustBurst(st, 0.45);
    } else {
      st.anim = -1;
      st.restoring = false;
      this.placeMembers(st, 0, 0, 0);
      this.o.setGlows(root, true, 0);
    }
    this.relist(st);
  }

  reset(): void {
    for (const st of this.states.values()) {
      st.frac = 0;
      st.collapsed = false;
      st.restoring = false;
      st.anim = -1;
      st.rubble.length = 0;
      this.writeDamage(st, 0, 0);
      this.placeMembers(st, 0, 0, 0);
      this.o.setGlows(st.root, true, 0);
      st.listed = false;
    }
    this.active.length = 0;
    this.animating.length = 0;
    this.rubbleOwner.fill(-1);
    for (let i = 0; i < this.rubbleCap + this.debrisCap; i++) this.chunks.setMatrixAt(i, this.zero);
    this.dState.fill(0);
    this.chunksDirty = true;
    this.chunks.visible = false;
  }

  // ---------------------------------------------------------------- frame
  update(dt: number, time: number, cam: THREE.Vector3): void {
    this.time = time;
    // Animations.
    for (let i = this.animating.length - 1; i >= 0; i--) {
      const st = this.animating[i];
      const p = (time - st.anim) / (st.restoring ? RESTORE_S : COLLAPSE_S);
      if (p >= 1) {
        this.animating.splice(i, 1);
        if (st.restoring) {
          st.restoring = false;
          st.anim = -1;
          this.placeMembers(st, 0, 0, 0);
          this.o.setGlows(st.root, true, 0);
        } else {
          this.finishCollapse(st);
        }
        this.relist(st);
        continue;
      }
      if (st.restoring) {
        const e = 1 - (1 - p) * (1 - p) * (1 - p);
        this.placeMembers(st, -(st.top - st.stump) * (1 - e), 0, 0);
      } else {
        const e = Math.pow(p, 1.8);
        const amp = 0.45 * (1 - p * 0.6);
        const sx = Math.sin(time * 41 + st.root) * amp;
        const sz = Math.cos(time * 37 + st.root * 1.3) * amp;
        const dy = -(st.top - st.stump) * e;
        this.placeMembers(st, dy, sx, sz);
        // Dust boiling out at the crumbling top.
        const curTop = Math.max(st.stump, st.top + dy);
        const rate = 16 * this.scale;
        if (Math.random() < rate * dt) this.dustAt(st, curTop - Math.random() * 6, 1.0);
        if (Math.random() < rate * 0.6 * dt) this.dustAt(st, st.ground + 2, 1.3);
        if (Math.random() < 30 * this.scale * dt) this.spawnDebris(st, 1, curTop);
      }
    }
    this.updateDebris(dt);
    this.emit(dt, cam);
    if (this.boxesDirty) {
      this.o.boxes.instanceMatrix.needsUpdate = true;
      this.boxesDirty = false;
    }
    if (this.attrDirty) {
      this.o.attr.needsUpdate = true;
      this.attrDirty = false;
    }
    if (this.chunksDirty) {
      this.chunks.instanceMatrix.needsUpdate = true;
      if (this.chunks.instanceColor) this.chunks.instanceColor.needsUpdate = true;
      this.chunksDirty = false;
    }
  }

  // ---------------------------------------------------------------- internals
  private state(root: number): SState | null {
    let st = this.states.get(root);
    if (st) return st;
    const info = structureInfo(root);
    if (!info) return null;
    const rb = this.boxes[root];
    let top = rb.maxY;
    let minX = rb.minX, minZ = rb.minZ, maxX = rb.maxX, maxZ = rb.maxZ;
    for (const id of info.members) {
      const b = this.boxes[id];
      top = Math.max(top, b.maxY);
      minX = Math.min(minX, b.minX); minZ = Math.min(minZ, b.minZ);
      maxX = Math.max(maxX, b.maxX); maxZ = Math.max(maxZ, b.maxZ);
    }
    st = {
      root,
      members: info.members.slice(),
      top,
      stump: rubbleTop(rb),
      minX, minZ, maxX, maxZ,
      ground: groundHeight((minX + maxX) / 2, (minZ + maxZ) / 2),
      frac: 0,
      collapsed: false,
      anim: -1,
      restoring: false,
      rubble: [],
      pts: null,
      accSmoke: 0, accFire: 0, accEmber: 0, accCol: 0,
      listed: false,
      dist2: 0,
      style: Math.max(0, Math.min(5, rb.style)),
    };
    this.states.set(root, st);
    return st;
  }

  private relist(st: SState) {
    const want = st.frac >= 0.55 || st.collapsed;
    if (want && !st.listed) {
      this.active.push(st);
      st.listed = true;
    } else if (!want && st.listed) {
      const i = this.active.indexOf(st);
      if (i >= 0) this.active.splice(i, 1);
      st.listed = false;
    }
  }

  private writeDamage(st: SState, frac: number, _unused: number) {
    const arr = this.o.attr.array as Float32Array;
    for (const id of st.members) {
      arr[id * 4 + 2] = frac;
      arr[id * 4 + 3] = st.collapsed ? 1 : 0;
    }
    this.attrDirty = true;
  }

  /** Place all members (dy = sink offset, sx/sz = shake). */
  private placeMembers(st: SState, dy: number, sx: number, sz: number) {
    const mesh = this.o.boxes;
    for (const id of st.members) {
      const b = this.boxes[id];
      let y0 = b.minY + dy;
      let y1 = b.maxY + dy;
      if (id === st.root) {
        y1 = Math.max(y1, Math.min(st.stump, b.maxY));
      } else if (y1 < st.stump + 0.05 && dy < 0) {
        mesh.setMatrixAt(id, this.zero);
        continue;
      }
      if (y1 - y0 < 0.01) y0 = y1 - 0.01;
      this.m.makeScale(b.maxX - b.minX, y1 - y0, b.maxZ - b.minZ);
      this.m.setPosition((b.minX + b.maxX) / 2 + sx, (y0 + y1) / 2, (b.minZ + b.maxZ) / 2 + sz);
      mesh.setMatrixAt(id, this.m);
    }
    this.boxesDirty = true;
    if (dy !== 0 && !st.collapsed) this.o.setGlows(st.root, dy > -0.5, dy);
  }

  private finishCollapse(st: SState) {
    st.anim = -1;
    const mesh = this.o.boxes;
    for (const id of st.members) {
      const b = this.boxes[id];
      if (id === st.root) {
        this.m.makeScale(b.maxX - b.minX, st.stump - b.minY, b.maxZ - b.minZ);
        this.m.setPosition((b.minX + b.maxX) / 2, (b.minY + st.stump) / 2, (b.minZ + b.maxZ) / 2);
        mesh.setMatrixAt(id, this.m);
      } else {
        mesh.setMatrixAt(id, this.zero);
      }
    }
    this.boxesDirty = true;
    this.buildRubble(st);
  }

  private buildRubble(st: SState) {
    this.clearRubble(st);
    const rb = this.boxes[st.root];
    const w = rb.maxX - rb.minX;
    const d = rb.maxZ - rb.minZ;
    const per = 2 * (w + d);
    const n = Math.round(Math.min(130, Math.max(36, per / 1.6)) * this.scale);
    const rng = new Rng(st.root * 7919 + 13);
    const tint = RUBBLE_TINTS[st.style];
    const sh = st.stump - st.ground;
    for (let k = 0; k < n; k++) {
      const slot = this.rubbleNext;
      this.rubbleNext = (this.rubbleNext + 1) % this.rubbleCap;
      this.rubbleOwner[slot] = st.root;
      st.rubble.push(slot);
      // Point on the footprint perimeter.
      let t = rng.next() * per;
      let x: number, z: number, nx: number, nz: number;
      if (t < w) { x = rb.minX + t; z = rb.minZ; nx = 0; nz = -1; }
      else if ((t -= w) < d) { x = rb.maxX; z = rb.minZ + t; nx = 1; nz = 0; }
      else if ((t -= d) < w) { x = rb.maxX - t; z = rb.maxZ; nx = 0; nz = 1; }
      else { t -= w; x = rb.minX; z = rb.maxZ - t; nx = -1; nz = 0; }
      const onTop = rng.chance(0.16);
      let y: number;
      let size: number;
      if (onTop) {
        const inw = rng.range(0.3, 3.5);
        x -= nx * inw; z -= nz * inw;
        size = rng.range(0.8, 2.2);
        y = st.stump + size * 0.15;
      } else {
        const out = Math.pow(rng.next(), 1.4) * 10;
        x += nx * out + rng.range(-1, 1);
        z += nz * out + rng.range(-1, 1);
        const f = Math.max(0, 1 - out / 10.5);
        size = rng.range(0.9, 3.4) * (0.6 + 0.6 * f);
        y = st.ground + sh * 0.55 * Math.pow(f, 1.6) * rng.range(0.6, 1.0) + size * 0.2;
      }
      this.q.setFromAxisAngle(this.ax.set(rng.range(-1, 1), rng.range(-1, 1), rng.range(-1, 1)).normalize(), rng.range(0, 6.28));
      this.s.set(size * rng.range(0.7, 1.3), size * rng.range(0.5, 0.9), size * rng.range(0.7, 1.3));
      this.m.compose(this.p.set(x, y, z), this.q, this.s);
      this.chunks.setMatrixAt(slot, this.m);
      const v = rng.range(0.55, 1.15);
      const burnt = rng.chance(0.3) ? 0.35 : 1;
      this.chunks.setColorAt(slot, this.col.setRGB(tint[0] * v * burnt, tint[1] * v * burnt, tint[2] * v * burnt));
    }
    this.chunksDirty = true;
    this.chunks.visible = true;
  }

  private clearRubble(st: SState) {
    for (const slot of st.rubble) {
      if (this.rubbleOwner[slot] !== st.root) continue;
      this.rubbleOwner[slot] = -1;
      this.chunks.setMatrixAt(slot, this.zero);
    }
    if (st.rubble.length) this.chunksDirty = true;
    st.rubble.length = 0;
  }

  private dustAt(st: SState, y: number, k: number) {
    const fx = this.o.fx;
    const w = st.maxX - st.minX, d = st.maxZ - st.minZ;
    let t = Math.random() * 2 * (w + d);
    let x: number, z: number, nx: number, nz: number;
    if (t < w) { x = st.minX + t; z = st.minZ; nx = 0; nz = -1; }
    else if ((t -= w) < d) { x = st.maxX; z = st.minZ + t; nx = 1; nz = 0; }
    else if ((t -= d) < w) { x = st.maxX - t; z = st.maxZ; nx = 0; nz = 1; }
    else { t -= w; x = st.minX; z = st.maxZ - t; nx = -1; nz = 0; }
    const sp = (6 + Math.random() * 10) * k;
    fx.spawn(FX_DUST, x, y, z, nx * sp + (Math.random() - 0.5) * 4, Math.random() * 3, nz * sp + (Math.random() - 0.5) * 4, 9 + Math.random() * 5, 8 + Math.random() * 6, 30 + Math.random() * 25 * k);
  }

  private dustBurst(st: SState, k: number) {
    const n = Math.round(46 * this.scale * k);
    const h = st.top - st.ground;
    for (let i = 0; i < n; i++) this.dustAt(st, st.ground + 1 + Math.random() * Math.min(h, 20) * (i % 3 === 0 ? 1 : 0.3), 1.2 * Math.max(k, 0.6));
  }

  private spawnDebris(st: SState, count: number, yTop?: number) {
    const top = yTop ?? st.top;
    for (let c = 0; c < count; c++) {
      const i = this.debrisNext;
      this.debrisNext = (this.debrisNext + 1) % this.debrisCap;
      const w = st.maxX - st.minX, d = st.maxZ - st.minZ;
      const face = Math.floor(Math.random() * 4);
      const u = Math.random();
      let x = st.minX + u * w, z = st.minZ + u * d, nx = 0, nz = 0;
      if (face === 0) { z = st.minZ - 0.5; nz = -1; }
      else if (face === 1) { z = st.maxZ + 0.5; nz = 1; }
      else if (face === 2) { x = st.minX - 0.5; nx = -1; }
      else { x = st.maxX + 0.5; nx = 1; }
      const y = st.stump + Math.random() * Math.max(1, top - st.stump);
      const sp = 2 + Math.random() * 7;
      this.dPos[i * 3] = x; this.dPos[i * 3 + 1] = y; this.dPos[i * 3 + 2] = z;
      this.dVel[i * 3] = nx * sp + (Math.random() - 0.5) * 3;
      this.dVel[i * 3 + 1] = Math.random() * 4;
      this.dVel[i * 3 + 2] = nz * sp + (Math.random() - 0.5) * 3;
      this.ax.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      this.dRot[i * 5] = this.ax.x; this.dRot[i * 5 + 1] = this.ax.y; this.dRot[i * 5 + 2] = this.ax.z;
      this.dRot[i * 5 + 3] = Math.random() * 6.28;
      this.dRot[i * 5 + 4] = 1 + Math.random() * 4;
      this.dSize[i] = 0.6 + Math.random() * 2.2;
      this.dState[i] = 1;
      const tint = RUBBLE_TINTS[st.style];
      const v = 0.5 + Math.random() * 0.6;
      this.chunks.setColorAt(this.rubbleCap + i, this.col.setRGB(tint[0] * v, tint[1] * v, tint[2] * v));
    }
    this.chunks.visible = true;
    this.chunksDirty = true;
  }

  private updateDebris(dt: number) {
    let any = false;
    for (let i = 0; i < this.debrisCap; i++) {
      const s = this.dState[i];
      if (s === 0) continue;
      any = true;
      const k3 = i * 3;
      let scale = this.dSize[i];
      if (s === 1) {
        this.dVel[k3 + 1] -= GRAV * dt;
        this.dPos[k3] += this.dVel[k3] * dt;
        this.dPos[k3 + 1] += this.dVel[k3 + 1] * dt;
        this.dPos[k3 + 2] += this.dVel[k3 + 2] * dt;
        this.dRot[i * 5 + 3] += this.dRot[i * 5 + 4] * dt;
        const gy = groundHeight(this.dPos[k3], this.dPos[k3 + 2]) + scale * 0.3;
        if (this.dPos[k3 + 1] <= gy) {
          this.dPos[k3 + 1] = gy;
          this.dState[i] = 2 + this.time; // rest start (offset by 2 to stay > 1)
        }
      } else {
        const rested = this.time - (s - 2);
        if (rested > 6) {
          this.dState[i] = 0;
          this.chunks.setMatrixAt(this.rubbleCap + i, this.zero);
          continue;
        }
        if (rested > 4) scale *= 1 - (rested - 4) / 2;
        else continue; // resting, matrix unchanged
      }
      this.q.setFromAxisAngle(this.ax.set(this.dRot[i * 5], this.dRot[i * 5 + 1], this.dRot[i * 5 + 2]), this.dRot[i * 5 + 3]);
      this.m.compose(this.p.set(this.dPos[k3], this.dPos[k3 + 1], this.dPos[k3 + 2]), this.q, this.s.setScalar(Math.max(scale, 0.001)));
      this.chunks.setMatrixAt(this.rubbleCap + i, this.m);
    }
    if (any) this.chunksDirty = true;
  }

  /** Emission points on a structure's facades (windows in the upper half). */
  private points(st: SState): Float32Array {
    if (st.pts) return st.pts;
    const rng = new Rng(st.root * 104729 + 7);
    const pts = new Float32Array(3 * 5);
    for (let k = 0; k < 3; k++) {
      const y = st.ground + (st.top - st.ground) * rng.range(0.4, 0.92);
      // Box containing y (setbacks are inset).
      let b = this.boxes[st.root];
      for (const id of st.members) {
        const o = this.boxes[id];
        if (y >= o.minY && y <= o.maxY) b = o;
      }
      if (k === 0) {
        // Roof vent: always visible from above, the plume rises straight off the top.
        let tb = this.boxes[st.root];
        for (const id of st.members) if (this.boxes[id].maxY > tb.maxY) tb = this.boxes[id];
        const x = tb.minX + (tb.maxX - tb.minX) * rng.range(0.3, 0.7);
        const z = tb.minZ + (tb.maxZ - tb.minZ) * rng.range(0.3, 0.7);
        pts.set([x, tb.maxY + 0.5, z, 0, 0], 0);
        continue;
      }
      const face = rng.int(0, 3);
      const u = rng.range(0.15, 0.85);
      let x = b.minX + u * (b.maxX - b.minX), z = b.minZ + u * (b.maxZ - b.minZ), nx = 0, nz = 0;
      if (face === 0) { z = b.minZ - 0.6; nz = -1; }
      else if (face === 1) { z = b.maxZ + 0.6; nz = 1; }
      else if (face === 2) { x = b.minX - 0.6; nx = -1; }
      else { x = b.maxX + 0.6; nx = 1; }
      pts.set([x, Math.min(y, b.maxY - 1), z, nx, nz], k * 5);
    }
    st.pts = pts;
    return pts;
  }

  private emit(dt: number, cam: THREE.Vector3) {
    // Pick the nearest structures that should smoke (bounded, no allocation).
    const pick = this.pick;
    pick.length = 0;
    for (const st of this.active) {
      const cx = (st.minX + st.maxX) / 2 - cam.x;
      const cz = (st.minZ + st.maxZ) / 2 - cam.z;
      const cy = (st.top + st.ground) / 2 - cam.y;
      st.dist2 = cx * cx + cy * cy + cz * cz;
      if (st.dist2 > 2600 * 2600) continue;
      if (pick.length < this.maxEmit) {
        pick.push(st);
      } else {
        let worst = 0;
        for (let j = 1; j < pick.length; j++) if (pick[j].dist2 > pick[worst].dist2) worst = j;
        if (st.dist2 < pick[worst].dist2) pick[worst] = st;
      }
    }
    const fx = this.o.fx;
    const k = this.scale;
    for (const st of pick) {
      if (st.collapsed) {
        if (st.anim >= 0) continue;
        // Lingering smoke column from the rubble.
        st.accCol += dt * 2.4 * k;
        while (st.accCol >= 1) {
          st.accCol -= 1;
          const x = st.minX + (st.maxX - st.minX) * (0.25 + Math.random() * 0.5);
          const z = st.minZ + (st.maxZ - st.minZ) * (0.25 + Math.random() * 0.5);
          fx.spawn(FX_SMOKE, x, st.stump + 1, z, (Math.random() - 0.5) * 2, 2 + Math.random() * 2, (Math.random() - 0.5) * 2, 11 + Math.random() * 5, 6 + Math.random() * 4, 26 + Math.random() * 14);
        }
        st.accEmber += dt * 1.5 * k;
        while (st.accEmber >= 1) {
          st.accEmber -= 1;
          const x = st.minX + (st.maxX - st.minX) * Math.random();
          const z = st.minZ + (st.maxZ - st.minZ) * Math.random();
          fx.spawn(FX_EMBER, x, st.stump + 1, z, (Math.random() - 0.5) * 3, 3 + Math.random() * 4, (Math.random() - 0.5) * 3, 2 + Math.random() * 2, 0.35, 0.2);
        }
        continue;
      }
      const pts = this.points(st);
      const heavy = st.frac >= 0.75;
      st.accSmoke += dt * (heavy ? 2.6 : 1.5) * 3 * k;
      while (st.accSmoke >= 1) {
        st.accSmoke -= 1;
        const o = Math.floor(Math.random() * 3) * 5;
        const sp = 1 + Math.random() * 1.5;
        fx.spawn(FX_SMOKE, pts[o], pts[o + 1], pts[o + 2], pts[o + 3] * sp, 1.5 + Math.random() * 2, pts[o + 4] * sp, 7 + Math.random() * 3, heavy ? 4 : 3, heavy ? 20 + Math.random() * 8 : 13 + Math.random() * 5);
      }
      if (!heavy) continue;
      st.accFire += dt * 5 * 3 * k;
      while (st.accFire >= 1) {
        st.accFire -= 1;
        const o = Math.floor(Math.random() * 3) * 5;
        fx.spawn(FX_FIRE, pts[o] + (Math.random() - 0.5) * 1.5, pts[o + 1] - 0.8, pts[o + 2] + (Math.random() - 0.5) * 1.5, pts[o + 3] * 1.2, 1 + Math.random(), pts[o + 4] * 1.2, 0.7 + Math.random() * 0.45, 2.2 + Math.random() * 1.2, 4 + Math.random() * 2);
      }
      st.accEmber += dt * 2.5 * 3 * k;
      while (st.accEmber >= 1) {
        st.accEmber -= 1;
        const o = Math.floor(Math.random() * 3) * 5;
        fx.spawn(FX_EMBER, pts[o], pts[o + 1], pts[o + 2], pts[o + 3] * 2 + (Math.random() - 0.5) * 3, 2 + Math.random() * 4, pts[o + 4] * 2 + (Math.random() - 0.5) * 3, 2 + Math.random() * 1.5, 0.3, 0.15);
      }
    }
  }

  dispose() {
    this.chunks.geometry.dispose();
    (this.chunks.material as THREE.Material).dispose();
    this.chunks.dispose();
  }
}
