import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Footsteps, SILENT_FRACTION, STRIDE } from '../client/footsteps';
import { worldAlignUVs } from '../client/uvtile';
import { World } from '../shared/collision';
import { MOVE, TICK_DT } from '../shared/constants';
import { createMap } from '../shared/map';
import { createSim, stepSim } from '../shared/combat';
import { createPlayer, emptyCmd } from '../shared/movement';

const RUN = MOVE.maxSpeed * 0.86; // rifle run speed

function steps(fs: Footsteps, seconds: number, speed: number, onGround = true) {
  let n = 0;
  for (let i = 0; i < seconds * 64; i++) {
    if (fs.update({ onGround, speed, vy: 0, runSpeed: RUN }, TICK_DT).step) n++;
  }
  return n;
}

test('running makes a footstep every stride, at a believable cadence', () => {
  const fs = new Footsteps();
  const n = steps(fs, 4, RUN);
  const expected = (RUN * 4) / STRIDE;
  assert.ok(Math.abs(n - expected) <= 1.5, `steps ${n} vs ${expected.toFixed(1)}`);
  assert.ok(n / 4 > 2 && n / 4 < 4, 'about 2-4 steps a second');
});

test('walking, crouching and standing still are silent; air makes no steps', () => {
  assert.equal(steps(new Footsteps(), 4, RUN * 0.52), 0, 'shift-walk');
  assert.equal(steps(new Footsteps(), 4, RUN * 0.34), 0, 'crouch-walk');
  assert.equal(steps(new Footsteps(), 4, 0), 0, 'standing');
  assert.equal(steps(new Footsteps(), 4, RUN, false), 0, 'airborne');
  assert.ok(SILENT_FRACTION > 0.52 && SILENT_FRACTION < 1);
});

test('jump and landing are detected with impact scaled by fall speed', () => {
  const fs = new Footsteps();
  fs.update({ onGround: true, speed: 0, vy: 0, runSpeed: RUN }, TICK_DT);
  assert.equal(fs.update({ onGround: false, speed: 0, vy: 302, runSpeed: RUN }, TICK_DT).jump, true);
  assert.equal(fs.update({ onGround: false, speed: 0, vy: 100, runSpeed: RUN }, TICK_DT).jump, false);

  const soft = new Footsteps();
  soft.update({ onGround: false, speed: 0, vy: -200, runSpeed: RUN }, TICK_DT);
  const lightLand = soft.update({ onGround: true, speed: 0, vy: 0, runSpeed: RUN }, TICK_DT).land;
  const hard = new Footsteps();
  hard.update({ onGround: false, speed: 0, vy: -700, runSpeed: RUN }, TICK_DT);
  const hardLand = hard.update({ onGround: true, speed: 0, vy: 0, runSpeed: RUN }, TICK_DT).land;
  assert.ok(lightLand > 0 && hardLand > lightLand && hardLand <= 1, `${lightLand} < ${hardLand}`);

  const none = new Footsteps();
  none.update({ onGround: false, speed: 0, vy: -50, runSpeed: RUN }, TICK_DT);
  assert.equal(none.update({ onGround: true, speed: 0, vy: 0, runSpeed: RUN }, TICK_DT).land, 0, 'tiny drops are silent');
});

test('real simulation produces exactly one jump and one landing per hop', () => {
  const map = createMap();
  const world = new World(map.boxes);
  const s = map.spawns.T[0]!;
  const sim = createSim(createPlayer(s.x, s.y, s.z, s.yaw));
  const fs = new Footsteps();
  let jumps = 0, lands = 0, count = 0;
  for (let i = 0; i < 200; i++) {
    stepSim(sim, { ...emptyCmd(s.yaw), jump: i === 40 }, world, i + 1);
    const ev = fs.update({ onGround: sim.move.onGround, speed: Math.hypot(sim.move.vx, sim.move.vz), vy: sim.move.vy, runSpeed: RUN }, TICK_DT);
    if (ev.jump) jumps++;
    if (ev.land > 0) lands++;
    count++;
  }
  assert.equal(count, 200);
  assert.equal(jumps, 1);
  assert.equal(lands, 1);
});

test('surfaceAt tells sand, stone steps and wooden crates apart', () => {
  const map = createMap();
  const world = new World(map.boxes);
  const hw = MOVE.halfWidth;
  const cell = 128;
  assert.equal(world.surfaceAt(20.5 * cell, 0, 30.5 * cell, hw), 'floor', 'T spawn is sand');
  assert.equal(world.surfaceAt(35 * cell, 48, 5 * cell, hw), 'step', 'A platform top (3 x 16)');
  assert.equal(world.surfaceAt(31.5 * cell, 64, 6.5 * cell, hw), 'crate', 'crate top');
  assert.equal(world.surfaceAt(20.5 * cell, 100, 30.5 * cell, hw), null, 'mid-air');
});

test('texture UVs are world-aligned: continuous across neighbouring boxes, one repeat per tile', () => {
  const tile = 256;
  const make = (cx: number, size: [number, number, number]) => {
    const g = new THREE.BoxGeometry(...size);
    worldAlignUVs(g, { x: cx, y: 160, z: 500 }, tile);
    return g;
  };
  // two wall boxes side by side along x: [0,256] and [256,512]
  const a = make(128, [256, 320, 64]);
  const b = make(384, [256, 320, 64]);
  const uvRange = (g: THREE.BufferGeometry) => {
    const uv = g.getAttribute('uv'), nor = g.getAttribute('normal');
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < uv.count; i++) if (Math.abs(nor.getZ(i)) > 0.5 && nor.getZ(i) > 0) { lo = Math.min(lo, uv.getX(i)); hi = Math.max(hi, uv.getX(i)); }
    return [lo, hi];
  };
  const [aLo, aHi] = uvRange(a), [bLo, bHi] = uvRange(b);
  assert.ok(Math.abs(aLo! - 0) < 1e-9 && Math.abs(aHi! - 1) < 1e-9, `box A u ${aLo}..${aHi}`);
  assert.ok(Math.abs(bLo! - 1) < 1e-9 && Math.abs(bHi! - 2) < 1e-9, 'box B continues exactly where A ends');
  // vertical: 320 units tall = 1.25 repeats
  const uv = a.getAttribute('uv'), nor = a.getAttribute('normal');
  let vLo = Infinity, vHi = -Infinity;
  for (let i = 0; i < uv.count; i++) if (nor.getZ(i) > 0.5) { vLo = Math.min(vLo, uv.getY(i)); vHi = Math.max(vHi, uv.getY(i)); }
  assert.ok(Math.abs(vHi - vLo - 1.25) < 1e-9);
});
