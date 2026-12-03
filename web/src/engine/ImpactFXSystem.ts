import * as THREE from 'three';
import {
  createBloodDecalTextures,
  createBloodBurstSheetTex,
  createFluidBurstMaterial,
} from './BloodFX';

/**
 * DuMalEngine — Ballistic Impact FX, Fluid Arterial Gore & 360° Head-Explosion System
 * Unifies:
 * - knowercoder/BloodFX (BloodSplat, BloodSparks, Wet Decals)
 * - Connor GameDev Day 136 (Velocity-Stretched 3D Glossy Arterial Streaks, GLSL Alpha-Erosion
 *   Liquid Splash Sheets, Volumetric Mist Clouds, Sobel Normal-Mapped Viscous Blood Pools)
 * - OpenRW Ballistic Surface Impacts (asphalt, metal, dirt, desert, wood, flesh) & Hood Smoke
 * - Lucille 360° Head-Explosion Finisher (24 tumbling 3D skull/flesh/brain gibs + neck arterial spurt)
 *
 * Upgraded in DuMalEngine v0.2.0:
 * - Zero-GC pre-allocated scratch vectors across all burst/impact spawners
 * - Headless DataTexture fallback for Node/SSR/Vitest automated test suites
 * - `reset()` API for instant pool cleanup between rounds or scene transitions
 */

export type ImpactSurfaceKind = 'asphalt' | 'metal' | 'dirt' | 'desert' | 'wood' | 'flesh';

export interface BloodBurstOptions {
  headshot?: boolean;
  heavy?: boolean;
}

interface FluidBurstSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  mat: THREE.ShaderMaterial;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  vel: THREE.Vector3;
}

interface GoreGibSlot {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  bounces: number;
}

interface BloodPoolSlot {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshPhysicalMaterial>;
  life: number;
  curScale: number;
  targetScale: number;
  growSpeed: number;
  stretch: number;
}

interface ScorchDecalSlot {
  mesh: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  life: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function createSoftDiscTex(): THREE.Texture {
  if (typeof document === 'undefined') {
    const data = new Uint8Array([255, 255, 255, 240]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const ctx = cv.getContext('2d');
  if (!ctx) {
    const data = new Uint8Array([255, 255, 255, 240]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const BLOOD_MIST_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRot;
  varying float vAlpha;
  varying float vRot;
  void main() {
    vAlpha = aAlpha;
    vRot = aRot;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(-mvPos.z, 0.35);
    gl_PointSize = clamp((aSize * 310.0) / dist, 2.0, 210.0);
  }
`;

const BLOOD_MIST_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying float vAlpha;
  varying float vRot;
  void main() {
    vec2 centered = gl_PointCoord - 0.5;
    float radial = 1.0 - smoothstep(0.22, 0.49, length(centered));
    if (radial <= 0.002) discard;
    float c = cos(vRot), s = sin(vRot);
    vec2 ruv = vec2(c * centered.x - s * centered.y, s * centered.x + c * centered.y) + 0.5;
    vec4 tex = texture2D(uMap, ruv);
    float a = tex.a * radial * vAlpha;
    if (a < 0.004) discard;
    // Deep realistic arterial crimson (never bright cartoon red)
    vec3 col = mix(vec3(0.24, 0.012, 0.018), vec3(0.54, 0.025, 0.032), tex.r);
    gl_FragColor = vec4(col, a);
  }
`;

export class ImpactFXSystem {
  readonly scene: THREE.Scene;
  readonly discTex: THREE.Texture;
  readonly bloodSplatterTex: THREE.Texture;
  readonly bloodNormalTex: THREE.Texture;
  readonly bloodBurstTex: THREE.Texture;

  readonly count = 420;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly col: Float32Array;
  readonly life: Float32Array;
  readonly maxLife: Float32Array;
  readonly gravity: Float32Array;
  readonly isBlood: Uint8Array;
  private cursor = 0;

  readonly geo: THREE.BufferGeometry;
  readonly mat: THREE.PointsMaterial;
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;

  readonly streakCount = 380;
  readonly streakPos: Float32Array;
  readonly streakVel: Float32Array;
  readonly streakLife: Float32Array;
  readonly streakMaxLife: Float32Array;
  readonly streakWidth: Float32Array;
  private streakCursor = 0;

  readonly streakGeo: THREE.SphereGeometry;
  readonly streakMat: THREE.MeshPhysicalMaterial;
  readonly bloodStreaks: THREE.InstancedMesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;

  readonly fluidBurstGeo: THREE.PlaneGeometry;
  readonly fluidBursts: FluidBurstSlot[] = [];
  private fluidBurstCursor = 0;

  readonly goreGibGeo: THREE.BufferGeometry;
  readonly goreGibMats: THREE.MeshPhysicalMaterial[];
  readonly goreGibs: GoreGibSlot[] = [];
  private goreGibCursor = 0;

  readonly mistCount = 120;
  readonly mistPos: Float32Array;
  readonly mistVel: Float32Array;
  readonly mistAge: Float32Array;
  readonly mistMax: Float32Array;
  readonly mistSize: Float32Array;
  readonly mistAlpha: Float32Array;
  readonly mistRot: Float32Array;
  readonly mistRotVel: Float32Array;
  private mistCursor = 0;

  readonly mistGeo: THREE.BufferGeometry;
  readonly mistMat: THREE.ShaderMaterial;
  readonly mistPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;

  readonly bloodPoolGeo: THREE.PlaneGeometry;
  readonly bloodPoolMat: THREE.MeshPhysicalMaterial;
  readonly bloodPools: BloodPoolSlot[] = [];
  private bloodPoolCursor = 0;

  readonly decalGeo: THREE.CircleGeometry;
  readonly decalMat: THREE.MeshBasicMaterial;
  readonly decals: ScorchDecalSlot[] = [];
  private decalCursor = 0;

  readonly impactLight: THREE.PointLight;
  private lightTimer = 0;

  // Reusable zero-GC scratch math objects
  private readonly _streakMat = new THREE.Matrix4();
  private readonly _streakPos = new THREE.Vector3();
  private readonly _streakQuat = new THREE.Quaternion();
  private readonly _streakScale = new THREE.Vector3();
  private readonly _streakVelDir = new THREE.Vector3();
  private readonly _upAxis = new THREE.Vector3(0, 1, 0);
  private readonly _hiddenMat = new THREE.Matrix4().makeTranslation(0, -1000, 0).scale(new THREE.Vector3(0, 0, 0));
  private readonly _dir = new THREE.Vector3();
  private readonly _negDir = new THREE.Vector3();
  private readonly _defaultNormal = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.discTex = createSoftDiscTex();
    const decalTex = createBloodDecalTextures();
    this.bloodSplatterTex = decalTex.map;
    this.bloodNormalTex = decalTex.normalMap;
    this.bloodBurstTex = createBloodBurstSheetTex();

    // 1. Pooled ballistic sparks / dirt / secondary spray droplets (420 particles)
    this.pos = new Float32Array(this.count * 3).fill(-1000);
    this.vel = new Float32Array(this.count * 3);
    this.col = new Float32Array(this.count * 3).fill(1);
    this.life = new Float32Array(this.count);
    this.maxLife = new Float32Array(this.count).fill(0.5);
    this.gravity = new Float32Array(this.count).fill(9.8);
    this.isBlood = new Uint8Array(this.count);

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.mat = new THREE.PointsMaterial({
      size: 0.16,
      map: this.discTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.NormalBlending,
      sizeAttenuation: true,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.name = 'openrw-impact-fx';
    this.points.frustumCulled = false;
    this.points.renderOrder = 7;
    scene.add(this.points);

    // 1b. Velocity-Stretched 3D Glossy Arterial Blood Streaks (BloodFX / Day 136 style)
    this.streakPos = new Float32Array(this.streakCount * 3).fill(-1000);
    this.streakVel = new Float32Array(this.streakCount * 3);
    this.streakLife = new Float32Array(this.streakCount);
    this.streakMaxLife = new Float32Array(this.streakCount).fill(0.6);
    this.streakWidth = new Float32Array(this.streakCount).fill(1.0);

    this.streakGeo = new THREE.SphereGeometry(0.0085, 6, 5);
    this.streakMat = new THREE.MeshPhysicalMaterial({
      color: 0x6e0306,
      roughness: 0.07,
      metalness: 0.04,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      emissive: 0x260102,
      emissiveIntensity: 0.35,
    });
    this.bloodStreaks = new THREE.InstancedMesh(this.streakGeo, this.streakMat, this.streakCount);
    this.bloodStreaks.name = 'openrw-blood-streaks';
    this.bloodStreaks.frustumCulled = false;
    this.bloodStreaks.renderOrder = 8;
    for (let i = 0; i < this.streakCount; i++) {
      this.bloodStreaks.setMatrixAt(i, this._hiddenMat);
    }
    this.bloodStreaks.instanceMatrix.needsUpdate = true;
    scene.add(this.bloodStreaks);

    // 1c. Mid-Air Alpha-Erosion Liquid Splash Sheets (28 pooled crossing 3D quads)
    this.fluidBurstGeo = new THREE.PlaneGeometry(1.0, 1.0);
    for (let i = 0; i < 28; i++) {
      const mat = createFluidBurstMaterial(this.bloodBurstTex, i * 3.71 + 0.4);
      const mesh = new THREE.Mesh(this.fluidBurstGeo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 9;
      scene.add(mesh);
      this.fluidBursts.push({
        mesh,
        mat,
        age: 0,
        maxAge: 0.42,
        startScale: 0.16,
        endScale: 0.95,
        vel: new THREE.Vector3(),
      });
    }

    // 1d. 3D Tumbling Skull Bone & Wet Crimson Gore Gibs (28 pooled jagged chunks)
    const baseGibGeo = new THREE.DodecahedronGeometry(0.052, 0);
    const gibPos = baseGibGeo.attributes.position;
    for (let vi = 0; vi < gibPos.count; vi++) {
      const n = 0.72 + (((Math.sin(vi * 12.9898) * 43758.5453) % 1 + 1) % 1) * 0.58;
      gibPos.setXYZ(vi, gibPos.getX(vi) * n, gibPos.getY(vi) * (n * 0.88), gibPos.getZ(vi) * n);
    }
    baseGibGeo.computeVertexNormals();
    this.goreGibGeo = baseGibGeo;
    this.goreGibMats = [
      new THREE.MeshPhysicalMaterial({ color: 0x5e0407, roughness: 0.14, clearcoat: 1.0, clearcoatRoughness: 0.08 }),
      new THREE.MeshPhysicalMaterial({ color: 0x7a1c22, roughness: 0.22, clearcoat: 0.9, clearcoatRoughness: 0.12 }),
      new THREE.MeshPhysicalMaterial({ color: 0xc8b59c, roughness: 0.35, clearcoat: 0.65, clearcoatRoughness: 0.2 }),
    ];
    for (let i = 0; i < 28; i++) {
      const mesh = new THREE.Mesh(this.goreGibGeo, this.goreGibMats[i % this.goreGibMats.length]);
      mesh.castShadow = true;
      mesh.visible = false;
      mesh.frustumCulled = false;
      scene.add(mesh);
      this.goreGibs.push({
        mesh,
        vel: new THREE.Vector3(),
        spin: new THREE.Vector3(),
        life: 0,
        bounces: 0,
      });
    }

    // 2. Volumetric Crimson Blood Mist Cloud Layer (120 puffs)
    this.mistPos = new Float32Array(this.mistCount * 3).fill(-1000);
    this.mistVel = new Float32Array(this.mistCount * 3);
    this.mistAge = new Float32Array(this.mistCount);
    this.mistMax = new Float32Array(this.mistCount).fill(0.8);
    this.mistSize = new Float32Array(this.mistCount).fill(0.2);
    this.mistAlpha = new Float32Array(this.mistCount);
    this.mistRot = new Float32Array(this.mistCount);
    this.mistRotVel = new Float32Array(this.mistCount);

    this.mistGeo = new THREE.BufferGeometry();
    this.mistGeo.setAttribute('position', new THREE.BufferAttribute(this.mistPos, 3));
    this.mistGeo.setAttribute('aSize', new THREE.BufferAttribute(this.mistSize, 1));
    this.mistGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.mistAlpha, 1));
    this.mistGeo.setAttribute('aRot', new THREE.BufferAttribute(this.mistRot, 1));
    this.mistMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this.bloodSplatterTex } },
      vertexShader: BLOOD_MIST_VERT,
      fragmentShader: BLOOD_MIST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
    this.mistPoints = new THREE.Points(this.mistGeo, this.mistMat);
    this.mistPoints.name = 'openrw-blood-mist';
    this.mistPoints.frustumCulled = false;
    this.mistPoints.renderOrder = 8;
    scene.add(this.mistPoints);

    // 3. Expanding Glossy Sobel Normal-Mapped Wet Blood Pools & Directional Decals (48)
    this.bloodPoolGeo = new THREE.PlaneGeometry(1.0, 1.0);
    this.bloodPoolGeo.rotateX(-Math.PI / 2);
    this.bloodPoolMat = new THREE.MeshPhysicalMaterial({
      map: this.bloodSplatterTex,
      normalMap: this.bloodNormalTex,
      normalScale: new THREE.Vector2(1.8, 1.8),
      color: 0x700508,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    for (let i = 0; i < 48; i++) {
      const m = new THREE.Mesh(this.bloodPoolGeo, this.bloodPoolMat);
      m.visible = false;
      m.receiveShadow = true;
      scene.add(m);
      this.bloodPools.push({ mesh: m, life: 0, curScale: 0.2, targetScale: 1.0, growSpeed: 2.0, stretch: 1.0 });
    }

    // 4. Pooled bullet scorch decals on ground/road (24)
    this.decalGeo = new THREE.CircleGeometry(0.11, 10);
    this.decalGeo.rotateX(-Math.PI / 2);
    this.decalMat = new THREE.MeshBasicMaterial({
      color: 0x161210,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    for (let i = 0; i < 24; i++) {
      const m = new THREE.Mesh(this.decalGeo, this.decalMat);
      m.visible = false;
      scene.add(m);
      this.decals.push({ mesh: m, life: 0 });
    }

    // Brief impact flash light
    this.impactLight = new THREE.PointLight(0xffa040, 0, 10, 1.8);
    scene.add(this.impactLight);
  }

  spawnBloodPool(
    x: number,
    z: number,
    targetScale = 1.0,
    growSpeed = 2.2,
    dirYaw: number | null = null,
    stretch = 1.0
  ): void {
    const p = this.bloodPools[this.bloodPoolCursor];
    this.bloodPoolCursor = (this.bloodPoolCursor + 1) % this.bloodPools.length;
    p.mesh.position.set(x, 0.039 + (this.bloodPoolCursor % 5) * 0.0004, z);
    p.mesh.rotation.y = dirYaw !== null ? dirYaw : Math.random() * Math.PI * 2;
    p.curScale = Math.min(0.32, targetScale * 0.35);
    p.targetScale = targetScale;
    p.growSpeed = growSpeed;
    p.stretch = stretch;
    p.mesh.scale.set(p.curScale, 1, p.curScale * p.stretch);
    p.mesh.visible = true;
    p.life = 45;
  }

  spawnBloodBurst(point: THREE.Vector3, shotDir?: THREE.Vector3 | null, options: BloodBurstOptions = {}): void {
    const { headshot = false, heavy = false } = options;
    if (shotDir && shotDir.lengthSq() > 1e-6) {
      this._dir.copy(shotDir).normalize();
    } else {
      this._dir.set(0, 0, -1);
    }
    this._negDir.copy(this._dir).negate();
    const dir = this._dir;
    const negDir = this._negDir;

    const dirYaw = Math.atan2(dir.x, dir.z);
    const streaks = headshot ? 72 : heavy ? 52 : 40;
    const droplets = headshot ? 42 : heavy ? 32 : 24;
    const mistCount = headshot ? 20 : heavy ? 14 : 10;
    const burstSheets = headshot ? 5 : heavy ? 4 : 3;

    // 1. Velocity-stretched 3D glossy liquid arterial blood streaks (30% entry + 70% exit jet)
    for (let k = 0; k < streaks; k++) {
      const i = this.streakCursor;
      this.streakCursor = (this.streakCursor + 1) % this.streakCount;
      const isExit = k > streaks * 0.3;
      const baseDir = isExit ? dir : negDir;
      const offsetExit = isExit ? 0.2 : -0.05;

      this.streakPos[i * 3] = point.x + dir.x * offsetExit + (Math.random() - 0.5) * 0.14;
      this.streakPos[i * 3 + 1] = point.y + (Math.random() - 0.5) * 0.16;
      this.streakPos[i * 3 + 2] = point.z + dir.z * offsetExit + (Math.random() - 0.5) * 0.14;

      const sp = (isExit ? (headshot ? 7.6 : 5.8) : 3.2) * (0.45 + Math.random() * 0.95);
      const spread = headshot ? 0.88 : 0.66;
      this.streakVel[i * 3] = baseDir.x * sp + (Math.random() - 0.5) * sp * spread;
      this.streakVel[i * 3 + 1] = baseDir.y * sp * 0.45 + 0.95 + Math.random() * (headshot ? 3.5 : 2.3);
      this.streakVel[i * 3 + 2] = baseDir.z * sp + (Math.random() - 0.5) * sp * spread;

      this.streakLife[i] = 0.45 + Math.random() * 0.55;
      this.streakMaxLife[i] = this.streakLife[i];
      this.streakWidth[i] = (headshot ? 1.15 : 0.85) * (0.65 + Math.random() * 0.75);
    }

    // 1b. Mid-air alpha-erosion liquid splash sheets at entry & exit wound
    for (let s = 0; s < burstSheets; s++) {
      const b = this.fluidBursts[this.fluidBurstCursor];
      this.fluidBurstCursor = (this.fluidBurstCursor + 1) % this.fluidBursts.length;
      const isExit = s > 0;
      const push = isExit ? 0.18 + s * 0.12 : -0.06;
      b.mesh.position.set(
        point.x + dir.x * push + (Math.random() - 0.5) * 0.12,
        point.y + (Math.random() - 0.5) * 0.14,
        point.z + dir.z * push + (Math.random() - 0.5) * 0.12
      );
      b.mesh.rotation.set(
        (Math.random() - 0.5) * 1.15,
        dirYaw + (s % 2 === 0 ? Math.PI * 0.5 : 0) + (Math.random() - 0.5) * 0.7,
        Math.random() * Math.PI * 2
      );
      b.age = 0.001;
      b.maxAge = (headshot ? 0.48 : 0.4) + Math.random() * 0.12;
      b.startScale = headshot ? 0.22 : 0.16;
      b.endScale = (headshot ? 1.22 : heavy ? 0.98 : 0.82) * (0.85 + Math.random() * 0.35);
      const drift = isExit ? 1.4 + Math.random() * 1.6 : -0.4;
      b.vel.set(
        dir.x * drift + (Math.random() - 0.5) * 0.8,
        0.4 + Math.random() * 0.9,
        dir.z * drift + (Math.random() - 0.5) * 0.8
      );
      b.mat.uniforms.uErosion.value = 0.02;
      b.mat.uniforms.uOpacity.value = 0.96;
      b.mesh.scale.setScalar(b.startScale);
      b.mesh.visible = true;
    }

    // 1c. Fine secondary arterial spray droplets
    for (let k = 0; k < droplets; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      const isExit = k > droplets * 0.34;
      const baseDir = isExit ? dir : negDir;
      const offsetExit = isExit ? 0.22 : -0.05;

      this.pos[i * 3] = point.x + dir.x * offsetExit + (Math.random() - 0.5) * 0.14;
      this.pos[i * 3 + 1] = point.y + (Math.random() - 0.5) * 0.16;
      this.pos[i * 3 + 2] = point.z + dir.z * offsetExit + (Math.random() - 0.5) * 0.14;

      const sp = (isExit ? (headshot ? 6.5 : 5.0) : 2.6) * (0.45 + Math.random() * 0.95);
      const spread = headshot ? 0.95 : 0.72;
      this.vel[i * 3] = baseDir.x * sp + (Math.random() - 0.5) * sp * spread;
      this.vel[i * 3 + 1] = baseDir.y * sp * 0.5 + 0.8 + Math.random() * (headshot ? 3.0 : 1.9);
      this.vel[i * 3 + 2] = baseDir.z * sp + (Math.random() - 0.5) * sp * spread;

      const tone = Math.random();
      this.col[i * 3] = 0.34 + tone * 0.34;
      this.col[i * 3 + 1] = 0.012 + tone * 0.018;
      this.col[i * 3 + 2] = 0.016 + tone * 0.022;
      this.life[i] = 0.4 + Math.random() * 0.45;
      this.maxLife[i] = this.life[i];
      this.gravity[i] = 11.8;
      this.isBlood[i] = 1;
    }

    // 2. Volumetric crimson blood mist clouds billowing outward
    for (let k = 0; k < mistCount; k++) {
      const i = this.mistCursor;
      this.mistCursor = (this.mistCursor + 1) % this.mistCount;
      const isExit = k > mistCount * 0.3;
      const push = isExit ? 1.4 + Math.random() * 2.2 : -0.5 - Math.random() * 0.8;
      this.mistPos[i * 3] = point.x + (Math.random() - 0.5) * 0.18;
      this.mistPos[i * 3 + 1] = point.y + (Math.random() - 0.5) * 0.18;
      this.mistPos[i * 3 + 2] = point.z + (Math.random() - 0.5) * 0.18;

      this.mistVel[i * 3] = dir.x * push + (Math.random() - 0.5) * 1.4;
      this.mistVel[i * 3 + 1] = 0.35 + Math.random() * 1.25;
      this.mistVel[i * 3 + 2] = dir.z * push + (Math.random() - 0.5) * 1.4;

      this.mistAge[i] = 0.001;
      this.mistMax[i] = (headshot ? 0.95 : 0.72) + Math.random() * 0.45;
      this.mistSize[i] = (headshot ? 0.32 : 0.22) + Math.random() * 0.18;
      this.mistAlpha[i] = 0;
      this.mistRot[i] = Math.random() * Math.PI * 2;
      this.mistRotVel[i] = (Math.random() - 0.5) * 3.0;
    }

    // 3. Immediate directional Sobel normal-mapped wet blood splatters along the exit arc
    const splatterCount = headshot ? 5 : heavy ? 4 : 3;
    for (let s = 0; s < splatterCount; s++) {
      const dist = 0.35 + s * (headshot ? 0.68 : 0.52) + Math.random() * 0.35;
      const gx = point.x + dir.x * dist + (Math.random() - 0.5) * 0.72;
      const gz = point.z + dir.z * dist + (Math.random() - 0.5) * 0.72;
      this.spawnBloodPool(
        gx,
        gz,
        (headshot ? 0.95 : 0.65) + Math.random() * 0.55,
        6.5,
        dirYaw + (Math.random() - 0.5) * 0.45,
        1.35 + Math.random() * 0.55
      );
    }

    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  /**
   * Lucille 360° Head-Explosion Finisher:
   * Blasts arterial streaks, mid-air liquid sheets, mist clouds, 24 tumbling skull/brain gibs
   * and directional wet asphalt blood pools in every direction around the crushed head.
   */
  spawnHeadExplosion(headPos: THREE.Vector3, smashDir?: THREE.Vector3 | null): void {
    if (smashDir && smashDir.lengthSq() > 1e-6) {
      this._dir.copy(smashDir).normalize();
    } else {
      this._dir.set(0, 0, -1);
    }
    const dir = this._dir;

    // 1. 150 velocity-stretched 3D arterial blood streaks blasting radially in 360°
    for (let k = 0; k < 150; k++) {
      const i = this.streakCursor;
      this.streakCursor = (this.streakCursor + 1) % this.streakCount;
      const theta = Math.random() * Math.PI * 2;
      const elev = 0.05 + Math.random() * 0.92;
      const hFrac = Math.sqrt(Math.max(0.05, 1 - elev * elev));
      const sp = 4.2 + Math.random() * 7.8;

      this.streakPos[i * 3] = headPos.x + (Math.random() - 0.5) * 0.16;
      this.streakPos[i * 3 + 1] = headPos.y + (Math.random() - 0.5) * 0.14;
      this.streakPos[i * 3 + 2] = headPos.z + (Math.random() - 0.5) * 0.16;

      this.streakVel[i * 3] = Math.cos(theta) * hFrac * sp + dir.x * 2.1;
      this.streakVel[i * 3 + 1] = elev * sp + 1.4;
      this.streakVel[i * 3 + 2] = Math.sin(theta) * hFrac * sp + dir.z * 2.1;

      this.streakLife[i] = 0.55 + Math.random() * 0.65;
      this.streakMaxLife[i] = this.streakLife[i];
      this.streakWidth[i] = 1.25 + Math.random() * 0.95;
    }

    // 2. 10 crossing mid-air alpha-erosion liquid burst sheets in a 360° crown
    for (let s = 0; s < 10; s++) {
      const b = this.fluidBursts[this.fluidBurstCursor];
      this.fluidBurstCursor = (this.fluidBurstCursor + 1) % this.fluidBursts.length;
      const ang = (s / 10) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const radialPush = 0.25 + Math.random() * 0.35;
      b.mesh.position.set(
        headPos.x + Math.cos(ang) * radialPush,
        headPos.y + (Math.random() - 0.3) * 0.22,
        headPos.z + Math.sin(ang) * radialPush
      );
      b.mesh.rotation.set(
        (Math.random() - 0.5) * 1.3,
        ang + (s % 2 === 0 ? Math.PI * 0.5 : 0),
        Math.random() * Math.PI * 2
      );
      b.age = 0.001;
      b.maxAge = 0.55 + Math.random() * 0.18;
      b.startScale = 0.28;
      b.endScale = 1.25 + Math.random() * 0.7;
      const drift = 1.8 + Math.random() * 2.2;
      b.vel.set(Math.cos(ang) * drift + dir.x * 0.8, 0.9 + Math.random() * 1.4, Math.sin(ang) * drift + dir.z * 0.8);
      b.mat.uniforms.uErosion.value = 0.02;
      b.mat.uniforms.uOpacity.value = 0.98;
      b.mesh.scale.setScalar(b.startScale);
      b.mesh.visible = true;
    }

    // 3. 85 fine arterial spray droplets in 360°
    for (let k = 0; k < 85; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      const ang = Math.random() * Math.PI * 2;
      const sp = 3.2 + Math.random() * 7.2;
      this.pos[i * 3] = headPos.x + (Math.random() - 0.5) * 0.16;
      this.pos[i * 3 + 1] = headPos.y + (Math.random() - 0.5) * 0.16;
      this.pos[i * 3 + 2] = headPos.z + (Math.random() - 0.5) * 0.16;
      this.vel[i * 3] = Math.cos(ang) * sp + dir.x * 1.6;
      this.vel[i * 3 + 1] = 1.4 + Math.random() * 5.2;
      this.vel[i * 3 + 2] = Math.sin(ang) * sp + dir.z * 1.6;
      const tone = Math.random();
      this.col[i * 3] = 0.38 + tone * 0.36;
      this.col[i * 3 + 1] = 0.012 + tone * 0.018;
      this.col[i * 3 + 2] = 0.014 + tone * 0.02;
      this.life[i] = 0.52 + Math.random() * 0.55;
      this.maxLife[i] = this.life[i];
      this.gravity[i] = 12.2;
      this.isBlood[i] = 1;
    }

    // 4. 36 volumetric crimson mist clouds billowing outward in 360°
    for (let k = 0; k < 36; k++) {
      const i = this.mistCursor;
      this.mistCursor = (this.mistCursor + 1) % this.mistCount;
      const ang = (k / 36) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const push = 1.4 + Math.random() * 2.8;
      this.mistPos[i * 3] = headPos.x + (Math.random() - 0.5) * 0.2;
      this.mistPos[i * 3 + 1] = headPos.y + (Math.random() - 0.5) * 0.2;
      this.mistPos[i * 3 + 2] = headPos.z + (Math.random() - 0.5) * 0.2;
      this.mistVel[i * 3] = Math.cos(ang) * push + dir.x * 0.8;
      this.mistVel[i * 3 + 1] = 0.4 + Math.random() * 2.1;
      this.mistVel[i * 3 + 2] = Math.sin(ang) * push + dir.z * 0.8;
      this.mistAge[i] = 0.001;
      this.mistMax[i] = 1.05 + Math.random() * 0.55;
      this.mistSize[i] = 0.38 + Math.random() * 0.24;
      this.mistAlpha[i] = 0;
      this.mistRot[i] = Math.random() * Math.PI * 2;
      this.mistRotVel[i] = (Math.random() - 0.5) * 3.5;
    }

    // 5. 24 tumbling 3D skull bone, flesh & brain chunks flying 360° & bouncing on pavement
    for (let k = 0; k < 24; k++) {
      const g = this.goreGibs[this.goreGibCursor];
      this.goreGibCursor = (this.goreGibCursor + 1) % this.goreGibs.length;
      const ang = (k / 24) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const sp = 3.2 + Math.random() * 6.3;
      g.mesh.position.set(
        headPos.x + (Math.random() - 0.5) * 0.14,
        headPos.y + (Math.random() - 0.5) * 0.12,
        headPos.z + (Math.random() - 0.5) * 0.14
      );
      g.mesh.scale.setScalar(0.75 + Math.random() * 0.95);
      g.mesh.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
      g.vel.set(Math.cos(ang) * sp + dir.x * 1.9, 2.8 + Math.random() * 5.4, Math.sin(ang) * sp + dir.z * 1.9);
      g.spin.set((Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18, (Math.random() - 0.5) * 18);
      g.life = 6.5;
      g.bounces = 0;
      g.mesh.visible = true;
    }

    // 6. 8 immediate directional Sobel normal-mapped wet blood pools in a 360° ring
    for (let s = 0; s < 8; s++) {
      const ang = (s / 8) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
      const r = 0.6 + Math.random() * 2.8;
      this.spawnBloodPool(
        headPos.x + Math.cos(ang) * r,
        headPos.z + Math.sin(ang) * r,
        0.95 + Math.random() * 0.75,
        7.5,
        ang,
        1.45 + Math.random() * 0.55
      );
    }

    this.impactLight.position.copy(headPos);
    this.impactLight.color.setHex(0xb8080c);
    this.impactLight.intensity = 14;
    this.lightTimer = 0.09;

    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  /**
   * Pulsing arterial blood jet erupting from the severed neck stump while headless body collapses.
   */
  spawnNeckSpurt(neckPos: THREE.Vector3, neckUp?: THREE.Vector3 | null): void {
    const up = neckUp || this._upAxis;
    for (let k = 0; k < 10; k++) {
      const i = this.streakCursor;
      this.streakCursor = (this.streakCursor + 1) % this.streakCount;
      const sp = 2.6 + Math.random() * 3.4;
      this.streakPos[i * 3] = neckPos.x + (Math.random() - 0.5) * 0.06;
      this.streakPos[i * 3 + 1] = neckPos.y + (Math.random() - 0.5) * 0.05;
      this.streakPos[i * 3 + 2] = neckPos.z + (Math.random() - 0.5) * 0.06;
      this.streakVel[i * 3] = up.x * sp + (Math.random() - 0.5) * 1.4;
      this.streakVel[i * 3 + 1] = Math.max(1.2, up.y * sp) + Math.random() * 1.6;
      this.streakVel[i * 3 + 2] = up.z * sp + (Math.random() - 0.5) * 1.4;
      this.streakLife[i] = 0.36 + Math.random() * 0.32;
      this.streakMaxLife[i] = this.streakLife[i];
      this.streakWidth[i] = 0.9 + Math.random() * 0.55;
    }
    for (let k = 0; k < 6; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      this.pos[i * 3] = neckPos.x + (Math.random() - 0.5) * 0.06;
      this.pos[i * 3 + 1] = neckPos.y + (Math.random() - 0.5) * 0.05;
      this.pos[i * 3 + 2] = neckPos.z + (Math.random() - 0.5) * 0.06;
      this.vel[i * 3] = up.x * 2.2 + (Math.random() - 0.5) * 1.5;
      this.vel[i * 3 + 1] = 1.6 + Math.random() * 2.2;
      this.vel[i * 3 + 2] = up.z * 2.2 + (Math.random() - 0.5) * 1.5;
      this.col[i * 3] = 0.55;
      this.col[i * 3 + 1] = 0.015;
      this.col[i * 3 + 2] = 0.02;
      this.life[i] = 0.4 + Math.random() * 0.35;
      this.maxLife[i] = this.life[i];
      this.gravity[i] = 12.0;
      this.isBlood[i] = 1;
    }
    if (Math.random() < 0.45) {
      this.spawnBloodPool(
        neckPos.x + (Math.random() - 0.5) * 0.65,
        neckPos.z + (Math.random() - 0.5) * 0.65,
        0.55 + Math.random() * 0.45,
        5.5
      );
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  spawnImpact(point: THREE.Vector3, normal?: THREE.Vector3 | null, kind: ImpactSurfaceKind | string = 'asphalt'): void {
    if (kind === 'flesh') {
      if (normal) this._negDir.copy(normal).negate();
      else this._negDir.set(0, 0, -1);
      this.spawnBloodBurst(point, this._negDir, { heavy: false });
      return;
    }
    const n = normal || this._defaultNormal;
    let r = 1;
    let g = 0.8;
    let b = 0.4;
    let num = 12;
    let speed = 4.5;
    let grav = 10.5;
    let lifeBase = 0.35;

    if (kind === 'metal') {
      r = 1.0;
      g = 0.72;
      b = 0.22;
      num = 18;
      speed = 6.2;
      grav = 11.5;
      lifeBase = 0.32;
      this.impactLight.position.copy(point);
      this.impactLight.color.setHex(0xffb444);
      this.impactLight.intensity = 28;
      this.lightTimer = 0.06;
    } else if (kind === 'dirt' || kind === 'desert') {
      r = 0.62;
      g = 0.48;
      b = 0.34;
      num = 14;
      speed = 3.2;
      grav = 6.5;
      lifeBase = 0.65;
    } else if (kind === 'wood') {
      r = 0.56;
      g = 0.4;
      b = 0.24;
      num = 12;
      speed = 3.8;
      grav = 9.0;
      lifeBase = 0.42;
    } else {
      r = 0.96;
      g = 0.76;
      b = 0.44;
      num = 14;
      speed = 5.2;
      grav = 11.0;
      lifeBase = 0.34;
    }

    for (let k = 0; k < num; k++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.count;
      this.pos[i * 3] = point.x + (Math.random() - 0.5) * 0.06;
      this.pos[i * 3 + 1] = point.y + (Math.random() - 0.5) * 0.06;
      this.pos[i * 3 + 2] = point.z + (Math.random() - 0.5) * 0.06;

      const sp = speed * (0.45 + Math.random() * 0.85);
      this.vel[i * 3] = n.x * sp + (Math.random() - 0.5) * sp * 1.1;
      this.vel[i * 3 + 1] = Math.max(0.4, n.y * sp) + Math.random() * sp * 0.65;
      this.vel[i * 3 + 2] = n.z * sp + (Math.random() - 0.5) * sp * 1.1;

      const shade = 0.78 + Math.random() * 0.35;
      this.col[i * 3] = Math.min(1, r * shade);
      this.col[i * 3 + 1] = Math.min(1, g * shade);
      this.col[i * 3 + 2] = Math.min(1, b * shade);
      this.life[i] = lifeBase * (0.7 + Math.random() * 0.7);
      this.maxLife[i] = this.life[i];
      this.gravity[i] = grav;
      this.isBlood[i] = 0;
    }

    if (point.y < 0.25 && (kind === 'asphalt' || kind === 'dirt' || kind === 'desert')) {
      const d = this.decals[this.decalCursor];
      this.decalCursor = (this.decalCursor + 1) % this.decals.length;
      d.mesh.position.set(point.x, 0.036, point.z);
      d.mesh.scale.setScalar(0.8 + Math.random() * 0.6);
      d.mesh.visible = true;
      d.life = 18;
    }

    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  emitEngineSmoke(worldPos: THREE.Vector3): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.count;
    this.pos[i * 3] = worldPos.x + (Math.random() - 0.5) * 0.35;
    this.pos[i * 3 + 1] = worldPos.y + 0.1;
    this.pos[i * 3 + 2] = worldPos.z + (Math.random() - 0.5) * 0.35;
    this.vel[i * 3] = (Math.random() - 0.5) * 0.45;
    this.vel[i * 3 + 1] = 1.2 + Math.random() * 0.9;
    this.vel[i * 3 + 2] = (Math.random() - 0.5) * 0.45;
    const g = 0.22 + Math.random() * 0.16;
    this.col[i * 3] = g;
    this.col[i * 3 + 1] = g;
    this.col[i * 3 + 2] = g + 0.03;
    this.life[i] = 1.1 + Math.random() * 0.6;
    this.maxLife[i] = this.life[i];
    this.gravity[i] = -0.6;
    this.isBlood[i] = 0;
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  update(dt: number): void {
    if (this.lightTimer > 0) {
      this.lightTimer -= dt;
      if (this.lightTimer <= 0) this.impactLight.intensity = 0;
    }

    // Integrate droplets & sparks
    let dirty = false;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) continue;
      dirty = true;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.pos[i * 3 + 1] = -1000;
        continue;
      }
      this.vel[i * 3 + 1] -= this.gravity[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.pos[i * 3 + 1] < 0.035 && this.gravity[i] > 0) {
        if (this.isBlood[i]) {
          if (Math.random() < 0.14) {
            this.spawnBloodPool(this.pos[i * 3], this.pos[i * 3 + 2], 0.32 + Math.random() * 0.35, 9.0);
          }
          this.life[i] = 0;
          this.pos[i * 3 + 1] = -1000;
        } else {
          this.pos[i * 3 + 1] = 0.035;
          this.vel[i * 3 + 1] *= -0.3;
          this.vel[i * 3] *= 0.6;
          this.vel[i * 3 + 2] *= 0.6;
        }
      }
    }
    if (dirty) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.color.needsUpdate = true;
    }

    // Integrate velocity-stretched 3D glossy arterial blood streaks
    let streaksDirty = false;
    for (let i = 0; i < this.streakCount; i++) {
      if (this.streakLife[i] <= 0) continue;
      streaksDirty = true;
      this.streakLife[i] -= dt;
      if (this.streakLife[i] <= 0) {
        this.bloodStreaks.setMatrixAt(i, this._hiddenMat);
        continue;
      }
      const vx = this.streakVel[i * 3];
      const vy = this.streakVel[i * 3 + 1] - 12.6 * dt;
      const vz = this.streakVel[i * 3 + 2];
      const drag = Math.exp(-dt * 1.15);
      this.streakVel[i * 3] = vx * drag;
      this.streakVel[i * 3 + 1] = vy;
      this.streakVel[i * 3 + 2] = vz * drag;

      const px = this.streakPos[i * 3] + this.streakVel[i * 3] * dt;
      const py = this.streakPos[i * 3 + 1] + this.streakVel[i * 3 + 1] * dt;
      const pz = this.streakPos[i * 3 + 2] + this.streakVel[i * 3 + 2] * dt;
      this.streakPos[i * 3] = px;
      this.streakPos[i * 3 + 1] = py;
      this.streakPos[i * 3 + 2] = pz;

      if (py < 0.035) {
        if (Math.random() < 0.24) {
          const hitYaw = Math.atan2(this.streakVel[i * 3], this.streakVel[i * 3 + 2]);
          this.spawnBloodPool(px, pz, 0.34 + Math.random() * 0.38, 8.5, hitYaw, 1.45 + Math.random() * 0.45);
        }
        this.streakLife[i] = 0;
        this.bloodStreaks.setMatrixAt(i, this._hiddenMat);
        continue;
      }

      const speed = Math.hypot(this.streakVel[i * 3], this.streakVel[i * 3 + 1], this.streakVel[i * 3 + 2]);
      if (speed > 0.05) {
        this._streakVelDir.set(
          this.streakVel[i * 3] / speed,
          this.streakVel[i * 3 + 1] / speed,
          this.streakVel[i * 3 + 2] / speed
        );
        this._streakQuat.setFromUnitVectors(this._upAxis, this._streakVelDir);
      } else {
        this._streakQuat.identity();
      }
      const lifeRatio = clamp(this.streakLife[i] / this.streakMaxLife[i], 0.15, 1.0);
      const w = this.streakWidth[i] * (0.55 + lifeRatio * 0.45);
      const stretchLen = clamp(speed * 1.45, 1.2, 13.5) * lifeRatio;
      this._streakPos.set(px, py, pz);
      this._streakScale.set(w, stretchLen, w);
      this._streakMat.compose(this._streakPos, this._streakQuat, this._streakScale);
      this.bloodStreaks.setMatrixAt(i, this._streakMat);
    }
    if (streaksDirty) {
      this.bloodStreaks.instanceMatrix.needsUpdate = true;
    }

    // Animate mid-air alpha-erosion liquid splash sheets
    for (const b of this.fluidBursts) {
      if (b.age <= 0) continue;
      b.age += dt;
      const t = b.age / b.maxAge;
      if (t >= 1) {
        b.age = 0;
        b.mesh.visible = false;
        continue;
      }
      const expandT = 1 - Math.pow(1 - Math.min(1, t / 0.42), 3);
      const s = b.startScale + (b.endScale - b.startScale) * expandT;
      b.mesh.scale.setScalar(s);
      b.vel.y -= 3.2 * dt;
      b.mesh.position.addScaledVector(b.vel, dt);
      b.mat.uniforms.uErosion.value = 0.02 + Math.pow(t, 0.85) * 0.96;
      b.mat.uniforms.uOpacity.value = Math.min(1, t / 0.08) * Math.pow(1 - t, 0.75) * 0.96;
    }

    // Integrate volumetric crimson blood mist clouds
    let mistDirty = false;
    for (let i = 0; i < this.mistCount; i++) {
      if (this.mistAge[i] <= 0) continue;
      mistDirty = true;
      this.mistAge[i] += dt;
      const t = this.mistAge[i] / this.mistMax[i];
      if (t >= 1) {
        this.mistAge[i] = 0;
        this.mistAlpha[i] = 0;
        this.mistPos[i * 3 + 1] = -1000;
        continue;
      }
      const drag = Math.exp(-dt * 3.8);
      this.mistVel[i * 3] *= drag;
      this.mistVel[i * 3 + 2] *= drag;
      this.mistVel[i * 3 + 1] -= 2.4 * dt;
      this.mistPos[i * 3] += this.mistVel[i * 3] * dt;
      this.mistPos[i * 3 + 1] = Math.max(0.08, this.mistPos[i * 3 + 1] + this.mistVel[i * 3 + 1] * dt);
      this.mistPos[i * 3 + 2] += this.mistVel[i * 3 + 2] * dt;
      this.mistRot[i] += this.mistRotVel[i] * dt;
      this.mistSize[i] += dt * 0.72;
      const fadeIn = Math.min(1, t / 0.12);
      const fadeOut = Math.pow(1 - t, 1.4);
      this.mistAlpha[i] = fadeIn * fadeOut * 0.78;
    }
    if (mistDirty) {
      this.mistGeo.attributes.position.needsUpdate = true;
      this.mistGeo.attributes.aSize.needsUpdate = true;
      this.mistGeo.attributes.aAlpha.needsUpdate = true;
      this.mistGeo.attributes.aRot.needsUpdate = true;
    }

    // Expand glossy wet ground blood pools smoothly
    for (const p of this.bloodPools) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      if (p.curScale < p.targetScale) {
        p.curScale = damp(p.curScale, p.targetScale, p.growSpeed, dt);
        p.mesh.scale.set(p.curScale, 1, p.curScale * p.stretch);
      }
    }

    for (const d of this.decals) {
      if (d.life <= 0) continue;
      d.life -= dt;
      if (d.life <= 0) d.mesh.visible = false;
    }

    // Simulate tumbling 3D skull bone & crimson gore gibs
    for (const g of this.goreGibs) {
      if (g.life <= 0) continue;
      g.life -= dt;
      if (g.life <= 0) {
        g.mesh.visible = false;
        continue;
      }
      if (g.mesh.position.y > 0.048 || g.vel.y > 0) {
        g.vel.y -= 15.5 * dt;
        g.mesh.position.addScaledVector(g.vel, dt);
        g.mesh.rotation.x += g.spin.x * dt;
        g.mesh.rotation.y += g.spin.y * dt;
        g.mesh.rotation.z += g.spin.z * dt;
        if (g.mesh.position.y <= 0.045) {
          g.mesh.position.y = 0.045;
          if (g.bounces < 2 && Math.abs(g.vel.y) > 1.4) {
            g.bounces++;
            const hitYaw = Math.atan2(g.vel.x, g.vel.z);
            this.spawnBloodPool(
              g.mesh.position.x,
              g.mesh.position.z,
              0.55 + Math.random() * 0.5,
              7.0,
              hitYaw,
              1.35 + Math.random() * 0.4
            );
            g.vel.y = Math.abs(g.vel.y) * 0.36;
            g.vel.x *= 0.52;
            g.vel.z *= 0.52;
            g.spin.multiplyScalar(0.5);
          } else {
            g.vel.set(0, 0, 0);
            g.spin.set(0, 0, 0);
          }
        }
      }
    }
  }

  reset(): void {
    this.life.fill(0);
    this.pos.fill(-1000);
    this.geo.attributes.position.needsUpdate = true;

    this.streakLife.fill(0);
    for (let i = 0; i < this.streakCount; i++) {
      this.bloodStreaks.setMatrixAt(i, this._hiddenMat);
    }
    this.bloodStreaks.instanceMatrix.needsUpdate = true;

    this.mistAge.fill(0);
    this.mistAlpha.fill(0);
    this.mistPos.fill(-1000);
    this.mistGeo.attributes.position.needsUpdate = true;
    this.mistGeo.attributes.aAlpha.needsUpdate = true;

    for (const b of this.fluidBursts) {
      b.age = 0;
      b.mesh.visible = false;
    }
    for (const g of this.goreGibs) {
      g.life = 0;
      g.mesh.visible = false;
    }
    for (const p of this.bloodPools) {
      p.life = 0;
      p.mesh.visible = false;
    }
    for (const d of this.decals) {
      d.life = 0;
      d.mesh.visible = false;
    }
    this.lightTimer = 0;
    this.impactLight.intensity = 0;
  }

  dispose(): void {
    this.scene.remove(this.points, this.bloodStreaks, this.mistPoints, this.impactLight);
    for (const b of this.fluidBursts) {
      this.scene.remove(b.mesh);
      b.mat.dispose();
    }
    for (const g of this.goreGibs) this.scene.remove(g.mesh);
    this.goreGibGeo.dispose();
    for (const gm of this.goreGibMats) gm.dispose();
    for (const p of this.bloodPools) this.scene.remove(p.mesh);
    for (const d of this.decals) this.scene.remove(d.mesh);
    this.geo.dispose();
    this.mat.dispose();
    this.streakGeo.dispose();
    this.streakMat.dispose();
    this.fluidBurstGeo.dispose();
    this.mistGeo.dispose();
    this.mistMat.dispose();
    this.bloodPoolGeo.dispose();
    this.bloodPoolMat.dispose();
    this.discTex.dispose();
    this.bloodSplatterTex.dispose();
    this.bloodNormalTex.dispose();
    this.bloodBurstTex.dispose();
    this.decalGeo.dispose();
    this.decalMat.dispose();
  }
}
