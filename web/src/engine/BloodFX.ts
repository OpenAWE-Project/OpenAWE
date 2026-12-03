import * as THREE from 'three';

/**
 * DuMalEngine — BloodFX + Day 136 Procedural Arterial Fluid Assets & Shaders
 * Combines knowercoder/BloodFX (BloodSplat, BloodSparks, Wet Decals) and
 * Connor GameDev Day 136 (Stretched Velocity Ribbons, GLSL Alpha-Erosion Liquid Bursts,
 * Sobel Normal-Mapped Viscous Decals, and Triplanar PBR Mesh Blood-Soaking).
 * Includes headless DataTexture fallbacks so unit tests run cleanly in Node/SSR.
 */

export interface BloodDecalTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
}

function createHeadlessTexture(r: number, g: number, b: number, a = 255, srgb = true): THREE.DataTexture {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createBloodDecalTextures(): BloodDecalTextures {
  if (typeof document === 'undefined') {
    return {
      map: createHeadlessTexture(96, 4, 8, 255, true),
      normalMap: createHeadlessTexture(128, 128, 255, 255, false),
    };
  }

  const S = 512;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const ctx = cv.getContext('2d');

  const hCv = document.createElement('canvas');
  hCv.width = S;
  hCv.height = S;
  const hCtx = hCv.getContext('2d');

  if (!ctx || !hCtx) {
    return {
      map: createHeadlessTexture(96, 4, 8, 255, true),
      normalMap: createHeadlessTexture(128, 128, 255, 255, false),
    };
  }

  hCtx.fillStyle = '#000';
  hCtx.fillRect(0, 0, S, S);

  let seed = 429166;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const drawBlob = (cx: number, cy: number, rx: number, ry: number, rot: number, alpha: number, heightVal: number) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    const g = ctx.createRadialGradient(0, 0, Math.min(rx, ry) * 0.12, 0, 0, Math.max(rx, ry));
    g.addColorStop(0, `rgba(74, 2, 5, ${alpha})`);
    g.addColorStop(0.58, `rgba(116, 5, 9, ${alpha * 0.96})`);
    g.addColorStop(0.84, `rgba(62, 1, 4, ${alpha * 0.82})`);
    g.addColorStop(1, 'rgba(35, 0, 2, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    hCtx.save();
    hCtx.translate(cx, cy);
    hCtx.rotate(rot);
    const hg = hCtx.createRadialGradient(0, 0, 0, 0, 0, Math.max(rx, ry));
    const v = Math.round(heightVal * 255);
    hg.addColorStop(0, `rgba(${v},${v},${v},1)`);
    hg.addColorStop(0.72, `rgba(${Math.round(v * 0.82)},${Math.round(v * 0.82)},${Math.round(v * 0.82)},0.9)`);
    hg.addColorStop(0.92, `rgba(${Math.round(v * 0.35)},${Math.round(v * 0.35)},${Math.round(v * 0.35)},0.5)`);
    hg.addColorStop(1, 'rgba(0,0,0,0)');
    hCtx.fillStyle = hg;
    hCtx.beginPath();
    hCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    hCtx.fill();
    hCtx.restore();
  };

  drawBlob(256, 256, 118, 102, 0.35, 0.98, 0.95);
  for (let i = 0; i < 18; i++) {
    const a = rnd() * Math.PI * 2;
    const d = 28 + rnd() * 72;
    drawBlob(256 + Math.cos(a) * d, 256 + Math.sin(a) * d, 26 + rnd() * 44, 22 + rnd() * 38, a, 0.94, 0.85);
  }

  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2 + (rnd() - 0.5) * 0.25;
    const len = 75 + rnd() * 115;
    const steps = 6;
    for (let s = 0; s < steps; s++) {
      const u = s / (steps - 1);
      const dist = 70 + u * len;
      const w = (1 - u * 0.72) * (10 + rnd() * 12);
      drawBlob(256 + Math.cos(a) * dist, 256 + Math.sin(a) * dist, w * 1.65, w * 0.65, a, 0.90 - u * 0.15, 0.72 - u * 0.3);
    }
  }

  for (let i = 0; i < 75; i++) {
    const a = rnd() * Math.PI * 2;
    const d = 128 + rnd() * 112;
    const rx = 2.5 + rnd() * 8.5;
    const ry = rx * (1.3 + rnd() * 2.2);
    drawBlob(256 + Math.cos(a) * d, 256 + Math.sin(a) * d, ry, rx, a, 0.88, 0.65);
  }

  const hData = hCtx.getImageData(0, 0, S, S).data;
  const nCv = document.createElement('canvas');
  nCv.width = S;
  nCv.height = S;
  const nCtx = nCv.getContext('2d')!;
  const nImg = nCtx.createImageData(S, S);
  const nd = nImg.data;
  const hAt = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(S - 1, x));
    const cy = Math.max(0, Math.min(S - 1, y));
    return hData[(cy * S + cx) * 4] / 255;
  };
  const strength = 4.2;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const tl = hAt(x - 1, y - 1), t = hAt(x, y - 1), tr = hAt(x + 1, y - 1);
      const l = hAt(x - 1, y), r = hAt(x + 1, y);
      const bl = hAt(x - 1, y + 1), b = hAt(x, y + 1), br = hAt(x + 1, y + 1);
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      // CanvasTexture rows are flipped on upload, so +v points toward row 0.
      let nx = -dx * strength;
      let ny = dy * strength;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv;
      ny *= inv;
      nz *= inv;
      const idx = (y * S + x) * 4;
      nd[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      nd[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      nd[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      nd[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new THREE.CanvasTexture(cv);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  map.needsUpdate = true;

  const normalMap = new THREE.CanvasTexture(nCv);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.anisotropy = 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

export function createBloodBurstSheetTex(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createHeadlessTexture(135, 8, 12, 255, true);
  }
  const S = 256;
  const cv = document.createElement('canvas');
  cv.width = S;
  cv.height = S;
  const ctx = cv.getContext('2d');
  if (!ctx) return createHeadlessTexture(135, 8, 12, 255, true);

  let seed = 881723;
  const rnd = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const core = ctx.createRadialGradient(128, 128, 6, 128, 128, 118);
  core.addColorStop(0, 'rgba(155, 8, 14, 1.0)');
  core.addColorStop(0.45, 'rgba(118, 4, 9, 0.85)');
  core.addColorStop(0.78, 'rgba(72, 2, 5, 0.35)');
  core.addColorStop(1, 'rgba(40, 0, 2, 0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(128, 128, 118, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2 + (rnd() - 0.5) * 0.22;
    const len = 45 + rnd() * 72;
    const w = 5 + rnd() * 14;
    ctx.save();
    ctx.translate(128 + Math.cos(a) * (len * 0.48), 128 + Math.sin(a) * (len * 0.48));
    ctx.rotate(a);
    const fg = ctx.createRadialGradient(0, 0, 1, 0, 0, len * 0.56);
    fg.addColorStop(0, `rgba(148, 8, 12, ${0.72 + rnd() * 0.28})`);
    fg.addColorStop(0.65, `rgba(92, 3, 6, ${0.42 + rnd() * 0.25})`);
    fg.addColorStop(1, 'rgba(40, 0, 2, 0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.ellipse(0, 0, len * 0.56, w, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  for (let i = 0; i < 60; i++) {
    const a = rnd() * Math.PI * 2;
    const d = 40 + rnd() * 82;
    const r = 2 + rnd() * 6.5;
    ctx.fillStyle = `rgba(135, 6, 10, ${0.45 + rnd() * 0.5})`;
    ctx.beginPath();
    ctx.arc(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export const FLUID_BURST_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const FLUID_BURST_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uErosion;
  uniform float uOpacity;
  uniform float uSeed;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    vec4 tex = texture2D(uMap, vUv);
    float n = vnoise(vUv * 8.5 + vec2(uSeed * 3.7, uSeed * 7.1)) * 0.65
            + vnoise(vUv * 19.0 - vec2(uSeed * 5.3, 1.9)) * 0.35;
    float fluidMask = tex.a * (0.58 + n * 0.62);
    float alpha = smoothstep(uErosion, uErosion + 0.16, fluidMask) * uOpacity;
    if (alpha < 0.015) discard;

    float rim = 1.0 - smoothstep(uErosion, uErosion + 0.22, fluidMask);
    vec3 darkArterial = vec3(0.22, 0.008, 0.014);
    vec3 wetCrimson = vec3(0.58, 0.024, 0.032);
    vec3 col = mix(darkArterial, wetCrimson, rim * 0.75 + tex.r * 0.35);
    gl_FragColor = vec4(col, alpha);
  }
`;

export function createFluidBurstMaterial(burstTex: THREE.Texture, seed = 0): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: burstTex },
      uErosion: { value: 0.05 },
      uOpacity: { value: 0.95 },
      uSeed: { value: seed },
    },
    vertexShader: FLUID_BURST_VERT,
    fragmentShader: FLUID_BURST_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  });
}

/**
 * Injects dynamic organic blood splatter & glossy wet arterial soaking directly into
 * any character or weapon MeshStandardMaterial / MeshPhysicalMaterial (`uBloodLevel` 0.0 -> 1.0).
 */
export function patchBloodStainMaterial(
  mat: THREE.Material | null | undefined,
  bloodUniform: { value: number }
): void {
  if (!mat || mat.userData?.bloodPatched) return;
  mat.userData = mat.userData || {};
  mat.userData.bloodPatched = true;
  mat.userData.bloodUniform = bloodUniform;

  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    shader.uniforms.uBloodLevel = bloodUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBloodLocalPos;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBloodLocalPos = position;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uBloodLevel;
        varying vec3 vBloodLocalPos;
        float bfxHash(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float bfxNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(bfxHash(i + vec3(0,0,0)), bfxHash(i + vec3(1,0,0)), f.x),
                mix(bfxHash(i + vec3(0,1,0)), bfxHash(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(bfxHash(i + vec3(0,0,1)), bfxHash(i + vec3(1,0,1)), f.x),
                mix(bfxHash(i + vec3(0,1,1)), bfxHash(i + vec3(1,1,1)), f.x), f.y), f.z
          );
        }`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float bStainMask = 0.0;
        if (uBloodLevel > 0.01) {
          vec3 bp = vBloodLocalPos * 6.5;
          float bn = bfxNoise(bp) * 0.58 + bfxNoise(bp * 2.7 + 4.1) * 0.28 + bfxNoise(bp * 6.1 - 2.3) * 0.14;
          float bThresh = mix(0.84, 0.22, clamp(uBloodLevel, 0.0, 1.0));
          bStainMask = smoothstep(bThresh, bThresh + 0.14, bn) * clamp(uBloodLevel * 1.25, 0.0, 1.0);
          vec3 wetBloodCol = mix(vec3(0.28, 0.008, 0.014), vec3(0.11, 0.003, 0.005), smoothstep(0.5, 0.9, bn));
          diffuseColor.rgb = mix(diffuseColor.rgb, wetBloodCol, bStainMask * 0.92);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        if (bStainMask > 0.01) {
          roughnessFactor = mix(roughnessFactor, 0.09, bStainMask);
        }`
      );
  };
  mat.customProgramCacheKey = () => 'dumal-bloodstain-v2';
  mat.needsUpdate = true;
}
