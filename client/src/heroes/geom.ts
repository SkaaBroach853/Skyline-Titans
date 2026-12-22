// Geometry helpers for the procedural hero / machine models. Every helper
// returns a fresh BufferGeometry already transformed by an optional TF
// (scale -> rotate -> translate), ready to be handed to RigBuilder.add().

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type V3 = readonly [number, number, number];
/** Top-down profile: [radius, y] pairs with y decreasing. */
export type Prof = ReadonlyArray<readonly [number, number]>;
export type Pts2 = ReadonlyArray<readonly [number, number]>;

export interface TF {
  p?: V3;
  r?: V3;
  s?: V3 | number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

export function xf<T extends THREE.BufferGeometry>(g: T, t?: TF): T {
  if (!t) return g;
  const r = t.r ?? [0, 0, 0];
  _e.set(r[0], r[1], r[2]);
  _q.setFromEuler(_e);
  const s = t.s;
  if (typeof s === "number") _s.setScalar(s);
  else if (s) _s.set(s[0], s[1], s[2]);
  else _s.set(1, 1, 1);
  const p = t.p ?? [0, 0, 0];
  _p.set(p[0], p[1], p[2]);
  _m.compose(_p, _q, _s);
  g.applyMatrix4(_m);
  return g;
}

/** Radius of a top-down profile at height y (linear interpolation). */
export function profR(p: Prof, y: number): number {
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (y <= a[1] && y >= b[1]) {
      const k = (a[1] - y) / (a[1] - b[1] || 1);
      return a[0] + (b[0] - a[0]) * k;
    }
  }
  return 0;
}

export function scaleProf(p: Prof, rs: number, ys = 1): Array<[number, number]> {
  return p.map(([r, y]) => [r * rs, y * ys] as [number, number]);
}

/** Duplicate every triangle with flipped winding so thin sheets render from both sides. */
export function twoSided(src: THREE.BufferGeometry, inset = 0.004): THREE.BufferGeometry {
  const a = src.index ? src.toNonIndexed() : src.clone();
  for (const k of Object.keys(a.attributes)) if (k !== "position" && k !== "normal") a.deleteAttribute(k);
  if (!a.getAttribute("normal")) a.computeVertexNormals();
  const b = a.clone();
  const pos = b.getAttribute("position") as THREE.BufferAttribute;
  const nor = b.getAttribute("normal") as THREE.BufferAttribute;
  // pull the back face slightly inward so the two sides never z-fight
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, pos.getX(i) - nor.getX(i) * inset, pos.getY(i) - nor.getY(i) * inset, pos.getZ(i) - nor.getZ(i) * inset);
  }
  for (let t = 0; t < pos.count; t += 3) {
    for (const attr of [pos, nor]) {
      const arr = attr.array as Float32Array;
      for (let c = 0; c < 3; c++) {
        const i1 = (t + 1) * 3 + c;
        const i2 = (t + 2) * 3 + c;
        const tmp = arr[i1];
        arr[i1] = arr[i2];
        arr[i2] = tmp;
      }
    }
  }
  const na = nor.array as Float32Array;
  for (let i = 0; i < na.length; i++) na[i] = -na[i];
  const out = mergeGeometries([a, b], false) ?? a;
  src.dispose();
  return out;
}

/** Geometry factory bound to a quality-dependent segment count. */
export class Geo {
  constructor(readonly seg: number) {}

  sphere(r: number, t?: TF, ws = this.seg, hs = Math.max(5, Math.round(this.seg * 0.7))): THREE.BufferGeometry {
    return xf(new THREE.SphereGeometry(r, ws, hs), t);
  }

  /** Ellipsoid with radii rx, ry, rz. */
  ell(rx: number, ry: number, rz: number, t?: TF, ws = this.seg): THREE.BufferGeometry {
    const g = new THREE.SphereGeometry(1, ws, Math.max(5, Math.round(ws * 0.7)));
    g.scale(rx, ry, rz);
    return xf(g, t);
  }

  /** Partial sphere (dome/shell). */
  dome(r: number, thetaLen: number, t?: TF, seg = this.seg): THREE.BufferGeometry {
    return xf(new THREE.SphereGeometry(r, seg, Math.max(3, Math.round(seg * 0.5)), 0, Math.PI * 2, 0, thetaLen), t);
  }

  box(w: number, h: number, d: number, t?: TF, rad = 0): THREE.BufferGeometry {
    const r = Math.min(rad, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4);
    const g = r > 0.0005 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d);
    return xf(g, t);
  }

  cyl(rt: number, rb: number, h: number, t?: TF, seg = this.seg, open = false): THREE.BufferGeometry {
    return xf(new THREE.CylinderGeometry(rt, rb, h, seg, 1, open), t);
  }

  cone(r: number, h: number, t?: TF, seg = this.seg): THREE.BufferGeometry {
    return xf(new THREE.ConeGeometry(r, h, seg, 1), t);
  }

  torus(R: number, tube: number, t?: TF, arc = Math.PI * 2, rs = 6, ts = this.seg * 2): THREE.BufferGeometry {
    return xf(new THREE.TorusGeometry(R, tube, rs, ts, arc), t);
  }

  /** Lathe from a top-down profile ([radius, y], y decreasing). */
  lathe(prof: Prof, t?: TF, seg = this.seg): THREE.BufferGeometry {
    const pts = [...prof].reverse().map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
    return xf(new THREE.LatheGeometry(pts, seg), t);
  }

  /**
   * Partial lathe (armour shell) from a top-down profile. `center` is the
   * facing angle (0 = front/-Z, +PI/2 = hero's right/+X), `width` the arc.
   */
  shell(prof: Prof, center: number, width: number, t?: TF, seg = 6): THREE.BufferGeometry {
    const pts = [...prof].reverse().map(([r, y]) => new THREE.Vector2(Math.max(0, r), y));
    // Lathe: x = r sin(phi), z = r cos(phi); front (-Z) is phi = PI.
    const phiC = Math.PI - center;
    return xf(new THREE.LatheGeometry(pts, seg, phiC - width / 2, width), t);
  }

  ico(r: number, t?: TF, detail = 0): THREE.BufferGeometry {
    return xf(new THREE.IcosahedronGeometry(r, detail), t);
  }

  oct(r: number, t?: TF): THREE.BufferGeometry {
    return xf(new THREE.OctahedronGeometry(r, 0), t);
  }

  dodec(r: number, t?: TF): THREE.BufferGeometry {
    return xf(new THREE.DodecahedronGeometry(r, 0), t);
  }

  tet(r: number, t?: TF): THREE.BufferGeometry {
    return xf(new THREE.TetrahedronGeometry(r, 0), t);
  }

  /** Extrude a 2D polygon (XY plane) by depth along Z, centred on z = 0. */
  ext(pts: Pts2, depth: number, t?: TF, bevel = 0): THREE.BufferGeometry {
    const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 1,
      curveSegments: 4,
    });
    g.translate(0, 0, -depth / 2);
    return xf(g, t);
  }

  /** Thin tube through points (Catmull-Rom). */
  tube(pts: ReadonlyArray<V3>, r: number, t?: TF, radial = 4, closed = false): THREE.BufferGeometry {
    const curve = new THREE.CatmullRomCurve3(
      pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
      closed,
    );
    return xf(new THREE.TubeGeometry(curve, Math.max(8, pts.length * 5), r, radial, closed), t);
  }
}
