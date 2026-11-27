import type { WeaponId } from './weapons';

/** What the buy menu sells (the pistol and paddle are free). Armor and grenades arrive in milestone 5. */
export const PRICES = { smg: 1250, rifle: 2700, shotgun: 1200, sniper: 4750 } as const;
export type BuyableId = keyof typeof PRICES;
export const BUYABLE: BuyableId[] = ['smg', 'shotgun', 'rifle', 'sniper'];
export const isBuyable = (id: unknown): id is BuyableId => typeof id === 'string' && id in PRICES;

/** Money for eliminating an enemy, by weapon: close-range tools pay more, long-range tools pay less. */
export const KILL_REWARD: Record<WeaponId, number> = {
  knife: 1500, pistol: 300, smg: 600, rifle: 300, shotgun: 900, sniper: 100,
};

export const WIN_BONUS = 3250;
export const LOSS_BASE = 1400;
export const LOSS_STEP = 500;
export const LOSS_MAX = 3400;
/** Paid to every T when the bomb was planted but the round was still lost. */
export const PLANT_BONUS = 800;

/** Consolation money for a loss; `streak` counts consecutive losses including this one (1 = first). */
export function lossBonus(streak: number): number {
  return Math.min(LOSS_MAX, LOSS_BASE + LOSS_STEP * Math.max(0, streak - 1));
}

// ---- bomb and round rules (world units / seconds) ----

/** Seconds the winner banner is shown before the next round (or the end of the match). */
export const ROUND_END_SECONDS = 5;
/** A T walking this close to a dropped bomb picks it up. */
export const PICKUP_RANGE = 60;
/** A defuser must be this close to the planted bomb. */
export const DEFUSE_RANGE = 80;
/** Planting and defusing need you to stand (nearly) still. */
export const USE_MAX_SPEED = 35;
/** The blast reaches this far; damage falls off linearly and is lethal in the inner ~75%. */
export const BOMB_RADIUS = 800;
export const BOMB_MAX_DAMAGE = 500;

/** Blast damage at `distance` units from the bomb (0 outside the radius). */
export function bombDamage(distance: number): number {
  if (distance >= BOMB_RADIUS) return 0;
  return BOMB_MAX_DAMAGE * (1 - distance / BOMB_RADIUS);
}
