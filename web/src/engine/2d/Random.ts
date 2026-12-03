/** Algorithm tag to persist next to seeds so saved worlds can be pinned to the generator that produced them. */
export const PRNG_ALGORITHM_VERSION = 'mulberry32-v1';

/** Deterministic random stream in [0, 1). Same seed and call order always yields the same sequence. */
export interface Prng {
  readonly seed: number;
  next(): number;
  /** Integer in [min, max). Returns `min` when the range is empty. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  /** Independent stream; the same label always derives the same stream. */
  fork(label: string): Prng;
}

/** FNV-1a 32-bit hash of a string, used to turn seed labels into integers. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, 32-bit state. */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createPrng(seed: number | string): Prng {
  const seedNumber = typeof seed === 'number' ? seed >>> 0 : hashString(seed);
  const next = mulberry32(seedNumber);
  return {
    seed: seedNumber,
    next,
    int(min: number, max: number): number {
      if (max <= min) return min;
      return min + Math.floor(next() * (max - min));
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)];
    },
    fork(label: string): Prng {
      return createPrng((seedNumber ^ hashString(label)) >>> 0);
    },
  };
}
