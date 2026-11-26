import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, type Box } from '../shared/collision';
import { MOVE, TICK_DT } from '../shared/constants';
import { createPlayer, emptyCmd, horizontalSpeed, stepPlayer, type UserCmd } from '../shared/movement';
import { createMap, walkableGrid, CELL } from '../shared/map';

const floor: Box = { min: [-5000, -64, -5000], max: [5000, 0, 5000], kind: 'floor' };
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Box => ({
  min: [x0, y0, z0], max: [x1, y1, z1], kind: 'wall',
});
const run = (p: ReturnType<typeof createPlayer>, w: World, ticks: number, cmd: Partial<UserCmd>) => {
  for (let i = 0; i < ticks; i++) stepPlayer(p, { ...emptyCmd(p.yaw), ...cmd }, w);
};

test('accelerates to max speed and stops with friction', () => {
  const w = new World([floor]);
  const p = createPlayer();
  run(p, w, 128, { forward: 1 });
  assert.ok(Math.abs(horizontalSpeed(p) - MOVE.maxSpeed) < 0.5, `speed ${horizontalSpeed(p)}`);
  assert.ok(p.z < -100, 'moved north');
  run(p, w, 128, {});
  assert.equal(horizontalSpeed(p), 0);
});

test('diagonal movement is not faster than straight', () => {
  const w = new World([floor]);
  const p = createPlayer();
  run(p, w, 128, { forward: 1, side: 1 });
  assert.ok(horizontalSpeed(p) <= MOVE.maxSpeed + 0.01);
});

test('walk and crouch scale speed', () => {
  const w = new World([floor]);
  const a = createPlayer();
  run(a, w, 128, { forward: 1, walk: true });
  assert.ok(Math.abs(horizontalSpeed(a) - MOVE.maxSpeed * MOVE.walkFactor) < 0.5);
  const b = createPlayer();
  run(b, w, 128, { forward: 1, crouch: true });
  assert.ok(Math.abs(horizontalSpeed(b) - MOVE.maxSpeed * MOVE.crouchFactor) < 0.5);
});

test('jump apex is about 57 units and the player lands', () => {
  const w = new World([floor]);
  const p = createPlayer();
  let apex = 0;
  stepPlayer(p, { ...emptyCmd(), jump: true }, w);
  for (let i = 0; i < 200; i++) {
    stepPlayer(p, emptyCmd(), w);
    apex = Math.max(apex, p.y);
    if (p.onGround) break;
  }
  assert.ok(apex > 55 && apex < 58.5, `apex ${apex}`);
  assert.ok(p.onGround && p.y === 0);
});

test('holding jump does not auto-hop', () => {
  const w = new World([floor]);
  const p = createPlayer();
  let jumps = 0, wasGround = true;
  for (let i = 0; i < 300; i++) {
    stepPlayer(p, { ...emptyCmd(), jump: true }, w);
    if (wasGround && !p.onGround) jumps++;
    wasGround = p.onGround;
  }
  assert.equal(jumps, 1);
});

test('wall blocks and slides, never penetrates', () => {
  const w = new World([floor, box(100, 0, -5000, 200, 300, 5000)]);
  const p = createPlayer(0, 0, 0, -Math.PI / 4); // looking north-east
  run(p, w, 200, { forward: 1 });
  assert.ok(p.x <= 100 - MOVE.halfWidth + 0.001, `x ${p.x}`);
  assert.ok(p.z < -500, 'slid along the wall');
  assert.ok(!w.intersects(p.x, p.y, p.z, MOVE.halfWidth, MOVE.standHeight));
});

test('no tunnelling through thin walls at high speed', () => {
  const w = new World([floor, box(-5000, 0, -300, 5000, 300, -296)]);
  const p = createPlayer();
  p.vz = -3000;
  p.onGround = false;
  p.vy = 200;
  run(p, w, 30, {});
  assert.ok(p.z >= -296 + MOVE.halfWidth - 0.01, `z ${p.z}`);
});

test('climbs 16-unit stairs but is blocked by a 24-unit ledge', () => {
  const stairs = new World([floor, box(-5000, 0, -5000, 5000, 16, -200)]);
  const a = createPlayer();
  run(a, stairs, 200, { forward: 1 });
  assert.equal(a.y, 16);
  assert.ok(a.onGround && a.z < -200);

  const ledge = new World([floor, box(-5000, 0, -5000, 5000, 24, -200)]);
  const b = createPlayer();
  run(b, ledge, 200, { forward: 1 });
  assert.equal(b.y, 0);
  assert.ok(b.z >= -200 + MOVE.halfWidth - 0.01);
});

test('walking off a step keeps the player grounded (stair descent)', () => {
  const w = new World([floor, box(-5000, 0, -5000, 5000, 16, -200)]);
  const p = createPlayer(0, 16, -400, Math.PI); // on the platform, facing south
  p.z = -400;
  run(p, w, 120, { forward: 1 });
  assert.ok(p.z > -200 + MOVE.halfWidth, `walked past the edge, z=${p.z}`);
  assert.equal(p.y, 0);
  assert.ok(p.onGround);
});

test('cannot stand up under a low ceiling', () => {
  const w = new World([floor, box(-5000, 60, -5000, 5000, 200, 5000)]); // 60 high ceiling: crouch (54) fits
  const p = createPlayer();
  run(p, w, 5, { crouch: true });
  assert.ok(p.crouched);
  run(p, w, 5, {});
  assert.ok(p.crouched, 'stays crouched');
  const free = new World([floor]);
  const q = createPlayer();
  run(q, free, 3, { crouch: true });
  run(q, free, 3, {});
  assert.ok(!q.crouched);
});

test('crouch-jump reaches a 64-unit crate but a plain jump does not', () => {
  // Air acceleration from a standstill is tiny (~30 u/s), so a run-up is required.
  const w = new World([floor, box(-5000, 0, -5000, 5000, 64, -190)]);
  const attempt = (crouchInAir: boolean) => {
    const p = createPlayer();
    run(p, w, 30, { forward: 1 }); // run-up (~z -100)
    stepPlayer(p, { ...emptyCmd(), jump: true, forward: 1 }, w);
    for (let i = 0; i < 12; i++) stepPlayer(p, { ...emptyCmd(), forward: 1 }, w);
    for (let i = 0; i < 150; i++) stepPlayer(p, { ...emptyCmd(), forward: 1, crouch: crouchInAir }, w);
    return p;
  };
  assert.equal(attempt(false).y, 0, 'plain jump cannot mount 64');
  const cj = attempt(true);
  assert.equal(cj.y, 64, `crouch-jump y ${cj.y}, z ${cj.z}`);
});

test('air strafing can build speed beyond max run speed', () => {
  const w = new World([floor]);
  const p = createPlayer();
  run(p, w, 128, { forward: 1 });
  const start = horizontalSpeed(p);
  stepPlayer(p, { ...emptyCmd(p.yaw), forward: 1, jump: true }, w);
  let yaw = p.yaw;
  for (let i = 0; i < 40; i++) {
    yaw -= 0.03; // turn right while strafing right
    stepPlayer(p, { ...emptyCmd(yaw), side: 1 }, w);
  }
  assert.ok(horizontalSpeed(p) > start + 20, `strafe ${start} -> ${horizontalSpeed(p)}`);
});

test('tick constants', () => {
  assert.equal(Math.round(1 / TICK_DT), 64);
});

test('map: spawns are free, and every spawn and site is connected', () => {
  const map = createMap();
  const w = new World(map.boxes);
  for (const s of [...map.spawns.T, ...map.spawns.CT]) {
    assert.ok(!w.intersects(s.x, s.y, s.z, MOVE.halfWidth, MOVE.standHeight), `spawn blocked at ${s.x},${s.z}`);
  }
  assert.equal(map.spawns.T.length, 5);
  assert.equal(map.spawns.CT.length, 5);

  const grid = walkableGrid();
  const cell = (x: number, z: number): [number, number] => [Math.floor(x / CELL), Math.floor(z / CELL)];
  const [sc, sr] = cell(map.spawns.T[0]!.x, map.spawns.T[0]!.z);
  const seen = new Set<string>([`${sc},${sr}`]);
  const queue: [number, number][] = [[sc, sr]];
  while (queue.length) {
    const [c, r] = queue.shift()!;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nc = c + dc, nr = r + dr;
      if (grid[nr]?.[nc] && !seen.has(`${nc},${nr}`)) {
        seen.add(`${nc},${nr}`);
        queue.push([nc, nr]);
      }
    }
  }
  for (const s of map.spawns.CT) assert.ok(seen.has(cell(s.x, s.z).join(',')), 'CT spawn reachable from T');
  for (const site of map.sites) {
    const mid = cell((site.minX + site.maxX) / 2, (site.minZ + site.maxZ) / 2);
    assert.ok(seen.has(mid.join(',')), `site ${site.name} reachable`);
  }
});

test('player can actually walk from T spawn to the long lane (physics, not just grid)', () => {
  const map = createMap();
  const w = new World(map.boxes);
  const s = map.spawns.T[2]!; // col 20, row 30
  const p = createPlayer(s.x, s.y, s.z, -Math.PI / 2); // face east
  run(p, w, 400, { forward: 1 });
  assert.ok(p.x > 25 * CELL, `reached the east corridor, x=${p.x}`);
});
