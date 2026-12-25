// Street furniture for the city core: traffic signals that cycle at the core
// intersections (stop signs on the outskirts), street-name blades, sidewalk trees, benches, bins, hydrants,
// bus shelters, planters and newspaper boxes. VISUAL ONLY: nothing here has a
// collider, and nothing touches the shared city layout.
//
// Placement keeps clear of everything that moves on the streets: traffic
// lanes (3.6 m from the street centre), parked cars (~7.6 m), lamps at the
// curb (10 m) and the pedestrian walkway (11 m). Furniture stands on the
// back half of the sidewalk (11.6-12.8 m); signal poles stand on the corner
// sidewalk at (12.3, 12.3) with their mast arm reaching over the lane.
//
// Everything is merged per 5x5 city chunk (one draw call each, signal lamps
// included) and chunks farther than a quality-dependent distance are hidden: the
// props are sub-pixel from there anyway.
import * as THREE from "three";
import { Rng, SIGNAL, WORLD, groundHeight, hasSignal, type CityLayout } from "@st/shared";
import { patchFog, type AtmoUniforms } from "./shaders";

type Q = "low" | "medium" | "high";

interface Proto {
  p: Float32Array;
  n: Float32Array;
}

function proto(g: THREE.BufferGeometry): Proto {
  const ni = g.index ? g.toNonIndexed() : g;
  ni.computeVertexNormals();
  const out = {
    p: Float32Array.from(ni.attributes.position.array as Float32Array),
    n: Float32Array.from(ni.attributes.normal.array as Float32Array),
  };
  if (ni !== g) ni.dispose();
  g.dispose();
  return out;
}

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

const NO_SIG: [number, number] = [-1, 0];

/** Synced match clock (s) that drives the traffic lights; the game sets it every frame. */
export const SIGNAL_CLOCK = { value: 0 };

/** Growable world-space geometry with colours (and the signal attribute). */
class Acc {
  pos: number[] = [];
  nrm: number[] = [];
  col: number[] = [];
  sig: number[] = [];
  private v = new THREE.Vector3();
  private nm = new THREE.Matrix3();

  add(pr: Proto, m: THREE.Matrix4, c: THREE.Color, sig: [number, number] = NO_SIG) {
    this.nm.getNormalMatrix(m);
    const v = this.v;
    const cnt = pr.p.length / 3;
    for (let i = 0; i < cnt; i++) {
      v.fromArray(pr.p, i * 3).applyMatrix4(m);
      this.pos.push(v.x, v.y, v.z);
      v.fromArray(pr.n, i * 3).applyMatrix3(this.nm).normalize();
      this.nrm.push(v.x, v.y, v.z);
      this.col.push(c.r, c.g, c.b);
      this.sig.push(sig[0], sig[1]);
    }
  }

  geometry(): THREE.BufferGeometry | null {
    if (!this.pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aSig", new THREE.Float32BufferAttribute(this.sig, 2));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

// Palette (linear).
const C = {
  pole: lin(0.07, 0.075, 0.08),
  head: lin(0.018, 0.018, 0.02),
  plate: lin(0.03, 0.03, 0.032),
  sign: lin(0.02, 0.16, 0.06),
  wood: lin(0.2, 0.11, 0.05),
  iron: lin(0.025, 0.027, 0.03),
  bin: lin(0.02, 0.06, 0.035),
  hydrant: lin(0.45, 0.04, 0.02),
  hydCap: lin(0.5, 0.45, 0.4),
  glass: lin(0.05, 0.08, 0.09),
  steel: lin(0.32, 0.33, 0.35),
  ad: lin(0.75, 0.68, 0.55),
  concrete: lin(0.3, 0.29, 0.27),
  soil: lin(0.05, 0.035, 0.02),
  trunk: lin(0.08, 0.055, 0.035),
  news: [lin(0.5, 0.05, 0.03), lin(0.04, 0.12, 0.4), lin(0.55, 0.4, 0.04)],
  leaf: [lin(0.07, 0.15, 0.035), lin(0.09, 0.17, 0.04), lin(0.06, 0.13, 0.035), lin(0.13, 0.16, 0.04)],
  stopBlue: lin(0.03, 0.1, 0.45),
  stop: lin(0.55, 0.02, 0.02),
  white: lin(0.8, 0.8, 0.8),
};

export class StreetDetail {
  readonly objects: THREE.Object3D[] = [];
  private chunks: { mesh: THREE.Object3D[]; box: THREE.Box3 }[] = [];
  private hideDist: number;

  constructor(city: CityLayout, quality: Q, atmo: AtmoUniforms) {
    this.hideDist = quality === "low" ? 280 : quality === "medium" ? 340 : 520;
    const BOX = proto(new THREE.BoxGeometry(1, 1, 1));
    const CYL6 = proto(new THREE.CylinderGeometry(1, 1, 1, 6, 1));
    const CYL6O = proto(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true));
    const CYL5O = proto(new THREE.CylinderGeometry(1, 1, 1, 5, 1, true));
    const ICO = proto(new THREE.IcosahedronGeometry(1, 0));
    const DISC = proto(new THREE.CircleGeometry(1, 8).rotateY(Math.PI)); // faces local -Z
    const OCT = proto(new THREE.CircleGeometry(1, 8, Math.PI / 8).rotateY(Math.PI));
    const QUAD = proto(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)); // faces +Y
    const high = quality === "high";

    const NC = 5;
    const span = (2 * WORLD.CITY + 40) / NC;
    const solid: Acc[] = Array.from({ length: NC * NC }, () => new Acc());
    const lamps = solid;
    const chunkOf = (x: number, z: number) => {
      const i = Math.min(NC - 1, Math.max(0, Math.floor((x + WORLD.CITY + 20) / span)));
      const j = Math.min(NC - 1, Math.max(0, Math.floor((z + WORLD.CITY + 20) / span)));
      return i * NC + j;
    };

    const park = city.park;
    const inPark = (x: number, z: number) => x > park.minX - 9 && x < park.maxX + 9 && z > park.minZ - 9 && z < park.maxZ + 9;
    const lim = WORLD.CITY + 6;
    const okGround = (x: number, z: number) =>
      Math.abs(x) < lim && Math.abs(z) < lim && !inPark(x, z) && Math.abs(groundHeight(x, z)) < 0.25;

    const base = new THREE.Matrix4();
    const loc = new THREE.Matrix4();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    const UP = new THREE.Vector3(0, 1, 0);
    let target: Acc = solid[0];
    let lampTarget: Acc = lamps[0];
    /** Part in the current local frame (base): centre, size, extra yaw. */
    const part = (pr: Proto, x: number, y: number, z: number, sx: number, sy: number, sz: number, c: THREE.Color, ry = 0) => {
      q.setFromAxisAngle(UP, ry);
      loc.compose(p.set(x, y, z), q, s.set(sx, sy, sz));
      m.multiplyMatrices(base, loc);
      target.add(pr, m, c);
    };
    const lampPart = (x: number, y: number, z: number, r: number, slot: number, axis: number) => {
      loc.compose(p.set(x, y, z), q.identity(), s.set(r, r, 1));
      m.multiplyMatrices(base, loc);
      lampTarget.add(DISC, m, C.head, [slot, axis]);
    };
    const streets = city.streets;
    const rng = new Rng(WORLD.SEED + 977);
    const low = quality === "low";

    // ------------------------------------------------ traffic signals
    // Signalised intersections in the busy core; stop signs on the outskirts.
    for (const X of streets) {
      for (const Z of streets) {
        if (!okGround(X, Z)) continue;
        // same rule the traffic AI uses (shared/src/sim/traffic.ts)
        const signals = hasSignal(X, Z);
        for (let k = 0; k < 4; k++) {
          const th = (k * Math.PI) / 2;
          const c = Math.cos(th);
          const sn = Math.sin(th);
          // Corner (-12.3, +12.3) rotated by k quarter turns.
          const cu = -12.3;
          const cw = 12.3;
          const wx = X + cu * c + cw * sn;
          const wz = Z - cu * sn + cw * c;
          if (!okGround(wx, wz)) continue;
          base.makeRotationY(th).setPosition(X, 0, Z);
          const ck = chunkOf(wx, wz);
          target = solid[ck];
          lampTarget = lamps[ck];
          if (!signals) {
            // Stop sign facing the approaching traffic (on its right, near side).
            const su = -10.0;
            const sw = -12.6;
            part(CYL5O, su, 1.2, sw, 0.035, 2.4, 0.035, C.steel);
            part(OCT, su, 2.45, sw - 0.03, 0.38, 0.38, 1, C.stop);
            part(OCT, su, 2.45, sw - 0.02, 0.4, 0.4, 1, C.white);
            part(OCT, su, 2.45, sw - 0.01, 0.4, 0.4, 1, C.steel, Math.PI);
            continue;
          }
          const axis = k % 2 === 0 ? 1 : 0; // head faces -w: controls flow along w
          part(CYL6, cu, 0.2, cw, 0.24, 0.4, 0.24, C.pole);
          part(CYL6O, cu, 3.15, cw, 0.12, 6.3, 0.12, C.pole);
          // Mast arm over the right-hand lane of the approaching traffic.
          part(BOX, (cu - 2.4) / 2, 6.0, cw, Math.abs(cu) - 2.4 + 0.1, 0.12, 0.12, C.pole);
          const hu = -3.6;
          part(BOX, hu, 5.35, cw, 0.36, 1.0, 0.26, C.head);
          part(BOX, hu, 5.35, cw + 0.14, 0.62, 1.24, 0.025, C.plate);
          for (let sl = 0; sl < 3; sl++) {
            const y = 5.35 + 0.31 - sl * 0.31;
            if (high) part(BOX, hu, y + 0.13, cw - 0.2, 0.27, 0.025, 0.16, C.head); // visor
            lampPart(hu, y, cw - 0.135, 0.105, sl, axis);
          }
          // Street-name blades (one per street).
          if (k % 2 === 0) {
            part(BOX, cu + 0.62, 4.15, cw, 1.15, 0.22, 0.025, C.sign);
            part(BOX, cu, 4.4, cw - 0.62, 0.025, 0.22, 1.15, C.sign);
          }
          if (!low) {
            // Near-side head on the pole for the cross street (faces -u).
            part(BOX, cu + 0.32, 3.4, cw, 0.26, 0.95, 0.34, C.head);
            base.multiply(loc.makeTranslation(cu + 0.32, 3.4, cw)).multiply(m.makeRotationY(Math.PI / 2));
            for (let sl = 0; sl < 3; sl++) lampPart(0, 0.3 - sl * 0.3, -0.135, 0.1, sl, 1 - axis);
          }
        }
      }
    }

    // ------------------------------------------------ sidewalk furniture
    const treeChance = low ? 0.3 : 0.8;
    const a = 0;
    const b = 0;
    const tree = () => {
      const k = rng.next();
      const hgt = 6.2 + 2.2 * k;
      part(QUAD, a, 0.03, b, 1.3, 1, 1.3, C.iron); // tree-pit grate
      part(CYL5O, a, hgt * 0.3, b, 0.13, hgt * 0.6, 0.13, C.trunk);
      const leaf = C.leaf[Math.floor(rng.next() * C.leaf.length)];
      const r = 1.45 + 0.35 * k;
      part(ICO, a, hgt * 0.68, b - 0.15, r, r * 1.25, r * 0.95, leaf, k * 3);
      if (high) part(ICO, a + 0.35 * (k - 0.5), hgt * 0.9, b - 0.3, r * 0.72, r * 0.8, r * 0.7, leaf, k * 5 + 1);
    };
    const bench = () => {
      part(BOX, a, 0.45, b, 1.8, 0.07, 0.48, C.wood);
      part(BOX, a, 0.78, b + 0.24, 1.8, 0.4, 0.05, C.wood);
      for (const e of [-0.75, 0.75]) part(BOX, a + e, 0.4, b + 0.05, 0.07, 0.8, 0.5, C.iron);
    };
    const bin = () => {
      part(CYL6, a, 0.45, b, 0.27, 0.9, 0.27, C.bin);
    };
    const hydrant = () => {
      part(CYL6, a, 0.34, b, 0.13, 0.68, 0.13, C.hydrant);
      part(BOX, a, 0.45, b, 0.38, 0.08, 0.08, C.hydCap);
    };
    const shelter = () => {
      const w = 3.6;
      part(BOX, a, 2.45, b, w + 0.2, 0.08, 1.4, C.steel);
      part(BOX, a, 1.25, b + 0.6, w, 2.2, 0.04, C.glass);
      for (const e of [-w / 2, w / 2]) {
        part(BOX, a + e, 1.22, b + 0.6, 0.07, 2.45, 0.07, C.steel);
        part(BOX, a + e, 1.22, b - 0.6, 0.07, 2.45, 0.07, C.steel);
      }
      part(BOX, a + w / 2, 1.3, b, 0.05, 1.7, 1.15, C.ad); // lit ad panel
      part(BOX, a - 0.2, 0.46, b + 0.38, 2.4, 0.06, 0.4, C.steel); // bench
      // Stop pole with its sign.
      part(CYL5O, a - w / 2 - 0.9, 1.4, b - 0.55, 0.04, 2.8, 0.04, C.steel);
      part(BOX, a - w / 2 - 0.9, 2.65, b - 0.55, 0.45, 0.45, 0.03, C.stopBlue);
    };
    const planter = () => {
      part(BOX, a, 0.3, b, 1.4, 0.6, 1.0, C.concrete);
      part(QUAD, a, 0.61, b, 1.25, 1, 0.85, C.soil);
      const leaf = C.leaf[Math.floor(rng.next() * C.leaf.length)];
      part(ICO, a - 0.3, 0.85, b, 0.45, 0.4, 0.4, leaf);
      part(ICO, a + 0.32, 0.8, b + 0.05, 0.4, 0.35, 0.38, leaf, 1);
    };
    const newsBox = () => {
      part(BOX, a, 0.55, b, 0.5, 1.0, 0.45, C.news[Math.floor(rng.next() * 3)]);
      part(BOX, a, 0.72, b - 0.23, 0.38, 0.32, 0.02, C.glass);
    };

    const B = WORLD.BLOCK;
    for (const st of streets) {
      for (let i = 0; i < streets.length - 1; i++) {
        const a0 = streets[i];
        for (const side of [-1, 1]) {
          for (const alongX of [true, false]) {
            // Local frame: origin on the street centre line at the segment start,
            // +Z toward the buildings, +X along the street.
            const ox = alongX ? 0 : side;
            const oz = alongX ? side : 0;
            const sx = alongX ? a0 : st;
            const sz = alongX ? st : a0;
            const mid = { x: sx + (alongX ? B / 2 : ox * 12), z: sz + (alongX ? oz * 12 : B / 2) };
            if (!okGround(mid.x, mid.z)) continue;
            const wpt = (t: number, lat: number) => ({ x: alongX ? sx + t : sx + ox * lat, z: alongX ? sz + oz * lat : sz + t });
            /** Set the local frame at segment offset t, lateral lat (+Z toward the buildings); false if off the city ground. */
            const at = (t: number, lat: number) => {
              const w = wpt(t, lat);
              if (!okGround(w.x, w.z)) return false;
              base.makeRotationY(Math.atan2(ox, oz)).setPosition(w.x, 0, w.z);
              const k = chunkOf(w.x, w.z);
              target = solid[k];
              lampTarget = lamps[k];
              return true;
            };
            const shelterHere = rng.chance(low ? 0.1 : 0.17);
            for (const t of [20, 33, 46, 59]) {
              if (shelterHere && (t === 33 || t === 46)) continue;
              if (rng.chance(treeChance) && at(t, 11.9)) tree();
            }
            if (shelterHere && at(40, 12.05)) shelter();
            if (rng.chance(low ? 0.35 : 0.65)) {
              const t = rng.chance(0.5) ? 26.5 : 52.5;
              if (at(t, 12.35)) {
                bench();
                if ((!low || rng.chance(0.5)) && at(t + 1.9, 12.45)) bin();
              }
            }
            if (rng.chance(low ? 0.25 : 0.5) && at(16, 11.85)) hydrant();
            if (!low && rng.chance(0.3) && at(64, 12.3)) planter();
            if (!low && rng.chance(0.22) && at(15.5, 12.5)) newsBox();
          }
        }
      }
    }

    // ------------------------------------------------ meshes
    // One draw per chunk: signal lamps share the furniture material and are
    // told apart by aSig (slot 0-2 = red/amber/green, -1 = not a lamp).
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.25 });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSigT = SIGNAL_CLOCK;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec2 aSig;\nuniform float uSigT;\nvarying vec3 vStSig;")
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vStSig = vec3(0.0);
          if (aSig.x > -0.5) {
            // Signal phase per intersection: the same formula as signalState()
            // in shared/src/sim/traffic.ts, driven by the synced match clock.
            vec2 cell = floor((position.xz + 40.0) / 80.0);
            float ph = fract(cell.x * 0.618034 + cell.y * 0.414214);
            float t = fract(uSigT / ${SIGNAL.PERIOD.toFixed(1)} + ph);
            float sph = aSig.y > 0.5 ? t : fract(t + 0.5);
            float slot = aSig.x;
            float on = slot < 0.5 ? step(${SIGNAL.AMBER.toFixed(3)}, sph)
                     : slot < 1.5 ? step(${SIGNAL.GREEN.toFixed(3)}, sph) * (1.0 - step(${SIGNAL.AMBER.toFixed(3)}, sph))
                     : 1.0 - step(${SIGNAL.GREEN.toFixed(3)}, sph);
            vec3 c = slot < 0.5 ? vec3(6.0, 0.15, 0.05) : slot < 1.5 ? vec3(6.0, 2.3, 0.12) : vec3(0.2, 5.0, 2.3);
            vStSig = c * mix(0.01, 1.0, on);
          }`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vStSig;")
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vStSig;");
    };
    mat.customProgramCacheKey = () => "st-street";
    patchFog(mat, atmo, "street");

    for (let k = 0; k < NC * NC; k++) {
      const g = solid[k].geometry();
      if (!g) continue;
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = "StreetFurniture";
      mesh.castShadow = quality === "high";
      mesh.receiveShadow = quality !== "low";
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.objects.push(mesh);
      this.chunks.push({ mesh: [mesh], box: g.boundingBox!.clone() });
    }
  }

  /** Hide chunks that are too far away to matter. */
  update(cam: THREE.Vector3) {
    for (const c of this.chunks) {
      const vis = c.box.distanceToPoint(cam) < this.hideDist;
      for (const o of c.mesh) o.visible = vis;
    }
  }
}
