// One-draw-call effect pool for the environment: smoke, dust, fire, embers,
// water spray (billboards), scorch decals and launch-pad emblems (oriented
// quads), water ripples (follow the swell), pad light columns (axial
// billboards) and engine glows. Motion is analytic in the vertex shader, so
// the CPU only writes an instance when something spawns. Blending is
// premultiplied alpha: alpha-blended types write (rgb * a, a), additive types
// write (rgb, 0), so both mix in the same draw.
import * as THREE from "three";
import { GLSL_ATMO, GLSL_COMMON, GLSL_WAVES, type AtmoUniforms } from "./shaders";
import type { Quality } from "./Environment";

export const FX_SMOKE = 0;
export const FX_DUST = 1;
export const FX_FIRE = 2;
export const FX_EMBER = 3;
export const FX_SCORCH = 4;
export const FX_RIPPLE = 5;
export const FX_PAD = 6;
export const FX_BEAM = 7;
export const FX_GLOW = 8;
export const FX_SPRAY = 9;

const RIPPLES = 32;
const PADS = 8;
const GLOWS = 40;

/** Procedural 2x2 atlas: three soft puffs and a flame tongue (single channel). */
function makePuffTexture(): THREE.DataTexture {
  const S = 256;
  const H = S / 2;
  const data = new Uint8Array(S * S * 4);
  const hash = (x: number, y: number, s: number) => {
    const h = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453;
    return h - Math.floor(h);
  };
  const vnoise = (x: number, y: number, s: number) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, y: number, s: number) => {
    let sum = 0, amp = 0.5;
    for (let o = 0; o < 4; o++) {
      sum += amp * vnoise(x, y, s + o * 13);
      x *= 2.03; y *= 2.03; amp *= 0.5;
    }
    return sum;
  };
  for (let q = 0; q < 4; q++) {
    const ox = (q % 2) * H, oy = Math.floor(q / 2) * H;
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < H; i++) {
        const u = (i + 0.5) / H * 2 - 1;
        const v = (j + 0.5) / H * 2 - 1;
        let a: number;
        if (q < 3) {
          const n = fbm(u * 2.2 + q * 5.1, v * 2.2 + q * 3.7, q);
          const d = Math.hypot(u, v) * (1 + (n - 0.5) * 0.9);
          a = Math.max(0, 1 - d);
          a = a * a * (3 - 2 * a) * (0.55 + 0.6 * fbm(u * 5 + 9, v * 5, q + 7));
        } else {
          const vn = (v + 1) / 2; // 0 bottom .. 1 top
          const n = fbm(u * 3, v * 3 + 2, 11);
          const w = 0.75 * (1 - vn * 0.85) + 0.05;
          const x = Math.abs(u + (n - 0.5) * 0.35 * vn) / w;
          a = Math.max(0, 1 - x * x) * Math.min(1, vn / 0.12) * Math.max(0, 1 - Math.pow(vn, 1.6)) * (0.6 + 0.6 * n);
        }
        const k = ((oy + j) * S + ox + i) * 4;
        const b = Math.round(Math.min(1, Math.max(0, a)) * 255);
        data[k] = b; data[k + 1] = b; data[k + 2] = b; data[k + 3] = 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export class Fx {
  readonly mesh: THREE.Mesh;
  readonly particleCap: number;
  readonly scorchCap: number;
  private readonly a: Float32Array;
  private readonly b: Float32Array;
  private readonly c: Float32Array;
  private readonly attrs: THREE.InstancedBufferAttribute[];
  private readonly tex: THREE.DataTexture;
  private readonly time: { value: number };
  private dirtyLo = Infinity;
  private dirtyHi = -1;
  // Ranges.
  private readonly rippleBase = 0;
  private readonly scorchBase = RIPPLES;
  private readonly padBase: number;
  private readonly glowBase: number;
  private readonly partBase: number;
  private rippleNext = 0;
  private scorchNext = 0;
  private partNext = 0;

  constructor(atmo: AtmoUniforms, quality: Quality) {
    this.time = atmo.uTime;
    this.particleCap = quality === "high" ? 640 : quality === "medium" ? 400 : 200;
    this.scorchCap = quality === "low" ? 100 : 200;
    this.padBase = this.scorchBase + this.scorchCap;
    this.glowBase = this.padBase + PADS;
    this.partBase = this.glowBase + GLOWS;
    const n = this.partBase + this.particleCap;

    const plane = new THREE.PlaneGeometry(1, 1, 5, 5);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(plane.index);
    geo.setAttribute("position", plane.attributes.position);
    geo.setAttribute("uv", plane.attributes.uv);
    this.a = new Float32Array(n * 4);
    this.b = new Float32Array(n * 4);
    this.c = new Float32Array(n * 4);
    // Everything starts dead (spawn time far in the future).
    for (let i = 0; i < n; i++) {
      this.a[i * 4 + 3] = 1e9;
      this.b[i * 4 + 3] = 1;
    }
    this.attrs = [
      new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage),
      new THREE.InstancedBufferAttribute(this.b, 4).setUsage(THREE.DynamicDrawUsage),
      new THREE.InstancedBufferAttribute(this.c, 4).setUsage(THREE.DynamicDrawUsage),
    ];
    geo.setAttribute("iA", this.attrs[0]);
    geo.setAttribute("iB", this.attrs[1]);
    geo.setAttribute("iC", this.attrs[2]);
    geo.instanceCount = n;
    this.tex = makePuffTexture();

    const defines: Record<string, number> = {};
    if (quality !== "low") defines.ST_WAVES = 1;
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...atmo, tPuff: { value: this.tex }, uWind: { value: new THREE.Vector2(2.2, 0.9) } },
      defines,
      vertexShader: /* glsl */ `
        attribute vec4 iA;
        attribute vec4 iB;
        attribute vec4 iC;
        uniform float uTime;
        uniform vec2 uWind;
        varying vec2 vUv;
        varying float vK;
        varying float vType;
        varying float vSeed;
        varying float vAge;
        varying vec3 vWp;
        ${GLSL_WAVES}
        void main() {
          float type = iC.w;
          float age = uTime - iA.w;
          float life = iB.w;
          float k = age / life;
          vUv = uv;
          vType = type;
          vSeed = iC.z;
          vAge = age;
          vK = k;
          if (age < 0.0 || k >= 1.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec2 c = position.xy;
          vec3 p0 = iA.xyz;
          vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 camU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 wp;
          if (type < 3.5 || type > 8.5) {
            vec3 v = iB.xyz;
            vec3 pos;
            float size;
            if (type > 8.5) {
              pos = p0 + v * age + vec3(0.0, -4.9 * age * age, 0.0);
              size = mix(iC.x, iC.y, k);
            } else {
              float drag = type < 0.5 ? 0.5 : type < 1.5 ? 0.42 : type < 2.5 ? 1.4 : 0.7;
              float rise = type < 0.5 ? 2.4 : type < 1.5 ? 0.7 : type < 2.5 ? 3.2 : 2.0;
              pos = p0 + v * (1.0 - exp(-drag * age)) / drag;
              pos.y += rise * age;
              pos.xz += uWind * age * min(age * 0.3, 1.0);
              size = mix(iC.x, iC.y, type < 1.5 ? sqrt(k) : k);
            }
            float ang = iC.z * 6.2832 + age * (fract(iC.z * 7.0) - 0.5) * 0.5;
            float ca = cos(ang), sa = sin(ang);
            vec2 rc = (type > 1.5 && type < 2.5) ? c * size : vec2(c.x * ca - c.y * sa, c.x * sa + c.y * ca) * size;
            if (type > 1.5 && type < 2.5) rc.y += 0.3 * size;
            wp = pos + camR * rc.x + camU * rc.y;
          } else if (type < 4.5 || (type > 5.5 && type < 6.5)) {
            vec3 N = normalize(iB.xyz);
            vec3 T = normalize(abs(N.y) < 0.9 ? cross(vec3(0.0, 1.0, 0.0), N) : cross(vec3(1.0, 0.0, 0.0), N));
            vec3 B = cross(N, T);
            float ang = type < 4.5 ? iC.z * 6.2832 : 0.0;
            vec3 T2 = T * cos(ang) + B * sin(ang);
            vec3 B2 = cross(N, T2);
            wp = p0 + (T2 * c.x + B2 * c.y) * iC.x;
            vec3 toC = cameraPosition - wp;
            float dc = length(toC);
            wp += toC / dc * min(0.03 + dc * 0.0015, dc * 0.5);
          } else if (type < 5.5) {
            float size = mix(iC.x, iC.y, 1.0 - (1.0 - k) * (1.0 - k));
            wp = p0 + vec3(c.x, 0.0, c.y) * size;
#ifdef ST_WAVES
            float amp = iB.x * (1.0 - smoothstep(380.0, 900.0, length(wp.xz - cameraPosition.xz)));
            if (amp > 0.001) {
              vec2 sl;
              wp += stSwell(wp.xz, uTime, amp, sl);
            }
#endif
            wp.y += 0.06;
          } else if (type < 7.5) {
            vec3 toC = cameraPosition - p0;
            vec3 side = cross(vec3(0.0, 1.0, 0.0), toC);
            side = dot(side, side) > 1e-4 ? normalize(side) : camR;
            wp = p0 + side * c.x * iC.x + vec3(0.0, (c.y + 0.5) * iC.y, 0.0);
          } else {
            wp = p0 + (camR * c.x + camU * c.y) * iC.x;
          }
          vWp = wp;
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D tPuff;
        varying vec2 vUv;
        varying float vK;
        varying float vType;
        varying float vSeed;
        varying float vAge;
        varying vec3 vWp;
        ${GLSL_COMMON}
        ${GLSL_ATMO}
        float stGauss(float x, float w) { float t = x / w; return exp(-t * t); }
        void main() {
          float type = vType;
          float k = vK;
          vec2 uv = vUv;
          vec3 rgb = vec3(0.0);
          float a = 0.0;
          float sunUp = 0.55 + 0.6 * max(uSunDir.y, 0.0);
          if (type < 1.5 || type > 8.5) {
            float q = floor(fract(vSeed * 3.17) * 3.0);
            vec2 off = vec2(mod(q, 2.0), floor(q / 2.0)) * 0.5;
            float tx = texture2D(tPuff, uv * 0.5 + off).r;
            float fade = smoothstep(0.0, 0.1, k) * (1.0 - smoothstep(0.5, 1.0, k));
            vec3 col;
            if (type < 0.5) {
              col = mix(vec3(0.035, 0.033, 0.032), vec3(0.12, 0.11, 0.1), fract(vSeed * 13.0)) * sunUp;
              col += vec3(0.5, 0.35, 0.2) * 0.05 * uv.y * sunUp;
              col = mix(col, vec3(0.16, 0.155, 0.15) * sunUp, k * 0.5);
              a = tx * fade * 0.85;
            } else if (type < 1.5) {
              col = vec3(0.34, 0.31, 0.27) * (0.65 + 0.4 * uv.y) * sunUp;
              a = tx * fade * 0.7;
            } else {
              col = vec3(0.8, 0.85, 0.88) * sunUp;
              a = tx * (1.0 - k) * 0.8;
            }
            rgb = stFog(col, vWp) * a;
          } else if (type < 2.5) {
            float tx = texture2D(tPuff, uv * 0.5 + vec2(0.5, 0.5)).r;
            float heat = 1.0 - k;
            vec3 col = mix(vec3(1.0, 0.16, 0.02), vec3(1.0, 0.72, 0.3), heat * heat) * (2.5 + 5.0 * heat * heat);
            float sm = smoothstep(0.5, 0.95, k);
            float T = exp(-stFogTau(vWp));
            rgb = col * tx * (1.0 - sm) * smoothstep(0.0, 0.08, k) * T;
            a = tx * sm * 0.5;
            rgb += vec3(0.03) * a;
          } else if (type < 3.5) {
            float d = length(uv - 0.5) * 2.0;
            float e = max(0.0, 1.0 - d);
            float fl = 0.6 + 0.4 * sin(uTime * 20.0 + vSeed * 50.0);
            rgb = vec3(1.0, 0.42, 0.07) * 8.0 * e * e * (1.0 - k) * fl * exp(-stFogTau(vWp));
          } else if (type < 4.5) {
            float d = length(uv - 0.5) * 2.0;
            float n = stFbm3(uv * 5.0 + vSeed * 13.0);
            float burn = smoothstep(1.0, 0.35, d + (n - 0.5) * 0.8);
            float core = smoothstep(0.6, 0.0, d + (n - 0.5) * 0.5);
            a = burn * 0.92 * (1.0 - smoothstep(0.85, 1.0, k));
            vec3 col = mix(vec3(0.05, 0.04, 0.035), vec3(0.008), core);
            col = stFog(col, vWp);
            float hot = exp(-vAge * 0.7) * core * (0.5 + 0.5 * n);
            rgb = col * a + vec3(1.0, 0.33, 0.05) * hot * 5.0;
          } else if (type < 5.5) {
            float d = length(uv - 0.5) * 2.0;
            float str = vSeed;
            float front = stGauss(d - 0.9, 0.05);
            float r2 = stGauss(d - 0.62, 0.06) * smoothstep(0.1, 0.3, k);
            float r3 = stGauss(d - 0.35, 0.07) * smoothstep(0.25, 0.45, k);
            float fade = pow(max(1.0 - k, 0.0), 1.5) * (1.0 - smoothstep(0.96, 1.0, d));
            vec3 foam = vec3(0.72, 0.78, 0.8) * sunUp;
            a = clamp((front + r2 * 0.55 + r3 * 0.3) * fade * (0.4 + 0.6 * str), 0.0, 1.0);
            rgb = stFog(foam, vWp) * a;
          } else if (type < 6.5) {
            vec2 c = uv - 0.5;
            float d = length(c) * 2.0;
            float ang = atan(c.y, c.x + 1e-6);
            vec3 col = vSeed > 0.5 ? vec3(1.0, 0.45, 0.1) : vec3(0.2, 0.75, 1.0);
            float pulse = 0.6 + 0.4 * sin(uTime * 3.0);
            float ring1 = stGauss(d - 0.92, 0.025);
            float dash = step(0.45, fract(ang / 6.2832 * 14.0 + uTime * 0.25));
            float ring2 = stGauss(d - 0.74, 0.035) * dash;
            float wave = stGauss(d - fract(uTime * 0.6), 0.05) * max(1.0 - d, 0.0);
            // Three chevrons pointing up-out (launch) around the centre.
            float ch = 0.0;
            for (int i = 0; i < 3; i++) {
              float aa = ang - float(i) * 2.0944 - uTime * 0.6;
              vec2 p = vec2(cos(aa), sin(aa)) * d;
              ch += step(abs(p.y), 0.5 - p.x * 0.9) * step(0.3, p.x) * step(p.x, 0.5) * step(0.25 - p.x * 0.5, abs(p.y) + 0.12) ;
            }
            float disc = (1.0 - smoothstep(0.0, 0.55, d)) * 0.25;
            float T = exp(-stFogTau(vWp));
            rgb = col * (ring1 * 3.0 + ring2 * 2.0 + wave * 1.5 + clamp(ch, 0.0, 1.0) * 1.6 * pulse + disc * pulse) * T;
          } else if (type < 7.5) {
            float x = abs(uv.x - 0.5) * 2.0;
            float y = uv.y;
            vec3 col = vSeed > 0.5 ? vec3(1.0, 0.45, 0.12) : vec3(0.25, 0.75, 1.0);
            float prof = pow(max(1.0 - x, 0.0), 2.5);
            float core = pow(max(1.0 - x, 0.0), 12.0);
            float vert = pow(clamp(1.0 - y, 0.0, 1.0), 1.4) * smoothstep(0.0, 0.01, y);
            float streak = 0.55 + 0.45 * stNoise(vec2(uv.x * 5.0, y * 40.0 - uTime * 3.0));
            float T = exp(-stFogTau(vWp) * 0.35);
            rgb = col * (prof * 0.5 * streak + core * 1.2) * vert * T;
          } else {
            float d = length(uv - 0.5) * 2.0;
            float g = exp(-d * d * 7.0) * 0.8 + exp(-d * d * 45.0) * 2.5;
            vec3 col = vSeed > 0.5 ? vec3(1.0, 0.6, 0.3) : vec3(0.45, 0.75, 1.0);
            float fl = 0.88 + 0.12 * sin(uTime * 37.0 + vSeed * 91.0);
            rgb = col * g * fl * 2.0 * exp(-stFogTau(vWp) * 0.5);
          }
          gl_FragColor = vec4(rgb, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = "EnvFx";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.matrixAutoUpdate = false;
  }

  private write(i: number, x: number, y: number, z: number, t0: number, bx: number, by: number, bz: number, life: number, s0: number, s1: number, seed: number, type: number) {
    const k = i * 4;
    const A = this.a, B = this.b, C = this.c;
    A[k] = x; A[k + 1] = y; A[k + 2] = z; A[k + 3] = t0;
    B[k] = bx; B[k + 1] = by; B[k + 2] = bz; B[k + 3] = life;
    C[k] = s0; C[k + 1] = s1; C[k + 2] = seed; C[k + 3] = type;
    if (i < this.dirtyLo) this.dirtyLo = i;
    if (i > this.dirtyHi) this.dirtyHi = i;
  }

  /** Spawn a billboard particle (smoke, dust, fire, ember, spray). */
  spawn(type: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number) {
    const i = this.partBase + this.partNext;
    this.partNext = (this.partNext + 1) % this.particleCap;
    this.write(i, x, y, z, this.time.value, vx, vy, vz, life, s0, s1, Math.random(), type);
  }

  ripple(x: number, y: number, z: number, amp: number, strength: number) {
    const s = Math.min(3, Math.max(0.05, strength));
    const i = this.rippleBase + this.rippleNext;
    this.rippleNext = (this.rippleNext + 1) % RIPPLES;
    this.write(i, x, y, z, this.time.value, amp, 0, 0, 2.0 + s * 0.8, 0.6 + s * 0.6, 5 + s * 9, Math.min(1, s), FX_RIPPLE);
  }

  scorch(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number) {
    const i = this.scorchBase + this.scorchNext;
    this.scorchNext = (this.scorchNext + 1) % this.scorchCap;
    const l = Math.hypot(nx, ny, nz) || 1;
    this.write(i, x, y, z, this.time.value, nx / l, ny / l, nz / l, 900, Math.max(0.3, size) * 2, 0, Math.random(), FX_SCORCH);
  }

  /** Hide scorch decals inside an AABB above minY (collapsed facade). */
  clearScorchIn(minX: number, minZ: number, maxX: number, maxZ: number, minY: number) {
    for (let j = 0; j < this.scorchCap; j++) {
      const i = this.scorchBase + j;
      const k = i * 4;
      if (this.a[k + 3] > 1e8) continue;
      const x = this.a[k], y = this.a[k + 1], z = this.a[k + 2];
      if (x > minX - 1.5 && x < maxX + 1.5 && z > minZ - 1.5 && z < maxZ + 1.5 && y > minY) {
        this.a[k + 3] = 1e9;
        if (i < this.dirtyLo) this.dirtyLo = i;
        if (i > this.dirtyHi) this.dirtyHi = i;
      }
    }
  }

  setPad(slot: number, x: number, y: number, z: number, r: number, beamH: number, orange: boolean) {
    const base = this.padBase + slot * 2;
    if (slot * 2 + 1 >= PADS) return;
    const seed = orange ? 1 : 0;
    this.write(base, x, y + 0.04, z, -1, 0, 1, 0, 1e12, r * 2.5, 0, seed, FX_PAD);
    this.write(base + 1, x, y, z, -1, 0, 0, 0, 1e12, r * 1.7, beamH, seed, FX_BEAM);
  }

  /** Engine glow slot (positions refreshed every frame by the space system). */
  setGlow(slot: number, x: number, y: number, z: number, size: number, warm: boolean) {
    if (slot >= GLOWS) return;
    this.write(this.glowBase + slot, x, y, z, -1, 0, 0, 0, 1e12, size, 0, warm ? 1 : 0, FX_GLOW);
  }

  clearParticles() {
    for (let j = 0; j < this.particleCap; j++) this.a[(this.partBase + j) * 4 + 3] = 1e9;
    for (let j = 0; j < RIPPLES; j++) this.a[(this.rippleBase + j) * 4 + 3] = 1e9;
    this.dirtyLo = 0;
    this.dirtyHi = this.partBase + this.particleCap - 1;
  }

  clearScorches() {
    for (let j = 0; j < this.scorchCap; j++) this.a[(this.scorchBase + j) * 4 + 3] = 1e9;
    this.dirtyLo = Math.min(this.dirtyLo, this.scorchBase);
    this.dirtyHi = Math.max(this.dirtyHi, this.scorchBase + this.scorchCap - 1);
  }

  /** Upload the instances written since the last frame. */
  flush() {
    if (this.dirtyHi < 0) return;
    const start = this.dirtyLo * 4;
    const count = (this.dirtyHi - this.dirtyLo + 1) * 4;
    // three.js clears the ranges after each upload; several updates without a render in
    // between accumulate (collapsed to one full upload if they pile up).
    for (const at of this.attrs) {
      if (at.updateRanges.length >= 6) {
        at.clearUpdateRanges();
        at.addUpdateRange(0, at.array.length);
      } else {
        at.addUpdateRange(start, count);
      }
      at.needsUpdate = true;
    }
    this.dirtyLo = Infinity;
    this.dirtyHi = -1;
  }

  dispose() {
    this.tex.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
