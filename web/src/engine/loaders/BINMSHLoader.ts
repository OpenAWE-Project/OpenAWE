import * as THREE from 'three';
import { BinaryReader } from './BinaryReader';

export type BINMSHCullMode = 'none' | 'front' | 'back';
export type BINMSHBlendMode = 'none' | 'multiply' | 'multiply2';
export type BINMSHAttributeUsage =
  | 'position'
  | 'texCoord'
  | 'normal'
  | 'color'
  | 'tangent'
  | 'boneWeight'
  | 'boneIndex';
export type BINMSHAttributeType = 'float3' | 'short2f' | 'short4f' | 'byte4f' | 'byte4i';

export interface BINMSHUniform {
  name: string;
  value: number | number[] | string;
}

export interface BINMSHMaterialInfo {
  name: string;
  shader: string;
  properties: number;
  cullMode: BINMSHCullMode;
  blendMode: BINMSHBlendMode;
  uniforms: BINMSHUniform[];
}

export interface BINMSHAttribute {
  usage: BINMSHAttributeUsage;
  type: BINMSHAttributeType;
}

export interface BINMSHSubMesh {
  lod: number;
  vertexOffset: number;
  vertexCount: number;
  indicesOffset: number;
  indicesCount: number;
  attributes: BINMSHAttribute[];
  material: BINMSHMaterialInfo;
  boneMap: string[];
}

export interface BINMSHMetadata {
  version: number;
  boneCount: number;
  lodCount: number;
  subMeshCount: number;
  boundingSphere: { center: [number, number, number]; radius: number };
  boundingBox: { min: [number, number, number]; max: [number, number, number] };
  materials: BINMSHMaterialInfo[];
  subMeshes: BINMSHSubMesh[];
}

export interface BINMSHParseResult {
  group: THREE.Group;
  metadata: BINMSHMetadata;
}

function attributeByteSize(type: BINMSHAttributeType): number {
  switch (type) {
    case 'float3':
      return 12;
    case 'short4f':
      return 8;
    case 'short2f':
    case 'byte4f':
    case 'byte4i':
      return 4;
  }
}

function mapCullMode(raw: number): BINMSHCullMode {
  switch (raw) {
    case 0:
      return 'none';
    case 1:
      return 'front';
    default:
      return 'back';
  }
}

function mapBlendMode(raw: number): BINMSHBlendMode {
  switch (raw) {
    case 1:
      return 'multiply';
    case 3:
      return 'multiply2';
    default:
      return 'none';
  }
}

/**
 * Native TypeScript/Three.js port of DuMalEngine's C++ AWE::BINMSHFile & Graphics::BINMSHLoader.
 * Parses Remedy's binary .binmsh / .binfbx (versions 19, 20, 21) directly into Three.js meshes.
 */
export class BINMSHLoader {
  parse(buffer: ArrayBuffer | Uint8Array, name = 'binmsh', targetLod = 0): BINMSHParseResult {
    const reader = new BinaryReader(buffer);
    const version = reader.readUint32LE();
    if (version !== 19 && version !== 20 && version !== 21) {
      throw new Error(`Unsupported BINMSH version ${version} (expected 19, 20, or 21)`);
    }

    const vertexBufferSize = reader.readUint32LE();
    const indicesCount = reader.readUint32LE();
    const indicesType = reader.readUint32LE();
    if (indicesType !== 2) {
      throw new Error(`Unsupported BINMSH index width ${indicesType} (expected 2 bytes / uint16)`);
    }

    // flags
    reader.readUint32LE();

    const vertexData = reader.readBytes(vertexBufferSize);
    const indexData = reader.readBytes(indicesCount * indicesType);

    const boneCount = reader.readUint32LE();
    const boneNames: string[] = [];
    for (let i = 0; i < boneCount; i++) {
      const boneNameLength = reader.readUint32LE();
      const boneName = reader.readFixedString(boneNameLength, true);
      boneNames.push(boneName);
      // 12 floats for 4x3 inverse rest transform + 4 floats for bone bounding sphere
      reader.skip(16 * 4);
    }

    const animated = boneCount > 0;

    const sphereX = reader.readFloat32LE();
    const sphereY = reader.readFloat32LE();
    const sphereZ = reader.readFloat32LE();
    const sphereRadius = reader.readFloat32LE();

    const xmin = reader.readFloat32LE();
    const ymin = reader.readFloat32LE();
    const zmin = reader.readFloat32LE();
    const xmax = reader.readFloat32LE();
    const ymax = reader.readFloat32LE();
    const zmax = reader.readFloat32LE();

    const globalProperties = animated ? 0x40000000 : 0;
    const lodCount = reader.readUint32LE();

    const materialCount = reader.readUint32LE();
    const materials: BINMSHMaterialInfo[] = [];
    for (let m = 0; m < materialCount; m++) {
      let matName = `material_${m}`;
      if (version >= 20) {
        const nameLen = reader.readUint32LE();
        const parsedName = reader.readFixedString(nameLen, true);
        if (parsedName.length > 0) matName = parsedName;
      }

      const shaderNameLen = reader.readUint32LE();
      const rawShader = reader.readFixedString(shaderNameLen, true).toLowerCase();
      const shader = rawShader.replace(/\.rfx$/i, '');

      const properties = (reader.readUint32LE() | globalProperties) >>> 0;
      const blendMode = mapBlendMode(reader.readUint32LE());
      const cullMode = mapCullMode(reader.readUint32LE());
      // materialFlags
      reader.readUint32LE();

      const numUniforms = reader.readUint32LE();
      const uniforms: BINMSHUniform[] = [];
      for (let u = 0; u < numUniforms; u++) {
        const uNameLen = reader.readUint32LE();
        const uName = reader.readFixedString(uNameLen, true);
        const dataType = reader.readUint32LE();

        let value: number | number[] | string;
        switch (dataType) {
          case 0:
            value = reader.readFloat32LE();
            break;
          case 1:
            value = [reader.readFloat32LE(), reader.readFloat32LE()];
            break;
          case 2:
            value = [reader.readFloat32LE(), reader.readFloat32LE(), reader.readFloat32LE()];
            break;
          case 3:
            value = [
              reader.readFloat32LE(),
              reader.readFloat32LE(),
              reader.readFloat32LE(),
              reader.readFloat32LE(),
            ];
            break;
          case 7: {
            const strLen = reader.readUint32LE();
            value = reader.readFixedString(strLen, true).replace(/\\/g, '/').toLowerCase();
            break;
          }
          default:
            throw new Error(`Unknown BINMSH uniform data type ${dataType}`);
        }
        uniforms.push({ name: uName, value });
      }

      materials.push({
        name: matName,
        shader,
        properties,
        cullMode,
        blendMode,
        uniforms,
      });
    }

    const meshCount = reader.readUint32LE();
    const subMeshes: BINMSHSubMesh[] = [];

    for (let i = 0; i < meshCount; i++) {
      const lod = reader.readUint32LE();
      const vertexCount = reader.readUint32LE();
      const meshIndicesCount = reader.readUint32LE() * 3;
      const vertexOffset = reader.readUint32LE();
      const indicesOffset = reader.readUint32LE() * indicesType;
      reader.skip(4); // unknown
      if (version >= 21) {
        reader.skip(16);
      }

      const attrCount = reader.readUint8();
      const attributes: BINMSHAttribute[] = [];
      for (let a = 0; a < attrCount; a++) {
        reader.skip(1);
        const usageByte = reader.readUint8();
        const typeByte = reader.readUint8();

        let usage: BINMSHAttributeUsage;
        switch (usageByte) {
          case 0x02:
            usage = 'position';
            break;
          case 0x04:
            usage = typeByte === 3 ? 'tangent' : 'color';
            break;
          case 0x05:
            usage = typeByte === 5 ? 'boneIndex' : 'boneWeight';
            break;
          case 0x07:
            usage = 'texCoord';
            break;
          case 0x08:
            usage = 'normal';
            break;
          default:
            throw new Error(`Unknown BINMSH vertex attribute usage 0x${usageByte.toString(16)}`);
        }

        let type: BINMSHAttributeType;
        switch (typeByte) {
          case 0:
            type = 'float3';
            break;
          case 1:
            type = 'short4f';
            break;
          case 2:
            type = 'short2f';
            break;
          case 3:
          case 4:
          case 6:
            type = 'byte4f';
            break;
          case 5:
            type = 'byte4i';
            break;
          default:
            throw new Error(`Unknown BINMSH vertex attribute type ${typeByte}`);
        }

        attributes.push({ usage, type });
      }

      const boneMapCount = reader.readUint32LE();
      const boneMap: string[] = [];
      for (let b = 0; b < boneMapCount; b++) {
        const boneIdx = reader.readUint8();
        boneMap.push(boneNames[boneIdx] ?? `bone_${boneIdx}`);
      }

      const material = materials[i] ?? materials[0] ?? {
        name: `material_${i}`,
        shader: 'standardmaterial',
        properties: 0,
        cullMode: 'back' as BINMSHCullMode,
        blendMode: 'none' as BINMSHBlendMode,
        uniforms: [],
      };

      subMeshes.push({
        lod,
        vertexOffset,
        vertexCount,
        indicesOffset,
        indicesCount: meshIndicesCount,
        attributes,
        material,
        boneMap,
      });
    }

    const group = new THREE.Group();
    group.name = name;

    const vView = new DataView(vertexData.buffer, vertexData.byteOffset, vertexData.byteLength);
    const iView = new DataView(indexData.buffer, indexData.byteOffset, indexData.byteLength);

    subMeshes.forEach((part, partIndex) => {
      if (targetLod >= 0 && part.lod !== targetLod) return;

      const geometry = this.buildSubMeshGeometry(part, vView, iView, vertexData);
      if (!geometry) return;

      const material = this.buildSubMeshMaterial(part.material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = part.material.name || `${name}_part_${partIndex}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.binmsh = {
        lod: part.lod,
        shader: part.material.shader,
        uniforms: part.material.uniforms,
        boneCount: part.boneMap.length,
      };
      group.add(mesh);
    });

    const metadata: BINMSHMetadata = {
      version,
      boneCount,
      lodCount,
      subMeshCount: subMeshes.length,
      boundingSphere: { center: [sphereX, sphereY, sphereZ], radius: sphereRadius },
      boundingBox: { min: [xmin, ymin, zmin], max: [xmax, ymax, zmax] },
      materials,
      subMeshes,
    };

    group.userData.binmshMetadata = metadata;
    return { group, metadata };
  }

  private buildSubMeshGeometry(
    part: BINMSHSubMesh,
    vView: DataView,
    iView: DataView,
    vBytes: Uint8Array
  ): THREE.BufferGeometry | null {
    let stride = 0;
    const offsets: number[] = [];
    for (const attr of part.attributes) {
      offsets.push(stride);
      stride += attributeByteSize(attr.type);
    }
    if (stride === 0 || part.vertexCount === 0) return null;

    const posIdx = part.attributes.findIndex((a) => a.usage === 'position');
    if (posIdx === -1) return null;
    const normIdx = part.attributes.findIndex((a) => a.usage === 'normal');
    const uvIdx = part.attributes.findIndex((a) => a.usage === 'texCoord');
    const colorIdx = part.attributes.findIndex((a) => a.usage === 'color');

    const positions = new Float32Array(part.vertexCount * 3);
    const normals = normIdx !== -1 ? new Float32Array(part.vertexCount * 3) : null;
    const uvs = uvIdx !== -1 ? new Float32Array(part.vertexCount * 2) : null;
    const colors = colorIdx !== -1 ? new Float32Array(part.vertexCount * 3) : null;

    for (let v = 0; v < part.vertexCount; v++) {
      const base = part.vertexOffset + v * stride;
      if (base + stride > vView.byteLength) break;

      // Position
      const pOff = base + offsets[posIdx];
      const pType = part.attributes[posIdx].type;
      if (pType === 'float3') {
        positions[v * 3] = vView.getFloat32(pOff, true);
        positions[v * 3 + 1] = vView.getFloat32(pOff + 4, true);
        positions[v * 3 + 2] = vView.getFloat32(pOff + 8, true);
      } else if (pType === 'short4f') {
        positions[v * 3] = vView.getInt16(pOff, true) / 32767;
        positions[v * 3 + 1] = vView.getInt16(pOff + 2, true) / 32767;
        positions[v * 3 + 2] = vView.getInt16(pOff + 4, true) / 32767;
      }

      // Normal
      if (normals && normIdx !== -1) {
        const nOff = base + offsets[normIdx];
        const nType = part.attributes[normIdx].type;
        let nx = 0;
        let ny = 1;
        let nz = 0;
        if (nType === 'short4f') {
          nx = vView.getInt16(nOff, true) / 32767;
          ny = vView.getInt16(nOff + 2, true) / 32767;
          nz = vView.getInt16(nOff + 4, true) / 32767;
        } else if (nType === 'byte4f') {
          nx = (vBytes[nOff] / 255) * 2 - 1;
          ny = (vBytes[nOff + 1] / 255) * 2 - 1;
          nz = (vBytes[nOff + 2] / 255) * 2 - 1;
        } else if (nType === 'float3') {
          nx = vView.getFloat32(nOff, true);
          ny = vView.getFloat32(nOff + 4, true);
          nz = vView.getFloat32(nOff + 8, true);
        }
        const len = Math.hypot(nx, ny, nz);
        if (len > 1e-5) {
          normals[v * 3] = nx / len;
          normals[v * 3 + 1] = ny / len;
          normals[v * 3 + 2] = nz / len;
        } else {
          normals[v * 3 + 1] = 1;
        }
      }

      // TexCoord0 (scaled by 1/4096 as in standardmaterial-material.vert.glsl)
      if (uvs && uvIdx !== -1) {
        const uOff = base + offsets[uvIdx];
        const uType = part.attributes[uvIdx].type;
        if (uType === 'short2f' || uType === 'short4f') {
          uvs[v * 2] = vView.getInt16(uOff, true) / 4096;
          uvs[v * 2 + 1] = vView.getInt16(uOff + 2, true) / 4096;
        } else if (uType === 'float3') {
          uvs[v * 2] = vView.getFloat32(uOff, true);
          uvs[v * 2 + 1] = vView.getFloat32(uOff + 4, true);
        }
      }

      // Vertex colors
      if (colors && colorIdx !== -1) {
        const cOff = base + offsets[colorIdx];
        colors[v * 3] = vBytes[cOff] / 255;
        colors[v * 3 + 1] = vBytes[cOff + 1] / 255;
        colors[v * 3 + 2] = vBytes[cOff + 2] / 255;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    }
    if (uvs) {
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    }
    if (colors) {
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    if (part.indicesCount > 0) {
      const available = Math.min(
        part.indicesCount,
        Math.floor((iView.byteLength - part.indicesOffset) / 2)
      );
      if (available > 0) {
        const indices = new Uint16Array(available);
        for (let i = 0; i < available; i++) {
          indices[i] = iView.getUint16(part.indicesOffset + i * 2, true);
        }
        geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      }
    }

    if (!normals) {
      geometry.computeVertexNormals();
    }
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }

  private buildSubMeshMaterial(info: BINMSHMaterialInfo): THREE.MeshStandardMaterial {
    let side: THREE.Side = THREE.FrontSide;
    if (info.cullMode === 'none') side = THREE.DoubleSide;
    else if (info.cullMode === 'front') side = THREE.BackSide;

    const color = new THREE.Color(0xcbd5e1);
    const colorUniform = info.uniforms.find(
      (u) =>
        (u.name.toLowerCase().includes('color') || u.name.toLowerCase().includes('diffuse')) &&
        Array.isArray(u.value) &&
        u.value.length >= 3
    );
    if (colorUniform && Array.isArray(colorUniform.value)) {
      color.setRGB(
        THREE.MathUtils.clamp(colorUniform.value[0], 0, 1),
        THREE.MathUtils.clamp(colorUniform.value[1], 0, 1),
        THREE.MathUtils.clamp(colorUniform.value[2], 0, 1)
      );
    }

    return new THREE.MeshStandardMaterial({
      name: info.name,
      color,
      roughness: 0.68,
      metalness: 0.12,
      side,
      transparent: info.blendMode !== 'none',
    });
  }
}
