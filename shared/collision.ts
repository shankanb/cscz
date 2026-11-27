export type Vec3Tuple = [number, number, number];
/** 'prop' = a solid scenery object (drum, vase): it collides, but is drawn by its own mesh, not as a box. */
export type BoxKind = 'floor' | 'wall' | 'step' | 'crate' | 'prop';

export interface Box {
  min: Vec3Tuple;
  max: Vec3Tuple;
  kind: BoxKind;
}

export type Axis = 0 | 1 | 2; // 0 = x, 1 = y (up), 2 = z

/** Touching surfaces are not "overlapping" within this tolerance. */
export const EPS = 0.01;

/**
 * Axis-aligned world. All geometry is boxes, so movement is resolved per axis with exact
 * swept tests (no tunnelling, perfect wall sliding). Shared by client, server and sandbox.
 */
export class World {
  constructor(public readonly boxes: Box[]) {}

  /**
   * How far a hull (feet-centred at px,py,pz; half width hw; height h) can move along `axis`
   * by `delta` before hitting a box. Returns a value with the same sign as delta and
   * |result| <= |delta|.
   */
  sweep(px: number, py: number, pz: number, hw: number, h: number, axis: Axis, delta: number): number {
    if (delta === 0) return 0;
    const a0 = px - hw, a1 = py, a2 = pz - hw;
    const b0 = px + hw, b1 = py + h, b2 = pz + hw;
    let allowed = delta;
    for (const box of this.boxes) {
      const mn = box.min, mx = box.max;
      if (axis !== 0 && (a0 >= mx[0] - EPS || b0 <= mn[0] + EPS)) continue;
      if (axis !== 1 && (a1 >= mx[1] - EPS || b1 <= mn[1] + EPS)) continue;
      if (axis !== 2 && (a2 >= mx[2] - EPS || b2 <= mn[2] + EPS)) continue;
      const aMin = axis === 0 ? a0 : axis === 1 ? a1 : a2;
      const aMax = axis === 0 ? b0 : axis === 1 ? b1 : b2;
      if (delta > 0) {
        const gap = mn[axis] - aMax;
        if (gap >= -EPS && gap < allowed) allowed = gap > 0 ? gap : 0;
      } else {
        const gap = mx[axis] - aMin;
        if (gap <= EPS && gap > allowed) allowed = gap < 0 ? gap : 0;
      }
    }
    return allowed;
  }

  /** Kind of surface directly under a standing hull (for footstep sounds), or null if airborne. */
  surfaceAt(px: number, py: number, pz: number, hw: number): BoxKind | null {
    for (const box of this.boxes) {
      if (Math.abs(box.max[1] - py) > 0.5) continue;
      if (px + hw <= box.min[0] || px - hw >= box.max[0] || pz + hw <= box.min[2] || pz - hw >= box.max[2]) continue;
      return box.kind;
    }
    return null;
  }

  /** True if the hull overlaps any box. */
  intersects(px: number, py: number, pz: number, hw: number, h: number): boolean {
    const a0 = px - hw, a1 = py, a2 = pz - hw;
    const b0 = px + hw, b1 = py + h, b2 = pz + hw;
    for (const box of this.boxes) {
      const mn = box.min, mx = box.max;
      if (a0 >= mx[0] - EPS || b0 <= mn[0] + EPS) continue;
      if (a1 >= mx[1] - EPS || b1 <= mn[1] + EPS) continue;
      if (a2 >= mx[2] - EPS || b2 <= mn[2] + EPS) continue;
      return true;
    }
    return false;
  }
}
