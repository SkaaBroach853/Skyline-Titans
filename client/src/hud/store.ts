// HUD state shared between the game loop (writer) and React (reader).
// The game mutates a draft and publishes an immutable snapshot at ~12 Hz;
// events such as kill-feed entries publish immediately.
import { useSyncExternalStore } from "react";
import type { Difficulty, HeroId, MatchResult, ModeId, MoveMode, Slot } from "@st/shared";

export interface MeHud {
  id: string;
  name: string;
  hero: HeroId;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawn: number;
  ult: number;
  flags: number;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  earned: number;
  team: number;
  mode: MoveMode;
  speed: number;
  altitude: number;
  charge: number;
}

export interface ScoreRow {
  id: string;
  name: string;
  hero: HeroId;
  team: number;
  bot: boolean;
  kills: number;
  deaths: number;
  assists: number;
  score: number;
  me: boolean;
  alive: boolean;
  level: number;
  connected: boolean;
}

export interface FeedItem {
  id: number;
  killer: string;
  killerHero: HeroId | null;
  killerTeam: number;
  victim: string;
  victimHero: HeroId | null;
  victimTeam: number;
  machine: boolean;
  mine: boolean;
  meVictim: boolean;
  at: number;
}

export interface Toast {
  id: number;
  text: string;
  amount: number;
  at: number;
}

export interface Banner {
  id: number;
  title: string;
  sub: string;
  tone: "gold" | "red" | "cyan" | "green";
  at: number;
  duration: number;
}

export interface ChatLine {
  id: number;
  kind: "join" | "leave" | "chat" | "info" | "system";
  name?: string;
  text: string;
  team?: number;
  at: number;
}

export interface MatchHud {
  mode: ModeId;
  difficulty: Difficulty;
  phase: string;
  timeLeft: number;
  elapsed: number;
  wave: number;
  waves: number;
  lives: number;
  intermission: number;
  team0: number;
  team1: number;
  koLimit: number;
  winner: string;
  endReason: string;
  restartIn: number;
  round: number;
}

export interface HudSnapshot {
  code: string;
  isPrivate: boolean;
  me: MeHud | null;
  cds: Record<Slot, { left: number; total: number }>;
  match: MatchHud | null;
  credits: number;
  players: ScoreRow[];
  feed: FeedItem[];
  toasts: Toast[];
  banner: Banner | null;
  chat: ChatLine[];
  result: MatchResult | null;
  machines: number;
  boss: { name: string; hp: number; maxHp: number } | null;
  hitMarkerAt: number;
  killMarkerAt: number;
  damageAt: number;
  locked: boolean;
  fps: number;
  drawCalls: number;
  showBoard: boolean;
  showHeroes: boolean;
  chatOpen: boolean;
  paused: boolean;
  disconnected: string;
  /** Set while the local hero drives a car. */
  drive: DriveHud | null;
  /** Context prompt near the crosshair ("G  DRIVE", launch pad hint…). */
  prompt: string;
  /** True above the edge of space. */
  space: boolean;
}

export interface DriveHud {
  speed: number;
  hp: number;
  maxHp: number;
  nitro: boolean;
  gear: string;
}

const EMPTY_CDS = { primary: { left: 0, total: 1 }, secondary: { left: 0, total: 1 }, skill: { left: 0, total: 1 }, ultimate: { left: 0, total: 1 }, power: { left: 0, total: 1 } };

export function emptyHud(): HudSnapshot {
  return {
    code: "",
    isPrivate: false,
    me: null,
    cds: EMPTY_CDS,
    match: null,
    credits: 0,
    players: [],
    feed: [],
    toasts: [],
    banner: null,
    chat: [],
    result: null,
    machines: 0,
    boss: null,
    hitMarkerAt: 0,
    killMarkerAt: 0,
    damageAt: 0,
    locked: false,
    fps: 60,
    drawCalls: 0,
    showBoard: false,
    showHeroes: false,
    chatOpen: false,
    paused: false,
    disconnected: "",
    drive: null,
    prompt: "",
    space: false,
  };
}

export class HudStore {
  private snap: HudSnapshot = emptyHud();
  draft: HudSnapshot = emptyHud();
  private listeners = new Set<() => void>();
  private nextId = 1;

  id() {
    return this.nextId++;
  }

  publish() {
    this.snap = { ...this.draft };
    for (const l of this.listeners) l();
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  get = () => this.snap;
}

export function useHud(store: HudStore): HudSnapshot {
  return useSyncExternalStore(store.subscribe, store.get);
}
