import type { Box, World } from './collision';
import { MOVE } from './constants';

export interface Vec3 { x: number; y: number; z: number }
export type HitGroup = 'head' | 'body' | 'legs';

/** Slab test. Returns the entry distance along the (unit) ray, or null. */
export function rayBox(o: Vec3, d: Vec3, min: readonly number[], max: readonly number[], maxT: number): number | null {
  let tMin = 0, tMax = maxT;
  const origin = [o.x, o.y, o.z], dir = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    const oi = origin[i]!, di = dir[i]!, lo = min[i]!, hi = max[i]!;
    if (Math.abs(di) < 1e-12) {
      if (oi < lo || oi > hi) return null;
    } else {
      let t1 = (lo - oi) / di, t2 = (hi - oi) / di;
      if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
  }
  return tMin;
}

export interface SurfaceHit { t: number; nx: number; ny: number; nz: number }

/** Like rayBox but also reports the outward normal of the face that was hit (null if the ray starts inside). */
export function rayBoxHit(o: Vec3, d: Vec3, min: readonly number[], max: readonly number[], maxT: number): SurfaceHit | null {
  let tMin = 0, tMax = maxT, axis = -1, sign = 0;
  const origin = [o.x, o.y, o.z], dir = [d.x, d.y, d.z];
  for (let i = 0; i < 3; i++) {
    const oi = origin[i]!, di = dir[i]!, lo = min[i]!, hi = max[i]!;
    if (Math.abs(di) < 1e-12) {
      if (oi < lo || oi > hi) return null;
    } else {
      let t1 = (lo - oi) / di, t2 = (hi - oi) / di;
      let nearSign = -1; // entering through the low face => normal points to -axis
      if (t1 > t2) { const s = t1; t1 = t2; t2 = s; nearSign = 1; }
      if (t1 > tMin) { tMin = t1; axis = i; sign = nearSign; }
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return null;
    }
  }
  if (axis < 0) return null;
  return { t: tMin, nx: axis === 0 ? sign : 0, ny: axis === 1 ? sign : 0, nz: axis === 2 ? sign : 0 };
}

/** Nearest world surface along the ray (with its normal), or null if nothing is hit within maxT. */
export function rayWorldHit(world: World, o: Vec3, d: Vec3, maxT: number): SurfaceHit | null {
  let best: SurfaceHit | null = null;
  for (const b of world.boxes as readonly Box[]) {
    const h = rayBoxHit(o, d, b.min, b.max, best ? best.t : maxT);
    if (h && (!best || h.t < best.t)) best = h;
  }
  return best;
}

/** Distance to the nearest world surface along the ray, or maxT if nothing is hit. */
export function rayWorld(world: World, o: Vec3, d: Vec3, maxT: number): number {
  let best = maxT;
  for (const b of world.boxes as readonly Box[]) {
    const t = rayBox(o, d, b.min, b.max, best);
    if (t !== null && t < best) best = t;
  }
  return best;
}

export interface Hitbox { min: [number, number, number]; max: [number, number, number]; group: HitGroup }

/** Axis-aligned hit boxes for a player standing at feet position (x, y, z). */
export function playerHitboxes(x: number, y: number, z: number, crouched: boolean): Hitbox[] {
  const h = crouched ? MOVE.crouchHeight : MOVE.standHeight;
  const legsTop = h * 0.33;
  const headBottom = h - 18;
  return [
    { group: 'legs', min: [x - 14, y, z - 14], max: [x + 14, y + legsTop, z + 14] },
    { group: 'body', min: [x - 16, y + legsTop, z - 16], max: [x + 16, y + headBottom, z + 16] },
    { group: 'head', min: [x - 9, y + headBottom, z - 9], max: [x + 9, y + h, z + 9] },
  ];
}

/** Nearest hit on a player, or null. */
export function rayPlayer(
  o: Vec3, d: Vec3, x: number, y: number, z: number, crouched: boolean, maxT: number,
): { t: number; group: HitGroup } | null {
  let best: { t: number; group: HitGroup } | null = null;
  for (const hb of playerHitboxes(x, y, z, crouched)) {
    const t = rayBox(o, d, hb.min, hb.max, best ? best.t : maxT);
    if (t !== null && (!best || t < best.t)) best = { t, group: hb.group };
  }
  return best;
}
