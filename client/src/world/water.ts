// Lake + harbour/sea water for SKYLINE TITANS. One transparent mesh: Gerstner
// swell in the vertex shader (medium/high), multi-octave scrolling normal
// detail, fresnel sky reflection, sun specular + glitter, depth-tinted body
// (turquoise shallows to deep blue), caustic shimmer in the shallows and
// animated shoreline / crest foam.
import * as THREE from "three";
import { GLSL_ATMO, GLSL_COMMON, GLSL_WAVES, type AtmoUniforms } from "./shaders";
import { buildWaterGeometry } from "./terrain";
import type { Quality } from "./Environment";

/** Swell amplitude scale (m) at a water point; mirrored in the vertex shader. */
/** Open bay (swell, surf) vs lake/river water (calm). Mirrored in the shaders. */
export function isSeaWater(x: number, z: number): boolean {
  return x > 400 && z < 560 + Math.max(0, x - 760) * 0.45;
}

export function swellAmp(x: number, depth: number, z = 0): number {
  const sea = isSeaWater(x, z) ? 1 : 0;
  const a = sea ? 0.34 : 0.06;
  const t = Math.min(1, Math.max(0, (depth - 0.3) / 3.7));
  return a * t * t * (3 - 2 * t);
}

export function buildWater(atmo: AtmoUniforms, spacing: number, quality: Quality, sunColor: THREE.Color): THREE.Mesh {
  const geo = buildWaterGeometry(spacing);
  const defines: Record<string, number> = {};
  if (quality === "low") defines.ST_LOW = 1;
  else defines.ST_WAVES = 1;
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...atmo, uSunColor: { value: sunColor.clone() } },
    defines,
    vertexShader: /* glsl */ `
      attribute float aDepth;
      uniform float uTime;
      varying float vDepth;
      varying vec3 vWp;
      varying vec3 vSwell;
      ${GLSL_WAVES}
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vDepth = aDepth;
        vSwell = vec3(0.0);
#ifdef ST_WAVES
        float sea = step(400.0, wp.x) * step(wp.z, 560.0 + max(0.0, wp.x - 760.0) * 0.45);
        float amp = mix(0.06, 0.34, sea) * smoothstep(0.3, 4.0, aDepth);
        amp *= 1.0 - smoothstep(380.0, 900.0, length(wp.xz - cameraPosition.xz));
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
      varying float vDepth;
      varying vec3 vWp;
      varying vec3 vSwell;
      ${GLSL_COMMON}
      ${GLSL_ATMO}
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
        float lake = 1.0 - step(400.0, vWp.x) * step(vWp.z, 560.0 + max(0.0, vWp.x - 760.0) * 0.45);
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
        g += vSwell.xy;
        vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
        float NdV = max(dot(N, V), 0.0);
        float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
        vec3 R = reflect(-V, N);
        R.y = abs(R.y);
        vec3 refl = stSky(R, 0.0, 0.0);
        // Body colour: light absorbed with depth (turquoise shallows -> deep).
        float absorb = 1.0 - exp(-vDepth / mix(4.5, 2.5, lake));
        vec3 shallow = mix(vec3(0.05, 0.21, 0.19), vec3(0.06, 0.15, 0.09), lake);
        vec3 deep = mix(vec3(0.006, 0.03, 0.055), vec3(0.01, 0.035, 0.03), lake);
        float sunUp = 0.6 + 0.8 * max(uSunDir.y, 0.0);
        vec3 body = mix(shallow, deep, absorb) * sunUp;
        // Subsurface glow on the back of swell crests facing the sun.
        body += vec3(0.02, 0.09, 0.08) * max(vSwell.z, 0.0) * max(dot(-V.xz, uSunDir.xz), 0.0) * (1.0 - lake);
#ifndef ST_LOW
        // Caustic shimmer on the bottom of the shallows.
        vec2 cq = p * 0.42 + N.xz * 0.6;
        float c1 = stNoise(cq + vec2(t * 0.31, t * 0.17));
        float c2 = stNoise(cq * 1.37 - vec2(t * 0.23, -t * 0.27) + 5.0);
        float ca = pow(1.0 - abs(c1 - c2), 9.0);
        body += vec3(0.22, 0.32, 0.26) * ca * (1.0 - smoothstep(0.3, 3.5, vDepth)) * sunUp * 0.6 * fade;
#endif
        vec3 col = mix(body, refl, fres);
        vec3 H = normalize(V + uSunDir);
        float NdH = max(dot(N, H), 0.0);
        col += uSunColor * (pow(NdH, 1200.0) * 40.0 + pow(NdH, 140.0) * 0.6);
#ifndef ST_LOW
        // Glitter: sparse flashing facets around the sun path.
        vec2 gc = floor(p * 2.2) + floor(t * 7.0) * vec2(7.1, 3.3);
        float spark = step(0.992, stHash12(gc)) * pow(NdH, 40.0) * fade;
        col += uSunColor * spark * 14.0;
#endif
        // Animated foam lapping at the shoreline, plus whitecaps on swell crests.
        float foam = (1.0 - smoothstep(0.0, 0.8, vDepth))
          * smoothstep(0.35, 0.75, stNoise(p * 0.7 + vec2(t * 0.35, -t * 0.2)) + 0.35 * sin(vDepth * 10.0 - t * 1.8));
        float crest = smoothstep(0.62, 0.95, vSwell.z) * smoothstep(0.45, 0.8, stNoise(p * 0.5 + t * 0.3)) * (1.0 - lake);
        // Rolling surf lines breaking on Sunset Beach.
        float beach = vWp.z < 0.0 ? smoothstep(640.0, 780.0, vWp.x) * (1.0 - lake) : 0.0;
        if (beach > 0.0) {
          float ph = vDepth * 2.1 + t * 1.25 + stNoise(p * 0.03) * 3.0;
          float band = smoothstep(0.78, 0.97, sin(ph)) * smoothstep(0.15, 0.7, vDepth) * (1.0 - smoothstep(1.6, 3.8, vDepth));
          band *= 0.55 + 0.45 * stNoise(p * 0.35 + vec2(t * 0.4, 0.0));
          foam = max(foam, band * beach);
        }
        foam = clamp(foam + crest * 0.7, 0.0, 1.0);
        col = mix(col, vec3(0.7, 0.72, 0.7) * sunUp, foam * 0.75);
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
  return mesh;
}
