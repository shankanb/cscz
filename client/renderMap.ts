import * as THREE from 'three';
import type { MapDef } from '../shared/map';
import { CELL } from '../shared/map';

const COLORS: Record<string, number> = {
  floor: 0xc8b583,
  wall: 0xd9c9a0,
  step: 0xb9a878,
  crate: 0x8a6a40,
};

function gridTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#c8b583';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(90,70,40,0.35)';
  g.lineWidth = 2;
  g.strokeRect(1, 1, 126, 126);
  g.strokeStyle = 'rgba(90,70,40,0.12)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(64, 0); g.lineTo(64, 128); g.moveTo(0, 64); g.lineTo(128, 64);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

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

export function buildMapScene(scene: THREE.Scene, map: MapDef): void {
  const floorTex = gridTexture();
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x4a3c24, transparent: true, opacity: 0.55 });
  const mats = new Map<string, THREE.Material>();
  const material = (kind: string) => {
    let m = mats.get(kind);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color: COLORS[kind] ?? 0xffffff });
      mats.set(kind, m);
    }
    return m;
  };

  for (const b of map.boxes) {
    const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    let mat: THREE.Material = material(b.kind);
    if (b.kind === 'floor') {
      const t = floorTex.clone();
      t.needsUpdate = true;
      t.repeat.set(sx / CELL, sz / CELL);
      mat = new THREE.MeshLambertMaterial({ map: t });
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(b.min[0] + sx / 2, b.min[1] + sy / 2, b.min[2] + sz / 2);
    scene.add(mesh);
    if (b.kind !== 'floor') {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
      edges.position.copy(mesh.position);
      scene.add(edges);
    }
  }

  // Bomb site markers: floor decal + floating letter
  const colors: Record<string, [number, string]> = { A: [0xff7733, '#ff9955'], B: [0x3399ff, '#66b3ff'] };
  for (const s of map.sites) {
    const [hex, css] = colors[s.name] ?? [0xffffff, '#fff'];
    const w = s.maxX - s.minX, d = s.maxZ - s.minZ;
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.18, depthWrite: false }),
    );
    decal.rotation.x = -Math.PI / 2;
    decal.position.set((s.minX + s.maxX) / 2, 0.5, (s.minZ + s.maxZ) / 2);
    scene.add(decal);
    const label = labelSprite(s.name, css);
    label.position.set((s.minX + s.maxX) / 2, 200, (s.minZ + s.maxZ) / 2);
    scene.add(label);
  }

  // Lighting + sky
  scene.background = new THREE.Color(0x9fc4e8);
  scene.fog = new THREE.Fog(0x9fc4e8, 2500, 7000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a55, 1.5));
  const sun = new THREE.DirectionalLight(0xfff0d0, 1.8);
  sun.position.set(-1500, 3000, 1000);
  scene.add(sun);
}
