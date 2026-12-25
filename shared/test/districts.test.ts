import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CollisionWorld,
  DISTRICT_ZONES,
  DSTYLE,
  ROAD_HALF,
  WORLD,
  bayDist,
  collapseBoxes,
  generateCity,
  getCity,
  getRoads,
  groundHeight,
  isWater,
  roadAt,
  rubbleTop,
  structureInfo,
  structureOf,
  type Box,
} from "../src/index";

const city = getCity();
const D = city.districts;
const dBoxes = city.boxes.slice(D.firstBox);

const overlaps = (a: Box, b: Box) =>
  a.minX < b.maxX - 0.01 && a.maxX > b.minX + 0.01 && a.minZ < b.maxZ - 0.01 && a.maxZ > b.minZ + 0.01 && a.minY < b.maxY - 0.01 && a.maxY > b.minY + 0.01;

test("districts: deterministic, appended after the city and landmark boxes", () => {
  const again = generateCity();
  assert.equal(again.boxes.length, city.boxes.length);
  assert.deepEqual(again.boxes, city.boxes);
  assert.deepEqual(again.districts, D);
  // 373 city boxes + 11 landmark colliders come first: their ids never move.
  assert.equal(D.firstBox, 384);
  assert.ok(dBoxes.length > 150, `expected a real expansion, got ${dBoxes.length} boxes`);
  for (const b of dBoxes) assert.ok(b.id >= D.firstBox);
  // Every district gets buildings.
  for (const z of DISTRICT_ZONES) {
    const n = dBoxes.filter((b) => b.kind === "building" && (b.minX + b.maxX) / 2 >= z.x0 - 1 && (b.minX + b.maxX) / 2 <= z.x1 + 1 && (b.minZ + b.maxZ) / 2 >= z.z0 - 1 && (b.minZ + b.maxZ) / 2 <= z.z1 + 1).length;
    assert.ok(n >= 3, `${z.name} has ${n} buildings`);
  }
  assert.ok(D.houses.length >= 40 && D.containers.length > 300 && D.cranes.length === 3);
});

test("districts: no box overlaps another, the city core, a road or open water", () => {
  for (const b of dBoxes) {
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    assert.ok(!(Math.max(Math.abs(b.minX), Math.abs(b.maxX)) < 500 && Math.max(Math.abs(b.minZ), Math.abs(b.maxZ)) < 500), `box ${b.id} is in the city core`);
    assert.ok(Math.max(Math.abs(b.minX), Math.abs(b.maxX), Math.abs(b.minZ), Math.abs(b.maxZ)) < WORLD.HALF, `box ${b.id} leaves the world`);
    for (const o of city.boxes) if (o.id < b.id) assert.ok(!overlaps(o, b), `box ${b.id} (${b.kind}) overlaps ${o.id} (${o.kind})`);
    for (let fx = 0; fx <= 1; fx += 0.25) {
      for (let fz = 0; fz <= 1; fz += 0.25) {
        const x = b.minX + (b.maxX - b.minX) * fx;
        const z = b.minZ + (b.maxZ - b.minZ) * fz;
        const r = roadAt(x, z);
        assert.ok(!(r && r.d < ROAD_HALF + 0.5 && b.minY < r.y + 4 && b.maxY > r.y - 0.5), `box ${b.id} blocks ${r ? getRoads()[r.road].name : ""} at ${x.toFixed(0)},${z.toFixed(0)}`);
      }
    }
    // Only the quay, the piers and the moored freighter stand in the sea.
    const marine = b.kind === "step" || b.kind === "pier" || (b.kind === "solid" && cz > -500 && cx > 600 && cx < 780);
    if (!marine) for (const [x, z] of [[b.minX, b.minZ], [b.maxX, b.minZ], [b.minX, b.maxZ], [b.maxX, b.maxZ]]) assert.ok(!isWater(x, z), `box ${b.id} (${b.kind}) stands in water`);
  }
});

test("districts: buildings stand on flat terraces, not on cliffs", () => {
  for (const b of dBoxes) {
    if (b.kind !== "building") continue;
    for (const [x, z] of [[b.minX, b.minZ], [b.maxX, b.minZ], [b.minX, b.maxZ], [b.maxX, b.maxZ], [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2]]) {
      assert.ok(Math.abs(groundHeight(x, z) - b.minY) < 0.05, `building ${b.id} floats or is buried at ${x.toFixed(0)},${z.toFixed(0)}`);
    }
  }
  // Each terrace is level inside and blends back into the land around it.
  for (const z of DISTRICT_ZONES) {
    for (let i = 0; i <= 8; i++) {
      for (let k = 0; k <= 8; k++) {
        const x = z.x0 + ((z.x1 - z.x0) * i) / 8;
        const zz = z.z0 + ((z.z1 - z.z0) * k) / 8;
        if (Math.max(Math.abs(x), Math.abs(zz)) <= 500 || (x > 500 && bayDist(x, zz) >= 0)) continue; // city / the bay
        const r = roadAt(x, zz);
        if (r && r.d < ROAD_HALF + 40) continue; // road cut/fill
        assert.ok(Math.abs(groundHeight(x, zz) - z.y) < 0.01, `${z.name} terrace is not level at ${x.toFixed(0)},${zz.toFixed(0)}`);
      }
    }
  }
  // Branch roads meet their parents and the terraces without steps.
  for (const r of getRoads()) {
    for (let i = 1; i < r.samples.length; i++) {
      const a = r.samples[i - 1];
      const b = r.samples[i];
      const grade = Math.abs(b.y - a.y) / Math.max(0.5, b.s - a.s);
      assert.ok(grade < 0.2, `${r.name} has a ${Math.round(grade * 100)}% step at sample ${i}`);
    }
  }
});

test("districts: buildings collide, are destructible, houses leave low rubble", () => {
  const w = new CollisionWorld();
  const house = dBoxes.find((b) => b.kind === "building" && b.style === DSTYLE.HOUSE)!;
  const shed = dBoxes.find((b) => b.kind === "building" && b.style === DSTYLE.SHED)!;
  assert.ok(house && shed);
  // Landing on a house roof, walking into a shed wall.
  const cx = (house.minX + house.maxX) / 2;
  const cz = (house.minZ + house.maxZ) / 2;
  assert.ok(Math.abs(w.spawnHeight(cx, cz) - house.maxY) < 0.01);
  const body = { x: shed.minX - 2, y: shed.minY, z: (shed.minZ + shed.maxZ) / 2 };
  const out = { ground: false, ceiling: false, wallNX: 0, wallNZ: 0, wallTop: 0 };
  w.move(body, 0.5, 1.8, 4, 0, 0, true, out);
  assert.ok(body.x <= shed.minX - 0.5 + 0.01 && out.wallNX === -1, "walked through a shed wall");
  const hit = w.raycast(shed.minX - 20, shed.minY + 3, (shed.minZ + shed.maxZ) / 2, 1, 0, 0, 40);
  assert.ok(hit && hit.box === shed.id);
  // Structures: both are destructible; a collapsed house is a low heap.
  assert.equal(structureOf(house.id), house.id);
  assert.equal(structureOf(shed.id), shed.id);
  assert.ok(structureInfo(house.id)!.hp > 0);
  const boxes = city.boxes.map((b) => ({ ...b }));
  collapseBoxes(boxes, house.id);
  assert.ok(boxes[house.id].maxY - house.minY < (house.maxY - house.minY) * 0.6, "house rubble is taller than the house");
  assert.equal(rubbleTop(house), boxes[house.id].maxY);
  // Containers, cranes and tanks are indestructible.
  for (const b of dBoxes) if (b.kind === "solid") assert.equal(structureOf(b.id), -1);
});
