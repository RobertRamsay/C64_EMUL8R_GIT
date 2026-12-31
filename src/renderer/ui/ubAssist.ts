// EMUL8R BASIC editor help, as in modern code editors: suggestions while
// typing (with descriptions; Tab or Enter accepts), Tab stops in templates,
// a hint line with the syntax of the command at the cursor, and help when
// the mouse rests on a word. Everything comes from the command catalogue.

import { CATALOGUE, entryFor, expandSnippet, type Entry } from '../../core/ubasic/catalogue';
import { RESERVED } from '../../core/ubasic/parser';
import { h } from './dom';

const SWATCH = ['#000000', '#ffffff', '#68372b', '#70a4b2', '#6f3d86', '#588d43', '#352879', '#b8c76f',
  '#6f4f25', '#433900', '#9a6759', '#444444', '#6c6c6c', '#9ad284', '#6c5eb5', '#959595'];
const LINE_H = 19, PAD_X = 10, PAD_Y = 8;

/** words that start a family: after them, suggest the rest ("sprite" -> x(n), on(n) ...) */
const HEADS = new Set(['sprite', 'voice', 'joy', 'filter', 'wait', 'move', 'animate', 'stop', 'random', 'print', 'include', 'background', 'code', 'sprite speed', 'sprite at']);

interface Item { label: string; detail: string; insert: string; entry?: Entry; yours?: boolean; score: number }

const firstSentence = (s: string) => s.replace(/(\.)\s.*$/s, '$1');

/** How well a typed prefix matches a name: 0 = not at all. */
function score(name: string, p: string): number {
  const n = name.toLowerCase();
  if (!p) return 1;
  if (n.startsWith(p)) return 4 - Math.min(1, (n.length - p.length) / 40);
  const parts = n.split(/[\s_()]+/).filter(Boolean);
  if (parts.some((x) => x.startsWith(p))) return 3;
  const initials = parts.map((x) => x[0]).join('');
  if (initials.startsWith(p) || initials.slice(1).startsWith(p)) return 2;
  let i = 0;
  for (const ch of n) if (ch === p[i]) i++;
  return i === p.length ? 1 : 0;
}

export class UBAssist {
  private pop: HTMLElement;
  private list: HTMLElement;
  private detail: HTMLElement;
  private tip: HTMLElement;
  readonly hint: HTMLElement;
  private items: Item[] = [];
  private sel = 0;
  private start = 0;
  private open = false;
  private cw = 7.8;
  /** Tab stops of an inserted template: [start, end] in the text */
  private stops: [number, number][] = [];
  private stop = -1;
  private lastLen = 0;
  private hoverTimer = 0;

  /** `textarea` gives the one being edited (each script of a project has its own, for its own undo) */
  constructor(private textarea: () => HTMLTextAreaElement, private host: HTMLElement, private changed: () => void, private help: (name?: string) => void,
    /** the whole program: every script of a project */
    private program: () => string) {
    this.list = h('div', { class: 'ub-ac-list' });
    this.detail = h('div', { class: 'ub-ac-detail' });
    this.pop = h('div', { class: 'ub-ac', hidden: true }, this.list, this.detail);
    this.tip = h('div', { class: 'ub-tip', hidden: true });
    this.hint = h('div', { class: 'ub-hint' });
    host.append(this.pop, this.tip);
    this.pop.addEventListener('mousedown', (e) => e.preventDefault());
  }

  private get ta(): HTMLTextAreaElement { return this.textarea(); }

  /** Another script is shown. */
  switched(): void { this.close(); this.endStops(); this.tip.hidden = true; this.lastLen = this.ta.value.length; this.updateHint(); }

  /** Listen to a textarea (call once for each). */
  attach(ta: HTMLTextAreaElement): void {
    ta.addEventListener('input', (e) => this.onInput(e as InputEvent));
    ta.addEventListener('blur', () => this.close());
    ta.addEventListener('mousedown', () => { this.close(); this.endStops(); });
    ta.addEventListener('mousemove', (e) => this.onHover(e));
    ta.addEventListener('mouseleave', () => { clearTimeout(this.hoverTimer); this.tip.hidden = true; });
    ta.addEventListener('scroll', () => this.close());
    for (const ev of ['keyup', 'click', 'focus', 'input']) ta.addEventListener(ev, () => this.updateHint());
    this.lastLen = ta.value.length;
  }

  /** the width of one character, for placing things at the cursor (measured once the code is on screen) */
  private charWidth(): number {
    if (this.measured || !this.ta.isConnected) return this.cw;
    const probe = h('span', { style: `position:absolute;visibility:hidden;white-space:pre;font:${getComputedStyle(this.ta).font}` }, 'x'.repeat(40));
    this.host.append(probe);
    const w = probe.getBoundingClientRect().width / 40;
    probe.remove();
    if (w > 3) { this.cw = w; this.measured = true; }
    return this.cw;
  }
  private measured = false;

  // ------------------------------------------------------------ keys (called first by the editor)
  /** true when the key was used here */
  onKey(e: KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === 'Space') { e.preventDefault(); this.suggest(true); return true; }
    if (e.key === 'F1') { e.preventDefault(); this.help(this.entryAtCaret()?.name); return true; }
    if (this.open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.sel = (this.sel + (e.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
        this.render();
        return true;
      }
      // Enter after a word that is already whole (a variable of yours, a number, a full command) is a new line
      if (e.key === 'Enter' && this.wholeWord()) { this.close(); return false; }
      if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') { e.preventDefault(); this.accept(this.items[this.sel]); return true; }
      if (e.key === 'Escape') { e.preventDefault(); this.close(); return true; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') this.close();
    }
    if (this.stop >= 0) {
      if (e.key === 'Tab') { e.preventDefault(); this.nextStop(e.shiftKey ? -1 : 1); return true; }
      if (e.key === 'Escape') { this.endStops(); return false; }
    }
    return false;
  }

  // ------------------------------------------------------------ typing
  private onInput(e: InputEvent): void {
    // keep template Tab stops in place while their text changes
    const delta = this.ta.value.length - this.lastLen;
    this.lastLen = this.ta.value.length;
    if (this.stop >= 0 && delta) {
      const caret = this.ta.selectionStart;
      const cur = this.stops[this.stop];
      if (caret - Math.max(0, delta) >= cur[0] - 1 && caret - delta <= cur[1] + 1) {
        cur[1] += delta;
        for (let i = 0; i < this.stops.length; i++) if (i !== this.stop && this.stops[i][0] >= cur[0]) { this.stops[i][0] += delta; this.stops[i][1] += delta; }
      } else this.endStops();
    }
    const ch = e.data ?? '';
    if (e.inputType === 'insertText' && /^[a-z_0-9$]+$/i.test(ch)) this.suggest(false);
    else if (e.inputType === 'insertText' && (ch === ' ' || ch === '(' || ch === '.')) this.suggest(false, true);
    else if (e.inputType === 'deleteContentBackward' && this.open) this.suggest(false);
    else this.close();
  }

  /** Where the cursor is: line text, the word being typed and the words before it. */
  private context(): { line: string; prefix: string; start: number; before: string[]; inText: boolean } {
    const v = this.ta.value, pos = this.ta.selectionStart;
    const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
    const line = v.slice(lineStart, pos);
    const m = /[a-z_0-9$]*$/i.exec(line)!;
    const before = line.slice(0, m.index);
    // inside text in quotes, or a comment?
    const quotes = (before.match(/"/g) ?? []).length;
    const inText = quotes % 2 === 1 || /'|\/\/|^\s*;|(^|\s)rem(\s|$)/i.test(before.replace(/"[^"]*"/g, ''));
    const words = before.replace(/"[^"]*"/g, ' ').split(/[\s:]+/).filter(Boolean).map((w) => w.toLowerCase());
    return { line, prefix: m[0].toLowerCase(), start: pos - m[0].length, before: words, inText };
  }

  /** is the cursor in an asm block? (its lines aren't BASIC) */
  private inAsm(): boolean {
    const lines = this.ta.value.slice(0, this.ta.selectionStart).split('\n');
    for (let i = lines.length - 2; i >= 0; i--) {
      if (/^\s*end\s+asm\b/i.test(lines[i])) return false;
      if (/^\s*asm\s*(('|\/\/|;).*)?$/i.test(lines[i])) return true;
    }
    return false;
  }

  private suggest(forced: boolean, afterSpace = false): void {
    const c = this.context();
    if (c.inText || this.inAsm()) { this.close(); return; }
    const p = c.prefix;
    // numbers and $addresses: nothing to suggest
    if (/^[0-9$]/.test(p)) { this.close(); return; }
    const last = c.before[c.before.length - 1] ?? '', last2 = c.before.slice(-2).join(' ');
    const before = c.line.slice(0, c.line.length - p.length);
    const items: Item[] = [];
    const add = (it: Omit<Item, 'score'>, name = it.label) => { const s = score(name, p); if (s) items.push({ ...it, score: s }); };
    const named = (prefix: string) => {
      for (const en of CATALOGUE) if (en.kind === 'value' && en.name.toLowerCase().startsWith(prefix)) add({ label: en.name, detail: firstSentence(en.desc), insert: en.name, entry: en }, en.name.slice(prefix.length));
    };
    // a structure's fields after its dot, the program's types after "as"
    const owner = /([a-z_][a-z0-9_]*)\s*(?:\((?:[^()]|\([^()]*\))*\))?\.$/i.exec(before)?.[1].toLowerCase();
    if (owner || /^\s*dim\b.*\sas\s+$/i.test(before)) {
      const types = this.yourTypes();
      const type = owner && new RegExp(`\\b${owner}\\s*(?:\\([^)\\n]*\\))?\\s+as\\s+([a-z_][a-z0-9_]*)`, 'i').exec(this.program())?.[1].toLowerCase();
      for (const x of owner ? types.get(type ?? '') ?? [] : types.keys()) {
        const s = p ? score(x, p) : 1;
        if (s) items.push({ label: x, detail: owner ? `field of ${type}` : 'a type in your program', insert: x, yours: true, score: s });
      }
      if (!items.length || (items.length === 1 && items[0].label === p)) { this.close(); return; }
      if (p) items.sort((a, b) => b.score - a.score);
      this.show(items, c.start);
      return;
    }
    // what fits here?
    const head = HEADS.has(last2) ? last2 : HEADS.has(last) ? last : '';
    if (/(border|background|ink|pen|colour[12]?|color[12]?|charcolou?r\s*\([^)]*\))\s*(\([^)]*\))?\s*=?\s*$/i.test(before) || p.startsWith('c_')) named('c_');
    else if (/(^|\s)mode\s*=?\s*$/i.test(before) || p.startsWith('m_')) named('m_');
    else if (/wave\s*\([^)]*\)\s*=?\s*$/i.test(before) || p.startsWith('w_')) named('w_');
    else if (/edge\s*\([^)]*\)\s*=?\s*$/i.test(before) || p.startsWith('e_')) named('e_');
    else if (/filter\s+type\s*=?\s*$/i.test(before) || p.startsWith('f_')) named('f_');
    else if (/(keydown\s*\(|key\s*(=|<>)\s*|case\s+)$/i.test(before) || p.startsWith('k_')) named('k_');
    else if (/^\s*sound\s+$/i.test(before)) {
      const en = entryFor('sound')!;
      for (const fx of en.syntax.replace('sound ', '').split(' / ')) add({ label: fx, detail: 'sound effect', insert: fx, entry: en });
    } else if (head) {
      for (const en of CATALOGUE) {
        if (!en.name.toLowerCase().startsWith(head + ' ')) continue;
        const rest = en.name.slice(head.length + 1);
        const snip = en.snip?.toLowerCase().startsWith(head + ' ') ? en.snip.slice(head.length + 1) : rest;
        add({ label: rest, detail: en.syntax, insert: snip, entry: en }, rest);
      }
    }
    if (!items.length && !afterSpace && (p || forced)) {
      // anything: commands, functions, your own names, and named values once two letters are typed
      for (const en of CATALOGUE) {
        if (en.kind === 'value' && p.length < 2) continue;
        if (/^[^a-z]/i.test(en.name)) continue;
        add({ label: en.name, detail: en.syntax, insert: en.snip ?? en.name, entry: en });
      }
      for (const name of this.yourNames(p)) add({ label: name, detail: 'in your program', insert: name, yours: true });
    }
    if (!items.length || (!forced && !p && !afterSpace)) { this.close(); return; }
    // nothing typed yet: keep the catalogue's order (colours 0-15, effects as listed)
    if (p) items.sort((a, b) => b.score - a.score || (a.yours ? 1 : 0) - (b.yours ? 1 : 0) || a.label.length - b.label.length || a.label.localeCompare(b.label));
    // loose matches (letters in order) only when there is nothing better
    if (items[0].score >= 2) for (let i = items.length - 1; i >= 0; i--) if (items[i].score < 2) items.splice(i, 1);
    // just typed a whole name exactly, and it's the only one: nothing to offer
    if (items.length === 1 && items[0].label.toLowerCase() === p && !forced) { this.close(); return; }
    this.show(items, c.start);
  }

  private show(items: Item[], start: number): void {
    this.items = items.slice(0, 60);
    this.sel = 0;
    this.start = start;
    this.open = true;
    this.render();
    this.place();
  }

  /** The structures the program describes, with their fields. */
  private yourTypes(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const m of this.program().matchAll(/^[ \t]*type[ \t]+([a-z_][a-z0-9_]*)[^\n]*\n([\s\S]*?)^[ \t]*end[ \t]+type\b/gim)) {
      out.set(m[1].toLowerCase(), m[2].replace(/('|\/\/|^[ \t]*;).*$/gm, '').toLowerCase().match(/[a-z_][a-z0-9_]*\$?/g) ?? []);
    }
    return out;
  }

  /** Is the word at the cursor complete as it is? */
  private wholeWord(): boolean {
    const { prefix: p, start } = this.context();
    if (!p) return false;
    // one letter is a variable more often than the start of a command (unless one was picked with the arrows)
    if (p.length === 1 && this.sel === 0) return true;
    if (this.items.some((it) => it.label.toLowerCase() === p)) return true;
    // one of the program's own names, made somewhere else than right here
    const v = this.ta.value;
    const rest = v.slice(0, start) + ' ' + v.slice(start + p.length);
    const name = p.replace(/\$/g, '\\$');
    return new RegExp(`(^|[\\n:])\\s*(?:(?:function|procedure|label|dim|const|for)\\s+)?${name}\\s*(=|\\(|$)`, 'im').test(rest)
      || new RegExp(`\\b(?:procedure|function)\\s+\\w+\\$?\\s*\\([^)\\n]*[(,\\s]${name}(?![\\w$])`, 'i').test(rest);
  }

  /** Variables, functions, procedures, labels, arrays and constants the program makes. */
  private yourNames(p: string): string[] {
    const out = new Set<string>();
    const re = /^\s*(?:(?:function|procedure|label|dim|const|for)\s+([a-z_][a-z0-9_]*)|([a-z_][a-z0-9_]*)\s*=)/gim;
    let m: RegExpExecArray | null;
    const v = this.ta.value;
    const pos = this.ta.selectionStart;
    while ((m = re.exec(v))) {
      const n = (m[1] ?? m[2]).toLowerCase();
      if (RESERVED.has(n) || n === p || (m.index <= pos && pos <= m.index + m[0].length)) continue;
      out.add(n);
    }
    return [...out];
  }

  private render(): void {
    this.list.textContent = '';
    this.items.forEach((it, i) => {
      const sw = it.entry?.swatch;
      const row = h('div', { class: 'ub-ac-row' + (i === this.sel ? ' sel' : ''), onMousedown: () => this.accept(it) },
        sw !== undefined ? h('i', { class: 'sw', style: `background:${SWATCH[sw]}` }) : h('i', { class: 'k ' + (it.yours ? 'yours' : it.entry?.kind ?? '') }),
        h('b', {}, it.label),
        h('span', {}, it.detail === it.label ? '' : it.detail));
      this.list.append(row);
      if (i === this.sel) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    });
    const it = this.items[this.sel];
    const en = it?.entry;
    this.detail.textContent = '';
    if (en) {
      this.detail.append(h('code', {}, en.syntax), h('div', {}, en.desc));
      const meta = [en.range && `Range: ${en.range}`, en.reg && `Chip: ${en.reg}`].filter(Boolean).join(' · ');
      if (meta) this.detail.append(h('div', { class: 'meta' }, meta));
      this.detail.append(h('div', { class: 'meta' }, 'Tab or Enter puts it in · F1 opens its help'));
    } else if (it) this.detail.append(h('div', {}, it.yours ? 'A name from your program.' : ''));
  }

  /** the pixel position of a text offset inside the code area */
  private caretXY(offset: number): { x: number; y: number } {
    const v = this.ta.value.slice(0, offset);
    const line = v.split('\n').length - 1;
    const col = offset - (v.lastIndexOf('\n') + 1);
    return { x: PAD_X + col * this.charWidth() - this.ta.scrollLeft, y: PAD_Y + line * LINE_H - this.ta.scrollTop };
  }

  private place(): void {
    this.pop.hidden = false;
    const { x, y } = this.caretXY(this.start);
    const hostH = this.host.clientHeight, hostW = this.host.clientWidth;
    const ph = this.pop.offsetHeight, pw = this.pop.offsetWidth;
    this.pop.style.left = `${Math.max(0, Math.min(x, hostW - pw - 4))}px`;
    this.pop.style.top = `${y + LINE_H + ph > hostH && y - ph > 0 ? y - ph : y + LINE_H}px`;
  }

  close(): void { this.open = false; this.pop.hidden = true; }

  private accept(it: Item | undefined): void {
    if (!it) return;
    this.close();
    const ta = this.ta;
    const { text, stops } = expandSnippet(it.insert);
    // don't double up what follows, like "(" already typed after the word
    ta.setSelectionRange(this.start, ta.selectionStart);
    this.insert(text);
    if (stops.length) {
      this.stops = stops.map(([a, b]) => [this.start + a, this.start + b]);
      this.stop = -1;
      this.nextStop(1);
    }
    this.updateHint();
  }

  private insert(text: string): void {
    this.ta.focus();
    if (!document.execCommand('insertText', false, text)) {
      this.ta.setRangeText(text, this.ta.selectionStart, this.ta.selectionEnd, 'end');
      this.changed();
    }
    this.lastLen = this.ta.value.length;
  }

  private nextStop(dir: number): void {
    const n = this.stop + dir;
    if (n < 0 || n >= this.stops.length) {
      const end = this.stops[this.stops.length - 1];
      if (end && dir > 0) this.ta.setSelectionRange(end[1], end[1]);
      this.endStops();
      return;
    }
    this.stop = n;
    this.ta.setSelectionRange(this.stops[n][0], this.stops[n][1]);
  }

  private endStops(): void { this.stops = []; this.stop = -1; }

  // ------------------------------------------------------------ hint line and hover
  /** the catalogue entry for the word at a text offset (with the words before it) */
  private entryAt(offset: number): Entry | undefined {
    const v = this.ta.value;
    const ls = v.lastIndexOf('\n', offset - 1) + 1;
    let le = v.indexOf('\n', offset); if (le < 0) le = v.length;
    const line = v.slice(ls, le), col = offset - ls;
    const re = /[a-z_][a-z0-9_$]*|'/gi;
    const words: { w: string; s: number; e: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) words.push({ w: m[0], s: m.index, e: m.index + m[0].length });
    const i = words.findIndex((x) => col >= x.s && col <= x.e);
    if (i < 0) return undefined;
    const w = (k: number) => words[k]?.w ?? '';
    // "sprite x" from either word; "move" finds "move sprite" with the word after it
    return entryFor(w(i), w(i - 1), w(i - 2)) ?? entryFor(`${w(i)} ${w(i + 1)}`) ?? entryFor(`${w(i - 1)} ${w(i)} ${w(i + 1)}`) ?? entryFor(`${w(i)} ${w(i + 1)} ${w(i + 2)}`);
  }

  private entryAtCaret(): Entry | undefined { return this.entryAt(this.ta.selectionStart); }

  /** The syntax of the command at the cursor (or the call whose brackets it is in), with the current value in bold. */
  updateHint(): void {
    const v = this.ta.value, pos = this.ta.selectionStart;
    const ls = v.lastIndexOf('\n', pos - 1) + 1;
    const before = v.slice(ls, pos);
    let en: Entry | undefined;
    let arg = -1;
    // inside brackets: the function or command just before the "("
    let depth = 0;
    for (let i = before.length - 1; i >= 0; i--) {
      const ch = before[i];
      if (ch === ')') depth++;
      else if (ch === '(') {
        if (depth-- === 0) {
          const head = before.slice(0, i).match(/([a-z_][a-z0-9_]*)\s*$/i);
          if (head) {
            en = this.entryAt(ls + i - head[0].length + head[1].length);
            arg = (before.slice(i + 1).match(/,/g) ?? []).length;
          }
          break;
        }
      }
    }
    if (!en) {
      const lead = /^\s*([a-z_]+)(\s+[a-z_]+)?(\s+[a-z_]+)?/i.exec(v.slice(ls));
      if (lead) {
        const w = [lead[1], lead[2]?.trim(), lead[3]?.trim()].filter(Boolean) as string[];
        en = entryFor(w.slice(0, 3).join(' ')) ?? entryFor(w.slice(0, 2).join(' ')) ?? entryFor(w[0]);
        if (!en && /=/.test(v.slice(ls, v.indexOf('\n', ls) < 0 ? undefined : v.indexOf('\n', ls)))) en = entryFor('=');
      }
    }
    this.hint.textContent = '';
    if (!en) { this.hint.append(h('span', { class: 'dim' }, 'Ctrl+Space suggests · F1 help on the word at the cursor')); return; }
    const syn = h('code', {});
    const inside = /\(([^)]*)\)/.exec(en.syntax);
    if (arg >= 0 && inside) {
      const parts = inside[1].split(',');
      syn.append(en.syntax.slice(0, inside.index + 1));
      parts.forEach((p, i) => { if (i) syn.append(','); syn.append(i === arg ? h('b', {}, p) : p); });
      syn.append(en.syntax.slice(inside.index + inside[0].length - 1));
    } else syn.append(en.syntax);
    this.hint.append(syn, h('span', {}, ' — ' + firstSentence(en.desc)));
  }

  private onHover(e: MouseEvent): void {
    clearTimeout(this.hoverTimer);
    this.tip.hidden = true;
    if (this.open || e.buttons) return;
    const r = this.ta.getBoundingClientRect();
    const x = e.clientX - r.left + this.ta.scrollLeft - PAD_X, y = e.clientY - r.top + this.ta.scrollTop - PAD_Y;
    const line = Math.floor(y / LINE_H), col = Math.floor(x / this.charWidth());
    const lines = this.ta.value.split('\n');
    if (line < 0 || line >= lines.length || col < 0 || col >= lines[line].length) return;
    let offset = col;
    for (let i = 0; i < line; i++) offset += lines[i].length + 1;
    this.hoverTimer = window.setTimeout(() => {
      const en = this.entryAt(offset);
      if (!en) return;
      this.tip.textContent = '';
      this.tip.append(h('code', {}, en.syntax), h('div', {}, en.desc));
      const meta = [en.range && `Range: ${en.range}`, en.reg && `Chip: ${en.reg}`].filter(Boolean).join(' · ');
      if (meta) this.tip.append(h('div', { class: 'meta' }, meta));
      if (en.example) this.tip.append(h('pre', {}, en.example));
      this.tip.hidden = false;
      const hr = this.host.getBoundingClientRect();
      const tx = e.clientX - hr.left + 12, ty = e.clientY - hr.top + 16;
      this.tip.style.left = `${Math.max(0, Math.min(tx, this.host.clientWidth - this.tip.offsetWidth - 4))}px`;
      this.tip.style.top = `${ty + this.tip.offsetHeight > this.host.clientHeight ? Math.max(0, e.clientY - hr.top - this.tip.offsetHeight - 8) : ty}px`;
    }, 500);
  }
}
