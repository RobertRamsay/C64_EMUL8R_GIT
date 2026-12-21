// Picture editors linked from the Ultimate BASIC editor:
//  - a sprite frame drawn in a "sprite define" block (the . / # / 1 2 3 rows), written back as rows
//  - a character set file named by "include charset", saved back to the file
// Both keep the bytes as the C64 does and only decode them for the view, so switching
// between hires and multicolour shows the same bytes the way the VIC-II would.

import type { App } from '../app';
import { btn, h, toast } from './dom';
import { cssColour } from './spriteEditor';

/** Preview colours: see-through / background, colour 1, own colour (or hires ink), colour 2. */
const SPRITE_COLS = [6, 10, 1, 7];
const CHAR_COLS = [6, 1, 14, 7];

/** Bit-pair or bit reading/writing on a row of bytes, as the VIC-II reads them. */
function getPx(bytes: Uint8Array, rowStart: number, x: number, mc: boolean): number {
  if (mc) return (bytes[rowStart + (x >> 2)] >> (6 - 2 * (x & 3))) & 3;
  return (bytes[rowStart + (x >> 3)] >> (7 - (x & 7))) & 1;
}
function setPx(bytes: Uint8Array, rowStart: number, x: number, mc: boolean, v: number): void {
  if (mc) {
    const i = rowStart + (x >> 2), s = 6 - 2 * (x & 3);
    bytes[i] = (bytes[i] & ~(3 << s)) | ((v & 3) << s);
  } else {
    const i = rowStart + (x >> 3), m = 0x80 >> (x & 7);
    bytes[i] = v ? bytes[i] | m : bytes[i] & ~m;
  }
}

/**
 * A grid of pixels over some bytes: `rows` rows of `rowBytes` bytes each, starting at `base`.
 * Left button paints the pen, right button paints 0.
 */
class Painter {
  readonly canvas: HTMLCanvasElement;
  pen = 1;
  mc = false;
  base = 0;
  onChange: () => void = () => {};
  onStroke: () => void = () => {};
  private painting = -1;

  constructor(private bytes: Uint8Array, private rowBytes: number, private rows: number, private cell: number, private colour: (v: number) => string) {
    this.canvas = h('canvas', { class: 'ubpx-grid' });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.onStroke();
      this.painting = e.button === 2 ? 0 : this.pen;
      this.paintAt(e);
    });
    this.canvas.addEventListener('mousemove', (e) => { if (this.painting >= 0) this.paintAt(e); });
    window.addEventListener('mouseup', this.endStroke);
  }

  private endStroke = () => { this.painting = -1; };
  dispose(): void { window.removeEventListener('mouseup', this.endStroke); }

  get width(): number { return this.rowBytes * (this.mc ? 4 : 8); }

  private paintAt(e: MouseEvent): void {
    const r = this.canvas.getBoundingClientRect();
    const pw = this.canvas.width / this.width;
    const x = Math.floor(((e.clientX - r.left) / r.width) * this.canvas.width / pw);
    const y = Math.floor(((e.clientY - r.top) / r.height) * this.canvas.height / this.cell);
    if (x < 0 || y < 0 || x >= this.width || y >= this.rows) return;
    if (getPx(this.bytes, this.base + y * this.rowBytes, x, this.mc) === this.painting) return;
    setPx(this.bytes, this.base + y * this.rowBytes, x, this.mc, this.painting);
    this.draw();
    this.onChange();
  }

  draw(): void {
    const w = this.rowBytes * 8 * this.cell, hgt = this.rows * this.cell;
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== hgt) this.canvas.height = hgt;
    const g = this.canvas.getContext('2d')!;
    const pw = w / this.width;
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.width; x++) {
        g.fillStyle = this.colour(getPx(this.bytes, this.base + y * this.rowBytes, x, this.mc));
        g.fillRect(x * pw, y * this.cell, pw, this.cell);
      }
    }
    g.strokeStyle = 'rgba(0,0,0,.35)';
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 0; x <= this.width; x++) { g.moveTo(x * pw + .5, 0); g.lineTo(x * pw + .5, hgt); }
    for (let y = 0; y <= this.rows; y++) { g.moveTo(0, y * this.cell + .5); g.lineTo(w, y * this.cell + .5); }
    g.stroke();
  }
}

/** Pen buttons for 2 or 4 values. */
function penBar(names: string[], colour: (v: number) => string, pick: (v: number) => void, hiresInk: number): { el: HTMLElement; set: (n: number, mc: boolean) => void } {
  const el = h('div', { class: 'ubpx-pens' });
  const set = (pen: number, mc: boolean) => {
    el.textContent = '';
    const vals = mc ? [0, 1, 2, 3] : [0, 1];
    for (const v of vals) {
      const label = mc ? names[v] : v ? 'Pixel' : 'Clear';
      const b = h('button', { class: 'ubpx-pen' + (v === pen ? ' on' : ''), type: 'button', title: `${label} (key ${v === 0 ? '0' : v})` },
        h('i', { style: `background:${colour(mc ? v : v ? hiresInk : 0)}` }), label);
      b.addEventListener('click', () => { pick(v); set(v, mc); });
      el.append(b);
    }
  };
  return { el, set };
}

function modal(title: string, body: HTMLElement, foot: HTMLElement[], onClose: () => void): HTMLElement {
  const back = h('div', { class: 'modal-back' },
    h('div', { class: 'modal ubpx-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', {}, title), h('span', { class: 'tb-spacer' }), btn('', { icon: 'close', cls: 'icon small', title: 'Close', onClick: onClose })),
      h('div', { class: 'modal-page' }, body),
      h('div', { class: 'modal-foot' }, ...foot)));
  back.addEventListener('close', onClose);
  return back;
}

// ------------------------------------------------------------- sprite frames
/** The 63 bytes a "sprite define" block's rows stand for, and whether they're multicolour (as the compiler reads them). */
export function rowsToBytes(rows: string[]): { bytes: Uint8Array; mc: boolean } {
  const mc = rows.some((r) => /[123]/.test(r));
  const bytes = new Uint8Array(63);
  rows.slice(0, 21).forEach((r, y) => {
    const t = r.replace(/\s+/g, '');
    for (let x = 0; x < t.length && x < (mc ? 12 : 24); x++) {
      const v = mc ? (t[x] === '.' ? 0 : Number(t[x]) || 0) : (t[x] !== '.' && t[x] !== '0' ? 1 : 0);
      setPx(bytes, y * 3, x, mc, v);
    }
  });
  return { bytes, mc };
}

/** Rows to write back: as many as were there, or down to the last row with something on it. */
export function bytesToRows(bytes: Uint8Array, mc: boolean, minRows: number): string[] {
  const rows: string[] = [];
  for (let y = 0; y < 21; y++) {
    let s = '';
    for (let x = 0; x < (mc ? 12 : 24); x++) {
      const v = getPx(bytes, y * 3, x, mc);
      s += mc ? (v ? String(v) : '.') : v ? '#' : '.';
    }
    rows.push(s);
  }
  let last = 0;
  rows.forEach((r, i) => { if (/[^.]/.test(r)) last = i + 1; });
  return rows.slice(0, Math.max(1, minRows, last));
}

/** Draw a sprite frame. Resolves to the new rows, or null when cancelled. */
export function editSpriteFrame(app: App, frame: number, rows: string[]): Promise<string[] | null> {
  return new Promise((resolve) => {
    const start = rowsToBytes(rows);
    const bytes = start.bytes.slice();
    const pal = (c: number) => cssColour(app.video.palette[c]);
    const painter: Painter = new Painter(bytes, 3, 21, 16, (v): string => pal(painter.mc ? SPRITE_COLS[v] : v ? SPRITE_COLS[2] : SPRITE_COLS[0]));
    painter.mc = start.mc;
    const preview = h('canvas', { class: 'ubpx-preview', width: 24, height: 21 });
    const drawPreview = () => {
      const g = preview.getContext('2d')!;
      for (let y = 0; y < 21; y++) for (let x = 0; x < 24; x++) {
        const v = painter.mc ? getPx(bytes, y * 3, x >> 1, true) : getPx(bytes, y * 3, x, false);
        g.fillStyle = pal(painter.mc ? SPRITE_COLS[v] : v ? SPRITE_COLS[2] : SPRITE_COLS[0]);
        g.fillRect(x, y, 1, 1);
      }
    };
    const undo: Uint8Array[] = [];
    painter.onStroke = () => { undo.push(bytes.slice()); if (undo.length > 100) undo.shift(); };
    painter.onChange = drawPreview;
    const pens = penBar(['See-through', 'Colour 1', 'Own colour', 'Colour 2'], (v) => pal(SPRITE_COLS[v]), (v) => { painter.pen = v; }, 2);
    const redraw = () => { painter.draw(); drawPreview(); pens.set(painter.pen, painter.mc); modeBtn.textContent = painter.mc ? 'Multicolour' : 'Hires'; };
    const act = (f: () => void) => () => { painter.onStroke(); f(); redraw(); };
    const modeBtn = btn('', { cls: 'small', title: 'Hires (24 pixels, . and #) or multicolour (12 wide pixels, . 1 2 3): the same bytes either way, as the VIC-II shows them', onClick: () => { painter.mc = !painter.mc; painter.pen = Math.min(painter.pen, painter.mc ? 3 : 1) || 1; redraw(); } });
    const shift = (dx: number, dy: number) => act(() => {
      const src = bytes.slice();
      const w = painter.mc ? 12 : 24;
      bytes.fill(0);
      for (let y = 0; y < 21; y++) for (let x = 0; x < w; x++) {
        const sx = (x - dx + w) % w, sy = (y - dy + 21) % 21;
        setPx(bytes, y * 3, x, painter.mc, getPx(src, sy * 3, sx, painter.mc));
      }
    });
    const flip = (horiz: boolean) => act(() => {
      const src = bytes.slice();
      const w = painter.mc ? 12 : 24;
      for (let y = 0; y < 21; y++) for (let x = 0; x < w; x++) {
        setPx(bytes, y * 3, x, painter.mc, getPx(src, (horiz ? y : 20 - y) * 3, horiz ? w - 1 - x : x, painter.mc));
      }
    });
    const tools = h('div', { class: 'ubpx-tools' },
      modeBtn,
      btn('Clear', { cls: 'small', onClick: act(() => bytes.fill(0)) }),
      btn('Flip ↔', { cls: 'small', onClick: flip(true) }),
      btn('Flip ↕', { cls: 'small', onClick: flip(false) }),
      btn('←', { cls: 'small', title: 'Move left', onClick: shift(-1, 0) }),
      btn('→', { cls: 'small', title: 'Move right', onClick: shift(1, 0) }),
      btn('↑', { cls: 'small', title: 'Move up', onClick: shift(0, -1) }),
      btn('↓', { cls: 'small', title: 'Move down', onClick: shift(0, 1) }),
      btn('Undo', { cls: 'small', title: 'Undo (Ctrl+Z)', onClick: () => { const u = undo.pop(); if (u) { bytes.set(u); redraw(); } } }));
    const done = (v: string[] | null) => { painter.dispose(); back.remove(); window.removeEventListener('keydown', keys, true); resolve(v); };
    const ok = () => done(bytesToRows(bytes, painter.mc, rows.length));
    const keys = (e: KeyboardEvent) => {
      const max = painter.mc ? 3 : 1;
      if (/^[0-3]$/.test(e.key) && +e.key <= max) { painter.pen = +e.key; pens.set(painter.pen, painter.mc); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { const u = undo.pop(); if (u) { bytes.set(u); redraw(); } }
      else if (e.key === 'Enter') ok();
      else return;
      e.preventDefault(); e.stopPropagation();
    };
    const body = h('div', { class: 'ubpx-body' },
      h('div', { class: 'ubpx-side' }, pens.el, tools,
        h('div', { class: 'ubpx-note' }, 'Left button draws with the chosen colour, right button clears. Keys 0-3 pick a colour.'),
        h('div', { class: 'ubpx-prev-wrap' }, preview, h('span', {}, 'actual size × 3'))),
      painter.canvas);
    const back = modal(`Sprite frame ${frame}`, body, [btn('Cancel', { onClick: () => done(null) }), btn('Put in my program', { cls: 'primary', title: 'Write the rows back into the sprite define block (Enter)', onClick: ok })], () => done(null));
    document.body.append(back);
    window.addEventListener('keydown', keys, true);
    redraw();
  });
}

// ------------------------------------------------------------- character sets
export interface CharsetFile {
  /** 2048 bytes: 256 characters of 8 */
  data: Uint8Array;
  /** the load address the file started with (.64c / .prg), kept when saving; null for a raw file */
  header: Uint8Array | null;
  /** where it's saved; '' when it isn't yet */
  path: string;
  /** name to show */
  name: string;
}

/** Read a character set file the way the compiler does (raw, or 2 more bytes of load address). */
export function readCharset(bytes: Uint8Array): { data: Uint8Array; header: Uint8Array | null } | null {
  const data = new Uint8Array(2048);
  if (bytes.length === 2050) { data.set(bytes.subarray(2)); return { data, header: bytes.slice(0, 2) }; }
  if (bytes.length > 2048 || bytes.length % 8) return null;
  data.set(bytes);
  return { data, header: null };
}

const SCREEN_CODE_NAMES = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[£]↑← !"#$%&\'()*+,-./0123456789:;<=>?';

/**
 * Edit a character set. `save(file)` writes it where it belongs and returns the path it
 * went to ('' when the user cancelled a Save as). Resolves when the window closes.
 */
export function editCharset(app: App, file: CharsetFile, save: (f: CharsetFile, saveAs: boolean) => Promise<string>): Promise<void> {
  return new Promise((resolve) => {
    const data = file.data;
    let saved = data.slice();
    let cur = 1;
    const pal = (c: number) => cssColour(app.video.palette[c]);
    const colourOf = (v: number, mc: boolean) => pal(mc ? CHAR_COLS[v] : v ? CHAR_COLS[1] : CHAR_COLS[0]);
    const painter: Painter = new Painter(data, 1, 8, 32, (v): string => colourOf(v, painter.mc));
    const sheet = h('canvas', { class: 'ubpx-sheet', width: 16 * 8, height: 16 * 8, title: 'Click a character to edit it' });
    const info = h('div', { class: 'ubpx-info' });
    const status = h('span', { class: 'ubpx-status' });
    const drawSheet = () => {
      const g = sheet.getContext('2d')!;
      for (let c = 0; c < 256; c++) {
        const ox = (c & 15) * 8, oy = (c >> 4) * 8;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          const v = painter.mc ? getPx(data, c * 8 + y, x >> 1, true) : getPx(data, c * 8 + y, x, false);
          g.fillStyle = colourOf(v, painter.mc);
          g.fillRect(ox + x, oy + y, 1, 1);
        }
      }
      g.strokeStyle = '#ffd84a'; g.lineWidth = 1;
      g.strokeRect((cur & 15) * 8 + .5, (cur >> 4) * 8 + .5, 7, 7);
    };
    const dirty = () => data.some((b, i) => b !== saved[i]);
    const showStatus = () => {
      status.textContent = `${file.path ? file.path.split(/[\\/]/).pop() : 'not saved yet'}${dirty() ? ' (changed)' : ''}`;
      closeBtn.textContent = dirty() && closeArmed ? 'Close without saving' : 'Close';
    };
    const select = (c: number) => {
      cur = c & 255;
      painter.base = cur * 8;
      const name = cur < 64 ? SCREEN_CODE_NAMES[cur] : cur < 128 ? 'graphics' : 'reversed';
      info.textContent = `Character ${cur} ($${cur.toString(16).toUpperCase().padStart(2, '0')}) · screen code for ${name === ' ' ? 'space' : name}`;
      redraw();
    };
    const undo: Uint8Array[] = [];
    const remember = () => { undo.push(data.slice()); if (undo.length > 100) undo.shift(); };
    painter.onStroke = remember;
    painter.onChange = () => { drawSheet(); closeArmed = false; showStatus(); };
    const pens = penBar(['Background', 'Colour 1 ($D022)', 'Colour 2 ($D023)', 'Character colour'], (v) => pal(CHAR_COLS[v]), (v) => { painter.pen = v; }, 1);
    const modeBtn = btn('', { cls: 'small', title: 'Hires (8 pixels) or multicolour (4 wide pixels): the same bytes, as the VIC-II shows them', onClick: () => { painter.mc = !painter.mc; painter.pen = Math.min(painter.pen, painter.mc ? 3 : 1) || 1; redraw(); } });
    const redraw = () => { painter.draw(); drawSheet(); pens.set(painter.pen, painter.mc); modeBtn.textContent = painter.mc ? 'Multicolour' : 'Hires'; showStatus(); };
    const act = (f: () => void) => () => { remember(); f(); closeArmed = false; redraw(); };
    const char = () => data.subarray(cur * 8, cur * 8 + 8);
    // Move whole pixels so the two bits of a multicolour pen stay together.
    const horizontal = (sourceX: (x: number, width: number) => number) => act(() => {
      const dst = char(), src = dst.slice(), w = painter.width;
      for (let y = 0; y < 8; y++) for (let x = 0; x < w; x++) {
        setPx(dst, y, x, painter.mc, getPx(src, y, sourceX(x, w), painter.mc));
      }
    });
    let clip: Uint8Array | null = null;
    const romSet = (lower: boolean) => act(() => data.set(app.c64.chargen.subarray(lower ? 2048 : 0, lower ? 4096 : 2048)));
    const tools = h('div', { class: 'ubpx-tools' },
      modeBtn,
      btn('Clear', { cls: 'small', onClick: act(() => char().fill(0)) }),
      btn('Invert', { cls: 'small', onClick: act(() => char().forEach((b, i, a) => (a[i] = b ^ 255))) }),
      btn('Flip ↔', { cls: 'small', onClick: horizontal((x, w) => w - 1 - x) }),
      btn('Flip ↕', { cls: 'small', onClick: act(() => char().reverse()) }),
      btn('←', { cls: 'small', title: 'Move left', onClick: horizontal((x, w) => (x + 1) % w) }),
      btn('→', { cls: 'small', title: 'Move right', onClick: horizontal((x, w) => (x + w - 1) % w) }),
      btn('↑', { cls: 'small', title: 'Move up', onClick: act(() => { const c = char(); const t = c[0]; c.copyWithin(0, 1); c[7] = t; }) }),
      btn('↓', { cls: 'small', title: 'Move down', onClick: act(() => { const c = char(); const t = c[7]; c.copyWithin(1, 0, 7); c[0] = t; }) }),
      btn('Copy', { cls: 'small', title: 'Copy this character (Ctrl+C)', onClick: () => { clip = char().slice(); toast(`Character ${cur} copied`, false, 1200); } }),
      btn('Paste', { cls: 'small', title: 'Paste onto this character (Ctrl+V)', onClick: () => { if (clip) act(() => char().set(clip!))(); } }),
      btn('Undo', { cls: 'small', title: 'Undo (Ctrl+Z)', onClick: () => { const u = undo.pop(); if (u) { data.set(u); redraw(); } } }));
    const startFrom = h('div', { class: 'ubpx-tools' },
      h('span', { class: 'ubpx-label' }, 'Start again from the C64\'s own letters:'),
      btn('Upper case + graphics', { cls: 'small', onClick: romSet(false) }),
      btn('Lower + upper case', { cls: 'small', onClick: romSet(true) }));
    sheet.addEventListener('mousedown', (e) => {
      const r = sheet.getBoundingClientRect();
      const x = Math.floor((e.clientX - r.left) / r.width * 16), y = Math.floor((e.clientY - r.top) / r.height * 16);
      if (x >= 0 && x < 16 && y >= 0 && y < 16) select(y * 16 + x);
    });
    let closeArmed = false, saving = false;
    const done = () => { painter.dispose(); back.remove(); window.removeEventListener('keydown', keys, true); resolve(); };
    const close = () => {
      if (saving) return;
      if (dirty() && !closeArmed) { closeArmed = true; showStatus(); toast('Not saved: Save, or press Close again to leave without saving', false, 3000); return; }
      done();
    };
    const doSave = async (saveAs: boolean) => {
      if (saving) return;
      saving = true;
      const snapshot = data.slice();
      let p: string;
      try { p = await save({ ...file, data: snapshot }, saveAs || !file.path); }
      finally { saving = false; }
      if (!p) return;
      file.path = p;
      saved = snapshot;
      closeArmed = false;
      showStatus();
      toast(`Saved ${p.split(/[\\/]/).pop()}`, false, 1500);
    };
    const keys = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      const max = painter.mc ? 3 : 1;
      if (!ctrl && /^[0-3]$/.test(e.key) && +e.key <= max) { painter.pen = +e.key; pens.set(painter.pen, painter.mc); }
      else if (ctrl && k === 'z') { const u = undo.pop(); if (u) { data.set(u); redraw(); } }
      else if (ctrl && k === 'c') { clip = char().slice(); toast(`Character ${cur} copied`, false, 1200); }
      else if (ctrl && k === 'v') { if (clip) act(() => char().set(clip!))(); }
      else if (ctrl && k === 's') void doSave(e.shiftKey);
      else if (e.key === 'ArrowLeft' && !ctrl) select(cur - 1);
      else if (e.key === 'ArrowRight' && !ctrl) select(cur + 1);
      else if (e.key === 'ArrowUp' && !ctrl) select(cur - 16);
      else if (e.key === 'ArrowDown' && !ctrl) select(cur + 16);
      else return;
      e.preventDefault(); e.stopPropagation();
    };
    const closeBtn = btn('Close', { onClick: close });
    const body = h('div', { class: 'ubpx-body' },
      h('div', { class: 'ubpx-side' }, pens.el, tools,
        h('div', { class: 'ubpx-note' }, 'Left button draws, right button clears; keys 0-3 pick a colour, arrow keys pick a character.'),
        h('div', { class: 'ubpx-sheet-wrap' }, sheet), info, startFrom),
      painter.canvas);
    const back = modal(`Character set: ${file.name}`, body, [status, h('span', { class: 'tb-spacer' }), closeBtn,
      btn('Save as…', { onClick: () => void doSave(true) }), btn('Save', { cls: 'primary', title: 'Save (Ctrl+S)', onClick: () => void doSave(false) })], close);
    document.body.append(back);
    window.addEventListener('keydown', keys, true);
    select(cur);
  });
}
