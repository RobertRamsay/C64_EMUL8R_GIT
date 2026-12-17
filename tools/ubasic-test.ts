// Ultimate BASIC tests: compile programs, run them on the emulator core and
// check the screen, registers and memory. Usage: npm test (runs after headless).

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { C64 } from '../src/core/c64';
import { attachMedia } from '../src/core/loaders';
import { compile } from '../src/core/ubasic/codegen';
import { UBError } from '../src/core/ubasic/parser';

const candidates = [process.env.C64_ROMS, 'C:/Program Files (x86)/C64 Dev Machine/vice', 'C:/Program Files/GTK3VICE/', 'C:/Program Files/VICE'].filter(Boolean) as string[];
const romDir = candidates.find((d) => existsSync(join(d, 'C64', 'kernal')));
if (!romDir) throw new Error('No ROMs found; set C64_ROMS to a VICE directory');
const roms = {
  basic: readFileSync(join(romDir, 'C64', 'basic')),
  kernal: readFileSync(join(romDir, 'C64', 'kernal')),
  chargen: readFileSync(join(romDir, 'C64', 'chargen')),
};

function screen(c: C64): string {
  const lines: string[] = [];
  for (let r = 0; r < 25; r++) {
    let s = '';
    for (let col = 0; col < 40; col++) {
      const sc = c.ram[0x400 + r * 40 + col] & 0x7f;
      s += sc < 0x20 ? String.fromCharCode(sc + 0x40) : sc < 0x40 ? String.fromCharCode(sc) : '#';
    }
    lines.push(s.trimEnd());
  }
  return lines.join('\n');
}

/** Compile and run for `frames` frames (after the autostart). */
function run(src: string, frames = 60, keys?: string): C64 {
  const r = compile(src);
  const c = new C64();
  c.loadRoms(roms);
  c.hardReset();
  c.updateTraps();
  attachMedia(c, 'test.prg', r.prg, true);
  for (let i = 0; i < 150 + frames; i++) {
    if (keys && i === 150 + (frames >> 1)) c.typeText(keys);
    const stop = c.runFrame();
    if (stop) throw new Error('stopped: ' + JSON.stringify(stop));
  }
  return c;
}

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n' + detail}`);
  if (!ok) failures++;
}
function screenHas(name: string, src: string, want: string[], frames = 60, keys?: string): C64 | null {
  let c: C64;
  try { c = run(src, frames, keys); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); return null; }
  const s = screen(c);
  const missing = want.filter((w) => !s.includes(w));
  check(name, missing.length === 0, `missing ${JSON.stringify(missing)}\n${s}`);
  return c;
}
function compileError(name: string, src: string, want: RegExp, line?: number): void {
  try { compile(src); check(name, false, 'compiled without an error'); }
  catch (e) {
    const ok = e instanceof UBError && want.test(e.message) && (line === undefined || e.line === line);
    check(name, ok, e instanceof UBError ? `line ${e.line}: ${e.message}` : String(e));
  }
}

// ---------------------------------------------------------------- basics
{
  const c = screenHas('print, border, background with C_ colours', `
    border C_WHITE
    background = 0
    background(1) = C_LIGHT_BLUE
    ink C_YELLOW
    cls
    print "HELLO WORLD"
    print "ANSWER "; 6 * 7
  `, ['HELLO WORLD', 'ANSWER 42']);
  if (c) check('registers set', (c.vic.regs[0x20] & 15) === 1 && (c.vic.regs[0x21] & 15) === 0 && (c.vic.regs[0x22] & 15) === 14 && c.ram[0x286] === 7,
    `d020=${c.vic.regs[0x20] & 15} d021=${c.vic.regs[0x21] & 15} d022=${c.vic.regs[0x22] & 15} ink=${c.ram[0x286]}`);
}

screenHas('maths: + - * / mod, negative numbers, precedence', `
  cls
  print 2 + 3 * 4; ","; (2 + 3) * 4; ","; 100 / 7; ","; 100 mod 7; ","; -17 / 5; ","; -17 mod 5
  print 30000 + 2767; ","; -32768; ","; 1000 * -3; ","; abs(-9); ","; sgn(-9); ","; sgn(0); ","; sgn(5)
  print min(4, -2); ","; max(4, -2); ","; hi($1234); ","; lo($1234); ","; 1 << 4; ","; -64 >> 2; ","; $ff and 15; ","; 8 or 1; ","; 5 xor 1
`, ['14,20,14,2,-3,-2', '32767,-32768,-3000,9,-1,0,1', '-2,4,18,52,16,-16,15,9,4']);

screenHas('variables, comparisons and not', `
  cls
  a = 5 : b = -3
  c = a * b - 2
  print c; ","; a > b; ","; a < b; ","; a = 5; ","; a <> 5; ","; b <= -3; ","; b >= 0; ","; not 0
  big = 20000 : neg = -20000
  print big > neg; ","; neg < big; ","; big * 2
`, ['-17,-1,0,-1,0,-1,0,-1', '-1,-1,-25536']);

screenHas('if / else if / else, one-line if', `
  cls
  for i = 1 to 4
    if i = 1 then
      print "ONE"
    else if i = 2
      print "TWO"
    elseif i = 3 then
      print "THREE"
    else
      print "MANY"
    end if
  next i
  x = 7
  if x > 5 then print "BIG" else print "SMALL"
  if x < 5 then print "NO" : print "NO" else print "YES" : print "YES2"
`, ['ONE', 'TWO', 'THREE', 'MANY', 'BIG', 'YES', 'YES2']);

screenHas('loops: for/step, repeat n, repeat until, while, forever + exit, continue', `
  cls
  for i = 10 to 1 step -3 : print i; " "; : next
  print
  for i = 1 to 0 : print "NEVER" : next
  s = 3 : t = 0
  for i = 1 to 9 step s : t = t + i : next
  print "T"; t
  repeat 3 : print "R"; : end repeat
  print
  n = 0
  repeat 4 times
    n = n + 1
  end repeat
  repeat 2: print "Q";
  print
  k = 0
  repeat
    k = k + 2
  until k >= 7
  w = 1
  while w < 100
    w = w * 3
  end while
  f = 0
  forever
    f = f + 1
    if f mod 2 = 0 then continue
    if f > 6 then exit
  end forever
  print "N"; n; " K"; k; " W"; w; " F"; f
`, ['10 7 4 1', 'T12', 'RRR', 'QQ', 'N4 K8 W243 F7']);

screenHas('select case', `
  cls
  for i = 1 to 5
    select i
      case 1
        print "A";
      case 2, 3
        print "B";
      case else
        print "C";
    end select
  next
`, ['ABBCC']);

screenHas('functions, procedures, defaults, locals, shared, nested calls', `
  cls
  function distance(x1, y1, x2, y2)
    dx = abs(x2 - x1)
    dy = abs(y2 - y1)
    return max(dx, dy)
  end function
  function add(a, b)
    return a + b
  end function
  procedure show(v, times = 2)
    repeat times : print v; " "; : end repeat
    print
  end procedure
  procedure bump
    shared score
    score = score + 10
  end procedure
  dx = 99
  print distance(1, 2, 11, 5); " "; dx
  print add(1, add(2, add(3, 4)))
  show 7
  show(8, 3)
  call show(9, 1)
  score = 5 : bump : bump
  print "SCORE"; score
`, ['10 99', '10', '7 7', '8 8 8', '9', 'SCORE25']);

screenHas('arrays: one and two sizes', `
  cls
  dim a(10)
  dim map(3, 2)
  for i = 0 to 10 : a(i) = i * i : next
  for y = 0 to 2 : for x = 0 to 3 : map(x, y) = x * 10 + y : next : next
  print a(3); ","; a(10); ","; map(2, 1); ","; map(3, 2)
`, ['9,100,21,32']);

screenHas('goto, gosub, labels, print at, peek/poke', `
  cls
  gosub hello
  goto skip
  print "NOT HERE"
  label skip
  poke 49152, 77 : x = peek(49152)
  print at 10, 5, "AT"
  print at 0, 6; x
  end
  label hello
  print "HI FROM GOSUB"
  return
`, ['HI FROM GOSUB', '          AT', '77']);

{
  const c = run(`
    random seed 1234
    a = rnd(1000) : b = rnd(1000) : c = random(5, 6) : d = choose(11, 22, 33)
    random seed 1234
    a2 = rnd(1000) : b2 = rnd(1000)
    ok = 1
    for i = 1 to 200
      r = random(1, 6)
      if r < 1 or r > 6 then ok = 0
      q = choose(7, 8, 9)
      if q < 7 or q > 9 then ok = 0
    next
    hits = 0
    for i = 1 to 1000
      if chance(25) then hits = hits + 1
    next
    poke 49152, a = a2 and b = b2 : poke 49153, ok : poke 49154, hi(hits) : poke 49155, lo(hits)
    poke 49156, c >= 5 and c <= 6 : poke 49157, d = 11 or d = 22 or d = 33
    s = random seed : poke 49158, s <> 0
  `, 300);
  const hits = c.ram[0xc002] * 256 + c.ram[0xc003];
  check('random: seeds repeat, ranges hold, chance(25) ~ 25%', c.ram[0xc000] === 255 && c.ram[0xc001] === 1 && hits > 180 && hits < 320 && c.ram[0xc004] === 255 && c.ram[0xc005] === 255 && c.ram[0xc006] === 255,
    `same=${c.ram[0xc000]} ok=${c.ram[0xc001]} hits=${hits} c=${c.ram[0xc004]} d=${c.ram[0xc005]} seed=${c.ram[0xc006]}`);
}

{
  // wait frame: one count per real frame; wait frames n: n frames
  const c = run(`
    n = 0
    repeat 200
      wait frame
      n = n + 1 : poke 49152, n
    end repeat
  `, 60);
  const n1 = c.ram[0xc000];
  for (let i = 0; i < 25; i++) c.runFrame();
  const d = c.ram[0xc000] - n1;
  check('wait frame: one per frame (25 frames -> 25 counts)', n1 > 0 && d >= 24 && d <= 26, `start=${n1} counted=${d}`);
  const c2 = run(`
    n = 0
    repeat 200
      wait frames 5
      n = n + 1 : poke 49152, n
    end repeat
  `, 60);
  const m1 = c2.ram[0xc000];
  for (let i = 0; i < 50; i++) c2.runFrame();
  const d2 = c2.ram[0xc000] - m1;
  check('wait frames 5: 50 frames -> 10 counts', m1 > 0 && d2 >= 9 && d2 <= 11, `start=${m1} counted=${d2}`);
}

screenHas('wait key, then the program carries on', `
  cls
  print "PRESS A KEY"
  wait key
  randomize
  print "THANKS"
`, ['PRESS A KEY', 'THANKS'], 160, 'X');

screenHas('comments and capitals', `
  ' a comment
  REM another
  CLS : PRINT "CAPS OK" ' trailing comment
  Border C_Red
`, ['CAPS OK']);

screenHas('the program ends back at READY', `
  cls
  print "DONE"
`, ['DONE', 'READY.']);

screenHas('comments: // anywhere, ; at the start of a line', `
  ; a comment line
  // another one
  cls // clear the screen
  print "A"; "B" // joined by ;
    ; indented comment line
`, ['AB']);

for (const addr of ['$C000', '$4000', '$0900']) {
  let c: C64 | null = null;
  const r = compile(`code at ${addr}\ncls\nprint "RUNS AT ${addr}"`);
  c = screenHas(`code at ${addr}: loader copies it there and runs it`, `code at ${addr}\ncls\nprint "RUNS AT ${addr}"`, [`RUNS AT ${addr}`, 'READY.']);
  const at = parseInt(addr.slice(1), 16);
  if (c) check(`code at ${addr}: the code really sits there`, r.start === at && [...r.image.slice(0, 16)].every((b, i) => c!.ram[at + i] === b), `start=${r.start.toString(16)}`);
}

{
  const r = compile('code at $A000\ncls\nprint "UNDER BASIC"');
  check('code at $A000 warns that BASIC is switched off', r.basicOff && r.warnings.some((w) => /BASIC is switched off/.test(w.message)), JSON.stringify(r.warnings.map((w) => w.message)));
  screenHas('code at $A000 runs with BASIC off and gives BASIC back at the end', 'code at $A000\ncls\nprint "UNDER BASIC"', ['UNDER BASIC', 'READY.']);
}

{
  const src = `
    dim a(8000)
    dim b(8000)
    dim c(4000)
    c(4000) = 1234 : a(8000) = 77
    cls
    print "BIG "; c(4000); " "; a(8000)
  `;
  const r = compile(src);
  check('a program reaching past $A000 switches BASIC off by itself', r.basicOff && r.end > 0xa000, `end=${r.end.toString(16)}`);
  screenHas('...and still runs and returns to READY', src, ['BIG 1234 77', 'READY.']);
}

// every example compiles without warnings, runs (keys pressed now and then) and ends at READY or keeps running cleanly
{
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const dir = 'examples/ultimate-basic';
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ub')).sort()) {
    try {
      const r = compile(readFileSync(join(dir, f), 'utf8'));
      const c = new C64();
      c.loadRoms(roms); c.hardReset(); c.updateTraps();
      attachMedia(c, f.replace('.ub', '.prg'), r.prg, true);
      for (let i = 0; i < 1500; i++) {
        if (i > 200 && i % 120 === 0) c.typeText(' ');
        const stop = c.runFrame();
        if (stop) throw new Error('stopped: ' + JSON.stringify(stop));
      }
      const s = screen(c);
      const bad = /\?[A-Z ]+ERROR/.test(s);
      check(`example ${f}: compiles${r.warnings.length ? '' : ' cleanly'}, runs, ${s.includes('READY.') ? 'ends at READY' : 'still running'}`,
        !bad && (r.warnings.length === 0 || f === '12-code-at.ub'), `warnings: ${r.warnings.map((w) => w.message).join('; ')}\n${s}`);
    } catch (e) { check(`example ${f}`, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); }
  }
}

// ---------------------------------------------------------------- errors
compileError('unknown colour lists the colours', 'border C_PINK', /no colour called C_PINK.*C_LIGHT_RED/);
compileError('colour out of range', 'border 16', /0 to 15/);
compileError('next without for', 'print 1\nnext', /without a matching start/, 2);
compileError('missing end if', 'if 1 then\nprint 2', /missing its "end if"/);
compileError('unknown command', 'prnt "HI"', /Unknown command "prnt"/);
compileError('recursion is reported', 'function f(n)\nreturn f(n - 1)\nend function\nprint f(3)', /calls itself/);
compileError('exit outside a loop', 'exit', /only works inside a loop/);
compileError('command word as a variable', 'print = 3', /./);
compileError('goto to nowhere', 'goto nowhere', /no label called "nowhere"/);
compileError('wrong number of values', 'function f(a, b)\nreturn a\nend function\nprint f(1)', /takes 2 values/);
compileError('array index outside', 'dim a(5)\na(6) = 1', /outside "a"/);
compileError('fractions come later', 'x = 0.5', /whole numbers/);
compileError('code at the screen is refused', 'code at $0400\nprint 1', /below \$0900/);
compileError('code at the I/O chips is refused', 'code at $D000\nprint 1', /VIC-II, SID and CIA/);
compileError('code at the KERNAL is refused', 'code at $E000\nprint 1', /KERNAL/);
compileError('code at must come first', 'print 1\ncode at $C000', /first line/);
compileError('too big for memory', 'dim a(8000)\ndim b(8000)\ndim c(8000)\ndim d(8000)\nprint 1', /too big/);
compileError('procedure used as value', 'procedure p\nend procedure\nx = p(1)', /procedure/);
{
  const r = compile('x = y + 1');
  check('warning for a variable that is never set', r.warnings.length === 1 && /"y" is used but never set/.test(r.warnings[0].message), JSON.stringify(r.warnings.map((w) => w.message)));
}

if (process.argv.includes('--prg')) writeFileSync('ubasic-test.prg', compile('border C_RED').prg);
console.log(failures ? `${failures} Ultimate BASIC test(s) failed` : 'all Ultimate BASIC tests passed');
process.exit(failures ? 1 : 0);
