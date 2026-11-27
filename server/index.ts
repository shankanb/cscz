import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { TICK_RATE } from '../shared/constants';
import { DEFAULT_SETTINGS, sanitizeSettings, type MatchSettings } from '../shared/match';
import { Room } from './room';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.map': 'application/json',
};
const MAX_MSGS_PER_SEC = 400;

export interface RunningServer {
  port: number;
  room: Room;
  close(): Promise<void>;
}

function serveStatic(root: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  let urlPath: string;
  try {
    urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]!);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  if (urlPath.includes('\0')) {
    res.writeHead(400).end('Bad request');
    return;
  }
  const file = path.resolve(root, '.' + (urlPath.endsWith('/') ? urlPath + 'index.html' : urlPath));
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      const hint = fs.existsSync(path.join(root, 'index.html'))
        ? 'Not found'
        : 'Client not built. Run "npm run build" (or use "npm run host").';
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end(hint);
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' }).end(data);
  });
}

/** Load the host's last match settings (validated, so a hand-edited or corrupt file can't break a match). */
function loadSettings(file: string | undefined): MatchSettings {
  if (!file) return DEFAULT_SETTINGS;
  try {
    return sanitizeSettings(JSON.parse(fs.readFileSync(file, 'utf8')), DEFAULT_SETTINGS);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function startServer(opts: { port: number; host?: string; staticDir: string; settingsFile?: string }): Promise<RunningServer> {
  const root = path.resolve(opts.staticDir);
  const room = new Room(undefined, loadSettings(opts.settingsFile));
  if (opts.settingsFile) {
    const file = opts.settingsFile;
    room.onSettingsChanged = (s) => {
      try { fs.writeFileSync(file, JSON.stringify(s, null, 2)); } catch (e) { console.warn('Could not save match settings:', (e as Error).message); }
    };
  }
  const server = http.createServer((req, res) => serveStatic(root, req, res));
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (ws, req) => {
    req.socket.setNoDelay(true); // no Nagle: input latency matters
    const id = room.connect({
      send: (data) => { if (ws.readyState === ws.OPEN) ws.send(data); },
      close: () => ws.close(),
    });
    let windowStart = Date.now(), count = 0;
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const now = Date.now();
      if (now - windowStart >= 1000) { windowStart = now; count = 0; }
      if (++count > MAX_MSGS_PER_SEC) { ws.close(1008, 'rate limit'); return; }
      room.receive(id, data.toString());
    });
    ws.on('close', () => room.disconnect(id));
    ws.on('error', () => ws.terminate());
  });

  // Fixed-rate tick with catch-up so timer jitter does not slow the simulation clock.
  const tickMs = 1000 / TICK_RATE;
  let next = performance.now();
  let timer: NodeJS.Timeout;
  const loop = () => {
    const t = performance.now();
    let guard = 0;
    while (next <= t && guard++ < 8) { room.tick(); next += tickMs; }
    if (guard >= 8) next = t + tickMs;
    timer = setTimeout(loop, Math.max(1, next - performance.now()));
  };
  loop();

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '0.0.0.0', () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        port, room,
        close: () => new Promise<void>((done) => {
          clearTimeout(timer);
          for (const c of wss.clients) c.terminate();
          wss.close(() => server.close(() => done()));
        }),
      });
    });
  });
}

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  }
  return out;
}

// Run directly: `npm run server` / `npm run host`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  const staticDir = fileURLToPath(new URL('../dist/client', import.meta.url));
  const settingsFile = fileURLToPath(new URL('../match-settings.json', import.meta.url));
  startServer({ port, staticDir, settingsFile }).then((s) => {
    console.log(`Defuse Zero server running (${TICK_RATE} Hz).`);
    console.log(`  This PC:    http://localhost:${s.port}`);
    for (const ip of lanAddresses()) console.log(`  LAN:        http://${ip}:${s.port}   <- share this with other players`);
    console.log('If others cannot connect, allow Node.js through Windows Firewall (private networks).');
  }).catch((e) => {
    console.error(`Could not start server on port ${port}:`, e.message);
    process.exit(1);
  });
}
