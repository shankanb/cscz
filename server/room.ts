import { World } from '../shared/collision';
import { TICK_RATE } from '../shared/constants';
import { createSim, currentWeapon, giveWeapon, packCombat, stepSim, type PlayerSim, type ShotEvent } from '../shared/combat';
import { createMap } from '../shared/map';
import { createPlayer } from '../shared/movement';
import {
  MAX_PER_TEAM, MAX_PLAYERS, SNAPSHOT_EVERY_TICKS, packPlayer, parseClientMsg, unpackCmd,
  type ClientMsg, type LobbyPlayer, type Phase, type ServerMsg, type Team, type WireCmd,
} from '../shared/protocol';
import { rayPlayer, rayWorldHit, type HitGroup } from '../shared/raycast';
import { SLOT_PRIMARY, WEAPON_LIST, damageFor, type WeaponId } from '../shared/weapons';

/** Transport-agnostic connection so the room can be unit-tested without sockets. */
export interface Conn {
  send(data: string): void;
  close(): void;
}

interface HistorySample { tick: number; x: number; y: number; z: number; crouched: boolean }

interface Client {
  id: number;
  conn: Conn;
  joined: boolean;
  name: string;
  team: Team;
  sim: PlayerSim | null;
  primary: WeaponId;
  respawnAt: number;
  history: HistorySample[];
  lastSeq: number;
  tokens: number;
  tokenAt: number;
  rtt: number;
}

export interface RoomSettings {
  friendlyFire: boolean;
  /** Dev convenience until the buy menu exists: allow picking a primary weapon any time. */
  devPrimarySelect: boolean;
}

// Command budget: a legit client sends 64 cmds/s. Allow short bursts (frame hitches), but not speed hacks.
const CMD_BURST = 24;
const CMD_REFILL_PER_SEC = TICK_RATE * 1.1;
/** Lag compensation never rewinds further than this (ticks). */
export const MAX_REWIND_TICKS = Math.round(0.3 * TICK_RATE);
const HISTORY_LENGTH = 40;
const RESPAWN_TICKS = 3 * TICK_RATE;

export class Room {
  phase: Phase = 'lobby';
  hostId = 0;
  tickCount = 0;
  settings: RoomSettings = { friendlyFire: false, devPrimarySelect: true };
  readonly map = createMap();
  readonly world = new World(this.map.boxes);
  private clients = new Map<number, Client>();
  private nextId = 1;

  constructor(private readonly now: () => number = () => performance.now()) {}

  // ---- connection lifecycle ----

  connect(conn: Conn): number {
    const id = this.nextId++;
    this.clients.set(id, {
      id, conn, joined: false, name: '', team: 'T', sim: null, primary: 'rifle', respawnAt: 0, history: [],
      lastSeq: 0, tokens: CMD_BURST, tokenAt: this.now(), rtt: 0,
    });
    this.send(id, { t: 'welcome', id, tickRate: TICK_RATE, map: this.map.name });
    return id;
  }

  disconnect(id: number): void {
    const c = this.clients.get(id);
    if (!c) return;
    this.clients.delete(id);
    if (!c.joined) return;
    if (this.hostId === id) this.hostId = this.joined()[0]?.id ?? 0;
    if (this.phase === 'playing' && (this.teamCount('T') === 0 || this.teamCount('CT') === 0)) {
      this.endMatch('A team has no players left - match ended.');
    } else {
      this.broadcastLobby();
    }
  }

  receive(id: number, raw: string): void {
    const c = this.clients.get(id);
    if (!c) return;
    const msg = parseClientMsg(raw);
    if (!msg) return;
    if (msg.t === 'ping') return this.onPing(c, msg);
    if (msg.t === 'join') return this.onJoin(c, msg);
    if (!c.joined) return;
    switch (msg.t) {
      case 'team': return this.onTeam(c, msg.team);
      case 'start': return this.onStart(c);
      case 'respawn': return this.onRespawn(c);
      case 'primary': return this.onPrimary(c, msg.weapon);
      case 'cmds': return this.onCmds(c, msg.cmds);
    }
  }

  /** Called at TICK_RATE by the host loop. */
  tick(): void {
    this.tickCount++;
    if (this.phase !== 'playing') return;

    for (const c of this.joined()) {
      if (c.sim && !c.sim.combat.alive && this.tickCount >= c.respawnAt) this.spawn(c);
    }

    if (this.tickCount % SNAPSHOT_EVERY_TICKS !== 0) return;
    const live = this.joined().filter((c) => c.sim);
    // Record what every client is about to be shown: lag compensation rewinds to exactly these samples.
    for (const c of live) {
      const m = c.sim!.move;
      c.history.push({ tick: this.tickCount, x: m.x, y: m.y, z: m.z, crouched: m.crouched });
      if (c.history.length > HISTORY_LENGTH) c.history.shift();
    }
    const players = live.map((c) => packPlayer(c.id, c.sim!.move, c.sim!.combat.alive, currentWeapon(c.sim!.combat).index));
    for (const c of live) {
      this.send(c.id, { t: 'snap', tick: this.tickCount, ack: c.lastSeq, players, self: packCombat(c.sim!.combat) });
    }
  }

  // ---- message handlers ----

  private onPing(c: Client, m: Extract<ClientMsg, { t: 'ping' }>): void {
    c.rtt = m.rtt;
    this.send(c.id, { t: 'pong', ts: m.ts });
  }

  private onJoin(c: Client, m: Extract<ClientMsg, { t: 'join' }>): void {
    if (c.joined) return;
    if (this.joined().length >= MAX_PLAYERS) {
      this.send(c.id, { t: 'notice', msg: `Server full (${MAX_PLAYERS} players).` });
      c.conn.close();
      this.clients.delete(c.id);
      return;
    }
    c.name = m.name;
    c.team = this.teamCount('T') <= this.teamCount('CT') ? 'T' : 'CT';
    c.joined = true;
    if (!this.hostId) this.hostId = c.id;
    if (this.phase === 'playing') this.spawn(c);
    this.broadcastLobby();
  }

  private onTeam(c: Client, team: Team): void {
    if (this.phase === 'playing') return this.send(c.id, { t: 'notice', msg: 'Teams are locked during a match.' });
    if (c.team === team) return;
    if (this.teamCount(team) >= MAX_PER_TEAM) {
      return this.send(c.id, { t: 'notice', msg: `Team is full (${MAX_PER_TEAM} max).` });
    }
    c.team = team;
    this.broadcastLobby();
  }

  startStatus(): { ok: boolean; reason: string } {
    if (this.phase !== 'lobby') return { ok: false, reason: 'Match already running.' };
    if (this.teamCount('T') < 1 || this.teamCount('CT') < 1) {
      return { ok: false, reason: 'Need at least one player on each team.' };
    }
    return { ok: true, reason: '' };
  }

  private onStart(c: Client): void {
    if (c.id !== this.hostId) return this.send(c.id, { t: 'notice', msg: 'Only the host can start the match.' });
    const s = this.startStatus();
    if (!s.ok) return this.send(c.id, { t: 'notice', msg: s.reason });
    this.phase = 'playing';
    for (const p of this.joined()) this.spawn(p);
    this.broadcastLobby();
  }

  /** Dead players may respawn immediately (the timer would do it anyway). */
  private onRespawn(c: Client): void {
    if (this.phase === 'playing' && c.sim && !c.sim.combat.alive) this.spawn(c);
  }

  private onPrimary(c: Client, weapon: number): void {
    if (!this.settings.devPrimarySelect || this.phase !== 'playing' || !c.sim?.combat.alive) return;
    const def = WEAPON_LIST[weapon];
    if (!def || def.slot !== SLOT_PRIMARY) return;
    c.primary = def.id;
    giveWeapon(c.sim.combat, def.id);
  }

  private onCmds(c: Client, cmds: WireCmd[]): void {
    if (this.phase !== 'playing' || !c.sim) return;
    const t = this.now();
    c.tokens = Math.min(CMD_BURST, c.tokens + ((t - c.tokenAt) / 1000) * CMD_REFILL_PER_SEC);
    c.tokenAt = t;
    for (const w of cmds) {
      if (w[0] <= c.lastSeq) continue; // stale / duplicate
      if (c.tokens < 1) break; // over budget: ignore the rest (client will be corrected)
      c.tokens -= 1;
      c.lastSeq = w[0];
      if (!c.sim.combat.alive) continue; // dead players do nothing, but their commands are still acknowledged
      const { seq, cmd } = unpackCmd(w);
      const ev = stepSim(c.sim, cmd, this.world, seq);
      for (const shot of ev.shots) {
        this.resolveShot(c, shot, cmd.viewTick);
        if (!c.sim.combat.alive) break;
      }
    }
  }

  // ---- combat ----

  /** Where `c` was at server tick `tickF`, as the snapshots told shooters (linear interpolation). */
  private rewind(c: Client, tickF: number): { x: number; y: number; z: number; crouched: boolean } {
    const h = c.history;
    const cur = c.sim!.move;
    if (h.length === 0) return { x: cur.x, y: cur.y, z: cur.z, crouched: cur.crouched };
    const first = h[0]!, last = h[h.length - 1]!;
    if (tickF >= last.tick) return last;
    if (tickF <= first.tick) return first;
    for (let i = 0; i < h.length - 1; i++) {
      const a = h[i]!, b = h[i + 1]!;
      if (tickF >= a.tick && tickF <= b.tick) {
        const k = b.tick === a.tick ? 0 : (tickF - a.tick) / (b.tick - a.tick);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, crouched: a.crouched };
      }
    }
    return last;
  }

  private resolveShot(shooter: Client, shot: ShotEvent, viewTick: number): void {
    const w = WEAPON_LIST[shot.weapon]!;
    const when = viewTick > 0 ? Math.min(this.tickCount, Math.max(this.tickCount - MAX_REWIND_TICKS, viewTick)) : this.tickCount;

    const targets = this.joined()
      .filter((c) => c !== shooter && c.sim?.combat.alive && (this.settings.friendlyFire || c.team !== shooter.team))
      .map((c) => ({ c, pos: this.rewind(c, when) }));

    // total damage per victim over all pellets (shotgun)
    const dealt = new Map<Client, { dmg: number; head: boolean }>();
    const worldHits: number[] = []; // paint splats on walls: x,y,z,nx,ny,nz
    const playerHits: number[] = []; // paint splats on players: id,dx,dy,dz
    const r1 = (v: number) => Math.round(v * 10) / 10;
    for (const dir of shot.dirs) {
      const wallHit = rayWorldHit(this.world, shot.origin, dir, w.range);
      let best = wallHit ? wallHit.t : w.range;
      let victim: Client | null = null;
      let victimPos: { x: number; y: number; z: number } | null = null;
      let group: HitGroup = 'body';
      for (const { c, pos } of targets) {
        const hit = rayPlayer(shot.origin, dir, pos.x, pos.y, pos.z, pos.crouched, best);
        if (hit && hit.t < best) { best = hit.t; victim = c; victimPos = pos; group = hit.group; }
      }
      if (victim && victimPos) {
        const prev = dealt.get(victim) ?? { dmg: 0, head: false };
        prev.dmg += damageFor(w, best, group);
        prev.head ||= group === 'head';
        dealt.set(victim, prev);
        if (w.magSize > 0 && playerHits.length < 4 * 4) { // paintballs splat; the paddle does not
          playerHits.push(victim.id, r1(shot.origin.x + dir.x * best - victimPos.x),
            r1(shot.origin.y + dir.y * best - victimPos.y), r1(shot.origin.z + dir.z * best - victimPos.z));
        }
      } else if (wallHit && w.magSize > 0 && worldHits.length < 6 * 6) {
        worldHits.push(r1(shot.origin.x + dir.x * best), r1(shot.origin.y + dir.y * best), r1(shot.origin.z + dir.z * best),
          wallHit.nx, wallHit.ny, wallHit.nz);
      }
    }

    // others hear/see the shot and its paint (the shooter predicted it locally)
    const msg: ServerMsg = { t: 'shot', id: shooter.id, weapon: w.index };
    if (worldHits.length) msg.hits = worldHits;
    if (playerHits.length) msg.pv = playerHits;
    for (const c of this.joined()) if (c !== shooter) this.send(c.id, msg);

    for (const [victim, { dmg, head }] of dealt) this.applyDamage(shooter, victim, shot, dmg, head);
  }

  private applyDamage(shooter: Client, victim: Client, shot: ShotEvent, rawDamage: number, head: boolean): void {
    const vc = victim.sim!.combat;
    if (!vc.alive) return;
    const dmg = Math.max(1, Math.round(rawDamage));
    vc.health = Math.max(0, vc.health - dmg);
    const kill = vc.health === 0;
    this.send(shooter.id, { t: 'hit', victim: victim.id, dmg, head, kill });
    this.send(victim.id, { t: 'hurt', dmg, fx: shot.origin.x, fz: shot.origin.z, by: shooter.id });
    if (kill) {
      vc.alive = false;
      vc.scoped = false;
      victim.respawnAt = this.tickCount + RESPAWN_TICKS;
      for (const c of this.joined()) {
        this.send(c.id, { t: 'kill', killer: shooter.id, victim: victim.id, weapon: shot.weapon, head });
      }
    }
  }

  // ---- helpers ----

  private spawn(c: Client): void {
    const members = this.joined().filter((p) => p.team === c.team);
    const list = this.map.spawns[c.team];
    const sp = list[Math.max(0, members.indexOf(c)) % list.length]!;
    c.sim = createSim(createPlayer(sp.x, sp.y, sp.z, sp.yaw), c.primary);
    c.history = [];
  }

  private endMatch(reason: string): void {
    this.phase = 'lobby';
    for (const c of this.clients.values()) { c.sim = null; c.history = []; }
    for (const c of this.joined()) this.send(c.id, { t: 'notice', msg: reason });
    this.broadcastLobby();
  }

  private joined(): Client[] {
    return [...this.clients.values()].filter((c) => c.joined).sort((a, b) => a.id - b.id);
  }

  private teamCount(team: Team): number {
    return this.joined().filter((c) => c.team === team).length;
  }

  private broadcastLobby(): void {
    const players: LobbyPlayer[] = this.joined().map((c) => ({ id: c.id, name: c.name, team: c.team, ping: Math.round(c.rtt) }));
    const status = this.startStatus();
    for (const c of this.joined()) {
      this.send(c.id, {
        t: 'lobby', phase: this.phase, hostId: this.hostId, players,
        canStart: c.id === this.hostId && status.ok,
        startReason: c.id === this.hostId ? status.reason : '',
      });
    }
  }

  private send(id: number, msg: ServerMsg): void {
    this.clients.get(id)?.conn.send(JSON.stringify(msg));
  }
}
