/** Distance between footsteps while running (world units). */
export const STRIDE = 100;
/** Movement below this fraction of run speed is silent (walking with Shift, crouching) like in classic tactical shooters. */
export const SILENT_FRACTION = 0.62;

export interface MoverState {
  onGround: boolean;
  speed: number; // horizontal speed
  vy: number;
  runSpeed: number; // full run speed for the held weapon
}

export interface MoverEvents {
  step: boolean;
  jump: boolean;
  /** 0 = no landing, otherwise impact strength 0..1 */
  land: number;
}

/**
 * Turns movement into discrete sound events. Used for the local player (every simulation tick) and
 * for remote players (every frame, from interpolated snapshots), so both behave the same way.
 */
export class Footsteps {
  private acc = STRIDE * 0.5;
  private wasGround = true;
  private lastVy = 0;

  update(s: MoverState, dt: number): MoverEvents {
    const ev: MoverEvents = { step: false, jump: false, land: 0 };
    if (this.wasGround && !s.onGround && s.vy > 200) ev.jump = true;
    if (!this.wasGround && s.onGround && this.lastVy < -150) ev.land = Math.min(1, (-this.lastVy - 150) / 550);

    if (s.onGround) {
      if (s.speed >= SILENT_FRACTION * s.runSpeed) {
        this.acc += s.speed * dt;
        if (this.acc >= STRIDE) {
          this.acc -= STRIDE;
          ev.step = true;
        }
      } else {
        this.acc = STRIDE * 0.5; // the next run-up starts with a step soon
      }
    }
    this.wasGround = s.onGround;
    this.lastVy = s.vy;
    return ev;
  }
}
