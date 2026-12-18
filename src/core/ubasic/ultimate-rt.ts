// Ultimate BASIC runtime: the Ultimate's sample player ("Ultimate Audio", $DF20-$DFFF)
// and its command interface ($DF1C-$DF1F).
//
// Samples: 7 channels, channel c's registers at $DF20 + (c - 1) * 32. A channel plays
// signed 8-bit bytes from the Ultimate's REU memory by itself (REU offset + $01000000),
// at 6.25 MHz / (divider + 1) bytes a second. The program's samples are copied into
// REU bank 0 when it starts. Before writing anything rt_sprobe checks the player is
// mapped: its odd registers read $10 (an REU's registers mirror through $DF20-$DFFF,
// and writing them would start REU transfers).
//
// Commands: rt_uclear empties the command (rt_ucmd), rt_uput / rt_uputs add a byte /
// a text, rt_uexec sends it and collects the reply (rt_ubuf, rt_ulen bytes) and the
// status text (rt_ustat, like "00,OK"; rt_ucode is its number: 255 when there's no
// command interface, 254 when it didn't answer).

import type { Asm } from './asm';

type RoutineDef = { deps: string[]; emit: (a: Asm) => void };

const T1 = 0xfd;
const CTRL = 0xdf1c, CMD = 0xdf1d, RESP = 0xdf1e, STAT = 0xdf1f;
const AV = 'rt_av';
const av = (i: number) => ({ l: AV, off: i });
const SP = 'rt_sp';
const sp = (i: number) => ({ l: SP, off: i });

/** what the Ultimate's sample player counts in */
export const SAMPLE_CLOCK = 6250000;
/** the rate divider for `hz` samples a second */
export const sampleDivider = (hz: number): number => Math.max(0, Math.min(65535, Math.floor(SAMPLE_CLOCK / hz) - 1));

const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));

/** ASCII to PETSCII for showing a reply: a-z become the letters the C64 shows */
const petscii = (a: Asm, from: string | { l: string; off: number }, to: string, n: string) => {
  const l = a.fresh(), done = a.fresh(), keep = a.fresh();
  a.op('LDX', 'imm', 0);
  a.label(l);
  a.op('CPX', 'abs', n); a.op('BEQ', 'rel', done);
  a.op('LDA', 'abx', from);
  a.op('CMP', 'imm', 0x61); a.op('BCC', 'rel', keep); a.op('CMP', 'imm', 0x7b); a.op('BCS', 'rel', keep); a.op('AND', 'imm', 0xdf);
  a.label(keep);
  a.op('INX'); a.op('STA', 'abx', to);
  a.op('JMP', 'abs', l);
  a.label(done); a.op('STX', 'abs', to);
};

export const ULTIMATE_ROUTINES: Record<string, RoutineDef> = {
  // ------------------------------------------------------------ samples
  /** Z set when Ultimate Audio is there */
  sprobe: {
    deps: [], emit: (a) => {
      const out = a.fresh();
      a.op('LDA', 'abs', 0xdf2b); a.op('CMP', 'imm', 0x10); a.op('BNE', 'rel', out);
      a.op('LDA', 'abs', 0xdf3f); a.op('CMP', 'imm', 0x10);
      a.label(out); a.op('RTS');
    },
  },

  /**
   * Play a sample. rt_av words: channel (0 = the next one round), volume, pan, rate divider;
   * rt_sp: REU offset (3 bytes, high first), length (3 bytes, high first), loop (0/1), which sample.
   */
  splay: {
    deps: ['sprobe'], emit: (a) => {
      a.bss(AV, 12); a.bss(SP, 8); a.bss('rt_snext', 1); a.bss('rt_sch', 8);
      const go = a.fresh(), have = a.fresh(), round = a.fresh(), ok = a.fresh();
      a.op('JSR', 'abs', 'rt_sprobe'); a.op('BEQ', 'rel', go); a.op('RTS');
      a.label(go);
      // channels 1-7 (0: the next one round); anything else plays nowhere
      const c1 = a.fresh(), c2 = a.fresh();
      a.op('LDA', 'abs', av(1)); a.op('BEQ', 'rel', c1); a.op('RTS');
      a.label(c1);
      a.op('LDA', 'abs', av(0)); a.op('BNE', 'rel', have);
      a.op('LDX', 'abs', 'rt_snext'); a.op('INX'); a.op('CPX', 'imm', 8); a.op('BCC', 'rel', round); a.op('LDX', 'imm', 1);
      a.label(round); a.op('STX', 'abs', 'rt_snext'); a.op('TXA');
      a.label(have);
      a.op('CMP', 'imm', 8); a.op('BCC', 'rel', c2); a.op('RTS');
      a.label(c2);
      a.op('TAX'); a.op('LDA', 'abs', sp(7)); a.op('STA', 'abx', 'rt_sch'); a.op('TXA');
      a.op('SEC'); a.op('SBC', 'imm', 1);
      for (let i = 0; i < 5; i++) a.op('ASL', 'acc');
      a.op('TAY');
      a.op('LDA', 'imm', 0); a.op('STA', 'aby', 0xdf20);
      // volume 0-63, pan 0-15 (bigger values are the most there is)
      const vol = a.fresh(), pan = a.fresh(), v2 = a.fresh(), p2 = a.fresh();
      a.op('LDA', 'abs', av(3)); a.op('BMI', 'rel', vol); a.op('BNE', 'rel', v2);
      a.op('LDA', 'abs', av(2)); a.op('CMP', 'imm', 64); a.op('BCC', 'rel', ok);
      a.label(v2); a.op('LDA', 'imm', 63); a.op('BNE', 'rel', ok);
      a.label(vol); a.op('LDA', 'imm', 0);
      a.label(ok); a.op('STA', 'aby', 0xdf21);
      const pok = a.fresh();
      a.op('LDA', 'abs', av(5)); a.op('BMI', 'rel', pan); a.op('BNE', 'rel', p2);
      a.op('LDA', 'abs', av(4)); a.op('CMP', 'imm', 16); a.op('BCC', 'rel', pok);
      a.label(p2); a.op('LDA', 'imm', 15); a.op('BNE', 'rel', pok);
      a.label(pan); a.op('LDA', 'imm', 0);
      a.label(pok); a.op('STA', 'aby', 0xdf22);
      // where (REU memory starts at $01000000), how long, how fast
      a.op('LDA', 'imm', 1); a.op('STA', 'aby', 0xdf24);
      for (let i = 0; i < 3; i++) { a.op('LDA', 'abs', sp(i)); a.op('STA', 'aby', 0xdf25 + i); }
      for (let i = 0; i < 3; i++) { a.op('LDA', 'abs', sp(3 + i)); a.op('STA', 'aby', 0xdf29 + i); a.op('STA', 'aby', 0xdf35 + i); }
      a.op('LDA', 'abs', av(7)); a.op('STA', 'aby', 0xdf2e); a.op('LDA', 'abs', av(6)); a.op('STA', 'aby', 0xdf2f);
      // a loop goes round the whole sample: from its start (point A) to its end (point B)
      a.op('LDA', 'imm', 0); a.op('STA', 'aby', 0xdf31); a.op('STA', 'aby', 0xdf32); a.op('STA', 'aby', 0xdf33);
      a.op('LDA', 'abs', sp(6)); a.op('ASL', 'acc'); a.op('ORA', 'imm', 1); a.op('STA', 'aby', 0xdf20);
      a.op('RTS');
    },
  },

  /** stop channel A (1-7), or all of them (A = 0) */
  sstop: {
    deps: ['sprobe'], emit: (a) => {
      const go = a.fresh(), all = a.fresh(), out = a.fresh(), one = a.fresh();
      a.op('PHA'); a.op('JSR', 'abs', 'rt_sprobe'); a.op('BEQ', 'rel', go); a.op('PLA'); a.op('RTS');
      a.label(go); a.op('PLA'); a.op('BNE', 'rel', one);
      a.op('LDY', 'imm', 192);
      a.label(all); a.op('LDA', 'imm', 0); a.op('STA', 'aby', 0xdf20); a.op('TYA'); a.op('SEC'); a.op('SBC', 'imm', 32); a.op('TAY'); a.op('BCS', 'rel', all);
      a.op('RTS');
      a.label(one);
      a.op('CMP', 'imm', 8); a.op('BCS', 'rel', out);
      a.op('SEC'); a.op('SBC', 'imm', 1);
      for (let i = 0; i < 5; i++) a.op('ASL', 'acc');
      a.op('TAY'); a.op('LDA', 'imm', 0); a.op('STA', 'aby', 0xdf20);
      a.label(out); a.op('RTS');
    },
  },

  /** stop channel A/X when it's 1-7 (a value worked out while running: 0 doesn't mean all) */
  sstopv: {
    deps: ['sstop'], emit: (a) => {
      const out = a.fresh();
      a.op('CPX', 'imm', 0); a.op('BNE', 'rel', out); a.op('CMP', 'imm', 0); a.op('BEQ', 'rel', out);
      a.op('JMP', 'abs', 'rt_sstop');
      a.label(out); a.op('RTS');
    },
  },

  /** stop the channels that last started sample A */
  sstopid: {
    deps: ['sstop'], emit: (a) => {
      a.bss('rt_sch', 8); a.bss('rt_sid', 1);
      const l = a.fresh(), next = a.fresh();
      a.op('STA', 'abs', 'rt_sid'); a.op('LDX', 'imm', 7);
      a.label(l);
      a.op('LDA', 'abx', 'rt_sch'); a.op('CMP', 'abs', 'rt_sid'); a.op('BNE', 'rel', next);
      a.op('TXA'); a.op('JSR', 'abs', 'rt_sstop');
      a.label(next); a.op('DEX'); a.op('BNE', 'rel', l);
      a.op('RTS');
    },
  },

  /** A/X = samples a second (unsigned) -> A/X = the player's rate divider, 6250000 / rate - 1 */
  srate: {
    deps: [], emit: (a) => {
      for (const n of ['rt_sq', 'rt_sr']) a.bss(n, 3);
      a.bss('rt_sd', 2); a.bss('rt_st', 2);
      const ok = a.fresh(), l = a.fresh(), skip = a.fresh();
      a.op('STA', 'abs', 'rt_sd'); a.op('STX', 'abs', { l: 'rt_sd', off: 1 });
      a.op('CPX', 'imm', 0); a.op('BNE', 'rel', ok); a.op('CMP', 'imm', 96); a.op('BCS', 'rel', ok);
      a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
      a.label(ok);
      [0x10, 0x5e, 0x5f].forEach((v, i) => { a.op('LDA', 'imm', v); a.op('STA', 'abs', { l: 'rt_sq', off: i }); });
      a.op('LDA', 'imm', 0); for (let i = 0; i < 3; i++) a.op('STA', 'abs', { l: 'rt_sr', off: i });
      a.op('LDX', 'imm', 24);
      a.label(l);
      a.op('ASL', 'abs', 'rt_sq'); a.op('ROL', 'abs', { l: 'rt_sq', off: 1 }); a.op('ROL', 'abs', { l: 'rt_sq', off: 2 });
      a.op('ROL', 'abs', 'rt_sr'); a.op('ROL', 'abs', { l: 'rt_sr', off: 1 }); a.op('ROL', 'abs', { l: 'rt_sr', off: 2 });
      a.op('LDA', 'abs', 'rt_sr'); a.op('SEC'); a.op('SBC', 'abs', 'rt_sd'); a.op('STA', 'abs', 'rt_st');
      a.op('LDA', 'abs', { l: 'rt_sr', off: 1 }); a.op('SBC', 'abs', { l: 'rt_sd', off: 1 }); a.op('STA', 'abs', { l: 'rt_st', off: 1 });
      a.op('LDA', 'abs', { l: 'rt_sr', off: 2 }); a.op('SBC', 'imm', 0); a.op('BCC', 'rel', skip);
      a.op('STA', 'abs', { l: 'rt_sr', off: 2 });
      a.op('LDA', 'abs', 'rt_st'); a.op('STA', 'abs', 'rt_sr'); a.op('LDA', 'abs', { l: 'rt_st', off: 1 }); a.op('STA', 'abs', { l: 'rt_sr', off: 1 });
      a.op('INC', 'abs', 'rt_sq');
      a.label(skip);
      a.op('DEX'); a.op('BNE', 'rel', l);
      a.op('LDA', 'abs', 'rt_sq'); a.op('SEC'); a.op('SBC', 'imm', 1); a.op('PHA');
      a.op('LDA', 'abs', { l: 'rt_sq', off: 1 }); a.op('SBC', 'imm', 0); a.op('TAX'); a.op('PLA'); a.op('RTS');
    },
  },

  // ------------------------------------------------------------ command interface
  /** start a new command */
  uclear: {
    deps: [], emit: (a) => {
      a.bss('rt_ucl', 1); a.bss('rt_uover', 1);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_ucl'); a.op('STA', 'abs', 'rt_uover'); a.op('RTS');
    },
  },

  /** add byte A to the command (past 255 bytes it notes that the command is too long) */
  uput: {
    deps: [], emit: (a) => {
      a.bss('rt_ucl', 1); a.bss('rt_ucmd', 255); a.bss('rt_uover', 1);
      const room = a.fresh();
      a.op('LDY', 'abs', 'rt_ucl'); a.op('CPY', 'imm', 255); a.op('BCC', 'rel', room);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 'rt_uover'); a.op('RTS');
      a.label(room);
      a.op('STA', 'aby', 'rt_ucmd'); a.op('INC', 'abs', 'rt_ucl'); a.op('RTS');
    },
  },

  /** add the text at T1 to the command */
  uputs: {
    deps: ['uput'], emit: (a) => {
      a.bss('rt_ucn', 1); a.bss('rt_uci', 1);
      const l = a.fresh(), done = a.fresh();
      a.op('LDY', 'imm', 0); a.op('LDA', 'izy', T1); a.op('STA', 'abs', 'rt_ucn'); a.op('STY', 'abs', 'rt_uci');
      a.label(l);
      a.op('LDY', 'abs', 'rt_uci'); a.op('CPY', 'abs', 'rt_ucn'); a.op('BEQ', 'rel', done);
      a.op('INY'); a.op('STY', 'abs', 'rt_uci'); a.op('LDA', 'izy', T1); a.op('JSR', 'abs', 'rt_uput');
      a.op('JMP', 'abs', l);
      a.label(done); a.op('RTS');
    },
  },

  /**
   * Send the command and collect the reply and the status. Waits are timed in frames (the
   * raster counter going round), not loop passes, so they last as long at 48 MHz as at 1 MHz:
   * about 10 seconds, then the command is aborted.
   */
  uexec: {
    deps: [], emit: (a) => {
      a.bss('rt_ucl', 1); a.bss('rt_ucmd', 255); a.bss('rt_ulen', 1); a.bss('rt_ubuf', 255); a.bss('rt_uover', 1);
      a.bss('rt_ustat', 81); a.bss('rt_ucode', 1); a.bss('rt_ut', 2); a.bss('rt_ulast', 1);
      const have = a.fresh(), idle = a.fresh(), tick = a.fresh(), ready = a.fresh(), send = a.fresh(), push = a.fresh();
      const wait = a.fresh(), w = a.fresh(), got = a.fresh(), data = a.fresh(), stat = a.fresh(), ack = a.fresh(), code = a.fresh();
      const none = a.fresh(), late = a.fresh(), say = a.fresh(), msgs = a.fresh(), nodig = a.fresh(), refused = a.fresh(), long = a.fresh();
      const ok = a.fresh(), fits = a.fresh(), taken = a.fresh();
      const NONE = ascii('NO COMMAND INTERFACE'), LATE = ascii('NO ANSWER'), REFUSED = ascii('COMMAND REFUSED'), LONG = ascii('COMMAND TOO LONG');
      /** start the clock */
      const clock0 = () => { a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_ut'); a.op('STA', 'abs', { l: 'rt_ut', off: 1 }); a.op('LDA', 'abs', 0xd012); a.op('STA', 'abs', 'rt_ulast'); };
      /** count each time the raster counter's low byte goes back down (twice a frame); after about 10 seconds, go to `out` */
      const clock = (again: string, out: string) => {
        a.op('LDA', 'abs', 0xd012); a.op('CMP', 'abs', 'rt_ulast'); a.op('STA', 'abs', 'rt_ulast'); a.op('BCS', 'rel', again);
        a.op('INC', 'abs', 'rt_ut'); a.op('BNE', 'rel', again);
        a.op('INC', 'abs', { l: 'rt_ut', off: 1 }); a.op('LDA', 'abs', { l: 'rt_ut', off: 1 }); a.op('CMP', 'imm', 4); a.op('BCC', 'rel', again);
        a.op('JMP', 'abs', out);
      };
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 'rt_ulen'); a.op('STA', 'abs', 'rt_ustat'); a.op('STA', 'abs', 'rt_ucode');
      a.op('LDA', 'abs', CMD); a.op('CMP', 'imm', 0xc9); a.op('BEQ', 'rel', have); a.op('JMP', 'abs', none);
      a.label(have);
      a.op('LDA', 'abs', 'rt_uover'); a.op('BEQ', 'rel', fits); a.op('JMP', 'abs', long);
      a.label(fits);
      // to the idle state: accept what an earlier command left, wait out a busy one
      a.op('LDA', 'imm', 0x08); a.op('STA', 'abs', CTRL);
      clock0();
      a.label(idle);
      a.op('LDA', 'abs', CTRL); a.op('AND', 'imm', 0x30); a.op('BEQ', 'rel', ready);
      a.op('CMP', 'imm', 0x10); a.op('BEQ', 'rel', tick);
      a.op('LDA', 'imm', 0x02); a.op('STA', 'abs', CTRL);
      a.label(tick);
      clock(idle, late);
      a.label(ready);
      a.op('LDX', 'imm', 0);
      a.label(send);
      a.op('CPX', 'abs', 'rt_ucl'); a.op('BEQ', 'rel', push);
      a.op('LDA', 'abx', 'rt_ucmd'); a.op('STA', 'abs', CMD); a.op('INX'); a.op('JMP', 'abs', send);
      a.label(push);
      a.op('LDA', 'imm', 0x01); a.op('STA', 'abs', CTRL);
      a.label(wait);
      clock0();
      a.label(w);
      a.op('LDA', 'abs', CTRL); a.op('AND', 'imm', 0x30); a.op('CMP', 'imm', 0x10); a.op('BNE', 'rel', got);
      clock(w, late);
      a.label(got);
      // still idle with the error flag up: the interface didn't take the command
      a.op('CMP', 'imm', 0); a.op('BNE', 'rel', taken);
      a.op('LDA', 'abs', CTRL); a.op('AND', 'imm', 0x08); a.op('BEQ', 'rel', taken); a.op('JMP', 'abs', refused);
      a.label(taken);
      // the reply (up to 255 bytes are kept), then the status (up to 80)
      a.label(data);
      const keep = a.fresh();
      a.op('LDA', 'abs', CTRL); a.op('BPL', 'rel', stat);
      a.op('LDA', 'abs', RESP); a.op('LDX', 'abs', 'rt_ulen'); a.op('CPX', 'imm', 255); a.op('BCS', 'rel', data);
      a.label(keep); a.op('STA', 'abx', 'rt_ubuf'); a.op('INC', 'abs', 'rt_ulen'); a.op('JMP', 'abs', data);
      a.label(stat);
      a.op('LDA', 'abs', CTRL); a.op('AND', 'imm', 0x40); a.op('BEQ', 'rel', ack);
      a.op('LDA', 'abs', STAT); a.op('LDX', 'abs', 'rt_ustat'); a.op('CPX', 'imm', 80); a.op('BCS', 'rel', stat);
      a.op('INX'); a.op('STA', 'abx', 'rt_ustat'); a.op('STX', 'abs', 'rt_ustat'); a.op('JMP', 'abs', stat);
      a.label(ack);
      // accepted; more to come when the state was "more data"
      a.op('LDA', 'abs', CTRL); a.op('AND', 'imm', 0x30); a.op('PHA');
      a.op('LDA', 'imm', 0x02); a.op('STA', 'abs', CTRL);
      a.op('PLA'); a.op('CMP', 'imm', 0x30); a.op('BNE', 'rel', code); a.op('JMP', 'abs', wait);
      // the status's number: its first two digits
      a.label(code);
      a.op('LDA', 'abs', 'rt_ustat'); a.op('CMP', 'imm', 2); a.op('BCC', 'rel', nodig);
      a.op('LDA', 'abs', { l: 'rt_ustat', off: 1 }); a.op('SEC'); a.op('SBC', 'imm', 0x30); a.op('CMP', 'imm', 10); a.op('BCS', 'rel', nodig);
      a.op('ASL', 'acc'); a.op('STA', 'abs', 'rt_ucode'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('CLC'); a.op('ADC', 'abs', 'rt_ucode'); a.op('STA', 'abs', 'rt_ucode');
      a.op('LDA', 'abs', { l: 'rt_ustat', off: 2 }); a.op('SEC'); a.op('SBC', 'imm', 0x30); a.op('CMP', 'imm', 10); a.op('BCS', 'rel', nodig);
      a.op('CLC'); a.op('ADC', 'abs', 'rt_ucode'); a.op('STA', 'abs', 'rt_ucode');
      a.label(nodig); a.op('RTS');
      // no command interface / no answer (abort it) / refused / too long: say so
      const msg = (lbl: string, n: number, off: number, len: number, pre?: () => void) => {
        a.label(lbl); pre?.(); a.op('LDA', 'imm', n); a.op('LDY', 'imm', off); a.op('LDX', 'imm', len); a.op('JMP', 'abs', say);
      };
      msg(none, 255, 0, NONE.length);
      msg(late, 254, NONE.length, LATE.length, () => { a.op('LDA', 'imm', 0x04); a.op('STA', 'abs', CTRL); });
      msg(refused, 253, NONE.length + LATE.length, REFUSED.length, () => { a.op('LDA', 'imm', 0x08); a.op('STA', 'abs', CTRL); });
      msg(long, 252, NONE.length + LATE.length + REFUSED.length, LONG.length);
      a.label(say);
      a.op('STA', 'abs', 'rt_ucode'); a.op('STX', 'abs', 'rt_ustat'); a.op('LDX', 'imm', 0);
      const cp = a.fresh();
      a.label(cp);
      a.op('LDA', 'aby', msgs); a.op('STA', 'abx', { l: 'rt_ustat', off: 1 }); a.op('INY'); a.op('INX'); a.op('CPX', 'abs', 'rt_ustat'); a.op('BNE', 'rel', cp);
      a.label(ok); a.op('RTS');
      a.label(msgs); a.bytes(...NONE, ...LATE, ...REFUSED, ...LONG);
    },
  },

  /** the reply as text (its first 80 bytes) in rt_urt */
  ureptext: {
    deps: ['uexec'], emit: (a) => {
      a.bss('rt_urt', 81); a.bss('rt_un', 1);
      const ok = a.fresh();
      a.op('LDA', 'abs', 'rt_ulen'); a.op('CMP', 'imm', 81); a.op('BCC', 'rel', ok); a.op('LDA', 'imm', 80);
      a.label(ok); a.op('STA', 'abs', 'rt_un');
      petscii(a, 'rt_ubuf', 'rt_urt', 'rt_un');
      a.op('RTS');
    },
  },

  /** the status text, with its letters as the C64 shows them, in rt_ust2 */
  ustatext: {
    deps: ['uexec'], emit: (a) => {
      a.bss('rt_ust2', 81); a.bss('rt_un', 1);
      a.op('LDA', 'abs', 'rt_ustat'); a.op('STA', 'abs', 'rt_un');
      petscii(a, { l: 'rt_ustat', off: 1 }, 'rt_ust2', 'rt_un');
      a.op('RTS');
    },
  },

  /** byte A/X of the reply (0 past its end) */
  ubyte: {
    deps: ['uexec'], emit: (a) => {
      const zero = a.fresh();
      a.op('CPX', 'imm', 0); a.op('BNE', 'rel', zero);
      a.op('CMP', 'abs', 'rt_ulen'); a.op('BCS', 'rel', zero);
      a.op('TAX'); a.op('LDA', 'abx', 'rt_ubuf'); a.op('LDX', 'imm', 0); a.op('RTS');
      a.label(zero); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },
};

export const ULTIMATE_NOTES: Record<string, string> = {
  sprobe: 'is Ultimate Audio there?', splay: 'plays a sample', sstop: 'stops a sample channel', sstopv: 'stops a sample channel (a worked-out number)', sstopid: 'stops a sample wherever it plays',
  srate: 'samples a second to the player\'s divider', uclear: 'starts an Ultimate command', uput: 'adds a byte to the command',
  uputs: 'adds text to the command', uexec: 'sends the command, reads the reply and status', ureptext: 'the reply as text',
  ustatext: 'the status as text', ubyte: 'a byte of the reply',
};

/** the most sample bytes one include may have (they sit in the program before going to the REU) */
export const SAMPLE_MAX = 40000;

/**
 * A sound file to what the sample player plays: signed 8-bit mono bytes. Takes WAV files
 * (8, 16, 24 or 32-bit PCM or 32-bit float, mono or stereo; stereo is mixed) or raw signed
 * 8-bit bytes (rate 8000 unless said: a file named .raw, .pcm, .sam, .s8 or .bin). `rate`
 * resamples to that many samples a second. Gives an error text for anything else.
 */
export function decodeSample(data: Uint8Array, rate?: number, name = ''): { bytes: Uint8Array; rate: number } | string {
  const tag = (o: number) => String.fromCharCode(...data.subarray(o, o + 4));
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let pcm: Float32Array, from: number;
  if (data.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WAVE') {
    let fmt = -1, chans = 0, bits = 0, hz = 0, body: Uint8Array | null = null;
    for (let o = 12; o + 8 <= data.length;) {
      const id = tag(o), len = dv.getUint32(o + 4, true);
      if (id === 'fmt ' && len >= 16) {
        fmt = dv.getUint16(o + 8, true); chans = dv.getUint16(o + 10, true); hz = dv.getUint32(o + 12, true); bits = dv.getUint16(o + 22, true);
        if (fmt === 0xfffe && len >= 26) fmt = dv.getUint16(o + 32, true);
      } else if (id === 'data') body = data.subarray(o + 8, Math.min(data.length, o + 8 + len));
      o += 8 + len + (len & 1);
    }
    if (fmt < 0 || !body) return 'isn\'t a WAV file I can read (no format or no sound data in it)';
    if (!(fmt === 1 && [8, 16, 24, 32].includes(bits)) && !(fmt === 3 && bits === 32)) return `is a WAV file in a form I can't read (format ${fmt}, ${bits}-bit): save it as 8 or 16-bit PCM`;
    if (chans < 1 || !hz) return 'is a WAV file with no channels or no rate';
    const step = (bits / 8) * chans, n = Math.floor(body.length / step);
    const bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const one = (o: number): number => {
      if (fmt === 3) return bv.getFloat32(o, true);
      switch (bits) {
        case 8: return (body![o] - 128) / 128;
        case 16: return bv.getInt16(o, true) / 32768;
        case 24: return ((bv.getUint8(o) | (bv.getUint8(o + 1) << 8) | (bv.getInt8(o + 2) << 16))) / 8388608;
        default: return bv.getInt32(o, true) / 2147483648;
      }
    };
    pcm = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let c = 0; c < chans; c++) v += one(i * step + c * (bits / 8));
      pcm[i] = v / chans;
    }
    from = hz;
  } else {
    const kind = tag(0) === 'RIFF' ? 'a RIFF file that isn\'t a WAV' : tag(0) === 'FORM' ? 'an AIFF or IFF file' : tag(0) === 'OggS' ? 'an Ogg file'
      : tag(0) === 'fLaC' ? 'a FLAC file' : tag(0).startsWith('ID3') || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) ? 'an MP3 file' : '';
    if (kind) return `is ${kind}: save it as a WAV file (8 or 16-bit PCM) first`;
    if (name && !/\.(raw|pcm|sam|s8|bin)$/i.test(name)) return 'isn\'t a WAV file. Raw sample bytes (signed 8-bit) need a name ending .raw, .pcm, .sam, .s8 or .bin';
    // raw: signed 8-bit
    pcm = Float32Array.from(data, (b) => (b << 24 >> 24) / 128);
    from = rate ?? 8000;
  }
  if (!pcm.length) return 'has no sound in it';
  const to = rate ?? from;
  let out = pcm;
  if (to !== from) {
    // linear: plenty for shrinking sound effects
    const n = Math.max(1, Math.floor(pcm.length * to / from));
    out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = i * from / to, k = Math.floor(x), f = x - k;
      out[i] = (pcm[k] ?? 0) * (1 - f) + (pcm[k + 1] ?? pcm[k] ?? 0) * f;
    }
  }
  if (!out.length) return 'has no sound in it';
  const bytes = Uint8Array.from(out, (v) => Math.max(-128, Math.min(127, Math.round(v * 127))) & 0xff);
  return { bytes, rate: to };
}
