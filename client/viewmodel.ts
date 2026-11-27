import * as THREE from 'three';
import { WEAPON_LIST } from '../shared/weapons';
import { buildGun } from './gunmodels';
import { limb } from './playermodel';

const SLEEVE = new THREE.MeshStandardMaterial({ color: 0x3a4a5c, metalness: 0, roughness: 0.9 });
const GLOVE = new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0.05, roughness: 0.8 });
const ZERO = new THREE.Vector3();

/** First-person marker + gloved hands, drawn in its own scene on top of the world (never clips into walls). */
export class ViewModel {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.1, 300);
  private readonly root = new THREE.Group(); // bob, recoil kick, thrust
  private pivot = new THREE.Group(); // sits at the shooting hand: weapons rotate around the grip, not the camera
  private puff: THREE.Mesh | null = null;
  private weapon = -1;
  private ballHex = -1;
  private kickZ = 0;
  private kickPitch = 0;
  private puffTime = 0;
  private swingT = 0; // 0 = idle, otherwise 0..1 progress of a melee swing
  private bob = 0;

  constructor() {
    this.scene.add(this.root);
    this.scene.add(new THREE.HemisphereLight(0xdfeaff, 0x8a7a55, 1.1));
    const sun = new THREE.DirectionalLight(0xfff2d8, 2.0);
    sun.position.set(-2, 3, 1);
    this.scene.add(sun);
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** `ballHex` is the paint colour loaded in the hopper. */
  setWeapon(index: number, ballHex = 0xff7a1a): void {
    if (index === this.weapon && ballHex === this.ballHex) return;
    this.weapon = index;
    this.ballHex = ballHex;
    this.root.clear();
    this.puff = null;
    this.pivot = new THREE.Group();
    this.root.add(this.pivot);
    const def = WEAPON_LIST[index];
    if (!def) return;

    const gun = buildGun(def.id, ballHex);
    // The pivot sits at the shooting hand (low-right of centre); the gun hangs off it so its grip is the pivot point.
    this.pivot.position.set(7.2, -11.5, -21);
    gun.group.position.copy(gun.gripR).multiplyScalar(-1);
    this.pivot.add(gun.group);

    const handL = gun.gripL.clone().sub(gun.gripR); // support hand, relative to the pivot
    const gloveGeo = new THREE.BoxGeometry(3.6, 3.4, 5);
    for (const [hand, side] of [[ZERO, 1], [handL, -1]] as const) {
      const glove = new THREE.Mesh(gloveGeo, GLOVE);
      glove.position.copy(hand);
      const fingers = new THREE.Mesh(new THREE.BoxGeometry(3.7, 1.4, 3.2), GLOVE);
      fingers.position.copy(hand).add(new THREE.Vector3(0, 1.9, -0.8));
      // forearm runs back and down off the bottom of the screen
      const elbow = hand.clone().add(new THREE.Vector3(side * 5, -9, 14));
      const forearm = limb(hand.clone().add(new THREE.Vector3(0, -0.5, 2.5)), elbow, 2.5, SLEEVE);
      const cuff = limb(hand.clone().add(new THREE.Vector3(0, -0.5, 2)), hand.clone().add(new THREE.Vector3(side * 0.6, -1.4, 4.6)), 2.7, GLOVE);
      this.pivot.add(glove, fingers, forearm, cuff);
    }

    if (def.magSize > 0) {
      this.puff = new THREE.Mesh(
        new THREE.SphereGeometry(2.4, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false }),
      );
      this.puff.position.copy(gun.group.position).add(gun.muzzle);
      this.puff.visible = false;
      this.pivot.add(this.puff);
    }
  }

  /** Melee: sweep the paddle across the view. */
  swing(): void {
    this.swingT = 0.001;
  }

  kick(strength = 1): void {
    this.kickZ = Math.min(this.kickZ + 1.5 * strength, 4.5);
    this.kickPitch = Math.min(this.kickPitch + 0.045 * strength, 0.15);
    this.puffTime = 0.09;
    if (this.puff) {
      this.puff.visible = true;
      this.puff.scale.setScalar(0.7);
    }
  }

  /**
   * reload01 / draw01: 0..1 progress of reload / weapon draw (1 = finished).
   * Smoothly bobs with speed and dips for reload and draw.
   */
  update(dt: number, speed: number, onGround: boolean, reload01: number, draw01: number, visible: boolean): void {
    this.root.visible = visible;
    this.kickZ *= Math.exp(-dt * 16);
    this.kickPitch *= Math.exp(-dt * 14);

    if (this.puff && this.puffTime > 0) {
      this.puffTime -= dt;
      this.puff.scale.addScalar(dt * 22);
      (this.puff.material as THREE.MeshBasicMaterial).opacity = Math.max(0, this.puffTime * 6);
      if (this.puffTime <= 0) this.puff.visible = false;
    }

    this.bob += dt * (4 + speed * 0.03);
    const amp = onGround ? Math.min(1, speed / 250) : 0;
    const bx = Math.sin(this.bob) * 0.35 * amp;
    const by = Math.abs(Math.cos(this.bob)) * 0.4 * amp;

    const reloadDip = reload01 > 0 && reload01 < 1 ? Math.sin(reload01 * Math.PI) * 6 : 0;
    const drawDip = draw01 < 1 ? (1 - draw01) * 9 : 0;
    this.root.position.set(bx, -by - reloadDip - drawDip, this.kickZ);

    const melee = WEAPON_LIST[this.weapon]?.magSize === 0;
    if (!melee) {
      this.root.rotation.x = this.kickPitch + (reloadDip > 0 ? reloadDip * 0.05 : 0);
      this.pivot.rotation.set(0, 0, 0);
    } else {
      // resting pose (head raised), then a fast chop down and across, pivoting around the hand
      this.root.rotation.set(0, 0, 0);
      let k = 0;
      if (this.swingT > 0) {
        this.swingT += dt / 0.28;
        if (this.swingT >= 1) this.swingT = 0;
        else k = Math.sin(this.swingT * Math.PI);
      }
      this.pivot.rotation.set(0.75 - k * 1.7, 0.15 - k * 0.9, 0.3 - k * 0.7);
      this.root.position.z -= k * 5; // thrust forward with the swing
    }
  }
}
