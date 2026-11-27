import { NUM_SLOTS, WEAPON_LIST } from '../shared/weapons';
import type { CombatState } from '../shared/combat';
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
    this.scope.hidden = !c.scoped;
    this.crosshair.style.setProperty('--gap', `${Math.max(3, Math.min(90, gapPx))}px`);
    this.crosshair.style.opacity = c.scoped || !c.alive ? '0' : '1';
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
    this.dead.hidden = true;
    this.scope.hidden = true;
    this.lastSlotsKey = '';
  }
}
