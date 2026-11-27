import { NUM_SLOTS, WEAPON_LIST, WEAPONS } from '../shared/weapons';
import type { CombatState } from '../shared/combat';
import { BUYABLE, PRICES } from '../shared/economy';
import type { MatchMsg, Team } from '../shared/protocol';
import { tintedSplatCanvas } from './textures';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** DOM overlay for health, ammo, weapon slots, kill feed, hit markers and the dynamic crosshair. */
export class Hud {
  private readonly hp = $('hp');
  private readonly ammo = $('ammo');
  private readonly slots = $('slots');
  private readonly feed = $('killfeed');
  private readonly marker = $('hitmarker');
  private readonly vignette = $('vignette');
  private readonly splats = $('splats');
  private readonly location = $('location');
  private lastLocation = '';
  private readonly matchbar = $('matchbar');
  private readonly timer = $('timer');
  private readonly roundinfo = $('roundinfo');
  private readonly alive = $('alive');
  private readonly money = $('money');
  private readonly prompt = $('prompt');
  private readonly progress = $('progress');
  private readonly banner = $('banner');
  private readonly buymenu = $('buymenu');
  private match: MatchMsg | null = null;
  private matchAt = 0;
  private readonly dead = $('deadmsg');
  private readonly scope = $('scope');
  private readonly crosshair = $('crosshair');
  private markerTimer = 0;
  private hurtTimer = 0;
  private lastSlotsKey = '';

  update(c: CombatState, gapPx: number): void {
    const w = WEAPON_LIST[c.slots[c.current]!.weapon]!;
    const s = c.slots[c.current]!;
    this.hp.textContent = `♥ ${c.health}`;
    this.hp.style.color = c.health > 50 ? '#fff' : c.health > 25 ? '#fc6' : '#f55';

    if (w.magSize === 0) {
      this.ammo.textContent = w.name;
    } else {
      const status = c.reload > 0 ? 'reloading...' : c.draw > 0 ? '' : '';
      this.ammo.textContent = `${w.name}   ${s.mag} / ${s.reserve} balls  ${status}`;
      this.ammo.style.color = s.mag === 0 ? '#f55' : s.mag <= w.magSize * 0.25 ? '#fc6' : '#fff';
    }

    // slot strip, only rebuilt when something changed
    const key = c.slots.map((x) => x.weapon).join(',') + ':' + c.current;
    if (key !== this.lastSlotsKey) {
      this.lastSlotsKey = key;
      this.slots.replaceChildren();
      for (let i = 0; i < NUM_SLOTS; i++) {
        const slot = c.slots[i]!;
        if (slot.weapon < 0) continue;
        const el = document.createElement('span');
        el.textContent = `${i + 1} ${WEAPON_LIST[slot.weapon]!.name}`;
        if (i === c.current) el.className = 'on';
        this.slots.append(el);
      }
    }

    this.dead.hidden = c.alive;
    this.tickTimer();
    this.scope.hidden = !c.scoped;
    this.crosshair.style.setProperty('--gap', `${Math.max(3, Math.min(90, gapPx))}px`);
    this.crosshair.style.opacity = c.scoped || !c.alive ? '0' : '1';
  }

  /** New round / match state from the server. */
  setMatch(m: MatchMsg, myTeam: Team, hint: { nearBombToDefuse: boolean; onSiteToPlant: boolean }): void {
    this.match = m;
    this.matchAt = performance.now();
    this.matchbar.hidden = false;
    this.money.hidden = false;
    $('score-t').textContent = String(m.tScore);
    $('score-ct').textContent = String(m.ctScore);
    this.alive.textContent = `T alive ${m.aliveT}  -  CT alive ${m.aliveCT}`;
    this.money.textContent = `$ ${m.money}`;

    const label: Record<string, string> = { freeze: 'Freeze time', live: 'Live', planted: 'Bomb planted', roundend: 'Round over' };
    this.roundinfo.textContent = `Round ${m.round} - ${label[m.state] ?? ''}`;

    // what the player can do right now
    let text = '';
    if (m.waiting) text = m.state === 'roundend' ? '' : 'Waiting for the next round...';
    else if (m.state === 'freeze') text = m.canBuy ? 'Buy time - press B' : 'Freeze time';
    else if (m.state === 'live' && m.canBuy) text = 'Buy time - press B';
    if (!m.waiting && m.state === 'live' && m.carrying) text = hint.onSiteToPlant ? 'Hold E to plant the bomb' : 'You have the bomb - take it to a site';
    if (!m.waiting && m.state === 'planted' && myTeam === 'CT' && hint.nearBombToDefuse) text = 'Hold E to defuse';
    if (!m.waiting && m.state === 'planted' && myTeam === 'T') text = `Defend the bomb at ${m.planted}`;
    if (!m.waiting && m.state === 'planted' && myTeam === 'CT' && !hint.nearBombToDefuse) text = `Bomb planted at ${m.planted}!`;
    this.prompt.textContent = text;

    this.progress.hidden = !m.action;
    (this.progress.firstElementChild as HTMLElement).style.width = `${Math.round(m.progress * 100)}%`;

    if (m.state === 'roundend' && m.winner) {
      this.banner.hidden = false;
      this.banner.className = m.winner === 'T' ? 't' : 'ct';
      this.banner.replaceChildren(
        document.createTextNode(m.winner === 'T' ? 'TERRORISTS WIN' : 'COUNTER-TERRORISTS WIN'),
        Object.assign(document.createElement('small'), { textContent: m.reason }),
      );
    } else {
      this.banner.hidden = true;
    }
  }

  /** Every frame: count the timer down smoothly between the server's updates. */
  tickTimer(): void {
    const m = this.match;
    if (!m) return;
    const elapsed = ((performance.now() - this.matchAt) / 1000) * 64;
    const ticks = m.state === 'roundend' ? 0 : Math.max(0, m.ticksLeft - elapsed);
    const s = Math.ceil(ticks / 64);
    this.timer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    this.timer.className = m.state === 'planted' ? 'bomb' : '';
  }

  /** Buy menu: names and prices come from shared code; the server decides whether a purchase is allowed. */
  setBuyMenu(open: boolean, money: number, owned: string | null): void {
    this.buymenu.hidden = !open;
    if (!open) return;
    this.buymenu.replaceChildren();
    const head = document.createElement('h4');
    head.append(Object.assign(document.createElement('span'), { textContent: 'BUY' }), Object.assign(document.createElement('span'), { textContent: `$ ${money}` }));
    this.buymenu.append(head);
    BUYABLE.forEach((id, i) => {
      const row = document.createElement('div');
      row.className = 'row' + (owned === id ? ' own' : money < PRICES[id] ? ' no' : '');
      row.append(
        Object.assign(document.createElement('span'), { textContent: `${i + 1}  ${WEAPONS[id].name}` }),
        Object.assign(document.createElement('span'), { textContent: owned === id ? 'owned' : `$${PRICES[id]}` }),
      );
      this.buymenu.append(row);
    });
    this.buymenu.append(Object.assign(document.createElement('div'), { className: 'hint', textContent: 'Press a number to buy  -  B to close' }));
  }

  /** A white flash (the bomb going off close to you). */
  flash(): void {
    const f = document.createElement('div');
    f.style.cssText = 'position:absolute;inset:0;background:#fff;opacity:.95;transition:opacity 1.2s ease-out;';
    this.splats.append(f);
    requestAnimationFrame(() => requestAnimationFrame(() => (f.style.opacity = '0')));
    window.setTimeout(() => f.remove(), 1400);
  }

  /** Where you are, by callout name; only touches the DOM when it changes. */
  setLocation(name: string): void {
    if (name === this.lastLocation) return;
    this.lastLocation = name;
    this.location.textContent = name;
  }

  hitMarker(kill: boolean, head: boolean): void {
    this.marker.className = kill ? 'kill' : head ? 'head' : '';
    this.marker.hidden = false;
    window.clearTimeout(this.markerTimer);
    this.markerTimer = window.setTimeout(() => (this.marker.hidden = true), kill ? 260 : 130);
  }

  /** Paint hit: a brief flash plus a splat in the shooter's colour that runs and fades on the screen. */
  hurt(paint: number): void {
    this.vignette.style.opacity = '1';
    window.clearTimeout(this.hurtTimer);
    this.hurtTimer = window.setTimeout(() => (this.vignette.style.opacity = '0'), 120);

    const c = tintedSplatCanvas(paint, Math.floor(Math.random() * 4), 256);
    const size = 200 + Math.random() * 240;
    c.className = 'screensplat';
    c.style.width = c.style.height = `${size}px`;
    c.style.left = `${8 + Math.random() * 70}%`;
    c.style.top = `${10 + Math.random() * 60}%`;
    c.style.transform = `translate(-50%,-50%) rotate(${Math.floor(Math.random() * 360)}deg)`;
    this.splats.append(c);
    while (this.splats.children.length > 8) this.splats.firstElementChild?.remove();
    requestAnimationFrame(() => requestAnimationFrame(() => (c.style.opacity = '0')));
    window.setTimeout(() => c.remove(), 4200);
  }

  /** Kill feed line. Names are untrusted: textContent only. */
  killFeed(killer: string, victim: string, weapon: string, head: boolean, involvesMe: boolean): void {
    const el = document.createElement('div');
    if (involvesMe) el.className = 'me';
    el.textContent = `${killer}  [${weapon}${head ? ' ★' : ''}]  ${victim}`;
    this.feed.prepend(el);
    while (this.feed.children.length > 5) this.feed.lastElementChild?.remove();
    window.setTimeout(() => el.remove(), 6000);
  }

  setDeadText(text: string): void {
    this.dead.textContent = text;
  }

  reset(): void {
    this.feed.replaceChildren();
    this.marker.hidden = true;
    this.vignette.style.opacity = '0';
    this.splats.replaceChildren();
    this.match = null;
    this.matchbar.hidden = true;
    this.money.hidden = true;
    this.banner.hidden = true;
    this.progress.hidden = true;
    this.buymenu.hidden = true;
    this.prompt.textContent = '';
    this.dead.hidden = true;
    this.scope.hidden = true;
    this.lastSlotsKey = '';
  }
}
