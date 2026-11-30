// Text machine-code monitor with VICE-compatible commands.

import type { C64 } from './c64';
import { assemble, disassemble, hex2, hex4, parseNumber } from './disasm';
import { type Notes, lineNote, regionAt } from './notes';
import { dataLine } from './source';

export interface MonitorHost {
  /** resume emulation */
  go(): void;
  /** request UI-level actions */
  loadFile(path: string): Promise<Uint8Array>;
  saveFile(path: string, data: Uint8Array): Promise<void>;
  loadLabels(path: string): Promise<number>;
  stepInto(): void;
  stepOver(): void;
  stepOut(): void;
  reset(hard: boolean): void;
  /** folder relative file names start from until "cd" sets one (the loaded program's folder) */
  defaultDir?(): string;
}

/** `name` joined onto `dir` unless it is already absolute (pure string work, no host path API) */
export function resolvePath(dir: string, name: string): string {
  if (!dir || /^(?:[a-z]:)?[\\/]/i.test(name)) return name;
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  const parts = dir.replace(/[\\/]+$/, '').split(/[\\/]/);
  for (const p of name.split(/[\\/]/)) {
    if (p === '..') { if (parts.length > 1) parts.pop(); } else if (p && p !== '.') parts.push(p);
  }
  return parts.join(sep) || name;
}

export const MONITOR_HELP = `Commands (addresses in hex, ranges as "start end" or "start"):
  r [reg=val ...]        show / set registers (A X Y SP PC P)
  m [range]              memory dump            i [range]   PETSCII dump
  d [range]              disassemble            a addr ins  assemble (enter empty line to stop)
  > addr bytes..         write bytes            f range val fill
  t range dest           transfer (copy)        c range dest compare
  h range bytes..        hunt for bytes
  g [addr]               go (continue)          x           exit monitor (continue)
  z / n / ret            step into / over / out
  break [load|store|exec] [range] [if cond]  add breakpoint   (bk = list)
  watch range            read+write watch       raster line  break on raster line
  del [id]               delete breakpoint(s)   enable/disable id
  bank [cpu|ram|rom|io|vic|drive]  memory bank
  load "file" 0 [addr]     load host PRG, optionally relocate
  save "file" 0 start end save host PRG (end inclusive)
  bload "file" 0 addr      load raw bytes
  bsave "file" 0 start end save raw bytes
  l "file" [addr]          load PRG, or raw when addr is given (legacy shorthand)
  s "file" start end       save PRG (legacy shorthand)
  cd "folder" / pwd       folder for relative file names (default: the loaded program's)
  ll "file"              load labels (VICE .lbl / KickAss .sym / .vs)
  al addr .label         add label              shl         show labels
  io                     I/O chip summary       sp          sprite summary
  reset [1]              soft / hard reset      cpuhistory [n]  last executed instructions
  ? / help               this help
Conditions: A X Y SP P PC RL(raster) CY(cycle) V(value) @addr  ops == != < > <= >=, join with &&`;

export function disassemblyRange(peek: (addr: number) => number, labels: ReadonlyMap<number, string>,
    start: number, end: number, limit = 0x10000, notes?: Notes): { lines: string[]; next: number } {
  const lines: string[] = [];
  const length = ((end - start) & 0xffff) + 1;
  let offset = 0;
  for (let i = 0; offset < length && i < limit; i++) {
    const addr = (start + offset) & 0xffff;
    const label = labels.get(addr);
    if (label) lines.push(`${label}:`);
    const region = notes && regionAt(notes, addr);
    if (region) {
      const dl = dataLine(peek, addr, region);
      const note = notes.at.get(addr);
      lines.push(`.C:${hex4(addr)}  ${''.padEnd(9)}  ${note ? `${dl.text.padEnd(20)} ; ${note}` : dl.text}`);
      offset += dl.len;
      continue;
    }
    const d = disassemble(peek, addr, (a) => labels.get(a));
    const note = notes && lineNote(notes, addr, d.target);
    const text = note ? `${d.text.padEnd(20)} ; ${note}` : d.text;
    lines.push(`.C:${hex4(addr)}  ${d.bytes.map(hex2).join(' ').padEnd(9)}  ${text}`);
    offset += d.len;
  }
  return { lines, next: (start + offset) & 0xffff };
}

export class Monitor {
  bank = 'cpu';
  /** working folder set by "cd" ('' = the host's default) */
  cwd = '';
  private dir(): string { return this.cwd || this.host.defaultDir?.() || ''; }
  private file(name: string): string { return resolvePath(this.dir(), name); }
  private lastAddr = 0;
  private asmAddr = -1;
  constructor(public c64: C64, public host: MonitorHost) {}

  get inAssemblyMode(): boolean { return this.asmAddr >= 0; }
  get prompt(): string { return this.asmAddr >= 0 ? `.${hex4(this.asmAddr)} ` : '(C:$' + hex4(this.c64.cpu.pc) + ') '; }

  private peek(a: number): number { return this.c64.peekBank(this.bank, a & 0xffff); }
  private poke(a: number, v: number): void { this.c64.pokeBank(this.bank, a & 0xffff, v); }

  importSegment(data: Uint8Array, raw: boolean, at?: number): string {
    if (this.bank === 'rom' || this.bank === 'vic') throw new Error('Select a writable bank before loading');
    if (raw && at === undefined) throw new Error('Raw files require a start address');
    if (!raw && data.length < 2) throw new Error('PRG is missing its two-byte load address');
    const body = raw ? data : data.subarray(2);
    if (!body.length || body.length > 0x10000) throw new Error('File must contain 1 to 65536 data bytes');
    const start = at ?? (data[0] | (data[1] << 8));
    body.forEach((value, i) => this.poke(start + i, value));
    return `Loaded ${body.length} bytes at $${hex4(start)}-$${hex4((start + body.length - 1) & 0xffff)} (${this.bank})`;
  }

  exportSegment(start: number, end: number, raw: boolean): Uint8Array {
    const size = ((end - start) & 0xffff) + 1;
    const header = raw ? 0 : 2;
    const data = new Uint8Array(size + header);
    if (!raw) { data[0] = start & 0xff; data[1] = start >> 8; }
    for (let i = 0; i < size; i++) data[header + i] = this.peek(start + i);
    return data;
  }

  private address(s: string): number {
    const addr = this.num(s);
    if (addr === undefined || !Number.isInteger(addr) || addr < 0 || addr > 0xffff) {
      throw new Error(`Invalid address: ${s || '(missing)'}`);
    }
    return addr;
  }

  private byte(s: string): number {
    const value = this.num(s);
    if (value === undefined || value < 0 || value > 0xff) throw new Error(`Invalid byte: ${s}`);
    return value;
  }

  private sym = (name: string): number | undefined => {
    const n = name.startsWith('.') ? name.slice(1) : name;
    for (const [a, l] of this.c64.labels) if (l === n || l === '.' + n) return a;
    const upper = n.toUpperCase();
    for (const [a, l] of this.c64.labels) if (l.replace(/^\./, '').toUpperCase() === upper) return a;
    const r = name.toUpperCase();
    const cpu = this.c64.cpu;
    if (r === 'PC') return cpu.pc;
    return undefined;
  };
  private num(s: string | undefined): number | undefined {
    if (s === undefined) return undefined;
    s = s.replace(/^C:/i, '');
    if (/^[$%+]/.test(s) && !/^(?:\$[0-9a-f]+|%[01]+|\+\d+)$/i.test(s)) return undefined;
    const n = parseNumber(s, this.sym);
    return n !== undefined && Number.isSafeInteger(n) ? n : undefined;
  }

  private range(args: string[], defLen: number): [number, number] {
    const s = args[0] === undefined ? this.lastAddr : this.address(args[0]);
    const e = args[1] === undefined ? s + defLen - 1 : this.address(args[1]);
    return [s & 0xffff, e & 0xffff];
  }

  regs(): string {
    const c = this.c64.cpu;
    const p = c.p;
    const flags = 'NV-BDIZC'.split('').map((f, i) => (p & (0x80 >> i) ? f : '.')).join('');
    return `  ADDR A  X  Y  SP 00 01 NV-BDIZC LIN CYC  STOPWATCH\n.;${hex4(c.pc)} ${hex2(c.a)} ${hex2(c.x)} ${hex2(c.y)} ${hex2(c.s)} ${hex2(this.c64.cpuPortDir)} ${hex2(this.c64.peek(1))} ${flags} ${hex4(this.c64.vic.beamLine).slice(1)} ${String(this.c64.vic.cycle).padStart(3, '0')} ${String(this.c64.cycles).padStart(10)}`;
  }

  disasmLines(start: number, end: number): string[] {
    const { lines, next } = disassemblyRange((a) => this.peek(a), this.c64.labels, start, end, 2000);
    this.lastAddr = next;
    return lines;
  }

  async exec(line: string): Promise<string> {
    if (this.asmAddr >= 0) {
      const t = line.trim();
      if (!t) { this.asmAddr = -1; return ''; }
      const r = assemble(t, this.asmAddr, this.sym);
      if (typeof r === 'string') return `ERROR: ${r}`;
      r.forEach((b, i) => this.poke(this.asmAddr + i, b));
      const out = `.C:${hex4(this.asmAddr)}  ${r.map(hex2).join(' ').padEnd(9)}  ${t.toUpperCase()}`;
      this.asmAddr = (this.asmAddr + r.length) & 0xffff;
      return out;
    }
    const tokens = tokenize(line);
    if (!tokens.length) return '';
    const cmd = tokens[0].toLowerCase();
    const args = tokens.slice(1);
    const c = this.c64;
    try {
      switch (cmd) {
        case '?': case 'help': return MONITOR_HELP;
        case 'r': case 'registers': {
          for (const a of args) {
            const m = a.match(/^(\w+)=(.+)$/);
            if (!m) continue;
            const v = this.num(m[2]) ?? 0;
            switch (m[1].toUpperCase()) {
              case 'A': c.cpu.a = v & 0xff; break;
              case 'X': c.cpu.x = v & 0xff; break;
              case 'Y': c.cpu.y = v & 0xff; break;
              case 'SP': c.cpu.s = v & 0xff; break;
              case 'PC': c.cpu.pc = v & 0xffff; break;
              case 'P': c.cpu.p = v & 0xff; break;
            }
          }
          return this.regs();
        }
        case 'm': case 'mem': {
          const [s, e] = this.range(args, 0x80);
          const out: string[] = [];
          for (let a = s; ; a = (a + 16) & 0xffff) {
            const bytes: number[] = [];
            for (let i = 0; i < 16; i++) bytes.push(this.peek(a + i));
            out.push(`>C:${hex4(a)}  ${bytes.map(hex2).join(' ')}  ${bytes.map(petsciiChar).join('')}`);
            if (((e - a) & 0xffff) < 16 || out.length > 4096) { this.lastAddr = (a + 16) & 0xffff; break; }
          }
          return out.join('\n');
        }
        case 'i': {
          const [s, e] = this.range(args, 0x200);
          const out: string[] = [];
          for (let a = s; ; a = (a + 64) & 0xffff) {
            let t = '';
            for (let i = 0; i < 64; i++) t += petsciiChar(this.peek(a + i));
            out.push(`>C:${hex4(a)}  ${t}`);
            if (((e - a) & 0xffff) < 64) { this.lastAddr = (a + 64) & 0xffff; break; }
          }
          return out.join('\n');
        }
        case 'd': case 'disass': case 'disassemble': {
          const s = args[0] === undefined ? this.lastAddr || c.cpu.pc : this.address(args[0]);
          const e = args[1] === undefined ? s + 0x30 : this.address(args[1]);
          return this.disasmLines(s & 0xffff, e & 0xffff).join('\n');
        }
        case 'a': case 'assemble': {
          const addr = this.num(args[0]);
          if (addr === undefined) return 'usage: a addr [instruction]';
          this.asmAddr = addr & 0xffff;
          if (args.length > 1) return this.exec(args.slice(1).join(' '));
          return '';
        }
        case '>': {
          const a = this.address(args[0] ?? '');
          const bytes = args.slice(1).map((b) => this.byte(b));
          bytes.forEach((b, i) => this.poke(a + i, b));
          return '';
        }
        case 'f': case 'fill': {
          const s = this.address(args[0] ?? ''), e = this.address(args[1] ?? '');
          const vals = args.slice(2).map((b) => this.byte(b));
          if (!vals.length) return 'usage: f start end byte..';
          for (let a = s, i = 0; ; a = (a + 1) & 0xffff, i++) { this.poke(a, vals[i % vals.length]); if (a === e) break; }
          return '';
        }
        case 't': case 'move': {
          const s = this.address(args[0] ?? ''), e = this.address(args[1] ?? ''), d = this.address(args[2] ?? '');
          const len = ((e - s) & 0xffff) + 1;
          const buf: number[] = [];
          for (let i = 0; i < len; i++) buf.push(this.peek(s + i));
          buf.forEach((b, i) => this.poke(d + i, b));
          return '';
        }
        case 'c': case 'compare': {
          const s = this.address(args[0] ?? ''), e = this.address(args[1] ?? ''), d = this.address(args[2] ?? '');
          const out: string[] = [];
          for (let i = 0; i <= ((e - s) & 0xffff); i++) if (this.peek(s + i) !== this.peek(d + i)) out.push(hex4((s + i) & 0xffff));
          return out.length ? out.join(' ') : 'no differences';
        }
        case 'h': case 'hunt': {
          const s = this.address(args[0] ?? ''), e = this.address(args[1] ?? '');
          const pat = args.slice(2).map((b) => (b.toLowerCase() === 'xx' || b === '??' ? -1 : this.byte(b)));
          if (!pat.length) return 'usage: h start end byte..';
          const out: string[] = [];
          for (let a = s; ; a = (a + 1) & 0xffff) {
            if (pat.every((p, i) => p < 0 || this.peek(a + i) === p)) out.push(hex4(a));
            if (a === e || out.length > 200) break;
          }
          return out.join(' ') || 'not found';
        }
        case 'g': case 'goto': {
          if (args[0]) c.cpu.pc = (this.num(args[0]) ?? c.cpu.pc) & 0xffff;
          this.host.go();
          return '';
        }
        case 'x': this.host.go(); return '';
        case 'z': case 'step': this.host.stepInto(); return '';
        case 'n': case 'next': this.host.stepOver(); return '';
        case 'ret': case 'return': this.host.stepOut(); return '';
        case 'break': case 'bk': case 'watch': case 'w': case 'raster': {
          if (cmd === 'raster') {
            const line = this.num(args[0]);
            if (line === undefined) return 'usage: raster line';
            const bp = c.addBreakpoint('raster', parseInt(args[0].replace('$', ''), args[0].startsWith('$') ? 16 : 10));
            return `BREAK: ${bp.id} raster line ${bp.start}`;
          }
          if (!args.length) return this.listBreakpoints();
          let kind: 'exec' | 'read' | 'write' | 'access' = cmd === 'watch' || cmd === 'w' ? 'access' : 'exec';
          let rest = args;
          const k = rest[0].toLowerCase();
          if (k === 'load' || k === 'read') { kind = 'read'; rest = rest.slice(1); }
          else if (k === 'store' || k === 'write') { kind = 'write'; rest = rest.slice(1); }
          else if (k === 'exec') { kind = 'exec'; rest = rest.slice(1); }
          let cond: string | undefined;
          const ifIdx = rest.findIndex((t) => t.toLowerCase() === 'if');
          if (ifIdx >= 0) { cond = rest.slice(ifIdx + 1).join(' '); rest = rest.slice(0, ifIdx); }
          const s = this.num(rest[0]);
          if (s === undefined) return 'bad address';
          const e = rest[1] !== undefined ? this.num(rest[1]) ?? s : s;
          const bp = c.addBreakpoint(kind, s, e, cond);
          return `BREAK: ${bp.id}  ${kind} ${hex4(bp.start)}${bp.end !== bp.start ? '-' + hex4(bp.end) : ''}${cond ? ' if ' + cond : ''}`;
        }
        case 'del': case 'delete': {
          if (!args.length) { c.breakpoints = []; c.rebuildBpFlags(); return 'all breakpoints deleted'; }
          for (const a of args) c.removeBreakpoint(parseInt(a, 10));
          return '';
        }
        case 'enable': case 'disable': {
          for (const a of args) { const b = c.breakpoints.find((x) => x.id === parseInt(a, 10)); if (b) b.enabled = cmd === 'enable'; }
          c.rebuildBpFlags();
          return '';
        }
        case 'bank': {
          if (args[0]) {
            const bank = args[0].toLowerCase();
            if (!['cpu', 'ram', 'rom', 'io', 'vic', 'drive'].includes(bank)) return 'ERROR: Unknown bank';
            this.bank = bank;
          }
          return `bank: ${this.bank}`;
        }
        case 'l': case 'load': case 'bload': {
          const [path, deviceOrAddress, address] = args;
          if (!path) return 'usage: load "file" 0 [addr] or bload "file" 0 addr';
          // VICE's `l "file" 0` is device 0 (host files), not raw bytes at $0000
          const legacy = cmd === 'l' && args.length < 3 && deviceOrAddress !== '0';
          if (!legacy && deviceOrAddress !== '0') return 'ERROR: Use device 0 for host files';
          if (args.length > 3) return 'ERROR: Unexpected load argument';
          const offset = legacy ? deviceOrAddress : address;
          const raw = cmd === 'bload' || (legacy && offset !== undefined);
          if (raw && !offset) return 'ERROR: Raw files require a start address';
          const start = offset === undefined ? undefined : this.address(offset);
          return this.importSegment(await this.host.loadFile(this.file(path)), raw, start);
        }
        case 's': case 'save': case 'bsave': {
          const legacy = cmd === 's' && args.length === 3;
          const path = args[0], start = args[legacy ? 1 : 2], end = args[legacy ? 2 : 3];
          if (!path || !start || !end || args.length > 4) return 'usage: save "file" 0 start end or bsave "file" 0 start end';
          if (!legacy && args[1] !== '0') return 'ERROR: Use device 0 for host files';
          const s = this.address(start), e = this.address(end);
          await this.host.saveFile(this.file(path), this.exportSegment(s, e, cmd === 'bsave'));
          return `Saved $${hex4(s)}-$${hex4(e)} to ${this.file(path)} (${this.bank})`;
        }
        case 'll': case 'load_labels': {
          if (!args[0]) return 'usage: ll "file"';
          const n = await this.host.loadLabels(this.file(args[0]));
          return `${n} labels loaded`;
        }
        case 'al': case 'add_label': {
          const a = this.num(args[0]);
          if (a === undefined || !args[1]) return 'usage: al addr .label';
          c.labels.set(a, args[1].replace(/^\./, ''));
          return '';
        }
        case 'shl': case 'show_labels': return [...c.labels].sort((a, b) => a[0] - b[0]).map(([a, l]) => `$${hex4(a)} .${l}`).join('\n') || 'no labels';
        case 'cd': {
          if (!args[0]) return 'usage: cd "folder"';
          this.cwd = resolvePath(this.dir(), args[0]);
          return this.cwd;
        }
        case 'pwd': return this.dir() || '(no folder yet: load a program or use cd)';
        case 'clear_labels': c.labels.clear(); return 'labels cleared';
        case 'io': return this.ioSummary();
        case 'sp': return this.spriteSummary();
        case 'reset': this.host.reset(args[0] === '1'); return 'reset';
        case 'cpuhistory': case 'chis': {
          const n = Math.min(this.num(args[0]) ?? 20, c.historyCount);
          if (!c.historyEnabled) return 'CPU history is off (enable it in the History panel)';
          return historyLines(c, n).join('\n');
        }
        case 'screen': {
          const base = c.vic.screenAddr();
          const out: string[] = [];
          for (let r = 0; r < 25; r++) {
            let t = '';
            for (let col = 0; col < 40; col++) t += screenCodeChar(c.vicRead((base + r * 40 + col) & 0x3fff));
            out.push(t);
          }
          return out.join('\n');
        }
        default: return `unknown command '${cmd}' (try help)`;
      }
    } catch (e) {
      return 'ERROR: ' + (e as Error).message;
    }
  }

  listBreakpoints(): string {
    const c = this.c64;
    if (!c.breakpoints.length) return 'no breakpoints';
    return c.breakpoints.map((b) =>
      `${String(b.id).padStart(3)}: ${b.enabled ? ' ' : 'd'} ${b.kind.padEnd(6)} ${b.kind === 'raster' ? 'line ' + b.start : '$' + hex4(b.start) + (b.end !== b.start ? '-$' + hex4(b.end) : '')}${b.condition ? ' if ' + b.condition : ''}  hits:${b.hits}`).join('\n');
  }

  ioSummary(): string {
    const c = this.c64;
    const v = c.vic;
    const lines = [
      `VIC: raster $${hex4(v.beamLine).slice(1)} cycle ${v.cycle}  D011=$${hex2(v.regs[0x11])} D016=$${hex2(v.regs[0x16])} D018=$${hex2(v.regs[0x18])} IRQ=$${hex2(v.irqFlags)}/$${hex2(v.regs[0x1a])}`,
      `     bank $${hex4((3 - (c.cia2.portAOut() & 3)) << 14)} screen +$${hex4(v.screenAddr())} chars +$${hex4(v.charAddr())} bitmap +$${hex4(v.bitmapAddr())}`,
      `CIA1: TA=$${hex4(c.cia1.counter[0])} (latch $${hex4(c.cia1.latch[0])}) TB=$${hex4(c.cia1.counter[1])} CRA=$${hex2(c.cia1.cra)} CRB=$${hex2(c.cia1.crb)} ICR=$${hex2(c.cia1.icrData)} mask=$${hex2(c.cia1.icrMask)}`,
      `CIA2: TA=$${hex4(c.cia2.counter[0])} (latch $${hex4(c.cia2.latch[0])}) TB=$${hex4(c.cia2.counter[1])} CRA=$${hex2(c.cia2.cra)} CRB=$${hex2(c.cia2.crb)} ICR=$${hex2(c.cia2.icrData)} mask=$${hex2(c.cia2.icrMask)}`,
      `SID: ${c.sid.model} vol ${c.sid.mode & 15} filter $${hex4(c.sid.fc)} res ${c.sid.res} routing $${hex2(c.sid.filt)}`,
    ];
    return lines.join('\n');
  }

  spriteSummary(): string {
    const v = this.c64.vic;
    const out = ['#  en   X    Y  ptr  col mc xe ye pri'];
    for (let i = 0; i < 8; i++) {
      const b = (r: number) => ((v.regs[r] >> i) & 1 ? 'x' : '.');
      out.push(`${i}  ${b(0x15)}   ${String(v.spX[i]).padStart(3)}  ${String(v.spY[i]).padStart(3)}  $${hex2(v.spritePointer(i))}  ${String(v.regs[0x27 + i] & 15).padStart(2)}  ${b(0x1c)}  ${b(0x1d)}  ${b(0x17)}  ${b(0x1b)}`);
    }
    return out.join('\n');
  }
}

export function historyLines(c: C64, n: number): string[] {
  const out: string[] = [];
  const h = c.history;
  for (let i = n; i >= 1; i--) {
    const idx = ((c.historyPos - i + c.historySize) % c.historySize) * 3;
    const pc = h[idx] >>> 8;
    const regs = h[idx + 1], misc = h[idx + 2];
    const d = disassemble((a) => c.peek(a), pc, (a) => c.labels.get(a));
    out.push(`.C:${hex4(pc)}  ${d.text.padEnd(14)} A:${hex2(regs >>> 24)} X:${hex2((regs >> 16) & 255)} Y:${hex2((regs >> 8) & 255)} SP:${hex2(regs & 255)} P:${hex2(misc >>> 24)}  ${String((misc >> 12) & 0xfff).padStart(3)}/${String(misc & 0xfff).padStart(2)}`);
  }
  return out;
}

function tokenize(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2]);
  return out;
}

export function petsciiChar(b: number): string {
  if (b >= 0x20 && b < 0x7f) {
    const c = String.fromCharCode(b);
    return /[a-z]/.test(c) ? c.toUpperCase() : /[A-Z]/.test(c) ? c.toLowerCase() : c;
  }
  if (b >= 0xc1 && b <= 0xda) return String.fromCharCode(b - 0x80);
  return '.';
}

export function screenCodeChar(sc: number): string {
  sc &= 0x7f;
  if (sc === 0) return '@';
  if (sc < 0x1b) return String.fromCharCode(sc + 0x40);
  if (sc >= 0x20 && sc < 0x40) return String.fromCharCode(sc);
  return '.';
}

// ------------------------------------------------------------ label files
/** Parse VICE (al C:1000 .label), KickAss .sym (.label name=$1000) and generic "name = $1000" files. */
export function parseLabels(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^al\s+(?:C:)?([0-9a-f]{1,4})\s+\.?(\S+)/i))) out.set(parseInt(m[1], 16), m[2]);
    else if ((m = line.match(/^\.label\s+([\w.]+)\s*=\s*\$([0-9a-f]{1,4})/i))) out.set(parseInt(m[2], 16), m[1]);
    else if ((m = line.match(/^([A-Za-z_][\w.]*)\s*=\s*\$([0-9a-f]{1,4})\b/i))) out.set(parseInt(m[2], 16), m[1]);
    else if ((m = line.match(/^\$?([0-9a-f]{4})\s+([A-Za-z_][\w.]*)$/i))) out.set(parseInt(m[1], 16), m[2]);
  }
  return out;
}
