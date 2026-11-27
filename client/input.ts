import type { UserCmd } from '../shared/movement';

const DEG = Math.PI / 180;
const BLOCKED_WHEN_LOCKED = new Set(['Space', 'ControlLeft', 'ControlRight', 'Tab', 'F3', 'F5']);

/** Keyboard + mouse input. View angles update per mouse event; everything else is sampled per tick. */
export class Input {
  yaw = 0;
  pitch = 0;
  locked = false;
  /** Source-style: degrees per mouse count = 0.022 * sensitivity. */
  sensitivity = 2.0;
  /** Multiplier applied while zoomed so aiming feels the same through a scope. */
  sensitivityScale = 1;
  slot = 0;
  scopeWanted = false;
  private fireHeld = false;
  private wheel = 0;
  private keys = new Set<string>();
  private pressed = new Set<string>();

  constructor(private readonly target: HTMLElement, onLockChange: (locked: boolean) => void) {
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === target;
      if (!this.locked) { this.keys.clear(); this.fireHeld = false; }
      onLockChange(this.locked);
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      const k = 0.022 * this.sensitivity * this.sensitivityScale * DEG;
      this.yaw -= e.movementX * k;
      this.pitch -= e.movementY * k;
      const lim = 89 * DEG;
      this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
    });
    document.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      if (e.button === 0) this.fireHeld = true;
      else if (e.button === 2) this.scopeWanted = !this.scopeWanted;
    });
    document.addEventListener('mouseup', (e) => { if (e.button === 0) this.fireHeld = false; });
    document.addEventListener('contextmenu', (e) => { if (this.locked) e.preventDefault(); });
    document.addEventListener('wheel', (e) => { if (this.locked) this.wheel += Math.sign(e.deltaY); }, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (this.locked && BLOCKED_WHEN_LOCKED.has(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.fireHeld = false; });
  }

  requestLock(): void {
    const el = this.target as HTMLElement & {
      requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> | void;
    };
    try {
      const r = el.requestPointerLock({ unadjustedMovement: true });
      if (r && typeof (r as Promise<void>).catch === 'function') {
        (r as Promise<void>).catch(() => el.requestPointerLock()); // raw input unsupported: fall back
      }
    } catch {
      el.requestPointerLock();
    }
  }

  /** Is this key held right now (only while the mouse is captured)? */
  isDown(code: string): boolean {
    return this.locked && this.keys.has(code);
  }

  /** True once per key press (for one-shot actions). */
  consume(code: string): boolean {
    return this.pressed.delete(code);
  }

  /** Accumulated mouse-wheel notches since the last call (+1 = scroll down). */
  takeWheel(): number {
    const w = this.wheel;
    this.wheel = 0;
    return w;
  }

  sample(): UserCmd {
    const down = (c: string) => this.locked && this.keys.has(c);
    return {
      forward: (down('KeyW') ? 1 : 0) - (down('KeyS') ? 1 : 0),
      side: (down('KeyD') ? 1 : 0) - (down('KeyA') ? 1 : 0),
      yaw: this.yaw,
      pitch: this.pitch,
      jump: down('Space'),
      crouch: down('ControlLeft') || down('ControlRight') || down('KeyC'),
      walk: down('ShiftLeft') || down('ShiftRight'),
      fire: this.locked && this.fireHeld,
      reload: down('KeyR'),
      scope: this.scopeWanted,
      use: down('KeyE'),
      slot: this.slot,
      viewTick: 0, // filled in by the game (it knows the server clock)
    };
  }
}
