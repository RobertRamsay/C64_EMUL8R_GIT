// EMUL8R BASIC runtime: machine-code routines the compiled program calls.
// Only the routines a program uses are included. Numbers are 16-bit signed,
// passed in A (low byte) and X (high byte).

import type { Asm } from './asm';
import { SPRITE_ROUTINES } from './sprites-rt';
import { SOUND_ROUTINES } from './sound-rt';
import { GFX_NOTES, GFX_ROUTINES } from './gfx-rt';
import { TEXT_NOTES, TEXT_ROUTINES } from './text-rt';
import { INPUT_NOTES, INPUT_ROUTINES } from './input-rt';
import { DISK_NOTES, DISK_ROUTINES } from './disk-rt';
import { ULTIMATE_NOTES, ULTIMATE_ROUTINES } from './ultimate-rt';

// zero page: BASIC's work areas, free while a compiled program runs
export const T0 = 0xfb, T1 = 0xfd, T2 = 0x22, T3 = 0x24, T4 = 0x26, PTR = 0x57;
export const CHROUT = 0xffd2, GETIN = 0xffe4, PLOT = 0xfff0;

type Routine = { deps: string[]; emit: (a: Asm) => void };

const neg = (zp: number) => (a: Asm) => {
  a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'zp', zp); a.op('STA', 'zp', zp);
  a.op('LDA', 'imm', 0); a.op('SBC', 'zp', zp + 1); a.op('STA', 'zp', zp + 1); a.op('RTS');
};

const ROUTINES: Record<string, Routine> = {
  negT0: { deps: [], emit: neg(T0) },
  negT1: { deps: [], emit: neg(T1) },
  negT3: { deps: [], emit: neg(T3) },

  /**
   * Sorts numbers in place, smallest first (a Shell sort): from the address in rt_slo to the one in
   * PTR (the last number). T4 = the gap in bytes, T3 = the number being placed, T2 its value.
   */
  sort: {
    deps: [], emit: (a) => {
      const gap = a.fresh(), odd = a.fresh(), go = a.fresh(), il = a.fresh(), on = a.fresh(), jl = a.fresh(), v = a.fresh(), place = a.fresh(), more = a.fresh(), half = a.fresh();
      a.bss('rt_slo', 2);
      a.op('SEC'); a.op('LDA', 'zp', PTR); a.op('SBC', 'abs', 'rt_slo'); a.op('STA', 'zp', T4); a.op('LDA', 'zp', PTR + 1); a.op('SBC', 'abs', { l: 'rt_slo', off: 1 }); a.op('STA', 'zp', T4 + 1);
      a.op('LDA', 'zp', T4); a.op('CLC'); a.op('ADC', 'imm', 2); a.op('STA', 'zp', T4); a.op('BCC', 'rel', gap); a.op('INC', 'zp', T4 + 1);
      // half the gap, kept odd so the passes mix; the last one is 1 number
      a.label(gap);
      a.op('LSR', 'zp', T4 + 1); a.op('LDA', 'zp', T4); a.op('ROR', 'acc'); a.op('AND', 'imm', 0xfe); a.op('STA', 'zp', T4); a.op('ORA', 'zp', T4 + 1); a.op('BNE', 'rel', half); a.op('RTS');
      a.label(half);
      a.op('LDA', 'zp', T4 + 1); a.op('BNE', 'rel', odd); a.op('LDA', 'zp', T4); a.op('CMP', 'imm', 4); a.op('BCC', 'rel', go);
      a.label(odd); a.op('LDA', 'zp', T4); a.op('ORA', 'imm', 2); a.op('STA', 'zp', T4);
      a.label(go);
      a.op('CLC'); a.op('LDA', 'abs', 'rt_slo'); a.op('ADC', 'zp', T4); a.op('STA', 'zp', T3); a.op('LDA', 'abs', { l: 'rt_slo', off: 1 }); a.op('ADC', 'zp', T4 + 1); a.op('STA', 'zp', T3 + 1);
      a.label(il);
      a.op('LDA', 'zp', PTR); a.op('CMP', 'zp', T3); a.op('LDA', 'zp', PTR + 1); a.op('SBC', 'zp', T3 + 1); a.op('BCS', 'rel', on); a.op('JMP', 'abs', gap);
      a.label(on);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T3); a.op('STA', 'zp', T2); a.op('INY'); a.op('LDA', 'izy', T3); a.op('STA', 'zp', T2 + 1);
      a.op('LDA', 'zp', T3); a.op('STA', 'zp', T0); a.op('LDA', 'zp', T3 + 1); a.op('STA', 'zp', T0 + 1);
      a.label(jl);
      // T1: the number one gap before; bigger ones move up
      a.op('SEC'); a.op('LDA', 'zp', T0); a.op('SBC', 'zp', T4); a.op('STA', 'zp', T1); a.op('LDA', 'zp', T0 + 1); a.op('SBC', 'zp', T4 + 1); a.op('STA', 'zp', T1 + 1); a.op('BCC', 'rel', place);
      a.op('LDA', 'zp', T1); a.op('CMP', 'abs', 'rt_slo'); a.op('LDA', 'zp', T1 + 1); a.op('SBC', 'abs', { l: 'rt_slo', off: 1 }); a.op('BCC', 'rel', place);
      a.op('LDY', 'imm', 0); a.op('LDA', 'zp', T2); a.op('CMP', 'izy', T1); a.op('INY'); a.op('LDA', 'zp', T2 + 1); a.op('SBC', 'izy', T1); a.op('BVC', 'rel', v); a.op('EOR', 'imm', 0x80);
      a.label(v); a.op('BPL', 'rel', place);
      a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('DEY'); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0);
      a.op('LDA', 'zp', T1); a.op('STA', 'zp', T0); a.op('LDA', 'zp', T1 + 1); a.op('STA', 'zp', T0 + 1); a.op('JMP', 'abs', jl);
      a.label(place);
      a.op('LDY', 'imm', 0); a.op('LDA', 'zp', T2); a.op('STA', 'izy', T0); a.op('INY'); a.op('LDA', 'zp', T2 + 1); a.op('STA', 'izy', T0);
      a.op('CLC'); a.op('LDA', 'zp', T3); a.op('ADC', 'imm', 2); a.op('STA', 'zp', T3); a.op('BCC', 'rel', more); a.op('INC', 'zp', T3 + 1);
      a.label(more); a.op('JMP', 'abs', il);
    },
  },

  /** the numbers from rt_slo to PTR the other way round (after sort: biggest first) */
  sortrev: {
    deps: [], emit: (a) => {
      const l = a.fresh(), b = a.fresh(), n = a.fresh(), h = a.fresh(), d = a.fresh();
      a.bss('rt_slo', 2);
      a.op('LDA', 'abs', 'rt_slo'); a.op('STA', 'zp', T0); a.op('LDA', 'abs', { l: 'rt_slo', off: 1 }); a.op('STA', 'zp', T0 + 1);
      a.label(l);
      a.op('LDA', 'zp', T0); a.op('CMP', 'zp', PTR); a.op('LDA', 'zp', T0 + 1); a.op('SBC', 'zp', PTR + 1); a.op('BCS', 'rel', d);
      a.op('LDY', 'imm', 1);
      a.label(b); a.op('LDA', 'izy', T0); a.op('TAX'); a.op('LDA', 'izy', PTR); a.op('STA', 'izy', T0); a.op('TXA'); a.op('STA', 'izy', PTR); a.op('DEY'); a.op('BPL', 'rel', b);
      a.op('CLC'); a.op('LDA', 'zp', T0); a.op('ADC', 'imm', 2); a.op('STA', 'zp', T0); a.op('BCC', 'rel', n); a.op('INC', 'zp', T0 + 1);
      a.label(n);
      a.op('LDA', 'zp', PTR); a.op('SEC'); a.op('SBC', 'imm', 2); a.op('STA', 'zp', PTR); a.op('BCS', 'rel', h); a.op('DEC', 'zp', PTR + 1);
      a.label(h); a.op('JMP', 'abs', l);
      a.label(d); a.op('RTS');
    },
  },

  /** A/X = T1 * T0 (low 16 bits, so signed works too) */
  mul: {
    deps: [], emit: (a) => {
      const l = a.fresh(), s = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T3); a.op('STA', 'zp', T3 + 1); a.op('LDY', 'imm', 16);
      a.label(l);
      a.op('LSR', 'zp', T0 + 1); a.op('ROR', 'zp', T0); a.op('BCC', 'rel', s);
      a.op('CLC'); a.op('LDA', 'zp', T3); a.op('ADC', 'zp', T1); a.op('STA', 'zp', T3);
      a.op('LDA', 'zp', T3 + 1); a.op('ADC', 'zp', T1 + 1); a.op('STA', 'zp', T3 + 1);
      a.label(s);
      a.op('ASL', 'zp', T1); a.op('ROL', 'zp', T1 + 1); a.op('DEY'); a.op('BNE', 'rel', l);
      a.op('LDA', 'zp', T3); a.op('LDX', 'zp', T3 + 1); a.op('RTS');
    },
  },

  /** unsigned T1 / T0: quotient in T1, remainder in T3 */
  udiv: {
    deps: [], emit: (a) => {
      const l = a.fresh(), s = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T3); a.op('STA', 'zp', T3 + 1); a.op('LDY', 'imm', 16);
      a.label(l);
      a.op('ASL', 'zp', T1); a.op('ROL', 'zp', T1 + 1); a.op('ROL', 'zp', T3); a.op('ROL', 'zp', T3 + 1);
      a.op('LDA', 'zp', T3); a.op('SEC'); a.op('SBC', 'zp', T0); a.op('TAX');
      a.op('LDA', 'zp', T3 + 1); a.op('SBC', 'zp', T0 + 1); a.op('BCC', 'rel', s);
      a.op('STA', 'zp', T3 + 1); a.op('STX', 'zp', T3); a.op('INC', 'zp', T1);
      a.label(s);
      a.op('DEY'); a.op('BNE', 'rel', l); a.op('RTS');
    },
  },

  /** A/X = T1 / T0, signed, rounding towards zero */
  div: {
    deps: ['udiv', 'negT0', 'negT1'], emit: (a) => {
      const p1 = a.fresh(), p2 = a.fresh(), p3 = a.fresh();
      a.op('LDA', 'zp', T1 + 1); a.op('EOR', 'zp', T0 + 1); a.op('STA', 'zp', T4);
      a.op('LDA', 'zp', T1 + 1); a.op('BPL', 'rel', p1); a.op('JSR', 'abs', 'rt_negT1'); a.label(p1);
      a.op('LDA', 'zp', T0 + 1); a.op('BPL', 'rel', p2); a.op('JSR', 'abs', 'rt_negT0'); a.label(p2);
      a.op('JSR', 'abs', 'rt_udiv');
      a.op('LDA', 'zp', T4); a.op('BPL', 'rel', p3); a.op('JSR', 'abs', 'rt_negT1'); a.label(p3);
      a.op('LDA', 'zp', T1); a.op('LDX', 'zp', T1 + 1); a.op('RTS');
    },
  },

  /** A/X = T1 mod T0, signed (the result takes the sign of T1) */
  mod: {
    deps: ['udiv', 'negT0', 'negT1', 'negT3'], emit: (a) => {
      const p1 = a.fresh(), p2 = a.fresh(), p3 = a.fresh();
      a.op('LDA', 'zp', T1 + 1); a.op('STA', 'zp', T4);
      a.op('BPL', 'rel', p1); a.op('JSR', 'abs', 'rt_negT1'); a.label(p1);
      a.op('LDA', 'zp', T0 + 1); a.op('BPL', 'rel', p2); a.op('JSR', 'abs', 'rt_negT0'); a.label(p2);
      a.op('JSR', 'abs', 'rt_udiv');
      a.op('LDA', 'zp', T4); a.op('BPL', 'rel', p3); a.op('JSR', 'abs', 'rt_negT3'); a.label(p3);
      a.op('LDA', 'zp', T3); a.op('LDX', 'zp', T3 + 1); a.op('RTS');
    },
  },

  /** A/X = the square root of A/X, rounded down (0 for a negative number) */
  sqr: {
    deps: ['usqr'], emit: (a) => {
      const ok = a.fresh();
      a.op('CPX', 'imm', 0x80);
      a.op('BCC', 'rel', ok);
      a.op('LDA', 'imm', 0);
      a.op('TAX');
      a.label(ok);
      a.op('JMP', 'abs', 'rt_usqr');
    },
  },

  /** the same for 0-65535 */
  usqr: {
    deps: [], emit: (a) => {
      const l = a.fresh(), t = a.fresh(), no = a.fresh();
      a.op('STA', 'zp', T1);
      a.op('STX', 'zp', T1 + 1);
      a.op('LDA', 'imm', 0);
      a.op('STA', 'zp', T3);
      a.op('STA', 'zp', T3 + 1);
      a.op('STA', 'zp', T0);
      a.op('LDY', 'imm', 8);
      a.label(l);
      a.op('LDX', 'imm', 2);
      a.label(t);
      a.op('ASL', 'zp', T1);
      a.op('ROL', 'zp', T1 + 1);
      a.op('ROL', 'zp', T3);
      a.op('ROL', 'zp', T3 + 1);
      a.op('DEX');
      a.op('BNE', 'rel', t);
      a.op('STX', 'zp', T2 + 1);
      a.op('LDA', 'zp', T0);
      a.op('ASL', 'acc');
      a.op('ROL', 'zp', T2 + 1);
      a.op('ASL', 'acc');
      a.op('ROL', 'zp', T2 + 1);
      a.op('ORA', 'imm', 1);
      a.op('STA', 'zp', T2);
      a.op('ASL', 'zp', T0);
      a.op('LDA', 'zp', T3);
      a.op('SEC');
      a.op('SBC', 'zp', T2);
      a.op('TAX');
      a.op('LDA', 'zp', T3 + 1);
      a.op('SBC', 'zp', T2 + 1);
      a.op('BCC', 'rel', no);
      a.op('STA', 'zp', T3 + 1);
      a.op('STX', 'zp', T3);
      a.op('INC', 'zp', T0);
      a.label(no);
      a.op('DEY');
      a.op('BNE', 'rel', l);
      a.op('LDA', 'zp', T0);
      a.op('LDX', 'imm', 0);
      a.op('RTS');
    },
  },

  /** A/X = the sine of rt_av (degrees) times rt_av+2 */
  sin: {
    deps: ['mod', 'negT1'], emit: (a) => {
      a.bss('rt_av', 12);
      const av = (off: number) => ({ l: 'rt_av', off });
      const pos = a.fresh(), half = a.fresh(), low = a.fresh(), q1 = a.fresh(), top = a.fresh(), sp = a.fresh(), l = a.fresh(), no = a.fresh(), ok = a.fresh(), tab = a.fresh();
      a.op('LDA', 'abs', av(0));
      a.op('STA', 'zp', T1);
      a.op('LDA', 'abs', av(1));
      a.op('STA', 'zp', T1 + 1);
      a.op('LDA', 'imm', 360 & 255);
      a.op('STA', 'zp', T0);
      a.op('LDA', 'imm', 360 >> 8);
      a.op('STA', 'zp', T0 + 1);
      a.op('JSR', 'abs', 'rt_mod');
      a.op('STA', 'zp', T1);
      a.op('STX', 'zp', T1 + 1);
      a.op('CPX', 'imm', 0x80);
      a.op('BCC', 'rel', pos);
      a.op('CLC');
      a.op('ADC', 'imm', 360 & 255);
      a.op('STA', 'zp', T1);
      a.op('TXA');
      a.op('ADC', 'imm', 360 >> 8);
      a.op('STA', 'zp', T1 + 1);
      a.label(pos);
      a.op('LDY', 'imm', 0);
      a.op('LDA', 'zp', T1 + 1);
      a.op('BNE', 'rel', half);
      a.op('LDA', 'zp', T1);
      a.op('CMP', 'imm', 180);
      a.op('BCC', 'rel', low);
      a.label(half);
      a.op('LDY', 'imm', 0x80);
      a.op('LDA', 'zp', T1);
      a.op('SEC');
      a.op('SBC', 'imm', 180);
      a.label(low);
      a.op('CMP', 'imm', 91);
      a.op('BCC', 'rel', q1);
      a.op('STA', 'zp', T0);
      a.op('LDA', 'imm', 180);
      a.op('SEC');
      a.op('SBC', 'zp', T0);
      a.label(q1);
      a.op('TAX');
      a.op('TYA');
      a.op('EOR', 'abs', av(3));
      a.op('STA', 'zp', T4);
      a.op('LDA', 'abs', av(2));
      a.op('STA', 'zp', T1);
      a.op('LDA', 'abs', av(3));
      a.op('STA', 'zp', T1 + 1);
      a.op('BPL', 'rel', sp);
      a.op('STX', 'zp', T0);
      a.op('JSR', 'abs', 'rt_negT1');
      a.op('LDX', 'zp', T0);
      a.label(sp);
      // from 87 degrees the table would say 256: that's the size itself
      a.op('CPX', 'imm', 87);
      a.op('BCS', 'rel', top);
      a.op('LDA', 'abx', tab);
      a.op('STA', 'zp', T0);
      a.op('LDA', 'imm', 0);
      a.op('STA', 'zp', T3);
      a.op('STA', 'zp', T3 + 1);
      a.op('STA', 'zp', T2);
      a.op('LDY', 'imm', 8);
      a.label(l);
      a.op('ASL', 'zp', T3);
      a.op('ROL', 'zp', T3 + 1);
      a.op('ROL', 'zp', T2);
      a.op('ASL', 'zp', T0);
      a.op('BCC', 'rel', no);
      a.op('CLC');
      a.op('LDA', 'zp', T3);
      a.op('ADC', 'zp', T1);
      a.op('STA', 'zp', T3);
      a.op('LDA', 'zp', T3 + 1);
      a.op('ADC', 'zp', T1 + 1);
      a.op('STA', 'zp', T3 + 1);
      a.op('BCC', 'rel', no);
      a.op('INC', 'zp', T2);
      a.label(no);
      a.op('DEY');
      a.op('BNE', 'rel', l);
      a.op('LDA', 'zp', T3);
      a.op('ASL', 'acc');
      a.op('LDA', 'zp', T3 + 1);
      a.op('ADC', 'imm', 0);
      a.op('STA', 'zp', T1);
      a.op('LDA', 'zp', T2);
      a.op('ADC', 'imm', 0);
      a.op('STA', 'zp', T1 + 1);
      a.label(top);
      a.op('LDA', 'zp', T4);
      a.op('BPL', 'rel', ok);
      a.op('JSR', 'abs', 'rt_negT1');
      a.label(ok);
      a.op('LDA', 'zp', T1);
      a.op('LDX', 'zp', T1 + 1);
      a.op('RTS');
      a.label(tab);
      a.bytes(...Array.from({ length: 87 }, (_, d) => Math.round(Math.sin(d * Math.PI / 180) * 256)));
    },
  },

  /** A/X = the next data value (0 when it is text, or there is no more) */
  rdnum: {
    deps: ['dskip'], emit: (a) => {
      a.bss('rt_dptr', 2);
      a.bss('rt_dval', 2);
      const z = a.fresh();
      a.op('JSR', 'abs', 'rt_dskip');
      a.op('CMP', 'imm', 0xff);
      a.op('BNE', 'rel', z);
      a.op('LDA', 'abs', 'rt_dval');
      a.op('LDX', 'abs', { l: 'rt_dval', off: 1 });
      a.op('RTS');
      a.label(z);
      a.op('LDA', 'imm', 0);
      a.op('TAX');
      a.op('RTS');
    },
  },

  /** (T0) = the next data text (empty when it is a number, or there is no more) */
  rdtext: {
    deps: ['dskip', 'tcopy'], emit: (a) => {
      a.bss('rt_dptr', 2);
      const z = a.fresh();
      a.op('JSR', 'abs', 'rt_dskip');
      a.op('CMP', 'imm', 0xfe);
      a.op('BCS', 'rel', z);
      a.op('JMP', 'abs', 'rt_tcopy');
      a.label(z);
      a.op('LDA', 'imm', 0);
      a.op('TAY');
      a.op('STA', 'izy', T0);
      a.op('RTS');
    },
  },

  /** step over the next data item: A = its kind ($FF number, in rt_dval; $FE the end; else text, at T1) */
  dskip: {
    deps: [], emit: (a) => {
      a.bss('rt_dptr', 2);
      a.bss('rt_dval', 2);
      const text = a.fresh(), add = a.fresh(), d = a.fresh();
      a.op('LDA', 'abs', 'rt_dptr');
      a.op('STA', 'zp', T1);
      a.op('LDA', 'abs', { l: 'rt_dptr', off: 1 });
      a.op('STA', 'zp', T1 + 1);
      a.op('LDY', 'imm', 0);
      a.op('LDA', 'izy', T1);
      a.op('CMP', 'imm', 0xfe);
      a.op('BEQ', 'rel', d);
      a.op('BCC', 'rel', text);
      a.op('INY');
      a.op('LDA', 'izy', T1);
      a.op('STA', 'abs', 'rt_dval');
      a.op('INY');
      a.op('LDA', 'izy', T1);
      a.op('STA', 'abs', { l: 'rt_dval', off: 1 });
      a.op('LDA', 'imm', 2);
      a.label(text);
      a.op('SEC');
      a.op('ADC', 'abs', 'rt_dptr');
      a.op('STA', 'abs', 'rt_dptr');
      a.op('BCC', 'rel', add);
      a.op('INC', 'abs', { l: 'rt_dptr', off: 1 });
      a.label(add);
      a.op('LDY', 'imm', 0);
      a.op('LDA', 'izy', T1);
      a.label(d);
      a.op('RTS');
    },
  },

  /** A/X = true while there is more data to read */
  dleft: {
    deps: [], emit: (a) => {
      a.bss('rt_dptr', 2);
      const y = a.fresh();
      a.op('LDA', 'abs', 'rt_dptr');
      a.op('STA', 'zp', T1);
      a.op('LDA', 'abs', { l: 'rt_dptr', off: 1 });
      a.op('STA', 'zp', T1 + 1);
      a.op('LDY', 'imm', 0);
      a.op('LDA', 'izy', T1);
      a.op('LDX', 'imm', 0xff);
      a.op('CMP', 'imm', 0xfe);
      a.op('BNE', 'rel', y);
      a.op('INX');
      a.label(y);
      a.op('TXA');
      a.op('RTS');
    },
  },

  /** print A/X as a signed number */
  prnum: {
    deps: ['negT1'], emit: (a) => {
      const pos = a.fresh(), nd = a.fresh(), sub = a.fresh(), dig = a.fresh(), pr = a.fresh(), skip = a.fresh(), tab = a.fresh();
      a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1);
      a.op('CPX', 'imm', 0x80); a.op('BCC', 'rel', pos);
      a.op('LDA', 'imm', 0x2d); a.op('JSR', 'abs', CHROUT); a.op('JSR', 'abs', 'rt_negT1');
      a.label(pos);
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T2); a.op('LDY', 'imm', 0);
      a.label(nd);
      a.op('LDX', 'imm', 0);
      a.label(sub);
      a.op('LDA', 'zp', T1); a.op('SEC'); a.op('SBC', 'aby', tab); a.op('STA', 'zp', T3);
      a.op('LDA', 'zp', T1 + 1); a.op('SBC', 'aby', { l: tab, off: 1 }); a.op('BCC', 'rel', dig);
      a.op('STA', 'zp', T1 + 1); a.op('LDA', 'zp', T3); a.op('STA', 'zp', T1); a.op('INX'); a.op('BNE', 'rel', sub);
      a.label(dig);
      a.op('TXA'); a.op('BNE', 'rel', pr); a.op('LDA', 'zp', T2); a.op('BNE', 'rel', pr); a.op('CPY', 'imm', 8); a.op('BNE', 'rel', skip);
      a.label(pr);
      a.op('TXA'); a.op('ORA', 'imm', 0x30); a.op('JSR', 'abs', CHROUT); a.op('LDA', 'imm', 1); a.op('STA', 'zp', T2);
      a.label(skip);
      a.op('INY'); a.op('INY'); a.op('CPY', 'imm', 10); a.op('BNE', 'rel', nd); a.op('RTS');
      a.label(tab);
      for (const v of [10000, 1000, 100, 10, 1]) a.word(v);
    },
  },

  /** print the zero-ended text at A/X */
  prstr: {
    deps: [], emit: (a) => {
      const l = a.fresh(), d = a.fresh();
      a.op('STA', 'zp', PTR); a.op('STX', 'zp', PTR + 1); a.op('LDY', 'imm', 0);
      a.label(l);
      a.op('LDA', 'izy', PTR); a.op('BEQ', 'rel', d); a.op('JSR', 'abs', CHROUT); a.op('INY'); a.op('BNE', 'rel', l);
      a.label(d); a.op('RTS');
    },
  },

  /** wait until the beam reaches the bottom border (line 251) */
  wf: {
    deps: [], emit: (a) => {
      const l1 = a.fresh(), l2 = a.fresh(), d = a.fresh();
      // first be above line 251, then wait to reach it: can't be missed even if an interrupt delays the loop
      // the low byte is read before the high bit, so a read across line 255 -> 256 counts as "past 251"
      a.label(l1);
      a.op('LDA', 'abs', 0xd012); a.op('BIT', 'abs', 0xd011); a.op('BMI', 'rel', l1);
      a.op('CMP', 'imm', 0xfb); a.op('BCS', 'rel', l1);
      a.label(l2);
      a.op('LDA', 'abs', 0xd012); a.op('BIT', 'abs', 0xd011); a.op('BMI', 'rel', d);
      a.op('CMP', 'imm', 0xfb); a.op('BCC', 'rel', l2);
      a.label(d); a.op('RTS');
    },
  },

  /** wait A/X frames */
  wfn: {
    deps: ['wf'], emit: (a) => {
      const l = a.fresh(), s = a.fresh(), d = a.fresh();
      a.op('STA', 'zp', T0); a.op('STX', 'zp', T0 + 1);
      a.label(l);
      a.op('LDA', 'zp', T0 + 1); a.op('BMI', 'rel', d); a.op('ORA', 'zp', T0); a.op('BEQ', 'rel', d);
      a.op('JSR', 'abs', 'rt_wf');
      a.op('LDA', 'zp', T0); a.op('BNE', 'rel', s); a.op('DEC', 'zp', T0 + 1); a.label(s); a.op('DEC', 'zp', T0);
      a.op('JMP', 'abs', l);
      a.label(d); a.op('RTS');
    },
  },

  /** wait A/X seconds (50 frames each on PAL, 60 on NTSC) */
  wsec: {
    deps: ['mul', 'wfn'], emit: (a) => {
      const pal = a.fresh(), go = a.fresh();
      a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1);
      a.op('LDA', 'imm', 60); a.op('LDX', 'abs', 0x02a6); a.op('BEQ', 'rel', go);
      a.label(pal); a.op('LDA', 'imm', 50);
      a.label(go);
      a.op('STA', 'zp', T0); a.op('LDA', 'imm', 0); a.op('STA', 'zp', T0 + 1);
      a.op('JSR', 'abs', 'rt_mul'); a.op('JMP', 'abs', 'rt_wfn');
    },
  },

  /** wait for a key; the wait also gathers randomness for "randomize" */
  wkey: {
    deps: [], emit: (a) => {
      a.bss('rt_ent', 2);
      const l = a.fresh(), s = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', 0xc6);
      a.label(l);
      a.op('INC', 'abs', 'rt_ent'); a.op('BNE', 'rel', s); a.op('INC', 'abs', { l: 'rt_ent', off: 1 });
      a.label(s);
      a.op('JSR', 'abs', GETIN); a.op('BEQ', 'rel', l); a.op('RTS');
    },
  },

  /** next random number (16-bit xorshift 7,9,8) in A/X */
  rng: {
    deps: [], emit: (a) => {
      a.bss('rt_seed', 2);
      const lo = 'rt_seed', hi = { l: 'rt_seed', off: 1 };
      a.op('LDA', 'abs', hi); a.op('LSR', 'acc'); a.op('LDA', 'abs', lo); a.op('ROR', 'acc');
      a.op('EOR', 'abs', hi); a.op('STA', 'abs', hi); a.op('ROR', 'acc');
      a.op('EOR', 'abs', lo); a.op('STA', 'abs', lo); a.op('EOR', 'abs', hi); a.op('STA', 'abs', hi);
      a.op('LDA', 'abs', lo); a.op('LDX', 'abs', hi); a.op('RTS');
    },
  },

  /** A/X = random 0 .. A/X - 1 (0 when A/X <= 0) */
  rnd: {
    deps: ['rng', 'udiv'], emit: (a) => {
      const z = a.fresh();
      a.op('STA', 'zp', T0); a.op('STX', 'zp', T0 + 1);
      a.op('CPX', 'imm', 0x80); a.op('BCS', 'rel', z); a.op('ORA', 'zp', T0 + 1); a.op('BEQ', 'rel', z);
      a.op('JSR', 'abs', 'rt_rng'); a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1);
      a.op('JSR', 'abs', 'rt_udiv'); a.op('LDA', 'zp', T3); a.op('LDX', 'zp', T3 + 1); a.op('RTS');
      a.label(z); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** random seed = A/X (0 becomes 1: the generator needs a non-zero seed) */
  seedset: {
    deps: ['rng'], emit: (a) => {
      const d = a.fresh();
      a.op('STA', 'abs', 'rt_seed'); a.op('STX', 'abs', { l: 'rt_seed', off: 1 });
      a.op('ORA', 'abs', { l: 'rt_seed', off: 1 }); a.op('BNE', 'rel', d); a.op('INC', 'abs', 'rt_seed');
      a.label(d); a.op('RTS');
    },
  },

  /** mix the key-wait counter, a CIA timer, the raster line and the clock into the seed */
  randomize: {
    deps: ['rng'], emit: (a) => {
      a.bss('rt_ent', 2);
      const s = a.fresh();
      a.op('LDA', 'abs', 'rt_seed'); a.op('EOR', 'abs', 'rt_ent'); a.op('EOR', 'abs', 0xdc04); a.op('EOR', 'abs', 0xd012); a.op('EOR', 'zp', 0xa2);
      a.op('STA', 'abs', 'rt_seed');
      a.op('LDA', 'abs', { l: 'rt_seed', off: 1 }); a.op('EOR', 'abs', { l: 'rt_ent', off: 1 }); a.op('EOR', 'abs', 0xdc05); a.op('EOR', 'zp', 0xa1);
      a.op('STA', 'abs', { l: 'rt_seed', off: 1 });
      a.op('ORA', 'abs', 'rt_seed'); a.op('BNE', 'rel', s); a.op('INC', 'abs', 'rt_seed');
      a.label(s);
      a.op('JSR', 'abs', 'rt_rng'); a.op('JMP', 'abs', 'rt_rng');
    },
  },
};

/** Emit the used routines and everything they need. */
export function emitRuntime(a: Asm, used: Set<string>): void {
  const all = new Set<string>();
  const lib: Record<string, Routine> = { ...ROUTINES, ...SPRITE_ROUTINES, ...SOUND_ROUTINES, ...GFX_ROUTINES, ...TEXT_ROUTINES, ...INPUT_ROUTINES, ...DISK_ROUTINES, ...ULTIMATE_ROUTINES };
  const add = (n: string) => {
    if (all.has(n)) return;
    const r = lib[n];
    if (!r) throw new Error('internal: no runtime routine ' + n);
    all.add(n);
    r.deps.forEach(add);
  };
  used.forEach(add);
  for (const n of Object.keys(lib)) {
    if (!all.has(n)) continue;
    a.label('rt_' + n);
    lib[n].emit(a);
  }
}

/** What each runtime routine does, for the machine code view. */
export const RUNTIME_NOTES: Record<string, string> = {
  negT0: 'makes a number negative', negT1: 'makes a number negative', negT3: 'makes a number negative',
  sqr: 'square root', usqr: 'square root', sin: 'sine (and cosine)', rdnum: 'reads a number from the data', rdtext: 'reads text from the data', dskip: 'steps to the next data item', dleft: 'is there more data?',
  sort: 'sorts numbers', sortrev: 'turns a list round', mul: 'multiplies two numbers', udiv: 'divides (no signs)', div: 'divides two numbers', mod: 'remainder after dividing',
  prnum: 'prints a number', prstr: 'prints text', wf: 'waits for the next frame', wfn: 'waits a number of frames',
  wsec: 'waits a number of seconds', wkey: 'waits for a key', rng: 'next random number', rnd: 'random number below a limit',
  seedset: 'sets the random seed', randomize: 'mixes timing into the random seed',
  irqon: 'starts the once-a-frame sprite work', irqoff: 'hands the interrupt back to the KERNAL', sglide: 'works out a straight-line glide',
  sdrift: 'starts or stops drifting', shit: 'has the sprite touched another?', sbghit: 'has the sprite touched the background?',
  sedgehit: 'did the sprite reach the edge?', sndinit: 'sets up the SID', sndvol: 'sets volume and filter type', sndframe: 'plays the music and effects',
  effect: 'starts a sound effect', mget: 'reads a note', sprframe: 'moves and animates the sprites', shits: 'are these two sprites touching?', wfire: 'waits for fire', udiv24: 'divides big numbers',
  ...GFX_NOTES,
  ...TEXT_NOTES,
  ...INPUT_NOTES,
  ...DISK_NOTES,
  ...ULTIMATE_NOTES,
};

/** Names of the KERNAL routines programs call. */
export const KERNAL_NAMES: Record<number, string> = { [CHROUT]: 'CHROUT (KERNAL: print a character)', [GETIN]: 'GETIN (KERNAL: read a key)', [PLOT]: 'PLOT (KERNAL: move the cursor)' };
