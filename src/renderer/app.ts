// C64EMUL8R renderer entry: wires the machine to video/audio/input, runs the
// frame loop, and hosts the toolbar, status bar, debugger and dialogs.

import './tauriHost'; // provides window.host in the Tauri build
import { C64, StopReason, type DirectStart } from '../core/c64';
import { C64_COLOR_NAMES, PALETTES, parseVpl } from '../core/palettes';
import { cssColour } from './ui/spriteEditor';
import { PaletteEditor } from './ui/paletteEditor';
import { installScreenPick, picking } from './ui/screenPick';
import { McpLink } from './mcp';
import { engineInfo, slowExplanation, type EngineInfo } from './perf';
import { c64uSend, C64uError } from './c64u';
import { attachMedia, detectMedia, loadReuImage, parseSid, reuCompanion, siblingReu, startSid, SidInfo, MEDIA_EXTENSIONS } from '../core/loaders';
import { D64 } from '../core/d64';
import { harrierConfig, harrierFiles, harrierLauncher } from '../core/harrier';
import { crc32 } from '../core/sevenzip';
import { archiveDir, filterMediaFiles, findArchiveCfg, isArchive, planArchive, shortName, unpackArchiveAll, type ArchiveFile } from '../core/archive';
import { MemoryUciFs, normUciPath, parseUltimateCfg, type UltimateCfgOverride } from '../core/uci';
import { parseLabels } from '../core/monitor';
import { BinaryMonitor } from '../core/binmon';
import { deserializeState, serializeState } from '../core/snapshot';
import { WAV_MAX_SECONDS, WavRecorder } from '../core/wav';
import { isMovedOnly, findActors } from '../core/framediff';
import { SPRITES_ONLY_KEY } from '../core/vic';
import { AudioOut } from './audio';
import { Video } from './video';
import { crtParamsOf } from './crt';
import { AudioFx } from '../core/audiofx';
import { C64_KEYS, InputManager, DEVICE_NAMES } from './input';
import { ROM_SIZES, RomKind, Settings, flushSettings, keyLabel, loadSettings, saveSettings, REU_SIZES, TURBO_SPEEDS } from './settings';
import { btn, dropdown, h, icon, installTooltips, menuItem, toast, clear, hex4 } from './ui/dom';
import { choose } from './ui/ubAssets';
import { openSettings } from './ui/settingsDialog';
import { greet, showNews, startTour } from './ui/tour';
import { checkForUpdate } from './ui/update';
import { howToUpdate } from './ui/howToUpdate';
import { FROM } from './ui/ubReference';
import { openUltimateSetup } from './ui/ultimateSetup';
import { DebuggerUI } from './ui/debugger';
import { UltimateMenu } from './ui/ultimate';
import { UBEditor } from './ui/ubEditor';
import type { ProjectMachine } from '../core/devproject';
import { DEMOS } from './demos';

type SpriteView = 'all' | 'background' | 'sprites';
const SPRITE_VIEW_NEXT: Record<SpriteView, SpriteView> = { all: 'background', background: 'sprites', sprites: 'all' };
const SPRITE_VIEW_LABEL: Record<SpriteView, string> = { all: 'Show everything', background: 'Hide sprites (background only)', sprites: 'Sprites only (hide the background)' };
const SPRITE_VIEW_ICON: Record<SpriteView, string> = { all: 'sprite', background: 'spriteoff', sprites: 'spriteonly' };

/** How a project's program runs: the C64 it wants, where it starts (BASIC's RUN, if not said), and what to do once it has. */
export interface ProgramRun { machine?: ProjectMachine; direct?: number; started?: () => void }

export class App {
  c64 = new C64();
  settings!: Settings;
  input!: InputManager;
  audio = new AudioOut();
  video!: Video;
  debugger!: DebuggerUI;
  ultimate!: UltimateMenu;
  running = false;
  warp = false;
  palettes: Record<string, string[]> = { ...PALETTES };
  romPaths: Record<string, string> = {};
  mediaLabel = '';
  sidInfo: SidInfo | null = null;
  sidSong = 0;
  private acc = 0;
  private lastTime = 0;
  private lastUi = 0;
  private lastStatus = 0;
  private speedFrames = 0;
  /** time spent emulating and drawing this second, and the per-frame average of the last one */
  private emuMs = 0;
  private msPerFrame = 0;
  /** seconds in a row below full speed (not warping): after a few the speed readout explains why */
  private slowSecs = 0;
  readonly engine: EngineInfo = engineInfo();
  private speedTime = 0;
  speedPct = 0;
  private rewind: any[] = [];
  private rewindEvery = 25;
  private quickSnap: any = null;
  /** beam scrub: a crosshair follows the mouse, left click runs to it, right click goes back a frame */
  beamScrub = false;
  /** while the debugger is open: machine state and picture at the start of each frame and before each scrub */
  private beamHist: { state: any; fb: Uint8Array; joy1: number; joy2: number; b1: boolean; b2: boolean }[] = [];
  private beamMouse: { x: number; y: number } | null = null;
  private beamReadout!: HTMLElement;
  private pauseBtn!: HTMLButtonElement;
  private warpBtn!: HTMLButtonElement;
  private sprBtn!: HTMLButtonElement;
  private snapBtn!: HTMLButtonElement;
  private keysBtn!: HTMLButtonElement;
  /** full screen with no UI at all (Alt+Enter) */
  private pure = false;
  private pureWasFull = false;
  private pureIdle = 0;
  private joyKeysSig = '';
  private dbgBtn!: HTMLButtonElement;
  private speedBtn!: HTMLButtonElement;
  private ultimateBtn!: HTMLButtonElement;
  /** the EMUL8R BASIC editor pane */
  ubEditor!: UBEditor;
  private sidBar!: HTMLElement;
  private sidPrevBtn!: HTMLButtonElement;
  private sidNextBtn!: HTMLButtonElement;
  private sidSongBtn!: HTMLButtonElement;
  /** the file last autostarted: REBOOT loads it again */
  private lastStart: { name: string; data: Uint8Array; path?: string; ubSid2?: number; run?: ProgramRun } | null = null;
  /** the program last started (SID tunes too): "Send to C64 Ultimate" sends it */
  private sendable: { name: string; data: Uint8Array; path?: string } | null = null;
  private c64uBusy = false;
  binmon: BinaryMonitor | null = null;
  /** Claude MCP link (off unless switched on in Settings) */
  mcp = new McpLink(this);
  private binmonQueue: Promise<unknown> = Promise.resolve();

  async start(): Promise<void> {
    this.settings = await loadSettings();
    this.input = new InputManager(this.c64, this.settings);
    this.video = new Video(document.getElementById('screen') as HTMLCanvasElement, document.getElementById('screen-wrap')!);
    let rate = 44100;
    try { rate = await this.audio.init(); } catch (e) { console.warn('audio init failed', e); }
    this.c64.applyConfig({ ...this.settings.machine, sampleRate: rate, driveEnabled: true });
    this.c64.onLog = (m) => this.debugger?.log(m);
    // Ultimate runtime palette (command interface SET_PALETTE): overrides the
    // palette from the settings until RESET_PALETTE.
    this.c64.uci.basePalette = () => this.settingsPaletteHex().flatMap((h) => {
      const v = parseInt(h, 16); return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
    });
    // only the colours change: no re-layout, so dragging a colour picker stays smooth
    this.c64.uci.onPalette = () => { this.video.setPalette(this.screenPaletteHex()); this.video.redraw(); };
    this.ubEditor = new UBEditor(this);
    this.c64.onFreezeBlocked = () => toast('This program blocks the freeze button (it keeps the NMI line busy). Try again at another moment, or use a snapshot (Ctrl+S)', true, 6000);
    this.buildToolbar();
    this.buildReuStatus();
    document.getElementById('brand-ver')!.textContent = 'v' + __APP_VERSION__;
    const closeBtn = document.getElementById('brand-close')!;
    closeBtn.addEventListener('click', () => void this.closeApp());
    // keys on the focused button are the button's, not the C64's (Enter/Space would be RETURN/SPACE, Tab is CTRL)
    closeBtn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) void this.closeApp(); }
      else if (e.key === 'Tab') e.stopPropagation();
    });
    closeBtn.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') e.stopPropagation(); });
    document.getElementById('st-version')!.textContent = 'v' + __APP_VERSION__;
    window.host.setTitle(`C64EMUL8R ${__APP_VERSION__}`);
    this.debugger = new DebuggerUI(this);
    this.ultimate = new UltimateMenu(this);
    this.applySettings();
    this.bindEvents();
    this.bindBeamScrub();
    this.bindMouseCapture();
    installScreenPick(this);
    await this.loadRoms();
    requestAnimationFrame(this.tick);
    if (this.settings.ui.binaryMonitor) void this.startBinaryMonitor();
    if (this.settings.ui.mcpLink) this.mcp.start();
    if (this.settings.ui.symbolPath) {
      try { await this.loadLabelsFile(this.settings.ui.symbolPath); }
      catch (e) { this.debugger.log(`Cannot load startup symbols: ${(e as Error).message}`); }
    }
    const launch = await window.host.args();
    this.handleLaunch(launch);
    window.host.onLaunchArgs((a) => this.handleLaunch(a));
    // the title bar's X, Alt+F4: save first, as our own close button does
    window.host.onClosing(() => void this.closeApp());
    this.engineNotice();
    // not when a build tool or a double-clicked file started it: that program comes first
    this.mayGreet = !launch?.file;
    this.greetOnce();
    if (!launch?.file) void checkForUpdate(this);
    if (screen.availWidth < 800 || screen.availHeight < 600) toast(`This screen has room for ${screen.availWidth} x ${screen.availHeight}; C64EMUL8R needs 800 x 600, so some parts may not fit. A lower display scale in the system settings gives it more room.`, true, 9000);
  }

  private mayGreet = false;
  /** The tour or what's new, once the C64 is running (it may still be waiting for its ROMs). */
  private greetOnce(): void { if (this.mayGreet && this.running) { this.mayGreet = false; greet(this); } }

  /** Once per engine version: say so if the system web engine is old, and how to update it. */
  private engineNotice(): void {
    const e = this.engine;
    if (!e.old || this.settings.ui.engineNotice === e.key || (window as any).C64EMUL8R_NO_NOTICE) return;
    const url = 'https://developer.microsoft.com/microsoft-edge/webview2/';
    const win = e.chromium !== null;
    const close = (remember: boolean) => {
      if (remember) { this.settings.ui.engineNotice = e.key; this.persist(); }
      back.remove();
    };
    const body = win ? [
      h('p', {}, `C64EMUL8R runs inside ${e.name}, and the one on this PC is version ${e.chromium}${e.year ? `, from about ${e.year}` : ''}. ` +
        'Microsoft normally keeps it up to date through the Edge updater, so it may have stopped updating if Edge was removed.'),
      h('p', {}, 'An old engine runs the emulator noticeably slower (the whole C64 runs on one CPU core), and it misses security fixes. ' +
        'You can update it without installing the Edge browser: download the "Evergreen Standalone Installer" (x64) from Microsoft:'),
      h('p', {}, h('code', {}, url)),
      h('p', {}, 'Without the Edge updater it will not update itself, so run that installer again now and then.'),
    ] : [
      h('p', {}, `C64EMUL8R runs inside ${e.name}, and the one on this Mac is out of date (it lacks ${e.missing.join(', ')}).`),
      h('p', {}, 'It is updated together with Safari: use Software Update in System Settings (or System Preferences) to get the latest Safari your macOS supports. ' +
        'An old engine runs the emulator slower and misses security fixes.'),
    ];
    const back = h('div', { class: 'modal-back' },
      h('div', { class: 'modal notice' },
        h('div', { class: 'modal-head' }, h('h2', {}, 'Your system web engine is out of date'), btn('', { icon: 'close', cls: 'icon small', onClick: () => close(false) })),
        h('div', { class: 'modal-page' }, ...body),
        h('div', { class: 'modal-foot' },
          win ? btn('Copy link', { onClick: () => { void navigator.clipboard?.writeText(url).then(() => toast('Link copied')); } }) : '',
          btn('Remind me next time', { onClick: () => close(false) }),
          btn("OK, don't show again", { cls: 'primary', onClick: () => close(true) }))));
    back.addEventListener('close', () => close(false));
    document.body.append(back);
  }

  // --------------------------------------------------------------- ROMs
  async loadRoms(dir?: string): Promise<boolean> {
    const r = await window.host.findRoms(dir ?? (this.settings.romDir || undefined));
    for (const k of Object.keys(ROM_SIZES) as RomKind[]) {
      const p = this.settings.romFiles[k];
      if (!p) continue;
      // a picked file that has gone or changed: use the one found in the folders, if any
      try {
        const data: Uint8Array = await window.host.readFile(p);
        if (ROM_SIZES[k].includes(data.length)) { r.paths[k] = p; r.data[k] = data; }
      } catch { /* not there */ }
    }
    this.romPaths = r.paths;
    const { basic, kernal, chargen, dos1541 } = r.data;
    const welcome = document.getElementById('welcome')!;
    if (!basic || !kernal || !chargen) {
      this.running = false;
      welcome.hidden = false;
      const need = { basic, kernal, chargen }, missing = Object.entries(need).filter(([, d]) => !d).map(([k]) => k);
      const os = /Mac/.test(navigator.platform) ? 'mac' : /Win/.test(navigator.platform) ? 'win' : 'linux';
      const steps = os === 'linux'
        ? ['Get the ROM files basic, kernal, chargen and dos1541. VICE\u2019s source download has them; Ubuntu\u2019s and Debian\u2019s VICE packages leave them out.',
          'Put them in ~/.config/c64emul8r/roms, or use Choose folder below.']
        : ['Download VICE. It\u2019s free, and it comes with the ROMs.',
          os === 'mac' ? 'Drag its folder into Applications.' : 'Unzip it into your Downloads folder, or anywhere you like.',
          `Come back here. C64EMUL8R looks again by itself${os === 'win' ? '; if you put VICE somewhere else, use Choose folder below' : ''}.`];
      clear(welcome).append(h('div', { class: 'welcome-card' },
        h('h2', {}, 'One thing to do first'),
        h('p', {}, 'Every C64 emulator needs the ROMs: the software built into the real C64. They are copyrighted, so they can\u2019t come with C64EMUL8R. Another free emulator, VICE, includes them. You only need its files: C64EMUL8R is a separate program, and you never have to open VICE.'),
        h('ol', {}, ...steps.map((t) => h('li', {}, t))),
        h('p', { class: 'hint' }, missing.length === 3 ? 'No ROMs found yet.' : `Still missing: ${missing.join(', ')}.`),
        h('div', { class: 'row' },
          btn(os === 'linux' ? 'VICE website' : 'Get VICE', { cls: 'primary', icon: 'load', title: 'Opens vice-emu.sourceforge.io in your browser', onClick: () => void window.host.openUrl('https://vice-emu.sourceforge.io/index.html#download') }),
          btn('Look again', { icon: 'reset', onClick: async () => { if (!(await this.loadRoms())) toast('No complete set of ROMs found yet', true); } }),
          btn('Choose folder\u2026', { icon: 'open', title: 'The VICE folder, or any folder with the files basic, kernal, chargen and dos1541', onClick: () => void this.chooseRomDir() }))));
      return false;
    }
    welcome.hidden = true;
    this.c64.loadRoms({ basic, kernal, chargen, dos1541 });
    this.c64.applyConfig({ trueDrive: this.settings.machine.trueDrive });
    if (!dos1541 && this.settings.machine.trueDrive) toast('No 1541 DOS ROM found: using fast virtual drive', true, 4000);
    this.c64.updateTraps();
    // palettes from the VICE folder
    if (r.paths.kernal) {
      const vpls: { name: string; text: string }[] = await window.host.listPalettes(r.paths.kernal);
      for (const p of vpls) { const cols = parseVpl(p.text); if (cols) this.palettes['VICE: ' + p.name] = cols; }
      this.applyVideoSettings();
    }
    this.c64.hardReset();
    this.running = true;
    this.greetOnce();
    this.debugger.log(`ROMs: ${Object.entries(r.paths).map(([k, p]) => `${k}=${p}`).join('  ')}`);
    return true;
  }

  async chooseRomDir(): Promise<void> {
    const d = await window.host.chooseDir(this.settings.romDir || undefined);
    if (!d) return;
    this.settings.romDir = d;
    saveSettings(this.settings);
    if (!(await this.loadRoms(d))) toast('No complete ROM set found in that folder', true);
  }

  /** Pick the file for one ROM, wherever it is. */
  async chooseRomFile(kind: RomKind): Promise<void> {
    const f = await window.host.openFile({ filters: [{ name: 'All files', extensions: ['*'] }], defaultPath: this.romPaths[kind] ?? (this.settings.romDir || undefined) });
    if (!f) return;
    if (!ROM_SIZES[kind].includes(f.data.length)) {
      toast(`${f.name} is not a ${kind} ROM: that is ${ROM_SIZES[kind].map((n) => `${n / 1024} KB`).join(' or ')}`, true, 5000);
      return;
    }
    this.settings.romFiles[kind] = f.path;
    saveSettings(this.settings);
    await this.loadRoms();
  }

  // ------------------------------------------------------------ settings
  applySettings(): void {
    const s = this.settings;
    // Changing joystick or video preferences must not remove a running game's REU.
    this.c64.applyConfig(this.sessionMachine());
    this.c64.updateTraps();
    this.applyVideoSettings();
    this.audio.setVolume(s.audio.volume / 100, !s.audio.enabled);
    this.audioFx.set(s.audio.fx);
    this.c64.sid.quality = s.audio.sidQuality;
    if (this.c64.sid2) this.c64.sid2.quality = s.audio.sidQuality;
    this.c64.heatEnabled = s.ui.debugger && s.ui.heatmap;
    this.c64.historyEnabled = s.ui.debugger && s.ui.history;
    this.setDebugger(s.ui.debugger, false);
    this.updateStatus();
  }

  /** The palette chosen in the settings, as 16 RRGGBB strings. */
  settingsPaletteHex(): string[] {
    return this.palettes[this.settings.video.palette] ?? PALETTES.Colodore;
  }

  /** The palette on screen: a program's runtime one (Ultimate SET_PALETTE) or the settings one. */
  screenPaletteHex(): string[] {
    const rt = this.c64.uci.palette;
    if (!rt) return this.settingsPaletteHex();
    const hex: string[] = [];
    for (let i = 0; i < 16; i++) {
      hex.push(((rt[i * 3] << 16) | (rt[i * 3 + 1] << 8) | rt[i * 3 + 2]).toString(16).padStart(6, '0'));
    }
    return hex;
  }

  private shownModel: unknown = null;
  /** A loaded state can be from the other video standard: fit the picture to it. */
  private syncVideoModel(): void { if (this.shownModel !== this.c64.vic.model) this.applyVideoSettings(); }

  applyVideoSettings(): void {
    const s = this.settings.video;
    this.video.setPalette(this.screenPaletteHex());
    this.video.scale = s.scale;
    this.video.blend = s.blend;
    const crt = crtParamsOf(s.crtLook, s.crtCustom);
    this.video.setCrt(crt && { params: crt, scanlines: s.scanlines / 100, bright: s.crtBright / 100, curvature: s.curvature });
    const m = this.c64.vic.model;
    this.shownModel = m;
    this.video.pixelAspect = m.name === 'NTSC' ? 0.75 : 0.936;
    this.video.setGeometry(s.border, m.visibleLines, m.firstVisibleLine);
    document.getElementById('screen')!.classList.toggle('smooth', s.smoothing);
    document.getElementById('screen-wrap')!.style.setProperty('--scan', String(s.scanlines / 100));
    this.video.draw(this.c64.vic.framebuffer);
  }

  persist(): void { saveSettings(this.settings); }

  /**
   * The toolbar's close button (the logo): for systems that draw no title bar
   * (a bare X display, kiosks). Saves what the delayed saves would have written,
   * then closes the window the way its own close button does.
   */
  async closeApp(): Promise<void> {
    try {
      await Promise.allSettled([flushSettings(this.settings), this.flushDisk(), this.flushCart(), this.debugger.flushNotes()]);
    } finally {
      await window.host.closeWindow();
    }
  }

  // Drag the bottom debugger panel's top edge to trade screen space for panel space.
  private static readonly MIN_SCREEN = 160;
  private static readonly MIN_PANEL = 90;
  private setBottomHeight(px: number): void {
    const app = document.getElementById('app')!;
    if (!px) { app.style.removeProperty('--dbg-bottom'); return; }
    const ws = document.getElementById('workspace')!.getBoundingClientRect();
    const h = Math.round(Math.max(App.MIN_PANEL, Math.min(ws.height - App.MIN_SCREEN, px)));
    app.style.setProperty('--dbg-bottom', `${h}px`);
  }
  /** The debugger's right column: its left edge drags, trading width with the C64 screen. */
  private setRightWidth(px: number): void {
    const app = document.getElementById('app')!;
    // the limits are in the style, so a saved width still fits when the window or the editor changes
    if (px) app.style.setProperty('--dbg-right', `clamp(300px, ${Math.round(px)}px, calc(100% - 240px))`);
    else app.style.removeProperty('--dbg-right');
  }
  private setupRightSplitter(): void {
    const right = document.getElementById('dbg-right')!;
    const grip = h('div', { class: 'vsplit', title: 'Drag to resize the screen and the debugger (double-click: default size)' });
    right.after(grip);
    this.setRightWidth(this.settings.ui.dbgRight);
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      grip.classList.add('drag');
      document.body.classList.add('col-resizing');
      const edge = right.getBoundingClientRect();
      let went = false;
      const move = (ev: PointerEvent) => {
        if (!went && Math.abs(ev.clientX - e.clientX) < 3) return; // half a double-click
        went = true;
        this.setRightWidth(Math.max(1, edge.width + e.clientX - ev.clientX));
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        grip.classList.remove('drag');
        document.body.classList.remove('col-resizing');
        if (!went) return;
        this.settings.ui.dbgRight = Math.round(right.getBoundingClientRect().width);
        this.setRightWidth(this.settings.ui.dbgRight);
        this.persist();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { this.settings.ui.dbgRight = 0; this.setRightWidth(0); this.persist(); });
  }

  private setupBottomSplitter(): void {
    const bottom = document.getElementById('dbg-bottom')!;
    const grip = h('div', { class: 'hsplit', title: 'Drag to resize the screen and the debugger panel (double-click: default size)' });
    bottom.append(grip);
    if (this.settings.ui.dbgBottom) requestAnimationFrame(() => this.setBottomHeight(this.settings.ui.dbgBottom));
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      grip.classList.add('drag');
      document.body.classList.add('row-resizing');
      const ws = document.getElementById('workspace')!;
      const move = (ev: PointerEvent) => this.setBottomHeight(ws.getBoundingClientRect().bottom - ev.clientY);
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        grip.classList.remove('drag');
        document.body.classList.remove('row-resizing');
        this.settings.ui.dbgBottom = Math.round(bottom.getBoundingClientRect().height);
        this.persist();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { this.settings.ui.dbgBottom = 0; this.setBottomHeight(0); this.persist(); });
    // keep a saved height inside the window when it gets smaller
    window.addEventListener('resize', () => { if (this.settings.ui.dbgBottom) this.setBottomHeight(this.settings.ui.dbgBottom); });
  }

  // ------------------------------------------------------------- toolbar
  private buildToolbar(): void {
    const main = document.getElementById('tb-main')!;
    const right = document.getElementById('tb-right')!;
    const open = btn('Open', { icon: 'open', title: 'Open & autostart (Ctrl+O)', cls: 'primary' });
    main.append(open);
    dropdown(open, () => [
      h('div', { class: 'menu-title' }, 'Media'),
      menuItem('Autostart file…', () => this.openDialog(true), 'Ctrl+O', 'play'),
      menuItem('Attach without starting…', () => this.openDialog(false), '', 'open'),
      menuItem('Load REU image (.reu)…', () => this.openDialog(true, REU_FILTERS), '', 'open'),
      menuItem('Change REU image (keep running)…', () => void this.changeReuDialog(), '', 'reu'),
      menuItem(`${this.settings.ui.debugStart ? '\u2611' : '\u2610'} Debug start PRGs (jump in, type no SYS/RUN)`, () => this.setDebugStart(!this.settings.ui.debugStart)),
      menuItem('Ultimate file browser', () => this.ultimate.open(), 'Ctrl+U', 'ultimate'),
      menuItem(this.sendable ? `Send ${this.sendable.name} to C64 Ultimate` : 'Send to C64 Ultimate', () => void this.sendToUltimate(), 'Ctrl+Shift+U', 'ultimate'),
      h('hr'),
      menuItem('Eject disk', () => void this.ejectDisk(), '', 'eject'),
      menuItem('Save disk image as…', () => this.saveDisk(), '', 'save'),
      ...(this.archive && this.archive.disks.length > 1 ? [
        h('hr'),
        h('div', { class: 'menu-title' }, `Disks in ${this.archive.name} (swap, keeps running)`),
        ...this.archive.disks.map((d, i) => menuItem(`${this.c64.vdiskName === shortName(d.name) ? '●' : '○'} ${shortName(d.name)}`, () => void this.swapArchiveDisk(i), '', 'disk')),
        h('hr'),
      ] : []),
      menuItem('Insert new blank disk', () => { void this.flushDisk(); this.c64.insertDisk(D64.blank().data, 'blank.d64'); this.setDiskSource('blank.d64'); this.mediaLabel = 'Disk blank.d64'; this.updateStatus(); toast('Blank disk inserted'); }, '', 'disk'),
      h('hr'),
      menuItem(this.c64.tape.playing ? 'Stop tape' : 'Press PLAY on tape', () => { if (this.c64.tape.playing) this.c64.tape.stop(); else this.c64.tape.play(); this.updateStatus(); }, '', 'tape'),
      menuItem('Rewind tape', () => this.c64.tape.rewind(), '', 'rewind'),
      menuItem('Eject tape', () => { this.c64.tape.eject(); this.updateStatus(); }, '', 'eject'),
      h('hr'),
      ...(this.c64.cart?.canSave && this.cartHasSave ? [menuItem("Erase this cartridge's saved games…", () => void this.eraseCartSave(), '', 'cart')] : []),
      menuItem('Remove cartridge', () => { void this.flushCart(); this.c64.attachCartridge(null); this.c64.hardReset(); this.updateStatus(); }, '', 'cart'),
      h('hr'),
      h('div', { class: 'menu-title' }, 'Built-in demos'),
      ...DEMOS.map((d) => menuItem(d.name, () => this.attach(d.file, d.data, true), '', 'play')),
      ...(this.settings.ui.recent.length ? [h('hr'), h('div', { class: 'menu-title' }, 'Recent')] : []),
      ...this.settings.ui.recent.slice(0, 8).map((p) => menuItem(p.split(/[\\/]/).pop() ?? p, () => this.openPath(p, true))),
    ]);
    main.append(h('span', { class: 'tb-sep' }));
    this.pauseBtn = btn('', { icon: 'pause', title: 'Pause / resume (F9)', onClick: () => this.togglePause() });
    main.append(this.pauseBtn);
    this.freezeBtn = btn('', { icon: 'freeze', title: "The cartridge's freeze button (Ctrl+Shift+F)", onClick: () => this.freeze() });
    this.freezeBtn.hidden = true;
    main.append(this.freezeBtn);
    const reset = btn('', { icon: 'reset', title: 'Reset (Ctrl+R soft, Ctrl+Shift+R hard)' });
    main.append(reset);
    dropdown(reset, () => [
      menuItem('Reboot last file', () => void this.reboot(), 'Ctrl+B', 'reboot'),
      h('hr'),
      menuItem('Soft reset', () => this.reset(false), 'Ctrl+R'),
      menuItem('Hard reset (power cycle)', () => this.reset(true), 'Ctrl+Shift+R'),
      menuItem('Reset drive', () => this.c64.drive.reset()),
    ]);
    const reboot = btn('', { icon: 'reboot', title: 'Reboot: reset and start the last file again, read fresh from disk (Ctrl+B)', onClick: () => void this.reboot() });
    main.append(reboot);
    this.warpBtn = btn('', { icon: 'warp', title: 'Warp mode (Ctrl+W)', onClick: () => this.setWarp(!this.warp) });
    main.append(this.warpBtn);
    // CPU speed (Ultimate turbo): pick from the menu, or step with Ctrl+[ and Ctrl+]
    this.speedBtn = btn('1 MHz', { icon: 'speed', title: 'CPU speed - Ultimate turbo (Ctrl+[ slower, Ctrl+] faster, Ctrl+1 back to 1 MHz)' });
    main.append(this.speedBtn);
    dropdown(this.speedBtn, () => [
      h('div', { class: 'menu-title' }, 'CPU speed (Ultimate turbo)'),
      ...TURBO_SPEEDS.map((s) => menuItem(`${s === this.settings.machine.turbo ? '\u25cf ' : '\u2003 '}${s} MHz${s === 1 ? ' (stock)' : ''}`, () => this.setTurbo(s))),
      h('hr'),
      menuItem(`${this.c128Mode ? '☑ ' : '☐ '}C128 mode: programs can switch to 2 MHz ($D030)`, () => this.setC128(!this.c128Mode)),
      h('hr'),
      menuItem('More turbo settings\u2026', () => openSettings(this), '', 'settings'),
    ]);
    const rewind = btn('', { icon: 'rewind', title: 'Rewind ~0.5 s (Ctrl+Z, hold to keep rewinding)', onClick: () => this.doRewind() });
    main.append(rewind);
    const snap = (this.snapBtn = btn('', { icon: 'camera', title: 'Snapshots, screenshots and frame capture' }));
    main.append(snap);
    this.sprBtn = btn('', { icon: 'sprite', onClick: () => this.setSpriteView(SPRITE_VIEW_NEXT[this.spriteView()]) });
    main.append(this.sprBtn);
    this.paintSpriteBtn();
    dropdown(snap, () => [
      menuItem('Quick save state', () => this.quickSave(), 'Ctrl+S', 'save'),
      menuItem('Quick load state', () => void this.quickLoad(), 'Ctrl+L', 'load'),
      h('hr'),
      menuItem('Save snapshot file…', () => this.saveSnapshotFile(), '', 'save'),
      menuItem('Load snapshot file…', () => this.openDialog(false, [{ name: 'Snapshot', extensions: ['c64s'] }]), '', 'load'),
      h('hr'),
      menuItem('Save screenshot (PNG)…', () => this.screenshot(), '', 'camera'),
      menuItem(this.c64.uci.palette ? 'Palette editor… (edited)' : 'Palette editor…', () => PaletteEditor.toggle(this), '', 'settings'),
      ...(this.mcp.linked || this.c64.overrides.size ? [menuItem('Undo all Claude changes (MCP)', () => { const n = this.mcp.undoAll(); toast(n ? `Undid ${n} Claude change${n > 1 ? 's' : ''}` : 'Claude has changed nothing'); }, '', 'undo')] : []),
      menuItem(this.frameCap ? `Stop frame capture (${this.frameCap.saved} saved)` : 'Quick frame capture (changed frames only)', () => void this.toggleFrameCapture(), 'Ctrl+F', 'camera'),
      menuItem('Frame capture folder…', () => void this.chooseFrameDir(), '', 'load'),
      menuItem(`${this.settings.ui.frameSkipMoved ? '\u2611' : '\u2610'} Skip frames where sprites only moved (sprites-only view)`, () => {
        this.settings.ui.frameSkipMoved = !this.settings.ui.frameSkipMoved;
        this.persist();
        toast(this.settings.ui.frameSkipMoved ? 'Sprites-only captures skip frames where the sprites only moved, keeping shape and colour changes' : 'Sprites-only captures save moved sprites too');
      }),
      menuItem(`${this.settings.ui.frameAutoCrop ? '\u2611' : '\u2610'} Auto-crop to the sprites (sprites-only view)`, () => {
        this.settings.ui.frameAutoCrop = !this.settings.ui.frameAutoCrop;
        this.persist();
        toast(this.settings.ui.frameAutoCrop ? 'Sprites-only captures are cropped to the sprites, one file per actor (see Isolate actors)' : 'Sprites-only captures save the whole screen');
      }),
      this.isolateRow(),
      this.bgCaptureRow(),
      h('hr'),
      ...(['all', 'background', 'sprites'] as SpriteView[]).map((v) =>
        menuItem(`${v === this.spriteView() ? '\u25cf ' : '\u2003 '}${SPRITE_VIEW_LABEL[v]}`, () => this.setSpriteView(v), '', SPRITE_VIEW_ICON[v])),
    ]);
    const paste = btn('', { icon: 'paste', title: 'Type text from clipboard (Ctrl+Shift+V)', onClick: () => this.pasteText() });
    main.append(paste);
    main.append(h('span', { class: 'tb-sep' }));
    // Ultimate menu: Ultimate 64 hardware (one-click mode, REU, audio, turbo
    // registers), the file browser, and sending to a real Ultimate
    this.ultimateBtn = btn('Ultimate', { icon: 'ultimate', title: 'C64 Ultimate: Ultimate 64 mode, REU, file browser (Ctrl+U), send to a real Ultimate' });
    main.append(this.ultimateBtn);
    // EMUL8R Code: the editor pane beside the screen
    main.append(this.ubEditor.button);
    const help = btn('Help', { icon: 'help', title: 'A quick tour, what is new, the BASIC reference and the shortcuts' });
    main.append(help);
    dropdown(help, () => [
      menuItem('Quick tour', () => startTour(this), '', 'play'),
      menuItem('What\u2019s new', () => showNews(this)),
      menuItem('Check for updates', () => void checkForUpdate(this, true)),
      menuItem('How to update', () => void howToUpdate(this)),
      h('hr'),
      menuItem('EMUL8R BASIC reference', () => { this.ubEditor.toggle(true); this.ubEditor.reference(); }, '', 'code'),
      menuItem('Coming from C64 BASIC', () => { this.ubEditor.toggle(true); this.ubEditor.reference(FROM); }),
      h('hr'),
      menuItem('Keyboard shortcuts', () => openSettings(this, 'keys'), '', 'keyboard'),
    ]);
    dropdown(this.ultimateBtn, () => {
      const m = this.settings.machine;
      const tick = (on: boolean) => (on ? '☑ ' : '☐ ');
      const dot = (on: boolean) => (on ? '● ' : '  ');
      return [
        h('div', { class: 'menu-title' }, 'C64 Ultimate'),
        menuItem(`${tick(this.ultimateMode)}Ultimate 64 mode (16 MB REU, turbo registers, command interface)`, () => this.setUltimateMode(!this.ultimateMode)),
        h('hr'),
        h('div', { class: 'menu-title' }, 'RAM Expansion Unit (restarts the program)'),
        ...REU_SIZES.map((s) => menuItem(`${dot(s === m.reuSize)}${s === 0 ? 'Off' : s >= 1024 ? `${s / 1024} MB` : `${s} KB`}`, () => this.setReuSize(s))),
        menuItem('Load REU image (.reu)…', () => this.openDialog(true, REU_FILTERS), '', 'reu'),
        h('hr'),
        menuItem(`${tick(m.ultimateAudio)}Ultimate Audio sample player ($DF20–$DFFF)`, () => this.setMachine({ ultimateAudio: !m.ultimateAudio }, false, m.ultimateAudio ? 'Ultimate Audio off' : 'Ultimate Audio on')),
        menuItem(`${tick(ultimateTurbo(m.turboControl))}Programs may set the CPU speed ($D030/$D031)`, () => this.setMachine({ turboControl: ultimateTurbo(m.turboControl) ? 'manual' : 'registers' }, false, !ultimateTurbo(m.turboControl) ? 'Programs can now set the CPU speed with $D031' : 'CPU speed set from the toolbar only')),
        h('hr'),
        menuItem('Set up your C64 Ultimate…', () => openUltimateSetup(this), '', 'ultimate'),
        menuItem('Ultimate file browser', () => void this.ultimate.open(), 'Ctrl+U', 'open'),
        menuItem(this.sendable ? `Send ${this.sendable.name} to a real C64 Ultimate` : 'Send to a real C64 Ultimate', () => void this.sendToUltimate(), 'Ctrl+Shift+U', 'ultimate'),
        menuItem('Ultimate settings…', () => openSettings(this, 'ultimate'), '', 'settings'),
      ];
    });
    // SID player: only shown while a .sid tune is playing
    this.sidBar = h('span', { class: 'tb-group tb-sid' });
    this.sidBar.hidden = true;
    this.sidPrevBtn = btn('', { icon: 'prevtrack', title: 'Previous song in this SID (Ctrl+Left)', onClick: () => this.sidNext(-1) });
    this.sidSongBtn = btn('', { icon: 'music', cls: 'sid-song', title: 'Pick a song from this SID' });
    this.sidNextBtn = btn('', { icon: 'nexttrack', title: 'Next song in this SID (Ctrl+Right)', onClick: () => this.sidNext(1) });
    this.sidBar.append(h('span', { class: 'tb-sep' }), this.sidPrevBtn, this.sidSongBtn, this.sidNextBtn);
    main.append(this.sidBar);
    dropdown(this.sidSongBtn, () => {
      const info = this.sidInfo;
      if (!info) return [];
      return [
        h('div', { class: 'menu-title' }, `${info.name || 'SID'} — ${info.songs} song${info.songs === 1 ? '' : 's'}`),
        ...Array.from({ length: info.songs }, (_, i) =>
          menuItem(`${i === this.sidSong ? '● ' : '  '}Song ${i + 1}${i === info.startSong - 1 ? ' (default)' : ''}`, () => this.sidSelect(i))),
        h('hr'),
        menuItem('Restart this song', () => this.sidSelect(this.sidSong), '', 'reset'),
      ];
    }, false, 'scroll');

    this.keysBtn = btn('', { icon: 'joykeys', onClick: () => this.setKeyJoystickOff(!this.input.keysetsOff) });
    right.append(this.keysBtn);
    this.paintKeysBtn();
    const joy = btn('Input', { icon: 'joystick', title: 'Joysticks & keyboard setup' });
    right.append(joy);
    dropdown(joy, () => [
      menuItem('Input setup…', () => openSettings(this, 'input'), '', 'joystick'),
      menuItem('Swap joystick ports', () => this.swapPorts(), 'Ctrl+J', 'swap'),
      menuItem(this.input.keysetsOff ? 'Keyboard joystick back on' : 'Keyboard joystick off (type freely)', () => this.setKeyJoystickOff(!this.input.keysetsOff), 'Ctrl+K', this.input.keysetsOff ? 'joystick' : 'joystickoff'),
      menuItem(`${this.settings.ui.joyKeys ? '\u2611' : '\u2610'} Show joystick keys on the screen`, () => {
        this.settings.ui.joyKeys = !this.settings.ui.joyKeys;
        this.persist();
        this.paintJoyKeys();
      }),
      h('hr'),
      h('div', { class: 'menu-title' }, `Port 1: ${this.portLabel(1)}`),
      h('div', { class: 'menu-title' }, `Port 2: ${this.portLabel(2)}`),
    ], true);
    const keys = btn('C64 keys', { icon: 'keyboard', title: 'Keys a PC keyboard does not have, like RUN/STOP and C=: which PC key they are on, and a click to press them' });
    right.append(keys);
    dropdown(keys, () => [
      h('div', { class: 'menu-title' }, 'Click to press it on the C64'),
      ...C64_KEYS.map((k) => (k ? menuItem(k.name, () => { document.getElementById('screen-wrap')?.focus(); this.input.tap(k.keys); }, k.pc) : h('hr'))),
      h('hr'),
      menuItem('All keyboard shortcuts…', () => openSettings(this, 'keys'), '', 'settings'),
    ], true);
    this.dbgBtn = btn('Debugger', { icon: 'debug', cls: 'tb-dbg', title: 'Toggle debugger (F12)', onClick: () => this.setDebugger(!this.settings.ui.debugger) });
    right.append(this.dbgBtn);
    const settings = btn('', { icon: 'settings', title: 'Settings', onClick: () => openSettings(this) });
    right.append(settings);
    const full = btn('', { icon: 'full', title: 'Full screen, screen only (Alt+Enter). Shift+click or Ctrl+Enter: full screen keeping the toolbar and debugger', onClick: (e) => { if (e.shiftKey) window.host.toggleFullscreen(); else void this.setPure(true); } });
    right.append(full);
    // shown under the icons with Settings > Video > Toolbar
    const names: [HTMLElement, string][] = [[this.pauseBtn, 'Pause'], [this.freezeBtn, 'Freeze'], [reset, 'Reset'], [reboot, 'Reboot'], [this.warpBtn, 'Warp'], [rewind, 'Rewind'],
      [snap, 'Capture'], [this.sprBtn, 'Sprites'], [paste, 'Paste'], [this.sidPrevBtn, 'Previous'], [this.sidNextBtn, 'Next'], [this.keysBtn, 'Joy keys'], [this.dbgBtn, 'Debugger'], [settings, 'Settings'], [full, 'Full']];
    for (const [b, name] of names) b.dataset.label = name;
    this.paintLabels();
    // what the tour's steps light up
    for (const [b, name] of [[open, 'open'], [this.pauseBtn, 'pause'], [reset, 'reset'], [reboot, 'reboot'], [this.warpBtn, 'warp'], [this.speedBtn, 'speed'], [rewind, 'rewind'], [snap, 'capture'],
      [this.keysBtn, 'joykeys'], [joy, 'input'], [keys, 'c64keys'], [this.ubEditor.button, 'code'], [this.dbgBtn, 'debugger'], [this.ultimateBtn, 'ultimate'], [settings, 'settings'], [help, 'help']] as [HTMLElement, string][]) b.dataset.tour = name;
  }

  /** names under the toolbar's icons, or not */
  paintLabels(): void { document.getElementById('app')!.classList.toggle('tb-labels', this.settings.ui.toolbarLabels); }

  /** which keyboard joystick the pad shows ('port:keyset'); follows the last one pressed, or the toggle under the pad */
  private joyShown = '';

  /** Keyboard joysticks plugged into a port, drawn beside the screen as a little pad (fire in the middle); pressed keys light up. One pad at a time, a toggle picks which. */
  paintJoyKeys(): void {
    const el = document.getElementById('joy-keys');
    if (!el) return;
    const ports = this.settings.input.ports;
    const on = this.settings.ui.joyKeys && !this.input.keysetsOff && !this.pure;
    const sets = on ? ([1, 2] as const).flatMap((p) => ports[p].filter((d) => d === 'keysetA' || d === 'keysetB').map((d) => ({ p, id: d.slice(6) as 'A' | 'B', key: `${p}:${d}` }))) : [];
    const state = sets.map((s) => this.input.devState.get('keyset' + s.id) ?? 0);
    // the active joystick: the one being pressed, else the one picked, else the first
    const pressed = sets.findIndex((_, i) => state[i]);
    if (pressed >= 0) this.joyShown = sets[pressed].key;
    let i = sets.findIndex((s) => s.key === this.joyShown);
    if (i < 0) i = 0;
    const s = sets[i];
    const ks = s ? this.settings.input.keysets[s.id] : null;
    const sig = JSON.stringify([sets, i, state[i], ks]);
    if (sig === this.joyKeysSig) return;
    this.joyKeysSig = sig;
    el.hidden = !s;
    if (this.video.joyPad !== !!s) { this.video.joyPad = !!s; this.video.layout(); }
    clear(el);
    if (!s || !ks) return;
    const st = state[i];
    const k = (dir: 'up' | 'down' | 'left' | 'right' | 'fire', bit: number) =>
      h('span', { class: `jk jk-${dir}${st & bit ? ' on' : ''}` }, keyLabel(ks[dir]));
    el.append(h('div', { class: 'joy-pad', title: `Keyset ${s.id} steers joystick port ${s.p} (Ctrl+K turns keyboard joysticks off; hide this pad from the Input menu)` },
      h('div', { class: 'jp-grid' }, k('up', 1), k('left', 4), k('fire', 16), k('right', 8), k('down', 2))));
    const samePort = sets.length === 2 && sets[0].p === sets[1].p;
    const label = (x: typeof s) => `JOY ${x.p}${samePort ? ' ' + x.id : ''}`;
    el.append(h('div', { class: 'jp-tabs' }, ...sets.map((x) => sets.length > 1
      ? btn(label(x), { cls: x.key === s.key ? 'jp-tab on' : 'jp-tab', title: `Show the keys for joystick port ${x.p}`, onClick: () => {
        this.joyShown = x.key; this.paintJoyKeys(); document.getElementById('screen-wrap')!.focus();
      } })
      : h('span', { class: 'jp-tab on' }, label(x)))));
  }

  /** Full screen showing only the C64 screen: no toolbar, status bar or debugger. Alt+Enter / Ctrl+Enter leave. */
  async setPure(on: boolean): Promise<void> {
    if (on === this.pure) return;
    this.pure = on;
    const hint = document.getElementById('pure-hint')!;
    document.getElementById('app')!.classList.toggle('pure', on);
    document.body.classList.toggle('pure', on);
    this.video.fill = on;
    clearTimeout(this.pureIdle);
    if (on) {
      hint.textContent = 'Full screen — press Alt+Enter or Ctrl+Enter to leave';
      this.pureNudge();
      window.addEventListener('mousemove', this.pureNudge);
      this.pureWasFull = await window.host.setFullscreen(true);
    } else {
      window.removeEventListener('mousemove', this.pureNudge);
      hint.hidden = true;
      document.body.classList.remove('idle');
      if (!this.pureWasFull) await window.host.setFullscreen(false);
    }
    this.paintJoyKeys();
    this.video.layout();
    document.getElementById('screen-wrap')!.focus();
  }
  /** in screen-only full screen: show the way out (and the pointer) for a moment, then hide both */
  private pureNudge = (): void => {
    if (!this.pure) return;
    const hint = document.getElementById('pure-hint')!;
    hint.hidden = false;
    hint.classList.remove('fade');
    document.body.classList.remove('idle');
    clearTimeout(this.pureIdle);
    this.pureIdle = window.setTimeout(() => { hint.classList.add('fade'); document.body.classList.add('idle'); }, 3000);
  };

  setDebugStart(on: boolean): void {
    this.settings.ui.debugStart = on;
    this.persist();
    const at = this.settings.ui.startAddr.trim();
    toast(on ? `Debug start on: PRGs are loaded and started at ${at ? '$' + at.replace(/^\$/, '').toUpperCase() : 'their SYS address or load address'} without typing anything (start address in Settings > Machine)`
      : 'Debug start off: PRGs are started by typing RUN or SYS', false, 4000);
  }

  portLabel(p: 1 | 2): string {
    const d = this.settings.input.ports[p];
    const off = this.input?.keysetsOff;
    return d.length ? d.map((x) => (DEVICE_NAMES[x] ?? x) + (off && x.startsWith('keyset') ? ' (off)' : '')).join(' + ') : 'none';
  }

  /** Temporarily stop keyboard keysets steering the joystick, so every key types into the C64. */
  setKeyJoystickOff(off: boolean): void {
    this.input.setKeysetsOff(off);
    this.paintKeysBtn();
    this.updateStatus();
    toast(off ? 'Keyboard joystick off: all keys type into the C64 (Ctrl+K to turn it back on)'
      : this.input.keysetInUse ? 'Keyboard joystick on' : 'Keyboard joystick on (no keyset is plugged into a port right now)', false, 2600);
  }
  private paintKeysBtn(): void {
    const b = this.keysBtn, off = !!this.input?.keysetsOff;
    if (!b) return;
    b.classList.toggle('on', off);
    b.title = off ? 'Keyboard joystick is off: every key types into the C64. Click to turn it back on (Ctrl+K)'
      : 'Keyboard joystick on: keyset keys (like W A S D) steer the joystick. Click to turn it off so you can type (Ctrl+K)';
    b.querySelector('svg')?.replaceWith(icon(off ? 'joykeysoff' : 'joykeys'));
  }

  // ---------------------------------------------------------------- events
  private bindEvents(): void {
    const wrap = document.getElementById('screen-wrap')!;
    this.setupBottomSplitter();
    this.setupRightSplitter();
    window.addEventListener('resize', () => this.video.layout());
    new ResizeObserver(() => this.video.layout()).observe(document.getElementById('screen-pane')!);
    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.input.releaseAll());
    // back from downloading the ROMs
    window.addEventListener('focus', () => { if (!document.getElementById('welcome')!.hidden) void this.loadRoms(); });
    window.addEventListener('mousedown', () => this.audio.resume());
    wrap.addEventListener('mousedown', () => wrap.focus());
    // drag & drop
    const drop = document.getElementById('drop-overlay')!;
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; drop.hidden = false; });
    window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.hidden = true; pane.classList.remove('file-drop'); } });
    // over the EMUL8R BASIC editor, files are for the program being written
    const pane = document.getElementById('ub-pane')!;
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      const types = e.dataTransfer?.types;
      if (types?.length && !types.includes('Files')) return; // a script being moved in the list
      const over = this.ubEditor.takesDrop(e.clientX, e.clientY);
      drop.hidden = over || dragDepth <= 0;
      pane.classList.toggle('file-drop', over);
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault(); dragDepth = 0; drop.hidden = true; pane.classList.remove('file-drop');
      const list = Array.from(e.dataTransfer?.files ?? []);
      if (!list.length) return;
      if (this.ubEditor.takesDrop(e.clientX, e.clientY, list.map((f) => f.name))) {
        try {
          await this.ubEditor.dropped(await Promise.all(list.map(async (f) => ({ name: f.name, path: window.host.pathForFile(f), data: new Uint8Array(await f.arrayBuffer()) }))));
        } catch (err) { toast(`Could not read what was dropped (folders can't be added): ${(err as Error).message}`, true, 5000); }
        return;
      }
      const autostart = !e.shiftKey;
      if (list.length === 1) {
        const f = list[0];
        const path = window.host.pathForFile(f);
        if (path && await this.tryOpenDir(path, autostart)) return;
        const data = new Uint8Array(await f.arrayBuffer());
        await this.attach(f.name, data, autostart, path);
        return;
      }
      // Multiple files dropped together (e.g. Ctrl+A in an unzipped game folder): pick the runnable one
      const items = await Promise.all(list.map(async (f) => ({
        name: f.name, path: window.host.pathForFile(f), data: new Uint8Array(await f.arrayBuffer()),
      })));
      const plan = planArchive(filterMediaFiles(items));
      const pick = (plan && items.find((i) => i.name === plan.main.name)) ?? items[0];
      await this.attach(pick.name, pick.data, autostart, pick.path);
    });
  }

  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  private rewindHeld = 0;
  private onKey(e: KeyboardEvent, down: boolean): void {
    this.audio.resume();
    // Esc (tapped or held) always lets a captured mouse go, before anything else can eat the key
    if (this.mouseGrabbed && e.code === 'Escape') { if (down) this.grabMouse(false); e.preventDefault(); return; }
    if (this.input.capture) { if (down) this.input.keyDown(e); return; }
    if (document.querySelector('.modal-back:not(.aside)')) { if (down && e.key === 'Escape') [...document.querySelectorAll('.modal-back:not(.aside)')].pop()?.dispatchEvent(new Event('close')); return; }
    // global hotkeys
    if (down) {
      const ctrl = e.ctrlKey && !e.altKey;
      let handled = true;
      if (e.code === 'F9') this.togglePause();
      else if (e.code === 'F10') this.stepOver();
      else if (e.code === 'F11' && e.shiftKey) this.stepOut();
      else if (e.code === 'F11') this.stepInto();
      else if (e.code === 'F12' && !e.ctrlKey) this.setDebugger(!this.settings.ui.debugger);
      else if (ctrl && e.code === 'KeyO') this.openDialog(true);
      else if (ctrl && e.code === 'KeyR') this.reset(e.shiftKey);
      else if (ctrl && e.code === 'KeyB') void this.reboot();
      else if (ctrl && e.code === 'BracketLeft') this.stepTurbo(-1);
      else if (ctrl && e.code === 'BracketRight') this.stepTurbo(1);
      else if (ctrl && e.code === 'Digit1') this.setTurbo(1);
      else if (ctrl && e.code === 'KeyW') this.setWarp(!this.warp);
      else if (ctrl && e.code === 'KeyJ') this.swapPorts();
      else if (ctrl && e.code === 'KeyK') this.setKeyJoystickOff(!this.input.keysetsOff);
      else if (ctrl && e.code === 'KeyM') this.grabMouse(!this.mouseGrabbed);
      else if (ctrl && e.shiftKey && e.code === 'KeyE') this.ubEditor.toggleFull();
      else if (ctrl && e.code === 'KeyE') this.ubEditor.toggle();
      else if (ctrl && e.shiftKey && e.code === 'KeyU') void this.sendToUltimate();
      else if (ctrl && e.code === 'KeyU') this.ultimate.toggle();
      else if (ctrl && e.code === 'KeyS') this.quickSave();
      else if (ctrl && e.shiftKey && e.code === 'KeyF') { if (!e.repeat) this.freeze(); }
      else if (ctrl && e.code === 'KeyF') void this.toggleFrameCapture();
      else if (ctrl && e.code === 'KeyL') void this.quickLoad();
      else if (ctrl && e.code === 'KeyD') this.setDebugger(!this.settings.ui.debugger);
      else if (ctrl && e.code === 'KeyP') this.togglePause();
      else if (ctrl && e.code === 'KeyZ') { if (!e.repeat || ++this.rewindHeld % 3 === 0) this.doRewind(); }
      else if (ctrl && e.shiftKey && e.code === 'KeyV') this.pasteText();
      else if (e.altKey && !e.ctrlKey && e.code === 'Enter') void this.setPure(!this.pure);
      else if (ctrl && e.code === 'Enter') { if (this.pure) void this.setPure(false); else window.host.toggleFullscreen(); }
      else if (ctrl && this.sidInfo && e.code === 'ArrowLeft') this.sidNext(-1);
      else if (ctrl && this.sidInfo && e.code === 'ArrowRight') this.sidNext(1);
      else handled = false;
      if (handled) { e.preventDefault(); return; }
    }
    if (this.ultimate.isOpen) { if (down) this.ultimate.onKey(e); e.preventDefault(); return; }
    if (this.isTyping(e)) return;
    // Alt is the eyedropper while a colour is being edited: don't press C= on the C64 (key-up still goes through)
    if (down && e.key === 'Alt' && picking()) { e.preventDefault(); return; }
    if (down) this.input.keyDown(e); else this.input.keyUp(e);
  }

  // -------------------------------------------------------------- media
  async openDialog(autostart: boolean, filters?: { name: string; extensions: string[] }[]): Promise<void> {
    const f = await window.host.openFile({ filters, defaultPath: this.settings.ui.lastDir || undefined });
    if (!f) return;
    await this.attach(f.name, f.data, autostart, f.path);
  }

  /** Options from the command line or a second launch (VICE-style or our own). */
  async handleLaunch(a: { file?: string; reu?: number; reuImage?: string; sid2?: number; ultimateAudio?: boolean; warp?: boolean; attachOnly?: boolean; binmon?: boolean; binmonAddress?: string; debugStart?: boolean; entry?: number }): Promise<void> {
    if (!a) return;
    // -debugstart / -entry apply to this file (and rebooting it), not to files opened later
    if (a.file) this.launchDirect = a.debugStart ? { path: a.file, direct: a.entry ?? 'auto' } : null;
    if (a.binmon) await this.startBinaryMonitor(a.binmonAddress);
    // session overrides: they apply until settings are changed, and are not saved
    this.cliOverrides = {};
    if (a.reu !== undefined) this.cliOverrides.reuSize = a.reu;
    if (a.sid2 !== undefined) this.cliOverrides.sid2Address = a.sid2;
    if (a.ultimateAudio) this.cliOverrides.ultimateAudio = true;
    if (Object.keys(this.cliOverrides).length) this.c64.applyConfig(this.cliOverrides);
    if (a.reuImage) {
      try {
        loadReuImage(this.c64, await window.host.readFile(a.reuImage));
        this.setReuImage(a.reuImage.split(/[\\/]/).pop() ?? a.reuImage, a.reuImage);
      } catch (e) { toast('Cannot read REU image: ' + (e as Error).message, true); }
    }
    if (a.warp) this.setWarp(true);
    this.updateStatus();
    if (a.file) await this.openPath(a.file, !a.attachOnly);
  }

  async openPath(path: string, autostart: boolean): Promise<void> {
    try {
      if (await this.tryOpenDir(path, autostart)) return;
      const data: Uint8Array = await window.host.readFile(path);
      await this.attach(path.split(/[\\/]/).pop() ?? path, data, autostart, path);
    } catch (e) { toast('Cannot open ' + path + ': ' + (e as Error).message, true); }
  }

  /** If `path` is a folder (e.g. dragged onto the window), pick and start the C64 program inside it. */
  private async tryOpenDir(path: string, autostart: boolean): Promise<boolean> {
    let entries: { name: string; isDir: boolean; size: number }[];
    try { entries = await window.host.listDir(path); } catch { return false; }
    const sep = path.includes('\\') ? '\\' : '/';
    const candidates: ArchiveFile[] = [];
    let archivePick: { name: string; data: Uint8Array } | null = null;
    for (const e of entries) {
      if (e.isDir) continue;
      if (!/\.(prg|p00|d64|g64|t64|tap|crt|sid|bin|c64s|reu|zip|7z)$/i.test(e.name)) continue;
      try {
        const data = await window.host.readFile(path + sep + e.name);
        if (isArchive(data)) { if (!archivePick) archivePick = { name: e.name, data }; }
        else candidates.push({ name: e.name, data });
      } catch { /* skip unreadable */ }
    }
    const plan = planArchive(filterMediaFiles(candidates));
    const pick = plan ? plan.main : archivePick;
    if (!pick) { toast(`${path.split(/[\\/]/).pop() ?? path} holds no C64 program, disk, tape or cartridge`, true, 5000); return true; }
    await this.attach(pick.name, pick.data, autostart, path + sep + pick.name);
    return true;
  }

  /** -debugstart / -entry from the command line, for the file it named */
  private launchDirect: { path: string; direct: DirectStart } | null = null;

  /** debug start for this file: the command line's, else the setting (blank start address = automatic) */
  directStartFor(path?: string): DirectStart | undefined {
    if (path && this.launchDirect?.path === path) return this.launchDirect.direct;
    if (!this.settings.ui.debugStart) return undefined;
    const t = this.settings.ui.startAddr.trim().replace(/^\$|^0x/i, '');
    const v = parseInt(t, 16);
    return t && /^[0-9a-f]{1,4}$/i.test(t) ? v : 'auto';
  }

  /** set while an REU image starts its program, so that program doesn't look for the image again */
  private skipSiblingReu = false;

  private async folderNames(path: string): Promise<{ dir: string; sep: string; names: string[] } | null> {
    try {
      const dir: string = await window.host.dirname(path);
      const list: { name: string; isDir: boolean }[] = await window.host.listDir(dir);
      return { dir, sep: path.includes('\\') ? '\\' : '/', names: list.filter((f) => !f.isDir).map((f) => f.name) };
    } catch { return null; }
  }

  /** After an REU image: start the program that goes with it, if the folder says which. */
  private async startReuCompanion(reuName: string, reuPath: string, desc: string): Promise<void> {
    const f = await this.folderNames(reuPath);
    const prog = f && reuCompanion(reuName, f.names);
    if (!f || !prog) {
      toast(`${desc} loaded. Now start the program that uses it (no single program found next to it).`, false, 5000);
      return;
    }
    // the program that goes with it is the one running (REU 1 -> REU 2 of a game): keep it running
    if (this.running && this.lastStart?.path === f.dir + f.sep + prog) {
      toast(`${desc} swapped in, ${prog} keeps running`, false, 4000);
      return;
    }
    this.skipSiblingReu = true;
    await this.openPath(f.dir + f.sep + prog, true);
    this.skipSiblingReu = false;
    toast(`${desc} loaded, starting ${prog}`, false, 4000);
  }

  // ------------------------------------------------------------- REU image swapping (like VICE's REU image file)
  /** the .reu image last loaded into the REU, and the other .reu files next to it */
  private reuImage: { name: string; path?: string } | null = null;
  private reuSiblings: string[] = [];
  private reuDir: { dir: string; sep: string } | null = null;

  private setReuImage(name: string | null, path?: string): void {
    this.reuImage = name ? { name, path } : null;
    this.updateStatus();
    void this.refreshReuSiblings();
  }

  private async refreshReuSiblings(): Promise<void> {
    const p = this.reuImage?.path;
    const f = p ? await this.folderNames(p) : null;
    this.reuDir = f && { dir: f.dir, sep: f.sep };
    this.reuSiblings = f ? f.names.filter((n) => /\.reu$/i.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  }

  /** Put another .reu image into the REU without resetting or restarting anything. */
  async swapReuImage(path: string): Promise<void> {
    try {
      const name = path.split(/[\\/]/).pop() ?? path;
      const kb = loadReuImage(this.c64, await window.host.readFile(path));
      this.setReuImage(name, path);
      toast(`REU image ${name} loaded (${kb >= 1024 ? kb / 1024 + ' MB' : kb + ' KB'} REU), program keeps running`, false, 4000);
    } catch (e) { toast('Cannot read REU image: ' + (e as Error).message, true); }
  }

  async changeReuDialog(): Promise<void> {
    const f = await window.host.openFile({ filters: REU_FILTERS, defaultPath: this.reuDir?.dir || this.settings.ui.lastDir || undefined });
    if (!f) return;
    try {
      const kb = loadReuImage(this.c64, f.data);
      this.setReuImage(f.name, f.path);
      toast(`REU image ${f.name} loaded (${kb >= 1024 ? kb / 1024 + ' MB' : kb + ' KB'} REU), program keeps running`, false, 4000);
    } catch (e) { toast('Cannot load REU image: ' + (e as Error).message, true); }
  }

  async saveReuImage(): Promise<void> {
    const reu = this.c64.reu;
    if (!reu) return;
    const p = await window.host.saveFile(this.reuImage?.name ?? 'reu.reu', reu.ram.slice(), REU_FILTERS);
    if (p) toast('REU contents saved to ' + p);
  }

  /** Status bar REU icon: shows the image in the REU, click to change it. */
  private buildReuStatus(): void {
    const b = h('button', { class: 'st-reu-btn', title: 'REU — click to change the REU image (the program keeps running)' }, icon('reu'), h('span', {}, 'REU'));
    b.addEventListener('mouseenter', () => void this.refreshReuSiblings());
    document.getElementById('st-reu')!.append(b);
    dropdown(b, () => {
      const cur = this.reuImage?.name;
      const sizeKB = this.c64.reu?.sizeKB ?? 0;
      return [
        h('div', { class: 'menu-title' }, `REU ${sizeKB >= 1024 ? sizeKB / 1024 + ' MB' : sizeKB + ' KB'}${cur ? ' — ' + cur : ''}`),
        ...(this.reuSiblings.length > 1 && this.reuDir ? [
          h('div', { class: 'menu-title' }, 'Switch to (keeps running)'),
          ...this.reuSiblings.map((n) => menuItem(`${n === cur ? '\u25cf' : '\u25cb'} ${n}`, () => void this.swapReuImage(this.reuDir!.dir + this.reuDir!.sep + n))),
          h('hr'),
        ] : []),
        menuItem('Change REU image…', () => void this.changeReuDialog(), '', 'open'),
        this.reuImage?.path ? menuItem(`Reload ${cur}`, () => void this.swapReuImage(this.reuImage!.path!), '', 'reset') : null,
        menuItem('Save REU contents as…', () => void this.saveReuImage(), '', 'save'),
        menuItem('Clear REU', () => { const r = this.c64.reu; if (r) { r.ram.fill(0); r.markAllDirty(); } this.setReuImage(null); toast('REU cleared'); }, '', 'eject'),
      ];
    }, false, 'up');
  }

  /** Before a program runs: load the REU image with its name from the same folder. */
  private async loadSiblingReu(progName: string, progPath: string): Promise<void> {
    const f = await this.folderNames(progPath);
    const reu = f && siblingReu(progName, f.names);
    if (!f || !reu) return;
    try {
      const kb = loadReuImage(this.c64, await window.host.readFile(f.dir + f.sep + reu));
      this.setReuImage(reu, f.dir + f.sep + reu);
      toast(`Starting ${progName} with REU image ${reu} (${kb >= 1024 ? kb / 1024 + ' MB' : kb + ' KB'} REU)`, false, 4000);
    } catch (e) { toast('Cannot read REU image: ' + (e as Error).message, true); }
  }

  private cliOverrides: Partial<Settings['machine']> = {};

  /** What the running program's project changes about the C64 (null: nothing). The next program gets the user's own C64 back. */
  private projectMachine: ProjectMachine | null = null;
  private programMachine(m?: ProjectMachine): void {
    const next = m && Object.keys(m).length ? m : null;
    if (!next && !this.projectMachine) return;
    this.projectMachine = next;
    const prevVideo = this.c64.config.video;
    this.c64.applyConfig({ ...this.settings.machine, ...this.cliOverrides, ...(this.sessionCfg?.machine ?? {}), ...(next ?? {}) });
    if (this.c64.config.video !== prevVideo) {
      const v = this.c64.vic.model;
      this.video.setGeometry(this.settings.video.border, v.visibleLines, v.firstVisibleLine);
    }
    if (this.c64.sid2) this.c64.sid2.quality = this.settings.audio.sidQuality;
    this.c64.updateTraps();
  }

  /** The editor's SID belongs to the running program, not the saved machine or CLI settings. */
  private programSid2(addr?: number): void {
    if (!addr && !this.lastStart?.ubSid2) return;
    const sid2Address = addr ?? this.cliOverrides.sid2Address ?? this.settings.machine.sid2Address;
    if (this.c64.config.sid2Address === sid2Address) return;
    this.c64.applyConfig({ sid2Address });
    if (this.c64.sid2) this.c64.sid2.quality = this.settings.audio.sidQuality;
    if (addr) toast(`Second SID switched on at $${hex4(addr)} for this program`, false, 4000);
  }
  private sessionCfg: UltimateCfgOverride | null = null;
  /** the user's own machine settings when sessionCfg came in */
  private sessionBase: Partial<Settings['machine']> = {};

  /** The user's machine with the running program's settings over it. What the user has changed since wins. */
  sessionMachine(): Settings['machine'] {
    const own = this.settings.machine;
    const cfg = Object.entries(this.sessionCfg?.machine ?? {})
      .filter(([k]) => own[k as keyof typeof own] === this.sessionBase[k as keyof typeof own]);
    return { ...own, ...Object.fromEntries(cfg) };
  }


  private applySessionCfg(cfg: UltimateCfgOverride | null): void {
    const had = this.sessionCfg;
    this.sessionCfg = cfg;
    this.sessionBase = { ...this.settings.machine };
    this.input.mousePortOverride = cfg?.mousePort ?? 0;
    // no .cfg now or before: leave the machine as it is (an REU image loaded for this program stays in)
    if (!cfg && !had) return;
    const prevVideo = this.c64.config.video;
    const next: Partial<Settings['machine']> = { ...this.settings.machine, ...this.cliOverrides, ...(cfg?.machine ?? {}) };
    // an REU image already loaded keeps the REU it needs
    const reu = this.c64.reu;
    if (this.reuImage && reu && reu.sizeKB > (next.reuSize ?? 0)) next.reuSize = reu.sizeKB;
    this.c64.applyConfig(next);
    if (this.c64.config.video !== prevVideo) {
      const m = this.c64.vic.model;
      this.video.setGeometry(this.settings.video.border, m.visibleLines, m.firstVisibleLine);
    }
    this.c64.updateTraps();
  }

  private createHostUciFs(rootDir: string, sep: string): MemoryUciFs {
    const hostPath = (uciPath: string) => {
      const rel = uciPath.replace(/^\/+/, '');
      return rel ? rootDir + sep + rel.split('/').join(sep) : rootDir;
    };
    return new MemoryUciFs({
      listDir: async (uciPath) => {
        try { return await window.host.listDir(hostPath(uciPath)); } catch { return null; }
      },
      readFile: async (uciPath) => {
        try { return await window.host.readFile(hostPath(uciPath)); } catch { return null; }
      },
      writeFile: async (uciPath, fileData) => {
        await window.host.writeFile(hostPath(uciPath), fileData);
      },
    });
  }

  private async prepareFolderSession(name: string, path?: string): Promise<void> {
    if (!path) { this.applySessionCfg(null); this.c64.uci.setFs(new MemoryUciFs()); return; }   // an empty one: /Temp works, as on an Ultimate
    const f = await this.folderNames(path);
    if (!f) { this.applySessionCfg(null); this.c64.uci.setFs(null); return; }
    const stem = name.replace(/\.[^.]+$/, '').toLowerCase();
    const cfgs = f.names.filter((n) => /\.cfg$/i.test(n));
    const media = f.names.filter((n) => /\.(prg|p00|d64|g64|t64|tap|crt)$/i.test(n));
    const cfgName = cfgs.find((n) => n.replace(/\.[^.]+$/, '').toLowerCase() === stem) ?? (cfgs.length === 1 && media.length === 1 ? cfgs[0] : undefined);
    let cfg: UltimateCfgOverride | null = null;
    if (cfgName) {
      try { cfg = parseUltimateCfg(await window.host.readText(f.dir + f.sep + cfgName)); } catch { /* ignore unreadable cfg */ }
    }
    this.applySessionCfg(cfg);
    this.c64.uci.setFs(this.createHostUciFs(f.dir, f.sep));
  }

  /** Check before resetting the machine. A retry gets a fresh directory listing. */
  private async prepareHarrier(path?: string, archiveFs?: MemoryUciFs): Promise<MemoryUciFs | null> {
    const dir = !archiveFs && path ? await window.host.dirname(path) : null;
    for (;;) {
      const source = archiveFs ?? (dir ? this.createHostUciFs(dir, path!.includes('\\') ? '\\' : '/') : new MemoryUciFs());
      const result = await harrierFiles(source);
      if (typeof result !== 'string') return result;
      const help = h('div', {}, h('p', {}, h('strong', {}, result)),
        h('p', {}, 'Keep ', h('code', {}, 'MOS48_TITLE1.reu'), ' and ', h('code', {}, 'SH_ASSETS.BIN'),
          ' from the same release in the folder with your D64.'),
        dir ? h('p', {}, h('code', { style: 'overflow-wrap:anywhere' }, dir))
          : h('p', {}, 'Extract the files first, then open the D64 from that folder.'));
      const action = await choose('Ultimate Space Harrier setup', help,
        dir ? [['files', 'View release'], ['retry', 'Check again']] : [['files', 'View release']]);
      if (!action) return null;
      if (action === 'files') {
        await window.host.openUrl('https://beyond64.org/release/db-145#files');
        if (!dir) return null;
      }
    }
  }

  async attach(name: string, data: Uint8Array, autostart: boolean, path?: string, fromArchive?: ArchiveSource, ubSid2?: number, run?: ProgramRun): Promise<void> {
    if (!this.c64.hasRoms) { toast('Load ROMs first', true); return; }
    if (isArchive(data)) { await this.attachArchive(name, data, autostart, path); return; }
    if (!fromArchive && /\.(u64|cfg)$/i.test(name)) {
      const f = path ? await this.folderNames(path) : null;
      const prog = f && reuCompanion(name, f.names);
      if (f && prog) { await this.openPath(f.dir + f.sep + prog, autostart); return; }
      toast(`${name} is an Ultimate support file — open or drop the .prg or .zip instead`, true, 4500);
      return;
    }
    try {
      const kind = detectMedia(name, data);
      const launcher = autostart && kind === 'd64' && harrierLauncher(data);
      const gameFs = launcher ? await this.prepareHarrier(path, fromArchive?.gameFs) : null;
      if (launcher && !gameFs) return;
      if (autostart || kind === 'snapshot') this.ubEditor?.dropDebug();
      if (path) {
        window.host.dirname(path).then((d: string) => { this.settings.ui.lastDir = d; });
        const r = this.settings.ui.recent.filter((p) => p !== path);
        r.unshift(path);
        this.settings.ui.recent = r.slice(0, 12);
        this.persist();
      }
      if (kind === 'snapshot') { this.loadStateObj(deserializeState(data)); void this.loadMediaSymbols(path); toast('Snapshot loaded'); return; }
      if (kind === 'sid') { this.programMachine(); this.programSid2(); this.playSid(data, name); void this.loadMediaSymbols(path); if (autostart) this.sendable = { name, data, path }; return; }
      // an REU image fills the REU (a session override, like -reuimage); opened to start,
      // it also starts the program next to it (same name, or the only one in the folder)
      if (kind === 'reu') {
        const desc = attachMedia(this.c64, name, data, false);
        this.setReuImage(name, path);
        if (autostart && path) void this.startReuCompanion(name, path, desc);
        else toast(`${desc} loaded. Now start the program that uses it.`, false, 4000);
        return;
      }
      if (gameFs) {
        this.setReuImage(null);
        this.applySessionCfg(launcher === 'desktop' ? { ...harrierConfig, mousePort: 1 } : harrierConfig);
        this.c64.uci.setFs(gameFs);
        this.archive = fromArchive ?? null;
      } else if (!fromArchive) await this.prepareFolderSession(name, path);
      if (autostart) { this.programMachine(run?.machine); this.programSid2(ubSid2 ?? (run?.machine?.sid2Address || undefined)); }
      // autostarting other media removes a cartridge that would take over on reset
      if (autostart && kind !== 'crt' && kind !== 'bin' && this.c64.cart) {
        // a freezer stays in, switched off, so its button works on the program
        if (this.c64.cart.canFreeze) this.c64.cart.startOff = true;
        else { void this.flushCart(); this.c64.attachCartridge(null); }
      }
      this.sidInfo = null;
      const isDisk = kind === 'd64' || kind === 'g64';
      // a file of its own: the disks of an archive opened before are no longer offered
      if (!fromArchive && (isDisk || autostart)) this.archive = null;
      if (fromArchive) this.skipSiblingReu = true; // the archive's own REU image (if any) is already in
      // save the outgoing disk's changes before it is replaced
      if (isDisk) void this.flushDisk();
      const direct = autostart ? run?.direct ?? this.directStartFor(path) : undefined;
      const saved = kind === 'crt' ? await this.readCartSave(name, data) : null;
      const desc = attachMedia(this.c64, name, data, autostart, direct);
      if (saved) this.useCartSave(saved);
      // a program started with an REU image of the same name next to it gets that image loaded
      if (autostart && path && kind !== 'bin' && !gameFs && !this.skipSiblingReu) void this.loadSiblingReu(name, path);
      this.skipSiblingReu = false;
      void this.loadMediaSymbols(path);
      if (autostart) {
        this.lastStart = { name, data, path, ubSid2, run };
        this.sendable = this.lastStart;
      }
      if (isDisk) this.setDiskSource(name, fromArchive ? fromArchive.savedPath(name) : path);
      this.mediaLabel = fromArchive ? `${desc} (from ${fromArchive.name})` : desc;
      this.running = true;
      this.updatePauseUi();
      this.updateStatus();
      const debugStart = direct !== undefined && (kind === 'prg' || kind === 't64');
      if (launcher) {
        const start = launcher === 'desktop' ? 'Click the screen to capture the mouse, then double-click Space Harrier. Esc releases the mouse.' : 'Press Return on Start Title.';
        const input = this.settings.input;
        const keyset = input.ports[2].find(d => d === 'keysetA' || d === 'keysetB');
        const keys = keyset && !this.input.keysetsOff ? input.keysets[keyset === 'keysetA' ? 'A' : 'B'] : null;
        const controls = keys ? `Press ${keyLabel(keys.fire)} to start and fire. Move with ${[keys.up, keys.down, keys.left, keys.right].map(keyLabel).join(' ')}.`
          : input.ports[2].length ? `Use Fire on port 2 (${this.portLabel(2)}).` : 'Choose a joystick for port 2 in Input setup.';
        toast(`Space Harrier files found. ${start} ${controls}`, false, 9000);
      } else toast((autostart ? (debugStart ? `Debug start (${direct === 'auto' ? 'auto' : '$' + hex4(direct)}, nothing typed) ` : 'Autostarting ') : 'Attached ') + desc);
      window.host.setTitle(`C64EMUL8R — ${name}`);
      document.getElementById('screen-wrap')!.focus();
      if (kind === 'crt' && this.c64.cart && !this.c64.cart.supported) toast(`${name} is a ${this.c64.cart.typeName} cartridge, a type C64EMUL8R doesn't emulate yet: it probably won't run properly`, true, 8000);
      if (this.c64.cart?.mpe?.error) toast(`${name} can't run in C64EMUL8R yet. ${this.c64.cart.mpe.error}`, true, 8000);
      if (autostart) run?.started?.();
    } catch (e) {
      toast((e as Error).message, true, 4000);
    }
  }

  // ------------------------------------------------------------- zip / 7z archives
  /** the archive the media in the drive came from: its disks swap in from the Open menu */
  private archive: ArchiveSource | null = null;

  /**
   * A .zip / .7z: unpacked in memory and started the way the download is meant to run
   * (a cartridge, else disk 1, else a tape or program; an REU image in it is loaded first).
   * The archive is never written: a disk the C64 saves to goes into "<archive> (saved).d64"
   * beside it, which is used instead of the archive's copy from then on.
   */
  private async attachArchive(name: string, data: Uint8Array, autostart: boolean, path?: string): Promise<void> {
    let allFiles: ArchiveFile[];
    try { allFiles = unpackArchiveAll(data); } catch (e) { toast(`Cannot unpack ${name}: ${(e as Error).message}`, true, 5000); return; }
    const files = filterMediaFiles(allFiles);
    const plan = planArchive(files);
    if (!plan) { toast(`${name} holds no C64 program, disk, tape or cartridge`, true, 5000); return; }
    const dir = path ? await window.host.dirname(path).catch(() => null) : null;
    const sep = path?.includes('\\') ? '\\' : '/';
    const stem = name.replace(/\.(zip|7z)$/i, '');
    const multi = plan.disks.length > 1;
    const src: ArchiveSource = {
      name, disks: plan.disks,
      savedPath: (disk) => (dir && /\.d64$/i.test(disk) ? `${dir}${sep}${stem}${multi ? ' - ' + disk.replace(/\.d64$/i, '') : ''} (saved).d64` : undefined),
    };
    const main = shortName(plan.main.name);
    const isDisk = plan.kind === 'd64' || plan.kind === 'g64';
    const mainData = isDisk ? await this.archiveDiskData(src, plan.main) : plan.main.data;
    const savePrefix = dir ? `${dir}${sep}${stem} - ` : null;
    const uciFs = new MemoryUciFs(savePrefix ? {
      writeFile: async (uciPath, fileData) => {
        const base = uciPath.split('/').pop()!;
        await window.host.writeFile(savePrefix + base, fileData);
      },
    } : undefined);
    for (const f of allFiles) uciFs.addFile('/' + f.name, f.data);
    const home = normUciPath('/', archiveDir(plan.main.name));
    uciFs.homeDir = home;
    if (autostart && plan.kind === 'd64' && harrierLauncher(mainData)) {
      // Let the launcher load its own REU after checking the pair.
      src.gameFs = uciFs;
      await this.attach(main, mainData, true, path, src);
      return;
    }
    const cfgFile = findArchiveCfg(allFiles, plan.main.name);
    this.applySessionCfg(cfgFile ? parseUltimateCfg(new TextDecoder().decode(cfgFile.data)) : null);
    if (dir) {
      try {
        const list: { name: string; isDir: boolean }[] = await window.host.listDir(dir);
        const pfx = `${stem} - `;
        for (const e of list) {
          if (e.isDir || !e.name.startsWith(pfx) || / \(saved\)\.d64$/i.test(e.name)) continue;
          const savedName = e.name.slice(pfx.length);
          if (savedName) {
            try { uciFs.addFile(normUciPath(home, savedName), await window.host.readFile(dir + sep + e.name)); } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }
    this.c64.uci.setFs(uciFs);
    if (plan.reu && plan.kind !== 'reu') {
      try {
        const kb = loadReuImage(this.c64, plan.reu.data);
        this.setReuImage(shortName(plan.reu.name));
        toast(`REU image ${shortName(plan.reu.name)} from ${name} loaded (${kb >= 1024 ? kb / 1024 + ' MB' : kb + ' KB'} REU)`, false, 3000);
      } catch (e) { toast('Cannot load REU image: ' + (e as Error).message, true); }
    }
    this.archive = src;
    await this.attach(main, mainData, autostart, path, src);
    if (this.archive === src && files.length > 1) {
      const others = plan.disks.length > 1 ? `, ${plan.disks.length} disks (swap them from the Open menu)` : '';
      this.debugger.log(`${name}: started ${main}${others}. In it: ${files.map((f) => shortName(f.name)).join(', ')}`);
    }
  }

  /** an archive's disk: the copy saved beside the archive when the C64 has written to it, else the archive's */
  private async archiveDiskData(src: ArchiveSource, disk: ArchiveFile): Promise<Uint8Array> {
    const saved = src.savedPath(shortName(disk.name));
    if (saved) { try { return await window.host.readFile(saved); } catch { /* not saved to yet */ } }
    return disk.data;
  }

  /** Put another disk of the archive into the drive; the program keeps running. */
  async swapArchiveDisk(i: number): Promise<void> {
    const src = this.archive, disk = src?.disks[i];
    if (!src || !disk) return;
    await this.flushDisk();
    const name = shortName(disk.name);
    this.c64.insertDisk(await this.archiveDiskData(src, disk), name);
    this.setDiskSource(name, src.savedPath(name));
    this.mediaLabel = `Disk ${name} (from ${src.name})`;
    this.updateStatus();
    toast(`${name} inserted, the program keeps running`);
  }

  playSid(data: Uint8Array, name: string, song?: number): void {
    const info = parseSid(data);
    this.sidInfo = info;
    this.sidSong = song ?? Math.max(0, info.startSong - 1);
    if (info.sidModel !== 'any') this.c64.applyConfig({ sidModel: info.sidModel });
    if (info.sid2Address) this.c64.applyConfig({ sid2Address: info.sid2Address });
    void this.flushCart();
    this.c64.attachCartridge(null);
    this.c64.hardReset();
    // let the KERNAL boot, then install the tune
    let frames = 0;
    const waitBoot = () => {
      if (this.c64.atReadyPrompt || frames > 400) {
        startSid(this.c64, info, this.sidSong);
        this.mediaLabel = `♪ ${info.name} — ${info.author} (${this.sidSong + 1}/${info.songs})`;
        this.updateStatus();
        return true;
      }
      frames++;
      return false;
    };
    this.pendingFrameHook = waitBoot;
    this.running = true;
    this.updatePauseUi();
    toast(`Playing ${info.name || name}`);
    window.host.setTitle(`C64EMUL8R — ${info.name || name}`);
  }
  pendingFrameHook: (() => boolean) | null = null;

  sidNext(delta: number): void {
    if (!this.sidInfo) return;
    this.sidSelect((this.sidSong + delta + this.sidInfo.songs) % this.sidInfo.songs);
  }

  /** Restart the playing SID on song n (0-based). */
  sidSelect(n: number): void {
    const raw = this.sidInfo;
    if (!raw) return;
    n = Math.max(0, Math.min(raw.songs - 1, n));
    this.sidSong = n;
    this.c64.hardReset();
    let frames = 0;
    this.pendingFrameHook = () => {
      if (this.c64.atReadyPrompt || frames++ > 400) {
        startSid(this.c64, raw, n);
        this.mediaLabel = `♪ ${raw.name} — ${raw.author} (${n + 1}/${raw.songs})`;
        this.updateStatus();
        return true;
      }
      return false;
    };
    if (!this.running) { this.running = true; this.updatePauseUi(); }
    this.updateStatus();
  }

  async saveDisk(): Promise<void> {
    const img = this.c64.currentDiskImage();
    if (!img) { toast('No disk inserted', true); return; }
    const name = this.c64.vdiskName || 'disk.d64';
    try {
      const p = await window.host.saveFile(name.replace(/\.g64$/i, '.d64'), img, [{ name: 'D64 disk image', extensions: ['d64'] }]);
      if (p) {
        this.clearDiskChanged();
        this.diskPath = p;
        toast('Disk saved to ' + p);
      }
    } catch (e) { toast('Could not save the disk: ' + (e as Error).message, true, 5000); }
  }

  // -------------------------------------------------------- disk write-back
  // A disk attached from a .d64 file is written back to it after every change,
  // as VICE does, so a SAVE shows up in the file. A disk with no .d64 behind it
  // (blank, G64, demo, snapshot) stays in memory until "Save disk image as…".
  private diskPath: string | null = null;
  private diskHintShown = false;

  private diskChanged(): boolean {
    return this.c64.vdiskDirty || !!(this.c64.drive.enabled && this.c64.drive.disk?.dirty);
  }

  private clearDiskChanged(): void {
    this.c64.vdiskDirty = false;
    if (this.c64.drive.disk) this.c64.drive.disk.dirty = false;
  }

  /** Called every frame: write a changed disk back once the drive has stopped. */
  private checkDiskWriteBack(): void {
    if (!this.diskChanged() || (this.c64.drive.enabled && this.c64.drive.motor)) return;
    void this.flushDisk();
  }

  /** disk writes, one after another; closing the app waits for the last one */
  private diskWrites: Promise<void> = Promise.resolve();

  /** Writes a changed disk back to its .d64 file now. */
  async flushDisk(): Promise<void> {
    if (!this.diskChanged()) return this.diskWrites;
    const img = this.c64.currentDiskImage();
    this.clearDiskChanged();
    if (!img) return;
    if (!this.diskPath) {
      if (!this.diskHintShown) toast('This disk is only in memory: use "Save disk image as…" to keep it', false, 5000);
      this.diskHintShown = true;
      return;
    }
    const path = this.diskPath;
    return (this.diskWrites = this.diskWrites.then(() => this.writeDisk(path, img)));
  }

  /** null when written, else why not */
  private async tryWrite(path: string, data: Uint8Array): Promise<string | null> {
    for (let tries = 1; ; tries++) {
      try { await window.host.writeFile(path, data); return null; }
      catch (e) {
        // a virus scanner or cloud folder can hold the file for a moment
        if (tries >= 3) return String((e as Error)?.message ?? e);
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  private async writeDisk(path: string, img: Uint8Array): Promise<void> {
    const err = await this.tryWrite(path, img);
    if (err === null) return;
    // read-only or gone: carry on in memory, and say so
    if (this.diskPath === path) { this.diskPath = null; this.diskHintShown = true; }
    toast(`Could not write ${path}: ${err}. What the C64 saved is only in memory: use "Save disk image as…" to keep it`, true, 12000);
  }

  // -------------------------------------------------------- cartridge saves
  // What a cartridge stores in its flash or EEPROM goes into a file of its own in
  // the app's data folder, named after the .crt and its contents. The .crt itself is
  // never written, and a rebuilt one starts with nothing saved.
  private cartSavePath: string | null = null;
  /** changes to the cartridge that are in the file, or on their way */
  private cartSaved = 0;
  private cartSeen = 0;
  private cartQuiet = 0;
  private cartHasSave = false;

  /** Called every frame: write what was stored once the cartridge has been left alone for a second. */
  private checkCartSave(): void {
    const c = this.c64.cart;
    if (!c?.canSave) return;
    const n = c.changes;
    if (n === this.cartSaved) return;
    if (n !== this.cartSeen) { this.cartSeen = n; this.cartQuiet = 0; } else if (++this.cartQuiet >= 50) void this.flushCart();
  }

  /** Writes what the cartridge has stored now. */
  async flushCart(): Promise<void> {
    const c = this.c64.cart, path = this.cartSavePath;
    if (!c?.canSave || c.changes === this.cartSaved) return this.diskWrites;
    this.cartSaved = c.changes;
    if (!path) return;
    const data = c.exportSave();
    this.cartHasSave = true;
    return (this.diskWrites = this.diskWrites.then(async () => {
      const err = await this.tryWrite(path, data);
      if (err !== null) toast(`The cartridge's saved game could not be written to ${path}: ${err}`, true, 12000);
    }));
  }

  /** The save file for a cartridge about to go in (data null: there is none yet). */
  private async readCartSave(name: string, crt: Uint8Array): Promise<{ path: string | null; data: Uint8Array | null }> {
    const file = `${name.replace(/\.crt$/i, '').replace(/[^\w\- ]+/g, '_').slice(0, 60)}-${crc32(crt).toString(16).padStart(8, '0')}.c64sav`;
    try {
      const dir = await window.host.joinPath(await window.host.userDataDir(), 'cartsaves');
      const path = await window.host.joinPath(dir, file);
      for (;;) {
        // the same cartridge may be in now, with something not written yet
        await this.flushCart();
        const there = (await window.host.listDir(dir).catch(() => [])).some((f: { name: string }) => f.name === file);
        let data: Uint8Array | null = null;
        if (there) {
          // there but unreadable: play without it, and leave it alone
          try { data = await window.host.readFile(path); }
          catch (e) { toast(`${name}: its saved game could not be read (${(e as Error)?.message ?? e}), so nothing will be saved this time`, true, 12000); return { path: null, data: null }; }
        }
        if (!this.c64.cart?.canSave || this.c64.cart.changes === this.cartSaved) return { path, data };
      }
    } catch { return { path: null, data: null }; }
  }

  private useCartSave(s: { path: string | null; data: Uint8Array | null }): void {
    const c = this.c64.cart;
    this.cartSavePath = s.path; this.cartHasSave = false;
    if (!c?.canSave) return;
    if (s.data) {
      if (c.importSave(s.data)) this.cartHasSave = true;
      else { this.cartSavePath = null; toast(`The saved game ${s.path} is damaged, so it isn't used and nothing will be saved over it`, true, 12000); }
    }
    this.cartSaved = this.cartSeen = c.changes; this.cartQuiet = 0;
  }

  private async eraseCartSave(): Promise<void> {
    const path = this.cartSavePath, start = this.lastStart;
    if (!path || await choose("Erase this cartridge's saved games?", 'High scores and saved games go to the recycle bin, and the cartridge restarts as it came.', [['yes', 'Erase']]) !== 'yes') return;
    if (this.cartSavePath !== path) return;
    this.cartSaved = this.c64.cart?.changes ?? 0;
    await this.diskWrites;
    try { await window.host.trashPath(path); } catch (e) { toast(`Could not erase ${path}: ${(e as Error)?.message ?? e}`, true, 6000); return; }
    this.cartHasSave = false;
    this.c64.attachCartridge(null);
    if (start && /\.crt$/i.test(start.name)) await this.attach(start.name, start.data, true, start.path); else this.c64.hardReset();
  }

  /** A new disk went in: remember the .d64 it came from, if any. */
  private setDiskSource(name: string, path?: string): void {
    this.diskPath = path && /\.d64$/i.test(name) ? path : null;
    this.diskHintShown = false;
  }

  async ejectDisk(): Promise<void> {
    await this.flushDisk();
    this.c64.ejectDisk();
    this.setDiskSource('');
    this.updateStatus();
  }

  async pasteText(): Promise<void> {
    try {
      const t = await navigator.clipboard.readText();
      if (t) { this.c64.typeText(t.replace(/\r\n/g, '\n')); toast(`Typing ${t.length} characters`); }
    } catch { toast('Clipboard not available', true); }
  }

  // -------------------------------------------------------------- control
  private freezeBtn!: HTMLButtonElement;
  /** Press the freeze button of the Action Replay or Final Cartridge III. */
  freeze(): void {
    if (!this.c64.cart?.canFreeze) { toast('Freezing needs an Action Replay or Final Cartridge III: open its .crt first, then the program', true, 5000); return; }
    this.input.releaseAll(); // the shortcut's own keys are not for the freezer's menu
    this.c64.freeze();
    if (!this.running) this.resume();
    document.getElementById('screen-wrap')!.focus();
  }

  reset(hard: boolean): void {
    this.sidInfo = null;
    if (hard) this.c64.hardReset(); else this.c64.reset();
    this.running = true;
    this.updatePauseUi();
    toast(hard ? 'Hard reset' : 'Reset');
  }

  /**
   * Reset and start the last autostarted file again. A file that came from
   * disk is read again, so a program that was rebuilt since runs as it is now.
   * With nothing started yet this session, the newest recent file.
   */
  async reboot(): Promise<void> {
    const last = this.lastStart;
    const path = last ? last.path : this.settings.ui.recent[0];
    if (!last && !path) { toast('Nothing to reboot yet: open a file first', true); return; }
    if (path) {
      try {
        const data: Uint8Array = await window.host.readFile(path);
        this.attach(path.split(/[\\/]/).pop() ?? path, data, true, path);
        return;
      } catch (e) {
        if (!last) { toast('Cannot open ' + path + ': ' + (e as Error).message, true); return; }
        toast('Could not read the file again: using the copy from before', true, 3000);
      }
    }
    await this.attach(last!.name, last!.data, true, last!.path, undefined, last!.ubSid2, last!.run);
  }

  /**
   * Send a program (the one last started, unless one is given) to a real C64
   * Ultimate over the network, which starts it (its REST API, see c64u.ts). A
   * file that came from disk is read again, so a rebuilt program goes over as
   * it is now. `note` is added to the message when it worked.
   */
  async sendToUltimate(file?: { name: string; data: Uint8Array; path?: string }, note = ''): Promise<boolean> {
    const u = this.settings.ultimate;
    if (!u.device.trim()) { openUltimateSetup(this, 0); return false; }
    const f = file ?? this.sendable;
    if (!f) { toast('Nothing to send yet: start a program first', true); return false; }
    if (this.c64uBusy) { toast('Still sending to the Ultimate…', true); return false; }
    this.c64uBusy = true;
    const sent = toast(`Sending ${f.name} to ${u.device}…`, false, 60000);
    try {
      let data = f.data;
      if (f.path) { try { data = await window.host.readFile(f.path); } catch { /* gone: send the copy from before */ } }
      if (isArchive(data)) data = f.data; // started from a zip / 7z: send the file that was in it
      const isSid = detectMedia(f.name, data) === 'sid';
      toast('C64 Ultimate: ' + await c64uSend({ ip: u.device.trim(), password: u.password }, { name: f.name, data, sidSong: isSid && this.sidInfo ? this.sidSong : undefined }) + note, false, note ? 6000 : undefined);
      return true;
    } catch (e) {
      toast(e instanceof C64uError ? e.message : 'Send failed: ' + (e as Error).message, true, 5000);
      return false;
    } finally {
      sent();
      this.c64uBusy = false;
    }
  }

  private ultimateNeedShown = false;

  /**
   * Status bar badge and screen frame glow, so it's plain whether the machine
   * is an Ultimate 64 and whether the program uses (or wants) its hardware:
   * "ULTIMATE 64" while the mode is on, with what the program uses; "NEEDS
   * ULTIMATE" (click to switch, a toast the first time) when the program
   * touches Ultimate hardware that is switched off.
   */
  private paintUltimateBadge(): void {
    const b = document.getElementById('st-ultimate') as HTMLButtonElement | null;
    if (!b) return;
    if (!b.onclick) b.onclick = () => { if (!this.ultimateMode || b.classList.contains('warn')) this.setUltimateMode(true); else openSettings(this, 'ultimate'); };
    const cfg = this.c64.config, use = this.c64.ultimateUse;
    const on = this.ultimateMode || (cfg.reuSize === 16384 && cfg.uci && ultimateTurbo(cfg.turboControl));
    const used = [use.reu && 'REU', use.turbo && 'turbo', use.uci && 'command interface', use.audio && cfg.ultimateAudio && 'Ultimate Audio'].filter(Boolean) as string[];
    const missing = [use.reu && !cfg.reuSize && 'an REU', use.turbo && !ultimateTurbo(cfg.turboControl) && 'the turbo registers', use.uci && !cfg.uci && 'the command interface',
      use.audio && !cfg.ultimateAudio && 'Ultimate Audio'].filter(Boolean) as string[];
    const mhz = this.c64.cpuMhz;
    let text = '', tip = '', cls = '';
    if (missing.length) {
      text = 'NEEDS ULTIMATE'; cls = 'warn';
      tip = `This program uses ${missing.join(' and ')}, which ${missing.length > 1 ? 'are' : 'is'} off. Click to switch on Ultimate 64 mode (restarts the program).`;
      if (!this.ultimateNeedShown && !document.querySelector('.modal-back:not(.aside)')) { this.ultimateNeedShown = true; this.ultimateNeeded(missing); }
    } else if (on) {
      text = 'ULTIMATE 64' + (mhz > 1 ? ` ${mhz} MHz` : '') + (used.length ? ' ✓' : ''); cls = 'on';
      tip = `Ultimate 64 mode is on: 16 MB REU, turbo registers, command interface.${used.length ? ` This program uses: ${used.join(', ')}.` : ' This program hasn’t used Ultimate hardware so far.'} Click for Ultimate settings.`;
    }
    if (!missing.length) this.ultimateNeedShown = false;
    b.hidden = !text;
    if (b.textContent !== text) b.textContent = text;
    if (b.dataset.tip !== tip) { b.dataset.tip = tip; b.setAttribute('aria-label', tip); }
    b.className = 'st-ultimate ' + cls;
    document.getElementById('screen-wrap')?.classList.toggle('ultimate', on);
  }

  /** the program the user said "Not now" to, so restarting it doesn't ask again */
  private ultimateDeclined = '';

  /**
   * A program touched Ultimate hardware that is off: ask whether to switch to
   * Ultimate 64 mode (or just do it, or only show the badge, per Settings > Ultimate).
   */
  private ultimateNeeded(missing: string[]): void {
    const mode = this.settings.ultimate.needPrompt;
    const name = this.lastStart?.name ?? '';
    if (mode === 'auto') { this.setUltimateMode(true); return; }
    if (mode === 'badge' || (name && name === this.ultimateDeclined)) {
      toast(`This program wants Ultimate hardware (${missing.join(', ')}): click NEEDS ULTIMATE in the status bar to switch it on`, false, 6000);
      return;
    }
    const remember = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const close = (yes: boolean) => {
      back.remove();
      if (remember.checked) { this.settings.ultimate.needPrompt = yes ? 'auto' : 'badge'; this.persist(); }
      if (yes) { this.ultimateDeclined = ''; this.setUltimateMode(true); }
      else { this.ultimateDeclined = name; toast('Staying a stock C64: click NEEDS ULTIMATE in the status bar to switch later', false, 4000); }
    };
    const back = h('div', { class: 'modal-back' },
      h('div', { class: 'modal notice' },
        h('div', { class: 'modal-head' }, h('h2', {}, 'This program needs an Ultimate 64'), btn('', { icon: 'close', cls: 'icon small', onClick: () => close(false) })),
        h('div', { class: 'modal-page' },
          h('p', {}, `${name || 'The program'} uses ${missing.join(' and ')}, which ${missing.length > 1 ? 'are' : 'is'} switched off, so it may not run properly.`),
          h('p', {}, `Switch to Ultimate 64 mode (recommended)? That turns on a 16 MB REU, the turbo registers${this.c64.ultimateUse.audio ? ', the command interface and Ultimate Audio (the sample player)' : ' and the command interface'}, and restarts the program.`),
          h('label', { class: 'row' }, remember, ' Don’t ask again (you can change this in Settings > Ultimate)')),
        h('div', { class: 'modal-foot' },
          btn('Not now', { onClick: () => close(false) }),
          btn('Switch to Ultimate 64', { cls: 'primary', onClick: () => close(true) }))));
    back.addEventListener('close', () => close(false));
    document.body.append(back);
    back.querySelector<HTMLButtonElement>('.modal-foot .primary')?.focus();
  }

  /** Ultimate 64 mode: the hardware Ultimate programs expect is all on. */
  get ultimateMode(): boolean {
    const m = this.settings.machine;
    return m.reuSize === 16384 && m.uci && ultimateTurbo(m.turboControl);
  }

  /** A C128 in C64 mode: $D030 bit 0 is its 2 MHz mode. Takes the place of the Ultimate's turbo. */
  get c128Mode(): boolean {
    const m = this.settings.machine;
    return m.turboControl === 'c128' && m.turbo === 1;
  }
  setC128(on: boolean): void {
    // programs look for a C128 when they start
    this.setMachine(on ? { turboControl: 'c128', turbo: 1 } : { turboControl: 'manual' }, true, on ? 'C128 mode on: programs can switch to 2 MHz' : 'C128 mode off');
  }

  /**
   * One click to an Ultimate 64 (16 MB REU, turbo registers, command interface, and Ultimate Audio
   * when the program looked for it) or back to a stock C64.
   */
  setUltimateMode(on: boolean): void {
    const audio = on && this.c64.ultimateUse.audio;
    this.setMachine(on ? { reuSize: 16384, uci: true, turboControl: 'registers', ...(audio ? { ultimateAudio: true } : {}) } : { reuSize: 0, turboControl: 'manual', turbo: 1, ultimateAudio: false }, true,
      on ? `Ultimate 64 mode on: 16 MB REU, turbo registers, command interface${audio ? ', Ultimate Audio' : ''}` : 'Ultimate 64 mode off: stock C64');
  }

  setReuSize(kb: number): void {
    this.setMachine({ reuSize: kb }, true, kb ? `REU ${kb >= 1024 ? kb / 1024 + ' MB' : kb + ' KB'}` : 'REU off');
  }

  /**
   * Change machine settings, apply them and keep them. With `restart`, the
   * program last started runs again (or the machine resets): programs look
   * for an REU only when they start.
   */
  setMachine(change: Partial<Settings['machine']>, restart: boolean, msg: string): void {
    Object.assign(this.settings.machine, change);
    this.cliOverrides = {};
    this.sessionCfg = null;
    this.input.mousePortOverride = 0;
    this.persist();
    this.c64.applyConfig({ ...this.settings.machine });
    this.c64.updateTraps();
    if (restart) {
      if (this.lastStart) { msg += ` — restarting ${this.lastStart.name}`; void this.reboot(); }
      else { this.sidInfo = null; this.c64.hardReset(); msg += ' — machine reset'; }
    }
    this.updateStatus();
    toast(msg, false, 3500);
  }

  /** CPU speed in MHz (the Ultimate turbo setting): applied now and kept. */
  setTurbo(mhz: number): void {
    this.settings.machine.turbo = mhz;
    if (this.sessionCfg) {
      const { turbo: _, ...machine } = this.sessionCfg.machine;
      this.sessionCfg = { ...this.sessionCfg, machine };
    }
    this.c64.applyConfig({ turbo: mhz });
    this.persist();
    this.updateStatus();
    toast(mhz === 1 ? 'CPU 1 MHz (stock)' : `CPU ${mhz} MHz`, false, 1200);
  }

  /** One step slower (-1) or faster (+1) through the turbo speeds. */
  stepTurbo(dir: number): void {
    const cur = this.settings.machine.turbo;
    let i = TURBO_SPEEDS.indexOf(cur);
    if (i < 0) i = TURBO_SPEEDS.findIndex((s) => s >= cur);
    this.setTurbo(TURBO_SPEEDS[Math.max(0, Math.min(TURBO_SPEEDS.length - 1, i + dir))]);
  }

  togglePause(): void { if (this.running) { this.pause(); this.ubEditor.stoppedAt(this.c64.cpu.pc); } else this.resume(); }

  pause(): void {
    const was = this.running;
    this.running = false;
    this.input.releaseAll();
    this.updatePauseUi();
    this.debugger.refresh(true);
    this.showBeam();
    if (was) this.binmon?.paused();
  }

  resume(): void {
    if (!this.c64.hasRoms) return;
    const was = this.running;
    this.running = true;
    this.ubEditor?.stoppedAt(-1);
    this.video.beamLine = -1;
    this.updatePauseUi();
    this.lastTime = performance.now();
    this.acc = 0;
    if (!was) this.binmon?.resumed();
  }

  // ------------------------------------------------------- binary monitor
  /** Accept VICE binary monitor clients (IDE debuggers) on "ip4://host:port". */
  async startBinaryMonitor(address = 'ip4://127.0.0.1:6502'): Promise<void> {
    if (this.binmon) return;
    const err = await window.host.binmonListen(address);
    if (err) {
      toast(`Binary monitor: ${err}`, true, 5000);
      this.debugger.log(`Binary monitor could not listen on ${address}: ${err}`);
      return;
    }
    const mon = new BinaryMonitor({
      c64: this.c64,
      isRunning: () => this.running,
      stop: () => this.pause(),
      go: () => this.resume(),
      refresh: () => { this.showBeam(); this.debugger.refresh(true); },
      reset: (hard) => { this.sidInfo = null; if (hard) this.c64.hardReset(); else this.c64.reset(); this.showBeam(); this.debugger.refresh(true); },
      autostart: async (path, run) => {
        try {
          const data: Uint8Array = await window.host.readFile(path);
          const wasRunning = this.running;
          this.attach(path.split(/[\\/]/).pop() ?? path, data, run, path);
          if (this.running && !wasRunning) this.binmon?.resumed();
          return true;
        } catch { return false; }
      },
      palette: () => this.screenPaletteHex()
        .map((hx) => [parseInt(hx.slice(0, 2), 16), parseInt(hx.slice(2, 4), 16), parseInt(hx.slice(4, 6), 16)]),
      log: (m) => this.debugger.log(m),
    }, (conn, data) => {
      // keep replies in order: the host sends are asynchronous
      this.binmonQueue = this.binmonQueue.then(() => window.host.binmonSend(conn, data)).catch(() => {});
    });
    this.binmon = mon;
    window.host.onBinmon((e) => {
      if (e.open) mon.opened(e.conn);
      if (e.data) mon.receive(e.conn, e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data));
      if (e.closed) mon.closed(e.conn);
    });
    this.debugger.log(`Binary monitor listening on ${address}`);
  }

  /** Warp while requested, while autostart loads, or (auto warp) during a KERNAL disk load or while the tape motor runs. */
  private driveIdleFrames = 99;
  warpActive = false;
  isWarping(): boolean {
    if (this.warp || this.c64.autostartWarp) return true;
    if (!this.settings.machine.autoWarp) return false;
    const d = this.c64.drive, t = this.c64.tape;
    // disk: only plain KERNAL loads; a demo's own loader keeps the motor on while its parts play
    const busy = (d.enabled && d.motor && this.c64.kernalDiskLoad) || (t.playing && t.motor);
    // short hold-over so stop/start of the motor between files doesn't flicker
    this.driveIdleFrames = busy ? 0 : this.driveIdleFrames + 1;
    return this.driveIdleFrames < 10;
  }

  setWarp(on: boolean): void {
    this.warp = on;
    this.warpBtn.classList.toggle('on', on);
    this.updateStatus();
  }

  swapPorts(): void {
    const p = this.settings.input.ports;
    [p[1], p[2]] = [p[2], p[1]];
    this.persist();
    toast(`Port 1: ${this.portLabel(1)}  ·  Port 2: ${this.portLabel(2)}`);
    this.updateStatus();
  }

  setDebugger(on: boolean, persist = true): void {
    if (on) this.ubEditor.setFull(false);
    this.settings.ui.debugger = on;
    document.getElementById('app')!.classList.toggle('debug', on);
    document.getElementById('app')!.classList.toggle('no-debug', !on);
    this.dbgBtn?.classList.toggle('on', on);
    this.c64.historyEnabled = on && this.settings.ui.history;
    this.c64.heatEnabled = on && this.settings.ui.heatmap;
    // which addresses have run as code (cross-references); one byte write per instruction
    if (on && !this.c64.codeMap) this.c64.codeMap = new Uint8Array(0x10000);
    this.applySpriteBounds();
    if (persist) this.persist();
    requestAnimationFrame(() => { this.video.layout(); this.debugger?.refresh(true); });
  }

  applySpriteBounds(): void {
    const v = this.c64.vic;
    v.setSpriteBoundsTracing(this.settings.ui.debugger && this.settings.ui.spriteBounds);
    this.video.spriteBounds = v.traceSpriteBounds ? () => v.spriteBounds : null;
    this.video.spriteRasterRow = -1;
    if (!this.beamScrub && this.beamReadout) this.beamReadout.hidden = true;
    this.video.redraw();
  }

  // ---- stepping (debugger) ----
  private afterStep(r: StopReason | null): void {
    if (r && r.kind !== 'step') this.describeStop(r);
    this.video.draw(this.c64.vic.framebuffer);
    this.showBeam();
    this.debugger.refresh(true);
    this.ubEditor.stoppedAt(this.c64.cpu.pc);
  }
  stepInto(): void {
    if (this.running) { this.pause(); return; }
    this.afterStep(this.c64.stepInstruction());
  }
  stepOver(): void {
    if (this.running) { this.pause(); return; }
    const r = this.c64.stepOver();
    if (r === null) this.resume(); else this.afterStep(r);
  }
  stepOut(): void {
    if (this.running) { this.pause(); return; }
    this.c64.stepOut();
    this.resume();
  }
  stepFrame(): void {
    if (this.running) this.pause();
    this.input.poll();
    const r = this.c64.runFrame();
    if (this.frameCap) this.captureFrame();
    this.afterStep(r);
    this.pushAudio(false);
  }
  stepLine(): void {
    if (this.running) this.pause();
    const r = this.c64.runCycles(this.c64.vic.model.cyclesPerLine);
    this.afterStep(r);
  }
  stepCycles(n: number): void {
    if (this.running) this.pause();
    this.afterStep(this.c64.runCycles(n));
  }
  runToAddress(addr: number): void {
    this.c64.addBreakpoint('exec', addr, addr, undefined, true);
    this.resume();
  }

  // -------------------------------------------------------- beam scrub
  private recordBeamState(): void {
    const c = this.c64;
    this.beamHist.push({ state: c.saveState(), fb: c.vic.framebuffer.slice(), joy1: c.joy1, joy2: c.joy2, b1: c.joy1Button2, b2: c.joy2Button2 });
    if (this.beamHist.length > 250) this.beamHist.shift(); // 5 s of PAL frames
  }

  setBeamScrub(on: boolean): void {
    if (on) this.grabMouse(false);
    this.beamScrub = on;
    if (on && this.running) this.pause();
    this.debugger.scrubBtn?.classList.toggle('on', on);
    document.getElementById('screen-wrap')!.classList.toggle('scrub', on);
    if (!on) { this.beamMouse = null; this.updateBeamCursor(); }
    else toast('Beam scrub: left click runs to the crosshair, right click goes back a frame', false, 2500);
  }

  // -------------------------------------------------------- 1351 mouse capture
  /** the PC mouse drives the C64's 1351 mouse (pointer lock on the screen) */
  private mouseGrabbed = false;

  /** Grab the PC mouse for the 1351 (click on the screen or Ctrl+M), or let it go (Esc, Ctrl+M, middle click). */
  grabMouse(on: boolean): void {
    const canvas = this.video.canvas;
    if (!on) { if (document.pointerLockElement === canvas) document.exitPointerLock(); return; }
    if (!this.input.pointerPort) { toast('Plug the 1351 mouse or the paddles into control port 1 or 2 first (Settings > Input)', true, 4000); return; }
    if (this.beamScrub) this.setBeamScrub(false);
    try {
      const r = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      r?.catch?.(() => toast('Could not capture the mouse', true));
    } catch { toast('Could not capture the mouse', true); }
  }

  private bindMouseCapture(): void {
    const wrap = document.getElementById('screen-wrap')!;
    const canvas = this.video.canvas;
    wrap.addEventListener('mousedown', (e) => {
      if (this.mouseGrabbed) {
        e.preventDefault();
        // the middle button lets go (the 1351 only has left and right)
        if (e.button === 1) { this.grabMouse(false); return; }
        this.input.mouseButtons(e.buttons & 3);
        return;
      }
      // a left click on the picture grabs the mouse when one is plugged in (the beam scrub has its own clicks)
      if (e.button !== 0 || this.beamScrub || !this.input.pointerPort || !this.video.fbPos(e.clientX, e.clientY)) return;
      e.preventDefault();
      this.grabMouse(true);
    });
    document.addEventListener('mouseup', (e) => { if (this.mouseGrabbed) this.input.mouseButtons(e.buttons & 3); });
    // no middle-click autoscroll / paste while captured
    wrap.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
    document.addEventListener('mousemove', (e) => {
      if (!this.mouseGrabbed) return;
      // in C64 pixels, so the C64 pointer keeps pace with the PC one at any window size
      const r = canvas.getBoundingClientRect();
      this.input.mouseMove(e.movementX * this.video.crop.w / r.width, e.movementY * this.video.crop.h / r.height);
    });
    wrap.addEventListener('contextmenu', (e) => { if (this.mouseGrabbed) e.preventDefault(); });
    document.addEventListener('pointerlockchange', () => {
      const was = this.mouseGrabbed;
      this.mouseGrabbed = document.pointerLockElement === canvas;
      if (this.mouseGrabbed === was) return;
      this.input.mouseButtons(0);
      if (this.mouseGrabbed) toast(`Mouse captured for the ${this.input.mousePort ? '1351' : 'paddles'} in port ${this.input.pointerPort}: middle click, Esc or Ctrl+M lets go`, false, 3500);
    });
  }

  /** Beam line and cycle at a framebuffer position (the inverse of showBeam's marker). */
  private beamAt(p: { x: number; y: number }): { line: number; cycle: number } {
    return { line: p.y + this.c64.vic.model.firstVisibleLine, cycle: Math.floor((p.x + 104) / 8) };
  }

  /** With sprite outlines on: which sprites the hovered raster line crosses, from the last traced frame. */
  private showSpriteRow(row: number, clientX: number, clientY: number): void {
    const ro = this.beamReadout, v = this.c64.vic;
    if (row < 0) { ro.hidden = true; return; }
    const line = row + v.model.firstVisibleLine, spans = v.spriteBounds;
    const items: string[] = [];
    for (let n = 0; n < 8; n++) {
      const left = spans[row * 16 + n * 2], right = spans[row * 16 + n * 2 + 1];
      if (right <= left) continue;
      // the last placement of this sprite starting at or above the line (multiplexers reuse sprites)
      let seen: { addr: number; y: number; ye: boolean } | undefined;
      for (const s of v.spSeen) if (s.n === n && s.y <= line && (!seen || s.y >= seen.y)) seen = s;
      const col = this.video.palette[v.regs[0x27 + n] & 15] ?? 0;
      const css = `#${[col & 255, (col >> 8) & 255, (col >> 16) & 255].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
      const x = left - 8;
      items.push(`<i style="background:${css}"></i><b>#${n}</b> X ${x} ($${x.toString(16).toUpperCase().padStart(3, '0')})` +
        (seen ? ` · Y ${seen.y} · data $${seen.addr.toString(16).toUpperCase().padStart(4, '0')}` : '') +
        (right - left > 24 ? ' · wide' : '') + (seen?.ye ? ' · tall' : ''));
    }
    ro.innerHTML = `line <b>${line}</b> ($${line.toString(16).toUpperCase().padStart(3, '0')}) · ` +
      (items.length ? `${items.length} sprite${items.length > 1 ? 's' : ''}<br>${items.join('<br>')}` : 'no sprites') +
      '<br><span class="dim">from the last traced frame</span>';
    ro.hidden = false;
    const wrap = document.getElementById('screen-wrap')!.getBoundingClientRect();
    const mx = clientX - wrap.left, my = clientY - wrap.top;
    ro.style.left = `${mx + 14 + ro.offsetWidth > wrap.width ? mx - 14 - ro.offsetWidth : mx + 14}px`;
    ro.style.top = `${my + 14 + ro.offsetHeight > wrap.height ? my - 14 - ro.offsetHeight : my + 14}px`;
  }

  private updateBeamCursor(clientX = 0, clientY = 0): void {
    const p = this.beamMouse, ro = this.beamReadout;
    this.video.cursorX = p ? p.x : -1;
    this.video.cursorY = p ? p.y : -1;
    this.video.redraw();
    if (!p) { ro.hidden = true; return; }
    const v = this.c64.vic, r = v.regs, { line, cycle } = this.beamAt(p);
    const tags: string[] = [];
    if ((r[0x11] & 0x10) && line >= 0x30 && line <= 0xf7 && (line & 7) === (r[0x11] & 7)) tags.push('badline');
    const top = r[0x11] & 8 ? 51 : 55, bottom = r[0x11] & 8 ? 251 : 247;
    const left = r[0x16] & 8 ? 32 : 39, right = r[0x16] & 8 ? 352 : 343;
    tags.push(line >= top && line < bottom && p.x >= left && p.x < right ? 'display' : 'border');
    if (line === v.rasterCompare) tags.push('raster IRQ line');
    ro.innerHTML = `line <b>${line}</b> ($${line.toString(16).toUpperCase().padStart(3, '0')}) · cycle <b>${cycle}</b> · x ${p.x}<br>${tags.join(' · ')}<br><span class="dim">beam now: line ${v.beamLine} cycle ${v.cycle} · LMB run here · RMB back a frame</span>`;
    ro.hidden = false;
    const wrap = document.getElementById('screen-wrap')!.getBoundingClientRect();
    const mx = clientX - wrap.left, my = clientY - wrap.top;
    ro.style.left = `${mx + 14 + ro.offsetWidth > wrap.width ? mx - 14 - ro.offsetWidth : mx + 14}px`;
    ro.style.top = `${my + 14 + ro.offsetHeight > wrap.height ? my - 14 - ro.offsetHeight : my + 14}px`;
  }

  private scrubForward(): void {
    if (!this.beamMouse) return;
    if (this.running) this.pause();
    const { line, cycle } = this.beamAt(this.beamMouse);
    this.recordBeamState();
    this.afterStep(this.c64.runCycles(this.c64.cyclesToBeam(line, cycle)));
  }

  /** Back to the crosshair's beam position at its previous pass, replayed from the newest earlier state. */
  private scrubBack(): void {
    if (!this.beamMouse) return;
    if (this.running) this.pause();
    const c = this.c64, m = c.vic.model, total = m.cyclesPerLine * m.lines;
    const { line, cycle } = this.beamAt(this.beamMouse);
    const target = c.cycles - (total - c.cyclesToBeam(line, cycle) || total);
    let i = this.beamHist.length - 1;
    while (i >= 0 && this.beamHist[i].state.cycles > target) i--;
    if (i < 0) { toast('No earlier frames kept (the debugger keeps the last 5 seconds)', true, 2000); return; }
    const h = this.beamHist[i];
    this.beamHist.length = i + 1;
    c.loadState(h.state);
    c.vic.framebuffer.set(h.fb);
    c.joy1 = h.joy1; c.joy2 = h.joy2; c.joy1Button2 = h.b1; c.joy2Button2 = h.b2;
    this.afterStep(target > c.cycles ? c.runCycles(target - c.cycles) : null);
  }

  private bindBeamScrub(): void {
    const wrap = document.getElementById('screen-wrap')!;
    this.beamReadout = h('div', { id: 'beam-readout', hidden: '' });
    wrap.append(this.beamReadout);
    wrap.addEventListener('mousemove', (e) => {
      if (this.video.spriteBounds) {
        const row = this.video.fbPos(e.clientX, e.clientY)?.y ?? -1;
        if (row !== this.video.spriteRasterRow) {
          this.video.spriteRasterRow = row;
          if (!this.beamScrub) this.video.redraw();
        }
        if (!this.beamScrub) this.showSpriteRow(row, e.clientX, e.clientY);
      }
      if (!this.beamScrub) return;
      this.beamMouse = this.video.fbPos(e.clientX, e.clientY);
      this.updateBeamCursor(e.clientX, e.clientY);
    });
    wrap.addEventListener('mouseleave', () => {
      this.video.spriteRasterRow = -1;
      if (!this.beamScrub) this.beamReadout.hidden = true;
      if (this.beamScrub) { this.beamMouse = null; this.updateBeamCursor(); }
      else if (this.video.spriteBounds) this.video.redraw();
    });
    wrap.addEventListener('mousedown', (e) => {
      if (!this.beamScrub) return;
      e.preventDefault();
      if (e.button === 0) this.scrubForward(); else if (e.button === 2) this.scrubBack();
      this.updateBeamCursor(e.clientX, e.clientY);
    });
    wrap.addEventListener('contextmenu', (e) => { if (this.beamScrub) e.preventDefault(); });
  }

  private showBeam(): void {
    const m = this.c64.vic.model;
    const line = this.c64.vic.beamLine - m.firstVisibleLine;
    this.video.beamLine = line >= 0 && line < m.visibleLines ? line : -1;
    this.video.beamX = 8 * this.c64.vic.cycle - 112 + 8;
    this.video.draw(this.c64.vic.framebuffer);
  }

  describeStop(r: StopReason): void {
    let msg = '';
    switch (r.kind) {
      case 'breakpoint': msg = this.ubEditor.breakpointHit(r.addr) ?? `Breakpoint at $${hex4(r.addr)}`; break;
      case 'watch': msg = `Watchpoint: ${r.write ? 'write' : 'read'} $${hex4(r.addr)} = $${r.value.toString(16).toUpperCase().padStart(2, '0')}`; break;
      case 'raster': msg = `Raster line ${r.line}`; break;
      case 'jam': msg = `CPU JAM at $${hex4(r.addr)}`; break;
      case 'drive-breakpoint': msg = `1541 breakpoint at $${hex4(r.addr)}`; break;
      case 'irq': msg = 'Interrupt taken'; break;
      default: msg = 'Stopped';
    }
    toast(msg);
    this.debugger.log(msg);
  }

  private onStop(r: StopReason): void {
    // a checkpoint that only counts hits keeps the machine running
    if (this.binmon && !this.binmon.stopReason(r)) return;
    this.pause();
    if (r.kind !== 'step') {
      if (!this.settings.ui.debugger) this.setDebugger(true);
      this.describeStop(r);
    }
    this.debugger.refresh(true);
    this.ubEditor.stoppedAt(this.c64.cpu.pc);
  }

  // -------------------------------------------------------- snapshots
  private stateWithMedia(): any {
    const s = this.c64.saveState();
    s.media = { disk: this.c64.currentDiskImage(), diskName: this.c64.vdiskName, label: this.mediaLabel };
    return s;
  }
  loadStateObj(s: any): void {
    // a snapshot's disk is a copy from back then: keep it in memory, never over the .d64
    if (s.media?.disk) { void this.flushDisk(); this.c64.insertDisk(s.media.disk, s.media.diskName || 'snapshot.d64'); this.setDiskSource(''); }
    this.c64.loadState(s);
    this.beamHist = [];
    this.mediaLabel = s.media?.label ?? this.mediaLabel;
    this.syncVideoModel();
    this.video.draw(this.c64.vic.framebuffer);
    this.debugger.refresh(true);
    this.updateStatus();
  }
  /** quick save lives in the app's data folder too, so it survives a restart */
  private async quickSnapPath(): Promise<string | null> {
    try { return await window.host.joinPath(await window.host.userDataDir(), 'quicksave.c64s'); } catch { return null; }
  }
  quickSave(): void {
    this.quickSnap = this.stateWithMedia();
    toast('State saved (Ctrl+L to load)');
    const data = serializeState(this.quickSnap);
    void this.quickSnapPath().then((p) => (p ? window.host.writeFile(p, data) : undefined))
      .catch((e) => toast(`Quick save kept in memory only: ${e?.message ?? e}`, true));
  }
  async quickLoad(): Promise<void> {
    if (!this.quickSnap) {
      const p = await this.quickSnapPath();
      try { if (p) this.quickSnap = deserializeState(await window.host.readFile(p)); } catch { /* no saved file yet */ }
    }
    if (!this.quickSnap) { toast('No quick save yet (Ctrl+S)', true); return; }
    try { this.loadStateObj(this.quickSnap); } catch (e: any) { this.quickSnap = null; toast(`Quick save could not be loaded: ${e?.message ?? e}`, true); return; }
    toast('State loaded');
  }
  async saveSnapshotFile(): Promise<void> {
    const data = serializeState(this.stateWithMedia());
    const p = await window.host.saveFile('snapshot.c64s', data, [{ name: 'C64EMUL8R snapshot', extensions: ['c64s'] }]);
    if (p) toast('Snapshot saved');
  }
  doRewind(): void {
    const s = this.rewind.pop();
    if (!s) { toast('Nothing to rewind', true, 1200); return; }
    this.c64.loadState(s);
    this.beamHist = [];
    this.syncVideoModel();
    this.video.draw(this.c64.vic.framebuffer);
    if (!this.running) this.debugger.refresh(true);
  }

  /** Draw or hide sprites on screen (display only: collisions and IRQs still happen). */
  setSpritesVisible(on: boolean): void { this.setSpriteView(on ? 'all' : 'background'); }

  spriteView(): SpriteView {
    const v = this.c64.vic;
    return v.spritesOnly ? 'sprites' : v.showSprites ? 'all' : 'background';
  }
  /** Everything, background only, or sprites only. Display only: collisions and IRQs still happen. */
  setSpriteView(view: SpriteView): void {
    const v = this.c64.vic;
    v.showSprites = view !== 'background';
    v.spritesOnly = view === 'sprites';
    this.paintSpriteBtn();
    document.querySelectorAll<HTMLInputElement>('input[data-vis="sprites"]').forEach((i) => (i.checked = v.showSprites));
    const what = view === 'all' ? 'Sprites shown' : view === 'background' ? 'Sprites hidden: the screen shows only the background'
      : 'Sprites only: the checkerboard is transparent in screenshots and frame captures';
    toast(this.running || view === 'all' ? what : `${what} (from the next frame: resume or step a frame)`, false, 2600);
  }
  private paintSpriteBtn(): void {
    const view = this.spriteView(), b = this.sprBtn;
    if (!b) return;
    b.classList.toggle('on', view !== 'all');
    b.title = view === 'all' ? 'Showing everything: click to hide sprites (background only)'
      : view === 'background' ? 'Background only: click to show only the sprites'
      : 'Sprites only: click to show everything again';
    b.querySelector('svg')?.replaceWith(icon(SPRITE_VIEW_ICON[view]));
  }

  async screenshot(): Promise<void> {
    let data: Uint8Array;
    const spritesOnly = this.c64.vic.spritesOnly;
    if (spritesOnly) {
      // 1:1 C64 pixels with a transparent background
      const { w, h: ht } = this.video.crop;
      data = await this.video.png(this.video.cropOf(this.c64.vic.framebuffer), w, ht);
    } else {
      const canvas = document.getElementById('screen') as HTMLCanvasElement;
      const blob: Blob = await new Promise((res) => canvas.toBlob((b) => res(b!), 'image/png'));
      data = new Uint8Array(await blob.arrayBuffer());
    }
    const p = await window.host.saveFile(spritesOnly ? 'c64-sprites.png' : 'c64-screenshot.png', data, [{ name: 'PNG image', extensions: ['png'] }]);
    if (p) toast('Screenshot saved');
  }

  // ------------------------------------------------------------ frame capture
  /** Display-only $D021 override: on screen, in screenshots and in frame captures (-1 = off). */
  setCaptureBg(c: number): void {
    const v = this.c64.vic;
    v.bgOverride = c;
    toast(c < 0 ? 'Background colour from $D021 again' : `Background drawn as ${c} (${C64_COLOR_NAMES[c].toLowerCase()})${v.spritesOnly ? ', behind the sprites' : ''}: display only, $D021 is unchanged`, false, 2400);
  }
  /** "Isolate actors" choice for auto-crop: how many empty pixels still join two shapes into one actor. */
  private isolateRow(): HTMLElement {
    const opts: [number, string][] = [[-1, 'off: one crop of everything'], [0, 'touching only'], [1, '1 px'], [2, '2 px'], [3, '3 px'], [4, '4 px'], [6, '6 px'], [8, '8 px'], [12, '12 px'], [16, '16 px']];
    const sel = h('select', {
      onChange: (e: Event) => { this.settings.ui.frameIsolate = Number((e.target as HTMLSelectElement).value); this.persist(); },
    }, ...opts.map(([v, l]) => h('option', { value: String(v), selected: v === this.settings.ui.frameIsolate }, l))) as HTMLSelectElement;
    sel.value = String(this.settings.ui.frameIsolate);
    return h('div', { class: 'isorow', title: 'With auto-crop: shapes further apart than this are separate actors, saved as frame_N_actor1..8.png. Actors keep their number as they move. Shapes this close or closer count as one actor.' },
      'Isolate actors, join gaps up to', sel);
  }

  /** "Bkg colour on capture" swatches for the camera menu; they don't close the menu, so you can try colours on the fly. */
  private bgCaptureRow(): HTMLElement {
    const sw: HTMLElement[] = [];
    const paint = () => {
      const cur = this.c64.vic.bgOverride;
      sw.forEach((e, i) => e.classList.toggle('on', i === cur));
      off.classList.toggle('on', cur < 0);
    };
    for (let i = 0; i < 16; i++) {
      sw.push(h('div', { class: 'bgcap-sw', title: `${i} ${C64_COLOR_NAMES[i]}`, style: `background:${cssColour(this.video.palette[i])}`,
        onClick: () => { this.setCaptureBg(i); paint(); } }));
    }
    const off = h('div', { class: 'bgcap-off', title: 'Use the real $D021 (transparent in sprites-only captures)', onClick: () => { this.setCaptureBg(-1); paint(); } }, 'Off');
    const row = h('div', { class: 'bgcap', title: 'Draws this colour wherever $D021 shows (or behind the sprites in sprites-only view), on screen and in screenshots and frame captures. Display only: the C64 still sees its own $D021.' },
      h('div', { class: 'bgcap-lab' }, 'Bkg colour on capture:'),
      h('div', { class: 'bgcap-row' }, ...sw.slice(0, 8), off, ...sw.slice(8)));
    paint();
    return row;
  }

  /** Quick frame capture: every frame that differs from the last saved one becomes a PNG. */
  frameCap: {
    dir: string; start: number; prev: Uint8Array | null; saved: number; same: number; moved: number;
    pending: number; dropped: number; failed: string; chain: Promise<void>;
    /** auto-crop: actor slots 1..8, by where each actor was last seen and what was last saved for it */
    actors: { cx: number; cy: number; x: number; y: number; w: number; h: number; last: Uint8Array | null }[];
  } | null = null;

  async chooseFrameDir(): Promise<string | null> {
    const d = await window.host.chooseDir(this.settings.ui.frameDir || undefined);
    if (!d) return null;
    this.settings.ui.frameDir = d;
    this.persist();
    toast(`Frame captures go to ${d}`);
    return d;
  }

  async toggleFrameCapture(): Promise<void> {
    if (this.frameCap) { await this.stopFrameCapture(); return; }
    let base = this.settings.ui.frameDir;
    if (!base) base = (await this.chooseFrameDir()) ?? '';
    if (!base) return;
    const t = new Date(), p2 = (n: number) => String(n).padStart(2, '0');
    const stamp = `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} ${p2(t.getHours())}${p2(t.getMinutes())}${p2(t.getSeconds())}`;
    const dir = await window.host.joinPath(base, `C64 frames ${stamp}`);
    this.frameCap = { dir, start: this.c64.frameCount, prev: null, saved: 0, same: 0, moved: 0, pending: 0, dropped: 0, failed: '', chain: Promise.resolve(), actors: [] };
    this.snapBtn.classList.add('rec');
    toast(`Capturing changed frames to ${dir}${this.running ? '' : ' - resume the machine to capture'} (Ctrl+F stops)`, false, 3500);
    this.captureFrame(); // the picture on screen now is the first frame
  }

  private async stopFrameCapture(): Promise<void> {
    const cap = this.frameCap;
    if (!cap) return;
    this.frameCap = null;
    this.snapBtn.classList.remove('rec');
    await cap.chain;
    const extra = [cap.same ? `${cap.same} unchanged skipped` : '', cap.moved ? `${cap.moved} only moved skipped` : '', cap.dropped ? `${cap.dropped} dropped, the disk could not keep up` : ''].filter(Boolean).join(', ');
    toast(cap.failed ? `Frame capture failed: ${cap.failed}` : `Saved ${cap.saved} frame${cap.saved === 1 ? '' : 's'}${extra ? ` (${extra})` : ''} to ${cap.dir}`, !!cap.failed, 5000);
  }

  private captureFrame(): void {
    const cap = this.frameCap!;
    const cur = this.video.cropOf(this.c64.vic.framebuffer);
    const prev = cap.prev;
    if (prev && prev.length === cur.length) {
      let same = true;
      for (let i = 0; i < cur.length; i++) if (cur[i] !== prev[i]) { same = false; break; }
      if (same) { cap.same++; return; }
    }
    const v = this.c64.vic;
    const empty = v.bgOverride >= 0 ? v.bgOverride : SPRITES_ONLY_KEY;
    if (v.spritesOnly && this.settings.ui.frameAutoCrop) { cap.prev = cur; this.captureActors(cur, empty); return; }
    if (prev && prev.length === cur.length) {
      // sprites-only view: the same sprites, just somewhere else
      if (v.spritesOnly && this.settings.ui.frameSkipMoved
        && isMovedOnly(prev, cur, this.video.crop.w, this.video.crop.h, empty)) {
        cap.moved++; cap.prev = cur; return;
      }
    }
    cap.prev = cur;
    if (cap.pending >= 250) { cap.dropped++; return; } // the encoder can't keep up (warp): don't eat all memory
    const { w, h: ht } = this.video.crop;
    this.queueFrameFile(cap, this.frameName(cap), cur, w, ht);
  }

  /** named by emulated frame since the capture started, so gaps show how long a picture stayed */
  private frameName(cap: NonNullable<App['frameCap']>, suffix = ''): string {
    return `frame_${String(this.c64.frameCount - cap.start).padStart(6, '0')}${suffix}.png`;
  }

  private queueFrameFile(cap: NonNullable<App['frameCap']>, name: string, data: Uint8Array, w: number, ht: number): void {
    cap.pending++;
    cap.chain = cap.chain.then(async () => {
      if (cap.failed) return;
      try {
        await window.host.writeFile(await window.host.joinPath(cap.dir, name), await this.video.png(data, w, ht));
        cap.saved++;
      } catch (e) {
        cap.failed = String((e as Error)?.message ?? e);
        if (this.frameCap === cap) void this.stopFrameCapture();
      } finally { cap.pending--; }
    });
  }

  /**
   * Auto-crop: each actor cropped to itself. Actors keep their number by
   * matching each to the nearest slot it was last seen in; an actor is saved
   * only when its own picture changed (or, with "skip moved" off, also when it moved).
   */
  private captureActors(cur: Uint8Array, empty: number): void {
    const cap = this.frameCap!;
    const { w, h: ht } = this.video.crop;
    const gap = this.settings.ui.frameIsolate;
    const found = findActors(cur, w, ht, empty, gap, 8);
    // nearest pairs first
    const pairs: { a: number; s: number; d: number }[] = [];
    found.forEach((f, a) => cap.actors.forEach((s, si) => pairs.push({ a, s: si, d: Math.hypot(f.x + f.w / 2 - s.cx, f.y + f.h / 2 - s.cy) })));
    pairs.sort((p, q) => p.d - q.d);
    const slotOf = new Array<number>(found.length).fill(-1), taken = new Set<number>();
    for (const p of pairs) if (slotOf[p.a] < 0 && !taken.has(p.s)) { slotOf[p.a] = p.s; taken.add(p.s); }
    found.forEach((f, a) => {
      if (slotOf[a] < 0 && cap.actors.length < 8) {
        slotOf[a] = cap.actors.length;
        cap.actors.push({ cx: 0, cy: 0, x: -1, y: -1, w: 0, h: 0, last: null });
      }
    });
    found.forEach((f, a) => {
      const slot = cap.actors[slotOf[a]];
      if (!slot) return;
      slot.cx = f.x + f.w / 2; slot.cy = f.y + f.h / 2;
      const samePic = !!slot.last && slot.w === f.w && slot.h === f.h && slot.last.every((v, i) => v === f.pixels[i]);
      const moved = slot.x !== f.x || slot.y !== f.y;
      if (samePic && (!moved || this.settings.ui.frameSkipMoved)) { if (moved) cap.moved++; else cap.same++; return; }
      slot.last = f.pixels; slot.x = f.x; slot.y = f.y; slot.w = f.w; slot.h = f.h;
      if (cap.pending >= 250) { cap.dropped++; return; }
      this.queueFrameFile(cap, this.frameName(cap, gap < 0 ? '' : `_actor${slotOf[a] + 1}`), f.pixels, f.w, f.h);
    });
  }

  private symbolMediaPath?: string;
  private symbolLoadGeneration = 0;
  private mediaSymbols = new Map<number, { label: string; previous?: string }>();

  setAutoSymbols(on: boolean): void {
    this.settings.ui.autoSymbols = on;
    this.persist();
    void this.loadMediaSymbols(this.symbolMediaPath);
  }

  /** Names from a program just compiled (EMUL8R BASIC): variables, procedures, runtime routines. They go with the next program loaded. */
  addProgramSymbols(list: { addr: number; name: string }[]): void {
    const labels = this.c64.labels;
    for (const { addr, name } of list) {
      if (this.mediaSymbols.has(addr)) continue;
      this.mediaSymbols.set(addr, { label: name, previous: labels.get(addr) });
      labels.set(addr, name);
    }
    this.debugger.refresh(true);
  }

  private async loadMediaSymbols(path?: string): Promise<void> {
    this.symbolMediaPath = path;
    void this.debugger.setProgram(path);
    const generation = ++this.symbolLoadGeneration;
    const labels = this.c64.labels;
    const hadSymbols = this.mediaSymbols.size > 0;
    for (const [addr, { label, previous }] of this.mediaSymbols) {
      if (labels.get(addr) !== label) continue;
      if (previous === undefined) labels.delete(addr);
      else labels.set(addr, previous);
    }
    this.mediaSymbols.clear();
    if (hadSymbols) this.debugger.refresh(true);
    if (!path || !this.settings.ui.autoSymbols) return;

    const stem = path.replace(/\.[^./\\]+$/, '');
    for (const ext of ['lbl', 'sym', 'vs', 'labels', 'txt']) {
      const sidecar = `${stem}.${ext}`;
      if (sidecar.toLowerCase() === path.toLowerCase()) continue;
      const text = await window.host.readText(sidecar).catch(() => '');
      if (generation !== this.symbolLoadGeneration) return;
      const symbols = parseLabels(text);
      if (!symbols.size) continue;
      for (const [addr, label] of symbols) {
        this.mediaSymbols.set(addr, { label, previous: labels.get(addr) });
        labels.set(addr, label);
      }
      this.debugger.log(`Loaded ${symbols.size} symbols from ${sidecar}`);
      this.debugger.refresh(true);
      return;
    }
  }

  async loadLabelsFile(path?: string, atStartup = false): Promise<number> {
    let text: string;
    if (path) text = await window.host.readText(path);
    else {
      const f = await window.host.openFile({ filters: [{ name: 'Labels', extensions: ['lbl', 'sym', 'vs', 'txt', 'labels'] }, { name: 'All files', extensions: ['*'] }] });
      if (!f) return 0;
      text = new TextDecoder().decode(f.data);
      path = f.path;
    }
    const m = parseLabels(text);
    if (!m.size) throw new Error('No supported labels found in the selected file');
    for (const [a, l] of m) {
      this.mediaSymbols.delete(a);
      this.c64.labels.set(a, l);
    }
    if (atStartup && path) {
      this.settings.ui.symbolPath = path;
      this.persist();
    }
    this.debugger.refresh(true);
    return m.size;
  }

  // ------------------------------------------------------------ frame loop
  private runOneFrame(withAudio: boolean): boolean {
    this.input.poll();
    this.paintJoyKeys();
    if (this.settings.ui.debugger) this.recordBeamState();
    const r = this.c64.runFrame();
    if (this.frameCap) this.captureFrame();
    if (this.pendingFrameHook && this.pendingFrameHook()) this.pendingFrameHook = null;
    this.checkDiskWriteBack();
    this.checkCartSave();
    if (this.c64.frameCount % this.rewindEvery === 0) {
      this.rewind.push(this.c64.saveState());
      if (this.rewind.length > 120) this.rewind.shift();
    }
    this.pushAudio(withAudio);
    this.speedFrames++;
    if (r) { this.onStop(r); return true; }
    return false;
  }

  /** Settings > Audio > Adjust the sound */
  audioFx = new AudioFx();
  private fxGap = false;
  private pushAudio(play: boolean): void {
    const dry = this.c64.takeAudio();
    const recFx = !!this.wavRec && this.settings.audio.fxInRecordings;
    // the effects run only for sound somebody gets; after a gap (warp) no old echo comes back
    const useFx = play || recFx;
    if (useFx && this.fxGap) this.audioFx.clear();
    this.fxGap = !useFx;
    const wet = useFx ? this.audioFx.process(dry.left, dry.right, this.c64.config.sampleRate) : dry;
    const { left, right } = wet;
    if (this.wavRec) {
      const rec = recFx ? wet : dry;
      this.wavRec.add(rec.left, rec.right); // copies, so do it before push() hands the buffers over
      if (this.wavRec.full) { toast(`WAV recording stopped at the ${WAV_MAX_SECONDS / 60} minute limit`, true, 4000); void this.toggleWav(); }
    }
    if (play) this.audio.push(left, right);
  }

  // ------------------------------------------------------------ WAV export
  wavRec: WavRecorder | null = null;
  /** Start recording the audio output, or stop and save it as a .wav. */
  async toggleWav(): Promise<void> {
    if (!this.wavRec) {
      this.wavRec = new WavRecorder(this.c64.config.sampleRate);
      toast(this.running ? 'Recording audio to WAV' : 'Recording audio to WAV - resume the machine to record');
      this.debugger.refresh(true);
      return;
    }
    const rec = this.wavRec;
    this.wavRec = null;
    this.debugger.refresh(true);
    const data = rec.encode();
    if (data.length <= 44) { toast('Nothing but silence was recorded', true); return; }
    const base = (this.sidInfo?.name || this.mediaLabel.replace(/^(Disk|Tape|Program|Cartridge|PRG|SID)\s+/i, '').replace(/\.[a-z0-9]{1,4}$/i, '') || 'c64-audio')
      .replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'c64-audio';
    const p = await window.host.saveFile(`${base}.wav`, data, [{ name: 'WAV audio', extensions: ['wav'] }]);
    if (p) toast(`Saved ${((data.length - 44) / 4 / rec.sampleRate).toFixed(1)} s of audio (${(data.length / 1048576).toFixed(1)} MB)`);
  }

  private tick = (now: number): void => {
    requestAnimationFrame(this.tick);
    const dt = Math.min(100, now - (this.lastTime || now));
    this.lastTime = now;
    if (this.running && !this.ultimate.isOpen) {
      const t0 = performance.now();
      const fps = this.c64.fps;
      const warp = (this.warpActive = this.isWarping());
      if (warp) {
        // run as many frames as fit in the frame budget; only draw every 8th
        const end = performance.now() + 14;
        let n = 0;
        while (performance.now() < end) {
          this.c64.setFastForward(true, (n++ & 7) === 7 || performance.now() > end - 3);
          if (this.runOneFrame(false)) break;
        }
        this.c64.setFastForward(false);
        this.acc = 0;
      } else {
        this.acc += (dt * fps) / 1000;
        // nudge emulation speed to keep the audio buffer near the target latency
        const err = this.audio.bufferedMs - this.settings.audio.latencyMs;
        if (this.audio.ctx?.state === 'running') this.acc -= Math.max(-0.5, Math.min(0.5, err * 0.002));
        let n = Math.floor(this.acc);
        this.acc -= n;
        if (n > 4) { n = 4; this.acc = 0; }
        for (let i = 0; i < n; i++) if (this.runOneFrame(true)) break;
        // on displays faster than 50 Hz some refreshes have no new C64 frame: nothing to draw
        if (!n) { this.emuMs += performance.now() - t0; return this.afterTick(now); }
      }
      this.video.draw(this.c64.vic.framebuffer);
      this.emuMs += performance.now() - t0;
    }
    this.afterTick(now);
  };

  /** Speed readout, status bar and debugger updates of each display refresh. */
  private afterTick(now: number): void {
    if (now - this.speedTime > 1000) {
      this.speedPct = Math.round((this.speedFrames / ((now - this.speedTime) / 1000)) / this.c64.fps * 100);
      if (this.speedFrames) this.msPerFrame = this.emuMs / this.speedFrames;
      this.slowSecs = this.running && !this.warpActive && !this.ultimate.isOpen && this.speedPct < 93 ? this.slowSecs + 1 : 0;
      this.speedFrames = 0; this.speedTime = now; this.emuMs = 0;
    }
    if (now - this.lastStatus > 200) { this.lastStatus = now; this.updateStatus(); }
    if (this.settings.ui.debugger && this.running && now - this.lastUi > 100) { this.lastUi = now; this.debugger.refresh(false); }
    if (this.ultimate.isOpen) this.ultimate.render();
  }

  // ------------------------------------------------------------ status bar
  private paintSidBar(): void {
    const bar = this.sidBar, info = this.sidInfo;
    if (!bar) return;
    bar.hidden = !info;
    if (!info) return;
    const lab = `${this.sidSong + 1} / ${info.songs}`, span = this.sidSongBtn.querySelector('span');
    if (span) { if (span.textContent !== lab) span.textContent = lab; } else this.sidSongBtn.append(h('span', {}, lab));
    this.sidPrevBtn.disabled = this.sidNextBtn.disabled = info.songs <= 1;
  }

  updatePauseUi(): void {
    clear(this.pauseBtn).append(...[btnIcon(this.running ? 'pause' : 'play')]);
    document.getElementById('pause-badge')!.hidden = this.running || !this.c64.hasRoms;
    this.updateStatus();
  }

  updateStatus(): void {
    const st = document.getElementById('st-state')!;
    const warp = this.warpActive;
    st.textContent = !this.c64.hasRoms ? 'NO ROMS' : this.running ? (warp ? 'WARP' : 'RUNNING') : 'PAUSED';
    st.className = 'st-pill ' + (this.running ? (warp ? 'warp' : 'run') : 'pause');
    if (this.freezeBtn) this.freezeBtn.hidden = !this.c64.cart?.canFreeze;
    const media: string[] = [];
    if (this.mediaLabel) media.push(this.mediaLabel);
    if (this.c64.cart) media.push(`Cart: ${this.c64.cart.name || this.c64.cart.typeName}`);
    document.getElementById('st-media')!.textContent = media.join('  ·  ');
    const d = this.c64.drive;
    const drv = document.getElementById('st-drive')!;
    drv.querySelector('i')!.className = 'led' + (d.enabled && d.led ? ' on' : d.enabled && d.motor ? ' motor' : '');
    drv.querySelector('span')!.textContent = d.enabled
      ? `8: ${d.disk ? 'T' + String(Math.floor(d.track)).padStart(2, '0') + (d.halfTrack & 1 ? '.5' : '') : 'empty'}`
      : `8: ${this.c64.vdisk ? 'fast' : 'empty'}`;
    drv.title = d.enabled ? `1541 true drive${d.diskName ? ' — ' + d.diskName : ''}` : 'Fast virtual drive (KERNAL traps)';
    const reuEl = document.getElementById('st-reu')!;
    if (!this.c64.reu) this.reuImage = null;
    reuEl.hidden = !this.c64.reu;
    const reuLab = reuEl.querySelector('.st-reu-btn span');
    if (reuLab) reuLab.textContent = this.reuImage ? 'REU: ' + this.reuImage.name : 'REU';
    const t = this.c64.tape;
    document.getElementById('st-tape')!.textContent = t.tap ? `▣ ${t.playing ? '▶' : '■'} ${String(t.counter).padStart(3, '0')}` : '';
    document.getElementById('st-joy')!.textContent = `J1: ${this.portLabel(1)} | J2: ${this.portLabel(2)}`;
    this.paintJoyKeys();
    const sp = document.getElementById('st-speed')!, slow = this.running && this.slowSecs >= 3;
    sp.textContent = this.running ? `${this.speedPct}%${slow ? ' \u26a0' : ''}` : '';
    sp.classList.toggle('slow', slow);
    sp.title = slow ? slowExplanation(this, this.msPerFrame, 1000 / this.c64.fps, this.engine) : 'Emulation speed';
    // the speed button shows what the CPU runs at now (a program may have changed it through $D030/$D031)
    // (a C128 program does that every frame: just say it's a C128)
    const c128 = this.c64.isC128, mhz = this.c64.cpuMhz, lab = this.speedBtn?.querySelector('span'), speed = c128 ? 'C128' : `${mhz} MHz`;
    if (lab && lab.textContent !== speed) lab.textContent = speed;
    this.speedBtn?.classList.toggle('on', c128 || mhz > 1);
    this.ultimateBtn?.classList.toggle('on', this.ultimateMode);
    this.paintUltimateBadge();
    this.paintSidBar();
    const cfg = this.c64.config;
    document.getElementById('st-model')!.textContent =
      `${cfg.video} · SID ${cfg.sidModel}${cfg.sid2Address ? ' + $' + hex4(cfg.sid2Address) : ''}${cfg.reuSize ? ' · REU ' + (cfg.reuSize >= 1024 ? cfg.reuSize / 1024 + 'MB' : cfg.reuSize + 'K') : ''}${this.c64.isC128 ? ' · C128' : this.c64.cpuMhz > 1 ? ' · ' + this.c64.cpuMhz + 'MHz' : ''}`;
  }
}

/** programs can set the Ultimate's CPU speed (the C128's 2 MHz mode is not that) */
const ultimateTurbo = (t: string): boolean => t === 'registers' || t === 'enableBit';

function btnIcon(name: string): SVGSVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.innerHTML = name === 'pause' ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 5l12 7-12 7z"/>';
  return s;
}

export { MEDIA_EXTENSIONS };

/** where media came from when it was in a .zip / .7z */
interface ArchiveSource {
  gameFs?: MemoryUciFs;
  /** the archive's file name */
  name: string;
  /** its disk images, disk 1 first */
  disks: ArchiveFile[];
  /** the file a disk's changes are written to (beside the archive), undefined when they stay in memory */
  savedPath(disk: string): string | undefined;
}

const REU_FILTERS = [{ name: 'REU image', extensions: ['reu'] }, { name: 'All files', extensions: ['*'] }];

installTooltips();
const app = new App();
(window as any).app = app;
app.start().catch((e) => { console.error(e); toast('Startup failed: ' + e.message, true, 10000); });
