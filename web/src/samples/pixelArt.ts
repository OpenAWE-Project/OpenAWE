import { PixelCanvas, rgba, mixColor, seededRandom, type RGBA } from '../engine/2d';
import type * as THREE from 'three';

/** Night-highway palette shared by every procedural asset in the sample. */
export const PALETTE = {
  skyTop: 0x070b16,
  skyHorizon: 0x2a3150,
  stars: 0xe8ecff,
  hillsFar: 0x0d1424,
  hillsNear: 0x111a2c,
  asphalt: 0x23262f,
  asphaltDark: 0x1a1d25,
  laneLine: 0xe9d9a6,
  grass: 0x2d5a3f,
  grassDark: 0x1f3b2d,
  dirt: 0x3a2b20,
  dirtDark: 0x2a1f17,
  rail: 0x9aa4b8,
  railLight: 0xc8d0e0,
  railPost: 0x5c6676,
  coat: 0x2b2f3a,
  coatLight: 0x3c4250,
  pants: 0x1e222b,
  skin: 0xe0b08a,
  hair: 0x1a1410,
  lantern: 0xffd27a,
  lanternCore: 0xfff2c8,
  lanternFrame: 0x5c4a2a,
  fuel: 0xd9443a,
  fuelLight: 0xf06a5f,
  fuelDark: 0xa83228,
  fuelCap: 0xf0c060,
  white: 0xffffff,
} as const;

function noiseFill(p: PixelCanvas, base: RGBA, variance: number, rand: () => number): void {
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const k = (rand() - 0.5) * 2 * variance;
      p.set(x, y, [base[0] + k, base[1] + k, base[2] + k, base[3]]);
    }
  }
}

/** 16×16 tiles in a 6×1 sheet: grass, asphalt, lane edge, dirt, guardrail (one-way), grass tufts. */
export function createTilesetTexture(): THREE.DataTexture {
  const T = 16;
  const p = new PixelCanvas(T * 6, T);
  const rand = seededRandom(66);

  // 1. grass over dirt
  {
    const t = new PixelCanvas(T, T);
    noiseFill(t, rgba(PALETTE.dirt), 6, rand);
    for (let y = 0; y < 4; y++) for (let x = 0; x < T; x++) t.set(x, y, rgba(PALETTE.grass, 1));
    for (let x = 0; x < T; x++) t.set(x, 4, rgba(PALETTE.grassDark));
    for (let i = 0; i < 10; i++) t.set(Math.floor(rand() * T), Math.floor(rand() * 4), mixColor(rgba(PALETTE.grass), rgba(PALETTE.grassDark), 0.5));
    p.blit(t, 0, 0);
  }
  // 2. asphalt
  {
    const t = new PixelCanvas(T, T);
    noiseFill(t, rgba(PALETTE.asphalt), 7, rand);
    for (let i = 0; i < 6; i++) t.set(Math.floor(rand() * T), Math.floor(rand() * T), rgba(PALETTE.asphaltDark));
    p.blit(t, T, 0);
  }
  // 3. asphalt with lane edge line on top
  {
    const t = new PixelCanvas(T, T);
    noiseFill(t, rgba(PALETTE.asphalt), 7, rand);
    for (let x = 0; x < T; x++) {
      t.set(x, 0, rgba(PALETTE.laneLine));
      t.set(x, 1, rgba(PALETTE.laneLine));
    }
    t.set(3, 1, rgba(PALETTE.asphaltDark));
    t.set(11, 0, rgba(PALETTE.asphaltDark));
    p.blit(t, T * 2, 0);
  }
  // 4. dirt
  {
    const t = new PixelCanvas(T, T);
    noiseFill(t, rgba(PALETTE.dirt), 8, rand);
    for (let i = 0; i < 8; i++) t.set(Math.floor(rand() * T), Math.floor(rand() * T), rgba(PALETTE.dirtDark));
    p.blit(t, T * 3, 0);
  }
  // 5. guardrail: solid bar on top, post below, rest transparent
  {
    const t = new PixelCanvas(T, T);
    for (let x = 0; x < T; x++) {
      t.set(x, 0, rgba(PALETTE.railLight));
      t.set(x, 1, rgba(PALETTE.rail));
      t.set(x, 2, rgba(PALETTE.rail));
      t.set(x, 3, rgba(PALETTE.railPost));
    }
    for (let y = 4; y < T; y++) {
      t.set(7, y, rgba(PALETTE.railPost));
      t.set(8, y, rgba(PALETTE.railPost));
    }
    p.blit(t, T * 4, 0);
  }
  // 6. grass tufts
  {
    const t = new PixelCanvas(T, T);
    noiseFill(t, rgba(PALETTE.dirt), 6, rand);
    for (let y = 0; y < 4; y++) for (let x = 0; x < T; x++) t.set(x, y, rgba(PALETTE.grass, 1));
    for (let x = 0; x < T; x++) t.set(x, 4, rgba(PALETTE.grassDark));
    const tufts = [2, 6, 11, 13];
    for (const tx of tufts) {
      t.set(tx, 2, rgba(0x3f7a55));
      t.set(tx, 1, rgba(0x4c8f63));
      t.set(tx + 1, 2, rgba(0x3f7a55));
    }
    p.blit(t, T * 5, 0);
  }
  return p.toTexture();
}

/** Player frames 16×24 in a 4×1 sheet: idle, walk A, walk B, walk C. Faces right. */
export function createPlayerTexture(): THREE.DataTexture {
  const W = 16;
  const H = 24;
  const p = new PixelCanvas(W * 4, H);
  const legOffsets = [0, 1, 0, -1];

  for (let f = 0; f < 4; f++) {
    const t = new PixelCanvas(W, H);
    const off = legOffsets[f];
    // hair + head
    t.fillRect(4, 0, 8, 3, rgba(PALETTE.hair));
    t.fillRect(5, 2, 6, 5, rgba(PALETTE.skin));
    t.set(4, 2, rgba(PALETTE.hair));
    t.set(9, 3, rgba(PALETTE.hair));
    t.set(5, 6, rgba(0xc99572));
    // coat
    t.fillRect(4, 7, 8, 9, rgba(PALETTE.coat));
    t.fillRect(4, 7, 1, 9, rgba(PALETTE.coatLight));
    t.fillRect(6, 8, 4, 1, rgba(PALETTE.coatLight));
    // forward arm + lantern
    t.fillRect(11, 9, 3, 2, rgba(PALETTE.coat));
    t.fillRect(12, 11, 4, 5, rgba(PALETTE.lanternFrame));
    t.fillRect(13, 12, 2, 3, rgba(PALETTE.lantern));
    t.set(13, 13, rgba(PALETTE.lanternCore));
    // legs
    const leftLeg = 5 + Math.max(0, off);
    const rightLeg = 9 - Math.max(0, -off);
    if (off === 0) {
      t.fillRect(5, 16, 2, 8, rgba(PALETTE.pants));
      t.fillRect(9, 16, 2, 8, rgba(PALETTE.pants));
    } else {
      t.fillRect(leftLeg, 16, 2, 7, rgba(PALETTE.pants));
      t.fillRect(rightLeg, 16, 2, 8, rgba(PALETTE.pants));
      t.set(leftLeg, 23, rgba(PALETTE.pants));
    }
    t.set(5, 23, rgba(0x111317));
    t.set(9, 23, rgba(0x111317));
    p.blit(t, f * W, 0);
  }
  return p.toTexture();
}

/** Fuel can 12×12. */
export function createFuelTexture(): THREE.DataTexture {
  const p = new PixelCanvas(12, 12);
  p.fillRect(1, 3, 10, 9, rgba(PALETTE.fuel));
  p.fillRect(1, 3, 2, 9, rgba(PALETTE.fuelLight));
  p.fillRect(10, 3, 1, 9, rgba(PALETTE.fuelDark));
  p.fillRect(1, 11, 10, 1, rgba(PALETTE.fuelDark));
  p.fillRect(3, 1, 3, 2, rgba(PALETTE.fuelCap));
  p.fillRect(7, 0, 4, 1, rgba(PALETTE.fuelDark));
  p.fillRect(10, 1, 1, 2, rgba(PALETTE.fuelDark));
  p.fillRect(7, 2, 1, 1, rgba(PALETTE.fuelDark));
  // drop emblem
  p.set(6, 5, rgba(PALETTE.white));
  p.fillRect(5, 6, 3, 3, rgba(PALETTE.white));
  p.set(6, 9, rgba(PALETTE.white));
  return p.toTexture();
}

/** 1×1 white texel used for stars, bars and UI rectangles. */
export function createPixelTexture(): THREE.DataTexture {
  return new PixelCanvas(1, 1, rgba(PALETTE.white)).toTexture();
}

/** 1×128 vertical gradient from the night sky top to the horizon. */
export function createSkyTexture(): THREE.DataTexture {
  const p = new PixelCanvas(1, 128);
  const top = rgba(PALETTE.skyTop);
  const bottom = rgba(PALETTE.skyHorizon);
  for (let y = 0; y < 128; y++) p.set(0, y, mixColor(top, bottom, Math.pow(y / 127, 1.6)));
  return p.toTexture({ pixelArt: false });
}

/** 256×64 seamless hill silhouette; the bottom row is the horizon. */
export function createHillsTexture(color: number, seed: number): THREE.DataTexture {
  const W = 256;
  const H = 64;
  const p = new PixelCanvas(W, H);
  const rand = seededRandom(seed);
  const phase = rand() * Math.PI * 2;
  const c = rgba(color);
  for (let x = 0; x < W; x++) {
    const k = (Math.PI * 2 * x) / W;
    const h = Math.round(26 + 12 * Math.sin(2 * k) + 7 * Math.sin(5 * k + phase) + 4 * Math.sin(9 * k + phase * 0.5));
    for (let y = H - h; y < H; y++) p.set(x, y, c);
  }
  return p.toTexture();
}

/** 32×32 soft radial glow. */
export function createGlowTexture(): THREE.DataTexture {
  const S = 32;
  const p = new PixelCanvas(S, S);
  const c = rgba(PALETTE.lantern);
  const r = (S - 1) / 2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const d = Math.hypot(x - r, y - r) / r;
      const a = Math.max(0, 1 - d);
      p.set(x, y, [c[0], c[1], c[2], Math.round(255 * a * a)]);
    }
  }
  return p.toTexture({ pixelArt: false });
}

/** 48×32 "ROUTE 66" signpost. */
export function createSignTexture(): THREE.DataTexture {
  const W = 48;
  const H = 32;
  const p = new PixelCanvas(W, H);
  p.fillRect(22, 16, 4, 16, rgba(PALETTE.railPost));
  p.fillRect(22, 16, 1, 16, rgba(PALETTE.rail));
  p.fillRect(2, 1, 44, 16, rgba(PALETTE.white));
  p.fillRect(2, 1, 44, 1, rgba(0x111111));
  p.fillRect(2, 16, 44, 1, rgba(0x111111));
  p.fillRect(2, 1, 1, 16, rgba(0x111111));
  p.fillRect(45, 1, 1, 16, rgba(0x111111));
  // "ROUTE" bar and "66" blocks
  p.fillRect(6, 4, 18, 3, rgba(0x111111));
  p.fillRect(26, 4, 3, 3, rgba(0x111111));
  p.fillRect(32, 4, 10, 3, rgba(0x111111));
  p.fillRect(8, 10, 8, 4, rgba(0xb91c1c));
  p.fillRect(20, 10, 8, 4, rgba(0x111111));
  p.fillRect(32, 10, 8, 4, rgba(0x111111));
  p.set(12, 11, rgba(PALETTE.white));
  p.set(24, 11, rgba(PALETTE.white));
  p.set(36, 11, rgba(PALETTE.white));
  return p.toTexture();
}
