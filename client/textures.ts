import * as THREE from 'three';

/** Small deterministic PRNG so every run (and every client) draws identical textures. */
function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Ctx = CanvasRenderingContext2D;

function canvas(w: number, h = w): { c: HTMLCanvasElement; g: Ctx } {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d')! };
}

function toTexture(c: HTMLCanvasElement, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

const shade = (r: number, g: number, b: number, d: number) =>
  `rgb(${Math.max(0, Math.min(255, r + d))},${Math.max(0, Math.min(255, g + d))},${Math.max(0, Math.min(255, b + d))})`;

/** Fine grain: random light and dark dots. */
function speckle(g: Ctx, w: number, h: number, rnd: () => number, count: number, amp: number): void {
  for (let i = 0; i < count; i++) {
    const v = rnd() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${rnd() * amp})`;
    g.fillRect(rnd() * w, rnd() * h, 1 + rnd() * 1.5, 1 + rnd() * 1.5);
  }
}

/** Soft dirty patches; drawn twice across the edges so the texture still tiles. */
function blotches(g: Ctx, w: number, h: number, rnd: () => number, count: number, color: string, maxAlpha: number): void {
  for (let i = 0; i < count; i++) {
    const x = rnd() * w, y = rnd() * h, r = 12 + rnd() * 40;
    for (const ox of [-w, 0, w]) {
      for (const oy of [-h, 0, h]) {
        const grad = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        grad.addColorStop(0, color.replace('A', String(rnd() * maxAlpha)));
        grad.addColorStop(1, color.replace('A', '0'));
        g.fillStyle = grad;
        g.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
}

/** Sun-baked sand with paving slabs. Covers 256x256 world units (2x2 slabs). */
function floorTexture(): THREE.CanvasTexture {
  const rnd = rng(11);
  const { c, g } = canvas(256);
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      g.fillStyle = shade(201, 178, 126, Math.round((rnd() - 0.5) * 18));
      g.fillRect(tx * 128, ty * 128, 128, 128);
    }
  }
  blotches(g, 256, 256, rnd, 26, 'rgba(120,96,56,A)', 0.22);
  blotches(g, 256, 256, rnd, 14, 'rgba(240,222,170,A)', 0.2);
  speckle(g, 256, 256, rnd, 5000, 0.18);
  // grout
  g.strokeStyle = 'rgba(92,72,40,0.55)';
  g.lineWidth = 3;
  for (const p of [0, 128]) {
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.moveTo(0, p); g.lineTo(256, p); g.stroke();
  }
  g.strokeStyle = 'rgba(255,240,200,0.25)';
  g.lineWidth = 1;
  for (const p of [3, 131]) {
    g.beginPath(); g.moveTo(p, 0); g.lineTo(p, 256); g.moveTo(0, p); g.lineTo(256, p); g.stroke();
  }
  // a few hairline cracks
  g.strokeStyle = 'rgba(70,52,28,0.5)';
  for (let i = 0; i < 5; i++) {
    let x = rnd() * 256, y = rnd() * 256;
    g.beginPath();
    g.moveTo(x, y);
    for (let s = 0; s < 6; s++) { x += (rnd() - 0.5) * 22; y += (rnd() - 0.2) * 18; g.lineTo(x, y); }
    g.stroke();
  }
  return toTexture(c);
}

/** Weathered sandstone brick. Covers 256x256 world units: rows 32 high, bricks 64 wide, staggered. */
function wallTexture(): THREE.CanvasTexture {
  const rnd = rng(23);
  const { c, g } = canvas(256);
  g.fillStyle = '#8c7650';
  g.fillRect(0, 0, 256, 256);
  const jitter: number[][] = Array.from({ length: 8 }, () => Array.from({ length: 4 }, () => Math.round((rnd() - 0.5) * 34)));
  for (let r = 0; r < 8; r++) {
    const off = (r % 2) * 32;
    for (let x = -32; x < 256; x += 64) {
      const bx = x + off - (off ? 0 : 0);
      const col = (((Math.floor((bx + 256) / 64) % 4) + 4) % 4);
      const d = jitter[r]![col]!;
      const y = r * 32;
      const grad = g.createLinearGradient(0, y, 0, y + 32);
      grad.addColorStop(0, shade(214, 192, 144, d + 10));
      grad.addColorStop(1, shade(196, 170, 120, d - 8));
      g.fillStyle = grad;
      g.fillRect(bx + 1.5, y + 1.5, 61, 29);
    }
  }
  blotches(g, 256, 256, rnd, 22, 'rgba(110,84,48,A)', 0.28);
  blotches(g, 256, 256, rnd, 10, 'rgba(236,214,160,A)', 0.2);
  speckle(g, 256, 256, rnd, 6000, 0.22);
  return toTexture(c);
}

/** Larger carved stone blocks for platforms and steps (128x64 units each). */
function stoneTexture(): THREE.CanvasTexture {
  const rnd = rng(37);
  const { c, g } = canvas(256);
  g.fillStyle = '#6f6350';
  g.fillRect(0, 0, 256, 256);
  for (let r = 0; r < 4; r++) {
    const off = (r % 2) * 64;
    for (let x = -64; x < 256; x += 128) {
      const bx = x + off;
      const d = Math.round((rnd() - 0.5) * 26);
      const y = r * 64;
      g.fillStyle = shade(168, 154, 128, d);
      g.fillRect(bx + 2, y + 2, 124, 60);
      g.fillStyle = 'rgba(255,255,255,0.18)'; // lit top-left bevel
      g.fillRect(bx + 2, y + 2, 124, 3);
      g.fillRect(bx + 2, y + 2, 3, 60);
      g.fillStyle = 'rgba(0,0,0,0.2)'; // shaded bottom-right bevel
      g.fillRect(bx + 2, y + 59, 124, 3);
      g.fillRect(bx + 123, y + 2, 3, 60);
    }
  }
  blotches(g, 256, 256, rnd, 18, 'rgba(60,48,32,A)', 0.25);
  speckle(g, 256, 256, rnd, 7000, 0.25);
  return toTexture(c);
}

/** One wooden crate face (covers 128x128 world units). */
function crateTexture(): THREE.CanvasTexture {
  const rnd = rng(51);
  const { c, g } = canvas(256);
  g.fillStyle = '#7b5632';
  g.fillRect(0, 0, 256, 256);
  // planks
  for (let i = 0; i < 8; i++) {
    const d = Math.round((rnd() - 0.5) * 26);
    g.fillStyle = shade(150, 106, 62, d);
    g.fillRect(i * 32 + 1, 0, 30, 256);
    g.strokeStyle = 'rgba(40,24,10,0.5)';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(i * 32, 0); g.lineTo(i * 32, 256); g.stroke();
    // grain
    g.lineWidth = 1;
    for (let k = 0; k < 9; k++) {
      g.strokeStyle = `rgba(60,36,14,${0.1 + rnd() * 0.25})`;
      const gx = i * 32 + 3 + rnd() * 26;
      g.beginPath(); g.moveTo(gx, 0);
      g.bezierCurveTo(gx + (rnd() - 0.5) * 6, 80, gx + (rnd() - 0.5) * 6, 170, gx + (rnd() - 0.5) * 4, 256);
      g.stroke();
    }
  }
  // frame
  g.fillStyle = '#4f361c';
  g.fillRect(0, 0, 256, 20); g.fillRect(0, 236, 256, 20); g.fillRect(0, 0, 20, 256); g.fillRect(236, 0, 20, 256);
  g.fillStyle = 'rgba(255,220,160,0.18)';
  g.fillRect(0, 0, 256, 3); g.fillRect(0, 0, 3, 256);
  // diagonal brace
  g.save();
  g.translate(128, 128);
  g.rotate(Math.atan2(216, 216));
  g.fillStyle = '#5c4121';
  g.fillRect(-153, -11, 306, 22);
  g.fillStyle = 'rgba(0,0,0,0.25)';
  g.fillRect(-153, 8, 306, 3);
  g.restore();
  // nails
  g.fillStyle = '#2a2018';
  for (const [nx, ny] of [[10, 10], [246, 10], [10, 246], [246, 246], [128, 128]] as const) {
    g.beginPath(); g.arc(nx, ny, 3.2, 0, Math.PI * 2); g.fill();
  }
  speckle(g, 256, 256, rnd, 3500, 0.2);
  return toTexture(c);
}

/** Brushed metal, tinted by the material colour (used on weapons). */
function metalTexture(): THREE.CanvasTexture {
  const rnd = rng(73);
  const { c, g } = canvas(128);
  g.fillStyle = '#9a9a9a';
  g.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 1) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? 255 : 0},${rnd() < 0.5 ? 255 : 0},${rnd() < 0.5 ? 255 : 0},${rnd() * 0.09})`;
    g.fillRect(0, y, 128, 1);
  }
  speckle(g, 128, 128, rnd, 900, 0.3);
  return toTexture(c);
}

/** Fabric with a tactical vest and belt, tinted by team colour. */
function clothTexture(): THREE.CanvasTexture {
  const rnd = rng(91);
  const { c, g } = canvas(128);
  g.fillStyle = '#d8d8d8';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(0,0,0,0.07)';
  for (let i = 0; i < 128; i += 3) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 128); g.stroke(); }
  g.fillStyle = 'rgba(40,40,40,0.55)'; // vest
  g.fillRect(14, 8, 100, 70);
  g.fillStyle = 'rgba(0,0,0,0.35)';
  for (const px of [22, 50, 78]) g.fillRect(px, 40, 26, 30); // pouches
  g.fillStyle = 'rgba(20,20,20,0.8)'; // belt
  g.fillRect(0, 86, 128, 10);
  g.fillStyle = 'rgba(200,170,60,0.9)';
  g.fillRect(58, 87, 12, 8);
  speckle(g, 128, 128, rnd, 600, 0.25);
  return toTexture(c);
}

/** Head front: balaclava band with eyes. */
function faceTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(64);
  g.fillStyle = '#e0b894';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#1d1d1d';
  g.fillRect(0, 0, 64, 24);
  g.fillRect(0, 44, 64, 20);
  g.fillStyle = '#f4f4f4';
  g.fillRect(14, 28, 12, 7); g.fillRect(38, 28, 12, 7);
  g.fillStyle = '#111';
  g.fillRect(19, 29, 5, 6); g.fillRect(43, 29, 5, 6);
  return toTexture(c, false);
}

/** Equirectangular sky: zenith blue to hazy horizon, with a sun glow. */
function skyTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(1024, 512);
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, '#3f78c2');
  grad.addColorStop(0.38, '#8db9e6');
  grad.addColorStop(0.5, '#d4e3ee');
  grad.addColorStop(0.52, '#c7b898');
  grad.addColorStop(1, '#9f8d6a');
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 512);
  const sun = g.createRadialGradient(300, 150, 0, 300, 150, 120);
  sun.addColorStop(0, 'rgba(255,250,220,1)');
  sun.addColorStop(0.1, 'rgba(255,244,200,0.9)');
  sun.addColorStop(1, 'rgba(255,240,200,0)');
  g.fillStyle = sun;
  g.fillRect(0, 0, 1024, 512);
  const rnd = rng(5);
  for (let i = 0; i < 18; i++) { // thin high clouds
    const x = rnd() * 1024, y = 60 + rnd() * 120;
    const cg = g.createRadialGradient(x, y, 0, x, y, 70);
    cg.addColorStop(0, 'rgba(255,255,255,0.35)');
    cg.addColorStop(1, 'rgba(255,255,255,0)');
    g.save(); g.translate(x, y); g.scale(2.6, 0.5); g.translate(-x, -y);
    g.fillStyle = cg; g.fillRect(x - 70, y - 70, 140, 140);
    g.restore();
  }
  const t = toTexture(c, false);
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

export interface Textures {
  floor: THREE.Texture;
  wall: THREE.Texture;
  stone: THREE.Texture;
  crate: THREE.Texture;
  metal: THREE.Texture;
  cloth: THREE.Texture;
  face: THREE.Texture;
  sky: THREE.Texture;
}

let cache: Textures | null = null;

/** All textures are drawn once, in code, on first use (no image files, nothing to license). */
export function getTextures(): Textures {
  if (!cache) {
    cache = {
      floor: floorTexture(), wall: wallTexture(), stone: stoneTexture(), crate: crateTexture(),
      metal: metalTexture(), cloth: clothTexture(), face: faceTexture(), sky: skyTexture(),
    };
  }
  return cache;
}
