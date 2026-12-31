// EMUL8R BASIC code generator: program tree -> 6510 machine code (.prg).
//
// Layout: BASIC line "10 SYS2061" at $0801, code from $080D, then the used
// runtime routines, then text. With "code at $C000" the code is built for that
// address and a small loader at $080D copies it there and jumps to it.
// Variables (2 bytes each) are placed after the code and cleared at start.
// Values are 16-bit signed, in A (low) / X (high). Functions keep their
// parameters and locals in fixed places, so a function can't call itself yet.

import { Asm, type Operand } from './asm';
import { emitRuntime, T0, T1, T2, T4, PTR, CHROUT, PLOT, GETIN } from './runtime';
import { keyMatrix } from './sprites-rt';
import { EFFECT_NAMES, noteFreq } from './sound-rt';
import { readSpriteFile } from '../sprites';
import { parseSid } from '../loaders';
import { bitmapTextWarnings } from './bitmap-text';
import { closest, hintFor, otherWord } from './hints';
import { BUILTINS, COLOURS, COMMAND_WORDS, foldConst, LATER_FUNCS, LATER_WORDS, parse, RESERVED, UBError, type CmdOp, type Expr, type Pos, type Program, type Routine, type Stmt } from './parser';
import { LIB_FOR, LIB_FUNCS, LIB_NAMES, LIB_VAR, libRoutines } from './lib';
import { TEXT_BUILTINS, type PrintItem, type Target } from './parser';
import { opcodeFor, type Mode } from '../disasm';
import { FRAME_LINE, RASTER_MAX } from './input-rt';
import type { SrcItem } from './asm';
import { AsmFileError, AsmFiles, parseAsmFile, type AsmUnit } from './asmfile';
import { decodeSample, sampleDivider, SAMPLE_MAX } from './ultimate-rt';
import type { ReportData, ReportPart } from './report';
import { expandStructs } from './structs';

export interface CompileResult {
  /** the .prg file: load address then bytes */
  prg: Uint8Array;
  /** start of the machine code (where it runs from) */
  start: number;
  /** first byte after the code and its text */
  codeEnd: number;
  /** first byte after the variables */
  end: number;
  /** the machine code as it sits in memory while running (from `start`) */
  image: Uint8Array;
  /** the loader that copies the code into place (code at), $080D up to here; 0 when there's none */
  loaderEnd: number;
  /** BASIC ROM is switched off while the program runs (it reaches $A000-$BFFF) */
  basicOff: boolean;
  /** where the sprite frames are (they must be where the VIC-II can see them) */
  sprites?: { from: number; to: number };
  /** source line -> address of its first instruction, in program order */
  lineMap: { line: number; addr: number; /** in a project: the script (index) the line is in */ script?: number }[];
  /** readable names for addresses: variables, functions, runtime routines, text */
  labels: { addr: number; name: string }[];
  /** things that are allowed but probably mistakes */
  warnings: UBError[];
  /** the program draws on the bitmap ($2000-$3FFF) */
  bitmap?: boolean;
  /** internal: the code reaches the bitmap, so it must be built again at $4000 */
  needsMove?: boolean;
  /** internal: assembler files used addresses that have changed since the build before: build again with these */
  again?: ReadonlyMap<string, number>;
  /** included assembler files: where each line's code is */
  asmMap?: { file: string; line: number; addr: number }[];
  /** internal: the code overlaps an included file with a fixed address: build it again here */
  moveTo?: number;
  /** where the text screen is, when "screen at" moved it */
  screen?: number;
  /** included files that sit at fixed addresses (character sets, tunes) */
  blobs?: { from: number; to: number; what: string }[];
  /** "breakpoint" lines: the emulator's debugger stops at these addresses */
  breakpoints?: { addr: number; line: number; script?: number }[];
  /** "watch" variables, for the debugger's watch list */
  watches?: { name: string; addr: number; size: 1 | 2 }[];
  /** "debug print": when the CPU reaches `at`, Y says which value A/X is (see DebugItem) */
  debug?: { at: number; items: DebugItem[]; sites: DebugSite[] };
  /** with CompileOptions.source: everything needed to write the program out as assembly source */
  source?: ProgramSource;
  /** with CompileOptions.report: what the compile report lists (see report.ts) */
  report?: ReportData;
  /** the second SID's address when the program uses voices 4-6 (the emulator switches it on there) */
  sid2?: number;
}

/** The program as the assembler made it, for writing it out as source (see source.ts). */
export interface ProgramSource {
  /** where the recorded run starts ($0801 with the BASIC line, or the "code at" address) */
  org: number;
  /** the run's bytes, as assembled */
  bytes: Uint8Array;
  items: SrcItem[];
  /** every label's address (code, text, variables) */
  labels: ReadonlyMap<string, number>;
  /** the zero-cleared variables after the code */
  bss: readonly { name: string; size: number }[];
  /** bytes that sit at fixed places outside the recorded run (character sets, tunes, sprite pictures before "code at" code) */
  fixed: { from: number; bytes: Uint8Array; what: string }[];
  /** readable names for labels */
  names: ReadonlyMap<string, string>;
}

/** a value "debug print" passes: a number (A/X), a text (A/X = its buffer) or the end of the line */
export interface DebugItem { site: number; kind: 'num' | 'text' | 'end' }
/** one debug print: its line and what it shows (fixed text, or the next value) */
export interface DebugSite { line: number; script?: number; parts: ({ text: string } | { value: true })[] }

const ORG = 0x0801;
const START = 0x080d; // after "10 SYS2061"
/** the C64 Dev Machine writes its own "10 SYS 2062": its code starts here */
export const DM_START = 0x080e;
const STUB = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];
/** "10 SYS<addr>" (4 digits, so the line has the same length for any address up to 9999) */
const stubFor = (addr: number) => [0x0b, 0x08, 0x0a, 0x00, 0x9e, ...String(addr).padStart(4, '0').split('').map((d) => d.charCodeAt(0)), 0x00, 0x00, 0x00];
/** sprite pictures go here when they fit below $1000 (the VIC-II can see them, nothing is wasted) */
const EARLY_FRAMES = 0x0840;
const hex4 = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');

/** Compile EMUL8R BASIC source. Throws UBError (with line and column) for mistakes. */
export interface CompileOptions {
  /** the contents of included files, by the path written in the program */
  files?: ReadonlyMap<string, Uint8Array>;
  /** why a file isn't in `files`, when the caller knows more (see missingFile in assets.ts) */
  missing?: ReadonlyMap<string, string>;
  /** internal: where the code goes when included files need its usual place */
  org?: number;
  /** internal: every label's address in the build before (see AsmFiles) */
  before?: ReadonlyMap<string, number>;
  /** also return the program as source (CompileResult.source), for exporting it */
  source?: boolean;
  /** also return what the compile report lists (CompileResult.report) */
  report?: boolean;
  /** lay the program out for the C64 Dev Machine, whose own BASIC line is SYS 2062: the code starts at $080E */
  devMachine?: boolean;
}

export function compile(src: string, opts: CompileOptions = {}): CompileResult {
  return compileProgram(parse(src), opts);
}

/** One build, or as many as assembler files need for the addresses they use to stay the same. */
function build(prog: Program, basicOff: boolean, opts: CompileOptions): CompileResult {
  for (let i = 0; i < 12; i++) {
    const r = new Gen(prog, basicOff, opts).run();
    if (!r.again) return r;
    opts = { ...opts, before: r.again };
  }
  throw new UBError('The assembler files never settle: how much they fill or align depends on where that puts them', 1, 1);
}

/** Compile a program that's already been read (a project checks it first). */
export function compileProgram(prog: Program, opts: CompileOptions = {}): CompileResult {
  expandStructs(prog);
  prog = withLibrary(prog);
  let first = build(prog, false, opts);
  // included files with fixed places (a tune at $1000, a character set) are in the way: the code goes after them
  for (let i = 0; i < 3 && first.moveTo; i++) { opts = { ...opts, org: first.moveTo }; first = build(prog, false, opts); }
  // too big to fit below a bitmap at $2000: the code goes at $4000 (a loader moves it there)
  if (first.needsMove) {
    prog = { ...prog, codeAt: { addr: 0x4000, line: 1, col: 1 } };
    first = build(prog, false, opts);
  }
  // reaching under the BASIC ROM: build again with BASIC switched off while running
  return first.end > 0xa000 && first.start < 0xc000 ? build(prog, true, opts) : first;
}

/** Add the library procedures (line, circle, fill...) the program needs. */
function withLibrary(prog: Program): Program {
  const lib = libRoutines(prog.textSize?.max);
  const need = new Set<string>();
  // sqr, distance... give way to the program's own function, list or included file of that name
  const own = new Set(prog.routines.map((r) => r.name));
  const names = (body: Stmt[]) => walk(body, (s) => { if (s.k === 'dim' || (s.k === 'includeFile' && s.name)) own.add(s.name); });
  names(prog.main);
  prog.routines.forEach((r) => names(r.body));
  const later = (e: Expr) => {
    if (e.k !== 'call' || own.has(e.name) || !LATER_FUNCS[e.name]) return;
    const [lo, hi] = LATER_FUNCS[e.name];
    if (e.args.length < lo || e.args.length > hi) throw new UBError(`"${e.name}" takes ${lo === hi ? lo : `${lo} or ${hi}`} value${hi > 1 ? 's' : ''}`, e.line, e.col);
    // limit(v, lo, hi) = min(max(v, lo), hi); the others are machine code or library functions
    if (e.name === 'limit') { const [v, a, b] = e.args; e.args = [{ line: e.line, col: e.col, k: 'call', name: 'max', args: [v, a] }, b]; e.name = 'min'; }
    else e.name = LIB_FUNCS[e.name] ?? '$' + e.name;
  };
  const add1 = (name: string | undefined) => {
    if (!name || need.has(name)) return;
    need.add(name);
    const r = lib.find((x) => x.name === name);
    if (r) look(r.body);
  };
  const look = (body: Stmt[]): void => walk(body, (s) => {
    walkExprs(s, (e) => { later(e); if (e.k === 'call' && e.name.startsWith('ub_')) add1(e.name); });
    add1(s.k === 'cmd' ? LIB_FOR[s.op] : s.k === 'call' && s.name.startsWith('ub_') ? s.name : s.k === 'printCentre' ? 'ub_centre' : undefined);
  });
  look(prog.main);
  prog.routines.forEach((r) => { look(r.body); for (const p of r.params) if (p.def) look([{ line: r.line, col: r.col, k: 'return', e: p.def }]); });
  const add = lib.filter((r) => need.has(r.name) && !prog.routines.some((u) => u.name === r.name));
  return add.length ? { ...prog, routines: [...prog.routines, ...add] } : prog;
}

/** A value that needs no work to reach: a fixed number or a variable's address. */
type Simple = { imm: number } | { mem: Operand };

interface Include {
  kind: 'data' | 'map' | 'charset' | 'picture' | 'music' | 'sample';
  label: string;
  size: number;
  at: Pos;
  width?: number;
  bytes?: Uint8Array;
  /** where it sits, when that's fixed (character sets, tunes) */
  fixed?: number;
  picture?: 'koala' | 'art';
  tune?: { init: number; play: number; songs: number; name: string; /** made for 60 frames a second */ ntsc: boolean };
  /** a sample: its rate, where it goes in the REU (bank 0) and its number (1 up) */
  sample?: { rate: number; reu: number; id: number };
}

interface RInfo { r: Routine; label: string; params: string[]; locals: Set<string>; /** the variables it declares with dim */ dims: Map<string, Pos>; /** the ones declared with keep */ kept: Set<string>; shared: Set<string>; calls: { name: string; at: Pos }[] }

/** instructions that change what they point at (an asm block setting a variable) */
const WRITES = new Set(['STA', 'STX', 'STY', 'INC', 'DEC', 'ASL', 'LSR', 'ROL', 'ROR']);
const BRANCHES = new Set(['BCC', 'BCS', 'BEQ', 'BMI', 'BNE', 'BPL', 'BVC', 'BVS']);

const COMPARES = new Set(['=', '<>', '<', '>', '<=', '>=']);
/** zero page the compiled code works in: kept safe around a tune's player and raster procedures */
const WORK_ZP = [T0, T0 + 1, T1, T1 + 1, T2, T2 + 1, 0x24, 0x25, T4, T4 + 1, PTR, PTR + 1];

class Gen {
  private a: Asm;
  private org: number;
  private used = new Set<string>();
  private lineMap: { line: number; addr: number }[] = [];
  private warnings: UBError[] = [];
  private routines = new Map<string, RInfo>();
  private arrays = new Map<string, { dims: number[]; label: string; at: Pos }>();
  /** the main program's variables declared with dim */
  private dims = new Map<string, Pos>();
  /** default values of parameters: worked out at the call, not where they're written */
  private defaults = new Set<Pos>();
  /** for the compile report: the pieces of the program as they're made */
  private parts: ReportPart[] = [];
  private userLabels = new Map<string, Pos>();
  /** which procedure a label is in (null: the main program) */
  private labelIn = new Map<string, RInfo | null>();
  private cur: RInfo | null = null;
  private loops: { brk: string; cont: string }[] = [];
  private strings = new Map<string, string>();
  /** texts sent letter for letter (the Ultimate's names) */
  private rawStrings = new Map<string, string>();
  private hidden = 0;
  private globalsSet = new Set<string>();
  private globalsRead = new Map<string, Pos>();
  /** label -> readable name for the machine code view */
  private names = new Map<string, string>();

  /** sprite frames by number: 63 bytes each */
  private frames = new Map<number, number[]>();
  private usesSprites = false;
  /** the frames were placed at $0840, before the code */
  private early = false;
  private usesSound = false;
  /** draws on the bitmap; changes the screen (put back at the end) */
  private usesBitmap = false;
  private needsMove = false;
  /** text literals with their length first (for text work) */
  private lstrings = new Map<string, string>();
  /** text work buffers in use (each routine has its own: a call mustn't overwrite its caller's) */
  private tdepth = 0;
  private usesDisplay = false;
  /** included files by name */
  private includes = new Map<string, Include>();
  /** included files at fixed addresses (tunes, character sets) */
  private blobs: { from: number; bytes: Uint8Array; what: string }[] = [];
  private usesTune = false;
  /** timer: it has to count 60 a second when the frame interrupt runs the KERNAL's clock */
  private usesTimer = false;
  /** included assembler files, the lines that include them, and the variables they use */
  private asmFiles?: AsmFiles;
  private asmLines: (Stmt & { k: 'includeFile' })[] = [];
  private asmUnits: AsmUnit[] = [];
  private asmVars = new Set<string>();
  /** the parts at fixed places are made before the program: its variables aren't known yet */
  private asmEarly = false;
  /** debugging: breakpoints and watches (labels until linked), debug print values */
  private bps: { label: string; line: number }[] = [];
  private watchList: { name: string; label: string; off: number; size: 1 | 2 }[] = [];
  private dbgItems: DebugItem[] = [];
  private dbgSites: DebugSite[] = [];
  /** on raster: the procedures that run on raster lines */
  private rasterProcs = new Set<string>();
  /** everything that runs in raster interrupts (raster procedures and what they call) */
  private irqRoutines = new Set<string>();
  /** what their code touches: work zero page, the argument slots, runtime routines (anything) */
  private irqZp = new Set<number>();
  private irqAv = false;
  private irqAll = false;
  private usesRaster = false;
  private usesDisk = false;
  /** data lines: their bytes in program order, and where each label's data starts */
  private data: number[] = [];
  private dataAt = new Map<string, number>();
  private usesData = false;
  /** the program switches to small letters (charset lower) */
  private lower = false;
  /** branches in asm blocks, checked for reach once everything has an address */
  private asmBranches: { from: number; to: string; at: Pos }[] = [];
  private usesMouse = false;
  /** note tables for play, emitted with the text */
  private tunes: { label: string; bytes: number[] }[] = [];

  constructor(private prog: Program, private basicOff: boolean, private opts: CompileOptions = {}) {
    const at = prog.codeAt;
    if (at) {
      const v = at.addr;
      if (v < 0x0900) this.err(`Code can't start at ${hex4(v)}: below $0900 are the C64's own work areas, the screen ($0400-$07FF) and the loader. Use $0900 or higher, or leave "code at" out to start right after the BASIC line`, at);
      if (v >= 0xd000 && v < 0xe000) this.err(`Code can't go at ${hex4(v)}: $D000-$DFFF is where the VIC-II, SID and CIA chips are. Try $C000 (4 KB of free memory) or anywhere from $0900 to $9FFF`, at);
      if (v >= 0xe000) this.err(`Code can't go at ${hex4(v)}: that's under the KERNAL ROM, which programs need for printing and the keyboard. Try $C000 or $0900-$9FFF`, at);
    }
    this.org = at ? at.addr : START;
    this.a = new Asm(at ? at.addr : ORG);
    if (this.opts.source) this.a.rec = [];
    this.a.screen = prog.screenAt?.addr ?? 0x0400;
    this.a.textMax = prog.textSize?.max ?? 80;
  }

  /** the memory one text takes: its length, then its characters */
  private get textBytes(): number { return this.a.textMax + 1; }

  run(): CompileResult {
    this.prepass();
    const a = this.a;
    if (!this.prog.codeAt) {
      // BASIC line 10 SYS<start>; sprite pictures (if they fit below $1000) first, then the code
      this.early = this.usesSprites && this.frames.size > 0 && EARLY_FRAMES + this.frames.size * 64 <= 0x1000
        && !this.blobs.some((b) => b.from < EARLY_FRAMES + this.frames.size * 64)
        && !(this.prog.screenAt && this.a.screen < EARLY_FRAMES + this.frames.size * 64 && EARLY_FRAMES < this.a.screen + 0x400);
      this.org = this.opts.org ?? (this.early ? EARLY_FRAMES + this.frames.size * 64 : this.opts.devMachine ? DM_START : START);
      // SYS takes 4 digits: further up, a JMP at $080D goes there
      a.bytes(...stubFor(this.opts.devMachine ? DM_START : this.org <= 9999 ? this.org : START));
      if (a.pc !== START) throw new Error('internal: stub size');
      if (this.opts.devMachine) {
        // the Dev Machine's BASIC line ends at $080D and starts $080E: go from there to the code
        a.bytes(0);
        a.section('start');
        if (this.org !== DM_START) a.op('JMP', 'abs', this.org);
      } else if (this.org > 9999) a.op('JMP', 'abs', this.org);
      if (this.early) { this.padTo(a, EARLY_FRAMES); this.frameBytes(a); }
      this.padTo(a, this.org);
    }
    a.section('main program');
    const part = (kind: ReportPart['kind'], name: string, from: number, more: Partial<ReportPart> = {}) => { if (a.pc > from) this.parts.push({ kind, name, from, to: a.pc, ...more }); };
    let from = a.pc;
    this.startup();
    // a "return" with no gosub (a missing "end" before a subroutine) ends the program properly
    let returns = false;
    walk(this.prog.main, (s) => { if (s.k === 'return') returns = true; });
    if (returns) for (const part of ['hi', 'lo'] as const) { a.op('LDA', 'imm', { l: '__end', off: -1, part }); a.op('PHA'); }
    this.block(this.prog.main);
    a.op('JMP', 'abs', '__end');
    part('main', 'main program', from);
    for (const info of this.routines.values()) {
      from = a.pc;
      a.section(info.r.lib || info.r.name.startsWith('ub_') ? `library: ${info.r.name.replace(/^ub_/, '')}` : `${info.r.isFunction ? 'function' : 'procedure'} ${info.r.name}`);
      // raster procedures: note what they touch, so the interrupt keeps just that safe
      a.tap = this.irqRoutines.has(info.r.name) ? (name, mode, arg) => this.irqTap(name, mode, arg) : undefined;
      this.routine(info);
      part(info.r.lib ? 'library' : info.r.isFunction ? 'function' : 'procedure', info.r.lib ? LIB_NAMES[info.r.name] ?? info.r.name : info.r.name, from);
    }
    a.tap = undefined;
    from = a.pc;
    this.asmInProgram();
    part('asm', 'assembler files', from);
    from = a.pc;
    a.section('end of the program');
    a.label('__end');
    if (this.usesIrq) a.op('JSR', 'abs', this.use('irqoff'));
    if (this.usesTune) this.tuneOff();
    if (this.usesBitmap || this.usesDisplay) { this.use('textreset'); a.bss('rt_wasbm', 1); a.op('JSR', 'abs', 'rt_textreset'); }
    if (this.usesSound) {
      // let every voice go (release) so nothing hangs on after the program
      for (let v = 0; v < (this.a.sid2 ? 6 : 3); v++) { a.op('LDA', 'abs', { l: 'rt_vctl', off: v }); a.op('AND', 'imm', 0xfe); a.op('STA', 'abs', this.sidReg(0xd404, v)); }
    }
    if (this.prog.screenAt) {
      // back to the screen at $0400 for BASIC (cleared: the KERNAL's line table follows it)
      a.op('LDA', 'imm', 0x04); a.op('STA', 'abs', 0x0288);
      a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 0x0f); a.op('ORA', 'imm', 0x10); a.op('STA', 'abs', 0xd018);
      a.op('LDA', 'imm', 147); a.op('JSR', 'abs', CHROUT);
    }
    a.op('LDX', 'abs', '__sp'); a.op('TXS'); a.op('RTS');
    if (this.usesIrq) {
      // the once-a-frame interrupt: only what this program uses, then the KERNAL's own work
      a.section('frame interrupt');
      a.label('rt_irq');
      a.op('LDA', 'abs', 0xd019); a.op('STA', 'abs', 0xd019);
      if (this.usesRaster) this.rasterIrq();
      if (this.usesMouse) a.op('JSR', 'abs', this.use('mframe'));
      if (this.usesSprites) a.op('JSR', 'abs', this.use('sprframe'));
      if (this.usesSound) a.op('JSR', 'abs', this.use('sndframe'));
      if (this.usesTune) {
        // a tune's player may use the same zero page as the program: keep the program's safe
        const skip = a.fresh();
        const zp = WORK_ZP;
        a.bss('rt_tuneon', 1);
        a.op('LDA', 'abs', 'rt_tuneon'); a.op('BEQ', 'rel', skip);
        if ([...this.includes.values()].some((i) => i.tune && !i.tune.ntsc)) {
          // a tune made for PAL on an NTSC C64: leave out every sixth frame, so it plays 50 times a second there too
          const go = a.fresh();
          a.bss('rt_tunepal', 1); a.bss('rt_tune6', 1);
          a.op('LDA', 'abs', 0x02a6); a.op('BNE', 'rel', go);
          a.op('LDA', 'abs', 'rt_tunepal'); a.op('BEQ', 'rel', go);
          a.op('DEC', 'abs', 'rt_tune6'); a.op('BPL', 'rel', go);
          a.op('LDA', 'imm', 5); a.op('STA', 'abs', 'rt_tune6'); a.op('BNE', 'rel', skip);
          a.label(go);
        }
        for (const z of zp) { a.op('LDA', 'zp', z); a.op('PHA'); }
        a.label('rt_tunecall'); a.op('JSR', 'abs', 0);
        for (const z of [...zp].reverse()) { a.op('PLA'); a.op('STA', 'zp', z); }
        a.label(skip);
        this.names.set('rt_tunecall', 'play the tune');
      }
      if (this.usesTimer) {
        // the KERNAL's clock counts 60 a second, but on PAL this comes 50 times: one more every fifth frame
        const done = a.fresh();
        a.bss('rt_jif5', 1);
        a.op('LDA', 'abs', 0x02a6); a.op('BEQ', 'rel', done);
        a.op('DEC', 'abs', 'rt_jif5'); a.op('BPL', 'rel', done);
        a.op('LDA', 'imm', 4); a.op('STA', 'abs', 'rt_jif5');
        a.op('INC', 'zp', 0xa2); a.op('BNE', 'rel', done); a.op('INC', 'zp', 0xa1); a.op('BNE', 'rel', done); a.op('INC', 'zp', 0xa0);
        a.label(done);
      }
      a.label('rt_irqjmp'); a.op('JMP', 'abs', 0xea31); // the address is replaced by the old vector
      this.names.set('rt_irq', 'frame interrupt');
    }
    a.section('runtime');
    emitRuntime(a, this.used);
    part('runtime', 'built-in commands', from);
    from = a.pc;
    a.section('text and data');
    for (const [text, label] of this.strings) { a.label(label); a.bytes(...this.chars(text), 0); }
    for (const [text, label] of this.rawStrings) { a.label(label); a.bytes(text.length, ...Array.from(text, (c) => c.charCodeAt(0) & 0xff)); }
    for (const [text, label] of this.lstrings) { a.label(label); a.bytes(text.length, ...this.chars(text)); }
    if (this.usesData) {
      a.label('rt_data');
      this.names.set('rt_data', 'data');
      a.bytes(...this.data, 0xfe);
    }
    for (const tune of this.tunes) { a.label(tune.label); a.bytes(...tune.bytes); }
    part('text', 'text and data', from);
    // included data, maps and pictures sit with the program
    for (const inc of this.includes.values()) if (inc.fixed === undefined && inc.bytes) { from = a.pc; a.label(inc.label); a.bytes(...inc.bytes); part('include', `${inc.kind} ${this.names.get(inc.label)}`, from); }
    const codeEnd = a.pc;
    const spr = this.usesSprites ? this.placeFrames() : undefined;
    for (const b of this.asmBranches) {
      const d = a.labels.get(b.to)! - (b.from + 2);
      if (d < -128 || d > 127) this.err(`This branch is too far from its label (${Math.abs(d)} bytes; up to 127). Branch the other way round a JMP`, b.at);
    }
    a.lenient = !!this.asmFiles;
    const end = a.link();
    if (this.asmFiles) {
      const now = new Map([...a.labels, ...this.asmFiles.fixed, ...[...this.includes.values()].flatMap((i) => (i.fixed === undefined ? [] : [[i.label, i.fixed] as [string, number]]))]);
      if ([...this.asmFiles.used].some(([l, v]) => now.get(l) !== v)) return { prg: new Uint8Array(0), start: this.org, codeEnd, end, image: new Uint8Array(0), loaderEnd: 0, basicOff: this.basicOff, lineMap: [], labels: [], warnings: [], again: now };
      this.inAsm(() => this.asmFiles!.checkBranches());
    }
    const at: Pos = this.prog.codeAt ?? { line: 1, col: 1 };
    // the code mustn't sit on a tune or character set at a fixed place
    // the code mustn't sit on a screen moved with "screen at" either: it goes after it
    if (this.prog.screenAt && !this.prog.codeAt && this.org < a.screen + 0x400 && a.screen < end) {
      const to = this.freePlace(end - this.org, START);
      if (to === undefined || to === this.org) this.err(`There's no room for the program around the screen at ${hex4(a.screen)}`, this.prog.screenAt);
      return { prg: new Uint8Array(0), start: this.org, codeEnd, end, image: new Uint8Array(0), loaderEnd: 0, basicOff: this.basicOff, lineMap: [], labels: [], warnings: [], moveTo: to };
    }
    const clash = this.blobs.find((b) => this.org < b.from + b.bytes.length && b.from < end);
    if (clash) {
      if (this.prog.codeAt) this.err(`The program (${hex4(this.org)}-${hex4(end - 1)}) is in the way of the ${clash.what} at ${hex4(clash.from)}: use another "code at", or leave it out and the code finds a free place`, at);
      const to = this.freePlace(end - this.org, START);
      if (to === undefined || to === this.org) this.err(`There's no room for the program around the ${clash.what} at ${hex4(clash.from)}-${hex4(clash.from + clash.bytes.length - 1)}`, at);
      return { prg: new Uint8Array(0), start: this.org, codeEnd, end, image: new Uint8Array(0), loaderEnd: 0, basicOff: this.basicOff, lineMap: [], labels: [], warnings: [], moveTo: to };
    }
    if (this.usesBitmap) {
      // the bitmap is at $2000-$3FFF: too big to fit below it, the code moves to $4000
      if (!this.prog.codeAt && (end > 0x2000 || this.needsMove)) {
        return { prg: new Uint8Array(0), start: this.org, codeEnd, end, image: new Uint8Array(0), loaderEnd: 0, basicOff: this.basicOff, lineMap: [], labels: [], warnings: [], needsMove: true };
      }
      if (this.org < 0x4000 && end > 0x2000) {
        this.err(`The bitmap uses $2000-$3FFF, but the program reaches ${hex4(Math.max(this.org, 0x2000))}. Use "code at $4000" (or leave "code at" out: then it moves by itself)`, at);
      }
    }
    if (this.prog.screenAt) {
      // the screen (and its sprite pointers) needs its 1 KB to itself
      const scr = a.screen, scrEnd = scr + 0x400, pos = this.prog.screenAt;
      const hit = (from: number, to: number, what: string, fix: string) => {
        if (scr < to && from < scrEnd) this.err(`The screen at ${hex4(scr)}-${hex4(scrEnd - 1)} is in the way of ${what} (${hex4(from)}-${hex4(to - 1)}): ${fix}`, pos);
      };
      if (!this.prog.codeAt) hit(ORG, START, 'the BASIC line that starts the program', 'use screen at $0C00 or $2000-$3C00 (or "code at" to have $0800 free)');
      hit(this.org, end, 'the program and its variables', 'put the screen somewhere else, or the code with "code at"');
      for (const b of this.blobs) hit(b.from, b.from + b.bytes.length, `the ${b.what}`, 'put the screen somewhere else');
      if (spr && spr.to > spr.from) hit(spr.from, spr.to, 'the sprite pictures', 'put the screen somewhere else');
      if (this.usesBitmap) hit(0x2000, 0x4000, 'the bitmap', 'with a bitmap the screen goes at $0400, $0800 or $0C00');
    }
    if (end > 0xd000) {
      this.err(`The program is too big: with its variables it reaches ${hex4(end)}, past $CFFF where the I/O chips start. ` +
        (this.prog.codeAt ? 'Put it lower with "code at", or make it smaller' : 'Make it smaller'), at);
    }
    if (this.basicOff) {
      this.warnings.push(new UBError(`The program reaches ${hex4(Math.max(this.org, 0xa000))}-${hex4(Math.min(end, 0xc000) - 1)}, under the BASIC ROM: BASIC is switched off while it runs and back on when it ends`, at.line, at.col));
    }
    for (const [name, pos] of this.globalsRead) {
      if (this.globalsSet.has(name) || this.asmVars.has(name)) continue;
      const hint = COLOURS[name] !== undefined ? `Did you mean C_${name.toUpperCase()}?` : hintFor(name, this.globalsSet) ?? 'Is it misspelt?';
      this.warnings.push(new UBError(`"${name}" is used but never set, so it's always ${name.endsWith('$') ? 'empty' : '0'}. ${hint}`, pos.line, pos.col));
    }
    if (this.usesBitmap) this.warnings.push(...bitmapTextWarnings(this.prog));
    for (const n of this.asmFiles?.names() ?? []) {
      if (n.def !== 'label' || !(this.globalsSet.has(n.name) || this.globalsRead.has(n.name))) continue;
      this.warnings.push(this.asmError(`"${n.name}" is a label here and a variable in the program: they're two different places in memory`, n.at));
    }
    const image = Uint8Array.from(this.prog.codeAt ? a.out : a.out.slice(this.org - ORG));
    let file: number[];
    let loaderEnd = 0;
    if (!this.prog.codeAt) {
      file = a.out;
      // fixed things above the code go into the file at their place
      const later = this.blobs.filter((b) => b.from >= ORG + file.length);
      if (later.length) {
        const m = new Asm(ORG + file.length);
        this.padTo(m, Math.max(...later.map((b) => b.from + b.bytes.length)));
        file = [...file, ...m.out];
      }
    } else {
      const m = this.loader(image.length, spr?.before ? (l) => { while (l.pc < spr.from) l.bytes(0); this.frameBytes(l); } : undefined);
      loaderEnd = m.pc;
      m.bytes(...image);
      if (spr?.inLoader && !spr.before) { while (m.pc < spr.from) m.bytes(0); this.frameBytes(m); }
      const early = this.blobs.find((b) => b.from < m.pc);
      if (early) this.err(`With "code at", the ${early.what} at ${hex4(early.from)} is where the loader keeps the code: leave "code at" out and the code finds a free place`, at);
      if (this.blobs.length) this.padTo(m, Math.max(...this.blobs.map((b) => b.from + b.bytes.length)));
      m.link();
      file = m.out;
    }
    const prg = new Uint8Array(2 + file.length);
    prg[0] = ORG & 0xff; prg[1] = ORG >> 8;
    prg.set(file, 2);
    const labels: { addr: number; name: string }[] = [];
    for (const [l, addr] of a.labels) {
      const n = this.names.get(l) ?? (l.startsWith('rt_') ? l.slice(3) : l === '__end' ? 'end of program' : l === '__sp' ? 'saved stack' : null);
      if (n) labels.push({ addr, name: n });
    }
    for (const [l, addr] of this.asmFiles?.fixed ?? []) { const n = this.names.get(l); if (n) labels.push({ addr, name: n }); }
    return {
      prg, start: this.org, codeEnd, end, image, loaderEnd, basicOff: this.basicOff, lineMap: this.lineMap, labels, warnings: this.warnings, bitmap: this.usesBitmap, screen: this.prog.screenAt ? this.a.screen : undefined,
      ...(this.a.sid2 ? { sid2: this.a.sid2 } : {}),
      ...(this.asmFiles ? { asmMap: this.asmFiles.map } : {}),
      blobs: this.blobs.map((b) => ({ from: b.from, to: b.from + b.bytes.length, what: b.what })),
      breakpoints: this.bps.map((b) => ({ addr: a.labels.get(b.label)!, line: b.line })),
      watches: this.watchList.map((w) => ({ name: w.name, addr: a.labels.get(w.label)! + w.off, size: w.size })),
      debug: this.dbgItems.length ? { at: a.labels.get('rt_dbg')!, items: this.dbgItems, sites: this.dbgSites } : undefined,
      sprites: spr && spr.to > spr.from ? { from: spr.from, to: spr.to } : undefined,
      report: this.opts.report ? this.reportData() : undefined,
      source: a.rec ? {
        org: a.org, bytes: Uint8Array.from(a.out), items: a.rec, labels: a.labels, bss: a.bssItems, names: this.names,
        fixed: [
          ...this.blobs.map((b) => ({ from: b.from, bytes: Uint8Array.from(b.bytes), what: b.what })),
          // sprite pictures the loader holds (before "code at" code), read back from the file
          ...(spr && spr.inLoader && spr.to > spr.from ? [{ from: spr.from, bytes: Uint8Array.from(file.slice(spr.from - ORG, spr.to - ORG)), what: 'sprite pictures' }] : []),
        ],
      } : undefined,
    };
  }

  /** What the compile report lists: the pieces, the variables, and what is never used. */
  private reportData(): ReportData {
    const a = this.a, prog = this.prog;
    // which variables are read and which are only given values, by "procedure|name" ("|name": the main program's)
    const read = new Set<string>(), set = new Set<string>(), lists = new Set<string>();
    const calls = new Map<string, Set<string>>();
    const look = (body: Stmt[], info: RInfo | null) => {
      const key = (n: string) => (info && (info.params.includes(n) || info.locals.has(n)) ? info.r.name : '') + '|' + n;
      const called = new Set<string>();
      calls.set(info?.r.name ?? '', called);
      const seen = (n: string) => { if (this.arrays.has(n)) lists.add(n); else if (this.routines.has(n)) called.add(n); else read.add(key(n)); };
      walk(body, (s) => {
        if (s.k === 'call' || s.k === 'onRaster') called.add(s.name);
        else if (s.k === 'shuffle') lists.add(s.name);
        else if (s.k === 'sort') lists.add(s.by ? `${s.name}.${s.by}` : s.name);
        // a loop reads its own variable, and swap both of its two
        for (const t of s.k === 'dimVar' ? [] : s.k === 'watch' ? s.targets : this.setBy(s)) {
          if (t.idx) lists.add(t.name);
          else { set.add(key(t.name)); if (s.k === 'for' || s.k === 'swap' || s.k === 'watch') seen(t.name); }
        }
        // machine code can use anything it names
        if (s.k === 'asm') for (const l of s.lines) for (const w of l.text.toLowerCase().match(/[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?\$?/g) ?? []) seen(w);
        walkExprs(s, (e) => { if (e.k === 'var' || e.k === 'call') seen(e.name); });
      });
      // defaults are worked out by the caller; what comes back through byref is used there
      for (const p of info?.r.params ?? []) {
        if (p.byref) read.add(key(p.name));
        if (p.def) walkExpr(p.def, (e) => { if (e.k !== 'var' && e.k !== 'call') return; if (this.arrays.has(e.name)) lists.add(e.name); else if (this.routines.has(e.name)) called.add(e.name); else read.add('|' + e.name); });
      }
      if (!info) {
        for (const l of this.asmLines.length ? [...this.opts.files ?? []].filter(([p]) => this.asmLines.some((x) => x.path === p) || /\.(asm|s|a|inc|65s)$/i.test(p)) : []) {
          for (const w of new TextDecoder('latin1').decode(l[1]).toLowerCase().match(/[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?\$?/g) ?? []) seen(w);
        }
      }
    };
    look(prog.main, null);
    for (const info of this.routines.values()) look(info.r.body, info);
    const reached = new Set<string>();
    const go = (n: string) => { for (const c of calls.get(n) ?? []) if (!reached.has(c)) { reached.add(c); go(c); } };
    go('');
    const vars: ReportData['vars'] = [];
    let work = 0;
    for (const b of a.bssItems) {
      const m = /^(a|v|tv|p|tp|l|tl)_/.exec(b.name), name = this.names.get(b.name);
      if (!m || !name || /^t?[pl]_ub_/.test(b.name)) { work += b.size; continue; }
      const from = a.labels.get(b.name)!;
      if (m[1] === 'a') {
        const n = name.slice(0, -2), d = this.arrays.get(n)!;
        vars.push({ name: `${n}(${d.dims.join(', ')})`, kind: n.endsWith('$') ? 'text list' : 'list', from, size: b.size, ...(lists.has(n) ? {} : { unused: 'never used' as const }) });
        continue;
      }
      const dot = /^t?[pl]$/.test(m[1]) ? name.indexOf('.') : -1;
      const k = `${dot < 0 ? '' : name.slice(0, dot)}|${name.slice(dot + 1)}`;
      const param = m[1].endsWith('p');
      vars.push({ name: name.slice(dot + 1), ...(dot < 0 ? {} : { owner: name.slice(0, dot) }), kind: name.endsWith('$') ? 'text' : 'number', from, size: b.size,
        ...(read.has(k) ? {} : { unused: set.has(k) && !param ? 'set but never read' as const : 'never used' as const }) });
    }
    const ultimate = new Set<string>();
    const all = (body: Stmt[]) => walk(body, (s) => {
      if (s.k === 'ultimate') ultimate.add('ultimate commands');
      walkExprs(s, (e) => { if (e.k === 'call' && /^\$u(rep\$|stat\$|byte|len|err|time\$|model\$)$/.test(e.name)) ultimate.add('ultimate commands'); });
      if (s.k === 'reu') ultimate.add('REU memory');
      if (s.k === 'playSample') ultimate.add('samples');
      if (s.k === 'cmd' && s.op === 'speed') ultimate.add('speed');
      if (s.k === 'cmd' && s.op === 'badlines') ultimate.add('badlines');
    });
    all(prog.main); prog.routines.forEach((r) => all(r.body));
    if ([...this.includes.values()].some((i) => i.sample)) ultimate.add('samples');
    const options: [string, string][] = [
      ['option explicit', prog.explicit ? 'on: every variable needs a dim' : 'off'],
      ['text size', `${a.textMax}${prog.textSize ? '' : ' (as usual)'}: each text takes ${this.textBytes} bytes`],
      ['code starts at', this.org === START ? `${hex4(START)} (as usual)` : hex4(this.org)],
      ['screen at', prog.screenAt ? hex4(a.screen) : '$0400 (as usual)'],
      ...(a.sid2 ? [['second SID', hex4(a.sid2)] as [string, string]] : []),
      ['BASIC ROM', this.basicOff ? 'switched off while the program runs' : 'left on'],
    ];
    return {
      parts: this.parts.map((p) => (p.kind === 'procedure' || p.kind === 'function' ? { ...p, unused: !reached.has(p.name) } : p)),
      vars, work, options, ultimate: [...ultimate],
    };
  }

  /**
   * Sprite frames go where the VIC-II can see them: below $4000, but not $1000-$1FFF (the
   * VIC-II sees the character ROM there). Normally right after the code; with code at $4000 or
   * higher, after the loader in low memory. Also emits the frame number -> pointer table.
   */
  private placeFrames(): { from: number; to: number; inLoader: boolean; before?: boolean } {
    const a = this.a;
    const list = [...this.frames.keys()].sort((x, y) => x - y);
    const count = (list.length ? list[list.length - 1] : 0) + 1;
    const size = list.length * 64;
    const inLoader = !!this.prog.codeAt && this.org >= 0x4000;
    const table = (base: number) => {
      a.label('rt_frames');
      for (let f = 0; f < count; f++) { const i = list.indexOf(f); a.bytes(i < 0 ? (list.length ? (base >> 6) : 0) : (base >> 6) + i); }
      this.names.set('rt_frames', 'frame table');
    };
    if (this.usesBitmap && !this.early && size) {
      // the bitmap has $2000-$3FFF: the pictures go between the loader and the code it moves
      if (!this.prog.codeAt) { this.needsMove = true; table(EARLY_FRAMES); return { from: 0, to: 0, inLoader: false }; }
      if (inLoader) {
        const base = (this.loader(0).pc + 63) & ~63;
        if (base + size > 0x1000) {
          this.err(`With a bitmap, sprite pictures must fit in $${base.toString(16).toUpperCase()}-$0FFF (${(0x1000 - base) >> 6} frames); this program has ${list.length}`, this.prog.codeAt);
        }
        table(base);
        return { from: base, to: base + size, inLoader: true, before: true };
      }
    }
    if (this.early) {
      a.label('rt_frames');
      for (let f = 0; f < count; f++) { const i = list.indexOf(f); a.bytes((EARLY_FRAMES >> 6) + Math.max(0, i)); }
      this.names.set('rt_frames', 'frame table');
      return { from: EARLY_FRAMES, to: EARLY_FRAMES + size, inLoader: false };
    }
    const after = inLoader ? this.loader(0).pc + (a.pc - this.org) + count : a.pc + count;
    let base = (after + 63) & ~63;
    if (size && base < 0x2000 && base + size > 0x1000) base = 0x2000;
    const at: Pos = this.prog.codeAt ?? { line: 1, col: 1 };
    if (size && base + size > 0x4000) {
      this.err(`The sprites must sit below $4000, where the VIC-II graphics chip can see them, but the program before them already reaches ${hex4(after)}. ` +
        'Put the code above them with "code at $4000" (or "code at $C000") as the first line', at);
    }
    a.section('sprite pictures');
    a.label('rt_frames');
    const block = (f: number) => { const i = list.indexOf(f); return i < 0 ? (list.length ? (base >> 6) : 0) : (base >> 6) + i; };
    for (let f = 0; f < count; f++) a.bytes(block(f));
    if (!inLoader && size) { while (a.pc < base) a.bytes(0); this.frameBytes(a); }
    this.names.set('rt_frames', 'frame table');
    return { from: base, to: base + size, inLoader };
  }

  private frameBytes(m: Asm): void {
    for (const f of [...this.frames.keys()].sort((x, y) => x - y)) m.bytes(...this.frames.get(f)!.slice(0, 63), 0);
  }

  /** "code at": BASIC line + a loader that copies the code (placed after it) to its address and starts it. */
  private loader(len: number, before?: (m: Asm) => void): Asm {
    const m = new Asm(ORG);
    m.bytes(...STUB);
    if (this.basicOff) { m.op('LDA', 'imm', 0x36); m.op('STA', 'zp', 0x01); }
    // copy from the last byte down: safe when the destination overlaps above the source
    const src = { l: 'payload', off: len - 1 };
    m.op('LDA', 'imm', { ...src, part: 'lo' }); m.op('STA', 'zp', T0); m.op('LDA', 'imm', { ...src, part: 'hi' }); m.op('STA', 'zp', T0 + 1);
    const dst = this.org + len - 1;
    m.op('LDA', 'imm', dst & 0xff); m.op('STA', 'zp', T1); m.op('LDA', 'imm', (dst >> 8) & 0xff); m.op('STA', 'zp', T1 + 1);
    m.op('LDA', 'imm', len & 0xff); m.op('STA', 'zp', T2); m.op('LDA', 'imm', (len >> 8) & 0xff); m.op('STA', 'zp', T2 + 1);
    m.op('LDY', 'imm', 0);
    m.label('loop');
    m.op('LDA', 'zp', T2); m.op('ORA', 'zp', T2 + 1); m.op('BEQ', 'rel', 'go');
    m.op('LDA', 'izy', T0); m.op('STA', 'izy', T1);
    for (const [zp, l] of [[T0, 's1'], [T1, 's2'], [T2, 's3']] as const) {
      m.op('LDA', 'zp', zp); m.op('BNE', 'rel', l); m.op('DEC', 'zp', zp + 1); m.label(l); m.op('DEC', 'zp', zp);
    }
    m.op('JMP', 'abs', 'loop');
    m.label('go');
    m.op('JSR', 'abs', this.org);
    if (this.basicOff) { m.op('LDA', 'imm', 0x37); m.op('STA', 'zp', 0x01); }
    m.op('RTS');
    before?.(m);
    m.label('payload');
    return m;
  }

  private missing(path: string): string { return this.opts.missing?.get(path) ?? `Can't find the file "${path}". Put it next to the program (save the program first), or write its full path`; }
  private err(msg: string, at: Pos): never { throw new UBError(msg, at.line, at.col); }

  // ------------------------------------------------------------ included files
  private readIncludes(): void {
    const list: (Stmt & { k: 'includeFile' })[] = [];
    walk(this.prog.main, (s) => { if (s.k === 'includeFile') list.push(s); });
    for (const r of this.prog.routines) walk(r.body, (s) => { if (s.k === 'includeFile') this.err('Include files outside procedures and functions (at the top of a script)', s); });
    for (const s of list) {
      if (s.kind === 'asm') { this.asmLines.push(s); continue; }
      if (this.includes.has(s.name)) this.err(`Two included files are called "${s.name}"`, s);
      if (this.arrays.has(s.name) || this.routines.has(s.name)) this.err(`"${s.name}" is already a list, procedure or function`, s);
      let data = this.opts.files?.get(s.path);
      if (!data) this.err(this.missing(s.path), s);
      const label = 'inc_' + s.name;
      const inc: Include = { kind: s.kind, label, size: data.length, at: s, width: s.width };
      switch (s.kind) {
        case 'data': case 'map':
          if (!data.length) this.err(`"${s.path}" is empty`, s);
          inc.bytes = data;
          if (s.kind === 'map' && data.length % s.width! !== 0) this.warnings.push(new UBError(`"${s.path}" has ${data.length} bytes: not a whole number of rows of ${s.width}`, s.line, s.col));
          break;
        case 'charset': {
          // raw (up to 2048 bytes: 256 characters of 8), or with a 2-byte load address first (.64c, .prg)
          if (data.length > 2048 && data.length <= 2050) data = data.subarray(2);
          if (data.length > 2048 || data.length % 8) this.err(`"${s.path}" isn't a character set: it should be up to 2048 bytes (8 for each character), this is ${data.length}`, s);
          inc.bytes = data;
          inc.size = data.length;
          break;
        }
        case 'picture': {
          // Koala (multicolour): 8000 bitmap + 1000 screen + 1000 colour + background; Art Studio (hires): 8000 + 1000 screen + border
          const body = data.length === 10003 || data.length === 9009 ? data.subarray(2) : data;
          if (body.length === 10001) inc.picture = 'koala';
          else if (body.length === 9007) inc.picture = 'art';
          else this.err(`"${s.path}" isn't a picture I know: a Koala picture (10003 bytes, multicolour) or an Art Studio one (9009 bytes, hires). This is ${data.length} bytes`, s);
          inc.bytes = body;
          inc.size = body.length;
          break;
        }
        case 'sample': {
          const d = decodeSample(data, s.rate, s.path);
          if (typeof d === 'string') this.err(`"${s.path}" ${d}`, s);
          if (d.bytes.length > SAMPLE_MAX) {
            const secs = (d.bytes.length / d.rate).toFixed(1);
            this.err(`"${s.path}" is ${d.bytes.length} bytes (${secs} seconds at ${d.rate} a second): up to ${SAMPLE_MAX} fit. Make it shorter, or lower its rate: include sample "${s.path}" as ${s.name} rate 8000`, s);
          }
          const reu = [...this.includes.values()].reduce((n, x) => n + (x.sample ? x.size : 0), 0);
          if (reu + d.bytes.length > 0x10000) this.err('The samples come to more than 64 KB (REU bank 0): make some shorter or lower their rate', s);
          inc.bytes = d.bytes;
          inc.size = d.bytes.length;
          inc.sample = { rate: d.rate, reu, id: [...this.includes.values()].filter((x) => x.sample).length + 1 };
          if (d.rate > 22050) this.warnings.push(new UBError(`"${s.path}" plays at ${d.rate} samples a second, which takes a lot of memory: rate 11025 or 8000 sounds fine for most effects`, s.line, s.col));
          break;
        }
        case 'music': {
          const h = String.fromCharCode(...data.subarray(0, 4));
          if (h !== 'PSID' && h !== 'RSID') this.err(`"${s.path}" isn't a SID tune (a .sid file starts with PSID)`, s);
          const sid = parseSid(data);
          if (sid.type === 'RSID') this.err(`"${s.path}" is an RSID tune: it runs its own interrupts, so it can't play inside a program. Most tunes are PSID`, s);
          if (!sid.play) this.err(`"${s.path}" sets up its own interrupt (no play address), so it can't play inside a program`, s);
          const from = sid.load, to = sid.load + sid.data.length;
          if (from < 0x0900 || (to > 0xa000 && from < 0xc000) || to > 0xd000) {
            this.err(`"${s.path}" loads at ${hex4(from)}-${hex4(to - 1)}: tunes must sit in $0900-$9FFF or $C000-$CFFF (not over the screen, the BASIC ROM or the chips)`, s);
          }
          inc.tune = { init: sid.init || sid.load, play: sid.play, songs: sid.songs, name: sid.name, ntsc: sid.ntsc };
          inc.fixed = from;
          inc.size = sid.data.length;
          this.blobs.push({ from, bytes: sid.data, what: `tune ${s.name}${sid.name ? ` (${sid.name})` : ''}` });
          break;
        }
      }
      this.includes.set(s.name, inc);
      this.names.set(label, s.name);
    }
  }

  /** Find the places for what has a fixed one. */
  private placeIncludes(): void {
    this.readAsmFiles();
    // character sets: 2 KB places the VIC-II can see (not $1000-$1FFF, where it sees the ROM one)
    for (const inc of this.includes.values()) {
      if (inc.kind !== 'charset') continue;
      const free = [0x3800, 0x3000, 0x2800, 0x2000].find((at) =>
        !(this.usesBitmap && at >= 0x2000) && !this.blobs.some((b) => at < b.from + b.bytes.length && b.from < at + 0x800));
      if (free === undefined) this.err(this.usesBitmap ? 'A bitmap uses $2000-$3FFF, the only place left for a character set: use one or the other' : 'There\'s no room left for this character set ($2000-$3FFF is full)', inc.at);
      inc.fixed = free;
      this.blobs.push({ from: free, bytes: inc.bytes!, what: `character set ${(inc.at as Stmt & { k: 'includeFile' }).name}` });
      this.usesDisplay = true;
    }
    this.blobs.sort((x, y) => x.from - y.from);
    for (let i = 1; i < this.blobs.length; i++) {
      const p = this.blobs[i - 1];
      if (this.blobs[i].from < p.from + p.bytes.length) this.err(`${p.what} and ${this.blobs[i].what} need the same memory (${hex4(this.blobs[i].from)})`, this.prog.codeAt ?? { line: 1, col: 1 });
    }
  }

  // ------------------------------------------------------------ assembler files
  /** A mistake in an assembler file, reported at the line that includes it. */
  private asmError(msg: string, at: { file: string; line: number; col: number }, unit?: number): UBError {
    const u = unit ?? Math.max(0, this.asmUnits.findIndex((x) => x.path === at.file || x.stmts.some((s) => s.at.file === at.file)));
    const s = this.asmLines[u], e = new UBError(`${at.file.replace(/^.*\//, '')}, line ${at.line}: ${msg}`, s.line, s.col);
    e.inFile = { ...at, msg };
    return e;
  }
  private inAsm<T>(f: () => T, unit?: number): T {
    try { return f(); } catch (e) { if (e instanceof AsmFileError) throw this.asmError(e.message, e.at, unit); throw e; }
  }

  /** Read them all (they share their labels), and make the parts with a fixed address. */
  private readAsmFiles(): void {
    if (!this.asmLines.length) return;
    const once = new Set<string>();
    this.asmLines.forEach((s, i) => {
      if (this.asmLines.findIndex((x) => x.path === s.path) !== i) this.err(`"${s.path}" is included twice`, s);
      if (!this.opts.files?.has(s.path)) this.err(this.missing(s.path), s);
      const u = this.inAsm(() => parseAsmFile(s.path, this.opts.files!, i, once), i);
      this.asmUnits.push(u);
      for (const w of u.warnings) this.warnings.push(this.asmError(w.msg, w.at, i));
    });
    const files = this.asmFiles = this.inAsm(() => new AsmFiles(this.asmUnits, {
      consts: this.asmLines[0].consts!,
      outside: (n) => this.asmOutside(n),
      placed: (l) => (l.startsWith('inc_') ? this.includes.get(l.slice(4))?.fixed : undefined),
    }, this.opts.before));
    for (const n of files.names()) {
      const what = this.routines.has(n.name) ? 'a procedure or function' : this.arrays.has(n.name) ? 'a list' : this.includes.has(n.name) ? 'an included file' : this.userLabels.has(n.name) ? 'a label' : '';
      if (what) throw this.asmError(`"${n.name}" is already ${what} in the program: use another name here`, n.at);
    }
    for (const [l, n] of files.readable()) this.names.set(l, n);
    this.asmEarly = true;
    for (const seg of files.segments) {
      if (seg.org === null) continue;
      const m = new Asm(seg.org);
      m.lenient = true;
      this.inAsm(() => files.emit(seg, m), seg.unit);
      m.link();
      const from = seg.org, to = m.pc, bad = (msg: string): never => { throw this.asmError(msg, seg.at, seg.unit); };
      if (to === from) continue;
      if (from >= 0x0801 && from < 0x0900) bad(`This starts at ${hex4(from)}, where the program itself goes: a file that's a program of its own can't be included. Take its "* =" and its BASIC line out, and call its start label from the program`);
      if (from < 0x0900) bad(`Code can't be loaded at ${hex4(from)}: use $0900 or higher`);
      if (to > 0xa000 && from < 0xc000) bad(`This is at ${hex4(from)}-${hex4(to - 1)}, under the BASIC ROM ($A000-$BFFF): use $0900-$9FFF or $C000-$CFFF`);
      if (to > 0xd000) bad(`This is at ${hex4(from)}-${hex4(to - 1)}: use $0900-$9FFF or $C000-$CFFF (the chips and the KERNAL ROM are above)`);
      this.blobs.push({ from, bytes: Uint8Array.from(m.out), what: `assembler code from ${seg.path.replace(/^.*[\\/]/, '')}` });
    }
    this.asmEarly = false;
  }

  /** The label of something in the program an assembler file names. */
  private asmOutside(name: string): string | undefined {
    const inc = this.includes.get(name);
    if (inc) return inc.kind === 'sample' ? undefined : inc.label;
    const l = this.arrays.get(name)?.label ?? (this.userLabels.has(name) ? 'u_' + name : undefined) ?? this.routines.get(name)?.label;
    if (l) return l;
    if (this.prog.explicit ? !this.dims.has(name) : !this.asmEarly && !this.globalsSet.has(name) && !this.globalsRead.has(name)) return undefined;
    this.asmVars.add(name);
    return name.endsWith('$') ? 'tv_' + name.slice(0, -1) : 'v_' + name;
  }

  /** The assembler code without an address of its own goes in after the program's procedures. */
  private asmInProgram(): void {
    for (const seg of this.asmFiles?.segments ?? []) {
      if (seg.org !== null || !seg.stmts.length) continue;
      this.a.section(`assembler file ${seg.path.replace(/^.*[\\/]/, '')}`);
      this.inAsm(() => this.asmFiles!.emit(seg, this.a), seg.unit);
    }
  }

  /** A label in an assembler file used as a command: up to three values go in A, X and Y. */
  private callAsm(name: string, args: Expr[], at: Pos): boolean {
    if (!this.asmFiles?.names().some((n) => n.name === name && n.def === 'label')) return false;
    if (args.length > 3) this.err(`${name} is machine code: it takes up to 3 values, in A, X and Y`, at);
    const a = this.a;
    args.forEach((x, i) => {
      if (isText(x)) this.err(`${name} is machine code: it takes numbers, not text`, x);
      this.ev(x);
      if (i < args.length - 1) a.op('PHA');
    });
    if (args.length === 3) { a.op('TAY'); a.op('PLA'); a.op('TAX'); a.op('PLA'); }
    if (args.length === 2) { a.op('TAX'); a.op('PLA'); }
    a.op('JSR', 'abs', this.asmFiles.operand(name)!);
    return true;
  }

  /** zero bytes, and the fixed included files that sit there, up to addr */
  private padTo(m: Asm, addr: number): void {
    while (m.pc < addr) {
      const b = this.blobs.find((x) => x.from === m.pc);
      if (b) { m.bytes(...b.bytes); continue; }
      const next = Math.min(addr, ...this.blobs.filter((x) => x.from > m.pc).map((x) => x.from));
      m.bytes(...new Array(next - m.pc).fill(0));
    }
  }

  /** The first place from `from` where `size` bytes miss every fixed thing. */
  private freePlace(size: number, from: number): number | undefined {
    if (this.opts.devMachine) from = Math.max(from, DM_START);
    const busy: [number, number][] = this.blobs.map((b) => [b.from, b.from + b.bytes.length]);
    if (this.usesBitmap) busy.push([0x2000, 0x4000]);
    if (this.early) busy.push([EARLY_FRAMES, EARLY_FRAMES + this.frames.size * 64]);
    if (this.prog.screenAt) busy.push([this.a.screen, this.a.screen + 0x400]);
    const starts = [from, ...busy.map(([, e]) => (e + 0xff) & ~0xff)].filter((x) => x >= from).sort((x, y) => x - y);
    return starts.find((c) => c + size <= 0xa000 && !busy.some(([f, e]) => c < e && f < c + size));
  }

  // ------------------------------------------------------------ before code
  private prepass(): void {
    if (this.prog.sid2) this.a.sid2 = this.prog.sid2.addr;
    for (const r of this.prog.routines) {
      if (this.routines.has(r.name)) this.err(`There are two functions or procedures called "${r.name}"`, r);
      const params = r.params.map((p) => p.name);
      if (new Set(params).size !== params.length) this.err(`"${r.name}" has two parameters with the same name`, r);
      const info: RInfo = { r, label: 'r_' + r.name, params, locals: new Set(), dims: new Map(), kept: new Set(), shared: new Set(), calls: [] };
      this.names.set(info.label, LIB_NAMES[r.name] ?? r.name);
      this.routines.set(r.name, info);
      for (const p of r.params) if (p.def) walkExpr(p.def, (e) => this.defaults.add(e));
    }
    const scan = (body: Stmt[], info: RInfo | null) => walk(body, (s) => {
      if (s.k === 'dimVar') {
        const mine = info ? info.dims : this.dims;
        if (mine.has(s.name)) this.err(`"${s.name}" already has a dim`, s);
        if (info?.params.includes(s.name)) this.err(`"${s.name}" is already a parameter of "${info.r.name}", so it needs no dim`, s);
        if (this.routines.has(s.name)) this.err(`"${s.name}" is already a function or procedure`, s);
        mine.set(s.name, s);
        if (s.keep) info?.kept.add(s.name);
      }
      if (s.k === 'dim') {
        if (this.arrays.has(s.name)) this.err(`The array "${s.name}" is made twice`, s);
        if (this.routines.has(s.name)) this.err(`"${s.name}" is already a function or procedure`, s);
        const size = s.dims.reduce((n, d) => n * (d + 1), 1);
        const isText = s.name.endsWith('$');
        if (isText && size * this.textBytes > 0x6000) this.err(`"${s.name}" would need ${size * this.textBytes} bytes (each text takes ${this.textBytes}): make it smaller`, s);
        const label = 'a_' + s.name.replace('$', '_s');
        this.arrays.set(s.name, { dims: s.dims, label, at: s });
        this.names.set(label, s.name + '()');
        this.a.bss(label, size * (isText ? this.textBytes : 2));
      } else if (s.k === 'label') {
        if (this.userLabels.has(s.name)) this.err(`There are two labels called "${s.name}"`, s);
        this.userLabels.set(s.name, s);
        this.labelIn.set(s.name, info);
        this.names.set('u_' + s.name, 'label ' + s.name);
      } else if (info && s.k === 'shared') s.names.forEach((n) => info.shared.add(n));
      else if (info) for (const t of this.setBy(s)) if (!t.idx && !info.params.includes(t.name)) info.locals.add(t.name);
      if (info) {
        if (s.k === 'call' && this.routines.has(s.name)) info.calls.push({ name: s.name, at: s });
        walkExprs(s, (e) => { if (e.k === 'call' && this.routines.has(e.name)) info.calls.push({ name: e.name, at: e }); });
      }
    });
    // sprites: frames from sprite define / include sprites, and whether the sprite interrupt is needed
    const addFrame = (n: number, data: number[], at: Pos) => {
      if (this.frames.has(n)) this.err(`Frame ${n} is made twice (by "sprite define" or "include sprites")`, at);
      this.frames.set(n, data);
    };
    const spriteKinds = new Set(['spriteOnOff', 'spriteSet', 'spriteDefine', 'includeSprites', 'move', 'stopSprite', 'waitSprite', 'animate']);
    const soundKinds = new Set(['volume', 'voiceGate', 'voiceSet', 'play', 'stopMusic', 'waitMusic', 'sound', 'filter']);
    const bitmapOps = new Set<CmdOp>(['plot', 'unplot', 'line', 'box', 'fbox', 'circle', 'fcircle', 'bclear', 'tri', 'ftri']);
    const displayOps = new Set<CmdOp>(['mode', 'scrollx', 'scrolly', 'columns', 'rows', 'screen']);
    const cases = (body: Stmt[]) => walk(body, (s) => { if (s.k === 'cmd' && s.op === 'charset' && foldConst(s.args[0])) this.lower = true; });
    cases(this.prog.main);
    this.prog.routines.forEach((r) => cases(r.body));
    const look = (body: Stmt[]) => walk(body, (s) => {
      if (s.k === 'cmd') {
        if (bitmapOps.has(s.op)) this.usesBitmap = true;
        if (s.op === 'mode') { const m = foldConst(s.args[0]); if (m === undefined || m >= 3) this.usesBitmap = true; }
        if (displayOps.has(s.op)) this.usesDisplay = true;
      }
      walkExprs(s, (e) => { if (e.k === 'call' && e.name === 'point') this.usesBitmap = true; });
      if (s.k === 'showPicture' || s.k === 'drawText') this.usesBitmap = true;
      if (s.k === 'label') this.dataAt.set(s.name, this.data.length);
      if (s.k === 'data') this.addData(s.items, s);
      if (s.k === 'data' || s.k === 'read' || s.k === 'restore') this.usesData = true;
      walkExprs(s, (e) => { if (e.k === 'call' && e.name === '$dleft') this.usesData = true; });
      if (s.k === 'playTune') this.usesTune = true;
      if (s.k === 'charsetUse') this.usesDisplay = true;
      if (spriteKinds.has(s.k)) this.usesSprites = true;
      if (soundKinds.has(s.k) && s.k !== 'stopMusic') this.usesSound = true;
      // A variable can select either chip at runtime.
      const vv = s.k === 'voiceGate' || s.k === 'voiceSet' ? s.v : s.k === 'filter' ? s.v : undefined;
      if (vv) { const c = foldConst(vv); if (c === undefined || (c >= 4 && c <= 6)) this.a.sid2 = this.prog.sid2?.addr ?? 0xd420; }
      walkExprs(s, (e) => { if (e.k === 'sprite' || e.k === 'hits' || e.k === 'bghit') this.usesSprites = true; });
      if (s.k === 'spriteDefine') addFrame(s.frame, s.data, s);
      else if (s.k === 'includeSprites') {
        const data = this.opts.files?.get(s.path);
        if (!data) this.err(this.missing(s.path), s);
        let got: Uint8Array[];
        try { got = readSpriteFile(s.path, data).sprites; } catch (e) { this.err(`"${s.path}" isn't a sprite file I can read: ${(e as Error).message}`, s); }
        if (!got.length) this.err(`"${s.path}" has no sprites in it`, s);
        if (s.frame + got.length > 256) this.err(`"${s.path}" has ${got.length} sprites: starting at frame ${s.frame} they'd go past frame 255`, s);
        got.forEach((d, i) => addFrame(s.frame + i, [...d.slice(0, 63)], s));
      }
    });
    look(this.prog.main);
    this.prog.routines.forEach((r) => look(r.body));
    const rasterUse = (body: Stmt[]) => walk(body, (s) => {
      if (s.k === 'disk') this.usesDisk = true;
      walkExprs(s, (e) => { if (e.k === 'call' && ['$exists', '$derr', '$dmsg$'].includes(e.name)) this.usesDisk = true; });
      if (s.k === 'onRaster') { this.usesRaster = true; this.rasterProcs.add(s.name); }
      if (s.k === 'stopRaster') this.usesRaster = true;
      walkExprs(s, (e) => { if (e.k === 'call' && e.name.startsWith('$mouse')) this.usesMouse = true; });
      if (s.k === 'cmd' && s.op === 'mousePort') this.usesMouse = true;
    });
    rasterUse(this.prog.main);
    this.prog.routines.forEach((r) => rasterUse(r.body));
    this.readIncludes();
    scan(this.prog.main, null);
    for (const info of this.routines.values()) {
      scan(info.r.body, info);
      info.shared.forEach((n) => info.locals.delete(n));
      // a structure's fields are the main program's, unless the procedure has a dim for it
      for (const n of info.locals) if (n.includes('.') && !info.dims.has(n)) info.locals.delete(n);
    }
    // a name is one thing: a variable or a list, the procedure's own or the main program's
    for (const [n, at] of [...this.dims, ...[...this.routines.values()].flatMap((i) => [...i.dims])]) {
      if (this.arrays.has(n)) this.err(`"${n}" is a list and a variable: give one of them another name`, at);
    }
    for (const info of this.routines.values()) {
      for (const [n, at] of info.dims) if (info.shared.has(n)) this.err(`"${n}" is shared with the main program here, so it can't have a dim of its own too`, at);
      if (this.prog.explicit) walk(info.r.body, (s) => {
        if (s.k === 'shared') for (const n of s.names) if (!this.dims.has(n) && !this.arrays.has(n)) this.undeclared(n, s, this.dims.keys(), ' in the main program');
      });
    }
    // no recursion yet: locals live in fixed places
    const state = new Map<string, number>();
    const visit = (name: string, path: string[]) => {
      if (state.get(name) === 2) return;
      state.set(name, 1);
      for (const c of this.routines.get(name)!.calls) {
        if (state.get(c.name) === 1) {
          const loop = [...path.slice(path.indexOf(c.name)), c.name];
          this.err(loop.length === 2 ? `"${c.name}" calls itself. Functions that call themselves come in a later version`
            : `These call each other in a loop: ${loop.join(' → ')}. Functions that call themselves come in a later version`, c.at);
        }
        visit(c.name, [...path, c.name]);
      }
      state.set(name, 2);
    };
    for (const name of this.routines.keys()) visit(name, [name]);
    this.placeIncludes();
    this.checkRaster();
  }

  /** the variables (and list elements) a statement puts something in */
  private setBy(s: Stmt): Target[] {
    switch (s.k) {
      case 'assign': case 'input': case 'increase': return [s.target];
      case 'for': return [s.v];
      case 'dimVar': return [{ line: s.line, col: s.col, name: s.name }];
      case 'read': return s.targets;
      case 'swap': return [s.a, s.b];
      case 'copyStruct': return (s.swap ? [s.a, s.b] : [s.a]).flatMap((t) => s.fields.map((f) => fieldOf(t, f)));
      case 'call': {
        const params = this.routines.get(s.name)?.r.params ?? [];
        return s.args.flatMap((e, i) => (params[i]?.byref && e.k === 'var' ? [{ line: e.line, col: e.col, name: e.name }] : []));
      }
    }
    return [];
  }

  /** a data line: $FF and two bytes for a number, or a text's length and characters */
  private addData(items: (number | string)[], at: Pos): void {
    // lengths 254 and 255 mark the end of the data and a number
    const max = Math.min(this.a.textMax, 253);
    for (const v of items) {
      if (typeof v === 'number') this.data.push(0xff, v & 0xff, (v >> 8) & 0xff);
      else {
        if (v.length > max) this.err(`A text in data holds at most ${max} characters; this has ${v.length}`, at);
        this.data.push(v.length, ...this.chars(v));
      }
    }
  }

  /**
   * Raster procedures run in the middle of whatever the program is doing, so they must be quick
   * and leave the rest alone: no printing, waiting, text or sound, and nothing they call may also
   * be called by the rest of the program (its parameters and locals would get mixed up).
   */
  private checkRaster(): void {
    // stop raster name: it must be a raster procedure
    const s2 = (body: Stmt[]) => walk(body, (s) => {
      if (s.k === 'stopRaster' && s.name && !this.rasterProcs.has(s.name)) this.err(`"${s.name}" never runs on a raster line (there's no "on raster … call ${s.name}")`, s);
    });
    s2(this.prog.main); this.prog.routines.forEach((r) => s2(r.body));
    if (!this.rasterProcs.size) return;
    const where: Pos[] = [];
    walk(this.prog.main, (s) => { if (s.k === 'onRaster') where.push(s); });
    for (const r of this.prog.routines) walk(r.body, (s) => { if (s.k === 'onRaster') where.push(s); });
    const firstAt = (name: string) => {
      let at: Pos | undefined;
      const f = (body: Stmt[]) => walk(body, (s) => { if (!at && (s.k === 'onRaster' || s.k === 'stopRaster') && s.name === name) at = s; });
      f(this.prog.main); this.prog.routines.forEach((r) => f(r.body));
      return at!;
    };
    if (this.rasterProcs.size > 8) this.err(`Up to 8 procedures can run on raster lines; this program has ${this.rasterProcs.size}`, where[8] ?? where[0]);
    for (const name of this.rasterProcs) {
      const info = this.routines.get(name);
      const at = firstAt(name);
      if (!info) this.err(`There's no procedure called "${name}". Make one: procedure ${name} … end procedure`, at);
      if (info.r.isFunction) this.err(`"${name}" is a function: on raster needs a procedure`, at);
      if (info.params.length) this.err(`"${name}" has parameters: a raster procedure can't be given values (use variables the program sets)`, at);
    }
    // what runs in the interrupt, and what the rest of the program calls
    const reach = (roots: string[]) => {
      const seen = new Set<string>();
      const go = (n: string) => { if (seen.has(n) || !this.routines.has(n)) return; seen.add(n); this.routines.get(n)!.calls.forEach((c) => go(c.name)); };
      roots.forEach(go);
      return seen;
    };
    const inIrq = reach([...this.rasterProcs]);
    this.irqRoutines = inIrq;
    const mainCalls: string[] = [];
    walk(this.prog.main, (s) => {
      if (s.k === 'call') mainCalls.push(s.name);
      walkExprs(s, (e) => { if (e.k === 'call' && this.routines.has(e.name)) mainCalls.push(e.name); });
    });
    const inMain = reach(mainCalls);
    for (const n of inIrq) {
      if (inMain.has(n)) {
        const info = this.routines.get(n)!;
        this.err(this.rasterProcs.has(n)
          ? `"${n}" runs on a raster line, so the rest of the program can't call it too (both could be in it at once). Put what they share in another procedure for each`
          : `"${n.replace(/^ub_/, '')}" is called from a raster procedure and from the rest of the program: both could be in it at once. Give the raster procedure its own copy`, info.r);
      }
    }
    // what a raster procedure may do
    const okCmd = new Set<CmdOp>(['setchar', 'setcolour', 'screen', 'charset', 'scrollx', 'scrolly', 'columns', 'rows', 'copy', 'fillmem', 'sys', 'resetTimer']);
    const why = (s: Stmt): string | null => {
      switch (s.k) {
        case 'print': case 'cls': case 'input': return 'print or clear the screen (printing takes far too long and gets mixed up with the program\'s own)';
        case 'waitFrames': case 'waitSeconds': case 'waitKey': case 'waitSprite': case 'waitFire': case 'waitMusic': return 'wait';
        case 'forever': return 'loop forever';
        case 'end': return 'end the program';
        case 'gosub': return 'use gosub';
        case 'goto': return 'use goto (it would leave the interrupt half done)';
        case 'volume': case 'voiceGate': case 'voiceSet': case 'play': case 'stopMusic': case 'sound': case 'filter': case 'playTune': return 'make sounds (the frame work plays them)';
        case 'move': case 'animate': case 'stopSprite': return 'move, glide or animate sprites (sprite x(n) = … works)';
        case 'showPicture': return 'show a picture';
        case 'cmd': return okCmd.has(s.op) ? null : s.op === 'reverse' ? 'print'
          : s.op === 'waitRaster' ? 'wait'
          : s.op === 'mode' ? 'change the mode (mode clears the screen; for a split screen poke $D011, $D016 and $D018)'
          : s.op === 'fill' ? 'use fill (it shares its work space with the program: use fillmem, or char() and charcolour())'
          : 'draw on the bitmap';
        case 'spriteSet': return s.prop === 'speedx' || s.prop === 'speedy' ? 'set a sprite\'s speed' : null;
        case 'assign': case 'increase': return s.target.name.endsWith('$') ? 'use text' : null;
        case 'swap': return s.a.name.endsWith('$') ? 'use text' : null;
        case 'copyStruct': return s.fields.some((f) => f.endsWith('$')) ? 'use text' : null;
        case 'waitFrac': return 'wait';
        case 'printCentre': return 'print';
        case 'drawText': return 'draw on the bitmap';
        case 'data': case 'read': case 'restore': return 'read data (the program may be in the middle of it)';
        case 'shuffle': return 'shuffle (it takes too long)';
        case 'sort': return 'sort (it takes too long)';
        case 'disk': return 'use the disk';
        case 'playSample': case 'stopSample': return 'play samples';
        case 'ultimate': return 'send Ultimate commands';
      }
      return null;
    };
    for (const n of inIrq) {
      const info = this.routines.get(n)!;
      walk(info.r.body, (s) => {
        const no = why(s);
        if (no) this.err(`"${n}" runs on a raster line, so it can't ${no}. Keep raster procedures short: colours, scrolling, sprite places, pokes`, s);
        walkExprs(s, (e) => {
          if (s.k === 'debugPrint' && e.k === 'str') return;
          const bad = e.k === 'str' || (e.k === 'var' && e.name.endsWith('$')) ? 'use text'
            : e.k === 'key' ? 'read the keyboard (key)'
            : e.k === 'call' && (TEXT_BUILTINS.has(e.name) || ['len', 'val', 'asc', 'instr'].includes(e.name)) ? 'use text'
            : e.k === 'call' && e.name === 'point' ? 'read the bitmap'
            : e.k === 'call' && e.name === '$dleft' ? 'read data'
            : e.k === 'call' && ['$exists', '$derr', '$dmsg$'].includes(e.name) ? 'use the disk'
            : e.k === 'call' && (e.name === '$utime$' || e.name === '$umodel$') ? 'send Ultimate commands' : null;
          if (bad) this.err(`"${n}" runs on a raster line, so it can't ${bad}`, e);
        });
      });
    }
  }

  private startup(): void {
    const a = this.a;
    a.bss('__sp', 1);
    // under the BASIC ROM: switch BASIC off (KERNAL stays on) while the program runs. The
    // switch back happens here at $080D (or in the loader), never under the ROM itself.
    if (this.basicOff && !this.prog.codeAt) {
      a.op('LDA', 'imm', 0x36); a.op('STA', 'zp', 0x01);
      a.op('JSR', 'abs', '__main');
      a.op('LDA', 'imm', 0x37); a.op('STA', 'zp', 0x01); a.op('RTS');
      a.label('__main');
    }
    // clear the variables
    const l = a.fresh(), d = a.fresh();
    a.op('LDA', 'imm', { l: '__bss', part: 'lo' }); a.op('STA', 'zp', PTR);
    a.op('LDA', 'imm', { l: '__bss', part: 'hi' }); a.op('STA', 'zp', PTR + 1);
    a.op('LDY', 'imm', 0);
    a.label(l);
    a.op('LDA', 'zp', PTR); a.op('CMP', 'imm', { l: '__bssEnd', part: 'lo' });
    a.op('LDA', 'zp', PTR + 1); a.op('SBC', 'imm', { l: '__bssEnd', part: 'hi' }); a.op('BCS', 'rel', d);
    a.op('TYA'); a.op('STA', 'izy', PTR);
    a.op('INC', 'zp', PTR); a.op('BNE', 'rel', l); a.op('INC', 'zp', PTR + 1); a.op('JMP', 'abs', l);
    a.label(d);
    a.op('TSX'); a.op('STX', 'abs', '__sp');
    if (this.prog.screenAt) {
      // screen at: the VIC-II shows it and the KERNAL prints there (clearing it sets up its line table)
      const scr = a.screen;
      a.op('LDA', 'imm', scr >> 8); a.op('STA', 'abs', 0x0288);
      a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 0x0f); a.op('ORA', 'imm', (scr >> 6) & 0xf0); a.op('STA', 'abs', 0xd018);
      a.op('LDA', 'imm', 147); a.op('JSR', 'abs', CHROUT);
    }
    if (usesRandom(this.prog)) { this.used.add('randomize'); a.op('JSR', 'abs', 'rt_randomize'); }
    if (this.usesBitmap) { a.bss('rt_pen', 1); a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_pen'); }
    if (this.usesSprites) {
      // every sprite starts showing the first frame
      this.use('sprframe');
      a.op('LDA', 'abs', 'rt_frames'); a.op('LDX', 'imm', 7);
      const l = a.fresh();
      a.label(l); a.op('STA', 'abx', a.screen + 0x3f8); a.op('DEX'); a.op('BPL', 'rel', l);
    }
    if (this.usesSound) a.op('JSR', 'abs', this.use('sndinit'));
    // the interrupt runs from now on
    // the first included character set is on from the start
    const font = [...this.includes.values()].find((i) => i.kind === 'charset');
    if (font) { a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 0xf1); a.op('ORA', 'imm', (font.fixed! >> 10) & 0x0e); a.op('STA', 'abs', 0xd018); }
    if (this.usesTune) { a.bss('rt_tuneon', 1); }
    if (this.usesRaster) {
      // the raster table starts with just the frame entry
      this.use('rsync');
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_rn');
      a.op('LDA', 'imm', FRAME_LINE); a.op('STA', 'abs', 'rt_rll');
    }
    if (this.usesMouse) {
      // the pointer starts in the middle; the mouse is in port 1 unless the program says
      this.use('mframe');
      a.op('LDA', 'imm', 160); a.op('STA', 'abs', 'rt_mx'); a.op('LDA', 'imm', 100); a.op('STA', 'abs', 'rt_my');
      a.op('LDA', 'imm', 0x40); a.op('STA', 'abs', 'rt_msel');
    }
    if (this.usesData) this.restore();
    if (this.usesDisk) { a.bss('rt_dev', 1); a.op('LDA', 'imm', 8); a.op('STA', 'abs', 'rt_dev'); }
    // samples go into REU bank 0, where the Ultimate's sample player reads them
    for (const inc of this.includes.values()) {
      if (!inc.sample) continue;
      a.bss('rt_av', 12);
      const set = (off: number, v: Operand) => { a.op('LDA', 'imm', v); a.op('STA', 'abs', { l: 'rt_av', off }); };
      set(0, { l: inc.label, part: 'lo' }); set(1, { l: inc.label, part: 'hi' }); set(2, 0);
      set(4, inc.sample.reu & 0xff); set(5, inc.sample.reu >> 8); set(6, inc.size & 0xff); set(7, inc.size >> 8);
      a.op('LDA', 'imm', 0x90); this.jsr('reudma');
    }
    if (this.usesIrq) a.op('JSR', 'abs', this.use('irqon'));
  }

  /** the next "read" takes the data from here (byte `at` of it) */
  private restore(at = 0): void {
    this.a.bss('rt_dptr', 2);
    this.a.op('LDA', 'imm', { l: 'rt_data', off: at, part: 'lo' }); this.a.op('STA', 'abs', 'rt_dptr');
    this.a.op('LDA', 'imm', { l: 'rt_data', off: at, part: 'hi' }); this.a.op('STA', 'abs', { l: 'rt_dptr', off: 1 });
  }

  private get usesIrq(): boolean { return this.usesSprites || this.usesSound || this.usesTune || this.usesRaster || this.usesMouse; }

  /**
   * Raster interrupts: each interrupt is for one entry of the table (rt_ri). Set up the next one,
   * then run this one: a procedure (with the program's work space kept safe around it), or the
   * frame entry, which goes on to the frame work below. A procedure that took long enough for the
   * next entry's line to go by runs that one straight away rather than missing it.
   */
  /** load, save, directory, disk device */
  private diskStmt(s: Stmt & { k: 'disk' }): void {
    const a = this.a;
    const named = (fn: () => void) => {
      this.needText(s.name!);
      const src = this.textSource(s.name!);
      this.setPtr(T1, src.label); fn();
      if (src.temp) this.release();
    };
    switch (s.op) {
      case 'device': {
        const v = foldConst(s.args[0]);
        if (v !== undefined && (v < 8 || v > 30)) this.err('Drives are numbered 8 to 30 (8 is the usual one)', s.args[0]);
        this.ev(s.args[0]); a.op('STA', 'abs', 'rt_dev');
        return;
      }
      case 'directory': this.jsr('ddir'); return;
      case 'load': {
        const to = s.args[0] ? foldConst(s.args[0]) : undefined;
        if (to !== undefined && to < 0x0400) this.warnings.push(new UBError(`Loading to ${hex4(to & 0xffff)}: below $0400 are the C64's own work areas`, s.line, s.col));
        if (s.args[0]) this.toArgs(s.args);
        a.bss('rt_av', 12);
        a.op('LDA', 'imm', s.args[0] ? 1 : 0); a.op('STA', 'abs', { l: 'rt_av', off: 2 });
        named(() => this.jsr('dload'));
        return;
      }
      case 'save': {
        // the drive reads * ? , : = in a scratch command as patterns and lists: "save" would delete other files
        const nm = s.name!;
        if (nm.k === 'str' && /[*?,:=]/.test(nm.v)) this.err(`A file name to save can't have * ? , : or = in it ("${nm.v}"): the drive would take it as a pattern and delete other files`, nm);
        this.toArgs(s.args);
        named(() => this.jsr('dsave'));
        return;
      }
    }
  }

  private irqTap(name: string, mode: string, arg?: Operand): void {
    const label = typeof arg === 'string' ? arg : typeof arg === 'object' ? arg.l : undefined;
    if (name === 'JSR') {
      // the raster table routines touch only their own bytes; user routines here are tapped too
      if (label && (label.startsWith('r_') || ['rt_rsplit', 'rt_rstop', 'rt_rstopall'].includes(label))) return;
      this.irqAll = true;
      return;
    }
    if (typeof arg === 'number' && ['zp', 'zpx', 'zpy', 'izx', 'izy'].includes(mode)) {
      this.irqZp.add(arg);
      if (mode === 'izx' || mode === 'izy') this.irqZp.add(arg + 1);
    }
    if (label === 'rt_av') this.irqAv = true;
  }

  private rasterIrq(): void {
    const a = this.a;
    a.bss('rt_rin', 1); a.bss('rt_rcur', 1);
    const k = a.fresh(), user = a.fresh(), again = a.fresh(), out = a.fresh();
    a.label('rt_rdisp');
    a.op('LDX', 'abs', 'rt_ri');
    a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 'rt_rcur');
    a.op('LDA', 'abx', 'rt_rpl'); a.op('STA', 'abs', { l: 'rt_rjsr', off: 1 });
    a.op('LDA', 'abx', 'rt_rph'); a.op('STA', 'abs', { l: 'rt_rjsr', off: 2 });
    a.op('INX'); a.op('CPX', 'abs', 'rt_rn'); a.op('BCC', 'rel', k); a.op('LDX', 'imm', 0);
    a.label(k); a.op('STX', 'abs', 'rt_ri');
    a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 0xd012);
    a.op('LDA', 'abs', { l: 'rt_rjsr', off: 2 }); a.op('BNE', 'rel', user); a.op('JMP', 'abs', 'rt_rframe');
    a.label(user);
    // keep safe what the raster procedures touch (all the work space when they use runtime routines)
    const zps = WORK_ZP.filter((z) => this.irqAll || this.irqZp.has(z));
    if (this.irqAll || this.irqAv) a.bss('rt_av', 12);
    const keep: [Operand, boolean][] = [...zps.map((z) => [z, true] as [Operand, boolean]),
      ...(this.irqAll || this.irqAv ? Array.from({ length: 12 }, (_, i) => [{ l: 'rt_av', off: i }, false] as [Operand, boolean]) : [])];
    for (const [m, zp] of keep) { a.op('LDA', zp ? 'zp' : 'abs', m); a.op('PHA'); }
    a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_rin');
    a.label('rt_rjsr'); a.op('JSR', 'abs', 0);
    a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_rin');
    for (const [m, zp] of [...keep].reverse()) { a.op('PLA'); a.op('STA', zp ? 'zp' : 'abs', m); }
    // has the beam already gone past the next entry's line?
    a.op('LDX', 'abs', 'rt_ri'); a.op('BEQ', 'rel', out);
    a.op('LDA', 'abs', 0xd011); a.op('BMI', 'rel', again);
    a.op('LDA', 'abx', 'rt_rll'); a.op('CMP', 'abs', 0xd012); a.op('BEQ', 'rel', again); a.op('BCS', 'rel', out);
    a.label(again); a.op('LDA', 'imm', 1); a.op('STA', 'abs', 0xd019); a.op('JMP', 'abs', 'rt_rdisp');
    a.label(out); a.op('JMP', 'abs', 0xea81);
    a.label('rt_rframe');
    this.names.set('rt_rdisp', 'raster interrupt: which entry');
    this.names.set('rt_rjsr', 'run the raster procedure');
    this.names.set('rt_rframe', 'frame work');
  }

  // ------------------------------------------------------------ names
  /** The address label of a plain variable. */
  private inc(name: string, at: Pos, kind: Include['kind']): Include {
    const f = this.includes.get(name);
    const what = { charset: 'character set', picture: 'picture', music: 'tune', data: 'data', map: 'map', sample: 'sample' }[kind];
    if (!f) this.err(`There's no ${what} called "${name}". Include it first: include ${kind} "file" as ${name}`, at);
    if (f.kind !== kind) this.err(`"${name}" isn't a ${what}`, at);
    return f;
  }

  /** stop the tune and let its voices go */
  private tuneOff(): void {
    const a = this.a;
    a.bss('rt_tuneon', 1);
    a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_tuneon');
    for (const r of [0xd404, 0xd40b, 0xd412]) a.op('STA', 'abs', r);
  }

  private undeclared(name: string, at: Pos, names: Iterable<string>, where = ''): never {
    const hint = COLOURS[name] !== undefined ? `Did you mean C_${name.toUpperCase()}?` : (() => { const near = closest(name, names); return near && `Did you mean ${near}?`; })() ?? `Add dim ${name}`;
    this.err(`"${name}" has no dim${where}, and with option explicit every variable needs one. ${hint}`, at);
  }

  /** option explicit: is there a dim for this variable, before this place? */
  private needDim(name: string, at: Pos): void {
    const r = this.cur;
    if (name.includes('.') && !(r?.dims ?? this.dims).has(name) && !this.dims.has(name)) this.err(`There's no "${name}"`, at);
    if (!this.prog.explicit || r?.r.lib || r?.params.includes(name)) return;
    const own = !!r?.locals.has(name);
    const d = (own ? r!.dims : this.dims).get(name);
    if (!d) {
      if (own && this.dims.has(name)) this.err(`"${name}" is the main program's. To change it in "${r!.r.name}" add shared ${name}; for a separate one add dim ${name}`, at);
      this.undeclared(name, at, [...(r ? [...r.params, ...r.dims.keys()] : []), ...this.dims.keys()]);
    }
    // a procedure can be written above the main program's dims: it runs when it's called
    if ((r && !own) || this.defaults.has(at)) return;
    const script = (line: number) => (this.prog.scriptEnds ?? []).filter((e) => e < line).length;
    if (script(at.line) === script(d.line) && (at.line < d.line || (at.line === d.line && at.col < d.col))) this.err(`"${name}" is used before its dim: put the dim above this`, at);
  }

  private varLabel(name: string, at: Pos, writing: boolean): string {
    if (name.startsWith('#')) return name.slice(1);
    if (this.includes.has(name)) this.err(`"${name}" is an included file: ${name}(i) reads it, address of ${name} gives where it is`, at);
    if (name.endsWith('$')) this.err(`"${name}" holds text, not a number. len(${name}) gives its length, val(${name}) reads a number from it`, at);
    if (this.routines.has(name)) this.err(`"${name}" is a ${this.routines.get(name)!.r.isFunction ? 'function' : 'procedure'}, not a variable`, at);
    if (this.arrays.has(name)) this.err(`"${name}" is an array: use ${name}(number)`, at);
    this.needDim(name, at);
    const r = this.cur;
    if (r) {
      if (r.params.includes(name)) return this.slot(`p_${r.r.name}_${name}`, `${r.r.name}.${name}`);
      if (r.locals.has(name)) return this.slot(`l_${r.r.name}_${name}`, `${r.r.name}.${name}`);
    }
    if (writing) this.globalsSet.add(name);
    else if (!this.globalsRead.has(name)) this.globalsRead.set(name, at);
    return this.slot('v_' + name, name);
  }
  private slot(label: string, name?: string): string {
    this.a.bss(label, 2);
    if (name && !this.names.has(label)) this.names.set(label, name.replace(LIB_VAR, ''));
    return label;
  }
  private hiddenVar(): string { return this.slot(`t_${this.hidden++}`, '(work space)'); }

  // ------------------------------------------------------------ text
  private tslot(label: string, name?: string): string {
    this.a.bss(label, this.textBytes);
    if (name && !this.names.has(label)) this.names.set(label, name.replace(LIB_VAR, ''));
    return label;
  }

  /** the buffer of a text variable (name ends in $) */
  private textLabel(name: string, at: Pos, writing: boolean): string {
    if (name.startsWith('#')) return name.slice(1, -1);
    if (this.arrays.has(name)) this.err(`"${name}" is a list: use ${name}(number)`, at);
    this.needDim(name, at);
    const base = name.slice(0, -1);
    const r = this.cur;
    if (r) {
      if (r.params.includes(name)) return this.tslot(`tp_${r.r.name}_${base}`, `${r.r.name}.${name}`);
      if (r.locals.has(name)) return this.tslot(`tl_${r.r.name}_${base}`, `${r.r.name}.${name}`);
    }
    if (writing) this.globalsSet.add(name);
    else if (!this.globalsRead.has(name)) this.globalsRead.set(name, at);
    return this.tslot('tv_' + base, name);
  }

  /** a text work buffer (give it back with release(), last taken first) */
  private tempText(): string { return this.tslot(`tt_${this.cur ? this.cur.r.name.replace('$', '_s') : 'main'}_${this.tdepth++}`, '(text work space)'); }
  private release(n = 1): void { this.tdepth -= n; }

  /** Text as the C64 has it. With "charset lower" in the program, capitals and small letters are kept as typed. */
  private chars(text: string): number[] {
    const b = petscii(text);
    return this.lower ? b.map((c, i) => (/[A-Z]/.test(text[i]) ? c + 0x80 : c)) : b;
  }

  private lstr(text: string, at: Pos, raw = false): string {
    if (raw) {
      let l = this.rawStrings.get(text);
      if (!l) { l = `lr_${this.rawStrings.size}`; this.rawStrings.set(text, l); this.names.set(l, `"${text.trim().slice(0, 14)}"`); }
      return l;
    }
    if (text.length > this.a.textMax) this.err(`Text holds at most ${this.a.textMax} characters; this has ${text.length}${this.a.textMax < 255 ? '. "text size 255" at the top of the program allows up to 255' : ''}`, at);
    let l = this.lstrings.get(text);
    if (!l) { l = `ls_${this.lstrings.size}`; this.lstrings.set(text, l); this.names.set(l, `"${text.length > 14 ? text.slice(0, 13) + '…' : text}"`); }
    return l;
  }

  /** zero page pointer = address of a label */
  private setPtr(zp: number, l: Operand): void {
    const a = this.a;
    const op = typeof l === 'string' ? { l } : l;
    a.op('LDA', 'imm', { ...(op as object), part: 'lo' } as Operand); a.op('STA', 'zp', zp);
    a.op('LDA', 'imm', { ...(op as object), part: 'hi' } as Operand); a.op('STA', 'zp', zp + 1);
  }

  private copyText(src: string, dst: string): void {
    if (src === dst) return;
    this.setPtr(T1, src); this.setPtr(T0, dst); this.jsr('tcopy');
  }

  /** Text to read: a variable or literal as it is, anything else worked out into a work buffer (temp: give it back). */
  private textSource(e: Expr): { label: string; temp: boolean } {
    if (e.k === 'str') return { label: this.lstr(e.v, e, e.raw), temp: false };
    if (e.k === 'var' && e.name.endsWith('$')) return { label: this.textLabel(e.name, e, false), temp: false };
    const t = this.tempText();
    this.evalText(e, t);
    return { label: t, temp: true };
  }

  private needText(e: Expr): void {
    if (!isText(e)) this.err('This is a number, but text is needed here. str$(n) turns a number into text', e);
  }

  /** Work out a text expression into the buffer dst. */
  private evalText(e: Expr, dst: string): void {
    const a = this.a;
    const saveN = (fn: () => void) => { this.ev((e as Expr & { k: 'call' }).args[1]); a.op('STA', 'zp', T4); a.op('STX', 'zp', T4 + 1); fn(); };
    switch (e.k) {
      case 'str': this.copyText(this.lstr(e.v, e), dst); return;
      case 'var':
        if (!e.name.endsWith('$')) this.err(`"${e.name}" is a number. To use it as text write str$(${e.name})`, e);
        this.copyText(this.textLabel(e.name, e, false), dst);
        return;
      case 'bin': {
        if (e.op !== '+') this.err(`Text can only be joined with +`, e);
        if (!isText(e.l) || !isText(e.r)) this.err('To join a number to text, turn it into text first: "SCORE " + str$(score)', e);
        this.evalText(e.l, dst);
        const r = this.textSource(e.r);
        this.setPtr(T1, r.label); this.setPtr(T0, dst); this.jsr('tappend');
        if (r.temp) this.release();
        return;
      }
      case 'call': {
        const args = e.args;
        switch (e.name) {
          case 'left$': case 'right$':
            this.needText(args[0]); this.evalText(args[0], dst);
            saveN(() => { this.setPtr(T0, dst); a.op('LDA', 'zp', T4); a.op('LDX', 'zp', T4 + 1); this.jsr(e.name === 'left$' ? 'tleft' : 'tright'); });
            return;
          case 'mid$':
            this.needText(args[0]); this.evalText(args[0], dst);
            saveN(() => { this.setPtr(T0, dst); a.op('LDA', 'zp', T4); a.op('LDX', 'zp', T4 + 1); this.jsr('tdrop'); });
            if (args[2]) {
              this.ev(args[2]); a.op('STA', 'zp', T4); a.op('STX', 'zp', T4 + 1);
              this.setPtr(T0, dst); a.op('LDA', 'zp', T4); a.op('LDX', 'zp', T4 + 1); this.jsr('tleft');
            }
            return;
          case '$dmsg$':
            this.jsr('dstatus'); this.copyText('rt_dmsg', dst);
            return;
          case '$utime$':
            this.jsr('uclear'); a.op('LDA', 'imm', 1); this.jsr('uput'); a.op('LDA', 'imm', 0x26); this.jsr('uput'); this.jsr('uexec');
            this.jsr('ureptext'); this.copyText('rt_urt', dst);
            return;
          case '$umodel$':
            this.jsr('uclear'); a.op('LDA', 'imm', 4); this.jsr('uput'); a.op('LDA', 'imm', 0x28); this.jsr('uput'); this.jsr('uexec');
            this.jsr('ureptext'); this.copyText('rt_urt', dst);
            return;
          case '$urep$': this.jsr('ureptext'); this.copyText('rt_urt', dst); return;
          case '$ustat$': this.jsr('ustatext'); this.copyText('rt_ust2', dst); return;
          case 'str$':
            if (isText(args[0])) this.err('str$ turns a number into text; this is text already', args[0]);
            this.ev(args[0]); this.jsr('tstr'); this.copyText('rt_numbuf', dst);
            return;
          case 'chr$':
            if (isText(args[0])) this.err('chr$ needs a character code (a number), like chr$(65)', args[0]);
            this.ev(args[0]); a.op('STA', 'zp', T4); this.setPtr(T0, dst); a.op('LDA', 'zp', T4); this.jsr('tchr');
            return;
          case '$either': {
            const [yes, no] = this.eitherParts(args);
            this.needText(yes); this.needText(no);
            const other = a.fresh(), done = a.fresh();
            this.jumpIfFalse(args[0], other);
            this.evalText(yes, dst); a.op('JMP', 'abs', done);
            a.label(other); this.evalText(no, dst); a.label(done);
            return;
          }
          case 'choose': {
            for (const x of args) this.needText(x);
            if (args.length === 1) { this.evalText(args[0], dst); return; }
            const done = a.fresh();
            const pick = this.hiddenVar();
            this.ev({ line: e.line, col: e.col, k: 'call', name: 'rnd', args: [{ line: e.line, col: e.col, k: 'num', v: args.length }] });
            a.op('STA', 'abs', pick);
            args.forEach((x, i) => {
              const next = a.fresh();
              if (i < args.length - 1) {
                const take = a.fresh();
                a.op('LDA', 'abs', pick); a.op('CMP', 'imm', i); a.op('BEQ', 'rel', take); a.op('JMP', 'abs', next);
                a.label(take);
              }
              this.evalText(x, dst); a.op('JMP', 'abs', done);
              a.label(next);
            });
            a.label(done);
            return;
          }
        }
        const arr = this.arrays.get(e.name);
        if (arr) {
          if (!e.name.endsWith('$')) this.err(`"${e.name}" is a list of numbers. To use one as text write str$(${e.name}(…))`, e);
          this.elementAddr(e.name, args, e);
          a.op('LDA', 'zp', PTR); a.op('STA', 'zp', T1); a.op('LDA', 'zp', PTR + 1); a.op('STA', 'zp', T1 + 1);
          this.setPtr(T0, dst); this.jsr('tcopy');
          return;
        }
        const r = this.routines.get(e.name);
        if (r && r.r.isFunction && e.name.endsWith('$')) {
          this.callRoutine(r, args, e);
          this.copyText(this.textResult(r), dst);
          return;
        }
        if (r && !r.r.isFunction) this.err(`"${e.name}" is a procedure, so it doesn't give a value`, e);
        this.err(e.name.endsWith('$') ? `There's no function or list called "${e.name}"` : `"${e.name}" gives a number, but text is needed here. str$(…) turns a number into text`, e);
      }
      // eslint-disable-next-line no-fallthrough
      default:
        this.err('This is a number, but text is needed here. str$(n) turns a number into text', e);
    }
  }

  /** either(condition, a, b): its two values, both numbers or both texts */
  private eitherParts(args: Expr[]): [Expr, Expr] {
    if (isText(args[0])) this.err('either starts with a condition, like either(lives > 0, "GO", "GAME OVER")', args[0]);
    if (isText(args[1]) !== isText(args[2])) this.err('either gives one of two numbers or one of two texts, not one of each. str$(n) turns a number into text', args[2]);
    return [args[1], args[2]];
  }

  /** the buffer a text function puts its answer in */
  private textResult(r: RInfo): string { return this.tslot(`tr_${r.r.name.replace('$', '_s')}`, `${r.r.name} answer`); }

  /** Put text into a variable or list element. */
  private assignText(target: Target, e: Expr): void {
    const a = this.a;
    this.needText(e);
    if (target.idx) {
      if (!this.arrays.has(target.name)) this.err(`There's no list called "${target.name}". Make one first with dim ${target.name}(size)`, target);
      const t = this.tempText();
      this.evalText(e, t);
      this.elementAddr(target.name, target.idx, target);
      a.op('LDA', 'zp', PTR); a.op('STA', 'zp', T0); a.op('LDA', 'zp', PTR + 1); a.op('STA', 'zp', T0 + 1);
      this.setPtr(T1, t); this.jsr('tcopy');
      this.release();
      return;
    }
    const dst = this.textLabel(target.name, target, true);
    // the variable is used in its own new value (a$ = "X" + a$): work it out aside first
    let mentions = false;
    walkExpr(e, (x) => { if ((x.k === 'var' || x.k === 'call') && x.name === target.name) mentions = true; });
    if (mentions && !(e.k === 'var' && e.name === target.name)) {
      const t = this.tempText();
      this.evalText(e, t);
      this.copyText(t, dst);
      this.release();
    } else this.evalText(e, dst);
  }

  private str(text: string): string {
    let l = this.strings.get(text);
    if (!l) { l = `s_${this.strings.size}`; this.strings.set(text, l); this.names.set(l, `"${text.length > 14 ? text.slice(0, 13) + '…' : text}"`); }
    return l;
  }

  // ------------------------------------------------------------ helpers
  private use(name: string): string { this.used.add(name); return 'rt_' + name; }
  private jsr(name: string): void { this.a.op('JSR', 'abs', this.use(name)); }

  private mem(name: string, addr: Operand, hi = false): void {
    const off = hi ? 1 : 0;
    if (typeof addr === 'number') this.a.op(name, addr + off < 0x100 ? 'zp' : 'abs', addr + off);
    else if (typeof addr === 'string') this.a.op(name, 'abs', { l: addr, off });
    else this.a.op(name, 'abs', { ...addr, off: (addr.off ?? 0) + off });
  }
  /** an instruction on the low or high byte of a simple value */
  private opS(name: string, s: Simple, hi: boolean): void {
    if ('imm' in s) this.a.op(name, 'imm', hi ? (s.imm >> 8) & 0xff : s.imm & 0xff);
    else this.mem(name, s.mem, hi);
  }
  private simple(e: Expr): Simple | null {
    const c = foldConst(e);
    if (c !== undefined) return { imm: c & 0xffff };
    if (e.k === 'var') return { mem: this.varLabel(e.name, e, false) };
    return null;
  }
  /** A/X -> memory */
  private store(addr: Operand): void { this.mem('STA', addr); this.mem('STX', addr, true); }
  private load(addr: Operand): void { this.mem('LDA', addr); this.mem('LDX', addr, true); }

  // ------------------------------------------------------------ expressions
  /** Evaluate into A (low) / X (high). */
  private ev(e: Expr): void {
    const a = this.a;
    const c = foldConst(e);
    if (c !== undefined) { a.op('LDA', 'imm', c & 0xff); a.op('LDX', 'imm', (c >> 8) & 0xff); return; }
    switch (e.k) {
      case 'str': this.err('This is text, but a number is needed here. val("12") reads a number from text', e);
      // eslint-disable-next-line no-fallthrough
      case 'var': this.load(this.varLabel(e.name, e, false)); return;
      case 'seed': this.use('rng'); a.op('LDA', 'abs', 'rt_seed'); a.op('LDX', 'abs', { l: 'rt_seed', off: 1 }); return;
      case 'reg': {
        if (e.which === 'background' && e.idx) {
          const i = foldConst(e.idx);
          if (i !== undefined) { this.checkBg(i, e.idx); a.op('LDA', 'abs', 0xd021 + i); }
          else { this.ev(e.idx); a.op('TAY'); a.op('LDA', 'aby', 0xd021); }
        } else a.op('LDA', 'abs', e.which === 'border' ? 0xd020 : e.which === 'ink' ? 0x0286 : 0xd021);
        a.op('AND', 'imm', 0x0f); a.op('LDX', 'imm', 0);
        return;
      }
      case 'un':
        this.ev(e.e);
        if (e.op === 'not') { a.op('EOR', 'imm', 0xff); a.op('PHA'); a.op('TXA'); a.op('EOR', 'imm', 0xff); a.op('TAX'); a.op('PLA'); }
        else this.negAX();
        return;
      case 'bin': return this.bin(e);
      case 'call': return this.call(e);
      case 'sprite': case 'hits': case 'bghit': case 'joy': case 'key': return this.inputExpr(e);
    }
  }

  private negAX(): void {
    const a = this.a;
    a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1);
    a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'zp', T1); a.op('TAY');
    a.op('LDA', 'imm', 0); a.op('SBC', 'zp', T1 + 1); a.op('TAX'); a.op('TYA');
  }

  /** Left side into T1; the right side as a simple value (put in T0 if it needed working out). */
  private operands(l: Expr, r: Expr): Simple {
    const a = this.a;
    const s = this.simple(r);
    if (s) { this.ev(l); a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1); return s; }
    this.ev(l); a.op('PHA'); a.op('TXA'); a.op('PHA');
    this.ev(r); a.op('STA', 'zp', T0); a.op('STX', 'zp', T0 + 1);
    a.op('PLA'); a.op('STA', 'zp', T1 + 1); a.op('PLA'); a.op('STA', 'zp', T1);
    return { mem: T0 };
  }
  private toT0(s: Simple): void {
    if ('mem' in s && s.mem === T0) return;
    this.opS('LDA', s, false); this.a.op('STA', 'zp', T0); this.opS('LDA', s, true); this.a.op('STA', 'zp', T0 + 1);
  }

  private bin(e: Expr & { k: 'bin' }): void {
    const a = this.a;
    if (isText(e.l) || isText(e.r)) {
      if (!COMPARES.has(e.op)) this.err(e.op === '+' ? 'Joined text can go into a text variable or be printed: a$ = b$ + c$' : `Text can't be used in sums. val(…) reads a number from text`, e);
      return this.bin(textCompare(e));
    }
    if (COMPARES.has(e.op)) {
      const s = this.operands(e.l, e.r);
      const yes = a.fresh(), done = a.fresh();
      this.cmpBranch(e.op, s, yes);
      a.op('LDA', 'imm', 0); a.op('TAX'); a.op('BEQ', 'rel', done);
      a.label(yes); a.op('LDA', 'imm', 0xff); a.op('TAX');
      a.label(done);
      return;
    }
    const s = this.operands(e.l, e.r);
    const byteOp = (name: string, carry?: 'CLC' | 'SEC') => {
      if (carry) a.op(carry);
      a.op('LDA', 'zp', T1); this.opS(name, s, false); a.op('TAY');
      a.op('LDA', 'zp', T1 + 1); this.opS(name, s, true); a.op('TAX'); a.op('TYA');
    };
    switch (e.op) {
      case '+': return byteOp('ADC', 'CLC');
      case '-': return byteOp('SBC', 'SEC');
      case 'and': return byteOp('AND');
      case 'or': return byteOp('ORA');
      case 'xor': return byteOp('EOR');
      case '*': this.toT0(s); this.jsr('mul'); return;
      case '/': this.toT0(s); this.jsr('div'); return;
      case 'mod': this.toT0(s); this.jsr('mod'); return;
      case '<<': case '>>': {
        const l = a.fresh(), d = a.fresh();
        this.opS('LDY', s, false); a.op('BEQ', 'rel', d);
        a.label(l);
        if (e.op === '<<') { a.op('ASL', 'zp', T1); a.op('ROL', 'zp', T1 + 1); }
        else { a.op('LDA', 'zp', T1 + 1); a.op('CMP', 'imm', 0x80); a.op('ROR', 'zp', T1 + 1); a.op('ROR', 'zp', T1); }
        a.op('DEY'); a.op('BNE', 'rel', l);
        a.label(d); a.op('LDA', 'zp', T1); a.op('LDX', 'zp', T1 + 1);
        return;
      }
    }
    this.err(`Unknown operator ${e.op}`, e);
  }

  /** With the left value in T1: branch (short) to `yes` when "T1 op s" is true; falls through when false. */
  private cmpBranch(op: string, s: Simple, yes: string): void {
    const a = this.a;
    const signedLess = (left: () => void, leftHi: () => void, right: (n: string, hi: boolean) => void, branch: 'BMI' | 'BPL') => {
      const v = a.fresh();
      left(); right('CMP', false); leftHi(); right('SBC', true);
      a.op('BVC', 'rel', v); a.op('EOR', 'imm', 0x80); a.label(v);
      a.op(branch, 'rel', yes);
    };
    const t1 = (hi: boolean) => () => a.op('LDA', 'zp', T1 + (hi ? 1 : 0));
    const sv = (hi: boolean) => () => this.opS('LDA', s, hi);
    const vsS = (n: string, hi: boolean) => this.opS(n, s, hi);
    const vsT1 = (n: string, hi: boolean) => a.op(n, 'zp', T1 + (hi ? 1 : 0));
    switch (op) {
      case '=': {
        const no = a.fresh();
        a.op('LDA', 'zp', T1); vsS('CMP', false); a.op('BNE', 'rel', no);
        a.op('LDA', 'zp', T1 + 1); vsS('CMP', true); a.op('BEQ', 'rel', yes);
        a.label(no);
        return;
      }
      case '<>':
        a.op('LDA', 'zp', T1); vsS('CMP', false); a.op('BNE', 'rel', yes);
        a.op('LDA', 'zp', T1 + 1); vsS('CMP', true); a.op('BNE', 'rel', yes);
        return;
      case '<': return signedLess(t1(false), t1(true), vsS, 'BMI');
      case '>=': return signedLess(t1(false), t1(true), vsS, 'BPL');
      case '>': return signedLess(sv(false), sv(true), vsT1, 'BMI');
      case '<=': return signedLess(sv(false), sv(true), vsT1, 'BPL');
    }
  }

  /** Jump to `target` (any distance) when the condition is false. */
  private jumpIfFalse(cond: Expr, target: string): void {
    const a = this.a;
    const c = foldConst(cond);
    if (c !== undefined) { if (!c) a.op('JMP', 'abs', target); return; }
    const yes = a.fresh();
    if (cond.k === 'bin' && COMPARES.has(cond.op) && (isText(cond.l) || isText(cond.r))) cond = textCompare(cond);
    if (cond.k === 'bin' && COMPARES.has(cond.op)) {
      const s = this.operands(cond.l, cond.r);
      this.cmpBranch(cond.op, s, yes);
    } else {
      this.ev(cond); a.op('STX', 'zp', T4); a.op('ORA', 'zp', T4); a.op('BNE', 'rel', yes);
    }
    a.op('JMP', 'abs', target);
    a.label(yes);
  }
  private jumpIfTrue(cond: Expr, target: string): void {
    const skip = this.a.fresh();
    this.jumpIfFalse(cond, skip);
    this.a.op('JMP', 'abs', target);
    this.a.label(skip);
  }

  private call(e: Expr & { k: 'call' }): void {
    const a = this.a;
    const args = e.args;
    const num = (v: number): Expr => ({ line: e.line, col: e.col, k: 'num', v });
    const bin = (op: string, l: Expr, r: Expr): Expr => ({ line: e.line, col: e.col, k: 'bin', op, l, r });
    const rnd = (n: Expr): Expr => ({ line: e.line, col: e.col, k: 'call', name: 'rnd', args: [n] });
    const textArgs = new Set(['len', 'val', 'asc', 'instr', '$cmp', 'choose', '$address', '$size', '$exists', '$either']);
    if (e.name === '$dmsg$') this.err('disk message$ is text: print it, or keep it in a text variable (m$ = disk message$)', e);
    if (['$urep$', '$ustat$', '$utime$', '$umodel$'].includes(e.name)) this.err(`ultimate ${e.name.slice(2)} is text: print it, or keep it in a text variable`, e);
    if (TEXT_BUILTINS.has(e.name) || ((e.name === 'choose' || e.name === '$either') && isText(e))) this.err(`"${e.name.replace('$either', 'either')}" gives text, but a number is needed here`, e);
    if (!textArgs.has(e.name) && !this.routines.has(e.name)) {
      for (const x of args) if (isText(x)) this.err('This is text, but a number is needed here. val(…) reads a number from text', x);
    }
    const inc = this.includes.get(e.name);
    if (inc) {
      if (inc.kind !== 'data' && inc.kind !== 'map') this.err(`"${e.name}" is ${inc.kind === 'music' ? 'a tune' : inc.kind === 'picture' ? 'a picture' : 'a character set'}: address of ${e.name} and size of ${e.name} work, reading it like a list doesn't`, e);
      const need = inc.kind === 'map' ? 2 : 1;
      if (args.length !== need) this.err(inc.kind === 'map' ? `"${e.name}" is a map: ${e.name}(x, y)` : `"${e.name}" is data: ${e.name}(i), i from 0 to ${inc.size - 1}`, e);
      const at: Expr = inc.kind === 'map'
        ? { line: e.line, col: e.col, k: 'bin', op: '+', l: { line: e.line, col: e.col, k: 'bin', op: '*', l: args[1], r: num(inc.width!) }, r: args[0] }
        : args[0];
      const c = foldConst(at);
      if (c !== undefined) {
        if (c < 0 || c >= inc.size) this.err(`${c} is outside "${e.name}", which has ${inc.size} bytes (0 to ${inc.size - 1})`, at);
        a.op('LDA', 'abs', { l: inc.label, off: c }); a.op('LDX', 'imm', 0);
        return;
      }
      this.ev(at);
      a.op('CLC'); a.op('ADC', 'imm', { l: inc.label, part: 'lo' }); a.op('STA', 'zp', PTR);
      a.op('TXA'); a.op('ADC', 'imm', { l: inc.label, part: 'hi' }); a.op('STA', 'zp', PTR + 1);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', PTR); a.op('LDX', 'imm', 0);
      return;
    }
    switch (e.name) {
      case '$address': case '$size': {
        const n = (args[0] as Expr & { k: 'var' }).name;
        const f = this.includes.get(n);
        const arr = this.arrays.get(n);
        const code = f || arr || e.name === '$size' ? undefined : this.asmFiles?.operand(n);
        if (typeof code === 'number') { a.op('LDA', 'imm', code & 0xff); a.op('LDX', 'imm', code >> 8); return; }
        if (typeof code === 'object') { a.op('LDA', 'imm', { ...code, part: 'lo' }); a.op('LDX', 'imm', { ...code, part: 'hi' }); return; }
        if (!f && !arr) this.err(`"${n}" isn't an included file, a list${this.asmFiles ? ' or a label in an assembler file' : ''}`, args[0]);
        if (e.name === '$size') { const v = f ? f.size : arr!.dims.reduce((m, d) => m * (d + 1), 1) * (n.endsWith('$') ? this.textBytes : 2); a.op('LDA', 'imm', v & 0xff); a.op('LDX', 'imm', v >> 8); return; }
        if (f?.fixed !== undefined) { a.op('LDA', 'imm', f.fixed & 0xff); a.op('LDX', 'imm', f.fixed >> 8); return; }
        const l = f ? f.label : arr!.label;
        a.op('LDA', 'imm', { l, part: 'lo' }); a.op('LDX', 'imm', { l, part: 'hi' });
        return;
      }
      case 'len': case 'val': case 'asc': {
        this.needText(args[0]);
        const s = this.textSource(args[0]);
        this.setPtr(T1, s.label);
        if (e.name === 'len') { a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('LDX', 'imm', 0); } else this.jsr(e.name === 'val' ? 'tval' : 'tasc');
        if (s.temp) this.release();
        return;
      }
      case 'instr': case '$cmp': {
        this.needText(args[0]); this.needText(args[1]);
        const x = this.textSource(args[0]);
        const y = this.textSource(args[1]);
        this.setPtr(T0, x.label); this.setPtr(T1, y.label); this.jsr(e.name === 'instr' ? 'tinstr' : 'tcmp');
        this.release(Number(x.temp) + Number(y.temp));
        return;
      }
      case '$exists': {
        this.needText(args[0]);
        const src = this.textSource(args[0]);
        this.setPtr(T1, src.label); this.jsr('dexists');
        if (src.temp) this.release();
        return;
      }
      case '$sqr': this.ev(args[0]); this.jsr('sqr'); return;
      case 'ub_usqr': this.ev(args[0]); this.jsr('usqr'); return;
      case 'ub_screen': this.ev(num(a.screen)); return;
      case '$sin': case '$cos':
        this.toArgs([e.name === '$cos' ? bin('+', args[0], num(90)) : args[0], args[1] ?? num(100)]);
        this.jsr('sin');
        return;
      case '$dleft': this.jsr('dleft'); return;
      case '$frate': { // the KERNAL's PAL flag, set when the C64 starts
        const ntsc = a.fresh(), out = a.fresh();
        a.op('LDA', 'abs', 0x02a6); a.op('BEQ', 'rel', ntsc); a.op('LDA', 'imm', 50); a.op('BNE', 'rel', out);
        a.label(ntsc); a.op('LDA', 'imm', 60);
        a.label(out); a.op('LDX', 'imm', 0); return;
      }
      case '$derr': this.jsr('dstatus'); a.op('LDA', 'abs', 'rt_dcode'); a.op('LDX', 'imm', 0); return;
      case '$reusize': this.jsr('reusize'); return;
      case '$isult': this.jsr('isult'); return;
      case '$uerr': this.use('uexec'); a.op('LDA', 'abs', 'rt_ucode'); a.op('LDX', 'imm', 0); return;
      case '$ulen': this.use('uexec'); a.op('LDA', 'abs', 'rt_ulen'); a.op('LDX', 'imm', 0); return;
      case '$ubyte': this.ev(args[0]); this.jsr('ubyte'); return;
      case '$mousex': case '$mousey': {
        const v = e.name === '$mousex' ? 'rt_mx' : 'rt_my';
        a.op('PHP'); a.op('SEI'); a.op('LDA', 'abs', v); a.op('LDX', 'abs', { l: v, off: 1 }); a.op('PLP');
        return;
      }
      case '$mousel': case '$mouser':
        a.op('LDA', 'imm', e.name === '$mousel' ? 16 : 1); this.jsr('mbutton'); this.boolZ(true);
        return;
      case 'paddle': case '$pfire': {
        const n = foldConst(args[0]);
        if (n !== undefined && (n < 1 || n > 4)) this.err('Paddles are 1 to 4: 1 and 2 in port 1, 3 and 4 in port 2', args[0]);
        this.ev(args[0]);
        if (e.name === 'paddle') this.jsr('paddle'); else { this.jsr('pfire'); this.boolZ(true); }
        return;
      }
      case 'keydown': {
        const k = foldConst(args[0]);
        const m = k === undefined ? undefined : keyMatrix(k);
        if (!m) this.err('keydown needs a key name, like keydown(K_SPACE), keydown(K_A) or keydown(K_F1)', args[0]);
        a.op('PHP'); a.op('SEI'); a.op('LDA', 'imm', ~(1 << m[0]) & 0xff); a.op('STA', 'abs', 0xdc00);
        a.op('LDA', 'abs', 0xdc01); a.op('LDY', 'imm', 0xff); a.op('STY', 'abs', 0xdc00); a.op('PLP');
        a.op('AND', 'imm', 1 << m[1]);
        this.boolZ(true);
        return;
      }
      case 'abs': {
        const d = a.fresh();
        this.ev(args[0]); a.op('CPX', 'imm', 0x80); a.op('BCC', 'rel', d); this.negAX(); a.label(d);
        return;
      }
      case 'sgn': {
        const neg = a.fresh(), zero = a.fresh(), d = a.fresh();
        this.ev(args[0]); a.op('CPX', 'imm', 0x80); a.op('BCS', 'rel', neg);
        a.op('STX', 'zp', T4); a.op('ORA', 'zp', T4); a.op('BEQ', 'rel', zero);
        a.op('LDA', 'imm', 1); a.op('LDX', 'imm', 0); a.op('BEQ', 'rel', d);
        a.label(neg); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('BNE', 'rel', d);
        a.label(zero); a.op('LDA', 'imm', 0); a.op('TAX');
        a.label(d);
        return;
      }
      case 'min': case 'max': {
        const s = this.operands(args[0], args[1]);
        const left = a.fresh(), d = a.fresh();
        this.cmpBranch(e.name === 'min' ? '<' : '>', s, left);
        this.opS('LDA', s, false); this.opS('LDX', s, true); a.op('JMP', 'abs', d);
        a.label(left); a.op('LDA', 'zp', T1); a.op('LDX', 'zp', T1 + 1);
        a.label(d);
        return;
      }
      case 'hi': this.ev(args[0]); a.op('TXA'); a.op('LDX', 'imm', 0); return;
      case 'lo': this.ev(args[0]); a.op('LDX', 'imm', 0); return;
      case 'peek': case 'peekw': {
        const at = foldConst(args[0]);
        if (at !== undefined) {
          const addr = at & 0xffff;
          if (e.name === 'peekw') { this.mem('LDA', addr); this.mem('LDX', addr, true); }
          else { this.mem('LDA', addr); a.op('LDX', 'imm', 0); }
          return;
        }
        this.ev(args[0]); a.op('STA', 'zp', PTR); a.op('STX', 'zp', PTR + 1);
        if (e.name === 'peekw') { a.op('LDY', 'imm', 1); a.op('LDA', 'izy', PTR); a.op('TAX'); a.op('DEY'); a.op('LDA', 'izy', PTR); }
        else { a.op('LDY', 'imm', 0); a.op('LDA', 'izy', PTR); a.op('LDX', 'imm', 0); }
        return;
      }
      case 'rnd': {
        const n = foldConst(args[0]);
        if (n !== undefined && n <= 1) this.warnings.push(new UBError(`rnd(${n}) is always 0 here: rnd(n) gives a whole number from 0 to n-1. For 1 to 6 write random(1, 6)`, e.line, e.col));
        this.ev(args[0]); this.jsr('rnd'); return; }
      case 'char': this.toArgs(args); this.jsr('getchar'); return;
      case 'charcolour': case 'charcolor': this.toArgs(args); this.jsr('getcolour'); return;
      case 'point': this.toArgs(args); a.bss('rt_pmode', 1); a.op('LDA', 'imm', 2); a.op('STA', 'abs', 'rt_pmode'); this.jsr('plot'); return;
      case 'raster': a.op('LDA', 'abs', 0xd011); a.op('ROL', 'acc'); a.op('LDA', 'imm', 0); a.op('ROL', 'acc'); a.op('TAX'); a.op('LDA', 'abs', 0xd012); return;
      case 'timer': this.usesTimer = true; a.op('PHP'); a.op('SEI'); a.op('LDA', 'zp', 0xa2); a.op('LDX', 'zp', 0xa1); a.op('PLP'); return;
      case 'random': // a + rnd(b - a + 1)
        {
          // the lower end is used twice: work it out once (it may be random itself)
          const from = this.pin(args[0]);
          this.ev(bin('+', rnd(bin('+', bin('-', args[1], from), num(1))), from));
          return;
        }
      case 'chance': this.ev(bin('<', rnd(num(100)), args[0])); return;
      case '$either': {
        const [yes, no] = this.eitherParts(args);
        const other = a.fresh(), done = a.fresh();
        this.jumpIfFalse(args[0], other);
        this.ev(yes); a.op('JMP', 'abs', done);
        a.label(other); this.ev(no); a.label(done);
        return;
      }
      case 'choose': {
        if (args.length === 1) { this.ev(args[0]); return; }
        const done = a.fresh();
        this.ev(rnd(num(args.length)));
        const pick = this.hiddenVar();
        a.op('STA', 'abs', pick);
        args.forEach((x, i) => {
          const next = a.fresh();
          if (i < args.length - 1) {
            const take = a.fresh();
            a.op('LDA', 'abs', pick); a.op('CMP', 'imm', i); a.op('BEQ', 'rel', take); a.op('JMP', 'abs', next);
            a.label(take);
          }
          this.ev(x); a.op('JMP', 'abs', done);
          a.label(next);
        });
        a.label(done);
        return;
      }
    }
    if (e.name.endsWith('$')) this.err(`"${e.name}" gives text, but a number is needed here. len(…) gives its length, val(…) reads a number from it`, e);
    const arr = this.arrays.get(e.name);
    if (arr) { this.elementAddr(e.name, args, e); a.op('LDY', 'imm', 1); a.op('LDA', 'izy', PTR); a.op('TAX'); a.op('DEY'); a.op('LDA', 'izy', PTR); return; }
    const r = this.routines.get(e.name);
    if (!r) {
      const own = [...this.routines.values()].filter((x) => !x.r.lib && x.r.isFunction).map((x) => x.r.name);
      const near = closest(e.name, [...this.arrays.keys(), ...own, ...Object.keys(BUILTINS), ...Object.keys(LATER_FUNCS)]);
      const other = otherWord(e.name);
      if (other) this.err(`There's no function called "${e.name}". ${other}`, e);
      this.err(`There's no function or array called "${e.name}"${near ? `. Did you mean ${near}?` : ''}`, e);
    }
    if (!r.r.isFunction) this.err(`"${e.name}" is a procedure, so it doesn't give a value. Make it a function and "return" a value`, e);
    this.callRoutine(r, args, e);
  }

  /** PTR = address of array element */
  private elementAddr(name: string, idx: Expr[], at: Pos): void {
    const a = this.a;
    const arr = this.arrays.get(name)!;
    if (idx.length !== arr.dims.length) this.err(`"${name}" has ${arr.dims.length} size${arr.dims.length > 1 ? 's' : ''}, so it needs ${arr.dims.length} number${arr.dims.length > 1 ? 's' : ''} in brackets`, at);
    for (let i = 0; i < idx.length; i++) {
      const c = foldConst(idx[i]);
      if (c !== undefined && (c < 0 || c > arr.dims[i])) this.err(`${c} is outside "${name}", which goes from 0 to ${arr.dims[i]}`, idx[i]);
    }
    const flat: Expr = idx.length === 1 ? idx[0]
      : { line: at.line, col: at.col, k: 'bin', op: '+', l: { line: at.line, col: at.col, k: 'bin', op: '*', l: idx[0], r: { line: at.line, col: at.col, k: 'num', v: arr.dims[1] + 1 } }, r: idx[1] };
    const size = name.endsWith('$') ? this.textBytes : 2;
    const c = foldConst(flat);
    if (c !== undefined) {
      a.op('LDA', 'imm', { l: arr.label, off: c * size, part: 'lo' }); a.op('STA', 'zp', PTR);
      a.op('LDA', 'imm', { l: arr.label, off: c * size, part: 'hi' }); a.op('STA', 'zp', PTR + 1);
      return;
    }
    this.ev(flat);
    if (size === 2) {
      a.op('STA', 'zp', PTR); a.op('TXA'); a.op('STA', 'zp', PTR + 1);
      a.op('ASL', 'zp', PTR); a.op('ROL', 'zp', PTR + 1);
    } else {
      a.op('STA', 'zp', T0); a.op('STX', 'zp', T0 + 1); a.op('LDA', 'imm', size & 0xff); a.op('STA', 'zp', T1); a.op('LDA', 'imm', size >> 8); a.op('STA', 'zp', T1 + 1);
      this.jsr('mul'); a.op('STA', 'zp', PTR); a.op('STX', 'zp', PTR + 1);
    }
    a.op('CLC'); a.op('LDA', 'zp', PTR); a.op('ADC', 'imm', { l: arr.label, part: 'lo' }); a.op('STA', 'zp', PTR);
    a.op('LDA', 'zp', PTR + 1); a.op('ADC', 'imm', { l: arr.label, part: 'hi' }); a.op('STA', 'zp', PTR + 1);
  }

  private callRoutine(r: RInfo, args: Expr[], at: Pos): void {
    const a = this.a;
    const params = r.r.params;
    const need = params.filter((p) => !p.def).length;
    const kind = r.r.isFunction ? 'function' : 'procedure';
    if (args.length < need || args.length > params.length) {
      this.err(need === params.length ? `"${r.r.name}" takes ${params.length} value${params.length === 1 ? '' : 's'}`
        : `"${r.r.name}" takes ${need} to ${params.length} values`, at);
    }
    const all = params.map((p, i) => args[i] ?? p.def!);
    params.forEach((p, i) => {
      if (r.r.lib && p.name.endsWith('$') !== isText(all[i])) this.err(`${(LIB_NAMES[r.r.name] ?? r.r.name).replace(' (built in)', '')} needs ${p.name.endsWith('$') ? 'text here, but this is a number. str$(n) turns a number into text' : 'a number here, but this is text. val(…) reads a number from text'}`, all[i]);
      if (p.name.endsWith('$') && !isText(all[i])) this.err(`"${p.name}" of "${r.r.name}" is text: give it text, like "HELLO" or str$(n)`, all[i]);
      if (!p.name.endsWith('$') && isText(all[i])) this.err(`"${p.name}" of "${r.r.name}" is a number, but this is text. val(…) reads a number from text`, all[i]);
    });
    // byref: the caller's variables, their list positions worked out once
    const refs = params.map((p, i) => {
      if (!p.byref) return null;
      const v = all[i];
      const isList = v.k === 'call' && this.arrays.has(v.name);
      if (v.k !== 'var' && !isList) this.err(`"${p.name}" of "${r.r.name}" is byref, so it needs a variable to change, not a value`, v);
      const t = this.pinTarget({ line: v.line, col: v.col, name: v.name, idx: v.k === 'call' ? v.args : undefined });
      all[i] = t.idx ? { line: v.line, col: v.col, k: 'call', name: t.name, args: t.idx } : v;
      return t;
    });
    // text values go straight into the routine's own buffers, unless working out another value
    // calls a function too (it may be this one): then they wait in work buffers
    const texts = params.flatMap((p, i) => (p.name.endsWith('$') ? [{ e: all[i], to: this.tslot(`tp_${r.r.name}_${p.name.slice(0, -1)}`, `${r.r.name}.${p.name}`) }] : []));
    let calls = 0;
    for (const x of all) { let c = false; walkExpr(x, (e) => { if (e.k === 'call' && this.routines.has(e.name)) c = true; }); if (c) calls++; }
    const aside = texts.length && params.length > 1 && calls ? texts.map((t) => { const tmp = this.tempText(); this.evalText(t.e, tmp); return { tmp, to: t.to }; }) : [];
    if (!aside.length) for (const t of texts) this.evalText(t.e, t.to);
    const nums = params.map((p, i) => [p, all[i]] as const).filter(([p]) => !p.name.endsWith('$'));
    const values = nums.map(([, v]) => v);
    const slots = nums.map(([p]) => this.slot(`p_${r.r.name}_${p.name}`, `${r.r.name}.${p.name}`));
    if (values.length === 1) { this.ev(values[0]); this.store(slots[0]); }
    else if (values.length > 1) {
      // work all values out first: one may call this same routine
      for (const v of values) { this.ev(v); a.op('PHA'); a.op('TXA'); a.op('PHA'); }
      for (let i = slots.length - 1; i >= 0; i--) {
        a.op('PLA'); a.op('STA', 'abs', { l: slots[i], off: 1 }); a.op('PLA'); a.op('STA', 'abs', slots[i]);
      }
    }
    for (const t of aside) this.copyText(t.tmp, t.to);
    this.release(aside.length);
    a.op('JSR', 'abs', r.label);
    refs.forEach((t, i) => {
      if (!t) return;
      const p = params[i].name;
      const from = p.endsWith('$') ? `#tp_${r.r.name}_${p.slice(0, -1)}$` : `#p_${r.r.name}_${p}`;
      this.assign(t, { line: at.line, col: at.col, k: 'var', name: from });
    });
  }

  /** The same value again and again: a fixed number as it is, anything else worked out once into a hidden variable. */
  private pin(e: Expr): Expr {
    if (foldConst(e) !== undefined || (e.k === 'var' && e.name.startsWith('#'))) return e;
    const t = this.hiddenVar();
    this.ev(e); this.store(t);
    return { line: e.line, col: e.col, k: 'var', name: '#' + t };
  }
  private pinTarget(t: Target): Target { return t.idx ? { ...t, idx: t.idx.map((x) => this.pin(x)) } : t; }
  /** what a variable or list element holds */
  private valueOf(t: Target): Expr { return t.idx ? { line: t.line, col: t.col, k: 'call', name: t.name, args: t.idx } : { line: t.line, col: t.col, k: 'var', name: t.name }; }

  /** variable or list element = value */
  private assign(target: Target, e: Expr): void {
    const a = this.a;
    if (target.name.endsWith('$')) { this.assignText(target, e); return; }
    if (isText(e)) this.err(`"${target.name}" holds numbers. Text goes in names ending in $, like ${target.name}$`, e);
    if (target.idx) {
      if (!this.arrays.has(target.name)) this.err(`There's no array called "${target.name}". Make one first with dim ${target.name}(size)`, target);
      this.ev(e); a.op('PHA'); a.op('TXA'); a.op('PHA');
      this.elementAddr(target.name, target.idx, target);
      a.op('LDY', 'imm', 1); a.op('PLA'); a.op('STA', 'izy', PTR); a.op('DEY'); a.op('PLA'); a.op('STA', 'izy', PTR);
      return;
    }
    const v = this.varLabel(target.name, target, true);
    this.ev(e); this.store(v);
  }

  /** Things to print joined into one text: numbers as str$, "," as a space. */
  private joined(items: PrintItem[], at: Pos): Expr {
    const p = { line: at.line, col: at.col };
    const parts: Expr[] = items.flatMap((i): Expr[] => ('sep' in i ? (i.sep === ',' ? [{ ...p, k: 'str', v: ' ' }] : [])
      : [isText(i.e) ? i.e : { line: i.e.line, col: i.e.col, k: 'call', name: 'str$', args: [i.e] }]));
    return parts.length ? parts.reduce((l, x) => ({ ...p, k: 'bin', op: '+', l, r: x })) : { ...p, k: 'str', v: '' };
  }

  // ------------------------------------------------------------ statements
  private block(body: Stmt[]): void { for (const s of body) this.stmt(s); }

  private checkBg(i: number, at: Pos): void {
    if (i < 0 || i > 3) this.err('Background colours are background(0) to background(3)', at);
  }

  private stmt(s: Stmt): void {
    const a = this.a;
    if (!this.cur?.r.lib) this.lineMap.push({ line: s.line, addr: a.pc });
    switch (s.k) {
      case 'assign': {
        this.assign(s.target, s.e);
        return;
      }
      case 'print': {
        if (s.at) {
          this.ev(s.at[0]); a.op('PHA'); this.ev(s.at[1]); a.op('TAX'); a.op('PLA'); a.op('TAY'); a.op('CLC'); a.op('JSR', 'abs', PLOT);
        }
        for (const it of s.items) {
          if ('sep' in it) { if (it.sep === ',') { a.op('LDA', 'imm', 0x20); a.op('JSR', 'abs', CHROUT); } continue; }
          if (it.e.k === 'str') {
            if (!it.e.v) continue;
            const l = this.str(it.e.v);
            a.op('LDA', 'imm', { l, part: 'lo' }); a.op('LDX', 'imm', { l, part: 'hi' }); this.jsr('prstr');
          } else if (isText(it.e)) {
            const t = this.textSource(it.e);
            this.setPtr(T1, t.label); this.jsr('tprint');
            if (t.temp) this.release();
          } else { this.ev(it.e); this.jsr('prnum'); }
        }
        const last = s.items[s.items.length - 1];
        if (!s.at && !(last && 'sep' in last)) { a.op('LDA', 'imm', 13); a.op('JSR', 'abs', CHROUT); }
        return;
      }
      case 'cls': a.op('LDA', 'imm', 147); a.op('JSR', 'abs', CHROUT); return;
      case 'reg': {
        const reg = s.which === 'border' ? 0xd020 : s.which === 'ink' ? 0x0286 : 0xd021;
        const v = foldConst(s.e);
        if (v !== undefined && (v < 0 || v > 15)) this.err('Colours go from 0 to 15', s.e);
        if (s.which === 'background' && s.idx) {
          const i = foldConst(s.idx);
          if (i !== undefined) { this.checkBg(i, s.idx); this.ev(s.e); a.op('STA', 'abs', 0xd021 + i); return; }
          this.ev(s.e); a.op('PHA'); this.ev(s.idx); a.op('TAY'); a.op('PLA'); a.op('STA', 'aby', 0xd021);
          return;
        }
        this.ev(s.e); a.op('STA', 'abs', reg);
        return;
      }
      case 'if': {
        const end = a.fresh();
        const arms = [{ cond: s.cond, body: s.then }, ...s.elifs];
        for (const arm of arms) {
          const next = a.fresh();
          this.jumpIfFalse(arm.cond, next);
          this.block(arm.body);
          a.op('JMP', 'abs', end);
          a.label(next);
        }
        if (s.else) this.block(s.else);
        a.label(end);
        return;
      }
      case 'for': {
        if (s.v.name.endsWith('$')) this.err('A for loop counts with a number, not text', s.v);
        const v = this.varLabel(s.v.name, s.v, true);
        const top = a.fresh(), body = a.fresh(), cont = a.fresh(), brk = a.fresh();
        this.ev(s.from); this.store(v);
        const toS = this.simple(s.to) && foldConst(s.to) !== undefined ? this.simple(s.to)! : (() => {
          const t = this.hiddenVar(); this.ev(s.to); this.store(t); return { mem: t } as Simple;
        })();
        const stepC = s.step ? foldConst(s.step) : 1;
        let stepS: Simple;
        if (stepC !== undefined) {
          if (stepC === 0) this.err('A step of 0 would loop for ever', s.step!);
          stepS = { imm: stepC & 0xffff };
        } else { const t = this.hiddenVar(); this.ev(s.step!); this.store(t); stepS = { mem: t }; }
        a.label(top);
        a.op('LDA', 'abs', v); a.op('STA', 'zp', T1); a.op('LDA', 'abs', { l: v, off: 1 }); a.op('STA', 'zp', T1 + 1);
        const exitIf = (op: string) => { const out = a.fresh(); this.cmpBranch(op, toS, out); a.op('JMP', 'abs', body); a.label(out); a.op('JMP', 'abs', brk); };
        if (stepC !== undefined) exitIf(stepC > 0 ? '>' : '<');
        else {
          const down = a.fresh();
          this.opS('LDA', stepS, true); a.op('BMI', 'rel', down);
          exitIf('>');
          a.label(down);
          exitIf('<');
        }
        a.label(body);
        this.loops.push({ brk, cont });
        this.block(s.body);
        this.loops.pop();
        this.endOf(s);
        a.label(cont);
        a.op('CLC'); a.op('LDA', 'abs', v); this.opS('ADC', stepS, false); a.op('STA', 'abs', v);
        a.op('LDA', 'abs', { l: v, off: 1 }); this.opS('ADC', stepS, true); a.op('STA', 'abs', { l: v, off: 1 });
        // past 32767 (or -32768) the count would go round for ever: that's the end too
        a.op('BVS', 'rel', brk);
        a.op('JMP', 'abs', top);
        a.label(brk);
        return;
      }
      case 'repeatN': {
        const n = this.hiddenVar();
        const top = a.fresh(), body = a.fresh(), out = a.fresh(), cont = a.fresh(), brk = a.fresh(), s1 = a.fresh();
        this.ev(s.count); this.store(n);
        a.label(top);
        a.op('LDA', 'abs', { l: n, off: 1 }); a.op('BMI', 'rel', out); a.op('ORA', 'abs', n); a.op('BNE', 'rel', body);
        a.label(out); a.op('JMP', 'abs', brk);
        a.label(body);
        this.loops.push({ brk, cont });
        this.block(s.body);
        this.loops.pop();
        this.endOf(s);
        a.label(cont);
        a.op('LDA', 'abs', n); a.op('BNE', 'rel', s1); a.op('DEC', 'abs', { l: n, off: 1 }); a.label(s1); a.op('DEC', 'abs', n);
        a.op('JMP', 'abs', top);
        a.label(brk);
        return;
      }
      case 'repeatUntil': {
        const top = a.fresh(), cont = a.fresh(), brk = a.fresh();
        a.label(top);
        this.loops.push({ brk, cont });
        this.block(s.body);
        this.loops.pop();
        this.endOf(s);
        a.label(cont);
        this.jumpIfFalse(s.cond, top);
        a.label(brk);
        return;
      }
      case 'while': {
        const top = a.fresh(), brk = a.fresh();
        a.label(top);
        this.jumpIfFalse(s.cond, brk);
        this.loops.push({ brk, cont: top });
        this.block(s.body);
        this.loops.pop();
        this.endOf(s);
        a.op('JMP', 'abs', top);
        a.label(brk);
        return;
      }
      case 'forever': {
        const top = a.fresh(), brk = a.fresh();
        a.label(top);
        this.loops.push({ brk, cont: top });
        this.block(s.body);
        this.loops.pop();
        this.endOf(s);
        a.op('JMP', 'abs', top);
        a.label(brk);
        return;
      }
      case 'exit': case 'continue': {
        const l = this.loops[this.loops.length - 1];
        if (!l) this.err(`"${s.k}" only works inside a loop`, s);
        a.op('JMP', 'abs', s.k === 'exit' ? l.brk : l.cont);
        return;
      }
      case 'select': {
        const done = a.fresh();
        const txt = isText(s.e);
        const t = txt ? this.tempText() : this.hiddenVar();
        if (txt) this.evalText(s.e, t); else { this.ev(s.e); this.store(t); }
        const hid: Expr = { line: s.line, col: s.col, k: 'var', name: txt ? `#${t}$` : '#' + t };
        for (const c of s.cases) {
          const body = a.fresh(), next = a.fresh();
          for (const v of c.values) {
            const test = (op: string, r: Expr): Expr => ({ line: v.line, col: v.col, k: 'bin', op, l: hid, r });
            if (v.k === 'bin' && v.op === 'to') {
              // case 1 to 5
              const lo = foldConst(v.l), hi = foldConst(v.r);
              if (lo !== undefined && hi !== undefined && lo > hi) this.err(`This never happens: put the lower number first (case ${hi} to ${lo})`, v);
              const no = a.fresh();
              this.jumpIfFalse(test('>=', v.l), no); this.jumpIfTrue(test('<=', v.r), body);
              a.label(no);
            } else this.jumpIfTrue(test('=', v), body);
          }
          a.op('JMP', 'abs', next);
          a.label(body);
          this.block(c.body);
          a.op('JMP', 'abs', done);
          a.label(next);
        }
        if (s.else) this.block(s.else);
        a.label(done);
        if (txt) this.release();
        return;
      }
      case 'label': a.label('u_' + s.name); return;
      case 'goto': case 'gosub':
        if (!this.userLabels.has(s.name)) this.err(`There's no label called "${s.name}". Make one with: label ${s.name}`, s);
        if (this.cur && s.k === 'goto' && this.labelIn.get(s.name) !== this.cur) {
          this.warnings.push(new UBError(`This jumps out of "${this.cur.r.name}" without finishing it: done many times, the C64 runs out of stack. Use "return", and let the program decide what's next`, s.line, s.col));
        }
        a.op(s.k === 'goto' ? 'JMP' : 'JSR', 'abs', 'u_' + s.name);
        return;
      case 'return': {
        if (this.cur) {
          if (this.cur.r.isFunction && this.cur.r.name.endsWith('$')) {
            const res = this.textResult(this.cur);
            if (s.e) { this.needText(s.e); this.evalText(s.e, res); } else { a.op('LDA', 'imm', 0); a.op('STA', 'abs', res); }
          } else if (this.cur.r.isFunction) {
            if (s.e && isText(s.e)) this.err(`"${this.cur.r.name}" gives a number. To give text, name it ${this.cur.r.name}$`, s.e);
            if (s.e) this.ev(s.e); else { a.op('LDA', 'imm', 0); a.op('TAX'); }
          } else if (s.e) this.err('A procedure can\'t return a value; make it a function', s);
        }
        a.op('RTS');
        return;
      }
      case 'call': {
        if (s.name === 'ub_span' && this.cur?.r.lib) { this.toArgs(s.args); this.jsr('hspan'); return; }
        const r = this.routines.get(s.name);
        if (!r) {
          if (this.callAsm(s.name, s.args, s)) return;
          if (this.prog.notRead?.line === s.line) throw this.prog.notRead;
          if (this.arrays.has(s.name)) this.err(`"${s.name}" is an array: to set a value write ${s.name}(number) = value`, s);
          const own = [...this.routines.values()].filter((x) => !x.r.lib && !x.r.isFunction).map((x) => x.r.name);
          const words = [...own, ...[...RESERVED, ...COMMAND_WORDS, ...LATER_WORDS].filter((x) => !BUILTINS[x])];
          const hint = hintFor(s.name, words) ?? (s.args.length ? undefined : `To set a variable write ${s.name} = value`);
          this.err(`Unknown command "${s.name}"${hint ? '. ' + hint : ''}`, s);
        }
        this.callRoutine(r, s.args, s);
        return;
      }
      case 'end': a.op('JMP', 'abs', '__end'); return;
      case 'poke': {
        const at = foldConst(s.addr);
        if (at !== undefined) { this.ev(s.e); this.mem('STA', at & 0xffff); return; }
        this.ev(s.e); a.op('PHA');
        this.ev(s.addr); a.op('STA', 'zp', PTR); a.op('STX', 'zp', PTR + 1);
        a.op('PLA'); a.op('LDY', 'imm', 0); a.op('STA', 'izy', PTR);
        return;
      }
      case 'pokew': {
        const at = foldConst(s.addr);
        if (at !== undefined) { this.ev(s.e); this.store(at & 0xffff); return; }
        this.ev(s.e); a.op('PHA'); a.op('TXA'); a.op('PHA');
        this.ev(s.addr); a.op('STA', 'zp', PTR); a.op('STX', 'zp', PTR + 1);
        a.op('LDY', 'imm', 1); a.op('PLA'); a.op('STA', 'izy', PTR); a.op('DEY'); a.op('PLA'); a.op('STA', 'izy', PTR);
        return;
      }
      case 'group': this.block(s.body); return;
      case 'once': {
        const did = this.hiddenVar(), first = a.fresh(), on = a.fresh();
        a.op('LDA', 'abs', did); a.op('BEQ', 'rel', first); a.op('JMP', 'abs', on);
        a.label(first); a.op('INC', 'abs', did); this.block(s.body);
        a.label(on);
        return;
      }
      case 'sort': {
        const key = s.by ? `${s.name}.${s.by}` : s.name, arr = this.arrays.get(key);
        // an assembler file's label called sort, given a variable
        if (!arr && !s.by && !s.from && this.callAsm('sort', [{ line: s.line, col: s.col, k: 'var', name: s.name }], s)) return;
        if (!arr) this.err(`There's no list called "${s.name}". Make one first with dim ${s.name}(size)`, s);
        if (arr.dims.length > 1) this.err(`"${s.name}" is a table with two sizes; sort works on a list with one`, s);
        const p = { line: s.line, col: s.col };
        const num = (v: number): Expr => ({ ...p, k: 'num', v });
        const bin = (op: string, l: Expr, r: Expr): Expr => ({ ...p, k: 'bin', op, l, r });
        for (const x of [s.from, s.to]) { const c = x && foldConst(x); if (c !== undefined && (c < 0 || c > arr.dims[0])) this.err(`${c} is outside "${s.name}", which goes from 0 to ${arr.dims[0]}`, x!); }
        // worked out while it runs: never past the ends of the list, where other variables are
        const inside = (e: Expr, name: string, end: number): Expr => (foldConst(e) !== undefined ? e : this.pin({ ...p, k: 'call', name, args: [e, num(end)] }));
        const lo = inside(s.from ?? num(0), 'max', 0), hi = inside(s.to ?? num(arr.dims[0]), 'min', arr.dims[0]);
        const done = a.fresh();
        this.jumpIfFalse(bin('<', lo, hi), done);
        if (!s.by && !key.endsWith('$')) {
          // numbers: machine code
          a.bss('rt_slo', 2);
          this.elementAddr(key, [lo], s); a.op('LDA', 'zp', PTR); a.op('STA', 'abs', 'rt_slo'); a.op('LDA', 'zp', PTR + 1); a.op('STA', 'abs', { l: 'rt_slo', off: 1 });
          this.elementAddr(key, [hi], s);
          this.jsr('sort');
          if (s.down) this.jsr('sortrev');
        } else {
          // texts and structures: the same Shell sort, swapping whole ones
          const v = (): Target => ({ ...p, name: '#' + this.hiddenVar() });
          const gap = v(), i = v(), j = v(), g = this.valueOf(gap), jv = this.valueOf(j);
          const before = bin('-', jv, g);
          const at = (name: string, x: Expr): Target => ({ ...p, name, idx: [x] });
          const swap: Stmt = s.fields ? { ...p, k: 'copyStruct', a: at(s.name, before), b: at(s.name, jv), fields: s.fields, swap: true } : { ...p, k: 'swap', a: at(key, before), b: at(key, jv) };
          this.block([
            { ...p, k: 'assign', target: gap, e: bin('+', bin('-', hi, lo), num(1)) },
            { ...p, k: 'while', cond: bin('>', g, num(1)), body: [
              { ...p, k: 'assign', target: gap, e: bin('/', g, num(2)) },
              { ...p, k: 'if', cond: bin('>', g, num(1)), then: [{ ...p, k: 'assign', target: gap, e: bin('or', g, num(1)) }], elifs: [] },
              { ...p, k: 'for', v: i, from: bin('+', lo, g), to: hi, body: [
                { ...p, k: 'assign', target: j, e: this.valueOf(i) },
                { ...p, k: 'while', cond: bin('>=', before, lo), body: [
                  { ...p, k: 'if', cond: bin(s.down ? '>=' : '<=', this.valueOf(at(key, before)), this.valueOf(at(key, jv))), then: [{ ...p, k: 'exit' }], elifs: [] },
                  swap,
                  { ...p, k: 'assign', target: j, e: before },
                ] },
              ] },
            ] },
          ]);
        }
        a.label(done);
        return;
      }
      case 'data': return;
      case 'restore': {
        const at = s.name === undefined ? 0 : this.dataAt.get(s.name);
        if (at === undefined) this.err(`There's no label called "${s.name}". Put one before the data: label ${s.name}`, s);
        if (!this.data.length) this.err('There\'s no data in this program: data 1, 2, 3', s);
        this.restore(at);
        return;
      }
      case 'read':
        if (!this.data.length) this.err('There\'s no data in this program to read. Add some: data 1, 2, 3', s);
        for (const t of s.targets) {
          if (t.name.endsWith('$')) {
            const tmp = this.tempText();
            this.setPtr(T0, tmp); this.jsr('rdtext');
            this.assignText(t, { line: t.line, col: t.col, k: 'var', name: `#${tmp}$` });
            this.release();
          } else {
            const v = this.hiddenVar();
            this.jsr('rdnum'); this.store(v);
            this.assign(t, { line: t.line, col: t.col, k: 'var', name: '#' + v });
          }
        }
        return;
      case 'swap': {
        const txt = s.a.name.endsWith('$');
        if (txt !== s.b.name.endsWith('$')) this.err('Only two numbers or two texts can be swapped', s);
        const x = this.pinTarget(s.a), y = this.pinTarget(s.b);
        if (txt) {
          const tmp = this.tempText();
          this.evalText(this.valueOf(x), tmp);
          this.assign(x, this.valueOf(y));
          this.assign(y, { line: s.line, col: s.col, k: 'var', name: `#${tmp}$` });
          this.release();
        } else {
          const keep = this.hiddenVar();
          this.ev(this.valueOf(x)); this.store(keep);
          this.assign(x, this.valueOf(y));
          this.assign(y, { line: s.line, col: s.col, k: 'var', name: '#' + keep });
        }
        return;
      }
      case 'increase': {
        if (s.target.name.endsWith('$')) this.err(`"${s.target.name}" holds text: only numbers can be increased or decreased`, s.target);
        const t = this.pinTarget(s.target);
        this.assign(t, { line: s.line, col: s.col, k: 'bin', op: s.down ? '-' : '+', l: this.valueOf(t), r: s.by ?? { line: s.line, col: s.col, k: 'num', v: 1 } });
        return;
      }
      case 'shuffle': {
        // Fisher-Yates: from the last place down, swap with a random one at or below it
        const arr = this.arrays.get(s.name);
        if (!arr) this.err(`There's no list called "${s.name}". Make one first with dim ${s.name}(size)`, s);
        if (arr.dims.length > 1) this.err(`"${s.name}" is a table with two sizes; shuffle works on a list with one`, s);
        const p = { line: s.line, col: s.col };
        const num = (v: number): Expr => ({ ...p, k: 'num', v });
        const bin = (op: string, l: Expr, r: Expr): Expr => ({ ...p, k: 'bin', op, l, r });
        for (const x of [s.from, s.to]) { const c = x && foldConst(x); if (c !== undefined && (c < 0 || c > arr.dims[0])) this.err(`${c} is outside "${s.name}", which goes from 0 to ${arr.dims[0]}`, x!); }
        // worked out while it runs: never past the ends of the list, where other variables are
        const inside = (e: Expr, name: string, end: number): Expr => (foldConst(e) !== undefined ? e : this.pin({ ...p, k: 'call', name, args: [e, num(end)] }));
        const lo = inside(s.from ?? num(0), 'max', 0), hi = inside(s.to ?? num(arr.dims[0]), 'min', arr.dims[0]);
        const i: Target = { ...p, name: '#' + this.hiddenVar() }, j: Target = { ...p, name: '#' + this.hiddenVar() };
        const at = (t: Target): Target => ({ ...p, name: s.name, idx: [this.valueOf(t)] });
        this.stmt({ ...p, k: 'for', v: i, from: hi, to: bin('+', lo, num(1)), step: num(-1), body: [
          { ...p, k: 'assign', target: j, e: bin('+', lo, { ...p, k: 'call', name: 'rnd', args: [bin('+', bin('-', this.valueOf(i), lo), num(1))] }) },
          { ...p, k: 'swap', a: at(i), b: at(j) },
        ] });
        return;
      }
      case 'printCentre': this.callRoutine(this.routines.get('ub_centre')!, [s.row, this.joined(s.items, s)], s); return;
      case 'drawText': {
        const size = s.size && foldConst(s.size);
        if (size !== undefined && (size < 1 || size > 25)) this.err('The size is 1 (normal) to 25 times', s.size!);
        // the text first, kept while the numbers are worked out
        const t = this.tempText();
        this.evalText(this.joined(s.items, s), t);
        this.toArgs([s.x, s.y, s.size ?? { line: s.line, col: s.col, k: 'num', v: 1 }]);
        this.setPtr(T1, t); this.jsr('dtext');
        this.release();
        return;
      }
      case 'asm': return this.asmBlock(s);
      case 'waitFrac': {
        const pal = a.fresh(), go = a.fresh();
        a.op('LDA', 'abs', 0x02a6); a.op('BNE', 'rel', pal);
        a.op('LDA', 'imm', s.ntsc & 0xff); a.op('LDX', 'imm', s.ntsc >> 8); a.op('JMP', 'abs', go);
        a.label(pal); a.op('LDA', 'imm', s.pal & 0xff); a.op('LDX', 'imm', s.pal >> 8);
        a.label(go); this.jsr('wfn');
        return;
      }
      case 'waitFrames':
        if (s.n) { this.ev(s.n); this.jsr('wfn'); } else this.jsr('wf');
        return;
      case 'waitSeconds': this.ev(s.n); this.jsr('wsec'); return;
      case 'waitKey': this.jsr('wkey'); return;
      case 'seed': this.ev(s.e); this.jsr('seedset'); return;
      case 'randomize': this.jsr('randomize'); return;
      // its memory is kept even when nothing uses it (the compile report says so)
      case 'dimVar': if (s.name.endsWith('$')) this.textLabel(s.name, s, true); else this.varLabel(s.name, s, true); return;
      case 'copyStruct': {
        // the places are worked out once, then each field is copied or swapped
        const x = this.pinTarget(s.a), y = this.pinTarget(s.b);
        for (const f of s.fields) {
          if (s.swap) this.stmt({ line: s.line, col: s.col, k: 'swap', a: fieldOf(x, f), b: fieldOf(y, f) });
          else this.assign(fieldOf(x, f), this.valueOf(fieldOf(y, f)));
        }
        return;
      }
      case 'dim': case 'dimStruct': case 'shared': case 'spriteDefine': case 'includeSprites': return;
      case 'spriteOnOff': case 'spriteSet': case 'move': case 'stopSprite': case 'waitSprite': case 'waitFire': case 'animate':
        return this.spriteStmt(s);
      case 'volume': case 'voiceGate': case 'voiceSet': case 'play': case 'stopMusic': case 'waitMusic': case 'sound': case 'filter':
        return this.soundStmt(s);
      case 'cmd': return this.cmdStmt(s);
      case 'includeFile': return;
      case 'onRaster': {
        const v = foldConst(s.at);
        if (v !== undefined && (v < 0 || v > RASTER_MAX)) this.err(`Raster lines for "on raster" go from 0 to ${RASTER_MAX} (the text area is lines 51 to 250; the program's frame work has line ${FRAME_LINE})`, s.at);
        const info = this.routines.get(s.name)!;
        this.ev(s.at);
        if (v === undefined) {
          // a worked-out line past 255 is the bottom line, below 0 the top one (not the low byte)
          const ok = a.fresh(), neg = a.fresh();
          a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', ok); a.op('BMI', 'rel', neg);
          a.op('LDA', 'imm', RASTER_MAX); a.op('BNE', 'rel', ok);
          a.label(neg); a.op('LDA', 'imm', 0);
          a.label(ok);
        }
        a.op('LDX', 'imm', { l: info.label, part: 'lo' }); a.op('LDY', 'imm', { l: info.label, part: 'hi' });
        this.jsr('rsplit');
        return;
      }
      case 'disk': return this.diskStmt(s);
      case 'playSample': {
        const inc = this.inc(s.name, s, 'sample');
        const smp = inc.sample!;
        const check = (e: Expr | undefined, lo: number, hi: number, what: string) => {
          const v = e && foldConst(e);
          if (v !== undefined && (v < lo || v > hi)) this.err(`${what} go from ${lo} to ${hi}`, e!);
        };
        check(s.ch, 1, 7, 'Sample channels'); check(s.vol, 0, 63, 'Sample volumes (32 is the sample as it is)'); check(s.pan, 0, 15, 'Pans (0 left, 8 the middle, 15 right)');
        const rate = s.rate && foldConst(s.rate);
        if (rate !== undefined && (rate < 100 || rate > 65535)) this.err('Sample rates go from 100 to 65535 (samples a second)', s.rate!);
        const num = (v: number): Expr => ({ line: s.line, col: s.col, k: 'num', v });
        const variable = s.rate && rate === undefined;
        this.toArgs([s.ch ?? num(0), s.vol ?? num(32), s.pan ?? num(8), variable ? s.rate! : num(sampleDivider(rate ?? smp.rate))]);
        if (variable) {
          a.op('LDA', 'abs', { l: 'rt_av', off: 6 }); a.op('LDX', 'abs', { l: 'rt_av', off: 7 }); this.jsr('srate');
          a.op('STA', 'abs', { l: 'rt_av', off: 6 }); a.op('STX', 'abs', { l: 'rt_av', off: 7 });
        }
        a.bss('rt_sp', 8);
        [0, smp.reu >> 8, smp.reu & 0xff, inc.size >> 16, (inc.size >> 8) & 0xff, inc.size & 0xff, s.loop ? 1 : 0, smp.id]
          .forEach((v, i) => { a.op('LDA', 'imm', v); a.op('STA', 'abs', { l: 'rt_sp', off: i }); });
        this.jsr('splay');
        return;
      }
      case 'stopSample': {
        if (!s.e) { a.op('LDA', 'imm', 0); this.jsr('sstop'); return; }
        const named = s.e.k === 'var' ? this.includes.get(s.e.name) : undefined;
        if (named) {
          if (!named.sample) this.err(`"${(s.e as Expr & { k: 'var' }).name}" isn't a sample`, s.e);
          a.op('LDA', 'imm', named.sample.id); this.jsr('sstopid'); return;
        }
        const v = foldConst(s.e);
        if (v !== undefined && (v < 1 || v > 7)) this.err('Sample channels go from 1 to 7 (stop samples stops them all)', s.e);
        if (v !== undefined) { a.op('LDA', 'imm', v); this.jsr('sstop'); return; }
        this.ev(s.e); this.jsr('sstopv');
        return;
      }
      case 'ultimate': {
        // ultimate time$ sends a command of its own, which would replace this one half built
        for (const x of [...(s.first ?? []).flat(), ...s.items]) {
          walkExpr(x, (e) => {
            if (e.k !== 'call' || (e.name !== '$utime$' && e.name !== '$umodel$')) return;
            const n = e.name === '$utime$' ? 'time$' : 'model$';
            this.err(`ultimate ${n} sends a command of its own: keep it in a text variable first (t$ = ultimate ${n}), then use t$ here`, e);
          });
        }
        for (const items of [...(s.first ?? []), s.items]) {
          this.jsr('uclear');
          for (const x of items) {
            if (isText(x)) {
              const src = this.textSource(x);
              this.setPtr(T1, src.label); this.jsr('uputs');
              if (src.temp) this.release();
            } else {
              const v = foldConst(x);
              if (v !== undefined && (v < 0 || v > 255)) this.err('Command bytes go from 0 to 255 (text in quotes goes as it is)', x);
              this.ev(x); this.jsr('uput');
            }
          }
          this.jsr('uexec');
        }
        return;
      }
      case 'reu': {
        const c = foldConst(s.args[1]);
        if (c !== undefined && (c < 0 || c > 255)) this.err('REU banks go from 0 to 255 (64 KB each: 256 make 16 MB)', s.args[1]);
        if (c === 0 && s.op !== 'fetch' && [...this.includes.values()].some((x) => x.sample)) {
          this.warnings.push(new UBError('The program\'s samples are in REU bank 0: this overwrites them. Use banks 1 and up for your own things', s.line, s.col));
        }
        this.toArgs(s.args);
        a.op('LDA', 'imm', { store: 0x90, fetch: 0x91, swap: 0x92 }[s.op]); this.jsr('reudma');
        return;
      }
      case 'breakpoint': {
        const l = a.fresh('bp');
        a.label(l);
        this.bps.push({ label: l, line: s.line });
        return;
      }
      case 'watch':
        for (const t of s.targets) {
          if (t.name.endsWith('$')) this.err('watch shows numbers: for text, use debug print', t);
          if (t.idx) {
            const arr = this.arrays.get(t.name);
            if (!arr) this.err(`There's no list called "${t.name}"`, t);
            const ix = t.idx.map((x) => foldConst(x));
            if (ix.some((x) => x === undefined) || ix.length !== arr.dims.length) this.err('watch needs fixed places in a list, like watch scores(3)', t);
            let off = 0;
            ix.forEach((x, i) => { if (x! < 0 || x! > arr.dims[i]) this.err(`${x} is outside "${t.name}"`, t); off = off * (arr.dims[i] + 1) + x!; });
            this.watchList.push({ name: `${t.name}(${ix.join(', ')})`, label: arr.label, off: off * 2, size: 2 });
          } else this.watchList.push({ name: t.name, label: this.varLabel(t.name, t, false), off: 0, size: 2 });
        }
        return;
      case 'debugPrint': {
        const site = this.dbgSites.length;
        const parts: DebugSite['parts'] = [];
        this.dbgSites.push({ line: s.line, parts });
        const item = (kind: DebugItem['kind']) => {
          if (this.dbgItems.length >= 256) this.err('Too many debug print values (up to 256 in a program)', s);
          a.op('LDY', 'imm', this.dbgItems.length); this.jsr('dbg');
          this.dbgItems.push({ site, kind });
        };
        for (const it of s.items) {
          if ('sep' in it) { if (it.sep === ',') parts.push({ text: ' ' }); continue; }
          if (it.e.k === 'str') { parts.push({ text: it.e.v }); continue; }
          parts.push({ value: true });
          if (isText(it.e)) {
            const src = this.textSource(it.e);
            a.op('LDA', 'imm', { l: src.label, part: 'lo' }); a.op('LDX', 'imm', { l: src.label, part: 'hi' });
            item('text');
            if (src.temp) this.release();
          } else { this.ev(it.e); item('num'); }
        }
        item('end');
        return;
      }
      case 'stopRaster': {
        if (!s.name) { this.jsr('rstopall'); return; }
        const info = this.routines.get(s.name)!;
        a.op('LDX', 'imm', { l: info.label, part: 'lo' }); a.op('LDY', 'imm', { l: info.label, part: 'hi' });
        this.jsr('rstop');
        return;
      }
      case 'charsetUse': {
        const inc = this.inc(s.name, s, 'charset');
        a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 0xf1); a.op('ORA', 'imm', (inc.fixed! >> 10) & 0x0e); a.op('STA', 'abs', 0xd018);
        return;
      }
      case 'showPicture': {
        const inc = this.inc(s.name, s, 'picture');
        const copy = (off: number, to: number, n: number) => {
          a.bss('rt_av', 12);
          for (const [i, v] of [[0, { l: inc.label, off }], [1, to], [2, n]] as const) {
            a.op('LDA', 'imm', typeof v === 'number' ? v & 0xff : { ...v, part: 'lo' }); a.op('STA', 'abs', { l: 'rt_av', off: i * 2 });
            a.op('LDA', 'imm', typeof v === 'number' ? v >> 8 : { ...v, part: 'hi' }); a.op('STA', 'abs', { l: 'rt_av', off: i * 2 + 1 });
          }
          this.jsr('copy');
        };
        copy(0, 0x2000, 8000);
        copy(8000, this.a.screen, 1000);
        if (inc.picture === 'koala') {
          copy(9000, 0xd800, 1000);
          a.op('LDA', 'abs', { l: inc.label, off: 10000 }); a.op('STA', 'abs', 0xd021);
        } else { a.op('LDA', 'abs', { l: inc.label, off: 9000 }); a.op('STA', 'abs', 0xd020); }
        a.op('LDA', 'imm', inc.picture === 'koala' ? 4 : 3); this.jsr('bmregs');
        return;
      }
      case 'playTune': {
        const inc = this.inc(s.name, s, 'music');
        const t = inc.tune!;
        const song = s.song ? foldConst(s.song) : 1;
        if (song !== undefined && (song < 1 || song > t.songs)) this.err(`"${s.name}" has ${t.songs} song${t.songs === 1 ? '' : 's'}: 1${t.songs > 1 ? ` to ${t.songs}` : ''}`, s.song ?? s);
        a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_tuneon');
        a.op('LDA', 'imm', t.play & 0xff); a.op('STA', 'abs', { l: 'rt_tunecall', off: 1 });
        a.op('LDA', 'imm', t.play >> 8); a.op('STA', 'abs', { l: 'rt_tunecall', off: 2 });
        if (s.song) { this.ev(s.song); a.op('SEC'); a.op('SBC', 'imm', 1); } else a.op('LDA', 'imm', 0);
        a.op('JSR', 'abs', t.init);
        if ([...this.includes.values()].some((i) => i.tune && !i.tune.ntsc)) { a.bss('rt_tunepal', 1); a.op('LDA', 'imm', t.ntsc ? 0 : 1); a.op('STA', 'abs', 'rt_tunepal'); }
        a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_tuneon');
        return;
      }
      case 'input': {
        const q = this.str((s.prompt ?? '') + '? ');
        a.op('LDA', 'imm', { l: q, part: 'lo' }); a.op('LDX', 'imm', { l: q, part: 'hi' }); this.jsr('prstr');
        const t = this.tempText();
        this.setPtr(T0, t); this.jsr('tinput');
        if (s.target.name.endsWith('$')) {
          if (s.target.idx) {
            if (!this.arrays.has(s.target.name)) this.err(`There's no list called "${s.target.name}". Make one first with dim ${s.target.name}(size)`, s.target);
            this.elementAddr(s.target.name, s.target.idx, s.target);
            a.op('LDA', 'zp', PTR); a.op('STA', 'zp', T0); a.op('LDA', 'zp', PTR + 1); a.op('STA', 'zp', T0 + 1);
            this.setPtr(T1, t); this.jsr('tcopy');
          } else this.copyText(t, this.textLabel(s.target.name, s.target, true));
        } else {
          // a number: read it from what was typed
          this.setPtr(T1, t); this.jsr('tval');
          if (s.target.idx) {
            if (!this.arrays.has(s.target.name)) this.err(`There's no list called "${s.target.name}". Make one first with dim ${s.target.name}(size)`, s.target);
            a.op('PHA'); a.op('TXA'); a.op('PHA');
            this.elementAddr(s.target.name, s.target.idx, s.target);
            a.op('LDY', 'imm', 1); a.op('PLA'); a.op('STA', 'izy', PTR); a.op('DEY'); a.op('PLA'); a.op('STA', 'izy', PTR);
          } else this.store(this.varLabel(s.target.name, s.target, true));
        }
        this.release();
        return;
      }
    }
  }

  // ------------------------------------------------------------ asm blocks
  /**
   * asm ... end asm: one instruction or label to a line. Names are the block's own labels, then the
   * program's constants, variables, lists, included files, labels and procedures.
   */
  private asmBlock(s: Stmt & { k: 'asm' }): void {
    const a = this.a;
    const id = this.hidden++;
    const lines: { text: string; at: Pos }[] = [];
    const own = new Map<string, string>();
    for (const l of s.lines) {
      // comments: ; or // (not inside quotes)
      let text = l.text.replace(/("[^"]*"|'.')|;.*$|\/\/.*$/g, (_, q) => q ?? '').trim();
      const at: Pos = { line: l.line, col: l.text.length - l.text.trimStart().length + 1 };
      const m = /^([a-z_][a-z0-9_]*)\s*:\s*(.*)$/i.exec(text);
      if (m) {
        const n = m[1].toLowerCase();
        if (own.has(n)) this.err(`The label "${n}" is in this asm block twice`, at);
        own.set(n, `asm${id}_${n}`);
        this.names.set(`asm${id}_${n}`, `asm label ${n}`);
        lines.push({ text: m[1] + ':', at });
        text = m[2];
      }
      if (text) lines.push({ text, at });
    }
    const literal = (t: string): number | undefined => (/^\$[0-9a-f]+$/i.test(t) ? parseInt(t.slice(1), 16) : /^%[01]+$/.test(t) ? parseInt(t.slice(1), 2)
      : /^\d+$/.test(t) ? parseInt(t, 10) : /^'.'$/.test(t) ? petscii(t[1])[0] : s.consts.get(t.toLowerCase()));
    const value = (text: string, at: Pos, writes = false): Operand => {
      const part = text[0] === '<' ? 'lo' : text[0] === '>' ? 'hi' : undefined;
      const m = /^('.'|[$%]?[a-z0-9_]+(?:\.[a-z_][a-z0-9_]*)?\$?)\s*(?:([+-])\s*(\$[0-9a-f]+|\d+))?$/i.exec((part ? text.slice(1) : text).trim().replace(/^\((.*)\)$/, '$1').trim());
      if (!m) this.err(`I can't read "${text}". Values are numbers ($D020, 53280, %1010), names, name+1, <name or >name`, at);
      const off = m[3] ? (m[2] === '-' ? -1 : 1) * literal(m[3])! : 0;
      const n = literal(m[1]);
      if (n !== undefined) { const v = (n + off) & 0xffff; return part === 'lo' ? v & 0xff : part === 'hi' ? v >> 8 : v; }
      const name = m[1].toLowerCase();
      const inc = this.includes.get(name);
      if (inc?.fixed !== undefined) { const v = inc.fixed + off; return part === 'lo' ? v & 0xff : part === 'hi' ? v >> 8 : v; }
      const file = own.has(name) || inc || this.arrays.has(name) || this.userLabels.has(name) || this.routines.has(name) ? undefined : this.asmFiles?.operand(name, off);
      if (typeof file === 'number') return part === 'lo' ? file & 0xff : part === 'hi' ? file >> 8 : file;
      if (typeof file === 'object') return { ...file, part };
      const l = own.get(name) ?? inc?.label ?? this.arrays.get(name)?.label ?? (this.userLabels.has(name) ? 'u_' + name : undefined) ?? this.routines.get(name)?.label
        ?? (name.endsWith('$') ? this.textLabel(name, at, writes) : this.varLabel(name, at, writes));
      return { l, off, part };
    };
    for (const { text, at } of lines) {
      this.lineMap.push({ line: at.line, addr: a.pc });
      if (text.endsWith(':')) {
        const l = own.get(text.slice(0, -1).toLowerCase());
        if (!l) this.err('A colon only goes after a label, at the start of a line, like loop:', at);
        a.label(l); continue;
      }
      const d = /^[.!](byte|word|text)\s+(.+)$/i.exec(text);
      if (d) {
        const kind = d[1].toLowerCase();
        for (const m of d[2].matchAll(/\s*(?:"([^"]*)"|'.'|[^,]+)/g)) {
          if (m[1] !== undefined) { a.bytes(...petscii(m[1])); continue; }
          if (!m[0].trim()) continue;
          const v = value(m[0].trim(), at);
          if (kind === 'word') a.word(v);
          else if (typeof v === 'number') { if (v > 255) this.err(`${v} doesn't fit in a byte (0-255): use .word, <${m[0].trim()} or >${m[0].trim()}`, at); a.bytes(v); }
          else if (typeof v === 'object' && v.part) a.byte(v);
          else this.err(`${m[0].trim()} is an address, which doesn't fit in a byte: use .word, <${m[0].trim()} or >${m[0].trim()}`, at);
        }
        continue;
      }
      const m = /^([a-z]{3})(?:\s+(.+))?$/i.exec(text);
      const name = m?.[1].toUpperCase() ?? '';
      const arg = m?.[2]?.trim();
      const known = (['imp', 'acc', 'imm', 'zp', 'abs', 'rel', 'ind'] as const).some((x) => opcodeFor(name, x) !== undefined);
      if (!m || !known) this.err(`"${text.split(/\s/)[0]}" isn't a 6502 instruction. A label ends in a colon, like loop:`, at);
      if (!arg || arg.toUpperCase() === 'A') {
        const mode = opcodeFor(name, 'acc') !== undefined ? 'acc' : 'imp';
        if (opcodeFor(name, mode) === undefined) this.err(`${name} needs something to work on, like ${name} ${BRANCHES.has(name) ? 'loop' : name.startsWith('J') ? '$FFD2' : '$D020'}`, at);
        a.op(name, mode);
        continue;
      }
      if (BRANCHES.has(name)) {
        const to = own.get(arg.toLowerCase());
        if (!to) this.err(`There's no label "${arg}" in this asm block to branch to`, at);
        this.asmBranches.push({ from: a.pc, to, at });
        a.op(name, 'rel', to);
        continue;
      }
      const shapes: [RegExp, Mode, Mode?][] = [[/^#\s*(.+)$/, 'imm'], [/^\((.+),\s*x\s*\)$/i, 'izx'], [/^\((.+)\)\s*,\s*y$/i, 'izy'], [/^\(([^()]+)\)$/, 'ind'],
        [/^(.+?)\s*,\s*x$/i, 'zpx', 'abx'], [/^(.+?)\s*,\s*y$/i, 'zpy', 'aby'], [/^(.+)$/, 'zp', 'abs']];
      const [re, short, long] = shapes.find(([re]) => re.test(arg))!;
      const v = value(re.exec(arg)![1].trim(), at, WRITES.has(name));
      const isByte = typeof v === 'number' ? v < 256 : !!v && typeof v === 'object' && !!v.part;
      const mode = long && !(isByte && opcodeFor(name, short) !== undefined) ? long : short;
      if (opcodeFor(name, mode) === undefined) this.err(`${name} can't be used like this: ${text}`, at);
      if ((mode === 'imm' || mode === 'izx' || mode === 'izy') && !isByte) {
        this.err(mode === 'imm' ? `${arg} doesn't fit in a byte: use #<name for the low half or #>name for the high half` : 'The address in brackets must be in zero page: $FB to $FE are free to use', at);
      }
      a.op(name, mode, v);
    }
  }

  // ------------------------------------------------------------ screen, graphics, raster, memory
  /** Values into the argument slots rt_av (through the stack when working one out could use the slots). */
  private toArgs(args: Expr[]): void {
    const a = this.a;
    a.bss('rt_av', 12);
    let calls = false;
    for (const x of args) walkExpr(x, (e) => { if (e.k === 'call') calls = true; });
    if (!calls) {
      args.forEach((x, i) => { this.ev(x); a.op('STA', 'abs', { l: 'rt_av', off: i * 2 }); a.op('STX', 'abs', { l: 'rt_av', off: i * 2 + 1 }); });
      return;
    }
    for (const x of args) { this.ev(x); a.op('PHA'); a.op('TXA'); a.op('PHA'); }
    for (let i = args.length - 1; i >= 0; i--) {
      a.op('PLA'); a.op('STA', 'abs', { l: 'rt_av', off: i * 2 + 1 }); a.op('PLA'); a.op('STA', 'abs', { l: 'rt_av', off: i * 2 });
    }
  }

  private cmdStmt(s: Stmt & { k: 'cmd' }): void {
    const a = this.a;
    const c = (i: number) => foldConst(s.args[i]);
    const lib = LIB_FOR[s.op];
    if (lib) { this.callRoutine(this.routines.get(lib)!, s.args, s); return; }
    switch (s.op) {
      case 'setchar': case 'setcolour': this.toArgs(s.args); this.jsr(s.op); return;
      case 'reverse': a.op('LDA', 'imm', c(0) ? 18 : 146); a.op('JSR', 'abs', CHROUT); return;
      case 'screen':
        a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x6f); if (c(0)) a.op('ORA', 'imm', 0x10); a.op('STA', 'abs', 0xd011);
        return;
      case 'charset':
        // the character ROM: $1000 (upper) or $1800 (lower), also after an included one
        a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 0xf1); a.op('ORA', 'imm', c(0) ? 6 : 4); a.op('STA', 'abs', 0xd018);
        return;
      case 'mode': {
        const m = c(0);
        if (m !== undefined && (m < 0 || m > 4)) this.err('The modes are M_TEXT, M_MULTICOLOUR_TEXT, M_EXTENDED, M_BITMAP and M_MULTICOLOUR_BITMAP', s.args[0]);
        this.ev(s.args[0]); this.jsr('mode');
        return;
      }
      case 'pen': {
        const v = c(0);
        if (v !== undefined && (v < 0 || v > 15)) this.err('Colours go from 0 to 15', s.args[0]);
        a.bss('rt_pen', 1); this.ev(s.args[0]); a.op('AND', 'imm', 15); a.op('STA', 'abs', 'rt_pen');
        return;
      }
      case 'plot': case 'unplot':
        this.toArgs(s.args); a.bss('rt_pmode', 1); a.op('LDA', 'imm', s.op === 'plot' ? 0 : 1); a.op('STA', 'abs', 'rt_pmode'); this.jsr('plot');
        return;
      case 'line':
        // machine code (rt_line): plot for every pixel, in the pen colour
        this.toArgs(s.args); a.bss('rt_pmode', 1); a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_pmode'); this.jsr('line');
        return;
      case 'bclear': this.jsr('bclear'); return;
      case 'waitRaster': {
        const v = c(0);
        if (v !== undefined && (v < 0 || v > 311)) this.err('Raster lines go from 0 to 311 (0 to 262 on an NTSC C64)', s.args[0]);
        this.ev(s.args[0]); this.jsr('wraster');
        return;
      }
      case 'scrollx': case 'scrolly': {
        const v = c(0);
        if (v !== undefined && (v < 0 || v > 7)) this.err('Fine scrolling goes from 0 to 7 pixels', s.args[0]);
        const reg = s.op === 'scrollx' ? 0xd016 : 0xd011;
        this.ev(s.args[0]); a.op('AND', 'imm', 7); a.op('STA', 'zp', T4);
        a.op('LDA', 'abs', reg); a.op('AND', 'imm', s.op === 'scrollx' ? 0xf8 : 0x78); a.op('ORA', 'zp', T4); a.op('STA', 'abs', reg);
        return;
      }
      case 'columns':
        a.op('LDA', 'abs', 0xd016); a.op('AND', 'imm', 0xf7); if (c(0) === 40) a.op('ORA', 'imm', 8); a.op('STA', 'abs', 0xd016);
        return;
      case 'rows':
        a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x77); if (c(0) === 25) a.op('ORA', 'imm', 8); a.op('STA', 'abs', 0xd011);
        return;
      case 'resetTimer':
        this.usesTimer = true;
        a.op('PHP'); a.op('SEI'); a.op('LDA', 'imm', 0); a.op('STA', 'zp', 0xa0); a.op('STA', 'zp', 0xa1); a.op('STA', 'zp', 0xa2); a.op('PLP');
        return;
      case 'copy': case 'fillmem': this.toArgs(s.args); this.jsr(s.op); return;
      case 'shift':
        // the screen and its colours move one cell; the row or column left behind gets spaces in the text colour
        this.jsr(['shl', 'shr', 'shu', 'shd'][c(0)!]);
        return;
      case 'mousePort': a.op('LDA', 'imm', c(0) === 2 ? 0x80 : 0x40); a.op('STA', 'abs', 'rt_msel'); return;
      case 'speed': {
        const v = c(0);
        if (v !== undefined && (v < 1 || v > 64)) this.err('The Ultimate 64 runs at 1 to 64 MHz (1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48 or 64)', s.args[0]);
        this.ev(s.args[0]); this.jsr('tspeed');
        return;
      }
      case 'badlines':
        // $D031 bit 7 set: the CPU doesn't wait for the VIC-II's badlines
        a.op('LDA', 'abs', 0xd031);
        if (c(0)) a.op('AND', 'imm', 0x7f); else a.op('ORA', 'imm', 0x80);
        a.op('STA', 'abs', 0xd031);
        return;
      case 'sys': {
        const at = c(0);
        if (at !== undefined) { a.op('JSR', 'abs', at & 0xffff); return; }
        // a raster procedure has its own jump: an interrupt between the main program's store and its JSR would change the target
        const which = this.cur && this.irqRoutines.has(this.cur.r.name) ? 'sysi' : 'sys';
        this.ev(s.args[0]); a.op('STA', 'abs', { l: this.use(which), off: 1 }); a.op('STX', 'abs', { l: `rt_${which}`, off: 2 }); a.op('JSR', 'abs', `rt_${which}`);
        return;
      }
    }
  }

  /** the code after a block's body (loop counting, jumping back) belongs to its closing line */
  private endOf(s: Pos): void { if (s.endLine && !this.cur?.r.lib) this.lineMap.push({ line: s.endLine, addr: this.a.pc }); }

  // ------------------------------------------------------------ sprites and input
  /** A fixed sprite number (0-7), or null when it's worked out while running. */
  private spriteNo(n: Expr): number | null {
    const v = foldConst(n);
    if (v === undefined) return null;
    if (v < 0 || v > 7) this.err('Sprite numbers go from 0 to 7', n);
    return v;
  }
  /** An instruction on table + sprite: absolute for a fixed sprite, else X-indexed (X = sprite). */
  private ix(op: string, base: string | number, k: number | null): void {
    if (k !== null) this.a.op(op, 'abs', typeof base === 'number' ? base + k : { l: base, off: k });
    else this.a.op(op, 'abx', base);
  }
  /** X = sprite number, when it isn't fixed */
  private loadX(n: Expr, k: number | null): void { if (k === null) { this.ev(n); this.a.op('TAX'); } }
  /** A/X = -1 when the Z flag says so (zero = yes when yesOnZero), else 0 */
  private boolZ(yesOnZero: boolean): void {
    const a = this.a, no = a.fresh(), d = a.fresh();
    a.op(yesOnZero ? 'BNE' : 'BEQ', 'rel', no); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('BNE', 'rel', d);
    a.label(no); a.op('LDA', 'imm', 0); a.op('TAX'); a.label(d);
  }
  /** value (8.8 fixed point speed) -> T2 */
  private speedTo(e: Expr, fixed: boolean | undefined, dest: Operand): void {
    const a = this.a;
    if (fixed) { const v = foldConst(e)! & 0xffff; a.op('LDA', 'imm', v & 0xff); this.mem('STA', dest); a.op('LDA', 'imm', v >> 8); this.mem('STA', dest, true); return; }
    const c = foldConst(e);
    if (c !== undefined && (c < -127 || c > 127)) this.err('A speed goes from -127 to 127 pixels per frame', e);
    this.ev(e); this.mem('STA', dest, true); a.op('LDA', 'imm', 0); this.mem('STA', dest);
  }

  private spriteStmt(s: Stmt): void {
    const a = this.a;
    const t = (n: string) => 'rt_' + n;
    switch (s.k) {
      case 'spriteOnOff': {
        const k = this.spriteNo(s.n);
        if (k !== null) {
          a.op('LDA', 'abs', 0xd015); a.op(s.on ? 'ORA' : 'AND', 'imm', s.on ? 1 << k : ~(1 << k) & 0xff); a.op('STA', 'abs', 0xd015);
          return;
        }
        this.ev(s.n); a.op('TAX');
        if (s.on) { a.op('LDA', 'abs', 0xd015); a.op('ORA', 'abx', this.use('bit')); }
        else { a.op('LDA', 'abx', this.use('bit')); a.op('EOR', 'imm', 0xff); a.op('AND', 'abs', 0xd015); }
        a.op('STA', 'abs', 0xd015);
        return;
      }
      case 'spriteSet': {
        if (s.prop === 'colour1' || s.prop === 'colour2') { this.ev(s.e); a.op('STA', 'abs', s.prop === 'colour1' ? 0xd025 : 0xd026); return; }
        const k = this.spriteNo(s.n!);
        if (s.prop === 'speedx' || s.prop === 'speedy') this.speedTo(s.e, s.fixed, T2);
        else {
          if (s.prop === 'shape') {
            const f = foldConst(s.e);
            if (f !== undefined && !this.frames.has(f)) this.err(`There's no frame ${f}: make it with "sprite define ${f}" or "include sprites"`, s.e);
          }
          if (s.prop === 'colour') { const c = foldConst(s.e); if (c !== undefined && (c < 0 || c > 15)) this.err('Colours go from 0 to 15', s.e); }
          this.ev(s.e); a.op('STA', 'zp', T2); a.op('STX', 'zp', T2 + 1);
        }
        this.loadX(s.n!, k);
        switch (s.prop) {
          case 'x': case 'y': {
            const [lo, hi, fr] = s.prop === 'x' ? ['sxl', 'sxh', 'sfx'] : ['syl', 'syh', 'sfy'];
            const keep = a.fresh();
            a.op('PHP'); a.op('SEI');
            a.op('LDA', 'zp', T2); this.ix('STA', t(lo), k); a.op('LDA', 'zp', T2 + 1); this.ix('STA', t(hi), k);
            a.op('LDA', 'imm', 0); this.ix('STA', t(fr), k);
            // placing a gliding sprite ends the glide
            this.ix('LDA', t('smode'), k); a.op('CMP', 'imm', 2); a.op('BNE', 'rel', keep); a.op('LDA', 'imm', 0); this.ix('STA', t('smode'), k);
            a.label(keep); a.op('PLP');
            return;
          }
          case 'colour': a.op('LDA', 'zp', T2); this.ix('STA', 0xd027, k); return;
          case 'shape':
            a.op('LDY', 'zp', T2); a.op('LDA', 'aby', 'rt_frames'); this.ix('STA', this.a.screen + 0x3f8, k);
            a.op('LDA', 'zp', T2); this.ix('STA', t('acur'), k); a.op('LDA', 'imm', 0); this.ix('STA', t('aspd'), k);
            return;
          case 'edge': a.op('LDA', 'zp', T2); this.ix('STA', t('sedge'), k); return;
          case 'multicolour': case 'wide': case 'tall': case 'behind': {
            const reg = { multicolour: 0xd01c, wide: 0xd01d, tall: 0xd017, behind: 0xd01b }[s.prop];
            const clr = a.fresh(), d = a.fresh();
            a.op('LDA', 'zp', T2); a.op('ORA', 'zp', T2 + 1); a.op('BEQ', 'rel', clr);
            a.op('LDA', 'abs', reg);
            if (k !== null) a.op('ORA', 'imm', 1 << k); else a.op('ORA', 'abx', this.use('bit'));
            a.op('STA', 'abs', reg); a.op('JMP', 'abs', d);
            a.label(clr);
            if (k !== null) { a.op('LDA', 'abs', reg); a.op('AND', 'imm', ~(1 << k) & 0xff); }
            else { a.op('LDA', 'abx', this.use('bit')); a.op('EOR', 'imm', 0xff); a.op('AND', 'abs', reg); }
            a.op('STA', 'abs', reg);
            a.label(d);
            return;
          }
          case 'speedx': case 'speedy': {
            const [vl, vh] = s.prop === 'speedx' ? ['svxl', 'svxh'] : ['svyl', 'svyh'];
            a.op('PHP'); a.op('SEI');
            a.op('LDA', 'zp', T2); this.ix('STA', t(vl), k); a.op('LDA', 'zp', T2 + 1); this.ix('STA', t(vh), k);
            if (k !== null) a.op('LDX', 'imm', k);
            a.op('JSR', 'abs', this.use('sdrift'));
            a.op('PLP');
            return;
          }
        }
        return;
      }
      case 'move': {
        a.bss('rt_gtx', 2); a.bss('rt_gty', 2);
        this.ev(s.x); this.store('rt_gtx');
        this.ev(s.y); this.store('rt_gty');
        const k = this.spriteNo(s.n);
        if (s.speed) {
          this.use('sglide');
          this.speedTo(s.speed, s.fixed, 'rt_gs');
          if (k !== null) a.op('LDA', 'imm', k); else this.ev(s.n);
          a.op('STA', 'abs', 'rt_gn'); a.op('JSR', 'abs', 'rt_sglide');
          return;
        }
        this.loadX(s.n, k);
        const keep = a.fresh();
        a.op('PHP'); a.op('SEI');
        for (const [src, lo, hi] of [['rt_gtx', 'sxl', 'sxh'], ['rt_gty', 'syl', 'syh']]) {
          a.op('LDA', 'abs', src); this.ix('STA', t(lo), k); a.op('LDA', 'abs', { l: src, off: 1 }); this.ix('STA', t(hi), k);
        }
        a.op('LDA', 'imm', 0); this.ix('STA', t('sfx'), k); this.ix('STA', t('sfy'), k);
        this.ix('LDA', t('smode'), k); a.op('CMP', 'imm', 2); a.op('BNE', 'rel', keep); a.op('LDA', 'imm', 0); this.ix('STA', t('smode'), k);
        a.label(keep); a.op('PLP');
        return;
      }
      case 'stopSprite': {
        const k = this.spriteNo(s.n);
        this.loadX(s.n, k);
        a.op('PHP'); a.op('SEI'); a.op('LDA', 'imm', 0);
        for (const n of ['smode', 'svxl', 'svxh', 'svyl', 'svyh', 'sfx', 'sfy']) this.ix('STA', t(n), k);
        a.op('PLP');
        return;
      }
      case 'waitSprite': {
        const k = this.spriteNo(s.n);
        this.loadX(s.n, k);
        const l = a.fresh();
        a.label(l); this.ix('LDA', t('smode'), k); a.op('CMP', 'imm', 2); a.op('BEQ', 'rel', l);
        return;
      }
      case 'waitFire': {
        const p = foldConst(s.port);
        if (p !== undefined && p !== 1 && p !== 2) this.err('Joystick ports are 1 and 2', s.port);
        if (p !== undefined) a.op('LDA', 'imm', p === 1 ? 1 : 0); else { this.ev(s.port); a.op('AND', 'imm', 1); }
        a.op('JSR', 'abs', this.use('wfire'));
        return;
      }
      case 'animate': {
        const k = this.spriteNo(s.n);
        if (!s.first) { this.loadX(s.n, k); a.op('LDA', 'imm', 0); this.ix('STA', t('aspd'), k); return; }
        for (const f of [s.first, s.last!]) {
          const v = foldConst(f);
          if (v !== undefined && !this.frames.has(v)) this.err(`There's no frame ${v}: make it with "sprite define ${v}" or "include sprites"`, f);
        }
        a.bss('rt_anf', 1); a.bss('rt_anl', 1); a.bss('rt_ans', 1);
        this.ev(s.first); a.op('STA', 'abs', 'rt_anf');
        this.ev(s.last!); a.op('STA', 'abs', 'rt_anl');
        if (s.speed) { this.ev(s.speed); a.op('STA', 'abs', 'rt_ans'); } else { a.op('LDA', 'imm', 4); a.op('STA', 'abs', 'rt_ans'); }
        this.loadX(s.n, k);
        a.op('PHP'); a.op('SEI');
        a.op('LDA', 'abs', 'rt_anf'); this.ix('STA', t('afirst'), k); this.ix('STA', t('acur'), k);
        a.op('TAY'); a.op('LDA', 'aby', 'rt_frames'); this.ix('STA', this.a.screen + 0x3f8, k);
        a.op('LDA', 'abs', 'rt_anl'); this.ix('STA', t('alast'), k);
        a.op('LDA', 'abs', 'rt_ans'); this.ix('STA', t('atim'), k); this.ix('STA', t('aspd'), k);
        a.op('PLP');
        return;
      }
    }
  }

  // ------------------------------------------------------------ sound
  /** Fixed voices use direct addresses. For a variable, X selects the shadow
   * byte and Y the register offset within the chip. Ignore invalid indices. */
  private withVoice(v: Expr, emit: (k: number | null) => void, preserveValue = false): void {
    const c = foldConst(v);
    if (c !== undefined) {
      if (c < 1 || c > 6) this.err('Voices are 1, 2 and 3, and 4, 5 and 6 on the second SID', v);
      emit(c - 1);
      return;
    }
    const a = this.a, skip = a.fresh();
    // A function in the selector can use the same temporaries as the value.
    if (preserveValue) for (const z of [T2, T2 + 1]) { a.op('LDA', 'zp', z); a.op('PHA'); }
    this.ev(v);
    a.op('CPX', 'imm', 0);
    const low = a.fresh();
    a.op('BEQ', 'rel', low); a.op('LDA', 'imm', 0);
    a.label(low); a.op('TAX'); a.op('DEX');
    if (preserveValue) for (const z of [T2 + 1, T2]) { a.op('PLA'); a.op('STA', 'zp', z); }
    a.op('CPX', 'imm', 6); a.op('BCS', 'rel', skip);
    a.op('LDY', 'abx', this.use('voff'));
    emit(null);
    a.label(skip);
  }
  /** a register of voice k's chip: reg is its address on the first SID for voice 1 */
  private sidReg(reg: number, k: number): number { return k < 3 ? reg + k * 7 : reg - 0xd400 + this.a.sid2 + (k - 3) * 7; }
  /** an instruction on a SID voice register (reg = its address for voice 1) */
  private sid(op: string, reg: number, k: number | null): void {
    if (k !== null) { this.a.op(op, 'abs', this.sidReg(reg, k)); return; }
    if (!this.a.sid2) { this.a.op(op, 'aby', reg); return; }
    // X = voice - 1: voices 4-6 are on the second SID (Y is the offset within the chip)
    const two = this.a.fresh(), done = this.a.fresh();
    this.a.op('CPX', 'imm', 3); this.a.op('BCS', 'rel', two);
    this.a.op(op, 'aby', reg); this.a.op('JMP', 'abs', done);
    this.a.label(two); this.a.op(op, 'aby', reg - 0xd400 + this.a.sid2);
    this.a.label(done);
  }
  /** the value in A to the second SID's register too (volume, filter), when there is one */
  private sid2Too(reg: number): void { if (this.a.sid2) this.a.op('STA', 'abs', reg - 0xd400 + this.a.sid2); }
  private vctl(op: string, k: number | null): void {
    if (k !== null) this.a.op(op, 'abs', { l: 'rt_vctl', off: k }); else this.a.op(op, 'abx', 'rt_vctl');
  }

  private soundStmt(s: Stmt): void {
    const a = this.a;
    switch (s.k) {
      case 'volume':
        this.ev(s.e); a.op('AND', 'imm', 15); a.op('STA', 'abs', 'rt_vol'); a.op('JSR', 'abs', this.use('sndvol'));
        return;
      case 'voiceGate': {
        this.withVoice(s.v, (k) => {
          this.vctl('LDA', k); a.op(s.on ? 'ORA' : 'AND', 'imm', s.on ? 1 : 0xfe); this.vctl('STA', k); this.sid('STA', 0xd404, k);
        });
        return;
      }
      case 'voiceSet': {
        // the value first (into T2), then the voice
        if (s.prop === 'note' && s.note !== undefined) {
          const f = noteFreq(s.note);
          a.op('LDA', 'imm', f & 0xff); a.op('STA', 'zp', T2); a.op('LDA', 'imm', f >> 8); a.op('STA', 'zp', T2 + 1);
        } else if (s.prop === 'note') {
          this.ev(s.e[0]); a.op('ASL', 'acc'); a.op('TAY');
          a.op('LDA', 'aby', this.use('notes')); a.op('STA', 'zp', T2); a.op('LDA', 'aby', { l: 'rt_notes', off: 1 }); a.op('STA', 'zp', T2 + 1);
        } else if (s.prop === 'envelope') {
          for (const x of s.e) { const c = foldConst(x); if (c !== undefined && (c < 0 || c > 15)) this.err('Attack, decay, sustain and release each go from 0 to 15', x); }
          for (const [i, dst] of [[0, T2], [2, T2 + 1]] as const) {
            this.ev(s.e[i]); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('STA', 'zp', dst);
            this.ev(s.e[i + 1]); a.op('AND', 'imm', 15); a.op('ORA', 'zp', dst); a.op('STA', 'zp', dst);
          }
        } else { this.ev(s.e[0]); a.op('STA', 'zp', T2); a.op('STX', 'zp', T2 + 1); }
        this.withVoice(s.v, (k) => {
          switch (s.prop) {
            case 'wave':
              this.vctl('LDA', k); a.op('AND', 'imm', 1); a.op('ORA', 'zp', T2); this.vctl('STA', k); this.sid('STA', 0xd404, k);
              return;
            case 'pulse':
              a.op('LDA', 'zp', T2); this.sid('STA', 0xd402, k); a.op('LDA', 'zp', T2 + 1); a.op('AND', 'imm', 15); this.sid('STA', 0xd403, k);
              return;
            case 'frequency': case 'note':
              a.op('LDA', 'zp', T2); this.sid('STA', 0xd400, k); a.op('LDA', 'zp', T2 + 1); this.sid('STA', 0xd401, k);
              return;
            case 'envelope':
              a.op('LDA', 'zp', T2); this.sid('STA', 0xd405, k); a.op('LDA', 'zp', T2 + 1); this.sid('STA', 0xd406, k);
              return;
          }
        }, true);
        return;
      }
      case 'play': {
        if (!s.notes.length) return this.soundStmt({ ...s, k: 'stopMusic' });
        const label = `m_${this.tunes.length}`;
        const bytes: number[] = [];
        for (const [n, len] of s.notes) { const f = n < 0 ? 0 : noteFreq(n); bytes.push(f & 0xff, f >> 8, len); }
        bytes.push(0, 0, 0);
        this.tunes.push({ label, bytes });
        this.names.set(label, 'tune');
        this.use('sndframe');
        a.op('PHP'); a.op('SEI');
        a.op('LDA', 'imm', { l: label, part: 'lo' }); a.op('STA', 'abs', { l: 'rt_mrd', off: 1 });
        a.op('LDA', 'imm', { l: label, part: 'hi' }); a.op('STA', 'abs', { l: 'rt_mrd', off: 2 });
        a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_mtim'); a.op('STA', 'abs', 'rt_mon');
        a.op('PLP');
        return;
      }
      case 'stopMusic':
        if (this.usesTune) this.tuneOff();
        if (!this.usesSound) return;
        a.op('PHP'); a.op('SEI'); a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_mon');
        a.op('LDA', 'abs', 'rt_vctl'); a.op('AND', 'imm', 0xfe); a.op('STA', 'abs', 0xd404); a.op('PLP');
        return;
      case 'waitMusic': { const l = a.fresh(); a.label(l); a.op('LDA', 'abs', 'rt_mon'); a.op('BNE', 'rel', l); return; }
      case 'sound': a.op('LDX', 'imm', EFFECT_NAMES.indexOf(s.effect)); a.op('JSR', 'abs', this.use('effect')); return;
      case 'filter': {
        switch (s.prop) {
          case 'cutoff':
            this.ev(s.e); a.op('STA', 'zp', T2); a.op('STX', 'zp', T2 + 1);
            a.op('AND', 'imm', 7); a.op('STA', 'abs', 0xd415); this.sid2Too(0xd415);
            for (let i = 0; i < 3; i++) { a.op('LSR', 'zp', T2 + 1); a.op('ROR', 'zp', T2); }
            a.op('LDA', 'zp', T2); a.op('STA', 'abs', 0xd416); this.sid2Too(0xd416);
            return;
          case 'resonance':
            this.ev(s.e); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('STA', 'zp', T2);
            a.op('LDA', 'abs', 'rt_fres'); a.op('AND', 'imm', 0x0f); a.op('ORA', 'zp', T2); a.op('STA', 'abs', 'rt_fres'); a.op('STA', 'abs', 0xd417);
            if (this.a.sid2) { a.op('LDA', 'abs', 'rt_fres2'); a.op('AND', 'imm', 0x0f); a.op('ORA', 'zp', T2); a.op('STA', 'abs', 'rt_fres2'); this.sid2Too(0xd417); }
            return;
          case 'type':
            this.ev(s.e); a.op('AND', 'imm', 7); a.op('STA', 'abs', 'rt_fmode'); a.op('JSR', 'abs', this.use('sndvol'));
            return;
          case 'voice': {
            this.ev(s.e); a.op('STX', 'zp', T2); a.op('ORA', 'zp', T2); a.op('STA', 'zp', T2);
            this.withVoice(s.v!, (k) => {
              const route = (two: boolean) => {
                const shadow = two ? 'rt_fres2' : 'rt_fres';
                const off = a.fresh(), done = a.fresh();
                a.op('LDA', 'zp', T2); a.op('BEQ', 'rel', off);
                if (k === null) a.op('LDA', 'abx', this.use('vbit'));
                else a.op('LDA', 'imm', 1 << (k % 3));
                a.op('ORA', 'abs', shadow); a.op('JMP', 'abs', done);
                a.label(off);
                if (k === null) { a.op('LDA', 'abx', this.use('vbit')); a.op('EOR', 'imm', 255); }
                else a.op('LDA', 'imm', 255 ^ (1 << (k % 3)));
                a.op('AND', 'abs', shadow);
                a.label(done); a.op('STA', 'abs', shadow); a.op('STA', 'abs', two ? this.a.sid2 + 0x17 : 0xd417);
              };
              if (k !== null) { route(k >= 3); return; }
              const second = a.fresh(), done = a.fresh();
              a.op('CPX', 'imm', 3); a.op('BCS', 'rel', second);
              route(false); a.op('JMP', 'abs', done);
              a.label(second); route(true); a.label(done);
            }, true);
            return;
          }
        }
        return;
      }
    }
  }

  private inputExpr(e: Expr): void {
    const a = this.a;
    const t = (n: string) => 'rt_' + n;
    switch (e.k) {
      case 'key': a.op('JSR', 'abs', GETIN); a.op('LDX', 'imm', 0); return;
      case 'joy': {
        const mask = { up: 1, down: 2, left: 4, right: 8, fire: 16 }[e.dir];
        const p = foldConst(e.port);
        if (p !== undefined && p !== 1 && p !== 2) this.err('Joystick ports are 1 and 2', e.port);
        if (p !== undefined) a.op('LDA', 'abs', p === 1 ? 0xdc01 : 0xdc00);
        else { this.ev(e.port); a.op('AND', 'imm', 1); a.op('TAY'); a.op('LDA', 'aby', 0xdc00); }
        a.op('AND', 'imm', mask);
        this.boolZ(true);
        return;
      }
      case 'hits': {
        this.ev(e.a); a.op('PHA'); this.ev(e.b); a.op('STA', 'abs', 'rt_hb'); a.op('PLA'); a.op('STA', 'abs', 'rt_ha');
        a.op('JSR', 'abs', this.use('shits'));
        return;
      }
      case 'bghit': case 'sprite': {
        const k = this.spriteNo(e.n);
        const prop = e.k === 'bghit' ? 'bghit' : e.prop;
        if (prop === 'hit' || prop === 'bghit' || prop === 'edge') {
          if (k !== null) a.op('LDY', 'imm', k); else { this.ev(e.n); a.op('TAY'); }
          a.op('JSR', 'abs', this.use(prop === 'hit' ? 'shit' : prop === 'bghit' ? 'sbghit' : 'sedgehit'));
          return;
        }
        // reads: Y = sprite when it isn't fixed
        const ld = (op: string, base: string | number) => {
          if (k !== null) a.op(op, 'abs', typeof base === 'number' ? base + k : { l: base, off: k }); else a.op(op, 'aby', base);
        };
        if (k === null) { this.ev(e.n); a.op('TAY'); }
        switch (prop) {
          case 'x': case 'y': {
            const [lo, hi] = prop === 'x' ? ['sxl', 'sxh'] : ['syl', 'syh'];
            a.op('PHP'); a.op('SEI'); ld('LDA', t(hi)); a.op('TAX'); ld('LDA', t(lo)); a.op('PLP');
            return;
          }
          case 'colour': ld('LDA', 0xd027); a.op('AND', 'imm', 15); a.op('LDX', 'imm', 0); return;
          case 'shape': ld('LDA', t('acur')); a.op('LDX', 'imm', 0); return;
          case 'moving': ld('LDA', t('smode')); this.boolZ(false); return;
        }
        return;
      }
    }
  }

  private routine(info: RInfo): void {
    const a = this.a;
    this.cur = info;
    a.label(info.label);
    if (!info.r.lib) this.lineMap.push({ line: info.r.line, addr: a.pc });
    // locals start at 0 on every call (not the ones to keep)
    const saveDepth = this.tdepth;
    this.tdepth = 0;
    for (const n of info.locals) {
      if (info.kept.has(n)) continue;
      if (n.endsWith('$')) { a.op('LDA', 'imm', 0); a.op('STA', 'abs', this.tslot(`tl_${info.r.name}_${n.slice(0, -1)}`, `${info.r.name}.${n}`)); continue; }
      const l = this.slot(`l_${info.r.name}_${n}`, `${info.r.name}.${n}`); a.op('LDA', 'imm', 0); a.op('STA', 'abs', l); a.op('STA', 'abs', { l, off: 1 });
    }
    this.block(info.r.body);
    this.endOf(info.r);
    if (info.r.isFunction && info.r.name.endsWith('$')) { a.op('LDA', 'imm', 0); a.op('STA', 'abs', this.textResult(info)); }
    else if (info.r.isFunction) { a.op('LDA', 'imm', 0); a.op('TAX'); }
    a.op('RTS');
    this.tdepth = saveDepth;
    this.cur = null;
  }
}

// ------------------------------------------------------------ tree walking

function children(s: Stmt): Stmt[][] {
  switch (s.k) {
    case 'if': return [s.then, ...s.elifs.map((e) => e.body), ...(s.else ? [s.else] : [])];
    case 'for': case 'repeatN': case 'repeatUntil': case 'while': case 'forever': case 'group': case 'once': return [s.body];
    case 'select': return [...s.cases.map((c) => c.body), ...(s.else ? [s.else] : [])];
  }
  return [];
}

export function walk(body: Stmt[], fn: (s: Stmt) => void): void {
  for (const s of body) { fn(s); for (const b of children(s)) walk(b, fn); }
}

/** one field of a whole structure */
const fieldOf = (t: Target, f: string): Target => ({ line: t.line, col: t.col, name: `${t.name}.${f}`, ...(t.idx ? { idx: t.idx } : {}) });

function exprsOf(s: Stmt): Expr[] {
  switch (s.k) {
    case 'assign': return [s.e, ...(s.target.idx ?? [])];
    case 'print': return [...(s.at ?? []), ...s.items.flatMap((i) => ('e' in i ? [i.e] : []))];
    case 'reg': return [s.e, ...(s.idx ? [s.idx] : [])];
    case 'if': return [s.cond, ...s.elifs.map((e) => e.cond)];
    case 'for': return [s.from, s.to, ...(s.step ? [s.step] : [])];
    case 'repeatN': return [s.count];
    case 'repeatUntil': case 'while': return [s.cond];
    case 'select': return [s.e, ...s.cases.flatMap((c) => c.values)];
    case 'return': return s.e ? [s.e] : [];
    case 'call': return s.args;
    case 'poke': case 'pokew': return [s.addr, s.e];
    case 'read': return s.targets.flatMap((t) => t.idx ?? []);
    case 'swap': return [...(s.a.idx ?? []), ...(s.b.idx ?? [])];
    case 'copyStruct': return [...(s.a.idx ?? []), ...(s.swap ? [s.a, s.b] : [s.b]).flatMap((t) => s.fields.map((f) => fieldOf(t, f))).map((t): Expr => (t.idx ? { line: t.line, col: t.col, k: 'call', name: t.name, args: t.idx } : { line: t.line, col: t.col, k: 'var', name: t.name }))];
    case 'increase': return [...(s.target.idx ?? []), ...(s.by ? [s.by] : [])];
    case 'shuffle': case 'sort': return [s.from, s.to].filter((x): x is Expr => !!x);
    case 'printCentre': return [s.row, ...s.items.flatMap((i) => ('e' in i ? [i.e] : []))];
    case 'drawText': return [s.x, s.y, ...s.items.flatMap((i) => ('e' in i ? [i.e] : [])), ...(s.size ? [s.size] : [])];
    case 'waitFrames': return s.n ? [s.n] : [];
    case 'waitSeconds': case 'seed': return [s.k === 'seed' ? s.e : s.n];
    case 'spriteOnOff': case 'stopSprite': case 'waitSprite': return [s.n];
    case 'spriteSet': return [s.e, ...(s.n ? [s.n] : [])];
    case 'move': return [s.n, s.x, s.y, ...(s.speed ? [s.speed] : [])];
    case 'waitFire': return [s.port];
    case 'animate': return [s.n, ...(s.first ? [s.first] : []), ...(s.last ? [s.last] : []), ...(s.speed ? [s.speed] : [])];
    case 'volume': return [s.e];
    case 'voiceGate': return [s.v];
    case 'voiceSet': return [s.v, ...s.e];
    case 'filter': return [s.e, ...(s.v ? [s.v] : [])];
    case 'cmd': return s.args;
    case 'input': return s.target.idx ?? [];
    case 'onRaster': return [s.at];
    case 'disk': return [...(s.name ? [s.name] : []), ...s.args];
    case 'reu': return s.args;
    case 'playSample': return [s.ch, s.vol, s.pan, s.rate].filter((x): x is Expr => !!x);
    case 'stopSample': return s.e ? [s.e] : [];
    case 'ultimate': return [...(s.first ?? []).flat(), ...s.items];
    case 'debugPrint': return s.items.flatMap((i) => ('e' in i ? [i.e] : []));
    case 'watch': return s.targets.flatMap((t) => t.idx ?? []);
  }
  return [];
}

function walkExpr(e: Expr, fn: (e: Expr) => void): void {
  fn(e);
  if (e.k === 'un') walkExpr(e.e, fn);
  else if (e.k === 'bin') { walkExpr(e.l, fn); walkExpr(e.r, fn); }
  else if (e.k === 'call') e.args.forEach((x) => walkExpr(x, fn));
  else if (e.k === 'reg' && e.idx) walkExpr(e.idx, fn);
  else if (e.k === 'sprite' || e.k === 'bghit') walkExpr(e.n, fn);
  else if (e.k === 'hits') { walkExpr(e.a, fn); walkExpr(e.b, fn); }
  else if (e.k === 'joy') walkExpr(e.port, fn);
}

export function walkExprs(s: Stmt, fn: (e: Expr) => void): void { for (const e of exprsOf(s)) walkExpr(e, fn); }

/** Is this expression text (rather than a number)? Text names end in $. */
export function isText(e: Expr): boolean {
  switch (e.k) {
    case 'str': return true;
    case 'var': return e.name.endsWith('$');
    case 'call': return e.name.endsWith('$') || (e.name === 'choose' && e.args.length > 0 && isText(e.args[0])) || (e.name === '$either' && isText(e.args[1]));
    case 'bin': return e.op === '+' && (isText(e.l) || isText(e.r));
  }
  return false;
}

/** a$ < b$ becomes $cmp(a$, b$) < 0 (which works with the number compares) */
function textCompare(e: Expr & { k: 'bin' }): Expr & { k: 'bin' } {
  if (!isText(e.l) || !isText(e.r)) throw new UBError('Text can only be compared with text. str$(n) turns a number into text', e.line, e.col);
  return { line: e.line, col: e.col, k: 'bin', op: e.op, l: { line: e.line, col: e.col, k: 'call', name: '$cmp', args: [e.l, e.r] }, r: { line: e.line, col: e.col, k: 'num', v: 0 } };
}

/** Does the program use random numbers? Then they start from a mixed seed. */
function usesRandom(p: Program): boolean {
  let yes = false;
  const look = (body: Stmt[]) => walk(body, (s) => {
    if (s.k === 'seed' || s.k === 'randomize' || s.k === 'shuffle') yes = true;
    walkExprs(s, (e) => { if (e.k === 'seed' || (e.k === 'call' && ['rnd', 'random', 'chance', 'choose'].includes(e.name))) yes = true; });
  });
  look(p.main);
  p.routines.forEach((r) => look(r.body));
  return yes;
}

/** Source text -> PETSCII for printing (letters show as capitals in the normal character set). */
export function petscii(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c >= 0x61 && c <= 0x7a) out.push(c - 0x20);
    else if (c >= 0x20 && c <= 0x5d) out.push(c);
    else if (ch === '£') out.push(0x5c);
    else out.push(0x3f);
  }
  return out;
}
