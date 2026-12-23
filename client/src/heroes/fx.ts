// Per-hero animated extras (non-skinned meshes parented to bones). Geometry is
// cached module-wide; every instance gets its own (cheap) material so fades,
// cloaking and flicker stay per hero.

import * as THREE from "three";
import type { MoveMode } from "@st/shared";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { FxKind } from "./designs";

export interface FxCtx {
  t: number;
  dt: number;
  /** 0..1 flight amount (0 = hover / not flying, 1 = full-speed flight). */
  fly: number;
  flying: boolean;
  speed: number;
  vy: number;
  mode: MoveMode;
  /** 0..1 cast gesture envelope. */
  cast: number;
  visible: boolean;
  /** 0..1 flight boost (jets lengthen, white-hot cores, shock diamonds). */
  boost: number;
  /** Current bank angle (radians, + = banking right). */
  bank: number;
}

export interface JetMount {
  bone: string;
  /** Bone-local nozzle position (plume points along the mount's local -Y). */
  p: readonly [number, number, number];
  /** Nozzle orientation (Euler XYZ) in bone space. */
  r?: readonly [number, number, number];
  /** Plume width / length multipliers. */
  w?: number;
  len?: number;
  /** Brightness multiplier. */
  hot?: number;
  /** Only lit while boosting (secondary booster bank). */
  boostOnly?: boolean;
}

export interface FxHost {
  bone(name: string): THREE.Bone;
  headScale: number;
  fistScale: number;
  glow: THREE.Color;
  accent: THREE.Color;
  chestBackZ: number;
  /** Register a per-instance material for fades (base opacity). */
  track(m: THREE.Material, base: number): void;
  /** Transform of a bone relative to the skinned-mesh holder (current pose). */
  boneMatrix(name: string, out: THREE.Matrix4): THREE.Matrix4;
  /** The skinned-mesh holder (nominal units). */
  holder: THREE.Object3D;
  /** Jet nozzles declared by the design. */
  jets: readonly JetMount[];
  /** Nominal hero height (top of head), for sizing body-wide effects. */
  top: number;
}

/** Receives one hot-air source: world position, world radius, strength 0..1. */
export type HeatSink = (x: number, y: number, z: number, r: number, k: number) => void;

export interface Fx {
  update(c: FxCtx): void;
  /** Hot exhaust for the screen-space heat-haze pass (world space). */
  heat?(sink: HeatSink): void;
}

const GEO = new Map<string, THREE.BufferGeometry>();
function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = GEO.get(key);
  if (!g) {
    g = make();
    g.computeBoundingSphere();
    GEO.set(key, g);
  }
  return g;
}

/** Non-indexed copy with a constant (or per-vertex) colour attribute. */
function paint(src: THREE.BufferGeometry, fn: (p: THREE.Vector3) => [number, number, number]): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src;
  if (g !== src) src.dispose();
  for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
  if (!g.getAttribute("normal")) g.computeVertexNormals();
  const pos = g.getAttribute("position");
  const col = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const c = fn(v);
    col[i * 3] = c[0];
    col[i * 3 + 1] = c[1];
    col[i * 3 + 2] = c[2];
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const m = mergeGeometries(list, false);
  for (const l of list) l.dispose();
  if (!m) throw new Error("fx merge failed");
  return m;
}

function addMat(host: FxHost, color: THREE.Color, k: number, opacity: number, side: THREE.Side = THREE.FrontSide): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({
    color: color.clone().multiplyScalar(k),
    vertexColors: true,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side,
  });
  host.track(m, opacity);
  return m;
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh {
  const o = new THREE.Mesh(g, m);
  o.castShadow = false;
  o.receiveShadow = false;
  o.renderOrder = 2;
  return o;
}

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

// ----------------------------------------------------------- thrusters / jets
// Every nozzle of a hero is one instance of a single InstancedMesh (one draw
// call). The plume is a unit-length lathe along -Y made of three parts: an
// outer sheath, a white-hot core and a train of shock diamonds (Mach discs)
// that only light up while boosting.
function lathePart(prof: Array<[number, number]>, part: number, seg: number): THREE.BufferGeometry {
  const pts = prof.map(([r, t]) => new THREE.Vector2(Math.max(0, r), -t));
  const g = new THREE.LatheGeometry(pts, seg).toNonIndexed();
  g.deleteAttribute("uv");
  g.computeVertexNormals();
  const pos = g.getAttribute("position");
  const n = pos.count;
  const aPart = new Float32Array(n).fill(part);
  const aT = new Float32Array(n);
  for (let i = 0; i < n; i++) aT[i] = THREE.MathUtils.clamp(-pos.getY(i), 0, 1);
  g.setAttribute("aPart", new THREE.BufferAttribute(aPart, 1));
  g.setAttribute("aT", new THREE.BufferAttribute(aT, 1));
  return g;
}

function plumeGeo(): THREE.BufferGeometry {
  return cached("plume", () => {
    const sheath: Array<[number, number]> = [];
    const core: Array<[number, number]> = [];
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      sheath.push([(1 + 0.55 * t) * Math.pow(1 - t, 0.55) + 0.02, t]);
    }
    for (let i = 0; i <= 8; i++) {
      const t = (i / 8) * 0.62;
      core.push([0.5 * Math.pow(1 - t / 0.62, 0.85) + 0.01, t]);
    }
    const parts = [lathePart(sheath.reverse(), 0, 12), lathePart(core.reverse(), 1, 10)];
    const centres = [0.1, 0.21, 0.33, 0.46, 0.6];
    for (let k = 0; k < centres.length; k++) {
      const c = centres[k];
      const h = 0.045 - k * 0.004;
      const R = 0.42 * (1 - c * 0.9);
      parts.push(lathePart([[0, c + h], [R, c], [0, c - h]], 2, 8));
    }
    // mergeGeometries keeps the custom attributes (all parts have the same set)
    const m = mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    if (!m) throw new Error("plume merge failed");
    return m;
  });
}

function plumeMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uBoost: { value: 0 },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aPart;
      attribute float aT;
      varying float vPart;
      varying float vT;
      varying vec3 vN;
      varying vec3 vV;
      varying float vI;
      varying float vAx;
      void main() {
        vPart = aPart;
        vT = aT;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        vV = normalize(-mv.xyz);
        // looking straight down the plume (chase camera): layers stack up additively -> fade
        vAx = abs(dot(normalize(normalMatrix * mat3(instanceMatrix) * vec3(0.0, 1.0, 0.0)), vV));
        #ifdef USE_INSTANCING_COLOR
          vI = instanceColor.r;
        #else
          vI = 1.0;
        #endif
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uBoost;
      uniform float uOpacity;
      uniform float uTime;
      varying float vPart;
      varying float vT;
      varying vec3 vN;
      varying vec3 vV;
      varying float vI;
      varying float vAx;
      // cheap 1D value noise for flame turbulence
      float h1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
      float n1(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i), h1(i + 1.0), f); }
      void main() {
        float f = abs(dot(normalize(vN), normalize(vV)));
        float endOn = smoothstep(0.6, 0.98, vAx);
        float tail = clamp(1.0 - vT, 0.0, 1.0);
        vec3 hot = vec3(1.0, 0.96, 0.9);
        // turbulence: travelling lumps along the flame, never a clean tube
        float turb = 0.55 + 0.45 * n1(vT * 9.0 - uTime * 34.0 + vI * 7.0);
        turb *= 0.75 + 0.25 * n1(vT * 23.0 - uTime * 61.0);
        vec3 col;
        float a;
        if (vPart < 0.5) {
          // outer flame: hero colour, brightest at the nozzle, soft edges, quick fade
          float grad = smoothstep(0.0, 0.5, vT);
          col = mix(mix(hot, uColor * 1.3, 0.35), uColor, grad);
          a = pow(f, 1.4) * pow(tail, 2.4) * (0.42 + 0.25 * uBoost) * turb * (1.0 - 0.55 * endOn);
        } else if (vPart < 1.5) {
          // white-hot inner core, short
          float c = clamp(1.0 - vT / 0.55, 0.0, 1.0);
          col = hot * 1.25;
          a = pow(f, 1.2) * pow(c, 1.4) * (0.75 + 0.4 * uBoost) * (0.8 + 0.2 * turb) * (1.0 - 0.4 * endOn);
        } else {
          // faint Mach diamonds, only at full boost
          float flick = 0.7 + 0.3 * n1(uTime * 40.0 + vT * 17.0);
          col = mix(hot, uColor * 1.3, clamp(vT * 1.6, 0.0, 1.0));
          a = uBoost * uBoost * pow(f, 1.2) * flick * (0.7 - 0.6 * vT) * (1.0 - 0.6 * endOn);
        }
        gl_FragColor = vec4(col * a * vI * uOpacity, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function flareMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uAmt: { value: 0 }, uBoost: { value: 0 }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      uniform float uBoost;
      varying vec2 vQ;
      varying float vI;
      varying float vFace;
      void main() {
        vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec3 ax = normalize((modelViewMatrix * instanceMatrix * vec4(0.0, -1.0, 0.0, 0.0)).xyz);
        vec3 toCam = normalize(-c.xyz);
        float face = max(0.0, dot(ax, toCam));
        vFace = face;
        #ifdef USE_INSTANCING_COLOR
          vI = instanceColor.r;
          float sz = instanceColor.g;
        #else
          vI = 1.0;
          float sz = 1.0;
        #endif
        // a real nozzle glow is small: ~0.1 m side-on, ~0.35 m looking into the nozzle
        float s = sz * 0.09 * (1.0 + 1.8 * face * face) * (1.0 + 0.35 * uBoost);
        // sit just in front of the nozzle so the boot itself does not clip the glow
        c.xyz += toCam * 0.05 * sz;
        c.xy += position.xy * s;
        vQ = position.xy * 2.0;
        gl_Position = projectionMatrix * c;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uAmt;
      uniform float uBoost;
      uniform float uTime;
      varying vec2 vQ;
      varying float vI;
      varying float vFace;
      void main() {
        float r2 = dot(vQ, vQ);
        if (r2 > 1.0) discard;
        float core = exp(-r2 * 22.0);
        float halo = exp(-r2 * 4.5) * 0.38;
        float wide = exp(-r2 * 1.6) * 0.08;
        float flick = 0.9 + 0.1 * sin(uTime * 53.0 + vI * 11.0);
        // horizontal streak when looking into the nozzle
        float streak = exp(-vQ.y * vQ.y * 220.0) * exp(-abs(vQ.x) * 2.2) * vFace * (0.35 + 0.4 * uBoost);
        vec3 hot = vec3(1.0, 0.97, 0.92);
        vec3 col = hot * core * (1.3 + 0.9 * vFace) + uColor * (halo + wide) * (0.6 + 0.6 * vFace) + mix(uColor, hot, 0.5) * streak;
        float edge = 1.0 - smoothstep(0.75, 1.0, r2);
        gl_FragColor = vec4(col * uAmt * flick * edge, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

const _jm = new THREE.Matrix4();
const _jl = new THREE.Matrix4();
const _jq = new THREE.Quaternion();
const _je = new THREE.Euler();
const _jp = new THREE.Vector3();
const _js = new THREE.Vector3();
const _jc = new THREE.Color();

function thrusters(host: FxHost, color: THREE.Color, size: number, mounts: readonly JetMount[]): Fx {
  const mat = plumeMaterial(color);
  host.track(mat, 1);
  const n = mounts.length;
  const im = new THREE.InstancedMesh(plumeGeo(), mat, n);
  im.frustumCulled = false;
  im.castShadow = false;
  im.receiveShadow = false;
  im.renderOrder = 2;
  im.visible = false;
  for (let i = 0; i < n; i++) im.setColorAt(i, _jc.setRGB(mounts[i].hot ?? 1, 0, 0));
  host.holder.add(im);
  // lens flares: one camera-facing quad per nozzle (one more draw call)
  const fmat = flareMaterial(color);
  host.track(fmat, 1);
  const fl = new THREE.InstancedMesh(cached("flareQuad", () => new THREE.PlaneGeometry(1, 1)), fmat, n);
  fl.frustumCulled = false;
  fl.castShadow = false;
  fl.receiveShadow = false;
  fl.renderOrder = 3;
  fl.visible = false;
  host.holder.add(fl);
  const locals = mounts.map((m) => {
    const r = m.r ?? [0, 0, 0];
    _je.set(r[0], r[1], r[2]);
    _jq.setFromEuler(_je);
    return new THREE.Matrix4().compose(_jp.set(m.p[0], m.p[1], m.p[2]), _jq, _js.set(1, 1, 1));
  });
  let amt = 0;
  let boost = 0;
  let vis = false;
  const flick = new Float32Array(n).fill(1);
  // per nozzle (holder space): position, plume direction, length, intensity
  const hp = new Float32Array(n * 8);
  const _h = new THREE.Vector3();
  const _d = new THREE.Vector3();
  return {
    update(c) {
      amt = damp(amt, c.flying ? 1 : 0, 8, c.dt);
      boost = damp(boost, c.flying ? c.boost : 0, 6, c.dt);
      vis = amt > 0.02 && c.visible;
      im.visible = vis;
      fl.visible = vis;
      if (!vis) return;
      const u = mat.uniforms;
      u.uBoost.value = boost;
      u.uTime.value = c.t;
      u.uOpacity.value = mat.opacity;
      const fu = fmat.uniforms;
      fu.uAmt.value = amt * fmat.opacity;
      fu.uBoost.value = boost;
      fu.uTime.value = c.t;
      for (let i = 0; i < n; i++) {
        const m = mounts[i];
        // smooth random flicker (no per-frame strobing)
        flick[i] = damp(flick[i], 0.82 + Math.random() * 0.36, 30, c.dt);
        // hovering takes full thrust to hold the weight: the flame never shrinks to nothing
        let len = (0.62 + 0.38 * c.fly) * (1 + 0.75 * boost) * (m.len ?? 1) * flick[i] * size * 0.42;
        let w = (0.95 + 0.25 * c.fly + 0.35 * boost) * (m.w ?? 1) * size * 0.05;
        let k = amt;
        if (m.boostOnly) k *= THREE.MathUtils.smoothstep(boost, 0.05, 0.6);
        len *= k;
        w *= k;
        host.boneMatrix(m.bone, _jm).multiply(locals[i]);
        // flare: unscaled nozzle frame; size + brightness in the instance colour
        fl.setMatrixAt(i, _jm);
        fl.setColorAt(i, _jc.setRGB((m.hot ?? 1) * k * flick[i], (m.w ?? 1) * size * (0.75 + 0.25 * c.fly), 0));
        _h.setFromMatrixPosition(_jm);
        _d.set(0, -1, 0).transformDirection(_jm);
        const o = i * 8;
        hp[o] = _h.x;
        hp[o + 1] = _h.y;
        hp[o + 2] = _h.z;
        hp[o + 3] = _d.x;
        hp[o + 4] = _d.y;
        hp[o + 5] = _d.z;
        hp[o + 6] = len;
        hp[o + 7] = k * (0.45 + 0.55 * boost) * (m.hot ?? 1);
        _jl.makeScale(Math.max(w, 1e-4), Math.max(len, 1e-4), Math.max(w, 1e-4));
        _jm.multiply(_jl);
        im.setMatrixAt(i, _jm);
      }
      im.instanceMatrix.needsUpdate = true;
      fl.instanceMatrix.needsUpdate = true;
      if (fl.instanceColor) fl.instanceColor.needsUpdate = true;
    },
    heat(sink) {
      if (!vis) return;
      // the hero moved this frame (fast, while boosting): refresh the chain up to the holder
      host.holder.updateWorldMatrix(true, false);
      const mw = host.holder.matrixWorld;
      const sc = host.holder.getWorldScale(_d).x;
      for (let i = 0; i < n; i++) {
        const o = i * 8;
        if (hp[o + 7] < 0.05) continue;
        // hot air sits a little behind the flame tip
        const l = hp[o + 6];
        _h.set(hp[o] + hp[o + 3] * l * 0.9, hp[o + 1] + hp[o + 4] * l * 0.9, hp[o + 2] + hp[o + 5] * l * 0.9).applyMatrix4(mw);
        sink(_h.x, _h.y, _h.z, Math.max(0.18, l * 0.75) * sc, Math.min(1, hp[o + 7]));
      }
    },
  };
}

// ----------------------------------------------------------- volt hand sparks
function sparkGeo(): THREE.BufferGeometry {
  return cached("spark", () => {
    const parts: THREE.BufferGeometry[] = [];
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 9; i++) {
      const len = 0.05 + rnd() * 0.09;
      const b = new THREE.BoxGeometry(0.005, len, 0.005);
      b.translate(rnd() * 0.01, len / 2, 0);
      b.rotateZ((rnd() - 0.5) * 0.9);
      const e = new THREE.Euler(rnd() * Math.PI * 2, rnd() * Math.PI * 2, rnd() * Math.PI * 2);
      b.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(e));
      parts.push(paint(b, () => [1, 1, 1]));
    }
    parts.push(paint(new THREE.IcosahedronGeometry(0.022, 0), () => [1.4, 1.4, 1.4]));
    return merge(parts);
  });
}

function sparks(host: FxHost): Fx {
  const mat = addMat(host, host.glow, 3, 1);
  const ms = ["haR", "haL"].map((b) => {
    const m = mesh(sparkGeo(), mat);
    m.position.set(0, -0.06 * host.fistScale, -0.01);
    host.bone(b).add(m);
    return m;
  });
  let tick = 0;
  return {
    update(c) {
      tick -= c.dt;
      if (tick > 0) return;
      tick = 0.045;
      for (const m of ms) {
        m.visible = c.visible && (c.cast > 0.05 || Math.random() < 0.55);
        m.rotation.set(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3);
        const k = (0.6 + Math.random() * 0.7) * (1 + c.cast * 1.2);
        m.scale.setScalar(k);
      }
    },
  };
}

// ----------------------------------------------------------- blaze flame hair
function flameGeo(): THREE.BufferGeometry {
  return cached("flamehair", () => {
    const parts: THREE.BufferGeometry[] = [];
    const tongues: Array<[number, number, number, number, number, number, number]> = [
      [0, 0.23, -0.04, 0.6, 0, 0.2, 0.05], [0.05, 0.22, -0.01, 0.8, -0.4, 0.18, 0.042], [-0.05, 0.22, -0.01, 0.8, 0.4, 0.18, 0.042],
      [0, 0.22, 0.04, 1.05, 0, 0.24, 0.05], [0.075, 0.19, 0.03, 1.0, -0.75, 0.15, 0.038], [-0.075, 0.19, 0.03, 1.0, 0.75, 0.15, 0.038],
      [0.035, 0.17, 0.08, 1.4, -0.3, 0.2, 0.04], [-0.035, 0.17, 0.08, 1.4, 0.3, 0.2, 0.04], [0, 0.14, 0.1, 1.7, 0, 0.18, 0.04],
    ];
    for (const [x, y, z, rx, rz, h, r] of tongues) {
      const cg = new THREE.ConeGeometry(r, h, 7, 3, true);
      const cg2 = paint(cg, (p) => {
        const t = THREE.MathUtils.clamp((p.y + h / 2) / h, 0, 1);
        return [1.0, 0.95 - t * 0.7, 0.4 - t * 0.38];
      });
      cg2.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)), new THREE.Vector3(1, 1, 1)));
      parts.push(cg2);
    }
    return merge(parts);
  });
}

function flameHair(host: FxHost): Fx {
  const mat = addMat(host, new THREE.Color(1, 0.75, 0.45), 2.2, 0.9, THREE.DoubleSide);
  const m = mesh(flameGeo(), mat);
  const base = host.headScale * 1.35;
  m.scale.setScalar(base);
  m.position.set(0, -0.06 * host.headScale, 0);
  host.bone("head").add(m);
  return {
    update(c) {
      m.visible = c.visible;
      const f = 1 + 0.14 * Math.sin(c.t * 19) + 0.09 * Math.sin(c.t * 31 + 1.3);
      const sp = Math.min(Math.hypot(c.speed, c.vy), 40);
      m.scale.set(base * (1 + 0.05 * Math.sin(c.t * 23)), base * f * (1 + sp * 0.006 + c.boost * 0.3), base * (1 - c.boost * 0.15));
      m.rotation.x = sp * 0.008 + c.boost * 1.05 + 0.05 * Math.sin(c.t * 13);
    },
  };
}

// ----------------------------------------------------------- tempest wind ribbons
function windGeo(): THREE.BufferGeometry {
  return cached("wind", () => {
    const parts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 3; k++) {
      const pts: THREE.Vector3[] = [];
      const turns = 1.6 + k * 0.3;
      const n = 40;
      for (let i = 0; i <= n; i++) {
        const t = i / n;
        const a = t * turns * Math.PI * 2 + (k * Math.PI * 2) / 3;
        const r = 0.36 + 0.1 * Math.sin(t * Math.PI) + k * 0.03;
        pts.push(new THREE.Vector3(Math.cos(a) * r, -0.75 + t * 1.55, Math.sin(a) * r));
      }
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.0045, 3, false);
      parts.push(paint(tube, (p) => {
        const t = (p.y + 0.75) / 1.55;
        const f = Math.sin(Math.PI * THREE.MathUtils.clamp(t, 0, 1));
        return [f, f, f];
      }));
    }
    return merge(parts);
  });
}

function wind(host: FxHost): Fx {
  const mat = addMat(host, host.glow, 1.6, 0.4);
  const m = mesh(windGeo(), mat);
  host.bone("pelvis").add(m);
  let op = 0.3;
  return {
    update(c) {
      m.visible = c.visible;
      m.rotation.y += c.dt * (2.4 + c.fly * 4 + Math.min(c.speed, 20) * 0.08 + c.boost * 9);
      op = damp(op, 0.12 + 0.45 * c.fly + 0.4 * c.boost + (c.mode === "air" ? 0.12 : 0), 4, c.dt);
      m.scale.set(1 - 0.25 * c.boost, 1 + 0.9 * c.boost, 1 - 0.25 * c.boost);
      mat.userData.fxOpacity = op;
    },
  };
}

// ----------------------------------------------------------- nullfield orbs
function orbGeo(glow: THREE.Color, accent: THREE.Color): THREE.BufferGeometry {
  return cached(`orbs:${glow.getHexString()}:${accent.getHexString()}`, () => {
    const parts: THREE.BufferGeometry[] = [];
    const R = 0.38;
    [0, 2.1, 4.2].forEach((a, i) => {
      const s = new THREE.IcosahedronGeometry(i === 0 ? 0.045 : 0.035, 1);
      s.translate(Math.cos(a) * R, [0, 0.06, -0.05][i], Math.sin(a) * R);
      parts.push(paint(s, () => [glow.r * 1.2, glow.g * 1.2, glow.b * 1.2]));
      const halo = new THREE.TorusGeometry(i === 0 ? 0.065 : 0.052, 0.004, 3, 16);
      halo.rotateX(Math.PI / 2);
      halo.translate(Math.cos(a) * R, [0, 0.06, -0.05][i], Math.sin(a) * R);
      parts.push(paint(halo, () => [accent.r, accent.g, accent.b]));
    });
    const ring = new THREE.TorusGeometry(R, 0.0035, 3, 64);
    ring.rotateX(Math.PI / 2);
    parts.push(paint(ring, () => [accent.r * 0.8, accent.g * 0.8, accent.b * 0.8]));
    return merge(parts);
  });
}

function orbs(host: FxHost): Fx {
  const mat = addMat(host, new THREE.Color(1, 1, 1), 2.2, 0.95);
  const m = mesh(orbGeo(host.glow, host.accent), mat);
  m.position.set(0, 0.08, 0);
  host.bone("spine").add(m);
  return {
    update(c) {
      m.visible = c.visible;
      m.rotation.y += c.dt * (1.5 + c.cast * 5);
      m.rotation.x = 0.32 + 0.08 * Math.sin(c.t * 0.7);
      m.rotation.z = 0.15 * Math.sin(c.t * 0.5);
      const k = 1 + c.cast * 0.25;
      m.scale.setScalar(k);
    },
  };
}

// ----------------------------------------------------------- solara halo + wings
function haloGeo(): THREE.BufferGeometry {
  return cached("halo", () => {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.TorusGeometry(0.16, 0.011, 4, 40), () => [1.2, 1.2, 1.2]));
    parts.push(paint(new THREE.TorusGeometry(0.115, 0.004, 3, 32), () => [0.8, 0.8, 0.8]));
    parts.push(paint(new THREE.CircleGeometry(0.155, 32), () => [0.07, 0.07, 0.07]));
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const len = i % 2 ? 0.07 : 0.11;
      const sh = new THREE.Shape([new THREE.Vector2(-0.012, 0), new THREE.Vector2(0.012, 0), new THREE.Vector2(0, len)]);
      const tri = new THREE.ShapeGeometry(sh);
      tri.translate(0, 0.18, 0);
      tri.rotateZ(a);
      parts.push(paint(tri, () => [1, 1, 1]));
    }
    return merge(parts);
  });
}

function halo(host: FxHost): Fx {
  const mat = addMat(host, host.glow, 1.25, 0.85, THREE.DoubleSide);
  const m = mesh(haloGeo(), mat);
  const hs = host.headScale;
  m.position.set(0, 0.14 * hs, 0.15 * hs);
  m.scale.setScalar(hs);
  host.bone("head").add(m);
  return {
    update(c) {
      m.visible = c.visible;
      m.rotation.z += c.dt * 0.5;
      m.scale.setScalar(hs * (1 + 0.04 * Math.sin(c.t * 2.2) + c.cast * 0.3 + c.boost * 0.35));
    },
  };
}

function wingGeo(): THREE.BufferGeometry {
  return cached("wing", () => {
    const parts: THREE.BufferGeometry[] = [];
    const feathers: Array<[number, number]> = [[0.62, 0.55], [0.56, 0.25], [0.48, -0.05], [0.38, -0.35]];
    for (const [len, ang] of feathers) {
      const sh = new THREE.Shape([
        new THREE.Vector2(0, -0.012), new THREE.Vector2(len * 0.2, -0.035), new THREE.Vector2(len, 0),
        new THREE.Vector2(len * 0.2, 0.035), new THREE.Vector2(0, 0.012),
      ]);
      const g = new THREE.ShapeGeometry(sh);
      g.rotateZ(ang);
      parts.push(paint(g, (p) => {
        const t = Math.min(1, Math.hypot(p.x, p.y) / len);
        const f = 1.1 - t * 0.6;
        return [f, f, f];
      }));
    }
    return merge(parts);
  });
}

function wings(host: FxHost): Fx {
  const mat = addMat(host, host.glow, 1.8, 0.55, THREE.DoubleSide);
  const pivots = [1, -1].map((s) => {
    const p = new THREE.Group();
    p.position.set(s * 0.06, 0.17, host.chestBackZ + 0.03);
    const m = mesh(wingGeo(), mat);
    if (s < 0) m.scale.x = -1;
    p.add(m);
    host.bone("chest").add(p);
    return { p, s };
  });
  let spread = 0.2;
  let sweep = 0;
  return {
    update(c) {
      spread = damp(spread, c.flying ? 0.35 + 0.65 * c.fly : c.mode === "air" ? 0.5 : 0.15, 4, c.dt);
      sweep = damp(sweep, c.flying ? c.boost : 0, 5, c.dt);
      mat.userData.fxOpacity = 0.55 + 0.12 * sweep;
      for (const { p, s } of pivots) {
        p.visible = c.visible;
        p.rotation.y = s * (1.15 - spread * 1.0 + 0.55 * sweep);
        p.rotation.z = s * (0.12 * Math.sin(c.t * 3.1) * spread * (1 - sweep) - 0.1 - 0.45 * sweep) - 0.25 * c.bank;
        p.rotation.x = 0.35 * sweep;
        p.scale.setScalar(0.55 + 0.75 * spread + 0.25 * sweep);
      }
    },
  };
}

export function createFx(kind: FxKind, host: FxHost): Fx {
  switch (kind) {
    case "thrusters":
      return thrusters(host, host.glow, 1, host.jets);
    case "flameJets":
      return thrusters(host, new THREE.Color(1, 0.5, 0.13), 1.25, host.jets);
    case "sparks":
      return sparks(host);
    case "flameHair":
      return flameHair(host);
    case "wind":
      return wind(host);
    case "orbs":
      return orbs(host);
    case "halo":
      return halo(host);
    case "wings":
      return wings(host);
  }
}
