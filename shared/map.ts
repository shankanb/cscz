import type { Box } from './collision';

/** Cell size in world units. The map is authored on a coarse grid, then merged into boxes. */
export const CELL = 128;
const GRID_W = 40;
const GRID_H = 36;
const WALL_HEIGHT = 320;
const STEP_UNIT = 16; // digit n => platform n * 16 units high (each riser is climbable)

export interface SpawnPoint { x: number; y: number; z: number; yaw: number }
export interface BombSite { name: string; minX: number; maxX: number; minZ: number; maxZ: number }

/**
 * Scenery. `barrel` and `vase` are SOLID (they also appear in `boxes`); everything else is purely visual
 * and sits out of reach (roofs, beams, lintels) or flush against walls (doors, windows, awnings).
 * Position is the centre; sx/sy/sz are the size (barrel/vase: sx = radius, sy = height); yaw faces the +Z axis at 0.
 */
export type PropType = 'barrel' | 'vase' | 'beam' | 'roof' | 'door' | 'window' | 'awning';
export interface Prop { type: PropType; x: number; y: number; z: number; sx: number; sy: number; sz: number; yaw: number; variant: number }
/** Different flooring laid over the sand: stone paving at the sites and spawn, packed earth in the tunnels. */
export interface FloorZone { kind: 'paving' | 'earth'; minX: number; maxX: number; minZ: number; maxZ: number }

/** A named area, so players can call positions ("two long!", "rotating through mid"). Later entries win where areas overlap. */
export interface Callout { name: string; minX: number; maxX: number; minZ: number; maxZ: number }

export interface MapDef {
  name: string;
  width: number; // world units (X)
  depth: number; // world units (Z)
  boxes: Box[];
  spawns: { T: SpawnPoint[]; CT: SpawnPoint[] };
  sites: BombSite[];
  props: Prop[];
  floorZones: FloorZone[];
  callouts: Callout[];
}

/** Standard callout names for each area of the map, listed broad to specific (cells are inclusive). */
function buildCallouts(): Callout[] {
  const area = (name: string, c0: number, r0: number, c1: number, r1: number): Callout => ({
    name, minX: c0 * CELL, maxX: (c1 + 1) * CELL, minZ: r0 * CELL, maxZ: (r1 + 1) * CELL,
  });
  return [
    area('T Spawn', 15, 29, 24, 33),
    area('Lower Tunnels', 8, 30, 14, 32),
    area('Upper Tunnels', 6, 20, 8, 32),
    area('Tunnel Exit', 6, 13, 8, 19),
    area('B Site', 3, 4, 12, 12),
    area('B Platform', 3, 4, 6, 8),
    area('B Doors', 13, 5, 14, 7),
    area('CT Spawn', 15, 2, 24, 7),
    area('CT-A Link', 25, 5, 28, 7),
    area('Short', 25, 8, 27, 14),
    area('Mid to Short', 24, 15, 27, 17),
    area('A Site', 29, 4, 37, 12),
    area('A Platform', 33, 4, 37, 8),
    area('Short Door', 28, 9, 28, 11),
    area('Long A', 31, 13, 35, 25),
    area('Outside Long', 25, 30, 31, 32),
    area('Long Doors', 31, 26, 35, 31),
    area('Mid Doors', 19, 8, 21, 13),
    area('Mid', 17, 14, 23, 19),
    area('Lower Mid', 19, 20, 21, 28),
    area('Mid to B', 9, 15, 16, 17),
  ];
}

/** The callout name for a world position ("" if outside every named area). */
export function calloutAt(map: { callouts: Callout[] }, x: number, z: number): string {
  for (let i = map.callouts.length - 1; i >= 0; i--) {
    const c = map.callouts[i]!;
    if (x >= c.minX && x < c.maxX && z >= c.minZ && z < c.maxZ) return c.name;
  }
  return '';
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

  // Tall cover ('C' = 96 high, cannot be climbed): crate stacks at the plant areas
  carve(32, 9, 32, 9, 'C');
  carve(33, 9, 33, 9, 'c');
  carve(32, 10, 32, 10, 'c');
  carve(5, 9, 5, 9, 'C');

  return g;
}

function cellHeight(ch: string): number {
  if (ch === '#') return WALL_HEIGHT;
  if (ch === 'C') return 96;
  if (ch === 'c') return 64;
  if (ch === 'k') return 48;
  if (ch >= '1' && ch <= '9') return Number(ch) * STEP_UNIT;
  return 0;
}

function cellKind(ch: string): Box['kind'] {
  if (ch === '#') return 'wall';
  if (ch === 'c' || ch === 'k' || ch === 'C') return 'crate';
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

const BARREL_R = 18, BARREL_H = 46, VASE_R = 14, VASE_H = 34;

/** Scenery for the map. Solid props are returned as collision boxes too. */
function buildProps(): { props: Prop[]; solid: Box[] } {
  const props: Prop[] = [];
  const solid: Box[] = [];
  const add = (type: PropType, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw = 0, variant = 0) =>
    props.push({ type, x, y, z, sx, sy, sz, yaw, variant });
  const solidCyl = (type: 'barrel' | 'vase', x: number, z: number, r: number, h: number, variant: number) => {
    add(type, x, 0, z, r, h, r, 0, variant);
    solid.push({ min: [x - r, 0, z - r], max: [x + r, h, z + r], kind: 'prop' });
  };
  /** A row of oil drums, 4 units apart. */
  const barrels = (x: number, z0: number, count: number, dx: number, dz: number, variant: number) => {
    for (let i = 0; i < count; i++) solidCyl('barrel', x + dx * i, z0 + dz * i, BARREL_R, BARREL_H, (variant + i) % 4);
  };
  const c = (n: number) => n * CELL;

  // Oil drums tucked into corners and along walls, never in a doorway or lane
  barrels(c(3) + 22, c(10) + 30, 4, 0, 40, 0); // B, west wall
  barrels(c(38) - 22, c(10) + 30, 4, 0, 40, 1); // A, east wall
  barrels(c(36) - 22, c(22) + 20, 3, 0, 40, 2); // long, east wall
  barrels(c(17) + 22, c(20) - 22, 3, 40, 0, 3); // mid, south-west corner
  barrels(c(24) - 22, c(14) + 22, 2, 0, 40, 1); // mid, north-east corner
  barrels(c(6) + 22, c(20) + 30, 3, 0, 40, 2); // tunnels, west wall
  barrels(c(9) - 22, c(26) + 30, 2, 0, 40, 0); // tunnels, east wall
  barrels(c(15) + 22, c(34) - 22, 3, 40, 0, 1); // T spawn, south-west corner
  barrels(c(25) - 22, c(34) - 22, 2, -40, 0, 3); // T spawn, south-east corner

  // Pottery in the corners
  for (const [x, z] of [[c(29) + 20, c(4) + 20], [c(13) - 20, c(4) + 20], [c(15) + 20, c(2) + 20], [c(25) - 20, c(2) + 20]] as const) {
    solidCyl('vase', x, z, VASE_R, VASE_H, 0);
  }

  // Roofs over the tunnels and the passages between spawn and sites (out of reach: players cannot jump that high)
  const roof = (x0: number, z0: number, x1: number, z1: number, y = 206) =>
    add('roof', (x0 + x1) / 2, y, (z0 + z1) / 2, x1 - x0, 30, z1 - z0);
  roof(c(8), c(30), c(15), c(33)); // west tunnel
  roof(c(6), c(13), c(9), c(33)); // north tunnel to B
  roof(c(13), c(5), c(15), c(8), 190); // CT <-> B
  roof(c(25), c(5), c(29), c(8), 190); // CT <-> A
  roof(c(28), c(9), c(29), c(12), 190); // short doorway into A

  // Wooden beams across the corridors
  for (const r of [16, 21, 26, 30]) add('beam', c(7.5), 188, c(r) + 64, c(3), 22, 18);
  add('beam', c(20.5), 214, c(10) + 64, c(3) + 10, 26, 22); // mid doors lintel
  add('beam', c(20.5), 186, c(10) + 64, c(3) + 10, 18, 14);

  // Blue double doors, standing open against the corridor walls
  add('door', c(19) + 6, 75, c(10) + 34, 68, 150, 6, Math.PI / 2, 0);
  add('door', c(22) - 6, 75, c(10) + 34, 68, 150, 6, -Math.PI / 2, 0);
  add('door', c(28) + 64, 75, c(9) + 6, 108, 150, 6, 0, 1); // A short doorway, north jamb
  add('door', c(28) + 64, 75, c(12) - 6, 108, 150, 6, Math.PI, 1); // south jamb

  // Windows set into the walls (yaw faces the open side)
  for (const z of [16, 19, 23, 27]) add('window', c(31) + 0.5, 150, c(z) + 64, 56, 78, 1, Math.PI / 2, 0); // long lane, west wall
  for (const z of [17, 24, 29]) add('window', c(36) - 0.5, 150, c(z) + 64, 56, 78, 1, -Math.PI / 2, 1); // long lane, east wall
  for (const x of [16, 17, 23]) add('window', c(x) + 64, 150, c(8) - 0.5, 56, 78, 1, Math.PI, 2); // CT spawn, south wall
  for (const x of [16, 17, 23]) add('window', c(x) + 64, 150, c(29) + 0.5, 56, 78, 1, 0, 0); // T spawn, north wall
  for (const x of [17, 22]) add('window', c(x) + 64, 150, c(14) + 0.5, 56, 78, 1, 0, 1); // mid, north wall
  for (const z of [5, 7]) { // sites
    add('window', c(38) - 0.5, 150, c(z) + 64, 56, 78, 1, -Math.PI / 2, 2);
    add('window', c(3) + 0.5, 150, c(z) + 64, 56, 78, 1, Math.PI / 2, 0);
  }

  // Cloth awnings over the doorway into A and over the B tunnel mouth
  add('awning', c(29) + 36, 168, c(10) + 64, 150, 6, 72, Math.PI / 2, 0);
  add('awning', c(7) + 64, 160, c(13) - 30, 130, 6, 64, 0, 1);

  return { props, solid };
}

export function createMap(): MapDef {
  const grid = buildGrid();
  const width = GRID_W * CELL, depth = GRID_H * CELL;
  const floor: Box = { min: [0, -64, 0], max: [width, 0, depth], kind: 'floor' };
  const { props, solid } = buildProps();
  const boxes = [floor, ...mergeBoxes(grid), ...solid];

  const floorZones: FloorZone[] = [
    { kind: 'paving', minX: 3 * CELL, maxX: 13 * CELL, minZ: 4 * CELL, maxZ: 13 * CELL }, // B site
    { kind: 'paving', minX: 29 * CELL, maxX: 38 * CELL, minZ: 4 * CELL, maxZ: 13 * CELL }, // A site
    { kind: 'paving', minX: 15 * CELL, maxX: 25 * CELL, minZ: 2 * CELL, maxZ: 8 * CELL }, // CT spawn
    { kind: 'earth', minX: 8 * CELL, maxX: 15 * CELL, minZ: 30 * CELL, maxZ: 33 * CELL }, // west tunnel
    { kind: 'earth', minX: 6 * CELL, maxX: 9 * CELL, minZ: 13 * CELL, maxZ: 33 * CELL }, // north tunnel
  ];

  const tCells: [number, number][] = [[16, 30], [18, 32], [20, 30], [22, 32], [24, 30]];
  const ctCells: [number, number][] = [[16, 4], [18, 6], [20, 4], [22, 6], [24, 4]];
  const T = tCells.map(([c, r]) => ({ ...cellCentre(c, r), y: 0, yaw: 0 })); // face north
  const CT = ctCells.map(([c, r]) => ({ ...cellCentre(c, r), y: 0, yaw: Math.PI })); // face south

  const sites: BombSite[] = [
    { name: 'A', minX: 31 * CELL, maxX: 37 * CELL, minZ: 6 * CELL, maxZ: 12 * CELL },
    { name: 'B', minX: 4 * CELL, maxX: 11 * CELL, minZ: 6 * CELL, maxZ: 12 * CELL },
  ];

  return { name: 'Dune Run', width, depth, boxes, spawns: { T, CT }, sites, props, floorZones, callouts: buildCallouts() };
}

/** Exposed for tests: is the cell grid cell walkable (not a wall or cover)? */
export function walkableGrid(): boolean[][] {
  return buildGrid().map((row) => row.map((ch) => ch !== '#' && ch !== 'c' && ch !== 'k' && ch !== 'C'));
}
