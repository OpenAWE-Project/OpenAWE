import { DuMalEngine, type EngineStats, type RenderDebugMode } from '../engine/DuMalEngine';
import { AMBIANCE_PRESETS } from '../engine/AtmosphereSystem';
import { ColabH100Adapter, type ColabRenderResult } from '../engine/adapters/ColabH100Adapter';
import { AgentBridgeClient } from '../engine/adapters/AgentBridgeClient';
import type { Game2DStats } from '../engine/2d/Game2D';

export class StudioHUD {
  private readonly engine: DuMalEngine;
  private readonly root: HTMLElement;
  private readonly colab: ColabH100Adapter;
  private readonly agentBridge: AgentBridgeClient;
  private readonly toastContainer: HTMLElement;
  private inspectorCollapsed = false;
  private lastColabFrame: ColabRenderResult | null = null;

  private fpsEl!: HTMLElement;
  private callsEl!: HTMLElement;
  private trisEl!: HTMLElement;
  private entitiesEl!: HTMLElement;
  private entityListEl!: HTMLElement;
  private inspectorEl!: HTMLElement;
  private fileInput!: HTMLInputElement;

  private sunElevSlider!: HTMLInputElement;
  private sunElevVal!: HTMLElement;
  private fogSlider!: HTMLInputElement;
  private fogVal!: HTMLElement;
  private cloudSlider!: HTMLInputElement;
  private cloudVal!: HTMLElement;
  private exposureSlider!: HTMLInputElement;
  private exposureVal!: HTMLElement;
  private presetSelect!: HTMLSelectElement;

  private orbitBtn!: HTMLButtonElement;
  private freeBtn!: HTMLButtonElement;
  private flashBtn!: HTMLButtonElement;
  private boostBtn!: HTMLButtonElement;
  private gridBtn!: HTMLButtonElement;
  private boundsBtn!: HTMLButtonElement;
  private debugBtns = new Map<RenderDebugMode, HTMLButtonElement>();

  private colabUrlInput!: HTMLInputElement;
  private colabTokenInput!: HTMLInputElement;
  private colabBackendSelect!: HTMLSelectElement;
  private colabSamplesSlider!: HTMLInputElement;
  private colabSamplesVal!: HTMLElement;
  private colabStatusChip!: HTMLElement;
  private colabStreamBtn!: HTMLButtonElement;
  private h100Overlay!: HTMLElement;
  private h100Img!: HTMLImageElement;
  private h100Meta!: HTMLElement;
  private mcpStatusChip!: HTMLElement;
  private currentMode: '2d' | '3d' = '3d';

  constructor(engine: DuMalEngine, root: HTMLElement, colab: ColabH100Adapter, agentBridge: AgentBridgeClient) {
    this.engine = engine;
    this.root = root;
    this.colab = colab;
    this.agentBridge = agentBridge;
    this.toastContainer = document.createElement('div');
    this.toastContainer.className = 'toast-container';
    document.body.appendChild(this.toastContainer);

    this.render();
    this.bindEvents();
    this.refreshEntities();
    this.syncSlidersFromAtmosphere();

    this.engine.onStats((stats) => this.updateStats(stats));
    this.engine.onWorldChanged(() => this.refreshEntities());

    this.colab.onFrame((frame) => this.showColabFrame(frame));
    this.colab.onStatus((msg, isError) => {
      this.colabStatusChip.textContent = msg;
      this.colabStatusChip.classList.toggle('online', !isError && !msg.includes('closed'));
      if (isError) this.notify(msg, true);
      if (!this.colab.isStreaming() && this.colabStreamBtn.classList.contains('active')) {
        this.colabStreamBtn.classList.remove('active');
        this.colabStreamBtn.textContent = 'Live Stream H100: OFF';
      }
    });
    this.agentBridge.onStatus((connected, msg) => {
      this.mcpStatusChip.textContent = connected ? 'MCP: ON' : 'MCP: OFF';
      this.mcpStatusChip.title = msg;
      this.mcpStatusChip.classList.toggle('online', connected);
    });
  }

  notify(message: string, isError = false): void {
    const toast = document.createElement('div');
    toast.className = isError ? 'toast error' : 'toast';
    toast.textContent = message;
    this.toastContainer.appendChild(toast);
    window.setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  /** Current Studio render mode; `2d` runs the sample game on the shared renderer. */
  get mode(): '2d' | '3d' {
    return this.currentMode;
  }

  /** Requests a mode switch; the host performs the switch and calls `setMode`. */
  onModeChange: ((mode: '2d' | '3d') => void) | null = null;

  setMode(mode: '2d' | '3d'): void {
    this.currentMode = mode;
    const button = this.root.querySelector('#btn-mode');
    if (button) {
      button.textContent = mode === '2d' ? 'Back to 3D' : '2D Sample';
      button.classList.toggle('active', mode === '2d');
    }
  }

  /** Telemetry from the 2D loop, which shares the renderer with the 3D engine. */
  updateTelemetry(stats: Game2DStats): void {
    this.fpsEl.textContent = String(stats.fps);
    this.callsEl.textContent = String(stats.drawCalls);
    this.trisEl.textContent = stats.triangles.toLocaleString('en-US');
    this.entitiesEl.textContent = String(stats.sprites);
  }

  private render(): void {
    const presetOptions = Object.values(AMBIANCE_PRESETS)
      .map((p) => `<option value="${p.id}">${p.label}</option>`)
      .join('');

    this.root.innerHTML = `
      <header class="topbar">
        <div class="brand-pill">
          <span class="brand-dot"></span>
          <span class="brand-title">DuMalEngine</span>
          <span class="brand-badge">Three.js v0.2.0</span>
          <span id="mcp-status-chip" class="status-chip" title="DuMalEngine MCP Agent Bridge">MCP: OFF</span>
        </div>

        <div class="telemetry-pill">
          <span>FPS <strong id="stat-fps">60</strong></span>
          <span>Draw <strong id="stat-calls">0</strong></span>
          <span>Tris <strong id="stat-tris">0</strong></span>
          <span>Entities <strong id="stat-entities">0</strong></span>
        </div>

        <div class="actions-pill">
          <input id="file-input" type="file" multiple accept=".glb,.gltf,.binmsh,.binfbx,.tex,.dds" hidden />
          <button id="btn-import" class="btn btn-primary" title="Import .glb, .gltf, .binmsh, .tex, .dds">+ Import Asset</button>
          <button id="btn-reset" class="btn" title="Restore the Bright Falls demo scene">Reset Demo</button>
          <button id="btn-mode" class="btn" title="Switch between the 3D scene and the 2D sample game">2D Sample</button>
          <button id="btn-toggle-inspector" class="btn">Inspector</button>
        </div>
      </header>

      <aside id="inspector-panel" class="inspector">
        <div class="section">
          <div class="section-title"><span>Atmosphere &amp; Ambiance</span></div>
          <div class="field">
            <select id="preset-select">${presetOptions}</select>
          </div>
          <div class="field">
            <div class="field-row"><span>Sun Elevation</span><span id="val-sun">6°</span></div>
            <input id="slider-sun" type="range" min="-20" max="80" step="1" value="6" />
          </div>
          <div class="field">
            <div class="field-row"><span>Fog Density</span><span id="val-fog">0.018</span></div>
            <input id="slider-fog" type="range" min="0" max="0.06" step="0.001" value="0.018" />
          </div>
          <div class="field">
            <div class="field-row"><span>Clouds</span><span id="val-cloud">55%</span></div>
            <input id="slider-cloud" type="range" min="0" max="1" step="0.02" value="0.55" />
          </div>
          <div class="field">
            <div class="field-row"><span>ACES Exposure</span><span id="val-exposure">1.12</span></div>
            <input id="slider-exposure" type="range" min="0.4" max="2.2" step="0.05" value="1.12" />
          </div>
        </div>

        <div class="section">
          <div class="section-title"><span>Camera &amp; Flashlight</span></div>
          <div class="btn-group two-col">
            <button id="btn-cam-orbit" class="btn active">Orbit</button>
            <button id="btn-cam-free" class="btn">Free-Fly (WASD)</button>
          </div>
          <div class="btn-group two-col">
            <button id="btn-flash" class="btn btn-warm active">Flashlight: ON</button>
            <button id="btn-boost" class="btn btn-warm">Boost: OFF</button>
          </div>
        </div>

        <div class="section">
          <div class="section-title"><span>Render &amp; Debug</span></div>
          <div class="btn-group">
            <button id="btn-debug-lit" class="btn active">Lit</button>
            <button id="btn-debug-wire" class="btn">Wireframe</button>
            <button id="btn-debug-norm" class="btn">Normals</button>
          </div>
          <div class="btn-group two-col">
            <button id="btn-grid" class="btn">Grid: OFF</button>
            <button id="btn-bounds" class="btn">Bounds: OFF</button>
          </div>
        </div>

        <div class="section">
          <div class="section-title">
            <span>Colab H100 GPU</span>
            <span id="colab-status-chip" class="status-chip">Offline</span>
          </div>
          <div class="field">
            <input id="colab-url" class="text-input" type="url" placeholder="https://xxxx.trycloudflare.com" />
          </div>
          <div class="field">
            <input id="colab-token" class="text-input" type="password" placeholder="Bearer Token (optional)" />
          </div>
          <div class="field">
            <select id="colab-backend">
              <option value="auto">Auto (CUDA Path Tracer H100)</option>
              <option value="cuda_pathtracer">CUDA Path Tracer (PyTorch H100)</option>
              <option value="blender_cycles">Blender Cycles OptiX (H100)</option>
            </select>
          </div>
          <div class="field">
            <div class="field-row"><span>Samples (SPP)</span><span id="val-colab-spp">8</span></div>
            <input id="slider-colab-spp" type="range" min="1" max="64" step="1" value="8" />
          </div>
          <div class="btn-group two-col">
            <button id="btn-colab-connect" class="btn btn-primary">Connect</button>
            <button id="btn-colab-render" class="btn">Render H100</button>
          </div>
          <button id="btn-colab-stream" class="btn">Live Stream H100: OFF</button>
        </div>

        <div class="section">
          <div class="section-title">
            <span>ECS Scene (Entities)</span>
            <span id="entity-count-badge">0</span>
          </div>
          <div id="entity-list" class="entity-list"></div>
        </div>
      </aside>

      <div id="h100-overlay" class="h100-overlay hidden">
        <div class="h100-overlay-bar">
          <span id="h100-meta">Colab H100 Render</span>
          <div>
            <button id="btn-h100-download" class="icon-btn" title="Download PNG">⬇</button>
            <button id="btn-h100-close" class="icon-btn danger" title="Close preview">✕</button>
          </div>
        </div>
        <img id="h100-img" alt="Colab H100 Rendered Frame" />
      </div>

      <div class="controls-bar">
        Drag <code>.glb/.gltf/.binmsh/.tex/.dds</code> onto the screen ·
        <kbd>L</kbd> Flashlight ·
        <kbd>B</kbd> Boost ·
        <kbd>Q</kbd> Orbit/Free-Fly ·
        Free-Fly: <kbd>WASD</kbd> move · <kbd>R</kbd>/<kbd>F</kbd> up/down · <kbd>T</kbd>/<kbd>G</kbd> speed
      </div>
    `;

    this.fpsEl = this.root.querySelector('#stat-fps')!;
    this.callsEl = this.root.querySelector('#stat-calls')!;
    this.trisEl = this.root.querySelector('#stat-tris')!;
    this.entitiesEl = this.root.querySelector('#stat-entities')!;
    this.entityListEl = this.root.querySelector('#entity-list')!;
    this.inspectorEl = this.root.querySelector('#inspector-panel')!;
    this.fileInput = this.root.querySelector('#file-input')!;

    this.presetSelect = this.root.querySelector('#preset-select')!;
    this.sunElevSlider = this.root.querySelector('#slider-sun')!;
    this.sunElevVal = this.root.querySelector('#val-sun')!;
    this.fogSlider = this.root.querySelector('#slider-fog')!;
    this.fogVal = this.root.querySelector('#val-fog')!;
    this.cloudSlider = this.root.querySelector('#slider-cloud')!;
    this.cloudVal = this.root.querySelector('#val-cloud')!;
    this.exposureSlider = this.root.querySelector('#slider-exposure')!;
    this.exposureVal = this.root.querySelector('#val-exposure')!;

    this.orbitBtn = this.root.querySelector('#btn-cam-orbit')!;
    this.freeBtn = this.root.querySelector('#btn-cam-free')!;
    this.flashBtn = this.root.querySelector('#btn-flash')!;
    this.boostBtn = this.root.querySelector('#btn-boost')!;
    this.gridBtn = this.root.querySelector('#btn-grid')!;
    this.boundsBtn = this.root.querySelector('#btn-bounds')!;

    this.debugBtns.set('lit', this.root.querySelector('#btn-debug-lit')!);
    this.debugBtns.set('wireframe', this.root.querySelector('#btn-debug-wire')!);
    this.debugBtns.set('normals', this.root.querySelector('#btn-debug-norm')!);

    this.colabUrlInput = this.root.querySelector('#colab-url')!;
    this.colabTokenInput = this.root.querySelector('#colab-token')!;
    this.colabBackendSelect = this.root.querySelector('#colab-backend')!;
    this.colabSamplesSlider = this.root.querySelector('#slider-colab-spp')!;
    this.colabSamplesVal = this.root.querySelector('#val-colab-spp')!;
    this.colabStatusChip = this.root.querySelector('#colab-status-chip')!;
    this.colabStreamBtn = this.root.querySelector('#btn-colab-stream')!;
    this.h100Overlay = this.root.querySelector('#h100-overlay')!;
    this.h100Img = this.root.querySelector('#h100-img')!;
    this.h100Meta = this.root.querySelector('#h100-meta')!;
    this.mcpStatusChip = this.root.querySelector('#mcp-status-chip')!;

    // Restore saved Colab URL/token if present
    try {
      const savedUrl = localStorage.getItem('dumal_colab_url');
      const savedToken = localStorage.getItem('dumal_colab_token');
      if (savedUrl) this.colabUrlInput.value = savedUrl;
      if (savedToken) this.colabTokenInput.value = savedToken;
      if (savedUrl) this.colab.configure(savedUrl, savedToken ?? '');
    } catch {
      // ignore storage errors
    }
  }

  private bindEvents(): void {
    this.root.querySelector('#btn-import')!.addEventListener('click', () => {
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', async () => {
      const files = Array.from(this.fileInput.files ?? []);
      this.fileInput.value = '';
      for (const file of files) {
        await this.importFile(file);
      }
    });

    this.root.querySelector('#btn-reset')!.addEventListener('click', () => {
      this.engine.resetDemoWorld();
      this.notify('Bright Falls demo scene restored');
    });

    this.root.querySelector('#btn-mode')!.addEventListener('click', () => {
      this.onModeChange?.(this.mode === '2d' ? '3d' : '2d');
    });

    this.root.querySelector('#btn-toggle-inspector')!.addEventListener('click', () => {
      this.inspectorCollapsed = !this.inspectorCollapsed;
      this.inspectorEl.classList.toggle('collapsed', this.inspectorCollapsed);
    });

    this.presetSelect.addEventListener('change', () => {
      this.engine.applyAmbiancePreset(this.presetSelect.value);
      this.syncSlidersFromAtmosphere();
    });

    this.sunElevSlider.addEventListener('input', () => {
      const v = Number(this.sunElevSlider.value);
      this.sunElevVal.textContent = `${v}°`;
      this.engine.updateAmbiance({ sunElevation: v });
    });

    this.fogSlider.addEventListener('input', () => {
      const v = Number(this.fogSlider.value);
      this.fogVal.textContent = v.toFixed(3);
      this.engine.updateAmbiance({ fogDensity: v });
    });

    this.cloudSlider.addEventListener('input', () => {
      const v = Number(this.cloudSlider.value);
      this.cloudVal.textContent = `${Math.round(v * 100)}%`;
      this.engine.updateAmbiance({ cloudiness: v });
    });

    this.exposureSlider.addEventListener('input', () => {
      const v = Number(this.exposureSlider.value);
      this.exposureVal.textContent = v.toFixed(2);
      this.engine.updateAmbiance({ exposure: v });
    });

    this.orbitBtn.addEventListener('click', () => this.setCameraMode('orbit'));
    this.freeBtn.addEventListener('click', () => this.setCameraMode('free'));

    this.flashBtn.addEventListener('click', () => this.toggleFlashlight());
    this.boostBtn.addEventListener('click', () => this.toggleBoost());

    for (const [mode, btn] of this.debugBtns.entries()) {
      btn.addEventListener('click', () => {
        this.engine.setDebugMode(mode);
        for (const [m, b] of this.debugBtns.entries()) {
          b.classList.toggle('active', m === mode);
        }
      });
    }

    this.gridBtn.addEventListener('click', () => {
      const next = !this.engine.isGridVisible();
      this.engine.setGridVisible(next);
      this.gridBtn.classList.toggle('active', next);
      this.gridBtn.textContent = `Grid: ${next ? 'ON' : 'OFF'}`;
    });

    this.boundsBtn.addEventListener('click', () => {
      const next = !this.engine.isBoundsVisible();
      this.engine.setBoundsVisible(next);
      this.boundsBtn.classList.toggle('active', next);
      this.boundsBtn.textContent = `Bounds: ${next ? 'ON' : 'OFF'}`;
    });

    // Colab H100 GPU events
    this.colabSamplesSlider.addEventListener('input', () => {
      this.colabSamplesVal.textContent = this.colabSamplesSlider.value;
    });

    const syncColabConfig = () => {
      const url = this.colabUrlInput.value.trim();
      const token = this.colabTokenInput.value.trim();
      this.colab.configure(url, token);
      try {
        localStorage.setItem('dumal_colab_url', url);
        localStorage.setItem('dumal_colab_token', token);
      } catch {
        // ignore
      }
    };

    this.root.querySelector('#btn-colab-connect')!.addEventListener('click', async () => {
      syncColabConfig();
      try {
        const info = await this.colab.checkHealth();
        this.notify(`Colab GPU connected: ${info.gpuName} (${info.vramTotalGb} GB VRAM)`);
      } catch (err) {
        this.notify(err instanceof Error ? err.message : String(err), true);
      }
    });

    this.root.querySelector('#btn-colab-render')!.addEventListener('click', async () => {
      syncColabConfig();
      try {
        this.notify('Rendering frame on Colab H100 GPU...');
        const frame = await this.colab.renderFrame({
          width: 1280,
          height: 720,
          samples: Number(this.colabSamplesSlider.value),
          backend: this.colabBackendSelect.value as 'auto' | 'cuda_pathtracer' | 'blender_cycles',
          format: 'png',
        });
        this.notify(`H100 frame ready in ${frame.renderTimeMs} ms (${frame.samples} SPP)`);
      } catch (err) {
        this.notify(err instanceof Error ? err.message : String(err), true);
      }
    });

    this.colabStreamBtn.addEventListener('click', () => {
      if (this.colab.isStreaming()) {
        this.colab.stopLiveStream();
        this.colabStreamBtn.classList.remove('active');
        this.colabStreamBtn.textContent = 'Live Stream H100: OFF';
      } else {
        syncColabConfig();
        try {
          this.colab.startLiveStream({
            width: 640,
            height: 360,
            samples: Math.min(4, Number(this.colabSamplesSlider.value)),
            backend: this.colabBackendSelect.value as 'auto' | 'cuda_pathtracer' | 'blender_cycles',
            format: 'jpeg',
          });
          this.colabStreamBtn.classList.add('active');
          this.colabStreamBtn.textContent = 'Live Stream H100: ON';
        } catch (err) {
          this.notify(err instanceof Error ? err.message : String(err), true);
        }
      }
    });

    this.root.querySelector('#btn-h100-close')!.addEventListener('click', () => {
      this.h100Overlay.classList.add('hidden');
    });

    this.root.querySelector('#btn-h100-download')!.addEventListener('click', () => {
      if (!this.lastColabFrame) return;
      const a = document.createElement('a');
      a.href = this.lastColabFrame.dataUrl;
      a.download = `dumalengine-h100-${Date.now()}.${this.lastColabFrame.mimeType === 'image/png' ? 'png' : 'jpg'}`;
      a.click();
    });

    // Global shortcuts
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.code === 'KeyL' && !e.altKey) {
        this.toggleFlashlight();
      } else if (e.code === 'KeyB') {
        this.toggleBoost();
      } else if (e.code === 'KeyQ') {
        const next = this.engine.cameraController.getMode() === 'orbit' ? 'free' : 'orbit';
        this.setCameraMode(next);
        this.notify(`Camera: ${next === 'orbit' ? 'Orbit' : 'Free-Fly (WASD)'}`);
      }
    });
  }

  async importFile(file: File): Promise<void> {
    try {
      const { asset } = await this.engine.importFile(file);
      this.notify(`Imported: ${asset.name} (${asset.kind.toUpperCase()})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.notify(`Error importing ${file.name}: ${msg}`, true);
    }
  }

  private showColabFrame(frame: ColabRenderResult): void {
    this.lastColabFrame = frame;
    this.h100Img.src = frame.dataUrl;
    this.h100Meta.textContent = `${frame.device} · ${frame.width}×${frame.height} · ${frame.samples} SPP · ${frame.renderTimeMs} ms`;
    this.h100Overlay.classList.remove('hidden');
  }

  private setCameraMode(mode: 'orbit' | 'free'): void {
    this.engine.setCameraMode(mode);
    this.orbitBtn.classList.toggle('active', mode === 'orbit');
    this.freeBtn.classList.toggle('active', mode === 'free');
  }

  private toggleFlashlight(): void {
    const on = this.engine.flashlight.toggle();
    this.flashBtn.classList.toggle('active', on);
    this.flashBtn.textContent = `Flashlight: ${on ? 'ON' : 'OFF'}`;
  }

  private toggleBoost(): void {
    const next = !this.engine.flashlight.isBoosted();
    this.engine.flashlight.setBoosted(next);
    this.boostBtn.classList.toggle('active', next);
    this.boostBtn.textContent = `Boost: ${next ? 'ON' : 'OFF'}`;
  }

  private syncSlidersFromAtmosphere(): void {
    const state = this.engine.atmosphere.getState();
    this.presetSelect.value = state.id;
    this.sunElevSlider.value = String(state.sunElevation);
    this.sunElevVal.textContent = `${state.sunElevation}°`;
    this.fogSlider.value = String(state.fogDensity);
    this.fogVal.textContent = state.fogDensity.toFixed(3);
    this.cloudSlider.value = String(state.cloudiness);
    this.cloudVal.textContent = `${Math.round(state.cloudiness * 100)}%`;
    this.exposureSlider.value = String(state.exposure);
    this.exposureVal.textContent = state.exposure.toFixed(2);
  }

  private updateStats(stats: EngineStats): void {
    this.fpsEl.textContent = String(stats.fps);
    this.callsEl.textContent = String(stats.drawCalls);
    this.trisEl.textContent = stats.triangles.toLocaleString('en-US');
    this.entitiesEl.textContent = String(stats.entities);
  }

  private refreshEntities(): void {
    const entities = this.engine.world.getAllEntities();
    const badge = this.root.querySelector('#entity-count-badge');
    if (badge) badge.textContent = String(entities.length);

    this.entityListEl.innerHTML = '';
    for (const entity of entities) {
      const row = document.createElement('div');
      row.className = 'entity-item';

      const label = document.createElement('span');
      label.className = entity.active ? 'entity-name' : 'entity-name dim';
      label.textContent = entity.name;
      label.title = 'Click to focus the camera';
      label.addEventListener('click', () => {
        if (entity.components.object3D) {
          this.engine.cameraController.focusOnObject(entity.components.object3D);
        }
      });

      const actions = document.createElement('div');
      actions.className = 'entity-actions';

      const visBtn = document.createElement('button');
      visBtn.className = 'icon-btn';
      visBtn.title = entity.active ? 'Hide' : 'Show';
      visBtn.textContent = entity.active ? '👁' : '✕';
      visBtn.addEventListener('click', () => {
        this.engine.world.setEntityVisible(entity.id, !entity.active);
        this.refreshEntities();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn danger';
      delBtn.title = 'Remove entity';
      delBtn.textContent = '🗑';
      delBtn.addEventListener('click', () => {
        this.engine.world.removeEntity(entity.id);
        this.refreshEntities();
      });

      actions.append(visBtn, delBtn);
      row.append(label, actions);
      this.entityListEl.appendChild(row);
    }
  }
}
