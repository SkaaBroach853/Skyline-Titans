// The outer world beyond the city (see shared/world/regions.ts for the
// layout): road ribbons, pine forests and beach palms, and the landmarks:
// Beacon Point lighthouse (sweeping beam), the Downs wind farm (turning
// rotors, aviation lights), the Frostpeak observatory and Silver Falls (a
// falling water sheet fed by a plateau stream, with spray and ripples).
//
// Draw-call budget: 1 road mesh, ~2 per visible forest chunk (frustum
// culled), 4 lighthouse, 3 turbines, 1 observatory, 2 falls.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  FALLS,
  LIGHTHOUSE,
  OBSERVATORY,
  ROAD_HALF,
  Rng,
  STREAM,
  STREAM_DEPTH,
  WORLD,
  bayDist,
  beachK,
  getRoads,
  groundHeight,
  onDistrict,
  roadAt,
  smoothstep,
  turbineSites,
  type Pt,
} from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, GLSL_NATURAL, patchFog, type AtmoUniforms } from "./shaders";
import { FX_SPRAY, type Fx } from "./fx";
import { terrainSpacingAt } from "./terrain";
import type { GlowInstance } from "./props";
import type { Quality } from "./Environment";

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);
const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const tmpC = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

/** Position+normal(+color) only, non-indexed, so parts merge. */
function prep(geo: THREE.BufferGeometry, color?: THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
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
  if (!m) throw new Error("outer: geometry merge failed");
  return m;
}

function freeze(o: THREE.Object3D) {
  o.matrixAutoUpdate = false;
  o.updateMatrix();
}

/** Bind the shared atmosphere uniforms into a built-in material's shader. */
function bindAtmo(shader: THREE.WebGLProgramParametersWithUniforms, a: AtmoUniforms) {
  shader.uniforms.uSunDir = a.uSunDir;
  shader.uniforms.uHorizon = a.uHorizon;
  shader.uniforms.uZenith = a.uZenith;
  shader.uniforms.uFogCol = a.uFogCol;
  shader.uniforms.uFogD = a.uFogD;
  shader.uniforms.uAlt = a.uAlt;
  shader.uniforms.uTime = a.uTime;
}

// =================================================================== roads
/**
 * One mesh for every road: the paved strip plus draped shoulders that follow
 * the exact cut/fill ground (they cover the coarse terrain mesh, which is
 * pressed under the road in terrain.ts).
 */
export function buildRoads(atmo: AtmoUniforms, spacing: number): THREE.Mesh {
  const W = ROAD_HALF;
  // Shoulder width must cover the terrain cells pressed under the road (terrain.ts).
  const colsAt = (P: number) => [-(W + P), -(W + P * 0.6), -(W + P * 0.25), -(W + 0.9), -W, -W * 0.5, 0, W * 0.5, W, W + 0.9, W + P * 0.25, W + P * 0.6, W + P];
  const ncol = colsAt(1).length;
  const pos: number[] = [];
  const road: number[] = [];
  const idx: number[] = [];
  for (const r of getRoads()) {
    const S = r.samples;
    const base = pos.length / 3;
    for (let i = 0; i < S.length; i++) {
      const a = S[Math.max(0, i - 1)];
      const b = S[Math.min(S.length - 1, i + 1)];
      let tx = b.x - a.x;
      let tz = b.z - a.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const nx = -tz;
      const nz = tx;
      const p = S[i];
      const P = Math.max(terrainSpacingAt(spacing, p.x + nx * 30, p.z + nz * 30), terrainSpacingAt(spacing, p.x - nx * 30, p.z - nz * 30), terrainSpacingAt(spacing, p.x, p.z)) * 1.6 + 4;
      for (const u of colsAt(P)) {
        const x = p.x + nx * u;
        const z = p.z + nz * u;
        const inside = Math.max(Math.abs(x), Math.abs(z)) < 500;
        const y = Math.abs(u) <= W + 0.01 ? p.y + 0.06 : (inside ? 0 : groundHeight(x, z)) + (Math.abs(u) < W + 1 ? 0.06 : 0.05);
        pos.push(x, y, z);
        road.push(u, p.s);
      }
    }
    const w = ncol;
    for (let i = 0; i < S.length - 1; i++) {
      for (let k = 0; k < w - 1; k++) {
        const a = base + i * w + k;
        idx.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("aRoad", new THREE.Float32BufferAttribute(road, 2));
  geo.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mat.fog = false;
  mat.onBeforeCompile = (shader) => {
    bindAtmo(shader, atmo);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aRoad;\nvarying vec2 vRoad;\nvarying vec3 vStPos;\nvarying vec3 vStNrm;")
      .replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\nvRoad = aRoad;\nvStPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvStNrm = normalize(mat3(modelMatrix) * objectNormal);",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec2 vRoad;
        varying vec3 vStPos;
        varying vec3 vStNrm;
        ${GLSL_COMMON}
        ${GLSL_ATMO}
        ${GLSL_NATURAL}
        #define RW ${W.toFixed(2)}
        void stRoad(out vec3 albedo, out float rough) {
          float u = vRoad.x;
          float s = vRoad.y;
          float au = abs(u);
          vec2 wp = vStPos.xz;
          if (au <= RW) {
            float nz = stNoise(wp * 0.7);
            vec3 asph = vec3(0.105, 0.105, 0.11) * (0.82 + 0.3 * nz) * (0.9 + 0.2 * stNoise(wp * 0.05));
            // Wheel-track polish and a lighter crown.
            asph *= 1.0 - 0.1 * stLine(au - 2.6, 0.6);
            float dashF = s / 10.0;
            float dash = mix(stWin(fract(dashF), 0.0, 0.42, fwidth(dashF)), 0.42, smoothstep(0.2, 0.5, fwidth(dashF)));
            float centre = max(stLine(u - 0.13, 0.07), stLine(u + 0.13, 0.07)) * dash;
            float edge = stLine(au - (RW - 0.45), 0.08);
            vec3 yel = vec3(0.6, 0.42, 0.06);
            albedo = mix(asph, yel, clamp(centre, 0.0, 1.0) * 0.9);
            albedo = mix(albedo, vec3(0.6, 0.6, 0.58), edge * 0.85);
            rough = 0.88;
          } else {
            float r0;
            vec3 nat = stNatural(vStPos, normalize(vStNrm), 0.0, r0);
            vec3 gravel = vec3(0.24, 0.22, 0.19) * (0.85 + 0.3 * stNoise(wp * 1.7));
            float g = 1.0 - smoothstep(RW + 0.6, RW + 1.6 + stNoise(wp * 0.3) * 1.2, au);
            albedo = mix(nat, gravel, g);
            rough = mix(r0, 0.9, g);
          }
        }`,
      )
      .replace("#include <color_fragment>", "#include <color_fragment>\nvec3 stAlb; float stRgh;\nstRoad(stAlb, stRgh);\ndiffuseColor.rgb = stAlb;")
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = stRgh;")
      .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = stFog(gl_FragColor.rgb, vStPos);");
  };
  mat.customProgramCacheKey = () => "st-road1";
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Roads";
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.renderOrder = 4; // before the terrain: the pressed terrain under it is depth-rejected
  freeze(mesh);
  return mesh;
}

// =================================================================== vegetation
function pineGeometry(quality: Quality): THREE.BufferGeometry {
  const seg = quality === "high" ? 8 : quality === "medium" ? 7 : 6;
  const parts: THREE.BufferGeometry[] = [];
  parts.push(prep(new THREE.CylinderGeometry(0.22, 0.38, 5, 5, 1, true).translate(0, 2.5, 0), lin(0.075, 0.048, 0.03)));
  const tiers: [number, number, number][] =
    quality === "low"
      ? [
          [3.0, 6.2, 5.6],
          [2.0, 5.2, 9.2],
          [1.1, 3.8, 12.3],
        ]
      : [
          [3.1, 5.0, 4.8],
          [2.5, 4.6, 7.4],
          [1.85, 4.0, 9.9],
          [1.05, 3.2, 12.4],
        ];
  tiers.forEach(([r, h, y], i) => {
    const k = i / (tiers.length - 1);
    const g = new THREE.ConeGeometry(r, h, seg, 1, true);
    // Droop the skirt a little and jitter the rim so tiers look like boughs.
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let v = 0; v < p.count; v++) {
      if (p.getY(v) < -h * 0.49) {
        const a = Math.atan2(p.getZ(v), p.getX(v));
        const j = 1 + 0.14 * Math.sin(a * 5 + i * 1.7);
        p.setXYZ(v, p.getX(v) * j, p.getY(v) - 0.25 * j, p.getZ(v) * j);
      }
    }
    g.computeVertexNormals();
    g.translate(0, y, 0);
    parts.push(prep(g, lin(0.026 + 0.016 * k, 0.058 + 0.026 * k, 0.03 + 0.008 * k)));
  });
  return merge(parts);
}

function palmGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const bark = lin(0.2, 0.15, 0.09);
  // Curved, ringed trunk.
  let px = 0;
  let py = 0;
  const segs = 7;
  for (let i = 0; i < segs; i++) {
    const t = i / segs;
    const h = 1.45;
    const lean = 0.06 + t * 0.12;
    const g = new THREE.CylinderGeometry(0.2 - t * 0.05, 0.27 - t * 0.05, h, 6, 1, true);
    g.rotateZ(-lean);
    g.translate(px + Math.sin(lean) * h * 0.5, py + Math.cos(lean) * h * 0.5, 0);
    parts.push(prep(g, bark.clone().multiplyScalar(i % 2 ? 1 : 0.85)));
    px += Math.sin(lean) * h;
    py += Math.cos(lean) * h;
  }
  // Fronds: drooping, tapering blades around the crown.
  const leaf = lin(0.05, 0.12, 0.03);
  const fronds = 8;
  for (let f = 0; f < fronds; f++) {
    const a = (f / fronds) * Math.PI * 2 + (f % 2) * 0.2;
    const pos: number[] = [];
    const n = 6;
    const L = 4.6;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const r = t * L;
      const y = 0.9 * Math.sin(t * Math.PI * 0.55) - t * t * 2.2;
      const w = 0.55 * Math.sin(Math.PI * Math.min(1, t * 1.15 + 0.05));
      pos.push(r, y, -w, r, y + 0.05, w);
    }
    const idx: number[] = [];
    for (let i = 0; i < n; i++) {
      const b = i * 2;
      idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    g.rotateY(a);
    g.translate(px, py, 0);
    parts.push(prep(g, leaf.clone().multiplyScalar(0.85 + 0.3 * ((f * 7) % 3) / 2)));
  }
  // Coconuts.
  parts.push(prep(new THREE.IcosahedronGeometry(0.42, 0).translate(px, py - 0.35, 0), lin(0.09, 0.07, 0.03)));
  return merge(parts);
}

interface Plant {
  x: number;
  y: number;
  z: number;
  r: number;
  s: number;
  c: THREE.Color;
}

const CHUNK = 500;

/** Group plants into frustum-cullable instanced chunks. */
function chunked(plants: Plant[], geo: THREE.BufferGeometry, mat: THREE.Material, name: string, shadows: boolean): THREE.InstancedMesh[] {
  const groups = new Map<number, Plant[]>();
  for (const p of plants) {
    const key = Math.floor((p.x + 4000) / CHUNK) * 100 + Math.floor((p.z + 4000) / CHUNK);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = []));
    g.push(p);
  }
  const out: THREE.InstancedMesh[] = [];
  for (const list of groups.values()) {
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, i) => {
      tmpQ.setFromAxisAngle(UP, p.r);
      tmpM.compose(tmpP.set(p.x, p.y, p.z), tmpQ, tmpS.setScalar(p.s));
      mesh.setMatrixAt(i, tmpM);
      mesh.setColorAt(i, p.c);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    mesh.name = name;
    freeze(mesh);
    out.push(mesh);
  }
  return out;
}

/** Keep-out circles around the landmarks. */
function nearLandmark(x: number, z: number, sites: Pt[]): boolean {
  if (Math.hypot(x - LIGHTHOUSE.x, z - LIGHTHOUSE.z) < 30) return true;
  if (Math.hypot(x - OBSERVATORY.x, z - OBSERVATORY.z) < 26) return true;
  if (Math.hypot(x - FALLS.x, z - FALLS.z) < 95) return true;
  for (const t of sites) if (Math.hypot(x - t.x, z - t.z) < 14) return true;
  return false;
}

/** Pine forests across the outer regions and palms along Sunset Beach. */
export function buildWilds(quality: Quality, atmo: AtmoUniforms): THREE.Object3D[] {
  const rng = new Rng(WORLD.SEED + 909);
  const target = quality === "high" ? 9000 : quality === "medium" ? 6000 : 2600;
  const sites = turbineSites();
  const H = WORLD.HALF - 4;
  const pines: Plant[] = [];
  const slopeAt = (x: number, z: number, h: number) => {
    const dx = groundHeight(x + 3, z) - h;
    const dz = groundHeight(x, z + 3) - h;
    return Math.hypot(dx, dz) / 3;
  };
  for (let tries = 0; tries < target * 10 && pines.length < target; tries++) {
    const x = rng.range(-H, H);
    const z = rng.range(-H, H);
    if (Math.max(Math.abs(x), Math.abs(z)) < 560) continue;
    if (x > 495 && bayDist(x, z) > -6) continue;
    // Forest density by region, broken into stands and clearings.
    const west = smoothstep(600, 860, -x);
    const north = smoothstep(640, 1000, z);
    const south = smoothstep(600, 860, -z);
    const coast = z < 0 ? smoothstep(560, 760, x) : 0;
    let dens = 0.35 + 0.6 * west + 0.35 * north - 0.22 * south - 0.4 * coast;
    dens *= 0.25 + 1.5 * smoothstep(0.35, 0.75, 0.5 + 0.9 * (Math.sin(x * 0.0061 + Math.cos(z * 0.0047) * 2.1) * 0.5 + Math.sin(z * 0.0083 - x * 0.0021) * 0.35));
    if (rng.next() > dens) continue;
    const h = groundHeight(x, z);
    if (h < WORLD.WATER_Y + 1.4) continue;
    // Tree line with a ragged edge.
    const line = 255 + 45 * Math.sin(x * 0.013 + z * 0.009);
    if (h > line || (h > line - 70 && rng.next() < (h - line + 70) / 70)) continue;
    if (slopeAt(x, z, h) > 0.85) continue;
    const r = roadAt(x, z);
    if (r && r.d < ROAD_HALF + 6) continue;
    if (nearLandmark(x, z, sites) || onDistrict(x, z, 14)) continue;
    const k = rng.next();
    const s = (0.65 + rng.next() * 0.7) * (1 - 0.25 * smoothstep(150, line, h));
    pines.push({ x, y: h - 0.35, z, r: rng.range(0, Math.PI * 2), s, c: lin(0.85 + 0.35 * k, 0.85 + 0.3 * k, 0.8 + 0.2 * k) });
  }
  // Palms in the dunes behind Sunset Beach.
  const palms: Plant[] = [];
  const nPalm = quality === "low" ? 70 : 160;
  for (let tries = 0; tries < nPalm * 30 && palms.length < nPalm; tries++) {
    const x = rng.range(660, 1390);
    const z = rng.range(-1000, -480);
    if (beachK(x, z) < 0.5) continue;
    const s0 = bayDist(x, z);
    if (s0 > -18 || s0 < -150) continue;
    const h = groundHeight(x, z);
    if (h < 0.8 || h > 9) continue;
    const r = roadAt(x, z);
    if (r && r.d < ROAD_HALF + 5) continue;
    if (nearLandmark(x, z, sites) || onDistrict(x, z, 10)) continue;
    if (palms.some((p) => Math.hypot(p.x - x, p.z - z) < 6)) continue;
    const k = rng.next();
    palms.push({ x, y: h - 0.2, z, r: rng.range(0, Math.PI * 2), s: 0.85 + rng.next() * 0.45, c: lin(0.9 + 0.2 * k, 0.9 + 0.2 * k, 0.85 + 0.15 * k) });
  }

  const shadows = quality !== "low";
  const pineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
  patchFog(pineMat, atmo, "pine");
  const palmMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
  patchFog(palmMat, atmo, "palm");
  return [...chunked(pines, pineGeometry(quality), pineMat, "Pines", shadows), ...chunked(palms, palmGeometry(), palmMat, "Palms", shadows)];
}

// =================================================================== landmarks
const FALL_SPEED = 8;
const G = 9.8;

/** Point on the falls arc at parameter t (s), across-offset w. */
function fallsPoint(lipY: number, t: number, w: number, out: THREE.Vector3): THREE.Vector3 {
  const z0 = FALLS.lipZ + 3;
  return out.set(FALLS.x + w, lipY - 0.5 * G * t * t, z0 - FALL_SPEED * t);
}

/** Flowing white-water material (falls sheet and stream). */
function waterfallMaterial(atmo: AtmoUniforms, stream: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...atmo },
    vertexShader: /* glsl */ `
      attribute vec2 aUv;
      varying vec2 vUv;
      varying vec3 vWp;
      varying vec3 vN;
      void main() {
        vUv = aUv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWp = wp.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWp;
      varying vec3 vN;
      ${GLSL_COMMON}
      ${GLSL_ATMO}
      void main() {
        // u across (0..1), v along the flow (metres).
        float u = vUv.x;
        float v = vUv.y;
        float sp = ${stream ? "3.2" : "1.0"};
        float flow = v * ${stream ? "0.35" : "0.11"} - uTime * sp * ${stream ? "0.9" : "2.2"};
        float streak = stFbm(vec2(u * ${stream ? "9.0" : "26.0"}, flow));
        float fine = stNoise(vec2(u * 70.0, flow * 4.0));
        float body = smoothstep(0.25, 0.75, streak * 0.8 + fine * 0.35);
        float edge = smoothstep(0.0, 0.12, u) * smoothstep(1.0, 0.88, u);
        ${stream
          ? "float a = 0.82 * edge; vec3 deep = vec3(0.05, 0.13, 0.13); vec3 col = mix(deep, vec3(0.75, 0.82, 0.84), body * 0.55);"
          : "float a = edge * (0.45 + 0.5 * body) * (0.75 + 0.25 * smoothstep(0.0, 20.0, v)); vec3 col = mix(vec3(0.55, 0.66, 0.7), vec3(0.95, 0.97, 1.0), body);"}
        vec3 N = normalize(vN);
        float lit = 0.55 + 0.45 * max(dot(N, uSunDir), 0.0);
        vec3 sunC = vec3(1.0, 0.85, 0.66);
        col *= lit * mix(vec3(1.0), sunC, 0.3);
        vec3 V = normalize(cameraPosition - vWp);
        col += sunC * pow(max(dot(reflect(-uSunDir, N), V), 0.0), 30.0) * 0.4 * body;
        col = stFog(col, vWp);
        gl_FragColor = vec4(col, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
}

/** Animated outer-world landmarks. */
export class Landmarks {
  readonly objects: THREE.Object3D[] = [];
  private readonly rotors: THREE.InstancedMesh;
  private readonly rotorBase: THREE.Matrix4[] = [];
  private readonly beam: THREE.Mesh;
  private readonly lipY: number;
  private readonly quality: Quality;
  private sprayAcc = 0;
  private rippleAcc = 0;

  constructor(atmo: AtmoUniforms, quality: Quality, glows: GlowInstance[]) {
    this.quality = quality;
    const shadows = quality !== "low";

    // ---- Beacon Point lighthouse
    {
      const L = LIGHTHOUSE;
      const ly = groundHeight(L.x, L.z);
      const parts: THREE.BufferGeometry[] = [];
      const stone = lin(0.3, 0.28, 0.25);
      parts.push(prep(new THREE.BoxGeometry(11, 5, 11).translate(0, 0.5, 0), stone));
      const white = lin(0.78, 0.77, 0.74);
      const red = lin(0.45, 0.04, 0.03);
      const bands: [number, number, THREE.Color][] = [
        [3, 9, white],
        [9, 14, red],
        [14, 21, white],
        [21, 26, red],
        [26, 31, white],
      ];
      const rAt = (y: number) => THREE.MathUtils.lerp(4.1, 3.0, (y - 3) / 28);
      for (const [y0, y1, c] of bands) parts.push(prep(new THREE.CylinderGeometry(rAt(y1), rAt(y0), y1 - y0, 20, 1, true).translate(0, (y0 + y1) / 2, 0), c));
      const dark = lin(0.04, 0.045, 0.05);
      parts.push(prep(new THREE.CylinderGeometry(4.0, 4.0, 0.5, 20).translate(0, 31.25, 0), dark)); // gallery deck
      parts.push(prep(new THREE.TorusGeometry(3.9, 0.06, 4, 28).rotateX(Math.PI / 2).translate(0, 32.4, 0), dark)); // rail
      for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        parts.push(prep(new THREE.BoxGeometry(0.08, 1.0, 0.08).translate(Math.cos(a) * 3.9, 31.9, Math.sin(a) * 3.9), dark));
      }
      parts.push(prep(new THREE.CylinderGeometry(2.45, 2.45, 0.3, 16).translate(0, 31.6, 0), dark));
      parts.push(prep(new THREE.CylinderGeometry(2.3, 2.3, 3.0, 12, 1, true).translate(0, 33.1, 0), lin(0.5, 0.42, 0.25))); // lantern glass
      parts.push(prep(new THREE.ConeGeometry(2.8, 2.4, 16).translate(0, 35.8, 0), red)); // cap
      parts.push(prep(new THREE.SphereGeometry(0.35, 8, 6).translate(0, 37.2, 0), dark));
      // Door.
      parts.push(prep(new THREE.BoxGeometry(1.4, 2.4, 0.2).translate(0, 4.2, -4.05), lin(0.12, 0.06, 0.03)));
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05 });
      patchFog(mat, atmo, "lighthouse");
      const mesh = new THREE.Mesh(merge(parts), mat);
      mesh.position.set(L.x, ly, L.z);
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.name = "Lighthouse";
      freeze(mesh);
      this.objects.push(mesh);
      glows.push({ x: L.x, y: ly + 33.1, z: L.z, sx: 3.6, sy: 2.2, sz: 3.6, ry: 0, color: lin(6, 4.6, 2.6) });
      // Sweeping beam: two long soft cones turning around the lantern.
      const cone = new THREE.ConeGeometry(5.5, 90, 18, 1, true);
      cone.translate(0, -45, 0);
      cone.rotateZ(Math.PI / 2);
      const b2 = cone.clone().rotateY(Math.PI);
      const beamGeo = mergeGeometries([cone, b2], false)!;
      cone.dispose();
      b2.dispose();
      const beamMat = new THREE.ShaderMaterial({
        uniforms: {},
        vertexShader: /* glsl */ `
          varying float vT;
          varying vec3 vN;
          varying vec3 vV;
          void main() {
            vT = abs(position.x) / 90.0;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vN = normalize(normalMatrix * normal);
            vV = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying float vT;
          varying vec3 vN;
          varying vec3 vV;
          void main() {
            float f = pow(abs(dot(normalize(vN), normalize(vV))), 1.5);
            float a = f * (1.0 - vT) * (1.0 - vT) * 0.12;
            gl_FragColor = vec4(vec3(1.0, 0.9, 0.7) * a, 1.0);
          }`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.beam = new THREE.Mesh(beamGeo, beamMat);
      this.beam.position.set(L.x, ly + 33.1, L.z);
      this.beam.renderOrder = 8;
      this.beam.name = "LighthouseBeam";
      this.objects.push(this.beam);
    }

    // ---- Downs wind farm
    {
      const sites = turbineSites();
      const towerGeo = merge([
        prep(new THREE.CylinderGeometry(1.05, 1.85, 80, 12, 1, true).translate(0, 40, 0)),
        prep(new THREE.BoxGeometry(2.6, 2.8, 8).translate(0, 81.2, -1.2)),
        prep(new THREE.SphereGeometry(1.45, 10, 8).scale(1, 1, 1.4).translate(0, 81.2, 3.1)),
      ]);
      const rotorParts: THREE.BufferGeometry[] = [];
      for (let k = 0; k < 3; k++) {
        const blade = new THREE.BufferGeometry();
        // Tapered, slightly twisted blade along +Y from the hub.
        const L = 38;
        const p: number[] = [];
        const n = 6;
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const w = THREE.MathUtils.lerp(2.3, 0.5, t) * (t < 0.12 ? t / 0.12 * 0.6 + 0.4 : 1);
          const tw = 0.35 * (1 - t);
          p.push(-w * 0.35 * Math.cos(tw), 1.2 + t * L, -w * 0.35 * Math.sin(tw), w * 0.65 * Math.cos(tw), 1.2 + t * L, w * 0.65 * Math.sin(tw));
        }
        const idx: number[] = [];
        for (let i = 0; i < n; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
        blade.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
        blade.setIndex(idx);
        blade.computeVertexNormals();
        blade.rotateZ((k / 3) * Math.PI * 2);
        rotorParts.push(prep(blade));
      }
      const rotorGeo = merge(rotorParts);
      const mat = new THREE.MeshStandardMaterial({ color: lin(0.75, 0.76, 0.77), roughness: 0.45, metalness: 0.1, side: THREE.DoubleSide });
      patchFog(mat, atmo, "turbine");
      const towers = new THREE.InstancedMesh(towerGeo, mat, Math.max(1, sites.length));
      this.rotors = new THREE.InstancedMesh(rotorGeo, mat, Math.max(1, sites.length));
      towers.count = sites.length;
      this.rotors.count = sites.length;
      // All rotors face the prevailing west-south-west wind.
      const yaw = Math.atan2(-1, -0.35);
      sites.forEach((s, i) => {
        const y = groundHeight(s.x, s.z) - 0.5;
        tmpQ.setFromAxisAngle(UP, yaw);
        tmpM.compose(tmpP.set(s.x, y, s.z), tmpQ, tmpS.setScalar(1));
        towers.setMatrixAt(i, tmpM);
        const hub = new THREE.Vector3(0, 81.2, 4.4).applyQuaternion(tmpQ).add(tmpP);
        this.rotorBase.push(new THREE.Matrix4().compose(hub, tmpQ.clone(), new THREE.Vector3(1, 1, 1)));
        // Red aviation light on the nacelle (blinks: red glows flash in the glow shader).
        const top = new THREE.Vector3(0, 82.8, -3.5).applyQuaternion(tmpQ).add(tmpP);
        glows.push({ x: top.x, y: top.y, z: top.z, sx: 0.7, sy: 0.7, sz: 0.7, ry: 0, color: lin(5, 0.12, 0.05) });
      });
      towers.instanceMatrix.needsUpdate = true;
      towers.computeBoundingSphere();
      towers.castShadow = shadows;
      towers.name = "TurbineTowers";
      freeze(towers);
      this.rotors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.rotors.castShadow = shadows;
      this.rotors.name = "TurbineRotors";
      this.rotors.frustumCulled = false;
      freeze(this.rotors);
      this.setRotors(0);
      this.objects.push(towers, this.rotors);
    }

    // ---- Frostpeak observatory
    {
      const O = OBSERVATORY;
      const oy = groundHeight(O.x, O.z);
      const wall = lin(0.62, 0.61, 0.58);
      const dome = lin(0.72, 0.74, 0.76);
      const parts: THREE.BufferGeometry[] = [];
      parts.push(prep(new THREE.CylinderGeometry(O.r, O.r + 0.4, 12, 28).translate(0, 3, 0), wall));
      parts.push(prep(new THREE.CylinderGeometry(O.r + 0.25, O.r + 0.25, 0.6, 28).translate(0, 9.1, 0), lin(0.2, 0.21, 0.22)));
      const d = new THREE.SphereGeometry(O.r - 0.2, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 9.3, 0);
      // Dark observation slit.
      const dc = new Float32Array(d.attributes.position.count * 3);
      const p = d.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const slit = Math.abs(p.getX(i)) < 1.3 && p.getZ(i) < 0 ? 1 : 0;
        (slit ? lin(0.03, 0.03, 0.035) : dome).toArray(dc, i * 3);
      }
      const dd = prep(d);
      // prep() made it non-indexed: rebuild the colours per vertex.
      const pp = dd.attributes.position as THREE.BufferAttribute;
      const col = new Float32Array(pp.count * 3);
      for (let i = 0; i < pp.count; i++) {
        const slit = Math.abs(pp.getX(i)) < 1.3 && pp.getZ(i) < 0 && pp.getY(i) > 9.5;
        (slit ? lin(0.03, 0.03, 0.035) : dome).toArray(col, i * 3);
      }
      dd.setAttribute("color", new THREE.BufferAttribute(col, 3));
      parts.push(dd);
      parts.push(prep(new THREE.BoxGeometry(2.2, 3, 0.4).translate(0, 0.5, -O.r - 0.1), lin(0.1, 0.07, 0.05)));
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.25 });
      patchFog(mat, atmo, "observatory");
      const mesh = new THREE.Mesh(merge(parts), mat);
      mesh.position.set(O.x, oy, O.z);
      mesh.rotation.y = 0.6;
      mesh.castShadow = shadows;
      mesh.receiveShadow = shadows;
      mesh.name = "Observatory";
      freeze(mesh);
      this.objects.push(mesh);
      glows.push({ x: O.x, y: oy + 18.4, z: O.z, sx: 0.5, sy: 0.5, sz: 0.5, ry: 0, color: lin(5, 0.12, 0.05) });
    }

    // ---- Silver Falls: plateau stream + falling sheet
    {
      this.lipY = groundHeight(FALLS.x, FALLS.lipZ + 3) - STREAM_DEPTH + 1.2;
      const tEnd = Math.sqrt((2 * (this.lipY - WORLD.WATER_Y)) / G);
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      const nAlong = 28;
      const nAcross = 6;
      const v = new THREE.Vector3();
      let run = 0;
      let prev: THREE.Vector3 | null = null;
      for (let i = 0; i <= nAlong; i++) {
        const t = (i / nAlong) * tEnd;
        const spread = 9 + t * 2.4;
        fallsPoint(this.lipY, t, 0, v);
        if (prev) run += v.distanceTo(prev);
        prev = v.clone();
        for (let k = 0; k <= nAcross; k++) {
          const w = (k / nAcross - 0.5) * 2 * spread;
          fallsPoint(this.lipY, t, w, v);
          // A slight bulge so the sheet reads as a thick curtain.
          v.z -= Math.cos((k / nAcross - 0.5) * Math.PI) * 1.2;
          pos.push(v.x, v.y, v.z);
          uv.push(k / nAcross, run);
        }
      }
      const w = nAcross + 1;
      for (let i = 0; i < nAlong; i++) for (let k = 0; k < nAcross; k++) {
        const a = i * w + k;
        idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("aUv", new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      const sheet = new THREE.Mesh(geo, waterfallMaterial(atmo, false));
      sheet.renderOrder = 7;
      sheet.name = "Falls";
      freeze(sheet);
      this.objects.push(sheet);

      // Stream ribbon along the plateau groove, ending at the lip.
      const sp: number[] = [];
      const su: number[] = [];
      const si: number[] = [];
      const dense: Pt[] = [];
      for (let i = STREAM.length - 1; i > 0; i--) {
        const a = STREAM[i];
        const b = STREAM[i - 1];
        const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 4);
        for (let k = 0; k < n; k++) dense.push({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n });
      }
      dense.push({ x: FALLS.x, z: FALLS.lipZ + 3 });
      let s = 0;
      dense.forEach((p, i) => {
        const a = dense[Math.max(0, i - 1)];
        const b = dense[Math.min(dense.length - 1, i + 1)];
        let tx = b.x - a.x;
        let tz = b.z - a.z;
        const l = Math.hypot(tx, tz) || 1;
        tx /= l;
        tz /= l;
        if (i > 0) s += Math.hypot(p.x - dense[i - 1].x, p.z - dense[i - 1].z);
        const last = i === dense.length - 1;
        for (const u of [-1, -0.5, 0, 0.5, 1]) {
          const half = 3.6;
          const x = p.x - tz * u * half;
          const z = p.z + tx * u * half;
          const bed = groundHeight(p.x, p.z);
          sp.push(x, last ? this.lipY : bed + 1.2, z);
          su.push((u + 1) / 2, s);
        }
      });
      for (let i = 0; i < dense.length - 1; i++) for (let k = 0; k < 4; k++) {
        const a = i * 5 + k;
        si.push(a, a + 5, a + 1, a + 1, a + 5, a + 6);
      }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
      sg.setAttribute("aUv", new THREE.Float32BufferAttribute(su, 2));
      sg.setIndex(si);
      sg.computeVertexNormals();
      sg.computeBoundingSphere();
      const stream = new THREE.Mesh(sg, waterfallMaterial(atmo, true));
      stream.renderOrder = 6;
      stream.name = "Stream";
      freeze(stream);
      this.objects.push(stream);
    }
  }

  private setRotors(angle: number) {
    const spin = new THREE.Matrix4();
    this.rotorBase.forEach((m, i) => {
      spin.makeRotationZ(angle + i * 1.3);
      tmpM.multiplyMatrices(m, spin);
      this.rotors.setMatrixAt(i, tmpM);
    });
    this.rotors.instanceMatrix.needsUpdate = true;
  }

  update(dt: number, time: number, cam: THREE.Vector3, fx: Fx) {
    this.setRotors(time * 1.25);
    this.beam.rotation.y = time * 0.55;
    this.beam.updateMatrix();
    // Spray and ripples where the falls hit the pool (only when someone is near).
    const tEnd = Math.sqrt((2 * (this.lipY - WORLD.WATER_Y)) / G);
    const hx = FALLS.x;
    const hz = FALLS.lipZ + 3 - FALL_SPEED * tEnd - 1.2;
    const d = Math.hypot(cam.x - hx, cam.y - WORLD.WATER_Y, cam.z - hz);
    if (d > 900) return;
    const rate = (this.quality === "low" ? 14 : 30) * (1 - smoothstep(500, 900, d));
    this.sprayAcc += dt * rate;
    while (this.sprayAcc >= 1) {
      this.sprayAcc -= 1;
      const w = (Math.random() - 0.5) * 2 * (9 + tEnd * 2.4);
      const a = Math.random() * Math.PI * 2;
      const r = 2 + Math.random() * 5;
      fx.spawn(FX_SPRAY, hx + w, WORLD.WATER_Y + 0.4, hz + (Math.random() - 0.5) * 4, Math.cos(a) * r, 5 + Math.random() * 9, Math.sin(a) * r - 2, 1.6 + Math.random() * 1.2, 2.5, 9 + Math.random() * 6);
    }
    this.rippleAcc += dt * 3;
    while (this.rippleAcc >= 1) {
      this.rippleAcc -= 1;
      fx.ripple(hx + (Math.random() - 0.5) * 24, WORLD.WATER_Y, hz - Math.random() * 6, 0.05, 1.4 + Math.random());
    }
  }
}

/** Tint helper for the minimap (kept here so the palette stays with the scenery). */
export function outerMapColor(h: number, x: number, z: number): string {
  if (h > 330) return "#c9ccd2";
  if (h > 220) return "#6f6a62";
  if (h > 140) return "#5a5f45";
  if (h < 6 && beachK(x, z) > 0.4) return "#b9a77a";
  tmpC.setRGB(0.21, 0.29 + Math.min(h, 120) * 0.0006, 0.18);
  return `#${tmpC.getHexString()}`;
}
