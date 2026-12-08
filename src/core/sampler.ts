// "Ultimate Audio": the Ultimate's 7-channel sample player at $DF20-$DFFF
// (Gideon Zweijtzer, Ultimate Audio Register API v0.2, and the sampler VHDL in
// the 1541ultimate firmware). Each channel fetches 8- or 16-bit signed PCM from
// the Ultimate's memory by itself (REU memory starts at $01000000), at a rate of
// 6.25 MHz / (divider + 1), with volume, pan, a-b looping and an end-of-sample IRQ.
//
// Channel c has 32 write-only registers at $DF20 + c * $20 (big endian fields):
//   +$00 control: bit 0 gate, 1 repeat, 2 IRQ at end, 4-5 mode (00 8-bit, else 16-bit LE), 6 interleave
//   +$01 volume 0-63 (32 = unity)   +$02 pan 0-15 (0 left, 7/8 centre, 15 right)
//   +$04-$07 start address   +$09-$0B length in bytes   +$0E-$0F rate divider
//   +$11-$13 repeat point A  +$15-$17 repeat point B    +$1F IRQ clear (bit 0; $FF clears all)
// Reads: even addresses give the IRQ status (bit c = channel c), odd ones the version ($10).

const CHANNELS = 7;
const TICK_HZ = 6250000;
/** where REU memory sits in the Ultimate's memory map */
export const SAMPLER_REU_BASE = 0x01000000;
/** output level of a full-scale sample at unity volume, centre pan */
const GAIN = 0.25;

class Channel {
  ctrl = 0; volume = 0x3f; pan = 7;
  start = SAMPLER_REU_BASE; length = 0x10000; rate = 283;
  repA = 0x8000; repB = 0xc000;
  active = false;
  pos = 0;
  /** 6.25 MHz ticks until the next sample fetch */
  wait = 0;
  /** current output sample, -1..1 */
  value = 0;

  get step(): number { return (this.ctrl & 0x30 ? 2 : 1) * (this.ctrl & 0x40 ? 2 : 1); }
  get gains(): [number, number] {
    // linear pan law of the hardware: factor 0-7 per side, both 7 in the centre
    const p = this.pan & 15;
    return [Math.min(7, 15 - p) / 7, Math.min(7, p) / 7];
  }
}

export class UltimateAudio {
  ch = Array.from({ length: CHANNELS }, () => new Channel());
  irqStatus = 0;
  irqOut = false;
  onIrq: (active: boolean) => void = () => {};
  /** reads a byte of the Ultimate's memory (26-bit address) */
  mem: (addr: number) => number = () => 0;
  lastClock = 0;
  /** warp: channels advance but no audio is produced */
  fastForward = false;

  private ticksPerCycle = TICK_HZ / 985248;
  private cyclesPerSample = 985248 / 44100;
  private sampleOffset = 0;
  private outL = new Float32Array(32768);
  private outR = new Float32Array(32768);
  private outPos = 0;

  configure(clockRate: number, sampleRate: number): void {
    this.ticksPerCycle = TICK_HZ / clockRate;
    this.cyclesPerSample = clockRate / sampleRate;
  }

  reset(): void {
    for (const c of this.ch) { c.ctrl = 0; c.active = false; c.value = 0; }
    this.irqStatus = 0;
    this.updateIrq();
  }

  get playing(): boolean { return this.ch.some((c) => c.active); }

  read(addr: number): number { return addr & 1 ? 0x10 : this.irqStatus; }

  write(addr: number, v: number): void {
    const off = addr & 0x1f, n = ((addr >> 5) & 7) - 1;
    if (n < 0) return;
    const c = this.ch[n];
    switch (off) {
      case 0x00: {
        const was = c.ctrl;
        c.ctrl = v;
        if (v & 1 && !(was & 1)) { c.active = true; c.pos = 0; c.wait = 0; this.fetch(c); }
        else if (!(v & 1) && was & 1 && !(v & 2)) { c.active = false; c.value = 0; }
        break;
      }
      case 0x01: c.volume = v & 0x3f; break;
      case 0x02: c.pan = v & 0x0f; break;
      case 0x04: c.start = (c.start & 0x00ffffff) | ((v & 3) << 24); break;
      case 0x05: c.start = (c.start & 0x0300ffff) | (v << 16); break;
      case 0x06: c.start = (c.start & 0x03ff00ff) | (v << 8); break;
      case 0x07: c.start = (c.start & 0x03ffff00) | v; break;
      case 0x09: c.length = (c.length & 0x00ffff) | (v << 16); break;
      case 0x0a: c.length = (c.length & 0xff00ff) | (v << 8); break;
      case 0x0b: c.length = (c.length & 0xffff00) | v; break;
      case 0x0e: c.rate = (c.rate & 0x00ff) | (v << 8); break;
      case 0x0f: c.rate = (c.rate & 0xff00) | v; break;
      case 0x11: c.repA = (c.repA & 0x00ffff) | (v << 16); break;
      case 0x12: c.repA = (c.repA & 0xff00ff) | (v << 8); break;
      case 0x13: c.repA = (c.repA & 0xffff00) | v; break;
      case 0x15: c.repB = (c.repB & 0x00ffff) | (v << 16); break;
      case 0x16: c.repB = (c.repB & 0xff00ff) | (v << 8); break;
      case 0x17: c.repB = (c.repB & 0xffff00) | v; break;
      case 0x1f:
        if (v === 0xff) this.irqStatus = 0;
        else if (v & 1) this.irqStatus &= ~(1 << n);
        this.updateIrq();
        break;
    }
  }

  private updateIrq(): void {
    const on = this.irqStatus !== 0;
    if (on !== this.irqOut) { this.irqOut = on; this.onIrq(on); }
  }

  private fetch(c: Channel): void {
    const a = (c.start + c.pos) & 0x3ffffff;
    if (c.ctrl & 0x30) {
      const s = this.mem(a) | (this.mem((a + 1) & 0x3ffffff) << 8);
      c.value = (s << 16 >> 16) / 32768;
    } else c.value = (this.mem(a) << 24 >> 24) / 128;
  }

  /** Move a channel on by one sample: loop at point B, stop (and maybe interrupt) at the end. */
  private advance(c: Channel, n: number): void {
    c.pos = (c.pos + c.step) & 0xffffff;
    if (c.ctrl & 1 && c.ctrl & 2 && c.pos === c.repB) c.pos = c.repA;
    else if (c.pos === c.length) {
      c.active = false; c.value = 0;
      if (c.ctrl & 4) { this.irqStatus |= 1 << n; this.updateIrq(); }
      return;
    }
    this.fetch(c);
  }

  /** Advance by `cycles` C64 cycles, producing output samples. */
  clock(cycles: number): void {
    let left = cycles;
    while (left > 0) {
      // up to the next output sample
      const step = Math.min(left, Math.max(0, this.sampleOffset));
      if (step > 0) { this.run(step); left -= step; this.sampleOffset -= step; }
      if (this.sampleOffset <= 0) {
        this.sampleOffset += this.cyclesPerSample;
        if (!this.fastForward) this.emit();
      }
    }
  }

  private run(cycles: number): void {
    const ticks = cycles * this.ticksPerCycle;
    for (let n = 0; n < CHANNELS; n++) {
      const c = this.ch[n];
      if (!c.active) continue;
      c.wait -= ticks;
      const period = c.rate + 1;
      while (c.wait <= 0 && c.active) { c.wait += period; this.advance(c, n); }
    }
  }

  private emit(): void {
    let l = 0, r = 0;
    for (const c of this.ch) {
      if (!c.active) continue;
      const v = c.value * (c.volume / 32) * GAIN;
      const [gl, gr] = c.gains;
      l += v * gl; r += v * gr;
    }
    if (this.outPos >= this.outL.length) return;
    this.outL[this.outPos] = l; this.outR[this.outPos] = r; this.outPos++;
  }

  /**
   * Add `n` samples of sampler output to the SID's left/right buffers (the same
   * stretch of time); what was made beyond `n` waits for the next call.
   */
  mixInto(left: Float32Array, right: Float32Array, n: number): void {
    const m = Math.min(n, this.outPos);
    for (let i = 0; i < m; i++) { left[i] += this.outL[i]; right[i] += this.outR[i]; }
    this.outL.copyWithin(0, m, this.outPos); this.outR.copyWithin(0, m, this.outPos);
    this.outPos -= m;
    // more than a frame behind or ahead of the SID: start over in step with it
    if (this.outPos > 4096) this.outPos = 0;
  }

  saveState(): any {
    return {
      irq: this.irqStatus,
      ch: this.ch.map((c) => ({ ctrl: c.ctrl, volume: c.volume, pan: c.pan, start: c.start, length: c.length, rate: c.rate, repA: c.repA, repB: c.repB, active: c.active, pos: c.pos, wait: c.wait })),
    };
  }

  loadState(s: any): void {
    this.irqStatus = s.irq ?? 0;
    s.ch?.forEach((x: any, i: number) => {
      const c = this.ch[i];
      Object.assign(c, x);
      if (c.active) this.fetch(c); else c.value = 0;
    });
    this.irqOut = !this.irqStatus; this.updateIrq();
  }
}
