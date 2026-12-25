// An ARM Cortex-M7 (ARMv7E-M: Thumb-2, DSP instructions, FPv5 single and double precision) as the
// Teensy 4.1 on a TeensyROM+ has, for programs that run on the cartridge (.mpe). User code only: no
// interrupts, no MPU, and memory faults are errors (ArmFault), not exceptions the program can handle.
//
// Written from the ARMv7-M Architecture Reference Manual. Each instruction is decoded once, into the
// tables op / rd / rn / rm / ra / imm / ext (one entry per halfword of the code memory), and run()
// works from those. IT blocks are decoded into a condition on each instruction.
//
// Memory: ITCM $00000000 (256 KB), DTCM $20000000 (512 KB), RAM2 $20200000 (512 KB). Pure TypeScript.

export const ITCM = 0, DTCM = 0x20000000, RAM2 = 0x20200000;
const ITCM_SIZE = 0x40000, RAM_SIZE = 0x80000, DTCM_AT = ITCM_SIZE, RAM2_AT = DTCM_AT + RAM_SIZE;

export class ArmFault extends Error { constructor(message: string, readonly pc: number) { super(`${message} (ARM code at $${(pc >>> 0).toString(16)})`); } }

/** a function pointer the program can call: `host[k]` is at HOST_CODE + 2 * k (+ 1, as Thumb addresses have) */
export const HOST_CODE = 0x1000, HOST_SLOTS = 256;
const RETURN = HOST_CODE - 0x10; // where a call from outside returns to

const PAGE = 4096;
const NOWHERE = 16, ZERO = 17; // two more registers: writes that go nowhere, and always 0
const AL = 14;

const enum O {
  NONE, NOP, HOST, EXIT, UNDEF,
  MOVI, MOVR, MOVSI, ADDI, ADDR, ADDSI, ADDSR, SUBI, SUBR, SUBSI, SUBSR, CMPI, CMPR, ANDI, ANDR, ORRI, ORRR, EORR,
  LSLI, LSRI, ASRI, LSLSI, LSRSI, ASRSI, MUL, MLA, MLS, MOVT, UBFX, SBFX, BFI, UXTB, UXTH, SXTB, SXTH,
  DPI, DPR, SHR, MULS,
  B, BL, BLX, BX, CBZ, CBNZ, MOVPC, ADDPC, TBB, TBH, LDRPC,
  LDR, LDRB, LDRH, LDRSB, LDRSH, STR, STRB, STRH,
  LDRX, LDRBX, LDRHX, LDRSBX, LDRSHX, STRX, STRBX, STRHX,
  LSW, LDRD, STRD, LDM, STM, UMULL, SMULL, UMLAL, SMLAL, SDIV, UDIV,
  VLDRS, VLDRD, VSTRS, VSTRD, VADDS, VSUBS, VMULS, VMOVS, VMOVRS, VMOVSR,
  SLOW, // everything from here on is in slow()
  UMAAL, SMULXY, SMULWY, SMLAXY, SMLAWY, SMLALXY, SMUAD, SMUSD, SMLAD, SMLSD, SMLALD, SMLSLD, SMMUL, SMMLA, SMMLS, USAD8, USADA8,
  EXTA, EXTA16, PAR, SEL, QADD, QSUB, QDADD, QDSUB, CLZ, REV, REV16, REVSH, RBIT, SSAT, USAT, SSAT16, USAT16, PKH,
  MRS, MSR, STREX, LDRSWB,
  VLDM, VSTM, VMOV2, VMOVDX, VMRS, VMSR, FP3, FP2, FPIMM, VSEL, VMINMAX, VRINT, VCVTM, VCVTFIX,
}
// data processing, as the 4-bit field in the instructions has them
const AND = 0, BIC = 1, ORR = 2, ORN = 3, EOR = 4, ADD = 8, ADC = 10, SBC = 11, SUB = 13, RSB = 14;
// kinds of three-operand floating point instruction
const enum F { MLA, MLS, NMLS, NMLA, MUL, NMUL, ADD, SUB, DIV, FNMS, FNMA, FMA, FMS }
const enum G { MOV, ABS, NEG, SQRT, CMP, CMP0, RINTR, RINTZ, RINTX, CVTDS, U2F, S2F, F2U, F2S, F2UR, F2SR, H2F, F2H }

const HALF = 1 << 16;

export class ArmCpu {
  readonly buffer = new ArrayBuffer(ITCM_SIZE + RAM_SIZE * 2);
  readonly u8 = new Uint8Array(this.buffer);
  private readonly i8 = new Int8Array(this.buffer);
  private readonly u16 = new Uint16Array(this.buffer);
  private readonly i16 = new Int16Array(this.buffer);
  private readonly i32 = new Int32Array(this.buffer);
  readonly r = new Int32Array(18);
  private readonly fbuf = new ArrayBuffer(128);
  readonly s = new Float32Array(this.fbuf);
  readonly si = new Int32Array(this.fbuf);
  readonly d = new Float64Array(this.fbuf);
  /** flags: N is the sign of n, Z is z being 0 */
  private n = 0; private z = 1; private c = 0; private v = 0; private q = 0; private ge = 0;
  private fn = 0; private fz = 0; private fc = 0; private fv = 0; private fpscr = 0;
  private sc = 0; // the shifter's carry out
  /** instructions done since the start */
  count = 0;
  /** what the program's calls to HOST_CODE do; the result goes in R0 */
  host: ((cpu: ArmCpu) => number | void)[] = [];
  /** code that may run, and can't be written */
  private lo = 0; private hi = 0;

  private op = new Uint8Array(ITCM_SIZE / 2);
  private len = new Uint8Array(ITCM_SIZE / 2);
  private cond = new Uint8Array(ITCM_SIZE / 2);
  private rd = new Uint8Array(ITCM_SIZE / 2);
  private rn = new Uint8Array(ITCM_SIZE / 2);
  private rm = new Uint8Array(ITCM_SIZE / 2);
  private ra = new Uint8Array(ITCM_SIZE / 2);
  private imm = new Int32Array(ITCM_SIZE / 2);
  private ext = new Int32Array(ITCM_SIZE / 2);

  constructor() {
    for (let k = 0; k < HOST_SLOTS; k++) { const i = (HOST_CODE >> 1) + k; this.op[i] = O.HOST; this.imm[i] = k; this.cond[i] = AL; this.len[i] = 2; }
    this.op[RETURN >> 1] = O.EXIT; this.cond[RETURN >> 1] = AL;
  }

  /** Put code in place; it's the only memory that can run, and the program can't change it. */
  loadCode(at: number, code: Uint8Array): void {
    this.lo = at; this.hi = at + code.length;
    this.u8.set(code, at);
    this.op.fill(0, at >> 1, (this.hi + 1) >> 1);
  }

  // ------------------------------------------------------------ memory
  /** Where an address is in the buffer. */
  private at(a: number): number {
    const p = a >>> 19;
    if (p === 0x400) return DTCM_AT + (a & 0x7ffff);
    if (p === 0x404) return RAM2_AT + (a & 0x7ffff);
    if (a >>> 18 === 0) return a;
    throw new ArmFault(`No memory at $${(a >>> 0).toString(16)}`, this.r[15] - 4);
  }
  private wat(a: number): number {
    const p = a >>> 19;
    if (p === 0x400) return DTCM_AT + (a & 0x7ffff);
    if (p === 0x404) return RAM2_AT + (a & 0x7ffff);
    throw new ArmFault(`Can't write to $${(a >>> 0).toString(16)}`, this.r[15] - 4);
  }
  ld32(a: number): number { const p = this.at(a); return p & 3 ? this.unaligned(a) : this.i32[p >> 2]; }
  private unaligned(a: number): number { return this.u8[this.at(a)] | this.u8[this.at(a + 1 | 0)] << 8 | this.u8[this.at(a + 2 | 0)] << 16 | this.u8[this.at(a + 3 | 0)] << 24; }
  ld16(a: number): number { const p = this.at(a); return p & 1 ? this.u8[p] | this.u8[this.at(a + 1 | 0)] << 8 : this.u16[p >> 1]; }
  private lds16(a: number): number { const p = this.at(a); return p & 1 ? this.ld16(a) << 16 >> 16 : this.i16[p >> 1]; }
  ld8(a: number): number { return this.u8[this.at(a)]; }
  private lds8(a: number): number { return this.i8[this.at(a)]; }
  st32(a: number, v: number): void {
    const p = this.wat(a);
    if (p & 3) { this.u8[p] = v; this.u8[this.wat(a + 1 | 0)] = v >> 8; this.u8[this.wat(a + 2 | 0)] = v >> 16; this.u8[this.wat(a + 3 | 0)] = v >> 24; } else this.i32[p >> 2] = v;
  }
  st16(a: number, v: number): void { const p = this.wat(a); if (p & 1) { this.u8[p] = v; this.u8[this.wat(a + 1 | 0)] = v >> 8; } else this.u16[p >> 1] = v; }
  st8(a: number, v: number): void { this.u8[this.wat(a)] = v; }
  /** A piece of the program's memory, to read or to fill. */
  view(a: number, n: number, write = false): Uint8Array {
    if (!n) return this.u8.subarray(0, 0);
    const p = write ? this.wat(a) : this.at(a), e = write ? this.wat(a + n - 1 | 0) : this.at(a + n - 1 | 0);
    if (n < 0 || e !== p + n - 1) throw new ArmFault(`No memory at $${(a >>> 0).toString(16)}, ${n} bytes`, this.r[15] - 4);
    return this.u8.subarray(p, p + n);
  }
  /** Text up to its 0. */
  text(a: number, max = 384): string { let s = ''; for (let i = 0; i < max; i++) { const c = this.ld8(a + i | 0); if (!c) return s; s += String.fromCharCode(c); } return s; }

  // ------------------------------------------------------------ flags and shifts
  private cc(c: number): boolean {
    let t: boolean;
    switch (c >> 1) {
      case 0: t = this.z === 0; break;
      case 1: t = this.c !== 0; break;
      case 2: t = this.n < 0; break;
      case 3: t = this.v !== 0; break;
      case 4: t = this.c !== 0 && this.z !== 0; break;
      case 5: t = (this.n < 0) === (this.v !== 0); break;
      case 6: t = this.z !== 0 && (this.n < 0) === (this.v !== 0); break;
      default: return true;
    }
    return c & 1 ? !t : t;
  }
  private adds(a: number, b: number, ci: number): number {
    const r = a + b + ci | 0;
    this.c = (a >>> 0) + (b >>> 0) + ci > 0xffffffff ? 1 : 0;
    this.v = ((a ^ r) & (b ^ r)) >>> 31;
    this.n = this.z = r;
    return r;
  }
  /** Shift by 0 to 255; the carry out goes in sc. Types: 0 LSL, 1 LSR, 2 ASR, 3 ROR. */
  private shift(t: number, v: number, n: number): number {
    if (n === 0) { this.sc = this.c; return v; }
    switch (t) {
      case 0: if (n > 32) { this.sc = 0; return 0; } this.sc = v >>> (32 - n) & 1; return n === 32 ? 0 : v << n;
      case 1: if (n > 32) { this.sc = 0; return 0; } this.sc = v >>> (n - 1) & 1; return n === 32 ? 0 : v >>> n | 0;
      case 2: if (n >= 32) { this.sc = v >>> 31; return v >> 31; } this.sc = v >>> (n - 1) & 1; return v >> n;
      default: { n &= 31; const r = n ? v >>> n | v << (32 - n) : v; this.sc = r >>> 31; return r; }
    }
  }
  /** A data processing instruction on a and b, any kind; the shifter's carry is in sc. */
  private dp(kind: number, a: number, b: number, s: number): number {
    let r: number;
    switch (kind) {
      case AND: r = a & b; break;
      case BIC: r = a & ~b; break;
      case ORR: r = a | b; break;
      case ORN: r = a | ~b; break;
      case EOR: r = a ^ b; break;
      case ADD: return s ? this.adds(a, b, 0) : a + b | 0;
      case ADC: return s ? this.adds(a, b, this.c) : a + b + this.c | 0;
      case SBC: return s ? this.adds(a, ~b, this.c) : a + ~b + this.c | 0;
      case SUB: return s ? this.adds(a, ~b, 1) : a - b | 0;
      default: return s ? this.adds(b, ~a, 1) : b - a | 0; // RSB
    }
    if (s) { this.n = this.z = r; this.c = this.sc; }
    return r;
  }
  private umulh(a: number, b: number): number {
    const a0 = a & 0xffff, a1 = a >>> 16, b0 = b & 0xffff, b1 = b >>> 16;
    const w = a1 * b0 + (a0 * b0 >>> 16), k = a0 * b1 + (w & 0xffff);
    return a1 * b1 + (w >>> 16) + (k >>> 16) | 0;
  }
  private smulh(a: number, b: number): number { return this.umulh(a, b) - (a < 0 ? b : 0) - (b < 0 ? a : 0) | 0; }

  // ------------------------------------------------------------ running
  /**
   * Call a function of the program's (or a host function) with up to four arguments; returns R0.
   * budget: how many instructions it may take before it counts as stuck.
   */
  call(fn: number, args: number[] = [], budget = 300e6): number {
    const r = this.r, lr = r[14], pc = r[15];
    for (let i = 0; i < args.length; i++) r[i] = args[i];
    r[14] = RETURN | 1;
    if (!(fn & 1)) throw new ArmFault('Not Thumb code', fn);
    this.run(fn & ~1, budget);
    r[14] = lr; r[15] = pc;
    return r[0];
  }

  private run(pc: number, budget: number): void {
    const { r, op, len, cond, rd, rn, rm, ra, imm, ext, s } = this;
    let left = budget;
    r[ZERO] = 0;
    for (;;) {
      const i = pc >>> 1;
      let o = op[i];
      if (!o) { this.decode(pc); o = op[i]; }
      if (--left < 0) { this.count += budget; throw new ArmFault('The program is stuck', pc); }
      if (cond[i] !== AL && !this.cc(cond[i])) { pc += len[i]; continue; }
      r[15] = pc + 4;
      switch (o) {
        case O.NOP: break;
        case O.HOST: {
          const f = this.host[imm[i]];
          if (!f) throw new ArmFault(`A service that isn't there (${imm[i]})`, r[14]);
          // calls back into the program count too
          this.count += budget - left; budget = left;
          const lr = r[14], v = f(this);
          r[0] = v === undefined ? 0 : v;
          if (!(lr & 1)) throw new ArmFault('Return to code that isn\'t Thumb', lr);
          pc = lr & ~1; continue;
        }
        case O.EXIT: this.count += budget - left; return;

        case O.MOVI: r[rd[i]] = imm[i]; break;
        case O.MOVR: r[rd[i]] = r[rm[i]]; break;
        case O.MOVSI: r[rd[i]] = this.n = this.z = imm[i]; break;
        case O.ADDI: r[rd[i]] = r[rn[i]] + imm[i]; break;
        case O.ADDR: r[rd[i]] = r[rn[i]] + (r[rm[i]] << imm[i]); break;
        case O.ADDSI: r[rd[i]] = this.adds(r[rn[i]], imm[i], 0); break;
        case O.ADDSR: r[rd[i]] = this.adds(r[rn[i]], r[rm[i]], 0); break;
        case O.SUBI: r[rd[i]] = r[rn[i]] - imm[i]; break;
        case O.SUBR: r[rd[i]] = r[rn[i]] - (r[rm[i]] << imm[i]); break;
        case O.SUBSI: r[rd[i]] = this.adds(r[rn[i]], ~imm[i], 1); break;
        case O.SUBSR: r[rd[i]] = this.adds(r[rn[i]], ~r[rm[i]], 1); break;
        case O.CMPI: this.adds(r[rn[i]], ~imm[i], 1); break;
        case O.CMPR: this.adds(r[rn[i]], ~r[rm[i]], 1); break;
        case O.ANDI: r[rd[i]] = r[rn[i]] & imm[i]; break;
        case O.ANDR: r[rd[i]] = r[rn[i]] & r[rm[i]] << imm[i]; break;
        case O.ORRI: r[rd[i]] = r[rn[i]] | imm[i]; break;
        case O.ORRR: r[rd[i]] = r[rn[i]] | r[rm[i]] << imm[i]; break;
        case O.EORR: r[rd[i]] = r[rn[i]] ^ r[rm[i]] << imm[i]; break;
        case O.LSLI: r[rd[i]] = r[rm[i]] << imm[i]; break;
        case O.LSRI: r[rd[i]] = r[rm[i]] >>> imm[i]; break;
        case O.ASRI: r[rd[i]] = r[rm[i]] >> imm[i]; break;
        case O.LSLSI: { const v = r[rm[i]], k = imm[i]; this.c = v >>> (32 - k) & 1; r[rd[i]] = this.n = this.z = v << k; break; }
        case O.LSRSI: { const v = r[rm[i]], k = imm[i]; this.c = v >>> (k - 1) & 1; r[rd[i]] = this.n = this.z = v >>> k | 0; break; }
        case O.ASRSI: { const v = r[rm[i]], k = imm[i]; this.c = v >>> (k - 1) & 1; r[rd[i]] = this.n = this.z = v >> k; break; }
        case O.MUL: r[rd[i]] = Math.imul(r[rn[i]], r[rm[i]]); break;
        case O.MULS: r[rd[i]] = this.n = this.z = Math.imul(r[rn[i]], r[rm[i]]); break;
        case O.MLA: r[rd[i]] = r[ra[i]] + Math.imul(r[rn[i]], r[rm[i]]); break;
        case O.MLS: r[rd[i]] = r[ra[i]] - Math.imul(r[rn[i]], r[rm[i]]); break;
        case O.MOVT: r[rd[i]] = r[rd[i]] & 0xffff | imm[i]; break;
        case O.UBFX: r[rd[i]] = r[rn[i]] >>> imm[i] & ext[i]; break;
        case O.SBFX: r[rd[i]] = r[rn[i]] << imm[i] >> ext[i]; break;
        case O.BFI: r[rd[i]] = r[rd[i]] & ~ext[i] | r[rn[i]] << imm[i] & ext[i]; break;
        case O.UXTB: r[rd[i]] = r[rm[i]] >>> imm[i] & 0xff; break;
        case O.UXTH: r[rd[i]] = r[rm[i]] >>> imm[i] & 0xffff; break;
        case O.SXTB: r[rd[i]] = r[rm[i]] >>> imm[i] << 24 >> 24; break;
        case O.SXTH: r[rd[i]] = r[rm[i]] >>> imm[i] << 16 >> 16; break;
        case O.DPI: { const e = ext[i]; this.sc = e & 64 ? e >> 7 & 1 : this.c; r[rd[i]] = this.dp(e & 15, r[rn[i]], imm[i], e & 16); break; }
        case O.DPR: {
          const e = ext[i], v = r[rm[i]], b = e & 128 ? (this.sc = v & 1, v >>> 1 | this.c << 31) : this.shift(e >> 5 & 3, v, imm[i]);
          r[rd[i]] = this.dp(e & 15, r[rn[i]], b, e & 16); break;
        }
        case O.SHR: { const v = this.shift(imm[i], r[rn[i]], r[rm[i]] & 0xff); r[rd[i]] = v; if (ext[i]) { this.n = this.z = v; this.c = this.sc; } break; }

        case O.B: pc = imm[i]; continue;
        case O.BL: r[14] = pc + 4 | 1; pc = imm[i]; continue;
        case O.BLX: { const t = r[rm[i]]; r[14] = pc + 2 | 1; if (!(t & 1)) throw new ArmFault('Call to code that isn\'t Thumb', pc); pc = t & ~1; continue; }
        case O.BX: { const t = r[rm[i]]; if (!(t & 1)) throw new ArmFault('Jump to code that isn\'t Thumb', pc); pc = t & ~1; continue; }
        case O.CBZ: if (r[rn[i]] === 0) { pc = imm[i]; continue; } break;
        case O.CBNZ: if (r[rn[i]] !== 0) { pc = imm[i]; continue; } break;
        case O.MOVPC: pc = r[rm[i]] & ~1; continue;
        case O.ADDPC: pc = r[15] + r[rm[i]] & ~1; continue;
        case O.TBB: pc = pc + 4 + 2 * this.ld8(r[rn[i]] + r[rm[i]] | 0); continue;
        case O.TBH: pc = pc + 4 + 2 * this.ld16(r[rn[i]] + (r[rm[i]] << 1) | 0); continue;
        case O.LDRPC: { // rn + (rm << imm) + ext; ra: 1 = write the address back, 2 = the offset comes after
          const b = r[rn[i]], a = b + (r[rm[i]] << imm[i]) + ext[i] | 0, t = this.ld32(ra[i] & 2 ? b : a);
          if (ra[i] & 1) r[rn[i]] = a;
          if (!(t & 1)) throw new ArmFault('Jump to code that isn\'t Thumb', pc);
          pc = t & ~1; continue;
        }

        case O.LDR: r[rd[i]] = this.ld32(r[rn[i]] + imm[i] | 0); break;
        case O.LDRB: r[rd[i]] = this.ld8(r[rn[i]] + imm[i] | 0); break;
        case O.LDRH: r[rd[i]] = this.ld16(r[rn[i]] + imm[i] | 0); break;
        case O.LDRSB: r[rd[i]] = this.lds8(r[rn[i]] + imm[i] | 0); break;
        case O.LDRSH: r[rd[i]] = this.lds16(r[rn[i]] + imm[i] | 0); break;
        case O.STR: this.st32(r[rn[i]] + imm[i] | 0, r[rd[i]]); break;
        case O.STRB: this.st8(r[rn[i]] + imm[i] | 0, r[rd[i]]); break;
        case O.STRH: this.st16(r[rn[i]] + imm[i] | 0, r[rd[i]]); break;
        case O.LDRX: r[rd[i]] = this.ld32(r[rn[i]] + (r[rm[i]] << imm[i]) | 0); break;
        case O.LDRBX: r[rd[i]] = this.ld8(r[rn[i]] + (r[rm[i]] << imm[i]) | 0); break;
        case O.LDRHX: r[rd[i]] = this.ld16(r[rn[i]] + (r[rm[i]] << imm[i]) | 0); break;
        case O.LDRSBX: r[rd[i]] = this.lds8(r[rn[i]] + (r[rm[i]] << imm[i]) | 0); break;
        case O.LDRSHX: r[rd[i]] = this.lds16(r[rn[i]] + (r[rm[i]] << imm[i]) | 0); break;
        case O.STRX: this.st32(r[rn[i]] + (r[rm[i]] << imm[i]) | 0, r[rd[i]]); break;
        case O.STRBX: this.st8(r[rn[i]] + (r[rm[i]] << imm[i]) | 0, r[rd[i]]); break;
        case O.STRHX: this.st16(r[rn[i]] + (r[rm[i]] << imm[i]) | 0, r[rd[i]]); break;
        case O.LSW: { // with writeback. ext: the plain instruction; ra: 2 = the offset comes after
          const b = r[rn[i]], a2 = b + imm[i] | 0, a = ra[i] & 2 ? b : a2;
          switch (ext[i]) {
            case O.LDR: { const v = this.ld32(a); r[rn[i]] = a2; r[rd[i]] = v; break; }
            case O.LDRB: { const v = this.ld8(a); r[rn[i]] = a2; r[rd[i]] = v; break; }
            case O.LDRH: { const v = this.ld16(a); r[rn[i]] = a2; r[rd[i]] = v; break; }
            case O.LDRSB: { const v = this.lds8(a); r[rn[i]] = a2; r[rd[i]] = v; break; }
            case O.LDRSH: { const v = this.lds16(a); r[rn[i]] = a2; r[rd[i]] = v; break; }
            case O.STR: this.st32(a, r[rd[i]]); r[rn[i]] = a2; break;
            case O.STRB: this.st8(a, r[rd[i]]); r[rn[i]] = a2; break;
            default: this.st16(a, r[rd[i]]); r[rn[i]] = a2;
          }
          break;
        }
        case O.LDRD: { // rd, rm; ext: 1 = write back, 2 = the offset comes after
          const b = r[rn[i]], a2 = b + imm[i] | 0, a = ext[i] & 2 ? b : a2, v = this.ld32(a), w = this.ld32(a + 4 | 0);
          if (ext[i] & 1) r[rn[i]] = a2;
          r[rd[i]] = v; r[rm[i]] = w; break;
        }
        case O.STRD: {
          const b = r[rn[i]], a2 = b + imm[i] | 0, a = ext[i] & 2 ? b : a2;
          this.st32(a, r[rd[i]]); this.st32(a + 4 | 0, r[rm[i]]);
          if (ext[i] & 1) r[rn[i]] = a2;
          break;
        }
        case O.LDM: { // imm: the registers; rm: how many; ext: 1 = write back, 2 = downwards
          const list = imm[i], n = rm[i] * 4, b = r[rn[i]], w = ext[i] & 2 ? b - n | 0 : b + n | 0;
          let a = ext[i] & 2 ? w : b;
          if (ext[i] & 1) r[rn[i]] = w;
          for (let k = 0; k < 15; k++) if (list >> k & 1) { r[k] = this.ld32(a); a = a + 4 | 0; }
          if (list & 0x8000) { const t = this.ld32(a); if (!(t & 1)) throw new ArmFault('Return to code that isn\'t Thumb', pc); pc = t & ~1; continue; }
          break;
        }
        case O.STM: {
          const list = imm[i], n = rm[i] * 4, b = r[rn[i]], w = ext[i] & 2 ? b - n | 0 : b + n | 0;
          let a = ext[i] & 2 ? w : b;
          for (let k = 0; k < 15; k++) if (list >> k & 1) { this.st32(a, r[k]); a = a + 4 | 0; }
          if (ext[i] & 1) r[rn[i]] = w;
          break;
        }
        // rd = low half, ra = high half
        case O.UMULL: { const a = r[rn[i]], b = r[rm[i]]; r[rd[i]] = Math.imul(a, b); r[ra[i]] = this.umulh(a, b); break; }
        case O.SMULL: { const a = r[rn[i]], b = r[rm[i]]; r[rd[i]] = Math.imul(a, b); r[ra[i]] = this.smulh(a, b); break; }
        case O.UMLAL: { const a = r[rn[i]], b = r[rm[i]]; this.add64(rd[i], ra[i], Math.imul(a, b), this.umulh(a, b)); break; }
        case O.SMLAL: { const a = r[rn[i]], b = r[rm[i]]; this.add64(rd[i], ra[i], Math.imul(a, b), this.smulh(a, b)); break; }
        case O.SDIV: { const b = r[rm[i]]; r[rd[i]] = b ? r[rn[i]] / b | 0 : 0; break; }
        case O.UDIV: { const b = r[rm[i]] >>> 0; r[rd[i]] = b ? (r[rn[i]] >>> 0) / b >>> 0 : 0; break; }

        case O.VLDRS: this.si[rd[i]] = this.ld32(r[rn[i]] + imm[i] | 0); break;
        case O.VSTRS: this.st32(r[rn[i]] + imm[i] | 0, this.si[rd[i]]); break;
        case O.VLDRD: { const a = r[rn[i]] + imm[i] | 0; this.si[rd[i] * 2] = this.ld32(a); this.si[rd[i] * 2 + 1] = this.ld32(a + 4 | 0); break; }
        case O.VSTRD: { const a = r[rn[i]] + imm[i] | 0; this.st32(a, this.si[rd[i] * 2]); this.st32(a + 4 | 0, this.si[rd[i] * 2 + 1]); break; }
        case O.VADDS: s[rd[i]] = s[rn[i]] + s[rm[i]]; break;
        case O.VSUBS: s[rd[i]] = s[rn[i]] - s[rm[i]]; break;
        case O.VMULS: s[rd[i]] = s[rn[i]] * s[rm[i]]; break;
        case O.VMOVS: this.si[rd[i]] = this.si[rm[i]]; break;
        case O.VMOVRS: r[rd[i]] = this.si[rm[i]]; break;
        case O.VMOVSR: this.si[rd[i]] = r[rm[i]]; break;
        default:
          if (!(o > O.SLOW)) throw new ArmFault(o === undefined ? 'No code there' : `An instruction this ARM doesn't have ($${(imm[i] >>> 0).toString(16)})`, pc);
          this.slow(o, i);
      }
      pc += len[i];
    }
  }

  private add64(lo: number, hi: number, l: number, h: number): void {
    const r = this.r, sum = (r[lo] >>> 0) + (l >>> 0);
    r[lo] = sum | 0; r[hi] = r[hi] + h + (sum > 0xffffffff ? 1 : 0) | 0;
  }
  private sat32(v: number): number { if (v > 0x7fffffff) { this.q = 1; return 0x7fffffff; } if (v < -0x80000000) { this.q = 1; return -0x80000000; } return v | 0; }
  private addQ(a: number, b: number): number { if (a + b !== (a + b | 0)) this.q = 1; return a + b | 0; }
  private half(v: number, top: number): number { return top ? v >> 16 : v << 16 >> 16; }

  /** Instructions compilers use less often. */
  private slow(o: number, i: number): void {
    const r = this.r, D = this.rd[i], a = r[this.rn[i]], b = r[this.rm[i]], c = r[this.ra[i]], im = this.imm[i], e = this.ext[i];
    switch (o) {
      case O.UMAAL: { const lo = Math.imul(a, b), hi = this.umulh(a, b), A = this.ra[i]; const s1 = (lo >>> 0) + (r[D] >>> 0) + (r[A] >>> 0); r[D] = s1 | 0; r[A] = hi + Math.floor(s1 / 4294967296) | 0; break; }
      case O.SMULXY: r[D] = Math.imul(this.half(a, e & 2), this.half(b, e & 1)); break;
      case O.SMLAXY: r[D] = this.addQ(Math.imul(this.half(a, e & 2), this.half(b, e & 1)), c); break;
      case O.SMULWY: r[D] = Math.floor(a * this.half(b, e & 1) / HALF); break;
      case O.SMLAWY: r[D] = this.addQ(Math.floor(a * this.half(b, e & 1) / HALF), c); break;
      case O.SMLALXY: { const p = Math.imul(this.half(a, e & 2), this.half(b, e & 1)); this.add64(D, this.ra[i], p, p >> 31); break; }
      case O.SMUAD: case O.SMLAD: case O.SMUSD: case O.SMLSD: case O.SMLALD: case O.SMLSLD: {
        const p = (a << 16 >> 16) * this.half(b, e & 1), q = (a >> 16) * this.half(b, e & 1 ? 0 : 1), sub = o === O.SMUSD || o === O.SMLSD || o === O.SMLSLD, t = sub ? p - q : p + q;
        if (o === O.SMLALD || o === O.SMLSLD) { this.add64(D, this.ra[i], t | 0, Math.floor(t / 4294967296)); break; }
        const v = o === O.SMLAD || o === O.SMLSD ? t + c : t;
        if (v !== (v | 0)) this.q = 1;
        r[D] = v; break;
      }
      case O.SMMUL: case O.SMMLA: case O.SMMLS: {
        const lo = Math.imul(a, b), hi = this.smulh(a, b), base = o === O.SMMUL ? 0 : c;
        if (o === O.SMMLS) { const l = -(lo >>> 0) + (e ? 0x80000000 : 0); r[D] = base - hi + Math.floor(l / 4294967296); } else r[D] = base + hi + (e && lo < 0 ? 1 : 0);
        break;
      }
      case O.USAD8: case O.USADA8: { let t = o === O.USADA8 ? c : 0; for (let k = 0; k < 32; k += 8) t += Math.abs((a >>> k & 255) - (b >>> k & 255)); r[D] = t; break; }
      case O.EXTA: { const v = im ? b >>> im | b << (32 - im) : b; r[D] = a + (e === 0 ? v << 16 >> 16 : e === 1 ? v & 0xffff : e === 4 ? v << 24 >> 24 : v & 0xff); break; }
      case O.EXTA16: { const v = im ? b >>> im | b << (32 - im) : b, u = e & 1, l = u ? v & 255 : v << 24 >> 24, h = u ? v >> 16 & 255 : v << 8 >> 24; r[D] = (a + l & 0xffff) | (a >> 16) + h << 16; break; }
      case O.PAR: r[D] = this.parallel(im, e, a, b); break;
      case O.SEL: { let v = 0; for (let k = 0; k < 4; k++) v |= (this.ge >> k & 1 ? a : b) & 255 << k * 8; r[D] = v; break; }
      case O.QADD: r[D] = this.sat32(b + a); break;
      case O.QSUB: r[D] = this.sat32(b - a); break;
      case O.QDADD: r[D] = this.sat32(b + this.sat32(a * 2)); break;
      case O.QDSUB: r[D] = this.sat32(b - this.sat32(a * 2)); break;
      case O.CLZ: r[D] = Math.clz32(b); break;
      case O.REV: r[D] = b << 24 | (b & 0xff00) << 8 | b >> 8 & 0xff00 | b >>> 24; break;
      case O.REV16: r[D] = (b & 0x00ff00ff) << 8 | b >>> 8 & 0x00ff00ff; break;
      case O.REVSH: r[D] = b << 24 >> 16 | b >> 8 & 0xff; break;
      case O.RBIT: { let v = b; v = v >>> 1 & 0x55555555 | (v & 0x55555555) << 1; v = v >>> 2 & 0x33333333 | (v & 0x33333333) << 2; v = v >>> 4 & 0x0f0f0f0f | (v & 0x0f0f0f0f) << 4; v = v >>> 8 & 0x00ff00ff | (v & 0x00ff00ff) << 8; r[D] = v >>> 16 | v << 16; break; }
      case O.SSAT: case O.USAT: {
        const v = e & 32 ? a >> (e & 31 || 31) : a << (e & 31), hi = o === O.SSAT ? 2 ** (im - 1) - 1 : 2 ** im - 1, lo = o === O.SSAT ? -(2 ** (im - 1)) : 0;
        if (v > hi || v < lo) this.q = 1;
        r[D] = v > hi ? hi : v < lo ? lo : v; break;
      }
      case O.SSAT16: case O.USAT16: {
        const hi = o === O.SSAT16 ? 2 ** (im - 1) - 1 : 2 ** im - 1, lo = o === O.SSAT16 ? -(2 ** (im - 1)) : 0;
        const f = (v: number) => { if (v > hi || v < lo) this.q = 1; return Math.max(lo, Math.min(hi, v)); };
        r[D] = f(a << 16 >> 16) & 0xffff | f(a >> 16) << 16; break;
      }
      case O.PKH: r[D] = e ? a & ~0xffff | (im ? b >> im : b >> 31) & 0xffff : a & 0xffff | b << im & ~0xffff; break;
      case O.MRS: r[D] = (this.n < 0 ? 1 << 31 : 0) | (this.z === 0 ? 1 << 30 : 0) | this.c << 29 | this.v << 28 | this.q << 27 | this.ge << 16; break;
      case O.MSR: if (e & 2) this.setFlags(a >>> 28), this.q = a >>> 27 & 1; if (e & 1) this.ge = a >>> 16 & 15; break;
      case O.STREX: if (e === 0) this.st32(a + im | 0, r[this.rm[i]]); else if (e === 1) this.st8(a, r[this.rm[i]]); else this.st16(a, r[this.rm[i]]); r[D] = 0; break;
      default: this.float(o, i);
    }
  }
  private setFlags(f: number): void { this.n = f & 8 ? -1 : 0; this.z = f & 4 ? 0 : 1; this.c = f >> 1 & 1; this.v = f & 1; }

  /** Adding and subtracting bytes and halfwords side by side. what: the sum's kind; how: 0 S, 1 Q, 2 SH, 4 U, 5 UQ, 6 UH. */
  private parallel(what: number, how: number, a: number, b: number): number {
    const u = how & 4, kind = how & 3, bytes = what === 0 || what === 4, bits = bytes ? 8 : 16, n = bytes ? 4 : 2, m = bytes ? 0xff : 0xffff;
    const get = (v: number, k: number) => { const x = v >>> k * bits & m; return u ? x : x << 32 - bits >> 32 - bits; };
    let out = 0, ge = 0;
    for (let k = 0; k < n; k++) {
      // 0 ADD8, 1 ADD16, 2 ASX (top adds, bottom subtracts, halves crossed), 4 SUB8, 5 SUB16, 6 SAX
      const x = get(a, k), y = get(b, what === 2 || what === 6 ? 1 - k : k);
      const sub = what >= 4 && what !== 6 || what === 2 && k === 0 || what === 6 && k === 1;
      let v = sub ? x - y : x + y;
      if (kind === 0) { if (u ? (sub ? v >= 0 : v > m) : v >= 0) ge |= bytes ? 1 << k : 3 << k * 2; } else if (kind === 1) { const hi = u ? m : m >> 1, lo = u ? 0 : -(m >> 1) - 1; v = v > hi ? hi : v < lo ? lo : v; } else v >>= 1;
      out |= (v & m) << k * bits;
    }
    if (kind === 0) this.ge = ge;
    return out;
  }

  // ------------------------------------------------------------ floating point
  private toInt(v: number, signed: boolean): number { return v !== v ? 0 : signed ? (v >= 2147483647 ? 0x7fffffff : v <= -2147483648 ? -0x80000000 : v | 0) : v >= 4294967295 ? -1 : v <= 0 ? 0 : v >>> 0 | 0; }
  private round(v: number, mode: number): number { // 0 nearest even, 1 up, 2 down, 3 to zero, 4 nearest, away from zero
    if (!Number.isFinite(v) || Math.abs(v) >= 4503599627370496) return v;
    let t: number;
    switch (mode) {
      case 1: t = Math.ceil(v); break;
      case 2: t = Math.floor(v); break;
      case 3: t = Math.trunc(v); break;
      default: { const f = Math.floor(v), d = v - f; t = d < 0.5 ? f : d > 0.5 ? f + 1 : mode === 4 ? (v < 0 ? f : f + 1) : f % 2 ? f + 1 : f; }
    }
    return t === 0 && (v < 0 || Object.is(v, -0)) ? -0 : t;
  }
  private compare(a: number, b: number): void {
    this.fn = a < b ? 1 : 0; this.fz = a === b ? 1 : 0; this.fc = a < b ? 0 : 1; this.fv = a !== a || b !== b ? 1 : 0;
  }

  private float(o: number, i: number): void {
    const { r, s, si, d } = this, D = this.rd[i], N = this.rn[i], M = this.rm[i], im = this.imm[i], e = this.ext[i], dbl = this.ra[i] === 1;
    const F: Float32Array | Float64Array = dbl ? d : s;
    switch (o) {
      case O.VLDM: case O.VSTM: { // D: first single register, M: how many words, e: 1 = write back, 2 = downwards
        const b = r[N], w = e & 2 ? b - im | 0 : b + im | 0;
        let a = e & 2 ? w : b;
        for (let k = 0; k < M; k++) { if (o === O.VLDM) si[D + k] = this.ld32(a); else this.st32(a, si[D + k]); a = a + 4 | 0; }
        if (e & 1) r[N] = w;
        break;
      }
      case O.VMOV2: if (e) { r[D] = si[M]; r[N] = si[M + 1]; } else { si[M] = r[D]; si[M + 1] = r[N]; } break;
      case O.VMRS: {
        const f = this.fn << 31 | this.fz << 30 | this.fc << 29 | this.fv << 28;
        if (D === 15) this.setFlags(f >>> 28); else r[D] = f | this.fpscr; break;
      }
      case O.VMSR: { const v = r[D]; this.fn = v >>> 31; this.fz = v >>> 30 & 1; this.fc = v >>> 29 & 1; this.fv = v >>> 28 & 1; this.fpscr = v & 0x0fffffff; break; }
      case O.FPIMM: if (dbl) { si[D * 2] = 0; si[D * 2 + 1] = im; } else si[D] = im; break;
      case O.VSEL: { const t = this.cc(e); if (dbl) { const k = (t ? N : M) * 2; const lo = si[k], hi = si[k + 1]; si[D * 2] = lo; si[D * 2 + 1] = hi; } else si[D] = si[t ? N : M]; break; }
      case O.VMINMAX: { const a = F[N], b = F[M]; F[D] = a !== a ? b : b !== b ? a : e ? Math.min(a, b) : Math.max(a, b); break; }
      case O.VRINT: F[D] = this.round(F[M], e); break;
      case O.VCVTM: si[D] = this.toInt(this.round(F[M], e & 7), !!(e & 8)); break;
      case O.VCVTFIX: { // e: 1 = to fixed point, 2 = unsigned, 4 = 16 bits
        const scale = 2 ** im;
        if (e & 1) {
          const v = F[D] * scale, hi = e & 4 ? (e & 2 ? 0xffff : 0x7fff) : e & 2 ? 0xffffffff : 0x7fffffff, lo = e & 2 ? 0 : -hi - 1;
          const t = v !== v ? 0 : Math.trunc(Math.max(lo, Math.min(hi, v)));
          if (dbl) { si[D * 2] = t; si[D * 2 + 1] = t < 0 ? -1 : 0; } else si[D] = t;
        } else {
          const v = si[dbl ? D * 2 : D];
          F[D] = (e & 4 ? (e & 2 ? v & 0xffff : v << 16 >> 16) : e & 2 ? v >>> 0 : v) / scale;
        }
        break;
      }
      case O.FP3: this.float3(e, F, D, N, M, dbl); break;
      case O.FP2: {
        switch (e) {
          case G.MOV: if (dbl) { si[D * 2] = si[M * 2]; si[D * 2 + 1] = si[M * 2 + 1]; } else si[D] = si[M]; break;
          case G.ABS: if (dbl) { si[D * 2] = si[M * 2]; si[D * 2 + 1] = si[M * 2 + 1] & 0x7fffffff; } else si[D] = si[M] & 0x7fffffff; break;
          case G.NEG: if (dbl) { si[D * 2] = si[M * 2]; si[D * 2 + 1] = si[M * 2 + 1] ^ 0x80000000; } else si[D] = si[M] ^ 0x80000000; break;
          case G.SQRT: F[D] = Math.sqrt(F[M]); break;
          case G.CMP: this.compare(F[D], F[M]); break;
          case G.CMP0: this.compare(F[D], 0); break;
          case G.RINTR: case G.RINTX: F[D] = this.round(F[M], this.fpscr >> 22 & 3); break;
          case G.RINTZ: F[D] = this.round(F[M], 3); break;
          case G.CVTDS: if (dbl) s[D] = d[M]; else d[D] = s[M]; break; // dbl: from double to single
          case G.U2F: F[D] = si[M] >>> 0; break;
          case G.S2F: F[D] = si[M]; break;
          case G.F2U: si[D] = this.toInt(Math.trunc(F[M]), false); break;
          case G.F2S: si[D] = this.toInt(Math.trunc(F[M]), true); break;
          case G.F2UR: si[D] = this.toInt(this.round(F[M], this.fpscr >> 22 & 3), false); break;
          case G.F2SR: si[D] = this.toInt(this.round(F[M], this.fpscr >> 22 & 3), true); break;
        }
        break;
      }
      default: throw new ArmFault('An instruction this ARM doesn\'t have', r[15] - 4);
    }
  }
  private float3(k: number, R: Float32Array | Float64Array, D: number, N: number, M: number, dbl: boolean): void {
    const a = R[N], b = R[M], x = R[D], p = dbl ? a * b : Math.fround(a * b);
    switch (k) {
      case F.MLA: R[D] = x + p; break;
      case F.MLS: R[D] = x - p; break;
      case F.NMLS: R[D] = p - x; break;
      case F.NMLA: R[D] = -x - p; break;
      case F.MUL: R[D] = p; break;
      case F.NMUL: R[D] = -p; break;
      case F.ADD: R[D] = a + b; break;
      case F.SUB: R[D] = a - b; break;
      case F.DIV: R[D] = a / b; break;
      case F.FMA: R[D] = dbl ? fma64(a, b, x) : fma32(a, b, x); break;
      case F.FMS: R[D] = dbl ? fma64(-a, b, x) : fma32(-a, b, x); break;
      case F.FNMS: R[D] = dbl ? fma64(a, b, -x) : fma32(a, b, -x); break;
      case F.FNMA: R[D] = dbl ? fma64(-a, b, -x) : fma32(-a, b, -x); break;
    }
  }

  // ------------------------------------------------------------ decoding
  private set(i: number, o: number, d = NOWHERE, n = ZERO, m = ZERO, imm = 0, ext = 0, a = ZERO): void {
    this.op[i] = o; this.rd[i] = d; this.rn[i] = n; this.rm[i] = m; this.imm[i] = imm; this.ext[i] = ext; this.ra[i] = a;
  }

  private decode(pc: number, cond = AL): void {
    if (pc < this.lo || pc + 2 > this.hi) throw new ArmFault('No code there', pc);
    const i = pc >> 1, h = this.u16[i];
    this.cond[i] = cond;
    if (h >> 11 < 0x1d) { this.len[i] = 2; this.thumb(i, pc, h, cond !== AL ? 0 : 1); return; }
    if (pc + 4 > this.hi) throw new ArmFault('No code there', pc);
    this.len[i] = 4;
    const h2 = this.u16[i + 1];
    this.set(i, O.UNDEF, 0, 0, 0, h << 16 | h2);
    this.thumb2(i, pc, h, h2);
  }

  /** Data processing with an immediate, as the quickest instruction for it. co: the carry a rotated constant leaves (-1: none). */
  private dpImm(i: number, kind: number, d: number, n: number, v: number, s: number, co = -1): void {
    if (!s || kind === ADD || kind === SUB) {
      if (d === NOWHERE && kind === SUB) { this.set(i, O.CMPI, d, n, ZERO, v); return; }
      const o = kind === ADD ? (s ? O.ADDSI : O.ADDI) : kind === SUB ? (s ? O.SUBSI : O.SUBI) : kind === ORR ? (n === ZERO ? O.MOVI : O.ORRI) : kind === AND ? O.ANDI : 0;
      if (o) { this.set(i, o, d, n, ZERO, v); return; }
    } else if (kind === ORR && n === ZERO && co < 0) { this.set(i, O.MOVSI, d, n, ZERO, v); return; }
    this.set(i, O.DPI, d, n, ZERO, v, kind | (s ? 16 : 0) | (co >= 0 ? 64 | co << 7 : 0));
  }
  /** The same with a register, shifted by a fixed amount (as the instruction has it: 0 means 32 for LSR and ASR, RRX for ROR). */
  private dpReg(i: number, kind: number, d: number, n: number, m: number, t: number, k: number, s: number): void {
    const rrx = t === 3 && k === 0;
    if ((t === 1 || t === 2) && k === 0) k = 32;
    if (kind === ORR && n === ZERO && k < 32 && !rrx) {
      if (!s && k === 0) { this.set(i, O.MOVR, d, n, m); return; }
      if (t < 3 && k > 0) { this.set(i, (s ? O.LSLSI : O.LSLI) + t, d, n, m, k); return; }
    }
    if (t === 0) {
      if (s && k === 0 && (kind === ADD || kind === SUB)) { this.set(i, kind === ADD ? O.ADDSR : d === NOWHERE ? O.CMPR : O.SUBSR, d, n, m); return; }
      const o = s ? 0 : kind === ADD ? O.ADDR : kind === SUB ? O.SUBR : kind === AND ? O.ANDR : kind === ORR ? O.ORRR : kind === EOR ? O.EORR : 0;
      if (o) { this.set(i, o, d, n, m, k); return; }
    }
    this.set(i, O.DPR, d, n, m, k, kind | (s ? 16 : 0) | t << 5 | (rrx ? 128 : 0));
  }

  private thumb(i: number, pc: number, h: number, s: number): void {
    const lo = h & 7, n3 = h >> 3 & 7, m3 = h >> 6 & 7, d8 = h >> 8 & 7, i8 = h & 0xff, i5 = h >> 6 & 31, base = pc + 4 & ~3;
    switch (h >> 11) {
      case 0: case 1: case 2: this.dpReg(i, ORR, lo, ZERO, n3, h >> 11, i5, s); return;
      case 3:
        if (h & 0x400) this.dpImm(i, h & 0x200 ? SUB : ADD, lo, n3, m3, s); else this.dpReg(i, h & 0x200 ? SUB : ADD, lo, n3, m3, 0, 0, s);
        return;
      case 4: this.dpImm(i, ORR, d8, ZERO, i8, s); return;
      case 5: this.dpImm(i, SUB, NOWHERE, d8, i8, 1); return;
      case 6: this.dpImm(i, ADD, d8, d8, i8, s); return;
      case 7: this.dpImm(i, SUB, d8, d8, i8, s); return;
      case 8:
        if (!(h & 0x400)) {
          const k = h >> 6 & 15;
          switch (k) {
            case 0: this.dpReg(i, AND, lo, lo, n3, 0, 0, s); return;
            case 1: this.dpReg(i, EOR, lo, lo, n3, 0, 0, s); return;
            case 2: case 3: case 4: this.set(i, O.SHR, lo, lo, n3, k - 2, s); return;
            case 5: this.dpReg(i, ADC, lo, lo, n3, 0, 0, s); return;
            case 6: this.dpReg(i, SBC, lo, lo, n3, 0, 0, s); return;
            case 7: this.set(i, O.SHR, lo, lo, n3, 3, s); return;
            case 8: this.dpReg(i, AND, NOWHERE, lo, n3, 0, 0, 1); return;
            case 9: this.dpImm(i, RSB, lo, n3, 0, s); return;
            case 10: this.dpReg(i, SUB, NOWHERE, lo, n3, 0, 0, 1); return;
            case 11: this.dpReg(i, ADD, NOWHERE, lo, n3, 0, 0, 1); return;
            case 12: this.dpReg(i, ORR, lo, lo, n3, 0, 0, s); return;
            case 13: this.set(i, s ? O.MULS : O.MUL, lo, lo, n3); return;
            case 14: this.dpReg(i, BIC, lo, lo, n3, 0, 0, s); return;
            default: this.dpReg(i, ORN, lo, ZERO, n3, 0, 0, s); return;
          }
        } else {
          const dn = lo | h >> 4 & 8, m = h >> 3 & 15;
          switch (h >> 8 & 3) {
            case 0: if (dn === 15) this.set(i, O.ADDPC, 15, 15, m); else this.dpReg(i, ADD, dn, dn, m, 0, 0, 0); return;
            case 1: this.dpReg(i, SUB, NOWHERE, dn, m, 0, 0, 1); return;
            case 2: if (dn === 15) this.set(i, O.MOVPC, 15, ZERO, m); else this.set(i, O.MOVR, dn, ZERO, m); return;
            default: this.set(i, h & 0x80 ? O.BLX : O.BX, 15, ZERO, m); return;
          }
        }
      case 9: this.set(i, O.LDR, d8, ZERO, ZERO, base + i8 * 4); return;
      case 10: case 11: this.set(i, [O.STRX, O.STRHX, O.STRBX, O.LDRSBX, O.LDRX, O.LDRHX, O.LDRBX, O.LDRSHX][h >> 9 & 7], lo, n3, m3); return;
      case 12: this.set(i, O.STR, lo, n3, ZERO, i5 * 4); return;
      case 13: this.set(i, O.LDR, lo, n3, ZERO, i5 * 4); return;
      case 14: this.set(i, O.STRB, lo, n3, ZERO, i5); return;
      case 15: this.set(i, O.LDRB, lo, n3, ZERO, i5); return;
      case 16: this.set(i, O.STRH, lo, n3, ZERO, i5 * 2); return;
      case 17: this.set(i, O.LDRH, lo, n3, ZERO, i5 * 2); return;
      case 18: this.set(i, O.STR, d8, 13, ZERO, i8 * 4); return;
      case 19: this.set(i, O.LDR, d8, 13, ZERO, i8 * 4); return;
      case 20: this.set(i, O.MOVI, d8, ZERO, ZERO, base + i8 * 4); return;
      case 21: this.set(i, O.ADDI, d8, 13, ZERO, i8 * 4); return;
      case 22: case 23: this.misc(i, pc, h); return;
      case 24: this.set(i, O.STM, 0, d8, bits(i8), i8, 1); return;
      case 25: this.set(i, O.LDM, 0, d8, bits(i8), i8, i8 >> d8 & 1 ? 0 : 1); return;
      case 26: case 27: {
        const c = h >> 8 & 15;
        if (c >= 14) { this.set(i, O.UNDEF, 0, 0, 0, h); return; }
        this.cond[i] = c; this.set(i, O.B, 0, 0, 0, pc + 4 + (h << 24 >> 23)); return;
      }
      default: this.set(i, O.B, 0, 0, 0, pc + 4 + (h << 21 >> 20)); // 28
    }
  }

  private misc(i: number, pc: number, h: number): void {
    const lo = h & 7, m3 = h >> 3 & 7;
    if ((h & 0xf500) === 0xb100) { this.set(i, h & 0x800 ? O.CBNZ : O.CBZ, 0, lo, ZERO, pc + 4 + ((h >> 3 & 31) << 1 | (h >> 9 & 1) << 6)); return; }
    switch (h >> 8 & 15) {
      case 0: this.set(i, h & 0x80 ? O.SUBI : O.ADDI, 13, 13, ZERO, (h & 127) * 4); return;
      case 2: this.set(i, [O.SXTH, O.SXTB, O.UXTH, O.UXTB][h >> 6 & 3], lo, ZERO, m3); return;
      case 4: case 5: { const l = h & 255 | (h & 256) << 6; this.set(i, O.STM, 0, 13, bits(l), l, 3); return; }
      case 6: this.set(i, O.NOP); return; // CPS: there are no interrupts
      case 10: { const o = [O.REV, O.REV16, 0, O.REVSH][h >> 6 & 3]; if (o) { this.set(i, o, lo, ZERO, m3); return; } break; }
      case 12: case 13: { const l = h & 255 | (h & 256) << 7; this.set(i, O.LDM, 0, 13, bits(l), l, 1); return; }
      case 15: {
        this.set(i, O.NOP);
        const mask = h & 15;
        if (!mask) return; // NOP, YIELD, WFE...
        const first = h >> 4 & 15, n = mask & 1 ? 4 : mask & 2 ? 3 : mask & 4 ? 2 : 1;
        for (let k = 0, p = pc + 2; k < n; k++) {
          const c = k === 0 ? first : first & 14 | mask >> (4 - k) & 1;
          this.decode(p, c);
          p += this.len[p >> 1];
        }
        return;
      }
    }
    this.set(i, O.UNDEF, 0, 0, 0, h);
  }

  private thumb2(i: number, pc: number, h: number, g: number): void {
    const n = h & 15, d = g >> 8 & 15, t = g >> 12, m = g & 15, u = h & 0x80 ? 1 : -1, op1 = h >> 11 & 3;
    if (h & 0x400) { if (op1 === 1 || op1 === 3) { this.coproc(i, pc, h, g); return; } }
    if (op1 === 1) {
      if (!(h & 0x200)) {
        const w = h >> 5 & 1;
        if (!(h & 0x40)) { // LDM, STM
          const down = (h & 0x180) === 0x100;
          if (!down && (h & 0x180) !== 0x80) return;
          this.set(i, h & 0x10 ? O.LDM : O.STM, 0, n, bits(g), g, (w && !(h & 0x10 && g >> n & 1) ? 1 : 0) | (down ? 2 : 0));
          return;
        }
        const P = h >> 8 & 1;
        if (P || w) { // LDRD, STRD
          const at = n === 15 ? (pc + 4 & ~3) + u * (g & 255) * 4 : u * (g & 255) * 4;
          this.set(i, h & 0x10 ? O.LDRD : O.STRD, t, n === 15 ? ZERO : n, d, at, w | (P ? 0 : 2)); return;
        }
        const L = h & 0x10;
        if (!(h & 0x80)) { // LDREX, STREX: nobody else is there to get in between
          if (L) this.set(i, O.LDR, t, n, ZERO, (g & 255) * 4); else this.set(i, O.STREX, d, n, t, (g & 255) * 4, 0);
          return;
        }
        const k = g >> 4 & 15;
        if (k < 2 && L) { this.set(i, k ? O.TBH : O.TBB, 0, n, m); return; }
        if (k === 4 || k === 5) { if (L) this.set(i, k === 4 ? O.LDRB : O.LDRH, t, n); else this.set(i, O.STREX, m, n, t, 0, k - 3); return; }
        if (k === 15 || k >= 8 && k <= 10) { const z = k & 3; if (L) this.set(i, [O.LDRB, O.LDRH, O.LDR][z], t, n); else this.set(i, [O.STRB, O.STRH, O.STR][z], t, n); }
        return;
      }
      // data processing with a shifted register
      const kind = h >> 5 & 15, s = h >> 4 & 1, k = g >> 10 & 0x1c | g >> 6 & 3, ty = g >> 4 & 3;
      if (kind === 6) { if (!s) this.set(i, O.PKH, d, n, m, k, g >> 5 & 1); return; }
      if (kind === 5 || kind === 7 || kind === 9 || kind === 12 || kind === 15) return;
      const test = d === 15 && s;
      this.dpReg(i, kind, test ? NOWHERE : d, n === 15 && (kind === ORR || kind === ORN) ? ZERO : n, m, ty, k, s);
      return;
    }
    if (op1 === 2) {
      if (!(g & 0x8000)) { this.immediate(i, pc, h, g); return; }
      this.branch(i, pc, h, g); return;
    }
    // op1 === 3
    if ((h & 0x200) === 0) {
      this.loadStore(i, pc, h, g); return;
    }
    if ((h & 0x100) === 0) { this.dpRegister(i, h, g); return; }
    this.multiply(i, h, g);
  }

  private immediate(i: number, pc: number, h: number, g: number): void {
    const n = h & 15, d = g >> 8 & 15, i12 = (h & 0x400) << 1 | g >> 4 & 0x700 | g & 255;
    if (!(h & 0x200)) {
      const kind = h >> 5 & 15, s = h >> 4 & 1, x = i12 & 255;
      let v: number, co = -1;
      if (i12 >> 10 === 0) v = [x, x << 16 | x, x << 24 | x << 8, x << 24 | x << 16 | x << 8 | x][i12 >> 8 & 3];
      else { const k = i12 >> 7, y = 0x80 | i12 & 127; v = y >>> k | y << (32 - k); co = v >>> 31; }
      if (kind === 5 || kind === 6 || kind === 7 || kind === 9 || kind === 12 || kind === 15) return;
      const test = d === 15 && s;
      this.dpImm(i, kind, test ? NOWHERE : d, n === 15 && (kind === ORR || kind === ORN) ? ZERO : n, v, s, co);
      return;
    }
    const k = g >> 10 & 0x1c | g >> 6 & 3, w = g & 31, i16 = n << 12 | i12;
    switch (h >> 4 & 31) {
      case 0: case 10: { // ADDW, SUBW, ADR
        const sub = (h & 0xa0) !== 0;
        if (n === 15) this.set(i, O.MOVI, d, ZERO, ZERO, (pc + 4 & ~3) + (sub ? -i12 : i12)); else this.set(i, sub ? O.SUBI : O.ADDI, d, n, ZERO, i12);
        return;
      }
      case 4: this.set(i, O.MOVI, d, ZERO, ZERO, i16); return;
      case 12: this.set(i, O.MOVT, d, ZERO, ZERO, i16 << 16); return;
      case 16: this.set(i, O.SSAT, d, n, ZERO, w + 1, k); return;
      case 18: if (k) this.set(i, O.SSAT, d, n, ZERO, w + 1, k | 32); else this.set(i, O.SSAT16, d, n, ZERO, (w & 15) + 1); return;
      case 24: this.set(i, O.USAT, d, n, ZERO, w, k); return;
      case 26: if (k) this.set(i, O.USAT, d, n, ZERO, w, k | 32); else this.set(i, O.USAT16, d, n, ZERO, w & 15); return;
      case 20: this.set(i, O.SBFX, d, n, ZERO, 31 - w - k, 31 - w); return;
      case 28: this.set(i, O.UBFX, d, n, ZERO, k, w === 31 ? -1 : (1 << w + 1) - 1); return;
      case 22: { const wd = w - k + 1; if (wd > 0) this.set(i, O.BFI, d, n === 15 ? ZERO : n, ZERO, k, (wd === 32 ? -1 : (1 << wd) - 1) << k); return; }
    }
  }

  private branch(i: number, pc: number, h: number, g: number): void {
    const S = h >> 10 & 1, j1 = g >> 13 & 1, j2 = g >> 11 & 1;
    if (g & 0x1000) { // B.W, BL
      const v = (S ? -1 << 24 : 0) | (j1 ^ S ^ 1) << 23 | (j2 ^ S ^ 1) << 22 | (h & 0x3ff) << 12 | (g & 0x7ff) << 1;
      this.set(i, g & 0x4000 ? O.BL : O.B, 0, 0, 0, pc + 4 + v); return;
    }
    if (g & 0x4000) return; // BLX to ARM code
    if ((h & 0x380) !== 0x380) {
      const v = (S ? -1 << 20 : 0) | j2 << 19 | j1 << 18 | (h & 63) << 12 | (g & 0x7ff) << 1;
      this.cond[i] = h >> 6 & 15; this.set(i, O.B, 0, 0, 0, pc + 4 + v); return;
    }
    const k = h >> 4 & 0x7f;
    if (k === 0x3a || k === 0x3b) { this.set(i, O.NOP); return; } // hints, DMB, DSB, ISB
    if (k === 0x38 && (g & 255) < 4) { this.set(i, O.MSR, 0, h & 15, ZERO, 0, g >> 10 & 3); return; }
    if (k === 0x3e && (g & 255) < 4) this.set(i, O.MRS, g >> 8 & 15);
  }

  private loadStore(i: number, pc: number, h: number, g: number): void {
    const n = h & 15, t = g >> 12, size = h >> 5 & 3, load = h & 0x10, signed = h & 0x100;
    if (size === 3 || signed && (!load || size === 2)) return;
    if (t === 15 && load && size < 2) { this.set(i, O.NOP); return; } // PLD, PLI
    const o = load ? (signed ? O.LDRSB + size : [O.LDRB, O.LDRH, O.LDR][size]) : [O.STRB, O.STRH, O.STR][size];
    const jump = load && size === 2 && t === 15;
    if (n === 15) { // from the code
      if (!load) return;
      const a = (pc + 4 & ~3) + (h & 0x80 ? g & 0xfff : -(g & 0xfff));
      if (jump) this.set(i, O.LDRPC, 15, ZERO, ZERO, 0, a, 0); else this.set(i, o, t, ZERO, ZERO, a);
      return;
    }
    if (h & 0x80) { if (jump) this.set(i, O.LDRPC, 15, n, ZERO, 0, g & 0xfff, 0); else this.set(i, o, t, n, ZERO, g & 0xfff); return; }
    if (!(g & 0x800)) {
      if (g & 0x7c0) return;
      if (jump) this.set(i, O.LDRPC, 15, n, g & 15, g >> 4 & 3, 0, 0); else this.set(i, o + (O.LDRX - O.LDR), t, n, g & 15, g >> 4 & 3);
      return;
    }
    const P = g & 0x400, w = g & 0x100, v = g & 0x200 ? g & 255 : -(g & 255);
    if (!P && !w) return;
    if (jump) { this.set(i, O.LDRPC, 15, n, ZERO, 0, v, (w ? 1 : 0) | (P ? 0 : 2)); return; }
    if (P && !w) { this.set(i, o, t, n, ZERO, v); return; }
    this.set(i, O.LSW, t, n, ZERO, v, o, P ? 0 : 2);
  }

  private dpRegister(i: number, h: number, g: number): void {
    const n = h & 15, d = g >> 8 & 15, m = g & 15, k = h >> 4 & 15, k2 = g >> 4 & 15;
    if ((g & 0xf000) !== 0xf000) return;
    if (k < 8 && k2 === 0) { this.set(i, O.SHR, d, n, m, k >> 1, k & 1); return; }
    if (k < 6 && k2 >= 8) { // extend, and add
      const rot = (g >> 4 & 3) * 8, kind = k;
      if (kind === 2 || kind === 3) { this.set(i, O.EXTA16, d, n === 15 ? ZERO : n, m, rot, kind & 1); return; }
      // (a plain shift gives the same as a rotation, except for the halfword at 24)
      if (n === 15 && !(kind < 2 && rot === 24)) { this.set(i, kind === 0 ? O.SXTH : kind === 1 ? O.UXTH : kind === 4 ? O.SXTB : O.UXTB, d, ZERO, m, rot); return; }
      this.set(i, O.EXTA, d, n === 15 ? ZERO : n, m, rot, kind); return;
    }
    if (k >= 8 && k2 < 8) { if ((k2 & 3) !== 3 && [8, 9, 10, 12, 13, 14].includes(k)) this.set(i, O.PAR, d, n, m, k & 7, k2); return; }
    if (k >= 8 && k2 >= 8 && k2 < 12) {
      const j = k2 & 3;
      if (k === 8) this.set(i, [O.QADD, O.QDADD, O.QSUB, O.QDSUB][j], d, n, m);
      else if (k === 9) this.set(i, [O.REV, O.REV16, O.RBIT, O.REVSH][j], d, ZERO, m);
      else if (k === 10 && j === 0) this.set(i, O.SEL, d, n, m);
      else if (k === 11 && j === 0) this.set(i, O.CLZ, d, ZERO, m);
    }
  }

  private multiply(i: number, h: number, g: number): void {
    const n = h & 15, d = g >> 8 & 15, a = g >> 12, m = g & 15, k = h >> 4 & 7, k2 = g >> 4 & 15, no = a === 15;
    if (!(h & 0x80)) {
      const A = no ? ZERO : a;
      switch (k) {
        case 0: if (k2 === 0) this.set(i, no ? O.MUL : O.MLA, d, n, m, 0, 0, A); else if (k2 === 1) this.set(i, O.MLS, d, n, m, 0, 0, a); return;
        case 1: if (k2 < 4) this.set(i, no ? O.SMULXY : O.SMLAXY, d, n, m, 0, k2, A); return;
        case 2: if (k2 < 2) this.set(i, no ? O.SMUAD : O.SMLAD, d, n, m, 0, k2, A); return;
        case 3: if (k2 < 2) this.set(i, no ? O.SMULWY : O.SMLAWY, d, n, m, 0, k2, A); return;
        case 4: if (k2 < 2) this.set(i, no ? O.SMUSD : O.SMLSD, d, n, m, 0, k2, A); return;
        case 5: if (k2 < 2) this.set(i, no ? O.SMMUL : O.SMMLA, d, n, m, 0, k2, A); return;
        case 6: if (k2 < 2) this.set(i, O.SMMLS, d, n, m, 0, k2, a); return;
        default: if (k2 === 0) this.set(i, no ? O.USAD8 : O.USADA8, d, n, m, 0, 0, A); return;
      }
    }
    // the low half goes to RdLo (a), the high half to RdHi (d)
    const long = (o: number, e = 0) => this.set(i, o, a, n, m, 0, e, d);
    switch (k) {
      case 0: if (!k2) long(O.SMULL); return;
      case 1: if (k2 === 15) this.set(i, O.SDIV, d, n, m); return;
      case 2: if (!k2) long(O.UMULL); return;
      case 3: if (k2 === 15) this.set(i, O.UDIV, d, n, m); return;
      case 4: if (!k2) long(O.SMLAL); else if (k2 >= 8 && k2 < 12) long(O.SMLALXY, k2 & 3); else if (k2 === 12 || k2 === 13) long(O.SMLALD, k2 & 1); return;
      case 5: if (k2 === 12 || k2 === 13) long(O.SMLSLD, k2 & 1); return;
      case 6: if (!k2) long(O.UMLAL); else if (k2 === 6) long(O.UMAAL); return;
    }
  }

  private coproc(i: number, pc: number, h: number, g: number): void {
    const cp = g >> 8 & 15;
    if (cp !== 10 && cp !== 11) return;
    const dbl = cp === 11, z = dbl ? 1 : 0, n = h & 15, t = g >> 12;
    const reg = (v: number, x: number) => (dbl ? x << 4 | v : v << 1 | x);
    const Vd = reg(t, h >> 6 & 1), Vn = reg(n, g >> 7 & 1), Vm = reg(g & 15, g >> 5 & 1), newer = h >> 12 & 1;
    if ((h & 0x200) === 0) {
      if (newer) return;
      if ((h & 0x1e0) === 0x40) { if ((g & 0xd0) === 0x10) this.set(i, O.VMOV2, t, n, dbl ? Vm * 2 : Vm, 0, h >> 4 & 1); return; }
      const P = h >> 8 & 1, U = h >> 7 & 1, W = h >> 5 & 1, L = h >> 4 & 1, v = (g & 255) * 4;
      if (P && !W) {
        const at = U ? v : -v;
        this.set(i, L ? (dbl ? O.VLDRD : O.VLDRS) : dbl ? O.VSTRD : O.VSTRS, Vd, n === 15 ? ZERO : n, ZERO, n === 15 ? (pc + 4 & ~3) + at : at); return;
      }
      if (P === U) return;
      this.set(i, L ? O.VLDM : O.VSTM, dbl ? Vd * 2 : Vd, n, dbl ? g & 0xfe : g & 255, v, W | (P ? 2 : 0));
      return;
    }
    if (h & 0x100) return;
    if (g & 0x10) {
      if (newer) return;
      const L = h >> 4 & 1, A = h >> 5 & 7;
      if (!dbl && A === 0) { if (L) this.set(i, O.VMOVRS, t, ZERO, Vn); else this.set(i, O.VMOVSR, Vn, ZERO, t); return; }
      if (!dbl && A === 7 && n === 1) { this.set(i, L ? O.VMRS : O.VMSR, t); return; }
      if (dbl && A < 2 && !(g & 0x60)) { const w = Vn * 2 + A; if (L) this.set(i, O.VMOVRS, t, ZERO, w); else this.set(i, O.VMOVSR, w, ZERO, t); }
      return;
    }
    const k = h >> 4 & 11, neg = g >> 6 & 1;
    if (newer) {
      if (!(h & 0x80)) { if (!neg) this.set(i, O.VSEL, Vd, Vn, Vm, 0, [0, 6, 10, 12][h >> 4 & 3], z); return; }
      if (k === 8) { this.set(i, O.VMINMAX, Vd, Vn, Vm, 0, neg, z); return; }
      if (k !== 11 || !neg) return;
      const mode = [4, 0, 1, 2][n & 3]; // A, N, P, M
      if (n >> 2 === 2 && !(g & 0x80)) this.set(i, O.VRINT, Vd, ZERO, Vm, 0, mode, z);
      else if (n >> 2 === 3) this.set(i, O.VCVTM, t << 1 | h >> 6 & 1, ZERO, Vm, 0, mode | (g & 0x80 ? 8 : 0), z);
      return;
    }
    const three = (f: number) => this.set(i, O.FP3, Vd, Vn, Vm, 0, f, z);
    switch (k) {
      case 0: three(neg ? F.MLS : F.MLA); return;
      case 1: three(neg ? F.NMLA : F.NMLS); return;
      case 2: if (!neg && !dbl) this.set(i, O.VMULS, Vd, Vn, Vm); else three(neg ? F.NMUL : F.MUL); return;
      case 3: if (!dbl) this.set(i, neg ? O.VSUBS : O.VADDS, Vd, Vn, Vm); else three(neg ? F.SUB : F.ADD); return;
      case 8: if (!neg) three(F.DIV); return;
      case 9: three(neg ? F.FNMA : F.FNMS); return;
      case 10: three(neg ? F.FMS : F.FMA); return;
    }
    if (!neg) { // a constant
      const x = n << 4 | g & 15, e = x >> 6 & 1;
      this.set(i, O.FPIMM, Vd, ZERO, ZERO, dbl ? (x >> 7) << 31 | (e ? 0x3fc00000 : 0x40000000) | (x & 63) << 16 : (x >> 7) << 31 | (e ? 0x3e000000 : 0x40000000) | (x & 63) << 19, 0, z);
      return;
    }
    const top = g >> 7 & 1, Sd = t << 1 | h >> 6 & 1, Sm = (g & 15) << 1 | g >> 5 & 1;
    const two = (f: number, D = Vd, M = Vm) => this.set(i, O.FP2, D, ZERO, M, 0, f, z);
    switch (n) {
      case 0: if (!dbl && !top) this.set(i, O.VMOVS, Vd, ZERO, Vm); else two(top ? G.ABS : G.MOV); return;
      case 1: two(top ? G.SQRT : G.NEG); return;
      case 4: two(G.CMP); return;
      case 5: two(G.CMP0); return;
      case 6: two(top ? G.RINTZ : G.RINTR); return;
      case 7: if (!top) two(G.RINTX); else if (dbl) two(G.CVTDS, Sd, Vm); else two(G.CVTDS, (h >> 6 & 1) << 4 | t, Sm); return;
      case 8: two(top ? G.S2F : G.U2F, Vd, Sm); return;
      case 12: two(top ? G.F2U : G.F2UR, Sd, Vm); return;
      case 13: two(top ? G.F2S : G.F2SR, Sd, Vm); return;
      case 10: case 11: case 14: case 15:
        this.set(i, O.VCVTFIX, Vd, ZERO, ZERO, (top ? 32 : 16) - ((g & 15) << 1 | g >> 5 & 1), n >> 2 & 1 | (n & 1) << 1 | (top ? 0 : 4), z);
    }
  }

  // ------------------------------------------------------------ snapshots
  /** The memory in pages; those that didn't change since the last snapshot are shared with it, so rewind stays small. */
  private pages: Uint8Array[] = [];
  private savePages(): Uint8Array[] {
    const { i32, pages } = this;
    for (let k = 0, at = ITCM_SIZE; at < this.u8.length; k++, at += PAGE) {
      const old = pages[k];
      if (old) {
        const o = new Int32Array(old.buffer, old.byteOffset, PAGE / 4), from = at >> 2;
        let i = 0;
        while (i < PAGE / 4 && o[i] === i32[from + i]) i++;
        if (i === PAGE / 4) continue;
      }
      pages[k] = this.u8.slice(at, at + PAGE);
    }
    return pages.slice();
  }
  saveState(): any {
    return { pages: this.savePages(), r: Array.from(this.r), f: Array.from(this.si), flags: [this.n, this.z, this.c, this.v, this.q, this.ge, this.fn, this.fz, this.fc, this.fv, this.fpscr], count: this.count };
  }
  loadState(s: any): void {
    s.pages.forEach((p: Uint8Array, k: number) => this.u8.set(p, ITCM_SIZE + k * PAGE)); this.r.set(s.r); this.si.set(s.f); this.count = s.count;
    [this.n, this.z, this.c, this.v, this.q, this.ge, this.fn, this.fz, this.fc, this.fv, this.fpscr] = s.flags;
  }
}

function bits(v: number): number { let n = 0; for (; v; v &= v - 1) n++; return n; }

/** a * b + c rounded once to single precision. The product is exact in double precision; a sum that isn't is made odd, so rounding it again gives the right answer. */
const f64 = new Float64Array(1), w32 = new Uint32Array(f64.buffer);
function fma32(a: number, b: number, c: number): number {
  const p = a * b, s = p + c;
  if (!Number.isFinite(s)) return s;
  const t = s - p, err = (p - (s - t)) + (c - t);
  if (err !== 0) {
    f64[0] = s;
    // one step towards the lost part, unless it's odd already
    if (!(w32[0] & 1)) { if (err > 0 === s > 0) w32[0] |= 1; else { if (w32[0] === 0) w32[1]--; w32[0]--; } return Math.fround(f64[0]); }
  }
  return Math.fround(s);
}

/** a * b + c rounded once to double precision, with whole numbers. */
function fma64(a: number, b: number, c: number): number {
  const plain = a * b + c;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a === 0 || b === 0) return plain;
  const split = (v: number): [bigint, number] => {
    f64[0] = v; const e = w32[1] >>> 20 & 0x7ff, m = BigInt(w32[1] & 0xfffff | (e ? 0x100000 : 0)) << 32n | BigInt(w32[0]);
    return [w32[1] >>> 31 ? -m : m, (e || 1) - 1075];
  };
  const [ma, ea] = split(a), [mb, eb] = split(b), [mc, ec] = split(c);
  let m = ma * mb, e = ea + eb;
  if (mc !== 0n) {
    // far apart: only the sign of the smaller one matters
    let k = mc, ek = ec;
    if (ek - e > 220) { m = m > 0n ? 1n : -1n; e = ek - 120; } else if (e - ek > 220) { k = k > 0n ? 1n : -1n; ek = e - 120; }
    if (e > ek) { m <<= BigInt(e - ek); e = ek; } else k <<= BigInt(ek - e);
    m += k;
  }
  if (m === 0n) return plain === 0 ? plain : 0;
  const neg = m < 0n; if (neg) m = -m;
  const drop = Math.max(m.toString(2).length - 53, -1074 - e);
  if (drop > 0) {
    const dn = BigInt(drop), rest = m & (1n << dn) - 1n, half = 1n << dn - 1n;
    m >>= dn; e += drop;
    if (rest > half || rest === half && m & 1n) m++;
  }
  let v = Number(m);
  // in two steps, so a result near the smallest numbers isn't rounded on the way
  while (e > 900) { v *= 2 ** 900; e -= 900; }
  while (e < -900) { const k = Math.max(e, -900); v *= 2 ** k; e -= k; if (e > -900) break; }
  v *= 2 ** e;
  return neg ? -v : v;
}
