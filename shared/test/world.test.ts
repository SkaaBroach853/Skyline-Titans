import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CollisionWorld,
  HEROES,
  Match,
  STATION,
  VEHICLE,
  applyLaunch,
  forwardSpeed,
  getCity,
  newBody,
  newVehicleBody,
  padAt,
  stepBody,
  stepVehicle,
  structureInfo,
  WORLD,
  NO_DRIVE,
  type MoveInput,
  type SimEvent,
} from "../src/index";

const input = (o: Partial<MoveInput> = {}): MoveInput => ({ fwd: 0, right: 0, jump: false, jumpPressed: false, sprint: false, down: false, flyToggle: false, yaw: 0, pitch: 0, ...o });

function soloMatch(mode: "freeroam" | "deathmatch" = "deathmatch", seed = 11) {
  const m = new Match({ mode, difficulty: "medium", seed }, new CollisionWorld());
  return m;
}
function clearBots(m: Match) {
  for (const p of [...m.heroes.values()]) if (p.bot) m.removeHero(p.id);
  for (const id of [...m.machines.keys()]) m.machines.delete(id);
}

test("launch pads: park pad reaches the orbital station deck, return pad brings you home", () => {
  const world = new CollisionWorld();
  const city = getCity();
  const [park, , ret] = city.pads;
  assert.ok(padAt(park.x, park.y, park.z), "standing on the park pad is detected");
  const b = newBody(park.x, park.y, park.z);
  applyLaunch(b, park.path, park.speed, park.nudge);
  const h = HEROES.volt;
  let t = 0;
  for (; t < 40 && !(b.onGround && b.pullT <= 0 && t > 1); t += 1 / 60) stepBody(b, input(), h, world, 1 / 60);
  assert.ok(b.y > STATION.y - 1 && b.y < STATION.y + 40, `landed at y=${b.y.toFixed(1)}`);
  assert.ok(Math.abs(b.x - STATION.x) < 140 && Math.abs(b.z - STATION.z) < 140, `on the station (${b.x.toFixed(0)}, ${b.z.toFixed(0)})`);
  assert.ok(t < 30, `trip took ${t.toFixed(1)} s`);

  // Low gravity up there: a jump goes much higher than in the city.
  const jumpPeak = (y0: number, x: number, z: number) => {
    const j = newBody(x, y0, z);
    stepBody(j, input(), h, world, 1 / 60);
    stepBody(j, input({ jump: true, jumpPressed: true }), h, world, 1 / 60);
    let peak = j.y;
    for (let i = 0; i < 60 * 12; i++) {
      stepBody(j, input({ jump: true }), h, world, 1 / 60);
      peak = Math.max(peak, j.y);
    }
    return peak - y0;
  };
  const spaceJump = jumpPeak(STATION.y, STATION.x - 30, STATION.z + 20);
  const s = city.spawns[0];
  const cityJump = jumpPeak(world.spawnHeight(s.x, s.z), s.x, s.z);
  assert.ok(spaceJump > cityJump * 3, `space jump ${spaceJump.toFixed(1)} m vs city ${cityJump.toFixed(1)} m`);

  // Return pad
  const r = newBody(ret.x, ret.y, ret.z);
  applyLaunch(r, ret.path, ret.speed, ret.nudge);
  for (let i = 0; i < 60 * 40 && !(r.onGround && r.pullT <= 0 && i > 60); i++) stepBody(r, input(), h, world, 1 / 60);
  assert.ok(r.y < 30, `back in the city (y=${r.y.toFixed(1)})`);
  assert.ok(Math.hypot(r.x - park.x, r.z - park.z) < 40, "near the park pad");
});

test("cars: accelerate, steer, nitro, crash into walls", () => {
  const world = new CollisionWorld();
  const city = getCity();
  // A long straight street: drive along a street centre line.
  const sx = city.streets[2];
  const v = newVehicleBody(sx, world.ground(sx, 0), 300, 0); // facing -Z
  let t = 0;
  for (; t < 5; t += 1 / 60) stepVehicle(v, { throttle: 1, steer: 0, handbrake: false, nitro: false }, world, 1 / 60);
  const cruise = forwardSpeed(v);
  assert.ok(cruise > 35 && cruise <= VEHICLE.MAX_SPEED + 0.01, `cruise ${cruise.toFixed(1)} m/s`);
  for (let i = 0; i < 60 * 2; i++) stepVehicle(v, { throttle: 1, steer: 0, handbrake: false, nitro: true }, world, 1 / 60);
  assert.ok(forwardSpeed(v) > cruise + 5, `nitro ${forwardSpeed(v).toFixed(1)} m/s`);
  const yaw0 = v.yaw;
  for (let i = 0; i < 30; i++) stepVehicle(v, { throttle: 0.5, steer: 1, handbrake: false, nitro: false }, world, 1 / 60);
  assert.ok(v.yaw < yaw0 - 0.2, "steering right turns clockwise");
  assert.ok(v.onGround && !v.flipped);

  // Drive straight into a building.
  const bld = city.boxes.find((b) => b.kind === "building" && b.maxY > 20 && b.maxX - b.minX > 20)!;
  const cz = (bld.minZ + bld.maxZ) / 2;
  const c = newVehicleBody(bld.minX - 40, world.ground(bld.minX - 40, cz), cz, -Math.PI / 2); // facing +X
  let crash = 0;
  for (let i = 0; i < 60 * 4; i++) crash = Math.max(crash, stepVehicle(c, { throttle: 1, steer: 0, handbrake: false, nitro: false }, world, 1 / 60).crash);
  assert.ok(crash > 10, `crash impact ${crash.toFixed(1)}`);
  assert.ok(c.x < bld.minX, "did not drive through the wall");
});

test("match cars: enter, drive, exit; blasts wreck cars and they respawn; ramming hurts", () => {
  const m = soloMatch();
  const a = m.addHero("A", "Alpha", "goliath");
  const b = m.addHero("B", "Bravo", "volt");
  clearBots(m);
  a.protect = b.protect = 0;
  const car = m.vehicles[5];
  m.setPose("A", { x: car.x + 2, y: car.y, z: car.z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  assert.equal(m.enterVehicle("A"), car.id);
  assert.equal(a.vehicle, car.id);
  assert.equal(car.driver, "A");
  assert.equal(m.cast("A", "primary", 0, 0, 0), false, "no attacks while driving");
  // Drive it forward (client pose in drive mode).
  const fx = -Math.sin(car.yaw);
  const fz = -Math.cos(car.yaw);
  m.setPose("A", { x: car.x + fx * 3, y: car.y, z: car.z + fz * 3, vx: fx * 20, vy: 0, vz: fz * 20, yaw: car.yaw, pitch: 0, mode: "drive", ground: true, ax: 0.3, ay: 0, az: 0 });
  m.update(1 / 30);
  assert.ok(Math.abs(car.speed - 20) < 1, `car speed ${car.speed}`);
  // Ram B.
  m.setPose("B", { x: car.x + fx * 1.8, y: car.y, z: car.z + fz * 1.8, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  const hp0 = b.hp;
  m.update(1 / 30);
  assert.ok(b.hp < hp0, "rammed hero took damage");
  m.exitVehicle("A");
  assert.equal(a.vehicle, -1);
  assert.equal(car.driver, "");

  // Blow a parked car up with damage.
  const target = m.vehicles[40];
  const events: SimEvent[] = [];
  m.damage(`#v${target.id}`, 1000, "B", target.x, target.y, target.z, false);
  events.push(...m.drainEvents());
  assert.equal(target.wrecked, true);
  assert.ok(events.some((e) => e.t === "car" && e.what === "explode" && e.car === target.id));
  assert.ok(events.some((e) => e.t === "explode" && e.key === "car:boom"));
  for (let i = 0; i < 30 * (VEHICLE.RESPAWN + 2); i++) m.update(1 / 30);
  assert.equal(target.wrecked, false, "car respawned");
  assert.equal(target.hp, VEHICLE.HP);
});

test("structures: damage accumulates, buildings collapse to rubble and rebuild later", () => {
  const m = soloMatch("freeroam", 5);
  const a = m.addHero("A", "Alpha", "aegis");
  clearBots(m);
  const city = getCity();
  const bld = city.boxes.find((b) => b.kind === "building" && b.style !== 6 && b.maxY > 60)!;
  const info = structureInfo(bld.id)!;
  assert.ok(info.hp >= 500 && info.hp <= 5000);
  const top0 = m.world.boxes[bld.id].maxY;
  // Hover next to the wall and pour rockets into it.
  const x = bld.minX - 12;
  const z = (bld.minZ + bld.maxZ) / 2;
  const events: SimEvent[] = [];
  let guard = 0;
  while (!m.structures.get(bld.id)?.collapsed && guard++ < 4000) {
    m.setPose("A", { x, y: 20, z, vx: 0, vy: 0, vz: 0, yaw: -Math.PI / 2, pitch: 0, mode: "fly", ground: false });
    a.cds.primary = a.cds.secondary = 0;
    m.cast("A", guard % 2 ? "secondary" : "primary", bld.minX + 1, 20, z);
    m.update(1 / 15);
    events.push(...m.drainEvents());
  }
  assert.ok(events.some((e) => e.t === "structHit" && e.root === bld.id), "structure hit events");
  assert.ok(events.some((e) => e.t === "collapse" && e.root === bld.id), `collapsed after ${guard} casts`);
  const top1 = m.world.boxes[bld.id].maxY;
  assert.ok(top1 < top0 * 0.5 && top1 > bld.minY, `rubble top ${top1.toFixed(1)} (was ${top0})`);
  const levels = m.structureLevels(new Map());
  assert.equal(levels.get(bld.id), 100);
  // Pristine city data untouched.
  assert.equal(getCity().boxes[bld.id].maxY, top0);
  // Rebuild after 4 minutes (hero moved away).
  m.setPose("A", { x: x - 200, y: 30, z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "fly", ground: false });
  for (let i = 0; i < 15 * 250; i++) {
    m.update(1 / 15);
    m.setPose("A", { x: x - 200, y: 30, z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "fly", ground: false });
  }
  assert.equal(m.world.boxes[bld.id].maxY, top0, "rebuilt");
  assert.equal(m.structures.has(bld.id), false);
});

test("aegis power slot: twin lasers channel; heroes without a power slot are denied", () => {
  const m = soloMatch();
  const a = m.addHero("A", "Alpha", "aegis");
  const b = m.addHero("B", "Bravo", "goliath");
  clearBots(m);
  a.protect = b.protect = 0;
  const s = getCity().spawns[0];
  m.setPose("A", { x: s.x, y: s.y, z: s.z, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  m.setPose("B", { x: s.x, y: s.y, z: s.z - 15, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, mode: "ground", ground: true });
  assert.equal(m.cast("A", "power", b.x, b.y + 1.5, b.z), true);
  assert.equal(m.cast("A", "power", b.x, b.y + 1.5, b.z), false, "on cooldown");
  for (let i = 0; i < 30; i++) m.update(1 / 30);
  assert.ok(b.hp < b.maxHp, "lasers hurt");
  assert.equal(m.cast("B", "power", a.x, a.y + 1.5, a.z), false);
  assert.ok(HEROES.aegis.fly!.boost >= 120, "boost doubled");
});

test("cars float and bob in water; wrecks flood and sink", () => {
  const world = new CollisionWorld();
  const x = 200;
  const z = 120; // Central Park lake
  const bed = world.ground(x, z);
  assert.ok(bed < WORLD.WATER_Y - 2, `lake bed ${bed.toFixed(2)}`);
  // Dropped in from a height: plunges, bobs back up, settles riding low.
  const v = newVehicleBody(x, WORLD.WATER_Y + 4, z, 0);
  v.onGround = false;
  let minY = Infinity;
  const ys: number[] = [];
  for (let i = 0; i < 60 * 12; i++) {
    stepVehicle(v, NO_DRIVE, world, 1 / 60);
    minY = Math.min(minY, v.y);
    if (i >= 60 * 1) ys.push(v.y);
  }
  assert.ok(v.inWater, "car is in the water");
  assert.ok(minY > bed + 0.05, `plunged to the bed (${minY.toFixed(2)})`);
  const draft = WORLD.WATER_Y - v.y;
  assert.ok(Math.abs(draft - VEHICLE.FLOAT_DRAFT) < 0.12, `floats at draft ${draft.toFixed(2)} m`);
  assert.ok(Math.abs(v.vy) < 0.1, `settled (vy ${v.vy.toFixed(2)})`);
  // It bobbed: the height went back up after the plunge at least once.
  let rises = 0;
  for (let i = 1; i < ys.length; i++) if (ys[i] > ys[i - 1] + 1e-4 && ys[i - 1] <= ys[Math.max(0, i - 2)]) rises++;
  assert.ok(rises >= 2, `bobbed ${rises} times`);
  // A wreck floods: it sinks slowly to the bed.
  let t = 0;
  for (; t < 30 && !v.onGround; t += 1 / 60) stepVehicle(v, NO_DRIVE, world, 1 / 60, true);
  assert.ok(v.onGround, "wreck reached the lake bed");
  assert.ok(t > 1.5, `sank slowly (${t.toFixed(1)} s)`);
  assert.ok(Math.abs(v.y - bed) < 0.6, `rests on the bed (${v.y.toFixed(2)} vs ${bed.toFixed(2)})`);
});
