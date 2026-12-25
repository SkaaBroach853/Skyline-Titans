// Renderer core: WebGL setup, post-processing (ambient occlusion, shockwave
// distortion, emissive bloom, ACES filmic output), quality presets, resize
// and the main loop. Game systems register update callbacks; the city itself
// is built by world/Environment.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { Distortion } from "./Distortion";
import { Environment } from "../world/Environment";
import type { Quality } from "../systems/settings";

export type UpdateFn = (dt: number, time: number) => void;

interface Preset {
  pixelRatio: number;
  bloom: boolean;
  msaa: number;
  far: number;
  /** Ambient occlusion: 0 = off, otherwise the AO buffer's resolution scale. */
  ao: number;
  aoSamples: number;
}
const PRESETS: Record<Quality, Preset> = {
  low: { pixelRatio: 0.85, bloom: false, msaa: 0, far: 1800, ao: 0, aoSamples: 0 },
  medium: { pixelRatio: 1, bloom: true, msaa: 2, far: 2400, ao: 0.35, aoSamples: 4 },
  high: { pixelRatio: 1.5, bloom: true, msaa: 4, far: 2800, ao: 0.5, aoSamples: 8 },
};

/**
 * Bloom works on the linear HDR frame before tone mapping. Lit surfaces stay
 * around 0..1.5 (snow, white walls in full sun), so only light sources
 * (the sun, flares, lasers, fire, lamps, signal heads) cross the knee.
 */
const BLOOM = { strength: 0.6, radius: 0.32, threshold: 1.2, knee: 1.6 };
/** Bloom buffer divisor: the glow is soft anyway, and a smaller chain is far cheaper on integrated GPUs. */
const BLOOM_DIV = 3;

/**
 * Screen-space ambient occlusion (GTAO) that reuses the main pass's depth
 * buffer (no second scene render; normals are rebuilt from depth) and runs at
 * a reduced resolution. It fades out with distance, where depth precision is
 * too coarse for contact shadows.
 */
class ContactAO extends GTAOPass {
  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    depth: THREE.DepthTexture,
    private readonly scaleK: number,
    samples: number,
  ) {
    super(scene, camera, 64, 64, { depthTexture: depth });
    this.gtaoMaterial.fragmentShader = this.gtaoMaterial.fragmentShader.replace(
      "ao = pow(ao, scale);",
      "ao = pow(ao, scale);\n\t\t\tao = mix(ao, 1.0, smoothstep(55.0, 140.0, -viewPos.z));",
    );
    this.gtaoMaterial.needsUpdate = true;
    // Radius in metres (view space): street furniture, kerbs, wall bases.
    this.updateGtaoMaterial({ radius: 1.5, distanceExponent: 1.3, thickness: 0.9, distanceFallOff: 1, scale: 1.8, samples });
    this.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: samples <= 4 ? 6 : 8 });
    this.blendIntensity = 1;
  }

  setSize(width: number, height: number) {
    super.setSize(Math.max(1, Math.round(width * this.scaleK)), Math.max(1, Math.round(height * this.scaleK)));
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, dt?: number, mask?: boolean) {
    // The composer ping-pongs two targets, each with its own depth texture.
    const d = readBuffer.depthTexture;
    if (d && d !== this.depthTexture) {
      this.depthTexture = d;
      this.gtaoMaterial.uniforms.tDepth.value = d;
      this.pdMaterial.uniforms.tDepth.value = d;
    }
    super.render(renderer, writeBuffer, readBuffer, dt ?? 0, mask ?? false);
  }
}

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  env: Environment | null = null;
  quality: Quality;
  composer!: EffectComposer;
  private bloom: UnrealBloomPass | null = null;
  /** Refractive shockwaves and heat haze (screen space). */
  readonly distort = new Distortion();
  private updates: UpdateFn[] = [];
  private lateUpdates: UpdateFn[] = [];
  private raf = 0;
  private last = 0;
  time = 0;
  fps = 60;
  drawCalls = 0;
  /** Point the shadow camera follows (the local hero, or the menu camera target). */
  readonly focus = new THREE.Vector3();
  contextLost = false;

  constructor(
    private container: HTMLElement,
    quality: Quality,
  ) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance", stencil: false, alpha: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.info.autoReset = false;
    this.renderer.domElement.className = "game-canvas";
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
    this.renderer.domElement.addEventListener("webglcontextrestored", () => {
      this.contextLost = false;
    });
    const aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(72, aspect, 0.15, PRESETS[quality].far);
    this.camera.position.set(0, 60, 160);
    this.applyQuality(quality, true);
    window.addEventListener("resize", this.onResize);
  }

  private disposeComposer() {
    if (!this.composer) return;
    // Passes own render targets (bloom mips, AO buffers); the distortion pass
    // is shared between composers and stays alive.
    for (const p of this.composer.passes) if (p !== this.distort.pass) p.dispose();
    this.composer.renderTarget1.depthTexture?.dispose();
    this.composer.renderTarget2.depthTexture?.dispose();
    this.composer.dispose();
  }

  private buildComposer() {
    this.disposeComposer();
    const p = PRESETS[this.quality];
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: p.msaa });
    // AO reads the main pass's depth (each composer target gets its own copy).
    if (p.ao > 0) rt.depthTexture = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    if (p.ao > 0 && rt.depthTexture) this.composer.addPass(new ContactAO(this.scene, this.camera, rt.depthTexture, p.ao, p.aoSamples));
    this.distort.heatEnabled = this.quality !== "low";
    this.composer.addPass(this.distort.pass);
    this.bloom = null;
    if (p.bloom) {
      const res = new THREE.Vector2(this.container.clientWidth / BLOOM_DIV, this.container.clientHeight / BLOOM_DIV);
      this.bloom = new UnrealBloomPass(res, BLOOM.strength, BLOOM.radius, BLOOM.threshold);
      // Soft knee: ramp in over [threshold, threshold + knee] instead of a hard cut.
      (this.bloom.highPassUniforms as Record<string, THREE.IUniform>)["smoothWidth"].value = BLOOM.knee;
      this.composer.addPass(this.bloom);
    }
    // Tone mapping (ACES filmic, renderer.toneMapping) and sRGB encoding are
    // applied exactly once, here; every pass before it works in linear HDR.
    this.composer.addPass(new OutputPass());
    this.composer.setSize(this.container.clientWidth, this.container.clientHeight);
  }

  applyQuality(q: Quality, initial = false) {
    if (!initial && q === this.quality) return;
    this.quality = q;
    const p = PRESETS[q];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, p.pixelRatio));
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.camera.far = p.far;
    this.camera.updateProjectionMatrix();
    if (this.env) {
      this.env.dispose();
      this.env = null;
    }
    this.env = new Environment(this.scene, this.renderer, q);
    this.buildComposer();
    // Materials must recompile when shadow support toggles.
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (m) (Array.isArray(m) ? m : [m]).forEach((mm) => (mm.needsUpdate = true));
    });
  }

  setFov(fov: number) {
    if (Math.abs(this.camera.fov - fov) < 0.01) return;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  onUpdate(fn: UpdateFn) {
    this.updates.push(fn);
    return () => {
      this.updates = this.updates.filter((f) => f !== fn);
    };
  }

  /** Runs after updates and the environment (camera-dependent work such as HUD projection). */
  onLateUpdate(fn: UpdateFn) {
    this.lateUpdates.push(fn);
    return () => {
      this.lateUpdates = this.lateUpdates.filter((f) => f !== fn);
    };
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      const dt = Math.max(0, Math.min(0.1, (now - this.last) / 1000));
      this.last = now;
      this.frame(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private frame(dt: number) {
    if (this.contextLost) return;
    this.renderer.info.reset();
    this.time += dt;
    for (const fn of this.updates) fn(dt, this.time);
    this.env?.update(dt, this.camera, this.focus, this.time);
    for (const fn of this.lateUpdates) fn(dt, this.time);
    this.distort.update(dt, this.time, this.camera, this.container.clientWidth, this.container.clientHeight);
    this.composer.render(dt);
    this.drawCalls = this.renderer.info.render.calls;
    if (dt > 0) this.fps += (1 / dt - this.fps) * 0.05;
  }

  private onResize = () => {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom?.resolution.set(w / BLOOM_DIV, h / BLOOM_DIV);
  };

  dispose() {
    this.stop();
    window.removeEventListener("resize", this.onResize);
    this.env?.dispose();
    this.env = null;
    this.disposeComposer();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose?.();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
