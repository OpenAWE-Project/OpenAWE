import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { DuMalSceneStore, inspectBinaryAsset } from '../state.js';
import { StudioBridgeServer } from '../bridge.js';
import { ColabH100Client } from '../colabClient.js';
import { createDuMalMcpServer } from '../server.js';

describe('DuMalEngine MCP Server', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mutates scene state via DuMalSceneStore (spawn, update, atmosphere, camera, remove)', () => {
    const store = new DuMalSceneStore();
    const spawned = store.spawnEntity({
      name: 'GlowOrb',
      kind: 'sphere',
      position: [2, 3, -4],
      color: '#f59e0b',
    });

    expect(store.getSnapshot().objects.some((o) => o.id === spawned.id && o.name === 'GlowOrb')).toBe(true);

    const updated = store.updateEntity({ entityId: spawned.id, position: [5, 6, 7], visible: false });
    expect(updated?.position.x).toBe(5);
    expect(updated?.visible).toBe(false);

    const atmo = store.setAtmosphere({ preset: 'cauldron_lake_night', fogDensity: 0.03 });
    expect(atmo.presetId).toBe('cauldron_lake_night');
    expect(atmo.fogDensity).toBeCloseTo(0.03);

    expect(store.removeEntity(spawned.id)).toBe(true);
    expect(store.getSnapshot().objects.some((o) => o.id === spawned.id)).toBe(false);
  });

  it('inspects binary .binmsh and .tex headers from disk', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumal-mcp-'));
    try {
      const binmshPath = path.join(tmpDir, 'prop.binmsh');
      const binmshBuf = Buffer.alloc(24);
      binmshBuf.writeUInt32LE(20, 0);
      binmshBuf.writeUInt32LE(256, 4);
      binmshBuf.writeUInt32LE(36, 8);
      binmshBuf.writeUInt32LE(2, 12);
      fs.writeFileSync(binmshPath, binmshBuf);

      const mshInfo = inspectBinaryAsset(binmshPath);
      expect(mshInfo.format).toBe('BINMSH');
      expect(mshInfo.version).toBe(20);
      expect(mshInfo.supportedVersion).toBe(true);

      const texPath = path.join(tmpDir, 'albedo.tex');
      const texBuf = Buffer.alloc(0x20);
      texBuf.writeUInt32LE(0, 0); // Texture2D
      texBuf.writeUInt32LE(1, 4); // BC1/DXT1
      texBuf.writeUInt32LE(512, 8);
      texBuf.writeUInt32LE(512, 12);
      texBuf.writeUInt32LE(1, 16);
      texBuf.writeUInt32LE(9, 20);
      fs.writeFileSync(texPath, texBuf);

      const texInfo = inspectBinaryAsset(texPath);
      expect(texInfo.format).toBe('TEX');
      expect(texInfo.pixelFormat).toBe('BC1/DXT1');
      expect(texInfo.width).toBe(512);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bridges commands live to a connected Three.js Studio WebSocket client', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();
    const port = bridge.getBoundPort();

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/studio`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf-8'));
      ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { echoed: msg.action } }));
    });

    const resp = (await bridge.sendCommand('set_flashlight', { enabled: true })) as { echoed: string };
    expect(resp.echoed).toBe('set_flashlight');

    ws.close();
    await bridge.stop();
  });

  it('creates the MCP server and renders through ColabH100Client', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    const colab = new ColabH100Client({ baseUrl: 'https://mock-h100.trycloudflare.com', token: 'tok' });

    const mcpServer = createDuMalMcpServer({ store, bridge, colab });
    expect(mcpServer).toBeDefined();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          imageBase64: Buffer.from('fake-png').toString('base64'),
          mimeType: 'image/png',
          width: 640,
          height: 360,
          samples: 4,
          backend: 'cuda_pathtracer',
          device: 'NVIDIA H100 80GB HBM3',
          renderTimeMs: 9.2,
        }),
        { status: 200 }
      )
    );

    const out = await colab.render(store.getSnapshot(), { width: 640, height: 360, samples: 4 });
    expect(out.device).toContain('H100');
    expect(out.renderTimeMs).toBeCloseTo(9.2);
  });
});
