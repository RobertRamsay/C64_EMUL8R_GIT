// The chips cartridges save to: Am29F040-style flash (EasyFlash, GMod2) and the
// M93C86 serial EEPROM (GMod2), and the file their changed contents are kept in.

const BANK = 0x2000, SECTOR_BANKS = 8; // a 64 KB sector is eight 8 KB banks
/** cycles after an erase command in which more sectors can be added */
const ERASE_WINDOW = 50;
/** cycles to erase a sector (about a second, as the real chip) */
const ERASE_CYCLES = 1_000_000;
/** ... or this many status reads: EasyFlash's driver gives up after about 130,000, which a turbo CPU gets through in less than that second */
const ERASE_POLLS = 40_000;
/** cycles the EEPROM is busy after a write */
const EEPROM_BUSY = 1000;

type FlashStep = 'read' | 'cmd1' | 'cmd2' | 'program' | 'erase0' | 'erase1' | 'erase2' | 'window' | 'erasing' | 'failed';

/** One flash chip over an array of 8 KB banks; a bank that isn't there is erased ($FF). */
export class Flash040 {
  private step: FlashStep = 'read';
  /** autoselect: reads give the chip's ids until a reset command */
  private ids = false;
  private until = 0;
  private toggle = 0;
  private polls = 0;
  private sectors: number[] = [];
  /** sectors that differ from the image the cartridge came with */
  readonly touched = new Set<number>();
  /** counts changes to the contents */
  changes = 0;

  constructor(private banks: Uint8Array[], private bankCount: number, private now: () => number) {}

  /** Does a read return the bank's bytes, with no effect on the chip? */
  get plain(): boolean { return !this.ids && this.step !== 'failed' && this.step !== 'window' && this.step !== 'erasing'; }

  private bankAt(n: number): Uint8Array { return (this.banks[n] ??= new Uint8Array(BANK).fill(0xff)); }

  private setSector(s: number, data?: Uint8Array): void {
    for (let i = 0; i < SECTOR_BANKS; i++) {
      const b = this.bankAt(s * SECTOR_BANKS + i);
      if (data) b.set(data.subarray(i * BANK, (i + 1) * BANK)); else b.fill(0xff);
    }
    this.touched.add(s);
  }

  /** Move a running erase on to the present. */
  settle(): void {
    if (this.step === 'window' && this.now() >= this.until) this.erase();
    if (this.step === 'erasing' && this.now() >= this.until) this.step = 'read';
  }
  private erase(): void {
    for (const s of this.sectors) this.setSector(s);
    this.changes++;
    this.until += ERASE_CYCLES * this.sectors.length;
    this.polls = 0;
    this.sectors = [];
    this.step = 'erasing';
  }

  read(bank: number, off: number): number {
    this.settle();
    if (this.step === 'window' || this.step === 'erasing' || this.step === 'failed') {
      if (this.step === 'erasing' && ++this.polls >= ERASE_POLLS) this.until = 0;
      this.toggle ^= 0x40; // status: DQ6 changes on every read until the chip is done, DQ7 is the inverse of the data
      return this.toggle | (this.step === 'erasing' ? 0x08 : this.step === 'failed' ? 0x20 | this.failBit : 0);
    }
    if (this.ids) {
      const a = off & 0xff;
      if (a === 0) return 0x01; // AMD
      if (a === 1) return 0xa4; // Am29F040
      if (a === 2) return 0; // sector not protected
    }
    return this.banks[bank]?.[off] ?? 0xff;
  }
  private failBit = 0;

  write(bank: number, off: number, v: number): void {
    this.settle();
    const a = off & 0x7ff;
    switch (this.step) {
      case 'read': case 'failed':
        if (v === 0xf0) { this.step = 'read'; this.ids = false; }
        else if (a === 0x555 && v === 0xaa) this.step = 'cmd1';
        break;
      case 'cmd1': this.step = a === 0x2aa && v === 0x55 ? 'cmd2' : 'read'; break;
      case 'cmd2':
        this.step = 'read';
        if (a !== 0x555) break;
        if (v === 0xa0) this.step = 'program';
        else if (v === 0x80) this.step = 'erase0';
        else if (v === 0x90) this.ids = true;
        else if (v === 0xf0) this.ids = false;
        break;
      case 'program': {
        // programming only clears bits; asking for a 1 where there is a 0 fails
        const b = this.bankAt(bank), was = b[off];
        b[off] = was & v;
        if (b[off] !== was) { this.touched.add(Math.floor(bank / SECTOR_BANKS)); this.changes++; }
        this.step = b[off] === v ? 'read' : 'failed';
        this.failBit = ~v & 0x80;
        break;
      }
      case 'erase0': this.step = a === 0x555 && v === 0xaa ? 'erase1' : 'read'; break;
      case 'erase1': this.step = a === 0x2aa && v === 0x55 ? 'erase2' : 'read'; break;
      case 'erase2':
        this.step = 'read';
        if (v === 0x30) this.sectors = [Math.floor(bank / SECTOR_BANKS)];
        else if (v === 0x10 && a === 0x555) this.sectors = Array.from({ length: this.bankCount / SECTOR_BANKS }, (_, i) => i);
        else break;
        this.step = 'window'; this.until = this.now() + ERASE_WINDOW;
        break;
      case 'window':
        if (v === 0x30) {
          const s = Math.floor(bank / SECTOR_BANKS);
          if (!this.sectors.includes(s)) this.sectors.push(s);
          this.until = this.now() + ERASE_WINDOW;
        } else { this.sectors = []; this.step = 'read'; }
        break;
      case 'erasing': break; // busy: takes no commands
    }
  }

  /** Reset: an erase that has begun is completed. */
  reset(): void {
    if (this.step === 'window') this.erase();
    this.step = 'read'; this.ids = false; this.sectors = [];
  }

  sector(s: number): Uint8Array {
    const out = new Uint8Array(BANK * SECTOR_BANKS).fill(0xff);
    for (let i = 0; i < SECTOR_BANKS; i++) { const b = this.banks[s * SECTOR_BANKS + i]; if (b) out.set(b, i * BANK); }
    return out;
  }
  load(s: number, data: Uint8Array): void { this.setSector(s, data); }
  get sectorCount(): number { return this.bankCount / SECTOR_BANKS; }

  // Snapshots hold what the chip is doing, not its contents: what a game saved
  // stays saved when a snapshot is loaded or time is rewound, as in the real chip.
  saveState(): any { return { step: this.step, ids: this.ids, until: this.until, toggle: this.toggle, failBit: this.failBit, sectors: this.sectors.slice() }; }
  loadState(s: any): void {
    if (!s) { this.step = 'read'; this.ids = false; this.sectors = []; return; }
    this.step = s.step; this.ids = s.ids; this.until = s.until; this.toggle = s.toggle; this.failBit = s.failBit; this.sectors = s.sectors.slice();
  }
}

/** M93C86, 1024 x 16 bits: start bit, 2-bit opcode, 10-bit address, then 16 bits of data, highest bit first. */
export class Eeprom93C86 {
  readonly data = new Uint8Array(2048).fill(0xff);
  touched = false;
  changes = 0;
  private cs = 0;
  private clk = 0;
  private out = 1;
  private bits = 0;
  private shift = 0;
  /** 'in': taking a command, 'read': clocking data out, 'done': waiting for chip select to drop */
  private mode: 'in' | 'read' | 'done' = 'in';
  private addr = 0;
  private left = 0;
  private word = 0;
  private enabled = false;
  private pending: { op: 'word' | 'all'; addr: number; value: number } | null = null;
  private busyUntil = 0;

  constructor(private now: () => number) {}

  /** The three lines, as one register write sets them. */
  lines(cs: number, clk: number, di: number): void {
    if (cs && !this.cs) { this.mode = 'in'; this.bits = 0; this.shift = 0; this.out = 1; }
    if (!cs && this.cs) this.deselect();
    if (cs && this.cs && clk && !this.clk && this.now() >= this.busyUntil) this.clock(di);
    this.cs = cs; this.clk = clk;
  }

  /** Data out: 0 while a write is going on. */
  get dataOut(): number { return this.now() < this.busyUntil ? 0 : this.out; }

  /** a write or erase starts when chip select drops */
  private deselect(): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    for (let a = p.op === 'all' ? 0 : p.addr; a <= (p.op === 'all' ? 1023 : p.addr); a++) { this.data[a * 2] = p.value >> 8; this.data[a * 2 + 1] = p.value & 0xff; }
    this.touched = true; this.changes++;
    this.busyUntil = this.now() + EEPROM_BUSY;
  }

  private clock(di: number): void {
    if (this.mode === 'read') {
      if (!this.left) { this.word = this.data[this.addr * 2] << 8 | this.data[this.addr * 2 + 1]; this.left = 16; this.addr = (this.addr + 1) & 1023; }
      this.out = this.word >> --this.left & 1;
      return;
    }
    if (this.mode === 'done' || (!this.bits && !di)) return; // nothing before the start bit
    this.shift = (this.shift << 1 | di) >>> 0;
    this.bits++;
    if (this.bits === 13) {
      const op = this.shift >> 10 & 3, a = this.shift & 1023;
      this.addr = a;
      if (op === 2) { this.mode = 'read'; this.left = 0; this.out = 0; } // a 0 comes out before the data
      else if (op === 3) this.finish('word', 0xffff);
      else if (op === 0) {
        const sub = a >> 8;
        if (sub === 3) { this.enabled = true; this.mode = 'done'; }
        else if (sub === 0) { this.enabled = false; this.mode = 'done'; }
        else if (sub === 2) this.finish('all', 0xffff);
      }
    } else if (this.bits === 29) this.finish((this.shift >>> 26 & 3) === 1 ? 'word' : 'all', this.shift & 0xffff);
  }
  private finish(op: 'word' | 'all', value: number): void {
    this.mode = 'done';
    if (this.enabled) this.pending = { op, addr: this.addr, value };
  }

  load(d: Uint8Array): void { this.data.set(d.subarray(0, 2048)); this.touched = true; }
  /** the cartridge's register goes to 0 */
  reset(): void { this.pending = null; this.cs = this.clk = 0; this.mode = 'in'; this.bits = 0; this.busyUntil = 0; }

  saveState(): any {
    const { cs, clk, out, bits, shift, mode, addr, left, word, enabled, busyUntil } = this;
    return { cs, clk, out, bits, shift, mode, addr, left, word, enabled, busyUntil, pending: this.pending && { ...this.pending } };
  }
  loadState(s: any): void {
    if (!s) { this.reset(); return; }
    Object.assign(this, s);
    this.pending = s.pending && { ...s.pending };
  }
}

// ---------------------------------------------------------------- save file
// "C64CSAV1", then parts: kind (0 = flash at $8000, 1 = flash at $A000/$E000, 2 = EEPROM), sector, length (32-bit), data.
const MAGIC = 'C64CSAV1';
export interface SavePart { kind: number; index: number; data: Uint8Array }

export function packSave(parts: SavePart[]): Uint8Array {
  const out = new Uint8Array(8 + parts.reduce((n, p) => n + 6 + p.data.length, 0)), dv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i);
  let o = 8;
  for (const p of parts) { out[o] = p.kind; out[o + 1] = p.index; dv.setUint32(o + 2, p.data.length); out.set(p.data, o + 6); o += 6 + p.data.length; }
  return out;
}

/** null when it isn't a whole save file */
export function unpackSave(d: Uint8Array): SavePart[] | null {
  if (d.length < 8 || String.fromCharCode(...d.subarray(0, 8)) !== MAGIC) return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength), parts: SavePart[] = [];
  for (let o = 8; o < d.length;) {
    if (o + 6 > d.length) return null;
    const len = dv.getUint32(o + 2), kind = d[o];
    if (kind > 2 || len !== (kind === 2 ? 2048 : BANK * SECTOR_BANKS) || o + 6 + len > d.length) return null;
    parts.push({ kind, index: d[o + 1], data: d.slice(o + 6, o + 6 + len) });
    o += 6 + len;
  }
  return parts;
}
