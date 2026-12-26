// The sound effects after the SID (src/core/audiofx.ts): off is the input itself, stereo width, each EQ band's
// gain at its frequency, echo at its delay and crossing sides, reverb's tail dying away, no NaN / clipping.
import { AudioFx, DEFAULT_AUDIO_FX, EQ_BANDS, readAudioFx, type AudioFxSettings } from '../src/core/audiofx';

const RATE = 48000;
let fails = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails++; };
const fxWith = (o: Partial<AudioFxSettings>) => { const f = new AudioFx(); f.set({ ...DEFAULT_AUDIO_FX, eq: [...DEFAULT_AUDIO_FX.eq], ...o }); return f; };
/** run through in 960-sample pieces as the app does; the result interleaved, for the checks */
const run = (f: AudioFx, l: (i: number) => number, r: (i: number) => number, n: number) => {
  const out = new Float32Array(n * 2);
  for (let s = 0; s < n; s += 960) {
    const k = Math.min(960, n - s), a = new Float32Array(k), b = new Float32Array(k);
    for (let i = 0; i < k; i++) { a[i] = l(s + i); b[i] = r(s + i); }
    const o = f.process(a, b, RATE);
    for (let i = 0; i < k; i++) { out[(s + i) * 2] = o.left[i]; out[(s + i) * 2 + 1] = o.right[i]; }
  }
  return out;
};
const rms = (o: Float32Array, c: number, from: number, to: number) => { let t = 0; for (let i = from; i < to; i++) t += o[i * 2 + c] ** 2; return Math.sqrt(t / (to - from)); };

// off: the same array back
{ const f = fxWith({}); const a = new Float32Array([0.1, 0.2]), o = f.process(a, a, RATE); check(o.left === a && o.right === a && !f.active, 'everything off: the input untouched'); }
// width
{
  const o = run(fxWith({ width: 0 }), () => 0.5, () => 0, 4800);
  check(Math.abs(o[200] - 0.25) < 1e-6 && Math.abs(o[201] - 0.25) < 1e-6, 'width 0%: mono');
  const h = run(fxWith({ width: 50 }), () => 0.5, () => 0, 4800);
  check(Math.abs(h[200] - 0.375) < 1e-6 && Math.abs(h[201] - 0.125) < 1e-6, 'width 50%: halfway');
}
// EQ: +12 dB at each band's frequency (shelves well past their corner) is about 4x
EQ_BANDS.forEach((f, b) => {
  const eq = [0, 0, 0, 0, 0]; eq[b] = 12;
  const tf = b === 0 ? 30 : b === 4 ? 18000 : f;
  const sine = (i: number) => 0.05 * Math.sin(2 * Math.PI * tf * i / RATE);
  const o = run(fxWith({ eq }), sine, sine, RATE / 2);
  const g = 20 * Math.log10(rms(o, 0, RATE / 4, RATE / 2) / (0.05 / Math.SQRT2));
  check(Math.abs(g - 12) < 1.5, `EQ ${f} Hz +12 dB: ${g.toFixed(2)} dB at ${tf} Hz`);
  const far = b < 2 ? 8000 : 100;
  const s2 = (i: number) => 0.05 * Math.sin(2 * Math.PI * far * i / RATE);
  const o2 = run(fxWith({ eq }), s2, s2, RATE / 2);
  const g2 = 20 * Math.log10(rms(o2, 0, RATE / 4, RATE / 2) / (0.05 / Math.SQRT2));
  check(Math.abs(g2) < 3, `  and ${g2.toFixed(2)} dB at ${far} Hz`);
});
// echo: an impulse on the left comes back after the delay on the right, then left
{
  const o = run(fxWith({ echo: true, echoMs: 100, echoFeedback: 50, echoMix: 100 }), (i) => i === 0 ? 0.5 : 0, () => 0, 48000);
  const d = 4800;
  check(Math.abs(o[d * 2 + 1] - 0.5) < 1e-6 && Math.abs(o[d * 2]) < 1e-6, `echo: the first repeat at 100 ms on the other side (${o[d * 2 + 1]})`);
  check(Math.abs(o[2 * d * 2] - 0.25) < 1e-6, `echo: the second back on the left at half (${o[2 * d * 2]})`);
}
// reverb: a burst leaves a tail that dies away; nothing NaN, nothing past 1
for (const kind of ['room', 'hall', 'plate'] as const) {
  const n = RATE * 4;
  const o = run(fxWith({ reverb: kind, reverbMix: 60 }), (i) => i < 2400 ? 0.8 * Math.sin(i * 0.05) : 0, (i) => i < 2400 ? 0.8 * Math.sin(i * 0.07) : 0, n);
  const t1 = rms(o, 0, 4800, 9600), t2 = rms(o, 0, RATE * 3, RATE * 4);
  let bad = false; for (const x of o) if (!Number.isFinite(x) || Math.abs(x) > 1) bad = true;
  check(t1 > 0.01 && t2 < t1 * 0.05 && !bad, `reverb ${kind}: tail ${t1.toFixed(4)} after the burst, ${t2.toExponential(1)} 3 s later, all finite and within 1`);
}
// everything on, loud: soft-limited, finite
{
  const sq = (i: number) => (Math.floor(i / 60) % 2 ? 0.9 : -0.9);
  const o = run(fxWith({ width: 60, eq: [12, 12, 12, 12, 12], echo: true, echoFeedback: 90, echoMix: 100, reverb: 'hall', reverbMix: 100 }), sq, sq, RATE * 3);
  let peak = 0, bad = false; for (const x of o) { if (!Number.isFinite(x)) bad = true; peak = Math.max(peak, Math.abs(x)); }
  check(!bad && peak <= 1, `everything at full on a loud square: peak ${peak.toFixed(3)}, finite`);
}
// one SID: left and right are the same array, which must come back unchanged (a recording may use it too)
{
  const a = new Float32Array(960).fill(0.25), o = fxWith({ eq: [6, 0, 0, 0, 6], reverb: 'room' }).process(a, a, RATE);
  check(a.every((x) => x === 0.25) && o.left !== a && o.right !== o.left, 'one SID: the input is left alone, two new arrays come out');
}
// settings from a file: out of range, missing or nonsense values
{
  const s = readAudioFx({ width: 900, eq: [99, 'x'], reverb: 'cave', echoMs: NaN });
  check(s.width === 100 && s.eq.join() === '12,0,0,0,0' && s.reverb === 'off' && s.echoMs === 250, 'bad settings are put in range');
}
// cost: a second of 48 kHz stereo with everything on
{
  const f = fxWith({ width: 70, eq: [3, 1, 0, 2, 3], echo: true, reverb: 'hall', reverbMix: 30 });
  const t = performance.now(); run(f, (i) => Math.sin(i * 0.01) * 0.3, (i) => Math.sin(i * 0.013) * 0.3, RATE * 10);
  const ms = (performance.now() - t) / 10;
  console.log(`cost: ${ms.toFixed(2)} ms of work per second of sound with everything on (${(ms / 10).toFixed(2)}% of one core)`);
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
