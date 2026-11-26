import type { World } from '../shared/collision';
import { copyCombat, stepSim, type CombatState, type PlayerSim, type StepEvents } from '../shared/combat';
import type { PlayerState, UserCmd } from '../shared/movement';
import { packCmd, type WireCmd } from '../shared/protocol';

/** Errors larger than this (units) are snapped instead of smoothed (respawn, teleport, big desync). */
export const SNAP_DISTANCE = 64;
const MAX_PENDING = 256;

/**
 * Client-side prediction (Source-style): every input tick is applied locally at once and remembered.
 * When the server's authoritative state arrives, drop the commands it has processed, rewind to the
 * server state, and replay the rest. Weapons (ammo, cooldowns, recoil, bullet spread) are part of the
 * same deterministic simulation, so they are predicted exactly like movement.
 * No DOM / three.js here so it can be unit-tested.
 */
export class Predictor {
  readonly sim: PlayerSim;
  prev: { x: number; y: number; z: number };
  /** Visual-only correction added to the predicted position; decays to zero. */
  readonly offset = { x: 0, y: 0, z: 0 };
  seq = 0;
  readonly pending: { seq: number; cmd: UserCmd }[] = [];

  constructor(private readonly world: World, initial: PlayerSim) {
    this.sim = { move: { ...initial.move }, combat: { ...initial.combat, slots: initial.combat.slots.map((s) => ({ ...s })) } };
    this.prev = { x: initial.move.x, y: initial.move.y, z: initial.move.z };
  }

  get player(): PlayerState { return this.sim.move; }
  get combat(): CombatState { return this.sim.combat; }

  /** Run one local tick. Returns the command to send and what happened (shots, reloads...) for effects. */
  localTick(cmd: UserCmd, keepPending = true): { wire: WireCmd; events: StepEvents } {
    const p = this.sim.move;
    this.prev = { x: p.x, y: p.y, z: p.z };
    const seq = ++this.seq;
    const events = stepSim(this.sim, cmd, this.world, seq);
    if (keepPending) {
      this.pending.push({ seq, cmd: { ...cmd } });
      if (this.pending.length > MAX_PENDING) this.pending.shift();
    }
    return { wire: packCmd(seq, cmd), events };
  }

  /** Apply an authoritative state. Returns the size of the correction in world units. */
  reconcile(serverMove: PlayerState, serverCombat: CombatState, ack: number): number {
    const p = this.sim.move;
    const bx = p.x, by = p.y, bz = p.z;
    while (this.pending.length && this.pending[0]!.seq <= ack) this.pending.shift();
    Object.assign(p, serverMove);
    copyCombat(this.sim.combat, serverCombat);
    for (const c of this.pending) stepSim(this.sim, c.cmd, this.world, c.seq); // events are ignored on replay

    const dx = p.x - bx, dy = p.y - by, dz = p.z - bz;
    const err = Math.hypot(dx, dy, dz);
    if (err > SNAP_DISTANCE) {
      this.offset.x = this.offset.y = this.offset.z = 0;
      this.prev = { x: p.x, y: p.y, z: p.z };
    } else if (err > 0) {
      // Keep what is on screen continuous: shift prev with the correction, hide it in the offset.
      this.offset.x -= dx; this.offset.y -= dy; this.offset.z -= dz;
      this.prev = { x: this.prev.x + dx, y: this.prev.y + dy, z: this.prev.z + dz };
    }
    return err;
  }

  /** Fade out the visual correction. */
  decay(dt: number): void {
    const k = Math.exp(-dt * 14);
    const o = this.offset;
    o.x *= k; o.y *= k; o.z *= k;
    if (Math.abs(o.x) + Math.abs(o.y) + Math.abs(o.z) < 0.01) o.x = o.y = o.z = 0;
  }

  /** Position to draw: between the last two ticks, plus the smoothed correction. */
  renderPos(alpha: number): { x: number; y: number; z: number } {
    const p = this.sim.move, a = this.prev, o = this.offset;
    return {
      x: a.x + (p.x - a.x) * alpha + o.x,
      y: a.y + (p.y - a.y) * alpha + o.y,
      z: a.z + (p.z - a.z) * alpha + o.z,
    };
  }
}
