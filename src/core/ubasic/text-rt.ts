// Ultimate BASIC runtime: text. A text value lives in a fixed buffer of 81
// bytes: its length (0-80), then the characters (PETSCII). Nothing is ever
// allocated or tidied up while the program runs, so text never pauses it.
//
// Pointers: T0 = the buffer being written (destination), T1 = the one read
// (source). T2-T4 are work space.

import type { Asm } from './asm';

const T0 = 0xfb, T1 = 0xfd, T2 = 0x22, T3 = 0x24, T4 = 0x26;
const CHROUT = 0xffd2, CHRIN = 0xffcf;
export const TEXT_MAX = 80;
export const TEXT_SIZE = TEXT_MAX + 1;

type RoutineDef = { deps: string[]; emit: (a: Asm) => void };

export const TEXT_ROUTINES: Record<string, RoutineDef> = {
  /** (T0) = (T1) */
  tcopy: {
    deps: [], emit: (a) => {
      const l = a.fresh(), d = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('TAY'); a.op('BEQ', 'rel', d);
      a.label(l); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('DEY'); a.op('BNE', 'rel', l);
      a.label(d); a.op('RTS');
    },
  },

  /** (T0) = (T0) + (T1), cut at 80 characters */
  tappend: {
    deps: [], emit: (a) => {
      const ok = a.fresh(), n1 = a.fresh(), l = a.fresh(), d = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T0); a.op('STA', 'zp', T2); a.op('LDA', 'izy', T1); a.op('STA', 'zp', T2 + 1);
      a.op('LDA', 'imm', TEXT_MAX); a.op('SEC'); a.op('SBC', 'zp', T2); a.op('CMP', 'zp', T2 + 1); a.op('BCS', 'rel', ok); a.op('STA', 'zp', T2 + 1);
      a.label(ok);
      a.op('LDA', 'zp', T0); a.op('STA', 'zp', T3); a.op('LDA', 'zp', T0 + 1); a.op('STA', 'zp', T3 + 1);
      a.op('CLC'); a.op('LDA', 'zp', T0); a.op('ADC', 'zp', T2); a.op('STA', 'zp', T0); a.op('BCC', 'rel', n1); a.op('INC', 'zp', T0 + 1); a.label(n1);
      a.op('LDY', 'zp', T2 + 1); a.op('BEQ', 'rel', d);
      a.label(l); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('DEY'); a.op('BNE', 'rel', l);
      a.label(d);
      a.op('LDA', 'zp', T2); a.op('CLC'); a.op('ADC', 'zp', T2 + 1); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T3); a.op('RTS');
    },
  },

  /** (T0) = its first A/X characters */
  tleft: {
    deps: [], emit: (a) => {
      const lo = a.fresh(), zero = a.fresh(), keep = a.fresh();
      a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', lo); a.op('BMI', 'rel', zero); a.op('RTS');
      a.label(zero); a.op('LDA', 'imm', 0); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0); a.op('RTS');
      a.label(lo); a.op('LDY', 'imm', 0); a.op('CMP', 'izy', T0); a.op('BCS', 'rel', keep); a.op('STA', 'izy', T0);
      a.label(keep); a.op('RTS');
    },
  },

  /** (T0) = its last A/X characters */
  tright: {
    deps: [], emit: (a) => {
      const lo = a.fresh(), zero = a.fresh(), keep = a.fresh(), l = a.fresh(), d = a.fresh();
      a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', lo); a.op('BMI', 'rel', zero); a.op('RTS');
      a.label(zero); a.op('LDA', 'imm', 0); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0); a.op('RTS');
      a.label(lo);
      a.op('STA', 'zp', T2); a.op('TAY'); a.op('BEQ', 'rel', zero);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T0); a.op('STA', 'zp', T2 + 1); a.op('CMP', 'zp', T2); a.op('BCC', 'rel', keep); a.op('BEQ', 'rel', keep);
      // T1 = T0 + (length - n): the kept part moves to the front
      a.op('SEC'); a.op('SBC', 'zp', T2); a.op('CLC'); a.op('ADC', 'zp', T0); a.op('STA', 'zp', T1); a.op('LDA', 'zp', T0 + 1); a.op('ADC', 'imm', 0); a.op('STA', 'zp', T1 + 1);
      a.op('LDY', 'imm', 1);
      a.label(l); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('CPY', 'zp', T2); a.op('BEQ', 'rel', d); a.op('INY'); a.op('BNE', 'rel', l);
      a.label(d); a.op('LDA', 'zp', T2); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0);
      a.label(keep); a.op('RTS');
    },
  },

  /** (T0) = its characters from position A/X (1 = the first) on */
  tdrop: {
    deps: [], emit: (a) => {
      const keep = a.fresh(), zero = a.fresh(), l = a.fresh(), d = a.fresh(), go = a.fresh();
      a.op('CPX', 'imm', 0); a.op('BMI', 'rel', keep); a.op('BNE', 'rel', zero);
      a.op('CMP', 'imm', 2); a.op('BCC', 'rel', keep);
      a.op('SEC'); a.op('SBC', 'imm', 1); a.op('STA', 'zp', T2);
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T0); a.op('STA', 'zp', T2 + 1); a.op('CMP', 'zp', T2); a.op('BEQ', 'rel', zero); a.op('BCS', 'rel', go);
      a.label(zero); a.op('LDA', 'imm', 0); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0);
      a.label(keep); a.op('RTS');
      a.label(go);
      a.op('LDA', 'zp', T2 + 1); a.op('SEC'); a.op('SBC', 'zp', T2); a.op('STA', 'zp', T3);
      a.op('LDA', 'zp', T0); a.op('CLC'); a.op('ADC', 'zp', T2); a.op('STA', 'zp', T1); a.op('LDA', 'zp', T0 + 1); a.op('ADC', 'imm', 0); a.op('STA', 'zp', T1 + 1);
      a.op('LDY', 'imm', 1);
      a.label(l); a.op('LDA', 'izy', T1); a.op('STA', 'izy', T0); a.op('CPY', 'zp', T3); a.op('BEQ', 'rel', d); a.op('INY'); a.op('BNE', 'rel', l);
      a.label(d); a.op('LDA', 'zp', T3); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0); a.op('RTS');
    },
  },

  /** (T0) = the one character with code A */
  tchr: {
    deps: [], emit: (a) => {
      a.op('LDY', 'imm', 1); a.op('STA', 'izy', T0); a.op('LDA', 'imm', 1); a.op('DEY'); a.op('STA', 'izy', T0); a.op('RTS');
    },
  },

  /** rt_numbuf = the number A/X as text */
  tstr: {
    deps: ['negT1'], emit: (a) => {
      a.bss('rt_numbuf', 8);
      const pos = a.fresh(), nd = a.fresh(), sub = a.fresh(), dig = a.fresh(), pr = a.fresh(), skip = a.fresh(), tab = a.fresh();
      a.op('STA', 'zp', T1); a.op('STX', 'zp', T1 + 1);
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T4);
      a.op('CPX', 'imm', 0x80); a.op('BCC', 'rel', pos);
      a.op('LDA', 'imm', 0x2d); a.op('STA', 'abs', { l: 'rt_numbuf', off: 1 }); a.op('INC', 'zp', T4); a.op('JSR', 'abs', 'rt_negT1');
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
      a.op('TXA'); a.op('ORA', 'imm', 0x30); a.op('LDX', 'zp', T4); a.op('STA', 'abx', { l: 'rt_numbuf', off: 1 }); a.op('INC', 'zp', T4);
      a.op('LDA', 'imm', 1); a.op('STA', 'zp', T2);
      a.label(skip);
      a.op('INY'); a.op('INY'); a.op('CPY', 'imm', 10); a.op('BNE', 'rel', nd);
      a.op('LDA', 'zp', T4); a.op('STA', 'abs', 'rt_numbuf'); a.op('RTS');
      a.label(tab);
      for (const v of [10000, 1000, 100, 10, 1]) a.word(v);
    },
  },

  /** A/X = the number at the start of (T1) (spaces first and a - are fine; 0 if there's none) */
  tval: {
    deps: ['negT3'], emit: (a) => {
      const sp = a.fresh(), s1 = a.fresh(), dig = a.fresh(), ok = a.fresh(), n1 = a.fresh(), done = a.fresh(), p = a.fresh(), ok0 = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('STA', 'zp', T2);
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T3); a.op('STA', 'zp', T3 + 1); a.op('STA', 'zp', T4);
      a.op('INY');
      a.label(sp);
      a.op('CPY', 'zp', T2); a.op('BEQ', 'rel', ok0); a.op('BCS', 'rel', done);
      a.label(ok0);
      a.op('LDA', 'izy', T1); a.op('CMP', 'imm', 0x20); a.op('BNE', 'rel', s1); a.op('INY'); a.op('BNE', 'rel', sp);
      a.label(s1);
      a.op('CMP', 'imm', 0x2d); a.op('BNE', 'rel', dig); a.op('INC', 'zp', T4); a.op('INY');
      a.label(dig);
      a.op('CPY', 'zp', T2); a.op('BEQ', 'rel', ok); a.op('BCS', 'rel', done);
      a.label(ok);
      a.op('LDA', 'izy', T1); a.op('SEC'); a.op('SBC', 'imm', 0x30); a.op('CMP', 'imm', 10); a.op('BCS', 'rel', done); a.op('STA', 'zp', T4 + 1);
      // result * 10 + digit
      a.op('ASL', 'zp', T3); a.op('ROL', 'zp', T3 + 1);
      a.op('LDA', 'zp', T3); a.op('STA', 'zp', T0); a.op('LDA', 'zp', T3 + 1); a.op('STA', 'zp', T0 + 1);
      a.op('ASL', 'zp', T3); a.op('ROL', 'zp', T3 + 1); a.op('ASL', 'zp', T3); a.op('ROL', 'zp', T3 + 1);
      a.op('CLC'); a.op('LDA', 'zp', T3); a.op('ADC', 'zp', T0); a.op('STA', 'zp', T3); a.op('LDA', 'zp', T3 + 1); a.op('ADC', 'zp', T0 + 1); a.op('STA', 'zp', T3 + 1);
      a.op('CLC'); a.op('LDA', 'zp', T3); a.op('ADC', 'zp', T4 + 1); a.op('STA', 'zp', T3); a.op('BCC', 'rel', n1); a.op('INC', 'zp', T3 + 1); a.label(n1);
      a.op('INY'); a.op('BNE', 'rel', dig);
      a.label(done);
      a.op('LDA', 'zp', T4); a.op('BEQ', 'rel', p); a.op('JSR', 'abs', 'rt_negT3');
      a.label(p); a.op('LDA', 'zp', T3); a.op('LDX', 'zp', T3 + 1); a.op('RTS');
    },
  },

  /** A/X = the code of the first character of (T1), 0 when it's empty */
  tasc: {
    deps: [], emit: (a) => {
      const z = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('BEQ', 'rel', z); a.op('INY'); a.op('LDA', 'izy', T1);
      a.label(z); a.op('LDX', 'imm', 0); a.op('RTS');
    },
  },

  /** A/X = -1, 0 or 1 as (T0) comes before, is the same as or comes after (T1) */
  tcmp: {
    deps: [], emit: (a) => {
      const l = a.fresh(), aend = a.fresh(), lt = a.fresh(), gt = a.fresh(), eq = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T0); a.op('STA', 'zp', T2); a.op('LDA', 'izy', T1); a.op('STA', 'zp', T2 + 1);
      a.label(l);
      a.op('CPY', 'zp', T2); a.op('BEQ', 'rel', aend);
      a.op('CPY', 'zp', T2 + 1); a.op('BEQ', 'rel', gt);
      a.op('INY'); a.op('LDA', 'izy', T0); a.op('CMP', 'izy', T1); a.op('BEQ', 'rel', l); a.op('BCC', 'rel', lt); a.op('BCS', 'rel', gt);
      a.label(aend); a.op('CPY', 'zp', T2 + 1); a.op('BEQ', 'rel', eq);
      a.label(lt); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
      a.label(gt); a.op('LDA', 'imm', 1); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(eq); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** A/X = where (T1) first appears in (T0), 1 = at the start; 0 when it isn't there */
  tinstr: {
    deps: [], emit: (a) => {
      const none = a.fresh(), outer = a.fresh(), inner = a.fresh(), next = a.fresh(), found = a.fresh(), one = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T0); a.op('STA', 'zp', T2); a.op('LDA', 'izy', T1); a.op('STA', 'zp', T2 + 1);
      a.op('BEQ', 'rel', one);
      a.op('LDA', 'zp', T2); a.op('CMP', 'zp', T2 + 1); a.op('BCC', 'rel', none);
      a.op('SEC'); a.op('SBC', 'zp', T2 + 1); a.op('STA', 'zp', T3);
      a.op('LDX', 'imm', 0);
      a.label(outer);
      a.op('STX', 'zp', T3 + 1);
      a.op('TXA'); a.op('CLC'); a.op('ADC', 'zp', T0); a.op('STA', 'zp', T4); a.op('LDA', 'zp', T0 + 1); a.op('ADC', 'imm', 0); a.op('STA', 'zp', T4 + 1);
      a.op('LDY', 'imm', 1);
      a.label(inner);
      a.op('LDA', 'izy', T4); a.op('CMP', 'izy', T1); a.op('BNE', 'rel', next); a.op('CPY', 'zp', T2 + 1); a.op('BEQ', 'rel', found); a.op('INY'); a.op('BNE', 'rel', inner);
      a.label(next);
      a.op('LDX', 'zp', T3 + 1); a.op('CPX', 'zp', T3); a.op('BEQ', 'rel', none); a.op('INX'); a.op('JMP', 'abs', outer);
      a.label(found); a.op('LDA', 'zp', T3 + 1); a.op('CLC'); a.op('ADC', 'imm', 1); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(one); a.op('LDA', 'imm', 1); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(none); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** print (T1) */
  tprint: {
    deps: [], emit: (a) => {
      const l = a.fresh(), d = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('STA', 'zp', T2); a.op('BEQ', 'rel', d);
      a.op('LDY', 'imm', 1);
      a.label(l); a.op('STY', 'zp', T2 + 1); a.op('LDA', 'izy', T1); a.op('JSR', 'abs', CHROUT);
      a.op('LDY', 'zp', T2 + 1); a.op('CPY', 'zp', T2); a.op('BEQ', 'rel', d); a.op('INY'); a.op('BNE', 'rel', l);
      a.label(d); a.op('RTS');
    },
  },

  /** (T0) = a line typed on the keyboard (RETURN ends it; up to 80 characters are kept) */
  tinput: {
    deps: [], emit: (a) => {
      const l = a.fresh(), d = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', T2);
      a.label(l);
      a.op('JSR', 'abs', CHRIN); a.op('CMP', 'imm', 13); a.op('BEQ', 'rel', d);
      a.op('STA', 'zp', T3); a.op('LDY', 'zp', T2); a.op('CPY', 'imm', TEXT_MAX); a.op('BCS', 'rel', l);
      a.op('INY'); a.op('STY', 'zp', T2); a.op('LDA', 'zp', T3); a.op('STA', 'izy', T0); a.op('JMP', 'abs', l);
      a.label(d); a.op('LDA', 'zp', T2); a.op('LDY', 'imm', 0); a.op('STA', 'izy', T0);
      // the KERNAL leaves the cursor on the typed line: go to the next one
      a.op('LDA', 'imm', 13); a.op('JMP', 'abs', CHROUT);
    },
  },
};

export const TEXT_NOTES: Record<string, string> = {
  tcopy: 'copies text', tappend: 'joins text on', tleft: 'keeps the start of the text', tright: 'keeps the end of the text',
  tdrop: 'drops the start of the text', tchr: 'makes a one-character text', tstr: 'turns a number into text', tval: 'reads a number from text',
  tasc: 'the code of the first character', tcmp: 'compares two texts', tinstr: 'finds text in text', tprint: 'prints text', tinput: 'reads a typed line',
};
