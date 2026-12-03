import * as THREE from 'three';
import type { AtlasFrame } from './TextureAtlas';

export interface DrawOptions {
  /** Sorting layer; lower layers draw first. */
  layer?: number;
  /** Depth within a layer. */
  z?: number;
  rotation?: number;
  anchorX?: number;
  anchorY?: number;
  r?: number;
  g?: number;
  b?: number;
  a?: number;
  flipX?: boolean;
  flipY?: boolean;
}

/**
 * `depth` sorts every frame by (layer, z, draw order) so overlapping sprites from
 * different textures composite correctly. `none` keeps strict draw order and skips the sort.
 */
export type SortMode = 'none' | 'depth';

export interface SpriteBatcherOptions {
  capacity?: number;
  sortMode?: SortMode;
}

const STRIDE = 18;
const TEX = 0;
const U0 = 1;
const V0 = 2;
const U1 = 3;
const V1 = 4;
const X = 5;
const Y = 6;
const W = 7;
const H = 8;
const ROT = 9;
const AX = 10;
const AY = 11;
const R = 12;
const G = 13;
const B = 14;
const A = 15;
const LAYER = 16;
const Z = 17;

const FLOATS_PER_VERTEX = 8;
const COLOR_FLOATS_PER_VERTEX = 16;
const MIN_SEGMENT_CAPACITY = 256;

const VERTEX_SHADER = /* glsl */ `
attribute vec2 aPos;
attribute vec2 aUv;
attribute vec4 aColor;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vUv = aUv;
  vColor = aColor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  vec4 texel = texture2D(map, vUv);
  vec4 color = vec4(texel.rgb * vColor.rgb, texel.a * vColor.a);
  if (color.a < 0.004) discard;
  gl_FragColor = color;
}
`;

/** One contiguous run of sprites sharing a texture: a single draw call. */
class Segment {
  used = 0;
  texture: THREE.Texture | null = null;

  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;

  private geometry!: THREE.BufferGeometry;
  positions!: Float32Array;
  uvs!: Float32Array;
  colors!: Float32Array;
  private posAttr!: THREE.BufferAttribute;
  private uvAttr!: THREE.BufferAttribute;
  private colorAttr!: THREE.BufferAttribute;

  constructor(
    private readonly scene: THREE.Scene,
    capacity: number,
  ) {
    this.material = new THREE.ShaderMaterial({
      uniforms: { map: { value: null } },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this._capacity = capacity;
    this.buildGeometry(capacity);

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    this.scene.add(this.mesh);
  }

  get capacity(): number {
    return this._capacity;
  }

  private _capacity = 0;

  private buildGeometry(capacity: number): void {
    const vertexCount = capacity * 4;
    this.positions = new Float32Array(vertexCount * 2);
    this.uvs = new Float32Array(vertexCount * 2);
    this.colors = new Float32Array(vertexCount * 4);
    this.posAttr = new THREE.BufferAttribute(this.positions, 2).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage);

    const indices = new Uint32Array(capacity * 6);
    for (let i = 0; i < capacity; i++) {
      const b = i * 4;
      const o = i * 6;
      indices[o] = b;
      indices[o + 1] = b + 1;
      indices[o + 2] = b + 2;
      indices[o + 3] = b;
      indices[o + 4] = b + 2;
      indices[o + 5] = b + 3;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('aPos', this.posAttr);
    geometry.setAttribute('aUv', this.uvAttr);
    geometry.setAttribute('aColor', this.colorAttr);
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.setDrawRange(0, 0);
    this.geometry = geometry;
  }

  reset(texture: THREE.Texture): void {
    this.texture = texture;
    this.used = 0;
    this.material.uniforms.map.value = texture;
    this.mesh.visible = true;
  }

  hide(): void {
    this.mesh.visible = false;
    this.used = 0;
  }

  grow(): void {
    const old = this.geometry;
    this._capacity *= 2;
    this.buildGeometry(this._capacity);
    this.mesh.geometry = this.geometry;
    old.dispose();
  }

  upload(): void {
    const floats = this.used * FLOATS_PER_VERTEX;
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, floats);
    this.posAttr.needsUpdate = true;
    this.uvAttr.clearUpdateRanges();
    this.uvAttr.addUpdateRange(0, floats);
    this.uvAttr.needsUpdate = true;
    this.colorAttr.clearUpdateRanges();
    this.colorAttr.addUpdateRange(0, this.used * COLOR_FLOATS_PER_VERTEX);
    this.colorAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, this.used * 6);
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Immediate-mode 2D sprite batcher on top of a THREE.WebGLRenderer.
 *
 * Call `begin()`, any number of `draw()`, then `end()` each frame; `end()` sorts the draws,
 * groups consecutive same-texture runs into segments and uploads preallocated vertex buffers,
 * so a frame costs one draw call per texture switch and allocates nothing after warm-up.
 */
export class SpriteBatcher {
  sortMode: SortMode;

  private data: Float32Array;
  private capacity: number;
  private count = 0;
  private readonly order: number[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly textureIndex = new Map<THREE.Texture, number>();
  private readonly segments: Segment[] = [];
  private segmentCount = 0;

  private readonly compare = (a: number, b: number): number => {
    const d = this.data;
    const sa = a * STRIDE;
    const sb = b * STRIDE;
    const layerDelta = d[sa + LAYER] - d[sb + LAYER];
    if (layerDelta !== 0) return layerDelta;
    const zDelta = d[sa + Z] - d[sb + Z];
    if (zDelta !== 0) return zDelta;
    return a - b;
  };

  constructor(
    private readonly scene: THREE.Scene,
    options?: SpriteBatcherOptions,
  ) {
    this.capacity = Math.max(64, options?.capacity ?? 4096);
    this.data = new Float32Array(this.capacity * STRIDE);
    this.sortMode = options?.sortMode ?? 'depth';
  }

  /** Sprites submitted for the current frame. */
  get drawCount(): number {
    return this.count;
  }

  /** Draw calls produced by the last `end()`. */
  get batchCount(): number {
    return this.segmentCount;
  }

  begin(): void {
    this.count = 0;
  }

  draw(
    texture: THREE.Texture,
    frame: AtlasFrame | null,
    x: number,
    y: number,
    width: number,
    height: number,
    options?: DrawOptions,
  ): void {
    if (this.count >= this.capacity) this.grow();
    const d = this.data;
    const s = this.count * STRIDE;

    let texIndex = this.textureIndex.get(texture);
    if (texIndex === undefined) {
      texIndex = this.textures.length;
      this.textures.push(texture);
      this.textureIndex.set(texture, texIndex);
    }
    d[s + TEX] = texIndex;

    let u0 = 0;
    let v0 = 0;
    let u1 = 1;
    let v1 = 1;
    if (frame) {
      u0 = frame.u0;
      v0 = frame.v0;
      u1 = frame.u1;
      v1 = frame.v1;
    }
    if (options?.flipX) {
      const t = u0;
      u0 = u1;
      u1 = t;
    }
    if (options?.flipY) {
      const t = v0;
      v0 = v1;
      v1 = t;
    }
    d[s + U0] = u0;
    d[s + V0] = v0;
    d[s + U1] = u1;
    d[s + V1] = v1;

    d[s + X] = x;
    d[s + Y] = y;
    d[s + W] = width;
    d[s + H] = height;
    d[s + ROT] = options?.rotation ?? 0;
    d[s + AX] = options?.anchorX ?? 0.5;
    d[s + AY] = options?.anchorY ?? 0.5;
    d[s + R] = options?.r ?? 1;
    d[s + G] = options?.g ?? 1;
    d[s + B] = options?.b ?? 1;
    d[s + A] = options?.a ?? 1;
    d[s + LAYER] = options?.layer ?? 0;
    d[s + Z] = options?.z ?? 0;

    this.count++;
  }

  end(): void {
    const d = this.data;
    const n = this.count;
    const sorted = this.sortMode === 'depth' && n > 1;
    if (sorted) {
      const order = this.order;
      order.length = n;
      for (let i = 0; i < n; i++) order[i] = i;
      order.sort(this.compare);
    }

    this.segmentCount = 0;
    let segment: Segment | null = null;
    for (let k = 0; k < n; k++) {
      const s = (sorted ? this.order[k] : k) * STRIDE;
      const texture = this.textures[d[s + TEX]];
      if (!segment || segment.texture !== texture) {
        segment = this.acquireSegment(this.segmentCount++, texture);
      }
      if (segment.used >= segment.capacity) segment.grow();

      const w = d[s + W];
      const h = d[s + H];
      const rot = d[s + ROT];
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      const lx0 = -d[s + AX] * w;
      const ly0 = -d[s + AY] * h;
      const lx1 = lx0 + w;
      const ly1 = ly0 + h;
      const cx = d[s + X];
      const cy = d[s + Y];
      const u0 = d[s + U0];
      const v0 = d[s + V0];
      const u1 = d[s + U1];
      const v1 = d[s + V1];
      const r = d[s + R];
      const g = d[s + G];
      const b = d[s + B];
      const a = d[s + A];

      const v = segment.used * FLOATS_PER_VERTEX;
      const cv = segment.used * COLOR_FLOATS_PER_VERTEX;
      const pos = segment.positions;
      const uv = segment.uvs;
      const col = segment.colors;
      pos[v] = cx + lx0 * cos - ly0 * sin;
      pos[v + 1] = cy + lx0 * sin + ly0 * cos;
      pos[v + 2] = cx + lx1 * cos - ly0 * sin;
      pos[v + 3] = cy + lx1 * sin + ly0 * cos;
      pos[v + 4] = cx + lx1 * cos - ly1 * sin;
      pos[v + 5] = cy + lx1 * sin + ly1 * cos;
      pos[v + 6] = cx + lx0 * cos - ly1 * sin;
      pos[v + 7] = cy + lx0 * sin + ly1 * cos;
      uv[v] = u0;
      uv[v + 1] = v0;
      uv[v + 2] = u1;
      uv[v + 3] = v0;
      uv[v + 4] = u1;
      uv[v + 5] = v1;
      uv[v + 6] = u0;
      uv[v + 7] = v1;
      for (let i = 0; i < 4; i++) {
        const c = cv + i * 4;
        col[c] = r;
        col[c + 1] = g;
        col[c + 2] = b;
        col[c + 3] = a;
      }
      segment.used++;
    }

    for (let i = 0; i < this.segmentCount; i++) this.segments[i].upload();
    for (let i = this.segmentCount; i < this.segments.length; i++) this.segments[i].hide();
  }

  dispose(): void {
    for (const segment of this.segments) segment.dispose();
    this.segments.length = 0;
    this.segmentCount = 0;
    this.textures.length = 0;
    this.textureIndex.clear();
    this.order.length = 0;
    this.count = 0;
  }

  private acquireSegment(index: number, texture: THREE.Texture): Segment {
    let segment = this.segments[index];
    if (!segment) {
      segment = new Segment(this.scene, Math.min(MIN_SEGMENT_CAPACITY, this.capacity));
      this.segments[index] = segment;
    }
    segment.reset(texture);
    segment.mesh.renderOrder = index;
    return segment;
  }

  private grow(): void {
    this.capacity *= 2;
    const next = new Float32Array(this.capacity * STRIDE);
    next.set(this.data);
    this.data = next;
  }
}
