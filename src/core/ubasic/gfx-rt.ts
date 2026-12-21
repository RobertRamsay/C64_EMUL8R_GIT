// Ultimate BASIC runtime: screen cells, screen modes, bitmap drawing, raster
// waits and memory copies. Values come in the argument slots rt_av (2 bytes
// each: rt_av+0/1 the first value, +2/3 the second, ...).
//
// The bitmap sits at $2000-$3FFF (the VIC-II bank the text screen uses), its
// colours in the screen at $0400 (and the colour RAM for multicolour):
//   hires        320 x 200, each 8x8 cell has one pen colour (top 4 bits of
//                its screen byte) and one paper colour (bottom 4 bits)
//   multicolour  160 x 200 (wide pixels), each 4x8 cell can show the
//                background and three other colours: two from its screen
//                byte and one from the colour RAM
// Lines, boxes and circles are written in Ultimate BASIC (lib.ts) on top of plot.

import type { Asm, Operand } from './asm';

/** an operand `o` bytes further on (the high byte of a 16-bit value: off(x, 1)) */
const off = (x: Operand, o: number): Operand => (typeof x === 'number' ? x + o : typeof x === 'string' ? { l: x, off: o } : { ...x, off: (x.off ?? 0) + o });

const PTR = 0x57, T0 = 0xfb, T1 = 0xfd, T2 = 0x22, T3 = 0x24, T4 = 0x26;
const CHROUT = 0xffd2;
const AV = 'rt_av';
const av = (off: number) => ({ l: AV, off });

type RoutineDef = { deps: string[]; emit: (a: Asm) => void };

export const GFX_ROUTINES: Record<string, RoutineDef> = {
  /** row tables: screen row starts ($0400 + 40 * row) and bitmap row starts ($2000 + 320 * row) */
  rows: {
    deps: [], emit: (a) => {
      const r = Array.from({ length: 25 }, (_, i) => i);
      a.label('rt_rowlo'); a.bytes(...r.map((i) => (i * 40) & 0xff));
      a.label('rt_rowhi'); a.bytes(...r.map((i) => (a.screen >> 8) + ((i * 40) >> 8)));
      a.label('rt_bmlo'); a.bytes(...r.map((i) => (i * 320) & 0xff));
      a.label('rt_bmhi'); a.bytes(...r.map((i) => 0x20 + ((i * 320) >> 8)));
    },
  },

  /** PTR = the screen cell at x (rt_av), y (rt_av+2); carry set when it's off the screen */
  cellad: {
    deps: ['rows'], emit: (a) => {
      a.bss(AV, 12);
      const out = a.fresh();
      a.op('LDA', 'abs', av(1)); a.op('BNE', 'rel', out);
      a.op('LDA', 'abs', av(3)); a.op('BNE', 'rel', out);
      a.op('LDY', 'abs', av(2)); a.op('CPY', 'imm', 25); a.op('BCS', 'rel', out);
      a.op('LDA', 'abs', av(0)); a.op('CMP', 'imm', 40); a.op('BCS', 'rel', out);
      a.op('ADC', 'aby', 'rt_rowlo'); a.op('STA', 'zp', PTR);
      a.op('LDA', 'aby', 'rt_rowhi'); a.op('ADC', 'imm', 0); a.op('STA', 'zp', PTR + 1);
      a.op('CLC'); a.op('RTS');
      a.label(out); a.op('SEC'); a.op('RTS');
    },
  },

  /** char(x, y) = rt_av+4 */
  setchar: {
    deps: ['cellad'], emit: (a) => {
      const r = a.fresh();
      a.op('JSR', 'abs', 'rt_cellad'); a.op('BCS', 'rel', r);
      a.op('LDA', 'abs', av(4)); a.op('LDY', 'imm', 0); a.op('STA', 'izy', PTR);
      a.label(r); a.op('RTS');
    },
  },

  /** charcolour(x, y) = rt_av+4 */
  setcolour: {
    deps: ['cellad'], emit: (a) => {
      const r = a.fresh();
      a.op('JSR', 'abs', 'rt_cellad'); a.op('BCS', 'rel', r);
      a.op('LDA', 'zp', PTR + 1); a.op('CLC'); a.op('ADC', 'imm', (0xd8 - (a.screen >> 8)) & 0xff); a.op('STA', 'zp', PTR + 1);
      a.op('LDA', 'abs', av(4)); a.op('LDY', 'imm', 0); a.op('STA', 'izy', PTR);
      a.label(r); a.op('RTS');
    },
  },

  /** A/X = char(x, y) (-1 off the screen) */
  getchar: {
    deps: ['cellad'], emit: (a) => {
      const z = a.fresh();
      a.op('JSR', 'abs', 'rt_cellad'); a.op('BCS', 'rel', z);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', PTR); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(z); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
    },
  },

  /** A/X = charcolour(x, y) (-1 off the screen) */
  getcolour: {
    deps: ['cellad'], emit: (a) => {
      const z = a.fresh();
      a.op('JSR', 'abs', 'rt_cellad'); a.op('BCS', 'rel', z);
      a.op('LDA', 'zp', PTR + 1); a.op('CLC'); a.op('ADC', 'imm', (0xd8 - (a.screen >> 8)) & 0xff); a.op('STA', 'zp', PTR + 1);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', PTR); a.op('AND', 'imm', 15); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(z); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
    },
  },

  /** screen mode A: 0 text, 1 multicolour text, 2 extended colour, 3 bitmap, 4 multicolour bitmap */
  mode: {
    deps: ['bclear'], emit: (a) => {
      a.bss('rt_gmode', 1); a.bss('rt_wasbm', 1);
      const ok = a.fresh(), bm = a.fresh(), keep = a.fresh(), n1 = a.fresh(), n2 = a.fresh(), n3 = a.fresh();
      a.op('CMP', 'imm', 5); a.op('BCC', 'rel', ok); a.op('LDA', 'imm', 0);
      a.label(ok);
      a.op('STA', 'abs', 'rt_gmode');
      a.op('CMP', 'imm', 3); a.op('BCS', 'rel', bm);
      // a text mode: coming from a bitmap, the screen holds colours, so clear it
      a.op('LDA', 'abs', 'rt_wasbm'); a.op('BEQ', 'rel', keep);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_wasbm');
      a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 2); a.op('ORA', 'imm', ((a.screen >> 6) & 0xf0) | 0x05); a.op('STA', 'abs', 0xd018);
      a.op('LDA', 'imm', 147); a.op('JSR', 'abs', CHROUT);
      a.label(keep);
      a.op('LDX', 'abs', 'rt_gmode');
      // bit 7 of $D011 is the raster interrupt line's top bit: always write 0 there
      a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x1f); a.op('CPX', 'imm', 2); a.op('BNE', 'rel', n1); a.op('ORA', 'imm', 0x40); a.label(n1); a.op('STA', 'abs', 0xd011);
      a.op('LDA', 'abs', 0xd016); a.op('AND', 'imm', 0xef); a.op('CPX', 'imm', 1); a.op('BNE', 'rel', n2); a.op('ORA', 'imm', 0x10); a.label(n2); a.op('STA', 'abs', 0xd016);
      a.op('RTS');
      a.label(bm);
      a.op('LDA', 'imm', ((a.screen >> 6) & 0xf0) | 0x08); a.op('STA', 'abs', 0xd018);   // the screen (colours), bitmap $2000
      a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x1f); a.op('ORA', 'imm', 0x20); a.op('STA', 'abs', 0xd011);
      a.op('LDX', 'abs', 'rt_gmode');
      a.op('LDA', 'abs', 0xd016); a.op('AND', 'imm', 0xef); a.op('CPX', 'imm', 4); a.op('BNE', 'rel', n3); a.op('ORA', 'imm', 0x10); a.label(n3); a.op('STA', 'abs', 0xd016);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_wasbm');
      a.op('JMP', 'abs', 'rt_bclear');
    },
  },

  /** bitmap mode A (3 hires, 4 multicolour) on, without clearing it (for a picture already there) */
  bmregs: {
    deps: [], emit: (a) => {
      a.bss('rt_gmode', 1); a.bss('rt_wasbm', 1);
      const n = a.fresh();
      a.op('STA', 'abs', 'rt_gmode'); a.op('TAX');
      a.op('LDA', 'imm', ((a.screen >> 6) & 0xf0) | 0x08); a.op('STA', 'abs', 0xd018);
      a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x1f); a.op('ORA', 'imm', 0x20); a.op('STA', 'abs', 0xd011);
      a.op('LDA', 'abs', 0xd016); a.op('AND', 'imm', 0xef); a.op('CPX', 'imm', 4); a.op('BNE', 'rel', n); a.op('ORA', 'imm', 0x10); a.label(n); a.op('STA', 'abs', 0xd016);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_wasbm'); a.op('RTS');
    },
  },

  /** back to the normal text screen (at the end of a program that changed it) */
  textreset: {
    deps: [], emit: (a) => {
      a.bss('rt_wasbm', 1);
      const s = a.fresh();
      a.op('LDA', 'imm', 0x1b); a.op('STA', 'abs', 0xd011);
      a.op('LDA', 'imm', 0xc8); a.op('STA', 'abs', 0xd016);
      a.op('LDA', 'abs', 0xd018); a.op('AND', 'imm', 2); a.op('ORA', 'imm', 0x15); a.op('STA', 'abs', 0xd018);
      a.op('LDA', 'abs', 'rt_wasbm'); a.op('BEQ', 'rel', s);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_wasbm');
      a.op('LDA', 'imm', 147); a.op('JSR', 'abs', CHROUT);
      a.label(s); a.op('RTS');
    },
  },

  /** clear the bitmap; its cells get the pen on the background (multicolour: all background) */
  bclear: {
    deps: [], emit: (a) => {
      a.bss('rt_gmode', 1); a.bss('rt_pen', 1);
      const l1 = a.fresh(), mc = a.fresh(), fill = a.fresh(), l2 = a.fresh(), l3 = a.fresh(), done = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', PTR); a.op('LDA', 'imm', 0x20); a.op('STA', 'zp', PTR + 1);
      a.op('LDA', 'imm', 0); a.op('TAY');
      a.label(l1);
      a.op('STA', 'izy', PTR); a.op('INY'); a.op('BNE', 'rel', l1);
      a.op('INC', 'zp', PTR + 1); a.op('LDX', 'zp', PTR + 1); a.op('CPX', 'imm', 0x40); a.op('BNE', 'rel', l1);
      a.op('LDA', 'abs', 'rt_gmode'); a.op('CMP', 'imm', 4); a.op('BEQ', 'rel', mc);
      a.op('LDA', 'abs', 'rt_pen'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('STA', 'zp', T4);
      a.op('LDA', 'abs', 0xd021); a.op('AND', 'imm', 15); a.op('ORA', 'zp', T4); a.op('JMP', 'abs', fill);
      a.label(mc);
      a.op('LDA', 'abs', 0xd021); a.op('AND', 'imm', 15); a.op('STA', 'zp', T4);
      a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ORA', 'zp', T4);
      a.label(fill);
      // the 1000 screen bytes only: $07F8-$07FF are the sprite pointers
      a.op('LDX', 'imm', 250);
      a.label(l2);
      a.op('STA', 'abx', 0x03ff); a.op('STA', 'abx', 0x04f9); a.op('STA', 'abx', 0x05f3); a.op('STA', 'abx', 0x06ed);
      a.op('DEX'); a.op('BNE', 'rel', l2);
      a.op('LDA', 'abs', 'rt_gmode'); a.op('CMP', 'imm', 4); a.op('BNE', 'rel', done);
      a.op('LDA', 'zp', T4); a.op('LDX', 'imm', 250);
      a.label(l3);
      a.op('STA', 'abx', 0xd7ff); a.op('STA', 'abx', 0xd8f9); a.op('STA', 'abx', 0xd9f3); a.op('STA', 'abx', 0xdaed);
      a.op('DEX'); a.op('BNE', 'rel', l3);
      a.label(done); a.op('RTS');
    },
  },

  /**
   * One bitmap pixel at x (rt_av), y (rt_av+2). rt_pmode: 0 plot (in the pen colour),
   * 1 unplot, 2 test (A/X = 1 when it's set). Off the bitmap: nothing (test gives 0).
   */
  plot: {
    deps: ['rows'], emit: (a) => {
      a.bss(AV, 12); a.bss('rt_pmode', 1); a.bss('rt_pen', 1); a.bss('rt_gmode', 1);
      const out = a.fresh(), hx = a.fresh(), ok = a.fresh(), hires = a.fresh(), hset = a.fresh(), hclr = a.fresh(), z = a.fresh();
      const mset = a.fresh(), z2 = a.fresh(), v1 = a.fresh(), v2 = a.fresh(), v3 = a.fresh(), take1 = a.fresh(), take2 = a.fresh(), put0 = a.fresh(), put = a.fresh();
      a.op('LDA', 'abs', av(3)); a.op('BNE', 'rel', out);
      a.op('LDA', 'abs', av(2)); a.op('CMP', 'imm', 200); a.op('BCS', 'rel', out);
      a.op('LDA', 'abs', 'rt_gmode'); a.op('CMP', 'imm', 4); a.op('BNE', 'rel', hx);
      // multicolour: x 0-159, a pixel is two bitmap bits
      a.op('LDA', 'abs', av(1)); a.op('BNE', 'rel', out);
      a.op('LDA', 'abs', av(0)); a.op('CMP', 'imm', 160); a.op('BCS', 'rel', out);
      a.op('ASL', 'acc'); a.op('STA', 'abs', av(0)); a.op('LDA', 'imm', 0); a.op('ROL', 'acc'); a.op('STA', 'abs', av(1));
      a.op('JMP', 'abs', ok);
      a.label(hx);
      a.op('LDA', 'abs', av(1)); a.op('BEQ', 'rel', ok); a.op('CMP', 'imm', 1); a.op('BNE', 'rel', out);
      a.op('LDA', 'abs', av(0)); a.op('CMP', 'imm', 64); a.op('BCS', 'rel', out);
      a.label(ok);
      // the bitmap byte: $2000 + 320 * (y / 8) + (x and not 7) + (y and 7)
      a.op('LDA', 'abs', av(2)); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('TAY');
      a.op('LDA', 'abs', av(0)); a.op('AND', 'imm', 0xf8); a.op('CLC'); a.op('ADC', 'aby', 'rt_bmlo'); a.op('STA', 'zp', PTR);
      a.op('LDA', 'abs', av(1)); a.op('ADC', 'aby', 'rt_bmhi'); a.op('STA', 'zp', PTR + 1);
      a.op('LDA', 'abs', av(2)); a.op('AND', 'imm', 7); a.op('ORA', 'zp', PTR); a.op('STA', 'zp', PTR);
      // its colour cell on the screen: $0400 + 40 * (y / 8) + x / 8
      a.op('LDA', 'abs', av(1)); a.op('LSR', 'acc'); a.op('LDA', 'abs', av(0)); a.op('ROR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc');
      a.op('CLC'); a.op('ADC', 'aby', 'rt_rowlo'); a.op('STA', 'zp', T2); a.op('LDA', 'aby', 'rt_rowhi'); a.op('ADC', 'imm', 0); a.op('STA', 'zp', T2 + 1);
      a.op('LDA', 'abs', 'rt_gmode'); a.op('CMP', 'imm', 4); a.op('BNE', 'rel', hires);
      a.op('JMP', 'abs', 'rt_mcplot');
      a.label(out); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
      a.label(hires);
      a.op('LDA', 'abs', av(0)); a.op('AND', 'imm', 7); a.op('TAX'); a.op('LDA', 'abx', 'rt_bits');
      a.op('LDY', 'abs', 'rt_pmode'); a.op('BEQ', 'rel', hset); a.op('CPY', 'imm', 1); a.op('BEQ', 'rel', hclr);
      a.op('LDY', 'imm', 0); a.op('AND', 'izy', PTR); a.op('BEQ', 'rel', z); a.op('LDA', 'imm', 1); a.label(z); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(hclr); a.op('EOR', 'imm', 0xff); a.op('LDY', 'imm', 0); a.op('AND', 'izy', PTR); a.op('STA', 'izy', PTR); a.op('RTS');
      a.label(hset);
      a.op('LDY', 'imm', 0); a.op('ORA', 'izy', PTR); a.op('STA', 'izy', PTR);
      // the cell takes the pen colour (one per 8x8 cell: the C64's "colour clash")
      a.op('LDA', 'abs', 'rt_pen'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('STA', 'zp', T4);
      a.op('LDA', 'izy', T2); a.op('AND', 'imm', 0x0f); a.op('ORA', 'zp', T4); a.op('STA', 'izy', T2); a.op('RTS');
      a.label('rt_bits'); a.bytes(0x80, 0x40, 0x20, 0x10, 8, 4, 2, 1);

      // multicolour: bits 01 = screen top 4 bits, 10 = screen bottom 4 bits, 11 = colour RAM, 00 = background
      a.label('rt_mcplot');
      a.op('LDA', 'abs', av(0)); a.op('AND', 'imm', 6); a.op('LSR', 'acc'); a.op('TAX');
      a.op('LDA', 'abx', 'rt_mcmask'); a.op('STA', 'zp', T4);
      a.op('LDY', 'abs', 'rt_pmode'); a.op('CPY', 'imm', 2); a.op('BNE', 'rel', mset);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', PTR); a.op('AND', 'zp', T4); a.op('BEQ', 'rel', z2); a.op('LDA', 'imm', 1); a.label(z2); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(mset);
      a.op('CPY', 'imm', 1); a.op('BNE', 'rel', 'rt_mcpen'); a.op('JMP', 'abs', put0);
      a.label('rt_mcpen');
      a.op('LDA', 'abs', 0xd021); a.op('AND', 'imm', 15); a.op('STA', 'zp', T3);
      a.op('LDA', 'abs', 'rt_pen'); a.op('AND', 'imm', 15); a.op('CMP', 'zp', T3); a.op('BNE', 'rel', 'rt_mcslot'); a.op('JMP', 'abs', put0);
      a.label('rt_mcslot');
      a.op('STA', 'zp', T3 + 1);
      a.op('LDA', 'zp', T2); a.op('STA', 'zp', T0); a.op('LDA', 'zp', T2 + 1); a.op('CLC'); a.op('ADC', 'imm', (0xd8 - (a.screen >> 8)) & 0xff); a.op('STA', 'zp', T0 + 1);
      a.op('LDY', 'imm', 0);
      // a colour the cell already has?
      a.op('LDA', 'izy', T2); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('CMP', 'zp', T3 + 1); a.op('BEQ', 'rel', v1);
      a.op('LDA', 'izy', T2); a.op('AND', 'imm', 15); a.op('CMP', 'zp', T3 + 1); a.op('BEQ', 'rel', v2);
      a.op('LDA', 'izy', T0); a.op('AND', 'imm', 15); a.op('CMP', 'zp', T3 + 1); a.op('BEQ', 'rel', v3);
      // else one still unused (the background colour), else the colour RAM one
      a.op('LDA', 'izy', T2); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('LSR', 'acc'); a.op('CMP', 'zp', T3); a.op('BEQ', 'rel', take1);
      a.op('LDA', 'izy', T2); a.op('AND', 'imm', 15); a.op('CMP', 'zp', T3); a.op('BEQ', 'rel', take2);
      a.op('LDA', 'zp', T3 + 1); a.op('STA', 'izy', T0); a.op('JMP', 'abs', v3);
      a.label(take1);
      a.op('LDA', 'izy', T2); a.op('AND', 'imm', 0x0f); a.op('STA', 'zp', T1);
      a.op('LDA', 'zp', T3 + 1); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ORA', 'zp', T1); a.op('STA', 'izy', T2);
      a.op('JMP', 'abs', v1);
      a.label(take2);
      a.op('LDA', 'izy', T2); a.op('AND', 'imm', 0xf0); a.op('ORA', 'zp', T3 + 1); a.op('STA', 'izy', T2);
      a.op('JMP', 'abs', v2);
      a.label(v1); a.op('LDA', 'imm', 0x55); a.op('BNE', 'rel', put);
      a.label(v2); a.op('LDA', 'imm', 0xaa); a.op('BNE', 'rel', put);
      a.label(v3); a.op('LDA', 'imm', 0xff); a.op('BNE', 'rel', put);
      a.label(put0); a.op('LDA', 'imm', 0);
      a.label(put);
      a.op('AND', 'zp', T4); a.op('STA', 'zp', T1);
      a.op('LDA', 'zp', T4); a.op('EOR', 'imm', 0xff); a.op('LDY', 'imm', 0); a.op('AND', 'izy', PTR); a.op('ORA', 'zp', T1); a.op('STA', 'izy', PTR);
      a.op('RTS');
      a.label('rt_mcmask'); a.bytes(0xc0, 0x30, 0x0c, 0x03);
    },
  },

  /** wait until the beam reaches line A/X (0-311; past the last line: no wait) */
  wraster: {
    deps: [], emit: (a) => {
      const l = a.fresh(), r = a.fresh();
      a.op('CPX', 'imm', 2); a.op('BCS', 'rel', r);
      a.op('STA', 'zp', T4); a.op('STX', 'zp', T4 + 1);
      a.label(l);
      a.op('LDA', 'abs', 0xd012); a.op('CMP', 'zp', T4); a.op('BNE', 'rel', l);
      a.op('LDA', 'abs', 0xd011); a.op('ROL', 'acc'); a.op('LDA', 'imm', 0); a.op('ROL', 'acc'); a.op('CMP', 'zp', T4 + 1); a.op('BNE', 'rel', l);
      a.label(r); a.op('RTS');
    },
  },

  /** copy rt_av+4/5 bytes from rt_av to rt_av+2 (overlapping is fine) */
  copy: {
    deps: [], emit: (a) => {
      a.bss(AV, 12);
      const done = a.fresh(), bwd = a.fresh(), fl = a.fresh(), f1 = a.fresh(), f2 = a.fresh(), f3 = a.fresh(), bl = a.fresh(), b1 = a.fresh(), b2 = a.fresh(), b3 = a.fresh();
      a.op('LDA', 'abs', av(4)); a.op('ORA', 'abs', av(5)); a.op('BEQ', 'rel', done);
      // destination above the source: copy from the end down
      a.op('LDA', 'abs', av(0)); a.op('CMP', 'abs', av(2)); a.op('LDA', 'abs', av(1)); a.op('SBC', 'abs', av(3)); a.op('BCC', 'rel', bwd);
      a.op('LDA', 'abs', av(0)); a.op('STA', 'zp', PTR); a.op('LDA', 'abs', av(1)); a.op('STA', 'zp', PTR + 1);
      a.op('LDA', 'abs', av(2)); a.op('STA', 'zp', T2); a.op('LDA', 'abs', av(3)); a.op('STA', 'zp', T2 + 1);
      a.op('LDY', 'imm', 0);
      a.label(fl);
      a.op('LDA', 'izy', PTR); a.op('STA', 'izy', T2);
      a.op('INC', 'zp', PTR); a.op('BNE', 'rel', f1); a.op('INC', 'zp', PTR + 1); a.label(f1);
      a.op('INC', 'zp', T2); a.op('BNE', 'rel', f2); a.op('INC', 'zp', T2 + 1); a.label(f2);
      a.op('LDA', 'abs', av(4)); a.op('BNE', 'rel', f3); a.op('DEC', 'abs', av(5)); a.label(f3); a.op('DEC', 'abs', av(4));
      a.op('LDA', 'abs', av(4)); a.op('ORA', 'abs', av(5)); a.op('BNE', 'rel', fl);
      a.label(done); a.op('RTS');
      a.label(bwd);
      // PTR = source + length - 1, T2 = destination + length - 1
      a.op('CLC'); a.op('LDA', 'abs', av(0)); a.op('ADC', 'abs', av(4)); a.op('STA', 'zp', PTR); a.op('LDA', 'abs', av(1)); a.op('ADC', 'abs', av(5)); a.op('STA', 'zp', PTR + 1);
      a.op('CLC'); a.op('LDA', 'abs', av(2)); a.op('ADC', 'abs', av(4)); a.op('STA', 'zp', T2); a.op('LDA', 'abs', av(3)); a.op('ADC', 'abs', av(5)); a.op('STA', 'zp', T2 + 1);
      a.op('LDY', 'imm', 0);
      a.label(bl);
      a.op('LDA', 'zp', PTR); a.op('BNE', 'rel', b1); a.op('DEC', 'zp', PTR + 1); a.label(b1); a.op('DEC', 'zp', PTR);
      a.op('LDA', 'zp', T2); a.op('BNE', 'rel', b2); a.op('DEC', 'zp', T2 + 1); a.label(b2); a.op('DEC', 'zp', T2);
      a.op('LDA', 'izy', PTR); a.op('STA', 'izy', T2);
      a.op('LDA', 'abs', av(4)); a.op('BNE', 'rel', b3); a.op('DEC', 'abs', av(5)); a.label(b3); a.op('DEC', 'abs', av(4));
      a.op('LDA', 'abs', av(4)); a.op('ORA', 'abs', av(5)); a.op('BNE', 'rel', bl);
      a.op('RTS');
    },
  },

  /** fill rt_av+2/3 bytes from rt_av with rt_av+4 */
  fillmem: {
    deps: [], emit: (a) => {
      a.bss(AV, 12);
      const l = a.fresh(), s1 = a.fresh(), s2 = a.fresh(), done = a.fresh();
      a.op('LDA', 'abs', av(0)); a.op('STA', 'zp', PTR); a.op('LDA', 'abs', av(1)); a.op('STA', 'zp', PTR + 1);
      a.op('LDY', 'imm', 0);
      a.label(l);
      a.op('LDA', 'abs', av(2)); a.op('ORA', 'abs', av(3)); a.op('BEQ', 'rel', done);
      a.op('LDA', 'abs', av(4)); a.op('STA', 'izy', PTR);
      a.op('INC', 'zp', PTR); a.op('BNE', 'rel', s1); a.op('INC', 'zp', PTR + 1); a.label(s1);
      a.op('LDA', 'abs', av(2)); a.op('BNE', 'rel', s2); a.op('DEC', 'abs', av(3)); a.label(s2); a.op('DEC', 'abs', av(2));
      a.op('JMP', 'abs', l);
      a.label(done); a.op('RTS');
    },
  },

  /**
   * line from (rt_av, rt_av+2) to (rt_av+4, rt_av+6), 16-bit signed: Bresenham in machine code, one
   * rt_plot per pixel (the pen and plot mode as set). Points off the bitmap are skipped by plot.
   */
  line: {
    deps: ['plot'], emit: (a) => {
      a.bss(AV, 12);
      for (const n of ['lx', 'ly', 'lx2', 'ly2', 'ldx', 'ldy', 'lsx', 'lsy', 'le', 'le2']) a.bss('rt_' + n, 2);
      const v = (n: string, off = 0) => ({ l: 'rt_' + n, off });
      const mov = (dst: Operand, src: Operand) => {
        for (const o of [0, 1]) { a.op('LDA', 'abs', off(src, o)); a.op('STA', 'abs', off(dst, o)); }
      };
      const add = (dst: Operand, x: Operand, y: Operand) => {
        a.op('CLC'); for (const o of [0, 1]) { a.op('LDA', 'abs', off(x, o)); a.op('ADC', 'abs', off(y, o)); a.op('STA', 'abs', off(dst, o)); }
      };
      const sub = (dst: Operand, x: Operand, y: Operand) => {
        a.op('SEC'); for (const o of [0, 1]) { a.op('LDA', 'abs', off(x, o)); a.op('SBC', 'abs', off(y, o)); a.op('STA', 'abs', off(dst, o)); }
      };
      const neg = (n: Operand) => {
        a.op('SEC'); for (const o of [0, 1]) { a.op('LDA', 'imm', 0); a.op('SBC', 'abs', off(n, o)); a.op('STA', 'abs', off(n, o)); }
      };
      const set = (n: Operand, val: number) => { a.op('LDA', 'imm', val & 0xff); a.op('STA', 'abs', off(n, 0)); a.op('LDA', 'imm', (val >> 8) & 0xff); a.op('STA', 'abs', off(n, 1)); };
      /** branch to `to` when x - y < 0 (signed) */
      const ifLess = (x: Operand, y: Operand, to: string) => {
        const nv = a.fresh();
        a.op('SEC'); a.op('LDA', 'abs', off(x, 0)); a.op('SBC', 'abs', off(y, 0)); a.op('LDA', 'abs', off(x, 1)); a.op('SBC', 'abs', off(y, 1));
        a.op('BVC', 'rel', nv); a.op('EOR', 'imm', 0x80); a.label(nv); a.op('BMI', 'rel', to);
      };
      const xpos = a.fresh(), ydone = a.fresh(), loop = a.fresh(), notEnd = a.fresh(), skipX = a.fresh(), skipY = a.fresh(), dyPos = a.fresh();
      mov(v('lx'), av(0)); mov(v('ly'), av(2)); mov(v('lx2'), av(4)); mov(v('ly2'), av(6));
      // dx = |x2 - x1|, sx = +1 / -1
      sub(v('ldx'), v('lx2'), v('lx')); set(v('lsx'), 1);
      a.op('LDA', 'abs', v('ldx', 1)); a.op('BPL', 'rel', xpos); neg(v('ldx')); set(v('lsx'), 0xffff); a.label(xpos);
      // dy = -|y2 - y1|, sy = +1 / -1
      sub(v('ldy'), v('ly2'), v('ly')); set(v('lsy'), 0xffff);
      a.op('LDA', 'abs', v('ldy', 1)); a.op('BMI', 'rel', ydone);
      a.label(dyPos); neg(v('ldy')); set(v('lsy'), 1);
      a.label(ydone);
      add(v('le'), v('ldx'), v('ldy'));
      a.label(loop);
      mov(av(0), v('lx')); mov(av(2), v('ly')); a.op('JSR', 'abs', 'rt_plot');
      // at the end point: done
      for (const [p, q] of [['lx', 'lx2'], ['ly', 'ly2']]) for (const o of [0, 1]) { a.op('LDA', 'abs', v(p, o)); a.op('CMP', 'abs', v(q, o)); a.op('BNE', 'rel', notEnd); }
      a.op('RTS');
      a.label(notEnd);
      add(v('le2'), v('le'), v('le'));
      // e2 >= dy: step x
      ifLess(v('le2'), v('ldy'), skipX); add(v('le'), v('le'), v('ldy')); add(v('lx'), v('lx'), v('lsx')); a.label(skipX);
      // e2 <= dx: step y
      ifLess(v('ldx'), v('le2'), skipY); add(v('le'), v('le'), v('ldx')); add(v('ly'), v('ly'), v('lsy')); a.label(skipY);
      a.op('JMP', 'abs', loop);
    },
  },

  /** column A (0-39) of every row: a space in the text colour (shift screen left / right) */
  blankcol: {
    deps: [], emit: (a) => {
      const l = a.fresh(), n = a.fresh();
      a.op('STA', 'zp', PTR); a.op('LDA', 'imm', a.screen >> 8); a.op('STA', 'zp', PTR + 1);
      a.op('LDX', 'imm', 25);
      a.label(l);
      a.op('LDY', 'imm', 0); a.op('LDA', 'imm', 32); a.op('STA', 'izy', PTR);
      // the same cell in the colour RAM
      a.op('LDA', 'zp', PTR + 1); a.op('PHA'); a.op('CLC'); a.op('ADC', 'imm', (0xd8 - (a.screen >> 8)) & 0xff); a.op('STA', 'zp', PTR + 1);
      a.op('LDA', 'abs', 0x0286); a.op('STA', 'izy', PTR);
      a.op('PLA'); a.op('STA', 'zp', PTR + 1);
      a.op('CLC'); a.op('LDA', 'zp', PTR); a.op('ADC', 'imm', 40); a.op('STA', 'zp', PTR); a.op('BCC', 'rel', n); a.op('INC', 'zp', PTR + 1); a.label(n);
      a.op('DEX'); a.op('BNE', 'rel', l); a.op('RTS');
    },
  },

  /**
   * shift screen left / right / up / down: the screen and its colours move one cell. Each pass of the
   * loop moves one column (left, right) or one column of 24 rows (up, down) with LDA/STA abs,X, about
   * 10 cycles a byte: the whole screen and colour RAM in a little under one frame.
   */
  shl: { deps: ['blankcol'], emit: (a) => shiftCols(a, 'left') },
  shr: { deps: ['blankcol'], emit: (a) => shiftCols(a, 'right') },
  shu: { deps: ['blankrow'], emit: (a) => shiftRows(a, 'up') },
  shd: { deps: ['blankrow'], emit: (a) => shiftRows(a, 'down') },

  /** row A (0-24): spaces in the text colour */
  blankrow: {
    deps: ['rows'], emit: (a) => {
      const l = a.fresh();
      a.op('TAX'); a.op('LDA', 'abx', 'rt_rowlo'); a.op('STA', 'zp', PTR); a.op('STA', 'zp', T0);
      a.op('LDA', 'abx', 'rt_rowhi'); a.op('STA', 'zp', PTR + 1); a.op('CLC'); a.op('ADC', 'imm', (0xd8 - (a.screen >> 8)) & 0xff); a.op('STA', 'zp', T0 + 1);
      a.op('LDY', 'imm', 39);
      a.label(l); a.op('LDA', 'imm', 32); a.op('STA', 'izy', PTR); a.op('LDA', 'abs', 0x0286); a.op('STA', 'izy', T0); a.op('DEY'); a.op('BPL', 'rel', l);
      a.op('RTS');
    },
  },

  /** sys: jump to the address written into rt_sys+1/2 (JSR here returns to the program) */
  sys: { deps: [], emit: (a) => { a.op('JMP', 'abs', 0); } },
  /** the same for raster procedures (an interrupt must not change the main program's target) */
  sysi: { deps: [], emit: (a) => { a.op('JMP', 'abs', 0); } },
};

/** shift screen left / right: 39 columns, each one all 25 rows of the screen and the colour RAM */
function shiftCols(a: Asm, dir: 'left' | 'right'): void {
  const scr = a.screen, col = 0xd800, loop = a.fresh(), out = a.fresh();
  const left = dir === 'left';
  a.op('LDX', 'imm', left ? 0 : 38);
  a.label(loop);
  for (let r = 0; r < 25; r++) {
    for (const base of [scr, col]) {
      const row = base + r * 40;
      a.op('LDA', 'abx', left ? row + 1 : row); a.op('STA', 'abx', left ? row : row + 1);
    }
  }
  if (left) { a.op('INX'); a.op('CPX', 'imm', 39); a.op('BEQ', 'rel', out); }
  else { a.op('DEX'); a.op('BMI', 'rel', out); }
  a.op('JMP', 'abs', loop);
  a.label(out);
  a.op('LDA', 'imm', left ? 39 : 0); a.op('JMP', 'abs', 'rt_blankcol');
}

/** shift screen up / down: 40 columns of 24 rows each (down from the bottom row, so nothing is copied twice) */
function shiftRows(a: Asm, dir: 'up' | 'down'): void {
  const scr = a.screen, col = 0xd800, loop = a.fresh(), out = a.fresh();
  const up = dir === 'up';
  a.op('LDX', 'imm', 39);
  a.label(loop);
  for (let k = 0; k < 24; k++) {
    const r = up ? k : 23 - k;
    for (const base of [scr, col]) {
      const row = base + r * 40;
      a.op('LDA', 'abx', up ? row + 40 : row); a.op('STA', 'abx', up ? row : row + 40);
    }
  }
  a.op('DEX'); a.op('BMI', 'rel', out);
  a.op('JMP', 'abs', loop);
  a.label(out);
  a.op('LDA', 'imm', up ? 24 : 0); a.op('JMP', 'abs', 'rt_blankrow');
}

export const GFX_NOTES: Record<string, string> = {
  cellad: 'finds a screen cell', setchar: 'puts a character on the screen', setcolour: 'colours a screen cell', getchar: 'reads a screen cell',
  getcolour: 'reads a cell colour', mode: 'changes the screen mode', blankcol: 'clears a screen column', blankrow: 'clears a screen row', shl: 'shifts the screen left', shr: 'shifts the screen right', shu: 'shifts the screen up', shd: 'shifts the screen down', line: 'draws a line', textreset: 'puts the text screen back', bclear: 'clears the bitmap',
  plot: 'draws or tests a pixel', wraster: 'waits for a raster line', copy: 'copies memory', fillmem: 'fills memory', sys: 'calls machine code', sysi: 'calls machine code (raster procedures)',
};
