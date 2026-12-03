import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DDSLoader } from 'three/examples/jsm/loaders/DDSLoader.js';
import { BINMSHLoader, type BINMSHMetadata } from './BINMSHLoader';
import { TEXLoader, type TEXMetadata } from './TEXLoader';

export interface LoadedAsset {
  name: string;
  kind: 'gltf' | 'binmsh' | 'tex' | 'dds';
  object: THREE.Object3D;
  animations: THREE.AnimationClip[];
  metadata?: BINMSHMetadata | TEXMetadata | Record<string, unknown>;
}

/**
 * Unified Three.js asset importer for DuMalEngine.
 * Supports glTF/GLB (including models exported via `binmsh2gltf` and `havok2gltf`),
 * Remedy `.binmsh`/`.binfbx` meshes, `.tex` textures, and `.dds` textures.
 */
export class AssetLoader {
  private readonly gltfLoader = new GLTFLoader();
  private readonly ddsLoader = new DDSLoader();
  private readonly binmshLoader = new BINMSHLoader();
  private readonly texLoader = new TEXLoader();

  async loadFile(file: File): Promise<LoadedAsset> {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const buffer = await file.arrayBuffer();

    if (ext === 'glb' || ext === 'gltf') {
      return this.parseGLTF(buffer, file.name);
    }

    if (ext === 'binmsh' || ext === 'binfbx') {
      const { group, metadata } = this.binmshLoader.parse(buffer, file.name);
      return {
        name: file.name,
        kind: 'binmsh',
        object: group,
        animations: [],
        metadata,
      };
    }

    if (ext === 'tex') {
      const { texture, metadata } = this.texLoader.parse(buffer);
      const plane = this.createTexturePreviewPlane(file.name, texture, metadata.width, metadata.height);
      return {
        name: file.name,
        kind: 'tex',
        object: plane,
        animations: [],
        metadata,
      };
    }

    if (ext === 'dds') {
      const parsed = this.ddsLoader.parse(buffer, true);
      const texture = new THREE.CompressedTexture(
        parsed.mipmaps as THREE.CompressedTextureMipmap[],
        parsed.width,
        parsed.height,
        parsed.format as THREE.CompressedPixelFormat
      );
      texture.needsUpdate = true;
      const plane = this.createTexturePreviewPlane(file.name, texture, parsed.width, parsed.height);
      return {
        name: file.name,
        kind: 'dds',
        object: plane,
        animations: [],
        metadata: { width: parsed.width, height: parsed.height, mipmaps: parsed.mipmapCount },
      };
    }

    throw new Error(
      `Unsupported file extension ".${ext}". Supported: .glb, .gltf, .binmsh, .binfbx, .tex, .dds`
    );
  }

  async loadGLTFUrl(url: string, name?: string): Promise<LoadedAsset> {
    const gltf = await this.gltfLoader.loadAsync(url);
    this.prepareMeshHierarchy(gltf.scene);
    return {
      name: name ?? url.split('/').pop() ?? 'model.glb',
      kind: 'gltf',
      object: gltf.scene,
      animations: gltf.animations ?? [],
      metadata: {
        animations: gltf.animations?.length ?? 0,
      },
    };
  }

  private parseGLTF(buffer: ArrayBuffer, name: string): Promise<LoadedAsset> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.parse(
        buffer,
        '',
        (gltf) => {
          this.prepareMeshHierarchy(gltf.scene);
          resolve({
            name,
            kind: 'gltf',
            object: gltf.scene,
            animations: gltf.animations ?? [],
            metadata: {
              animations: gltf.animations?.length ?? 0,
            },
          });
        },
        (err) => reject(err)
      );
    });
  }

  private prepareMeshHierarchy(root: THREE.Object3D): void {
    root.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
  }

  private createTexturePreviewPlane(
    name: string,
    texture: THREE.Texture,
    width: number,
    height: number
  ): THREE.Mesh {
    const aspect = height > 0 ? width / height : 1;
    const planeHeight = 4;
    const planeWidth = planeHeight * aspect;
    const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
    const material = new THREE.MeshStandardMaterial({
      map: texture,
      side: THREE.DoubleSide,
      roughness: 0.4,
      metalness: 0.0,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(0, planeHeight * 0.5 + 0.5, 0);
    mesh.castShadow = true;
    return mesh;
  }
}
