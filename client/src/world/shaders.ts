// GLSL snippets for the SKYLINE TITANS city environment.
//
// Everything is procedural and computed from WORLD-space positions, so the
// patterns (windows, lane markings, paving) never stretch with instance scale
// and stay crisp at any distance. Fine patterns fade to their average colour
// once a pixel covers more than ~half a period (fwidth-based LOD) to avoid
// moire on far facades.
import * as THREE from "three";
import { STATION, WORLD } from "@st/shared";
import { bindCloudShadow } from "./cloudShadow";

/** Planet radius used for the horizon dip / far-terrain curvature illusion (m). */
export const PLANET_R = 100000;
/** Radius (from the world origin) where the far terrain starts bending down. */
export const CURVE_START = 3400; // >= terrain-extent corner (2400 * sqrt 2): the flat terrain square never bends

const f = (v: number) => v.toFixed(2);

/** Hashes, value noise, fbm and anti-aliased line helpers. */
export const GLSL_COMMON = /* glsl */ `
float stHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float stHash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float stNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(stHash12(i), stHash12(i + vec2(1.0, 0.0)), u.x),
             mix(stHash12(i + vec2(0.0, 1.0)), stHash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float stFbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * stNoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}
float stFbm3(vec2 p) {
  float s = 0.5 * stNoise(p);
  s += 0.25 * stNoise(p * 2.03 + vec2(17.1, 9.2));
  s += 0.125 * stNoise(p * 4.12 + vec2(3.7, 21.4));
  return s / 0.875;
}
// Anti-aliased line of half-width hw around d == 0. Energy-preserving when the
// pixel footprint is wider than the line (fades instead of smearing).
float stLine(float d, float hw) {
  float w = max(fwidth(d), 1e-4);
  float c = 1.0 - smoothstep(hw - w * 0.5, hw + w * 0.5, abs(d));
  return c * min(1.0, 2.0 * hw / w);
}
// Anti-aliased 1D window [a, b] on a periodic coordinate f in [0, 1).
float stWin(float f, float a, float b, float w) {
  w = max(w, 1e-4);
  return clamp(smoothstep(a - w, a + w, f) - smoothstep(b - w, b + w, f), 0.0, 1.0);
}
`;

/**
 * Atmosphere: shared uniforms, height-aware aerial perspective (fog) and the
 * analytic sky. The sky follows the camera altitude: golden hour on the
 * ground, thinning to an indigo/black sky with a bright limb above SPACE_ALT,
 * with the horizon dipping like on a (small) planet.
 */
export const GLSL_ATMO = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uFogCol;
uniform float uFogD;
uniform float uAlt;
#define ST_PLANET_R ${f(PLANET_R)}
#define ST_CURVE0 ${f(CURVE_START)}

// Optical depth from the camera to wp: exp2-like near the ground (matches the
// classic city haze), thinning with altitude (scale height ~520 m, density
// weighted ^1.5 so the view down from orbit stays clear) and growing more
// slowly on very long paths.
float stFogTau(vec3 wp) {
  float dist = length(wp - cameraPosition);
  float y1 = max(cameraPosition.y, 0.0);
  float y2 = max(wp.y, 0.0);
  float dy = y2 - y1;
  float e1 = exp(-y1 / 520.0);
  float r = abs(dy) < 2.0 ? e1 : 520.0 * (e1 - exp(-y2 / 520.0)) / dy;
  float x = uFogD * dist;
  return x * x * r * sqrt(r) / (1.0 + dist / 6000.0);
}
float stSpaceK(float alt) { return smoothstep(450.0, 1700.0, alt); }
// Haze colour at full optical depth: brighter and bluer from high up (the
// planet's limb haze), the plain fog colour on the ground.
vec3 stHazeFull(float sp) {
  return mix(uFogCol, uFogCol * 1.7 + vec3(0.0, 0.04, 0.14), sp);
}
vec3 stFog(vec3 col, vec3 wp) {
  float f = 1.0 - exp(-stFogTau(wp));
  vec3 fc = mix(uFogCol, stHazeFull(stSpaceK(cameraPosition.y)), f * f);
  return mix(col, fc, f);
}
// Angle of the apparent horizon below horizontal (matches the far-terrain bend).
float stDip(float alt) {
  float h = max(alt, 0.0);
  return (sqrt(2.0 * ST_PLANET_R * h + ST_CURVE0 * ST_CURVE0) - ST_CURVE0) / ST_PLANET_R;
}
// envMode 1 = dark ground below the horizon (reflections), 0 = haze (dome).
vec3 stSky(vec3 d, float envMode, float alt) {
  d = normalize(d);
  float sp = stSpaceK(alt);
  float dip = stDip(alt);
  float y = (d.y + dip) / (1.0 + dip);
  float yy = max(y, 0.0);
  vec3 mid = uZenith * 2.0 + vec3(0.12, 0.10, 0.06);
  vec3 col = mix(uHorizon, mid, smoothstep(0.0, 0.22, yy));
  col = mix(col, uZenith, smoothstep(0.18, 0.85, yy));
  float sd = max(dot(d, uSunDir), 0.0);
  float hz = 1.0 - smoothstep(0.0, 0.5, yy);
  // Mie forward scattering: a bright, slightly warm aureole around the sun
  // that leaves the sky blue a few degrees away (no milky white veil); it is
  // warmer and broader toward the horizon.
  col += vec3(0.95, 0.5, 0.2) * pow(sd, 6.0) * (0.04 + 0.3 * hz);
  col += vec3(1.0, 0.86, 0.68) * (pow(sd, 24.0) * 0.16 + pow(sd, 90.0) * 0.3);
  if (sp > 0.0) {
    // Thin atmosphere: deep indigo overhead, a bright limb hugging the horizon.
    float w = mix(0.32, 0.045, sp);
    float limb = exp(-yy / w);
    vec2 hd = normalize(d.xz + vec2(1e-5));
    vec2 hs = normalize(uSunDir.xz);
    float sa = max(dot(hd, hs), 0.0);
    vec3 lc = mix(vec3(0.14, 0.34, 0.95), vec3(1.0, 0.52, 0.22), pow(sa, 4.0) * 0.8);
    vec3 spc = lc * limb * (0.85 + 0.7 * sa * sa);
    spc += mix(vec3(0.012, 0.010, 0.045), vec3(0.0), smoothstep(0.05, 0.7, yy)) * (1.0 - sp * 0.6);
    spc += vec3(1.0, 0.8, 0.6) * pow(sd, 80.0) * 0.18;
    col = mix(col, spc, sp);
  }
  if (y < 0.0) {
    vec3 below = envMode > 0.5 ? mix(vec3(0.085, 0.08, 0.075), vec3(0.06, 0.08, 0.11), sp) : stHazeFull(sp);
    col = mix(col, below, smoothstep(0.0, envMode > 0.5 ? 0.12 : mix(0.02, 0.008, sp), -y));
  }
  return col;
}
`;

/** Procedural star field + galactic band for the sky dome (space only). */
export const GLSL_STARS = /* glsl */ `
vec3 stStarLayer(vec3 d, float scale, float thresh, float t, float salt) {
  vec3 p = d * scale;
  vec3 c = floor(p);
  vec3 fr = p - c;
  float h = stHash13(c + salt);
  if (h < thresh) return vec3(0.0);
  vec3 sp = vec3(stHash13(c + salt + 1.7), stHash13(c + salt + 5.3), stHash13(c + salt + 9.1)) * 0.6 + 0.2;
  float dd = length(fr - sp);
  float fw = max(fwidth(p.x) + fwidth(p.y), 1e-4);
  float rad = max(0.06, fw * 0.9);
  float b = max(0.0, 1.0 - dd / rad);
  b = b * b * (0.06 / rad) * (0.06 / rad);
  float k = (h - thresh) / (1.0 - thresh);
  float tw = 0.65 + 0.35 * sin(t * (1.5 + 4.0 * k) + h * 91.0);
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.65), stHash13(c + salt + 3.3));
  return tint * b * (0.6 + 5.0 * k * k) * tw;
}
vec3 stStars(vec3 d, float t) {
  vec3 col = stStarLayer(d, 210.0, 0.86, t, 0.0);
  col += stStarLayer(d, 90.0, 0.93, t, 37.0) * 1.6;
  // Faint galactic band.
  vec3 gn = normalize(vec3(0.35, 0.55, 0.76));
  vec3 ga = normalize(cross(gn, vec3(0.0, 1.0, 0.0)));
  vec3 gb = cross(gn, ga);
  float bd = dot(d, gn);
  vec2 q = vec2(dot(d, ga), dot(d, gb)) * 5.0;
  float band = exp(-bd * bd / 0.03) * (0.35 + 0.65 * stFbm(q + 3.0));
  col += vec3(0.10, 0.10, 0.14) * band * band * 0.35;
  return col;
}
`;

/** Gerstner swell shared by the water mesh and the ripple decals. */
export const GLSL_WAVES = /* glsl */ `
void stGw(vec2 p, float t, float amp, vec2 D, float L, float A, float Q, inout vec3 d, inout vec2 s) {
  float k = 6.2832 / L;
  float c = sqrt(9.8 / k);
  float ph = k * (dot(D, p) - c * t);
  float a = A * amp;
  float cf = cos(ph);
  d.xz += D * (Q * a * cf);
  d.y += a * sin(ph);
  s += D * (k * a * cf);
}
// amp = local amplitude scale (m). Returns displacement; slope = dh/dxz.
vec3 stSwell(vec2 p, float t, float amp, out vec2 slope) {
  vec3 d = vec3(0.0);
  slope = vec2(0.0);
  stGw(p, t, amp, vec2(0.9435, 0.3313), 34.0, 0.50, 0.40, d, slope);
  stGw(p, t, amp, vec2(0.7593, -0.6508), 21.0, 0.32, 0.45, d, slope);
  stGw(p, t, amp, vec2(-0.2873, 0.9578), 13.0, 0.20, 0.50, d, slope);
  stGw(p, t, amp, vec2(0.9950, 0.0995), 7.5, 0.10, 0.55, d, slope);
  return d;
}
// Per-pixel Gerstner evaluation for shading: slope (dh/dxz) of the swell plus
// the Jacobian of the horizontal displacement. J = det(I + dD/dx) drops toward
// zero where the surface is squeezed together (crests about to fold): that is
// where whitecaps form. S = wave steepness (sum < 1 so the surface never
// self-intersects); sea = sea-state scale 0..1 (calm lakes never fold).
void stGwJ(vec2 p, float t, float amp, float sea, vec2 D, float L, float A, float S,
           inout vec2 s, inout vec3 j, inout float h) {
  float k = 6.2832 / L;
  float ph = k * (dot(D, p) - sqrt(9.8 / k) * t);
  float a = A * amp;
  float sn = sin(ph);
  s += D * (k * a * cos(ph));
  h += a * sn;
  float q = S * sea * sn;
  j += vec3(D.x * D.x, D.y * D.y, D.x * D.y) * q;
}
// Returns J; slope and normalised height (-1..1) come out through s / hn.
float stSwellJ(vec2 p, float t, float amp, float sea, float lod, out vec2 s, out float hn) {
  s = vec2(0.0);
  vec3 j = vec3(0.0);
  float h = 0.0;
  stGwJ(p, t, amp, sea, vec2(0.9435, 0.3313), 34.0, 0.50, 0.20, s, j, h);
  stGwJ(p, t, amp, sea, vec2(0.7593, -0.6508), 21.0, 0.32, 0.17, s, j, h);
  stGwJ(p, t, amp, sea, vec2(-0.2873, 0.9578), 13.0, 0.20, 0.15, s, j, h);
  stGwJ(p, t, amp, sea, vec2(0.9950, 0.0995), 7.5, 0.10, 0.13, s, j, h);
  // Short chop: shading only (too fine for the vertex grid), fades with distance.
  vec2 s2 = vec2(0.0);
  vec3 j2 = vec3(0.0);
  float h2 = 0.0;
  stGwJ(p, t, amp, sea, vec2(0.4472, 0.8944), 4.6, 0.06, 0.12, s2, j2, h2);
  stGwJ(p, t, amp, sea, vec2(-0.8, 0.6), 3.1, 0.04, 0.10, s2, j2, h2);
  stGwJ(p, t, amp, sea, vec2(0.6, -0.8), 2.2, 0.025, 0.08, s2, j2, h2);
  s += s2 * lod;
  j += j2 * lod;
  hn = (h + h2 * lod) / max(amp * 1.2, 1e-3);
  float jxx = 1.0 - j.x;
  float jzz = 1.0 - j.y;
  return jxx * jzz - j.z * j.z;
}
`;

/** Underwater caustics (needs GLSL_COMMON and a declared uTime). */
export const GLSL_CAUSTIC = /* glsl */ `
// Underwater caustics: two drifting Voronoi cell-edge layers multiplied, like
// sunlight focused by a moving wavy surface. Returns ~0..1.
float stCellEdge(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 h = vec2(stHash12(i + o), stHash12(i + o + 19.7));
      vec2 r = o + 0.5 + 0.42 * sin(6.2832 * h + uTime * vec2(0.9, 1.1)) - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
  return sqrt(d2) - sqrt(d1);
}
float stCaustic(vec2 p) {
  vec2 w = vec2(stNoise(p * 0.35 + uTime * 0.11), stNoise(p * 0.35 - uTime * 0.09 + 4.0)) * 1.6;
  float a = stCellEdge(p * 0.55 + w);
  float b = stCellEdge(p * 0.83 - w * 0.7 + 11.3);
  float ca = 1.0 - smoothstep(0.0, 0.2, a);
  float cb = 1.0 - smoothstep(0.0, 0.24, b);
  return ca * 0.65 + cb * 0.45 + ca * cb * 1.4;
}
`;

/** Building facade / roof / infrastructure / station / damage shading. */
export const GLSL_FACADE = /* glsl */ `
uniform float uTime;
varying vec3 vStPos;
varying vec3 vStNrm;
varying vec3 vStMin;
varying vec3 vStMax;
varying vec4 vStBox;
#define ST_SY ${f(STATION.y)}
#define ST_SX ${f(STATION.x)}
#define ST_SZ ${f(STATION.z)}

// Per-style parameters: wall colour, glass tint, floor height, column width,
// window rectangle inside a (column, floor) cell, glass coverage flags.
void stStyle(int st, float hv, out vec3 wall, out vec3 glass, out float floorH, out float colW,
             out vec4 win, out float wallRough, out float wallMetal) {
  wallRough = 0.8; wallMetal = 0.0;
  if (st == 0) {        // blue glass curtain wall
    wall = vec3(0.07, 0.08, 0.09); glass = vec3(0.20, 0.31, 0.48);
    floorH = 3.8; colW = 1.6; win = vec4(0.035, 0.965, 0.17, 0.985);
    wallRough = 0.35; wallMetal = 0.8;
  } else if (st == 1) { // teal glass with white spandrel bands
    wall = vec3(0.52, 0.53, 0.52); glass = vec3(0.13, 0.34, 0.34);
    floorH = 4.0; colW = 3.0; win = vec4(0.025, 0.975, 0.30, 0.96);
    wallRough = 0.5;
  } else if (st == 2) { // brick / terracotta, punched windows
    wall = mix(vec3(0.26, 0.085, 0.045), vec3(0.36, 0.15, 0.07), hv); glass = vec3(0.10, 0.12, 0.14);
    floorH = 3.4; colW = 2.6; win = vec4(0.22, 0.78, 0.24, 0.84);
    wallRough = 0.9;
  } else if (st == 3) { // concrete with ribbon windows
    wall = mix(vec3(0.36, 0.35, 0.32), vec3(0.46, 0.43, 0.38), hv); glass = vec3(0.12, 0.17, 0.22);
    floorH = 3.7; colW = 3.4; win = vec4(0.012, 0.988, 0.34, 0.82);
    wallRough = 0.85;
  } else if (st == 4) { // dark steel, tall narrow windows with fins
    wall = vec3(0.045, 0.05, 0.055); glass = vec3(0.11, 0.14, 0.19);
    floorH = 3.9; colW = 1.8; win = vec4(0.16, 0.84, 0.08, 0.94);
    wallRough = 0.38; wallMetal = 0.75;
  } else if (st == 5) { // limestone, classic punched windows
    wall = mix(vec3(0.50, 0.43, 0.33), vec3(0.58, 0.53, 0.45), hv); glass = vec3(0.11, 0.14, 0.16);
    floorH = 3.6; colW = 2.8; win = vec4(0.25, 0.75, 0.22, 0.80);
    wallRough = 0.85;
  } else {              // 6: Apex Tower, silver-blue glass
    wall = vec3(0.10, 0.12, 0.15); glass = vec3(0.28, 0.38, 0.50);
    floorH = 4.2; colW = 1.5; win = vec4(0.04, 0.96, 0.10, 0.99);
    wallRough = 0.3; wallMetal = 0.85;
  }
}

// ---------------------------------------------------------------- damage
// Organic damage field on a facade: affected where the fbm falls below a
// threshold that rises with the damage fraction, so scorched areas grow out
// of a few seed spots instead of fading in uniformly.
float stDmgArea(vec2 q, float seed, float dmg, out float f) {
  f = stFbm(q * 0.045 + seed * 0.37);
  float g = 0.36 + 0.5 * dmg;
  return smoothstep(g, g - 0.1, f) * smoothstep(0.1, 0.16, dmg);
}

void stRoofDamage(vec3 wp, vec3 bmin, vec3 bmax, float seed, float dmg, float clp,
                  inout vec3 albedo, inout float rough, inout vec3 emis) {
  if (clp > 0.5) {
    // Rubble field on top of the collapsed stump.
    float c = stNoise(wp.xz * 0.55 + seed);
    float c2 = stNoise(wp.xz * 1.9 + 3.0);
    vec3 rb = mix(vec3(0.17, 0.15, 0.13), vec3(0.42, 0.38, 0.32), c) * (0.45 + 0.7 * c2);
    rb *= 0.35 + 0.65 * smoothstep(0.15, 0.45, stNoise(wp.xz * 0.9 + 7.0));
    albedo = rb;
    rough = 1.0;
    float smo = smoothstep(0.78, 0.9, stNoise(wp.xz * 0.3 + vec2(uTime * 0.05, 0.0)));
    emis += vec3(1.0, 0.3, 0.04) * smo * (0.6 + 0.4 * sin(uTime * 2.0 + wp.x)) * 0.8;
    return;
  }
  float fv;
  float area = stDmgArea(wp.xz + vec2(0.0, 31.0), seed, dmg, fv);
  float soot = area * (0.6 + 0.4 * stNoise(wp.xz * 0.35));
  albedo *= mix(1.0, 0.1, soot);
  float cr = 1.0 - abs(stNoise(wp.xz * 0.21 + stNoise(wp.xz * 0.06) * 3.0) * 2.0 - 1.0);
  albedo *= 1.0 - 0.8 * smoothstep(0.92, 0.98, cr) * area;
  float hole = smoothstep(0.62, 0.7, stNoise(wp.xz * 0.12 + 5.0)) * area * smoothstep(0.4, 0.6, dmg);
  albedo = mix(albedo, vec3(0.01), hole);
  rough = mix(rough, 1.0, max(soot, hole));
  emis += vec3(1.0, 0.32, 0.05) * hole * smoothstep(0.7, 0.85, dmg) * (0.8 + 0.6 * stNoise(wp.xz + uTime * 1.5)) * 2.0;
}

void stWallDamage(vec3 wp, float u, float faceId, float ci, float fi, float fv, float mask, float lod,
                  float seed, float dmg, float clp, float fromTop,
                  inout vec3 albedo, inout float rough, inout float metal, inout vec3 emis, inout float glassK) {
  vec2 q = vec2(u + faceId * 61.7, wp.y);
  float fn;
  float area = stDmgArea(q, seed, dmg, fn);
  float soot = min(area * (0.55 + 0.45 * stNoise(q * 0.3 + 4.0)) * (0.7 + 0.6 * dmg), 1.0);
  // Cracks: ridges of a domain-warped noise, only near/inside damaged areas.
  vec2 cq = q * vec2(0.3, 0.22) + (vec2(stNoise(q * 0.9), stNoise(q * 0.8 + 2.0)) - 0.5) * 0.8
          + (vec2(stNoise(q * 3.1), stNoise(q * 2.7 + 5.0)) - 0.5) * 0.3;
  float cr = 1.0 - abs(stNoise(cq) * 2.0 - 1.0);
  float g = 0.36 + 0.5 * dmg;
  float crack = smoothstep(0.955, 0.99, cr) * smoothstep(g + 0.1, g - 0.02, fn) * step(0.14, dmg) * (1.0 - lod * 0.7) * smoothstep(0.42, 0.58, stNoise(q * 0.13 + 11.0));
  // Shattered windows spread through damaged areas.
  vec3 cid = vec3(ci + faceId * 157.0, fi, seed * 5.0 + 3.0);
  float pBreak = area * smoothstep(0.28, 0.5, dmg) * 0.85 + smoothstep(0.5, 1.0, dmg) * 0.35;
  float broken = max(step(stHash13(cid), pBreak), clp);
  float conc = smoothstep(0.52, 0.68, stNoise(q * 0.12 + 9.0)) * area * smoothstep(0.32, 0.4, dmg);
  vec3 concC = vec3(0.34, 0.33, 0.31) * (0.65 + 0.55 * stNoise(q * 1.3));
  concC *= 1.0 - 0.6 * smoothstep(0.55, 0.75, stNoise(q * 0.6 + 1.0)); // pitted holes
  vec3 wallD = mix(albedo, concC, conc * (1.0 - mask));
  wallD *= mix(1.0, 0.11, soot);
  wallD *= 1.0 - 0.85 * crack;
  float hole = mask * broken;
  // Jagged shards left in the frame.
  float shard = step(0.55, stNoise(vec2(fv * 9.0, wp.y * 2.0 + u * 3.0))) * (1.0 - smoothstep(0.0, 0.18, min(fv, 1.0 - fv)));
  hole *= 1.0 - shard * 0.6;
  albedo = mix(wallD, vec3(0.012, 0.01, 0.009), hole);
  rough = mix(mix(rough, 0.95, soot), 1.0, hole);
  metal = mix(metal * (1.0 - soot), 0.0, hole);
  emis *= (1.0 - hole) * (1.0 - soot * 0.85);
  glassK *= (1.0 - hole) * (1.0 - soot * 0.75);
  // Fires in shattered windows.
  float fireP = smoothstep(0.72, 0.9, dmg) * (0.03 + 0.2 * area * area) * (1.0 - clp);
  float burning = step(stHash13(cid + vec3(0.0, 0.0, 11.0)), fireP) * broken;
  float fl = stNoise(vec2(ci * 3.1 + uTime * 2.3, fi * 1.7 + uTime * 3.1));
  vec3 fireC = mix(vec3(1.0, 0.15, 0.01), vec3(1.0, 0.5, 0.1), fl * fl) * (0.8 + 3.2 * fl * fl);
  emis += fireC * burning * mask * (1.0 - 0.75 * smoothstep(0.15, 0.95, fv)) * (1.0 - lod * 0.4);
  // Soot streak (and glow) above a burning window: look at the cell below.
  vec3 cidB = cid - vec3(0.0, 1.0, 0.0);
  float belowBurn = step(stHash13(cidB + vec3(0.0, 0.0, 11.0)), fireP) * step(stHash13(cidB), pBreak);
  float above = belowBurn * (1.0 - mask) * (1.0 - smoothstep(0.0, 0.9, fv));
  albedo *= 1.0 - 0.8 * above;
  emis += vec3(1.0, 0.3, 0.05) * above * (0.4 + 0.4 * fl) * 0.2;
  if (clp > 0.5) {
    // Broken top edge of the stump: exposed slabs and rebar.
    float edge = 1.0 - smoothstep(0.5, 3.5 + 2.0 * stNoise(vec2(u * 0.4, seed)), fromTop);
    vec3 slab = vec3(0.3, 0.29, 0.27) * (0.6 + 0.6 * stNoise(q * 2.0));
    slab *= 1.0 - 0.7 * stLine(fract(u / 0.6) - 0.5, 0.06);
    albedo = mix(albedo, slab, edge);
    rough = mix(rough, 1.0, edge);
  }
}

// ---------------------------------------------------------------- roofs
void stRoof(vec3 wp, vec3 bmin, vec3 bmax, int st, float seed, float hv,
            out vec3 albedo, out float rough, out float metal, out vec3 emis) {
  float ex = min(wp.x - bmin.x, bmax.x - wp.x);
  float ez = min(wp.z - bmin.z, bmax.z - wp.z);
  float e = min(ex, ez);
  float fe = fwidth(e);
  vec3 base = vec3(0.13, 0.128, 0.122) * (0.82 + 0.36 * stNoise(wp.xz * 0.4 + seed));
  vec2 cell = floor((wp.xz - bmin.xz) / 6.0);
  base *= 0.86 + 0.24 * stHash12(cell + seed * 3.1);
  float rk = stHash12(vec2(seed, 3.7));
  if (st <= 5) {
    if (hv > 0.62) base = mix(base, vec3(0.32, 0.32, 0.31), 0.8); // light membrane
    else if (rk < 0.2) base = vec3(0.07, 0.11, 0.04) * (0.75 + 0.5 * stNoise(wp.xz * 0.6 + seed)); // green roof
    else if (rk < 0.5) base *= vec3(1.3, 1.15, 0.92); // tan gravel ballast
    // Ponding stains and patched membrane.
    base *= 0.86 + 0.24 * stNoise(wp.xz * 0.07 + seed * 1.7);
  }
  // Solar panel field on some roofs (dark blue grid).
  if (hv < 0.18 && st <= 5 && e > 2.5) {
    vec2 g = fract((wp.xz - bmin.xz) / vec2(1.8, 1.1));
    float panel = stWin(g.x, 0.04, 0.96, fwidth(g.x)) * stWin(g.y, 0.06, 0.94, fwidth(g.y));
    base = mix(base, vec3(0.025, 0.035, 0.07), panel * 0.9);
  }
  // Fake AO against the parapet and a lighter concrete coping on top of it.
  base *= 0.72 + 0.28 * smoothstep(0.6, 2.2, e);
  float cap = 1.0 - smoothstep(0.55 - fe, 0.55 + fe, e);
  albedo = mix(base, vec3(0.40, 0.39, 0.37), cap);
  rough = 0.9; metal = 0.0; emis = vec3(0.0);
  if (st == 6) {
    albedo = mix(vec3(0.05, 0.055, 0.06), vec3(0.3), cap);
    float ring = stLine(e - 2.0, 0.18);
    emis = vec3(0.35, 0.8, 1.0) * 2.5 * ring;
  }
}

// Infrastructure: 7 bridge, 8 pylon, 9 pier, 10 step, 11 fort wall.
void stInfra(int st, vec3 wp, vec3 n, vec3 bmin, vec3 bmax, float u, float v, float seed,
             out vec3 albedo, out float rough, out float metal) {
  rough = 0.85; metal = 0.0;
  float nz = stNoise(wp.xz * 0.7 + wp.y * 0.3);
  bool top = n.y > 0.5;
  if (st == 7) {
    if (top) {
      float zr = abs(wp.z - 0.5 * (bmin.z + bmax.z));
      vec3 asph = vec3(0.05, 0.05, 0.055) * (0.85 + 0.3 * nz);
      float walk = step(7.4, zr);
      albedo = mix(asph, vec3(0.30, 0.29, 0.27), walk);
      float dash = stWin(fract(wp.x / 9.0), 0.05, 0.45, fwidth(wp.x / 9.0));
      float mk = stLine(zr - 0.2, 0.09) + stLine(zr - 3.6, 0.08) * dash + stLine(zr - 7.0, 0.1);
      albedo = mix(albedo, zr < 0.5 ? vec3(0.6, 0.42, 0.06) : vec3(0.62), clamp(mk, 0.0, 1.0));
    } else {
      albedo = vec3(0.24, 0.25, 0.27) * (0.85 + 0.25 * nz);
      albedo *= 0.75 + 0.25 * step(0.25, fract(v));
      metal = 0.3; rough = 0.6;
    }
  } else if (st == 8) {
    albedo = vec3(0.50, 0.49, 0.47) * (0.88 + 0.2 * nz);
    float groove = stLine(fract(u / 1.5) - 0.5, 0.04);
    float joint = stLine(fract(wp.y / 4.0) - 0.5, 0.025);
    albedo *= 1.0 - 0.35 * max(groove, joint);
    albedo = mix(albedo, vec3(0.08, 0.09, 0.1), smoothstep(0.0, -1.5, wp.y) * 0.8); // waterline
  } else if (st == 9) {
    if (top) {
      float pl = fract(wp.z / 0.4);
      float gap = 1.0 - stWin(pl, 0.06, 0.94, fwidth(wp.z / 0.4)) * 0.7;
      float plank = stHash12(vec2(floor(wp.z / 0.4), floor(wp.x / 5.0)));
      albedo = vec3(0.22, 0.14, 0.08) * (0.7 + 0.5 * plank) * (1.0 - 0.6 * (1.0 - gap));
      rough = 0.9;
    } else {
      albedo = vec3(0.22, 0.21, 0.2) * (0.85 + 0.3 * nz);
      albedo *= mix(1.0, 0.35, smoothstep(0.5, -1.5, wp.y));
    }
  } else if (st == 10) {
    albedo = vec3(0.40, 0.39, 0.36) * (0.88 + 0.2 * nz);
    if (top) albedo *= 1.0 + 0.3 * stLine(wp.x - bmax.x + 0.15, 0.12);
  } else {
    // Sandstone blocks with mortar joints.
    float row = floor(wp.y / 0.7);
    float uu = (top ? wp.x : u) / 1.4 + 0.5 * mod(row, 2.0);
    float vv = top ? wp.z / 1.4 : wp.y / 0.7;
    float blk = stHash12(vec2(floor(uu), top ? floor(vv) : row) + seed);
    albedo = mix(vec3(0.33, 0.27, 0.19), vec3(0.45, 0.38, 0.27), blk) * (0.85 + 0.3 * nz);
    float mort = max(stLine(fract(uu + 0.5) - 0.5, 0.025), stLine(fract(vv + 0.5) - 0.5, 0.035));
    albedo = mix(albedo, vec3(0.12, 0.11, 0.1), clamp(mort, 0.0, 1.0) * 0.8);
    rough = 0.95;
  }
}

// ---------------------------------------------------------------- station
// 12 deck/platform, 13 hub tower, 14 arm walkway, 15 docked starship hull.
void stStation(int st, vec3 wp, vec3 n, vec3 bmin, vec3 bmax, float u, float v, float faceW, float seed,
               out vec3 albedo, out float rough, out float metal, out vec3 emis, out float glassK) {
  emis = vec3(0.0); glassK = 0.0; rough = 0.5; metal = 0.7;
  vec3 cyan = vec3(0.25, 0.8, 1.0);
  vec3 ctr = 0.5 * (bmin + bmax);
  vec3 sz = bmax - bmin;
  float ex = min(wp.x - bmin.x, bmax.x - wp.x);
  float ez = min(wp.z - bmin.z, bmax.z - wp.z);
  float e = min(ex, ez);
  float pulse = 0.5 + 0.5 * sin(uTime * 2.0);
  if (st == 15) {
    bool bridge = bmin.y > ST_SY + 10.0;
    vec3 hull = vec3(0.58, 0.59, 0.61);
    // Offset hull plates.
    vec2 pq = (abs(n.y) > 0.5) ? wp.xz / vec2(4.0, 7.0) : vec2(wp.z / 7.0, wp.y / 2.6);
    pq.x += 0.5 * mod(floor(pq.y), 2.0);
    float plate = stHash12(floor(pq) + 5.0);
    float seam = max(stLine(fract(pq.x + 0.5) - 0.5, 0.012), stLine(fract(pq.y + 0.5) - 0.5, 0.02));
    albedo = hull * (0.86 + 0.2 * plate) * (1.0 - 0.45 * seam);
    rough = 0.38; metal = 0.55;
    if (n.y > 0.5) {
      // Walkable top: darker anti-slip centre lane with guide lights.
      float lane = 1.0 - smoothstep(5.5, 6.0, abs(wp.x - ctr.x));
      albedo = mix(albedo, vec3(0.12, 0.13, 0.15) * (0.9 + 0.2 * plate), lane);
      float dots = stLine(abs(wp.x - ctr.x) - 6.3, 0.12) * step(0.6, fract(wp.z / 4.0 - uTime * 0.4));
      emis += cyan * dots * 2.0;
      emis += cyan * stLine(e - 0.25, 0.1) * 1.5;
    } else if (n.y < -0.5) {
      albedo = vec3(0.09, 0.09, 0.1) * (0.8 + 0.3 * plate);
    } else if (bridge) {
      // Wrap-around bridge glazing with a lit interior strip.
      float gl = stWin(v / sz.y, 0.28, 0.82, fwidth(v / sz.y));
      float mull = stLine(fract(u / 2.4) - 0.5, 0.03);
      gl *= 1.0 - mull;
      albedo = mix(albedo, vec3(0.03, 0.05, 0.08), gl);
      rough = mix(rough, 0.04, gl); metal = mix(metal, 0.9, gl);
      glassK = gl;
      emis += vec3(0.5, 0.75, 1.0) * gl * 0.35 * (0.5 + 0.5 * smoothstep(0.3, 0.8, v / sz.y));
    } else if (abs(n.z) > 0.5) {
      // Rear (station side) engine bulkhead / front bulkhead.
      albedo = vec3(0.12, 0.12, 0.13) * (0.8 + 0.3 * plate);
      vec2 c1 = vec2(abs(wp.x - ctr.x) - 13.0, wp.y - (ST_SY + 6.0));
      float ring = stLine(length(c1) - 5.6, 0.25);
      emis += vec3(0.35, 0.7, 1.0) * ring * 2.5;
    } else {
      // Long hull sides: accent stripe, porthole row, registry bars, belly band.
      float accent = stWin(v, 9.2, 10.6, fwidth(v));
      albedo = mix(albedo, vec3(0.42, 0.06, 0.025), accent);
      float thin = stWin(v, 10.9, 11.15, fwidth(v));
      albedo = mix(albedo, vec3(0.75, 0.5, 0.08), thin);
      albedo = mix(albedo, vec3(0.08, 0.085, 0.09), 1.0 - smoothstep(2.2, 2.4, v));
      float wu = fract(wp.z / 2.6);
      float win = stWin(wu, 0.35, 0.65, fwidth(wp.z / 2.6)) * stWin(v, 12.0, 13.0, fwidth(v));
      float wl = stHash12(vec2(floor(wp.z / 2.6), n.x));
      albedo = mix(albedo, vec3(0.02), win);
      emis += mix(vec3(1.0, 0.75, 0.45), vec3(0.6, 0.85, 1.0), step(0.5, wl)) * win * step(0.25, wl) * 1.6;
      float reg = stWin(fract(wp.z / 1.3), 0.0, 0.55, fwidth(wp.z / 1.3)) * stWin(v, 5.0, 7.4, fwidth(v)) * step(bmax.z - 30.0, wp.z) * step(wp.z, bmax.z - 8.0);
      albedo = mix(albedo, vec3(0.05), reg * 0.85);
      // Running light strip along the belly band.
      emis += vec3(1.0, 0.25, 0.1) * stLine(v - 2.3, 0.08) * step(0.5, fract(wp.z / 10.0 - uTime * 0.8)) * 2.5;
    }
    return;
  }
  if (n.y > 0.5) {
    // Deck plates with seams.
    vec2 g = wp.xz / 3.0;
    float ph = stHash12(floor(g) + seed);
    albedo = vec3(0.13, 0.14, 0.16) * (0.8 + 0.35 * ph);
    float seam = max(stLine(fract(g.x + 0.5) - 0.5, 0.02), stLine(fract(g.y + 0.5) - 0.5, 0.02));
    albedo *= 1.0 - 0.5 * clamp(seam, 0.0, 1.0);
    rough = 0.55; metal = 0.6;
    if (st != 13) {
      // Hazard border and a chasing edge light strip.
      float hz = stWin(e, 0.7, 1.7, fwidth(e));
      float stripe = step(0.5, fract((wp.x + wp.z) / 1.6));
      albedo = mix(albedo, mix(vec3(0.02), vec3(0.55, 0.36, 0.02), stripe), hz);
      float per = (wp.x + wp.z) * 0.06;
      emis += cyan * stLine(e - 0.3, 0.11) * (1.2 + 2.0 * step(0.8, fract(per - uTime * 0.5)));
    }
    if (st == 12) {
      vec2 c = wp.xz - ctr.xz;
      float r = length(c);
      if (sz.x < 40.0 && sz.z < 40.0) {
        // Landing platform: circle, H mark and ring lights.
        float paint = stLine(r - 10.0, 0.3) + stLine(r - 11.2, 0.12);
        vec2 a = abs(c);
        float hm = (stWin(a.x / 6.0, 0.55, 0.75, fwidth(a.x / 6.0)) * step(a.y, 4.5)) + (step(a.x, 4.0) * stWin(a.y + 0.5, 0.0, 1.0, fwidth(a.y)));
        albedo = mix(albedo, vec3(0.7, 0.7, 0.68), clamp(paint + hm, 0.0, 1.0) * 0.85);
        float ang = atan(c.y, c.x);
        float lt = stLine(r - 12.5, 0.3) * stWin(fract(ang / 6.2832 * 16.0), 0.35, 0.65, 0.05);
        emis += vec3(1.0, 0.7, 0.25) * lt * (1.5 + 2.0 * step(0.5, fract(ang / 6.2832 * 16.0 / 16.0 * 4.0 - uTime * 0.5)));
      } else {
        // Main deck: yellow ring around the hub, a grid of guide lights.
        float paint = stLine(r - 24.0, 0.35) + stLine(r - 25.2, 0.12);
        albedo = mix(albedo, vec3(0.6, 0.45, 0.06), clamp(paint, 0.0, 1.0) * 0.85);
        vec2 gd = (fract(wp.xz / 10.0 + 0.5) - 0.5) * 10.0;
        float dots = smoothstep(0.32, 0.18, length(gd));
        emis += cyan * dots * (1.0 + 1.5 * pulse);
      }
    } else if (st == 14) {
      // Arm walkway: animated chevrons pointing away from the hub.
      bool alongX = sz.x > sz.z;
      float run = alongX ? wp.x - ST_SX : wp.z - ST_SZ;
      float acr = alongX ? wp.z - ctr.z : wp.x - ctr.x;
      float ch = fract((abs(run) - abs(acr) * 0.8) / 6.0 - uTime * 0.45);
      float chev = stWin(ch, 0.0, 0.14, fwidth(ch)) * step(abs(acr), 2.4);
      albedo = mix(albedo, vec3(0.05), step(abs(acr), 2.6) * 0.4);
      emis += cyan * chev * 1.8;
    } else {
      // Hub roof: beacon ring.
      emis += cyan * (stLine(e - 1.2, 0.15) * 2.0 + stLine(length(wp.xz - ctr.xz) - 3.0, 0.2) * 3.0 * pulse);
    }
    return;
  }
  if (n.y < -0.5) {
    // Underside: dark greebled panels with sparse lights.
    vec2 g = wp.xz / 5.0;
    float ph = stHash12(floor(g) + 3.0);
    albedo = vec3(0.06, 0.065, 0.07) * (0.6 + 0.8 * ph);
    float lt = step(0.93, ph) * smoothstep(0.3, 0.1, length(fract(g) - 0.5));
    emis = vec3(1.0, 0.8, 0.5) * lt * 2.0;
    rough = 0.6; metal = 0.5;
    return;
  }
  if (st == 13) {
    // Hub tower: window bands, glowing corner strips.
    albedo = vec3(0.09, 0.1, 0.12);
    rough = 0.35; metal = 0.8;
    float fv = fract(v / 5.0);
    float fu = fract(u / 2.0);
    float gl = stWin(fv, 0.32, 0.78, fwidth(v / 5.0)) * stWin(fu, 0.08, 0.92, fwidth(u / 2.0));
    float wh = stHash12(vec2(floor(u / 2.0) + faceW, floor(v / 5.0)));
    float lit = step(0.7, wh);
    albedo = mix(albedo, vec3(0.03, 0.045, 0.07), gl);
    glassK = gl * 0.4 * (1.0 - lit * 0.7);
    vec3 wc = mix(vec3(0.45, 0.75, 1.0), vec3(1.0, 0.82, 0.6), step(0.85, wh));
    emis += wc * gl * lit * (0.05 + 0.1 * fract(wh * 17.0)) * (0.6 + 0.4 * smoothstep(0.3, 0.8, fv));
    emis += cyan * stLine(min(u, faceW - u) - 0.35, 0.18) * 1.4;
    emis += cyan * stLine(sz.y - v - 0.6, 0.12) * 1.4;
    return;
  }
  // Deck / arm / platform sides: two-tone band with a row of beacons.
  albedo = mix(vec3(0.07, 0.075, 0.08), vec3(0.32, 0.33, 0.35), step(1.1, v));
  rough = 0.45; metal = 0.7;
  float du = (fract(u / 4.0) - 0.5) * 4.0;
  float bl = smoothstep(0.28, 0.12, length(vec2(du, v - 0.55)));
  float alt = mod(floor(u / 4.0), 2.0);
  float blink = step(0.5, fract(uTime * 0.8 + alt * 0.5));
  emis += mix(vec3(1.0, 0.12, 0.05), vec3(0.2, 1.0, 0.4), alt) * bl * (0.3 + 3.0 * blink);
  emis += cyan * stLine(v - (sz.y - 0.15), 0.07) * 2.0;
}

// ---------------------------------------------------------------- district buildings
// 16: house (lap siding, trimmed windows, a front door, stone plinth; the
// pitched roof is a separate mesh). 17: industrial shed (corrugated cladding,
// concrete dado, roller doors with hazard jambs, clerestory glazing, ribbed
// metal roof with skylight strips).
void stDistrict(int st, vec3 wp, vec3 n, vec3 bmin, vec3 bmax, float u, float v, float faceW, float seed, float hv,
                float dmg, float clp, out vec3 albedo, out float rough, out float metal, out vec3 emis, out float glassK) {
  emis = vec3(0.0); glassK = 0.0; metal = 0.0; rough = 0.85;
  float nz = stNoise(wp.xz * 0.5 + wp.y * 0.2 + seed);
  bool house = st == 16;
  if (n.y > 0.5) {
    if (house) {
      albedo = vec3(0.16, 0.12, 0.1);
    } else {
      float rib = stLine(fract((wp.x - bmin.x) / 0.9) - 0.5, 0.12);
      vec3 base = mix(vec3(0.34, 0.35, 0.36), vec3(0.22, 0.24, 0.26), hv) * (0.85 + 0.2 * nz);
      base *= 1.0 - 0.18 * rib;
      float q = (wp.z - bmin.z) / 12.0;
      float edgeK = step(3.0, min(min(wp.z - bmin.z, bmax.z - wp.z), min(wp.x - bmin.x, bmax.x - wp.x)));
      float sky = stWin(fract(q), 0.44, 0.56, fwidth(q)) * edgeK;
      albedo = mix(base, vec3(0.07, 0.09, 0.11), sky * 0.9);
      metal = mix(0.5, 0.2, sky);
      rough = mix(0.45, 0.1, sky);
    }
    if (dmg > 0.01) stRoofDamage(wp, bmin, bmax, seed, dmg, clp, albedo, rough, emis);
    return;
  }
  if (n.y < -0.5) { albedo = vec3(0.04); return; }
  float fromTop = bmax.y - wp.y;
  float fwV = fwidth(v);
  float lod = smoothstep(0.25, 0.8, max(fwidth(u / 1.5), fwidth(v / 1.5)));
  float faceId = abs(n.x) > 0.5 ? (n.x > 0.0 ? 1.0 : 2.0) : (n.z > 0.0 ? 3.0 : 4.0);
  if (house) {
    float pick = stHash12(vec2(seed, 2.3));
    vec3 paint = pick < 0.2 ? vec3(0.62, 0.6, 0.55) : pick < 0.4 ? vec3(0.55, 0.47, 0.34) : pick < 0.55 ? vec3(0.33, 0.41, 0.45)
               : pick < 0.7 ? vec3(0.4, 0.45, 0.33) : pick < 0.85 ? vec3(0.42, 0.19, 0.13) : vec3(0.58, 0.54, 0.44);
    float board = fract(v / 0.22);
    vec3 wall = paint * (0.9 + 0.12 * stNoise(vec2(u * 0.3, v * 2.0) + seed));
    wall *= 1.0 - 0.18 * (1.0 - smoothstep(0.0, 0.25, board)) * (1.0 - lod);
    float plinth = 1.0 - smoothstep(0.5 - fwV, 0.5 + fwV, v);
    wall = mix(wall, vec3(0.3, 0.28, 0.26) * (0.8 + 0.3 * nz), plinth);
    // Windows every ~3.2 m, 2.8 m storeys above the plinth.
    float nC = max(1.0, floor(faceW / 3.2 + 0.5));
    float cw = faceW / nC;
    float uu = u / cw;
    float ci = floor(uu);
    float fu = fract(uu);
    float fl = (v - 0.5) / 2.8;
    float fi = floor(fl);
    float fv = fract(fl);
    float storeys = floor((bmax.y - bmin.y - 0.5) / 2.8 + 0.25);
    float inWall = step(0.0, fl) * step(fl, storeys - 0.001);
    float doorBay = floor(stHash12(vec2(seed, faceId)) * nC);
    bool door = abs(n.z) > 0.5 && fi < 0.5 && abs(ci - doorBay) < 0.5;
    float fwu = fwidth(uu);
    float fwl = fwidth(fl);
    float wu = min(0.3, 0.6 / cw);
    float dw = min(0.3, 0.5 / cw);
    float mask = door ? stWin(fu, 0.5 - dw, 0.5 + dw, fwu) * stWin(fv, 0.0, 0.8, fwl) : stWin(fu, 0.5 - wu, 0.5 + wu, fwu) * stWin(fv, 0.32, 0.8, fwl);
    mask *= inWall;
    mask = mix(mask, 0.16 * inWall, lod);
    float tw = 0.07 / cw;
    float trim = stWin(fu, 0.5 - wu - tw, 0.5 + wu + tw, fwu) * stWin(fv, 0.29, 0.83, fwl) * inWall;
    trim = clamp(trim - mask, 0.0, 1.0) * (1.0 - lod) * (door ? 0.0 : 1.0);
    wall = mix(wall, vec3(0.75, 0.73, 0.69), trim);
    float r1 = stHash13(vec3(ci + faceId * 31.0, fi, seed));
    vec3 opening = door ? mix(vec3(0.25, 0.12, 0.07), vec3(0.1, 0.16, 0.2), step(0.5, r1)) : vec3(0.07, 0.09, 0.11) * (0.7 + 0.6 * r1);
    albedo = mix(wall, opening, mask);
    rough = mix(0.85, door ? 0.6 : 0.08, mask);
    metal = mix(0.0, door ? 0.0 : 0.6, mask);
    glassK = door ? 0.0 : mask * 0.8 * (1.0 - lod);
    emis = vec3(1.0, 0.7, 0.4) * 0.18 * step(r1, 0.12) * (door ? 0.0 : 1.0) * mask;
    if (dmg > 0.01) stWallDamage(wp, u, faceId, ci, fi, fv, mask, lod, seed, dmg, clp, fromTop, albedo, rough, metal, emis, glassK);
    return;
  }
  float pick = stHash12(vec2(seed, 5.7));
  vec3 clad = pick < 0.3 ? vec3(0.42, 0.44, 0.45) : pick < 0.5 ? vec3(0.16, 0.25, 0.35) : pick < 0.68 ? vec3(0.53, 0.49, 0.4)
            : pick < 0.84 ? vec3(0.34, 0.12, 0.08) : vec3(0.19, 0.29, 0.21);
  float corr = 0.5 + 0.5 * sin(u * 6.2832 / 0.18);
  vec3 wall = clad * (0.84 + 0.22 * mix(corr, 0.5, lod)) * (0.9 + 0.15 * nz);
  float dado = 1.0 - smoothstep(1.4 - fwV, 1.4 + fwV, v);
  wall = mix(wall, vec3(0.36, 0.35, 0.33) * (0.85 + 0.3 * nz), dado);
  float fascia = 1.0 - smoothstep(0.9 - fwV, 0.9 + fwV, fromTop);
  wall = mix(wall, clad * 0.45, fascia);
  float qc = u / 2.4;
  float clere = stWin(fromTop, 1.6, 3.0, fwV) * stWin(fract(qc), 0.06, 0.94, fwidth(qc));
  float bay = u / 14.0;
  float fb = fract(bay);
  float nB = floor(faceW / 14.0);
  float inB = step(1.0, bay) * step(bay, nB);
  float doorTop = min(5.5, (bmax.y - bmin.y) * 0.55);
  float roller = stWin(fb, 0.2, 0.8, fwidth(bay)) * stWin(v, 0.0, doorTop, fwV) * inB;
  float slats = 1.0 - 0.2 * stLine(fract(v / 0.12) - 0.5, 0.1) * (1.0 - lod);
  albedo = mix(wall, vec3(0.06, 0.08, 0.1), clere);
  albedo = mix(albedo, vec3(0.5, 0.5, 0.48) * slats * (0.85 + 0.2 * nz), roller);
  float jamb = (stWin(fb, 0.17, 0.2, fwidth(bay)) + stWin(fb, 0.8, 0.83, fwidth(bay))) * stWin(v, 0.0, doorTop, fwV) * inB;
  float hz = step(0.5, fract((v + u) / 0.35));
  albedo = mix(albedo, mix(vec3(0.6, 0.45, 0.05), vec3(0.03), hz), clamp(jamb, 0.0, 1.0) * (1.0 - lod));
  metal = mix(mix(0.45, 0.1, dado), 0.3, roller);
  rough = mix(mix(0.5, 0.9, dado), 0.6, roller);
  rough = mix(rough, 0.08, clere);
  metal = mix(metal, 0.6, clere);
  glassK = clere * 0.7;
  emis = vec3(1.0, 0.85, 0.6) * 0.05 * clere * step(0.6, stHash12(vec2(floor(qc), seed)));
  if (dmg > 0.01) stWallDamage(wp, u, faceId, floor(qc), floor(v / 4.0), fract(v / 4.0), clere, lod, seed, dmg, clp, fromTop, albedo, rough, metal, emis, glassK);
}

// envK scales the sky reflection: low floors mostly mirror the (darker) city
// across the street rather than the sky. glassK selects the custom mirror
// reflection (sky, skyline silhouette, sun glints) for glazing.
void stFacade(out vec3 albedo, out float rough, out float metal, out vec3 emis, out vec3 njit, out float envK, out float glassK) {
  vec3 wp = vStPos;
  vec3 n = normalize(vStNrm);
  vec3 bmin = vStMin;
  vec3 bmax = vStMax;
  int st = int(vStBox.x + 0.5);
  float seed = vStBox.y;
  float dmg = vStBox.z;
  float clp = vStBox.w;
  float hv = stHash12(vec2(seed, 7.13));
  emis = vec3(0.0);
  njit = vec3(0.0);
  envK = 1.0;
  glassK = 0.0;
  albedo = vec3(0.3); rough = 0.8; metal = 0.0;

  bool xFace = abs(n.x) > 0.5;
  float u = xFace ? wp.z - bmin.z : wp.x - bmin.x;
  float faceW = xFace ? bmax.z - bmin.z : bmax.x - bmin.x;
  float v = wp.y - bmin.y;

  if (st >= 16) {
    stDistrict(st, wp, n, bmin, bmax, u, v, faceW, seed, hv, dmg, clp, albedo, rough, metal, emis, glassK);
    envK = st == 16 ? 0.55 : 0.8;
    return;
  }
  if (st >= 12) {
    stStation(st, wp, n, bmin, bmax, u, v, faceW, seed, albedo, rough, metal, emis, glassK);
    return;
  }
  if (st >= 7) {
    stInfra(st, wp, n, bmin, bmax, u, v, seed, albedo, rough, metal);
    return;
  }
  if (n.y > 0.5) {
    stRoof(wp, bmin, bmax, st, seed, hv, albedo, rough, metal, emis);
    if (dmg > 0.01) {
      stRoofDamage(wp, bmin, bmax, seed, dmg, clp, albedo, rough, emis);
      if (clp > 0.5) { metal = 0.0; glassK = 0.0; }
    }
    return;
  }
  if (n.y < -0.5) { albedo = vec3(0.04); rough = 0.9; return; }

  float faceId = xFace ? (n.x > 0.0 ? 1.0 : 2.0) : (n.z > 0.0 ? 3.0 : 4.0);
  vec3 tang = xFace ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  float fromTop = bmax.y - wp.y;

  vec3 wall; vec3 glass; float floorH; float colW; vec4 win; float wallRough; float wallMetal;
  stStyle(st, hv, wall, glass, floorH, colW, win, wallRough, wallMetal);
  bool curtain = (st == 0 || st == 1 || st == 6);

  // Columns: fit a whole number of window bays between corner piers.
  float cm = curtain ? 0.3 : 1.0;
  float usable = max(faceW - 2.0 * cm, 0.5);
  float nC = max(1.0, floor(usable / colW + 0.5));
  float cw = usable / nC;
  float uu = (u - cm) / cw;
  float ci = floor(uu);
  float fu = uu - ci;

  // Ground floor of street-level boxes is a taller storefront.
  bool street = bmin.y < 0.5;
  float gfH = street ? 4.8 : 0.0;
  float vf = (v - gfH) / floorH;
  float fi = floor(vf);
  float fv = vf - fi;

  float fwU = fwidth(uu);
  float fwV = fwidth(vf);
  float lod = smoothstep(0.3, 0.85, max(fwU, fwV));

  float cover = (win.y - win.x) * (win.w - win.z);
  float mask = stWin(fu, win.x, win.y, fwU) * stWin(fv, win.z, win.w, fwV);
  mask = mix(mask, cover, lod);
  float inCols = smoothstep(cm - 0.05, cm + 0.05, u) * (1.0 - smoothstep(faceW - cm - 0.05, faceW - cm + 0.05, u));
  mask *= inCols;

  // Wall surface: per-building tint, slight grime toward the bottom, floor slab lines on masonry.
  float grime = 0.88 + 0.12 * smoothstep(0.0, 30.0, v);
  vec3 wallC = wall * (0.86 + 0.28 * stNoise(vec2(u * 0.12, wp.y * 0.08) + seed)) * grime;
  if (!curtain && st != 4) wallC *= 1.0 - 0.25 * stLine(fv - 0.02, 0.025) * (1.0 - lod);
  if (st == 4) wallC *= 1.0 + 0.8 * stLine(fu, 0.03) * (1.0 - lod); // vertical fins catch light

  // Per-window randomness.
  vec3 cellId = vec3(ci + faceId * 157.0, fi, seed * 13.0);
  float r1 = stHash13(cellId);
  float r2 = stHash13(cellId + vec3(41.7, 13.1, 7.3));
  float r3 = stHash13(cellId + vec3(3.9, 71.3, 29.1));

  float litProb = 0.03 + 0.05 * hv + (st == 2 || st == 5 ? 0.03 : 0.0);
  float lit = step(r2, litProb);
  vec3 litCol = r3 > 0.85 ? vec3(0.7, 0.85, 1.0) : mix(vec3(1.0, 0.5, 0.2), vec3(1.0, 0.72, 0.45), r3);
  float litI = 0.14 + 0.36 * r1;

  vec3 gAlb = glass * (0.65 + 0.7 * r1);
  float gRough = 0.03 + 0.1 * r3;
  float gMetal = curtain ? 0.9 : 0.75;
  // Interior blinds on some panes.
  float blinds = (r3 < 0.16 && fv > 0.45 + 0.5 * r1) ? 1.0 : 0.0;
  gAlb = mix(gAlb, vec3(0.2, 0.18, 0.15), blinds * (1.0 - lod));
  // Faint interior depth: darker toward the sill, a lighter ceiling band.
  gAlb *= mix(1.0, 0.75 + 0.35 * fv, 1.0 - lod);
  gRough = mix(gRough, 0.8, blinds);
  gMetal = mix(gMetal, 0.0, blinds);
  // Lit panes: less mirror-like so the warm interior shows through.
  gAlb = mix(gAlb, litCol * 0.12, lit);
  gMetal = mix(gMetal, 0.15, lit);
  gRough = mix(gRough, 0.25, lit);
  // Interior light falls off from the ceiling toward the sill.
  vec3 gEmis = litCol * litI * lit * (0.35 + 0.9 * smoothstep(0.1, 0.95, fv));
  // At distance, replace individual windows with their average glow.
  vec3 avgEmis = vec3(1.0, 0.68, 0.4) * litProb * 0.55 * 0.6;
  gEmis = mix(gEmis, avgEmis, lod);
  gAlb = mix(gAlb, glass, lod * 0.8);
  float gK = (1.0 - blinds * (1.0 - lod)) * (1.0 - lit * 0.75 * (1.0 - lod));

  // Window depth: the recess shows its reveal (jamb, sill or lintel soffit)
  // at grazing views, a thin frame rings the glass, wide punched windows get
  // a mullion/transom and a stone sill. View-dependent, faded by the LOD.
  if (lod < 0.99) {
    bool punched = (st == 2 || st == 5);
    float depth = curtain ? 0.06 : (punched ? 0.3 : 0.16);
    vec3 stV = normalize(cameraPosition - wp);
    float vn = max(dot(stV, n), 0.08);
    float ru = clamp(depth * dot(stV, tang) / vn / cw, -0.45, 0.45);
    float rv = clamp(depth * stV.y / vn / floorH, -0.45, 0.45);
    float inU = stWin(fu, win.x, win.y, fwU);
    float inV = stWin(fv, win.z, win.w, fwV);
    float jamb = ru > 0.0 ? stWin(fu, win.x, win.x + ru, fwU) : stWin(fu, win.y + ru, win.y, fwU);
    float sillR = rv > 0.0 ? stWin(fv, win.z, win.z + rv, fwV) : 0.0;
    float soffit = rv < 0.0 ? stWin(fv, win.w + rv, win.w, fwV) : 0.0;
    float rev = clamp(max(jamb * inV, max(sillR, soffit) * inU), 0.0, 1.0) * (1.0 - lod);
    vec3 revC = wallC * (0.72 - 0.3 * soffit + 0.25 * sillR);
    float fru = 0.055 / cw;
    float frv = 0.055 / floorH;
    float inner = stWin(fu, win.x + fru + max(ru, 0.0), win.y - fru + min(ru, 0.0), fwU)
                * stWin(fv, win.z + frv + max(rv, 0.0), win.w - frv + min(rv, 0.0), fwV);
    float frame = clamp(inU * inV - inner - rev, 0.0, 1.0) * (1.0 - lod);
    vec3 frameC = (punched || st == 3) ? vec3(0.56, 0.54, 0.5) : vec3(0.05, 0.055, 0.06);
    if (!curtain) {
      float mu = (win.y - win.x) * cw > 1.3 ? stLine((fu - (win.x + win.y) * 0.5) * cw, 0.035) : 0.0;
      float tr = punched ? stLine((fv - mix(win.z, win.w, 0.74)) * floorH, 0.03) : 0.0;
      frame = max(frame, clamp(mu + tr, 0.0, 1.0) * inner * (1.0 - lod));
    }
    gAlb = mix(gAlb, revC, rev);
    gAlb = mix(gAlb, frameC, frame);
    float solidK = max(rev, frame);
    gRough = mix(gRough, wallRough, solidK);
    gMetal = mix(gMetal, curtain ? 0.6 : 0.0, solidK);
    gEmis = gEmis * (1.0 - solidK) + litCol * litI * lit * rev * 0.2;
    gK *= 1.0 - solidK;
    if (punched) {
      float sillOut = stWin(fv, win.z - 0.08 / floorH, win.z, fwV) * stWin(fu, win.x - 0.05, win.y + 0.05, fwU);
      wallC = mix(wallC, vec3(0.62, 0.59, 0.54), sillOut * (1.0 - lod));
      // Rain streaks below the sills.
      float streak = stWin(fu, win.x + 0.1, win.y - 0.1, fwU) * (1.0 - smoothstep(0.0, 0.5, win.z - fv)) * step(fv, win.z);
      wallC *= 1.0 - 0.12 * streak * stNoise(vec2(fu * 30.0, fi)) * (1.0 - lod);
    }
  }

  // Ground-floor storefronts.
  if (street && v < gfH) {
    float sv = v / gfH;
    float sw = stWin(fract(uu), 0.03, 0.97, fwU) * stWin(sv, 0.06, 0.74, fwidth(sv));
    mask = mix(sw, 0.65, lod) * inCols;
    float shop = stHash13(vec3(floor(uu * 0.5), faceId, seed)); // shops span two bays
    float shopLit = step(0.3, shop);
    gAlb = vec3(0.03, 0.035, 0.04);
    gMetal = 0.35; gRough = 0.15;
    // Interior: warm or cool light from the ceiling, dark shelving below.
    vec3 tint = shop > 0.75 ? vec3(0.7, 0.85, 1.0) : mix(vec3(1.0, 0.55, 0.25), vec3(1.0, 0.75, 0.5), shop);
    float shelves = 0.55 + 0.45 * step(0.5, fract(sv * 6.0 + shop));
    gEmis = tint * (0.04 + 0.16 * smoothstep(0.2, 0.74, sv)) * shelves * shopLit;
    gAlb += tint * 0.03 * shopLit;
    gK = 0.0;
    // Dark sign band above the shop windows.
    wallC = mix(wallC, vec3(0.03, 0.03, 0.035), stWin(sv, 0.8, 0.95, fwidth(sv)));
  }

  // Parapet cap on top of every box.
  float capH = curtain ? 0.7 : 1.1;
  float cap = 1.0 - smoothstep(capH - 0.05, capH + 0.05, fromTop);
  mask *= 1.0 - cap;
  vec3 capC = curtain ? vec3(0.30, 0.31, 0.32) : wall * 1.15;

  albedo = mix(wallC, gAlb, mask);
  albedo = mix(albedo, capC, cap);
  rough = mix(wallRough, gRough, mask);
  metal = mix(wallMetal, gMetal, mask);
  emis = gEmis * mask;
  njit = (tang * (r1 - 0.5) + vec3(0.0, 1.0, 0.0) * (r3 - 0.5)) * 0.05 * mask * (1.0 - lod);
  envK = mix(0.3, 1.0, smoothstep(4.0, 70.0, wp.y)) * (0.8 + 0.4 * r1);
  glassK = mask * gK * (curtain ? 1.0 : 0.85);

  // Apex Tower: vertical light strips, glowing section crowns, pulsing top.
  if (st == 6) {
    float q = fract(u / (faceW * 0.25));
    float strip = stLine(q - 0.5, 0.18 / faceW) + stLine(u - 0.25, 0.25) + stLine(faceW - u - 0.25, 0.25);
    vec3 cool = vec3(0.45, 0.8, 1.0);
    emis += cool * 2.2 * clamp(strip, 0.0, 1.0);
    float band = 1.0 - smoothstep(1.0, 1.4, fromTop);
    emis += cool * 3.0 * band;
    if (bmax.y > 280.0) {
      float crown = (1.0 - smoothstep(0.0, 14.0, fromTop)) * (0.6 + 0.4 * step(0.5, fract(fromTop / 1.6)));
      float pulse = 0.75 + 0.25 * sin(uTime * 1.6);
      emis += vec3(0.6, 0.9, 1.0) * 3.2 * crown * pulse;
      albedo = mix(albedo, vec3(0.6, 0.8, 0.9), crown * 0.3);
    }
  }
  if (dmg > 0.01) stWallDamage(wp, u, faceId, ci, fi, fv, mask, lod, seed, dmg, clp, fromTop, albedo, rough, metal, emis, glassK);
}

// Mirror reflection for glazing: the analytic sky as seen from this height, a
// distant skyline silhouette (with a few lit windows) near the horizon, and
// the sun disc with a vertical glint streak that slides with the camera.
vec3 stGlassRefl(vec3 R, vec3 wp) {
  vec3 c = stSky(R, 1.0, wp.y);
  // In orbit the windows mostly mirror the bright planet: keep them darker and bluer.
  c *= mix(vec3(1.0), vec3(0.32, 0.38, 0.5), smoothstep(1200.0, 2200.0, wp.y));
  float sd = max(dot(R, uSunDir), 0.0);
  vec3 sunC = vec3(1.0, 0.8, 0.55);
  c += sunC * (smoothstep(0.99955, 0.9999, sd) * 24.0 + pow(sd, 2500.0) * 3.0 + pow(sd, 120.0) * 0.25);
  vec2 rh = normalize(R.xz + vec2(1e-5));
  float az = max(dot(rh, normalize(uSunDir.xz)), 0.0);
  c += sunC * pow(az, 4000.0) * exp(-abs(R.y - uSunDir.y) * 7.0) * 2.0;
#ifndef ST_LOW
  if (wp.y < 1000.0 && R.y < 0.16 && R.y > -0.2) {
    float a = atan(R.z, R.x);
    float sky = 0.025 + 0.11 * pow(stNoise(vec2(a * 9.0, 2.0)), 2.0) + 0.04 * step(0.7, stNoise(vec2(a * 40.0, 7.0)));
    sky *= 1.0 - smoothstep(80.0, 400.0, wp.y) * 0.8;
    float bld = 1.0 - smoothstep(sky - 0.004, sky + 0.004, R.y);
    vec2 wg = vec2(a * 260.0, R.y * 260.0);
    float lw = step(0.965, stHash12(floor(wg))) * step(0.3, fract(wg.x)) * step(0.4, fract(wg.y));
    vec3 bc = mix(uHorizon * 0.35, vec3(0.05, 0.055, 0.065), smoothstep(0.0, 0.08, sky - R.y)) + vec3(1.0, 0.7, 0.4) * lw * 0.25;
    c = mix(c, bc, bld);
  }
#endif
  return c;
}
`;

/** Natural ground palette (grass, dirt, rock, sand, wet shore), shared with the far land. */
export const GLSL_NATURAL = /* glsl */ `
vec3 stNatural(vec3 wp, vec3 n, float parkMode, out float rough) {
  float h = wp.y;
  float slope = 1.0 - n.y;
  // Fine octaves are sub-pixel beyond a few hundred metres: skip them there.
  bool lodFar = distance(cameraPosition, wp) > 380.0;
  float n1 = stFbm(wp.xz * 0.018);
  float n2 = lodFar ? 0.47 : stFbm(wp.xz * 0.11 + 7.0);
  vec3 grassA = vec3(0.045, 0.085, 0.020);
  vec3 grassB = vec3(0.105, 0.105, 0.035);
  vec3 col = mix(grassA, grassB, smoothstep(0.38, 0.68, n1));
  col *= 0.85 + 0.3 * n2;
  if (parkMode > 0.5) {
    col = mix(vec3(0.045, 0.085, 0.022), vec3(0.07, 0.10, 0.03), n2);
    col *= 0.94 + 0.06 * sign(sin(wp.x * 0.45)); // mowing stripes
  } else {
    vec3 dirt = vec3(0.14, 0.105, 0.07);
    float dn = lodFar ? 0.12 + 0.75 * stNoise(wp.xz * 0.045 + 3.0) : stFbm(wp.xz * 0.045 + 3.0);
    col = mix(col, dirt, smoothstep(0.58, 0.78, dn) * 0.7);
    vec3 rock = vec3(0.25, 0.23, 0.21) * (0.75 + 0.5 * stNoise(wp.xz * 0.2 + h * 0.1));
    // Layered strata on cliffs and canyon walls.
    float strata = lodFar ? 0.5 : stNoise(vec2(h * 0.32 + n1 * 4.0, (wp.x + wp.z) * 0.004));
    rock *= 0.8 + 0.4 * strata;
    col = mix(col, rock, smoothstep(0.14, 0.32, slope));
    col = mix(col, rock * 1.1, smoothstep(85.0, 140.0, h + n1 * 30.0) * 0.4);
    // Alpine zone: tawny grass, then scree and bare rock with altitude.
    float alt = h + n1 * 45.0;
    vec3 alpine = vec3(0.12, 0.105, 0.05) * (0.85 + 0.3 * n2);
    col = mix(col, alpine, smoothstep(160.0, 250.0, alt) * (1.0 - smoothstep(0.3, 0.5, slope)) * 0.85);
    col = mix(col, rock * 1.15, smoothstep(250.0, 340.0, alt) * 0.7);
  }
  rough = 0.95;
  if (parkMode < 0.5) {
    // Snow: lower on faces turned away from the sun, never on cliffs.
    float shadeFace = dot(normalize(n.xz + vec2(1e-4)), -normalize(uSunDir.xz)) * (1.0 - n.y);
    float line = 350.0 - shadeFace * 140.0 + (n2 - 0.5) * 60.0 + n1 * 50.0;
    float snow = smoothstep(line, line + 45.0, h) * (1.0 - smoothstep(0.45, 0.68, slope));
    vec3 snowCol = vec3(0.8, 0.83, 0.88) * (0.92 + 0.1 * n2);
    col = mix(col, snowCol, snow);
    rough = mix(rough, 0.55, snow);
    // Sunset Beach: wide dry sand berm and dunes behind the waterline.
    float beach = wp.z < 0.0 ? smoothstep(640.0, 780.0, wp.x) * (1.0 - smoothstep(1250.0, 1500.0, -wp.z)) : 0.0;
    float dune = 1.0 - smoothstep(3.2 + n2 * 2.5, 7.0 + n2 * 3.0, h);
    vec3 dry = vec3(0.55, 0.47, 0.32) * (0.88 + 0.22 * n2);
    col = mix(col, dry, beach * dune * (1.0 - smoothstep(0.2, 0.36, slope)));
  }
  // Sandy shore band around the waterline and darker wet/underwater ground.
  float wl = ${f(WORLD.WATER_Y)};
  vec3 sand = vec3(0.36, 0.30, 0.20) * (0.9 + 0.2 * n2);
  float shore = 1.0 - smoothstep(0.6, 2.2, h - wl);
  if (h < -0.02) col = mix(col, sand, shore);
  if (h < wl + 0.25) {
    float wet = smoothstep(wl + 0.25, wl - 0.4, h);
    col = mix(col, sand * 0.55, wet);
    col = mix(col, vec3(0.06, 0.075, 0.06), smoothstep(wl - 1.0, wl - 6.0, h));
    rough = mix(rough, 0.35, wet);
  }
  return col;
}

`;

/** Terrain / ground shading: city streets, park, natural terrain, shores. */
export const GLSL_GROUND = /* glsl */ `
varying vec3 vStPos;
varying vec3 vStNrm;
uniform float uTime;
${GLSL_NATURAL}
${GLSL_CAUSTIC}

void stCity(vec3 wp, out vec3 albedo, out float rough) {
  float sx = mod(wp.x + 520.0, 80.0) - 40.0;
  float sz = mod(wp.z + 520.0, 80.0) - 40.0;
  float dx = abs(sx);
  float dz = abs(sz);
  float dmin = min(dx, dz);
  float nz = stNoise(wp.xz * 0.6);
  float big = stNoise(wp.xz * 0.04);
  rough = 0.85;
  if (dmin < 9.0) {
    // Asphalt with wheel-track wear.
    vec3 asph = vec3(0.12, 0.12, 0.127) * (0.82 + 0.3 * nz) * (0.9 + 0.2 * big);
    bool alongX = dz < 9.0 && dx >= 9.0; // street running along X (z = const)
    bool alongZ = dx < 9.0 && dz >= 9.0;
    float off = alongX ? dz : dx;        // distance from the centre line
    float run = alongX ? wp.x : wp.z;    // coordinate along the street
    float across = alongX ? wp.z : wp.x;
    float cross = alongX ? dx : dz;      // distance from the crossing street centre
    float lodA = smoothstep(0.03, 0.12, fwidth(wp.x));
    // Repair patches (darker, newer asphalt) and fine cracks.
    vec2 pg = vec2(wp.x / 6.5, wp.z / 3.2);
    vec2 pi = floor(pg);
    vec2 pf = fract(pg);
    float rpatch = step(0.88, stHash12(pi + 17.0)) * stWin(pf.x, 0.1, 0.9, fwidth(pg.x)) * stWin(pf.y, 0.12, 0.88, fwidth(pg.y));
    asph *= mix(1.0, 0.72 + 0.22 * stHash12(pi + 3.0), rpatch);
    float crack = stLine(stNoise(wp.xz * 0.42) - 0.5, 0.007) * smoothstep(0.6, 0.8, stNoise(wp.xz * 0.045 + 7.0));
    asph *= 1.0 - 0.3 * crack * (1.0 - lodA);
    if (alongX || alongZ) {
      // One travel lane each way (centred ~3.4 m out, where traffic drives)
      // and a parking lane by the curb: worn, oil-stained wheel tracks.
      asph *= 1.0 - 0.13 * stLine(off - 2.55, 0.45) - 0.13 * stLine(off - 4.35, 0.45);
      float oil = smoothstep(0.6, 0.85, stNoise(vec2(run * 0.22, off * 1.6))) * (1.0 - smoothstep(0.4, 1.1, abs(off - 3.45)));
      asph *= 1.0 - 0.22 * oil;
      // Manhole covers in the lane, storm drains along the curb.
      vec2 mh = vec2(mod(run + 520.0, 40.0) - 21.0, off - 3.45);
      float md = length(mh);
      float cover = 1.0 - smoothstep(0.36, 0.4, md);
      vec3 iron = vec3(0.075, 0.072, 0.07) * (0.8 + 0.35 * step(0.5, fract((mh.x + mh.y) * 5.0)) * (1.0 - lodA));
      asph = mix(asph, iron, cover);
      asph *= 1.0 - 0.45 * stLine(md - 0.4, 0.035);
      float drain = stWin(off, 8.3, 8.95, fwidth(off)) * stWin(mod(run + 520.0, 40.0), 31.0, 31.9, fwidth(run));
      asph = mix(asph, vec3(0.02) * (0.5 + 0.5 * step(0.5, fract(run * 9.0)) * (1.0 - lodA)), drain);
      float mk = 0.0;
      vec3 mc = vec3(0.62, 0.62, 0.6) * (0.85 + 0.15 * stNoise(wp.xz * 2.3)); // worn paint
      float yel = stLine(off - 0.2, 0.08);
      float edge = stLine(off - 6.3, 0.07);
      float zebraF = across / 1.1;
      float zebra = (cross > 9.6 && cross < 13.2 && off < 8.4)
        ? mix(stWin(fract(zebraF), 0.0, 0.5, fwidth(zebraF)), 0.5, smoothstep(0.2, 0.5, fwidth(zebraF))) : 0.0;
      float stopL = (off < 6.3) ? stLine(cross - 13.8, 0.2) : 0.0;
      // Edge line breaks at the crossings; worn paint where wheels run over it.
      edge *= step(14.2, cross);
      mk = clamp(edge + zebra + stopL, 0.0, 1.0) * (0.75 + 0.25 * stNoise(wp.xz * 0.7 + 3.0));
      if (cross > 9.6 && cross < 14.2) yel = 0.0;
      albedo = mix(asph, mc, mk * 0.9);
      albedo = mix(albedo, vec3(0.55, 0.38, 0.05), clamp(yel, 0.0, 1.0) * 0.9);
      // Gutter shadow next to the curb.
      albedo *= 1.0 - 0.45 * (1.0 - smoothstep(8.4, 9.0, off));
    } else {
      // Intersection: a central manhole and tyre polish.
      vec2 ic = vec2(mod(wp.x + 40.0, 80.0) - 40.0, mod(wp.z + 40.0, 80.0) - 40.0);
      float md = length(ic - vec2(2.5, -2.5));
      asph = mix(asph, vec3(0.07), 1.0 - smoothstep(0.36, 0.4, md));
      asph *= 1.0 - 0.45 * stLine(md - 0.4, 0.035);
      albedo = asph * (0.92 + 0.08 * smoothstep(2.0, 6.0, length(ic)));
    }
    rough = 0.9;
  } else if (dmin < 13.0) {
    // Sidewalk: curb, slabs and joints.
    vec3 sw = vec3(0.32, 0.31, 0.29) * (0.9 + 0.2 * nz);
    bool alongX = dz < dx;
    float run = alongX ? wp.x : wp.z;
    float joint = stLine(fract(run / 1.6) - 0.5, 0.03);
    float off = dmin;
    float joint2 = stLine(fract((off - 9.45) / 1.75) - 0.5, 0.025) * step(9.5, off);
    sw *= 0.9 + 0.14 * stHash12(vec2(floor(run / 1.6), floor((off - 9.45) / 1.75)));
    sw *= 1.0 - 0.3 * max(joint, joint2);
    float curb = 1.0 - smoothstep(9.3, 9.45, off);
    sw = mix(sw, vec3(0.42, 0.41, 0.39), curb);
    sw *= 1.0 - 0.5 * (1.0 - smoothstep(8.95, 9.1, off)); // curb face shadow
    sw *= 0.85 + 0.15 * smoothstep(12.95, 12.5, off); // darker seam at the lot edge
    albedo = sw;
    rough = 0.8;
  } else {
    // Lot interior: plaza paving tiles.
    vec2 t = wp.xz / 2.4;
    float tile = stHash12(floor(t));
    float j = max(stLine(fract(t.x + 0.5) - 0.5, 0.025), stLine(fract(t.y + 0.5) - 0.5, 0.025));
    albedo = mix(vec3(0.22, 0.21, 0.19), vec3(0.30, 0.28, 0.25), tile) * (0.9 + 0.2 * big);
    albedo *= 1.0 - 0.35 * j;
    // Soft contact darkening near the sidewalk edge (planters / building bases).
    albedo *= 0.85 + 0.15 * smoothstep(13.0, 15.0, dmin);
    rough = 0.8;
    // Landscaped open lots: lawn beds framed by a concrete kerb.
    vec2 blk = floor((wp.xz + 520.0) / 80.0);
    if (dmin > 15.0 && stHash12(blk + 9.1) > 0.3) {
      vec2 g = (wp.xz + 4.5) / 9.0;
      vec2 gi = floor(g);
      vec2 gf = fract(g);
      float cell = step(0.5, stHash12(gi + blk * 3.1));
      float outer = stWin(gf.x, 0.08, 0.92, fwidth(g.x)) * stWin(gf.y, 0.08, 0.92, fwidth(g.y));
      float inner = stWin(gf.x, 0.1, 0.9, fwidth(g.x)) * stWin(gf.y, 0.1, 0.9, fwidth(g.y));
      vec3 grass = vec3(0.075, 0.13, 0.035) * (0.75 + 0.45 * stNoise(wp.xz * 0.8)) * (0.85 + 0.25 * stNoise(wp.xz * 0.11));
      albedo = mix(albedo, vec3(0.38, 0.37, 0.35), cell * (outer - inner));
      albedo = mix(albedo, grass, cell * inner * smoothstep(15.0, 17.0, dmin));
      rough = mix(rough, 0.95, cell * inner);
    }
  }
}

void stGround(out vec3 albedo, out float rough) {
  vec3 wp = vStPos;
  vec3 n = normalize(vStNrm);
  float ax = abs(wp.x);
  float az = abs(wp.z);
  bool park = wp.x > 89.0 && wp.x < 311.0 && wp.z > 9.0 && wp.z < 231.0;
  bool city = max(ax, az) < 493.0;
  if (city && !park && wp.y > -0.05) {
    stCity(wp, albedo, rough);
  } else if (park) {
    albedo = stNatural(wp, n, 1.0, rough);
    if (wp.y > -0.6) {
      // Park paths: border walk, lake loop, cross and diagonal paths.
      float edge = min(min(wp.x - 89.0, 311.0 - wp.x), min(wp.z - 9.0, 231.0 - wp.z));
      vec2 q = vec2((wp.x - 200.0) / 72.0, (wp.z - 120.0) / 48.0);
      float rr = length(q);
      float ringD = (rr - 1.42) * 56.0;
      float outside = step(1.42, rr);
      float px = abs(wp.x - 200.0);
      float pz = abs(wp.z - 120.0);
      float d1 = abs((wp.x - 200.0) - (wp.z - 120.0)) * 0.7071;
      float d2 = abs((wp.x - 200.0) + (wp.z - 120.0)) * 0.7071;
      float path = max(stLine(edge - 2.0, 2.0), stLine(ringD, 2.2));
      path = max(path, outside * max(max(stLine(px, 1.8), stLine(pz, 1.8)), max(stLine(d1, 1.5), stLine(d2, 1.5))));
      vec3 gravel = vec3(0.33, 0.29, 0.23) * (0.9 + 0.2 * stNoise(wp.xz * 1.3));
      albedo = mix(albedo, gravel, clamp(path, 0.0, 1.0));
      // Path edges slightly darker.
      rough = mix(rough, 0.85, path);
    }
  } else if (wp.x > 489.0 && wp.x < 504.0 && az < 500.0 && wp.y > -0.4) {
    // Harbour promenade.
    vec2 t = wp.xz / vec2(1.2, 2.4);
    float tile = stHash12(floor(t));
    albedo = mix(vec3(0.28, 0.25, 0.21), vec3(0.34, 0.30, 0.25), tile);
    albedo *= 1.0 - 0.3 * stLine(fract(t.y + 0.5) - 0.5, 0.03);
    albedo = mix(albedo, vec3(0.45, 0.44, 0.42), 1.0 - smoothstep(502.6, 502.9, wp.x));
    rough = 0.8;
  } else {
    albedo = stNatural(wp, n, 0.0, rough);
  }
  // Caustics: sunlight focused by the waves dances over the lake, sea and river bed.
  float wl = ${f(WORLD.WATER_Y)};
  if (wp.y < wl - 0.05) {
    float dc = distance(cameraPosition, wp);
    float sunUp = smoothstep(0.0, 0.25, uSunDir.y);
    if (dc < 260.0 && sunUp > 0.0) {
      float dep = wl - wp.y;
      float k = smoothstep(0.05, 0.6, dep) * exp(-dep * 0.2) * (1.0 - smoothstep(170.0, 260.0, dc)) * sunUp;
      float c = stCaustic(wp.xz * 0.55);
      albedo *= 1.0 + c * k * 2.4;
      albedo += vec3(0.05, 0.09, 0.08) * c * k;
    }
  }
}
`;

// ------------------------------------------------------------------ uniforms

/** Shared atmosphere uniforms (same objects in every material). */
export interface AtmoUniforms {
  uSunDir: { value: THREE.Vector3 };
  uHorizon: { value: THREE.Color };
  uZenith: { value: THREE.Color };
  uFogCol: { value: THREE.Color };
  uFogD: { value: number };
  uAlt: { value: number };
  uTime: { value: number };
}

/**
 * Patch a built-in (standard/basic) material: replace three's fog with the
 * height-aware aerial perspective. Chains any onBeforeCompile already set.
 */
export function patchFog(mat: THREE.Material, atmo: AtmoUniforms, key: string): void {
  const prev = mat.onBeforeCompile;
  (mat as THREE.Material & { fog?: boolean }).fog = false;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uSunDir = atmo.uSunDir;
    shader.uniforms.uHorizon = atmo.uHorizon;
    shader.uniforms.uZenith = atmo.uZenith;
    shader.uniforms.uFogCol = atmo.uFogCol;
    shader.uniforms.uFogD = atmo.uFogD;
    shader.uniforms.uAlt = atmo.uAlt;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vStFogWp;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        {
          vec4 stFp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            stFp = instanceMatrix * stFp;
          #endif
          vStFogWp = (modelMatrix * stFp).xyz;
        }`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vStFogWp;\n${GLSL_ATMO}`)
      .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = stFog(gl_FragColor.rgb, vStFogWp);");
    // moving cloud shadows (clouds.ts)
    bindCloudShadow(shader, "vStFogWp");
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => prevKey() + "|st-fog-" + key;
}
