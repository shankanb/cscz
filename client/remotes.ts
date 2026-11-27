import * as THREE from 'three';
import { MOVE } from '../shared/constants';
import type { PlayerState } from '../shared/movement';
import type { LobbyPlayer, Team } from '../shared/protocol';
import { paintColor } from './paint';
import { PlayerModel } from './playermodel';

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
  private readonly model: PlayerModel;
  private label: THREE.Sprite;
  private name: string;
  private team: Team;
  private weapon = -1;
  private wasAlive = true;

  constructor(readonly id: number, name: string, team: Team) {
    this.name = name;
    this.team = team;
    this.model = new PlayerModel(TEAM_COLOR[team]);
    this.label = nameSprite(name);
    this.label.position.y = MOVE.standHeight + 22;
    this.root.add(this.model.root, this.label);
  }

  setIdentity(name: string, team: Team): void {
    if (team !== this.team) {
      this.model.setTeam(TEAM_COLOR[team]);
      this.team = team;
      this.weapon = -1; // re-pose arms with the new sleeve colour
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

  flash(): void {
    this.model.flash();
  }

  swing(): void {
    this.model.swing();
  }

  /** `offset` is the hit point relative to the player's feet in world axes. */
  addSplat(offset: THREE.Vector3, color: number): void {
    const yaw = this.model.root.rotation.y;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // world offset -> model-local (the model is rotated by yaw about Y)
    this.model.addSplat(new THREE.Vector3(offset.x * c - offset.z * s, offset.y, offset.x * s + offset.z * c), color);
  }

  pose(s: Sample, dt: number): void {
    this.root.visible = s.alive;
    if (!s.alive) {
      if (this.wasAlive) this.model.clearSplats(); // a fresh spawn is clean
      this.wasAlive = false;
      return;
    }
    this.wasAlive = true;
    this.root.position.set(s.x, s.y, s.z);
    this.model.root.rotation.y = s.yaw;
    if (s.weapon !== this.weapon) {
      this.weapon = s.weapon;
      this.model.setWeapon(s.weapon, paintColor(this.team, this.id));
    }
    this.model.update({ pitch: s.pitch, crouched: s.crouched, speed: Math.hypot(s.vx, s.vz), onGround: s.onGround }, dt);
    this.label.position.y = (s.crouched ? MOVE.crouchHeight : MOVE.standHeight) + 22;
  }

  get position(): THREE.Vector3 { return this.root.position; }
  get yaw(): number { return this.model.root.rotation.y; }
  get alive(): boolean { return this.root.visible; }

  dispose(): void {
    this.model.dispose();
    (this.label.material as THREE.SpriteMaterial).map?.dispose();
    this.label.material.dispose();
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
        view = new RemoteView(id, info.name, info.team);
        this.views.set(id, view);
        this.scene.add(view.root);
      }
      view.setIdentity(info.name, info.team);
      const pose = sampleAt(buf, renderTime);
      view.pose(pose, dt);
      if (pose.alive) onPose?.(id, pose);
    }
  }

  flash(id: number): void {
    this.views.get(id)?.flash();
  }

  swing(id: number): void {
    this.views.get(id)?.swing();
  }

  addSplat(id: number, dx: number, dy: number, dz: number, color: number): void {
    this.views.get(id)?.addSplat(new THREE.Vector3(dx, dy, dz), color);
  }

  /** World position of a remote player's view mesh, if it exists. */
  positionOf(id: number): THREE.Vector3 | null {
    return this.views.get(id)?.position ?? null;
  }

  ids(): number[] {
    return [...this.views.keys()];
  }

  /** Current interpolated position, facing and life of every remote player. Callers must filter by team. */
  mapEntries(): { id: number; x: number; z: number; yaw: number; alive: boolean }[] {
    return [...this.views.values()].map((v) => ({ id: v.id, x: v.position.x, z: v.position.z, yaw: v.yaw, alive: v.alive }));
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
