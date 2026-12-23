// EMUL8R BASIC: write a compiled program out as 6502 assembly source, with the
// compiler's own names for routines, variables and text, so it can be opened
// and changed in an assembler-based tool (the C64 Dev Machine export).
//
// Every byte comes from the compiler's recording (Asm.rec), and the tests check
// the output by assembling it again (assembleSource) and comparing bytes.

import type { Mode } from '../disasm';
import { opcodeFor } from '../disasm';
import type { Operand } from './asm';
import type { ProgramSource } from './codegen';

export interface SourceOptions {
  /** for the C64 Dev Machine: names its assembler would misread are renamed, comments kept plain */
  devMachine?: boolean;
  /** leave out everything before this address (the BASIC line the Dev Machine writes itself) */
  from?: number;
}

/** One part of the program (main program, a procedure, the runtime...), at its address. */
export interface SourceBlock { title: string; org: number; text: string }

export interface SourceOut {
  /** the whole program as one assembly text, with "* =" (for checking, and for other assemblers) */
  text: string;
  /** the variables' addresses, as NAME = $addr lines */
  equates: string;
  /** the program in parts, each starting where the one before ends */
  blocks: SourceBlock[];
  /** label (as written) -> address */
  names: Map<string, number>;
}

const MNEMONICS = new Set(['ADC', 'AND', 'ASL', 'BCC', 'BCS', 'BEQ', 'BIT', 'BMI', 'BNE', 'BPL', 'BRK', 'BVC', 'BVS', 'CLC', 'CLD', 'CLI', 'CLV', 'CMP',
  'CPX', 'CPY', 'DEC', 'DEX', 'DEY', 'EOR', 'INC', 'INX', 'INY', 'JMP', 'JSR', 'LDA', 'LDX', 'LDY', 'LSR', 'NOP', 'ORA', 'PHA', 'PHP', 'PLA', 'PLP',
  'ROL', 'ROR', 'RTI', 'RTS', 'SBC', 'SEC', 'SED', 'SEI', 'STA', 'STX', 'STY', 'TAX', 'TAY', 'TSX', 'TXA', 'TXS', 'TYA', 'A', 'X', 'Y']);
/** names the C64 Dev Machine has already (its hardware names), compared without regard to case */
const DM_RESERVED = new Set(['C64U', 'CIA1', 'CIA2', 'KERNAL', 'OS', 'SID', 'VIC']);

const h2 = (v: number) => '$' + (v & 0xff).toString(16).toUpperCase().padStart(2, '0');
const h4 = (v: number) => '$' + (v & 0xffff).toString(16).toUpperCase().padStart(4, '0');

/** Assembler names for the compiler's labels: letters, digits and _, unique without regard to case, never a mnemonic. */
function nameMap(labels: Iterable<string>, dm: boolean): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const l of labels) {
    let n = l.replace(/^\./, 'L_').replace(/\$/g, '_S').replace(/[^A-Za-z0-9_]/g, '_');
    if (!/^[A-Za-z_]/.test(n)) n = 'L_' + n;
    if (MNEMONICS.has(n.toUpperCase())) n = 'L_' + n;
    if (dm) {
      // the Dev Machine patches IRQ set-ups by labels with "_irq" in them, treats zp_ names as zero page,
      // and has hardware names of its own
      n = n.replace(/irq/gi, 'int');
      if (/^(hw_|zp_)/i.test(n) || DM_RESERVED.has(n.toUpperCase())) n = 'L_' + n;
    }
    let u = n, k = 2;
    while (taken.has(u.toUpperCase())) u = `${n}_${k++}`;
    taken.add(u.toUpperCase());
    out.set(l, u);
  }
  return out;
}

const ABS_MODES: ReadonlySet<Mode> = new Set<Mode>(['abs', 'abx', 'aby', 'ind']);

/**
 * The recorded program as source text. Instructions whose bytes an assembler could
 * choose differently (an absolute address below $0100, which it would shorten to
 * zero page) are written as .byte with the instruction in a comment.
 */
export function toSource(src: ProgramSource, title: string, opt: SourceOptions = {}): SourceOut {
  const dm = !!opt.devMachine;
  const names = nameMap([...src.labels.keys()], dm);
  const nm = (l: string) => { const n = names.get(l); if (!n) throw new Error(`internal: unknown label ${l}`); return n; };
  // comments: plain text (the Dev Machine reads { } and ! even in comments)
  const plain = (t: string) => (dm ? t.replace(/[{}!@]/g, '') : t);
  const valueOf = (arg: Operand): number => {
    if (typeof arg === 'number') return arg;
    const r = typeof arg === 'string' ? { l: arg, off: 0 } : { l: arg.l, off: arg.off ?? 0, part: arg.part };
    let v = (src.labels.get(r.l) ?? 0) + r.off;
    if ('part' in r && r.part === 'lo') v &= 0xff; else if ('part' in r && r.part === 'hi') v = (v >> 8) & 0xff;
    return v;
  };
  const expr = (arg: Operand, wide: boolean): string => {
    if (typeof arg === 'number') return wide ? h4(arg) : h2(arg);
    const r = typeof arg === 'string' ? { l: arg, off: 0 } : { l: arg.l, off: arg.off ?? 0, part: arg.part };
    const base = nm(r.l) + (r.off > 0 ? `+${r.off}` : r.off < 0 ? `${r.off}` : '');
    if (r.part === 'lo') return `<(${base})`;
    if (r.part === 'hi') return `>(${base})`;
    return base;
  };
  const note = (l: string) => { const n = src.names.get(l); return n ? plain(n) : undefined; };

  // the variables live after the code (cleared when the program starts): their addresses
  const eq: string[] = [];
  if (src.bss.length) {
    eq.push('; variables: after the code, cleared when the program starts');
    for (const b of src.bss) eq.push(`${nm(b.name)} = ${h4(src.labels.get(b.name)!)}${note(b.name) ? `  ; ${note(b.name)}` : ''}`);
  }
  for (const x of ['__bss', '__bssEnd']) if (src.labels.has(x)) eq.push(`${nm(x)} = ${h4(src.labels.get(x)!)}`);

  const blocks: SourceBlock[] = [];
  let cur: SourceBlock | null = null;
  let pending = 'start';
  const from = opt.from ?? src.org;
  let pc = src.org;
  const emit = (line: string) => {
    if (!cur) { cur = { title: pending, org: pc, text: '' }; blocks.push(cur); }
    cur.text += line + '\n';
  };
  const data = (b: number[]) => {
    let i = 0;
    if (pc < from) { const skip = Math.min(b.length, from - pc); i = skip; pc += skip; }
    for (; i < b.length; i += 16) { const part = b.slice(i, i + 16); emit('    .byte ' + part.map(h2).join(',')); pc += part.length; }
  };
  for (const it of src.items) {
    if (it.k === 'section') { pending = it.title; cur = null; continue; }
    if (it.k === 'label') {
      if (pc < from) continue;
      const n = note(it.name);
      emit(`${nm(it.name)}:${n ? `  ; ${n}` : ''}`);
      continue;
    }
    if (it.k === 'bytes') { data(it.b); continue; }
    if (it.k === 'word') {
      if (typeof it.arg === 'number') { data([it.arg & 0xff, (it.arg >> 8) & 0xff]); continue; }
      if (pc < from) throw new Error('internal: a word across the start');
      emit(`    .byte <(${expr(it.arg, true)}),>(${expr(it.arg, true)})`); pc += 2;
      continue;
    }
    if (it.k === 'half') {
      if (pc < from) throw new Error('internal: half an address before the start');
      emit(`    .byte ${expr(it.arg, true)}`); pc++;
      continue;
    }
    const code = opcodeFor(it.name, it.mode)!;
    const len = it.mode === 'imp' || it.mode === 'acc' ? 1 : ABS_MODES.has(it.mode) ? 3 : 2;
    if (pc < from) throw new Error('internal: an instruction before the start');
    const v = it.arg === undefined ? 0 : valueOf(it.arg);
    const ins = (() => {
      if (it.arg === undefined) return it.mode === 'acc' ? `${it.name} A` : it.name;
      const e = expr(it.arg, ABS_MODES.has(it.mode));
      switch (it.mode) {
        case 'imm': return `${it.name} #${e}`;
        case 'zp': case 'abs': case 'rel': return `${it.name} ${e}`;
        case 'zpx': case 'abx': return `${it.name} ${e},X`;
        case 'zpy': case 'aby': return `${it.name} ${e},Y`;
        case 'izx': return `${it.name} (${e},X)`;
        case 'izy': return `${it.name} (${e}),Y`;
        case 'ind': return `${it.name} (${e})`;
        default: throw new Error(`internal: mode ${it.mode}`);
      }
    })();
    if (ABS_MODES.has(it.mode) && it.mode !== 'ind' && v < 0x100) {
      // an assembler would make this zero page (2 bytes): keep the 3-byte form the compiler chose
      emit(`    .byte ${h2(code)},${h2(v)},$00  ; ${ins}`);
    } else emit(`    ${ins}`);
    pc += len;
  }
  const head = [`; ${plain(title)}`, '; made by EMUL8R BASIC in C64EMUL8R: the compiled program, as assembly source', ''];
  const text = [...head, ...eq, '', `* = ${h4(from)}`, '', ...blocks.map((b) => `; ---- ${plain(b.title)}\n${b.text}`)].join('\n');
  const out = new Map<string, number>();
  for (const [l, a] of src.labels) out.set(nm(l), a);
  return { text, equates: eq.join('\n'), blocks, names: out };
}

// ------------------------------------------------------------- checking: assemble the text again
const MODES_BY_SHAPE: [RegExp, Mode, Mode?][] = [
  [/^#(.+)$/, 'imm'],
  [/^\((.+),X\)$/i, 'izx'],
  [/^\((.+)\),Y$/i, 'izy'],
  [/^\((.+)\)$/, 'ind'],
  [/^(.+),X$/i, 'zpx', 'abx'],
  [/^(.+),Y$/i, 'zpy', 'aby'],
  [/^(.+)$/, 'zp', 'abs'],
];
const BRANCHES = new Set(['BCC', 'BCS', 'BEQ', 'BMI', 'BNE', 'BPL', 'BVC', 'BVS']);

/** Evaluate what toSource writes: $hex, decimal, names, + and -, <( ) and >( ). */
function evalExpr(e: string, sym: ReadonlyMap<string, number>): number | undefined {
  e = e.trim();
  const lo = /^<\((.*)\)$/.exec(e), hi = /^>\((.*)\)$/.exec(e);
  if (lo) { const v = evalExpr(lo[1], sym); return v === undefined ? undefined : v & 0xff; }
  if (hi) { const v = evalExpr(hi[1], sym); return v === undefined ? undefined : (v >> 8) & 0xff; }
  const m = /^([A-Za-z_][A-Za-z0-9_]*|\$[0-9A-Fa-f]+|\d+)([+-]\d+)?$/.exec(e);
  if (!m) throw new Error(`can't read "${e}"`);
  const t = m[1];
  const base = t.startsWith('$') ? parseInt(t.slice(1), 16) : /^\d/.test(t) ? Number(t) : sym.get(t.toUpperCase());
  if (base === undefined) return undefined;
  return base + (m[2] ? Number(m[2]) : 0);
}

/** A small two-pass assembler for exactly what toSource writes. Returns the bytes from the first "* =". */
export function assembleSource(text: string): { org: number; bytes: number[] } {
  const sym = new Map<string, number>();
  let org = -1;
  const pass = (final: boolean): number[] => {
    const out: number[] = [];
    const evaluate = (expr: string) => {
      const v = evalExpr(expr, sym);
      if (final && v === undefined) throw new Error('Undefined expression: ' + expr);
      return v;
    };
    let pc = 0;
    for (const raw of text.split('\n')) {
      const line = raw.replace(/;.*$/, '').trim();
      if (!line) continue;
      let m = /^\*\s*=\s*(.+)$/.exec(line);
      if (m) { pc = evaluate(m[1])!; if (org < 0) org = pc; continue; }
      m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(line);
      if (m) { const v = evaluate(m[2]); if (v !== undefined) sym.set(m[1].toUpperCase(), v); continue; }
      m = /^([A-Za-z_][A-Za-z0-9_]*):$/.exec(line);
      if (m) { if (!final) sym.set(m[1].toUpperCase(), pc); continue; }
      m = /^\.byte\s+(.+)$/i.exec(line);
      if (m) {
        for (const p of m[1].split(/,(?![^(]*\))/)) { const v = evaluate(p); out.push((v ?? 0) & 0xff); pc++; }
        continue;
      }
      m = /^([A-Z]{3})(?:\s+(.+))?$/i.exec(line);
      if (!m) throw new Error(`can't read line "${raw}"`);
      const name = m[1].toUpperCase(), opnd = m[2]?.trim();
      if (!opnd || opnd.toUpperCase() === 'A') {
        const code = opcodeFor(name, opnd ? 'acc' : 'imp') ?? opcodeFor(name, 'acc');
        if (code === undefined) throw new Error(`no ${name} without an operand`);
        out.push(code); pc++; continue;
      }
      if (BRANCHES.has(name)) {
        const t = evaluate(opnd);
        out.push(opcodeFor(name, 'rel')!, final && t !== undefined ? (t - (pc + 2)) & 0xff : 0); pc += 2; continue;
      }
      let done = false;
      for (const [re, zpMode, absMode] of MODES_BY_SHAPE) {
        const mm = re.exec(opnd);
        if (!mm) continue;
        const v = evaluate(mm[1]);
        // like an assembler: zero page when the value is known and small and the instruction has it
        const small = v !== undefined && v < 0x100 && opcodeFor(name, zpMode) !== undefined;
        const mode = absMode && !small ? absMode : zpMode === 'zp' && !small && opcodeFor(name, 'abs') !== undefined ? 'abs' : zpMode;
        const code = opcodeFor(name, mode) ?? (absMode ? opcodeFor(name, absMode) : undefined);
        if (code === undefined) throw new Error(`no ${name} ${mode}`);
        const realMode = opcodeFor(name, mode) !== undefined ? mode : absMode!;
        const wide = ABS_MODES.has(realMode);
        out.push(code, (v ?? 0) & 0xff); if (wide) out.push(((v ?? 0) >> 8) & 0xff);
        pc += wide ? 3 : 2; done = true; break;
      }
      if (!done) throw new Error(`can't read "${raw}"`);
    }
    return out;
  };
  pass(false);
  org = -1;
  const bytes = pass(true);
  return { org, bytes };
}
