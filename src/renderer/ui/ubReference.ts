// The EMUL8R BASIC command reference: every command, function and named
// value with what it does, its range, the chip register behind it and an
// example you can put in your program or try straight away. Searchable,
// by category. The same catalogue feeds the suggestions while typing.

import { CATALOGUE, CATEGORIES, type Category, type Entry } from '../../core/ubasic/catalogue';
import { FROM_DIFFERENT, FROM_GROUPS, FROM_INTRO } from '../../core/ubasic/from-basic';
import { INSIDE_GROUPS, INSIDE_INTRO, LIMITS_GROUPS, LIMITS_INTRO } from '../../core/ubasic/inside';
import { btn, h, toast } from './dom';
import { makeMovable, type Box } from './movable';

const SWATCH = ['#000000', '#ffffff', '#68372b', '#70a4b2', '#6f3d86', '#588d43', '#352879', '#b8c76f',
  '#6f4f25', '#433900', '#9a6759', '#444444', '#6c6c6c', '#9ad284', '#6c5eb5', '#959595'];

export interface ReferenceActions {
  /** put text into the program at the cursor */
  insert(text: string): void;
  /** compile and run a stand-alone example */
  tryIt(text: string): void;
  /** puts the keyboard in the program */
  toProgram(): void;
  /** where the window was moved to (null: in the middle) */
  box: Box | null;
  boxChanged(b: Box | null): void;
}

/** Save the reference as a PDF (made by tools/make-reference.mjs from the same catalogue) and show where it went. */
async function savePdf(): Promise<void> {
  try {
    const r = await fetch('emul8r-basic-reference.pdf');
    if (!r.ok) throw new Error(`error ${r.status}`);
    const path = await window.host.saveFile('EMUL8R BASIC reference.pdf', new Uint8Array(await r.arrayBuffer()), [{ name: 'PDF', extensions: ['pdf'] }]);
    if (!path) return;
    toast('Saved: open it to read or print it');
    await window.host.reveal(path);
  } catch (e) { toast(`Could not save the PDF: ${(e as Error).message ?? e}`, true, 5000); }
}

/** the pages that aren't lists of commands */
export const FROM = 'Coming from C64 BASIC';
export const INSIDE = 'How it works inside';
export const LIMITS = 'Limits';
type Page = Category | 'All' | typeof FROM | typeof INSIDE | typeof LIMITS;
let lastCat: Page = 'All';
let lastSearch = '';
/** the topic last looked at */
let lastSel: Entry | undefined;
let closeOpen: (() => void) | null = null;
/** what had the keyboard before the window opened (the program, as a rule): it gets it back */
let cameFrom: HTMLElement | null = null;

/** Open the reference, at `name` if given. */
export function openReference(actions: ReferenceActions, name?: string): void {
  // opened again while open: closing the old one gives the keyboard back first
  closeOpen?.();
  // a button or a menu that opened it is no place to go back to: then it's the program
  const at = document.activeElement;
  cameFrom = at instanceof HTMLElement && (at.matches('textarea, input') || at.id === 'screen-wrap') ? at : null;
  const before = lastSel;
  const named = name ? CATALOGUE.find((e) => e.name.toLowerCase() === name.toLowerCase()) : undefined;
  let cat: Page = name === FROM || name === INSIDE || name === LIMITS ? name : name ? 'All' : lastCat;
  let sel: Entry | undefined = named ?? before;
  const search = h('input', { type: 'search', class: 'ub-ref-search', placeholder: 'Search: a word, like "colour", "sprite", "sound" or "random"', spellcheck: 'false' }) as HTMLInputElement;
  search.value = name ? '' : lastSearch;
  const nav = h('div', { class: 'modal-nav ub-ref-nav' });
  const list = h('div', { class: 'ub-ref-list' });
  const detail = h('div', { class: 'ub-ref-detail' });
  const count = h('span', { class: 'ub-ref-count' });

  const close = () => {
    // moved aside, the keyboard may already be somewhere else: then it stays there
    const had = modal.contains(document.activeElement) || !document.activeElement || document.activeElement === document.body;
    back.remove(); movable.stop(); document.removeEventListener('keydown', keys, true); closeOpen = null;
    if (had) { if (cameFrom?.isConnected) cameFrom.focus({ preventScroll: true }); else actions.toProgram(); }
    cameFrom = null;
  };
  // moved aside it stays open, so the example can be read next to the program
  const done = () => { if (!movable.moved) close(); };
  const goTo = (e: Entry) => { sel = e; if (!matches().includes(e)) { cat = lastCat = 'All'; search.value = lastSearch = ''; drawNav(); } drawList(false); };
  const matches = (): Entry[] => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = CATALOGUE.filter((e) => (cat === 'All' || e.cat === cat) && words.every((w) => `${e.name} ${e.syntax} ${e.desc} ${e.cat}`.toLowerCase().includes(w)));
    // names that match come before descriptions that do
    if (words.length) found.sort((a, b) => Number(!a.name.toLowerCase().includes(words[0])) - Number(!b.name.toLowerCase().includes(words[0])));
    return found;
  };

  const drawNav = () => {
    nav.textContent = '';
    for (const c of [FROM, 'All', ...CATEGORIES, INSIDE, LIMITS] as const) {
      nav.append(h('button', { class: c === cat ? 'active' : '', onClick: () => { cat = c; lastCat = c; drawNav(); drawList(true); } }, c));
    }
  };

  let shown: Entry[] = [];
  const drawFrom = () => {
    detail.textContent = '';
    detail.append(h('h3', { class: 'ub-from-title' }, FROM), h('p', {}, FROM_INTRO),
      h('div', { class: 'ub-ref-exhead' }, 'What works differently'), h('ul', {}, ...FROM_DIFFERENT.map((t) => h('li', {}, t))));
    for (const g of FROM_GROUPS) {
      detail.append(h('div', { class: 'ub-ref-exhead' }, g.title), h('table', { class: 'ub-from' },
        h('tr', {}, h('th', {}, 'C64 BASIC'), h('th', {}, 'EMUL8R BASIC'), h('th', {})),
        ...g.rows.map((r) => {
          const e = r.see ? CATALOGUE.find((x) => x.name === r.see) : undefined;
          return h('tr', {}, h('td', {}, h('pre', {}, r.old)), h('td', {}, h('pre', {}, r.now), r.note ? h('small', {}, r.note) : null),
            h('td', { class: 'ub-ref-related' }, e ? h('button', { title: `Open the page for ${e.name}`, onClick: () => goTo(e) }, e.name) : null));
        })));
    }
    detail.scrollTop = 0;
  };

  const drawPoints = (title: string, intro: string, groups: typeof INSIDE_GROUPS) => {
    detail.textContent = '';
    detail.append(h('h3', { class: 'ub-from-title' }, title), h('p', {}, intro),
      ...groups.flatMap((g) => [h('div', { class: 'ub-ref-exhead' }, g.title), h('ul', {}, ...g.points.map((t) => h('li', {}, t)))]));
    detail.scrollTop = 0;
  };

  const drawList = (pickFirst: boolean) => {
    list.hidden = cat === FROM || cat === INSIDE || cat === LIMITS;
    if (cat === INSIDE) { shown = []; count.textContent = ''; drawPoints(INSIDE, INSIDE_INTRO, INSIDE_GROUPS); return; }
    if (cat === LIMITS) { shown = []; count.textContent = ''; drawPoints(LIMITS, LIMITS_INTRO, LIMITS_GROUPS); return; }
    if (cat === FROM) { shown = []; count.textContent = ''; drawFrom(); return; }
    shown = matches();
    list.textContent = '';
    if (pickFirst || !sel || !shown.includes(sel)) sel = shown[0];
    let lastCatShown = '';
    for (const e of shown) {
      if (cat === 'All' && !search.value.trim() && e.cat !== lastCatShown) { list.append(h('div', { class: 'ub-ref-cat' }, e.cat)); lastCatShown = e.cat; }
      const row = h('div', { class: 'ub-ref-row' + (e === sel ? ' sel' : ''), onClick: () => { sel = e; drawList(false); } },
        e.swatch !== undefined ? h('i', { class: 'sw', style: `background:${SWATCH[e.swatch]}` }) : h('i', { class: 'k ' + e.kind }),
        h('b', {}, e.name));
      list.append(row);
      if (e === sel) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    }
    count.textContent = `${shown.length} of ${CATALOGUE.length}`;
    if (!shown.length) list.append(h('div', { class: 'ub-ref-none' }, 'Nothing matches. Try a shorter word.'));
    drawDetail();
  };

  const drawDetail = () => {
    detail.textContent = '';
    const e = sel;
    if (!e) return;
    lastSel = e;
    detail.append(
      h('div', { class: 'ub-ref-kind' }, `${e.kind === 'command' ? 'Command' : e.kind === 'function' ? 'Function (gives a value)' : 'Named value'} · ${e.cat}`),
      h('h3', {}, e.name),
      h('code', { class: 'ub-ref-syntax' }, e.syntax),
      h('p', {}, e.desc));
    const facts: [string, string][] = [];
    if (e.range) facts.push(['Range', e.range]);
    if (e.reg) facts.push(['Chip', e.reg]);
    if (facts.length) detail.append(h('dl', {}, ...facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
    if (e.example) {
      const ex = e.example;
      detail.append(h('div', { class: 'ub-ref-exhead' }, 'Example'), h('pre', { class: 'ub-ref-example' }, ex),
        h('div', { class: 'ub-ref-actions' },
          btn('Try it', { icon: 'play', cls: 'small primary', title: 'Run just this example (your program stays as it is)', onClick: () => { done(); actions.tryIt(ex); } }),
          btn('Put in my program', { cls: 'small', title: 'Add the example at the cursor', onClick: () => { done(); actions.insert(ex.endsWith('\n') ? ex : ex + '\n'); } })));
    }
    // others in the same family ("sprite x" -> the other sprite commands)
    const head = e.name.split(' ')[0];
    const related = CATALOGUE.filter((o) => o !== e && o.kind !== 'value' && (o.cat === e.cat || o.name.split(' ')[0] === head)).slice(0, 14);
    if (related.length && e.kind !== 'value') {
      detail.append(h('div', { class: 'ub-ref-exhead' }, 'See also'),
        h('div', { class: 'ub-ref-related' }, ...related.map((o) => h('button', { onClick: () => goTo(o) }, o.name))));
    }
  };

  const keys = (ev: KeyboardEvent) => {
    // moved aside: keys typed in the program or on the C64 are not for this window
    if (movable.moved && !modal.contains(document.activeElement)) return;
    ev.stopPropagation();
    if (ev.key === 'Escape') { ev.preventDefault(); close(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (list.hidden) { detail.scrollBy(0, ev.key === 'ArrowDown' ? 60 : -60); return; }
      const i = sel ? shown.indexOf(sel) : -1;
      const n = Math.max(0, Math.min(shown.length - 1, i + (ev.key === 'ArrowDown' ? 1 : -1)));
      sel = shown[n];
      drawList(false);
    }
  };

  search.addEventListener('input', () => { lastSearch = search.value; if (list.hidden) { cat = lastCat = 'All'; drawNav(); } drawList(true); });
  const lastBtn = named && before && before !== named
    ? btn(`Last topic: ${before.name}`, { cls: 'small', title: 'Back to the topic you were reading before', onClick: () => { lastBtn?.remove(); goTo(before); } }) : null;
  const head = h('div', { class: 'modal-head' }, h('h2', {}, 'EMUL8R BASIC reference'), lastBtn, count, btn('PDF to print…', { icon: 'save', cls: 'small', title: 'Save the whole reference as a PDF, to print or read elsewhere', onClick: () => void savePdf() }), btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: () => close() }));
  const modal = h('div', { class: 'modal ub-ref', tabIndex: -1 }, head,
    h('div', { class: 'ub-ref-top' }, search),
    h('div', { class: 'modal-body' }, nav, list, detail));
  const back = h('div', { class: 'modal-back ub-ref-back', onMousedown: (ev: MouseEvent) => { if (ev.target === back) close(); } }, modal);
  // moved aside, the program under it can be scrolled and typed in
  const aside = (on: boolean) => back.classList.toggle('aside', on);
  const movable = makeMovable(modal, head, { w: 560, h: 260 }, actions.box, (b) => { aside(!!b); actions.boxChanged(b); });
  aside(movable.moved);
  closeOpen = close;
  document.addEventListener('keydown', keys, true);
  document.body.append(back);
  if (cat !== FROM && sel && !matches().includes(sel)) { cat = 'All'; search.value = ''; }
  drawNav();
  drawList(!sel);
  search.focus();
}
