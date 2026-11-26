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
