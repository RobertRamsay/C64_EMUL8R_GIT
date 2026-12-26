// Sound effects after the SID, for listening (Settings > Audio > Adjust the sound): stereo width,
// a 5-band equaliser, echo and reverb (Freeverb's combs and all-passes). Plain JavaScript on the
// left and right samples the machine makes each frame; nothing runs while everything is off.
// From AMULET (src/core/audiofx.ts), which has the same chain on interleaved samples.

export type ReverbKind = 'off' | 'room' | 'hall' | 'plate';

export interface AudioFxSettings {
  /** the stereo of two SIDs kept, per cent: 100 = SID 1 hard left, SID 2 hard right; 0 = mono */
  width: number;
  /** gain in dB of each band: 80 Hz (shelf), 250 Hz, 1 kHz, 4 kHz, 12 kHz (shelf) */
  eq: number[];
  reverb: ReverbKind;
  /** reverb wet, per cent */
  reverbMix: number;
  echo: boolean;
  /** echo delay in milliseconds, feedback and wet in per cent */
  echoMs: number; echoFeedback: number; echoMix: number;
}

export const EQ_BANDS = [80, 250, 1000, 4000, 12000];
export const EQ_MAX_DB = 12;

export const DEFAULT_AUDIO_FX: AudioFxSettings = {
  width: 100, eq: [0, 0, 0, 0, 0], reverb: 'off', reverbMix: 20, echo: false, echoMs: 250, echoFeedback: 30, echoMix: 20,
};

/** the equaliser's ready-made curves */
export const EQ_PRESETS: [string, string, number[]][] = [
  ['flat', 'Flat', [0, 0, 0, 0, 0]],
  ['warm', 'Warm (fuller bass, softer top)', [4, 2, 0, -1, -3]],
  ['bright', 'Bright (crisper highs)', [0, 0, 0, 3, 5]],
  ['boost', 'Boost (bass and sparkle)', [6, 2, -1, 2, 5]],
  ['tv', 'Small TV speaker', [-10, -2, 2, 0, -8]],
  ['headphones', 'Headphones (gentle)', [2, 0, -1, 1, 1]],
];

/** settings from the settings file or a configuration: every value in range */
export function readAudioFx(v: unknown): AudioFxSettings {
  const d = DEFAULT_AUDIO_FX;
  const o: any = v && typeof v === 'object' ? v : {};
  const num = (x: unknown, lo: number, hi: number, def: number) => Math.max(lo, Math.min(hi, typeof x === 'number' && Number.isFinite(x) ? x : def));
  const eq = Array.isArray(o.eq) ? o.eq : d.eq;
  return {
    width: num(o.width, 0, 100, d.width),
    eq: EQ_BANDS.map((_, i) => num(eq[i], -EQ_MAX_DB, EQ_MAX_DB, 0)),
    reverb: ['off', 'room', 'hall', 'plate'].includes(o.reverb) ? o.reverb : d.reverb,
    reverbMix: num(o.reverbMix, 0, 100, d.reverbMix),
    echo: typeof o.echo === 'boolean' ? o.echo : d.echo,
    echoMs: num(o.echoMs, 30, 1000, d.echoMs),
    echoFeedback: num(o.echoFeedback, 0, 90, d.echoFeedback),
    echoMix: num(o.echoMix, 0, 100, d.echoMix),
  };
}

/** does anything change the sound? */
export function audioFxActive(s: AudioFxSettings): boolean {
  return s.width < 100 || s.eq.some((g) => g !== 0) || (s.reverb !== 'off' && s.reverbMix > 0) || (s.echo && s.echoMix > 0);
}

// ---------------------------------------------------------------- biquads (RBJ cookbook)
class Biquad {
  b0 = 1; b1 = 0; b2 = 0; a1 = 0; a2 = 0;
  // state per channel (direct form I)
  x1 = [0, 0]; x2 = [0, 0]; y1 = [0, 0]; y2 = [0, 0];
  set(kind: 'low' | 'peak' | 'high', f: number, db: number, rate: number, q = 0.9): void {
    const A = Math.pow(10, db / 40), w = 2 * Math.PI * Math.min(f, rate * 0.45) / rate;
    const cs = Math.cos(w), sn = Math.sin(w);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (kind === 'peak') {
      const al = sn / (2 * q);
      b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
    } else {
      const al = sn / 2 * Math.SQRT2, sq = 2 * Math.sqrt(A) * al;
      if (kind === 'low') {
        b0 = A * ((A + 1) - (A - 1) * cs + sq); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sq);
        a0 = (A + 1) + (A - 1) * cs + sq; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sq;
      } else {
        b0 = A * ((A + 1) + (A - 1) * cs + sq); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sq);
        a0 = (A + 1) - (A - 1) * cs + sq; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sq;
      }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  run(c: number, x: number): number {
    const y = this.b0 * x + this.b1 * this.x1[c] + this.b2 * this.x2[c] - this.a1 * this.y1[c] - this.a2 * this.y2[c];
    this.x2[c] = this.x1[c]; this.x1[c] = x; this.y2[c] = this.y1[c];
    this.y1[c] = Math.abs(y) < 1e-20 ? 0 : y;   // no denormals in the silence after a sound
    return this.y1[c];
  }
  clear(): void { this.x1 = [0, 0]; this.x2 = [0, 0]; this.y1 = [0, 0]; this.y2 = [0, 0]; }
}

// ---------------------------------------------------------------- Freeverb
class Comb {
  buf: Float32Array; i = 0; store = 0;
  constructor(n: number) { this.buf = new Float32Array(n); }
  run(x: number, feedback: number, damp: number): number {
    const y = this.buf[this.i];
    this.store = y * (1 - damp) + this.store * damp;
    if (Math.abs(this.store) < 1e-20) this.store = 0;
    this.buf[this.i] = x + this.store * feedback;
    if (++this.i >= this.buf.length) this.i = 0;
    return y;
  }
}
class AllPass {
  buf: Float32Array; i = 0;
  constructor(n: number) { this.buf = new Float32Array(n); }
  run(x: number): number {
    const b = this.buf[this.i];
    this.buf[this.i] = x + b * 0.5;
    if (++this.i >= this.buf.length) this.i = 0;
    return b - x;
  }
}
const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];
const SPREAD = 23;
/** room size (comb feedback), damping, pre-delay ms and the tank's length scale of each kind */
const REVERBS: Record<Exclude<ReverbKind, 'off'>, { room: number; damp: number; pre: number; scale: number }> = {
  room: { room: 0.72, damp: 0.45, pre: 8, scale: 0.7 },
  hall: { room: 0.88, damp: 0.35, pre: 25, scale: 1.25 },
  plate: { room: 0.82, damp: 0.12, pre: 0, scale: 0.9 },
};

class Reverb {
  combs: Comb[][]; aps: AllPass[][]; pre: Float32Array; preN: number; pi = 0;
  room: number; damp: number;
  constructor(kind: Exclude<ReverbKind, 'off'>, rate: number) {
    const k = REVERBS[kind], sc = rate / 44100 * k.scale;
    this.room = k.room; this.damp = k.damp;
    this.combs = [0, 1].map((c) => COMBS.map((n) => new Comb(Math.max(1, Math.round((n + c * SPREAD) * sc)))));
    this.aps = [0, 1].map((c) => ALLPASSES.map((n) => new AllPass(Math.max(1, Math.round((n + c * SPREAD) * rate / 44100)))));
    this.preN = Math.max(1, Math.round(k.pre / 1000 * rate));
    this.pre = new Float32Array(this.preN * 2);
  }
  /** wet stereo of a stereo input, into out */
  run(l: number, r: number, out: number[]): void {
    const p = this.pi * 2;
    const il = this.pre[p], ir = this.pre[p + 1];
    this.pre[p] = l; this.pre[p + 1] = r;
    if (++this.pi >= this.preN) this.pi = 0;
    const x = (il + ir) * 0.015;     // Freeverb's fixed input gain
    for (let c = 0; c < 2; c++) {
      let y = 0;
      const cb = this.combs[c];
      for (let i = 0; i < cb.length; i++) y += cb[i].run(x, this.room, this.damp);
      const ap = this.aps[c];
      for (let i = 0; i < ap.length; i++) y = ap[i].run(y);
      out[c] = y;
    }
  }
}

// ---------------------------------------------------------------- the chain
export class AudioFx {
  private s: AudioFxSettings = { ...DEFAULT_AUDIO_FX, eq: [...DEFAULT_AUDIO_FX.eq] };
  private rate = 0;
  private eq: Biquad[] = EQ_BANDS.map(() => new Biquad());
  private eqOn = false;
  private reverb: Reverb | null = null;
  private echoBuf: Float32Array | null = null; private echoN = 0; private ei = 0;
  private wet = [0, 0];
  active = false;

  set(s: AudioFxSettings): void {
    const old = this.s;
    this.s = { ...s, eq: [...s.eq] };
    this.active = audioFxActive(this.s);
    if (this.rate) this.build(old);
  }

  /** drops the tails (after warp, a pause, a reset) */
  clear(): void {
    for (const b of this.eq) b.clear();
    if (this.reverb) this.build(null, true);
    this.echoBuf?.fill(0);
  }

  private build(old: AudioFxSettings | null, force = false): void {
    const s = this.s, rate = this.rate;
    if (force) this.echoBuf = null;   // a new rate: a new length
    this.eqOn = s.eq.some((g) => g !== 0);
    EQ_BANDS.forEach((f, i) => this.eq[i].set(i === 0 ? 'low' : i === EQ_BANDS.length - 1 ? 'high' : 'peak', f, s.eq[i], rate));
    if (s.reverb === 'off') this.reverb = null;
    else if (force || !this.reverb || !old || old.reverb !== s.reverb) this.reverb = new Reverb(s.reverb, rate);
    if (!s.echo) { this.echoBuf = null; return; }
    const n = Math.max(1, Math.round(s.echoMs / 1000 * rate));
    if (!this.echoBuf || this.echoN !== n) {
      // room for the longest delay, so moving the slider keeps the echoes going
      if (!this.echoBuf) this.echoBuf = new Float32Array(Math.ceil(rate * 1.01) * 2);
      this.echoN = n; if (this.ei >= n) this.ei = 0;
    }
  }

  /** the frame's samples with the effects, in new arrays; the input itself when nothing is on.
   *  left and right may be the same array (one SID) */
  process(left: Float32Array, right: Float32Array, rate: number): { left: Float32Array; right: Float32Array } {
    if (!this.active || !left.length) return { left, right };
    if (rate !== this.rate) { this.rate = rate; this.build(null, true); }
    const s = this.s, n = left.length, ol = new Float32Array(n), or = new Float32Array(n);
    const w = s.width / 100;
    const eq = this.eqOn ? this.eq : null;
    const rv = s.reverb !== 'off' ? this.reverb : null, rvMix = s.reverbMix / 100;
    const eb = s.echo ? this.echoBuf : null, eN = this.echoN, fb = s.echoFeedback / 100, emix = s.echoMix / 100;
    const wet = this.wet;
    for (let i = 0; i < n; i++) {
      let l = left[i], r = right[i];
      if (w < 1) { const m = (l + r) * 0.5, d = (l - r) * 0.5 * w; l = m + d; r = m - d; }
      if (eq) for (let b = 0; b < eq.length; b++) { l = eq[b].run(0, l); r = eq[b].run(1, r); }
      if (eb) {
        // ping-pong: each repeat crosses to the other side, so the echo spreads
        const p = this.ei * 2, el = eb[p], er = eb[p + 1];
        eb[p] = r + er * fb; eb[p + 1] = l + el * fb;
        if (++this.ei >= eN) this.ei = 0;
        l += el * emix; r += er * emix;
      }
      if (rv) {
        rv.run(l, r, wet);
        // the dry level falls a little as the wet rises, so the mix stays about as loud
        const dry = 1 - rvMix * 0.35;
        l = l * dry + wet[0] * rvMix * 3; r = r * dry + wet[1] * rvMix * 3;
      }
      // a soft knee above 0.8 instead of hard clipping when the EQ or the effects add up
      ol[i] = soft(l); or[i] = soft(r);
    }
    return { left: ol, right: or };
  }
}

function soft(x: number): number {
  const a = Math.abs(x);
  if (a <= 0.8) return x;
  const y = 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2);
  return x < 0 ? -y : y;
}
