// 1. OpenAWE / Northlight Core Engine, ECS, Atmosphere & Binary Loaders
export { DuMalEngine } from './engine/DuMalEngine';
export type { DuMalEngineOptions, EngineStats, RenderDebugMode } from './engine/DuMalEngine';

export { EntityWorld, disposeObject3D } from './engine/EntityWorld';
export type {
  BehaviorComponent,
  EntityComponents,
  EntityId,
  EntityRecord,
  LightComponent,
  TransformComponent,
} from './engine/EntityWorld';

export { AtmosphereSystem, AMBIANCE_PRESETS } from './engine/AtmosphereSystem';
export type { AmbiancePreset } from './engine/AtmosphereSystem';

export { FreeCameraController } from './engine/FreeCameraController';
export type { CameraControlMode } from './engine/FreeCameraController';

export { FlashlightSystem } from './engine/FlashlightSystem';
export { buildDemoWorld } from './engine/DemoWorld';

export { BinaryReader } from './engine/loaders/BinaryReader';
export { BINMSHLoader } from './engine/loaders/BINMSHLoader';
export type {
  BINMSHAttribute,
  BINMSHAttributeType,
  BINMSHAttributeUsage,
  BINMSHBlendMode,
  BINMSHCullMode,
  BINMSHMaterialInfo,
  BINMSHMetadata,
  BINMSHParseResult,
  BINMSHSubMesh,
  BINMSHUniform,
} from './engine/loaders/BINMSHLoader';

export { TEXLoader } from './engine/loaders/TEXLoader';
export type { TEXFormat, TEXMetadata, TEXParseResult, TEXType } from './engine/loaders/TEXLoader';

export { AssetLoader } from './engine/loaders/AssetLoader';
export type { LoadedAsset } from './engine/loaders/AssetLoader';

export { ColabH100Adapter, serializeDuMalScene } from './engine/adapters/ColabH100Adapter';
export type {
  ColabH100AdapterOptions,
  ColabHealthInfo,
  ColabRenderResult,
  ColabRenderSettings,
  RemoteSceneLightDTO,
  RemoteSceneObjectDTO,
  RemoteSceneSnapshot,
  Vec3DTO,
} from './engine/adapters/ColabH100Adapter';

export { AgentBridgeClient } from './engine/adapters/AgentBridgeClient';
export type { AgentCommandMessage } from './engine/adapters/AgentBridgeClient';

// 2. DuMal Cinematic Post-Processing, Wet Weather Surfaces, Volumetric Optics & Vehicle VFX Engine
export {
  GRAPHICS_PRESETS,
  DuMalCinematicShader,
  createCinematicPass,
  createSoftRadialDustTexture,
  createWetRoadMaterial,
  updateWetRoadMaterial,
  createVolumetricHeadlights,
  createHarriesFlashlightRig,
  createWetTireSpray,
  createExhaustSmokeSystem,
  createRealisticDustSystem,
  createLightningShadowRig,
  createDuMalRuntimeBridge,
} from './engine/CinematicGraphics';
export type {
  GraphicsPresetId,
  GraphicsPreset,
  WetRoadUpdateParams,
  VolumetricHeadlightsOptions,
  VolumetricHeadlightsHandle,
  HarriesFlashlightRig,
  WetTireSprayUpdateState,
  ExhaustSmokeUpdateState,
  RealisticDustUpdateState,
  RuntimeBridgeOptions,
} from './engine/CinematicGraphics';

// 3. BloodFX + Day 136 Procedural Arterial Fluid Gore & Ballistic Impact Engine
export {
  createBloodDecalTextures,
  createBloodBurstSheetTex,
  createFluidBurstMaterial,
  patchBloodStainMaterial,
} from './engine/BloodFX';
export type { BloodDecalTextures } from './engine/BloodFX';

export { ImpactFXSystem } from './engine/ImpactFXSystem';
export type { ImpactSurfaceKind, BloodBurstOptions } from './engine/ImpactFXSystem';

// 4. REDox Zero-GC Survival State & Token Engine
export { REDoxStateBuffer, RE_STATE, RE_TOKEN, getHealthCondition } from './engine/REDoxState';
export type { REStateSlot, HealthCondition, REDoxSnapshot } from './engine/REDoxState';

// 5. Character-Clips Skeletal Utilities, Two-Bone Analytic IK & OpenResident/reevengi Collision/Camera Engine
export {
  CLASSIC_CAMERA_ZONES,
  indexSkeletonBones,
  solveTwoBoneIK,
  resolveOBBSlide,
  resolveWorldColliders2D,
} from './engine/CharacterRig';
export type { ClassicCameraZone, OBBCollider2D, CircleCollider2D, WorldCollider2D } from './engine/CharacterRig';

// 6. OpenRW World AI, Infected FSM, Roadkill Ragdoll & Survival Pickups Engine
export {
  ENEMY_FSM,
  NightmareEnemyManager,
  PICKUP_STYLES,
  PickupManager,
  OpenRWDebugOverlay,
} from './engine/OpenRWSystems';
export type {
  EnemyFSMState,
  RiggedCharacterTemplate,
  EnemyCallbacks,
  NightmareEnemySlot,
  NightmareEnemyManagerOptions,
  PickupKind,
  PickupItem,
  PickupManagerOptions,
  RuralTrafficDebugItem,
} from './engine/OpenRWSystems';

// 7. 2D Engine — Sprites, Animation, Tilemaps, 2D Physics, Input, Camera & Game Loop
export {
  Animator2D,
  Camera2D,
  Game2D,
  Input2D,
  PixelCanvas,
  Sprite2D,
  SpriteAnimation,
  SpriteBatcher,
  Text2D,
  TextureAtlas,
  TileCollider,
  Tilemap2D,
  TouchButton,
  createBody,
  createPrng,
  frameFromRect,
  hashString,
  mixColor,
  PRNG_ALGORITHM_VERSION,
  rectsOverlap,
  rgba,
  seededRandom,
  stepBody,
} from './engine/2d';
export type {
  AsciiTilemap,
  AtlasFrame,
  AtlasGridOptions,
  Body2D,
  DrawOptions,
  Game2DOptions,
  Game2DStats,
  Input2DOptions,
  PixelTextureOptions,
  PointerState,
  Prng,
  RGBA,
  ScaleMode,
  SortMode,
  SpriteBatcherOptions,
  StepOptions,
  Text2DOptions,
  TilemapOptions,
  TilePosition,
  TouchButtonPosition,
  Vec2Out,
  ViewRect,
  ViewportRect,
} from './engine/2d';
