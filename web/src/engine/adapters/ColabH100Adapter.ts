import * as THREE from 'three';
import type { DuMalEngine } from '../DuMalEngine';

export interface Vec3DTO {
  x: number;
  y: number;
  z: number;
}

export interface RemoteSceneObjectDTO {
  id: string;
  name: string;
  kind: 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'mesh';
  position: Vec3DTO;
  rotation: Vec3DTO;
  scale: Vec3DTO;
  boundsMin?: Vec3DTO;
  boundsMax?: Vec3DTO;
  color: string;
  emissive: string;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
  visible: boolean;
}

export interface RemoteSceneLightDTO {
  name: string;
  kind: 'point' | 'spot' | 'directional';
  position: Vec3DTO;
  direction?: Vec3DTO;
  color: string;
  intensity: number;
  distance: number;
  angle: number;
}

export interface RemoteSceneSnapshot {
  engine: string;
  version: string;
  timestamp: number;
  camera: {
    position: Vec3DTO;
    target: Vec3DTO;
    up: Vec3DTO;
    fov: number;
    near: number;
    far: number;
  };
  atmosphere: {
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
  };
  flashlight: {
    enabled: boolean;
    boosted: boolean;
    position: Vec3DTO;
    direction: Vec3DTO;
    intensity: number;
    angle: number;
  };
  objects: RemoteSceneObjectDTO[];
  lights: RemoteSceneLightDTO[];
}

export interface ColabRenderSettings {
  width?: number;
  height?: number;
  samples?: number;
  maxBounces?: number;
  backend?: 'auto' | 'cuda_pathtracer' | 'blender_cycles';
  format?: 'jpeg' | 'png';
  quality?: number;
  denoise?: boolean;
}

export interface ColabHealthInfo {
  status: string;
  engine: string;
  version: string;
  device: string;
  gpuName: string;
  isH100: boolean;
  vramTotalGb: number;
  vramUsedGb: number;
  cudaVersion: string | null;
  torchVersion: string | null;
  availableBackends: string[];
  uploadedAssets: string[];
}

export interface ColabRenderResult {
  imageBase64: string;
  mimeType: string;
  dataUrl: string;
  width: number;
  height: number;
  samples: number;
  backend: string;
  device: string;
  renderTimeMs: number;
}

export interface ColabH100AdapterOptions {
  baseUrl?: string;
  token?: string;
  streamIntervalMs?: number;
}

function toVec3(v: THREE.Vector3): Vec3DTO {
  return { x: Number(v.x.toFixed(4)), y: Number(v.y.toFixed(4)), z: Number(v.z.toFixed(4)) };
}

function inferObjectKind(obj: THREE.Object3D): RemoteSceneObjectDTO['kind'] {
  let detected: RemoteSceneObjectDTO['kind'] = 'box';
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      const geoType = child.geometry?.type ?? '';
      if (geoType.includes('Sphere')) detected = 'sphere';
      else if (geoType.includes('Cylinder')) detected = 'cylinder';
      else if (geoType.includes('Cone')) detected = 'cone';
      else if (geoType.includes('Plane')) detected = 'plane';
    }
  });
  return detected;
}

function extractMaterialProps(obj: THREE.Object3D): {
  color: string;
  emissive: string;
  emissiveIntensity: number;
  roughness: number;
  metalness: number;
} {
  let color = '#cbd5e1';
  let emissive = '#000000';
  let emissiveIntensity = 0;
  let roughness = 0.7;
  let metalness = 0.1;

  obj.traverse((child) => {
    if (child instanceof THREE.Mesh && child.material && !Array.isArray(child.material)) {
      const mat = child.material as THREE.MeshStandardMaterial;
      if (mat.color) color = `#${mat.color.getHexString()}`;
      if (mat.emissive) emissive = `#${mat.emissive.getHexString()}`;
      if (typeof mat.emissiveIntensity === 'number') emissiveIntensity = mat.emissiveIntensity;
      if (typeof mat.roughness === 'number') roughness = mat.roughness;
      if (typeof mat.metalness === 'number') metalness = mat.metalness;
    }
  });

  return { color, emissive, emissiveIntensity, roughness, metalness };
}

/**
 * Serializes a live DuMalEngine Three.js scene into a compact JSON snapshot
 * consumable by the Google Colab NVIDIA H100 remote GPU render server and MCP agents.
 */
export function serializeDuMalScene(engine: DuMalEngine): RemoteSceneSnapshot {
  const camDir = new THREE.Vector3();
  engine.camera.getWorldDirection(camDir);
  const camTarget = engine.camera.position.clone().addScaledVector(camDir, 15);
  const atmo = engine.atmosphere.getState();

  const objects: RemoteSceneObjectDTO[] = [];
  const lights: RemoteSceneLightDTO[] = [];
  const box = new THREE.Box3();
  const worldPos = new THREE.Vector3();

  for (const entity of engine.world.getAllEntities()) {
    const obj = entity.components.object3D;
    if (obj) {
      const isEnvPlane = entity.components.tags?.has('terrain') || entity.components.tags?.has('water');
      if (!isEnvPlane) {
        obj.updateWorldMatrix(true, true);
        box.setFromObject(obj);
        const mat = extractMaterialProps(obj);
        const kind = inferObjectKind(obj);
        const pos = entity.components.transform?.position ?? obj.position;
        const rot = entity.components.transform?.rotation ?? obj.rotation;
        const scl = entity.components.transform?.scale ?? obj.scale;

        objects.push({
          id: String(entity.id),
          name: entity.name,
          kind,
          position: toVec3(pos),
          rotation: { x: rot.x, y: rot.y, z: rot.z },
          scale: toVec3(scl),
          boundsMin: box.isEmpty() ? undefined : toVec3(box.min),
          boundsMax: box.isEmpty() ? undefined : toVec3(box.max),
          color: mat.color,
          emissive: mat.emissive,
          emissiveIntensity: mat.emissiveIntensity,
          roughness: mat.roughness,
          metalness: mat.metalness,
          visible: entity.active,
        });
      }

      obj.traverse((child) => {
        if (child instanceof THREE.PointLight || child instanceof THREE.SpotLight) {
          child.getWorldPosition(worldPos);
          lights.push({
            name: child.name || entity.name,
            kind: child instanceof THREE.SpotLight ? 'spot' : 'point',
            position: toVec3(worldPos),
            color: `#${child.color.getHexString()}`,
            intensity: child.intensity,
            distance: child.distance || 30,
            angle: child instanceof THREE.SpotLight ? child.angle : 0.6,
          });
        }
      });
    }
  }

  return {
    engine: 'DuMalEngine',
    version: '0.1.0',
    timestamp: Date.now(),
    camera: {
      position: toVec3(engine.camera.position),
      target: toVec3(camTarget),
      up: toVec3(engine.camera.up),
      fov: engine.camera.fov,
      near: engine.camera.near,
      far: engine.camera.far,
    },
    atmosphere: {
      presetId: atmo.id,
      sunElevation: atmo.sunElevation,
      sunAzimuth: atmo.sunAzimuth,
      zenithColor: atmo.zenithColor,
      horizonColor: atmo.horizonColor,
      groundColor: atmo.groundColor,
      fogColor: atmo.fogColor,
      fogDensity: atmo.fogDensity,
      sunColor: atmo.sunColor,
      sunIntensity: atmo.sunIntensity,
      ambientIntensity: atmo.ambientIntensity,
      cloudiness: atmo.cloudiness,
      starIntensity: atmo.starIntensity,
      exposure: atmo.exposure,
    },
    flashlight: {
      enabled: engine.flashlight.isEnabled(),
      boosted: engine.flashlight.isBoosted(),
      position: toVec3(engine.flashlight.light.position),
      direction: toVec3(camDir),
      intensity: engine.flashlight.light.intensity,
      angle: engine.flashlight.light.angle,
    },
    objects,
    lights,
  };
}

/**
 * Adapter that connects a local Three.js DuMalEngine instance to the remote
 * Google Colab NVIDIA H100 GPU Render Server over HTTPS and WebSockets.
 */
export class ColabH100Adapter {
  private readonly engine: DuMalEngine;
  private baseUrl: string;
  private token: string;
  private streamIntervalMs: number;

  private ws: WebSocket | null = null;
  private streamTimer: number | null = null;
  private inFlight = false;
  private lastHealth: ColabHealthInfo | null = null;

  private frameListeners: Array<(frame: ColabRenderResult) => void> = [];
  private statusListeners: Array<(status: string, isError?: boolean) => void> = [];

  constructor(engine: DuMalEngine, options: ColabH100AdapterOptions = {}) {
    this.engine = engine;
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.token = options.token ?? '';
    this.streamIntervalMs = options.streamIntervalMs ?? 250;
  }

  configure(baseUrl: string, token = ''): void {
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
    this.token = token.trim();
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  getLastHealth(): ColabHealthInfo | null {
    return this.lastHealth;
  }

  isStreaming(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  onFrame(listener: (frame: ColabRenderResult) => void): () => void {
    this.frameListeners.push(listener);
    return () => {
      this.frameListeners = this.frameListeners.filter((l) => l !== listener);
    };
  }

  onStatus(listener: (status: string, isError?: boolean) => void): () => void {
    this.statusListeners.push(listener);
    return () => {
      this.statusListeners = this.statusListeners.filter((l) => l !== listener);
    };
  }

  async checkHealth(): Promise<ColabHealthInfo> {
    this.ensureConfigured();
    const res = await fetch(`${this.baseUrl}/health`, {
      headers: this.buildHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Colab H100 /health failed (${res.status} ${res.statusText})`);
    }
    const data = (await res.json()) as ColabHealthInfo;
    this.lastHealth = data;
    this.emitStatus(`Connected: ${data.gpuName}${data.isH100 ? ' (H100)' : ''}`);
    return data;
  }

  async renderFrame(settings: ColabRenderSettings = {}): Promise<ColabRenderResult> {
    this.ensureConfigured();
    const snapshot = serializeDuMalScene(this.engine);
    const res = await fetch(`${this.baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.buildHeaders(),
      },
      body: JSON.stringify({
        scene: snapshot,
        settings: {
          width: settings.width ?? 1280,
          height: settings.height ?? 720,
          samples: settings.samples ?? 8,
          backend: settings.backend ?? 'auto',
          format: settings.format ?? 'png',
          quality: settings.quality ?? 92,
          denoise: settings.denoise ?? true,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Colab H100 /render failed (${res.status}): ${errText}`);
    }

    const raw = (await res.json()) as Omit<ColabRenderResult, 'dataUrl'>;
    const result: ColabRenderResult = {
      ...raw,
      dataUrl: `data:${raw.mimeType};base64,${raw.imageBase64}`,
    };
    this.emitFrame(result);
    return result;
  }

  async uploadAsset(file: File): Promise<{ assetId: string; bytes: number }> {
    this.ensureConfigured();
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${this.baseUrl}/upload-asset`, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: form,
    });
    if (!res.ok) {
      throw new Error(`Colab H100 /upload-asset failed (${res.status})`);
    }
    return (await res.json()) as { assetId: string; bytes: number };
  }

  startLiveStream(settings: ColabRenderSettings = {}): void {
    this.ensureConfigured();
    this.stopLiveStream();

    const wsUrl = this.baseUrl.replace(/^http/i, 'ws') + `/ws/stream${this.token ? `?token=${encodeURIComponent(this.token)}` : ''}`;
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.emitStatus('H100 live stream active');
      this.inFlight = false;
      this.sendStreamFrame(settings);
      this.streamTimer = globalThis.setInterval(() => {
        this.sendStreamFrame(settings);
      }, this.streamIntervalMs);
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'frame') {
          this.inFlight = false;
          this.emitFrame({
            imageBase64: msg.imageBase64,
            mimeType: msg.mimeType,
            dataUrl: `data:${msg.mimeType};base64,${msg.imageBase64}`,
            width: msg.width,
            height: msg.height,
            samples: msg.samples,
            backend: msg.backend,
            device: msg.device,
            renderTimeMs: msg.renderTimeMs,
          });
        } else if (msg.type === 'error') {
          this.inFlight = false;
          this.emitStatus(`H100 stream error: ${msg.message}`, true);
        }
      } catch {
        this.inFlight = false;
      }
    });

    ws.addEventListener('error', () => {
      this.emitStatus('WebSocket connection to Colab H100 failed', true);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.cleanupStreamTimer();
      this.ws = null;
      this.inFlight = false;
      this.emitStatus('H100 live stream closed');
    });
  }

  stopLiveStream(): void {
    this.cleanupStreamTimer();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.inFlight = false;
  }

  private sendStreamFrame(settings: ColabRenderSettings): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.inFlight) return;
    this.inFlight = true;
    const snapshot = serializeDuMalScene(this.engine);
    this.ws.send(
      JSON.stringify({
        type: 'render',
        scene: snapshot,
        settings: {
          width: settings.width ?? 640,
          height: settings.height ?? 360,
          samples: settings.samples ?? 2,
          backend: settings.backend ?? 'cuda_pathtracer',
          format: settings.format ?? 'jpeg',
          quality: settings.quality ?? 82,
        },
      })
    );
  }

  private buildHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private ensureConfigured(): void {
    if (!this.baseUrl) {
      throw new Error('Configure the Colab H100 server URL first');
    }
  }

  private cleanupStreamTimer(): void {
    if (this.streamTimer !== null) {
      globalThis.clearInterval(this.streamTimer);
      this.streamTimer = null;
    }
  }

  private emitFrame(frame: ColabRenderResult): void {
    for (const listener of this.frameListeners) {
      listener(frame);
    }
  }

  private emitStatus(status: string, isError = false): void {
    for (const listener of this.statusListeners) {
      listener(status, isError);
    }
  }

  dispose(): void {
    this.stopLiveStream();
  }
}
