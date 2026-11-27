import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { startServer, type RunningServer } from '../server/index';
import { emptyCmd } from '../shared/movement';
import { packCmd, type ServerMsg } from '../shared/protocol';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dz-static-'));
fs.writeFileSync(path.join(dir, 'index.html'), '<h1>hi</h1>');
let server: RunningServer;
const sockets: WebSocket[] = [];

after(async () => {
  for (const s of sockets) s.terminate();
  await server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function client(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  sockets.push(ws);
  const msgs: ServerMsg[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(d.toString()) as ServerMsg));
  const opened = new Promise<void>((r) => ws.on('open', () => r()));
  const waitFor = async <T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true) => {
    for (let i = 0; i < 200; i++) {
      const m = msgs.find((x) => x.t === t && pred(x as Extract<ServerMsg, { t: T }>));
      if (m) return m as Extract<ServerMsg, { t: T }>;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout waiting for ${t}`);
  };
  return { ws, msgs, opened, waitFor, send: (m: object) => ws.send(JSON.stringify(m)) };
}

test('two real websocket clients: join, start, move, see each other', async () => {
  server = await startServer({ port: 0, host: '127.0.0.1', staticDir: dir });
  const a = client(server.port), b = client(server.port);
  await Promise.all([a.opened, b.opened]);
  a.send({ t: 'join', name: 'Ann' });
  b.send({ t: 'join', name: 'Bob' });
  const welcome = await a.waitFor('welcome');
  await a.waitFor('lobby', (l) => l.players.length === 2 && l.canStart);
  server.room.settings = { ...server.room.settings, freezeTime: 0 }; // no freeze, so the test can move at once
  a.send({ t: 'start' });
  await b.waitFor('lobby', (l) => l.phase === 'playing');

  // 20 commands: within the server's burst allowance (24) since they arrive all at once
  const cmds = Array.from({ length: 20 }, (_, i) => packCmd(i + 1, { ...emptyCmd(), forward: 1 }));
  a.send({ t: 'cmds', cmds });
  const snap = await b.waitFor('snap', (s) => s.players.length === 2 && s.players.some((p) => p[0] === welcome.id && p[6] !== 0));
  const mine = await a.waitFor('snap', (s) => s.ack === 20);
  assert.equal(mine.players.length, 2);
  assert.ok(snap.tick > 0);

  a.send({ t: 'ping', ts: 123, rtt: 5 });
  const pong = await a.waitFor('pong');
  assert.equal(pong.ts, 123);
});

test('a full round over real websockets: freeze, buy, plant, then defuse (and the bomb stays secret from CT)', async () => {
  const s = await startServer({ port: 0, host: '127.0.0.1', staticDir: dir });
  try {
    s.room.settings = { ...s.room.settings, freezeTime: 1, plantTime: 1, defuseTime: 2, bombTime: 20, buyTime: 5 };
    const a = client(s.port), b = client(s.port); // a = T (first joiner), b = CT
    await Promise.all([a.opened, b.opened]);
    a.send({ t: 'join', name: 'Terry' });
    b.send({ t: 'join', name: 'Cat' });
    await a.waitFor('lobby', (l) => l.players.length === 2 && l.canStart);
    a.send({ t: 'start' });

    const ma = await a.waitFor('match', (m) => m.state === 'freeze');
    const mb = await b.waitFor('match', (m) => m.state === 'freeze');
    assert.equal(ma.carrying, true, 'the T player carries the bomb');
    assert.ok(ma.bomb && ma.bomb.phase === 'carried');
    assert.equal(mb.bomb, null, 'the CT stream never contains the bomb position while it is carried');
    assert.equal(ma.money, 800);
    assert.equal(ma.canBuy, true);

    // buying: too poor first, then rich enough (through the server's own state)
    const clients = (s.room as unknown as { clients: Map<number, { id: number; money: number; primary: string | null; sim: { move: { x: number; y: number; z: number; vx: number; vz: number; onGround: boolean } } }> }).clients;
    const [ta, cb] = [...clients.values()];
    a.send({ t: 'buy', item: 'smg' });
    await a.waitFor('notice', (n) => /Not enough/.test(n.msg));
    ta!.money = 3000;
    a.send({ t: 'buy', item: 'smg' });
    await a.waitFor('match', (m) => m.money === 3000 - 1250);
    assert.equal(ta!.primary, 'smg');

    // the round goes live, T walks onto site A and plants
    await a.waitFor('match', (m) => m.state === 'live');
    let seq = 0;
    const hold = async (c: ReturnType<typeof client>, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        c.send({ t: 'cmds', cmds: [packCmd(++seq, { ...emptyCmd(), use: true })] });
        await new Promise((r) => setTimeout(r, 15.6));
      }
    };
    const place = (c: { sim: { move: { x: number; y: number; z: number; vx: number; vz: number; onGround: boolean } } }, x: number, z: number) => {
      Object.assign(c.sim.move, { x, y: 0, z, vx: 0, vz: 0, onGround: true });
    };
    place(ta!, 4300, 1000);
    await hold(a, 1500);
    const planted = await b.waitFor('match', (m) => m.state === 'planted');
    assert.equal(planted.planted, 'A');
    assert.ok(planted.bomb && planted.bomb.phase === 'planted', 'once planted, the CT may see it to defuse');

    // the CT stands at the bomb and defuses
    place(cb!, 4310, 1000);
    seq = 1000;
    await hold(b, 2600);
    const over = await a.waitFor('match', (m) => m.state === 'roundend');
    assert.equal(over.winner, 'CT');
    assert.equal(over.reason, 'Bomb defused');
    assert.equal(over.ctScore, 1);
  } finally {
    await s.close();
  }
});

test('garbage and oversized messages do not crash the server', async () => {
  const c = client(server.port);
  await c.opened;
  c.ws.send('}{ not json');
  c.ws.send(Buffer.from([1, 2, 3]));
  c.send({ t: 'cmds', cmds: 'nope' });
  c.send({ t: 'join', name: 'Still fine' });
  await c.waitFor('lobby', (l) => l.players.some((p) => p.name === 'Still fine'));
});

test('static files are served and path traversal is blocked', async () => {
  const base = `http://127.0.0.1:${server.port}`;
  const ok = await fetch(`${base}/`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /hi/);
  const trav = await fetch(`${base}/..%2f..%2fpackage.json`);
  assert.notEqual(trav.status, 200);
  const nul = await fetch(`${base}/%00`);
  assert.notEqual(nul.status, 200);
  const missing = await fetch(`${base}/nope.js`);
  assert.equal(missing.status, 404);
});
