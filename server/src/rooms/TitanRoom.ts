// Authoritative SKYLINE TITANS room. The match runs from the moment the room
// is created (drop-in open world). Clients send their predicted pose and
// ability casts; the server validates movement, resolves every ability, hit,
// knockout and credit reward in the shared Match simulation, and syncs the
// result back. When a match ends the results are shown and a new one starts.
import { Room, matchMaker, type Client } from "@colyseus/core";
import {
  C2S,
  DIFFICULTIES,
  HEROES,
  MODE_IDS,
  Match,
  NET,
  S2C,
  ALL_SLOTS,
  decodePose,
  CollisionWorld,
  isHeroId,
  levelForXp,
  sanitizeName,
  type CastMsg,
  type Difficulty,
  type HeroId,
  type JoinOptions,
  type MatchResult,
  type ModeId,
  type SimEvent,
  type Slot,
} from "@st/shared";
import { ProfileStore, getProfiles } from "../profiles";
import { AreaState, CivState, HeroState, MachineState, MatchState, ProjState, RoomState, VehicleState } from "./schema";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RECONNECT_SECONDS = 20;
/** Results screen length before the next match starts. */
const RESTART_SECONDS = 14;
const POSE_BURST = 15;
const POSE_RATE = NET.INPUT_HZ * 2;
const CAST_BURST = 12;
const CAST_RATE = 14;
const CHAT_INTERVAL_MS = 600;
const CORRECTION_INTERVAL_MS = 150;
const HERO_SWITCH_MS = 2500;

export interface RoomMetadata {
  code: string;
  mode: ModeId;
  difficulty: Difficulty;
  host: string;
  humans: number;
}

export interface NoticeMsg {
  kind: "join" | "leave" | "chat" | "info";
  text: string;
  name?: string;
}

interface ClientMeta {
  token: string;
  hero: HeroId;
  poseTokens: number;
  castTokens: number;
  tokenAt: number;
  lastPoseAt: number;
  lastChat: number;
  lastCorrection: number;
  lastSwitch: number;
  lastCar: number;
}

async function generateCode(): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < NET.ROOM_CODE_LENGTH; i++) code += CODE_ALPHABET[(Math.random() * CODE_ALPHABET.length) | 0];
    const taken = await matchMaker.query({ roomId: code });
    if (taken.length === 0) return code;
  }
  throw new Error("could not allocate a room code");
}

export class TitanRoom extends Room<{ state: RoomState; metadata: RoomMetadata }> {
  maxClients = NET.MAX_PLAYERS;
  patchRate = NET.PATCH_MS;
  state = new RoomState();

  sim!: Match;
  mode: ModeId = "freeroam";
  difficulty: Difficulty = "medium";
  lastResult: MatchResult | null = null;
  private meta = new Map<string, ClientMeta>();
  private restartAt = 0;
  private structLevels = new Map<number, number>();
  private profiles: ProfileStore = getProfiles();

  async onCreate(options: Partial<JoinOptions> = {}) {
    this.roomId = await generateCode();
    this.mode = MODE_IDS.includes(options.mode as ModeId) ? (options.mode as ModeId) : "freeroam";
    this.difficulty = DIFFICULTIES.includes(options.difficulty as Difficulty) ? (options.difficulty as Difficulty) : "medium";
    if (!this.state.match) this.state.match = new MatchState();
    this.state.code = this.roomId;
    this.state.isPrivate = !!options.private;
    if (this.state.isPrivate) await this.setPrivate(true);
    this.newMatch();

    this.onMessage(C2S.POSE, (client, msg: unknown) => this.handlePose(client, msg));
    this.onMessage(C2S.CAST, (client, msg: CastMsg) => this.handleCast(client, msg));
    this.onMessage(C2S.HERO, (client, hero: unknown) => this.handleHero(client, hero));
    this.onMessage(C2S.CHAT, (client, text: unknown) => this.handleChat(client, text));
    this.onMessage(C2S.CAR, (client, msg: unknown) => this.handleCar(client, msg));
    this.onMessage("*", () => {});

    this.setSimulationInterval((dtMs) => this.tick(dtMs), 1000 / NET.SERVER_TICK_HZ);
    await this.publishMetadata();
  }

  // -------------------------------------------------------------------------
  // Membership
  // -------------------------------------------------------------------------
  onJoin(client: Client, options: Partial<JoinOptions> = {}) {
    if (!ProfileStore.validToken(options.token)) throw new Error("A player profile is required to join.");
    const profile = this.profiles.ensure(options.token, options.name);
    const wanted = isHeroId(options.hero) ? options.hero : "aegis";
    const hero: HeroId = profile.owned.includes(wanted) ? wanted : profile.owned[0];
    const name = this.uniqueName(sanitizeName(options.name ?? profile.name));
    this.meta.set(client.sessionId, {
      token: options.token,
      hero,
      poseTokens: POSE_BURST,
      castTokens: CAST_BURST,
      tokenAt: Date.now(),
      lastPoseAt: 0,
      lastChat: 0,
      lastCorrection: 0,
      lastSwitch: 0,
      lastCar: 0,
    });
    if (this.state.match.phase === "playing") this.sim.addHero(client.sessionId, name, hero, { level: levelForXp(profile.xp) });
    else this.pendingNames.set(client.sessionId, name);
    if (!this.state.hostId || !this.meta.has(this.state.hostId)) this.state.hostId = client.sessionId;
    this.syncState();
    client.send(S2C.PROFILE, this.profiles.view(profile));
    this.notice({ kind: "join", text: `${name} entered the city`, name }, client);
    void this.publishMetadata();
  }

  private pendingNames = new Map<string, string>();

  onDrop(client: Client) {
    const h = this.state.heroes.get(client.sessionId);
    if (h) {
      h.connected = false;
      this.notice({ kind: "info", text: `${h.name} lost connection…`, name: h.name });
    }
    const pending = this.allowReconnection(client, RECONNECT_SECONDS) as unknown as { catch?: (fn: () => void) => void };
    pending.catch?.(() => {});
  }

  onReconnect(client: Client) {
    const h = this.state.heroes.get(client.sessionId);
    if (h) h.connected = true;
  }

  onLeave(client: Client) {
    const name = this.state.heroes.get(client.sessionId)?.name ?? this.pendingNames.get(client.sessionId) ?? "A hero";
    this.sim.removeHero(client.sessionId);
    this.state.heroes.delete(client.sessionId);
    this.meta.delete(client.sessionId);
    this.pendingNames.delete(client.sessionId);
    this.notice({ kind: "leave", text: `${name} left the city`, name });
    if (this.state.hostId === client.sessionId) this.state.hostId = [...this.meta.keys()][0] ?? "";
    void this.publishMetadata();
  }

  onDispose() {
    this.profiles.flush();
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------
  private refill(meta: ClientMeta) {
    const now = Date.now();
    const el = (now - meta.tokenAt) / 1000;
    meta.tokenAt = now;
    meta.poseTokens = Math.min(POSE_BURST, meta.poseTokens + el * POSE_RATE);
    meta.castTokens = Math.min(CAST_BURST, meta.castTokens + el * CAST_RATE);
    return now;
  }

  private handlePose(client: Client, raw: unknown) {
    const meta = this.meta.get(client.sessionId);
    const p = this.sim.heroes.get(client.sessionId);
    if (!meta || !p) return;
    const now = this.refill(meta);
    if (meta.poseTokens < 1) return;
    meta.poseTokens -= 1;
    const pose = decodePose(raw);
    if (!pose || !p.alive || this.sim.match.phase !== "playing") return;
    // Poses predicted before the latest (re)spawn are stale.
    if (pose.epoch !== p.epoch) return;
    const dt = meta.lastPoseAt ? Math.min(0.5, Math.max(0.02, (now - meta.lastPoseAt) / 1000)) : 0.05;
    meta.lastPoseAt = now;
    const v = this.sim.validatePose(p, pose.x, pose.y, pose.z, dt);
    this.sim.setPose(client.sessionId, { ...pose, x: v.x, y: v.y, z: v.z });
    if (v.corrected && now - meta.lastCorrection > CORRECTION_INTERVAL_MS) {
      meta.lastCorrection = now;
      client.send(S2C.CORRECT, { x: v.x, y: v.y, z: v.z, hard: false });
    }
  }

  private handleCast(client: Client, msg: CastMsg) {
    const meta = this.meta.get(client.sessionId);
    if (!meta || !msg || typeof msg !== "object") return;
    this.refill(meta);
    if (meta.castTokens < 1) return;
    meta.castTokens -= 1;
    if (!ALL_SLOTS.includes(msg.slot as Slot)) return;
    const x = Number(msg.x);
    const y = Number(msg.y);
    const z = Number(msg.z);
    if (![x, y, z].every(Number.isFinite)) return;
    // Apply the pose the client cast from (validated like any other pose).
    if (msg.pose) this.handlePose(client, msg.pose);
    this.sim.cast(client.sessionId, msg.slot, x, y, z);
  }

  private handleHero(client: Client, hero: unknown) {
    const meta = this.meta.get(client.sessionId);
    if (!meta || !isHeroId(hero)) return;
    const now = Date.now();
    if (now - meta.lastSwitch < HERO_SWITCH_MS) {
      client.send(S2C.NOTICE, { kind: "info", text: "Wait a moment before switching again." } satisfies NoticeMsg);
      return;
    }
    if (!this.profiles.owns(meta.token, hero)) {
      client.send(S2C.NOTICE, { kind: "info", text: `${HEROES[hero].name} is locked. Unlock it in the Hero Vault.` } satisfies NoticeMsg);
      return;
    }
    meta.lastSwitch = now;
    meta.hero = hero;
    this.sim.switchHero(client.sessionId, hero);
  }

  private handleCar(client: Client, msg: unknown) {
    const meta = this.meta.get(client.sessionId);
    if (!meta || !msg || typeof msg !== "object") return;
    const now = Date.now();
    if (now - meta.lastCar < 350) return;
    meta.lastCar = now;
    if ((msg as { enter?: unknown }).enter === true) this.sim.enterVehicle(client.sessionId);
    else this.sim.exitVehicle(client.sessionId);
  }

  private handleChat(client: Client, text: unknown) {
    const meta = this.meta.get(client.sessionId);
    const h = this.state.heroes.get(client.sessionId);
    if (!meta || !h || typeof text !== "string") return;
    const now = Date.now();
    if (now - meta.lastChat < CHAT_INTERVAL_MS) return;
    meta.lastChat = now;
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 140);
    if (!clean) return;
    this.broadcast(S2C.CHAT, { name: h.name, text: clean, team: h.team });
  }

  // -------------------------------------------------------------------------
  // Match flow
  // -------------------------------------------------------------------------
  private newMatch() {
    const round = (this.state.match.round || 0) + 1;
    this.sim = new Match({ mode: this.mode, difficulty: this.difficulty, seed: (Math.random() * 2 ** 31) >>> 0 }, new CollisionWorld());
    this.state.heroes.clear();
    this.state.machines.clear();
    this.state.projs.clear();
    this.state.areas.clear();
    this.state.vehicles.clear();
    this.state.civs.clear();
    this.state.structures.clear();
    this.state.match.round = round;
    this.state.match.restartIn = 0;
    this.restartAt = 0;
    this.lastResult = null;
    for (const [id, meta] of this.meta) {
      const profile = this.profiles.get(meta.token);
      const name = this.pendingNames.get(id) ?? this.uniqueName(sanitizeName(profile?.name));
      this.sim.addHero(id, name, meta.hero, { level: levelForXp(profile?.xp ?? 0) });
    }
    this.pendingNames.clear();
    this.syncState();
  }

  private tick(dtMs: number) {
    const sim = this.sim;
    const dt = Math.min(0.1, dtMs / 1000);
    if (sim.match.phase === "playing") sim.update(dt);
    const events: SimEvent[] = sim.drainEvents();
    this.handleEconomy(events);
    if (sim.match.phase === "ended") {
      if (!this.restartAt) {
        // The match just ended (however it ended): record it and show results.
        this.lastResult = sim.getResult();
        for (const meta of this.meta.values()) this.profiles.addMatch(meta.token);
        this.restartAt = Date.now() + RESTART_SECONDS * 1000;
        this.syncState();
        this.state.match.restartIn = RESTART_SECONDS;
        if (events.length) this.broadcast(S2C.EVENTS, events, { afterNextPatch: true });
        this.broadcast(S2C.RESULT, this.lastResult, { afterNextPatch: true });
        return;
      }
      const left = Math.max(0, (this.restartAt - Date.now()) / 1000);
      this.state.match.restartIn = Math.ceil(left * 10) / 10;
      if (left <= 0) this.newMatch();
      return;
    }
    this.syncState();
    if (events.length) this.broadcast(S2C.EVENTS, events, { afterNextPatch: true });
  }

  /** Credits and KOs earned in the simulation are written to the players' profiles. */
  private handleEconomy(events: SimEvent[]) {
    const touched = new Set<string>();
    for (const e of events) {
      if (e.t === "credit") {
        const meta = this.meta.get(e.id);
        if (!meta) continue;
        this.profiles.grant(meta.token, e.amount);
        touched.add(e.id);
      } else if (e.t === "ko" && !e.machine) {
        const meta = this.meta.get(e.killer);
        if (meta) {
          this.profiles.addKo(meta.token);
          touched.add(e.killer);
        }
      }
    }
    for (const id of touched) {
      const meta = this.meta.get(id);
      const client = this.clients.find((c) => c.sessionId === id);
      const profile = meta && this.profiles.get(meta.token);
      if (client && profile) client.send(S2C.PROFILE, this.profiles.view(profile));
    }
  }

  /** Copy the simulation into the synchronised schema (only changed values are sent). */
  private syncState() {
    const sim = this.sim;
    const s = this.state;
    const m = s.match;
    const sm = sim.match;
    m.mode = sm.mode;
    m.difficulty = sm.difficulty;
    m.phase = sm.phase;
    m.elapsed = Math.round(sm.elapsed * 10) / 10;
    m.timeLeft = sm.timeLeft < 0 ? -1 : Math.ceil(sm.timeLeft * 10) / 10;
    m.wave = sm.wave;
    m.waves = sm.waves;
    m.lives = sm.lives;
    m.intermission = Math.ceil(sm.intermission * 10) / 10;
    m.team0 = sm.team0;
    m.team1 = sm.team1;
    m.koLimit = sm.koLimit;
    m.endReason = sm.endReason;
    m.winner = sm.winner;

    for (const p of sim.heroes.values()) {
      let h = s.heroes.get(p.id);
      if (!h) {
        h = new HeroState();
        h.name = p.name;
        h.bot = p.bot;
        h.level = p.level;
        s.heroes.set(p.id, h);
      }
      if (h.name !== p.name) h.name = p.name;
      h.hero = p.hero;
      h.team = p.team;
      set(h, "x", p.x, 0.005);
      set(h, "y", p.y, 0.005);
      set(h, "z", p.z, 0.005);
      set(h, "vx", p.vx, 0.05);
      set(h, "vy", p.vy, 0.05);
      set(h, "vz", p.vz, 0.05);
      set(h, "yaw", p.yaw, 0.003);
      set(h, "pitch", p.pitch, 0.003);
      h.mode = p.mode;
      if (p.mode === "swing") {
        set(h, "ax", p.ax, 0.05);
        set(h, "ay", p.ay, 0.05);
        set(h, "az", p.az, 0.05);
      }
      set(h, "hp", p.hp, 0.5);
      h.maxHp = p.maxHp;
      h.alive = p.alive;
      set(h, "respawn", Math.ceil(p.respawn), 0.5);
      h.flags = p.flags;
      set(h, "ult", Math.floor(p.ult), 0.5);
      h.kills = p.kills;
      h.deaths = p.deaths;
      h.assists = p.assists;
      h.score = p.score;
      h.earned = p.earned;
      h.epoch = p.epoch;
      h.vehicle = p.vehicle;
    }
    for (const key of [...s.heroes.keys()]) if (!sim.heroes.has(key)) s.heroes.delete(key);

    for (const mc of sim.machines.values()) {
      let ms = s.machines.get(mc.id);
      if (!ms) {
        ms = new MachineState();
        ms.kind = mc.kind;
        ms.maxHp = mc.maxHp;
        s.machines.set(mc.id, ms);
      }
      set(ms, "x", mc.x, 0.01);
      set(ms, "y", mc.y, 0.01);
      set(ms, "z", mc.z, 0.01);
      set(ms, "vx", mc.vx, 0.1);
      set(ms, "vy", mc.vy, 0.1);
      set(ms, "vz", mc.vz, 0.1);
      set(ms, "yaw", mc.yaw, 0.01);
      set(ms, "hp", mc.hp, 0.5);
      ms.flags = mc.flags;
    }
    for (const key of [...s.machines.keys()]) if (!sim.machines.has(key)) s.machines.delete(key);

    // Cars: parked ones never change, so only moving / damaged cars produce patches.
    for (const v of sim.vehicles) {
      const key = String(v.id);
      let vs = s.vehicles.get(key);
      if (!vs) {
        vs = new VehicleState();
        s.vehicles.set(key, vs);
      }
      set(vs, "x", v.x, 0.01);
      set(vs, "y", v.y, 0.01);
      set(vs, "z", v.z, 0.01);
      set(vs, "yaw", v.yaw, 0.004);
      set(vs, "pitch", v.pitch, 0.01);
      set(vs, "roll", v.roll, 0.01);
      set(vs, "speed", v.speed, 0.1);
      set(vs, "steer", v.steer, 0.05);
      set(vs, "hp", v.hp, 1);
      vs.driver = v.driver;
      vs.wrecked = v.wrecked;
      vs.flipped = v.flipped;
    }

    // Pedestrians (quantised; only changes produce patches)
    for (const c of sim.civs) {
      const key = String(c.id);
      let cs = s.civs.get(key);
      if (!cs) {
        cs = new CivState();
        s.civs.set(key, cs);
      }
      const qx = Math.round(c.x * 10);
      const qy = Math.round(c.y * 10);
      const qz = Math.round(c.z * 10);
      const qyaw = Math.round((((c.yaw / (Math.PI * 2)) % 1) + 1) * 256) & 255;
      if (cs.x !== qx) cs.x = qx;
      if (cs.y !== qy) cs.y = qy;
      if (cs.z !== qz) cs.z = qz;
      if (cs.yaw !== qyaw) cs.yaw = qyaw;
      if (cs.st !== c.st) cs.st = c.st;
      if (cs.kind !== c.kind) cs.kind = c.kind;
    }

    // Structures
    sim.structureLevels(this.structLevels);
    for (const [root, lvl] of this.structLevels) {
      const key = String(root);
      if (s.structures.get(key) !== lvl) s.structures.set(key, lvl);
    }
    for (const key of [...s.structures.keys()]) if (!this.structLevels.has(Number(key))) s.structures.delete(key);

    for (const pr of sim.projs.values()) {
      const key = String(pr.id);
      let ps = s.projs.get(key);
      if (!ps) {
        ps = new ProjState();
        ps.key = pr.key;
        ps.owner = pr.owner;
        ps.r = pr.r;
        ps.x = pr.x;
        ps.y = pr.y;
        ps.z = pr.z;
        s.projs.set(key, ps);
      }
      // Projectiles are extrapolated from velocity on the client: coarse positions suffice.
      set(ps, "x", pr.x, 0.5);
      set(ps, "y", pr.y, 0.5);
      set(ps, "z", pr.z, 0.5);
      set(ps, "vx", pr.vx, 0.5);
      set(ps, "vy", pr.vy, 0.5);
      set(ps, "vz", pr.vz, 0.5);
    }
    for (const key of [...s.projs.keys()]) if (!sim.projs.has(Number(key))) s.projs.delete(key);

    for (const a of sim.areas.values()) {
      const key = String(a.id);
      let as = s.areas.get(key);
      if (!as) {
        as = new AreaState();
        as.key = a.key;
        as.x = a.x;
        as.y = a.y;
        as.z = a.z;
        as.radius = a.radius;
        s.areas.set(key, as);
      }
      set(as, "left", a.left, 0.25);
    }
    for (const key of [...s.areas.keys()]) if (!sim.areas.has(Number(key))) s.areas.delete(key);
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  private notice(n: NoticeMsg, except?: Client) {
    this.broadcast(S2C.NOTICE, n, except ? { except } : undefined);
  }

  private uniqueName(name: string): string {
    // Real players' names win: an AI hero holding the same name is renamed.
    this.sim.freeName(name);
    const taken = new Set([...this.sim.heroes.values()].filter((p) => !p.bot).map((p) => p.name.toLowerCase()));
    for (const n of this.pendingNames.values()) taken.add(n.toLowerCase());
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const n = `${name.slice(0, 13)}-${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return `${name.slice(0, 10)}-${(Math.random() * 1e4) | 0}`;
  }

  private async publishMetadata() {
    const host = this.state.heroes.get(this.state.hostId)?.name ?? "";
    try {
      await this.setMetadata({ code: this.roomId, mode: this.mode, difficulty: this.difficulty, host, humans: this.meta.size });
    } catch {
      // Room may be disposing; metadata is best-effort.
    }
  }
}

/** Assign a numeric schema field only when it moved more than `eps`. */
function set<T extends object, K extends keyof T>(obj: T, key: K, value: number, eps: number) {
  const cur = obj[key] as unknown as number;
  if (!(Math.abs(cur - value) <= eps)) (obj as Record<K, number>)[key] = value;
}
