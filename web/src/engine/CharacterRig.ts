import * as THREE from 'three';

/**
 * DuMalEngine — Character-Clips Skeletal Utilities, Two-Bone Analytic IK & Survival Collision/Camera
 * Unifies:
 * - luccacerfz/character-clips Mixamo bone indexing (`mixamorig:Bone` <-> `mixamorigBone`)
 * - Zero-GC Two-Bone Analytic Limb IK (`solveTwoBoneIK`) for Harries flashlight & weapon grips
 * - OpenResident / reevengi OBB & Circle collision sliding + Classic Fixed Camera Zone presets
 */

export interface ClassicCameraZone {
  name: string;
  offset: [number, number, number];
  fov: number;
  dutch: number;
}

export const CLASSIC_CAMERA_ZONES: ClassicCameraZone[] = [
  { name: 'Lanterna Baixa', offset: [3.4, 1.35, 4.2], fov: 50, dutch: -0.055 },
  { name: 'Ângulo de Segurança', offset: [-5.6, 4.4, -3.2], fov: 46, dutch: 0.035 },
  { name: 'Silhueta dos Faróis', offset: [4.8, 1.95, -5.8], fov: 48, dutch: 0.045 },
  { name: 'Lateral Cinematográfica', offset: [-4.9, 2.2, 3.6], fov: 52, dutch: -0.04 },
];

export interface OBBCollider2D {
  x: number;
  z: number;
  halfX: number;
  halfZ: number;
  yaw?: number;
}

export interface CircleCollider2D {
  x: number;
  z: number;
  r: number;
}

export type WorldCollider2D = OBBCollider2D | CircleCollider2D;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Indexes all `THREE.Bone` descendants of `root`, automatically registering both
 * `mixamorig:BoneName` and `mixamorigBoneName` aliases (since Three.js GLTFLoader sanitizes colons).
 */
export function indexSkeletonBones(root: THREE.Object3D): Record<string, THREE.Bone> {
  const bones: Record<string, THREE.Bone> = {};
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) {
      const b = o as THREE.Bone;
      bones[b.name] = b;
      if (b.name.startsWith('mixamorig') && !b.name.includes(':')) {
        bones['mixamorig:' + b.name.slice('mixamorig'.length)] = b;
      } else if (b.name.startsWith('mixamorig:')) {
        bones['mixamorig' + b.name.slice('mixamorig:'.length)] = b;
      }
    }
  });
  return bones;
}

// Pre-allocated scratch vectors/quaternions for zero-GC two-bone analytic IK
const _ikS = new THREE.Vector3();
const _ikE = new THREE.Vector3();
const _ikH = new THREE.Vector3();
const _ikT = new THREE.Vector3();
const _ikP = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikPole = new THREE.Vector3();
const _ikElbow = new THREE.Vector3();
const _ikCurDir = new THREE.Vector3();
const _ikDesDir = new THREE.Vector3();
const _ikDeltaQ = new THREE.Quaternion();
const _ikWorldQ = new THREE.Quaternion();
const _ikParentQ = new THREE.Quaternion();
const _ikLocalQ = new THREE.Quaternion();

/**
 * Zero-GC analytic 2-bone IK solver (UpperArm -> ForeArm -> Hand, or UpLeg -> Leg -> Foot).
 * `targetLocal` and `poleLocal` are expressed in `characterRoot` local space.
 */
export function solveTwoBoneIK(
  characterRoot: THREE.Object3D,
  upper: THREE.Bone | undefined | null,
  fore: THREE.Bone | undefined | null,
  hand: THREE.Bone | undefined | null,
  targetLocal: THREE.Vector3,
  poleLocal: THREE.Vector3,
  weight: number
): void {
  if (!upper || !fore || !hand || weight <= 0.005) return;
  upper.getWorldPosition(_ikS);
  fore.getWorldPosition(_ikE);
  hand.getWorldPosition(_ikH);

  const L1 = _ikS.distanceTo(_ikE);
  const L2 = _ikE.distanceTo(_ikH);
  if (L1 < 0.01 || L2 < 0.01) return;

  _ikT.copy(targetLocal);
  characterRoot.localToWorld(_ikT);
  _ikP.copy(poleLocal);
  characterRoot.localToWorld(_ikP);

  _ikDir.subVectors(_ikT, _ikS);
  const rawDist = _ikDir.length();
  if (rawDist < 1e-4) return;
  _ikDir.divideScalar(rawDist);
  const dist = clamp(rawDist, Math.abs(L1 - L2) + 0.015, L1 + L2 - 0.008);

  const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  _ikPole.subVectors(_ikP, _ikS);
  _ikPole.addScaledVector(_ikDir, -_ikPole.dot(_ikDir));
  if (_ikPole.lengthSq() < 1e-5) _ikPole.set(0, -1, 0);
  else _ikPole.normalize();

  _ikElbow.copy(_ikS)
    .addScaledVector(_ikDir, L1 * cosA)
    .addScaledVector(_ikPole, L1 * sinA);

  // 1. Align upper bone toward solved elbow
  _ikCurDir.subVectors(_ikE, _ikS).normalize();
  _ikDesDir.subVectors(_ikElbow, _ikS).normalize();
  _ikDeltaQ.setFromUnitVectors(_ikCurDir, _ikDesDir);
  upper.getWorldQuaternion(_ikWorldQ);
  _ikWorldQ.premultiply(_ikDeltaQ);
  if (upper.parent) {
    upper.parent.getWorldQuaternion(_ikParentQ);
    _ikLocalQ.copy(_ikParentQ).invert().multiply(_ikWorldQ);
  } else {
    _ikLocalQ.copy(_ikWorldQ);
  }
  upper.quaternion.slerp(_ikLocalQ, weight);
  upper.updateMatrixWorld(true);

  // 2. Align forearm bone toward target wrist
  fore.getWorldPosition(_ikE);
  hand.getWorldPosition(_ikH);
  _ikCurDir.subVectors(_ikH, _ikE).normalize();
  _ikDesDir.subVectors(_ikT, _ikE).normalize();
  _ikDeltaQ.setFromUnitVectors(_ikCurDir, _ikDesDir);
  fore.getWorldQuaternion(_ikWorldQ);
  _ikWorldQ.premultiply(_ikDeltaQ);
  if (fore.parent) {
    fore.parent.getWorldQuaternion(_ikParentQ);
    _ikLocalQ.copy(_ikParentQ).invert().multiply(_ikWorldQ);
  } else {
    _ikLocalQ.copy(_ikWorldQ);
  }
  fore.quaternion.slerp(_ikLocalQ, weight);
  fore.updateMatrixWorld(true);
}

/**
 * Resolves 2D XZ circle-vs-oriented-bounding-box collision with smooth wall/vehicle sliding
 * (OpenResident / reevengi character collision solver).
 */
export function resolveOBBSlide(
  pos: { x: number; z: number },
  cx: number,
  cz: number,
  halfX: number,
  halfZ: number,
  yaw: number,
  radius: number
): boolean {
  const dx = pos.x - cx;
  const dz = pos.z - cz;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const lx = dx * cos - dz * sin;
  const lz = dx * sin + dz * cos;
  let nx = lx - clamp(lx, -halfX, halfX);
  let nz = lz - clamp(lz, -halfZ, halfZ);
  const d = Math.hypot(nx, nz);
  if (d >= radius) return false;

  let push: number;
  if (d > 1e-5) {
    nx /= d;
    nz /= d;
    push = radius - d;
  } else if (halfX - Math.abs(lx) < halfZ - Math.abs(lz)) {
    nx = Math.sign(lx) || 1;
    nz = 0;
    push = radius + halfX - Math.abs(lx);
  } else {
    nx = 0;
    nz = Math.sign(lz) || 1;
    push = radius + halfZ - Math.abs(lz);
  }
  const wx = nx * cos + nz * sin;
  const wz = -nx * sin + nz * cos;
  pos.x += wx * push;
  pos.z += wz * push;
  return true;
}

/**
 * Resolves a character circle against mixed OBB and Circle world colliders.
 */
export function resolveWorldColliders2D(
  pos: { x: number; z: number },
  radius: number,
  colliders: WorldCollider2D[]
): void {
  for (const c of colliders) {
    if ('halfX' in c && c.halfX !== undefined) {
      resolveOBBSlide(pos, c.x, c.z, c.halfX, c.halfZ, c.yaw ?? 0, radius);
    } else if ('r' in c) {
      const dx = pos.x - c.x;
      const dz = pos.z - c.z;
      const d = Math.hypot(dx, dz);
      const minDist = c.r + radius;
      if (d < minDist) {
        const nx = d > 1e-5 ? dx / d : 1;
        const nz = d > 1e-5 ? dz / d : 0;
        pos.x += nx * (minDist - d);
        pos.z += nz * (minDist - d);
      }
    }
  }
}
