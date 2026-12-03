import fs from 'node:fs';
import path from 'node:path';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SceneObjectState {
  id: string;
  name: string;
  kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'mesh';
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  color: string;
  emissive: string;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  visible: boolean;
}

export interface SceneLightState {
  name: string;
  kind: 'point' | 'spot' | 'directional';
  position: Vec3;
  color: string;
  intensity: number;
  distance: number;
  angle: number;
}

export interface AtmosphereState {
  presetId: string;
  sunElevation: number;
  sunAzimuth: number;
  zenithColor: string;
  horizonColor: string;
  groundColor: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  ambientIntensity: number;
  cloudiness: number;
  starIntensity: number;
  exposure: number;
}

export interface SceneSnapshot {
  engine: string;
  version: string;
  timestamp: number;
  camera: {
    position: Vec3;
    target: Vec3;
    up: Vec3;
    fov: number;
    near: number;
    far: number;
  };
  atmosphere: AtmosphereState;
  flashlight: {
    enabled: boolean;
    boosted: boolean;
    position: Vec3;
    direction: Vec3;
    intensity: number;
    angle: number;
  };
  objects: SceneObjectState[];
  lights: SceneLightState[];
}

export const ATMOSPHERE_PRESETS: Record<string, AtmosphereState> = {
  bright_falls_dusk: {
    presetId: 'bright_falls_dusk',
    sunElevation: 6,
    sunAzimuth: 225,
    zenithColor: '#0b162a',
    horizonColor: '#364d68',
    groundColor: '#0c131d',
    fogColor: '#1b2b3d',
    fogDensity: 0.018,
    sunColor: '#ffaa6b',
    sunIntensity: 1.65,
    ambientIntensity: 0.55,
    cloudiness: 0.55,
    starIntensity: 0.45,
    exposure: 1.12,
  },
  cauldron_lake_night: {
    presetId: 'cauldron_lake_night',
    sunElevation: -8,
    sunAzimuth: 195,
    zenithColor: '#030812',
    horizonColor: '#102136',
    groundColor: '#050911',
    fogColor: '#091524',
    fogDensity: 0.024,
    sunColor: '#6ea8e5',
    sunIntensity: 0.6,
    ambientIntensity: 0.34,
    cloudiness: 0.4,
    starIntensity: 1.0,
    exposure: 1.18,
  },
  american_nightmare_desert: {
    presetId: 'american_nightmare_desert',
    sunElevation: 12,
    sunAzimuth: 260,
    zenithColor: '#1d1533',
    horizonColor: '#c95c3c',
    groundColor: '#251715',
    fogColor: '#562f2b',
    fogDensity: 0.012,
    sunColor: '#ff884d',
    sunIntensity: 2.35,
    ambientIntensity: 0.62,
    cloudiness: 0.25,
    starIntensity: 0.3,
    exposure: 1.15,
  },
  overcast_mist: {
    presetId: 'overcast_mist',
    sunElevation: 28,
    sunAzimuth: 160,
    zenithColor: '#3c4a58',
    horizonColor: '#768694',
    groundColor: '#222b32',
    fogColor: '#5c6d7a',
    fogDensity: 0.026,
    sunColor: '#d9e4ee',
    sunIntensity: 1.2,
    ambientIntensity: 0.85,
    cloudiness: 0.88,
    starIntensity: 0.0,
    exposure: 1.0,
  },
  noon_clear: {
    presetId: 'noon_clear',
    sunElevation: 58,
    sunAzimuth: 145,
    zenithColor: '#1e5ba8',
    horizonColor: '#9bc4e6',
    groundColor: '#35483b',
    fogColor: '#8eb3d1',
    fogDensity: 0.006,
    sunColor: '#fff5e0',
    sunIntensity: 2.8,
    ambientIntensity: 0.9,
    cloudiness: 0.22,
    starIntensity: 0.0,
    exposure: 1.05,
  },
};

/**
 * Authoritative scene state store for headless MCP operation and live Studio synchronization.
 */
export class DuMalSceneStore {
  private nextId = 100;
  private snapshot: SceneSnapshot;

  constructor() {
    this.snapshot = this.createDefaultSnapshot();
  }

  private createDefaultSnapshot(): SceneSnapshot {
    return {
      engine: 'DuMalEngine',
      version: '0.1.0',
      timestamp: Date.now(),
      camera: {
        position: { x: 12, y: 6.5, z: 16 },
        target: { x: 0.5, y: 2.2, z: -1.5 },
        up: { x: 0, y: 1, z: 0 },
        fov: 60,
        near: 0.1,
        far: 450,
      },
      atmosphere: { ...ATMOSPHERE_PRESETS.bright_falls_dusk },
      flashlight: {
        enabled: true,
        boosted: false,
        position: { x: 12, y: 6.3, z: 16 },
        direction: { x: -0.5, y: -0.2, z: -0.8 },
        intensity: 42,
        angle: 0.58,
      },
      objects: [
        {
          id: '1',
          name: 'Safe Haven Cabin',
          kind: 'box',
          position: { x: -4.5, y: 1.6, z: -5.5 },
          rotation: { x: 0, y: 0.35, z: 0 },
          scale: { x: 5.6, y: 3.2, z: 4.4 },
          color: '#4c3526',
          emissive: '#ff9d3b',
          emissiveIntensity: 0.35,
          roughness: 0.88,
          metalness: 0.05,
          visible: true,
        },
        {
          id: '2',
          name: 'Watchtower Beacon',
          kind: 'cylinder',
          position: { x: 11.5, y: 6.0, z: -9.0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 2.6, y: 12.0, z: 2.6 },
          color: '#707b87',
          emissive: '#ffcf70',
          emissiveIntensity: 0.4,
          roughness: 0.82,
          metalness: 0.1,
          visible: true,
        },
      ],
      lights: [
        {
          name: 'Safe Haven Porch Light',
          kind: 'point',
          position: { x: -4.5, y: 2.6, z: -2.6 },
          color: '#ff9b44',
          intensity: 18,
          distance: 22,
          angle: 0.6,
        },
      ],
    };
  }

  getSnapshot(): SceneSnapshot {
    return structuredClone({ ...this.snapshot, timestamp: Date.now() });
  }

  replaceSnapshot(next: SceneSnapshot): void {
    this.snapshot = structuredClone(next);
  }

  spawnEntity(input: {
    name: string;
    kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'point_light' | 'spot_light' | 'gltf_url';
    position?: [number, number, number];
    rotation?: [number, number, number];
    scale?: [number, number, number];
    color?: string;
    emissive?: string;
    emissiveIntensity?: number;
    roughness?: number;
    metalness?: number;
    intensity?: number;
    distance?: number;
  }): { id: string; name: string } {
    const id = String(this.nextId++);
    const [x, y, z] = input.position ?? [0, 1.5, 0];

    if (input.kind === 'point_light' || input.kind === 'spot_light') {
      this.snapshot.lights.push({
        name: input.name,
        kind: input.kind === 'spot_light' ? 'spot' : 'point',
        position: { x, y, z },
        color: input.color ?? '#ffd580',
        intensity: input.intensity ?? 25,
        distance: input.distance ?? 30,
        angle: 0.65,
      });
      return { id, name: input.name };
    }

    const [rx, ry, rz] = input.rotation ?? [0, 0, 0];
    const [sx, sy, sz] = input.scale ?? [1, 1, 1];
    this.snapshot.objects.push({
      id,
      name: input.name,
      kind: input.kind === 'gltf_url' ? 'mesh' : input.kind,
      position: { x, y, z },
      rotation: { x: rx, y: ry, z: rz },
      scale: { x: sx, y: sy, z: sz },
      color: input.color ?? '#38bdf8',
      emissive: input.emissive ?? '#000000',
      emissiveIntensity: input.emissiveIntensity ?? 0,
      roughness: input.roughness ?? 0.55,
      metalness: input.metalness ?? 0.15,
      visible: true,
    });
    return { id, name: input.name };
  }

  updateEntity(input: {
    entityId?: string;
    name?: string;
    position?: [number, number, number];
    rotation?: [number, number, number];
    scale?: [number, number, number];
    color?: string;
    visible?: boolean;
  }): SceneObjectState | null {
    const target = this.snapshot.objects.find(
      (o) => (input.entityId && o.id === input.entityId) || (input.name && o.name === input.name)
    );
    if (!target) return null;
    if (input.position) target.position = { x: input.position[0], y: input.position[1], z: input.position[2] };
    if (input.rotation) target.rotation = { x: input.rotation[0], y: input.rotation[1], z: input.rotation[2] };
    if (input.scale) target.scale = { x: input.scale[0], y: input.scale[1], z: input.scale[2] };
    if (input.color) target.color = input.color;
    if (typeof input.visible === 'boolean') target.visible = input.visible;
    return target;
  }

  removeEntity(entityId?: string, name?: string): boolean {
    const before = this.snapshot.objects.length;
    this.snapshot.objects = this.snapshot.objects.filter(
      (o) => !((entityId && o.id === entityId) || (name && o.name === name))
    );
    return this.snapshot.objects.length < before;
  }

  setAtmosphere(params: Partial<AtmosphereState> & { preset?: string }): AtmosphereState {
    if (params.preset) {
      const preset = ATMOSPHERE_PRESETS[params.preset];
      if (!preset) {
        throw new Error(`Unknown preset "${params.preset}". Available: ${Object.keys(ATMOSPHERE_PRESETS).join(', ')}`);
      }
      this.snapshot.atmosphere = { ...preset };
    }
    const { preset: _ignored, ...rest } = params;
    Object.assign(this.snapshot.atmosphere, rest);
    return { ...this.snapshot.atmosphere };
  }

  setCamera(params: {
    position?: [number, number, number];
    target?: [number, number, number];
    fov?: number;
  }): SceneSnapshot['camera'] {
    if (params.position) {
      this.snapshot.camera.position = {
        x: params.position[0],
        y: params.position[1],
        z: params.position[2],
      };
    }
    if (params.target) {
      this.snapshot.camera.target = {
        x: params.target[0],
        y: params.target[1],
        z: params.target[2],
      };
    }
    if (typeof params.fov === 'number') {
      this.snapshot.camera.fov = params.fov;
    }
    return { ...this.snapshot.camera };
  }

  setFlashlight(params: { enabled?: boolean; boosted?: boolean }): SceneSnapshot['flashlight'] {
    if (typeof params.enabled === 'boolean') this.snapshot.flashlight.enabled = params.enabled;
    if (typeof params.boosted === 'boolean') this.snapshot.flashlight.boosted = params.boosted;
    this.snapshot.flashlight.intensity = this.snapshot.flashlight.boosted ? 95 : 42;
    return { ...this.snapshot.flashlight };
  }

  resetDemo(): void {
    this.snapshot = this.createDefaultSnapshot();
  }
}

const ASSET_ROOT = path.resolve(process.env.DUMAL_ASSET_ROOT ?? process.cwd());
const MAX_ASSET_BYTES = 32 * 1024 * 1024;
const ASSET_HEADER_BYTES = 64 * 1024;

function resolveAssetPath(filePath: string): string {
  const resolved = path.resolve(ASSET_ROOT, filePath);
  if (resolved !== ASSET_ROOT && !resolved.startsWith(ASSET_ROOT + path.sep)) {
    throw new Error(`Asset path must stay inside the allowlisted root (${ASSET_ROOT})`);
  }
  return resolved;
}

function readAssetHeader(filePath: string, size: number): Buffer {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(Math.min(size, ASSET_HEADER_BYTES));
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Inspects local Remedy .binmsh / .binfbx or .tex binary headers so agents can analyze
 * game assets directly without opening a GUI.
 */
export function inspectBinaryAsset(filePath: string): Record<string, unknown> {
  const resolved = resolveAssetPath(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`Not a regular file: ${resolved}`);
  }
  if (stat.size > MAX_ASSET_BYTES) {
    throw new Error(`File too large to inspect (${stat.size} bytes; limit ${MAX_ASSET_BYTES})`);
  }
  const buf = readAssetHeader(resolved, stat.size);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const ext = path.extname(resolved).toLowerCase();

  if (ext === '.binmsh' || ext === '.binfbx') {
    if (buf.byteLength < 20) throw new Error('File too small to be a valid .binmsh');
    const version = dv.getUint32(0, true);
    const vertexBufferSize = dv.getUint32(4, true);
    const indicesCount = dv.getUint32(8, true);
    const indicesType = dv.getUint32(12, true);
    const flags = dv.getUint32(16, true);
    return {
      path: resolved,
      format: 'BINMSH',
      fileSizeBytes: stat.size,
      version,
      supportedVersion: version === 19 || version === 20 || version === 21,
      vertexBufferSize,
      indicesCount,
      indicesTypeBytes: indicesType,
      flagsHex: `0x${flags.toString(16)}`,
    };
  }

  if (ext === '.tex') {
    if (buf.byteLength < 0x20) throw new Error('File too small to be a valid .tex');
    const rawType = dv.getUint32(0, true);
    const rawFormat = dv.getUint32(4, true);
    const width = dv.getUint32(8, true);
    const height = dv.getUint32(12, true);
    const depth = dv.getUint32(16, true);
    const mipmapCount = dv.getUint32(20, true);
    const typeNames: Record<number, string> = { 0: 'Texture2D', 1: 'Texture3D', 2: 'Cubemap' };
    const fmtNames: Record<number, string> = {
      1: 'BC1/DXT1',
      3: 'BC3/DXT5',
      4: 'RGBA8_LUT',
      5: 'BC1/DXT1',
      6: 'RGBA16F',
      7: 'BC3/DXT5',
      8: 'RGBA8',
      9: 'BC3/DXT5',
      10: 'RGBA16F',
    };
    return {
      path: resolved,
      format: 'TEX',
      fileSizeBytes: stat.size,
      textureType: typeNames[rawType] ?? `Unknown(${rawType})`,
      pixelFormat: fmtNames[rawFormat] ?? `Unknown(${rawFormat})`,
      width,
      height,
      depth,
      mipmapCount,
    };
  }

  return {
    path: resolved,
    format: ext.replace('.', '').toUpperCase() || 'BINARY',
    fileSizeBytes: stat.size,
  };
}
