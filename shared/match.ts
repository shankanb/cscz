import type { UserCmd } from './movement';

/**
 * Match rules the host can customise in the lobby. Everything is validated and clamped on the server,
 * so a bad value (or a hostile client) can never produce an unplayable match.
 */
export interface MatchSettings {
  /** Rounds a team must win to take the match. */
  roundsToWin: number;
  /** Seconds in a live round (before the bomb is planted). */
  roundTime: number;
  /** Seconds at the start of each round when nobody can move but everyone can buy. */
  freezeTime: number;
  /** Seconds after the round goes live during which buying is still allowed (near your spawn). */
  buyTime: number;
  /** Seconds from plant to explosion. */
  bombTime: number;
  /** Seconds the planter must hold the use key. */
  plantTime: number;
  /** Seconds a defuser must hold the use key. */
  defuseTime: number;
  startMoney: number;
  maxMoney: number;
  friendlyFire: boolean;
  /** Teams switch sides at half time. */
  swapSides: boolean;
}

export const DEFAULT_SETTINGS: MatchSettings = {
  roundsToWin: 8,
  roundTime: 115,
  freezeTime: 10,
  buyTime: 20,
  bombTime: 40,
  plantTime: 3.2,
  defuseTime: 10,
  startMoney: 800,
  maxMoney: 16000,
  friendlyFire: false,
  swapSides: true,
};

type NumericKey = Exclude<keyof MatchSettings, 'friendlyFire' | 'swapSides'>;

/** [min, max, step]; a step of 1 means whole numbers only. */
export const SETTING_LIMITS: Record<NumericKey, [number, number, number]> = {
  roundsToWin: [1, 30, 1],
  roundTime: [30, 300, 1],
  freezeTime: [0, 30, 1],
  buyTime: [0, 60, 1],
  bombTime: [10, 90, 1],
  plantTime: [1, 10, 0.1],
  defuseTime: [2, 30, 0.5],
  startMoney: [0, 16000, 50],
  maxMoney: [1000, 16000, 50],
};

/** Fields shown in the lobby, in order, with labels. */
export const SETTING_LABELS: { key: keyof MatchSettings; label: string }[] = [
  { key: 'roundsToWin', label: 'Rounds to win' },
  { key: 'roundTime', label: 'Round time (s)' },
  { key: 'freezeTime', label: 'Freeze / buy time (s)' },
  { key: 'buyTime', label: 'Extra buy time (s)' },
  { key: 'bombTime', label: 'Bomb timer (s)' },
  { key: 'plantTime', label: 'Plant time (s)' },
  { key: 'defuseTime', label: 'Defuse time (s)' },
  { key: 'startMoney', label: 'Start money ($)' },
  { key: 'maxMoney', label: 'Money cap ($)' },
  { key: 'friendlyFire', label: 'Friendly fire' },
  { key: 'swapSides', label: 'Swap sides at half time' },
];

/**
 * Apply an untrusted partial settings object on top of `base`: unknown keys are dropped, wrong types are
 * ignored, numbers are clamped and snapped to their step, and the money cap is never below the start money.
 */
export function sanitizeSettings(input: unknown, base: MatchSettings): MatchSettings {
  const out: MatchSettings = { ...base };
  if (typeof input === 'object' && input !== null) {
    const o = input as Record<string, unknown>;
    for (const key of Object.keys(SETTING_LIMITS) as NumericKey[]) {
      const v = o[key];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const [lo, hi, step] = SETTING_LIMITS[key];
      const snapped = Math.round(v / step) * step;
      out[key] = Math.round(Math.min(hi, Math.max(lo, snapped)) * 100) / 100;
    }
    if (typeof o.friendlyFire === 'boolean') out.friendlyFire = o.friendlyFire;
    if (typeof o.swapSides === 'boolean') out.swapSides = o.swapSides;
  }
  if (out.maxMoney < out.startMoney) out.maxMoney = out.startMoney;
  return out;
}

/**
 * What a command may do in each round state. The server applies this to every command it receives, and the
 * client applies the same rule before predicting, so both always agree. During the freeze nobody can move or
 * shoot (but may look around and buy); after the round is decided nobody can shoot or use.
 */
export function limitCmd(cmd: UserCmd, state: 'freeze' | 'live' | 'planted' | 'roundend' | undefined): UserCmd {
  if (state === 'freeze') return { ...cmd, forward: 0, side: 0, jump: false, fire: false, use: false };
  if (state === 'roundend') return { ...cmd, fire: false, use: false };
  return cmd;
}

/** Rounds played before the teams swap sides: half of the longest possible match. */
export function halfTimeAfter(s: MatchSettings): number {
  return s.roundsToWin - 1;
}
