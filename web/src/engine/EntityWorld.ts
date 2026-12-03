import * as THREE from 'three';

export type EntityId = number;

export interface TransformComponent {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
}

export interface BehaviorComponent {
  onUpdate: (entity: EntityRecord, deltaTime: number, elapsedTime: number) => void;
}

export interface LightComponent {
  light: THREE.Light;
  baseIntensity: number;
  flicker?: {
    speed: number;
    amount: number;
    phase: number;
  };
}

export interface EntityComponents {
  transform?: TransformComponent;
  object3D?: THREE.Object3D;
  light?: LightComponent;
  behavior?: BehaviorComponent;
  tags?: Set<string>;
  metadata?: Record<string, unknown>;
}

export interface EntityRecord {
  id: EntityId;
  name: string;
  active: boolean;
  components: EntityComponents;
}

/**
 * Lightweight ECS (Entity-Component-System) inspired by DuMalEngine's native EnTT world.
 * Bridges logical game entities directly with Three.js scene graph nodes.
 */
export class EntityWorld {
  private nextId: EntityId = 1;
  private readonly entities = new Map<EntityId, EntityRecord>();
  private readonly root: THREE.Group;

  constructor(rootName = 'DuMalWorld') {
    this.root = new THREE.Group();
    this.root.name = rootName;
  }

  getRoot(): THREE.Group {
    return this.root;
  }

  createEntity(name: string, initial?: Partial<EntityComponents>): EntityRecord {
    const id = this.nextId++;
    const record: EntityRecord = {
      id,
      name,
      active: true,
      components: {
        transform: {
          position: new THREE.Vector3(),
          rotation: new THREE.Euler(),
          scale: new THREE.Vector3(1, 1, 1),
        },
        tags: new Set<string>(),
        ...initial,
      },
    };

    if (record.components.object3D) {
      record.components.object3D.name = name;
      record.components.object3D.userData.entityId = id;
      this.syncTransformToObject(record);
      this.root.add(record.components.object3D);
    }

    if (record.components.light) {
      record.components.light.light.userData.entityId = id;
      if (!record.components.object3D) {
        this.root.add(record.components.light.light);
      }
    }

    this.entities.set(id, record);
    return record;
  }

  getEntity(id: EntityId): EntityRecord | undefined {
    return this.entities.get(id);
  }

  getAllEntities(): EntityRecord[] {
    return Array.from(this.entities.values());
  }

  queryByTag(tag: string): EntityRecord[] {
    const results: EntityRecord[] = [];
    for (const entity of this.entities.values()) {
      if (entity.components.tags?.has(tag)) {
        results.push(entity);
      }
    }
    return results;
  }

  setEntityVisible(id: EntityId, visible: boolean): void {
    const entity = this.entities.get(id);
    if (!entity) return;
    entity.active = visible;
    if (entity.components.object3D) {
      entity.components.object3D.visible = visible;
    }
    if (entity.components.light) {
      entity.components.light.light.visible = visible;
    }
  }

  removeEntity(id: EntityId): boolean {
    const entity = this.entities.get(id);
    if (!entity) return false;

    if (entity.components.object3D) {
      this.root.remove(entity.components.object3D);
      disposeObject3D(entity.components.object3D);
    }
    if (entity.components.light) {
      this.root.remove(entity.components.light.light);
    }

    return this.entities.delete(id);
  }

  clear(): void {
    for (const id of Array.from(this.entities.keys())) {
      this.removeEntity(id);
    }
  }

  syncTransformToObject(entity: EntityRecord): void {
    const { transform, object3D } = entity.components;
    if (!transform || !object3D) return;
    object3D.position.copy(transform.position);
    object3D.rotation.copy(transform.rotation);
    object3D.scale.copy(transform.scale);
  }

  update(deltaTime: number, elapsedTime: number): void {
    for (const entity of this.entities.values()) {
      if (!entity.active) continue;

      if (entity.components.behavior) {
        entity.components.behavior.onUpdate(entity, deltaTime, elapsedTime);
        this.syncTransformToObject(entity);
      }

      if (entity.components.light?.flicker) {
        const { light, baseIntensity, flicker } = entity.components.light;
        const wave =
          Math.sin(elapsedTime * flicker.speed + flicker.phase) * 0.6 +
          Math.sin(elapsedTime * flicker.speed * 2.3 + flicker.phase * 1.7) * 0.4;
        light.intensity = Math.max(0.05, baseIntensity + wave * flicker.amount);
      }
    }
  }

  get count(): number {
    return this.entities.size;
  }
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Light) {
      obj.shadow?.dispose();
      obj.dispose();
      return;
    }
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
      obj.geometry?.dispose();
      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of materials) {
        if (!mat) continue;
        for (const value of Object.values(mat)) {
          if (value instanceof THREE.Texture) {
            value.dispose();
          }
        }
        mat.dispose();
      }
    }
  });
}
