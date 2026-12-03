import * as THREE from 'three';

/**
 * Alan Wake-inspired handheld flashlight attached to the camera,
 * featuring soft cone projection and boost mode.
 */
export class FlashlightSystem {
  readonly light: THREE.SpotLight;
  readonly target: THREE.Object3D;

  private enabled = true;
  private boosted = false;
  private readonly dir = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly downOffset = new THREE.Vector3(0, -0.22, 0);

  constructor(scene: THREE.Scene) {
    this.light = new THREE.SpotLight('#fff4dc', 42, 65, Math.PI / 5.6, 0.52, 1.35);
    this.light.name = 'DuMalFlashlight';
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.bias = -0.0004;

    this.target = new THREE.Object3D();
    this.target.name = 'DuMalFlashlightTarget';
    this.light.target = this.target;

    scene.add(this.light);
    scene.add(this.target);
    this.applySettings();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isBoosted(): boolean {
    return this.boosted;
  }

  setEnabled(value: boolean): void {
    this.enabled = value;
    this.applySettings();
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    this.applySettings();
    return this.enabled;
  }

  setBoosted(value: boolean): void {
    this.boosted = value;
    this.applySettings();
  }

  update(camera: THREE.Camera): void {
    if (!this.enabled) return;

    camera.getWorldDirection(this.dir);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);

    // Slight right/down shoulder offset for natural handheld feel
    this.light.position
      .copy(camera.position)
      .addScaledVector(this.right, 0.35)
      .add(this.downOffset);

    this.target.position.copy(this.light.position).addScaledVector(this.dir, 14);
  }

  private applySettings(): void {
    this.light.visible = this.enabled;
    this.light.intensity = this.boosted ? 95 : 42;
    this.light.angle = this.boosted ? Math.PI / 8.5 : Math.PI / 5.4;
    this.light.distance = this.boosted ? 90 : 62;
  }

  dispose(): void {
    this.light.shadow.dispose();
    this.light.dispose();
    this.light.removeFromParent();
    this.target.removeFromParent();
  }
}
