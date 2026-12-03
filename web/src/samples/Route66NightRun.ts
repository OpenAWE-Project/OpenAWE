import type * as THREE from 'three';
import {
  Animator2D,
  createPrng,
  Game2D,
  Sprite2D,
  SpriteAnimation,
  Text2D,
  TextureAtlas,
  TileCollider,
  Tilemap2D,
  createBody,
  rectsOverlap,
  stepBody,
  type Body2D,
} from '../engine/2d';
import {
  PALETTE,
  createFuelTexture,
  createGlowTexture,
  createHillsTexture,
  createPixelTexture,
  createPlayerTexture,
  createSignTexture,
  createSkyTexture,
  createTilesetTexture,
} from './pixelArt';

const TILE = 16;
const DESIGN_WIDTH = 320;
const DESIGN_HEIGHT = 180;

const sp = (n: number): string => ' '.repeat(n);

/**
 * ASCII level: `#` grass, `D` dirt, `A` asphalt, `L` lane edge, `=` guardrail (one-way platform),
 * `P` player start, `F` fuel can, `E` finish sign. Row 0 is the top of the map.
 */
const LEVEL: readonly string[] = [
  '',
  '',
  '',
  sp(47) + 'F',
  sp(46) + '====',
  '',
  sp(39) + 'F',
  sp(38) + '====' + sp(42) + 'F',
  sp(80) + '##########',
  sp(2) + 'P' + sp(19) + 'F' + sp(47) + '##########' + sp(32) + 'E',
  '#'.repeat(15) + sp(3) + '#'.repeat(11) + sp(3) + 'ALAALAALAALAALAALAALAALAALAAL' + sp(3) + '#'.repeat(6) + 'D'.repeat(20) + sp(3) + '#'.repeat(27),
  'D'.repeat(15) + sp(3) + 'D'.repeat(11) + sp(3) + 'D'.repeat(29) + sp(3) + 'D'.repeat(26) + sp(3) + 'D'.repeat(27),
];

const TILE_IDS: Readonly<Record<string, number>> = { '#': 1, A: 2, L: 3, D: 4, '=': 5, G: 6 };
const SOLID_TILES = [1, 2, 3, 4, 6];
const ONE_WAY_TILES = [5];

const MAX_SPEED = 118;
const GROUND_ACCEL = 1700;
const AIR_ACCEL = 1000;
const JUMP_VELOCITY = 340;
const GRAVITY = -900;
const COYOTE_TIME = 0.1;
const JUMP_BUFFER = 0.12;

interface FuelCan {
  x: number;
  y: number;
  sprite: Sprite2D;
  collected: boolean;
}

interface Star {
  x: number;
  y: number;
  phase: number;
  speed: number;
  size: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  sprite: Sprite2D;
}

const PARTICLE_COUNT = 32;
const DUST_COLOR = 0x8c7b6b;

function moveTowards(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}

/** Route 66 — Night Run: a small platformer showing every 2D subsystem working together. */
export class Route66NightRun extends Game2D {
  private tilemap!: Tilemap2D;
  private collider!: TileCollider;
  private body!: Body2D;
  private playerSprite!: Sprite2D;
  private animator!: Animator2D;
  private facing = 1;

  private fuel: FuelCan[] = [];
  private collected = 0;
  private spawn = { x: 0, y: 0 };
  private sign = { x: 0, y: 0 };
  private coyote = 0;
  private jumpBuffer = 0;
  private wasGrounded = false;
  private won = false;

  private sky!: Sprite2D;
  private hillsFar!: Sprite2D;
  private hillsNear!: Sprite2D;
  private glow!: Sprite2D;
  private lanternGlow!: Sprite2D;
  private signSprite!: Sprite2D;
  private pixel!: Sprite2D;
  private fill!: Sprite2D;
  private stars: Star[] = [];
  private readonly particles: Particle[] = [];
  /** Seeded stream for effects; `fork` keeps it independent from the sky and any future gameplay rolls. */
  private readonly fx = createPrng('route66-night-run').fork('fx');

  private hud!: Text2D;
  private message!: Text2D;
  private readonly ownedTextures: THREE.Texture[] = [];

  private track<T extends THREE.Texture>(texture: T): T {
    this.ownedTextures.push(texture);
    return texture;
  }

  constructor(renderer: THREE.WebGLRenderer) {
    super(renderer, {
      designWidth: DESIGN_WIDTH,
      designHeight: DESIGN_HEIGHT,
      scaleMode: 'expand',
      backgroundColor: PALETTE.skyTop,
    });
  }

  protected create(): void {
    const tileset = this.track(createTilesetTexture());
    const atlas = TextureAtlas.fromGrid(tileset, { frameWidth: TILE, frameHeight: TILE });
    const built = Tilemap2D.fromAscii(LEVEL, TILE_IDS, { tileset, frames: atlas.frames, solid: SOLID_TILES, oneWay: ONE_WAY_TILES });
    this.tilemap = built.map;
    this.collider = new TileCollider(this.tilemap);

    const playerAtlas = TextureAtlas.fromGrid(this.track(createPlayerTexture()), { frameWidth: 16, frameHeight: 24 });
    this.animator = new Animator2D({
      idle: new SpriteAnimation([playerAtlas.frame(0)], 1),
      walk: new SpriteAnimation([playerAtlas.frame(1), playerAtlas.frame(0), playerAtlas.frame(2), playerAtlas.frame(0)], 10),
    });
    this.playerSprite = new Sprite2D(playerAtlas.texture, playerAtlas.frame(0), 16, 24);
    this.playerSprite.anchorY = 0;
    this.playerSprite.layer = 2;

    const fuelTexture = this.track(createFuelTexture());
    for (const pos of built.markers.get('F') ?? []) {
      const x = (pos.c + 0.5) * TILE;
      const y = (this.tilemap.rows - pos.r) * TILE - 7;
      const sprite = new Sprite2D(fuelTexture, null, 12, 12);
      sprite.layer = 1;
      this.fuel.push({ x, y, sprite, collected: false });
    }

    const startTile = built.markers.get('P')?.[0];
    const startC = startTile?.c ?? 1;
    const startR = startTile?.r ?? this.tilemap.rows - 2;
    this.spawn = { x: (startC + 0.5) * TILE, y: (this.tilemap.rows - startR) * TILE + 11 };
    this.body = createBody(this.spawn.x, this.spawn.y, 10, 22);

    const signTile = built.markers.get('E')?.[0];
    if (signTile) {
      this.sign = { x: (signTile.c + 0.5) * TILE, y: (this.tilemap.rows - signTile.r) * TILE };
    }
    this.signSprite = new Sprite2D(this.track(createSignTexture()), null, 48, 32);
    this.signSprite.anchorY = 0;
    this.signSprite.layer = 1;

    this.sky = new Sprite2D(this.track(createSkyTexture()), null, 1, 1);
    this.sky.layer = -20;
    this.hillsFar = new Sprite2D(this.track(createHillsTexture(PALETTE.hillsFar, 7)), null, 256, 64);
    this.hillsFar.layer = -15;
    this.hillsFar.anchorY = 0;
    this.hillsNear = new Sprite2D(this.track(createHillsTexture(PALETTE.hillsNear, 19)), null, 256, 64);
    this.hillsNear.layer = -14;
    this.hillsNear.anchorY = 0;

    const glowTexture = this.track(createGlowTexture());
    this.glow = new Sprite2D(glowTexture, null, 64, 44);
    this.glow.layer = 1;
    this.glow.setTint(PALETTE.lantern, 0.32);
    this.lanternGlow = new Sprite2D(glowTexture, null, 16, 16);
    this.lanternGlow.layer = 3;
    this.lanternGlow.setTint(PALETTE.lantern, 0.75);

    this.pixel = new Sprite2D(this.track(createPixelTexture()), null, 1, 1);
    this.pixel.layer = -10;
    this.fill = new Sprite2D(this.pixel.texture, null, 1, 1);
    this.fill.layer = -1;
    this.fill.setTint(PALETTE.skyTop, 1);

    const sky = createPrng('route66-night-run').fork('sky');
    for (let i = 0; i < 70; i++) {
      this.stars.push({
        x: sky.next() * 1200,
        y: sky.next() * 130,
        phase: sky.next() * Math.PI * 2,
        speed: 1.5 + sky.next() * 3,
        size: sky.next() > 0.93 ? 2 : 1,
      });
    }

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const sprite = new Sprite2D(this.pixel.texture, null, 1, 1);
      sprite.layer = 3;
      this.particles.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, sprite });
    }

    this.hud = new Text2D({ font: 'bold 14px monospace', color: '#ffd27a', scale: 0.5 });
    this.message = new Text2D({ font: 'bold 16px monospace', color: '#ffffff', scale: 0.5 });

    this.input
      .bind('left', 'ArrowLeft', 'KeyA')
      .bind('right', 'ArrowRight', 'KeyD')
      .bind('jump', 'Space', 'ArrowUp', 'KeyW')
      .bind('down', 'ArrowDown', 'KeyS')
      .bind('restart', 'KeyR')
      .bindGamepad('jump', 0)
      .bindGamepad('down', 13)
      .bindGamepad('left', 14)
      .bindGamepad('right', 15)
      .bindGamepad('restart', 3);

    const overlay = this.overlay;
    if (overlay) {
      this.input.addTouchButton(overlay, 'JUMP', 'jump', { right: 18, bottom: 22, size: 72 });
      this.input.addTouchButton(overlay, 'DOWN', 'down', { right: 100, bottom: 22, size: 56 });
    }

    this.reset();
  }

  protected onDestroy(): void {
    for (const texture of this.ownedTextures) texture.dispose();
    this.ownedTextures.length = 0;
    this.hud.dispose();
    this.message.dispose();
  }

  private reset(): void {
    this.body.x = this.spawn.x;
    this.body.y = this.spawn.y;
    this.body.vx = 0;
    this.body.vy = 0;
    this.facing = 1;
    this.won = false;
    this.collected = 0;
    this.coyote = 0;
    this.jumpBuffer = 0;
    for (const can of this.fuel) can.collected = false;
    for (const p of this.particles) p.life = 0;
    this.camera.snapTo(this.body.x, this.body.y + 10);
    this.clampCamera();
    this.setStatus(`Route 66 Night Run. Collect all ${this.fuel.length} fuel cans.`);
  }

  getGameState(): Record<string, unknown> {
    return {
      ...super.getGameState(),
      player: {
        x: this.body.x,
        y: this.body.y,
        vx: this.body.vx,
        vy: this.body.vy,
        grounded: this.body.grounded,
        facing: this.facing,
      },
      fuel: { collected: this.collected, total: this.fuel.length },
      won: this.won,
    };
  }

  protected update(dt: number): void {
    const input = this.input;
    if (this.won) {
      this.updateParticles(dt);
      if (input.justPressed('restart')) this.reset();
      return;
    }
    if (input.justPressed('restart')) {
      this.reset();
      return;
    }

    const axis = input.axisX('left', 'right');
    if (axis !== 0) this.facing = Math.sign(axis);
    const target = axis * MAX_SPEED;
    this.body.vx = moveTowards(this.body.vx, target, (this.body.grounded ? GROUND_ACCEL : AIR_ACCEL) * dt);

    this.coyote = this.body.grounded ? COYOTE_TIME : Math.max(0, this.coyote - dt);
    this.jumpBuffer = input.justPressed('jump') ? JUMP_BUFFER : Math.max(0, this.jumpBuffer - dt);

    if (input.justPressed('jump') && (input.isDown('down') || input.axisY() < -0.6) && this.standingOnOneWay()) {
      this.body.y -= 2;
      this.body.vy = -40;
      this.jumpBuffer = 0;
      this.coyote = 0;
    } else if (this.jumpBuffer > 0 && this.coyote > 0) {
      this.body.vy = JUMP_VELOCITY;
      this.jumpBuffer = 0;
      this.coyote = 0;
    }
    if (!input.isDown('jump') && this.body.vy > 120) this.body.vy = 120;

    stepBody(this.collider, this.body, dt, { gravity: GRAVITY, maxFallSpeed: 420 });

    if (this.body.grounded && !this.wasGrounded) {
      this.camera.shake(1.5, 0.08);
      this.burst(this.body.x, this.body.y - this.body.h / 2, 6, DUST_COLOR, 36);
    }
    this.wasGrounded = this.body.grounded;

    for (const can of this.fuel) {
      if (can.collected) continue;
      if (rectsOverlap(this.body.x, this.body.y, this.body.w, this.body.h, can.x, can.y, 12, 12)) {
        can.collected = true;
        this.collected++;
        this.camera.shake(1.2, 0.1);
        this.burst(can.x, can.y, 10, PALETTE.lantern, 90);
        this.setStatus(`Fuel collected: ${this.collected} of ${this.fuel.length}.`);
      }
    }
    if (this.collected === this.fuel.length) {
      this.won = true;
      this.camera.shake(2.5, 0.35);
      this.burst(this.body.x, this.body.y, 24, PALETTE.lantern, 150);
      this.setStatus('Road clear. Press R or the controller Y button to restart.');
    }

    this.updateParticles(dt);

    if (this.body.y < -40) {
      this.body.x = this.spawn.x;
      this.body.y = this.spawn.y;
      this.body.vx = 0;
      this.body.vy = 0;
      this.camera.shake(4, 0.25);
      this.setStatus('You fell off the road. Back at the start line.');
    }

    this.camera.follow(this.body.x + this.facing * 24, this.body.y + 12, dt, 7);
    this.clampCamera();

    if (this.animator.clipName !== 'idle' && this.animator.clipName !== 'walk') this.animator.play('idle');
    const moving = Math.abs(this.body.vx) > 8 && this.body.grounded;
    this.animator.play(moving ? 'walk' : 'idle');
    this.animator.update(dt, this.playerSprite);
  }

  protected draw(): void {
    const cam = this.camera;
    const view = { left: cam.left, right: cam.right, bottom: cam.bottom, top: cam.top };
    const t = this.elapsed;
    const batch = this.sprites;

    this.sky.x = cam.x;
    this.sky.y = cam.y;
    this.sky.width = cam.visibleWidth + 2;
    this.sky.height = cam.visibleHeight + 2;
    this.sky.draw(batch);

    const span = cam.visibleWidth + 8;
    for (const star of this.stars) {
      const sx = view.left - 4 + ((((star.x - cam.x * 0.1) % span) + span) % span);
      this.pixel.x = sx;
      this.pixel.y = view.top - star.y;
      this.pixel.a = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * star.speed + star.phase));
      this.pixel.width = star.size;
      this.pixel.height = star.size;
      this.pixel.draw(batch);
    }
    this.pixel.a = 1;

    this.drawHills(this.hillsFar, 0.2, 0);
    this.drawHills(this.hillsNear, 0.45, 6);

    this.glow.x = this.body.x + this.facing * 16;
    this.glow.y = this.body.y + 2;
    this.glow.draw(batch);
    this.lanternGlow.x = this.body.x + this.facing * 6.5;
    this.lanternGlow.y = this.body.y + 1;
    this.lanternGlow.draw(batch);

    if (view.bottom < 0) {
      this.fill.x = cam.x;
      this.fill.y = view.bottom / 2;
      this.fill.width = cam.visibleWidth + 2;
      this.fill.height = -view.bottom + 1;
      this.fill.draw(batch);
    }

    this.tilemap.draw(batch, view, 0);

    this.signSprite.setPosition(this.sign.x, this.sign.y);
    this.signSprite.draw(batch);

    this.fuel.forEach((can, i) => {
      if (can.collected) return;
      can.sprite.setPosition(can.x, can.y + Math.sin(t * 3 + i * 1.7) * 2);
      can.sprite.draw(batch);
    });

    this.playerSprite.setPosition(this.body.x, this.body.y - this.body.h / 2);
    this.playerSprite.flipX = this.facing < 0;
    this.playerSprite.draw(batch);

    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.sprite.setPosition(p.x, p.y);
      p.sprite.a = Math.min(1, (p.life / p.maxLife) * 2);
      p.sprite.draw(batch);
    }

    const hudTop = view.top - Math.max(22, 64 / cam.pixelScale);
    this.hud.setText(`FUEL ${this.collected}/${this.fuel.length}`);
    this.hud.draw(batch, view.left + 6, hudTop, 0, 1);

    let text = '';
    if (this.won) text = 'ROAD CLEAR - R TO RESTART';
    else if (t < 4) text = 'A/D MOVE   SPACE JUMP';
    if (text) {
      this.message.setText(text);
      this.message.draw(batch, cam.x, hudTop - 10, 0.5, 1);
    }
  }

  private burst(x: number, y: number, count: number, color: number, speed: number): void {
    for (const p of this.particles) {
      if (count <= 0) return;
      if (p.life > 0) continue;
      count--;
      const angle = this.fx.next() * Math.PI * 2;
      const v = speed * (0.4 + this.fx.next() * 0.6);
      p.x = x;
      p.y = y;
      p.vx = Math.cos(angle) * v;
      p.vy = Math.abs(Math.sin(angle)) * v * 0.7 + speed * 0.25;
      p.maxLife = p.life = 0.35 + this.fx.next() * 0.25;
      p.sprite.setTint(color, 1);
      p.sprite.width = p.sprite.height = this.fx.next() > 0.7 ? 2 : 1;
    }
  }

  private updateParticles(dt: number): void {
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      p.vy -= 240 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  private drawHills(sprite: Sprite2D, parallax: number, baseY: number): void {
    const cam = this.camera;
    const width = 256;
    const offset = ((-cam.x * parallax) % width + width) % width;
    const count = Math.ceil(cam.visibleWidth / width) + 2;
    for (let i = 0; i < count; i++) {
      sprite.x = this.camera.left - width + offset + i * width;
      sprite.y = baseY;
      sprite.draw(this.sprites);
    }
  }

  /** Keeps the view inside the map; on screens taller than the map the ground stays at the bottom. */
  private clampCamera(): void {
    const bounds = this.tilemap.worldRect();
    this.camera.clampTo(bounds);
    if (this.camera.visibleHeight > bounds.top - bounds.bottom) {
      this.camera.y = bounds.bottom + this.camera.visibleHeight / 2;
    }
  }

  private standingOnOneWay(): boolean {
    const map = this.tilemap;
    const r = map.rows - 1 - Math.floor((this.body.y - this.body.h / 2 - 1) / map.tileHeight);
    const c0 = Math.floor((this.body.x - this.body.w / 2) / map.tileWidth);
    const c1 = Math.floor((this.body.x + this.body.w / 2 - 0.001) / map.tileWidth);
    for (let c = c0; c <= c1; c++) {
      if (map.isOneWay(c, r)) return true;
    }
    return false;
  }
}
