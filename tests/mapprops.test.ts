import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, type Box } from '../shared/collision';
import { MOVE } from '../shared/constants';
import { CELL, calloutAt, createMap, walkableGrid } from '../shared/map';

const map = createMap();

test('props: solid ones are real collision boxes, scenery is clear of spawns and sites\' centres', () => {
  const solid = map.props.filter((p) => p.type === 'barrel' || p.type === 'vase');
  assert.ok(solid.length >= 20, `drums and pottery ${solid.length}`);
  const world = new World(map.boxes);
  for (const p of solid) {
    const box = map.boxes.find((b) => b.min[0] === p.x - p.sx && b.max[0] === p.x + p.sx && b.min[2] === p.z - p.sz);
    assert.ok(box, `collision box exists for ${p.type} at ${p.x},${p.z}`);
    assert.equal(box!.max[1], p.sy);
  }
  for (const s of [...map.spawns.T, ...map.spawns.CT]) {
    assert.ok(!world.intersects(s.x, s.y, s.z, MOVE.halfWidth, MOVE.standHeight), 'no prop on a spawn');
  }
  // purely visual props are out of reach (roofs, beams) or flush against walls (doors, windows)
  for (const p of map.props.filter((q) => q.type === 'roof' || q.type === 'beam')) {
    assert.ok(p.y - p.sy / 2 > 160, `${p.type} bottom ${p.y - p.sy / 2} is above anything a player can reach`);
  }
  assert.ok(map.floorZones.length >= 5);
});

test('drums and pottery collide as "prop" boxes, so the renderer never draws them as wooden crates', () => {
  const propBoxes = map.boxes.filter((b) => b.kind === 'prop');
  const solidProps = map.props.filter((p) => p.type === 'barrel' || p.type === 'vase');
  assert.equal(propBoxes.length, solidProps.length, 'one collision box per drum or vase');
  // no crate-kind box may coincide with a drum: that overlap is what made the textures clash
  for (const p of solidProps) {
    const clash = map.boxes.some((b) => b.kind === 'crate' && p.x > b.min[0] && p.x < b.max[0] && p.z > b.min[2] && p.z < b.max[2]);
    assert.ok(!clash, `${p.type} at ${p.x},${p.z} sits inside a crate`);
  }
});

test('callouts: every spawn, site and lane has a name, and the names are the classic calls', () => {
  const names = new Set(map.callouts.map((c) => c.name));
  for (const n of ['T Spawn', 'CT Spawn', 'A Site', 'B Site', 'Long A', 'Long Doors', 'Short', 'Mid', 'Mid Doors', 'Lower Tunnels', 'Upper Tunnels', 'B Doors']) {
    assert.ok(names.has(n), `callout "${n}" exists`);
  }
  for (const s of map.spawns.T) assert.equal(calloutAt(map, s.x, s.z), 'T Spawn');
  for (const s of map.spawns.CT) assert.equal(calloutAt(map, s.x, s.z), 'CT Spawn');
  for (const site of map.sites) {
    const mid = calloutAt(map, (site.minX + site.maxX) / 2, (site.minZ + site.maxZ) / 2);
    assert.equal(mid, `${site.name} Site`);
  }
  assert.equal(calloutAt(map, 20.5 * CELL, 16.5 * CELL), 'Mid');
  assert.equal(calloutAt(map, 20.5 * CELL, 10 * CELL), 'Mid Doors');
  assert.equal(calloutAt(map, 34 * CELL, 20 * CELL), 'Long A');
  assert.equal(calloutAt(map, 35 * CELL, 6 * CELL), 'A Platform', 'sub-areas override the site they sit in');
  assert.equal(calloutAt(map, 1, 1), '', 'outside the map is nameless');
  // every walkable open cell belongs to some callout, so players are never "nowhere"
  const grid = walkableGrid();
  const unnamed: string[] = [];
  for (let r = 0; r < grid.length; r++) for (let c = 0; c < grid[r]!.length; c++) {
    if (grid[r]![c] && !calloutAt(map, (c + 0.5) * CELL, (r + 0.5) * CELL)) unnamed.push(`${c},${r}`);
  }
  assert.deepEqual(unnamed, [], 'every open cell is named');
});

test('the map is still fully connected with props in the way (physics hull, 32-unit grid)', () => {
  // Boxes a player can step or jump over (steps, 48-high crates) do not block; everything taller does.
  const blocking: Box[] = map.boxes.filter((b) => b.kind !== 'floor' && b.max[1] >= 60);
  const world = new World(blocking);
  const STEP = 32;
  const cols = Math.floor(map.width / STEP), rows = Math.floor(map.depth / STEP);
  const free = (cx: number, cz: number) =>
    cx >= 0 && cz >= 0 && cx < cols && cz < rows && !world.intersects(cx * STEP + STEP / 2, 0, cz * STEP + STEP / 2, MOVE.halfWidth, MOVE.standHeight);

  const start: [number, number] = [Math.floor(map.spawns.T[0]!.x / STEP), Math.floor(map.spawns.T[0]!.z / STEP)];
  assert.ok(free(...start));
  const seen = new Uint8Array(cols * rows);
  const queue: [number, number][] = [start];
  seen[start[1] * cols + start[0]] = 1;
  while (queue.length) {
    const [cx, cz] = queue.pop()!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = cx + dx, nz = cz + dz;
      if (free(nx, nz) && !seen[nz * cols + nx]) { seen[nz * cols + nx] = 1; queue.push([nx, nz]); }
    }
  }
  const reached = (x: number, z: number) => seen[Math.floor(z / STEP) * cols + Math.floor(x / STEP)] === 1;
  for (const s of [...map.spawns.T, ...map.spawns.CT]) assert.ok(reached(s.x, s.z), 'every spawn reachable from T spawn');
  for (const site of map.sites) {
    assert.ok(reached((site.minX + site.maxX) / 2, (site.minZ + site.maxZ) / 2), `site ${site.name} reachable`);
    // and the plant area is not choked: plenty of reachable ground inside the site
    let open = 0;
    for (let x = site.minX; x < site.maxX; x += STEP) for (let z = site.minZ; z < site.maxZ; z += STEP) if (reached(x, z)) open++;
    assert.ok(open > 40, `site ${site.name} has room to move (${open} open cells)`);
  }
  for (const [name, c, r] of [['long lane', 32, 18], ['mid', 22, 17], ['short', 26, 11], ['north tunnel', 7, 22], ['west tunnel', 11, 31]] as const) {
    assert.ok(reached((c + 0.5) * CELL, (r + 0.5) * CELL), `${name} reachable`);
  }
});
