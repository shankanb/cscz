import * as THREE from 'three';
import type { World } from '../shared/collision';
import { TICK_DT } from '../shared/constants';
import { createSim, currentWeapon, giveWeapon, inaccuracy, unpackCombat, viewBasis, type StepEvents } from '../shared/combat';
import { calloutAt, type MapDef } from '../shared/map';
import { MOVE } from '../shared/constants';
import { BUYABLE, DEFUSE_RANGE, PRICES } from '../shared/economy';
import { limitCmd } from '../shared/match';
import { createPlayer, eyeHeight, horizontalSpeed } from '../shared/movement';
import { MAX_CMDS_PER_MESSAGE, unpackPlayer, type LobbyPlayer, type MatchMsg, type ServerMsg, type Team, type WireCmd } from '../shared/protocol';
import { rayWorld, rayWorldHit } from '../shared/raycast';
import { NUM_SLOTS, PRIMARY_IDS, SLOT_PRIMARY, WEAPON_LIST } from '../shared/weapons';
import { CENTER, type Sfx, type Spatial, type Surface } from './audio';
import { BombView } from './bombview';
import { Footsteps } from './footsteps';
import type { Hud } from './hud';
import type { Input } from './input';
import type { Net } from './net';
import { paintColor, type Paint } from './paint';
import { Predictor } from './prediction';
import { selectTeammates, type MapState } from './minimap';
import { INTERP_DELAY, Remotes } from './remotes';
import type { ViewModel } from './viewmodel';

export interface GameDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  world: World;
  map: MapDef;
  input: Input;
  /** null => sandbox (purely local simulation, same code path minus the network). */
  net: Net | null;
  roster: Map<number, LobbyPlayer>;
  hud: Hud;
  sfx: Sfx;
  vm: ViewModel;
  paint: Paint;
  baseFov: number;
}

interface Tracer { line: THREE.Line; life: number }

const SURFACE: Record<string, Surface> = { floor: 'sand', step: 'stone', wall: 'stone', crate: 'wood', prop: 'stone' };
/** How far (units) each kind of sound carries. */
const RANGE = { step: 1300, jump: 1100, shot: 3800, death: 2200 };

/** One running match (multiplayer) or sandbox session. */
export class Game {
  private predictor: Predictor | null = null;
  private readonly remotes: Remotes;
  private acc = 0;
  private tick = 0;
  private eye = 64;
  private outgoing: WireCmd[] = [];
  private lastErr = 0;
  private lastSlot = 0;
  private fov: number;
  private tracers: Tracer[] = [];
  private primaryIdx = 1; // dev cycle position in PRIMARY_IDS (rifle)
  // server clock estimate: serverTime ~ performance.now()/1000 + srvOffset
  private srvOffset = 0;
  private haveClock = false;
  private wasAlive = true;
  private readonly localSteps = new Footsteps();
  private readonly remoteSteps = new Map<number, Footsteps>();
  // ---- round / bomb (multiplayer matches only) ----
  private match: MatchMsg | null = null;
  private matchAt = 0;
  private buyOpen = false;
  private lastBuyKey = '';
  private beepAcc = 0;
  private lastBombPos: { x: number; z: number } | null = null;
  private readonly bombView = new BombView();

  constructor(private readonly d: GameDeps) {
    this.remotes = new Remotes(d.scene);
    this.fov = d.baseFov;
    d.hud.reset();
    d.scene.add(this.bombView.root);
    if (!d.net) {
      const s = d.map.spawns.T[0]!;
      this.start(createSim(createPlayer(s.x, s.y, s.z, s.yaw)));
    }
  }

  get ready(): boolean {
    return this.predictor !== null;
  }

  private start(sim: ReturnType<typeof createSim>): void {
    this.predictor = new Predictor(this.d.world, sim);
    this.d.input.yaw = sim.move.yaw;
    this.d.input.pitch = 0;
    this.d.input.slot = sim.combat.current;
    this.d.input.scopeWanted = false;
    this.lastSlot = sim.combat.current;
  }

  /** Server clock in seconds (only meaningful once a snapshot arrived). */
  private serverNow(): number {
    return performance.now() / 1000 + this.srvOffset;
  }

  /** Handle a snapshot from the server. */
  onSnapshot(m: Extract<ServerMsg, { t: 'snap' }>): void {
    const serverTime = m.tick * TICK_DT;
    const off = serverTime - performance.now() / 1000;
    this.srvOffset = this.haveClock ? this.srvOffset + (off - this.srvOffset) * 0.1 : off;
    this.haveClock = true;

    const selfId = this.d.net?.id ?? 0;
    const combat = m.self ? unpackCombat(m.self) : null;
    for (const packed of m.players) {
      const { id, state, alive, weapon } = unpackPlayer(packed);
      if (id === selfId) {
        if (!combat) continue;
        if (!this.predictor) {
          this.start({ move: state, combat });
        } else {
          this.lastErr = this.predictor.reconcile(state, combat, m.ack);
        }
      } else {
        this.remotes.push(id, serverTime, state, alive, weapon);
      }
    }
  }

  /** Round state from the server: score, timer, money, prompts, the bomb, and the sounds that go with changes. */
  onMatch(m: MatchMsg): void {
    const { hud, sfx, camera, map, paint } = this.d;
    const prev = this.match;
    this.match = m;
    this.matchAt = performance.now();
    this.bomb = m.bomb ? { x: m.bomb.x, z: m.bomb.z } : null; // the map only shows this to T (see minimap.bombFor)
    if (m.bomb && m.bomb.phase !== 'carried') {
      this.lastBombPos = { x: m.bomb.x, z: m.bomb.z };
      this.bombView.show(m.bomb.x, m.bomb.z, m.bomb.phase === 'planted');
    } else {
      this.bombView.hide();
    }

    const p = camera.position;
    const onSiteToPlant = map.sites.some((s) => p.x >= s.minX && p.x <= s.maxX && p.z >= s.minZ && p.z <= s.maxZ);
    const nearBombToDefuse = !!m.bomb && m.bomb.phase === 'planted' && Math.hypot(p.x - m.bomb.x, p.z - m.bomb.z) <= DEFUSE_RANGE;
    hud.setMatch(m, this.myTeam(), { nearBombToDefuse, onSiteToPlant });
    if (!m.canBuy) this.buyOpen = false;

    if (!prev || prev.round !== m.round) {
      paint.clear(); // every round starts on clean walls
      if (prev) sfx.roundStart();
    }
    if (prev && prev.money > m.money) sfx.buy();
    if (prev && prev.state !== 'planted' && m.state === 'planted' && m.bomb) {
      sfx.planted(this.spatial(m.bomb.x, 6, m.bomb.z, 3500));
      this.beepAcc = 0;
    }
    if (prev && prev.state !== 'roundend' && m.state === 'roundend' && m.winner) {
      sfx.roundEnd(m.winner === this.myTeam());
      if (m.reason === 'Bomb defused') sfx.defused();
      if (m.reason === 'Bomb exploded' && this.lastBombPos) this.explosionEffects(this.lastBombPos);
    }
  }

  /** The blast: a boom you can hear across the map, a white flash, and paint thrown over the floor around it. */
  private explosionEffects(at: { x: number; z: number }): void {
    const { sfx, paint, hud } = this.d;
    sfx.explosion(this.spatial(at.x, 20, at.z, 4500));
    const cam = this.d.camera.position;
    if (Math.hypot(cam.x - at.x, cam.z - at.z) < 900) hud.flash();
    for (let i = 0; i < 30; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 520;
      const color = [0xff7a1a, 0xff3b30, 0xffc107, 0xe91e8c][i % 4]!;
      paint.addWorld({ x: at.x + Math.cos(a) * r, y: 0, z: at.z + Math.sin(a) * r }, { x: 0, y: 1, z: 0 }, color, 70 + Math.random() * 90);
    }
  }

  /** Combat events from the server. */
  onEvent(m: ServerMsg): void {
    const { hud, sfx, roster, net } = this.d;
    const name = (id: number) => roster.get(id)?.name ?? '?';
    switch (m.t) {
      case 'hit':
        hud.hitMarker(m.kill, m.head);
        sfx.hit(m.head, m.kill);
        if (this.predictor && currentWeapon(this.predictor.combat).magSize === 0) sfx.whack(); // paddle connected
        break;
      case 'hurt': {
        const attacker = roster.get(m.by);
        hud.hurt(attacker ? paintColor(attacker.team, m.by) : 0xff7a1a);
        sfx.hurt();
        break;
      }
      case 'kill': {
        const me = net?.id ?? -1;
        hud.killFeed(m.weapon < 0 ? 'Bomb' : name(m.killer), name(m.victim), m.weapon < 0 ? 'blast' : WEAPON_LIST[m.weapon]?.name ?? '?', m.head, m.killer === me || m.victim === me);
        if (m.victim === me) hud.setDeadText(m.killer === 0 || m.weapon < 0 ? 'Caught in the blast - wait for the next round' : `Splattered by ${name(m.killer)} - wait for the next round`);
        else {
          const pos = this.remotes.positionOf(m.victim);
          if (pos) sfx.death(this.spatial(pos.x, pos.y + 40, pos.z, RANGE.death));
        }
        break;
      }
      case 'shot': {
        if (m.weapon === 0) this.remotes.swing(m.id); // paddle
        else this.remotes.flash(m.id);
        const pos = this.remotes.positionOf(m.id);
        if (pos) sfx.shot(m.weapon, this.spatial(pos.x, pos.y + 60, pos.z, RANGE.shot));
        // paint from their shot: splats on walls and on players
        const shooter = roster.get(m.id);
        const color = paintColor(shooter?.team ?? 'T', m.id);
        const hits = m.hits ?? [];
        for (let i = 0; i + 5 < hits.length; i += 6) {
          const [x, y, z, nx, ny, nz] = [hits[i]!, hits[i + 1]!, hits[i + 2]!, hits[i + 3]!, hits[i + 4]!, hits[i + 5]!];
          this.d.paint.addWorld({ x, y, z }, { x: nx, y: ny, z: nz }, color, m.weapon === 4 ? 16 : 30);
          if (i === 0) sfx.impact(this.spatial(x, y, z, 1800));
        }
        const pv = m.pv ?? [];
        for (let i = 0; i + 3 < pv.length; i += 4) {
          if (pv[i] === (net?.id ?? -1)) continue; // your own body shows paint on the screen instead
          this.remotes.addSplat(pv[i]!, pv[i + 1]!, pv[i + 2]!, pv[i + 3]!, color);
        }
        break;
      }
      default:
        break;
    }
  }

  /** Advance the simulation by `dt` real seconds and position the camera / view model. */
  update(dt: number): void {
    const { input, net, camera, hud, vm, sfx } = this.d;
    const pr = this.predictor;
    if (!pr) return;
    const sim = pr.sim;
    const c = sim.combat;

    this.handleWeaponKeys();
    if (!currentWeapon(c).scope) input.scopeWanted = false;
    if (input.consume('KeyK') && !net) this.respawnLocal();

    this.acc += dt;
    while (this.acc >= TICK_DT) {
      const cmd = limitCmd(input.sample(), this.match?.state); // the same round-state rule the server applies
      cmd.viewTick = this.haveClock ? Math.round(((this.serverNow() - INTERP_DELAY) / TICK_DT) * 100) / 100 : 0;
      const { wire, events } = pr.localTick(cmd, net !== null);
      if (net) this.outgoing.push(wire);
      this.localEffects(events);
      this.localMovementSounds();
      this.acc -= TICK_DT;
      this.tick++;
    }
    if (net) {
      while (this.outgoing.length) net.send({ t: 'cmds', cmds: this.outgoing.splice(0, MAX_CMDS_PER_MESSAGE) });
    }

    pr.decay(dt);
    const pos = pr.renderPos(this.acc / TICK_DT);
    const w = currentWeapon(c);
    this.eye += ((c.alive ? eyeHeight(sim.move) : 14) - this.eye) * Math.min(1, dt * (c.alive ? 18 : 6));
    camera.position.set(pos.x, pos.y + this.eye, pos.z);
    camera.rotation.set(input.pitch + c.punchPitch, input.yaw + c.punchYaw, 0);

    // zoom
    const targetFov = c.scoped && w.scope ? w.scope.fov : this.d.baseFov;
    this.fov += (targetFov - this.fov) * Math.min(1, dt * 18);
    if (Math.abs(camera.fov - this.fov) > 0.01) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
    input.sensitivityScale = Math.tan((this.fov * Math.PI) / 360) / Math.tan((this.d.baseFov * Math.PI) / 360);

    // view model + HUD
    vm.setWeapon(w.index, this.myPaint());
    const reload01 = c.reload > 0 ? 1 - c.reload / w.reloadTicks : 1;
    const draw01 = c.draw > 0 && w.drawTicks > 0 ? 1 - c.draw / w.drawTicks : 1;
    vm.update(dt, horizontalSpeed(sim.move), sim.move.onGround, reload01, draw01, c.alive && !c.scoped);
    const gap = (inaccuracy(sim, w) * (window.innerHeight / 2)) / Math.tan((this.fov * Math.PI) / 360);
    hud.update(c, gap + 4);
    hud.setLocation(calloutAt(this.d.map, pos.x, pos.z));
    if (this.wasAlive && !c.alive) sfx.death();
    this.wasAlive = c.alive;

    this.updateTracers(dt);
    this.updateBomb(dt);
    if (net && this.haveClock) {
      this.remotes.update(this.serverNow() - INTERP_DELAY, this.d.roster, net.id, dt, (id, s) => this.remoteMovementSounds(id, s, dt));
      for (const id of [...this.remoteSteps.keys()]) if (!this.remotes.ids().includes(id)) this.remoteSteps.delete(id);
    }
  }

  /** Beeps and blinks that speed up as the bomb's timer runs down. */
  private updateBomb(dt: number): void {
    const m = this.match;
    const planted = !!m && m.state === 'planted' && !!m.bomb && m.bomb.phase === 'planted';
    let bps = 1;
    if (planted && m) {
      const left = Math.max(0, m.ticksLeft - ((performance.now() - this.matchAt) / 1000) * 64) / 64;
      const interval = Math.min(1, Math.max(0.1, left / 40));
      bps = 1 / interval;
      this.beepAcc += dt;
      if (this.beepAcc >= interval) {
        this.beepAcc = 0;
        this.d.sfx.bombBeep(this.spatial(m.bomb!.x, 6, m.bomb!.z, 3000), left < 10);
      }
    }
    this.bombView.update(dt, planted, bps);
  }

  /** Which side the local player is on (sandbox plays as T). */
  myTeam(): Team {
    const net = this.d.net;
    return net ? (this.d.roster.get(net.id)?.team ?? 'T') : 'T';
  }

  /** Where the bomb is, for the map. Fed by the bomb logic (milestone 4); the map only ever shows it to T. */
  bomb: { x: number; z: number } | null = null;

  /** What the map may show: you, your own teammates and (T only) the bomb. Enemies are never included. */
  mapState(): MapState | null {
    if (!this.predictor) return null;
    const team = this.myTeam();
    const p = this.d.camera.position;
    return {
      self: { x: p.x, z: p.z, yaw: this.d.input.yaw },
      team,
      teammates: selectTeammates(this.remotes.mapEntries(), this.d.roster, team, this.d.net?.id ?? -1),
      bomb: this.bomb,
    };
  }

  /** The colour of this player's paint (sandbox uses orange). */
  private myPaint(): number {
    const net = this.d.net;
    if (!net) return paintColor('T', 0);
    return paintColor(this.d.roster.get(net.id)?.team ?? 'T', net.id);
  }

  /** Listener-relative position of a sound: distance falloff, stereo pan and wall muffling. */
  private spatial(x: number, y: number, z: number, range: number): Spatial {
    const cam = this.d.camera.position;
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist >= range) return { gain: 0, pan: 0, muffle: false };
    const falloff = 1 - dist / range;
    const yaw = this.d.input.yaw;
    const flat = Math.hypot(dx, dz);
    const pan = flat < 1 ? 0 : (dx * Math.cos(yaw) - dz * Math.sin(yaw)) / flat;
    const dir = { x: dx / dist, y: dy / dist, z: dz / dist };
    const muffle = dist > 40 && rayWorld(this.d.world, { x: cam.x, y: cam.y, z: cam.z }, dir, dist) < dist - 6;
    return { gain: falloff * falloff, pan, muffle };
  }

  private surfaceUnder(x: number, y: number, z: number): Surface {
    return SURFACE[this.d.world.surfaceAt(x, y, z, MOVE.halfWidth) ?? 'floor'] ?? 'sand';
  }

  private localMovementSounds(): void {
    const sim = this.predictor!.sim;
    if (!sim.combat.alive) return;
    const p = sim.move;
    const ev = this.localSteps.update(
      { onGround: p.onGround, speed: horizontalSpeed(p), vy: p.vy, runSpeed: MOVE.maxSpeed * currentWeapon(sim.combat).speed },
      TICK_DT,
    );
    const sfx = this.d.sfx;
    if (ev.step) sfx.footstep(this.surfaceUnder(p.x, p.y, p.z), { ...CENTER, gain: 0.55 });
    if (ev.jump) sfx.jump({ ...CENTER, gain: 0.7 });
    if (ev.land > 0) sfx.land(ev.land, this.surfaceUnder(p.x, p.y, p.z), { ...CENTER, gain: 0.8 });
  }

  private remoteMovementSounds(id: number, s: { x: number; y: number; z: number; vx: number; vy: number; vz: number; onGround: boolean; weapon: number }, dt: number): void {
    let fs = this.remoteSteps.get(id);
    if (!fs) this.remoteSteps.set(id, (fs = new Footsteps()));
    const w = WEAPON_LIST[s.weapon] ?? WEAPON_LIST[0]!;
    const ev = fs.update({ onGround: s.onGround, speed: Math.hypot(s.vx, s.vz), vy: s.vy, runSpeed: MOVE.maxSpeed * w.speed }, dt);
    if (!ev.step && !ev.jump && ev.land === 0) return;
    const sfx = this.d.sfx;
    if (ev.step) sfx.footstep(this.surfaceUnder(s.x, s.y, s.z), this.spatial(s.x, s.y + 10, s.z, RANGE.step));
    if (ev.jump) sfx.jump(this.spatial(s.x, s.y + 30, s.z, RANGE.jump));
    if (ev.land > 0) sfx.land(ev.land, this.surfaceUnder(s.x, s.y, s.z), this.spatial(s.x, s.y + 10, s.z, RANGE.step));
  }

  /** B opens the buy menu (only when the server says you may buy); numbers buy while it is open. */
  private handleBuyKeys(): boolean {
    const { input, net, hud } = this.d;
    const m = this.match;
    if (net && m && input.consume('KeyB')) {
      if (this.buyOpen) this.buyOpen = false;
      else if (m.canBuy) this.buyOpen = true;
    }
    const c = this.predictor!.combat;
    const owned = c.slots[0]!.weapon >= 0 ? WEAPON_LIST[c.slots[0]!.weapon]!.id : null;
    const open = this.buyOpen && !!m?.canBuy;
    if (open && net) {
      BUYABLE.forEach((id, i) => {
        if (input.consume(`Digit${i + 1}`) && (m!.money >= PRICES[id])) {
          net.send({ t: 'buy', item: id });
          input.slot = SLOT_PRIMARY; // equip what you just bought
          input.scopeWanted = false;
        }
      });
    }
    const key = `${open}:${m?.money ?? 0}:${owned}`;
    if (key !== this.lastBuyKey) {
      this.lastBuyKey = key;
      hud.setBuyMenu(open, m?.money ?? 0, owned);
    }
    return open;
  }

  private handleWeaponKeys(): void {
    const { input } = this.d;
    if (this.handleBuyKeys()) return; // number keys belong to the buy menu while it is open
    const c = this.predictor!.combat;
    const owned = (i: number) => c.slots[i]!.weapon >= 0;
    const pick = (i: number) => {
      if (i === input.slot || !owned(i)) return;
      this.lastSlot = input.slot;
      input.slot = i;
      input.scopeWanted = false;
    };
    for (let i = 0; i < NUM_SLOTS; i++) if (input.consume(`Digit${i + 1}`)) pick(i);
    if (input.consume('KeyQ')) pick(this.lastSlot);
    const wheel = input.takeWheel();
    if (wheel !== 0) {
      for (let step = 1; step <= NUM_SLOTS; step++) {
        const i = (((input.slot + wheel * step) % NUM_SLOTS) + NUM_SLOTS) % NUM_SLOTS;
        if (owned(i)) { pick(i); break; }
      }
    }
    // Sandbox helper: G cycles the primary weapon for free. In real matches weapons are bought (B).
    if (!this.d.net && input.consume('KeyG')) {
      this.primaryIdx = (this.primaryIdx + 1) % PRIMARY_IDS.length;
      const id = PRIMARY_IDS[this.primaryIdx]!;
      giveWeapon(c, id);
      input.slot = SLOT_PRIMARY;
      input.scopeWanted = false;
    }
  }

  private localEffects(ev: StepEvents): void {
    const { vm, sfx, world } = this.d;
    const sim = this.predictor!.sim;
    for (const shot of ev.shots) {
      const w = currentWeapon(sim.combat);
      if (w.magSize > 0) vm.kick(w.id === 'sniper' || w.id === 'shotgun' ? 2 : 1);
      else vm.swing();
      sfx.shot(shot.weapon, CENTER);
      const { f, r } = viewBasis(sim.move.yaw, sim.move.pitch);
      const from = new THREE.Vector3(shot.origin.x + r.x * 7 + f.x * 18, shot.origin.y - 6, shot.origin.z + r.z * 7 + f.z * 18);
      const color = this.myPaint();
      let impacts = 0;
      for (const dir of shot.dirs) {
        const melee = w.magSize === 0;
        const reach = melee ? w.range : 6000;
        const hit = rayWorldHit(world, shot.origin, dir, reach);
        const dist = hit ? hit.t : reach;
        const end = new THREE.Vector3(shot.origin.x + dir.x * dist, shot.origin.y + dir.y * dist, shot.origin.z + dir.z * dist);
        if (!melee && impacts < 4) this.addTracer(from, end, color);
        if (hit) {
          // The splat shows even if the ball turns out to hit a player first; the server's paint events cover players.
          if (melee) {
            sfx.whack(); // the paddle slaps the wall (no paint)
          } else {
            this.d.paint.addWorld(end, { x: hit.nx, y: hit.ny, z: hit.nz }, color, w.id === 'shotgun' ? 16 : 30);
            if (impacts++ < 2) sfx.impact(this.spatial(end.x, end.y, end.z, 1800));
          }
        }
      }
    }
    if (ev.dryFire) sfx.dryFire();
    if (ev.reloadStarted) sfx.reload(currentWeapon(sim.combat).id, currentWeapon(sim.combat).reloadTicks * TICK_DT);
    if (ev.switched) sfx.draw();
  }

  /** A short streak of paint in flight. */
  private addTracer(a: THREE.Vector3, b: THREE.Vector3, color: number): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const tail = a.clone().add(dir.clone().multiplyScalar(Math.min(1, 160 / Math.max(1, len)))); // streak, not the whole path
    const geo = new THREE.BufferGeometry().setFromPoints([a, tail]);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    this.d.scene.add(line);
    this.tracers.push({ line, life: 0.07 });
  }

  private updateTracers(dt: number): void {
    for (const t of this.tracers) {
      t.life -= dt;
      (t.line.material as THREE.LineBasicMaterial).opacity = Math.max(0, t.life / 0.07);
    }
    this.tracers = this.tracers.filter((t) => {
      if (t.life > 0) return true;
      this.d.scene.remove(t.line);
      t.line.geometry.dispose();
      (t.line.material as THREE.Material).dispose();
      return false;
    });
  }

  private respawnLocal(): void {
    const s = this.d.map.spawns.T[0]!;
    this.start(createSim(createPlayer(s.x, s.y, s.z, s.yaw)));
  }

  debugText(): string {
    const pr = this.predictor;
    if (!pr) return 'waiting for server...';
    const p = pr.player, c = pr.combat;
    const w = currentWeapon(c);
    const net = this.d.net;
    const lines = [
      `speed ${horizontalSpeed(p).toFixed(0).padStart(3)} u/s   ${p.onGround ? 'ground' : 'air   '}${p.crouched ? '  crouched' : ''}`,
      `pos   ${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}   tick ${this.tick}`,
      `gun   ${w.name}  cooldown ${c.cooldown}  spray ${c.shots}  spread ${inaccuracy(pr.sim, w).toFixed(4)}  punch ${(c.punchPitch * 57.3).toFixed(2)}°`,
    ];
    lines.push(net
      ? `net   ping ${net.rtt.toFixed(0)} ms   unacked ${pr.pending.length}   correction ${this.lastErr.toFixed(2)}u   interp ${INTERP_DELAY * 1000}ms`
      : 'mode  sandbox (local simulation)');
    return lines.join('\n');
  }

  dispose(): void {
    this.remotes.clear();
    this.d.scene.remove(this.bombView.root);
    this.bombView.dispose();
    for (const t of this.tracers) {
      this.d.scene.remove(t.line);
      t.line.geometry.dispose();
      (t.line.material as THREE.Material).dispose();
    }
    this.tracers = [];
    this.d.camera.fov = this.d.baseFov;
    this.d.camera.updateProjectionMatrix();
    this.d.input.sensitivityScale = 1;
    this.d.hud.reset();
  }
}
