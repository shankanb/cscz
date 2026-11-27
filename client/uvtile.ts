import type * as THREE from 'three';

/**
 * Rewrites a box geometry's UVs so a texture tiles in WORLD space (one repeat per `tile` units horizontally,
 * `tileV` vertically; defaults to `tile`), regardless of the box's size. Neighbouring boxes therefore share
 * one continuous pattern with no seams. `center` is the world position the (origin-centred) geometry will be placed at.
 */
export function worldAlignUVs(
  geo: THREE.BufferGeometry, center: { x: number; y: number; z: number }, tile: number, tileV: number = tile,
): void {
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) + center.x, y = pos.getY(i) + center.y, z = pos.getZ(i) + center.z;
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i));
    if (nx > 0.5) uv.setXY(i, z / tile, y / tileV); // east / west faces
    else if (ny > 0.5) uv.setXY(i, x / tile, z / tile); // top / bottom
    else uv.setXY(i, x / tile, y / tileV); // north / south faces
  }
  uv.needsUpdate = true;
}
