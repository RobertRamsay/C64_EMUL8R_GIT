// EMUL8R BASIC runtime, sprites: a raster interrupt once per frame moves
// sprites (glides and drifting), applies the screen-edge rules, animates them,
// collects collisions and writes the VIC-II registers. Positions are screen
// pixels (0,0 = top-left of the text area), kept with a 1/256 fraction.
//
// Per-sprite tables (8 bytes each, indexed by X = sprite number):
//   sxl/sxh/sfx  x position (whole low/high, fraction)    svxl/svxh  x speed (fraction, whole) per frame
//   syl/syh/sfy  y position                               svyl/svyh  y speed
//   smode 0 still, 1 drifting, 2 gliding    scl/sch frames left in a glide    stxl/stxh/styl/styh glide target
//   sedge edge rule (E_ values)    sehit edge was reached    aspd/atim/acur/afirst/alast animation
// The interrupt only uses its own memory (no zero page), so it can't upset the program.

import type { Asm } from './asm';

export const SPRITE_TABLES = ['sxl', 'sxh', 'sfx', 'syl', 'syh', 'sfy', 'svxl', 'svxh', 'svyl', 'svyh', 'smode', 'scl', 'sch',
  'stxl', 'stxh', 'styl', 'styh', 'sedge', 'sehit', 'aspd', 'atim', 'acur', 'afirst', 'alast'];

const t = (name: string) => 'rt_' + name;

/** Signed 16-bit compare of a table value (X-indexed) with a constant: branch (short) to `yes` when value < c. */
function ifLess(a: Asm, lo: string, hi: string, c: number, yes: string): void {
  const v = a.fresh();
  a.op('LDA', 'abx', t(lo)); a.op('CMP', 'imm', c & 0xff);
  a.op('LDA', 'abx', t(hi)); a.op('SBC', 'imm', (c >> 8) & 0xff);
  a.op('BVC', 'rel', v); a.op('EOR', 'imm', 0x80); a.label(v);
  a.op('BMI', 'rel', yes);
}

function setPos(a: Asm, lo: string, hi: string, frac: string, c: number): void {
  a.op('LDA', 'imm', c & 0xff); a.op('STA', 'abx', t(lo));
  a.op('LDA', 'imm', (c >> 8) & 0xff); a.op('STA', 'abx', t(hi));
  a.op('LDA', 'imm', 0); a.op('STA', 'abx', t(frac));
}

function negate(a: Asm, lo: string, hi: string): void {
  a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'abx', t(lo)); a.op('STA', 'abx', t(lo));
  a.op('LDA', 'imm', 0); a.op('SBC', 'abx', t(hi)); a.op('STA', 'abx', t(hi));
}

function zero(a: Asm, ...names: string[]): void {
  a.op('LDA', 'imm', 0);
  for (const n of names) a.op('STA', 'abx', t(n));
}

function flagEdge(a: Asm): void { a.op('LDA', 'imm', 1); a.op('STA', 'abx', t('sehit')); }

interface Axis { lo: string; hi: string; frac: string; vl: string; vh: string }
const AX: Axis = { lo: 'sxl', hi: 'sxh', frac: 'sfx', vl: 'svxl', vh: 'svxh' };
const AY: Axis = { lo: 'syl', hi: 'syh', frac: 'sfy', vl: 'svyl', vh: 'svyh' };
// a 24x21 sprite fully on the 320x200 screen
const MAXX = 320 - 24, MAXY = 200 - 21;

/** One axis of the stop / bounce rules: keep the position within min..max. */
function clampAxis(a: Asm, p: Axis, min: number, max: number, bounce: boolean): void {
  const under = a.fresh(), ok = a.fresh(), check = a.fresh();
  ifLess(a, p.lo, p.hi, min, under);
  a.op('JMP', 'abs', check);
  a.label(under);
  setPos(a, p.lo, p.hi, p.frac, min);
  if (bounce) negate(a, p.vl, p.vh); else zero(a, p.vl, p.vh);
  flagEdge(a);
  a.op('JMP', 'abs', ok);
  a.label(check);
  ifLess(a, p.lo, p.hi, max + 1, ok);
  setPos(a, p.lo, p.hi, p.frac, max);
  if (bounce) negate(a, p.vl, p.vh); else zero(a, p.vl, p.vh);
  flagEdge(a);
  a.label(ok);
}

/** Add one frame of speed to one axis. */
function step(a: Asm, p: Axis): void {
  const pos = a.fresh();
  a.op('LDY', 'imm', 0); a.op('LDA', 'abx', t(p.vh)); a.op('BPL', 'rel', pos); a.op('DEY'); a.label(pos);
  a.op('STY', 'abs', t('itmp'));
  a.op('CLC');
  a.op('LDA', 'abx', t(p.frac)); a.op('ADC', 'abx', t(p.vl)); a.op('STA', 'abx', t(p.frac));
  a.op('LDA', 'abx', t(p.lo)); a.op('ADC', 'abx', t(p.vh)); a.op('STA', 'abx', t(p.lo));
  a.op('LDA', 'abx', t(p.hi)); a.op('ADC', 'abs', t('itmp')); a.op('STA', 'abx', t(p.hi));
}

function collisionTest(a: Asm, shadow: string): void {
  const z = a.fresh();
  // PHP/PLP, not CLI: this may run inside a raster procedure, where interrupts must stay off
  a.op('PHP'); a.op('SEI');
  a.op('LDA', 'aby', t('bit')); a.op('AND', 'abs', t(shadow)); a.op('BEQ', 'rel', z);
  a.op('LDA', 'aby', t('bit')); a.op('EOR', 'imm', 0xff); a.op('AND', 'abs', t(shadow)); a.op('STA', 'abs', t(shadow));
  a.op('PLP'); a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
  a.label(z); a.op('PLP'); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
}

export interface RoutineDef { deps: string[]; emit: (a: Asm) => void }

const w = (n: string, off = 0) => ({ l: t(n), off });

export const SPRITE_ROUTINES: Record<string, RoutineDef> = {
  /** bit masks 1, 2, 4 ... 128 */
  bit: { deps: [], emit: (a) => { a.bytes(1, 2, 4, 8, 16, 32, 64, 128); } },

  /** take over the interrupt: a raster interrupt at line 251 every frame, then the KERNAL's own work (keys, clock) */
  irqon: {
    deps: [], emit: (a) => {
      // rt_irq, the handler, is built by the compiler: it calls only what the program uses, then
      // jumps on through rt_irqjmp, a JMP whose address is the old vector (no JMP ($xxFF) trap)
      a.op('SEI');
      a.op('LDA', 'imm', 0x7f); a.op('STA', 'abs', 0xdc0d); a.op('LDA', 'abs', 0xdc0d);
      a.op('LDA', 'abs', 0x0314); a.op('STA', 'abs', w('irqjmp', 1)); a.op('LDA', 'abs', 0x0315); a.op('STA', 'abs', w('irqjmp', 2));
      a.op('LDA', 'imm', { l: t('irq'), part: 'lo' }); a.op('STA', 'abs', 0x0314);
      a.op('LDA', 'imm', { l: t('irq'), part: 'hi' }); a.op('STA', 'abs', 0x0315);
      a.op('LDA', 'imm', 251); a.op('STA', 'abs', 0xd012);
      a.op('LDA', 'abs', 0xd011); a.op('AND', 'imm', 0x7f); a.op('STA', 'abs', 0xd011);
      a.op('LDA', 'imm', 1); a.op('STA', 'abs', 0xd01a); a.op('STA', 'abs', 0xd019);
      a.op('CLI'); a.op('RTS');
    },
  },

  /** give the interrupt back to the KERNAL (its 60 Hz timer) */
  irqoff: {
    deps: [], emit: (a) => {
      a.op('SEI');
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', 0xd01a); a.op('LDA', 'imm', 0xff); a.op('STA', 'abs', 0xd019);
      a.op('LDA', 'abs', w('irqjmp', 1)); a.op('STA', 'abs', 0x0314); a.op('LDA', 'abs', w('irqjmp', 2)); a.op('STA', 'abs', 0x0315);
      a.op('LDA', 'imm', 0x81); a.op('STA', 'abs', 0xdc0d);
      a.op('CLI'); a.op('RTS');
    },
  },

  /** once per frame: collisions, movement, edges, animation, VIC-II registers */
  sprframe: {
    deps: ['bit', 'edge'], emit: (a) => {
      for (const n of SPRITE_TABLES) a.bss(t(n), 8);
      a.bss(t('itmp'), 1); a.bss(t('imsb'), 1); a.bss(t('cols'), 1); a.bss(t('coln'), 1); a.bss(t('colb'), 1);
      // coln: touching in the frame just drawn (sprite hits); cols: since last asked (sprite hit)
      a.op('LDA', 'abs', 0xd01e); a.op('STA', 'abs', t('coln')); a.op('ORA', 'abs', t('cols')); a.op('STA', 'abs', t('cols'));
      a.op('LDA', 'abs', 0xd01f); a.op('ORA', 'abs', t('colb')); a.op('STA', 'abs', t('colb'));
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', t('imsb'));
      a.op('LDX', 'imm', 7);
      const loop = a.fresh(), move = a.fresh(), hw = a.fresh(), count = a.fresh(), nomsb = a.fresh();
      const noanim = a.fresh(), setp = a.fresh(), done = a.fresh(), c1 = a.fresh();
      a.label(loop);
      a.op('LDA', 'abx', t('smode')); a.op('BNE', 'rel', move); a.op('JMP', 'abs', hw);
      a.label(move);
      step(a, AX); step(a, AY);
      a.op('LDA', 'abx', t('smode')); a.op('CMP', 'imm', 2); a.op('BEQ', 'rel', count);
      a.op('JSR', 'abs', t('edge')); a.op('JMP', 'abs', hw);
      a.label(count);
      // a glide: count down, and land exactly on the target
      a.op('LDA', 'abx', t('scl')); a.op('BNE', 'rel', c1); a.op('DEC', 'abx', t('sch')); a.label(c1); a.op('DEC', 'abx', t('scl'));
      a.op('LDA', 'abx', t('scl')); a.op('ORA', 'abx', t('sch')); a.op('BNE', 'rel', hw);
      a.op('LDA', 'abx', t('stxl')); a.op('STA', 'abx', t('sxl')); a.op('LDA', 'abx', t('stxh')); a.op('STA', 'abx', t('sxh'));
      a.op('LDA', 'abx', t('styl')); a.op('STA', 'abx', t('syl')); a.op('LDA', 'abx', t('styh')); a.op('STA', 'abx', t('syh'));
      zero(a, 'sfx', 'sfy', 'svxl', 'svxh', 'svyl', 'svyh', 'smode');
      a.label(hw);
      // VIC-II: x + 24 (bit 8 into $D010), y + 50
      a.op('TXA'); a.op('ASL', 'acc'); a.op('TAY');
      a.op('CLC'); a.op('LDA', 'abx', t('sxl')); a.op('ADC', 'imm', 24); a.op('STA', 'aby', 0xd000);
      a.op('LDA', 'abx', t('sxh')); a.op('ADC', 'imm', 0); a.op('AND', 'imm', 1); a.op('BEQ', 'rel', nomsb);
      a.op('LDA', 'abs', t('imsb')); a.op('ORA', 'abx', t('bit')); a.op('STA', 'abs', t('imsb'));
      a.label(nomsb);
      a.op('CLC'); a.op('LDA', 'abx', t('syl')); a.op('ADC', 'imm', 50); a.op('STA', 'aby', 0xd001);
      // animation: every aspd frames show the next frame, from afirst to alast and round again
      a.op('LDA', 'abx', t('aspd')); a.op('BEQ', 'rel', noanim);
      a.op('DEC', 'abx', t('atim')); a.op('BNE', 'rel', noanim);
      a.op('STA', 'abx', t('atim'));
      a.op('INC', 'abx', t('acur'));
      a.op('LDA', 'abx', t('acur')); a.op('CMP', 'abx', t('alast')); a.op('BEQ', 'rel', setp); a.op('BCC', 'rel', setp);
      a.op('LDA', 'abx', t('afirst')); a.op('STA', 'abx', t('acur'));
      a.label(setp);
      a.op('LDY', 'abx', t('acur')); a.op('LDA', 'aby', t('frames')); a.op('STA', 'abx', a.screen + 0x3f8);
      a.label(noanim);
      a.op('DEX'); a.op('BMI', 'rel', done); a.op('JMP', 'abs', loop);
      a.label(done);
      a.op('LDA', 'abs', t('imsb')); a.op('STA', 'abs', 0xd010);
      a.op('RTS');
    },
  },

  /** the edge rule of a drifting sprite (X = sprite) */
  edge: {
    deps: ['bit', 'sdrift'], emit: (a) => {
      const go = a.fresh(), notStop = a.fresh(), notBounce = a.fresh(), notWrap = a.fresh();
      a.op('LDA', 'abx', t('sedge')); a.op('BNE', 'rel', go); a.op('RTS');
      a.label(go);
      a.op('CMP', 'imm', 1); a.op('BEQ', 'rel', notStop + 'go'); a.op('JMP', 'abs', notStop);
      a.label(notStop + 'go');
      clampAxis(a, AX, 0, MAXX, false); clampAxis(a, AY, 0, MAXY, false);
      a.op('JMP', 'abs', t('sdrift')); // both speeds 0: no longer moving
      a.label(notStop);
      a.op('CMP', 'imm', 3); a.op('BEQ', 'rel', notBounce + 'go'); a.op('JMP', 'abs', notBounce);
      a.label(notBounce + 'go');
      clampAxis(a, AX, 0, MAXX, true); clampAxis(a, AY, 0, MAXY, true);
      a.op('RTS');
      a.label(notBounce);
      a.op('CMP', 'imm', 2); a.op('BEQ', 'rel', notWrap + 'go'); a.op('JMP', 'abs', notWrap);
      a.label(notWrap + 'go');
      // wrap: off one side, back on the other
      for (const [p, lo, hi] of [[AX, -24, 320], [AY, -21, 200]] as const) {
        const under = a.fresh(), check = a.fresh(), ok = a.fresh();
        ifLess(a, p.lo, p.hi, lo, under); a.op('JMP', 'abs', check);
        a.label(under); setPos(a, p.lo, p.hi, p.frac, hi - 1); flagEdge(a); a.op('JMP', 'abs', ok);
        a.label(check); ifLess(a, p.lo, p.hi, hi + 1, ok);
        setPos(a, p.lo, p.hi, p.frac, lo + 1); flagEdge(a);
        a.label(ok);
      }
      a.op('RTS');
      a.label(notWrap);
      // hide: once fully off the screen, switch the sprite off and stop it
      const off = a.fresh(), keep = a.fresh(), n1 = a.fresh(), n2 = a.fresh();
      ifLess(a, 'sxl', 'sxh', -24, off); ifLess(a, 'sxl', 'sxh', 321, n1); a.op('JMP', 'abs', off); a.label(n1);
      ifLess(a, 'syl', 'syh', -21, off); ifLess(a, 'syl', 'syh', 201, n2); a.op('JMP', 'abs', off); a.label(n2);
      a.op('JMP', 'abs', keep);
      a.label(off);
      a.op('LDA', 'abx', t('bit')); a.op('EOR', 'imm', 0xff); a.op('AND', 'abs', 0xd015); a.op('STA', 'abs', 0xd015);
      zero(a, 'svxl', 'svxh', 'svyl', 'svyh', 'smode'); flagEdge(a);
      a.label(keep);
      a.op('RTS');
    },
  },

  /** X = sprite: drifting if it has any speed, else still */
  sdrift: {
    deps: [], emit: (a) => {
      const s = a.fresh();
      a.op('LDA', 'abx', t('svxl')); a.op('ORA', 'abx', t('svxh')); a.op('ORA', 'abx', t('svyl')); a.op('ORA', 'abx', t('svyh'));
      a.op('BEQ', 'rel', s); a.op('LDA', 'imm', 1);
      a.label(s); a.op('STA', 'abx', t('smode')); a.op('RTS');
    },
  },

  /** unsigned 24-bit / 16-bit (divisor below 32768): rt_u = rt_u / rt_v, remainder rt_r */
  udiv24: {
    deps: [], emit: (a) => {
      a.bss(t('u'), 3); a.bss(t('v'), 2); a.bss(t('r'), 2);
      const loop = a.fresh(), skip = a.fresh();
      a.op('LDA', 'imm', 0); a.op('STA', 'abs', t('r')); a.op('STA', 'abs', w('r', 1)); a.op('LDY', 'imm', 24);
      a.label(loop);
      a.op('ASL', 'abs', t('u')); a.op('ROL', 'abs', w('u', 1)); a.op('ROL', 'abs', w('u', 2));
      a.op('ROL', 'abs', t('r')); a.op('ROL', 'abs', w('r', 1));
      a.op('LDA', 'abs', t('r')); a.op('SEC'); a.op('SBC', 'abs', t('v')); a.op('TAX');
      a.op('LDA', 'abs', w('r', 1)); a.op('SBC', 'abs', w('v', 1)); a.op('BCC', 'rel', skip);
      a.op('STA', 'abs', w('r', 1)); a.op('STX', 'abs', t('r')); a.op('INC', 'abs', t('u'));
      a.label(skip);
      a.op('DEY'); a.op('BNE', 'rel', loop); a.op('RTS');
    },
  },

  /** glide sprite rt_gn to (rt_gtx, rt_gty) at rt_gs pixels per frame (8.8), in a straight line */
  sglide: {
    deps: ['udiv24'], emit: (a) => {
      for (const n of ['gtx', 'gty', 'gs', 'gdx', 'gdy', 'gax', 'gay', 'gsteps']) a.bss(t(n), 2);
      a.bss(t('gn'), 1);
      a.op('LDX', 'abs', t('gn'));
      // dx = tx - x, dy = ty - y, and their sizes
      for (const [d, tg, lo, hi, ab] of [['gdx', 'gtx', 'sxl', 'sxh', 'gax'], ['gdy', 'gty', 'syl', 'syh', 'gay']] as const) {
        a.op('SEC'); a.op('LDA', 'abs', w(tg)); a.op('SBC', 'abx', t(lo)); a.op('STA', 'abs', w(d)); a.op('STA', 'abs', w(ab));
        a.op('LDA', 'abs', w(tg, 1)); a.op('SBC', 'abx', t(hi)); a.op('STA', 'abs', w(d, 1)); a.op('STA', 'abs', w(ab, 1));
        const pos = a.fresh();
        a.op('BPL', 'rel', pos);
        a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'abs', w(ab)); a.op('STA', 'abs', w(ab));
        a.op('LDA', 'imm', 0); a.op('SBC', 'abs', w(ab, 1)); a.op('STA', 'abs', w(ab, 1));
        a.label(pos);
      }
      // the longer distance, into the top two bytes of the dividend (= distance * 256)
      const useY = a.fresh(), have = a.fresh();
      a.op('LDA', 'abs', w('gax')); a.op('CMP', 'abs', w('gay')); a.op('LDA', 'abs', w('gax', 1)); a.op('SBC', 'abs', w('gay', 1)); a.op('BCC', 'rel', useY);
      a.op('LDA', 'abs', w('gax')); a.op('STA', 'abs', w('u', 1)); a.op('LDA', 'abs', w('gax', 1)); a.op('STA', 'abs', w('u', 2)); a.op('JMP', 'abs', have);
      a.label(useY);
      a.op('LDA', 'abs', w('gay')); a.op('STA', 'abs', w('u', 1)); a.op('LDA', 'abs', w('gay', 1)); a.op('STA', 'abs', w('u', 2));
      a.label(have);
      const notThere = a.fresh(), land = a.fresh();
      a.op('LDA', 'abs', w('u', 1)); a.op('ORA', 'abs', w('u', 2)); a.op('BNE', 'rel', notThere);
      a.op('JMP', 'abs', land);
      a.label(notThere);
      // speed: at least 3/256 so a glide can't take for ever; a negative speed counts as positive
      const sp = a.fresh(), big = a.fresh();
      a.op('LDA', 'abs', w('gs', 1)); a.op('BPL', 'rel', sp);
      a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'abs', w('gs')); a.op('STA', 'abs', w('gs'));
      a.op('LDA', 'imm', 0); a.op('SBC', 'abs', w('gs', 1)); a.op('STA', 'abs', w('gs', 1));
      a.label(sp);
      a.op('LDA', 'abs', w('gs', 1)); a.op('BNE', 'rel', big); a.op('LDA', 'abs', w('gs')); a.op('CMP', 'imm', 3); a.op('BCS', 'rel', big);
      a.op('LDA', 'imm', 3); a.op('STA', 'abs', w('gs'));
      a.label(big);
      // steps = (distance * 256 + speed - 1) / speed, at most 32767
      a.op('SEC'); a.op('LDA', 'abs', w('gs')); a.op('SBC', 'imm', 1); a.op('STA', 'abs', w('u'));
      a.op('LDA', 'abs', w('gs', 1)); a.op('SBC', 'imm', 0); a.op('CLC'); a.op('ADC', 'abs', w('u', 1)); a.op('STA', 'abs', w('u', 1));
      a.op('LDA', 'abs', w('u', 2)); a.op('ADC', 'imm', 0); a.op('STA', 'abs', w('u', 2));
      a.op('LDA', 'abs', w('gs')); a.op('STA', 'abs', w('v')); a.op('LDA', 'abs', w('gs', 1)); a.op('STA', 'abs', w('v', 1));
      a.op('JSR', 'abs', t('udiv24'));
      const okSteps = a.fresh(), clamp = a.fresh(), nz = a.fresh();
      a.op('LDA', 'abs', w('u', 2)); a.op('BNE', 'rel', clamp); a.op('LDA', 'abs', w('u', 1)); a.op('BPL', 'rel', okSteps);
      a.label(clamp);
      a.op('LDA', 'imm', 0xff); a.op('STA', 'abs', w('u')); a.op('LDA', 'imm', 0x7f); a.op('STA', 'abs', w('u', 1));
      a.label(okSteps);
      a.op('LDA', 'abs', w('u')); a.op('ORA', 'abs', w('u', 1)); a.op('BNE', 'rel', nz); a.op('INC', 'abs', w('u'));
      a.label(nz);
      a.op('LDA', 'abs', w('u')); a.op('STA', 'abs', w('gsteps')); a.op('LDA', 'abs', w('u', 1)); a.op('STA', 'abs', w('gsteps', 1));
      // speed per axis = size * 256 / steps, with the sign of the distance
      for (const [ab, d, vl, vh] of [['gax', 'gdx', 'svxl', 'svxh'], ['gay', 'gdy', 'svyl', 'svyh']] as const) {
        a.op('LDA', 'imm', 0); a.op('STA', 'abs', w('u'));
        a.op('LDA', 'abs', w(ab)); a.op('STA', 'abs', w('u', 1)); a.op('LDA', 'abs', w(ab, 1)); a.op('STA', 'abs', w('u', 2));
        a.op('LDA', 'abs', w('gsteps')); a.op('STA', 'abs', w('v')); a.op('LDA', 'abs', w('gsteps', 1)); a.op('STA', 'abs', w('v', 1));
        a.op('JSR', 'abs', t('udiv24'));
        const pos = a.fresh();
        a.op('LDA', 'abs', w(d, 1)); a.op('BPL', 'rel', pos);
        a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'abs', w('u')); a.op('STA', 'abs', w('u'));
        a.op('LDA', 'imm', 0); a.op('SBC', 'abs', w('u', 1)); a.op('STA', 'abs', w('u', 1));
        a.label(pos);
        a.op('LDX', 'abs', t('gn'));
        a.op('SEI');
        a.op('LDA', 'abs', w('u')); a.op('STA', 'abx', t(vl)); a.op('LDA', 'abs', w('u', 1)); a.op('STA', 'abx', t(vh));
        a.op('CLI');
      }
      a.op('LDX', 'abs', t('gn'));
      a.op('SEI');
      a.op('LDA', 'abs', w('gtx')); a.op('STA', 'abx', t('stxl')); a.op('LDA', 'abs', w('gtx', 1)); a.op('STA', 'abx', t('stxh'));
      a.op('LDA', 'abs', w('gty')); a.op('STA', 'abx', t('styl')); a.op('LDA', 'abs', w('gty', 1)); a.op('STA', 'abx', t('styh'));
      a.op('LDA', 'abs', w('gsteps')); a.op('STA', 'abx', t('scl')); a.op('LDA', 'abs', w('gsteps', 1)); a.op('STA', 'abx', t('sch'));
      a.op('LDA', 'imm', 0); a.op('STA', 'abx', t('sfx')); a.op('STA', 'abx', t('sfy'));
      a.op('LDA', 'imm', 2); a.op('STA', 'abx', t('smode'));
      a.op('CLI'); a.op('RTS');
      // already there: just stand on the target
      a.label(land);
      a.op('SEI');
      a.op('LDA', 'abs', w('gtx')); a.op('STA', 'abx', t('sxl')); a.op('LDA', 'abs', w('gtx', 1)); a.op('STA', 'abx', t('sxh'));
      a.op('LDA', 'abs', w('gty')); a.op('STA', 'abx', t('syl')); a.op('LDA', 'abs', w('gty', 1)); a.op('STA', 'abx', t('syh'));
      zero(a, 'smode', 'sfx', 'sfy');
      a.op('CLI'); a.op('RTS');
    },
  },

  /** Y = sprite: has it touched another sprite since last asked? (A/X = -1 or 0; clears its mark) */
  shit: { deps: ['bit'], emit: (a) => collisionTest(a, 'cols') },
  /** Y = sprite: has it touched the background (text or graphics) since last asked? */
  sbghit: { deps: ['bit'], emit: (a) => collisionTest(a, 'colb') },
  /** Y = sprite: did it reach the screen edge (by its edge rule) since last asked? */
  sedgehit: {
    deps: [], emit: (a) => {
      const z = a.fresh();
      a.op('LDA', 'aby', t('sehit')); a.op('BEQ', 'rel', z);
      a.op('LDA', 'imm', 0); a.op('STA', 'aby', t('sehit'));
      a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
      a.label(z); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** sprites rt_ha and rt_hb touching: both marked by the VIC-II in the last frame and their boxes overlap (A/X = -1 or 0) */
  shits: {
    deps: ['bit'], emit: (a) => {
      a.bss(t('ha'), 1); a.bss(t('hb'), 1); a.bss(t('hd'), 2);
      const no = a.fresh(), far = a.fresh();
      const b1 = a.fresh(), b2 = a.fresh();
      a.op('LDX', 'abs', t('ha')); a.op('LDA', 'abx', t('bit')); a.op('AND', 'abs', t('coln')); a.op('BNE', 'rel', b1); a.op('JMP', 'abs', no);
      a.label(b1);
      a.op('LDX', 'abs', t('hb')); a.op('LDA', 'abx', t('bit')); a.op('AND', 'abs', t('coln')); a.op('BNE', 'rel', b2); a.op('JMP', 'abs', no);
      a.label(b2);
      for (const [lo, hi, size] of [['sxl', 'sxh', 24], ['syl', 'syh', 21]] as const) {
        // |a - b| < size
        const pos = a.fresh(), fits = a.fresh();
        a.op('LDX', 'abs', t('ha')); a.op('LDY', 'abs', t('hb'));
        a.op('SEC'); a.op('LDA', 'abx', t(lo)); a.op('SBC', 'aby', t(lo)); a.op('STA', 'abs', t('hd'));
        a.op('LDA', 'abx', t(hi)); a.op('SBC', 'aby', t(hi)); a.op('STA', 'abs', w('hd', 1));
        a.op('BPL', 'rel', pos);
        a.op('LDA', 'imm', 0); a.op('SEC'); a.op('SBC', 'abs', t('hd')); a.op('STA', 'abs', t('hd'));
        a.op('LDA', 'imm', 0); a.op('SBC', 'abs', w('hd', 1)); a.op('STA', 'abs', w('hd', 1));
        a.label(pos);
        a.op('LDA', 'abs', w('hd', 1)); a.op('BNE', 'rel', far);
        a.op('LDA', 'abs', t('hd')); a.op('CMP', 'imm', size); a.op('BCC', 'rel', fits);
        a.op('JMP', 'abs', far);
        a.label(fits);
      }
      a.op('LDA', 'imm', 0xff); a.op('TAX'); a.op('RTS');
      a.label(far);
      a.label(no); a.op('LDA', 'imm', 0); a.op('TAX'); a.op('RTS');
    },
  },

  /** A = 0 for port 2, 1 for port 1: wait until fire is pressed and let go (the wait gathers randomness) */
  wfire: {
    deps: [], emit: (a) => {
      a.bss(t('ent'), 2);
      const l = a.fresh(), s = a.fresh(), r = a.fresh();
      a.op('TAY');
      a.label(l);
      a.op('INC', 'abs', t('ent')); a.op('BNE', 'rel', s); a.op('INC', 'abs', w('ent', 1)); a.label(s);
      a.op('LDA', 'aby', 0xdc00); a.op('AND', 'imm', 0x10); a.op('BNE', 'rel', l);
      a.label(r);
      a.op('LDA', 'aby', 0xdc00); a.op('AND', 'imm', 0x10); a.op('BEQ', 'rel', r);
      a.op('RTS');
    },
  },
};

/** C64 keyboard: PETSCII code (as K_ values) -> [row bit written to $DC00, column bit read from $DC01] */
export function keyMatrix(code: number): [number, number] | undefined {
  const rows = [
    [20, 13, 29, 136, 133, 134, 135, 17],
    [51, 87, 65, 52, 90, 83, 69, 256],
    [53, 82, 68, 54, 67, 70, 84, 88],
    [55, 89, 71, 56, 66, 72, 85, 86],
    [57, 73, 74, 48, 77, 75, 79, 78],
    [43, 80, 76, 45, 46, 58, 64, 44],
    [92, 42, 59, 19, -1, 61, 94, 47],
    [49, 95, 257, 50, 32, 258, 81, 3],
  ];
  // shifted keys share a key with their unshifted one
  const same: Record<number, number> = { 145: 17, 157: 29, 137: 133, 138: 134, 139: 135, 140: 136 };
  const c = same[code] ?? code;
  for (let r = 0; r < 8; r++) { const col = rows[r].indexOf(c); if (col >= 0) return [r, col]; }
  return undefined;
}
