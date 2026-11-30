// Cross-references (which instructions use an address) and memory snapshot
// differences. Pure functions, no DOM.

import { OPS, disassemble } from './disasm';
import { type Notes, regionAt } from './notes';

type Peek = (addr: number) => number;

export type RefKind = 'read' | 'write' | 'modify' | 'call' | 'jump' | 'branch' | 'pointer';

export interface XRef {
  from: number;
  text: string;
  kind: RefKind;
  /** the operand is the address itself (not an indexed base below it or a pointer) */
  exact: boolean;
  /** for indexed modes: address - base */
  offset: number;
  /** the CPU has run this instruction (needs a code map) */
  executed: boolean;
}

const WRITES = new Set(['STA', 'STX', 'STY', 'SAX', 'SHA', 'SHX', 'SHY', 'TAS']);
const MODIFIES = new Set(['INC', 'DEC', 'ASL', 'LSR', 'ROL', 'ROR', 'SLO', 'RLA', 'SRE', 'RRA', 'DCP', 'ISC']);

function kindOf(name: string, mode: string): RefKind {
  if (mode === 'rel') return 'branch';
  if (name === 'JSR') return 'call';
  if (name === 'JMP') return mode === 'ind' ? 'pointer' : 'jump';
  if (mode === 'izx' || mode === 'izy') return 'pointer';
  if (WRITES.has(name)) return 'write';
  if (MODIFIES.has(name)) return 'modify';
  return 'read';
}

/**
 * Every instruction start whose operand uses `addr`: directly, as the base of an
 * indexed access up to 255 bytes below it (15 on zero page), or as a pointer (JMP (ptr), (zp),Y).
 * All 64K offsets are decoded, so bytes that only look like code can match too;
 * `executed` (a code map) tells real code apart, and marked data regions are skipped.
 * Sorted: executed first, then exact before indexed, then by address.
 */
export function findReferences(peek: Peek, addr: number, executed?: Uint8Array | null, notes?: Notes, limit = 2000): XRef[] {
  const out: XRef[] = [];
  addr &= 0xffff;
  for (let a = 0; a < 0x10000; a++) {
    const op = OPS[peek(a)];
    if (op.mode === 'imp' || op.mode === 'acc' || op.mode === 'imm') continue;
    // illegal opcodes are nearly always data read as code, unless the CPU really ran them
    if (op.illegal && !executed?.[a]) continue;
    const b1 = peek((a + 1) & 0xffff);
    const w = b1 | (peek((a + 2) & 0xffff) << 8);
    let exact = false, offset = 0, hit = false;
    switch (op.mode) {
      case 'zp': hit = exact = b1 === addr; break;
      case 'abs': hit = exact = w === addr; break;
      case 'rel': hit = exact = ((a + 2 + ((b1 ^ 0x80) - 0x80)) & 0xffff) === addr; break;
      case 'abx': case 'aby': offset = addr - w; hit = offset >= 0 && offset <= 0xff; exact = offset === 0; break;
      // zero-page tables are short: a base more than 15 bytes below would match almost everything
      case 'zpx': case 'zpy': offset = addr - b1; hit = addr < 0x100 && offset >= 0 && offset <= 15; exact = offset === 0; break;
      case 'ind': hit = w === addr || ((w + 1) & 0xffff) === addr; exact = w === addr; break;
      case 'izx': case 'izy': hit = b1 === addr || ((b1 + 1) & 0xff) === addr && addr < 0x100; exact = b1 === addr; break;
    }
    if (!hit || (notes && regionAt(notes, a))) continue;
    out.push({ from: a, text: disassemble(peek, a).text, kind: kindOf(op.name, op.mode), exact, offset, executed: !!executed?.[a] });
  }
  out.sort((x, y) => (+y.executed - +x.executed) || (+y.exact - +x.exact) || (x.offset - y.offset) || (x.from - y.from));
  return out.slice(0, limit);
}

export interface DiffRun { start: number; end: number }

/** runs of addresses where `a` and `b` differ; runs closer than `join` unchanged bytes are merged */
export function diffRuns(a: ArrayLike<number>, b: ArrayLike<number>, join = 0, skip?: (addr: number) => boolean): DiffRun[] {
  const runs: DiffRun[] = [];
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i] || skip?.(i)) continue;
    const last = runs[runs.length - 1];
    if (last && i - last.end - 1 <= join) last.end = i;
    else runs.push({ start: i, end: i });
  }
  return runs;
}
