import * as THREE from 'three';

/** The bomb on the ground: a charge pack with a display and a blinking light (dropped or planted). */
export class BombView {
  readonly root = new THREE.Group();
  private readonly led: THREE.Mesh;
  private readonly ledMat = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  private blink = 0;

  constructor() {
    const olive = new THREE.MeshStandardMaterial({ color: 0x4b5239, metalness: 0.2, roughness: 0.7 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x1c1d1f, metalness: 0.4, roughness: 0.5 });
    const body = new THREE.Mesh(new THREE.BoxGeometry(22, 7, 14), olive);
    body.position.y = 3.5;
    const strap = new THREE.Mesh(new THREE.BoxGeometry(23, 7.6, 3), dark);
    strap.position.set(-5, 3.5, 0);
    const strap2 = strap.clone();
    strap2.position.x = 5;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(9, 0.6, 5.5), dark);
    panel.position.set(0, 7.2, 0);
    const display = new THREE.Mesh(new THREE.BoxGeometry(7, 0.5, 3), new THREE.MeshBasicMaterial({ color: 0x35ff6a }));
    display.position.set(0, 7.6, 0);
    this.led = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), this.ledMat);
    this.led.position.set(8, 7.8, -4.5);
    this.root.add(body, strap, strap2, panel, display, this.led);
    this.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    this.root.visible = false;
  }

  show(x: number, z: number, planted: boolean): void {
    this.root.visible = true;
    this.root.position.set(x, 0, z);
    if (!planted) this.ledMat.color.setHex(0x883322);
  }

  hide(): void {
    this.root.visible = false;
  }

  /** `beepsPerSecond` follows the countdown, so the light and the sound speed up together. */
  update(dt: number, planted: boolean, beepsPerSecond: number): void {
    if (!this.root.visible || !planted) return;
    this.blink = (this.blink + dt * beepsPerSecond) % 1;
    this.ledMat.color.setHex(this.blink < 0.35 ? 0xff2a1a : 0x330a06);
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    });
  }
}
