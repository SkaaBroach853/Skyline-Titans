// Game modes, difficulty levels and the rogue-machine enemies that populate
// the city. All values here are data consumed by the shared simulation.

export type ModeId = "freeroam" | "deathmatch" | "team" | "siege";
export type Difficulty = "easy" | "medium" | "hard" | "extreme";
export const DIFFICULTIES: readonly Difficulty[] = ["easy", "medium", "hard", "extreme"];
export const MODE_IDS: readonly ModeId[] = ["freeroam", "deathmatch", "team", "siege"];

export interface ModeConfig {
  id: ModeId;
  label: string;
  desc: string;
  /** Seconds; 0 = no limit. */
  timeLimit: number;
  /** KOs to win (players or teams); 0 = none. */
  koLimit: number;
  teams: boolean;
  /** Players can damage other players. */
  pvp: boolean;
  /** AI hero opponents fill the room up to this many heroes. */
  botFill: number;
  /** Roaming machines kept alive in the city (before difficulty scaling). */
  machines: number;
  waves: number;
}

export const MODES: Record<ModeId, ModeConfig> = {
  freeroam: {
    id: "freeroam",
    label: "FREE ROAM",
    desc: "The whole city is yours. Hunt rogue machines, take on the Warden mech and fight anyone you meet. Never ends.",
    timeLimit: 0,
    koLimit: 0,
    teams: false,
    pvp: true,
    botFill: 3,
    machines: 14,
    waves: 0,
  },
  deathmatch: {
    id: "deathmatch",
    label: "DEATHMATCH",
    desc: "Every hero for themselves. First to 20 knockouts, or the top score after 8 minutes, wins.",
    timeLimit: 480,
    koLimit: 20,
    teams: false,
    pvp: true,
    botFill: 6,
    machines: 0,
    waves: 0,
  },
  team: {
    id: "team",
    label: "TEAM BATTLE",
    desc: "Two squads, one skyline. First team to 30 knockouts, or the leader after 10 minutes, wins.",
    timeLimit: 600,
    koLimit: 30,
    teams: true,
    pvp: true,
    botFill: 8,
    machines: 0,
    waves: 0,
  },
  siege: {
    id: "siege",
    label: "SIEGE",
    desc: "Co-op: hold the city against ten waves of machines, ending in Warden mechs. AI defenders fill empty slots; the team shares a pool of respawns.",
    timeLimit: 0,
    koLimit: 0,
    teams: false,
    pvp: false,
    botFill: 4,
    machines: 0,
    waves: 10,
  },
};

export interface DifficultyConfig {
  id: Difficulty;
  label: string;
  desc: string;
  /** Bot aim error (radians, standard deviation). */
  aimError: number;
  /** Seconds before a bot reacts to a new target. */
  reaction: number;
  /** How often bots use abilities (0..1). */
  aggression: number;
  enemyHp: number;
  enemyDamage: number;
  enemyCount: number;
  /** Multiplier on every credit reward. */
  credits: number;
}

export const DIFFICULTY: Record<Difficulty, DifficultyConfig> = {
  easy: { id: "easy", label: "EASY", desc: "Slow, inaccurate enemies. Reduced credit rewards.", aimError: 0.16, reaction: 0.9, aggression: 0.35, enemyHp: 0.7, enemyDamage: 0.55, enemyCount: 0.6, credits: 0.75 },
  medium: { id: "medium", label: "MEDIUM", desc: "A fair fight.", aimError: 0.08, reaction: 0.5, aggression: 0.6, enemyHp: 1, enemyDamage: 1, enemyCount: 1, credits: 1 },
  hard: { id: "hard", label: "HARD", desc: "Accurate, aggressive enemies in larger numbers. +40% credits.", aimError: 0.04, reaction: 0.3, aggression: 0.8, enemyHp: 1.35, enemyDamage: 1.3, enemyCount: 1.4, credits: 1.4 },
  extreme: { id: "extreme", label: "EXTREME", desc: "Relentless, deadly and everywhere. Double credits.", aimError: 0.018, reaction: 0.15, aggression: 1, enemyHp: 1.8, enemyDamage: 1.6, enemyCount: 1.9, credits: 2 },
};

export type MachineKind = "drone" | "trooper" | "brute" | "warden";

export interface MachineConfig {
  kind: MachineKind;
  name: string;
  hp: number;
  radius: number;
  height: number;
  speed: number;
  flying: boolean;
  /** Attack range (m). */
  range: number;
  damage: number;
  /** Seconds between attacks. */
  fireRate: number;
  /** Projectile speed; 0 = melee. */
  projSpeed: number;
  credits: number;
  color: string;
}

export const MACHINES: Record<MachineKind, MachineConfig> = {
  drone: { kind: "drone", name: "Hunter Drone", hp: 70, radius: 0.9, height: 0.8, speed: 15, flying: true, range: 55, damage: 9, fireRate: 1.1, projSpeed: 70, credits: 20, color: "#d9452b" },
  trooper: { kind: "trooper", name: "Riot Trooper", hp: 120, radius: 0.5, height: 2.1, speed: 7.5, flying: false, range: 60, damage: 11, fireRate: 0.9, projSpeed: 85, credits: 30, color: "#c9a13a" },
  brute: { kind: "brute", name: "Crusher Bot", hp: 320, radius: 1.1, height: 3.4, speed: 7, flying: false, range: 4.5, damage: 38, fireRate: 1.4, projSpeed: 0, credits: 65, color: "#8a8f99" },
  warden: { kind: "warden", name: "Warden Mech", hp: 2400, radius: 3, height: 9, speed: 5, flying: false, range: 110, damage: 30, fireRate: 1.6, projSpeed: 60, credits: 450, color: "#ff3b3b" },
};

export interface WaveSpec {
  drone: number;
  trooper: number;
  brute: number;
  warden: number;
}

/** Siege wave composition (before difficulty scaling). */
export function siegeWave(n: number): WaveSpec {
  return {
    drone: 3 + n * 2,
    trooper: 2 + Math.floor(n * 1.5),
    brute: n >= 3 ? Math.floor((n - 1) / 2) : 0,
    warden: n === 5 ? 1 : n === 10 ? 2 : 0,
  };
}

export interface MatchSettings {
  mode: ModeId;
  difficulty: Difficulty;
  seed: number;
}
