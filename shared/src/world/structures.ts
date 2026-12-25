// Destructible buildings. A "structure" is a building box plus the setback
// boxes stacked on top of it. Structures soak up damage (server-authoritative)
// and collapse to a rubble stump when it reaches their hit points. The Apex
// Tower, bridge, piers, walls and the orbital station are indestructible.
import { getCity, type Box } from "./city";

export interface StructureInfo {
  /** Root (ground) building box id; also the structure's id. */
  root: number;
  /** All box ids of the structure, root first. */
  members: number[];
  hp: number;
}

/** Height of the rubble stump left after a collapse. */
export function rubbleTop(root: Box): number {
  const h = root.maxY - root.minY;
  // Small buildings (houses) leave a low heap instead of a 5 m stump.
  return root.minY + Math.max(h < 9 ? h * 0.45 : 5, Math.min(18, h * 0.16));
}

let cache: { byBox: Int32Array; list: Map<number, StructureInfo> } | null = null;

function build() {
  const { boxes } = getCity();
  const byBox = new Int32Array(boxes.length).fill(-1);
  const list = new Map<number, StructureInfo>();
  for (const b of boxes) {
    if (b.kind !== "building" || b.style === 6) continue; // style 6 = Apex Tower
    const members = [b.id];
    // Setbacks resting on this building (and on each other) within its footprint.
    let top = b.maxY;
    let found = true;
    while (found) {
      found = false;
      for (const o of boxes) {
        if (o.kind !== "setback" || byBox[o.id] !== -1 || members.includes(o.id)) continue;
        if (Math.abs(o.minY - top) < 0.05 && o.minX >= b.minX - 0.01 && o.maxX <= b.maxX + 0.01 && o.minZ >= b.minZ - 0.01 && o.maxZ <= b.maxZ + 0.01) {
          members.push(o.id);
          top = o.maxY;
          found = true;
        }
      }
    }
    const h = top - b.minY;
    const foot = (b.maxX - b.minX) * (b.maxZ - b.minZ);
    const hp = Math.round(Math.min(5000, 500 + h * 14 + foot * 0.2));
    for (const id of members) byBox[id] = b.id;
    list.set(b.id, { root: b.id, members, hp });
  }
  return { byBox, list };
}

/** Structure (root id) a box belongs to, or -1 if the box is indestructible. */
export function structureOf(boxId: number): number {
  cache ??= build();
  return boxId >= 0 && boxId < cache.byBox.length ? cache.byBox[boxId] : -1;
}

export function structureInfo(root: number): StructureInfo | undefined {
  cache ??= build();
  return cache.list.get(root);
}

export function allStructures(): IterableIterator<StructureInfo> {
  cache ??= build();
  return cache.list.values();
}

/**
 * Collapse a structure in a collision box list (mutates the boxes): the root
 * shrinks to a rubble stump and setbacks are removed (moved far below the
 * world so no query ever hits them). Returns the new tops for rendering.
 */
export function collapseBoxes(boxes: Box[], root: number): { id: number; maxY: number | null }[] {
  const info = structureInfo(root);
  if (!info) return [];
  const out: { id: number; maxY: number | null }[] = [];
  for (const id of info.members) {
    const b = boxes[id];
    if (id === root) {
      b.maxY = rubbleTop(b);
      out.push({ id, maxY: b.maxY });
    } else {
      b.minY = -10000;
      b.maxY = -9999;
      out.push({ id, maxY: null });
    }
  }
  return out;
}

/** Undo a collapse in a collision box list (restores the pristine boxes). */
export function restoreBoxes(boxes: Box[], root: number) {
  const info = structureInfo(root);
  if (!info) return;
  const src = getCity().boxes;
  for (const id of info.members) Object.assign(boxes[id], src[id]);
}

/** Pristine bounding box of a whole structure (root + setbacks). */
export function structureBounds(root: number): { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null {
  const info = structureInfo(root);
  if (!info) return null;
  const src = getCity().boxes;
  const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (const id of info.members) {
    const o = src[id];
    b.minX = Math.min(b.minX, o.minX);
    b.minY = Math.min(b.minY, o.minY);
    b.minZ = Math.min(b.minZ, o.minZ);
    b.maxX = Math.max(b.maxX, o.maxX);
    b.maxY = Math.max(b.maxY, o.maxY);
    b.maxZ = Math.max(b.maxZ, o.maxZ);
  }
  return b;
}
