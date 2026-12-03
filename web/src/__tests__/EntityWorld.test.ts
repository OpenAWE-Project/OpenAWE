import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { EntityWorld } from '../engine/EntityWorld';

describe('EntityWorld (ECS)', () => {
  it('creates, queries, updates, and removes entities cleanly', () => {
    const world = new EntityWorld('TestWorld');
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());

    const entity = world.createEntity('Crate', {
      object3D: mesh,
      transform: {
        position: new THREE.Vector3(1, 2, 3),
        rotation: new THREE.Euler(0, 0, 0),
        scale: new THREE.Vector3(1, 1, 1),
      },
      behavior: {
        onUpdate: (e, dt) => {
          e.components.transform!.position.x += dt * 10;
        },
      },
      tags: new Set(['prop', 'interactive']),
    });

    expect(world.count).toBe(1);
    expect(mesh.position.x).toBe(1);
    expect(world.queryByTag('prop')).toHaveLength(1);

    world.update(0.5, 0.5);
    expect(entity.components.transform?.position.x).toBeCloseTo(6);
    expect(mesh.position.x).toBeCloseTo(6);

    world.setEntityVisible(entity.id, false);
    expect(mesh.visible).toBe(false);

    expect(world.removeEntity(entity.id)).toBe(true);
    expect(world.count).toBe(0);
    expect(world.getRoot().children).toHaveLength(0);
  });

  it('modulates flickering lights during update', () => {
    const world = new EntityWorld();
    const light = new THREE.PointLight('#ffaa44', 10);

    world.createEntity('Lantern', {
      light: {
        light,
        baseIntensity: 10,
        flicker: { speed: 4, amount: 2, phase: 0 },
      },
    });

    world.update(0.016, 0.5);
    expect(light.intensity).not.toBe(10);
    expect(light.intensity).toBeGreaterThanOrEqual(0.05);
  });
});
