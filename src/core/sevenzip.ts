// 7-Zip archives (.7z): how Games Nostalgia and others ship ready-made Amiga game packages.
//
// The archive format (signature header, headers that may themselves be packed, folders of
// coders bound to each other, solid blocks split into files) and the coders 7-Zip uses for
// them: Copy, LZMA, LZMA2, the x86 branch filters BCJ and BCJ2 (Windows programs in a package)
// and Delta. Every file is checked against its CRC-32. Not handled: passwords (AES), PPMd,
// BZip2, Deflate and the other CPUs' branch filters; such a file comes out as an error naming it.
//
// Pure TypeScript, no Node.

export interface SevenZipEntry {
  /** path inside the archive, '/' separated */
  path: string;
  /** contents; null = a directory */
  data: Uint8Array | null;
  date: Date;
}

export const isSevenZip = (b: Uint8Array) =>
  b.length >= 32 && b[0] === 0x37 && b[1] === 0x7a && b[2] === 0xbc && b[3] === 0xaf && b[4] === 0x27 && b[5] === 0x1c;

// ------------------------------------------------------------------ CRC-32
const CRC_TAB = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TAB[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------ range decoder (LZMA, BCJ2)
class RangeDecoder {
  range = 0xffffffff;
  code = 0;
  constructor(private buf: Uint8Array, public pos: number, private end: number, lzma: boolean) {
    // LZMA's first byte is always 0; BCJ2's coder takes all five
    if (lzma && buf[pos] !== 0) throw new Error('damaged LZMA data');
    for (let i = 0; i < 5; i++) this.code = ((this.code << 8) | this.byte()) >>> 0;
  }
  private byte(): number {
    if (this.pos >= this.end) throw new Error('packed data ends early');
    return this.buf[this.pos++];
  }
  bit(p: Uint16Array, i: number): number {
    const v = p[i];
    const bound = (this.range >>> 11) * v;
    let b: number;
    if (this.code < bound) { this.range = bound; p[i] = v + ((2048 - v) >>> 5); b = 0; }
    else { this.range -= bound; this.code -= bound; p[i] = v - (v >>> 5); b = 1; }
    if (this.range < 0x1000000) { this.range = (this.range * 256) >>> 0; this.code = ((this.code * 256) + this.byte()) >>> 0; }
    return b;
  }
  direct(n: number): number {
    let r = 0;
    for (; n > 0; n--) {
      this.range >>>= 1;
      let b = 0;
      if (this.code >= this.range) { this.code -= this.range; b = 1; }
      r = r * 2 + b;
      if (this.range < 0x1000000) { this.range = (this.range * 256) >>> 0; this.code = ((this.code * 256) + this.byte()) >>> 0; }
    }
    return r;
  }
  tree(p: Uint16Array, base: number, n: number): number {
    let m = 1;
    for (let i = 0; i < n; i++) m = (m << 1) | this.bit(p, base + m);
    return m - (1 << n);
  }
  reverse(p: Uint16Array, base: number, n: number): number {
    let m = 1, s = 0;
    for (let i = 0; i < n; i++) { const b = this.bit(p, base + m); m = (m << 1) | b; s |= b << i; }
    return s;
  }
}

// ------------------------------------------------------------------ LZMA
// Probability arrays laid out as in Igor Pavlov's LzmaSpec.cpp.
const LEN_LOW = 2, LEN_MID = 2 + 16 * 8, LEN_HIGH = 2 + 32 * 8, LEN_SIZE = 2 + 32 * 8 + 256;

class Lzma {
  lc = 0; lp = 0; pb = 0;
  lit = new Uint16Array(0);
  isMatch = new Uint16Array(192); isRep = new Uint16Array(12); isRepG0 = new Uint16Array(12);
  isRepG1 = new Uint16Array(12); isRepG2 = new Uint16Array(12); isRep0Long = new Uint16Array(192);
  posSlot = new Uint16Array(4 * 64); posDec = new Uint16Array(115); align = new Uint16Array(16);
  len = new Uint16Array(LEN_SIZE); repLen = new Uint16Array(LEN_SIZE);
  state = 0; rep0 = 0; rep1 = 0; rep2 = 0; rep3 = 0;
  /** bytes since the dictionary began (position bits, the literal's previous byte) */
  processed = 0;
  pos = 0;
  constructor(public out: Uint8Array) {}

  setProps(b: number): void {
    if (b >= 9 * 5 * 5) throw new Error('bad LZMA properties');
    this.lc = b % 9; b = (b / 9) | 0; this.lp = b % 5; this.pb = (b / 5) | 0;
    this.lit = new Uint16Array(0x300 << (this.lc + this.lp));
  }
  resetState(): void {
    for (const a of [this.lit, this.isMatch, this.isRep, this.isRepG0, this.isRepG1, this.isRepG2, this.isRep0Long, this.posSlot, this.posDec, this.align, this.len, this.repLen]) a.fill(1024);
    this.state = 0; this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0;
  }
  private length(rc: RangeDecoder, p: Uint16Array, ps: number): number {
    if (!rc.bit(p, 0)) return rc.tree(p, LEN_LOW + ps * 8, 3);
    if (!rc.bit(p, 1)) return 8 + rc.tree(p, LEN_MID + ps * 8, 3);
    return 16 + rc.tree(p, LEN_HIGH, 8);
  }
  /** decodes until `end` in the output (or an end marker); false = the end marker came */
  decode(rc: RangeDecoder, end: number): boolean {
    const out = this.out;
    const pbMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1, lc = this.lc;
    while (this.pos < end) {
      const ps = this.processed & pbMask;
      const st = this.state;
      if (!rc.bit(this.isMatch, (st << 4) + ps)) {
        const prev = this.processed > 0 ? out[this.pos - 1] : 0;
        const base = 0x300 * (((this.processed & lpMask) << lc) + (prev >>> (8 - lc)));
        let s = 1;
        if (st >= 7) {
          let mb = out[this.pos - this.rep0 - 1];
          do {
            const m = (mb >>> 7) & 1; mb <<= 1;
            const b = rc.bit(this.lit, base + ((1 + m) << 8) + s);
            s = (s << 1) | b;
            if (m !== b) break;
          } while (s < 0x100);
        }
        while (s < 0x100) s = (s << 1) | rc.bit(this.lit, base + s);
        out[this.pos++] = s & 255; this.processed++;
        this.state = st < 4 ? 0 : st < 10 ? st - 3 : st - 6;
        continue;
      }
      let len: number;
      if (rc.bit(this.isRep, st)) {
        if (this.processed === 0) throw new Error('damaged LZMA data');
        if (!rc.bit(this.isRepG0, st)) {
          if (!rc.bit(this.isRep0Long, (st << 4) + ps)) {
            this.state = st < 7 ? 9 : 11;
            out[this.pos] = out[this.pos - this.rep0 - 1]; this.pos++; this.processed++;
            continue;
          }
        } else {
          let d: number;
          if (!rc.bit(this.isRepG1, st)) d = this.rep1;
          else {
            if (!rc.bit(this.isRepG2, st)) d = this.rep2;
            else { d = this.rep3; this.rep3 = this.rep2; }
            this.rep2 = this.rep1;
          }
          this.rep1 = this.rep0; this.rep0 = d;
        }
        len = this.length(rc, this.repLen, ps);
        this.state = st < 7 ? 8 : 11;
      } else {
        this.rep3 = this.rep2; this.rep2 = this.rep1; this.rep1 = this.rep0;
        len = this.length(rc, this.len, ps);
        this.state = st < 7 ? 7 : 10;
        const slot = rc.tree(this.posSlot, (len < 3 ? len : 3) * 64, 6);
        let d: number;
        if (slot < 4) d = slot;
        else {
          const n = (slot >>> 1) - 1;
          d = (2 | (slot & 1)) * 2 ** n;
          if (slot < 14) d += rc.reverse(this.posDec, d - slot, n);
          else d += rc.direct(n - 4) * 16 + rc.reverse(this.align, 0, 4);
        }
        if (d === 0xffffffff) return false;   // the end marker
        this.rep0 = d;
        if (d >= this.processed) throw new Error('damaged LZMA data (a match before the start)');
      }
      len += 2;
      let from = this.pos - this.rep0 - 1;
      const stop = Math.min(end, this.pos + len);
      this.processed += stop - this.pos;
      while (this.pos < stop) out[this.pos++] = out[from++];
    }
    return true;
  }
}

function lzma(props: Uint8Array, src: Uint8Array, size: number): Uint8Array {
  if (props.length < 5) throw new Error('bad LZMA properties');
  const d = new Lzma(new Uint8Array(size));
  d.setProps(props[0]);
  d.resetState();
  if (size) d.decode(new RangeDecoder(src, 0, src.length, true), size);
  return d.out;
}

function lzma2(src: Uint8Array, size: number): Uint8Array {
  const d = new Lzma(new Uint8Array(size));
  let p = 0, needProps = true;
  for (;;) {
    if (p >= src.length) throw new Error('LZMA2 data ends early');
    const c = src[p++];
    if (c === 0) break;
    if (c === 1 || c === 2) {          // stored (1: the dictionary starts again)
      const n = ((src[p] << 8) | src[p + 1]) + 1; p += 2;
      if (c === 1) d.processed = 0;
      if (d.pos + n > size || p + n > src.length) throw new Error('damaged LZMA2 data');
      d.out.set(src.subarray(p, p + n), d.pos);
      d.pos += n; d.processed += n; p += n;
      continue;
    }
    if (c < 0x80) throw new Error('damaged LZMA2 data');
    const n = ((c & 0x1f) << 16) + (src[p] << 8) + src[p + 1] + 1;
    const packed = ((src[p + 2] << 8) | src[p + 3]) + 1;
    p += 4;
    const mode = (c >>> 5) & 3;
    if (mode === 3) d.processed = 0;
    if (mode >= 2) { d.setProps(src[p++]); needProps = false; }
    else if (needProps) throw new Error('damaged LZMA2 data (no properties)');
    if (mode >= 1) d.resetState();
    if (d.pos + n > size || p + packed > src.length) throw new Error('damaged LZMA2 data');
    d.decode(new RangeDecoder(src, p, p + packed, true), d.pos + n);
    p += packed;
  }
  if (d.pos !== size) throw new Error('LZMA2 data ends early');
  return d.out;
}

// ------------------------------------------------------------------ branch filters
/** BCJ: x86 CALL / JMP addresses made absolute by the packer, back to relative (7-Zip's Bra86.c) */
function bcj(buf: Uint8Array): Uint8Array {
  const ALLOWED = [1, 1, 1, 0, 1, 0, 0, 0], BITNUM = [0, 1, 2, 2, 3, 3, 3, 3];
  const ms = (b: number) => b === 0 || b === 0xff;
  const size = buf.length;
  if (size < 5) return buf;
  const ip = 5;
  let pos = 0, prevPos = -1, prevMask = 0;
  for (;;) {
    while (pos < size - 4 && (buf[pos] & 0xfe) !== 0xe8) pos++;
    if (pos >= size - 4) break;
    const gap = pos - prevPos;
    if (gap > 3) prevMask = 0;
    else {
      prevMask = (prevMask << (gap - 1)) & 7;
      if (prevMask !== 0) {
        const b = buf[pos + 4 - BITNUM[prevMask]];
        if (!ALLOWED[prevMask] || ms(b)) { prevPos = pos; prevMask = ((prevMask << 1) & 7) | 1; pos++; continue; }
      }
    }
    prevPos = pos;
    if (ms(buf[pos + 4])) {
      let src = ((buf[pos + 4] << 24) | (buf[pos + 3] << 16) | (buf[pos + 2] << 8) | buf[pos + 1]) >>> 0;
      let dest: number;
      for (;;) {
        dest = (src - (ip + pos)) >>> 0;
        if (prevMask === 0) break;
        const index = BITNUM[prevMask] * 8;
        if (!ms((dest >>> (24 - index)) & 255)) break;
        src = (dest ^ (2 ** (32 - index) - 1)) >>> 0;
      }
      buf[pos + 4] = (dest >>> 24) & 1 ? 0xff : 0;
      buf[pos + 3] = (dest >>> 16) & 255; buf[pos + 2] = (dest >>> 8) & 255; buf[pos + 1] = dest & 255;
      pos += 5;
    } else { prevMask = ((prevMask << 1) & 7) | 1; pos++; }
  }
  return buf;
}

/** BCJ2: x86 code with its CALL and JMP targets in streams of their own (7-Zip 9.20's Bcj2Dec.c) */
function bcj2(main: Uint8Array, call: Uint8Array, jump: Uint8Array, rcData: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const p = new Uint16Array(258).fill(1024);
  const rc = new RangeDecoder(rcData, 0, rcData.length, false);
  let ip = 0, op = 0, cp = 0, jp = 0, prev = 0;
  const isJ = (b0: number, b1: number) => (b1 & 0xfe) === 0xe8 || (b0 === 0x0f && (b1 & 0xf0) === 0x80);
  if (!size) return out;
  for (;;) {
    let limit = Math.min(main.length - ip, size - op);
    while (limit !== 0) {
      const b = main[ip];
      out[op++] = b;
      if (isJ(prev, b)) break;
      ip++; prev = b; limit--;
    }
    if (limit === 0 || op === size) break;
    const b = main[ip++];
    const pi = b === 0xe8 ? prev : b === 0xe9 ? 256 : 257;
    if (!rc.bit(p, pi)) { prev = b; continue; }
    let src: Uint8Array, sp: number;
    if (b === 0xe8) { src = call; sp = cp; cp += 4; } else { src = jump; sp = jp; jp += 4; }
    if (sp + 4 > src.length) throw new Error('damaged BCJ2 data');
    const v = ((src[sp] << 24) | (src[sp + 1] << 16) | (src[sp + 2] << 8) | src[sp + 3]) >>> 0;
    const dest = (v - (op + 4)) >>> 0;
    out[op++] = dest & 255; if (op === size) break;
    out[op++] = (dest >>> 8) & 255; if (op === size) break;
    out[op++] = (dest >>> 16) & 255; if (op === size) break;
    out[op++] = prev = (dest >>> 24) & 255;
  }
  return out;
}

function delta(props: Uint8Array, buf: Uint8Array): Uint8Array {
  const dist = (props[0] ?? 0) + 1;
  for (let i = dist; i < buf.length; i++) buf[i] = (buf[i] + buf[i - dist]) & 255;
  return buf;
}

// ------------------------------------------------------------------ headers
interface Coder { id: string; ins: number; outs: number; props: Uint8Array }
interface Folder {
  coders: Coder[];
  bind: { in: number; out: number }[];
  packed: number[];          // the folder's in streams fed straight from packed streams
  sizes: number[];           // every out stream's size
  crc?: number;
}
interface Streams {
  packPos: number;
  packSizes: number[];
  folders: Folder[];
  /** per folder: its files' sizes and CRCs */
  subSizes: number[][];
  subCrcs: (number | undefined)[][];
}

const K = { End: 0, Header: 1, ArchiveProps: 2, AddStreams: 3, MainStreams: 4, Files: 5, PackInfo: 6, UnpackInfo: 7, SubStreams: 8, Size: 9, CRC: 10, Folder: 11, CodersUnpackSize: 12, NumUnpackStream: 13, EmptyStream: 14, EmptyFile: 15, Name: 17, MTime: 20, Attributes: 21, EncodedHeader: 23, Dummy: 25 };

class Reader {
  constructor(public b: Uint8Array, public p = 0, public end = b.length) {}
  byte(): number { if (this.p >= this.end) throw new Error('damaged 7z header'); return this.b[this.p++]; }
  num(): number {
    const first = this.byte();
    let mask = 0x80, v = 0;
    for (let i = 0; i < 8; i++) {
      if ((first & mask) === 0) return v + (first & (mask - 1)) * 2 ** (8 * i);
      v += this.byte() * 2 ** (8 * i);
      mask >>>= 1;
    }
    return v;
  }
  u32(): number { const v = this.b[this.p] | (this.b[this.p + 1] << 8) | (this.b[this.p + 2] << 16) | (this.b[this.p + 3] << 24); this.p += 4; return v >>> 0; }
  bits(n: number): boolean[] {
    const r: boolean[] = [];
    let m = 0, v = 0;
    for (let i = 0; i < n; i++) { if (!m) { v = this.byte(); m = 0x80; } r.push(!!(v & m)); m >>>= 1; }
    return r;
  }
  defined(n: number): boolean[] { return this.byte() ? new Array<boolean>(n).fill(true) : this.bits(n); }
  crcs(n: number): (number | undefined)[] { const d = this.defined(n); return d.map((x) => (x ? this.u32() : undefined)); }
  skip(n: number): void { this.p += n; }
}

function readFolder(r: Reader): Folder {
  const coders: Coder[] = [];
  const n = r.num();
  for (let i = 0; i < n; i++) {
    const f = r.byte();
    if (f & 0x80) throw new Error('7z coders with alternative methods are not supported');
    let id = '';
    for (let k = 0; k < (f & 15); k++) id += r.byte().toString(16).padStart(2, '0');
    const ins = f & 0x10 ? r.num() : 1, outs = f & 0x10 ? r.num() : 1;
    let props = new Uint8Array(0);
    if (f & 0x20) { const s = r.num(); props = r.b.slice(r.p, r.p + s); r.skip(s); }
    coders.push({ id, ins, outs, props });
  }
  const totalOut = coders.reduce((a, c) => a + c.outs, 0), totalIn = coders.reduce((a, c) => a + c.ins, 0);
  const bind: { in: number; out: number }[] = [];
  for (let i = 0; i < totalOut - 1; i++) bind.push({ in: r.num(), out: r.num() });
  const packed: number[] = [];
  const np = totalIn - bind.length;
  if (np === 1) { for (let i = 0; i < totalIn; i++) if (!bind.some((b) => b.in === i)) { packed.push(i); break; } }
  else for (let i = 0; i < np; i++) packed.push(r.num());
  return { coders, bind, packed, sizes: [] };
}

function readStreams(r: Reader): Streams {
  const s: Streams = { packPos: 0, packSizes: [], folders: [], subSizes: [], subCrcs: [] };
  let t = r.num();
  if (t === K.PackInfo) {
    s.packPos = r.num();
    const n = r.num();
    for (;;) {
      t = r.num();
      if (t === K.End) break;
      if (t === K.Size) for (let i = 0; i < n; i++) s.packSizes.push(r.num());
      else if (t === K.CRC) r.crcs(n);
      else throw new Error('damaged 7z header');
    }
    t = r.num();
  }
  if (t === K.UnpackInfo) {
    if (r.num() !== K.Folder) throw new Error('damaged 7z header');
    const n = r.num();
    if (r.byte() !== 0) throw new Error('7z headers kept elsewhere are not supported');
    for (let i = 0; i < n; i++) s.folders.push(readFolder(r));
    if (r.num() !== K.CodersUnpackSize) throw new Error('damaged 7z header');
    for (const f of s.folders) { const outs = f.coders.reduce((a, c) => a + c.outs, 0); for (let i = 0; i < outs; i++) f.sizes.push(r.num()); }
    for (;;) {
      t = r.num();
      if (t === K.End) break;
      if (t === K.CRC) r.crcs(n).forEach((c, i) => { s.folders[i].crc = c; });
      else throw new Error('damaged 7z header');
    }
    t = r.num();
  }
  // each folder one file unless its substreams say otherwise
  const counts = s.folders.map(() => 1);
  if (t === K.SubStreams) {
    t = r.num();
    if (t === K.NumUnpackStream) { for (let i = 0; i < counts.length; i++) counts[i] = r.num(); t = r.num(); }
    const haveSizes = t === K.Size;
    s.folders.forEach((f, i) => {
      const sizes: number[] = [];
      let sum = 0;
      if (counts[i]) {
        for (let k = 0; k < counts[i] - 1; k++) { const v = haveSizes ? r.num() : 0; sizes.push(v); sum += v; }
        sizes.push(folderSize(f) - sum);
      }
      s.subSizes.push(sizes);
    });
    if (haveSizes) t = r.num();
    // CRCs: of every file whose folder's CRC does not stand for it
    const need = s.folders.map((f, i) => (counts[i] === 1 && f.crc !== undefined ? 0 : counts[i]));
    s.subCrcs = s.folders.map((f, i) => (counts[i] === 1 && f.crc !== undefined ? [f.crc] : new Array<number | undefined>(counts[i]).fill(undefined)));
    for (;;) {
      if (t === K.End) break;
      if (t === K.CRC) {
        const all = r.crcs(need.reduce((a, b) => a + b, 0));
        let k = 0;
        s.folders.forEach((_, i) => { for (let j = 0; j < need[i]; j++) s.subCrcs[i][j] = all[k++]; });
      } else throw new Error('damaged 7z header');
      t = r.num();
    }
    t = r.num();
  } else {
    s.subSizes = s.folders.map((f) => [folderSize(f)]);
    s.subCrcs = s.folders.map((f) => [f.crc]);
  }
  if (t !== K.End) throw new Error('damaged 7z header');
  return s;
}

/** the folder's result: the out stream no coder takes in */
function mainOut(f: Folder): number {
  const total = f.coders.reduce((a, c) => a + c.outs, 0);
  for (let i = 0; i < total; i++) if (!f.bind.some((b) => b.out === i)) return i;
  throw new Error('damaged 7z header');
}
const folderSize = (f: Folder) => f.sizes[mainOut(f)];

const METHODS: Record<string, string> = { '030401': 'PPMd', '040202': 'BZip2', '040108': 'Deflate', '040109': 'Deflate64', '03030501': 'the ARM filter', '03030701': 'the ARM Thumb filter', '03030205': 'the PowerPC filter', '03030401': 'the IA-64 filter', '03030805': 'the SPARC filter', '0a': 'the ARM64 filter' };

/** unpacks folder `fi` of `s`, whose packed streams start at `base` in the archive */
function unpackFolder(arc: Uint8Array, s: Streams, fi: number): Uint8Array {
  const f = s.folders[fi];
  let packIndex = 0;
  for (let i = 0; i < fi; i++) packIndex += s.folders[i].packed.length;
  let at = 32 + s.packPos;
  for (let i = 0; i < packIndex; i++) at += s.packSizes[i];
  const packedIn = new Map<number, Uint8Array>();
  f.packed.forEach((inIndex, k) => {
    const n = s.packSizes[packIndex + k];
    if (at + n > arc.length) throw new Error('the 7z archive is cut short');
    packedIn.set(inIndex, arc.subarray(at, at + n));
    at += n;
  });
  const firstIn: number[] = [], firstOut: number[] = [];
  let ii = 0, oi = 0;
  for (const c of f.coders) { firstIn.push(ii); firstOut.push(oi); ii += c.ins; oi += c.outs; }
  const outOf = (out: number): Uint8Array => {
    const ci = firstOut.findIndex((o, k) => out >= o && out < o + f.coders[k].outs);
    const c = f.coders[ci];
    const ins: Uint8Array[] = [];
    for (let k = 0; k < c.ins; k++) {
      const inIndex = firstIn[ci] + k;
      const b = f.bind.find((x) => x.in === inIndex);
      const data = b ? outOf(b.out) : packedIn.get(inIndex);
      if (!data) throw new Error('damaged 7z header');
      ins.push(data);
    }
    const size = f.sizes[out];
    switch (c.id) {
      case '00': return ins[0].slice(0, size);
      case '030101': return lzma(c.props, ins[0], size);
      case '21': return lzma2(ins[0], size);
      case '03030103': return bcj(ins[0].slice(0, size));
      case '0303011b': return bcj2(ins[0], ins[1], ins[2], ins[3], size);
      case '03': return delta(c.props, ins[0].slice(0, size));
      case '06f10701': throw new Error('the archive is password-protected');
      default: throw new Error(`packed with ${METHODS[c.id] ?? `a method AMULET can't unpack (${c.id})`}`);
    }
  };
  const out = outOf(mainOut(f));
  if (f.crc !== undefined && crc32(out) !== f.crc) throw new Error('a 7z block fails its CRC check (damaged archive)');
  return out;
}

const utf16 = (b: Uint8Array, p: number, end: number): [string, number] => {
  let s = '';
  for (; p + 1 < end; p += 2) { const c = b[p] | (b[p + 1] << 8); if (!c) return [s, p + 2]; s += String.fromCharCode(c); }
  return [s, end];
};

/** A .7z's files and folders. Damaged data or a method it can't unpack: an error naming the file. */
export function unpackSevenZip(arc: Uint8Array): SevenZipEntry[] {
  if (!isSevenZip(arc)) throw new Error('not a 7z archive');
  const r0 = new Reader(arc, 12);
  const lo = r0.u32(), hi = r0.u32(), size = r0.u32() + r0.u32() * 2 ** 32, crc = r0.u32();
  const off = lo + hi * 2 ** 32;
  if (size === 0) return [];
  if (32 + off + size > arc.length) throw new Error('the 7z archive is cut short');
  let hdr = arc.subarray(32 + off, 32 + off + size);
  if (crc32(hdr) !== crc) throw new Error('the 7z header fails its CRC check (damaged archive)');
  // packed headers: a stream description of where the real header is
  for (;;) {
    const r = new Reader(hdr);
    const t = r.num();
    if (t === K.Header) break;
    if (t !== K.EncodedHeader) throw new Error('damaged 7z header');
    const s = readStreams(r);
    hdr = unpackFolder(arc, s, 0);
  }
  const r = new Reader(hdr, 1);
  let t = r.num();
  if (t === K.ArchiveProps) { for (;;) { const p = r.num(); if (p === K.End) break; r.skip(r.num()); } t = r.num(); }
  if (t === K.AddStreams) { readStreams(r); t = r.num(); }
  let s: Streams = { packPos: 0, packSizes: [], folders: [], subSizes: [], subCrcs: [] };
  if (t === K.MainStreams) { s = readStreams(r); t = r.num(); }
  if (t === K.End) return [];
  if (t !== K.Files) throw new Error('damaged 7z header');

  const n = r.num();
  let empty: boolean[] = new Array<boolean>(n).fill(false), emptyFile: boolean[] = [];
  const names: string[] = [], times: (Date | undefined)[] = new Array<Date | undefined>(n).fill(undefined), attrs: (number | undefined)[] = [];
  for (;;) {
    const p = r.num();
    if (p === K.End) break;
    const len = r.num();
    const sub = new Reader(r.b, r.p, r.p + len);
    r.skip(len);
    if (p === K.EmptyStream) empty = sub.bits(n);
    else if (p === K.EmptyFile) emptyFile = sub.bits(empty.filter(Boolean).length);
    else if (p === K.Name) {
      if (sub.byte() !== 0) throw new Error('7z names kept elsewhere are not supported');
      let q = sub.p;
      for (let i = 0; i < n; i++) { const [nm, next] = utf16(sub.b, q, sub.end); names.push(nm); q = next; }
    } else if (p === K.MTime) {
      const d = sub.defined(n);
      if (sub.byte() !== 0) throw new Error('7z times kept elsewhere are not supported');
      for (let i = 0; i < n; i++) if (d[i]) {
        const ft = sub.u32() + sub.u32() * 2 ** 32;   // 100 ns steps since 1601
        times[i] = new Date(ft / 10000 - 11644473600000);
      }
    } else if (p === K.Attributes) {
      const d = sub.defined(n);
      if (sub.byte() !== 0) throw new Error('7z attributes kept elsewhere are not supported');
      for (let i = 0; i < n; i++) attrs[i] = d[i] ? sub.u32() : undefined;
    }
  }

  const out: SevenZipEntry[] = [];
  let fi = 0, si = 0, ei = 0, block: Uint8Array | null = null, blockAt = 0;
  const now = new Date();
  for (let i = 0; i < n; i++) {
    const path = (names[i] ?? `file${i}`).replace(/\\/g, '/');
    const date = times[i] ?? now;
    if (empty[i]) {
      const isFile = emptyFile[ei++] ?? false;
      const dir = !isFile || ((attrs[i] ?? 0) & 0x10) !== 0;
      out.push({ path, data: dir ? null : new Uint8Array(0), date });
      continue;
    }
    // the next file of the solid block (folders holding no files skipped)
    while (fi < s.folders.length && si >= s.subSizes[fi].length) { fi++; si = 0; block = null; }
    if (fi >= s.folders.length) throw new Error('damaged 7z header (more files than data)');
    if (!block) {
      try { block = unpackFolder(arc, s, fi); } catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
      blockAt = 0;
    }
    const len = s.subSizes[fi][si];
    const data = block.slice(blockAt, blockAt + len);
    blockAt += len;
    const want = s.subCrcs[fi]?.[si];
    si++;
    if (want !== undefined && crc32(data) !== want) throw new Error(`${path} fails its CRC check (damaged archive)`);
    out.push({ path, data, date });
  }
  return out;
}
