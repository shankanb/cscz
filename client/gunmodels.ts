import * as THREE from 'three';
import type { WeaponId } from '../shared/weapons';

/**
 * Procedural paintball markers. Every gun points down -Z with its origin at the rear of the receiver.
 * They are built from primitives (barrels, hoppers full of paint, air tanks, grips, scopes) and use
 * physically-based materials so they pick up the scene's reflections.
 */
export interface GunModel {
  group: THREE.Group;
  /** Where paint leaves the barrel (gun space). */
  muzzle: THREE.Vector3;
  /** Where the shooting hand holds the grip, and where the support hand holds the gun (gun space). */
  gripR: THREE.Vector3;
  gripL: THREE.Vector3;
}

const std = (color: number, metalness: number, roughness: number) =>
  new THREE.MeshStandardMaterial({ color, metalness, roughness });

const MAT = {
  black: std(0x1b1d20, 0.65, 0.4),
  dark: std(0x3a3f45, 0.85, 0.32),
  steel: std(0xa6adb4, 0.95, 0.2),
  polymer: std(0x26292c, 0.05, 0.62),
  olive: std(0x3b4636, 0.05, 0.65),
  wood: std(0x6e4a28, 0.0, 0.55),
  rubber: std(0x101010, 0.0, 0.92),
  glass: new THREE.MeshStandardMaterial({ color: 0xcfe8ff, metalness: 0, roughness: 0.08, transparent: true, opacity: 0.32 }),
  lens: new THREE.MeshStandardMaterial({ color: 0x2a6bd6, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.8 }),
};
const ACCENT: Record<string, THREE.MeshStandardMaterial> = {};
const accent = (hex: number) => (ACCENT[hex] ??= std(hex, 0.75, 0.3));
const ballMats = new Map<number, THREE.MeshStandardMaterial>();
const ball = (hex: number) => {
  let m = ballMats.get(hex);
  if (!m) ballMats.set(hex, (m = new THREE.MeshStandardMaterial({ color: hex, metalness: 0, roughness: 0.25 })));
  return m;
};

type Mat = THREE.Material;
const put = (m: THREE.Mesh, x: number, y: number, z: number, rx = 0) => {
  m.position.set(x, y, z);
  m.rotation.x = rx;
  return m;
};
/** Cylinder along the Z axis. */
const cyl = (r: number, len: number, mat: Mat, x = 0, y = 0, z = 0, r2?: number) => {
  const g = new THREE.CylinderGeometry(r, r2 ?? r, len, 18);
  g.rotateX(Math.PI / 2);
  return put(new THREE.Mesh(g, mat), x, y, z);
};
const box = (w: number, h: number, l: number, mat: Mat, x = 0, y = 0, z = 0, rx = 0) =>
  put(new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat), x, y, z, rx);
const ring = (r: number, mat: Mat, x: number, y: number, z: number) => cyl(r, 0.35, mat, x, y, z);

/** A hopper / pod full of paint: clear shell, coloured mass, a few visible balls, dark lid. */
function hopper(radius: number, height: number, ballHex: number, x: number, y: number, z: number): THREE.Group {
  const g = new THREE.Group();
  const shell = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.92, height, 20), MAT.glass);
  const fill = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.86, radius * 0.8, height * 0.86, 18), ball(ballHex));
  fill.position.y = -height * 0.04;
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.02, radius * 1.02, height * 0.1, 20), MAT.black);
  lid.position.y = height * 0.5;
  g.add(fill, shell, lid);
  const bg = new THREE.SphereGeometry(Math.max(0.35, radius * 0.13), 8, 6);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2, rr = radius * 0.55 * (i % 2 ? 1 : 0.55);
    const b = new THREE.Mesh(bg, ball(ballHex));
    b.position.set(Math.cos(a) * rr, height * 0.43 - (i % 3) * 0.2, Math.sin(a) * rr);
    g.add(b);
  }
  g.position.set(x, y, z);
  return g;
}

/** Cylindrical tank with a regulator, along Z. */
function tank(r: number, len: number, hex: number, x: number, y: number, z: number): THREE.Group {
  const g = new THREE.Group();
  g.add(cyl(r, len, accent(hex)));
  g.add(cyl(r * 0.45, len * 0.22, MAT.steel, 0, 0, -len * 0.6)); // valve
  g.add(cyl(r * 0.75, 0.5, MAT.black, 0, 0, len * 0.5 + 0.2)); // cap
  g.add(ring(r * 1.03, MAT.black, 0, 0, -len * 0.18));
  g.add(ring(r * 1.03, MAT.black, 0, 0, len * 0.25));
  g.position.set(x, y, z);
  return g;
}

export function buildGun(id: WeaponId, ballHex = 0xff7a1a): GunModel {
  const g = new THREE.Group();
  let muzzle = new THREE.Vector3(0, 0.3, -12);
  let gripR = new THREE.Vector3(0, -3, -1);
  let gripL = new THREE.Vector3(0, -2, -7);

  switch (id) {
    case 'pistol': {
      // a compact polymer-frame pistol marker: slide on a frame, CO2 and a stick of paint in the grip
      g.add(box(1.55, 1.9, 8.6, MAT.dark, 0, 0.55, -4.5)); // slide
      g.add(box(1.35, 0.5, 8.4, MAT.black, 0, 1.55, -4.5)); // slide top flat
      for (let i = 0; i < 6; i++) g.add(box(1.62, 1.5, 0.18, MAT.black, 0, 0.6, -0.9 - i * 0.42)); // rear serrations
      g.add(box(1.5, 1.5, 7.4, MAT.polymer, 0, -0.95, -4.0)); // frame
      g.add(box(1.0, 0.35, 2.4, MAT.black, 0, -1.55, -7.9)); // accessory rail
      g.add(cyl(0.5, 3.4, MAT.steel, 0, 0.55, -10.6)); // barrel poking out of the slide
      g.add(box(1.5, 5.4, 2.2, MAT.polymer, 0, -4.1, -0.5, -0.2)); // grip
      for (let i = 0; i < 4; i++) g.add(box(1.58, 0.25, 1.9, MAT.rubber, 0, -2.8 - i * 0.8, -0.35 - i * 0.16)); // grip texture
      g.add(box(1.5, 3.4, 2.0, MAT.glass, 0, -4.4, -0.75, -0.2)); // magazine window
      g.add(box(1.2, 3.0, 1.6, ball(ballHex), 0, -4.4, -0.75, -0.2)); // stick of paint
      g.add(box(1.7, 0.7, 2.7, MAT.black, 0, -7.0, -0.2, -0.2)); // magazine base plate
      g.add(box(0.2, 1.1, 3.0, MAT.black, 0, -2.0, -3.6)); // trigger guard
      g.add(box(2.3, 0.2, 0.2, MAT.black, 0, -2.6, -5.0));
      g.add(box(0.28, 1.2, 0.5, MAT.steel, 0, -1.7, -2.8, 0.25)); // trigger
      g.add(box(0.5, 0.55, 0.7, MAT.black, 0, 1.85, -9.2)); // front sight
      g.add(box(1.0, 0.55, 0.9, MAT.black, 0, 1.85, -0.9)); // rear sight
      muzzle = new THREE.Vector3(0, 0.55, -12.4);
      gripR = new THREE.Vector3(0, -3.6, -0.5);
      gripL = new THREE.Vector3(0.4, -3.2, -1.6);
      break;
    }
    case 'smg': {
      g.add(box(2.2, 3.0, 10, MAT.black, 0, 0, -5));
      g.add(box(0.8, 0.45, 9, MAT.dark, 0, 1.7, -5.5)); // top rail
      const shroud = cyl(0.98, 8, MAT.dark, 0, 0.1, -13);
      g.add(shroud);
      for (let i = 0; i < 4; i++) g.add(ring(1.03, MAT.black, 0, 0.1, -10.5 - i * 1.8));
      g.add(cyl(0.45, 3.2, MAT.steel, 0, 0.1, -18.4));
      g.add(hopper(2.4, 4.2, ballHex, 0, 4.3, -4.2));
      g.add(cyl(1.0, 1.8, MAT.black, 0, 2.2, -4.2, 1.4)); // feed neck
      g.add(box(1.3, 3.6, 1.5, MAT.polymer, 0, -2.9, -10.2)); // foregrip
      g.add(box(1.5, 4.8, 2.0, MAT.polymer, 0, -3.8, -1.4, -0.28)); // pistol grip
      g.add(tank(1.15, 7, 0xc0392b, 0, -1.2, -8.6));
      g.add(box(1.4, 2.4, 3.0, MAT.polymer, 0, -0.2, 1.4)); // stock stub
      muzzle = new THREE.Vector3(0, 0.1, -20.1);
      gripR = new THREE.Vector3(0, -4.4, -1.5);
      gripL = new THREE.Vector3(0, -4.4, -10.2);
      break;
    }
    case 'rifle': {
      g.add(box(2.4, 3.2, 11, MAT.black, 0, 0, -5.5));
      g.add(box(1.2, 0.5, 14, MAT.dark, 0, 1.9, -8)); // top rail
      g.add(cyl(1.5, 12, MAT.polymer, 0, 0.1, -17));
      for (let i = 0; i < 5; i++) g.add(ring(1.55, MAT.black, 0, 0.1, -12.5 - i * 2.2));
      g.add(cyl(0.5, 9, MAT.steel, 0, 0.1, -27));
      g.add(cyl(0.75, 2.4, MAT.dark, 0, 0.1, -32)); // muzzle brake
      g.add(box(2.0, 4.2, 9, MAT.polymer, 0, -0.8, 9.5)); // stock
      g.add(box(2.1, 4.8, 0.9, MAT.rubber, 0, -0.8, 14.2)); // buttpad
      g.add(box(1.5, 4.8, 2.0, MAT.polymer, 0, -3.9, -1.6, -0.3)); // grip
      const pod = box(2.0, 5.6, 3.2, MAT.glass, 0, -3.6, -8.4);
      g.add(pod, box(1.5, 5.0, 2.6, ball(ballHex), 0, -3.6, -8.4)); // paint pod
      g.add(hopper(2.5, 4.4, ballHex, 0, 5.0, -3.6));
      g.add(cyl(1.0, 2.0, MAT.black, 0, 2.6, -3.6, 1.4));
      g.add(tank(1.7, 9, 0x1f6fd0, 0, -3.8, 7.2));
      g.add(box(0.3, 1.7, 0.4, MAT.black, 0, 2.3, -24)); // front sight
      g.add(box(1.0, 1.0, 0.8, MAT.black, 0, 2.3, -2)); // rear sight
      muzzle = new THREE.Vector3(0, 0.1, -33.4);
      gripR = new THREE.Vector3(0, -4.6, -1.8);
      gripL = new THREE.Vector3(0, -1.5, -17);
      break;
    }
    case 'shotgun': {
      g.add(box(2.4, 3.4, 9, MAT.polymer, 0, 0, -4.5));
      g.add(cyl(0.62, 22, MAT.steel, 0, 1.0, -20)); // barrel
      g.add(box(0.5, 0.4, 18, MAT.dark, 0, 1.75, -17)); // vent rib
      g.add(cyl(1.4, 16, MAT.glass, 0, -1.2, -16)); // feed tube
      g.add(cyl(1.0, 16, ball(ballHex), 0, -1.2, -16));
      g.add(cyl(1.85, 6, MAT.black, 0, -1.2, -17.5)); // pump sleeve
      for (let i = 0; i < 3; i++) g.add(ring(1.9, MAT.rubber, 0, -1.2, -15.8 - i * 1.6));
      g.add(box(2.0, 5.2, 10.5, MAT.wood, 0, -1.8, 9)); // stock
      g.add(box(2.1, 5.4, 0.8, MAT.rubber, 0, -1.8, 14.5));
      g.add(tank(1.5, 8, 0xd4a017, 0, -3.4, 2.5));
      g.add(box(0.3, 1.0, 0.4, MAT.steel, 0, 2.1, -30));
      muzzle = new THREE.Vector3(0, 1.0, -31.6);
      gripR = new THREE.Vector3(0, -3.6, -0.6);
      gripL = new THREE.Vector3(0, -3.3, -17.5);
      break;
    }
    case 'sniper': {
      g.add(box(2.4, 3.4, 12, MAT.dark, 0, 0, -6));
      g.add(cyl(0.58, 24, MAT.steel, 0, 0.2, -24));
      g.add(cyl(1.05, 7, MAT.black, 0, 0.2, -38.5)); // suppressor
      for (let i = 0; i < 3; i++) g.add(ring(1.1, MAT.dark, 0, 0.2, -36 - i * 2.4));
      // bolt
      g.add(cyl(0.42, 2.4, MAT.steel, 2.0, 0.9, -5.2));
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 3.4, 8), MAT.steel);
      handle.rotation.z = Math.PI / 2;
      handle.position.set(3.4, 0.9, -5.2);
      g.add(handle, put(new THREE.Mesh(new THREE.SphereGeometry(0.7, 12, 10), MAT.black), 5.2, 0.9, -5.2));
      // scope
      g.add(cyl(1.25, 12, MAT.black, 0, 3.7, -7));
      g.add(cyl(1.75, 2.4, MAT.black, 0, 3.7, -13.4, 1.3)); // objective bell
      g.add(cyl(1.5, 2.2, MAT.black, 0, 3.7, -0.6, 1.25)); // eyepiece
      g.add(cyl(1.45, 0.15, MAT.lens, 0, 3.7, -14.6));
      g.add(cyl(1.2, 0.15, MAT.lens, 0, 3.7, 0.5));
      g.add(box(0.9, 1.9, 1.3, MAT.dark, 0, 2.2, -4));
      g.add(box(0.9, 1.9, 1.3, MAT.dark, 0, 2.2, -10));
      g.add(box(2.4, 5.0, 13, MAT.olive, 0, -0.9, 12.5)); // stock
      g.add(box(2.2, 1.6, 5.5, MAT.rubber, 0, 2.0, 9.5)); // cheek rest
      g.add(box(2.5, 5.4, 0.9, MAT.rubber, 0, -0.9, 19.2));
      g.add(box(1.5, 4.6, 2.0, MAT.polymer, 0, -3.8, -0.8, -0.28));
      g.add(box(1.5, 4.2, 2.8, MAT.glass, 0, -3.3, -6.6), box(1.2, 3.6, 2.3, ball(ballHex), 0, -3.3, -6.6));
      g.add(tank(1.7, 10, 0x2e7d32, 0, -4.2, 11));
      for (const sx of [-1.4, 1.4]) { // folded bipod
        const leg = cyl(0.25, 9, MAT.dark, sx, -2.0, -18);
        leg.rotation.y = sx * 0.02;
        g.add(leg);
      }
      muzzle = new THREE.Vector3(0, 0.2, -42.2);
      gripR = new THREE.Vector3(0, -4.4, -0.8);
      gripL = new THREE.Vector3(0, -2.2, -14);
      break;
    }
    case 'knife': {
      // a foam tagging paddle
      g.add(cyl(0.9, 6.5, MAT.rubber, 0, 0, -1));
      g.add(box(8, 1.3, 10.5, accent(0xe74c3c), 0, 0, -9.5));
      g.add(box(8.4, 0.8, 11, MAT.black, 0, 0, -9.5));
      g.add(box(7.4, 1.5, 9.6, accent(0xe74c3c), 0, 0, -9.5));
      muzzle = new THREE.Vector3(0, 0, -15);
      gripR = new THREE.Vector3(0, 0, -1);
      gripL = new THREE.Vector3(0, 0, -1);
      break;
    }
  }
  return { group: g, muzzle, gripR, gripL };
}
