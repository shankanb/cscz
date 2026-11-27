import { CELL, walkableGrid, type MapDef } from '../shared/map';
import type { Team } from '../shared/protocol';

export interface MapPlayer { id: number; name: string; x: number; z: number; yaw: number; alive: boolean }
export interface MapState {
  self: { x: number; z: number; yaw: number };
  team: Team;
  teammates: MapPlayer[];
  /** Where the bomb is, if it exists. Only the T side is ever shown it. */
  bomb: { x: number; z: number } | null;
}

/**
 * The ONLY gate between the world and the map: who may appear. It returns living-or-dead players of the
 * viewer's own team (never the viewer, never an enemy), so nothing else can leak onto the radar by accident.
 */
export function selectTeammates(
  entries: { id: number; x: number; z: number; yaw: number; alive: boolean }[],
  roster: Map<number, { name: string; team: Team }>,
  myTeam: Team,
  selfId: number,
): MapPlayer[] {
  const out: MapPlayer[] = [];
  for (const e of entries) {
    const info = roster.get(e.id);
    if (!info || info.team !== myTeam || e.id === selfId) continue;
    out.push({ id: e.id, name: info.name, x: e.x, z: e.z, yaw: e.yaw, alive: e.alive });
  }
  return out;
}

/** The bomb's position is a secret of the T side: CT players never get it, whatever the game state says. */
export function bombFor(team: Team, bomb: { x: number; z: number } | null): { x: number; z: number } | null {
  return team === 'T' ? bomb : null;
}

/**
 * Where a world point lands on the rotating minimap: the player sits at the centre and faces UP.
 * `scale` is pixels per world unit; the result is an offset from the centre in pixels.
 */
export function radarPoint(px: number, pz: number, yaw: number, wx: number, wz: number, scale: number): { x: number; y: number } {
  const dx = (wx - px) * scale, dz = (wz - pz) * scale;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: dx * c - dz * s, y: dx * s + dz * c };
}

const TEAM_DOT: Record<Team, string> = { T: '#ffa040', CT: '#5aa0ff' };
const BASE_SCALE = 0.2; // pixels per world unit in the pre-rendered layer

/** Draws the static map once: open ground, platforms, crates, drums, site letters. */
function renderBase(map: MapDef): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.ceil(map.width * BASE_SCALE);
  c.height = Math.ceil(map.depth * BASE_SCALE);
  const g = c.getContext('2d')!;
  g.fillStyle = '#1d1a14'; // solid rock / walls
  g.fillRect(0, 0, c.width, c.height);
  const cell = CELL * BASE_SCALE;
  const grid = walkableGrid();
  for (let r = 0; r < grid.length; r++) {
    for (let col = 0; col < grid[r]!.length; col++) {
      if (!grid[r]![col]) continue;
      g.fillStyle = '#bba670';
      g.fillRect(col * cell, r * cell, cell + 0.5, cell + 0.5);
    }
  }
  for (const z of map.floorZones) { // flagstone and earth tint
    g.fillStyle = z.kind === 'paving' ? 'rgba(230,220,190,0.22)' : 'rgba(60,40,20,0.3)';
    g.fillRect(z.minX * BASE_SCALE, z.minZ * BASE_SCALE, (z.maxX - z.minX) * BASE_SCALE, (z.maxZ - z.minZ) * BASE_SCALE);
  }
  for (const b of map.boxes) {
    const x = b.min[0] * BASE_SCALE, y = b.min[2] * BASE_SCALE;
    const w = (b.max[0] - b.min[0]) * BASE_SCALE, h = (b.max[2] - b.min[2]) * BASE_SCALE;
    if (b.kind === 'step') { // raised ground: lighter the higher it is
      const t = Math.min(1, b.max[1] / 64);
      g.fillStyle = `rgba(255,248,220,${0.2 + t * 0.35})`;
      g.fillRect(x, y, w, h);
    } else if (b.kind === 'crate') {
      g.fillStyle = '#7b5a30';
      g.fillRect(x, y, w, h);
      g.strokeStyle = '#3d2b15';
      g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    } else if (b.kind === 'prop') {
      g.fillStyle = '#5a5f66';
      g.beginPath();
      g.arc(x + w / 2, y + h / 2, Math.max(2, w / 2), 0, Math.PI * 2);
      g.fill();
    }
  }
  g.font = 'bold 70px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const s of map.sites) {
    const cx = ((s.minX + s.maxX) / 2) * BASE_SCALE, cy = ((s.minZ + s.maxZ) / 2) * BASE_SCALE;
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(0,0,0,0.65)';
    g.strokeText(s.name, cx, cy);
    g.fillStyle = s.name === 'A' ? '#ff9955' : '#66b3ff';
    g.fillText(s.name, cx, cy);
  }
  return c;
}

function arrow(g: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number, fill: string): void {
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.beginPath();
  g.moveTo(0, -size);
  g.lineTo(size * 0.75, size * 0.8);
  g.lineTo(0, size * 0.4);
  g.lineTo(-size * 0.75, size * 0.8);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 1.5;
  g.strokeStyle = '#000';
  g.stroke();
  g.restore();
}

function bombIcon(g: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  g.save();
  g.translate(x, y);
  g.rotate(Math.PI / 4);
  g.fillStyle = '#ff3b30';
  g.fillRect(-size, -size, size * 2, size * 2);
  g.lineWidth = 2;
  g.strokeStyle = '#fff';
  g.strokeRect(-size, -size, size * 2, size * 2);
  g.restore();
}

/** The corner radar and the hold-Tab full map. */
export class MapView {
  private readonly base: HTMLCanvasElement;
  /** World units shown across the radar's width. */
  private readonly radarRange = 1500;

  constructor(private readonly map: MapDef, private readonly mini: HTMLCanvasElement, private readonly full: HTMLCanvasElement) {
    this.base = renderBase(map);
  }

  drawMini(s: MapState): void {
    const g = this.mini.getContext('2d')!;
    const size = this.mini.width, half = size / 2;
    const scale = size / this.radarRange;
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath();
    g.arc(half, half, half - 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#1d1a14';
    g.fillRect(0, 0, size, size);
    g.translate(half, half);
    g.rotate(s.self.yaw);
    g.drawImage(this.base, -s.self.x * scale, -s.self.z * scale, this.map.width * scale, this.map.depth * scale);
    g.rotate(-s.self.yaw);

    for (const t of s.teammates) {
      if (!t.alive) continue;
      const p = radarPoint(s.self.x, s.self.z, s.self.yaw, t.x, t.z, scale);
      arrow(g, p.x, p.y, -(t.yaw - s.self.yaw), 6, TEAM_DOT[s.team]);
    }
    const bomb = bombFor(s.team, s.bomb);
    if (bomb) {
      const p = radarPoint(s.self.x, s.self.z, s.self.yaw, bomb.x, bomb.z, scale);
      const d = Math.hypot(p.x, p.y), max = half - 10;
      const k = d > max ? max / d : 1; // off the radar: pin it to the rim so T always knows which way it is
      bombIcon(g, p.x * k, p.y * k, 4.5);
    }
    // field-of-view wedge and you, at the centre facing up
    g.fillStyle = 'rgba(255,255,255,0.12)';
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, half, -Math.PI / 2 - 0.9, -Math.PI / 2 + 0.9);
    g.closePath();
    g.fill();
    arrow(g, 0, 0, 0, 7, '#ffffff');
    g.restore();
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(0,0,0,0.75)';
    g.beginPath();
    g.arc(half, half, half - 1.5, 0, Math.PI * 2);
    g.stroke();
  }

  drawFull(s: MapState): void {
    const g = this.full.getContext('2d')!;
    const w = this.full.width, h = this.full.height;
    const scale = Math.min(w / this.map.width, h / this.map.depth);
    g.clearRect(0, 0, w, h);
    g.drawImage(this.base, 0, 0, this.map.width * scale, this.map.depth * scale);
    const px = (x: number) => x * scale, pz = (z: number) => z * scale;

    g.font = '600 11px Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const c of this.map.callouts) { // area names, so calls like "two long, one short" are easy to place
      const x = px((c.minX + c.maxX) / 2);
      const y = pz((c.minZ + c.maxZ) / 2) + (c.name === 'A Site' || c.name === 'B Site' ? 30 : 0); // keep clear of the big site letter
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(0,0,0,0.8)';
      g.strokeText(c.name.toUpperCase(), x, y);
      g.fillStyle = '#f4ecd2';
      g.fillText(c.name.toUpperCase(), x, y);
    }
    g.textBaseline = 'alphabetic';

    for (const t of s.teammates) {
      const x = px(t.x), y = pz(t.z);
      if (!t.alive) {
        g.strokeStyle = '#ddd';
        g.lineWidth = 2;
        g.beginPath(); g.moveTo(x - 5, y - 5); g.lineTo(x + 5, y + 5); g.moveTo(x + 5, y - 5); g.lineTo(x - 5, y + 5); g.stroke();
        continue;
      }
      arrow(g, x, y, -t.yaw, 9, TEAM_DOT[s.team]);
      g.font = 'bold 12px Arial';
      g.lineWidth = 3;
      g.strokeStyle = '#000';
      g.strokeText(t.name, x, y - 14);
      g.fillStyle = '#fff';
      g.fillText(t.name, x, y - 14);
    }
    const bomb = bombFor(s.team, s.bomb);
    if (bomb) bombIcon(g, px(bomb.x), pz(bomb.z), 8);
    arrow(g, px(s.self.x), pz(s.self.z), -s.self.yaw, 11, '#ffffff'); // you
  }
}
