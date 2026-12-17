// Ultimate BASIC code generator: program tree -> 6510 machine code (.prg).
//
// Layout: BASIC line "10 SYS2061" at $0801, code from $080D, then the used
// runtime routines, then text. With "code at $C000" the code is built for that
// address and a small loader at $080D copies it there and jumps to it.
// Variables (2 bytes each) are placed after the code and cleared at start.
// Values are 16-bit signed, in A (low) / X (high). Functions keep their
// parameters and locals in fixed places, so a function can't call itself yet.

import { Asm, type Operand } from './asm';
import { emitRuntime, T0, T1, T2, T4, PTR, CHROUT, PLOT } from './runtime';
import { foldConst, parse, UBError, type Expr, type Pos, type Program, type Routine, type Stmt } from './parser';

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
  /** source line -> address of its first instruction, in program order */
  lineMap: { line: number; addr: number }[];
  /** readable names for addresses: variables, functions, runtime routines, text */
  labels: { addr: number; name: string }[];
  /** things that are allowed but probably mistakes */
  warnings: UBError[];
}

const ORG = 0x0801;
const START = 0x080d; // after "10 SYS2061"
const STUB = [0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00];
const hex4 = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');

/** Compile Ultimate BASIC source. Throws UBError (with line and column) for mistakes. */
export function compile(src: string): CompileResult {
  const prog = parse(src);
  const first = new Gen(prog, false).run();
  // reaching under the BASIC ROM: build again with BASIC switched off while running
  return first.end > 0xa000 && first.start < 0xc000 ? new Gen(prog, true).run() : first;
}

/** A value that needs no work to reach: a fixed number or a variable's address. */
type Simple = { imm: number } | { mem: Operand };

interface RInfo { r: Routine; label: string; params: string[]; locals: Set<string>; shared: Set<string>; calls: { name: string; at: Pos }[] }

const COMPARES = new Set(['=', '<>', '<', '>', '<=', '>=']);

class Gen {
  private a: Asm;
  private org: number;
  private used = new Set<string>();
  private lineMap: { line: number; addr: number }[] = [];
  private warnings: UBError[] = [];
  private routines = new Map<string, RInfo>();
  private arrays = new Map<string, { dims: number[]; label: string; at: Pos }>();
  private userLabels = new Map<string, Pos>();
  private cur: RInfo | null = null;
  private loops: { brk: string; cont: string }[] = [];
  private strings = new Map<string, string>();
  private hidden = 0;
  private globalsSet = new Set<string>();
  private globalsRead = new Map<string, Pos>();
  /** label -> readable name for the machine code view */
  private names = new Map<string, string>();

  constructor(private prog: Program, private basicOff: boolean) {
    const at = prog.codeAt;
    if (at) {
      const v = at.addr;
      if (v < 0x0900) this.err(`Code can't start at ${hex4(v)}: below $0900 are the C64's own work areas, the screen ($0400-$07FF) and the loader. Use $0900 or higher, or leave "code at" out to start right after the BASIC line`, at);
      if (v >= 0xd000 && v < 0xe000) this.err(`Code can't go at ${hex4(v)}: $D000-$DFFF is where the VIC-II, SID and CIA chips are. Try $C000 (4 KB of free memory) or anywhere from $0900 to $9FFF`, at);
      if (v >= 0xe000) this.err(`Code can't go at ${hex4(v)}: that's under the KERNAL ROM, which programs need for printing and the keyboard. Try $C000 or $0900-$9FFF`, at);
    }
    this.org = at ? at.addr : START;
    this.a = new Asm(at ? at.addr : ORG);
  }

  run(): CompileResult {
    this.prepass();
    const a = this.a;
    if (!this.prog.codeAt) {
      // BASIC stub: 10 SYS2061
      a.bytes(...STUB);
      if (a.pc !== START) throw new Error('internal: stub size');
    }
    this.startup();
    this.block(this.prog.main);
    a.op('JMP', 'abs', '__end');
    for (const info of this.routines.values()) this.routine(info);
    a.label('__end');
    a.op('LDX', 'abs', '__sp'); a.op('TXS'); a.op('RTS');
    emitRuntime(a, this.used);
    for (const [text, label] of this.strings) { a.label(label); a.bytes(...petscii(text), 0); }
    const codeEnd = a.pc;
    const end = a.link();
    const at: Pos = this.prog.codeAt ?? { line: 1, col: 1 };
    if (end > 0xd000) {
      this.err(`The program is too big: with its variables it reaches ${hex4(end)}, past $CFFF where the I/O chips start. ` +
        (this.prog.codeAt ? 'Put it lower with "code at", or make it smaller' : 'Make it smaller'), at);
    }
    if (this.basicOff) {
      this.warnings.push(new UBError(`The program reaches ${hex4(Math.max(this.org, 0xa000))}-${hex4(Math.min(end, 0xc000) - 1)}, under the BASIC ROM: BASIC is switched off while it runs and back on when it ends`, at.line, at.col));
    }
    for (const [name, pos] of this.globalsRead) {
      if (!this.globalsSet.has(name)) this.warnings.push(new UBError(`"${name}" is used but never set, so it's always 0. Is it misspelt?`, pos.line, pos.col));
    }
    const image = Uint8Array.from(this.prog.codeAt ? a.out : a.out.slice(START - ORG));
    let file: number[];
    let loaderEnd = 0;
    if (!this.prog.codeAt) file = a.out;
    else {
      const m = this.loader(image.length);
      loaderEnd = m.pc;
      m.bytes(...image);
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
    return { prg, start: this.org, codeEnd, end, image, loaderEnd, basicOff: this.basicOff, lineMap: this.lineMap, labels, warnings: this.warnings };
  }

  /** "code at": BASIC line + a loader that copies the code (placed after it) to its address and starts it. */
  private loader(len: number): Asm {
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
    m.label('payload');
    return m;
  }

  private err(msg: string, at: Pos): never { throw new UBError(msg, at.line, at.col); }

  // ------------------------------------------------------------ before code
  private prepass(): void {
    for (const r of this.prog.routines) {
      if (this.routines.has(r.name)) this.err(`There are two functions or procedures called "${r.name}"`, r);
      const params = r.params.map((p) => p.name);
      if (new Set(params).size !== params.length) this.err(`"${r.name}" has two parameters with the same name`, r);
      const info: RInfo = { r, label: 'r_' + r.name, params, locals: new Set(), shared: new Set(), calls: [] };
      this.names.set(info.label, r.name);
      this.routines.set(r.name, info);
    }
    const scan = (body: Stmt[], info: RInfo | null) => walk(body, (s) => {
      if (s.k === 'dim') {
        if (this.arrays.has(s.name)) this.err(`The array "${s.name}" is made twice`, s);
        if (this.routines.has(s.name)) this.err(`"${s.name}" is already a function or procedure`, s);
        const size = s.dims.reduce((n, d) => n * (d + 1), 1);
        this.arrays.set(s.name, { dims: s.dims, label: 'a_' + s.name, at: s });
        this.names.set('a_' + s.name, s.name + '()');
        this.a.bss('a_' + s.name, size * 2);
      } else if (s.k === 'label') {
        if (this.userLabels.has(s.name)) this.err(`There are two labels called "${s.name}"`, s);
        this.userLabels.set(s.name, s);
        this.names.set('u_' + s.name, 'label ' + s.name);
      } else if (info && s.k === 'shared') s.names.forEach((n) => info.shared.add(n));
      else if (info && (s.k === 'assign' && !s.target.idx || s.k === 'for')) {
        const n = s.k === 'assign' ? s.target.name : s.v.name;
        if (!info.params.includes(n)) info.locals.add(n);
      }
      if (info) {
        if (s.k === 'call' && this.routines.has(s.name)) info.calls.push({ name: s.name, at: s });
        walkExprs(s, (e) => { if (e.k === 'call' && this.routines.has(e.name)) info.calls.push({ name: e.name, at: e }); });
      }
    });
    scan(this.prog.main, null);
    for (const info of this.routines.values()) {
      scan(info.r.body, info);
      info.shared.forEach((n) => info.locals.delete(n));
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
    if (usesRandom(this.prog)) { this.used.add('randomize'); a.op('JSR', 'abs', 'rt_randomize'); }
  }

  // ------------------------------------------------------------ names
  /** The address label of a plain variable. */
  private varLabel(name: string, at: Pos, writing: boolean): string {
    if (name.startsWith('#')) return name.slice(1);
    if (this.routines.has(name)) this.err(`"${name}" is a ${this.routines.get(name)!.r.isFunction ? 'function' : 'procedure'}, not a variable`, at);
    if (this.arrays.has(name)) this.err(`"${name}" is an array: use ${name}(number)`, at);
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
    if (name && !this.names.has(label)) this.names.set(label, name);
    return label;
  }
  private hiddenVar(): string { return this.slot(`t_${this.hidden++}`, '(work space)'); }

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
      case 'str': this.err('Text can only be printed for now (text variables come later)', e);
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
    if (e.l.k === 'str' || e.r.k === 'str') this.err('Text can only be printed for now (text variables come later)', e);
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
    for (const x of args) if (x.k === 'str') this.err('Text can only be printed for now (text variables come later)', x);
    switch (e.name) {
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
      case 'rnd': this.ev(args[0]); this.jsr('rnd'); return;
      case 'random': // a + rnd(b - a + 1)
        this.ev(bin('+', rnd(bin('+', bin('-', args[1], args[0]), num(1))), args[0]));
        return;
      case 'chance': this.ev(bin('<', rnd(num(100)), args[0])); return;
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
    const arr = this.arrays.get(e.name);
    if (arr) { this.elementAddr(e.name, args, e); a.op('LDY', 'imm', 1); a.op('LDA', 'izy', PTR); a.op('TAX'); a.op('DEY'); a.op('LDA', 'izy', PTR); return; }
    const r = this.routines.get(e.name);
    if (!r) this.err(`There's no function or array called "${e.name}"`, e);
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
    const c = foldConst(flat);
    if (c !== undefined) {
      a.op('LDA', 'imm', { l: arr.label, off: c * 2, part: 'lo' }); a.op('STA', 'zp', PTR);
      a.op('LDA', 'imm', { l: arr.label, off: c * 2, part: 'hi' }); a.op('STA', 'zp', PTR + 1);
      return;
    }
    this.ev(flat);
    a.op('STA', 'zp', PTR); a.op('TXA'); a.op('STA', 'zp', PTR + 1);
    a.op('ASL', 'zp', PTR); a.op('ROL', 'zp', PTR + 1);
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
    for (const x of args) if (x.k === 'str') this.err(`Text can't be passed to a ${kind} yet (text variables come later)`, x);
    const values = params.map((p, i) => args[i] ?? p.def!);
    const slots = params.map((p) => this.slot(`p_${r.r.name}_${p.name}`, `${r.r.name}.${p.name}`));
    if (values.length === 1) { this.ev(values[0]); this.store(slots[0]); }
    else if (values.length > 1) {
      // work all values out first: one may call this same routine
      for (const v of values) { this.ev(v); a.op('PHA'); a.op('TXA'); a.op('PHA'); }
      for (let i = slots.length - 1; i >= 0; i--) {
        a.op('PLA'); a.op('STA', 'abs', { l: slots[i], off: 1 }); a.op('PLA'); a.op('STA', 'abs', slots[i]);
      }
    }
    a.op('JSR', 'abs', r.label);
  }

  // ------------------------------------------------------------ statements
  private block(body: Stmt[]): void { for (const s of body) this.stmt(s); }

  private checkBg(i: number, at: Pos): void {
    if (i < 0 || i > 3) this.err('Background colours are background(0) to background(3)', at);
  }

  private stmt(s: Stmt): void {
    const a = this.a;
    this.lineMap.push({ line: s.line, addr: a.pc });
    switch (s.k) {
      case 'assign': {
        if (s.target.idx) {
          if (!this.arrays.has(s.target.name)) this.err(`There's no array called "${s.target.name}". Make one first with dim ${s.target.name}(size)`, s.target);
          this.ev(s.e); a.op('PHA'); a.op('TXA'); a.op('PHA');
          this.elementAddr(s.target.name, s.target.idx, s.target);
          a.op('LDY', 'imm', 1); a.op('PLA'); a.op('STA', 'izy', PTR); a.op('DEY'); a.op('PLA'); a.op('STA', 'izy', PTR);
          return;
        }
        const v = this.varLabel(s.target.name, s.target, true);
        this.ev(s.e); this.store(v);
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
        const t = this.hiddenVar();
        const done = a.fresh();
        this.ev(s.e); this.store(t);
        const hid: Expr = { line: s.line, col: s.col, k: 'var', name: '#' + t };
        for (const c of s.cases) {
          const body = a.fresh(), next = a.fresh();
          for (const v of c.values) this.jumpIfTrue({ line: v.line, col: v.col, k: 'bin', op: '=', l: hid, r: v }, body);
          a.op('JMP', 'abs', next);
          a.label(body);
          this.block(c.body);
          a.op('JMP', 'abs', done);
          a.label(next);
        }
        if (s.else) this.block(s.else);
        a.label(done);
        return;
      }
      case 'label': a.label('u_' + s.name); return;
      case 'goto': case 'gosub':
        if (!this.userLabels.has(s.name)) this.err(`There's no label called "${s.name}". Make one with: label ${s.name}`, s);
        a.op(s.k === 'goto' ? 'JMP' : 'JSR', 'abs', 'u_' + s.name);
        return;
      case 'return': {
        if (this.cur) {
          if (this.cur.r.isFunction) { if (s.e) this.ev(s.e); else { a.op('LDA', 'imm', 0); a.op('TAX'); } }
          else if (s.e) this.err('A procedure can\'t return a value; make it a function', s);
        }
        a.op('RTS');
        return;
      }
      case 'call': {
        const r = this.routines.get(s.name);
        if (!r) {
          if (this.arrays.has(s.name)) this.err(`"${s.name}" is an array: to set a value write ${s.name}(number) = value`, s);
          this.err(s.args.length ? `Unknown command "${s.name}"` : `Unknown command "${s.name}". To set a variable write ${s.name} = value`, s);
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
      case 'waitFrames':
        if (s.n) { this.ev(s.n); this.jsr('wfn'); } else this.jsr('wf');
        return;
      case 'waitSeconds': this.ev(s.n); this.jsr('wsec'); return;
      case 'waitKey': this.jsr('wkey'); return;
      case 'seed': this.ev(s.e); this.jsr('seedset'); return;
      case 'randomize': this.jsr('randomize'); return;
      case 'dim': case 'shared': return;
    }
  }

  /** the code after a block's body (loop counting, jumping back) belongs to its closing line */
  private endOf(s: Pos): void { if (s.endLine) this.lineMap.push({ line: s.endLine, addr: this.a.pc }); }

  private routine(info: RInfo): void {
    const a = this.a;
    this.cur = info;
    a.label(info.label);
    this.lineMap.push({ line: info.r.line, addr: a.pc });
    // locals start at 0 on every call
    for (const n of info.locals) { const l = this.slot(`l_${info.r.name}_${n}`, `${info.r.name}.${n}`); a.op('LDA', 'imm', 0); a.op('STA', 'abs', l); a.op('STA', 'abs', { l, off: 1 }); }
    this.block(info.r.body);
    this.endOf(info.r);
    if (info.r.isFunction) { a.op('LDA', 'imm', 0); a.op('TAX'); }
    a.op('RTS');
    this.cur = null;
  }
}

// ------------------------------------------------------------ tree walking

function children(s: Stmt): Stmt[][] {
  switch (s.k) {
    case 'if': return [s.then, ...s.elifs.map((e) => e.body), ...(s.else ? [s.else] : [])];
    case 'for': case 'repeatN': case 'repeatUntil': case 'while': case 'forever': return [s.body];
    case 'select': return [...s.cases.map((c) => c.body), ...(s.else ? [s.else] : [])];
  }
  return [];
}

function walk(body: Stmt[], fn: (s: Stmt) => void): void {
  for (const s of body) { fn(s); for (const b of children(s)) walk(b, fn); }
}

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
    case 'poke': return [s.addr, s.e];
    case 'waitFrames': return s.n ? [s.n] : [];
    case 'waitSeconds': case 'seed': return [s.k === 'seed' ? s.e : s.n];
  }
  return [];
}

function walkExpr(e: Expr, fn: (e: Expr) => void): void {
  fn(e);
  if (e.k === 'un') walkExpr(e.e, fn);
  else if (e.k === 'bin') { walkExpr(e.l, fn); walkExpr(e.r, fn); }
  else if (e.k === 'call') e.args.forEach((x) => walkExpr(x, fn));
  else if (e.k === 'reg' && e.idx) walkExpr(e.idx, fn);
}

function walkExprs(s: Stmt, fn: (e: Expr) => void): void { for (const e of exprsOf(s)) walkExpr(e, fn); }

/** Does the program use random numbers? Then they start from a mixed seed. */
function usesRandom(p: Program): boolean {
  let yes = false;
  const look = (body: Stmt[]) => walk(body, (s) => {
    if (s.k === 'seed' || s.k === 'randomize') yes = true;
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
