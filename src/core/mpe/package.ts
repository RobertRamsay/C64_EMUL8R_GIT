// .mpe files: MGC1 containers of the Mean Hamster Power Engine for the TeensyROM+. The start is a 16 KB
// EasyFlash .crt with the C64's side of the program; behind it come a directory and files, stored as
// they are or in LZ4 blocks of 4 KB, one of which is the program for the cartridge's ARM (engine.mvm).
// Written from the published formats (VMGameCart.h and VMABI.h in MHS-GAME-SUPPORT, MIT licence).

const DESCRIPTOR = 0x4070, PREFIX = 0x6070, BLOCK = 4096;

export const CODE_LIMIT = 0x30000, DATA_BASE = 0x20014000, DATA_BYTES = 0x30000, RO_BYTES = 0x18000;
/** what a program can ask of the cartridge */
export const SERVICES: Record<number, string> = {
  0x1: 'files', 0x2: 'clock', 0x4: 'packets', 0x8: 'saving', 0x10: 'memory', 0x20: 'video', 0x40: 'Prism+ video', 0x80: 'constants in RAM2',
  0x100: 'raster video', 0x200: 'extra RAM1', 0x400: 'speech', 0x800: 'SD card', 0x1000: 'desktop', 0x2000: 'TeensyROM catalogue', 0x4000: 'speech by DMA', 0x8000: 'desktop pointer',
  0x10000: 'speech stream', 0x20000: 'direct speech', 0x40000: 'direct 8-bit speech', 0x80000: 'USB storage', 0x100000: 'C64 memory transfers', 0x200000: '128 KB of code',
};

export interface MpeEntry { name: string; bytes: number; packed: boolean; offset: number; stored: number; crc: number; table: number }
export interface MpeEngine { code: Uint8Array; data: Uint8Array; bss: number; entry: number; codeBase: number; services: number; constants: Uint8Array | null }

let table: Uint32Array | null = null;
export function crc32(d: Uint8Array): number {
  if (!table) { table = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let b = 0; b < 8; b++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); table[i] = c; } }
  let c = -1;
  for (let i = 0; i < d.length; i++) c = c >>> 8 ^ table[(c ^ d[i]) & 255];
  return ~c >>> 0;
}
/** CRC-16/CCITT-FALSE, over each packet to the C64 */
export function crc16(d: Uint8Array): number {
  let c = 0xffff;
  for (const v of d) { c ^= v << 8; for (let b = 0; b < 8; b++) c = c & 0x8000 ? c << 1 ^ 0x1021 : c << 1; }
  return c & 0xffff;
}

/** One LZ4 block (lz4_Block_format.md); null when it's damaged. */
export function lz4Block(d: Uint8Array, size: number): Uint8Array | null {
  const out = new Uint8Array(size);
  let i = 0, o = 0;
  const more = (n: number) => { if (n === 15) { let b; do { b = d[i++]; if (b === undefined) return -1; n += b; } while (b === 255); } return n; };
  while (i < d.length) {
    const token = d[i++], lit = more(token >> 4);
    if (lit < 0 || i + lit > d.length || o + lit > size) return null;
    out.set(d.subarray(i, i + lit), o); i += lit; o += lit;
    if (i === d.length) return o === size ? out : null;
    if (i + 2 > d.length) return null;
    const back = d[i] | d[i + 1] << 8; i += 2;
    const n = more(token & 15) + 4;
    if (n < 4 || !back || back > o || o + n > size) return null;
    for (let k = 0; k < n; k++, o++) out[o] = out[o - back];
  }
  return null;
}

const ascii = (d: Uint8Array) => { const e = d.indexOf(0); return String.fromCharCode(...(e < 0 ? d : d.subarray(0, e))); };

export const isMpe = (d: Uint8Array): boolean => d.length >= PREFIX && ascii(d.subarray(0, 13)) === 'C64 CARTRIDGE' && ascii(d.subarray(DESCRIPTOR, DESCRIPTOR + 4)) === 'MGC1';

export class MpePackage {
  readonly title: string;
  readonly id: string;
  /** the file it runs, from the package's root */
  readonly content: string;
  readonly entries: MpeEntry[] = [];
  readonly engine: MpeEngine;
  private readonly dv: DataView;
  private cache = new Map<string, Uint8Array>();

  /** Throws an Error in plain words when the file is damaged or isn't one. */
  constructor(private readonly d: Uint8Array) {
    const dv = this.dv = new DataView(d.buffer, d.byteOffset, d.byteLength), at = (o: number) => dv.getUint32(DESCRIPTOR + o, true), bad = (why: string) => new Error(`This .mpe file is damaged: ${why}`);
    if (!isMpe(d)) throw new Error('Not an .mpe file');
    const h = d.slice(DESCRIPTOR, DESCRIPTOR + 256); h.fill(0, 56, 60);
    if (dv.getUint16(DESCRIPTOR + 4, true) !== 1 || dv.getUint16(DESCRIPTOR + 6, true) !== 256 || at(12) !== 1 || at(16) !== BLOCK || at(24) !== PREFIX || at(28) !== 128) throw new Error('This .mpe file is of a newer kind');
    if (crc32(h) !== at(56)) throw bad('its description is wrong');
    if (at(8) !== d.length) throw bad(`it should be ${at(8).toLocaleString('en')} bytes, and is ${d.length.toLocaleString('en')}`);
    const boot = new Uint8Array(0x4000); boot.set(d.subarray(0x50, 0x2050)); boot.set(d.subarray(0x2060, 0x4060), 0x2000);
    if (crc32(boot) !== at(36)) throw bad('the C64\'s part of it is wrong');
    const count = at(20);
    if (count < 2 || count > 32 || PREFIX + count * 128 > d.length || crc32(d.subarray(PREFIX, PREFIX + count * 128)) !== at(32)) throw bad('its list of files is wrong');
    this.id = ascii(h.subarray(64, 88)); this.title = ascii(h.subarray(88, 152)).trim(); this.content = ascii(h.subarray(152, 216));
    for (let i = 0; i < count; i++) {
      const p = PREFIX + i * 128, u = (o: number) => dv.getUint32(p + o, true);
      const e: MpeEntry = { name: ascii(d.subarray(p, p + 64)), packed: u(64) === 1, bytes: u(68), offset: u(72), stored: u(76), crc: u(80), table: u(88) };
      if (u(64) > 1 || e.offset + e.stored > d.length || !/^[a-z0-9][\w.\-/]*$/i.test(e.name) || e.name.includes('..')) throw bad(`its file ${i + 1} is wrong`);
      if (e.packed && (u(84) !== Math.ceil(e.bytes / BLOCK) || e.table + u(84) * 16 > d.length || crc32(d.subarray(e.table, e.table + u(84) * 16)) !== u(92))) throw bad(`${e.name} is wrong`);
      this.entries.push(e);
    }
    const mod = this.entries[at(40)];
    if (!mod || mod.name !== 'engine.mvm') throw bad('the ARM\'s program is missing');
    this.engine = readEngine(this.read(mod.name)!);
    if (this.entries[at(44)]?.name !== this.content) throw bad('the file it runs is missing');
  }

  find(name: string): MpeEntry | undefined { const n = name.toLowerCase(); return this.entries.find((e) => e.name.toLowerCase() === n); }

  /** A whole file; null when there's none of that name. Throws when it's damaged. */
  read(name: string): Uint8Array | null {
    const e = this.find(name);
    if (!e) return null;
    let v = this.cache.get(e.name);
    if (v) return v;
    if (!e.packed) v = this.d.subarray(e.offset, e.offset + e.bytes);
    else {
      v = new Uint8Array(e.bytes);
      for (let at = 0, p = e.table; at < e.bytes; at += BLOCK, p += 16) {
        const from = this.dv.getUint32(p, true), len = this.dv.getUint32(p + 4, true), n = this.dv.getUint32(p + 8, true), raw = this.d.subarray(from, from + (len & 0x7fffffff));
        const b = len >>> 31 ? raw : lz4Block(raw, n);
        if (!b || b.length !== Math.min(BLOCK, e.bytes - at)) throw new Error(`This .mpe file is damaged: ${e.name} can't be unpacked`);
        v.set(b, at);
      }
    }
    if (crc32(v) !== e.crc) throw new Error(`This .mpe file is damaged: ${e.name} is wrong`);
    this.cache.set(e.name, v);
    return v;
  }
}

/** An MVM1 image: 64 bytes of header, code, data, then (some) constants for the top of RAM2. */
export function readEngine(d: Uint8Array): MpeEngine {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength), u = (o: number) => dv.getUint32(o, true), bad = (why: string) => new Error(`The ARM program in this .mpe file can't be used: ${why}`);
  if (d.length < 64 || u(0) !== 0x314d564d || u(4) !== 2 || u(8) !== 64) throw bad('it\'s of another kind');
  const h = d.slice(0, 64); h.fill(0, 44, 48);
  if (crc32(h) !== u(44) || crc32(d.subarray(64)) !== u(40)) throw bad('it\'s damaged');
  const code = u(12), data = u(16), bss = u(20), entry = u(24), base = u(28), ro = u(48) === 1 ? u(52) : 0;
  if (d.length !== 64 + code + data + ro || u(48) > 3 || u(32) !== DATA_BASE || base !== (u(48) === 3 ? 0x10000 : 0x18000) || !code || base + code > CODE_LIMIT || data + bss > DATA_BYTES || ro > RO_BYTES || !(entry & 1) || entry < base || entry >= base + code) throw bad('its sizes are wrong');
  return { code: d.subarray(64, 64 + code), data: d.subarray(64 + code, 64 + code + data), bss, entry, codeBase: base, services: u(36), constants: u(48) === 1 ? d.subarray(64 + code + data) : null };
}
