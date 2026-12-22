// Keyboard / mouse input with pointer lock. Edge-triggered presses are
// consumed once per frame by the game.
export const KEYS = {
  fwd: ["KeyW", "ArrowUp"],
  back: ["KeyS", "ArrowDown"],
  left: ["KeyA", "ArrowLeft"],
  right: ["KeyD", "ArrowRight"],
  jump: ["Space"],
  sprint: ["ShiftLeft", "ShiftRight"],
  down: ["ControlLeft", "KeyC"],
  fly: ["KeyF"],
  skill: ["KeyE"],
  ult: ["KeyQ"],
  secondaryKey: ["KeyR"],
  board: ["Tab"],
  heroes: ["KeyH"],
  chat: ["Enter", "KeyT"],
  map: ["KeyM"],
  power: ["KeyX"],
  car: ["KeyG"],
} as const;
export type Action = keyof typeof KEYS;

export class Input {
  private down = new Set<string>();
  private pressed = new Set<string>();
  mouseDx = 0;
  mouseDy = 0;
  lmb = false;
  rmb = false;
  private lmbPressed = false;
  private rmbPressed = false;
  private mmbPressed = false;
  locked = false;
  /** Disabled while typing in chat or menus are open. */
  enabled = true;
  onLockChange: ((locked: boolean) => void) | null = null;

  constructor(private el: HTMLElement) {
    window.addEventListener("keydown", this.kd);
    window.addEventListener("keyup", this.ku);
    window.addEventListener("blur", this.clear);
    el.addEventListener("mousedown", this.md);
    window.addEventListener("mouseup", this.mu);
    window.addEventListener("mousemove", this.mm);
    el.addEventListener("contextmenu", this.cm);
    document.addEventListener("pointerlockchange", this.plc);
  }

  private isTyping(e: Event) {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  }

  private kd = (e: KeyboardEvent) => {
    if (this.isTyping(e)) return;
    if (e.code === "Tab" || e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    if (!this.down.has(e.code)) this.pressed.add(e.code);
    this.down.add(e.code);
  };
  private ku = (e: KeyboardEvent) => {
    this.down.delete(e.code);
  };
  private md = (e: MouseEvent) => {
    if (!this.locked) return;
    if (e.button === 0) {
      this.lmb = true;
      this.lmbPressed = true;
    } else if (e.button === 2) {
      this.rmb = true;
      this.rmbPressed = true;
    } else if (e.button === 1) {
      e.preventDefault();
      this.mmbPressed = true;
    }
  };
  private mu = (e: MouseEvent) => {
    if (e.button === 0) this.lmb = false;
    else if (e.button === 2) this.rmb = false;
  };
  private mm = (e: MouseEvent) => {
    if (!this.locked) return;
    // Clamp pathological spikes some browsers produce on lock.
    this.mouseDx += Math.max(-300, Math.min(300, e.movementX));
    this.mouseDy += Math.max(-300, Math.min(300, e.movementY));
  };
  private cm = (e: Event) => e.preventDefault();
  private plc = () => {
    this.locked = document.pointerLockElement === this.el;
    if (!this.locked) {
      this.lmb = false;
      this.rmb = false;
    }
    this.onLockChange?.(this.locked);
  };
  clear = () => {
    this.down.clear();
    this.pressed.clear();
    this.lmb = this.rmb = false;
  };

  lock() {
    if (this.locked) return;
    const r = this.el.requestPointerLock?.() as unknown as Promise<void> | undefined;
    r?.catch?.(() => {});
  }
  unlock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  held(a: Action) {
    if (!this.enabled) return false;
    return KEYS[a].some((k) => this.down.has(k));
  }
  /** Key press regardless of `enabled` (for closing in-game menus). */
  rawHit(a: Action) {
    return KEYS[a].some((k) => this.pressed.has(k));
  }
  rawKey(code: string) {
    return this.pressed.has(code);
  }
  /** True once per key press. */
  hit(a: Action) {
    if (!this.enabled) return false;
    return KEYS[a].some((k) => this.pressed.has(k));
  }
  primaryHeld() {
    return this.enabled && this.lmb;
  }
  secondaryHeld() {
    return this.enabled && (this.rmb || this.held("secondaryKey"));
  }
  primaryPressed() {
    return this.enabled && this.lmbPressed;
  }
  /** Power slot: X or the middle mouse button. */
  powerPressed() {
    return this.enabled && (this.mmbPressed || this.hit("power"));
  }
  /** Call at the end of each frame. */
  endFrame() {
    this.pressed.clear();
    this.lmbPressed = this.rmbPressed = this.mmbPressed = false;
    this.mouseDx = this.mouseDy = 0;
  }

  dispose() {
    window.removeEventListener("keydown", this.kd);
    window.removeEventListener("keyup", this.ku);
    window.removeEventListener("blur", this.clear);
    this.el.removeEventListener("mousedown", this.md);
    window.removeEventListener("mouseup", this.mu);
    window.removeEventListener("mousemove", this.mm);
    this.el.removeEventListener("contextmenu", this.cm);
    document.removeEventListener("pointerlockchange", this.plc);
    this.unlock();
  }
}
