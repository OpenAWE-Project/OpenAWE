import * as THREE from 'three';
import { EntityWorld, type EntityRecord } from './EntityWorld';
import { AtmosphereSystem, type AmbiancePreset } from './AtmosphereSystem';
import { FreeCameraController, type CameraControlMode } from './FreeCameraController';
import { FlashlightSystem } from './FlashlightSystem';
import { AssetLoader, type LoadedAsset } from './loaders/AssetLoader';
import { buildDemoWorld } from './DemoWorld';

export type RenderDebugMode = 'lit' | 'wireframe' | 'normals';

export interface EngineStats {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  entities: number;
}

export interface DuMalEngineOptions {
  container: HTMLElement;
  preset?: string;
  loadDemoScene?: boolean;
  shadows?: boolean;
  antialias?: boolean;
  maxPixelRatio?: number;
}

/**
 * DuMalEngine — Three.js Web Engine core.
 * Provides an ECS world, atmospheric sky & fog, dual-mode camera, flashlight,
 * animation mixers, debug visualization, and native Remedy/glTF asset loading.
 */
export class DuMalEngine {
  readonly container: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly world: EntityWorld;
  readonly atmosphere: AtmosphereSystem;
  readonly cameraController: FreeCameraController;
  readonly flashlight: FlashlightSystem;
  readonly assetLoader: AssetLoader;

  private readonly gridHelper: THREE.GridHelper;
  private readonly boundsGroup: THREE.Group;
  private readonly mixers: THREE.AnimationMixer[] = [];
  private readonly normalOverrideMaterial = new THREE.MeshNormalMaterial();

  private debugMode: RenderDebugMode = 'lit';
  private showGrid = false;
  private showBounds = false;
  private running = false;
  private rafId = 0;
  private lastTimestamp = 0;
  private elapsedTime = 0;
  private frameCounter = 0;
  private fpsAccumulator = 0;
  private currentFps = 60;
  private lastFrameMs = 16.6;

  private readonly resizeObserver: ResizeObserver;
  private onStatsListeners: Array<(stats: EngineStats) => void> = [];
  private onWorldChangeListeners: Array<() => void> = [];

  constructor(options: DuMalEngineOptions) {
    this.container = options.container;

    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: options.antialias ?? true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, options.maxPixelRatio ?? 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = options.shadows ?? true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.name = 'DuMalEngineScene';

    this.camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 450);
    this.camera.position.set(12, 6.5, 16);

    this.world = new EntityWorld('DuMalWorld');
    this.scene.add(this.world.getRoot());

    this.atmosphere = new AtmosphereSystem(this.scene, options.preset ?? 'bright_falls_dusk');
    this.renderer.toneMappingExposure = this.atmosphere.getState().exposure;

    this.cameraController = new FreeCameraController(this.camera, this.renderer.domElement);
    this.flashlight = new FlashlightSystem(this.scene);
    this.assetLoader = new AssetLoader();

    this.gridHelper = new THREE.GridHelper(100, 50, '#38bdf8', '#1e293b');
    this.gridHelper.visible = false;
    this.scene.add(this.gridHelper);

    this.boundsGroup = new THREE.Group();
    this.boundsGroup.name = 'DuMalBoundsDebug';
    this.boundsGroup.visible = false;
    this.scene.add(this.boundsGroup);

    if (options.loadDemoScene ?? true) {
      buildDemoWorld(this.world);
      this.cameraController.setTarget(0.5, 2.2, -1.5);
    }

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTimestamp = performance.now();
    this.tick(this.lastTimestamp);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  resize(): void {
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  async importFile(file: File): Promise<{ asset: LoadedAsset; entity: EntityRecord }> {
    const asset = await this.assetLoader.loadFile(file);
    return this.attachLoadedAsset(asset);
  }

  async importGLTFUrl(url: string, name?: string): Promise<{ asset: LoadedAsset; entity: EntityRecord }> {
    const asset = await this.assetLoader.loadGLTFUrl(url, name);
    return this.attachLoadedAsset(asset);
  }

  private attachLoadedAsset(asset: LoadedAsset): { asset: LoadedAsset; entity: EntityRecord } {
    // Auto-place imported object nicely above ground at clearing center
    const box = new THREE.Box3().setFromObject(asset.object);
    const offset = new THREE.Vector3(0, 0, 0);
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      offset.set(-center.x, -box.min.y + 0.15, -center.z);
    }

    const entity = this.world.createEntity(asset.name, {
      object3D: asset.object,
      transform: {
        position: offset,
        rotation: new THREE.Euler(),
        scale: new THREE.Vector3(1, 1, 1),
      },
      tags: new Set(['imported', asset.kind]),
      metadata: asset.metadata as Record<string, unknown> | undefined,
    });

    if (asset.animations.length > 0) {
      const mixer = new THREE.AnimationMixer(asset.object);
      for (const clip of asset.animations) {
        mixer.clipAction(clip).play();
      }
      this.mixers.push(mixer);
    }

    this.applyDebugModeToScene();
    this.rebuildBoundsHelpers();
    this.cameraController.focusOnObject(asset.object);
    this.notifyWorldChanged();

    return { asset, entity };
  }

  applyAmbiancePreset(presetId: string): AmbiancePreset {
    const state = this.atmosphere.applyPreset(presetId);
    this.renderer.toneMappingExposure = state.exposure;
    return state;
  }

  updateAmbiance(partial: Partial<AmbiancePreset>): AmbiancePreset {
    const state = this.atmosphere.updateState(partial);
    if (partial.exposure !== undefined) {
      this.renderer.toneMappingExposure = state.exposure;
    }
    return state;
  }

  setCameraMode(mode: CameraControlMode): void {
    this.cameraController.setMode(mode);
  }

  setDebugMode(mode: RenderDebugMode): void {
    this.debugMode = mode;
    this.applyDebugModeToScene();
  }

  getDebugMode(): RenderDebugMode {
    return this.debugMode;
  }

  setGridVisible(visible: boolean): void {
    this.showGrid = visible;
    this.gridHelper.visible = visible;
  }

  isGridVisible(): boolean {
    return this.showGrid;
  }

  setBoundsVisible(visible: boolean): void {
    this.showBounds = visible;
    this.boundsGroup.visible = visible;
    if (visible) {
      this.rebuildBoundsHelpers();
    }
  }

  isBoundsVisible(): boolean {
    return this.showBounds;
  }

  resetDemoWorld(): void {
    this.mixers.length = 0;
    this.world.clear();
    buildDemoWorld(this.world);
    this.applyDebugModeToScene();
    this.rebuildBoundsHelpers();
    this.camera.position.set(12, 6.5, 16);
    this.cameraController.setTarget(0.5, 2.2, -1.5);
    this.notifyWorldChanged();
  }

  onStats(listener: (stats: EngineStats) => void): () => void {
    this.onStatsListeners.push(listener);
    return () => {
      this.onStatsListeners = this.onStatsListeners.filter((l) => l !== listener);
    };
  }

  onWorldChanged(listener: () => void): () => void {
    this.onWorldChangeListeners.push(listener);
    return () => {
      this.onWorldChangeListeners = this.onWorldChangeListeners.filter((l) => l !== listener);
    };
  }

  getStats(): EngineStats {
    return {
      fps: this.currentFps,
      frameTimeMs: this.lastFrameMs,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      entities: this.world.count,
    };
  }

  private applyDebugModeToScene(): void {
    this.scene.overrideMaterial = this.debugMode === 'normals' ? this.normalOverrideMaterial : null;

    this.world.getRoot().traverse((node) => {
      if (node instanceof THREE.Mesh) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const mat of mats) {
          if ('wireframe' in mat && typeof mat.wireframe === 'boolean') {
            mat.wireframe = this.debugMode === 'wireframe';
          }
        }
      }
    });
  }

  private rebuildBoundsHelpers(): void {
    while (this.boundsGroup.children.length > 0) {
      const child = this.boundsGroup.children[0] as THREE.LineSegments;
      this.boundsGroup.remove(child);
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
    if (!this.showBounds) return;

    for (const entity of this.world.getAllEntities()) {
      const obj = entity.components.object3D;
      if (!obj || entity.components.tags?.has('terrain') || entity.components.tags?.has('water')) continue;
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) continue;
      const helper = new THREE.Box3Helper(box, new THREE.Color('#38bdf8'));
      this.boundsGroup.add(helper);
    }
  }

  /** Fires the `onWorldChanged` listeners; call after mutating `world` directly. */
  notifyWorldChanged(): void {
    for (const listener of this.onWorldChangeListeners) {
      listener();
    }
  }

  private tick(now: number): void {
    if (!this.running) return;
    this.rafId = requestAnimationFrame((ts) => this.tick(ts));

    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;
    const dt = Math.min(Math.max(rawDt, 0.0001), 0.1);
    this.elapsedTime += dt;
    this.lastFrameMs = dt * 1000;

    this.cameraController.update(dt);
    this.flashlight.update(this.camera);
    this.atmosphere.update(this.elapsedTime, this.camera.position);
    this.world.update(dt, this.elapsedTime);

    for (let i = this.mixers.length - 1; i >= 0; i--) {
      const mixer = this.mixers[i];
      const root = mixer.getRoot() as THREE.Object3D;
      if (root.parent === null) {
        this.mixers.splice(i, 1);
        mixer.stopAllAction();
        continue;
      }
      mixer.update(dt);
    }

    this.renderer.render(this.scene, this.camera);

    this.frameCounter++;
    this.fpsAccumulator += dt;
    if (this.fpsAccumulator >= 0.4) {
      this.currentFps = Math.round(this.frameCounter / this.fpsAccumulator);
      this.frameCounter = 0;
      this.fpsAccumulator = 0;
      const stats = this.getStats();
      for (const listener of this.onStatsListeners) {
        listener(stats);
      }
    }
  }

  dispose(): void {
    this.stop();
    this.resizeObserver.disconnect();
    this.cameraController.dispose();
    this.flashlight.dispose();
    this.atmosphere.dispose();
    this.normalOverrideMaterial.dispose();
    this.world.clear();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
