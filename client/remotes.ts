import * as THREE from 'three';
import { MOVE } from '../shared/constants';
import type { PlayerState } from '../shared/movement';
import type { LobbyPlayer, Team } from '../shared/protocol';
import { WEAPON_LIST } from '../shared/weapons';
import { getTextures } from './textures';

/** Remote players are drawn this far in the past so there are always two snapshots to blend. */
export const INTERP_DELAY = 0.1; // seconds

const TEAM_COLOR: Record<Team, number> = { T: 0xd9822b, CT: 0x3b7dd8 };

export interface Sample {
  t: number; x: number; y: number; z: number; yaw: number; pitch: number;
  vx: number; vy: number; vz: number;
  crouched: boolean; onGround: boolean; alive: boolean; weapon: number;
}

function nameSprite(name: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d')!;
  g.font = 'bold 34px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = '#000';
  g.strokeText(name, 128, 34);
  g.fillStyle = '#fff';
  g.fillText(name, 128, 34);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthWrite: false, depthTest: false }));
  s.scale.set(80, 20, 1);
  s.renderOrder = 10;
  return s;
}

class RemoteView {
  readonly root = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly head = new THREE.Group();
  private readonly gun: THREE.Mesh;
  private readonly flashMesh: THREE.Mesh;
  private label: THREE.Sprite;
  private name: string;
  private team: Team;
  private weapon = -1;
  private flashLeft = 0;

  constructor(name: string, team: Team) {
    this.name = name;
    this.team = team;
    const tex = getTextures();
    this.body = new THREE.Mesh(
      new THREE.BoxGeometry(32, MOVE.standHeight - 14, 32),
      new THREE.MeshLambertMaterial({ color: TEAM_COLOR[team], map: tex.cloth }),
    );
    this.body.position.y = (MOVE.standHeight - 14) / 2;
    // head: the face texture goes on the front (-Z) side, plain skin elsewhere
    const skin = new THREE.MeshLambertMaterial({ color: 0xe0b894 });
    const face = new THREE.MeshLambertMaterial({ map: tex.face });
    const skull = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), [skin, skin, skin, skin, skin, face]);
    this.gun = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0x222222, map: tex.metal }));
    this.flashMesh = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 6), new THREE.MeshBasicMaterial({ color: 0xffe9a0 }));
    this.flashMesh.visible = false;
    this.head.add(skull, this.gun, this.flashMesh);
    this.head.position.y = MOVE.standEye;
    this.label = nameSprite(name);
    this.label.position.y = MOVE.standHeight + 22;
    this.root.add(this.body, this.head, this.label);
  }

  setIdentity(name: string, team: Team): void {
    if (team !== this.team) {
      (this.body.material as THREE.MeshLambertMaterial).color.setHex(TEAM_COLOR[team]);
      this.team = team;
    }
    if (name !== this.name) {
      this.root.remove(this.label);
      (this.label.material as THREE.SpriteMaterial).map?.dispose();
      this.label.material.dispose();
      this.label = nameSprite(name);
      this.label.position.y = MOVE.standHeight + 22;
      this.root.add(this.label);
      this.name = name;
    }
  }

  private setWeapon(index: number): void {
    if (index === this.weapon) return;
    this.weapon = index;
    const def = WEAPON_LIST[index];
    if (!def) return;
    const [w, h, len] = def.size;
    this.gun.scale.set(w, h, len);
    this.gun.position.set(11, -9, -len / 2 - 6);
    (this.gun.material as THREE.MeshLambertMaterial).color.setHex(def.color);
    this.flashMesh.position.set(11, -9, -len - 8);
  }

  flash(): void {
    this.flashLeft = 0.05;
    this.flashMesh.visible = true;
  }

  pose(s: Sample, dt: number): void {
    this.root.visible = s.alive;
    this.root.position.set(s.x, s.y, s.z);
    this.root.rotation.y = s.yaw;
    const k = s.crouched ? MOVE.crouchHeight / MOVE.standHeight : 1;
    this.body.scale.y = k;
    this.body.position.y = ((MOVE.standHeight - 14) * k) / 2;
    this.head.position.y = s.crouched ? MOVE.crouchEye : MOVE.standEye;
    this.head.rotation.x = s.pitch;
    this.label.position.y = (s.crouched ? MOVE.crouchHeight : MOVE.standHeight) + 22;
    this.setWeapon(s.weapon);
    if (this.flashLeft > 0) {
      this.flashLeft -= dt;
      if (this.flashLeft <= 0) this.flashMesh.visible = false;
    }
  }

  get position(): THREE.Vector3 { return this.root.position; }

  dispose(): void {
    // Textures are shared (see textures.ts) so only geometry, materials and the name tag are released.
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        if (o instanceof THREE.Sprite) (mat as THREE.SpriteMaterial).map?.dispose();
        mat.dispose();
      }
    });
  }
}

/** Snapshot buffers + meshes for every other player. */
export class Remotes {
  private readonly bufs = new Map<number, Sample[]>();
  private readonly views = new Map<number, RemoteView>();

  constructor(private readonly scene: THREE.Scene) {}

  push(id: number, serverTime: number, s: PlayerState, alive: boolean, weapon: number): void {
    let buf = this.bufs.get(id);
    if (!buf) this.bufs.set(id, (buf = []));
    buf.push({
      t: serverTime, x: s.x, y: s.y, z: s.z, yaw: s.yaw, pitch: s.pitch, vx: s.vx, vy: s.vy, vz: s.vz,
      crouched: s.crouched, onGround: s.onGround, alive, weapon,
    });
    if (buf.length > 64) buf.shift();
  }

  /** Pose everyone at `renderTime` (server clock). Players no longer in `roster` are removed. */
  update(
    renderTime: number, roster: Map<number, LobbyPlayer>, selfId: number, dt: number,
    onPose?: (id: number, s: Sample) => void,
  ): void {
    for (const id of [...this.views.keys()]) {
      if (!roster.has(id) || id === selfId) this.remove(id);
    }
    for (const [id, buf] of this.bufs) {
      const info = roster.get(id);
      if (!info || id === selfId || buf.length === 0) continue;
      let view = this.views.get(id);
      if (!view) {
        view = new RemoteView(info.name, info.team);
        this.views.set(id, view);
        this.scene.add(view.root);
      }
      view.setIdentity(info.name, info.team);
      const pose = sampleAt(buf, renderTime);
      view.pose(pose, dt);
      if (pose.alive) onPose?.(id, pose);
    }
  }

  /** Forget per-player state for someone who left (used by the sound code). */
  ids(): number[] {
    return [...this.views.keys()];
  }

  flash(id: number): void {
    this.views.get(id)?.flash();
  }

  /** World position of a remote player's view mesh, if it exists. */
  positionOf(id: number): THREE.Vector3 | null {
    return this.views.get(id)?.position ?? null;
  }

  clear(): void {
    for (const id of [...this.views.keys()]) this.remove(id);
    this.bufs.clear();
  }

  private remove(id: number): void {
    const v = this.views.get(id);
    if (v) {
      this.scene.remove(v.root);
      v.dispose();
      this.views.delete(id);
    }
    this.bufs.delete(id);
  }
}

export function sampleAt(buf: Sample[], t: number): Sample {
  while (buf.length > 2 && buf[1]!.t <= t - 0.5) buf.shift(); // drop stale history
  const first = buf[0]!, last = buf[buf.length - 1]!;
  if (t <= first.t) return first;
  if (t >= last.t) return last; // no extrapolation: hold the newest known pose
  for (let i = 0; i < buf.length - 1; i++) {
    const a = buf[i]!, b = buf[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const k = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      return {
        t, crouched: a.crouched, onGround: a.onGround, alive: b.alive, weapon: b.weapon,
        vx: a.vx + (b.vx - a.vx) * k, vy: a.vy + (b.vy - a.vy) * k, vz: a.vz + (b.vz - a.vz) * k,
        x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k,
        yaw: a.yaw + (b.yaw - a.yaw) * k, pitch: a.pitch + (b.pitch - a.pitch) * k,
      };
    }
  }
  return last;
}
