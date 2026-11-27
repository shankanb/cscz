import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Predictor, SNAP_DISTANCE } from '../client/prediction';
import { sampleAt, type Sample } from '../client/remotes';
import { Room, type Conn } from '../server/room';
import { createSim, stepSim, unpackCombat } from '../shared/combat';
import { DEFAULT_SETTINGS } from '../shared/match';
import { createPlayer, emptyCmd, type UserCmd } from '../shared/movement';
import { unpackPlayer, type ServerMsg } from '../shared/protocol';

class Pipe implements Conn {
  msgs: ServerMsg[] = [];
  send(d: string) { this.msgs.push(JSON.parse(d) as ServerMsg); }
  close() {}
}
const TICK_MS = 1000 / 64;

/** Drives a real Room with a delayed network (latency in ticks each way) and a real Predictor. */
function simulate(opts: { latency: number; ticks: number; cmdFor: (i: number) => UserCmd }) {
  let clock = 0;
  const room = new Room(() => clock, { ...DEFAULT_SETTINGS, freezeTime: 0 }); // no freeze: the player moves from tick 0
  const me = new Pipe(), other = new Pipe();
  const id = room.connect(me);
  room.receive(id, JSON.stringify({ t: 'join', name: 'me' }));
  const oid = room.connect(other);
  room.receive(oid, JSON.stringify({ t: 'join', name: 'other' }));
  room.receive(id, JSON.stringify({ t: 'start' }));

  const sp = room.map.spawns.T[0]!;
  const pred = new Predictor(room.world, createSim(createPlayer(sp.x, sp.y, sp.z, sp.yaw), null)); // a pistol-only start, like the server's
  const uplink: { at: number; wire: ReturnType<Predictor['localTick']>['wire'] }[] = [];
  const downlink: { at: number; snap: Extract<ServerMsg, { t: 'snap' }> }[] = [];
  let seen = 0;
  const errors: number[] = [];

  for (let tick = 0; tick < opts.ticks; tick++) {
    clock += TICK_MS;
    uplink.push({ at: tick + opts.latency, wire: pred.localTick(opts.cmdFor(tick)).wire });
    while (uplink.length && uplink[0]!.at <= tick) {
      room.receive(id, JSON.stringify({ t: 'cmds', cmds: [uplink.shift()!.wire] }));
    }
    room.tick();
    for (; seen < me.msgs.length; seen++) {
      const m = me.msgs[seen]!;
      if (m.t === 'snap') downlink.push({ at: tick + opts.latency, snap: m });
    }
    while (downlink.length && downlink[0]!.at <= tick) {
      const { snap } = downlink.shift()!;
      const mine = snap.players.find((p) => p[0] === id)!;
      errors.push(pred.reconcile(unpackPlayer(mine).state, unpackCombat(snap.self!)!, snap.ack));
    }
  }
  return { pred, errors, room };
}

test('prediction never diverges from the server (movement + weapons), even at 100 ms latency', () => {
  for (const latency of [0, 3, 6, 12]) {
    const { errors, pred } = simulate({
      latency, ticks: 600,
      cmdFor: (i) => ({
        ...emptyCmd(-i * 0.004), forward: 1, side: Math.sin(i / 20) > 0 ? 1 : -1,
        jump: i % 70 === 3, crouch: i % 90 > 75,
        fire: i % 40 < 25, reload: i % 200 === 150, slot: i > 420 ? 1 : 0, // spray, reload and switch weapons
      }),
    });
    assert.ok(errors.length > 50);
    assert.ok(Math.max(...errors) < 1e-9, `latency ${latency}: max error ${Math.max(...errors)}`);
    assert.ok(pred.pending.length <= latency * 2 + 4, `pending ${pred.pending.length}`);
  }
});

test('predicted weapon state matches the server exactly (ammo, cooldown, recoil)', () => {
  const { pred, room } = simulate({ latency: 4, ticks: 300, cmdFor: (i) => ({ ...emptyCmd(), fire: i % 50 < 30 }) });
  // Let the server catch up by running the same commands locally on a fresh sim.
  const sp = room.map.spawns.T[0]!;
  const ref = createSim(createPlayer(sp.x, sp.y, sp.z, sp.yaw), null);
  for (let i = 0; i < 300; i++) stepSim(ref, { ...emptyCmd(), fire: i % 50 < 30 }, room.world, i + 1);
  assert.deepEqual(pred.combat.slots, ref.combat.slots);
  assert.ok(Math.abs(pred.combat.punchPitch - ref.combat.punchPitch) < 1e-12);
  assert.ok(pred.combat.slots[1]!.mag < 20, 'actually fired the pistol');
});

test('a large correction snaps; a small one is smoothed and invisible on screen', () => {
  const room = new Room();
  const sp = room.map.spawns.T[0]!;
  const sim = createSim(createPlayer(sp.x, sp.y, sp.z, sp.yaw));
  const pred = new Predictor(room.world, sim);
  pred.localTick(emptyCmd(sp.yaw));
  const before = pred.renderPos(1);

  const small = { ...pred.player, x: pred.player.x + 5 };
  const err = pred.reconcile(small, pred.combat, 0);
  assert.ok(err > 4 && err < 6);
  const after = pred.renderPos(1);
  assert.ok(Math.abs(after.x - before.x) < 1e-6, 'screen position unchanged by the correction');
  for (let i = 0; i < 60; i++) pred.decay(1 / 60);
  assert.ok(Math.abs(pred.renderPos(1).x - small.x) < 0.05, 'offset decays to the corrected position');

  const far = { ...pred.player, x: pred.player.x + SNAP_DISTANCE + 50 };
  pred.reconcile(far, pred.combat, 0);
  assert.equal(pred.offset.x, 0, 'big error snaps');
  assert.ok(Math.abs(pred.renderPos(1).x - far.x) < 1e-6);
});

test('replaying pending commands equals never having been corrected', () => {
  const room = new Room();
  const sp = room.map.spawns.T[0]!;
  const start = () => createSim(createPlayer(sp.x, sp.y, sp.z, sp.yaw));
  const pred = new Predictor(room.world, start());
  const ref = start();
  for (let i = 1; i <= 20; i++) {
    const c = { ...emptyCmd(sp.yaw), forward: 1, fire: true };
    pred.localTick(c);
    stepSim(ref, c, room.world, i);
  }
  const server = start();
  for (let i = 1; i <= 8; i++) stepSim(server, { ...emptyCmd(sp.yaw), forward: 1, fire: true }, room.world, i);
  pred.reconcile(server.move, server.combat, 8);
  assert.ok(Math.abs(pred.player.z - ref.move.z) < 1e-9);
  assert.equal(pred.combat.slots[0]!.mag, ref.combat.slots[0]!.mag);
  assert.equal(pred.pending.length, 12);
});

test('interpolation blends between snapshots and holds without extrapolating', () => {
  const mk = (t: number, x: number): Sample => ({
    t, x, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, crouched: false, onGround: true, alive: true, weapon: 3,
  });
  const buf = [mk(1.0, 0), mk(1.1, 100), mk(1.2, 200)];
  assert.ok(Math.abs(sampleAt(buf, 1.05).x - 50) < 1e-9);
  assert.ok(Math.abs(sampleAt(buf, 1.15).x - 150) < 1e-9);
  assert.equal(sampleAt([mk(1.0, 0), mk(1.1, 100)], 0).x, 0, 'before the first sample');
  assert.equal(sampleAt(buf, 5).x, 200, 'holds last pose (also prunes stale history)');
});
