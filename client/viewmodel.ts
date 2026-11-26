import * as THREE from 'three';
import { WEAPON_LIST } from '../shared/weapons';
import { getTextures } from './textures';

/** First-person weapon model, drawn in its own scene on top of the world (never clips into walls). */
export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.1, 200);
  private readonly root = new THREE.Group();
  private readonly flashMesh: THREE.Mesh;
  private weapon = -1;
  private kickZ = 0;
  private kickPitch = 0;
  private flashTime = 0;
  private bob = 0;

  constructor() {
    this.scene.add(this.root);
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.4));
    const sun = new THREE.DirectionalLight(0xfff2d8, 1.6);
    sun.position.set(-2, 3, 1);
    this.scene.add(sun);
    this.flashMesh = new THREE.Mesh(
      new THREE.BoxGeometry(2.5, 2.5, 3),
      new THREE.MeshBasicMaterial({ color: 0xffe9a0 }),
    );
    this.flashMesh.visible = false;
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setWeapon(index: number): void {
    if (index === this.weapon) return;
    this.weapon = index;
    this.root.clear();
    const def = WEAPON_LIST[index];
    if (!def) return;
    const [w, h, len] = def.size;
    const metal = getTextures().metal;
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, len), new THREE.MeshLambertMaterial({ color: def.color, map: metal }));
    body.position.z = -len / 2;
    const hand = new THREE.Mesh(new THREE.BoxGeometry(w + 2, h + 1, 7), new THREE.MeshLambertMaterial({ color: 0xd9b48f }));
    hand.position.set(0, -h * 0.4, -len * 0.45);
    this.root.add(body, hand);
    if (def.magSize > 0) {
      const barrel = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, len * 0.35), new THREE.MeshLambertMaterial({ color: 0x1b1b1b }));
      barrel.position.set(0, h * 0.2, -len - len * 0.12);
      this.root.add(barrel);
      this.flashMesh.position.set(0, h * 0.2, -len - len * 0.35);
      this.root.add(this.flashMesh);
    }
    if (def.scope) {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 12, 10), new THREE.MeshLambertMaterial({ color: 0x151515 }));
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, h * 0.75, -len * 0.45);
      this.root.add(scope);
    }
    if (def.magSize === 0) this.root.rotation.set(0.2, 0.3, 0.9);
    else this.root.rotation.set(0, 0, 0);
  }

  kick(strength = 1): void {
    this.kickZ = Math.min(this.kickZ + 1.6 * strength, 4);
    this.kickPitch = Math.min(this.kickPitch + 0.05 * strength, 0.15);
    this.flashTime = 0.045;
  }

  /**
   * reload01 / draw01: 0..1 progress of reload / weapon draw (1 = finished).
   * Smoothly bobs with speed and dips for reload and draw.
   */
  update(dt: number, speed: number, onGround: boolean, reload01: number, draw01: number, visible: boolean): void {
    this.root.visible = visible;
    this.kickZ *= Math.exp(-dt * 16);
    this.kickPitch *= Math.exp(-dt * 14);
    this.flashTime = Math.max(0, this.flashTime - dt);
    this.flashMesh.visible = this.flashTime > 0;

    this.bob += dt * (4 + speed * 0.03);
    const amp = onGround ? Math.min(1, speed / 250) : 0;
    const bx = Math.sin(this.bob) * 0.35 * amp;
    const by = Math.abs(Math.cos(this.bob)) * 0.4 * amp;

    const reloadDip = reload01 > 0 && reload01 < 1 ? Math.sin(reload01 * Math.PI) * 7 : 0;
    const drawDip = draw01 < 1 ? (1 - draw01) * 9 : 0;
    this.root.position.set(5.5 + bx, -6.5 - by - reloadDip - drawDip, -17 + this.kickZ);
    const melee = WEAPON_LIST[this.weapon]?.magSize === 0;
    if (!melee) this.root.rotation.x = this.kickPitch + (reloadDip > 0 ? reloadDip * 0.05 : 0);
  }
}
