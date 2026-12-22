// World-anchored DOM overlay: nameplates with health bars above heroes and
// machines, and floating damage / heal numbers. Positions are projected every
// frame and applied with transforms (no React re-renders).
import * as THREE from "three";

interface Plate {
  el: HTMLDivElement;
  name: HTMLDivElement;
  bar: HTMLDivElement;
  fill: HTMLDivElement;
  used: boolean;
}

interface Num {
  el: HTMLDivElement;
  x: number;
  y: number;
  z: number;
  t: number;
  life: number;
  dx: number;
}

export interface PlateInfo {
  id: string;
  x: number;
  y: number;
  z: number;
  name: string;
  hpFrac: number;
  color: string;
  /** 0..1 opacity driven by distance. */
  alpha: number;
  boss?: boolean;
}

const v = new THREE.Vector3();

export class Overlay {
  readonly root: HTMLDivElement;
  private plates = new Map<string, Plate>();
  private nums: Num[] = [];
  private pool: HTMLDivElement[] = [];
  private w = 1;
  private h = 1;

  constructor(parent: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "world-overlay";
    parent.appendChild(this.root);
  }

  resize(w: number, h: number) {
    this.w = w;
    this.h = h;
  }

  private project(x: number, y: number, z: number, cam: THREE.Camera): { sx: number; sy: number; ok: boolean } {
    v.set(x, y, z).project(cam);
    const ok = v.z < 1 && v.z > -1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2;
    return { sx: (v.x * 0.5 + 0.5) * this.w, sy: (-v.y * 0.5 + 0.5) * this.h, ok };
  }

  /** Update all plates for this frame; plates not listed are hidden. */
  plates_(list: PlateInfo[], cam: THREE.Camera) {
    for (const p of this.plates.values()) p.used = false;
    for (const info of list) {
      let p = this.plates.get(info.id);
      if (!p) {
        const el = document.createElement("div");
        el.className = "plate";
        const name = document.createElement("div");
        name.className = "plate-name";
        const bar = document.createElement("div");
        bar.className = "plate-bar";
        const fill = document.createElement("div");
        fill.className = "plate-fill";
        bar.appendChild(fill);
        el.append(name, bar);
        this.root.appendChild(el);
        p = { el, name, bar, fill, used: true };
        this.plates.set(info.id, p);
      }
      p.used = true;
      const pr = this.project(info.x, info.y, info.z, cam);
      if (!pr.ok || info.alpha <= 0.02) {
        p.el.style.display = "none";
        continue;
      }
      p.el.style.display = "";
      p.el.style.transform = `translate(${pr.sx.toFixed(1)}px, ${pr.sy.toFixed(1)}px) translate(-50%, -100%)`;
      p.el.style.opacity = info.alpha.toFixed(2);
      if (p.name.textContent !== info.name) p.name.textContent = info.name;
      p.name.style.color = info.color;
      p.fill.style.width = `${Math.max(0, Math.min(1, info.hpFrac)) * 100}%`;
      p.fill.style.background = info.color;
      p.el.classList.toggle("boss", !!info.boss);
    }
    for (const [id, p] of this.plates) {
      if (p.used) continue;
      p.el.remove();
      this.plates.delete(id);
    }
  }

  number(x: number, y: number, z: number, text: string, cls: string) {
    const el = this.pool.pop() ?? document.createElement("div");
    el.className = `dmg-num ${cls}`;
    el.textContent = text;
    this.root.appendChild(el);
    this.nums.push({ el, x, y, z, t: 0, life: 0.9, dx: (Math.random() - 0.5) * 40 });
    if (this.nums.length > 40) this.recycle(0);
  }

  private recycle(i: number) {
    const n = this.nums[i];
    n.el.remove();
    this.pool.push(n.el);
    this.nums.splice(i, 1);
  }

  update(dt: number, cam: THREE.Camera) {
    for (let i = this.nums.length - 1; i >= 0; i--) {
      const n = this.nums[i];
      n.t += dt;
      if (n.t >= n.life) {
        this.recycle(i);
        continue;
      }
      const f = n.t / n.life;
      const pr = this.project(n.x, n.y, n.z, cam);
      if (!pr.ok) {
        n.el.style.display = "none";
        continue;
      }
      n.el.style.display = "";
      const rise = 40 * f;
      const s = f < 0.15 ? 0.6 + (f / 0.15) * 0.7 : 1.3 - Math.min(0.3, (f - 0.15) * 0.6);
      n.el.style.transform = `translate(${(pr.sx + n.dx * f).toFixed(1)}px, ${(pr.sy - rise).toFixed(1)}px) translate(-50%, -50%) scale(${s.toFixed(2)})`;
      n.el.style.opacity = f > 0.65 ? ((1 - f) / 0.35).toFixed(2) : "1";
    }
  }

  dispose() {
    this.root.remove();
    this.plates.clear();
    this.nums = [];
  }
}
