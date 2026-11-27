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

// ---------------------------------------------------------------------------------------------------
// Map dressing: walls with a stone plinth and cornice, paving, earth, barrels, doors, windows, awnings
// ---------------------------------------------------------------------------------------------------

const WALL_W = 256, WALL_H = 320; // one repeat = 256 units wide, one full wall height

function brickRows(g: Ctx, rnd: () => number, y0: number, y1: number, base: [number, number, number]): void {
  const rows = Math.ceil((y1 - y0) / 32);
  g.fillStyle = '#7e6a48'; // mortar
  g.fillRect(0, y0, WALL_W, y1 - y0);
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * 32, y = y0 + r * 32;
    for (let x = -32; x < WALL_W; x += 64) {
      const d = Math.round((rnd() - 0.5) * 34);
      const grad = g.createLinearGradient(0, y, 0, y + 32);
      grad.addColorStop(0, shade(base[0] + 12, base[1] + 10, base[2] + 8, d));
      grad.addColorStop(1, shade(base[0] - 8, base[1] - 8, base[2] - 8, d));
      g.fillStyle = grad;
      g.fillRect(x + off + 1.5, y + 1.5, 61, 29);
    }
  }
}

/** Stone plinth along the bottom and a lit cornice along the top, so walls read as architecture. */
function plinthAndCornice(g: Ctx, rnd: () => number): void {
  const py = WALL_H - 40;
  g.fillStyle = '#7d6e52';
  g.fillRect(0, py, WALL_W, 40);
  for (let i = 0; i < 3; i++) { // plinth blocks
    for (let x = (i % 2) * 40 - 40; x < WALL_W; x += 80) {
      g.fillStyle = shade(140, 126, 98, Math.round((rnd() - 0.5) * 22));
      g.fillRect(x + 1.5, py + 1 + i * 13, 77, 11);
    }
  }
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.fillRect(0, py - 3, WALL_W, 3); // shadow where the plinth steps out
  g.fillStyle = 'rgba(255,240,200,0.3)';
  g.fillRect(0, py, WALL_W, 2);
  g.fillStyle = '#e3d0a2'; // cornice
  g.fillRect(0, 0, WALL_W, 20);
  g.fillStyle = 'rgba(0,0,0,0.3)';
  g.fillRect(0, 20, WALL_W, 3);
  g.fillStyle = 'rgba(0,0,0,0.12)';
  g.fillRect(0, 23, WALL_W, 6);
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.fillRect(0, 0, WALL_W, 3);
}

function wallTexture320(kind: 'brick' | 'stucco' | 'mixed', seed: number): THREE.CanvasTexture {
  const rnd = rng(seed);
  const { c, g } = canvas(WALL_W, WALL_H);
  const plaster = '#d9c092';
  if (kind === 'brick') {
    brickRows(g, rnd, 0, WALL_H, [201, 176, 126]);
  } else {
    g.fillStyle = plaster;
    g.fillRect(0, 0, WALL_W, WALL_H);
    for (let i = 0; i < 40; i++) { // trowel marks
      g.fillStyle = `rgba(${rnd() < 0.5 ? '255,244,214' : '150,120,76'},${0.05 + rnd() * 0.08})`;
      g.fillRect(rnd() * WALL_W, rnd() * WALL_H, 30 + rnd() * 70, 6 + rnd() * 16);
    }
    if (kind === 'mixed') {
      // exposed brick below a ragged plaster edge
      const edge = 150;
      g.save();
      g.beginPath();
      g.moveTo(0, WALL_H);
      let y = edge;
      g.lineTo(0, y);
      for (let x = 0; x <= WALL_W; x += 16) { y = edge + Math.sin(x * 0.07) * 14 + (rnd() - 0.5) * 18; g.lineTo(x, y); }
      g.lineTo(WALL_W, WALL_H);
      g.closePath();
      g.clip();
      brickRows(g, rnd, 100, WALL_H, [196, 168, 118]);
      g.restore();
    } else {
      // a couple of peeled patches showing the brick beneath
      for (let p = 0; p < 3; p++) {
        const cx = 30 + rnd() * 190, cy = 70 + rnd() * 150, r = 22 + rnd() * 26;
        g.save();
        g.beginPath();
        for (let i = 0; i <= 18; i++) {
          const a = (i / 18) * Math.PI * 2, rr = r * (0.7 + rnd() * 0.5);
          if (i === 0) g.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.8); else g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * 0.8);
        }
        g.closePath();
        g.clip();
        brickRows(g, rnd, 0, WALL_H, [188, 160, 112]);
        g.restore();
      }
    }
  }
  blotches(g, WALL_W, WALL_H, rnd, 26, 'rgba(105,80,46,A)', 0.26);
  blotches(g, WALL_W, WALL_H, rnd, 12, 'rgba(240,222,170,A)', 0.2);
  // hairline cracks running down from the cornice
  g.strokeStyle = 'rgba(70,52,30,0.45)';
  for (let i = 0; i < 4; i++) {
    let x = rnd() * WALL_W, y = 30;
    g.beginPath(); g.moveTo(x, y);
    for (let s = 0; s < 9; s++) { x += (rnd() - 0.5) * 14; y += 12 + rnd() * 18; g.lineTo(x, y); }
    g.stroke();
  }
  speckle(g, WALL_W, WALL_H, rnd, 6500, 0.22);
  plinthAndCornice(g, rnd);
  return toTexture(c);
}

function pavingTexture(): THREE.CanvasTexture {
  const rnd = rng(61);
  const { c, g } = canvas(256);
  g.fillStyle = '#6b6050';
  g.fillRect(0, 0, 256, 256);
  let y = 0;
  for (const h of [86, 80, 90]) { // irregular flagstones, three rows
    let x = -rnd() * 40;
    while (x < 256) {
      const w = 50 + rnd() * 60;
      const d = Math.round((rnd() - 0.5) * 30);
      g.fillStyle = shade(176, 160, 128, d);
      g.fillRect(x + 2, y + 2, w - 4, h - 4);
      g.fillStyle = 'rgba(255,255,255,0.16)';
      g.fillRect(x + 2, y + 2, w - 4, 3);
      g.fillStyle = 'rgba(0,0,0,0.2)';
      g.fillRect(x + 2, y + h - 5, w - 4, 3);
      x += w;
    }
    y += h;
  }
  blotches(g, 256, 256, rnd, 20, 'rgba(70,58,38,A)', 0.3);
  blotches(g, 256, 256, rnd, 10, 'rgba(230,210,160,A)', 0.2);
  speckle(g, 256, 256, rnd, 6000, 0.24);
  return toTexture(c);
}

function earthTexture(): THREE.CanvasTexture {
  const rnd = rng(67);
  const { c, g } = canvas(256);
  g.fillStyle = '#6a5840';
  g.fillRect(0, 0, 256, 256);
  blotches(g, 256, 256, rnd, 40, 'rgba(40,30,18,A)', 0.4);
  blotches(g, 256, 256, rnd, 24, 'rgba(150,126,92,A)', 0.3);
  for (let i = 0; i < 140; i++) { // pebbles
    const x = rnd() * 256, y = rnd() * 256, r = 1.2 + rnd() * 3.4;
    g.fillStyle = shade(150, 134, 108, Math.round((rnd() - 0.5) * 60));
    g.beginPath(); g.ellipse(x, y, r * 1.3, r, rnd() * 3, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(0,0,0,0.3)';
    g.beginPath(); g.ellipse(x + 1, y + 1.5, r * 1.3, r * 0.6, 0, 0, Math.PI); g.fill();
  }
  for (let i = 0; i < 3; i++) { // wheel ruts
    g.strokeStyle = 'rgba(30,22,12,0.35)';
    g.lineWidth = 7;
    g.beginPath(); g.moveTo(0, 40 + i * 90); g.bezierCurveTo(80, 20 + i * 90, 170, 70 + i * 90, 256, 40 + i * 90); g.stroke();
  }
  speckle(g, 256, 256, rnd, 7000, 0.3);
  return toTexture(c);
}

/** Painted oil drum wrapped around a cylinder (u = around, v = along its height). */
function barrelTexture(hex: number, seed: number): THREE.CanvasTexture {
  const rnd = rng(seed);
  const { c, g } = canvas(128);
  const r = (hex >> 16) & 255, gg = (hex >> 8) & 255, b = hex & 255;
  const grad = g.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0, shade(r, gg, b, -26)); grad.addColorStop(0.45, shade(r, gg, b, 14)); grad.addColorStop(1, shade(r, gg, b, -26));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  for (const y of [10, 64, 118]) { // rolled ribs
    g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(0, y - 3, 128, 6);
    g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(0, y - 4, 128, 2);
  }
  for (let i = 0; i < 14; i++) { // rust streaks and drips
    const x = rnd() * 128, y = rnd() * 90;
    const rg = g.createLinearGradient(0, y, 0, y + 20 + rnd() * 34);
    rg.addColorStop(0, 'rgba(110,56,22,0.55)'); rg.addColorStop(1, 'rgba(110,56,22,0)');
    g.fillStyle = rg;
    g.fillRect(x, y, 2 + rnd() * 5, 20 + rnd() * 34);
  }
  g.fillStyle = 'rgba(255,255,255,0.55)'; // faded stencil
  g.fillRect(30, 36, 44, 7); g.fillRect(30, 48, 28, 5);
  blotches(g, 128, 128, rnd, 8, 'rgba(60,36,20,A)', 0.35);
  speckle(g, 128, 128, rnd, 700, 0.35);
  return toTexture(c);
}

/** A plank door (128x160): paint, metal bands, a Z brace and a handle. */
function doorTexture(base: [number, number, number], seed: number): THREE.CanvasTexture {
  const rnd = rng(seed);
  const { c, g } = canvas(128, 160);
  for (let i = 0; i < 6; i++) {
    g.fillStyle = shade(base[0], base[1], base[2], Math.round((rnd() - 0.5) * 24));
    g.fillRect(i * 21.4, 0, 21.4, 160);
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(i * 21.4, 0, 1.6, 160);
  }
  for (let i = 0; i < 70; i++) { // chipped paint showing wood
    g.fillStyle = `rgba(150,110,70,${0.25 + rnd() * 0.4})`;
    g.fillRect(rnd() * 128, rnd() * 160, 1 + rnd() * 5, 1 + rnd() * 3);
  }
  g.fillStyle = shade(base[0], base[1], base[2], -34);
  g.fillRect(0, 22, 128, 12); g.fillRect(0, 126, 128, 12);
  g.save(); g.translate(64, 80); g.rotate(-0.78); g.fillRect(-80, -6, 160, 12); g.restore();
  g.fillStyle = '#26221d';
  for (const y of [28, 132]) for (let x = 10; x < 128; x += 22) { g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill(); }
  g.strokeStyle = '#2b2824'; g.lineWidth = 3;
  g.beginPath(); g.arc(104, 82, 7, 0, Math.PI * 2); g.stroke();
  speckle(g, 128, 160, rnd, 900, 0.25);
  return toTexture(c, false);
}

/** An arched window with a stone frame and wooden shutters (128x160). */
function windowTexture(shutter: [number, number, number], seed: number): THREE.CanvasTexture {
  const rnd = rng(seed);
  const { c, g } = canvas(128, 160);
  g.fillStyle = '#d8c394'; g.fillRect(0, 0, 128, 160); // stone surround
  g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, 0, 128, 8);
  const arch = (inset: number) => {
    g.beginPath();
    g.moveTo(inset, 150);
    g.lineTo(inset, 70);
    g.arc(64, 70, 64 - inset, Math.PI, 0);
    g.lineTo(128 - inset, 150);
    g.closePath();
  };
  arch(12); g.fillStyle = '#4a4036'; g.fill(); // frame ring
  arch(20); g.fillStyle = '#16110d'; g.fill(); // dark interior
  g.save(); arch(20); g.clip();
  for (const [x0, w] of [[20, 44], [64, 44]] as const) { // shutters, one closed, one ajar
    const closed = x0 === 20;
    g.fillStyle = shade(shutter[0], shutter[1], shutter[2], 0);
    g.fillRect(x0, 0, closed ? w : w * 0.34, 160);
    for (let y = 4; y < 150; y += 7) {
      g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(x0, y, closed ? w : w * 0.34, 2);
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x0, y + 2, closed ? w : w * 0.34, 1.5);
    }
  }
  g.restore();
  g.fillStyle = '#b9a477'; g.fillRect(6, 148, 116, 12); // sill
  g.fillStyle = 'rgba(0,0,0,0.3)'; g.fillRect(6, 158, 116, 2);
  blotches(g, 128, 160, rnd, 6, 'rgba(90,66,36,A)', 0.3);
  speckle(g, 128, 160, rnd, 700, 0.25);
  return toTexture(c, false);
}

function awningTexture(stripe: string, seed: number): THREE.CanvasTexture {
  const rnd = rng(seed);
  const { c, g } = canvas(128, 64);
  for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#efe3c2' : stripe; g.fillRect(i * 16, 0, 16, 64); }
  for (let i = 0; i < 6; i++) { // folds and sag
    const x = rnd() * 128;
    const fg = g.createLinearGradient(x, 0, x + 12, 0);
    fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(0.5, 'rgba(0,0,0,0.16)'); fg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = fg; g.fillRect(x, 0, 12, 64);
  }
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 58, 128, 6); // hem
  speckle(g, 128, 64, rnd, 500, 0.2);
  return toTexture(c);
}

function vaseTexture(): THREE.CanvasTexture {
  const rnd = rng(83);
  const { c, g } = canvas(64, 128);
  const grad = g.createLinearGradient(0, 0, 64, 0);
  grad.addColorStop(0, '#8b4a2b'); grad.addColorStop(0.45, '#c1693d'); grad.addColorStop(1, '#8b4a2b');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 128);
  g.fillStyle = '#3b2216';
  for (const y of [30, 40]) { g.fillRect(0, y, 64, 3); }
  g.beginPath(); g.moveTo(0, 36);
  for (let x = 0; x <= 64; x += 8) g.lineTo(x, x % 16 ? 31 : 41);
  g.lineTo(64, 36); g.strokeStyle = '#3b2216'; g.lineWidth = 2; g.stroke();
  blotches(g, 64, 128, rnd, 5, 'rgba(60,36,20,A)', 0.4);
  speckle(g, 64, 128, rnd, 400, 0.3);
  return toTexture(c);
}

/**
 * One paint splat drawn in greyscale on a transparent background; materials tint it with the paint colour.
 * An irregular wet blob with radiating streaks, flung droplets and a darker rim for thickness.
 */
function drawSplat(seed: number): HTMLCanvasElement {
  const rnd = rng(seed);
  const { c, g } = canvas(128);
  const cx = 64, cy = 64;
  const blob = (radius: number, shadeLo: number, shadeHi: number) => {
    const n = 28;
    const lobes = 3 + Math.floor(rnd() * 3), phase = rnd() * 6.28;
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const wob = 1 + 0.22 * Math.sin(a * lobes + phase) + (rnd() - 0.5) * 0.12;
      const x = cx + Math.cos(a) * radius * wob, y = cy + Math.sin(a) * radius * wob;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
    const grad = g.createRadialGradient(cx - radius * 0.25, cy - radius * 0.3, 1, cx, cy, radius * 1.15);
    grad.addColorStop(0, `rgb(${shadeHi},${shadeHi},${shadeHi})`);
    grad.addColorStop(1, `rgb(${shadeLo},${shadeLo},${shadeLo})`);
    g.fillStyle = grad;
    g.fill();
  };
  // streaks first, so the main blob sits on top of their roots
  const streaks = 7 + Math.floor(rnd() * 6);
  for (let i = 0; i < streaks; i++) {
    const a = rnd() * Math.PI * 2, len = 20 + rnd() * 36, w = 2 + rnd() * 4.5;
    g.save();
    g.translate(cx, cy);
    g.rotate(a);
    g.fillStyle = 'rgb(214,214,214)';
    g.beginPath();
    g.moveTo(8, -w);
    g.quadraticCurveTo(len * 0.6, -w * 0.5, len, -w * 0.25);
    g.lineTo(len, w * 0.25);
    g.quadraticCurveTo(len * 0.6, w * 0.5, 8, w);
    g.closePath();
    g.fill();
    g.beginPath();
    g.arc(len + 2 + rnd() * 3, 0, 1.8 + rnd() * 3.2, 0, Math.PI * 2); // drop at the tip
    g.fill();
    g.restore();
  }
  for (let i = 0; i < 18; i++) { // flung droplets
    const a = rnd() * Math.PI * 2, r = 26 + rnd() * 36;
    g.fillStyle = `rgb(${200 + Math.floor(rnd() * 40)},${200 + Math.floor(rnd() * 40)},${200 + Math.floor(rnd() * 40)})`;
    g.beginPath();
    g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0.8 + rnd() * 2.6, 0, Math.PI * 2);
    g.fill();
  }
  blob(17 + rnd() * 7, 196, 238); // outer body, darker rim
  blob(11 + rnd() * 4, 226, 255); // thick glossy centre
  g.fillStyle = 'rgba(255,255,255,0.9)'; // wet highlight
  g.beginPath();
  g.ellipse(cx - 5, cy - 6, 3.2, 1.8, -0.6, 0, Math.PI * 2);
  g.fill();
  return c;
}

const SPLAT_VARIANTS = 4;

/** A tinted copy of a splat, for DOM overlays (the screen splat when you get hit). */
export function tintedSplatCanvas(color: number, variant: number, size = 256): HTMLCanvasElement {
  const src = getTextures().splats[variant % SPLAT_VARIANTS]!.image as HTMLCanvasElement;
  const { c, g } = canvas(size);
  g.drawImage(src, 0, 0, size, size);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(src, 0, 0, size, size);
  return c;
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
  splats: THREE.CanvasTexture[];
  /** Tall wall textures (one repeat = 256 wide x a full 320 wall height): brick, stucco, stucco over brick. */
  walls: THREE.Texture[];
  paving: THREE.Texture;
  earth: THREE.Texture;
  barrels: THREE.Texture[];
  doors: THREE.Texture[];
  windows: THREE.Texture[];
  awnings: THREE.Texture[];
  vase: THREE.Texture;
}

let cache: Textures | null = null;

/** All textures are drawn once, in code, on first use (no image files, nothing to license). */
export function getTextures(): Textures {
  if (!cache) {
    cache = {
      floor: floorTexture(), wall: wallTexture(), stone: stoneTexture(), crate: crateTexture(),
      metal: metalTexture(), cloth: clothTexture(), face: faceTexture(), sky: skyTexture(),
      splats: Array.from({ length: SPLAT_VARIANTS }, (_, i) => toTexture(drawSplat(101 + i * 17), false)),
      walls: [wallTexture320('brick', 131), wallTexture320('stucco', 137), wallTexture320('mixed', 149)],
      paving: pavingTexture(),
      earth: earthTexture(),
      barrels: [0xb23a2e, 0x2f5fa8, 0x3f7a45, 0x8a5a2b].map((h, i) => barrelTexture(h, 211 + i * 7)),
      doors: [doorTexture([46, 96, 168], 311), doorTexture([52, 126, 124], 317)],
      windows: [windowTexture([142, 98, 56], 411), windowTexture([60, 110, 150], 417), windowTexture([122, 80, 48], 421)],
      awnings: [awningTexture('#b8402c', 511), awningTexture('#2f7f86', 517)],
      vase: vaseTexture(),
    };
  }
  return cache;
}
