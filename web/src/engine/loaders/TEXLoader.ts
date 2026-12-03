import * as THREE from 'three';
import { BinaryReader } from './BinaryReader';

export type TEXType = '2d' | '3d' | 'cube';
export type TEXFormat = 'RGBA8' | 'RGBA16F' | 'BC1' | 'BC3';

export interface TEXMetadata {
  type: TEXType;
  format: TEXFormat;
  width: number;
  height: number;
  depth: number;
  mipmapCount: number;
}

export interface TEXParseResult {
  texture: THREE.DataTexture;
  metadata: TEXMetadata;
}

function rgb565ToRgba(c: number): [number, number, number] {
  const r = ((c >> 11) & 0x1f) * (255 / 31);
  const g = ((c >> 5) & 0x3f) * (255 / 63);
  const b = (c & 0x1f) * (255 / 31);
  return [Math.round(r), Math.round(g), Math.round(b)];
}

/**
 * Software BC1 (DXT1) decoder to RGBA8 so Remedy .tex textures render on all WebGL devices.
 */
function decodeBC1(src: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);

  let offset = 0;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      if (offset + 8 > src.byteLength) return out;
      const c0 = view.getUint16(offset, true);
      const c1 = view.getUint16(offset + 2, true);
      const bits = view.getUint32(offset + 4, true);
      offset += 8;

      const p0 = rgb565ToRgba(c0);
      const p1 = rgb565ToRgba(c1);
      const palette: [number, number, number, number][] = [
        [p0[0], p0[1], p0[2], 255],
        [p1[0], p1[1], p1[2], 255],
        c0 > c1
          ? [
              Math.round((2 * p0[0] + p1[0]) / 3),
              Math.round((2 * p0[1] + p1[1]) / 3),
              Math.round((2 * p0[2] + p1[2]) / 3),
              255,
            ]
          : [
              Math.round((p0[0] + p1[0]) / 2),
              Math.round((p0[1] + p1[1]) / 2),
              Math.round((p0[2] + p1[2]) / 2),
              255,
            ],
        c0 > c1
          ? [
              Math.round((p0[0] + 2 * p1[0]) / 3),
              Math.round((p0[1] + 2 * p1[1]) / 3),
              Math.round((p0[2] + 2 * p1[2]) / 3),
              255,
            ]
          : [0, 0, 0, 0],
      ];

      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          const y = by * 4 + py;
          if (x >= width || y >= height) continue;
          const idx = (bits >>> ((py * 4 + px) * 2)) & 0x3;
          const col = palette[idx];
          const dst = (y * width + x) * 4;
          out[dst] = col[0];
          out[dst + 1] = col[1];
          out[dst + 2] = col[2];
          out[dst + 3] = col[3];
        }
      }
    }
  }
  return out;
}

/**
 * Software BC3 (DXT5) decoder to RGBA8.
 */
function decodeBC3(src: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const blocksX = Math.max(1, Math.ceil(width / 4));
  const blocksY = Math.max(1, Math.ceil(height / 4));
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);

  let offset = 0;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      if (offset + 16 > src.byteLength) return out;

      const a0 = src[offset];
      const a1 = src[offset + 1];
      const alphaPalette = new Uint8Array(8);
      alphaPalette[0] = a0;
      alphaPalette[1] = a1;
      if (a0 > a1) {
        for (let i = 1; i <= 6; i++) {
          alphaPalette[i + 1] = Math.round(((7 - i) * a0 + i * a1) / 7);
        }
      } else {
        for (let i = 1; i <= 4; i++) {
          alphaPalette[i + 1] = Math.round(((5 - i) * a0 + i * a1) / 5);
        }
        alphaPalette[6] = 0;
        alphaPalette[7] = 255;
      }

      // 48-bit alpha index table across 6 bytes
      let alphaBitsLo =
        src[offset + 2] | (src[offset + 3] << 8) | (src[offset + 4] << 16);
      let alphaBitsHi =
        src[offset + 5] | (src[offset + 6] << 8) | (src[offset + 7] << 16);

      const c0 = view.getUint16(offset + 8, true);
      const c1 = view.getUint16(offset + 10, true);
      const bits = view.getUint32(offset + 12, true);
      offset += 16;

      const p0 = rgb565ToRgba(c0);
      const p1 = rgb565ToRgba(c1);
      const palette: [number, number, number][] = [
        p0,
        p1,
        [
          Math.round((2 * p0[0] + p1[0]) / 3),
          Math.round((2 * p0[1] + p1[1]) / 3),
          Math.round((2 * p0[2] + p1[2]) / 3),
        ],
        [
          Math.round((p0[0] + 2 * p1[0]) / 3),
          Math.round((p0[1] + 2 * p1[1]) / 3),
          Math.round((p0[2] + 2 * p1[2]) / 3),
        ],
      ];

      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const bitIndex = py * 4 + px;
          let aIdx: number;
          if (bitIndex < 8) {
            aIdx = (alphaBitsLo >>> (bitIndex * 3)) & 0x7;
          } else {
            aIdx = (alphaBitsHi >>> ((bitIndex - 8) * 3)) & 0x7;
          }

          const x = bx * 4 + px;
          const y = by * 4 + py;
          if (x >= width || y >= height) continue;

          const colIdx = (bits >>> (bitIndex * 2)) & 0x3;
          const col = palette[colIdx];
          const dst = (y * width + x) * 4;
          out[dst] = col[0];
          out[dst + 1] = col[1];
          out[dst + 2] = col[2];
          out[dst + 3] = alphaPalette[aIdx];
        }
      }
    }
  }
  return out;
}

/**
 * Native TypeScript/Three.js port of DuMalEngine's C++ Graphics::TEX loader.
 * Decodes Remedy .tex images (RGBA8, RGBA16F, BC1/DXT1, BC3/DXT5) into Three.js DataTextures.
 */
export class TEXLoader {
  parse(buffer: ArrayBuffer | Uint8Array): TEXParseResult {
    const reader = new BinaryReader(buffer);
    const rawType = reader.readUint32LE();
    const rawFormat = reader.readUint32LE();
    const width = reader.readUint32LE();
    const height = reader.readUint32LE();
    const depth = reader.readUint32LE();
    const mipmapCount = reader.readUint32LE();
    reader.readUint32LE(); // filter

    reader.seek(0x20);

    let type: TEXType;
    switch (rawType) {
      case 0:
        type = '2d';
        break;
      case 1:
        type = '3d';
        break;
      case 2:
        type = 'cube';
        break;
      default:
        throw new Error(`Invalid TEX texture type ${rawType}`);
    }

    let format: TEXFormat;
    switch (rawFormat) {
      case 4:
      case 8:
        format = 'RGBA8';
        break;
      case 6:
      case 10:
        format = 'RGBA16F';
        break;
      case 1:
      case 5:
        format = 'BC1';
        break;
      case 3:
      case 7:
      case 9:
        format = 'BC3';
        break;
      default:
        throw new Error(`Unsupported TEX pixel format ${rawFormat}`);
    }

    const blocksX = Math.max(1, Math.ceil(width / 4));
    const blocksY = Math.max(1, Math.ceil(height / 4));

    let rgba: Uint8Array;
    if (format === 'RGBA8') {
      const byteSize = width * height * 4;
      rgba = new Uint8Array(reader.readBytes(byteSize));
    } else if (format === 'BC1') {
      const byteSize = blocksX * blocksY * 8;
      rgba = decodeBC1(reader.readBytes(byteSize), width, height);
    } else if (format === 'BC3') {
      const byteSize = blocksX * blocksY * 16;
      rgba = decodeBC3(reader.readBytes(byteSize), width, height);
    } else {
      // RGBA16F -> tone-map down to RGBA8 for universal canvas preview
      const raw = reader.readBytes(width * height * 8);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      rgba = new Uint8Array(width * height * 4);
      for (let i = 0; i < width * height * 4; i++) {
        const half = view.getUint16(i * 2, true);
        const f = halfToFloat(half);
        rgba[i] = Math.round(THREE.MathUtils.clamp(f, 0, 1) * 255);
      }
    }

    const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = true;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.needsUpdate = true;

    return {
      texture,
      metadata: { type, format, width, height, depth, mipmapCount },
    };
  }
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}
