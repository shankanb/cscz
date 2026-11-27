import * as THREE from 'three';
import type { MapDef, Prop } from '../shared/map';
import { getTextures } from './textures';
import { worldAlignUVs } from './uvtile';

const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o);

function shadowed<T extends THREE.Object3D>(o: T, cast = true, receive = true): T {
  o.traverse((c) => { if ((c as THREE.Mesh).isMesh) { c.castShadow = cast; c.receiveShadow = receive; } });
  return o;
}

/** Oil drum, pottery, beams, roofs, doors, windows and awnings from the map's prop list. */
export function buildProps(scene: THREE.Scene, map: MapDef): void {
  const tex = getTextures();
  const wood = std({ map: tex.crate, color: 0xc9b08a, roughness: 0.85, metalness: 0 });
  const darkWood = std({ color: 0x3d2a18, roughness: 0.9, metalness: 0 });
  const roofMat = new THREE.MeshLambertMaterial({ map: tex.walls[1] });
  const barrelMats = tex.barrels.map((t) => std({ map: t, roughness: 0.5, metalness: 0.45 }));
  const barrelLid = std({ color: 0x2b2b2b, roughness: 0.5, metalness: 0.7 });
  const vaseMat = std({ map: tex.vase, roughness: 0.75, metalness: 0 });
  const doorMats = tex.doors.map((t) => std({ map: t, roughness: 0.8, metalness: 0.05 }));
  const windowMats = tex.windows.map((t) => std({ map: t, roughness: 0.9, metalness: 0 }));
  const awningMats = tex.awnings.map((t) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return std({ map: t, roughness: 1, metalness: 0, side: THREE.DoubleSide });
  });

  const vaseProfile = [[0, 0], [9, 0], [13, 6], [14.5, 14], [12, 24], [7, 29], [6.5, 33], [8.5, 35], [8, 36], [0, 36]]
    .map(([r, y]) => new THREE.Vector2(r! * (14 / 14.5), y! * (34 / 36)));
  const vaseGeo = new THREE.LatheGeometry(vaseProfile, 20);

  const place = (p: Prop): THREE.Object3D | null => {
    switch (p.type) {
      case 'barrel': {
        const g = new THREE.CylinderGeometry(p.sx, p.sx * 1.03, p.sy, 22);
        const m = new THREE.Mesh(g, [barrelMats[p.variant % barrelMats.length]!, barrelLid, barrelLid]);
        m.position.set(p.x, p.sy / 2, p.z);
        m.rotation.y = (p.x * 0.013 + p.z * 0.007) % (Math.PI * 2);
        return shadowed(m);
      }
      case 'vase': {
        const m = new THREE.Mesh(vaseGeo, vaseMat);
        m.position.set(p.x, 0, p.z);
        return shadowed(m);
      }
      case 'beam': {
        const g = new THREE.BoxGeometry(p.sx, p.sy, p.sz);
        worldAlignUVs(g, p, 128);
        const m = new THREE.Mesh(g, wood);
        m.position.set(p.x, p.y, p.z);
        return shadowed(m);
      }
      case 'roof': {
        const g = new THREE.BoxGeometry(p.sx, p.sy, p.sz);
        worldAlignUVs(g, p, 256);
        const m = new THREE.Mesh(g, roofMat);
        m.position.set(p.x, p.y, p.z);
        return shadowed(m);
      }
      case 'door': {
        const door = doorMats[p.variant % doorMats.length]!;
        const m = new THREE.Mesh(new THREE.BoxGeometry(p.sx, p.sy, p.sz), [darkWood, darkWood, darkWood, darkWood, door, door]);
        m.position.set(p.x, p.y, p.z);
        m.rotation.y = p.yaw;
        return shadowed(m);
      }
      case 'window': {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(p.sx, p.sy), windowMats[p.variant % windowMats.length]!);
        const nx = Math.sin(p.yaw), nz = Math.cos(p.yaw);
        m.position.set(p.x + nx * 0.3, p.y, p.z + nz * 0.3);
        m.rotation.y = p.yaw;
        m.receiveShadow = true;
        return m;
      }
      case 'awning': {
        const group = new THREE.Group();
        const cloth = new THREE.Mesh(new THREE.BoxGeometry(p.sx, 2.5, p.sz), awningMats[p.variant % awningMats.length]!);
        cloth.position.set(0, 0, p.sz / 2);
        cloth.rotation.x = 0.3; // slopes down away from the wall
        group.add(cloth);
        // two poles at the outer corners, from the ground up to the cloth's lowered edge
        const edgeY = -Math.sin(0.3) * p.sz; // outer edge height relative to the group origin
        const len = Math.max(10, p.y + edgeY);
        for (const sx of [-1, 1]) {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, len, 8), darkWood);
          pole.position.set(sx * (p.sx / 2 - 3), -p.y + len / 2, p.sz - 2);
          group.add(pole);
        }
        group.position.set(p.x, p.y, p.z);
        group.rotation.y = p.yaw;
        return shadowed(group);
      }
    }
  };
  for (const p of map.props) {
    const o = place(p);
    if (o) scene.add(o);
  }

  // Different flooring laid over the sand
  for (const z of map.floorZones) {
    const t = (z.kind === 'paving' ? tex.paving : tex.earth).clone();
    t.needsUpdate = true;
    const w = z.maxX - z.minX, d = z.maxZ - z.minZ;
    t.repeat.set(w / 256, d / 256);
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshLambertMaterial({ map: t, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((z.minX + z.maxX) / 2, 0.06, (z.minZ + z.maxZ) / 2);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
}

/** Distant towers, domes and flat-roofed buildings beyond the walls, so looking up shows a desert town. */
export function buildSkyline(scene: THREE.Scene, map: MapDef): void {
  const tex = getTextures();
  const cx = map.width / 2, cz = map.depth / 2;
  const plaster = new THREE.MeshLambertMaterial({ map: tex.walls[1] });
  const domeMats = [0x2f8f94, 0xc79a3a, 0x3b6fb0].map((c) => std({ color: c, roughness: 0.4, metalness: 0.35 }));
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

  const building = (x: number, z: number, w: number, h: number, d: number, dome: number, spire: boolean) => {
    const g = new THREE.BoxGeometry(w, h, d);
    worldAlignUVs(g, { x, y: h / 2, z }, 256, 320);
    const b = new THREE.Mesh(g, plaster);
    b.position.set(x, h / 2, z);
    scene.add(b);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 30, 26, d + 30), plaster);
    trim.position.set(x, h + 13, z);
    scene.add(trim);
    if (dome >= 0) {
      const r = Math.min(w, d) * 0.46;
      const dm = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), domeMats[dome % domeMats.length]);
      dm.position.set(x, h + 26, z);
      scene.add(dm);
      if (spire) {
        const sp = new THREE.Mesh(new THREE.ConeGeometry(r * 0.1, r * 1.1, 10), domeMats[1]);
        sp.position.set(x, h + 26 + r + r * 0.4, z);
        scene.add(sp);
      }
    }
  };

  // a ring of landmarks around the map: tall minarets, domed halls, low flat-roofed houses
  const count = 16;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + rnd() * 0.25;
    const R = 4400 + rnd() * 1800;
    const x = cx + Math.cos(a) * R * 1.15, z = cz + Math.sin(a) * R;
    if (i % 4 === 0) building(x, z, 190 + rnd() * 60, 1700 + rnd() * 900, 190 + rnd() * 60, i % 3, true); // minaret
    else if (i % 4 === 1) building(x, z, 700 + rnd() * 300, 620 + rnd() * 380, 600 + rnd() * 300, i % 3, false); // domed hall
    else building(x, z, 600 + rnd() * 500, 380 + rnd() * 380, 500 + rnd() * 400, -1, false); // houses
  }
}
