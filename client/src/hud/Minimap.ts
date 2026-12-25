// Rotating minimap: a pre-rendered city plan (streets, buildings by height,
// water, park, hills, the outer regions, highways and landmarks) with live markers for heroes, machines and the boss.
import { LIGHTHOUSE, OBSERVATORY, FALLS, PAVE, ROAD_HALF, WORLD, getCity, getRoads, groundHeight, turbineSites } from "@st/shared";
import { outerMapColor } from "../world/outer";

const PX_PER_M = 0.5;

let base: HTMLCanvasElement | null = null;
function baseMap(): HTMLCanvasElement {
  if (base) return base;
  const size = Math.round(WORLD.HALF * 2 * PX_PER_M);
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const toPx = (v: number) => (v + WORLD.HALF) * PX_PER_M;
  // Terrain: fine over the city, coarser (and shaded by height) outside.
  for (let py = 0; py < size; ) {
    const zc = py / PX_PER_M - WORLD.HALF;
    const rowStep = Math.abs(zc) < WORLD.CITY + 40 ? 4 : 6;
    for (let px = 0; px < size; ) {
      const x = px / PX_PER_M - WORLD.HALF;
      const z = zc;
      const inCity = Math.abs(x) <= WORLD.CITY && Math.abs(z) <= WORLD.CITY;
      const step = inCity || Math.abs(x) < WORLD.CITY + 40 ? Math.min(rowStep, 4) : rowStep;
      const h = groundHeight(x, z);
      let col: string;
      if (h < WORLD.WATER_Y - 0.2) col = h < -4 ? "#0f3352" : "#164a6c";
      else if (inCity) col = "#2a3240";
      else if (Math.max(Math.abs(x), Math.abs(z)) < 700) col = h > 30 ? "#4a5a3a" : h > 8 ? "#3d5233" : "#34482e";
      else col = outerMapColor(h, x, z);
      g.fillStyle = col;
      g.fillRect(px, py, step, rowStep);
      px += step;
    }
    py += rowStep;
  }
  // Highways beyond the city.
  g.strokeStyle = "#6b6f78";
  g.lineWidth = Math.max(2, ROAD_HALF * 2 * PX_PER_M);
  g.lineJoin = g.lineCap = "round";
  for (const r of getRoads()) {
    g.beginPath();
    r.samples.forEach((p, i) => (i ? g.lineTo(toPx(p.x), toPx(p.z)) : g.moveTo(toPx(p.x), toPx(p.z))));
    g.stroke();
  }
  const city = getCity();
  // Park
  g.fillStyle = "#2f5232";
  g.fillRect(toPx(city.park.minX), toPx(city.park.minZ), (city.park.maxX - city.park.minX) * PX_PER_M, (city.park.maxZ - city.park.minZ) * PX_PER_M);
  // Lake on top of the park
  g.fillStyle = "#16486e";
  g.beginPath();
  g.ellipse(toPx(city.lake.x), toPx(city.lake.z), city.lake.rx * PX_PER_M, city.lake.rz * PX_PER_M, 0, 0, Math.PI * 2);
  g.fill();
  // District pavement (streets, yards, apron, runway, the arena pitch).
  const paveCol: Record<number, string> = {
    [PAVE.STREET]: "#4b5566",
    [PAVE.CROSS]: "#4b5566",
    [PAVE.LANE]: "#525b69",
    [PAVE.WALK]: "#3a4250",
    [PAVE.YARD]: "#3e4652",
    [PAVE.APRON]: "#434b57",
    [PAVE.PARKING]: "#39414d",
    [PAVE.RUNWAY]: "#5a6270",
    [PAVE.TAXI]: "#4f5764",
    [PAVE.PITCH]: "#2f6a34",
  };
  const pv = [...city.districts.pave].sort((a, b) => (a.k === PAVE.WALK || a.k === PAVE.YARD || a.k === PAVE.APRON ? 0 : 1) - (b.k === PAVE.WALK || b.k === PAVE.YARD || b.k === PAVE.APRON ? 0 : 1));
  for (const q of pv) {
    g.fillStyle = paveCol[q.k] ?? "#444c58";
    g.fillRect(toPx(q.x0), toPx(q.z0), Math.max(1, (q.x1 - q.x0) * PX_PER_M), Math.max(1, (q.z1 - q.z0) * PX_PER_M));
  }
  // Streets
  g.fillStyle = "#4b5566";
  for (const s of city.streets) {
    g.fillRect(toPx(-WORLD.CITY - 9), toPx(s - WORLD.STREET / 2), (WORLD.CITY * 2 + 18) * PX_PER_M, WORLD.STREET * PX_PER_M);
    g.fillRect(toPx(s - WORLD.STREET / 2), toPx(-WORLD.CITY - 9), WORLD.STREET * PX_PER_M, (WORLD.CITY * 2 + 18) * PX_PER_M);
  }
  // Buildings, brighter when taller
  // (The orbital station floats high above the park; it is not drawn on the city map.)
  // District colliders (arena stands, containers, tanks, the freighter) are drawn too.
  const boxes = city.boxes.filter((b) => b.kind !== "station" && (b.kind !== "solid" || b.id >= city.districts.firstBox)).sort((a, b) => a.maxY - b.maxY);
  for (const b of boxes) {
    const t = Math.min(1, b.maxY / 200);
    const l = Math.round(70 + t * 120);
    g.fillStyle = b.kind === "bridge" ? "#7a6a55" : `rgb(${l}, ${l + 6}, ${l + 20})`;
    g.fillRect(toPx(b.minX), toPx(b.minZ), Math.max(1, (b.maxX - b.minX) * PX_PER_M), Math.max(1, (b.maxZ - b.minZ) * PX_PER_M));
  }
  // Apex tower marker
  g.fillStyle = "#ffd25a";
  g.beginPath();
  g.arc(toPx(city.apex.x), toPx(city.apex.z), 3, 0, Math.PI * 2);
  g.fill();
  // Outer landmarks.
  const dot = (x: number, z: number, r: number, fill: string) => {
    g.fillStyle = fill;
    g.strokeStyle = "rgba(0,0,0,0.6)";
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(toPx(x), toPx(z), r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  };
  dot(LIGHTHOUSE.x, LIGHTHOUSE.z, 3.5, "#ff6a4a");
  dot(OBSERVATORY.x, OBSERVATORY.z, 3.5, "#e8eef5");
  dot(FALLS.x, FALLS.lipZ, 3.5, "#9fe0ff");
  for (const t of turbineSites()) dot(t.x, t.z, 2, "#dfe3e8");
  base = c;
  return c;
}

export interface MapMarker {
  x: number;
  z: number;
  color: string;
  kind: "ally" | "enemy" | "machine" | "boss" | "me" | "pad";
  yaw?: number;
}

export class Minimap {
  readonly canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  /** Metres from the centre to the edge. */
  range = 150;

  constructor(size = 220) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "minimap-canvas";
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = this.canvas.height = Math.round(size * dpr);
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    this.g = this.canvas.getContext("2d")!;
    baseMap();
  }

  toggleZoom() {
    this.range = this.range === 150 ? 420 : 150;
  }

  draw(cx: number, cz: number, camYaw: number, markers: MapMarker[]) {
    const g = this.g;
    const S = this.canvas.width;
    const half = S / 2;
    const scale = half / this.range; // px per metre on the minimap
    g.save();
    g.clearRect(0, 0, S, S);
    g.beginPath();
    g.arc(half, half, half - 1, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = "#0b1424";
    g.fillRect(0, 0, S, S);
    // Rotate so the camera's forward points up.
    g.translate(half, half);
    g.rotate(camYaw);
    const bm = baseMap();
    const k = scale / PX_PER_M;
    g.globalAlpha = 0.95;
    g.drawImage(bm, -(cx + WORLD.HALF) * PX_PER_M * k, -(cz + WORLD.HALF) * PX_PER_M * k, bm.width * k, bm.height * k);
    g.globalAlpha = 1;
    for (const m of markers) {
      if (m.kind === "me") continue;
      let dx = (m.x - cx) * scale;
      let dz = (m.z - cz) * scale;
      const d = Math.hypot(dx, dz);
      const edge = half - 8;
      const clamped = d > edge;
      if (clamped && m.kind !== "boss" && m.kind !== "ally" && m.kind !== "pad") continue;
      if (clamped) {
        dx *= edge / d;
        dz *= edge / d;
      }
      g.fillStyle = m.color;
      g.strokeStyle = "rgba(0,0,0,0.7)";
      g.lineWidth = 2;
      g.beginPath();
      if (m.kind === "machine") g.rect(dx - 3, dz - 3, 6, 6);
      else if (m.kind === "pad") {
        g.moveTo(dx, dz - 6);
        g.lineTo(dx + 6, dz);
        g.lineTo(dx, dz + 6);
        g.lineTo(dx - 6, dz);
        g.closePath();
      }
      else if (m.kind === "boss") {
        g.moveTo(dx, dz - 8);
        g.lineTo(dx + 7, dz + 6);
        g.lineTo(dx - 7, dz + 6);
        g.closePath();
      } else g.arc(dx, dz, m.kind === "enemy" ? 4.5 : 4, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    g.restore();
    // Player arrow (always up)
    g.save();
    g.translate(half, half);
    g.fillStyle = "#ffffff";
    g.strokeStyle = "#0a1220";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -10);
    g.lineTo(7, 8);
    g.lineTo(0, 4);
    g.lineTo(-7, 8);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
    // North marker
    g.save();
    g.translate(half, half);
    g.rotate(camYaw);
    g.fillStyle = "#ffd25a";
    g.font = `bold ${Math.round(S * 0.07)}px "Barlow Condensed", sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("N", 0, -half + 14);
    g.restore();
  }
}
