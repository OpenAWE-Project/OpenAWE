# DuMalEngine v0.2.0 — Unified 3D Action-Horror & Open-World Engine

[![Build & Test DuMalEngine](https://github.com/cassiomc1/DuMalEngine/actions/workflows/main.yml/badge.svg)](https://github.com/cassiomc1/DuMalEngine/actions/workflows/main.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)

**DuMalEngine v0.2.0** unifies **six specialized 3D game & graphics engines** into a single cohesive hybrid architecture — combining a **Three.js / TypeScript Web SDK & Interactive 3D Studio (`web/`)**, a **Native C++20 / Northlight Core & Asset Pipeline (`src/`, `tools/`)**, a **Google Colab NVIDIA H100 Path-Tracing Backend (`colab-renderer/`)**, and a **Model Context Protocol (MCP) Server (`mcp-server/`)** for live AI agent control.

---

## Architecture — 6 Engines Unified into One (`dumalengine`)

| # | Unified Subsystem | Origins & Inspiration | Key Exports (`dumalengine`) |
| --- | --- | --- | --- |
| **1** | **Northlight / OpenAWE Core & Binary Loaders** | [OpenAWE](https://github.com/OpenAWE-Project/OpenAWE) / Remedy Alan Wake | `DuMalEngine`, `EntityWorld`, `AtmosphereSystem`, `FreeCameraController`, `FlashlightSystem`, `BINMSHLoader`, `TEXLoader`, `AssetLoader` |
| **2** | **DuMal Cinematic & Wet Weather Graphics** | Nocturnal highway PBR, optical halation & vehicle VFX | `GRAPHICS_PRESETS`, `DuMalCinematicShader`, `createCinematicPass`, `createWetRoadMaterial`, `updateWetRoadMaterial`, `createVolumetricHeadlights`, `createHarriesFlashlightRig`, `createWetTireSpray`, `createExhaustSmokeSystem`, `createRealisticDustSystem`, `createLightningShadowRig` |
| **3** | **BloodFX + Day 136 Arterial Fluid Gore & Ballistics** | `knowercoder/BloodFX` + Connor GameDev Day 136 fluid shaders | `ImpactFXSystem`, `createBloodDecalTextures`, `createBloodBurstSheetTex`, `createFluidBurstMaterial`, `patchBloodStainMaterial` |
| **4** | **REDox Zero-GC Survival State & Token Engine** | `CAPCOM-TD-OSS/REDox` flat typed-array state buffers | `REDoxStateBuffer`, `RE_STATE`, `RE_TOKEN`, `getHealthCondition` |
| **5** | **Character-Clips Skeletal Rig, Analytic IK & Survival Collision** | `luccacerfz/character-clips` + `OpenResident` / `reevengi` | `indexSkeletonBones`, `solveTwoBoneIK`, `resolveOBBSlide`, `resolveWorldColliders2D`, `CLASSIC_CAMERA_ZONES` |
| **6** | **OpenRW World AI, Infected FSM, Ragdoll & 3D Pickups** | `rwengine/openrw` CharacterController FSM & world pickups | `NightmareEnemyManager`, `ENEMY_FSM`, `PickupManager`, `PICKUP_STYLES`, `OpenRWDebugOverlay` |

Plus remote GPU & AI agent bridges:
- **Google Colab NVIDIA H100 (80GB HBM3) Path-Tracing Adapter**: `ColabH100Adapter`, `serializeDuMalScene`, `createDuMalRuntimeBridge`
- **Live MCP Agent Bridge**: `AgentBridgeClient` + `mcp-server/` (`ws://127.0.0.1:4173/ws/studio`)

---

## Key Improvements in v0.2.0

- **Zero-GC Hot Loops**: Pre-allocated scratch vectors/quaternions across `ImpactFXSystem`, `NightmareEnemyManager`, `FlashlightSystem`, and `solveTwoBoneIK`, paired with `REDoxStateBuffer` (`Float32Array` + `Int32Array`).
- **Idle-Smart GPU Particle Buffers**: `createWetTireSpray`, `createExhaustSmokeSystem`, `createRealisticDustSystem`, and `ImpactFXSystem` track active particles and skip redundant `BufferAttribute.needsUpdate` uploads when idle.
- **Headless / SSR / Vitest Safe**: Every procedural texture generator (`BloodFX`, `ImpactFXSystem`, `CinematicGraphics`) includes automatic `THREE.DataTexture` fallbacks when `document` is unavailable so full automated test suites run in Node in `< 500ms`.
- **Decoupled World AI & Pickups**: `NightmareEnemyManager` accepts injectable skeletal glTF template providers (`getTemplate`) and supports hitscan head/body criticals, close-range personal-space circle separation (zero spin), vehicle roadkill ballistic ragdolls, and **360° melee head-explosions** with 24 tumbling 3D skull/flesh gibs and pulsing arterial neck spurts.
- **Cross-Version Three.js Compatibility**: Clean ESM + UMD + `.d.ts` library bundle (`peerDependencies: three >= 0.160.0`, tested up to `three@0.180+`) with Apple Metal-safe GLSL (`smoothstep` strict edge ordering).

---

## Quick Start — Three.js Studio & Unified Web SDK (`web/`)

Requires **Node.js >= 20**.

```bash
cd web
npm install
npm run dev
```

Build the reusable ESM/UMD + TypeScript declarations SDK (`web/dist-lib/`):

```bash
cd web
npm run typecheck
npm test
npm run build:lib
```

### Example: Using the Unified SDK in a Game (e.g. *Rota 66 — Pesadelo Infinito*)

```ts
import * as THREE from 'three';
import {
  GRAPHICS_PRESETS,
  createCinematicPass,
  createWetRoadMaterial,
  createVolumetricHeadlights,
  createHarriesFlashlightRig,
  ImpactFXSystem,
  NightmareEnemyManager,
  PickupManager,
  REDoxStateBuffer,
  RE_STATE,
  indexSkeletonBones,
  solveTwoBoneIK,
  resolveOBBSlide,
} from 'dumalengine';

const scene = new THREE.Scene();
const state = new REDoxStateBuffer();
state.syncHealth(100);

// 1. Cinematic post-processing & wet puddle asphalt
const cinematicPass = createCinematicPass();
const roadMat = createWetRoadMaterial({}, 0x222428);

// 2. Arterial fluid gore, ballistics & OpenRW Infected FSM + 3D survival pickups
const impactFx = new ImpactFXSystem(scene);
const enemies = new NightmareEnemyManager(scene, impactFx, {
  maxEnemies: 1,
  getTemplate: () => loadedZombieTemplate,
});
const pickups = new PickupManager(scene, { roadX: (s) => Math.sin(s * 0.002) * 18 });

// 3. Handheld Harries tactical flashlight + Two-Bone Analytic Limb IK
const flashlight = createHarriesFlashlightRig();
const bones = indexSkeletonBones(playerModel);
solveTwoBoneIK(
  playerGroup,
  bones['mixamorig:RightArm'],
  bones['mixamorig:RightForeArm'],
  bones['mixamorig:RightHand'],
  gripTargetLocal,
  elbowPoleLocal,
  1.0
);
```

### Web Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start DuMalEngine Studio dev server (Vite) |
| `npm run typecheck` | Run strict TypeScript typechecking |
| `npm test` | Run Vitest unit suite across all 6 unified engine subsystems |
| `npm run build` | Build production Studio web app into `web/dist/` |
| `npm run build:lib` | Build unified SDK package (`ES` + `UMD` + `.d.ts`) into `web/dist-lib/` |

---

## Remote GPU Rendering on Google Colab NVIDIA H100 (`colab-renderer/`)

Offload high-sample path-traced frames or live streaming from Three.js directly to a **Colab H100 (80GB HBM3)** GPU:

1. Open **[colab-renderer/DuMalEngine_Colab_H100.ipynb](colab-renderer/DuMalEngine_Colab_H100.ipynb)** in Google Colab (**Runtime → H100 GPU**) and run all cells.
2. Connect via `ColabH100Adapter` or `createDuMalRuntimeBridge`:

```ts
import { DuMalEngine, ColabH100Adapter } from 'dumalengine';

const engine = new DuMalEngine({ container: document.getElementById('viewport')! });
const h100 = new ColabH100Adapter(engine, {
  baseUrl: 'https://your-tunnel.trycloudflare.com',
  token: 'your-token',
});

const frame = await h100.renderFrame({ width: 1920, height: 1080, samples: 16 });
```

---

## MCP Server for Direct AI Agent Control (`mcp-server/`)

```bash
cd mcp-server
npm install
npm test
npm run build
```

Exposes scene ECS tools (`dumal_get_scene_state`, `dumal_spawn_entity`, `dumal_update_entity`, `dumal_remove_entity`), look-dev tools (`dumal_set_atmosphere`, `dumal_set_camera`, `dumal_set_flashlight`, `dumal_set_render_mode`), binary asset inspection (`dumal_inspect_asset`), and Colab H100 GPU rendering (`dumal_colab_render`).

---

## Native C++20 Engine & Asset Pipeline (`src/`, `tools/`)

Includes the portable C++20/OpenGL/Bullet/OpenAL runtime (`dumalengine`) and CLI asset converters (`unrmdp`, `unbin`, `unrmdl`, `binmsh2gltf`, `havok2gltf`, `tex2dds`, `fsb2wav`).

```bash
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
ctest --test-dir build --output-on-failure
```

---

## License

Licensed under [GPL-3.0-or-later](https://spdx.org/licenses/GPL-3.0-or-later) (except third-party libraries in `3rdparty/`).
