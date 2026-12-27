// Debugger panels, modelled on C64 Debugger / VICE monitor / Retro Debugger:
// CPU + disassembly, memory editor with access highlighting, live memory
// heatmap, CPU history, VICE-style monitor, VIC/sprite/graphics viewers,
// SID scopes, CIA state, 1541 drive CPU and breakpoint management.

import type { App } from '../app';
import { C64 } from '../../core/c64';
import { disassemble, findPrevInstr, hex2, hex4, opLength } from '../../core/disasm';
import { Monitor, disassemblyRange, historyLines, petsciiChar } from '../../core/monitor';
import { type Notes, emptyNotes, lineNote, notesFileName, parseNotes, regionAt } from '../../core/notes';
import { type SourceFormat, dataLine, exportSource, kickLabels, viceLabels } from '../../core/source';
import { diffRuns, findReferences } from '../../core/xref';
import { type SearchTest, type ValueSize, NEEDS_BASELINE, NEEDS_VALUE, allAddresses, filterCandidates, readValue } from '../../core/ramsearch';
import { C64_COLOR_NAMES } from '../../core/palettes';
import { btn, clear, dropdown, h, menuItem, toast } from './dom';
import { SpriteEditor, colourPicker, cssColour, exportMenu, importSprites, inCharRomShadow, vicColours } from './spriteEditor';
import { PaletteEditor } from './paletteEditor';
import type { SpriteColours } from '../../core/sprites';
import type { SpriteSeen } from '../../core/vic';
import { SidRecorder, buildPsid } from '../../core/sidrecord';
import { type EditsSnapshot, PixelEdits, type PixelSpot, type PixelView, locatePixel, viewSize, withSpot } from '../../core/pixedit';

type Tab = { id: string; label: string; render: (el: HTMLElement) => void; update: (full: boolean) => void };

type GfxDecode = 'live' | 'hires' | 'mc' | 'ecm';
const GFX_MODES: [string, string][] = [
  ['charset-vic', 'Charset (current)'], ['charset', 'Charset @ addr'],
  ['screen', 'Screen (current)'], ['screen-addr', 'Screen @ addr'], ['colour', 'Colour RAM ($D800)'],
  ['bitmap-vic', 'Bitmap (current)'], ['bitmap', 'Bitmap @ addr'], ['sprites', 'Sprites @ addr'],
];
/** 3x5 hex digits for the colour RAM view, one row per string, 3 bits each */
const HEX_FONT = ['75557', '26227', '71747', '71317', '55711', '74717', '74757', '71222', '75757', '75717', '25755', '65656', '34443', '65556', '74647', '74644'];

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class DebuggerUI {
  private monitor: Monitor;
  private disasmStart = -1;
  private followPc = true;
  private memAddr = 0x0800;
  private memBank = 'cpu';
  private memPrev = new Uint8Array(0x10000);
  private watches = new Map<number, { size: ValueSize; value: number; previous?: number; cond?: string; frozen?: boolean }>();
  private watchKind: 'write' | 'read' | 'access' = 'write';
  private ramSearch?: { size: ValueSize; snapshot: Uint8Array; candidates: number[]; history: { candidates: number[]; snapshot: Uint8Array }[] };
  private ramMatches?: number[];
  private gfxMode = 'charset-vic';
  private gfxAddr = 0x2000;
  /** screen matrix for Bitmap @ addr; null = the one the VIC shows now */
  private gfxScrAddr: number | null = null;
  private gfxMc = false;
  private gfxDecode: GfxDecode = 'live';
  /** drawing on the charset / screen / bitmap views, straight into RAM: the L and R button's colour (bit value) */
  private gfxDraw = false;
  private gfxPens = [1, 0];
  private gfxZoom = 1;
  private gfxEdits = new PixelEdits();
  private gfxStroke: { button: number; last?: [number, number]; view?: string } | null = null;
  private gfxHover: PixelSpot | null = null;
  /** the edits as they were in each saved state (rewind, quick save) */
  private gfxStates = new WeakMap<object, EditsSnapshot>();
  private gfxKeysBound = false;
  /** sprite sheet preview colours; null = from the VIC registers */
  private sheetCols: Record<keyof SpriteColours, number | null> = { bg: null, mc1: null, spr: null, mc2: null };
  private sheetCount = 64;
  private monOut!: HTMLElement;
  private monHistory: string[] = [];
  private monHistPos = 0;
  private monBusy = false;
  private logBuffer: string[] = [];
  private prevRegs = { a: 0, x: 0, y: 0, s: 0, pc: 0, p: 0 };
  private rightTabs: Tab[] = [];
  private bottomTabs: Tab[] = [];
  private activeRight = 'vic';
  private activeBottom = 'monitor';
  private els: Record<string, HTMLElement> = {};
  scrubBtn!: HTMLButtonElement;

  constructor(private app: App) {
    this.monitor = new Monitor(app.c64, {
      go: () => app.resume(),
      loadFile: (p) => window.host.readFile(p),
      saveFile: (p, d) => window.host.writeFile(p, d),
      loadLabels: (p) => app.loadLabelsFile(p),
      stepInto: () => app.stepInto(),
      stepOver: () => app.stepOver(),
      stepOut: () => app.stepOut(),
      reset: (hard) => app.reset(hard),
      defaultDir: () => app.settings.ui.lastDir,
    });
    // drawing belongs to one program: a reset, or a state of unknown memory, starts its history afresh
    const over = () => { this.gfxStroke = null; };
    app.c64.memoryWatcher = {
      onReset: () => { over(); this.gfxEdits.forget(); },
      onStateSaved: (s) => { this.gfxStates.set(s, this.gfxEdits.snapshot()); },
      onStateLoaded: (s) => { over(); const e = this.gfxStates.get(s); if (e) this.gfxEdits.restore(e); else this.gfxEdits.forget(); },
      onRamLoaded: (addr, length) => this.gfxEdits.drop(addr, length),
    };
    this.buildCpu();
    this.buildDisasm();
    this.rightTabs = [
      { id: 'vic', label: 'VIC', render: (e) => this.renderVic(e), update: () => this.updateVic() },
      { id: 'sprites', label: 'Sprites', render: (e) => this.renderSprites(e), update: () => this.updateSprites() },
      { id: 'gfx', label: 'Graphics', render: (e) => this.renderGfx(e), update: () => this.updateGfx() },
      { id: 'sid', label: 'SID', render: (e) => this.renderSid(e), update: () => this.updateSid() },
      { id: 'cia', label: 'CIA', render: (e) => this.renderCia(e), update: () => this.updateCia() },
      { id: 'drive', label: '1541 & I/O', render: (e) => this.renderDrive(e), update: () => this.updateDrive() },
      { id: 'bps', label: 'Breakpoints', render: (e) => this.renderBps(e), update: (f) => { if (f) this.updateBps(); } },
    ];
    this.bottomTabs = [
      { id: 'monitor', label: 'Monitor', render: (e) => this.renderMonitor(e), update: () => {
        this.els.monPrompt.textContent = this.monitor.prompt;
      } },
      { id: 'memory', label: 'Memory', render: (e) => this.renderMemory(e), update: () => this.updateMemory() },
      { id: 'watch', label: 'Watch', render: (e) => this.renderWatch(e), update: () => this.updateWatch() },
      { id: 'heat', label: 'Memory map', render: (e) => this.renderHeat(e), update: () => this.updateHeat() },
      { id: 'history', label: 'CPU history', render: (e) => this.renderHistory(e), update: () => this.updateHistory() },
      { id: 'notes', label: 'Notes', render: (e) => this.renderNotes(e), update: () => {} },
    ];
    this.buildTabs('panel-right-tabs', this.rightTabs, () => this.activeRight, (id) => (this.activeRight = id));
    this.buildTabs('panel-bottom-tabs', this.bottomTabs, () => this.activeBottom, (id) => (this.activeBottom = id));
    void this.setProgram(undefined);
    window.addEventListener('beforeunload', () => void this.flushNotes());
  }

  log(msg: string): void {
    this.logBuffer.push(msg);
    if (this.monOut) this.appendMon(msg, 'muted');
  }

  // ------------------------------------------------------------------ tabs
  private buildTabs(containerId: string, tabs: Tab[], get: () => string, set: (id: string) => void): void {
    const root = clear(document.getElementById(containerId)!);
    const bar = h('div', { class: 'tabbar' });
    const content = h('div', { class: 'tab-content' });
    const select = (id: string) => {
      set(id);
      bar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.id === id));
      clear(content);
      const t = tabs.find((x) => x.id === id)!;
      t.render(content);
      t.update(true);
    };
    for (const t of tabs) {
      const b = h('button', { onClick: () => select(t.id) }, t.label);
      b.dataset.id = t.id;
      bar.append(b);
    }
    root.append(bar, content);
    select(get());
  }

  refresh(full: boolean): void {
    if (full) { this.paintSidRecord(); this.recTick(); }
    if (!this.app.settings.ui.debugger) return;
    this.updateCpu();
    this.updateDisasm();
    this.rightTabs.find((t) => t.id === this.activeRight)?.update(full);
    this.bottomTabs.find((t) => t.id === this.activeBottom)?.update(full);
    if (this.activeBottom !== 'watch') this.trackWatches();
  }

  /** keeps each watch's previous value current while the Watch tab is hidden */
  private trackWatches(): void {
    const ram = this.app.c64.ram;
    for (const [addr, w] of this.watches) {
      const v = readValue(ram, addr, w.size);
      if (v !== w.value) { w.previous = w.value; w.value = v; }
    }
  }

  // ------------------------------------------------------------------- CPU
  private buildCpu(): void {
    const root = clear(document.getElementById('panel-cpu')!);
    const head = h('div', { class: 'panel-head' }, h('h3', {}, '6510 CPU'), h('span', { class: 'tb-spacer' }),
      h('div', { class: 'dbg-buttons' },
        btn('', { icon: 'play', cls: 'small icon', title: 'Run / pause (F9)', onClick: () => this.app.togglePause() }),
        btn('', { icon: 'step', cls: 'small icon', title: 'Step into (F11)', onClick: () => this.app.stepInto() }),
        btn('', { icon: 'stepover', cls: 'small icon', title: 'Step over (F10)', onClick: () => this.app.stepOver() }),
        btn('', { icon: 'stepout', cls: 'small icon', title: 'Step out (Shift+F11)', onClick: () => this.app.stepOut() }),
        btn('', { icon: 'line', cls: 'small icon', title: 'Run to next raster line', onClick: () => this.app.stepLine() }),
        btn('', { icon: 'frame', cls: 'small icon', title: 'Run one frame', onClick: () => this.app.stepFrame() }),
        this.scrubBtn = btn('', { icon: 'target', cls: 'small icon', title: 'Beam scrub: a crosshair follows the mouse over the screen; left click runs to that beam position, right click goes back to it a frame earlier', onClick: () => this.app.setBeamScrub(!this.app.beamScrub) }),
        btn('1cy', { cls: 'small', title: 'Run one CPU cycle (to next instruction boundary)', onClick: () => this.app.stepCycles(1) })));
    const body = h('div', { class: 'panel-body' });
    this.els.regs = h('div', { class: 'regs' });
    this.els.flags = h('div', { class: 'flags' });
    this.els.cpuMeta = h('div', { class: 'cpu-meta' });
    body.append(h('div', { class: 'row', style: 'gap:18px;align-items:flex-end' }, this.els.regs, this.els.flags), this.els.cpuMeta);
    root.append(head, body);
    this.els.regs.addEventListener('click', (e) => {
      const r = (e.target as HTMLElement).closest<HTMLElement>('[data-reg]')?.dataset.reg;
      if (r) this.editReg(r);
    });
    this.els.flags.addEventListener('click', (e) => {
      const bit = (e.target as HTMLElement).dataset.bit;
      if (bit === undefined) return;
      this.app.c64.cpu.p ^= 1 << +bit;
      this.refresh(true);
    });
  }

  private editReg(r: string): void {
    const cpu = this.app.c64.cpu as any;
    const cur = r === 'pc' ? hex4(cpu.pc) : hex2(r === 'p' ? cpu.p : cpu[r]);
    const v = prompt(`New value for ${r.toUpperCase()} (hex)`, cur);
    if (v === null) return;
    const n = parseInt(v.replace('$', ''), 16);
    if (isNaN(n)) return;
    if (r === 'p') cpu.p = n & 0xff; else if (r === 'pc') cpu.pc = n & 0xffff; else cpu[r] = n & 0xff;
    this.disasmStart = -1;
    this.refresh(true);
  }

  private updateCpu(): void {
    const c = this.app.c64, cpu = c.cpu;
    const regs: [string, string, number][] = [['A', 'a', cpu.a], ['X', 'x', cpu.x], ['Y', 'y', cpu.y], ['SP', 's', cpu.s], ['PC', 'pc', cpu.pc]];
    const pr = this.prevRegs as any;
    this.els.regs.innerHTML = regs.map(([k, key, v]) =>
      `<div class="reg" data-reg="${key}"><span class="k">${k}</span><span class="v${!this.app.running && pr[key] !== v ? ' changed' : ''}">${key === 'pc' ? hex4(v) : hex2(v)}</span></div>`).join('')
      + `<div class="reg"><span class="k">$00</span><span class="v">${hex2(c.cpuPortDir)}</span></div><div class="reg"><span class="k">$01</span><span class="v">${hex2(c.peek(1))}</span></div>`;
    const p = cpu.p;
    this.els.flags.innerHTML = 'NV-BDIZC'.split('').map((f, i) => `<span class="flag${p & (0x80 >> i) ? ' on' : ''}" data-bit="${7 - i}" title="toggle ${f}">${f}</span>`).join('');
    const v = c.vic;
    // fixed-width fields, so a source lighting up (IRQ VIC+CIA1) can't push the next field onto a new line
    const f = (ch: number, html: string) => `<span style="min-width:${ch}ch">${html}</span>`;
    // two fixed rows: timing, then interrupt lines
    this.els.cpuMeta.innerHTML = '<div class="cm-row">' + [
      f(16, `raster <b>${hex4(v.beamLine).slice(1)}</b> (${v.beamLine})`), f(8, `cycle <b>${v.cycle}</b>`), f(12, `frame ${c.frameCount}`),
      f(15, `clk ${c.cycles}`)].join('') + '</div><div class="cm-row">' + [f(16, `IRQ ${cpu.irqLines ? '<b style="color:var(--warn)">' + ['VIC', 'CIA1', 'REU'].filter((_, i) => cpu.irqLines & (1 << i)).join('+') + '</b>' : '-'}`),
      f(6, `NMI ${cpu.nmiLines ? '<b style="color:var(--warn)">on</b>' : '-'}${cpu.jammed ? ' <b style="color:var(--err)">JAMMED</b>' : ''}`),
    ].join('') + '</div>';
    if (!this.app.running) this.prevRegs = { a: cpu.a, x: cpu.x, y: cpu.y, s: cpu.s, pc: cpu.pc, p: cpu.p };
  }

  private breakout(title: string, body: HTMLElement, onClose?: () => void, tall = true): () => void {
    const focus = document.activeElement as HTMLElement | null;
    let observer: ResizeObserver | undefined;
    const close = () => { observer?.disconnect(); back.remove(); onClose?.(); focus?.focus(); };
    const dismiss = btn('Close', { cls: 'small', onClick: close });
    const head = h('div', { class: 'modal-head' }, h('h2', {}, title));
    const modal = h('div', { class: tall ? 'modal debugger-breakout' : 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, head, body);
    const back = h('div', { class: 'modal-back', onMousedown: (e: MouseEvent) => { if (e.target === back) close(); } }, modal);
    back.addEventListener('close', close);
    if (tall) this.makeResizable(modal, head);
    head.append(dismiss);
    document.getElementById('modal-root')!.append(back);
    if (tall) observer = this.placePanel(title, modal);
    dismiss.focus();
    return close;
  }

  /** sizes of the expanded panels by title, as the user left them */
  private panelSizes(): Record<string, [number, number]> {
    try { return JSON.parse(this.app.settings.ui.panelSizes || '{}'); } catch { return {}; }
  }

  /** Maximise button, double-click on the title bar, and dragging the title bar to move the panel */
  private makeResizable(modal: HTMLElement, head: HTMLElement): void {
    const max = btn('Maximise', { cls: 'small', title: 'Fill the window (or double-click the title bar). Drag the bottom-right corner to resize.' });
    const toggle = () => {
      const on = modal.classList.toggle('maximised');
      max.textContent = on ? 'Restore' : 'Maximise';
    };
    max.addEventListener('click', toggle);
    head.append(max);
    head.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button')) toggle(); });
    head.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button') || modal.classList.contains('maximised')) return;
      e.preventDefault();
      const r = modal.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      const move = (m: MouseEvent) => {
        modal.style.left = `${Math.min(innerWidth - 80, Math.max(-r.width + 120, m.clientX - dx))}px`;
        modal.style.top = `${Math.min(innerHeight - 40, Math.max(0, m.clientY - dy))}px`;
      };
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    });
    head.classList.add('movable');
  }

  /** Opens the panel at its remembered size, centred, pinned so resizing grows it right and down; saves new sizes. */
  private placePanel(title: string, modal: HTMLElement): ResizeObserver {
    const saved = this.panelSizes()[title];
    if (saved) {
      modal.style.width = `${Math.min(saved[0], innerWidth * 0.98)}px`;
      modal.style.height = `${Math.min(saved[1], innerHeight * 0.96)}px`;
    }
    const r = modal.getBoundingClientRect();
    modal.style.width = `${r.width}px`;
    modal.style.height = `${r.height}px`;
    modal.style.left = `${Math.max(0, (innerWidth - r.width) / 2)}px`;
    modal.style.top = `${Math.max(0, (innerHeight - r.height) / 2)}px`;
    modal.classList.add('placed');
    const start = `${Math.round(r.width)}x${Math.round(r.height)}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (modal.classList.contains('maximised')) return;
      const w = Math.round(modal.offsetWidth), h = Math.round(modal.offsetHeight);
      if (`${w}x${h}` === start) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const sizes = this.panelSizes();
        sizes[title] = [w, h];
        this.app.settings.ui.panelSizes = JSON.stringify(sizes);
        this.app.persist();
      }, 400);
    });
    observer.observe(modal);
    return observer;
  }

  // -------------------------------------------------------------- disasm
  private buildDisasm(): void {
    const root = clear(document.getElementById('panel-disasm')!);
    const goto = h('input', { class: 'inp hex', placeholder: 'addr', title: 'Go to address (hex or label), Enter' }) as HTMLInputElement;
    goto.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const a = this.parseAddr(goto.value);
      if (a !== undefined) { this.disasmStart = a; this.followPc = false; follow.querySelector('input')!.checked = false; this.updateDisasm(); }
    });
    const follow = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: true, onChange: (e: Event) => { this.followPc = (e.target as HTMLInputElement).checked; this.disasmStart = -1; this.updateDisasm(); } }), 'follow PC');
    const labels = dropdown(btn('Labels', { cls: 'small' }), () => [
      menuItem('Load symbols...', () => void this.chooseSymbols(false)),
      menuItem('Load a symbol file at startup...', () => void this.chooseSymbols(true)),
      this.app.settings.ui.symbolPath ? menuItem('Forget startup symbol file', () => {
        this.app.settings.ui.symbolPath = '';
        this.app.persist();
      }) : null,
      menuItem(`${this.app.settings.ui.autoSymbols ? 'Disable' : 'Enable'} matching symbol files`, () => {
        this.app.setAutoSymbols(!this.app.settings.ui.autoSymbols);
      }),
      menuItem('Export labels as VICE .lbl...', () => void this.exportLabels('vice')),
      menuItem('Export labels as Kick Assembler .sym...', () => void this.exportLabels('kick')),
    ], true);
    const jump = dropdown(btn('Go to', { cls: 'small', title: 'Bookmarks: every address with a note or label in the notes' }), () => {
      const top = this.disasmStart < 0 ? this.app.c64.cpu.pc : this.disasmStart;
      const marks = [...new Set([...this.noteMap.at.keys(), ...this.noteMap.labels.keys()])].sort((x, y) => x - y).slice(0, 80);
      return [
        menuItem(`Bookmark this view ($${hex4(top)})`, () => { this.appendNote(`$${hex4(top)} | bookmark`); toast(`Bookmarked $${hex4(top)}: describe it in Notes`); }),
        menuItem(`References to $${hex4(top)}...`, () => this.showReferences(top)),
        ...marks.map((a) => {
          const text = [this.noteMap.labels.get(a), this.noteMap.at.get(a)].filter(Boolean).join(' · ');
          return menuItem(`$${hex4(a)}  ${text.length > 48 ? text.slice(0, 47) + '…' : text}`, () => this.showInDisasm(a));
        }),
        marks.length ? null : h('div', { class: 'hint', style: 'padding:6px 10px' }, 'No bookmarks yet: add notes like "$C000 | main loop".'),
      ];
    }, true);
    const head = h('div', { class: 'panel-head' }, h('h3', {}, 'Disassembly'), h('span', { class: 'tb-spacer' }), goto, follow,
      jump, labels, btn('Expand', { cls: 'small', onClick: () => this.expandDisassembly() }));
    this.els.follow = follow.querySelector('input')!;
    this.els.disasm = h('div', { class: 'panel-body disasm' });
    root.append(head, this.els.disasm);
    this.els.disasm.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const row = t.closest<HTMLElement>('.dl');
      if (!row?.dataset.addr) return;
      const a = +row.dataset.addr;
      if (t.classList.contains('bp')) { this.app.c64.toggleExecBreakpoint(a); this.refresh(true); }
    });
    this.els.disasm.addEventListener('dblclick', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.dl');
      if (row?.dataset.addr) this.app.runToAddress(+row.dataset.addr);
    });
    this.els.disasm.addEventListener('contextmenu', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.dl');
      if (!row?.dataset.addr) return;
      e.preventDefault();
      if (confirm(`Set PC to $${hex4(+row.dataset.addr)}?`)) { this.app.c64.cpu.pc = +row.dataset.addr; this.refresh(true); }
    });
    this.els.disasm.addEventListener('wheel', (e) => {
      e.preventDefault();
      const c = this.app.c64;
      const peek = (a: number) => c.peek(a);
      let start = this.disasmStart >= 0 ? this.disasmStart : findPrevInstr(peek, c.cpu.pc, 6);
      const n = Math.max(1, Math.round(Math.abs(e.deltaY) / 40));
      for (let i = 0; i < n; i++) start = e.deltaY > 0 ? (start + opLength(peek(start))) & 0xffff : findPrevInstr(peek, start, 1);
      this.disasmStart = start;
      this.followPc = false;
      follow.querySelector('input')!.checked = false;
      this.updateDisasm();
    }, { passive: false });
  }

  private parseAddr(s: string): number | undefined {
    s = s.trim();
    if (!s) return undefined;
    for (const [a, l] of this.app.c64.labels) if (l === s || l === s.replace(/^\./, '')) return a;
    return /^\$?[0-9a-f]{1,4}$/i.test(s) ? parseInt(s.replace(/^\$/, ''), 16) : undefined;
  }

  private async chooseSymbols(atStartup: boolean): Promise<void> {
    try {
      const count = await this.app.loadLabelsFile(undefined, atStartup);
      if (count) toast(`${count} labels loaded`);
    } catch (e) { toast((e as Error).message, true); }
  }

  private expandDisassembly(): void {
    const c = this.app.c64;
    const start = this.disasmStart < 0 ? c.cpu.pc : this.disasmStart;
    const from = h('input', { class: 'inp hex', value: hex4(start), 'aria-label': 'From address' }) as HTMLInputElement;
    const to = h('input', { class: 'inp hex', value: hex4(Math.min(0xffff, start + 0xff)), 'aria-label': 'Through address' }) as HTMLInputElement;
    const code = h('textarea', { class: 'inp disasm-listing', spellcheck: false, wrap: 'off', 'aria-label': 'Disassembly listing (editable)' }) as HTMLTextAreaElement;
    code.spellcheck = false;
    let generated = '', discardArmed = 0;
    const render = () => {
      const first = this.parseAddr(from.value), last = this.parseAddr(to.value);
      if (first === undefined || last === undefined) { toast('Enter a valid start and end address or label', true); return; }
      // edits (renamed addresses and so on) are only thrown away on a second press
      if (code.value !== generated && Date.now() > discardArmed) {
        discardArmed = Date.now() + 4000;
        toast('Your edits to the listing will be replaced: press Disassemble again');
        return;
      }
      generated = code.value = disassemblyRange((a) => c.peek(a), c.labels, first, last, 0x10000, this.noteMap).lines.join('\n');
      code.scrollTop = 0;
      status.textContent = '';
    };
    const copy = async () => {
      const first = code.selectionStart, last = code.selectionEnd;
      const text = first === last ? code.value : code.value.slice(first, last);
      try { await navigator.clipboard.writeText(text); toast(first === last ? 'Listing copied' : 'Selection copied'); }
      catch { code.focus(); if (first === last) code.select(); else code.setSelectionRange(first, last); toast('Press Ctrl+C or Cmd+C to copy'); }
    };
    const saveAs = async () => {
      const name = `disasm-${from.value.replace(/\W/g, '')}-${to.value.replace(/\W/g, '')}.asm`;
      const path = await window.host.saveFile(name, new TextEncoder().encode(code.value.replace(/\n/g, '\r\n') + '\r\n'),
        [{ name: 'Assembly listing', extensions: ['asm', 's', 'txt'] }]);
      if (path) toast('Listing saved');
    };
    // the address of the line the caret is on goes into the notes, ready for a description
    const noteLine = () => {
      const lineStart = code.value.lastIndexOf('\n', code.selectionStart - 1) + 1;
      const line = code.value.slice(lineStart, code.value.indexOf('\n', lineStart) >>> 0);
      const m = line.match(/^\.C:([0-9a-f]{4})/i) ?? line.match(/\$([0-9a-f]{4})/i);
      if (!m) { toast('Put the cursor on a listing line first', true); return; }
      this.appendNote(`$${m[1].toUpperCase()} | `, notesArea);
    };

    const lineAt = (pos: number) => {
      const s0 = code.value.lastIndexOf('\n', pos - 1) + 1;
      return code.value.slice(s0, code.value.indexOf('\n', s0) >>> 0);
    };
    const lineAddr = (line: string) => { const m = line.match(/^\.C:([0-9a-f]{4})/i); return m ? parseInt(m[1], 16) : undefined; };
    const labelLine = () => {
      const a = lineAddr(lineAt(code.selectionStart));
      if (a === undefined) { toast('Put the cursor on a listing line first', true); return; }
      this.appendNote(`$${hex4(a)} .`, notesArea);
    };
    // highlighted lines -> "$start-$end [kind]" (the last line's whole instruction or data line included)
    const markAs = (kind: string) => {
      const first = lineAddr(lineAt(code.selectionStart));
      let lastPos = code.selectionEnd;
      if (lastPos > code.selectionStart && code.value[lastPos - 1] === '\n') lastPos--;
      const last = lineAddr(lineAt(lastPos));
      if (first === undefined || last === undefined || last < first) { toast('Highlight the listing lines to mark first', true); return; }
      const region = regionAt(this.noteMap, last);
      const len = region ? dataLine((x) => c.peek(x), last, region).len : disassemble((x) => c.peek(x), last).len;
      const end = Math.min(0xffff, last + len - 1);
      this.appendNote(`$${hex4(first)}-$${hex4(end)} [${kind}] `, notesArea);
      generated = '';
      code.value = '';
      render();
    };
    const exportAsm = async (format: SourceFormat) => {
      const first = this.parseAddr(from.value), last = this.parseAddr(to.value);
      if (first === undefined || last === undefined || last < first) { toast('Enter a start and end address (end not below start)', true); return; }
      const text = exportSource((a) => c.peek(a), c.labels, this.noteMap, first, last, format);
      const path = await window.host.saveFile(`${hex4(first).toLowerCase()}-${hex4(last).toLowerCase()}.asm`,
        new TextEncoder().encode(text.replace(/\n/g, '\r\n')), [{ name: 'Assembler source', extensions: ['asm', 's'] }]);
      if (path) toast(`Source saved for ${format === 'kickass' ? 'Kick Assembler' : '64tass'}`);
    };

    // ---- find and replace (plain text; optional case and whole-word matching)
    const find = h('input', { class: 'inp find', placeholder: 'Find', 'aria-label': 'Find', spellcheck: false }) as HTMLInputElement;
    const repl = h('input', { class: 'inp find', placeholder: 'Replace with', 'aria-label': 'Replace with', spellcheck: false }) as HTMLInputElement;
    const matchCase = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const wholeWord = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const status = h('span', { class: 'hint find-status' });
    const isWord = (ch?: string) => !!ch && /[A-Za-z0-9_]/.test(ch);
    const matches = (): number[] => {
      const q = find.value;
      if (!q) return [];
      const text = matchCase.checked ? code.value : code.value.toLowerCase();
      const needle = matchCase.checked ? q : q.toLowerCase();
      const out: number[] = [];
      for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) {
        if (wholeWord.checked && (isWord(text[i - 1]) || isWord(text[i + needle.length]))) continue;
        out.push(i);
      }
      return out;
    };
    const select = (i: number) => {
      code.focus();
      code.setSelectionRange(i, i + find.value.length);
      const line = code.value.slice(0, i).split('\n').length - 1;
      const lh = parseFloat(getComputedStyle(code).lineHeight) || 19;
      code.scrollTop = Math.max(0, line * lh - code.clientHeight / 2);
    };
    const go = (dir: 1 | -1) => {
      const all = matches();
      if (!all.length) { status.textContent = find.value ? 'No matches' : ''; return; }
      let k: number;
      if (dir > 0) { k = all.findIndex((i) => i >= code.selectionEnd); if (k < 0) k = 0; }
      else { k = all.length - 1; while (k >= 0 && all[k] >= code.selectionStart) k--; if (k < 0) k = all.length - 1; }
      select(all[k]);
      status.textContent = `${k + 1} of ${all.length}`;
    };
    // typed edits and replacements go through the textarea's own undo (Ctrl+Z)
    const insert = (text: string) => {
      if (!document.execCommand('insertText', false, text)) code.setRangeText(text, code.selectionStart, code.selectionEnd, 'end');
    };
    const replaceOne = () => {
      if (!find.value) return;
      const s0 = code.selectionStart;
      if (code.selectionEnd - s0 === find.value.length && matches().includes(s0)) { code.focus(); insert(repl.value); }
      go(1);
    };
    const replaceAll = () => {
      const all = matches();
      if (!all.length) { status.textContent = find.value ? 'No matches' : ''; return; }
      let out = '', last = 0;
      for (const i of all) { out += code.value.slice(last, i) + repl.value; last = i + find.value.length; }
      out += code.value.slice(last);
      const top = code.scrollTop;
      code.focus(); code.select(); insert(out);
      code.setSelectionRange(0, 0); code.scrollTop = top;
      status.textContent = `Replaced ${all.length}`;
    };
    find.addEventListener('input', () => { const n = matches().length; status.textContent = find.value ? `${n} match${n === 1 ? '' : 'es'}` : ''; });
    find.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } });
    repl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (e.ctrlKey || e.metaKey) replaceAll(); else replaceOne(); } });

    const form = h('form', { class: 'panel-head' }, h('label', {}, 'From ', from), h('label', {}, 'Through ', to),
      h('button', { type: 'submit', class: 'btn small' }, 'Disassemble'),
      btn('Copy', { cls: 'small', title: 'Copy the highlighted text, or the whole listing', onClick: copy }),
      btn('Save as...', { cls: 'small', title: 'Save the listing (with your edits) as a text file', onClick: () => void saveAs() }),
      btn('Note this line', { cls: 'small', title: 'Add the address under the cursor to the notes', onClick: noteLine }),
      btn('Label this line', { cls: 'small', title: 'Name the address under the cursor (adds "$addr ." to the notes)', onClick: labelLine }),
      dropdown(btn('Mark as', { cls: 'small', title: 'Mark the highlighted lines as data (or code again) in the notes' }), () =>
        ([['bytes', 'Bytes'], ['words', 'Words (lo/hi)'], ['text', 'Text'], ['sprite', 'Sprite data'], ['code', 'Code']] as const)
          .map(([kind, label]) => menuItem(label, () => markAs(kind)))),
      btn('References', { cls: 'small', title: 'Instructions that use the address under the cursor (its operand, or the line itself)', onClick: () => {
        const line = lineAt(code.selectionStart), a = lineAddr(line);
        const operand = line.match(/^\.C:[0-9a-f]{4}\s+(?:[0-9a-f]{2} ){1,3}\s*[A-Z]{3} [#(]?\$([0-9a-f]{2,4})/i);
        this.showReferences(operand ? parseInt(operand[1], 16) : a);
      } }),
      dropdown(btn('Export source', { cls: 'small', title: 'Save the range as assembler source that builds the same bytes' }), () => [
        menuItem('Kick Assembler...', () => void exportAsm('kickass')),
        menuItem('64tass...', () => void exportAsm('64tass')),
      ]));
    form.addEventListener('submit', (e) => { e.preventDefault(); render(); });
    form.querySelectorAll('button:not([type=submit])').forEach((b) => ((b as HTMLButtonElement).type = 'button'));
    const findBar = h('div', { class: 'panel-head find-bar' }, find,
      btn('Previous', { cls: 'small', title: 'Shift+Enter or Shift+F3', onClick: () => go(-1) }),
      btn('Next', { cls: 'small', title: 'Enter or F3', onClick: () => go(1) }),
      repl,
      btn('Replace', { cls: 'small', title: 'Replace this match and find the next (Enter)', onClick: replaceOne }),
      btn('Replace all', { cls: 'small', title: 'Ctrl+Enter', onClick: replaceAll }),
      h('label', { class: 'chk' }, matchCase, 'Match case'), h('label', { class: 'chk' }, wholeWord, 'Whole word'), status);

    const notesArea = this.notesEditor();
    const notesPane = h('div', { class: 'notes-pane' },
      h('div', { class: 'notes-head' }, h('h3', {}, 'Notes'), h('span', { class: 'hint notes-program' }, this.notesTitle()),
        btn('Save as...', { cls: 'small', title: 'Export the notes as a text file', onClick: () => void this.exportNotes() })),
      notesArea,
      h('div', { class: 'hint' }, 'Saved automatically for this program. "$0340 | lives" adds a comment, "$0340 .lives" a label, "$C000-$C0FF [bytes]" marks data ([words] [text] [sprite] [code]).'));
    const divider = h('div', { class: 'split-handle', title: 'Drag to resize the notes' });
    const split = h('div', { class: 'disasm-split' }, code, divider, notesPane);
    const notesWidth = (w: number) => {
      const max = Math.max(200, split.clientWidth - 320);
      notesPane.style.flex = `0 0 ${Math.round(Math.min(max, Math.max(180, w)))}px`;
    };
    if (this.app.settings.ui.notesWidth > 0) notesWidth(this.app.settings.ui.notesWidth);
    divider.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const move = (m: MouseEvent) => notesWidth(split.getBoundingClientRect().right - m.clientX - 10);
      const up = () => {
        removeEventListener('mousemove', move); removeEventListener('mouseup', up);
        this.app.settings.ui.notesWidth = Math.round(notesPane.getBoundingClientRect().width);
        this.app.persist();
      };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    });
    divider.addEventListener('dblclick', () => { notesPane.style.flex = ''; this.app.settings.ui.notesWidth = 0; this.app.persist(); });
    const body = h('div', { class: 'debugger-breakout-body' }, form, findBar, split);
    body.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); find.focus(); find.select(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') { e.preventDefault(); repl.focus(); repl.select(); }
      else if (e.key === 'F3') { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
    });
    this.breakout('Disassembly', body, () => this.updateDisasm());
    render();
    code.focus();
  }

  // --------------------------------------------------------------- notes
  // Free text per program, saved in the app's data folder; "$addr | text" lines
  // annotate that address in both disassembly views.
  private notesText = '';
  private noteMap: Notes = emptyNotes();
  /** labels the notes added (".name"), with what they replaced, so edits can take them back */
  private noteLabels = new Map<number, { label: string; previous?: string }>();
  private notesProgram?: string;
  private notesFile = '';
  private notesDirty = false;
  private notesTimer?: ReturnType<typeof setTimeout>;
  private notesLoadGen = 0;
  private notesViews = new Set<HTMLTextAreaElement>();

  /** switches the notes to those of a newly loaded program (saving the old ones first) */
  /** the last setProgram, so watches added for a new program aren't wiped by its loading */
  private programReady: Promise<void> = Promise.resolve();

  setProgram(path?: string): Promise<void> {
    this.programReady = this.loadProgram(path);
    return this.programReady;
  }

  /** Watches a program asks for (EMUL8R BASIC "watch"); they're not saved with the notes. */
  async addProgramWatches(list: { addr: number; size: 1 | 2; name: string }[]): Promise<void> {
    await this.programReady;
    for (const w of list) {
      const old = this.watches.get(w.addr);
      if (!old || old.size !== w.size) this.watches.set(w.addr, { size: w.size, value: readValue(this.app.c64.ram, w.addr, w.size) });
    }
    this.renderWatchRows();
  }

  private async loadProgram(path?: string): Promise<void> {
    if (this.notesFile && path === this.notesProgram) return;
    await this.flushNotes();
    this.notesProgram = path;
    const gen = ++this.notesLoadGen;
    const file = `${await window.host.userDataDir()}/notes/${notesFileName(path)}`;
    const text = await window.host.readText(file).catch(() => '');
    if (gen !== this.notesLoadGen) return;
    this.notesFile = file;
    this.setNotes(text, false);
    await this.loadWatches();
    for (const el of document.querySelectorAll('.notes-program')) el.textContent = this.notesTitle();
  }

  private notesTitle(): string {
    return this.notesProgram ? (this.notesProgram.split(/[\\/]/).pop() ?? '') : 'no program loaded';
  }

  private setNotes(text: string, edited: boolean, from?: HTMLTextAreaElement): void {
    this.notesText = text;
    this.noteMap = parseNotes(text);
    this.applyNoteLabels();
    for (const v of this.notesViews) {
      if (!v.isConnected) { this.notesViews.delete(v); continue; }
      if (v !== from && v.value !== text) v.value = text;
    }
    this.updateDisasm();
    if (!edited) return;
    this.notesDirty = true;
    clearTimeout(this.notesTimer);
    this.notesTimer = setTimeout(() => void this.flushNotes(), 700);
  }

  private applyNoteLabels(): void {
    const labels = this.app.c64.labels;
    for (const [addr, { label, previous }] of this.noteLabels) {
      if (labels.get(addr) !== label) continue;
      if (previous === undefined) labels.delete(addr); else labels.set(addr, previous);
    }
    this.noteLabels.clear();
    for (const [addr, label] of this.noteMap.labels) {
      this.noteLabels.set(addr, { label, previous: labels.get(addr) });
      labels.set(addr, label);
    }
  }

  private async exportLabels(kind: 'vice' | 'kick'): Promise<void> {
    const labels = this.app.c64.labels;
    if (!labels.size) { toast('No labels to export yet', true); return; }
    const stem = (this.notesProgram?.split(/[\\/]/).pop() ?? 'labels').replace(/\.[^.]+$/, '');
    const text = kind === 'vice' ? viceLabels(labels) : kickLabels(labels);
    const path = await window.host.saveFile(`${stem}.${kind === 'vice' ? 'lbl' : 'sym'}`, new TextEncoder().encode(text),
      [{ name: kind === 'vice' ? 'VICE labels' : 'Kick Assembler symbols', extensions: [kind === 'vice' ? 'lbl' : 'sym'] }]);
    if (path) toast(`${labels.size} labels saved`);
  }

  async flushNotes(): Promise<void> {
    clearTimeout(this.notesTimer);
    if (!this.notesDirty || !this.notesFile) return;
    this.notesDirty = false;
    try { await window.host.writeFile(this.notesFile, new TextEncoder().encode(this.notesText)); }
    catch (e) { this.notesDirty = true; toast('Could not save notes: ' + (e as Error).message, true); }
  }

  private notesEditor(): HTMLTextAreaElement {
    const area = h('textarea', { class: 'inp notes-text', spellcheck: false, 'aria-label': 'Notes',
      placeholder: '$0340 .lives possible lives counter\n$C000-$C0FF [sprite] player frames\n$0810 | main loop\n\nAnything else you want to remember.' }) as HTMLTextAreaElement;
    area.spellcheck = false;
    area.value = this.notesText;
    area.addEventListener('input', () => this.setNotes(area.value, true, area));
    area.addEventListener('blur', () => void this.flushNotes());
    // typing here is text, not C64 keys or emulator hotkeys
    area.addEventListener('keydown', (e) => e.stopPropagation());
    area.addEventListener('keyup', (e) => e.stopPropagation());
    this.notesViews.add(area);
    return area;
  }

  private appendNote(prefix: string, area?: HTMLTextAreaElement): void {
    const text = this.notesText;
    const next = text && !text.endsWith('\n') ? `${text}\n${prefix}` : text + prefix;
    this.setNotes(next, true);
    if (!area) return;
    area.focus();
    area.setSelectionRange(next.length, next.length);
    area.scrollTop = area.scrollHeight;
  }

  private async exportNotes(): Promise<void> {
    const stem = (this.notesProgram?.split(/[\\/]/).pop() ?? 'c64').replace(/\.[^.]+$/, '');
    const path = await window.host.saveFile(`${stem}-notes.txt`, new TextEncoder().encode(this.notesText.replace(/\r?\n/g, '\r\n')),
      [{ name: 'Text', extensions: ['txt'] }]);
    if (path) toast('Notes saved');
  }

  private renderNotes(el: HTMLElement): void {
    const area = this.notesEditor();
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Notes'), h('span', { class: 'hint notes-program' }, this.notesTitle()),
      btn('Save as...', { cls: 'small', title: 'Export the notes as a text file', onClick: () => void this.exportNotes() }),
      h('span', { class: 'hint' }, 'saved automatically per program · "$0340 | lives" adds a disassembly comment')),
      h('div', { class: 'panel-body notes-body' }, area));
  }

  private updateDisasm(): void {
    const el = this.els.disasm;
    if (!el) return;
    const c = this.app.c64;
    const peek = (a: number) => c.peek(a);
    const rows = Math.max(3, Math.floor(((el.clientHeight || 400) - 12) / 18));
    const pc = c.cpu.pc;
    let start = this.disasmStart;
    if (this.followPc || start < 0) {
      // keep PC visible; re-anchor when it leaves the window
      if (start < 0 || !this.addrVisible(start, pc, rows > 10 ? rows - 4 : rows - 1)) start = findPrevInstr(peek, pc, Math.min(6, rows >> 2));
      this.disasmStart = start;
    }
    const labels = c.labels;
    const bpAddrs = new Set(c.breakpoints.filter((b) => b.kind === 'exec' && b.enabled && !b.temporary).map((b) => b.start));
    let html = '';
    let a = start;
    for (let i = 0; i < rows; i++) {
      const lab = labels.get(a);
      const region = regionAt(this.noteMap, a);
      if (region) {
        if (lab) html += `<div class="dl labelrow">${esc(lab)}:</div>`;
        const dl = dataLine(peek, a, region);
        const note = this.noteMap.at.get(a);
        html += `<div class="dl data${a === pc ? ' pc' : ''}" data-addr="${a}"><span class="bp"></span><span class="ad">${hex4(a)}</span><span class="by"></span><span class="ins">${esc(dl.text)}</span><span class="cmt">${note ? `<span class="note">; ${esc(note)}</span>` : ''}</span></div>`;
        a = (a + dl.len) & 0xffff;
        continue;
      }
      const d = disassemble(peek, a, (x) => labels.get(x));
      if (lab) html += `<div class="dl labelrow">${esc(lab)}:</div>`;
      const cls = ['dl', a === pc ? 'pc' : '', bpAddrs.has(a) ? 'has-bp' : '', d.illegal ? 'illegal' : '', c.heatEnabled && c.heatExec[a] ? 'heat-x' : ''].join(' ');
      let cmt = '';
      if (a === pc && d.target !== undefined && d.text.match(/^(LDA|LDX|LDY|STA|STX|STY|CMP|BIT|INC|DEC|ADC|SBC|AND|ORA|EOR|LAX|ASL|LSR|ROL|ROR)/)) cmt = `= $${hex2(c.peek(d.target))}`;
      const note = lineNote(this.noteMap, a, d.target);
      if (note) cmt += `${cmt ? '  ' : ''}<span class="note">; ${esc(note)}</span>`;
      html += `<div class="${cls}" data-addr="${a}"><span class="bp">●</span><span class="ad">${hex4(a)}</span><span class="by">${d.bytes.map(hex2).join(' ')}</span><span class="ins">${esc(d.text).replace(/(\$[0-9A-F]{4}|\$[0-9A-F]{2})/, '$1')}</span><span class="cmt">${cmt}</span></div>`;
      a = (a + d.len) & 0xffff;
    }
    el.innerHTML = html;
    // label lines can push it out at the bottom
    const at = this.followPc ? el.querySelector('.dl.pc') : null;
    if (at) el.scrollTop = Math.max(0, at.getBoundingClientRect().bottom - el.getBoundingClientRect().top + el.scrollTop + 6 - el.clientHeight);
  }

  private addrVisible(start: number, pc: number, rows: number): boolean {
    const peek = (x: number) => this.app.c64.peek(x);
    let a = start;
    for (let i = 0; i < rows; i++) { if (a === pc) return true; a = (a + opLength(peek(a))) & 0xffff; }
    return false;
  }

  // ------------------------------------------------------------- monitor
  private renderMonitor(el: HTMLElement): void {
    this.monOut ??= h('div', { class: 'mon-out' });
    const input = h('input', { spellcheck: false, placeholder: 'type a command — "help" for the list' }) as HTMLInputElement;
    const prompt = h('span', {}, this.monitor.prompt);
    el.append(h('div', { class: 'monitor' },
      h('div', { class: 'panel-head' }, h('h3', {}, 'Machine-code monitor'),
        btn('Load / save memory', { cls: 'small', onClick: () => this.openMonitorFiles() })),
      this.monOut, h('div', { class: 'mon-in' }, prompt, input)));
    this.els.monPrompt = prompt;
    this.monOut.scrollTop = this.monOut.scrollHeight;
    if (!this.monOut.childElementCount) {
      this.appendMon('C64EMUL8R monitor — VICE compatible commands. Type "help".', 'muted');
      for (const l of this.logBuffer.slice(-20)) this.appendMon(l, 'muted');
    }
    input.addEventListener('keydown', async (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        if (this.monBusy) return;
        const cmd = input.value;
        input.value = '';
        if (cmd.trim()) { this.monHistory.push(cmd); this.monHistPos = this.monHistory.length; }
        else if (!this.monitor.inAssemblyMode) return;
        this.appendMon(this.monitor.prompt + cmd, 'cmd');
        await this.performMonitorAction(() => this.monitor.exec(cmd));
      } else if (e.key === 'ArrowUp') {
        if (this.monHistPos > 0) input.value = this.monHistory[--this.monHistPos];
        e.preventDefault();
      } else if (e.key === 'ArrowDown') {
        input.value = this.monHistPos < this.monHistory.length - 1 ? this.monHistory[++this.monHistPos] : (this.monHistPos = this.monHistory.length, '');
        e.preventDefault();
      }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
  }

  private async performMonitorAction(action: () => Promise<string>): Promise<void> {
    if (this.monBusy) return;
    this.monBusy = true;
    try {
      if (this.app.running) this.app.pause();
      const result = await action();
      if (result) this.appendMon(result, result.startsWith('ERROR') ? 'err' : '');
    } catch (e) {
      this.appendMon('ERROR: ' + (e as Error).message, 'err');
      toast((e as Error).message, true);
    } finally {
      this.monBusy = false;
      this.els.monPrompt.textContent = this.monitor.prompt;
      this.refresh(true);
    }
  }

  private openMonitorFiles(): void {
    if (this.monBusy) return;
    const bank = h('select', { class: 'inp' });
    for (const [value, label] of [['ram', 'RAM'], ['cpu', 'CPU view'], ['drive', '1541 drive']]) {
      bank.append(h('option', { value }, label));
    }
    bank.value = ['ram', 'cpu', 'drive'].includes(this.monitor.bank) ? this.monitor.bank : 'ram';
    const raw = h('input', { type: 'checkbox' });
    const start = h('input', { class: 'inp hex', placeholder: 'PRG header' });
    const end = h('input', { class: 'inp hex', placeholder: 'end' });
    let close: () => void;
    const transfer = (load: boolean) => {
      const from = this.parseAddr(start.value), through = this.parseAddr(end.value);
      if ((start.value.trim() && from === undefined) || (!load && (from === undefined || through === undefined)) ||
          (load && raw.checked && from === undefined)) {
        toast('Enter the required start and end addresses or labels', true);
        return;
      }
      const binary = raw.checked;
      const selectedBank = bank.value;
      const extension = binary ? 'bin' : 'prg';
      const filters = [{ name: binary ? 'Raw binary' : 'Commodore PRG', extensions: [extension] }];
      close();
      void this.performMonitorAction(async () => {
        this.monitor.bank = selectedBank;
        if (load) {
          const file = await window.host.openFile({ filters: [...filters, { name: 'All files', extensions: ['*'] }] });
          return file ? this.monitor.importSegment(file.data, binary, from) : '';
        }
        const data = this.monitor.exportSegment(from!, through!, binary);
        const path = await window.host.saveFile(`memory-${hex4(from!)}.${extension}`, data, filters);
        return path ? `Saved $${hex4(from!)}-$${hex4(through!)} to ${path} (${selectedBank})` : '';
      });
    };
    close = this.breakout('Load or save memory', h('div', { class: 'modal-page monitor-files' },
      h('div', { class: 'row' }, h('label', {}, 'Memory bank ', bank), h('label', { class: 'chk' }, raw, 'Raw binary')),
      h('div', { class: 'row' }, h('label', {}, 'Start ', start), h('label', {}, 'Save through ', end)),
      h('p', { class: 'hint' }, 'Leave Start blank to load a PRG at its header address. Enter a start address to relocate it.'),
      h('div', { class: 'row' }, btn('Load file...', { onClick: () => transfer(true) }), btn('Save range...', { onClick: () => transfer(false) }))),
      undefined, false);
  }

  private appendMon(text: string, cls: string): void {
    if (!this.monOut) return;
    this.monOut.append(h('div', { class: cls }, text));
    while (this.monOut.childElementCount > 2000) this.monOut.firstChild!.remove();
    this.monOut.scrollTop = this.monOut.scrollHeight;
  }

  // -------------------------------------------------------------- memory
  private renderMemory(el: HTMLElement): void {
    const addr = h('input', { class: 'inp hex', value: hex4(this.memAddr), title: 'Address (hex or label), Enter' }) as HTMLInputElement;
    const offset = h('select', { class: 'inp', 'aria-label': 'Row byte offset' });
    for (let i = 0; i < 16; i++) offset.append(h('option', { value: String(i) }, String(i)));
    const show = (a: number) => {
      this.memAddr = a & 0xffff;
      addr.value = hex4(this.memAddr);
      offset.value = String(this.memAddr & 15);
      this.updateMemory();
    };
    offset.value = String(this.memAddr & 15);
    offset.addEventListener('change', () => show((this.memAddr & 0xfff0) | Number(offset.value)));
    addr.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const a = this.parseAddr(addr.value); if (a !== undefined) show(a); }
    });
    const bank = h('select', { class: 'inp', onChange: () => { this.memBank = bank.value; this.memSnapTaken = false; this.updateMemory(); } }) as HTMLSelectElement;
    for (const [v, l] of [['cpu', 'CPU view'], ['ram', 'RAM'], ['rom', 'ROM'], ['vic', 'VIC bank'], ['drive', '1541 drive']]) {
      const o = h('option', { value: v }, l); if (v === this.memBank) o.selected = true; bank.append(o);
    }
    const quick = h('div', { class: 'row' }, ...[['ZP', 0], ['Stack', 0x100], ['Screen', -1], ['$0801', 0x801], ['$C000', 0xc000], ['I/O', 0xd000]].map(([l, a]) =>
      btn(String(l), { cls: 'small', onClick: () => { show(a === -1 ? this.screenBase() : Number(a)); } })));
    this.els.mem = h('div', { class: 'panel-body mem' });
    const snap = btn('Snapshot', { cls: 'small', title: 'Remember all 64K of RAM now, to compare later', onClick: () => {
      this.memSnapshot = { ram: this.app.c64.ram.slice(), frame: this.app.c64.vic.frame };
      toast('RAM snapshot taken');
    } });
    const compare = btn('Compare', { cls: 'small', title: 'List every RAM byte that differs from the snapshot', onClick: () => this.compareSnapshot((a) => show(a)) });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Memory'), addr, h('label', {}, 'Offset ', offset), bank, quick, snap, compare,
      h('span', { class: 'hint' }, 'click a byte to edit · wheel scrolls')), this.els.mem);
    this.els.mem.addEventListener('wheel', (e) => {
      e.preventDefault();
      show(this.memAddr + (e.deltaY > 0 ? 0x40 : -0x40));
    }, { passive: false });
    this.els.mem.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (!t.dataset.a) return;
      this.editByte(t, +t.dataset.a);
    });
  }

  private screenBase(): number {
    const c = this.app.c64;
    return ((3 - (c.cia2.portAOut() & 3)) << 14) | c.vic.screenAddr();
  }

  private editByte(cell: HTMLElement, a: number): void {
    const inp = h('input', { class: 'mem-edit', value: cell.textContent ?? '', maxLength: 2 }) as HTMLInputElement;
    cell.replaceWith(inp);
    inp.focus(); inp.select();
    let done = false;
    const finish = (next: number) => {
      if (done) return; done = true;
      const v = parseInt(inp.value, 16);
      if (!isNaN(v)) this.app.c64.pokeBank(this.memBank, a, v & 0xff);
      this.updateMemory();
      if (next >= 0) {
        const n = this.els.mem.querySelector<HTMLElement>(`[data-a="${next}"]`);
        if (n) this.editByte(n, next);
      }
    };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finish((a + 1) & 0xffff); }
      else if (e.key === 'Escape') { inp.value = ''; finish(-1); }
    });
    inp.addEventListener('input', () => { if (inp.value.length === 2) finish((a + 1) & 0xffff); });
    inp.addEventListener('blur', () => finish(-1));
  }

  private updateMemory(): void {
    const el = this.els.mem;
    if (!el || !el.isConnected || el.querySelector('.mem-edit')) return;
    const c = this.app.c64;
    const rows = Math.max(4, Math.floor((el.clientHeight || 300) / 18));
    let html = '';
    const heat = c.heatEnabled && this.memBank !== 'drive';
    for (let r = 0; r < rows; r++) {
      const base = (this.memAddr + r * 16) & 0xffff;
      let bytes = '', asc = '';
      for (let i = 0; i < 16; i++) {
        const a = (base + i) & 0xffff;
        const v = c.peekBank(this.memBank, a);
        let cls = 'b';
        if (v !== this.memPrev[a] && !this.app.running) cls += ' chg';
        if (heat) { if (c.heatWrite[a] > 40) cls += ' w'; else if (c.heatExec[a] > 40) cls += ' x'; else if (c.heatRead[a] > 40) cls += ' r'; }
        bytes += `<span class="${cls}" data-a="${a}">${hex2(v)}</span>${i === 7 ? '  ' : ' '}`;
        asc += esc(petsciiChar(v));
      }
      html += `<div class="mrow"><span class="ad">${hex4(base)}</span><span>${bytes}</span><span class="asc">${asc}</span></div>`;
    }
    el.innerHTML = html;
    if (this.app.running || !this.memSnapTaken) {
      for (let a = 0; a < 0x10000; a++) this.memPrev[a] = c.peekBank(this.memBank, a);
      this.memSnapTaken = !this.app.running;
    }
  }
  private memSnapTaken = false;

  private memSnapshot?: { ram: Uint8Array; frame: number };

  /** RAM differences against the snapshot, as runs of changed bytes */
  private compareSnapshot(show: (addr: number) => void): void {
    if (!this.memSnapshot) { toast('Press Snapshot first, then let the program run', true); return; }
    const c = this.app.c64;
    const hideStack = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    const hideScreen = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    const join = h('select', { class: 'inp', 'aria-label': 'Join runs' },
      ...[['0', 'exact runs'], ['4', 'join gaps up to 4'], ['16', 'join gaps up to 16']].map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
    const summary = h('span', { class: 'hint' });
    const list = h('div', { class: 'xref-list' });
    const render = () => {
      const snap = this.memSnapshot!;
      const screen = this.screenBase();
      const skip = (a: number) => (hideStack.checked && a >= 0x100 && a < 0x200) || (hideScreen.checked && a >= screen && a < screen + 1000);
      const runs = diffRuns(snap.ram, c.ram, Number(join.value), skip);
      const bytes = runs.reduce((n, r) => n + r.end - r.start + 1, 0);
      summary.textContent = `${runs.length.toLocaleString()} changed run${runs.length === 1 ? '' : 's'}, ${bytes.toLocaleString()} bytes · snapshot at frame ${snap.frame}, now ${c.vic.frame}`;
      clear(list);
      for (const r of runs.slice(0, 1500)) {
        const n = r.end - r.start + 1;
        const pairs: string[] = [];
        for (let a = r.start; a <= Math.min(r.end, r.start + 7); a++) pairs.push(snap.ram[a] === c.ram[a] ? hex2(c.ram[a]) : `${hex2(snap.ram[a])}→${hex2(c.ram[a])}`);
        const where = n === 1 ? `$${hex4(r.start)}` : `$${hex4(r.start)}-$${hex4(r.end)}`;
        const note = c.labels.get(r.start) ?? this.noteMap.within.get(r.start) ?? '';
        const row = h('div', { class: 'xref diff' }, h('span', { class: 'ad' }, where), h('span', { class: 'kind' }, n === 1 ? '' : `${n} bytes`),
          h('span', { class: 'ins' }, pairs.join(' ') + (n > 8 ? ' …' : '')), h('span', { class: 'cmt' }, note));
        row.title = 'Click to open in the memory view';
        row.addEventListener('click', () => show(r.start));
        if (n <= 2) row.append(btn('Watch', { cls: 'small', onClick: (e: MouseEvent) => { e.stopPropagation(); this.addWatch(r.start, n as ValueSize); toast(`Watching $${hex4(r.start)}`); } }));
        list.append(row);
      }
      if (runs.length > 1500) list.append(h('div', { class: 'hint' }, `…and ${runs.length - 1500} more`));
    };
    for (const el of [hideStack, hideScreen, join]) el.addEventListener('change', render);
    const head = h('div', { class: 'panel-head' },
      btn('Compare again', { cls: 'small', onClick: render }),
      btn('New snapshot', { cls: 'small', title: 'Take the snapshot again from RAM now', onClick: () => { this.memSnapshot = { ram: c.ram.slice(), frame: c.vic.frame }; render(); } }),
      h('label', { class: 'chk' }, hideStack, 'hide stack'), h('label', { class: 'chk' }, hideScreen, 'hide screen RAM'), join, summary);
    this.breakout('RAM changes since the snapshot', h('div', { class: 'debugger-breakout-body' }, head, list));
    render();
  }

  private showInDisasm(addr: number): void {
    this.disasmStart = addr & 0xffff;
    this.followPc = false;
    if (this.els.follow) (this.els.follow as HTMLInputElement).checked = false;
    this.updateDisasm();
  }

  /** Instructions that use an address, real code (seen running) first. */
  private showReferences(start?: number): void {
    const c = this.app.c64;
    const input = h('input', { class: 'inp hex', value: start === undefined ? '' : hex4(start), 'aria-label': 'Address or label' }) as HTMLInputElement;
    const ranOnly = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const summary = h('span', { class: 'hint' });
    const list = h('div', { class: 'xref-list' });
    let lines: string[] = [];
    const run = () => {
      const a = this.parseAddr(input.value);
      if (a === undefined) { toast('Enter an address or label', true); return; }
      const all = findReferences((x) => c.peek(x), a, c.codeMap, this.noteMap);
      const refs = ranOnly.checked ? all.filter((r) => r.executed) : all;
      const ran = all.filter((r) => r.executed).length;
      summary.textContent = `${all.length} found, ${ran} seen running` + (c.codeMap ? '' : ' (open the debugger before running to tell code from data)');
      clear(list);
      lines = [];
      for (const r of refs) {
        const how = r.kind + (r.exact ? '' : r.kind === 'pointer' ? ' (high byte)' : ` +${r.offset} indexed`);
        const note = c.labels.get(r.from) ?? this.noteMap.within.get(r.from) ?? '';
        lines.push(`$${hex4(r.from)}  ${r.text.padEnd(16)} ${how}${r.executed ? '' : '  (not seen running)'}${note ? '  ; ' + note : ''}`);
        const row = h('div', { class: 'xref' + (r.executed ? ' ran' : '') },
          h('span', { class: 'ad' }, '$' + hex4(r.from)), h('span', { class: 'ins' }, r.text), h('span', { class: 'kind' }, how),
          h('span', { class: 'hint' }, r.executed ? 'ran' : 'not seen running'), h('span', { class: 'cmt' }, note));
        row.title = 'Click to show in the disassembly';
        row.addEventListener('click', () => this.showInDisasm(r.from));
        list.append(row);
      }
      if (!refs.length) list.append(h('div', { class: 'hint' }, 'No instruction uses this address directly. It may be reached through a pointer or computed address.'));
    };
    const form = h('form', { class: 'panel-head' }, h('label', {}, 'Address ', input), h('button', { type: 'submit', class: 'btn small' }, 'Find'),
      h('label', { class: 'chk' }, ranOnly, 'only code that ran'),
      btn('Copy list', { cls: 'small', onClick: () => { void navigator.clipboard.writeText(lines.join('\n')).then(() => toast('References copied')); } }), summary);
    form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
    ranOnly.addEventListener('change', run);
    form.querySelectorAll('button:not([type=submit])').forEach((b) => ((b as HTMLButtonElement).type = 'button'));
    this.breakout('References', h('div', { class: 'debugger-breakout-body' }, form, list));
    if (start !== undefined) run(); else input.focus();
  }

  // ------------------------------------------------------------- watches
  private renderWatch(el: HTMLElement): void {
    const addr = h('input', { class: 'inp hex', placeholder: 'addr', 'aria-label': 'Watch address or label' }) as HTMLInputElement;
    const size = h('select', { class: 'inp', 'aria-label': 'Watch size' },
      h('option', { value: '1' }, 'Byte'), h('option', { value: '2' }, 'Word (lo/hi)')) as HTMLSelectElement;
    const kind = h('select', { class: 'inp', 'aria-label': 'Watchpoint access' },
      h('option', { value: 'write' }, 'Write'), h('option', { value: 'read' }, 'Read'), h('option', { value: 'access' }, 'Read or write')) as HTMLSelectElement;
    kind.value = this.watchKind;
    kind.addEventListener('change', () => {
      this.watchKind = kind.value as typeof this.watchKind;
      this.renderWatchRows();
    });
    const form = h('form', { class: 'panel-head' }, h('h3', {}, 'RAM watches'), addr, size,
      h('button', { type: 'submit', class: 'btn small' }, 'Add watch'), h('label', {}, 'Break on ', kind),
      h('span', { class: 'hint' }, 'saved with this program'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const a = this.parseAddr(addr.value);
      if (a === undefined) { toast('Enter a valid watch address or label', true); return; }
      this.addWatch(a, Number(size.value) as ValueSize);
      addr.value = '';
    });
    this.els.watchRows = h('tbody');
    this.els.ramResults = h('div', { class: 'row ram-results' });

    // ---- search
    const sSize = h('select', { class: 'inp', 'aria-label': 'Search value size' },
      h('option', { value: '1' }, 'Byte'), h('option', { value: '2' }, 'Word')) as HTMLSelectElement;
    sSize.value = String(this.ramSearch?.size ?? 1);
    const test = h('select', { class: 'inp', 'aria-label': 'Search test' },
      ...([['equals', 'Equals value'], ['decreased1', 'Decreased by 1'], ['increased1', 'Increased by 1'],
        ['decreasedBy', 'Decreased by value'], ['increasedBy', 'Increased by value'], ['decreased', 'Decreased'],
        ['increased', 'Increased'], ['changed', 'Changed'], ['same', 'Unchanged']] as const)
        .map(([v, l]) => h('option', { value: v }, l))) as HTMLSelectElement;
    test.value = this.searchTest;
    const value = h('input', { class: 'inp hex', placeholder: '3 or $03', 'aria-label': 'Search value (decimal, or $hex)', style: 'text-transform:none' }) as HTMLInputElement;
    value.value = this.searchValue;
    const sync = () => {
      this.searchTest = test.value as SearchTest;
      this.searchValue = value.value;
      value.disabled = !NEEDS_VALUE.has(this.searchTest);
    };
    test.addEventListener('change', sync);
    value.addEventListener('input', sync);
    sync();
    const newSearch = () => {
      this.ramSearch = { size: Number(sSize.value) as ValueSize, snapshot: this.app.c64.ram.slice(), candidates: allAddresses(Number(sSize.value) as ValueSize), history: [] };
      this.ramMatches = undefined;
      this.renderRamMatches();
    };
    sSize.addEventListener('change', newSearch);
    this.els.ramCompare = btn('Filter', { cls: 'small', title: 'Keep only the addresses that pass the test (Enter in the value box)', onClick: () => this.filterRam() });
    this.els.ramUndo = btn('Undo filter', { cls: 'small', onClick: () => {
      const s = this.ramSearch, prev = s?.history.pop();
      if (!s || !prev) return;
      s.candidates = prev.candidates; s.snapshot = prev.snapshot;
      this.ramMatches = s.history.length ? s.candidates : undefined;
      this.renderRamMatches();
    } });
    value.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') this.filterRam(); });
    el.append(form, h('div', { class: 'panel-body' },
      h('table', { class: 'kv watch-table' }, h('thead', {},
        h('tr', {}, ...['Address', 'Label / note', 'Size', 'Value', 'Previous', 'Freeze', 'CPU watchpoint', ''].map((label) => h('th', {}, label)))),
        this.els.watchRows),
      h('div', { class: 'sect-title' }, 'Find RAM values'),
      h('div', { class: 'row' }, btn('New search', { cls: 'small', title: 'Start again from all addresses, taking a snapshot now', onClick: newSearch }),
        sSize, test, value, this.els.ramCompare, this.els.ramUndo),
      this.els.ramResults));
    this.renderWatchRows();
    this.renderRamMatches();
  }

  private searchTest: SearchTest = 'decreased1';
  private searchValue = '';

  private addWatch(addr: number, size: ValueSize = 1): void {
    const old = this.watches.get(addr);
    if (!old || old.size !== size) this.watches.set(addr, { size, value: readValue(this.app.c64.ram, addr, size) });
    this.renderWatchRows();
    void this.saveWatches();
  }

  /** the watch's own CPU watchpoint (same access kind and bytes; its condition may differ) */
  private watchpoint(addr: number, size: ValueSize) {
    const end = (addr + size - 1) & 0xffff;
    return this.app.c64.breakpoints.find((b) =>
      !b.temporary && b.kind === this.watchKind && b.start === addr && b.end === end);
  }

  /** frozen watches hold their bytes in the core's freeze table */
  private syncFreeze(addr: number, w: { size: ValueSize; value: number; frozen?: boolean }): void {
    const f = this.app.c64.freezes;
    for (let i = 0; i < w.size; i++) {
      const a = (addr + i) & 0xffff;
      if (w.frozen) { const v = (w.value >> (8 * i)) & 0xff; f.set(a, v); this.app.c64.ram[a] = v; } else f.delete(a);
    }
  }

  private renderWatchRows(): void {
    if (!this.els.watchRows?.isConnected) return;
    const rows = clear(this.els.watchRows);
    const c = this.app.c64;
    for (const [addr, w] of this.watches) {
      const toggle = btn('Add', { cls: 'small', onClick: () => {
        const bp = this.watchpoint(addr, w.size);
        if (bp?.enabled) c.removeBreakpoint(bp.id);
        else if (bp) { bp.enabled = true; bp.condition = w.cond || undefined; c.rebuildBpFlags(); }
        else c.addBreakpoint(this.watchKind, addr, (addr + w.size - 1) & 0xffff, w.cond || undefined);
        this.updateWatch();
      } });
      // "break if": the watchpoint only stops when this holds (V = the value read or written)
      const cond = h('input', { class: 'inp cond', placeholder: 'V==0', value: w.cond ?? '', spellcheck: false,
        title: 'Stop only when this is true. V is the byte read or written; also A X Y SP P PC RL(raster) CY(cycle), @addr. Join with &&. Hex as $FF.' }) as HTMLInputElement;
      const applyCond = () => {
        const text = cond.value.trim();
        const bad = text ? C64.conditionError(text) : undefined;
        cond.classList.toggle('bad', !!bad);
        if (bad) { toast(`Condition not understood: "${bad}" (try V==0, V<$03, A==$20 && RL>100)`, true); return; }
        w.cond = text || undefined;
        const bp = this.watchpoint(addr, w.size);
        if (bp) bp.condition = w.cond;
        void this.saveWatches();
      };
      cond.addEventListener('change', applyCond);
      cond.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') cond.blur(); });
      cond.addEventListener('keyup', (e) => e.stopPropagation());
      const freeze = h('input', { type: 'checkbox', checked: !!w.frozen, title: 'Hold this value: written back every frame (like a trainer)' }) as HTMLInputElement;
      freeze.addEventListener('change', () => {
        w.frozen = freeze.checked;
        w.value = readValue(c.ram, addr, w.size);
        this.syncFreeze(addr, w);
        void this.saveWatches();
      });
      const value = h('td', { class: 'watch-value', title: 'Click to change the value in RAM' });
      value.addEventListener('click', () => this.editWatchValue(addr, w, value));
      rows.append(h('tr', { 'data-addr': addr },
        h('td', {}, '$' + hex4(addr)), h('td'), h('td', {}, w.size === 2 ? 'word' : 'byte'), value, h('td'),
        h('td', {}, h('label', { class: 'chk' }, freeze, 'freeze')),
        h('td', {}, toggle, ' if ', cond),
        h('td', {}, btn('Refs', { cls: 'small', title: 'Instructions that use this address', onClick: () => this.showReferences(addr) }), ' ', btn('Remove watch', { cls: 'small', onClick: () => {
          w.frozen = false;
          this.syncFreeze(addr, w);
          this.watches.delete(addr);
          this.renderWatchRows();
          void this.saveWatches();
        } }))));
    }
    if (!this.watches.size) rows.append(h('tr', {}, h('td', { colspan: '8', class: 'hint' }, 'No watches yet: add an address above, or a search match below.')));
    this.updateWatch();
  }

  /** in-place editor for a watch value: decimal or $hex, written to RAM (and to the freeze) */
  private editWatchValue(addr: number, w: { size: ValueSize; value: number; frozen?: boolean }, cell: HTMLElement): void {
    if (cell.querySelector('input')) return;
    const input = h('input', { class: 'inp hex', value: w.size === 2 ? '$' + hex4(w.value) : '$' + hex2(w.value), style: 'text-transform:none;width:80px' }) as HTMLInputElement;
    clear(cell).append(input);
    input.focus(); input.select();
    const done = (save: boolean) => {
      if (save) {
        const t = input.value.trim();
        const v = /^\$[0-9a-f]+$/i.test(t) ? parseInt(t.slice(1), 16) : /^\d+$/.test(t) ? parseInt(t, 10) : NaN;
        if (isNaN(v) || v > (w.size === 2 ? 0xffff : 0xff)) { toast(`Enter 0-${w.size === 2 ? '65535' : '255'} or $hex`, true); return; }
        const ram = this.app.c64.ram;
        ram[addr] = v & 0xff;
        if (w.size === 2) ram[(addr + 1) & 0xffff] = v >> 8;
        w.value = v;
        if (w.frozen) this.syncFreeze(addr, w);
      }
      cell.textContent = this.watchText(w.value, w.size);
      this.refresh(true);
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('blur', () => { if (input.isConnected) done(false); });
  }

  private heldValue(addr: number, size: ValueSize): number | undefined {
    const f = this.app.c64.freezes, lo = f.get(addr);
    if (lo === undefined) return undefined;
    return size === 1 ? lo : lo | ((f.get((addr + 1) & 0xffff) ?? 0) << 8);
  }

  /** "$03 (3)" or "$1234 (4660)" */
  private watchText(v: number | undefined, size: ValueSize): string {
    return v === undefined ? '' : `$${size === 2 ? hex4(v) : hex2(v)} (${v})`;
  }

  private updateWatch(): void {
    if (!this.els.watchRows) return;
    this.trackWatches();
    const c = this.app.c64;
    for (const row of this.els.watchRows.querySelectorAll<HTMLTableRowElement>('tr[data-addr]')) {
      const addr = Number(row.dataset.addr), watch = this.watches.get(addr);
      if (!watch) continue;
      row.cells[1].textContent = c.labels.get(addr) ?? this.noteMap.within.get(addr) ?? '';
      if (!row.cells[3].querySelector('input')) {
        // a frozen value is put back at the end of each frame; stopped mid-frame it can differ
        const held = watch.frozen ? this.heldValue(addr, watch.size) : undefined;
        row.cells[3].textContent = this.watchText(watch.value, watch.size) +
          (held === undefined ? '' : held === watch.value ? ' ❄' : ` ❄ held at ${this.watchText(held, watch.size)} each frame`);
      }
      row.cells[4].textContent = this.watchText(watch.previous, watch.size);
      const bp = this.watchpoint(addr, watch.size);
      row.cells[6].firstElementChild!.textContent = bp?.enabled ? 'Remove' : bp ? 'Enable' : 'Add';
    }
  }

  private filterRam(): void {
    const ram = this.app.c64.ram, t = this.searchTest;
    let n = 0;
    if (NEEDS_VALUE.has(t)) {
      const v = this.searchValue.trim();
      const parsed = /^\$[0-9a-f]+$/i.test(v) ? parseInt(v.slice(1), 16) : /^\d+$/.test(v) ? parseInt(v, 10) : NaN;
      if (isNaN(parsed)) { toast('Enter a value: decimal (3) or hex ($03)', true); return; }
      n = parsed;
    }
    // "equals" works without a baseline: start a search on the spot
    if (!this.ramSearch) {
      if (NEEDS_BASELINE.has(t)) { toast('Press New search first, then let the value change', true); return; }
      this.ramSearch = { size: 1, snapshot: ram.slice(), candidates: allAddresses(1), history: [] };
    }
    const s = this.ramSearch;
    s.history.push({ candidates: s.candidates, snapshot: s.snapshot.slice() });
    if (s.history.length > 20) s.history.shift();
    s.candidates = filterCandidates(ram, s.snapshot, s.candidates, t, s.size, n);
    s.snapshot.set(ram);
    this.ramMatches = s.candidates;
    this.renderRamMatches();
  }

  private renderRamMatches(): void {
    const el = this.els.ramResults;
    if (!el?.isConnected) return;
    clear(el);
    const s = this.ramSearch;
    (this.els.ramUndo as HTMLButtonElement).disabled = !s?.history.length;
    const matches = this.ramMatches;
    if (!matches) {
      el.textContent = s ? `Searching ${s.size === 2 ? 'words' : 'bytes'}: play until the value changes, then filter.`
        : 'Press New search, play until the value changes (lose a life), then filter with Decreased by 1. Or filter on Equals value straight away.';
      return;
    }
    const limit = 100, ram = this.app.c64.ram, size = s?.size ?? 1;
    el.append(h('span', { class: 'hint' },
      `${matches.length.toLocaleString()} match${matches.length === 1 ? '' : 'es'}${matches.length > limit ? ' (first 100 shown)' : ''}`));
    for (const a of matches.slice(0, limit)) {
      el.append(btn(`$${hex4(a)} = ${readValue(ram, a, size)}`, { cls: 'small', title: 'Add to RAM watches', onClick: () => this.addWatch(a, size) }));
    }
    if (matches.length > 1 && matches.length <= 16) {
      el.append(btn('Watch all', { cls: 'small', onClick: () => { for (const a of matches) this.addWatch(a, size); } }));
    }
  }

  // watches are saved beside the notes, per program
  private watchFile(): string { return this.notesFile.replace(/\.txt$/, '.watches.json'); }

  private async loadWatches(): Promise<void> {
    // the previous program's frozen bytes are let go
    for (const [addr, w] of this.watches) if (w.frozen) this.syncFreeze(addr, { ...w, frozen: false });
    this.watches.clear();
    const text = await window.host.readText(this.watchFile()).catch(() => '');
    try {
      for (const w of JSON.parse(text || '[]') as { addr: number; size: ValueSize; cond?: string; frozen?: number }[]) {
        if (Number.isInteger(w.addr) && w.addr >= 0 && w.addr <= 0xffff) {
          const size: ValueSize = w.size === 2 ? 2 : 1;
          const frozen = typeof w.frozen === 'number';
          const entry = { size, value: frozen ? w.frozen! : readValue(this.app.c64.ram, w.addr, size), cond: typeof w.cond === 'string' ? w.cond : undefined, frozen };
          this.watches.set(w.addr, entry);
          if (frozen) this.syncFreeze(w.addr, entry);
        }
      }
    } catch { /* a damaged file just gives no watches */ }
    this.renderWatchRows();
  }

  private async saveWatches(): Promise<void> {
    if (!this.notesFile) return;
    const list = [...this.watches].map(([addr, w]) => ({ addr, size: w.size, ...(w.cond ? { cond: w.cond } : {}), ...(w.frozen ? { frozen: this.heldValue(addr, w.size) ?? w.value } : {}) }));
    try { await window.host.writeFile(this.watchFile(), new TextEncoder().encode(JSON.stringify(list, null, 1))); }
    catch (e) { toast('Could not save watches: ' + (e as Error).message, true); }
  }

  // ------------------------------------------------------------- heatmap
  private renderHeat(el: HTMLElement): void {
    const c = this.app.c64;
    const canvas = h('canvas', { width: 256, height: 256, title: 'Each pixel is one address ($0000 top-left, rows of 256 bytes). Click to inspect.' }) as HTMLCanvasElement;
    const info = h('div', { class: 'mono muted', style: 'font-size:12px' });
    const enable = h('label', { class: 'chk' }, h('input', {
      type: 'checkbox', checked: this.app.settings.ui.heatmap,
      onChange: (e: Event) => { this.app.settings.ui.heatmap = (e.target as HTMLInputElement).checked; c.heatEnabled = this.app.settings.ui.heatmap; this.app.persist(); },
    }), 'record accesses');
    const hoveredAddress = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = Math.min(255, Math.max(0, Math.floor((e.clientX - r.left) * 256 / r.width)));
      const y = Math.min(255, Math.max(0, Math.floor((e.clientY - r.top) * 256 / r.height)));
      return (y << 8) | x;
    };
    const heatwrap = h('div', { class: 'heatwrap' }, canvas, info);
    let close: (() => void) | undefined;
    const expand = () => {
      const box = h('div', { class: 'heat-expanded' }, canvas, info);
      // the map stays square and as large as the panel allows
      const fit = new ResizeObserver(() => {
        const side = Math.max(128, Math.floor(Math.min(box.clientWidth - 24, box.clientHeight - info.offsetHeight - 32)));
        canvas.style.width = canvas.style.height = `${side}px`;
      });
      fit.observe(box);
      close = this.breakout('Live memory map', box, () => {
        fit.disconnect();
        canvas.style.width = canvas.style.height = '';
        heatwrap.append(canvas, info);
        close = undefined;
      });
    };
    canvas.addEventListener('mousemove', (e) => {
      const a = hoveredAddress(e);
      info.textContent = `$${hex4(a)}  RAM $${hex2(c.ram[a])}  ${c.labels.get(a) ?? ''}`;
    });
    canvas.addEventListener('click', (e) => {
      this.memAddr = hoveredAddress(e);
      this.memBank = 'ram';
      this.memSnapTaken = false;
      close?.();
      this.activeBottom = 'memory';
      this.buildTabs('panel-bottom-tabs', this.bottomTabs, () => this.activeBottom, (id) => (this.activeBottom = id));
    });
    this.els.heat = canvas;
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Live memory map'), enable, btn('Expand', { cls: 'small', onClick: expand }),
      h('span', { class: 'legend hint' }, h('i', { style: 'background:var(--read)' }), 'read ', h('i', { style: 'background:var(--write)' }), 'write ', h('i', { style: 'background:var(--exec)' }), 'execute')),
      h('div', { class: 'panel-body' }, heatwrap));
  }

  private updateHeat(): void {
    const cv = this.els.heat as HTMLCanvasElement;
    if (!cv?.isConnected) return;
    const c = this.app.c64;
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(256, 256);
    const d = new Uint32Array(img.data.buffer);
    for (let a = 0; a < 0x10000; a++) {
      const v = c.ram[a] >> 3;
      const r = Math.min(255, v + c.heatWrite[a]);
      const g = Math.min(255, v + c.heatExec[a]);
      const b = Math.min(255, v + c.heatRead[a]);
      d[a] = 0xff000000 | (b << 16) | (g << 8) | r;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ------------------------------------------------------------- history
  private renderHistory(el: HTMLElement): void {
    const c = this.app.c64;
    const enable = h('label', { class: 'chk' }, h('input', {
      type: 'checkbox', checked: this.app.settings.ui.history,
      onChange: (e: Event) => { this.app.settings.ui.history = (e.target as HTMLInputElement).checked; c.historyEnabled = this.app.settings.ui.history; this.app.persist(); },
    }), 'record');
    this.els.hist = h('div', { class: 'panel-body mem' });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'CPU history (last 4096 instructions)'), enable,
      h('span', { class: 'hint' }, 'newest at the bottom · registers before execution · raster line/cycle')), this.els.hist);
  }
  private updateHistory(): void {
    const el = this.els.hist;
    if (!el?.isConnected) return;
    const c = this.app.c64;
    if (!c.historyEnabled) { el.textContent = 'History recording is off.'; return; }
    const n = this.app.running ? 40 : Math.min(c.historyCount, 400);
    el.textContent = historyLines(c, n).join('\n');
    el.scrollTop = el.scrollHeight;
  }

  // ----------------------------------------------------------------- VIC
  private renderVic(el: HTMLElement): void {
    this.els.vic = h('div', { class: 'panel-body' });
    // double-click a colour swatch: edit its RGB in the palette editor
    this.els.vic.addEventListener('dblclick', (e) => {
      const sw = (e.target as HTMLElement).closest<HTMLElement>('.swatch[data-c]');
      if (sw) PaletteEditor.open(this.app, Number(sw.dataset.c));
    });
    const showSpr = h('label', { class: 'chk' }, h('input', { type: 'checkbox', 'data-vis': 'sprites', checked: this.app.c64.vic.showSprites, onChange: (e: Event) => this.app.setSpritesVisible((e.target as HTMLInputElement).checked) }), 'sprites');
    const showBg = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: this.app.c64.vic.showBackground, onChange: (e: Event) => (this.app.c64.vic.showBackground = (e.target as HTMLInputElement).checked) }), 'graphics');
    const rl = h('input', { class: 'inp hex', placeholder: 'line' }) as HTMLInputElement;
    rl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        const n = rl.value.startsWith('$') ? parseInt(rl.value.slice(1), 16) : parseInt(rl.value, 10);
        if (!isNaN(n)) { this.app.c64.addBreakpoint('raster', n); toast(`Raster breakpoint at line ${n}`); rl.value = ''; }
      }
    });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'VIC-II'), btn('Palette…', { cls: 'small', title: 'Edit the 16 colours as RGB', onClick: () => PaletteEditor.toggle(this.app) }), h('span', { class: 'tb-spacer' }), 'show:', showSpr, showBg, h('span', { class: 'hint' }, 'break at line'), rl), this.els.vic);
  }

  private sw(i: number): string {
    const pal = this.app.palettes[this.app.settings.video.palette] ?? [];
    return `<span class="swatch" data-c="${i & 15}" style="background:#${pal[i & 15]}" title="${C64_COLOR_NAMES[i & 15]} (double-click to edit its RGB)"></span> ${i & 15}`;
  }

  private updateVic(): void {
    const el = this.els.vic;
    if (!el?.isConnected) return;
    const c = this.app.c64, v = c.vic, r = v.regs;
    const bank = (3 - (c.cia2.portAOut() & 3)) << 14;
    const ecm = r[0x11] & 0x40, bmm = r[0x11] & 0x20, mcm = r[0x16] & 0x10;
    const mode = ['Standard text', 'Multicolor text', 'Hires bitmap', 'Multicolor bitmap', 'ECM text', 'Invalid (ECM+MC)', 'Invalid (ECM+BMM)', 'Invalid (ECM+BMM+MC)'][(ecm ? 4 : 0) | (bmm ? 2 : 0) | (mcm ? 1 : 0)];
    const rows: [string, string][] = [
      ['Mode', `<b>${mode}</b>`],
      ['Raster / cycle', `${v.beamLine} ($${hex4(v.beamLine).slice(1)}) / ${v.cycle}   IRQ at ${v.rasterCompare}`],
      ['Bank', `$${hex4(bank)}–$${hex4(bank + 0x3fff)}`],
      ['Screen', `$${hex4(bank + v.screenAddr())}`],
      [bmm ? 'Bitmap' : 'Charset', bmm ? `$${hex4(bank + v.bitmapAddr())}` : `$${hex4(bank + v.charAddr())}${(bank & 0x4000) === 0 && (v.charAddr() & 0x3000) === 0x1000 ? ' (char ROM)' : ''}`],
      ['$D011 / $D016', `$${hex2(r[0x11])} / $${hex2(r[0x16])} — DEN ${r[0x11] & 0x10 ? 1 : 0} RSEL ${r[0x11] & 8 ? 25 : 24} CSEL ${r[0x16] & 8 ? 40 : 38} YSCR ${r[0x11] & 7} XSCR ${r[0x16] & 7}`],
      ['$D018', `$${hex2(r[0x18])}`],
      ['IRQ flags / mask', `$${hex2(v.irqFlags)} / $${hex2(r[0x1a])} ${v.irqOut ? '<b style="color:var(--warn)">IRQ</b>' : ''} (raster ${r[0x1a] & 1 ? '✓' : '·'} spr-bg ${r[0x1a] & 2 ? '✓' : '·'} spr-spr ${r[0x1a] & 4 ? '✓' : '·'})`],
      ['Border', this.sw(r[0x20])],
      ['Background 0–3', `${this.sw(r[0x21])} &nbsp; ${this.sw(r[0x22])} &nbsp; ${this.sw(r[0x23])} &nbsp; ${this.sw(r[0x24])}`],
      ['Sprite MC 0 / 1', `${this.sw(r[0x25])} &nbsp; ${this.sw(r[0x26])}`],
      ['Sprites on', `$${hex2(r[0x15])}  DMA $${hex2(v.spriteDmaMask())}  collisions spr $${hex2(v.spSpriteColl)} bg $${hex2(v.spBgColl)}`],
      ['Badline / BA', `${v.badline ? 'yes' : 'no'} / ${v.ba ? 'low (CPU stalled)' : 'high'}   display ${v.displayState ? 'on' : 'idle'}  VC ${v.vc} RC ${v.rc}`],
    ];
    el.innerHTML = `<table class="kv">${rows.map(([k, val]) => `<tr><th>${k}</th><td>${val}</td></tr>`).join('')}</table>`;
  }

  // ------------------------------------------------------------- sprites
  private renderSprites(el: HTMLElement): void {
    this.els.sprites = h('div', { class: 'sprites' });
    const bounds = h('label', { class: 'chk' }, h('input', {
      type: 'checkbox', checked: this.app.settings.ui.spriteBounds,
      onChange: (e: Event) => {
        this.app.settings.ui.spriteBounds = (e.target as HTMLInputElement).checked;
        this.app.applySpriteBounds();
        this.app.persist();
      },
    }), 'Screen outlines');
    bounds.title = 'Shows sprite bounds from the last traced frame. Move over the screen to filter by raster row.';
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Sprites'), bounds,
      h('span', { class: 'hint', title: 'Recorded as the VIC fetched them, so split screens and multiplexers show what was really on screen' }, 'as displayed last frame · click one to edit')),
      h('div', { class: 'panel-body' }, this.els.sprites));
  }

  private sprItems: (SpriteSeen & { off?: boolean })[] = [];

  /** Every sprite the VIC displayed last frame, then the hardware sprites it didn't show. */
  private spriteItems(): (SpriteSeen & { off?: boolean })[] {
    const c = this.app.c64, v = c.vic, r = v.regs;
    const items: (SpriteSeen & { off?: boolean })[] = [...v.spSeen];
    for (let i = 0; i < 8; i++) {
      if (items.some((s) => s.n === i)) continue;
      const ptr = c.vicRead(v.screenAddr() + 0x3f8 + i), b = 1 << i;
      const abs = c.vicAbs(ptr << 6);
      items.push({
        n: i, addr: abs < 0 ? ptr << 6 : abs, rom: abs < 0, ptr, x: v.spX[i], y: v.spY[i], off: true,
        mc: !!(r[0x1c] & b), col: r[0x27 + i] & 15, mc1: r[0x25] & 15, mc2: r[0x26] & 15, xe: !!(r[0x1d] & b), ye: !!(r[0x17] & b), behind: !!(r[0x1b] & b),
      });
    }
    return items;
  }

  private editLiveSprite(k: number): void {
    const s = this.sprItems[k];
    if (!s) return;
    if (s.rom) { toast("That sprite's data is in the character ROM, so it can't be edited", true); return; }
    const cols = { bg: this.app.c64.vic.regs[0x21] & 15, mc1: s.mc1, spr: s.col, mc2: s.mc2 };
    SpriteEditor.open(this.app, { addr: s.addr, mc: s.mc, cols, vicCols: cols, live: s.n });
  }

  /** Sheet colours with VIC fallbacks filled in. */
  private sheetColours(): SpriteColours {
    const v = vicColours(this.app, 0), k = this.sheetCols;
    return { bg: k.bg ?? v.bg, mc1: k.mc1 ?? v.mc1, spr: k.spr ?? v.spr, mc2: k.mc2 ?? v.mc2 };
  }

  private updateSprites(): void {
    const el = this.els.sprites;
    if (!el?.isConnected) return;
    const c = this.app.c64;
    const pal = this.app.video.palette;
    const items = (this.sprItems = this.spriteItems());
    let cells = el.querySelectorAll<HTMLElement>('.sprite-cell');
    if (cells.length !== items.length) {
      el.textContent = '';
      items.forEach((_s, k) => {
        const cell = h('div', { class: 'sprite-cell edit' }, h('canvas', { width: 24, height: 21, class: 'pix' }), h('div', { class: 'si' }));
        cell.addEventListener('click', () => this.editLiveSprite(k));
        el.append(cell);
      });
      cells = el.querySelectorAll<HTMLElement>('.sprite-cell');
    }
    items.forEach((s, k) => {
      const cell = cells[k];
      const ctx = cell.querySelector('canvas')!.getContext('2d')!;
      const img = ctx.createImageData(24, 21);
      const d = new Uint32Array(img.data.buffer);
      const cols = [0xff1a1a1a, pal[s.mc1], pal[s.col], pal[s.mc2]];
      const rd = (o: number) => (s.rom ? c.chargen[(s.addr + o) & 0xfff] : c.ram[(s.addr + o) & 0xffff]);
      for (let y = 0; y < 21; y++) {
        for (let x = 0; x < 24; x++) {
          const byte = rd(y * 3 + (x >> 3));
          const ci = s.mc ? (byte >> (6 - ((x & 7) & ~1))) & 3 : (byte >> (7 - (x & 7))) & 1 ? 2 : 0;
          d[y * 24 + x] = cols[ci];
        }
      }
      ctx.putImageData(img, 0, 0);
      cell.classList.toggle('off', !!s.off);
      cell.title = s.off ? `Sprite #${s.n} was not displayed last frame (registers as they are now)` : `Edit sprite #${s.n}`;
      cell.querySelector('.si')!.innerHTML = `#${s.n} X${s.x} Y${s.y}<br>ptr $${hex2(s.ptr)} ${s.rom ? 'char ROM' : `@$${hex4(s.addr)}`}<br>${s.mc ? 'MC ' : ''}${s.xe ? 'XE ' : ''}${s.ye ? 'YE ' : ''}${s.behind ? 'BG ' : ''}`;
    });
  }

  // ------------------------------------------------------------ graphics
  private renderGfx(el: HTMLElement): void {
    const mode = h('select', { class: 'inp', onChange: () => { this.gfxMode = mode.value; this.updateGfx(); } }) as HTMLSelectElement;
    for (const [v, l] of GFX_MODES) {
      const o = h('option', { value: v }, l); if (v === this.gfxMode) o.selected = true; mode.append(o);
    }
    // how screen / bitmap views are decoded: live from $D011/$D016, or forced (for raster splits)
    this.els.gfxDecode = h('select', { class: 'inp', title: 'How to decode the picture: Live follows $D011/$D016 as they are now; pick a mode to force it (handy when a raster split changes the mode mid-screen)', onChange: (e: Event) => { this.gfxDecode = (e.target as HTMLSelectElement).value as GfxDecode; this.updateGfx(); } },
      ...([['live', 'Live mode'], ['hires', 'Hires'], ['mc', 'Multicolour'], ['ecm', 'ECM']] as const).map(([v, l]) => {
        const o = h('option', { value: v }, l); if (v === this.gfxDecode) o.selected = true; return o;
      }));
    const save = dropdown(btn('Save', { cls: 'small', icon: 'save', title: 'Save this view to a file' }), () => this.gfxSaveItems(), true);
    this.els.gfxSave = save;
    const addr = h('input', { class: 'inp hex', value: hex4(this.gfxAddr) }) as HTMLInputElement;
    addr.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { const a = this.parseAddr(addr.value); if (a !== undefined) { this.gfxAddr = a; this.updateGfx(); } } });
    const mc = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: this.gfxMc, onChange: (e: Event) => { this.gfxMc = (e.target as HTMLInputElement).checked; this.updateGfx(); } }), 'multicolor');
    this.els.gfxMcChk = mc;
    this.els.gfxAddrIn = addr;
    const step = (d: number) => btn(d > 0 ? '+' : '−', { cls: 'small', onClick: () => { const m = this.gfxMode; const s = m === 'sprites' ? 0x40 * 16 : m === 'bitmap' ? 0x2000 : m === 'screen-addr' ? 0x400 : 0x800; this.gfxAddr = (this.gfxAddr + d * s) & 0xffff; addr.value = hex4(this.gfxAddr); this.updateGfx(); } });
    this.els.gfxStep = h('span', { style: 'display:contents' }, addr, step(-1), step(1));
    // Bitmap @ addr: where its colours (screen matrix) come from; blank = the VIC's current screen
    const scr = h('input', { class: 'inp hex', placeholder: 'VIC', value: this.gfxScrAddr === null ? '' : hex4(this.gfxScrAddr),
      title: 'Screen matrix (colours) for this bitmap. Leave blank to use the screen the VIC shows now; Enter to apply' }) as HTMLInputElement;
    const setScr = (a: number | null) => { this.gfxScrAddr = a; scr.value = a === null ? '' : hex4(a); this.updateGfx(); };
    scr.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key !== 'Enter') return;
      if (!scr.value.trim()) setScr(null);
      else { const a = this.parseAddr(scr.value); if (a !== undefined) setScr(a); }
    });
    const scrStep = (d: number) => btn(d > 0 ? '+' : '−', { cls: 'small', title: d > 0 ? 'Next screen ($400 on)' : 'Previous screen ($400 back)', onClick: () => setScr(((this.gfxScrAddr ?? this.gfxBases().screen) + d * 0x400) & 0xffff) });
    this.els.gfxScr = h('span', { style: 'display:contents' }, h('span', { class: 'hint' }, 'screen'), scr, scrStep(-1), scrStep(1));
    this.els.gfx = h('canvas', { class: 'pix', width: 320, height: 200, style: 'width:100%;max-width:640px' });
    // sprite sheet: preview colours, export/import, click a sprite to edit it
    const vic = () => vicColours(this.app, 0);
    const pick = (k: keyof SpriteColours, label: string) => h('span', { class: 'cp-lab' }, label,
      colourPicker(this.app, label, () => this.sheetCols[k], (v) => { this.sheetCols[k] = v; this.updateGfx(); }, () => vic()[k]));
    const count = h('input', { class: 'inp', type: 'number', min: '1', max: '256', value: String(this.sheetCount), style: 'width:52px', title: 'How many sprites to export, from the address' }) as HTMLInputElement;
    count.addEventListener('keydown', (e) => e.stopPropagation());
    count.addEventListener('change', () => { this.sheetCount = Math.max(1, Math.min(256, parseInt(count.value) || 64)); count.value = String(this.sheetCount); });
    const sheetInfo = () => ({ addr: this.gfxAddr, count: this.sheetCount, mc: this.gfxMc, cols: this.sheetColours() });
    this.els.gfxSpr = h('div', { class: 'panel-head sub' }, pick('bg', 'BG'), pick('mc1', 'MC1'), pick('spr', 'Sprite'), pick('mc2', 'MC2'),
      h('span', { class: 'tb-spacer' }), count, exportMenu(this.app, sheetInfo, true),
      btn('Import', { cls: 'small', icon: 'load', title: 'Load sprites (.spd, .bin, .prg, .png) into RAM at this address', onClick: async () => {
        const r = await importSprites(this.app, this.gfxAddr, this.gfxMc, this.sheetColours());
        if (r?.spdCols) {
          this.sheetCols = { ...r.spdCols }; this.gfxMc = !!r.spdMc;
          (mc.querySelector('input') as HTMLInputElement).checked = this.gfxMc;
          this.els.gfxSpr.querySelectorAll<any>('.cpick').forEach((b) => b.repaint());
        }
        this.updateGfx();
      } }));
    this.els.gfx.addEventListener('click', (e) => {
      if (this.gfxMode !== 'sprites') return;
      const r = this.els.gfx.getBoundingClientRect();
      const sx = Math.floor(((e.clientX - r.left) / r.width) * 8), sy = Math.floor(((e.clientY - r.top) / r.height) * 8);
      if (sx < 0 || sy < 0 || sx > 7 || sy > 7) return;
      SpriteEditor.open(this.app, { addr: (this.gfxAddr + (sy * 8 + sx) * 64) & 0xffff, mc: this.gfxMc, cols: this.sheetColours() });
    });
    this.renderGfxDraw();
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Graphics'), mode, this.els.gfxStep, this.els.gfxScr, mc, this.els.gfxDecode, h('span', { class: 'tb-spacer' }), this.els.gfxDrawBtn, save), this.els.gfxSpr, this.els.gfxDrawRow, h('div', { class: 'panel-body' }, this.els.gfx));
  }

  // drawing on the view -------------------------------------------------
  private renderGfxDraw(): void {
    const cv = this.els.gfx as HTMLCanvasElement;
    this.gfxStroke = null; this.gfxEdits.end(); // a stroke cut off when the panel was closed
    this.els.gfxDrawBtn = btn('Draw', { cls: 'small', title: 'Draw into this charset, screen or bitmap while the program runs. Undo and Revert put the program’s own bytes back', onClick: () => { this.gfxDraw = !this.gfxDraw; this.updateGfx(); } });
    const pens = [0, 1, 2, 3].map((n) => {
      const b = h('button', { class: 'cpick gfx-pen' }) as HTMLButtonElement;
      b.addEventListener('mousedown', (e) => { e.preventDefault(); this.gfxPens[e.button === 2 ? 1 : 0] = n; this.updateGfx(); });
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      return b;
    });
    this.els.gfxPens = h('span', { class: 'gfx-pens' }, ...pens);
    this.els.gfxUndo = btn('Undo', { cls: 'small', title: 'Undo the last stroke (Ctrl+Z over the picture)', onClick: () => this.gfxStep(true) });
    this.els.gfxRedo = btn('Redo', { cls: 'small', title: 'Redo (Ctrl+Y over the picture)', onClick: () => this.gfxStep(false) });
    this.els.gfxRevert = btn('Revert all', { cls: 'small', title: 'Put back every byte you drew over, as the program had it', onClick: () => {
      const r = this.gfxEdits.revert(this.app.c64.ram);
      toast(`${r.done} byte${r.done === 1 ? '' : 's'} put back${r.skipped ? `; ${r.skipped} left alone (the program has changed them since)` : ''}`, false, 3000);
      this.refresh(true);
    } });
    const zoom = btn(`${this.gfxZoom}x`, { cls: 'small', title: 'Bigger pixels (scroll to move around)', onClick: () => { this.gfxZoom = this.gfxZoom >= 4 ? 1 : this.gfxZoom * 2; zoom.textContent = `${this.gfxZoom}x`; this.updateGfx(); } });
    this.els.gfxInfo = h('span', { class: 'hint gfx-info' });
    this.els.gfxDrawRow = h('div', { class: 'panel-head sub' }, this.els.gfxPens, this.els.gfxUndo, this.els.gfxRedo, this.els.gfxRevert, zoom, this.els.gfxInfo);
    cv.tabIndex = 0;
    cv.addEventListener('contextmenu', (e) => { if (this.gfxDrawing()) e.preventDefault(); });
    cv.addEventListener('pointerdown', (e) => {
      if (!this.gfxDrawing() || (e.button !== 0 && e.button !== 2) || this.gfxStroke) return;
      e.preventDefault();
      cv.focus({ preventScroll: true });
      try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      this.gfxStroke = { button: e.button === 2 ? 1 : 0 };
      this.gfxEdits.begin();
      this.gfxPaint(e);
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.gfxStroke) this.gfxPaint(e);
      else if (this.gfxDrawing()) { this.gfxHover = this.gfxSpotAt(...this.gfxXY(e)); this.updateGfxDraw(); }
    });
    const end = () => { if (this.gfxStroke) { this.gfxStroke = null; this.gfxEdits.end(); this.refresh(true); } };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('lostpointercapture', end);
    // Ctrl+Z with the mouse over the picture, or after a click in this panel, undoes drawing; it must not
    // reach the emulator, where it rewinds the machine
    if (this.gfxKeysBound) return;
    this.gfxKeysBound = true;
    window.addEventListener('keydown', (e) => {
      if (!this.gfxDrawing() || !(e.ctrlKey || e.metaKey) || e.altKey || document.querySelector('.modal-back:not(.aside)')) return;
      const pic = this.els.gfx, panel = this.els.gfxDrawRow.parentElement, at = document.activeElement;
      if (!pic.isConnected || !pic.offsetParent || (at && /^(INPUT|TEXTAREA)$/.test(at.tagName))) return;
      if (!pic.matches(':hover') && !panel?.contains(at)) return;
      const undo = e.code === 'KeyZ' && !e.shiftKey, redo = e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey);
      if (!undo && !redo) return;
      e.preventDefault(); e.stopImmediatePropagation();
      this.gfxStep(undo);
    }, true);
  }

  private gfxStep(undo: boolean): void {
    this.gfxStroke = null;
    const ram = this.app.c64.ram, r = undo ? this.gfxEdits.undo(ram) : this.gfxEdits.redo(ram);
    if (!r) toast(`Nothing to ${undo ? 'undo' : 'redo'}`, true, 1200);
    else if (r.skipped) toast(`${r.skipped} byte${r.skipped === 1 ? '' : 's'} left alone: the program has changed ${r.skipped === 1 ? 'it' : 'them'} since`, true, 2500);
    this.refresh(true);
  }

  /** the view as locatePixel wants it; null for the views that can't be drawn on */
  private gfxView(): PixelView | null {
    const m = this.gfxMode, r = this.app.c64.vic.regs, base = this.gfxBases();
    if (m === 'charset' || m === 'charset-vic') return { kind: 'charset', ...base, mc: this.gfxMc, ecm: false };
    const live = this.gfxDecode === 'live';
    const ecm = live ? !!(r[0x11] & 0x40) : this.gfxDecode === 'ecm', mc = live ? !!(r[0x16] & 0x10) : this.gfxDecode === 'mc';
    if (m === 'screen' || m === 'screen-addr') return { kind: 'screen', ...base, mc, ecm };
    // a forced ECM shows a bitmap as hires (see updateGfx)
    if (m === 'bitmap' || m === 'bitmap-vic') return { kind: 'bitmap', ...base, mc, ecm: live && ecm };
    return null;
  }
  private gfxDrawing(): boolean { return this.gfxDraw && !!this.gfxView(); }

  private gfxXY(e: PointerEvent): [number, number] {
    const cv = this.els.gfx as HTMLCanvasElement, r = cv.getBoundingClientRect();
    return [Math.floor(((e.clientX - r.left) / r.width) * cv.width), Math.floor(((e.clientY - r.top) / r.height) * cv.height)];
  }
  private gfxSpotAt(x: number, y: number): PixelSpot | null {
    const v = this.gfxView();
    return v && locatePixel(v, x, y, (a) => this.gfxRead(a), this.app.c64.colorRam);
  }
  /** the VIC takes characters from its ROM here, so drawing in RAM would show nothing */
  private gfxInRom(): boolean { const v = this.gfxView(); return !!v && v.kind !== 'bitmap' && inCharRomShadow(v.charset); }

  private gfxPaint(e: PointerEvent): void {
    const st = this.gfxStroke, v = this.gfxView();
    if (!st || !v) return;
    if (this.gfxInRom()) { this.gfxStroke = null; this.gfxEdits.end(); toast('These characters are the C64’s ROM: they can’t be drawn on. Copy them to RAM first, or choose another charset', true, 4000); return; }
    const [x, y] = this.gfxXY(e), [w, hgt] = viewSize(v);
    if (x < 0 || y < 0 || x >= w || y >= hgt) { st.last = undefined; return; }
    // the program switched to other graphics: no line from the old picture into the new one
    const view = JSON.stringify(v);
    if (st.view !== view) { st.last = undefined; st.view = view; }
    // fill the gap since the last sample so fast drags draw a line
    const [x0, y0] = st.last ?? [x, y], n = Math.max(Math.abs(x - x0), Math.abs(y - y0), 1), ram = this.app.c64.ram;
    st.last = [x, y];
    const pen = this.gfxPens[st.button];
    for (let i = 0; i <= n; i++) {
      const s = this.gfxSpotAt(Math.round(x0 + ((x - x0) * i) / n), Math.round(y0 + ((y - y0) * i) / n));
      // a hires cell on a multicolour text screen has one ink: any pen but the background draws it
      if (s && (v.kind === 'bitmap' || !inCharRomShadow(s.addr))) this.gfxEdits.set(ram, s.addr, withSpot(s, ram[s.addr], s.bits === 1 ? (pen ? 1 : 0) : pen));
    }
    this.gfxHover = this.gfxSpotAt(x, y);
    this.updateGfx();
  }

  /** what each pen draws in a cell: the C64 colour of every bit value */
  private gfxPenColours(v: PixelView, cell: number, multi: boolean): number[] {
    const c = this.app.c64, r = c.vic.regs, col = c.colorRam[cell] & 15, n = (i: number) => r[i] & 15;
    if (v.kind === 'charset') return multi ? [n(0x21), n(0x22), n(0x23), 1] : [n(0x21), 1];
    const s = this.gfxRead((v.screen + cell) & 0xffff);
    if (v.kind === 'bitmap') return multi ? [n(0x21), s >> 4, s & 15, col] : [s & 15, s >> 4];
    if (v.ecm) return [n(0x21 + (s >> 6)), col];
    return multi ? [n(0x21), n(0x22), n(0x23), col & 7] : [n(0x21), col];
  }

  /** the Draw button and its row: pens in the colours of the cell under the mouse, what the pixel is, undo state */
  private updateGfxDraw(): void {
    const v = this.gfxView(), on = this.gfxDraw && !!v;
    this.els.gfxDrawBtn.style.display = v ? '' : 'none';
    this.els.gfxDrawBtn.classList.toggle('on', on);
    this.els.gfxDrawRow.style.display = on ? '' : 'none';
    if (!v || !on) return;
    const s = this.gfxHover, multi = s ? s.bits === 2 : v.mc, cols = this.gfxPenColours(v, s?.cell ?? 0, multi);
    if (!v.mc) for (let i = 0; i < 2; i++) if (this.gfxPens[i] > 1) this.gfxPens[i] = 1;
    [...this.els.gfxPens.children].forEach((x, i) => {
      const b = x as HTMLElement, c = cols[i] ?? cols[1]; // in a hires cell pens 1-3 draw the same ink
      b.style.display = i > 1 && !v.mc ? 'none' : '';
      b.style.background = cssColour(this.app.video.palette[c]);
      const mark = (this.gfxPens[0] === i ? 'L' : '') + (this.gfxPens[1] === i ? 'R' : '');
      if (b.textContent !== mark) b.textContent = mark;
      b.classList.toggle('on', !!mark);
      b.title = `${i ? `Ink ${v.mc ? i : ''}` : 'Background'} (here ${C64_COLOR_NAMES[c]}): click for the left button, right-click for the right`;
    });
    (this.els.gfxUndo as HTMLButtonElement).disabled = !this.gfxEdits.canUndo;
    (this.els.gfxRedo as HTMLButtonElement).disabled = !this.gfxEdits.canRedo;
    (this.els.gfxRevert as HTMLButtonElement).disabled = !this.gfxEdits.changed;
    const where = this.gfxInRom() ? 'Character ROM: can’t be drawn on'
      : s ? `${s.code !== undefined ? `char $${hex2(s.code)} · ` : ''}$${hex4(s.addr)}${v.kind === 'bitmap' && inCharRomShadow(s.addr) ? ' (won’t show: the C64 sees its character ROM here)' : ''}` : v.kind === 'screen' ? 'Changes a character everywhere it is used' : '';
    const n = this.gfxEdits.changed;
    this.els.gfxInfo.textContent = [where, n ? `${n} byte${n === 1 ? '' : 's'} changed` : ''].filter(Boolean).join(' · ');
  }

  /** a byte as the VIC sees it at an absolute address (char ROM in banks 0/2) */
  private gfxRead(a: number): number {
    const c = this.app.c64;
    if (((a >> 14) & 1) === 0 && (a & 0x3000) === 0x1000) return c.chargen[a & 0xfff];
    return c.ram[a & 0xffff];
  }

  private gfxBases(): { charset: number; screen: number; bitmap: number } {
    const c = this.app.c64, v = c.vic, m = this.gfxMode;
    const bank = (3 - (c.cia2.portAOut() & 3)) << 14;
    return {
      charset: m === 'charset' ? this.gfxAddr : (bank + v.charAddr()) & 0xffff,
      screen: m === 'screen-addr' ? this.gfxAddr : m === 'bitmap' && this.gfxScrAddr !== null ? this.gfxScrAddr : (bank + v.screenAddr()) & 0xffff,
      bitmap: m === 'bitmap' ? this.gfxAddr : (bank + v.bitmapAddr()) & 0xffff,
    };
  }

  private updateGfx(): void {
    const cv = this.els.gfx as HTMLCanvasElement;
    if (!cv?.isConnected) return;
    const c = this.app.c64, r = c.vic.regs;
    const pal = this.app.video.palette;
    const rd = (a: number) => this.gfxRead(a);
    const mode = this.gfxMode, sheet = mode === 'sprites';
    const fullScreen = mode === 'screen' || mode === 'screen-addr' || mode === 'colour' || mode === 'bitmap' || mode === 'bitmap-vic';
    let w = 256, hgt = 64;
    if (fullScreen) { w = 320; hgt = 200; }
    else if (sheet) { w = 24 * 8; hgt = 21 * 8; }
    if (cv.width !== w || cv.height !== hgt) { cv.width = w; cv.height = hgt; }
    this.els.gfxSpr.style.display = sheet ? '' : 'none';
    this.els.gfxSave.style.display = sheet ? 'none' : ''; // the sprite sheet has its own Export menu
    this.els.gfxStep.style.display = mode === 'charset' || mode === 'screen-addr' || mode === 'bitmap' || sheet ? 'contents' : 'none';
    this.els.gfxScr.style.display = mode === 'bitmap' ? 'contents' : 'none';
    this.els.gfxMcChk.style.display = mode === 'charset' || mode === 'charset-vic' || sheet ? '' : 'none';
    this.els.gfxDecode.style.display = fullScreen && mode !== 'colour' ? '' : 'none';
    const drawing = this.gfxDrawing(), zoom = drawing ? this.gfxZoom : 1;
    cv.style.cursor = sheet || drawing ? 'crosshair' : '';
    cv.style.touchAction = drawing ? 'none' : '';
    cv.style.width = `${zoom * 100}%`; cv.style.maxWidth = `${zoom * 640}px`;
    cv.title = sheet ? 'Click a sprite to edit it' : '';
    this.updateGfxDraw();
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(w, hgt);
    const d = new Uint32Array(img.data.buffer);
    const bg = pal[r[0x21] & 15], fg = pal[1], m1 = pal[r[0x22] & 15], m2 = pal[r[0x23] & 15], black = pal[0];
    const live = this.gfxDecode === 'live';
    const ecm = live ? !!(r[0x11] & 0x40) : this.gfxDecode === 'ecm';
    const mcOn = live ? !!(r[0x16] & 0x10) : this.gfxDecode === 'mc';
    const base = this.gfxBases();
    const plot8 = (x: number, y: number, byte: number, colors: number[], multi: boolean) => {
      for (let p = 0; p < 8; p++) {
        const ci = multi ? (byte >> (6 - (p & ~1))) & 3 : (byte >> (7 - p)) & 1;
        d[y * w + x + p] = colors[ci];
      }
    };
    if (mode === 'charset-vic' || mode === 'charset') {
      for (let ch = 0; ch < 256; ch++) {
        const cx = (ch & 31) * 8, cy = (ch >> 5) * 8;
        for (let row = 0; row < 8; row++) plot8(cx, cy + row, rd(base.charset + ch * 8 + row), this.gfxMc ? [bg, m1, m2, fg] : [bg, fg], this.gfxMc);
      }
    } else if (mode === 'screen' || mode === 'screen-addr') {
      const ecmBg = [r[0x21], r[0x22], r[0x23], r[0x24]].map((x) => pal[x & 15]);
      for (let i = 0; i < 1000; i++) {
        const code = rd(base.screen + i), col = c.colorRam[i] & 15;
        const cx = (i % 40) * 8, cy = Math.floor(i / 40) * 8;
        for (let row = 0; row < 8; row++) {
          if (ecm && mcOn) plot8(cx, cy + row, 0, [black], false); // invalid mode: the VIC shows black
          else if (ecm) plot8(cx, cy + row, rd(base.charset + (code & 63) * 8 + row), [ecmBg[code >> 6], pal[col]], false);
          else {
            const multi = mcOn && !!(col & 8);
            plot8(cx, cy + row, rd(base.charset + code * 8 + row), multi ? [bg, m1, m2, pal[col & 7]] : [bg, pal[col]], multi);
          }
        }
      }
    } else if (mode === 'colour') {
      // each cell filled with its colour RAM value, the hex digit drawn on top so equal colours still read
      for (let i = 0; i < 1000; i++) {
        const col = c.colorRam[i] & 15, p = pal[col];
        const lum = (p & 255) * 0.3 + ((p >> 8) & 255) * 0.59 + ((p >> 16) & 255) * 0.11;
        const ink = lum > 120 ? black : pal[1];
        const cx = (i % 40) * 8, cy = Math.floor(i / 40) * 8;
        for (let y = 0; y < 8; y++) d.fill(p, (cy + y) * w + cx, (cy + y) * w + cx + 8);
        const g = HEX_FONT[col];
        for (let y = 0; y < 5; y++) {
          const bits = +g[y];
          for (let x = 0; x < 3; x++) if ((bits >> (2 - x)) & 1) d[(cy + 1 + y) * w + cx + 2 + x] = ink;
        }
      }
    } else if (mode === 'bitmap' || mode === 'bitmap-vic') {
      const invalid = live && ecm; // ECM + bitmap: the VIC shows black
      for (let i = 0; i < 1000; i++) {
        const s = rd(base.screen + i), col = c.colorRam[i] & 15;
        const cx = (i % 40) * 8, cy = Math.floor(i / 40) * 8;
        const colors = invalid ? [black] : mcOn ? [bg, pal[s >> 4], pal[s & 15], pal[col]] : [pal[s & 15], pal[s >> 4]];
        for (let row = 0; row < 8; row++) plot8(cx, cy + row, invalid ? 0 : c.ram[(base.bitmap + i * 8 + row) & 0xffff], colors, mcOn && !invalid);
      }
    } else if (sheet) {
      const k = this.sheetColours();
      const colors = this.gfxMc ? [pal[k.bg], pal[k.mc1], pal[k.spr], pal[k.mc2]] : [pal[k.bg], pal[k.spr]];
      for (let s = 0; s < 64; s++) {
        const sx = (s & 7) * 24, sy = (s >> 3) * 21;
        const b = this.gfxAddr + s * 64;
        for (let y = 0; y < 21; y++) for (let x = 0; x < 3; x++) plot8(sx + x * 8, sy + y, rd(b + y * 3 + x), colors, this.gfxMc);
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  /** Save menu for the graphics view: the picture as PNG, and the memory behind it. */
  private gfxSaveItems(): HTMLElement[] {
    const c = this.app.c64, mode = this.gfxMode, base = this.gfxBases();
    const mem = (a: number, n: number) => Uint8Array.from({ length: n }, (_, i) => this.gfxRead(a + i));
    const colourRam = () => Uint8Array.from(c.colorRam.subarray(0, 1000), (x) => x & 15);
    const charset = mode === 'charset' || mode === 'charset-vic', bitmap = mode === 'bitmap' || mode === 'bitmap-vic';
    const blocks: { label: string; name: string; addr: number; data: () => Uint8Array }[] = [];
    if (charset) blocks.push({ label: 'Charset (2 KB)', name: 'charset', addr: base.charset, data: () => mem(base.charset, 0x800) });
    if (bitmap) blocks.push({ label: 'Bitmap (8000 bytes)', name: 'bitmap', addr: base.bitmap, data: () => mem(base.bitmap, 8000) });
    if (!charset && mode !== 'colour') blocks.push({ label: 'Screen (1000 bytes)', name: 'screen', addr: base.screen, data: () => mem(base.screen, 1000) });
    if (!charset) blocks.push({ label: 'Colour RAM (1000 bytes)', name: 'colour', addr: 0xd800, data: colourRam });
    const save = async (name: string, data: Uint8Array, ext: string, desc: string) => {
      try {
        const p = await window.host.saveFile(name, data, [{ name: desc, extensions: [ext] }]);
        if (p) toast(`Saved ${name} (${data.length} bytes)`);
      } catch (e: any) { toast(`Save failed: ${e?.message ?? e}`, true, 4000); }
    };
    const png = async (scale: number) => {
      const src = this.els.gfx as HTMLCanvasElement;
      const cv = h('canvas', { width: src.width * scale, height: src.height * scale });
      const ctx = cv.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(src, 0, 0, cv.width, cv.height);
      const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/png'));
      if (!blob) { toast('PNG encode failed', true); return; }
      const at = mode === 'colour' ? 'd800' : hex4(charset ? base.charset : bitmap ? base.bitmap : base.screen).toLowerCase();
      await save(`${mode.replace(/-vic$/, '')}-${at}${scale > 1 ? `@${scale}x` : ''}.png`, new Uint8Array(await blob.arrayBuffer()), 'png', 'PNG image');
    };
    const items: HTMLElement[] = [menuItem('Picture as PNG (1:1)', () => void png(1)), menuItem('Picture as PNG (2x)', () => void png(2))];
    for (const b of blocks) {
      const file = `${b.name}-${hex4(b.addr).toLowerCase()}`;
      items.push(h('hr'), h('div', { class: 'menu-title' }, `${b.label} @ $${hex4(b.addr)}`),
        menuItem('Raw data (.bin)', () => void save(`${file}.bin`, b.data(), 'bin', 'Raw data')),
        menuItem(`PRG (loads at $${hex4(b.addr)})`, () => {
          const d = b.data(), out = new Uint8Array(d.length + 2);
          out[0] = b.addr & 255; out[1] = b.addr >> 8; out.set(d, 2);
          void save(`${file}.prg`, out, 'prg', 'C64 program');
        }));
    }
    if (bitmap) {
      items.push(h('hr'), menuItem('Koala Painter file (bitmap + screen + colour + background)', () => {
        const out = new Uint8Array(10003);
        out[1] = 0x60; // loads at $6000
        out.set(mem(base.bitmap, 8000), 2); out.set(mem(base.screen, 1000), 8002); out.set(colourRam(), 9002);
        out[10002] = c.vic.regs[0x21] & 15;
        void save(`bitmap-${hex4(base.bitmap).toLowerCase()}.koa`, out, 'koa', 'Koala Painter');
      }));
    }
    return items;
  }

  // ----------------------------------------------------------------- SID
  private renderSid(el: HTMLElement): void {
    this.els.sid = h('div', { class: 'panel-body' });
    this.els.sidRecBtn = btn('', { cls: 'small', onClick: () => void this.toggleSidRecord() });
    this.els.sidRecInfo = h('span', { class: 'hint mono' });
    this.els.wavBtn = btn('', { cls: 'small', onClick: () => void this.app.toggleWav() });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'SID'), h('span', { class: 'hint' }, 'tick to mute a voice'),
      h('span', { class: 'tb-spacer' }), this.els.sidRecInfo, this.els.wavBtn, this.els.sidRecBtn), this.els.sid);
    this.sidBuilt = false;
    this.paintSidRecord();
  }

  // ---- Export SID: record the SID writes of whatever is playing, save a PSID that replays them
  private sidRec: SidRecorder | null = null;
  private sidRecTimer = 0;
  private paintSidRecord(): void {
    const b = this.els.sidRecBtn, info = this.els.sidRecInfo, wb = this.els.wavBtn;
    if (!b) return;
    const r = this.sidRec, w = this.app.wavRec;
    wb.textContent = w ? '■ Stop & save .wav' : '● Record WAV';
    wb.title = w ? 'Stop recording and save the audio as a .wav file' : 'Record the audio output (what you hear, filters and mutes included) to a 16-bit stereo .wav';
    wb.classList.toggle('rec', !!w);
    b.textContent = r ? '■ Stop & save .sid' : '● Export SID…';
    b.title = r ? 'Stop recording and save the tune as a .sid file'
      : 'Record the music that is playing now (start at the beginning of the tune, stop when it loops) and save it as a .sid that plays in VICE, sidplay and C64EMUL8R';
    b.classList.toggle('rec', !!r);
    info.textContent = [r ? `SID ${r.seconds.toFixed(1)} s · ${r.writes.length} writes` : '', w ? `WAV ${w.seconds.toFixed(1)} s` : ''].filter(Boolean).join(' · ');
  }
  /** keeps the recording counters moving while either recorder runs */
  private recTick(): void {
    clearInterval(this.sidRecTimer);
    if (this.sidRec || this.app.wavRec) this.sidRecTimer = window.setInterval(() => { this.paintSidRecord(); if (!this.sidRec && !this.app.wavRec) clearInterval(this.sidRecTimer); }, 250);
  }
  private async toggleSidRecord(): Promise<void> {
    const app = this.app, c = app.c64;
    if (!this.sidRec) {
      this.sidRec = new SidRecorder(c);
      this.recTick();
      if (!app.running) toast('Recording SID writes - resume the machine to record the music');
      this.paintSidRecord();
      return;
    }
    const rec = this.sidRec;
    rec.stop();
    this.sidRec = null;
    this.paintSidRecord();
    try {
      const m = c.vic.model, frame = m.cyclesPerLine * m.lines;
      const label = (app.sidInfo?.name || app.mediaLabel.replace(/^(Disk|Tape|Program|Cartridge|PRG|SID)\s+/i, '').replace(/\.[a-z0-9]{1,4}$/i, '') || 'Recorded tune').slice(0, 32);
      const built = buildPsid(rec, frame, {
        name: label, author: app.sidInfo?.author || '<?>',
        released: `${new Date().getFullYear()} recorded with C64EMUL8R`.slice(0, 32),
        ntsc: c.config.video !== 'PAL', model: c.sid.model === '8580' ? '8580' : '6581',
      });
      const file = label.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') || 'tune';
      const p = await window.host.saveFile(`${file}.sid`, built.psid, [{ name: 'SID tune', extensions: ['sid'] }]);
      if (p) {
        const speed = built.speed > 1 ? `${built.speed}x speed, ` : '';
        toast(`Saved ${built.seconds.toFixed(1)} s of music (${speed}${(built.psid.length / 1024).toFixed(1)} KB)${built.truncated ? ' - cut short: the recording was too long to fit in C64 memory' : ''}`, built.truncated, 5000);
      }
    } catch (e: any) { toast(`Export SID failed: ${e?.message ?? e}`, true, 4000); }
  }
  private sidBuilt = false;

  private updateSid(): void {
    const el = this.els.sid;
    if (!el?.isConnected) return;
    const c = this.app.c64;
    const sids = [c.sid, ...(c.sid2 ? [c.sid2] : [])];
    if (!this.sidBuilt || el.dataset.n !== String(sids.length)) {
      clear(el);
      el.dataset.n = String(sids.length);
      sids.forEach((sid, si) => {
        const blk = h('div', { class: 'sid-blk' });
        blk.append(h('div', { class: 'sect-title' }, si === 0 ? `SID 1 — ${sid.model} @ $D400` : `SID 2 — ${sid.model} @ $${hex4(c.config.sid2Address)}`));
        for (let v = 0; v < 3; v++) {
          const mute = h('input', { type: 'checkbox', checked: sid.voices[v].muted, onChange: () => (sid.voices[v].muted = mute.checked) }) as HTMLInputElement;
          blk.append(h('div', { style: 'margin-bottom:6px' },
            h('div', { class: 'row' }, h('label', { class: 'chk' }, mute, `mute`), h('span', { class: 'vinfo mono', style: 'font-size:12px' })),
            h('div', { class: 'bar', style: 'margin:3px 0' }, h('i', { class: 'env' })),
            h('canvas', { class: 'scope', width: 512, height: 46 })));
        }
        blk.append(h('div', { class: 'finfo mono muted', style: 'font-size:12px' }));
        el.append(blk);
      });
      this.sidBuilt = true;
    }
    const blocks = el.querySelectorAll<HTMLElement>('.sid-blk');
    sids.forEach((sid, si) => {
      const blk = blocks[si];
      const infos = blk.querySelectorAll<HTMLElement>('.vinfo');
      const envs = blk.querySelectorAll<HTMLElement>('.env');
      const scopes = blk.querySelectorAll<HTMLCanvasElement>('canvas.scope');
      for (let v = 0; v < 3; v++) {
        const vo = sid.voices[v];
        const hz = (vo.freq * c.clockHz) / 16777216;
        const wf = ['TRI', 'SAW', 'PUL', 'NOI'].filter((_, i) => vo.ctrl & (0x10 << i)).join('+') || '—';
        infos[v].textContent = `V${v + 1} ${note(hz).padEnd(4)} ${hz.toFixed(1).padStart(7)}Hz f$${hex4(vo.freq)} ${wf.padEnd(7)} pw$${vo.pw.toString(16).toUpperCase().padStart(3, '0')} ${vo.ctrl & 1 ? 'GATE' : 'gate'}${vo.ctrl & 2 ? ' SYNC' : ''}${vo.ctrl & 4 ? ' RING' : ''} A${vo.attack.toString(16)}D${vo.decay.toString(16)}S${vo.sustain.toString(16)}R${vo.release.toString(16)}`.toUpperCase();
        envs[v].style.width = `${(vo.env / 255) * 100}%`;
        const ctx = scopes[v].getContext('2d')!;
        ctx.clearRect(0, 0, 512, 46);
        ctx.strokeStyle = ['#8a7ff5', '#70a4b2', '#5ed38f'][v];
        ctx.beginPath();
        const buf = sid.scope[v];
        for (let i = 0; i < 512; i++) {
          const y = 23 - buf[(sid.scopePos + i) & 511] * 21;
          if (i) ctx.lineTo(i, y); else ctx.moveTo(i, y);
        }
        ctx.stroke();
      }
      const mode = sid.mode;
      blk.querySelector<HTMLElement>('.finfo')!.textContent =
        `Filter cutoff $${hex4(sid.fc)} res ${sid.res} on ${[1, 2, 3].filter((_, i) => sid.filt & (1 << i)).join(',') || '-'} ${mode & 0x10 ? 'LP ' : ''}${mode & 0x20 ? 'BP ' : ''}${mode & 0x40 ? 'HP ' : ''}${mode & 0x80 ? '3OFF ' : ''}· volume ${mode & 15}`;
    });
  }

  // ----------------------------------------------------------------- CIA
  private renderCia(el: HTMLElement): void {
    this.els.cia = h('div', { class: 'panel-body' });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'CIA 6526 ×2')), this.els.cia);
  }
  private updateCia(): void {
    const el = this.els.cia;
    if (!el?.isConnected) return;
    const c = this.app.c64;
    const block = (name: string, x: typeof c.cia1, note: string) => {
      const cr = (v: number) => `${v & 1 ? 'START' : 'stop'} ${v & 8 ? 'one-shot' : 'cont'}${v & 0x10 ? ' LOAD' : ''}`;
      const tod = x.tod.map(hex2);
      return `<div class="sect-title">${name} — ${note}</div><table class="kv">
        <tr><th>Timer A</th><td>$${hex4(x.counter[0])} latch $${hex4(x.latch[0])}  CRA $${hex2(x.cra)} ${cr(x.cra)}${x.cra & 0x20 ? ' CNT' : ''}</td></tr>
        <tr><th>Timer B</th><td>$${hex4(x.counter[1])} latch $${hex4(x.latch[1])}  CRB $${hex2(x.crb)} ${cr(x.crb)} src ${['φ2', 'CNT', 'TA', 'TA+CNT'][(x.crb >> 5) & 3]}</td></tr>
        <tr><th>ICR data / mask</th><td>$${hex2(x.icrData)} / $${hex2(x.icrMask)} ${x.irqOut ? '<b style="color:var(--warn)">' + (name === 'CIA 1' ? 'IRQ' : 'NMI') + '</b>' : ''}  (TA ${x.icrMask & 1 ? '✓' : '·'} TB ${x.icrMask & 2 ? '✓' : '·'} TOD ${x.icrMask & 4 ? '✓' : '·'} SDR ${x.icrMask & 8 ? '✓' : '·'} FLAG ${x.icrMask & 16 ? '✓' : '·'})</td></tr>
        <tr><th>Port A / DDR</th><td>$${hex2(x.pra)} / $${hex2(x.ddra)} → read $${hex2(x.peek(0))}</td></tr>
        <tr><th>Port B / DDR</th><td>$${hex2(x.prb)} / $${hex2(x.ddrb)} → read $${hex2(x.peek(1))}</td></tr>
        <tr><th>TOD</th><td>${tod[3]}:${tod[2]}:${tod[1]}.${tod[0]}  alarm ${x.todAlarm.map(hex2).reverse().join(':')}</td></tr>
        <tr><th>SDR</th><td>$${hex2(x.sdr)}</td></tr></table>`;
    };
    el.innerHTML = block('CIA 1', c.cia1, '$DC00 keyboard, joysticks, IRQ') + block('CIA 2', c.cia2, '$DD00 VIC bank, serial bus, NMI');
  }

  // --------------------------------------------------------------- drive
  private renderDrive(el: HTMLElement): void {
    const bpIn = h('input', { class: 'inp hex', placeholder: 'addr' }) as HTMLInputElement;
    bpIn.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const a = parseInt(bpIn.value.replace('$', ''), 16); if (!isNaN(a)) { const f = this.app.c64.drive.bpFlags; f[a] ^= 1; toast(`1541 breakpoint ${f[a] ? 'set' : 'cleared'} at $${hex4(a)}`); bpIn.value = ''; this.updateDrive(); } }
    });
    this.els.drive = h('div', { class: 'panel-body' });
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, '1541 drive & expansion port'), h('span', { class: 'tb-spacer' }), h('span', { class: 'hint' }, 'drive bp'), bpIn,
      btn('Reset drive', { cls: 'small', onClick: () => { this.app.c64.drive.reset(); this.updateDrive(); } })), this.els.drive);
  }
  private updateDrive(): void {
    const el = this.els.drive;
    if (!el?.isConnected) return;
    const c = this.app.c64, d = c.drive, cpu = d.cpu;
    let html = '';
    if (!d.enabled) html += `<p class="muted">True drive emulation is off — the fast virtual drive is active${c.vdisk ? ` with "${esc(c.vdisk.diskName)}"` : ''}.</p>`;
    else {
      const p = cpu.p;
      d.syncVias(); // the VIA timers are advanced lazily
      html += `<table class="kv">
        <tr><th>Disk</th><td>${d.disk ? esc(d.diskName) : '— empty —'} ${d.disk?.dirty ? '<b style="color:var(--warn)">modified</b>' : ''}</td></tr>
        <tr><th>Head</th><td>track ${Math.floor(d.track)}${d.halfTrack & 1 ? '.5' : ''} (halftrack ${d.halfTrack}) · motor ${d.motor ? 'ON' : 'off'} · LED ${d.led ? '<b style="color:var(--err)">ON</b>' : 'off'}</td></tr>
        <tr><th>CPU</th><td class="mono">PC $${hex4(cpu.pc)} A $${hex2(cpu.a)} X $${hex2(cpu.x)} Y $${hex2(cpu.y)} SP $${hex2(cpu.s)} ${'NV-BDIZC'.split('').map((f, i) => (p & (0x80 >> i) ? f : '.')).join('')}</td></tr>
        <tr><th>IEC bus</th><td>ATN ${c.iec.atn ? 'low' : 'high'} · CLK ${c.iec.clk ? 'low' : 'high'} · DATA ${c.iec.data ? 'low' : 'high'}</td></tr>
        <tr><th>VIA1 $1800</th><td>PB $${hex2(d.via1.orb)}/$${hex2(d.via1.ddrb)} IFR $${hex2(d.via1.ifr)} IER $${hex2(d.via1.ier)} T1 $${hex4(d.via1.t1c)}</td></tr>
        <tr><th>VIA2 $1C00</th><td>PB $${hex2(d.via2.orb)}/$${hex2(d.via2.ddrb)} IFR $${hex2(d.via2.ifr)} IER $${hex2(d.via2.ier)} T1 $${hex4(d.via2.t1c)} PCR $${hex2(d.via2.pcr)}</td></tr>
        </table><div class="sect-title">Drive code at PC</div><div class="mem">`;
      let a = cpu.pc;
      for (let i = 0; i < 8; i++) {
        const dl = disassemble((x) => d.peek(x), a);
        html += `${i === 0 ? '<b>' : ''}${d.bpFlags[a] ? '●' : ' '} ${hex4(a)}  ${dl.bytes.map(hex2).join(' ').padEnd(9)} ${esc(dl.text)}${i === 0 ? '</b>' : ''}\n`;
        a = (a + dl.len) & 0xffff;
      }
      html += '</div>';
    }
    html += '<div class="sect-title">Expansion port</div><table class="kv">';
    html += `<tr><th>Cartridge</th><td>${c.cart ? `${esc(c.cart.name)} — ${c.cart.typeName}, bank ${c.cart.bank}, EXROM ${c.cart.exrom} GAME ${c.cart.game}` : 'none'}</td></tr>`;
    html += `<tr><th>REU</th><td>${c.reu ? `${c.reu.sizeKB} KB · status $${hex2(c.reu.status)} cmd $${hex2(c.reu.command)} C64 $${hex4(c.reu.c64Addr)} REU $${c.reu.reuAddr.toString(16).toUpperCase().padStart(6, '0')} len $${hex4(c.reu.length)}` : 'off'}</td></tr>`;
    html += `<tr><th>Datasette</th><td>${c.tape.tap ? `${esc(c.tape.name)} · ${c.tape.playing ? 'PLAY' : 'stopped'} · motor ${c.tape.motor ? 'on' : 'off'} · ${(c.tape.progress * 100).toFixed(1)}%` : 'empty'}</td></tr>`;
    html += `<tr><th>Turbo</th><td>${c.config.turbo} MHz</td></tr></table>`;
    el.innerHTML = html;
  }

  // --------------------------------------------------------- breakpoints
  private renderBps(el: HTMLElement): void {
    const c = this.app.c64;
    const kind = h('select', { class: 'inp' }) as HTMLSelectElement;
    for (const k of ['exec', 'read', 'write', 'access', 'raster']) kind.append(h('option', { value: k }, k));
    const start = h('input', { class: 'inp hex', placeholder: 'start' }) as HTMLInputElement;
    const end = h('input', { class: 'inp hex', placeholder: 'end' }) as HTMLInputElement;
    const cond = h('input', { class: 'inp', placeholder: 'condition e.g. A==$20 && RL>100', style: 'width:200px' }) as HTMLInputElement;
    for (const i of [start, end, cond]) i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') add(); });
    const add = () => {
      const k = kind.value as any;
      const s = k === 'raster' ? parseInt(start.value, start.value.startsWith('$') ? 16 : 10) : this.parseAddr(start.value);
      if (s === undefined || isNaN(s)) { toast('Enter a start address', true); return; }
      const e = end.value ? this.parseAddr(end.value) ?? s : s;
      c.addBreakpoint(k, k === 'raster' ? s : s, e, cond.value.trim() || undefined);
      start.value = end.value = cond.value = '';
      this.updateBps();
      this.refresh(true);
    };
    const irq = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: c.breakOnIrq, onChange: (e: Event) => (c.breakOnIrq = (e.target as HTMLInputElement).checked) }), 'break on IRQ/NMI');
    const jam = h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: c.breakOnJam, onChange: (e: Event) => (c.breakOnJam = (e.target as HTMLInputElement).checked) }), 'break on JAM');
    this.els.bps = h('div', {});
    el.append(h('div', { class: 'panel-head' }, h('h3', {}, 'Breakpoints'), kind, start, end, cond, btn('Add', { cls: 'small primary', onClick: add })),
      h('div', { class: 'panel-body' }, h('div', { class: 'row', style: 'margin-bottom:6px' }, irq, jam,
        h('span', { class: 'hint' }, 'Click the gutter in the disassembly to toggle; double-click a line to run to it.')), this.els.bps));
    this.els.bps.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const id = +(t.closest<HTMLElement>('[data-id]')?.dataset.id ?? 0);
      if (!id) return;
      if (t.dataset.act === 'del') c.removeBreakpoint(id);
      else if (t.dataset.act === 'tog') { const b = c.breakpoints.find((x) => x.id === id); if (b) b.enabled = !b.enabled; c.rebuildBpFlags(); }
      this.updateBps();
      this.refresh(true);
    });
  }
  private updateBps(): void {
    const el = this.els.bps;
    if (!el?.isConnected) return;
    const c = this.app.c64;
    const list = c.breakpoints.filter((b) => !b.temporary);
    if (!list.length) { el.innerHTML = '<p class="muted">No breakpoints.</p>'; return; }
    el.innerHTML = `<table class="kv"><tr><th></th><th>#</th><th>type</th><th>address</th><th>condition</th><th>hits</th><th></th></tr>${list.map((b) =>
      `<tr data-id="${b.id}"><td><input type="checkbox" data-act="tog" ${b.enabled ? 'checked' : ''}></td><td>${b.id}</td><td>${b.kind}</td><td>${b.kind === 'raster' ? 'line ' + b.start : '$' + hex4(b.start) + (b.end !== b.start ? '–$' + hex4(b.end) : '')}${c.labels.get(b.start) ? ' ' + esc(c.labels.get(b.start)!) : ''}</td><td>${esc(b.condition ?? '')}</td><td>${b.hits}</td><td><button class="btn small" data-act="del">✕</button></td></tr>`).join('')}</table>`;
  }
}

function note(hz: number): string {
  if (hz < 16) return '—';
  const n = Math.round(12 * Math.log2(hz / 440) + 57);
  return NOTE_NAMES[((n % 12) + 12) % 12] + Math.floor(n / 12);
}
