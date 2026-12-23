// A project folder open in the EMUL8R BASIC editor: what's in it, its list of files, its tabs and its
// windows. What a project is (and what it may ask for) is in core/devproject.ts; the editor does the work.

import type { App } from '../app';
import { detectAsset, isFullPath, type AssetKind } from '../../core/ubasic/assets';
import { badKickOption, CONFIG, decodeText, isBasic, joinArgs, KICK_OPTIONS_HELP, splitArgs, type ProjectConfig, type ProjectMachine } from '../../core/devproject';
import { TEMPLATES, type Template } from '../../core/devtemplates';
import { SID2_ADDRESSES, REU_SIZES, TURBO_SPEEDS } from '../settings';
import { btn, h, menuItem, toast } from './dom';
import { thumbEl } from './ubAssets';

export interface FolderFile { path: string; size: number }
const MAX_FILES = 5000, SKIP = /^(\.|node_modules$|\$RECYCLE\.BIN$|System Volume Information$)/i;
/** files that can have a little picture */
const PICTURES = /\.(spd|spr|64c|chr|koa|kla|art|ocp|map)$/i, THUMB_BYTES = 70000;
/** files the C64 runs */
export const RUNS = /\.(prg|p00|d64|g64|t64|tap|crt|sid)$/i;

export class ProjectFolder {
  files: FolderFile[] = [];
  dirs: string[] = [];
  /** open files, left to right, and the one showing ('' = none) */
  tabs: string[] = [];
  active = '';
  /** sources as they are on disk (what "changed" is measured against) */
  base = new Map<string, string>();
  /** no .ub files: the editor's list of scripts has only a stand-in */
  blank = false;
  /** lines with breakpoints, by file */
  breaks = new Map<string, number[]>();
  shut = new Set<string>(['build']);
  private pictures = new Map<string, { size: number; data: Uint8Array; kind: AssetKind } | null>();
  private byName = new Map<string, string>();
  private readonly sep: string;

  constructor(readonly root: string, public config: ProjectConfig, /** the .json as last saved */ public saved: string) {
    this.sep = root.includes('\\') ? '\\' : '/';
  }

  get name(): string { return this.root.split(/[\\/]/).filter(Boolean).pop() ?? this.root; }
  /** an assembler builds it (else the .ub files are the program) */
  get assembled(): boolean { return !!this.config.main && !isBasic(this.config.main); }
  abs(path: string): string { return isFullPath(path) ? path : this.root.replace(/[\\/]+$/, '') + this.sep + path.replace(/\//g, this.sep); }
  has(path: string): boolean { return this.byName.has(path.toLowerCase()); }
  /** A path as the folder has it: capitals don't matter to Windows, so a source can write them differently. */
  canon(path: string): string { return this.byName.get(path.toLowerCase()) ?? path; }

  /** Read the list of files. False when the folder can't be read. */
  async scan(): Promise<boolean> {
    const files: FolderFile[] = [], dirs: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      const list: { name: string; isDir: boolean; size: number }[] = await window.host.listDir(dir ? this.abs(dir) : this.root);
      const deeper: string[] = [];
      for (const e of list) {
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (SKIP.test(e.name)) continue;
        if (e.isDir) { dirs.push(p); deeper.push(p); } else if (files.length < MAX_FILES) files.push({ path: p, size: e.size });
      }
      if (files.length < MAX_FILES) await Promise.all(deeper.map((d) => walk(d).catch(() => { /* one that can't be read shows empty */ })));
    };
    try { await walk(''); } catch { return false; }
    const by = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
    this.files = files.sort((a, b) => by(a.path, b.path));
    this.dirs = dirs.sort(by);
    this.byName = new Map(files.map((f) => [f.path.toLowerCase(), f.path]));
    for (const [p, x] of this.pictures) if (files.find((f) => f.path === p)?.size !== x?.size) this.pictures.delete(p);
    return true;
  }

  /** Forget a file's picture (it was drawn on). */
  redraw(path: string): void { this.pictures.delete(path); }

  /** The file's picture, when it has one; read the first time (then `ready` is called). */
  picture(f: FolderFile, ready: () => void): { data: Uint8Array; kind: AssetKind } | null {
    if (!PICTURES.test(f.path) || f.size > THUMB_BYTES) return null;
    const known = this.pictures.get(f.path);
    if (known !== undefined) return known;
    this.pictures.set(f.path, null);
    window.host.readFile(this.abs(f.path)).then((data: Uint8Array) => {
      const k = detectAsset(f.path, data);
      if ('no' in k) return;
      this.pictures.set(f.path, { size: f.size, data, kind: k.kind });
      ready();
    }, () => { /* it went, or can't be read: a plain row */ });
    return null;
  }
}

// ------------------------------------------------------------- the list of files
export interface TreeHost {
  dirty(path: string): boolean;
  mark(path: string): 'err' | 'warn' | undefined;
  open(path: string): void;
  menu(path: string, dir: boolean): (HTMLElement | null)[];
  redraw(): void;
  /** files being edited that aren't on disk (yet, or any more) */
  extra(): string[];
}

/** A menu at the pointer. */
export function popup(x: number, y: number, items: (HTMLElement | null)[]): void {
  document.querySelector('.ub-popup')?.remove();
  const menu = h('div', { class: 'menu ub-popup' });
  for (const i of items) if (i) menu.append(i);
  const close = () => { menu.remove(); document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', key, true); };
  const out = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) close(); };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  menu.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('button')) close(); });
  document.body.append(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  document.addEventListener('mousedown', out, true);
  document.addEventListener('keydown', key, true);
}

export function drawTree(app: App, el: HTMLElement, f: ProjectFolder, host: TreeHost): void {
  const more = (path: string, dir: boolean) => btn('⋯', { cls: 'small icon ub-more', title: 'New, rename, delete… (right-click does the same)', onClick: (e) => { e.stopPropagation(); popup(e.clientX, e.clientY, host.menu(path, dir)); } });
  const onMenu = (path: string, dir: boolean) => (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); popup(e.clientX, e.clientY, host.menu(path, dir)); };
  const plus = btn('+', { cls: 'small icon', title: 'New file or folder', onClick: (e) => popup(e.clientX, e.clientY, host.menu('', true)) });
  el.append(h('div', { class: 'ub-scripts-head', title: f.root, onContextmenu: onMenu('', true) }, h('span', { class: 'name' }, f.config.name || f.name), plus));
  const extra = host.extra().filter((p) => !f.has(p) && !isFullPath(p) && !p.startsWith('../')).map((path) => ({ path, size: 0 }));
  const all = [...f.files, ...extra], step = (p: string) => `padding-left:${4 + 12 * (p.split('/').length - 1)}px`;
  const parent = (p: string) => p.split('/').slice(0, -1).join('/');
  const inDir = new Map<string, FolderFile[]>(), dirsIn = new Map<string, string[]>();
  for (const x of all) { const d = parent(x.path); inDir.set(d, [...(inDir.get(d) ?? []), x]); }
  for (const d of f.dirs) dirsIn.set(parent(d), [...(dirsIn.get(parent(d)) ?? []), d]);
  const list = h('div', { class: 'ub-tree', onContextmenu: onMenu('', true) });
  const draw = (dir: string) => {
    for (const d of dirsIn.get(dir) ?? []) {
      const shut = f.shut.has(d);
      list.append(h('div', { class: 'ub-script ub-dir', style: step(d), title: d, onContextmenu: onMenu(d, true),
        onClick: () => { if (shut) f.shut.delete(d); else f.shut.add(d); host.redraw(); } },
      h('span', { class: 'star' }, shut ? '▸' : '▾'), h('span', { class: 'name' }, d.split('/').pop()!), more(d, true)));
      if (!shut) draw(d);
    }
    for (const x of inDir.get(dir) ?? []) {
      const main = x.path === f.config.main, mark = host.mark(x.path), pic = f.picture(x, host.redraw);
      list.append(h('div', { class: 'ub-script ub-file-row' + (x.path === f.active ? ' sel' : '') + (x.path === CONFIG ? ' quiet' : ''), style: step(x.path),
        title: `${x.path}${main ? '\nThe main file: it runs' : ''}\n${x.path === CONFIG ? 'The project\'s settings' : `${x.size.toLocaleString('en')} bytes`}`,
        onContextmenu: onMenu(x.path, false), onClick: () => host.open(x.path) },
      h('span', { class: 'star' }, main ? '★' : ''),
      pic ? thumbEl(app, pic.kind, x.path, pic.data) : null,
      h('span', { class: 'name' + (host.dirty(x.path) ? ' dirty' : '') }, x.path.split('/').pop()!),
      mark ? h('span', { class: 'mark ' + mark }, mark === 'err' ? '✖' : '⚠') : null, more(x.path, false)));
    }
  };
  draw('');
  el.append(list);
}

export function drawTabs(el: HTMLElement, f: ProjectFolder, host: { dirty(p: string): boolean; mark(p: string): 'err' | 'warn' | undefined; open(p: string): void; close(p: string): void }): void {
  const name = (p: string) => p.split('/').pop()!;
  el.replaceChildren(...f.tabs.map((p) => {
    const twin = f.tabs.some((q) => q !== p && name(q) === name(p)), dir = p.split('/').slice(-2, -1)[0];
    const tab = h('div', { class: 'ub-tab' + (p === f.active ? ' on' : '') + (host.dirty(p) ? ' dirty' : '') + (host.mark(p) === 'err' ? ' bad' : ''), title: p, role: 'tab',
      onMousedown: (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); },
      onAuxclick: (e: MouseEvent) => { if (e.button === 1) host.close(p); },
      onClick: () => host.open(p) },
    h('span', { class: 'name' }, name(p) + (twin && dir ? ` (${dir})` : '')),
    h('span', { class: 'x', title: 'Close (saves it first); the middle button does too', onClick: (e: MouseEvent) => { e.stopPropagation(); host.close(p); } }, '×'));
    return tab;
  }));
  el.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// ------------------------------------------------------------- windows
function box(title: string, page: (HTMLElement | null)[], yes: string, take: () => boolean | Promise<boolean>, wide = false): Promise<boolean> {
  return new Promise((resolve) => {
    const close = (v: boolean) => { back.remove(); resolve(v); };
    const go = async () => { if (await take()) close(true); };
    const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal notice' + (wide ? ' ub-wide' : '') },
      h('div', { class: 'modal-head' }, h('h2', {}, title), btn('', { icon: 'close', cls: 'icon small', title: 'Close', onClick: () => close(false) })),
      h('div', { class: 'modal-page' }, ...page),
      h('div', { class: 'modal-foot' }, btn('Cancel', { onClick: () => close(false) }), btn(yes, { cls: 'primary', onClick: () => void go() }))));
    back.addEventListener('close', () => close(false));
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button, select')) { e.preventDefault(); e.stopPropagation(); void go(); }
      else if (!/^F\d+$/.test(e.key)) e.stopPropagation();
    });
    back.addEventListener('keyup', (e) => e.stopPropagation());
    document.body.append(back);
    (back.querySelector<HTMLElement>('input:checked, input, select') ?? back.querySelector<HTMLElement>('.primary'))!.focus();
  });
}
const row = (label: string, ...what: (HTMLElement | string)[]) => h('label', { class: 'ub-set-row' }, h('span', {}, label), h('span', { class: 'ub-set-in' }, ...what));
const pick = (value: string, options: [string, string][]) => {
  const s = h('select', { class: 'inp' }, ...options.map(([v, t]) => h('option', { value: v }, t)));
  s.value = value;
  return s;
};

/** What a new project starts with, or null. */
export async function askTemplate(): Promise<Template | null> {
  let group = '';
  const list: HTMLElement[] = [];
  TEMPLATES.forEach((t, i) => {
    if (t.group !== group) list.push(h('div', { class: 'menu-title' }, group = t.group));
    list.push(h('label', { class: 'ub-template' }, h('input', { type: 'radio', name: 'ub-template', value: t.id, checked: i === 0 }), h('span', {}, h('b', {}, t.label), h('small', {}, t.about))));
  });
  const page = h('div', {}, ...list, h('p', { class: 'hint' }, 'Next, choose an empty folder for it (you can make one there). Everything in the project is an ordinary file in that folder.'));
  let id = '';
  const ok = await box('New project', [page], 'Choose the folder…', () => { id = page.querySelector<HTMLInputElement>('input:checked')?.value ?? ''; return !!id; });
  return ok ? TEMPLATES.find((t) => t.id === id)! : null;
}

/** Which file of a folder is the one to run. '' = cancelled. */
export async function askMain(folder: string, files: string[], guess: string): Promise<string> {
  const s = pick(guess, files.map((f) => [f, f]));
  const ok = await box(`Open ${folder} as a project`, [
    h('p', {}, 'Which file is the main one, the one that runs? You can change it later.'), s,
    h('p', { class: 'hint' }, `This puts one small file in the folder, ${CONFIG}, and changes nothing else.`)], 'Open', () => true);
  return ok ? s.value : '';
}

/** Where KickAssembler and Java are on this PC: the user's own settings, never a project's. */
function toolRows(app: App): HTMLElement {
  const t = app.settings.tools, el = h('div', {});
  const draw = () => {
    const what = (p: string, none: string) => h('span', { class: 'ub-set-path', title: p }, p ? p.split(/[\\/]/).slice(-2).join('/') : none);
    el.replaceChildren(
      row('KickAss.jar', what(t.kickass, 'not chosen yet'), btn('Choose…', { cls: 'small', onClick: async () => {
        const f = await window.host.openFile({ filters: [{ name: 'KickAssembler (KickAss.jar)', extensions: ['jar'] }], defaultPath: t.kickass || undefined });
        if (f) { t.kickass = f.path; app.persist(); draw(); }
      } })),
      row('Java', what(t.java, 'the one installed on this PC'), btn('Choose…', { cls: 'small', title: 'Only needed when Java isn\'t found by itself: java.exe, in Java\'s bin folder', onClick: async () => {
        const f = await window.host.openFile({ filters: navigator.userAgent.includes('Windows') ? [{ name: 'Java (java.exe)', extensions: ['exe'] }] : undefined, defaultPath: t.java || undefined });
        if (f) { t.java = f.path; app.persist(); draw(); }
      } }), t.java ? btn('Find it by itself', { cls: 'small', onClick: () => { t.java = ''; app.persist(); draw(); } }) : ''),
      h('div', { class: 'ub-set-links' }, btn('KickAssembler\'s page', { cls: 'small', title: KICK_PAGE, onClick: () => void link(KICK_PAGE) }), btn('Get Java', { cls: 'small', title: JAVA_PAGE, onClick: () => void link(JAVA_PAGE) })));
  };
  draw();
  return el;
}
const KICK_PAGE = 'http://theweb.dk/KickAssembler/', JAVA_PAGE = 'https://adoptium.net/temurin/releases/';
const link = (url: string) => window.host.openUrl(url).catch((e: unknown) => toast(`Could not open ${url}: ${(e as Error).message ?? e}`, true, 6000));

/** Is what's chosen really KickAssembler, and does Java run it? Its version, or what's wrong. */
async function tryKick(app: App): Promise<{ version: string } | { why: string }> {
  const t = app.settings.tools;
  if (!t.kickass) return { why: 'Choose KickAss.jar first.' };
  try {
    const r = await window.host.runTool(t.java || 'java', ['-Djava.awt.headless=true', '-jar', t.kickass], await window.host.dirname(t.kickass), 20000);
    const said = decodeText(r.output), v = /Kick ?Assembler v([\d.]+)/i.exec(said);
    if (v) return { version: v[1] };
    if (/unable to locate a java|no java runtime/i.test(said)) return { why: 'Java isn\'t installed. Get Java, then try again.' };
    return { why: /unable to access jarfile/i.test(said) ? 'That KickAss.jar isn\'t there any more. Choose it again.' : /unsupportedclassversion|unsupported major/i.test(said) ? 'This KickAssembler needs a newer Java.' : 'That file isn\'t KickAssembler.' };
  } catch (e) {
    return { why: /wasn't found|os error 2/i.test(String(e)) ? 'Java isn\'t installed, or can\'t be found. Get Java, or choose its java program.' : `Java didn't start: ${(e as Error).message ?? e}` };
  }
}

/** The window for a PC without KickAssembler set up. True when it works. */
export async function setupKick(app: App, why = ''): Promise<boolean> {
  const note = h('p', { class: 'ub-set-why' }, why);
  return box('Set up KickAssembler', [
    h('p', {}, 'This project is built with KickAssembler, by Mads Nielsen. It\'s free, but it isn\'t part of C64EMUL8R: download it from its page, unpack it, and choose its KickAss.jar here. It needs Java. You only do this once.'),
    toolRows(app), note], 'Ready', async () => {
    note.textContent = 'Trying it…';
    const r = await tryKick(app);
    if ('why' in r) { note.textContent = r.why; return false; }
    toast(`KickAssembler ${r.version} is ready`, false, 3000);
    return true;
  });
}

/** A project's name, main file, options and the C64 it wants. True when something changed. */
export async function projectSettings(app: App, f: ProjectFolder): Promise<boolean> {
  const c = f.config, m = c.machine, before = JSON.stringify([c.name, c.main, c.args, m]);
  const name = h('input', { class: 'inp', maxlength: '60', spellcheck: 'false', value: c.name });
  const mains = f.files.map((x) => x.path).filter((p) => isBasic(p) || /\.(asm|s|a)$/i.test(p));
  const main = pick(c.main, [...(c.main && mains.includes(c.main) ? [] : [[c.main, c.main ? `${c.main} (missing)` : 'not chosen'] as [string, string]]), ...mains.map((p) => [p, p] as [string, string])]);
  const args = h('input', { class: 'inp', spellcheck: 'false', value: joinArgs(c.args), placeholder: '-define DEBUG' });
  const as = (v: unknown) => (v === undefined ? '' : String(v)), any: [string, string] = ['', 'As in Settings'];
  const video = pick(as(m.video), [any, ['PAL', 'PAL'], ['NTSC', 'NTSC']]), sid = pick(as(m.sidModel), [any, ['6581', '6581'], ['8580', '8580']]);
  const sid2 = pick(as(m.sid2Address), [any, ...SID2_ADDRESSES.map((a) => [String(a), a ? `$${a.toString(16).toUpperCase()}` : 'None'] as [string, string])]);
  const reu = pick(as(m.reuSize), [any, ...REU_SIZES.map((s) => [String(s), !s ? 'Off' : s >= 1024 ? `${s / 1024} MB` : `${s} KB`] as [string, string])]);
  const turbo = pick(as(m.turbo), [any, ...TURBO_SPEEDS.map((s) => [String(s), s === 1 ? '1 MHz (stock)' : `${s} MHz`] as [string, string])]);
  const why = h('p', { class: 'ub-set-why' }), kick = h('div', {}, h('div', { class: 'menu-title' }, 'KickAssembler'),
    row('Extra options', args), h('p', { class: 'hint' }, `These can be used: ${KICK_OPTIONS_HELP}`), toolRows(app));
  const which = () => { kick.hidden = isBasic(main.value); };
  main.addEventListener('change', which);
  which();
  const ok = await box('Project settings', [
    row('Name', name), row('Main file', main), kick,
    h('div', { class: 'menu-title' }, 'The C64 it runs on'), h('p', { class: 'hint' }, 'Used while this project\'s program runs; your own settings stay as they are.'),
    row('Video', video), row('SID', sid), row('Second SID', sid2), row('RAM expansion (REU)', reu), row('CPU speed', turbo), why], 'OK', () => {
    const words = splitArgs(args.value), bad = kick.hidden ? null : badKickOption(words);
    if (bad) { why.textContent = bad; return false; }
    c.name = name.value.replace(/\s+/g, ' ').trim() || f.name;
    c.main = main.value;
    c.args = words;
    const num = (s: HTMLSelectElement) => (s.value === '' ? undefined : Number(s.value));
    const next: ProjectMachine = { video: (video.value || undefined) as ProjectMachine['video'], sidModel: (sid.value || undefined) as ProjectMachine['sidModel'], sid2Address: num(sid2), sid2Model: m.sid2Model, reuSize: num(reu), turbo: num(turbo) };
    c.machine = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as ProjectMachine;
    return true;
  }, true);
  return ok && JSON.stringify([c.name, c.main, c.args, c.machine]) !== before;
}
