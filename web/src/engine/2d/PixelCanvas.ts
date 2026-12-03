import * as THREE from 'three';
import { mulberry32 } from './Random';

/** RGBA tuple with 0-255 channels. Alpha defaults to 255 when omitted. */
export type RGBA = readonly [number, number, number, number?];

export function rgba(hex: number, alpha = 1): RGBA {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, Math.round(alpha * 255)];
}

export function mixColor(a: RGBA, b: RGBA, t: number): RGBA {
  const k = Math.min(1, Math.max(0, t));
  const lerp = (x: number, y: number) => Math.round(x + (y - x) * k);
  return [lerp(a[0], b[0]), lerp(a[1], b[1]), lerp(a[2], b[2]), lerp(a[3] ?? 255, b[3] ?? 255)];
}

/** Deterministic PRNG (mulberry32) so procedural textures are identical on every platform. */
export function seededRandom(seed: number): () => number {
  return mulberry32(seed);
}

export interface PixelTextureOptions {
  /** Nearest filtering with no mipmaps (default). Set false for smooth scaling. */
  pixelArt?: boolean;
}

/**
 * CPU-side RGBA pixel buffer with a top-left origin, convertible to a THREE.DataTexture.
 * Lets games ship procedural placeholder art without DOM or image assets.
 */
export class PixelCanvas {
  readonly data: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
    fill?: RGBA,
  ) {
    this.data = new Uint8Array(width * height * 4);
    if (fill) this.fillRect(0, 0, width, height, fill);
  }

  set(x: number, y: number, color: RGBA): this {
    x |= 0;
    y |= 0;
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return this;
    const i = (y * this.width + x) * 4;
    this.data[i] = color[0];
    this.data[i + 1] = color[1];
    this.data[i + 2] = color[2];
    this.data[i + 3] = color[3] ?? 255;
    return this;
  }

  fillRect(x: number, y: number, w: number, h: number, color: RGBA): this {
    const x0 = Math.max(0, x | 0);
    const y0 = Math.max(0, y | 0);
    const x1 = Math.min(this.width, x0 + Math.max(0, w | 0));
    const y1 = Math.min(this.height, y0 + Math.max(0, h | 0));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.set(xx, yy, color);
    }
    return this;
  }

  fill(color: RGBA): this {
    return this.fillRect(0, 0, this.width, this.height, color);
  }

  /** Copies non-transparent pixels of `src` onto this canvas. */
  blit(src: PixelCanvas, dx: number, dy: number): this {
    for (let y = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++) {
        const i = (y * src.width + x) * 4;
        if (src.data[i + 3] === 0) continue;
        this.set(dx + x, dy + y, [src.data[i], src.data[i + 1], src.data[i + 2], src.data[i + 3]]);
      }
    }
    return this;
  }

  toTexture(options?: PixelTextureOptions): THREE.DataTexture {
    const row = this.width * 4;
    const flipped = new Uint8Array(this.data.length);
    for (let y = 0; y < this.height; y++) {
      const src = (this.height - 1 - y) * row;
      flipped.set(this.data.subarray(src, src + row), y * row);
    }
    const filter = options?.pixelArt === false ? THREE.LinearFilter : THREE.NearestFilter;
    const texture = new THREE.DataTexture(flipped, this.width, this.height, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.magFilter = filter;
    texture.minFilter = filter;
    texture.generateMipmaps = false;
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.needsUpdate = true;
    return texture;
  }

  static texture(width: number, height: number, draw: (canvas: PixelCanvas) => void, options?: PixelTextureOptions): THREE.DataTexture {
    const canvas = new PixelCanvas(width, height);
    draw(canvas);
    return canvas.toTexture(options);
  }
}
