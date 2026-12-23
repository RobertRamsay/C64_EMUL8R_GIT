// Drawing in the debugger's Graphics panel (src/core/pixedit.ts): every pixel of every view against a
// decoder written separately, then undo / redo / revert.   node build.mjs --tests && node dist/tests/pixedittest.js
import { type EditsSnapshot, PixelEdits, type PixelView, locatePixel, spotValue, viewSize, withSpot } from '../src/core/pixedit';
import { C64 } from '../src/core/c64';
import { deserializeState, serializeState } from '../src/core/snapshot';

let fails = 0, n = 0;
const ok = (c: boolean, what: string) => { n++; if (!c) { fails++; console.log('FAIL', what); } };
let seed = 7;
const rnd = (m: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % m; };
const fresh = () => { const r = new Uint8Array(0x10000); for (let i = 0; i < r.length; i++) r[i] = rnd(256); return r; };
const colour = Uint8Array.from({ length: 1000 }, () => rnd(16));

/** the pixel's bits, the way the VIC gets them */
function decode(v: PixelView, ram: Uint8Array, x: number, y: number): number {
  const cols = v.kind === 'charset' ? 32 : 40, i = Math.floor(y / 8) * cols + Math.floor(x / 8);
  let byte: number, multi = v.mc;
  if (v.kind === 'bitmap') byte = ram[(v.bitmap + i * 8 + (y % 8)) & 0xffff];
  else {
    let ch = i;
    if (v.kind === 'screen') { ch = ram[(v.screen + i) & 0xffff]; if (v.ecm) ch %= 64; multi = v.mc && colour[i] >= 8; }
    byte = ram[(v.charset + ch * 8 + (y % 8)) & 0xffff];
  }
  const b = byte.toString(2).padStart(8, '0'), p = x % 8;
  return multi ? parseInt(b.slice(p - (p % 2), p - (p % 2) + 2), 2) : +b[p];
}

const base = { charset: 0x3000, screen: 0x0400, bitmap: 0x6000 };
for (const kind of ['charset', 'screen', 'bitmap'] as const) for (const mc of [false, true]) for (const ecm of [false, true]) {
  const v: PixelView = { kind, ...base, mc, ecm }, ram = fresh(), [w, h] = viewSize(v);
  const read = (a: number) => ram[a];
  if (ecm && (mc || kind === 'bitmap')) { ok(locatePixel(v, 3, 3, read, colour) === null, `${kind} invalid mode`); continue; }
  let bad = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = locatePixel(v, x, y, read, colour)!; if (spotValue(s, ram[s.addr]) !== decode(v, ram, x, y)) bad++; }
  ok(bad === 0, `${kind} mc=${mc} ecm=${ecm}: ${bad} pixels wrong`);
  // painting sets that pixel and no other bit
  for (let i = 0; i < 400; i++) {
    const x = rnd(w), y = rnd(h), s = locatePixel(v, x, y, read, colour)!, slot = rnd(s.bits === 2 ? 4 : 2), was = ram[s.addr];
    ram[s.addr] = withSpot(s, was, slot);
    if (decode(v, ram, x, y) !== slot || ((ram[s.addr] ^ was) & ~((s.bits === 2 ? 3 : 1) << s.shift))) bad++;
  }
  ok(bad === 0, `${kind} mc=${mc} ecm=${ecm}: painting`);
  ok(!locatePixel(v, -1, 0, read, colour) && !locatePixel(v, w, 0, read, colour) && !locatePixel(v, 0, h, read, colour), `${kind} edges`);
}

const same = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => x === b[i]);
{ // random strokes: undo walks back through every state, redo forward, revert to the start
  const ram = fresh(), orig = ram.slice(), e = new PixelEdits(), states = [ram.slice()];
  for (let s = 0; s < 60; s++) { e.begin(); for (let i = 0; i < 12; i++) e.set(ram, 0x3000 + rnd(64), rnd(256)); e.end(); if (!same(ram, states[states.length - 1])) states.push(ram.slice()); }
  let good = true;
  for (let i = states.length - 2; i >= 0; i--) { e.undo(ram); good &&= same(ram, states[i]); }
  ok(good && !e.canUndo && e.changed === 0, 'undo to the start');
  for (let i = 1; i < states.length; i++) { e.redo(ram); good &&= same(ram, states[i]); }
  ok(good && !e.canRedo, 'redo to the end');
  e.undo(ram); e.undo(ram); e.revert(ram);
  ok(same(ram, orig) && e.changed === 0 && !e.canUndo && !e.canRedo, 'revert');
}
{ // the program rewrites a drawn byte: it is left alone
  const ram = new Uint8Array(0x10000), e = new PixelEdits();
  e.begin(); e.set(ram, 10, 1); e.set(ram, 11, 1); e.end();
  ram[10] = 99;
  const r = e.revert(ram);
  ok(ram[10] === 99 && ram[11] === 0 && r.done === 1 && r.skipped === 1, 'revert leaves the program’s own bytes');
  e.begin(); e.set(ram, 10, 5); e.end(); ram[10] = 42;
  ok(e.undo(ram)!.skipped === 1 && ram[10] === 42, 'undo leaves the program’s own bytes');
  e.forget(); e.begin(); e.set(ram, 20, 5); ram[20] = 7; e.set(ram, 20, 6); e.end();
  e.undo(ram); ok(ram[20] === 7, 'rewritten in the middle of a stroke');
  e.forget(); e.begin(); e.set(ram, 30, 5); e.set(ram, 30, 0); e.end(); ok(!e.canUndo && e.changed === 0, 'a stroke that changes nothing is no step');
}
{ // rewind to any moment, in the middle of a stroke too: undo, redo and revert are exact
  let undone = true, reverted = true, redone = true;
  for (let t = 0; t < 600; t++) {
    const ram = fresh(), orig = ram.slice(), e = new PixelEdits(), states: { ram: Uint8Array; e: EditsSnapshot }[] = [];
    const save = () => states.push({ ram: ram.slice(), e: e.snapshot() });
    save();
    for (let s = 0; s < 6; s++) {
      if (rnd(4) === 0 && e.canUndo) { e.undo(ram); save(); continue; }
      const pen = rnd(4); e.begin();
      for (let i = 0; i < 12; i++) { const a = 0x3000 + rnd(6), sh = rnd(4) * 2; e.set(ram, a, (ram[a] & ~(3 << sh)) | (pen << sh)); save(); }
      e.end(); save();
    }
    for (let r = 0; r < 3; r++) {
      const s = states[rnd(states.length)];
      ram.set(s.ram); e.restore(s.e);
      if (rnd(2)) { e.begin(); e.set(ram, 0x3000 + rnd(6), rnd(256)); e.end(); }
      const now = ram.slice(); let n = 0;
      while (e.canUndo) { e.undo(ram); n++; }
      undone &&= same(ram, orig) && e.changed === 0;
      while (n--) e.redo(ram);
      redone &&= same(ram, now);
    }
    e.revert(ram); reverted &&= same(ram, orig);
  }
  ok(undone, 'undo after a rewind'); ok(redone, 'redo after a rewind'); ok(reverted, 'revert after a rewind');
}
{ // more strokes than undo steps: revert still reaches the program's own bytes
  const ram = new Uint8Array(0x10000), e = new PixelEdits();
  for (let i = 0; i < 600; i++) { e.begin(); e.set(ram, 100 + i, 9); e.end(); }
  e.restore(e.snapshot()); ok(e.changed === 600, '600 strokes'); e.revert(ram); ok(ram.every((v) => v === 0), 'all put back');
}
{ // a file loaded over drawn bytes, some of them with the very value that was drawn
  const ram = new Uint8Array(0x10000), e = new PixelEdits();
  e.begin(); e.set(ram, 0x3000, 0xff); e.set(ram, 0x5000, 0xff); e.end();
  const was = ram.slice(), s = e.snapshot();
  e.drop(0x2fff, 0x100); const r = e.undo(ram)!;
  ok(ram[0x3000] === 0xff && ram[0x5000] === 0 && r.done === 1 && r.skipped === 0, 'a loaded file is left alone');
  e.redo(ram); e.drop(0xfff0, 0x6000); ok(!e.canUndo && e.changed === 0, 'a load that wraps round');
  ram.set(was); e.restore(s); e.undo(ram); ok(ram.every((v) => v === 0), 'rewound to before the load');
}
{ // the machine tells of every way its memory is replaced
  const c = new C64(), log: string[] = [];
  c.memoryWatcher = { onReset: () => log.push('reset'), onStateSaved: () => log.push('saved'), onStateLoaded: () => log.push('loaded'), onRamLoaded: (a, n) => log.push(a + '+' + n) };
  const s = c.saveState(); c.loadState(s); c.loadState(deserializeState(serializeState(s))); c.reset(); c.hardReset();
  c.injectPrg(Uint8Array.of(0, 0x30, 1, 2, 3), false);
  ok(log.join() === 'saved,loaded,loaded,reset,reset,' + 0x3000 + '+3', 'memory watcher: ' + log);
}
console.log(fails ? `${fails} of ${n} FAILED` : `pixel drawing: all ${n} checks passed`);
process.exit(fails ? 1 : 0);
