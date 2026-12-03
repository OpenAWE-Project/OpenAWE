import * as THREE from 'three';
import { Camera2D, type ScaleMode } from './Camera2D';
import { SpriteBatcher } from './SpriteBatcher';
import { Input2D } from './Input2D';

export interface Game2DOptions {
  designWidth: number;
  designHeight: number;
  scaleMode?: ScaleMode;
  integerScale?: boolean;
  /** Fixed simulation step in seconds. */
  fixedStep?: number;
  /** Simulation steps per frame before leftover time is dropped (prevents the spiral of death). */
  maxSteps?: number;
  /** Cap on `devicePixelRatio` for the backing buffer; high-DPI phones otherwise render 3x-4x pixels. */
  maxPixelRatio?: number;
  /** Force camera shake off/on; defaults to the `prefers-reduced-motion` media query. */
  reducedMotion?: boolean;
  /** Announce game status to screen readers through a live region (default true). */
  accessibleStatus?: boolean;
  backgroundColor?: number;
  backgroundAlpha?: number;
  /** Element that receives the touch layer; defaults to the canvas parent. */
  container?: HTMLElement;
  /** Create the joystick/touch layer on touch devices. */
  touchControls?: boolean;
}

export interface Game2DStats {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  sprites: number;
  batches: number;
  /** Frames since `start()` that hit the step cap (`slow_frame` telemetry). */
  slowFrames: number;
}

/**
 * Base class for 2D games running on an existing THREE.WebGLRenderer (so a 2D mode can share
 * the GL context of a 3D DuMalEngine). Runs a fixed-timestep loop: `update(step)` zero or more
 * times per frame, then `draw()` once. Headless-safe: without a DOM nothing is attached.
 */
export abstract class Game2D {
  readonly scene = new THREE.Scene();
  readonly camera: Camera2D;
  readonly sprites: SpriteBatcher;
  readonly input = new Input2D();
  /** Total simulated time in seconds. */
  elapsed = 0;

  protected readonly renderer: THREE.WebGLRenderer;
  protected readonly fixedStep: number;

  private readonly maxSteps: number;
  private readonly maxPixelRatio: number;
  private readonly reducedMotion: boolean | undefined;
  private readonly accessibleStatus: boolean;
  private readonly backgroundColor: number;
  private readonly backgroundAlpha: number;
  private readonly container: HTMLElement | undefined;
  private readonly touchControls: boolean;
  private touchLayer: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private statusText = '';
  private resizeObserver: ResizeObserver | null = null;
  private running = false;
  private rafId = 0;
  private lastTimestamp = 0;
  private accumulator = 0;
  private slowFrames = 0;
  private fpsFrames = 0;
  private fpsTime = 0;
  private currentFps = 60;
  private lastFrameMs = 16.6;
  private readonly statsListeners: Array<(stats: Game2DStats) => void> = [];

  constructor(renderer: THREE.WebGLRenderer, options: Game2DOptions) {
    this.renderer = renderer;
    this.fixedStep = options.fixedStep ?? 1 / 60;
    this.maxSteps = options.maxSteps ?? 5;
    this.maxPixelRatio = options.maxPixelRatio ?? 2;
    this.reducedMotion = options.reducedMotion;
    this.accessibleStatus = options.accessibleStatus ?? true;
    this.backgroundColor = options.backgroundColor ?? 0x000000;
    this.backgroundAlpha = options.backgroundAlpha ?? 1;
    this.container = options.container;
    this.touchControls = options.touchControls ?? true;
    this.camera = new Camera2D(options.designWidth, options.designHeight, options.scaleMode ?? 'expand', options.integerScale ?? false);
    this.sprites = new SpriteBatcher(this.scene);
    this.input.setCamera(this.camera);
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Last text passed to `setStatus()` (empty string before the first call). */
  get status(): string {
    return this.statusText;
  }

  /** Touch layer overlaying the canvas while running (null headless or with touch controls disabled). */
  protected get overlay(): HTMLElement | null {
    return this.touchLayer;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.setupDom();
    this.resize();
    this.create();
    this.lastTimestamp = performance.now();
    this.accumulator = 0;
    this.slowFrames = 0;
    this.rafId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.teardownDom();
  }

  /** Sizes the renderer to its canvas and re-fits the camera. */
  resize(): void {
    const canvas = this.renderer.domElement;
    const width = Math.max(1, canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1));
    const height = Math.max(1, canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 1));
    const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(Math.min(dpr, this.maxPixelRatio));
    this.renderer.setSize(width, height);
    this.camera.resize(width, height);
  }

  /** Called once before the first frame, after DOM/input are attached. */
  protected create(): void {}

  /** Fixed-timestep simulation. */
  protected update(_dt: number): void {}

  /** Submit sprites through `this.sprites` here; begin/end are handled by the loop. */
  protected draw(): void {}

  /** Release game-owned GPU resources (textures) here; the renderer itself is never disposed. */
  protected onDestroy(): void {}

  /** Announces `text` to assistive technology (no-op headless or with `accessibleStatus: false`). */
  protected setStatus(text: string): void {
    this.statusText = text;
    if (this.statusEl) this.statusEl.textContent = text;
  }

  onStats(listener: (stats: Game2DStats) => void): () => void {
    this.statsListeners.push(listener);
    return () => {
      const i = this.statsListeners.indexOf(listener);
      if (i >= 0) this.statsListeners.splice(i, 1);
    };
  }

  getStats(): Game2DStats {
    const info = this.renderer.info.render;
    return {
      fps: this.currentFps,
      frameTimeMs: this.lastFrameMs,
      drawCalls: info.calls,
      triangles: info.triangles,
      sprites: this.sprites.drawCount,
      batches: this.sprites.batchCount,
      slowFrames: this.slowFrames,
    };
  }

  /** Snapshot for debuggers and agent tooling; games override it to add game-specific fields. */
  getGameState(): Record<string, unknown> {
    return { running: this.running, elapsed: this.elapsed, status: this.statusText, stats: this.getStats() };
  }

  /**
   * Runs `frames` fixed simulation steps back-to-back, then draws once. Unlike the rAF loop this advances
   * time even when the tab is hidden, so tests and agent tooling can drive the game deterministically.
   */
  step(frames = 1): void {
    for (let i = 0; i < frames; i++) {
      this.input.pollGamepad();
      this.elapsed += this.fixedStep;
      this.update(this.fixedStep);
      this.input.endFrame();
    }
    this.renderFrame(frames > 0 ? frames * this.fixedStep : 0);
  }

  dispose(): void {
    this.stop();
    this.onDestroy();
    this.sprites.dispose();
    this.input.dispose();
    this.statsListeners.length = 0;
  }

  private setupDom(): void {
    if (typeof document === 'undefined') return;
    const canvas = this.renderer.domElement as HTMLCanvasElement;
    const parent = this.container ?? canvas.parentElement;
    canvas.style.touchAction = 'none';
    if (typeof window !== 'undefined') this.input.attachKeys(window);
    const reduceMotion =
      this.reducedMotion ??
      (typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    this.camera.shakeEnabled = !reduceMotion;
    if (this.accessibleStatus) {
      const status = document.createElement('div');
      status.className = 'dumal-sr-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      (parent ?? document.body).appendChild(status);
      this.statusEl = status;
    }
    if (parent && this.touchControls) {
      const layer = document.createElement('div');
      layer.className = 'dumal-touch-layer';
      parent.appendChild(layer);
      this.touchLayer = layer;
      this.input.attachPointer(layer);
      const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const touchCapable = coarse || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
      this.input.enableJoystick(touchCapable);
    } else {
      this.input.attachPointer(canvas);
    }
    if (typeof ResizeObserver !== 'undefined' && parent) {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(parent);
    }
  }

  private teardownDom(): void {
    this.input.detachKeys();
    this.input.detachPointer();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.touchLayer?.remove();
    this.touchLayer = null;
    this.statusEl?.remove();
    this.statusEl = null;
    this.input.releaseAll();
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.tick);

    const rawDt = (now - this.lastTimestamp) / 1000;
    this.lastTimestamp = now;
    const frameDt = Math.min(Math.max(rawDt, 0), 0.25);
    this.lastFrameMs = frameDt * 1000;

    this.accumulator += frameDt;
    let steps = 0;
    while (this.accumulator >= this.fixedStep && steps < this.maxSteps) {
      this.input.pollGamepad();
      this.elapsed += this.fixedStep;
      this.update(this.fixedStep);
      this.input.endFrame();
      this.accumulator -= this.fixedStep;
      steps++;
    }
    if (this.accumulator >= this.fixedStep) {
      // Step cap hit: keep at most one step of debt so the next frame does not start already behind.
      this.accumulator = this.fixedStep;
      this.slowFrames++;
    }

    this.renderFrame(frameDt);

    this.fpsFrames++;
    this.fpsTime += frameDt;
    if (this.fpsTime >= 0.4) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsTime);
      this.fpsFrames = 0;
      this.fpsTime = 0;
      if (this.statsListeners.length > 0) {
        const stats = this.getStats();
        for (const listener of this.statsListeners) listener(stats);
      }
    }
  };

  /** Draws one frame through the sprite batcher and presents it to the renderer. */
  private renderFrame(frameDt: number): void {
    this.camera.update(frameDt);
    this.sprites.begin();
    this.draw();
    this.sprites.end();

    const viewport = this.camera.viewport;
    this.renderer.setViewport(viewport.x, viewport.y, viewport.width, viewport.height);
    this.renderer.setClearColor(this.backgroundColor, this.backgroundAlpha);
    this.renderer.render(this.scene, this.camera.camera);
  }
}
