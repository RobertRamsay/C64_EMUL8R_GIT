// The cartridge's side of an .mpe program: a TeensyROM+ with the Mean Hamster Power Engine host. It runs the
// program's ARM code (arm.ts), lends it files, a clock and memory, and passes packets and input between it
// and the C64 through the window at $DF00-$DFFF, which the C64 opens by choosing EasyFlash bank 58.
//
// Written from the published interface (VMABI.h, CONTROLS-AND-TRANSFERS.md in MHS-GAME-SUPPORT and vm/abi in
// TeensyROM, MIT licence). Services beyond the basic ones aren't here: a program that asks for them doesn't start.
//
// The ARM runs in turns. A turn is done at once, and the next one comes when the C64's clock has caught up
// with the time the real processor would have needed.

import { ArmCpu, ArmFault, DTCM, HOST_CODE, RAM2 } from './arm';
import { crc16, DATA_BASE, DATA_BYTES, MpePackage, RO_BYTES, SERVICES } from './package';

const PROVIDED = 1 | 2 | 4 | 8 | 16 | 0x80 | 0x200000;
/** instructions a microsecond: the processor runs at 600 MHz and often does two at a time, and often waits for memory */
const ARM_MIPS = 600;
/** the longest a turn should take before the program is asked to stop for a moment, in instructions */
const TURN = 1000 * ARM_MIPS;
/** between turns in which nothing happened, in C64 cycles */
const REST = 128;

/** a turn that takes this long is stuck, in instructions */
const STUCK = 100e6;

const HOST_AT = DTCM + 0x10000, ROOT_AT = HOST_AT + 0x100, CONTENT_AT = HOST_AT + 0x200, INPUT_AT = HOST_AT + 0x300, PACKET_AT = HOST_AT + 0x320, STACK = DTCM + 0x50000;
const ROOT = '/@cart', INFO = 108, NAME = 96;
const enum Status { OFF = 0, RUNNING = 2, QUIET = 0x12, FAILED = 0xe0 }

interface Open { path: string; dir: string[] | null; at: number; write: boolean }

/** The services a program needs and doesn't get, in words. */
export const missingServices = (p: MpePackage): string[] => Object.entries(SERVICES).filter(([b]) => p.engine.services & ~PROVIDED & +b).map(([, n]) => n);

export class MpeHost {
  readonly cpu = new ArmCpu();
  /** what the C64 reads at $DF00-$DFFF; the cartridge's own RAM until the window opens */
  private open = false;
  private staged = new Uint8Array(16);
  private status: number = Status.OFF;
  private module = { input: 0, pump: 0, packet: 0, ack: 0 };
  private seq = 0;
  /** a packet the C64 hasn't confirmed */
  private pending = false;
  private acked = false;
  private token = 0;
  private hasInput = false;
  /** the C64 cycle the next turn may start on */
  private next = 0;
  private turnEnd = 0;
  /** the time the turn under way started, in microseconds, and the instructions done then */
  private turnAt = 0;
  private turnCount = 0;
  private files: (Open | null)[] = new Array(24).fill(null);
  /** files the program has written */
  readonly written = new Map<string, Uint8Array>();
  /** why the program stopped, when it did */
  error = '';

  constructor(readonly pkg: MpePackage, private readonly ram: Uint8Array, private readonly now: () => number, private readonly mhz: () => number) {
    const miss = missingServices(pkg);
    if (miss.length) this.error = `It needs parts of the cartridge that aren't emulated: ${miss.join(', ')}`;
    const h = this.cpu.host;
    // in the order of the VmHost table
    h[0] = () => this.micros() | 0;
    h[1] = (c) => this.openFile(c.text(c.r[0]), 1, c.r[1]);
    h[2] = (c) => this.readFile(c.r[0], c.r[1] >>> 0, c.r[2], c.r[3] >>> 0);
    h[3] = (c) => this.nextFile(c.r[0], c.r[1]);
    h[4] = (c) => { this.closeFile(c.r[0]); };
    h[5] = (c) => this.openFile(c.text(c.r[0]), c.r[1], c.r[2]);
    h[6] = (c) => this.writeFile(c.r[0], c.r[1] >>> 0, c.r[2], c.r[3] >>> 0);
    h[7] = (c) => this.fileOp(c.r[0]);
    h[8] = (c) => (c.count > this.turnEnd ? 1 : 0);
    h[9] = (c) => { this.fail(c.r[0] & 255 || 0x16, c.r[1], `The program stopped itself (code ${c.r[0] & 255}, ${c.r[1] >>> 0})`); throw new ArmFault(this.error, c.r[14]); };
  }

  /** instructions the ARM has done */
  get instructions(): number { return this.cpu.count; }
  get running(): boolean { return this.status === Status.RUNNING; }

  reset(): void {
    this.open = false; this.status = Status.OFF; this.seq = 0; this.pending = this.acked = this.hasInput = false; this.token = 0; this.next = 0;
    this.files.fill(null); this.staged.fill(0);
    if (!missingServices(this.pkg).length) this.error = '';
  }

  // ------------------------------------------------------------ the C64's side
  /** The C64 chose a bank. */
  bank(v: number): void {
    if (this.open || (v & 0x3f) !== 58) return;
    this.open = true;
    this.ram.fill(0);
    this.ram.set([0x4d, 0x33, 0x54, 0x50], 0xf0); // M3TP
    this.ram[0xfb] = this.mhz() > 1 ? 0x81 : 0x80;
    this.show();
  }
  private show(): void { this.ram[0xf5] = this.status; }

  write(addr: number, v: number): void {
    const a = addr & 0xff;
    if (!this.open) { this.ram[a] = v; return; }
    if (a < 0xf0) return;
    this.staged[a & 15] = v;
    if (a === 0xf6) { if (this.pending && v === this.seq) { this.pending = false; this.acked = true; if (this.status === Status.QUIET) this.status = Status.RUNNING; this.show(); } return; }
    if (a !== 0xf4) return;
    if (v === 1) { if (this.status === Status.OFF) this.start(); else if (this.status === Status.QUIET) this.status = Status.RUNNING; this.show(); } else if (v === 4) { if (this.status === Status.RUNNING) this.status = Status.QUIET; this.show(); } else if (v === 3) this.takeInput();
  }
  private takeInput(): void {
    const s = this.staged, sum = 0xa5 ^ s[8] ^ s[9] ^ s[10] ^ s[13] ^ s[14];
    if (this.status !== Status.RUNNING || !s[14] || s[14] === this.token || s[15] !== sum) return;
    this.token = s[14];
    this.cpu.view(INPUT_AT, 4, true).set([s[8], s[9], s[10], s[13]]);
    this.hasInput = true;
    this.ram[0xfc] = this.token;
  }

  // ------------------------------------------------------------ running
  private micros(): number { return this.turnAt + (this.cpu.count - this.turnCount) / ARM_MIPS; }
  private begin(): void {
    this.turnAt = this.now() / this.mhz(); this.turnCount = this.cpu.count; this.turnEnd = this.cpu.count + TURN;
  }
  /** The next turn waits until the C64's clock is where the ARM's is. */
  private finish(): void { this.next = this.now() + Math.max(REST, Math.ceil((this.cpu.count - this.turnCount) / ARM_MIPS * this.mhz())); }

  private fail(code: number, detail: number, why: string): void {
    if (this.status === Status.FAILED) return;
    this.status = Status.FAILED; this.error = why;
    this.ram[0xfb] = code;
    for (let k = 0; k < 3; k++) this.ram[0xf8 + k] = detail >>> k * 8;
    this.show();
  }

  private guard(f: () => void): void {
    this.begin();
    try { f(); } catch (e) {
      if (!(e instanceof ArmFault)) throw e;
      this.fail(3, e.pc, e.message);
    }
    this.finish();
  }

  private start(): void {
    const c = this.cpu, e = this.pkg.engine, miss = missingServices(this.pkg);
    if (miss.length) { this.fail(0x20, 0x11, this.error); return; }
    c.view(DTCM, 0x80000, true).fill(0); c.view(RAM2, 0x80000, true).fill(0);
    c.r.fill(0); c.r[13] = STACK;
    c.loadCode(e.codeBase, e.code);
    c.view(DATA_BASE, e.data.length, true).set(e.data);
    const guest = 0x80000 - (e.constants ? RO_BYTES : 0);
    if (e.constants) c.view(RAM2 + guest, e.constants.length, true).set(e.constants);
    const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) c.st8(at + i, s.charCodeAt(i)); };
    text(ROOT_AT, ROOT); text(CONTENT_AT, `${ROOT}/${this.pkg.content}`);
    const work = DATA_BASE + (e.data.length + e.bss + 31 & ~31), fn = (k: number) => HOST_CODE + 2 * k + 1;
    const t = [2, 76, PROVIDED, work, DATA_BASE + DATA_BYTES - work, ROOT_AT, CONTENT_AT, fn(0), fn(1), fn(2), fn(3), fn(4), RAM2, guest, fn(5), fn(6), fn(7), fn(8), fn(9)];
    t.forEach((v, i) => c.st32(HOST_AT + i * 4, v));
    this.status = Status.RUNNING;
    this.guard(() => {
      const m = c.call(e.entry, [HOST_AT]);
      if (this.status === Status.FAILED) return;
      if (!m || c.ld32(m) !== 2 || c.ld32(m + 4) < 24) { this.fail(0x14, 0, 'The program didn\'t accept this cartridge'); return; }
      this.module = { input: c.ld32(m + 8), pump: c.ld32(m + 12), packet: c.ld32(m + 16), ack: c.ld32(m + 20) };
    });
  }

  /** Every C64 cycle. */
  clock(): void {
    if (this.status !== Status.RUNNING || this.now() < this.next) return;
    this.guard(() => {
      const c = this.cpu, m = this.module, on = () => this.status === Status.RUNNING;
      if (this.acked) { this.acked = false; c.call(m.ack, [], STUCK); }
      if (this.hasInput && on()) { this.hasInput = false; c.call(m.input, [INPUT_AT], STUCK); }
      if (on()) c.call(m.pump, [], STUCK);
      if (this.pending || !on()) return;
      c.view(PACKET_AT, 232, true).fill(0);
      if (c.call(m.packet, [PACKET_AT], STUCK) & 0xff && on()) this.publish(c.view(PACKET_AT, 232));
    });
  }

  private publish(p: Uint8Array): void {
    const [type, flags, n, zero] = p;
    if (!type || n > 228 || zero) { this.fail(0x15, type, 'The program made a packet that isn\'t right'); return; }
    this.seq = this.seq === 255 ? 1 : this.seq + 1;
    const f = this.ram.subarray(0, 10 + n);
    f.set([0x4d, 0x33, 1, type, this.seq, flags, n, 0]); f.set(p.subarray(4, 4 + n), 8);
    const crc = crc16(f.subarray(0, 8 + n));
    f[8 + n] = crc; f[9 + n] = crc >> 8;
    this.pending = true;
    this.ram[0xf7] = this.seq;
  }

  // ------------------------------------------------------------ files
  /** A path as the package has it; null when it's outside. */
  private inside(path: string): string | null {
    if (path.length >= 384 || path.includes('..') || path.includes('\\')) return null;
    const p = path.toLowerCase();
    return p === ROOT || p === ROOT + '/' ? '' : p.startsWith(ROOT + '/') ? path.slice(ROOT.length + 1).replace(/\/+$/, '') : null;
  }
  private saved(p: string): string | undefined { const n = p.toLowerCase(); for (const k of this.written.keys()) if (k.toLowerCase() === n) return k; return undefined; }
  private data(p: string): Uint8Array | null { const k = this.saved(p); return k !== undefined ? this.written.get(k)! : this.pkg.read(p); }
  private names(): string[] { const l = this.pkg.entries.map((e) => e.name); for (const k of this.written.keys()) if (!this.pkg.find(k)) l.push(k); return l; }
  /** what's directly in a folder; null when there's no such folder */
  private list(p: string): string[] | null {
    const pre = p ? p.toLowerCase() + '/' : '', got = new Map<string, string>();
    for (const n of this.names()) if (n.toLowerCase().startsWith(pre)) { const one = n.slice(pre.length).split('/')[0]; got.set(one.toLowerCase(), pre ? n.slice(0, pre.length) + one : one); }
    return got.size || !p ? [...got.values()] : null;
  }
  private describe(p: string, info: number): void {
    const v = this.cpu.view(info, INFO, true), d = this.isFile(p) ? this.data(p)! : null, name = p.split('/').pop()!.slice(0, NAME - 1);
    v.fill(0);
    if (d) { v[0] = d.length; v[1] = d.length >> 8; v[2] = d.length >> 16; v[3] = d.length >>> 24; }
    v[4] = d ? 0 : 1;
    for (let i = 0; i < name.length; i++) v[5 + i] = name.charCodeAt(i);
    v[5 + NAME] = d ? 0x20 : 0x10;
  }
  private isFile(p: string): boolean { return this.saved(p) !== undefined || !!this.pkg.find(p); }

  private openFile(path: string, flags: number, info: number): number {
    const p = this.inside(path), write = !!(flags & 2);
    if (p === null || !(flags & 3) || flags & ~31 || flags & 28 && !write) return 0;
    const slot = this.files.indexOf(null);
    if (slot < 0) return 0;
    const file = p !== '' && this.isFile(p), dir = file ? null : this.list(p);
    if (dir && write) return 0;
    if (!file && !dir) { if (!(flags & 4)) return 0; this.written.set(p, new Uint8Array(0)); } else if (file && flags & 8) return 0;
    if (write && flags & 16) this.written.set(this.saved(p) ?? p, new Uint8Array(0));
    if (info) this.describe(p, info);
    this.files[slot] = { path: p, dir, at: 0, write };
    return slot + 1;
  }
  private handle(h: number): Open | null { return this.files[h - 1] ?? null; }
  private closeFile(h: number): void { if (this.handle(h)) this.files[h - 1] = null; }
  private readFile(h: number, at: number, to: number, n: number): number {
    const f = this.handle(h);
    if (!f || f.dir || n > 0x7fffffff) return -1;
    const d = this.data(f.path);
    if (!d) return -1;
    const part = d.subarray(Math.min(at, d.length), Math.min(at + n, d.length));
    this.cpu.view(to, part.length, true).set(part);
    // an SD card gives about 20 MB a second
    this.cpu.count += part.length * ARM_MIPS / 20 | 0;
    return part.length;
  }
  private writeFile(h: number, at: number, from: number, n: number): number {
    const f = this.handle(h);
    if (!f || f.dir || !f.write || at + n > 64 << 20) return -1;
    const old = this.data(f.path) ?? new Uint8Array(0), d = new Uint8Array(Math.max(old.length, at + n));
    d.set(old); d.set(this.cpu.view(from, n), at);
    this.written.set(this.saved(f.path) ?? f.path, d);
    return n;
  }
  private nextFile(h: number, info: number): number {
    const f = this.handle(h & 0x7fffffff);
    if (!f?.dir) return -1;
    if (f.at >= f.dir.length) return 0;
    this.describe(f.dir[f.at++], info);
    return 1;
  }
  private fileOp(q: number): number { // operation, handle, value, extra, path, destination
    const c = this.cpu, f = this.handle(c.ld32(q + 4)), path = c.ld32(q + 16), p = path ? this.inside(c.text(path)) : null;
    switch (c.ld32(q)) {
      case 0: return f ? 0 : -1;
      case 1: {
        if (!f || f.dir || !f.write) return -1;
        const n = c.ld32(q + 8) >>> 0, d = this.data(f.path)!;
        if (n > d.length) return -1;
        this.written.set(this.saved(f.path) ?? f.path, d.slice(0, n)); return 0;
      }
      case 3: this.closeFile(c.ld32(q + 4)); return 0;
      case 4: return p ? 0 : -1; // folders are there as soon as something is in them
      case 6: { const k = p ? this.saved(p) : undefined; if (k === undefined) return -1; this.written.delete(k); return 0; }
      case 7: {
        const to = c.ld32(q + 20), t = to ? this.inside(c.text(to)) : null, k = p ? this.saved(p) : undefined;
        if (!t || k === undefined || this.isFile(t)) return -1;
        this.written.set(t, this.written.get(k)!); this.written.delete(k); return 0;
      }
      case 8: c.st32(q + 4, 64); c.st32(q + 8, 0x200000); c.st32(q + 12, 0x100000); return 0;
      default: return -1;
    }
  }

  // ------------------------------------------------------------ snapshots
  saveState(): any {
    return {
      cpu: this.status === Status.OFF ? null : this.cpu.saveState(), open: this.open, staged: this.staged.slice(), status: this.status, module: { ...this.module }, seq: this.seq, pending: this.pending,
      acked: this.acked, token: this.token, hasInput: this.hasInput, wait: this.next - this.now(), files: this.files.map((f) => f && { ...f }), written: [...this.written], error: this.error,
    };
  }
  loadState(s: any): void {
    if (s.cpu) { this.cpu.loadCode(this.pkg.engine.codeBase, this.pkg.engine.code); this.cpu.loadState(s.cpu); }
    this.open = s.open; this.staged.set(s.staged); this.status = s.status; this.module = { ...s.module }; this.seq = s.seq; this.pending = s.pending;
    this.acked = s.acked; this.token = s.token; this.hasInput = s.hasInput; this.next = this.now() + s.wait; this.files = s.files.map((f: Open | null) => f && { ...f }); this.error = s.error;
    this.written.clear(); for (const [k, v] of s.written) this.written.set(k, v);
  }
}
