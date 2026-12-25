// Plain views of the simulation state (synchronised by the server and read by
// the client) plus the event stream the simulation emits.
import type { HeroId, Slot } from "../config/heroes";
import type { Difficulty, MachineKind, ModeId } from "../config/modes";
import type { MoveMode } from "./physics";

/** Status / buff bit flags carried in HeroView.flags and MachineView.flags. */
export const FLAG = {
  SLOW: 1,
  FREEZE: 2,
  SNARE: 4,
  BURN: 8,
  STUN: 16,
  RAMPAGE: 32,
  OVERCLOCK: 64,
  CLOAK: 128,
  SHIELD: 256,
  CHANNEL: 512,
  PROTECT: 1024,
} as const;

export interface HeroView {
  id: string;
  name: string;
  hero: HeroId;
  /** -1 = no team. */
  team: number;
  bot: boolean;
  level: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  mode: MoveMode;
  /** Swing line anchor (valid while mode === "swing"). */
  ax: number;
  ay: number;
  az: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  /** Seconds until respawn while KO'd. */
  respawn: number;
  flags: number;
  ult: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  /** Credits earned this session. */
  earned: number;
  /** Remaining cooldowns: primary, secondary, skill. */
  cdP: number;
  cdS: number;
  cdK: number;
  /** Changes on every (re)spawn; clients teleport when it changes and the server ignores poses from an older epoch. */
  epoch: number;
  /** Index of the car being driven, -1 when on foot. */
  vehicle: number;
}

export interface VehicleView {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  /** Forward speed (m/s). */
  speed: number;
  steer: number;
  hp: number;
  /** Hero id of the driver, "" when parked. */
  driver: string;
  wrecked: boolean;
  flipped: boolean;
}

export interface MachineView {
  id: string;
  kind: MachineKind;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  hp: number;
  maxHp: number;
  flags: number;
}

export interface ProjView {
  id: number;
  /** "<hero>:<slot>" or "m:<machine>". */
  key: string;
  owner: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
}

export interface AreaView {
  id: number;
  key: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  /** Seconds remaining. */
  left: number;
}

export type MatchPhase = "playing" | "ended";

export interface MatchView {
  mode: ModeId;
  difficulty: Difficulty;
  phase: MatchPhase;
  elapsed: number;
  /** -1 = no limit. */
  timeLeft: number;
  wave: number;
  waves: number;
  /** Siege shared respawns (-1 = unlimited). */
  lives: number;
  /** Seconds until the next siege wave (0 while a wave is active). */
  intermission: number;
  team0: number;
  team1: number;
  koLimit: number;
  endReason: string;
  winner: string;
}

export type SimEvent =
  | { t: "cast"; id: string; hero: HeroId; slot: Slot; x: number; y: number; z: number; tx: number; ty: number; tz: number }
  | { t: "hit"; target: string; by: string; dmg: number; x: number; y: number; z: number }
  | { t: "ko"; victim: string; victimName: string; killer: string; killerName: string; assists: string[]; machine?: MachineKind }
  | { t: "respawn"; id: string; x: number; y: number; z: number }
  | { t: "explode"; key: string; x: number; y: number; z: number; r: number }
  | { t: "beam"; key: string; by: string; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }
  | { t: "blink"; id: string; x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }
  | { t: "heal"; id: string; amount: number; x: number; y: number; z: number }
  | { t: "impulse"; id: string; x: number; y: number; z: number }
  | { t: "credit"; id: string; amount: number; reason: string }
  | { t: "wave"; wave: number; total: number; count: number }
  | { t: "waveClear"; wave: number }
  | { t: "boss"; id: string; x: number; z: number }
  | { t: "denied"; id: string; slot: Slot; reason: string }
  | { t: "matchEnd"; reason: string; winner: string }
  /** A structure was hit (decals, debris). */
  | { t: "structHit"; root: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; dmg: number }
  | { t: "collapse"; root: number; by: string }
  | { t: "rebuild"; root: number }
  | { t: "car"; car: number; what: "enter" | "exit" | "explode" | "flood" | "crash" | "ram" | "respawn"; id: string; x: number; y: number; z: number; amount: number }
  /** Car impulse for a human driver (their client simulates the car). */
  | { t: "carImpulse"; id: string; x: number; y: number; z: number; spin: number }
  /** A pedestrian was killed (by may be "" for accidents). */
  | { t: "civ"; id: number; what: "die"; by: string; x: number; y: number; z: number };

export interface ResultPlayer {
  id: string;
  name: string;
  hero: HeroId;
  team: number;
  bot: boolean;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  earned: number;
}

export interface MatchResult {
  mode: ModeId;
  difficulty: Difficulty;
  reason: string;
  winner: string;
  /** Siege / coop: did the players win? */
  success: boolean;
  wave: number;
  team0: number;
  team1: number;
  players: ResultPlayer[];
}
