import { describe, it, expect } from 'vitest';
import { TEXLoader } from '../engine/loaders/TEXLoader';

function buildSyntheticTEX(formatCode: number, width: number, height: number, payload: Uint8Array): ArrayBuffer {
  const buf = new Uint8Array(0x20 + payload.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0, true); // Texture2D
  dv.setUint32(4, formatCode, true);
  dv.setUint32(8, width, true);
  dv.setUint32(12, height, true);
  dv.setUint32(16, 1, true); // depth
  dv.setUint32(20, 1, true); // mipmapCount
  dv.setUint32(24, 0, true); // filter
  buf.set(payload, 0x20);
  return buf.buffer;
}

describe('TEXLoader', () => {
  it('decodes uncompressed RGBA8 .tex images into Three.js DataTexture', () => {
    const pixels = new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255,
    ]);
    const loader = new TEXLoader();
    const { texture, metadata } = loader.parse(buildSyntheticTEX(8, 2, 2, pixels));

    expect(metadata.format).toBe('RGBA8');
    expect(metadata.width).toBe(2);
    expect(metadata.height).toBe(2);
    const data = texture.image.data as Uint8Array;
    expect(data[0]).toBe(255);
    expect(data[5]).toBe(255);
  });

  it('decodes compressed BC1 (DXT1) .tex images into RGBA8 pixels', () => {
    // One 4x4 DXT1 block: pure red (RGB565 = 0xF800) for all 16 texels (index bits = 0)
    const dxt1Block = new Uint8Array(8);
    const dv = new DataView(dxt1Block.buffer);
    dv.setUint16(0, 0xf800, true); // c0 = red
    dv.setUint16(2, 0x001f, true); // c1 = blue
    dv.setUint32(4, 0x00000000, true); // all texels use c0

    const loader = new TEXLoader();
    const { texture, metadata } = loader.parse(buildSyntheticTEX(1, 4, 4, dxt1Block));

    expect(metadata.format).toBe('BC1');
    expect(texture.image.width).toBe(4);
    expect(texture.image.height).toBe(4);
    const data = texture.image.data as Uint8Array;
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(0);
    expect(data[2]).toBe(0);
    expect(data[3]).toBe(255);
  });
});
