import fs from 'node:fs';
import path from 'node:path';
import type { SceneSnapshot } from './state.js';

export interface ColabConfig {
  baseUrl: string;
  token: string;
}

export interface ColabRenderOutput {
  imageBase64: string;
  mimeType: string;
  width: number;
  height: number;
  samples: number;
  backend: string;
  device: string;
  renderTimeMs: number;
  savedPath?: string;
}

const OUTPUT_ROOT = path.resolve(process.env.DUMAL_OUTPUT_ROOT ?? path.resolve(process.cwd(), 'dumal-output'));
const MAX_ERROR_BODY_CHARS = 200;

function isPrivateHostname(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    const v6 = host.slice(1, -1);
    return v6 === '::' || v6 === '::1' || v6.startsWith('::ffff:') || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6);
  }
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host)
  );
}

export function validateColabUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid Colab H100 URL: "${baseUrl}"`);
  }
  const isLoopbackName = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackName)) {
    throw new Error(`Colab H100 URL must use https (got "${url.protocol}")`);
  }
  if (isPrivateHostname(url.hostname)) {
    throw new Error(`Colab H100 URL must not point to a private, loopback, or link-local host (got "${url.hostname}")`);
  }
  return baseUrl.trim().replace(/\/+$/, '');
}

function resolveOutputPath(outputPath: string): string {
  const target = path.resolve(OUTPUT_ROOT, outputPath);
  if (!target.startsWith(OUTPUT_ROOT + path.sep)) {
    throw new Error(`outputPath must stay inside the output root (${OUTPUT_ROOT})`);
  }
  return target;
}

/** Writes a base64 image inside `DUMAL_OUTPUT_ROOT` and returns the absolute path written. */
export function saveBase64Image(outputPath: string, imageBase64: string): string {
  const targetPath = resolveOutputPath(outputPath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, Buffer.from(imageBase64, 'base64'));
  return targetPath;
}

/**
 * Direct HTTP client used by the DuMalEngine MCP Server to query and render
 * scenes on the Google Colab NVIDIA H100 GPU Render Server.
 */
export class ColabH100Client {
  private baseUrl: string;
  private token: string;

  constructor(config?: Partial<ColabConfig>) {
    this.baseUrl = (config?.baseUrl ?? process.env.DUMAL_COLAB_URL ?? '').trim().replace(/\/+$/, '');
    this.token = (config?.token ?? process.env.DUMAL_COLAB_TOKEN ?? '').trim();
  }

  configure(baseUrl: string, token = ''): ColabConfig {
    this.baseUrl = validateColabUrl(baseUrl);
    this.token = token.trim();
    return this.getConfig();
  }

  getConfig(): ColabConfig {
    return {
      baseUrl: this.baseUrl,
      token: this.token ? '***configured***' : '',
    };
  }

  isConfigured(): boolean {
    return this.baseUrl.length > 0;
  }

  private headers(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private safeBaseUrl(): string {
    if (!this.baseUrl) {
      throw new Error(
        'Colab H100 URL not configured. Set DUMAL_COLAB_URL or call dumal_colab_configure first.'
      );
    }
    return validateColabUrl(this.baseUrl);
  }

  async health(): Promise<Record<string, unknown>> {
    const baseUrl = this.safeBaseUrl();
    const res = await fetch(`${baseUrl}/health`, { headers: this.headers() });
    if (!res.ok) {
      throw new Error(`Colab H100 /health failed (${res.status} ${res.statusText})`);
    }
    return (await res.json()) as Record<string, unknown>;
  }

  async render(
    scene: SceneSnapshot,
    options: {
      width?: number;
      height?: number;
      samples?: number;
      backend?: 'auto' | 'cuda_pathtracer' | 'blender_cycles';
      format?: 'png' | 'jpeg';
      outputPath?: string;
    } = {}
  ): Promise<ColabRenderOutput> {
    const baseUrl = this.safeBaseUrl();

    const res = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.headers(),
      },
      body: JSON.stringify({
        scene,
        settings: {
          width: options.width ?? 1280,
          height: options.height ?? 720,
          samples: options.samples ?? 8,
          backend: options.backend ?? 'auto',
          format: options.format ?? 'png',
          quality: 92,
          denoise: true,
        },
      }),
    });

    if (!res.ok) {
      const errBody = (await res.text()).slice(0, MAX_ERROR_BODY_CHARS);
      throw new Error(`Colab H100 /render failed (${res.status}): ${errBody}`);
    }

    const data = (await res.json()) as ColabRenderOutput;
    if (options.outputPath) {
      data.savedPath = saveBase64Image(options.outputPath, data.imageBase64);
    }

    return data;
  }
}
