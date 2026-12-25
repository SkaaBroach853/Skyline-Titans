// Orbital scenery for SKYLINE TITANS: procedural satellites on slow
// deterministic orbits, cruising starships (three original designs merged in
// one instanced geometry, the design picked per instance), and the station's
// non-colliding extras (antenna mast, rotating habitat ring, solar wings,
// keel, beacons and the docked ship's nose/engines/fins). All share one
// custom-lit material: sun + planet-shine + sky reflection + aerial haze.
import * as THREE from "three";
import { STATION, type CityLayout } from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, type AtmoUniforms } from "./shaders";
import type { Fx } from "./fx";
import type { Quality } from "./Environment";

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

// Part codes (shader).
const P_HULL = 0;
const P_PANEL = 1;
const P_WINDOW = 2;
const P_ENGINE = 3;
const P_LIGHT = 4;
const P_FOIL = 5;
const P_PLATE = 6;
const P_DARK = 7;
const P_SILVER = 8;
const P_RAD = 9;
const P_AMBER = 10;
const P_DISH = 11;
const P_RCS = 12;
const P_TRUSS = 13;

const C_WHITE = lin(0.62, 0.63, 0.65);
const C_GREY = lin(0.28, 0.29, 0.31);
const C_DARK = lin(0.06, 0.065, 0.07);
const C_RED = lin(1.0, 0.08, 0.04);
const C_GREEN = lin(0.1, 1.0, 0.3);
const C_WLIGHT = lin(1.0, 0.95, 0.85);
const C_GOLD = lin(0.78, 0.53, 0.16);
const C_SILV = lin(0.72, 0.73, 0.76);
const C_PAINT = lin(0.74, 0.74, 0.72);
const C_AMBER = lin(0.4, 0.25, 0.07);

/** Collects non-indexed parts with colour/part/design attributes. */
class Builder {
  private pos: number[] = [];
  private nrm: number[] = [];
  private col: number[] = [];
  private part: number[] = [];
  private des: number[] = [];
  private readonly m = new THREE.Matrix4();
  design = 0;

  add(g: THREE.BufferGeometry, color: THREE.Color, part: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const gg = g.index ? g.toNonIndexed() : g;
    if (gg !== g) g.dispose();
    this.m.makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z);
    gg.applyMatrix4(this.m);
    if (!gg.attributes.normal) gg.computeVertexNormals();
    const p = gg.attributes.position;
    const n = gg.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nrm.push(n.getX(i), n.getY(i), n.getZ(i));
      this.col.push(color.r, color.g, color.b);
      this.part.push(part);
      this.des.push(this.design);
    }
    gg.dispose();
  }

  box(w: number, h: number, d: number, color: THREE.Color, part: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    this.add(new THREE.BoxGeometry(w, h, d), color, part, x, y, z, rx, ry, rz);
  }

  /** Box tapering from (w0, h0) at z = 0 to (w1, h1) at z = len, then placed. */
  taper(w0: number, h0: number, w1: number, h1: number, len: number, color: THREE.Color, part: number, x: number, y: number, z: number, yOff1 = 0) {
    const g = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const front = p.getZ(i) > 0;
      const w = front ? w1 : w0;
      const h = front ? h1 : h0;
      p.setXYZ(i, p.getX(i) * w, p.getY(i) * h + (front ? yOff1 : 0), front ? len : 0);
    }
    g.deleteAttribute("normal");
    g.computeVertexNormals();
    this.add(g, color, part, x, y, z);
  }

  /** Cylinder along +Z. */
  cylZ(r0: number, r1: number, len: number, seg: number, color: THREE.Color, part: number, x: number, y: number, z: number) {
    this.add(new THREE.CylinderGeometry(r1, r0, len, seg, 1), color, part, x, y, z + len / 2, Math.PI / 2, 0, 0);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute("aCol", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aDesign", new THREE.Float32BufferAttribute(this.des, 1));
    g.computeBoundingSphere();
    return g;
  }
}

function spaceMaterial(atmo: AtmoUniforms, ship: boolean, doubleSided = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...atmo },
    defines: ship ? { ST_SHIP: 1 } : {},
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    vertexShader: /* glsl */ `
      attribute vec3 aCol;
      attribute float aPart;
      attribute float aDesign;
      #ifdef ST_SHIP
      attribute float iDesign;
      #endif
      varying vec3 vWp;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vLp;
      varying float vPart;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        #ifdef ST_SHIP
          if (abs(aDesign - iDesign) > 0.5) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
        #endif
        vec4 wp = m * vec4(position, 1.0);
        vWp = wp.xyz;
        vN = normalize(mat3(m) * normal);
        vCol = aCol;
        vPart = aPart;
        vLp = position;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vWp;
      varying vec3 vN;
      varying vec3 vCol;
      varying vec3 vLp;
      varying float vPart;
      ${GLSL_COMMON}
      ${GLSL_ATMO}
      float stGrid(vec3 p, float k, float hw) {
        vec3 fw = fwidth(p);
        vec3 w = step(vec3(1e-4), fw);
        float l = 0.0;
        l = max(l, w.x * stLine(fract(p.x * k + 0.5) - 0.5, hw));
        l = max(l, w.y * stLine(fract(p.y * k + 0.5) - 0.5, hw));
        l = max(l, w.z * stLine(fract(p.z * k + 0.5) - 0.5, hw));
        return l;
      }
      void main() {
        vec3 N = normalize(vN);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(cameraPosition - vWp);
        vec3 L = uSunDir;
        int part = int(vPart + 0.5);
        vec3 alb = vCol;
        float specK = 0.35;
        float shin = 50.0;
        float reflK = 0.08;
        vec3 em = vec3(0.0);
        // metal: highlights and reflections tinted by the surface colour
        vec3 metal = vec3(0.0);
        if (part == ${P_PANEL} || part == ${P_AMBER}) {
          // solar cells under cover glass: fine cell grid, bright panel seams
          float cells = stGrid(vLp, 3.2, 0.035);
          float seams = stGrid(vLp, 0.42, 0.03);
          vec3 cell = part == ${P_PANEL} ? vec3(0.012, 0.022, 0.075) : vec3(0.34, 0.2, 0.05);
          cell *= 0.85 + 0.3 * stHash13(floor(vLp * 3.2));
          alb = mix(cell, part == ${P_PANEL} ? vec3(0.32, 0.34, 0.38) : vec3(0.62, 0.5, 0.3), max(cells * 0.35, seams));
          specK = 2.2; shin = 420.0; reflK = 0.42;
        } else if (part == ${P_SILVER}) {
          float n = stNoise(vLp.xy * 5.0 + vLp.z * 3.0) - 0.5;
          float n2 = stNoise(vLp.zy * 13.0 + vLp.x * 7.0) - 0.5;
          N = normalize(N + vec3(n + n2 * 0.5, -n, n2) * 0.55);
          alb = vec3(0.05);
          metal = vec3(0.78, 0.79, 0.82);
          specK = 1.0; shin = 30.0; reflK = 0.6;
        } else if (part == ${P_RAD}) {
          // optical solar reflector tiles: white with mirror seams
          float g = stGrid(vLp, 2.0, 0.04);
          alb = mix(vec3(0.82), vec3(0.4), g);
          specK = 0.6; shin = 90.0; reflK = 0.22;
        } else if (part == ${P_DISH}) {
          alb = vCol;
          specK = 0.25; shin = 18.0; reflK = 0.05;
        } else if (part == ${P_TRUSS}) {
          alb = vCol * 0.6;
          metal = vCol * 0.7;
          specK = 0.9; shin = 70.0; reflK = 0.3;
        } else if (part == ${P_RCS}) {
          // reaction-control quads: short bright puffs now and then
          float h = stHash13(floor(vLp * 0.5 + 3.0));
          float fire = step(0.985, fract(uTime * 0.37 + h * 7.0));
          alb = vec3(0.05);
          em = vec3(0.75, 0.85, 1.0) * fire * 6.0;
          specK = 0.6; shin = 60.0;
        } else if (part == ${P_WINDOW}) {
          vec3 q = floor(vLp * vec3(0.5, 0.7, 0.5));
          float h = stHash13(q);
          alb = vec3(0.02);
          em = mix(vec3(1.0, 0.72, 0.42), vec3(0.55, 0.82, 1.0), step(0.6, h)) * step(0.3, h) * 1.6;
          specK = 0.8; shin = 120.0; reflK = 0.3;
        } else if (part == ${P_ENGINE}) {
          alb = vec3(0.02);
          em = vec3(0.45, 0.75, 1.0) * (2.2 + 0.4 * sin(uTime * 23.0 + vLp.x));
        } else if (part == ${P_LIGHT}) {
          float h = stHash13(floor(vLp * 0.25));
          float blink = step(0.82, fract(uTime * 0.75 + h));
          em = vCol * (0.4 + 9.0 * blink);
          alb = vec3(0.05);
        } else if (part == ${P_FOIL}) {
          // crinkled gold multi-layer insulation
          float n = stNoise(vLp.xy * 4.0 + vLp.z * 2.5) - 0.5;
          float n2 = stNoise(vLp.zx * 11.0 + vLp.y * 6.0) - 0.5;
          N = normalize(N + vec3(n + n2 * 0.6, -n + n2 * 0.4, n * 0.5 - n2) * 0.6);
          alb = vec3(0.06, 0.04, 0.01);
          metal = vec3(0.85, 0.58, 0.18);
          specK = 1.0; shin = 26.0; reflK = 0.55;
        } else if (part == ${P_PLATE}) {
          // hull plating: panel lines at two scales, per-plate tone
          alb *= 1.0 - 0.45 * stGrid(vLp, 0.2, 0.025) - 0.2 * stGrid(vLp, 0.8, 0.03);
          alb *= 0.88 + 0.24 * stHash13(floor(vLp * vec3(0.2, 0.33, 0.12)));
          specK = 0.45; shin = 60.0; reflK = 0.12;
        } else if (part == ${P_DARK}) {
          specK = 0.2; shin = 20.0;
        }
        float spK = smoothstep(900.0, 2000.0, vWp.y);
        vec3 sunC = mix(vec3(1.0, 0.78, 0.56) * 1.3, vec3(1.0, 0.95, 0.9) * 1.6, spK);
        float ndl = max(dot(N, L), 0.0);
        // In orbit: no sky fill at all - hard black shadows, only blue earthshine from below.
        vec3 amb = mix(mix(vec3(0.36, 0.3, 0.23), vec3(0.55, 0.64, 0.85), 0.5 + 0.5 * N.y) * 0.5,
                       vec3(0.07, 0.1, 0.16) * max(0.0, 0.25 - 0.75 * N.y) + vec3(0.004), spK);
        vec3 H = normalize(L + V);
        vec3 spec = sunC * pow(max(dot(N, H), 0.0), shin) * specK * step(0.0, dot(N, L));
        vec3 col = alb * (sunC * ndl + amb);
        float fr = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
        vec3 env = stSky(reflect(-V, N), 1.0, vWp.y);
        if (metal.r + metal.g + metal.b > 0.0) {
          col += metal * (spec * 1.6 + sunC * ndl * 0.18 + env * reflK + amb * 0.5);
        } else {
          col += spec;
          col += env * (reflK + fr * 0.5) * (0.4 + 0.6 * reflK);
        }
        col += em;
        col = stFog(col, vWp);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    fog: false,
  });
}

// ---------------------------------------------------------------- designs
/** Parabolic dish of radius R and depth, opening toward +Y. */
function dishGeo(R: number, depth: number, seg = 24): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const r = (R * i) / 8;
    pts.push(new THREE.Vector2(Math.max(r, 0.001), depth * (r / R) ** 2));
  }
  return new THREE.LatheGeometry(pts, seg);
}

/**
 * Satellite buses (aDesign): +Z = flight direction, +Y = away from the planet.
 * 0 "Relay" comms sat, 1 "Survey" imaging sat, 2 power truss segment,
 * 3 spent upper stage (tumbling debris).
 */
function satBusGeometry(): THREE.BufferGeometry {
  const b = new Builder();
  // 0: Relay - gold box bus, OSR radiators, two big offset reflectors, feed horns
  b.design = 0;
  b.box(3.0, 3.4, 3.0, C_GOLD, P_FOIL, 0, 0, 0);
  for (const s of [-1, 1]) b.box(0.08, 3.2, 2.8, C_WHITE, P_RAD, s * 1.54, 0, 0);
  b.box(3.05, 0.1, 3.05, C_SILV, P_SILVER, 0, 1.74, 0);
  b.add(new THREE.CylinderGeometry(0.22, 0.5, 0.8, 14, 1, true), C_GREY, P_TRUSS, 0, 2.15, 0);
  b.add(new THREE.CylinderGeometry(0.035, 0.035, 2.2, 5), C_GREY, P_TRUSS, 0.9, 2.8, 0.9);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    b.add(new THREE.ConeGeometry(0.22, 0.6, 10, 1, true), C_PAINT, P_DISH, Math.cos(a) * 0.55, -2.0, Math.sin(a) * 0.55, Math.PI, 0, 0);
  }
  for (const s of [-1, 1]) {
    b.box(0.12, 0.12, 1.5, C_GREY, P_TRUSS, 0, -1.1, s * 2.2);
    b.add(dishGeo(1.75, 0.5), C_PAINT, P_DISH, 0, -1.35, s * 3.25, s > 0 ? -2.5 : 2.5, 0, 0);
  }
  for (const [x, z] of [[1.4, 1.4], [-1.4, 1.4], [1.4, -1.4], [-1.4, -1.4]]) b.box(0.18, 0.18, 0.18, C_DARK, P_RCS, x, 1.6, z);
  b.add(new THREE.SphereGeometry(0.1, 6, 4), C_RED, P_LIGHT, 0, 3.95, 0);

  // 1: Survey - silver hex bus, nadir telescope with a black aperture, star trackers
  b.design = 1;
  b.add(new THREE.CylinderGeometry(1.45, 1.45, 4.4, 6, 1), C_SILV, P_SILVER, 0, 0, 0, Math.PI / 2, 0, 0);
  b.box(2.4, 0.5, 4.2, C_GOLD, P_FOIL, 0, -1.25, 0);
  b.add(new THREE.CylinderGeometry(0.9, 0.9, 2.0, 22, 1, true), C_WHITE, P_RAD, 0, -2.4, 1.0);
  b.add(new THREE.CircleGeometry(0.88, 22), C_DARK, P_DARK, 0, -3.1, 1.0, Math.PI / 2, 0, 0);
  b.add(new THREE.TorusGeometry(0.9, 0.06, 6, 22), C_GREY, P_TRUSS, 0, -3.4, 1.0, Math.PI / 2, 0, 0);
  for (const s of [-1, 1]) {
    b.box(0.35, 0.35, 0.4, C_DARK, P_TRUSS, s * 0.7, 1.35, -1.6);
    b.add(new THREE.ConeGeometry(0.22, 0.5, 10, 1, true), C_DARK, P_DARK, s * 0.7, 1.7, -1.6);
  }
  b.add(new THREE.CylinderGeometry(0.04, 0.04, 3.2, 5), C_GREY, P_TRUSS, -1.4, 0.9, -1.2, 0, 0, Math.PI / 3);
  b.add(dishGeo(0.55, 0.15, 16), C_PAINT, P_DISH, -2.8, 1.7, -1.2, 0, 0, Math.PI / 3);
  for (const [x, z] of [[1.0, 2.1], [-1.0, 2.1], [1.0, -2.1], [-1.0, -2.1]]) b.box(0.16, 0.16, 0.16, C_DARK, P_RCS, x, 0.9, z);

  // 2: power truss segment - lattice, pressurised module, radiators
  b.design = 2;
  const L = 44, bay = 2.75, hw = 1.2;
  for (const y of [-hw, hw]) for (const z of [-hw, hw]) b.box(L, 0.16, 0.16, C_SILV, P_TRUSS, 0, y, z);
  const diag = Math.hypot(bay, hw * 2);
  const ang = Math.atan2(hw * 2, bay);
  for (let i = 0; i <= L / bay; i++) {
    const x = -L / 2 + i * bay;
    for (const s of [-1, 1]) {
      b.box(0.1, hw * 2, 0.1, C_SILV, P_TRUSS, x, 0, s * hw);
      b.box(0.1, 0.1, hw * 2, C_SILV, P_TRUSS, x, s * hw, 0);
    }
    if (i < L / bay) {
      const cx = x + bay / 2;
      const flip = i % 2 ? 1 : -1;
      for (const s of [-1, 1]) {
        b.box(diag, 0.08, 0.08, C_SILV, P_TRUSS, cx, 0, s * hw, 0, 0, ang * flip);
        b.box(diag, 0.08, 0.08, C_SILV, P_TRUSS, cx, s * hw, 0, 0, ang * flip, 0);
      }
    }
  }
  b.add(new THREE.CylinderGeometry(2.1, 2.1, 11, 20, 1), C_PAINT, P_PLATE, 0, -3.6, 0, Math.PI / 2, 0, 0);
  for (const s of [-1, 1]) {
    b.add(new THREE.CylinderGeometry(s > 0 ? 0.9 : 2.1, s > 0 ? 2.1 : 0.9, 1.4, 20, 1), C_PAINT, P_PLATE, 0, -3.6, s * 6.2, Math.PI / 2, 0, 0);
    b.add(new THREE.TorusGeometry(0.85, 0.12, 6, 18), C_GREY, P_TRUSS, 0, -3.6, s * 6.95);
    b.box(0.6, 0.6, 1.2, C_DARK, P_RCS, s * 1.9, -3.6, 4.4);
    // radiator wings hang edge-on below the truss
    for (let k = 0; k < 3; k++) b.box(0.08, 3.0, 7.5, C_WHITE, P_RAD, s * (7 + k * 0.4), -3.2 - k * 3.2, 0);
    b.box(0.2, 10, 0.2, C_SILV, P_TRUSS, s * 7.4, -6.2, 0);
  }
  b.add(new THREE.SphereGeometry(0.25, 6, 4), C_WLIGHT, P_LIGHT, 0, 1.4, 0);

  // 3: spent upper stage
  b.design = 3;
  b.add(new THREE.CylinderGeometry(1.6, 1.6, 8, 20, 1), C_PAINT, P_PLATE, 0, 0, 0, Math.PI / 2, 0, 0);
  b.add(new THREE.CylinderGeometry(1.62, 1.62, 1.6, 20, 1, true), lin(0.55, 0.26, 0.07), P_HULL, 0, 0, -2.6, Math.PI / 2, 0, 0);
  b.add(new THREE.CylinderGeometry(1.0, 1.6, 1.2, 20, 1), C_GOLD, P_FOIL, 0, 0, 4.6, Math.PI / 2, 0, 0);
  b.add(new THREE.CylinderGeometry(0.35, 1.05, 1.9, 18, 1, true), C_DARK, P_TRUSS, 0, 0, -4.9, -Math.PI / 2, 0, 0);
  return b.build();
}

/** Solar arrays (aDesign, rotated about local X to track the sun). Normal = local Z. */
function satArrayGeometry(): THREE.BufferGeometry {
  const b = new Builder();
  b.design = 0;
  for (const s of [-1, 1]) {
    b.box(2.6, 0.1, 0.1, C_SILV, P_TRUSS, s * 2.85, 0, 0);
    for (let k = 0; k < 4; k++) {
      b.box(2.3, 3.4, 0.05, C_DARK, P_PANEL, s * (5.35 + k * 2.42), 0, 0);
      b.box(0.08, 3.4, 0.08, C_SILV, P_TRUSS, s * (4.15 + k * 2.42), 0, 0);
    }
  }
  b.design = 1;
  b.box(1.6, 0.1, 0.1, C_SILV, P_TRUSS, 2.2, 0, 0);
  for (let k = 0; k < 3; k++) b.box(2.6, 3.0, 0.05, C_DARK, P_PANEL, 4.4 + k * 2.7, 0, 0);
  b.design = 2;
  for (const s of [-1, 1]) {
    for (const x of [25.5, 32.5]) {
      b.box(0.25, 34, 0.25, C_SILV, P_TRUSS, s * x, 0, 0);
      for (const y of [-1, 1]) b.box(4.6, 15.5, 0.04, C_AMBER, P_AMBER, s * x, y * 9.0, 0);
    }
    b.box(10, 0.3, 0.3, C_SILV, P_TRUSS, s * 27, 0, 0);
  }
  return b.build();
}

interface ShipDesign {
  engines: { x: number; y: number; z: number; s: number }[];
}

/** Three original ship designs in one geometry (aDesign = 0, 1, 2). +Z forward. */
function shipGeometry(): { geo: THREE.BufferGeometry; designs: ShipDesign[] } {
  const b = new Builder();
  const hullA = lin(0.55, 0.57, 0.6);
  const accent = lin(0.42, 0.06, 0.03);
  const designs: ShipDesign[] = [];

  // 0: "Lance" heavy cruiser (~240 m): tapered spine, dorsal citadel, twin engine pods.
  b.design = 0;
  b.taper(34, 18, 22, 11, 150, hullA, P_PLATE, 0, 0, -80);
  b.taper(22, 11, 2, 2, 62, hullA, P_PLATE, 0, 0, 70, -2);
  b.taper(16, 12, 10, 8, 70, C_GREY, P_PLATE, 0, 12, -60);
  b.box(18, 8, 14, C_GREY, P_PLATE, 0, 21, -18);
  b.box(18.6, 2.2, 14.6, C_DARK, P_WINDOW, 0, 22, -18);
  b.box(2, 20, 34, hullA, P_PLATE, 0, 25, -55);
  b.box(2, 12, 26, hullA, P_PLATE, 0, -13, -60);
  for (const s of [-1, 1]) {
    b.cylZ(7.5, 6.5, 74, 12, hullA, P_PLATE, s * 25, -2, -98);
    b.box(16, 4, 30, C_GREY, P_PLATE, s * 16, -2, -50);
    b.cylZ(6.2, 6.6, 4, 12, C_DARK, P_ENGINE, s * 25, -2, -101);
    b.box(0.6, 1.4, 96, C_DARK, P_WINDOW, s * 15.4, 3, -10);
    b.box(0.6, 3, 120, accent, P_HULL, s * 15.5, -3.5, -40);
    b.add(new THREE.SphereGeometry(0.9, 6, 4), s > 0 ? C_GREEN : C_RED, P_LIGHT, s * 25, 6, -26);
  }
  for (const x of [-10, 0, 10]) b.cylZ(5.4, 5.8, 4, 12, C_DARK, P_ENGINE, x, 0, -84);
  for (const [x, y, z] of [[-11, 5, 118], [11, 5, 118], [-15, 8, -70], [15, 8, -70], [-15, -8, -70], [15, -8, -70]]) b.box(1.6, 1.6, 1.6, C_DARK, P_RCS, x, y, z);
  b.add(new THREE.SphereGeometry(0.9, 6, 4), C_WLIGHT, P_LIGHT, 0, 0, 132);
  b.add(new THREE.SphereGeometry(0.9, 6, 4), C_RED, P_LIGHT, 0, 35.5, -55);
  for (let i = 0; i < 26; i++) {
    const z = -70 + ((i * 37) % 130);
    const x = ((i * 53) % 20) - 10;
    b.box(2 + (i % 3) * 2, 1.2 + (i % 2), 3 + (i % 4) * 2, C_GREY, P_DARK, x, 9 + (i % 2) * 0.5, z);
  }
  designs.push({ engines: [
    { x: -25, y: -2, z: -104, s: 22 }, { x: 25, y: -2, z: -104, s: 22 },
    { x: -10, y: 0, z: -87, s: 15 }, { x: 0, y: 0, z: -87, s: 15 }, { x: 10, y: 0, z: -87, s: 15 },
  ] });

  // 1: "Hauler" freighter (~200 m): spine with container rings, command module, engine block.
  b.design = 1;
  b.box(7, 7, 175, C_GREY, P_PLATE, 0, 0, 0);
  b.taper(24, 15, 12, 8, 32, lin(0.6, 0.58, 0.52), P_PLATE, 0, 0, 87);
  b.box(18, 3, 12, C_DARK, P_WINDOW, 0, 3, 100);
  b.box(28, 22, 26, lin(0.35, 0.35, 0.37), P_PLATE, 0, 0, -98);
  const cargo = [lin(0.6, 0.22, 0.04), lin(0.05, 0.3, 0.32), lin(0.5, 0.5, 0.48), lin(0.45, 0.06, 0.04), lin(0.55, 0.45, 0.1)];
  for (let r = 0; r < 5; r++) {
    const z = -62 + r * 31;
    for (let q = 0; q < 4; q++) {
      const sx = q % 2 ? 1 : -1;
      const sy = q < 2 ? 1 : -1;
      b.box(12, 12, 26, cargo[(r * 3 + q) % cargo.length], P_PLATE, sx * 10, sy * 10, z);
    }
  }
  for (const s of [-1, 1]) {
    b.box(44, 0.5, 20, C_DARK, P_PANEL, s * 36, 13, -95);
    b.add(new THREE.SphereGeometry(0.8, 6, 4), s > 0 ? C_GREEN : C_RED, P_LIGHT, s * 14, 0, -85);
  }
  for (const x of [-7, 7]) for (const y of [-6, 6]) b.cylZ(4.6, 5.0, 4, 10, C_DARK, P_ENGINE, x, y, -115);
  for (const [x, y, z] of [[-12, 7, 96], [12, 7, 96], [-14, 11, -100], [14, 11, -100], [-14, -11, -100], [14, -11, -100]]) b.box(1.2, 1.2, 1.2, C_DARK, P_RCS, x, y, z);
  b.add(new THREE.SphereGeometry(0.8, 6, 4), C_WLIGHT, P_LIGHT, 0, 4, 119);
  designs.push({ engines: [
    { x: -7, y: -6, z: -118, s: 13 }, { x: 7, y: -6, z: -118, s: 13 }, { x: -7, y: 6, z: -118, s: 13 }, { x: 7, y: 6, z: -118, s: 13 },
  ] });

  // 2: "Arrow" corvette (~120 m): delta wing, canopy, twin fins.
  b.design = 2;
  const shape = new THREE.Shape();
  shape.moveTo(0, 62);
  shape.lineTo(-36, -48);
  shape.lineTo(-12, -40);
  shape.lineTo(0, -52);
  shape.lineTo(12, -40);
  shape.lineTo(36, -48);
  shape.closePath();
  const ex = new THREE.ExtrudeGeometry(shape, { depth: 7, bevelEnabled: false });
  ex.translate(0, 0, -3.5);
  b.add(ex, lin(0.32, 0.34, 0.38), P_PLATE, 0, 0, 0, Math.PI / 2, 0, 0);
  b.taper(14, 7, 3, 3, 40, C_DARK, P_WINDOW, 0, 4.5, 2, -1.5);
  b.taper(18, 8, 14, 6, 50, lin(0.45, 0.46, 0.5), P_PLATE, 0, 3, -48);
  for (const s of [-1, 1]) {
    b.add(new THREE.BoxGeometry(1.5, 16, 18), accent, P_HULL, s * 9, 12, -40, 0, 0, s * -0.25);
    b.add(new THREE.SphereGeometry(0.8, 6, 4), s > 0 ? C_GREEN : C_RED, P_LIGHT, s * 36, 0, -48);
  }
  for (const x of [-5, 5]) b.cylZ(3.6, 4.0, 4, 10, C_DARK, P_ENGINE, x, 3, -51);
  for (const [x, y, z] of [[-3, 1, 50], [3, 1, 50], [-30, 1, -44], [30, 1, -44]]) b.box(1, 1, 1, C_DARK, P_RCS, x, y, z);
  designs.push({ engines: [{ x: -5, y: 3, z: -53, s: 11 }, { x: 5, y: 3, z: -53, s: 11 }] });
  return { geo: b.build(), designs };
}

/** Station extras in world space (static), plus the habitat ring (local, rotating). */
function stationGeometry(): { extras: THREE.BufferGeometry; ring: THREE.BufferGeometry } {
  const S = STATION;
  const b = new Builder();
  const hub = { x: S.x, z: S.z, top: S.y + 32 };
  // Antenna mast on the hub roof with crossbars, dishes and a beacon.
  b.box(0.9, 62, 0.9, C_GREY, P_DARK, hub.x, hub.top + 31, hub.z);
  for (const y of [14, 30, 46]) {
    b.box(9 - y * 0.08, 0.35, 0.35, C_GREY, P_DARK, hub.x, hub.top + y, hub.z);
    b.box(0.35, 0.35, 9 - y * 0.08, C_GREY, P_DARK, hub.x, hub.top + y, hub.z);
  }
  b.add(new THREE.ConeGeometry(3.2, 1.2, 18), C_WHITE, P_HULL, hub.x + 3.5, hub.top + 38, hub.z, 0, 0, Math.PI / 2 + 0.4);
  b.add(new THREE.ConeGeometry(2.2, 0.9, 16), C_WHITE, P_HULL, hub.x - 3, hub.top + 52, hub.z + 1, 0.3, 0, -Math.PI / 2);
  b.add(new THREE.SphereGeometry(0.9, 8, 6), C_RED, P_LIGHT, hub.x, hub.top + 62.6, hub.z);
  // Keel under the deck: tapering spire with rings and lights.
  b.add(new THREE.CylinderGeometry(9, 2.5, 70, 12, 1), C_GREY, P_PLATE, S.x, S.y - 3 - 35, S.z);
  for (const y of [12, 30, 48]) b.add(new THREE.TorusGeometry(9.5 - y * 0.1, 0.9, 6, 20), C_DARK, P_DARK, S.x, S.y - 3 - y, S.z, Math.PI / 2, 0, 0);
  b.add(new THREE.SphereGeometry(1.2, 8, 6), C_WLIGHT, P_LIGHT, S.x, S.y - 74, S.z);
  // Solar wings well outside the walkable area, 22 m under the deck.
  for (const s of [-1, 1]) {
    const y = S.y - 24;
    b.box(150, 2, 2, C_GREY, P_DARK, S.x + s * 225, y, S.z);
    b.box(3, 21, 3, C_GREY, P_DARK, S.x + s * 155, y + 10.5, S.z);
    for (let k = 0; k < 4; k++) {
      const cx = S.x + s * (172 + k * 36);
      b.box(32, 0.4, 26, C_DARK, P_PANEL, cx, y, S.z + 15.5);
      b.box(32, 0.4, 26, C_DARK, P_PANEL, cx, y, S.z - 15.5);
    }
    b.add(new THREE.SphereGeometry(0.8, 6, 4), s > 0 ? C_GREEN : C_RED, P_LIGHT, S.x + s * 301, y, S.z);
  }
  // Beacons under the deck edges and platform corners (below the walkable top).
  const pts: [number, number][] = [
    [40, 40], [-40, 40], [40, -40], [-40, -40], [140, 15], [140, -15], [-140, 15], [-140, -15], [15, -140], [-15, -140],
  ];
  for (const [x, z] of pts) b.add(new THREE.SphereGeometry(0.6, 6, 4), C_WLIGHT, P_LIGHT, S.x + x, S.y - 3.6, S.z + z);
  // Docked starship (hull box x +-20, y S.y-2..S.y+14, z S.z+110..S.z+200): nose, engines, fins.
  const hz0 = S.z + 110;
  const hz1 = S.z + 200;
  const hy = S.y + 6;
  b.taper(40, 16, 6, 4, 48, lin(0.58, 0.59, 0.61), P_PLATE, S.x, hy, hz1, -3);
  b.taper(30, 5, 4, 2, 40, lin(0.42, 0.06, 0.03), P_HULL, S.x, hy - 6, hz1 + 0.5, -1);
  b.box(10, 3.2, 10, C_DARK, P_WINDOW, S.x, S.y + 13, hz1 + 4);
  for (const s of [-1, 1]) {
    b.cylZ(6.2, 5.0, 14, 14, C_GREY, P_PLATE, S.x + s * 13, hy, hz0 - 14);
    b.cylZ(4.6, 4.6, 0.6, 14, C_DARK, P_ENGINE, S.x + s * 13, hy, hz0 - 14.4);
    // Swept fins angled down/out from the hull sides.
    b.add(new THREE.BoxGeometry(22, 0.8, 34), lin(0.5, 0.51, 0.53), P_PLATE, S.x + s * 30, S.y - 2, hz0 + 40, 0, 0, s * 0.45);
    b.add(new THREE.SphereGeometry(0.7, 6, 4), s > 0 ? C_GREEN : C_RED, P_LIGHT, S.x + s * 40, S.y - 6.6, hz0 + 40);
    // Side greebles (protrude <1 m from the vertical hull sides).
    for (let i = 0; i < 9; i++) {
      const z = hz0 + 8 + i * 9.5;
      const yy = S.y + 1 + ((i * 7) % 5);
      b.box(0.8, 1.2 + (i % 3), 3 + (i % 2) * 3, C_GREY, P_DARK, S.x + s * 20.4, yy, z);
    }
    b.box(0.5, 0.5, 70, C_DARK, P_DARK, S.x + s * 20.25, S.y + 4, hz0 + 45);
  }
  const extras = b.build();

  const r = new Builder();
  const R = 58;
  r.add(new THREE.TorusGeometry(R, 3.2, 10, 72), lin(0.5, 0.51, 0.53), P_PLATE, 0, 0, 0, Math.PI / 2, 0, 0);
  r.add(new THREE.TorusGeometry(R, 3.35, 4, 72, Math.PI * 2), C_DARK, P_WINDOW, 0, 0, 0, Math.PI / 2, 0, 0);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    r.add(new THREE.BoxGeometry(R - 3, 1.2, 1.2), C_GREY, P_DARK, Math.cos(a) * (R / 2 + 1), 0, Math.sin(a) * (R / 2 + 1), 0, -a, 0);
    r.add(new THREE.SphereGeometry(0.7, 6, 4), C_WLIGHT, P_LIGHT, Math.cos(a + 0.5) * R, 3.6, Math.sin(a + 0.5) * R);
  }
  r.add(new THREE.CylinderGeometry(3.5, 3.5, 5, 16), C_GREY, P_PLATE, 0, 0, 0);
  return { extras, ring: r.build() };
}

// ---------------------------------------------------------------- orbits
interface Orbit {
  cx: number;
  cy: number;
  cz: number;
  r: number;
  inc: number;
  node: number;
  w: number;
  ph: number;
  s: number;
  design: number;
  /** spent stages tumble: spin axis and rate */
  tx: number;
  ty: number;
  tz: number;
  tw: number;
}
interface ShipPath {
  design: number;
  cx: number;
  cz: number;
  a: number;
  b: number;
  y: number;
  w: number;
  ph: number;
}

export class SpaceScenery {
  readonly objects: THREE.Object3D[] = [];
  private readonly sats: THREE.InstancedMesh;
  private readonly arrays: THREE.InstancedMesh;
  private readonly ships: THREE.InstancedMesh;
  private readonly ring: THREE.Mesh;
  private readonly orbits: Orbit[] = [];
  private readonly paths: ShipPath[] = [];
  private readonly designs: ShipDesign[];
  private readonly fx: Fx;
  private readonly sun: THREE.Vector3;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly x = new THREE.Vector3();
  private readonly y = new THREE.Vector3();
  private readonly z = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly e = new THREE.Vector3();
  private readonly zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(atmo: AtmoUniforms, fx: Fx, quality: Quality, city: CityLayout) {
    void quality;
    void city;
    this.fx = fx;
    this.sun = atmo.uSunDir.value;
    const mat = spaceMaterial(atmo, false);
    const shipMat = spaceMaterial(atmo, true);
    const satMat = spaceMaterial(atmo, true, true);

    // Satellites: 4 close to the station, 8 on wider inclined orbits.
    // Designs: 0 relay, 1 survey, 2 power truss, 3 spent stage.
    const N = 12;
    const satDesigns = [2, 0, 1, 3, 0, 1, 0, 3, 1, 2, 0, 1];
    const busGeo = satBusGeometry();
    const arrGeo = satArrayGeometry();
    const iDes = new Float32Array(satDesigns);
    busGeo.setAttribute("iDesign", new THREE.InstancedBufferAttribute(iDes, 1));
    arrGeo.setAttribute("iDesign", new THREE.InstancedBufferAttribute(iDes.slice(), 1));
    this.sats = new THREE.InstancedMesh(busGeo, satMat, N);
    this.sats.name = "Satellites";
    this.arrays = new THREE.InstancedMesh(arrGeo, satMat, N);
    this.arrays.name = "SolarArrays";
    this.arrays.frustumCulled = false;
    this.arrays.matrixAutoUpdate = false;
    for (let i = 0; i < N; i++) {
      const h = (k: number) => {
        const t = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453;
        return t - Math.floor(t);
      };
      const near = i < 4;
      const r = near ? 250 + i * 55 : 900 + h(1) * 1900;
      const inc = near ? (h(2) - 0.5) * 0.12 : Math.min(Math.asin(Math.min(1, 850 / r)), 0.25 + h(2) * 0.45);
      const speed = near ? 9 + h(3) * 6 : 16 + h(3) * 22;
      this.orbits.push({
        cx: near ? STATION.x : (h(4) - 0.5) * 800,
        cy: near ? STATION.y + 85 + h(5) * 70 : 2750 + h(5) * 200,
        cz: near ? STATION.z : (h(6) - 0.5) * 800,
        r,
        inc,
        node: h(7) * Math.PI * 2,
        w: (speed / r) * (h(8) < 0.5 ? 1 : -1),
        ph: h(9) * Math.PI * 2,
        // near ones at true size; far ones a little larger so they read from the station
        s: (near ? 1 : 1.8 + h(10) * 0.8) * (satDesigns[i] === 2 ? 1 : 1.25),
        design: satDesigns[i],
        tx: h(11) - 0.5,
        ty: h(12) - 0.5,
        tz: h(13) - 0.5,
        tw: 0.04 + h(14) * 0.08,
      });
    }
    this.sats.frustumCulled = false;
    this.sats.matrixAutoUpdate = false;

    // Starships.
    const { geo, designs } = shipGeometry();
    this.designs = designs;
    this.paths.push(
      { design: 0, cx: 0, cz: 0, a: 5200, b: 3900, y: 3450, w: 55 / 4500, ph: 0.4 },
      { design: 1, cx: STATION.x, cz: STATION.z, a: 640, b: 520, y: STATION.y + 250, w: 20 / 580, ph: 2.0 },
      { design: 2, cx: 800, cz: -600, a: 2700, b: 2000, y: 2950, w: -70 / 2350, ph: 4.1 },
      { design: 1, cx: -1500, cz: 1200, a: 4600, b: 3100, y: 3850, w: -38 / 3800, ph: 1.2 },
      { design: 2, cx: 0, cz: 0, a: 1900, b: 1650, y: 3150, w: 62 / 1780, ph: 5.3 },
    );
    const iDesign = new Float32Array(this.paths.length);
    this.paths.forEach((p, i) => (iDesign[i] = p.design));
    geo.setAttribute("iDesign", new THREE.InstancedBufferAttribute(iDesign, 1));
    this.ships = new THREE.InstancedMesh(geo, shipMat, this.paths.length);
    this.ships.name = "Starships";
    this.ships.frustumCulled = false;
    this.ships.matrixAutoUpdate = false;

    // Station extras.
    const st = stationGeometry();
    const extras = new THREE.Mesh(st.extras, mat);
    extras.name = "StationExtras";
    extras.castShadow = true;
    extras.matrixAutoUpdate = false;
    extras.updateMatrix();
    this.ring = new THREE.Mesh(st.ring, mat);
    this.ring.name = "StationRing";
    this.ring.castShadow = true;
    this.ring.matrixAutoUpdate = false;
    this.objects.push(this.sats, this.arrays, this.ships, extras, this.ring);
    this.update(0);
  }

  update(time: number): void {
    const m = this.m;
    // Satellites: the bus flies nose-forward with its belly to the planet;
    // the solar arrays turn on their booms to face the sun. Spent stages tumble.
    const zero = this.zero;
    for (let i = 0; i < this.orbits.length; i++) {
      const o = this.orbits[i];
      const th = o.ph + o.w * time;
      const cn = Math.cos(o.node), sn = Math.sin(o.node), ci = Math.cos(o.inc), si = Math.sin(o.inc);
      const ct = Math.cos(th), stt = Math.sin(th);
      // u = (cn, 0, sn), v = (-sn ci, si, cn ci)
      this.p.set(o.cx + o.r * (ct * cn - stt * sn * ci), o.cy + o.r * stt * si, o.cz + o.r * (ct * sn + stt * cn * ci));
      this.v.set(-stt * cn - ct * sn * ci, ct * si, -stt * sn + ct * cn * ci).multiplyScalar(Math.sign(o.w));
      this.s.setScalar(o.s);
      if (o.design === 3) {
        this.e.set(o.tx, o.ty, o.tz).normalize();
        this.q.setFromAxisAngle(this.e, o.ph + time * o.tw);
        m.compose(this.p, this.q, this.s);
        this.sats.setMatrixAt(i, m);
        this.arrays.setMatrixAt(i, zero);
        continue;
      }
      this.z.copy(this.v).normalize();
      this.y.set(0, 1, 0).addScaledVector(this.z, -this.z.y).normalize();
      this.x.crossVectors(this.y, this.z);
      m.makeBasis(this.x, this.y, this.z).scale(this.s).setPosition(this.p);
      this.sats.setMatrixAt(i, m);
      // array: same boom axis (x), face normal = the sun direction minus its x part
      this.z.copy(this.sun).addScaledVector(this.x, -this.sun.dot(this.x));
      if (this.z.lengthSq() < 1e-4) this.z.copy(this.y);
      this.z.normalize();
      this.y.crossVectors(this.z, this.x);
      m.makeBasis(this.x, this.y, this.z).scale(this.s).setPosition(this.p);
      this.arrays.setMatrixAt(i, m);
    }
    this.sats.instanceMatrix.needsUpdate = true;
    this.arrays.instanceMatrix.needsUpdate = true;

    // Starships on slow ellipses, banking gently into the turn.
    let glow = 0;
    for (let i = 0; i < this.paths.length; i++) {
      const sp = this.paths[i];
      const th = sp.ph + sp.w * time;
      const c = Math.cos(th), s = Math.sin(th);
      this.p.set(sp.cx + sp.a * c, sp.y + 60 * Math.sin(th * 2.0 + i), sp.cz + sp.b * s);
      const dir = Math.sign(sp.w);
      this.z.set(-sp.a * s * dir, 0, sp.b * c * dir).normalize();
      this.e.set(0, 1, 0);
      const bank = 0.12 * dir;
      this.x.crossVectors(this.e, this.z).normalize();
      this.y.crossVectors(this.z, this.x);
      this.y.multiplyScalar(Math.cos(bank)).addScaledVector(this.x, Math.sin(bank)).normalize();
      this.x.crossVectors(this.y, this.z);
      m.makeBasis(this.x, this.y, this.z);
      m.setPosition(this.p);
      this.ships.setMatrixAt(i, m);
      for (const en of this.designs[sp.design].engines) {
        this.e.set(en.x, en.y, en.z).applyMatrix4(m);
        this.fx.setGlow(glow++, this.e.x, this.e.y, this.e.z, en.s, false);
      }
    }
    this.ships.instanceMatrix.needsUpdate = true;

    // Habitat ring above the hub (y > 2440), spinning slowly.
    this.q.setFromAxisAngle(this.e.set(0, 1, 0), time * 0.06);
    this.ring.matrix.compose(this.p.set(STATION.x, STATION.y + 62, STATION.z), this.q, this.s.setScalar(1));
    this.ring.matrixWorldNeedsUpdate = true;
  }
}
