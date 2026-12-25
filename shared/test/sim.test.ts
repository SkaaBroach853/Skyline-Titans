import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CREDITS,
  HEROES,
  HERO_IDS,
  Match,
  STARTER_HEROES,
  decodePose,
  encodePose,
  getCity,
  getWorld,
  newBody,
  stepBody,
  type MoveInput,
  type SimEvent,
  TRAFFIC,
  CIV,
  WORLD,
  fleetColors,
  SIGNAL,
  hasSignal,
  signalState,
  redLightAhead,
  newVehicleBody,
  laneGraph,
} from "../src/index";

const world = getWorld();
const input = (o: Partial<MoveInput> = {}): MoveInput => ({ fwd: 0, right: 0, jump: false, jumpPressed: false, sprint: false, down: false, flyToggle: false, yaw: 0, pitch: 0, ...o });

test("city: 13 heroes, 3 free starters, landmarks and clear spawn points", () => {
  assert.equal(HERO_IDS.length, 13);
  assert.deepEqual([...STARTER_HEROES].sort(), ["aegis", "goliath", "weaver"]);
  const city = getCity();
  assert.ok(city.boxes.length > 200, `boxes ${city.boxes.length}`);
  const tallest = Math.max(...city.boxes.map((b) => b.maxY));
  assert.ok(tallest > 250, `tallest ${tallest}`);
  assert.ok(city.spawns.length > 30);
  for (const s of city.spawns) {
    assert.equal(world.overlap(s.x, s.y + 0.3, s.z, 0.6, 1.6), null, `spawn inside geometry at ${s.x},${s.y},${s.z}`);
  }
});

test("physics: walking, falling, landing and jumping", () => {
  const h = HEROES.aegis;
  const s = getCity().spawns[0];
  const b = newBody(s.x, s.y + 6, s.z);
  b.onGround = false;
  b.mode = "air";
  let landed = false;
  for (let i = 0; i < 120; i++) {
    const ev = stepBody(b, input(), h, world, 1 / 60);
    if (ev.landed > 0) landed = true;
  }
  assert.ok(b.onGround, "should land");
  assert.ok(landed, "landing event");
  assert.ok(Math.abs(b.y - world.surfaceBelow(b.x, b.z, b.y + 1, h.radius)) < 0.3);
  // Jump
  const y0 = b.y;
  stepBody(b, input({ jumpPressed: true }), h, world, 1 / 60);
  let peak = b.y;
  for (let i = 0; i < 60; i++) {
    stepBody(b, input(), h, world, 1 / 60);
    peak = Math.max(peak, b.y);
  }
  assert.ok(peak - y0 > 2, `jump height ${peak - y0}`);
  // Nothing ever ends up inside geometry while walking around.
  for (let i = 0; i < 600; i++) {
    stepBody(b, input({ fwd: 1, sprint: true, yaw: i * 0.01 }), h, world, 1 / 60);
    assert.equal(world.overlap(b.x, b.y + 0.3, b.z, h.radius * 0.6, h.height - 0.6), null, `inside geometry at step ${i}`);
  }
});

test("physics: flyers fly, climbers climb walls, brutes super-leap", () => {
  // Flight
  const a = HEROES.aegis;
  const b = newBody(0, world.surfaceBelow(0, 0, 50, a.radius), 0);
  stepBody(b, input({ flyToggle: true }), a, world, 1 / 60);
  assert.equal(b.mode, "fly");
  for (let i = 0; i < 120; i++) stepBody(b, input({ jump: true }), a, world, 1 / 60);
  assert.ok(b.y > 15, `flew to ${b.y}`);

  // Climb: find a building and run at it.
  const bx = getCity().boxes.find((x) => x.kind === "building" && x.maxY > 40 && x.maxX - x.minX > 20)!;
  const w = HEROES.weaver;
  const cx = (bx.minX + bx.maxX) / 2;
  const startZ = bx.maxZ + 6;
  const c = newBody(cx, world.surfaceBelow(cx, startZ, 5, w.radius), startZ);
  let climbed = false;
  for (let i = 0; i < 600; i++) {
    stepBody(c, input({ fwd: 1, yaw: 0, jump: i % 30 === 0 }), w, world, 1 / 60);
    if (c.mode === "climb") climbed = true;
  }
  assert.ok(climbed, "entered climb");
  assert.ok(c.y > 20, `climbed to ${c.y}`);

  // Super leap
  const g = HEROES.goliath;
  const d = newBody(0, world.surfaceBelow(0, 0, 50, g.radius), 0);
  for (let i = 0; i < 72; i++) stepBody(d, input({ jump: true }), g, world, 1 / 60);
  let peak = d.y;
  const y0 = d.y;
  for (let i = 0; i < 120; i++) {
    stepBody(d, input(), g, world, 1 / 60);
    peak = Math.max(peak, d.y);
  }
  assert.ok(peak - y0 > 20, `leap height ${peak - y0}`);
});

test("protocol: pose encode/decode round trip and rejects garbage", () => {
  const p = encodePose({ x: 1.234, y: 2, z: -3, vx: 0, vy: 1, vz: 0, yaw: 0.5, pitch: 0.1, mode: "swing", onGround: false, ax: 4, ay: 50, az: 6 }, 3);
  const d = decodePose(p)!;
  assert.equal(d.mode, "swing");
  assert.equal(d.x, 1.23);
  assert.equal(d.ay, 50);
  assert.equal(d.epoch, 3);
  assert.equal(decodePose(["a", 1]), null);
  assert.equal(decodePose([1, 2, 3, 4, 5, 6, 7, 8, 99, 0, 0, 0, 0, 1]), null);
  assert.equal(decodePose([1, 2, 3, 4, 5, 6, 7, 8, 0, NaN, 0, 0, 0, 1]), null);
  assert.equal(decodePose([1, 2, 3, 4, 5, 6, 7, 8, 0, 0]), null, "too short");
});

test("combat: cooldowns, damage, KO credits and respawn", () => {
  const m = new Match({ mode: "deathmatch", difficulty: "medium", seed: 7 }, world);
  const a = m.addHero("A", "Alpha", "aegis");
  const b = m.addHero("B", "Bravo", "goliath");
  // Remove AI fill so the test is deterministic.
  for (const p of [...m.heroes.values()]) if (p.bot) m.removeHero(p.id);
  // Put both on open street, 12 m apart.
  const s = getCity().spawns[0];
  m.setPose("A", { x: s.x, y: s.y, z: s.z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  m.setPose("B", { x: s.x, y: s.y, z: s.z - 12, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  a.protect = 0;
  b.protect = 0;
  // Primary works, an immediate second cast is on cooldown.
  assert.equal(m.cast("A", "primary", b.x, b.y + 1.5, b.z), true);
  assert.equal(m.cast("A", "primary", b.x, b.y + 1.5, b.z), false);
  // Ultimate is not charged.
  assert.equal(m.cast("A", "ultimate", b.x, b.y + 1.5, b.z), false);
  const events: SimEvent[] = [];
  for (let i = 0; i < 30; i++) {
    m.update(1 / 30);
    events.push(...m.drainEvents());
  }
  assert.ok(events.some((e) => e.t === "hit" && e.target === "B" && e.by === "A"), "repulsor hit B");
  assert.ok(b.hp < b.maxHp);
  assert.ok(a.ult > 0, "ult charge from damage");
  // Finish B off.
  let guard = 0;
  while (b.alive && guard++ < 400) {
    m.setPose("B", { x: s.x, y: s.y, z: s.z - 12, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
    m.cast("A", "primary", b.x, b.y + 1.5, b.z);
    m.update(1 / 10);
    events.push(...m.drainEvents());
  }
  assert.equal(b.alive, false);
  assert.equal(a.kills, 1);
  assert.equal(b.deaths, 1);
  assert.ok(a.earned >= CREDITS.KO_PLAYER, `earned ${a.earned}`);
  assert.ok(events.some((e) => e.t === "ko" && e.victim === "B" && e.killer === "A"));
  assert.ok(events.some((e) => e.t === "credit" && e.id === "A"));
  // Respawn after the timer
  for (let i = 0; i < 60 * 6; i++) m.update(1 / 60);
  assert.equal(b.alive, true);
  assert.equal(b.hp, b.maxHp);
});

test("anti-cheat: teleports and wall clipping are rejected", () => {
  const m = new Match({ mode: "freeroam", difficulty: "easy", seed: 3 }, world);
  const p = m.addHero("P", "Player", "weaver");
  // Burn off the respawn allowance.
  for (let i = 0; i < 5; i++) m.update(0.1);
  p.allowance = 0;
  const r = m.validatePose(p, p.x + 300, p.y, p.z, 0.05);
  assert.ok(r.corrected);
  assert.ok(Math.hypot(r.x - p.x, r.z - p.z) < 20, "teleport clamped");
  // Into a building
  const bx = getCity().boxes.find((x) => x.kind === "building" && x.maxY > 30)!;
  p.x = bx.maxX + 1.5;
  p.z = (bx.minZ + bx.maxZ) / 2;
  p.y = world.surfaceBelow(p.x, p.z, 2, 0.5);
  const r2 = m.validatePose(p, bx.maxX - 1.5, p.y, p.z, 0.2);
  assert.ok(r2.corrected, "moved into a wall");
  assert.equal(world.overlap(r2.x, r2.y + 0.3, r2.z, 0.3, 1.4), null);
});

test("deathmatch with AI heroes: bots move, fight and score; no NaN", () => {
  const m = new Match({ mode: "deathmatch", difficulty: "hard", seed: 11 }, world);
  m.addHero("H", "Human", "volt");
  assert.equal(m.heroes.size, 6, "filled with bots");
  const start = new Map([...m.heroes.values()].map((p) => [p.id, { x: p.x, z: p.z }]));
  let hits = 0;
  let kos = 0;
  for (let i = 0; i < 30 * 120; i++) {
    m.update(1 / 30);
    for (const e of m.drainEvents()) {
      if (e.t === "hit") hits++;
      if (e.t === "ko") kos++;
    }
  }
  for (const p of m.heroes.values()) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${p.id} NaN`);
    assert.ok(p.y > -20, `${p.id} fell out of the world`);
  }
  const moved = [...m.heroes.values()].filter((p) => p.bot && Math.hypot(p.x - start.get(p.id)!.x, p.z - start.get(p.id)!.z) > 10).length;
  assert.ok(moved >= 3, `bots moved: ${moved}`);
  assert.ok(hits > 20, `hits ${hits}`);
  assert.ok(kos > 0, `kos ${kos}`);
});

test("siege: waves spawn machines, clearing them pays credits", () => {
  const m = new Match({ mode: "siege", difficulty: "easy", seed: 5 }, world);
  const p = m.addHero("P", "Player", "solara");
  const events: SimEvent[] = [];
  for (let i = 0; i < 30 * 10; i++) {
    m.update(1 / 30);
    events.push(...m.drainEvents());
  }
  assert.ok(events.some((e) => e.t === "wave" && e.wave === 1), "wave 1 started");
  for (let i = 0; i < 30 * 8; i++) m.update(1 / 30);
  assert.ok(m.machines.size > 0, "machines spawned");
  // Destroy every machine through the damage pipeline.
  const earned0 = p.earned;
  for (const mc of [...m.machines.values()]) m.damage(mc.id, 1e6, "P", mc.x, mc.y, mc.z, false);
  for (let i = 0; i < 30; i++) {
    m.update(1 / 30);
    events.push(...m.drainEvents());
  }
  assert.ok(events.some((e) => e.t === "waveClear" && e.wave === 1), "wave cleared");
  assert.ok(p.earned > earned0, "credits for machines + wave");
});

test("team battle: KO limit ends the match and the winning team is paid", () => {
  const m = new Match({ mode: "team", difficulty: "medium", seed: 9 }, world);
  const a = m.addHero("A", "A", "aegis");
  const teams = new Set([...m.heroes.values()].map((p) => p.team));
  assert.deepEqual([...teams].sort(), [0, 1]);
  m.match.team0 = a.team === 0 ? m.mode.koLimit : 0;
  m.match.team1 = a.team === 1 ? m.mode.koLimit : 0;
  const before = a.earned;
  m.update(1 / 30);
  const ev = m.drainEvents();
  assert.equal(m.match.phase, "ended");
  assert.ok(ev.some((e) => e.t === "matchEnd"));
  assert.equal(m.getResult()!.winner, a.team === 0 ? "ALPHA" : "BRAVO");
  assert.ok(a.earned >= before + CREDITS.WIN * 0.99);
});

test("traffic: AI cars drive the streets in their lane without piling up", () => {
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 21 }, world);
  const traffic = m.vehicles.filter((v) => v.traffic);
  assert.equal(traffic.length, TRAFFIC.COUNT);
  assert.equal(m.vehicles.length, fleetColors().length, "client fleet colours cover every car");
  const start = traffic.map((v) => ({ x: v.body.x, z: v.body.z }));
  let crashes = 0;
  for (let i = 0; i < 30 * 60; i++) {
    m.update(1 / 30);
    for (const e of m.drainEvents()) if (e.t === "car" && e.what === "crash") crashes++;
  }
  const moved = traffic.filter((v, k) => Math.hypot(v.body.x - start[k].x, v.body.z - start[k].z) > 60).length;
  assert.ok(moved >= TRAFFIC.COUNT - 2, `moved ${moved}/${TRAFFIC.COUNT}`);
  assert.ok(crashes <= 4, `crashes ${crashes}`);
  // still on the road (close to a street of the lane graph)
  for (const v of traffic) {
    if (!v.ai) continue;
    const off = roadOffset(v.body.x, v.body.z);
    assert.ok(off < WORLD.STREET / 2 + 1, `car ${v.id} off road by ${off.toFixed(1)} at ${v.body.x.toFixed(0)},${v.body.z.toFixed(0)}`);
  }
});

/** Distance from (x, z) to the nearest street centre line of the lane graph. */
function roadOffset(x: number, z: number) {
  let best = Infinity;
  for (const n of laneGraph()) {
    for (const m of n.nb) {
      if (!m || m.id < n.id) continue;
      const x0 = Math.min(n.x, m.x), x1 = Math.max(n.x, m.x);
      const z0 = Math.min(n.z, m.z), z1 = Math.max(n.z, m.z);
      const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
      const dz = z < z0 ? z0 - z : z > z1 ? z - z1 : 0;
      best = Math.min(best, Math.hypot(dx, dz));
    }
  }
  return best;
}

test("traffic: the district streets of Northgate and the Foundry join the city network", () => {
  const g = laneGraph();
  const north = g.filter((n) => n.z > 520 && n.nb.some(Boolean));
  const south = g.filter((n) => n.z < -520 && n.nb.some(Boolean));
  assert.ok(north.length >= 12, `Northgate intersections ${north.length}`);
  assert.ok(south.length >= 6, `Foundry intersections ${south.length}`);
  // every district node can be reached from the city centre
  const seen = new Set<number>();
  const start = g.reduce((a, n) => (Math.hypot(n.x, n.z) < Math.hypot(a.x, a.z) && n.nb.some(Boolean) ? n : a));
  const q = [start];
  seen.add(start.id);
  while (q.length) {
    const n = q.pop()!;
    for (const m of n.nb) if (m && !seen.has(m.id)) {
      seen.add(m.id);
      q.push(m);
    }
  }
  for (const n of [...north, ...south]) assert.ok(seen.has(n.id), `node ${n.x},${n.z} unreachable`);
  // and cars actually drive there
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 31 }, world);
  let visited = 0;
  const been = new Set<number>();
  for (let i = 0; i < 30 * 150; i++) {
    m.update(1 / 30);
    if (i % 15) continue;
    for (const v of m.vehicles) if (v.traffic && v.ai && (v.body.z > 520 || v.body.z < -520) && !been.has(v.id)) {
      been.add(v.id);
      visited++;
    }
  }
  assert.ok(visited >= 3, `traffic cars that drove into the districts: ${visited}`);
});

test("traffic lights: cross streets alternate, and a car brakes for red at the stop line", () => {
  assert.ok(hasSignal(0, 80) || hasSignal(80, 80), "core intersections have lights");
  assert.ok(!hasSignal(480, 480), "outskirts use stop signs");
  // the two directions are never green at the same time
  for (let t = 0; t < SIGNAL.PERIOD; t += 0.5) {
    const a = signalState(80, 160, t, true);
    const b = signalState(80, 160, t, false);
    assert.ok(!(a === 0 && b === 0), `both green at t=${t}`);
  }
  // find an intersection and a moment where traffic along Z sees red
  const X = 80;
  const Z = 160;
  assert.ok(hasSignal(X, Z));
  let t = 0;
  while (signalState(X, Z, t, false) !== 2) t += 0.25;
  // a car 40 m before the intersection heading +Z in the right-hand lane
  const b = newVehicleBody(X - 3.6, 0, Z - 40, Math.PI);
  const fx = -Math.sin(b.yaw);
  const fz = -Math.cos(b.yaw);
  const left = redLightAhead(b, fx, fz, t, 10);
  assert.ok(Math.abs(left - (40 - SIGNAL.STOP_LINE)) < 0.01, `distance to stop line ${left}`);
  // a quarter cycle later the cross street has red instead: ours may be green (or amber)
  let t2 = t;
  while (signalState(X, Z, t2, false) !== 0) t2 += 0.25;
  assert.equal(redLightAhead(b, fx, fz, t2, 10), Infinity);
});

test("traffic lights: the city's traffic stops at red and does not run it", () => {
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 23 }, world);
  const traffic = m.vehicles.filter((v) => v.traffic);
  const s = getCity().streets;
  let waits = 0;
  let violations = 0;
  const redSince = new Map<string, number>();
  for (let i = 0; i < 30 * 120; i++) {
    m.update(1 / 30);
    const t = m.match.elapsed;
    for (const v of traffic) {
      if (!v.ai || v.wrecked) continue;
      const b = v.body;
      const sp = Math.hypot(b.vx, b.vz);
      const fx = -Math.sin(b.yaw);
      const fz = -Math.cos(b.yaw);
      if (sp < 0.5 && redLightAhead(b, fx, fz, t, 0) < 4) waits++;
      // inside an intersection box while moving into it on a long-red light?
      // only cars driving straight along a street (one turning inside the
      // intersection has a diagonal heading and no single light applies)
      if (sp < 2 || Math.max(Math.abs(b.vx), Math.abs(b.vz)) < 0.9 * sp) continue;
      const alongX = Math.abs(b.vx) > Math.abs(b.vz);
      for (const X of s) {
        if (Math.abs(b.x - X) > 7) continue;
        for (const Z of s) {
          if (Math.abs(b.z - Z) > 7 || !hasSignal(X, Z)) continue;
          const key = `${X},${Z},${alongX}`;
          const st = signalState(X, Z, t, alongX);
          if (st !== 2) redSince.delete(key);
          else if (!redSince.has(key)) redSince.set(key, t);
          // entering on a red that has been showing for 3 s or more is a violation
          const entering = (alongX ? (X - b.x) * b.vx : (Z - b.z) * b.vz) > 0;
          if (st === 2 && entering && t - (redSince.get(key) ?? t) > 3) violations++;
        }
      }
    }
  }
  assert.ok(waits > 30 * 5, `cars waited at red lights for ${(waits / 30).toFixed(1)} car-seconds`);
  assert.ok(violations <= 15, `red-light running steps: ${violations}`);
});

test("traffic: a hero can hijack a moving traffic car", () => {
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 22 }, world);
  const v = m.vehicles.find((c) => c.traffic)!;
  const p = m.addHero("p1", "Pat", "aegis");
  p.x = p.body.x = v.body.x + 1;
  p.y = p.body.y = v.body.y;
  p.z = p.body.z = v.body.z;
  assert.equal(m.enterVehicle("p1"), v.id);
  assert.equal(v.ai, null);
  assert.equal(v.driver, "p1");
});

test("pedestrians: walk the sidewalks, flee danger, die, and come back", () => {
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 23 }, world);
  assert.equal(m.civs.length, CIV.COUNT);
  const c0 = m.civs.map((c) => ({ x: c.x, z: c.z }));
  for (let i = 0; i < 30 * 10; i++) m.update(1 / 30);
  m.drainEvents();
  const walked = m.civs.filter((c, k) => Math.hypot(c.x - c0[k].x, c.z - c0[k].z) > 3).length;
  assert.ok(walked > CIV.COUNT * 0.6, `walked ${walked}`);
  for (const c of m.civs) assert.equal(world.overlap(c.x, c.y + 0.3, c.z, 0.3, 1.2), null, `civ ${c.id} inside a wall`);
  // a hero kills one: an event, the body is thrown, and people nearby run
  const p = m.addHero("p1", "Pat", "aegis");
  const v = m.civs[5];
  p.x = p.body.x = v.x + 4;
  p.z = p.body.z = v.z;
  m.damage("#c5", 100, "p1", v.x, v.y + 1, v.z, false);
  const ev = m.drainEvents();
  assert.ok(ev.some((e) => e.t === "civ" && e.id === 5 && e.by === "p1"), "civ death event");
  assert.ok(ev.some((e) => e.t === "hit" && e.target === "#c5"), "hit event for damage numbers");
  assert.equal(m.civs[5].st, 2);
  assert.ok(m.civs[5].vx < 0, "thrown away from the attacker");
  const near = m.civs.filter((c) => c.id !== 5 && Math.hypot(c.x - v.x, c.z - v.z) < 20);
  for (const c of near) assert.equal(c.st, 1, "bystanders run");
  // the body stays, then is replaced (nobody but the hero is around... move them away)
  p.x = p.body.x = 1400;
  p.z = p.body.z = 1400;
  for (let i = 0; i < 30 * (CIV.RESPAWN + 2); i++) m.update(1 / 30);
  const st5: number = m.civs[5].st;
  assert.ok(st5 === 0 || st5 === 4 || st5 === 1, `respawned (st ${st5})`);
  assert.equal(m.civs[5].hp, CIV.HP);
});

test("pedestrians: blasts and speeding cars hurt them", () => {
  const m = new Match({ mode: "freeroam", difficulty: "medium", seed: 24 }, world);
  m.addHero("p1", "Pat", "goliath");
  const c = m.civs[0];
  // a car ploughing through at speed
  const car = m.vehicles[0];
  car.body.x = c.x + 2.5;
  car.body.z = c.z;
  car.body.y = c.y;
  car.body.yaw = Math.PI / 2; // facing -X, towards the pedestrian
  car.body.vx = -20;
  car.body.vz = 0;
  car.awake = true;
  m.update(1 / 30);
  assert.equal(m.civs[0].st, 2, "run over");
});
