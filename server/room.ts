import { World } from '../shared/collision';
import { TICK_RATE } from '../shared/constants';
import { createSim, currentWeapon, giveWeapon, packCombat, stepSim, type PlayerSim, type ShotEvent } from '../shared/combat';
import {
  DEFUSE_RANGE, KILL_REWARD, PICKUP_RANGE, PLANT_BONUS, PRICES, ROUND_END_SECONDS, USE_MAX_SPEED, WIN_BONUS,
  bombDamage, isBuyable, lossBonus,
} from '../shared/economy';
import { calloutAt, createMap } from '../shared/map';
import { DEFAULT_SETTINGS, halfTimeAfter, limitCmd, sanitizeSettings, type MatchSettings } from '../shared/match';
import { createPlayer, type UserCmd } from '../shared/movement';
import {
  MAX_PER_TEAM, MAX_PLAYERS, SNAPSHOT_EVERY_TICKS, packPlayer, parseClientMsg, unpackCmd,
  type BombPhase, type ClientMsg, type LobbyPlayer, type MatchMsg, type Phase, type RoundState, type ServerMsg, type Team, type WireCmd,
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
  /** The primary weapon carried between rounds (null = pistol only). Lost on death. */
  primary: WeaponId | null;
  money: number;
  /** Joined mid-match: sits out until the next round starts. */
  waiting: boolean;
  /** What the use key is currently doing, and how many ticks of it have been held. */
  action: 'plant' | 'defuse' | null;
  actionNeeded: number;
  useTicks: number;
  history: HistorySample[];
  lastSeq: number;
  tokens: number;
  tokenAt: number;
  rtt: number;
}

interface Bomb {
  phase: BombPhase;
  carrier: number; // client id while carried
  x: number; y: number; z: number;
  site: string;
  planter: number;
}

interface Round {
  state: RoundState;
  number: number;
  ticksLeft: number;
  liveTicks: number; // ticks since the round went live (buy window)
  bomb: Bomb | null;
  planted: boolean; // the bomb was planted at some point this round
  winner: Team | null;
  reason: string;
  matchOver: boolean;
  exploding: boolean; // suppress round-end checks while the blast resolves
}

// Command budget: a legit client sends 64 cmds/s. Allow short bursts (frame hitches), but not speed hacks.
const CMD_BURST = 24;
const CMD_REFILL_PER_SEC = TICK_RATE * 1.1;
/** Lag compensation never rewinds further than this (ticks). */
export const MAX_REWIND_TICKS = Math.round(0.3 * TICK_RATE);
const HISTORY_LENGTH = 40;
const MATCH_EVERY_TICKS = 4; // 16 match-state updates a second

const nameOfTeam = (t: Team) => (t === 'T' ? 'Terrorists' : 'Counter-Terrorists');

export class Room {
  phase: Phase = 'lobby';
  hostId = 0;
  tickCount = 0;
  settings: MatchSettings;
  /** Called whenever the host changes the settings (the server process saves them to disk). */
  onSettingsChanged: ((s: MatchSettings) => void) | null = null;
  /** Dev/testing only: lets a player pick a primary weapon for free. Off in real matches (use the buy menu). */
  devPrimarySelect = false;
  readonly map = createMap();
  readonly world = new World(this.map.boxes);
  readonly scores: Record<Team, number> = { T: 0, CT: 0 };
  private readonly lossStreak: Record<Team, number> = { T: 0, CT: 0 };
  private roundsPlayed = 0;
  private swapped = false;
  round: Round | null = null;
  private clients = new Map<number, Client>();
  private nextId = 1;

  constructor(private readonly now: () => number = () => performance.now(), settings: MatchSettings = DEFAULT_SETTINGS) {
    this.settings = { ...settings };
  }

  // ---- connection lifecycle ----

  connect(conn: Conn): number {
    const id = this.nextId++;
    this.clients.set(id, {
      id, conn, joined: false, name: '', team: 'T', sim: null, primary: null, money: 0, waiting: false,
      action: null, actionNeeded: 0, useTicks: 0, history: [],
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
      return;
    }
    if (this.phase === 'playing' && this.round) {
      const b = this.round.bomb;
      if (b && b.phase === 'carried' && b.carrier === id && c.sim) this.dropBomb(c);
      this.broadcastLobby();
      this.checkRoundEnd();
      this.broadcastMatch();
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
      case 'respawn': return; // no respawns: eliminated players wait for the next round
      case 'primary': return this.onPrimary(c, msg.weapon);
      case 'buy': return this.onBuy(c, msg.item);
      case 'settings': return this.onSettings(c, msg.settings);
      case 'cmds': return this.onCmds(c, msg.cmds);
    }
  }

  /** Called at TICK_RATE by the host loop. */
  tick(): void {
    this.tickCount++;
    if (this.phase !== 'playing' || !this.round) return;

    this.stepRound();
    if (this.phase !== 'playing' || !this.round) return; // the match may have just ended
    if (this.tickCount % MATCH_EVERY_TICKS === 0) this.broadcastMatch();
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
    if (this.phase === 'playing') {
      c.waiting = true; // joins at the next round
      c.money = this.settings.startMoney;
    }
    this.broadcastLobby();
    if (this.phase === 'playing') this.broadcastMatch();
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

  private onSettings(c: Client, raw: Record<string, unknown>): void {
    if (c.id !== this.hostId) return this.send(c.id, { t: 'notice', msg: 'Only the host can change the match settings.' });
    if (this.phase !== 'lobby') return this.send(c.id, { t: 'notice', msg: 'Settings are locked once the match starts.' });
    this.settings = sanitizeSettings(raw, this.settings);
    this.onSettingsChanged?.(this.settings);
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
    this.scores.T = this.scores.CT = 0;
    this.lossStreak.T = this.lossStreak.CT = 0;
    this.roundsPlayed = 0;
    this.swapped = false;
    this.round = null;
    for (const p of this.joined()) { p.money = this.settings.startMoney; p.primary = null; p.waiting = false; }
    this.broadcastLobby();
    this.startRound();
  }

  /** Dev only (off by default): free primary weapon. Real matches buy weapons instead. */
  private onPrimary(c: Client, weapon: number): void {
    if (!this.devPrimarySelect || this.phase !== 'playing' || !c.sim?.combat.alive) return;
    const def = WEAPON_LIST[weapon];
    if (!def || def.slot !== SLOT_PRIMARY) return;
    c.primary = def.id;
    giveWeapon(c.sim.combat, def.id);
  }

  // ---- buying ----

  /** Alive, inside your own spawn, and within the freeze time or the extra buy window. */
  canBuy(c: Client): boolean {
    const r = this.round;
    if (!r || !c.sim || !c.sim.combat.alive) return false;
    const windowOpen = r.state === 'freeze' || (r.state === 'live' && r.liveTicks <= this.settings.buyTime * TICK_RATE);
    if (!windowOpen) return false;
    const where = calloutAt(this.map, c.sim.move.x, c.sim.move.z);
    return where === (c.team === 'T' ? 'T Spawn' : 'CT Spawn');
  }

  private onBuy(c: Client, item: string): void {
    if (!this.round || !c.sim?.combat.alive) return;
    if (!isBuyable(item)) return this.send(c.id, { t: 'notice', msg: 'Unknown item.' });
    if (!this.canBuy(c)) return this.send(c.id, { t: 'notice', msg: 'You can only buy near your spawn during buy time.' });
    if (c.primary === item) return this.send(c.id, { t: 'notice', msg: 'You already have that.' });
    const price = PRICES[item];
    if (c.money < price) return this.send(c.id, { t: 'notice', msg: `Not enough money ($${price} needed).` });
    c.money -= price;
    c.primary = item;
    giveWeapon(c.sim.combat, item);
    this.send(c.id, this.matchMsgFor(c));
  }

  // ---- commands, bomb use, shooting ----

  private onCmds(c: Client, cmds: WireCmd[]): void {
    if (this.phase !== 'playing' || !c.sim || !this.round) return;
    const t = this.now();
    c.tokens = Math.min(CMD_BURST, c.tokens + ((t - c.tokenAt) / 1000) * CMD_REFILL_PER_SEC);
    c.tokenAt = t;
    for (const w of cmds) {
      if (w[0] <= c.lastSeq) continue; // stale / duplicate
      if (c.tokens < 1) break; // over budget: ignore the rest (client will be corrected)
      c.tokens -= 1;
      c.lastSeq = w[0];
      if (!c.sim.combat.alive) continue; // dead players do nothing, but their commands are still acknowledged
      const { seq, cmd: raw } = unpackCmd(w);
      const cmd = limitCmd(raw, this.round.state); // the client applies the same rule, so prediction agrees
      const ev = stepSim(c.sim, cmd, this.world, seq);
      this.updateUse(c, cmd);
      for (const shot of ev.shots) {
        this.resolveShot(c, shot, cmd.viewTick);
        if (!c.sim.combat.alive) break;
      }
    }
  }

  private siteAt(x: number, z: number): string {
    for (const s of this.map.sites) if (x >= s.minX && x <= s.maxX && z >= s.minZ && z <= s.maxZ) return s.name;
    return '';
  }

  /** Planting (T with the bomb, on a site) and defusing (CT next to the planted bomb) need the use key held, standing still. */
  private updateUse(c: Client, cmd: UserCmd): void {
    const r = this.round!;
    const m = c.sim!.move;
    const still = m.onGround && Math.hypot(m.vx, m.vz) <= USE_MAX_SPEED;
    let action: 'plant' | 'defuse' | null = null;
    let needed = 0;
    const b = r.bomb;
    if (cmd.use && still && c.sim!.combat.alive && b) {
      if (r.state === 'live' && c.team === 'T' && b.phase === 'carried' && b.carrier === c.id && this.siteAt(m.x, m.z)) {
        action = 'plant';
        needed = Math.round(this.settings.plantTime * TICK_RATE);
      } else if (r.state === 'planted' && c.team === 'CT' && b.phase === 'planted' && Math.hypot(m.x - b.x, m.z - b.z) <= DEFUSE_RANGE) {
        action = 'defuse';
        needed = Math.round(this.settings.defuseTime * TICK_RATE);
      }
    }
    if (action !== c.action) c.useTicks = 0; // starting, stopping or switching restarts the progress
    c.action = action;
    c.actionNeeded = needed;
    if (!action) return;
    c.useTicks++;
    if (c.useTicks < needed) return;
    c.useTicks = 0;
    c.action = null;
    if (action === 'plant') this.plantBomb(c);
    else this.endRound('CT', 'Bomb defused');
  }

  // ---- rounds ----

  private startRound(): void {
    this.round = this.round ?? null;
    const number = this.roundsPlayed + 1;
    if (this.settings.swapSides && this.settings.roundsToWin >= 2 && !this.swapped && this.roundsPlayed === halfTimeAfter(this.settings)) {
      this.swapTeams();
    }
    for (const c of this.joined()) {
      c.waiting = false;
      c.action = null;
      c.useTicks = 0;
      if (!c.sim || !c.sim.combat.alive) c.primary = null; // no weapon survives death
      this.spawn(c);
    }
    const carrier = this.joined().find((c) => c.team === 'T' && c.sim);
    const freeze = this.settings.freezeTime * TICK_RATE;
    this.round = {
      state: freeze > 0 ? 'freeze' : 'live',
      number,
      ticksLeft: freeze > 0 ? freeze : this.settings.roundTime * TICK_RATE,
      liveTicks: 0,
      bomb: carrier
        ? { phase: 'carried', carrier: carrier.id, x: carrier.sim!.move.x, y: 0, z: carrier.sim!.move.z, site: '', planter: 0 }
        : null,
      planted: false,
      winner: null,
      reason: '',
      matchOver: false,
      exploding: false,
    };
    this.broadcastMatch();
  }

  private swapTeams(): void {
    for (const c of this.joined()) {
      c.team = c.team === 'T' ? 'CT' : 'T';
      c.money = this.settings.startMoney;
      c.primary = null;
      c.sim = null; // everyone starts the second half with a fresh pistol
    }
    [this.scores.T, this.scores.CT] = [this.scores.CT, this.scores.T];
    [this.lossStreak.T, this.lossStreak.CT] = [this.lossStreak.CT, this.lossStreak.T];
    this.swapped = true;
    for (const c of this.joined()) this.send(c.id, { t: 'notice', msg: 'Half time: the teams have switched sides.' });
    this.broadcastLobby();
  }

  private stepRound(): void {
    const r = this.round!;
    switch (r.state) {
      case 'freeze':
        if (--r.ticksLeft <= 0) {
          r.state = 'live';
          r.ticksLeft = this.settings.roundTime * TICK_RATE;
          this.checkRoundEnd(); // e.g. a team emptied out during the freeze
          if (this.round === r && r.state === 'live') this.broadcastMatch();
        }
        break;
      case 'live':
        r.liveTicks++;
        this.updateCarriedBomb();
        if (this.round !== r || r.state !== 'live') return;
        if (--r.ticksLeft <= 0) this.endRound('CT', 'Time ran out');
        break;
      case 'planted':
        r.liveTicks++;
        if (--r.ticksLeft <= 0) this.explodeBomb();
        break;
      case 'roundend':
        if (--r.ticksLeft <= 0) this.afterRoundEnd();
        break;
    }
  }

  /** The carried bomb follows its carrier; a dropped bomb is picked up by any T who walks over it. */
  private updateCarriedBomb(): void {
    const b = this.round!.bomb;
    if (!b || b.phase === 'planted') return;
    if (b.phase === 'carried') {
      const carrier = this.clients.get(b.carrier);
      if (!carrier?.sim || !carrier.sim.combat.alive) return this.dropBomb(carrier ?? null);
      b.x = carrier.sim.move.x;
      b.z = carrier.sim.move.z;
      return;
    }
    for (const c of this.joined()) {
      if (c.team !== 'T' || !c.sim?.combat.alive) continue;
      const m = c.sim.move;
      if (Math.hypot(m.x - b.x, m.z - b.z) <= PICKUP_RANGE && Math.abs(m.y - b.y) < 40) {
        b.phase = 'carried';
        b.carrier = c.id;
        this.send(c.id, { t: 'notice', msg: 'You picked up the bomb.' });
        for (const o of this.joined()) if (o.team === 'T' && o !== c) this.send(o.id, { t: 'notice', msg: `${c.name} picked up the bomb.` });
        return;
      }
    }
  }

  private dropBomb(from: Client | null): void {
    const b = this.round?.bomb;
    if (!b || b.phase !== 'carried') return;
    if (from?.sim) { b.x = from.sim.move.x; b.y = from.sim.move.y; b.z = from.sim.move.z; }
    b.phase = 'dropped';
    b.carrier = 0;
    for (const c of this.joined()) if (c.team === 'T') this.send(c.id, { t: 'notice', msg: 'The bomb has been dropped.' });
  }

  private plantBomb(c: Client): void {
    const r = this.round!;
    const b = r.bomb!;
    const m = c.sim!.move;
    b.phase = 'planted';
    b.carrier = 0;
    b.x = m.x; b.y = m.y; b.z = m.z;
    b.site = this.siteAt(m.x, m.z);
    b.planter = c.id;
    r.state = 'planted';
    r.planted = true;
    r.ticksLeft = this.settings.bombTime * TICK_RATE;
    for (const o of this.joined()) this.send(o.id, { t: 'notice', msg: `The bomb has been planted at ${b.site}!` });
    this.broadcastMatch();
  }

  private explodeBomb(): void {
    const r = this.round!;
    const b = r.bomb!;
    r.exploding = true;
    for (const c of this.joined()) {
      if (!c.sim?.combat.alive) continue;
      const m = c.sim.move;
      const dmg = Math.round(bombDamage(Math.hypot(m.x - b.x, m.z - b.z, (m.y - b.y) * 0.5)));
      if (dmg <= 0) continue;
      c.sim.combat.health = Math.max(0, c.sim.combat.health - dmg);
      this.send(c.id, { t: 'hurt', dmg, fx: b.x, fz: b.z, by: b.planter });
      if (c.sim.combat.health === 0) this.onKilled(c, null, -1, false, b.planter);
    }
    r.exploding = false;
    this.endRound('T', 'Bomb exploded');
  }

  /** Round-ending rules: wipe-outs end the round at once; a planted bomb keeps it alive until it blows or is defused. */
  private checkRoundEnd(): void {
    const r = this.round;
    if (!r || r.exploding || (r.state !== 'live' && r.state !== 'planted')) return;
    const alive = (t: Team) => this.joined().filter((c) => c.team === t && c.sim?.combat.alive).length;
    const aliveT = alive('T'), aliveCT = alive('CT');
    if (aliveCT === 0) return this.endRound('T', 'Counter-Terrorists eliminated');
    if (aliveT === 0 && r.state === 'live') this.endRound('CT', 'Terrorists eliminated');
  }

  private endRound(winner: Team, reason: string): void {
    const r = this.round;
    if (!r || r.state === 'roundend') return;
    r.state = 'roundend';
    r.ticksLeft = ROUND_END_SECONDS * TICK_RATE;
    r.winner = winner;
    r.reason = reason;
    this.scores[winner]++;
    this.roundsPlayed++;
    const loser: Team = winner === 'T' ? 'CT' : 'T';
    this.lossStreak[winner] = Math.max(0, this.lossStreak[winner] - 1);
    this.lossStreak[loser]++;
    for (const c of this.joined()) {
      let gain = c.team === winner ? WIN_BONUS : lossBonus(this.lossStreak[loser]);
      if (c.team === 'T' && winner === 'CT' && r.planted) gain += PLANT_BONUS;
      c.money = Math.min(this.settings.maxMoney, c.money + gain);
      c.action = null;
      c.useTicks = 0;
    }
    r.matchOver = this.scores[winner] >= this.settings.roundsToWin;
    this.broadcastMatch();
  }

  private afterRoundEnd(): void {
    const r = this.round!;
    if (r.matchOver) {
      const w = r.winner!;
      const l: Team = w === 'T' ? 'CT' : 'T';
      this.endMatch(`${nameOfTeam(w)} win the match ${this.scores[w]}-${this.scores[l]}.`);
    } else {
      this.startRound();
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
    if (kill) this.onKilled(victim, shooter, shot.weapon, head, shooter.id);
  }

  /** Common death handling: lose the weapon, drop the bomb, pay the killer, announce, check the round. */
  private onKilled(victim: Client, killer: Client | null, weapon: number, head: boolean, killerId: number): void {
    const vc = victim.sim!.combat;
    vc.alive = false;
    vc.scoped = false;
    victim.primary = null;
    victim.action = null;
    victim.useTicks = 0;
    this.dropBomb(victim);
    if (killer && killer.team !== victim.team && weapon >= 0) {
      const id = WEAPON_LIST[weapon]!.id;
      killer.money = Math.min(this.settings.maxMoney, killer.money + KILL_REWARD[id]);
    }
    for (const c of this.joined()) {
      this.send(c.id, { t: 'kill', killer: killerId, victim: victim.id, weapon, head });
    }
    this.checkRoundEnd();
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
    this.round = null;
    for (const c of this.clients.values()) { c.sim = null; c.history = []; c.waiting = false; c.action = null; c.useTicks = 0; }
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
        settings: this.settings,
      });
    }
  }

  /** Round state for one player. Secrets are decided here: only T learns where a carried/dropped bomb is. */
  matchMsgFor(c: Client): MatchMsg {
    const r = this.round!;
    const b = r.bomb;
    let bomb: MatchMsg['bomb'] = null;
    if (b && b.phase === 'planted') bomb = { x: b.x, z: b.z, phase: 'planted' };
    else if (b && c.team === 'T') bomb = { x: b.x, z: b.z, phase: b.phase };
    const alive = (t: Team) => this.joined().filter((p) => p.team === t && p.sim?.combat.alive).length;
    return {
      t: 'match',
      round: r.number, state: r.state, ticksLeft: r.ticksLeft,
      tScore: this.scores.T, ctScore: this.scores.CT, aliveT: alive('T'), aliveCT: alive('CT'),
      money: c.money,
      canBuy: this.canBuy(c),
      action: c.action,
      progress: c.action && c.actionNeeded > 0 ? Math.min(1, c.useTicks / c.actionNeeded) : 0,
      carrying: !!b && b.phase === 'carried' && b.carrier === c.id,
      bomb,
      planted: b && b.phase === 'planted' ? b.site : '',
      winner: r.winner,
      reason: r.reason,
      waiting: c.waiting || !c.sim || !c.sim.combat.alive,
    };
  }

  private broadcastMatch(): void {
    if (!this.round) return;
    for (const c of this.joined()) this.send(c.id, this.matchMsgFor(c));
  }

  private send(id: number, msg: ServerMsg): void {
    this.clients.get(id)?.conn.send(JSON.stringify(msg));
  }
}
