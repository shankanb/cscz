import * as THREE from 'three';
import type { MapDef } from '../shared/map';
import { buildProps, buildSkyline } from './props';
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

/** World units covered by one repeat of each texture. Walls repeat once per full wall height (320). */
const TILE = { floor: 256, wall: 256, step: 256, crate: 128 } as const;
const WALL_TILE_V = 320;

export interface MapScene {
  /** Keep this centred on the camera every frame so the sky never gets closer. */
  sky: THREE.Mesh;
}

export function buildMapScene(scene: THREE.Scene, map: MapDef): MapScene {
  const tex = getTextures();
  const wallMats = tex.walls.map((t) => new THREE.MeshLambertMaterial({ map: t }));
  const mats: Record<string, THREE.Material> = {
    floor: new THREE.MeshLambertMaterial({ map: tex.floor }),
    step: new THREE.MeshLambertMaterial({ map: tex.stone }),
    crate: new THREE.MeshLambertMaterial({ map: tex.crate }),
  };

  for (const b of map.boxes) {
    if (b.kind === 'prop') continue; // drums and vases collide as boxes but are drawn by their own meshes (props.ts)
    const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
    const center = { x: b.min[0] + sx / 2, y: b.min[1] + sy / 2, z: b.min[2] + sz / 2 };
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    worldAlignUVs(geo, center, TILE[b.kind], b.kind === 'wall' ? WALL_TILE_V : TILE[b.kind]);
    // walls alternate between brick, plaster and plaster-over-brick by where they stand
    const wallVariant = Math.abs(Math.floor(center.x / 384) * 7 + Math.floor(center.z / 384) * 13) % wallMats.length;
    const mesh = new THREE.Mesh(geo, b.kind === 'wall' ? wallMats[wallVariant]! : mats[b.kind]);
    mesh.position.set(center.x, center.y, center.z);
    mesh.castShadow = b.kind !== 'floor';
    mesh.receiveShadow = true;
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

  buildProps(scene, map); // barrels, doors, windows, awnings, roofs, flooring
  buildSkyline(scene, map); // distant desert town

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
  // Sun with soft shadows covering the whole map (walls shade the floor; players cast shadows too).
  const cx = map.width / 2, cz = map.depth / 2;
  const sun = new THREE.DirectionalLight(0xfff0d0, 2.1);
  sun.position.set(cx - 2600, 3400, cz + 1800);
  sun.target.position.set(cx, 0, cz);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const half = Math.max(map.width, map.depth) * 0.62;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 100, far: 9000 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 1.2;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  return { sky };
}
