// User settings model, defaults and persistence.

import type { C64Key } from '../core/keyboard';
import type { SidModel } from '../core/sid';
import type { TurboControl } from '../core/c64';
import type { HostApi } from '../main/preload';
import type { TodoList } from '../core/ubasic/todo';
import type { BlendMode } from './video';
import type { Box } from './ui/movable';
import { CRT_LOOK_NAMES, readCrtParams, type CrtLook, type CrtParams } from './crt';
import { type AudioFxSettings, DEFAULT_AUDIO_FX, readAudioFx } from '../core/audiofx';

declare global { interface Window { host: HostApi } }

export type JoyDir = 'up' | 'down' | 'left' | 'right' | 'fire' | 'fire2' | 'button2';
export const JOY_DIRS: JoyDir[] = ['up', 'down', 'left', 'right', 'fire', 'fire2', 'button2'];

/** fire2: another key for the same fire button; button2: the C64GS second fire button (POTX) */
export interface KeySet { up: string; down: string; left: string; right: string; fire: string; fire2: string; button2: string }

export interface GamepadMap {
  fire: number[];        // buttons acting as fire
  up: number[];          // buttons acting as "up" (jump)
  autofire: number[];    // buttons acting as autofire
  button2: number[];     // buttons acting as the C64GS second fire button (POTX)
  deadzone: number;
  /** extra buttons mapped to C64 keys */
  keys: { button: number; key: C64Key }[];
}

/** Input device ids: 'keysetA' | 'keysetB' | 'gamepad0'..'gamepad3' */
export type DeviceId = string;

export interface Settings {
  machine: {
    video: 'PAL' | 'NTSC';
    sidModel: SidModel;
    sid2Address: number;
    sid2Model: SidModel;
    reuSize: number;
    turbo: number;
    /** turbo: the CPU halts for badlines and sprite DMA */
    badlines: boolean;
    /** how programs can change the turbo through $D030/$D031 */
    turboControl: TurboControl;
    trueDrive: boolean;
    /** warp automatically while the 1541 or datasette motor runs */
    autoWarp: boolean;
    uci: boolean;
    /** Ultimate Audio sample player at $DF20-$DFFF */
    ultimateAudio: boolean;
    /** turbo: real SID chips in the Ultimate's sockets, so SID access runs at 1 MHz */
    sidSocket: boolean;
  };
  romDir: string;
  /** ROM files picked one by one; they win over the ones found in folders ('' = look for it) */
  romFiles: Record<RomKind, string>;
  video: { palette: string; scale: number; scanlines: number; border: 'full' | 'normal' | 'none'; smoothing: boolean; blend: BlendMode; /** the CRT filter's look, the user's own one, its brightness in per cent and a curved screen */ crtLook: CrtLook; crtCustom: CrtParams | null; crtBright: number; curvature: boolean };
  audio: { volume: number; enabled: boolean; latencyMs: number; sidQuality: 'resample' | 'fast'; /** Adjust the sound */ fx: AudioFxSettings; /** WAV recordings get the effects too */ fxInRecordings: boolean };
  input: {
    keyMode: 'symbolic' | 'positional';
    ports: { 1: DeviceId[]; 2: DeviceId[] };
    keysets: { A: KeySet; B: KeySet };
    gamepad: GamepadMap;
    autofireHz: number;
    /** devices whose fire button is held down by autofire */
    autofire: DeviceId[];
  };
  /** device: address of a real C64 Ultimate for "Send to C64 Ultimate" (blank = not set), password: its network password */
  /** needPrompt: what happens when a program touches Ultimate hardware that is off (ask = pop-up, auto = switch on, badge = status bar only) */
  ultimate: { browseDir: string; device: string; password: string; needPrompt: 'ask' | 'auto' | 'badge' };
  /** EMUL8R BASIC editor: open, pane width, the text being edited (kept between runs) and its file */
  /** ub: the EMUL8R BASIC editor. scripts/start/cur: what's being edited (one script for a .ub program); project: its name when it's a project (.ubp), else ''; saved: the file as last saved; text: before projects (read once) */
  ub: { open: boolean; width: number; text: string; path: string; saved: string; mc: boolean; /** heights of the machine code and debug print panels in px (0 = default), and whether each is shrunk to a few lines */ mcHeight: number; dbgHeight: number; /** auto: shrunk while the window is short */ mcSmall: 'auto' | 'yes' | 'no'; dbgSmall: 'auto' | 'yes' | 'no'; scripts: { name: string; text: string; folder?: string }[]; start: number; cur: number; project: string; recent: string[]; /** a file added from outside the program's folder: ask, copy it in, or link to it */ addFiles: 'ask' | 'copy' | 'link'; /** the to-do list of what's being edited, and whether its panel shows */ todo: TodoList; todoOpen: boolean; /** assembler files with changes that aren't saved yet */ asmDrafts: { path: string; text: string }[]; /** which not yet saved program this is (its Go back list), and the last number given */ scratch: number; scratchLast: number; /** a project folder's open files, the one showing, and its breakpoint lines */ tabs: string[]; tab: string; breaks: { path: string; lines: number[] }[] };
  /** programs that build projects, on this PC. java '': the one the system finds */
  tools: { java: string; kickass: string };
  /** dbgBottom: height of the debugger's bottom panel in px (0 = default) */
  ui: { debugger: boolean; lastDir: string; recent: string[]; heatmap: boolean; spriteBounds: boolean; autoSymbols: boolean; symbolPath: string; panelSizes: string; notesWidth: number; history: boolean; binaryMonitor: boolean; mcpLink: boolean; dbgBottom: number; /** width of the debugger's right column in px (0 = default) */ dbgRight: number; frameDir: string; frameSkipMoved: boolean; frameAutoCrop: boolean; frameIsolate: number; engineNotice: string; joyKeys: boolean; debugStart: boolean; startAddr: string; /** where the Settings window was dragged to (null = the middle) */ settingsBox: Box | null; /** the EMUL8R BASIC reference window, when moved or resized */ refBox: Box | null; /** names under the toolbar's icons */ toolbarLabels: boolean; /** the version whose news was offered; 'new': a first run, offer the tour; '': from before there was any */ newsSeen: string; /** look for a new version at the start */ updateCheck: boolean; /** the version not to mention again */ updateSkipped: string };
}

export type RomKind = 'basic' | 'kernal' | 'chargen' | 'dos1541';
/** the sizes in bytes each ROM file can have */
export const ROM_SIZES: Record<RomKind, number[]> = { basic: [8192], kernal: [8192], chargen: [4096], dos1541: [16384, 32768] };

export const DEFAULT_SETTINGS: Settings = {
  machine: { video: 'PAL', sidModel: '6581', sid2Address: 0, sid2Model: '8580', reuSize: 0, turbo: 1, badlines: false, turboControl: 'manual', trueDrive: true, autoWarp: true, uci: true, ultimateAudio: false, sidSocket: false },
  romDir: '',
  romFiles: { basic: '', kernal: '', chargen: '', dos1541: '' },
  video: { palette: 'Colodore', scale: 0, scanlines: 25, border: 'normal', smoothing: false, blend: 'none', crtLook: 'off', crtCustom: null, crtBright: 100, curvature: false },
  audio: { volume: 70, enabled: true, latencyMs: 60, sidQuality: 'resample', fx: DEFAULT_AUDIO_FX, fxInRecordings: false },
  input: {
    keyMode: 'symbolic',
    ports: { 1: ['gamepad1'], 2: ['keysetA', 'gamepad0'] },
    keysets: {
      A: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', fire: 'ControlRight', fire2: 'Numpad0', button2: 'NumpadDecimal' },
      B: { up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', fire: 'KeyF', fire2: 'KeyG', button2: 'KeyH' },
    },
    gamepad: { fire: [0, 2], up: [1], autofire: [3], button2: [4], deadzone: 0.35, keys: [{ button: 9, key: 'RUNSTOP' }, { button: 8, key: 'SPACE' }, { button: 5, key: 'F1' }] },
    autofireHz: 8,
    autofire: [],
  },
  ultimate: { browseDir: '', device: '', password: '', needPrompt: 'ask' },
  ub: { open: false, width: 520, text: '', path: '', saved: '', mc: true, mcHeight: 0, dbgHeight: 0, mcSmall: 'auto', dbgSmall: 'auto', scripts: [], start: 0, cur: 0, project: '', recent: [], addFiles: 'ask', todo: { items: [], groups: [] }, todoOpen: false, asmDrafts: [], scratch: 0, scratchLast: 0, tabs: [], tab: '', breaks: [] },
  tools: { java: '', kickass: '' },
  ui: { debugger: false, lastDir: '', recent: [], heatmap: false, spriteBounds: false, autoSymbols: false, symbolPath: '', panelSizes: '', notesWidth: 0, history: true, binaryMonitor: false, mcpLink: false, dbgBottom: 0, dbgRight: 0, frameDir: '', frameSkipMoved: true, frameAutoCrop: false, frameIsolate: 1, engineNotice: '', joyKeys: true, debugStart: false, startAddr: '', settingsBox: null, refBox: null, toolbarLabels: true, newsSeen: '', updateCheck: true, updateSkipped: '' },
};

// a copy of plain settings data (not structuredClone: macOS WebKit before Safari 15.4 lacks it and startup failed there)
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function merge<T>(def: T, val: any): T {
  if (val === undefined || val === null) return copy(def);
  if (Array.isArray(def) || typeof def !== 'object' || def === null) return (typeof val === typeof def ? val : copy(def)) as T;
  const out: any = {};
  for (const k of Object.keys(def as any)) out[k] = merge((def as any)[k], val[k]);
  return out;
}

export async function loadSettings(): Promise<Settings> {
  const raw = await window.host.loadSettings();
  const s = merge(DEFAULT_SETTINGS, raw ?? {});
  if (!raw) s.ui.newsSeen = 'new';
  s.audio.fx = readAudioFx(s.audio.fx);
  s.video.crtCustom = readCrtParams(s.video.crtCustom);
  if (!CRT_LOOK_NAMES.some(([k]) => k === s.video.crtLook)) s.video.crtLook = 'off';
  return s;
}

let saveTimer: number | undefined;
export function saveSettings(s: Settings): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => window.host.saveSettings(s), 300);
}

/** Save now, without the delay (before the window closes). */
export async function flushSettings(s: Settings): Promise<void> {
  clearTimeout(saveTimer);
  await window.host.saveSettings(s);
}

export const SID2_ADDRESSES = [0, 0xd420, 0xd440, 0xd500, 0xd600, 0xde00, 0xdf00];
export const REU_SIZES = [0, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
export const TURBO_SPEEDS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 77];

export function keyLabel(code: string): string {
  if (!code) return '—';
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  if (arrows[code]) return arrows[code];
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')
    .replace('ControlRight', 'R-Ctrl').replace('ControlLeft', 'L-Ctrl')
    .replace('ShiftLeft', 'L-Shift').replace('ShiftRight', 'R-Shift').replace('AltLeft', 'L-Alt').replace('AltRight', 'R-Alt');
}
