// Breaks the example programs at random, thousands of times, and compiles what's left: the compiler
// must answer with a program or with a mistake in it (UBError) at a line that exists, never fall over.
// node dist/tests/ubasic-fuzz.js [seed] [seconds]; with "canary" as the third word it must find faults.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { neededFiles } from '../src/core/ubasic/asmfile';
import { UBError } from '../src/core/ubasic/parser';
import { compileProject, readProject, type Project } from '../src/core/ubasic/project';
import { compileReport } from '../src/core/ubasic/report';

let seed = +(process.argv[2] ?? 1);
const seconds = +(process.argv[3] ?? 40), canary = process.argv[4] === 'canary';
/** mulberry32 (a plain multiply loses bits in JavaScript and soon goes round in a small circle) */
const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
const dir = 'examples/emul8r-basic/';
/** the newer commands close together */
const NEW = `option explicit
type e
x, y
n$
end type
dim f(4) as e, b as e, i, t$ = "A", l(5), m$(3)
procedure p(byref a, v = either(1, 2, 3), w$ = hex$(9))
keep k = 4, c as e
dim z = k
shared i
increase k by v
c.x = c.x + 1
a = z
f(1).x = v
end procedure
function g$(n)
return either(n > 1, "Q", bin$(n, 4))
end function
for i = 0 to 4
f(i).x = 5 - i
f(i).n$ = g$(i)
next
sort f by x down
sort l from 1 to 3
sort m$
f(0) = f(1)
swap b, f(2)
p b.y, 3
asm
inc b.x
lda f.y
end asm
mode M_BITMAP
triangle 1, 2 to 3, 4 to 5, 6
filled triangle b.x, 2 to 3, 4 to 5, 6
on raster 100 call q
procedure q
b = f(2)
end procedure`;
const progs: Project[] = readdirSync(dir).filter((f) => /\.ubp?$/.test(f)).map((f) => {
  const t = readFileSync(dir + f, 'utf8').replace(/\r/g, '');
  return f.endsWith('p') ? readProject(t) : { name: f, start: 0, scripts: [{ name: 'main', text: t }] };
});
for (let i = 0; i < 12; i++) progs.push({ name: 'new', start: 0, scripts: [{ name: 'main', text: NEW.replace('b = f(2)\nend', 'b.x = f(2).x\nend') }] });
const files = new Map<string, Uint8Array>();
for (const p of progs) for (let n = -1; n !== files.size;) {
  n = files.size;
  for (const { path } of neededFiles(p.scripts.map((s) => s.text).join('\n'), files)) if (!files.has(path) && existsSync(dir + path)) files.set(path, new Uint8Array(readFileSync(dir + path)));
}
const BITS = [...'( ) , . : = <> + - " $ \' 0 1 -1 40000 dim as type end keep sort either by from to down up shared if then else for next x y e f b i f(1) f(1).x b.x b.n$ t$ hex$( triangle filled option explicit swap byref procedure p return asm m$ 1.5 // ; print'.split(' '), 'end type', 'end procedure', 'end asm', '\n'];
const found = new Map<string, string>();
let tried = 0, good = 0;
const until = Date.now() + seconds * 1000;
while (Date.now() < until) {
  const p = JSON.parse(JSON.stringify(progs[rnd(progs.length)])) as Project, s = p.scripts[rnd(p.scripts.length)];
  for (let k = 1 + rnd(3); k > 0; k--) {
    if (!rnd(5)) { const l = s.text.split('\n'), a = rnd(l.length); if (rnd(2)) l.splice(a, 1); else l.splice(rnd(l.length), 0, l[a]); s.text = l.join('\n'); continue; }
    const t = s.text.split(/([a-z_][a-z0-9_$]*|\d+|\s+|[^\sa-z0-9_])/i).filter(Boolean), at = rnd(t.length), bit = BITS[rnd(BITS.length)], how = rnd(4);
    if (how === 0) t.splice(at, 1); else if (how === 1) t.splice(at, 0, ` ${bit} `); else if (how === 2) t[at] = bit; else { const o = rnd(t.length); [t[at], t[o]] = [t[o], t[at]]; }
    s.text = t.join('');
  }
  const lines = (i = 0) => p.scripts[i].text.split('\n').length + 1;
  const note = (what: string, line = 0) => { if (!found.has(what)) found.set(what, line ? s.text.split('\n').slice(Math.max(0, line - 2), line + 1).join(' | ') : ''); };
  tried++;
  try {
    if (canary && !rnd(500)) (undefined as unknown as string).trim();
    const r = compileProject(p, { files, report: true });
    good++;
    compileReport(r, { name: 'x', date: new Date(), version: '1', errors: [], warnings: [] });
    for (const w of r.warnings) if (w.line < 1 || w.line > lines(w.script)) note(`warning at line ${w.line}: ${w.message.slice(0, 70)}`);
  } catch (e) {
    if (!(e instanceof UBError)) note(`fell over: ${String(e).slice(0, 110).replace(/\d+/g, '#')} ${(e as Error).stack?.split('\n')[1]?.trim().slice(0, 70)}`);
    else if (e.line < 1 || e.line > lines(e.script)) note(`mistake at line ${e.line}: ${e.message.slice(0, 90)}`);
    else if (/undefined|NaN|\[object|ub_|\$either|#t_/.test(e.message)) note(`odd words: ${e.message.slice(0, 110)}`, e.line);
  }
}
for (const [k, v] of found) console.log(`FAIL  ${k}${v ? `\n      ${v.slice(0, 260)}` : ''}`);
console.log(`${tried} broken programs, ${good} still compiled, ${found.size} kind(s) of fault`);
process.exit(found.size ? 1 : 0);
