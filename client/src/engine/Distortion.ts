// Screen-space refraction: sonic-boom shockwaves and jet heat haze.
//
// World-space sources are projected to the screen each frame and fed to one
// full-screen shader that bends the rendered image. A shockwave is a thin
// expanding ring of compressed air: it pushes pixels outward at its front and
// splits the colour channels slightly, like a real refractive pressure shell.
// Heat haze wobbles the image behind jet nozzles. The pass switches itself off
// when nothing is active, so idle frames pay nothing.
import * as THREE from "three";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

const MAX_SHOCK = 6;
const MAX_HEAT = 12;

interface Shock {
  x: number;
  y: number;
  z: number;
  /** Final world radius (m). */
  radius: number;
  /** Seconds to reach it. */
  life: number;
  strength: number;
  t: number;
}

const DistortionShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAspect: { value: 1 },
    uTime: { value: 0 },
    // xy = centre (uv), z = radius (uv height units), w = strength
    uShock: { value: Array.from({ length: MAX_SHOCK }, () => new THREE.Vector4()) },
    // ring width per shock (uv height units)
    uShockW: { value: new Float32Array(MAX_SHOCK) },
    uShockN: { value: 0 },
    // xy = centre (uv), z = radius (uv height units), w = strength
    uHeat: { value: Array.from({ length: MAX_HEAT }, () => new THREE.Vector4()) },
    uHeatN: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    #define MAX_SHOCK ${MAX_SHOCK}
    #define MAX_HEAT ${MAX_HEAT}
    uniform sampler2D tDiffuse;
    uniform float uAspect;
    uniform float uTime;
    uniform vec4 uShock[MAX_SHOCK];
    uniform float uShockW[MAX_SHOCK];
    uniform int uShockN;
    uniform vec4 uHeat[MAX_HEAT];
    uniform int uHeatN;
    varying vec2 vUv;
    float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n2(vec2 p) {
      vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    void main() {
      vec2 off = vec2(0.0);
      float split = 0.0;
      float glint = 0.0;
      for (int i = 0; i < MAX_SHOCK; i++) {
        if (i >= uShockN) break;
        vec4 s = uShock[i];
        vec2 d = vUv - s.xy;
        d.x *= uAspect;
        float r = length(d);
        float w = max(uShockW[i], 1e-4);
        float x = (r - s.z) / w;
        // compression front pushes outward, the thin rarefaction behind pulls back in
        float prof = x * exp(-x * x * 2.5) * -1.6 + exp(-(x + 1.4) * (x + 1.4) * 1.2) * -0.25;
        float ang = atan(d.y, d.x);
        float wob = 0.8 + 0.4 * n2(vec2(ang * 6.0, s.z * 20.0));
        vec2 dir = d / max(r, 1e-4);
        dir.x /= uAspect;
        float k = prof * s.w * wob * w;
        off += dir * k;
        split += abs(k);
        glint += exp(-x * x * 6.0) * s.w;
      }
      for (int i = 0; i < MAX_HEAT; i++) {
        if (i >= uHeatN) break;
        vec4 h = uHeat[i];
        vec2 d = vUv - h.xy;
        d.x *= uAspect;
        float r = length(d) / max(h.z, 1e-4);
        if (r > 1.0) continue;
        float fall = (1.0 - r) * (1.0 - r);
        vec2 q = (d / max(h.z, 1e-3)) * 2.5;
        // shimmer churns upward
        vec2 n = vec2(n2(q * 3.0 + vec2(0.0, -uTime * 7.0)), n2(q * 3.0 + vec2(5.2, -uTime * 9.0))) - 0.5;
        off += n * fall * h.w * h.z * 0.045;
      }
      // several overlapping shocks must not tear the frame apart
      float ol = length(off);
      if (ol > 0.028) off *= 0.028 / ol;
      vec2 uv = clamp(vUv + off, vec2(0.001), vec2(0.999));
      vec4 c = texture2D(tDiffuse, uv);
      if (split > 1e-5) {
        // a little chromatic separation across the shock front
        vec2 ca = off * 0.06;
        c.r = texture2D(tDiffuse, clamp(uv + ca, vec2(0.001), vec2(0.999))).r;
        c.b = texture2D(tDiffuse, clamp(uv - ca, vec2(0.001), vec2(0.999))).b;
      }
      // faint bright rim where the shell catches the light
      c.rgb += vec3(0.9, 0.95, 1.0) * min(glint, 1.5) * 0.04;
      gl_FragColor = c;
    }`,
};

const _v = new THREE.Vector3();

export class Distortion {
  readonly pass: ShaderPass;
  private shocks: Shock[] = [];
  private heat: number[] = [];
  /** Jet heat haze (off on the Low preset: shockwaves only). */
  heatEnabled = true;

  constructor() {
    this.pass = new ShaderPass(DistortionShader);
    this.pass.enabled = false;
  }

  /** Expanding refractive pressure shell centred at a world point. */
  shock(x: number, y: number, z: number, radius: number, life: number, strength = 1) {
    if (this.shocks.length >= MAX_SHOCK) this.shocks.shift();
    this.shocks.push({ x, y, z, radius, life, strength, t: 0 });
  }

  /** One hot-air source for this frame only (world position, world radius, 0..1). */
  addHeat = (x: number, y: number, z: number, r: number, k: number) => {
    if (!this.heatEnabled || this.heat.length >= MAX_HEAT * 5) return;
    this.heat.push(x, y, z, r, k);
  };

  /** Project this frame's sources; call right before rendering. */
  update(dt: number, time: number, camera: THREE.PerspectiveCamera, width: number, height: number) {
    const u = this.pass.uniforms;
    // the camera moved this frame; its view matrix is refreshed only at render time
    camera.updateMatrixWorld();
    u.uAspect.value = width / Math.max(1, height);
    u.uTime.value = time;
    // world size at distance d -> uv height units
    const fy = 0.5 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const cam = camera.position;
    for (let i = this.shocks.length - 1; i >= 0; i--) {
      this.shocks[i].t += dt;
      if (this.shocks[i].t >= this.shocks[i].life) this.shocks.splice(i, 1);
    }
    let n = 0;
    const sv = u.uShock.value as THREE.Vector4[];
    const sw = u.uShockW.value as Float32Array;
    for (const s of this.shocks) {
      if (n >= MAX_SHOCK) break;
      const f = s.t / s.life;
      _v.set(s.x, s.y, s.z);
      const dist = Math.max(1, _v.distanceTo(cam));
      // fast start, slowing expansion
      const grow = 1 - Math.pow(1 - f, 2.2);
      const rw = s.radius * (0.06 + 0.94 * grow);
      const fade = (1 - f) * (1 - f);
      if (rw > dist * 0.9) {
        // small ripples that pass the camera are not felt
        if (s.radius < 30) continue;
        // the shell has swept over the camera: a screen-filling ring passing outward
        const past = Math.min(1, (rw - dist * 0.9) / Math.max(1, s.radius * 0.5));
        sv[n].set(0.5, 0.5, 0.15 + 0.7 * past, s.strength * fade * 0.45);
        sw[n] = 0.06;
      } else {
        _v.project(camera);
        if (_v.z > 1) continue;
        const rUv = (rw / dist) * fy;
        sv[n].set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5, rUv, s.strength * fade * 1.6);
        sw[n] = Math.max(0.006, rUv * 0.2);
      }
      n++;
    }
    u.uShockN.value = n;
    let h = 0;
    const hv = u.uHeat.value as THREE.Vector4[];
    for (let i = 0; i < this.heat.length && h < MAX_HEAT; i += 5) {
      _v.set(this.heat[i], this.heat[i + 1], this.heat[i + 2]);
      const dist = _v.distanceTo(cam);
      if (dist > 160) continue;
      _v.project(camera);
      if (_v.z > 1 || Math.abs(_v.x) > 1.3 || Math.abs(_v.y) > 1.3) continue;
      const rUv = Math.min(0.16, (this.heat[i + 3] / Math.max(0.5, dist)) * fy);
      if (rUv < 0.004) continue;
      hv[h++].set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5, rUv, this.heat[i + 4] * (1 - dist / 160));
    }
    u.uHeatN.value = h;
    this.heat.length = 0;
    this.pass.enabled = n > 0 || h > 0;
  }

  clear() {
    this.shocks.length = 0;
    this.heat.length = 0;
    this.pass.enabled = false;
  }
}
