import * as THREE from 'three';
import { Sprite2D } from './Sprite2D';
import type { SpriteBatcher } from './SpriteBatcher';

export interface Text2DOptions {
  /** CSS font used on an offscreen canvas; rendered at `scale` world units per pixel. */
  font?: string;
  color?: string;
  scale?: number;
  lineHeight?: number;
  pixelArt?: boolean;
}

/** Cached canvas text rendered as a sprite. Regenerates its texture only when the text or color changes. No-op without a DOM. */
export class Text2D {
  private readonly canvas: HTMLCanvasElement | null = null;
  private readonly ctx: CanvasRenderingContext2D | null = null;
  private texture: THREE.CanvasTexture | null = null;
  private sprite: Sprite2D | null = null;
  private lastKey = '';
  private readonly options: Required<Omit<Text2DOptions, 'pixelArt'>> & { pixelArt: boolean };

  width = 0;
  height = 0;

  constructor(options: Text2DOptions = {}) {
    this.options = {
      font: options.font ?? 'bold 16px monospace',
      color: options.color ?? '#ffffff',
      scale: options.scale ?? 0.5,
      lineHeight: options.lineHeight ?? 20,
      pixelArt: options.pixelArt ?? false,
    };
    if (typeof document !== 'undefined') {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d');
    }
  }

  setText(text: string, color = this.options.color): this {
    if (!this.canvas || !this.ctx) return this;
    const key = `${color}\n${text}`;
    if (key === this.lastKey) return this;
    this.lastKey = key;

    const { font, lineHeight, scale } = this.options;
    const ctx = this.ctx;
    const canvas = this.canvas;
    const lines = text.split('\n');
    const pad = 4;
    ctx.font = font;
    let maxWidth = 1;
    for (const line of lines) maxWidth = Math.max(maxWidth, ctx.measureText(line).width);
    canvas.width = Math.ceil(maxWidth + pad * 2);
    canvas.height = Math.ceil(lines.length * lineHeight + pad * 2);

    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';
    lines.forEach((line, i) => ctx.fillText(line, pad, pad + i * lineHeight));

    if (!this.texture || !this.sprite) {
      this.texture = new THREE.CanvasTexture(canvas);
      this.texture.minFilter = this.options.pixelArt ? THREE.NearestFilter : THREE.LinearFilter;
      this.texture.magFilter = this.texture.minFilter;
      this.texture.generateMipmaps = false;
      this.texture.colorSpace = THREE.NoColorSpace;
      this.sprite = new Sprite2D(this.texture, null, canvas.width * scale, canvas.height * scale);
    } else {
      this.sprite.width = canvas.width * scale;
      this.sprite.height = canvas.height * scale;
    }
    this.texture.needsUpdate = true;
    this.width = this.sprite.width;
    this.height = this.sprite.height;
    return this;
  }

  draw(batch: SpriteBatcher, x: number, y: number, anchorX = 0, anchorY = 0): void {
    if (!this.sprite) return;
    this.sprite.x = x;
    this.sprite.y = y;
    this.sprite.anchorX = anchorX;
    this.sprite.anchorY = anchorY;
    this.sprite.draw(batch);
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
    this.sprite = null;
  }
}
