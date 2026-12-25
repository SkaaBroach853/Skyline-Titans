// City environment renderer for SKYLINE TITANS: altitude-aware sky (stars and
// a planet limb in space), height-aware haze, lights, terrain, water, the
// far landscape disc, every collision box of the city and the orbital
// station (instanced, procedural facades with damage), props, satellites,
// starships, launch-pad beacons and the destruction effects.
//
// Geometry matches the shared collision exactly: each Box is drawn at its
// min/max extents and the terrain samples groundHeight() inside the world.
// (Collapsed structures are drawn as the rubble stump that rubbleTop() gives.)
import * as THREE from "three";
import { WORLD, getCity, structureOf, type Box, type CityLayout } from "@st/shared";
import { GLSL_ATMO, GLSL_COMMON, GLSL_FACADE, GLSL_GROUND, GLSL_STARS, type AtmoUniforms } from "./shaders";
import { buildTerrainGeometry, terrainHeight } from "./terrain";
import { buildFarLand } from "./farland";
import { buildWater, swellAmp } from "./water";
import { Fx, FX_SPRAY } from "./fx";
import { SpaceScenery } from "./space";
import { Destruction } from "./damage";
import { buildBridgeCables, buildGlows, buildLamps, buildTrees, collectRoofGlows, type GlowInstance } from "./props";
import { Landmarks, buildRoads, buildWilds } from "./outer";
import { StreetDetail } from "./street";
import { RoofProps } from "./roofs";
import { DistrictScenery } from "./districts";
import { RIM } from "../engine/rim";
import { CloudField } from "./clouds";
import { bindCloudShadow } from "./cloudShadow";

export type Quality = "low" | "medium" | "high";

/** Half-size of the orthographic shadow box around the focus point (m). */
const SHADOW_HALF = 140;
/** Distance from the focus to the shadow camera along the sun direction (m). */
const SHADOW_DIST = 700;
/** Ground-level haze density (exp2-like, see stFogTau). */
const FOG_D = 0.00068;

const lin = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

// Golden-hour palette (linear).
const HORIZON = lin(0.66, 0.55, 0.45);
const ZENITH = lin(0.04, 0.12, 0.36);
const SUN_COLOR = lin(1.0, 0.78, 0.56);
/** Aerial haze seen looking down from high altitude. */
const HAZE_HIGH = lin(0.15, 0.23, 0.38);

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Map a box kind/style to the facade shader's style code. */
function styleCode(b: Box, apex: { x: number; z: number }): number {
  switch (b.kind) {
    case "bridge":
      return 7;
    case "pylon":
      return 8;
    case "pier":
      return 9;
    case "step":
      return 10;
    case "wall":
      return 11;
    case "station":
      return 12 + Math.max(0, Math.min(3, b.style));
    case "solid":
      return 0; // invisible collider: the landmark draws itself (outer.ts)
    default: {
      const nearApex = Math.abs((b.minX + b.maxX) / 2 - apex.x) < 1 && Math.abs((b.minZ + b.maxZ) / 2 - apex.z) < 1;
      if (nearApex || b.style === 6) return 6;
      if (b.style >= 16) return b.style; // district house / industrial shed (districts.ts)
      return Math.max(0, Math.min(5, b.style));
    }
  }
}

export class Environment {
  /** Normalized direction from the scene toward the sun. */
  readonly sunDir: THREE.Vector3;

  private readonly scene: THREE.Scene;
  private readonly root = new THREE.Group();
  private readonly sun: THREE.DirectionalLight;
  private readonly atmo: AtmoUniforms;
  private readonly time: { value: number };
  private readonly prevFog: THREE.Fog | THREE.FogExp2 | null;
  private readonly fog: THREE.FogExp2;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private readonly shadowsOn: boolean;
  private readonly mapSize: number;
  private readonly baseNormalBias: number;
  private shadowHalf = SHADOW_HALF;
  private shadowTexel: number;
  private shadowDist = SHADOW_DIST;
  private readonly lsRight = new THREE.Vector3();
  private readonly lsUp = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly fx: Fx;
  private readonly space: SpaceScenery;
  private readonly destruction: Destruction;
  private readonly glows: THREE.InstancedMesh;
  private readonly landmarks: Landmarks;
  private readonly street: StreetDetail;
  private readonly roofs: RoofProps;
  private readonly districts: DistrictScenery;
  private readonly clouds: CloudField;
  private readonly glowBase: Float32Array;
  private readonly glowsByRoot = new Map<number, number[]>();
  private readonly quality: Quality;
  private disposed = false;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, quality: Quality) {
    this.scene = scene;
    this.quality = quality;
    const city = getCity();

    // Low, warm sun from the west-southwest: long shadows across the grid.
    const elev = THREE.MathUtils.degToRad(32);
    const azim = THREE.MathUtils.degToRad(148); // measured from +X toward +Z
    this.sunDir = new THREE.Vector3(Math.cos(elev) * Math.cos(azim), Math.sin(elev), Math.cos(elev) * Math.sin(azim)).normalize();
    RIM.uRimSun.value.copy(this.sunDir);
    this.atmo = {
      uSunDir: { value: this.sunDir },
      uHorizon: { value: HORIZON.clone() },
      uZenith: { value: ZENITH.clone() },
      uFogCol: { value: HORIZON.clone() },
      uFogD: { value: FOG_D },
      uAlt: { value: 0 },
      uTime: { value: 0 },
    };
    this.time = this.atmo.uTime;

    // ---- renderer
    this.shadowsOn = quality !== "low";
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = this.shadowsOn;
    // r187 removed PCFSoftShadowMap (it falls back to PCF with a warning). Its
    // PCF takes hardware-filtered taps on a Vogel disk rotated by interleaved
    // gradient noise, so a radius of a few texels gives a soft penumbra.
    renderer.shadowMap.type = THREE.PCFShadowMap;

    this.root.name = "Environment";
    this.root.matrixAutoUpdate = false;
    scene.add(this.root);

    // ---- sky, fog, environment map
    this.root.add(this.buildSky(0));
    this.envTarget = this.buildEnvMap(renderer);
    const envMap = this.envTarget.texture;

    this.prevFog = scene.fog;
    // Three's fog only serves foreign materials (heroes, effects); every
    // environment material uses the height-aware haze (stFog). The density is
    // matched to it per frame for the camera altitude.
    this.fog = new THREE.FogExp2(0xffffff, FOG_D);
    this.fog.color.copy(HORIZON);
    scene.fog = this.fog;

    // ---- lights
    // Sky fill vs sun tuned for photographic contrast: shadowed ground sits
    // around a third of the sunlit value (contact darkening comes from AO).
    const hemi = new THREE.HemisphereLight(lin(0.55, 0.64, 0.85), lin(0.36, 0.3, 0.23), 1.5);
    this.root.add(hemi);
    this.sun = new THREE.DirectionalLight(SUN_COLOR, 4.6);
    this.sun.castShadow = this.shadowsOn;
    // Texel size over the 280 m box: 9 cm (high), 14 cm (medium).
    this.mapSize = quality === "high" ? 3072 : 2048;
    this.shadowTexel = (SHADOW_HALF * 2) / this.mapSize;
    this.baseNormalBias = quality === "high" ? 0.09 : 0.13;
    if (this.shadowsOn) {
      const sh = this.sun.shadow;
      sh.mapSize.set(this.mapSize, this.mapSize);
      this.setShadowBox(SHADOW_HALF, SHADOW_DIST);
      sh.bias = -0.0004;
      // ~25-30 cm penumbra: soft like real sunlight at this scale.
      sh.radius = quality === "high" ? 3.2 : 2.2;
    }
    // Light-space basis matching the shadow camera's lookAt (up = +Y).
    this.lsRight.crossVectors(new THREE.Vector3(0, 1, 0), this.sunDir).normalize();
    this.lsUp.crossVectors(this.sunDir, this.lsRight).normalize();
    this.root.add(this.sun);
    this.root.add(this.sun.target);
    this.placeSun(new THREE.Vector3(), 0);

    // ---- terrain, water, far land, city
    const spacing = quality === "high" ? 5 : quality === "medium" ? 6 : 10;
    this.root.add(this.buildTerrain(spacing));
    this.root.add(buildWater(this.atmo, spacing, quality, SUN_COLOR));
    this.root.add(buildFarLand(this.atmo, quality));
    this.root.add(buildRoads(this.atmo, spacing));
    for (const o of buildWilds(quality, this.atmo)) this.root.add(o);
    const boxes = this.buildBoxes(city, envMap);
    this.root.add(boxes);

    // ---- props
    const glows: GlowInstance[] = [];
    for (const o of buildTrees(city, quality, this.atmo)) this.root.add(o);
    for (const o of buildLamps(city, quality, glows, this.atmo)) this.root.add(o);
    for (const o of buildBridgeCables(city, city.boxes, this.atmo)) this.root.add(o);
    this.street = new StreetDetail(city, quality, this.atmo);
    for (const o of this.street.objects) this.root.add(o);
    this.roofs = new RoofProps(city, quality, this.atmo);
    for (const o of this.roofs.objects) this.root.add(o);
    this.districts = new DistrictScenery(city, quality, this.atmo, glows);
    for (const o of this.districts.objects) this.root.add(o);
    collectRoofGlows(city, glows);
    this.landmarks = new Landmarks(this.atmo, quality, glows);
    for (const o of this.landmarks.objects) this.root.add(o);
    // Apex beacon at the top of the spire.
    glows.push({ x: city.apex.x, y: 296 + 24.6, z: city.apex.z, sx: 1.1, sy: 1.1, sz: 1.1, ry: 0, color: lin(5, 0.15, 0.06) });
    this.glows = buildGlows(glows, this.time, this.atmo);
    this.root.add(this.glows);
    this.glowBase = Float32Array.from(this.glows.instanceMatrix.array as Float32Array);
    glows.forEach((g, i) => {
      if (g.box === undefined) return;
      const s = structureOf(g.box);
      if (s < 0) return;
      let list = this.glowsByRoot.get(s);
      if (!list) this.glowsByRoot.set(s, (list = []));
      list.push(i);
    });

    // ---- effects, space, destruction
    this.fx = new Fx(this.atmo, quality);
    this.root.add(this.fx.mesh);
    city.pads.forEach((p, i) => {
      const ret = p.y > 1000;
      this.fx.setPad(i, p.x, p.y, p.z, p.r, ret ? 45 : 1500, ret);
    });
    this.space = new SpaceScenery(this.atmo, this.fx, quality, city);
    for (const o of this.space.objects) this.root.add(o);
    this.clouds = new CloudField(this.atmo, quality);
    for (const o of this.clouds.objects) this.root.add(o);
    this.destruction = new Destruction({
      boxes,
      attr: boxes.geometry.getAttribute("aBox") as THREE.InstancedBufferAttribute,
      city,
      fx: this.fx,
      quality,
      atmo: this.atmo,
      setGlows: (root, visible, dy) => this.setGlows(root, visible, dy),
    });
    this.root.add(this.destruction.chunks);

    if (!this.shadowsOn) {
      this.root.traverse((o) => {
        o.castShadow = false;
        o.receiveShadow = false;
      });
    }
    this.root.updateMatrixWorld(true);
  }

  /** Call every frame. focus = point the shadow camera should centre on. */
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3, time: number): void {
    if (this.disposed) return;
    this.time.value = time;
    const h = camera.position.y;
    this.atmo.uAlt.value = h;
    // Haze colour drifts from the golden horizon to a blue planet haze aloft.
    const sp = smooth(450, 1700, h);
    this.atmo.uFogCol.value.copy(HORIZON).lerp(HAZE_HIGH, sp * 0.85);
    this.fog.color.copy(this.atmo.uFogCol.value);
    this.fog.density = FOG_D * Math.exp((-0.75 * Math.max(h, 0)) / 520);
    // Inside a cloud the haze closes in to a few tens of metres.
    this.clouds.update(dt, time, camera);
    const cd = this.clouds.cameraDensity;
    if (cd > 0) {
      const r = Math.exp(-Math.max(h, 0) / 520);
      const vis = 260 - 200 * cd; // metres to ~95% opacity
      this.atmo.uFogD.value = FOG_D + (Math.sqrt(3 / (r * Math.sqrt(r))) / vis) * Math.min(1, cd * 1.6);
      this.atmo.uFogCol.value.lerp(this.clouds.interior, Math.min(1, cd * 2));
      this.fog.color.copy(this.atmo.uFogCol.value);
      this.fog.density += (Math.sqrt(3) / vis) * Math.min(1, cd * 1.6);
    } else this.atmo.uFogD.value = FOG_D;
    // Near/far follow the altitude: see the curved horizon from orbit and
    // keep depth precision with a slightly larger near plane up there.
    if (camera instanceof THREE.PerspectiveCamera) {
      const far = Math.min(32000, Math.max(9000, 9000 + h * 7));
      const near = 0.15 + 0.45 * smooth(300, 2000, h);
      if (Math.abs(camera.far - far) > 40 || Math.abs(camera.near - near) > 0.005) {
        camera.far = far;
        camera.near = near;
        camera.updateProjectionMatrix();
      }
    }
    if (this.shadowsOn) this.placeSun(focus, h);
    this.space.update(time);
    this.districts.update(camera.position);
    this.street.update(camera.position);
    this.destruction.update(dt, time, camera.position);
    this.landmarks.update(dt, time, camera.position, this.fx);
    this.fx.flush();
  }

  /**
   * A hero flying at (x, y, z) with velocity (vx, vy, vz): carves a tunnel
   * through any cloud it crosses fast. Returns the cloud density there (0..1).
   */
  cloudTouch(key: object, x: number, y: number, z: number, vx: number, vy: number, vz: number, dt: number): number {
    return this.disposed ? 0 : this.clouds.touch(key, x, y, z, vx, vy, vz, dt);
  }

  /** Expanding ripple rings (+ a little spray) where something hits the water. */
  splash(x: number, z: number, strength: number): void {
    if (this.disposed) return;
    const depth = WORLD.WATER_Y - terrainHeight(x, z);
    if (depth < -0.3) return;
    const s = Math.min(3, Math.max(0.05, strength));
    this.fx.ripple(x, WORLD.WATER_Y, z, swellAmp(x, depth, z), s);
    if (s > 0.6) this.fx.ripple(x + 0.3, WORLD.WATER_Y, z - 0.2, swellAmp(x, depth, z), s * 0.55);
    const n = Math.round((3 + s * 7) * (this.quality === "low" ? 0.5 : 1));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = (0.8 + Math.random() * 2.5) * Math.sqrt(s);
      this.fx.spawn(FX_SPRAY, x, WORLD.WATER_Y + 0.2, z, Math.cos(a) * r, (3 + Math.random() * 4) * Math.sqrt(s), Math.sin(a) * r, 0.9 + Math.random() * 0.5, 0.5 + s * 0.3, 1.6 + s * 0.8);
    }
  }

  /** Damage look of a structure (0..1, applied to all its members). */
  setStructureDamage(root: number, frac: number): void {
    if (!this.disposed) this.destruction.setDamage(root, frac);
  }

  /** Collapse a structure to its rubble stump (animate = false: jump to the end state). */
  collapseStructure(root: number, animate: boolean): void {
    if (!this.disposed) this.destruction.collapse(root, animate);
  }

  /** Bring a structure back to its pristine look (quick rise + dust if it was collapsed). */
  restoreStructure(root: number): void {
    if (!this.disposed) this.destruction.restore(root);
  }

  /** Scorch / crater decal on any surface (ring buffer). */
  addScorch(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number): void {
    if (!this.disposed) this.fx.scorch(x, y, z, nx, ny, nz, size);
  }

  /** Clear all damage, collapses, rubble, smoke and scorch marks. */
  resetStructures(): void {
    if (this.disposed) return;
    this.destruction.reset();
    this.fx.clearScorches();
    this.fx.clearParticles();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.remove(this.root);
    if (this.scene.fog === this.fog) this.scene.fog = this.prevFog;
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      if (m.material) for (const mm of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mm);
      if (o instanceof THREE.InstancedMesh) o.dispose();
      if (o instanceof THREE.DirectionalLight) o.shadow.dispose();
      if (typeof o.userData.dispose === "function") o.userData.dispose(); // e.g. water reflection target
    });
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    this.fx.dispose();
    this.clouds.dispose();
    this.envTarget?.dispose();
    this.envTarget = null;
    this.root.clear();
  }

  // ------------------------------------------------------------------ internals

  private setGlows(root: number, visible: boolean, dy: number) {
    this.roofs.setStructure(root, visible, dy);
    this.districts.setStructure(root, visible, dy);
    const list = this.glowsByRoot.get(root);
    if (!list) return;
    const arr = this.glows.instanceMatrix.array as Float32Array;
    for (const i of list) {
      for (let k = 0; k < 16; k++) arr[i * 16 + k] = visible ? this.glowBase[i * 16 + k] : 0;
      if (visible) arr[i * 16 + 13] += dy;
    }
    this.glows.instanceMatrix.needsUpdate = true;
  }

  private setShadowBox(half: number, dist: number) {
    const cam = this.sun.shadow.camera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.near = 1;
    cam.far = dist * 2;
    cam.updateProjectionMatrix();
    this.shadowHalf = half;
    this.shadowDist = dist;
    this.shadowTexel = (half * 2) / this.mapSize;
    this.sun.shadow.normalBias = this.baseNormalBias * (this.shadowTexel / ((SHADOW_HALF * 2) / this.mapSize));
  }

  /**
   * Centre the shadow box on focus, snapped to whole shadow-map texels. When
   * the camera climbs above the city the box grows to cover the city below
   * (around the focus' ground point); near the station it stays tight.
   */
  private placeSun(focus: THREE.Vector3, camH: number) {
    let k = 0;
    if (focus.y < 1500) k = smooth(220, 1100, camH);
    const half = SHADOW_HALF + (720 - SHADOW_HALF) * k;
    if (Math.abs(half - this.shadowHalf) > 2) this.setShadowBox(half, SHADOW_DIST + 650 * k);
    const c0 = this.tmp2.set(
      THREE.MathUtils.lerp(focus.x, THREE.MathUtils.clamp(focus.x, -300, 300), k),
      THREE.MathUtils.lerp(focus.y, 40, k),
      THREE.MathUtils.lerp(focus.z, THREE.MathUtils.clamp(focus.z, -300, 300), k),
    );
    const t = this.shadowTexel;
    const fx = Math.round(c0.dot(this.lsRight) / t) * t;
    const fy = Math.round(c0.dot(this.lsUp) / t) * t;
    const fz = c0.dot(this.sunDir);
    const c = this.tmp.copy(this.lsRight).multiplyScalar(fx).addScaledVector(this.lsUp, fy).addScaledVector(this.sunDir, fz);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(this.sunDir, this.shadowDist);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
  }

  private buildSky(envMode: number): THREE.Mesh {
    const geo = new THREE.SphereGeometry(1, 48, 24);
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.atmo, uEnvMode: { value: envMode } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          // Rotation only: the dome is always centred on the camera.
          vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          // Depth just short of 1: behind everything within the far plane.
          gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uEnvMode;
        varying vec3 vDir;
        ${GLSL_COMMON}
        ${GLSL_ATMO}
        ${GLSL_STARS}
        void main() {
          vec3 d = normalize(vDir);
          float alt = uEnvMode > 0.5 ? 0.0 : uAlt;
          vec3 col = stSky(d, uEnvMode, alt);
          if (uEnvMode < 0.5) {
            float sp = stSpaceK(alt);
            float sd = dot(d, uSunDir);
            float cloudK = 1.0 - smoothstep(350.0, 950.0, alt);
            if (d.y > 0.0 && d.y < 0.2 && cloudK > 0.0) {
              // Distant cumulus banks low over the horizon, beyond the real
              // 3D cloud field (clouds.ts) that fills the sky above ~8 deg.
              vec2 uv = d.xz / (d.y + 0.02) * 0.22 + vec2(uTime * 0.0006, uTime * 0.0002);
              float c = stFbm(uv * 1.4 + 3.0);
              float lo = stNoise(vec2(atan(d.z, d.x) * 9.0, 1.7));
              c = smoothstep(0.52, 0.72, c + lo * 0.12) * smoothstep(0.004, 0.03, d.y) * (1.0 - smoothstep(0.09, 0.18, d.y));
              float lit = 0.5 + 0.5 * stFbm(uv * 3.1 + 7.0);
              vec3 cc = mix(vec3(0.42, 0.42, 0.48), vec3(1.25, 0.97, 0.72), lit * (0.45 + 0.55 * pow(max(sd, 0.0), 3.0)));
              col = mix(col, stFog(cc, cameraPosition + d * 6000.0), c * 0.85 * cloudK);
            }
            float dip = stDip(alt);
            float y = (d.y + dip) / (1.0 + dip);
            if (alt > 650.0 && y > -0.01) {
              col += stStars(d, uTime) * smoothstep(650.0, 1500.0, alt) * smoothstep(-0.005, 0.07, y);
            }
            // Sun disc (~0.6 deg), limb-darkened and anti-aliased, in HDR so
            // only the disc itself crosses the bloom knee. The angle comes
            // from the chord length: acos() is too coarse this close to 1.
            float th = 2.0 * asin(min(1.0, 0.5 * length(d - uSunDir)));
            float u = th / mix(0.0105, 0.0085, sp);
            float aa = max(fwidth(u), 0.02);
            float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, u);
            if (disc > 0.0) {
              float uc = min(u, 1.0);
              float mu = sqrt(max(0.0, 1.0 - uc * uc));
              // darker and redder toward the limb, like the photosphere
              vec3 limb = vec3(1.0) - vec3(0.42, 0.55, 0.72) * (1.0 - mu);
              vec3 dc = mix(vec3(1.0, 0.9, 0.74), vec3(1.0, 0.97, 0.93), sp);
              col = mix(col, dc * limb * mix(42.0, 70.0, sp), disc);
            }
            // Corona: tight forward-scattering glow hugging the disc.
            float sdp = max(sd, 0.0);
            vec3 auC = mix(vec3(1.0, 0.82, 0.6), vec3(1.0, 0.93, 0.85), sp);
            col += auC * (pow(sdp, 2500.0) * 2.0 + pow(sdp, 320.0) * 0.3) * (1.0 - 0.6 * sp);
            col += vec3(1.0, 0.92, 0.8) * pow(sdp, 5000.0) * 1.5 * sp;
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      fog: false,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    // Drawn after all other opaques so early-z skips covered pixels (the
    // cloud fbm is not free); transparents still render after it.
    mesh.renderOrder = 1000;
    mesh.name = "Sky";
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  /** Prefiltered (ground-level) sky environment for glossy surfaces. */
  private buildEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene();
    const sky = this.buildSky(1);
    envScene.add(sky);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const target = pmrem.fromScene(envScene, 0.02, 0.1, 10);
    pmrem.dispose();
    sky.geometry.dispose();
    (sky.material as THREE.Material).dispose();
    return target;
  }

  /** Bind the shared atmosphere uniforms into a built-in material's shader. */
  private bindAtmo(shader: THREE.WebGLProgramParametersWithUniforms) {
    const a = this.atmo;
    shader.uniforms.uSunDir = a.uSunDir;
    shader.uniforms.uHorizon = a.uHorizon;
    shader.uniforms.uZenith = a.uZenith;
    shader.uniforms.uFogCol = a.uFogCol;
    shader.uniforms.uFogD = a.uFogD;
    shader.uniforms.uAlt = a.uAlt;
    shader.uniforms.uTime = a.uTime;
    // Moving cloud shadows on the sunlight (terrain and buildings both use vStPos).
    bindCloudShadow(shader, "vStPos");
  }

  private buildTerrain(spacing: number): THREE.Mesh {
    const geo = buildTerrainGeometry(spacing);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
    mat.fog = false;
    mat.onBeforeCompile = (shader) => {
      this.bindAtmo(shader);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vStPos;\nvarying vec3 vStNrm;")
        .replace(
          "#include <worldpos_vertex>",
          "#include <worldpos_vertex>\nvStPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvStNrm = normalize(mat3(modelMatrix) * objectNormal);",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${GLSL_COMMON}\n${GLSL_ATMO}\n${GLSL_GROUND}`)
        .replace("#include <color_fragment>", "#include <color_fragment>\nvec3 stAlb; float stRgh;\nstGround(stAlb, stRgh);\ndiffuseColor.rgb = stAlb;")
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = stRgh;")
        .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = stFog(gl_FragColor.rgb, vStPos);");
    };
    mat.customProgramCacheKey = () => "st-ground2";
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = "Terrain";
    mesh.renderOrder = 5; // after buildings/props: hidden ground is depth-rejected
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  /** All collision boxes (plus the Apex spire) in one InstancedMesh. */
  private buildBoxes(city: CityLayout, envMap: THREE.Texture): THREE.InstancedMesh {
    const boxes = city.boxes;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.deleteAttribute("uv");
    const spire = { minX: city.apex.x - 0.6, maxX: city.apex.x + 0.6, minZ: city.apex.z - 0.6, maxZ: city.apex.z + 0.6, minY: 296, maxY: 320 };
    const count = boxes.length + 1;
    // (style code, seed, damage 0..1, collapsed 0/1) per instance.
    const data = new Float32Array(count * 4);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0, envMap, envMapIntensity: 0.6 });
    mat.fog = false;
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4();
    const set = (i: number, b: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, code: number, seed: number) => {
      m.makeScale(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
      m.setPosition((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2);
      mesh.setMatrixAt(i, m);
      data[i * 4] = code;
      data[i * 4 + 1] = seed;
    };
    boxes.forEach((b, i) => {
      if (b.kind === "solid") {
        // Landmark colliders are drawn by outer.ts: collapse the instance.
        m.makeScale(0, 0, 0);
        mesh.setMatrixAt(i, m);
        data[i * 4] = 0;
        return;
      }
      // Setbacks share their base building's seed-derived look via style; the
      // seed only varies window lighting and tints.
      set(i, b, styleCode(b, city.apex), ((b.id * 0.6180339887) % 1) * 97.0 + 1.0);
    });
    set(boxes.length, spire, 7, 3.0);
    geo.setAttribute("aBox", new THREE.InstancedBufferAttribute(data, 4).setUsage(THREE.DynamicDrawUsage));
    const low = this.quality === "low";

    mat.onBeforeCompile = (shader) => {
      this.bindAtmo(shader);
      if (low) shader.defines = { ...(shader.defines ?? {}), ST_LOW: 1 };
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute vec4 aBox;\nvarying vec3 vStPos;\nvarying vec3 vStNrm;\nvarying vec3 vStMin;\nvarying vec3 vStMax;\nvarying vec4 vStBox;",
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
          #ifdef USE_INSTANCING
            mat4 stM = modelMatrix * instanceMatrix;
          #else
            mat4 stM = modelMatrix;
          #endif
          vStPos = (stM * vec4(transformed, 1.0)).xyz;
          vStNrm = normalize(mat3(stM) * objectNormal);
          vec3 stC = stM[3].xyz;
          vec3 stS = vec3(length(stM[0].xyz), length(stM[1].xyz), length(stM[2].xyz));
          vStMin = stC - 0.5 * stS;
          vStMax = stC + 0.5 * stS;
          vStBox = aBox;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>\n${GLSL_COMMON}\n${GLSL_ATMO}\n${GLSL_FACADE}`)
        .replace(
          "#include <color_fragment>",
          "#include <color_fragment>\nvec3 stAlb; float stRgh; float stMtl; vec3 stEm; vec3 stNj; float stEnvK; float stGlassK;\nstFacade(stAlb, stRgh, stMtl, stEm, stNj, stEnvK, stGlassK);\ndiffuseColor.rgb = stAlb;",
        )
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = stRgh;")
        .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = stMtl;")
        .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(stNj, 0.0)).xyz);")
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance = stEm;")
        .replace(
          "#include <lights_fragment_maps>",
          `#include <lights_fragment_maps>
          {
            // Above the atmosphere: no blue sky light, only planet-shine from below.
            float stSpK = smoothstep(900.0, 2000.0, vStPos.y);
            #if defined( RE_IndirectSpecular )
              #ifdef ST_LOW
                radiance *= stEnvK * (1.0 - 0.8 * stSpK);
              #else
                vec3 stV = normalize(cameraPosition - vStPos);
                vec3 stNw = normalize(normalize(vStNrm) + stNj * 1.5);
                vec3 stR = reflect(-stV, stNw);
                vec3 stGl = stGlassK > 0.001 ? stGlassRefl(stR, vStPos) * (0.55 + 0.45 * stEnvK) : vec3(0.0);
                radiance = mix(radiance * stEnvK * (1.0 - 0.8 * stSpK), stGl, stGlassK);
              #endif
            #endif
            #if defined( RE_IndirectDiffuse )
              vec3 stNd = normalize(vStNrm);
              irradiance = mix(irradiance, vec3(0.2, 0.28, 0.42) * (0.6 - 0.4 * stNd.y) + vec3(0.05), stSpK);
            #endif
            #if defined( RE_IndirectSpecular )
              // The hemisphere light already supplies the sky fill: keep only a
              // little of the env map's diffuse share so sun shadows on walls
              // and roofs are as deep as on the ground (reflections unchanged).
              iblIrradiance *= 0.3;
            #endif
          }`,
        )
        .replace("#include <opaque_fragment>", "#include <opaque_fragment>\ngl_FragColor.rgb = stFog(gl_FragColor.rgb, vStPos);");
    };
    mat.customProgramCacheKey = () => "st-facade2" + (low ? "-low" : "");

    mesh.name = "CityBoxes";
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
    mesh.frustumCulled = false; // spans the whole city; culling would never trigger
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}
