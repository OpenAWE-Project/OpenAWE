import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type CameraControlMode = 'orbit' | 'free';

/**
 * Dual-mode camera controller combining Three.js OrbitControls with
 * DuMalEngine / OpenAWE native Free-Fly controls:
 * - WASD: move horizontally
 * - R / F: move up / down
 * - T / G: increase / decrease movement speed
 * - Arrow keys or Right-Mouse Drag: look around
 * - Shift: sprint multiplier
 */
export class FreeCameraController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly domElement: HTMLElement;
  private readonly orbit: OrbitControls;

  private mode: CameraControlMode = 'orbit';
  private moveSpeed = 12;
  private lookSpeed = 1.6;
  private yaw = 0;
  private pitch = 0;
  private isDraggingLook = false;
  private lastPointer = { x: 0, y: 0 };

  private readonly keys = new Set<string>();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly moveDelta = new THREE.Vector3();
  private readonly lookEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: () => void;

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.domElement = domElement;

    this.orbit = new OrbitControls(camera, domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.06;
    this.orbit.maxDistance = 180;
    this.orbit.minDistance = 1.5;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.target.set(0, 2.5, 0);

    this.syncEulerFromCamera();

    this.onKeyDownBound = this.onKeyDown.bind(this);
    this.onKeyUpBound = this.onKeyUp.bind(this);
    this.onBlurBound = () => this.keys.clear();
    this.onPointerDownBound = this.onPointerDown.bind(this);
    this.onPointerMoveBound = this.onPointerMove.bind(this);
    this.onPointerUpBound = this.onPointerUp.bind(this);

    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('blur', this.onBlurBound);
    domElement.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
  }

  getMode(): CameraControlMode {
    return this.mode;
  }

  getMoveSpeed(): number {
    return this.moveSpeed;
  }

  setMode(mode: CameraControlMode): void {
    if (this.mode === mode) return;
    this.mode = mode;

    if (mode === 'free') {
      this.orbit.enabled = false;
      this.syncEulerFromCamera();
    } else {
      const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.orbit.target.copy(this.camera.position).addScaledVector(lookDir, 12);
      this.orbit.enabled = true;
      this.orbit.update();
    }
  }

  setTarget(x: number, y: number, z: number): void {
    this.orbit.target.set(x, y, z);
    this.orbit.update();
    this.syncEulerFromCamera();
  }

  focusOnObject(object: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const dist = maxDim * 1.85;

    this.camera.position.set(center.x + dist * 0.75, center.y + dist * 0.45, center.z + dist * 0.9);
    this.orbit.target.copy(center);
    this.camera.lookAt(center);
    this.orbit.update();
    this.syncEulerFromCamera();
  }

  update(deltaTime: number): void {
    if (this.mode === 'orbit') {
      this.orbit.update();
      return;
    }

    // Arrow key look (matches OpenAWE keyboard camera)
    const lookDelta = this.lookSpeed * deltaTime;
    if (this.keys.has('ArrowLeft')) this.yaw += lookDelta;
    if (this.keys.has('ArrowRight')) this.yaw -= lookDelta;
    if (this.keys.has('ArrowUp')) this.pitch += lookDelta;
    if (this.keys.has('ArrowDown')) this.pitch -= lookDelta;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -Math.PI * 0.48, Math.PI * 0.48);

    this.lookEuler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this.lookEuler);

    // Movement speed adjustment (T/G)
    if (this.keys.has('KeyT')) this.moveSpeed = Math.min(80, this.moveSpeed + 18 * deltaTime);
    if (this.keys.has('KeyG')) this.moveSpeed = Math.max(2, this.moveSpeed - 18 * deltaTime);

    this.camera.getWorldDirection(this.forward);
    this.right.crossVectors(this.forward, this.up).normalize();

    this.moveDelta.set(0, 0, 0);
    if (this.keys.has('KeyW')) this.moveDelta.add(this.forward);
    if (this.keys.has('KeyS')) this.moveDelta.sub(this.forward);
    if (this.keys.has('KeyD')) this.moveDelta.add(this.right);
    if (this.keys.has('KeyA')) this.moveDelta.sub(this.right);
    if (this.keys.has('KeyR') || this.keys.has('Space')) this.moveDelta.y += 1;
    if (this.keys.has('KeyF') || this.keys.has('ControlLeft')) this.moveDelta.y -= 1;

    if (this.moveDelta.lengthSq() > 0) {
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2.2 : 1.0;
      this.moveDelta.normalize().multiplyScalar(this.moveSpeed * sprint * deltaTime);
      this.camera.position.add(this.moveDelta);
    }
  }

  private syncEulerFromCamera(): void {
    const euler = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    this.yaw = euler.y;
    this.pitch = euler.x;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    this.keys.add(e.code);
  }

  private onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  private onPointerDown(e: PointerEvent): void {
    if (this.mode !== 'free') return;
    if (e.button === 0 || e.button === 2) {
      this.isDraggingLook = true;
      this.lastPointer = { x: e.clientX, y: e.clientY };
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.isDraggingLook || this.mode !== 'free') return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer = { x: e.clientX, y: e.clientY };

    this.yaw -= dx * 0.0042;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0042, -Math.PI * 0.48, Math.PI * 0.48);
  }

  private onPointerUp(): void {
    this.isDraggingLook = false;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('blur', this.onBlurBound);
    this.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    this.orbit.dispose();
  }
}
