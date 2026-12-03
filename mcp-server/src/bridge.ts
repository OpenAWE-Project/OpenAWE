import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { DuMalSceneStore, SceneSnapshot } from './state.js';

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Local WebSocket + HTTP Bridge that links the MCP Server directly to
 * a running DuMalEngine Studio (Three.js) browser tab.
 */
export class StudioBridgeServer {
  private readonly store: DuMalSceneStore;
  private readonly port: number;
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private studioSocket: WebSocket | null = null;
  private pending = new Map<string, PendingCommand>();

  constructor(store: DuMalSceneStore, port = 4173) {
    this.store = store;
    this.port = port;
  }

  isStudioConnected(): boolean {
    return this.studioSocket !== null && this.studioSocket.readyState === WebSocket.OPEN;
  }

  getPort(): number {
    return this.port;
  }

  async start(): Promise<void> {
    if (this.server) return;

    this.server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            bridge: 'DuMalEngine MCP Live Bridge',
            studioConnected: this.isStudioConnected(),
          })
        );
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    this.wss = new WebSocketServer({ server: this.server, path: '/ws/studio' });
    this.wss.on('connection', (ws) => {
      this.studioSocket = ws;
      console.error('[DuMalEngine MCP] Three.js Studio connected on live bridge');

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf-8')) as {
            type?: string;
            id?: string;
            ok?: boolean;
            result?: unknown;
            error?: string;
            snapshot?: SceneSnapshot;
          };

          if (msg.type === 'state_sync' && msg.snapshot) {
            this.store.replaceSnapshot(msg.snapshot);
            return;
          }

          if (msg.type === 'response' && msg.id) {
            const entry = this.pending.get(msg.id);
            if (!entry) return;
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.ok) {
              entry.resolve(msg.result);
            } else {
              entry.reject(new Error(msg.error ?? 'Studio command failed'));
            }
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        if (this.studioSocket === ws) {
          this.studioSocket = null;
          console.error('[DuMalEngine MCP] Three.js Studio disconnected');
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          console.error(`[DuMalEngine MCP] Bridge port ${this.port} already in use; continuing in headless mode`);
          resolve();
          return;
        }
        reject(err);
      });
      this.server!.listen(this.port, '127.0.0.1', () => {
        const addr = this.server!.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : this.port;
        console.error(`[DuMalEngine MCP] Studio WebSocket bridge listening on ws://127.0.0.1:${actualPort}/ws/studio`);
        resolve();
      });
    });
  }

  getBoundPort(): number {
    const addr = this.server?.address();
    return typeof addr === 'object' && addr ? addr.port : this.port;
  }

  async sendCommand(action: string, params: Record<string, unknown> = {}, timeoutMs = 6000): Promise<unknown> {
    if (!this.studioSocket || this.studioSocket.readyState !== WebSocket.OPEN) {
      throw new Error('Studio is not connected');
    }

    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Studio command "${action}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.studioSocket!.send(JSON.stringify({ id, action, params }));
    });
  }

  async stop(): Promise<void> {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Bridge shutting down'));
    }
    this.pending.clear();
    if (this.studioSocket) {
      this.studioSocket.close();
      this.studioSocket = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
