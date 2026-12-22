// Tiny procedural equirectangular "studio sky" used as a reflection map for
// metallic hero armour and car paint / glass. The game's own PMREM sky is not
// bound to scene.environment, so without this polished metal renders as flat
// dark grey. three.js converts the equirect texture to PMREM on first use.

import * as THREE from "three";

let _env: THREE.Texture | null = null;

export function fallbackEnv(): THREE.Texture | null {
  if (_env) return _env;
  if (typeof document === "undefined") return null;
  const W = 256;
  const H = 128;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (!ctx) return null;
  // sky: zenith blue -> bright warm horizon
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.5);
  sky.addColorStop(0, "#5f86b8");
  sky.addColorStop(0.65, "#b9c9dc");
  sky.addColorStop(1, "#f1e6d6");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H * 0.5);
  // ground: warm dark asphalt
  const gr = ctx.createLinearGradient(0, H * 0.5, 0, H);
  gr.addColorStop(0, "#6d665e");
  gr.addColorStop(0.25, "#3a3632");
  gr.addColorStop(1, "#1d1b19");
  ctx.fillStyle = gr;
  ctx.fillRect(0, H * 0.5, W, H * 0.5);
  // distant skyline silhouettes along the horizon (gives reflections structure)
  let seed = 11;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let x = 0; x < W; ) {
    const w = 3 + rnd() * 9;
    const h = 4 + rnd() * rnd() * 26;
    const l = 70 + Math.floor(rnd() * 40);
    ctx.fillStyle = `rgb(${l},${l + 4},${l + 12})`;
    ctx.fillRect(x, H * 0.5 - h, w, h);
    x += w + rnd() * 2;
  }
  // soft sun + a couple of bright "softbox" clouds
  const sun = ctx.createRadialGradient(W * 0.3, H * 0.22, 0, W * 0.3, H * 0.22, 22);
  sun.addColorStop(0, "rgba(255,248,232,0.75)");
  sun.addColorStop(1, "rgba(255,240,210,0)");
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, W, H * 0.5);
  ctx.fillStyle = "rgba(255,255,255,0.22)";
  ctx.fillRect(W * 0.62, H * 0.12, 40, 8);
  ctx.fillRect(W * 0.05, H * 0.18, 30, 6);
  const tex = new THREE.CanvasTexture(cv);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  _env = tex;
  return tex;
}
