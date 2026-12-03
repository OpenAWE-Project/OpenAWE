import * as THREE from 'three';

/**
 * `letterbox` shows exactly the design resolution with black bars (integer scaling optional),
 * `expand` keeps the design resolution as the minimum and reveals extra world on the longer axis,
 * `stretch` fills the viewport by distorting.
 */
export type ScaleMode = 'letterbox' | 'expand' | 'stretch';

export interface ViewRect {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

export interface Vec2Out {
  x: number;
  y: number;
}

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CAMERA_Z = 10;

/** Orthographic 2D camera in design units, with y pointing up and the camera position at the view center. */
export class Camera2D {
  readonly camera: THREE.OrthographicCamera;
  x = 0;
  y = 0;
  zoom = 1;
  rotation = 0;
  scaleMode: ScaleMode;
  integerScale: boolean;

  private viewWidth: number;
  private viewHeight: number;
  private viewportX = 0;
  private viewportY = 0;
  private viewportW: number;
  private viewportH: number;

  /** Device pixels per design unit, including zoom. */
  pixelScale = 1;
  /** Set false (e.g. for `prefers-reduced-motion`) to ignore `shake()` calls. */
  shakeEnabled = true;

  private shakeTime = 0;
  private shakeDuration = 0;
  private shakeAmount = 0;
  private shakeX = 0;
  private shakeY = 0;
  private readonly scratch = new THREE.Vector3();
  private readonly viewportRect: ViewportRect = { x: 0, y: 0, width: 0, height: 0 };

  constructor(
    readonly designWidth: number,
    readonly designHeight: number,
    scaleMode: ScaleMode = 'expand',
    integerScale = false,
  ) {
    this.scaleMode = scaleMode;
    this.integerScale = integerScale;
    this.viewWidth = designWidth;
    this.viewHeight = designHeight;
    this.viewportW = designWidth;
    this.viewportH = designHeight;
    this.camera = new THREE.OrthographicCamera(-designWidth / 2, designWidth / 2, designHeight / 2, -designHeight / 2, 0.1, 100);
    this.camera.position.z = CAMERA_Z;
    this.resize(designWidth, designHeight);
  }

  /** World-space rectangle currently visible (ignoring shake). */
  get left(): number {
    return this.x - this.viewWidth / (2 * this.zoom);
  }

  get right(): number {
    return this.x + this.viewWidth / (2 * this.zoom);
  }

  get bottom(): number {
    return this.y - this.viewHeight / (2 * this.zoom);
  }

  get top(): number {
    return this.y + this.viewHeight / (2 * this.zoom);
  }

  get visibleWidth(): number {
    return this.viewWidth / this.zoom;
  }

  get visibleHeight(): number {
    return this.viewHeight / this.zoom;
  }

  /** Canvas region (CSS pixels) the scene is rendered into; letterboxing leaves bars outside it. */
  get viewport(): Readonly<ViewportRect> {
    return this.viewportRect;
  }

  resize(viewWidth: number, viewHeight: number): void {
    const vw = Math.max(1, viewWidth);
    const vh = Math.max(1, viewHeight);
    this.viewportX = 0;
    this.viewportY = 0;
    this.viewportW = vw;
    this.viewportH = vh;

    const scaleX = vw / this.designWidth;
    const scaleY = vh / this.designHeight;
    let scale: number;
    if (this.scaleMode === 'letterbox') {
      scale = this.integerScale ? Math.max(1, Math.floor(Math.min(scaleX, scaleY))) : Math.min(scaleX, scaleY);
      this.viewportW = this.designWidth * scale;
      this.viewportH = this.designHeight * scale;
      this.viewportX = (vw - this.viewportW) / 2;
      this.viewportY = (vh - this.viewportH) / 2;
      this.viewWidth = this.designWidth;
      this.viewHeight = this.designHeight;
    } else if (this.scaleMode === 'expand') {
      scale = Math.min(scaleX, scaleY);
      this.viewWidth = vw / scale;
      this.viewHeight = vh / scale;
    } else {
      scale = Math.min(scaleX, scaleY);
      this.viewWidth = this.designWidth;
      this.viewHeight = this.designHeight;
    }

    this.pixelScale = scale * this.zoom;
    this.viewportRect.x = this.viewportX;
    this.viewportRect.y = this.viewportY;
    this.viewportRect.width = this.viewportW;
    this.viewportRect.height = this.viewportH;
    this.applyFrustum();
  }

  setZoom(zoom: number): void {
    this.zoom = Math.max(0.01, zoom);
    this.applyFrustum();
  }

  setScaleMode(mode: ScaleMode, integerScale = this.integerScale): void {
    this.scaleMode = mode;
    this.integerScale = integerScale;
    this.resize(this.viewportW, this.viewportH);
  }

  /** Exponentially smoothed follow; frame-rate independent. */
  follow(targetX: number, targetY: number, dt: number, smoothing = 10): void {
    const k = 1 - Math.exp(-smoothing * dt);
    this.x += (targetX - this.x) * k;
    this.y += (targetY - this.y) * k;
  }

  snapTo(x: number, y: number): void {
    this.x = x;
    this.y = y;
  }

  /** Keeps the view inside `bounds`; smaller bounds center the view instead. */
  clampTo(bounds: ViewRect): void {
    const hw = this.visibleWidth / 2;
    const hh = this.visibleHeight / 2;
    if (bounds.right - bounds.left <= hw * 2) {
      this.x = (bounds.left + bounds.right) / 2;
    } else {
      this.x = Math.min(Math.max(this.x, bounds.left + hw), bounds.right - hw);
    }
    if (bounds.top - bounds.bottom <= hh * 2) {
      this.y = (bounds.bottom + bounds.top) / 2;
    } else {
      this.y = Math.min(Math.max(this.y, bounds.bottom + hh), bounds.top - hh);
    }
  }

  shake(amount: number, duration: number): void {
    if (!this.shakeEnabled) return;
    this.shakeAmount = Math.max(this.shakeAmount, amount);
    this.shakeDuration = Math.max(this.shakeDuration, duration);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  /** Advances shake decay and writes the three.js camera transform. Call once per rendered frame. */
  update(dt: number): void {
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
      const k = this.shakeDuration > 0 ? this.shakeTime / this.shakeDuration : 0;
      this.shakeX = (Math.random() * 2 - 1) * this.shakeAmount * k;
      this.shakeY = (Math.random() * 2 - 1) * this.shakeAmount * k;
      if (this.shakeTime === 0) {
        this.shakeAmount = 0;
        this.shakeDuration = 0;
        this.shakeX = 0;
        this.shakeY = 0;
      }
    }
    this.camera.position.set(this.x + this.shakeX, this.y + this.shakeY, CAMERA_Z);
    this.camera.rotation.z = this.rotation;
    this.camera.updateMatrixWorld();
  }

  /** Converts canvas-relative CSS pixels (top-left origin) to world coordinates. */
  screenToWorld(screenX: number, screenY: number, out: Vec2Out): Vec2Out {
    const ndcX = ((screenX - this.viewportX) / this.viewportW) * 2 - 1;
    const ndcY = -(((screenY - this.viewportY) / this.viewportH) * 2 - 1);
    this.scratch.set(ndcX, ndcY, 0).unproject(this.camera);
    out.x = this.scratch.x;
    out.y = this.scratch.y;
    return out;
  }

  /** Converts world coordinates to canvas-relative CSS pixels (top-left origin). */
  worldToScreen(worldX: number, worldY: number, out: Vec2Out): Vec2Out {
    this.scratch.set(worldX, worldY, 0).project(this.camera);
    out.x = ((this.scratch.x + 1) / 2) * this.viewportW + this.viewportX;
    out.y = (1 - (this.scratch.y + 1) / 2) * this.viewportH + this.viewportY;
    return out;
  }

  private applyFrustum(): void {
    const hw = this.viewWidth / (2 * this.zoom);
    const hh = this.viewHeight / (2 * this.zoom);
    this.camera.left = -hw;
    this.camera.right = hw;
    this.camera.top = hh;
    this.camera.bottom = -hh;
    this.camera.updateProjectionMatrix();
  }
}
