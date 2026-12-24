// Far landscape for SKYLINE TITANS: a single cheap polar disc (tens of km)
// carrying the mountain ring, rolling country, distant ranges and the eastern
// ocean. The vertex shader bends it down with distance (planet curvature
// illusion) so the horizon drops when flying high; the fragment shader adds
// aerial perspective and, seen from above, a broken cloud deck far from the city.
import * as THREE from "three";
import { WORLD } from "@st/shared";
import { CURVE_START, GLSL_ATMO, GLSL_COMMON, GLSL_NATURAL, type AtmoUniforms } from "./shaders";
import { buildFarLandGeometry } from "./terrain";
import type { Quality } from "./Environment";

export const CLOUD_Y = 1150;

export function buildFarLand(atmo: AtmoUniforms, quality: Quality): THREE.Mesh {
  const segs = quality === "high" ? 320 : quality === "medium" ? 280 : 200;
  const step = quality === "low" ? 55 : 38;
  const geo = buildFarLandGeometry(segs, step);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...atmo },
    defines: quality === "low" ? { ST_LOW: 1 } : {},
    vertexShader: /* glsl */ `
      attribute float aH;
      varying vec3 vP;
      varying vec3 vB;
      varying vec3 vN;
      varying float vH;
      #define ST_PLANET_R 100000.0
      #define ST_CURVE0 ${CURVE_START.toFixed(1)}
      void main() {
        vec3 p = position;
        float r = length(p.xz);
        float d = max(r - ST_CURVE0, 0.0);
        vec3 b = p - vec3(0.0, d * d / (2.0 * ST_PLANET_R), 0.0);
        vP = p;
        vB = b;
        vN = normal;
        vH = aH;
        gl_Position = projectionMatrix * viewMatrix * vec4(b, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vP;
      varying vec3 vB;
      varying vec3 vN;
      varying float vH;
      ${GLSL_COMMON}
      ${GLSL_ATMO}
      ${GLSL_NATURAL}
      #define WL ${WORLD.WATER_Y.toFixed(2)}
      #define CLOUD_Y ${CLOUD_Y.toFixed(1)}
      const vec3 SUNC = vec3(1.0, 0.78, 0.56) * 1.34;
      vec3 stHemi(vec3 n) {
        return mix(vec3(0.36, 0.3, 0.23), vec3(0.55, 0.64, 0.85), 0.5 + 0.5 * n.y) * 0.54;
      }
      float stCloud(vec2 q) {
        float m = smoothstep(3800.0, 5800.0, length(q));
        return smoothstep(0.5, 0.74, stFbm(q * 0.00042 + vec2(uTime * 0.0012, 0.0))) * m;
      }
      void main() {
        vec3 V = normalize(cameraPosition - vB);
        vec3 L = uSunDir;
        float dist = length(cameraPosition - vB);
        vec2 p = vP.xz;
        vec3 col;
        float shade = 1.0;
#ifndef ST_LOW
        if (cameraPosition.y > 500.0) {
          // Cloud shadow: where the sun ray from this point crosses the deck.
          vec2 sp = p + L.xz / max(L.y, 0.1) * (CLOUD_Y - vP.y);
          shade = 1.0 - 0.65 * stCloud(sp) * smoothstep(500.0, 1100.0, cameraPosition.y);
        }
#endif
        if (vH < WL) {
          float depth = WL - vH;
          float k = 1.0 - smoothstep(1500.0, 9000.0, dist);
          vec2 q = p * 0.018 + vec2(uTime * 0.03, uTime * 0.017);
          float n0 = stNoise(q);
          vec2 g = vec2(stNoise(q + vec2(0.4, 0.0)) - n0, stNoise(q + vec2(0.0, 0.4)) - n0) * 0.16 * k;
#ifndef ST_LOW
          vec2 q2 = p * 0.07 - vec2(uTime * 0.05, uTime * 0.08);
          float m0 = stNoise(q2);
          g += vec2(stNoise(q2 + vec2(0.3, 0.0)) - m0, stNoise(q2 + vec2(0.0, 0.3)) - m0) * 0.12 * k * k;
#endif
          vec3 N = normalize(vec3(-g.x, 1.0, -g.y));
          float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
          vec3 R = reflect(-V, N);
          R.y = abs(R.y);
          vec3 refl = stSky(R, 0.0, 0.0);
          vec3 body = mix(vec3(0.05, 0.21, 0.19), vec3(0.006, 0.03, 0.055), 1.0 - exp(-depth / 4.5));
          body *= (0.6 + 0.8 * max(L.y, 0.0)) * shade;
          col = mix(body, refl, fres * mix(0.7, 1.0, shade));
          float ndh = max(dot(N, normalize(V + L)), 0.0);
          col += SUNC * (pow(ndh, 400.0) * 18.0 + pow(ndh, 40.0) * 0.25) * shade;
          col = mix(col, vec3(0.6, 0.62, 0.6), (1.0 - smoothstep(0.0, 1.2, depth)) * 0.5);
        } else {
          vec3 N = normalize(vN);
          float slope = 1.0 - N.y;
          float rgh;
          float far = smoothstep(3700.0, 6100.0, length(p));
          vec3 alb = far < 0.999 ? stNatural(vec3(p.x, vH, p.y), N, 0.0, rgh) : vec3(0.0);
          float n1 = stFbm3(p * 0.0011);
          vec3 forest = vec3(0.03, 0.055, 0.022);
          vec3 meadow = vec3(0.08, 0.095, 0.034);
          vec3 fl = mix(forest, meadow, smoothstep(0.42, 0.62, n1)) * (0.85 + 0.3 * stNoise(p * 0.004));
#ifndef ST_LOW
          // Patchwork fields on gentle low ground (far country only).
          vec2 fc = floor(vec2(p.x * 0.8 + p.y * 0.6, -p.x * 0.6 + p.y * 0.8) / vec2(190.0, 130.0));
          float fh = stHash12(fc);
          vec3 crop = fh < 0.3 ? vec3(0.12, 0.11, 0.05) : fh < 0.55 ? vec3(0.06, 0.09, 0.03) : fh < 0.8 ? vec3(0.1, 0.11, 0.045) : vec3(0.1, 0.075, 0.045);
          float fields = smoothstep(0.48, 0.56, stNoise(p * 0.0004 + 3.0)) * (1.0 - smoothstep(80.0, 220.0, vH)) * (1.0 - smoothstep(0.06, 0.14, slope));
          fl = mix(fl, crop, fields * 0.6);
#endif
          vec3 rock = vec3(0.2, 0.19, 0.18) * (0.75 + 0.5 * stNoise(p * 0.013));
          fl = mix(fl, rock, smoothstep(0.22, 0.42, slope));
          alb = mix(alb, fl, far);
          alb = mix(alb, rock * 1.15, smoothstep(320.0, 520.0, vH + n1 * 120.0) * 0.8);
          float snow = smoothstep(620.0, 720.0, vH + n1 * 160.0) * (1.0 - smoothstep(0.55, 0.75, slope));
          alb = mix(alb, vec3(0.78, 0.8, 0.84), snow);
          float ndl = max(dot(N, L), 0.0);
          col = alb * (SUNC * ndl * shade + stHemi(N));
        }
        col = stFog(col, vB);
#ifndef ST_LOW
        if (cameraPosition.y > 500.0 && cameraPosition.y > CLOUD_Y + 30.0) {
          // Broken cumulus deck seen from above.
          float t = (cameraPosition.y - CLOUD_Y) / max(cameraPosition.y - vB.y, 1.0);
          if (t > 0.0 && t < 1.0) {
            vec3 cp = cameraPosition + (vB - cameraPosition) * t;
            float c = stCloud(cp.xz) * smoothstep(500.0, 1100.0, cameraPosition.y);
            vec3 cc = vec3(1.0, 0.86, 0.72) * 1.35 + vec3(0.25, 0.3, 0.4);
            cc *= 0.75 + 0.25 * stNoise(cp.xz * 0.004);
            col = mix(col, stFog(cc * 0.55, cp), c * 0.92);
          }
        }
#endif
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "FarLand";
  mesh.renderOrder = 6;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  return mesh;
}
