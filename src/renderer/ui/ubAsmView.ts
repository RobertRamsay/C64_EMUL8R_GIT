// An assembler (or other text) file open in the EMUL8R BASIC editor, in the place of the program's
// text. The editor keeps what's typed (UBEditor.drafts) and saves it; this only shows and changes it.
//
// Only the lines on the screen are coloured, so a file of ten thousand lines types as fast as a short one.

import { btn, h } from './dom';

export interface AsmViewHost {
  /** a line's colours; inside: it starts in a block comment */
  highlight(path: string, line: string, inside: boolean, errCol?: number): string;
  /** whether a block comment is open after a line (files without them: always false) */
  commentAfter(path: string, line: string, inside: boolean): boolean;
  changed(path: string, text: string, before: string): void;
  save(): void;
  close(): void;
  /** keys the editor has everywhere (run, find a script...): true when it took one */
  key(e: KeyboardEvent): boolean;
  /** where a line's code is, in words */
  where(path: string, line: number): string;
  /** the lines with breakpoints, or null when this file can't have any */
  breaks(path: string): number[] | null;
  toggleBreak(path: string, line: number): void;
  /** other lines were drawn (what was found is coloured in them again) */
  drawn(): void;
}
interface Mark { line: number; col: number; kind: 'err' | 'warn' }
const ROW = 19, PAD = 8;

export class AsmView {
  readonly el: HTMLElement;
  path = '';
  ta!: HTMLTextAreaElement;
  /** one box per file, so each keeps its own undo history and place */
  private boxes = new Map<string, HTMLTextAreaElement>();
  private pre = h('pre', { 'aria-hidden': 'true' });
  private gutter = h('div', { class: 'ub-gutter', 'aria-hidden': 'true' });
  private code = h('div', { class: 'ub-code' }, this.pre);
  private name = h('span', { class: 'ub-asm-name' });
  private info = h('span', { class: 'ub-asm-info' });
  private back: HTMLButtonElement;
  private marks: Mark[] = [];
  private lines: string[] = [''];
  /** whether each line starts inside a block comment */
  private inside: boolean[] = [];
  private widest = 0;
  private before = '';
  private shown = [-1, -1];
  /** the line the C64 stopped at (0: none in this file) */
  private at = 0;

  constructor(private host: AsmViewHost) {
    this.back = btn('Back to the program', { cls: 'small', title: 'Show the BASIC program again', onClick: () => host.close() });
    this.el = h('div', { class: 'ub-asm', hidden: true },
      h('div', { class: 'ub-asm-bar' }, this.name, this.info, h('span', { class: 'tb-spacer' }),
        btn('Save', { icon: 'save', cls: 'small', title: 'Save this file (Ctrl+S). Run saves it too', onClick: () => host.save() }), this.back),
      h('div', { class: 'ub-asm-body' }, this.gutter, this.code));
    this.gutter.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !host.breaks(this.path)) return;
      e.preventDefault();
      const line = Math.floor((e.clientY - this.gutter.getBoundingClientRect().top - PAD + this.gutter.scrollTop) / ROW) + 1;
      if (line >= 1 && line <= this.lines.length) host.toggleBreak(this.path, line);
    });
    new ResizeObserver(() => { if (this.isOpen) this.draw(); }).observe(this.code);
  }

  get isOpen(): boolean { return !this.el.hidden; }
  /** the coloured text, which characters of the file it has now, and its first line (from 0) */
  get page(): HTMLElement { return this.pre.children[1] as HTMLElement ?? this.pre; }
  get inView(): [number, number, number] {
    const at = (line: number) => this.lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    return [at(this.shown[0]), at(this.shown[1]), Math.max(0, this.shown[0])];
  }

  /** In a project folder there are tabs instead of a way back. */
  tabbed(on: boolean): void { this.back.hidden = on; }

  open(path: string, text: string, focus = true): void {
    if (this.isOpen && path === this.path) { if (focus) this.ta.focus(); return; }
    if (this.ta) this.ta.hidden = true;
    let ta = this.boxes.get(path);
    if (!ta) this.boxes.set(path, ta = this.box(path, text));
    else if (ta.value !== text) ta.value = text;
    this.path = path;
    this.ta = ta;
    ta.hidden = false;
    this.el.hidden = false;
    this.marks = [];
    this.at = 0;
    this.gutter.classList.toggle('breaks', !!this.host.breaks(path));
    this.read();
    this.paint();
    if (focus) ta.focus();
  }

  private box(path: string, text: string): HTMLTextAreaElement {
    const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': `Assembler file ${path}` });
    ta.value = text;
    ta.setSelectionRange(0, 0);
    ta.addEventListener('input', () => { const was = this.before; this.read(); this.shown = [-1, -1]; this.host.changed(this.path, ta.value, was); if (this.shown[0] < 0) this.paint(); });
    ta.addEventListener('scroll', () => this.sync());
    for (const ev of ['keyup', 'click']) ta.addEventListener(ev, () => this.status());
    ta.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
    ta.addEventListener('keydown', (e) => this.onKey(e));
    this.code.append(ta);
    return ta;
  }

  close(): void { this.el.hidden = true; }

  /** Another program changed the file: show it as it is now. */
  reload(path: string, text: string): void {
    const ta = this.boxes.get(path);
    if (!ta || ta.value === text) return;
    const top = ta.scrollTop, pos = Math.min(ta.selectionStart, text.length);
    ta.value = text;
    ta.setSelectionRange(pos, pos);
    ta.scrollTop = top;
    if (path === this.path) { this.read(); this.paint(); }
  }

  /** A file's box isn't needed any more ('' for all of them). */
  forget(path = ''): void {
    for (const [p, ta] of [...this.boxes]) if (!path || p === path) { ta.remove(); this.boxes.delete(p); }
    if (!path || path === this.path) this.path = '';
  }

  /** Problems in this file, and whether it has changes that aren't saved. */
  update(marks: Mark[], unsaved: boolean): void {
    this.marks = marks;
    this.name.textContent = this.path.split('/').pop()!;
    this.name.title = this.path;
    this.name.classList.toggle('dirty', unsaved);
    this.paint();
  }

  goTo(line: number, col: number, focus = true): void {
    let pos = Math.min(Math.max(0, col - 1), (this.lines[line - 1] ?? '').length);
    for (let i = 0; i < line - 1 && i < this.lines.length; i++) pos += this.lines[i].length + 1;
    if (focus) this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    this.reveal(line);
    this.status();
  }

  /** Show where the C64 stopped; the keyboard stays where it is. */
  stoppedAt(line: number): void {
    if (line === this.at) return;
    this.at = line;
    if (line) this.reveal(line);
    this.paint();
  }

  private reveal(line: number): void {
    const top = (line - 1) * ROW;
    if (top < this.ta.scrollTop || top > this.ta.scrollTop + this.ta.clientHeight - 40) this.ta.scrollTop = Math.max(0, top - this.ta.clientHeight / 2);
    this.sync();
  }

  private read(): void {
    this.before = this.ta.value;
    this.lines = this.before.split('\n');
    this.inside = [];
    this.widest = 0;
    let c = false;
    for (const l of this.lines) { this.inside.push(c); c = this.host.commentAfter(this.path, l, c); if (l.length > this.widest) this.widest = l.length; }
  }

  paint(): void { this.shown = [-1, -1]; if (this.ta) { this.sync(); this.status(); } }

  /** Colour the lines in view (and some around them), with a gap above and below as tall as the rest: laying out
   *  every line, even empty ones, takes longer than everything else in a long file. */
  private draw(): void {
    const n = this.lines.length, first = Math.floor(this.ta.scrollTop / ROW), last = first + Math.ceil((this.ta.clientHeight || 600) / ROW);
    if (this.shown[0] <= Math.max(0, first) && this.shown[1] >= Math.min(n, last + 1) && this.shown[0] >= 0) return;
    const a = Math.max(0, first - 60), b = Math.min(n, last + 60), err = this.marks.find((m) => m.kind === 'err');
    this.shown = [a, b];
    const kinds = new Map(this.marks.map((m) => [m.line, m.kind])), stops = new Set(this.host.breaks(this.path) ?? []);
    let code = '', nums = '';
    for (let i = a; i < b; i++) {
      const bad = err?.line === i + 1, html = this.host.highlight(this.path, this.lines[i], this.inside[i], bad ? err!.col : undefined);
      const cls = i + 1 === this.at ? 'nowline' : bad ? 'errline' : '';
      code += (cls ? `<span class="${cls}">${html || ' '}</span>` : html) + '\n';
      const num = [kinds.get(i + 1), stops.has(i + 1) ? 'bp' : '', i + 1 === this.at ? 'now' : ''].filter(Boolean).join(' ');
      nums += (num ? `<span class="${num}">${i + 1}</span>` : String(i + 1)) + '\n';
    }
    const gap = (lines: number) => `<div style="height:${lines * ROW}px"></div>`;
    // the last line: as wide as the widest, so both scroll sideways the same way
    this.pre.innerHTML = `${gap(a)}<div>${code}</div>${gap(n - b)}<div>${' '.repeat(this.widest + 1)}</div>`;
    this.gutter.innerHTML = `${gap(a)}<div>${nums}</div>${gap(n - b)}<div>${' '.repeat(String(n).length)}</div>`;
    this.host.drawn();
  }

  private sync(): void { this.draw(); this.pre.scrollTop = this.gutter.scrollTop = this.ta.scrollTop; this.pre.scrollLeft = this.ta.scrollLeft; }
  private status(): void {
    const line = this.ta.value.slice(0, this.ta.selectionStart).split('\n').length;
    this.info.textContent = `line ${line}${this.host.where(this.path, line)}`;
  }

  /** Type over the selection, so Ctrl+Z undoes it. */
  insert(t: string): void {
    if (!(t ? document.execCommand('insertText', false, t) : document.execCommand('delete'))) { this.ta.setRangeText(t, this.ta.selectionStart, this.ta.selectionEnd, 'end'); this.ta.dispatchEvent(new Event('input')); }
  }

  /** The whole lines the selection (or the cursor) is on: where they start and end. */
  private linesAt(): [number, number] {
    const ta = this.ta, v = ta.value;
    let b = ta.selectionEnd;
    if (b > ta.selectionStart && v[b - 1] === '\n') b--;
    return [v.lastIndexOf('\n', ta.selectionStart - 1) + 1, v.indexOf('\n', b) < 0 ? v.length : v.indexOf('\n', b)];
  }

  /** Change the lines the selection is on. */
  private eachLine(f: (l: string) => string): void {
    const ta = this.ta, v = ta.value, [a, end] = this.linesAt(), now = v.slice(a, end).split('\n').map(f).join('\n');
    if (now === v.slice(a, end)) return;
    ta.setSelectionRange(a, end);
    this.insert(now);
    ta.setSelectionRange(a, a + now.length);
  }

  private onKey(e: KeyboardEvent): void {
    if (document.querySelector('.modal-back:not(.aside)')) { e.preventDefault(); return; }
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (/^F\d+$/.test(e.key) && e.key !== 'F5' && e.key !== 'F3') return;
    e.stopPropagation();
    if (this.host.key(e)) { e.preventDefault(); return; }
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); this.host.save(); return; }
    if (ctrl && (e.key === '/' || e.code === 'Slash')) {
      e.preventDefault();
      const sel = this.ta.value.slice(...this.linesAt()).split('\n');
      const off = sel.every((l) => !l.trim() || /^\s*\/\//.test(l));
      this.eachLine((l) => (off ? l.replace(/^(\s*)\/\/ ?/, '$1') : l.trim() ? '// ' + l : l));
      return;
    }
    if (e.key === 'Tab' && !ctrl && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) this.eachLine((l) => l.replace(/^(\t| {1,4})/, ''));
      else if (this.ta.value.slice(this.ta.selectionStart, this.ta.selectionEnd).includes('\n')) this.eachLine((l) => (l ? '    ' + l : l));
      else this.insert('    ');
    }
    if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // the next line starts under this one; under a label, a step in
      const l = this.ta.value.slice(0, this.ta.selectionStart).split('\n').pop()!;
      this.insert('\n' + (/^[.@!]?\w*:\s*$/.test(l) ? '    ' : /^\s*/.exec(l)![0]));
    }
  }
}
