// EMUL8R BASIC: a small 6502 emitter with labels, used by the code
// generator and the runtime library. Variables live in "bss" (reserved after
// the code, not stored in the .prg, cleared when the program starts).

import { opcodeFor, type Mode } from '../disasm';

/** A number, or a label (plus offset), optionally just its low or high byte. */
export type Operand = number | string | { l: string; off?: number; part?: 'lo' | 'hi' };

const ONE_BYTE: ReadonlySet<Mode> = new Set<Mode>(['imm', 'zp', 'zpx', 'zpy', 'izx', 'izy', 'rel']);

/** What was emitted, in order, so the program can be written out as source (see source.ts). */
export type SrcItem =
  | { k: 'label'; name: string }
  | { k: 'op'; name: string; mode: Mode; arg?: Operand }
  | { k: 'bytes'; b: number[] }
  | { k: 'word'; arg: Operand }
  | { k: 'half'; arg: { l: string; off?: number; part?: 'lo' | 'hi' } }
  | { k: 'section'; title: string };

interface Fixup { at: number; ref: { l: string; off: number; part?: 'lo' | 'hi' }; kind: 'byte' | 'word' | 'rel' }

export class Asm {
  readonly out: number[] = [];
  readonly labels = new Map<string, number>();
  private fixups: Fixup[] = [];
  private bssList: { name: string; size: number }[] = [];
  private bssNames = new Set<string>();
  private n = 0;

  /** sees every instruction as it's emitted (the compiler uses it to learn what a raster procedure touches) */
  tap?: (name: string, mode: Mode, arg?: Operand) => void;
  /** set to a list to record everything emitted, in order (for writing the program out as source) */
  rec?: SrcItem[];
  /** the zero-cleared variables after the code, in order (for the source writer) */
  get bssItems(): readonly { name: string; size: number }[] { return this.bssList; }

  /** where the text screen is: the runtime's screen rows, colour RAM offset and sprite pointers follow it */
  screen = 0x0400;

  /** Second chip address for SID register writes and sound runtime tables (0 = one SID). */
  sid2 = 0;

  /** the most characters a text holds (text size) */
  textMax = 80;

  /** don't stop at a branch that's too far: the caller checks them (with a better message) */
  lenient = false;

  constructor(readonly org: number) {}

  get pc(): number { return this.org + this.out.length; }

  /** A unique local label name. */
  fresh(prefix = 'L'): string { return `.${prefix}${this.n++}`; }

  label(name: string): void {
    if (this.labels.has(name)) throw new Error(`internal: label ${name} defined twice`);
    this.labels.set(name, this.pc);
    this.rec?.push({ k: 'label', name });
  }

  /** Reserve zero-cleared RAM after the program (once per name). */
  bss(name: string, size: number): void {
    if (this.bssNames.has(name)) return;
    this.bssNames.add(name);
    this.bssList.push({ name, size });
  }

  op(name: string, mode: Mode = 'imp', arg?: Operand): void {
    const code = opcodeFor(name, mode);
    if (code === undefined) throw new Error(`internal: no ${name} ${mode}`);
    this.tap?.(name, mode, arg);
    this.rec?.push({ k: 'op', name, mode, arg });
    this.out.push(code);
    if (mode === 'imp' || mode === 'acc') return;
    if (arg === undefined) throw new Error(`internal: ${name} ${mode} needs an operand`);
    const ref = typeof arg === 'string' ? { l: arg, off: 0 } : typeof arg === 'number' ? null : { l: arg.l, off: arg.off ?? 0, part: arg.part };
    const at = this.out.length;
    if (mode === 'rel') {
      if (!ref) throw new Error('internal: branch to a number');
      this.out.push(0);
      this.fixups.push({ at, ref, kind: 'rel' });
    } else if (ONE_BYTE.has(mode)) {
      if (ref) { this.out.push(0); this.fixups.push({ at, ref, kind: 'byte' }); }
      else this.out.push((arg as number) & 0xff);
    } else {
      if (ref) { this.out.push(0, 0); this.fixups.push({ at, ref, kind: 'word' }); }
      else this.out.push((arg as number) & 0xff, ((arg as number) >> 8) & 0xff);
    }
  }

  /** Start a part of the program with a title (only for the source writer; emits nothing). */
  section(title: string): void { this.rec?.push({ k: 'section', title }); }

  bytes(...b: number[]): void { this.rec?.push({ k: 'bytes', b: b.map((v) => v & 0xff) }); for (const v of b) this.out.push(v & 0xff); }

  /** One byte: a number, or half of an address. */
  byte(arg: Operand): void {
    if (typeof arg === 'number') {
      const last = this.rec?.[this.rec.length - 1];
      if (last?.k === 'bytes' && last.b.length < 256) last.b.push(arg & 0xff); else this.rec?.push({ k: 'bytes', b: [arg & 0xff] });
      this.out.push(arg & 0xff);
      return;
    }
    const ref = typeof arg === 'string' ? { l: arg } : arg;
    this.rec?.push({ k: 'half', arg: ref });
    this.fixups.push({ at: this.out.length, ref: { l: ref.l, off: ref.off ?? 0, part: ref.part }, kind: 'byte' });
    this.out.push(0);
  }

  word(arg: Operand): void {
    this.rec?.push({ k: 'word', arg });
    if (typeof arg === 'number') { this.out.push(arg & 0xff, (arg >> 8) & 0xff); return; }
    const ref = typeof arg === 'string' ? { l: arg, off: 0 } : { l: arg.l, off: arg.off ?? 0, part: arg.part };
    this.fixups.push({ at: this.out.length, ref, kind: 'word' });
    this.out.push(0, 0);
  }

  /** Place the bss after the code, resolve every label; returns the end of the bss. */
  link(): number {
    let addr = this.pc;
    this.labels.set('__bss', addr);
    for (const b of this.bssList) {
      if (this.labels.has(b.name)) throw new Error(`internal: ${b.name} is both code and a variable`);
      this.labels.set(b.name, addr); addr += b.size;
    }
    this.labels.set('__bssEnd', addr);
    for (const f of this.fixups) {
      const base = this.labels.get(f.ref.l);
      if (base === undefined) throw new Error(`internal: unknown label ${f.ref.l}`);
      let v = base + f.ref.off;
      if (f.ref.part === 'lo') v &= 0xff;
      else if (f.ref.part === 'hi') v = (v >> 8) & 0xff;
      if (f.kind === 'rel') {
        const off = v - (this.org + f.at + 1);
        if (!this.lenient && (off < -128 || off > 127)) throw new Error(`internal: branch to ${f.ref.l} too far`);
        this.out[f.at] = off & 0xff;
      } else if (f.kind === 'byte') {
        if (!f.ref.part && v > 0xff) throw new Error(`internal: ${f.ref.l} is not in zero page`);
        this.out[f.at] = v & 0xff;
      } else {
        this.out[f.at] = v & 0xff;
        this.out[f.at + 1] = (v >> 8) & 0xff;
      }
    }
    return addr;
  }
}
