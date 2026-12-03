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
    this.baseUrl = baseUrl.trim().replace(/\/+$/, '');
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

  async health(): Promise<Record<string, unknown>> {
    if (!this.baseUrl) {
      throw new Error(
        'Colab H100 URL not configured. Set DUMAL_COLAB_URL or call dumal_colab_configure first.'
      );
    }
    const res = await fetch(`${this.baseUrl}/health`, { headers: this.headers() });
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
    if (!this.baseUrl) {
      throw new Error(
        'Colab H100 URL not configured. Set DUMAL_COLAB_URL or call dumal_colab_configure first.'
      );
    }

    const res = await fetch(`${this.baseUrl}/render`, {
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
      const errBody = await res.text();
      throw new Error(`Colab H100 /render failed (${res.status}): ${errBody}`);
    }

    const data = (await res.json()) as ColabRenderOutput;
    if (options.outputPath) {
      const targetPath = path.resolve(options.outputPath);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, Buffer.from(data.imageBase64, 'base64'));
      data.savedPath = targetPath;
    }

    return data;
  }
}
