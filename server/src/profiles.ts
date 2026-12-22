// Player profiles: credits, owned heroes and progression, keyed by a random
// client token. Credits only ever change on the server (match rewards and
// purchases), so a client cannot grant itself credits or heroes.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CREDITS, HEROES, STARTER_HEROES, isHeroId, levelForXp, sanitizeName, type HeroId, type ProfileView } from "@st/shared";

export interface Profile {
  name: string;
  credits: number;
  owned: HeroId[];
  xp: number;
  matches: number;
  kos: number;
  created: number;
  updated: number;
}

const TOKEN_RE = /^[a-f0-9]{32}$/;
const MAX_PROFILES = 50000;

export class ProfileStore {
  private map = new Map<string, Profile>();
  private timer: NodeJS.Timeout | null = null;

  constructor(readonly file: string) {
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, Profile>;
        for (const [token, p] of Object.entries(raw)) {
          if (!TOKEN_RE.test(token) || !p || typeof p !== "object") continue;
          this.map.set(token, {
            name: sanitizeName(p.name),
            credits: Math.max(0, Math.floor(Number(p.credits) || 0)),
            owned: [...new Set([...STARTER_HEROES, ...(Array.isArray(p.owned) ? p.owned.filter(isHeroId) : [])])],
            xp: Math.max(0, Math.floor(Number(p.xp) || 0)),
            matches: Math.max(0, Math.floor(Number(p.matches) || 0)),
            kos: Math.max(0, Math.floor(Number(p.kos) || 0)),
            created: Number(p.created) || Date.now(),
            updated: Number(p.updated) || Date.now(),
          });
        }
      }
    } catch (err) {
      console.warn(`[titans] could not read profiles from ${file}: ${String(err)}`);
    }
  }

  static validToken(t: unknown): t is string {
    return typeof t === "string" && TOKEN_RE.test(t);
  }

  get(token: string): Profile | undefined {
    return this.map.get(token);
  }

  /** Get or create the profile for a token, updating the display name. */
  ensure(token: string, name?: unknown): Profile {
    let p = this.map.get(token);
    if (!p) {
      if (this.map.size >= MAX_PROFILES) this.evictOldest();
      p = { name: sanitizeName(name), credits: CREDITS.START, owned: [...STARTER_HEROES], xp: 0, matches: 0, kos: 0, created: Date.now(), updated: Date.now() };
      this.map.set(token, p);
      this.save();
    } else if (name !== undefined) {
      const n = sanitizeName(name);
      if (n !== p.name) {
        p.name = n;
        this.save();
      }
    }
    return p;
  }

  owns(token: string, hero: HeroId) {
    return !!this.map.get(token)?.owned.includes(hero);
  }

  /** Server-side reward (credits also count as XP). */
  grant(token: string, amount: number) {
    const p = this.map.get(token);
    if (!p || !(amount > 0)) return;
    const a = Math.floor(amount);
    p.credits += a;
    p.xp += a;
    p.updated = Date.now();
    this.save();
  }

  addKo(token: string) {
    const p = this.map.get(token);
    if (!p) return;
    p.kos++;
    this.save();
  }

  addMatch(token: string) {
    const p = this.map.get(token);
    if (!p) return;
    p.matches++;
    this.save();
  }

  buy(token: string, hero: unknown): { ok: true; profile: Profile } | { ok: false; error: string } {
    const p = this.map.get(token);
    if (!p) return { ok: false, error: "Unknown profile" };
    if (!isHeroId(hero)) return { ok: false, error: "Unknown hero" };
    if (p.owned.includes(hero)) return { ok: false, error: "Already unlocked" };
    const price = HEROES[hero].price;
    if (p.credits < price) return { ok: false, error: `Not enough credits (need ${price - p.credits} more)` };
    p.credits -= price;
    p.owned.push(hero);
    p.updated = Date.now();
    this.save();
    return { ok: true, profile: p };
  }

  view(p: Profile): ProfileView {
    return { name: p.name, credits: p.credits, owned: [...p.owned], xp: p.xp, level: levelForXp(p.xp), matches: p.matches, kos: p.kos };
  }

  /** Debounced atomic write. */
  save() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 1500);
    this.timer.unref?.();
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)));
      renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`[titans] could not save profiles: ${String(err)}`);
    }
  }

  private evictOldest() {
    let oldest: string | null = null;
    let t = Infinity;
    for (const [k, p] of this.map) if (p.updated < t) {
      t = p.updated;
      oldest = k;
    }
    if (oldest) this.map.delete(oldest);
  }
}

let store: ProfileStore | null = null;
/** Process-wide store; TITANS_DATA overrides the file location. */
export function getProfiles(): ProfileStore {
  if (!store) {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = process.env.TITANS_DATA || path.resolve(here, "../data/profiles.json");
    store = new ProfileStore(file);
  }
  return store;
}
