import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import * as THREE from 'three';
import {
  Animator2D,
  Camera2D,
  createPrng,
  Game2D,
  hashString,
  Input2D,
  PixelCanvas,
  PRNG_ALGORITHM_VERSION,
  Sprite2D,
  SpriteAnimation,
  SpriteBatcher,
  TextureAtlas,
  TileCollider,
  Tilemap2D,
  createBody,
  frameFromRect,
  rectsOverlap,
  seededRandom,
  stepBody,
  rgba,
} from '../index';
import { AgentBridgeClient } from '../engine/adapters/AgentBridgeClient';
import type { DuMalEngine } from '../engine/DuMalEngine';

interface SegmentView {
  used: number;
  texture: THREE.Texture | null;
  positions: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  mesh: THREE.Mesh;
}

function segmentsOf(batcher: SpriteBatcher): SegmentView[] {
  return (batcher as unknown as { segments: SegmentView[] }).segments;
}

describe('PixelCanvas', () => {
  it('produces deterministic seeded randomness', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const seqA = [a(), a(), a()];
    const seqB = [b(), b(), b()];
    expect(seqA).toEqual(seqB);
    for (const v of seqA) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThan(1);
  });

  it('builds a bottom-up RGBA DataTexture from a top-down canvas', () => {
    const canvas = new PixelCanvas(2, 2);
    canvas.set(0, 0, rgba(0xff0000));
    canvas.set(1, 1, rgba(0x0000ff, 0.5));
    const texture = canvas.toTexture();
    const data = texture.image.data as Uint8Array;
    expect(texture.flipY).toBe(false);
    expect(Array.from(data.slice(0, 8))).toEqual([0, 0, 0, 0, 0, 0, 255, 128]);
    expect(Array.from(data.slice(8, 16))).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
    expect(texture.magFilter).toBe(THREE.NearestFilter);
    texture.dispose();
  });
});

describe('TextureAtlas', () => {
  it('computes grid UVs with v0 at the bottom and resolves frames by name or index', () => {
    const texture = new THREE.Texture();
    const atlas = TextureAtlas.fromGrid(texture, {
      frameWidth: 16,
      frameHeight: 16,
      columns: 2,
      names: ['a', 'b', 'c'],
      textureWidth: 32,
      textureHeight: 32,
    });
    expect(atlas.count).toBe(3);
    expect(atlas.frame('b')).toBe(atlas.frame(1));
    expect(atlas.find('c')?.u0).toBe(0);
    expect(atlas.find('c')?.v0).toBe(0);
    expect(atlas.find('c')?.v1).toBe(0.5);
    const a = atlas.frame(0);
    expect([a.u0, a.u1, a.v0, a.v1]).toEqual([0, 0.5, 0.5, 1]);
    expect(() => atlas.frame('missing')).toThrow();
    texture.dispose();
  });

  it('frameFromRect insets UVs only, keeping the pixel rect intact', () => {
    const frame = frameFromRect('x', 8, 8, 16, 16, 64, 64, 1);
    expect([frame.x, frame.y, frame.w, frame.h]).toEqual([8, 8, 16, 16]);
    expect(frame.u0).toBeCloseTo(9 / 64);
    expect(frame.u1).toBeCloseTo(23 / 64);
    expect(frame.v0).toBeCloseTo(1 - 23 / 64);
    expect(frame.v1).toBeCloseTo(1 - 9 / 64);
  });
});

describe('SpriteBatcher', () => {
  function makeFrame(): { texture: THREE.Texture; frame: ReturnType<TextureAtlas['frame']> } {
    const texture = new THREE.Texture();
    const atlas = TextureAtlas.fromGrid(texture, { frameWidth: 16, frameHeight: 16, textureWidth: 16, textureHeight: 16 });
    return { texture, frame: atlas.frame(0) };
  }

  it('writes rotated, anchored quads with flipped UVs and tint', () => {
    const scene = new THREE.Scene();
    const batcher = new SpriteBatcher(scene, { capacity: 16 });
    const { texture, frame } = makeFrame();

    batcher.begin();
    batcher.draw(texture, frame, 10, 20, 8, 4, { rotation: Math.PI / 2, flipX: true, r: 1, g: 0.5, b: 0.25, a: 0.75 });
    batcher.end();

    const [segment] = segmentsOf(batcher);
    expect(batcher.drawCount).toBe(1);
    expect(batcher.batchCount).toBe(1);
    expect(segment.used).toBe(1);
    const pos = Array.from(segment.positions.slice(0, 8)).map((v) => Math.round(v * 1e6) / 1e6);
    expect(pos).toEqual([12, 16, 12, 24, 8, 24, 8, 16]);
    expect(Array.from(segment.uvs.slice(0, 8))).toEqual([1, 0, 0, 0, 0, 1, 1, 1]);
    expect(Array.from(segment.colors.slice(0, 4))).toEqual([1, 0.5, 0.25, 0.75]);
    batcher.dispose();
    texture.dispose();
  });

  it('gives every sprite in a segment its own tint (regression: colour offset used the position stride)', () => {
    const scene = new THREE.Scene();
    const batcher = new SpriteBatcher(scene, { capacity: 16 });
    const texture = new THREE.Texture();

    batcher.begin();
    batcher.draw(texture, null, 0, 0, 1, 1, { r: 1, a: 1 });
    batcher.draw(texture, null, 1, 0, 1, 1, { g: 0.5, a: 0.5 });
    batcher.draw(texture, null, 2, 0, 1, 1, { b: 0.25, a: 0.25 });
    batcher.draw(texture, null, 3, 0, 1, 1, { r: 0.1, g: 0.2, b: 0.3, a: 0.4 });
    batcher.end();

    const colors = Array.from(segmentsOf(batcher)[0].colors.slice(0, 64)).map((v) => Math.round(v * 1e5) / 1e5);
    for (let quad = 0; quad < 4; quad++) {
      const vertex = colors.slice(quad * 16, quad * 16 + 4);
      expect(vertex).toEqual(colors.slice(quad * 16 + 12, quad * 16 + 16));
    }
    expect(colors.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(colors.slice(16, 20)).toEqual([1, 0.5, 1, 0.5]);
    expect(colors.slice(32, 36)).toEqual([1, 1, 0.25, 0.25]);
    expect(colors.slice(48, 52)).toEqual([0.1, 0.2, 0.3, 0.4]);
    batcher.dispose();
    texture.dispose();
  });

  it('sorts by layer then z, and groups same-texture runs into fewer draw calls', () => {
    const scene = new THREE.Scene();
    const batcher = new SpriteBatcher(scene, { capacity: 16 });
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();

    batcher.begin();
    batcher.draw(texA, null, 1, 0, 1, 1, { layer: 1 });
    batcher.draw(texB, null, 2, 0, 1, 1, { layer: 0 });
    batcher.draw(texA, null, 3, 0, 1, 1, { layer: 1, z: 5 });
    batcher.draw(texA, null, 4, 0, 1, 1, { layer: 1, z: 1 });
    batcher.end();

    const segments = segmentsOf(batcher);
    expect(batcher.batchCount).toBe(2);
    expect(segments[0].texture).toBe(texB);
    expect(segments[0].used).toBe(1);
    expect(segments[0].mesh.renderOrder).toBe(0);
    expect(segments[1].texture).toBe(texA);
    expect(segments[1].used).toBe(3);
    expect(segments[1].positions[0]).toBe(0.5);
    expect(segments[1].positions[8]).toBe(3.5);
    expect(segments[1].positions[16]).toBe(2.5);
    expect(segments[1].mesh.visible).toBe(true);

    batcher.begin();
    batcher.draw(texB, null, 0, 0, 1, 1);
    batcher.end();
    expect(batcher.batchCount).toBe(1);
    expect(segments[1].mesh.visible).toBe(false);
    batcher.dispose();
    texA.dispose();
    texB.dispose();
  });

  it('keeps strict draw order in none mode and grows past its initial capacity', () => {
    const scene = new THREE.Scene();
    const batcher = new SpriteBatcher(scene, { capacity: 64, sortMode: 'none' });
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();

    batcher.begin();
    for (let i = 0; i < 100; i++) batcher.draw(i % 2 === 0 ? texA : texB, null, i, 0, 1, 1);
    batcher.end();

    expect(batcher.drawCount).toBe(100);
    const segments = segmentsOf(batcher);
    expect(segments.length).toBeGreaterThanOrEqual(100);
    expect(segments.reduce((sum, s) => sum + s.used, 0)).toBe(100);
    expect(segments[0].texture).toBe(texA);
    expect(segments[1].texture).toBe(texB);
    batcher.dispose();
    texA.dispose();
    texB.dispose();
  });
});

describe('Sprite2D and animation', () => {
  it('animates frames at the clip frame rate and loops', () => {
    const texture = new THREE.Texture();
    const atlas = TextureAtlas.fromGrid(texture, { frameWidth: 8, frameHeight: 8, columns: 2, textureWidth: 16, textureHeight: 8 });
    const sprite = new Sprite2D(texture, atlas.frame(0), 8, 8);
    const animator = new Animator2D({ run: new SpriteAnimation(atlas.frames, 10) });
    animator.play('run');
    animator.update(0.05, sprite);
    expect(sprite.frame).toBe(atlas.frame(0));
    animator.update(0.06, sprite);
    expect(sprite.frame).toBe(atlas.frame(1));
    animator.update(0.1, sprite);
    expect(sprite.frame).toBe(atlas.frame(0));
    expect(animator.clipName).toBe('run');
    expect(sprite.left).toBe(-4);
    expect(sprite.top).toBe(4);
    sprite.setPosition(10, 10);
    expect(sprite.right).toBe(14);
    texture.dispose();
  });
});

describe('Tilemap2D', () => {
  const texture = new THREE.Texture();
  const atlas = TextureAtlas.fromGrid(texture, { frameWidth: 16, frameHeight: 16, columns: 3, textureWidth: 48, textureHeight: 16 });
  const built = Tilemap2D.fromAscii(
    ['   F  ',
     '  == ',
     'P    ',
     '######',
     'DDDDDD'],
    { '#': 1, D: 2, '=': 3 },
    { tileset: texture, frames: atlas.frames, solid: [1, 2], oneWay: [3] },
  );

  it('maps characters, collects markers and applies y-up world coordinates', () => {
    expect(built.markers.get('P')).toEqual([{ c: 0, r: 2 }]);
    expect(built.markers.get('F')).toEqual([{ c: 3, r: 0 }]);
    const map = built.map;
    expect(map.cols).toBe(6);
    expect(map.rows).toBe(5);
    expect(map.getTile(0, 3)).toBe(1);
    expect(map.getTile(2, 1)).toBe(3);
    expect(map.getTile(-1, 0)).toBe(-1);
    expect(map.isSolid(0, 3)).toBe(true);
    expect(map.isOneWay(2, 1)).toBe(true);
    expect(map.isSolid(2, 1)).toBe(false);
    expect(map.isSolid(-1, 2)).toBe(true);
    expect(map.isSolid(6, 2)).toBe(true);
    expect(map.isSolid(0, -1)).toBe(true);
    expect(map.isSolid(0, 5)).toBe(false);
    expect(map.tileCenter(1, 3, { x: 0, y: 0 })).toEqual({ x: 24, y: 24 });
    expect(map.worldRect()).toEqual({ left: 0, right: 96, bottom: 0, top: 80 });
    expect(map.frameFor(2)).toBe(atlas.frame(1));
    expect(map.frameFor(0)).toBeNull();
  });

  it('draws only the tiles inside the view', () => {
    const scene = new THREE.Scene();
    const batcher = new SpriteBatcher(scene, { capacity: 64 });
    batcher.begin();
    const visible = built.map.draw(batcher, { left: 0, right: 32, bottom: 0, top: 32 }, 0);
    batcher.end();
    expect(visible).toBe(4);
    expect(batcher.drawCount).toBe(4);
    const first = segmentsOf(batcher)[0];
    expect([first.positions[0], first.positions[1]]).toEqual([0, 16]);
    batcher.begin();
    expect(built.map.draw(batcher, { left: 1000, right: 1100, bottom: 0, top: 32 }, 0)).toBe(0);
    batcher.end();
    batcher.dispose();
  });

  it('setTile rejects out-of-range cells', () => {
    expect(built.map.setTile(0, 0, 1)).toBe(true);
    expect(built.map.setTile(99, 0, 1)).toBe(false);
    built.map.setTile(0, 0, 0);
  });

  afterAll(() => {
    texture.dispose();
  });
});

describe('Physics2D', () => {
  const texture = new THREE.Texture();
  const atlas = TextureAtlas.fromGrid(texture, { frameWidth: 16, frameHeight: 16, columns: 2, textureWidth: 32, textureHeight: 16 });
  const { map } = Tilemap2D.fromAscii(
    ['      ',
     '  ==  ',
     '      ',
     '######'],
    { '#': 1, '=': 2 },
    { tileset: texture, frames: atlas.frames, solid: [1], oneWay: [2] },
  );
  const collider = new TileCollider(map);
  const GROUND_TOP = 16;
  const EPS = 1e-4;

  it('lands a falling body on the ground and grounds it', () => {
    const body = createBody(24, 40, 10, 10);
    for (let i = 0; i < 60; i++) stepBody(collider, body, 1 / 60);
    expect(body.grounded).toBe(true);
    expect(body.y).toBeCloseTo(GROUND_TOP + 5 + EPS, 3);
    expect(body.vy).toBe(0);
  });

  it('sub-steps so a very fast body cannot tunnel through the floor', () => {
    const body = createBody(24, 60, 10, 10);
    body.vy = -6000;
    stepBody(collider, body, 1 / 60, { maxFallSpeed: 6000 });
    expect(body.grounded).toBe(true);
    expect(body.y).toBeCloseTo(GROUND_TOP + 5 + EPS, 3);
  });

  it('stops at walls and ceilings and reports the contact side', () => {
    const wallMap = new Tilemap2D({ tileset: texture, frames: atlas.frames, solid: [1], tiles: [[1, 1, 1], [1, 0, 1], [1, 0, 1]] });
    const wallCollider = new TileCollider(wallMap);
    const body = createBody(24, 24, 10, 10);
    wallCollider.moveX(body, 20);
    expect(body.wall).toBe(1);
    expect(body.x).toBeCloseTo(32 - 5 - EPS, 3);
    wallCollider.moveX(body, -40);
    expect(body.wall).toBe(-1);
    expect(body.x).toBeCloseTo(16 + 5 + EPS, 3);
    wallCollider.moveY(body, 20);
    expect(body.ceiling).toBe(true);
    expect(body.y).toBeCloseTo(32 - 5 - EPS, 3);
    expect(wallCollider.overlapsSolid(24, 24, 10, 10)).toBe(false);
    expect(wallCollider.overlapsSolid(24, 24, 40, 10)).toBe(true);
  });

  it('lets bodies pass up through one-way platforms and land on them from above', () => {
    const body = createBody(48, 20, 10, 6);
    collider.moveY(body, 10);
    expect(body.ceiling).toBe(false);
    expect(body.y).toBeCloseTo(30, 3);

    body.y = 60;
    collider.moveY(body, -10);
    expect(body.grounded).toBe(true);
    expect(body.y).toBeCloseTo(48 + 3 + EPS, 3);

    body.y = 60;
    collider.moveY(body, -10, { oneWay: false });
    expect(body.grounded).toBe(false);
    expect(body.y).toBeCloseTo(50, 3);
  });

  it('rectsOverlap uses inclusive edges', () => {
    expect(rectsOverlap(0, 0, 2, 2, 1, 0, 2, 2)).toBe(true);
    expect(rectsOverlap(0, 0, 2, 2, 2, 0, 2, 2)).toBe(false);
    expect(rectsOverlap(0, 0, 2, 2, 0, 5, 2, 2)).toBe(false);
  });

  afterAll(() => {
    texture.dispose();
  });
});

describe('Camera2D', () => {
  it('letterboxes with an integer scale and centred bars', () => {
    const camera = new Camera2D(320, 180, 'letterbox', true);
    camera.resize(640, 360);
    expect(camera.pixelScale).toBe(2);
    expect(camera.viewport).toEqual({ x: 0, y: 0, width: 640, height: 360 });
    camera.resize(640, 400);
    expect(camera.pixelScale).toBe(2);
    expect(camera.viewport).toEqual({ x: 0, y: 20, width: 640, height: 360 });
    camera.resize(500, 300);
    expect(camera.pixelScale).toBe(1);
    expect(camera.viewport).toEqual({ x: 90, y: 60, width: 320, height: 180 });
  });

  it('expand reveals extra world on the longer axis; stretch keeps the design view', () => {
    const expand = new Camera2D(320, 180, 'expand');
    expand.resize(640, 180);
    expect(expand.pixelScale).toBe(1);
    expect(expand.visibleWidth).toBe(640);
    expect(expand.visibleHeight).toBe(180);
    expand.resize(320, 360);
    expect(expand.visibleWidth).toBe(320);
    expect(expand.visibleHeight).toBe(360);

    const stretch = new Camera2D(320, 180, 'stretch');
    stretch.resize(640, 180);
    expect(stretch.visibleWidth).toBe(320);
    expect(stretch.visibleHeight).toBe(180);
    expect(stretch.viewport.width).toBe(640);
  });

  it('follows smoothly, clamps to bounds, shakes and converts between screen and world', () => {
    const camera = new Camera2D(320, 180, 'letterbox');
    camera.resize(640, 360);
    camera.snapTo(100, 50);
    camera.follow(200, 50, 0, 10);
    expect(camera.x).toBe(100);
    camera.follow(200, 50, 1, 10);
    expect(camera.x).toBeGreaterThan(199);
    camera.snapTo(10, 500);
    camera.clampTo({ left: 0, right: 1000, bottom: 0, top: 100 });
    expect(camera.x).toBe(160);
    expect(camera.y).toBe(50);
    camera.snapTo(5000, 50);
    camera.clampTo({ left: 0, right: 1000, bottom: 0, top: 100 });
    expect(camera.x).toBe(840);

    const out = { x: 0, y: 0 };
    camera.snapTo(500, 50);
    camera.update(0);
    camera.screenToWorld(320, 180, out);
    expect(out.x).toBeCloseTo(500);
    expect(out.y).toBeCloseTo(50);
    camera.screenToWorld(0, 360, out);
    expect(out.x).toBeCloseTo(340);
    expect(out.y).toBeCloseTo(-40);
    camera.worldToScreen(500, 50, out);
    expect(out.x).toBeCloseTo(320);
    expect(out.y).toBeCloseTo(180);
    camera.worldToScreen(340, -40, out);
    expect(out.x).toBeCloseTo(0);
    expect(out.y).toBeCloseTo(360);

    camera.shake(5, 0.5);
    let moved = false;
    for (let i = 0; i < 8; i++) {
      camera.update(0.01);
      if (camera.camera.position.x !== 500) moved = true;
    }
    expect(moved).toBe(true);
    for (let i = 0; i < 100; i++) camera.update(0.01);
    camera.update(0);
    expect(camera.camera.position.x).toBe(500);
    expect(camera.camera.position.y).toBe(50);

    camera.shakeEnabled = false;
    camera.shake(5, 0.5);
    for (let i = 0; i < 8; i++) camera.update(0.01);
    expect(camera.camera.position.x).toBe(500);
    expect(camera.camera.position.y).toBe(50);
  });
});

describe('Input2D', () => {
  it('tracks actions per fixed step and clears just-pressed state at end of frame', () => {
    const input = new Input2D();
    input.bind('left', 'ArrowLeft', 'KeyA').bind('right', 'ArrowRight', 'KeyD').bind('jump', 'Space');

    input.press('KeyD');
    expect(input.isDown('right')).toBe(true);
    expect(input.justPressed('right')).toBe(true);
    expect(input.axisX('left', 'right')).toBe(1);
    input.endFrame();
    expect(input.isDown('right')).toBe(true);
    expect(input.justPressed('right')).toBe(false);

    input.press('ArrowLeft');
    expect(input.axisX()).toBe(0);
    input.release('ArrowLeft');
    expect(input.justReleased('left')).toBe(true);
    input.endFrame();
    expect(input.justReleased('left')).toBe(false);

    input.press('Space');
    input.press('Space');
    input.releaseAll();
    expect(input.isDown('jump')).toBe(false);
    expect(input.justReleased('jump')).toBe(true);
    expect(input.axisY('down', 'up')).toBe(0);
  });

  it('maps gamepad buttons to actions and the left stick to the axes', () => {
    const input = new Input2D();
    input.bind('jump', 'Space').bindGamepad('jump', 0).bindGamepad('left', 14);
    const pad = {
      id: 'Test Pad (STANDARD GAMEPAD)',
      connected: true,
      buttons: [{ pressed: true }, { pressed: false }],
      axes: [0.6, -0.1],
    };
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad], configurable: true });
    try {
      input.pollGamepad();
      expect(input.gamepadId).toBe('Test Pad (STANDARD GAMEPAD)');
      expect(input.isDown('jump')).toBe(true);
      expect(input.justPressed('jump')).toBe(true);
      expect(input.axisX('left', 'right')).toBeCloseTo((0.6 - 0.2) / 0.8, 5);
      expect(input.axisY('down', 'up')).toBe(0);
      input.endFrame();

      pad.buttons[0].pressed = false;
      pad.buttons[1].pressed = true;
      input.pollGamepad();
      expect(input.justReleased('jump')).toBe(true);
      expect(input.isDown('jump')).toBe(false);

      Object.defineProperty(navigator, 'getGamepads', { value: () => [null], configurable: true });
      input.pollGamepad();
      expect(input.gamepadId).toBe('');
      expect(input.axisX('left', 'right')).toBe(0);
    } finally {
      delete (navigator as unknown as { getGamepads?: unknown }).getGamepads;
    }
  });

  it('ignores keystrokes typed into form fields', () => {
    const input = new Input2D();
    input.bind('jump', 'Space');
    const handlers: Record<string, (e: Event) => void> = {};
    const field = { tagName: 'INPUT', addEventListener: (t: string, f: (e: Event) => void) => (handlers[t] = f), removeEventListener: () => undefined };
    input.attachKeys(field as unknown as EventTarget);

    const ev = new Event('keydown');
    Object.assign(ev, { code: 'Space' });
    Object.defineProperty(ev, 'target', { value: field });
    handlers.keydown(ev);
    expect(input.isDown('jump')).toBe(false);
  });
});

describe('Input2D actions', () => {
  it('presses and releases every code bound to an action and lists bound actions', () => {
    const input = new Input2D();
    input.bind('jump', 'Space', 'ArrowUp').bind('left', 'ArrowLeft');

    expect(input.boundActions().sort()).toEqual(['jump', 'left']);
    expect(input.pressAction('jump')).toBe(true);
    expect(input.isDown('jump')).toBe(true);
    expect(input.justPressed('jump')).toBe(true);
    expect(input.pressAction('fly')).toBe(false);

    input.endFrame();
    expect(input.justPressed('jump')).toBe(false);
    expect(input.releaseAction('jump')).toBe(true);
    expect(input.justReleased('jump')).toBe(true);
    expect(input.isDown('jump')).toBe(false);
    expect(input.releaseAction('fly')).toBe(false);
  });
});

describe('Prng', () => {
  it('is deterministic, forks independent streams, and respects int bounds across a seed corpus', () => {
    const a = createPrng('route-66');
    const b = createPrng('route-66');
    const seqA = Array.from({ length: 8 }, () => a.next());
    const seqB = Array.from({ length: 8 }, () => b.next());
    expect(seqA).toEqual(seqB);
    expect(seqA.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(PRNG_ALGORITHM_VERSION).toBe('mulberry32-v1');

    const lootA = createPrng(7).fork('loot');
    const lootAgain = createPrng(7).fork('loot');
    const terrain = createPrng(7).fork('terrain');
    expect([lootA.next(), lootA.next()]).toEqual([lootAgain.next(), lootAgain.next()]);
    expect(terrain.next()).not.toBe(lootA.next());
    expect(createPrng(7).next()).not.toBe(createPrng(8).next());

    let sum = 0;
    const n = 2000;
    for (let seed = 0; seed < 20; seed++) {
      const prng = createPrng(seed);
      for (let i = 0; i < n / 20; i++) {
        const v = prng.int(3, 9);
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(3);
        expect(v).toBeLessThan(9);
        sum += prng.next();
      }
      expect(prng.int(5, 5)).toBe(5);
    }
    expect(sum / n).toBeGreaterThan(0.45);
    expect(sum / n).toBeLessThan(0.55);
    expect(hashString('')).toBe(0x811c9dc5);
    expect(createPrng(12).pick(['a', 'b'])).toMatch(/^[ab]$/);
  });
});

describe('Game2D loop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('runs fixed updates per frame, draws once, and caps steps on long frames', () => {
    let rafCallback: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallback = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);

    const sizes: Array<[number, number]> = [];
    const pixelRatios: number[] = [];
    const renderer = {
      domElement: { clientWidth: 320, clientHeight: 180, style: {} as CSSStyleDeclaration },
      setPixelRatio: (r: number) => pixelRatios.push(r),
      setSize: (w: number, h: number) => sizes.push([w, h]),
      setViewport: () => undefined,
      setClearColor: () => undefined,
      render: () => undefined,
      info: { render: { calls: 0, triangles: 0 } },
    } as unknown as THREE.WebGLRenderer;

    let updates = 0;
    let draws = 0;
    let pressSeen = 0;
    class Loop extends Game2D {
      protected update(): void {
        updates++;
        if (this.input.justPressed('jump')) pressSeen++;
      }
      protected draw(): void {
        draws++;
        this.sprites.draw(new THREE.Texture(), null, 0, 0, 1, 1);
      }
    }
    const game = new Loop(renderer, { designWidth: 320, designHeight: 180 });
    const stats: number[] = [];
    game.onStats((s) => stats.push(s.sprites));

    game.start();
    const t0 = performance.now();
    expect(game.isRunning).toBe(true);
    expect(sizes).toEqual([[320, 180]]);
    expect(game.camera.viewport.width).toBe(320);

    game.input.press('Space');
    game.input.bind('jump', 'Space');
    rafCallback!(t0 + 55);
    expect(updates).toBe(3);
    expect(pressSeen).toBe(1);
    expect(draws).toBe(1);

    rafCallback!(t0 + 1055);
    expect(updates).toBe(8);
    expect(draws).toBe(2);
    expect(game.getStats().slowFrames).toBe(1);
    // One step of debt is kept after the cap, so the next short frame runs two steps.
    rafCallback!(t0 + 1071.7);
    expect(updates).toBe(10);
    expect(draws).toBe(3);
    expect(game.getStats().sprites).toBe(1);

    rafCallback!(t0 + 1216.7);
    expect(updates).toBe(15);
    expect(game.getStats().slowFrames).toBe(2);
    expect(stats).toEqual([1]);
    expect(pixelRatios).toEqual([1]);

    game.stop();
    expect(game.isRunning).toBe(false);
    rafCallback!(t0 + 2000);
    expect(draws).toBe(4);
    game.dispose();
  });
});

/** Starts a Game2D without a real rAF loop so tests drive it with `step()`. */
function startWithoutRaf(game: Game2D): void {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  game.start();
}

function mockRenderer(extra: Record<string, unknown> = {}): THREE.WebGLRenderer {
  return {
    domElement: { clientWidth: 320, clientHeight: 180, style: {} as CSSStyleDeclaration },
    setPixelRatio: () => undefined,
    setSize: () => undefined,
    setViewport: () => undefined,
    setClearColor: () => undefined,
    render: () => undefined,
    info: { render: { calls: 0, triangles: 0 } },
    ...extra,
  } as unknown as THREE.WebGLRenderer;
}

describe('Game2D stepping', () => {
  it('runs fixed steps back-to-back without the rAF loop and reports state and status', () => {
    let updates = 0;
    let draws = 0;
    let jumps = 0;
    class Sample extends Game2D {
      protected create(): void {
        this.input.bind('jump', 'Space');
      }
      protected update(): void {
        updates++;
        if (this.input.justPressed('jump')) {
          jumps++;
          this.setStatus(`jump ${jumps}`);
        }
      }
      protected draw(): void {
        draws++;
      }
    }
    const game = new Sample(mockRenderer(), { designWidth: 320, designHeight: 180 });
    startWithoutRaf(game);
    game.input.pressAction('jump');
    game.step(3);
    expect(updates).toBe(3);
    expect(jumps).toBe(1);
    expect(draws).toBe(1);
    expect(game.elapsed).toBeCloseTo(3 / 60);

    game.step(0);
    expect(updates).toBe(3);
    expect(draws).toBe(2);

    const state = game.getGameState();
    expect(state.running).toBe(true);
    expect(state.status).toBe('jump 1');
    expect(state.stats).toMatchObject({ slowFrames: 0 });
    game.dispose();
  });
  afterEach(() => vi.unstubAllGlobals());
});

describe('AgentBridgeClient studio commands', () => {
  function makeStudio() {
    let mode: '2d' | '3d' = '3d';
    let updates = 0;
    class Sample extends Game2D {
      protected create(): void {
        this.input.bind('jump', 'Space').bind('right', 'ArrowRight');
      }
      protected update(): void {
        updates++;
      }
      protected draw(): void {}
      getGameState(): Record<string, unknown> {
        return { ...super.getGameState(), fuel: 1 };
      }
    }
    const render = vi.fn();
    const renderer = mockRenderer({
      render,
      domElement: { width: 320, height: 180, clientWidth: 320, clientHeight: 180, style: {}, toDataURL: () => 'data:image/jpeg;base64,AAA=' },
    });
    const game = new Sample(renderer, { designWidth: 320, designHeight: 180 });
    startWithoutRaf(game);
    const bridge = new AgentBridgeClient({ renderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() } as unknown as DuMalEngine);
    bridge.attachStudio({
      getMode: () => mode,
      setMode: (next) => {
        mode = next;
      },
      getGame2D: () => (mode === '2d' ? game : null),
    });
    const command = (action: string, params: Record<string, unknown> = {}) =>
      (bridge as unknown as { handleCommand(msg: { id: string; action: string; params?: Record<string, unknown> }): Promise<unknown> }).handleCommand({
        id: '1',
        action,
        params,
      });
    return { command, game, render, updates: () => updates };
  }

  it('switches to 2D, presses actions by name, steps the game and reports its state', async () => {
    const { command, game, updates } = makeStudio();

    await expect(command('send_input', { action: 'jump' })).rejects.toThrow(/No 2D game is running/);
    await expect(command('step_game', { frames: 1 })).rejects.toThrow(/No 2D game is running/);
    expect(await command('get_game_state')).toEqual({ mode: '3d', game: null, actions: [] });

    const switched = (await command('set_studio_mode', { mode: '2d' })) as { mode: string; game: Record<string, unknown>; actions: string[] };
    expect(switched.mode).toBe('2d');
    expect(switched.game.fuel).toBe(1);
    expect(switched.actions.sort()).toEqual(['jump', 'right']);
    await expect(command('set_studio_mode', { mode: 'top-down' })).rejects.toThrow(/"2d" or "3d"/);

    await command('send_input', { action: 'right', frames: 3 });
    expect(updates()).toBe(3);
    expect(game.input.isDown('right')).toBe(true);
    await command('send_input', { action: 'right', down: false, frames: 1.6 });
    expect(updates()).toBe(5);
    expect(game.input.isDown('right')).toBe(false);
    await expect(command('send_input', { action: 'fly' })).rejects.toThrow(/Unknown input action "fly". Bound actions: jump, right/);

    await command('step_game', { frames: 2 });
    expect(updates()).toBe(7);
  });

  it('renders the active mode and encodes the canvas, scaling down to maxWidth', async () => {
    const { command, render } = makeStudio();
    await command('set_studio_mode', { mode: '2d' });

    expect(await command('capture_viewport', {})).toEqual({
      dataUrl: 'data:image/jpeg;base64,AAA=',
      mimeType: 'image/jpeg',
      width: 320,
      height: 180,
    });
    expect(render).toHaveBeenCalledTimes(1);

    const scaled = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }), toDataURL: () => 'data:image/jpeg;base64,BBB=' };
    vi.stubGlobal('document', { createElement: () => scaled });
    try {
      expect(await command('capture_viewport', { format: 'png', maxWidth: 160 })).toEqual({
        dataUrl: 'data:image/jpeg;base64,BBB=',
        mimeType: 'image/png',
        width: 160,
        height: 90,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  afterEach(() => vi.unstubAllGlobals());
});
