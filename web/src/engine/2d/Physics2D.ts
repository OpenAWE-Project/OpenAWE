import type { Tilemap2D } from './Tilemap2D';

/** Axis-aligned body centered at (x, y) with full extents w × h. */
export interface Body2D {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  grounded: boolean;
  /** -1 when blocked on the left, +1 on the right, 0 otherwise (last moveX). */
  wall: -1 | 0 | 1;
  ceiling: boolean;
}

export function createBody(x: number, y: number, w: number, h: number): Body2D {
  return { x, y, w, h, vx: 0, vy: 0, grounded: false, wall: 0, ceiling: false };
}

export interface StepOptions {
  gravity?: number;
  /** Fastest downward speed (positive, px/s). */
  maxFallSpeed?: number;
  /** Whether one-way platforms stop the body. */
  oneWay?: boolean;
}

const EPS = 1e-4;

/** Axis-separated AABB collision against a Tilemap2D, sub-stepped so fast bodies cannot tunnel. */
export class TileCollider {
  constructor(readonly map: Tilemap2D) {}

  moveX(body: Body2D, dx: number): void {
    body.wall = 0;
    if (dx === 0) return;
    const map = this.map;
    const tw = map.tileWidth;
    const th = map.tileHeight;
    const hw = body.w / 2;
    const hh = body.h / 2;
    const steps = Math.max(1, Math.ceil(Math.abs(dx) / (tw * 0.5)));
    const step = dx / steps;

    for (let i = 0; i < steps; i++) {
      body.x += step;
      const left = body.x - hw;
      const right = body.x + hw;
      const c0 = Math.floor(left / tw);
      const c1 = Math.floor((right - EPS) / tw);
      const r0 = map.rows - 1 - Math.floor((body.y + hh - EPS) / th);
      const r1 = map.rows - 1 - Math.floor((body.y - hh) / th);
      let hit = false;
      let edge = step > 0 ? Infinity : -Infinity;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          if (!map.isSolid(c, r)) continue;
          hit = true;
          if (step > 0) edge = Math.min(edge, c * tw);
          else edge = Math.max(edge, (c + 1) * tw);
        }
      }
      if (hit) {
        body.x = step > 0 ? edge - hw - EPS : edge + hw + EPS;
        body.wall = step > 0 ? 1 : -1;
        body.vx = 0;
        return;
      }
    }
  }

  moveY(body: Body2D, dy: number, options?: { oneWay?: boolean }): void {
    body.grounded = false;
    body.ceiling = false;
    if (dy === 0) return;
    const map = this.map;
    const tw = map.tileWidth;
    const th = map.tileHeight;
    const hw = body.w / 2;
    const hh = body.h / 2;
    const useOneWay = options?.oneWay ?? true;
    const steps = Math.max(1, Math.ceil(Math.abs(dy) / (th * 0.5)));
    const step = dy / steps;

    for (let i = 0; i < steps; i++) {
      const prevBottom = body.y - hh;
      body.y += step;
      const bottom = body.y - hh;
      const top = body.y + hh;
      const c0 = Math.floor((body.x - hw) / tw);
      const c1 = Math.floor((body.x + hw - EPS) / tw);
      const r0 = map.rows - 1 - Math.floor((top - EPS) / th);
      const r1 = map.rows - 1 - Math.floor(bottom / th);
      let hit = false;
      let edge = step > 0 ? -Infinity : Infinity;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const solid = map.isSolid(c, r);
          if (!solid && !(useOneWay && step < 0 && map.isOneWay(c, r) && prevBottom >= (map.rows - r) * th - EPS)) continue;
          hit = true;
          if (step > 0) edge = Math.max(edge, (map.rows - 1 - r) * th);
          else edge = Math.min(edge, (map.rows - r) * th);
        }
      }
      if (hit) {
        if (step > 0) {
          body.y = edge - hh - EPS;
          body.ceiling = true;
        } else {
          body.y = edge + hh + EPS;
          body.grounded = true;
        }
        body.vy = 0;
        return;
      }
    }
  }

  /** True when the rectangle (center + full size) overlaps any solid tile. */
  overlapsSolid(x: number, y: number, w: number, h: number): boolean {
    const map = this.map;
    const c0 = Math.floor((x - w / 2) / map.tileWidth);
    const c1 = Math.floor((x + w / 2 - EPS) / map.tileWidth);
    const r0 = map.rows - 1 - Math.floor((y + h / 2 - EPS) / map.tileHeight);
    const r1 = map.rows - 1 - Math.floor((y - h / 2) / map.tileHeight);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (map.isSolid(c, r)) return true;
      }
    }
    return false;
  }
}

/** Applies gravity, then resolves horizontal and vertical motion against the tilemap. */
export function stepBody(collider: TileCollider, body: Body2D, dt: number, options?: StepOptions): void {
  const gravity = options?.gravity ?? -900;
  const maxFall = options?.maxFallSpeed ?? 900;
  body.vy = Math.max(body.vy + gravity * dt, -maxFall);
  collider.moveX(body, body.vx * dt);
  collider.moveY(body, body.vy * dt, { oneWay: options?.oneWay });
}

/** AABB overlap test for center-based rectangles. */
export function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return Math.abs(ax - bx) * 2 < aw + bw && Math.abs(ay - by) * 2 < ah + bh;
}
