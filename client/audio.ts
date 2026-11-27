/** Procedural sound effects (no asset files): everything is synthesised with WebAudio. */

/** Where a sound sits relative to the listener. */
export interface Spatial {
  gain: number; // 0..1 distance attenuation
  pan: number; // -1 (left) .. 1 (right)
  muffle: boolean; // a wall is in the way
}
export const CENTER: Spatial = { gain: 1, pan: 0, muffle: false };

export type Surface = 'sand' | 'stone' | 'wood';

interface ShotVoice { dur: number; lp: number; thump: number; gain: number; crack?: boolean }

const SHOT: ShotVoice[] = [
  { dur: 0.12, lp: 9000, thump: 0, gain: 0.25 }, // knife swish
  { dur: 0.13, lp: 3800, thump: 140, gain: 0.5 }, // pistol
  { dur: 0.1, lp: 3200, thump: 120, gain: 0.45 }, // smg
  { dur: 0.15, lp: 2600, thump: 90, gain: 0.6 }, // rifle
  { dur: 0.28, lp: 1800, thump: 60, gain: 0.8 }, // shotgun
  { dur: 0.42, lp: 1500, thump: 45, gain: 0.9, crack: true }, // sniper
];

type Mech = 'out' | 'in' | 'rack' | 'shell' | 'pump' | 'bolt';

/** Reload timelines: [time as a fraction of the reload, mechanical sound]. */
const RELOAD: Record<string, [number, Mech][]> = {
  pistol: [[0.2, 'out'], [0.62, 'in'], [0.9, 'rack']],
  smg: [[0.22, 'out'], [0.6, 'in'], [0.88, 'rack']],
  rifle: [[0.22, 'out'], [0.6, 'in'], [0.88, 'rack']],
  shotgun: [[0.15, 'shell'], [0.3, 'shell'], [0.45, 'shell'], [0.6, 'shell'], [0.9, 'pump']],
  sniper: [[0.12, 'bolt'], [0.5, 'shell'], [0.62, 'shell'], [0.9, 'bolt']],
};

const STEP_VOICE: Record<Surface, { lp: number; dur: number; gain: number; tone: number }> = {
  sand: { lp: 700, dur: 0.1, gain: 0.45, tone: 70 },
  stone: { lp: 2400, dur: 0.06, gain: 0.35, tone: 320 },
  wood: { lp: 1300, dur: 0.09, gain: 0.4, tone: 170 },
};

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private ambient: { src: AudioBufferSourceNode; lfo: OscillatorNode } | null = null;
  private volume = 0.6;

  /** Must be called from a user gesture (the click that captures the mouse). */
  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  /** 0..1, applied to everything. */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
  }

  // ---- building blocks ----

  /** Per-sound output chain: optional wall muffling, then stereo pan, then master. */
  private out(s: Spatial): AudioNode | null {
    const ctx = this.ctx;
    if (!ctx || !this.master) return null;
    let head: AudioNode = this.master;
    if (s.pan !== 0 && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, s.pan));
      p.connect(head);
      head = p;
    }
    if (s.muffle) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 650;
      lp.connect(head);
      head = lp;
    }
    return head;
  }

  private g(s: Spatial, base: number): number {
    return base * s.gain * (s.muffle ? 0.55 : 1);
  }

  private burst(dest: AudioNode, dur: number, lp: number, gain: number, delay = 0, hp = 0): void {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.value = lp;
    const g = ctx.createGain();
    const t0 = ctx.currentTime + delay;
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(lpf);
    let tail: AudioNode = lpf;
    if (hp > 0) {
      const hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = hp;
      lpf.connect(hpf);
      tail = hpf;
    }
    tail.connect(g).connect(dest);
    src.start(t0, Math.random() * 0.5, dur + 0.05);
  }

  private tone(dest: AudioNode, f0: number, f1: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0): void {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    const t0 = ctx.currentTime + delay;
    o.frequency.setValueAtTime(f0, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    o.connect(g).connect(dest);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  /** Small mechanical clicks for magazines, bolts, pumps and shells. */
  private mech(dest: AudioNode, kind: Mech, delay: number, gain: number): void {
    switch (kind) {
      case 'out':
        this.burst(dest, 0.05, 3500, gain * 0.5, delay, 800);
        this.tone(dest, 220, 120, 0.09, gain * 0.5, 'square', delay);
        break;
      case 'in':
        this.tone(dest, 520, 300, 0.05, gain * 0.55, 'square', delay);
        this.burst(dest, 0.07, 2500, gain * 0.5, delay);
        break;
      case 'rack':
        this.burst(dest, 0.04, 4500, gain * 0.5, delay, 1200);
        this.tone(dest, 700, 450, 0.04, gain * 0.4, 'square', delay + 0.0);
        this.tone(dest, 420, 600, 0.05, gain * 0.45, 'square', delay + 0.09);
        break;
      case 'shell':
        this.tone(dest, 1100, 800, 0.03, gain * 0.35, 'square', delay);
        this.burst(dest, 0.04, 3000, gain * 0.3, delay, 900);
        break;
      case 'pump':
        this.tone(dest, 300, 160, 0.07, gain * 0.5, 'square', delay);
        this.tone(dest, 500, 330, 0.06, gain * 0.5, 'square', delay + 0.12);
        this.burst(dest, 0.06, 2500, gain * 0.4, delay + 0.12);
        break;
      case 'bolt':
        this.tone(dest, 800, 500, 0.04, gain * 0.5, 'square', delay);
        this.burst(dest, 0.05, 3800, gain * 0.4, delay, 1000);
        this.tone(dest, 450, 650, 0.05, gain * 0.5, 'square', delay + 0.14);
        break;
    }
  }

  // ---- weapons ----

  shot(weapon: number, s: Spatial = CENTER): void {
    const dest = this.out(s);
    const v = SHOT[weapon];
    if (!dest || !v || s.gain <= 0.01) return;
    const gain = this.g(s, 1);
    this.burst(dest, v.dur, v.lp, v.gain * gain, 0, weapon === 0 ? 2500 : 0);
    if (v.thump) this.tone(dest, v.thump, v.thump * 0.4, v.dur * 0.8, v.gain * gain * 0.9);
    if (v.crack) this.burst(dest, 0.9, 700, 0.25 * gain, 0.12);
    // the action cycles after the shot
    if (weapon === 4) this.mech(dest, 'pump', 0.4, gain * 0.7);
    if (weapon === 5) this.mech(dest, 'bolt', 0.55, gain * 0.7);
  }

  dryFire(): void {
    const dest = this.out(CENTER);
    if (dest) this.tone(dest, 900, 600, 0.03, 0.15, 'square');
  }

  /** `durationTicks` lets the click sequence line up with the actual reload time. */
  reload(weaponId: string, seconds: number, s: Spatial = CENTER): void {
    const dest = this.out(s);
    const plan = RELOAD[weaponId];
    if (!dest || !plan) return;
    for (const [at, kind] of plan) this.mech(dest, kind, at * seconds, this.g(s, 0.5));
  }

  draw(s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (dest) {
      this.burst(dest, 0.08, 2000, this.g(s, 0.12), 0, 500);
      this.mech(dest, 'rack', 0.05, this.g(s, 0.25));
    }
  }

  /** A paintball bursting on a surface: a wet "splat" with a little pop. */
  impact(s: Spatial): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.02) return;
    this.burst(dest, 0.09, 1500, this.g(s, 0.3));
    this.burst(dest, 0.05, 3200, this.g(s, 0.12), 0.015, 600);
    this.tone(dest, 260 + Math.random() * 90, 90, 0.07, this.g(s, 0.22), 'sine');
  }

  // ---- movement ----

  footstep(surface: Surface, s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.02) return;
    const v = STEP_VOICE[surface];
    const j = 0.85 + Math.random() * 0.3;
    this.burst(dest, v.dur, v.lp * j, this.g(s, v.gain) * (0.9 + Math.random() * 0.2));
    this.tone(dest, v.tone * j, v.tone * 0.5, v.dur, this.g(s, v.gain * 0.6), 'sine');
  }

  jump(s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.02) return;
    this.burst(dest, 0.12, 1400, this.g(s, 0.3), 0, 300);
    this.tone(dest, 150, 90, 0.1, this.g(s, 0.25));
  }

  land(impact: number, surface: Surface, s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.02) return;
    const k = 0.35 + impact * 0.65;
    this.tone(dest, 110, 40, 0.16, this.g(s, 0.5 * k));
    this.burst(dest, 0.12, STEP_VOICE[surface].lp * 0.7, this.g(s, 0.5 * k));
  }

  // ---- combat feedback ----

  hit(head: boolean, kill: boolean): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    this.tone(dest, head ? 1700 : 1100, head ? 1500 : 900, 0.07, 0.25, 'square');
    if (kill) this.tone(dest, 500, 250, 0.18, 0.25, 'triangle', 0.05);
  }

  /** The paddle connecting with someone: a solid, foamy "whack". */
  whack(): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    this.tone(dest, 180, 70, 0.12, 0.55, 'triangle');
    this.burst(dest, 0.1, 1200, 0.5);
    this.burst(dest, 0.04, 4000, 0.18, 0, 1500);
  }

  hurt(): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    this.tone(dest, 190, 85, 0.18, 0.5, 'sawtooth');
    this.tone(dest, 380, 170, 0.14, 0.18, 'square');
    this.burst(dest, 0.1, 900, 0.3);
  }

  /** Someone died (can be the listener). */
  death(s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.02) return;
    this.tone(dest, 170, 45, 0.5, this.g(s, 0.5), 'sawtooth');
    this.burst(dest, 0.25, 700, this.g(s, 0.45), 0.1);
    this.tone(dest, 80, 35, 0.22, this.g(s, 0.6), 'sine', 0.3); // body hits the ground
  }

  // ---- round and bomb ----

  /** One bomb beep; the caller speeds them up as the countdown runs out. */
  bombBeep(s: Spatial = CENTER, urgent = false): void {
    const dest = this.out(s);
    if (!dest || s.gain <= 0.01) return;
    this.tone(dest, urgent ? 1900 : 1500, urgent ? 1900 : 1500, 0.09, this.g(s, 0.35), 'square');
  }

  /** Three quick rising beeps when the bomb is planted. */
  planted(s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest) return;
    [0, 0.14, 0.28].forEach((d, i) => this.tone(dest, 900 + i * 300, 900 + i * 300, 0.1, this.g(s, 0.4), 'square', d));
  }

  defused(): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(dest, f, f, 0.18, 0.3, 'triangle', i * 0.1));
  }

  explosion(s: Spatial = CENTER): void {
    const dest = this.out(s);
    if (!dest) return;
    this.burst(dest, 1.4, 700, this.g(s, 1.0));
    this.burst(dest, 0.6, 3000, this.g(s, 0.5), 0, 400);
    this.tone(dest, 70, 22, 1.2, this.g(s, 1.0));
  }

  roundStart(): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    this.tone(dest, 660, 660, 0.12, 0.25, 'triangle');
    this.tone(dest, 880, 880, 0.18, 0.25, 'triangle', 0.14);
  }

  roundEnd(won: boolean): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    const notes = won ? [523, 659, 784] : [392, 330, 262];
    notes.forEach((f, i) => this.tone(dest, f, f, 0.22, 0.28, 'triangle', i * 0.16));
  }

  buy(): void {
    const dest = this.out(CENTER);
    if (!dest) return;
    this.tone(dest, 1200, 1800, 0.08, 0.22, 'square');
    this.burst(dest, 0.05, 4000, 0.12, 0.02, 1500);
  }

  // ---- ambience ----

  startAmbient(): void {
    if (!this.ctx || !this.master || !this.noise || this.ambient) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    const g = ctx.createGain();
    g.gain.value = 0.05;
    // slow wind gusts: an LFO modulating the gain
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.11;
    const depth = ctx.createGain();
    depth.gain.value = 0.03;
    lfo.connect(depth).connect(g.gain);
    src.connect(lp).connect(g).connect(this.master);
    src.start();
    lfo.start();
    this.ambient = { src, lfo };
  }

  stopAmbient(): void {
    if (!this.ambient) return;
    try { this.ambient.src.stop(); this.ambient.lfo.stop(); } catch { /* already stopped */ }
    this.ambient = null;
  }
}
