import { describe, it, expect, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { ColabH100Adapter, serializeDuMalScene } from '../engine/adapters/ColabH100Adapter';
import { EntityWorld } from '../engine/EntityWorld';
import { AtmosphereSystem } from '../engine/AtmosphereSystem';
import { FlashlightSystem } from '../engine/FlashlightSystem';
import type { DuMalEngine } from '../engine/DuMalEngine';

function createMockEngine(): DuMalEngine {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 450);
  camera.position.set(10, 5, 12);
  camera.lookAt(0, 1, 0);

  const world = new EntityWorld('TestWorld');
  scene.add(world.getRoot());

  const cube = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ color: '#ff8800', roughness: 0.4 })
  );
  world.createEntity('HeroCube', {
    object3D: cube,
    transform: {
      position: new THREE.Vector3(1, 2, -3),
      rotation: new THREE.Euler(),
      scale: new THREE.Vector3(1, 1, 1),
    },
  });

  const atmosphere = new AtmosphereSystem(scene, 'cauldron_lake_night');
  const flashlight = new FlashlightSystem(scene);

  return {
    scene,
    camera,
    world,
    atmosphere,
    flashlight,
  } as unknown as DuMalEngine;
}

describe('ColabH100Adapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serializes a live Three.js DuMalEngine scene snapshot for H100 rendering', () => {
    const engine = createMockEngine();
    const snapshot = serializeDuMalScene(engine);

    expect(snapshot.engine).toBe('DuMalEngine');
    expect(snapshot.atmosphere.presetId).toBe('cauldron_lake_night');
    expect(snapshot.camera.position.x).toBeCloseTo(10);
    expect(snapshot.objects).toHaveLength(1);
    expect(snapshot.objects[0].name).toBe('HeroCube');
    expect(snapshot.objects[0].color).toBe('#ff8800');
    expect(snapshot.flashlight.enabled).toBe(true);
  });

  it('checks H100 health and renders a remote frame via HTTP', async () => {
    const engine = createMockEngine();
    const adapter = new ColabH100Adapter(engine, {
      baseUrl: 'https://h100-demo.trycloudflare.com',
      token: 'secret-token',
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            engine: 'DuMalEngine Colab H100 Renderer',
            version: '0.1.0',
            device: 'cuda:0',
            gpuName: 'NVIDIA H100 80GB HBM3',
            isH100: true,
            vramTotalGb: 80,
            vramUsedGb: 1.2,
            cudaVersion: '12.4',
            torchVersion: '2.5.1',
            availableBackends: ['cuda_pathtracer'],
            uploadedAssets: [],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          imageBase64: 'AAAA',
          mimeType: 'image/png',
          width: 1280,
          height: 720,
          samples: 8,
          backend: 'cuda_pathtracer',
          device: 'NVIDIA H100 80GB HBM3',
          renderTimeMs: 12.4,
        }),
        { status: 200 }
      );
    });

    const health = await adapter.checkHealth();
    expect(health.isH100).toBe(true);
    expect(health.vramTotalGb).toBe(80);

    const frame = await adapter.renderFrame({ width: 1280, height: 720, samples: 8 });
    expect(frame.dataUrl).toBe('data:image/png;base64,AAAA');
    expect(frame.renderTimeMs).toBeCloseTo(12.4);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
