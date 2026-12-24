// Project folders: a folder with emul8r-project.json in it, and its sources (.ub or .asm) as
// ordinary files. Also what's needed to use KickAssembler: its command line, its messages and the
// .dbg file that says which source line every byte came from.
//
// A project can come from anyone, so nothing in its .json may run a program or write outside the
// build folder: the extra KickAssembler options are a short list (kickOptions), and the programs
// themselves (Java, KickAss.jar) are the user's own settings, never the project's.
// Pure TypeScript (no DOM).

import { basicSysTarget } from './c64';
import { pathFrom, type FileAt } from './ubasic/asmfile';
import { isFullPath, pathInside } from './ubasic/assets';
import { cleanTodo, emptyTodo, isEmptyTodo, type TodoList } from './ubasic/todo';

export const CONFIG = 'emul8r-project.json';
export const BUILD_DIR = 'build';
const FORMAT = 'emul8r-project';

/** The C64 a project wants. Only what it says is changed, and only while its program runs. */
export interface ProjectMachine { video?: 'PAL' | 'NTSC'; sidModel?: '6581' | '8580'; sid2Address?: number; sid2Model?: '6581' | '8580'; reuSize?: number; turbo?: number }
export interface ProjectConfig {
  name: string;
  /** the file that runs, from the project's folder ('' = not chosen yet) */
  main: string;
  /** what builds an assembler main file */
  assembler: string;
  /** extra options for the assembler */
  args: string[];
  machine: ProjectMachine;
  todo: TodoList;
  /** what a newer version wrote, kept as it is */
  other: Record<string, unknown>;
}

export const newConfig = (name: string, main: string): ProjectConfig => ({ name, main, assembler: 'kickass', args: [], machine: {}, todo: emptyTodo(), other: {} });
export const isConfigPath = (p: string) => p.split(/[\\/]/).pop()!.toLowerCase() === CONFIG;
export const isBasic = (p: string) => /\.ub$/i.test(p);
export const isAsm = (p: string) => /\.(asm|s|a|inc|sym|lib)$/i.test(p);

/** A path inside the project, tidied; '' when it isn't one. */
export function insidePath(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || isFullPath(v.trim()) || /^[a-z]:/i.test(v.trim())) return '';
  const p = pathFrom('', v.trim());
  return p.startsWith('..') || /[\0-\x1f]/.test(p) ? '' : p;
}

const oneLine = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

export function cleanMachine(v: unknown): ProjectMachine {
  const m = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>, out: ProjectMachine = {};
  if (m.video === 'PAL' || m.video === 'NTSC') out.video = m.video;
  if (m.sidModel === '6581' || m.sidModel === '8580') out.sidModel = m.sidModel;
  if (m.sid2Model === '6581' || m.sid2Model === '8580') out.sid2Model = m.sid2Model;
  const a = m.sid2Address;
  if (typeof a === 'number' && (a === 0 || (a > 0xd400 && a < 0xe000 && a % 32 === 0))) out.sid2Address = a;
  if (typeof m.reuSize === 'number' && [0, 128, 256, 512, 1024, 2048, 4096, 8192, 16384].includes(m.reuSize)) out.reuSize = m.reuSize;
  if (typeof m.turbo === 'number' && Number.isInteger(m.turbo) && m.turbo >= 1 && m.turbo <= 77) out.turbo = m.turbo;
  return out;
}

export function readConfig(text: string): ProjectConfig {
  let j: Record<string, unknown>;
  try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`${CONFIG} can't be read: ${(e as Error).message}`); }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.format !== FORMAT) throw new Error(`${CONFIG} isn't a C64EMUL8R project`);
  if (typeof j.version === 'number' && j.version > 1) throw new Error('This project was made with a newer C64EMUL8R');
  const { format, version, name, main, assembler, args, machine, todo, ...other } = j;
  void format; void version;
  const t = (todo && typeof todo === 'object' ? todo : {}) as { items?: unknown; groups?: unknown };
  return {
    name: oneLine(name, 60) || 'project', main: insidePath(main), assembler: oneLine(assembler, 20).toLowerCase() || 'kickass',
    args: Array.isArray(args) ? args.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 200)).slice(0, 40) : [],
    machine: cleanMachine(machine), todo: cleanTodo(t.items, t.groups), other,
  };
}

export function writeConfig(c: ProjectConfig): string {
  return JSON.stringify({
    format: FORMAT, version: 1, name: c.name, main: c.main,
    ...(isBasic(c.main) ? {} : { assembler: c.assembler }),
    ...(c.args.length ? { args: c.args } : {}),
    ...(Object.keys(c.machine).length ? { machine: c.machine } : {}),
    ...(isEmptyTodo(c.todo) ? {} : { todo: c.todo }),
    ...c.other,
  }, null, 2) + '\n';
}

/** Why a file or folder can't have this name (a/b makes it in folder a), or null when it's fine. */
export function badFileName(path: string): string | null {
  if (!path.trim()) return 'It needs a name';
  for (const p of path.split('/')) {
    if (!p || p === '.' || p === '..') return 'That isn\'t a name in the project\'s folder';
    if (/[<>:"|?*\\\0-\x1f]/.test(p)) return 'Names can\'t have < > : " | ? * or \\ in them';
    if (/[. ]$/.test(p) || /^ /.test(p)) return 'Names can\'t start with a space, or end with a space or a dot';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)) return `Windows keeps the name ${p} for itself`;
  }
  return null;
}

// ------------------------------------------------------------- text files
/** A source file's text as it's edited, and whether it can be: old sources aren't always UTF-8. */
export function decodeText(d: Uint8Array): string {
  let t: string;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(d); } catch { t = latin1(d); }
  return t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}
const latin1 = (d: Uint8Array) => { let s = ''; for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode(...d.subarray(i, i + 8192)); return s; };
/** The text back as bytes, with the line ends and letters the file had before. */
export function encodeText(text: string, old?: Uint8Array | null): Uint8Array {
  if (!old) return new TextEncoder().encode(text);
  let was: string, plain = false;
  try { was = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(old); } catch { was = latin1(old); plain = true; }
  if (/\r\n/.test(was)) text = text.replace(/\n/g, '\r\n');
  if (plain && !/[^\0-\xff]/.test(text)) return Uint8Array.from(text, (c) => c.charCodeAt(0));
  return new TextEncoder().encode((was.startsWith('\uFEFF') ? '\uFEFF' : '') + text);
}
export const looksText = (d: Uint8Array) => d.length < 4 << 20 && !d.subarray(0, 8192).includes(0);

// ------------------------------------------------------------- KickAssembler
/** options a project may give, and how many words follow each. Kick has others that run programs or write anywhere */
const KICK_OPTIONS: Record<string, number> = { '-define': 1, '-libdir': 1, '-showmem': 0, '-bytedump': 0, '-symbolfile': 0, '-warningsoff': 0 };
export const KICK_OPTIONS_HELP = '-define NAME, -libdir folder, :name=value, -showmem, -bytedump, -symbolfile, -warningsoff';

/** A line of options as words ("..." keeps spaces together). */
export const splitArgs = (s: string) => [...s.matchAll(/"([^"]*)"|\S+/g)].map((m) => m[1] ?? m[0]);
export const joinArgs = (a: string[]) => a.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' ');

/** What's wrong with a project's extra options, or null. */
export function badKickOption(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (/^:[a-z_]\w*=[^\0-\x1f]*$/i.test(a)) continue;
    const n = Object.prototype.hasOwnProperty.call(KICK_OPTIONS, a.toLowerCase()) ? KICK_OPTIONS[a.toLowerCase()] : -1;
    if (n < 0) return `The option ${a} can't be used here. These can: ${KICK_OPTIONS_HELP}`;
    const v = args[i + 1];
    if (n && (v === undefined || v.startsWith('-') || v.startsWith(':'))) return `${a} needs ${a === '-define' ? 'a name' : 'a folder'} after it`;
    if (a.toLowerCase() === '-define' && !/^[a-z_]\w*$/i.test(v)) return `-define ${v}: that isn't a name`;
    if (a.toLowerCase() === '-libdir' && !insidePath(v)) return `-libdir ${v}: use a folder inside the project`;
    i += n;
  }
  return null;
}

const OPCODES = 'adc and asl bcc bcs beq bit bmi bne bpl brk bvc bvs clc cld cli clv cmp cpx cpy dec dex dey eor inc inx iny jmp jsr lda ldx ldy lsr nop ora pha php pla plp rol ror rti rts sbc sec sed sei sta stx sty tax tay tsx txa txs tya';
/** what can follow a ; between two statements on a line: an instruction with its operand, a directive, a label, a bracket */
const STATEMENT = new RegExp(`^\\s*(?:$|[.!{}*#]|\\w+:|//|/\\*|(?:${OPCODES.replace(/ /g, '|')})(?:\\.\\w+)?(?:\\s+[^\\s;]+(?:\\s*[-+*/,]\\s*[^\\s;]+)*)?\\s*(?:;|//|$))`, 'i');

/** A source with ; comments (ACME, 64tass, ca65, DASM) with // ones, as KickAssembler has them, and which lines changed.
 *  In KickAssembler a ; goes between two statements: "nop; nop" stays, and so does one in a string, a comment or .for (...).
 *  "nop   ; jmp loop" could be either: it's changed too (a space in front is how comments are written), but isn't in lines. */
export function kickComments(text: string): { text: string; lines: number[] } {
  const lines: number[] = [];
  let block = false;
  const out = text.split('\n').map((l, n) => {
    let depth = 0;
    for (let i = 0; i < l.length; i++) {
      if (block) { const e = l.indexOf('*/', i); if (e < 0) return l; i = e + 1; block = false; continue; }
      const c = l[i];
      if (c === '"') { const e = l.indexOf('"', i + 1); if (e < 0) return l; i = e; }
      else if (c === "'" && l[i + 2] === "'") i += 2;
      else if (c === '/' && l[i + 1] === '/') return l;
      else if (c === '/' && l[i + 1] === '*') { block = true; i++; }
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ';' && depth <= 0) {
        const sure = !l.slice(0, i).trim() || !STATEMENT.test(l.slice(i + 1));
        if (!sure && (!/\s/.test(l[i - 1]) || !l.slice(i + 1).trim())) continue;
        if (sure) lines.push(n + 1);
        return l.slice(0, i) + '//' + l.slice(i).replace(/^;+/, '');
      }
    }
    return l;
  });
  return { text: out.join('\n'), lines };
}

/** Lines of code in a file: not the empty ones, nor those with only a comment. asm ... end asm in a script counts as assembler. */
export function countCode(text: string, asm: boolean): { basic: number; asm: number } {
  const n = { basic: 0, asm: 0 };
  let inAsm = asm, block = false;
  for (const line of text.split('\n')) {
    let l = line;
    if (asm) {
      // block comments, which can go over lines
      l = '';
      for (let i = 0; i < line.length; i++) {
        if (block) { const e = line.indexOf('*/', i); if (e < 0) break; i = e + 1; block = false; continue; }
        if (line[i] === '"') { const e = line.indexOf('"', i + 1); l += '"'; if (e < 0) break; i = e; continue; }
        if (line[i] === ';' || line.startsWith('//', i)) break;
        if (line.startsWith('/*', i)) { block = true; i++; continue; }
        l += line[i];
      }
    }
    l = l.trim();
    if (!asm && /^end\s+asm\b/i.test(l)) { inAsm = false; n.basic++; continue; }
    if (!l || l.startsWith('//') || l.startsWith(inAsm ? ';' : "'")) continue;
    if (inAsm) n.asm++; else n.basic++;
    if (!asm && /^asm\s*(('|\/\/|;).*)?$/i.test(l)) inAsm = true;
  }
  return n;
}

/** The program made from a main file: build/main.prg. */
export const prgName = (main: string) => main.split('/').pop()!.replace(/\.[^.]*$/, '') + '.prg';

/** Java's words to build a project. The paths are whole ones, as the system writes them. */
export function kickCommand(o: { jar: string; main: string; build: string; prg: string; args: string[]; libdir: (p: string) => string }): string[] {
  const bad = badKickOption(o.args);
  if (bad) throw new Error(bad);
  const extra = o.args.map((a, i) => (o.args[i - 1]?.toLowerCase() === '-libdir' ? o.libdir(a) : a));
  return ['-Djava.awt.headless=true', '-jar', o.jar, o.main, '-odir', o.build, '-o', o.prg, '-debugdump', '-vicesymbols', ...extra];
}

export interface KickMessage { msg: string; kind: 'err' | 'warn'; at?: FileAt }

/** A file as KickAssembler names it (whole, or from the main file's folder), as the project names it. */
export function kickFile(p: string, root: string, main: string): string {
  if (!isFullPath(p)) return pathFrom(main, p);
  return pathInside(p, root) || p.replace(/\\/g, '/');
}

/** The mistakes in what KickAssembler printed. */
export function kickMessages(out: string, code: number, root: string, main: string): KickMessage[] {
  const lines = out.replace(/\r\n?/g, '\n').split('\n'), list: KickMessage[] = [];
  const add = (m: KickMessage) => { if (!list.some((x) => x.msg === m.msg && x.at?.line === m.at?.line && x.at?.file === m.at?.file)) list.push(m); };
  lines.forEach((l, i) => {
    let m = /^\s*\((.+) (\d+):(\d+)\) (Error|Warning):\s*(.*)$/.exec(l);
    if (m) { add({ msg: m[5], kind: m[4] === 'Error' ? 'err' : 'warn', at: { file: kickFile(m[1], root, main), line: +m[2], col: +m[3] } }); return; }
    m = /^(Error|Warning):\s*(.*)$/.exec(l);
    if (!m) return;
    // the place is on the next line; a long message can take more than one
    let msg = m[2];
    for (let k = i + 1; k < Math.min(lines.length, i + 8); k++) {
      const at = /^at line (\d+), column (\d+) in (.+?)\s*$/.exec(lines[k]);
      if (at) { add({ msg, kind: m[1] === 'Error' ? 'err' : 'warn', at: { file: kickFile(at[3], root, main), line: +at[1], col: +at[2] } }); return; }
      if (!lines[k].trim()) break;
      msg += ' ' + lines[k].trim();
    }
    add({ msg: m[2], kind: m[1] === 'Error' ? 'err' : 'warn' });
  });
  if (code !== 0 && !list.some((m) => m.kind === 'err')) {
    const said = lines.map((l) => l.trim()).filter((l) => l && !/^(\/\/|at [\w.$]+\()/.test(l)).slice(-2).join(' ');
    list.push({ msg: said || `KickAssembler stopped (code ${code})`, kind: 'err' });
  }
  return list;
}

/** Did it write this program? (A main file can make only other files.) */
export const kickWrote = (out: string, prg: string) =>
  out.split(/\r?\n/).some((l) => { const m = /^Writing prg file:\s*(.+?)\s*$/.exec(l); return !!m && m[1].replace(/\\/g, '/').toLowerCase() === prg.replace(/\\/g, '/').toLowerCase(); });

export interface SourceSpan extends FileAt { from: number; to: number }
export interface DebugInfo {
  /** which source line each run of bytes came from, by address */
  spans: SourceSpan[];
  labels: { addr: number; name: string }[];
  /** .break lines */
  breaks: { addr: number; condition?: string }[];
}

/** Read a .dbg file (C64debugger's format, which KickAssembler writes with -debugdump). */
export function readDbg(text: string, root: string, main: string): DebugInfo {
  const files = new Map<number, string>(), spans: SourceSpan[] = [], labels = new Map<string, { addr: number; name: string }>(), breaks: DebugInfo['breaks'] = [];
  const hex = (s: string) => parseInt(s.trim().replace(/^\$/, ''), 16);
  let part = '';
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim(), tag = /^<(\/?)(\w+)/.exec(l);
    if (tag) { part = tag[1] ? '' : tag[2]; continue; }
    if (!l) continue;
    if (part === 'Sources') {
      const m = /^(\d+),(.+)$/.exec(l);
      // KickAssembler's own library is inside its .jar: there's no file to show
      if (m && !/^KickAss\.jar:/i.test(m[2])) files.set(+m[1], kickFile(m[2], root, main));
    } else if (part === 'Block') {
      const v = l.split(','), file = files.get(+v[2]), from = hex(v[0]), to = hex(v[1]);
      if (file !== undefined && v.length >= 5 && to >= from && to <= 0xffff) spans.push({ from, to, file, line: +v[3], col: +v[4] });
    } else if (part === 'Labels') {
      const v = l.split(','), addr = hex(v[1]);
      if (v[2] && addr >= 0 && addr <= 0xffff) labels.set(`${addr} ${v[2]}`, { addr, name: v[2] });
    } else if (part === 'Breakpoints') {
      const m = /^[^,]*,(\$[0-9a-f]+),(.*)$/i.exec(l);
      if (m) { const c = m[2].trim().replace(/^if\s+/i, ''); breaks.push({ addr: hex(m[1]), ...(c ? { condition: c } : {}) }); }
    }
  }
  spans.sort((a, b) => a.from - b.from);
  return { spans, labels: [...labels.values()], breaks };
}

/** The source line an address came from. */
export const sourceAt = (d: DebugInfo, addr: number): SourceSpan | undefined => d.spans.find((s) => addr >= s.from && addr <= s.to);

/** Where a breakpoint on a line goes: the start of its code, everywhere it was put (a macro, a loop).
 *  A line without code (a label, a macro's name) takes the next line that has some. */
export function lineAddresses(d: DebugInfo, file: string, line: number): { line: number; addrs: number[] } | null {
  const mine = d.spans.filter((s) => s.file.toLowerCase() === file.toLowerCase() && s.line >= line);
  if (!mine.length) return null;
  const at = Math.min(...mine.map((s) => s.line));
  if (at > line + 20) return null;
  const on = mine.filter((s) => s.line === at), col = Math.min(...on.map((s) => s.col));
  return { line: at, addrs: [...new Set(on.filter((s) => s.col === col).map((s) => s.from))] };
}

/** Where to start a program that BASIC's RUN can't (undefined: it can). */
export function startAddress(prg: Uint8Array, labels: { addr: number; name: string }[]): number | undefined {
  if (prg.length < 3) return undefined;
  const load = prg[0] | prg[1] << 8;
  if (load === 0x801 && (basicSysTarget(prg) !== undefined || prg[2] | prg[3])) return undefined;
  for (const n of ['start', 'main', 'init', 'entry', 'begin']) {
    const l = labels.find((x) => x.name.toLowerCase() === n);
    if (l) return l.addr;
  }
  return load;
}

/** Breakpoint lines after an edit: they stay with their text. */
export function shiftLines(lines: number[], before: string, after: string): number[] {
  const a = before.split('\n'), b = after.split('\n'), d = b.length - a.length;
  if (!d) return lines;
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let end = 0;
  while (end < a.length - top && end < b.length - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  // lines above the change stay; below it they move; removed ones go
  return [...new Set(lines.flatMap((l) => (l <= top ? [l] : l > a.length - end ? [l + d] : l + Math.min(0, d) > top || d > 0 ? [Math.min(l, b.length)] : [])))];
}

/** The most likely main file of a folder that has none chosen: main.*, one named like the folder, the only one. */
export function guessMain(files: string[], folder: string): string {
  const src = files.filter((f) => isBasic(f) || /\.(asm|s|a)$/i.test(f)).filter((f) => !f.startsWith(BUILD_DIR + '/'));
  const stem = (f: string) => f.replace(/\.[^.]*$/, '').toLowerCase();
  const top = [...src].sort((a, b) => a.split('/').length - b.split('/').length);
  return top.find((f) => stem(f.split('/').pop()!) === 'main') ?? top.find((f) => stem(f.split('/').pop()!) === folder.toLowerCase()) ?? top[0] ?? '';
}
