// Random programs with structures, lists, sort, swap, either, keep and byref, run on the emulated C64
// and worked out in JavaScript: both must come to the same numbers.
// node dist/tests/ubasic-random.js [seed] [seconds]

import { existsSync, readFileSync } from 'node:fs';
import { C64 } from '../src/core/c64';
import { attachMedia } from '../src/core/loaders';
import { compile } from '../src/core/ubasic/codegen';

const dir = [process.env.C64_ROMS, 'C:/Program Files (x86)/C64 Dev Machine/vice', 'C:/Program Files/VICE'].find((d) => d && existsSync(`${d}/C64/kernal`));
if (!dir) throw new Error('No ROMs found; set C64_ROMS to a VICE directory');
const rom = (n: string) => new Uint8Array(readFileSync(`${dir}/C64/${n}`));
const roms = { basic: rom('basic'), kernal: rom('kernal'), chargen: rom('chargen') };
let seed = +(process.argv[2] ?? 1);
const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const w16 = (v: number) => (v << 16) >> 16;
const L = 6, SIZE = 14, until = Date.now() + +(process.argv[3] ?? 40) * 1000;
type Ex = [string, () => number];
let tried = 0, wrong = 0;
while (Date.now() < until && wrong < 3) {
  tried++;
  const list = () => Array<number>(L).fill(0);
  const a = list(), x = list(), y = list(), t = Array.from({ length: L }, (_, i) => String.fromCharCode(65 + i));
  const v = { p: 0, q: 0, bx: 0 };
  let kept = 3;
  const place = (): [string, () => number, (n: number) => void] => {
    const i = rnd(L);
    switch (rnd(6)) {
      case 0: return [`a(${i})`, () => a[i], (n) => { a[i] = n; }];
      case 1: return [`f(${i}).x`, () => x[i], (n) => { x[i] = n; }];
      case 2: return ['f((p and 3) + 1).y', () => y[(v.p & 3) + 1], (n) => { y[(v.p & 3) + 1] = n; }];
      case 3: return ['p', () => v.p, (n) => { v.p = n; }];
      case 4: return ['b.x', () => v.bx, (n) => { v.bx = n; }];
      default: return ['q', () => v.q, (n) => { v.q = n; }];
    }
  };
  const expr = (deep: number): Ex => {
    const kind = rnd(deep ? 12 : 2);
    if (kind === 0) { const c = rnd(3) ? rnd(400) - 200 : rnd(65536) - 32768; return [c < 0 ? `(${c})` : `${c}`, () => c]; }
    if (kind === 1) { const p = place(); return [p[0], p[1]]; }
    const l = expr(deep - 1), r = expr(deep - 1);
    const two = (op: string, f: (m: number, n: number) => number): Ex => [`(${l[0]} ${op} ${r[0]})`, () => { const m = l[1](), n = r[1](); return w16(f(m, n)); }];
    switch (kind) {
      case 2: return two('+', (m, n) => m + n);
      case 3: return two('-', (m, n) => m - n);
      case 4: return two('*', Math.imul);
      case 5: return two('xor', (m, n) => m ^ n);
      case 6: return two('and', (m, n) => m & n);
      case 7: return [`max(${l[0]}, ${r[0]})`, () => { const m = l[1](), n = r[1](); return Math.max(m, n); }];
      case 8: return [`cnt(${l[0]})`, () => { const m = l[1](); kept = w16(kept + 1); return w16(m + kept); }];
      default: {
        const e = expr(deep - 1), op = ['<', '>', '=', '<=', '>=', '<>'][rnd(6)];
        const is: Record<string, (m: number, n: number) => boolean> = { '<': (m, n) => m < n, '>': (m, n) => m > n, '=': (m, n) => m === n, '<=': (m, n) => m <= n, '>=': (m, n) => m >= n, '<>': (m, n) => m !== n };
        return [`either(${l[0]} ${op} ${r[0]}, ${e[0]}, ${r[0]})`, () => { const m = l[1](), n = r[1](); return is[op](m, n) ? e[1]() : r[1](); }];
      }
    }
  };
  const lines: string[] = [], steps: (() => void)[] = [];
  const add = (line: string, step: () => void) => { lines.push(line); steps.push(step); };
  for (let k = 0; k < SIZE; k++) {
    const i = rnd(L), j = rnd(L), lo = Math.min(i, j), hi = Math.max(i, j), down = rnd(2) === 1;
    switch (rnd(10)) {
      // (a place that depends on p, given a value that... reads p only: the order doesn't matter)
      case 0: case 1: case 2: case 3: { const p = place(), e = expr(3); add(`${p[0]} = ${e[0]}`, () => p[2](e[1]())); break; }
      case 4: add(`f(${i}) = f(${j})`, () => { x[i] = x[j]; y[i] = y[j]; t[i] = t[j]; }); break;
      case 5: add(`swap f(${i}), f((q and 3) + 1)`, () => { const z = (v.q & 3) + 1; [x[i], x[z]] = [x[z], x[i]]; [y[i], y[z]] = [y[z], y[i]]; [t[i], t[z]] = [t[z], t[i]]; }); break;
      case 6: add(`sort a from ${lo} to ${hi}${down ? ' down' : ''}`, () => a.splice(lo, hi - lo + 1, ...a.slice(lo, hi + 1).sort((m, n) => (down ? n - m : m - n)))); break;
      case 7: add(`addto f(${i}).x, a(${j})`, () => { x[i] = w16(x[i] + a[j]); }); break;
      case 8: add(`swap a(${i}), f(${j}).y`, () => { [a[i], y[j]] = [y[j], a[i]]; }); break;
      // by the text, which is different everywhere unless copied: then ties, so sort by all of it
      case 9: add(`sort f by x${down ? ' down' : ''}\nsame`, () => {
        const o = x.map((_, n) => n).sort((m, n) => (down ? x[n] - x[m] : x[m] - x[n]));
        const nx = o.map((n) => x[n]);
        x.splice(0, L, ...nx);
        // equal ones may come in any order: both sides leave y and the texts plain
        y.fill(0); t.fill('A');
      }); break;
    }
  }
  const src = `type s\nx, y\nt$\nend type\ndim a(${L - 1}), f(${L - 1}) as s, b as s\n${t.map((c, i) => `f(${i}).t$ = "${c}"`).join('\n')}\n${lines.join('\n')}
for i = 0 to ${L - 1}\npokew 49152 + i * 2, a(i)\npokew 49172 + i * 2, f(i).x\npokew 49192 + i * 2, f(i).y\npoke 49212 + i, asc(f(i).t$)\nnext
pokew 49230, p\npokew 49232, q\npokew 49234, b.x\npoke 49240, 7\nforever\nend forever
procedure same\nfor i = 0 to ${L - 1}\nf(i).y = 0\nf(i).t$ = "A"\nnext\nend procedure\nprocedure addto(byref v, n)\nv = v + n\nend procedure\nfunction cnt(n)\nkeep c = 3\nincrease c\nreturn n + c\nend function`;
  let prg: Uint8Array;
  try { prg = compile(src).prg; } catch (e) { wrong++; console.log(`FAIL  does not compile: ${e} ${src.split('\n')[(e as { line: number }).line - 1]}`); continue; }
  steps.forEach((f) => f());
  const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
  attachMedia(c, 't.prg', prg, true);
  for (let i = 0; i < 900 && !(i > 150 && c.ram[49240] === 7); i++) c.runFrame();
  const word = (at: number) => w16(c.ram[at] | (c.ram[at + 1] << 8));
  const got = JSON.stringify([a.map((_, k) => word(49152 + k * 2)), x.map((_, k) => word(49172 + k * 2)), y.map((_, k) => word(49192 + k * 2)), t.map((_, k) => String.fromCharCode(c.ram[49212 + k])).join(''), word(49230), word(49232), word(49234)]);
  const want = JSON.stringify([a, x, y, t.join(''), v.p, v.q, v.bx]);
  if (got !== want) { wrong++; console.log(`FAIL  different:\n  C64 ${got}\n  JS  ${want}\n${lines.join('\n')}`); }
}
console.log(`${tried} random programs, ${wrong} wrong`);
process.exit(wrong ? 1 : 0);
