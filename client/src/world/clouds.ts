// Flyable cumulus layer for SKYLINE TITANS.
//
// Fair-weather cumulus between ~470 m and ~900 m: every cloud is a cluster of
// big soft "puffs" (camera-facing billboards sampling a baked cauliflower
// density atlas, all in ONE instanced draw). Each puff is self-shadowed by
// sampling its density again toward the sun, shaded with a cluster-scale
// normal (bright sun side, blue-grey belly, flat grey base) and gets a silver
// lining when seen against the sun. The field wraps around the camera (an
// endless sky that drifts with the wind) and lifts over high terrain.
//
// Flying through: heroes that cross a cloud fast carve a tunnel (a capsule
// the fragment shader cuts out of every puff along the view ray, so looking
// down the hole you see straight through) and shove nearby puffs aside; both
// slowly heal. Inside a cloud the haze closes in (Environment raises the fog)
// and a two-layer veil (whiteout + wisps rushing past) covers the far view.
import * as THREE from "three";
import { Rng } from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, type AtmoUniforms } from "./shaders";
import { terrainHeight } from "./terrain";
import type { Quality } from "./Environment";
import { CLOUD_SHADOW, CLOUD_SHADOW_BLANK } from "./cloudShadow";

/** Wrap period of the endless cloud field (m). */
const TILE = 9000;
/** Typical cloud base (m). */
export const CLOUD_BASE = 480;
const WIND_X = 3.2;
const WIND_Z = 1.15;
const MAX_TUN = 6;
/** Cloud-shadow map: texels and window size (m) around the camera. */
const SH_N = 128;
const SH_SIZE = 4800;
/** Plane the cloud cover is projected onto for shadows. */
const SH_PLANE = CLOUD_BASE + 120;

interface Cluster {
  bx: number;
  bz: number;
  base: number;
  h: number;
  r: number;
  p0: number;
  p1: number;
  // per frame
  x: number;
  z: number;
  y: number;
  lift: number;
  fade: number;
}

interface Tunnel {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  r0: number;
  age: number;
  last: number;
  key: object | null;
}

// ---------------------------------------------------------------- atlas
/**
 * 4x2 atlas of cauliflower puffs. R = density (0 outside the unit circle),
 * G/B = lump normal (from the blurred density as a height field), so every
 * lump of a puff catches the sun on its own.
 */
function buildAtlas(): THREE.DataTexture {
  const S = 128;
  const W = S * 4;
  const HH = S * 2;
  const data = new Uint8Array(W * HH * 4);
  const rng = new Rng(0xc10d5);
  const lat = new Float32Array(64 * 64);
  for (let i = 0; i < lat.length; i++) lat[i] = rng.next();
  const vn = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const at = (a: number, b: number) => lat[((b & 63) << 6) | (a & 63)];
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  };
  const fbm = (x: number, y: number) => {
    let s = 0, a = 0.5;
    for (let o = 0; o < 5; o++) {
      s += a * vn(x, y);
      x = x * 2.03 + 11.3;
      y = y * 2.03 + 7.1;
      a *= 0.5;
    }
    return s;
  };
  const dens = new Float32Array(S * S);
  const hA = new Float32Array(S * S);
  const hB = new Float32Array(S * S);
  const blur = (src: Float32Array, dst: Float32Array, dx: number, dy: number, r: number) => {
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        let s = 0, n = 0;
        for (let k = -r; k <= r; k++) {
          const x = i + dx * k, y = j + dy * k;
          if (x < 0 || y < 0 || x >= S || y >= S) continue;
          s += src[y * S + x];
          n++;
        }
        dst[j * S + i] = s / n;
      }
    }
  };
  for (let v = 0; v < 8; v++) {
    // cauliflower: many small lumps, crowded toward the top, a flatter bottom
    // a soft core keeps the interior solid; lumps make the outline
    const blobs: number[][] = [[0, 0.02, 0.62]];
    const nb = 13 + (v % 4) * 3 + (v >> 2) * 2;
    for (let k = 0; k < nb; k++) {
      const a = rng.next() * Math.PI * 2;
      const d = Math.sqrt(rng.next()) * 0.56;
      const y = Math.sin(a) * d * 0.85 + 0.08;
      const r = (0.15 + rng.next() * 0.17) * (1.1 - 0.35 * Math.max(0, -y));
      blobs.push([Math.cos(a) * d, y, r]);
    }
    const seed = v * 17.3;
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const u = ((i + 0.5) / S) * 2 - 1;
        const w = ((j + 0.5) / S) * 2 - 1;
        const rr = Math.hypot(u, w);
        let d = 0;
        for (const b of blobs) {
          const q = ((u - b[0]) ** 2 + (w - b[1]) ** 2) / (b[2] * b[2]);
          if (q < 1) d += Math.pow(1 - q, 1.5);
        }
        const n = fbm(u * 3.6 + seed, w * 3.6 - seed);
        const n2 = fbm(u * 11 + seed * 2, w * 11);
        // erode the rim only: interiors stay solid (no holes)
        let e = Math.min(1.4, d) * (0.72 + 0.56 * n) - (1 - n2) * 0.32 * (1 - Math.min(1, Math.max(0, (d - 0.45) / 0.6)));
        e = Math.max(0, Math.min(1, (e - 0.06) / 0.7));
        e = e * e * (3 - 2 * e);
        e *= Math.max(0, Math.min(1, (0.97 - rr) / 0.12));
        dens[j * S + i] = e;
      }
    }
    // height = softened density (lumps become domes) + fine cauliflower grain
    blur(dens, hA, 1, 0, 2);
    blur(hA, hB, 0, 1, 2);
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const u = ((i + 0.5) / S) * 2 - 1;
        const w = ((j + 0.5) / S) * 2 - 1;
        hB[j * S + i] += (fbm(u * 9 + seed * 3, w * 9 - seed) - 0.5) * 0.08 * Math.min(1, dens[j * S + i] * 2);
      }
    }
    const ox = (v & 3) * S, oy = (v >> 2) * S;
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const h = (x: number, y: number) => hB[Math.min(S - 1, Math.max(0, y)) * S + Math.min(S - 1, Math.max(0, x))];
        const gx = (h(i + 1, j) - h(i - 1, j)) * 7;
        const gy = (h(i, j + 1) - h(i, j - 1)) * 7;
        let nx = -gx, ny = -gy;
        const l = Math.hypot(nx, ny);
        if (l > 0.95) {
          nx *= 0.95 / l;
          ny *= 0.95 / l;
        }
        const o = ((oy + j) * W + ox + i) * 4;
        data[o] = Math.round(dens[j * S + i] * 255);
        data[o + 1] = Math.round((nx * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round((ny * 0.5 + 0.5) * 255);
        data[o + 3] = 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, W, HH, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------- shaders
const PUFF_VS = /* glsl */ `
  attribute vec4 aPuff; // centre xyz, radius
  attribute vec4 aClus; // cluster centre x, base y, centre z, height
  attribute vec4 aMeta; // angle (+10 mirrored), density, cluster radius, variant + 8 * carve
  varying vec2 vQ;
  varying vec2 vQb;
  varying vec2 vRot;
  varying float vMir;
  varying vec2 vSun;
  varying vec3 vWp;
  varying vec3 vC;
  varying float vR;
  varying vec4 vClus;
  varying float vClR;
  varying float vA;
  varying float vVar;
  varying float vCarve;
  uniform vec3 uSunDir;
  void main() {
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    // angle (+10 = mirrored) - mirroring doubles the puff shapes for free
    float mir = step(5.0, aMeta.x);
    float an = aMeta.x - 10.0 * mir;
    float ca = cos(an), sa = sin(an);
    vec2 q = position.xy * 2.0;
    vQb = q;
    q.x *= 1.0 - 2.0 * mir;
    vRot = vec2(ca, sa);
    vQ = vec2(ca * q.x - sa * q.y, sa * q.x + ca * q.y);
    vec2 ls = vec2(dot(uSunDir, right) * (1.0 - 2.0 * mir), dot(uSunDir, up));
    vMir = mir;
    vSun = vec2(ca * ls.x - sa * ls.y, sa * ls.x + ca * ls.y);
    float r = aPuff.w;
    vec3 wp = aPuff.xyz + (right * vQb.x + up * vQb.y) * r;
    float dist = length(cameraPosition - aPuff.xyz);
    // dissolve puffs the camera is about to enter (the in-cloud veil takes over)
    vA = aMeta.y * smoothstep(0.35, 1.15, dist / r);
    vWp = wp;
    vC = aPuff.xyz;
    vR = r;
    vClus = aClus;
    vClR = aMeta.z;
    float w = aMeta.w;
    vCarve = step(7.5, w);
    vVar = w - 8.0 * vCarve;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
    if (vA < 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }`;

function puffFS(carve: boolean): string {
  return /* glsl */ `
  uniform sampler2D uAtlas;
  uniform float uTime;
  ${carve ? `uniform vec4 uTunA[${MAX_TUN}];\n  uniform vec4 uTunB[${MAX_TUN}];\n  uniform int uTunN;` : ""}
  varying vec2 vQ;
  varying vec2 vQb;
  varying vec2 vRot;
  varying float vMir;
  varying vec2 vSun;
  varying vec3 vWp;
  varying vec3 vC;
  varying float vR;
  varying vec4 vClus;
  varying float vClR;
  varying float vA;
  varying float vVar;
  varying float vCarve;
  ${GLSL_COMMON}
  ${GLSL_ATMO}
  vec2 tileUv(vec2 q) {
    float v = floor(vVar + 0.5);
    vec2 o = vec2(mod(v, 4.0) * 0.25, floor(v / 4.0) * 0.5);
    return o + (q * 0.5 + 0.5) * vec2(0.25, 0.5);
  }
  float dens(vec2 q) {
    if (dot(q, q) > 0.995) return 0.0;
    return texture2D(uAtlas, tileUv(q)).r;
  }
  // blurred density (coarse mip) for soft self-shadowing
  float densSoft(vec2 q) {
    if (dot(q, q) > 0.995) return 0.0;
    return texture2D(uAtlas, tileUv(q), 2.5).r;
  }
  void main() {
    if (dot(vQ, vQ) > 0.995) discard;
    vec4 tx = texture2D(uAtlas, tileUv(vQ));
    float d = tx.r;
    if (d < 0.01) discard;
    float a = smoothstep(0.06, 0.5, d) * vA;
    // flat cloud base
    a *= smoothstep(vClus.y - 6.0, vClus.y + 12.0, vWp.y);
    ${carve ? `
    if (vCarve > 0.5) {
      // Tunnel carved by a hero: how much of this puff's chord along the view
      // ray runs inside each tunnel (analytic ray / cylinder overlap). Looking
      // down the tunnel the whole chord is inside: a clean hole. From the side
      // the cut shows as a gap along the flight path.
      vec3 o = cameraPosition;
      vec3 rd = normalize(vWp - o);
      vec3 oc = o - vC;
      float b = dot(oc, rd);
      float c = dot(oc, oc) - vR * vR * 0.8;
      float disc = b * b - c;
      if (disc > 0.0) {
        float s = sqrt(disc);
        float t0 = max(-b - s, 0.0);
        float t1 = max(-b + s, t0 + 1.0);
        float cut = 0.0;
        for (int i = 0; i < ${MAX_TUN}; i++) {
          if (i >= uTunN) break;
          vec3 A = uTunA[i].xyz;
          vec3 ab = uTunB[i].xyz - A;
          float L = max(length(ab), 0.01);
          vec3 u = ab / L;
          vec3 w0 = o - A;
          float bb = dot(rd, u);
          float d0 = dot(rd, w0);
          float e0 = dot(u, w0);
          float den = max(1.0 - bb * bb, 1e-4);
          float tc = (bb * e0 - d0) / den;
          float sc = clamp((e0 - bb * d0) / den, -uTunA[i].w * 0.5, L + uTunA[i].w * 0.5);
          float dist = length(o + rd * tc - (A + u * sc));
          float R = uTunA[i].w;
          if (dist < R) {
            float hl = sqrt(R * R - dist * dist) / sqrt(den);
            float inside = max(min(tc + hl, t1) - max(tc - hl, t0), 0.0);
            float soft = 1.0 - smoothstep(0.55 * R, R, dist);
            cut = max(cut, inside / (t1 - t0) * soft * uTunB[i].w);
          }
        }
        a *= 1.0 - min(1.0, cut * 2.2);
      }
    }` : ""}
    if (a < 0.004) discard;
    vec3 L = uSunDir;
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 toCam = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
    // lump normal (texture space -> billboard space) on top of the puff's sphere
    vec2 nt = tx.gb * 2.0 - 1.0;
    vec2 nb = vec2(vRot.x * nt.x + vRot.y * nt.y, -vRot.y * nt.x + vRot.x * nt.y);
    nb.x *= 1.0 - 2.0 * vMir;
    vec2 nn = vQb * 0.25 + nb * 0.9;
    float l2 = dot(nn, nn);
    if (l2 > 0.92) { nn *= sqrt(0.92 / l2); l2 = 0.92; }
    vec3 pn = normalize(right * nn.x + up * nn.y + toCam * sqrt(1.0 - l2));
    // cluster-scale normal: the whole cloud is lit as one body
    vec3 cc = vec3(vClus.x, vClus.y + vClus.w * 0.3, vClus.z);
    vec3 mn = normalize((vWp - cc) / vec3(vClR, vClus.w * 0.7, vClR));
    // thin rims take the cloud's overall normal (no dark outlines)
    float core = smoothstep(0.08, 0.55, d);
    vec3 n = normalize(mn * 0.8 + pn * (0.35 + 0.3 * core));
    // self shadow: cloud between this point and the sun (in the billboard plane)
    float ds = densSoft(vQ + vSun * 0.22) * 0.4 + densSoft(vQ + vSun * 0.5) * 0.35 + densSoft(vQ + vSun * 0.8) * 0.25;
    float sh = mix(1.0, exp(-ds * 1.6), 0.7);
    float hk = clamp((vWp.y - vClus.y) / max(vClus.w, 1.0), 0.0, 1.0);
    float ndl = dot(n, L);
    float direct = smoothstep(-0.55, 0.95, ndl) * mix(sh, 1.0, 0.2) * (0.3 + 0.7 * smoothstep(0.0, 0.4, hk));
    vec3 sunC = vec3(1.0, 0.8, 0.6) * 1.6;
    vec3 sky = vec3(0.36, 0.45, 0.63);
    vec3 belly = vec3(0.2, 0.21, 0.25);
    vec3 amb = mix(belly, sky, clamp(0.5 + 0.5 * n.y, 0.0, 1.0) * smoothstep(0.0, 0.4, hk) * 0.8 + 0.2 * hk);
    vec3 col = sunC * direct + amb * (0.7 + 0.3 * sh);
    // silver lining: thin edges glow when the cloud is between you and the sun
    float vs = max(dot(normalize(vWp - cameraPosition), L), 0.0);
    // only along the cloud's silhouette, not around every puff inside it
    vec3 vd = normalize(vWp - cameraPosition);
    float sil = 1.0 - abs(dot(mn, vd));
    float thin = (1.0 - smoothstep(0.05, 0.6, d)) * sil * sil;
    col += sunC * (pow(vs, 4.0) * 0.9 + pow(vs, 24.0) * 1.8) * thin;

    col = stFog(col, vWp);
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;
}

const VEIL_VS = /* glsl */ `
  attribute float aLayer;
  varying vec2 vNdc;
  varying float vLayer;
  void main() {
    float D = aLayer < 0.5 ? 34.0 : 6.5;
    vec4 vp = vec4(position.x * D / projectionMatrix[0][0], position.y * D / projectionMatrix[1][1], -D, 1.0);
    gl_Position = projectionMatrix * vp;
    vNdc = position.xy;
    vLayer = aLayer;
  }`;

const VEIL_FS = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform vec3 uCol;
  uniform float uDens;
  uniform float uPhase;
  uniform float uTime;
  uniform float uAspect;
  uniform vec3 uSunScr;
  varying vec2 vNdc;
  varying float vLayer;
  float tex(vec2 uv) { return texture2D(uAtlas, fract(uv) * vec2(0.25, 0.5)).r; }
  void main() {
    vec2 p = vec2(vNdc.x * uAspect, vNdc.y);
    float r = length(p);
    float a;
    vec3 col = uCol;
    if (vLayer < 0.5) {
      // whiteout beyond ~35 m, gently mottled
      float m = tex(vNdc * 0.35 + vec2(uTime * 0.01, 0.0)) * 0.5 + tex(vNdc * 0.8 - vec2(0.0, uPhase * 0.05)) * 0.5;
      a = uDens * (0.86 + 0.14 * m);
      // light diffusing in from above and from the sun's side
      vec2 sd = (vNdc - uSunScr.xy) * vec2(uAspect, 1.0);
      col *= 0.9 + 0.12 * m + 0.1 * vNdc.y + uSunScr.z * 0.3 * exp(-dot(sd, sd) * 0.9);
    } else {
      // wisps rushing outward past the camera
      float ang = atan(p.y, p.x) / 6.2831853;
      float lr = log(r + 0.06);
      float s1 = tex(vec2(ang * 3.0 + 0.13, lr * 0.55 - uPhase));
      float s2 = tex(vec2(ang * 5.0 + 0.61, lr * 0.8 - uPhase * 1.4));
      float st = smoothstep(0.25, 0.85, s1 * 0.6 + s2 * 0.5);
      a = uDens * 0.5 * st * smoothstep(0.18, 0.75, r);
      col *= 1.04;
    }
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// ---------------------------------------------------------------- field
export class CloudField {
  readonly objects: THREE.Object3D[] = [];
  /** Smoothed cloud density at the camera (0..1), valid after update(). */
  cameraDensity = 0;
  /** Linear colour of the cloud interior around the camera. */
  readonly interior = new THREE.Color(0.82, 0.8, 0.8);

  private readonly quality: Quality;
  private readonly clusters: Cluster[] = [];
  // puff locals (relative to the cluster origin at its base centre)
  private readonly lx: Float32Array;
  private readonly ly: Float32Array;
  private readonly lz: Float32Array;
  private readonly pr: Float32Array;
  private readonly ang: Float32Array;
  private readonly variant: Uint8Array;
  private readonly owner: Uint16Array;
  // displacement from flying heroes
  private readonly ox: Float32Array;
  private readonly oy: Float32Array;
  private readonly oz: Float32Array;
  private readonly torn: Float32Array;
  // per frame
  private readonly wx: Float32Array;
  private readonly wy: Float32Array;
  private readonly wz: Float32Array;
  private readonly wd: Float32Array;
  private readonly carveF: Uint8Array;
  private readonly key: Float32Array;
  private readonly order: Uint32Array;
  private readonly n: number;
  private readonly mesh: THREE.Mesh;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly aPuff: THREE.InstancedBufferAttribute;
  private readonly aClus: THREE.InstancedBufferAttribute;
  private readonly aMeta: THREE.InstancedBufferAttribute;
  private readonly mat: THREE.ShaderMaterial;
  private readonly veil: THREE.Mesh;
  private readonly veilMat: THREE.ShaderMaterial;
  private readonly atlas: THREE.DataTexture;
  private readonly tunnels: Tunnel[] = [];
  private readonly tunA: THREE.Vector4[];
  private readonly tunB: THREE.Vector4[];
  private readonly carve: boolean;
  private readonly lastCam = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly sunScr = new THREE.Vector3();
  private readonly sunDir: THREE.Vector3;
  private time = 0;
  private frame = 0;
  private phase = 0;
  private camInit = false;
  private readonly shTex: THREE.DataTexture | null = null;
  private readonly shAcc = new Float32Array(SH_N * SH_N);

  constructor(atmo: AtmoUniforms, quality: Quality) {
    this.quality = quality;
    this.sunDir = atmo.uSunDir.value;
    this.carve = quality !== "low";
    const rng = new Rng(0xc0ffee);
    const budget = quality === "high" ? 1500 : quality === "medium" ? 950 : 320;
    const nClusters = quality === "high" ? 58 : quality === "medium" ? 46 : 30;

    // Clusters on a jittered grid over the wrap tile, with gaps (fair weather).
    const g = Math.ceil(Math.sqrt(nClusters * 1.25));
    const cell = TILE / g;
    const cells: [number, number][] = [];
    for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) cells.push([i, j]);
    for (let i = cells.length - 1; i > 0; i--) {
      const k = Math.floor(rng.next() * (i + 1));
      [cells[i], cells[k]] = [cells[k], cells[i]];
    }
    let vol = 0;
    const raw: { bx: number; bz: number; r: number; h: number; base: number }[] = [];
    for (let c = 0; c < nClusters; c++) {
      const [i, j] = cells[c];
      const big = rng.next();
      const r = 150 + big * big * 290;
      const h = r * (0.5 + rng.next() * 0.55) + 50;
      raw.push({
        bx: (i + 0.2 + rng.next() * 0.6) * cell - TILE / 2,
        bz: (j + 0.2 + rng.next() * 0.6) * cell - TILE / 2,
        r,
        h: Math.min(h, 420),
        base: CLOUD_BASE + rng.next() * 45,
      });
      vol += r * r * h;
    }
    const lx: number[] = [], ly: number[] = [], lz: number[] = [], pr: number[] = [], ang: number[] = [], vr: number[] = [], ow: number[] = [];
    raw.forEach((c, ci) => {
      const k = Math.max(quality === "low" ? 6 : 10, Math.round((budget * (c.r * c.r * c.h)) / vol));
      const p0 = lx.length;
      for (let p = 0; p < k; p++) {
        // dome: more (and bigger) puffs low, a cauliflower crown on top
        const t = Math.pow(rng.next(), 1.25);
        const y = t * c.h * 0.72;
        const spread = c.r * Math.sqrt(Math.max(0.05, 1 - t * t)) * 0.85;
        const a = rng.next() * Math.PI * 2;
        const d = Math.sqrt(rng.next()) * spread;
        const rad = Math.max(24, (0.3 - 0.1 * t) * c.r * (0.7 + rng.next() * 0.6) + c.h * 0.04) * (quality === "low" ? 1.25 : 1);
        lx.push(Math.cos(a) * d);
        ly.push(Math.max(y, rad * 0.42));
        lz.push(Math.sin(a) * d);
        pr.push(Math.min(rad, 150));
        // small tilt only: the atlas puffs keep their lumpy tops up
        ang.push((rng.next() - 0.5) * 0.8);
        vr.push(Math.floor(rng.next() * 8));
        if (rng.next() < 0.5) ang[ang.length - 1] += 10;
        ow.push(ci);
      }
      this.clusters.push({ ...c, p0, p1: lx.length, x: c.bx, z: c.bz, y: c.base, lift: 0, fade: 1 });
    });
    const n = (this.n = lx.length);
    this.lx = Float32Array.from(lx);
    this.ly = Float32Array.from(ly);
    this.lz = Float32Array.from(lz);
    this.pr = Float32Array.from(pr);
    this.ang = Float32Array.from(ang);
    this.variant = Uint8Array.from(vr);
    this.owner = Uint16Array.from(ow);
    this.ox = new Float32Array(n);
    this.oy = new Float32Array(n);
    this.oz = new Float32Array(n);
    this.torn = new Float32Array(n);
    this.wx = new Float32Array(n);
    this.wy = new Float32Array(n);
    this.wz = new Float32Array(n);
    this.wd = new Float32Array(n);
    this.carveF = new Uint8Array(n);
    this.key = new Float32Array(n);
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;

    this.atlas = buildAtlas();
    this.tunA = Array.from({ length: MAX_TUN }, () => new THREE.Vector4());
    this.tunB = Array.from({ length: MAX_TUN }, () => new THREE.Vector4());

    // ---- puffs
    this.geo = new THREE.InstancedBufferGeometry();
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute("position", quad.getAttribute("position"));
    this.aPuff = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aClus = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aMeta = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute("aPuff", this.aPuff);
    this.geo.setAttribute("aClus", this.aClus);
    this.geo.setAttribute("aMeta", this.aMeta);
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        ...atmo,
        uAtlas: { value: this.atlas },
        uTunA: { value: this.tunA },
        uTunB: { value: this.tunB },
        uTunN: { value: 0 },
      },
      vertexShader: PUFF_VS,
      fragmentShader: puffFS(this.carve),
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.name = "Clouds";
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = 2;
    this.objects.push(this.mesh);

    // ---- in-cloud veil (far whiteout + near wisps), drawn only inside clouds
    const vg = new THREE.BufferGeometry();
    const layers = quality === "low" ? 1 : 2;
    const pos: number[] = [];
    const lay: number[] = [];
    for (let l = 0; l < layers; l++) {
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
        pos.push(x, y, 0);
        lay.push(l);
      }
    }
    vg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    vg.setAttribute("aLayer", new THREE.Float32BufferAttribute(lay, 1));
    this.veilMat = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: this.atlas },
        uCol: { value: this.interior },
        uDens: { value: 0 },
        uPhase: { value: 0 },
        uTime: atmo.uTime,
        uAspect: { value: 1.7 },
        uSunScr: { value: new THREE.Vector3() },
      },
      vertexShader: VEIL_VS,
      fragmentShader: VEIL_FS,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
    });
    this.veil = new THREE.Mesh(vg, this.veilMat);
    this.veil.name = "CloudVeil";
    this.veil.frustumCulled = false;
    this.veil.matrixAutoUpdate = false;
    // before the puffs and the effects: near mist from the burst stays visible
    this.veil.renderOrder = 1;
    this.veil.visible = false;
    this.objects.push(this.veil);

    // ---- moving cloud shadows (medium / high)
    const L = this.sunDir;
    CLOUD_SHADOW.uCloudPlane.value.set(L.x / Math.max(L.y, 0.1), L.z / Math.max(L.y, 0.1), SH_PLANE);
    if (quality !== "low") {
      this.shTex = new THREE.DataTexture(new Uint8Array(SH_N * SH_N * 4), SH_N, SH_N, THREE.RGBAFormat);
      this.shTex.colorSpace = THREE.NoColorSpace;
      this.shTex.magFilter = THREE.LinearFilter;
      this.shTex.minFilter = THREE.LinearFilter;
      this.shTex.generateMipmaps = false;
      this.shTex.wrapS = this.shTex.wrapT = THREE.ClampToEdgeWrapping;
      CLOUD_SHADOW.uCloudSh.value = this.shTex;
    } else {
      CLOUD_SHADOW.uCloudSh.value = CLOUD_SHADOW_BLANK;
    }
    CLOUD_SHADOW.uCloudWin.value.set(0, 0, 1 / SH_SIZE, 0);
  }

  /** Cloud density (0..1) at a world point. */
  densityAt(x: number, y: number, z: number): number {
    let s = 0;
    for (const c of this.clusters) {
      if (c.fade <= 0.01) continue;
      if (y < c.y - 30 || y > c.y + c.h + 60) continue;
      const dx = x - c.x, dz = z - c.z;
      const lim = c.r + 160;
      if (dx * dx + dz * dz > lim * lim) continue;
      // the cloud's core is solid (the billboards fill the gaps between puffs)
      const ey = (y - c.y - c.h * 0.35) / (c.h * 0.45);
      const er = (dx * dx + dz * dz) / (c.r * c.r * 0.6);
      const env = 1 - er - ey * ey;
      if (env > 0) s += Math.min(0.6, env * 1.2) * c.fade;
      for (let i = c.p0; i < c.p1; i++) {
        const r = this.pr[i];
        const px = x - this.wx[i], py = y - this.wy[i], pz = z - this.wz[i];
        const q = (px * px + py * py + pz * pz) / (r * r);
        if (q < 1) s += (1 - q) * (1 - q) * this.wd[i] * 1.6;
      }
      if (s >= 1) break;
    }
    return Math.min(1, s);
  }

  /**
   * A hero at (x, y, z) moving at (vx, vy, vz): carve a tunnel and shove
   * puffs aside when it crosses a cloud fast. Returns the density there.
   */
  touch(key: object, x: number, y: number, z: number, vx: number, vy: number, vz: number, dt: number): number {
    const d = this.densityAt(x, y, z);
    const sp = Math.hypot(vx, vy, vz);
    if (d < 0.02 || sp < 10) return d;
    const rad = Math.min(30, 9 + sp * 0.1);
    // extend this hero's current tunnel, or start a new one
    let t = this.tunnels.find((u) => u.key === key && this.time - u.last < 0.35);
    if (t) {
      const lx = t.bx - t.ax, ly = t.by - t.ay, lz = t.bz - t.az;
      const len = Math.hypot(lx, ly, lz);
      const cosA = len > 1 ? (lx * vx + ly * vy + lz * vz) / (len * sp) : 1;
      if (len > 160 || cosA < 0.93) {
        // bend / long: chain a new segment from where this one ends
        const nt = this.newTunnel(key, t.bx, t.by, t.bz, rad);
        t.key = null;
        t = nt;
      }
      t.bx = x;
      t.by = y;
      t.bz = z;
      t.last = this.time;
      t.r0 = Math.max(t.r0, rad);
      t.age = Math.min(t.age, 0.5);
    } else {
      // start a little behind the hero so the entry hole is open too
      const k = Math.min(1, 12 / sp);
      t = this.newTunnel(key, x - vx * k, y - vy * k, z - vz * k, rad);
      t.bx = x;
      t.by = y;
      t.bz = z;
    }
    // shove nearby puffs out of the flight path (bow wave)
    const nx = vx / sp, ny = vy / sp, nz = vz / sp;
    for (const c of this.clusters) {
      const dx = x - c.x, dz = z - c.z;
      const lim = c.r + 160;
      if (dx * dx + dz * dz > lim * lim || y < c.y - 60 || y > c.y + c.h + 80) continue;
      for (let i = c.p0; i < c.p1; i++) {
        const px = this.wx[i] - x, py = this.wy[i] - y, pz = this.wz[i] - z;
        const along = px * nx + py * ny + pz * nz;
        const r = this.pr[i];
        // only beside / just behind the hero: it flies INTO the cloud, then parts it
        if (along < -r * 1.2 || along > r * 0.25) continue;
        let qx = px - nx * along, qy = py - ny * along, qz = pz - nz * along;
        const dist = Math.hypot(qx, qy, qz);
        if (dist > r + rad) continue;
        if (dist < 0.01) {
          qx = -nz;
          qy = 0.3;
          qz = nx;
        }
        const inv = 1 / Math.max(dist, 0.01);
        const push = Math.min(1, sp / 120) * (1 - dist / (r + rad)) * r * 0.6 * dt;
        this.ox[i] += qx * inv * push;
        this.oy[i] += qy * inv * push * 0.6;
        this.oz[i] += qz * inv * push;
        const m = r * 0.25;
        const ol = Math.hypot(this.ox[i], this.oy[i], this.oz[i]);
        if (ol > m) {
          const s = m / ol;
          this.ox[i] *= s;
          this.oy[i] *= s;
          this.oz[i] *= s;
        }
        // thin it out a little where it was torn
        this.torn[i] = Math.min(0.3, this.torn[i] + dt * 1.2 * (1 - dist / (r + rad)));
      }
    }
    return d;
  }

  update(dt: number, time: number, camera: THREE.Camera): void {
    this.time = time;
    this.frame++;
    const cam = camera.position;
    const t = time;
    // ---- clusters: wrap around the camera, drift, lift over terrain
    const half = TILE / 2;
    const fadeA = TILE * 0.33, fadeB = TILE * 0.47;
    for (const c of this.clusters) {
      let x = c.bx + WIND_X * t - cam.x + half;
      let z = c.bz + WIND_Z * t - cam.z + half;
      x = x - Math.floor(x / TILE) * TILE - half + cam.x;
      z = z - Math.floor(z / TILE) * TILE - half + cam.z;
      const jumped = Math.abs(x - c.x) > 200 || Math.abs(z - c.z) > 200;
      c.x = x;
      c.z = z;
      // orographic lift: ride up over the mountains instead of cutting them
      const gh = Math.max(terrainHeight(x, z), terrainHeight(x + c.r * 0.6, z), terrainHeight(x - c.r * 0.6, z), terrainHeight(x, z + c.r * 0.6), terrainHeight(x, z - c.r * 0.6));
      const want = Math.max(0, gh + 90 - c.base);
      c.lift = jumped ? want : c.lift + (want - c.lift) * Math.min(1, dt * 0.25);
      c.y = c.base + c.lift;
      const hd = Math.hypot(x - cam.x, z - cam.z);
      c.fade = 1 - Math.min(1, Math.max(0, (hd - fadeA) / (fadeB - fadeA)));
      if (jumped) for (let i = c.p0; i < c.p1; i++) {
        this.ox[i] = this.oy[i] = this.oz[i] = 0;
        this.torn[i] = 0;
      }
    }
    // ---- tunnels: drift with the wind, widen and heal
    const tun = this.tunnels;
    for (let i = tun.length - 1; i >= 0; i--) {
      const u = tun[i];
      u.age += dt;
      const dx = WIND_X * dt, dz = WIND_Z * dt;
      u.ax += dx; u.bx += dx; u.az += dz; u.bz += dz;
      if (u.age > 40) tun.splice(i, 1);
    }
    let tn = 0;
    for (const u of tun) {
      if (tn >= MAX_TUN) break;
      const s = Math.exp(-u.age / 16) * Math.min(1, u.age * 6 + 0.35);
      if (s < 0.03) continue;
      this.tunA[tn].set(u.ax, u.ay, u.az, u.r0 * (1 + u.age * 0.035));
      this.tunB[tn].set(u.bx, u.by, u.bz, s);
      tn++;
    }
    this.mat.uniforms.uTunN.value = tn;

    // ---- puffs: world positions, healing, visibility
    const heal = Math.exp(-dt / 22);
    const healT = Math.exp(-dt / 14);
    let vis = 0;
    for (const c of this.clusters) {
      for (let i = c.p0; i < c.p1; i++) {
        this.ox[i] *= heal;
        this.oy[i] *= heal;
        this.oz[i] *= heal;
        this.torn[i] *= healT;
        const x = c.x + this.lx[i] + this.ox[i];
        const y = c.y + this.ly[i] + this.oy[i];
        const z = c.z + this.lz[i] + this.oz[i];
        this.wx[i] = x;
        this.wy[i] = y;
        this.wz[i] = z;
        this.wd[i] = c.fade * (1 - this.torn[i]);
        let cf = 0;
        if (tn > 0) {
          const r = this.pr[i];
          for (let k = 0; k < tn; k++) {
            const A = this.tunA[k], B = this.tunB[k];
            if (segDist(x, y, z, A.x, A.y, A.z, B.x, B.y, B.z) < r + A.w) {
              cf = 1;
              break;
            }
          }
        }
        this.carveF[i] = cf;
        if (this.wd[i] > 0.004) {
          const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
          this.key[i] = dx * dx + dy * dy + dz * dz;
          vis++;
        } else this.key[i] = -1;
      }
    }
    // back to front (insertion sort: the order barely changes frame to frame)
    // (the order persists between frames; hidden puffs (key -1) sink to the end)
    const sortNow = this.quality !== "low" || this.frame % 3 === 0 || vis !== this.geo.instanceCount;
    if (sortNow) {
      const ord = this.order, key = this.key;
      for (let a = 1; a < this.n; a++) {
        const v = ord[a];
        const kv = key[v];
        let b = a - 1;
        while (b >= 0 && key[ord[b]] < kv) {
          ord[b + 1] = ord[b];
          b--;
        }
        ord[b + 1] = v;
      }
    }
    const P = this.aPuff.array as Float32Array;
    const C = this.aClus.array as Float32Array;
    const M = this.aMeta.array as Float32Array;
    for (let s = 0; s < vis; s++) {
      const i = this.order[s];
      const c = this.clusters[this.owner[i]];
      const o = s * 4;
      P[o] = this.wx[i];
      P[o + 1] = this.wy[i];
      P[o + 2] = this.wz[i];
      P[o + 3] = this.pr[i];
      C[o] = c.x;
      C[o + 1] = c.y;
      C[o + 2] = c.z;
      C[o + 3] = c.h;
      M[o] = this.ang[i] + Math.sin(t * 0.01 + i) * 0.05;
      M[o + 1] = this.wd[i];
      M[o + 2] = c.r;
      M[o + 3] = this.variant[i] + 8 * this.carveF[i];
    }
    this.geo.instanceCount = vis;
    this.aPuff.needsUpdate = true;
    this.aClus.needsUpdate = true;
    this.aMeta.needsUpdate = true;

    // ---- camera inside a cloud
    const raw = this.densityAt(cam.x, cam.y, cam.z);
    const k = 1 - Math.exp(-dt * (raw > this.cameraDensity ? 5 : 3));
    this.cameraDensity += (raw - this.cameraDensity) * k;
    if (this.cameraDensity < 0.002) this.cameraDensity = 0;
    if (!this.camInit) {
      this.lastCam.copy(cam);
      this.camInit = true;
    }
    camera.getWorldDirection(this.fwd);
    const fwdSpeed = dt > 0 ? (cam.x - this.lastCam.x) * this.fwd.x + (cam.y - this.lastCam.y) * this.fwd.y + (cam.z - this.lastCam.z) * this.fwd.z : 0;
    this.lastCam.copy(cam);
    this.phase += Math.max(-5, Math.min(30, fwdSpeed)) * 0.012 + dt * 0.03;
    const vd = Math.min(1, this.cameraDensity * 1.25);
    this.veil.visible = vd > 0.01;
    const vu = this.veilMat.uniforms;
    vu.uDens.value = vd;
    vu.uPhase.value = this.phase;
    if (camera instanceof THREE.PerspectiveCamera) vu.uAspect.value = camera.aspect;
    if (this.veil.visible) {
      // where the sun sits on screen (for the bright side of the whiteout)
      const s = this.sunScr.copy(this.sunDir).multiplyScalar(1000).add(cam).project(camera);
      const vis = s.z < 1 ? 1 : 0;
      vu.uSunScr.value.set(Math.max(-3, Math.min(3, s.x)), Math.max(-3, Math.min(3, s.y)), vis);
    }
    // interior: brighter toward the sunlit top of the cloud, grey low down
    let top = 0;
    for (const c of this.clusters) {
      const dx = cam.x - c.x, dz = cam.z - c.z;
      if (dx * dx + dz * dz < (c.r + 120) ** 2 && cam.y > c.y - 30 && cam.y < c.y + c.h + 60) {
        top = Math.min(1, Math.max(0, (cam.y - c.y) / c.h));
        break;
      }
    }
    const b = 0.62 + 0.5 * top;
    this.interior.setRGB(0.86 * b, 0.84 * b, 0.84 * b + 0.03);

    if (this.shTex && (this.frame % 8 === 1 || this.frame < 3)) this.rasterShadows(cam);
  }

  /** Project the cloud cover along the sun onto the shadow plane, around the camera. */
  private rasterShadows(cam: THREE.Vector3): void {
    const tex = this.shTex!;
    const P = CLOUD_SHADOW.uCloudPlane.value;
    const texel = SH_SIZE / SH_N;
    // window centred where the sun ray through the ground under the camera meets the plane
    const cx = Math.round((cam.x + P.x * SH_PLANE) / texel) * texel;
    const cz = Math.round((cam.z + P.y * SH_PLANE) / texel) * texel;
    const x0 = cx - SH_SIZE / 2;
    const z0 = cz - SH_SIZE / 2;
    const acc = this.shAcc;
    acc.fill(0);
    for (let i = 0; i < this.n; i++) {
      const w = this.wd[i];
      if (w < 0.02) continue;
      const px = this.wx[i] + P.x * (SH_PLANE - this.wy[i]);
      const pz = this.wz[i] + P.y * (SH_PLANE - this.wy[i]);
      const rr = this.pr[i] * 0.82;
      const gi0 = Math.max(0, Math.floor((px - rr - x0) / texel));
      const gi1 = Math.min(SH_N - 1, Math.ceil((px + rr - x0) / texel));
      const gj0 = Math.max(0, Math.floor((pz - rr - z0) / texel));
      const gj1 = Math.min(SH_N - 1, Math.ceil((pz + rr - z0) / texel));
      if (gi0 > gi1 || gj0 > gj1) continue;
      const inv = 1 / (rr * rr);
      for (let j = gj0; j <= gj1; j++) {
        const dz = z0 + (j + 0.5) * texel - pz;
        for (let k = gi0; k <= gi1; k++) {
          const dx = x0 + (k + 0.5) * texel - px;
          const q = (dx * dx + dz * dz) * inv;
          if (q >= 1) continue;
          const v = (1 - q) * (1 - q) * w * 1.4;
          const o = j * SH_N + k;
          acc[o] += v * (1 - acc[o]);
        }
      }
    }
    const data = tex.image.data as Uint8Array;
    for (let o = 0; o < acc.length; o++) data[o * 4] = Math.min(255, Math.round(acc[o] * 255));
    tex.needsUpdate = true;
    CLOUD_SHADOW.uCloudWin.value.set(x0, z0, 1 / SH_SIZE, 0.62);
  }

  dispose(): void {
    if (CLOUD_SHADOW.uCloudSh.value === this.shTex) {
      CLOUD_SHADOW.uCloudSh.value = CLOUD_SHADOW_BLANK;
      CLOUD_SHADOW.uCloudWin.value.w = 0;
    }
    this.shTex?.dispose();
    this.atlas.dispose();
    this.geo.dispose();
    this.mat.dispose();
    this.veil.geometry.dispose();
    this.veilMat.dispose();
  }

  private newTunnel(key: object, x: number, y: number, z: number, r: number): Tunnel {
    if (this.tunnels.length >= MAX_TUN * 2) this.tunnels.shift();
    const t: Tunnel = { ax: x, ay: y, az: z, bx: x, by: y, bz: z, r0: r, age: 0, last: this.time, key };
    // newest first so the uniform array always holds the freshest holes
    this.tunnels.unshift(t);
    return t;
  }
}

function segDist(px: number, py: number, pz: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const l2 = abx * abx + aby * aby + abz * abz;
  let t = l2 > 1e-3 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = px - ax - abx * t, dy = py - ay - aby * t, dz = pz - az - abz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
