import './styles.css';
import { DuMalEngine } from '../engine/DuMalEngine';
import { ColabH100Adapter } from '../engine/adapters/ColabH100Adapter';
import { AgentBridgeClient } from '../engine/adapters/AgentBridgeClient';
import { StudioHUD } from './StudioHUD';
import { Route66NightRun } from '../samples/Route66NightRun';

const viewport = document.getElementById('viewport');
const hudRoot = document.getElementById('hud');
const dropOverlay = document.getElementById('drop-overlay');

if (!viewport || !hudRoot || !dropOverlay) {
  throw new Error('DuMalEngine Studio failed to find required DOM containers');
}

const engine = new DuMalEngine({
  container: viewport,
  preset: 'bright_falls_dusk',
  loadDemoScene: true,
});

const colabAdapter = new ColabH100Adapter(engine);
const agentBridge = new AgentBridgeClient(engine);
agentBridge.connect();

const hud = new StudioHUD(engine, hudRoot, colabAdapter, agentBridge);
engine.start();

// 2D/3D mode switch: both modes share one WebGL context on the same canvas.
let game2d: Route66NightRun | null = null;
(window as unknown as { duMalGame2D?: Route66NightRun | null }).duMalGame2D = null;
hud.onModeChange = (mode) => {
  if (mode === '2d' && !game2d) {
    engine.stop();
    game2d = new Route66NightRun(engine.renderer);
    game2d.onStats((stats) => hud.updateTelemetry(stats));
    game2d.start();
    hud.notify('Route 66 — Night Run (2D sample). A/D move, Space jump, R restart.');
  } else if (mode === '3d' && game2d) {
    game2d.stop();
    game2d.dispose();
    game2d = null;
    engine.resize();
    engine.start();
  }
  (window as unknown as { duMalGame2D?: Route66NightRun | null }).duMalGame2D = game2d;
  hud.setMode(mode);
};

// Agent commands arriving through the MCP bridge use the same switch as the HUD button.
agentBridge.attachStudio({
  getMode: () => (game2d ? '2d' : '3d'),
  setMode: (mode) => {
    hud.setMode(mode);
    hud.onModeChange?.(mode);
  },
  getGame2D: () => game2d,
});

// Drag-and-drop file import (.glb, .gltf, .binmsh, .binfbx, .tex, .dds)
let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.remove('hidden');
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
});

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay.classList.add('hidden');
  }
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add('hidden');

  const files = Array.from(e.dataTransfer?.files ?? []);
  for (const file of files) {
    await hud.importFile(file);
  }
});

// Expose engine & adapters on window for console debugging and Three.js scripting
(window as unknown as {
  duMalEngine?: DuMalEngine;
  duMalColab?: ColabH100Adapter;
  duMalAgentBridge?: AgentBridgeClient;
}).duMalEngine = engine;
(window as unknown as { duMalColab?: ColabH100Adapter }).duMalColab = colabAdapter;
(window as unknown as { duMalAgentBridge?: AgentBridgeClient }).duMalAgentBridge = agentBridge;
