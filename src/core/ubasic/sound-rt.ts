// Ultimate BASIC runtime, sound: the SID's write-only registers are kept in
// shadows so programs can change one setting at a time. Background music
// (play "C4 E4 G4") runs on voice 1 and sound effects (sound zap) on voice 3,
// both from the once-a-frame interrupt.
//
//   rt_vctl[3 or 6]  control register of each voice (waveform, gate)
//   rt_vol      volume (0-15)      rt_fmode filter type (F_ values)      rt_fres resonance << 4 | filtered voices
//   rt_mon      music playing      rt_mtim frames left on this note     note data: freq low, freq high, frames (0 = end)
//   rt_son      effect frames left rt_sf current effect frequency       rt_sd its change per frame

import type { Asm } from './asm';
import type { RoutineDef } from './sprites-rt';

const t = (name: string) => 'rt_' + name;
const w = (n: string, off = 0) => ({ l: t(n), off });

/** SID frequency register value for a note number (0 = C0, 12 = C1 ... 48 = C4), PAL clock. */
export function noteFreq(note: number): number {
  const hz = 440 * Math.pow(2, (note + 12 - 69) / 12);
  return Math.min(0xffff, Math.round(hz * 16777216 / 985248));
}

/** "C4", "F#3", "Bb5" -> note number (0 = C0), or undefined */
export function parseNote(s: string): number | undefined {
  const m = /^([a-g])([#b]?)([0-7])$/i.exec(s.trim());
  if (!m) return undefined;
  const base = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[m[1].toLowerCase() as 'c'];
  const n = base + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12 * +m[3];
  return n >= 0 && n < 96 ? n : undefined;
}

/** The built-in sound effects on voice 3: wave, attack/decay, sustain/release, start frequency, change per frame, frames. */
export const EFFECTS: Record<string, [number, number, number, number, number, number]> = {
  beep: [0x40, 0x00, 0xf0, 0x4286, 0, 8],
  zap: [0x20, 0x00, 0xf0, 0x7000, -0x0500, 20],
  explosion: [0x80, 0x0a, 0x00, 0x2400, -0x00c0, 40],
  pickup: [0x40, 0x00, 0xf0, 0x1c00, 0x0300, 12],
  jump: [0x10, 0x00, 0xf0, 0x1000, 0x0180, 14],
  hit: [0x80, 0x00, 0x09, 0x0c00, -0x0040, 6],
};

export const SOUND_ROUTINES: Record<string, RoutineDef> = {
  /** Voice register offsets and filter masks within each chip. */
  voff: { deps: [], emit: (a) => { a.bytes(0, 7, 14); if (a.sid2) a.bytes(0, 7, 14); } },
  vbit: { deps: [], emit: (a) => a.bytes(1, 2, 4, 1, 2, 4) },

  /** start-up: volume 15, every voice a triangle with a short plucked envelope and a square pulse */
  sndinit: {
    deps: ['voff'], emit: (a) => {
      for (const n of ['vol', 'fmode', 'fres', 'mon', 'mtim', 'son']) a.bss(t(n), 1);
      for (const n of ['sf', 'sd']) a.bss(t(n), 2);
      a.bss(t('vctl'), a.sid2 ? 6 : 3);
      if (a.sid2) a.bss(t('fres2'), 1);
      const initChip = (base: number, first: number) => {
        const l = a.fresh();
        a.op('LDA', 'imm', 15);
        if (!first) a.op('STA', 'abs', t('vol'));
        a.op('STA', 'abs', base + 0x18);
        a.op('LDA', 'imm', 0); a.op('STA', 'abs', base + 0x17);
        a.op('LDX', 'imm', 2);
        a.label(l);
        a.op('LDY', 'abx', t('voff'));
        a.op('LDA', 'imm', 0); a.op('STA', 'aby', base + 2); a.op('LDA', 'imm', 8); a.op('STA', 'aby', base + 3);
        a.op('LDA', 'imm', 0x09); a.op('STA', 'aby', base + 5); a.op('LDA', 'imm', 0); a.op('STA', 'aby', base + 6);
        a.op('LDA', 'imm', 0x10); a.op('STA', 'abx', w('vctl', first)); a.op('STA', 'aby', base + 4);
        a.op('DEX'); a.op('BPL', 'rel', l);
      };
      initChip(0xd400, 0);
      if (a.sid2) initChip(a.sid2, 3);
      a.op('RTS');
    },
  },

  /** volume and filter type -> $D418 */
  sndvol: {
    deps: [], emit: (a) => {
      a.op('LDA', 'abs', t('fmode')); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc');
      a.op('ORA', 'abs', t('vol')); a.op('STA', 'abs', 0xd418);
      if (a.sid2) a.op('STA', 'abs', a.sid2 + 0x18);
      a.op('RTS');
    },
  },

  /** read music data: A = byte Y of the current note (the address is written into this instruction) */
  mget: {
    deps: [], emit: (a) => { a.label(t('mrd')); a.op('LDA', 'aby', 0xffff); a.op('RTS'); },
  },

  /** once per frame: the next note of the music, the effect's sweep */
  sndframe: {
    deps: ['mget'], emit: (a) => {
      const nomus = a.fresh(), rest = a.fresh(), adv = a.fresh(), end = a.fresh(), nofx = a.fresh(), a1 = a.fresh();
      a.op('LDA', 'abs', t('mon')); a.op('BEQ', 'rel', nomus);
      a.op('DEC', 'abs', t('mtim')); a.op('BNE', 'rel', nomus);
      a.op('LDY', 'imm', 2); a.op('JSR', 'abs', t('mget')); a.op('BEQ', 'rel', end);
      a.op('STA', 'abs', t('mtim'));
      a.bss(t('mf'), 1);
      a.op('LDY', 'imm', 0); a.op('JSR', 'abs', t('mget')); a.op('STA', 'abs', 0xd400); a.op('STA', 'abs', t('mf'));
      a.op('LDY', 'imm', 1); a.op('JSR', 'abs', t('mget')); a.op('STA', 'abs', 0xd401); a.op('ORA', 'abs', t('mf')); a.op('TAX');
      // gate off then on again: the next note starts its envelope afresh (frequency 0 = a rest: stays off)
      a.op('LDA', 'abs', t('vctl')); a.op('AND', 'imm', 0xfe); a.op('STA', 'abs', 0xd404);
      a.op('TXA'); a.op('BEQ', 'rel', rest);
      a.op('LDA', 'abs', t('vctl')); a.op('ORA', 'imm', 1); a.op('STA', 'abs', 0xd404);
      a.label(rest);
      a.label(adv);
      // next note: 3 bytes on
      a.op('CLC'); a.op('LDA', 'abs', w('mrd', 1)); a.op('ADC', 'imm', 3); a.op('STA', 'abs', w('mrd', 1));
      a.op('BCC', 'rel', a1); a.op('INC', 'abs', w('mrd', 2)); a.label(a1);
      a.op('JMP', 'abs', nomus);
      a.label(end);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', t('mon'));
      a.op('LDA', 'abs', t('vctl')); a.op('AND', 'imm', 0xfe); a.op('STA', 'abs', 0xd404);
      a.label(nomus);
      // the effect on voice 3: sweep the frequency, then let go
      a.op('LDA', 'abs', t('son')); a.op('BEQ', 'rel', nofx);
      a.op('CLC'); a.op('LDA', 'abs', t('sf')); a.op('ADC', 'abs', t('sd')); a.op('STA', 'abs', t('sf')); a.op('STA', 'abs', 0xd40e);
      a.op('LDA', 'abs', w('sf', 1)); a.op('ADC', 'abs', w('sd', 1)); a.op('STA', 'abs', w('sf', 1)); a.op('STA', 'abs', 0xd40f);
      a.op('DEC', 'abs', t('son')); a.op('BNE', 'rel', nofx);
      a.op('LDA', 'abs', w('vctl', 2)); a.op('AND', 'imm', 0xfe); a.op('STA', 'abs', 0xd412);
      a.label(nofx);
      a.op('RTS');
    },
  },

  /** X = effect number: start it on voice 3 */
  effect: {
    deps: ['sfxtab', 'voff'], emit: (a) => {
      a.op('TXA'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('ASL', 'acc'); a.op('TAX');
      a.op('SEI');
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 0xd412); a.op('STA', 'abs', t('son'));
      a.op('LDA', 'abx', w('sfxtab', 1)); a.op('STA', 'abs', 0xd413);
      a.op('LDA', 'abx', w('sfxtab', 2)); a.op('STA', 'abs', 0xd414);
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 0xd410); a.op('LDA', 'imm', 8); a.op('STA', 'abs', 0xd411);
      a.op('LDA', 'abx', w('sfxtab', 3)); a.op('STA', 'abs', t('sf')); a.op('STA', 'abs', 0xd40e);
      a.op('LDA', 'abx', w('sfxtab', 4)); a.op('STA', 'abs', w('sf', 1)); a.op('STA', 'abs', 0xd40f);
      a.op('LDA', 'abx', w('sfxtab', 5)); a.op('STA', 'abs', t('sd'));
      a.op('LDA', 'abx', w('sfxtab', 6)); a.op('STA', 'abs', w('sd', 1));
      a.op('LDA', 'abx', w('sfxtab', 0)); a.op('STA', 'abs', w('vctl', 2)); a.op('ORA', 'imm', 1); a.op('STA', 'abs', 0xd412);
      a.op('LDA', 'abx', w('sfxtab', 7)); a.op('STA', 'abs', t('son'));
      a.op('CLI'); a.op('RTS');
    },
  },

  /** the effects, 8 bytes each: wave, AD, SR, frequency low/high, change low/high, frames */
  sfxtab: {
    deps: [], emit: (a) => {
      for (const [wave, ad, sr, f, d, n] of Object.values(EFFECTS)) a.bytes(wave, ad, sr, f & 0xff, f >> 8, d & 0xff, (d >> 8) & 0xff, n);
    },
  },

  /** frequencies of notes 0-95 (C0 to B7), for "voice note(v) = number" */
  notes: {
    deps: [], emit: (a) => { for (let n = 0; n < 96; n++) a.word(noteFreq(n)); },
  },
};

/** names of the effects in the order of the table (sound zap = effect 1) */
export const EFFECT_NAMES = Object.keys(EFFECTS);
