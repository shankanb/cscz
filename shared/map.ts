import type { Box } from './collision';

/** Cell size in world units. The map is authored on a coarse grid, then merged into boxes. */
export const CELL = 128;
const GRID_W = 40;
const GRID_H = 36;
const WALL_HEIGHT = 320;
const STEP_UNIT = 16; // digit n => platform n * 16 units high (each riser is climbable)

export interface SpawnPoint { x: number; y: number; z: number; yaw: number }
export interface BombSite { name: string; minX: number; maxX: number; minZ: number; maxZ: number }

export interface MapDef {
  name: string;
  width: number; // world units (X)
  depth: number; // world units (Z)
  boxes: Box[];
  spawns: { T: SpawnPoint[]; CT: SpawnPoint[] };
  sites: BombSite[];
}

/*
 * "Dune Run" - an original two-site map with the classic structure:
 *   T spawn bottom-centre, CT spawn top-centre.
 *   West tunnels  -> B site (top-left).
 *   Mid           -> CT, with a short link to A and a link to the tunnels.
 *   East long lane-> A site (top-right).
 * Grid (col,row): +col = east, +row = south.
 */
function buildGrid(): string[][] {
  const g: string[][] = Array.from({ length: GRID_H }, () => Array<string>(GRID_W).fill('#'));
  const carve = (c0: number, r0: number, c1: number, r1: number, ch = '.') => {
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) g[r]![c] = ch;
  };

  // Spawns
  carve(15, 29, 24, 33); // T spawn
  carve(15, 2, 24, 7); // CT spawn

  // West: tunnels to B
  carve(8, 30, 14, 32);
  carve(6, 13, 8, 32);

  // Mid
  carve(19, 20, 21, 28); // T -> mid
  carve(17, 14, 23, 19); // mid square
  carve(19, 8, 21, 13); // mid -> CT

  // Sites
  carve(3, 4, 12, 12); // B
  carve(29, 4, 37, 12); // A

  // Links
  carve(13, 5, 14, 7); // CT <-> B
  carve(25, 5, 28, 7); // CT <-> A
  carve(25, 8, 27, 14); // short
  carve(24, 15, 27, 17); // mid -> short
  carve(28, 9, 28, 11); // short doorway into A
  carve(9, 15, 16, 17); // mid <-> tunnels

  // East: long lane to A
  carve(25, 30, 31, 32);
  carve(31, 13, 35, 31);

  // Raised platforms with stairs (16-unit risers)
  carve(33, 8, 37, 8, '1');
  carve(33, 7, 37, 7, '2');
  carve(33, 4, 37, 6, '3');
  carve(3, 8, 6, 8, '1');
  carve(3, 7, 6, 7, '2');
  carve(3, 4, 6, 6, '3');

  // Cover: 'c' = 64 high (crouch-jump to climb), 'k' = 48 high (plain jump)
  carve(8, 7, 9, 8, 'c');
  carve(10, 10, 11, 10, 'k');
  carve(4, 11, 5, 12, 'c');
  carve(31, 6, 32, 7, 'c');
  carve(35, 11, 36, 11, 'k');
  carve(30, 11, 30, 12, 'c');
  carve(19, 16, 20, 17, 'c');
  carve(33, 20, 33, 21, 'c');
  carve(31, 25, 31, 25, 'k');
  carve(34, 16, 35, 16, 'k');

  return g;
}

function cellHeight(ch: string): number {
  if (ch === '#') return WALL_HEIGHT;
  if (ch === 'c') return 64;
  if (ch === 'k') return 48;
  if (ch >= '1' && ch <= '9') return Number(ch) * STEP_UNIT;
  return 0;
}

function cellKind(ch: string): Box['kind'] {
  if (ch === '#') return 'wall';
  if (ch === 'c' || ch === 'k') return 'crate';
  return 'step';
}

/** Merge same-type cells into as few boxes as possible (greedy rectangles). */
function mergeBoxes(g: string[][]): Box[] {
  const rows = g.length, cols = g[0]!.length;
  const isOpen = (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols && g[r]![c] !== '#';
  // Interior wall cells that touch no open space are never visible or reachable: skip them.
  const wanted = (r: number, c: number): boolean => {
    const ch = g[r]![c]!;
    if (ch === '.') return false;
    if (ch !== '#') return true;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (isOpen(r + dr, c + dc)) return true;
    return false;
  };

  const used = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
  const boxes: Box[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const ch = g[r]![c]!;
      if (used[r]![c] || !wanted(r, c)) continue;
      let c1 = c;
      while (c1 + 1 < cols && !used[r]![c1 + 1] && g[r]![c1 + 1] === ch && wanted(r, c1 + 1)) c1++;
      let r1 = r;
      grow: while (r1 + 1 < rows) {
        for (let cc = c; cc <= c1; cc++) {
          if (used[r1 + 1]![cc] || g[r1 + 1]![cc] !== ch || !wanted(r1 + 1, cc)) break grow;
        }
        r1++;
      }
      for (let rr = r; rr <= r1; rr++) for (let cc = c; cc <= c1; cc++) used[rr]![cc] = true;
      boxes.push({
        min: [c * CELL, 0, r * CELL],
        max: [(c1 + 1) * CELL, cellHeight(ch), (r1 + 1) * CELL],
        kind: cellKind(ch),
      });
    }
  }
  return boxes;
}

const cellCentre = (c: number, r: number) => ({ x: (c + 0.5) * CELL, z: (r + 0.5) * CELL });

export function createMap(): MapDef {
  const grid = buildGrid();
  const width = GRID_W * CELL, depth = GRID_H * CELL;
  const floor: Box = { min: [0, -64, 0], max: [width, 0, depth], kind: 'floor' };
  const boxes = [floor, ...mergeBoxes(grid)];

  const tCells: [number, number][] = [[16, 30], [18, 32], [20, 30], [22, 32], [24, 30]];
  const ctCells: [number, number][] = [[16, 4], [18, 6], [20, 4], [22, 6], [24, 4]];
  const T = tCells.map(([c, r]) => ({ ...cellCentre(c, r), y: 0, yaw: 0 })); // face north
  const CT = ctCells.map(([c, r]) => ({ ...cellCentre(c, r), y: 0, yaw: Math.PI })); // face south

  const sites: BombSite[] = [
    { name: 'A', minX: 31 * CELL, maxX: 37 * CELL, minZ: 6 * CELL, maxZ: 12 * CELL },
    { name: 'B', minX: 4 * CELL, maxX: 11 * CELL, minZ: 6 * CELL, maxZ: 12 * CELL },
  ];

  return { name: 'Dune Run', width, depth, boxes, spawns: { T, CT }, sites };
}

/** Exposed for tests: is the cell grid cell walkable (not a wall or cover)? */
export function walkableGrid(): boolean[][] {
  return buildGrid().map((row) => row.map((ch) => ch !== '#' && ch !== 'c' && ch !== 'k'));
}
