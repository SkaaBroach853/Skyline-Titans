// Instanced props and secondary scenery for the city environment: trees,
// street lamps, bridge cables/railings and small emissive lights (lamp
// lenses, aviation lights, the Apex beacon). Every builder returns
// ready-to-add meshes with frozen matrices; the caller owns disposal (it
// traverses its root group). Cars are dynamic vehicles rendered elsewhere;
// the distant landscape lives in farland.ts.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Rng, WORLD, type CityLayout, type Box } from "@st/shared";
import { patchFog, type AtmoUniforms } from "./shaders";

export type PropQuality = "low" | "medium" | "high";

/** Strip to position+normal(+color), non-indexed, so parts can be merged. */
function prep(geo: THREE.BufferGeometry, color?: THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  for (const name of Object.keys(g.attributes)) {
    if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  }
  if (color) {
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) color.toArray(arr, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  }
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const m = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!m) throw new Error("Environment: geometry merge failed");
  return m;
}

function freeze(o: THREE.Object3D) {
  o.matrixAutoUpdate = false;
  o.updateMatrix();
}

function finishInstanced(mesh: THREE.InstancedMesh, castShadow: boolean, receiveShadow: boolean) {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  freeze(mesh);
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

// ---------------------------------------------------------------- trees
function deciduousGeometry(detail: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const blobs: [number, number, number, number][] = detail > 0
    ? [
        [0, 4.6, 0, 1.95],
        [0.9, 4.1, 0.6, 1.5],
        [-0.7, 5.3, -0.4, 1.45],
      ]
    : [
        [0, 4.6, 0, 1.9],
        [0.9, 4.0, 0.5, 1.45],
        [-0.8, 4.2, -0.4, 1.5],
        [0.1, 5.6, -0.2, 1.3],
      ];
  for (const [x, y, z, r] of blobs) {
    const g = new THREE.IcosahedronGeometry(r, detail);
    // Deterministic, position-hashed jitter keeps shared corners watertight.
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      const h = Math.sin(vx * 12.9898 + vy * 78.233 + vz * 37.719) * 43758.5453;
      const j = 1 + ((h - Math.floor(h)) - 0.5) * 0.28;
      p.setXYZ(i, vx * j + x, vy * j * 0.85 + y, vz * j + z);
    }
    g.computeVertexNormals();
    parts.push(prep(g));
  }
  return merge(parts);
}

function coniferGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tiers: [number, number, number][] = [
    [2.3, 4.2, 4.0],
    [1.75, 3.4, 6.1],
    [1.1, 2.7, 7.9],
  ];
  for (const [r, h, y] of tiers) {
    const g = new THREE.ConeGeometry(r, h, 7, 1);
    g.translate(0, y, 0);
    parts.push(prep(g));
  }
  return merge(parts);
}

export function buildTrees(city: CityLayout, quality: PropQuality, atmo: AtmoUniforms): THREE.Object3D[] {
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.3, 4.2, 6, 1);
  trunkGeo.translate(0, 2.1, 0);
  const trunkG = prep(trunkGeo);
  const decGeo = deciduousGeometry(quality === "high" ? 1 : 0);
  const conGeo = coniferGeometry();

  const rng = new Rng(WORLD.SEED + 31);
  const list = quality === "low" ? city.trees.filter((_, i) => i % 2 === 0) : city.trees;
  const dec: { t: (typeof list)[number]; c: THREE.Color }[] = [];
  const con: { t: (typeof list)[number]; c: THREE.Color }[] = [];
  const park = city.park;
  for (const t of list) {
    const inPark = t.x > park.minX - 10 && t.x < park.maxX + 10 && t.z > park.minZ - 10 && t.z < park.maxZ + 10;
    const conifer = !inPark && rng.chance(0.62);
    const k = rng.next();
    if (conifer) {
      con.push({ t, c: lin(0.03 + 0.03 * k, 0.07 + 0.04 * k, 0.035 + 0.01 * k) });
    } else {
      const autumn = rng.chance(0.12);
      const c = autumn ? lin(0.22 + 0.1 * k, 0.16 + 0.05 * k, 0.03) : lin(0.06 + 0.06 * k, 0.12 + 0.06 * k, 0.03 + 0.02 * k);
      dec.push({ t, c });
    }
  }

  const trunkMat = new THREE.MeshStandardMaterial({ color: lin(0.09, 0.06, 0.04), roughness: 0.95 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, flatShading: true });
  patchFog(trunkMat, atmo, "trunk");
  patchFog(leafMat, atmo, "leaf");
  const trunks = new THREE.InstancedMesh(trunkG, trunkMat, list.length);
  const decMesh = new THREE.InstancedMesh(decGeo, leafMat, Math.max(1, dec.length));
  const conMesh = new THREE.InstancedMesh(conGeo, leafMat, Math.max(1, con.length));
  decMesh.count = dec.length;
  conMesh.count = con.length;

  let ti = 0;
  const place = (mesh: THREE.InstancedMesh, arr: typeof dec) => {
    arr.forEach(({ t, c }, i) => {
      tmpQ.setFromAxisAngle(UP, t.r);
      tmpP.set(t.x, t.y - 0.4, t.z);
      tmpS.setScalar(t.s);
      tmpM.compose(tmpP, tmpQ, tmpS);
      mesh.setMatrixAt(i, tmpM);
      mesh.setColorAt(i, c);
      trunks.setMatrixAt(ti++, tmpM);
    });
  };
  place(decMesh, dec);
  place(conMesh, con);
  trunks.count = ti;
  finishInstanced(trunks, true, true);
  finishInstanced(decMesh, true, true);
  finishInstanced(conMesh, true, true);
  return [trunks, decMesh, conMesh];
}

// ---------------------------------------------------------------- lamps
export interface GlowInstance {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  ry: number;
  color: THREE.Color;
  /** Box the light sits on (aviation lights), for hiding on collapse. */
  box?: number;
}

export function buildLamps(city: CityLayout, quality: PropQuality, glows: GlowInstance[], atmo: AtmoUniforms): THREE.Object3D[] {
  // Pole with an arm reaching over the street along local +Z.
  const parts = [
    new THREE.CylinderGeometry(0.11, 0.16, 7.6, 5, 1, true).translate(0, 3.8, 0),
    new THREE.CylinderGeometry(0.22, 0.26, 0.6, 5, 1, true).translate(0, 0.3, 0),
    new THREE.BoxGeometry(0.12, 0.12, 2.3).translate(0, 7.45, 1.1),
    new THREE.BoxGeometry(0.5, 0.2, 0.95).translate(0, 7.45, 2.35),
  ].map((g) => prep(g));
  const geo = merge(parts);
  const mat = new THREE.MeshStandardMaterial({ color: lin(0.03, 0.035, 0.04), roughness: 0.5, metalness: 0.6 });
  patchFog(mat, atmo, "lamp");
  const mesh = new THREE.InstancedMesh(geo, mat, city.lamps.length);
  const warm = lin(2.4, 1.7, 0.95);
  city.lamps.forEach((l, i) => {
    tmpQ.setFromAxisAngle(UP, l.r);
    tmpP.set(l.x, l.y, l.z);
    tmpM.compose(tmpP, tmpQ, tmpS.setScalar(1));
    mesh.setMatrixAt(i, tmpM);
    // Lens under the head (head centre is at local z = 2.35).
    glows.push({
      x: l.x + Math.sin(l.r) * 2.35,
      y: l.y + 7.33,
      z: l.z + Math.cos(l.r) * 2.35,
      sx: 0.4,
      sy: 0.06,
      sz: 0.75,
      ry: l.r,
      color: warm,
    });
  });
  // Thin poles barely register in a 1024 shadow map: only cast on "high".
  finishInstanced(mesh, quality === "high", false);
  return [mesh];
}

// ---------------------------------------------------------------- bridge
export function buildBridgeCables(city: CityLayout, boxes: Box[], atmo: AtmoUniforms): THREE.Object3D[] {
  const { z: bz, x0, x1, y: deckY } = city.bridge;
  // Pylon tops from the collision boxes (crossbeams).
  const tops = boxes
    .filter((b) => b.kind === "pylon" && b.minY > 30)
    .map((b) => ({ x: (b.minX + b.maxX) / 2, y: b.maxY }))
    .sort((a, b) => a.x - b.x);
  const parts: THREE.BufferGeometry[] = [];
  if (tops.length >= 2) {
    const [p1, p2] = tops;
    const topY = p1.y - 1.5;
    const sag = deckY + 6;
    // Cable height along x: catenary-like parabolas between anchor / pylons.
    const cableY = (x: number): number => {
      if (x <= p1.x) {
        const t = (x - x0) / (p1.x - x0);
        return THREE.MathUtils.lerp(deckY + 0.5, topY, t * t * 0.4 + t * 0.6);
      }
      if (x >= p2.x) {
        const t = (x1 - x) / (x1 - p2.x);
        return THREE.MathUtils.lerp(deckY + 0.5, topY, t * t * 0.4 + t * 0.6);
      }
      const t = (x - p1.x) / (p2.x - p1.x);
      const u = 2 * t - 1;
      return sag + (topY - sag) * u * u;
    };
    for (const side of [-1, 1]) {
      const cz = bz + side * 11.25;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 96; k++) {
        const x = x0 + ((x1 - x0) * k) / 96;
        pts.push(new THREE.Vector3(x, cableY(x), cz));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      parts.push(prep(new THREE.TubeGeometry(curve, 160, 0.38, 6, false)));
      // Vertical suspenders.
      for (let x = x0 + 6; x < x1 - 3; x += 6) {
        const yTop = cableY(x);
        if (yTop - deckY < 1.2) continue;
        if (Math.abs(x - p1.x) < 3.5 || Math.abs(x - p2.x) < 3.5) continue;
        const h = yTop - deckY;
        parts.push(prep(new THREE.BoxGeometry(0.14, h, 0.14).translate(x, deckY + h / 2, cz)));
      }
      // Deck railings (cosmetic, thin).
      const rz = bz + side * 8.85;
      const len = x1 - x0;
      parts.push(prep(new THREE.BoxGeometry(len, 0.1, 0.12).translate((x0 + x1) / 2, deckY + 1.05, rz)));
      parts.push(prep(new THREE.BoxGeometry(len, 0.06, 0.06).translate((x0 + x1) / 2, deckY + 0.55, rz)));
      for (let x = x0 + 1; x < x1; x += 2.5) {
        parts.push(prep(new THREE.BoxGeometry(0.07, 1.05, 0.07).translate(x, deckY + 0.52, rz)));
      }
    }
  }
  if (!parts.length) return [];
  const geo = merge(parts);
  const mat = new THREE.MeshStandardMaterial({ color: lin(0.42, 0.43, 0.45), roughness: 0.45, metalness: 0.7 });
  patchFog(mat, atmo, "cable");
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  freeze(mesh);
  return [mesh];
}

// ---------------------------------------------------------------- glows
/** Aviation lights on tall roofs and the Apex beacon. */
export function collectRoofGlows(city: CityLayout, glows: GlowInstance[]) {
  const red = lin(4.0, 0.12, 0.05);
  const boxes = city.boxes;
  for (const b of boxes) {
    if ((b.kind !== "building" && b.kind !== "setback") || b.maxY < 95) continue;
    const covered = boxes.some(
      (o) => o !== b && Math.abs(o.minY - b.maxY) < 0.05 && o.minX < b.maxX && o.maxX > b.minX && o.minZ < b.maxZ && o.maxZ > b.minZ,
    );
    if (covered) continue;
    for (const [x, z] of [
      [b.minX + 0.35, b.minZ + 0.35],
      [b.maxX - 0.35, b.minZ + 0.35],
      [b.minX + 0.35, b.maxZ - 0.35],
      [b.maxX - 0.35, b.maxZ - 0.35],
    ]) {
      glows.push({ x, y: b.maxY + 0.25, z, sx: 0.45, sy: 0.45, sz: 0.45, ry: 0, color: red, box: b.id });
    }
  }
}

/** Small emissive boxes (lamp lenses, aviation lights, beacon). Red ones blink. */
export function buildGlows(glows: GlowInstance[], timeUniform: { value: number }, atmo: AtmoUniforms): THREE.InstancedMesh {
  const geo = prep(new THREE.BoxGeometry(1, 1, 1));
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vStPhase;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n#ifdef USE_INSTANCING\nvStPhase = fract(instanceMatrix[3].x * 0.0137 + instanceMatrix[3].z * 0.0071);\n#else\nvStPhase = 0.0;\n#endif",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying float vStPhase;")
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\n#ifdef USE_COLOR\nif (vColor.r > vColor.g * 3.0 + 0.5) diffuseColor.rgb *= 0.06 + 0.94 * step(0.55, fract(uTime * 0.7 + vStPhase));\n#endif",
      );
  };
  mat.customProgramCacheKey = () => "st-glow";
  patchFog(mat, atmo, "glow");
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, glows.length));
  mesh.count = glows.length;
  glows.forEach((g, i) => {
    tmpQ.setFromAxisAngle(UP, g.ry);
    tmpM.compose(tmpP.set(g.x, g.y, g.z), tmpQ, tmpS.set(g.sx, g.sy, g.sz));
    mesh.setMatrixAt(i, tmpM);
    mesh.setColorAt(i, g.color);
  });
  finishInstanced(mesh, false, false);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return mesh;
}
