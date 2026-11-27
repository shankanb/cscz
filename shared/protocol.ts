import type { MatchSettings } from './match';
import type { PlayerState, UserCmd } from './movement';
import { NUM_SLOTS } from './weapons';

export type Team = 'T' | 'CT';
export type Phase = 'lobby' | 'playing';

export const MAX_PLAYERS = 10;
export const MAX_PER_TEAM = 5;
export const SNAPSHOT_EVERY_TICKS = 2; // 64 Hz tick => 32 snapshots/s
export const MAX_NAME_LENGTH = 16;
export const MAX_CMDS_PER_MESSAGE = 32;

export interface LobbyPlayer {
  id: number;
  name: string;
  team: Team;
  ping: number;
}

// ---- wire formats (compact arrays keep JSON small; swap for binary later without touching callers) ----

export const BTN_JUMP = 1;
export const BTN_CROUCH = 2;
export const BTN_WALK = 4;
export const BTN_FIRE = 8;
export const BTN_RELOAD = 16;
export const BTN_SCOPE = 32;
export const BTN_USE = 64;

export const FLAG_GROUND = 1;
export const FLAG_CROUCH = 2;
export const FLAG_JUMP_HELD = 4;
export const FLAG_ALIVE = 8;
// bits 4+ of flags hold the weapon index being held (0..15)

/** [seq, forward, side, yaw, pitch, buttons, slot, viewTick] */
export type WireCmd = [number, number, number, number, number, number, number, number];
/** [id, x, y, z, vx, vy, vz, yaw, pitch, flags] */
export type PackedPlayer = [number, number, number, number, number, number, number, number, number, number];

export type RoundState = 'freeze' | 'live' | 'planted' | 'roundend';
export type BombPhase = 'carried' | 'dropped' | 'planted';

/**
 * Round / match state, sent to each player (about 16 times a second and on every change). It is built per
 * recipient: the bomb's position is included for T while it is carried or dropped, and for everyone once planted.
 */
export interface MatchMsg {
  t: 'match';
  round: number;
  state: RoundState;
  ticksLeft: number;
  tScore: number;
  ctScore: number;
  aliveT: number;
  aliveCT: number;
  money: number;
  canBuy: boolean;
  /** What you are doing right now with the use key, and how far along it is (0..1). */
  action: 'plant' | 'defuse' | null;
  progress: number;
  carrying: boolean;
  bomb: { x: number; z: number; phase: BombPhase } | null;
  /** Name of the site the bomb was planted at ('' if not planted). */
  planted: string;
  winner: Team | null;
  reason: string;
  /** True while you are waiting for the next round (joined mid-round, or eliminated). */
  waiting: boolean;
}

export type ClientMsg =
  | { t: 'join'; name: string }
  | { t: 'team'; team: Team }
  | { t: 'start' }
  | { t: 'respawn' }
  | { t: 'primary'; weapon: number } // dev only (off by default): pick a primary weapon for free
  | { t: 'buy'; item: string }
  | { t: 'settings'; settings: Record<string, unknown> } // host only, lobby only; validated by the server
  | { t: 'cmds'; cmds: WireCmd[] }
  | { t: 'ping'; ts: number; rtt: number };

export type ServerMsg =
  | { t: 'welcome'; id: number; tickRate: number; map: string }
  | { t: 'lobby'; phase: Phase; hostId: number; players: LobbyPlayer[]; canStart: boolean; startReason: string; settings: MatchSettings }
  | MatchMsg
  | { t: 'snap'; tick: number; ack: number; players: PackedPlayer[]; self?: number[] }
  | { t: 'pong'; ts: number }
  | { t: 'notice'; msg: string }
  // combat events
  /**
   * Someone else fired (for flash + sound + paint). `hits` = flattened world impacts
   * [x, y, z, nx, ny, nz, ...]; `pv` = flattened paint hits on players [victimId, dx, dy, dz, ...]
   * with the offset measured from the victim's feet.
   */
  | { t: 'shot'; id: number; weapon: number; hits?: number[]; pv?: number[] }
  | { t: 'hit'; victim: number; dmg: number; head: boolean; kill: boolean } // you hit someone
  | { t: 'hurt'; dmg: number; fx: number; fz: number; by: number } // you were hit; fx,fz = attacker position
  | { t: 'kill'; killer: number; victim: number; weapon: number; head: boolean };

export function packCmd(seq: number, c: UserCmd): WireCmd {
  const buttons =
    (c.jump ? BTN_JUMP : 0) | (c.crouch ? BTN_CROUCH : 0) | (c.walk ? BTN_WALK : 0) |
    (c.fire ? BTN_FIRE : 0) | (c.reload ? BTN_RELOAD : 0) | (c.scope ? BTN_SCOPE : 0) | (c.use ? BTN_USE : 0);
  return [seq, c.forward, c.side, c.yaw, c.pitch, buttons, c.slot, c.viewTick];
}

export function unpackCmd(w: WireCmd): { seq: number; cmd: UserCmd } {
  return {
    seq: w[0],
    cmd: {
      forward: w[1], side: w[2], yaw: w[3], pitch: w[4],
      jump: (w[5] & BTN_JUMP) !== 0,
      crouch: (w[5] & BTN_CROUCH) !== 0,
      walk: (w[5] & BTN_WALK) !== 0,
      fire: (w[5] & BTN_FIRE) !== 0,
      reload: (w[5] & BTN_RELOAD) !== 0,
      scope: (w[5] & BTN_SCOPE) !== 0,
      use: (w[5] & BTN_USE) !== 0,
      slot: w[6],
      viewTick: w[7],
    },
  };
}

export function packPlayer(id: number, p: PlayerState, alive: boolean, weapon: number): PackedPlayer {
  const flags =
    (p.onGround ? FLAG_GROUND : 0) | (p.crouched ? FLAG_CROUCH : 0) | (p.jumpHeld ? FLAG_JUMP_HELD : 0) |
    (alive ? FLAG_ALIVE : 0) | ((weapon & 15) << 4);
  return [id, p.x, p.y, p.z, p.vx, p.vy, p.vz, p.yaw, p.pitch, flags];
}

export function unpackPlayer(a: PackedPlayer): { id: number; state: PlayerState; alive: boolean; weapon: number } {
  return {
    id: a[0],
    alive: (a[9] & FLAG_ALIVE) !== 0,
    weapon: (a[9] >> 4) & 15,
    state: {
      x: a[1], y: a[2], z: a[3], vx: a[4], vy: a[5], vz: a[6], yaw: a[7], pitch: a[8],
      onGround: (a[9] & FLAG_GROUND) !== 0,
      crouched: (a[9] & FLAG_CROUCH) !== 0,
      jumpHeld: (a[9] & FLAG_JUMP_HELD) !== 0,
    },
  };
}

export function sanitizeName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME_LENGTH);
  return s || 'Player';
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Parse and validate an untrusted client message. Returns null for anything malformed. */
export function parseClientMsg(raw: string): ClientMsg | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null) return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'join':
      return { t: 'join', name: sanitizeName(typeof o.name === 'string' ? o.name : '') };
    case 'team':
      return o.team === 'T' || o.team === 'CT' ? { t: 'team', team: o.team } : null;
    case 'start':
      return { t: 'start' };
    case 'respawn':
      return { t: 'respawn' };
    case 'primary':
      return Number.isInteger(o.weapon) ? { t: 'primary', weapon: o.weapon as number } : null;
    case 'buy':
      return typeof o.item === 'string' && o.item.length <= 16 ? { t: 'buy', item: o.item } : null;
    case 'settings':
      return typeof o.settings === 'object' && o.settings !== null && !Array.isArray(o.settings)
        ? { t: 'settings', settings: o.settings as Record<string, unknown> }
        : null;
    case 'ping':
      return isNum(o.ts) ? { t: 'ping', ts: o.ts, rtt: isNum(o.rtt) ? clamp(o.rtt, 0, 9999) : 0 } : null;
    case 'cmds': {
      if (!Array.isArray(o.cmds) || o.cmds.length > MAX_CMDS_PER_MESSAGE) return null;
      const cmds: WireCmd[] = [];
      for (const c of o.cmds as unknown[]) {
        if (!Array.isArray(c) || c.length !== 8 || !c.every(isNum)) return null;
        const [seq, forward, side, yaw, pitch, buttons, slot, viewTick] = c as number[] as WireCmd;
        if (!Number.isInteger(seq) || seq < 0 || seq > 2 ** 31 || !Number.isInteger(buttons)) return null;
        if (!Number.isInteger(slot) || slot < 0 || slot >= NUM_SLOTS) return null;
        if (Math.abs(yaw) > 1e6 || Math.abs(viewTick) > 1e12) return null;
        cmds.push([seq, clamp(forward, -1, 1), clamp(side, -1, 1), yaw, clamp(pitch, -Math.PI / 2, Math.PI / 2), buttons & 127, slot, viewTick]);
      }
      return { t: 'cmds', cmds };
    }
    default:
      return null;
  }
}
