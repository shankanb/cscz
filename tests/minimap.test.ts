import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bombFor, radarPoint, selectTeammates } from '../client/minimap';
import type { Team } from '../shared/protocol';

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test('radar: the player is the centre and always faces up', () => {
  // facing north (-z), a point 100 units ahead is straight up
  let p = radarPoint(500, 500, 0, 500, 400, 0.1);
  assert.ok(near(p.x, 0) && near(p.y, -10), `${p.x},${p.y}`);
  // facing west (yaw +90 degrees), a point 100 units west is straight up
  p = radarPoint(500, 500, Math.PI / 2, 400, 500, 0.1);
  assert.ok(near(p.x, 0) && near(p.y, -10), `${p.x},${p.y}`);
  // facing west, a point to the NORTH is on the player's RIGHT (screen +x)
  p = radarPoint(500, 500, Math.PI / 2, 500, 400, 0.1);
  assert.ok(p.x > 9 && near(p.y, 0), `${p.x},${p.y}`);
  // facing east (yaw -90 degrees), a point to the north is on the LEFT
  p = radarPoint(500, 500, -Math.PI / 2, 500, 400, 0.1);
  assert.ok(p.x < -9, `${p.x},${p.y}`);
  // behind you is down; distance is preserved by the rotation
  p = radarPoint(500, 500, 0.7, 500 + 300, 500 + 400, 0.1);
  assert.ok(near(Math.hypot(p.x, p.y), 50));
  assert.ok(near(radarPoint(10, 10, 1.2, 10, 10, 0.5).x, 0), 'yourself is at the centre');
});

test('the map only ever shows your own team: never an enemy, never yourself twice', () => {
  const roster = new Map<number, { name: string; team: Team }>([
    [1, { name: 'me', team: 'CT' }],
    [2, { name: 'mate', team: 'CT' }],
    [3, { name: 'enemy', team: 'T' }],
    [4, { name: 'enemy2', team: 'T' }],
  ]);
  const entries = [1, 2, 3, 4, 99].map((id) => ({ id, x: id * 10, z: id * 20, yaw: 0, alive: true }));
  const shown = selectTeammates(entries, roster, 'CT', 1);
  assert.deepEqual(shown.map((p) => p.name), ['mate'], 'only the teammate');
  assert.ok(!shown.some((p) => p.id === 3 || p.id === 4), 'no enemies');
  // from the other side the same rule applies
  assert.deepEqual(selectTeammates(entries, roster, 'T', 3).map((p) => p.name), ['enemy2']);
  // unknown players (not in the roster) never appear, and dead teammates keep their marker flag
  assert.ok(!selectTeammates(entries, roster, 'CT', 1).some((p) => p.id === 99));
  const dead = selectTeammates([{ id: 2, x: 0, z: 0, yaw: 0, alive: false }], roster, 'CT', 1);
  assert.equal(dead[0]!.alive, false);
  // being alone, or having no remotes, is fine
  assert.deepEqual(selectTeammates([], roster, 'T', 3), []);
});

test('the bomb is shown to the T side only', () => {
  const bomb = { x: 100, z: 200 };
  assert.deepEqual(bombFor('T', bomb), bomb);
  assert.equal(bombFor('CT', bomb), null, 'CT never sees the bomb on the map');
  assert.equal(bombFor('T', null), null, 'no bomb, nothing to show');
  assert.equal(bombFor('CT', null), null);
});
