// Raw DEFLATE (RFC 1951) decoder: what zip archives pack their files with.
// Pure TypeScript, no Node / DOM, synchronous.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** canonical Huffman code: counts per length and symbols in code order */
interface Huff { count: Uint16Array; symbol: Uint16Array }

function huff(lengths: ArrayLike<number>, n: number): Huff {
  const count = new Uint16Array(16), offs = new Uint16Array(16), symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + count[i - 1];
  for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
  return { count, symbol };
}

const FIXED_LIT = (() => { const l = new Uint8Array(288); l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288); return huff(l, 288); })();
const FIXED_DIST = huff(new Uint8Array(30).fill(5), 30);

/** unpacks raw deflate data; `size` (when known) sizes the output up front */
export function inflateRaw(src: Uint8Array, size = 0): Uint8Array {
  let out = new Uint8Array(Math.max(size, src.length * 4, 1024));
  let op = 0, ip = 0, bitBuf = 0, bitCnt = 0;
  const need = (n: number) => {
    while (op + n > out.length) { const o = new Uint8Array(out.length * 2); o.set(out); out = o; }
  };
  const bits = (n: number): number => {
    while (bitCnt < n) {
      if (ip >= src.length) throw new Error('packed data ends early');
      bitBuf |= src[ip++] << bitCnt; bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n; bitCnt -= n;
    return v;
  };
  const decode = (h: Huff): number => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbol[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('damaged deflate data');
  };
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0; // to a byte boundary
      if (ip + 4 > src.length) throw new Error('packed data ends early');
      const len = src[ip] | (src[ip + 1] << 8);
      ip += 4;
      if (ip + len > src.length) throw new Error('packed data ends early');
      need(len);
      out.set(src.subarray(ip, ip + len), op);
      ip += len; op += len;
      continue;
    }
    if (type === 3) throw new Error('damaged deflate data');
    let lit = FIXED_LIT, dist = FIXED_DIST;
    if (type === 2) {
      const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < ncode; i++) cl[CL_ORDER[i]] = bits(3);
      const clh = huff(cl, 19);
      const lens = new Uint8Array(nlen + ndist);
      for (let i = 0; i < nlen + ndist;) {
        const s = decode(clh);
        if (s < 16) { lens[i++] = s; continue; }
        let rep = 0, v = 0;
        if (s === 16) { if (!i) throw new Error('damaged deflate data'); v = lens[i - 1]; rep = 3 + bits(2); }
        else if (s === 17) rep = 3 + bits(3);
        else rep = 11 + bits(7);
        if (i + rep > nlen + ndist) throw new Error('damaged deflate data');
        while (rep--) lens[i++] = v;
      }
      lit = huff(lens, nlen);
      dist = huff(lens.subarray(nlen), ndist);
    }
    for (;;) {
      const s = decode(lit);
      if (s < 256) { need(1); out[op++] = s; continue; }
      if (s === 256) break;
      const li = s - 257;
      if (li >= 29) throw new Error('damaged deflate data');
      const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
      const di = decode(dist);
      if (di >= 30) throw new Error('damaged deflate data');
      const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
      if (d > op) throw new Error('damaged deflate data');
      need(len);
      for (let k = 0; k < len; k++, op++) out[op] = out[op - d];
    }
  }
  return out.subarray(0, op);
}
