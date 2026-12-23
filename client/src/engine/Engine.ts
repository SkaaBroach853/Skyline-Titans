// Renderer core: WebGL setup, bloom post-processing, quality presets, resize
// and the main loop. Game systems register update callbacks; the city itself
// is built by world/Environment.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Distortion } from "./Distortion";
import { Environment } from "../world/Environment";
import type { Quality } from "../systems/settings";

export type UpdateFn = (dt: number, time: number) => void;

interface Preset {
  pixelRatio: number;
  bloom: boolean;
  msaa: number;
  far: number;
}
const PRESETS: Record<Quality, Preset> = {
  low: { pixelRatio: 0.85, bloom: false, msaa: 0, far: 1800 },
  medium: { pixelRatio: 1, bloom: true, msaa: 2, far: 2400 },
  high: { pixelRatio: 1.5, bloom: true, msaa: 4, far: 2800 },
};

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

  private buildComposer() {
    this.composer?.dispose();
    const p = PRESETS[this.quality];
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: p.msaa });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.distort.heatEnabled = this.quality !== "low";
    this.composer.addPass(this.distort.pass);
    this.bloom = null;
    if (p.bloom) {
      const res = new THREE.Vector2(this.container.clientWidth / 2, this.container.clientHeight / 2);
      this.bloom = new UnrealBloomPass(res, 0.55, 0.45, 0.92);
      this.composer.addPass(this.bloom);
    }
    this.composer.addPass(new OutputPass());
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
    this.bloom?.resolution.set(w / 2, h / 2);
  };

  dispose() {
    this.stop();
    window.removeEventListener("resize", this.onResize);
    this.env?.dispose();
    this.env = null;
    this.composer?.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose?.();
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
