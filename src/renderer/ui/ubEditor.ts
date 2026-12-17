// Ultimate BASIC editor: a pane beside the C64 screen. Type a program,
// Ctrl+Enter (or F5) compiles it to machine code and runs it. Mistakes are
// checked while typing and shown in plain English under the code.

import type { App } from '../app';
import { compile, type CompileResult } from '../../core/ubasic/codegen';
import { BUILTINS, COLOURS, NAMED, RESERVED, UBError, includedFiles } from '../../core/ubasic/parser';
import { KERNAL_NAMES, RUNTIME_NOTES } from '../../core/ubasic/runtime';
import { disassemble } from '../../core/disasm';
import { btn, dropdown, h, menuItem, toast } from './dom';
import { UBAssist } from './ubAssist';
import { openReference } from './ubReference';
import ex01 from '../../../examples/ultimate-basic/01-hello.ub';
import ex02 from '../../../examples/ultimate-basic/02-colours.ub';
import ex03 from '../../../examples/ultimate-basic/03-numbers.ub';
import ex04 from '../../../examples/ultimate-basic/04-decisions.ub';
import ex05 from '../../../examples/ultimate-basic/05-loops.ub';
import ex06 from '../../../examples/ultimate-basic/06-functions.ub';
import ex07 from '../../../examples/ultimate-basic/07-arrays.ub';
import ex08 from '../../../examples/ultimate-basic/08-random.ub';
import ex09 from '../../../examples/ultimate-basic/09-timing-and-keys.ub';
import ex10 from '../../../examples/ultimate-basic/10-jumps.ub';
import ex11 from '../../../examples/ultimate-basic/11-memory.ub';
import ex12 from '../../../examples/ultimate-basic/12-code-at.ub';
import ex13 from '../../../examples/ultimate-basic/13-sprites.ub';
import ex14 from '../../../examples/ultimate-basic/14-joystick.ub';
import ex15 from '../../../examples/ultimate-basic/15-sprite-motion.ub';
import ex16 from '../../../examples/ultimate-basic/16-collisions.ub';
import ex17 from '../../../examples/ultimate-basic/17-keys.ub';
import ex18 from '../../../examples/ultimate-basic/18-sound.ub';
import ex19 from '../../../examples/ultimate-basic/19-music.ub';
import ex20 from '../../../examples/ultimate-basic/20-game-catch.ub';
import diceExample from '../../../examples/ultimate-basic/dice.ub';
import rocketBin from '../../../examples/ultimate-basic/rocket.bin';

/** files the bundled examples include (found by name while the program isn't saved) */
const EXAMPLE_FILES: Record<string, Uint8Array> = { 'rocket.bin': rocketBin };

const UB_FILTERS = [{ name: 'Ultimate BASIC', extensions: ['ub', 'txt'] }];
const PRG_FILTERS = [{ name: 'C64 program', extensions: ['prg'] }];

const STARTER = `' Welcome to Ultimate BASIC!
' Press Ctrl+Enter (or F5) to run. Esc goes back to the C64.

border C_LIGHT_BLUE
background C_BLUE
ink C_WHITE
cls
print "HELLO FROM ULTIMATE BASIC"
for i = 1 to 5
  print "LINE "; i
next
`;

const EXAMPLES: { name: string; text: string }[] = [
  { name: '01 Hello: printing and comments', text: ex01 },
  { name: '02 Colours: border, background, ink', text: ex02 },
  { name: '03 Numbers: variables and maths', text: ex03 },
  { name: '04 Decisions: if, else, select', text: ex04 },
  { name: '05 Loops: for, repeat, while, forever', text: ex05 },
  { name: '06 Functions and procedures', text: ex06 },
  { name: '07 Arrays', text: ex07 },
  { name: '08 Random numbers', text: ex08 },
  { name: '09 Timing and keys', text: ex09 },
  { name: '10 Jumps: label, goto, gosub', text: ex10 },
  { name: '11 Memory: peek and poke', text: ex11 },
  { name: '12 Code at: where the code goes', text: ex12 },
  { name: '13 Sprites: drawing and showing', text: ex13 },
  { name: '14 Joystick: move a sprite', text: ex14 },
  { name: '15 Sprite motion: glide, drift, bounce, animate', text: ex15 },
  { name: '16 Collisions', text: ex16 },
  { name: '17 Keys: key, keydown, K_ names', text: ex17 },
  { name: '18 Sound: voices, notes, effects', text: ex18 },
  { name: '19 Music: play, filter', text: ex19 },
  { name: '20 Game: catch the stars', text: ex20 },
  { name: 'Game: dice roller', text: diceExample },
];

/** what well-known addresses are, for the machine code view */
const ADDRESS_NOTES: Record<number, string> = {
  0x01: 'memory switches (ROMs on/off)', 0xd011: 'VIC-II control (raster bit 8)', 0xd012: 'raster line', 0xd020: 'border colour',
  0xd021: 'background colour', 0xd022: 'background(1)', 0xd023: 'background(2)', 0xd024: 'background(3)', 0x0286: 'ink (text colour)',
  0x02a6: 'PAL or NTSC', 0xc6: 'keys waiting', 0xdc04: 'CIA timer', 0xa1: 'clock', 0xa2: 'clock',
  0xd015: 'sprites on', 0xd010: 'sprite x bit 8', 0xd01c: 'sprite multicolour', 0xd01d: 'sprite wide', 0xd017: 'sprite tall', 0xd01b: 'sprite behind',
  0xd025: 'sprite colour1', 0xd026: 'sprite colour2', 0xd01e: 'sprite-sprite collisions', 0xd01f: 'sprite-background collisions',
  0xdc00: 'joystick 2 / keyboard', 0xdc01: 'joystick 1 / keyboard', 0x0314: 'interrupt vector', 0xd019: 'VIC-II interrupt', 0xd01a: 'VIC-II interrupt on',
  ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [[0xd027 + i, `sprite ${i} colour`], [0x07f8 + i, `sprite ${i} picture`]]).flat()),
  ...KERNAL_NAMES,
};
const hex4 = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');
const hex2 = (v: number) => v.toString(16).toUpperCase().padStart(2, '0');

// Pepto palette, for the colour marks under C_ names
const SWATCH = ['#3a3a3a', '#ffffff', '#68372b', '#70a4b2', '#6f3d86', '#588d43', '#352879', '#b8c76f',
  '#6f4f25', '#433900', '#9a6759', '#444444', '#6c6c6c', '#9ad284', '#6c5eb5', '#959595'];

/** words shown as commands (some only mean something after another word, like "at" or "times") */
const KEYWORDS = new Set([...RESERVED, 'at', 'times', 'frame', 'frames', 'key', 'seconds', 'second', 'seed', 'stop', 'byref', 'recursive', 'include', 'asm', 'endif', 'wend', 'elseif',
  'speed', 'define', 'sprites', 'music', 'fire', 'edge', 'hit', 'hits', 'moving', 'on', 'off', 'wave', 'envelope', 'pulse', 'note', 'frequency', 'cutoff', 'resonance', 'type',
  'colour1', 'colour2', 'shape', 'multicolour', 'wide', 'tall', 'behind', 'up', 'down', 'left', 'right', 'code',
  'beep', 'zap', 'explosion', 'pickup', 'jump']);

/** Does this line open a block (so the next line is indented one step further)? One-line forms with ":" don't. */
function opensBlock(line: string): boolean {
  const code = line.replace(/'.*$/, '').trim().toLowerCase();
  if (code.includes(':')) return false;
  if (/^if\b/.test(code)) return /\bthen$/.test(code) || !/\bthen\b/.test(code);
  return /^(else|elseif|for|while|forever|function|procedure|select|case|repeat)\b/.test(code);
}

interface Problem { line: number; col: number; msg: string; kind: 'err' | 'warn' }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Colour one line of source as HTML. `errCol` (1-based) marks the word with the mistake. */
function highlightLine(line: string, errCol?: number): string {
  let out = '';
  let i = 0;
  const mark = (start: number, end: number, cls: string, extra = '') => {
    let text = esc(line.slice(start, end));
    if (errCol !== undefined && errCol - 1 >= start && errCol - 1 < end) text = `<span class="errtok">${text}</span>`;
    return cls ? `<span class="${cls}"${extra}>${text}</span>` : text;
  };
  while (i < line.length) {
    const c = line[i];
    if (c === "'" || (c === '/' && line[i + 1] === '/') || (c === ';' && !line.slice(0, i).trim())) { out += mark(i, line.length, 'com'); break; }
    if (c === '"') {
      let j = line.indexOf('"', i + 1);
      j = j < 0 ? line.length : j + 1;
      out += mark(i, j, 'str'); i = j; continue;
    }
    if (/[0-9]/.test(c) || ((c === '$' || c === '%') && /[0-9a-f]/i.test(line[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-f]/i.test(line[j])) j++;
      out += mark(i, j, 'num'); i = j; continue;
    }
    if (/[a-z_]/i.test(c)) {
      let j = i;
      while (j < line.length && /[a-z0-9_$]/i.test(line[j])) j++;
      const w = line.slice(i, j).toLowerCase();
      if (w === 'rem') { out += mark(i, line.length, 'com'); break; }
      if (w.startsWith('c_') && COLOURS[w.slice(2).replace('gray', 'grey')] !== undefined) {
        out += mark(i, j, 'col', ` style="--sw:${SWATCH[COLOURS[w.slice(2).replace('gray', 'grey')]]}"`);
      } else out += mark(i, j, BUILTINS[w] ? 'fn' : KEYWORDS.has(w) ? 'kw' : NAMED[w] !== undefined ? 'named' : '');
      i = j; continue;
    }
    out += mark(i, i + 1, '');
    i++;
  }
  // the mistake is at the end of the line (e.g. something missing): mark a space there
  if (errCol !== undefined && errCol - 1 >= line.length) out += '<span class="errtok"> </span>';
  return out;
}

export class UBEditor {
  private pane: HTMLElement;
  private ta: HTMLTextAreaElement;
  private pre: HTMLPreElement;
  private gutter: HTMLElement;
  private problemsEl: HTMLElement;
  private fileEl: HTMLElement;
  private problems: Problem[] = [];
  private checkTimer = 0;
  private lastGood: CompileResult | null = null;
  /** included files read so far, by the path written in the program; paths already tried */
  private files = new Map<string, Uint8Array>();
  private tried = new Set<string>();
  private mcEl: HTMLElement;
  private memEl: HTMLElement;
  private mcBtn: HTMLButtonElement;
  private assist: UBAssist;
  readonly button: HTMLButtonElement;

  constructor(private app: App) {
    this.pane = document.getElementById('ub-pane')!;
    const s = app.settings.ub;
    this.button = btn('Ultimate BASIC', { icon: 'code', title: 'Ultimate BASIC: write a program in plain English and run it (Ctrl+E)', onClick: () => this.toggle() });

    this.ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Ultimate BASIC program' }) as HTMLTextAreaElement;
    this.pre = h('pre', { 'aria-hidden': 'true' });
    this.gutter = h('div', { class: 'ub-gutter', 'aria-hidden': 'true' });
    this.problemsEl = h('div', { class: 'ub-problems' });
    this.fileEl = h('span', { class: 'ub-file' });
    this.mcEl = h('div', { class: 'ub-mc' });
    this.memEl = h('div', { class: 'ub-mem' });
    this.mcBtn = btn('Machine code', { cls: 'small', title: 'Show the 6502 machine code made from the line the cursor is on', onClick: () => this.setMc(!this.app.settings.ub.mc) });

    const examples = btn('Examples', { cls: 'small', title: 'Open an example program' });
    // dropdown() wraps the button: put the wrapper in the bar, not the bare button
    const examplesMenu = dropdown(examples, () => EXAMPLES.map((ex) => menuItem(ex.name, () => void this.replace(ex.text, '', ex.name))));
    const resize = h('div', { class: 'ub-resize', title: 'Drag to resize' });
    const code = h('div', { class: 'ub-code' }, this.pre, this.ta);
    this.assist = new UBAssist(this.ta, code, () => this.changed(), (name) => this.reference(name));

    this.pane.append(
      h('div', { class: 'ub-bar' },
        h('span', { class: 'ub-title' }, 'Ultimate BASIC'),
        btn('Run', { icon: 'play', cls: 'small primary', title: 'Compile and run (Ctrl+Enter or F5)', onClick: () => void this.run() }),
        btn('New', { cls: 'small', title: 'Start a new program', onClick: () => void this.replace(STARTER, '', 'new program') }),
        btn('Open…', { icon: 'open', cls: 'small', title: 'Open a .ub file (Ctrl+O while typing)', onClick: () => void this.open() }),
        btn('Save', { icon: 'save', cls: 'small', title: 'Save (Ctrl+S while typing; Ctrl+Shift+S saves as)', onClick: () => void this.save(false) }),
        btn('Build .prg…', { icon: 'disk', cls: 'small', title: 'Save the compiled program as a .prg that runs on any C64', onClick: () => void this.buildPrg() }),
        examplesMenu,
        btn('Reference', { icon: 'help', cls: 'small', title: 'Every command, with examples (F1 on a word opens its page)', onClick: () => this.reference() }),
        this.mcBtn,
        this.fileEl,
        h('span', { class: 'tb-spacer' }),
        btn('', { icon: 'close', cls: 'icon small', title: 'Close the editor (Ctrl+E)', onClick: () => this.toggle(false) })),
      h('div', { class: 'ub-body' }, this.gutter, code),
      this.assist.hint,
      this.mcEl,
      this.memEl,
      this.problemsEl,
      resize);

    this.ta.value = s.text || STARTER;
    this.pane.style.width = `${s.width}px`;
    this.ta.addEventListener('input', () => this.changed());
    this.ta.addEventListener('scroll', () => this.syncScroll());
    this.ta.addEventListener('keydown', (e) => this.onKey(e));
    for (const ev of ['keyup', 'click', 'focus']) this.ta.addEventListener(ev, () => this.updateMc());
    this.setMc(s.mc);
    this.ta.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
    resize.addEventListener('mousedown', (e) => this.startResize(e));
    this.paint();
    this.check();
    this.setOpen(s.open, false);
  }

  get isOpen(): boolean { return !this.pane.hidden; }

  toggle(on = !this.isOpen): void { this.setOpen(on, true); }

  private setOpen(on: boolean, focus: boolean): void {
    this.pane.hidden = !on;
    this.button.classList.toggle('on', on);
    if (this.app.settings.ub.open !== on) { this.app.settings.ub.open = on; this.app.persist(); }
    if (on && focus) this.ta.focus();
    if (!on) document.getElementById('screen-wrap')?.focus();
  }

  // ------------------------------------------------------------ text
  private changed(): void {
    this.app.settings.ub.text = this.ta.value;
    this.app.persist();
    this.paint();
    clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => this.check(), 350);
  }

  private get dirty(): boolean { return this.ta.value !== this.app.settings.ub.saved; }

  private paint(): void {
    const lines = this.ta.value.split('\n');
    const err = this.problems.find((p) => p.kind === 'err');
    this.pre.innerHTML = lines.map((l, i) => {
      const html = highlightLine(l, err && err.line === i + 1 ? err.col : undefined);
      return err && err.line === i + 1 ? `<span class="errline">${html || ' '}</span>` : html;
    }).join('\n') + '\n ';
    const marks = new Map(this.problems.map((p) => [p.line, p.kind] as const));
    this.gutter.innerHTML = lines.map((_, i) => {
      const k = marks.get(i + 1);
      return k ? `<span class="${k}">${i + 1}</span>` : String(i + 1);
    }).join('\n') + '\n ';
    const s = this.app.settings.ub;
    const name = s.path ? s.path.split(/[\\/]/).pop()! : 'not saved yet';
    this.fileEl.textContent = name;
    this.fileEl.title = s.path || 'This program is kept in the editor; use Save to put it in a file';
    this.fileEl.classList.toggle('dirty', !!s.path && this.dirty);
    this.syncScroll();
  }

  private syncScroll(): void {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
  }

  /** Compile in the background to show mistakes while typing. */
  private check(): CompileResult | null {
    let result: CompileResult | null = null;
    try {
      const inc = includedFiles(this.ta.value);
      if (inc.some((p) => !this.files.has(p) && !this.tried.has(p))) void this.loadIncludes(false);
      result = compile(this.ta.value, { files: this.files });
      this.problems = result.warnings.map((w) => ({ line: w.line, col: w.col, msg: w.message, kind: 'warn' as const }));
    } catch (e) {
      if (!(e instanceof UBError)) { console.error(e); this.problems = [{ line: 1, col: 1, msg: 'The compiler hit a problem: ' + (e as Error).message, kind: 'err' }]; }
      else this.problems = [{ line: e.line, col: e.col, msg: e.message, kind: 'err' }];
    }
    if (result) this.lastGood = result;
    this.paint();
    this.showProblems(result);
    this.updateMem(result);
    this.updateMc();
    return result;
  }

  // ------------------------------------------------------------ machine code view
  private setMc(on: boolean): void {
    this.mcEl.hidden = !on;
    this.mcBtn.classList.toggle('on', on);
    if (this.app.settings.ub.mc !== on) { this.app.settings.ub.mc = on; this.app.persist(); }
    if (on) this.updateMc();
  }

  private cursorLine(): number { return this.ta.value.slice(0, this.ta.selectionStart).split('\n').length; }

  /** The machine code made from the line the cursor is on. */
  private updateMc(): void {
    if (this.mcEl.hidden) return;
    const el = this.mcEl;
    const line = this.cursorLine();
    const src = (this.ta.value.split('\n')[line - 1] ?? '').trim();
    const r = this.lastGood;
    const head = (text: string) => h('div', { class: 'ub-mc-head' }, text);
    el.textContent = '';
    const err = this.problems.find((p) => p.kind === 'err');
    if (err || !r) {
      el.append(head(`Line ${line}`), h('div', { class: 'ub-mc-note' }, err ? `Fix the problem on line ${err.line} to see the machine code.` : 'No machine code yet.'));
      return;
    }
    // the code for a line: from each of its entries up to the next entry
    const map = r.lineMap;
    const endOfAll = r.labels.find((l) => l.name === 'end of program')?.addr ?? r.codeEnd;
    const ranges: [number, number][] = [];
    map.forEach((m, i) => {
      if (m.line !== line) return;
      let end = endOfAll;
      for (let j = i + 1; j < map.length; j++) if (map[j].addr >= m.addr) { end = map[j].addr; break; }
      if (end > m.addr) ranges.push([m.addr, end]);
    });
    const bytes = ranges.reduce((n, [a, b]) => n + b - a, 0);
    if (!bytes) {
      const why = !src ? 'An empty line makes no machine code.'
        : /^('|\/\/|;|rem\b)/i.test(src) ? 'A comment makes no machine code: it is only for people reading the program.'
          : /^(dim|const|shared|code\s+at)\b/i.test(src) ? 'This line sets things up while compiling, so it makes no code of its own.'
            : 'This line makes no code of its own (its block\'s code sits on other lines).';
      el.append(head(`Line ${line}`), h('div', { class: 'ub-mc-note' }, why));
      return;
    }
    el.append(head(`Line ${line} → ${bytes} byte${bytes === 1 ? '' : 's'} of machine code at ${hex4(ranges[0][0])}`));
    const names = new Map(r.labels.map((l) => [l.addr, l.name] as const));
    const peek = (a: number) => r.image[a - r.start] ?? 0;
    const label = (a: number) => names.get(a);
    const list = h('div', { class: 'ub-mc-list' });
    for (const [from, to] of ranges) {
      for (let a = from; a < to;) {
        const d = disassemble(peek, a, label);
        const note = d.target !== undefined
          ? (names.has(d.target) && d.text.startsWith('JSR') ? RUNTIME_NOTES[names.get(d.target)!] ?? `call ${names.get(d.target)}` : ADDRESS_NOTES[d.target] ?? '')
          : '';
        list.append(h('div', { class: 'ub-mc-row' },
          h('span', { class: 'a' }, hex4(a)),
          h('span', { class: 'b' }, d.bytes.map(hex2).join(' ')),
          h('span', { class: 'i' }, d.text),
          h('span', { class: 'n' }, note ? '; ' + note : '')));
        a += d.len;
      }
    }
    el.append(list);
  }

  // ------------------------------------------------------------ memory bar
  /** The whole 64 KB of the C64, and where the program sits in it. */
  private updateMem(r: CompileResult | null): void {
    const el = this.memEl;
    if (!r) { if (!this.lastGood) el.textContent = ''; el.classList.add('stale'); return; }
    el.classList.remove('stale');
    el.textContent = '';
    const loaderTo = r.loaderEnd ? r.loaderEnd + r.image.length : r.start;
    type Seg = { from: number; to: number; cls: string; what: string };
    const fixed: Seg[] = [
      { from: 0x0000, to: 0x0400, cls: 'sys', what: 'C64 work area: zero page, stack, KERNAL variables' },
      { from: 0x0400, to: 0x0800, cls: 'scr', what: 'screen memory' },
      { from: 0x0800, to: 0xa000, cls: 'free', what: 'free memory' },
      { from: 0xa000, to: 0xc000, cls: 'rom', what: 'BASIC ROM (free memory under it)' },
      { from: 0xc000, to: 0xd000, cls: 'free', what: 'free memory ($C000 block)' },
      { from: 0xd000, to: 0xe000, cls: 'io', what: 'I/O chips: VIC-II, SID, CIAs, colour memory' },
      { from: 0xe000, to: 0x10000, cls: 'rom', what: 'KERNAL ROM' },
    ];
    const used: Seg[] = [
      { from: 0x0801, to: loaderTo, cls: 'ldr', what: r.loaderEnd ? 'BASIC line, loader and the copy it moves (free once running)' : 'BASIC line that starts the program (10 SYS2061)' },
      { from: r.start, to: r.codeEnd, cls: 'code', what: `your program: ${r.codeEnd - r.start} bytes of machine code` },
      { from: Math.max(r.codeEnd, r.sprites && r.sprites.from >= r.codeEnd ? r.sprites.to : 0), to: r.end, cls: 'vars', what: 'variables' },
      ...(r.sprites ? [{ from: r.sprites.from, to: r.sprites.to, cls: 'spr', what: `sprite pictures: ${(r.sprites.to - r.sprites.from) / 64} frames (the VIC-II reads them here)` }] : []),
    ].filter((x) => x.to > x.from);
    // cut the map at every edge and colour each piece by the top-most thing there
    const edges = [...new Set([...fixed, ...used].flatMap((x) => [x.from, x.to]))].sort((a, b) => a - b);
    const bar = h('div', { class: 'ub-mem-bar' });
    let last: HTMLElement | null = null, lastCls = '';
    for (let i = 0; i < edges.length - 1; i++) {
      const from = edges[i], to = edges[i + 1];
      const seg = [...used].reverse().find((x) => x.from <= from && x.to >= to) ?? fixed.find((x) => x.from <= from && x.to >= to)!;
      const title = `${hex4(from)}-${hex4(to - 1)}: ${seg.what}`;
      if (last && lastCls === seg.cls + seg.what) {
        last.style.flexGrow = String(Number(last.style.flexGrow) + (to - from));
        last.title = `${last.title.split(':')[0].split('-')[0]}-${hex4(to - 1)}:${title.split(':').slice(1).join(':')}`;
        continue;
      }
      last = h('span', { class: seg.cls, title, style: `flex-grow:${to - from}` });
      lastCls = seg.cls + seg.what;
      bar.append(last);
    }
    const inUse = (from: number, to: number) => [...used].reduce((n, u) => n + Math.max(0, Math.min(to, u.to) - Math.max(from, u.from)), 0);
    const freeLow = (0xa000 - 0x0801) - inUse(0x0801, 0xa000);
    const freeC = 0x1000 - inUse(0xc000, 0xd000);
    el.append(bar, h('div', { class: 'ub-mem-text' },
      `Code ${hex4(r.start)}-${hex4(r.codeEnd - 1)} (${(r.codeEnd - r.start).toLocaleString()} bytes)` +
      (r.sprites ? ` · sprites ${hex4(r.sprites.from)}-${hex4(r.sprites.to - 1)}` : '') +
      ` · variables ${(r.end - Math.max(r.codeEnd, r.sprites && r.sprites.from >= r.codeEnd ? r.sprites.to : 0)).toLocaleString()} bytes · free ${freeLow.toLocaleString()} bytes below $A000, ${freeC.toLocaleString()} at $C000` +
      (r.basicOff ? ' · BASIC off while running' : '')));
  }

  private showProblems(result: CompileResult | null): void {
    const el = this.problemsEl;
    el.textContent = '';
    if (!this.problems.length && result) {
      el.append(h('div', { class: 'ok' }, `✓ No problems · ${result.codeEnd - result.start} bytes of machine code · Ctrl+Enter runs it`));
      return;
    }
    for (const p of this.problems) {
      el.append(h('div', { class: p.kind, title: p.msg, onClick: () => this.goTo(p.line, p.col) },
        `${p.kind === 'err' ? '✖' : '⚠'} Line ${p.line}: ${p.msg}`));
    }
  }

  private goTo(line: number, col: number): void {
    const lines = this.ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    pos += Math.max(0, Math.min(col - 1, (lines[line - 1] ?? '').length));
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    // scroll the line into view
    const top = (line - 1) * 19;
    if (top < this.ta.scrollTop || top > this.ta.scrollTop + this.ta.clientHeight - 40) this.ta.scrollTop = Math.max(0, top - this.ta.clientHeight / 2);
  }

  // ------------------------------------------------------------ running
  /** Read the files the program includes (fresh when `force`, e.g. before running: they may have been edited). */
  private async loadIncludes(force: boolean): Promise<void> {
    let changed = false;
    for (const p of includedFiles(this.ta.value)) {
      if (!force && (this.files.has(p) || this.tried.has(p))) continue;
      this.tried.add(p);
      const data = await this.readInclude(p);
      if (data) { this.files.set(p, data); changed = true; } else if (this.files.delete(p)) changed = true;
    }
    if (changed && !force) this.check();
  }

  private async readInclude(p: string): Promise<Uint8Array | null> {
    const s = this.app.settings.ub;
    const name = p.split(/[\/]/).pop()!;
    const absolute = /^([a-z]:)?[\/]/i.test(p);
    try {
      if (absolute) return await window.host.readFile(p);
      if (s.path) return await window.host.readFile(await window.host.joinPath(await window.host.dirname(s.path), p));
    } catch { /* not there: try the examples */ }
    return EXAMPLE_FILES[name] ?? null;
  }

  async run(): Promise<void> {
    clearTimeout(this.checkTimer);
    await this.loadIncludes(true);
    const r = this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (!r || err) {
      if (err) { toast(`Line ${err.line}: ${err.msg}`, true, 5000); this.goTo(err.line, err.col); }
      return;
    }
    this.app.attach(`${this.baseName()}.prg`, r.prg, true);
    document.getElementById('screen-wrap')?.focus();
  }

  /** The command reference, at a command's page if named. */
  reference(name?: string): void {
    openReference({
      insert: (text) => {
        this.ta.focus();
        const v = this.ta.value, pos = this.ta.selectionStart;
        // at the start of the cursor's line, keeping its indent
        const ls = v.lastIndexOf('\n', pos - 1) + 1;
        const indent = /^[ \t]*/.exec(v.slice(ls))![0];
        this.ta.setSelectionRange(ls, ls);
        this.insert(text.split('\n').map((l) => (l ? indent + l : l)).join('\n'));
      },
      tryIt: (text) => {
        try {
          const r = compile(text, { files: new Map(Object.entries(EXAMPLE_FILES)) });
          this.app.attach('example.prg', r.prg, true);
          toast('Running the example: your program is unchanged (Ctrl+Enter runs yours again)', false, 3500);
          document.getElementById('screen-wrap')?.focus();
        } catch (e) { toast('The example did not compile: ' + (e as Error).message, true, 5000); }
      },
    }, name);
  }

  private baseName(): string {
    const p = this.app.settings.ub.path;
    return p ? p.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '') : 'program';
  }

  private async buildPrg(): Promise<void> {
    await this.loadIncludes(true);
    const r = this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (!r || err) { if (err) { toast(`Fix line ${err.line} first: ${err.msg}`, true, 5000); this.goTo(err.line, err.col); } return; }
    const path = await window.host.saveFile(`${this.baseName()}.prg`, r.prg, PRG_FILTERS);
    if (path) toast(`Saved ${path.split(/[\\/]/).pop()} (${r.prg.length} bytes): it runs on any C64`);
  }

  // ------------------------------------------------------------ files
  /** Ask before throwing away unsaved changes. */
  private async okToDiscard(): Promise<boolean> {
    const s = this.app.settings.ub;
    if (!this.dirty || (!s.path && this.ta.value === STARTER) || !this.ta.value.trim()) return true;
    return new Promise<boolean>((resolve) => {
      const close = (v: boolean) => { back.remove(); resolve(v); };
      const back = h('div', { class: 'modal-back' },
        h('div', { class: 'modal notice' },
          h('div', { class: 'modal-head' }, h('h2', {}, 'Unsaved changes'), btn('', { icon: 'close', cls: 'icon small', onClick: () => close(false) })),
          h('div', { class: 'modal-page' }, h('p', {}, s.path ? `${s.path.split(/[\\/]/).pop()} has changes that aren't saved.` : "This program isn't saved in a file yet.")),
          h('div', { class: 'modal-foot' },
            btn('Cancel', { onClick: () => close(false) }),
            btn('Save first', { onClick: async () => { back.remove(); resolve(await this.save(false)); } }),
            btn("Don't save", { cls: 'primary', onClick: () => close(true) }))));
      back.addEventListener('close', () => close(false));
      document.body.append(back);
    });
  }

  private async replace(text: string, path: string, what: string): Promise<void> {
    if (!(await this.okToDiscard())) return;
    const s = this.app.settings.ub;
    s.path = path;
    this.files.clear(); this.tried.clear();
    s.saved = path ? text : '';
    this.ta.value = text;
    this.ta.scrollTop = 0;
    this.changed();
    this.check();
    this.ta.focus();
    this.ta.setSelectionRange(0, 0);
    if (!path) toast(`Opened ${what}`, false, 1500);
  }

  private async open(): Promise<void> {
    if (!(await this.okToDiscard())) return;
    const s = this.app.settings.ub;
    const f = await window.host.openFile({ filters: UB_FILTERS, defaultPath: s.path || undefined });
    if (!f) return;
    const text = new TextDecoder().decode(f.data).replace(/\r\n/g, '\n');
    s.path = f.path; s.saved = text;
    this.files.clear(); this.tried.clear();
    this.ta.value = text;
    this.ta.scrollTop = 0;
    this.changed();
    this.check();
    this.ta.focus();
  }

  /** Save (to the same file, or ask where). Returns false if cancelled or failed. */
  private async save(saveAs: boolean): Promise<boolean> {
    const s = this.app.settings.ub;
    const text = this.ta.value;
    const data = new TextEncoder().encode(text);
    try {
      if (s.path && !saveAs) await window.host.writeFile(s.path, data);
      else {
        const p = await window.host.saveFile(s.path ? s.path.split(/[\\/]/).pop()! : 'program.ub', data, UB_FILTERS);
        if (!p) return false;
        s.path = p;
        this.files.clear(); this.tried.clear();
      }
    } catch (e) {
      toast('Could not save: ' + (e as Error).message, true, 5000);
      return false;
    }
    s.saved = text;
    this.app.persist();
    this.paint();
    toast(`Saved ${s.path.split(/[\\/]/).pop()}`, false, 1500);
    return true;
  }

  // ------------------------------------------------------------ keys
  private onKey(e: KeyboardEvent): void {
    // F-keys (pause, step, debugger) stay global; everything else belongs to the editor
    if (this.assist.onKey(e)) { e.stopPropagation(); return; }
    if (/^F\d+$/.test(e.key) && e.key !== 'F5') return;
    e.stopPropagation();
    const ctrl = e.ctrlKey || e.metaKey;
    if ((ctrl && e.key === 'Enter') || e.key === 'F5') { e.preventDefault(); void this.run(); return; }
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); void this.save(e.shiftKey); return; }
    if (ctrl && e.code === 'KeyO') { e.preventDefault(); void this.open(); return; }
    if (ctrl && e.code === 'KeyE') { e.preventDefault(); this.toggle(false); return; }
    if (e.key === 'Escape') { e.preventDefault(); document.getElementById('screen-wrap')?.focus(); return; }
    if (e.key === 'Tab' && !ctrl && !e.altKey) { e.preventDefault(); this.indent(e.shiftKey); return; }
    if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey) { e.preventDefault(); this.newline(); }
  }

  private insert(text: string): void {
    // execCommand keeps the browser's undo history (Ctrl+Z) working
    if (!document.execCommand('insertText', false, text)) {
      this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, 'end');
      this.changed();
    }
  }

  private newline(): void {
    const v = this.ta.value, pos = this.ta.selectionStart;
    const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
    const line = v.slice(lineStart, pos);
    let indent = /^\s*/.exec(line)![0];
    if (opensBlock(line)) indent += '  ';
    this.insert('\n' + indent);
  }

  /** Tab: indent (the selected lines, or insert two spaces); Shift+Tab: outdent. */
  private indent(out: boolean): void {
    const ta = this.ta, v = ta.value;
    let { selectionStart: a, selectionEnd: b } = ta;
    if (!out && a === b) { this.insert('  '); return; }
    const start = v.lastIndexOf('\n', a - 1) + 1;
    if (b > a && v[b - 1] === '\n') b--;
    const end = v.indexOf('\n', b) < 0 ? v.length : v.indexOf('\n', b);
    const lines = v.slice(start, end).split('\n');
    const changed = lines.map((l) => (out ? l.replace(/^ {1,2}/, '') : '  ' + l)).join('\n');
    ta.setSelectionRange(start, end);
    this.insert(changed);
    ta.setSelectionRange(start, start + changed.length);
  }

  private startResize(e: MouseEvent): void {
    e.preventDefault();
    const left = this.pane.getBoundingClientRect().left;
    const move = (m: MouseEvent) => {
      const w = Math.max(300, Math.min(window.innerWidth * 0.7, m.clientX - left));
      this.pane.style.width = `${w}px`;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.app.settings.ub.width = Math.round(this.pane.getBoundingClientRect().width);
      this.app.persist();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }
}
