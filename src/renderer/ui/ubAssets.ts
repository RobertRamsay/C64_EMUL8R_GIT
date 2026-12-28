// Windows and little pictures for the EMUL8R BASIC editor's list of included files.
// What the files are and which lines name them is in core/ubasic/assets.ts.

import type { App } from '../app';
import { ASSET_KINDS, assetThumb, badAssetName, guessWidth, whyNot, type AssetKind } from '../../core/ubasic/assets';
import { btn, h } from './dom';
import { cssColour } from './spriteEditor';

/** a file picked or dropped (path '' when the system doesn't say where it is) */
export interface PickedFile { name: string; path: string; data: Uint8Array }
export type AddMode = 'copy' | 'link';

export const kindLabel = (k: AssetKind) => ASSET_KINDS.find(([x]) => x === k)![1];
const GLYPHS: Record<AssetKind, string> = { sprites: '◆', charset: 'A', picture: '▣', map: '▦', music: '♪', sample: '∿', asm: 'asm', data: '01' };

const thumbs = new WeakMap<Uint8Array, Map<string, string>>();
/** The file's picture, or a sign for its kind. */
export function thumbEl(app: App, kind: AssetKind, name: string, data: Uint8Array | undefined, width?: number): HTMLElement {
  let url = '';
  if (data) {
    let m = thumbs.get(data);
    if (!m) thumbs.set(data, m = new Map());
    const pal = app.video.palette, key = `${kind} ${width ?? ''} ${Array.from(pal).join()}`;
    const known = m.get(key);
    if (known !== undefined) url = known;
    else {
      const t = assetThumb(kind, name, data, width);
      if (t) {
        const cv = h('canvas', { width: t.w, height: t.h }), ctx = cv.getContext('2d')!;
        t.px.forEach((c, i) => { if (c < 16) { ctx.fillStyle = cssColour(pal[c]); ctx.fillRect(i % t.w, Math.floor(i / t.w), 1, 1); } });
        url = cv.toDataURL();
      }
      m.set(key, url);
    }
  }
  return h('span', { class: 'ub-thumb' }, url ? h('img', { src: url, alt: '', draggable: 'false' }) : GLYPHS[kind]);
}

/** A window with a question and its answers; resolves to the answer's id, or '' when closed. */
export function choose(title: string, text: string | HTMLElement, answers: [id: string, label: string][]): Promise<string> {
  return new Promise((resolve) => {
    const close = (v: string) => { back.remove(); resolve(v); };
    const cancel = btn('Cancel', { onClick: () => close('') });
    const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal notice' },
      h('div', { class: 'modal-head' }, h('h2', {}, title), btn('', { icon: 'close', cls: 'icon small', title: 'Close', onClick: () => close('') })),
      h('div', { class: 'modal-page' }, typeof text === 'string' ? h('p', {}, text) : text),
      h('div', { class: 'modal-foot' }, cancel, ...answers.map(([id, label], i) => btn(label, { cls: i === answers.length - 1 ? 'primary' : '', onClick: () => close(id) })))));
    back.addEventListener('close', () => close(''));
    document.body.append(back);
    cancel.focus();
  });
}

export interface AddAnswer { kind: AssetKind; name: string; frame: number; width: number; mode: AddMode; remember: boolean }

/**
 * Ask what a file is and how to include it. place: it's outside the program's folder, so also ask
 * whether to copy or link it (canLink: we know where it is).
 */
export function askAdd(app: App, f: PickedFile, o: { kind: AssetKind; name: string; text: string; place: boolean; canLink: boolean; mode: AddMode; frames: (data: Uint8Array) => number }): Promise<AddAnswer | null> {
  return new Promise((resolve) => {
    const kinds = ASSET_KINDS.filter(([k]) => !whyNot(k, f.name, f.data));
    const kind = h('select', { class: 'inp', 'aria-label': 'What it is' });
    for (const [k, l] of kinds) kind.append(h('option', { value: k }, l));
    kind.value = o.kind;
    const input = (value: string, label: string) => h('input', { class: 'inp', value, spellcheck: 'false', 'aria-label': label });
    const name = input(o.name, 'Name in the program'), width = input(String(guessWidth(f.data.length)), 'Bytes to a row');
    const first = o.frames(f.data), frame = input(String(first < 0 ? 13 : first), 'First frame number');
    const pic = h('div', { class: 'ub-add-pic' }), why = h('div', { class: 'ub-add-why', role: 'alert' });
    const row = (label: string, el: HTMLElement, note = '') => h('label', { class: 'ub-add-row' }, h('span', {}, label), el, note ? h('small', {}, note) : null);
    const nameRow = row('Name', name, 'what the program calls it'), widthRow = row('Width', width, 'bytes to a row'), frameRow = row('First frame', frame, 'the next free number');
    const radio = (v: AddMode, label: string, note: string) => {
      const r = h('input', { type: 'radio', name: 'ub-add-mode', value: v });
      r.checked = o.mode === v; r.disabled = v === 'link' && !o.canLink;
      return { r, el: h('label', { class: 'ub-add-mode' }, r, h('span', {}, h('b', {}, label), h('small', {}, note))) };
    };
    const copy = radio('copy', 'Copy into the project', 'The copy sits next to your program, so the project still works when you move or share it.');
    const link = radio('link', 'Link to the original', 'The program uses the file where it is: changes made to it are picked up on the next Run.');
    const remember = h('input', { type: 'checkbox' });
    const close = (v: AddAnswer | null) => { back.remove(); resolve(v); };
    const problem = (): string => {
      const k = kind.value as AssetKind, whole = (el: HTMLInputElement, lo: number, hi: number) => /^\d+$/.test(el.value.trim()) && +el.value >= lo && +el.value <= hi;
      if (k === 'sprites') return whole(frame, 0, 255) ? '' : 'Frame numbers go from 0 to 255';
      if (k === 'asm') return '';
      if (k === 'map' && !whole(width, 1, 1024)) return 'A map is 1 to 1024 bytes wide';
      return badAssetName(name.value.trim(), o.text) ?? '';
    };
    const draw = () => {
      const k = kind.value as AssetKind;
      nameRow.hidden = k === 'sprites' || k === 'asm'; frameRow.hidden = k !== 'sprites'; widthRow.hidden = k !== 'map';
      pic.replaceChildren(thumbEl(app, k, f.name, f.data, k === 'map' ? Math.max(1, Math.min(1024, parseInt(width.value) || 40)) : undefined));
      why.textContent = problem();
      add.disabled = !!why.textContent;
    };
    const done = () => {
      if (problem()) return;
      close({ kind: kind.value as AssetKind, name: name.value.trim(), frame: +frame.value, width: +width.value, mode: link.r.checked ? 'link' : 'copy', remember: o.place && remember.checked });
    };
    const add = btn('Add', { cls: 'primary', onClick: done });
    const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal notice', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Add ${f.name}` },
      h('div', { class: 'modal-head' }, h('h2', {}, `Add ${f.name}`), btn('', { icon: 'close', cls: 'icon small', title: 'Close', onClick: () => close(null) })),
      h('div', { class: 'modal-page ub-add' },
        h('div', { class: 'ub-add-top' }, pic, h('div', { class: 'ub-add-fields' }, row('What it is', kind, `${f.data.length.toLocaleString('en')} bytes`), nameRow, frameRow, widthRow)),
        o.place ? h('div', { class: 'ub-add-place' }, copy.el, link.el, h('label', { class: 'chk' }, remember, 'Remember my choice (Settings > EMUL8R Code changes it)')) : null,
        why),
      h('div', { class: 'modal-foot' }, btn('Cancel', { onClick: () => close(null) }), add)));
    back.addEventListener('input', draw);
    back.addEventListener('change', draw);
    back.addEventListener('close', () => close(null));
    back.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(null); }
      if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) { e.preventDefault(); done(); }
    });
    back.addEventListener('keyup', (e) => e.stopPropagation());
    document.body.append(back);
    draw();
    kind.focus();
  });
}
