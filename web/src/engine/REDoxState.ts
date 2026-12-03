/**
 * DuMalEngine — REDox Zero-GC Survival State & Token Buffer
 * Inspired by CAPCOM-TD-OSS/REDox flat typed-array state architecture.
 * Eliminates per-frame object allocations across character, camera, HUD, and AI ticks.
 */

export const RE_STATE = {
  POS_X: 0,
  POS_Y: 1,
  POS_Z: 2,
  YAW: 3,
  CAM_YAW: 4,
  CAM_PITCH: 5,
  SPEED: 6,
  WALK_PHASE: 7,
  RUN_BLEND: 8,
  AIM_BLEND: 9,
  STAMINA: 10,
  ECG_PHASE: 11,
  FLASHLIGHT: 12,
  QUICK_TURN: 13,
  CAM_ZONE: 14,
  CAR_DIST: 15,
  HEALTH: 16,
  BLOOD_LEVEL: 17,
} as const;

export type REStateSlot = (typeof RE_STATE)[keyof typeof RE_STATE];
export type HealthCondition = 'FINE' | 'CAUTION' | 'DANGER';

export const RE_TOKEN = {
  LOCOMOTION_MODE: 0, // 0 = driving, 1 = on-foot
  CAMERA_MODE: 1,     // 0 = Over-the-Shoulder, 1 = Classic Fixed Angles
  HEALTH_STATE: 2,    // 0 = FINE, 1 = CAUTION, 2 = DANGER
  INTERACT_PROMPT: 3, // 0 = none, 1 = enter vehicle
  ACTIVE_WEAPON: 4,   // 0 = pistol, 1 = melee bat
} as const;

export interface REDoxSnapshot {
  f32: number[];
  i32: number[];
}

export function getHealthCondition(health: number): HealthCondition {
  if (health > 65) return 'FINE';
  if (health > 30) return 'CAUTION';
  return 'DANGER';
}

export class REDoxStateBuffer {
  readonly f32: Float32Array;
  readonly i32: Int32Array;

  constructor(floatSlots = 24, intSlots = 8) {
    this.f32 = new Float32Array(floatSlots);
    this.i32 = new Int32Array(intSlots);
    this.reset();
  }

  reset(): void {
    this.f32.fill(0);
    this.i32.fill(0);
    this.f32[RE_STATE.STAMINA] = 1.0;
    this.f32[RE_STATE.FLASHLIGHT] = 1.0;
    this.f32[RE_STATE.HEALTH] = 100.0;
  }

  get(slot: number): number {
    return this.f32[slot] ?? 0;
  }

  set(slot: number, value: number): void {
    if (slot >= 0 && slot < this.f32.length) {
      this.f32[slot] = value;
    }
  }

  getToken(slot: number): number {
    return this.i32[slot] ?? 0;
  }

  setToken(slot: number, value: number): void {
    if (slot >= 0 && slot < this.i32.length) {
      this.i32[slot] = value | 0;
    }
  }

  syncHealth(health: number): HealthCondition {
    const clamped = Math.max(0, Math.min(100, health));
    this.f32[RE_STATE.HEALTH] = clamped;
    const cond = getHealthCondition(clamped);
    this.i32[RE_TOKEN.HEALTH_STATE] = cond === 'FINE' ? 0 : cond === 'CAUTION' ? 1 : 2;
    return cond;
  }

  toSnapshot(): REDoxSnapshot {
    return {
      f32: Array.from(this.f32),
      i32: Array.from(this.i32),
    };
  }

  fromSnapshot(snap: REDoxSnapshot): void {
    this.reset();
    for (let i = 0; i < Math.min(this.f32.length, snap.f32.length); i++) {
      this.f32[i] = snap.f32[i];
    }
    for (let i = 0; i < Math.min(this.i32.length, snap.i32.length); i++) {
      this.i32[i] = snap.i32[i];
    }
  }
}
