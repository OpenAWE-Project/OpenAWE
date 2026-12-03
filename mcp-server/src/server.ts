import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATMOSPHERE_PRESETS, DuMalSceneStore, inspectBinaryAsset, type SceneSnapshot } from './state.js';
import type { StudioBridgeServer } from './bridge.js';
import type { ColabH100Client } from './colabClient.js';

export interface CreateServerDeps {
  store: DuMalSceneStore;
  bridge: StudioBridgeServer;
  colab: ColabH100Client;
}

const vec3Tuple = z.tuple([z.number(), z.number(), z.number()]);

/**
 * Creates and wires the DuMalEngine Model Context Protocol (MCP) server.
 * Agents can query/mutate the live Three.js scene, inspect Remedy binary assets,
 * and trigger NVIDIA H100 renders on Google Colab (receiving rendered images directly).
 */
export function createDuMalMcpServer({ store, bridge, colab }: CreateServerDeps): McpServer {
  const server = new McpServer({
    name: 'dumalengine-mcp',
    version: '0.1.0',
  });

  async function syncAndGetSnapshot(): Promise<{ snapshot: SceneSnapshot; studioConnected: boolean; stats?: unknown }> {
    if (bridge.isStudioConnected()) {
      const live = (await bridge.sendCommand('get_scene_state')) as {
        snapshot: SceneSnapshot;
        stats?: unknown;
      };
      store.replaceSnapshot(live.snapshot);
      return { snapshot: live.snapshot, studioConnected: true, stats: live.stats };
    }
    return { snapshot: store.getSnapshot(), studioConnected: false };
  }

  // 1. Get live scene state
  server.tool(
    'dumal_get_scene_state',
    'Get the current DuMalEngine 3D scene state (camera, atmosphere, flashlight, ECS entities, lights, and live Studio/Colab connection status).',
    {},
    async () => {
      const { snapshot, studioConnected, stats } = await syncAndGetSnapshot();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                studioConnected,
                colabConfigured: colab.isConfigured(),
                colab: colab.getConfig(),
                stats,
                snapshot,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  // 2. Spawn 3D entity or light
  server.tool(
    'dumal_spawn_entity',
    'Spawn a new 3D entity (box, sphere, cylinder, cone, plane, point_light, spot_light, or gltf_url) inside DuMalEngine.',
    {
      name: z.string().describe('Human-readable entity name'),
      kind: z.enum(['box', 'sphere', 'cylinder', 'cone', 'plane', 'point_light', 'spot_light', 'gltf_url']),
      position: vec3Tuple.optional().describe('[x, y, z] world coordinates'),
      rotation: vec3Tuple.optional().describe('[rx, ry, rz] Euler radians'),
      scale: vec3Tuple.optional().describe('[sx, sy, sz] scale'),
      color: z.string().optional().describe('Hex color like #ffaa44'),
      emissive: z.string().optional().describe('Emissive hex color'),
      emissiveIntensity: z.number().optional(),
      roughness: z.number().min(0).max(1).optional(),
      metalness: z.number().min(0).max(1).optional(),
      intensity: z.number().optional().describe('Light intensity for point_light / spot_light'),
      distance: z.number().optional().describe('Light falloff distance'),
      animation: z.enum(['spin', 'float']).optional().describe('Optional continuous behavior'),
      url: z.string().url().optional().describe('Required when kind is gltf_url'),
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('spawn_entity', params);
      }
      const stored = store.spawnEntity(params);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'spawned',
              studioSynced: bridge.isStudioConnected(),
              entity: liveResult ?? stored,
            }),
          },
        ],
      };
    }
  );

  // 3. Update entity
  server.tool(
    'dumal_update_entity',
    'Update transform, color, or visibility of an existing DuMalEngine entity by entityId or name.',
    {
      entityId: z.string().optional(),
      name: z.string().optional(),
      position: vec3Tuple.optional(),
      rotation: vec3Tuple.optional(),
      scale: vec3Tuple.optional(),
      color: z.string().optional(),
      visible: z.boolean().optional(),
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('update_entity', params);
      }
      const updated = store.updateEntity(params);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              status: updated || liveResult ? 'updated' : 'not_found',
              studioSynced: bridge.isStudioConnected(),
              entity: liveResult ?? updated,
            }),
          },
        ],
      };
    }
  );

  // 4. Remove entity
  server.tool(
    'dumal_remove_entity',
    'Remove an entity from the DuMalEngine ECS world by entityId or name.',
    {
      entityId: z.string().optional(),
      name: z.string().optional(),
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('remove_entity', params);
      }
      const removed = store.removeEntity(params.entityId, params.name);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              removed: Boolean(removed || liveResult),
              studioSynced: bridge.isStudioConnected(),
            }),
          },
        ],
      };
    }
  );

  // 5. Atmosphere & Ambiance
  server.tool(
    'dumal_set_atmosphere',
    'Apply an atmospheric preset (bright_falls_dusk, cauldron_lake_night, american_nightmare_desert, overcast_mist, noon_clear) or customize sun, fog, clouds, and exposure.',
    {
      preset: z
        .enum(['bright_falls_dusk', 'cauldron_lake_night', 'american_nightmare_desert', 'overcast_mist', 'noon_clear'])
        .optional(),
      sunElevation: z.number().min(-20).max(80).optional(),
      sunAzimuth: z.number().min(0).max(360).optional(),
      fogDensity: z.number().min(0).max(0.1).optional(),
      fogColor: z.string().optional(),
      cloudiness: z.number().min(0).max(1).optional(),
      starIntensity: z.number().min(0).max(1).optional(),
      exposure: z.number().min(0.2).max(3).optional(),
    },
    async (params) => {
      const updated = store.setAtmosphere(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_atmosphere', params);
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ studioSynced: bridge.isStudioConnected(), atmosphere: updated }, null, 2),
          },
        ],
      };
    }
  );

  // 6. Camera control
  server.tool(
    'dumal_set_camera',
    'Position the DuMalEngine camera, set its look target/FOV, switch Orbit vs Free-Fly mode, or focus on a named entity.',
    {
      position: vec3Tuple.optional(),
      target: vec3Tuple.optional(),
      fov: z.number().min(20).max(120).optional(),
      mode: z.enum(['orbit', 'free']).optional(),
      focusEntityName: z.string().optional(),
    },
    async (params) => {
      const cam = store.setCamera(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_camera', params);
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ studioSynced: bridge.isStudioConnected(), camera: cam }, null, 2),
          },
        ],
      };
    }
  );

  // 7. Flashlight
  server.tool(
    'dumal_set_flashlight',
    'Toggle the Alan Wake-inspired handheld flashlight or its high-intensity Boost beam.',
    {
      enabled: z.boolean().optional(),
      boosted: z.boolean().optional(),
    },
    async (params) => {
      const fl = store.setFlashlight(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_flashlight', params);
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ studioSynced: bridge.isStudioConnected(), flashlight: fl }) }],
      };
    }
  );

  // 8. Render & debug mode
  server.tool(
    'dumal_set_render_mode',
    'Change Studio shading debug mode (lit, wireframe, normals), toggle grid/bounding boxes, or reset the Bright Falls demo world.',
    {
      debugMode: z.enum(['lit', 'wireframe', 'normals']).optional(),
      grid: z.boolean().optional(),
      bounds: z.boolean().optional(),
      resetDemo: z.boolean().optional(),
    },
    async (params) => {
      if (params.resetDemo) store.resetDemo();
      let live: unknown = null;
      if (bridge.isStudioConnected()) {
        live = await bridge.sendCommand('set_render_mode', params);
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ studioSynced: bridge.isStudioConnected(), state: live ?? params }) }],
      };
    }
  );

  // 9. Inspect Remedy binary assets (.binmsh, .binfbx, .tex)
  server.tool(
    'dumal_inspect_asset',
    'Inspect local Remedy engine binary assets (.binmsh, .binfbx, .tex) on disk and return header/format metadata.',
    {
      filePath: z.string().describe('Absolute or relative path to the asset file'),
    },
    async ({ filePath }) => {
      const info = inspectBinaryAsset(filePath);
      return {
        content: [{ type: 'text', text: JSON.stringify(info, null, 2) }],
      };
    }
  );

  // 10. Configure Colab H100 endpoint
  server.tool(
    'dumal_colab_configure',
    'Configure the Google Colab NVIDIA H100 remote GPU renderer URL and Bearer token for rendering.',
    {
      baseUrl: z.string().url().describe('Public tunnel URL printed by DuMalEngine_Colab_H100.ipynb'),
      token: z.string().optional().describe('Optional Bearer auth token'),
    },
    async ({ baseUrl, token }) => {
      const cfg = colab.configure(baseUrl, token ?? '');
      return {
        content: [{ type: 'text', text: JSON.stringify({ status: 'configured', colab: cfg }) }],
      };
    }
  );

  // 11. Check Colab H100 GPU health
  server.tool(
    'dumal_colab_health',
    'Check the connected Google Colab NVIDIA H100 GPU server status, GPU model, VRAM, and available backends.',
    {},
    async () => {
      const health = await colab.health();
      return {
        content: [{ type: 'text', text: JSON.stringify(health, null, 2) }],
      };
    }
  );

  // 12. Render current scene on Google Colab H100 & return image directly to agent
  server.tool(
    'dumal_colab_render',
    'Render the current DuMalEngine 3D scene on Google Colab NVIDIA H100 GPU and return the rendered image directly to the agent.',
    {
      width: z.number().int().min(64).max(3840).optional().default(1024),
      height: z.number().int().min(64).max(2160).optional().default(576),
      samples: z.number().int().min(1).max(256).optional().default(8),
      backend: z.enum(['auto', 'cuda_pathtracer', 'blender_cycles']).optional().default('auto'),
      format: z.enum(['png', 'jpeg']).optional().default('png'),
      outputPath: z.string().optional().describe('Optional local file path to also save the rendered image'),
    },
    async (params) => {
      const { snapshot } = await syncAndGetSnapshot();
      const result = await colab.render(snapshot, params);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                status: 'rendered',
                device: result.device,
                backend: result.backend,
                resolution: `${result.width}x${result.height}`,
                samples: result.samples,
                renderTimeMs: result.renderTimeMs,
                savedPath: result.savedPath ?? null,
              },
              null,
              2
            ),
          },
          {
            type: 'image',
            data: result.imageBase64,
            mimeType: result.mimeType,
          },
        ],
      };
    }
  );

  // MCP Resources
  server.resource('scene-state', 'dumal://scene/state', async (uri) => {
    const { snapshot } = await syncAndGetSnapshot();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(snapshot, null, 2),
        },
      ],
    };
  });

  server.resource('atmosphere-presets', 'dumal://atmosphere/presets', async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(ATMOSPHERE_PRESETS, null, 2),
      },
    ],
  }));

  server.resource('colab-status', 'dumal://colab/status', async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            configured: colab.isConfigured(),
            config: colab.getConfig(),
            studioConnected: bridge.isStudioConnected(),
          },
          null,
          2
        ),
      },
    ],
  }));

  // MCP Prompt for AI Art Direction
  server.prompt(
    'direct_scene',
    'Act as a 3D Art Director controlling DuMalEngine in Three.js and rendering on Google Colab H100.',
    {
      mood: z.string().describe('Target scene mood, e.g. "stormy Cauldron Lake night with glowing lighthouse"'),
    },
    async ({ mood }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are directing a 3D scene in DuMalEngine. Target mood: "${mood}".
1. Call dumal_get_scene_state to inspect the existing entities and camera.
2. Adjust the ambiance with dumal_set_atmosphere and position lighting/props using dumal_spawn_entity.
3. Frame a dramatic composition with dumal_set_camera and dumal_set_flashlight.
4. If Colab H100 is configured, call dumal_colab_render to produce a high-sample GPU render and inspect the result.`,
          },
        },
      ],
    })
  );

  return server;
}
