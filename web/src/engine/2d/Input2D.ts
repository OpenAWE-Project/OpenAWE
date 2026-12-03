import type { Camera2D } from './Camera2D';

export interface PointerState {
  id: number;
  /** Canvas-relative CSS pixels, top-left origin. */
  x: number;
  y: number;
  /** World coordinates via the bound Camera2D (equal to x/y when no camera is set). */
  worldX: number;
  worldY: number;
  down: boolean;
  justDown: boolean;
  justUp: boolean;
  type: string;
}

export interface Input2DOptions {
  keys?: EventTarget | null;
  pointer?: EventTarget | null;
  camera?: Camera2D | null;
}

export interface TouchButtonPosition {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  size?: number;
}

const JOYSTICK_DEADZONE = 0.15;
const JOYSTICK_RADIUS = 48;
const GAMEPAD_DEADZONE = 0.2;

/** `calc(px + env(safe-area-inset-*))` so buttons clear notches and the home indicator. */
function inset(edge: 'top' | 'bottom' | 'left' | 'right', px: number): string {
  return `calc(${px}px + env(safe-area-inset-${edge}, 0px))`;
}

/** Keystrokes typed into form fields must keep their browser behavior. */
function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true;
}

/** On-screen circle that presses a code while held. */
export class TouchButton {
  readonly el: HTMLElement;

  constructor(
    layer: HTMLElement,
    readonly label: string,
    readonly code: string,
    position: TouchButtonPosition,
    press: (code: string) => void,
    release: (code: string) => void,
  ) {
    const el = document.createElement('div');
    el.className = 'dumal-touch-btn';
    el.textContent = label;
    const size = position.size ?? 64;
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;
    if (position.left !== undefined) el.style.left = inset('left', position.left);
    if (position.right !== undefined) el.style.right = inset('right', position.right);
    if (position.top !== undefined) el.style.top = inset('top', position.top);
    if (position.bottom !== undefined) el.style.bottom = inset('bottom', position.bottom);
    const down = (e: Event) => {
      e.preventDefault();
      el.classList.add('active');
      press(code);
    };
    const up = (e: Event) => {
      e.preventDefault();
      el.classList.remove('active');
      release(code);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', up);
    layer.appendChild(el);
    this.el = el;
  }

  dispose(): void {
    this.el.remove();
  }
}

/**
 * Action-mapped input for 2D games: keyboard codes, pointers (mouse, pen, multi-touch),
 * a virtual joystick, touch buttons and gamepads. Works without a DOM for headless tests.
 *
 * Codes are `KeyboardEvent.code` values; touch buttons, the joystick and gamepad buttons feed the
 * same action bindings. Call `endFrame()` after every simulation step so `justPressed`/`justReleased`
 * are true for exactly one step. `pollGamepad()` (called by `Game2D` before each step) syncs
 * controller state; `axisX`/`axisY` merge digital keys, the joystick and the left stick.
 */
export class Input2D {
  camera: Camera2D | null;
  /** Unit-circle joystick vector, y pointing up. */
  joystickX = 0;
  joystickY = 0;
  /** Left-stick vector of the most recently polled gamepad, y pointing up, dead zone applied. */
  padX = 0;
  padY = 0;

  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly released = new Set<string>();
  private readonly actionCodes = new Map<string, readonly string[]>();
  private readonly codeActions = new Map<string, string[]>();
  private readonly gamepadButtons = new Map<number, string>();
  private padId = '';
  readonly pointers = new Map<number, PointerState>();

  private keysTarget: EventTarget | null = null;
  private pointerTarget: EventTarget | null = null;
  private joystickEnabled = false;
  private joystickEl: HTMLElement | null = null;
  private knobEl: HTMLElement | null = null;
  private joyPointerId: number | null = null;
  private joyBaseX = 0;
  private joyBaseY = 0;
  private readonly buttons: TouchButton[] = [];

  constructor(options?: Input2DOptions) {
    this.camera = options?.camera ?? null;
    if (options?.keys) this.attachKeys(options.keys);
    if (options?.pointer) this.attachPointer(options.pointer);
  }

  setCamera(camera: Camera2D | null): void {
    this.camera = camera;
  }

  attachKeys(target: EventTarget): void {
    this.detachKeys();
    this.keysTarget = target;
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    target.addEventListener('blur', this.onBlur);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
  }

  detachKeys(): void {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    if (!this.keysTarget) return;
    this.keysTarget.removeEventListener('keydown', this.onKeyDown);
    this.keysTarget.removeEventListener('keyup', this.onKeyUp);
    this.keysTarget.removeEventListener('blur', this.onBlur);
    this.keysTarget = null;
    this.releaseAll();
  }

  attachPointer(target: EventTarget): void {
    this.detachPointer();
    this.pointerTarget = target;
    target.addEventListener('pointerdown', this.onPointerDown);
    target.addEventListener('pointermove', this.onPointerMove);
    target.addEventListener('pointerup', this.onPointerUp);
    target.addEventListener('pointercancel', this.onPointerUp);
  }

  detachPointer(): void {
    if (!this.pointerTarget) return;
    this.pointerTarget.removeEventListener('pointerdown', this.onPointerDown);
    this.pointerTarget.removeEventListener('pointermove', this.onPointerMove);
    this.pointerTarget.removeEventListener('pointerup', this.onPointerUp);
    this.pointerTarget.removeEventListener('pointercancel', this.onPointerUp);
    this.pointerTarget = null;
    this.pointers.clear();
    this.resetJoystick();
  }

  bind(action: string, ...codes: string[]): this {
    for (const code of codes) {
      const actions = this.codeActions.get(code);
      if (actions) actions.push(action);
      else this.codeActions.set(code, [action]);
    }
    const existing = this.actionCodes.get(action);
    this.actionCodes.set(action, existing ? [...existing, ...codes] : codes);
    return this;
  }

  /** Binds an action to gamepad button indices of the standard mapping (0=A, 1=B, 12-15=D-pad). */
  bindGamepad(action: string, ...buttons: number[]): this {
    for (const button of buttons) {
      const code = `@pad:${button}`;
      this.gamepadButtons.set(button, code);
      this.bind(action, code);
    }
    return this;
  }

  /** `id` of the gamepad seen by the last `pollGamepad()`, or an empty string. */
  get gamepadId(): string {
    return this.padId;
  }

  /** Syncs the first connected gamepad: buttons press their codes, the left stick feeds `padX`/`padY`. */
  pollGamepad(): void {
    const source = typeof navigator !== 'undefined' ? (navigator as Navigator & { getGamepads?: () => ArrayLike<Gamepad | null> }).getGamepads : undefined;
    let pad: Gamepad | null = null;
    if (typeof source === 'function') {
      const pads = source.call(navigator);
      for (let i = 0; i < pads.length && !pad; i++) {
        if (pads[i]?.connected) pad = pads[i];
      }
    }
    if (!pad) {
      if (this.padId) {
        for (const code of this.gamepadButtons.values()) this.release(code);
        this.padX = 0;
        this.padY = 0;
        this.padId = '';
      }
      return;
    }
    this.padId = pad.id;
    for (const [index, code] of this.gamepadButtons) {
      if (pad.buttons[index]?.pressed) this.press(code);
      else this.release(code);
    }
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    this.padX = Math.abs(ax) > GAMEPAD_DEADZONE ? (ax - Math.sign(ax) * GAMEPAD_DEADZONE) / (1 - GAMEPAD_DEADZONE) : 0;
    this.padY = Math.abs(ay) > GAMEPAD_DEADZONE ? -(ay - Math.sign(ay) * GAMEPAD_DEADZONE) / (1 - GAMEPAD_DEADZONE) : 0;
  }

  isDown(action: string): boolean {
    return this.anyIn(this.actionCodes.get(action), this.down);
  }

  justPressed(action: string): boolean {
    return this.anyIn(this.actionCodes.get(action), this.pressed);
  }

  justReleased(action: string): boolean {
    return this.anyIn(this.actionCodes.get(action), this.released);
  }

  /** Digital keys, then the joystick, then the gamepad left stick (dead zones applied), clamped to [-1, 1]. */
  axisX(negative = 'left', positive = 'right'): number {
    let v = (this.isDown(positive) ? 1 : 0) - (this.isDown(negative) ? 1 : 0);
    if (v === 0 && Math.abs(this.joystickX) > JOYSTICK_DEADZONE) v = this.joystickX;
    if (v === 0) v = this.padX;
    return Math.max(-1, Math.min(1, v));
  }

  axisY(negative = 'down', positive = 'up'): number {
    let v = (this.isDown(positive) ? 1 : 0) - (this.isDown(negative) ? 1 : 0);
    if (v === 0 && Math.abs(this.joystickY) > JOYSTICK_DEADZONE) v = this.joystickY;
    if (v === 0) v = this.padY;
    return Math.max(-1, Math.min(1, v));
  }

  get pointer(): PointerState | null {
    const first = this.pointers.values().next();
    return first.done ? null : first.value;
  }

  press(code: string): void {
    if (this.down.has(code)) return;
    this.down.add(code);
    this.pressed.add(code);
  }

  release(code: string): void {
    if (!this.down.has(code)) return;
    this.down.delete(code);
    this.released.add(code);
  }

  releaseAll(): void {
    for (const code of this.down) this.released.add(code);
    this.down.clear();
  }

  /** Names of every action that has at least one bound key, button or gamepad code. */
  boundActions(): string[] {
    return Array.from(this.actionCodes.keys());
  }

  /** Presses every code bound to `action`; returns false when the action has no bindings. */
  pressAction(action: string): boolean {
    const codes = this.actionCodes.get(action);
    if (!codes) return false;
    for (const code of codes) this.press(code);
    return true;
  }

  /** Releases every code bound to `action`; returns false when the action has no bindings. */
  releaseAction(action: string): boolean {
    const codes = this.actionCodes.get(action);
    if (!codes) return false;
    for (const code of codes) this.release(code);
    return true;
  }

  endFrame(): void {
    this.pressed.clear();
    this.released.clear();
    for (const [id, pointer] of this.pointers) {
      pointer.justDown = false;
      if (!pointer.down) {
        pointer.justUp = false;
        this.pointers.delete(id);
      }
    }
  }

  /** Lets touches on the left half of the pointer target drive the joystick. */
  enableJoystick(enabled = true): void {
    this.joystickEnabled = enabled;
    if (!enabled) this.resetJoystick();
  }

  addTouchButton(layer: HTMLElement, label: string, action: string, position: TouchButtonPosition): TouchButton {
    const code = `@button:${action}`;
    this.bind(action, code);
    const button = new TouchButton(layer, label, code, position, (c) => this.press(c), (c) => this.release(c));
    this.buttons.push(button);
    return button;
  }

  dispose(): void {
    this.detachKeys();
    this.detachPointer();
    for (const button of this.buttons) button.dispose();
    this.buttons.length = 0;
    this.resetJoystick();
    this.padX = 0;
    this.padY = 0;
    this.padId = '';
    this.down.clear();
    this.pressed.clear();
    this.released.clear();
  }

  private anyIn(codes: readonly string[] | undefined, set: Set<string>): boolean {
    if (!codes) return false;
    for (const code of codes) {
      if (set.has(code)) return true;
    }
    return false;
  }

  private readonly onKeyDown = (e: Event): void => {
    const code = (e as KeyboardEvent).code;
    if (!this.codeActions.has(code)) return;
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
    this.press(code);
  };

  private readonly onKeyUp = (e: Event): void => {
    const code = (e as KeyboardEvent).code;
    if (this.codeActions.has(code) && !isEditableTarget(e.target)) e.preventDefault();
    this.release(code);
  };

  private readonly onBlur = (): void => {
    this.releaseAll();
  };

  private readonly onVisibility = (): void => {
    if (typeof document === 'undefined' || document.visibilityState === 'hidden') this.releaseAll();
  };

  private targetRect(): { left: number; top: number; width: number } {
    const target = this.pointerTarget as { getBoundingClientRect?: () => DOMRect } | null;
    const rect = target?.getBoundingClientRect?.();
    return rect ? { left: rect.left, top: rect.top, width: rect.width } : { left: 0, top: 0, width: 0 };
  }

  private readonly onPointerDown = (e: Event): void => {
    const ev = e as PointerEvent;
    const rect = this.targetRect();
    if (this.joystickEnabled && ev.pointerType === 'touch' && this.joyPointerId === null && ev.clientX - rect.left < rect.width * 0.5) {
      this.joyPointerId = ev.pointerId;
      this.joyBaseX = ev.clientX;
      this.joyBaseY = ev.clientY;
      this.showJoystick(ev.clientX, ev.clientY);
      try {
        (this.pointerTarget as { setPointerCapture?: (id: number) => void } | null)?.setPointerCapture?.(ev.pointerId);
      } catch {
        // capture is an optimization; ignore failures
      }
      ev.preventDefault();
      return;
    }
    const pointer = this.pointers.get(ev.pointerId) ?? {
      id: ev.pointerId,
      x: 0,
      y: 0,
      worldX: 0,
      worldY: 0,
      down: false,
      justDown: false,
      justUp: false,
      type: ev.pointerType,
    };
    pointer.x = ev.clientX - rect.left;
    pointer.y = ev.clientY - rect.top;
    pointer.down = true;
    pointer.justDown = true;
    pointer.justUp = false;
    pointer.type = ev.pointerType;
    this.updateWorld(pointer);
    this.pointers.set(ev.pointerId, pointer);
  };

  private readonly onPointerMove = (e: Event): void => {
    const ev = e as PointerEvent;
    if (this.joyPointerId === ev.pointerId) {
      const dx = ev.clientX - this.joyBaseX;
      const dy = ev.clientY - this.joyBaseY;
      const len = Math.hypot(dx, dy);
      const k = len > JOYSTICK_RADIUS ? JOYSTICK_RADIUS / len : 1;
      if (this.knobEl) this.knobEl.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
      this.joystickX = Math.abs(dx * k / JOYSTICK_RADIUS) > JOYSTICK_DEADZONE ? (dx * k) / JOYSTICK_RADIUS : 0;
      this.joystickY = Math.abs(dy * k / JOYSTICK_RADIUS) > JOYSTICK_DEADZONE ? (-dy * k) / JOYSTICK_RADIUS : 0;
      ev.preventDefault();
      return;
    }
    const pointer = this.pointers.get(ev.pointerId);
    if (!pointer) return;
    const rect = this.targetRect();
    pointer.x = ev.clientX - rect.left;
    pointer.y = ev.clientY - rect.top;
    this.updateWorld(pointer);
  };

  private readonly onPointerUp = (e: Event): void => {
    const ev = e as PointerEvent;
    if (this.joyPointerId === ev.pointerId) {
      this.resetJoystick();
      ev.preventDefault();
      return;
    }
    const pointer = this.pointers.get(ev.pointerId);
    if (!pointer) return;
    pointer.down = false;
    pointer.justUp = true;
  };

  private updateWorld(pointer: PointerState): void {
    if (!this.camera) {
      pointer.worldX = pointer.x;
      pointer.worldY = pointer.y;
      return;
    }
    this.camera.screenToWorld(pointer.x, pointer.y, pointer);
  }

  private showJoystick(clientX: number, clientY: number): void {
    if (!this.joystickEl) {
      this.joystickEl = document.createElement('div');
      this.joystickEl.className = 'dumal-joystick';
      this.knobEl = document.createElement('div');
      this.knobEl.className = 'dumal-joystick-knob';
      this.joystickEl.appendChild(this.knobEl);
      document.body.appendChild(this.joystickEl);
    }
    this.joystickEl.style.left = `${clientX - JOYSTICK_RADIUS}px`;
    this.joystickEl.style.top = `${clientY - JOYSTICK_RADIUS}px`;
    this.joystickEl.style.width = `${JOYSTICK_RADIUS * 2}px`;
    this.joystickEl.style.height = `${JOYSTICK_RADIUS * 2}px`;
    this.joystickEl.classList.add('active');
    if (this.knobEl) this.knobEl.style.transform = 'translate(0px, 0px)';
  }

  private resetJoystick(): void {
    this.joyPointerId = null;
    this.joystickX = 0;
    this.joystickY = 0;
    this.joystickEl?.classList.remove('active');
  }
}
