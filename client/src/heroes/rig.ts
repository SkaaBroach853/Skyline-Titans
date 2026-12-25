// Rigid-skinned procedural rigs. Parts are authored per bone in the rest pose,
// merged per material into ONE shared BufferGeometry (vertex colours carry the
// paint), and every instance binds those shared geometries to its own
// Skeleton. A whole hero therefore costs a handful of draw calls.

import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { fallbackEnv } from "./env";
import { addRim } from "../engine/rim";
import { type Geo, type TF, xf } from "./geom";

export type MatKey = "suit" | "metal" | "clear" | "glow" | "glow2" | "team";
export const MAT_KEYS: readonly MatKey[] = ["suit", "metal", "clear", "glow", "glow2", "team"];
/** [boneA, weightA, boneB, weightB] */
export type Weights = [number, number, number, number];

export interface BoneDef {
  name: string;
  parent: number;
  pos: THREE.Vector3;
}

export interface RigTemplate {
  bones: BoneDef[];
  geoms: Partial<Record<MatKey, THREE.BufferGeometry>>;
  /** Nominal height (top of head) before the per-model scale. */
  top: number;
}

const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class RigBuilder {
  readonly bones: BoneDef[] = [];
  private readonly world: THREE.Vector3[] = [];
  private readonly scl: number[] = [];
  private readonly parts = new Map<MatKey, THREE.BufferGeometry[]>();

  constructor(readonly g: Geo) {}

  /** Add a bone. `scale` pre-scales every part authored on it (head size, fist size). */
  bone(name: string, parent: string | null, x: number, y: number, z: number, scale = 1): void {
    const pi = parent === null ? -1 : this.idx(parent);
    const pos = new THREE.Vector3(x, y, z);
    this.bones.push({ name, parent: pi, pos });
    const w = pos.clone();
    if (pi >= 0) w.add(this.world[pi]);
    this.world.push(w);
    this.scl.push(scale);
  }

  has(name: string): boolean {
    return this.bones.some((b) => b.name === name);
  }

  idx(name: string): number {
    const i = this.bones.findIndex((b) => b.name === name);
    if (i < 0) throw new Error(`rig: unknown bone ${name}`);
    return i;
  }

  /** Rest-pose world position of a bone. */
  rest(name: string): THREE.Vector3 {
    return this.world[this.idx(name)].clone();
  }

  /** Add a rigid part in bone-local rest coordinates. */
  add(mat: MatKey, bone: string, geom: THREE.BufferGeometry, color: THREE.ColorRepresentation, t?: TF): void {
    const i = this.idx(bone);
    xf(geom, t);
    const s = this.scl[i];
    if (s !== 1) geom.scale(s, s, s);
    const w = this.world[i];
    geom.translate(w.x, w.y, w.z);
    this.push(mat, geom, color, (_p, out) => {
      out[0] = i;
      out[1] = 1;
      out[2] = 0;
      out[3] = 0;
    });
  }

  /** Add a part in world rest coordinates with custom (smooth) weights. */
  addW(
    mat: MatKey,
    geom: THREE.BufferGeometry,
    color: THREE.ColorRepresentation,
    fn: (p: THREE.Vector3, out: Weights) => void,
  ): void {
    this.push(mat, geom, color, fn);
  }

  private push(
    mat: MatKey,
    geom: THREE.BufferGeometry,
    color: THREE.ColorRepresentation,
    fn: (p: THREE.Vector3, out: Weights) => void,
  ): void {
    const g = geom.index ? geom.toNonIndexed() : geom;
    if (g !== geom) geom.dispose();
    for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
    if (!g.getAttribute("normal")) g.computeVertexNormals();
    g.morphAttributes = {};
    g.clearGroups();
    const pos = g.getAttribute("position");
    const n = pos.count;
    _c.set(color);
    const col = new Float32Array(n * 3);
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    const w: Weights = [0, 1, 0, 0];
    for (let v = 0; v < n; v++) {
      col[v * 3] = _c.r;
      col[v * 3 + 1] = _c.g;
      col[v * 3 + 2] = _c.b;
      _v.fromBufferAttribute(pos, v);
      fn(_v, w);
      si[v * 4] = w[0];
      sw[v * 4] = w[1];
      si[v * 4 + 1] = w[2];
      sw[v * 4 + 1] = w[3];
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4));
    g.setAttribute("skinWeight", new THREE.BufferAttribute(sw, 4));
    let list = this.parts.get(mat);
    if (!list) {
      list = [];
      this.parts.set(mat, list);
    }
    list.push(g);
  }

  build(top: number): RigTemplate {
    const geoms: Partial<Record<MatKey, THREE.BufferGeometry>> = {};
    for (const [k, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      for (const l of list) l.dispose();
      if (!merged) continue;
      const m = mergeVertices(merged, 1e-5);
      merged.dispose();
      m.computeBoundingSphere();
      geoms[k] = m;
    }
    this.parts.clear();
    return { bones: this.bones.map((b) => ({ name: b.name, parent: b.parent, pos: b.pos.clone() })), geoms, top };
  }
}

export interface RigInstance {
  bones: THREE.Bone[];
  byName: Map<string, THREE.Bone>;
  skeleton: THREE.Skeleton;
  meshes: Partial<Record<MatKey, THREE.SkinnedMesh>>;
}

/**
 * Create bones + skinned meshes under `holder`. `holder` must not be parented
 * yet and must have an identity transform (the scale is applied afterwards).
 */
export function instantiate(
  tpl: RigTemplate,
  holder: THREE.Object3D,
  mats: Partial<Record<MatKey, THREE.Material>>,
  sphere: THREE.Sphere,
): RigInstance {
  const bones = tpl.bones.map((d) => {
    const b = new THREE.Bone();
    b.name = d.name;
    b.position.copy(d.pos);
    return b;
  });
  tpl.bones.forEach((d, i) => (d.parent >= 0 ? bones[d.parent] : holder).add(bones[i]));
  holder.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  const meshes: Partial<Record<MatKey, THREE.SkinnedMesh>> = {};
  const ident = new THREE.Matrix4();
  for (const k of MAT_KEYS) {
    const g = tpl.geoms[k];
    const m = mats[k];
    if (!g || !m) continue;
    const sm = new THREE.SkinnedMesh(g, m);
    sm.name = k;
    sm.boundingSphere = sphere.clone();
    holder.add(sm);
    sm.bind(skeleton, ident);
    sm.castShadow = k === "suit" || k === "metal" || k === "clear";
    sm.receiveShadow = k === "suit" || k === "metal";
    meshes[k] = sm;
  }
  const byName = new Map<string, THREE.Bone>();
  for (const b of bones) byName.set(b.name, b);
  return { bones, byName, skeleton, meshes };
}

export interface MatSpec {
  rough?: number;
  metal?: number;
  /** Colour multiplier (suit/metal/clear) or glow colour (glow/glow2). */
  color?: string;
  /** Emissive intensity for glow materials. */
  ei?: number;
  opacity?: number;
  emissive?: string;
  /** Reflection strength of the fallback environment (suit/metal/clear). */
  env?: number;
}

export function makeMat(key: MatKey, spec: MatSpec = {}): THREE.MeshStandardMaterial {
  if (key === "glow" || key === "glow2") {
    const c = new THREE.Color(spec.color ?? "#ffffff");
    return new THREE.MeshStandardMaterial({
      color: c.clone().multiplyScalar(0.35),
      emissive: c,
      emissiveIntensity: spec.ei ?? 2.2,
      roughness: 0.4,
      metalness: 0,
      transparent: spec.opacity !== undefined && spec.opacity < 1,
      opacity: spec.opacity ?? 1,
    });
  }
  if (key === "team") {
    return new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
  }
  const m = new THREE.MeshStandardMaterial({
    vertexColors: true,
    color: spec.color ?? "#ffffff",
    roughness: spec.rough ?? (key === "metal" ? 0.32 : key === "clear" ? 0.12 : 0.62),
    metalness: spec.metal ?? (key === "metal" ? 0.55 : key === "clear" ? 0.1 : 0.08),
    emissive: spec.emissive ?? "#000000",
    emissiveIntensity: 1,
  });
  const env = fallbackEnv();
  if (env) {
    m.envMap = env;
    m.envMapIntensity = spec.env ?? (key === "metal" ? 0.85 : key === "clear" ? 1 : 0.3);
  }
  if (key === "clear") {
    m.transparent = true;
    m.opacity = spec.opacity ?? 0.78;
  }
  return addRim(m, key === "clear" ? 0.16 : key === "metal" ? 0.34 : 0.28);
}
