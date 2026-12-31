// EMUL8R BASIC editor: a pane beside the C64 screen. Type a program,
// Ctrl+Enter (or F5) compiles it to machine code and runs it. Mistakes are
// checked while typing and shown in plain English under the code.

import type { App } from '../app';
import { compile } from '../../core/ubasic/codegen';
import { badScriptName, compileProject, readProject, writeProject, PROJECT_EXT, type Project, type ProjectResult } from '../../core/ubasic/project';
import { BUILTINS, COLOURS, COMMAND_WORDS, LATER_FUNCS, LATER_WORDS, NAMED, RESERVED, UBError } from '../../core/ubasic/parser';
import { KERNAL_NAMES, RUNTIME_NOTES } from '../../core/ubasic/runtime';
import { disassemble } from '../../core/disasm';
import { btn, dropdown, h, menuItem, toast } from './dom';
import { UBAssist } from './ubAssist';
import { openReference } from './ubReference';
import { linesApart, sameVersion, UBHistory, type Version } from './ubHistory';
import { compileReport } from '../../core/ubasic/report';
import { editCharset, editSpriteFrame, readCharset, type CharsetFile } from './ubPixels';
import { devMachineProject } from '../../core/ubasic/devmachine';
import ex01 from '../../../examples/emul8r-basic/01-hello.ub';
import ex02 from '../../../examples/emul8r-basic/02-colours.ub';
import ex03 from '../../../examples/emul8r-basic/03-numbers.ub';
import ex04 from '../../../examples/emul8r-basic/04-decisions.ub';
import ex05 from '../../../examples/emul8r-basic/05-loops.ub';
import ex06 from '../../../examples/emul8r-basic/06-functions.ub';
import ex07 from '../../../examples/emul8r-basic/07-arrays.ub';
import ex08 from '../../../examples/emul8r-basic/08-random.ub';
import ex09 from '../../../examples/emul8r-basic/09-timing-and-keys.ub';
import ex10 from '../../../examples/emul8r-basic/10-jumps.ub';
import ex11 from '../../../examples/emul8r-basic/11-memory.ub';
import ex12 from '../../../examples/emul8r-basic/12-code-at.ub';
import ex13 from '../../../examples/emul8r-basic/13-sprites.ub';
import ex14 from '../../../examples/emul8r-basic/14-joystick.ub';
import ex15 from '../../../examples/emul8r-basic/15-sprite-motion.ub';
import ex16 from '../../../examples/emul8r-basic/16-collisions.ub';
import ex17 from '../../../examples/emul8r-basic/17-keys.ub';
import ex18 from '../../../examples/emul8r-basic/18-sound.ub';
import ex19 from '../../../examples/emul8r-basic/19-music.ub';
import ex20 from '../../../examples/emul8r-basic/20-game-catch.ub';
import diceExample from '../../../examples/emul8r-basic/dice.ub';
import ex21 from '../../../examples/emul8r-basic/21-project-catch.ubp';
import ex22 from '../../../examples/emul8r-basic/22-screen.ub';
import ex23 from '../../../examples/emul8r-basic/23-bitmap.ub';
import ex24 from '../../../examples/emul8r-basic/24-raster-scrolling.ub';
import ex25 from '../../../examples/emul8r-basic/25-text-guess-the-word.ub';
import ex26 from '../../../examples/emul8r-basic/26-include-maze.ub';
import ex27 from '../../../examples/emul8r-basic/27-raster-procedures.ub';
import ex28 from '../../../examples/emul8r-basic/28-mouse-paint.ub';
import ex29 from '../../../examples/emul8r-basic/29-disk-high-scores.ub';
import ex30 from '../../../examples/emul8r-basic/30-ultimate-64.ub';
import ex31 from '../../../examples/emul8r-basic/31-debugging.ub';
import ex32 from '../../../examples/emul8r-basic/32-samples.ub';
import ex33 from '../../../examples/emul8r-basic/33-ultimate-commands.ub';
import ex34 from '../../../examples/emul8r-basic/34-two-sids.ub';
import ex35 from '../../../examples/emul8r-basic/35-screen-shift.ub';
import ex36 from '../../../examples/emul8r-basic/36-curves.ub';
import ex37 from '../../../examples/emul8r-basic/37-cards.ub';
import ex38 from '../../../examples/emul8r-basic/38-asm.ub';
import ex39 from '../../../examples/emul8r-basic/39-demo.ub';
import ex40 from '../../../examples/emul8r-basic/40-game-shooter.ub';
import ex41 from '../../../examples/emul8r-basic/41-plasma.ub';
import ex42 from '../../../examples/emul8r-basic/42-sorting.ub';
import ex43 from '../../../examples/emul8r-basic/43-ultimate-lights.ub';
import ex44 from '../../../examples/emul8r-basic/44-assembler-file.ub';
import ex45 from '../../../examples/emul8r-basic/45-structures.ub';
import ex46 from '../../../examples/emul8r-basic/46-high-scores.ub';
import { PaletteEditor } from './paletteEditor';
import { detectAsset, freeAssetName, freeFrames, guessWidth, includeLine, includeSpot, isFullPath, listAssets, missingFile, pathInside, whyNot, type Asset, type AssetKind } from '../../core/ubasic/assets';
import { readSpriteFile } from '../../core/sprites';
import { ARCHIVE_EXTENSIONS } from '../../core/archive';
import { neededFiles, pathFrom } from '../../core/ubasic/asmfile';
import { AsmView } from './ubAsmView';
import { cleanTodo, copyTodo, emptyTodo, isEmptyTodo, joinTodo, splitTodo } from '../../core/ubasic/todo';
import { UBTodo } from './ubTodo';
import { badFileName, badKickOption, BUILD_DIR, CONFIG, countCode, kickComments, decodeText, encodeText, guessMain, isAsm, isBasic, isConfigPath, kickCommand, kickMessages, kickWrote, lineAddresses, looksText, newConfig, prgName, readConfig, readDbg, shiftLines, sourceAt, startAddress, writeConfig, type DebugInfo } from '../../core/devproject';
import { templateFiles } from '../../core/devtemplates';
import { C64 } from '../../core/c64';
import { askMain, askTemplate, drawTabs, drawTree, ProjectFolder, projectSettings, RUNS, setupKick } from './ubFolder';
import { commentAfter, highlightKick, plainLine } from './asmHighlight';
import { askAdd, choose, kindLabel, thumbEl, type AddMode, type PickedFile } from './ubAssets';
import boomWav from '../../../examples/emul8r-basic/boom.wav';
import laserWav from '../../../examples/emul8r-basic/laser.wav';
import humWav from '../../../examples/emul8r-basic/hum.wav';
import mazeBin from '../../../examples/emul8r-basic/maze.bin';
import coloursBin from '../../../examples/emul8r-basic/colours.bin';
import rocketBin from '../../../examples/emul8r-basic/rocket.bin';
import waveAsm from '../../../examples/emul8r-basic/44-wave.asm';

/** files the bundled examples include (found by name while the program isn't saved) */
const EXAMPLE_FILES: Record<string, Uint8Array> = { 'rocket.bin': rocketBin, 'maze.bin': mazeBin, 'colours.bin': coloursBin, 'boom.wav': boomWav, 'laser.wav': laserWav, 'hum.wav': humWav, '44-wave.asm': waveAsm };

const CODE_TITLE = 'EMUL8R Code: write a program in EMUL8R BASIC (plain English), assembler or both, and run it (Ctrl+E)';
const UB_FILTERS = [{ name: 'EMUL8R BASIC program or project', extensions: ['ub', PROJECT_EXT, 'txt', 'json', 'asm', 's', 'a'] }];
const PROGRAM_FILTERS = [{ name: 'EMUL8R BASIC program', extensions: ['ub'] }];
const PROJECT_FILTERS = [{ name: 'EMUL8R BASIC project', extensions: [PROJECT_EXT] }];
const PRG_FILTERS = [{ name: 'C64 program', extensions: ['prg'] }];
const ASSET_FILTERS = [{ name: 'Sprites, characters, pictures, maps, music, samples, assembler, data', extensions: ['asm', 's', 'a', 'inc', 'spd', 'spr', '64c', 'chr', 'koa', 'kla', 'art', 'map', 'sid', 'wav', 'bin', 'raw', 'dat', 'prg'] }, { name: 'All files', extensions: ['*'] }];
/** dropped on the editor these still go to the C64, as they do everywhere else */
const FOR_THE_C64 = ['d64', 'g64', 'tap', 't64', 'crt', 'reu', 'c64s', 'p00', ...ARCHIVE_EXTENSIONS];
const notThere = (e: unknown) => /ENOENT|os error [23]\b|no such file/i.test(String(e));
const CHARSET_FILTERS = [{ name: 'Character set', extensions: ['64c', 'bin', 'chr'] }];

/** What the line the cursor is on can be edited with: a sprite frame's rows, or an included character set. */
type DrawTarget =
  | { kind: 'sprite'; frame: string; /** rows sit on lines first..end-1 (0-based) */ first: number; end: number; rows: string[]; indent: string }
  | { kind: 'charset'; path: string; line: number };

/** Find a sprite define block around line `at`, or an include charset on it. */
export function drawTargetAt(lines: string[], at: number): DrawTarget | null {
  const inc = /^\s*include\s+(?:charset|font)\s+"([^"]+)"/i.exec(lines[at] ?? '');
  if (inc) return { kind: 'charset', path: inc[1], line: at };
  const isEnd = (l: string) => /^\s*end\s+define\b/i.test(l);
  for (let i = at; i >= 0; i--) {
    const l = lines[i];
    if (i < at && isEnd(l)) return null;
    const m = /^\s*sprite\s+define\s+([^\s/']+)/i.exec(l);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && !isEnd(lines[end]) && !/^\s*sprite\s+define\b/i.test(lines[end])) end++;
    if (end >= lines.length || !isEnd(lines[end]) || at > end) return null;
    const body = lines.slice(i + 1, end);
    const rows = body.filter((r) => r.trim());
    if (rows.some((r) => /^\s*('|\/\/|;)/.test(r))) return null;
    return { kind: 'sprite', frame: m[1], first: i + 1, end, rows: rows.map((r) => r.trim()), indent: /^\s*/.exec(rows[0] ?? '')?.[0] || '  ' };
  }
  return null;
}

const STARTER = `' Welcome to EMUL8R BASIC!
' Press Ctrl+Enter (or F5) to run. Esc goes back to the C64.

border C_LIGHT_BLUE
background C_BLUE
ink C_WHITE
cls
print "HELLO FROM EMUL8R BASIC"
for i = 1 to 5
  print "LINE "; i
next
`;

/** Upgrade the pre-rename Ultimate BASIC starter saved in settings.json from earlier builds. */
function migrateOldStarter(text: string): string {
  if (!text.startsWith("' Welcome to Ultimate BASIC!")) return text;
  return text
    .replace("' Welcome to Ultimate BASIC!", "' Welcome to EMUL8R BASIC!")
    .replace('print "HELLO FROM ULTIMATE BASIC"', 'print "HELLO FROM EMUL8R BASIC"');
}

/** the first script of a new project */
const PROJECT_STARTER = `' This is the start script: it runs when you press Ctrl+Enter.
' Add scripts with the + above the list. Put procedures and functions
' in them: every script can use what the others make.

cls
hello
`;

const SECOND_SCRIPT = `' Procedures and functions here can be used from every script.

procedure hello()
  print "HELLO FROM ANOTHER SCRIPT"
end procedure
`;

const EXAMPLES: { name: string; text: string; project?: boolean }[] = [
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
  { name: '21 Project: the game in scripts', text: ex21, project: true },
  { name: '22 Text screen: char, fill, timer, copy', text: ex22 },
  { name: '23 Bitmap graphics: plot, line, box, circle', text: ex23 },
  { name: '24 Raster bars and smooth scrolling', text: ex24 },
  { name: '25 Text: guess the word (input, mid$, instr)', text: ex25 },
  { name: '26 Included files: a maze from a map file', text: ex26 },
  { name: '27 Raster procedures: bars by themselves (on raster)', text: ex27 },
  { name: '28 Mouse and paddles: paint with a 1351', text: ex28 },
  { name: '29 Disk: high scores kept on disk', text: ex29 },
  { name: '30 Ultimate 64: turbo speed and the REU', text: ex30 },
  { name: '31 Debugging: debug print, watch, breakpoint', text: ex31 },
  { name: '32 Samples: the Ultimate’s sample player', text: ex32 },
  { name: '33 Ultimate commands: the clock, the palette', text: ex33 },
  { name: '34 Two SIDs: six voices', text: ex34 },
  { name: '35 Screen at and shift screen', text: ex35 },
  { name: '36 Curves: sin, cos, filled circle, draw text', text: ex36 },
  { name: '37 Cards: data, shuffle, print centre', text: ex37 },
  { name: '38 Machine code and byref', text: ex38 },
  { name: '39 A little demo', text: ex39 },
  { name: '40 Game: Star patrol', text: ex40 },
  { name: '41 Plasma: BASIC and machine code', text: ex41 },
  { name: '42 Sorting', text: ex42 },
  { name: '43 Ultimate lights, settings, your own palette', text: ex43 },
  { name: '44 Assembler files: a wave of colours', text: ex44 },
  { name: '45 Structures: a flock of birds', text: ex45 },
  { name: '46 High scores: sort a table', text: ex46 },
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
const KEYWORDS = new Set([...RESERVED, 'as', 'option', 'explicit', 'command', 'setting', 'lights', 'at', 'times', 'frame', 'frames', 'key', 'seconds', 'second', 'seed', 'stop', 'byref', 'recursive', 'include', 'asm', 'endif', 'wend', 'elseif',
  'speed', 'define', 'sprites', 'sid2', 'shift', 'music', 'fire', 'edge', 'hit', 'hits', 'moving', 'on', 'off', 'wave', 'envelope', 'pulse', 'note', 'frequency', 'cutoff', 'resonance', 'type',
  'colour1', 'colour2', 'shape', 'multicolour', 'wide', 'tall', 'behind', 'up', 'down', 'left', 'right', 'code',
  'beep', 'zap', 'explosion', 'pickup', 'jump', ...COMMAND_WORDS, ...LATER_WORDS, 'text', 'size', 'by', 'from', 'centre', 'center', 'clear', 'memory', 'length', 'with', 'upper', 'lower', 'raster', 'timer']);

/** A line without its texts and comment, in small letters. */
const bare = (line: string): string => line.replace(/"[^"]*"?/g, '""').replace(/('|\/\/).*$/, '').trim().toLowerCase();

/** a line that finishes a block, or starts its next part */
const CLOSES = /^(end\s+[a-z]+|endif|wend|next|until)\b/;
const MIDDLE = /^(else|elseif|case)\b/;

/** The indent a closing line (next, end if, else...) should have: that of the line that opened its block. */
function closingIndent(above: string[], line: string): string | null {
  const code = bare(line);
  if (!CLOSES.test(code) && !MIDDLE.test(code)) return null;
  let depth = 0;
  for (let i = above.length - 1; i >= 0; i--) {
    const c = bare(above[i]);
    if (CLOSES.test(c)) depth++;
    else if (opensBlock(above[i]) && !MIDDLE.test(c)) {
      if (depth-- > 0) continue;
      const indent = /^\s*/.exec(above[i])![0];
      return /^(case\b|else$)/.test(code) && /^select\b/.test(c) ? indent + '  ' : indent;
    }
  }
  return null;
}

/** Does this line open a block (so the next line is indented one step further)? One-line forms with ":" don't. */
function opensBlock(line: string): boolean {
  const code = bare(line);
  if (code.includes(':')) return false;
  if (/^sprite\s+define\b/.test(code) || /^type\s+[a-z_][a-z0-9_]*$/.test(code)) return true;
  if (/^if\b/.test(code)) return /\bthen$/.test(code) || !/\bthen\b/.test(code);
  return /^(else|elseif|for|while|forever|function|procedure|select|case|repeat|asm)\b/.test(code);
}

/** inFile: it's in an included assembler file (script and line are the include line's) */
interface Problem { script: number; line: number; col: number; msg: string; kind: 'err' | 'warn'; inFile?: { file: string; line: number; col: number; msg: string }; /** an assembler's message: nothing in the scripts to point at */ built?: boolean }

// "//" comments: KickAssembler doesn't take ; ones, and this file can become a KickAssembler project's
const NEW_ASM = `// Assembler code for an EMUL8R BASIC program.
// Its labels are commands in the program: my_code 5 puts 5 in A and comes here.

my_code:
    sta $d020       // the border colour
    rts
`;

/** A compiled program in a few words, for the Claude link. */
function summary(r: ProjectResult) {
  const h4 = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');
  return {
    prg_bytes: r.prg.length, code: `${h4(r.start)}-${h4(r.codeEnd - 1)}`, variables_end: h4(r.end), basic_rom_off: r.basicOff,
    ...(r.sid2 ? { sid2: h4(r.sid2) } : {}),
    ...(r.sprites ? { sprites: `${h4(r.sprites.from)}-${h4(r.sprites.to - 1)}` } : {}),
    ...(r.blobs?.length ? { included_at: r.blobs.map((b) => `${b.what} ${h4(b.from)}-${h4(b.to - 1)}`) } : {}),
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Colour one line of source as HTML. `errCol` (1-based) marks the word with the mistake. */
function highlightLine(line: string, errCol?: number, asm = false): string {
  let out = '';
  let i = 0;
  const mark = (start: number, end: number, cls: string, extra = '') => {
    let text = esc(line.slice(start, end));
    if (errCol !== undefined && errCol - 1 >= start && errCol - 1 < end) text = `<span class="errtok">${text}</span>`;
    return cls ? `<span class="${cls}"${extra}>${text}</span>` : text;
  };
  while (i < line.length) {
    const c = line[i];
    if (asm) {
      // machine code: ; comments, 'A' characters, instructions as commands
      if (c === ';') { out += mark(i, line.length, 'com'); break; }
      if (c === "'" && line[i + 2] === "'") { out += mark(i, i + 3, 'str'); i += 3; continue; }
      const op = /^[a-z]{3}(?![a-z0-9_:])/i.exec(line.slice(i));
      if (op && /(^|:)\s*$/.test(line.slice(0, i))) { out += mark(i, i + 3, 'kw'); i += 3; continue; }
    }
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
      } else out += mark(i, j, BUILTINS[w] || LATER_FUNCS[w] ? 'fn' : KEYWORDS.has(w) ? 'kw' : NAMED[w] !== undefined ? 'named' : '');
      i = j; continue;
    }
    out += mark(i, i + 1, '');
    i++;
  }
  // the mistake is at the end of the line (e.g. something missing): mark a space there
  if (errCol !== undefined && errCol - 1 >= line.length) out += '<span class="errtok"> </span>';
  return out;
}

/** a panel under the code shrunk to its title and about three lines, in px */
const PANEL_SMALL = 78;
/** a window lower than this starts with the machine code shrunk, in px */
const SHORT_WINDOW = 800;

export class UBEditor {
  private pane: HTMLElement;
  private code: HTMLElement;
  /** one textarea per script, so each keeps its own undo history */
  private tas: HTMLTextAreaElement[] = [];
  private proj: Project = { name: 'program', start: 0, scripts: [] };
  /** a project (.ubp, a list of scripts) rather than one program (.ub) */
  private isProject = false;
  private cur = 0;
  private pre: HTMLPreElement;
  private gutter: HTMLElement;
  private listEl: HTMLElement;
  /** the column on the left: scripts and files, and the to-do list */
  private sideEl: HTMLElement;
  private todo: UBTodo;
  private todoBtn: HTMLButtonElement;
  private problemsEl: HTMLElement;
  private drawBtn: HTMLButtonElement;
  private fileEl: HTMLElement;
  private problems: Problem[] = [];
  private checkTimer = 0;
  private lastGood: ProjectResult | null = null;
  /** included files read so far, by the path written in the program; paths already tried */
  private files = new Map<string, Uint8Array>();
  private tried = new Set<string>();
  /** what to say about the ones that weren't found */
  private missing = new Map<string, string>();
  /** assembler files changed here and not saved yet, by the path written in the program */
  private drafts = new Map<string, string>();
  private asm: AsmView;
  /** the project folder being edited (its files on disk are the project), or null: one program, or a project in one file */
  private folder: ProjectFolder | null = null;
  private tabsEl: HTMLElement;
  /** the folder project from last time is being read: nothing is kept in the settings until it's there */
  private opening = false;
  private building = false;
  /** the running program's source lines, when an assembler built it, and what the last build said */
  private dbg: DebugInfo | null = null;
  private stop: { file: string; line: number } | null = null;
  private built = '';
  private mcEl: HTMLElement;
  /** debug print output (shown when there is some) */
  private dbgEl!: HTMLElement;
  private mcGrip!: HTMLElement;
  private dbgGrip!: HTMLElement;
  private dbgLines: string[] = [];
  private dbgPaint = 0;
  /** what the last run set in the debugger: its breakpoints (by id) and where each breakpoint line is */
  private dbgIds: number[] = [];
  private bpAt = new Map<number, { line: number; script?: number; file?: string }>();
  private memEl: HTMLElement;
  private mcBtn: HTMLButtonElement;
  private findEl!: HTMLElement;
  private findIn!: HTMLInputElement;
  private replaceIn!: HTMLInputElement;
  private findCount!: HTMLElement;
  private assist: UBAssist;
  readonly button: HTMLButtonElement;
  private titleEl: HTMLElement;
  private fullBtn: HTMLButtonElement;

  constructor(private app: App) {
    this.pane = document.getElementById('ub-pane')!;
    const s = app.settings.ub;
    this.button = btn('EMUL8R Code', { icon: 'code', title: CODE_TITLE, onClick: () => this.toggle() });
    this.titleEl = h('span', { class: 'ub-title', title: CODE_TITLE }, 'EMUL8R Code');
    for (const el of [this.button, this.titleEl]) el.addEventListener('mouseenter', () => void this.countLines());
    this.fullBtn = btn('Full size', { icon: 'full', cls: 'small ub-full', onClick: () => { this.setFull(!this.isFull); this.edit.focus(); } });

    this.pre = h('pre', { 'aria-hidden': 'true' });
    this.gutter = h('div', { class: 'ub-gutter', 'aria-hidden': 'true' });
    this.listEl = h('div', { class: 'ub-scripts' });
    this.todo = new UBTodo((t) => { this.proj.todo = t; this.store(); this.paint(); this.todoCount(); if (this.folder) this.configSoon(); },
      () => (this.isProject ? this.proj.name.replace(/[^a-z0-9 _-]/gi, '').trim() || 'project' : this.baseName()), () => { this.showTodo(false); this.ta.focus(); });
    this.todoBtn = btn('To do', { cls: 'small', title: 'The to-do list for this program: tasks, subtasks and groups, saved with it', onClick: () => { this.showTodo(!s.todoOpen); if (s.todoOpen) this.todo.focus(); } });
    this.sideEl = h('div', { class: 'ub-side' }, this.listEl, this.todo.el);
    this.asm = new AsmView({
      highlight: (path, l, inside, col) => (this.folder?.assembled && isAsm(path) ? highlightKick(l, inside, col) : isAsm(path) || !this.folder ? highlightLine(l, col, true) : plainLine(l)),
      commentAfter: (path, l, inside) => !!this.folder?.assembled && isAsm(path) && commentAfter(l, inside),
      changed: (path, text, before) => this.asmChanged(path, text, before),
      save: () => void (this.folder ? this.saveFolder() : this.saveDrafts(true)),
      close: () => { this.closeAsm(); this.ta.focus(); },
      key: (e) => this.asmKey(e),
      breaks: (path) => (this.folder?.assembled && isAsm(path) ? this.folder.breaks.get(path) ?? [] : null),
      toggleBreak: (path, line) => this.toggleBreak(path, line),
      drawn: () => { if (this.findEl && !this.findEl.hidden) this.markFound(this.found()); },
      where: (path, line) => {
        if (this.dbg) { const at = lineAddresses(this.dbg, path, line); return at?.line === line ? ` · code at ${hex4(at.addrs[0])}` : ''; } const m = this.lastGood?.asmMap?.find((x) => x.file === path && x.line === line); return m ? ` · code at ${hex4(m.addr)}` : ''; },
    });
    this.tabsEl = h('div', { class: 'ub-tabs', hidden: true, role: 'tablist' });
    this.tabsEl.addEventListener('wheel', (e) => { this.tabsEl.scrollLeft += e.deltaY || e.deltaX; }, { passive: true });
    this.drafts = new Map(s.asmDrafts.filter((d) => typeof d?.path === 'string' && typeof d.text === 'string').map((d) => [d.path, d.text]));
    this.problemsEl = h('div', { class: 'ub-problems' });
    this.fileEl = h('span', { class: 'ub-file' });
    this.mcEl = h('div', { class: 'ub-mc' });
    this.memEl = h('div', { class: 'ub-mem' });
    this.dbgEl = h('div', { class: 'ub-dbg', hidden: true });
    this.mcBtn = btn('Machine code', { cls: 'small', title: 'Show the 6502 machine code made from the line the cursor is on', onClick: () => this.setMc(!this.app.settings.ub.mc) });
    this.drawBtn = btn('Draw', { icon: 'sprite', cls: 'small', title: '', onClick: () => void this.draw() });
    this.drawBtn.hidden = true;
    this.code = h('div', { class: 'ub-code' }, this.pre);
    this.assist = new UBAssist(() => this.ta, this.code, () => this.changed(), (name) => this.reference(name),
      () => (this.isProject || this.folder ? this.proj.scripts.map((x, i) => (i === this.cur ? this.ta.value : x.text)).join('\n') : this.ta.value));

    // dropdown() wraps the button: put the wrapper in the bar, not the bare button
    const examples = () => EXAMPLES.map((ex) => menuItem(ex.name, () => void this.openExample(ex)));
    const examplesMenu = dropdown(btn('Examples', { cls: 'small', title: 'Open an example program' }), examples);
    // in a narrow pane this takes the place of Examples, Machine code and To do
    const moreMenu = dropdown(btn('More', { icon: 'menu', cls: 'small', title: 'Examples, the machine code panel and the to-do list' }), () => [
      this.mcBtn.hidden ? null : menuItem(`${s.mc ? '\u2611' : '\u2610'} Machine code panel`, () => this.setMc(!s.mc)),
      menuItem(`${s.todoOpen ? '\u2611' : '\u2610'} ${this.todoBtn.textContent}`, () => { this.showTodo(!s.todoOpen); if (s.todoOpen) this.todo.focus(); }),
      h('hr'), h('div', { class: 'menu-title' }, 'Examples'), ...examples(),
    ], false, 'scroll');
    examplesMenu.classList.add('ub-wide');
    moreMenu.classList.add('ub-narrow');
    this.mcBtn.classList.add('ub-wide');
    this.todoBtn.classList.add('ub-wide');
    const newMenu = dropdown(btn('New', { cls: 'small', title: 'Start a new program or project, or add a script' }), () => [
      menuItem('New project… (a folder of files)', () => void this.newProject()),
      menuItem('New program (one file)', () => void this.replace({ name: 'program', start: 0, scripts: [{ name: 'main', text: STARTER }] }, false, '', 'a new program')),
      menuItem('New project in one file (.ubp)', () => void this.replace({ name: 'my project', start: 0, scripts: [{ name: 'main', text: PROJECT_STARTER }, { name: 'more', text: SECOND_SCRIPT }] }, true, '', 'a new project')),
      h('hr'),
      this.folder ? menuItem('New script (.ub)…', () => void this.newFile('', 'ub')) : menuItem(this.isProject ? 'Add a script' : 'Add a script (makes this a project)', () => this.addScript()),
      this.folder ? menuItem('New assembler file…', () => void this.newFile('', 'asm')) : null,
      this.folder ? menuItem('New folder…', () => void this.newDir('')) : null,
      h('hr'),
      menuItem('Add a file… (sprites, picture, map, music…)', () => void this.pickAsset()),
      this.folder ? null : menuItem('New assembler file…', () => void this.newAsm()),
      this.folder?.assembled ? null : menuItem('New character set…', () => void this.newCharset()),
      menuItem('New palette…', () => PaletteEditor.open(this.app, 6)),
    ]);
    const openMenu = dropdown(btn('Open', { icon: 'open', cls: 'small', title: 'Open a program (.ub) or a project (.ubp); Ctrl+O while typing' }), () => {
      // a project folder by its own name, with where it is; a file by the file's
      const recent = this.app.settings.ub.recent.map((p) => {
        const parts = p.split(/[\\/]/), isDir = isConfigPath(p), name = isDir ? parts[parts.length - 2] ?? p : parts[parts.length - 1];
        const it = menuItem(name, () => void this.openPath(p));
        it.title = isDir ? p.slice(0, -CONFIG.length - 1) : p;
        it.replaceChildren(h('span', { class: 'ub-recent' }, h('b', {}, name), h('small', {}, (isDir ? parts.slice(0, -2) : parts.slice(0, -1)).join('/'))));
        return it;
      });
      return [menuItem('Open…', () => void this.open(), 'Ctrl+O'), menuItem('Open a project folder…', () => void this.openDir()),
        this.folder ? menuItem('Close the project', () => void this.replace({ name: 'program', start: 0, scripts: [{ name: 'main', text: STARTER }] }, false, '', 'a new program')) : null, ...(recent.length ? [h('hr'), h('div', { class: 'menu-title' }, 'Recent'), ...recent] : [])];
    });
    const saveMenu = dropdown(btn('Save', { icon: 'save', cls: 'small', title: 'Save (Ctrl+S while typing; Ctrl+Shift+S saves as)' }), () => [
      menuItem(this.folder ? 'Save everything' : 'Save', () => void this.save(false), 'Ctrl+S'),
      this.folder ? null : menuItem('Save as…', () => void this.save(true), 'Ctrl+Shift+S'),
      this.folder ? null : menuItem(this.isProject ? 'Convert to a project folder…' : 'Make a project folder of it…', () => void this.convert()),
      menuItem('Build .prg… (runs on any C64)', () => void this.buildPrg()),
      this.folder?.assembled ? null : menuItem('Compile report…', () => void this.report()),
      this.folder?.assembled ? null : menuItem('Export for C64 Dev Machine…', () => void this.exportDevMachine()),
      this.folder ? h('hr') : null,
      this.folder ? menuItem('Project settings…', () => void this.settingsOfProject()) : null,
      this.folder ? menuItem('Show the project folder', () => void this.reveal('')) : null,
    ]);
    const backMenu = dropdown(btn('Go back', { icon: 'back', cls: 'small ub-back-btn', title: 'Go back to the program as it was one of the last times it compiled' }), () => this.versions(), false, 'scroll');
    const resize = h('div', { class: 'ub-resize', title: 'Drag to resize' });

    this.pane.append(
      h('div', { class: 'ub-bar' },
        this.titleEl,
        btn('Run', { icon: 'play', cls: 'small primary', title: 'Compile and run (Ctrl+Enter or F5)', onClick: () => void this.run() }),
        btn('Run on Ultimate', { icon: 'ultimate', cls: 'small ub-ult-btn', title: 'Compile and run on a real C64 Ultimate on your network (Ctrl+Shift+Enter). Its address is in Settings > Ultimate', onClick: () => void this.sendToUltimate() }),
        backMenu, newMenu, openMenu, saveMenu, examplesMenu, moreMenu,
        btn('Reference', { icon: 'help', cls: 'small ub-ref-btn', title: 'Every command, with examples (F1 on a word opens its page)', onClick: () => this.reference() }),
        this.mcBtn,
        this.todoBtn,
        this.drawBtn,
        this.fileEl,
        h('span', { class: 'tb-spacer' }),
        this.fullBtn,
        btn('', { icon: 'close', cls: 'icon small', title: 'Close the editor (Ctrl+E)', onClick: () => this.toggle(false) })),
      this.tabsEl,
      this.findBar(),
      h('div', { class: 'ub-body' }, this.sideEl, this.gutter, this.code, this.asm.el, h('div', { class: 'ub-none' }, 'Choose a file from the list to open it.')),
      this.assist.hint,
      this.mcGrip = this.panelGrip(this.mcEl, 'mc'),
      this.mcEl,
      this.dbgGrip = this.panelGrip(this.dbgEl, 'dbg'),
      this.dbgEl,
      this.memEl,
      this.problemsEl,
      resize);

    // what was being edited last time (before projects there was just s.text)
    const folderAt = isConfigPath(s.path) ? s.path : '';
    this.opening = !!folderAt;
    const rawScripts = s.scripts.length && !folderAt ? s.scripts : [{ name: 'main', text: s.text || STARTER }];
    const scripts = !s.path && !s.project && !s.saved && rawScripts.length === 1 && rawScripts[0].name === 'main'
      ? [{ name: 'main', text: migrateOldStarter(rawScripts[0].text) }]
      : rawScripts;
    this.isProject = !!s.project && !folderAt;
    this.proj = { name: s.project || 'program', start: Math.min(s.start, scripts.length - 1), scripts: scripts.map((x) => ({ ...x })), todo: cleanTodo(s.todo.items, s.todo.groups) };
    this.showList();
    this.cur = Math.min(s.cur, scripts.length - 1);
    this.buildTextareas();
    this.pane.style.width = `${s.width}px`;
    this.setMc(s.mc);
    this.setFull(false);
    // the buttons on one row: a narrow pane gets the shorter set, and a very narrow one that set on two rows
    const bar = this.pane.querySelector<HTMLElement>('.ub-bar')!;
    new ResizeObserver(() => {
      bar.classList.remove('tight', 'rows');
      const shown = ([...bar.children] as HTMLElement[]).filter((e) => e.offsetWidth);
      if (shown.length && shown[shown.length - 1].offsetTop > shown[0].offsetTop + 12) bar.classList.add('tight');
      if (bar.scrollWidth > bar.clientWidth) bar.classList.add('rows');
    }).observe(bar);
    window.addEventListener('resize', () => this.sizePanel('mc'));
    // the keyboard goes to the C64 (Run, Esc, a program opened): it has to be in view
    document.getElementById('screen-wrap')!.addEventListener('focus', () => this.setFull(false));
    resize.addEventListener('mousedown', (e) => this.startResize(e));
    this.check();
    this.openHistory();
    this.setOpen(s.open, false);
    if (folderAt) void this.reopen(folderAt);
    window.addEventListener('focus', () => { if (this.folder) void this.syncFolder(); else void this.lookAgain(); });
  }

  get isOpen(): boolean { return !this.pane.hidden; }

  toggle(on = !this.isOpen): void { this.setOpen(on, true); }

  get isFull(): boolean { return this.pane.classList.contains('full'); }

  /** The editor over the whole window, or beside the C64 screen. */
  setFull(on: boolean): void {
    this.pane.classList.toggle('full', on);
    this.fullBtn.classList.toggle('on', on);
    this.fullBtn.lastChild!.textContent = on ? 'Show the C64' : 'Full size';
    this.fullBtn.title = on ? 'Show the C64 screen beside the code again (Ctrl+Shift+E)' : 'Use the whole window for the code (Ctrl+Shift+E). Run shows the C64 screen again';
  }

  /** Ctrl+Shift+E, from anywhere: opens the editor when it's closed. */
  toggleFull(): void {
    const on = !this.isOpen || !this.isFull;
    if (!this.isOpen) this.setOpen(true, false);
    this.setFull(on);
    this.edit.focus();
  }

  /** The hover text of the name: how much of the program is BASIC and how much assembler. */
  private async countLines(): Promise<void> {
    const f = this.folder, n = { basic: 0, asm: 0 };
    this.flush();
    const add = (text: string, asm: boolean) => { const c = countCode(text, asm); n.basic += c.basic; n.asm += c.asm; };
    if (!f?.blank) for (const x of this.proj.scripts) add(x.text, false);
    const paths = f ? [...new Set([...f.files.map((x) => x.path), ...this.drafts.keys()])].filter((p) => isAsm(p) && !p.startsWith(`${BUILD_DIR}/`))
      : neededFiles(this.allText(), this.files).filter((x) => x.asm).map((x) => x.path);
    for (const p of paths) {
      const typed = this.drafts.get(p), d = typed === undefined ? (f ? undefined : this.files.get(p)) ?? await this.readInclude(p) : null;
      if (typed !== undefined) add(typed, true); else if (d && looksText(d)) add(decodeText(d), true);
    }
    if (this.folder !== f) return;
    const all = n.basic + n.asm, row = (what: string, k: number) => `${what}: ${k.toLocaleString('en')} ${k === 1 ? 'line' : 'lines'} (${Math.round(k * 100 / all)}%)`;
    const said = all ? `${row('EMUL8R BASIC', n.basic)}\n${row('Assembler', n.asm)}\nEmpty lines and comments aren't counted` : 'No code yet';
    this.titleEl.title = said;
    this.button.title = `${CODE_TITLE}\n\n${said}`;
  }

  private setOpen(on: boolean, focus: boolean): void {
    if (!on) this.setFull(false);
    this.pane.hidden = !on;
    this.button.classList.toggle('on', on);
    if (this.app.settings.ub.open !== on) { this.app.settings.ub.open = on; this.app.persist(); }
    if (on && focus) this.edit.focus();
    if (!on) document.getElementById('screen-wrap')?.focus();
  }

  // ------------------------------------------------------------ scripts
  private get ta(): HTMLTextAreaElement { return this.tas[this.cur]; }
  /** the box being typed in: a script's, or an assembler file's */
  private get edit(): HTMLTextAreaElement { return this.asm.isOpen ? this.asm.ta : this.ta; }

  private makeTextarea(text: string): HTMLTextAreaElement {
    const ta = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'Program' }) as HTMLTextAreaElement;
    ta.value = text;
    ta.hidden = true;
    ta.setSelectionRange(0, 0);
    ta.addEventListener('input', () => this.changed());
    ta.addEventListener('scroll', () => this.syncScroll());
    ta.addEventListener('keydown', (e) => this.onKey(e));
    for (const ev of ['keyup', 'click', 'focus', 'selectionchange']) ta.addEventListener(ev, () => { this.updateMc(); this.updateDraw(); });
    ta.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
    this.assist.attach(ta);
    this.code.append(ta);
    return ta;
  }

  /** New textareas for all the scripts (a different program or project). */
  private buildTextareas(): void {
    for (const t of this.tas) t.remove();
    this.tas = this.proj.scripts.map((sc) => this.makeTextarea(sc.text));
    this.show(this.cur, false);
  }

  /** Show script i. */
  private show(i: number, focus = true): void {
    this.closeAsm();
    this.cur = Math.max(0, Math.min(i, this.tas.length - 1));
    this.tas.forEach((t, k) => { t.hidden = k !== this.cur; });
    this.assist.switched();
    if (this.folder) this.setActive(this.folder.blank ? '' : this.proj.scripts[this.cur].name + '.ub');
    this.store();
    this.paint();
    this.drawList();
    this.updateMc();
    if (focus) this.ta.focus();
  }

  /** Keep what's being edited in the settings, so it's there next time. */
  private store(): void {
    const s = this.app.settings.ub, f = this.folder;
    if (this.opening) return;
    if (f) {
      // the files are on disk: only what isn't saved yet is kept here
      s.scripts = [];
      s.project = f.config.name;
      s.todo = this.proj.todo ?? emptyTodo();
      s.asmDrafts = this.dirtyFiles().filter((p) => p !== CONFIG).map((path) => ({ path, text: this.textOf(path) }));
      s.tabs = [...f.tabs]; s.tab = f.active;
      s.breaks = [...f.breaks].map(([path, lines]) => ({ path, lines: [...lines] }));
      this.app.persist();
      return;
    }
    s.tabs = []; s.tab = ''; s.breaks = [];
    s.scripts = this.proj.scripts.map((x) => ({ ...x }));
    s.start = this.proj.start;
    s.cur = this.cur;
    s.project = this.isProject ? this.proj.name : '';
    s.todo = this.proj.todo ?? emptyTodo();
    s.asmDrafts = [...this.drafts].map(([path, text]) => ({ path, text }));
    this.app.persist();
  }

  private drawList(): void {
    const el = this.listEl;
    if (this.folder) { this.drawFolder(el, this.folder); return; }
    this.sideEl.classList.remove('with-tree');
    this.pane.classList.remove('assembled');
    this.mcBtn.hidden = false;
    const assets = listAssets(this.proj.scripts.map((x) => x.text));
    el.hidden = !this.isProject && !assets.length;
    this.sideEl.classList.toggle('with-files', assets.length > 0);
    this.sizeSide();
    el.textContent = '';
    if (this.isProject) this.drawScripts(el);
    if (!el.hidden) this.drawAssets(el, assets);
  }

  // ------------------------------------------------------------ to-do list
  /** Show the program's own list in the panel. */
  private showList(): void {
    this.todo.set(this.proj.todo ??= emptyTodo());
    this.todoCount();
    this.showTodo(this.app.settings.ub.todoOpen);
  }

  private showTodo(on: boolean): void {
    const s = this.app.settings.ub;
    this.todo.el.hidden = !on;
    this.todoBtn.classList.toggle('on', on);
    if (s.todoOpen !== on) { s.todoOpen = on; this.app.persist(); }
    this.sizeSide();
  }

  /** How many tasks are left, on the button. */
  private todoCount(): void {
    const n = this.todo.open;
    this.todoBtn.lastChild!.textContent = n ? `To do (${n})` : 'To do';
  }

  private sizeSide(): void {
    this.sideEl.hidden = this.listEl.hidden && this.todo.el.hidden;
    this.sideEl.classList.toggle('with-todo', !this.todo.el.hidden);
  }

  private drawScripts(el: HTMLElement): void {
    const marks = new Map<number, string>();
    for (const p of this.problems) if (marks.get(p.script) !== 'err') marks.set(p.script, p.kind);
    el.append(h('div', { class: 'ub-scripts-head' },
      h('span', { title: this.proj.name }, 'Scripts'),
      btn('+', { cls: 'small icon', title: 'Add a script', onClick: () => this.addScript() })));
    const n = this.proj.scripts.length;
    const folders = this.folders();
    let lastFolder = '';
    this.proj.scripts.forEach((sc, i) => {
      const folder = sc.folder ?? '';
      if (folder !== lastFolder) {
        lastFolder = folder;
        if (folder) {
          const shut = this.shut.has(folder);
          const head = h('div', { class: 'ub-folder' + (shut ? ' shut' : ''), title: shut ? 'Show the scripts in this folder' : 'Hide the scripts in this folder',
            onClick: () => { if (shut) this.shut.delete(folder); else this.shut.add(folder); this.drawList(); } },
          h('span', { class: 'tw' }, shut ? '▸' : '▾'), h('span', { class: 'name' }, folder));
          this.dropTarget(head, i, folder);
          el.append(head);
        }
      }
      if (folder && this.shut.has(folder) && i !== this.cur) return;
      const menu = dropdown(btn('⋯', { cls: 'small icon ub-more', title: 'Rename, duplicate, move or delete' }), () => [
        menuItem('Rename', () => this.rename(i)),
        menuItem('Duplicate', () => this.duplicate(i)),
        i !== this.proj.start ? menuItem('Make it the start script', () => this.setStart(i)) : null,
        i > 0 ? menuItem('Move up', () => this.move(i, -1)) : null,
        i < n - 1 ? menuItem('Move down', () => this.move(i, 1)) : null,
        h('hr'),
        ...folders.filter((f) => f !== folder).map((f) => menuItem(`Move to folder ${f}`, () => this.toFolder(i, f))),
        menuItem('Move to a new folder…', () => void this.newFolder(i)),
        folder ? menuItem('Take it out of the folder', () => this.toFolder(i, '')) : null,
        n > 1 ? h('hr') : null,
        n > 1 ? menuItem('Delete…', () => void this.remove(i)) : null,
      ]);
      const mark = marks.get(i);
      const row = h('div', {
        class: 'ub-script' + (i === this.cur ? ' sel' : ''),
        title: i === this.proj.start ? `${sc.name}: the start script (it runs)` : sc.name,
        onClick: (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.dropdown, input')) this.show(i); },
        onDblclick: (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.dropdown')) this.rename(i); },
      },
      h('span', { class: 'star' }, i === this.proj.start ? '★' : ''),
      h('span', { class: 'name' }, sc.name),
      mark ? h('span', { class: 'mark ' + mark }, mark === 'err' ? '✖' : '⚠') : null,
      menu);
      row.draggable = true;
      row.addEventListener('dragstart', (e) => { this.dragging = i; e.dataTransfer?.setData('text/plain', sc.name); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; });
      row.addEventListener('dragend', () => { this.dragging = -1; this.listEl.querySelectorAll('.drop').forEach((x) => x.classList.remove('drop')); });
      this.dropTarget(row, i, folder);
      if (folder) row.classList.add('in-folder');
      el.append(row);
    });
  }

  // ------------------------------------------------------------ included files
  /** The files the program includes, under the scripts. */
  private drawAssets(el: HTMLElement, assets: Asset[]): void {
    el.append(h('div', { class: 'ub-scripts-head ub-assets-head' }, h('span', { title: 'Files the program includes. Drop files on the editor to add them' }, 'Files'),
      btn('+', { cls: 'small icon', title: 'Add a file: sprites, a character set, picture, map, music, sample or data', onClick: () => void this.pickAsset() })));
    if (!assets.length) el.append(h('div', { class: 'ub-assets-none' }, 'Drop sprites, pictures, maps or music here'));
    for (const a of assets) {
      const data = this.files.get(a.path), file = a.path.split(/[\\/]/).pop()!, linked = isFullPath(a.path);
      const missing = !data && this.tried.has(a.path), bad = data ? whyNot(a.kind, a.path, data) : null;
      const sprites = a.kind === 'sprites' && data && !bad ? readSpriteFile(a.path, data).sprites.length : 0;
      const from = Number(a.frame);
      const what = a.kind !== 'sprites' ? a.name : !sprites ? 'sprites' : sprites === 1 ? `frame ${a.frame}` : /^\d+$/.test(a.frame ?? '') ? `frames ${from}-${from + sprites - 1}` : `${sprites} from ${a.frame}`;
      const tip = [a.path, `${kindLabel(a.kind)}${data ? `, ${data.length.toLocaleString('en')} bytes` : ''}`, missing ? 'This file is missing' : bad ? `Can't be used: ${bad}` : '',
        linked ? 'Linked: it isn\'t in the program\'s folder' : '', a.kind === 'charset' ? 'Double-click to edit it' : a.kind === 'asm' ? 'Click to edit it' : '', this.drafts.has(a.path) ? 'Changes not saved yet (Run and Save save them)' : ''].filter(Boolean).join('\n');
      const menu = dropdown(btn('⋯', { cls: 'small icon ub-more', title: 'Go to its line, replace or remove' }), () => [
        menuItem('Go to its line', () => this.gotoAsset(a)),
        a.kind === 'charset' || a.kind === 'asm' ? menuItem('Edit…', () => this.editAsset(a)) : null,
        menuItem('Replace with another file…', () => void this.replaceAsset(a)),
        linked && data ? menuItem('Copy into the project', () => void this.unlinkAsset(a)) : null,
        h('hr'),
        menuItem('Remove from the program', () => this.removeAsset(a)),
      ]);
      const row = h('div', { class: 'ub-asset' + (this.asm.isOpen && this.asm.path === a.path ? ' sel' : ''), title: tip,
        onClick: (e: MouseEvent) => { if ((e.target as HTMLElement).closest('.dropdown')) return; if (a.kind === 'asm') this.editAsset(a); else this.gotoAsset(a); },
        onDblclick: (e: MouseEvent) => { if (a.kind === 'charset' && !(e.target as HTMLElement).closest('.dropdown')) this.editAsset(a); } },
      thumbEl(this.app, a.kind, a.path, data, a.width),
      h('span', { class: 'who' }, h('span', { class: 'name' + (this.drafts.has(a.path) ? ' dirty' : '') }, file), h('small', {}, linked ? '↗ ' : '', a.kind === 'asm' ? 'assembler' : what)),
      missing || bad ? h('span', { class: 'mark err' }, '✖') : null,
      menu);
      el.append(row);
      if (a.kind !== 'asm') continue;
      // the files it names itself
      for (const n of neededFiles(`include asm "${a.path}"`, this.files).slice(1)) {
        const gone = !this.files.has(n.path) && this.tried.has(n.path);
        el.append(h('div', { class: 'ub-asset under' + (this.asm.isOpen && this.asm.path === n.path ? ' sel' : ''), title: `${n.path}\nNamed in ${n.by}${gone ? '\nThis file is missing' : n.asm ? '\nClick to edit it' : ''}`,
          onClick: () => { if (n.asm) void this.openAsm(n.path); else void this.openAsm(n.by!); } },
        h('span', { class: 'who' }, h('span', { class: 'name' + (this.drafts.has(n.path) ? ' dirty' : '') }, n.path.split('/').pop()!)), gone ? h('span', { class: 'mark err' }, '✖') : null));
      }
    }
  }

  // ------------------------------------------------------------ assembler files
  /** Show an assembler file in the place of the program's text. */
  private async openAsm(path: string, at?: { line: number; col: number }, focus = true): Promise<void> {
    const f = this.folder, turn = ++this.openTurn;
    if (f) path = f.canon(path);
    const data = (f ? undefined : this.files.get(path)) ?? await this.readInclude(path);
    // something else was opened while this one was being read
    if (turn !== this.openTurn || f !== this.folder) return;
    if (!data) { toast(`Can't find ${path}`, true, 4000); return; }
    if (!looksText(data)) { toast(`${path} isn't a text file`, true, 4000); return; }
    this.files.set(path, data);
    const disk = decodeText(data);
    if (f && !this.drafts.has(path)) f.base.set(path, disk);
    this.pane.classList.add('asm-open');
    if (f) this.setActive(path);   // first: a hidden box can't take the keyboard
    this.asm.open(path, this.drafts.get(path) ?? disk, focus);
    this.asmMarks();
    this.drawList();
    if (at) this.asm.goTo(at.line, at.col, focus);
    this.asm.stoppedAt(this.stop?.file === path ? this.stop.line : 0);
    this.store();
  }
  private openTurn = 0;

  private closeAsm(): void {
    this.openTurn++;
    if (!this.asm.isOpen) return;
    this.asm.close();
    this.pane.classList.remove('asm-open');
    this.drawList();
  }

  private asmMarks(): void {
    if (this.asm.isOpen) this.asm.update(this.problems.flatMap((p) => (p.inFile?.file === this.asm.path ? [{ line: p.inFile.line, col: p.inFile.col, kind: p.kind }] : [])), this.drafts.has(this.asm.path));
  }

  private asmChanged(path: string, text: string, before: string): void {
    const f = this.folder, was = this.drafts.has(path);
    // typed back to what's on disk: nothing to save
    if (f && f.base.get(path) === text) this.drafts.delete(path); else this.drafts.set(path, text);
    const data = new TextEncoder().encode(text);
    this.files.set(path, data);
    if (f) {
      for (const p of this.files.keys()) if (p !== path && f.canon(p) === path) this.files.set(p, data);
      const b = f.breaks.get(path);
      if (b?.length) f.breaks.set(path, shiftLines(b, before, text));
      if (was !== this.drafts.has(path)) { this.drawTabs(); this.drawList(); }
    }
    this.store();
    this.asmMarks();
    if (f?.assembled) return;   // an assembler checks it when it's built
    clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => this.check(), 350);
  }

  /** Write the changed assembler files. asked: say so when one can't be yet (its program isn't saved). */
  private async saveDrafts(asked = false): Promise<boolean> {
    if (this.folder) return this.saveFolder(true);
    for (const [path, text] of [...this.drafts]) {
      const to = await this.hostPathOf(path);
      if (!to) {
        if (asked && !(await this.save(false))) return false;
        if (asked) return true; // saving the program saved them
        continue;
      }
      try {
        // Windows line ends stay as they were
        const old = await window.host.readFile(to).catch((e) => { if (notThere(e)) return null; throw e; });
        await window.host.writeFile(to, encodeText(text, old));
      } catch (e) { toast(`Could not save ${path}: ${(e as Error).message ?? e}`, true, 5000); return false; }
      if (this.drafts.get(path) === text) this.drafts.delete(path);
      if (asked) toast(`Saved ${path.split('/').pop()}`, false, 1500);
    }
    this.store();
    this.asmMarks();
    this.drawList();
    return true;
  }

  private asmKey(e: KeyboardEvent): boolean {
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (ctrl && e.shiftKey && (e.key === 'Enter' || e.code === 'KeyU')) { void this.sendToUltimate(); return true; }
    if ((ctrl && e.key === 'Enter') || e.key === 'F5') { void this.run(); return true; }
    if (ctrl && e.code === 'KeyP') { this.quickOpen(); return true; }
    if (ctrl && e.code === 'KeyE') { if (e.shiftKey) this.toggleFull(); else this.toggle(false); return true; }
    if (ctrl && e.code === 'KeyO') { void this.open(); return true; }
    if (ctrl && (e.code === 'KeyF' || e.code === 'KeyH')) { this.openFind(e.code === 'KeyH'); return true; }
    if (e.key === 'F3') { if (this.findIn.value) this.findNext(e.shiftKey ? -1 : 1); else this.openFind(false); return true; }
    if (ctrl && e.code === 'KeyW' && this.folder) { void this.closeTab(this.folder.active); return true; }
    if (e.key === 'Escape') { document.getElementById('screen-wrap')?.focus(); return true; }
    return false;
  }

  /** Make an assembler file, include it and open it. */
  private async newAsm(): Promise<void> {
    const p = await window.host.saveFile('code.asm', new TextEncoder().encode(NEW_ASM), [{ name: 'Assembler file', extensions: ['asm', 's', 'a'] }]);
    if (!p) return;
    const path = await this.includeName(p);
    this.includeAsset('asm', path, {});
    await this.openAsm(path);
  }

  /** An assembler file copied into the project brings the files it names (next to it, as they were). */
  private async copyAlong(from: string, to: string, dir: string): Promise<void> {
    const got = new Map<string, Uint8Array>(), tried = new Set<string>(), left: string[] = [];
    for (let more = true; more;) {
      more = false;
      for (const n of neededFiles(`include asm "${from}"`, got)) {
        if (tried.has(n.path)) continue;
        tried.add(n.path); more = true;
        try { got.set(n.path, await window.host.readFile(n.path)); } catch { left.push(n.path); }
      }
    }
    const base = from.replace(/[^/]*$/, '');
    for (const [p, data] of got) {
      if (p === from) continue;
      const rel = pathInside(p, base);
      if (!rel) { left.push(p); continue; }
      const dest = await window.host.joinPath(dir, pathFrom(to, rel));
      try {
        const old = await window.host.readFile(dest).catch((e) => { if (notThere(e)) return null; throw e; });
        if (!old) await window.host.writeFile(dest, data);
        else if (old.length !== data.length || old.some((v: number, i: number) => v !== data[i])) left.push(p);
      } catch { left.push(p); }
    }
    if (left.length) toast(`${to} names files that weren't copied (missing, in another folder, or a different one is there): ${left.map((x) => x.split('/').pop()).join(', ')}. Linking to the original keeps them together`, true, 9000);
  }

  /** The asset's line as it is now (the text may have changed since the list was drawn). */
  private findAsset(a: Asset): Asset | null {
    const now = listAssets(this.proj.scripts.map((x) => x.text)).filter((x) => x.kind === a.kind && x.path === a.path);
    return now.find((x) => x.script === a.script && x.line === a.line) ?? now[0] ?? null;
  }

  private gotoAsset(a: Asset): void {
    const at = this.findAsset(a);
    if (!at) return;
    this.show(at.script);
    this.goTo(at.line + 1, 1);
  }

  private editAsset(a: Asset): void {
    const at = this.findAsset(a);
    if (!at) return;
    if (at.kind === 'asm') { void this.openAsm(at.path); return; }
    this.show(at.script);
    void this.openCharset(at.path, at.line);
  }

  /** Put another path in the asset's line. */
  private setAssetPath(a: Asset, path: string): void {
    const at = this.findAsset(a);
    if (!at) { toast('Its include line has gone', true, 3000); return; }
    this.show(at.script);
    const line = this.ta.value.split('\n')[at.line];
    if (path !== at.path) this.replaceLines(at.line, at.line + 1, [line.replace(`"${at.path}"`, () => `"${path}"`)]);
    this.reloadInclude(path);
  }

  private removeAsset(a: Asset): void {
    const at = this.findAsset(a);
    if (!at) return;
    if (at.shared) { this.gotoAsset(at); toast('There are other commands on its line: take the include out by hand', true, 4000); return; }
    this.show(at.script);
    this.replaceLines(at.line, at.line + 1, []);
    toast(`${at.path.split(/[\\/]/).pop()} is out of the program (Ctrl+Z puts it back). The file is still on disk`, false, 4000);
  }

  private async pickAsset(): Promise<void> {
    const f = await window.host.openFile({ filters: ASSET_FILTERS, defaultPath: this.app.settings.ub.path || undefined });
    if (f) await this.addAssets([f]);
  }

  /** The folder the program is saved in ('' when it isn't saved). */
  private async home(): Promise<string> {
    const p = this.app.settings.ub.path;
    return p ? window.host.dirname(p) : '';
  }

  /** Is a point of the window over the editor, and are these files for it? (Disks and archives go to the C64.) */
  takesDrop(x: number, y: number, names: string[] = []): boolean {
    if (!this.isOpen || document.querySelector('.modal-back:not(.aside)')) return false;
    const r = this.pane.getBoundingClientRect();
    if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return false;
    return !names.some((n) => FOR_THE_C64.includes(n.toLowerCase().split('.').pop()!));
  }

  /** Files dropped on the editor: a program opens, anything else is added to the program. */
  async dropped(files: PickedFile[]): Promise<void> {
    const prog = files.find((f) => /\.(ub|ubp)$/i.test(f.name) || isConfigPath(f.name));
    // in an assembler project a dropped file is copied into the folder; the source says how it's used
    if (!prog && this.folder?.assembled) { await this.copyIn(files, ''); return; }
    if (!prog) { await this.addAssets(files); return; }
    if (files.length > 1) { toast('Drop a program on its own to open it', true, 4000); return; }
    if (prog.path && await this.okToDiscard()) await this.load(prog.path, prog.data);
  }

  private async addAssets(list: PickedFile[]): Promise<void> {
    for (const f of list) if (!(await this.addAsset(f))) return;
  }

  /** Include a file. Returns false when the user cancelled (the files after it are left too). */
  private async addAsset(f: PickedFile): Promise<boolean> {
    const s = this.app.settings.ub, guess = detectAsset(f.name, f.data);
    if ('no' in guess) { toast(`${f.name} can't be added: ${guess.no}`, true, 6000); return true; }
    const dir = await this.home();
    const inside = !!dir && !!f.path && !!pathInside(f.path, dir);
    const scripts = () => this.proj.scripts.map((x) => x.text);
    await this.loadIncludes(false);
    const frames = (kind: AssetKind) => (kind === 'sprites' ? freeFrames(scripts(), this.files, readSpriteFile(f.name, f.data).sprites.length) : 0);
    let kind = guess.kind, name = freeAssetName(f.name, this.allText()), frame = frames(kind), width = guessWidth(f.data.length);
    let mode: AddMode = !f.path || s.addFiles !== 'link' ? 'copy' : 'link';
    if (!guess.sure || (!inside && s.addFiles === 'ask')) {
      const a = await askAdd(this.app, f, { kind, name, text: this.allText(), place: !inside, canLink: !!f.path, mode, frames: () => frames('sprites') });
      if (!a) return false;
      ({ kind, name, frame, width, mode } = a);
      if (a.remember) { s.addFiles = mode; this.app.persist(); }
    }
    if (kind === 'sprites' && frame < 0) { toast(`${f.name} can't be added: there aren't enough frame numbers left for its sprites (0 to 255)`, true, 6000); return true; }
    const path = inside ? pathInside(f.path, dir) : await this.placeFile(f, mode);
    if (!path) return false;
    if (listAssets(scripts()).some((x) => x.kind === kind && x.path === path)) {
      this.reloadInclude(path);
      toast(`${path} is already in the program`, false, 3000);
      return true;
    }
    if (kind === 'asm' && !inside && mode === 'copy' && f.path) await this.copyAlong(f.path.replace(/\\/g, '/'), path, await this.home());
    this.includeAsset(kind, path, { name, frame, width });
    return true;
  }

  /** Write the include line, at the top of the start script. */
  private includeAsset(kind: AssetKind, path: string, o: { name?: string; frame?: number; width?: number }): void {
    this.show(this.proj.start);
    const at = includeSpot(this.ta.value), line = includeLine(kind, path, o);
    this.replaceLines(at, at, [line]);
    this.reloadInclude(path);
    toast(`Added: ${line}`, false, 3500);
  }

  /** Copy a file next to the program, or link to it. Returns how the program names it, or '' (cancelled, or it failed). */
  private async placeFile(f: PickedFile, mode: AddMode): Promise<string> {
    if (mode === 'link' && f.path) {
      if (f.path.includes('"')) { toast('This file has a " in its path, so a program can\'t name it: copy it instead', true, 5000); return ''; }
      return this.includeName(f.path);
    }
    if (!this.app.settings.ub.path) {
      if (await choose('Save the program first', `${f.name} is copied next to your program, so the program needs a folder of its own.`, [['save', 'Save…']]) !== 'save') return '';
      if (!(await this.save(false))) return '';
    }
    const dir = await this.home();
    if (f.path && pathInside(f.path, dir)) return pathInside(f.path, dir);
    const clean = f.name.replace(/"/g, '_'), dot = clean.lastIndexOf('.'), stem = dot > 0 ? clean.slice(0, dot) : clean, ext = dot > 0 ? clean.slice(dot) : '';
    try {
      // what's at a name in the program's folder (null: nothing). Any other trouble reading it stops the copy
      const there = async (n: string) => { try { return await window.host.readFile(await window.host.joinPath(dir, n)); } catch (e) { if (notThere(e)) return null; throw e; } };
      let name = clean;
      const old = await there(name);
      if (old && old.length === f.data.length && old.every((v: number, i: number) => v === f.data[i])) return name;
      if (old) {
        let free = 2;
        while (await there(`${stem}${free}${ext}`)) free++;
        const a = await choose(`There's already a ${name}`, `The program's folder has a different file called ${name}. Keep both (this one becomes ${stem}${free}${ext}), or replace the one that's there? Replacing can't be undone.`,
          [['replace', 'Replace it'], ['both', 'Keep both']]);
        if (!a) return '';
        if (a === 'both') name = `${stem}${free}${ext}`;
      }
      await window.host.writeFile(await window.host.joinPath(dir, name), f.data);
      return name;
    } catch (e) {
      toast(`Could not copy ${f.name}: ${(e as Error).message ?? e}`, true, 5000);
      return '';
    }
  }

  private async replaceAsset(a: Asset): Promise<void> {
    const s = this.app.settings.ub;
    const f = await window.host.openFile({ filters: ASSET_FILTERS, defaultPath: (await this.hostPathOf(a.path)) || undefined });
    if (!f) return;
    const why = whyNot(a.kind, f.name, f.data);
    if (why) { toast(`${f.name} can't take its place (${kindLabel(a.kind).toLowerCase()}): ${why}`, true, 6000); return; }
    const dir = await this.home();
    let path = dir ? pathInside(f.path, dir) : '';
    if (!path) {
      const mode = s.addFiles !== 'ask' ? s.addFiles
        : await choose(`Use ${f.name}`, 'Copy it next to your program (the project still works when you move or share it), or link to it where it is?', [['link', 'Link'], ['copy', 'Copy']]);
      if (!mode) return;
      path = await this.placeFile(f, mode as AddMode);
    }
    if (path) this.setAssetPath(a, path);
  }

  /** A linked file: copy it next to the program and use the copy. */
  private async unlinkAsset(a: Asset): Promise<void> {
    let data: Uint8Array;
    try { data = await window.host.readFile(a.path); } catch (e) { toast(`Could not read ${a.path}: ${(e as Error).message ?? e}`, true, 5000); return; }
    const path = await this.placeFile({ name: a.path.split(/[\\/]/).pop()!, path: a.path, data }, 'copy');
    if (path) this.setAssetPath(a, path);
  }

  /** folders hidden in the list (just for this session) */
  private shut = new Set<string>();
  /** the script being dragged, or -1 */
  private dragging = -1;

  private folders(): string[] { return [...new Set(this.proj.scripts.map((x) => x.folder ?? '').filter(Boolean))]; }

  /** Dropping a dragged script on row (or folder heading) `at`: it goes there, into that folder. */
  private dropTarget(el: HTMLElement, at: number, folder: string): void {
    el.addEventListener('dragover', (e) => { if (this.dragging < 0) return; e.preventDefault(); el.classList.add('drop'); });
    el.addEventListener('dragleave', () => el.classList.remove('drop'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); el.classList.remove('drop');
      const from = this.dragging;
      this.dragging = -1;
      if (from < 0) return;
      this.moveTo(from, from < at ? at - (el.classList.contains('ub-folder') ? 1 : 0) : at, folder);
    });
  }

  /** Move script i to position j (scripts after it shift), in folder f. */
  private moveTo(i: number, j: number, f: string): void {
    const n = this.proj.scripts.length;
    j = Math.max(0, Math.min(n - 1, j));
    const sc = this.proj.scripts[i];
    if (i === j && (sc.folder ?? '') === f) return;
    const order = this.proj.scripts.map((_, k) => k);
    order.splice(j, 0, order.splice(i, 1)[0]);
    this.reorder(order);
    const moved = this.proj.scripts[j];
    if (f) moved.folder = f; else delete moved.folder;
    this.changed();
    this.drawList();
  }

  /** Put the scripts in a new order (order[k] = the old index of the script now at k). */
  private reorder(order: number[]): void {
    const where = new Map(order.map((old, k) => [old, k]));
    this.proj.scripts = order.map((k) => this.proj.scripts[k]);
    this.tas = order.map((k) => this.tas[k]);
    this.proj.start = where.get(this.proj.start)!;
    this.cur = where.get(this.cur)!;
  }

  /** Script i into folder f ('' = none): it moves to the end of that folder's scripts, so folders stay together. */
  private toFolder(i: number, f: string): void {
    const sc = this.proj.scripts[i];
    let last = -1;
    this.proj.scripts.forEach((x, k) => { if (k !== i && (x.folder ?? '') === f) last = k; });
    const j = last < 0 ? this.proj.scripts.length - 1 : last < i ? last + 1 : last;
    if (f) sc.folder = f; else delete sc.folder;
    const order = this.proj.scripts.map((_, k) => k);
    order.splice(j, 0, order.splice(i, 1)[0]);
    this.reorder(order);
    this.changed();
    this.drawList();
  }

  private async newFolder(i: number): Promise<void> {
    const name = await this.ask('New folder', `A folder for ${this.proj.scripts[i].name} (only for keeping the list tidy: it changes nothing in the program).`, 'Folder name');
    if (!name) return;
    if (/[\r\n@]/.test(name) || name.length > 24) { toast('A folder name is up to 24 characters, without @', true, 3000); return; }
    this.toFolder(i, name);
  }

  /** A small window asking for a name; resolves to it, or '' when cancelled. */
  private ask(title: string, text: string, label: string, value = '', long = false): Promise<string> {
    return new Promise<string>((resolve) => {
      const input = h('input', { class: 'inp', spellcheck: 'false', maxlength: long ? '200' : '24', 'aria-label': label, placeholder: label, value }) as HTMLInputElement;
      const close = (v: string) => { back.remove(); resolve(v.trim()); };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); close(input.value); }
        if (e.key === 'Escape') { e.preventDefault(); close(''); }
      });
      input.addEventListener('keyup', (e) => e.stopPropagation());
      const back = h('div', { class: 'modal-back' },
        h('div', { class: 'modal notice' },
          h('div', { class: 'modal-head' }, h('h2', {}, title), btn('', { icon: 'close', cls: 'icon small', onClick: () => close('') })),
          h('div', { class: 'modal-page' }, h('p', {}, text), input),
          h('div', { class: 'modal-foot' }, btn('Cancel', { onClick: () => close('') }), btn('OK', { cls: 'primary', onClick: () => close(input.value) }))));
      back.addEventListener('close', () => close(''));
      document.body.append(back);
      input.focus();
      // a file's name without its ending is what gets typed over
      const name = value.lastIndexOf('/') + 1, dot = value.lastIndexOf('.');
      input.setSelectionRange(name, dot > name ? dot : value.length);
    });
  }

  private names(except = -1): string[] { return this.proj.scripts.filter((_, i) => i !== except).map((x) => x.name); }

  private freeName(base: string): string {
    const names = this.names().map((x) => x.toLowerCase());
    if (!names.includes(base.toLowerCase())) return base;
    for (let k = 2; ; k++) if (!names.includes(`${base}${k}`.toLowerCase())) return `${base}${k}`;
  }

  /** Add a script after the current one (a single program becomes a project). */
  private addScript(): void {
    if (this.folder) { void this.newFile('', 'ub'); return; }
    if (!this.isProject) {
      this.isProject = true;
      this.proj.name = this.baseName() === 'program' ? 'my project' : this.baseName();
      // a project is saved as .ubp: the .ub file stays as it was
      if (this.app.settings.ub.path) {
        this.app.settings.ub.path = '';
        this.openHistory(true, true);
        toast('This program is a project now: Save puts it in a new .ubp file (the .ub file stays as it was)', false, 5000);
      }
    }
    const at = this.cur + 1;
    this.insertScript(at, { name: this.freeName('script'), text: "' Procedures and functions here can be used from every script.\n\n" });
    this.rename(at);
  }

  private insertScript(at: number, sc: { name: string; text: string }): void {
    this.proj.scripts.splice(at, 0, sc);
    const ta = this.makeTextarea(sc.text);
    this.tas.splice(at, 0, ta);
    if (at <= this.proj.start) this.proj.start++;
    this.show(at, false);
    this.changed();
  }

  private duplicate(i: number): void {
    const sc = this.proj.scripts[i];
    this.insertScript(i + 1, { name: this.freeName(sc.name.replace(/\d+$/, '') || 'script'), text: sc.text });
  }

  private setStart(i: number): void {
    this.proj.start = i;
    this.changed();
    this.drawList();
    toast(`${this.proj.scripts[i].name} is the start script now: it runs first`, false, 2500);
  }

  private move(i: number, d: number): void {
    const j = i + d;
    if (j < 0 || j >= this.proj.scripts.length) return;
    const swap = <T>(a: T[]) => { [a[i], a[j]] = [a[j], a[i]]; };
    swap(this.proj.scripts);
    swap(this.tas);
    // the textareas' order on the page doesn't matter (only one shows)
    if (this.proj.start === i) this.proj.start = j; else if (this.proj.start === j) this.proj.start = i;
    this.cur = this.cur === i ? j : this.cur === j ? i : this.cur;
    this.changed();
    this.show(this.cur, false);
  }

  private async remove(i: number): Promise<void> {
    const sc = this.proj.scripts[i];
    const ok = await this.confirm(`Delete ${sc.name}?`, sc.text.trim() ? `The script ${sc.name} and everything in it goes. (Until you save, the file on disk still has it.)` : `The script ${sc.name} is empty.`, 'Delete');
    if (!ok) return;
    this.proj.scripts.splice(i, 1);
    this.tas.splice(i, 1)[0].remove();
    if (this.proj.start === i) this.proj.start = 0; else if (this.proj.start > i) this.proj.start--;
    this.cur = this.cur > i ? this.cur - 1 : Math.min(this.cur, this.tas.length - 1);
    this.changed();
    this.show(this.cur, false);
  }

  /** Rename script i in place in the list. */
  private rename(i: number): void {
    const row = this.listEl.querySelectorAll('.ub-script')[i];
    const nameEl = row?.querySelector('.name');
    if (!row || !nameEl) return;
    const input = h('input', { class: 'ub-rename', value: this.proj.scripts[i].name, spellcheck: 'false', maxlength: '24' }) as HTMLInputElement;
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (keep: boolean) => {
      if (done) return;
      const v = input.value.trim();
      const why = keep ? badScriptName(v, this.names(i)) : null;
      if (why && v !== this.proj.scripts[i].name) { toast(why, true, 3500); input.focus(); return; }
      done = true;
      if (keep && v && v !== this.proj.scripts[i].name) { this.proj.scripts[i].name = v; this.changed(); }
      this.drawList();
      this.ta.focus();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    input.addEventListener('blur', () => { if (!done) finish(!badScriptName(input.value, this.names(i))); });
  }

  private confirm(title: string, text: string, yes: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const close = (v: boolean) => { back.remove(); this.edit.focus(); resolve(v); };
      // the box takes the keyboard, so Esc closes it instead of going to the program behind it
      const cancel = btn('Cancel', { onClick: () => close(false) });
      const back = h('div', { class: 'modal-back' },
        h('div', { class: 'modal notice' },
          h('div', { class: 'modal-head' }, h('h2', {}, title), btn('', { icon: 'close', cls: 'icon small', onClick: () => close(false) })),
          h('div', { class: 'modal-page' }, h('p', {}, text)),
          h('div', { class: 'modal-foot' }, cancel, btn(yes, { cls: 'primary', onClick: () => close(true) }))));
      back.addEventListener('close', () => close(false));
      document.body.append(back);
      cancel.focus();
    });
  }

  /** Ctrl+P: go to a script, procedure, function or label by name. */
  private quickOpen(): void {
    type Item = { label: string; what: string; script: number; line: number; file?: string };
    const items: Item[] = [];
    if (this.folder) for (const x of this.folder.files) if (!isBasic(x.path) && (isAsm(x.path) || /\.(txt|md)$/i.test(x.path))) items.push({ label: x.path.split('/').pop()!, what: x.path, script: 0, line: 0, file: x.path });
    if (!this.folder?.blank) this.proj.scripts.forEach((sc, i) => {
      if (this.isProject) items.push({ label: sc.name, what: i === this.proj.start ? 'start script' : 'script', script: i, line: 0 });
      sc.text.split('\n').forEach((l, n) => {
        const m = /^\s*(function|procedure|label)\s+([a-z_][a-z0-9_]*)/i.exec(l);
        if (m) items.push({ label: m[2], what: m[1].toLowerCase() + (this.isProject ? ` · ${sc.name}` : ''), script: i, line: n + 1 });
      });
    });
    const input = h('input', { type: 'search', class: 'ub-ref-search', placeholder: this.folder ? 'File, procedure, function or label' : this.isProject ? 'Script, procedure, function or label' : 'Procedure, function or label', spellcheck: 'false' }) as HTMLInputElement;
    const list = h('div', { class: 'ub-quick-list' });
    let shown: Item[] = [];
    let sel = 0;
    const close = () => { back.remove(); this.edit.focus(); };
    const go = (it?: Item) => {
      if (!it) return;
      back.remove();
      if (it.file) { void this.openAsm(it.file); return; }
      this.show(it.script);
      if (it.line) this.goTo(it.line, 1); else this.ta.focus();
    };
    const draw = () => {
      const q = input.value.toLowerCase().trim();
      shown = items.filter((it) => !q || it.label.toLowerCase().includes(q)).sort((a, b) => Number(!a.label.toLowerCase().startsWith(q)) - Number(!b.label.toLowerCase().startsWith(q)));
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      list.textContent = '';
      shown.forEach((it, k) => list.append(h('div', { class: 'ub-quick-row' + (k === sel ? ' sel' : ''), onMousedown: (e: MouseEvent) => { e.preventDefault(); go(it); } },
        h('b', {}, it.label), h('span', {}, it.what))));
      if (!shown.length) list.append(h('div', { class: 'ub-ref-none' }, items.length ? 'Nothing by that name.' : 'No procedures, functions or labels yet.'));
    };
    input.addEventListener('input', () => { sel = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(shown[sel]); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length); draw(); }
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());
    const back = h('div', { class: 'modal-back ub-quick-back', onMousedown: (e: MouseEvent) => { if (e.target === back) close(); } },
      h('div', { class: 'modal ub-quick' }, input, list));
    document.body.append(back);
    draw();
    input.focus();
  }

  // ------------------------------------------------------------ text
  private changed(): void {
    if (this.ta) this.proj.scripts[this.cur].text = this.ta.value;
    this.updateDraw();
    this.store();
    this.paint();
    if (this.folder) this.drawTabs();
    clearTimeout(this.checkTimer);
    this.checkTimer = window.setTimeout(() => this.check(), 350);
  }

  /** The file as it would be saved: the program, or the whole project. */
  private serialize(): string { return this.isProject ? writeProject(this.proj) : joinTodo(this.proj.scripts[0].text, this.proj.todo); }

  private get dirty(): boolean { return this.folder ? this.dirtyFiles().length > 0 : this.serialize() !== this.app.settings.ub.saved; }

  /** A blank scratch buffer is disposable. Projects also hold names, folders and a start script. */
  get hasUnsavedWork(): boolean {
    if (this.folder) return this.dirtyFiles().length > 0;
    if (this.drafts.size) return true;
    if (!this.dirty) return false;
    if (this.isProject || this.app.settings.ub.path || !isEmptyTodo(this.proj.todo)) return true;
    const text = this.allText();
    return text !== STARTER && !!text.trim();
  }

  private paint(): void {
    const lines = this.ta.value.split('\n');
    const mine = this.problems.filter((p) => p.script === this.cur);
    const err = mine.find((p) => p.kind === 'err');
    let asm = false;
    this.pre.innerHTML = lines.map((l, i) => {
      if (/^\s*end\s+asm\b/i.test(l)) asm = false;
      const html = highlightLine(l, err && err.line === i + 1 ? err.col : undefined, asm);
      if (/^\s*asm\s*(('|\/\/|;).*)?$/i.test(l)) asm = true;
      return err && err.line === i + 1 ? `<span class="errline">${html || ' '}</span>` : html;
    }).join('\n') + '\n ';
    const marks = new Map(mine.map((p) => [p.line, p.kind] as const));
    this.gutter.innerHTML = lines.map((_, i) => {
      const k = marks.get(i + 1);
      return k ? `<span class="${k}">${i + 1}</span>` : String(i + 1);
    }).join('\n') + '\n ';
    const s = this.app.settings.ub;
    const file = s.path ? s.path.split(/[\\/]/).pop()! : 'not saved yet';
    this.fileEl.textContent = this.folder ? this.folder.config.name : this.isProject ? `${this.proj.name} · ${this.proj.scripts[this.cur].name}` : file;
    this.fileEl.title = this.folder ? `${this.folder.root}\nThe files are saved here when you run, save, or close a tab` : (s.path || 'Kept in the editor; use Save to put it in a file') + (this.isProject ? ` (project "${this.proj.name}", ${this.proj.scripts.length} scripts)` : '');
    this.fileEl.classList.toggle('dirty', !!s.path && this.dirty);
    if (!this.findEl.hidden) this.countFound();
    this.syncScroll();
  }

  private syncScroll(): void {
    this.pre.scrollTop = this.ta.scrollTop;
    this.pre.scrollLeft = this.ta.scrollLeft;
    this.gutter.scrollTop = this.ta.scrollTop;
  }

  private allText(): string { return this.proj.scripts.map((x) => x.text).join('\n'); }

  /** Compile in the background to show mistakes while typing. */
  private check(): ProjectResult | null {
    let result: ProjectResult | null = null;
    // an assembler finds the mistakes when it builds, and a project without a main file has nothing to compile
    if (this.folder && (this.folder.assembled || this.folder.blank || !this.folder.config.main)) {
      this.lastGood = null;
      this.paint(); this.asmMarks(); this.drawTabs(); this.drawList(); this.showProblems(null); this.updateMem(null); this.updateMc();
      return null;
    }
    try {
      const inc = neededFiles(this.allText(), this.files);
      if (inc.some(({ path: p }) => !this.files.has(p) && !this.tried.has(p))) void this.loadIncludes(false);
      result = compileProject(this.proj, { files: this.files, missing: this.missing });
      this.problems = result.warnings.map((w) => ({ script: w.script ?? 0, line: w.line, col: w.col, msg: w.message, kind: 'warn' as const, inFile: w.inFile }));
    } catch (e) {
      if (!(e instanceof UBError)) { console.error(e); this.problems = [{ script: this.cur, line: 1, col: 1, msg: 'The compiler hit a problem: ' + (e as Error).message, kind: 'err' }]; }
      else this.problems = [{ script: e.script ?? 0, line: e.line, col: e.col, msg: e.message, kind: 'err', inFile: e.inFile }];
    }
    if (result) this.lastGood = result;
    this.paint();
    this.asmMarks();
    if (this.folder) this.drawTabs();
    this.drawList();
    this.showProblems(result);
    this.updateMem(result);
    this.updateMc();
    return result;
  }

  // ------------------------------------------------------------ panels under the code
  /** The bar above a panel: drag it to make the panel taller or shorter, double-click for the default height. */
  private panelGrip(el: HTMLElement, which: 'mc' | 'dbg'): HTMLElement {
    const grip = h('div', { class: 'ub-vgrip', hidden: true, title: 'Drag to make this panel taller or shorter (double-click: default height)' });
    const s = this.app.settings.ub;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      try { grip.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      const from = el.getBoundingClientRect().height, room = this.code.parentElement!.getBoundingClientRect().height;
      let went = false;
      const move = (ev: PointerEvent) => {
        const dy = e.clientY - ev.clientY;
        if (!went && Math.abs(dy) < 3) return; // a click, or half a double-click
        went = true;
        // some of the code always stays in view
        s[`${which}Height`] = Math.round(Math.max(PANEL_SMALL, Math.min(from + Math.max(0, room - 100), from + dy)));
        s[`${which}Small`] = 'no';
        this.sizePanel(which);
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        if (went) this.app.persist();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { s[`${which}Height`] = 0; s[`${which}Small`] = 'no'; this.sizePanel(which); this.app.persist(); });
    return grip;
  }

  /** Shrunk by hand, or (the machine code) because the window is too short to show it and enough of the program. */
  private isSmall(which: 'mc' | 'dbg'): boolean {
    const v = this.app.settings.ub[`${which}Small`];
    return v === 'auto' ? which === 'mc' && window.innerHeight < SHORT_WINDOW : v === 'yes';
  }

  private sizePanel(which: 'mc' | 'dbg'): void {
    const s = this.app.settings.ub, el = which === 'mc' ? this.mcEl : this.dbgEl, grip = which === 'mc' ? this.mcGrip : this.dbgGrip;
    const small = this.isSmall(which), height = small ? PANEL_SMALL : s[`${which}Height`];
    grip.hidden = el.hidden;
    el.style.height = height ? `${height}px` : '';
    el.classList.toggle('sized', !!height);
    el.querySelector('.ub-shrink')?.replaceWith(this.shrinkBtn(which));
  }

  /** the button in a panel's title that shrinks it to about three lines, and back */
  private shrinkBtn(which: 'mc' | 'dbg'): HTMLElement {
    const s = this.app.settings.ub, small = this.isSmall(which);
    return h('button', { class: 'ub-shrink', title: small ? 'Back to its full height' : 'Show only about three lines', onClick: () => { s[`${which}Small`] = small ? 'no' : 'yes'; this.sizePanel(which); this.app.persist(); } }, small ? 'Expand' : 'Shrink');
  }

  // ------------------------------------------------------------ machine code view
  private setMc(on: boolean): void {
    this.mcEl.hidden = !on;
    this.sizePanel('mc');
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
    const head = (text: string) => h('div', { class: 'ub-mc-head' }, h('span', {}, text), h('span', { class: 'tb-spacer' }), this.shrinkBtn('mc'));
    el.textContent = '';
    const err = this.problems.find((p) => p.kind === 'err');
    if (err || !r) {
      const where = err && this.isProject && err.script !== this.cur ? `line ${err.line} of ${this.proj.scripts[err.script]?.name}` : `line ${err?.line}`;
      el.append(head(`Line ${line}`), h('div', { class: 'ub-mc-note' }, err ? `Fix the problem on ${where} to see the machine code.` : 'No machine code yet.'));
      return;
    }
    // the code for a line: from each of its entries up to the next entry
    const map = r.lineMap;
    const endOfAll = r.labels.find((l) => l.name === 'end of program')?.addr ?? r.codeEnd;
    const ranges: [number, number][] = [];
    map.forEach((m, i) => {
      if (m.line !== line || (m.script ?? 0) !== this.cur) return;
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
  private updateMem(r: ProjectResult | null): void {
    const el = this.memEl;
    if (!r) { if (!this.lastGood) el.textContent = ''; el.classList.add('stale'); return; }
    el.classList.remove('stale');
    el.textContent = '';
    const loaderTo = r.loaderEnd ? r.loaderEnd + r.image.length : r.start;
    type Seg = { from: number; to: number; cls: string; what: string };
    const fixed: Seg[] = [
      { from: 0x0000, to: 0x0400, cls: 'sys', what: 'C64 work area: zero page, stack, KERNAL variables' },
      { from: 0x0400, to: 0x0800, cls: r.screen ? 'free' : 'scr', what: r.screen ? 'BASIC\'s screen (this program uses its own)' : 'screen memory' },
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
      ...(r.screen ? [{ from: r.screen, to: r.screen + 0x400, cls: 'scr', what: `the screen (screen at ${hex4(r.screen)}): text, and the sprite pointers in its last 8 bytes` }] : []),
      ...(r.bitmap ? [{ from: 0x2000, to: 0x4000, cls: 'bmp', what: 'the bitmap (8000 bytes of pixels; its colours are in the screen memory)' }] : []),
      ...(r.blobs ?? []).map((b) => ({ from: b.from, to: b.to, cls: 'inc', what: `${b.what} (an included file at a fixed place)` })),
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

  private showProblems(result: ProjectResult | null): void {
    const el = this.problemsEl;
    el.textContent = '';
    const f = this.folder;
    if (f && !this.problems.length && !result && !this.building) {
      el.append(f.config.main ? h('div', { class: 'ok' }, this.built || `F5 builds ${f.config.main} and runs it`)
        : h('div', { class: 'warn', onClick: () => void this.settingsOfProject() }, '⚠ This project has no main file yet: right-click one in the list and choose Make it the main file'));
      return;
    }
    if (this.building) { el.append(h('div', { class: 'ok' }, `Building ${f?.config.main ?? ''}…`)); return; }
    if (!this.problems.length && result) {
      el.append(h('div', { class: 'ok' }, `✓ No problems · ${result.codeEnd - result.start} bytes of machine code · Ctrl+Enter runs it`));
      return;
    }
    for (const p of this.problems) {
      el.append(h('div', { class: p.kind, title: p.msg, onClick: () => this.jumpTo(p) },
        `${p.kind === 'err' ? '✖' : '⚠'} ${p.built && p.inFile ? `${p.inFile.file}, line ${p.inFile.line}: ${p.msg}` : p.inFile || p.built ? p.msg : `${this.where(p)}: ${p.msg}`}`));
    }
  }

  private goTo(line: number, col: number): void {
    if (this.folder && this.asm.isOpen) this.show(this.cur, false); else this.closeAsm();
    const lines = this.ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
    pos += Math.max(0, Math.min(col - 1, (lines[line - 1] ?? '').length));
    this.ta.focus();
    this.ta.setSelectionRange(pos, pos);
    // scroll the line into view
    const top = (line - 1) * 19;
    if (top < this.ta.scrollTop || top > this.ta.scrollTop + this.ta.clientHeight - 40) this.ta.scrollTop = Math.max(0, top - this.ta.clientHeight / 2);
    this.updateMc();
    this.assist.updateHint();
  }

  // ------------------------------------------------------------ running
  /** Read the files the program includes (fresh when `force`, e.g. before running: they may have been edited). */
  private async loadIncludes(force: boolean): Promise<void> {
    let changed = false;
    // an assembler file can name more files: go round until there are no new ones
    const done = new Set<string>();
    for (let more = true; more;) {
      more = false;
      for (const { path: p } of neededFiles(this.allText(), this.files)) {
        if (done.has(p) || (!force && (this.files.has(p) || this.tried.has(p)))) continue;
        done.add(p); more = true;
        this.tried.add(p);
        const data = await this.readInclude(p);
        if (data) { this.files.set(p, data); this.missing.delete(p); changed = true; continue; }
        if (this.files.delete(p)) changed = true;
        const why = await this.whyMissing(p);
        if (why !== this.missing.get(p)) { this.missing.set(p, why); changed = true; }
      }
    }
    if (changed && !force) this.check(); else this.drawList(); // a missing file shows in the list
  }

  /** Back from another program: files that weren't there may be now. */
  private async lookAgain(): Promise<void> {
    const gone = neededFiles(this.allText(), this.files).filter(({ path: p }) => !this.files.has(p) && this.tried.has(p));
    if (!gone.length) return;
    for (const { path: p } of gone) this.tried.delete(p);
    await this.loadIncludes(false);
  }

  private async whyMissing(p: string): Promise<string> {
    const at = await this.hostPathOf(p);
    if (!at) return missingFile(p, '', null);
    const dir: string = await window.host.dirname(at);
    const names: string[] | null = await window.host.listDir(dir).then((l: { name: string; isDir: boolean }[]) => l.filter((x) => !x.isDir).map((x) => x.name), () => null);
    return missingFile(p, dir, names);
  }

  private async readInclude(p: string): Promise<Uint8Array | null> {
    const draft = this.drafts.get(this.folder ? this.folder.canon(p) : p);
    if (draft !== undefined) return new TextEncoder().encode(draft);
    const s = this.app.settings.ub;
    const name = p.split(/[\\/]/).pop()!;
    const absolute = /^([a-z]:)?[\\/]/i.test(p);
    try {
      if (absolute) return await window.host.readFile(p);
      if (s.path) return await window.host.readFile(await window.host.joinPath(await window.host.dirname(s.path), p));
    } catch { /* not there: try the examples */ }
    return EXAMPLE_FILES[name] ?? null;
  }

  /** Compile and start the program. Returns what was started, or the mistake that stopped it. */
  async run(): Promise<{ result?: ProjectResult; problem?: Problem }> {
    clearTimeout(this.checkTimer);
    if (!(await this.saveDrafts()) && this.folder) return {};
    if (this.folder?.assembled) return this.runBuilt();
    if (this.folder && !this.folder.config.main) { await this.settingsOfProject(); return {}; }
    await this.loadIncludes(true);
    const r = this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (!r || err) {
      if (err) { toast(`${this.where(err)}: ${err.msg}`, true, 5000); this.jumpTo(err); }
      return { problem: err };
    }
    this.keepVersion();
    await this.app.attach(`${this.baseName()}.prg`, r.prg, true, undefined, undefined, r.sid2, { machine: this.folder?.config.machine });
    this.debugHooks(r);
    document.getElementById('screen-wrap')?.focus();
    return { result: r };
  }

  /**
   * Debugging for the program just started: its names in the debugger, breakpoint lines as
   * breakpoints, watch variables in the watch list, and a log point where debug print reports.
   */
  private debugHooks(r: ProjectResult): void {
    const c = this.app.c64;
    this.dropDebug();
    this.app.addProgramSymbols(r.labels);
    for (const b of r.breakpoints ?? []) {
      this.dbgIds.push(c.addBreakpoint('exec', b.addr).id);
      this.bpAt.set(b.addr, b);
    }
    if (r.watches?.length) void this.app.debugger.addProgramWatches(r.watches);
    this.dbgLines = [];
    this.paintDebug();
    const d = r.debug;
    if (!d) return;
    // values gathered for each debug print (one in a raster procedure can come in between another's)
    const vals = new Map<number, string[]>();
    const bp = c.addBreakpoint('exec', d.at);
    bp.log = () => {
      const it = d.items[c.cpu.y];
      if (!it) return;
      const ax = c.cpu.a | c.cpu.x << 8;
      const mine = vals.get(it.site) ?? [];
      vals.set(it.site, mine);
      if (it.kind === 'num') mine.push(String(ax > 32767 ? ax - 65536 : ax));
      else if (it.kind === 'text') mine.push(petsciiText(c.ram.subarray(ax + 1, ax + 1 + c.ram[ax])));
      else {
        const site = d.sites[it.site];
        let k = 0;
        const text = site.parts.map((p) => ('text' in p ? p.text : mine[k++] ?? '')).join('');
        vals.delete(it.site);
        const where = this.isProject && site.script !== undefined ? `${this.proj.scripts[site.script]?.name} ${site.line}` : `${site.line}`;
        this.debugLine(`${where}: ${text}`);
      }
    };
    this.dbgIds.push(bp.id);
  }

  /** Another program is starting: take this one's breakpoints and debug print log point out of the debugger. */
  dropDebug(): void {
    for (const id of this.dbgIds) this.app.c64.removeBreakpoint(id);
    this.dbgIds = [];
    this.bpAt.clear();
    this.dbg = null;
    this.stoppedAt(-1);
  }

  private debugLine(text: string): void {
    this.dbgLines.push(text);
    if (this.dbgLines.length > 300) this.dbgLines.splice(0, this.dbgLines.length - 300);
    this.app.debugger.log(`debug print, line ${text}`);
    // at most one repaint a frame, however fast the program prints
    if (!this.dbgPaint) this.dbgPaint = requestAnimationFrame(() => { this.dbgPaint = 0; this.paintDebug(); });
  }

  private paintDebug(): void {
    const el = this.dbgEl;
    el.hidden = !this.dbgLines.length;
    if (el.hidden) { el.replaceChildren(); this.sizePanel('dbg'); return; }
    const list = h('div', { class: 'ub-dbg-list' }, ...this.dbgLines.slice(-120).map((l) => h('div', {}, l)));
    el.replaceChildren(
      h('div', { class: 'ub-dbg-head' }, h('span', {}, 'Debug print'), h('span', { class: 'tb-spacer' }),
        this.shrinkBtn('dbg'),
        btn('Clear', { cls: 'small', title: 'Clear the debug print output', onClick: () => { this.dbgLines = []; this.paintDebug(); } })),
      list);
    this.sizePanel('dbg');
    list.scrollTop = list.scrollHeight;
  }

  /** The emulator stopped at an address: if it's one of the program's breakpoints, show its line. */
  breakpointHit(addr: number): string | undefined {
    const b = this.bpAt.get(addr);
    if (!b) return undefined;
    if (!this.isOpen) this.toggle(true);
    // the line is shown by stoppedAt()
    if (b.file) return `Breakpoint: ${b.file}, line ${b.line} (F11 steps, F9 carries on)`;
    if (b.script !== undefined && b.script !== this.cur) this.show(b.script, false);
    this.goTo(b.line, 1);
    const where = this.isProject && b.script !== undefined ? `${this.proj.scripts[b.script]?.name}, line ${b.line}` : `line ${b.line}`;
    return `EMUL8R BASIC breakpoint: ${where} (F9 carries on)`;
  }

  /** The command reference, at a command's page if named. */
  reference(name?: string): void {
    openReference({
      toProgram: () => { if (this.isOpen) this.edit.focus(); },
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
      box: this.app.settings.ui.refBox,
      boxChanged: (b) => { this.app.settings.ui.refBox = b; this.app.persist(); },
    }, name);
  }

  private where(p: Problem): string { return this.isProject ? `${this.proj.scripts[p.script]?.name}, line ${p.line}` : `Line ${p.line}`; }

  private jumpTo(p: Problem): void { if (p.built && !p.inFile) return; if (p.inFile) { void this.openAsm(p.inFile.file, p.inFile); return; } if (p.script !== this.cur) this.show(p.script, false); this.goTo(p.line, p.col); }

  private baseName(): string {
    const p = this.app.settings.ub.path;
    if (this.folder?.assembled) return prgName(this.folder.config.main).replace(/\.prg$/, '');
    if (p && !this.folder) return p.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '');
    return this.isProject ? this.proj.name.replace(/[^a-z0-9 _-]/gi, '').trim() || 'project' : 'program';
  }

  private async buildPrg(): Promise<void> {
    if (this.folder?.assembled) {
      const b = await this.build();
      if (!b) return;
      const to = await window.host.saveFile(b.name, b.prg, PRG_FILTERS);
      if (to) toast(`Saved ${to.split(/[\\/]/).pop()} (${b.prg.length} bytes)`);
      return;
    }
    await this.loadIncludes(true);
    const r = this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (!r || err) { if (err) { toast(`Fix ${this.where(err).toLowerCase()} first: ${err.msg}`, true, 5000); this.jumpTo(err); } return; }
    this.keepVersion();
    const path = await window.host.saveFile(`${this.baseName()}.prg`, r.prg, PRG_FILTERS);
    if (path) toast(`Saved ${path.split(/[\\/]/).pop()} (${r.prg.length} bytes): it runs on any C64`);
  }

  /** Compiles the program and shows what it is made of: sizes, addresses, variables, what is never used. */
  private async report(): Promise<void> {
    clearTimeout(this.checkTimer);
    await this.loadIncludes(true);
    let r = this.check();
    if (r) r = compileProject(this.proj, { files: this.files, missing: this.missing, report: true });
    const say = (p: Problem) => `${this.where(p)}: ${p.msg}`;
    const about = { name: this.isProject ? this.proj.name : this.baseName(), path: this.app.settings.ub.path, date: new Date(), version: __APP_VERSION__,
      machine: `${this.app.ultimateMode ? 'C64 Ultimate' : 'regular C64'}, ${this.app.settings.machine.video}`,
      errors: this.problems.filter((p) => p.kind === 'err').map(say), warnings: this.problems.filter((p) => p.kind === 'warn').map(say) };
    const text = compileReport(r, about);
    const close = () => { back.remove(); this.edit.focus(); };
    const save = async () => {
      try {
        const p = await window.host.saveFile(`${this.baseName()}-report.txt`, new TextEncoder().encode(text), [{ name: 'Text', extensions: ['txt'] }]);
        if (p) toast(`Saved ${p.split(/[\\/]/).pop()}`);
      } catch (e) { toast('Could not save: ' + (e as Error).message, true, 5000); }
    };
    const page = h('pre', { class: 'ub-report', tabIndex: 0 }, text);
    const back = h('div', { class: 'modal-back' },
      h('div', { class: 'modal ub-report-box' },
        h('div', { class: 'modal-head' }, h('h2', {}, 'Compile report'), btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: close })),
        page,
        h('div', { class: 'modal-foot' },
          btn('Copy', { onClick: () => { void navigator.clipboard.writeText(text).then(() => toast('Report copied'), () => toast('Could not copy it', true)); } }),
          btn('Save…', { icon: 'save', onClick: () => void save() }),
          btn('Close', { cls: 'primary', onClick: close }))));
    back.addEventListener('close', close);
    document.body.append(back);
    page.focus();
  }

  // ------------------------------------------------------------ picture editors
  private drawTarget(): DrawTarget | null { return drawTargetAt(this.ta.value.split('\n'), this.cursorLine() - 1); }

  /** The Draw button follows the cursor: a sprite define block, or an include charset line. */
  private updateDraw(): void {
    const t = this.ta ? this.drawTarget() : null;
    this.drawBtn.hidden = !t;
    if (!t) return;
    const label = t.kind === 'sprite' ? `Draw frame ${t.frame}` : 'Edit character set';
    if (this.drawBtn.lastChild) this.drawBtn.lastChild.textContent = label;
    this.drawBtn.dataset.tip = t.kind === 'sprite' ? 'Draw this sprite frame with the mouse; the rows go back into the program' : `Open ${t.path} in the character set editor`;
  }

  private async draw(): Promise<void> {
    const t = this.drawTarget();
    if (!t) return;
    if (t.kind === 'sprite') {
      const rows = await editSpriteFrame(this.app, Number(t.frame) || 0, t.rows);
      if (rows) this.replaceLines(t.first, t.end, rows.map((r) => t.indent + r));
      return;
    }
    await this.openCharset(t.path, t.line);
  }

  /** Replace lines [from, to) of the script being edited, as one step the textarea's undo can take back. */
  private replaceLines(from: number, to: number, lines: string[]): void {
    const ta = this.ta, all = ta.value.split('\n');
    const start = all.slice(0, from).reduce((n, l) => n + l.length + 1, 0);
    const end = all.slice(0, to).reduce((n, l) => n + l.length + 1, 0);
    // after a last line with no line end, the new lines bring their own
    const text = lines.length ? (from >= all.length ? '\n' + lines.join('\n') : lines.join('\n') + '\n') : '';
    ta.focus();
    ta.setSelectionRange(start, end);
    if (!(text ? document.execCommand('insertText', false, text) : document.execCommand('delete'))) { ta.setRangeText(text, start, end, 'end'); this.changed(); }
  }

  /** Where an included file lives on disk ('' when the program isn't saved and the path is relative). */
  private async hostPathOf(p: string): Promise<string> {
    if (/^([a-z]:)?[\\/]/i.test(p)) return p;
    const s = this.app.settings.ub;
    return s.path ? window.host.joinPath(await window.host.dirname(s.path), p) : '';
  }

  /** How the program should name a file: from the program's folder when it's in there, else the whole path. */
  private async includeName(file: string): Promise<string> {
    const dir = await this.home();
    return (dir && pathInside(file, dir)) || file.replace(/\\/g, '/');
  }

  private async writeCharset(f: CharsetFile, saveAs: boolean): Promise<string> {
    const bytes = f.header ? new Uint8Array([...f.header, ...f.data]) : f.data.slice();
    try {
      if (!saveAs && f.path) { await window.host.writeFile(f.path, bytes); return f.path; }
      return (await window.host.saveFile(f.path ? f.path.split(/[\\/]/).pop()! : f.name, bytes, CHARSET_FILTERS)) || '';
    } catch (e) {
      toast('Could not save the character set: ' + (e as Error).message, true, 5000);
      return '';
    }
  }

  /** A character set file changed: compile with the new one. */
  private reloadInclude(p: string): void {
    this.files.delete(p); this.tried.delete(p);
    void this.loadIncludes(false);
  }

  /** Open an included character set; saving puts it back in its file (and renames the include when it moved). */
  private async openCharset(p: string, line: number): Promise<void> {
    const hostPath = await this.hostPathOf(p);
    let bytes: Uint8Array | null = null;
    try { if (hostPath) bytes = await window.host.readFile(hostPath); } catch (e) {
      if (!notThere(e)) {
        toast(`Could not read ${p}: ${e}`, true, 5000);
        return;
      }
    }
    const bundled = !bytes ? EXAMPLE_FILES[p.split(/[\\/]/).pop()!] : undefined;
    const fresh = !bytes && !bundled;
    const source = bytes ?? bundled;
    const charset = source ? readCharset(source) : { data: this.app.c64.chargen.slice(0, 2048), header: /\.64c$/i.test(p) ? new Uint8Array([0x00, 0x30]) : null };
    if (!charset) {
      toast(`Cannot edit ${p}. Expected up to 256 characters of 8 bytes each, or 2050 bytes with a load address.`, true, 5000);
      return;
    }
    if (fresh) toast(`${p} isn't there yet: it starts as the C64's own letters`, false, 3500);
    const file: CharsetFile = { ...charset, path: bundled ? '' : hostPath, name: p.split(/[\\/]/).pop()! };
    let wrote = '';
    await editCharset(this.app, file, async (f, saveAs) => {
      const at = await this.writeCharset(f, saveAs || (!f.path && !hostPath));
      if (at) wrote = at;
      return at;
    });
    if (!wrote) return;
    // saved somewhere the include line doesn't point to: point it there
    const name = await this.includeName(wrote);
    if (wrote !== hostPath && name !== p) {
      const lines = this.ta.value.split('\n');
      const l = lines[line];
      if (l?.includes(`"${p}"`)) this.replaceLines(line, line + 1, [l.replace(`"${p}"`, `"${name}"`)]);
    }
    this.reloadInclude(p);
    this.reloadInclude(name);
  }

  /** Make a character set from the C64's own letters; when it's saved, include it in the program. */
  private async newCharset(): Promise<void> {
    const file: CharsetFile = { data: this.app.c64.chargen.slice(0, 2048), header: new Uint8Array([0x00, 0x30]), path: '', name: 'font.64c' };
    let wrote = '';
    await editCharset(this.app, file, async (f, saveAs) => {
      const at = await this.writeCharset(f, saveAs);
      if (at) wrote = at;
      return at;
    });
    if (!wrote) return;
    const name = await this.includeName(wrote);
    const text = this.allText();
    if (text.includes(`"${name}"`)) { this.reloadInclude(name); return; }
    let as = 'font';
    for (let k = 2; new RegExp(`\\bas\\s+${as}\\b`, 'i').test(text); k++) as = `font${k}`;
    const at = this.cursorLine() - 1;
    this.replaceLines(at, at, [`include charset "${name}" as ${as}`]);
    toast(`Added: include charset "${name}" as ${as}`, false, 3000);
  }

  // ------------------------------------------------------------ C64 Ultimate
  /** Compile and send the program to a real C64 Ultimate (Settings > Ultimate has its address), where it starts. */
  private async sendToUltimate(): Promise<void> {
    clearTimeout(this.checkTimer);
    if (this.folder?.assembled) { const b = await this.build(); if (b) await this.app.sendToUltimate({ name: b.name, data: b.prg }, ''); return; }
    if (this.folder && !(await this.saveFolder(true))) return;
    await this.loadIncludes(true);
    const r = this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (!r || err) { if (err) { toast(`${this.where(err)}: ${err.msg}`, true, 5000); this.jumpTo(err); } return; }
    this.keepVersion();
    await this.app.sendToUltimate({ name: `${this.baseName()}.prg`, data: r.prg },
      r.sid2 ? `. Its second SID is at ${hex4(r.sid2)}: the Ultimate needs one set there too` : '');
  }

  // ------------------------------------------------------------ palette
  /** The palette editor's colours as palette colour lines: over the block an earlier one made, or at the cursor's line. */
  putPalette(hex: string[]): void {
    if (!this.isOpen) this.toggle(true);
    const head = '// my palette (made in the palette editor; needs an Ultimate)';
    const names = Object.keys(COLOURS);
    const rows = hex.map((c, i) => `palette colour(C_${(names.find((n) => COLOURS[n] === i) ?? String(i)).toUpperCase()}) = ${[0, 2, 4].map((k) => parseInt(c.slice(k, k + 2), 16)).join(', ')}`);
    const ta = this.ta, lines = ta.value.split('\n');
    const at = lines.findIndex((l) => l.trim().startsWith('// my palette'));
    const first = at >= 0 ? at : this.cursorLine() - 1;
    let last = first;
    if (at >= 0) while (last + 1 < lines.length && /^\s*palette\s+colou?r\b/i.test(lines[last + 1])) last++;
    const indent = /^\s*/.exec(lines[first] ?? '')![0];
    const start = lines.slice(0, first).reduce((n, l) => n + l.length + 1, 0);
    const end = at >= 0 ? lines.slice(0, last + 1).reduce((n, l) => n + l.length + 1, 0) - 1 : start;
    const text = [head, ...rows].map((l) => indent + l).join('\n') + (at >= 0 ? '' : '\n');
    ta.focus();
    ta.setSelectionRange(start, end);
    this.insert(text);
    this.assist.switched();
    toast(at >= 0 ? 'The palette in your program is changed' : 'The palette is in your program: these colours show from this line on', false, 3500);
  }

  // ------------------------------------------------------------ C64 Dev Machine export
  /** The project file for the program in the editor, or null (with the mistake shown) when it doesn't compile. */
  async devMachineExport(): Promise<{ title: string; data: Uint8Array; summary: string } | null> {
    clearTimeout(this.checkTimer);
    await this.loadIncludes(true);
    this.check();
    const err = this.problems.find((p) => p.kind === 'err');
    if (err) { toast(`${this.where(err)}: ${err.msg}`, true, 5000); this.jumpTo(err); return null; }
    const title = this.isProject ? this.proj.name : this.baseName();
    try {
      const r = compileProject(this.proj, { files: this.files, missing: this.missing, source: true, devMachine: true });
      const out = devMachineProject(r, title);
      return { title, data: new TextEncoder().encode(JSON.stringify(out.project)), summary: out.summary };
    } catch (e) {
      toast('Could not make the Dev Machine project: ' + (e as Error).message, true, 6000);
      return null;
    }
  }

  /** The program as a C64 Dev Machine project: its assembly in code blocks, to carry on there. */
  private async exportDevMachine(): Promise<void> {
    const made = await this.devMachineExport();
    if (!made) return;
    const { title, data, summary } = made;
    try {
      const filename = title.replace(/[<>:"/\\|?*]/g, '_').trim() || 'program';
      const p = await window.host.saveFile(`${filename}.json`, data, [{ name: 'C64 Dev Machine project', extensions: ['json'] }]);
      if (p) toast(`Saved ${p.split(/[\\/]/).pop()} (${summary}). In the C64 Dev Machine: Load file (Ctrl+L)`, false, 7000);
    } catch (e) { toast('Could not save: ' + (e as Error).message, true, 5000); }
  }

  // ------------------------------------------------------------ Claude link (MCP)
  /** The editor's text, up to date with what's being typed. */
  private flush(): void { if (this.ta) this.proj.scripts[this.cur].text = this.ta.value; }

  private problemOut(p: Problem, proj = this.proj, project = this.isProject) {
    return { ...(project ? { script: proj.scripts[p.script]?.name } : {}), line: p.line, column: p.col, message: p.msg };
  }

  /** What's in the editor, for the Claude link. */
  mcpState() {
    this.flush();
    const s = this.app.settings.ub;
    return {
      ...(this.folder ? { project_folder: this.folder.root, main: this.folder.config.main, built_with: this.folder.assembled ? this.folder.config.assembler : 'EMUL8R BASIC', files: this.folder.files.map((x) => x.path).slice(0, 500) } : {}),
      kind: this.isProject ? 'project' : 'program', name: this.isProject ? this.proj.name : undefined,
      file: s.path || null, unsaved_work: this.hasUnsavedWork, editor_open: this.isOpen,
      start: this.isProject ? this.proj.scripts[this.proj.start]?.name : undefined,
      scripts: this.folder?.blank ? [] : this.proj.scripts.map((x) => ({ ...x })),
      problems: this.problems.map((p) => ({ kind: p.kind === 'err' ? 'error' : 'warning', ...this.problemOut(p) })),
    };
  }

  /** Everything needed to put the editor back as it was. */
  mcpSnapshot(): { proj: Project; isProject: boolean; path: string; saved: string; drafts: ReadonlyMap<string, string>; tabs?: string[]; active?: string; scratch?: number } {
    this.flush();
    const s = this.app.settings.ub;
    return { proj: { ...this.proj, scripts: this.proj.scripts.map((x) => ({ ...x })), todo: copyTodo(this.proj.todo ?? emptyTodo()) }, isProject: this.isProject, path: s.path, saved: s.saved, scratch: s.scratch, drafts: this.folder ? this.allDrafts() : new Map(this.drafts), tabs: this.folder ? [...this.folder.tabs] : undefined, active: this.folder?.active };
  }

  async mcpRestore(x: { proj: Project; isProject: boolean; path: string; saved: string; drafts: ReadonlyMap<string, string>; tabs?: string[]; active?: string; scratch?: number }): Promise<void> {
    if (x.tabs) { await this.openFolder(x.path, { drafts: x.drafts, tabs: x.tabs, active: x.active, todo: x.proj.todo }); return; }
    await this.replace(x.proj, x.isProject, x.path, 'the program from before', x.saved, false, x.drafts);
    if (!x.path && x.scratch !== undefined) { this.app.settings.ub.scratch = x.scratch; this.openHistory(); }
  }

  /** Put a program or project in the editor (the caller has checked for unsaved work). */
  async mcpWrite(p: Project, project: boolean): Promise<void> {
    this.setOpen(true, false);
    // Claude rewrites the program, not the user's tasks for it
    await this.replace(p.todo ? p : { ...p, todo: copyTodo(this.proj.todo ?? emptyTodo()) }, project, '', project ? `project ${p.name} from Claude` : 'a program from Claude', '', false);
  }

  /** Compile without running: the editor's program, or the one given. Included files are found as the editor finds them. */
  async mcpCompile(given?: { proj: Project; project: boolean }) {
    this.flush();
    if (!given && this.folder?.assembled) return { ok: false, error: { message: `This project is assembler (${this.folder.config.main}), not EMUL8R BASIC: ub_run builds and starts it` } };
    const proj = given?.proj ?? this.proj, project = given ? given.project : this.isProject;
    const files = new Map<string, Uint8Array>(), missing: string[] = [];
    for (let more = true; more;) {
      more = false;
      for (const { path: p } of neededFiles(proj.scripts.map((x) => x.text).join('\n'), files)) {
        if (files.has(p) || missing.includes(p)) continue;
        more = true;
        const d = this.files.get(p) ?? await this.readInclude(p);
        if (d) files.set(p, d); else missing.push(p);
      }
    }
    try {
      const r = compileProject(proj, { files, missing: this.missing });
      const warn = (w: UBError) => this.problemOut({ script: w.script ?? 0, line: w.line, col: w.col, msg: w.message, kind: 'warn' }, proj, project);
      return { ok: true, ...summary(r), warnings: r.warnings.map(warn), ...(missing.length ? { missing_files: missing } : {}) };
    } catch (e) {
      if (!(e instanceof UBError)) throw e;
      return { ok: false, error: this.problemOut({ script: e.script ?? 0, line: e.line, col: e.col, msg: e.message, kind: 'err' }, proj, project), ...(missing.length ? { missing_files: missing } : {}) };
    }
  }

  /** Run the editor's program, as the Run button does. */
  async mcpRun() {
    this.setOpen(true, false);
    const { result, problem } = await this.run();
    if (problem) return { started: false, error: problem.built ? { file: problem.inFile?.file, line: problem.inFile?.line, message: problem.msg } : this.problemOut(problem) };
    if (this.folder?.assembled && this.dbg) return { started: true, built: this.built };
    if (!result) return { started: false, error: { message: 'The program could not be compiled' } };
    return { started: true, ...summary(result), warnings: this.problems.filter((p) => p.kind === 'warn').map((p) => this.problemOut(p)) };
  }

  // ------------------------------------------------------------ go back
  private history = new UBHistory((e) => { if (!this.historyFailed) toast(`Could not keep this version for Go back: ${(e as Error).message ?? e}`, true, 6000); this.historyFailed = true; });
  private historyFailed = false;

  /** The versions of what's in the editor now. fresh: a new program without a file; carry: the same program under a new name. */
  private openHistory(fresh = false, carry = false): void {
    const s = this.app.settings.ub;
    if (fresh) s.scratch = ++s.scratchLast;
    void this.history.open(s.path || `not saved ${s.scratch}`, carry);
  }

  /** The program and the assembler files with it, as they are now. */
  private async sources(): Promise<Version['files']> {
    this.flush();
    const f = this.folder, out: Version['files'] = {};
    if (!f) {
      out[''] = this.isProject ? writeProject({ ...this.proj, todo: undefined }) : this.proj.scripts[0].text;
      for (const { path } of neededFiles(this.allText(), this.files)) if (isAsm(path)) { const d = this.drafts.get(path) ?? this.files.get(path); if (d !== undefined) out[path] = typeof d === 'string' ? d : decodeText(d); }
      return out;
    }
    if (!f.blank) for (const x of this.proj.scripts) out[`${x.name}.ub`] = x.text;
    for (const { path } of f.files.filter((x) => isAsm(x.path) && !x.path.startsWith(`${BUILD_DIR}/`))) {
      const d = this.drafts.get(path) ?? await window.host.readFile(f.abs(path)).then(decodeText, () => undefined);
      if (d !== undefined) out[path] = d;
    }
    return out;
  }

  /** It compiled: keep it in the list. */
  private keepVersion(): void {
    const at = Date.now();
    this.keeping = this.sources().then((files) => this.history.add({ at, ok: true, files }));
  }
  private keeping: Promise<void> = Promise.resolve();

  /** The Go back menu. */
  private versions(): HTMLElement[] {
    const box = h('div', {}), note = h('div', { class: 'ub-versions-note' });
    void (async () => {
      await this.keeping;
      const [list, now] = await Promise.all([this.history.ready(), this.sources()]);
      note.textContent = list.length ? `What you have now is kept in this list too. Your saved files change only when you save${this.folder ? ' or run' : ''}.`
        : 'Nothing to go back to yet. Each time this program compiles when you run, send or build it, it\'s kept here: the last 10 times.';
      const today = new Date().toDateString();
      box.replaceChildren(...list.map((v) => {
        const d = new Date(v.at), same = sameVersion(v, now), n = same ? 0 : linesApart(v.files, now);
        const it = menuItem('', () => { if (!same) void this.goBack(v); });
        const day = d.toDateString() === today ? 'today' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
        it.replaceChildren(h('span', { class: 'ub-version' + (v.ok ? '' : ' not') }, h('b', {}, `${v.ok ? 'COMPILE OK' : 'NOT COMPILED'}  ${d.toLocaleTimeString()}`),
          h('small', {}, `${day} \u00b7 ${same ? 'what you have now' : n ? `${n} line${n === 1 ? '' : 's'} different` : 'lines in another order'}`)));
        it.disabled = same;
        return it;
      }));
    })();
    return [h('div', { class: 'menu-title' }, 'Go back to'), box, note];
  }

  private async goBack(v: Version): Promise<void> {
    const f = this.folder, now = await this.sources();
    if (f !== this.folder) return;
    await this.history.add({ at: Date.now(), ok: false, files: now });
    if (f !== this.folder) return;
    clearTimeout(this.checkTimer);
    const gone: string[] = [];
    for (const [path, text] of Object.entries(v.files)) {
      if (!path || now[path] === text) continue;
      const i = f ? this.scriptAt(path) : -1;
      if (i >= 0) {
        const ta = this.tas[i], pos = Math.min(ta.selectionStart, text.length), top = ta.scrollTop;
        this.proj.scripts[i].text = ta.value = text;
        ta.setSelectionRange(pos, pos);
        ta.scrollTop = top;
        continue;
      }
      if (now[path] === undefined && f) { gone.push(path); continue; }
      if (f && !f.base.has(path)) f.base.set(path, now[path]);
      this.asm.reload(path, text);
      this.asmChanged(path, text, now[path] ?? '');
    }
    if (!f && v.files[''] !== now['']) {
      const text = v.files[''], pos = this.ta.selectionStart, top = this.ta.scrollTop, was = this.cur, todo = this.proj.todo;
      this.isProject = /^'[^\n]*\n@project /.test(text);
      this.proj = this.isProject ? { ...readProject(text), todo } : { name: 'program', start: 0, scripts: [{ name: 'main', text }], todo };
      this.cur = Math.min(was, this.proj.scripts.length - 1);
      this.showList();
      this.buildTextareas();
      if (this.cur === was) { const p = Math.min(pos, this.ta.value.length); this.ta.setSelectionRange(p, p); this.ta.scrollTop = top; }
    }
    await this.loadIncludes(false);
    this.store();
    this.check();
    this.updateDraw();
    this.edit.focus();
    const kept = this.history.list.some((x) => x.ok && sameVersion(x, now)) ? 'COMPILE OK' : 'NOT COMPILED';
    toast(`Back to ${new Date(v.at).toLocaleTimeString()}. What you had is in the list as ${kept}${gone.length ? `. Not in the project any more, so left out: ${gone.join(', ')}` : ''}`, false, 5000);
  }

  // ------------------------------------------------------------ files
  /** Ask before throwing away unsaved changes. */
  private async okToDiscard(): Promise<boolean> {
    const s = this.app.settings.ub;
    if (!this.hasUnsavedWork) return true;
    return new Promise<boolean>((resolve) => {
      const close = (v: boolean) => { back.remove(); this.edit.focus(); resolve(v); };
      const cancel = btn('Cancel', { onClick: () => close(false) });
      const what = this.isProject ? `The project ${this.proj.name}` : 'This program';
      const back = h('div', { class: 'modal-back' },
        h('div', { class: 'modal notice' },
          h('div', { class: 'modal-head' }, h('h2', {}, 'Unsaved changes'), btn('', { icon: 'close', cls: 'icon small', onClick: () => close(false) })),
          h('div', { class: 'modal-page' }, h('p', {}, this.drafts.size && !this.folder && !this.dirty ? `${[...this.drafts.keys()].map((p) => p.split('/').pop()).join(', ')} has changes that aren't saved.` : this.folder ? `Not saved yet in ${this.folder.config.name}: ${this.dirtyFiles().map((p) => (p === CONFIG ? 'the project\'s settings or to-do list' : p)).join(', ')}.` : s.path ? `${s.path.split(/[\\/]/).pop()} has changes that aren't saved.` : `${what} isn't saved in a file yet.`)),
          h('div', { class: 'modal-foot' },
            cancel,
            btn('Save first', { onClick: async () => { back.remove(); resolve(await this.save(false)); } }),
            btn("Don't save", { cls: 'primary', onClick: () => close(true) }))));
      back.addEventListener('close', () => close(false));
      document.body.append(back);
      cancel.focus();
    });
  }

  /** Edit something else: a program (one script) or a project. `saved` is the file's text when it came from one. */
  private async replace(p: Project, project: boolean, path: string, what: string, saved = '', ask = true, drafts: ReadonlyMap<string, string> = new Map(), folder: ProjectFolder | null = null): Promise<boolean> {
    if (ask && !(await this.okToDiscard())) return false;
    this.opening = false;
    this.closeAsm();
    this.asm.forget();
    this.asm.tabbed(!!folder);
    if (this.dbg) this.dropDebug();
    this.folder = folder;
    this.built = '';
    this.tabsEl.hidden = !folder;
    this.pane.classList.remove('no-file');
    const s = this.app.settings.ub;
    s.path = path;
    s.saved = saved;
    this.openHistory(!path);
    this.files.clear(); this.tried.clear(); this.missing.clear();
    this.drafts = new Map(drafts);
    this.closeAsm();
    this.isProject = project;
    this.proj = p;
    // a project opens at its start script
    this.cur = project ? p.start : 0;
    this.problems = [];
    this.lastGood = null;
    this.showList();
    this.buildTextareas();
    this.store();
    this.check();
    this.ta.focus();
    this.ta.setSelectionRange(0, 0);
    this.updateDraw();
    this.ta.scrollTop = 0;
    this.closeFind(false);
    if (!path) toast(`Opened ${what}`, false, 1500);
    return true;
  }

  private async openExample(ex: { name: string; text: string; project?: boolean }): Promise<void> {
    if (ex.project) await this.replace(readProject(ex.text), true, '', ex.name);
    else await this.replace({ name: 'program', start: 0, scripts: [{ name: 'main', text: ex.text }] }, false, '', ex.name);
  }

  private async open(): Promise<void> {
    if (!(await this.okToDiscard())) return;
    const s = this.app.settings.ub;
    const f = await window.host.openFile({ filters: UB_FILTERS, defaultPath: s.path || undefined });
    if (f) await this.load(f.path, f.data);
  }

  private async openPath(path: string): Promise<void> {
    if (!(await this.okToDiscard())) return;
    if (isConfigPath(path)) { await this.openFolder(path); return; }
    let data: Uint8Array;
    try { data = await window.host.readFile(path); } catch {
      toast(`Couldn't open ${path.split(/[\\/]/).pop()}: it isn't there any more`, true, 4000);
      const s = this.app.settings.ub;
      s.recent = s.recent.filter((r) => r !== path);
      this.app.persist();
      return;
    }
    await this.load(path, data);
  }

  /** Show a file just read (already asked about unsaved changes). */
  private async load(path: string, data: Uint8Array): Promise<void> {
    if (isConfigPath(path)) { await this.openFolder(path); return; }
    if (/\.(asm|s|a)$/i.test(path)) { await this.openAsmProject(path); return; }
    if (/\.json$/i.test(path)) { toast(`A project's file is called ${CONFIG}`, true, 4000); return; }
    const text = new TextDecoder().decode(data).replace(/\r\n/g, '\n');
    const name = path.split(/[\\/]/).pop()!;
    const isProject = name.toLowerCase().endsWith('.' + PROJECT_EXT) || /^'[^\n]*\n@project /.test(text);
    let p: Project;
    try {
      const one = splitTodo(text);
      p = isProject ? readProject(text) : { name: 'program', start: 0, scripts: [{ name: 'main', text: one.text }], todo: one.todo };
    } catch (e) { toast(`Couldn't open ${name}: ${(e as Error).message}`, true, 5000); return; }
    if (await this.replace(p, isProject, path, name, text, false)) this.remember(path);
  }

  private remember(path: string): void {
    const s = this.app.settings.ub;
    s.recent = [path, ...s.recent.filter((r) => r !== path)].slice(0, 8);
    this.app.persist();
  }

  /** Save (to the same file, or ask where). Returns false if cancelled or failed. */
  private async save(saveAs: boolean): Promise<boolean> {
    if (this.folder) return this.saveFolder();
    const s = this.app.settings.ub;
    const text = this.serialize();
    const data = new TextEncoder().encode(text);
    try {
      if (s.path && !saveAs) await window.host.writeFile(s.path, data);
      else {
        const base = s.path ? s.path.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '') : this.isProject ? this.proj.name.replace(/[^a-z0-9 _-]/gi, '').trim() || 'project' : 'program';
        const p = await window.host.saveFile(`${base}.${this.isProject ? PROJECT_EXT : 'ub'}`, data, this.isProject ? PROJECT_FILTERS : PROGRAM_FILTERS);
        if (!p) return false;
        s.path = p;
        this.openHistory(false, true);
        this.files.clear(); this.tried.clear(); this.missing.clear();
      }
    } catch (e) {
      toast('Could not save: ' + (e as Error).message, true, 5000);
      return false;
    }
    s.saved = text;
    this.remember(s.path);
    if (!(await this.saveDrafts())) return false;
    this.check();   // saved in a folder now: included files can be found
    toast(`Saved ${s.path.split(/[\\/]/).pop()}`, false, 1500);
    return true;
  }

  // ------------------------------------------------------------ project folders
  private configText(f: ProjectFolder): string { return writeConfig({ ...f.config, todo: this.proj.todo ?? emptyTodo() }); }
  private scriptAt(path: string): number { return this.folder?.blank ? -1 : this.proj.scripts.findIndex((x) => `${x.name}.ub`.toLowerCase() === path.toLowerCase()); }
  private textOf(path: string): string { return this.drafts.get(path) ?? this.proj.scripts[this.scriptAt(path)]?.text ?? ''; }

  /** The project's files with changes that aren't on disk yet. */
  private dirtyFiles(): string[] {
    const f = this.folder!;
    this.flush();
    const out = f.blank ? [] : this.proj.scripts.map((x) => `${x.name}.ub`).filter((p, i) => this.proj.scripts[i].text !== f.base.get(p));
    out.push(...this.drafts.keys());
    if (this.configText(f) !== f.saved) out.push(CONFIG);
    return out;
  }
  private fileDirty(path: string): boolean {
    if (this.drafts.has(path)) return true;
    const i = this.scriptAt(path);
    return i >= 0 && this.proj.scripts[i].text !== this.folder!.base.get(path);
  }
  private allDrafts(): Map<string, string> { return new Map(this.dirtyFiles().filter((p) => p !== CONFIG).map((p) => [p, this.textOf(p)])); }

  private fileMark(path: string): 'err' | 'warn' | undefined {
    const i = this.scriptAt(path), mine = this.problems.filter((p) => (p.inFile ? this.folder!.canon(p.inFile.file) === path : !p.built && p.script === i));
    return mine.find((p) => p.kind === 'err') ? 'err' : mine.length ? 'warn' : undefined;
  }

  private setActive(path: string): void {
    const f = this.folder!;
    f.active = path;
    if (path && !f.tabs.includes(path)) f.tabs.push(path);
    this.pane.classList.toggle('no-file', !path);
    this.drawTabs();
  }

  private drawTabs(): void {
    if (!this.folder) return;
    drawTabs(this.tabsEl, this.folder, { dirty: (p) => this.fileDirty(p), mark: (p) => this.fileMark(p), open: (p) => void this.openFile(p), close: (p) => void this.closeTab(p) });
  }

  private drawFolder(el: HTMLElement, f: ProjectFolder): void {
    const top = el.querySelector('.ub-tree')?.scrollTop ?? 0;
    el.hidden = false;
    this.sideEl.classList.remove('with-files');
    this.sideEl.classList.add('with-tree');
    this.pane.classList.toggle('assembled', f.assembled);
    this.mcBtn.hidden = f.assembled;
    this.sizeSide();
    el.textContent = '';
    drawTree(this.app, el, f, {
      dirty: (p) => this.fileDirty(p), mark: (p) => this.fileMark(p), open: (p) => void this.openFile(p), menu: (p, dir) => this.fileMenu(p, dir), redraw: () => this.drawList(),
      extra: () => [...(f.blank ? [] : this.proj.scripts.map((x) => `${x.name}.ub`)), ...this.drafts.keys()],
    });
    // files the program includes that aren't in the folder: linked ones, and missing ones
    if (!f.assembled && !f.blank) {
      const away = listAssets(this.proj.scripts.map((x) => x.text)).filter((a) => isFullPath(a.path) || !f.has(a.path));
      if (away.length) this.drawAssets(el, away);
    }
    const tree = el.querySelector('.ub-tree');
    if (tree) tree.scrollTop = top;
  }

  private fileMenu(path: string, dir: boolean): (HTMLElement | null)[] {
    const f = this.folder!, at = dir ? path : path.split('/').slice(0, -1).join('/');
    const source = !dir && (isBasic(path) || /\.(asm|s|a)$/i.test(path));
    const used = !dir && !f.assembled ? listAssets(this.proj.scripts.map((x) => x.text)).find((a) => f.canon(a.path) === path) : undefined;
    const item = menuItem;
    if (path === CONFIG) return [item('Project settings…', () => void this.settingsOfProject()), item('Show in its folder', () => void this.reveal(path))];
    return [
      source && path !== f.config.main ? item('Make it the main file', () => void this.setMain(path)) : null,
      !dir && RUNS.test(path) ? item('Run it on the C64', () => void this.app.openPath(f.abs(path), true)) : null,
      used ? item('Go to its include line', () => this.gotoAsset(used)) : null,
      used ? item('Take it out of the program', () => this.removeAsset(used)) : null,
      !dir && !used && !isBasic(path) && !f.assembled && !f.blank ? item('Include it in the program', () => void this.includeFile(path)) : null,
      dir ? null : h('hr'),
      item('New script (.ub)…', () => void this.newFile(at, 'ub')), item('New assembler file…', () => void this.newFile(at, 'asm')), item('New file…', () => void this.newFile(at, '')), item('New folder…', () => void this.newDir(at)),
      h('hr'),
      path ? item('Rename or move…', () => void this.renameFile(path)) : null,
      path ? item('Delete…', () => void this.deleteFile(path, dir)) : null,
      item(path ? 'Show in its folder' : 'Show the project folder', () => void this.reveal(path)),
      path ? null : item('Project settings…', () => void this.settingsOfProject()),
    ];
  }

  private async reveal(path: string): Promise<void> {
    try { await window.host.reveal(path ? this.folder!.abs(path) : this.folder!.abs(CONFIG)); } catch (e) { toast(`Could not show it: ${(e as Error).message ?? e}`, true, 4000); }
  }

  /** Show a file of the project: in a tab when it's text, in its editor when it has one. */
  private async openFile(path: string): Promise<void> {
    const f = this.folder!, i = this.scriptAt(path);
    if (i >= 0) { this.show(i); return; }
    if (path === CONFIG) { await this.settingsOfProject(); return; }
    if (this.drafts.has(path) || isAsm(path) || f.tabs.includes(path)) { await this.openAsm(path); return; }
    if (/\.(64c|chr)$/i.test(path)) { await this.openCharset(path, -1); f.redraw(path); await this.syncFolder(); return; }
    let data: Uint8Array;
    try { data = await window.host.readFile(f.abs(path)); } catch (e) { toast(`Can't read ${path}: ${(e as Error).message ?? e}`, true, 4000); return; }
    if (this.folder !== f) return;
    const k = detectAsset(path, data);
    if (looksText(data) && ('no' in k || !k.sure)) { await this.openAsm(path); return; }
    const size = `${data.length.toLocaleString('en')} bytes`;
    toast(RUNS.test(path) ? `${path}: ${size}. Right-click it to run it on the C64` : 'no' in k ? `${path}: ${size}` : `${path}: ${kindLabel(k.kind).toLowerCase()}, ${size}`, false, 3000);
  }

  private async closeTab(path: string): Promise<void> {
    const f = this.folder!, i = f.tabs.indexOf(path);
    if (i < 0 || (this.fileDirty(path) && !(await this.saveFolder(true, path)))) return;
    f.tabs = f.tabs.filter((p) => p !== path);
    if (f.active === path) {
      const next = f.tabs[Math.min(i, f.tabs.length - 1)];
      if (next) await this.openFile(next); else { this.closeAsm(); this.setActive(''); }
    }
    if (!isBasic(path)) this.asm.forget(path);
    this.drawTabs(); this.drawList(); this.store();
  }

  // ---- saving
  /** Write one source. When another program changed it since it was read, ask. */
  private async writeSource(f: ProjectFolder, path: string, text: string): Promise<boolean> {
    try {
      const old: Uint8Array | null = await window.host.readFile(f.abs(path)).catch((e: unknown) => { if (notThere(e)) return null; throw e; });
      const disk = old && decodeText(old), knew = f.base.get(path);
      // knew undefined: it had gone from the disk, and another program has put one there since
      if (disk !== null && disk !== knew && disk !== text) {
        const a = await choose(`${path} was changed by another program`, 'It isn\'t as it was when it was opened here, and it has changes here too. Keep yours (the other program\'s changes to this file go), or use what\'s on disk (yours go)?', [['disk', 'Use what\'s on disk'], ['mine', 'Keep mine']]);
        this.edit.focus();
        if (!a) return false;
        if (a === 'disk') { this.takeText(f, path, disk); return true; }
      }
      if (disk !== text) await window.host.writeFile(f.abs(path), encodeText(text, old));
    } catch (e) { toast(`Could not save ${path}: ${(e as Error).message ?? e}`, true, 6000); return false; }
    f.base.set(path, text);
    // typed in while it was being written: still not saved
    if (this.drafts.get(path) === text) this.drafts.delete(path);
    return true;
  }

  /** A file's text is now what's on disk. */
  private takeText(f: ProjectFolder, path: string, text: string): void {
    f.base.set(path, text);
    this.drafts.delete(path);
    const i = this.scriptAt(path);
    if (i < 0) { this.files.delete(path); this.asm.reload(path, text); return; }
    const ta = this.tas[i], top = ta.scrollTop, pos = Math.min(ta.selectionStart, text.length);
    this.proj.scripts[i].text = text;
    ta.value = text;
    ta.setSelectionRange(pos, pos);
    ta.scrollTop = top;
  }

  /** Save everything that changed (or one file). quiet: only speak when something goes wrong. */
  private async saveFolder(quiet = false, only = ''): Promise<boolean> {
    const f = this.folder!, list = this.dirtyFiles().filter((p) => p !== CONFIG && (!only || p === only));
    for (const p of list) if (!(await this.writeSource(f, p, this.textOf(p)))) return false;
    if (this.folder !== f) return false;
    if (!only && !(await this.saveConfig(f))) return false;
    if (list.length) await this.syncFolder();
    this.store();
    this.paint(); this.asmMarks(); this.drawTabs(); this.drawList();
    if (!quiet) toast(list.length ? `Saved ${list.length === 1 ? list[0] : `${list.length} files`}` : 'Everything is saved', false, 1500);
    return true;
  }

  private configTimer = 0;
  private configSoon(): void { clearTimeout(this.configTimer); const f = this.folder; if (f) this.configTimer = window.setTimeout(() => { if (this.folder === f) void this.saveConfig(f); }, 400); }
  private async saveConfig(f: ProjectFolder): Promise<boolean> {
    clearTimeout(this.configTimer);
    const text = this.configText(f);
    if (text === f.saved) return true;
    try { await window.host.writeFile(f.abs(CONFIG), new TextEncoder().encode(text)); } catch (e) { toast(`Could not save the project's settings: ${(e as Error).message ?? e}`, true, 6000); return false; }
    f.saved = text;
    this.store();
    return true;
  }

  // ---- what's on disk
  private syncing: Promise<void> = Promise.resolve();
  /** Read the folder again: new and removed files, and ones another program changed (never over changes made here). */
  private syncFolder(gone: (path: string) => boolean = () => false): Promise<void> {
    return this.syncing = this.syncing.then(() => this.readFolder(gone)).catch((e) => console.error(e));
  }
  private async readFolder(gone: (path: string) => boolean): Promise<void> {
    const f = this.folder;
    if (!f || this.opening || !(await f.scan())) return;
    const read = async (p: string) => { try { return decodeText(await window.host.readFile(f.abs(p))); } catch { return null; } };
    const scripts = await Promise.all(f.files.filter((x) => isBasic(x.path)).map(async (x) => [x.path, await read(x.path)] as const));
    const others = await Promise.all(f.tabs.filter((p) => !isBasic(p) && !this.drafts.has(p)).map(async (p) => [p, await read(p)] as const));
    const conf = await read(CONFIG);
    if (this.folder !== f) return;
    this.flush();
    const showing = f.blank ? '' : this.proj.scripts[this.cur].name.toLowerCase();
    type Item = { sc: Project['scripts'][number]; ta: HTMLTextAreaElement };
    const old: Item[] = f.blank ? [] : this.proj.scripts.map((sc, i) => ({ sc, ta: this.tas[i] })), next: Item[] = [];
    if (f.blank) this.tas[0]?.remove();
    for (const [path, text] of scripts) {
      const name = path.slice(0, -3), k = old.findIndex((o) => o.sc.name.toLowerCase() === name.toLowerCase());
      if (k >= 0) {
        const [o] = old.splice(k, 1), clean = o.sc.text === f.base.get(`${o.sc.name}.ub`);
        if (clean && text !== null) {
          if (o.sc.text !== text) { o.sc.text = text; o.ta.value = text; }
          f.base.set(path, text);
        }
        o.sc.name = name;
        next.push(o);
      } else if (text !== null) { next.push({ sc: { name, text }, ta: this.makeTextarea(text) }); f.base.set(path, text); }
    }
    for (const o of old) {
      const path = `${o.sc.name}.ub`;
      // removed by another program while it has changes here: kept, to be saved again
      if (!gone(path) && o.sc.text !== f.base.get(path)) { f.base.delete(path); next.push(o); } else { f.base.delete(path); o.ta.remove(); }
    }
    f.blank = !next.length;
    if (f.blank) next.push({ sc: { name: '', text: '' }, ta: this.makeTextarea('') });
    this.proj.scripts = next.map((x) => x.sc);
    this.tas = next.map((x) => x.ta);
    this.proj.start = Math.max(0, this.scriptAt(f.config.main));
    const at = this.proj.scripts.findIndex((x) => x.name.toLowerCase() === showing);
    this.cur = at >= 0 ? at : this.proj.start;
    this.tas.forEach((t, k) => { t.hidden = k !== this.cur; });
    for (const [p, text] of others) if (text !== null && !this.drafts.has(p) && text !== f.base.get(p)) this.takeText(f, p, text);
    // the project file, changed by hand or by another copy of the app
    if (conf !== null && this.configText(f) === f.saved) {
      try {
        const c = readConfig(conf), text = writeConfig(c);
        if (text !== f.saved) { f.config = c; f.saved = text; this.proj.todo = c.todo; this.proj.name = c.name; this.proj.start = Math.max(0, this.scriptAt(c.main)); this.showList(); }
      } catch { /* half written: what's here stays */ }
    }
    for (const p of [...this.drafts.keys()]) if (gone(p)) this.drafts.delete(p);
    f.tabs = f.tabs.filter((p) => isFullPath(p) || f.has(p) || this.fileDirty(p));
    this.tried.clear();
    this.assist.switched();
    if (f.active && !f.tabs.includes(f.active)) {
      const last = f.tabs[f.tabs.length - 1];
      if (last) await this.openFile(last); else { this.closeAsm(); this.setActive(''); }
    }
    this.store();
    this.check();
  }

  // ---- opening
  /** At the start: the folder project from last time, with what wasn't saved. */
  private async reopen(path: string): Promise<void> {
    const s = this.app.settings.ub, had = document.activeElement as HTMLElement | null;
    const ok = await this.openFolder(path, { drafts: this.drafts, tabs: [...s.tabs], active: s.tab, breaks: s.breaks, todo: undefined }).catch((e) => { console.error(e); return false; });
    if (!ok) { this.opening = false; await this.replace({ name: 'program', start: 0, scripts: [{ name: 'main', text: STARTER }] }, false, '', 'a new program', '', false); }
    if (had && had !== document.body) had.focus(); else (document.activeElement as HTMLElement | null)?.blur();
  }

  private async openFolder(path: string, o: { drafts?: ReadonlyMap<string, string>; tabs?: string[]; active?: string; breaks?: { path: string; lines: number[] }[]; todo?: Project['todo'] } = {}): Promise<boolean> {
    const root: string = await window.host.dirname(path), folder = root.split(/[\\/]/).filter(Boolean).pop() ?? root, unsaved = o.drafts?.size ?? 0;
    let config = newConfig(folder, '');
    try { config = readConfig(decodeText(await window.host.readFile(path))); } catch (e) {
      const why = notThere(e) ? 'its folder isn\'t there any more' : (e as Error).message ?? String(e);
      toast(`Couldn't open the project ${folder}: ${why}${unsaved ? '. Your changes that weren\'t saved are here' : ''}`, true, 6000);
      if (!unsaved) {
        const s = this.app.settings.ub;
        if (notThere(e)) { s.recent = s.recent.filter((r) => r !== path); this.app.persist(); }
        return false;
      }
    }
    const f = new ProjectFolder(root, config, writeConfig(config));
    await f.scan();
    const scripts: Project['scripts'] = [], drafts = new Map<string, string>();
    for (const x of f.files) {
      if (!isBasic(x.path)) continue;
      try { const text = decodeText(await window.host.readFile(f.abs(x.path))); f.base.set(x.path, text); scripts.push({ name: x.path.slice(0, -3), text }); } catch { toast(`Can't read ${x.path}`, true, 4000); }
    }
    for (const [p, text] of o.drafts ?? []) {
      if (!isBasic(p)) {
        drafts.set(p, text);
        try { f.base.set(p, decodeText(await window.host.readFile(f.abs(p)))); } catch { /* a new one, or it went */ }
        continue;
      }
      const sc = scripts.find((x) => `${x.name}.ub` === p);
      if (sc) sc.text = text; else scripts.push({ name: p.slice(0, -3), text });
    }
    if (!config.main) config.main = guessMain([...f.files.map((x) => x.path), ...(o.drafts?.keys() ?? [])], folder);
    f.blank = !scripts.length;
    if (f.blank) scripts.push({ name: '', text: '' });
    for (const b of Array.isArray(o.breaks) ? o.breaks : []) if (typeof b?.path === 'string' && Array.isArray(b.lines)) f.breaks.set(b.path, b.lines.filter((n) => Number.isInteger(n) && n > 0));
    const proj: Project = { name: config.name, start: Math.max(0, scripts.findIndex((x) => `${x.name}.ub`.toLowerCase() === config.main.toLowerCase())), scripts, todo: o.todo ?? config.todo };
    if (!(await this.replace(proj, true, path, config.name, f.saved, false, drafts, f))) return false;
    const there = (p: unknown): p is string => typeof p === 'string' && (f.has(p) || this.fileDirty(p));
    f.tabs = (o.tabs ?? []).filter(there);
    if (o.active === '' && !f.tabs.length) this.setActive('');
    else {
      const first = there(o.active) ? o.active : f.tabs[0] ?? (config.main && f.has(config.main) ? f.canon(config.main) : '');
      if (first) await this.openFile(first);
      else if (!f.blank) this.show(this.proj.start);
      else this.setActive('');
    }
    this.remember(path);
    this.store();
    this.check();
    return true;
  }

  /** An empty folder for a new project, or ''. */
  private async emptyDir(): Promise<string> {
    for (;;) {
      const dir: string | null = await window.host.chooseDir();
      if (!dir) return '';
      let list: unknown[];
      try { list = await window.host.listDir(dir); } catch (e) { toast(`Can't use that folder: ${(e as Error).message ?? e}`, true, 5000); return ''; }
      if (!list.length) return dir;
      if (!(await choose('That folder has files in it', 'A new project needs an empty folder, so nothing of yours is changed. To make a project of files you already have, use Open, Open a project folder.', [['again', 'Choose another…']]))) return '';
    }
  }
  private async writeAll(dir: string, files: Iterable<[string, Uint8Array]>): Promise<boolean> {
    const f = new ProjectFolder(dir, newConfig('', ''), '');
    try { for (const [p, d] of files) await window.host.writeFile(f.abs(p), d); return true; } catch (e) { toast(`Could not write the project: ${(e as Error).message ?? e}`, true, 6000); return false; }
  }
  private async newProject(): Promise<void> {
    if (!(await this.okToDiscard())) return;
    const t = await askTemplate(), dir = t && await this.emptyDir();
    if (!t || !dir) return;
    const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? 'project', enc = new TextEncoder();
    if (await this.writeAll(dir, Object.entries(templateFiles(t, name)).map(([p, text]) => [p, enc.encode(text)] as [string, Uint8Array]))) await this.openFolder(await window.host.joinPath(dir, CONFIG));
  }

  /** Open a folder: a project, or one with sources that becomes one. */
  private async openDir(): Promise<void> {
    if (!(await this.okToDiscard())) return;
    const dir: string | null = await window.host.chooseDir();
    if (dir) await this.openAsProject(dir, '');
  }
  private async openAsmProject(path: string): Promise<void> { await this.openAsProject(await window.host.dirname(path), path.split(/[\\/]/).pop()!); }
  private async openAsProject(dir: string, main: string): Promise<void> {
    const f = new ProjectFolder(dir, newConfig(dir.split(/[\\/]/).filter(Boolean).pop() ?? 'project', ''), '');
    if (!(await f.scan())) { toast(`Can't read ${dir}`, true, 4000); return; }
    const at: string = await window.host.joinPath(dir, CONFIG);
    if (!f.has(CONFIG)) {
      const list = f.files.map((x) => x.path).filter((p) => isBasic(p) || /\.(asm|s|a)$/i.test(p));
      if (!list.length) { toast(`${f.name} has no .ub or .asm files in it. For a new project, use New, New project`, true, 6000); return; }
      f.config.main = await askMain(f.name, list, f.canon(main) || guessMain(list, f.name));
      if (!f.config.main || !(await this.writeAll(dir, [[CONFIG, new TextEncoder().encode(writeConfig(f.config))]]))) return;
    }
    if (await this.openFolder(at) && main && this.folder!.has(main)) await this.openFile(this.folder!.canon(main));
  }

  /** This program (or project in one file) as a project folder. The .ub or .ubp stays as it is. */
  private async convert(): Promise<void> {
    const dir = await this.emptyDir();
    if (!dir) return;
    this.flush();
    await this.loadIncludes(true);
    const enc = new TextEncoder(), out = new Map<string, Uint8Array>(), left: string[] = [];
    const at = (i: number) => (this.isProject ? `${this.proj.scripts[i].folder ? this.proj.scripts[i].folder!.replace(/[<>:"/\\|?*]/g, '_') + '/' : ''}${this.proj.scripts[i].name}` : 'main') + '.ub';
    this.proj.scripts.forEach((x, i) => out.set(at(i), enc.encode(x.text)));
    for (const { path: p } of neededFiles(this.allText(), this.files)) {
      if (isFullPath(p)) continue;   // a linked file stays linked
      const d = this.files.get(p);
      if (d && !p.startsWith('..')) out.set(pathFrom('', p), d); else left.push(p);
    }
    const c = newConfig(this.isProject ? this.proj.name : this.baseName(), at(this.proj.start));
    c.todo = copyTodo(this.proj.todo ?? emptyTodo());
    out.set(CONFIG, enc.encode(writeConfig(c)));
    if (!(await this.writeAll(dir, out)) || !(await this.openFolder(await window.host.joinPath(dir, CONFIG)))) return;
    toast(left.length ? `The project is in its folder now, except files that couldn't be copied: ${left.join(', ')}` : 'The project is in its folder now. The file it came from is still there, as it was', !!left.length, 7000);
  }

  // ---- changing what's in it
  private async newFile(dir: string, kind: 'ub' | 'asm' | ''): Promise<void> {
    const f = this.folder!, pre = dir ? `${dir}/` : '';
    let name = kind === 'ub' ? 'script' : kind === 'asm' ? 'code' : 'notes.txt';
    if (kind) { let k = 1; while (f.has(`${pre}${name}${k > 1 ? k : ''}.${kind}`)) k++; name += `${k > 1 ? k : ''}.${kind}`; }
    let path = (await this.ask(kind === 'ub' ? 'New script' : kind === 'asm' ? 'New assembler file' : 'New file', 'Its name in the project\'s folder. sprites/ship.asm would put it in a folder called sprites.', 'Name', pre + name, true)).replace(/\\/g, '/');
    if (!path || this.folder !== f) return;
    if (kind && !new RegExp(`\\.${kind === 'asm' ? '(asm|s|a|inc)' : 'ub'}$`, 'i').test(path)) path += `.${kind}`;
    const why = badFileName(path) ?? (f.has(path) ? `There's already a ${path}` : null);
    if (why) { toast(why, true, 4000); return; }
    const text = kind === 'ub' ? "' Procedures and functions here can be used from every script.\n\n" : kind === 'asm' ? (f.assembled || f.blank ? `// ${path.split('/').pop()}\n\n` : NEW_ASM) : '';
    if (!(await this.writeAll(f.root, [[path, new TextEncoder().encode(text)]]))) return;
    await this.syncFolder();
    if (kind === 'asm' && !f.assembled && !f.blank) this.includeAsset('asm', path, {});
    await this.openFile(path);
  }

  private async newDir(dir: string): Promise<void> {
    const f = this.folder!, path = (await this.ask('New folder', 'Its name in the project\'s folder.', 'Name', dir ? `${dir}/` : '', true)).replace(/\\/g, '/').replace(/\/+$/, '');
    if (!path || path === dir) return;
    const why = badFileName(path) ?? (f.has(path) ? `There's already a ${path}` : null);
    if (why) { toast(why, true, 4000); return; }
    try { await window.host.makeDir(f.abs(path)); } catch (e) { toast(`Could not make it: ${(e as Error).message ?? e}`, true, 5000); }
    await this.syncFolder();
  }

  private async renameFile(path: string): Promise<void> {
    const f = this.folder!;
    const to = (await this.ask(`Rename ${path.split('/').pop()}`, 'Its new name, from the project\'s folder. Putting a folder in front moves it there.', 'Name', path, true)).replace(/\\/g, '/').replace(/\/+$/, '');
    if (!to || to === path || this.folder !== f) return;
    const why = badFileName(to) ?? (to.toLowerCase().startsWith(path.toLowerCase() + '/') ? 'A folder can\'t go inside itself' : null);
    if (why) { toast(why, true, 4000); return; }
    if (!(await this.saveFolder(true))) return;
    try { await window.host.renamePath(f.abs(path), f.abs(to)); } catch (e) { toast(`Could not rename it: ${(e as Error).message ?? e}`, true, 5000); return; }
    const now = (p: string) => (p === path ? to : p.startsWith(path + '/') ? to + p.slice(path.length) : p);
    const active = now(f.active);
    f.config.main = now(f.config.main);
    // include lines follow the file
    if (!f.blank) for (const a of listAssets(this.proj.scripts.map((x) => x.text))) { const p = f.canon(a.path); if (now(p) !== p) this.setAssetPath(a, now(p)); }
    this.proj.scripts.forEach((sc) => {
      const p = `${sc.name}.ub`, q = now(p);
      if (q === p || !isBasic(q)) return;
      const was = f.base.get(p);
      f.base.delete(p);
      if (was !== undefined) f.base.set(q, was);
      sc.name = q.slice(0, -3);
    });
    for (const p of f.tabs) if (now(p) !== p && !isBasic(p)) { this.asm.forget(p); this.files.delete(p); f.base.delete(p); }
    f.tabs = f.tabs.map(now);
    f.active = active;
    f.breaks = new Map([...f.breaks].map(([p, l]) => [now(p), l]));
    await this.saveConfig(f);
    await this.syncFolder();
    if (active && f.tabs.includes(active)) await this.openFile(active);
    await this.saveFolder(true);   // the include lines that changed
    if (f.assembled) toast(`Renamed. Sources that import ${path} need its new name`, false, 4000);
  }

  private async deleteFile(path: string, dir: boolean): Promise<void> {
    const f = this.folder!, n = dir ? f.files.filter((x) => x.path.startsWith(path + '/')).length : 0;
    if (!(await this.confirm(`Delete ${path}?`, `${dir ? `The folder and ${n === 1 ? 'the file' : `the ${n} files`} in it go` : 'It goes'} to the ${navigator.userAgent.includes('Windows') ? 'Recycle Bin' : 'Trash'}, so you can get ${dir ? 'them' : 'it'} back.`, 'Delete'))) return;
    try { await window.host.trashPath(f.abs(path)); } catch (e) { toast(`Could not delete it: ${(e as Error).message ?? e}`, true, 5000); return; }
    const gone = (p: string) => p === path || p.startsWith(path + '/');
    for (const p of f.tabs) if (gone(p) && !isBasic(p) && p !== f.active) this.asm.forget(p);
    for (const p of [...this.drafts.keys()]) if (gone(p)) this.drafts.delete(p);
    f.breaks = new Map([...f.breaks].filter(([p]) => !gone(p)));
    if (gone(f.config.main)) { f.config.main = ''; void this.saveConfig(f); }
    await this.syncFolder(gone);
  }

  private async setMain(path: string): Promise<void> {
    const f = this.folder!;
    f.config.main = path;
    this.proj.start = Math.max(0, this.scriptAt(path));
    this.problems = []; this.built = '';
    await this.saveConfig(f);
    this.check();
    toast(`${path} is the main file: Run starts it`, false, 2500);
  }

  private async includeFile(path: string): Promise<void> {
    const f = this.folder!;
    try { await this.addAsset({ name: path.split('/').pop()!, path: f.abs(path), data: await window.host.readFile(f.abs(path)) }); } catch (e) { toast(`Can't read ${path}: ${(e as Error).message ?? e}`, true, 4000); }
  }
  private async copyIn(files: PickedFile[], dir: string): Promise<void> {
    void dir;
    const got: string[] = [];
    for (const x of files) { const p = await this.placeFile(x, 'copy'); if (!p) break; got.push(p); }
    await this.syncFolder();
    if (got.length) toast(`In the project's folder: ${got.join(', ')}`, false, 3000);
  }

  private async settingsOfProject(): Promise<void> {
    const f = this.folder!;
    if (!(await projectSettings(this.app, f)) || this.folder !== f) return;
    this.proj.name = f.config.name;
    this.proj.start = Math.max(0, this.scriptAt(f.config.main));
    this.problems = []; this.built = '';
    await this.saveConfig(f);
    this.check();
  }

  // ------------------------------------------------------------ building with an assembler
  /** Build the project with KickAssembler. Null when it couldn't be (the mistakes are shown). */
  private async build(): Promise<{ name: string; prg: Uint8Array; info: DebugInfo } | null> {
    const f = this.folder!, c = f.config, t = this.app.settings.tools;
    if (this.building || !(await this.saveFolder(true))) return null;
    if (c.assembler !== 'kickass') { toast(`This project is built with ${c.assembler}, which this version of C64EMUL8R can't use yet`, true, 6000); return null; }
    if (!f.has(c.main)) { toast(`The main file, ${c.main}, isn't in the project's folder`, true, 5000); return null; }
    const bad = badKickOption(c.args);
    if (bad) { this.problems = [{ script: 0, line: 0, col: 0, msg: `Project settings, extra options: ${bad}`, kind: 'err', built: true }]; this.check(); toast(bad, true, 6000); return null; }
    if (!t.kickass && !(await setupKick(this.app))) return null;
    const name = prgName(c.main), prg = f.abs(`${BUILD_DIR}/${name}`);
    this.building = true;
    this.showProblems(null);
    let said = '', code = 0, ms = 0, retry = '';
    try {
      await window.host.makeDir(f.abs(BUILD_DIR));
      const r = await window.host.runTool(t.java || 'java', kickCommand({ jar: t.kickass, main: f.abs(c.main), build: f.abs(BUILD_DIR), prg, args: c.args, libdir: (p) => f.abs(p) }), f.root, 120000);
      said = decodeText(r.output); code = r.code; ms = r.ms;
      if (/unable to access jarfile/i.test(said)) retry = 'KickAss.jar isn\'t where it was. Choose it again.';
      else if (/unable to locate a java|no java runtime/i.test(said)) retry = 'Java isn\'t installed. Get Java, then try again.';
    } catch (e) {
      if (/wasn't found/i.test(String(e))) retry = 'Java isn\'t installed, or can\'t be found. Get Java, or choose its java program.';
      else { said = `Error: ${(e as Error).message ?? e}`; code = 1; }
    } finally { this.building = false; }
    if (this.folder !== f) return null;
    if (retry) { this.showProblems(null); return (await setupKick(this.app, retry)) && this.folder === f ? this.build() : null; }
    this.app.debugger.log(said.trim());
    this.problems = kickMessages(said, code, f.root, c.main).map((m) => ({ script: 0, line: m.at?.line ?? 0, col: m.at?.col ?? 0, msg: m.msg, kind: m.kind, built: true, ...(m.at ? { inFile: { ...m.at, file: f.canon(m.at.file), msg: m.msg } } : {}) }));
    const err = this.problems.find((p) => p.kind === 'err');
    let out: { name: string; prg: Uint8Array; info: DebugInfo } | null = null;
    this.built = '';
    if (!err) {
      try {
        // a source can make only other files (.file, .segment outPrg=...): an older program must not run in its place
        if (!kickWrote(said, prg)) throw new Error('it made no program of its own');
        const data: Uint8Array = await window.host.readFile(prg);
        const dbg = await window.host.readFile(prg.replace(/prg$/, 'dbg')).then(decodeText, () => '');
        if (data.length < 3) throw new Error('the program it made is empty');
        out = { name, prg: data, info: readDbg(dbg, f.root, c.main) };
        const load = data[0] | data[1] << 8;
        this.built = `✓ Built ${name} in ${(ms / 1000).toFixed(1)} s · ${(data.length - 2).toLocaleString('en')} bytes at ${hex4(load)}-${hex4(load + data.length - 3)}`;
      } catch (e) { this.problems.push({ script: 0, line: 0, col: 0, msg: `KickAssembler finished, but ${(e as Error).message ?? e}`, kind: 'err', built: true }); }
    }
    if (out) this.keepVersion();
    void this.syncFolder();
    this.check();
    const first = this.problems.find((p) => p.kind === 'err');
    if (first) { toast(first.inFile ? `${first.inFile.file}, line ${first.inFile.line}: ${first.msg}` : first.msg, true, 5000); this.jumpTo(first); void this.offerComments(f); }
    return out;
  }

  /** Mistakes on lines with ; comments (as other assemblers have them): offer to make them //. */
  private async offerComments(f: ProjectFolder): Promise<void> {
    const paths = [...new Set(this.problems.flatMap((p) => (p.kind === 'err' && p.inFile ? [p.inFile] : [])).filter((at) => {
      const l = this.drafts.get(at.file) ?? f.base.get(at.file);
      return l !== undefined && kickComments(l).lines.includes(at.line);
    }).map((at) => at.file))];
    if (!paths.length || document.querySelector('.modal-back:not(.aside)')) return;
    const a = await choose('Comments that start with ;', `KickAssembler's comments start with //, and ${paths.join(', ')} ${paths.length === 1 ? 'has' : 'have'} comments that start with ;. Change them to //?`, [['yes', 'Change them']]);
    if (this.folder !== f) return;
    if (a) for (const path of paths) {
      const was = this.drafts.get(path) ?? f.base.get(path);
      if (was === undefined) continue;
      const { text } = kickComments(was);
      this.asm.reload(path, text);
      this.asmChanged(path, text, was);
    }
    if (a) { this.problems = []; this.check(); toast('Changed. Run it again', false, 3000); }
    this.edit.focus();
  }

  private async runBuilt(): Promise<{ problem?: Problem }> {
    const f = this.folder!, b = await this.build();
    if (!b) return { problem: this.problems.find((p) => p.kind === 'err') };
    await this.app.attach(b.name, b.prg, true, undefined, undefined, undefined, {
      machine: f.config.machine, direct: startAddress(b.prg, b.info.labels),
      // also when the C64 is rebooted: it's the same program
      started: () => {
        this.dropDebug();
        this.dbg = b.info;
        this.app.addProgramSymbols(b.info.labels);
        this.applyBreaks();
      },
    });
    document.getElementById('screen-wrap')?.focus();
    return {};
  }

  private toggleBreak(path: string, line: number): void {
    const f = this.folder!, now = f.breaks.get(path) ?? [];
    const next = now.includes(line) ? now.filter((l) => l !== line) : [...now, line].sort((a, b) => a - b);
    if (next.length) f.breaks.set(path, next); else f.breaks.delete(path);
    this.asm.paint();
    this.store();
    if (this.dbg) this.applyBreaks();
  }

  /** The breakpoint lines (and the source's own .break lines) as breakpoints in the running program. */
  private applyBreaks(): void {
    const c = this.app.c64, d = this.dbg!;
    for (const id of this.dbgIds) c.removeBreakpoint(id);
    this.dbgIds = []; this.bpAt.clear();
    const put = (addr: number, file: string, line: number, condition?: string) => {
      if (this.bpAt.has(addr)) return;
      this.dbgIds.push(c.addBreakpoint('exec', addr, addr, condition).id);
      this.bpAt.set(addr, { file, line });
    };
    for (const [path, lines] of this.folder?.breaks ?? []) for (const l of lines) { const at = lineAddresses(d, path, l); for (const a of at?.addrs.slice(0, 200) ?? []) put(a, path, at!.line); }
    for (const b of d.breaks) { const s = sourceAt(d, b.addr); if (s) put(b.addr, s.file, s.line, b.condition && !C64.conditionError(b.condition) ? b.condition : undefined); }
    this.app.debugger.refresh(true);
  }

  /** The C64 stopped at an address (or goes on: -1): show the source line it's on, when it has one. */
  stoppedAt(addr: number): void {
    const s = addr >= 0 && this.dbg && this.folder ? sourceAt(this.dbg, addr) : undefined;
    this.stop = s ? { file: this.folder!.canon(s.file), line: s.line } : null;
    if (s && this.isOpen && !(this.asm.isOpen && this.asm.path === this.stop!.file)) { void this.openAsm(this.stop!.file, undefined, false); return; }
    if (this.asm?.ta) this.asm.stoppedAt(this.stop?.file === this.asm.path ? this.stop.line : 0);
  }

  // ------------------------------------------------------------ keys
  private onKey(e: KeyboardEvent): void {
    // F-keys (pause, step, debugger) stay global; everything else belongs to the editor
    // a box is open over the editor (settings, a question): keys are for that, and Esc closes it (App.onKey)
    if (document.querySelector('.modal-back:not(.aside)')) { e.preventDefault(); return; }
    if (this.assist.onKey(e)) { e.stopPropagation(); return; }
    if (/^F\d+$/.test(e.key) && e.key !== 'F5' && e.key !== 'F3') return;
    e.stopPropagation();
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;   // AltGr is Ctrl+Alt: it types characters
    if (ctrl && e.shiftKey && (e.key === 'Enter' || e.code === 'KeyU')) { e.preventDefault(); void this.sendToUltimate(); return; }
    if (ctrl && (e.code === 'KeyF' || e.code === 'KeyH')) { e.preventDefault(); this.openFind(e.code === 'KeyH'); return; }
    if (e.key === 'F3') { e.preventDefault(); if (this.findIn.value) this.findNext(e.shiftKey ? -1 : 1); else this.openFind(false); return; }
    if (ctrl && (e.key === '/' || e.code === 'Slash')) { e.preventDefault(); this.toggleComment(); return; }
    if ((ctrl && e.key === 'Enter') || e.key === 'F5') { e.preventDefault(); void this.run(); return; }
    if (ctrl && e.code === 'KeyS') { e.preventDefault(); void this.save(e.shiftKey); return; }
    if (ctrl && e.code === 'KeyO') { e.preventDefault(); void this.open(); return; }
    if (ctrl && e.code === 'KeyP') { e.preventDefault(); this.quickOpen(); return; }
    if (ctrl && e.code === 'KeyE') { e.preventDefault(); if (e.shiftKey) this.toggleFull(); else this.toggle(false); return; }
    if (ctrl && e.code === 'KeyW' && this.folder) { e.preventDefault(); void this.closeTab(this.folder.active); return; }
    if (e.key === 'Escape') { e.preventDefault(); document.getElementById('screen-wrap')?.focus(); return; }
    if (e.key === 'Tab' && !ctrl && !e.altKey) { e.preventDefault(); this.indent(e.shiftKey); return; }
    if (e.key === 'Enter' && !ctrl && !e.altKey && !e.shiftKey) { e.preventDefault(); this.newline(); }
  }

  private insert(text: string): void {
    if (this.asm.isOpen) { this.asm.insert(text); return; }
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
    // next, end if, else...: back out to where the block started
    const want = pos === this.ta.selectionEnd && indent ? closingIndent(v.slice(0, lineStart).split('\n').slice(0, -1), line) : null;
    if (want !== null && want.length < indent.length) {
      const text = want + line.trimStart();
      this.ta.setSelectionRange(lineStart, pos);
      this.insert(text + '\n' + want + (opensBlock(line) ? '  ' : ''));
      return;
    }
    if (opensBlock(line)) indent += '  ';
    this.insert('\n' + indent);
  }

  /** Ctrl+/: make the selected lines comments, or bring them back. */
  private toggleComment(): void {
    const ta = this.ta, v = ta.value;
    const a = ta.selectionStart;
    let b = ta.selectionEnd;
    if (b > a && v[b - 1] === '\n') b--;
    const start = v.lastIndexOf('\n', a - 1) + 1;
    const end = v.indexOf('\n', b) < 0 ? v.length : v.indexOf('\n', b);
    const lines = v.slice(start, end).split('\n');
    const full = lines.filter((l) => l.trim());
    if (!full.length) return;
    const off = full.every((l) => /^\s*('|\/\/)/.test(l));
    const by = Math.min(...full.map((l) => /^\s*/.exec(l)![0].length));
    // "//" is a comment everywhere, also in asm and sprite define blocks (a ' is not in asm)
    const text = lines.map((l) => (!l.trim() ? l : off ? l.replace(/^(\s*)('|\/\/) ?/, '$1') : `${l.slice(0, by)}// ${l.slice(by)}`)).join('\n');
    ta.setSelectionRange(start, end);
    this.insert(text);
    if (lines.length > 1) ta.setSelectionRange(start, start + text.length);
    else { const at = Math.max(start, a + text.length - (end - start)); ta.setSelectionRange(at, at); }
  }

  // ------------------------------------------------------------ find and replace
  private findBar(): HTMLElement {
    const input = (placeholder: string) => h('input', { type: 'text', class: 'ub-find-in', placeholder, spellcheck: 'false', 'aria-label': placeholder }) as HTMLInputElement;
    this.findIn = input('Find');
    this.replaceIn = input('Replace with');
    this.findCount = h('span', { class: 'ub-find-count' });
    this.findEl = h('div', { class: 'ub-find', hidden: true }, this.findIn, this.findCount,
      btn('Previous', { cls: 'small', title: 'Previous (Shift+Enter or Shift+F3)', onClick: () => this.findNext(-1) }),
      btn('Next', { cls: 'small', title: 'Next (Enter or F3)', onClick: () => this.findNext(1) }),
      this.replaceIn,
      btn('Replace', { cls: 'small', title: 'Replace this one and go to the next (Enter)', onClick: () => this.replaceOne() }),
      btn('All', { cls: 'small', title: 'Replace all of them in this script (Ctrl+Z undoes it)', onClick: () => this.replaceAll() }),
      h('span', { class: 'tb-spacer' }),
      btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: () => this.closeFind() }));
    this.findIn.addEventListener('input', () => {
      this.edit.setSelectionRange(this.edit.selectionStart, this.edit.selectionStart);
      this.findNext(1);
    });
    this.findEl.addEventListener('keydown', (e) => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeFind(); return; }
      if (e.key === 'F3') { e.preventDefault(); e.stopPropagation(); this.findNext(e.shiftKey ? -1 : 1); return; }
      if (/^F\d+$/.test(e.key)) return;
      e.stopPropagation();
      if (ctrl && (e.code === 'KeyF' || e.code === 'KeyH')) { e.preventDefault(); (e.code === 'KeyF' ? this.findIn : this.replaceIn).select(); return; }
      if (e.key === 'Enter' && e.target === this.findIn) { e.preventDefault(); this.findNext(e.shiftKey ? -1 : 1); }
      if (e.key === 'Enter' && e.target === this.replaceIn) { e.preventDefault(); this.replaceOne(); }
    });
    this.findEl.addEventListener('keyup', (e) => { if (!/^F\d+$/.test(e.key)) e.stopPropagation(); });
    return this.findEl;
  }

  /** Ctrl+F / Ctrl+H: look for what is selected, or what was looked for last. */
  private openFind(replace: boolean): void {
    const sel = this.edit.value.slice(this.edit.selectionStart, this.edit.selectionEnd);
    if (sel && !sel.includes('\n')) this.findIn.value = sel;
    this.findEl.hidden = false;
    this.countFound();
    const to = replace && this.findIn.value ? this.replaceIn : this.findIn;
    to.focus();
    to.select();
  }

  private closeFind(focus = true): void { this.findEl.hidden = true; this.markFound([]); if (focus) this.edit.focus(); }

  /** Which text is searched: the script showing, or -1 for an assembler file (searched on its own). */
  private get here(): number { return this.asm.isOpen ? -1 : this.cur; }

  /** Colour what was found in the text on the page (the selection doesn't show while the find box has the keyboard). */
  private markFound(all: { script: number; at: number }[]): void {
    if (!('highlights' in CSS)) return;   // an older web engine: the count and the scrolling still work
    CSS.highlights.delete('ub-found');
    CSS.highlights.delete('ub-found-now');
    const pre = this.asm.isOpen ? this.asm.page : this.pre, [top, bottom, first] = this.asm.isOpen ? this.asm.inView : [0, Infinity, 0];
    const mine = all.filter((m) => m.script === this.here && m.at >= top && m.at < bottom).slice(0, 2000), n = this.findIn.value.length;
    if (!mine.length) return;
    // the coloured text can have an extra space at the end of a line (a mistake there), so go line by line
    const starts = (t: string) => { const out = [0]; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) out.push(i + 1); return out; };
    const from = starts(this.edit.value), to = starts(pre.textContent ?? '');
    const nodes: { node: Text; at: number }[] = [];
    const walk = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let pos = 0;
    while (walk.nextNode()) { const node = walk.currentNode as Text; nodes.push({ node, at: pos }); pos += node.length; }
    let k = 0, line = 0;
    const place = (p: number): [Text, number] => {
      while (k + 1 < nodes.length && nodes[k + 1].at <= p) k++;
      return [nodes[k].node, Math.min(p - nodes[k].at, nodes[k].node.length)];
    };
    const found = new Highlight(), now = new Highlight();
    for (const m of mine) {
      while (line + 1 < from.length && from[line + 1] <= m.at) line++;
      const at = to[line - first] + m.at - from[line];
      const r = new Range();
      r.setStart(...place(at));
      r.setEnd(...place(at + n));
      (m.at === this.edit.selectionStart && this.edit.selectionEnd === m.at + n ? now : found).add(r);
    }
    CSS.highlights.set('ub-found', found);
    CSS.highlights.set('ub-found-now', now);
  }

  /** Where the text is, in every script in order. Capitals don't matter, as in the language. */
  private found(): { script: number; at: number }[] {
    const q = this.findIn.value.toLowerCase();
    const out: { script: number; at: number }[] = [];
    if (!q) return out;
    (this.asm.isOpen ? [this.asm.ta] : this.tas).forEach((t, k) => {
      const script = this.asm.isOpen ? -1 : k;
      const v = t.value.toLowerCase();
      for (let at = v.indexOf(q); at >= 0; at = v.indexOf(q, at + q.length)) out.push({ script, at });
    });
    return out;
  }

  private countFound(all = this.found()): void {
    const i = all.findIndex((m) => m.script === this.here && m.at === this.edit.selectionStart && this.edit.selectionEnd === m.at + this.findIn.value.length);
    this.findCount.textContent = !this.findIn.value ? '' : !all.length ? 'None' : i < 0 ? `${all.length} found` : `${i + 1} of ${all.length}`;
    this.markFound(all);
  }

  private findNext(dir: 1 | -1): void {
    const all = this.found();
    if (all.length) {
      const { selectionStart: a, selectionEnd: b } = this.edit, n = this.findIn.value.length;
      const m = dir > 0
        ? all.find((x) => x.script > this.here || (x.script === this.here && x.at >= b)) ?? all[0]
        : [...all].reverse().find((x) => x.script < this.here || (x.script === this.here && x.at + n <= a)) ?? all[all.length - 1];
      const back = document.activeElement as HTMLElement | null;
      if (m.script !== this.here) this.show(m.script, false);
      const line = this.edit.value.slice(0, m.at).split('\n').length;
      if (this.asm.isOpen) this.asm.goTo(line, 1); else this.goTo(line, 1);
      this.edit.setSelectionRange(m.at, m.at + n);
      // keep typing in the find box when that's where it came from
      if (back && this.findEl.contains(back)) back.focus();
    }
    this.countFound(all);
  }

  private replaceOne(): void {
    const { selectionStart: a, selectionEnd: b } = this.edit, q = this.findIn.value;
    if (!q) return;
    if (this.edit.value.slice(a, b).toLowerCase() === q.toLowerCase()) {
      this.edit.focus();
      this.insert(this.replaceIn.value);
      this.assist.switched();
    }
    this.findNext(1);
    this.replaceIn.focus();
  }

  private replaceAll(): void {
    const mine = this.found().filter((m) => m.script === this.here), n = this.findIn.value.length, v = this.edit.value;
    if (!mine.length) { this.countFound(); return; }
    let out = '', from = 0;
    for (const m of mine) { out += v.slice(from, m.at) + this.replaceIn.value; from = m.at + n; }
    out += v.slice(from);
    const top = this.edit.scrollTop;
    this.edit.focus();
    this.edit.setSelectionRange(0, v.length);
    this.insert(out);
    this.assist.switched();
    this.edit.setSelectionRange(0, 0);
    this.edit.scrollTop = top;
    this.replaceIn.focus();
    this.countFound();
    toast(`Replaced ${mine.length}${this.asm.isOpen ? ` in ${this.asm.path}` : this.isProject ? ` in ${this.proj.scripts[this.cur].name}` : ''}`, false, 2000);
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

/** PETSCII (as programs print it) to readable text */
function petsciiText(b: Uint8Array): string {
  let out = '';
  for (const c of b) out += c >= 0x20 && c < 0x60 ? String.fromCharCode(c) : c >= 0xc1 && c <= 0xda ? String.fromCharCode(c - 0x80) : c >= 0x61 && c <= 0x7a ? String.fromCharCode(c - 0x20) : '?';
  return out;
}
