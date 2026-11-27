import * as THREE from 'three';
import type { Team } from '../shared/protocol';
import { getTextures } from './textures';

/** Each team gets a family of paint colours; players pick one by id so teammates are distinguishable. */
export const TEAM_PAINT: Record<Team, number[]> = {
  T: [0xff7a1a, 0xff3b30, 0xffc107, 0xe91e8c],
  CT: [0x1e88ff, 0x00c8d6, 0x35c759, 0x8e5bff],
};

export function paintColor(team: Team, playerId: number): number {
  const list = TEAM_PAINT[team];
  return list[Math.abs(playerId) % list.length]!;
}

const MAX_DECALS = 320;

/**
 * Paint splats stuck to walls, floors and crates. A fixed pool of quads is reused in a ring, so the
 * oldest splats are painted over first; overlapping splats layer in the order they landed.
 */
export class Paint {
  private readonly pool: THREE.Mesh[] = [];
  private next = 0;
  private layer = 0;
  private readonly geo = new THREE.PlaneGeometry(1, 1);
  private readonly mats = new Map<string, THREE.MeshStandardMaterial>();
  private static readonly Z = new THREE.Vector3(0, 0, 1);

  constructor(private readonly scene: THREE.Scene) {}

  private material(color: number, variant: number): THREE.MeshStandardMaterial {
    const key = `${color}:${variant}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({
        map: getTextures().splats[variant]!, color, transparent: true, depthWrite: false,
        roughness: 0.28, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      });
      this.mats.set(key, m);
    }
    return m;
  }

  /** Stick a splat at `p` on a surface with outward normal `n`. `size` is the splat diameter in world units. */
  addWorld(p: { x: number; y: number; z: number }, n: { x: number; y: number; z: number }, color: number, size: number): void {
    let mesh: THREE.Mesh;
    if (this.pool.length < MAX_DECALS) {
      mesh = new THREE.Mesh(this.geo);
      this.pool.push(mesh);
      this.scene.add(mesh);
    } else {
      mesh = this.pool[this.next]!;
      this.next = (this.next + 1) % MAX_DECALS;
    }
    mesh.material = this.material(color, Math.floor(Math.random() * 4));
    mesh.visible = true;
    mesh.quaternion.setFromUnitVectors(Paint.Z, new THREE.Vector3(n.x, n.y, n.z));
    mesh.rotateZ(Math.random() * Math.PI * 2);
    mesh.position.set(p.x + n.x * 0.4, p.y + n.y * 0.4, p.z + n.z * 0.4);
    const s = size * (0.8 + Math.random() * 0.5);
    mesh.scale.set(s, s, 1);
    mesh.renderOrder = ++this.layer;
  }

  clear(): void {
    for (const m of this.pool) m.visible = false;
    this.next = 0;
  }

  dispose(): void {
    for (const m of this.pool) this.scene.remove(m);
    this.pool.length = 0;
    this.next = 0;
    this.geo.dispose();
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }
}
