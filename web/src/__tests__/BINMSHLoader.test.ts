import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { BINMSHLoader } from '../engine/loaders/BINMSHLoader';

function buildSyntheticBinmsh(version = 20): ArrayBuffer {
  const chunks: number[] = [];
  const pushU8 = (v: number) => chunks.push(v & 0xff);
  const pushU16 = (v: number) => {
    chunks.push(v & 0xff, (v >> 8) & 0xff);
  };
  const pushI16 = (v: number) => pushU16(v < 0 ? v + 0x10000 : v);
  const pushU32 = (v: number) => {
    chunks.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  };
  const pushF32 = (v: number) => {
    const b = new ArrayBuffer(4);
    new DataView(b).setFloat32(0, v, true);
    new Uint8Array(b).forEach((x) => chunks.push(x));
  };
  const pushString = (s: string) => {
    const encoded = new TextEncoder().encode(s);
    pushU32(encoded.length);
    encoded.forEach((b) => chunks.push(b));
  };

  // Build vertex buffer: 3 vertices, each has Float3 position (12B) + Short2F UV (4B) = 16B
  const vChunks: number[] = [];
  const pushVertex = (x: number, y: number, z: number, u: number, v: number) => {
    const b = new ArrayBuffer(16);
    const dv = new DataView(b);
    dv.setFloat32(0, x, true);
    dv.setFloat32(4, y, true);
    dv.setFloat32(8, z, true);
    dv.setInt16(12, Math.round(u * 4096), true);
    dv.setInt16(14, Math.round(v * 4096), true);
    new Uint8Array(b).forEach((byte) => vChunks.push(byte));
  };
  pushVertex(0, 0, 0, 0, 0);
  pushVertex(1, 0, 0, 1, 0);
  pushVertex(0, 1, 0, 0, 1);

  // Header
  pushU32(version);
  pushU32(vChunks.length); // vertexBufferSize
  pushU32(3); // indicesCount
  pushU32(2); // indicesType (uint16)
  pushU32(0); // flags

  // Vertex data
  vChunks.forEach(pushU8);

  // Index data (1 triangle: 0, 1, 2)
  pushU16(0);
  pushU16(1);
  pushU16(2);

  // Bone count = 0
  pushU32(0);

  // Bounding sphere
  pushF32(0.5);
  pushF32(0.5);
  pushF32(0);
  pushF32(1.0);

  // Bounding box
  pushF32(0);
  pushF32(0);
  pushF32(0);
  pushF32(1);
  pushF32(1);
  pushF32(0);

  // LOD count = 1, material count = 1
  pushU32(1);
  pushU32(1);

  if (version >= 20) {
    pushString('pine_bark');
  }
  pushString('standardmaterial.rfx');
  pushU32(0); // properties
  pushU32(0); // blendMode
  pushU32(0); // cullMode = none (DoubleSide)
  pushU32(0); // materialFlags
  pushU32(1); // numUniforms
  pushString('g_vDiffuseColor');
  pushU32(2); // vec3
  pushF32(0.8);
  pushF32(0.4);
  pushF32(0.2);

  // Mesh count = 1
  pushU32(1);
  pushU32(0); // lod
  pushU32(3); // vertexCount
  pushU32(1); // faceCount (3 indices)
  pushU32(0); // vertexOffset
  pushU32(0); // indicesOffset
  pushU32(0); // unknown
  if (version >= 21) {
    for (let i = 0; i < 16; i++) pushU8(0);
  }

  // 2 attributes: position (0x02, type 0 = float3) + texCoord (0x07, type 2 = short2f)
  pushU8(2);
  pushU8(0);
  pushU8(0x02);
  pushU8(0);
  pushU8(0);
  pushU8(0x07);
  pushU8(2);

  // boneMapCount = 0
  pushU32(0);

  // Suppress unused helper lint
  void pushI16;

  return new Uint8Array(chunks).buffer;
}

describe('BINMSHLoader', () => {
  it('parses a v20 .binmsh buffer into a Three.js Group with geometry, UVs, and material', () => {
    const loader = new BINMSHLoader();
    const { group, metadata } = loader.parse(buildSyntheticBinmsh(20), 'test_tri.binmsh');

    expect(metadata.version).toBe(20);
    expect(metadata.subMeshCount).toBe(1);
    expect(metadata.materials[0].name).toBe('pine_bark');
    expect(metadata.materials[0].shader).toBe('standardmaterial');

    expect(group.children).toHaveLength(1);
    const mesh = group.children[0] as THREE.Mesh;
    const posAttr = mesh.geometry.getAttribute('position');
    const uvAttr = mesh.geometry.getAttribute('uv');
    expect(posAttr.count).toBe(3);
    expect(posAttr.getX(1)).toBeCloseTo(1);
    expect(posAttr.getY(2)).toBeCloseTo(1);
    expect(uvAttr.getX(1)).toBeCloseTo(1);
    expect(uvAttr.getY(2)).toBeCloseTo(1);

    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.color.r).toBeCloseTo(0.8, 2);
  });

  it('supports v21 .binmsh files and rejects unsupported versions', () => {
    const loader = new BINMSHLoader();
    const { metadata } = loader.parse(buildSyntheticBinmsh(21), 'v21.binmsh');
    expect(metadata.version).toBe(21);

    const bad = new Uint32Array([99, 0, 0, 2, 0]).buffer;
    expect(() => loader.parse(bad)).toThrow(/Unsupported BINMSH version/);
  });
});
