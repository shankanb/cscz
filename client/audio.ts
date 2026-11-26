/** Procedural sound effects (no asset files): everything is synthesised with WebAudio. */
interface ShotVoice { dur: number; lp: number; thump: number; gain: number; crack?: boolean }

const SHOT: ShotVoice[] = [
  { dur: 0.12, lp: 9000, thump: 0, gain: 0.25 }, // knife swish
  { dur: 0.13, lp: 3800, thump: 140, gain: 0.5 }, // pistol
  { dur: 0.1, lp: 3200, thump: 120, gain: 0.45 }, // smg
  { dur: 0.15, lp: 2600, thump: 90, gain: 0.6 }, // rifle
  { dur: 0.28, lp: 1800, thump: 60, gain: 0.8 }, // shotgun
  { dur: 0.42, lp: 1500, thump: 45, gain: 0.9, crack: true }, // sniper
];

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  volume = 0.6;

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

  private out(pan: number): AudioNode | null {
    if (!this.ctx || !this.master) return null;
    if (pan === 0 || !this.ctx.createStereoPanner) return this.master;
    const p = this.ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(this.master);
    return p;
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

  /** gain: 0..1 distance attenuation; pan: -1 (left) .. 1 (right). */
  shot(weapon: number, gain = 1, pan = 0): void {
    const dest = this.out(pan);
    const v = SHOT[weapon];
    if (!dest || !v || gain <= 0.01) return;
    this.burst(dest, v.dur, v.lp, v.gain * gain, 0, weapon === 0 ? 2500 : 0);
    if (v.thump) this.tone(dest, v.thump, v.thump * 0.4, v.dur * 0.8, v.gain * gain * 0.9);
    if (v.crack) this.burst(dest, 0.9, 700, 0.25 * gain, 0.12);
  }

  hit(head: boolean, kill: boolean): void {
    const dest = this.out(0);
    if (!dest) return;
    this.tone(dest, head ? 1700 : 1100, head ? 1500 : 900, 0.07, 0.25, 'square');
    if (kill) this.tone(dest, 500, 250, 0.18, 0.25, 'triangle', 0.05);
  }

  hurt(): void {
    const dest = this.out(0);
    if (!dest) return;
    this.tone(dest, 160, 70, 0.16, 0.5, 'sawtooth');
    this.burst(dest, 0.1, 900, 0.3);
  }

  dryFire(): void {
    const dest = this.out(0);
    if (dest) this.tone(dest, 900, 600, 0.03, 0.15, 'square');
  }

  reload(): void {
    const dest = this.out(0);
    if (!dest) return;
    this.tone(dest, 700, 500, 0.04, 0.12, 'square');
    this.tone(dest, 500, 800, 0.05, 0.12, 'square', 0.35);
  }

  draw(): void {
    const dest = this.out(0);
    if (dest) this.burst(dest, 0.08, 2000, 0.12, 0, 500);
  }
}
