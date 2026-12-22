// Persistent player settings (localStorage), with a tiny subscription API for React.
import { useSyncExternalStore } from "react";

export type Quality = "low" | "medium" | "high";
export const QUALITIES: readonly Quality[] = ["low", "medium", "high"];

export interface Settings {
  name: string;
  quality: Quality;
  sensitivity: number;
  invertY: boolean;
  fov: number;
  master: number;
  sfx: number;
  music: number;
  showFps: boolean;
  cameraShake: boolean;
  lastHero: string;
  lastMode: string;
  lastDifficulty: string;
}

const KEY = "st-settings-v1";

/** GPU name from WebGL, when the browser exposes it. */
function gpuName(): string {
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return name;
  } catch {
    return "";
  }
}

function detectQuality(): Quality {
  const cores = navigator.hardwareConcurrency || 4;
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  if (mobile || cores <= 2) return "low";
  // Integrated graphics (Intel HD/UHD, older Iris, basic renderers) run the
  // city, water and space best on Low; Iris Xe and Apple/discrete GPUs can go higher.
  const gpu = gpuName();
  if (/SwiftShader|llvmpipe|Software|Microsoft Basic/i.test(gpu)) return "low";
  if (/Intel/i.test(gpu) && !/Iris\(R\) Xe|Arc/i.test(gpu)) return "low";
  if (/Intel|Radeon\(TM\) Graphics|Vega \d/i.test(gpu)) return "medium";
  return cores >= 8 ? "high" : "medium";
}

const DEFAULTS: Settings = {
  name: "",
  quality: detectQuality(),
  sensitivity: 1,
  invertY: false,
  fov: 72,
  master: 0.8,
  sfx: 0.9,
  music: 0.45,
  showFps: false,
  cameraShake: true,
  lastHero: "aegis",
  lastMode: "freeroam",
  lastDifficulty: "medium",
};

function load(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "{}") as Partial<Settings>;
    const s = { ...DEFAULTS, ...raw };
    if (!QUALITIES.includes(s.quality)) s.quality = DEFAULTS.quality;
    s.sensitivity = Math.min(3, Math.max(0.2, Number(s.sensitivity) || 1));
    s.fov = Math.min(95, Math.max(55, Number(s.fov) || 72));
    for (const k of ["master", "sfx", "music"] as const) s[k] = Math.min(1, Math.max(0, Number(s[k])));
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

let current = load();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // storage full / private mode: settings still apply for this session
  }
  for (const l of listeners) l();
}

export function subscribeSettings(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribeSettings, getSettings);
}
