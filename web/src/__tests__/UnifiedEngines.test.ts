import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  REDoxStateBuffer,
  RE_STATE,
  RE_TOKEN,
  getHealthCondition,
  CLASSIC_CAMERA_ZONES,
  indexSkeletonBones,
  solveTwoBoneIK,
  resolveOBBSlide,
  resolveWorldColliders2D,
  createBloodDecalTextures,
  createBloodBurstSheetTex,
  createFluidBurstMaterial,
  patchBloodStainMaterial,
  ImpactFXSystem,
  GRAPHICS_PRESETS,
  createCinematicPass,
  createWetRoadMaterial,
  updateWetRoadMaterial,
  createVolumetricHeadlights,
  createHarriesFlashlightRig,
  createWetTireSpray,
  createExhaustSmokeSystem,
  createRealisticDustSystem,
  createLightningShadowRig,
  createDuMalRuntimeBridge,
  ENEMY_FSM,
  NightmareEnemyManager,
  PickupManager,
  OpenRWDebugOverlay,
} from '../index';

describe('DuMalEngine v0.2.0 — Unified Subsystems', () => {
  it('manages REDox zero-GC flat state & health condition snapshots', () => {
    const buf = new REDoxStateBuffer();
    expect(buf.get(RE_STATE.STAMINA)).toBeCloseTo(1.0);
    expect(getHealthCondition(80)).toBe('FINE');
    expect(getHealthCondition(45)).toBe('CAUTION');
    expect(getHealthCondition(15)).toBe('DANGER');

    expect(buf.syncHealth(25)).toBe('DANGER');
    expect(buf.getToken(RE_TOKEN.HEALTH_STATE)).toBe(2);

    buf.set(RE_STATE.POS_X, 42.5);
    const snap = buf.toSnapshot();
    const restored = new REDoxStateBuffer();
    restored.fromSnapshot(snap);
    expect(restored.get(RE_STATE.POS_X)).toBeCloseTo(42.5);
    expect(restored.getToken(RE_TOKEN.HEALTH_STATE)).toBe(2);
  });

  it('indexes Mixamo bones with colon aliasing, solves Two-Bone IK, and slides OBB colliders', () => {
    expect(CLASSIC_CAMERA_ZONES).toHaveLength(4);

    const root = new THREE.Group();
    const upper = new THREE.Bone();
    upper.name = 'mixamorigRightArm';
    upper.position.set(0.2, 1.4, 0);
    const fore = new THREE.Bone();
    fore.name = 'mixamorig:RightForeArm';
    fore.position.set(0.28, 0, 0);
    const hand = new THREE.Bone();
    hand.name = 'mixamorigRightHand';
    hand.position.set(0.26, 0, 0);

    upper.add(fore);
    fore.add(hand);
    root.add(upper);
    root.updateMatrixWorld(true);

    const bones = indexSkeletonBones(root);
    expect(bones['mixamorig:RightArm']).toBe(upper);
    expect(bones['mixamorigRightForeArm']).toBe(fore);
    expect(bones['mixamorig:RightHand']).toBe(hand);

    solveTwoBoneIK(root, upper, fore, hand, new THREE.Vector3(0.15, 1.35, -0.42), new THREE.Vector3(0.35, 1.0, 0.1), 1.0);
    const solvedHand = new THREE.Vector3();
    hand.getWorldPosition(solvedHand);
    expect(solvedHand.z).toBeLessThan(-0.15);

    const pos = { x: 0.4, z: 0.0 };
    const pushed = resolveOBBSlide(pos, 0, 0, 1.0, 2.4, 0, 0.38);
    expect(pushed).toBe(true);
    expect(Math.abs(pos.x)).toBeGreaterThanOrEqual(1.37);

    resolveWorldColliders2D(pos, 0.38, [{ x: 1.5, z: 0, r: 0.5 }]);
    expect(Number.isFinite(pos.x)).toBe(true);
  });

  it('creates BloodFX textures/materials and simulates ImpactFXSystem arterial bursts & head explosions', () => {
    const scene = new THREE.Scene();
    const decals = createBloodDecalTextures();
    expect(decals.map).toBeDefined();
    expect(decals.normalMap).toBeDefined();

    const burstTex = createBloodBurstSheetTex();
    const burstMat = createFluidBurstMaterial(burstTex);
    expect(burstMat.uniforms.uErosion).toBeDefined();

    const stdMat = new THREE.MeshStandardMaterial();
    const bloodUniform = { value: 0.5 };
    patchBloodStainMaterial(stdMat, bloodUniform);
    expect(stdMat.userData.bloodPatched).toBe(true);

    const fx = new ImpactFXSystem(scene);
    fx.spawnBloodBurst(new THREE.Vector3(0, 1.4, -5), new THREE.Vector3(0, 0, -1), { headshot: true, heavy: true });
    fx.spawnHeadExplosion(new THREE.Vector3(1, 1.58, -4), new THREE.Vector3(0, 0.2, -1));
    fx.spawnNeckSpurt(new THREE.Vector3(1, 1.45, -4), new THREE.Vector3(0, 1, 0));
    fx.spawnImpact(new THREE.Vector3(0, 0.05, -3), new THREE.Vector3(0, 1, 0), 'metal');
    fx.emitEngineSmoke(new THREE.Vector3(0, 0.8, 2));

    expect(fx.goreGibs.some((g) => g.mesh.visible)).toBe(true);
    expect(fx.bloodPools.some((p) => p.mesh.visible)).toBe(true);

    fx.update(0.05);
    fx.update(0.25);
    fx.reset();
    expect(fx.goreGibs.every((g) => !g.mesh.visible)).toBe(true);
    expect(fx.bloodPools.every((p) => !p.mesh.visible)).toBe(true);
    fx.dispose();
  });

  it('initializes CinematicGraphics presets, wet road PBR, volumetric optics, and vehicle particle systems', () => {
    expect(GRAPHICS_PRESETS.cinema.volumetricIntensity).toBeGreaterThan(GRAPHICS_PRESETS.balanced.volumetricIntensity);

    const pass = createCinematicPass();
    expect(pass.uniforms.uHalation).toBeDefined();

    const roadMat = createWetRoadMaterial({}, 0x222428);
    updateWetRoadMaterial(roadMat, { wetness: 0.8, rain: 0.6, time: 1.5, puddleStrength: 1.0 });
    expect(roadMat.clearcoat).toBeGreaterThan(0.8);

    const scene = new THREE.Scene();
    const headlights = createVolumetricHeadlights({ isMoto: false, halfWid: 0.96, minZ: -2.4, maxZ: 2.4 });
    headlights.update({ daylight: 0, rain: 0.5, braking: true, volumetricScale: 1.0 });
    expect(headlights.group.visible).toBe(true);

    const flashlight = createHarriesFlashlightRig();
    flashlight.setEnabled(true, 0.4, 1.0);
    expect(flashlight.spot.intensity).toBeGreaterThan(22);
    flashlight.setEnabled(false);
    expect(flashlight.spot.intensity).toBe(0);

    const spray = createWetTireSpray(scene);
    spray.update(0.05, {
      pos: new THREE.Vector3(0, 0, -10),
      yaw: 0,
      halfWid: 0.95,
      speedAbs: 22,
      wetness: 0.7,
      surface: 'asphalt',
      braking: false,
      enabled: true,
    });

    const exhaust = createExhaustSmokeSystem(scene);
    exhaust.update(0.05, { pos: new THREE.Vector3(0, 0, -10), yaw: 0, throttle: 0.8, speedAbs: 15, running: true });

    const dust = createRealisticDustSystem(scene);
    dust.update(0.05, { pos: new THREE.Vector3(4, 0, -12), yaw: 0.1, speed: 18, surface: 'dirt', throttle: 0.7 });

    const lightning = createLightningShadowRig(scene);
    lightning.update(0.9, new THREE.Vector3(0, 0, 0), true);

    const cam = new THREE.PerspectiveCamera(60, 1.77, 0.1, 400);
    const bridge = createDuMalRuntimeBridge({
      scene,
      camera: cam,
      player: { pos: new THREE.Vector3(1, 0, -5), yaw: 0.2, braking: true },
    });
    const snap = bridge.serializeForH100();
    expect(snap.engine).toBe('DuMalEngine-Unified');

    headlights.dispose();
    flashlight.dispose();
    spray.dispose();
    exhaust.dispose();
    dust.dispose();
    lightning.dispose();
    roadMat.dispose();
  });

  it('drives OpenRW 3D pickups, debug overlay, and Infected FSM + Lucille 360° head explosion', () => {
    const scene = new THREE.Scene();
    const fx = new ImpactFXSystem(scene);

    // Build minimal rigged zombie template
    const tplRoot = new THREE.Group();
    const head = new THREE.Bone();
    head.name = 'mixamorig:Head';
    head.position.set(0, 1.58, 0);
    const neck = new THREE.Bone();
    neck.name = 'mixamorig:Neck';
    neck.position.set(0, 1.44, 0);
    neck.add(head);
    tplRoot.add(neck);
    tplRoot.add(new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.7, 0.3), new THREE.MeshStandardMaterial()));

    const enemies = new NightmareEnemyManager(scene, fx, {
      maxEnemies: 1,
      getTemplate: () => ({ scene: tplRoot, clips: {} }),
    });
    enemies.spawnNear(new THREE.Vector3(0, 0, 0), 0);
    expect(enemies.enemies).toHaveLength(1);
    const z = enemies.enemies[0];
    z.pos.set(0, 0, -1.6);

    enemies.update(0.05, {
      onFoot: true,
      targetPos: new THREE.Vector3(0, 0, 0),
      targetYaw: 0,
      carPos: new THREE.Vector3(10, 0, 10),
      carSpeed: 0,
    });
    expect([ENEMY_FSM.CHASE, ENEMY_FSM.ATTACK]).toContain(z.state);

    let exploded = false;
    const hit = enemies.meleeHit(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1), 2.75, 68, {
      aimPitch: 0.0,
      onHeadExplode: () => {
        exploded = true;
      },
    });
    expect(hit).toBe(true);
    expect(exploded).toBe(true);
    expect(z.headExploded).toBe(true);
    expect(z.state).toBe(ENEMY_FSM.DEAD);

    const pickups = new PickupManager(scene);
    pickups.spawnPickup('ammo', 0, 0);
    let collectedKind = '';
    pickups.update(0.05, { x: 0.2, z: 0.2 }, (kind) => {
      collectedKind = kind;
    });
    expect(collectedKind).toBe('ammo');

    const dbg = new OpenRWDebugOverlay(scene);
    expect(dbg.toggleColliders()).toBe(true);
    expect(dbg.toggleAI()).toBe(true);
    dbg.update({ colliders: [{ x: 0, z: 0, halfX: 1, halfZ: 2, yaw: 0 }], enemies: enemies.enemies });

    dbg.dispose();
    pickups.dispose();
    enemies.dispose();
    fx.dispose();
  });
});
