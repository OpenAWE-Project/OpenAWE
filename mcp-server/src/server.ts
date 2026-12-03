import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATMOSPHERE_PRESETS, DuMalSceneStore, inspectBinaryAsset, type SceneSnapshot } from './state.js';
import type { StudioBridgeServer } from './bridge.js';
import { ColabH100Client, saveBase64Image } from './colabClient.js';

export interface CreateServerDeps {
  store: DuMalSceneStore;
  bridge: StudioBridgeServer;
  colab: ColabH100Client;
}

export const MCP_SERVER_VERSION = '0.2.0';

interface ViewportCapture {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

const vec3Tuple = z.tuple([z.number(), z.number(), z.number()]);
const framesSchema = z.number().int().min(0).max(600);

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const MUTATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const SETTING = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };

function text(value: unknown): { type: 'text'; text: string } {
  return { type: 'text', text: JSON.stringify(value, null, 2) };
}

function imageFromDataUrl(dataUrl: string): { type: 'image'; data: string; mimeType: string } {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error('Studio returned a capture payload that is not a base64 data URL');
  return { type: 'image', data: match[2], mimeType: match[1] };
}

/**
 * Creates and wires the DuMalEngine Model Context Protocol (MCP) server.
 * Agents can query/mutate the live Three.js scene, see it through viewport captures,
 * drive the 2D sample game, inspect Remedy binary assets, and trigger NVIDIA H100
 * renders on Google Colab (receiving rendered images directly).
 */
export function createDuMalMcpServer({ store, bridge, colab }: CreateServerDeps): McpServer {
  const server = new McpServer({
    name: 'dumalengine-mcp',
    version: MCP_SERVER_VERSION,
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

  /** Tools that act on the live Studio fail fast with the exact step the agent needs to connect it. */
  function requireStudio(): StudioBridgeServer {
    if (!bridge.isStudioConnected()) {
      throw new Error(
        `Studio is not connected to the MCP bridge. Open the Studio page in a browser with the URL parameter "?bridgeToken=${bridge.getBridgeToken()}" (it is remembered by the browser) and it will connect automatically.`
      );
    }
    return bridge;
  }

  // 1. Get live scene state
  server.registerTool(
    'dumal_get_scene_state',
    {
      title: 'Get scene state',
      description:
        'Get the current DuMalEngine 3D scene state (camera, atmosphere, flashlight, ECS entities, lights, and live Studio/Colab connection status).',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      const { snapshot, studioConnected, stats } = await syncAndGetSnapshot();
      return {
        content: [
          text({
            studioConnected,
            colabConfigured: colab.isConfigured(),
            colab: colab.getConfig(),
            stats,
            snapshot,
          }),
        ],
      };
    }
  );

  // 2. Spawn 3D entity or light
  server.registerTool(
    'dumal_spawn_entity',
    {
      title: 'Spawn entity',
      description:
        'Spawn a new 3D entity (box, sphere, cylinder, cone, plane, point_light, spot_light, or gltf_url) inside DuMalEngine.',
      inputSchema: {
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
        url: z.string().url().optional().describe('Required when kind is gltf_url (http or https)'),
      },
      annotations: MUTATES,
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('spawn_entity', params);
      }
      const stored = store.spawnEntity(params);
      return {
        content: [
          text({
            status: 'spawned',
            studioSynced: bridge.isStudioConnected(),
            entity: liveResult ?? stored,
          }),
        ],
      };
    }
  );

  // 3. Update entity
  server.registerTool(
    'dumal_update_entity',
    {
      title: 'Update entity',
      description: 'Update transform, color, or visibility of an existing DuMalEngine entity by entityId or name.',
      inputSchema: {
        entityId: z.string().optional(),
        name: z.string().optional(),
        position: vec3Tuple.optional(),
        rotation: vec3Tuple.optional(),
        scale: vec3Tuple.optional(),
        color: z.string().optional(),
        visible: z.boolean().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('update_entity', params);
      }
      const updated = store.updateEntity(params);
      return {
        content: [
          text({
            status: updated || liveResult ? 'updated' : 'not_found',
            studioSynced: bridge.isStudioConnected(),
            entity: liveResult ?? updated,
          }),
        ],
      };
    }
  );

  // 4. Remove entity
  server.registerTool(
    'dumal_remove_entity',
    {
      title: 'Remove entity',
      description: 'Remove an entity from the DuMalEngine ECS world by entityId or name.',
      inputSchema: {
        entityId: z.string().optional(),
        name: z.string().optional(),
      },
      annotations: DESTRUCTIVE,
    },
    async (params) => {
      let liveResult: unknown = null;
      if (bridge.isStudioConnected()) {
        liveResult = await bridge.sendCommand('remove_entity', params);
      }
      const removed = store.removeEntity(params.entityId, params.name);
      return {
        content: [
          text({
            removed: Boolean(removed),
            liveSync: Boolean(liveResult),
            studioSynced: bridge.isStudioConnected(),
          }),
        ],
      };
    }
  );

  // 5. Atmosphere & Ambiance
  server.registerTool(
    'dumal_set_atmosphere',
    {
      title: 'Set atmosphere',
      description:
        'Apply an atmospheric preset (bright_falls_dusk, cauldron_lake_night, american_nightmare_desert, overcast_mist, noon_clear) or customize sun, fog, clouds, and exposure.',
      inputSchema: {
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
      annotations: SETTING,
    },
    async (params) => {
      const updated = store.setAtmosphere(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_atmosphere', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), atmosphere: updated })],
      };
    }
  );

  // 6. Camera control
  server.registerTool(
    'dumal_set_camera',
    {
      title: 'Set camera',
      description:
        'Position the DuMalEngine camera, set its look target/FOV, switch Orbit vs Free-Fly mode, or focus on a named entity.',
      inputSchema: {
        position: vec3Tuple.optional(),
        target: vec3Tuple.optional(),
        fov: z.number().min(20).max(120).optional(),
        mode: z.enum(['orbit', 'free']).optional(),
        focusEntityName: z.string().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      const cam = store.setCamera(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_camera', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), camera: cam })],
      };
    }
  );

  // 7. Flashlight
  server.registerTool(
    'dumal_set_flashlight',
    {
      title: 'Set flashlight',
      description: 'Toggle the Alan Wake-inspired handheld flashlight or its high-intensity Boost beam.',
      inputSchema: {
        enabled: z.boolean().optional(),
        boosted: z.boolean().optional(),
      },
      annotations: SETTING,
    },
    async (params) => {
      const fl = store.setFlashlight(params);
      if (bridge.isStudioConnected()) {
        await bridge.sendCommand('set_flashlight', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), flashlight: fl })],
      };
    }
  );

  // 8. Render & debug mode
  server.registerTool(
    'dumal_set_render_mode',
    {
      title: 'Set render mode',
      description:
        'Change Studio shading debug mode (lit, wireframe, normals), toggle grid/bounding boxes, or reset the Bright Falls demo world (resetDemo=true replaces the scene).',
      inputSchema: {
        debugMode: z.enum(['lit', 'wireframe', 'normals']).optional(),
        grid: z.boolean().optional(),
        bounds: z.boolean().optional(),
        resetDemo: z.boolean().optional().describe('Destructive: rebuilds the demo world, discarding agent-spawned entities'),
      },
      annotations: DESTRUCTIVE,
    },
    async (params) => {
      if (params.resetDemo) store.resetDemo();
      let live: unknown = null;
      if (bridge.isStudioConnected()) {
        live = await bridge.sendCommand('set_render_mode', params);
      }
      return {
        content: [text({ studioSynced: bridge.isStudioConnected(), state: live ?? params })],
      };
    }
  );

  // 9. Capture what the Studio shows
  server.registerTool(
    'dumal_capture_viewport',
    {
      title: 'Capture Studio viewport',
      description:
        'Capture what the DuMalEngine Studio is showing right now (the 3D scene or the running 2D game) and return it as an image, so you can look at the result of your changes. Works even when the Studio tab is in the background. Requires a connected Studio.',
      inputSchema: {
        format: z.enum(['jpeg', 'png']).optional().default('jpeg').describe('jpeg is smaller; png is lossless'),
        quality: z.number().min(0.3).max(1).optional().describe('JPEG quality (default 0.85)'),
        maxWidth: z.number().int().min(64).max(3840).optional().describe('Longest side in pixels (default 1280)'),
        outputPath: z.string().optional().describe('Optional path inside DUMAL_OUTPUT_ROOT to also save the image to'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
    },
    async ({ format, quality, maxWidth, outputPath }) => {
      const capture = (await requireStudio().sendCommand('capture_viewport', { format, quality, maxWidth })) as ViewportCapture;
      const image = imageFromDataUrl(capture.dataUrl);
      const savedPath = outputPath ? saveBase64Image(outputPath, image.data) : null;
      return {
        content: [
          text({ studioConnected: true, mimeType: image.mimeType, width: capture.width, height: capture.height, savedPath }),
          image,
        ],
      };
    }
  );

  // 10. Switch Studio between the 3D scene and the 2D sample game
  server.registerTool(
    'dumal_set_studio_mode',
    {
      title: 'Switch Studio mode',
      description:
        'Switch the Studio between the 3D scene ("3d") and the 2D sample game Route 66 Night Run ("2d"). Switching back to 3D stops and disposes the 2D game.',
      inputSchema: {
        mode: z.enum(['2d', '3d']),
      },
      annotations: SETTING,
    },
    async ({ mode }) => {
      const result = await requireStudio().sendCommand('set_studio_mode', { mode });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 11. Read the 2D game state
  server.registerTool(
    'dumal_get_game_state',
    {
      title: 'Get 2D game state',
      description:
        'Get the Studio mode, the list of input actions the running 2D game understands (e.g. jump, left, right, restart), and the game state: player position/velocity, grounded, fuel collected, won, plus loop stats.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      if (!bridge.isStudioConnected()) {
        return { content: [text({ studioConnected: false, mode: null, game: null, actions: [] })] };
      }
      const result = await bridge.sendCommand('get_game_state');
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 12. Send input to the 2D game
  server.registerTool(
    'dumal_send_input',
    {
      title: 'Send input to the 2D game',
      description:
        'Press or release a named input action in the running 2D game (same actions as the keyboard bindings, see dumal_get_game_state), optionally advancing the game by `frames` fixed steps afterwards. Works even when the Studio tab is hidden.',
      inputSchema: {
        action: z.string().describe('Action name, e.g. "jump", "left", "right", "down", "restart"'),
        down: z.boolean().optional().default(true).describe('true presses the action, false releases it'),
        frames: framesSchema.optional().default(0).describe('Fixed steps (1/60 s) to run after the input change'),
      },
      annotations: MUTATES,
    },
    async ({ action, down, frames }) => {
      const result = await requireStudio().sendCommand('send_input', { action, down, frames });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 13. Advance the 2D game deterministically
  server.registerTool(
    'dumal_step_game',
    {
      title: 'Step the 2D game',
      description:
        'Advance the running 2D game by a fixed number of simulation steps (1/60 s each) and return its new state. Use it between inputs to let motion, jumps or collisions resolve without waiting in real time.',
      inputSchema: {
        frames: z.number().int().min(1).max(600).optional().default(60).describe('Steps to run (default 60 = 1 second)'),
      },
      annotations: MUTATES,
    },
    async ({ frames }) => {
      const result = await requireStudio().sendCommand('step_game', { frames });
      return { content: [text({ studioConnected: true, ...(result as Record<string, unknown>) })] };
    }
  );

  // 14. Inspect Remedy binary assets (.binmsh, .binfbx, .tex)
  server.registerTool(
    'dumal_inspect_asset',
    {
      title: 'Inspect binary asset',
      description: 'Inspect local Remedy engine binary assets (.binmsh, .binfbx, .tex) on disk and return header/format metadata.',
      inputSchema: {
        filePath: z.string().describe('Absolute or relative path to the asset file'),
      },
      annotations: READ_ONLY,
    },
    async ({ filePath }) => {
      const info = inspectBinaryAsset(filePath);
      return { content: [text(info)] };
    }
  );

  // 15. Configure Colab H100 endpoint
  server.registerTool(
    'dumal_colab_configure',
    {
      title: 'Configure Colab H100',
      description: 'Configure the Google Colab NVIDIA H100 remote GPU renderer URL and Bearer token for rendering.',
      inputSchema: {
        baseUrl: z.string().url().describe('Public tunnel URL printed by DuMalEngine_Colab_H100.ipynb'),
        token: z.string().optional().describe('Optional Bearer auth token'),
      },
      annotations: SETTING,
    },
    async ({ baseUrl, token }) => {
      const cfg = colab.configure(baseUrl, token ?? '');
      return { content: [text({ status: 'configured', colab: cfg })] };
    }
  );

  // 16. Check Colab H100 GPU health
  server.registerTool(
    'dumal_colab_health',
    {
      title: 'Check Colab H100 health',
      description: 'Check the connected Google Colab NVIDIA H100 GPU server status, GPU model, VRAM, and available backends.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      const health = await colab.health();
      return { content: [text(health)] };
    }
  );

  // 17. Render current scene on Google Colab H100 & return image directly to agent
  server.registerTool(
    'dumal_colab_render',
    {
      title: 'Render on Colab H100',
      description:
        'Render the current DuMalEngine 3D scene on Google Colab NVIDIA H100 GPU and return the rendered image directly to the agent.',
      inputSchema: {
        width: z.number().int().min(64).max(3840).optional().default(1024),
        height: z.number().int().min(64).max(2160).optional().default(576),
        samples: z.number().int().min(1).max(256).optional().default(8),
        backend: z.enum(['auto', 'cuda_pathtracer', 'blender_cycles']).optional().default('auto'),
        format: z.enum(['png', 'jpeg']).optional().default('png'),
        outputPath: z.string().optional().describe('Optional local file path to also save the rendered image'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (params) => {
      const { snapshot } = await syncAndGetSnapshot();
      const result = await colab.render(snapshot, params);
      return {
        content: [
          text({
            status: 'rendered',
            device: result.device,
            backend: result.backend,
            resolution: `${result.width}x${result.height}`,
            samples: result.samples,
            renderTimeMs: result.renderTimeMs,
            savedPath: result.savedPath ?? null,
          }),
          {
            type: 'image' as const,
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

  // MCP Prompts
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
4. Call dumal_capture_viewport to look at the result, compare it with the target mood, and iterate on steps 2-3.
5. If Colab H100 is configured, call dumal_colab_render to produce a high-sample GPU render and inspect the result.`,
          },
        },
      ],
    })
  );

  server.prompt(
    'test_2d_game',
    'Drive the DuMalEngine 2D sample game (Route 66 Night Run) through its input actions and verify behavior.',
    {
      goal: z.string().describe('What to verify, e.g. "the player can reach the first fuel can and collect it"'),
    },
    async ({ goal }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `You are testing the 2D sample game of DuMalEngine Studio. Goal: "${goal}".
1. Call dumal_set_studio_mode with mode "2d", then dumal_get_game_state to read the player state and the available input actions.
2. Drive the game with dumal_send_input (hold "right" with down=true, tap "jump", release with down=false) and dumal_step_game to let motion and collisions resolve.
3. After each meaningful step call dumal_get_game_state and dumal_capture_viewport to check the player position, fuel count and the frame.
4. Report what you observed, including the final game state.`,
          },
        },
      ],
    })
  );

  return server;
}
