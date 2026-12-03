import type * as THREE from 'three';
import type { AtlasFrame } from './TextureAtlas';
import type { SpriteBatcher } from './SpriteBatcher';
import type { Vec2Out, ViewRect } from './Camera2D';

export interface TilemapOptions {
  tileset: THREE.Texture;
  /** Tile id N (1-based) renders `frames[N - 1]`. Id 0 is empty. */
  frames: readonly AtlasFrame[];
  /** Rows of tile ids, row 0 at the top of the map. */
  tiles: readonly (readonly number[])[];
  /** World size of one tile; defaults to the first frame's pixel size. */
  tileWidth?: number;
  tileHeight?: number;
  solid?: readonly number[];
  /** Tiles that only stop a body moving down onto them. */
  oneWay?: readonly number[];
  /** Treat tiles outside the map as solid, except below the bottom edge (so bodies can fall off). */
  boundsSolid?: boolean;
}

export interface TilePosition {
  c: number;
  r: number;
}

export interface AsciiTilemap {
  map: Tilemap2D;
  /** Characters absent from `mapping` (except spaces) are collected here with their tile positions. */
  markers: Map<string, TilePosition[]>;
}

const TILE_OPTIONS = { layer: 0, anchorX: 0, anchorY: 0 };
const CULL_EPS = 1e-6;

/**
 * Grid tilemap in a y-up world: tile (c, r) occupies x in [c*tileWidth, (c+1)*tileWidth]
 * and y in [(rows-1-r)*tileHeight, (rows-r)*tileHeight], so the map's bottom-left corner is the origin.
 */
export class Tilemap2D {
  readonly cols: number;
  readonly rows: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly data: Int32Array;
  readonly boundsSolid: boolean;

  private readonly tileset: THREE.Texture;
  private readonly frames: readonly AtlasFrame[];
  private readonly solidSet: Set<number>;
  private readonly oneWaySet: Set<number>;

  constructor(options: TilemapOptions) {
    const tiles = options.tiles;
    this.rows = tiles.length;
    this.cols = this.rows > 0 ? tiles[0].length : 0;
    for (const row of tiles) {
      if (row.length !== this.cols) throw new Error(`Tilemap2D: inconsistent row width ${row.length}, expected ${this.cols}`);
    }
    this.data = new Int32Array(this.cols * this.rows);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) this.data[r * this.cols + c] = tiles[r][c];
    }
    this.tileset = options.tileset;
    this.frames = options.frames;
    this.tileWidth = options.tileWidth ?? options.frames[0]?.w ?? 1;
    this.tileHeight = options.tileHeight ?? options.frames[0]?.h ?? 1;
    this.solidSet = new Set(options.solid ?? []);
    this.oneWaySet = new Set(options.oneWay ?? []);
    this.boundsSolid = options.boundsSolid ?? true;
  }

  /** Builds a map from ASCII art. Spaces are empty; unmapped characters become markers. */
  static fromAscii(
    lines: readonly string[],
    mapping: Readonly<Record<string, number>>,
    options: Omit<TilemapOptions, 'tiles'>,
  ): AsciiTilemap {
    const rows = lines.length;
    const cols = lines.reduce((m, l) => Math.max(m, l.length), 0);
    const tiles: number[][] = [];
    const markers = new Map<string, TilePosition[]>();
    for (let r = 0; r < rows; r++) {
      const line = lines[r];
      const row = new Array<number>(cols).fill(0);
      for (let c = 0; c < line.length; c++) {
        const ch = line[c];
        if (ch === ' ') continue;
        const id = mapping[ch];
        if (id !== undefined) {
          row[c] = id;
        } else {
          const list = markers.get(ch);
          if (list) list.push({ c, r });
          else markers.set(ch, [{ c, r }]);
        }
      }
      tiles.push(row);
    }
    return { map: new Tilemap2D({ ...options, tiles }), markers };
  }

  /** Returns -1 outside the map. */
  getTile(c: number, r: number): number {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return this.data[r * this.cols + c];
  }

  setTile(c: number, r: number, id: number): boolean {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return false;
    this.data[r * this.cols + c] = id;
    return true;
  }

  isSolidTile(id: number): boolean {
    return this.solidSet.has(id);
  }

  isOneWayTile(id: number): boolean {
    return this.oneWaySet.has(id);
  }

  isSolid(c: number, r: number): boolean {
    if (r >= this.rows) return false;
    if (c < 0 || r < 0 || c >= this.cols) return this.boundsSolid;
    return this.solidSet.has(this.data[r * this.cols + c]);
  }

  isOneWay(c: number, r: number): boolean {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return false;
    return this.oneWaySet.has(this.data[r * this.cols + c]);
  }

  frameFor(id: number): AtlasFrame | null {
    return id > 0 && id <= this.frames.length ? this.frames[id - 1] : null;
  }

  /** Center of a tile in world space. */
  tileCenter(c: number, r: number, out: Vec2Out): Vec2Out {
    out.x = (c + 0.5) * this.tileWidth;
    out.y = (this.rows - r - 0.5) * this.tileHeight;
    return out;
  }

  worldRect(): ViewRect {
    return { left: 0, right: this.cols * this.tileWidth, bottom: 0, top: this.rows * this.tileHeight };
  }

  /** Draws only the tiles intersecting `view`. Returns the number of tiles drawn. */
  draw(batch: SpriteBatcher, view: ViewRect, layer = 0): number {
    const tw = this.tileWidth;
    const th = this.tileHeight;
    TILE_OPTIONS.layer = layer;
    const c0 = Math.max(0, Math.floor(view.left / tw));
    const c1 = Math.min(this.cols - 1, Math.floor((view.right - CULL_EPS) / tw));
    const rTop = Math.max(0, this.rows - 1 - Math.floor((view.top - CULL_EPS) / th));
    const rBottom = Math.min(this.rows - 1, this.rows - 1 - Math.floor(view.bottom / th));
    let drawn = 0;
    for (let r = rTop; r <= rBottom; r++) {
      const y = (this.rows - 1 - r) * th;
      for (let c = c0; c <= c1; c++) {
        const id = this.data[r * this.cols + c];
        if (id <= 0) continue;
        const frame = this.frames[id - 1];
        if (!frame) continue;
        batch.draw(this.tileset, frame, c * tw, y, tw, th, TILE_OPTIONS);
        drawn++;
      }
    }
    return drawn;
  }
}
