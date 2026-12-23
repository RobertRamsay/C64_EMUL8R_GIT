// An assembler file open in the EMUL8R BASIC editor, in the place of the program's text.
// The editor keeps what's typed (UBEditor.drafts) and saves it; this only shows and changes it.

import { btn, h } from './dom';

export interface AsmViewHost {
  highlight(line: string, errCol?: number): string;
  changed(path: string, text: string): void;
  save(): void;
  close(): void;
  /** keys the editor has everywhere (run, find a script...): true when it took one */
  key(e: KeyboardEvent): boolean;
  /** where a line's code is, in words */
  where(path: string, line: number): string;
}
interface Mark { line: number; col: number; kind: 'err' | 'warn' }

export class AsmView {
  readonly el: HTMLElement;
  path = '';
  private ta!: HTMLTextAreaElement;
  private pre = h('pre', { 'aria-hidden': 'true' });
  private gutter = h('div', { class: 'ub-gutter', 'aria-hidden': 'true' });
  private code = h('div', { class: 'ub-code' }, this.pre);
  private name = h('span', { class: 'ub-asm-name' });
  private info = h('span', { class: 'ub-asm-info' });
  private marks: Mark[] = [];

  constructor(private host: AsmViewHost) {
    this.el = h('div', { class: 'ub-asm', hidden: true },
      h('div', { class: 'ub-asm-bar' }, this.name, this.info, h('span', { class: 'tb-spacer' }),
        btn('Save', { icon: 'save', cls: 'small', title: 'Save this file (Ctrl+S). Run saves it too', onClick: () => host.save() }),
        btn('Back to the program', { cls: 'small', title: 'Show the BASIC program again', onClick: () => host.close() })),
      h('div', { class: 'ub-asm-body' }, this.gutter, this.code));
  }

  get isOpen(): boolean { return !this.el.hidden; }

  open(path: string, text: string): void {
    if (!this.isOpen || path !== this.path) {
      this.path = path;
      this.ta?.remove();
      // a new box for each file, so Ctrl+Z never brings another file's text back
      const ta = this.ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': `Assembler file ${path}` });
      ta.value = text;
      ta.setSelectionRange(0, 0);
      ta.addEventListener('input', () => { this.paint(); this.host.changed(this.path, ta.value); });
      ta.addEventListener('scroll', () => this.sync());
      for (const ev of ['keyup', 'click']) ta.addEventListener(ev, () => this.status());
      ta.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
      ta.addEventListener('keydown', (e) => this.onKey(e));
      this.code.append(ta);
    }
    this.el.hidden = false;
    this.paint();
    this.ta.focus();
  }

  close(): void { this.el.hidden = true; }

  /** Problems in this file, and whether it has changes that aren't saved. */
  update(marks: Mark[], unsaved: boolean): void {
    this.marks = marks;
    this.name.textContent = this.path.split('/').pop()!;
    this.name.title = this.path;
    this.name.classList.toggle('dirty', unsaved);
    this.paint();
  }

  goTo(line: number, col: number): void {
    const lines = this.ta.value.split('\n');
    let pos = Math.min(Math.max(0, col - 1), (lines[line - 1] ?? '').length);
    for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    const top = (line - 1) * 19;
    if (top < this.ta.scrollTop || top > this.ta.scrollTop + this.ta.clientHeight - 40) this.ta.scrollTop = Math.max(0, top - this.ta.clientHeight / 2);
    this.status();
  }

  private paint(): void {
    const lines = this.ta.value.split('\n'), err = this.marks.find((m) => m.kind === 'err');
    this.pre.innerHTML = lines.map((l, i) => {
      const bad = err?.line === i + 1, html = this.host.highlight(l, bad ? err!.col : undefined);
      return bad ? `<span class="errline">${html || ' '}</span>` : html;
    }).join('\n') + '\n ';
    const kinds = new Map(this.marks.map((m) => [m.line, m.kind]));
    this.gutter.innerHTML = lines.map((_, i) => (kinds.has(i + 1) ? `<span class="${kinds.get(i + 1)}">${i + 1}</span>` : String(i + 1))).join('\n') + '\n ';
    this.sync();
    this.status();
  }
  private sync(): void { this.pre.scrollTop = this.gutter.scrollTop = this.ta.scrollTop; this.pre.scrollLeft = this.ta.scrollLeft; }
  private status(): void {
    const line = this.ta.value.slice(0, this.ta.selectionStart).split('\n').length;
    this.info.textContent = `line ${line}${this.host.where(this.path, line)}`;
  }

  private onKey(e: KeyboardEvent): void {
    if (document.querySelector('.modal-back')) { e.preventDefault(); return; }
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (/^F\d+$/.test(e.key) && e.key !== 'F5') return;
    e.stopPropagation();
    if (this.host.key(e)) { e.preventDefault(); return; }
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); this.host.save(); return; }
    const put = (t: string) => { e.preventDefault(); if (!document.execCommand('insertText', false, t)) { this.ta.setRangeText(t, this.ta.selectionStart, this.ta.selectionEnd, 'end'); this.ta.dispatchEvent(new Event('input')); } };
    if (e.key === 'Tab' && !ctrl && !e.altKey && !e.shiftKey) put('    ');
    if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey && !e.isComposing) {
      // the next line starts under this one; under a label, a step in
      const l = this.ta.value.slice(0, this.ta.selectionStart).split('\n').pop()!;
      put('\n' + (/^[.@!]?\w*:\s*$/.test(l) ? '    ' : /^\s*/.exec(l)![0]));
    }
  }
}
