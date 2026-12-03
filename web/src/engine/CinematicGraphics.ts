import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/**
 * DuMalEngine — Cinematic Post-Processing, Wet Weather Surfaces, Volumetric Optics & Vehicle VFX
 * Unifies:
 * 1. `DuMalCinematicShader` & `createCinematicPass` (35mm optical halation, nocturnal split-toning,
 *    speed-reactive chromatic aberration & vignette, lightning wash, anti-banding film grain)
 * 2. `createWetRoadMaterial` & `updateWetRoadMaterial` (PBR clearcoat mirror puddles, lane wheel ruts,
 *    dynamic rain ripple rings)
 * 3. `createVolumetricHeadlights` & `createHarriesFlashlightRig` (Fresnel volumetric cones + lens flares)
 * 4. `createWetTireSpray`, `createExhaustSmokeSystem`, `createRealisticDustSystem` (GPU attribute buffers
 *    with active-particle dirty tracking so idle buffers cost 0 WebGL uploads)
 * 5. `createLightningShadowRig` & `createDuMalRuntimeBridge` (Colab H100 + MCP WebSocket live bridge)
 */

export type GraphicsPresetId = 'cinema' | 'ultra' | 'balanced';

export interface GraphicsPreset {
  id: GraphicsPresetId;
  label: string;
  maxPixelRatio: number;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  halation: number;
  vignette: number;
  chromatic: number;
  grain: number;
  contrast: number;
  saturation: number;
  volumetricIntensity: number;
  puddleStrength: number;
  sprayEnabled: boolean;
  lightningShadows: boolean;
  exposureOffset: number;
}

export const GRAPHICS_PRESETS: Record<GraphicsPresetId, GraphicsPreset> = {
  cinema: {
    id: 'cinema',
    label: 'Cinema',
    maxPixelRatio: 2,
    bloomStrength: 0.2,
    bloomRadius: 0.42,
    bloomThreshold: 0.92,
    halation: 0.08,
    vignette: 0.3,
    chromatic: 0.001,
    grain: 0.016,
    contrast: 1.07,
    saturation: 1.1,
    volumetricIntensity: 0.85,
    puddleStrength: 1.0,
    sprayEnabled: true,
    lightningShadows: true,
    exposureOffset: 0.0,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    maxPixelRatio: 1.75,
    bloomStrength: 0.16,
    bloomRadius: 0.38,
    bloomThreshold: 0.95,
    halation: 0.05,
    vignette: 0.22,
    chromatic: 0.0006,
    grain: 0.012,
    contrast: 1.04,
    saturation: 1.06,
    volumetricIntensity: 0.72,
    puddleStrength: 0.85,
    sprayEnabled: true,
    lightningShadows: false,
    exposureOffset: 0.0,
  },
  balanced: {
    id: 'balanced',
    label: 'Desempenho',
    maxPixelRatio: 1.25,
    bloomStrength: 0.12,
    bloomRadius: 0.35,
    bloomThreshold: 0.98,
    halation: 0.02,
    vignette: 0.12,
    chromatic: 0.0,
    grain: 0.0,
    contrast: 1.0,
    saturation: 1.0,
    volumetricIntensity: 0.45,
    puddleStrength: 0.5,
    sprayEnabled: false,
    lightningShadows: false,
    exposureOffset: 0.0,
  },
};

function createHeadlessRGBA(r: number, g: number, b: number, a: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSoftRadialDustTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createHeadlessRGBA(235, 240, 250, 180);
  }
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const ctx = cv.getContext('2d');
  if (!ctx) return createHeadlessRGBA(235, 240, 250, 180);

  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(255, 250, 242, 0.85)');
  g.addColorStop(0.4, 'rgba(230, 224, 218, 0.38)');
  g.addColorStop(0.78, 'rgba(200, 196, 192, 0.10)');
  g.addColorStop(1, 'rgba(180, 180, 180, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createSmokePuffTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createHeadlessRGBA(225, 234, 246, 160);
  }
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 128;
  const ctx = cv.getContext('2d');
  if (!ctx) return createHeadlessRGBA(225, 234, 246, 160);

  const lobes: Array<[number, number, number, number]> = [
    [64, 64, 58, 0.28],
    [52, 58, 42, 0.22],
    [78, 60, 40, 0.2],
    [60, 76, 38, 0.18],
    [72, 50, 36, 0.18],
  ];
  for (const [cx, cy, r, a] of lobes) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(245, 248, 255, ${a})`);
    g.addColorStop(0.35, `rgba(225, 234, 246, ${a * 0.55})`);
    g.addColorStop(0.7, `rgba(195, 208, 226, ${a * 0.16})`);
    g.addColorStop(1, 'rgba(180, 195, 215, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createFlashlightFlareTex(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createHeadlessRGBA(220, 242, 255, 210);
  }
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 64;
  const ctx = cv.getContext('2d');
  if (!ctx) return createHeadlessRGBA(220, 242, 255, 210);

  const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
  g.addColorStop(0, 'rgba(240, 250, 255, 0.95)');
  g.addColorStop(0.35, 'rgba(195, 230, 255, 0.42)');
  g.addColorStop(1, 'rgba(150, 205, 255, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================
//  1. DuMalEngine Cinematic Post-Processing Pass
// ============================================================
export const DuMalCinematicShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTime: { value: 0 },
    uSpeedFactor: { value: 0 },
    uFlash: { value: 0 },
    uRain: { value: 0.3 },
    uHalation: { value: 0.42 },
    uVignette: { value: 0.3 },
    uChromatic: { value: 0.0012 },
    uGrain: { value: 0.018 },
    uContrast: { value: 1.07 },
    uSaturation: { value: 1.12 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uSpeedFactor;
    uniform float uFlash;
    uniform float uRain;
    uniform float uHalation;
    uniform float uVignette;
    uniform float uChromatic;
    uniform float uGrain;
    uniform float uContrast;
    uniform float uSaturation;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    vec3 sampleBright(vec2 uv) {
      vec3 c = texture2D(tDiffuse, clamp(uv, vec2(0.001), vec2(0.999))).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      float mask = smoothstep(0.88, 1.38, l);
      return c * mask;
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float dist = length(centered);

      float ca = uChromatic * (0.4 + uSpeedFactor * 1.6 + uFlash * 0.6) * smoothstep(0.18, 0.78, dist);
      vec2 dir = dist > 0.0001 ? centered / dist : vec2(0.0);
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + dir * ca).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - dir * ca).b;

      if (uHalation > 0.01) {
        vec2 texel = 1.0 / max(uResolution, vec2(1.0));
        float spread = (4.5 + uRain * 2.5);
        vec3 halo = vec3(0.0);
        halo += sampleBright(vUv + vec2( spread,  0.0) * texel) * 0.12;
        halo += sampleBright(vUv + vec2(-spread,  0.0) * texel) * 0.12;
        halo += sampleBright(vUv + vec2( 0.0,  spread) * texel) * 0.10;
        halo += sampleBright(vUv + vec2( 0.0, -spread) * texel) * 0.10;
        halo += sampleBright(vUv + vec2( spread * 0.75,  spread * 0.75) * texel) * 0.09;
        halo += sampleBright(vUv + vec2(-spread * 0.75,  spread * 0.75) * texel) * 0.09;
        halo += sampleBright(vUv + vec2( spread * 0.75, -spread * 0.75) * texel) * 0.09;
        halo += sampleBright(vUv + vec2(-spread * 0.75, -spread * 0.75) * texel) * 0.09;
        float wideX = spread * 2.6;
        float wideY = spread * 1.9;
        halo += sampleBright(vUv + vec2( wideX,  0.0) * texel) * 0.06;
        halo += sampleBright(vUv + vec2(-wideX,  0.0) * texel) * 0.06;
        halo += sampleBright(vUv + vec2( 0.0,  wideY) * texel) * 0.04;
        halo += sampleBright(vUv + vec2( 0.0, -wideY) * texel) * 0.04;
        col += halo * vec3(1.08, 0.98, 0.92) * uHalation;
      }

      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      vec3 shadowTint = vec3(0.92, 0.98, 1.09);
      vec3 highlightTint = vec3(1.06, 1.01, 0.94);
      float hlWeight = smoothstep(0.18, 0.85, lum);
      col *= mix(shadowTint, highlightTint, hlWeight);

      col = max(vec3(0.0), (col - 0.5) * uContrast + 0.5);
      float l2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l2), col, uSaturation);

      col += vec3(0.06, 0.09, 0.16) * uFlash * (0.4 + uRain * 0.6);

      float vigStrength = uVignette + uSpeedFactor * 0.14;
      float vig = 1.0 - smoothstep(0.36, 0.96, dist) * vigStrength;
      col *= vig;

      if (uGrain > 0.0001) {
        float g = (hash12(vUv * 1200.0 + fract(uTime * 17.3)) - 0.5) * uGrain;
        col += g * (1.0 - hlWeight * 0.5);
      }

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};

export function createCinematicPass(): ShaderPass {
  return new ShaderPass(DuMalCinematicShader);
}

// ============================================================
//  2. Wet Asphalt Puddles & Rain Ripples Shader Injection
// ============================================================
export function createWetRoadMaterial(
  roadMaps: THREE.MeshPhysicalMaterialParameters = {},
  baseColor: THREE.ColorRepresentation = 0x24262b
): THREE.MeshPhysicalMaterial {
  const uniforms = {
    uWetness: { value: 0.45 },
    uRain: { value: 0.3 },
    uTime: { value: 0 },
    uPuddleStrength: { value: 1.0 },
  };

  const mat = new THREE.MeshPhysicalMaterial({
    color: baseColor,
    ...roadMaps,
    roughness: 0.82,
    metalness: 0.04,
    clearcoat: 0.55,
    clearcoatRoughness: 0.22,
    reflectivity: 0.85,
    envMapIntensity: 1.55,
    normalScale: new THREE.Vector2(0.75, 0.75),
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uRain = uniforms.uRain;
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uPuddleStrength = uniforms.uPuddleStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vDuMalWorldPos;
        varying vec2 vDuMalRoadUv;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 dmWp = modelMatrix * vec4(transformed, 1.0);
        vDuMalWorldPos = dmWp.xyz;
        vDuMalRoadUv = uv;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWetness;
        uniform float uRain;
        uniform float uTime;
        uniform float uPuddleStrength;
        varying vec3 vDuMalWorldPos;
        varying vec2 vDuMalRoadUv;

        float dmHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float dmNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(dmHash(i), dmHash(i + vec2(1.0, 0.0)), u.x),
            mix(dmHash(i + vec2(0.0, 1.0)), dmHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float dmFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 3; i++) {
            v += a * dmNoise(p);
            p = p * 2.07 + vec2(11.3, 4.7);
            a *= 0.5;
          }
          return v;
        }
        float dmRipple(vec2 wp, float t) {
          vec2 cell = floor(wp * 1.4);
          vec2 f = fract(wp * 1.4) - 0.5;
          float h = dmHash(cell);
          float phase = fract(t * 1.45 + h * 7.0);
          float d = length(f);
          float ring = sin((d - phase * 0.48) * 34.0) * exp(-d * 6.0) * (1.0 - phase);
          return ring * (1.0 - smoothstep(0.02, 0.45, abs(d - phase * 0.42)));
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float dmPuddleNoise = dmFbm(vDuMalWorldPos.xz * 0.085);
        float dmLaneRut = exp(-pow((abs(vDuMalRoadUv.x - 0.5) - 0.24) * 6.5, 2.0));
        float dmPuddleRaw = dmPuddleNoise + dmLaneRut * 0.22;
        float dmThreshold = mix(0.76, 0.28, clamp(uWetness, 0.0, 1.0));
        float dmPuddleMask = smoothstep(dmThreshold, dmThreshold + 0.14, dmPuddleRaw) * clamp(uWetness * 1.35, 0.0, 1.0) * uPuddleStrength;
        roughnessFactor = mix(roughnessFactor, 0.03, dmPuddleMask);
        diffuseColor.rgb *= mix(1.0, 0.52, dmPuddleMask * 0.9);`
      )
      .replace(
        '#include <clearcoat_normal_fragment_maps>',
        `#include <clearcoat_normal_fragment_maps>
        #ifdef USE_CLEARCOAT
          if (uRain > 0.05 && uPuddleStrength > 0.1) {
            float r1 = dmRipple(vDuMalWorldPos.xz, uTime);
            float r2 = dmRipple(vDuMalWorldPos.xz + vec2(3.7, 9.1), uTime * 1.17 + 0.37);
            float rip = (r1 + r2) * uRain * uWetness * 0.075 * uPuddleStrength;
            clearcoatNormal = normalize(clearcoatNormal + vec3(rip, 0.0, rip * 0.85));
          }
        #endif`
      );
  };

  mat.customProgramCacheKey = () => 'dumal-wet-puddle-asphalt-v2';
  mat.userData.dumalUniforms = uniforms;
  return mat;
}

export interface WetRoadUpdateParams {
  wetness: number;
  rain: number;
  time: number;
  puddleStrength?: number;
}

export function updateWetRoadMaterial(mat: THREE.MeshPhysicalMaterial | null | undefined, params: WetRoadUpdateParams): void {
  const u = mat?.userData?.dumalUniforms;
  if (!mat || !u) return;
  const { wetness, rain, time, puddleStrength = 1.0 } = params;
  u.uWetness.value = wetness;
  u.uRain.value = rain;
  u.uTime.value = time;
  u.uPuddleStrength.value = puddleStrength;
  mat.clearcoat = 0.35 + wetness * 0.65 * puddleStrength;
  mat.clearcoatRoughness = Math.max(0.03, 0.32 - wetness * 0.28);
  mat.envMapIntensity = 1.45 + wetness * 1.85 * puddleStrength;
}

// ============================================================
//  3. Volumetric Headlight Beams & Handheld Tactical Flashlight
// ============================================================
const VOLUMETRIC_BEAM_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewPos = -mvPos.xyz;
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VOLUMETRIC_BEAM_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewPos;

  void main() {
    vec3 viewDir = normalize(vViewPos);
    float edgeFade = pow(clamp(abs(dot(normalize(vNormalView), viewDir)), 0.0, 1.0), 1.8);
    float farFade = smoothstep(0.0, 0.85, vUv.y);
    float nearFade = 1.0 - smoothstep(0.92, 1.0, vUv.y);
    float alpha = clamp(edgeFade * farFade * nearFade * uIntensity, 0.0, 0.45);
    vec3 beamColor = max(uColor * (1.1 + farFade * 0.45), vec3(0.0));
    gl_FragColor = vec4(beamColor, alpha);
  }
`;

export interface VolumetricHeadlightsOptions {
  isMoto?: boolean;
  halfWid: number;
  minZ: number;
  maxZ: number;
  flareTexture?: THREE.Texture;
}

export interface VolumetricHeadlightsHandle {
  group: THREE.Group;
  update: (state: { daylight: number; rain: number; braking: boolean; volumetricScale?: number }) => void;
  dispose: () => void;
}

export function createVolumetricHeadlights(options: VolumetricHeadlightsOptions): VolumetricHeadlightsHandle {
  const { isMoto = false, halfWid, minZ, maxZ, flareTexture } = options;
  const group = new THREE.Group();
  group.name = 'dumal-volumetric-lights';

  const beamMat = new THREE.ShaderMaterial({
    vertexShader: VOLUMETRIC_BEAM_VERT,
    fragmentShader: VOLUMETRIC_BEAM_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color('#ffe5b8') },
      uIntensity: { value: 0.14 },
    },
  });

  const beamLength = 22;
  const beamGeo = new THREE.CylinderGeometry(0.14, 3.2, beamLength, 20, 1, true);
  beamGeo.translate(0, -beamLength * 0.5, 0);
  beamGeo.rotateX(Math.PI / 2);

  const ownsFlareTex = !flareTexture;
  const flareTex = flareTexture ?? createSoftRadialDustTexture();
  const flareMat = new THREE.SpriteMaterial({
    map: flareTex,
    color: 0xfff0cc,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const sides = isMoto ? [0] : [-1, 1];
  const lensY = isMoto ? 0.9 : 0.66;
  const lensZ = minZ + 0.12;

  for (const side of sides) {
    const x = side * halfWid * 0.65;
    const cone = new THREE.Mesh(beamGeo, beamMat);
    cone.position.set(x, lensY, lensZ);
    cone.rotation.x = -0.045;
    cone.rotation.y = side * -0.025;
    cone.renderOrder = 4;
    group.add(cone);

    const flare = new THREE.Sprite(flareMat);
    flare.position.set(x, lensY, lensZ - 0.08);
    flare.scale.set(0.42, 0.32, 1);
    flare.renderOrder = 5;
    group.add(flare);
  }

  const tailMat = new THREE.SpriteMaterial({
    map: flareTex,
    color: 0xff2814,
    transparent: true,
    opacity: 0.22,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const tailHalo = new THREE.Sprite(tailMat);
  tailHalo.position.set(0, 0.78, maxZ + 0.2);
  tailHalo.scale.set(isMoto ? 1.1 : 2.1, 0.85, 1);
  tailHalo.renderOrder = 4;
  group.add(tailHalo);

  function update({ daylight, rain, braking, volumetricScale = 1.0 }: { daylight: number; rain: number; braking: boolean; volumetricScale?: number }): void {
    const night = (1 - daylight) ** 2;
    const fogBoost = 0.65 + rain * 0.6;
    const active = night * volumetricScale;
    group.visible = active > 0.02;
    beamMat.uniforms.uIntensity.value = 0.062 * active * fogBoost;
    flareMat.opacity = 0.22 * active;
    tailMat.opacity = (braking ? 0.42 : 0.18) * active * (0.75 + rain * 0.35);
    const tailScale = braking ? 1.22 : 1.0;
    tailHalo.scale.set((isMoto ? 1.1 : 2.1) * tailScale, 0.85 * tailScale, 1);
  }

  function dispose(): void {
    beamGeo.dispose();
    beamMat.dispose();
    flareMat.dispose();
    tailMat.dispose();
    if (ownsFlareTex) flareTex.dispose();
  }

  return { group, update, dispose };
}

export interface HarriesFlashlightRig {
  group: THREE.Group;
  spot: THREE.SpotLight;
  cone: THREE.Mesh<THREE.ConeGeometry, THREE.ShaderMaterial>;
  coneMat: THREE.ShaderMaterial;
  lens: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  flare: THREE.Sprite;
  fill: THREE.PointLight;
  setEnabled: (on: boolean, rain?: number, aiming?: number) => void;
  dispose: () => void;
}

/**
 * Handheld Tactical Flashlight (RE2R / RE4R Harries Technique) with SpotLight shadow caster,
 * Fresnel volumetric beam cone (strictly ascending smoothstep for Apple Metal safety), and subtle lens flare.
 */
export function createHarriesFlashlightRig(): HarriesFlashlightRig {
  const group = new THREE.Group();
  group.name = 'DuMalHarriesFlashlight';

  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x181c22, roughness: 0.34, metalness: 0.85 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.019, 0.19, 10), bodyMat);
  body.rotation.x = Math.PI / 2;
  const bezel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.018, 0.045, 12), bodyMat);
  bezel.rotation.x = Math.PI / 2;
  bezel.position.z = -0.105;
  const lensMat = new THREE.MeshBasicMaterial({ color: 0xe6f4ff });
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.021, 12), lensMat);
  lens.position.z = -0.129;
  lens.rotation.y = Math.PI;

  const flareTex = createFlashlightFlareTex();
  const flareMat = new THREE.SpriteMaterial({
    map: flareTex,
    color: 0xd0ecff,
    transparent: true,
    opacity: 0.48,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flare = new THREE.Sprite(flareMat);
  flare.position.set(0, 0, -0.145);
  flare.scale.set(0.14, 0.14, 1);
  group.add(body, bezel, lens, flare);

  const spot = new THREE.SpotLight(0xdceeff, 22, 72, 0.36, 0.62, 1.62);
  spot.position.set(0, 0, -0.13);
  spot.castShadow = true;
  spot.shadow.mapSize.set(1024, 1024);
  spot.shadow.camera.near = 0.35;
  spot.shadow.camera.far = 65;
  spot.shadow.bias = -0.0005;
  const target = new THREE.Object3D();
  target.position.set(0, -0.25, -22);
  spot.target = target;
  group.add(spot, target);

  const coneLen = 14.5;
  const coneGeo = new THREE.ConeGeometry(2.35, coneLen, 24, 1, true);
  coneGeo.translate(0, -coneLen / 2, 0);
  coneGeo.rotateX(Math.PI / 2);
  const coneMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color('#cde6ff') },
      uIntensity: { value: 0.14 },
    },
    vertexShader: VOLUMETRIC_BEAM_VERT,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        float distFade = pow(clamp(vUv.y, 0.0, 1.0), 1.85);
        float nearFade = 1.0 - smoothstep(0.92, 1.0, vUv.y);
        vec3 n = normalize(vNormalView);
        vec3 v = normalize(vViewPos);
        float edge = pow(abs(dot(n, v)), 1.7);
        float alpha = distFade * nearFade * edge * uIntensity;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.position.set(0, 0, -0.14);
  cone.renderOrder = 5;
  group.add(cone);

  const fill = new THREE.PointLight(0xcde4ff, 0.85, 5.2, 1.8);
  fill.position.set(0, 0.12, -0.32);
  group.add(fill);

  return {
    group,
    spot,
    cone,
    coneMat,
    lens,
    flare,
    fill,
    setEnabled(on: boolean, rain = 0.25, aiming = 0): void {
      spot.intensity = on ? 22 + aiming * 12 : 0;
      spot.angle = 0.36 - aiming * 0.09;
      cone.visible = on;
      coneMat.uniforms.uIntensity.value = on ? 0.055 + rain * 0.045 + aiming * 0.03 : 0;
      lens.visible = on;
      flare.visible = on;
      fill.intensity = on ? 0.55 : 0;
    },
    dispose(): void {
      body.geometry.dispose();
      bezel.geometry.dispose();
      bodyMat.dispose();
      lens.geometry.dispose();
      lensMat.dispose();
      flareTex.dispose();
      flareMat.dispose();
      coneGeo.dispose();
      coneMat.dispose();
    },
  };
}

// ============================================================
//  4. Rear-Tire Wet Asphalt Water Spray System
// ============================================================
export interface WetTireSprayUpdateState {
  pos: THREE.Vector3;
  yaw: number;
  halfWid: number;
  speedAbs: number;
  wetness: number;
  surface: string;
  braking: boolean;
  enabled: boolean;
}

export function createWetTireSpray(scene: THREE.Scene, customTexture?: THREE.Texture) {
  const count = 180;
  const positions = new Float32Array(count * 3).fill(-1000);
  const vel = new Float32Array(count * 3);
  const life = new Float32Array(count);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const ownsTex = !customTexture;
  const tex = customTexture ?? createSoftRadialDustTexture();
  const mat = new THREE.PointsMaterial({
    color: 0x8ea8c6,
    size: 1.55,
    map: tex,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    blending: THREE.NormalBlending,
    sizeAttenuation: true,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'dumal-wet-tire-spray';
  points.frustumCulled = false;
  scene.add(points);

  let cursor = 0;
  let carry = 0;
  const baseColor = new THREE.Color('#7f9ab8');
  const brakeTint = new THREE.Color('#c85a54');

  function emit(pos: THREE.Vector3, yaw: number, halfWid: number, speedAbs: number, braking: boolean): void {
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);

    for (const side of [-1, 1]) {
      const i = cursor;
      cursor = (cursor + 1) % count;
      const lat = side * halfWid * 0.78;
      positions[i * 3] = pos.x - fx * 1.9 + rx * lat + (Math.random() - 0.5) * 0.35;
      positions[i * 3 + 1] = 0.18 + Math.random() * 0.25;
      positions[i * 3 + 2] = pos.z - fz * 1.9 + rz * lat + (Math.random() - 0.5) * 0.35;

      const spraySpeed = Math.min(14, speedAbs * 0.35);
      vel[i * 3] = -fx * spraySpeed + rx * side * (0.6 + Math.random() * 1.1);
      vel[i * 3 + 1] = 0.9 + Math.random() * 1.9 * Math.min(1.5, speedAbs / 24);
      vel[i * 3 + 2] = -fz * spraySpeed + rz * side * (0.6 + Math.random() * 1.1);
      life[i] = 0.42 + Math.random() * 0.48;
    }

    mat.color.copy(baseColor).lerp(brakeTint, braking ? 0.55 : 0.22);
  }

  function update(dt: number, state: WetTireSprayUpdateState): void {
    const { pos, yaw, halfWid, speedAbs, wetness, surface, braking, enabled } = state;
    points.visible = enabled && wetness > 0.15;
    if (!points.visible) return;

    let dirty = false;
    if (surface === 'asphalt' && speedAbs > 6.5) {
      carry += dt * Math.min(64, (speedAbs - 6) * 2.4) * Math.max(0.35, wetness);
      while (carry >= 1) {
        carry -= 1;
        emit(pos, yaw, halfWid, speedAbs, braking);
        dirty = true;
      }
    }

    mat.opacity = 0.34 * Math.min(1, wetness * 1.45);
    for (let i = 0; i < count; i++) {
      if (life[i] <= 0) continue;
      dirty = true;
      life[i] -= dt;
      positions[i * 3] += vel[i * 3] * dt;
      positions[i * 3 + 1] += vel[i * 3 + 1] * dt;
      positions[i * 3 + 2] += vel[i * 3 + 2] * dt;
      vel[i * 3 + 1] -= 1.8 * dt;
      if (life[i] <= 0) positions[i * 3 + 1] = -1000;
    }
    if (dirty) {
      geo.attributes.position.needsUpdate = true;
    }
  }

  function dispose(): void {
    scene.remove(points);
    geo.dispose();
    mat.dispose();
    if (ownsTex) tex.dispose();
  }

  return { update, dispose };
}

// ============================================================
//  4b. Realistic V8 Twin-Tailpipe Exhaust Smoke System
// ============================================================
const EXHAUST_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRot;
  attribute float aHeat;
  varying float vAlpha;
  varying float vRot;
  varying float vHeat;

  void main() {
    vAlpha = aAlpha;
    vRot = aRot;
    vHeat = aHeat;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(-mvPos.z, 0.6);
    gl_PointSize = clamp((aSize * 320.0) / dist, 2.0, 220.0);
  }
`;

const EXHAUST_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uCoolColor;
  uniform vec3 uTailColor;
  varying float vAlpha;
  varying float vRot;
  varying float vHeat;

  void main() {
    vec2 centered = gl_PointCoord - 0.5;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 rotUv = vec2(centered.x * c - centered.y * s, centered.x * s + centered.y * c) + 0.5;
    vec4 tex = texture2D(uMap, rotUv);
    float alpha = tex.a * vAlpha;
    if (alpha < 0.004) discard;
    vec3 col = mix(uCoolColor, uTailColor, clamp(vHeat, 0.0, 1.0));
    gl_FragColor = vec4(col, alpha);
  }
`;

export interface ExhaustSmokeUpdateState {
  pos: THREE.Vector3;
  yaw: number;
  rearZ?: number;
  isMoto?: boolean;
  throttle?: number;
  speedAbs?: number;
  braking?: boolean;
  running?: boolean;
}

export function createExhaustSmokeSystem(scene: THREE.Scene) {
  const count = 220;
  const positions = new Float32Array(count * 3).fill(-1000);
  const vel = new Float32Array(count * 3);
  const age = new Float32Array(count);
  const maxLife = new Float32Array(count).fill(1);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);
  const rots = new Float32Array(count);
  const rotVel = new Float32Array(count);
  const heats = new Float32Array(count);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  geo.setAttribute('aRot', new THREE.BufferAttribute(rots, 1));
  geo.setAttribute('aHeat', new THREE.BufferAttribute(heats, 1));

  const map = createSmokePuffTexture();
  const mat = new THREE.ShaderMaterial({
    vertexShader: EXHAUST_VERT,
    fragmentShader: EXHAUST_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uMap: { value: map },
      uCoolColor: { value: new THREE.Color('#7a8ca4') },
      uTailColor: { value: new THREE.Color('#b86862') },
    },
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'dumal-v8-exhaust-smoke';
  points.frustumCulled = false;
  points.renderOrder = 3;
  scene.add(points);

  let cursor = 0;
  let carry = 0;
  let prevX: number | null = null;
  let prevZ: number | null = null;

  function emitOne(p: {
    ox: number;
    oz: number;
    yaw: number;
    rearZ: number;
    pipeSide: number;
    throttle: number;
    speedAbs: number;
    braking: boolean;
  }): void {
    const i = cursor;
    cursor = (cursor + 1) % count;

    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const rx = Math.cos(p.yaw);
    const rz = -Math.sin(p.yaw);

    const latOffset = p.pipeSide * 0.44 + (Math.random() - 0.5) * 0.14;
    const backDist = Math.abs(p.rearZ) + 0.1 + Math.random() * 0.18;

    positions[i * 3] = p.ox - fx * backDist + rx * latOffset;
    positions[i * 3 + 1] = 0.25 + Math.random() * 0.12;
    positions[i * 3 + 2] = p.oz - fz * backDist + rz * latOffset;

    const ejectSpeed = 1.4 + p.throttle * 3.8;
    const wakeSpeed = p.speedAbs * 0.42;
    vel[i * 3] = fx * (wakeSpeed - ejectSpeed) + rx * p.pipeSide * (0.22 + Math.random() * 0.35) + (Math.random() - 0.5) * 0.65;
    vel[i * 3 + 1] = 0.42 + p.throttle * 0.28 + Math.random() * 0.35;
    vel[i * 3 + 2] = fz * (wakeSpeed - ejectSpeed) + rz * p.pipeSide * (0.22 + Math.random() * 0.35) + (Math.random() - 0.5) * 0.65;

    age[i] = 0.001;
    maxLife[i] = 1.05 + Math.random() * 0.65 - Math.min(0.42, p.speedAbs * 0.011);
    sizes[i] = 0.72 + Math.random() * 0.25;
    alphas[i] = 0.0;
    rots[i] = Math.random() * Math.PI * 2;
    rotVel[i] = (Math.random() - 0.5) * 1.4;
    heats[i] = p.braking ? 0.55 : 0.32;
  }

  function update(dt: number, state: ExhaustSmokeUpdateState): void {
    const { pos, yaw, rearZ = 2.45, isMoto = false, throttle = 0, speedAbs = 0, braking = false, running = true } = state;
    let dirty = false;

    if (running) {
      const fromX = prevX ?? pos.x;
      const fromZ = prevZ ?? pos.z;
      const moved = Math.hypot(pos.x - fromX, pos.z - fromZ);
      const timeRate = (18 + throttle * 32) * dt;
      const distRate = moved < 12 ? moved * 2.2 : 0;
      carry += Math.min(8, timeRate + distRate);
      const steps = Math.floor(carry);
      carry -= steps;
      const sides = isMoto ? [0.55] : [-1, 1];
      for (let s = 0; s < steps; s++) {
        const frac = steps > 1 ? s / steps : 1;
        const ox = fromX + (pos.x - fromX) * frac;
        const oz = fromZ + (pos.z - fromZ) * frac;
        for (const side of sides) {
          emitOne({ ox, oz, yaw, rearZ, pipeSide: side, throttle, speedAbs, braking });
          dirty = true;
        }
      }
    }
    prevX = pos.x;
    prevZ = pos.z;

    for (let i = 0; i < count; i++) {
      if (age[i] <= 0) continue;
      dirty = true;
      age[i] += dt;
      const t = age[i] / maxLife[i];
      if (t >= 1) {
        age[i] = 0;
        alphas[i] = 0;
        positions[i * 3 + 1] = -1000;
        continue;
      }

      const drag = Math.exp(-dt * 2.4);
      vel[i * 3] *= drag;
      vel[i * 3 + 2] *= drag;
      vel[i * 3 + 1] = vel[i * 3 + 1] * Math.exp(-dt * 0.75) + 0.32 * dt;

      positions[i * 3] += vel[i * 3] * dt + Math.sin(age[i] * 3.0 + i) * 0.16 * dt;
      positions[i * 3 + 1] += vel[i * 3 + 1] * dt;
      positions[i * 3 + 2] += vel[i * 3 + 2] * dt + Math.cos(age[i] * 2.6 + i) * 0.16 * dt;

      rots[i] += rotVel[i] * dt;
      sizes[i] = 0.78 + t * 2.45;
      const fadeIn = Math.min(1, t / 0.18);
      const fadeOut = (1 - t) * (1 - t);
      alphas[i] = fadeIn * fadeOut * (0.14 + throttle * 0.08);
      heats[i] *= Math.exp(-dt * 2.4);
    }

    if (dirty) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
      geo.attributes.aAlpha.needsUpdate = true;
      geo.attributes.aRot.needsUpdate = true;
      geo.attributes.aHeat.needsUpdate = true;
    }
  }

  function dispose(): void {
    scene.remove(points);
    geo.dispose();
    mat.dispose();
    map.dispose();
  }

  return { update, dispose };
}

// ============================================================
//  4c. Realistic Volumetric Dirt & Dust Plume System
// ============================================================
const DUST_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRot;
  attribute float aWarmth;
  attribute float aDensity;
  varying float vAlpha;
  varying float vRot;
  varying float vWarmth;
  varying float vDensity;

  void main() {
    vAlpha = aAlpha;
    vRot = aRot;
    vWarmth = aWarmth;
    vDensity = aDensity;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(-mvPos.z, 0.7);
    gl_PointSize = clamp((aSize * 370.0) / dist, 2.0, 290.0);
  }
`;

const DUST_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uDryColor;
  uniform vec3 uWetColor;
  uniform vec3 uTailColor;
  uniform float uWetness;
  varying float vAlpha;
  varying float vRot;
  varying float vWarmth;
  varying float vDensity;

  void main() {
    vec2 centered = gl_PointCoord - 0.5;
    float radial = 1.0 - smoothstep(0.26, 0.49, length(centered));
    if (radial <= 0.002) discard;
    float c = cos(vRot);
    float s = sin(vRot);
    vec2 rotUv = vec2(c * centered.x - s * centered.y, s * centered.x + c * centered.y) + 0.5;
    vec4 tex = texture2D(uMap, rotUv);
    float alpha = tex.a * radial * vAlpha;
    if (alpha < 0.004) discard;

    vec3 soil = mix(uDryColor, uWetColor, clamp(uWetness * 0.72, 0.0, 0.78));
    float shade = mix(0.76, 1.14, clamp(1.0 - gl_PointCoord.y * 0.85, 0.0, 1.0));
    vec3 col = soil * shade * mix(0.90, 1.12, vDensity);
    col = mix(col, uTailColor, clamp(vWarmth * 0.52, 0.0, 0.55));
    gl_FragColor = vec4(col, alpha);
  }
`;

function createPebbleTexture(): THREE.Texture {
  if (typeof document === 'undefined') {
    return createHeadlessRGBA(210, 185, 155, 190);
  }
  const pebbleCv = document.createElement('canvas');
  pebbleCv.width = 32;
  pebbleCv.height = 32;
  const pctx = pebbleCv.getContext('2d');
  if (!pctx) return createHeadlessRGBA(210, 185, 155, 190);

  const pg = pctx.createRadialGradient(15, 15, 1, 16, 16, 13);
  pg.addColorStop(0, 'rgba(255, 244, 228, 0.95)');
  pg.addColorStop(0.55, 'rgba(210, 185, 155, 0.65)');
  pg.addColorStop(1, 'rgba(140, 115, 90, 0)');
  pctx.fillStyle = pg;
  pctx.beginPath();
  pctx.ellipse(16, 16, 11, 8.5, 0.45, 0, Math.PI * 2);
  pctx.fill();
  const pebbleTex = new THREE.CanvasTexture(pebbleCv);
  pebbleTex.colorSpace = THREE.SRGBColorSpace;
  pebbleTex.needsUpdate = true;
  return pebbleTex;
}

export interface RealisticDustUpdateState {
  pos: THREE.Vector3;
  yaw: number;
  rearZ?: number;
  halfWid?: number;
  speed?: number;
  steerAngle?: number;
  throttle?: number;
  surface?: string;
  wetness?: number;
  daylight?: number;
  braking?: boolean;
  groundTint?: THREE.Color | null;
}

export function createRealisticDustSystem(scene: THREE.Scene) {
  const count = 280;
  const positions = new Float32Array(count * 3).fill(-1000);
  const vel = new Float32Array(count * 3);
  const age = new Float32Array(count);
  const maxLife = new Float32Array(count).fill(1);
  const sizes = new Float32Array(count).fill(1);
  const baseSizes = new Float32Array(count).fill(1);
  const alphas = new Float32Array(count);
  const rots = new Float32Array(count);
  const rotVel = new Float32Array(count);
  const warmth = new Float32Array(count);
  const density = new Float32Array(count);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  geo.setAttribute('aRot', new THREE.BufferAttribute(rots, 1));
  geo.setAttribute('aWarmth', new THREE.BufferAttribute(warmth, 1));
  geo.setAttribute('aDensity', new THREE.BufferAttribute(density, 1));

  const map = createSmokePuffTexture();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uDryColor: { value: new THREE.Color('#c7a278') },
      uWetColor: { value: new THREE.Color('#6b5a4b') },
      uTailColor: { value: new THREE.Color('#c8442e') },
      uWetness: { value: 0.2 },
    },
    vertexShader: DUST_VERT,
    fragmentShader: DUST_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'dumal-volumetric-dust';
  points.frustumCulled = false;
  points.renderOrder = 3;
  scene.add(points);

  const clodCount = 96;
  const clodPos = new Float32Array(clodCount * 3).fill(-1000);
  const clodVel = new Float32Array(clodCount * 3);
  const clodLife = new Float32Array(clodCount);
  const clodGeo = new THREE.BufferGeometry();
  clodGeo.setAttribute('position', new THREE.BufferAttribute(clodPos, 3));

  const pebbleTex = createPebbleTexture();
  const clodMat = new THREE.PointsMaterial({
    color: 0x6b5239,
    map: pebbleTex,
    size: 0.14,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const clods = new THREE.Points(clodGeo, clodMat);
  clods.name = 'dumal-dirt-clods';
  clods.frustumCulled = false;
  scene.add(clods);

  let cursor = 0;
  let clodCursor = 0;
  let carry = 0;
  let clodCarry = 0;
  let prevX: number | null = null;
  let prevZ: number | null = null;
  const baseDry = new THREE.Color('#c49d70');
  const tmpTint = new THREE.Color('#c49d70');

  function emitPuff(p: {
    ox: number;
    oz: number;
    yaw: number;
    rearZ: number;
    halfWid: number;
    side: number;
    speedAbs: number;
    speedDir: number;
    drift: number;
    dirt: boolean;
    braking: boolean;
    wetness: number;
  }): void {
    const i = cursor;
    cursor = (cursor + 1) % count;

    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const rx = Math.cos(p.yaw);
    const rz = -Math.sin(p.yaw);
    const moveX = fx * p.speedDir;
    const moveZ = fz * p.speedDir;

    const lat = p.side * p.halfWid * (0.72 + Math.random() * 0.22);
    const backDist = p.rearZ * 0.82 + Math.random() * 0.55;
    positions[i * 3] = p.ox - fx * backDist + rx * lat + (Math.random() - 0.5) * 0.45;
    positions[i * 3 + 1] = 0.14 + Math.random() * 0.28;
    positions[i * 3 + 2] = p.oz - fz * backDist + rz * lat + (Math.random() - 0.5) * 0.45;

    const wake = Math.min(11, p.speedAbs * 0.28);
    const flare = (0.7 + p.drift * 2.4 + Math.random() * 0.9) * p.side;
    vel[i * 3] = moveX * wake + rx * flare + (Math.random() - 0.5) * 1.1;
    vel[i * 3 + 1] = 0.55 + Math.min(2.4, p.speedAbs * 0.055) + p.drift * 0.9 + Math.random() * 0.7;
    vel[i * 3 + 2] = moveZ * wake + rz * flare + (Math.random() - 0.5) * 1.1;

    age[i] = 0.001;
    const dryBoost = 1.0 - p.wetness * 0.32;
    maxLife[i] = (1.55 + Math.random() * 1.15) * dryBoost * (p.dirt ? 1.12 : 0.96);
    baseSizes[i] = (p.dirt ? 0.95 : 0.82) + Math.min(0.65, p.speedAbs * 0.018) + p.drift * 0.35;
    sizes[i] = baseSizes[i];
    alphas[i] = 0.0;
    rots[i] = Math.random() * Math.PI * 2;
    rotVel[i] = (Math.random() - 0.5) * 1.8 * (p.side || 1);
    warmth[i] = p.braking ? 0.85 : 0.42;
    density[i] = (p.dirt ? 0.75 : 0.55) + Math.random() * 0.3;
  }

  function emitClod(p: {
    ox: number;
    oz: number;
    yaw: number;
    rearZ: number;
    halfWid: number;
    side: number;
    speedAbs: number;
    speedDir: number;
  }): void {
    const i = clodCursor;
    clodCursor = (clodCursor + 1) % clodCount;
    const fx = -Math.sin(p.yaw);
    const fz = -Math.cos(p.yaw);
    const rx = Math.cos(p.yaw);
    const rz = -Math.sin(p.yaw);
    const lat = p.side * p.halfWid * 0.78;
    clodPos[i * 3] = p.ox - fx * (p.rearZ * 0.85) + rx * lat + (Math.random() - 0.5) * 0.25;
    clodPos[i * 3 + 1] = 0.16 + Math.random() * 0.15;
    clodPos[i * 3 + 2] = p.oz - fz * (p.rearZ * 0.85) + rz * lat + (Math.random() - 0.5) * 0.25;

    const kick = Math.min(10, 2.2 + p.speedAbs * 0.28);
    clodVel[i * 3] = -fx * p.speedDir * kick + rx * p.side * (0.8 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.9;
    clodVel[i * 3 + 1] = 2.0 + Math.random() * 2.8 + Math.min(2.2, p.speedAbs * 0.07);
    clodVel[i * 3 + 2] = -fz * p.speedDir * kick + rz * p.side * (0.8 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.9;
    clodLife[i] = 0.45 + Math.random() * 0.35;
  }

  function update(dt: number, state: RealisticDustUpdateState): void {
    const {
      pos,
      yaw,
      rearZ = 2.45,
      halfWid = 0.95,
      speed = 0,
      steerAngle = 0,
      throttle = 0,
      surface = 'asphalt',
      wetness = 0.2,
      daylight = 0,
      braking = false,
      groundTint = null,
    } = state;

    const speedAbs = Math.abs(speed);
    const speedDir = speed >= 0 ? 1 : -1;
    const offroad = surface !== 'asphalt';
    const dirt = surface === 'dirt';
    const drift = Math.min(1.5, Math.abs(steerAngle) * 3.2 + (braking && speedAbs > 6 ? 0.65 : 0));

    if (groundTint) {
      tmpTint.copy(groundTint).lerp(baseDry, 0.42);
      const lumLift = 0.72 + daylight * 0.28;
      mat.uniforms.uDryColor.value.copy(tmpTint).multiplyScalar(lumLift);
    }
    mat.uniforms.uWetness.value = wetness;
    clodMat.color.setHex(wetness > 0.45 ? 0x36281c : 0x5d4631);

    const fromX = prevX ?? pos.x;
    const fromZ = prevZ ?? pos.z;
    const moved = Math.hypot(pos.x - fromX, pos.z - fromZ);
    prevX = pos.x;
    prevZ = pos.z;

    let dustDirty = false;
    let clodsDirty = false;

    if (offroad && (speedAbs > 1.8 || (throttle > 0.25 && speedAbs > 0.3))) {
      const surfaceMult = dirt ? 1.35 : 1.05;
      const wetFactor = Math.max(0.45, 1.0 - wetness * 0.45);
      const distEmit = moved < 14 ? moved * (dirt ? 1.85 : 1.35) : 0;
      const driftEmit = (drift * 14 + throttle * 5) * dt * (speedAbs > 3 ? 1 : 0.3);
      carry += Math.min(9, (distEmit + driftEmit) * surfaceMult * wetFactor);
      const steps = Math.floor(carry);
      carry -= steps;
      for (let s = 0; s < steps; s++) {
        const frac = steps > 1 ? s / steps : 1;
        const ox = fromX + (pos.x - fromX) * frac;
        const oz = fromZ + (pos.z - fromZ) * frac;
        for (const side of [-1, 1]) {
          emitPuff({ ox, oz, yaw, rearZ, halfWid, side, speedAbs, speedDir, drift, dirt, braking, wetness });
          dustDirty = true;
        }
      }

      if (speedAbs > 4.5) {
        clodCarry += Math.min(6, (moved * 0.85 + drift * 9 * dt) * surfaceMult);
        while (clodCarry >= 1) {
          clodCarry -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          emitClod({ ox: pos.x, oz: pos.z, yaw, rearZ, halfWid, side, speedAbs, speedDir });
          clodsDirty = true;
        }
      }
    }

    const alphaPeak = (0.44 - wetness * 0.08) * (0.88 + daylight * 0.22);
    for (let i = 0; i < count; i++) {
      if (age[i] <= 0) continue;
      dustDirty = true;
      age[i] += dt;
      const t = age[i] / maxLife[i];
      if (t >= 1) {
        age[i] = 0;
        alphas[i] = 0;
        positions[i * 3 + 1] = -1000;
        continue;
      }

      const drag = Math.exp(-dt * 1.85);
      vel[i * 3] *= drag;
      vel[i * 3 + 2] *= drag;
      vel[i * 3 + 1] = vel[i * 3 + 1] * Math.exp(-dt * 1.25) + (t < 0.35 ? 0.45 : -0.18) * dt;

      positions[i * 3] += (vel[i * 3] + 0.55 + Math.sin(age[i] * 2.2 + i) * 0.28) * dt;
      positions[i * 3 + 1] = Math.max(0.12, positions[i * 3 + 1] + vel[i * 3 + 1] * dt);
      positions[i * 3 + 2] += (vel[i * 3 + 2] + 0.22 + Math.cos(age[i] * 1.9 + i) * 0.28) * dt;

      rots[i] += rotVel[i] * dt;
      sizes[i] = baseSizes[i] + Math.pow(t, 0.72) * 3.85;
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = Math.pow(1 - t, 1.65);
      alphas[i] = fadeIn * fadeOut * alphaPeak * (0.75 + density[i] * 0.45);
      warmth[i] *= Math.exp(-dt * 2.6);
    }

    for (let i = 0; i < clodCount; i++) {
      if (clodLife[i] <= 0) continue;
      clodsDirty = true;
      clodLife[i] -= dt;
      clodPos[i * 3] += clodVel[i * 3] * dt;
      clodPos[i * 3 + 1] += clodVel[i * 3 + 1] * dt;
      clodPos[i * 3 + 2] += clodVel[i * 3 + 2] * dt;
      clodVel[i * 3 + 1] -= 11.5 * dt;
      if (clodLife[i] <= 0 || clodPos[i * 3 + 1] < 0.04) {
        clodLife[i] = 0;
        clodPos[i * 3 + 1] = -1000;
      }
    }

    if (dustDirty) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
      geo.attributes.aAlpha.needsUpdate = true;
      geo.attributes.aRot.needsUpdate = true;
      geo.attributes.aWarmth.needsUpdate = true;
      geo.attributes.aDensity.needsUpdate = true;
    }
    if (clodsDirty) {
      clodGeo.attributes.position.needsUpdate = true;
    }
  }

  function dispose(): void {
    scene.remove(points, clods);
    geo.dispose();
    mat.dispose();
    map.dispose();
    clodGeo.dispose();
    clodMat.dispose();
    pebbleTex.dispose();
  }

  return { update, dispose };
}

// ============================================================
//  5. Dynamic Storm Lightning Shadow Flash Light
// ============================================================
export function createLightningShadowRig(scene: THREE.Scene) {
  const light = new THREE.DirectionalLight(0xcbe0ff, 0);
  light.name = 'dumal-lightning-shadow-light';
  light.castShadow = true;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.camera.near = 10;
  light.shadow.camera.far = 360;
  light.shadow.camera.left = -75;
  light.shadow.camera.right = 75;
  light.shadow.camera.top = 75;
  light.shadow.camera.bottom = -75;
  light.shadow.bias = -0.0007;
  light.visible = false;
  scene.add(light, light.target);

  function update(flash: number, target: THREE.Vector3, enabled: boolean): void {
    const active = enabled && flash > 0.08;
    light.visible = active;
    if (!active) return;
    light.position.set(target.x + 85, target.y + 130, target.z - 95);
    light.target.position.copy(target);
    light.intensity = flash * 6.5;
  }

  function dispose(): void {
    scene.remove(light, light.target);
    light.shadow.dispose();
    light.dispose();
  }

  return { update, dispose };
}

// ============================================================
//  6. DuMalEngine Colab H100 & MCP Runtime Bridge
// ============================================================
export interface RuntimeBridgeOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  environment?: { clouds?: number };
  player: {
    pos: THREE.Vector3;
    yaw: number;
    braking?: boolean;
    stats?: { name?: string; color?: THREE.ColorRepresentation };
  };
  setPreset?: (presetId: string) => void;
}

export function createDuMalRuntimeBridge(opts: RuntimeBridgeOptions) {
  const { scene, camera, environment = {}, player, setPreset = () => {} } = opts;
  const camDir = new THREE.Vector3();

  function serializeForH100() {
    camera.getWorldDirection(camDir);
    const camTarget = camera.position.clone().addScaledVector(camDir, 18);
    const fogAny = scene.fog as { color?: THREE.Color; density?: number } | null;
    const fogHex = fogAny?.color ? `#${fogAny.color.getHexString()}` : '#1b2b3d';

    return {
      engine: 'DuMalEngine-Unified',
      version: '0.2.0',
      timestamp: Date.now(),
      camera: {
        position: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        target: { x: camTarget.x, y: camTarget.y, z: camTarget.z },
        up: { x: 0, y: 1, z: 0 },
        fov: camera.fov,
        near: camera.near,
        far: camera.far,
      },
      atmosphere: {
        presetId: 'cauldron_lake_night',
        sunElevation: -8,
        sunAzimuth: 200,
        zenithColor: '#091224',
        horizonColor: '#21334b',
        groundColor: '#0c131d',
        fogColor: fogHex,
        fogDensity: Math.min(0.04, (fogAny?.density ?? 0.001) * 4.5),
        sunColor: '#98bce8',
        sunIntensity: 0.75,
        ambientIntensity: 0.45,
        cloudiness: environment.clouds ?? 0.75,
        starIntensity: 0.85,
        exposure: 1.15,
      },
      flashlight: {
        enabled: true,
        boosted: false,
        position: { x: player.pos.x, y: player.pos.y + 0.75, z: player.pos.z },
        direction: { x: -Math.sin(player.yaw), y: -0.05, z: -Math.cos(player.yaw) },
        intensity: 85,
        angle: 0.42,
      },
      objects: [
        {
          id: 'player-vehicle',
          name: player.stats?.name || 'DuMal Vehicle',
          kind: 'box',
          position: { x: player.pos.x, y: player.pos.y + 0.75, z: player.pos.z },
          rotation: { x: 0, y: player.yaw, z: 0 },
          scale: { x: 2.0, y: 1.4, z: 4.8 },
          color: `#${new THREE.Color(player.stats?.color ?? 0x22262e).getHexString()}`,
          emissive: '#ff2814',
          emissiveIntensity: player.braking ? 1.5 : 0.4,
          roughness: 0.18,
          metalness: 0.35,
          visible: true,
        },
      ],
      lights: [
        {
          name: 'TaillightGlow',
          kind: 'point',
          position: {
            x: player.pos.x + Math.sin(player.yaw) * 2.5,
            y: 0.85,
            z: player.pos.z + Math.cos(player.yaw) * 2.5,
          },
          color: '#ff2a16',
          intensity: player.braking ? 14 : 6,
          distance: 16,
          angle: 0.8,
        },
      ],
    };
  }

  async function renderOnColabH100(
    baseUrl: string,
    token = '',
    options: { width?: number; height?: number; samples?: number; backend?: string; download?: boolean } = {}
  ) {
    const cleanUrl = baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${cleanUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        scene: serializeForH100(),
        settings: {
          width: options.width ?? 1280,
          height: options.height ?? 720,
          samples: options.samples ?? 16,
          backend: options.backend ?? 'auto',
          format: 'png',
        },
      }),
    });
    if (!res.ok) throw new Error(`Colab H100 error (${res.status})`);
    const data = await res.json();
    const dataUrl = `data:${data.mimeType};base64,${data.imageBase64}`;
    if (options.download !== false && typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `dumal-h100-${Date.now()}.png`;
      a.click();
    }
    return { ...data, dataUrl };
  }

  let mcpSocket: WebSocket | null = null;
  function connectMCP(wsUrl = 'ws://127.0.0.1:4173/ws/studio'): WebSocket {
    if (mcpSocket) mcpSocket.close();
    mcpSocket = new WebSocket(wsUrl);
    mcpSocket.addEventListener('open', () => {
      mcpSocket?.send(JSON.stringify({ type: 'state_sync', snapshot: serializeForH100() }));
    });
    mcpSocket.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.action === 'get_scene_state') {
          mcpSocket?.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { snapshot: serializeForH100() } }));
        } else if (msg.action === 'set_render_mode' && msg.params?.preset) {
          setPreset(msg.params.preset);
          mcpSocket?.send(JSON.stringify({ type: 'response', id: msg.id, ok: true, result: { preset: msg.params.preset } }));
        }
      } catch {
        // ignore malformed packets
      }
    });
    return mcpSocket;
  }

  return { serializeForH100, renderOnColabH100, connectMCP, setPreset };
}
