import * as THREE from 'three';
import type { MapDef } from '../shared/map';
import { getTextures } from './textures';
import { worldAlignUVs } from './uvtile';

function labelSprite(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.font = 'bold 110px Arial';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.strokeStyle = '#000';
  g.strokeText(text, 64, 70);
  g.fillStyle = color;
  g.fillText(text, 64, 70);
  const mat = new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(200, 200, 1);
  return s;
}

/** World units covered by one repeat of each texture. */
const TILE = { floor: 256, wall: 256, step: 256, crate: 128 } as const;

export interface MapScene {
  /** Keep this centred on the camera every frame so the sky never gets closer. */
  sky: THREE.Mesh;
}

export function buildMapScene(scene: THREE.Scene, map: MapDef): MapScene {
  const tex = getTextures();
  const mats: Record<string, THREE.Material> = {
    floor: new THREE.MeshLambertMaterial({ map: tex.floor }),
    wall: new THREE.MeshLambertMaterial({ map: tex.wall }),
    step: new THREE.MeshLambertMaterial({ map: tex.stone }),
    crate: new THREE.MeshLambertMaterial({ map: tex.crate }),
  };

  for (const b of map.boxes) {
    const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
    const center = { x: b.min[0] + sx / 2, y: b.min[1] + sy / 2, z: b.min[2] + sz / 2 };
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    worldAlignUVs(geo, center, TILE[b.kind]);
    const mesh = new THREE.Mesh(geo, mats[b.kind]);
    mesh.position.set(center.x, center.y, center.z);
    scene.add(mesh);
  }

  // Bomb site markers: floor decal + floating letter
  const colors: Record<string, [number, string]> = { A: [0xff7733, '#ff9955'], B: [0x3399ff, '#66b3ff'] };
  for (const s of map.sites) {
    const [hex, css] = colors[s.name] ?? [0xffffff, '#fff'];
    const w = s.maxX - s.minX, d = s.maxZ - s.minZ;
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.16, depthWrite: false }),
    );
    decal.rotation.x = -Math.PI / 2;
    decal.position.set((s.minX + s.maxX) / 2, 0.5, (s.minZ + s.maxZ) / 2);
    scene.add(decal);
    const label = labelSprite(s.name, css);
    label.position.set((s.minX + s.maxX) / 2, 200, (s.minZ + s.maxZ) / 2);
    scene.add(label);
  }

  // Sky dome (not affected by fog) + lighting
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(14000, 32, 16),
    new THREE.MeshBasicMaterial({ map: tex.sky, side: THREE.BackSide, fog: false, depthWrite: false }),
  );
  sky.renderOrder = -1;
  scene.add(sky);

  scene.background = new THREE.Color(0xc7d6e4);
  scene.fog = new THREE.Fog(0xcfd9df, 3000, 8500);
  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x9a8458, 1.55));
  const sun = new THREE.DirectionalLight(0xfff0d0, 1.9);
  sun.position.set(-1500, 3000, 1000);
  scene.add(sun);
  return { sky };
}
