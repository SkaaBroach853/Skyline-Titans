// Rooftop clutter on the city's buildings: parapets, stair/elevator
// housings, HVAC units, antenna masts and timber water tanks on old masonry
// blocks. VISUAL ONLY (no colliders). Grouped by destructible structure so a
// collapsing building takes its roof props with it (see setStructure).
import * as THREE from "three";
import { Rng, WORLD, structureOf, type Box, type CityLayout } from "@st/shared";
import { patchFog, type AtmoUniforms } from "./shaders";

type Q = "low" | "medium" | "high";

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

interface Inst {
  m: THREE.Matrix4;
  c: THREE.Color;
  root: number;
}

export class RoofProps {
  readonly objects: THREE.Object3D[] = [];
  private meshes: { mesh: THREE.InstancedMesh; base: Float32Array; byRoot: Map<number, number[]> }[] = [];

  constructor(city: CityLayout, quality: Q, atmo: AtmoUniforms) {
    const boxes = city.boxes;
    const rng = new Rng(WORLD.SEED + 4242);
    const low = quality === "low";
    const cubes: Inst[] = [];
    const tanks: Inst[] = [];
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const UP = new THREE.Vector3(0, 1, 0);
    const cube = (root: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, c: THREE.Color, ry = 0) => {
      q.setFromAxisAngle(UP, ry);
      cubes.push({ m: new THREE.Matrix4().compose(p.set(x, y + sy / 2, z), q, s.set(sx, sy, sz)), c, root });
    };

    const parapetC = (b: Box) => (b.style === 2 ? lin(0.3, 0.12, 0.07) : b.style === 5 ? lin(0.5, 0.45, 0.37) : b.style === 0 || b.style === 4 ? lin(0.12, 0.13, 0.14) : lin(0.38, 0.37, 0.35));
    const hvac = lin(0.42, 0.43, 0.44);
    const hvacDark = lin(0.2, 0.21, 0.22);
    const housing = lin(0.3, 0.29, 0.27);
    const mast = lin(0.25, 0.25, 0.26);
    const wood = lin(0.2, 0.12, 0.07);

    for (const b of boxes) {
      if (b.kind !== "building" && b.kind !== "setback") continue;
      if (b.style === 6 || b.style === 16) continue; // Apex Tower keeps its crown; houses have pitched roofs (districts.ts)
      const root = structureOf(b.id);
      if (root < 0) continue;
      // Skip roofs that carry another box (setback above).
      const covered = boxes.some(
        (o) => o !== b && Math.abs(o.minY - b.maxY) < 0.05 && o.minX < b.maxX - 1 && o.maxX > b.minX + 1 && o.minZ < b.maxZ - 1 && o.maxZ > b.minZ + 1,
      );
      const w = b.maxX - b.minX;
      const d = b.maxZ - b.minZ;
      const y = b.maxY;
      const cx = (b.minX + b.maxX) / 2;
      const cz = (b.minZ + b.maxZ) / 2;
      // Parapet: a low wall along the roof edge (thin, flush with the facade).
      const ph = b.style === 0 || b.style === 1 ? 0.55 : 0.95;
      const t = 0.3;
      const pc = parapetC(b);
      cube(root, cx, y, b.minZ + t / 2, w, ph, t, pc);
      cube(root, cx, y, b.maxZ - t / 2, w, ph, t, pc);
      cube(root, b.minX + t / 2, y, cz, t, ph, d - 2 * t, pc);
      cube(root, b.maxX - t / 2, y, cz, t, ph, d - 2 * t, pc);
      if (covered || w < 9 || d < 9) continue;
      // Usable roof area, inset from the parapet.
      const x0 = b.minX + 2.2;
      const x1 = b.maxX - 2.2;
      const z0 = b.minZ + 2.2;
      const z1 = b.maxZ - 2.2;
      const rx = () => rng.range(x0, x1);
      const rz = () => rng.range(z0, z1);
      // Stair / elevator housing.
      const hw = Math.min(7, w * 0.3);
      const hd = Math.min(5.5, d * 0.28);
      const hx = THREE.MathUtils.clamp(cx + rng.range(-w, w) * 0.18, x0 + hw / 2, x1 - hw / 2);
      const hz = THREE.MathUtils.clamp(cz + rng.range(-d, d) * 0.18, z0 + hd / 2, z1 - hd / 2);
      const hh = rng.range(2.8, 4.2);
      cube(root, hx, y, hz, hw, hh, hd, housing);
      cube(root, hx, y + hh, hz, hw + 0.3, 0.25, hd + 0.3, hvacDark);
      if (low) continue;
      // HVAC units.
      const n = Math.min(8, Math.floor((w * d) / 160) + 1);
      for (let k = 0; k < n; k++) {
        const ux = rx();
        const uz = rz();
        if (Math.abs(ux - hx) < hw / 2 + 1.5 && Math.abs(uz - hz) < hd / 2 + 1.5) continue;
        const big = rng.chance(0.35);
        const sx = big ? rng.range(2.4, 3.6) : rng.range(1.2, 1.8);
        const sz = big ? rng.range(1.8, 2.4) : rng.range(1.0, 1.4);
        const sy = big ? rng.range(1.4, 2.0) : rng.range(0.8, 1.2);
        const ry = rng.chance(0.5) ? 0 : Math.PI / 2;
        cube(root, ux, y, uz, sx, sy, sz, hvac, ry);
        if (big) cube(root, ux, y + sy, uz, sx * 0.55, 0.18, sz * 0.7, hvacDark, ry); // fan deck
      }
      // Antenna masts on tall towers.
      if (y > 60 && rng.chance(0.55)) {
        const mh = rng.range(6, 16);
        const ax = hx + (rng.chance(0.5) ? -1 : 1) * hw * 0.3;
        cube(root, ax, y + hh, hz, 0.18, mh, 0.18, mast);
        cube(root, ax, y + hh + mh * 0.6, hz, 1.2, 0.08, 0.08, mast);
        cube(root, ax, y + hh + mh * 0.6, hz, 0.08, 0.08, 1.2, mast);
      }
      // Timber water tanks on masonry mid-rises.
      if ((b.style === 2 || b.style === 5 || b.style === 3) && y < 90 && rng.chance(0.6)) {
        const tx = rx();
        const tz = rz();
        if (!(Math.abs(tx - hx) < hw / 2 + 2.5 && Math.abs(tz - hz) < hd / 2 + 2.5)) {
          const r = rng.range(1.5, 2.1);
          tanks.push({ m: new THREE.Matrix4().compose(p.set(tx, y, tz), q.setFromAxisAngle(UP, rng.range(0, 6.28)), s.set(r, r, r)), c: wood, root });
        }
      }
    }

    // Water tank prototype (unit radius): legs, timber barrel, hoops, conical cap.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, c: THREE.Color) => {
      const ni = g.index ? g.toNonIndexed() : g;
      if (ni !== g) g.dispose();
      for (const k of Object.keys(ni.attributes)) if (k !== "position" && k !== "normal") ni.deleteAttribute(k);
      const n = ni.attributes.position.count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.toArray(col, i * 3);
      ni.setAttribute("color", new THREE.BufferAttribute(col, 3));
      parts.push(ni);
    };
    const steel = lin(0.12, 0.12, 0.13);
    for (const [lx, lz] of [[0.6, 0.6], [-0.6, 0.6], [0.6, -0.6], [-0.6, -0.6]]) add(new THREE.BoxGeometry(0.09, 1.2, 0.09).translate(lx, 0.6, lz), steel);
    add(new THREE.BoxGeometry(1.5, 0.08, 1.5).translate(0, 1.22, 0), steel);
    add(new THREE.CylinderGeometry(1, 1, 1.9, 12, 1, true).translate(0, 2.2, 0), lin(1, 1, 1));
    for (const hy of [1.6, 2.2, 2.8]) add(new THREE.CylinderGeometry(1.02, 1.02, 0.05, 12, 1, true).translate(0, hy, 0), lin(0.15, 0.15, 0.16));
    add(new THREE.ConeGeometry(1.08, 0.75, 12, 1).translate(0, 3.52, 0), lin(0.55, 0.55, 0.56));
    const tankGeo = mergeSimple(parts);

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82, metalness: 0.05 });
    patchFog(mat, atmo, "roof");
    const tankMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.85, metalness: 0.05 });
    patchFog(tankMat, atmo, "tank");
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    boxGeo.deleteAttribute("uv");
    for (const [geo, m, list, name] of [
      [boxGeo, mat, cubes, "RoofProps"],
      [tankGeo, tankMat, tanks, "WaterTanks"],
    ] as const) {
      if (!list.length) {
        geo.dispose();
        continue;
      }
      const mesh = new THREE.InstancedMesh(geo, m, list.length);
      const byRoot = new Map<number, number[]>();
      list.forEach((it, i) => {
        mesh.setMatrixAt(i, it.m);
        mesh.setColorAt(i, it.c);
        let l = byRoot.get(it.root);
        if (!l) byRoot.set(it.root, (l = []));
        l.push(i);
      });
      mesh.name = name;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      mesh.frustumCulled = false;
      mesh.castShadow = quality === "high";
      mesh.receiveShadow = quality !== "low";
      mesh.matrixAutoUpdate = false;
      this.meshes.push({ mesh, base: Float32Array.from(mesh.instanceMatrix.array as Float32Array), byRoot });
      this.objects.push(mesh);
    }
  }

  /** Show/hide a structure's roof props (dy: vertical offset while it sinks/rises). */
  setStructure(root: number, visible: boolean, dy: number) {
    for (const { mesh, base, byRoot } of this.meshes) {
      const list = byRoot.get(root);
      if (!list) continue;
      const arr = mesh.instanceMatrix.array as Float32Array;
      for (const i of list) {
        for (let k = 0; k < 16; k++) arr[i * 16 + k] = visible ? base[i * 16 + k] : 0;
        if (visible) arr[i * 16 + 13] += dy;
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}

function mergeSimple(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0;
  for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array as Float32Array, o * 3);
    nrm.set(g.attributes.normal.array as Float32Array, o * 3);
    col.set(g.attributes.color.array as Float32Array, o * 3);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return out;
}
