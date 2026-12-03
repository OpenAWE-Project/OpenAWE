import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { AtmosphereSystem, AMBIANCE_PRESETS } from '../engine/AtmosphereSystem';

describe('AtmosphereSystem', () => {
  it('initializes sky dome, directional sun, hemisphere light, and exponential fog', () => {
    const scene = new THREE.Scene();
    const atmo = new AtmosphereSystem(scene, 'bright_falls_dusk');

    expect(scene.fog).toBe(atmo.fog);
    expect(atmo.getState().id).toBe('bright_falls_dusk');
    expect(atmo.fog.density).toBeCloseTo(AMBIANCE_PRESETS.bright_falls_dusk.fogDensity);

    const night = atmo.applyPreset('cauldron_lake_night');
    expect(night.starIntensity).toBe(1.0);
    expect(atmo.fog.density).toBeCloseTo(AMBIANCE_PRESETS.cauldron_lake_night.fogDensity);

    atmo.updateState({ fogDensity: 0.04, sunElevation: 45 });
    expect(atmo.fog.density).toBeCloseTo(0.04);
    expect(atmo.computeSunDirection().y).toBeGreaterThan(0.6);

    atmo.dispose();
  });
});
