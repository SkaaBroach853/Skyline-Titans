// HTTP API + Colyseus connection helpers for the SKYLINE TITANS server, and
// the player's profile token. The token is a random secret kept in
// localStorage; the server keys credits and unlocked heroes by it.
import { Client, type Room } from "@colyseus/sdk";
import { NET, type JoinOptions, type ProfileView, type PublicRoomInfo } from "@st/shared";
import { useSyncExternalStore } from "react";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NetRoom = Room<any, any>;

/** HTTP base URL of the game server. */
export function serverUrl(): string {
  const env = import.meta.env.VITE_TITANS_SERVER as string | undefined;
  if (env) return env.replace(/\/$/, "");
  const qp = new URLSearchParams(location.search).get("server");
  if (qp) return qp.replace(/\/$/, "");
  // Vite dev / preview servers: the game server runs beside them on its own port.
  if (location.port === "5180" || location.port === "4180") return `${location.protocol}//${location.hostname}:${NET.DEFAULT_PORT}`;
  return location.origin;
}

const TOKEN_KEY = "st-token";
export function getToken(): string {
  let t = "";
  try {
    t = localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    // ignore
  }
  if (!/^[a-f0-9]{32}$/.test(t)) {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    t = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
    try {
      localStorage.setItem(TOKEN_KEY, t);
    } catch {
      // private mode: token lives for this session only
    }
  }
  return t;
}

async function http<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${serverUrl()}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new Error("Cannot reach the game server. Is it running? (npm run dev:titans)");
  }
  if (!res.ok) {
    const b = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(b.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function checkServer(): Promise<boolean> {
  try {
    return !!(await http<{ ok: boolean }>("/api/health")).ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Profile store (React-subscribable)
// ---------------------------------------------------------------------------
let profile: ProfileView | null = null;
const listeners = new Set<() => void>();
function setProfile(p: ProfileView | null) {
  profile = p;
  for (const l of listeners) l();
}
export function getProfile() {
  return profile;
}
export function useProfile(): ProfileView | null {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => profile,
  );
}
/** Server pushes (credits earned in a match) land here. */
export function applyProfile(p: ProfileView) {
  setProfile(p);
}

export async function loadProfile(name?: string): Promise<ProfileView> {
  const p = await http<ProfileView>("/api/profile", { token: getToken(), name });
  setProfile(p);
  return p;
}

export async function buyHero(hero: string): Promise<ProfileView> {
  const p = await http<ProfileView>("/api/buy", { token: getToken(), hero });
  setProfile(p);
  return p;
}

export function listRooms(): Promise<PublicRoomInfo[]> {
  return http<PublicRoomInfo[]>("/api/rooms");
}

export function normalizeCode(code: string) {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, NET.ROOM_CODE_LENGTH);
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------
let sdk: Client | null = null;
function client() {
  if (!sdk) sdk = new Client(serverUrl());
  return sdk;
}

function friendly(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/not found|invalid room|no rooms found/i.test(msg)) return new Error("Room not found. Check the code and try again.");
  if (/locked|full|maxClients/i.test(msg)) return new Error("That room is full.");
  if (/fetch|network|ECONNREFUSED|Failed|offline|websocket|reach/i.test(msg)) return new Error("Cannot reach the game server. Is it running? (npm run dev:titans)");
  return new Error(msg);
}

export type JoinKind = { kind: "create"; private: boolean } | { kind: "quick" } | { kind: "code"; code: string };

export async function joinRoom(how: JoinKind, opts: Omit<JoinOptions, "token">): Promise<NetRoom> {
  const o: JoinOptions = { ...opts, token: getToken() };
  try {
    if (how.kind === "create") return await client().create(NET.ROOM_NAME, { ...o, private: how.private });
    if (how.kind === "quick") return await client().joinOrCreate(NET.ROOM_NAME, o);
    const c = normalizeCode(how.code);
    if (c.length !== NET.ROOM_CODE_LENGTH) throw new Error(`Room codes have ${NET.ROOM_CODE_LENGTH} characters.`);
    const info = await http<{ full: boolean }>(`/api/rooms/${c}`);
    if (info.full) throw new Error("That room is full.");
    return await client().joinById(c, o);
  } catch (e) {
    throw friendly(e);
  }
}
