import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, type Box } from '../shared/collision';
import { createSim, inaccuracy, packCombat, stepSim, unpackCombat, viewBasis, type PlayerSim, type StepEvents } from '../shared/combat';
import { createPlayer, emptyCmd, type UserCmd } from '../shared/movement';
import { rayBox, rayPlayer, rayWorld, rayWorldHit } from '../shared/raycast';
import { WEAPONS, damageFor, type WeaponId } from '../shared/weapons';

const floor: Box = { min: [-5000, -64, -5000], max: [5000, 0, 5000], kind: 'floor' };
const world = new World([floor]);

function newSim(primary: WeaponId = 'rifle'): PlayerSim {
  return createSim(createPlayer(0, 0, 0, 0), primary);
}
function run(sim: PlayerSim, ticks: number, cmd: Partial<UserCmd>, seq0 = 1): { shots: number; events: StepEvents[] } {
  let shots = 0;
  const events: StepEvents[] = [];
  for (let i = 0; i < ticks; i++) {
    const ev = stepSim(sim, { ...emptyCmd(sim.move.yaw), ...cmd }, world, seq0 + i);
    shots += ev.shots.length;
    events.push(ev);
  }
  return { shots, events };
}
const idle = (sim: PlayerSim, ticks: number, cmd: Partial<UserCmd> = {}) => run(sim, ticks, cmd);

test('automatic rifle fires at its rate and uses ammo', () => {
  const sim = newSim('rifle');
  const { shots } = run(sim, 64, { fire: true });
  assert.ok(shots >= 9 && shots <= 11, `shots ${shots}`); // ~600 rpm
  assert.equal(sim.combat.slots[0]!.mag, 30 - shots);
});

test('semi-auto pistol needs the trigger released between shots', () => {
  const sim = newSim();
  const cmd = { slot: 1 };
  idle(sim, 40, cmd); // finish draw
  assert.equal(run(sim, 60, { ...cmd, fire: true }).shots, 1, 'holding the trigger fires once');
  idle(sim, 20, cmd);
  let shots = 0;
  for (let i = 0; i < 4; i++) {
    shots += run(sim, 1, { ...cmd, fire: true }).shots;
    idle(sim, 12, cmd); // release past the cooldown
  }
  assert.equal(shots, 4);
});

test('empty magazine dry-fires and reloads automatically, then continues', () => {
  const sim = newSim('rifle');
  const slot = sim.combat.slots[0]!;
  slot.mag = 2;
  const { events } = run(sim, 40, { fire: true });
  assert.ok(events.some((e) => e.reloadStarted), 'holding fire on an empty magazine reloads automatically');
  // a fresh trigger pull with nothing left to load just clicks
  const dry = newSim('rifle');
  dry.combat.slots[0]!.mag = 0;
  dry.combat.slots[0]!.reserve = 0;
  assert.ok(run(dry, 2, { fire: true }).events.some((e) => e.dryFire), 'dry fire click');
  idle(sim, 200);
  assert.equal(slot.mag, 30, 'magazine refilled');
  assert.equal(slot.reserve, 90 - (30 - 0), 'reserve decreased by what was loaded');
  assert.ok(run(sim, 5, { fire: true }).shots >= 1, 'can fire again');
});

test('manual reload only takes what is needed and keeps reserve', () => {
  const sim = newSim('rifle');
  const slot = sim.combat.slots[0]!;
  slot.mag = 25;
  idle(sim, 1, { reload: true });
  assert.ok(sim.combat.reload > 0);
  idle(sim, 200);
  assert.equal(slot.mag, 30);
  assert.equal(slot.reserve, 85);
  // full magazine: reload request does nothing
  const ev = idle(sim, 1, { reload: true }).events[0]!;
  assert.equal(ev.reloadStarted, false);
});

test('cannot fire while reloading or drawing a weapon', () => {
  const sim = newSim('rifle');
  assert.equal(run(sim, 5, { fire: true, slot: 1 }).shots, 0, 'pistol is still being drawn');
  const s2 = newSim('rifle');
  s2.combat.slots[0]!.mag = 10;
  idle(s2, 1, { reload: true });
  assert.equal(run(s2, 30, { fire: true }).shots, 0, 'reloading');
});

test('recoil kicks the view up, grows with the spray, and recovers', () => {
  const sim = newSim('rifle');
  run(sim, 30, { fire: true });
  assert.ok(sim.combat.punchPitch > 0.03, `punch ${sim.combat.punchPitch}`);
  assert.ok(sim.combat.shots >= 5);
  const peak = sim.combat.punchPitch;
  idle(sim, 120);
  assert.ok(sim.combat.punchPitch < peak * 0.05, 'recovers');
  assert.equal(sim.combat.shots, 0, 'spray pattern resets');
});

/** View punch (degrees: [right, up]) after each shot of a continuous spray. */
function spray(id: WeaponId, shots: number, slot = 0): [number, number][] {
  const sim = newSim(id);
  idle(sim, 80, { slot }); // finish the draw
  const out: [number, number][] = [];
  for (let i = 0; i < 400 && out.length < shots; i++) {
    const ev = stepSim(sim, { ...emptyCmd(sim.move.yaw), fire: slot === 1 ? i % 11 === 0 : true, slot }, world, 1000 + i);
    if (ev.shots.length) out.push([-sim.combat.punchYaw * 57.29578, sim.combat.punchPitch * 57.29578]);
  }
  return out;
}

test('rifle spray follows the classic "7": straight up, then left, then right, then left again', () => {
  const p = spray('rifle', 30);
  assert.equal(p.length, 30);
  const at = (n: number) => p[n - 1]!; // [right, up] after shot n
  // 1. climbs almost straight up
  assert.ok(at(7)[1] > 5, `climb ${at(7)[1]}`);
  assert.ok(Math.abs(at(7)[0]) < 1, 'no sideways drift yet');
  // 2. pulls LEFT (negative right) between shots 8 and 13
  assert.ok(at(13)[0] < at(7)[0] - 2, `left pull ${at(7)[0]} -> ${at(13)[0]}`);
  // 3. swings back RIGHT between 14 and 21
  assert.ok(at(21)[0] > at(13)[0] + 4, `right swing ${at(13)[0]} -> ${at(21)[0]}`);
  // 4. drifts LEFT again at the top, climb has levelled off
  assert.ok(at(28)[0] < at(21)[0] - 3, `left again ${at(21)[0]} -> ${at(28)[0]}`);
  assert.ok(at(30)[1] - at(15)[1] < 1.5, 'vertical climb flattens at the top');
  assert.ok(at(15)[1] > 8, 'total climb is large');
});

test('the spray pattern is fixed: identical every time, restarts after a pause', () => {
  assert.deepEqual(spray('rifle', 15), spray('rifle', 15));
  const sim = newSim('rifle');
  idle(sim, 80);
  run(sim, 40, { fire: true });
  assert.ok(sim.combat.shots > 3);
  idle(sim, 80); // let go for over a second
  assert.equal(sim.combat.shots, 0, 'pattern restarts');
  assert.ok(Math.abs(sim.combat.punchPitch) < 0.001, 'view has recovered');
});

test('SMG spray is a tight MP5-style climb: about 5 degrees, barely any sideways drift', () => {
  const p = spray('smg', 30);
  assert.equal(p.length, 30);
  assert.ok(p[29]![1] > 4.5 && p[29]![1] < 5.6, `total climb ${p[29]![1]}`);
  assert.ok(p[29]![1] < spray('rifle', 30)[29]![1] * 0.6, 'much gentler than the rifle');
  const lateral = Math.max(...p.map((s) => Math.abs(s[0])));
  assert.ok(lateral < 0.7, `sideways wobble stays small (${lateral})`);
  assert.ok(p[9]![1] > 3.5, 'climbs steadily in the first 10 shots');
  assert.ok(p[29]![1] - p[19]![1] < 0.4, 'the climb has levelled off by shot 20');
  assert.deepEqual(spray('smg', 20), spray('smg', 20), 'identical every time');
});

test('pistol: 20 rounds, semi-auto, gentle climb that levels off', () => {
  const sim = newSim();
  assert.equal(sim.combat.slots[1]!.mag, 20);
  assert.equal(sim.combat.slots[1]!.reserve, 100);
  assert.equal(WEAPONS.pistol.damage, 30);
  assert.equal(WEAPONS.pistol.auto, false);
  const p = spray('pistol', 12, 1);
  assert.equal(p.length, 12);
  assert.ok(p[9]![1] > 3 && p[9]![1] < 4.5, `10 shots climb ${p[9]![1]}`);
  assert.ok(p[11]![1] - p[9]![1] < 0.5, 'levels off');
  assert.ok(p[11]![1] < spray('rifle', 12)[11]![1] / 2, 'far gentler than the rifle');
});

test('first shot is accurate; moving and jumping widen the spread', () => {
  const still = newSim('rifle');
  const aStill = inaccuracy(still, WEAPONS.rifle);
  const moving = newSim('rifle');
  run(moving, 60, { forward: 1 });
  const aMove = inaccuracy(moving, WEAPONS.rifle);
  const crouched = newSim('rifle');
  idle(crouched, 10, { crouch: true });
  const aCrouch = inaccuracy(crouched, WEAPONS.rifle);
  const air = newSim('rifle');
  idle(air, 1, { jump: true });
  idle(air, 3);
  assert.ok(aMove > aStill * 5, `moving ${aMove} vs still ${aStill}`);
  assert.ok(aCrouch < aStill, 'crouching tightens');
  assert.ok(inaccuracy(air, WEAPONS.rifle) > aStill * 5, 'airborne is inaccurate');
});

test('bullet directions are deterministic per command and differ between commands', () => {
  const a = newSim('shotgun'), b = newSim('shotgun');
  const da = run(a, 1, { fire: true }, 77).events[0]!.shots[0]!.dirs;
  const db = run(b, 1, { fire: true }, 77).events[0]!.shots[0]!.dirs;
  assert.deepEqual(da, db);
  assert.equal(da.length, 8, 'shotgun fires 8 pellets');
  const c = newSim('shotgun');
  const dc = run(c, 1, { fire: true }, 78).events[0]!.shots[0]!.dirs;
  assert.notDeepEqual(da, dc);
  for (const d of da) assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-9);
});

test('a still, standing rifle shot goes straight down the view direction', () => {
  const sim = newSim('rifle');
  sim.move.yaw = 0.7;
  sim.move.pitch = 0.2;
  const shot = run(sim, 1, { fire: true, yaw: 0.7, pitch: 0.2 }).events[0]!.shots[0]!;
  const { f } = viewBasis(0.7, 0.2);
  const d = shot.dirs[0]!;
  const dot = d.x * f.x + d.y * f.y + d.z * f.z;
  assert.ok(Math.acos(Math.min(1, dot)) < WEAPONS.rifle.spread.base + 1e-6);
  assert.ok(Math.abs(shot.origin.y - 64) < 1e-9, 'fired from eye height');
});

test('sniper: scoped and still is precise; unscoped is wildly inaccurate; scoping slows you down', () => {
  const sim = newSim('sniper');
  idle(sim, 80); // finish draw
  const unscoped = inaccuracy(sim, WEAPONS.sniper);
  idle(sim, 1, { scope: true });
  assert.ok(sim.combat.scoped);
  const scoped = inaccuracy(sim, WEAPONS.sniper);
  assert.ok(unscoped > scoped * 20, `unscoped ${unscoped} scoped ${scoped}`);
  const fast = newSim('sniper');
  run(fast, 200, { forward: 1 });
  const slow = newSim('sniper');
  idle(slow, 80);
  run(slow, 200, { forward: 1, scope: true });
  assert.ok(Math.hypot(slow.move.vx, slow.move.vz) < Math.hypot(fast.move.vx, fast.move.vz) * 0.8);
});

test('heavier weapons slow movement', () => {
  const speed = (id: WeaponId) => {
    const sim = newSim(id);
    run(sim, 200, { forward: 1 });
    return Math.hypot(sim.move.vx, sim.move.vz);
  };
  assert.ok(speed('smg') > speed('rifle'));
  assert.ok(speed('rifle') > speed('sniper'));
});

test('dead players are frozen', () => {
  const sim = newSim('rifle');
  sim.combat.alive = false;
  const { shots } = run(sim, 30, { forward: 1, fire: true });
  assert.equal(shots, 0);
  assert.equal(sim.move.z, 0);
});

test('damage: headshots multiply, legs reduce, falloff with distance', () => {
  const r = WEAPONS.rifle;
  assert.equal(damageFor(r, 0, 'body'), 33);
  assert.equal(damageFor(r, 0, 'head'), 132);
  assert.ok(Math.abs(damageFor(r, 0, 'legs') - 24.75) < 1e-9);
  assert.ok(damageFor(r, 2000, 'body') < damageFor(r, 0, 'body'));
  assert.ok(damageFor(WEAPONS.shotgun, 1500, 'body') < damageFor(WEAPONS.shotgun, 100, 'body') * 0.4, 'shotgun falls off hard');
  assert.ok(damageFor(WEAPONS.sniper, 0, 'body') >= 100, 'sniper one-shots to the body');
  assert.equal(damageFor(WEAPONS.knife, 5000, 'body'), 50);
});

test('raycasts: hit groups, crouching lowers the head, walls block', () => {
  const o = { x: 0, y: 64, z: 500 };
  const fwd = { x: 0, y: 0, z: -1 };
  // target standing at origin, ray at eye height hits the head
  assert.equal(rayPlayer(o, fwd, 0, 0, 0, false, 9999)!.group, 'head');
  assert.equal(rayPlayer({ ...o, y: 40 }, fwd, 0, 0, 0, false, 9999)!.group, 'body');
  assert.equal(rayPlayer({ ...o, y: 10 }, fwd, 0, 0, 0, false, 9999)!.group, 'legs');
  assert.equal(rayPlayer({ ...o, y: 64 }, fwd, 0, 0, 0, true, 9999), null, 'crouching ducks under an eye-level shot');
  assert.equal(rayPlayer({ ...o, y: 45 }, fwd, 0, 0, 0, true, 9999)!.group, 'head');
  assert.equal(rayPlayer({ ...o, x: 30 }, fwd, 0, 0, 0, false, 9999), null, 'miss to the side');
  assert.ok(Math.abs(rayPlayer(o, fwd, 0, 0, 0, false, 9999)!.t - (500 - 9)) < 1e-9);

  const wall = new World([floor, { min: [-100, 0, 200], max: [100, 300, 260], kind: 'wall' }]);
  assert.ok(Math.abs(rayWorld(wall, o, fwd, 9999) - 240) < 1e-9);
  assert.equal(rayWorld(wall, o, { x: 0, y: 1, z: 0 }, 1000), 1000, 'nothing above');
  assert.equal(rayBox(o, { x: 1, y: 0, z: 0 }, [-1, 0, 0], [1, 100, 1], 9999), null);
});

test('paint splats: rays report which face they hit, with the outward normal', () => {
  const room = new World([
    floor,
    { min: [-100, 0, -300], max: [100, 300, -260], kind: 'wall' }, // wall in front, faces +z toward the shooter
    { min: [300, 0, -100], max: [340, 64, 100], kind: 'crate' }, // box to the east, west face faces -x
  ]);
  const o = { x: 0, y: 64, z: 0 };
  const wall = rayWorldHit(room, o, { x: 0, y: 0, z: -1 }, 9999)!;
  assert.ok(Math.abs(wall.t - 260) < 1e-9);
  assert.deepEqual([wall.nx, wall.ny, wall.nz], [0, 0, 1], 'a wall facing the shooter points back at them');
  const down = rayWorldHit(room, o, { x: 0, y: -1, z: 0 }, 9999)!;
  assert.deepEqual([down.nx, down.ny, down.nz], [0, 1, 0], 'floor normal points up');
  assert.ok(Math.abs(down.t - 64) < 1e-9);
  const east = rayWorldHit(room, { x: 0, y: 30, z: 0 }, { x: 1, y: 0, z: 0 }, 9999)!;
  assert.deepEqual([east.nx, east.ny, east.nz], [-1, 0, 0], 'west face of the crate points west');
  assert.equal(rayWorldHit(room, o, { x: 0, y: 1, z: 0 }, 500), null, 'open sky is not a surface');
  assert.equal(rayWorldHit(room, o, { x: 0, y: 0, z: -1 }, 100), null, 'out of range');
});

test('combat state survives packing for snapshots', () => {
  const sim = newSim('rifle');
  run(sim, 20, { fire: true });
  const back = unpackCombat(packCombat(sim.combat))!;
  assert.deepEqual(back, sim.combat);
  assert.equal(unpackCombat([1, 2, 3]), null);
});
