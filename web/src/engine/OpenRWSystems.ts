import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { patchBloodStainMaterial } from './BloodFX';
import { indexSkeletonBones, type WorldCollider2D } from './CharacterRig';
import { ImpactFXSystem } from './ImpactFXSystem';

/**
 * DuMalEngine — OpenRW World AI, Infected FSM, Roadkill Ragdoll & Survival Pickups Engine
 * Unifies:
 * 1. `NightmareEnemyManager` (OpenRW CharacterController FSM: Patrol -> Alert -> Chase -> Attack -> Stagger -> Dead,
 *    zero-spin close-range player circle separation, hitscan ray-sphere head/torso criticals, Lucille 360° head-explosion
 *    with bloody severed neck stump + pulsing arterial spurt, and ballistic vehicle roadkill ragdoll flight)
 * 2. `PickupManager` (Realistic 3D survival items: olive-steel `.45 ACP` ammo tins with brass cartridges,
 *    trauma medkit cases with glowing emerald crosses, crimson steel jerrycans, deterministic world-cell seeding)
 * 3. `OpenRWDebugOverlay` (F2 AI Sightline/Target Graph & F3 OBB/Circle Collider Wireframe Overlay)
 *
 * Upgraded in DuMalEngine v0.2.0:
 * - Fully decoupled from game-specific globals via injectable `getTemplate` & `roadX` providers
 * - Zero-GC scratch vectors across `update()`, `meleeHit()`, and `hitTestRay()`
 */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export const ENEMY_FSM = {
  PATROL: 0,
  ALERT: 1,
  CHASE: 2,
  ATTACK: 3,
  STAGGER: 4,
  DEAD: 5,
} as const;

export type EnemyFSMState = (typeof ENEMY_FSM)[keyof typeof ENEMY_FSM];

/** Body hit spheres (center height, radius) below the head sphere. */
const BODY_SPHERES: readonly (readonly [number, number])[] = [
  [1.15, 0.42],
  [0.6, 0.38],
];

export interface RiggedCharacterTemplate {
  scene: THREE.Object3D;
  clips: Record<string, THREE.AnimationClip | undefined>;
}

export interface EnemyCallbacks {
  aimPitch?: number;
  headExploded?: boolean;
  roadkill?: boolean;
  onHit?: (headshot: boolean) => void;
  onKill?: (pos: THREE.Vector3, headshot: boolean, totalKills: number, headExploded: boolean, roadkill: boolean) => void;
  onHeadExplode?: (headWorldPos: THREE.Vector3, totalKills: number) => void;
  onRoadkill?: (pos: THREE.Vector3) => void;
  onAttackPlayer?: (damage: number) => void;
  onGroan?: (dist: number) => void;
}

export interface NightmareEnemySlot {
  root: THREE.Group;
  model: THREE.Object3D;
  bones: Record<string, THREE.Bone>;
  headBone: THREE.Bone | null;
  neckBone: THREE.Bone | null;
  neckStump: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Record<string, THREE.AnimationAction | undefined>;
  bloodUniform: { value: number };
  eyes: THREE.Object3D[];
  active: boolean;
  state: EnemyFSMState;
  hp: number;
  pos: THREE.Vector3;
  yaw: number;
  patrolTarget: THREE.Vector3;
  stateTimer: number;
  attackCool: number;
  attackHitDone: boolean;
  headExploded: boolean;
  neckFountainTimer: number;
  neckFountainAccum: number;
  groanCool: number;
  bleedTimer: number;
  deathFall: number;
  roadkill: boolean;
  rkVel: THREE.Vector3;
  rkSpin: THREE.Vector3;
  rkHeight: number;
  rkBounces: number;
  rkRotX: number;
  rkRotZ: number;
  speed: number;
}

/** Anything that yields numbers in [0, 1): a bare function or a `createPrng()` result. */
export type PrngSource = (() => number) | { next(): number };

function toRandomSource(source: PrngSource | undefined): () => number {
  if (!source) return Math.random;
  return typeof source === 'function' ? source : () => source.next();
}

export interface NightmareEnemyManagerOptions {
  maxEnemies?: number;
  getTemplate?: () => RiggedCharacterTemplate | null;
  /** Random source for spawn placement, patrol targets and roadkill impulses; defaults to `Math.random`. */
  rng?: PrngSource;
}

export class NightmareEnemyManager {
  readonly scene: THREE.Scene;
  readonly impactFx: ImpactFXSystem;
  readonly enemies: NightmareEnemySlot[] = [];
  maxEnemies: number;
  spawnTimer = 1.2;
  kills = 0;

  private getTemplate: () => RiggedCharacterTemplate | null;
  private rng: () => number;

  // Zero-GC scratch vectors/quaternions
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _v4 = new THREE.Vector3();
  private readonly _q1 = new THREE.Quaternion();

  constructor(
    scene: THREE.Scene,
    impactFx: ImpactFXSystem,
    optionsOrProvider: NightmareEnemyManagerOptions | (() => RiggedCharacterTemplate | null) = {}
  ) {
    this.scene = scene;
    this.impactFx = impactFx;
    if (typeof optionsOrProvider === 'function') {
      this.maxEnemies = 1;
      this.getTemplate = optionsOrProvider;
      this.rng = Math.random;
    } else {
      this.maxEnemies = optionsOrProvider.maxEnemies ?? 1;
      this.getTemplate = optionsOrProvider.getTemplate ?? (() => null);
      this.rng = toRandomSource(optionsOrProvider.rng);
    }
  }

  setTemplateProvider(provider: () => RiggedCharacterTemplate | null): void {
    this.getTemplate = provider;
  }

  private _createEnemy(): NightmareEnemySlot | null {
    const tpl = this.getTemplate();
    if (!tpl) return null;

    const root = new THREE.Group();
    root.name = 'NightmareInfected';
    const model = SkeletonUtils.clone(tpl.scene);
    model.scale.setScalar(0.96);
    const bloodUniform = { value: 0.0 };
    const bones = indexSkeletonBones(model);

    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const mesh = o as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => {
            const c = m.clone();
            patchBloodStainMaterial(c, bloodUniform);
            return c;
          });
        } else if (mesh.material) {
          mesh.material = mesh.material.clone();
          patchBloodStainMaterial(mesh.material, bloodUniform);
        }
      }
    });
    root.add(model);

    const headBone = bones['mixamorig:Head'] || bones['mixamorigHead'] || null;
    const neckBone =
      bones['mixamorig:Neck'] || bones['mixamorigNeck'] || bones['mixamorig:Spine2'] || bones['mixamorigSpine2'] || null;

    const neckStump = new THREE.Group();
    const fleshMat = new THREE.MeshPhysicalMaterial({
      color: 0x4a0305,
      roughness: 0.14,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: 0x1a0102,
      emissiveIntensity: 0.25,
    });
    const boneMat = new THREE.MeshStandardMaterial({
      color: 0xd8ccb8,
      roughness: 0.42,
      metalness: 0.05,
    });
    const stumpCore = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.078, 0.075, 10), fleshMat);
    neckStump.add(stumpCore);
    const vertebra = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.092, 8), boneMat);
    vertebra.position.y = 0.012;
    neckStump.add(vertebra);
    const shredGeo = new THREE.ConeGeometry(0.022, 0.058, 5);
    for (let si = 0; si < 6; si++) {
      const ang = (si / 6) * Math.PI * 2;
      const shred = new THREE.Mesh(shredGeo, fleshMat);
      shred.position.set(Math.cos(ang) * 0.056, 0.036, Math.sin(ang) * 0.056);
      shred.rotation.set((this.rng() - 0.5) * 0.55, ang, (this.rng() - 0.5) * 0.55);
      neckStump.add(shred);
    }
    neckStump.visible = false;
    this.scene.add(neckStump);

    const mixer = new THREE.AnimationMixer(model);
    const actions: Record<string, THREE.AnimationAction | undefined> = {};
    for (const name of ['Idle', 'Walk', 'Run']) {
      const clip = tpl.clips[name];
      if (!clip) continue;
      const act = mixer.clipAction(clip);
      act.enabled = true;
      act.setEffectiveWeight(name === 'Walk' ? 1 : 0);
      act.play();
      actions[name] = act;
    }
    for (const name of ['Attack', 'Hurt', 'Death']) {
      const clip = tpl.clips[name];
      if (!clip) continue;
      const act = mixer.clipAction(clip);
      act.setLoop(THREE.LoopOnce, 1);
      act.clampWhenFinished = name === 'Death';
      act.enabled = false;
      actions[name] = act;
    }

    root.visible = false;
    this.scene.add(root);

    return {
      root,
      model,
      bones,
      headBone,
      neckBone,
      neckStump,
      mixer,
      actions,
      bloodUniform,
      eyes: [],
      active: false,
      state: ENEMY_FSM.PATROL,
      hp: 100,
      pos: new THREE.Vector3(),
      yaw: 0,
      patrolTarget: new THREE.Vector3(),
      stateTimer: 0,
      attackCool: 0,
      attackHitDone: false,
      headExploded: false,
      neckFountainTimer: 0,
      neckFountainAccum: 0,
      groanCool: 3 + this.rng() * 5,
      bleedTimer: 0,
      deathFall: 0,
      roadkill: false,
      rkVel: new THREE.Vector3(),
      rkSpin: new THREE.Vector3(),
      rkHeight: 0,
      rkBounces: 0,
      rkRotX: 0,
      rkRotZ: 0,
      speed: 0,
    };
  }

  spawnNear(focusPos: THREE.Vector3, focusYaw: number): void {
    let slot = this.enemies.find((e) => !e.active);
    if (!slot) {
      if (this.enemies.length >= this.maxEnemies) return;
      const created = this._createEnemy();
      if (!created) return;
      slot = created;
      this.enemies.push(slot);
    }

    const angle = focusYaw + (this.rng() - 0.5) * 0.45;
    const dist = 16 + this.rng() * 6;
    const sx = focusPos.x - Math.sin(angle) * dist;
    const sz = focusPos.z - Math.cos(angle) * dist;

    slot.active = true;
    slot.state = ENEMY_FSM.PATROL;
    slot.hp = 100;
    slot.bloodUniform.value = 0.08;
    slot.bleedTimer = 0;
    slot.pos.set(sx, 0, sz);
    slot.yaw = this.rng() * Math.PI * 2;
    slot.patrolTarget.set(sx + (this.rng() - 0.5) * 18, 0, sz + (this.rng() - 0.5) * 18);
    slot.stateTimer = 0;
    slot.attackCool = 0.8;
    slot.attackHitDone = false;
    slot.headExploded = false;
    slot.neckFountainTimer = 0;
    slot.neckFountainAccum = 0;
    if (slot.headBone) slot.headBone.scale.set(1, 1, 1);
    slot.neckStump.visible = false;
    slot.deathFall = 0;
    slot.roadkill = false;
    slot.rkVel.set(0, 0, 0);
    slot.rkSpin.set(0, 0, 0);
    slot.rkHeight = 0;
    slot.rkBounces = 0;
    slot.rkRotX = 0;
    slot.rkRotZ = 0;
    slot.speed = 0;
    slot.root.position.copy(slot.pos);
    slot.root.rotation.set(0, slot.yaw, 0);
    slot.root.visible = true;
    for (const eye of slot.eyes) eye.visible = true;

    for (const nm of ['Attack', 'Hurt', 'Death']) {
      const act = slot.actions[nm];
      if (act) {
        act.stop();
        act.enabled = false;
      }
    }
    for (const nm of ['Idle', 'Walk', 'Run']) {
      const act = slot.actions[nm];
      if (act) {
        act.enabled = true;
        act.play();
      }
    }
  }

  private _playEnemyOneShot(e: NightmareEnemySlot, name: string, timeScale = 1.0): void {
    const act = e.actions[name];
    if (!act) return;
    act.enabled = true;
    act.reset();
    act.setEffectiveTimeScale(timeScale);
    act.setEffectiveWeight(1.0);
    act.play();
  }

  notifyGunshot(x: number, z: number): void {
    for (const e of this.enemies) {
      if (!e.active || e.state === ENEMY_FSM.DEAD) continue;
      const d = Math.hypot(e.pos.x - x, e.pos.z - z);
      if (d < 58 && (e.state === ENEMY_FSM.PATROL || e.state === ENEMY_FSM.ALERT)) {
        e.state = ENEMY_FSM.CHASE;
        e.stateTimer = 0;
      }
    }
  }

  hitTestRay(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist = 90,
    callbacks: EnemyCallbacks = {}
  ): { dist: number; point: THREE.Vector3; headshot: boolean; killed: boolean } | null {
    const d = dir.lengthSq() === 1 ? dir : this._v4.copy(dir).normalize();
    let best: { enemy: NightmareEnemySlot; dist: number; headshot: boolean } | null = null;
    for (const e of this.enemies) {
      if (!e.active || e.state === ENEMY_FSM.DEAD) continue;
      const headHit = this._raySphere(origin, d, e.pos.x, 1.56, e.pos.z, 0.26, maxDist);
      let hit = headHit;
      if (hit === null) {
        for (const [cy, cr] of BODY_SPHERES) {
          const bodyHit = this._raySphere(origin, d, e.pos.x, cy, e.pos.z, cr, maxDist);
          if (bodyHit !== null && (hit === null || bodyHit < hit)) hit = bodyHit;
        }
      }
      if (hit !== null && (!best || hit < best.dist)) {
        best = { enemy: e, dist: hit, headshot: headHit !== null };
      }
    }
    if (!best) return null;

    const hitPt = origin.clone().addScaledVector(d, best.dist);
    const e = best.enemy;
    const dmg = best.headshot ? 120 : 38;
    e.hp -= dmg;
    e.bloodUniform.value = Math.min(1.0, e.bloodUniform.value + (best.headshot ? 0.72 : 0.38));
    this.impactFx.spawnBloodBurst(hitPt, d, { headshot: best.headshot, heavy: e.hp <= 0 });

    e.pos.x += d.x * (best.headshot ? 0.35 : 0.18);
    e.pos.z += d.z * (best.headshot ? 0.35 : 0.18);

    if (e.hp <= 0) {
      this._killEnemy(e, best.headshot, callbacks);
    } else {
      e.state = ENEMY_FSM.STAGGER;
      e.stateTimer = 0.55;
      this._playEnemyOneShot(e, 'Hurt', 1.1);
      callbacks.onHit?.(best.headshot);
    }
    return { dist: best.dist, point: hitPt, headshot: best.headshot, killed: e.hp <= 0 };
  }

  meleeHit(
    origin: THREE.Vector3,
    forwardDir: THREE.Vector3,
    range = 2.75,
    damage = 68,
    callbacks: EnemyCallbacks = {}
  ): boolean {
    let hitAny = false;
    const fx = forwardDir.x;
    const fz = forwardDir.z;
    const aimPitch = callbacks.aimPitch ?? -0.1;
    const aimedAtHead = aimPitch >= -0.16;

    for (const e of this.enemies) {
      if (!e.active || e.state === ENEMY_FSM.DEAD) continue;
      const dx = e.pos.x - origin.x;
      const dz = e.pos.z - origin.z;
      const dist = Math.hypot(dx, dz);
      if (dist > range) continue;
      const inv = dist > 1e-4 ? 1 / dist : 1;
      const dot = dx * inv * fx + dz * inv * fz;
      if (dot < 0.15 && dist > 1.0) continue;

      hitAny = true;
      const effectiveDmg = aimedAtHead ? Math.max(damage, 120) : damage;
      e.hp -= effectiveDmg;
      e.bloodUniform.value = Math.min(1.0, e.bloodUniform.value + 0.65);

      this._v4.set(fx, 0.24, fz).normalize();
      const explodeHead = aimedAtHead || (e.hp <= 0 && aimPitch >= -0.28);

      if (explodeHead) {
        if (e.headBone) {
          e.headBone.getWorldPosition(this._v1);
          e.headBone.scale.set(0.0001, 0.0001, 0.0001);
        } else {
          this._v1.set(e.pos.x, 1.58, e.pos.z);
        }
        e.headExploded = true;
        e.neckFountainTimer = 2.4;
        e.neckFountainAccum = 0;
        if (e.neckBone) {
          e.neckBone.getWorldPosition(this._v2);
          e.neckBone.getWorldQuaternion(this._q1);
          e.neckStump.position.copy(this._v2);
          e.neckStump.quaternion.copy(this._q1);
          e.neckStump.visible = true;
        }
        this.impactFx.spawnHeadExplosion(this._v1, this._v4);
        e.pos.x += fx * 0.78;
        e.pos.z += fz * 0.78;
        this._killEnemy(e, true, { ...callbacks, headExploded: true });
        callbacks.onHeadExplode?.(this._v1, this.kills);
      } else {
        this._v2.set(e.pos.x, 1.38, e.pos.z);
        this.impactFx.spawnBloodBurst(this._v2, this._v4, { headshot: false, heavy: true });
        e.pos.x += fx * 0.65;
        e.pos.z += fz * 0.65;
        if (e.hp <= 0) {
          this._killEnemy(e, false, callbacks);
        } else {
          e.state = ENEMY_FSM.STAGGER;
          e.stateTimer = 0.72;
          this._playEnemyOneShot(e, 'Hurt', 0.95);
          callbacks.onHit?.(false);
        }
      }
    }
    return hitAny;
  }

  private _killEnemy(e: NightmareEnemySlot, headshot: boolean, callbacks: EnemyCallbacks = {}): void {
    e.state = ENEMY_FSM.DEAD;
    e.stateTimer = 0;
    e.hp = 0;
    e.bloodUniform.value = 1.0;
    this.kills++;
    this.impactFx.spawnBloodPool(e.pos.x, e.pos.z, headshot ? 2.25 : 1.85, 0.85);
    for (const eye of e.eyes) eye.visible = false;
    if (!e.roadkill && e.actions.Death) {
      for (const nm of ['Idle', 'Walk', 'Run', 'Attack', 'Hurt']) {
        e.actions[nm]?.setEffectiveWeight(0);
      }
      this._playEnemyOneShot(e, 'Death', 1.0);
    }
    callbacks.onKill?.(e.pos, headshot, this.kills, Boolean(callbacks.headExploded), Boolean(callbacks.roadkill));
  }

  private _raySphere(
    o: THREE.Vector3,
    d: THREE.Vector3,
    cx: number,
    cy: number,
    cz: number,
    r: number,
    maxDist: number
  ): number | null {
    const ocx = o.x - cx;
    const ocy = o.y - cy;
    const ocz = o.z - cz;
    const b = ocx * d.x + ocy * d.y + ocz * d.z;
    const c = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t > 0.2 && t <= maxDist) return t;
    return null;
  }

  update(
    dt: number,
    params: {
      onFoot: boolean;
      targetPos: THREE.Vector3;
      targetYaw: number;
      carPos: THREE.Vector3;
      carYaw?: number;
      carSpeed: number;
      carHalfWid?: number;
      carHalfLen?: number;
      callbacks?: EnemyCallbacks;
    }
  ): void {
    const {
      onFoot,
      targetPos,
      targetYaw,
      carPos,
      carYaw = 0,
      carSpeed,
      carHalfWid = 0.96,
      carHalfLen = 2.48,
      callbacks = {},
    } = params;

    this.spawnTimer -= dt;
    let activeCount = 0;
    for (const e of this.enemies) {
      if (e.active && e.state !== ENEMY_FSM.DEAD) activeCount++;
    }
    if (this.spawnTimer <= 0 && activeCount < this.maxEnemies) {
      this.spawnTimer = 4.0;
      this.spawnNear(targetPos, targetYaw);
    }

    for (const e of this.enemies) {
      if (!e.active) continue;

      const distToTarget = Math.hypot(targetPos.x - e.pos.x, targetPos.z - e.pos.z);
      if (distToTarget > 110) {
        e.active = false;
        e.root.visible = false;
        e.neckStump.visible = false;
        continue;
      }

      // Vehicle roadkill impact -> ballistic hood launch + ragdoll tumble
      if (e.state !== ENEMY_FSM.DEAD && Math.abs(carSpeed) > 3.2) {
        const fwdSign = Math.sign(carSpeed) || 1;
        const cfx = -Math.sin(carYaw) * fwdSign;
        const cfz = -Math.cos(carYaw) * fwdSign;
        const crx = Math.cos(carYaw);
        const crz = -Math.sin(carYaw);
        const relSide = (e.pos.x - carPos.x) * crx + (e.pos.z - carPos.z) * crz;
        const relFwd = (e.pos.x - carPos.x) * cfx * fwdSign + (e.pos.z - carPos.z) * cfz * fwdSign;
        if (Math.abs(relFwd) <= carHalfLen + 0.42 && Math.abs(relSide) <= carHalfWid + 0.42) {
          const speedMag = Math.abs(carSpeed);
          const sidePush = (relSide >= 0 ? 1 : -1) * (1.8 + this.rng() * 2.2);

          e.roadkill = true;
          e.rkHeight = 0.65;
          e.rkBounces = 0;
          e.rkRotX = -0.35;
          e.rkRotZ = (this.rng() - 0.5) * 0.5;
          const launchFwd = speedMag * 1.15 + 4.2;
          const launchUp = clamp(speedMag * 0.44 + 3.4, 3.8, 9.8);
          e.rkVel.set(cfx * launchFwd + crx * sidePush, launchUp, cfz * launchFwd + crz * sidePush);
          e.rkSpin.set(
            (this.rng() > 0.35 ? 1 : -1) * (7.5 + speedMag * 0.38),
            (this.rng() - 0.5) * 6.5,
            (relSide >= 0 ? -1 : 1) * (4.5 + this.rng() * 4.5)
          );

          this._v1.set(e.pos.x, 1.05, e.pos.z);
          this._v2.set(cfx, 0.35, cfz).normalize();
          this.impactFx.spawnBloodBurst(this._v1, this._v2, { headshot: true, heavy: true });
          this._killEnemy(e, true, { ...callbacks, roadkill: true });
          callbacks.onRoadkill?.(e.pos);
        }
      }

      if (e.state === ENEMY_FSM.DEAD) {
        e.stateTimer += dt;
        if (e.roadkill) {
          e.rkVel.y -= 17.5 * dt;
          e.pos.x += e.rkVel.x * dt;
          e.pos.z += e.rkVel.z * dt;
          e.rkHeight += e.rkVel.y * dt;

          const horizSpd = Math.hypot(e.rkVel.x, e.rkVel.z);
          if (e.rkHeight <= 0.14) {
            e.rkHeight = 0.14;
            if (Math.abs(e.rkVel.y) > 2.0 && e.rkBounces < 3) {
              e.rkBounces++;
              e.rkVel.y = Math.abs(e.rkVel.y) * 0.34;
              e.rkVel.x *= 0.58;
              e.rkVel.z *= 0.58;
              e.rkSpin.multiplyScalar(0.46);
              const skidYaw = Math.atan2(e.rkVel.x, e.rkVel.z);
              this._v1.set(e.pos.x, 0.25, e.pos.z);
              this._v2.set(e.rkVel.x, 0.2, e.rkVel.z).normalize();
              this.impactFx.spawnBloodBurst(this._v1, this._v2, { heavy: false });
              this.impactFx.spawnBloodPool(e.pos.x, e.pos.z, 1.15 + this.rng() * 0.5, 5.5, skidYaw, 1.85);
            } else {
              e.rkVel.y = 0;
              const skidDrag = Math.exp(-dt * 6.5);
              e.rkVel.x *= skidDrag;
              e.rkVel.z *= skidDrag;
              e.rkSpin.multiplyScalar(Math.exp(-dt * 8.0));
              e.rkRotX = damp(e.rkRotX, Math.PI * 0.5, 8, dt);
              e.rkRotZ = damp(e.rkRotZ, 0, 6, dt);
            }
          }

          if (e.rkHeight > 0.16 || horizSpd > 0.6) {
            e.rkRotX += e.rkSpin.x * dt;
            e.yaw += e.rkSpin.y * dt;
            e.rkRotZ += e.rkSpin.z * dt;
          }

          if (e.rkHeight > 0.22) {
            const flail = Math.sin(e.stateTimer * 18);
            const la = e.bones['mixamorig:LeftArm'] || e.bones['mixamorigLeftArm'];
            const ra = e.bones['mixamorig:RightArm'] || e.bones['mixamorigRightArm'];
            const ll = e.bones['mixamorig:LeftUpLeg'] || e.bones['mixamorigLeftUpLeg'];
            const rl = e.bones['mixamorig:RightUpLeg'] || e.bones['mixamorigRightUpLeg'];
            if (la) la.rotation.z = 0.9 + flail * 0.65;
            if (ra) ra.rotation.z = -0.9 - flail * 0.65;
            if (ll) ll.rotation.x = flail * 0.75;
            if (rl) rl.rotation.x = -flail * 0.75;
          }

          e.root.rotation.set(e.rkRotX, e.yaw, e.rkRotZ);
          e.root.position.set(e.pos.x, e.rkHeight, e.pos.z);
        } else if (e.actions.Death) {
          e.mixer.update(dt);
          e.root.position.set(e.pos.x, 0.04, e.pos.z);
          e.root.rotation.set(0, e.yaw, 0);
        } else {
          e.deathFall = damp(e.deathFall, Math.PI * 0.48, 7, dt);
          e.root.rotation.set(-e.deathFall, e.yaw, 0);
          e.root.position.set(e.pos.x, Math.max(0.08, 0.14 * (1 - e.deathFall / 1.5)), e.pos.z);
        }

        if (e.headExploded) {
          if (e.headBone) e.headBone.scale.set(0.0001, 0.0001, 0.0001);
          if (e.neckBone) {
            e.neckBone.getWorldPosition(this._v1);
            e.neckBone.getWorldQuaternion(this._q1);
            e.neckStump.position.copy(this._v1);
            e.neckStump.quaternion.copy(this._q1);
            e.neckStump.visible = true;
            if (e.neckFountainTimer > 0) {
              e.neckFountainTimer -= dt;
              e.neckFountainAccum += dt;
              if (e.neckFountainAccum >= 0.11) {
                e.neckFountainAccum = 0;
                this._v3.set(0, 1, 0).applyQuaternion(this._q1);
                this._v3.y = Math.max(0.45, this._v3.y);
                this._v3.normalize();
                this.impactFx.spawnNeckSpurt(this._v1, this._v3);
              }
            }
          }
        }

        if (e.stateTimer > 8.5) {
          e.active = false;
          e.root.visible = false;
          e.neckStump.visible = false;
        }
        continue;
      }

      e.attackCool = Math.max(0, e.attackCool - dt);
      e.groanCool -= dt;

      if (e.state === ENEMY_FSM.STAGGER) {
        e.stateTimer -= dt;
        e.speed = damp(e.speed, 0, 10, dt);
        if (e.stateTimer <= 0) e.state = onFoot ? ENEMY_FSM.CHASE : ENEMY_FSM.PATROL;
      } else if (e.state === ENEMY_FSM.ATTACK) {
        e.stateTimer -= dt;
        if (!e.attackHitDone && e.stateTimer <= 0.62) {
          e.attackHitDone = true;
          if (onFoot && distToTarget < 1.95) {
            this._v1.set(targetPos.x, 1.24, targetPos.z);
            this._v2.set(targetPos.x - e.pos.x, 0.15, targetPos.z - e.pos.z).normalize();
            this.impactFx.spawnBloodBurst(this._v1, this._v2, { heavy: true });
            this.impactFx.spawnBloodPool(targetPos.x, targetPos.z, 0.95, 4.5);
            callbacks.onAttackPlayer?.(22);
          }
        }
        if (e.stateTimer <= 0) {
          e.state = onFoot && distToTarget < 28 ? ENEMY_FSM.CHASE : ENEMY_FSM.PATROL;
        }
      } else if (onFoot && distToTarget < 28) {
        if (distToTarget < 1.52 && e.attackCool <= 0) {
          e.state = ENEMY_FSM.ATTACK;
          e.stateTimer = 1.04;
          e.attackCool = 1.75;
          e.attackHitDone = false;
          this._playEnemyOneShot(e, 'Attack', 1.0);
        } else {
          e.state = ENEMY_FSM.CHASE;
          if (e.groanCool <= 0 && distToTarget < 22) {
            e.groanCool = 5 + this.rng() * 5;
            callbacks.onGroan?.(distToTarget);
          }
        }
      } else if (!onFoot) {
        e.state = ENEMY_FSM.PATROL;
      }

      // Movement Steering (prevents 0-dist atan2 spin & stops cleanly outside personal space)
      let desiredYaw = e.yaw;
      let targetSpeed = 0;
      if (e.state === ENEMY_FSM.PATROL) {
        const dx = e.patrolTarget.x - e.pos.x;
        const dz = e.patrolTarget.z - e.pos.z;
        const pDist = Math.hypot(dx, dz);
        if (pDist < 2.2) {
          e.patrolTarget.set(e.pos.x + (this.rng() - 0.5) * 20, 0, e.pos.z + (this.rng() - 0.5) * 20);
        } else if (pDist > 0.35) {
          desiredYaw = Math.atan2(-dx, -dz);
        }
        targetSpeed = 1.15;
      } else if (e.state === ENEMY_FSM.CHASE) {
        const dx = targetPos.x - e.pos.x;
        const dz = targetPos.z - e.pos.z;
        if (distToTarget > 0.35) {
          desiredYaw = Math.atan2(-dx, -dz);
        }
        if (distToTarget <= 1.25) {
          targetSpeed = 0;
        } else if (distToTarget < 2.2) {
          targetSpeed = ((distToTarget - 1.25) / 0.95) * 2.2;
        } else {
          targetSpeed = distToTarget < 8 ? 2.55 : 1.95;
        }
      } else if (e.state === ENEMY_FSM.ATTACK) {
        const dx = targetPos.x - e.pos.x;
        const dz = targetPos.z - e.pos.z;
        if (distToTarget > 0.35) {
          desiredYaw = Math.atan2(-dx, -dz);
        }
        targetSpeed = 0;
      }

      let dyaw = desiredYaw - e.yaw;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      const yawRate = e.state === ENEMY_FSM.ATTACK ? 3.2 : 5.5;
      e.yaw += dyaw * Math.min(1, dt * yawRate);
      e.speed = damp(e.speed, targetSpeed, 8, dt);
      e.pos.x += -Math.sin(e.yaw) * e.speed * dt;
      e.pos.z += -Math.cos(e.yaw) * e.speed * dt;

      // Hard zombie-vs-player circle separation
      if (onFoot) {
        const px = e.pos.x - targetPos.x;
        const pz = e.pos.z - targetPos.z;
        const pd = Math.hypot(px, pz);
        const minPlayerDist = 1.08;
        if (pd < minPlayerDist) {
          const nx = pd > 1e-4 ? px / pd : Math.sin(e.yaw);
          const nz = pd > 1e-4 ? pz / pd : Math.cos(e.yaw);
          e.pos.x = targetPos.x + nx * minPlayerDist;
          e.pos.z = targetPos.z + nz * minPlayerDist;
          e.speed = 0;
        }
      }

      for (const other of this.enemies) {
        if (other === e || !other.active || other.state === ENEMY_FSM.DEAD) continue;
        const sx = e.pos.x - other.pos.x;
        const sz = e.pos.z - other.pos.z;
        const sd = Math.hypot(sx, sz);
        if (sd > 0.01 && sd < 1.1) {
          e.pos.x += (sx / sd) * (1.1 - sd) * 0.5;
          e.pos.z += (sz / sd) * (1.1 - sd) * 0.5;
        }
      }

      e.root.position.copy(e.pos);
      e.root.rotation.set(0, e.yaw, 0);

      if (e.hp < 95) {
        e.bleedTimer -= dt;
        if (e.bleedTimer <= 0) {
          e.bleedTimer = 0.42 + this.rng() * 0.45;
          this.impactFx.spawnBloodPool(
            e.pos.x + (this.rng() - 0.5) * 0.35,
            e.pos.z + (this.rng() - 0.5) * 0.35,
            0.34 + this.rng() * 0.32,
            6.0
          );
        }
      }

      const oneShotActive = e.state === ENEMY_FSM.ATTACK || e.state === ENEMY_FSM.STAGGER;
      const locoGain = oneShotActive ? 0.06 : 1.0;
      const runW = clamp((e.speed - 1.5) / 1.0, 0, 1);
      const walkW = clamp(e.speed / 1.4, 0, 1) * (1 - runW);
      const idleW = Math.max(0, 1 - walkW - runW);
      if (e.actions.Idle) e.actions.Idle.setEffectiveWeight(idleW * locoGain);
      if (e.actions.Walk) {
        e.actions.Walk.setEffectiveWeight(walkW * locoGain);
        e.actions.Walk.setEffectiveTimeScale(0.75);
      }
      if (e.actions.Run) {
        e.actions.Run.setEffectiveWeight(runW * locoGain);
        e.actions.Run.setEffectiveTimeScale(0.78);
      }
      e.mixer.update(dt);

      if (!oneShotActive) {
        const b = e.bones;
        const lunge = e.state === ENEMY_FSM.CHASE ? 0.2 : 0;
        const spine = b['mixamorig:Spine1'] || b['mixamorigSpine1'];
        const head = b['mixamorig:Head'] || b['mixamorigHead'];
        const lArm = b['mixamorig:LeftArm'] || b['mixamorigLeftArm'];
        const rArm = b['mixamorig:RightArm'] || b['mixamorigRightArm'];
        if (spine) spine.rotation.x = 0.24 + lunge * 0.35;
        if (head) {
          head.rotation.z = 0.22;
          head.rotation.x = -0.15;
        }
        if (lArm) {
          lArm.rotation.x = 1.15 + lunge;
          lArm.rotation.z = 1.15;
        }
        if (rArm) {
          rArm.rotation.x = 1.1 + lunge;
          rArm.rotation.z = -1.15;
        }
      }
    }
  }

  dispose(): void {
    for (const e of this.enemies) {
      e.mixer.stopAllAction();
      e.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (!m.material) return;
        if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
        else m.material.dispose();
      });
      this.scene.remove(e.root);
      this.scene.remove(e.neckStump);
      e.neckStump.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        if (m.material) {
          if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose());
          else m.material.dispose();
        }
      });
    }
    this.enemies.length = 0;
  }
}

// ============================================================
//  2. OpenRW 3D Survival Pickup System (Ammo, Medkit, Fuel)
// ============================================================
export type PickupKind = 'ammo' | 'medkit' | 'fuel';

export const PICKUP_STYLES: Record<PickupKind, { color: number; emissive: number; label: string }> = {
  ammo: { color: 0xf59e0b, emissive: 0xb45309, label: '+18 .45 ACP Rounds' },
  medkit: { color: 0x10b981, emissive: 0x047857, label: 'Medkit (+45% Health)' },
  fuel: { color: 0xef4444, emissive: 0x991b1b, label: 'Gas Can (+35%)' },
};

export interface PickupItem {
  kind: PickupKind;
  group: THREE.Group;
  body: THREE.Group;
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  ringMat: THREE.MeshBasicMaterial;
  x: number;
  z: number;
  collected: boolean;
}

export interface PickupManagerOptions {
  roadX?: (s: number) => number;
  maxItems?: number;
}

export class PickupManager {
  readonly scene: THREE.Scene;
  readonly items: PickupItem[] = [];
  readonly spawnedZones = new Set<string>();
  readonly ringGeo: THREE.RingGeometry;
  readonly maxItems: number;
  private readonly roadX: (s: number) => number;
  private time = 0;

  private readonly sharedGeos: Record<string, THREE.BufferGeometry>;
  private readonly sharedMats: Record<string, THREE.MeshStandardMaterial>;

  constructor(scene: THREE.Scene, options: PickupManagerOptions = {}) {
    this.scene = scene;
    this.roadX = options.roadX ?? (() => 0);
    this.maxItems = options.maxItems ?? 28;
    this.ringGeo = new THREE.RingGeometry(0.24, 0.29, 24);
    this.ringGeo.rotateX(-Math.PI / 2);

    this.sharedGeos = {
      ammoBody: new THREE.BoxGeometry(0.25, 0.13, 0.13),
      ammoLid: new THREE.BoxGeometry(0.262, 0.034, 0.142),
      ammoBand: new THREE.BoxGeometry(0.254, 0.032, 0.134),
      ammoLatch: new THREE.BoxGeometry(0.036, 0.052, 0.016),
      ammoRound: new THREE.CylinderGeometry(0.008, 0.008, 0.034, 8),
      medBody: new THREE.BoxGeometry(0.26, 0.095, 0.2),
      medRim: new THREE.BoxGeometry(0.266, 0.018, 0.206),
      medHandle: new THREE.BoxGeometry(0.09, 0.018, 0.028),
      crossA: new THREE.BoxGeometry(0.095, 0.016, 0.03),
      crossB: new THREE.BoxGeometry(0.03, 0.016, 0.095),
      fuelBody: new THREE.BoxGeometry(0.2, 0.29, 0.12),
      fuelRib: new THREE.BoxGeometry(0.14, 0.19, 0.128),
      fuelHandle: new THREE.BoxGeometry(0.13, 0.022, 0.036),
      fuelSpout: new THREE.CylinderGeometry(0.016, 0.02, 0.065, 8),
    };
    this.sharedMats = {
      oliveSteel: new THREE.MeshStandardMaterial({ color: 0x3b4432, roughness: 0.46, metalness: 0.58, emissive: 0x12160c, emissiveIntensity: 0.35 }),
      oliveDark: new THREE.MeshStandardMaterial({ color: 0x282f22, roughness: 0.4, metalness: 0.68 }),
      amberBand: new THREE.MeshStandardMaterial({ color: 0xd98a1e, roughness: 0.38, metalness: 0.3, emissive: 0x6b3a05, emissiveIntensity: 0.55 }),
      brass: new THREE.MeshStandardMaterial({ color: 0xe0b24c, roughness: 0.22, metalness: 0.9, emissive: 0x4a3208, emissiveIntensity: 0.4 }),
      medCase: new THREE.MeshStandardMaterial({ color: 0xdce3e8, roughness: 0.34, metalness: 0.12, emissive: 0x162420, emissiveIntensity: 0.28 }),
      medDark: new THREE.MeshStandardMaterial({ color: 0x1e252d, roughness: 0.45, metalness: 0.55 }),
      medCross: new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.28, metalness: 0.15, emissive: 0x059669, emissiveIntensity: 0.75 }),
      fuelRed: new THREE.MeshStandardMaterial({ color: 0x9e1c20, roughness: 0.36, metalness: 0.48, emissive: 0x380608, emissiveIntensity: 0.4 }),
      fuelRib: new THREE.MeshStandardMaterial({ color: 0x7c1418, roughness: 0.42, metalness: 0.52 }),
    };
  }

  private _buildPickupModel(kind: PickupKind): THREE.Group {
    const g = this.sharedGeos;
    const m = this.sharedMats;
    const root = new THREE.Group();
    if (kind === 'medkit') {
      const box = new THREE.Mesh(g.medBody, m.medCase);
      box.castShadow = true;
      const rim = new THREE.Mesh(g.medRim, m.medDark);
      const handle = new THREE.Mesh(g.medHandle, m.medDark);
      handle.position.set(0, 0.01, 0.112);
      const c1 = new THREE.Mesh(g.crossA, m.medCross);
      c1.position.y = 0.048;
      const c2 = new THREE.Mesh(g.crossB, m.medCross);
      c2.position.y = 0.048;
      root.add(box, rim, handle, c1, c2);
      root.rotation.x = 0.22;
    } else if (kind === 'fuel') {
      const can = new THREE.Mesh(g.fuelBody, m.fuelRed);
      can.castShadow = true;
      const rib = new THREE.Mesh(g.fuelRib, m.fuelRib);
      const handle = new THREE.Mesh(g.fuelHandle, m.medDark);
      handle.position.set(-0.02, 0.165, 0);
      const spout = new THREE.Mesh(g.fuelSpout, m.brass);
      spout.position.set(0.068, 0.168, 0);
      spout.rotation.z = -0.48;
      root.add(can, rib, handle, spout);
    } else {
      const tin = new THREE.Mesh(g.ammoBody, m.oliveSteel);
      tin.castShadow = true;
      const lid = new THREE.Mesh(g.ammoLid, m.oliveDark);
      lid.position.y = 0.072;
      const band = new THREE.Mesh(g.ammoBand, m.amberBand);
      band.position.y = -0.012;
      const latch = new THREE.Mesh(g.ammoLatch, m.brass);
      latch.position.set(0, 0.045, 0.07);
      root.add(tin, lid, band, latch);
      for (let r = -1; r <= 1; r++) {
        const round = new THREE.Mesh(g.ammoRound, m.brass);
        round.rotation.z = Math.PI * 0.5;
        round.rotation.y = 0.25 * r;
        round.position.set(r * 0.032, 0.096, 0.01);
        root.add(round);
      }
    }
    return root;
  }

  spawnPickup(kind: PickupKind | string, x: number, z: number): PickupItem {
    const safeKind: PickupKind = kind === 'medkit' || kind === 'fuel' ? kind : 'ammo';
    const st = PICKUP_STYLES[safeKind];
    const group = new THREE.Group();
    group.name = `OpenRWPickup-${safeKind}`;

    const body = this._buildPickupModel(safeKind);
    body.position.y = 0.24;
    group.add(body);

    const ringMat = new THREE.MeshBasicMaterial({
      color: st.color,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(this.ringGeo, ringMat);
    ring.position.y = 0.042;
    group.add(ring);

    group.position.set(x, 0, z);
    this.scene.add(group);
    const item: PickupItem = { kind: safeKind, group, body, ring, ringMat, x, z, collected: false };
    this.items.push(item);

    if (this.items.length > this.maxItems) {
      const oldest = this.items.shift();
      if (oldest) this._removeItem(oldest);
    }
    return item;
  }

  ensureNearbyPickups(px: number, pz: number): void {
    const cx = Math.floor(px / 240);
    const cz = Math.floor(pz / 240);
    const kinds: PickupKind[] = ['ammo', 'medkit', 'fuel'];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = cx + dx;
        const tz = cz + dz;
        const key = `${tx},${tz}`;
        if (this.spawnedZones.has(key)) continue;
        this.spawnedZones.add(key);

        const hash = Math.abs((tx * 73856093) ^ (tz * 19349663)) % 997;
        const kind = kinds[hash % 3];
        const cellZ = tz * 240 + 60 + (hash % 120);
        const hX = this.roadX(-cellZ);
        const cellX = tx * 240 + 120;
        const pxSpot =
          Math.abs(cellX - hX) < 160 ? hX + (hash % 2 ? 1 : -1) * (13 + (hash % 8)) : cellX + ((hash % 90) - 45);
        this.spawnPickup(kind, pxSpot, cellZ);
      }
    }
  }

  update(dt: number, collectorPos: { x: number; z: number }, onCollect?: (kind: PickupKind, label: string) => void): void {
    this.time += dt;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.collected) continue;
      it.body.rotation.y = this.time * 1.4 + i;
      it.body.position.y = 0.24 + Math.sin(this.time * 2.4 + i) * 0.045;
      const pulse = 0.9 + Math.sin(this.time * 3.0 + i) * 0.1;
      it.ring.scale.setScalar(pulse);

      const d = Math.hypot(collectorPos.x - it.x, collectorPos.z - it.z);
      if (d < 1.85) {
        it.collected = true;
        this._removeItem(it);
        this.items.splice(i, 1);
        onCollect?.(it.kind, PICKUP_STYLES[it.kind].label);
      }
    }
  }

  /** Removes every live pickup and forgets the visited zones so a new journey seeds the route again. */
  reset(): void {
    for (const it of this.items) this._removeItem(it);
    this.items.length = 0;
    this.spawnedZones.clear();
  }

  private _removeItem(it: PickupItem): void {
    this.scene.remove(it.group);
    it.ringMat.dispose();
  }

  dispose(): void {
    for (const it of this.items) this._removeItem(it);
    this.items.length = 0;
    this.ringGeo.dispose();
    for (const geo of Object.values(this.sharedGeos)) geo.dispose();
    for (const mat of Object.values(this.sharedMats)) mat.dispose();
  }
}

// ============================================================
//  3. OpenRW Developer Debug Overlay (F2 AI Graph / F3 Colliders)
// ============================================================
export interface RuralTrafficDebugItem {
  active?: boolean;
  x: number;
  z: number;
  yaw: number;
}

export class OpenRWDebugOverlay {
  readonly scene: THREE.Scene;
  showAI = false;
  showColliders = false;
  readonly group: THREE.Group;
  private readonly matAI: THREE.LineBasicMaterial;
  private readonly matCol: THREE.LineBasicMaterial;
  private readonly aiLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly colLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'OpenRWDebugOverlay';
    this.group.visible = false;
    scene.add(this.group);

    this.matAI = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    this.matCol = new THREE.LineBasicMaterial({ color: 0xf43f5e });
    this.aiLines = new THREE.LineSegments(new THREE.BufferGeometry(), this.matAI);
    this.colLines = new THREE.LineSegments(new THREE.BufferGeometry(), this.matCol);
    this.group.add(this.aiLines, this.colLines);
  }

  toggleAI(): boolean {
    this.showAI = !this.showAI;
    this.group.visible = this.showAI || this.showColliders;
    this.aiLines.visible = this.showAI;
    return this.showAI;
  }

  toggleColliders(): boolean {
    this.showColliders = !this.showColliders;
    this.group.visible = this.showAI || this.showColliders;
    this.colLines.visible = this.showColliders;
    return this.showColliders;
  }

  update(params: {
    colliders?: WorldCollider2D[];
    enemies?: Array<{ active: boolean; pos: THREE.Vector3; yaw: number; patrolTarget: THREE.Vector3 }>;
    ruralTraffic?: RuralTrafficDebugItem[];
  }): void {
    if (!this.group.visible) return;
    const { colliders = [], enemies = [], ruralTraffic = [] } = params;

    if (this.showColliders) {
      const pts: number[] = [];
      for (const c of colliders) {
        if ('halfX' in c && c.halfX !== undefined) {
          const cos = Math.cos(c.yaw || 0);
          const sin = Math.sin(c.yaw || 0);
          const corners: Array<[number, number]> = (
            [
              [-c.halfX, -c.halfZ],
              [c.halfX, -c.halfZ],
              [c.halfX, c.halfZ],
              [-c.halfX, c.halfZ],
            ] as Array<[number, number]>
          ).map(([lx, lz]) => [c.x + lx * cos + lz * sin, c.z - lx * sin + lz * cos]);
          for (let i = 0; i < 4; i++) {
            const a = corners[i];
            const b = corners[(i + 1) % 4];
            pts.push(a[0], 0.4, a[1], b[0], 0.4, b[1]);
          }
        } else {
          const r = ('r' in c ? c.r : 1) || 1;
          const segs = 10;
          for (let i = 0; i < segs; i++) {
            const a0 = (i / segs) * Math.PI * 2;
            const a1 = ((i + 1) / segs) * Math.PI * 2;
            pts.push(c.x + Math.cos(a0) * r, 0.4, c.z + Math.sin(a0) * r, c.x + Math.cos(a1) * r, 0.4, c.z + Math.sin(a1) * r);
          }
        }
      }
      this.colLines.geometry.dispose();
      this.colLines.geometry = new THREE.BufferGeometry();
      this.colLines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    }

    if (this.showAI) {
      const pts: number[] = [];
      for (const e of enemies) {
        if (!e.active) continue;
        pts.push(e.pos.x, 1.4, e.pos.z, e.pos.x - Math.sin(e.yaw) * 4, 1.4, e.pos.z - Math.cos(e.yaw) * 4);
        pts.push(e.pos.x, 0.25, e.pos.z, e.patrolTarget.x, 0.25, e.patrolTarget.z);
      }
      for (const v of ruralTraffic) {
        if (!v.active) continue;
        pts.push(v.x, 1.2, v.z, v.x - Math.sin(v.yaw) * 8, 1.2, v.z - Math.cos(v.yaw) * 8);
      }
      this.aiLines.geometry.dispose();
      this.aiLines.geometry = new THREE.BufferGeometry();
      this.aiLines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    }
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.aiLines.geometry.dispose();
    this.colLines.geometry.dispose();
    this.matAI.dispose();
    this.matCol.dispose();
  }
}
