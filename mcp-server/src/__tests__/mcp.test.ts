import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DuMalSceneStore, inspectBinaryAsset } from '../state.js';
import { StudioBridgeServer } from '../bridge.js';
import { ColabH100Client, validateColabUrl } from '../colabClient.js';
import { createDuMalMcpServer } from '../server.js';

function closedCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

function opened(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
}

function studioUrl(bridge: StudioBridgeServer, withToken = true): string {
  return `ws://127.0.0.1:${bridge.getBoundPort()}/ws/studio${withToken ? `?token=${bridge.getBridgeToken()}` : ''}`;
}

function echoCommands(ws: WebSocket): void {
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf-8'));
    ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { echoed: msg.action } }));
  });
}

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
    // Assets must live under DUMAL_ASSET_ROOT (defaults to process.cwd()), so fixtures go there.
    const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'dumal-mcp-assets-'));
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
      expect(texInfo.fileSizeBytes).toBe(0x20);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects asset reads that escape the allowlisted root, are not regular files, or exceed 32 MB', () => {
    expect(() => inspectBinaryAsset('/etc/hosts')).toThrow(/allowlisted root/);
    expect(() => inspectBinaryAsset('/dev/zero')).toThrow(/allowlisted root/);
    expect(() => inspectBinaryAsset(path.join(process.cwd(), '..', 'outside.binmsh'))).toThrow(/allowlisted root/);
    expect(() => inspectBinaryAsset('src')).toThrow(/Not a regular file/);
    expect(inspectBinaryAsset('package.json')).toMatchObject({ format: 'JSON' });

    const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'dumal-mcp-assets-'));
    try {
      const hugePath = path.join(tmpDir, 'huge.tex');
      fs.writeFileSync(hugePath, '');
      fs.truncateSync(hugePath, 32 * 1024 * 1024 + 1);
      expect(() => inspectBinaryAsset(hugePath)).toThrow(/too large/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bridges commands live to a connected Three.js Studio WebSocket client', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();

    const ws = new WebSocket(studioUrl(bridge));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    await vi.waitFor(() => expect(bridge.isStudioConnected()).toBe(true));

    echoCommands(ws);

    const resp = (await bridge.sendCommand('set_flashlight', { enabled: true })) as { echoed: string };
    expect(resp.echoed).toBe('set_flashlight');

    ws.close();
    await bridge.stop();
  });

  it('closes Studio connections that do not present the bridge token (4401)', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();

    const ws = new WebSocket(studioUrl(bridge, false));
    await opened(ws);
    const closed = closedCode(ws);
    ws.send(JSON.stringify({ type: 'state_sync', snapshot: store.getSnapshot() }));
    expect(await closed).toBe(4401);
    expect(bridge.isStudioConnected()).toBe(false);
    await expect(bridge.sendCommand('get_scene_state')).rejects.toThrow('Studio is not connected');

    const wrong = new WebSocket(`${studioUrl(bridge, false)}?token=wrong`);
    await opened(wrong);
    const wrongClosed = closedCode(wrong);
    wrong.send(JSON.stringify({ type: 'auth', token: 'nope' }));
    expect(await wrongClosed).toBe(4401);

    const auth = new WebSocket(studioUrl(bridge, false));
    await opened(auth);
    echoCommands(auth);
    auth.send(JSON.stringify({ type: 'auth', token: bridge.getBridgeToken() }));
    await vi.waitFor(() => expect(bridge.isStudioConnected()).toBe(true));
    expect(await bridge.sendCommand('get_scene_state')).toEqual({ echoed: 'get_scene_state' });
    auth.close();
    await bridge.stop();
  });

  it('closes silent unauthenticated Studio connections after the 5s auth window', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();

    const ws = new WebSocket(studioUrl(bridge, false));
    await opened(ws);
    expect(await closedCode(ws)).toBe(4401);
    expect(bridge.isStudioConnected()).toBe(false);
    await bridge.stop();
  }, 8_000);

  it('closes Studio connections from origins outside the allowlist (4403)', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();

    const evil = new WebSocket(studioUrl(bridge), { origin: 'https://evil.example' });
    expect(await closedCode(evil)).toBe(4403);
    expect(bridge.isStudioConnected()).toBe(false);

    const local = new WebSocket(studioUrl(bridge), { origin: 'http://localhost:5173' });
    await opened(local);
    await vi.waitFor(() => expect(bridge.isStudioConnected()).toBe(true));

    local.close();
    await bridge.stop();
  });

  it('rejects pending Studio commands when the Studio disconnects', async () => {
    const store = new DuMalSceneStore();
    const bridge = new StudioBridgeServer(store, 0);
    await bridge.start();

    const ws = new WebSocket(studioUrl(bridge));
    await opened(ws);
    await vi.waitFor(() => expect(bridge.isStudioConnected()).toBe(true));

    const pending = bridge.sendCommand('get_scene_state', {}, 10_000);
    ws.close();
    await expect(pending).rejects.toThrow(/disconnected/i);
    await bridge.stop();
  });

  it('rejects Colab URLs that are not public https endpoints', async () => {
    const colab = new ColabH100Client();
    for (const bad of [
      'not a url',
      'ftp://example.com',
      'http://example.com',
      'https://localhost',
      'https://LOCALHOST.',
      'https://127.0.0.1',
      'https://127.1',
      'https://2130706433',
      'https://10.0.0.5',
      'https://172.16.0.1',
      'https://172.31.255.255',
      'https://192.168.1.1',
      'https://169.254.169.254',
      'https://0.0.0.0',
      'https://[::]',
      'https://[::1]',
      'https://[fc00::1]',
      'https://[fd12::1]',
      'https://[fe80::1]',
      'https://[::ffff:127.0.0.1]',
    ]) {
      expect(() => colab.configure(bad), bad).toThrow();
    }
    expect(validateColabUrl('https://172.32.0.1/')).toBe('https://172.32.0.1');
    expect(colab.configure('https://abc.trycloudflare.com/').baseUrl).toBe('https://abc.trycloudflare.com');

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(new ColabH100Client({ baseUrl: 'http://127.0.0.1:8765' }).health()).rejects.toThrow();
    await expect(
      new ColabH100Client({ baseUrl: 'https://10.1.2.3' }).render(new DuMalSceneStore().getSnapshot())
    ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('saves rendered images only inside DUMAL_OUTPUT_ROOT and truncates remote error bodies', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dumal-out-'));
    vi.resetModules();
    vi.stubEnv('DUMAL_OUTPUT_ROOT', root);
    const { ColabH100Client: FreshColabClient } = await import('../colabClient.js');
    const colab = new FreshColabClient({ baseUrl: 'https://mock-h100.trycloudflare.com', token: 'tok' });
    const snapshot = new DuMalSceneStore().getSnapshot();
    let status = 200;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      status === 200
        ? new Response(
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
        : new Response('x'.repeat(5000), { status: 500 })
    );

    try {
      await expect(colab.render(snapshot, { outputPath: '../escape.png' })).rejects.toThrow(/output root/);
      await expect(colab.render(snapshot, { outputPath: path.join(os.tmpdir(), 'escape.png') })).rejects.toThrow(
        /output root/
      );

      const saved = await colab.render(snapshot, { outputPath: 'renders/frame.png' });
      expect(saved.savedPath).toBe(path.join(root, 'renders', 'frame.png'));
      expect(fs.readFileSync(saved.savedPath!, 'utf8')).toBe('fake-png');

      status = 500;
      await expect(colab.render(snapshot)).rejects.toThrow(/^Colab H100 \/render failed \(500\): x{200}$/);
    } finally {
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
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

type ToolResult = { isError?: boolean; content: Array<Record<string, unknown>> };

async function connectMcp(bridge: StudioBridgeServer) {
  const mcp = createDuMalMcpServer({ store: new DuMalSceneStore(), bridge, colab: new ColabH100Client() });
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** Simulates the Studio side of the bridge: answers every command through `respond`. */
async function scriptedStudio(bridge: StudioBridgeServer, respond: (action: string, params: Record<string, unknown>) => unknown) {
  const ws = new WebSocket(studioUrl(bridge));
  await opened(ws);
  await vi.waitFor(() => expect(bridge.isStudioConnected()).toBe(true));
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString('utf-8'));
    try {
      ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: respond(msg.action, msg.params ?? {}) }));
    } catch (err) {
      ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: false, error: (err as Error).message }));
    }
  });
  return ws;
}

function resultJson(result: ToolResult): Record<string, unknown> {
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text as string) as Record<string, unknown>;
}

describe('DuMalEngine MCP tool layer', () => {
  it('exposes the Studio tools with hints for agent approval decisions', async () => {
    const client = await connectMcp(new StudioBridgeServer(new DuMalSceneStore(), 0));
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool.annotations ?? {}]));

    expect(byName.has('dumal_capture_viewport')).toBe(true);
    expect(byName.has('dumal_set_studio_mode')).toBe(true);
    expect(byName.has('dumal_get_game_state')).toBe(true);
    expect(byName.has('dumal_send_input')).toBe(true);
    expect(byName.has('dumal_step_game')).toBe(true);
    expect(byName.get('dumal_get_scene_state')).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.get('dumal_capture_viewport')).toMatchObject({ readOnlyHint: true });
    expect(byName.get('dumal_remove_entity')).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(byName.get('dumal_send_input')).toMatchObject({ readOnlyHint: false, destructiveHint: false });

    const { prompts } = await client.listPrompts();
    expect(prompts.map((prompt) => prompt.name).sort()).toEqual(['direct_scene', 'test_2d_game']);
  });

  it('tells a disconnected agent exactly how to connect the Studio instead of hanging', async () => {
    const bridge = new StudioBridgeServer(new DuMalSceneStore(), 0);
    const client = await connectMcp(bridge);

    const capture = (await client.callTool({ name: 'dumal_capture_viewport' })) as ToolResult;
    expect(capture.isError).toBe(true);
    expect(capture.content[0].text).toContain(`?bridgeToken=${bridge.getBridgeToken()}`);

    const input = (await client.callTool({ name: 'dumal_send_input', arguments: { action: 'jump' } })) as ToolResult;
    expect(input.isError).toBe(true);

    expect(resultJson((await client.callTool({ name: 'dumal_get_game_state' })) as ToolResult)).toEqual({
      studioConnected: false,
      mode: null,
      game: null,
      actions: [],
    });
  });

  it('captures the Studio viewport as image content', async () => {
    const bridge = new StudioBridgeServer(new DuMalSceneStore(), 0);
    await bridge.start();
    const ws = await scriptedStudio(bridge, (action, params) => {
      if (action !== 'capture_viewport') throw new Error(`unexpected ${action}`);
      expect(params.format).toBe('jpeg');
      return { dataUrl: 'data:image/jpeg;base64,/9j/AAA=', mimeType: 'image/jpeg', width: 1280, height: 720 };
    });
    const client = await connectMcp(bridge);

    const result = (await client.callTool({ name: 'dumal_capture_viewport' })) as ToolResult;
    expect(resultJson(result)).toEqual({
      studioConnected: true,
      mimeType: 'image/jpeg',
      width: 1280,
      height: 720,
      savedPath: null,
    });
    expect(result.content[1]).toEqual({ type: 'image', data: '/9j/AAA=', mimeType: 'image/jpeg' });

    ws.close();
    await bridge.stop();
  });

  it('relays 2D mode, game state, input and stepping to the Studio', async () => {
    const bridge = new StudioBridgeServer(new DuMalSceneStore(), 0);
    await bridge.start();
    const received: Array<{ action: string; params: Record<string, unknown> }> = [];
    const gameState = { mode: '2d', game: { running: true, player: { x: 40, y: 32 } }, actions: ['jump', 'left', 'right'] };
    const ws = await scriptedStudio(bridge, (action, params) => {
      received.push({ action, params });
      if (action === 'send_input' && params.action === 'fly') throw new Error('Unknown input action "fly". Bound actions: jump, left, right');
      return action === 'set_studio_mode' ? gameState : action === 'get_game_state' ? gameState : { ...gameState, stepped: params.frames };
    });
    const client = await connectMcp(bridge);

    expect(resultJson((await client.callTool({ name: 'dumal_set_studio_mode', arguments: { mode: '2d' } })) as ToolResult)).toMatchObject({
      studioConnected: true,
      mode: '2d',
      actions: ['jump', 'left', 'right'],
    });
    expect(received.at(-1)).toEqual({ action: 'set_studio_mode', params: { mode: '2d' } });

    const jump = resultJson(
      (await client.callTool({ name: 'dumal_send_input', arguments: { action: 'jump', frames: 5 } })) as ToolResult
    );
    expect(jump.stepped).toBe(5);
    expect(received.at(-1)).toEqual({ action: 'send_input', params: { action: 'jump', down: true, frames: 5 } });

    await client.callTool({ name: 'dumal_send_input', arguments: { action: 'right', down: false } });
    expect(received.at(-1)?.params).toEqual({ action: 'right', down: false, frames: 0 });

    await client.callTool({ name: 'dumal_step_game', arguments: {} });
    expect(received.at(-1)).toEqual({ action: 'step_game', params: { frames: 60 } });

    const unknown = (await client.callTool({ name: 'dumal_send_input', arguments: { action: 'fly' } })) as ToolResult;
    expect(unknown.isError).toBe(true);
    expect(unknown.content[0].text).toContain('Unknown input action "fly"');

    const before = received.length;
    const tooMany = (await client.callTool({ name: 'dumal_send_input', arguments: { action: 'jump', frames: 5000 } })) as ToolResult;
    expect(tooMany.isError).toBe(true);
    expect(received.length).toBe(before);

    ws.close();
    await bridge.stop();
  });
});
