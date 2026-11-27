import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, type Conn } from '../server/room';
import { createSim } from '../shared/combat';
import { BOMB_RADIUS, KILL_REWARD, LOSS_MAX, PLANT_BONUS, PRICES, WIN_BONUS, bombDamage, lossBonus } from '../shared/economy';
import { DEFAULT_SETTINGS, SETTING_LIMITS, sanitizeSettings, type MatchSettings } from '../shared/match';
import { emptyCmd, type UserCmd } from '../shared/movement';
import { packCmd, type MatchMsg, type ServerMsg, type Team } from '../shared/protocol';

class Pipe implements Conn {
  msgs: ServerMsg[] = [];
  send(d: string) { this.msgs.push(JSON.parse(d) as ServerMsg); }
  close() {}
  last<T extends ServerMsg['t']>(t: T) { return [...this.msgs].reverse().find((m) => m.t === t) as Extract<ServerMsg, { t: T }> | undefined; }
  all<T extends ServerMsg['t']>(t: T) { return this.msgs.filter((m) => m.t === t) as Extract<ServerMsg, { t: T }>[]; }
}

type Internals = {
  clients: Map<number, { id: number; team: Team; money: number; primary: string | null; sim: ReturnType<typeof createSim> | null; waiting: boolean }>;
  onKilled(victim: unknown, killer: unknown, weapon: number, head: boolean, killerId: number): void;
};

/** Two or more players on a room with a fake clock. Players alternate T, CT, T, CT... */
function game(over: Partial<MatchSettings> = {}, players = 2) {
  let clock = 0;
  const settings: MatchSettings = { ...DEFAULT_SETTINGS, freezeTime: 2, buyTime: 3, roundTime: 30, bombTime: 10, plantTime: 1, defuseTime: 2, ...over };
  const room = new Room(() => clock, settings);
  const inner = room as unknown as Internals;
  const pipes: Pipe[] = [];
  const ids: number[] = [];
  for (let i = 0; i < players; i++) {
    const p = new Pipe();
    const id = room.connect(p);
    room.receive(id, JSON.stringify({ t: 'join', name: `P${i + 1}` }));
    pipes.push(p); ids.push(id);
  }
  let seq = 0;
  const api = {
    room, inner, pipes, ids,
    start: () => room.receive(ids[0]!, JSON.stringify({ t: 'start' })),
    client: (i: number) => inner.clients.get(ids[i]!)!,
    sim: (i: number) => inner.clients.get(ids[i]!)!.sim!,
    state: () => room.round?.state,
    /** Advance n ticks; `cmdFor(i)` optionally supplies one command per tick for player i. */
    step(n: number, cmdFor?: (i: number) => Partial<UserCmd> | null) {
      for (let k = 0; k < n; k++) {
        clock += 1000 / 64;
        if (cmdFor) ids.forEach((id, i) => {
          const c = cmdFor(i);
          if (c) room.receive(id, JSON.stringify({ t: 'cmds', cmds: [packCmd(++seq, { ...emptyCmd(api.sim(i).move.yaw), ...c })] }));
        });
        room.tick();
      }
    },
    seconds: (s: number, cmdFor?: (i: number) => Partial<UserCmd> | null) => api.step(Math.round(s * 64), cmdFor),
    place(i: number, x: number, z: number) {
      const m = api.sim(i).move;
      m.x = x; m.z = z; m.y = 0; m.vx = m.vz = 0; m.onGround = true;
    },
    kill(i: number, killerIdx = -1) {
      const v = api.client(i);
      v.sim!.combat.health = 0;
      inner.onKilled(v, killerIdx >= 0 ? api.client(killerIdx) : null, 3 /* rifle */, false, killerIdx >= 0 ? ids[killerIdx]! : 0);
    },
    match: (i: number) => api.pipes[i]!.last('match') as MatchMsg,
    skipFreeze() { api.seconds(room.settings.freezeTime + 0.1); },
  };
  return api;
}
const siteA = { x: 4300, z: 1000 }; // inside A site
const T = 0, CT = 1; // player indexes in game()

test('settings are clamped, typed and cannot break the match', () => {
  const s = sanitizeSettings({ roundsToWin: 9999, roundTime: -5, plantTime: 'fast', bombTime: 33.4, startMoney: 20000, maxMoney: 500, friendlyFire: true, bogus: 1 }, DEFAULT_SETTINGS);
  assert.equal(s.roundsToWin, SETTING_LIMITS.roundsToWin[1]);
  assert.equal(s.roundTime, SETTING_LIMITS.roundTime[0]);
  assert.equal(s.plantTime, DEFAULT_SETTINGS.plantTime, 'wrong type ignored');
  assert.equal(s.bombTime, 33, 'snapped to whole seconds');
  assert.ok(s.maxMoney >= s.startMoney, 'the cap is never below the start money');
  assert.equal(s.friendlyFire, true);
  assert.ok(!('bogus' in s));
  assert.deepEqual(sanitizeSettings(null, DEFAULT_SETTINGS), DEFAULT_SETTINGS);
  assert.deepEqual(sanitizeSettings([1, 2], DEFAULT_SETTINGS), DEFAULT_SETTINGS);
});

test('economy numbers: loss bonus escalates to a cap, blast falls off with distance', () => {
  assert.equal(lossBonus(1), 1400);
  assert.equal(lossBonus(2), 1900);
  assert.equal(lossBonus(3), 2400);
  assert.equal(lossBonus(50), LOSS_MAX);
  assert.ok(bombDamage(0) >= 100 && bombDamage(BOMB_RADIUS * 0.7) >= 100, 'lethal in the inner area');
  assert.ok(bombDamage(BOMB_RADIUS * 0.9) < 100 && bombDamage(BOMB_RADIUS * 0.9) > 0);
  assert.equal(bombDamage(BOMB_RADIUS), 0);
});

test('host can change settings in the lobby only; everyone sees them; the server can save them', () => {
  const g = game({}, 2);
  let saved: MatchSettings | null = null;
  g.room.onSettingsChanged = (s) => { saved = s; };
  g.room.receive(g.ids[CT]!, JSON.stringify({ t: 'settings', settings: { roundsToWin: 3 } }));
  assert.equal(g.room.settings.roundsToWin, 8, 'a non-host cannot');
  assert.ok(g.pipes[CT]!.last('notice'));
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'settings', settings: { roundsToWin: 3, freezeTime: 1 } }));
  assert.equal(g.room.settings.roundsToWin, 3);
  assert.equal(g.pipes[CT]!.last('lobby')!.settings.roundsToWin, 3, 'everyone is told');
  assert.equal((saved as MatchSettings | null)?.freezeTime, 1, 'the save hook fired');
  g.start();
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'settings', settings: { roundsToWin: 20 } }));
  assert.equal(g.room.settings.roundsToWin, 3, 'locked once the match starts');
});

test('round loop: freeze (no moving, no firing) -> live -> timeout -> next round', () => {
  const g = game();
  g.start();
  assert.equal(g.state(), 'freeze');
  const x0 = g.sim(T).move.x, z0 = g.sim(T).move.z;
  g.seconds(1, () => ({ forward: 1, jump: true, fire: true }));
  assert.equal(g.sim(T).move.x, x0);
  assert.equal(g.sim(T).move.z, z0, 'frozen players cannot move');
  assert.equal(g.sim(T).combat.slots[1]!.mag, 13 + 7, 'and cannot shoot (pistol mag untouched)');
  g.seconds(1.2);
  assert.equal(g.state(), 'live');
  g.seconds(1, () => ({ forward: 1 }));
  assert.notEqual(g.sim(T).move.z, z0, 'free to move once live');
  g.seconds(31);
  assert.equal(g.state(), 'roundend');
  assert.equal(g.room.round!.winner, 'CT');
  assert.equal(g.room.round!.reason, 'Time ran out');
  assert.deepEqual([g.room.scores.T, g.room.scores.CT], [0, 1]);
  g.seconds(3.3); // the 5 second banner is over
  assert.equal(g.room.round!.number, 2, 'the next round starts after the banner');
  assert.equal(g.state(), 'freeze');
});

test('plant: T with the bomb must be on a site, standing still, holding use for the plant time', () => {
  const g = game();
  g.start(); g.skipFreeze();
  assert.equal(g.match(T).carrying, true, 'the T player carries the bomb');
  // not on a site: nothing happens
  g.place(T, 2100, 3900);
  g.seconds(1.5, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'live');
  // on the site but walking: progress never completes
  g.place(T, siteA.x, siteA.z);
  g.seconds(1.5, (i) => {
    if (i !== T) return null;
    g.sim(T).move.vx = 150; // keep the planter running (a wall would otherwise stop them)
    return { use: true, side: 1 };
  });
  assert.equal(g.state(), 'live', 'cannot plant while moving');
  // standing still on the site: half way, release, restart
  g.place(T, siteA.x, siteA.z);
  g.seconds(0.5, (i) => (i === T ? { use: true } : null));
  const half = g.match(T);
  assert.equal(half.action, 'plant');
  assert.ok(half.progress > 0.3 && half.progress < 0.7, `progress ${half.progress}`);
  g.seconds(0.1, (i) => (i === T ? { use: false } : null));
  assert.equal(g.match(T).progress, 0, 'releasing resets the progress');
  g.seconds(1.2, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  assert.equal(g.room.round!.bomb!.phase, 'planted');
  assert.ok(g.pipes[CT]!.all('notice').some((n) => /planted at A/.test(n.msg)), 'everyone is told the site');
  assert.equal(g.match(CT).planted, 'A');
});

test('CT cannot plant, T cannot defuse; a CT standing next to the bomb defuses it and wins', () => {
  const g = game();
  g.start(); g.skipFreeze();
  g.place(T, siteA.x, siteA.z);
  g.seconds(1.2, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  // T holding use next to their own bomb does nothing
  g.seconds(3, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  // CT too far away: nothing
  g.place(CT, siteA.x + 400, siteA.z);
  g.seconds(3, (i) => (i === CT ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  // CT next to it, interrupted once, then finishing
  g.place(CT, siteA.x + 30, siteA.z);
  g.seconds(1.5, (i) => (i === CT ? { use: true } : null));
  assert.equal(g.match(CT).action, 'defuse');
  g.seconds(0.2, (i) => (i === CT ? { use: false } : null));
  assert.equal(g.state(), 'planted', 'let go before finishing: not defused');
  g.seconds(2.3, (i) => (i === CT ? { use: true } : null));
  assert.equal(g.state(), 'roundend');
  assert.equal(g.room.round!.winner, 'CT');
  assert.equal(g.room.round!.reason, 'Bomb defused');
});

test('the bomb explodes at zero: T win, everyone near the blast is eliminated, far players survive', () => {
  const g = game({}, 4); // players: T, CT, T, CT
  g.start(); g.skipFreeze();
  g.place(T, siteA.x, siteA.z);
  g.seconds(1.2, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  g.place(1, siteA.x + 100, siteA.z); // CT right next to it
  g.place(2, 2100, 3900); // second T far away at spawn
  g.place(3, 2400, 3900); // second CT far away
  g.seconds(10.3);
  assert.equal(g.state(), 'roundend');
  assert.equal(g.room.round!.winner, 'T');
  assert.equal(g.room.round!.reason, 'Bomb exploded');
  assert.equal(g.sim(1).combat.alive, false, 'the CT at the bomb is gone');
  assert.equal(g.sim(T).combat.alive, false, 'and so is the planter');
  assert.equal(g.sim(2).combat.alive, true, 'far away is safe');
  assert.equal(g.sim(3).combat.alive, true);
});

test('the bomb position is secret: T always knows, CT only once it is planted', () => {
  const g = game();
  g.start(); g.skipFreeze();
  g.seconds(0.3);
  assert.ok(g.match(T).bomb, 'T is told where the carried bomb is');
  assert.equal(g.match(T).bomb!.phase, 'carried');
  assert.equal(g.match(CT).bomb, null, 'CT is not told');
  assert.ok(!JSON.stringify(g.pipes[CT]!.all('match')).includes('carried'), 'no leak anywhere in the CT stream');
  g.kill(T, CT); // carrier dies: the bomb drops, only T hears about it
  assert.equal(g.room.round!.bomb!.phase, 'dropped');
  assert.equal(g.match(CT).bomb, null, 'still hidden from CT while dropped');
  const g2 = game();
  g2.start(); g2.skipFreeze();
  g2.place(T, siteA.x, siteA.z);
  g2.seconds(1.2, (i) => (i === T ? { use: true } : null));
  assert.deepEqual([g2.match(CT).bomb!.phase, g2.match(CT).planted], ['planted', 'A'], 'once planted, everyone can see it to defuse');
});

test('dropped bomb: the carrier dies, another T picks it up by walking over it', () => {
  const g = game({}, 4);
  g.start(); g.skipFreeze();
  const b = g.room.round!.bomb!;
  assert.equal(b.carrier, g.ids[T], 'the first T carries it');
  g.place(T, 2600, 3000);
  g.kill(T, CT);
  assert.equal(g.room.round!.bomb!.phase, 'dropped');
  assert.ok(g.pipes[2]!.all('notice').some((n) => /dropped/.test(n.msg)), 'teammates are told');
  g.place(2, 2650, 3000); // the other T walks over it
  g.seconds(0.3);
  assert.equal(g.room.round!.bomb!.phase, 'carried');
  assert.equal(g.room.round!.bomb!.carrier, g.ids[2]);
  assert.equal(g.match(2).carrying, true);
});

test('win rules: wipe-outs end the round; a planted bomb keeps a T-less round alive; no CT left wins at once', () => {
  // all T dead before the plant: CT win
  let g = game({}, 4);
  g.start(); g.skipFreeze();
  g.kill(T, CT); assert.equal(g.state(), 'live', 'one T left');
  g.kill(2, CT);
  assert.equal(g.state(), 'roundend');
  assert.equal(g.room.round!.reason, 'Terrorists eliminated');
  assert.equal(g.room.round!.winner, 'CT');

  // bomb planted, then every T dies: the round goes on until the bomb is defused or explodes
  g = game({}, 4);
  g.start(); g.skipFreeze();
  g.place(T, siteA.x, siteA.z);
  g.seconds(1.2, (i) => (i === T ? { use: true } : null));
  assert.equal(g.state(), 'planted');
  g.kill(T, CT); g.kill(2, CT);
  assert.equal(g.state(), 'planted', 'no early win for CT while the bomb ticks');
  g.seconds(10.5);
  assert.equal(g.room.round!.winner, 'T', 'the bomb still goes off');

  // every CT dies: T win straight away, even with the bomb planted
  g = game({}, 4);
  g.start(); g.skipFreeze();
  g.kill(1, T); g.kill(3, T);
  assert.equal(g.state(), 'roundend');
  assert.equal(g.room.round!.winner, 'T');
  assert.equal(g.room.round!.reason, 'Counter-Terrorists eliminated');
});

test('money: kill rewards by weapon, win and loss bonuses, loss streaks, plant bonus, and the cap', () => {
  const g = game({}, 4);
  g.start();
  assert.equal(g.client(T).money, 800, 'start money');
  g.skipFreeze();
  g.kill(1, T); // T kills a CT with the rifle (weapon index 3)
  assert.equal(g.client(T).money, 800 + KILL_REWARD.rifle);
  g.kill(3, T);
  assert.equal(g.room.round!.winner, 'T');
  assert.equal(g.client(T).money, 800 + 2 * KILL_REWARD.rifle + WIN_BONUS, 'winners get the win bonus');
  assert.equal(g.client(1).money, 800 + 1400, 'first loss: 1400');
  // round 2: CT win by timeout, T had no plant => 1900 for the second loss in a row
  g.seconds(5.3); g.skipFreeze();
  g.seconds(31);
  assert.equal(g.room.round!.winner, 'CT');
  assert.equal(g.client(1).money, 800 + 1400 + WIN_BONUS, 'a win resets the streak one step');
  const afterRound2 = 800 + 2 * KILL_REWARD.rifle + WIN_BONUS + 1400;
  assert.equal(g.client(T).money, afterRound2, 'T lost for the first time: 1400');
  // round 3: T loses again => the loss bonus escalates to 1900
  g.seconds(5.3); g.skipFreeze();
  g.seconds(31);
  assert.equal(g.room.round!.winner, 'CT');
  assert.equal(g.client(T).money, afterRound2 + 1900, 'second consecutive loss pays more');
  // team kills pay nothing
  const before = g.client(T).money;
  g.seconds(5.3); g.skipFreeze();
  g.room.settings = { ...g.room.settings, friendlyFire: true };
  g.kill(2, T);
  assert.equal(g.client(T).money, before, 'killing a teammate earns no reward');
});

test('plant bonus goes to T even when they lose the round; money never exceeds the cap', () => {
  const g = game({ maxMoney: 2000 }, 2);
  g.start(); g.skipFreeze();
  g.place(T, siteA.x, siteA.z);
  g.seconds(1.2, (i) => (i === T ? { use: true } : null));
  g.place(CT, siteA.x + 20, siteA.z);
  g.seconds(2.5, (i) => (i === CT ? { use: true } : null));
  assert.equal(g.room.round!.winner, 'CT');
  assert.equal(g.client(T).money, Math.min(2000, 800 + 1400 + PLANT_BONUS), 'loss bonus + plant bonus, capped');
  assert.equal(g.client(CT).money, 2000, 'the winner is capped too');
});

test('buying: only near your spawn, in the buy window, with enough money; the weapon persists only if you live', () => {
  const g = game({ startMoney: 3000 }, 2);
  g.start();
  assert.equal(g.match(T).canBuy, true, 'buy time at the start');
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'buy', item: 'sniper' }));
  assert.equal(g.client(T).primary, null, 'too expensive ($4750)');
  assert.ok(g.pipes[T]!.last('notice')!.msg.includes('Not enough'));
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'buy', item: 'rifle' }));
  assert.equal(g.client(T).primary, 'rifle');
  assert.equal(g.client(T).money, 3000 - PRICES.rifle);
  assert.equal(g.sim(T).combat.slots[0]!.weapon, 3, 'the rifle is in the primary slot');
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'buy', item: 'rifle' }));
  assert.equal(g.client(T).money, 3000 - PRICES.rifle, 'not charged twice');
  g.room.receive(g.ids[T]!, JSON.stringify({ t: 'buy', item: 'bazooka' }));
  assert.equal(g.client(T).primary, 'rifle', 'unknown items are refused');
  // away from the spawn: refused
  g.place(CT, siteA.x, siteA.z);
  g.room.receive(g.ids[CT]!, JSON.stringify({ t: 'buy', item: 'shotgun' }));
  assert.equal(g.client(CT).primary, null, 'cannot buy outside your spawn');
  // after the buy window: refused
  g.place(CT, 2200, 600);
  g.skipFreeze();
  g.seconds(3.5);
  assert.equal(g.match(CT).canBuy, false);
  g.room.receive(g.ids[CT]!, JSON.stringify({ t: 'buy', item: 'shotgun' }));
  assert.equal(g.client(CT).primary, null, 'buy window closed');
  // survivor keeps the rifle into the next round, the dead player loses theirs
  g.kill(CT, T);
  assert.equal(g.room.round!.state, 'roundend');
  g.seconds(5.3);
  assert.equal(g.sim(T).combat.slots[0]!.weapon, 3, 'the survivor still has the rifle');
  g.skipFreeze();
  g.kill(T, CT);
  assert.equal(g.room.round!.state, 'roundend', 'the last T is gone');
  g.seconds(5.3);
  assert.equal(g.sim(T).combat.slots[0]!.weapon, -1, 'dying loses the weapon');
});

test('half time: teams swap sides, scores follow, money resets; the match ends at rounds-to-win', () => {
  const g = game({ roundsToWin: 3, freezeTime: 0, startMoney: 800 }, 2);
  g.start();
  const t0 = g.ids[T]!, ct0 = g.ids[CT]!;
  const teamOf = (id: number) => g.inner.clients.get(id)!.team;
  assert.deepEqual([teamOf(t0), teamOf(ct0)], ['T', 'CT']);
  g.kill(CT, T); // round 1: T wins
  g.seconds(5.2);
  g.kill(CT, T); // round 2: T wins
  assert.deepEqual([g.room.scores.T, g.room.scores.CT], [2, 0]);
  g.seconds(5.2);
  // two rounds played with roundsToWin 3 => half time
  assert.equal(g.room.round!.number, 3);
  assert.deepEqual([teamOf(t0), teamOf(ct0)], ['CT', 'T'], 'sides swapped');
  assert.deepEqual([g.room.scores.T, g.room.scores.CT], [0, 2], 'scores travel with the team');
  assert.equal(g.client(0).money, 800, 'money resets at half time');
  assert.ok(g.pipes[T]!.all('notice').some((n) => /switched sides/.test(n.msg)));
  // the original T players (now on the CT side, two wins) take the third round and the match
  g.kill(1, 0); // the original CT player (now T) is eliminated by the original T player
  g.seconds(5.2);
  assert.equal(g.room.phase, 'lobby', 'match over');
  const notes = g.pipes[T]!.all('notice').map((n) => n.msg);
  assert.ok(notes.some((m) => /Counter-Terrorists win the match 3-0/.test(m)), notes.join(' | '));
});

test('swapping sides can be turned off by the host', () => {
  const g = game({ roundsToWin: 3, freezeTime: 0, swapSides: false }, 2);
  g.start();
  g.kill(CT, T); g.seconds(5.2); g.kill(CT, T); g.seconds(5.2);
  assert.equal(g.inner.clients.get(g.ids[T]!)!.team, 'T', 'no swap');
  assert.equal(g.room.round!.number, 3);
});

test('late joiners wait for the next round; leaving mid-round ends it correctly', () => {
  const g = game({ freezeTime: 0 }, 2);
  g.start();
  const late = new Pipe();
  const lateId = g.room.connect(late);
  g.room.receive(lateId, JSON.stringify({ t: 'join', name: 'Late' }));
  const lc = g.inner.clients.get(lateId)!;
  assert.equal(lc.sim, null, 'not spawned into a running round');
  assert.equal(late.last('match')!.waiting, true);
  assert.equal(lc.money, 800);
  g.kill(CT, T);
  g.seconds(5.2);
  assert.ok(lc.sim, 'spawned when the next round starts');
  assert.equal(late.last('match')!.waiting, false);
  // a team losing all its players ends the whole match
  g.room.disconnect(g.ids[CT]!);
  g.room.disconnect(lateId);
  assert.equal(g.room.phase, 'lobby');
});
