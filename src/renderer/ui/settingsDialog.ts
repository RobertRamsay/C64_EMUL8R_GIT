// Settings dialog: machine, video, audio, input (joystick redefinition), ROMs,
// Ultimate options and keyboard shortcut reference.

import type { App } from '../app';
import type { TurboControl } from '../../core/c64';
import { ALL_C64_KEYS, C64Key } from '../../core/keyboard';
import { DEVICE_NAMES } from '../input';
import { JOY_DIRS, JoyDir, REU_SIZES, ROM_SIZES, RomKind, SID2_ADDRESSES, TURBO_SPEEDS, keyLabel } from '../settings';
import { openUltimateSetup } from './ultimateSetup';
import { btn, clear, h, hex4, toast } from './dom';
import { makeMovable } from './movable';
import { CRT_LOOK_NAMES, CRT_RANGES, crtParamsOf, type CrtLook, type CrtParams } from '../crt';
import { DEFAULT_AUDIO_FX, EQ_BANDS, EQ_MAX_DB, EQ_PRESETS, type ReverbKind } from '../../core/audiofx';
import { c64uPing, C64uError } from '../c64u';

type Page = 'machine' | 'video' | 'audio' | 'input' | 'roms' | 'ultimate' | 'basic' | 'keys';

const PAGES: [Page, string][] = [
  ['machine', 'Machine'], ['video', 'Video'], ['audio', 'Audio'], ['input', 'Input & joysticks'],
  ['roms', 'ROMs'], ['ultimate', 'Ultimate'], ['basic', 'EMUL8R Code'], ['keys', 'Shortcuts'],
];

export function openSettings(app: App, start: Page = 'machine'): void {
  const root = document.getElementById('modal-root')!;
  const nav = h('div', { class: 'modal-nav' });
  const page = h('div', { class: 'modal-page' });
  let current = start;
  let liveTimer = 0;
  const close = () => {
    clearInterval(liveTimer);
    movable.stop();
    app.input.capture = null; app.input.gamepadCapture = null;
    clear(root);
    app.persist();
    app.applySettings();
    if (!app.ubEditor.isFull) document.getElementById('screen-wrap')!.focus();
  };
  const head = h('div', { class: 'modal-head' }, h('h2', {}, 'Settings'), btn('', { icon: 'close', cls: 'icon small', onClick: close }));
  const modal = h('div', { class: 'modal settings' }, head,
    h('div', { class: 'modal-body' }, nav, page),
    h('div', { class: 'modal-foot' }, btn('Done', { cls: 'primary', onClick: close })));
  // moved aside, it stays open while the C64 screen is watched: a click there no longer closes it
  const back = h('div', { class: 'modal-back clear', onMousedown: (e: MouseEvent) => { if (e.target === back && !movable.moved) close(); } }, modal);
  const movable = makeMovable(modal, head, { w: 520, h: 260 }, app.settings.ui.settingsBox, (b) => { app.settings.ui.settingsBox = b; app.persist(); });
  back.addEventListener('close', close);
  clear(root).append(back);

  const show = (p: Page) => {
    current = p;
    clearInterval(liveTimer);
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.page === p));
    clear(page);
    const r = renderers[p](app, page);
    if (typeof r === 'function') liveTimer = window.setInterval(r, 50);
  };
  for (const [id, label] of PAGES) {
    const b = h('button', { onClick: () => show(id) }, label);
    b.dataset.page = id;
    nav.append(b);
  }
  show(current);
}

// ------------------------------------------------------------- helpers
function field(label: string, control: HTMLElement, desc?: string): HTMLElement {
  return h('div', { class: 'field' }, h('label', {}, label), control, desc ? h('div', { class: 'desc' }, desc) : null);
}

function select<T extends string | number>(value: T, options: [T, string][], onChange: (v: T) => void): HTMLSelectElement {
  const s = h('select', { class: 'inp' });
  for (const [v, l] of options) {
    const o = h('option', { value: String(v) }, l);
    if (v === value) o.selected = true;
    s.append(o);
  }
  s.addEventListener('change', () => {
    const raw = s.value;
    const v = (typeof value === 'number' ? Number(raw) : raw) as T;
    onChange(v);
  });
  return s;
}

function textInput(value: string, placeholder: string, onChange: (v: string) => void): HTMLInputElement {
  const i = h('input', { class: 'inp', type: 'text', value, placeholder, spellcheck: false, onChange: () => onChange(i.value) }) as HTMLInputElement;
  return i;
}

function passwordInput(value: string, onChange: (v: string) => void): HTMLInputElement {
  const i = h('input', { class: 'inp', type: 'password', value, onChange: () => onChange(i.value) }) as HTMLInputElement;
  return i;
}

function startAddr(app: App): HTMLElement {
  const i = h('input', { class: 'inp hex', placeholder: 'auto', value: app.settings.ui.startAddr, style: 'width:80px' }) as HTMLInputElement;
  i.addEventListener('keydown', (e) => e.stopPropagation());
  i.addEventListener('change', () => {
    const t = i.value.trim().replace(/^\$|^0x/i, '');
    if (t && !/^[0-9a-f]{1,4}$/i.test(t)) { toast('Start address: up to 4 hex digits, or blank for automatic', true); i.value = app.settings.ui.startAddr; return; }
    app.settings.ui.startAddr = t.toUpperCase(); i.value = app.settings.ui.startAddr; app.persist();
  });
  return i;
}

function checkbox(value: boolean, label: string, onChange: (v: boolean) => void): HTMLElement {
  const i = h('input', { type: 'checkbox', checked: value, onChange: () => onChange(i.checked) }) as HTMLInputElement;
  return h('label', { class: 'chk' }, i, label);
}

function range(value: number, min: number, max: number, onChange: (v: number) => void, suffix = '', step = 1): HTMLElement {
  const out = h('span', { class: 'mono muted', style: 'min-width:52px;display:inline-block' }, `${value}${suffix}`);
  const r = h('input', { type: 'range', min, max, step, value, onInput: () => { out.textContent = r.value + suffix; onChange(Number(r.value)); } }) as HTMLInputElement;
  return h('div', { class: 'row' }, r, out);
}

/** Adjust the look (Settings > Video): sliders for every part of the CRT filter. edit() hands back the
 *  custom look to change (making it first); the sliders show the look in use. */
let crtAdjustOpen = false;
function crtAdjustPanel(k: CrtParams, edit: () => CrtParams, apply: () => void): HTMLElement {
  const set = <K extends keyof CrtParams>(key: K, val: CrtParams[K]) => { edit()[key] = val; apply(); };
  /** a slider in the units it shows: scale turns the setting into them (100 for per cent) */
  const slider = (key: Exclude<keyof CrtParams, 'maskType'>, label: string, scale: number, suffix: string, step: number, hint?: string) => {
    const [lo, hi] = CRT_RANGES[key];
    // in whole steps, without float leftovers (0.6000000000000001)
    const dec = (String(step).split('.')[1] ?? '').length;
    const show = (x: number) => Number((Math.round(x * scale / step) * step).toFixed(dec));
    return field(label, range(show(k[key]), show(lo), show(hi), (x) => set(key, x / scale), suffix, step), hint);
  };
  const box = h('details', { class: 'adjust', open: crtAdjustOpen }) as HTMLDetailsElement;
  box.addEventListener('toggle', () => { crtAdjustOpen = box.open; });
  box.append(
    h('summary', {}, 'Adjust the look'),
    h('p', { class: 'hint' }, 'The CRT filter in detail. Changing anything here makes your own look (Custom); picking a look above sets them all again.'),
    field('Mask', select<CrtParams['maskType']>(k.maskType, [['grille', 'Aperture grille (stripes)'], ['slot', 'Slot mask'], ['dots', 'Phosphor dots (honeycomb)'], ['none', 'None']], (x) => set('maskType', x))),
    slider('mask', 'Mask strength', 100, '%', 1),
    slider('dotScale', 'Dot size', 100, '%', 5, 'How big the phosphor dots of the honeycomb mask are (100% is about a third of an C64 pixel).'),
    slider('sharp', 'Sharpness', 100, '', 1, 'Across the picture: below 0 a TV’s soft blend, above 0 crisp pixels.'),
    slider('blur', 'Pixel blur', 1, ' px', 0.05, 'A soft Gaussian blur across, in C64 pixels.'),
    slider('thick', 'Scanline beams', 100, '%', 1, 'How tall each line’s beam is: smaller leaves darker gaps (the Scanlines slider above sets how dark).'),
    slider('glow', 'Glow', 100, '%', 1, 'Light spread round bright parts.'),
    slider('fringe', 'Colour fringe', 1, '', 0.05, 'Red and blue a little to either side, as a TV’s colour phasing.'),
    slider('contrast', 'Contrast', 100, '%', 1),
    slider('vignette', 'Vignette', 100, '%', 1, 'Darker towards the corners.'),
    slider('flicker', 'Flicker', 100, '%', 0.5),
    slider('noise', 'Noise', 100, '%', 0.5),
  );
  return box;
}

/** Adjust the sound (Settings > Audio): stereo width, equaliser, echo, reverb after the SID, recordings */
let soundAdjustOpen = false;
function soundAdjustPanel(app: App, rerender: () => void): HTMLElement {
  const a = app.settings.audio;
  const apply = () => { app.audioFx.set(a.fx); app.persist(); };
  const fx = () => a.fx;
  const presetOf = () => EQ_PRESETS.find(([, , g]) => g.every((x, i) => x === fx().eq[i]))?.[0] ?? 'custom';
  const presetSel = select<string>(presetOf(), [...EQ_PRESETS.map(([k, l]) => [k, l] as [string, string]), ['custom', 'Custom (your own)']], (k) => {
    const p = EQ_PRESETS.find(([q]) => q === k);
    if (!p) return;
    fx().eq = [...p[2]]; apply(); rerender();
  });
  const band = (f: number) => f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`;
  const box = h('details', { class: 'adjust', open: soundAdjustOpen }) as HTMLDetailsElement;
  box.addEventListener('toggle', () => { soundAdjustOpen = box.open; });
  box.append(
    h('summary', {}, 'Adjust the sound'),
    h('p', { class: 'hint' }, 'Effects on what you hear, after the SID itself. The program is not changed, and everything off is the plain SID sound.'),
    field('Stereo width', range(fx().width, 0, 100, (x) => { fx().width = x; apply(); }, '%'),
      'For stereo tunes on two SIDs, which play fully left and fully right (100%). About 70% is easier on headphones; 0% is mono. One SID is always in the middle.'),
    h('div', { class: 'sect-title' }, 'Equaliser'),
    field('Curve', presetSel),
    ...EQ_BANDS.map((f, i) => field(band(f), range(fx().eq[i], -EQ_MAX_DB, EQ_MAX_DB, (x) => { fx().eq[i] = x; apply(); presetSel.value = presetOf(); }, ' dB'))),
    h('div', { class: 'sect-title' }, 'Echo'),
    field('Echo', checkbox(fx().echo, 'On (in stereo, each repeat crosses to the other side)', (x) => { fx().echo = x; apply(); })),
    field('Delay', range(fx().echoMs, 30, 1000, (x) => { fx().echoMs = x; apply(); }, ' ms', 10)),
    field('Repeats', range(fx().echoFeedback, 0, 90, (x) => { fx().echoFeedback = x; apply(); }, '%'), 'How much of each echo comes back again.'),
    field('Echo level', range(fx().echoMix, 0, 100, (x) => { fx().echoMix = x; apply(); }, '%')),
    h('div', { class: 'sect-title' }, 'Reverb'),
    field('Reverb', select<ReverbKind>(fx().reverb, [['off', 'Off'], ['room', 'Room'], ['hall', 'Hall'], ['plate', 'Plate (bright, dense)']], (x) => { fx().reverb = x; apply(); })),
    field('Reverb level', range(fx().reverbMix, 0, 100, (x) => { fx().reverbMix = x; apply(); }, '%')),
    h('div', { class: 'sect-title' }, 'Recording'),
    field('Recordings', checkbox(a.fxInRecordings, 'WAV recordings get these effects too', (x) => { a.fxInRecordings = x; app.persist(); }),
      'Off: recordings keep the sound exactly as the SID made it.'),
    h('div', { class: 'row', style: 'margin:8px 0 4px' }, btn('Reset the sound', { cls: 'small', icon: 'reset', onClick: () => {
      a.fx = { ...DEFAULT_AUDIO_FX, eq: [...DEFAULT_AUDIO_FX.eq] }; a.fxInRecordings = false; apply(); rerender();
    } })),
  );
  return box;
}

/** draws a page again in place, keeping its scroll position */
function again(app: App, el: HTMLElement, page: Page): () => void {
  return () => { const top = el.scrollTop; clear(el); renderers[page](app, el); el.scrollTop = top; };
}

const renderers: Record<Page, (app: App, el: HTMLElement) => void | (() => void)> = {
  machine(app, el) {
    const m = app.settings.machine;
    const reconfig = (hard = false) => { app.persist(); app.c64.applyConfig(app.sessionMachine()); app.c64.updateTraps(); app.applyVideoSettings(); if (hard) app.c64.hardReset(); app.updateStatus(); };
    el.append(
      h('div', { class: 'page-title' }, 'Machine'),
      field('Video standard', select(m.video, [['PAL', 'PAL (6569, 50 Hz, Europe)'], ['NTSC', 'NTSC (6567R8, 60 Hz, USA)']], (v) => { m.video = v; reconfig(true); }), 'Changing the standard performs a hard reset.'),
      field('SID chip', select(m.sidModel, [['6581', 'MOS 6581 (original C64)'], ['8580', 'MOS 8580 (C64C)']], (v) => { m.sidModel = v; reconfig(); })),
      field('Second SID (stereo)', select(m.sid2Address, SID2_ADDRESSES.map((a) => [a, a ? '$' + hex4(a) : 'None'] as [number, string]), (v) => { m.sid2Address = v; reconfig(); }), 'Stereo SID tunes usually use $D420 or $DE00. Left = SID 1, right = SID 2.'),
      field('Second SID model', select(m.sid2Model, [['6581', '6581'], ['8580', '8580']], (v) => { m.sid2Model = v; reconfig(); })),
      field('1541 drive mode', select(m.trueDrive ? 'true' : 'fast', [['true', 'True drive emulation (most compatible)'], ['fast', 'Fast virtual drive (instant LOAD/SAVE)']], (v) => { m.trueDrive = v === 'true'; reconfig(); }),
        'True drive emulation runs the real 1541 DOS and supports fast loaders. The fast virtual drive traps KERNAL LOAD/SAVE and loads instantly but only works with standard loaders.'),
      field('Auto warp', checkbox(m.autoWarp, 'Run at full speed during plain KERNAL disk loads (not demo/game loaders) and while the datasette motor is on', (v) => { m.autoWarp = v; app.persist(); }),
        'Loading (including in-game multi-loads) runs as fast as your PC allows; sound and normal speed return when the drive stops.'),
      field('Debug start', checkbox(app.settings.ui.debugStart, 'Start PRGs by jumping to their code: no SYS or RUN is typed', (v) => { app.settings.ui.debugStart = v; app.persist(); }),
        'Autostart normally types RUN or SYS at the READY prompt, which writes to the screen at $0400 and leaves the cursor blinking there. Debug start loads the PRG and jumps straight in, so code or data at the screen survives. Also from the command line: -debugstart, or -entry $1000.'),
      field('Debug start address', startAddr(app), 'Hex address to jump to. Blank: the address in a BASIC SYS line, else the load address.'),
      field('Updates', checkbox(app.settings.ui.updateCheck, 'Tell me when a new version is out', (v) => { app.settings.ui.updateCheck = v; app.persist(); }),
        'Looks up the latest version number on GitHub when C64EMUL8R starts. Nothing about you or your programs is sent. Help > Check for updates looks right away.'),
      field('Binary monitor', checkbox(app.settings.ui.binaryMonitor, 'Accept VICE binary monitor connections on 127.0.0.1:6502', (v) => {
        app.settings.ui.binaryMonitor = v; app.persist(); if (v) void app.startBinaryMonitor();
      }), 'Lets IDE debuggers and tools written for the VICE -binarymonitor option drive C64EMUL8R. Turning it off takes effect after a restart. The -binarymonitor command-line option starts it too.'),
      field('Claude MCP link', checkbox(app.settings.ui.mcpLink, 'Let Claude look at and tweak the running machine', (v) => {
        app.settings.ui.mcpLink = v; app.persist(); if (v) app.mcp.start(); else app.mcp.stop();
      }), 'Connects to the c64-emul8r MCP bridge (tools/c64-mcp) on 127.0.0.1:5175. Claude can take screenshots, read the VIC / SID / sprites, override colours and instrument settings, edit the palette and sprites, and patch values. Every change shows a note and can be undone (camera menu > Undo all Claude changes).'),
    );
  },

  video(app, el) {
    const v = app.settings.video;
    const apply = () => { app.persist(); app.applyVideoSettings(); };
    const rerender = again(app, el, 'video');
    const lookSel = select<CrtLook>(v.crtLook, CRT_LOOK_NAMES, (x) => {
      if (x === 'custom' && !v.crtCustom) v.crtCustom = { ...crtParamsOf(v.crtLook, null) ?? crtParamsOf('monitor', null)! };
      v.crtLook = x; apply(); rerender();
    });
    const look = crtParamsOf(v.crtLook, v.crtCustom);
    /** the custom look, made from the one showing when a slider first moves */
    const edit = () => {
      if (v.crtLook !== 'custom') { v.crtCustom = { ...crtParamsOf(v.crtLook, v.crtCustom)! }; v.crtLook = 'custom'; lookSel.value = 'custom'; }
      return v.crtCustom ??= { ...look! };
    };
    el.append(
      h('div', { class: 'page-title' }, 'Video'),
      field('Palette', select(v.palette, Object.keys(app.palettes).map((p) => [p, p] as [string, string]), (x) => { v.palette = x; apply(); renderPreview(); })),
      field('Borders', select(v.border, [['normal', 'Normal'], ['full', 'Full (all visible border)'], ['none', 'None (320×200 only)']], (x) => { v.border = x; apply(); })),
      field('Scale', select(v.scale, [[0, 'Fit window'], [1, '1×'], [2, '2×'], [3, '3×'], [4, '4×']], (x) => { v.scale = x; apply(); })),
      field('Scanlines', range(v.scanlines, 0, 80, (x) => { v.scanlines = x; apply(); }, '%')),
      field('CRT filter', lookSel, look && !app.video.crtOk
        ? '⚠ The graphics card or its driver does not offer WebGL 2 here, so the plain picture shows.'
        : 'Draws the picture as a tube would: beams, a mask and glow. Best at 3× size and up, or full screen. It takes the place of Smoothing and Pixel blend.'),
      ...(look ? [
        field('CRT brightness', range(v.crtBright, 70, 140, (x) => { v.crtBright = x; apply(); }, '%')),
        field('Curvature', checkbox(v.curvature, 'A curved screen', (x) => { v.curvature = x; apply(); })),
        crtAdjustPanel(look, edit, apply),
      ] : []),
      field('Smoothing', checkbox(v.smoothing, 'Bilinear filtering instead of sharp pixels', (x) => { v.smoothing = x; apply(); })),
      field('Pixel blend', select(v.blend, [['none', 'Off (square pixels)'], ['ang', 'ANG (diagonal edges)'], ['arc', 'ARC (rounded edges)'], ['scale2x', 'SCALE 2X (Scale2x)']], (x) => { v.blend = x; apply(); }),
        'Smooths staircase edges using the extra screen pixels. Only active when the screen is shown at 2× native size or larger.'),
    );
    const prev = h('div', { class: 'row', style: 'margin-top:10px' });
    const renderPreview = () => {
      clear(prev);
      (app.palettes[v.palette] ?? []).forEach((c, i) => prev.append(h('span', { class: 'swatch', title: String(i), style: `width:26px;height:26px;background:#${c}` })));
    };
    renderPreview();
    el.append(prev, field('Toolbar', checkbox(app.settings.ui.toolbarLabels, 'Show a name under every button', (x) => { app.settings.ui.toolbarLabels = x; app.persist(); app.paintLabels(); })));
  },

  audio(app, el) {
    const a = app.settings.audio;
    const apply = () => { app.persist(); app.audio.setVolume(a.volume / 100, !a.enabled); };
    el.append(
      h('div', { class: 'page-title' }, 'Audio'),
      field('Sound', checkbox(a.enabled, 'Enabled', (x) => { a.enabled = x; apply(); })),
      field('Volume', range(a.volume, 0, 100, (x) => { a.volume = x; apply(); }, '%')),
      field('Latency target', range(a.latencyMs, 30, 200, (x) => { a.latencyMs = x; apply(); }, ' ms'), 'Lower = more responsive, higher = fewer crackles on slow machines.'),
      field('SID engine', select(a.sidQuality, [['resample', 'Accurate — cycle-exact with sinc resampling'], ['fast', 'Fast — cycle-exact, simple averaging']], (x) => { a.sidQuality = x; app.persist(); app.applySettings(); }),
        'Our own reSID-style 6581/8580 model: per-cycle oscillators, envelopes, combined waveforms, non-linear DACs and filter.'),
      soundAdjustPanel(app, again(app, el, 'audio')),
      field('Sample rate', h('span', { class: 'mono' }, `${app.audio.sampleRate} Hz`)),
    );
  },

  input(app, el) {
    const inp = app.settings.input;
    const portCards = h('div', { class: 'ports' });
    const vizEls: Record<number, HTMLElement[]> = {};
    const devices = Object.keys(DEVICE_NAMES);
    const renderPorts = () => {
      clear(portCards);
      for (const p of [1, 2] as const) {
        const cells = Array.from({ length: 9 }, (_, i) => h('i', { class: i === 4 || i === 8 ? 'fire' : '', title: i === 8 ? 'Button 2' : '' }));
        vizEls[p] = cells;
        const devList = h('div', { style: 'display:flex;flex-direction:column;gap:3px;margin-top:6px' });
        for (const d of devices) {
          const on = inp.ports[p].includes(d);
          devList.append(checkbox(on, DEVICE_NAMES[d], (x) => {
            const other = p === 1 ? 2 : 1;
            inp.ports[p] = inp.ports[p].filter((q) => q !== d);
            if (x) { inp.ports[p].push(d); inp.ports[other] = inp.ports[other].filter((q) => q !== d); }
            app.persist(); renderPorts();
          }));
        }
        const auto = h('div', { style: 'margin-top:6px' });
        for (const d of inp.ports[p]) auto.append(checkbox(inp.autofire.includes(d), `Autofire on ${DEVICE_NAMES[d]}`, (x) => { inp.autofire = inp.autofire.filter((q) => q !== d); if (x) inp.autofire.push(d); app.persist(); }));
        portCards.append(h('div', { class: 'port-card' },
          h('h4', {}, `Control port ${p}`, h('span', { class: 'tb-spacer' }), h('div', { class: 'joyviz' }, ...cells)),
          h('div', { class: 'hint' }, p === 2 ? 'Most games use port 2.' : 'Used by some games and for 2-player modes.'),
          devList, auto));
      }
    };
    renderPorts();

    const keysetBlock = (id: 'A' | 'B') => {
      const ks = inp.keysets[id];
      const grid = h('div', { class: 'bind-grid' });
      for (const dir of JOY_DIRS) {
        const b = btn(keyLabel(ks[dir]), { cls: 'small bind-btn' });
        b.addEventListener('click', () => {
          b.classList.add('capturing'); b.textContent = 'press a key…';
          app.input.capture = (code) => {
            if (code !== 'Escape') {
              // a key can only be bound once inside a keyset
              for (const d of JOY_DIRS) if (ks[d] === code) ks[d] = '';
              ks[dir] = code;
            }
            app.persist();
            rerender();
          };
        });
        grid.append(h('span', { class: 'muted' }, dirName(dir)), b);
      }
      return h('div', { class: 'port-card' }, h('h4', {}, `Keyset ${id}`), grid,
        h('div', { class: 'hint', style: 'margin-top:6px' }, 'Click a button, then press the key (Esc keeps the old one). Keys in an active keyset no longer type on the C64. Button 2 is the C64GS second fire button, for programs that read it from $D419.'));
    };

    const gp = inp.gamepad;
    const gpBind = (label: string, list: number[], desc: string) => {
      const b = btn(list.length ? list.map((n) => 'B' + n).join(', ') : '—', { cls: 'small bind-btn' });
      b.addEventListener('click', () => {
        b.classList.add('capturing'); b.textContent = 'press pad button…';
        app.input.gamepadCapture = (n) => {
          const i = list.indexOf(n);
          if (i >= 0) list.splice(i, 1); else list.push(n);
          app.persist(); rerender();
        };
      });
      return [h('span', { class: 'muted', title: desc }, label), b] as HTMLElement[];
    };
    const keyMapList = h('div', { style: 'display:flex;flex-direction:column;gap:4px' });
    gp.keys.forEach((k, i) => {
      keyMapList.append(h('div', { class: 'row' },
        h('span', { class: 'mono' }, 'B' + k.button), '→',
        select(k.key, ALL_C64_KEYS.map((x) => [x, x] as [C64Key, string]), (v) => { k.key = v; app.persist(); }),
        btn('', { icon: 'close', cls: 'small icon', onClick: () => { gp.keys.splice(i, 1); app.persist(); rerender(); } })));
    });
    const addKey = btn('Add button → C64 key', { cls: 'small' });
    addKey.addEventListener('click', () => {
      addKey.classList.add('capturing'); addKey.textContent = 'press pad button…';
      app.input.gamepadCapture = (n) => { gp.keys.push({ button: n, key: 'SPACE' }); app.persist(); rerender(); };
    });
    const pads = h('div', { class: 'gp-list' });
    const padList = () => {
      const list = app.input.connectedPads();
      clear(pads).append(list.length ? list.map((p) => `Gamepad ${p.index + 1}: ${p.id}`).join('\n') : 'No gamepads detected — press a button on the pad to wake it up.');
    };
    padList();

    const rerender = () => { clear(el); renderers.input(app, el); };
    el.append(
      h('div', { class: 'page-title' }, 'Joystick ports'),
      h('div', { class: 'row', style: 'margin-bottom:8px' },
        btn('Swap ports', { icon: 'swap', cls: 'small', onClick: () => { app.swapPorts(); rerender(); } }),
        h('span', { class: 'hint' }, 'Ctrl+J swaps while playing. Tick several devices to share a port.')),
      portCards,
      h('div', { class: 'page-title', style: 'margin-top:14px' }, 'Keyboard joysticks'),
      h('div', { class: 'ports' }, keysetBlock('A'), keysetBlock('B')),
      h('div', { class: 'page-title', style: 'margin-top:14px' }, 'Gamepads'),
      h('div', { class: 'port-card' },
        h('div', { class: 'bind-grid' },
          ...gpBind('Fire', gp.fire, 'Buttons that press fire'),
          ...gpBind('Button 2 (C64GS)', gp.button2, 'Buttons that press the second fire button: $D419 (POTX) reads $00 while held, $FF when not'),
          ...gpBind('Up / jump', gp.up, 'Buttons that push the stick up (handy for jump)'),
          ...gpBind('Autofire', gp.autofire, 'Buttons that fire repeatedly'),
          h('span', { class: 'muted' }, 'Stick deadzone'), range(Math.round(gp.deadzone * 100), 5, 90, (x) => { gp.deadzone = x / 100; app.persist(); }, '%'),
          h('span', { class: 'muted' }, 'Autofire speed'), range(inp.autofireHz, 2, 25, (x) => { inp.autofireHz = x; app.persist(); }, ' Hz'),
        ),
        h('div', { class: 'sect-title' }, 'Pad buttons → C64 keys (e.g. Space, F1, RUN/STOP)'),
        keyMapList, h('div', { style: 'margin-top:6px' }, addKey),
        h('div', { class: 'sect-title' }, 'Connected'), pads,
        h('div', { class: 'hint' }, 'Left stick and D-pad always steer. Click a binding, then press the pad button to add/remove it.')),
      h('div', { class: 'page-title', style: 'margin-top:14px' }, 'Keyboard'),
      field('Key mapping', select(inp.keyMode, [['symbolic', 'Symbolic — type what is printed on your keys'], ['positional', 'Positional — C64 layout by key position']], (v) => { inp.keyMode = v; app.persist(); })),
      h('div', { class: 'hint' }, 'Esc = RUN/STOP · Tab/L-Ctrl = CTRL · L-Alt/End = C= · PgUp = RESTORE · Home = CLR/HOME · F1–F8 = function keys · Backspace = DEL · Insert = INST'),
    );
    // live joystick visualisation
    return () => {
      app.input.poll();
      for (const p of [1, 2] as const) {
        const v = p === 1 ? app.c64.joy1 : app.c64.joy2;
        const cells = vizEls[p];
        if (!cells) continue;
        const on = [false, !!(v & 1), false, !!(v & 4), !!(v & 16), !!(v & 8), false, !!(v & 2), p === 1 ? app.c64.joy1Button2 : app.c64.joy2Button2];
        cells.forEach((c, i) => c.classList.toggle('on', on[i]));
      }
      if (Math.random() < 0.05) padList();
    };
  },

  roms(app, el) {
    const list = h('table', { class: 'kv' });
    list.append(h('tr', {}, h('th', {}, 'ROM'), h('th', {}, 'File'), h('th', {})));
    const redraw = () => { clear(el); renderers.roms(app, el); };
    for (const k of Object.keys(ROM_SIZES) as RomKind[]) {
      const path = app.romPaths[k];
      list.append(h('tr', {}, h('td', {}, k), h('td', { class: 'rom-path', title: path ?? '' }, path ?? '— not found —'), h('td', { class: 'rom-pick' },
        app.settings.romFiles[k] ? btn('Find it for me', { cls: 'small', title: 'Forget the file you picked and look in the folders again', onClick: async () => { app.settings.romFiles[k] = ''; app.persist(); await app.loadRoms(); redraw(); } }) : '',
        btn('Choose file…', { cls: 'small', title: `Pick the ${k} ROM yourself, from any folder`, onClick: async () => { await app.chooseRomFile(k); redraw(); } }))));
    }
    el.append(
      h('div', { class: 'page-title' }, 'ROM images'),
      h('p', { class: 'muted' }, 'Choose your VICE folder and all four are found in it. If yours are in different places, pick each one with Choose file. C64EMUL8R also looks in its app data folder and in any VICE it can find.'),
      list,
      h('div', { class: 'row', style: 'margin-top:10px' },
        btn('Choose ROM folder…', { icon: 'open', onClick: async () => { await app.chooseRomDir(); redraw(); } }),
        btn('Re-scan', { icon: 'reset', onClick: async () => { await app.loadRoms(); redraw(); toast('ROMs re-scanned'); } })),
    );
  },

  ultimate(app, el) {
    const m = app.settings.machine;
    const reconfig = () => { app.persist(); app.c64.applyConfig(app.sessionMachine()); app.updateStatus(); };
    el.append(
      h('div', { class: 'page-title' }, 'C64 Ultimate / Ultimate-II+ features'),
      field('RAM Expansion Unit', select(m.reuSize, REU_SIZES.map((s) => [s, s === 0 ? 'Off' : s >= 1024 ? `${s / 1024} MB` : `${s} KB`] as [number, string]), (v) => { m.reuSize = v; reconfig(); }), '1700/1764/1750 compatible REU at $DF00 with DMA transfers, up to 16 MB like the Ultimate.'),
      field('CPU turbo', select(m.turbo, TURBO_SPEEDS.map((s) => [s, s === 1 ? '1 MHz (stock)' : `${s} MHz`] as [number, string]), (v) => { m.turbo = v; reconfig(); }), 'Ultimate 64 style turbo: the 6510 runs faster while video, timers and SID stay at normal speed.'),
      field('Badline timing', checkbox(m.badlines, 'Halt the CPU for badlines and sprite DMA in turbo', (v) => { m.badlines = v; reconfig(); }), 'As on a stock C64 the VIC steals these cycles; off gives turbo code all of them. At 1 MHz the CPU always halts.'),
      field('SID sockets', checkbox(m.sidSocket, 'Time SID access like real SID chips in the sockets', (v) => { m.sidSocket = v; reconfig(); }), 'In turbo, an Ultimate with real SID chips fitted slows down to 1 MHz for every read or write at $D400–$D7FF; its built-in UltiSID runs at full speed. Only the timing changes, not the sound. Off matches an Ultimate without SID chips.'),
      field('Turbo control', select(m.turboControl, [['manual', 'Manual (settings only)'], ['registers', 'U64 Turbo Registers ($D031)'], ['enableBit', 'Turbo Enable Bit ($D030 + $D031)'], ['c128', 'C128: 2 MHz mode ($D030)']] as [TurboControl, string][], (v) => { m.turboControl = v; reconfig(); }), 'Lets programs change speed and badline timing: $D031 bits 0–3 pick the speed (index 15 = 64 MHz), bit 7 turns badline timing off; $D030 bit 0 = 0 drops to 1 MHz with badlines. C128 is no Ultimate but a C128 in C64 mode, with CPU turbo at 1 MHz: $D030 bit 0 switches to 2 MHz, which programs do in the border because the screen shows garbage meanwhile. A reset returns to these settings.'),
      field('Command interface', checkbox(m.uci, 'Enable Ultimate Command Interface at $DF1C–$DF1F', (v) => { m.uci = v; reconfig(); }), 'Lets software detect the Ultimate (identification byte $C9).'),
      field('Ultimate Audio', checkbox(m.ultimateAudio, 'Map Ultimate Audio at $DF20–$DFFF', (v) => { m.ultimateAudio = v; reconfig(); }), 'The Ultimate’s 7-channel sample player: it plays 8 or 16-bit samples from REU memory (address $01000000 + REU offset) by itself, mixed with the SID. Off by default, as in the Ultimate’s C64 and Cartridge Settings menu. Command line: -ultimateaudio.'),
      field('Programs that need it', select(app.settings.ultimate.needPrompt, [['ask', 'Ask to switch to Ultimate 64 mode'], ['auto', 'Switch to Ultimate 64 mode automatically'], ['badge', 'Only show NEEDS ULTIMATE in the status bar']] as ['ask' | 'auto' | 'badge', string][], (v) => { app.settings.ultimate.needPrompt = v; app.persist(); }), 'When a program uses an REU, the turbo registers or the command interface while they are off. Switching turns them all on and restarts the program.'),
      field('File browser root', h('div', { class: 'row' },
        h('span', { class: 'mono' }, app.settings.ultimate.browseDir || '(home folder)'),
        btn('Choose…', { cls: 'small', onClick: async () => { const d = await window.host.chooseDir(app.settings.ultimate.browseDir || undefined); if (d) { app.settings.ultimate.browseDir = d; app.persist(); clear(el); renderers.ultimate(app, el); } } })),
        'The Ultimate-style file browser (Ctrl+U) opens this folder: Enter runs a file or looks inside a disk, Space mounts it without running, Backspace goes up a folder.'),
      h('div', { class: 'hint', style: 'margin-top:10px' }, 'Dual SID, SID player and the menu work like on the Ultimate. Stereo SID is set on the Machine page.'),
      h('div', { class: 'page-title', style: 'margin-top:18px' }, 'Real C64 Ultimate on the network'),
      h('div', { class: 'row', style: 'margin-bottom:8px' }, btn('Set it up step by step…', { cls: 'primary', icon: 'ultimate', title: 'Wi-Fi, finding it, its firmware and settings, and a test', onClick: () => openUltimateSetup(app, 0) })),
      field('IP address', h('div', { class: 'row' },
        textInput(app.settings.ultimate.device, '192.168.0.64', (v) => { app.settings.ultimate.device = v.trim(); app.persist(); }),
        btn('Test', { cls: 'small', onClick: async () => {
          const ip = app.settings.ultimate.device;
          if (!ip) { toast("Enter the Ultimate's IP address first", true); return; }
          try { const v = await c64uPing({ ip, password: app.settings.ultimate.password }); toast(`C64 Ultimate found at ${ip} (API ${v})`); }
          catch (e) { toast(e instanceof C64uError ? e.message : String(e), true, 5000); }
        } })),
        "Send to C64 Ultimate (Open menu, Ctrl+Shift+U) starts the program running here on the real machine over wired or Wi-Fi network: PRG, T64, CRT and SID files, and D64 disks (mounted on drive A, first program run). The address is shown on the Ultimate's menu under Network settings; turn on its Web Remote Control service."),
      field('Network password', passwordInput(app.settings.ultimate.password, (v) => { app.settings.ultimate.password = v; app.persist(); }), 'Only if one is set on the Ultimate. Leave blank otherwise.'),
    );
  },

  basic(app, el) {
    const s = app.settings.ub;
    el.append(
      h('div', { class: 'page-title' }, 'EMUL8R Code'),
      field('Files added to a program', select(s.addFiles, [['ask', 'Ask each time'], ['copy', 'Copy into the project'], ['link', 'Link to the original']], (v) => { s.addFiles = v; app.persist(); }),
        'For sprites, pictures, maps, music and other files from outside the program\u2019s folder. A copy keeps working when you move or share the project; a link uses the file where it is, with any changes made to it. Files already in the program\u2019s folder are used as they are.'),
    );
  },

  keys(_app, el) {
    const rows: [string, string][] = [
      ['Ctrl+O', 'Open & autostart'], ['Drag & drop', 'Autostart (hold Shift to only attach)'], ['Ctrl+U', 'Ultimate-style file browser'], ['Ctrl+E', 'EMUL8R Code editor (Ctrl+Enter or F5 runs the program, Ctrl+Shift+Enter on a real C64 Ultimate)'], ['Ctrl+Shift+E', 'EMUL8R Code over the whole window, or beside the C64 screen'], ['Ctrl+F / Ctrl+H / Ctrl+/', 'In EMUL8R Code: find / replace / comment lines'], ['Ctrl+Shift+U', 'Send the program to a real C64 Ultimate'],
      ['F9 / Ctrl+P', 'Pause / resume'], ['Ctrl+R / Ctrl+Shift+R', 'Soft / hard reset'], ['Ctrl+W', 'Warp mode'], ['Ctrl+Shift+F', 'Freeze (Action Replay, Final Cartridge III)'],
      ['Ctrl+S / Ctrl+L', 'Quick save / load state'], ['Ctrl+Z (hold)', 'Rewind'], ['Ctrl+J', 'Swap joystick ports'],
      ['Ctrl+Shift+V', 'Type clipboard text'], ['Ctrl+Enter', 'Fullscreen'], ['F12 / Ctrl+D', 'Toggle debugger'],
      ['F10', 'Step over (debugger)'], ['F11 / Shift+F11', 'Step into / step out'],
      ['Esc', 'RUN/STOP'], ['PgUp', 'RESTORE'], ['Tab, L-Ctrl', 'CTRL'], ['L-Alt, End', 'C= (Commodore)'],
      ['Esc+PgUp', 'RUN/STOP + RESTORE'], ['Shift+End', 'SHIFT + C= (upper / lower case)'], ['Shift+Home', 'CLR (clear the screen)'],
    ];
    const t = h('table', { class: 'kv' });
    for (const [k, d] of rows) t.append(h('tr', {}, h('td', { class: 'mono' }, k), h('td', {}, d)));
    el.append(h('div', { class: 'page-title' }, 'Keyboard shortcuts'), t);
  },
};

function dirName(d: JoyDir): string {
  return { up: 'Up', down: 'Down', left: 'Left', right: 'Right', fire: 'Fire', fire2: 'Fire (alt)', button2: 'Button 2' }[d];
}
