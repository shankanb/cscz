import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, type Conn } from '../server/room';
import { TICK_DT } from '../shared/constants';
import { createSim, stepSim } from '../shared/combat';
import { DEFAULT_SETTINGS } from '../shared/match';
import { createPlayer, emptyCmd } from '../shared/movement';
import { MAX_PER_TEAM, packCmd, parseClientMsg, type ServerMsg, type Team } from '../shared/protocol';

class FakeConn implements Conn {
  msgs: ServerMsg[] = [];
  closed = false;
  send(data: string) { this.msgs.push(JSON.parse(data) as ServerMsg); }
  close() { this.closed = true; }
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined {
    return [...this.msgs].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined;
  }
}

function setup() {
  let clock = 0;
  const room = new Room(() => clock, { ...DEFAULT_SETTINGS, freezeTime: 0 }); // no freeze, so tests can move at once
  const advance = (ms: number) => { clock += ms; };
  const add = (name: string) => {
    const conn = new FakeConn();
    const id = room.connect(conn);
    room.receive(id, JSON.stringify({ t: 'join', name }));
    return { id, conn, send: (m: object) => room.receive(id, JSON.stringify(m)) };
  };
  return { room, add, advance };
}

test('first player is host and teams auto-balance', () => {
  const { room, add } = setup();
  const a = add('Ann'), b = add('Bob'), c = add('Cy');
  const lobby = a.conn.last('lobby')!;
  assert.equal(lobby.hostId, a.id);
  const teamOf = (id: number) => lobby.players.find((p) => p.id === id)!.team;
  assert.equal(a.conn.last('lobby')!.players.find((p) => p.id === b.id)!.team, 'CT');
  assert.equal(c.conn.last('lobby')!.players.find((p) => p.id === c.id)!.team, 'T');
  assert.equal(teamOf(a.id), 'T');
  assert.equal(room.phase, 'lobby');
});

test('start needs the host and at least one player per team', () => {
  const { room, add } = setup();
  const a = add('Ann');
  a.send({ t: 'start' });
  assert.equal(room.phase, 'lobby');
  assert.equal(a.conn.last('lobby')!.canStart, false);
  const b = add('Bob'); // auto-joins CT
  assert.equal(a.conn.last('lobby')!.canStart, true);
  b.send({ t: 'start' }); // not host
  assert.equal(room.phase, 'lobby');
  a.send({ t: 'start' });
  assert.equal(room.phase, 'playing');
});

test('team size is capped at 5 and teams lock during a match', () => {
  const { room, add } = setup();
  const players = Array.from({ length: 6 }, (_, i) => add(`P${i}`));
  const [first, ...others] = players;
  for (const p of players) p.send({ t: 'team', team: 'T' });
  const lobby = first!.conn.last('lobby')!;
  assert.equal(lobby.players.filter((p) => p.team === 'T').length, MAX_PER_TEAM);
  assert.ok(others.some((p) => p.conn.last('notice')));
  first!.send({ t: 'start' });
  assert.equal(room.phase, 'playing');
  const t0 = first!.conn.last('lobby')!.players.find((p) => p.id === first!.id)!.team;
  first!.send({ t: 'team', team: t0 === 'T' ? 'CT' : 'T' });
  assert.equal(first!.conn.last('lobby')!.players.find((p) => p.id === first!.id)!.team, t0, 'locked');
});

test('server is capped at 10 players', () => {
  const { add } = setup();
  for (let i = 0; i < 10; i++) add(`P${i}`);
  const extra = add('Late');
  assert.ok(extra.conn.closed);
});

test('host leaving promotes someone; a team emptying ends the match', () => {
  const { room, add } = setup();
  const a = add('Ann'), b = add('Bob');
  a.send({ t: 'start' });
  assert.equal(room.phase, 'playing');
  room.disconnect(a.id);
  assert.equal(room.phase, 'lobby', 'T team is empty so the match ends');
  assert.equal(b.conn.last('lobby')!.hostId, b.id);
  assert.ok(b.conn.last('notice'));
});

test('server simulation equals local prediction for the same commands', () => {
  const { room, add, advance } = setup();
  const a = add('Ann'), b = add('Bob');
  a.send({ t: 'start' });
  const sp = room.map.spawns.T[0]!;
  const ref = createSim(createPlayer(sp.x, 0, sp.z, sp.yaw), null); // a pistol-only start, like the server's
  const local = ref.move;
  const cmds = [];
  for (let i = 1; i <= 100; i++) {
    const cmd = { ...emptyCmd(local.yaw - i * 0.01), forward: 1, side: i % 40 < 20 ? 1 : -1, jump: i % 30 === 5, crouch: i % 50 > 40 };
    stepSim(ref, cmd, room.world, i);
    cmds.push(packCmd(i, cmd));
  }
  for (let i = 0; i < cmds.length; i += 10) {
    advance(10 * (1000 / 64)); // real-time pacing: 10 commands per 10 ticks
    a.send({ t: 'cmds', cmds: cmds.slice(i, i + 10) });
  }
  room.tick(); room.tick();
  const snap = b.conn.last('snap')!;
  const mine = snap.players.find((p) => p[0] === a.id)!;
  assert.equal(snap.tick, 2);
  assert.deepEqual([mine[1], mine[2], mine[3]], [local.x, local.y, local.z]);
  assert.equal(a.conn.last('snap')!.ack, 100);
});

test('command budget stops speed hacks (cannot move faster than 64 cmds/s)', () => {
  const { room, add, advance } = setup();
  const a = add('Ann');
  add('Bob');
  a.send({ t: 'start' });
  // 1000 commands arriving instantly: only the burst allowance is processed.
  for (let s = 0; s < 1000; s += 30) {
    a.send({ t: 'cmds', cmds: Array.from({ length: 30 }, (_, i) => packCmd(s + i + 1, { ...emptyCmd(), forward: 1 })) });
  }
  room.tick(); room.tick();
  assert.ok(a.conn.last('snap')!.ack <= 25, `ack ${a.conn.last('snap')!.ack}`);
  advance(1000); // a second later the budget has refilled by ~70
  const base = a.conn.last('snap')!.ack;
  a.send({ t: 'cmds', cmds: Array.from({ length: 30 }, (_, i) => packCmd(2000 + i, emptyCmd())) });
  room.tick(); room.tick();
  assert.ok(a.conn.last('snap')!.ack > base);
});

test('stale and duplicate commands are ignored', () => {
  const { room, add } = setup();
  const a = add('Ann');
  add('Bob');
  a.send({ t: 'start' });
  const fwd = (seq: number) => packCmd(seq, { ...emptyCmd(), forward: 1 });
  a.send({ t: 'cmds', cmds: [fwd(1), fwd(2), fwd(3)] });
  a.send({ t: 'cmds', cmds: [fwd(2), fwd(3)] });
  room.tick(); room.tick();
  assert.equal(a.conn.last('snap')!.ack, 3);
});

test('parseClientMsg rejects garbage and clamps values', () => {
  assert.equal(parseClientMsg('not json'), null);
  assert.equal(parseClientMsg('{"t":"nope"}'), null);
  assert.equal(parseClientMsg('{"t":"team","team":"X"}'), null);
  assert.equal(parseClientMsg(JSON.stringify({ t: 'cmds', cmds: [[1, 'a', 0, 0, 0, 0, 0, 0]] })), null);
  assert.equal(parseClientMsg(JSON.stringify({ t: 'cmds', cmds: [[1, 0, 0, 0, 0, 0]] })), null, 'old 6-field format');
  assert.equal(parseClientMsg(JSON.stringify({ t: 'cmds', cmds: [[1, 0, 0, 0, 0, 0, 7, 0]] })), null, 'bad weapon slot');
  assert.equal(parseClientMsg(JSON.stringify({ t: 'cmds', cmds: Array(33).fill([1, 0, 0, 0, 0, 0, 0, 0]) })), null);
  const ok = parseClientMsg(JSON.stringify({ t: 'cmds', cmds: [[5, 99, -99, 1, 9, 255, 2, 12.5]] }));
  assert.deepEqual(ok, { t: 'cmds', cmds: [[5, 1, -1, 1, Math.PI / 2, 127, 2, 12.5]] });
  assert.equal(parseClientMsg(JSON.stringify({ t: 'primary', weapon: 'x' })), null);
  const join = parseClientMsg(JSON.stringify({ t: 'join', name: '  \u0007Evil\u0000Name that is far too long  ' }));
  assert.ok(join && join.t === 'join' && join.name.length <= 16 && !/[\u0000-\u001f]/.test(join.name));
  assert.equal((parseClientMsg('{"t":"join"}') as { name: string }).name, 'Player');
});

test('tick constant sanity', () => {
  assert.ok(TICK_DT > 0);
  const t: Team = 'T';
  assert.equal(t, 'T');
});
