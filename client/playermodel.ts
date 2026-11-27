import * as THREE from 'three';
import { MOVE } from '../shared/constants';
import { WEAPON_LIST } from '../shared/weapons';
import { buildGun } from './gunmodels';
import { getTextures } from './textures';

const fabric = (color: number, map?: THREE.Texture) =>
  new THREE.MeshStandardMaterial({ color, map, metalness: 0, roughness: 0.88 });

const SKIN = new THREE.MeshStandardMaterial({ color: 0xd9a98a, metalness: 0, roughness: 0.7 });
const GLOVE = fabric(0x15171a);
const PANTS = fabric(0x4b4a3c);
const VEST = new THREE.MeshStandardMaterial({ color: 0x23272b, metalness: 0.05, roughness: 0.7 });
const BOOT = new THREE.MeshStandardMaterial({ color: 0x131313, metalness: 0.1, roughness: 0.6 });
const MASK = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, metalness: 0.3, roughness: 0.45 });
const VISOR = new THREE.MeshStandardMaterial({ color: 0x1c3550, metalness: 0.6, roughness: 0.08, transparent: true, opacity: 0.82 });

/** Capsule stretched between two points (for arms). */
export function limb(a: THREE.Vector3, b: THREE.Vector3, radius: number, mat: THREE.Material): THREE.Mesh {
  const len = Math.max(0.1, a.distanceTo(b));
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, Math.max(0.1, len - radius * 2), 6, 12), mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return mesh;
}

export interface PoseInput { pitch: number; crouched: boolean; speed: number; onGround: boolean }

/**
 * A third-person paintball player built from primitives: mask + goggles, helmet, vest, gloves, boots,
 * a walk cycle, a crouch pose and arms that hold the current marker. 72 units tall standing, matching the hit boxes.
 */
export class PlayerModel {
  readonly root = new THREE.Group();
  private readonly upper = new THREE.Group(); // everything above the hips
  private readonly legs: [THREE.Group, THREE.Group];
  private readonly head = new THREE.Group();
  private readonly aim = new THREE.Group(); // shoulder pivot: arms + gun, pitches with the view
  private readonly teamMats: THREE.MeshStandardMaterial[] = [];
  private weaponIndex = -1;
  private puff: THREE.Mesh;
  private puffLeft = 0;
  private swingT = 0;
  private phase = Math.random() * 6;
  private readonly splats: THREE.Sprite[] = [];

  constructor(teamHex: number) {
    const tex = getTextures();
    const team = fabric(teamHex, tex.cloth);
    this.teamMats.push(team);
    const trim = fabric(teamHex);
    this.teamMats.push(trim);

    // legs (pivot at the hip)
    const mkLeg = (sx: number) => {
      const leg = new THREE.Group();
      leg.position.set(sx * 5.6, 34, 0);
      const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(5, 14, 6, 12), PANTS);
      thigh.position.y = -9.5;
      const shin = new THREE.Mesh(new THREE.CapsuleGeometry(4, 11, 6, 12), PANTS);
      shin.position.y = -24;
      const pad = new THREE.Mesh(new THREE.BoxGeometry(7.4, 6, 3), VEST);
      pad.position.set(0, -20.5, -3.6); // knee pad
      const boot = new THREE.Mesh(new THREE.BoxGeometry(7.6, 5.5, 13), BOOT);
      boot.position.set(0, -31.2, -1.8);
      leg.add(thigh, shin, pad, boot);
      return leg;
    };
    this.legs = [mkLeg(-1), mkLeg(1)];

    // upper body
    this.upper.position.y = 34;
    const hips = new THREE.Mesh(new THREE.BoxGeometry(16, 7, 11), PANTS);
    hips.position.y = 2;
    const belt = new THREE.Mesh(new THREE.BoxGeometry(16.6, 2.2, 11.6), VEST);
    belt.position.y = 5.6;
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(8.4, 10, 6, 14), team);
    torso.scale.z = 0.72;
    torso.position.y = 16;
    const vest = new THREE.Mesh(new THREE.BoxGeometry(17.6, 15, 11), VEST);
    vest.position.set(0, 17, 0.2);
    const chestPlate = new THREE.Mesh(new THREE.BoxGeometry(9, 8, 1.2), trim);
    chestPlate.position.set(0, 18.5, -5.9);
    this.upper.add(hips, belt, torso, vest, chestPlate);
    for (const sx of [-1, 1]) { // magazine / pod pouches
      const pouch = new THREE.Mesh(new THREE.BoxGeometry(4.2, 5.4, 2.4), MASK);
      pouch.position.set(sx * 4.8, 11.6, -6.3);
      this.upper.add(pouch);
    }
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(2.8, 3.2, 4, 10), SKIN);
    neck.position.y = 26.5;
    this.upper.add(neck);

    // head: face, mask, goggles, helmet
    this.head.position.set(0, 32, 0);
    const skull = new THREE.Mesh(new THREE.SphereGeometry(6, 18, 14), SKIN);
    const mask = new THREE.Mesh(new THREE.BoxGeometry(11.2, 7.4, 6.2), MASK);
    mask.position.set(0, 0.6, -4.2);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(10.4, 4.6, 0.8), VISOR);
    visor.position.set(0, 1.6, -7.4);
    const chinGuard = new THREE.Mesh(new THREE.BoxGeometry(8, 3.6, 3.4), MASK);
    chinGuard.position.set(0, -3.6, -4.4);
    const strap = new THREE.Mesh(new THREE.CylinderGeometry(6.3, 6.3, 2.2, 18), trim);
    strap.position.y = 1.6;
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(6.7, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), VEST);
    helmet.position.y = 1.6;
    const brim = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.7, 3.6), VEST);
    brim.position.set(0, 3.6, -6.2);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.5, 11), trim);
    stripe.position.set(0, 8.4, -0.2);
    this.head.add(skull, mask, visor, chinGuard, strap, helmet, brim, stripe);
    this.upper.add(this.head);

    this.upper.add(this.aim);
    this.aim.position.set(0, 26, 0);
    const spots = [-1, 1].map((sx) => {
      const shoulder = new THREE.Mesh(new THREE.SphereGeometry(4.6, 12, 10), team);
      shoulder.position.set(sx * 10.2, 0, 0);
      return shoulder;
    });
    this.aim.add(...spots);

    this.root.add(this.legs[0], this.legs[1], this.upper);
    this.puff = new THREE.Mesh(
      new THREE.SphereGeometry(2.2, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    this.puff.visible = false;
    this.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  }

  setTeam(hex: number): void {
    for (const m of this.teamMats) m.color.setHex(hex);
  }

  /** Swap the marker in the hands and re-pose the arms to its grips. */
  setWeapon(index: number, ballHex: number): void {
    if (index === this.weaponIndex) return;
    this.weaponIndex = index;
    // remove the old gun, arms and puff, keep the shoulders (first two children)
    while (this.aim.children.length > 2) this.aim.remove(this.aim.children[this.aim.children.length - 1]!);
    const def = WEAPON_LIST[index];
    if (!def) return;
    const gun = buildGun(def.id, ballHex);
    const handR = new THREE.Vector3(8, -5, -8);
    gun.group.position.copy(handR).sub(gun.gripR);
    gun.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    this.aim.add(gun.group);

    const handL = gun.group.position.clone().add(gun.gripL);
    const shoulderR = new THREE.Vector3(10.2, 0, 0), shoulderL = new THREE.Vector3(-10.2, 0, 0);
    const teamMat = this.teamMats[0]!;
    const arm = (shoulder: THREE.Vector3, hand: THREE.Vector3, side: number) => {
      const mid = shoulder.clone().add(hand).multiplyScalar(0.5);
      const reach = shoulder.distanceTo(hand);
      mid.y -= Math.max(2, 14 - reach * 0.3); // elbows drop
      mid.x += side * 3;
      const upperArm = limb(shoulder, mid, 3.3, teamMat);
      const foreArm = limb(mid, hand, 2.8, teamMat);
      const glove = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 5.5), GLOVE);
      glove.position.copy(hand);
      for (const m of [upperArm, foreArm, glove]) { m.castShadow = true; this.aim.add(m); }
    };
    arm(shoulderR, handR, 1);
    arm(shoulderL, handL, -1);

    // gas puff at the muzzle
    this.puff.position.copy(gun.group.position).add(gun.muzzle);
    this.aim.add(this.puff);
  }

  /** Melee swing: chop the arms down and across. */
  swing(): void {
    this.swingT = 0.001;
  }

  flash(): void {
    this.puffLeft = 0.07;
    this.puff.visible = true;
    this.puff.scale.setScalar(1);
  }

  /** Splat of paint on the body: `local` is relative to the model root (already yaw-corrected). */
  addSplat(local: THREE.Vector3, color: number): void {
    const t = getTextures().splats[Math.floor(Math.random() * 4)]!;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, color, transparent: true, depthWrite: false }));
    s.position.copy(local);
    s.scale.setScalar(13 + Math.random() * 8);
    this.root.add(s);
    this.splats.push(s);
    if (this.splats.length > 10) this.removeSplat(this.splats.shift()!);
  }

  clearSplats(): void {
    while (this.splats.length) this.removeSplat(this.splats.pop()!);
  }

  private removeSplat(s: THREE.Sprite): void {
    this.root.remove(s);
    s.material.dispose();
  }

  update(p: PoseInput, dt: number): void {
    const run = Math.min(1, p.speed / 250);
    const moving = p.onGround && p.speed > 20;
    if (moving) this.phase += dt * Math.max(4, p.speed * 0.05);
    const amp = moving ? 0.85 * run : 0;
    this.legs[0].rotation.x = Math.sin(this.phase) * amp;
    this.legs[1].rotation.x = -Math.sin(this.phase) * amp;
    if (!p.onGround) { // tuck the legs a little in the air
      this.legs[0].rotation.x = -0.5; this.legs[1].rotation.x = 0.35;
    }
    const crouch = p.crouched ? MOVE.standHeight - MOVE.crouchHeight : 0;
    const bob = moving ? Math.abs(Math.sin(this.phase)) * 0.9 * run : 0;
    this.upper.position.y = 34 - crouch + bob;
    for (const leg of this.legs) {
      leg.position.y = 34 - crouch;
      leg.scale.y = p.crouched ? 0.62 : 1;
      if (p.crouched) leg.rotation.x = -0.6; // knees forward
    }
    this.upper.rotation.x = p.crouched ? 0.15 : 0;
    let chop = 0;
    if (this.swingT > 0) {
      this.swingT += dt / 0.28;
      if (this.swingT >= 1) this.swingT = 0;
      else chop = Math.sin(this.swingT * Math.PI);
    }
    this.aim.rotation.x = p.pitch * 0.9 - chop * 1.1;
    this.aim.rotation.y = chop * 0.5;
    this.upper.rotation.y = chop * 0.35;
    this.head.rotation.x = p.pitch * 0.55;

    if (this.puffLeft > 0) {
      this.puffLeft -= dt;
      this.puff.scale.addScalar(dt * 18);
      (this.puff.material as THREE.MeshBasicMaterial).opacity = Math.max(0, this.puffLeft * 7);
      if (this.puffLeft <= 0) this.puff.visible = false;
    }
  }

  dispose(): void {
    this.clearSplats();
    // Shared module-level materials (fabric, skin, guns) are reused by every model: only per-model resources go.
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const m of this.teamMats) m.dispose();
    this.puff.geometry.dispose();
    (this.puff.material as THREE.Material).dispose();
  }
}
