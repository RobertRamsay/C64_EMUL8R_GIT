// Data lines for marked regions, and export of a memory range as assembler
// source that rebuilds the same bytes (Kick Assembler or 64tass), plus label
// files for VICE and Kick Assembler. Pure functions, no DOM.

import { OPS, disassemble, hex2, hex4 } from './disasm';
import { type Notes, type Region, lineNote, regionAt } from './notes';
import { petsciiChar } from './monitor';

type Peek = (addr: number) => number;

/** bytes one listing line shows for a data region */
const PER_LINE: Record<Region['kind'], number> = { bytes: 8, words: 8, text: 16, sprite: 3, code: 1 };

export interface DataLine { addr: number; bytes: number[]; len: number; text: string }

/** One listing line of a data region starting at `addr`, stopping at the region's end and at `limit`. */
export function dataLine(peek: Peek, addr: number, region: Region, limit = 0xffff): DataLine {
  const end = Math.min(region.end, limit);
  let len = Math.max(1, Math.min(PER_LINE[region.kind], end - addr + 1));
  if (region.kind === 'words' && len > 1) len &= ~1;
  const bytes = Array.from({ length: len }, (_, i) => peek((addr + i) & 0xffff));
  let text: string;
  if (region.kind === 'words' && len > 1) {
    const words: string[] = [];
    for (let i = 0; i < len; i += 2) words.push('$' + hex4(bytes[i] | (bytes[i + 1] << 8)));
    text = '.word ' + words.join(',');
  } else if (region.kind === 'sprite') {
    text = '.byte ' + bytes.map((b) => '%' + b.toString(2).padStart(8, '0')).join(',');
  } else {
    text = '.byte ' + bytes.map((b) => '$' + hex2(b)).join(',');
    if (region.kind === 'text') text += `  "${bytes.map(petsciiChar).join('')}"`;
  }
  return { addr, bytes, len, text };
}

export type SourceFormat = 'kickass' | '64tass';

const MNEMONICS = new Set(OPS.map((o) => o.name.toLowerCase()));

/** a label name both assemblers accept, unique within `used` */
function safeName(name: string, used: Set<string>): string {
  // no leading "_": 64tass reads those as local labels
  let n = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  if (!/^[A-Za-z]/.test(n)) n = 'l' + n;
  if (MNEMONICS.has(n.toLowerCase()) || /^[axy]$/i.test(n)) n += '_';
  let out = n, i = 2;
  while (used.has(out.toLowerCase())) out = `${n}_${i++}`;
  used.add(out.toLowerCase());
  return out;
}

interface Item { addr: number; len: number; code: boolean; region?: Region }

/**
 * Assembler source for start..end (inclusive, no wrap past $FFFF). Code becomes
 * instructions with labels on every address the range refers to (auto-named L_xxxx
 * unless a label exists; mid-instruction targets, as self-modifying code uses, are
 * written label+n), marked regions become .byte/.word lines, notes become comments.
 * Anything an assembler could build differently (illegal opcodes, absolute
 * addressing of a zero-page address, an instruction cut off by the range end) is
 * written as .byte so the output always assembles to the same bytes.
 */
export function exportSource(peek: Peek, labels: ReadonlyMap<number, string>, notes: Notes | undefined,
    start: number, end: number, format: SourceFormat): string {
  if (end < start) throw new Error('The end address must not be below the start');
  const items: Item[] = [];
  for (let a = start; a <= end;) {
    const region = regionAt(notes, a);
    if (region) {
      const d = dataLine(peek, a, region, end);
      items.push({ addr: a, len: d.len, code: false, region });
      a += d.len;
    } else {
      const op = OPS[peek(a)];
      const len = disassemble(peek, a).len;
      // an instruction running past the end, or into a data region, is kept as bytes
      let fits = a + len - 1 <= end;
      for (let i = 1; fits && i < len; i++) if (regionAt(notes, a + i)) fits = false;
      if (!fits) { items.push({ addr: a, len: 1, code: false }); a += 1; continue; }
      items.push({ addr: a, len, code: !op.illegal });
      a += len;
    }
  }
  // every address in the range -> the item (instruction or data line) holding it
  const owner: Item[] = new Array(end - start + 1);
  for (const it of items) for (let i = 0; i < it.len; i++) owner[it.addr - start + i] = it;
  const startOf = (t: number): Item | undefined => (t < start || t > end ? undefined : owner[t - start]);

  // label names: existing labels first, then L_xxxx for in-range targets
  const used = new Set<string>();
  const names = new Map<number, string>();
  const nameFor = (a: number) => {
    let n = names.get(a);
    if (!n) { n = safeName(labels.get(a) ?? notes?.labels.get(a) ?? `L_${hex4(a)}`, used); names.set(a, n); }
    return n;
  };
  for (const it of items) if (labels.has(it.addr) || notes?.labels.has(it.addr)) nameFor(it.addr);
  const external = new Map<number, string>();
  const operandAddr = (it: Item): number | undefined => {
    const op = OPS[peek(it.addr)];
    if (op.mode === 'rel') return disassemble(peek, it.addr).target;
    if (['zp', 'zpx', 'zpy', 'izx', 'izy'].includes(op.mode)) return peek(it.addr + 1);
    if (['abs', 'abx', 'aby', 'ind'].includes(op.mode)) return peek(it.addr + 1) | (peek(it.addr + 2) << 8);
    return undefined;
  };
  const isZpMode = (mode: string) => ['zp', 'zpx', 'zpy', 'izx', 'izy'].includes(mode);
  const wantsBytes = (it: Item) => {
    const op = OPS[peek(it.addr)];
    // absolute addressing of $00xx would be shortened to zero page by the assembler
    return ['abs', 'abx', 'aby'].includes(op.mode) && (peek(it.addr + 2) === 0);
  };
  for (const it of items) {
    if (!it.code || wantsBytes(it)) continue;
    const t = operandAddr(it);
    if (t === undefined) continue;
    const inside = startOf(t);
    if (inside) {
      // a zero-page operand must stay < $100, which an in-range label can't guarantee before it is defined
      if (isZpMode(OPS[peek(it.addr)].mode) && inside.addr !== t) continue;
      nameFor(inside.addr);
    } else if (labels.has(t) || notes?.labels.has(t)) {
      if (!external.has(t)) external.set(t, safeName(labels.get(t) ?? notes!.labels.get(t)!, used));
    }
  }
  const ref = (t: number, wide: boolean): string => {
    const inside = startOf(t);
    if (inside && names.has(inside.addr)) return t === inside.addr ? names.get(inside.addr)! : `${names.get(inside.addr)}+${t - inside.addr}`;
    if (external.has(t)) return external.get(t)!;
    return '$' + (wide ? hex4(t) : hex2(t));
  };

  const kick = format === 'kickass';
  const cmt = kick ? '//' : ';';
  const out: string[] = [];
  out.push(`${cmt} ${hex4(start)}-${hex4(end)} exported by C64EMUL8R for ${kick ? 'Kick Assembler' : '64tass'}`);
  if (!kick) out.push('        .cpu "6502"');
  out.push('');
  for (const [a, n] of [...external].sort((x, y) => x[0] - y[0])) out.push(kick ? `.label ${n} = $${a < 0x100 ? hex2(a) : hex4(a)}` : `${n} = $${a < 0x100 ? hex2(a) : hex4(a)}`);
  if (external.size) out.push('');
  out.push(`* = $${hex4(start)}`);
  const pad = '        ';
  const withNote = (line: string, note?: string) => (note ? `${line.padEnd(Math.max(40, line.length + 2))}${cmt} ${note}` : line);
  for (const it of items) {
    if (names.has(it.addr)) out.push(kick ? `${names.get(it.addr)}:` : names.get(it.addr)!);
    if (!it.code || wantsBytes(it)) {
      const d = it.region ? dataLine(peek, it.addr, it.region, end) : dataLine(peek, it.addr, { start: it.addr, end: it.addr + it.len - 1, kind: 'bytes' });
      const what = it.region ? undefined : disassemble(peek, it.addr);
      const note = notes ? lineNote(notes, it.addr) : undefined;
      const extra = what ? `${what.text}${OPS[peek(it.addr)].illegal ? ' (illegal opcode)' : ''}` : undefined;
      out.push(withNote(pad + d.text.replace(/\s+".*"$/, ''), [extra, note, it.region?.kind === 'text' ? d.text.match(/"(.*)"$/)?.[0] : undefined].filter(Boolean).join(' · ') || undefined));
      continue;
    }
    const op = OPS[peek(it.addr)];
    const b1 = peek(it.addr + 1), w = b1 | (peek(it.addr + 2) << 8);
    const t = operandAddr(it);
    let operand = '';
    switch (op.mode) {
      case 'imm': operand = '#$' + hex2(b1); break;
      case 'zp': operand = ref(b1, false); break;
      case 'zpx': operand = ref(b1, false) + ',x'; break;
      case 'zpy': operand = ref(b1, false) + ',y'; break;
      case 'izx': operand = `(${ref(b1, false)},x)`; break;
      case 'izy': operand = `(${ref(b1, false)}),y`; break;
      case 'abs': operand = ref(w, true); break;
      case 'abx': operand = ref(w, true) + ',x'; break;
      case 'aby': operand = ref(w, true) + ',y'; break;
      case 'ind': operand = `(${ref(w, true)})`; break;
      case 'rel': operand = ref(t!, true); break;
    }
    const line = pad + op.name.toLowerCase() + (operand ? ' ' + operand : '');
    out.push(withNote(line, notes ? lineNote(notes, it.addr, t) : undefined));
  }
  return out.join('\n') + '\n';
}

/** labels as VICE monitor commands ("al C:0340 .lives") */
export function viceLabels(labels: ReadonlyMap<number, string>): string {
  return [...labels].sort((a, b) => a[0] - b[0]).map(([a, l]) => `al C:${hex4(a).toLowerCase()} .${l}`).join('\n') + '\n';
}

/** labels as Kick Assembler .sym (".label lives=$0340") */
export function kickLabels(labels: ReadonlyMap<number, string>): string {
  const used = new Set<string>();
  return [...labels].sort((a, b) => a[0] - b[0]).map(([a, l]) => `.label ${safeName(l, used)}=$${hex4(a).toLowerCase()}`).join('\n') + '\n';
}
