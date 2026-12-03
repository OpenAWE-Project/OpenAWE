import * as THREE from 'three';

/** A rectangle inside an atlas texture, in both pixels (top-left origin) and UV space. */
export interface AtlasFrame {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** UV of the bottom-left corner. */
  readonly u0: number;
  readonly v0: number;
  /** UV of the top-right corner. */
  readonly u1: number;
  readonly v1: number;
}

export interface AtlasGridOptions {
  frameWidth: number;
  frameHeight: number;
  columns?: number;
  margin?: number;
  spacing?: number;
  names?: readonly string[];
  /** Inset UVs by this many texels to avoid bleeding with linear filtering. */
  uvInset?: number;
  textureWidth?: number;
  textureHeight?: number;
}

export function frameFromRect(
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  textureWidth: number,
  textureHeight: number,
  inset = 0,
): AtlasFrame {
  const x0 = x + inset;
  const y0 = y + inset;
  const x1 = x + w - inset;
  const y1 = y + h - inset;
  return {
    name,
    x,
    y,
    w,
    h,
    u0: x0 / textureWidth,
    u1: x1 / textureWidth,
    v0: 1 - y1 / textureHeight,
    v1: 1 - y0 / textureHeight,
  };
}

function resolveTextureSize(texture: THREE.Texture, width?: number, height?: number): [number, number] {
  const image = texture.image as { width?: number; height?: number } | undefined;
  const w = width ?? image?.width;
  const h = height ?? image?.height;
  if (!w || !h) {
    throw new Error('TextureAtlas: texture size unknown; pass textureWidth/textureHeight or assign texture.image first');
  }
  return [w, h];
}

export class TextureAtlas {
  readonly frames: readonly AtlasFrame[];
  private readonly byName = new Map<string, AtlasFrame>();

  constructor(
    readonly texture: THREE.Texture,
    frames: readonly AtlasFrame[],
  ) {
    this.frames = frames;
    for (const frame of frames) this.byName.set(frame.name, frame);
  }

  get count(): number {
    return this.frames.length;
  }

  /** Returns the frame with the given name, or null. */
  find(name: string): AtlasFrame | null {
    return this.byName.get(name) ?? null;
  }

  /** Returns a frame by name or zero-based index. Throws when missing. */
  frame(nameOrIndex: string | number): AtlasFrame {
    const frame = typeof nameOrIndex === 'number' ? this.frames[nameOrIndex] : this.byName.get(nameOrIndex);
    if (!frame) throw new Error(`TextureAtlas: no frame '${nameOrIndex}'`);
    return frame;
  }

  /** Splits the texture into a regular grid of frames, row-major from the top-left. */
  static fromGrid(texture: THREE.Texture, options: AtlasGridOptions): TextureAtlas {
    const [texW, texH] = resolveTextureSize(texture, options.textureWidth, options.textureHeight);
    const margin = options.margin ?? 0;
    const spacing = options.spacing ?? 0;
    const columns = options.columns ?? Math.max(1, Math.floor((texW - margin * 2 + spacing) / (options.frameWidth + spacing)));
    const rows = Math.max(1, Math.floor((texH - margin * 2 + spacing) / (options.frameHeight + spacing)));
    const frames: AtlasFrame[] = [];
    const count = options.names ? Math.min(columns * rows, options.names.length) : columns * rows;
    for (let index = 0; index < count; index++) {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const x = margin + col * (options.frameWidth + spacing);
      const y = margin + row * (options.frameHeight + spacing);
      if (x + options.frameWidth > texW || y + options.frameHeight > texH) break;
      const name = options.names?.[index] ?? `${index}`;
      frames.push(frameFromRect(name, x, y, options.frameWidth, options.frameHeight, texW, texH, options.uvInset ?? 0));
    }
    return new TextureAtlas(texture, frames);
  }

  /**
   * Builds an atlas from TexturePacker / Aseprite style JSON, either the hash form
   * `{ frames: { "name": { frame: { x, y, w, h } } } }` or the array form
   * `{ frames: [{ filename: "name", frame: { x, y, w, h } }] }`.
   */
  static fromJson(texture: THREE.Texture, data: unknown, options?: { uvInset?: number; textureWidth?: number; textureHeight?: number }): TextureAtlas {
    const root = data as { frames?: unknown; meta?: { size?: { w?: number; h?: number } } };
    const rawFrames = root.frames;
    const entries: Array<{ name: string; rect: { x: number; y: number; w: number; h: number } }> = [];
    if (Array.isArray(rawFrames)) {
      for (const entry of rawFrames as Array<{ filename?: string; name?: string; frame?: { x: number; y: number; w: number; h: number } }>) {
        if (entry.frame) entries.push({ name: entry.filename ?? entry.name ?? `${entries.length}`, rect: entry.frame });
      }
    } else if (rawFrames && typeof rawFrames === 'object') {
      for (const [name, value] of Object.entries(rawFrames as Record<string, { frame?: { x: number; y: number; w: number; h: number } }>)) {
        if (value.frame) entries.push({ name, rect: value.frame });
      }
    }
    const [texW, texH] = resolveTextureSize(texture, options?.textureWidth ?? root.meta?.size?.w, options?.textureHeight ?? root.meta?.size?.h);
    const inset = options?.uvInset ?? 0;
    return new TextureAtlas(texture, entries.map((e) => frameFromRect(e.name, e.rect.x, e.rect.y, e.rect.w, e.rect.h, texW, texH, inset)));
  }
}
