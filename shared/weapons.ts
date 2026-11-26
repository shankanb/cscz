import { TICK_RATE } from './constants';

export type WeaponId = 'knife' | 'pistol' | 'smg' | 'rifle' | 'shotgun' | 'sniper';

/** Inventory slots, CS-style: 1 = primary, 2 = secondary, 3 = melee. */
export const SLOT_PRIMARY = 0;
export const SLOT_SECONDARY = 1;
export const SLOT_MELEE = 2;
export const NUM_SLOTS = 3;

export interface WeaponDef {
  id: WeaponId;
  index: number; // position in WEAPON_LIST; used on the wire
  name: string;
  slot: number;
  damage: number; // per pellet
  pellets: number;
  headMult: number;
  rangeMod: number; // damage multiplier per 500 units travelled
  range: number;
  intervalTicks: number;
  auto: boolean;
  magSize: number; // 0 => melee
  reserve: number;
  reloadTicks: number;
  drawTicks: number;
  speed: number; // multiplier on MOVE.maxSpeed
  /** Inaccuracy is a cone half-angle as a tangent (~radians). */
  spread: { base: number; move: number; air: number; crouch: number; perShot: number; maxShots: number };
  recoil: { pitch: number; yaw: number };
  scope?: { fov: number; unscopedSpread: number }; // fov = vertical degrees while scoped
  color: number; // placeholder model colour
  size: [number, number, number]; // placeholder model box (width, height, length)
}

const t = (seconds: number) => Math.round(seconds * TICK_RATE);

/** One weapon per category. Numbers are tuned to feel familiar; they are all data and easy to tweak. */
export const WEAPON_LIST: readonly WeaponDef[] = [
  {
    id: 'knife', index: 0, name: 'Knife', slot: SLOT_MELEE,
    damage: 50, pellets: 1, headMult: 1, rangeMod: 1, range: 64,
    intervalTicks: t(0.5), auto: false, magSize: 0, reserve: 0, reloadTicks: 0, drawTicks: t(0.3),
    speed: 1.0,
    spread: { base: 0, move: 0, air: 0, crouch: 1, perShot: 0, maxShots: 0 },
    recoil: { pitch: 0, yaw: 0 },
    color: 0xbfc7cc, size: [1.5, 3, 22],
  },
  {
    id: 'pistol', index: 1, name: 'Pistol', slot: SLOT_SECONDARY,
    damage: 34, pellets: 1, headMult: 4, rangeMod: 0.9, range: 8192,
    intervalTicks: t(0.16), auto: false, magSize: 13, reserve: 39, reloadTicks: t(2.2), drawTicks: t(0.4),
    speed: 0.96,
    spread: { base: 0.004, move: 0.05, air: 0.08, crouch: 0.6, perShot: 0.003, maxShots: 4 },
    recoil: { pitch: 0.012, yaw: 0.002 },
    color: 0x3a3f44, size: [3, 5, 16],
  },
  {
    id: 'smg', index: 2, name: 'SMG', slot: SLOT_PRIMARY,
    damage: 26, pellets: 1, headMult: 3.5, rangeMod: 0.86, range: 8192,
    intervalTicks: t(0.085), auto: true, magSize: 30, reserve: 120, reloadTicks: t(2.6), drawTicks: t(0.45),
    speed: 0.96,
    spread: { base: 0.006, move: 0.04, air: 0.07, crouch: 0.65, perShot: 0.0015, maxShots: 12 },
    recoil: { pitch: 0.010, yaw: 0.004 },
    color: 0x4a5056, size: [3.5, 6, 24],
  },
  {
    id: 'rifle', index: 3, name: 'Rifle', slot: SLOT_PRIMARY,
    damage: 33, pellets: 1, headMult: 4, rangeMod: 0.98, range: 8192,
    intervalTicks: t(0.1), auto: true, magSize: 30, reserve: 90, reloadTicks: t(2.5), drawTicks: t(0.55),
    speed: 0.86,
    spread: { base: 0.003, move: 0.06, air: 0.09, crouch: 0.6, perShot: 0.002, maxShots: 10 },
    recoil: { pitch: 0.014, yaw: 0.006 },
    color: 0x5a4a32, size: [3.5, 7, 34],
  },
  {
    id: 'shotgun', index: 4, name: 'Shotgun', slot: SLOT_PRIMARY,
    damage: 9, pellets: 8, headMult: 2, rangeMod: 0.7, range: 4096,
    intervalTicks: t(0.88), auto: false, magSize: 8, reserve: 32, reloadTicks: t(2.8), drawTicks: t(0.55),
    speed: 0.92,
    spread: { base: 0.035, move: 0.01, air: 0.02, crouch: 0.85, perShot: 0, maxShots: 0 },
    recoil: { pitch: 0.03, yaw: 0.004 },
    color: 0x6b4a2a, size: [4, 6, 32],
  },
  {
    id: 'sniper', index: 5, name: 'Sniper', slot: SLOT_PRIMARY,
    damage: 115, pellets: 1, headMult: 4, rangeMod: 0.99, range: 8192,
    intervalTicks: t(1.5), auto: false, magSize: 10, reserve: 30, reloadTicks: t(3.7), drawTicks: t(0.9),
    speed: 0.8,
    spread: { base: 0.0005, move: 0.18, air: 0.25, crouch: 0.7, perShot: 0, maxShots: 0 },
    recoil: { pitch: 0.05, yaw: 0.002 },
    scope: { fov: 20, unscopedSpread: 0.07 },
    color: 0x2f3d2f, size: [3.5, 7, 46],
  },
];

export const WEAPONS: Readonly<Record<WeaponId, WeaponDef>> = Object.fromEntries(
  WEAPON_LIST.map((w) => [w.id, w]),
) as Record<WeaponId, WeaponDef>;

/** Primary weapons a player can pick (until the buy menu replaces the dev selector). */
export const PRIMARY_IDS: WeaponId[] = ['smg', 'rifle', 'shotgun', 'sniper'];

/** Speed multiplier while looking through a scope. */
export const SCOPED_SPEED = 0.75;

/** Damage after distance falloff and hit group. Armor will plug in here (milestone 5). */
export function damageFor(w: WeaponDef, distance: number, group: 'head' | 'body' | 'legs'): number {
  const falloff = w.rangeMod === 1 ? 1 : Math.pow(w.rangeMod, distance / 500);
  const mult = group === 'head' ? w.headMult : group === 'legs' ? 0.75 : 1;
  return w.damage * falloff * mult;
}
