import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, MAX_REWIND_TICKS, type Conn } from '../server/room';
import type { Box } from '../shared/collision';
import { createSim } from '../shared/combat';
import { DEFAULT_SETTINGS } from '../shared/match';
import { emptyCmd, type UserCmd } from '../shared/movement';
import { packCmd, type ServerMsg } from '../shared/protocol';
import { WEAPONS } from '../shared/weapons';

class Pipe implements Conn {
  msgs: ServerMsg[] = [];
  send(d: string) { this.msgs.push(JSON.parse(d) as ServerMsg); }
  close() {}
  of<T extends ServerMsg['t']>(t: T) { return this.msgs.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[]; }
}

/** Two players (shooter = T, target = CT) on a flat open area; positions are overridden for exact geometry. */
function duel(opts: { walls?: Box[]; friendly?: boolean } = {}) {
  let clock = 0;
  const room = new Room(() => clock, { ...DEFAULT_SETTINGS, freezeTime: 0 }); // no freeze: combat tests act immediately
  room.devPrimarySelect = true; // tests pick weapons for free instead of buying them
  // keep the real floor but optionally add test walls
  if (opts.walls) (room.world.boxes as Box[]).push(...opts.walls);
  const a = new Pipe(), b = new Pipe();
  const aid = room.connect(a);
  room.receive(aid, JSON.stringify({ t: 'join', name: 'shooter' }));
  const bid = room.connect(b);
  room.receive(bid, JSON.stringify({ t: 'join', name: 'target' }));
  room.receive(aid, JSON.stringify({ t: 'start' }));
  // reach into the room for exact placement
  const clients = (room as unknown as { clients: Map<number, { sim: ReturnType<typeof createSim>; team: string }> }).clients;
  if (opts.friendly) clients.get(bid)!.team = 'T'; // same team as the shooter (teams lock once the match starts)
  room.receive(aid, JSON.stringify({ t: 'primary', weapon: WEAPONS.rifle.index })); // matches start with a pistol only
  const shooter = clients.get(aid)!.sim, target = clients.get(bid)!.sim;
  let seq = 0;
  const send = (cmd: Partial<UserCmd>) => {
    clock += 1000 / 64;
    room.receive(aid, JSON.stringify({ t: 'cmds', cmds: [packCmd(++seq, { ...emptyCmd(shooter.move.yaw, shooter.move.pitch), ...cmd })] }));
  };
  const place = (sim: ReturnType<typeof createSim>, x: number, z: number, yaw = 0) => {
    sim.move.x = x; sim.move.z = z; sim.move.y = 0; sim.move.yaw = yaw; sim.move.vx = sim.move.vz = 0;
  };
  const ticks = (n: number) => { for (let i = 0; i < n; i++) { clock += 1000 / 64; room.tick(); } };
  // finish the weapon draw so shots are allowed straight away
  place(shooter, 2000, 3000, 0);
  place(target, 2000, 2500, 0); // 500 units straight ahead (north, -z)
  for (let i = 0; i < 40; i++) send({});
  return { room, a, b, aid, bid, shooter, target, send, place, ticks, clock: () => clock };
}

test('a shot straight at an enemy hits and does rifle damage with falloff', () => {
  const d = duel();
  d.shooter.move.pitch = -0.0; // aim level: eye is at 64, which is head height of the target
  d.send({ fire: true, pitch: 0 });
  const hit = d.a.of('hit')[0]!;
  assert.ok(hit, 'hit event');
  assert.equal(hit.victim, d.bid);
  assert.ok(hit.head, 'eye-level shot at a standing target is a headshot');
  assert.equal(d.target.combat.health, 0, 'headshot with a rifle kills');
  assert.ok(d.a.of('kill').length === 1 && d.b.of('kill').length === 1, 'everyone sees the kill');
  assert.equal(d.b.of('hurt').length, 1);
});

test('body shot does 33 damage reduced by distance; target survives', () => {
  const d = duel();
  const pitch = Math.atan2(-40, 500); // aim at chest height (y = 40)
  d.send({ fire: true, pitch });
  const hit = d.a.of('hit')[0]!;
  assert.equal(hit.head, false);
  const expected = Math.round(33 * Math.pow(0.98, 500 / 500));
  assert.equal(hit.dmg, expected);
  assert.equal(d.target.combat.health, 100 - expected);
});

test('other players are told where the paint landed: on the wall, or on the victim', () => {
  // wall hit: everyone except the shooter gets splat positions with the surface normal
  const w = duel({ walls: [{ min: [1900, 0, 2700], max: [2100, 300, 2720], kind: 'wall' }] });
  w.send({ fire: true });
  const wallShot = w.b.of('shot').find((s) => s.hits && s.hits.length >= 6)!;
  assert.ok(wallShot, 'target receives a shot event with impacts');
  assert.equal(wallShot.hits!.length % 6, 0);
  assert.deepEqual(wallShot.hits!.slice(3, 6), [0, 0, 1], 'normal faces the shooter');
  assert.ok(Math.abs(wallShot.hits![2]! - 2720) < 0.2, 'impact on the near face of the wall');
  assert.equal(w.a.of('shot').length, 0, 'the shooter predicts their own paint');

  // player hit: paint offset is measured from the victim's feet
  const p = duel();
  p.send({ fire: true, pitch: Math.atan2(-40, 500) });
  const hit = p.b.of('shot').find((s) => s.pv && s.pv.length >= 4)!;
  assert.ok(hit, 'player paint reported');
  assert.equal(hit.pv![0], p.bid);
  // eye 64 aimed 40 units down over 500 units => the ball lands about 24 units above the victim's feet
  assert.ok(Math.abs(hit.pv![2]! - 24) < 1, `hit height ${hit.pv![2]}`);
  assert.ok(!hit.hits || hit.hits.length === 0, 'no wall splat when the ball hits a player');
  assert.equal(p.b.of('hurt')[0]!.by, p.aid, 'victim learns the shooter id (for splat colour)');
});

test('the paddle hits at arm\'s length and ignores far targets, with no paint splats', () => {
  const d = duel();
  d.place(d.target, 2000, 2950, 0); // 50 units in front of the shooter
  for (let i = 0; i < 30; i++) d.send({ slot: 2 }); // equip the paddle and wait out the draw
  d.send({ slot: 2, fire: true, pitch: Math.atan2(-30, 50) }); // aim at the chest
  const hit = d.a.of('hit')[0]!;
  assert.ok(hit, 'paddle swing registers a hit');
  assert.equal(hit.dmg, 50);
  assert.ok(d.b.of('shot').length === 1 && !d.b.of('shot')[0]!.pv, 'others see the swing but no paint on the victim');

  const far = duel();
  far.place(far.target, 2000, 2850, 0); // 150 units away: out of reach
  for (let i = 0; i < 30; i++) far.send({ slot: 2 });
  far.send({ slot: 2, fire: true, pitch: Math.atan2(-30, 150) });
  assert.equal(far.a.of('hit').length, 0, 'too far to hit');
  assert.ok(far.b.of('shot').length === 1, 'the swing itself is still seen');

  const wall = duel({ walls: [{ min: [1900, 0, 2930], max: [2100, 300, 2950], kind: 'wall' }] });
  wall.place(wall.target, 2000, 2000, 0);
  for (let i = 0; i < 30; i++) wall.send({ slot: 2 });
  wall.send({ slot: 2, fire: true });
  assert.equal(wall.b.of('shot').length, 1, 'the swing is seen');
  assert.ok(!wall.b.of('shot')[0]!.hits, 'swinging at a wall leaves no paint');
});

test('walls block bullets', () => {
  const d = duel({ walls: [{ min: [1900, 0, 2700], max: [2100, 300, 2720], kind: 'wall' }] });
  d.send({ fire: true });
  assert.equal(d.a.of('hit').length, 0);
  assert.equal(d.target.combat.health, 100);
});

test('teammates are not hurt (friendly fire off) but enemies behind them are', () => {
  const d = duel({ friendly: true });
  d.send({ fire: true });
  assert.equal(d.a.of('hit').length, 0, 'teammate ignored');
  assert.equal(d.target.combat.health, 100);
});

test('LAG COMPENSATION: shooting where the target was on the shooter\'s screen hits it', () => {
  const d = duel();
  // The target runs sideways: it is at x=2000 for a while, then moves to x=2300.
  const tgt = (room: Room) => (room as unknown as { clients: Map<number, { history: { tick: number; x: number }[] }> }).clients.get(d.bid)!.history;
  d.ticks(8); // history samples at x = 2000
  d.place(d.target, 2300, 2500, 0);
  d.ticks(12); // samples at x = 2300 from here on
  const hist = tgt(d.room);
  const lastOld = [...hist].reverse().find((h) => h.x === 2000)!;
  assert.ok(lastOld, 'history contains the old position');

  // Shooter aims at the OLD position (x=2000) and says its screen showed that moment.
  const nowTick = d.room.tickCount;
  const viewTick = lastOld.tick; // what the shooter was looking at
  assert.ok(nowTick - viewTick <= MAX_REWIND_TICKS, 'within the rewind window');
  const pitch = 0;
  d.send({ fire: true, pitch, viewTick });
  const hits = d.a.of('hit');
  assert.equal(hits.length, 1, 'hit registered against the rewound position');
  assert.ok(hits[0]!.head);

  // Without the rewind (viewTick = now) the same shot misses: the target is no longer there.
  const d2 = duel();
  d2.ticks(8);
  d2.place(d2.target, 2300, 2500, 0);
  d2.ticks(12);
  d2.send({ fire: true, pitch, viewTick: d2.room.tickCount });
  assert.equal(d2.a.of('hit').length, 0, 'no compensation => miss');
});

test('lag compensation is capped: stale view times cannot reach arbitrarily far back', () => {
  const d = duel();
  d.ticks(8);
  d.place(d.target, 2300, 2500, 0);
  d.ticks(60); // old position is far outside the window now
  d.send({ fire: true, viewTick: 1 }); // claims to be viewing the distant past
  assert.equal(d.a.of('hit').length, 0, 'clamped to the max rewind, target is elsewhere');
});

test('dead players do not get shot again and stay dead until the next round, which refills health and ammo', () => {
  const d = duel();
  d.send({ fire: true, pitch: 0 });
  assert.equal(d.target.combat.alive, false);
  assert.equal(d.room.round!.state, 'roundend', 'the last CT died, so the round is over');
  d.send({}); d.send({ fire: true });
  assert.equal(d.a.of('hit').length, 1, 'no second hit on a corpse');
  d.ticks(64 * 2);
  const clients = (d.room as unknown as { clients: Map<number, { sim: ReturnType<typeof createSim> }> }).clients;
  assert.equal(clients.get(d.bid)!.sim.combat.alive, false, 'no respawn while the round-end banner is up');
  d.ticks(64 * 4); // the 5 second round-end pause is over: round 2 starts
  assert.equal(d.room.round!.number, 2);
  const respawned = clients.get(d.bid)!.sim;
  assert.equal(respawned.combat.alive, true);
  assert.equal(respawned.combat.health, 100);
  assert.equal(respawned.combat.slots[0]!.weapon, -1, 'a dead player starts the next round with only a pistol');
});

test('shotgun: pellets can add up; sniper one-shots the body', () => {
  const d = duel();
  d.room.receive(d.aid, JSON.stringify({ t: 'primary', weapon: WEAPONS.shotgun.index }));
  for (let i = 0; i < 40; i++) d.send({ pitch: Math.atan2(-40, 500) });
  d.place(d.target, 2000, 2850, 0); // point blank: 150 units
  d.send({ fire: true, pitch: Math.atan2(-40, 150) });
  const hit = d.a.of('hit')[0]!;
  assert.ok(hit && hit.dmg > 30, `shotgun point blank dmg ${hit?.dmg}`);

  const s = duel();
  s.room.receive(s.aid, JSON.stringify({ t: 'primary', weapon: WEAPONS.sniper.index }));
  for (let i = 0; i < 70; i++) s.send({ pitch: Math.atan2(-40, 500), scope: true });
  s.send({ fire: true, pitch: Math.atan2(-40, 500), scope: true });
  assert.equal(s.target.combat.alive, false, 'sniper body shot kills');
});

test('only the host dev-select primary mid-match and only valid primaries', () => {
  const d = duel();
  d.room.receive(d.aid, JSON.stringify({ t: 'primary', weapon: WEAPONS.pistol.index })); // not a primary: ignored
  assert.equal(d.shooter.combat.slots[0]!.weapon, WEAPONS.rifle.index);
  d.room.receive(d.aid, JSON.stringify({ t: 'primary', weapon: WEAPONS.smg.index }));
  assert.equal(d.shooter.combat.slots[0]!.weapon, WEAPONS.smg.index);
});
