// Keyboard and joystick input: PC keys -> C64 matrix, keysets and gamepads
// -> joystick ports, autofire, and key capture for redefinition.

import type { C64 } from '../core/c64';
import { C64Key, KeyMapping, POSITIONAL, SPECIAL_CODES, SYMBOLIC } from '../core/keyboard';
import type { DeviceId, JoyDir, Settings } from './settings';

const BIT: Record<JoyDir, number> = { up: 1, down: 2, left: 4, right: 8, fire: 16, fire2: 16, button2: 32 };

/**
 * A hat switch on axis 9: how Chromium reports the D-pad of a stick it has no standard layout for
 * (many retro USB joysticks). Eight steps of 2/7 from -1 (up) clockwise to 1 (up-left); at rest the
 * value is outside that range, or 0 before the first report, so only values on a step count.
 */
const HAT_DIRS = [1, 1 | 8, 8, 2 | 8, 2, 2 | 4, 4, 1 | 4];
export function hatDirs(v: number | undefined): number {
  if (v === undefined) return 0;
  const step = (v + 1) * 3.5, n = Math.round(step);
  return n >= 0 && n < 8 && Math.abs(step - n) < 0.1 ? HAT_DIRS[n] : 0;
}

/** C64 keys with no obvious PC key: what the "C64 keys" menu shows and presses (null: a line between groups).
 *  Shift+End for SHIFT+C=, as Windows can take Shift+Left Alt to change the keyboard language. */
export const C64_KEYS: ({ name: string; pc: string; keys: (C64Key | 'RESTORE')[] } | null)[] = [
  { name: 'RUN/STOP', pc: 'Esc', keys: ['RUNSTOP'] },
  { name: 'RESTORE', pc: 'Page Up', keys: ['RESTORE'] },
  { name: 'RUN/STOP + RESTORE', pc: 'Esc+Page Up', keys: ['RUNSTOP', 'RESTORE'] },
  null,
  { name: 'C= (Commodore)', pc: 'End or Left Alt', keys: ['C='] },
  { name: 'SHIFT + C= (upper / lower case)', pc: 'Shift+End', keys: ['LSHIFT', 'C='] },
  { name: 'CTRL', pc: 'Tab or Left Ctrl', keys: ['CTRL'] },
  null,
  { name: 'HOME', pc: 'Home', keys: ['HOME'] },
  { name: 'CLR (clears the screen)', pc: 'Shift+Home', keys: ['LSHIFT', 'HOME'] },
  { name: 'INST (makes room for a letter)', pc: 'Insert', keys: ['LSHIFT', 'DEL'] },
  { name: '£', pc: '\\', keys: ['£'] },
  { name: '↑', pc: '^ or Page Down', keys: ['↑'] },
  { name: '←', pc: '`', keys: ['←'] },
];

/** how long tap() holds its keys, and when RESTORE goes down (the others are already held by then), in frames */
const TAP_FRAMES = 10, TAP_RESTORE = 4;

export class InputManager {
  /** physical keys currently down (by code) and the mapping used */
  private down = new Map<string, KeyMapping | 'joy'>();
  private physShift = false;
  /** capture callback for key redefinition */
  capture: ((code: string) => void) | null = null;
  gamepadCapture: ((button: number) => void) | null = null;
  private prevButtons: boolean[][] = [];
  /** joystick state from devices (bits) */
  devState = new Map<DeviceId, number>();
  private frame = 0;
  enabled = true;
  /** temporarily ignore keyset joysticks, so their keys type into the C64 again (not saved) */
  keysetsOff = false;

  constructor(private c64: C64, public settings: Settings) {}

  // ---- 1351 mouse: host mouse motion (while captured) moves its counters, left = fire, right = up
  private mouseFx = 0; private mouseFy = 0;

  /** temporary session override (e.g. from an Ultimate .cfg Mouse Mode=Mouse), not saved */
  mousePortOverride: 0 | 1 | 2 = 0;

  /** The control port the mouse is plugged into (0 = none). */
  get mousePort(): 0 | 1 | 2 {
    const p = this.settings.input.ports;
    return p[1].includes('mouse') ? 1 : p[2].includes('mouse') ? 2 : this.mousePortOverride;
  }

  /** The control port the paddles are plugged into (0 = none). */
  get paddlePort(): 0 | 1 | 2 {
    const p = this.settings.input.ports;
    return p[1].includes('paddles') ? 1 : p[2].includes('paddles') ? 2 : 0;
  }

  /** The port the PC mouse drives something in (the 1351 first, else the paddles). */
  get pointerPort(): 0 | 1 | 2 { return this.mousePort || this.paddlePort; }

  private padFx = 0; private padFy = 0;

  /** Host mouse motion in C64 pixels (already divided by the screen scale). */
  mouseMove(dx: number, dy: number): void {
    // paddles: across turns the first, up and down the second (one step per C64 pixel, 0-255)
    this.padFx += dx; this.padFy += dy;
    const px = Math.trunc(this.padFx), py = Math.trunc(this.padFy);
    this.padFx -= px; this.padFy -= py;
    this.c64.paddleA = Math.max(0, Math.min(255, this.c64.paddleA + px));
    this.c64.paddleB = Math.max(0, Math.min(255, this.c64.paddleB + py));
    // one count per C64 pixel: the usual driver turns a count into a pixel. Y counts up as the mouse moves away.
    this.mouseFx += dx; this.mouseFy -= dy;
    const ix = Math.trunc(this.mouseFx), iy = Math.trunc(this.mouseFy);
    this.mouseFx -= ix; this.mouseFy -= iy;
    this.c64.mouseX = (this.c64.mouseX + ix) & 0xffff;
    this.c64.mouseY = (this.c64.mouseY + iy) & 0xffff;
  }

  mouseButtons(buttons: number): void {
    this.devState.set('mouse', (buttons & 1 ? 16 : 0) | (buttons & 2 ? 1 : 0));
    // paddle buttons: the first's on the joystick's left line, the second's on right
    this.devState.set('paddles', (buttons & 1 ? 4 : 0) | (buttons & 2 ? 8 : 0));
  }

  /** C64 key from a host gamepad button press (extra bindings). */
  private gpKeysDown = new Set<string>();

  private keysetFor(code: string): { dev: DeviceId; dir: JoyDir } | null {
    if (this.keysetsOff) return null;
    const ports = this.settings.input.ports;
    const active = new Set([...ports[1], ...ports[2]]);
    for (const id of ['A', 'B'] as const) {
      const dev = 'keyset' + id;
      if (!active.has(dev)) continue;
      const ks = this.settings.input.keysets[id];
      for (const dir of Object.keys(ks) as JoyDir[]) if (ks[dir] === code) return { dev, dir };
    }
    return null;
  }

  keyDown(e: KeyboardEvent): boolean {
    if (this.capture) {
      e.preventDefault();
      const cb = this.capture; this.capture = null; cb(e.code);
      return true;
    }
    if (!this.enabled) return false;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.physShift = true;
    // Windows sends AltGr as left Ctrl + right Alt: that Ctrl isn't the C64's CTRL (AltGr+Q = @ on a German keyboard)
    if ((e.key === 'AltGraph' || e.getModifierState?.('AltGraph')) && this.down.get('ControlLeft') !== 'joy' && this.down.delete('ControlLeft')) this.updateMatrix();
    if (this.down.has(e.code)) { e.preventDefault(); return true; } // auto-repeat
    const js = this.keysetFor(e.code);
    if (js) {
      this.down.set(e.code, 'joy');
      this.devState.set(js.dev, (this.devState.get(js.dev) ?? 0) | BIT[js.dir]);
      e.preventDefault();
      return true;
    }
    const m = this.mapKey(e);
    if (!m) return false;
    e.preventDefault();
    this.down.set(e.code, m);
    this.updateMatrix();
    return true;
  }

  keyUp(e: KeyboardEvent): boolean {
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.physShift = e.shiftKey;
    const m = this.down.get(e.code);
    if (!m) { if (e.code.startsWith('Shift')) this.updateMatrix(); return false; }
    this.down.delete(e.code);
    if (m === 'joy') {
      const js = this.keysetFor(e.code);
      if (js) this.devState.set(js.dev, (this.devState.get(js.dev) ?? 0) & ~BIT[js.dir]);
      // another key might still hold the same bit
      this.recomputeKeysets();
    } else this.updateMatrix();
    e.preventDefault();
    return true;
  }

  private recomputeKeysets(): void {
    for (const id of ['A', 'B'] as const) this.devState.set('keyset' + id, 0);
    for (const [code, m] of this.down) {
      if (m !== 'joy') continue;
      const js = this.keysetFor(code);
      if (js) this.devState.set(js.dev, (this.devState.get(js.dev) ?? 0) | BIT[js.dir]);
    }
  }

  /** Turn keyboard joysticks off/on; directions held at that moment are released. */
  setKeysetsOff(off: boolean): void {
    if (off === this.keysetsOff) return;
    for (const [code, m] of this.down) if (m === 'joy') this.down.delete(code);
    for (const id of ['A', 'B'] as const) this.devState.set('keyset' + id, 0);
    this.keysetsOff = off;
  }

  /** Is a keyboard keyset plugged into either port? */
  get keysetInUse(): boolean {
    const p = this.settings.input.ports;
    return [...p[1], ...p[2]].some((d) => d.startsWith('keyset'));
  }

  private tapped: { keys: (C64Key | 'RESTORE')[]; age: number } | null = null;

  /** Press C64 keys together for a moment. */
  tap(keys: (C64Key | 'RESTORE')[]): void { this.tapped = { keys, age: 0 }; this.updateMatrix(); }

  private stepTap(): void {
    const t = this.tapped;
    if (!t) return;
    t.age++;
    if (t.age >= TAP_FRAMES) this.tapped = null;
    if (t.age >= TAP_FRAMES || t.age === TAP_RESTORE) this.updateMatrix();
  }

  releaseAll(): void {
    this.tapped = null;
    this.down.clear();
    this.physShift = false;
    this.devState.clear();
    this.c64.keyboard.clear();
    this.c64.pressRestore(false);
  }

  private mapKey(e: KeyboardEvent): KeyMapping | null {
    const special = SPECIAL_CODES[e.code];
    if (special) return special;
    if (this.settings.input.keyMode === 'positional') return POSITIONAL[e.code] ?? null;
    const k = e.key;
    if (k.length === 1) {
      const u = k.toUpperCase();
      if (/^[A-Z]$/.test(u)) return { key: u as C64Key }; // shift passes through (graphics chars)
      if (/^[0-9]$/.test(k)) return { key: k as C64Key, shift: false };
      if (SYMBOLIC[k]) return SYMBOLIC[k];
    }
    return POSITIONAL[e.code] ?? null;
  }

  private updateMatrix(): void {
    const kb = this.c64.keyboard;
    kb.clear();
    let forced: boolean | undefined;
    let restore = false;
    for (const m of this.down.values()) {
      if (m === 'joy') continue;
      if (m.key === 'RESTORE') { restore = true; continue; }
      if (m.key === 'LSHIFT' || m.key === 'RSHIFT') continue;
      kb.set(m.key, true);
      if (m.shift !== undefined) forced = m.shift;
    }
    for (const k of this.gpKeysDown) kb.set(k as C64Key, true);
    const shift = forced ?? ([...this.down.values()].some((m) => m !== 'joy' && (m.key === 'LSHIFT' || m.key === 'RSHIFT')) || this.physShift);
    for (const k of this.tapped?.keys ?? []) { if (k !== 'RESTORE') kb.set(k, true); else if (this.tapped!.age >= TAP_RESTORE) restore = true; }
    if (shift) kb.set(forced !== undefined ? 'LSHIFT' : (this.down.get('ShiftRight') ? 'RSHIFT' : 'LSHIFT'), true);
    this.c64.pressRestore(restore);
  }

  /** Poll gamepads and update the joystick ports. Call once per emulated frame. */
  poll(): void {
    this.frame++;
    this.stepTap();
    const gp = this.settings.input.gamepad;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let gpKeysChanged = false;
    const newGpKeys = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const p = pads[i];
      const id = 'gamepad' + i;
      if (!p || !p.connected) { this.devState.set(id, 0); continue; }
      const b = (n: number) => !!p.buttons[n]?.pressed;
      let v = 0;
      const ax = p.axes[0] ?? 0, ay = p.axes[1] ?? 0;
      if (ay < -gp.deadzone || b(12)) v |= 1;
      if (ay > gp.deadzone || b(13)) v |= 2;
      if (ax < -gp.deadzone || b(14)) v |= 4;
      if (ax > gp.deadzone || b(15)) v |= 8;
      if (p.mapping !== 'standard') v |= hatDirs(p.axes[9]);
      if (gp.fire.some(b)) v |= 16;
      if (gp.up.some(b)) v |= 1;
      if (gp.button2.some(b)) v |= BIT.button2;
      const auto = gp.autofire.some(b);
      if (auto && this.autofirePhase()) v |= 16;
      this.devState.set(id, v);
      for (const kb of gp.keys) if (b(kb.button)) newGpKeys.add(kb.key);
      // capture for redefinition
      const prev = this.prevButtons[i] ?? [];
      const cur = p.buttons.map((x) => x.pressed);
      if (this.gamepadCapture) {
        const idx = cur.findIndex((x, n) => x && !prev[n]);
        if (idx >= 0) { const cb = this.gamepadCapture; this.gamepadCapture = null; cb(idx); }
      }
      this.prevButtons[i] = cur;
    }
    if (newGpKeys.size !== this.gpKeysDown.size || [...newGpKeys].some((k) => !this.gpKeysDown.has(k))) gpKeysChanged = true;
    if (gpKeysChanged) { this.gpKeysDown = newGpKeys; this.updateMatrix(); }

    const ports = this.settings.input.ports;
    const portVal = (p: 1 | 2) => {
      let v = 0;
      for (const d of ports[p]) {
        v |= this.devState.get(d) ?? 0;
        if (this.settings.input.autofire.includes(d) && this.autofirePhase()) v |= 16;
      }
      if (this.mousePortOverride === p && !ports[p].includes('mouse')) v |= this.devState.get('mouse') ?? 0;
      return v;
    };
    const v1 = portVal(1), v2 = portVal(2);
    this.c64.joy1 = v1 & 0x1f;
    this.c64.joy2 = v2 & 0x1f;
    this.c64.joy1Button2 = !!(v1 & BIT.button2);
    this.c64.joy2Button2 = !!(v2 & BIT.button2);
    this.c64.mousePort = this.mousePort;
    this.c64.paddlePort = this.paddlePort;
  }

  private autofirePhase(): boolean {
    const period = Math.max(2, Math.round(50 / Math.max(1, this.settings.input.autofireHz)));
    return this.frame % period < period / 2;
  }

  connectedPads(): { index: number; id: string }[] {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const out: { index: number; id: string }[] = [];
    for (const p of pads) if (p && p.connected) out.push({ index: p.index, id: p.id });
    return out;
  }
}

export const DEVICE_NAMES: Record<string, string> = {
  keysetA: 'Keyset A', keysetB: 'Keyset B', mouse: '1351 mouse', paddles: 'Paddles (PC mouse)', gamepad0: 'Gamepad 1', gamepad1: 'Gamepad 2', gamepad2: 'Gamepad 3', gamepad3: 'Gamepad 4',
};
