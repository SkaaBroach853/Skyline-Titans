// Client <-> server message names and payloads for SKYLINE TITANS.
import type { HeroId, Slot } from "./config/heroes";
import type { Difficulty, ModeId } from "./config/modes";
import type { MoveMode } from "./sim/physics";

/** Options sent when creating / joining a room. */
export interface JoinOptions {
  token: string;
  name: string;
  hero: HeroId;
  mode?: ModeId;
  difficulty?: Difficulty;
  private?: boolean;
  code?: string;
}

/** Client -> server */
export const C2S = {
  POSE: "pose",
  CAST: "cast",
  HERO: "hero",
  CHAT: "chat",
  READY: "ready",
  /** { enter: boolean }: get into the nearest car / get out. */
  CAR: "car",
} as const;

/** Server -> client */
export const S2C = {
  WELCOME: "welcome",
  EVENTS: "events",
  CORRECT: "correct",
  PROFILE: "profile",
  CHAT: "chat",
  RESULT: "result",
  NOTICE: "notice",
} as const;

/** Compact pose: [x, y, z, vx, vy, vz, yaw, pitch, modeIndex, ground(0|1), ax, ay, az, epoch]. */
export type PoseMsg = number[];
export const MOVE_MODES: readonly MoveMode[] = ["ground", "air", "fly", "swing", "climb", "drive"];

export interface CastMsg {
  slot: Slot;
  x: number;
  y: number;
  z: number;
  /** Client pose at cast time, so the cast originates where the player saw it. */
  pose?: PoseMsg;
}

export interface CorrectMsg {
  x: number;
  y: number;
  z: number;
  /** Hard teleport (respawn) vs soft correction. */
  hard: boolean;
}

export interface WelcomeMsg {
  id: string;
  code: string;
  seed: number;
}

export interface ProfileView {
  name: string;
  credits: number;
  owned: HeroId[];
  xp: number;
  level: number;
  matches: number;
  kos: number;
}

export function levelForXp(xp: number) {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 120)) + 1;
}

export function encodePose(p: {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  mode: MoveMode;
  onGround: boolean;
  ax: number;
  ay: number;
  az: number;
}, epoch: number): PoseMsg {
  const r = (v: number) => Math.round(v * 100) / 100;
  return [r(p.x), r(p.y), r(p.z), r(p.vx), r(p.vy), r(p.vz), r(p.yaw), r(p.pitch), MOVE_MODES.indexOf(p.mode), p.onGround ? 1 : 0, r(p.ax), r(p.ay), r(p.az), epoch];
}

export function decodePose(m: unknown) {
  if (!Array.isArray(m) || m.length < 14 || m.length > 16) return null;
  for (let i = 0; i < m.length; i++) if (typeof m[i] !== "number" || !Number.isFinite(m[i])) return null;
  const mode = MOVE_MODES[m[8] | 0];
  if (!mode) return null;
  return { x: m[0], y: m[1], z: m[2], vx: m[3], vy: m[4], vz: m[5], yaw: m[6], pitch: m[7], mode, ground: m[9] === 1, ax: m[10], ay: m[11], az: m[12], epoch: m[13] };
}

/** Printable, trimmed display name (max 16 chars). */
export function sanitizeName(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[^\p{L}\p{N} _.\-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16) : "";
  return s || "Titan";
}

/** Entry in the public room browser. */
export interface PublicRoomInfo {
  roomId: string;
  clients: number;
  maxClients: number;
  mode: ModeId;
  difficulty: Difficulty;
  host: string;
}
