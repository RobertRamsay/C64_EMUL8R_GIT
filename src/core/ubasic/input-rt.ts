// Ultimate BASIC runtime: raster interrupts, the 1351 mouse and paddles.
//
// Raster table: up to 9 entries (8 of the program's procedures and the frame
// entry, the once-a-frame work at line 251), sorted by line. rt_rll = line,
// rt_rpl/rt_rph = the procedure's address (0 = the frame entry), rt_rn = how
// many, rt_ri = the entry the next interrupt is for. The interrupt handler
// itself is built by the compiler (it knows what the frame entry has to do).
// While a raster procedure runs, rt_rin is 1 and rt_rcur is its line: a
// change to the table made from inside it picks the next entry after that
// line (not after the beam, which may already be past entries due next).
//
// Mouse and paddles are read through the SID's POTX/POTY ($D419/$D41A). CIA 1
// port A bits 6/7 choose which control port they measure (bit 6 = port 1,
// bit 7 = port 2); after a change the SID needs a while (two of its 512-cycle
// measuring rounds) before the value is right, so rt_potsel waits then.

import type { Asm } from './asm';

type RoutineDef = { deps: string[]; emit: (a: Asm) => void };

/** the highest line "on raster" may use: the frame entry is at 251 */
export const RASTER_MAX = 250;
export const FRAME_LINE = 251;
export const RASTER_SLOTS = 9;

const tables = (a: Asm) => {
  a.bss('rt_rn', 1); a.bss('rt_ri', 1); a.bss('rt_rin', 1); a.bss('rt_rcur', 1); a.bss('rt_rcmp', 1);
  a.bss('rt_rsl', 1); a.bss('rt_rsa', 1); a.bss('rt_rsh', 1);
  a.bss('rt_rll', RASTER_SLOTS); a.bss('rt_rpl', RASTER_SLOTS); a.bss('rt_rph', RASTER_SLOTS);
};
const swap = (a: Asm, arr: string) => {
  a.op('LDA', 'abx', arr); a.op('PHA'); a.op('LDA', 'abx', { l: arr, off: -1 }); a.op('STA', 'abx', arr);
  a.op('PLA'); a.op('STA', 'abx', { l: arr, off: -1 });
};
/** Z set when entry X is the procedure at rt_rsa/rt_rsh */
const same = (a: Asm, no: string) => {
  a.op('LDA', 'abx', 'rt_rpl'); a.op('CMP', 'abs', 'rt_rsa'); a.op('BNE', 'rel', no);
  a.op('LDA', 'abx', 'rt_rph'); a.op('CMP', 'abs', 'rt_rsh');
};

export const INPUT_ROUTINES: Record<string, RoutineDef> = {
  /**
   * The next interrupt. From inside a raster procedure: the first entry after that procedure's
   * line, leaving the procedure itself out (it has had its turn this frame, wherever it moved
   * itself to); a raster interrupt the VIC-II noted meanwhile is cleared (the interrupt handler
   * checks for entries the beam has passed itself). From the main program (interrupts off): the
   * first entry after the beam's line, unless the entry that was next came due meanwhile (the
   * VIC-II has noted its interrupt: the compare register held its line until now). Then it is
   * the first entry from that line (rt_rold), and the noted interrupt is left to run it, unless
   * that entry has gone (no longer due): then it's cleared. Clearing it in the main program in
   * any other case could lose an interrupt that comes due while this runs.
   */
  rsync: {
    deps: [], emit: (a) => {
      tables(a);
      a.bss('rt_rge', 1); a.bss('rt_rold', 1);
      const main = a.fresh(), bm = a.fresh(), search = a.fresh(), lp = a.fresh(), cmp = a.fresh(), nx = a.fresh(), eq = a.fresh();
      const wrap = a.fresh(), found = a.fresh(), ack = a.fresh(), keep = a.fresh(), pend = a.fresh(), notin = a.fresh(), plain = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_rge');
      a.op('LDA', 'abs', 'rt_rin'); a.op('BEQ', 'rel', main);
      a.op('LDA', 'abs', 'rt_rcur'); a.op('JMP', 'abs', search);
      a.label(main);
      a.op('LDA', 'abs', 0xd019); a.op('AND', 'imm', 1); a.op('BNE', 'rel', pend);
      a.label(bm);
      a.op('LDA', 'abs', 0xd011); a.op('BMI', 'rel', wrap);
      a.op('LDA', 'abs', 0xd012); a.op('JMP', 'abs', search);
      a.label(pend);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_rge');
      a.op('LDA', 'abs', 'rt_rold');
      a.label(search); a.op('STA', 'abs', 'rt_rcmp'); a.op('LDX', 'imm', 0);
      a.label(lp);
      a.op('CPX', 'abs', 'rt_rn'); a.op('BCS', 'rel', wrap);
      // leave out the procedure that is running
      a.op('LDA', 'abs', 'rt_rin'); a.op('BEQ', 'rel', cmp);
      a.op('LDA', 'abx', 'rt_rpl'); a.op('CMP', 'abs', { l: 'rt_rjsr', off: 1 }); a.op('BNE', 'rel', cmp);
      a.op('LDA', 'abx', 'rt_rph'); a.op('CMP', 'abs', { l: 'rt_rjsr', off: 2 }); a.op('BEQ', 'rel', nx);
      a.label(cmp);
      a.op('LDA', 'abx', 'rt_rll'); a.op('CMP', 'abs', 'rt_rcmp'); a.op('BEQ', 'rel', eq); a.op('BCS', 'rel', found);
      a.label(nx); a.op('INX'); a.op('JMP', 'abs', lp);
      a.label(eq); a.op('LDA', 'abs', 'rt_rge'); a.op('BNE', 'rel', found); a.op('JMP', 'abs', nx);
      a.label(wrap); a.op('LDX', 'imm', 0);
      a.label(found); a.op('STX', 'abs', 'rt_ri'); a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 0xd012);
      a.op('LDA', 'abs', 'rt_rin'); a.op('BNE', 'rel', ack);
      a.op('LDA', 'abs', 'rt_rge'); a.op('BNE', 'rel', notin);
      // from the beam: did the old entry come due while this ran? then from its line instead
      a.label(plain);
      a.op('LDA', 'abs', 0xd019); a.op('AND', 'imm', 1); a.op('BNE', 'rel', pend);
      a.op('RTS');
      // from the old line: leave the noted interrupt when this entry is due, else clear it
      a.label(notin);
      a.op('LDA', 'abs', 0xd011); a.op('BMI', 'rel', keep);
      a.op('LDA', 'abx', 'rt_rll'); a.op('CMP', 'abs', 0xd012); a.op('BCC', 'rel', keep); a.op('BEQ', 'rel', keep);
      a.label(ack); a.op('LDA', 'imm', 1); a.op('STA', 'abs', 0xd019);
      a.label(keep); a.op('RTS');
    },
  },

  /** sort the table by line, then set up the next interrupt */
  rsort: {
    deps: ['rsync'], emit: (a) => {
      tables(a);
      const pass = a.fresh(), lp = a.fresh(), ok = a.fresh(), endp = a.fresh();
      a.label(pass);
      a.op('LDY', 'imm', 0); a.op('LDX', 'imm', 1);
      a.label(lp);
      a.op('CPX', 'abs', 'rt_rn'); a.op('BCS', 'rel', endp);
      a.op('LDA', 'abx', 'rt_rll'); a.op('CMP', 'abx', { l: 'rt_rll', off: -1 }); a.op('BCS', 'rel', ok);
      swap(a, 'rt_rll'); swap(a, 'rt_rpl'); swap(a, 'rt_rph');
      a.op('LDY', 'imm', 1);
      a.label(ok); a.op('INX'); a.op('BNE', 'rel', lp);
      a.label(endp); a.op('TYA'); a.op('BNE', 'rel', pass);
      a.op('JMP', 'abs', 'rt_rsync');
    },
  },

  /** on raster: the procedure at X (low) / Y (high) runs at line A (moved there if it's already in the table) */
  rsplit: {
    deps: ['rsort'], emit: (a) => {
      tables(a);
      const find = a.fresh(), nx = a.fresh(), add = a.fresh(), set = a.fresh(), out = a.fresh(), low = a.fresh();
      a.bss('rt_rold', 1);
      a.op('PHP'); a.op('SEI');
      a.op('STX', 'abs', 'rt_rsa'); a.op('STY', 'abs', 'rt_rsh');
      a.op('PHA'); a.op('LDX', 'abs', 'rt_ri'); a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 'rt_rold'); a.op('PLA');
      a.op('CMP', 'imm', RASTER_MAX + 1); a.op('BCC', 'rel', low); a.op('LDA', 'imm', RASTER_MAX);
      a.label(low); a.op('STA', 'abs', 'rt_rsl');
      a.op('LDX', 'imm', 0);
      a.label(find);
      a.op('CPX', 'abs', 'rt_rn'); a.op('BCS', 'rel', add);
      same(a, nx); a.op('BEQ', 'rel', set);
      a.label(nx); a.op('INX'); a.op('BNE', 'rel', find);
      a.label(add);
      a.op('CPX', 'imm', RASTER_SLOTS); a.op('BCS', 'rel', out);
      a.op('INC', 'abs', 'rt_rn');
      a.label(set);
      a.op('LDA', 'abs', 'rt_rsl'); a.op('STA', 'abx', 'rt_rll');
      a.op('LDA', 'abs', 'rt_rsa'); a.op('STA', 'abx', 'rt_rpl');
      a.op('LDA', 'abs', 'rt_rsh'); a.op('STA', 'abx', 'rt_rph');
      a.op('JSR', 'abs', 'rt_rsort');
      a.label(out); a.op('PLP'); a.op('RTS');
    },
  },

  /** stop raster name: take the procedure at X (low) / Y (high) out of the table */
  rstop: {
    deps: ['rsync'], emit: (a) => {
      tables(a);
      const find = a.fresh(), nx = a.fresh(), del = a.fresh(), dl = a.fresh(), dn = a.fresh(), out = a.fresh();
      a.bss('rt_rold', 1);
      a.op('PHP'); a.op('SEI');
      a.op('STX', 'abs', 'rt_rsa'); a.op('STY', 'abs', 'rt_rsh');
      a.op('LDX', 'abs', 'rt_ri'); a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 'rt_rold');
      a.op('LDX', 'imm', 0);
      a.label(find);
      a.op('CPX', 'abs', 'rt_rn'); a.op('BCS', 'rel', out);
      same(a, nx); a.op('BEQ', 'rel', del);
      a.label(nx); a.op('INX'); a.op('BNE', 'rel', find);
      a.label(del);
      a.label(dl);
      a.op('INX'); a.op('CPX', 'abs', 'rt_rn'); a.op('BCS', 'rel', dn);
      for (const arr of ['rt_rll', 'rt_rpl', 'rt_rph']) { a.op('LDA', 'abx', arr); a.op('STA', 'abx', { l: arr, off: -1 }); }
      a.op('JMP', 'abs', dl);
      a.label(dn);
      a.op('DEC', 'abs', 'rt_rn'); a.op('JSR', 'abs', 'rt_rsync');
      a.label(out); a.op('PLP'); a.op('RTS');
    },
  },

  /** stop raster: only the frame entry is left */
  rstopall: {
    deps: ['rsync'], emit: (a) => {
      tables(a);
      a.bss('rt_rold', 1);
      a.op('PHP'); a.op('SEI');
      a.op('LDX', 'abs', 'rt_ri'); a.op('LDA', 'abx', 'rt_rll'); a.op('STA', 'abs', 'rt_rold');
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_rn');
      a.op('LDA', 'imm', FRAME_LINE); a.op('STA', 'abs', 'rt_rll');
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_rpl'); a.op('STA', 'abs', 'rt_rph');
      a.op('JSR', 'abs', 'rt_rsync');
      a.op('PLP'); a.op('RTS');
    },
  },

  /** point the SID's pot inputs at a control port (A = $40 port 1, $80 port 2); waits when that changes them */
  potsel: {
    deps: [], emit: (a) => {
      a.bss('rt_psel', 1);
      const done = a.fresh(), w = a.fresh();
      a.op('STA', 'abs', 'rt_psel');
      a.op('LDA', 'abs', 0xdc00); a.op('AND', 'imm', 0xc0); a.op('CMP', 'abs', 'rt_psel'); a.op('BEQ', 'rel', done);
      a.op('LDA', 'abs', 0xdc00); a.op('AND', 'imm', 0x3f); a.op('ORA', 'abs', 'rt_psel'); a.op('STA', 'abs', 0xdc00);
      // two measuring rounds of 512 cycles: about 1100 cycles
      a.op('LDY', 'imm', 220);
      a.label(w); a.op('DEY'); a.op('BNE', 'rel', w);
      a.label(done); a.op('RTS');
    },
  },

  /** 1351 movement: A = new pot value, Y = old -> A/X = how far it moved (signed), Y = the value to keep */
  mmove: {
    deps: [], emit: (a) => {
      a.bss('rt_mold', 1); a.bss('rt_mnew', 1);
      const neg = a.fresh(), nul = a.fresh();
      a.op('STY', 'abs', 'rt_mold'); a.op('STA', 'abs', 'rt_mnew');
      a.op('LDX', 'imm', 0);
      a.op('SEC'); a.op('SBC', 'abs', 'rt_mold'); a.op('AND', 'imm', 0x7f);
      a.op('CMP', 'imm', 0x40); a.op('BCS', 'rel', neg);
      a.op('LSR', 'acc'); a.op('BEQ', 'rel', nul);
      a.op('LDY', 'abs', 'rt_mnew'); a.op('RTS');
      a.label(neg);
      a.op('ORA', 'imm', 0xc0); a.op('CMP', 'imm', 0xff); a.op('BEQ', 'rel', nul);
      a.op('SEC'); a.op('ROR', 'acc'); a.op('LDX', 'imm', 0xff);
      a.op('LDY', 'abs', 'rt_mnew'); a.op('RTS');
      a.label(nul); a.op('LDA', 'imm', 0); a.op('LDX', 'imm', 0); a.op('RTS');
    },
  },

  /** once a frame: follow the mouse, keep it on the screen (x 0-319, y 0-199) */
  mframe: {
    deps: ['potsel', 'mmove'], emit: (a) => {
      for (const n of ['rt_mx', 'rt_my']) a.bss(n, 2);
      for (const n of ['rt_mox', 'rt_moy', 'rt_mon', 'rt_msel', 'rt_mtmp']) a.bss(n, 1);
      const go = a.fresh(), out = a.fresh(), xpos = a.fresh(), cy = a.fresh(), ypos = a.fresh(), done = a.fresh();
      a.op('LDA', 'abs', 0xdc00); a.op('PHA');
      a.op('LDA', 'abs', 'rt_msel'); a.op('JSR', 'abs', 'rt_potsel');
      a.op('LDA', 'abs', 'rt_mon'); a.op('BNE', 'rel', go);
      // the first look: just remember where the counters are
      a.op('LDA', 'abs', 0xd419); a.op('STA', 'abs', 'rt_mox'); a.op('LDA', 'abs', 0xd41a); a.op('STA', 'abs', 'rt_moy');
      a.op('INC', 'abs', 'rt_mon'); a.op('JMP', 'abs', out);
      a.label(go);
      a.op('LDA', 'abs', 0xd419); a.op('LDY', 'abs', 'rt_mox'); a.op('JSR', 'abs', 'rt_mmove'); a.op('STY', 'abs', 'rt_mox');
      a.op('CLC'); a.op('ADC', 'abs', 'rt_mx'); a.op('STA', 'abs', 'rt_mx');
      a.op('TXA'); a.op('ADC', 'abs', { l: 'rt_mx', off: 1 }); a.op('STA', 'abs', { l: 'rt_mx', off: 1 });
      // y: the counter goes up as the mouse moves away, the screen's y goes down
      a.op('LDA', 'abs', 0xd41a); a.op('LDY', 'abs', 'rt_moy'); a.op('JSR', 'abs', 'rt_mmove'); a.op('STY', 'abs', 'rt_moy');
      a.op('STA', 'abs', 'rt_mtmp');
      a.op('SEC'); a.op('LDA', 'abs', 'rt_my'); a.op('SBC', 'abs', 'rt_mtmp'); a.op('STA', 'abs', 'rt_my');
      a.op('STX', 'abs', 'rt_mtmp');
      a.op('LDA', 'abs', { l: 'rt_my', off: 1 }); a.op('SBC', 'abs', 'rt_mtmp'); a.op('STA', 'abs', { l: 'rt_my', off: 1 });
      // keep it on the screen
      const clamp = (v: string, top: number, pos: string, next: string) => {
        a.op('LDA', 'abs', { l: v, off: 1 }); a.op('BPL', 'rel', pos);
        a.op('LDA', 'imm', 0); a.op('STA', 'abs', v); a.op('STA', 'abs', { l: v, off: 1 }); a.op('JMP', 'abs', next);
        a.label(pos);
        a.op('LDA', 'abs', v); a.op('CMP', 'imm', top & 0xff); a.op('LDA', 'abs', { l: v, off: 1 }); a.op('SBC', 'imm', top >> 8); a.op('BCC', 'rel', next);
        a.op('LDA', 'imm', (top - 1) & 0xff); a.op('STA', 'abs', v); a.op('LDA', 'imm', (top - 1) >> 8); a.op('STA', 'abs', { l: v, off: 1 });
      };
      clamp('rt_mx', 320, xpos, cy);
      a.label(cy);
      clamp('rt_my', 200, ypos, done);
      a.label(done);
      a.label(out);
      a.op('PLA'); a.op('STA', 'abs', 0xdc00);
      a.op('RTS');
    },
  },

  /** A = the mouse's button bit (16 left, 1 right): Z set when it's down */
  mbutton: {
    deps: [], emit: (a) => {
      a.bss('rt_msel', 1); a.bss('rt_mbt', 1);
      const p2 = a.fresh(), t = a.fresh();
      a.op('STA', 'abs', 'rt_mbt');
      a.op('LDA', 'abs', 'rt_msel'); a.op('BMI', 'rel', p2);
      a.op('LDA', 'abs', 0xdc01); a.op('JMP', 'abs', t);
      a.label(p2); a.op('LDA', 'abs', 0xdc00);
      a.label(t); a.op('AND', 'abs', 'rt_mbt'); a.op('RTS');
    },
  },

  /**
   * A = paddle 1-4 -> A/X = its value (0-255). Paddles 1 and 2 are in port 1, 3 and 4 in port 2.
   * The SID needs two 512-cycle measuring rounds after the port changes, and the KERNAL's key scan
   * (in the frame interrupt) changes it every frame. So: no wait when this port has stayed chosen
   * since the last read and no key scan came since ($A2, the jiffy clock, is the same); otherwise
   * choose it and wait with interrupts as they were (raster procedures stay on time), and if a key
   * scan came during the wait, start again.
   */
  paddle: {
    deps: [], emit: (a) => {
      a.bss('rt_pnum', 1); a.bss('rt_psl', 1); a.bss('rt_pok', 1); a.bss('rt_pj', 1); a.bss('rt_pdc', 1);
      const p1 = a.fresh(), again = a.fresh(), settle = a.fresh(), w = a.fresh(), ok = a.fresh(), read = a.fresh(), even = a.fresh(), got = a.fresh(), keep = a.fresh();
      a.op('STA', 'abs', 'rt_pnum');
      a.op('CMP', 'imm', 3); a.op('LDA', 'imm', 0x40); a.op('BCC', 'rel', p1); a.op('LDA', 'imm', 0x80);
      a.label(p1); a.op('STA', 'abs', 'rt_psl');
      a.label(again);
      a.op('PHP'); a.op('SEI');
      a.op('LDA', 'abs', 0xdc00); a.op('STA', 'abs', 'rt_pdc');
      // settled already: this port chosen, it was the one last waited for, and no key scan since
      a.op('AND', 'imm', 0xc0); a.op('CMP', 'abs', 'rt_psl'); a.op('BNE', 'rel', settle);
      a.op('LDA', 'abs', 'rt_pok'); a.op('CMP', 'abs', 'rt_psl'); a.op('BNE', 'rel', settle);
      a.op('LDA', 'zp', 0xa2); a.op('CMP', 'abs', 'rt_pj'); a.op('BEQ', 'rel', read);
      a.label(settle);
      a.op('LDA', 'abs', 'rt_pdc'); a.op('AND', 'imm', 0x3f); a.op('ORA', 'abs', 'rt_psl'); a.op('STA', 'abs', 0xdc00);
      a.op('LDA', 'zp', 0xa2); a.op('STA', 'abs', 'rt_pj');
      a.op('PLP');
      // two measuring rounds of 512 cycles: about 1100 cycles, interrupts allowed
      a.op('LDY', 'imm', 220);
      a.label(w); a.op('DEY'); a.op('BNE', 'rel', w);
      a.op('PHP'); a.op('SEI');
      a.op('LDA', 'zp', 0xa2); a.op('CMP', 'abs', 'rt_pj'); a.op('BEQ', 'rel', ok);
      a.op('PLP'); a.op('JMP', 'abs', again);
      a.label(ok);
      a.op('LDA', 'abs', 'rt_psl'); a.op('STA', 'abs', 'rt_pok');
      a.label(read);
      a.op('LDA', 'abs', 'rt_pnum'); a.op('AND', 'imm', 1); a.op('BEQ', 'rel', even);
      a.op('LDA', 'abs', 0xd419); a.op('JMP', 'abs', got);
      a.label(even); a.op('LDA', 'abs', 0xd41a);
      a.label(got); a.op('TAY');
      // the port bits back as they were (the keyboard and joystick reading use them): if that is
      // another port, this one has to settle again next time
      a.op('LDA', 'abs', 'rt_pdc'); a.op('STA', 'abs', 0xdc00);
      a.op('AND', 'imm', 0xc0); a.op('CMP', 'abs', 'rt_psl'); a.op('BEQ', 'rel', keep);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_pok');
      a.label(keep);
      a.op('TYA'); a.op('LDX', 'imm', 0); a.op('PLP'); a.op('RTS');
    },
  },

  /** A = paddle 1-4: Z set when its fire button is down (1/2: port 1 bits 2/3, 3/4: port 2 bits 2/3) */
  pfire: {
    deps: [], emit: (a) => {
      a.bss('rt_pfn', 1); a.bss('rt_pft', 1);
      const p2 = a.fresh(), t = a.fresh(), even = a.fresh(), m = a.fresh();
      a.op('STA', 'abs', 'rt_pfn');
      a.op('CMP', 'imm', 3); a.op('BCS', 'rel', p2);
      a.op('LDA', 'abs', 0xdc01); a.op('JMP', 'abs', t);
      a.label(p2); a.op('LDA', 'abs', 0xdc00);
      a.label(t); a.op('STA', 'abs', 'rt_pft');
      a.op('LDA', 'abs', 'rt_pfn'); a.op('AND', 'imm', 1); a.op('BEQ', 'rel', even);
      a.op('LDA', 'imm', 4); a.op('BNE', 'rel', m);
      a.label(even); a.op('LDA', 'imm', 8);
      a.label(m); a.op('AND', 'abs', 'rt_pft'); a.op('RTS');
    },
  },
};

export const INPUT_NOTES: Record<string, string> = {
  rsync: 'sets up the next raster interrupt', rsort: 'sorts the raster lines', rsplit: 'on raster: adds or moves a raster procedure',
  rstop: 'stop raster: takes a procedure out', rstopall: 'stop raster: takes them all out',
  potsel: 'chooses the control port the SID measures', mmove: 'how far the mouse moved', mframe: 'follows the mouse',
  mbutton: 'reads a mouse button', paddle: 'reads a paddle', pfire: 'reads a paddle\'s button',
};
