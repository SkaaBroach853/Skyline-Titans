// End-to-end SKYLINE TITANS room test: a real Colyseus server and real SDK
// clients over WebSockets. Covers profile-gated joins, private rooms and join
// by code, hero ownership, pose validation with spawn epochs, server-resolved
// combat, credits written to the profile store, purchases and match restart.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

process.env.TITANS_DATA = path.join(mkdtempSync(path.join(os.tmpdir(), "titans-")), "profiles.json");

const { Server, matchMaker } = await import("@colyseus/core");
const { WebSocketTransport } = await import("@colyseus/ws-transport");
const { Client } = await import("@colyseus/sdk");
const shared = await import("@st/shared");
const { C2S, CREDITS, HEROES, NET, S2C, encodePose } = shared;
const { TitanRoom } = await import("../src/rooms/TitanRoom");
const { getProfiles } = await import("../src/profiles");
type SimEvent = import("@st/shared").SimEvent;
type ProfileView = import("@st/shared").ProfileView;
type TitanRoomT = import("../src/rooms/TitanRoom").TitanRoom;

const PORT = 3900 + Math.floor(Math.random() * 300);
const endpoint = `ws://127.0.0.1:${PORT}`;
let server: InstanceType<typeof Server>;

before(async () => {
  server = new Server({ transport: new WebSocketTransport() });
  server.define(NET.ROOM_NAME, TitanRoom).filterBy(["mode", "difficulty"]);
  await server.listen(PORT, "127.0.0.1");
});

after(async () => {
  await server.gracefullyShutdown(false);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | undefined | false | null, timeout = 10000, what = "condition"): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const token = () => randomBytes(16).toString("hex");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRoom = import("@colyseus/sdk").Room<any, any>;
function collect(room: AnyRoom) {
  const events: SimEvent[] = [];
  const profiles: ProfileView[] = [];
  const fixes: { x: number; y: number; z: number }[] = [];
  const notices: { kind: string; text: string }[] = [];
  room.onMessage(S2C.EVENTS, (e: SimEvent[]) => events.push(...e));
  room.onMessage(S2C.PROFILE, (p: ProfileView) => profiles.push(p));
  room.onMessage(S2C.CORRECT, (f: { x: number; y: number; z: number }) => fixes.push(f));
  room.onMessage(S2C.NOTICE, (n: { kind: string; text: string }) => notices.push(n));
  room.onMessage(S2C.RESULT, () => {});
  room.onMessage(S2C.CHAT, () => {});
  return { events, profiles, fixes, notices };
}

test("joining requires a profile token", async () => {
  const c = new Client(endpoint);
  await assert.rejects(() => c.create(NET.ROOM_NAME, { name: "NoToken", hero: "aegis", private: true }));
});

test("private room: join by code, ownership, pose validation, combat, credits, shop, restart", async () => {
  const ta = token();
  const tb = token();
  const a = new Client(endpoint);
  const b = new Client(endpoint);
  // A asks for a locked hero: the server falls back to an owned starter.
  const ra: AnyRoom = await a.create(NET.ROOM_NAME, { token: ta, name: "Alpha", hero: "solara", mode: "deathmatch", difficulty: "easy", private: true });
  const ca = collect(ra);
  await until(() => ra.state?.code, 4000, "state");
  assert.equal(ra.roomId.length, NET.ROOM_CODE_LENGTH);
  assert.equal(ra.state.isPrivate, true);
  const listed = (await matchMaker.query({ name: NET.ROOM_NAME })).filter((r) => !r.private);
  assert.equal(listed.find((r) => r.roomId === ra.roomId), undefined, "private rooms are unlisted");
  const ha = await until(() => ra.state?.heroes?.get(ra.sessionId), 4000, "own hero");
  assert.equal(ha.hero, "aegis", "locked hero refused");
  await until(() => ca.profiles.length > 0, 4000, "profile");
  assert.equal(ca.profiles[0].credits, CREDITS.START);
  // AI heroes fill the deathmatch.
  await until(() => ra.state.heroes.size >= 6, 4000, "bots");

  const rb: AnyRoom = await b.joinById(ra.roomId, { token: tb, name: "Alpha", hero: "goliath" });
  const cb = collect(rb);
  const hb = await until(() => rb.state?.heroes?.get(rb.sessionId), 4000, "B hero");
  assert.equal(hb.name, "Alpha-2", "names are unique");
  assert.equal(hb.hero, "goliath");

  const room = matchMaker.getLocalRoomById(ra.roomId) as unknown as TitanRoomT;
  const sim = room.sim;
  // Remove the AI so the test is deterministic, and freeze B in place.
  for (const p of [...sim.heroes.values()]) if (p.bot) sim.heroes.delete(p.id);
  const pa = sim.heroes.get(ra.sessionId)!;
  const pb = sim.heroes.get(rb.sessionId)!;

  // Pose from the right epoch moves A; a stale epoch is ignored; a teleport is corrected.
  const pose = (x: number, y: number, z: number, epoch: number) =>
    encodePose({ x, y, z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", onGround: true, ax: 0, ay: 0, az: 0 }, epoch);
  const ax0 = pa.x;
  const az0 = pa.z;
  ra.send(C2S.POSE, pose(ax0 + 1, pa.y, az0, pa.epoch - 1));
  await sleep(150);
  assert.equal(pa.x, ax0, "stale epoch ignored");
  pa.allowance = 0;
  await sleep(120);
  ra.send(C2S.POSE, pose(ax0 + 500, pa.y, az0, pa.epoch));
  await until(() => ca.fixes.length > 0, 3000, "correction");
  assert.ok(Math.abs(pa.x - ax0) < 40, `teleport clamped (moved ${pa.x - ax0})`);

  // Combat is resolved on the server: place B in front of A and fire.
  pa.protect = 0;
  pb.protect = 0;
  pb.x = pb.body.x = pa.x;
  pb.y = pb.body.y = pa.y;
  pb.z = pb.body.z = pa.z - 10;
  pb.cfg = { ...pb.cfg, hp: 60 };
  pb.hp = 60;
  pb.maxHp = 60;
  for (let i = 0; i < 40 && pb.alive; i++) {
    ra.send(C2S.CAST, { slot: "primary", x: pb.x, y: pb.y + 1.5, z: pb.z });
    await sleep(160);
  }
  await until(() => cb.events.some((e) => e.t === "ko" && e.victim === rb.sessionId), 6000, "KO event at B");
  assert.ok(cb.events.some((e) => e.t === "hit" && e.target === rb.sessionId && e.by === ra.sessionId), "B saw the hits");
  // Credits are granted server-side and reach A's profile.
  const prof = await until(() => ca.profiles.find((p) => p.credits > CREDITS.START), 4000, "credit profile update");
  assert.ok(prof.credits >= CREDITS.START + Math.round(CREDITS.KO_PLAYER * 0.75) - 1, `credits ${prof.credits}`);
  assert.equal(prof.kos, 1);
  // A client cannot claim credits: there is no message for it, and a forged cast is just a cast.
  ra.send("credit", { amount: 99999 });
  ra.send(C2S.CAST, { slot: "ultimate", x: 0, y: 0, z: 0 });
  await until(() => ca.events.some((e) => e.t === "denied" && e.id === ra.sessionId && e.slot === "ultimate"), 3000, "ult denied");

  // Hero Vault: buying needs enough credits; switching to a locked hero is refused.
  const store = getProfiles();
  assert.equal(store.buy(ta, "solara").ok, false, "too expensive");
  rb.send(C2S.HERO, "volt");
  await until(() => cb.notices.some((n) => n.text.includes("locked")), 3000, "locked notice");
  store.grant(ta, 5000);
  const bought = store.buy(ta, "volt");
  assert.ok(bought.ok);
  const epochBefore = pa.epoch;
  ra.send(C2S.HERO, "volt");
  await until(() => ra.state.heroes.get(ra.sessionId)?.hero === "volt", 4000, "hero switch");
  assert.notEqual(ra.state.heroes.get(ra.sessionId)!.epoch, epochBefore, "switch respawns with a new epoch");

  // Match end -> results -> a fresh match starts with everyone back in.
  sim.endMatch("test");
  await until(() => ra.state.match.phase === "ended", 3000, "ended");
  const round = ra.state.match.round;
  // Fast-forward the results screen.
  (room as unknown as { restartAt: number }).restartAt = Date.now();
  await until(() => ra.state.match.round === round + 1 && ra.state.match.phase === "playing", 4000, "restart");
  await until(() => ra.state.heroes.get(ra.sessionId)?.hero === "volt" && ra.state.heroes.has(rb.sessionId), 4000, "players re-added");
  assert.ok((store.get(ta)?.matches ?? 0) >= 1);

  await rb.leave();
  await until(() => ca.notices.some((n) => n.kind === "leave"), 4000, "leave notice");
  await ra.leave();
});

test("public quick play groups players by mode and difficulty", async () => {
  const a = new Client(endpoint);
  const b = new Client(endpoint);
  const c = new Client(endpoint);
  const ra: AnyRoom = await a.joinOrCreate(NET.ROOM_NAME, { token: token(), name: "One", hero: "weaver", mode: "siege", difficulty: "hard" });
  const rb: AnyRoom = await b.joinOrCreate(NET.ROOM_NAME, { token: token(), name: "Two", hero: "weaver", mode: "siege", difficulty: "hard" });
  const rc: AnyRoom = await c.joinOrCreate(NET.ROOM_NAME, { token: token(), name: "Three", hero: "weaver", mode: "team", difficulty: "hard" });
  assert.equal(ra.roomId, rb.roomId, "same mode+difficulty share a room");
  assert.notEqual(ra.roomId, rc.roomId, "different mode gets its own room");
  await until(() => ra.state.match?.mode === "siege", 3000, "mode synced");
  assert.equal(HEROES.weaver.price, 0);
  await Promise.all([ra.leave(), rb.leave(), rc.leave()]);
});
