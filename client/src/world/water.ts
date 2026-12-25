// Lake, river and sea water for SKYLINE TITANS. One transparent mesh:
// - Gerstner swell in the vertex shader (medium/high), re-evaluated per pixel
//   for the normal and the Jacobian of the horizontal displacement: whitecaps
//   form where the surface folds (J -> 0), the way real wind-sea crests break.
// - Planar reflection (medium/high): the scene is rendered from a camera
//   mirrored under the water plane into a half-float target and sampled with
//   wave-normal distortion, Fresnel-blended over the depth-tinted body. Low
//   keeps the analytic sky reflection (no extra render pass).
// - Sun specular + glitter, subsurface glow on crests, shore and surf foam.
// Caustics on the bed are drawn by the ground shader (GLSL_CAUSTIC).
import * as THREE from "three";
import { WORLD } from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, GLSL_WAVES, type AtmoUniforms } from "./shaders";
import { TERRAIN_EXTENT, buildWaterGeometry, terrainHeight } from "./terrain";
import type { Quality } from "./Environment";

/** Open bay (swell, surf) vs lake/river water (calm). Mirrored in the shaders. */
export function isSeaWater(x: number, z: number): boolean {
  return x > 400 && z < 560 + Math.max(0, x - 760) * 0.45;
}

/** Swell amplitude scale (m) at a water point; mirrored in the vertex shader. */
export function swellAmp(x: number, depth: number, z = 0): number {
  const sea = isSeaWater(x, z) ? 1 : 0;
  const a = sea ? 0.34 : 0.06;
  const t = Math.min(1, Math.max(0, (depth - 0.3) / 3.7));
  return a * t * t * (3 - 2 * t);
}

// The four long Gerstner waves of GLSL_WAVES.stSwell: direction, wavelength, relative amplitude.
const WAVES: [number, number, number, number][] = [
  [0.9435, 0.3313, 34.0, 0.5],
  [0.7593, -0.6508, 21.0, 0.32],
  [-0.2873, 0.9578, 13.0, 0.2],
  [0.995, 0.0995, 7.5, 0.1],
];

export interface SwellSample {
  /** Surface height above WORLD.WATER_Y (m). */
  h: number;
  /** Surface slope dh/dx, dh/dz. */
  sx: number;
  sz: number;
}

/**
 * Height and slope of the rendered swell at (x, z), time t. Matches the vertex
 * shader (including its fade with camera distance) so floating things ride
 * the visible waves. Zero on low quality, where the water is flat.
 */
export function swellAt(x: number, z: number, t: number, camX: number, camZ: number, out: SwellSample): SwellSample {
  out.h = 0;
  out.sx = 0;
  out.sz = 0;
  const depth = WORLD.WATER_Y - terrainHeight(x, z);
  let amp = swellAmp(x, depth, z);
  const cd = Math.hypot(x - camX, z - camZ);
  amp *= 1 - THREE.MathUtils.smoothstep(cd, 380, 900);
  if (amp < 0.001) return out;
  for (const [dx, dz, L, A] of WAVES) {
    const k = (Math.PI * 2) / L;
    const ph = k * (dx * x + dz * z - Math.sqrt(9.8 / k) * t);
    const a = A * amp;
    out.h += a * Math.sin(ph);
    const c = k * a * Math.cos(ph);
    out.sx += dx * c;
    out.sz += dz * c;
  }
  return out;
}

// ------------------------------------------------------------------ reflection

const _v = new THREE.Vector3();
const _look = new THREE.Vector3();
const _target = new THREE.Vector3();
const _rot = new THREE.Matrix4();
const _plane = new THREE.Plane();
const _clip = new THREE.Vector4();
const _q = new THREE.Vector4();
const _n = new THREE.Vector3(0, 1, 0);
const _frustum = new THREE.Frustum();
const _pv = new THREE.Matrix4();
const _size = new THREE.Vector2();

/**
 * Mirror camera + render target for the planar reflection. Rendered from the
 * water mesh's onBeforeRender (like three's Reflector), once per frame, only
 * when a patch of water is actually in view.
 */
class PlanarReflection {
  readonly target: THREE.WebGLRenderTarget;
  readonly texMatrix = new THREE.Matrix4();
  readonly on = { value: 0 };
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly cells: THREE.Box3[] = [];
  private readonly scale: number;
  private readonly farCap: number;
  private lastTime = -1;
  private busy = false;
  /** Small props left out of the mirror image on medium (cheaper pass). */
  private readonly skipNames: Set<string> | null;
  private skip: THREE.Object3D[] = [];
  private skipScan = 0;

  constructor(
    quality: Quality,
    private readonly time: { value: number },
  ) {
    this.scale = quality === "high" ? 0.5 : 0.33;
    this.farCap = quality === "high" ? 9000 : 3200;
    this.skipNames = quality === "high" ? null : new Set(["StreetFurniture", "RoofProps", "WaterTanks", "Crowd", "Debris"]);
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: true });
    this.target.texture.generateMipmaps = false;
    this.target.texture.minFilter = THREE.LinearFilter;
    this.target.texture.magFilter = THREE.LinearFilter;
    this.target.texture.name = "WaterReflection";
    // Coarse grid of the water areas, to skip the pass when none is on screen.
    const C = 120;
    const E = TERRAIN_EXTENT;
    const Y = WORLD.WATER_Y;
    for (let z = -E; z < E; z += C) {
      for (let x = -E; x < E; x += C) {
        let wet = false;
        for (let k = 0; k < 9 && !wet; k++) {
          const sx = x + ((k % 3) + 0.5) * (C / 3);
          const sz = z + (Math.floor(k / 3) + 0.5) * (C / 3);
          wet = terrainHeight(sx, sz) < Y - 0.2;
        }
        if (wet) this.cells.push(new THREE.Box3(new THREE.Vector3(x, Y - 1, z), new THREE.Vector3(x + C, Y + 1, z + C)));
      }
    }
  }

  private waterInView(camera: THREE.PerspectiveCamera): boolean {
    _pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pv);
    const cx = camera.position.x;
    const cz = camera.position.z;
    const reach = Math.min(camera.far, 6000);
    for (const b of this.cells) {
      const dx = Math.max(b.min.x - cx, 0, cx - b.max.x);
      const dz = Math.max(b.min.z - cz, 0, cz - b.max.z);
      if (dx * dx + dz * dz > reach * reach) continue;
      if (_frustum.intersectsBox(b)) return true;
    }
    return false;
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, water: THREE.Object3D) {
    if (this.busy || this.lastTime === this.time.value) return;
    if (!(camera instanceof THREE.PerspectiveCamera) || scene.overrideMaterial) return;
    this.lastTime = this.time.value;
    const Y = WORLD.WATER_Y;
    camera.updateMatrixWorld();
    const camY = camera.position.y;
    // Under water, or so high that the water is a smear of the far haze: no pass.
    if (camY < Y + 0.05 || camY > 1600 || !this.waterInView(camera)) {
      this.on.value = 0;
      return;
    }
    renderer.getDrawingBufferSize(_size);
    const w = Math.max(64, Math.round(_size.x * this.scale));
    const h = Math.max(64, Math.round(_size.y * this.scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    // Mirror the camera in the plane y = Y (same construction as three's Reflector).
    const cam = this.cam;
    const camPos = _v.setFromMatrixPosition(camera.matrixWorld);
    _rot.extractRotation(camera.matrixWorld);
    _look.set(0, 0, -1).applyMatrix4(_rot).add(camPos);
    cam.position.set(camPos.x, 2 * Y - camPos.y, camPos.z);
    _target.set(_look.x, 2 * Y - _look.y, _look.z);
    cam.up.set(0, 1, 0).applyMatrix4(_rot);
    cam.up.y = -cam.up.y;
    cam.lookAt(_target);
    cam.near = camera.near;
    cam.far = Math.min(camera.far, this.farCap);
    cam.updateMatrixWorld();
    cam.projectionMatrix.copy(camera.projectionMatrix);
    // Use the far cap in the projection too (cheaper culling of distant terrain).
    if (cam.far < camera.far) {
      const e = cam.projectionMatrix.elements;
      const n = cam.near;
      const f = cam.far;
      e[10] = -(f + n) / (f - n);
      e[14] = (-2 * f * n) / (f - n);
    }
    this.texMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.texMatrix.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    // Oblique near plane = the water plane, so nothing under the surface reflects.
    _plane.setFromNormalAndCoplanarPoint(_n, _target.set(0, Y - 0.05, 0));
    _plane.applyMatrix4(cam.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const pe = cam.projectionMatrix.elements;
    _q.set((Math.sign(_clip.x) + pe[8]) / pe[0], (Math.sign(_clip.y) + pe[9]) / pe[5], -1, (1 + pe[10]) / pe[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    pe[2] = _clip.x;
    pe[6] = _clip.y;
    pe[10] = _clip.z + 1;
    pe[14] = _clip.w;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevShadow = renderer.shadowMap.autoUpdate;
    if (this.skipNames && --this.skipScan <= 0) {
      // Re-scan now and then: props are rebuilt with the quality setting.
      this.skipScan = 300;
      this.skip = [];
      const names = this.skipNames;
      scene.traverse((o) => {
        if (names.has(o.name)) this.skip.push(o);
      });
    }
    const hidden: THREE.Object3D[] = [];
    for (const o of this.skip) {
      if (o.visible) {
        o.visible = false;
        hidden.push(o);
      }
    }
    this.busy = true;
    water.visible = false;
    renderer.xr.enabled = false;
    renderer.shadowMap.autoUpdate = false; // reuse this frame's shadow maps
    renderer.setRenderTarget(this.target);
    renderer.state.buffers.depth.setMask(true);
    if (renderer.autoClear === false) renderer.clear();
    renderer.render(scene, cam);
    renderer.xr.enabled = prevXr;
    renderer.shadowMap.autoUpdate = prevShadow;
    renderer.setRenderTarget(prevTarget);
    water.visible = true;
    for (const o of hidden) o.visible = true;
    this.busy = false;
    this.on.value = 1;
  }

  dispose() {
    this.target.dispose();
  }
}

// ------------------------------------------------------------------ material

export function buildWater(atmo: AtmoUniforms, spacing: number, quality: Quality, sunColor: THREE.Color): THREE.Mesh {
  const geo = buildWaterGeometry(spacing);
  const defines: Record<string, number> = {};
  if (quality === "low") defines.ST_LOW = 1;
  else {
    defines.ST_WAVES = 1;
    defines.ST_REFL = 1;
  }
  const refl = quality === "low" ? null : new PlanarReflection(quality, atmo.uTime);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...atmo,
      uSunColor: { value: sunColor.clone() },
      tRefl: { value: refl ? refl.target.texture : null },
      uReflMat: { value: refl ? refl.texMatrix : new THREE.Matrix4() },
      uReflOn: refl ? refl.on : { value: 0 },
    },
    defines,
    vertexShader: /* glsl */ `
      attribute float aDepth;
      uniform float uTime;
      varying float vDepth;
      varying vec3 vWp;
      varying vec2 vP0;
      varying float vAmp;
      varying float vSea;
      varying vec3 vSwell;
      ${GLSL_WAVES}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDepth = aDepth;
        vP0 = wp.xz;
        vSwell = vec3(0.0);
        vAmp = 0.0;
        float sea = step(400.0, wp.x) * step(wp.z, 560.0 + max(0.0, wp.x - 760.0) * 0.45);
        vSea = sea;
#ifdef ST_WAVES
        float amp = mix(0.06, 0.34, sea) * smoothstep(0.3, 4.0, aDepth);
        amp *= 1.0 - smoothstep(380.0, 900.0, length(wp.xz - cameraPosition.xz));
        vAmp = amp;
        if (amp > 0.001) {
          vec2 sl;
          vec3 d = stSwell(wp.xz, uTime, amp, sl);
          wp.xyz += d;
          vSwell = vec3(sl, d.y / max(amp, 1e-3));
        }
#endif
        vWp = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunColor;
      uniform sampler2D tRefl;
      uniform mat4 uReflMat;
      uniform float uReflOn;
      varying float vDepth;
      varying vec3 vWp;
      varying vec2 vP0;
      varying float vAmp;
      varying float vSea;
      varying vec3 vSwell;
      ${GLSL_COMMON}
      ${GLSL_ATMO}
      ${GLSL_WAVES}
      float stFoot;
      float stWarp;
      // Gradient of one sine wave, faded out once its wavelength gets close
      // to the pixel footprint (prevents moire toward the horizon).
      vec2 stWave(vec2 p, vec2 dir, float k, float a, float s) {
        float lodK = 1.0 - smoothstep(0.08, 0.35, stFoot * k / 6.2832);
        return dir * (a * k * cos(dot(p, dir) * k + uTime * s + stWarp * (0.6 + k))) * lodK;
      }
      void main() {
        // Terrain above the waterline: emit nothing. (No discard: it would
        // disable early-z for the many water fragments hidden under ground.)
        if (vDepth < 0.0) {
          gl_FragColor = vec4(0.0);
          return;
        }
        vec3 toCam = cameraPosition - vWp;
        float dist = length(toCam);
        vec3 V = toCam / dist;
        vec2 p = vWp.xz;
        float t = uTime;
        stFoot = max(length(dFdx(p)), length(dFdy(p)));
        // Low-frequency phase warp breaks up the regular swell bands.
        stWarp = stNoise(p * 0.011) * 7.0 + stNoise(p * 0.027 + 3.1) * 3.0;
        float fade = 1.0 - smoothstep(0.08, 0.35, stFoot * 0.33 / 6.2832 * 6.0);
        float lake = 1.0 - vSea;
        vec2 g = vec2(0.0);
        g += stWave(p, normalize(vec2(1.0, 0.3)), 0.19, 0.06, 1.0);
        g += stWave(p, normalize(vec2(-0.4, 1.0)), 0.31, 0.05, 1.4);
        g += stWave(p, normalize(vec2(0.6, 0.8)), 0.43, 0.04, 1.7);
        g += stWave(p, normalize(vec2(0.8, -0.7)), 0.55, 0.035, 2.0) * (0.4 + 0.6 * fade);
        g += stWave(p, normalize(vec2(-0.9, -0.2)), 1.1, 0.018, 2.9) * fade;
        g += stWave(p, normalize(vec2(0.2, -1.0)), 1.9, 0.009, 3.8) * fade;
        // Two scrolling noise octaves of capillary detail.
        vec2 q = p * 0.33 + vec2(t * 0.14, t * 0.08);
        float n0 = stNoise(q);
        g += vec2(stNoise(q + vec2(0.3, 0.0)) - n0, stNoise(q + vec2(0.0, 0.3)) - n0) / 0.3 * 0.1 * fade;
#ifndef ST_LOW
        vec2 q2 = p * 0.9 - vec2(t * 0.21, -t * 0.17);
        float m0 = stNoise(q2);
        float fade2 = 1.0 - smoothstep(0.05, 0.25, stFoot * 0.9);
        g += vec2(stNoise(q2 + vec2(0.25, 0.0)) - m0, stNoise(q2 + vec2(0.0, 0.25)) - m0) / 0.25 * 0.035 * fade2;
#endif
        g *= mix(1.0, 0.45, lake);
        // Swell: per-pixel Gerstner slope + Jacobian (folding) on medium/high.
        float J = 1.0;
        float hn = vSwell.z;
#ifdef ST_WAVES
        if (vAmp > 0.001) {
          vec2 sl;
          float chop = 1.0 - smoothstep(0.12, 0.5, stFoot * 0.35);
          J = stSwellJ(vP0, t, vAmp, vAmp / 0.34, chop, sl, hn);
          g += sl;
        }
#else
        g += vSwell.xy;
#endif
        vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
        float NdV = max(dot(N, V), 0.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);
        vec3 refl = stSky(R, 0.0, 0.0);
#ifdef ST_REFL
        if (uReflOn > 0.5) {
          // Planar mirror image of the scene, rippled by the surface normal.
          vec4 rc = uReflMat * vec4(vP0.x, ${WORLD.WATER_Y.toFixed(2)}, vP0.y, 1.0);
          vec2 ruv = rc.xy / rc.w + N.xz * (0.07 / (1.0 + dist * 0.012));
          float inside = smoothstep(-0.01, 0.01, ruv.x) * smoothstep(1.01, 0.99, ruv.x)
                       * smoothstep(-0.01, 0.01, ruv.y) * smoothstep(1.01, 0.99, ruv.y);
          vec3 planar = texture2D(tRefl, clamp(ruv, vec2(0.002), vec2(0.998))).rgb;
          refl = mix(refl, planar, inside);
        }
#endif
        // Body colour: light absorbed with depth (turquoise shallows -> deep).
        float absorb = 1.0 - exp(-vDepth / mix(4.5, 2.5, lake));
        vec3 shallow = mix(vec3(0.05, 0.21, 0.19), vec3(0.06, 0.15, 0.09), lake);
        vec3 deep = mix(vec3(0.006, 0.03, 0.055), vec3(0.01, 0.035, 0.03), lake);
        float sunUp = 0.6 + 0.8 * max(uSunDir.y, 0.0);
        vec3 body = mix(shallow, deep, absorb) * sunUp;
        // Subsurface glow through the back of swell crests facing the sun.
        body += vec3(0.02, 0.09, 0.08) * max(hn, 0.0) * max(dot(-V.xz, uSunDir.xz), 0.0) * (1.0 - lake);
#ifndef ST_LOW
        // Faint caustic shimmer seen through the shallows (the bed has its own).
        vec2 cq = p * 0.42 + N.xz * 0.6;
        float c1 = stNoise(cq + vec2(t * 0.31, t * 0.17));
        float c2 = stNoise(cq * 1.37 - vec2(t * 0.23, -t * 0.27) + 5.0);
        float ca = pow(1.0 - abs(c1 - c2), 9.0);
        body += vec3(0.22, 0.32, 0.26) * ca * (1.0 - smoothstep(0.3, 3.5, vDepth)) * sunUp * 0.3 * fade;
#endif
        vec3 col = mix(body, refl, fres);
        vec3 H = normalize(V + uSunDir);
        float NdH = max(dot(N, H), 0.0);
        col += uSunColor * (pow(NdH, 1200.0) * 30.0 + pow(NdH, 140.0) * 0.5);
#ifndef ST_LOW
        // Glitter: sparse flashing facets around the sun path.
        vec2 gc = floor(p * 2.2) + floor(t * 7.0) * vec2(7.1, 3.3);
        float spark = step(0.992, stHash12(gc)) * pow(NdH, 40.0) * fade;
        col += uSunColor * spark * 14.0;
#endif
        // Foam: lapping at the shoreline, whitecaps where the swell folds
        // (Jacobian), surf lines breaking on Sunset Beach.
        float foam = (1.0 - smoothstep(0.0, 0.8, vDepth))
          * smoothstep(0.35, 0.75, stNoise(p * 0.7 + vec2(t * 0.35, -t * 0.2)) + 0.35 * sin(vDepth * 10.0 - t * 1.8));
#ifdef ST_WAVES
        float foamTex = stNoise(vP0 * 1.1 + vec2(t * 0.25, -t * 0.1)) * 0.6 + stNoise(vP0 * 3.7 - vec2(t * 0.4, t * 0.3)) * 0.4;
        float cap = smoothstep(0.62, 0.28, J) * smoothstep(0.3, 0.7, foamTex + 0.15);
        float trail = smoothstep(0.85, 0.55, J) * smoothstep(0.55, 0.85, foamTex) * 0.35;
        float crest = clamp(cap + trail, 0.0, 1.0) * (1.0 - lake);
#else
        float crest = smoothstep(0.62, 0.95, vSwell.z) * smoothstep(0.45, 0.8, stNoise(p * 0.5 + t * 0.3)) * (1.0 - lake);
#endif
        float beach = vWp.z < 0.0 ? smoothstep(640.0, 780.0, vWp.x) * (1.0 - lake) : 0.0;
        if (beach > 0.0) {
          float ph = vDepth * 2.1 + t * 1.25 + stNoise(p * 0.03) * 3.0;
          float band = smoothstep(0.78, 0.97, sin(ph)) * smoothstep(0.15, 0.7, vDepth) * (1.0 - smoothstep(1.6, 3.8, vDepth));
          band *= 0.55 + 0.45 * stNoise(p * 0.35 + vec2(t * 0.4, 0.0));
          foam = max(foam, band * beach);
        }
        foam = clamp(foam + crest * 0.85, 0.0, 1.0);
        vec3 foamCol = vec3(0.74, 0.77, 0.76) * sunUp * (0.75 + 0.25 * max(dot(N, uSunDir), 0.0));
        col = mix(col, foamCol, foam * 0.8);
        float alpha = mix(0.3, 0.95, smoothstep(0.0, 3.2, vDepth));
        alpha = max(max(alpha, fres), foam * 0.8);
        col = stFog(col, vWp);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: true,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "Water";
  mesh.renderOrder = -1; // first among transparents (effects above water draw after)
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  if (refl) {
    mesh.onBeforeRender = (renderer, scene, camera) => refl.render(renderer, scene as THREE.Scene, camera, mesh);
    mesh.userData.dispose = () => refl.dispose();
  }
  return mesh;
}
