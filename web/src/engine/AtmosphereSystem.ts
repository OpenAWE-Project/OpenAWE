import * as THREE from 'three';

export interface AmbiancePreset {
  id: string;
  label: string;
  sunElevation: number; // degrees (-20 to 80)
  sunAzimuth: number; // degrees (0 to 360)
  zenithColor: string;
  horizonColor: string;
  groundColor: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  sunIntensity: number;
  ambientIntensity: number;
  cloudiness: number;
  starIntensity: number;
  exposure: number;
}

export const AMBIANCE_PRESETS: Record<string, AmbiancePreset> = {
  bright_falls_dusk: {
    id: 'bright_falls_dusk',
    label: 'Bright Falls Dusk',
    sunElevation: 6,
    sunAzimuth: 225,
    zenithColor: '#0b162a',
    horizonColor: '#364d68',
    groundColor: '#0c131d',
    fogColor: '#1b2b3d',
    fogDensity: 0.018,
    sunColor: '#ffaa6b',
    sunIntensity: 1.65,
    ambientIntensity: 0.55,
    cloudiness: 0.55,
    starIntensity: 0.45,
    exposure: 1.12,
  },
  cauldron_lake_night: {
    id: 'cauldron_lake_night',
    label: 'Cauldron Lake Night',
    sunElevation: -8,
    sunAzimuth: 195,
    zenithColor: '#030812',
    horizonColor: '#102136',
    groundColor: '#050911',
    fogColor: '#091524',
    fogDensity: 0.024,
    sunColor: '#6ea8e5',
    sunIntensity: 0.6,
    ambientIntensity: 0.34,
    cloudiness: 0.4,
    starIntensity: 1.0,
    exposure: 1.18,
  },
  american_nightmare_desert: {
    id: 'american_nightmare_desert',
    label: 'American Nightmare Desert',
    sunElevation: 12,
    sunAzimuth: 260,
    zenithColor: '#1d1533',
    horizonColor: '#c95c3c',
    groundColor: '#251715',
    fogColor: '#562f2b',
    fogDensity: 0.012,
    sunColor: '#ff884d',
    sunIntensity: 2.35,
    ambientIntensity: 0.62,
    cloudiness: 0.25,
    starIntensity: 0.3,
    exposure: 1.15,
  },
  overcast_mist: {
    id: 'overcast_mist',
    label: 'Pacific Northwest Mist',
    sunElevation: 28,
    sunAzimuth: 160,
    zenithColor: '#3c4a58',
    horizonColor: '#768694',
    groundColor: '#222b32',
    fogColor: '#5c6d7a',
    fogDensity: 0.026,
    sunColor: '#d9e4ee',
    sunIntensity: 1.2,
    ambientIntensity: 0.85,
    cloudiness: 0.88,
    starIntensity: 0.0,
    exposure: 1.0,
  },
  noon_clear: {
    id: 'noon_clear',
    label: 'Bright Falls Noon',
    sunElevation: 58,
    sunAzimuth: 145,
    zenithColor: '#1e5ba8',
    horizonColor: '#9bc4e6',
    groundColor: '#35483b',
    fogColor: '#8eb3d1',
    fogDensity: 0.006,
    sunColor: '#fff5e0',
    sunIntensity: 2.8,
    ambientIntensity: 0.9,
    cloudiness: 0.22,
    starIntensity: 0.0,
    exposure: 1.05,
  },
};

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDirection;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldDirection = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

// Atmospheric scattering & night starfield shader inspired by OpenAWE's sky-generate_sky.frag.glsl
const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDirection;
  uniform vec3 uSunColor;
  uniform float uCloudiness;
  uniform float uStarIntensity;
  uniform float uTime;

  varying vec3 vWorldDirection;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.03 + vec2(17.2, 9.4);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDirection);
    float y = dir.y;

    // Non-linear height curve inspired by OpenAWE's sqrt sky LUT mapping
    float skyCurve = sqrt(max(y, 0.0));
    vec3 skyColor = mix(uHorizonColor, uZenithColor, skyCurve);
    if (y < 0.0) {
      skyColor = mix(uHorizonColor, uGroundColor, clamp(-y * 3.0, 0.0, 1.0));
    }

    // Sun / Moon atmospheric glow
    vec3 sunDir = normalize(uSunDirection);
    float sunDot = max(dot(dir, sunDir), 0.0);
    float mieGlow = pow(sunDot, 12.0) * 0.45 + pow(sunDot, 220.0) * 1.4;
    float sunVisibility = smoothstep(-0.18, 0.15, sunDir.y);
    skyColor += uSunColor * mieGlow * mix(0.25, 1.0, sunVisibility);

    // Procedural drifting clouds
    if (y > 0.01 && uCloudiness > 0.01) {
      vec2 cloudUV = dir.xz / (y + 0.18) * 1.4 + vec2(uTime * 0.012, uTime * 0.006);
      float c = fbm(cloudUV);
      float mask = smoothstep(0.62 - uCloudiness * 0.35, 0.86, c) * smoothstep(0.0, 0.25, y);
      vec3 cloudCol = mix(uHorizonColor * 0.85, uSunColor * 0.9 + uHorizonColor * 0.5, pow(sunDot, 3.0));
      skyColor = mix(skyColor, cloudCol, mask * uCloudiness * 0.8);
    }

    // Night stars
    if (y > 0.05 && uStarIntensity > 0.01) {
      vec2 starGrid = floor(dir.xz / (y + 0.25) * 140.0);
      float s = hash(starGrid);
      float star = smoothstep(0.9965, 1.0, s) * smoothstep(0.05, 0.4, y);
      float twinkle = 0.7 + 0.3 * sin(uTime * 2.5 + s * 60.0);
      skyColor += vec3(0.85, 0.92, 1.0) * star * uStarIntensity * twinkle * (1.0 - uCloudiness * 0.7);
    }

    gl_FragColor = vec4(skyColor, 1.0);
  }
`;

export class AtmosphereSystem {
  readonly skyMesh: THREE.Mesh;
  readonly sunLight: THREE.DirectionalLight;
  readonly hemiLight: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;

  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly scene: THREE.Scene;
  private state: AmbiancePreset;

  constructor(scene: THREE.Scene, presetId: keyof typeof AMBIANCE_PRESETS = 'bright_falls_dusk') {
    this.scene = scene;
    this.state = { ...(AMBIANCE_PRESETS[presetId] ?? AMBIANCE_PRESETS.bright_falls_dusk) };

    this.skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenithColor: { value: new THREE.Color(this.state.zenithColor) },
        uHorizonColor: { value: new THREE.Color(this.state.horizonColor) },
        uGroundColor: { value: new THREE.Color(this.state.groundColor) },
        uSunDirection: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(this.state.sunColor) },
        uCloudiness: { value: this.state.cloudiness },
        uStarIntensity: { value: this.state.starIntensity },
        uTime: { value: 0 },
      },
    });

    const skyGeo = new THREE.SphereGeometry(260, 32, 20);
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMaterial);
    this.skyMesh.name = 'DuMalSkyDome';
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    this.sunLight = new THREE.DirectionalLight(this.state.sunColor, this.state.sunIntensity);
    this.sunLight.name = 'DuMalSunLight';
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 160;
    const d = 48;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(
      this.state.horizonColor,
      this.state.groundColor,
      this.state.ambientIntensity
    );
    this.hemiLight.name = 'DuMalHemisphereLight';
    scene.add(this.hemiLight);

    this.fog = new THREE.FogExp2(this.state.fogColor, this.state.fogDensity);
    scene.fog = this.fog;

    this.syncToScene();
  }

  getState(): AmbiancePreset {
    return { ...this.state };
  }

  applyPreset(presetId: string): AmbiancePreset {
    const preset = AMBIANCE_PRESETS[presetId];
    if (!preset) {
      throw new Error(`Unknown ambiance preset "${presetId}"`);
    }
    this.state = { ...preset };
    this.syncToScene();
    return this.getState();
  }

  updateState(partial: Partial<AmbiancePreset>): AmbiancePreset {
    this.state = { ...this.state, ...partial };
    this.syncToScene();
    return this.getState();
  }

  update(elapsedTime: number, cameraPosition?: THREE.Vector3): void {
    this.skyMaterial.uniforms.uTime.value = elapsedTime;
    if (cameraPosition) {
      this.skyMesh.position.copy(cameraPosition);
    }
  }

  computeSunDirection(elevationDeg = this.state.sunElevation, azimuthDeg = this.state.sunAzimuth): THREE.Vector3 {
    const phi = THREE.MathUtils.degToRad(90 - elevationDeg);
    const theta = THREE.MathUtils.degToRad(azimuthDeg);
    return new THREE.Vector3().setFromSphericalCoords(1, phi, theta).normalize();
  }

  private syncToScene(): void {
    const sunDir = this.computeSunDirection();

    this.skyMaterial.uniforms.uZenithColor.value.set(this.state.zenithColor);
    this.skyMaterial.uniforms.uHorizonColor.value.set(this.state.horizonColor);
    this.skyMaterial.uniforms.uGroundColor.value.set(this.state.groundColor);
    this.skyMaterial.uniforms.uSunDirection.value.copy(sunDir);
    this.skyMaterial.uniforms.uSunColor.value.set(this.state.sunColor);
    this.skyMaterial.uniforms.uCloudiness.value = this.state.cloudiness;
    this.skyMaterial.uniforms.uStarIntensity.value = this.state.starIntensity;

    // Keep shadow-casting directional light above horizon slightly even at night (moonlight)
    const lightDir = sunDir.clone();
    if (lightDir.y < 0.15) {
      lightDir.y = 0.28;
      lightDir.normalize();
    }
    this.sunLight.position.copy(lightDir).multiplyScalar(70);
    this.sunLight.color.set(this.state.sunColor);
    this.sunLight.intensity = this.state.sunIntensity;

    this.hemiLight.color.set(this.state.horizonColor);
    this.hemiLight.groundColor.set(this.state.groundColor);
    this.hemiLight.intensity = this.state.ambientIntensity;

    this.fog.color.set(this.state.fogColor);
    this.fog.density = this.state.fogDensity;
  }

  dispose(): void {
    this.scene.remove(this.skyMesh, this.sunLight, this.sunLight.target, this.hemiLight);
    if (this.scene.fog === this.fog) this.scene.fog = null;
    this.sunLight.shadow.dispose();
    this.sunLight.dispose();
    this.hemiLight.dispose();
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
  }
}
