import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import type { DuMalSceneStore, SceneSnapshot } from './state.js';

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const AUTH_TIMEOUT_MS = 5000;
const DEFAULT_STUDIO_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:*',
  'http://127.0.0.1:*',
];

function isAllowedOrigin(origin: string): boolean {
  const configured = (process.env.DUMAL_STUDIO_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const allowlist = configured.length > 0 ? configured : DEFAULT_STUDIO_ORIGINS;
  const candidate = origin.toLowerCase();
  return allowlist.some((entry) =>
    entry.endsWith('*') ? candidate.startsWith(entry.slice(0, -1)) : candidate === entry
  );
}

function tokenMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Local WebSocket + HTTP Bridge that links the MCP Server directly to
 * a running DuMalEngine Studio (Three.js) browser tab.
 */
export class StudioBridgeServer {
  private readonly store: DuMalSceneStore;
  private readonly port: number;
  private readonly token = crypto.randomBytes(24).toString('hex');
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

  getBridgeToken(): string {
    return this.token;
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
    this.wss.on('connection', (ws, req) => {
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin)) {
        ws.close(4403, 'Origin not allowed');
        return;
      }

      ws.on('error', (err) => {
        console.error('[DuMalEngine MCP] Studio bridge socket error:', err.message);
      });

      const queryToken = new URL(req.url ?? '', 'http://127.0.0.1').searchParams.get('token');
      let authenticated = tokenMatches(queryToken, this.token);
      let authTimer: NodeJS.Timeout | null = null;
      if (authenticated) {
        this.adoptStudio(ws);
      } else {
        authTimer = setTimeout(() => ws.close(4401, 'Studio bridge token required'), AUTH_TIMEOUT_MS);
      }

      ws.on('message', (raw) => {
        if (!authenticated) {
          let provided: unknown = null;
          try {
            const first = JSON.parse(raw.toString('utf-8')) as { type?: string; token?: unknown };
            if (first.type === 'auth') provided = first.token;
          } catch {
            provided = null;
          }
          if (typeof provided !== 'string' || !tokenMatches(provided, this.token)) {
            ws.close(4401, 'Studio bridge token required');
            return;
          }
          authenticated = true;
          clearTimeout(authTimer!);
          authTimer = null;
          this.adoptStudio(ws);
          return;
        }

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
        if (authTimer) clearTimeout(authTimer);
        if (this.studioSocket === ws) {
          this.studioSocket = null;
          console.error('[DuMalEngine MCP] Three.js Studio disconnected');
          this.rejectPending(new Error('Studio disconnected before responding'));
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
        console.error(`[DuMalEngine MCP] Studio bridge token: ${this.token} (open the Studio with ?bridgeToken=${this.token})`);
        resolve();
      });
    });
  }

  private adoptStudio(ws: WebSocket): void {
    this.studioSocket = ws;
    console.error('[DuMalEngine MCP] Three.js Studio connected on live bridge');
  }

  private rejectPending(err: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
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
    this.rejectPending(new Error('Bridge shutting down'));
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
