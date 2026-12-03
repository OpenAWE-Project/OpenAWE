import * as THREE from 'three';
import type { DuMalEngine, RenderDebugMode } from '../DuMalEngine';
import { serializeDuMalScene } from './ColabH100Adapter';

export interface AgentCommandMessage {
  id: string;
  action: string;
  params?: Record<string, unknown>;
}

/**
 * Live WebSocket client that connects DuMalEngine Studio (Three.js in the browser)
 * to the DuMalEngine MCP Server (`mcp-server/`), allowing AI agents to directly
 * inspect and manipulate the 3D scene in real time.
 */
export class AgentBridgeClient {
  private readonly engine: DuMalEngine;
  private url: string;
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private shouldReconnect = false;
  private connected = false;
  private statusListeners: Array<(connected: boolean, message: string) => void> = [];

  constructor(engine: DuMalEngine, url = 'ws://127.0.0.1:4173/ws/studio') {
    this.engine = engine;
    this.url = url;
  }

  isConnected(): boolean {
    return this.connected;
  }

  onStatus(listener: (connected: boolean, message: string) => void): () => void {
    this.statusListeners.push(listener);
    return () => {
      this.statusListeners = this.statusListeners.filter((l) => l !== listener);
    };
  }

  connect(url?: string): void {
    if (url) this.url = url.trim();
    this.shouldReconnect = true;
    this.openSocket();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setConnected(false, 'MCP Bridge desconectado');
  }

  private openSocket(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    try {
      const ws = new WebSocket(this.url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.setConnected(true, 'MCP Agent Bridge conectado');
        this.sendStateSync();
      });

      ws.addEventListener('message', async (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as AgentCommandMessage;
          const result = await this.handleCommand(msg);
          ws.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result }));
        } catch (err) {
          const id = (() => {
            try {
              return JSON.parse(String(event.data)).id ?? '';
            } catch {
              return '';
            }
          })();
          ws.send(
            JSON.stringify({
              type: 'response',
              id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        this.setConnected(false, 'Aguardando MCP Server...');
        if (this.shouldReconnect) {
          this.reconnectTimer = window.setTimeout(() => this.openSocket(), 4000);
        }
      });

      ws.addEventListener('error', () => {
        // close handler will schedule reconnect cleanly
      });
    } catch {
      this.setConnected(false, 'MCP Bridge indisponível');
    }
  }

  sendStateSync(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: 'state_sync',
        snapshot: serializeDuMalScene(this.engine),
        stats: this.engine.getStats(),
      })
    );
  }

  private async handleCommand(msg: AgentCommandMessage): Promise<unknown> {
    const p = msg.params ?? {};

    switch (msg.action) {
      case 'get_scene_state':
        return {
          snapshot: serializeDuMalScene(this.engine),
          stats: this.engine.getStats(),
        };

      case 'spawn_entity': {
        const name = String(p.name ?? 'AgentEntity');
        const kind = String(p.kind ?? 'box');
        const pos = (p.position as [number, number, number] | undefined) ?? [0, 1.5, 0];
        const rot = (p.rotation as [number, number, number] | undefined) ?? [0, 0, 0];
        const scl = (p.scale as [number, number, number] | undefined) ?? [1, 1, 1];
        const color = String(p.color ?? '#38bdf8');
        const emissive = String(p.emissive ?? '#000000');
        const emissiveIntensity = Number(p.emissiveIntensity ?? 0);
        const roughness = Number(p.roughness ?? 0.55);
        const metalness = Number(p.metalness ?? 0.15);

        if (kind === 'gltf_url' && typeof p.url === 'string') {
          const { entity } = await this.engine.importGLTFUrl(p.url, name);
          return { entityId: entity.id, name: entity.name };
        }

        if (kind === 'point_light' || kind === 'spot_light') {
          const intensity = Number(p.intensity ?? 25);
          const distance = Number(p.distance ?? 30);
          const light =
            kind === 'spot_light'
              ? new THREE.SpotLight(color, intensity, distance, Math.PI / 4, 0.5)
              : new THREE.PointLight(color, intensity, distance);
          light.position.set(pos[0], pos[1], pos[2]);
          light.castShadow = true;

          const holder = new THREE.Group();
          holder.add(light);
          const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.18, 10, 10),
            new THREE.MeshBasicMaterial({ color })
          );
          holder.add(bulb);

          const entity = this.engine.world.createEntity(name, {
            object3D: holder,
            transform: {
              position: new THREE.Vector3(pos[0], pos[1], pos[2]),
              rotation: new THREE.Euler(rot[0], rot[1], rot[2]),
              scale: new THREE.Vector3(1, 1, 1),
            },
            light: { light, baseIntensity: intensity },
            tags: new Set(['agent', 'light-source']),
          });
          return { entityId: entity.id, name: entity.name };
        }

        let geo: THREE.BufferGeometry;
        switch (kind) {
          case 'sphere':
            geo = new THREE.SphereGeometry(0.5, 24, 18);
            break;
          case 'cylinder':
            geo = new THREE.CylinderGeometry(0.5, 0.5, 1, 20);
            break;
          case 'cone':
            geo = new THREE.ConeGeometry(0.5, 1, 20);
            break;
          case 'plane':
            geo = new THREE.PlaneGeometry(1, 1);
            break;
          default:
            geo = new THREE.BoxGeometry(1, 1, 1);
            break;
        }

        const mat = new THREE.MeshStandardMaterial({
          color,
          emissive,
          emissiveIntensity,
          roughness,
          metalness,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        const animation = typeof p.animation === 'string' ? p.animation : undefined;
        const baseY = pos[1];
        const entity = this.engine.world.createEntity(name, {
          object3D: mesh,
          transform: {
            position: new THREE.Vector3(pos[0], pos[1], pos[2]),
            rotation: new THREE.Euler(rot[0], rot[1], rot[2]),
            scale: new THREE.Vector3(scl[0], scl[1], scl[2]),
          },
          behavior:
            animation === 'spin'
              ? {
                  onUpdate: (e, dt) => {
                    e.components.transform!.rotation.y += dt * 1.2;
                  },
                }
              : animation === 'float'
                ? {
                    onUpdate: (e, dt, elapsed) => {
                      e.components.transform!.rotation.y += dt * 0.7;
                      e.components.transform!.position.y = baseY + Math.sin(elapsed * 2.0) * 0.35;
                    },
                  }
                : undefined,
          tags: new Set(['agent', kind]),
        });
        return { entityId: entity.id, name: entity.name };
      }

      case 'update_entity': {
        const targetId = p.entityId !== undefined ? Number(p.entityId) : undefined;
        const targetName = typeof p.name === 'string' ? p.name : undefined;
        const entity =
          targetId !== undefined
            ? this.engine.world.getEntity(targetId)
            : this.engine.world.getAllEntities().find((e) => e.name === targetName);
        if (!entity) {
          throw new Error(`Entity not found (id=${targetId}, name=${targetName})`);
        }
        if (Array.isArray(p.position) && entity.components.transform) {
          entity.components.transform.position.set(Number(p.position[0]), Number(p.position[1]), Number(p.position[2]));
        }
        if (Array.isArray(p.rotation) && entity.components.transform) {
          entity.components.transform.rotation.set(Number(p.rotation[0]), Number(p.rotation[1]), Number(p.rotation[2]));
        }
        if (Array.isArray(p.scale) && entity.components.transform) {
          entity.components.transform.scale.set(Number(p.scale[0]), Number(p.scale[1]), Number(p.scale[2]));
        }
        this.engine.world.syncTransformToObject(entity);
        if (typeof p.visible === 'boolean') {
          this.engine.world.setEntityVisible(entity.id, p.visible);
        }
        if (typeof p.color === 'string' && entity.components.object3D instanceof THREE.Mesh) {
          const mat = entity.components.object3D.material as THREE.MeshStandardMaterial;
          mat.color?.set(p.color);
        }
        return { entityId: entity.id, name: entity.name, updated: true };
      }

      case 'remove_entity': {
        const targetId = p.entityId !== undefined ? Number(p.entityId) : undefined;
        const targetName = typeof p.name === 'string' ? p.name : undefined;
        const entity =
          targetId !== undefined
            ? this.engine.world.getEntity(targetId)
            : this.engine.world.getAllEntities().find((e) => e.name === targetName);
        if (!entity) return { removed: false };
        return { removed: this.engine.world.removeEntity(entity.id), entityId: entity.id };
      }

      case 'set_atmosphere': {
        if (typeof p.preset === 'string') {
          this.engine.applyAmbiancePreset(p.preset);
        }
        const partial: Record<string, unknown> = {};
        for (const key of [
          'sunElevation',
          'sunAzimuth',
          'fogDensity',
          'fogColor',
          'cloudiness',
          'starIntensity',
          'exposure',
          'sunIntensity',
          'ambientIntensity',
        ]) {
          if (p[key] !== undefined) partial[key] = p[key];
        }
        const state = Object.keys(partial).length > 0 ? this.engine.updateAmbiance(partial) : this.engine.atmosphere.getState();
        return state;
      }

      case 'set_camera': {
        if (p.mode === 'orbit' || p.mode === 'free') {
          this.engine.setCameraMode(p.mode);
        }
        if (Array.isArray(p.position)) {
          this.engine.camera.position.set(Number(p.position[0]), Number(p.position[1]), Number(p.position[2]));
        }
        if (Array.isArray(p.target)) {
          this.engine.cameraController.setTarget(Number(p.target[0]), Number(p.target[1]), Number(p.target[2]));
        }
        if (typeof p.fov === 'number') {
          this.engine.camera.fov = p.fov;
          this.engine.camera.updateProjectionMatrix();
        }
        if (typeof p.focusEntityName === 'string') {
          const found = this.engine.world.getAllEntities().find((e) => e.name === p.focusEntityName);
          if (found?.components.object3D) {
            this.engine.cameraController.focusOnObject(found.components.object3D);
          }
        }
        return { position: this.engine.camera.position.toArray(), fov: this.engine.camera.fov };
      }

      case 'set_flashlight': {
        if (typeof p.enabled === 'boolean') this.engine.flashlight.setEnabled(p.enabled);
        if (typeof p.boosted === 'boolean') this.engine.flashlight.setBoosted(p.boosted);
        return {
          enabled: this.engine.flashlight.isEnabled(),
          boosted: this.engine.flashlight.isBoosted(),
        };
      }

      case 'set_render_mode': {
        if (p.debugMode === 'lit' || p.debugMode === 'wireframe' || p.debugMode === 'normals') {
          this.engine.setDebugMode(p.debugMode as RenderDebugMode);
        }
        if (typeof p.grid === 'boolean') this.engine.setGridVisible(p.grid);
        if (typeof p.bounds === 'boolean') this.engine.setBoundsVisible(p.bounds);
        if (p.resetDemo === true) this.engine.resetDemoWorld();
        return {
          debugMode: this.engine.getDebugMode(),
          grid: this.engine.isGridVisible(),
          bounds: this.engine.isBoundsVisible(),
        };
      }

      default:
        throw new Error(`Unknown MCP studio action "${msg.action}"`);
    }
  }

  private setConnected(connected: boolean, message: string): void {
    this.connected = connected;
    for (const listener of this.statusListeners) {
      listener(connected, message);
    }
  }

  dispose(): void {
    this.disconnect();
  }
}
