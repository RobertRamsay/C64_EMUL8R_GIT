// EMUL8R BASIC: lexer and parser. Source text -> program tree.
// Capitals don't matter; statements end at a new line or ':'; comments start
// with ' or rem. Errors are thrown as UBError with a line and column.

export class UBError extends Error {
  /** in a project: which script (its index in the project's list); line is then that script's own line */
  script?: number;
  /** in an included assembler file: where (line is then the include line's) */
  inFile?: { file: string; line: number; col: number; msg: string };
  constructor(message: string, readonly line: number, readonly col: number) { super(message); }
}

/** Between the scripts of a project when they're compiled together: nothing (a loop, an if) can run across it. */
export const SCRIPT_BREAK = '\f';

// ------------------------------------------------------------------ lexer
export type Tok =
  | { t: 'num'; v: number; line: number; col: number; /** a number with a fraction, as 8.8 fixed point (for speeds) */ fx?: number }
  | { t: 'str'; v: string; line: number; col: number }
  | { t: 'id'; v: string; line: number; col: number }
  | { t: 'op'; v: string; line: number; col: number }
  | { t: 'nl'; v: '\n'; line: number; col: number }
  | { t: 'eof'; v: ''; line: number; col: number };

const OPS2 = ['<=', '>=', '<>', '<<', '>>'];

/** What to write instead of a character the language doesn't have. */
function charHint(two: string): string {
  const c = two[0];
  if (c === '?') return '. Write print';
  if (c === '^') return '. There is no power sign: write 2 * 2 * 2';
  if (c === '#') return '. Files have no numbers here: load "NAME" to address, and save "NAME" from address length n';
  if (two === '!=') return '. For "is not equal to" write <>';
  if (/^&h/i.test(two)) return '. Hex numbers start with $: $D020';
  if ('\u201c\u201d\u201e'.includes(c)) return '. Text goes in plain quotes: "HELLO"';
  if (c === '&') return '. Write and';
  if (c === '|') return '. Write or';
  if (c === '!') return '. Write not';
  if (c === '{' || c === '}') return '. Blocks have no brackets: they finish with a word, like next or end if';
  return '';
}

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1, lineStart = 0;
  const col = () => i - lineStart + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { out.push({ t: 'nl', v: '\n', line, col: col() }); i++; line++; lineStart = i; continue; }
    // the start of the next script in a project: the end of this one (blocks left open are reported there)
    if (c === SCRIPT_BREAK) { out.push({ t: 'nl', v: '\n', line, col: col() }, { t: 'eof', v: '', line, col: col() }); i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    // comments: ' or // anywhere, ; as the first thing on a line (elsewhere ; joins things in print)
    if (c === "'" || (c === '/' && src[i + 1] === '/') || (c === ';' && !src.slice(lineStart, i).trim())) {
      while (i < src.length && src[i] !== '\n' && src[i] !== SCRIPT_BREAK) i++;
      continue;
    }
    const start = col();
    if (/[0-9]/.test(c)) {
      const hex = /^0x([0-9a-f]+)/i.exec(src.slice(i, i + 12));
      if (hex) throw new UBError(`Hex numbers start with $ here: write $${hex[1].toUpperCase()}`, line, start);
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      if (src[j] === '.' && /[0-9]/.test(src[j + 1] ?? '')) {
        let k = j + 1;
        while (k < src.length && /[0-9]/.test(src[k])) k++;
        const f = parseFloat(src.slice(i, k));
        out.push({ t: 'num', v: Math.trunc(f), fx: Math.round(f * 256), line, col: start }); i = k; continue;
      }
      out.push({ t: 'num', v: parseInt(src.slice(i, j), 10), line, col: start }); i = j; continue;
    }
    if (c === '$' || c === '%') {
      const re = c === '$' ? /[0-9a-f]/i : /[01]/;
      let j = i + 1;
      while (j < src.length && re.test(src[j])) j++;
      if (c === '%' && /[a-z0-9_]/i.test(src[i - 1] ?? '')) throw new UBError('Names don\'t end in % here: every number is a whole number already, so leave it out', line, start);
      if (j === i + 1) throw new UBError(c === '$' ? 'Expected hex digits after $' : 'Expected binary digits after %', line, start);
      out.push({ t: 'num', v: parseInt(src.slice(i + 1, j), c === '$' ? 16 : 2), line, col: start }); i = j; continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== '\n' && src[j] !== SCRIPT_BREAK) j++;
      if (src[j] !== '"') throw new UBError('This text is missing its closing "', line, start);
      out.push({ t: 'str', v: src.slice(i + 1, j), line, col: start }); i = j + 1; continue;
    }
    if (/[a-z_]/i.test(c)) {
      let j = i;
      while (j < src.length && /[a-z0-9_]/i.test(src[j])) j++;
      if (src[j] === '$') j++;
      const word = src.slice(i, j).toLowerCase();
      i = j;
      if (word === 'rem') { while (i < src.length && src[i] !== '\n' && src[i] !== SCRIPT_BREAK) i++; continue; }
      out.push({ t: 'id', v: word, line, col: start }); continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) { out.push({ t: 'op', v: two, line, col: start }); i += 2; continue; }
    // a field: boss.x, foes(1).x
    if (c === '.' && /[a-z_]/i.test(src[i + 1] ?? '') && /[a-z0-9_$)]/i.test(src[i - 1] ?? '')) { out.push({ t: 'op', v: c, line, col: start }); i++; continue; }
    if ('+-*/(),;:=<>'.includes(c)) { out.push({ t: 'op', v: c, line, col: start }); i++; continue; }
    throw new UBError(`Unexpected character "${c}"${charHint(two)}`, line, start);
  }
  out.push({ t: 'nl', v: '\n', line, col: col() });
  out.push({ t: 'eof', v: '', line, col: col() });
  return out;
}

// ------------------------------------------------------------------ tree
export interface Pos { line: number; col: number; /** for blocks: the line of their closing word (next, end while...) */ endLine?: number }

export type Expr = Pos & (
  | { k: 'num'; v: number }
  /** raw: the letters as they are (capitals and small), for the Ultimate's names, not turned into C64 characters */
  | { k: 'str'; v: string; raw?: boolean }
  | { k: 'var'; name: string }
  | { k: 'un'; op: '-' | 'not'; e: Expr }
  | { k: 'bin'; op: string; l: Expr; r: Expr }
  /** a function call, an array element or a built-in like abs(x) */
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'seed' }
  | { k: 'reg'; which: 'border' | 'background' | 'ink'; idx?: Expr }
  | { k: 'sprite'; prop: 'x' | 'y' | 'colour' | 'shape' | 'moving' | 'hit' | 'edge'; n: Expr }
  | { k: 'hits'; a: Expr; b: Expr }
  | { k: 'bghit'; n: Expr }
  | { k: 'joy'; dir: 'up' | 'down' | 'left' | 'right' | 'fire'; port: Expr }
  | { k: 'key' }
);

export type SpriteProp = 'x' | 'y' | 'colour' | 'shape' | 'multicolour' | 'wide' | 'tall' | 'behind' | 'edge' | 'colour1' | 'colour2' | 'speedx' | 'speedy';

export type Target = { name: string; idx?: Expr[] } & Pos;

export type PrintItem = { e: Expr } | { sep: ';' | ',' };

export type Stmt = Pos & (
  | { k: 'assign'; target: Target; e: Expr }
  | { k: 'print'; at?: [Expr, Expr]; items: PrintItem[] }
  | { k: 'cls' }
  | { k: 'reg'; which: 'border' | 'background' | 'ink'; idx?: Expr; e: Expr }
  | { k: 'if'; cond: Expr; then: Stmt[]; elifs: { cond: Expr; body: Stmt[] }[]; else?: Stmt[] }
  | { k: 'for'; v: Target; from: Expr; to: Expr; step?: Expr; body: Stmt[] }
  | { k: 'repeatN'; count: Expr; body: Stmt[] }
  | { k: 'repeatUntil'; body: Stmt[]; cond: Expr }
  | { k: 'while'; cond: Expr; body: Stmt[] }
  | { k: 'forever'; body: Stmt[] }
  | { k: 'exit' }
  | { k: 'continue' }
  | { k: 'select'; e: Expr; cases: { values: Expr[]; body: Stmt[] }[]; else?: Stmt[] }
  | { k: 'label'; name: string }
  | { k: 'goto'; name: string }
  | { k: 'gosub'; name: string }
  | { k: 'return'; e?: Expr }
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'end' }
  | { k: 'poke'; addr: Expr; e: Expr }
  | { k: 'waitFrames'; n?: Expr }
  | { k: 'waitSeconds'; n: Expr }
  | { k: 'waitKey' }
  | { k: 'seed'; e: Expr }
  | { k: 'randomize' }
  | { k: 'dim'; name: string; dims: number[] }
  /** dim score: a plain variable, declared (its first value is an assign after it) */
  | { k: 'dimVar'; name: string; /** keep name: not emptied when its procedure starts again */ keep?: boolean }
  /** what is done only the first time the program comes here (the first value of a keep) */
  | { k: 'once'; body: Stmt[] }
  /** dim foes(7) as enemy: a structure; each field has a dim or dimVar of its own ("foes.x") beside this */
  | { k: 'dimStruct'; name: string; type: string; fields: string[]; list: boolean }
  /** foes(1) = foes(2) or swap foes(1), foes(2): every field (made by structs.ts) */
  | { k: 'copyStruct'; a: Target; b: Target; fields: string[]; swap: boolean }
  /** several statements from one line (dim a(5), b(5)) */
  | { k: 'group'; body: Stmt[] }
  /** wait 0.5 seconds: the number of frames on PAL and on NTSC */
  | { k: 'waitFrac'; pal: number; ntsc: number }
  | { k: 'pokew'; addr: Expr; e: Expr }
  /** data 1, 2, "text" / read a, b$ / restore [label] */
  | { k: 'data'; items: (number | string)[] }
  | { k: 'read'; targets: Target[] }
  | { k: 'restore'; name?: string }
  | { k: 'swap'; a: Target; b: Target }
  /** shuffle list [from a to b] */
  | { k: 'shuffle'; name: string; from?: Expr; to?: Expr }
  /** sort list [by field] [from a to b] [down]; fields: a structure's, filled in by structs.ts */
  | { k: 'sort'; name: string; by?: string; from?: Expr; to?: Expr; down: boolean; fields?: string[] }
  /** increase x [by n] / decrease x [by n] */
  | { k: 'increase'; target: Target; by?: Expr; down: boolean }
  | { k: 'printCentre'; row: Expr; items: PrintItem[] }
  | { k: 'drawText'; x: Expr; y: Expr; items: PrintItem[]; size?: Expr }
  /** asm ... end asm: the lines as written, and the program's constants */
  | { k: 'asm'; lines: { text: string; line: number }[]; consts: ReadonlyMap<string, number> }
  | { k: 'shared'; names: string[] }
  | { k: 'spriteOnOff'; on: boolean; n: Expr }
  /** fixed: e is already 8.8 fixed point (a speed written with a fraction) */
  | { k: 'spriteSet'; prop: SpriteProp; n?: Expr; e: Expr; fixed?: boolean }
  | { k: 'spriteDefine'; frame: number; data: number[] }
  | { k: 'includeSprites'; path: string; frame: number }
  /** include data/map/charset/picture/music "file" as name */
  | { k: 'includeFile'; kind: IncludeKind; path: string; name: string; width?: number; rate?: number; /** asm: the program's constants */ consts?: ReadonlyMap<string, number> }
  | { k: 'charsetUse'; name: string }
  | { k: 'showPicture'; name: string }
  | { k: 'playTune'; name: string; song?: Expr }
  | { k: 'move'; n: Expr; x: Expr; y: Expr; speed?: Expr; fixed?: boolean }
  | { k: 'stopSprite'; n: Expr }
  | { k: 'waitSprite'; n: Expr }
  | { k: 'waitFire'; port: Expr }
  | { k: 'animate'; n: Expr; first?: Expr; last?: Expr; speed?: Expr }
  | { k: 'volume'; e: Expr }
  | { k: 'voiceGate'; on: boolean; v: Expr }
  /** note: a fixed note number from "C4"-style text; envelope: 4 values */
  | { k: 'voiceSet'; prop: 'wave' | 'pulse' | 'frequency' | 'note' | 'envelope'; v: Expr; e: Expr[]; note?: number }
  /** notes: [note number or -1 for a rest, frames] */
  | { k: 'play'; notes: [number, number][] }
  | { k: 'stopMusic' }
  | { k: 'waitMusic' }
  | { k: 'sound'; effect: string }
  | { k: 'filter'; prop: 'cutoff' | 'resonance' | 'type' | 'voice'; v?: Expr; e: Expr }
  | { k: 'input'; prompt?: string; target: Target }
  /** screen, graphics, raster and memory commands: what they do is in codegen (CMD_ARGS says how many values) */
  | { k: 'cmd'; op: CmdOp; args: Expr[] }
  /** on raster line call name: the procedure runs each time the beam reaches the line */
  | { k: 'onRaster'; at: Expr; name: string }
  /** stop raster [name]: one procedure, or all of them */
  | { k: 'stopRaster'; name?: string }
  /** load "f" [to a], save "f" from a length n, directory, disk device n */
  | { k: 'disk'; op: 'load' | 'save' | 'directory' | 'device'; name?: Expr; args: Expr[] }
  /** reu store/fetch/swap: args = c64 address, bank, offset, length */
  | { k: 'reu'; op: 'store' | 'fetch' | 'swap'; args: Expr[] }
  /** debugging: the emulator stops here / watches these / shows these values */
  | { k: 'breakpoint' }
  | { k: 'watch'; targets: Target[] }
  | { k: 'debugPrint'; items: PrintItem[] }
  /** play sample name [channel n] [volume v] [pan p] [rate hz] [loop] (Ultimate Audio) */
  | { k: 'playSample'; name: string; ch?: Expr; vol?: Expr; pan?: Expr; rate?: Expr; loop: boolean }
  /** stop sample n (a channel, or a sample's name) / stop samples (all) */
  | { k: 'stopSample'; e?: Expr }
  /** ultimate command a, b, "text"…: bytes (and texts) sent to the Ultimate's command interface */
  /** first: commands sent before it */
  | { k: 'ultimate'; items: Expr[]; first?: Expr[][] }
);

export type IncludeKind = 'data' | 'map' | 'charset' | 'picture' | 'music' | 'sample' | 'asm';

export type CmdOp = 'setchar' | 'setcolour' | 'fill' | 'reverse' | 'screen' | 'shift' | 'charset' | 'mode' | 'pen' | 'plot' | 'unplot'
  | 'line' | 'box' | 'fbox' | 'tri' | 'ftri' | 'circle' | 'fcircle' | 'bclear' | 'waitRaster' | 'scrollx' | 'scrolly' | 'columns' | 'rows' | 'resetTimer'
  | 'copy' | 'fillmem' | 'sys' | 'mousePort' | 'speed' | 'badlines';

export interface Param { name: string; def?: Expr; /** changes go back to the caller's variable */ byref?: boolean }
/** lib: part of the built-in library (written in EMUL8R BASIC), not the user's program */
export interface Routine extends Pos { name: string; isFunction: boolean; params: Param[]; body: Stmt[]; lib?: boolean }
export interface Program { main: Stmt[]; routines: Routine[]; /** where the machine code goes (code at $C000) */ codeAt?: { addr: number } & Pos;
  /** where the second SID is (sid2 at $D420): voices 4-6 */ sid2?: { addr: number } & Pos;
  /** where the text screen is (screen at $0C00) */ screenAt?: { addr: number } & Pos;
  /** how many characters each text holds (text size 255); 80 without it */ textSize?: { max: number } & Pos;
  /** option explicit: every variable needs a dim before it's used */ explicit?: Pos;
  /** in a project: the last line of each script but the last */ scriptEnds?: number[];
  /** a command taken for an assembler file's label: its mistake, if there's no such label after all */ notRead?: UBError }

import { EFFECT_NAMES, parseNote } from './sound-rt';
import { closest, otherWord } from './hints';

// ------------------------------------------------------------------ names

/** the Ultimate's case and keyboard lights: what its menu calls their colours and patterns */
export const LIGHT_COLOURS = ['Red', 'Scarlet', 'Orange', 'Amber', 'Yellow', 'Lemon-Lime', 'Chartreuse', 'Lime', 'Green', 'Jade', 'Spring Green', 'Aquamarine', 'Cyan',
  'Deep Sky Blue', 'Azure', 'Royal Blue', 'Blue', 'Indigo', 'Violet', 'Purple', 'Magenta', 'Fuchsia', 'Rose', 'Cerise', 'White'];
export const LIGHT_MODES = ['Off', 'SID Music', 'Rainbow', 'Rainbow Sparkle', 'Default'];
/** where a program's settings go on their way in (/Temp is the Ultimate's RAM disk: gone when it is switched off) */
const SETTINGS_FILE = '/Temp/uci_config.cfg';

export const COLOURS: Record<string, number> = {
  black: 0, white: 1, red: 2, cyan: 3, purple: 4, green: 5, blue: 6, yellow: 7, orange: 8, brown: 9,
  light_red: 10, dark_grey: 11, grey: 12, light_green: 13, light_blue: 14, light_grey: 15,
};

/** Built-in functions and how many values they take (-1 = any). */
export const BUILTINS: Record<string, [number, number]> = {
  abs: [1, 1], sgn: [1, 1], min: [2, 2], max: [2, 2], hi: [1, 1], lo: [1, 1], peek: [1, 1], peekw: [1, 1],
  rnd: [1, 1], random: [2, 2], chance: [1, 1], choose: [1, 255], keydown: [1, 1],
  char: [2, 2], charcolour: [2, 2], charcolor: [2, 2], point: [2, 2], paddle: [1, 1],
  // text
  len: [1, 1], val: [1, 1], asc: [1, 1], instr: [2, 2], 'left$': [2, 2], 'right$': [2, 2], 'mid$': [2, 3], 'str$': [1, 1], 'chr$': [1, 1],
};

/** Built-in functions that give text. */
export const TEXT_BUILTINS = new Set(['left$', 'right$', 'mid$', 'str$', 'chr$']);

/** Functions that give way to a program's own function or list of the same name (they came later). */
export const LATER_FUNCS: Record<string, [number, number]> = { sqr: [1, 1], sin: [1, 2], cos: [1, 2], distance: [4, 4], limit: [3, 3], 'digits$': [2, 2], 'repeat$': [2, 2],
  'hex$': [1, 2], 'bin$': [1, 2], either: [3, 3] };

/** Commands that give way to a program's own procedure of the same name. */
export const LATER_WORDS = new Set(['data', 'read', 'restore', 'swap', 'shuffle', 'increase', 'decrease', 'draw', 'sort', 'keep', 'triangle']);

/** Values read without brackets. */
export const READINGS = ['raster', 'timer'];

/** Named values with a prefix: W_ waveforms, F_ filter types, E_ sprite edge rules, K_ keys (their PETSCII code). */
export const NAMED: Record<string, number> = {
  w_triangle: 16, w_saw: 32, w_sawtooth: 32, w_pulse: 64, w_noise: 128,
  f_lowpass: 1, f_bandpass: 2, f_highpass: 4,
  e_none: 0, e_stop: 1, e_wrap: 2, e_bounce: 3, e_hide: 4,
  k_space: 32, k_return: 13, k_f1: 133, k_f3: 134, k_f5: 135, k_f7: 136, k_f2: 137, k_f4: 138, k_f6: 139, k_f8: 140,
  k_up: 145, k_down: 17, k_left: 157, k_right: 29, k_delete: 20, k_home: 19, k_stop: 3,
  k_plus: 43, k_minus: 45, k_comma: 44, k_period: 46, k_colon: 58, k_semicolon: 59, k_equals: 61, k_at: 64,
  m_text: 0, m_multicolour_text: 1, m_multicolor_text: 1, m_extended: 2, m_bitmap: 3, m_multicolour_bitmap: 4, m_multicolor_bitmap: 4,
  k_star: 42, k_slash: 47, k_pound: 92, k_arrow_left: 95, k_arrow_up: 94,
  // only for keydown(): keys that never arrive as a character
  k_shift: 256, k_ctrl: 257, k_commodore: 258,
};
for (let c = 65; c <= 90; c++) NAMED['k_' + String.fromCharCode(c + 32)] = c;
for (let d = 0; d <= 9; d++) NAMED['k_' + d] = 48 + d;

/** Words that can't be variable names. */
export const RESERVED = new Set([
  'if', 'then', 'else', 'elseif', 'end', 'endif', 'for', 'to', 'step', 'next', 'repeat', 'until', 'while', 'wend', 'forever',
  'exit', 'continue', 'select', 'case', 'goto', 'gosub', 'return', 'label', 'procedure', 'function', 'call', 'print',
  'cls', 'border', 'background', 'ink', 'poke', 'pokew', 'wait', 'randomize', 'dim', 'const', 'shared',
  'and', 'or', 'xor', 'not', 'mod', 'rem', 'sprite', 'move', 'animate', 'joy', 'key', 'include',
  'volume', 'voice', 'play', 'sound', 'filter', 'input', ...Object.keys(BUILTINS), ...READINGS,
]);

/** Command words that still work as variable names (a command when not followed by = or "("). */
export const COMMAND_WORDS = new Set(['fill', 'reverse', 'screen', 'shift', 'charset', 'mode', 'pen', 'plot', 'unplot', 'line', 'box', 'filled', 'circle',
  'bitmap', 'scroll', 'columns', 'rows', 'reset', 'copy', 'sys', 'mouse',
  'load', 'save', 'directory', 'disk', 'speed', 'badlines', 'reu', 'breakpoint', 'watch', 'debug', 'ultimate', 'palette']);

// ------------------------------------------------------------------ parser

type Ender = string; // 'end if', 'next', 'until', 'else', 'case', ...

export function parse(src: string): Program {
  // sprite define blocks hold picture rows, not commands: take them out (keeping the line numbers)
  // Windows line ends go first: . in a regex stops at \r, so comments in these blocks would stay in
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const defs = new Map<number, { text: string; line: number }[]>();
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*sprite\s+define\b/i.test(lines[i])) continue;
    const rows: { text: string; line: number }[] = [];
    let j = i + 1;
    for (; j < lines.length && !/^\s*end\s+define\b/i.test(lines[j]) && !lines[j].includes(SCRIPT_BREAK); j++) {
      const row = lines[j].replace(/(\/\/|').*$/, '').trim();
      if (row && !row.startsWith(';')) rows.push({ text: row, line: j + 1 });
      lines[j] = '';
    }
    defs.set(i + 1, rows);
    i = j;
  }
  // asm blocks: the same
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*asm\s*(('|\/\/|;).*)?$/i.test(lines[i])) continue;
    const rows: { text: string; line: number }[] = [];
    let j = i + 1;
    for (; j < lines.length && !/^\s*end\s+asm\b/i.test(lines[j]) && !lines[j].includes(SCRIPT_BREAK); j++) { rows.push({ text: lines[j], line: j + 1 }); lines[j] = ''; }
    lines[i] = 'asm';
    defs.set(i + 1, rows);
    i = j;
  }
  const toks = lex(lines.join('\n'));
  return new Parser(toks, defs, constants(toks, defs), types(toks)).program();
}

/** All the structure types first too: a dim can come before its type, or be in another script. */
function types(toks: Tok[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < toks.length - 1; i++) {
    const prev = toks[i - 1];
    if (toks[i].t !== 'id' || toks[i].v !== 'type' || toks[i + 1].t !== 'id' || (prev && prev.t !== 'nl' && prev.t !== 'eof' && !(prev.t === 'op' && prev.v === ':'))) continue;
    try { const t = new Parser(toks).typeAt(i); if (!out.has(t.name)) out.set(t.name, t.fields); } catch { /* the real pass reports it */ }
  }
  return out;
}

/** All the constants first, so one can be used before the line that makes it (or in another script). */
function constants(toks: Tok[], defs: Map<number, { text: string; line: number }[]>): Map<string, number> {
  const consts = new Map<string, number>();
  const starts: number[] = [];
  for (let i = 0; i < toks.length; i++) {
    const prev = toks[i - 1];
    if (toks[i].t === 'id' && toks[i].v === 'const' && (!prev || prev.t === 'nl' || prev.t === 'eof' || (prev.t === 'op' && prev.v === ':'))) starts.push(i);
  }
  // a constant made from another one that comes later: go round again
  for (let round = 0; round < 8 && starts.length; round++) {
    const before = consts.size;
    for (let k = starts.length - 1; k >= 0; k--) {
      try { new Parser(toks, defs, consts).constAt(starts[k]); starts.splice(k, 1); } catch { /* not yet (or a mistake: the real pass reports it) */ }
    }
    if (consts.size === before) break;
  }
  return consts;
}

/** "....##.." rows (hires: . off, anything else on, up to 24 wide) or ".1223.." rows
 *  (multicolour: 1 = sprite colour1, 2 = the sprite's own colour, 3 = sprite colour2, up to 12 wide) -> 63 bytes. */
export function spriteRows(rows: { text: string; line: number }[], defLine: number): number[] {
  if (rows.length > 21) throw new UBError(`A sprite has at most 21 rows, this one has ${rows.length}`, rows[21].line, 1);
  if (!rows.length) throw new UBError('This sprite has no rows: draw it with . and # between "sprite define" and "end define"', defLine, 1);
  const mc = rows.some((r) => /[123]/.test(r.text));
  const out = new Array(63).fill(0);
  rows.forEach((r, y) => {
    const t = r.text.replace(/\s+/g, '');
    if (mc) {
      if (t.length > 12) throw new UBError(`A multicolour sprite row is at most 12 wide (each pixel is double width); this one is ${t.length}`, r.line, 1);
      if (/[^.0123]/.test(t)) throw new UBError('Multicolour rows use . (or 0) for see-through, 1 for sprite colour1, 2 for the sprite\'s colour, 3 for sprite colour2', r.line, 1);
      for (let x = 0; x < t.length; x++) {
        const v = t[x] === '.' ? 0 : +t[x];
        out[y * 3 + (x >> 2)] |= v << (6 - 2 * (x & 3));
      }
    } else {
      if (t.length > 24) throw new UBError(`A sprite row is at most 24 wide; this one is ${t.length}`, r.line, 1);
      for (let x = 0; x < t.length; x++) if (t[x] !== '.' && t[x] !== '0') out[y * 3 + (x >> 3)] |= 0x80 >> (x & 7);
    }
  });
  return out;
}

/** what other languages call the types of numbers and texts */
const OTHER_TYPES = new Set(['integer', 'int', 'number', 'string', 'text', 'byte', 'word', 'long', 'float', 'single', 'double', 'boolean', 'char']);

class Parser {
  private p = 0;
  private routines: Routine[] = [];
  private codeAt?: { addr: number } & Pos;
  private sid2?: { addr: number } & Pos;
  private screenAt?: { addr: number } & Pos;
  private textSize?: { max: number } & Pos;
  private explicit?: Pos;
  private statements = 0;
  private inRoutine: Routine | null = null;
  /** the program's own procedures and functions, wherever they are */
  private own = new Set<string>();
  /** it includes assembler files: their labels are commands too, and may have the name of a later one */
  private hasAsm = false;

  constructor(private toks: Tok[], private defs = new Map<number, { text: string; line: number }[]>(), private consts = new Map<string, number>(), private types = new Map<string, string[]>()) {
    this.hasAsm = toks.some((t, i) => t.t === 'id' && t.v === 'include' && this.isId('asm', toks[i + 1]));
    toks.forEach((t, i) => { if (t.t === 'id' && (t.v === 'procedure' || t.v === 'function')) { const n = toks[i + 1]; if (n?.t === 'id') this.own.add(n.v); } });
  }

  /** read just the "const" statement at token i (for the first pass) */
  constAt(i: number): void { this.p = i; this.statement(); }

  /** Reads a command, unless it makes no sense as one and may be a label in an assembler file: then null, to call it. */
  private orLabel<T>(read: () => T): T | null {
    const from = this.p;
    try { return read(); } catch (e) {
      if (!this.hasAsm || !(e instanceof UBError)) throw e;
      this.p = from;
      this.notRead ??= e;
      return null;
    }
  }
  /** why the first of those wasn't a command (see Program.notRead) */
  private notRead?: UBError;

  /** read just the type block at token i (for the first pass) */
  typeAt(i: number): { name: string; fields: string[] } { this.p = i; return this.typeBlock(); }

  private typesMade = new Set<string>();
  /** type name, then its fields (one or more to a line), then end type */
  private typeBlock(): { name: string; fields: string[] } {
    const t = this.tok;
    this.p++;
    const n = this.name('a name for the type');
    if (n.v.endsWith('$')) this.err('A type\'s name has no $', n);
    if (!this.atEol()) this.err(`The fields go on the lines after "type ${n.v}", then end type`);
    const fields: string[] = [];
    for (;;) {
      this.skipNewlines();
      if (this.isId('end') && this.isId('type', this.peek())) { this.p += 2; break; }
      const f = this.tok;
      if (f.t === 'eof') this.err('This type is missing its "end type"', t);
      if (f.t !== 'id') this.err(`Expected a field's name but found ${this.desc(f)}`);
      if (['end', 'type', 'const', 'dim', 'procedure', 'function', 'asm'].includes(f.v)) this.err(f.v === 'dim' ? 'Fields need no dim: just their names' : `"${f.v}" can't be a field. Is the "end type" missing?`);
      this.p++;
      if (this.isId('as')) { if (this.peek().t === 'id' && !OTHER_TYPES.has(String(this.peek().v))) this.err('A field is a number or a text (with $): it can\'t be another structure'); this.noTypes(); }
      if (this.isOp('(')) this.err('A field can\'t be a list. Use more fields, or a list beside the structure');
      if (this.isOp('=')) this.err('Fields have no first values here: they start at 0 (texts empty). Set them after the dim');
      if (fields.includes(f.v)) this.err(`"${f.v}" is in this type twice`, f);
      fields.push(f.v);
      if (!this.acceptOp(',') && !this.atEol()) this.err(`Expected "," or the next line but found ${this.desc(this.tok)}`);
    }
    if (!fields.length) this.err('This type has no fields: write their names between type and end type, like x, y', t);
    return { name: n.v, fields };
  }

  /** ".x" after the name of a structure, if it's there: "boss.x". Any word can be a field. */
  private field(base: string): string {
    if (!this.acceptOp('.')) return base;
    const f = this.tok;
    if (f.t !== 'id') return this.err(`Expected a field's name but found ${this.desc(f)}`);
    this.p++;
    if (this.isOp('.')) this.err('A field can\'t have fields of its own');
    if (this.isOp('(') && this.toks[this.p - 3]?.t === 'id') this.err(`The number goes after the list's name: ${base}(0).${f.v}`);
    return `${base}.${f.v}`;
  }

  // --- token helpers
  private get tok(): Tok { return this.toks[this.p]; }
  /** the current token's kind (a method, so TypeScript doesn't narrow it across p++) */
  private kind(): Tok['t'] { return this.toks[this.p].t; }
  private peek(n = 1): Tok { return this.toks[Math.min(this.p + n, this.toks.length - 1)]; }
  private next(): Tok { return this.toks[this.p++]; }
  private isId(v?: string, t: Tok = this.tok): boolean { return t.t === 'id' && (v === undefined || t.v === v); }
  private isOp(v: string, t: Tok = this.tok): boolean { return t.t === 'op' && t.v === v; }
  private atEol(): boolean { return this.kind() === 'nl' || this.kind() === 'eof' || this.isOp(':'); }
  /** the statement being read starts with a word of another BASIC (its own procedure of that name is fine) */
  private other: Tok | null = null;
  private err(msg: string, t: Tok = this.tok): never {
    const o = this.other;
    if (o && o.line === t.line) throw new UBError(`Unknown command "${o.v}". ${otherWord(String(o.v))}`, o.line, o.col);
    throw new UBError(msg, t.line, t.col);
  }
  private desc(t: Tok): string {
    return t.t === 'nl' ? 'the end of the line' : t.t === 'eof' ? 'the end of the program' : t.t === 'str' ? `"${t.v}"` : `"${t.v}"`;
  }
  private expectOp(v: string, what?: string): void {
    if (!this.isOp(v)) this.err(`Expected ${what ?? `"${v}"`} but found ${this.desc(this.tok)}`);
    this.p++;
  }
  private acceptOp(v: string): boolean { if (this.isOp(v)) { this.p++; return true; } return false; }
  private acceptId(v: string): boolean { if (this.isId(v)) { this.p++; return true; } return false; }
  private expectId(v: string, what?: string): void {
    if (!this.isId(v)) this.err(`Expected ${what ?? `"${v}"`} but found ${this.desc(this.tok)}`);
    this.p++;
  }
  private name(what: string): Tok & { t: 'id' } {
    const t = this.tok;
    if (t.t !== 'id') this.err(`Expected ${what} but found ${this.desc(t)}`);
    if (RESERVED.has(t.v)) this.err(`"${t.v}" is a command word, so it can't be used as ${what}`);
    if (t.v.startsWith('c_')) this.err(`Names starting with C_ are colours, so "${t.v}" can't be used as ${what}`);
    if (NAMED[t.v] !== undefined) this.err(`"${t.v.toUpperCase()}" is a named value, so it can't be used as ${what}`);
    this.p++;
    return t as Tok & { t: 'id' };
  }
  /** a name that may be a command word too: assembler files have labels like play and wait */
  private anyName(what: string): Tok & { t: 'id' } { return this.tok.t === 'id' ? this.next() as Tok & { t: 'id' } : this.name(what); }
  private skipNewlines(): void { while (this.kind() === 'nl' || this.isOp(':')) this.p++; }
  /**
   * ultimate setting "group", "name", value / ultimate lights "Green": write a settings file on the
   * Ultimate's RAM disk (DOS target: open, write, close), then load it (control target $50).
   */
  private ultimateSetting(at: Pos): Stmt {
    const num = (v: number): Expr => ({ ...at, k: 'num', v });
    const raw = (v: string): Expr => ({ ...at, k: 'str', v, raw: true });
    const quoted = (what: string): string => {
      const t = this.tok;
      if (t.t !== 'str') this.err(`Expected ${what} in quotes, written as in the Ultimate's menu: ultimate setting "LED Strip Settings", "Strip Intensity", 20`);
      if (/[\[\]=]/.test(t.v)) this.err(`${what[0].toUpperCase() + what.slice(1)} can't have [, ] or = in it`);
      this.p++;
      return t.v;
    };
    const lights = this.isId('lights', this.peek());
    this.p += 2;
    const text: Expr[][] = [];
    if (lights) {
      const t = this.tok;
      if (t.t !== 'str') this.err(`Expected a colour or pattern in quotes: ultimate lights "Green"`);
      const same = (x: string) => x.toLowerCase() === t.v.trim().toLowerCase();
      const colour = LIGHT_COLOURS.find(same), mode = LIGHT_MODES.find(same);
      if (!colour && !mode) this.err(`The Ultimate's lights have no "${t.v}". Colours: ${LIGHT_COLOURS.join(', ')}. Patterns: ${LIGHT_MODES.join(', ')}`);
      this.p++;
      const set = colour ? `LedStrip Mode=Fixed Color\nFixed Color=${colour}\n` : `LedStrip Mode=${mode}\n`;
      for (const group of ['LED Strip Settings', 'Keyboard Lighting']) text.push([raw(`[${group}]\n`)], [raw(set)]);
    } else {
      const group = quoted('the group'); this.expectOp(',', '"," and the setting\'s name');
      const name = quoted('the setting\'s name'); this.expectOp(',', '"," and the new value');
      text.push([raw(`[${group}]\n`)]);
      if (this.tok.t === 'str') text.push([raw(`${name}=`), raw(quoted('the value')), num(10)]);
      else {
        const e = this.expr(true);
        if (e.k === 'str' || (e.k === 'var' && e.name.endsWith('$')) || (e.k === 'call' && e.name.endsWith('$'))) {
          this.err('The value is text in quotes, or a number (a text variable has no small letters, and the Ultimate wants them)', this.toks[this.p - 1]);
        }
        text.push([raw(`${name}=`), { ...at, k: 'call', name: 'str$', args: [e] }, num(10)]);
      }
    }
    return { ...at, k: 'ultimate', items: [num(4), num(0x50)], first: [
      // the 0 ends the name: firmware 1.2.1 reads on into what an earlier, longer command left behind.
      // Loading without a name takes this same file
      [num(1), num(2), num(0x0a), raw(SETTINGS_FILE), num(0)],
      // the write command has two bytes of filler before the data
      ...text.map((x) => [num(1), num(5), num(0), num(0), ...x]),
      [num(1), num(3)]] };
  }

  private endStatement(): void {
    if (this.atEol()) return;
    const prev = this.toks[this.p - 1];
    const hint = prev && this.isId('end', prev) && this.isId('for') ? '. A for loop finishes with next' : '';
    this.err(`Didn't expect ${this.desc(this.tok)} here${hint}`);
  }
  private pos(t: Tok = this.tok): Pos { return { line: t.line, col: t.col }; }

  // --- program
  program(): Program {
    const main: Stmt[] = [], scriptEnds: number[] = [];
    for (;;) {
      main.push(...this.block([]));
      if (this.tok.t !== 'eof') this.err(`Didn't expect ${this.desc(this.tok)} here`);
      // a project: the next script follows
      if (this.p >= this.toks.length - 1) break;
      scriptEnds.push(this.tok.line);
      this.p++;
    }
    return { main, routines: this.routines, codeAt: this.codeAt, sid2: this.sid2, screenAt: this.screenAt, textSize: this.textSize, explicit: this.explicit, scriptEnds, notRead: this.notRead };
  }

  /** Is the next thing one of these block enders? ('end x' is two words.) */
  private atEnder(enders: Ender[]): Ender | null {
    const t = this.tok;
    if (t.t !== 'id') return null;
    for (const e of enders) {
      const [a, b] = e.split(' ');
      if (t.v !== a) continue;
      if (!b) return e;
      if (this.isId(b, this.peek())) return e;
    }
    // single-word spellings
    const alias: Record<string, Ender> = { endif: 'end if', wend: 'end while', elseif: 'else' };
    if (alias[t.v] && enders.includes(alias[t.v])) return alias[t.v];
    return null;
  }

  private block(enders: Ender[]): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      this.skipNewlines();
      if (this.kind() === 'eof') {
        if (enders.length) this.err(`This block is missing its "${enders[enders.length - 1]}"`);
        return out;
      }
      if (this.atEnder(enders)) return out;
      // a stray ender, e.g. "next" with no "for"
      const stray = this.atEnder(['end if', 'end while', 'end repeat', 'end forever', 'end select', 'end function', 'end procedure', 'next', 'until', 'else', 'case']);
      if (stray) this.err(`"${stray}" without a matching start`);
      const s = this.statement();
      if (s) out.push(s);
      if (!this.atEol() && this.tok.t !== 'eof') this.endStatement();
    }
  }

  private statement(): Stmt | null {
    this.statements++;
    const t = this.tok;
    const at = this.pos(t);
    const before = this.toks[this.p - 1];
    this.other = t.t === 'id' && otherWord(t.v) && !this.isOp('=', this.peek()) && !(t.v === 'on' && this.isId('raster', this.peek())) ? t : null;
    if (t.t === 'num' && before && (this.isId('then', before) || this.isId('else', before))) this.err(`Lines have no numbers here. Put label again at that place, and write goto again after ${before.v}`);
    if (t.t === 'num') this.err(`A line can't start with ${this.desc(t)}. Lines have no numbers here: to jump, write label again and goto again`);
    if (t.t !== 'id') this.err(`A line can't start with ${this.desc(t)}`);
    const w = t.v;
    if (this.isOp('.', this.peek())) {
      const target = this.place();
      if (!this.isOp('=')) this.err(`To change a field write ${target.name} = value`);
      this.p++;
      return { ...at, k: 'assign', target, e: this.expr() };
    }
    switch (w) {
      case 'type':
        if (this.peek().t === 'id' && !this.own.has(w)) {
          if (this.inRoutine) this.err('A type goes in the main program, not in a procedure or function');
          const made = this.orLabel(() => this.typeBlock());
          if (!made) break;
          if (this.typesMade.has(made.name)) this.err(`There are two types called "${made.name}"`, t);
          this.typesMade.add(made.name);
          return null;
        }
        break;
      case 'print': this.p++; return { ...at, ...this.print() };
      case 'cls': this.p++; return { ...at, k: 'cls' };
      case 'border': case 'ink': {
        this.p++; this.acceptOp('=');
        return { ...at, k: 'reg', which: w, e: this.expr() };
      }
      case 'background': {
        this.p++;
        let idx: Expr | undefined;
        if (this.acceptOp('(')) { idx = this.expr(); this.expectOp(')'); }
        this.acceptOp('=');
        return { ...at, k: 'reg', which: 'background', idx, e: this.expr() };
      }
      case 'if': this.p++; return { ...this.ifStmt(), ...at };
      case 'for': {
        this.p++;
        const v = this.target();
        this.expectOp('=', '"=" after the loop variable');
        const from = this.expr();
        this.expectId('to');
        const to = this.expr();
        const step = this.acceptId('step') ? this.expr() : undefined;
        const body = this.block(['next']);
        const endLine = this.tok.line;
        this.p++; // next
        if (this.kind() === 'id' && !this.atEol()) {
          const nt = this.tok, n = this.field(String(this.next().v));
          if (n !== v.name) this.err(`This "next" is for "${n}", but the loop is for "${v.name}"`, nt);
        }
        return { ...at, endLine, k: 'for', v, from, to, step, body };
      }
      case 'repeat': {
        this.p++;
        if (this.atEol()) {
          const body = this.block(['until']);
          const endLine = this.tok.line;
          this.p++;
          return { ...at, endLine, k: 'repeatUntil', body, cond: this.expr() };
        }
        const count = this.expr();
        this.acceptId('times');
        if (this.acceptOp(':') && !(this.kind() === 'nl')) {
          // one-line form: repeat 3: a: b
          const body: Stmt[] = [];
          while (!(this.kind() === 'nl' || this.kind() === 'eof')) {
            if (this.atEnder(['end repeat'])) { this.p += 2; break; }
            const s = this.statement(); if (s) body.push(s);
            if (!this.acceptOp(':')) break;
          }
          return { ...at, k: 'repeatN', count, body };
        }
        const body = this.block(['end repeat']);
        const endLine = this.tok.line;
        this.p += 2;
        return { ...at, endLine, k: 'repeatN', count, body };
      }
      case 'while': {
        this.p++;
        const cond = this.expr();
        const body = this.block(['end while']);
        const endLine = this.tok.line;
        this.p += this.isId('wend') ? 1 : 2;
        return { ...at, endLine, k: 'while', cond, body };
      }
      case 'forever': {
        this.p++;
        const body = this.block(['end forever']);
        const endLine = this.tok.line;
        this.p += 2;
        return { ...at, endLine, k: 'forever', body };
      }
      case 'code':
        if (this.isId('at', this.peek())) {
          if (this.statements > 1 || this.inRoutine) this.err('"code at" must be the first line of the program (before any other command)');
          this.p += 2;
          this.codeAt = { ...at, addr: this.constExpr('the code address') & 0xffff };
          return null;
        }
        break;
      case 'screen':
        if (this.isId('at', this.peek())) {
          if (this.inRoutine) this.err('"screen at" goes in the main program, not in a procedure or function');
          if (this.screenAt) this.err('The screen\'s address is already set ("screen at" once per program)');
          this.p += 2;
          const v = this.constExpr('the screen address') & 0xffff;
          const ok = (v & 0x3ff) === 0 && ((v >= 0x0400 && v <= 0x0c00) || (v >= 0x2000 && v <= 0x3c00));
          if (!ok) this.err('The screen goes at $0400, $0800 or $0C00, or $2000-$3C00, in steps of $0400 ($1000-$1FFF is where the VIC-II sees the character ROM)');
          this.screenAt = { ...at, addr: v };
          return null;
        }
        break;
      case 'option':
        if (this.isId('explicit', this.peek())) {
          if (this.inRoutine) this.err('"option explicit" goes in the main program, not in a procedure or function');
          this.p += 2;
          this.explicit ??= at;
          return null;
        }
        if (this.peek().t === 'id' && !this.own.has(w) && !this.hasAsm) this.err('The only option is option explicit: every variable then needs a dim before it\'s used', this.peek());
        break;
      case 'text':
        if (this.isId('size', this.peek())) {
          if (this.inRoutine) this.err('"text size" goes in the main program, not in a procedure or function');
          if (this.textSize) this.err('The text size is already set ("text size" once per program)');
          this.p += 2;
          const v = this.constExpr('how many characters a text holds');
          if (v < 80 || v > 255) this.err('A text holds 80 to 255 characters: text size 255');
          this.textSize = { ...at, max: v };
          return null;
        }
        if (this.peek().t === 'id') this.noTypes();
        break;
      case 'sid2':
        if (this.isId('at', this.peek())) {
          if (this.inRoutine) this.err('"sid2 at" goes in the main program, not in a procedure or function');
          if (this.sid2) this.err('The second SID\'s address is already set ("sid2 at" once per program)');
          this.p += 2;
          const v = this.constExpr('the second SID\'s address') & 0xffff;
          const ok = (v & 0x1f) === 0 && ((v >= 0xd420 && v <= 0xd7e0) || (v >= 0xde00 && v <= 0xdfe0));
          if (!ok) this.err('The second SID goes at $D420-$D7E0 or $DE00-$DFE0, in steps of $20 (most often $D420, $D500 or $DE00)');
          this.sid2 = { ...at, addr: v };
          return null;
        }
        break;
      case 'exit': this.p++; return { ...at, k: 'exit' };
      case 'continue': this.p++; return { ...at, k: 'continue' };
      case 'select': {
        this.p++;
        this.acceptId('case');
        const e = this.expr();
        const cases: { values: Expr[]; body: Stmt[] }[] = [];
        let els: Stmt[] | undefined;
        this.skipNewlines();
        while (this.isId('case')) {
          this.p++;
          if (this.acceptId('else')) { els = this.block(['end select']); break; }
          const one = (): Expr => {
            const l = this.expr(), t = this.tok;
            return this.acceptId('to') ? { ...this.pos(t), k: 'bin', op: 'to', l, r: this.expr() } : l;
          };
          const values = [one()];
          while (this.acceptOp(',')) values.push(one());
          cases.push({ values, body: this.block(['case', 'end select']) });
        }
        if (!this.atEnder(['end select'])) this.err('Expected "case" or "end select"');
        this.p += 2;
        return { ...at, k: 'select', e, cases, else: els };
      }
      case 'label': {
        this.p++;
        const n = this.name('a label name');
        this.acceptOp(':');
        return { ...at, k: 'label', name: n.v };
      }
      case 'goto': case 'gosub': {
        this.p++;
        if (this.tok.t === 'num') this.err(`Lines have no numbers here. Put label again at that place, and write ${w} again`);
        const n = this.name('a label name');
        return { ...at, k: w, name: n.v };
      }
      case 'return': {
        this.p++;
        if (this.atEol()) return { ...at, k: 'return' };
        if (!this.inRoutine?.isFunction) this.err('Only a function can return a value');
        return { ...at, k: 'return', e: this.expr() };
      }
      case 'call': {
        this.p++;
        const n = this.anyName('a procedure name');
        const args = this.isOp('(') ? this.argList() : [];
        return { ...at, k: 'call', name: n.v, args };
      }
      case 'end': this.p++; return { ...at, k: 'end' };
      case 'on':
        if (this.isId('raster', this.peek())) {
          this.p += 2;
          const line = this.expr();
          this.expectId('call');
          return { ...at, k: 'onRaster', at: line, name: this.name('the procedure to run').v };
        }
        break;
      case 'show':
        if (this.isId('picture', this.peek())) { this.p += 2; return { ...at, k: 'showPicture', name: this.name('the picture\'s name').v }; }
        break;
      case 'stop':
        if (this.isId('sprite', this.peek())) { this.p += 2; return { ...at, k: 'stopSprite', n: this.expr() }; }
        if (this.isId('music', this.peek())) { this.p += 2; return { ...at, k: 'stopMusic' }; }
        if (this.isId('samples', this.peek())) { this.p += 2; return { ...at, k: 'stopSample' }; }
        if (this.isId('sample', this.peek())) {
          this.p += 2;
          if (this.atEol()) this.err('Which sample to stop: stop sample 2 (a channel, 1-7), stop sample boom (wherever it plays), or stop samples (all)');
          return { ...at, k: 'stopSample', e: this.expr() };
        }
        if (this.isId('raster', this.peek())) {
          this.p += 2;
          if (this.atEol()) return { ...at, k: 'stopRaster' };
          return { ...at, k: 'stopRaster', name: this.name('the raster procedure to stop').v };
        }
        // on its own it ends the program, as "end" does
        if (['nl', 'eof'].includes(this.peek().t) || this.isOp(':', this.peek()) || this.isId('else', this.peek())) { this.p++; return { ...at, k: 'end' }; }
        this.err('What to stop: stop sprite n, stop music, stop sample n, stop samples, stop raster; or just "stop" to end the program', this.peek());
      // eslint-disable-next-line no-fallthrough
      case 'sprite': this.p++; return { ...at, ...this.spriteStmt(t) };
      case 'move': {
        this.p++;
        this.expectId('sprite');
        const n = this.expr();
        this.expectId('to');
        const x = this.expr(); this.expectOp(',', '"," between x and y');
        const y = this.expr();
        if (this.acceptId('speed')) { const sp = this.speedValue(); return { ...at, k: 'move', n, x, y, speed: sp.e, fixed: sp.fixed }; }
        return { ...at, k: 'move', n, x, y };
      }
      case 'volume': this.p++; this.acceptOp('='); return { ...at, k: 'volume', e: this.expr() };
      case 'voice': {
        this.p++;
        const w2 = this.tok.t === 'id' ? this.tok.v : '';
        if ((w2 === 'on' || w2 === 'off') && this.isOp('(', this.peek())) {
          this.p++;
          return { ...at, k: 'voiceGate', on: w2 === 'on', v: this.bracketed('a voice number (1-6)') };
        }
        const props: Record<string, 'wave' | 'pulse' | 'frequency' | 'note' | 'envelope'> = { wave: 'wave', pulse: 'pulse', frequency: 'frequency', note: 'note', envelope: 'envelope' };
        const prop = props[w2];
        if (!prop) this.err('Voices have: voice wave(v), voice envelope(v), voice pulse(v), voice note(v), voice frequency(v), voice on(v), voice off(v)');
        this.p++;
        const v = this.bracketed('a voice number (1-6)');
        this.acceptOp('=');
        if (prop === 'note' && this.tok.t === 'str') {
          const nt = this.tok;
          const n = parseNote(nt.v);
          if (n === undefined) this.err('A note is a letter A-G, then # (sharp) or b (flat) if you like, then an octave 0-7: like "C4", "F#3" or "Bb2"', nt);
          this.p++;
          return { ...at, k: 'voiceSet', prop, v, e: [], note: n };
        }
        const e = [this.expr()];
        if (prop === 'envelope') {
          for (let i = 0; i < 3; i++) { this.expectOp(',', 'four values: attack, decay, sustain, release (each 0-15)'); e.push(this.expr()); }
        }
        return { ...at, k: 'voiceSet', prop, v, e };
      }
      case 'play': {
        this.p++;
        if (this.acceptId('music') || this.acceptId('tune')) {
          const n = this.name('the tune\'s name (from include music)').v;
          const song = this.acceptId('song') ? this.expr() : undefined;
          return { ...at, k: 'playTune', name: n, song };
        }
        if (this.acceptId('sample')) {
          const name = this.name('the sample\'s name (from include sample)').v;
          const s: Stmt & { k: 'playSample' } = { ...at, k: 'playSample', name, loop: false };
          for (;;) {
            if (this.acceptId('loop')) { s.loop = true; continue; }
            if (this.isId('on') && this.isId('channel', this.peek())) this.p++;
            const w2 = this.tok.t === 'id' ? String(this.tok.v) : '';
            const key = ({ channel: 'ch', volume: 'vol', pan: 'pan', rate: 'rate' } as const)[w2 as 'channel'];
            if (!key) break;
            if (s[key]) this.err(`"${w2}" is there twice`);
            this.p++; this.acceptOp('=');
            s[key] = this.expr();
          }
          if (!this.atEol() && !this.isOp(':') && !this.isId('else')) this.err('After play sample and its name: channel n, volume v, pan p, rate r or loop');
          return s;
        }
        const st = this.tok;
        if (st.t !== 'str') this.err('Put the notes in quotes, like: play "C4 E4 G4:20 R C5"');
        this.p++;
        const notes: [number, number][] = [];
        for (const word of st.v.split(/\s+/).filter(Boolean)) {
          const m = /^([a-g][#b]?[0-7]|r)(?::(\d+))?$/i.exec(word);
          const len = m?.[2] !== undefined ? +m[2] : 10;
          const n = m && m[1].toLowerCase() !== 'r' ? parseNote(m[1]) : -1;
          if (!m || n === undefined) this.err(`"${word}" isn't a note. Notes are like C4, F#3, Bb2 (letter, # or b, octave 0-7), R is a rest, and :20 after a note makes it last 20 frames`, st);
          if (len < 1 || len > 255) this.err(`"${word}": a note lasts 1 to 255 frames`, st);
          notes.push([n, len]);
        }
        return { ...at, k: 'play', notes };
      }
      case 'sound': {
        this.p++;
        const e = this.tok.t === 'id' ? this.tok.v : '';
        if (!EFFECT_NAMES.includes(e)) this.err(`The sound effects are: ${EFFECT_NAMES.join(', ')}`);
        this.p++;
        return { ...at, k: 'sound', effect: e };
      }
      case 'filter': {
        this.p++;
        const w2 = this.tok.t === 'id' ? this.tok.v : '';
        if (w2 === 'voice') { this.p++; const v = this.bracketed('a voice number (1-6)'); return { ...at, k: 'filter', prop: 'voice', v, e: this.setValue() }; }
        if (w2 !== 'cutoff' && w2 !== 'resonance' && w2 !== 'type') this.err('Expected filter cutoff n (0-2047), filter resonance n (0-15), filter type F_LOWPASS / F_BANDPASS / F_HIGHPASS, or filter voice(v) on/off');
        this.p++;
        this.acceptOp('=');
        return { ...at, k: 'filter', prop: w2, e: this.expr() };
      }
      case 'animate': {
        this.p++;
        this.expectId('sprite');
        const n = this.expr();
        if (this.acceptId('off')) return { ...at, k: 'animate', n };
        if (!this.acceptId('frames')) this.expectId('frame');
        const first = this.expr();
        this.expectId('to');
        const last = this.expr();
        const speed = this.acceptId('speed') ? this.expr() : undefined;
        return { ...at, k: 'animate', n, first, last, speed };
      }
      // eslint-disable-next-line no-fallthrough
      case 'poke': case 'pokew': {
        this.p++;
        const addr = this.expr(); this.expectOp(',');
        return { ...at, k: w, addr, e: this.expr() };
      }
      case 'wait': {
        this.p++;
        if (this.acceptId('frame')) return { ...at, k: 'waitFrames' };
        if (this.acceptId('frames')) return { ...at, k: 'waitFrames', n: this.expr() };
        if (this.acceptId('key')) return { ...at, k: 'waitKey' };
        if (this.acceptId('fire')) return { ...at, k: 'waitFire', port: this.bracketed('a joystick port (1 or 2)') };
        if (this.acceptId('sprite')) return { ...at, k: 'waitSprite', n: this.expr() };
        if (this.acceptId('music')) return { ...at, k: 'waitMusic' };
        if (this.acceptId('raster')) return { ...at, k: 'cmd', op: 'waitRaster', args: [this.expr()] };
        const ft = this.tok;
        if (ft.t === 'num' && ft.fx !== undefined && (this.isId('seconds', this.peek()) || this.isId('second', this.peek()))) {
          this.p += 2;
          if (ft.fx / 256 > 500) this.err('A wait with a fraction is up to 500 seconds', ft);
          return { ...at, k: 'waitFrac', pal: Math.max(1, Math.round(ft.fx * 50 / 256)), ntsc: Math.max(1, Math.round(ft.fx * 60 / 256)) };
        }
        const n = this.expr();
        if (this.acceptId('seconds') || this.acceptId('second')) return { ...at, k: 'waitSeconds', n };
        if (this.acceptId('frames') || this.acceptId('frame')) return { ...at, k: 'waitFrames', n };
        this.err('Expected "wait frame", "wait frames n", "wait n seconds" or "wait key"');
      }
      // eslint-disable-next-line no-fallthrough
      case 'random': {
        if (this.isId('seed', this.peek())) {
          this.p += 2; this.acceptOp('=');
          return { ...at, k: 'seed', e: this.expr() };
        }
        this.err('Did you mean "random seed n"? random(a, b) gives a number to use in a sum');
      }
      // eslint-disable-next-line no-fallthrough
      case 'randomize': this.p++; return { ...at, k: 'randomize' };
      case 'dim': {
        this.p++;
        const one = (): Stmt[] => {
          const p = this.pos();
          const n = this.name('a variable or array name');
          if (!this.isOp('(')) {
            // a plain variable, with a first value or without
            this.notConst(n);
            if (this.isId('as')) return this.dimAs(n, p);
            const made: Stmt = { ...p, k: 'dimVar', name: n.v };
            return this.acceptOp('=') ? [made, { ...p, k: 'assign', target: { ...p, name: n.v }, e: this.expr() }] : [made];
          }
          this.expectOp('(');
          const dims = [this.constExpr('an array size')];
          if (this.acceptOp(',')) dims.push(this.constExpr('an array size'));
          if (this.isOp(',')) this.err('Arrays can have one or two sizes, like dim map(40, 25)');
          this.expectOp(')');
          if (dims.some((d) => d < 0 || d > 8000)) this.err('An array size must be between 0 and 8000');
          if (this.isId('as')) return this.dimAs(n, p, dims);
          if (this.isOp('=')) this.err('A list is filled one place at a time, like a(0) = 5, or with read and data');
          return [{ ...p, k: 'dim', name: n.v, dims }];
        };
        const body = one();
        while (this.acceptOp(',')) body.push(...one());
        return body.length === 1 ? { ...body[0], ...at } : { ...at, k: 'group', body };
      }
      case 'const': {
        this.p++;
        const n = this.name('a constant name');
        this.expectOp('=');
        const v = this.constExpr('a constant value');
        const was = this.constSet.get(n.v);
        if (was !== undefined && was !== v) throw new UBError(`"${n.v}" is already a constant with the value ${was}. Give this one another name, or leave out "const" on both for a value that changes`, n.line, n.col);
        this.constSet.set(n.v, v);
        this.consts.set(n.v, v);
        return null;
      }
      case 'shared': {
        this.p++;
        if (!this.inRoutine) this.err('"shared" is only for inside a function or procedure');
        const names = [this.name('a variable name').v];
        while (this.acceptOp(',')) names.push(this.name('a variable name').v);
        return { ...at, k: 'shared', names };
      }
      case 'function': case 'procedure': {
        if (this.inRoutine) this.err(`A ${w} can't be inside another function or procedure`);
        this.p++;
        const n = this.name(`a ${w} name`);
        const params: Param[] = [];
        if (this.acceptOp('(') && !this.acceptOp(')')) {
          do {
            const byref = this.isId('byref') && this.peek().t === 'id';
            if (byref) {
              if (w === 'function') this.err('"byref" is for procedures: a function gives its answer with "return"');
              this.p++;
            }
            const pt = this.name('a parameter name'), pn = pt.v;
            this.notConst(pt);
            const def = this.acceptOp('=') ? this.expr() : undefined;
            if (def && byref) this.err('A "byref" parameter changes a variable of the caller, so it can\'t have a default value');
            if (!def && params.some((q) => q.def)) this.err('Parameters with a default value must come last');
            params.push({ name: pn, def, ...(byref ? { byref } : {}) });
          } while (this.acceptOp(','));
          this.expectOp(')');
        }
        const r: Routine = { ...at, name: n.v, isFunction: w === 'function', params, body: [] };
        this.inRoutine = r;
        r.body = this.block([`end ${w}`]);
        r.endLine = this.tok.line;
        this.inRoutine = null;
        this.p += 2;
        this.routines.push(r);
        return null;
      }
      case 'byte': case 'word': case 'number':
        if (this.peek().t === 'id') this.noTypes();
        break;
      case 'input': {
        this.p++;
        let prompt: string | undefined;
        if (this.tok.t === 'str') {
          prompt = this.tok.v;
          this.p++;
          if (!this.acceptOp(';') && !this.acceptOp(',')) this.err('Put ; between the question and the variable, like: input "YOUR NAME"; name$');
        }
        const target = this.place();
        if (this.isOp(',')) this.err('One answer for each input: write a second input for the next one');
        return { ...at, k: 'input', prompt, target };
      }
      case 'include': {
        this.p++;
        if (this.acceptId('sprites') || this.acceptId('sprite')) {
          const f = this.tok;
          if (f.t !== 'str') this.err('Put the file name in quotes, like: include sprites "ship.spd" at 20');
          this.p++;
          this.expectId('at');
          const frame = this.constExpr('the first frame number');
          if (frame < 0 || frame > 255) this.err('Frame numbers go from 0 to 255');
          return { ...at, k: 'includeSprites', path: f.v, frame };
        }
        const kinds: Record<string, IncludeKind> = { data: 'data', map: 'map', charset: 'charset', font: 'charset', picture: 'picture', music: 'music', tune: 'music', sample: 'sample', asm: 'asm' };
        const kind = this.tok.t === 'id' ? kinds[this.tok.v] : undefined;
        if (!kind) this.err('What to include: include sprites, include charset, include picture, include map, include data, include music, include sample or include asm, then the file name in quotes');
        this.p++;
        const f = this.tok;
        if (f.t !== 'str') this.err(`Put the file name in quotes, like: include ${kind} "file" as name`);
        this.p++;
        if (kind === 'asm') {
          if (this.isId('as')) this.err('An assembler file needs no name: its labels are used as they are');
          return { ...at, k: 'includeFile', kind, path: f.v, name: '', consts: this.consts };
        }
        let name = kind === 'charset' ? 'font' : '';
        if (this.acceptId('as')) name = this.name(`a name for the ${kind}`).v;
        else if (kind !== 'charset') this.err(`Give it a name to use in the program: include ${kind} "${f.v}" as ${kind === 'music' ? 'tune' : kind === 'picture' ? 'title' : kind === 'map' ? 'level' : kind === 'sample' ? 'boom' : 'table'}`);
        if (name.endsWith('$')) this.err('Included files have names without $');
        let width: number | undefined;
        if (kind === 'map') {
          if (!this.acceptId('width')) this.err(`A map needs its width (how many bytes a row has): include map "${f.v}" as ${name} width 40`);
          width = this.constExpr('the map width');
          if (width < 1 || width > 1024) this.err('A map is 1 to 1024 wide');
        }
        let rate: number | undefined;
        if (kind === 'sample' && this.acceptId('rate')) {
          rate = this.constExpr('the sample rate');
          if (rate < 1000 || rate > 48000) this.err('A sample rate is 1000 to 48000 (samples a second); 8000 is plenty for sound effects');
        }
        return { ...at, k: 'includeFile', kind, path: f.v, name, width, rate };
      }
      // eslint-disable-next-line no-fallthrough
      case 'asm': {
        const lines = this.defs.get(t.line);
        if (!lines || this.peek().t !== 'nl') break;
        this.p++;
        this.skipNewlines();
        if (!(this.isId('end') && this.isId('asm', this.peek()))) this.err('This asm block is missing its "end asm"', t);
        this.p += 2;
        return { ...at, k: 'asm', lines, consts: this.consts };
      }
    }
    if (LATER_WORDS.has(w) && !this.own.has(w) && !this.isOp('=', this.peek()) && !this.isOp('(', this.peek())) {
      const c = this.orLabel(() => this.later(w));
      if (c) return { ...at, ...c } as Stmt;
    }
    if (w === 'charset' && this.peek().t === 'id' && !['upper', 'lower'].includes(String(this.peek().v))) { this.p++; return { ...at, k: 'charsetUse', name: this.name('a character set name').v }; }
    if (COMMAND_WORDS.has(w) && !this.isOp('=', this.peek()) && !this.isOp('(', this.peek())) {
      const c = this.command6e(w);
      if (c) return { ...at, ...c } as Stmt;
    }
    if ((COMMAND_WORDS.has(w) && !this.isOp('=', this.peek()) && !this.isOp('(', this.peek())) || ((w === 'char' || w === 'charcolour' || w === 'charcolor') && this.isOp('(', this.peek()))) {
      const c = this.command(w);
      if (c) return { ...at, ...c };
    }
    if (w === 'else' || w === 'next' || w === 'until' || w === 'case') this.err(`"${w}" without a matching start`);
    if (RESERVED.has(w) && !BUILTINS[w]) this.err(`"${w}" can't start a line`);
    // assignment, array assignment or procedure call
    const nameTok = this.name('a variable or procedure name');
    if (this.isOp('=')) { this.notConst(nameTok); this.p++; return { ...at, k: 'assign', target: { ...at, name: nameTok.v }, e: this.expr() }; }
    if (this.isOp('(')) {
      // a(1) = 5  or  proc(1, 2)
      const save = this.p;
      const args = this.argList();
      if (this.isOp('.')) {
        const name = this.field(nameTok.v);
        if (!this.isOp('=')) this.err(`To change a field write ${nameTok.v}(0).${name.split('.')[1]} = value`);
        this.p++;
        return { ...at, k: 'assign', target: { ...at, name, idx: args }, e: this.expr() };
      }
      if (this.acceptOp('=')) return { ...at, k: 'assign', target: { ...at, name: nameTok.v, idx: args }, e: this.expr() };
      if (this.atEol()) return { ...at, k: 'call', name: nameTok.v, args };
      this.p = save;
    }
    // proc 1, 2   or   proc
    const args: Expr[] = [];
    if (!this.atEol()) {
      args.push(this.expr(true));
      while (this.acceptOp(',')) args.push(this.expr(true));
    }
    return { ...at, k: 'call', name: nameTok.v, args };
  }

  private target(reading = false): Target {
    const t = this.name('a variable name');
    if (!reading) this.notConst(t);
    return { line: t.line, col: t.col, name: this.field(t.v) };
  }

  /** the constants met so far, in program order */
  private constSet = new Map<string, number>();
  /** a name that's about to be given a value: not a constant's */
  private notConst(t: Tok & { t: 'id' }): void {
    if (this.consts.has(t.v)) throw new UBError(`"${t.v}" is a constant (const ${t.v} = ${this.consts.get(t.v)}), so it can't change. For a value that changes, leave out "const"`, t.line, t.col);
  }

  /** a variable or list element to put something in */
  private place(): Target {
    const t = this.target();
    if (this.isOp('(')) { t.idx = this.argList(); t.name = this.field(t.name); }
    return t;
  }

  /** dim boss as enemy / dim foes(7) as enemy: every field becomes a variable or a list */
  private dimAs(n: Tok & { t: 'id' }, p: Pos, dims?: number[]): Stmt[] {
    this.p++; // as
    const t = this.tok, type = String(t.v), fields = t.t === 'id' ? this.types.get(type) : undefined;
    if (!fields) {
      if (t.t === 'id' && OTHER_TYPES.has(type)) this.noTypes();
      const near = t.t === 'id' ? closest(type, this.types.keys()) : undefined;
      return this.err(t.t === 'id' ? `There's no type called "${type}"${near ? `. Did you mean ${near}?` : `. Make it with type ${type}, its fields, and end type`}` : `Expected the name of a type but found ${this.desc(t)}`);
    }
    if (n.v.endsWith('$')) this.err('A structure\'s name has no $', n);
    this.notConst(n);
    this.p++;
    if (this.isOp('=')) this.err(`A structure's fields start at 0 (texts empty). Set them on their own lines, like ${n.v}${dims ? '(0)' : ''}.${fields[0]} = 5`);
    return [{ ...p, k: 'dimStruct', name: n.v, type, fields, list: !!dims },
      ...fields.map((f): Stmt => (dims ? { ...p, k: 'dim', name: `${n.v}.${f}`, dims } : { ...p, k: 'dimVar', name: `${n.v}.${f}` }))];
  }

  private noTypes(): never { return this.err('Variables don\'t need a type: numbers are whole numbers from -32768 to 32767, and names ending in $ (like name$) hold text'); }

  /** x1, y1 to x2, y2 to x3, y3 */
  private corners(): Expr[] {
    const args: Expr[] = [];
    for (let i = 0; i < 3; i++) {
      if (i) this.expectId('to', '"to" and the next corner: triangle 160, 20 to 60, 180 to 260, 180');
      args.push(this.expr()); this.expectOp(',', '"," between x and y'); args.push(this.expr());
    }
    return args;
  }

  /** Commands a program's own procedure of the same name goes before (null: not one of them). */
  private later(w: string): Stmt | null {
    const at = this.pos();
    switch (w) {
      case 'data': {
        this.p++;
        const items: (number | string)[] = [];
        do {
          const t = this.tok;
          if (t.t === 'str') {
            this.p++; items.push(t.v);
          } else items.push(this.constExpr('a data value'));
        } while (this.acceptOp(','));
        return { ...at, k: 'data', items };
      }
      case 'read': {
        this.p++;
        const targets = [this.place()];
        while (this.acceptOp(',')) targets.push(this.place());
        return { ...at, k: 'read', targets };
      }
      case 'restore': this.p++; return { ...at, k: 'restore', name: this.atEol() || this.isId('else') ? undefined : this.name('a label name').v };
      case 'swap': {
        this.p++;
        const a = this.place();
        this.expectOp(',', '"," and what to swap it with: swap a, b');
        return { ...at, k: 'swap', a, b: this.place() };
      }
      case 'shuffle': {
        this.p++;
        const name = this.name('the list to shuffle').v;
        if (this.isOp('(')) this.err(`Just the list's name: shuffle ${name}, or shuffle ${name} from 1 to 10 for part of it`);
        if (!this.acceptId('from')) return { ...at, k: 'shuffle', name };
        const from = this.expr();
        this.expectId('to');
        return { ...at, k: 'shuffle', name, from, to: this.expr() };
      }
      case 'sort': {
        this.p++;
        const name = this.name('the list to sort').v;
        if (this.isOp('(')) this.err(`Just the list's name: sort ${name}, or sort ${name} from 1 to 10 for part of it`);
        if (this.isOp('.')) this.err(`To sort structures by a field write sort ${name} by ${String(this.peek().v)}`);
        const s: Stmt & { k: 'sort' } = { ...at, k: 'sort', name, down: false };
        while (!this.atEol() && !this.isId('else')) {
          if (!s.by && this.acceptId('by')) s.by = this.anyName('the field to sort by').v;
          else if (!s.from && this.acceptId('from')) { s.from = this.expr(); this.expectId('to'); s.to = this.expr(); }
          else if (this.acceptId('down')) s.down = true;
          else if (!this.acceptId('up')) this.err(`Didn't expect ${this.desc(this.tok)} here. sort can have by a field, from a to b, and down`);
        }
        return s;
      }
      case 'keep': {
        if (this.peek().t !== 'id') return null;
        if (!this.inRoutine) this.err('"keep" is for procedures and functions: the main program\'s variables keep their values anyway');
        this.p++;
        const body: Stmt[] = [];
        do {
          const p = this.pos(), n = this.name('a variable name');
          if (this.isOp('(')) this.err('A list always keeps its values: make it with dim');
          this.notConst(n);
          if (this.isId('as')) { body.push(...this.dimAs(n, p).map((s) => (s.k === 'dimVar' ? { ...s, keep: true } : s))); continue; }
          body.push({ ...p, k: 'dimVar', name: n.v, keep: true });
          if (this.acceptOp('=')) body.push({ ...p, k: 'once', body: [{ ...p, k: 'assign', target: { ...p, name: n.v }, e: this.expr() }] });
        } while (this.acceptOp(','));
        return { ...at, k: 'group', body };
      }
      case 'triangle': this.p++; return { ...at, k: 'cmd', op: 'tri', args: this.corners() };
      case 'increase': case 'decrease': {
        this.p++;
        const target = this.place();
        return { ...at, k: 'increase', target, by: this.acceptId('by') ? this.expr() : undefined, down: w === 'decrease' };
      }
      case 'draw': {
        if (!this.isId('text', this.peek())) return null;
        this.p += 2;
        const x = this.expr(); this.expectOp(',', '"," between x and y');
        const y = this.expr(); this.expectOp(',', '"," and the text: draw text x, y, "HELLO"');
        const items = this.printItems('size');
        if (!items.length) this.err('What to write: draw text x, y, "HELLO"');
        return { ...at, k: 'drawText', x, y, items, size: this.acceptId('size') ? this.expr() : undefined };
      }
    }
    return null;
  }

  /** Disk, Ultimate and debugging commands (null: not one of them). */
  private command6e(w: string): Stmt | null {
    const at = this.pos(this.tok);
    const num = (v: number): Expr => ({ ...this.pos(this.tok), k: 'num', v });
    switch (w) {
      case 'load': {
        this.p++;
        const name = this.expr(true);
        if (this.isOp(',')) this.err('Leave out the ,8 and ,1: load "NAME", or load "NAME" to address. For another drive write disk device 9 first');
        if (this.acceptId('to')) return { ...at, k: 'disk', op: 'load', name, args: [this.expr()] };
        return { ...at, k: 'disk', op: 'load', name, args: [] };
      }
      case 'save': {
        this.p++;
        const name = this.expr(true);
        this.expectId('from', '"from" and the address to save from: save "name" from address length n');
        const a = this.expr();
        this.expectId('length', '"length" and how many bytes: save "name" from address length n');
        return { ...at, k: 'disk', op: 'save', name, args: [a, this.expr()] };
      }
      case 'directory': this.p++; return { ...at, k: 'disk', op: 'directory', args: [] };
      case 'disk':
        if (!this.isId('device', this.peek())) return null;
        this.p += 2; this.acceptOp('=');
        return { ...at, k: 'disk', op: 'device', args: [this.expr()] };
      case 'speed': this.p++; this.acceptOp('='); return { ...at, k: 'cmd', op: 'speed', args: [this.expr()] };
      case 'badlines':
        this.p++;
        if (this.acceptId('on')) return { ...at, k: 'cmd', op: 'badlines', args: [num(1)] };
        if (this.acceptId('off')) return { ...at, k: 'cmd', op: 'badlines', args: [num(0)] };
        return this.err('Expected badlines on or badlines off');
      case 'reu': {
        this.p++;
        const how = this.tok.t === 'id' ? String(this.tok.v) : '';
        const pair = (): Expr[] => { const b = this.expr(); this.expectOp(',', '"," between the REU bank and the place in it'); return [b, this.expr()]; };
        const len = (): Expr => { this.expectId('length', '"length" and how many bytes'); return this.expr(); };
        if (how === 'store') { this.p++; const a = this.expr(); this.expectId('to', '"to" and the REU bank, place: reu store address to bank, place length n'); const bo = pair(); return { ...at, k: 'reu', op: 'store', args: [a, ...bo, len()] }; }
        if (how === 'fetch') { this.p++; const bo = pair(); this.expectId('to', '"to" and the address: reu fetch bank, place to address length n'); const a = this.expr(); return { ...at, k: 'reu', op: 'fetch', args: [a, ...bo, len()] }; }
        if (how === 'swap') { this.p++; const a = this.expr(); this.expectId('with', '"with" and the REU bank, place: reu swap address with bank, place length n'); const bo = pair(); return { ...at, k: 'reu', op: 'swap', args: [a, ...bo, len()] }; }
        return this.err('Expected reu store, reu fetch or reu swap');
      }
      case 'breakpoint': this.p++; return { ...at, k: 'breakpoint' };
      case 'ultimate': {
        if (this.isId('setting', this.peek()) || this.isId('lights', this.peek())) return this.ultimateSetting(at);
        if (!this.isId('command', this.peek())) return null;
        this.p += 2;
        const items: Expr[] = [];
        do items.push(this.expr(true)); while (this.acceptOp(','));
        return { ...at, k: 'ultimate', items };
      }
      case 'palette': {
        // palette reset / palette colour(c) = …; anything else isn't this command (a procedure called palette, say)
        const nx = this.peek();
        if (nx.t !== 'id' || !['reset', 'colour', 'color'].includes(String(nx.v))) return null;
        this.p++;
        if (this.acceptId('reset')) return { ...at, k: 'ultimate', items: [num(4), num(0x54)] };
        this.p++;
        const c = this.bracketed('a colour (0-15)');
        this.expectOp('=', '"=" and the red, green and blue (each 0-255): palette colour(C_BLUE) = 0, 0, 170');
        const r = this.expr(); this.expectOp(',', '"," between red, green and blue');
        const g = this.expr(); this.expectOp(',', '"," between red, green and blue');
        return { ...at, k: 'ultimate', items: [num(4), num(0x53), c, r, g, this.expr()] };
      }
      case 'watch': {
        this.p++;
        const targets: Target[] = [];
        do {
          const t = this.target(true);
          if (this.isOp('(')) { t.idx = this.argList(); t.name = this.field(t.name); }
          targets.push(t);
        } while (this.acceptOp(','));
        return { ...at, k: 'watch', targets };
      }
      case 'debug': {
        if (!this.isId('print', this.peek())) return this.err('Expected debug print and what to show, like: debug print "x = "; x');
        this.p += 2;
        return { ...at, k: 'debugPrint', items: this.printItems() };
      }
    }
    return null;
  }

  private print(): { k: 'print'; at?: [Expr, Expr]; items: PrintItem[] } | { k: 'printCentre'; row: Expr; items: PrintItem[] } {
    let at: [Expr, Expr] | undefined;
    // print centre row, ... ("centre" on its own is still a variable: print centre; "X")
    const nx = this.peek();
    if ((this.isId('centre') || this.isId('center')) && (nx.t === 'num' || (nx.t === 'id' && !['and', 'or', 'xor', 'mod', 'else'].includes(nx.v)))) {
      this.p++;
      const row = this.expr();
      this.expectOp(',', '"," and the text: print centre 12, "GAME OVER"');
      const items = this.printItems();
      if (!items.length) this.err('What to print: print centre 12, "GAME OVER"');
      return { k: 'printCentre', row, items };
    }
    if (this.acceptId('at')) {
      const x = this.expr(); this.expectOp(',', '"," between the column and the row');
      const y = this.expr();
      at = [x, y];
      if (!this.atEol()) { if (!this.acceptOp(',')) this.expectOp(';', '"," after the row'); }
      else return { k: 'print', at, items: [{ sep: ';' }] };
    }
    return { k: 'print', at, items: this.printItems() };
  }

  /** things to print, joined with ; or , (up to the end, or the word `stop`) */
  private printItems(stop?: string): PrintItem[] {
    const items: PrintItem[] = [];
    while (!this.atEol() && !this.isId('else') && !(stop && items.length && this.isId(stop) && !this.isId('of', this.peek()))) {
      if (this.isOp(';') || this.isOp(',')) { items.push({ sep: this.next().v as ';' | ',' }); continue; }
      if (items.length && !('sep' in items[items.length - 1])) this.err('Put ";" or "," between the things to print');
      items.push({ e: this.expr(true) });
    }
    return items;
  }

  private ifStmt(): Stmt & { k: 'if' } {
    const cond = this.expr();
    const hasThen = this.acceptId('then');
    const pos = { line: 0, col: 0 };
    // one-line form: if c then a : b else c : d
    if (hasThen && !(this.kind() === 'nl')) {
      const then: Stmt[] = [];
      let els: Stmt[] | undefined;
      let into = then;
      for (;;) {
        if (this.isId('else')) { this.p++; els = into = []; continue; }
        if (this.kind() === 'nl' || this.kind() === 'eof') break;
        // "if x then label" is not supported: be explicit
        const s = this.statement(); if (s) into.push(s);
        if (!this.acceptOp(':')) {
          if (this.isId('else')) continue;
          if (!(this.kind() === 'nl' || this.kind() === 'eof')) this.endStatement();
          break;
        }
      }
      return { ...pos, k: 'if', cond, then, elifs: [], else: els };
    }
    const then = this.block(['else', 'end if']);
    const elifs: { cond: Expr; body: Stmt[] }[] = [];
    let els: Stmt[] | undefined;
    while (this.atEnder(['else', 'end if']) === 'else') {
      if (this.isId('elseif')) { this.p++; }
      else {
        this.p++; // else
        if (!this.isId('if')) { els = this.block(['end if']); break; }
        this.p++;
      }
      const c = this.expr();
      this.acceptId('then');
      elifs.push({ cond: c, body: this.block(['else', 'end if']) });
    }
    this.p += this.isId('endif') ? 1 : 2;
    return { ...pos, k: 'if', cond, then, elifs, else: els };
  }

  /** "(value)" */
  /** Screen, graphics, raster and memory commands. */
  private command(w: string): { k: 'cmd'; op: CmdOp; args: Expr[] } | null {
    const cmd = (op: CmdOp, args: Expr[]) => ({ k: 'cmd' as const, op, args });
    const num = (v: number): Expr => ({ line: this.tok.line, col: this.tok.col, k: 'num', v });
    const onOff = (what: string): Expr => {
      if (this.acceptId('on')) return num(1);
      if (this.acceptId('off')) return num(0);
      return this.err(`Expected ${what} on or ${what} off`);
    };
    const pair = (): Expr[] => { const x = this.expr(); this.expectOp(',', '"," between x and y'); return [x, this.expr()]; };
    const fixed = (what: string, ok: number[]): Expr => {
      const t = this.tok;
      const e = this.expr();
      const v = foldConst(e);
      if (v === undefined || !ok.includes(v)) this.err(`${what} is ${ok.join(' or ')}`, t);
      return e;
    };
    this.p++;
    switch (w) {
      case 'char': case 'charcolour': case 'charcolor': {
        this.expectOp('(');
        const xy = pair();
        this.expectOp(')');
        this.expectOp('=', `"=" and the ${w === 'char' ? 'character code' : 'colour'}`);
        return cmd(w === 'char' ? 'setchar' : 'setcolour', [...xy, this.expr()]);
      }
      case 'fill': {
        if (this.acceptId('memory')) {
          this.acceptId('at');
          const addr = this.expr();
          this.expectId('length');
          const n = this.expr();
          this.expectId('with');
          return cmd('fillmem', [addr, n, this.expr()]);
        }
        const args = [this.expr()];
        for (let i = 0; i < 5; i++) { this.expectOp(',', 'fill x, y, width, height, character, colour'); args.push(this.expr()); }
        return cmd('fill', args);
      }
      case 'reverse': return cmd('reverse', [onOff('reverse')]);
      case 'screen': return cmd('screen', [onOff('screen')]);
      case 'charset':
        if (this.acceptId('upper')) return cmd('charset', [num(0)]);
        if (this.acceptId('lower')) return cmd('charset', [num(1)]);
        return this.err('Expected charset upper (capitals and graphics) or charset lower (small and capital letters)');
      case 'mode': this.acceptOp('='); return cmd('mode', [this.expr()]);
      case 'pen': this.acceptOp('='); return cmd('pen', [this.expr()]);
      case 'plot': return cmd('plot', pair());
      case 'unplot': return cmd('unplot', pair());
      case 'line': case 'box': { const a = pair(); this.expectId('to'); return cmd(w, [...a, ...pair()]); }
      case 'filled': {
        if (this.acceptId('circle')) { const a = pair(); this.expectOp(',', '"," and the radius'); return cmd('fcircle', [...a, this.expr()]); }
        if (this.acceptId('triangle')) return cmd('ftri', this.corners());
        this.expectId('box', '"filled box", "filled circle" or "filled triangle"'); const a = pair(); this.expectId('to'); return cmd('fbox', [...a, ...pair()]); }
      case 'circle': { const a = pair(); this.expectOp(',', '"," and the radius'); return cmd('circle', [...a, this.expr()]); }
      case 'bitmap': this.expectId('clear'); return cmd('bclear', []);
      case 'scroll': {
        const d = this.acceptId('x') ? 'scrollx' : this.acceptId('y') ? 'scrolly' : this.err('Expected scroll x n or scroll y n (n from 0 to 7)');
        this.acceptOp('=');
        return cmd(d, [this.expr()]);
      }
      case 'columns': this.acceptOp('='); return cmd('columns', [fixed('The screen width', [38, 40])]);
      case 'rows': this.acceptOp('='); return cmd('rows', [fixed('The screen height', [24, 25])]);
      case 'reset': this.expectId('timer'); return cmd('resetTimer', []);
      case 'mouse': this.expectId('port'); this.acceptOp('='); return cmd('mousePort', [fixed('The mouse port', [1, 2])]);
      case 'shift': {
        this.expectId('screen');
        const dirs: Record<string, number> = { left: 0, right: 1, up: 2, down: 3 };
        const d = this.tok.t === 'id' ? dirs[String(this.tok.v)] : undefined;
        if (d === undefined) this.err('Expected shift screen left, right, up or down');
        this.p++;
        return cmd('shift', [num(d!)]);
      }
      case 'copy': {
        const from = this.expr();
        this.expectId('to');
        const to = this.expr();
        this.expectId('length');
        return cmd('copy', [from, to, this.expr()]);
      }
      case 'sys': return cmd('sys', [this.expr()]);
    }
    this.p--;
    return null;
  }

  private bracketed(what: string): Expr {
    this.expectOp('(', `"(" and ${what}`);
    const e = this.expr();
    this.expectOp(')');
    return e;
  }

  /** A speed in pixels per frame: a whole number (any sum) or a fixed number with a fraction like 0.5 (as 8.8 fixed point). */
  private speedValue(): { e: Expr; fixed: boolean } {
    const t = this.tok;
    const neg = this.isOp('-') && this.peek().t === 'num' && (this.peek() as { fx?: number }).fx !== undefined;
    const n = neg ? this.peek() : t;
    if (n.t === 'num' && n.fx !== undefined) {
      this.p += neg ? 2 : 1;
      return { e: { line: t.line, col: t.col, k: 'num', v: neg ? -n.fx : n.fx }, fixed: true };
    }
    return { e: this.expr(), fixed: false };
  }

  /** "= value", "value", "on" or "off" */
  private setValue(): Expr {
    const t = this.tok;
    if (this.acceptId('on')) return { line: t.line, col: t.col, k: 'num', v: 1 };
    if (this.acceptId('off')) return { line: t.line, col: t.col, k: 'num', v: 0 };
    this.acceptOp('=');
    const t2 = this.tok;
    if (this.acceptId('on')) return { line: t2.line, col: t2.col, k: 'num', v: 1 };
    if (this.acceptId('off')) return { line: t2.line, col: t2.col, k: 'num', v: 0 };
    return this.expr();
  }

  private spriteStmt(start: Tok): Stmt {
    const at = this.pos(start);
    const t = this.tok;
    if (t.t !== 'id') this.err('Expected what to do with the sprite, like: sprite on(0), sprite x(0) = 100');
    const w = t.v;
    if ((w === 'on' || w === 'off') && this.isOp('(', this.peek())) {
      this.p++;
      return { ...at, k: 'spriteOnOff', on: w === 'on', n: this.bracketed('a sprite number (0-7)') };
    }
    if (w === 'define') {
      this.p++;
      const frame = this.constExpr('the frame number');
      if (frame < 0 || frame > 255) this.err('Frame numbers go from 0 to 255');
      const data = spriteRows(this.defs.get(start.line) ?? [], start.line);
      this.skipNewlines();
      if (!(this.isId('end') && this.isId('define', this.peek()))) this.err('This sprite is missing its "end define"');
      this.p += 2;
      return { ...at, k: 'spriteDefine', frame, data };
    }
    if (w === 'speed') {
      this.p++;
      const axis = this.tok.t === 'id' ? this.tok.v : '';
      if (axis !== 'x' && axis !== 'y') this.err('Expected "sprite speed x(n)" or "sprite speed y(n)"');
      this.p++;
      const n = this.bracketed('a sprite number (0-7)');
      this.acceptOp('=');
      const sp = this.speedValue();
      return { ...at, k: 'spriteSet', prop: axis === 'x' ? 'speedx' : 'speedy', n, e: sp.e, fixed: sp.fixed };
    }
    const shared: Record<string, SpriteProp> = { colour1: 'colour1', color1: 'colour1', colour2: 'colour2', color2: 'colour2' };
    if (shared[w]) { this.p++; return { ...at, k: 'spriteSet', prop: shared[w], e: this.setValue() }; }
    const props: Record<string, SpriteProp> = {
      x: 'x', y: 'y', colour: 'colour', color: 'colour', shape: 'shape', multicolour: 'multicolour', multicolor: 'multicolour',
      wide: 'wide', tall: 'tall', behind: 'behind', edge: 'edge',
    };
    const prop = props[w];
    if (!prop) this.err(`Unknown sprite setting "${w}". Sprites have: on(n), off(n), x(n), y(n), colour(n), shape(n), multicolour(n), wide(n), tall(n), behind(n), edge(n), speed x(n), speed y(n), colour1, colour2, define`);
    this.p++;
    const n = this.bracketed('a sprite number (0-7)');
    return { ...at, k: 'spriteSet', prop, n, e: this.setValue() };
  }

  private argList(): Expr[] {
    this.expectOp('(');
    const args: Expr[] = [];
    if (this.acceptOp(')')) return args;
    do args.push(this.expr()); while (this.acceptOp(','));
    this.expectOp(')', '")" or ","');
    return args;
  }

  private constExpr(what: string): number {
    const t = this.tok;
    const v = foldConst(this.expr());
    if (v === undefined) this.err(`${what[0].toUpperCase() + what.slice(1)} must be a fixed number`, t);
    return v;
  }

  // --- expressions, lowest precedence first
  expr(allowText = false): Expr {
    const e = this.orExpr();
    void allowText;
    return e;
  }
  private binLevel(ops: string[], nextLevel: () => Expr): Expr {
    let l = nextLevel();
    for (;;) {
      const t = this.tok;
      const op = (t.t === 'op' || t.t === 'id') && ops.includes(t.v) ? t.v : null;
      if (!op) return l;
      this.p++;
      const r = nextLevel();
      l = { line: t.line, col: t.col, k: 'bin', op, l, r };
    }
  }
  private orExpr(): Expr { return this.binLevel(['or', 'xor'], () => this.andExpr()); }
  private andExpr(): Expr { return this.binLevel(['and'], () => this.notExpr()); }
  private notExpr(): Expr {
    const t = this.tok;
    if (this.acceptId('not')) return { line: t.line, col: t.col, k: 'un', op: 'not', e: this.notExpr() };
    return this.cmpExpr();
  }
  private cmpExpr(): Expr { return this.binLevel(['=', '<>', '<', '>', '<=', '>='], () => this.shiftExpr()); }
  private shiftExpr(): Expr { return this.binLevel(['<<', '>>'], () => this.addExpr()); }
  private addExpr(): Expr { return this.binLevel(['+', '-'], () => this.mulExpr()); }
  private mulExpr(): Expr { return this.binLevel(['*', '/', 'mod'], () => this.unary()); }
  private unary(): Expr {
    const t = this.tok;
    if (this.acceptOp('-')) return { line: t.line, col: t.col, k: 'un', op: '-', e: this.unary() };
    if (this.acceptOp('+')) return this.unary();
    return this.primary();
  }
  private primary(): Expr {
    const t = this.tok;
    const at = this.pos(t);
    if (t.t === 'num') {
      this.p++;
      if (t.fx !== undefined) this.err('Numbers with a fraction, like 0.5, only work as speeds and waits: move sprite 0 to 100, 50 speed 0.5, sprite speed x(0) = 1.5 or wait 0.5 seconds');
      if (t.v > 65535) this.err('Numbers go up to 65535');
      return { ...at, k: 'num', v: t.v };
    }
    if (t.t === 'str') { this.p++; return { ...at, k: 'str', v: t.v }; }
    if (this.acceptOp('(')) { const e = this.expr(); this.expectOp(')'); return e; }
    if (t.t !== 'id') {
      // habits from other languages: a == b, a += 1
      const prev = this.toks[this.p - 1], name = this.toks[this.p - 2];
      const v = name?.t === 'id' ? name.v : 'a';
      if (this.isOp('=') && prev && this.isOp('=', prev)) this.err('One = is enough, also in a comparison: if a = 1 then');
      if (this.isOp('=') && prev?.t === 'op' && '+-*/'.includes(prev.v)) {
        const also = prev.v === '+' ? `, or increase ${v} by ...` : prev.v === '-' ? `, or decrease ${v} by ...` : '';
        this.err(`Write ${v} = ${v} ${prev.v} ...${also}`);
      }
      this.err(`Expected a number or a name but found ${this.desc(t)}`);
    }
    const w = t.v;
    if (this.isOp('.', this.peek())) { const n = this.name('a value'); return { ...at, k: 'var', name: this.field(n.v) }; }
    if (w.startsWith('c_')) {
      const c = COLOURS[w.slice(2).replace('gray', 'grey')];
      if (c === undefined) this.err(`There's no colour called ${w.toUpperCase()}. The colours are C_BLACK, C_WHITE, C_RED, C_CYAN, C_PURPLE, C_GREEN, C_BLUE, C_YELLOW, C_ORANGE, C_BROWN, C_LIGHT_RED, C_DARK_GREY, C_GREY, C_LIGHT_GREEN, C_LIGHT_BLUE and C_LIGHT_GREY`);
      this.p++;
      return { ...at, k: 'num', v: c };
    }
    if (NAMED[w] !== undefined) { this.p++; return { ...at, k: 'num', v: NAMED[w] }; }
    if (w === 'random' && this.isId('seed', this.peek())) { this.p += 2; return { ...at, k: 'seed' }; }
    if (w === 'key') { this.p++; return { ...at, k: 'key' }; }
    if (READINGS.includes(w)) { this.p++; return { ...at, k: 'call', name: w, args: [] }; }
    if ((w === 'address' || w === 'size') && this.isId('of', this.peek())) {
      this.p += 2;
      const n = this.anyName('the name of an included file');
      return { ...at, k: 'call', name: w === 'address' ? '$address' : '$size', args: [{ line: n.line, col: n.col, k: 'var', name: this.field(n.v) }] };
    }
    if (w === 'mouse' && this.peek().t === 'id' && ['x', 'y', 'left', 'right', 'button'].includes(String(this.peek().v))) {
      this.p += 2;
      const d = String(this.toks[this.p - 1].v);
      if (d === 'left' || d === 'right') this.expectId('button');
      return { ...at, k: 'call', name: d === 'x' ? '$mousex' : d === 'y' ? '$mousey' : d === 'right' ? '$mouser' : '$mousel', args: [] };
    }
    if (w === 'file' && this.isId('exists', this.peek())) {
      this.p += 2;
      this.expectOp('(');
      const n = this.expr(true);
      this.expectOp(')');
      return { ...at, k: 'call', name: '$exists', args: [n] };
    }
    if (w === 'disk' && this.peek().t === 'id' && ['error', 'message$'].includes(String(this.peek().v))) {
      this.p += 2;
      return { ...at, k: 'call', name: this.toks[this.p - 1].v === 'error' ? '$derr' : '$dmsg$', args: [] };
    }
    if (w === 'reu' && this.isId('size', this.peek())) { this.p += 2; return { ...at, k: 'call', name: '$reusize', args: [] }; }
    if (w === 'is' && this.isId('ultimate', this.peek())) { this.p += 2; return { ...at, k: 'call', name: '$isult', args: [] }; }
    if (w === 'ultimate' && this.peek().t === 'id' && ['reply$', 'status$', 'time$', 'model$', 'error', 'reply'].includes(String(this.peek().v))) {
      this.p += 2;
      const d = String(this.toks[this.p - 1].v);
      if (d === 'reply') {
        if (this.acceptId('size')) return { ...at, k: 'call', name: '$ulen', args: [] };
        return { ...at, k: 'call', name: '$ubyte', args: [this.bracketed('which byte of the reply (0 is the first)')] };
      }
      return { ...at, k: 'call', name: ({ 'reply$': '$urep$', 'status$': '$ustat$', 'time$': '$utime$', 'model$': '$umodel$', error: '$uerr' } as Record<string, string>)[d], args: [] };
    }
    if (w === 'paddle' && this.isId('fire', this.peek())) {
      this.p += 2;
      return { ...at, k: 'call', name: '$pfire', args: [this.bracketed('a paddle number (1-4)')] };
    }
    if (w === 'frame' && this.isId('rate', this.peek())) { this.p += 2; return { ...at, k: 'call', name: '$frate', args: [] }; }
    if (w === 'data' && this.isId('left', this.peek())) { this.p += 2; return { ...at, k: 'call', name: '$dleft', args: [] }; }
    if (w === 'joy') {
      this.p++;
      const d = this.tok.t === 'id' ? this.tok.v : '';
      if (d === 'x' || d === 'y') {
        this.p++;
        const port = this.bracketed('a joystick port (1 or 2)');
        const dir = (dir: 'up' | 'down' | 'left' | 'right'): Expr => ({ ...at, k: 'joy', dir, port });
        // true is -1, so left - right is -1, 0 or 1
        return { ...at, k: 'bin', op: '-', l: dir(d === 'x' ? 'left' : 'up'), r: dir(d === 'x' ? 'right' : 'down') };
      }
      if (!['up', 'down', 'left', 'right', 'fire'].includes(d)) this.err('Expected joy up(p), joy down(p), joy left(p), joy right(p), joy fire(p), joy x(p) or joy y(p), with p the port (1 or 2)');
      this.p++;
      return { ...at, k: 'joy', dir: d as 'up', port: this.bracketed('a joystick port (1 or 2)') };
    }
    if (w === 'sprite') {
      this.p++;
      const d = this.tok.t === 'id' ? this.tok.v : '';
      if (d === 'hits') { this.p++; this.expectOp('('); const a = this.expr(); this.expectOp(','); const b = this.expr(); this.expectOp(')'); return { ...at, k: 'hits', a, b }; }
      if (d === 'at') { this.p++; this.expectId('edge'); return { ...at, k: 'sprite', prop: 'edge', n: this.bracketed('a sprite number (0-7)') }; }
      const props: Record<string, 'x' | 'y' | 'colour' | 'shape' | 'moving' | 'hit'> = { x: 'x', y: 'y', colour: 'colour', color: 'colour', shape: 'shape', moving: 'moving', hit: 'hit' };
      if (!props[d]) this.err('Expected sprite x(n), sprite y(n), sprite colour(n), sprite shape(n), sprite moving(n), sprite hit(n), sprite hits(a, b) or sprite at edge(n)');
      this.p++;
      return { ...at, k: 'sprite', prop: props[d], n: this.bracketed('a sprite number (0-7)') };
    }
    if (w === 'border' || w === 'ink') { this.p++; return { ...at, k: 'reg', which: w }; }
    if (w === 'background' && this.isId('hit', this.peek())) { this.p += 2; return { ...at, k: 'bghit', n: this.bracketed('a sprite number (0-7)') }; }
    if (w === 'background') {
      this.p++;
      let idx: Expr | undefined;
      if (this.acceptOp('(')) { idx = this.expr(); this.expectOp(')'); }
      return { ...at, k: 'reg', which: 'background', idx };
    }
    if (BUILTINS[w]) {
      this.p++;
      if (!this.isOp('(')) this.err(`"${w}" needs its value in brackets, like ${w}(10)`);
      const args = this.argList();
      const [lo, hi] = BUILTINS[w];
      if (args.length < lo || args.length > hi) this.err(lo === hi ? `"${w}" takes ${lo} value${lo > 1 ? 's' : ''}` : `"${w}" takes at least ${lo} value${lo > 1 ? 's' : ''}`, t);
      return { ...at, k: 'call', name: w, args };
    }
    if (this.consts.has(w)) { this.p++; return { ...at, k: 'num', v: this.consts.get(w)! }; }
    const n = this.name('a value');
    if (this.isOp('(')) { const args = this.argList(); return { ...at, k: 'call', name: this.field(n.v), args }; }
    return { ...at, k: 'var', name: n.v };
  }
}

/** The value of an expression made only of fixed numbers, else undefined. Wraps to 16 bits like the C64 does. */
export function foldConst(e: Expr): number | undefined {
  const w = (v: number) => ((v & 0xffff) ^ 0x8000) - 0x8000;
  switch (e.k) {
    case 'num': return w(e.v);
    case 'un': {
      const v = foldConst(e.e);
      if (v === undefined) return undefined;
      return e.op === '-' ? w(-v) : w(~v);
    }
    case 'bin': {
      const a = foldConst(e.l), b = foldConst(e.r);
      if (a === undefined || b === undefined) return undefined;
      switch (e.op) {
        case '+': return w(a + b);
        case '-': return w(a - b);
        case '*': return w(Math.imul(a, b));
        case '/': return b === 0 ? undefined : w(Math.trunc(a / b));
        case 'mod': return b === 0 ? undefined : w(a % b);
        case 'and': return w(a & b);
        case 'or': return w(a | b);
        case 'xor': return w(a ^ b);
        case '<<': return (b & 0xffff) > 15 ? 0 : w(a << b);
        case '>>': return (b & 0xffff) > 15 ? (a < 0 ? -1 : 0) : w(a >> b);
        case '=': return a === b ? -1 : 0;
        case '<>': return a !== b ? -1 : 0;
        case '<': return a < b ? -1 : 0;
        case '>': return a > b ? -1 : 0;
        case '<=': return a <= b ? -1 : 0;
        case '>=': return a >= b ? -1 : 0;
      }
      return undefined;
    }
    case 'call': {
      if (e.name === 'hi' || e.name === 'lo' || e.name === 'abs' || e.name === 'sgn') {
        const v = foldConst(e.args[0]);
        if (v === undefined) return undefined;
        if (e.name === 'hi') return ((v & 0xffff) >> 8);
        if (e.name === 'lo') return v & 0xff;
        if (e.name === 'abs') return w(Math.abs(v));
        return Math.sign(v);
      }
      if (e.name === 'min' || e.name === 'max') {
        const a = foldConst(e.args[0]), b = foldConst(e.args[1]);
        if (a === undefined || b === undefined) return undefined;
        return e.name === 'min' ? Math.min(a, b) : Math.max(a, b);
      }
      return undefined;
    }
  }
  return undefined;
}
