import type * as THREE from 'three';
import type { AtlasFrame } from './TextureAtlas';
import type { DrawOptions, SpriteBatcher } from './SpriteBatcher';

/** Retained sprite state. Submit it each frame with `draw(batch)`. */
export class Sprite2D implements DrawOptions {
  x = 0;
  y = 0;
  layer = 0;
  z = 0;
  scaleX = 1;
  scaleY = 1;
  rotation = 0;
  anchorX = 0.5;
  anchorY = 0.5;
  r = 1;
  g = 1;
  b = 1;
  a = 1;
  flipX = false;
  flipY = false;
  visible = true;

  constructor(
    readonly texture: THREE.Texture,
    public frame: AtlasFrame | null = null,
    public width = frame?.w ?? 1,
    public height = frame?.h ?? 1,
  ) {}

  setPosition(x: number, y: number): this {
    this.x = x;
    this.y = y;
    return this;
  }

  setScale(scaleX: number, scaleY = scaleX): this {
    this.scaleX = scaleX;
    this.scaleY = scaleY;
    return this;
  }

  setTint(hex: number, alpha = 1): this {
    this.r = ((hex >> 16) & 255) / 255;
    this.g = ((hex >> 8) & 255) / 255;
    this.b = (hex & 255) / 255;
    this.a = alpha;
    return this;
  }

  setFrame(frame: AtlasFrame | null): this {
    this.frame = frame;
    return this;
  }

  get left(): number {
    return this.x - this.anchorX * this.width * this.scaleX;
  }

  get right(): number {
    return this.left + this.width * this.scaleX;
  }

  get bottom(): number {
    return this.y - this.anchorY * this.height * this.scaleY;
  }

  get top(): number {
    return this.bottom + this.height * this.scaleY;
  }

  draw(batch: SpriteBatcher): void {
    if (!this.visible || this.a <= 0) return;
    batch.draw(this.texture, this.frame, this.x, this.y, this.width * this.scaleX, this.height * this.scaleY, this);
  }
}

/** Frame-sequence animation over atlas frames. */
export class SpriteAnimation {
  playing = true;
  loop: boolean;
  fps: number;
  speed = 1;

  private time = 0;
  private index = 0;

  constructor(
    readonly frames: readonly AtlasFrame[],
    fps = 8,
    loop = true,
  ) {
    if (frames.length === 0) throw new Error('SpriteAnimation requires at least one frame');
    this.fps = fps;
    this.loop = loop;
  }

  get frame(): AtlasFrame {
    return this.frames[this.index];
  }

  get frameIndex(): number {
    return this.index;
  }

  update(dt: number): AtlasFrame {
    if (!this.playing || this.frames.length === 1) return this.frame;
    this.time += Math.min(dt, 0.25) * this.speed;
    const duration = 1 / this.fps;
    while (this.time >= duration) {
      this.time -= duration;
      this.index++;
      if (this.index >= this.frames.length) {
        if (this.loop) {
          this.index = 0;
        } else {
          this.index = this.frames.length - 1;
          this.playing = false;
          this.time = 0;
          break;
        }
      }
    }
    return this.frame;
  }

  reset(): this {
    this.index = 0;
    this.time = 0;
    this.playing = true;
    return this;
  }
}

/** Named animation clips driving a single sprite. */
export class Animator2D {
  private current: SpriteAnimation | null = null;
  private currentName: string | null = null;

  constructor(private readonly clips: Readonly<Record<string, SpriteAnimation>>) {}

  get clipName(): string | null {
    return this.currentName;
  }

  /** Switches clips (restarting the new one). Returns false when the clip does not exist. */
  play(name: string): boolean {
    const clip = this.clips[name];
    if (!clip) return false;
    if (clip !== this.current) {
      this.current = clip;
      this.currentName = name;
      clip.reset();
    }
    return true;
  }

  restart(): void {
    this.current?.reset();
  }

  update(dt: number, sprite: Sprite2D): void {
    if (this.current) sprite.frame = this.current.update(dt);
  }
}
