import type { World } from './collision';
import { MOVE, TICK_RATE } from './constants';
import { eyeHeight, horizontalSpeed, stepPlayer, type PlayerState, type UserCmd } from './movement';
import type { Vec3 } from './raycast';
import { NUM_SLOTS, SCOPED_SPEED, SLOT_PRIMARY, SLOT_SECONDARY, WEAPON_LIST, WEAPONS, type WeaponDef, type WeaponId } from './weapons';

export const MAX_HEALTH = 100;
const DEG = Math.PI / 180;
/** After this many ticks without firing, the spray pattern restarts and the view recovers faster. */
const RECOVER_DELAY_TICKS = Math.round(0.22 * TICK_RATE);
const PATTERN_RESET_TICKS = Math.round(0.4 * TICK_RATE);

export interface WeaponSlotState {
  weapon: number; // index into WEAPON_LIST, -1 = empty slot
  mag: number;
  reserve: number;
}

/** Everything about a player's combat state that the simulation (and therefore prediction) depends on. */
export interface CombatState {
  health: number;
  alive: boolean;
  slots: WeaponSlotState[];
  current: number; // current slot
  cooldown: number; // ticks until the weapon may fire again
  reload: number; // ticks of reload remaining (0 = not reloading)
  draw: number; // ticks of weapon-draw remaining
  shots: number; // consecutive shots in the current spray
  sinceShot: number; // ticks since the last shot
  punchPitch: number; // view kick (radians), also moves the bullets
  punchYaw: number;
  scoped: boolean;
  triggerHeld: boolean; // for semi-auto: the trigger must be released between shots
}

export interface PlayerSim {
  move: PlayerState;
  combat: CombatState;
}

export interface ShotEvent {
  weapon: number;
  origin: Vec3;
  dirs: Vec3[];
}

export interface StepEvents {
  shots: ShotEvent[];
  reloadStarted: boolean;
  reloadFinished: boolean;
  dryFire: boolean;
  switched: boolean;
}

const emptySlot = (): WeaponSlotState => ({ weapon: -1, mag: 0, reserve: 0 });
const slotFor = (id: WeaponId): WeaponSlotState => {
  const w = WEAPONS[id];
  return { weapon: w.index, mag: w.magSize, reserve: w.reserve };
};

export function createCombat(primary: WeaponId | null = 'rifle'): CombatState {
  return {
    health: MAX_HEALTH, alive: true,
    slots: [primary ? slotFor(primary) : emptySlot(), slotFor('pistol'), slotFor('knife')],
    current: primary ? SLOT_PRIMARY : SLOT_SECONDARY,
    cooldown: 0, reload: 0, draw: 0, shots: 0, sinceShot: 999,
    punchPitch: 0, punchYaw: 0, scoped: false, triggerHeld: false,
  };
}

/** Replace the primary weapon (full ammo) and switch to it. */
export function giveWeapon(c: CombatState, id: WeaponId): void {
  c.slots[SLOT_PRIMARY] = slotFor(id);
  c.current = SLOT_PRIMARY;
  c.draw = WEAPONS[id].drawTicks;
  c.reload = 0;
  c.scoped = false;
}

export function copyCombat(into: CombatState, from: CombatState): void {
  Object.assign(into, from, { slots: from.slots.map((s) => ({ ...s })) });
}

export function createSim(move: PlayerState, primary: WeaponId | null = 'rifle'): PlayerSim {
  return { move, combat: createCombat(primary) };
}

export const currentWeapon = (c: CombatState): WeaponDef => WEAPON_LIST[c.slots[c.current]!.weapon]!;

export const eyePos = (p: PlayerState): Vec3 => ({ x: p.x, y: p.y + eyeHeight(p), z: p.z });

/** Unit view direction (with optional extra pitch/yaw) plus the right/up basis. */
export function viewBasis(yaw: number, pitch: number): { f: Vec3; r: Vec3; u: Vec3 } {
  const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
  const f = { x: -sy * cp, y: sp, z: -cy * cp };
  const r = { x: cy, y: 0, z: -sy };
  const u = { x: sy * f.y, y: -sy * f.x - cy * f.z, z: cy * f.y };
  return { f, r, u };
}

/** Current cone half-angle (tangent) for the weapon given movement state. */
export function inaccuracy(sim: PlayerSim, w: WeaponDef): number {
  const s = w.spread, p = sim.move, c = sim.combat;
  const refSpeed = MOVE.maxSpeed * w.speed;
  let a = s.base + s.move * Math.min(1, horizontalSpeed(p) / refSpeed);
  if (!p.onGround) a += s.air;
  else if (p.crouched) a *= s.crouch;
  a += Math.min(c.shots, s.maxShots) * s.perShot;
  if (w.scope && !c.scoped) a += w.scope.unscopedSpread;
  return a;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic per-(command, pellet): client and server compute identical bullet directions. */
const seedOf = (seq: number, i: number) => (Math.imul(seq, 0x9e3779b1) ^ Math.imul(i + 1, 0x85ebca6b)) >>> 0;

function bulletDirs(sim: PlayerSim, w: WeaponDef, seq: number): Vec3[] {
  const c = sim.combat;
  const melee = w.magSize === 0;
  const { f, r, u } = viewBasis(sim.move.yaw + (melee ? 0 : c.punchYaw), sim.move.pitch + (melee ? 0 : c.punchPitch));
  const cone = melee ? 0 : inaccuracy(sim, w);
  const dirs: Vec3[] = [];
  for (let i = 0; i < w.pellets; i++) {
    const rnd = mulberry32(seedOf(seq, i));
    const radius = cone * Math.sqrt(rnd());
    const theta = rnd() * Math.PI * 2;
    const ox = Math.cos(theta) * radius, oy = Math.sin(theta) * radius;
    const dx = f.x + r.x * ox + u.x * oy, dy = f.y + r.y * ox + u.y * oy, dz = f.z + r.z * ox + u.z * oy;
    const len = Math.hypot(dx, dy, dz);
    dirs.push({ x: dx / len, y: dy / len, z: dz / len });
  }
  return dirs;
}

/**
 * One tick of movement + weapons for one player. Deterministic and shared by the server and the
 * client's prediction. It reports shots but does not resolve hits (the server does that).
 */
export function stepSim(sim: PlayerSim, cmd: UserCmd, world: World, seq: number): StepEvents {
  const ev: StepEvents = { shots: [], reloadStarted: false, reloadFinished: false, dryFire: false, switched: false };
  const c = sim.combat;
  if (!c.alive) return ev;

  // --- weapon switch ---
  const want = cmd.slot;
  if (want !== c.current && want >= 0 && want < NUM_SLOTS && c.slots[want]!.weapon >= 0) {
    c.current = want;
    c.draw = WEAPON_LIST[c.slots[want]!.weapon]!.drawTicks;
    c.reload = 0;
    c.scoped = false;
    ev.switched = true;
  }
  const slot = c.slots[c.current]!;
  const w = WEAPON_LIST[slot.weapon]!;

  c.scoped = !!w.scope && cmd.scope && c.reload === 0 && c.draw === 0;
  stepPlayer(sim.move, cmd, world, MOVE.maxSpeed * w.speed * (c.scoped ? SCOPED_SPEED : 1));

  // --- timers ---
  if (c.cooldown > 0) c.cooldown--;
  if (c.draw > 0) c.draw--;
  if (c.reload > 0) {
    c.reload--;
    if (c.reload === 0) {
      const take = Math.min(w.magSize - slot.mag, slot.reserve);
      slot.mag += take;
      slot.reserve -= take;
      ev.reloadFinished = true;
    }
  }

  const startReload = () => {
    if (w.magSize > 0 && slot.mag < w.magSize && slot.reserve > 0 && c.reload === 0) {
      c.reload = w.reloadTicks;
      c.scoped = false;
      ev.reloadStarted = true;
    }
  };

  if (cmd.reload && c.draw === 0) startReload();

  // --- fire ---
  let fired = false;
  const pressed = cmd.fire && !c.triggerHeld;
  if (cmd.fire && c.cooldown === 0 && c.reload === 0 && c.draw === 0 && (w.auto || pressed)) {
    if (w.magSize === 0) {
      c.cooldown = w.intervalTicks;
      ev.shots.push({ weapon: w.index, origin: eyePos(sim.move), dirs: bulletDirs(sim, w, seq) });
      fired = true;
    } else if (slot.mag > 0) {
      slot.mag--;
      c.cooldown = w.intervalTicks;
      ev.shots.push({ weapon: w.index, origin: eyePos(sim.move), dirs: bulletDirs(sim, w, seq) });
      fired = true;
      // recoil applied after this shot's direction was computed: the first bullet is always accurate
      const pat = w.recoil.pattern;
      if (pat) {
        // follow the weapon's fixed spray shape: add the step from pattern[n] to pattern[n + 1]
        const i = Math.min(c.shots, pat.length - 2);
        const a = pat[i]!, b = pat[i + 1]!;
        c.punchPitch += (b[1] - a[1]) * DEG;
        c.punchYaw -= (b[0] - a[0]) * DEG; // pattern x is "right"; our yaw turns left when positive
      } else {
        const growth = 1 + Math.min(c.shots, 8) * 0.12;
        c.punchPitch += w.recoil.pitch * growth;
        c.punchYaw += w.recoil.yaw * Math.sin(c.shots * 2.1);
      }
      c.shots++;
    } else {
      if (pressed) ev.dryFire = true;
      startReload(); // empty magazine: reload automatically
    }
  }
  c.triggerHeld = cmd.fire;

  // --- recoil recovery ---
  if (fired) {
    c.sinceShot = 0;
  } else {
    c.sinceShot = Math.min(c.sinceShot + 1, 9999);
    if (c.sinceShot > PATTERN_RESET_TICKS) c.shots = 0;
  }
  // The kick holds while you keep firing (so a spray follows its pattern exactly) and only recovers once you stop.
  const decay = fired || c.sinceShot <= RECOVER_DELAY_TICKS ? 1 : 0.92;
  c.punchPitch *= decay;
  c.punchYaw *= decay;
  if (Math.abs(c.punchPitch) < 1e-5) c.punchPitch = 0;
  if (Math.abs(c.punchYaw) < 1e-5) c.punchYaw = 0;
  return ev;
}

// ---- wire packing for the owner's snapshot ----

export function packCombat(c: CombatState): number[] {
  const out = [
    c.health, c.alive ? 1 : 0, c.current, c.cooldown, c.reload, c.draw, c.shots, c.sinceShot,
    c.punchPitch, c.punchYaw, c.scoped ? 1 : 0, c.triggerHeld ? 1 : 0,
  ];
  for (const s of c.slots) out.push(s.weapon, s.mag, s.reserve);
  return out;
}

export function unpackCombat(a: number[]): CombatState | null {
  if (a.length !== 12 + NUM_SLOTS * 3 || !a.every((v) => Number.isFinite(v))) return null;
  const slots: WeaponSlotState[] = [];
  for (let i = 0; i < NUM_SLOTS; i++) slots.push({ weapon: a[12 + i * 3]!, mag: a[13 + i * 3]!, reserve: a[14 + i * 3]! });
  return {
    health: a[0]!, alive: a[1] === 1, current: a[2]!, cooldown: a[3]!, reload: a[4]!, draw: a[5]!, shots: a[6]!, sinceShot: a[7]!,
    punchPitch: a[8]!, punchYaw: a[9]!, scoped: a[10] === 1, triggerHeld: a[11] === 1, slots,
  };
}
