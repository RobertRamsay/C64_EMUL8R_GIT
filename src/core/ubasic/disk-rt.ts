// EMUL8R BASIC runtime: disk (through the KERNAL, so any drive works: a
// 1541, an SD2IEC, the Ultimate's own drives) and the Ultimate 64 hardware
// (turbo registers $D030/$D031, the REU at $DF00, the command interface's
// identification byte at $DF1D). Plus rt_dbg, the spot "debug print" calls.
//
// File names are text buffers (length first), pointed to by T1. Numbers for a
// command are in the argument slots rt_av. rt_dev is the drive (8 unless the
// program says). After a disk command the drive's own message can be read with
// rt_dstatus: it fills rt_dmsg (a text: "62,FILE NOT FOUND,00,00") and rt_dcode
// (62); no drive answering gives code 5 and "05,NO DRIVE,00,00".

import type { Asm } from './asm';

type RoutineDef = { deps: string[]; emit: (a: Asm) => void };

const T0 = 0xfb, T1 = 0xfd, T4 = 0x26, ST = 0x90;
const READST = 0xffb7, SETLFS = 0xffba, SETNAM = 0xffbd, OPEN = 0xffc0, CLOSE = 0xffc3, CHKIN = 0xffc6;
const CLRCHN = 0xffcc, CHRIN = 0xffcf, CHROUT = 0xffd2, LOAD = 0xffd5, SAVE = 0xffd8;
const LISTEN = 0xffb1, SECOND = 0xff93, UNLSN = 0xffae;
const AV = 'rt_av';
const av = (i: number) => ({ l: AV, off: i });

/** the Ultimate 64's speeds, by turbo register value */
export const TURBO_MHZ = [1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64];

const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));

export const DISK_ROUTINES: Record<string, RoutineDef> = {
  /**
   * Is the drive there? Asks it to listen (to its command channel) and lets go: Z clear when
   * nobody answered. Reading from a missing drive would wait for ever in the KERNAL's turnaround.
   */
  dprobe: {
    deps: [], emit: (a) => {
      a.bss('rt_dev', 1);
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', ST);
      a.op('LDA', 'abs', 'rt_dev'); a.op('JSR', 'abs', LISTEN);
      a.op('LDA', 'imm', 0x6f); a.op('JSR', 'abs', SECOND);
      a.op('JSR', 'abs', UNLSN);
      a.op('LDA', 'zp', ST); a.op('AND', 'imm', 0x80); a.op('RTS');
    },
  },

  /** SETNAM from the text at T1 */
  dname: {
    deps: [], emit: (a) => {
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('PHA');
      a.op('CLC'); a.op('LDA', 'zp', T1); a.op('ADC', 'imm', 1); a.op('TAX');
      a.op('LDA', 'zp', T1 + 1); a.op('ADC', 'imm', 0); a.op('TAY');
      a.op('PLA'); a.op('JMP', 'abs', SETNAM);
    },
  },

  /** load the file named at T1: to rt_av (rt_av+2 = 1), or to its own address (rt_av+2 = 0) */
  dload: {
    deps: ['dname'], emit: (a) => {
      a.bss('rt_dev', 1); a.bss(AV, 12);
      const own = a.fresh();
      a.op('JSR', 'abs', 'rt_dname');
      a.op('LDY', 'imm', 1); a.op('LDA', 'abs', av(2)); a.op('BEQ', 'rel', own); a.op('LDY', 'imm', 0);
      a.label(own);
      a.op('LDA', 'imm', 1); a.op('LDX', 'abs', 'rt_dev'); a.op('JSR', 'abs', SETLFS);
      a.op('LDA', 'imm', 0); a.op('LDX', 'abs', av(0)); a.op('LDY', 'abs', av(1)); a.op('JMP', 'abs', LOAD);
    },
  },

  /** save rt_av+2/3 bytes from rt_av as the file named at T1, replacing one of that name */
  dsave: {
    deps: ['dname'], emit: (a) => {
      a.bss('rt_dev', 1); a.bss(AV, 12); a.bss('rt_dcmd', a.textMax + 4);
      const l = a.fresh(), d = a.fresh(), scan = a.fresh(), clean = a.fresh(), keep = a.fresh();
      // a name with * ? , : = would be read as a pattern or a list by the scratch: then no scratch (the save reports the drive's error)
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('TAX');
      a.label(scan); a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', clean);
      a.op('INY'); a.op('LDA', 'izy', T1);
      for (const ch of [0x2a, 0x3f, 0x2c, 0x3a, 0x3d]) { a.op('CMP', 'imm', ch); a.op('BEQ', 'rel', keep); }
      a.op('DEX'); a.op('JMP', 'abs', scan);
      a.label(clean);
      // "S0:name" to the command channel: an old file of that name goes first
      a.op('LDA', 'imm', 0x53); a.op('STA', 'abs', 'rt_dcmd'); a.op('LDA', 'imm', 0x30); a.op('STA', 'abs', { l: 'rt_dcmd', off: 1 });
      a.op('LDA', 'imm', 0x3a); a.op('STA', 'abs', { l: 'rt_dcmd', off: 2 });
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1);
      // the command's length is one byte, "S0:" included
      if (a.textMax > 252) { const fits = a.fresh(); a.op('CMP', 'imm', 253); a.op('BCC', 'rel', fits); a.op('LDA', 'imm', 252); a.label(fits); }
      a.op('TAX');
      a.label(l); a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', d);
      a.op('INY'); a.op('LDA', 'izy', T1); a.op('STA', 'aby', { l: 'rt_dcmd', off: 2 }); a.op('DEX'); a.op('JMP', 'abs', l);
      a.label(d);
      a.op('TYA'); a.op('CLC'); a.op('ADC', 'imm', 3);
      a.op('LDX', 'imm', { l: 'rt_dcmd', part: 'lo' }); a.op('LDY', 'imm', { l: 'rt_dcmd', part: 'hi' }); a.op('JSR', 'abs', SETNAM);
      a.op('LDA', 'imm', 15); a.op('LDX', 'abs', 'rt_dev'); a.op('LDY', 'imm', 15); a.op('JSR', 'abs', SETLFS);
      a.op('JSR', 'abs', OPEN); a.op('LDA', 'imm', 15); a.op('JSR', 'abs', CLOSE);
      // then the save: start in T0, end (one past) in X/Y
      a.label(keep);
      a.op('JSR', 'abs', 'rt_dname');
      a.op('LDA', 'imm', 1); a.op('LDX', 'abs', 'rt_dev'); a.op('LDY', 'imm', 0); a.op('JSR', 'abs', SETLFS);
      a.op('LDA', 'abs', av(0)); a.op('STA', 'zp', T0); a.op('LDA', 'abs', av(1)); a.op('STA', 'zp', T0 + 1);
      a.op('CLC'); a.op('LDA', 'abs', av(0)); a.op('ADC', 'abs', av(2)); a.op('TAX');
      a.op('LDA', 'abs', av(1)); a.op('ADC', 'abs', av(3)); a.op('TAY');
      a.op('LDA', 'imm', T0); a.op('JMP', 'abs', SAVE);
    },
  },

  /** list the disk: "blocks name type" a line each, as LOAD "$" and LIST would */
  ddir: {
    deps: ['prnum', 'dprobe'], emit: (a) => {
      a.bss('rt_dev', 1);
      const fail = a.fresh(), line = a.fresh(), ch = a.fresh(), eol = a.fresh(), done = a.fresh(), dollar = a.fresh(), go = a.fresh();
      a.op('JMP', 'abs', go);
      a.label(dollar); a.bytes(0x24);
      a.label(go);
      const there = a.fresh();
      a.op('JSR', 'abs', 'rt_dprobe'); a.op('BEQ', 'rel', there); a.op('RTS');
      a.label(there);
      a.op('LDA', 'imm', 1); a.op('LDX', 'imm', { l: dollar, part: 'lo' }); a.op('LDY', 'imm', { l: dollar, part: 'hi' }); a.op('JSR', 'abs', SETNAM);
      a.op('LDA', 'imm', 1); a.op('LDX', 'abs', 'rt_dev'); a.op('LDY', 'imm', 0); a.op('JSR', 'abs', SETLFS);
      a.op('JSR', 'abs', OPEN); a.op('BCS', 'rel', fail);
      a.op('LDX', 'imm', 1); a.op('JSR', 'abs', CHKIN); a.op('BCS', 'rel', done);
      a.op('JSR', 'abs', CHRIN); a.op('JSR', 'abs', CHRIN); // load address
      a.label(line);
      a.op('JSR', 'abs', CHRIN); a.op('STA', 'zp', T4); a.op('JSR', 'abs', CHRIN); a.op('ORA', 'zp', T4); a.op('BEQ', 'rel', done);
      a.op('JSR', 'abs', READST); a.op('BNE', 'rel', done);
      a.op('JSR', 'abs', CHRIN); a.op('STA', 'zp', T4); a.op('JSR', 'abs', CHRIN); a.op('TAX'); a.op('LDA', 'zp', T4);
      a.op('JSR', 'abs', 'rt_prnum');
      a.op('LDA', 'imm', 0x20); a.op('JSR', 'abs', CHROUT);
      a.label(ch);
      a.op('JSR', 'abs', READST); a.op('BNE', 'rel', done);
      a.op('JSR', 'abs', CHRIN); a.op('BEQ', 'rel', eol); a.op('JSR', 'abs', CHROUT); a.op('JMP', 'abs', ch);
      a.label(eol); a.op('LDA', 'imm', 13); a.op('JSR', 'abs', CHROUT); a.op('JMP', 'abs', line);
      a.label(done); a.op('JSR', 'abs', CLRCHN);
      a.label(fail); a.op('LDA', 'imm', 1); a.op('JMP', 'abs', CLOSE);
    },
  },

  /** the drive's message: rt_dmsg (text) and rt_dcode (its number; 5 when no drive answers) */
  dstatus: {
    deps: ['dprobe'], emit: (a) => {
      a.bss('rt_dev', 1); a.bss('rt_dmsg', 81); a.bss('rt_dcode', 1); a.bss('rt_di', 1);
      const fail = a.fresh(), loop = a.fresh(), end = a.fresh(), close = a.fresh(), nodig = a.fresh(), out = a.fresh(), copy = a.fresh(), none = a.fresh(), present = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_di');
      a.op('JSR', 'abs', 'rt_dprobe'); a.op('BEQ', 'rel', present); a.op('JMP', 'abs', none);
      a.label(present);
      a.op('LDA', 'imm', 0); a.op('STA', 'zp', ST);
      a.op('JSR', 'abs', SETNAM);
      a.op('LDA', 'imm', 15); a.op('LDX', 'abs', 'rt_dev'); a.op('LDY', 'imm', 15); a.op('JSR', 'abs', SETLFS);
      a.op('JSR', 'abs', OPEN); a.op('BCS', 'rel', close);
      a.op('LDX', 'imm', 15); a.op('JSR', 'abs', CHKIN); a.op('BCS', 'rel', end);
      a.label(loop);
      a.op('JSR', 'abs', CHRIN); a.op('PHA'); a.op('JSR', 'abs', READST); a.op('AND', 'imm', 0x83); a.op('BEQ', 'rel', copy);
      a.op('PLA'); a.op('JMP', 'abs', end); // timeout / not present: nothing read
      a.label(copy);
      a.op('PLA'); a.op('CMP', 'imm', 13); a.op('BEQ', 'rel', end);
      a.op('INC', 'abs', 'rt_di'); a.op('LDY', 'abs', 'rt_di'); a.op('STA', 'aby', 'rt_dmsg');
      a.op('CPY', 'imm', 80); a.op('BCS', 'rel', end);
      a.op('JSR', 'abs', READST); a.op('BEQ', 'rel', loop);
      a.label(end); a.op('JSR', 'abs', CLRCHN);
      a.label(close); a.op('LDA', 'imm', 15); a.op('JSR', 'abs', CLOSE);
      a.op('LDA', 'abs', 'rt_di'); a.op('STA', 'abs', 'rt_dmsg');
      a.op('CMP', 'imm', 2); a.op('BCC', 'rel', none);
      // the number: two digits at the start
      a.op('LDA', 'abs', { l: 'rt_dmsg', off: 1 }); a.op('SEC'); a.op('SBC', 'imm', 0x30); a.op('CMP', 'imm', 10); a.op('BCS', 'rel', nodig);
      a.op('ASL', 'acc'); a.op('STA', 'abs', 'rt_dcode'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('CLC'); a.op('ADC', 'abs', 'rt_dcode'); a.op('STA', 'abs', 'rt_dcode');
      a.op('LDA', 'abs', { l: 'rt_dmsg', off: 2 }); a.op('SEC'); a.op('SBC', 'imm', 0x30); a.op('CMP', 'imm', 10); a.op('BCS', 'rel', nodig);
      a.op('CLC'); a.op('ADC', 'abs', 'rt_dcode'); a.op('STA', 'abs', 'rt_dcode'); a.op('RTS');
      a.label(nodig);
      a.op('LDA', 'imm', 99); a.op('STA', 'abs', 'rt_dcode'); a.op('RTS');
      // no drive: say so
      a.label(none);
      const msg = ascii('05,NO DRIVE,00,00');
      a.op('LDX', 'imm', msg.length);
      a.label(out);
      a.op('LDA', 'abx', { l: fail, off: -1 }); a.op('STA', 'abx', 'rt_dmsg'); a.op('DEX'); a.op('BNE', 'rel', out);
      a.op('LDA', 'imm', msg.length); a.op('STA', 'abs', 'rt_dmsg');
      a.op('LDA', 'imm', 5); a.op('STA', 'abs', 'rt_dcode'); a.op('RTS');
      a.label(fail); a.bytes(...msg);
    },
  },

  /** is there a file called (T1)? A/X = -1 or 0 */
  dexists: {
    deps: ['dname', 'dstatus'], emit: (a) => {
      a.bss('rt_dev', 1);
      const no = a.fresh(), there = a.fresh();
      a.op('JSR', 'abs', 'rt_dprobe'); a.op('BEQ', 'rel', there); a.op('JSR', 'abs', 'rt_dstatus'); a.op('JMP', 'abs', no);
      a.label(there);
      a.op('JSR', 'abs', 'rt_dname');
      a.op('LDA', 'imm', 2); a.op('LDX', 'abs', 'rt_dev'); a.op('LDY', 'imm', 2); a.op('JSR', 'abs', SETLFS);
      a.op('JSR', 'abs', OPEN);
      a.op('JSR', 'abs', 'rt_dstatus');
      a.op('LDA', 'imm', 2); a.op('JSR', 'abs', CLOSE);
      a.op('LDA', 'abs', 'rt_dcode'); a.op('BNE', 'rel', no);
      a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
      a.label(no); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  // ------------------------------------------------------------ Ultimate 64
  /**
   * speed: A/X = MHz, the fastest speed of the Ultimate's that isn't above it ($D031 bits 0-3), and
   * the turbo enable bit ($D030 bit 0) on above 1 MHz, for an Ultimate set to "Turbo Enable Bit"
   * (a C64's VIC-II ignores $D030). Below 1 (or negative) is 1 MHz, above 255 is 64.
   */
  tspeed: {
    deps: [], emit: (a) => {
      const table = a.fresh(), l = a.fresh(), found = a.fresh(), go = a.fresh(), big = a.fresh();
      a.bss('rt_ttmp', 1);
      a.op('CPX', 'imm', 0); a.op('BEQ', 'rel', go); a.op('BPL', 'rel', big);
      a.op('LDA', 'imm', 1); a.op('BNE', 'rel', go);
      a.label(big); a.op('LDA', 'imm', 255);
      a.label(go);
      a.op('LDX', 'imm', 15);
      a.label(l); a.op('CMP', 'abx', table); a.op('BCS', 'rel', found); a.op('DEX'); a.op('BPL', 'rel', l); a.op('LDX', 'imm', 0);
      a.label(found); a.op('STX', 'abs', 'rt_ttmp');
      a.op('LDA', 'abs', 0xd031); a.op('AND', 'imm', 0x80); a.op('ORA', 'abs', 'rt_ttmp'); a.op('STA', 'abs', 0xd031);
      a.op('LDA', 'abs', 'rt_ttmp'); a.op('CMP', 'imm', 1); a.op('LDA', 'imm', 0xfe); a.op('ADC', 'imm', 0); a.op('STA', 'abs', 0xd030);
      a.op('RTS');
      a.label(table); a.bytes(...TURBO_MHZ);
    },
  },

  /** REU transfer: A = command ($90 store, $91 fetch, $92 swap); rt_av = C64 address, bank, place, length */
  reudma: {
    deps: [], emit: (a) => {
      a.bss(AV, 12);
      const out = a.fresh();
      a.op('TAY');
      a.op('LDA', 'abs', av(6)); a.op('ORA', 'abs', av(7)); a.op('BEQ', 'rel', out);
      a.op('LDA', 'abs', av(0)); a.op('STA', 'abs', 0xdf02); a.op('LDA', 'abs', av(1)); a.op('STA', 'abs', 0xdf03);
      a.op('LDA', 'abs', av(4)); a.op('STA', 'abs', 0xdf04); a.op('LDA', 'abs', av(5)); a.op('STA', 'abs', 0xdf05);
      a.op('LDA', 'abs', av(2)); a.op('STA', 'abs', 0xdf06);
      a.op('LDA', 'abs', av(6)); a.op('STA', 'abs', 0xdf07); a.op('LDA', 'abs', av(7)); a.op('STA', 'abs', 0xdf08);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 0xdf0a);
      a.op('STY', 'abs', 0xdf01);
      a.label(out); a.op('RTS');
    },
  },

  /** one byte between rt_rb and bank X, place 0 (A = command) */
  reu1: {
    deps: [], emit: (a) => {
      a.bss('rt_rb', 1);
      a.op('TAY');
      a.op('LDA', 'imm', { l: 'rt_rb', part: 'lo' }); a.op('STA', 'abs', 0xdf02); a.op('LDA', 'imm', { l: 'rt_rb', part: 'hi' }); a.op('STA', 'abs', 0xdf03);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 0xdf04); a.op('STA', 'abs', 0xdf05); a.op('STX', 'abs', 0xdf06);
      a.op('STA', 'abs', 0xdf08); a.op('STA', 'abs', 0xdf0a); a.op('LDA', 'imm', 1); a.op('STA', 'abs', 0xdf07);
      a.op('STY', 'abs', 0xdf01); a.op('RTS');
    },
  },

  /**
   * How big the REU is, in 64 KB banks (0 = none). Addresses past its end wrap round to the
   * start: a byte written to bank b shows up in bank 0 when the REU has b banks. The bytes it
   * tries are put back.
   */
  reusize: {
    deps: ['reu1'], emit: (a) => {
      for (const n of ['rt_rs0', 'rt_rsv', 'rt_rchk', 'rt_rbk']) a.bss(n, 1);
      const none = a.fresh(), loop = a.fresh(), found = a.fresh(), fin = a.fresh();
      // is there one? its registers keep what's written
      for (const v of [0x55, 0xaa]) {
        const ok = a.fresh();
        a.op('LDA', 'imm', v); a.op('STA', 'abs', 0xdf02); a.op('CMP', 'abs', 0xdf02); a.op('BEQ', 'rel', ok); a.op('JMP', 'abs', none);
        a.label(ok);
      }
      const one = (cmd: number, bank: number | string) => {
        if (typeof bank === 'number') a.op('LDX', 'imm', bank); else a.op('LDX', 'abs', bank);
        a.op('LDA', 'imm', cmd); a.op('JSR', 'abs', 'rt_reu1');
      };
      one(0x91, 0); a.op('LDA', 'abs', 'rt_rb'); a.op('STA', 'abs', 'rt_rs0');
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_rb'); one(0x90, 0);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_rbk');
      a.label(loop);
      one(0x91, 'rt_rbk'); a.op('LDA', 'abs', 'rt_rb'); a.op('STA', 'abs', 'rt_rsv');
      a.op('LDA', 'imm', 0xa5); a.op('STA', 'abs', 'rt_rb'); one(0x90, 'rt_rbk');
      one(0x91, 0); a.op('LDA', 'abs', 'rt_rb'); a.op('STA', 'abs', 'rt_rchk');
      a.op('LDA', 'abs', 'rt_rsv'); a.op('STA', 'abs', 'rt_rb'); one(0x90, 'rt_rbk');
      const notyet = a.fresh();
      a.op('LDA', 'abs', 'rt_rchk'); a.op('CMP', 'imm', 0xa5); a.op('BNE', 'rel', notyet); a.op('JMP', 'abs', found);
      a.label(notyet);
      const more = a.fresh();
      a.op('ASL', 'abs', 'rt_rbk'); a.op('BEQ', 'rel', more); a.op('JMP', 'abs', loop);
      a.label(more);
      // 256 banks: 16 MB
      a.op('LDA', 'abs', 'rt_rs0'); a.op('STA', 'abs', 'rt_rb'); one(0x90, 0);
      a.op('LDA', 'imm', 0); a.op('LDX', 'imm', 1); a.op('RTS');
      a.label(found);
      a.op('LDA', 'abs', 'rt_rs0'); a.op('STA', 'abs', 'rt_rb'); one(0x90, 0);
      a.op('LDA', 'abs', 'rt_rbk'); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(none); a.label(fin); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** an Ultimate? its command interface answers $C9, or its turbo register reads back (a C64's VIC-II gives $FF there) */
  isult: {
    deps: [], emit: (a) => {
      const yes = a.fresh();
      a.op('LDA', 'abs', 0xdf1d); a.op('CMP', 'imm', 0xc9); a.op('BEQ', 'rel', yes);
      a.op('LDA', 'abs', 0xd031); a.op('CMP', 'imm', 0xff); a.op('BNE', 'rel', yes);
      a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
      a.label(yes); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
    },
  },

  /** debug print: the emulator notes A/X/Y here (Y = which value); on a real C64 it does nothing */
  dbg: { deps: [], emit: (a) => { a.op('RTS'); } },
};

export const DISK_NOTES: Record<string, string> = {
  dname: 'gives the KERNAL a file name', dload: 'loads a file', dsave: 'saves a file (replacing an old one)',
  ddir: 'lists the disk', dstatus: 'reads the drive\'s message', dexists: 'is the file on the disk?',
  tspeed: 'sets the Ultimate\'s speed', reudma: 'moves bytes to, from or with the REU', reu1: 'moves one byte with the REU',
  reusize: 'how big the REU is', isult: 'is this an Ultimate?', dbg: 'debug print (the emulator shows the values)',
};
