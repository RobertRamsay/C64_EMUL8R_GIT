// The to-do list panel in the EMUL8R BASIC editor, under the scripts and files. The list itself
// (and how it's saved in the program's file) is in core/ubasic/todo.ts.
//
// Dragging uses pointer events, not HTML drag and drop: the Tauri window keeps that for files.

import { clearTicked, copyTodo, emptyTodo, groupName, isEmptyTodo, mergeTodo, moveGroup, moveTodo, readTodoFile, removeGroup, renameGroup, roman, todoCounts, todoText, writeTodoFile, GROUP_CHARS, TODO_CHARS,
  type TodoGroup, type TodoItem, type TodoList, type TodoSub } from '../../core/ubasic/todo';
import { btn, dropdown, h, menuItem, toast } from './dom';
import { choose } from './ubAssets';

type Drag = { item: TodoItem } | { group: TodoGroup };
/** which line is being typed in: a new subtask, a new task in a group, a new group, or an existing text */
type Typing = { sub: TodoItem } | { into: TodoGroup } | { newGroup: true } | { edit: TodoSub | TodoGroup } | null;

export class UBTodo {
  readonly el: HTMLElement;
  private list: TodoList = emptyTodo();
  private undos: TodoList[] = [];
  private redos: TodoList[] = [];
  private typing: Typing = null;
  private rows: HTMLElement;
  private count: HTMLElement;
  private foot: HTMLElement;
  private input: HTMLInputElement;
  /** where each row drops: filled as the rows are drawn */
  private spots = new WeakMap<Element, { item?: TodoItem; group?: TodoGroup; afterOnly?: boolean }>();
  private dragged = false;

  constructor(private changed: (t: TodoList) => void, private fileName: () => string, close: () => void) {
    this.count = h('span', { class: 'ub-todo-count' });
    const more = dropdown(btn('⋯', { cls: 'small icon', title: 'New group, clear, save or load the list' }), () => [
      menuItem('New group', () => this.type({ newGroup: true })),
      todoCounts(this.list).clearable ? menuItem(`Clear ${todoCounts(this.list).clearable} ticked`, () => this.clear()) : null,
      h('hr'),
      menuItem('Save the list as a file…', () => void this.save()),
      menuItem('Load a list…', () => void this.load()),
    ]);
    this.input = this.lineInput('Add a task (Enter)', '', TODO_CHARS, (v) => { this.change((t) => t.items.push({ text: todoText(v) })); return true; }, () => this.input.blur());
    this.rows = h('div', { class: 'ub-todo-rows' });
    this.foot = h('div', { class: 'ub-todo-foot' });
    this.el = h('div', { class: 'ub-todo', tabindex: '-1', 'aria-label': 'To-do list' },
      h('div', { class: 'ub-scripts-head' }, h('span', {}, 'To do ', this.count), h('span', { class: 'ub-todo-btns' }, more, btn('×', { cls: 'small icon', title: 'Hide the to-do list', onClick: close }))),
      h('div', { class: 'ub-todo-add' }, this.input), this.rows, this.foot);
    // the panel has its own undo; keys here never reach the C64 or the emulator's shortcuts
    this.el.addEventListener('keydown', (e) => {
      if (/^F\d+$/.test(e.key)) return;
      e.stopPropagation();
      const t = e.target as HTMLElement, ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (t instanceof HTMLInputElement && t.value) return;
      if (ctrl && e.code === 'KeyZ') { e.preventDefault(); this.undo(e.shiftKey); }
      else if (ctrl && e.code === 'KeyY') { e.preventDefault(); this.undo(true); }
    });
    this.el.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
    this.rows.addEventListener('click', (e) => { if (this.dragged) { e.stopPropagation(); e.preventDefault(); this.dragged = false; } }, true);
  }

  /** Show a program's list (its undo starts afresh). */
  set(t: TodoList): void { this.list = t; this.undos = []; this.redos = []; this.typing = null; this.input.value = ''; this.draw(); }
  get open(): number { return todoCounts(this.list).open; }
  focus(): void { this.input.focus(); }

  private change(f: (t: TodoList) => void, undoable = true): void {
    if (undoable) { this.undos.push(copyTodo(this.list)); if (this.undos.length > 50) this.undos.shift(); this.redos = []; }
    f(this.list);
    this.changed(this.list);
    this.draw();
  }

  private undo(redo: boolean): void {
    const from = redo ? this.redos : this.undos, was = from.pop();
    if (!was) { toast(`To do: nothing to ${redo ? 'redo' : 'undo'}`, false, 1500); return; }
    (redo ? this.undos : this.redos).push(copyTodo(this.list));
    this.typing = null;
    this.list = was;
    this.changed(this.list);
    this.draw();
  }

  private clear(): void { this.change(clearTicked); }

  private type(t: Typing): void { this.typing = t; this.draw(); }

  /** A one-line box. done: false keeps what was typed (it can't be used). */
  private lineInput(label: string, value: string, max: number, done: (v: string) => boolean, cancel: () => void): HTMLInputElement {
    const inp = h('input', { class: 'inp', value, placeholder: label, 'aria-label': label, spellcheck: 'false', maxlength: String(max) });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      const v = inp.value.trim();
      if (v && done(v)) inp.value = '';
    });
    return inp;
  }

  // ------------------------------------------------------------ drawing
  private draw(): void {
    const t = this.list, c = todoCounts(t), scroll = this.rows.scrollTop;
    this.count.textContent = c.total ? `${c.total - c.open}/${c.total}` : '';
    this.count.title = c.total ? `${c.total - c.open} of ${c.total} done` : '';
    this.rows.replaceChildren();
    if (isEmptyTodo(t) && !this.typing) this.rows.append(h('div', { class: 'ub-assets-none' }, 'Tasks for this program, saved with it. Click one to tick it; ⋯ makes groups to drag them into.'));
    for (const i of t.items) if (!i.group) this.drawItem(i);
    for (const g of t.groups) this.drawGroup(g);
    if (this.typing && 'newGroup' in this.typing) this.rows.append(this.adder('Group name (Enter)', GROUP_CHARS, (v) => this.nameGroup(v, null)));
    this.foot.replaceChildren(...(c.clearable ? [btn(`Clear ${c.clearable} ticked`, { cls: 'small', title: 'Take the ticked tasks away. A ticked task keeps the subtasks that aren\'t ticked yet (Ctrl+Z brings them back)', onClick: () => this.clear() })] : []));
    this.rows.scrollTop = scroll;
    const inp = this.rows.querySelector('input');
    if (inp) { inp.focus(); if (inp.value) inp.select(); }
  }

  private adder(label: string, max: number, done: (v: string) => boolean, cls = ''): HTMLElement {
    const el = this.lineInput(label, '', max, done, () => { this.type(null); this.el.focus(); });
    return h('div', { class: `ub-todo-adder ${cls}` }, el);
  }

  private act(label: string, title: string, f: () => void): HTMLButtonElement {
    return h('button', { type: 'button', class: 'ub-todo-act', title, onClick: (e: MouseEvent) => { e.stopPropagation(); f(); } }, label);
  }

  /** What a row says, or a box to change it. */
  private words(x: TodoSub | TodoGroup): HTMLElement {
    const group = 'name' in x, now = group ? x.name : x.text;
    if (!this.typing || !('edit' in this.typing) || this.typing.edit !== x) return h('span', { class: 'text' }, now);
    const inp = this.lineInput(group ? 'Group name' : 'Task', now, group ? GROUP_CHARS : TODO_CHARS, (v) => {
      if (group) return this.nameGroup(v, x);
      this.typing = null;
      if (todoText(v) === now) this.draw(); else this.change(() => { x.text = todoText(v); });
      this.el.focus();
      return false;
    }, () => { this.type(null); this.el.focus(); });
    inp.addEventListener('click', (e) => e.stopPropagation());
    return inp;
  }

  /** A new group (g null) or another name for one. */
  private nameGroup(v: string, g: TodoGroup | null): boolean {
    const name = groupName(v);
    if (this.list.groups.some((x) => x !== g && x.name === name)) { toast(`There's already a group called ${name}`, true, 3000); return false; }
    if (g && g.name === name) { this.type(null); this.el.focus(); return false; }
    this.typing = null;
    this.change((t) => {
      if (g) renameGroup(t, g, name);
      else { const n: TodoGroup = { name }; t.groups.push(n); this.typing = { into: n }; }
    });
    if (g) this.el.focus();
    return false;
  }

  private line(cls: string, x: TodoSub, label: string | null, acts: HTMLElement[]): HTMLElement {
    const flip = () => this.change(() => { if (x.done) delete x.done; else x.done = true; });
    const box = h('span', { class: 'box', role: 'checkbox', tabindex: '0', 'aria-checked': x.done ? 'true' : 'false', 'aria-label': x.text }, x.done ? '☑' : '☐');
    box.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); this.el.focus(); } });
    return h('div', { class: `ub-todo-row ${cls}${x.done ? ' done' : ''}`, onClick: () => { flip(); this.el.focus(); } },
      box, label ? h('span', { class: 'num' }, label) : null, this.words(x), h('span', { class: 'acts' }, ...acts));
  }

  private drawItem(i: TodoItem): void {
    const inG = i.group ? ' in' : '';
    const row = this.line('item' + inG, i, null, [
      this.act('+', 'Add a subtask', () => this.type({ sub: i })),
      this.act('✎', 'Change the text', () => this.type({ edit: i })),
      this.act('×', 'Delete this task (Ctrl+Z brings it back)', () => { this.change((t) => { t.items = t.items.filter((x) => x !== i); }); this.el.focus(); })]);
    this.spots.set(row, { item: i });
    this.draggable(row, { item: i });
    this.rows.append(row);
    (i.subs ?? []).forEach((s, k) => {
      const r = this.line('sub' + inG, s, `(${roman(k + 1)})`, [
        this.act('✎', 'Change the text', () => this.type({ edit: s })),
        this.act('×', 'Delete this subtask (Ctrl+Z brings it back)', () => { this.change(() => { i.subs = i.subs!.filter((x) => x !== s); if (!i.subs.length) delete i.subs; }); this.el.focus(); })]);
      this.spots.set(r, { item: i, afterOnly: true });
      this.rows.append(r);
    });
    if (this.typing && 'sub' in this.typing && this.typing.sub === i) {
      this.rows.append(this.adder(`(${roman((i.subs?.length ?? 0) + 1)}) subtask (Enter)`, TODO_CHARS, (v) => { this.change(() => (i.subs ??= []).push({ text: todoText(v) })); return true; }, 'sub' + inG));
    }
  }

  private drawGroup(g: TodoGroup): void {
    const mine = this.list.items.filter((i) => i.group === g.name), done = mine.filter((i) => i.done).length;
    const row = h('div', { class: 'ub-todo-row group', title: g.closed ? 'Click to open' : 'Click to fold', onClick: () => { this.change(() => { if (g.closed) delete g.closed; else g.closed = true; }, false); this.el.focus(); } },
      h('span', { class: 'tw' }, g.closed ? '▸' : '▾'), this.words(g), h('span', { class: 'ub-todo-count' }, mine.length ? `${done}/${mine.length}` : ''),
      h('span', { class: 'acts' },
        this.act('+', 'Add a task to this group', () => { delete g.closed; this.type({ into: g }); }),
        this.act('✎', 'Rename the group', () => this.type({ edit: g })),
        this.act('×', 'Remove the group (its tasks stay, on their own)', () => { this.change((t) => removeGroup(t, g)); this.el.focus(); })));
    this.spots.set(row, { group: g });
    this.draggable(row, { group: g });
    this.rows.append(row);
    if (g.closed) return;
    for (const i of mine) this.drawItem(i);
    if (this.typing && 'into' in this.typing && this.typing.into === g) {
      this.rows.append(this.adder(`Task for ${g.name} (Enter)`, TODO_CHARS, (v) => { this.change((t) => t.items.push({ text: todoText(v), group: g.name })); return true; }, 'in'));
    } else if (!mine.length) {
      const none = h('div', { class: 'ub-assets-none in' }, 'Drag tasks here');
      this.spots.set(none, { group: g });
      this.rows.append(none);
    }
  }

  // ------------------------------------------------------------ dragging
  private draggable(row: HTMLElement, what: Drag): void {
    row.addEventListener('pointerdown', (e) => {
      this.dragged = false;
      if (e.button !== 0 || (e.target as HTMLElement).closest('button, input')) return;
      const x0 = e.clientX, y0 = e.clientY;
      let on = false, mark: Element | null = null, drop: (() => void) | null = null;
      const unmark = () => { mark?.classList.remove('drop-before', 'drop-after', 'drop-into'); mark = null; };
      const move = (m: PointerEvent) => {
        if (!on) { if (Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return; on = true; row.classList.add('dragging'); }
        const r = this.rows.getBoundingClientRect();
        if (m.clientY < r.top + 14) this.rows.scrollTop -= 8; else if (m.clientY > r.bottom - 14) this.rows.scrollTop += 8;
        unmark(); drop = null;
        const under = document.elementFromPoint(m.clientX, m.clientY);
        if (!under || !this.rows.contains(under)) return;
        let el: Element | null = under;
        while (el && el !== this.rows && !this.spots.has(el)) el = el.parentElement;
        const s = el ? this.spots.get(el) : undefined, b = el?.getBoundingClientRect();
        const after = !!b && (s?.afterOnly || m.clientY > b.top + b.height / 2);
        const set = (cls: string, f: (t: TodoList) => void) => { mark = el; el!.classList.add(cls); drop = () => this.change(f); };
        if ('item' in what) {
          if (s?.item) { if (s.item !== what.item) set(after ? 'drop-after' : 'drop-before', (t) => moveTodo(t, what.item, s.item!.group, s.item!, after)); }
          else if (s?.group) set('drop-into', (t) => moveTodo(t, what.item, s.group!.name, null, false));
          else if (el === this.rows) set('drop-into', (t) => moveTodo(t, what.item, undefined, null, false));
        } else if (s?.group && s.group !== what.group) set(after ? 'drop-after' : 'drop-before', (t) => moveGroup(t, what.group, s.group!, after));
      };
      const end = (ok: boolean) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', key, true);
        row.classList.remove('dragging'); unmark();
        // the click that ends a drag must not tick the task (it comes straight after, if at all)
        if (on) { this.dragged = true; setTimeout(() => { this.dragged = false; }); }
        if (ok && on && drop) drop();
      };
      const up = () => end(true), cancel = () => end(false);
      const key = (k: KeyboardEvent) => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); cancel(); } };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', key, true);
    });
  }

  // ------------------------------------------------------------ files
  private async save(): Promise<void> {
    try {
      const p = await window.host.saveFile(`${this.fileName()}.ubtodo`, new TextEncoder().encode(writeTodoFile(this.list)), [{ name: 'To-do list', extensions: ['ubtodo'] }]);
      if (p) toast(`Saved ${p.split(/[\\/]/).pop()}`, false, 2000);
    } catch (e) { toast('Could not save: ' + (e as Error).message, true, 5000); }
  }

  private async load(): Promise<void> {
    const f = await window.host.openFile({ filters: [{ name: 'To-do lists, programs and Dev Machine projects', extensions: ['ubtodo', 'c64todo', 'admtodo', 'ub', 'ubp', 'json'] }, { name: 'All files', extensions: ['*'] }] });
    if (f) await this.take(f.name, f.data);
  }

  /** Use the list in a file: straight in when there's none yet, else ask. */
  async take(name: string, data: Uint8Array): Promise<void> {
    let t: TodoList;
    try { t = readTodoFile(name, new TextDecoder().decode(data)); } catch (e) { toast((e as Error).message, true, 5000); return; }
    const c = todoCounts(t);
    const how = isEmptyTodo(this.list) ? 'replace'
      : await choose('Load a to-do list', `${name} has ${c.total} task${c.total === 1 ? '' : 's'}. Merge adds them to this list (groups of the same name join up); Replace swaps this list for it. Ctrl+Z over the list undoes either.`, [['replace', 'Replace'], ['merge', 'Merge']]);
    if (!how) return;
    this.typing = null;
    this.change((now) => { const n = how === 'merge' ? mergeTodo(now, t) : t; now.items = n.items; now.groups = n.groups; });
    this.el.focus();
    toast(`${how === 'merge' ? 'Merged' : 'Loaded'} ${name}`, false, 2000);
  }
}
