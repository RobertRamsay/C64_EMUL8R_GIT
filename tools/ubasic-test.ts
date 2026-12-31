// EMUL8R BASIC tests: compile programs, run them on the emulator core and
// check the screen, registers and memory. Usage: npm test (runs after headless).

import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { C64, type MachineConfig } from '../src/core/c64';
import { D64 } from '../src/core/d64';
import { attachMedia } from '../src/core/loaders';
import { compile } from '../src/core/ubasic/codegen';
import { neededFiles } from '../src/core/ubasic/asmfile';
import { UBError } from '../src/core/ubasic/parser';
import { noteFreq } from '../src/core/ubasic/sound-rt';
import { decodeSample, sampleDivider } from '../src/core/ubasic/ultimate-rt';
import { CATALOGUE, entryFor, expandSnippet } from '../src/core/ubasic/catalogue';
import { FROM_GROUPS } from '../src/core/ubasic/from-basic';
import { MemoryUciFs } from '../src/core/uci';
import { badScriptName, compileProject, readProject, writeProject, type Project } from '../src/core/ubasic/project';
import { assembleSource, toSource } from '../src/core/ubasic/source';
import { devMachineProject } from '../src/core/ubasic/devmachine';
import { compileReport } from '../src/core/ubasic/report';

const candidates = [process.env.C64_ROMS, 'C:/Program Files (x86)/C64 Dev Machine/vice', 'C:/Program Files/GTK3VICE/', 'C:/Program Files/VICE'].filter(Boolean) as string[];
const romDir = candidates.find((d) => existsSync(join(d, 'C64', 'kernal')));
if (!romDir) throw new Error('No ROMs found; set C64_ROMS to a VICE directory');
const dos1541 = join(romDir, 'DRIVES', 'dos1541');
const roms = {
  ...(existsSync(dos1541) ? { dos1541: readFileSync(dos1541) } : {}),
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
/** the files an example includes, and the ones its assembler files name */
function filesOf(text: string, dir: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (let n = -1; n !== files.size;) { n = files.size; for (const { path } of neededFiles(text, files)) if (!files.has(path)) files.set(path, new Uint8Array(readFileSync(join(dir, path)))); }
  return files;
}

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

/** compile with files, start, then run until the program has started (frame 150) plus `frames` */
function boot(src: string, files?: Map<string, Uint8Array>): C64 {
  const r = compile(src, { files });
  const c = new C64();
  c.loadRoms(roms); c.hardReset(); c.updateTraps();
  attachMedia(c, 'test.prg', r.prg, true);
  for (let i = 0; i < 150; i++) c.runFrame();
  return c;
}
function frames(c: C64, n: number): void { for (let i = 0; i < n; i++) { const s = c.runFrame(); if (s) throw new Error('stopped: ' + JSON.stringify(s)); } }
/** the program sets "ready" (poke 49152, 1) when it has done its setup */
function untilReady(c: C64, max = 200): void { for (let i = 0; i < max && c.ram[0xc000] !== 1; i++) frames(c, 1); }
const hwX = (c: C64, n: number) => c.vic.regs[n * 2] + ((c.vic.regs[0x10] >> n) & 1) * 256 - 24;
const hwY = (c: C64, n: number) => c.vic.regs[n * 2 + 1] - 50;

const SHIP = `
sprite define 13
  ..........##..........
  .........####.........
  ........######........
  ..####################
end define
`;

// ------------------------------------------------------------- parts
// Each part below is on its own. With no --part, this program starts itself once for each part,
// several side by side, and shows what they say in order.
const PARTS = ['basics', 'examples as source', 'examples', 'stage 3: sprites, joystick, keys', 'stage 3: sound', 'stage 4: the command catalogue', 'errors', 'projects (several scripts)', 'screen, graphics, raster, memory (stage 6a)', 'text (stage 6b)', 'included files (stage 6c)', 'raster interrupts, mouse, paddles (stage 6d)', 'disk, Ultimate, debugging (stage 6e)', 'samples and Ultimate commands (stage 6f)', 'fixes after the review of 6d-6f', 'fixes and additions of 0.4.42', 'assembler files', 'coming from C64 BASIC', 'fixes and additions of 0.4.61', 'option explicit, dim and the compile report (0.4.70)', 'text on a bitmap (0.4.70)', 'structures (0.4.70)', 'sort, triangle, hex$, either, keep (0.4.70)', 'fixes after the review of 0.4.70'];
const EX_PARTS = 14;
const arg = process.argv.indexOf('--part') < 0 ? '' : process.argv[process.argv.indexOf('--part') + 1];
const EX_PART = /^examples#\d+$/.test(arg) ? +arg.split('#')[1] : -1;
const part = (name: string): boolean => (EX_PART >= 0 ? name === 'examples' : name === arg);

async function runParts(): Promise<never> {
  const jobs = PARTS.flatMap((p) => (p === 'examples' ? Array.from({ length: EX_PARTS }, (_, i) => `examples#${i}`) : [p]));
  // the long ones first, so none is left running alone at the end
  const order = jobs.map((_, i) => i).sort((a, b) => Number(/^(examples#|basics)/.test(jobs[b])) - Number(/^(examples#|basics)/.test(jobs[a])));
  const results = new Array<{ code: number | null; out: string; secs: number }>(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = order[next++];
      const t0 = Date.now();
      results[i] = await new Promise((done) => {
        const p = spawn(process.execPath, [process.argv[1], '--part', jobs[i]]);
        let out = '';
        p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
        p.on('close', (code) => done({ code, out, secs: Math.round((Date.now() - t0) / 1000) }));
      });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs.length, Math.floor(cpus().length * 0.7))) }, worker));
  results.forEach((r) => process.stdout.write(r.out));
  console.log(`seconds: ${jobs.map((j, i) => `${j} ${results[i].secs}`).join(', ')}`);
  const bad = jobs.filter((_, i) => results[i].code !== 0);
  console.log(bad.length ? `EMUL8R BASIC tests failed in: ${bad.join(', ')}` : 'all EMUL8R BASIC tests passed');
  process.exit(bad.length ? 1 : 0);
}
if (arg && EX_PART < 0 && !PARTS.includes(arg)) throw new Error(`No part "${arg}". The parts: ${PARTS.join(', ')}`);

function runPart(): void {
// ---------------------------------------------------------------- basics
if (part('basics')) {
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

// screen at: the screen somewhere else (print, char, sprite pointers there; the code moves out of its way; BASIC gets $0400 back)
{
  const run = (src: string, frames = 260) => {
    const r = compile(src);
    const c = new C64();
    c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 's.prg', r.prg, true);
    for (let i = 0; i < frames; i++) c.runFrame();
    return { c, r };
  };
  const { c, r } = run('screen at $0C00\nprint "HELLO"\nchar(5, 5) = 81\nsprite define 1\n  ####\nend define\nsprite shape(0) = 1\nsprite on(0)\nforever : wait frame : end forever');
  // sprite 0's pointer is in the moved screen's last bytes and points at its picture (the 64-byte block with ####)
  const p0 = c.ram[0x0ff8];
  const ptrOk = p0 !== 0 && c.ram[0x07f8] !== p0 && c.ram[p0 * 64] === 0xf0;
  const txt = Array.from(c.ram.subarray(0x0c00, 0x0c05), (v) => String.fromCharCode(v + 64)).join('');
  check('screen at $0C00: the VIC-II and the KERNAL use it, char() and the sprite pointers follow, the code moves above it',
    (c.vic.regs[0x18] >> 4) === 3 && c.ram[0x0288] === 0x0c && txt === 'HELLO' && c.ram[0x0c00 + 5 * 40 + 5] === 81 && ptrOk && r.start >= 0x1000,
    JSON.stringify({ d018: c.vic.regs[0x18], hibase: c.ram[0x0288], txt, start: r.start }));
  const end = run('screen at $3C00\nprint "GONE"', 300);
  check('screen at: when the program ends BASIC has its screen at $0400 again', (end.c.vic.regs[0x18] >> 4) === 1 && end.c.ram[0x0288] === 4 && screen(end.c).includes('READY.'), screen(end.c));
  for (const [code, want] of [['screen at $1000', '$1000-$1FFF'], ['screen at $0800\nprint 1', 'BASIC line'], ['screen at $2000\nplot 1, 1', 'bitmap']]) {
    try { compile(code); check(`screen at refused: ${code.split('\n')[0]}`, false, 'compiled'); } catch (e) { check(`screen at refused: ${code.split('\n')[0]}`, e instanceof UBError && e.message.includes(want), String(e)); }
  }
}

// line is machine code: exactly the pixels Bresenham's line gives, any direction, clipped at the edges
{
  const bres = (x1: number, y1: number, x2: number, y2: number) => {
    const out = new Set<string>();
    const dx = Math.abs(x2 - x1), dy = -Math.abs(y2 - y1), sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
    let e = dx + dy;
    for (;;) {
      if (x1 >= 0 && x1 < 320 && y1 >= 0 && y1 < 200) out.add(`${x1},${y1}`);
      if (x1 === x2 && y1 === y2) break;
      const e2 = 2 * e;
      if (e2 >= dy) { e += dy; x1 += sx; }
      if (e2 <= dx) { e += dx; y1 += sy; }
    }
    return out;
  };
  const bad: string[] = [];
  for (const l of [[0, 0, 319, 199], [319, 0, 0, 199], [50, 10, 60, 180], [200, 150, 20, 140], [160, 100, 160, 20], [-40, -30, 100, 120], [100, 100, 100, 100]] as const) {
    const r = compile(`mode M_BITMAP\nline ${l[0]}, ${l[1]} to ${l[2]}, ${l[3]}\npoke 49152, 1\nforever : wait frame : end forever`);
    const c = new C64();
    c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 'l.prg', r.prg, true);
    for (let i = 0; i < 400 && c.ram[0xc000] !== 1; i++) c.runFrame();
    const want = bres(l[0], l[1], l[2], l[3]);
    let diff = 0;
    for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) {
      const on = (c.ram[0x2000 + (y >> 3) * 320 + (x & ~7) + (y & 7)] >> (7 - (x & 7))) & 1;
      if (!!on !== want.has(`${x},${y}`)) diff++;
    }
    if (diff || c.ram[0xc000] !== 1) bad.push(`${l.join(',')}: ${diff} pixels wrong`);
  }
  check('line (machine code) draws exactly Bresenham\'s pixels, any direction, clipped', bad.length === 0, bad.join('\n'));
}

// shift screen: everything (and its colour) moves one cell; what's left behind is blank
{
  for (const scr of [0x0400, 0x0c00]) for (const [dir, dx, dy] of [['left', -1, 0], ['right', 1, 0], ['up', 0, -1], ['down', 0, 1]] as const) {
    const r = compile(`${scr === 0x0400 ? '' : 'screen at $0C00\n'}cls\nchar(10, 10) = 81\ncharcolour(10, 10) = 2\nchar(0, 5) = 1\nchar(39, 6) = 2\nshift screen ${dir}\nforever : wait frame : end forever`);
    const c = new C64();
    c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 's.prg', r.prg, true);
    for (let i = 0; i < 260; i++) c.runFrame();
    const at = (x: number, y: number) => c.ram[scr + y * 40 + x];
    const moved = at(10 + dx, 10 + dy) === 81 && (c.colorRam[(10 + dy) * 40 + 10 + dx] & 15) === 2 && at(10, 10) === 32;
    const edge = dir === 'left' ? at(39, 6) === 32 && at(38, 6) === 2 : dir === 'right' ? at(0, 5) === 32 && at(1, 5) === 1 : true;
    const blank = dir === 'up' ? at(10, 24) === 32 && (c.colorRam[24 * 40 + 10] & 15) === (c.ram[0x0286] & 15) : dir === 'down' ? at(10, 0) === 32 : true;
    check(`shift screen ${dir} (screen at ${scr.toString(16)})`, moved && edge && blank, `${at(10 + dx, 10 + dy)} ${at(10, 10)}`);
  }
  // fast enough to go with scroll x / scroll y: 50 shifts take under 75 frames (against the same program without them)
  const framesFor = (body: string) => {
    const r = compile(`cls\n${body}\npoke 49152, 1\nforever : wait frame : end forever`);
    const c = new C64();
    c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 'f.prg', r.prg, true);
    let n = 0;
    for (; n < 3000 && c.ram[0xc000] !== 1; n++) c.runFrame();
    return n;
  };
  const base = framesFor('');
  for (const dir of ['left', 'right', 'up', 'down']) {
    const took = framesFor(`for i = 1 to 50\n  shift screen ${dir}\nnext`) - base;
    check(`shift screen ${dir}: 50 shifts in under 75 frames`, took < 75, `${took} frames`);
  }
}

// the second SID: voices 4-6 (sid2 at), fixed and from a variable, volume and filter on both chips
{
  const src = 'sid2 at $D500\nvolume 12\nvoice wave(1) = W_SAW\nvoice note(1) = "C4"\nvoice on(1)\nvoice wave(4) = W_PULSE\nvoice pulse(4) = 2048\nvoice note(4) = "E4"\nvoice on(4)\n' +
    'v = 6\nvoice wave(v) = W_NOISE\nvoice frequency(v) = 5000\nvoice on(v)\nfilter cutoff 1000\nfilter voice(5) on\nfilter type F_LOWPASS\nforever : wait frame : end forever';
  const r = compile(src);
  const c = new C64();
  c.loadRoms(roms); c.applyConfig({ sid2Address: 0xd500 }); c.hardReset(); c.updateTraps();
  attachMedia(c, 'sid2.prg', r.prg, true);
  for (let i = 0; i < 260; i++) c.runFrame();
  const s1 = c.sid.regs, s2 = c.sid2!.regs;
  const f = (rg: Uint8Array, v: number) => rg[v * 7] | (rg[v * 7 + 1] << 8);
  check('sid2: voices 4-6 play on the second SID (fixed and from a variable), volume and filter on both',
    r.sid2 === 0xd500 && f(s1, 0) === noteFreq(48) && s1[4] === 0x21 && f(s2, 0) === noteFreq(52) && s2[4] === 0x41 && s2[3] === 8 &&
    f(s2, 2) === 5000 && s2[18] === 0x81 && (s1[0x18] & 15) === 12 && (s2[0x18] & 15) === 12 && (s2[0x18] >> 4) === 1 &&
    (s2[0x17] & 7) === 2 && (s1[0x17] & 7) === 0 && s2[0x16] === s1[0x16] && s1[0x16] === 1000 >> 3,
    JSON.stringify({ sid2: r.sid2, s1: Array.from(s1.slice(0, 25)), s2: Array.from(s2.slice(0, 25)) }));
  const bad = (code: string, want: string) => { try { compile(code); check(`sid2 refused: ${code}`, false, 'compiled'); } catch (e) { check(`sid2 refused: ${code}`, e instanceof UBError && e.message.includes(want), String(e)); } };
  bad('sid2 at $D410\nvoice on(4)', '$D420-$D7E0');
  bad('sid2 at $D430', 'steps of $20');
  bad('sid2 at $D800', '$D420-$D7E0');
  bad('sid2 at $D420\nsid2 at $D500', 'already set');
  bad('procedure p\nsid2 at $D500\nend procedure', 'main program');
  bad('filter voice(0) on', '4, 5 and 6');
  bad('voice on(7)', '4, 5 and 6');
  check('sid2: a program with only voices 1-3 needs no second SID', compile('voice on(1)').sid2 === undefined);
  check('sid2: voice 4 alone uses $D420', compile('voice on(4)').sid2 === 0xd420);
  check('sid2: explicit address works with POKE alone', compile('sid2 at $DE00\npoke $DE18, 15').sid2 === 0xde00);
  const dynamic = compile(`
    for v = 1 to 6
      voice frequency(v) = v * 500
      voice envelope(v) = 1, 2, 10, 4
      voice on(v)
      filter voice(v) on
    next
    v = 2 : filter voice(v) off
    v = 6 : filter voice(v) off
    filter resonance 9
    v = 0 : voice off(v)
    v = 7 : voice off(v)
    v = 257 : voice off(v) : filter voice(v) off
    poke $C000, 1
    while peek($C001) = 0 : wait frame : end while
  `);
  c.applyConfig({ sid2Address: dynamic.sid2 ?? 0 });
  attachMedia(c, 'variables.prg', dynamic.prg, true);
  frames(c, 220);
  const chips = [c.sid.regs, c.sid2?.regs];
  check('sid2: variable selectors alone enable both chips, ignore invalid indices and keep filter routes separate',
    dynamic.sid2 === 0xd420 && chips.every((regs, i) => regs && regs[23] === (i ? 0x93 : 0x95) &&
      [0, 1, 2].every((v) => f(regs, v) === (3 * i + v + 1) * 500 && regs[7 * v + 4] === 0x11 &&
        regs[7 * v + 5] === 0x12 && regs[7 * v + 6] === 0xa4)), JSON.stringify(chips.map((regs) => regs && [...regs])));
  c.ram[0xc001] = 1;
  frames(c, 10);
  check('sid2: returning to BASIC releases all six voices', chips.every((regs) => regs && [4, 11, 18].every((n) => !(regs[n] & 1))));
}
}

// ---------------------------------------------------------------- examples as source
if (part('examples as source')) {
// written out as assembly source (the C64 Dev Machine export), every example assembles back to the same bytes
{
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const dir = 'examples/emul8r-basic';
  const bad: string[] = [];
  const one = (name: string, text: string, files: Map<string, Uint8Array>) => {
    for (const devMachine of [false, true]) {
      const options = { files, source: true, devMachine };
      const r = name.endsWith('.ubp') ? compileProject(readProject(text), options) : compile(text, options);
      const s = r.source!;
      const all = Array.from(s.bytes);
      const inFile = s.org === 0x0801 ? r.prg.subarray(2, 2 + all.length) : r.image;
      if (all.some((v, i) => v !== inFile[i])) bad.push(`${name}: the recorded bytes aren't the program's`);
      // for the Dev Machine: from $080E (it writes its own BASIC line)
      const from = devMachine && s.org === 0x0801 ? 0x080e : s.org;
      const want = all.slice(from - s.org);
      const out = toSource(s, name, { devMachine, from });
      const back = assembleSource(out.text);
      const diff = back.bytes.findIndex((v, i) => v !== want[i]);
      if (back.org !== from || back.bytes.length !== want.length || diff >= 0) {
        bad.push(`${name}${devMachine ? ' (Dev Machine)' : ''}: org ${back.org} vs ${from}, ${back.bytes.length} vs ${want.length} bytes, first difference at ${diff >= 0 ? '$' + (from + diff).toString(16) : '-'}`);
      }
      if (devMachine && s.org === 0x0801 && (all[12] !== 0 || inFile.length < 13)) bad.push(`${name}: the Dev Machine layout doesn't leave $080D for its BASIC line`);
      if (devMachine) {
        // Check the exported nodes too. The source recording omits the
        // low-memory entry block for programs built with "code at".
        const { project } = devMachineProject(r, name);
        const nodes = project.nodes as { type: string; x: number; code: [string, string][]; pc_address: number }[];
        const spine = nodes[0].x;
        const column = (x: number) => nodes.filter((v) => v.type === 'MACRO_CODE' && v.x === x).map((v) => v.code[0][1]).join('\n');
        const start = assembleSource('* = $080E\n' + column(spine));
        if (s.org === 0x0801) {
          if (start.bytes.length !== want.length || start.bytes.some((v, i) => v !== want[i])) bad.push(name + ': incorrect main column');
        } else {
          const target = [s.org & 255, s.org >> 8];
          const entry = r.basicOff ? [0xa9, 0x36, 0x85, 1, 0x20, ...target, 0xa9, 0x37, 0x85, 1, 0x60] : [0x4c, ...target];
          if (start.bytes.join() !== entry.join()) bad.push(name + ': incorrect entry block');
          const org = nodes.find((v) => v.type === 'ORG' && v.pc_address === s.org);
          const variables = nodes[1].code[0][1];
          const body = org && assembleSource(variables + '\n* = ' + s.org + '\n' + column(org.x));
          if (!body || body.bytes.join() !== want.join()) bad.push(name + ': incorrect ORG column');
        }
      }
    }
  };
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => /\.ubp?$/.test(x)).sort()) {
    const text = readFileSync(join(dir, f), 'utf8');
    const files = filesOf(text, dir);
    one(f, text, files); n++;
  }
  one('code at $C000', 'code at $C000\nborder C_RED\nprint "HI"', new Map()); n++;
  one('under BASIC ROM', 'code at $A000\nprint "BANK TEST"', new Map()); n++;
  check(`every example written out as source assembles to the same bytes (${n} programs)`, bad.length === 0, bad.join('\n'));
}
}

// ---------------------------------------------------------------- examples
if (part('examples')) {
// every example compiles without warnings, runs (keys pressed now and then) and ends at READY or keeps running cleanly
{
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  const dir = 'examples/emul8r-basic';
  const list = readdirSync(dir).filter((n) => n.endsWith('.ub')).sort();
  for (const f of list.filter((_, i) => EX_PART < 0 || i % EX_PARTS === EX_PART)) {
    try {
      const text = readFileSync(join(dir, f), 'utf8');
      const files = filesOf(text, dir);
      const runIt = (devMachine: boolean) => {
        const r = compile(text, { files, devMachine });
        const c = new C64();
        c.loadRoms(roms); c.hardReset(); c.updateTraps();
        attachMedia(c, f.replace('.ub', '.prg'), r.prg, true);
        for (let i = 0; i < 1500; i++) {
          if (i > 200 && i % 120 === 0) c.typeText(' ');
          c.joy2 = i > 200 && i % 120 < 4 ? 16 : 0; // fire now and then (games wait for it)
          const stop = c.runFrame();
          if (stop) throw new Error(`stopped${devMachine ? ' (Dev Machine layout)' : ''}: ` + JSON.stringify(stop));
        }
        return { r, s: screen(c) };
      };
      const { r, s } = runIt(false);
      const bad = /\?[A-Z ]+ERROR/.test(s);
      check(`example ${f}: compiles${r.warnings.length ? '' : ' cleanly'}, runs, ${s.includes('READY.') ? 'ends at READY' : 'still running'}`,
        !bad && (r.warnings.length === 0 || f === '12-code-at.ub'), `warnings: ${r.warnings.map((w) => w.message).join('; ')}\n${s}`);
      // laid out for the C64 Dev Machine (code from $080E): the same outcome
      const dm = runIt(true);
      check(`example ${f}: the Dev Machine layout runs the same way`, !/\?[A-Z ]+ERROR/.test(dm.s) && dm.s.includes('READY.') === s.includes('READY.'), dm.s);
    } catch (e) { check(`example ${f}`, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); }
  }
}
}

// ---------------------------------------------------------------- stage 3: sprites, joystick, keys
if (part('stage 3: sprites, joystick, keys')) {
try {
  const c = boot(SHIP + `
    sprite colour(0) = C_YELLOW
    sprite x(0) = 100 : sprite y(0) = 80
    sprite shape(0) = 13
    sprite on(0)
    sprite wide(0) on
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c); frames(c, 3);
  const ptr = c.ram[0x07f8], base = ptr * 64;
  check('sprite: on, position (screen pixels), colour, shape, wide', (c.vic.regs[0x15] & 1) === 1 && hwX(c, 0) === 100 && hwY(c, 0) === 80 &&
    (c.vic.regs[0x27] & 15) === 7 && (c.vic.regs[0x1d] & 1) === 1 && c.ram[base] === 0x00 && c.ram[base + 1] === 0x30 && c.ram[base + 9] === 0x3f && ptr < 256 && base < 0x4000 && (base < 0x1000 || base >= 0x2000),
    `d015=${c.vic.regs[0x15]} x=${hwX(c, 0)} y=${hwY(c, 0)} col=${c.vic.regs[0x27] & 15} ptr=${ptr} data=${[...c.ram.slice(base, base + 12)]}`);
} catch (e) { check('sprite basics', false, String(e)); }

try {
  const c = boot(SHIP + `
    sprite x(0) = 0 : sprite y(0) = 0 : sprite on(0)
    move sprite 0 to 200, 100 speed 2
    poke 49152, 1
    wait sprite 0
    poke 49153, 1
    forever : wait frame : end forever
  `);
  untilReady(c);
  const p1 = [hwX(c, 0), hwY(c, 0)];
  frames(c, 10);
  const p2 = [hwX(c, 0), hwY(c, 0)];
  const doneEarly = c.ram[0xc001];
  frames(c, 120);
  check('move sprite ... speed 2: 2 pixels a frame in a straight line, lands on the target, wait sprite waits',
    Math.abs(p2[0] - p1[0] - 20) <= 1 && Math.abs(p2[1] / 2 - p2[0] / 4) <= 2 && doneEarly === 0 && hwX(c, 0) === 200 && hwY(c, 0) === 100 && c.ram[0xc001] === 1,
    `p1=${p1} p2=${p2} done early=${doneEarly} end=${hwX(c, 0)},${hwY(c, 0)} waited=${c.ram[0xc001]}`);
} catch (e) { check('glide', false, String(e)); }

try {
  const c = boot(SHIP + `
    sprite x(0) = 10 : sprite y(0) = 50 : sprite on(0)
    sprite edge(0) = E_BOUNCE
    sprite speed x(0) = -3
    sprite speed y(0) = 0.5
    poke 49152, 1
    forever
      if sprite at edge(0) then poke 49153, peek(49153) + 1
      wait frame
    end forever
  `);
  untilReady(c);
  const y0 = hwY(c, 0) * 256;
  frames(c, 20);
  const x1 = hwX(c, 0), y1 = hwY(c, 0);
  frames(c, 1);
  check('drift: speed x -3 bounces off the left edge (then moves right), speed y 0.5 = 10 pixels in 20 frames',
    hwX(c, 0) - x1 === 3 && c.ram[0xc001] >= 1 && Math.abs(y1 * 256 - y0 - 10 * 256) <= 256,
    `x=${x1}->${hwX(c, 0)} y=${y0 / 256}->${y1} edge hits=${c.ram[0xc001]}`);
} catch (e) { check('drift', false, String(e)); }

try {
  const c = boot(SHIP + `
    sprite x(0) = 300 : sprite y(0) = 50 : sprite on(0)
    sprite edge(0) = E_WRAP
    sprite speed x(0) = 4
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c);
  let wrapped = false, last = hwX(c, 0);
  for (let i = 0; i < 120; i++) { frames(c, 1); const x = hwX(c, 0); if (last - x > 200) wrapped = true; last = x; }
  check('drift with E_WRAP: off the right edge comes back on the left', wrapped, `x=${hwX(c, 0)}`);
} catch (e) { check('wrap', false, String(e)); }

try {
  const c = boot(`
    sprite define 1
      ##
    end define
    sprite define 2
      ####
    end define
    sprite define 3
      ######
    end define
    sprite on(0)
    animate sprite 0 frames 1 to 3 speed 2
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c);
  const seen = new Set<number>();
  for (let i = 0; i < 12; i++) { frames(c, 1); seen.add(c.ram[0x07f8]); }
  check('animate sprite: cycles through its frames', seen.size === 3, `pointers seen ${[...seen]}`);
} catch (e) { check('animate', false, String(e)); }

try {
  const c = boot(SHIP + `
    sprite x(0) = 100 : sprite y(0) = 100 : sprite shape(0) = 13 : sprite on(0)
    sprite x(1) = 110 : sprite y(1) = 100 : sprite shape(1) = 13 : sprite on(1)
    sprite x(2) = 250 : sprite y(2) = 20 : sprite shape(2) = 13 : sprite on(2)
    wait frames 3
    poke 49153, sprite hits(0, 1) and 1
    poke 49154, sprite hits(0, 2) and 1
    poke 49155, sprite hit(1) and 1
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c);
  check('collisions: sprite hits(0, 1) yes, sprite hits(0, 2) no, sprite hit(1) yes', c.ram[0xc001] === 1 && c.ram[0xc002] === 0 && c.ram[0xc003] === 1,
    `${c.ram[0xc001]} ${c.ram[0xc002]} ${c.ram[0xc003]}`);
} catch (e) { check('collisions', false, String(e)); }

try {
  // 1 touching, 2 boxes overlap but no pixels do, 3 hidden on top, 4 shown again; then sprite hit remembers once
  const c = boot(`
    sprite define 1
      ##......
    end define
    for n = 0 to 1
      sprite shape(n) = 1 : sprite x(n) = 100 : sprite y(n) = 100 : sprite on(n)
    next
    wait frames 3
    poke 49153, sprite hits(0, 1) and 1
    sprite x(1) = 110
    wait frames 3
    poke 49154, sprite hits(0, 1) and 1
    sprite x(1) = 100 : sprite off(1)
    wait frames 3
    poke 49155, sprite hits(0, 1) and 1
    sprite on(1)
    wait frames 3
    poke 49156, sprite hits(0, 1) and 1
    sprite x(1) = 200
    wait frames 3
    poke 49157, sprite hit(0) and 1
    poke 49158, sprite hit(0) and 1
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c);
  const got = [...c.ram.slice(0xc001, 0xc007)].join();
  check('collisions: sprite hits is only true while pixels touch, not after an earlier touch or for a hidden sprite', got === '1,0,0,1,1,0', got);
} catch (e) { check('collisions after a touch', false, String(e)); }

try {
  const c = boot(`
    poke 49152, 1
    forever
      poke 49153, joy left(2) and 1
      poke 49154, joy fire(2) and 1
      poke 49155, keydown(K_SPACE) and 1
      poke 49156, keydown(K_A) and 1
      wait frame
    end forever
  `);
  untilReady(c); frames(c, 3);
  const before = [...c.ram.slice(0xc001, 0xc005)];
  c.joy2 = 4 | 16; c.keyboard.set('SPACE', true);
  frames(c, 3);
  const during = [...c.ram.slice(0xc001, 0xc005)];
  check('joystick and keydown: joy left(2), joy fire(2), keydown(K_SPACE); keydown(K_A) stays up', before.join() === '0,0,0,0' && during.join() === '1,1,1,0',
    `before ${before} during ${during}`);
} catch (e) { check('joystick and keys', false, String(e)); }

try {
  const c = boot(`
    poke 49152, 1
    k = 0
    while k = 0
      k = key
    end while
    poke 49153, k
    forever : wait frame : end forever
  `);
  untilReady(c); frames(c, 3);
  c.typeText('Q');
  frames(c, 10);
  check('key: gives the key pressed (as K_ values)', c.ram[0xc001] === 81, `got ${c.ram[0xc001]}`);
} catch (e) { check('key', false, String(e)); }

try {
  // two frames from a file (raw 64-byte blocks), included at frame 20
  const file = new Uint8Array(128); file[0] = 0xaa; file[64] = 0x55;
  const c = boot(`
    include sprites "two.bin" at 20
    sprite shape(3) = 21
    sprite on(3)
    poke 49152, 1
    forever : wait frame : end forever
  `, new Map([['two.bin', file]]));
  untilReady(c); frames(c, 2);
  const base = c.ram[0x07fb] * 64;
  check('include sprites "file" at 20: frame 21 is the second sprite in the file', c.ram[base] === 0x55, `ptr=${c.ram[0x07fb]} first byte ${c.ram[base]}`);
} catch (e) { check('include sprites', false, String(e)); }

try {
  const r = compile('code at $C000\n' + SHIP + 'sprite shape(0) = 13\nsprite on(0)');
  check('code at $C000 with sprites: frames stay below $4000, outside $1000-$1FFF', !!r.sprites && r.sprites.to <= 0x4000 && (r.sprites.to <= 0x1000 || r.sprites.from >= 0x2000),
    JSON.stringify(r.sprites));
  const c = boot('code at $C000\n' + SHIP + 'sprite shape(0) = 13\nsprite x(0) = 50\nsprite on(0)\npoke 49152, 1\nforever : wait frame : end forever');
  untilReady(c); frames(c, 2);
  check('...and the sprite shows the right picture', c.ram[c.ram[0x07f8] * 64 + 1] === 0x30 && hwX(c, 0) === 50, `ptr=${c.ram[0x07f8]}`);
} catch (e) { check('code at with sprites', false, String(e)); }

screenHas('a program with sprites ends cleanly back at READY (interrupt handed back)', SHIP + `
  sprite on(0)
  sprite speed x(0) = 1
  wait frames 10
  cls
  print "SPRITES DONE"
`, ['SPRITES DONE', 'READY.'], 120);
}

// ---------------------------------------------------------------- stage 3: sound
if (part('stage 3: sound')) {
try {
  const c = boot(`
    volume 12
    voice wave(1) = W_PULSE
    voice pulse(1) = 1024
    voice envelope(1) = 1, 2, 10, 4
    voice note(1) = "C4"
    voice on(1)
    voice frequency(2) = $1234
    n = 57
    voice note(3) = n
    filter cutoff 1000
    filter resonance 9
    filter type F_LOWPASS
    filter voice(2) on
    poke 49152, 1
    forever : wait frame : end forever
  `);
  untilReady(c); frames(c, 2);
  const r = c.sid.regs, f = noteFreq(48), a4 = noteFreq(57);
  const ok = r[0] === (f & 0xff) && r[1] === f >> 8 && r[2] === 0 && r[3] === 4 && r[4] === 0x41 && r[5] === 0x12 && r[6] === 0xa4 &&
    r[7] === 0x34 && r[8] === 0x12 && r[14] === (a4 & 0xff) && r[15] === a4 >> 8 &&
    r[0x15] === (1000 & 7) && r[0x16] === 1000 >> 3 && r[0x17] === 0x92 && r[0x18] === 0x1c;
  check('voices and filter: wave, pulse, envelope, note "C4", note number, frequency, gate, cutoff, resonance, type, volume', ok,
    `regs ${[...r.slice(0, 25)].map((v) => v.toString(16)).join(' ')}`);
} catch (e) { check('voices', false, String(e)); }

try {
  const c = boot(`
    poke 49152, 1
    while peek(49154) = 0 : wait frame : end while
    play "C4:5 E4:5 R:5 G4:5"
    wait music
    poke 49153, 1
    forever : wait frame : end forever
  `);
  untilReady(c); c.ram[0xc002] = 1;
  const seen: number[] = [];
  for (let i = 0; i < 30; i++) { frames(c, 1); const f = c.sid.regs[0] | (c.sid.regs[1] << 8); if (seen[seen.length - 1] !== f) seen.push(f); }
  const want = [noteFreq(48), noteFreq(52), noteFreq(55)];
  check('play: the notes play in turn in the background, wait music waits for the end', want.every((f) => seen.includes(f)) && c.ram[0xc001] === 1 && (c.sid.regs[4] & 1) === 0,
    `seen ${seen.map((f) => f.toString(16))} done=${c.ram[0xc001]} gate=${c.sid.regs[4] & 1}`);
} catch (e) { check('play', false, String(e)); }

try {
  const c = boot(`
    poke 49152, 1
    while peek(49154) = 0 : wait frame : end while
    sound zap
    forever : wait frame : end forever
  `);
  untilReady(c); c.ram[0xc002] = 1; frames(c, 2);
  const f1 = c.sid.regs[14] | (c.sid.regs[15] << 8);
  frames(c, 3);
  const f2 = c.sid.regs[14] | (c.sid.regs[15] << 8);
  const gate = c.sid.regs[18] & 1;
  frames(c, 30);
  check('sound zap: voice 3 sweeps down, then lets go', f2 < f1 && gate === 1 && (c.sid.regs[18] & 1) === 0 && (c.sid.regs[18] & 0x20) !== 0,
    `f ${f1.toString(16)} -> ${f2.toString(16)} gate ${gate} -> ${c.sid.regs[18] & 1}`);
} catch (e) { check('sound effect', false, String(e)); }

compileError('bad note', 'play "H4"', /isn't a note/);
compileError('voices 1-6', 'voice on(7)', /4, 5 and 6/);
compileError('unknown effect', 'sound boing', /effects are/);
compileError('envelope values', 'voice envelope(1) = 16, 0, 0, 0', /0 to 15/);

compileError('sprite numbers 0-7', 'sprite on(8)', /0 to 7/);
compileError('undefined frame', 'sprite shape(0) = 5', /no frame 5/);
compileError('include needs the file', 'include sprites "nope.spd" at 1', /Can't find the file/);
compileError('keydown needs a key name', 'x = keydown(1000)', /key name/);
compileError('sprite rows too wide', 'sprite define 1\n  .........................\nend define', /at most 24 wide/);
compileError('unknown sprite setting', 'sprite size(0) = 2', /Unknown sprite setting/);
}

// ---------------------------------------------------------------- stage 4: the command catalogue
if (part('stage 4: the command catalogue')) {
{
  const bad: string[] = [];
  for (const en of CATALOGUE) {
    if (!en.example) continue;
    const exFiles = filesOf(en.example, 'examples/emul8r-basic');
    try { compile(en.example, { files: exFiles }); } catch (e) { bad.push(`${en.name}: ${e instanceof UBError ? e.message : String(e)}`); }
  }
  check(`every example in the command catalogue compiles (${CATALOGUE.filter((x) => x.example).length} examples)`, bad.length === 0, bad.join('\n'));
  const sn = expandSnippet('move sprite ${1:0} to ${2:160}, ${3:100}');
  check('snippets: text and Tab stops', sn.text === 'move sprite 0 to 160, 100' && JSON.stringify(sn.stops) === '[[12,13],[17,20],[22,25]]', JSON.stringify(sn));
  check('lookup with the word before: "sprite" + "x"', entryFor('x', 'sprite')?.name === 'sprite x' && entryFor('print')?.name === 'print' && entryFor('at', 'print')?.name === 'print at', '');
}
}

// ---------------------------------------------------------------- errors
if (part('errors')) {
compileError('unknown colour lists the colours', 'border C_PINK', /no colour called C_PINK.*C_LIGHT_RED/);
compileError('colour out of range', 'border 16', /0 to 15/);
compileError('next without for', 'print 1\nnext', /without a matching start/, 2);
compileError('missing end if', 'if 1 then\nprint 2', /missing its "end if"/);
compileError('unknown command', 'prnt "HI"', /Unknown command "prnt"/);
compileError('a misspelt command says which', 'prnit "HI"', /Did you mean print\?/);
compileError('a misspelt procedure of your own', 'procedure draw_ship\ncls\nend procedure\ndraw_shpi', /Did you mean draw_ship\?/);
compileError('a word like no command', 'xyzzy', /To set a variable write xyzzy = value/);
compileError('let', 'let a = 5', /Leave out "let"/);
compileError('break', 'forever\nbreak\nend forever', /write exit/, 2);
compileError('==', 'if a == 1 then print 1', /One = is enough/);
compileError('!=', 'if a != 1 then print 1', /write <>/);
compileError('+=', 'score += 1', /score = score \+ \.\.\., or increase score by/);
compileError('0x', 'poke 0xD020, 1', /write \$D020/);
compileError('line numbers', '10 print 1', /Lines have no numbers/);
compileError('end for', 'for i = 1 to 3\nend for', /finishes with next/, 2);
compileError('curly quotes', 'print \u201cHI\u201d', /plain quotes/);
compileError('a misspelt function', 'print rnod(6)', /no function or array called "rnod"/);
{
  const warns = (src: string) => compile(src).warnings.map((w) => w.message).join('|');
  check('a colour without C_', /Did you mean C_RED\?/.test(warns('border red')), warns('border red'));
  check('a misspelt variable', /Did you mean score\?/.test(warns('score = 1\nprint scroe')), warns('score = 1\nprint scroe'));
  check('no guess for short names', /Is it misspelt\?/.test(warns('x = 1\nprint y')), warns('x = 1\nprint y'));
}
compileError('recursion is reported', 'function f(n)\nreturn f(n - 1)\nend function\nprint f(3)', /calls itself/);
compileError('exit outside a loop', 'exit', /only works inside a loop/);
compileError('command word as a variable', 'print = 3', /./);
compileError('goto to nowhere', 'goto nowhere', /no label called "nowhere"/);
compileError('wrong number of values', 'function f(a, b)\nreturn a\nend function\nprint f(1)', /takes 2 values/);
compileError('array index outside', 'dim a(5)\na(6) = 1', /outside "a"/);
compileError('fractions only for speeds', 'x = 0.5', /only work as speeds/);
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
}

// ---------------------------------------------------------------- projects (several scripts)
if (part('projects (several scripts)')) {
{
  const runPrg = (prg: Uint8Array, n = 60): C64 => {
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 'p.prg', prg, true);
    frames(c, 150 + n);
    return c;
  };
  const proj: Project = {
    name: 'test', start: 1,
    scripts: [
      { name: 'helpers', text: "' things main uses\nconst BONUS = 5\nprocedure greet(n)\n  print \"HELLO \"; n + START\nend procedure\nfunction twice(x)\n  return x * 2\nend function\ndim table(3)" },
      { name: 'main', text: 'const START = 10\ngreet 1\ntable(2) = twice(BONUS)\nprint "T "; table(2)' },
    ],
  };
  try {
    const r = compileProject(proj);
    const s = screen(runPrg(r.prg));
    check('project: scripts compile together (procedures, functions, constants and arrays from either)', s.includes('HELLO 11') && s.includes('T 10'), s);
    const inMain = r.lineMap.filter((m) => m.script === 1).map((m) => m.line);
    const inHelpers = r.lineMap.filter((m) => m.script === 0).map((m) => m.line);
    check('project: machine code lines know their script', inMain.includes(2) && inMain.includes(4) && inHelpers.includes(4) && inHelpers.includes(7), JSON.stringify(r.lineMap));
  } catch (e) { check('project: scripts compile together', false, e instanceof UBError ? `script ${e.script} line ${e.line}: ${e.message}` : String(e)); }

  const projErr = (name: string, p: Project, script: number, line: number, want: RegExp) => {
    try { compileProject(p); check(name, false, 'compiled without a problem'); } catch (e) {
      check(name, e instanceof UBError && e.script === script && e.line === line && want.test(e.message), e instanceof UBError ? `script ${e.script} line ${e.line}: ${e.message}` : String(e));
    }
  };
  projErr('project: a mistake is reported in its own script and line', { name: 't', start: 0, scripts: [{ name: 'main', text: 'cls\nhelp' }, { name: 'other', text: "' x\n\nprocedure help\n  prnt 1\nend procedure" }] }, 1, 4, /Unknown command "prnt"/);
  projErr('project: a block left open ends with its script', { name: 't', start: 0, scripts: [{ name: 'main', text: 'cls\nif 1 then\nprint 2' }, { name: 'other', text: 'end if' }] }, 0, 3, /missing its "end if"/);
  projErr('project: only the start script runs commands', { name: 't', start: 0, scripts: [{ name: 'main', text: 'cls' }, { name: 'other', text: "' hi\nprint 1" }] }, 1, 2, /Only the start script \(main\)/);
  projErr('project: a comment at the end of a script stays there', { name: 't', start: 0, scripts: [{ name: 'main', text: "cls ' note" }, { name: 'other', text: 'procedure p\nprnt\nend procedure' }] }, 1, 2, /Unknown command/);
  projErr('project: code at goes in the start script', { name: 't', start: 0, scripts: [{ name: 'main', text: 'cls' }, { name: 'other', text: 'code at $C000' }] }, 1, 1, /first line/);
  try {
    const r = compileProject({ name: 't', start: 1, scripts: [{ name: 'lib', text: 'procedure p\nprint y\nend procedure' }, { name: 'main', text: 'p' }] });
    check('project: warnings point at their script', r.warnings.some((w) => w.script === 0 && w.line === 2), JSON.stringify(r.warnings.map((w) => [w.script, w.line, w.message])));
  } catch (e) { check('project: warnings point at their script', false, String(e)); }

  const back = readProject(writeProject({ name: 'My game', start: 1, scripts: [{ name: 'a', text: '@odd line\n@@two\nprint 1\n' }, { name: 'main b', text: 'a' }] }));
  check('project file: written and read back the same', back.name === 'My game' && back.start === 1 && back.scripts[0].text === '@odd line\n@@two\nprint 1\n' && back.scripts[1].name === 'main b' && back.scripts[1].text === 'a', JSON.stringify(back));
  const fold = readProject(writeProject({ name: 'F', start: 0, scripts: [{ name: 'main', text: 'p' }, { name: 'p1', text: '@folder x', folder: 'Player' }, { name: 'p2', text: '', folder: 'Player' }, { name: 'e', text: '', folder: 'Enemies' }, { name: 'z', text: '' }] }));
  check('project file: folders written and read back', fold.scripts.map((x) => `${x.name}:${x.folder ?? ''}`).join(' ') === 'main: p1:Player p2:Player e:Enemies z:' && fold.scripts[1].text === '@folder x', JSON.stringify(fold));
  check('script names: checked', badScriptName('player', ['Player']) !== null && badScriptName('', []) !== null && badScriptName('enemy-2 x', ['main']) === null && badScriptName('a/b', []) !== null);
  screenHas('a constant can be used before the line that makes it', 'print SIZE * 2\nconst SIZE = HALF * 2\nconst HALF = 4', ['16']);

  // the example project
  const ex = readProject(readFileSync('examples/emul8r-basic/21-project-catch.ubp', 'utf8'));
  try {
    const r = compileProject(ex);
    const c = runPrg(r.prg, 100);
    c.joy2 = 16; frames(c, 5); c.joy2 = 0; frames(c, 200);
    const s = screen(c);
    check(`example project "${ex.name}" (${ex.scripts.length} scripts) compiles and runs`, ex.scripts.length >= 3 && /SCORE/.test(s), s);
  } catch (e) { check('example project compiles and runs', false, e instanceof UBError ? `${ex.scripts[e.script ?? 0]?.name} line ${e.line}: ${e.message}` : String(e)); }
}
}

// ---------------------------------------------------------------- screen, graphics, raster, memory (stage 6a)
if (part('screen, graphics, raster, memory (stage 6a)')) {
{
  const hold = '\nforever\nend forever';
  const bmByte = (x: number, y: number) => 0x2000 + (y >> 3) * 320 + (x & ~7) + (y & 7);
  const pix = (c: C64, x: number, y: number) => (c.ram[bmByte(x, y)] & (0x80 >> (x & 7))) !== 0;
  const tryRun = (name: string, src: string, n = 60): C64 | null => {
    try { return run(src, n); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); return null; }
  };

  let c = tryRun('screen cells', 'cls\nchar(3, 2) = 1\ncharcolour(3, 2) = C_RED\nchar(50, 2) = 1\nfill 10, 5, 3, 2, 81, C_GREEN\npoke $C000, char(3, 2)\npoke $C001, charcolour(3, 2)\npoke $C002, char(99, 99) and 255\npoke $C003, char(11, 6)' + hold);
  if (c) {
    const cell = (x: number, y: number) => c!.ram[0x400 + y * 40 + x];
    const col = (x: number, y: number) => c!.colorRam[y * 40 + x] & 15;
    check('char(x, y) = and charcolour(x, y) = set a screen cell; reading them back; off the screen gives -1', cell(3, 2) === 1 && c.ram[0xc000] === 1 && c.ram[0xc001] === 2 && c.ram[0xc002] === 255, `${cell(3, 2)} ${c.ram[0xc000]} ${c.ram[0xc001]} ${c.ram[0xc002]}`);
    check('fill x, y, w, h, char, colour fills a block (and only it)', cell(10, 5) === 81 && cell(12, 6) === 81 && cell(13, 5) !== 81 && cell(10, 7) !== 81 && c.ram[0xc003] === 81, `${cell(10, 5)} ${cell(12, 6)} ${cell(13, 5)}`);
    check("charcolour(x, y) = colours the cell", col(3, 2) === 2 && col(11, 6) === 5, `${col(3, 2)} ${col(11, 6)}`);
  }

  c = tryRun('bitmap plot', 'mode M_BITMAP\npen C_YELLOW\nplot 0, 0\nplot 319, 199\nplot 100, 50\nplot 101, 50\nunplot 101, 50\nplot 400, 10\nplot -1, 5\npoke $C000, point(100, 50)\npoke $C001, point(101, 50)\npoke $C002, point(5, 5)' + hold);
  if (c) {
    const r = c.vic.regs;
    check('mode M_BITMAP: bitmap on ($D011 bit 5), bitmap at $2000 ($D018 = $18)', (r[0x11] & 0x20) !== 0 && r[0x18] === 0x18, `${r[0x11].toString(16)} ${r[0x18].toString(16)}`);
    check('plot sets pixels (corners too), unplot clears one, off the bitmap is ignored', pix(c, 0, 0) && pix(c, 319, 199) && pix(c, 100, 50) && !pix(c, 101, 50) && !pix(c, 5, 5));
    check('the pen colour goes in the pixel\'s cell', (c.ram[0x400 + 6 * 40 + 12] >> 4) === 7, c.ram[0x400 + 6 * 40 + 12].toString(16));
    check('point(x, y) tells whether a pixel is set', c.ram[0xc000] === 1 && c.ram[0xc001] === 0 && c.ram[0xc002] === 0, `${c.ram[0xc000]} ${c.ram[0xc001]} ${c.ram[0xc002]}`);
  }

  c = tryRun('lines and shapes', 'mode M_BITMAP\nline 10, 10 to 50, 30\nline 60, 40 to 20, 40\nbox 100, 100 to 120, 110\nfilled box 200, 100 to 210, 105\ncircle 160, 60, 20' + hold, 150);
  if (c) {
    check('line: both ends and the middle', pix(c, 10, 10) && pix(c, 50, 30) && pix(c, 30, 20) && pix(c, 20, 40) && pix(c, 40, 40) && pix(c, 60, 40));
    check('box: the edges, not the inside', pix(c, 100, 100) && pix(c, 120, 110) && pix(c, 110, 100) && pix(c, 100, 105) && !pix(c, 110, 105));
    check('filled box: inside too', pix(c, 200, 100) && pix(c, 205, 103) && pix(c, 210, 105) && !pix(c, 211, 103));
    check('circle: the four outer points, not the middle', pix(c, 180, 60) && pix(c, 140, 60) && pix(c, 160, 40) && pix(c, 160, 80) && !pix(c, 160, 60));
  }

  c = tryRun('multicolour bitmap', 'background C_BLACK\nmode M_MULTICOLOUR_BITMAP\npen C_RED\nplot 0, 0\npen C_GREEN\nplot 1, 0\npen C_BLUE\nplot 2, 0\npen C_WHITE\nplot 3, 0\npen C_BLACK\nplot 2, 1' + hold);
  if (c) {
    const b = c.ram[0x2000];
    check('multicolour: $D016 bit 4, each colour gets its own bit pair in the cell (the 4th takes the colour RAM one), the background is 00', (c.vic.regs[0x16] & 0x10) !== 0 && b === 0x6f && c.ram[0x2001] === 0 && (c.ram[0x400] >> 4) === 2 && (c.ram[0x400] & 15) === 5,
      `byte ${b.toString(16)} screen ${c.ram[0x400].toString(16)}`);
  }

  c = tryRun('the screen comes back', 'mode M_BITMAP\nplot 1, 1\nscroll x 3\ncolumns 38');
  if (c) check('at the end the text screen comes back ($D011 $1B, $D016 $C8, $D018 $15)', c.vic.regs[0x11] === 0x1b && c.vic.regs[0x16] === 0xc8 && (c.vic.regs[0x18] & 0xfd) === 0x15, `${c.vic.regs[0x11].toString(16)} ${c.vic.regs[0x16].toString(16)} ${c.vic.regs[0x18].toString(16)}`);

  c = tryRun('raster and scrolling', 'scroll x 5\nscroll y 2\ncolumns 38\nrows 24\nwait raster 100\npoke $C000, raster\nmode M_EXTENDED\nscreen off' + hold);
  if (c) {
    const r = c.vic.regs;
    check('scroll x/y, columns 38, rows 24, M_EXTENDED, screen off set the VIC-II', (r[0x16] & 7) === 5 && (r[0x11] & 7) === 2 && (r[0x16] & 8) === 0 && (r[0x11] & 8) === 0 && (r[0x11] & 0x40) !== 0 && (r[0x11] & 0x10) === 0,
      `${r[0x11].toString(16)} ${r[0x16].toString(16)}`);
    check('wait raster n waits for that line (raster reads it)', c.ram[0xc000] >= 100 && c.ram[0xc000] <= 102, String(c.ram[0xc000]));
  }

  c = tryRun('timer', 'reset timer\nwait frames 50\npoke $C000, timer\nreset timer\npoke $C001, timer' + hold, 120);
  if (c) check('timer counts 60 a second; reset timer starts it again', c.ram[0xc000] >= 58 && c.ram[0xc000] <= 62 && c.ram[0xc001] <= 1, `${c.ram[0xc000]} ${c.ram[0xc001]}`);

  c = tryRun('memory', 'fill memory at $C100 length 300 with 7\ncopy $C100 to $C102 length 10\npoke $C100, 1\npoke $C101, 2\ncopy $C100 to $C200 length 4\npoke $C300, $60\nsys $C300\nx = $C300\nsys x\npoke $C000, 1' + hold);
  if (c) {
    check('fill memory, copy (also overlapping) and sys', c.ram[0xc100 + 299] === 7 && c.ram[0xc100 + 300] !== 7 && c.ram[0xc200] === 1 && c.ram[0xc201] === 2 && c.ram[0xc202] === 7 && c.ram[0xc000] === 1,
      `${c.ram[0xc100 + 299]} ${c.ram[0xc200]} ${c.ram[0xc201]} ${c.ram[0xc000]}`);
  }

  screenHas('command words still work as variable names', 'line = 5\nmode = 2\nbox = line + mode\nprint box\ndim rows(3)\nrows(1) = 9\nprint rows(1)', ['7', '9']);

  // a program too big to fit below the bitmap moves to $4000 by itself
  const big = 'mode M_BITMAP\nplot 5, 5\n' + Array.from({ length: 400 }, (_, i) => `v${i % 50} = ${i} * 3 + v${(i + 1) % 50}`).join('\n') + '\npoke $C000, point(5, 5)' + hold;
  try {
    const r = compile(big);
    c = run(big, 120);
    check('a big program with a bitmap: its code moves to $4000 and still draws', r.start === 0x4000 && r.bitmap === true && pix(c, 5, 5) && c.ram[0xc000] === 1, `start ${r.start.toString(16)}`);
  } catch (e) { check('a big program with a bitmap moves to $4000', false, String(e)); }
  try {
    const src = 'sprite define 1\n' + '#'.repeat(24) + '\nend define\nsprite shape(0) = 1\nsprite on(0)\nmode M_BITMAP\n' + Array.from({ length: 900 }, (_, i) => `v${i % 50} = ${i} * 3`).join('\n') + hold;
    const r = compile(src);
    check('...with sprites, the pictures stay below $1000 where the VIC-II sees them', r.start === 0x4000 && !!r.sprites && r.sprites.to <= 0x1000, JSON.stringify(r.sprites));
  } catch (e) { check('a big program with a bitmap and sprites', false, String(e)); }
  compileError('code at inside the bitmap is refused', 'code at $2000\nmode M_BITMAP', /bitmap uses \$2000-\$3FFF/);
  compileError('an unknown mode', 'mode 7', /M_TEXT/);
  compileError('fine scrolling is 0-7', 'scroll x 9', /0 to 7/);
  compileError('columns are 38 or 40', 'columns 39', /38 or 40/);
}
}

// ---------------------------------------------------------------- text (stage 6b)
if (part('text (stage 6b)')) {
screenHas('text variables: set, join, print', 'cls\nname$ = "ADA"\ngreet$ = "HELLO " + name$ + "!"\nprint greet$\nprint name$; " IS "; len(name$); " LONG"', ['HELLO ADA!', 'ADA IS 3 LONG']);
screenHas('left$, right$, mid$', 'cls\nw$ = "COMMODORE"\nprint left$(w$, 3); "/"; right$(w$, 4); "/"; mid$(w$, 4, 3); "/"; mid$(w$, 7); "/"; left$(w$, 0); "/"; right$(w$, 99)', ['COM/DORE/MOD/ORE//COMMODORE']);
screenHas('str$, val, chr$, asc', 'cls\nn = val("  -123XY") + 3\nprint n\na$ = "SCORE " + str$(n * 2) + " " + str$(0) + " " + str$(32767)\nprint a$\nprint chr$(65) + chr$(66); " "; asc("A"); " "; asc("")', ['-120', 'SCORE -240 0 32767', 'AB 65 0']);
screenHas('compare text: = <> < >', 'cls\na$ = "APPLE"\nb$ = "APPLES"\nif a$ = "APPLE" then print "SAME"\nif a$ <> b$ then print "DIFF"\nif a$ < b$ then print "SHORTER FIRST"\nif "B" > "ABC" then print "B AFTER"\nif a$ = b$ then print "WRONG"\nx = (a$ = "APPLE")\nprint x', ['SAME', 'DIFF', 'SHORTER FIRST', 'B AFTER', '-1']);
screenHas('instr finds text', 'cls\nprint instr("HELLO WORLD", "WORLD"), instr("HELLO", "XYZ"), instr("ABC", "A"), instr("ABC", "")', ['7 0 1 1']);
screenHas('a$ = a$ + ... and joining past 80 is cut at 80', 'cls\na$ = "AB"\na$ = "<" + a$ + ">"\nprint a$\nb$ = ""\nfor i = 1 to 30\n  b$ = b$ + "XYZ"\nnext\nprint len(b$)', ['<AB>', '80']);
screenHas('lists of text', 'cls\ndim w$(3)\nw$(0) = "ZERO"\nw$(3) = "THREE"\nfor i = 0 to 3\n  print i; w$(i); "."\nnext\nk = 3\nprint len(w$(k))', ['0ZERO.', '1.', '3THREE.', '5']);
screenHas('text in procedures and functions', 'cls\nfunction shout$(t$)\n  return t$ + "!"\nend function\nprocedure show(t$, n)\n  m$ = t$\n  repeat n\n    print m$;\n  end repeat\n  print\nend procedure\nfunction initials$(a$, b$)\n  return left$(a$, 1) + left$(b$, 1)\nend function\nshow shout$("HI"), 3\nprint initials$("ADA", "LOVELACE") + shout$(initials$("X", "Y"))', ['HI!HI!HI!', 'ALXY!']);
{
  const c = screenHas('choose works with text', 'cls\nfor i = 1 to 6\n  print "<"; choose("ROCK", "PAPER", "SCISSORS"); ">"\nnext', ['READY.']);
  if (c) { const picks = screen(c).split('\n').filter((l) => l.startsWith('<')); check('...each pick is one of the words', picks.length === 6 && picks.every((l) => /^<(ROCK|PAPER|SCISSORS)>$/.test(l)), picks.join(' ')); }
}
{
  // input: type the answers while it waits
  let c: C64 | null = null;
  try {
    const r = compile('cls\ninput "NAME"; n$\ninput "AGE"; age\nprint "HI "; n$; ", NEXT YEAR "; age + 1\ndim a$(2)\ninput a$(1)\nprint "GOT "; a$(1)');
    c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    frames(c, 200); c.typeText('ADA\r'); frames(c, 60); c.typeText('36\r'); frames(c, 60); c.typeText('PIE\r'); frames(c, 80);
    const s = screen(c);
    check('input reads text and numbers (with the question and a ?)', s.includes('NAME? ADA') && s.includes('AGE? 36') && s.includes('HI ADA, NEXT YEAR 37') && s.includes('GOT PIE'), s);
  } catch (e) { check('input', false, e instanceof UBError ? `line ${e.line}: ${e.message}` : String(e)); }
}
compileError('a number into a text variable', 'a$ = 5', /text is needed here/);
compileError('text into a number variable', 'x = "HI"', /holds numbers/);
compileError('joining a number to text', 'a$ = "SCORE " + 5', /str\$\(score\)/);
compileError('text in a sum', 'x = len("AB") + "C"', /./);
compileError('comparing text with a number', 'if "A" = 1 then print 1', /compared with text/);
compileError('text longer than 80', `a$ = "${'X'.repeat(81)}"`, /at most 80/);
compileError('a text parameter given a number', 'procedure p(t$)\nend procedure\np 5', /is text: give it text/);
{
  const r = compile('print n$');
  check('warning for a text variable never set says it is empty', r.warnings.some((w) => /"n\$" is used but never set, so it's always empty/.test(w.message)), JSON.stringify(r.warnings.map((w) => w.message)));
}
}

// ---------------------------------------------------------------- included files (stage 6c)
if (part('included files (stage 6c)')) {
{
  const runFiles = (src: string, files: Map<string, Uint8Array>, n = 80): { c: C64; r: ReturnType<typeof compile> } => {
    const r = compile(src, { files });
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    frames(c, 150 + n);
    return { c, r };
  };
  const hold = '\nforever\nend forever';
  /** a PSID tune: init stores the song number at $C010, play counts frames at $C011; code at `load` */
  const psid = (load: number, size = 16): Uint8Array => {
    const h = new Uint8Array(0x7c);
    h.set([0x50, 0x53, 0x49, 0x44]); h[5] = 2; h[7] = 0x7c;
    h[8] = load >> 8; h[9] = load & 0xff; // load (big-endian)
    h[0x0a] = load >> 8; h[0x0b] = load & 0xff; // init
    h[0x0c] = (load + 4) >> 8; h[0x0d] = (load + 4) & 0xff; // play
    h[0x0f] = 3; h[0x11] = 1; // 3 songs, start 1
    const code = new Uint8Array(size);
    code.set([0x8d, 0x10, 0xc0, 0x60, 0xee, 0x11, 0xc0, 0xa9, 0x00, 0x85, 0xfb, 0x85, 0xfd, 0x60]); // STA $C010 RTS / INC $C011 LDA #0 STA $FB STA $FD RTS
    const out = new Uint8Array(h.length + code.length); out.set(h); out.set(code, h.length);
    return out;
  };
  const tryIt = (name: string, fn: () => void) => { try { fn(); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); } };

  tryIt('include data and map', () => {
    const files = new Map([['t.bin', Uint8Array.from([5, 10, 15, 200])], ['m.bin', Uint8Array.from([1, 2, 3, 4, 5, 6])]]);
    const { c, r } = runFiles('include data "t.bin" as table\ninclude map "m.bin" as level width 3\nfor i = 0 to 3\n  poke $C000 + i, table(i)\nnext\nk = 2\npoke $C004, table(k + 1)\npoke $C005, level(2, 1)\npoke $C006, level(0, 0)\npoke $C007, size of table\npoke $C008, lo(address of table)\npoke $C009, hi(address of table)' + hold, files);
    const at = c.ram[0xc008] + c.ram[0xc009] * 256;
    check('include data: table(i), size of, address of', [...c.ram.slice(0xc000, 0xc005)].join() === '5,10,15,200,200' && c.ram[0xc007] === 4 && c.ram[at] === 5 && at > r.start, [...c.ram.slice(0xc000, 0xc00a)].join());
    check('include map: level(x, y) with a width', c.ram[0xc005] === 6 && c.ram[0xc006] === 1, `${c.ram[0xc005]} ${c.ram[0xc006]}`);
  });

  tryIt('include charset', () => {
    const font = new Uint8Array(2048).map((_, i) => (i * 7) & 0xff);
    const withLoad = new Uint8Array(2050); withLoad.set([0x00, 0x38]); withLoad.set(font, 2);
    const { c, r } = runFiles('include charset "f.bin" as font\ninclude charset "g.64c" as other\npoke $C000, peek($D018)\ncharset upper\npoke $C001, peek($D018)\ncharset other\npoke $C002, peek($D018)' + hold, new Map([['f.bin', font], ['g.64c', withLoad]]));
    const b = r.blobs ?? [];
    check('include charset: placed on a 2 KB boundary the VIC-II can see, switched on, charset upper / name switch', b.length === 2 && b[0].from === 0x3000 && b[1].from === 0x3800 && c.ram[0x3800 + 100] === font[100] && c.ram[0x3000 + 9] === font[9]
      && (c.ram[0xc000] & 0x0e) === 0x0e && (c.ram[0xc001] & 0x0e) === 0x04 && (c.ram[0xc002] & 0x0e) === 0x0c, `${JSON.stringify(b)} ${c.ram[0xc000].toString(16)} ${c.ram[0xc001].toString(16)} ${c.ram[0xc002].toString(16)}`);
  });

  tryIt('show picture', () => {
    const koala = new Uint8Array(10003); koala.set([0x00, 0x60]);
    for (let i = 0; i < 8000; i++) koala[2 + i] = i & 0xff;
    koala.fill(0x12, 2 + 8000, 2 + 9000); koala.fill(0x05, 2 + 9000, 2 + 10000); koala[2 + 10000] = 6;
    const { c, r } = runFiles('include picture "p.koa" as title\nshow picture title\npoke $C000, 1' + hold, new Map([['p.koa', koala]]), 120);
    check('show picture: Koala bitmap, screen and colour copied, multicolour bitmap on, background set', c.ram[0x2000 + 1234] === (1234 & 0xff) && c.ram[0x0400 + 500] === 0x12 && (c.colorRam[500] & 15) === 5 && (c.vic.regs[0x21] & 15) === 6
      && (c.vic.regs[0x11] & 0x20) !== 0 && (c.vic.regs[0x16] & 0x10) !== 0 && c.ram[0xc000] === 1 && !!r.bitmap, `start ${r.start.toString(16)}`);
  });

  tryIt('play music', () => {
    const { c, r } = runFiles('include music "t.sid" as song\nplay music song song 2\nwait frames 50\nstop music\nx = peek($C011)\nwait frames 20\npoke $C012, peek($C011) - x' + hold, new Map([['t.sid', psid(0x1000)]]), 150);
    const plays = c.ram[0xc011];
    check('play music: the tune sits at its address, init gets the song, play runs every frame; stop music stops it', c.ram[0x1000] === 0x8d && c.ram[0xc010] === 1 && plays >= 48 && plays <= 53 && c.ram[0xc012] === 0, `init song ${c.ram[0xc010]} plays ${plays} after stop ${c.ram[0xc012]} start ${r.start.toString(16)}`);
  });

  tryIt('code moves round a tune', () => {
    // a program too big for $080D-$0FFF, with a tune at $1000: the code goes after the tune
    const big = 'include music "t.sid" as song\nplay music song\n' + Array.from({ length: 300 }, (_, i) => `v${i % 40} = ${i} * 3 + v${(i + 1) % 40}`).join('\n') + '\nfor i = 1 to 5\n  wait frame\nnext\npoke $C000, 1\n' + hold;
    const { c, r } = runFiles(big, new Map([['t.sid', psid(0x1000, 4096)]]), 120);
    check('the code finds a free place around a tune at $1000 (and still runs)', r.start >= 0x2000 && c.ram[0x1000] === 0x8d && c.ram[0xc000] === 1 && c.ram[0xc011] > 10, `start ${r.start.toString(16)} end ${r.end.toString(16)}`);
  });

  const files = new Map([['t.sid', psid(0x0400)], ['x.bin', new Uint8Array(3000)], ['p.bin', new Uint8Array(5)]]);
  const err = (name: string, src: string, want: RegExp) => {
    try { compile(src, { files }); check(name, false, 'compiled without an error'); } catch (e) { check(name, e instanceof UBError && want.test(e.message), String((e as Error).message)); }
  };
  err('a tune over the screen is refused', 'include music "t.sid" as song', /must sit in \$0900-\$9FFF/);
  err('a charset of the wrong size', 'include charset "x.bin"', /isn't a character set/);
  err('a picture of the wrong size', 'include picture "p.bin" as p', /isn't a picture I know/);
  err('a missing file', 'include data "nope.bin" as n', /Can't find the file/);
  err('reading outside included data', 'include data "p.bin" as d\nx = d(5)', /outside "d"/);
  err('an include needs a name', 'include data "p.bin"', /Give it a name/);
  err('a map needs its width', 'include map "p.bin" as m', /needs its width/);
  err('showing something that isn\'t a picture', 'include data "p.bin" as d\nshow picture d', /isn't a picture/);
}
}

// ---------------------------------------------------------------- raster interrupts, mouse, paddles (stage 6d)
if (part('raster interrupts, mouse, paddles (stage 6d)')) {
{
  /** compile, start, then run frame by frame with `each(c, frame)` before every frame */
  const runEach = (src: string, n: number, each?: (c: C64, i: number) => void): C64 => {
    const r = compile(src);
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    // devices are plugged in from the start (i = -1 while the program loads)
    for (let i = 0; i < 150; i++) { each?.(c, -1); c.runFrame(); }
    for (let i = 0; i < n; i++) { each?.(c, i); const st = c.runFrame(); if (st) throw new Error('stopped: ' + JSON.stringify(st)); }
    return c;
  };
  const tryIt = (name: string, fn: () => void) => { try { fn(); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); } };
  const peekw = (c: C64, at: number) => c.ram[at] | c.ram[at + 1] << 8;
  const varAt = (src: string, name: string) => compile(src).labels.find((l) => l.name === name)!.addr;

  tryIt('on raster: procedures run once a frame on their lines', () => {
    const src = `
      on raster 60 call top
      on raster 200 call bottom
      wait frames 50
      stop raster
      wait frames 10
      print "DONE"
      forever
      end forever
      procedure top
        shared ta, aline
        ta = ta + 1
        aline = raster
        border C_RED
      end procedure
      procedure bottom
        shared tb
        tb = tb + 1
        border C_BLUE
      end procedure`;
    const c = runEach(src, 80);
    const ta = peekw(c, varAt(src, 'ta')), tb = peekw(c, varAt(src, 'tb')), line = peekw(c, varAt(src, 'aline'));
    check('on raster: procedures run once a frame on their lines', screen(c).includes('DONE') && ta >= 48 && ta <= 53 && tb >= 48 && tb <= 53 && line >= 60 && line < 70,
      `ta ${ta} tb ${tb} line ${line}\n${screen(c)}`);
  });

  tryIt('a split: the border colour changes part way down', () => {
    const src = `
      on raster 150 call lower
      on raster 30 call upper
      forever
      end forever
      procedure upper
        border C_RED
      end procedure
      procedure lower
        border C_CYAN
      end procedure`;
    // the border register at a few lines of one frame (beam position from the VIC)
    const r = compile(src);
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    frames(c, 200);
    const seen = new Map<number, number>();
    for (let n = 0; n < 200000 && seen.size < 3; n++) {
      c.runCycles(63);
      const y = c.vic.raster;
      if ((y === 100 || y === 220 || y === 10) && !seen.has(y)) seen.set(y, c.vic.regs[0x20] & 15);
    }
    check('a split: the border colour changes part way down', seen.get(100) === 2 && seen.get(220) === 3 && seen.get(10) === 3, JSON.stringify([...seen]));
  });

  tryIt('on raster inside a raster procedure moves its line', () => {
    const src = `
      y = 60
      on raster y call bar
      wait frames 40
      print "Y"; y
      forever
      end forever
      procedure bar
        shared y, seen
        seen = raster
        y = y + 2
        if y > 220 then y = 60
        on raster y call bar
      end procedure`;
    const c = runEach(src, 60);
    const seen = peekw(c, varAt(src, 'seen'));
    check('on raster inside a raster procedure moves its line', /Y1\d\d/.test(screen(c)) && seen >= 60 && seen <= 230, `seen ${seen}\n${screen(c)}`);
  });

  tryIt('a raster procedure can start another just below its own line', () => {
    const src = `
      on raster 90 call first
      wait frames 50
      print "DONE"
      forever
      end forever
      procedure first
        shared x
        for i = 1 to 20
          x = x + i * 3
        next
        on raster 92 call second
      end procedure
      procedure second
        shared n2
        n2 = n2 + 1
      end procedure`;
    const c = runEach(src, 70);
    const n2 = peekw(c, varAt(src, 'n2'));
    check('a raster procedure can start another just below its own line', screen(c).includes('DONE') && n2 >= 48, `second ran ${n2} times\n${screen(c)}`);
  });

  tryIt('sprites and raster procedures together', () => {
    const src = `
      sprite on(0)
      move sprite 0 to 200, 100 speed 2
      on raster 100 call flash
      wait sprite 0
      print "ARRIVED"; sprite x(0)
      forever
      end forever
      procedure flash
        shared n
        n = n + 1
        background n and 15
      end procedure`;
    const c = runEach(src, 150);
    check('sprites and raster procedures together', screen(c).includes('ARRIVED200'), screen(c));
  });

  tryIt('the mouse follows the 1351', () => {
    const src = `
      for i = 1 to 60
        wait frames 1
      next
      print "X"; mouse x; "Y"; mouse y
      forever
      end forever`;
    const c = runEach(src, 90, (c, i) => {
      c.mousePort = 1;
      if (i >= 10 && i < 20) { c.mouseX += 5; c.mouseY += 3; }
    });
    check('the mouse follows the 1351', screen(c).includes('X210Y70'), screen(c));
  });

  tryIt('the mouse stays on the screen, port 2', () => {
    const src = `
      mouse port 2
      for i = 1 to 60
        wait frames 1
      next
      print "X"; mouse x; "Y"; mouse y
      forever
      end forever`;
    const c = runEach(src, 90, (c, i) => {
      c.mousePort = 2;
      if (i >= 5 && i < 20) { c.mouseX = (c.mouseX + 25) & 0xffff; c.mouseY = (c.mouseY + 20) & 0xffff; }
    });
    check('the mouse stays on the screen, port 2', screen(c).includes('X319Y0'), screen(c));
  });

  tryIt('mouse buttons', () => {
    const src = `
      repeat
      until mouse left button
      print "LEFT"
      repeat
      until mouse right button
      print "RIGHT"
      forever
      end forever`;
    const c = runEach(src, 60, (c, i) => { c.mousePort = 1; c.joy1 = i >= 10 && i < 20 ? 16 : i >= 30 && i < 40 ? 1 : 0; });
    check('mouse buttons', screen(c).includes('LEFT') && screen(c).includes('RIGHT'), screen(c));
  });

  tryIt('paddles and their buttons', () => {
    const src = `
      wait frames 40
      print "A"; paddle(1); "B"; paddle(2)
      repeat
      until paddle fire(2)
      print "FIRE"
      print "C"; paddle(3)
      forever
      end forever`;
    const c = runEach(src, 100, (c, i) => { c.paddlePort = 1; c.paddleA = 77; c.paddleB = 200; c.joy1 = i >= 60 && i < 70 ? 8 : 0; });
    const sc = screen(c);
    check('paddles and their buttons', sc.includes('A77B200') && sc.includes('FIRE') && sc.includes('C255'), sc);
  });

  tryIt('paddle reads keep interrupts on', () => {
    // port 2 has to settle every time (the key scan picks port 1 again): the wait mustn't hold up a raster procedure
    const src = `
      worst = 0
      on raster 100 call r
      wait frames 2
      for i = 1 to 300
        p = paddle(3) + paddle(4)
      next
      print "W"; worst; "P"; paddle(3)
      forever
      end forever
      procedure r
        shared worst
        l = raster
        if l - 100 > worst then worst = l - 100
      end procedure`;
    const c = runEach(src, 160, (c) => { c.paddlePort = 2; c.paddleA = 91; c.paddleB = 12; });
    const sc = screen(c);
    const m = /W\s*(-?\d+)\s*P\s*(\d+)/.exec(sc);
    check('paddle reads keep interrupts on (a raster procedure stays within 6 lines, was 22; the value is right)', !!m && Number(m[1]) <= 6 && m[2] === '91', sc);
  });

  const err = (name: string, src: string, want: RegExp) => compileError(name, src, want);
  const proc = (body: string) => `on raster 100 call r\nforever\nend forever\nprocedure r\n${body}\nend procedure`;
  err('a raster procedure can\'t print', proc('print "HI"'), /can't print/);
  err('a raster procedure can\'t wait', proc('wait frames 1'), /can't wait/);
  err('a raster procedure can\'t use text', proc('a$ = "X"'), /can't use text/);
  err('a raster procedure can\'t draw', proc('plot 1, 1'), /can't draw/);
  err('a raster procedure can\'t make sounds', proc('sound pickup'), /can't make sounds/);
  err('on raster needs a procedure', 'on raster 100 call f\nfunction f()\nreturn 1\nend function', /is a function/);
  err('on raster: no parameters', 'on raster 100 call p\nprocedure p(a)\nborder a\nend procedure', /has parameters/);
  err('on raster: a procedure that isn\'t there', 'on raster 100 call nope', /no procedure called "nope"/);
  err('on raster: lines up to 250', 'on raster 251 call p\nprocedure p\nborder 1\nend procedure', /0 to 250/);
  err('a raster procedure can\'t be called by the program too', 'on raster 100 call p\ncall p\nprocedure p\nborder 1\nend procedure', /can't call it too/);
  err('what a raster procedure calls can\'t be called by the program too', 'on raster 100 call p\ncall q\nprocedure p\ncall q\nend procedure\nprocedure q\nborder 1\nend procedure', /from a raster procedure and from the rest/);
  err('up to 8 raster procedures', Array.from({ length: 9 }, (_, i) => `on raster ${i * 10} call p${i}`).join('\n') + '\n' + Array.from({ length: 9 }, (_, i) => `procedure p${i}\nborder ${i}\nend procedure`).join('\n'), /Up to 8/);
  err('stop raster: only raster procedures', 'stop raster p\nprocedure p\nborder 1\nend procedure', /never runs on a raster line/);
  err('paddles are 1 to 4', 'x = paddle(5)', /Paddles are 1 to 4/);
  err('the mouse port is 1 or 2', 'mouse port 3', /mouse port is 1 or 2/);
}
}

// ---------------------------------------------------------------- disk, Ultimate, debugging (stage 6e)
if (part('disk, Ultimate, debugging (stage 6e)')) {
{
  const tryIt = (name: string, fn: () => void) => { try { fn(); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); } };
  /** run until `until` shows on the screen (or `max` frames), with the machine set up first */
  const runCfg = (src: string, cfg: Partial<MachineConfig>, until: string, max: number, setup?: (c: C64) => void): { c: C64; r: ReturnType<typeof compile> } => {
    const r = compile(src);
    const c = new C64(); c.loadRoms(roms); c.applyConfig(cfg); c.hardReset(); c.updateTraps();
    setup?.(c);
    attachMedia(c, 't.prg', r.prg, true);
    for (let i = 0; i < max && !(i > 150 && screen(c).includes(until)); i++) { const st = c.runFrame(); if (st) throw new Error('stopped: ' + JSON.stringify(st)); }
    return { c, r };
  };
  const diskProgram = `
    dim a(4)
    for i = 0 to 4
      a(i) = i * 11
    next
    save "nums" from address of a length size of a
    print "E"; disk error
    if file exists("nums") then print "YES"
    if not file exists("nope") then print "NO"
    load "nope"
    print "X"; disk error
    dim b(4)
    load "nums" to address of b
    print "B"; b(3)
    print disk message$
    directory
    print "END"`;
  for (const trueDrive of [false, true]) {
    if (trueDrive && !roms.dos1541) continue;
    const what = trueDrive ? 'the emulated 1541' : 'the fast virtual drive';
    tryIt(`disk: save, file exists, load, disk error, directory (${what})`, () => {
      const { c } = runCfg(diskProgram, { trueDrive, driveEnabled: true }, 'END', trueDrive ? 50 * 90 : 400, (c) => c.insertDisk(D64.blank('TESTDISK', 'T1').data, 't.d64'));
      const sc = screen(c);
      const ok = ['E0', 'YES', 'NO', 'X62', 'B33', '00, OK', 'TESTDISK', 'NUMS', 'END'].every((w) => sc.includes(w));
      check(`disk: save, file exists, load, disk error, directory (${what})`, ok, sc);
    });
  }
  tryIt('disk: save with a pattern in a text variable deletes no other file', () => {
    const { c } = runCfg('n$ = "HI*"\nsave n$ from 1024 length 10\nif file exists("hia") then print "GOTA"\nif file exists("hib") then print "GOTB"\nprint "END"', { trueDrive: false, driveEnabled: true }, 'END', 400, (c) => {
      const d = D64.blank('TESTDISK', 'T1');
      for (const nm of ['HIA', 'HIB']) d.writeFile(new TextEncoder().encode(nm), new Uint8Array([1, 8, 7]));
      c.insertDisk(d.data, 't.d64');
    });
    const sc = screen(c);
    check('disk: save with a pattern in a text variable deletes no other file (no scratch)', sc.includes('GOTA') && sc.includes('GOTB') && sc.includes('END'), sc);
  });
  tryIt('disk: no drive gives disk error 5', () => {
    const { c } = runCfg('disk device 9\nprint "E"; disk error\nprint disk message$\nprint "END"', { trueDrive: false }, 'END', 300);
    check('disk: no drive gives disk error 5', screen(c).includes('E5') && screen(c).includes('NO DRIVE'), screen(c));
  });

  tryIt('speed and badlines on an Ultimate 64', () => {
    const { c } = runCfg('speed 48\nbadlines off\nprint "END"', { turboControl: 'registers' }, 'END', 300);
    check('speed and badlines on an Ultimate 64', c.cpuMhz === 48 && !c.badlineStalls, `mhz ${c.cpuMhz} stalls ${c.badlineStalls}`);
  });
  tryIt('speed rounds down to a speed the Ultimate has', () => {
    const { c } = runCfg('speed 30\nprint "END"', { turboControl: 'registers' }, 'END', 300);
    check('speed rounds down to a speed the Ultimate has', c.cpuMhz === 24, `mhz ${c.cpuMhz}`);
  });
  tryIt('reu size, store, fetch and swap', () => {
    const src = `
      print "S"; reu size
      for i = 0 to 9
        poke $C000 + i, i + 100
      next
      reu store $C000 to 3, 100 length 10
      reu fetch 3, 100 to $C100 length 10
      poke $C200, 7
      reu swap $C200 with 3, 100 length 1
      print "F"; peek($C105); "W"; peek($C200)
      print "END"`;
    const { c } = runCfg(src, { reuSize: 512 }, 'END', 300);
    const reu = (c as unknown as { reu: { ram: Uint8Array } }).reu.ram;
    check('reu size, store, fetch and swap', screen(c).includes('S8') && screen(c).includes('F105W100') && reu[3 * 65536 + 100] === 7 && reu[3 * 65536 + 101] === 101, screen(c));
  });
  tryIt('reu size is 0 without one, 256 banks for 16 MB', () => {
    const a = runCfg('print "S"; reu size\nprint "END"', {}, 'END', 300).c;
    const b = runCfg('print "S"; reu size\nprint "END"', { reuSize: 16384 }, 'END', 300).c;
    check('reu size is 0 without one, 256 banks for 16 MB', screen(a).includes('S0') && screen(b).includes('S256'), screen(a) + '\n' + screen(b));
  });
  tryIt('is ultimate', () => {
    const src = 'if is ultimate then print "U64" else print "C64"\nprint "END"';
    const a = runCfg(src, {}, 'END', 300).c;
    const b = runCfg(src, { uci: true }, 'END', 300).c;
    check('is ultimate', screen(a).includes('C64') && screen(b).includes('U64'), screen(a) + '\n' + screen(b));
  });

  tryIt('breakpoint, watch and debug print', () => {
    const src = `
      score = 5
      watch score, a(2)
      dim a(3)
      breakpoint
      border 1
      name$ = "ZED"
      for i = 1 to 3
        debug print "i="; i; " score "; score * i, name$
      next
      print "END"`;
    const r = compile(src);
    const line6 = r.lineMap.find((m) => m.line === 6)!.addr;
    const okBp = r.breakpoints?.length === 1 && r.breakpoints[0].addr === line6 && r.breakpoints[0].line === 5;
    const score = r.labels.find((l) => l.name === 'score')!.addr;
    const arr = r.labels.find((l) => l.name === 'a()')!.addr;
    const okWatch = r.watches?.length === 2 && r.watches[0].addr === score && r.watches[1].addr === arr + 4 && r.watches[1].name === 'a(2)';
    // run it with the log point the editor would set
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    const lines: string[] = [];
    let vals: string[] = [];
    const d = r.debug!;
    const bp = c.addBreakpoint('exec', d.at);
    bp.log = () => {
      const it = d.items[c.cpu.y];
      const ax = c.cpu.a | c.cpu.x << 8;
      if (it.kind === 'num') vals.push(String(ax > 32767 ? ax - 65536 : ax));
      else if (it.kind === 'text') vals.push(String.fromCharCode(...c.ram.subarray(ax + 1, ax + 1 + c.ram[ax])));
      else { let k = 0; lines.push(d.sites[it.site].parts.map((p) => ('text' in p ? p.text : vals[k++])).join('')); vals = []; }
    };
    attachMedia(c, 't.prg', r.prg, true);
    frames(c, 200);
    check('breakpoint, watch and debug print', okBp && okWatch && lines.join('|') === 'i=1 score 5 ZED|i=2 score 10 ZED|i=3 score 15 ZED' && screen(c).includes('END'),
      JSON.stringify({ okBp, okWatch, lines, bps: r.breakpoints, w: r.watches }));
  });

  const err = (name: string, src: string, want: RegExp) => compileError(name, src, want);
  err('save needs from and length', 'save "x" 1024', /"from"/);
  {
    const r = compile('procedure bar\n  t = 49152\n  sys t\nend procedure\na = 49152\non raster 100 call bar\nsys a\nforever : wait frame : end forever');
    const names = r.labels.map((l) => l.name);
    check('sys: a raster procedure has its own jump (an interrupt can\'t change the main program\'s target)', names.includes('sys') && names.includes('sysi'), names.filter((n) => n.startsWith('sys')).join());
  }
  err('save refuses a pattern name', 'save "hi*" from 1024 length 10', /delete other files/);
  err('load needs a text name', 'load 5', /text is needed/);
  err('drives are 8 to 30', 'disk device 4', /8 to 30/);
  err('speeds are 1 to 64 MHz', 'speed 100', /1 to 64 MHz/);
  err('REU banks are 0 to 255', 'reu store 1024 to 300, 0 length 10', /0 to 255/);
  err('watch needs fixed places in a list', 'dim a(3)\nwatch a(i)', /fixed places/);
  err('a raster procedure can\'t use the disk', 'on raster 100 call r\nforever\nend forever\nprocedure r\nload "x"\nend procedure', /can't use the disk/);
}
}

// ---------------------------------------------------------------- samples and Ultimate commands (stage 6f)
if (part('samples and Ultimate commands (stage 6f)')) {
{
  const tryIt = (name: string, fn: () => void) => { try { fn(); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); } };
  /** a WAV file: 16-bit (or 8-bit) PCM, mono or stereo */
  const wav = (samples: number[], rate: number, bits = 16, chans = 1): Uint8Array => {
    const bps = bits / 8, body = samples.length * bps;
    const b = new Uint8Array(44 + body), v = new DataView(b.buffer);
    const put = (o: number, t: string) => [...t].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
    put(0, 'RIFF'); v.setUint32(4, 36 + body, true); put(8, 'WAVE'); put(12, 'fmt '); v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); v.setUint16(22, chans, true); v.setUint32(24, rate, true); v.setUint32(28, rate * bps * chans, true);
    v.setUint16(32, bps * chans, true); v.setUint16(34, bits, true); put(36, 'data'); v.setUint32(40, body, true);
    samples.forEach((x, i) => { if (bits === 8) b[44 + i] = Math.round(x * 127) + 128; else v.setInt16(44 + i * 2, Math.round(x * 32767), true); });
    return b;
  };
  const tone = (n: number, period: number) => Array.from({ length: n }, (_, i) => Math.sin(i * 2 * Math.PI / period) * 0.8);
  const runF = (src: string, files: Map<string, Uint8Array>, cfg: Partial<MachineConfig>, until: string, setup?: (c: C64) => void) => {
    const r = compile(src, { files });
    const c = new C64(); c.loadRoms(roms); c.applyConfig(cfg); c.hardReset(); c.updateTraps();
    setup?.(c);
    attachMedia(c, 't.prg', r.prg, true);
    for (let i = 0; i < 400 && !(i > 150 && screen(c).includes(until)); i++) { const st = c.runFrame(); if (st) throw new Error('stopped: ' + JSON.stringify(st)); }
    return c;
  };
  const ult = { ultimateAudio: true, reuSize: 512, uci: true };

  tryIt('decodeSample: 16-bit, 8-bit, stereo, resampling, raw', () => {
    const a = decodeSample(wav([0.5, -0.5, 1, -1], 8000), undefined);
    const b = decodeSample(wav([0.5, -0.5], 8000, 8), undefined);
    const st = decodeSample(wav([1, 0, -1, 0], 22050, 16, 2), undefined);
    const rs = decodeSample(wav(tone(1000, 50), 16000), 8000);
    const raw = decodeSample(Uint8Array.from([1, 255, 128]), undefined);
    const bad = decodeSample(new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]), undefined);
    const ok = typeof a !== 'string' && [...a.bytes].join() === '64,193,127,129' && a.rate === 8000
      && typeof b !== 'string' && b.bytes[0] === 64 && b.bytes[1] === 193
      && typeof st !== 'string' && st.bytes.length === 2 && st.bytes[0] === 63 && st.bytes[1] === 193 && st.rate === 22050
      && typeof rs !== 'string' && rs.bytes.length === 500 && rs.rate === 8000
      && typeof raw !== 'string' && [...raw.bytes].join() === '1,255,129' && raw.rate === 8000
      && typeof bad === 'string';
    check('decodeSample: 16-bit, 8-bit, stereo, resampling, raw', ok, JSON.stringify({ a, b, st, rs: typeof rs === 'string' ? rs : rs.bytes.length, raw, bad }));
  });

  tryIt('play sample: into the REU, then on its channel with volume, pan, rate and loop', () => {
    const files = new Map([['a.wav', wav(tone(800, 20), 8000)], ['b.wav', wav(tone(300, 30), 11025)]]);
    const src = 'include sample "a.wav" as hit\ninclude sample "b.wav" as zap\nplay sample zap channel 3 volume 40 pan 2 loop\nplay sample hit\nprint "END"\nforever\nend forever';
    const c = runF(src, files, ult, 'END');
    const reu = (c as unknown as { reu: { ram: Uint8Array } }).reu.ram;
    const a = decodeSample(files.get('a.wav')!, undefined) as { bytes: Uint8Array }, b = decodeSample(files.get('b.wav')!, undefined) as { bytes: Uint8Array };
    const inReu = a.bytes.every((x, i) => reu[i] === x) && b.bytes.every((x, i) => reu[800 + i] === x);
    const z = c.sampler.ch[2], h = c.sampler.ch[0];
    const ok = inReu && z.active && z.volume === 40 && z.pan === 2 && z.start === 0x01000000 + 800 && z.length === 300 && z.rate === sampleDivider(11025) && (z.ctrl & 3) === 3
      && h.length === 800 && h.volume === 32 && h.pan === 8 && h.rate === sampleDivider(8000) && (h.ctrl & 2) === 0 && c.ultimateUse.audio;
    check('play sample: into the REU, then on its channel with volume, pan, rate and loop', ok,
      JSON.stringify({ inReu, z: { ...z, value: 0 }, h: { start: h.start, length: h.length, rate: h.rate, ctrl: h.ctrl } }));
  });

  tryIt('play sample: channels go round, a rate in a variable, stop sample by name, channel and all', () => {
    const files = new Map([['a.wav', wav(tone(20000, 40), 8000)]]);
    const src = `include sample "a.wav" as hum
      r = 4000
      play sample hum
      play sample hum rate r
      play sample hum channel 5
      poke $C000, 0
      stop sample hum
      print "MARKA"
      wait frames 2
      play sample hum channel 6
      play sample hum channel 7
      stop sample 6
      print "MARKB"
      wait frames 2
      stop samples
      print "END"
      forever
      end forever`;
    const seen: Record<string, string> = {};
    const c = runF(src, files, ult, 'END', (c) => {
      const old = c.runFrame.bind(c);
      c.runFrame = () => {
        const st = old();
        const act = c.sampler.ch.map((x) => (x.active ? 1 : 0)).join('');
        const sc = screen(c);
        if (sc.includes('MARKA') && !seen.a) seen.a = act;
        if (sc.includes('MARKB') && !seen.b) seen.b = act;
        return st;
      };
    });
    const ok = c.sampler.ch[1].rate === 1561 && seen.a === '0000000' && seen.b === '0000001' && c.sampler.ch.every((x) => !x.active);
    check('play sample: channels go round, a rate in a variable, stop sample by name, channel and all', ok, JSON.stringify({ rate: c.sampler.ch[1].rate, seen }));
  });

  tryIt('play sample without Ultimate Audio: nothing happens (the REU is left alone)', () => {
    const files = new Map([['a.wav', wav(tone(100, 10), 8000)]]);
    const c = runF('include sample "a.wav" as s\npoke $C000, 77\nplay sample s channel 1 volume 63\nprint "P"; peek($C000)\nprint "END"', files, { reuSize: 512 }, 'END');
    check('play sample without Ultimate Audio: nothing happens (the REU is left alone)', screen(c).includes('P77') && c.sampler.ch.every((x) => !x.active) && c.ultimateUse.audio, screen(c));
  });

  tryIt('ultimate command: reply, status, error, reply size, reply bytes', () => {
    const src = 'ultimate command 4, 1\nprint ultimate reply$\nprint ultimate status$\nprint "E"; ultimate error; "S"; ultimate reply size; "B"; ultimate reply(0); "X"; ultimate reply(200)\nultimate command 1, $F0, "HI"\nprint "R"; ultimate reply(1); ultimate reply(2); ultimate reply(3); ultimate reply size\nultimate command 4, $99\nprint "F"; ultimate error; ultimate status$\nprint "END"';
    const c = runF(src, new Map(), ult, 'END');
    const sc = screen(c);
    check('ultimate command: reply, status, error, reply size, reply bytes',
      ['C64EMUL8R ULTIMATE CONTROL V1.0', '00,OK', 'E0S31B67X0', 'R24072734', 'F21', 'UNKNOWN COMMAND', 'END'].every((w) => sc.includes(w)), sc);
  });

  tryIt('ultimate command with no command interface: error 255', () => {
    const c = runF('ultimate command 4, 1\nprint "E"; ultimate error\nprint ultimate status$\nprint "END"', new Map(), {}, 'END');
    check('ultimate command with no command interface: error 255', screen(c).includes('E255') && screen(c).includes('NO COMMAND INTERFACE'), screen(c));
  });

  tryIt('ultimate setting, lights, model$', () => {
    const src = 'n = 7\nultimate setting "LED Strip Settings", "Strip Intensity", n * 3\nprint "E"; ultimate error\nultimate setting "User Interface Settings", "Item", "Mixed Case"\n'
      + 'ultimate lights "green"\nprint "F"; ultimate error\nultimate lights "Rainbow Sparkle"\nprint ultimate model$\nprint "END"';
    const c = runF(src, new Map(), ult, 'END', (x) => x.uci.setFs(new MemoryUciFs()));
    const g = (k: string) => c.uci.loadedSettings.get(k);
    check('ultimate setting, lights, model$', screen(c).includes('E0') && screen(c).includes('F0') && screen(c).includes('C64EMUL8R')
      && g('LED Strip Settings/Strip Intensity') === '21' && g('User Interface Settings/Item') === 'Mixed Case' && g('LED Strip Settings/Fixed Color') === 'Green'
      && g('Keyboard Lighting/LedStrip Mode') === 'Rainbow Sparkle', JSON.stringify([...c.uci.loadedSettings]) + screen(c));
  });
  tryIt('palette colour and palette reset; ultimate time$', () => {
    let after: number[] | null = null;
    const src = 'palette colour(C_BLUE) = 1, 2, 250\nprint "P"; ultimate error\nwait frames 2\npalette reset\nprint ultimate time$\nprint "END"';
    const c = runF(src, new Map(), ult, 'END', (c) => {
      c.uci.now = () => new Date(2026, 11, 18, 9, 5, 7);
      c.uci.onPalette = (p) => { if (p) after = p.slice(); };
    });
    const pal = after as number[] | null;
    check('palette colour and palette reset; ultimate time$', !!pal && pal[18] === 1 && pal[19] === 2 && pal[20] === 250 && c.uci.palette === null
      && screen(c).includes('P0') && screen(c).includes('2026/12/18 09:05:07'), JSON.stringify(pal) + '\n' + screen(c));
  });

  tryIt('review fixes: a procedure called palette, stop sample with 0 in a variable, a command too long, no audio flag from a peek', () => {
    const files = new Map([['a.wav', wav(tone(20000, 40), 8000)]]);
    const src = `include sample "a.wav" as hum
      x = peek($DF20)
      palette 3
      play sample hum channel 2
      n = 0
      stop sample n
      ultimate command 1, $F0, "${'X'.repeat(80)}", "${'Y'.repeat(80)}", "${'Z'.repeat(80)}", "${'W'.repeat(20)}"
      print "E"; ultimate error
      print "END"
      forever
      end forever
      procedure palette(c)
        print "P"; c
      end procedure`;
    const c = runF(src, files, ult, 'END');
    const plain = runF('x = peek($DF20) + peek($DF21)\nprint "END"', new Map(), { reuSize: 512 }, 'END');
    const sc = screen(c);
    check('review fixes: a procedure called palette, stop sample with 0 in a variable, a command too long, no audio flag from a peek',
      sc.includes('P3') && c.sampler.ch[1].active && sc.includes('E252') && !plain.ultimateUse.audio, JSON.stringify({ ch2: c.sampler.ch[1].active, audio: plain.ultimateUse.audio }) + '\n' + sc);
  });

  tryIt('a command the interface never finishes times out after seconds, even at 48 MHz', () => {
    const r = compile('speed 48\nultimate command 4, 1\nprint "E"; ultimate error\nprint "END"');
    const c = new C64(); c.loadRoms(roms); c.applyConfig({ uci: true, turboControl: 'registers' }); c.hardReset(); c.updateTraps();
    const read = c.uci.read.bind(c.uci);
    c.uci.read = (addr: number) => ((addr & 3) === 0 ? 0x10 : read(addr)); // busy for ever
    attachMedia(c, 't.prg', r.prg, true);
    let at = -1;
    for (let i = 0; i < 1200 && at < 0; i++) { c.runFrame(); if (i > 150 && screen(c).includes('END')) at = i; }
    const sc = screen(c);
    check('a command the interface never finishes times out after seconds, even at 48 MHz', at > 150 + 400 && sc.includes('E254'), `ended at frame ${at}\n${sc}`);
  });

  const err = (name: string, src: string, want: RegExp, files?: Map<string, Uint8Array>) => {
    try { compile(src, { files }); check(name, false, 'compiled without an error'); }
    catch (e) { check(name, e instanceof UBError && want.test(e.message), String(e)); }
  };
  const one = new Map([['a.wav', wav(tone(100, 10), 8000)], ['big.wav', wav(tone(50000, 10), 8000)], ['x.wav', new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69])]]);
  err('sample channels are 1 to 7', 'include sample "a.wav" as s\nplay sample s channel 8', /channels go from 1 to 7/, one);
  err('sample volumes are 0 to 63', 'include sample "a.wav" as s\nplay sample s volume 64', /volumes/, one);
  err('pans are 0 to 15', 'include sample "a.wav" as s\nplay sample s pan 16', /Pans/, one);
  err('play sample needs an included sample', 'play sample nope', /no sample called "nope"/, one);
  err('a sample that is too big', 'include sample "big.wav" as s', /up to 40000 fit/, one);
  err('a file that is not a sound', 'include sample "x.wav" as s', /isn't a WAV file/, one);
  err('stop sample: channels 1 to 7', 'stop sample 9', /1 to 7/);
  err('play sample options', 'include sample "a.wav" as s\nplay sample s louder', /channel n, volume v/, one);
  err('ultimate lights: no such colour', 'ultimate lights "Beige"', /have no "Beige".*Lemon-Lime/);
  err('ultimate setting wants quotes', 'ultimate setting a, "b", 1', /in quotes/);
  err('ultimate setting with a text variable', 'v$ = "X"\nultimate setting "a", "b", v$', /no small letters/);
  err('command bytes are 0 to 255', 'ultimate command 4, 300', /0 to 255/);
  err('palette without colour or reset is a procedure call', 'palette 1, 2', /Unknown command "palette"/);
  err('ultimate reply$ is text', 'poke 1024, ultimate reply$', /is text/);
  err('a raster procedure can\'t play samples', 'include sample "a.wav" as s\non raster 100 call r\nforever\nend forever\nprocedure r\nplay sample s\nend procedure', /can't play samples/, one);
  err('a raster procedure can\'t send Ultimate commands', 'on raster 100 call r\nforever\nend forever\nprocedure r\npalette reset\nend procedure', /can't send Ultimate commands/);
  err('ultimate time$ inside an ultimate command', 'ultimate command 1, $F0, ultimate time$', /keep it in a text variable first/);
  err('an MP3 file is not a sample', 'include sample "x.mp3" as s', /is an MP3 file/, new Map([['x.mp3', Uint8Array.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0])]]));
  err('raw sample bytes need a raw name', 'include sample "x.dat" as s', /need a name ending/, new Map([['x.dat', Uint8Array.from([1, 2, 3])]]));
  err('an empty WAV with a rate', 'include sample "e.wav" as s rate 8000', /has no sound/, new Map([['e.wav', wav([], 8000)]]));
  tryIt('reu store to bank 0 warns when there are samples', () => {
    const r = compile('include sample "a.wav" as s\nreu store 1024 to 0, 0 length 10\nreu store 1024 to 1, 0 length 10', { files: one });
    check('reu store to bank 0 warns when there are samples', r.warnings.length === 1 && /bank 0/.test(r.warnings[0].message) && r.warnings[0].line === 2, r.warnings.map((w) => w.message).join('; '));
  });
}
}

// ---------------------------------------------------------------- fixes after the review of 6d-6f
if (part('fixes after the review of 6d-6f')) {
{
  const tryIt = (name: string, fn: () => void) => { try { fn(); } catch (e) { check(name, false, e instanceof UBError ? `line ${e.line}:${e.col} ${e.message}` : String(e)); } };
  /** compile, start, run `n` frames after the start; `each` runs before every frame */
  const runN = (src: string, n: number, each?: (c: C64, i: number) => void) => {
    const r = compile(src);
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    for (let i = 0; i < 150 + n; i++) { each?.(c, i - 150); const st = c.runFrame(); if (st) throw new Error('stopped: ' + JSON.stringify(st)); }
    return { c, r };
  };

  tryIt('a raster procedure moving itself down runs once a frame and the frame work goes on', () => {
    for (const step of [1, 4, 12]) {
      const src = `y = 60
        on raster y call bar
        forever
          poke $C000, timer
          poke $C001, n
        end forever
        procedure bar
          shared n, y
          n = n + 1
          y = y + ${step}
          if y > 200 then y = 60
          on raster y call bar
        end procedure`;
      const { c } = runN(src, 100);
      const t0 = c.ram[0xc000], n0 = c.ram[0xc001];
      frames(c, 50);
      const dt = (c.ram[0xc000] - t0) & 0xff, dn = (c.ram[0xc001] - n0) & 0xff;
      check(`a raster procedure moving itself down ${step} a frame runs once a frame and the frame work goes on`, dt >= 58 && dt <= 62 && dn >= 48 && dn <= 52, `timer +${dt}, calls +${dn} in 50 frames`);
    }
  });

  tryIt('on raster again and again from the program loses no interrupts', () => {
    const src = `on raster 100 call bar
      forever
        on raster 100 call bar
        poke $C000, timer
        poke $C001, n
      end forever
      procedure bar
        shared n
        n = n + 1
      end procedure`;
    const { c } = runN(src, 60);
    const t0 = c.ram[0xc000], n0 = c.ram[0xc001];
    frames(c, 50);
    const dt = (c.ram[0xc000] - t0) & 0xff, dn = (c.ram[0xc001] - n0) & 0xff;
    check('on raster again and again from the program loses no interrupts', dt >= 58 && dt <= 62 && dn >= 48 && dn <= 52, `timer +${dt}, calls +${dn} in 50 frames`);
  });

  tryIt('a worked-out raster line past 255 is the bottom line', () => {
    const src = `y = 300
      on raster y call p
      forever
      end forever
      procedure p
        poke $C000, peek($D012)
      end procedure`;
    const { c } = runN(src, 30);
    check('a worked-out raster line past 255 is the bottom line', c.ram[0xc000] >= 250 && c.ram[0xc000] <= 252, `ran at line ${c.ram[0xc000]}`);
  });

  tryIt('a log point runs once per visit, even when an interrupt comes just then', () => {
    const src = `n = 0
      forever
        call p
      end forever
      procedure p
        shared n
        n = n + 1
      end procedure`;
    const r = compile(src);
    const at = r.labels.find((l) => l.name === 'p')?.addr;
    const nv = r.labels.find((l) => l.name === 'n')!.addr;
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    let logs = 0;
    attachMedia(c, 't.prg', r.prg, true);
    frames(c, 150);
    if (at === undefined) throw new Error('no label for p');
    const bp = c.addBreakpoint('exec', at);
    bp.log = () => { logs++; };
    const n0 = c.ram[nv] | (c.ram[nv + 1] << 8);
    frames(c, 100);
    const n1 = c.ram[nv] | (c.ram[nv + 1] << 8);
    const calls = (n1 - n0) & 0xffff;
    check('a log point runs once per visit, even when an interrupt comes just then', Math.abs(logs - calls) <= 1, `log points ${logs}, calls ${calls}`);
  });

  const err = (name: string, src: string, want: RegExp) => compileError(name, src, want);
  const proc = (body: string) => `on raster 100 call r\nforever\nend forever\nprocedure r\n${body}\nend procedure`;
  err('a raster procedure can\'t fill', proc('fill 0, 0, 1, 1, 81, 1'), /can't use fill/);
  err('a raster procedure can\'t change the mode', proc('mode M_BITMAP'), /can't change the mode/);
  err('a raster procedure can\'t goto', 'label top\n' + proc('goto top'), /can't use goto/);
  err('wait raster in a raster procedure says wait', proc('wait raster 100'), /can't wait/);

  // the fast virtual drive, through BASIC (what the true 1541 gives)
  const basicDisk = (name: string, prog: string, want: string[]) => tryIt(`fast drive: ${name}`, () => {
    const c = new C64(); c.loadRoms(roms); c.applyConfig({ trueDrive: false }); c.hardReset(); c.updateTraps();
    const d = D64.blank('TESTDISK', 'T1');
    const t = (x: string) => Uint8Array.from([...x].map((ch) => ch.charCodeAt(0)));
    d.writeFile(t('T'), Uint8Array.from([1, 8, 65, 66, 67, 13, 68, 69, 70, 13]));
    d.writeFile(t('S'), t('HELLO\rWORLD\r'), 1);
    c.insertDisk(d.data, 't.d64');
    frames(c, 150);
    for (const l of prog.split('\n')) { c.typeText(l + '\n'); frames(c, 4 + (l.length >> 2)); }
    c.typeText('\x93RUN\n');
    for (let i = 0; i < 400 && !screen(c).includes('DONE'); i++) frames(c, 1);
    const sc = screen(c);
    check(`fast drive: ${name}`, want.every((w) => sc.includes(w)) && !/\?[A-Z ]+ERROR/.test(sc), sc);
  });
  // (BASIC lines up to 80 characters; the programs print DO;NE at the end, which their listing doesn't show)
  basicDisk('GET# reads the bytes', '10 OPEN 2,8,2,"T":FOR I=1 TO 6:GET#2,A$\n20 PRINT ASC(A$+CHR$(0));:NEXT:CLOSE 2\n30 PRINT "DO";"NE"', [' 1  8  65  66  67  13']);
  basicDisk('the command channel gives each message once', '10 OPEN 15,8,15:OPEN 2,8,2,"NOPE"\n20 INPUT#15,E,E$:PRINT "A";E;E$\n30 INPUT#15,E,E$:PRINT "B";E;E$\n40 CLOSE 2:CLOSE 15:PRINT "DO";"NE"', ['A 62 FILE NOT FOUND', 'B 0 OK']);
  basicDisk('PRINT# writes a file, INPUT# reads it', '10 OPEN 2,8,2,"W,S,W":PRINT#2,"HI":CLOSE 2\n20 OPEN 2,8,2,"W":INPUT#2,A$:CLOSE 2\n30 PRINT "GOT ";A$:PRINT "DO";"NE"', ['GOT HI']);
  basicDisk('PRINT#15 commands', '10 OPEN 15,8,15:PRINT#15,"R0:NEW=S"\n20 INPUT#15,E,E$:PRINT E;E$\n30 OPEN 2,8,2,"NEW":INPUT#2,A$:PRINT A$\n40 CLOSE 2:CLOSE 15:PRINT "DO";"NE"', [' 0 OK', 'HELLO']);
  basicDisk('a file left open, then CLR, then another device', '10 OPEN 1,8,2,"S"\n20 CLR:OPEN 1,3:PRINT#1,"SCREEN OK":CLOSE 1\n30 PRINT "DO";"NE"', ['SCREEN OK']);
  basicDisk('a file that is there already', '10 OPEN 2,8,2,"S,S,W":OPEN 15,8,15\n20 INPUT#15,E,E$:PRINT E;E$\n30 CLOSE 2:CLOSE 15:PRINT "DO";"NE"', [' 63 FILE EXISTS']);
}
}

// ---------------------------------------------------------------- fixes and additions of 0.4.42
if (part('fixes and additions of 0.4.42')) {
{
  const on = (name: string, lines: string, want: string[], n = 60) => screenHas(name, 'cls\n' + lines, want, n);
  on('a text function used inside its own values', `
    function join$(a$, b$)
      return a$ + b$
    end function
    function tag$(a$, n)
      return a$ + str$(n)
    end function
    function size(a$)
      return len(tag$("QQQQ", 1))
    end function
    print join$("A", join$("B", "C"))
    print tag$("X", size("L"))`, ['ABC', 'X5']);
  on('for up to 32767 and down to -32768 ends', `
    for i = 32765 to 32767 : print i : next
    for i = -32767 to -32768 step -1 : print i : next
    print "DONE"`, ['32767\n-32767\n-32768\nDONE']);
  on('random with a random lower end stays in range', `
    for i = 1 to 500
      x = random(rnd(9), 9)
      if x > 9 or x < 0 then b = b + 1
    next
    print "BAD "; b
    b = 0`, ['BAD 0'], 250);
  on('shifts of 16 and more', 'a = 1000 : n = 17\nprint 1000 << 17; ","; 1000 >> 17; ","; -5 >> 20; ","; a << n; ","; a >> n; ","; -a >> n', ['0,0,-1,0,0,-1']);
  {
    const c = run('screen at $0c00\nbackground 6\npen 1\nmode M_BITMAP\nforever\nend forever', 60);
    check('bitmap colours go to the screen\'s own place (screen at)', c.ram[0xc00] === 0x16 && c.ram[0xc00 + 999] === 0x16, `${c.ram[0xc00]} ${c.ram[0xc00 + 999]}`);
    const d = run('sprite on(0)\ngosub red\nlabel red\nborder 2\nreturn', 60);
    check('return with no gosub ends the program and gives the interrupt back', (d.ram[0x314] | (d.ram[0x315] << 8)) === 0xea31, (d.ram[0x314] | (d.ram[0x315] << 8)).toString(16));
  }
  check('goto out of a procedure warns', /runs out of stack/.test(compile('label x\nprocedure p()\ngoto x\nend procedure\np').warnings.map((w) => w.message).join()), '');

  on('data, read, restore, data left', `
    while data left
      read a$, b
      print a$; b
    end while
    restore two
    read a$, c, c
    print a$; "END"; c
    dim q(3)
    restore
    read a$, q(2)
    print q(2)
    end
    data "ONE", -1
    label two
    data "TWO", 2 * 300`, ['ONE-1\nTWO600\nTWOEND0\n-1']);
  on('shuffle keeps every value, and place 0 with from 1', `
    dim c(52), t$(2)
    for i = 0 to 52 : c(i) = i : next
    shuffle c from 1 to 52
    for i = 1 to 52
      s = s + c(i) * c(i)
      if c(i) <> i then m = m + 1
    next
    t$(0) = "A" : t$(1) = "B" : t$(2) = "C"
    shuffle t$
    print s; ","; c(0); ","; m > 30; ","; asc(t$(0)) + asc(t$(1)) + asc(t$(2))
    s = 0 : m = 0`, ['-17306,0,-1,198'], 200);
  on('sqr of 0 to 300 and the ends', `
    for i = 0 to 300
      r = sqr(i)
      if r * r > i or (r + 1) * (r + 1) <= i then b = b + 1
    next
    print b; ","; sqr(32767); ","; sqr(-4)
    b = 0`, ['0,181,0'], 200);
  {
    // every degree against the real thing
    const c = run('dim s(400), d(400)\nfor a = 0 to 400\n  s(a) = sin(a - 20, 1000)\n  d(a) = cos(a - 20, 160)\nnext\nborder 5\nforever\nend forever', 400);
    const r = compile('dim s(400), d(400)\nfor a = 0 to 400\n  s(a) = sin(a - 20, 1000)\n  d(a) = cos(a - 20, 160)\nnext\nborder 5\nforever\nend forever');
    const at = (n: string) => r.labels.find((l) => l.name === n + '()')!.addr;
    const v = (n: string, i: number) => ((c.ram[at(n) + i * 2] | (c.ram[at(n) + i * 2 + 1] << 8)) << 16) >> 16;
    let worst = 0;
    for (let i = 0; i <= 400; i++) {
      worst = Math.max(worst, Math.abs(v('s', i) - 1000 * Math.sin((i - 20) * Math.PI / 180)) / 1000, Math.abs(v('d', i) - 160 * Math.cos((i - 20) * Math.PI / 180)) / 160);
    }
    check('sin and cos within half a percent (0.7 of a pixel at 160)', (c.vic.regs[0x20] & 15) === 5 && worst < 0.005, `worst ${worst}`);
  }
  on('distance and limit', 'print distance(0, 0, 3, 4); ","; distance(0, 0, 100, 100); ","; limit(500, 0, 296); ","; limit(-5, 0, 9); ","; limit(4, 0, 9)', ['5,141,296,0,4']);
  on('a program\'s own names go before the new words', `
    function distance(a)
      return a * 2
    end function
    procedure swap(a)
      print "MINE"; a
    end procedure
    dim sin(5)
    sin(3) = 9 : data = 5 : read = 1 : draw = 2 : centre = 4
    print distance(4); sin(3); data; read + draw
    swap 7
    print centre; "C"`, ['8953\nMINE7\n4C']);
  on('byref: numbers, text and list places', `
    dim a(5), z$(3)
    a(3) = 10 : z$(1) = "HI" : i = 3
    add 5, a(i), z$(1)
    print a(3); z$(1)
    inside
    procedure add(n, byref x, byref t$)
      x = x + n
      t$ = t$ + "!"
    end procedure
    procedure inside
      v = 5 : w$ = "IN"
      add 1, v, w$
      print v; w$
    end procedure`, ['15HI!\n6IN!']);
  on('asm: labels, constants, variables, lists, data, procedures', `
    const c = 5
    count = 3
    total = 0
    dim l(3)
    asm
        ldx #c          ; five
      loop: inc total
        dex
        bne loop
        lda #<1234
        sta l+2
        lda #>1234      // the high half
        sta l+3
        lda #'A'
        jsr $ffd2
        lda msg
        jsr $ffd2
        jmp done
      msg: .byte 66, "X", $0d
        .word loop
      done:
        jsr hey
    end asm
    print total; ","; l(1); ","; count
    procedure hey()
      print "HEY"
    end procedure`, ['ABHEY\n5,1234,3']);
  // a file with Windows line ends: the comments in asm and sprite define blocks still go
  {
    const src = 'cls\ncount = 3\nsprite define 13\n  ####  // four\nend define\nasm\n  inc count          ; the BASIC variable\n  lsr count          // halved\nend asm\nsprite shape(0) = 13\nsprite on(0)\nprint count';
    screenHas('asm comments with Windows line ends', src.replace(/\n/g, '\r\n'), ['2']);
    let same = false, why = 'different bytes';
    try { same = Buffer.compare(Buffer.from(compile(src).prg), Buffer.from(compile(src.replace(/\n/g, '\r\n')).prg)) === 0; } catch (e) { why = String(e); }
    check('Windows line ends make the same program', same, why);
  }
  // longer texts: joining, cutting, comparing and lists at 0, 80, 81 and 255 characters
  on('text size 255', `
    text size 255
    dim a$(4)
    a$(1) = repeat$("A", 80) : a$(2) = repeat$("B", 81) : a$(3) = repeat$("C", 254) + "Z" : a$(4) = "END"
    print len(a$(0)); ","; len(a$(1)); ","; len(a$(2)); ","; len(a$(3))
    b$ = a$(1) + a$(2) : print len(b$); mid$(b$, 80, 2)
    b$ = b$ + a$(3) : print len(b$); right$(b$, 1)
    i = 3 : c$ = a$(i) : print len(c$); right$(c$, 2); left$(c$, 1); a$(4)
    print len(left$(c$, 200)); ","; len(right$(c$, 255)); ","; len(mid$(c$, 255, 9)); ","; instr(c$, "Z")
    if c$ = a$(3) then print "SAME"
    d$ = left$(c$, 254) + "Y" : if d$ < c$ then print "LESS"
    e$ = twice$(a$(2)) : print len(e$); ","; len(digits$(7, 255)); ","; len(a$(0) + "")
    read f$ : read n : print len(f$); ","; n
    data "${'D'.repeat(253)}", 77
    function twice$(t$)
      return t$ + t$
    end function`, ['0,80,81,255\n161AB\n255C\n255CZCEND\n200,255,1,255\nSAME\nLESS\n162,255,0\n253,77'], 200);
  on('texts stay at 80 characters without text size', 'a$ = repeat$("A", 90)\nb$ = a$ + "B"\nprint len(a$); ","; len(b$); right$(b$, 1)', ['80,80A']);
  {
    const c = run('text size 255\ncls\na$ = repeat$("X", 254) + "!"\nprint a$; "."', 90);
    const row = [...c.ram.slice(0x400, 0x500)];
    check('a text of 255 characters prints whole', row.slice(0, 254).every((v) => v === 24) && row[254] === 33 && row[255] === 46, row.slice(250).join());
  }
  compileError('text size out of range', 'text size 300\nprint 1', /80 to 255/, 1);
  compileError('a type before a variable', 'text name$ = "A"', /don't need a type/, 1);
  compileError('text size twice', 'text size 100\ntext size 200', /already set/, 2);
  compileError('a long text without text size', `a$ = "${'A'.repeat(81)}"`, /text size 255/, 1);
  compileError('a data text that is too long', `text size 255\ndata "${'A'.repeat(254)}"\nread a$`, /at most 253/, 2);
  compileError('a text list too big at 255', 'text size 255\ndim a$(100)', /each text takes 256/, 2);
  on('text and size still work as names', 'text = 3\nsize = 4\nprint text * size', ['12']);
  on('swap, increase, decrease, pokew, digits$, repeat$, joy x', `
    dim a(3), b(4)
    b(4) = 2 : a(1) = 5 : x = 1 : y = 2 : n$ = "A" : m$ = "B" : q = 49160
    increase a(1)
    increase a(1) by b(4) * 2
    decrease b(4)
    swap x, y
    swap a(1), x
    swap n$, m$
    print x; ","; y; ","; a(1); ","; b(4); ","; n$; m$
    pokew 49152, 513
    pokew q, 1000
    print peek(49152); peek(49153); ","; peekw(q)
    print digits$(42, 6); " "; digits$(-7, 4); " "; repeat$("AB", 3); "."
    print joy x(2); joy y(1)`, ['10,1,2,1,BA', '12,1000', '000042 -007 ABABAB.\n00']);
  on('print centre, case ranges, select with text, wait 0.1 seconds, stop', `
    print centre 12, "SCORE "; 42
    y = 1 : n$ = "B"
    print at 0, 0, ""
    select y
      case 5 to 9
        print "NO"
      case -3 to 1
        print "RANGE"
    end select
    select n$
      case "A"
        print "NO"
      case "C", "B"
        print "TEXT"
    end select
    wait 0.1 seconds
    stop
    print "NOT THIS"`, ['RANGE\nTEXT\n', '                SCORE 42\n']);
  {
    const c = run('cls\ncharset lower\nprint "Hello World"', 60);
    check('charset lower keeps capitals and small letters as typed', [...c.ram.slice(0x400, 0x40b)].join() === '72,5,12,12,15,32,87,15,18,12,4', [...c.ram.slice(0x400, 0x40b)].join());
  }
  on('copy (up, down, over itself), fill memory and fill off the edges', `
    for i = 0 to 599 : poke 49152 + i, i : next
    copy 49152 to 49153 length 599
    for i = 1 to 599 : if peek(49152 + i) <> lo(i - 1) then b = b + 1
    next
    copy 49153 to 49152 length 599
    for i = 0 to 598 : if peek(49152 + i) <> lo(i) then b = b + 1
    next
    fill memory at 49152 length 513 with 7
    print "BAD "; b; ","; peek(49152); peek(49664); ","; peek(49665)
    fill -3, 20, 10, 99, 1, 2
    fill 38, 3, 9, 2, 1, 2
    print char(6, 24); char(7, 24); char(39, 4); charcolour(6, 20)
    b = 0`, ['BAD 0,77,1', '13212'], 300);
  for (const mode of ['M_BITMAP', 'M_MULTICOLOUR_BITMAP']) {
    // whole bytes at a time gives the same pixels and colours as one at a time
    const draw = (s: string) => run(`background 0\nmode ${mode}\npen 3\n${s}\nborder 5\nforever\nend forever`, 700);
    const fast = draw('filled box 13, 7 to 97, 30\npen 4\nfilled box 40, 20 to 47, 50');
    const slow = draw('for y = 7 to 30 : for x = 13 to 97 : plot x, y : next : next\npen 4\nfor y = 20 to 50 : for x = 40 to 47 : plot x, y : next : next');
    const same = (a: number, b: number) => fast.ram.slice(a, b).every((v, i) => v === slow.ram[a + i]);
    check(`filled box is the same as plotting it (${mode})`, (slow.vic.regs[0x20] & 15) === 5 && same(0x2000, 0x3f40) && same(0x400, 0x7e8), `finished ${slow.vic.regs[0x20] & 15}`);
  }
  {
    const c = run('mode M_BITMAP\nfilled circle 160, 100, 20\ndraw text 8, 8, "A"; 1\ndraw text 0, 184, "A" size 2\nfilled circle 0, 0, 30\nfilled circle 319, 199, 30\nborder 5\nforever\nend forever', 200);
    const px = (x: number, y: number) => (c.ram[0x2000 + (y >> 3) * 320 + (x & ~7) + (y & 7)] >> (7 - (x & 7))) & 1;
    let area = 0;
    for (let y = 75; y < 125; y++) for (let x = 130; x < 190; x++) area += px(x, y);
    check('filled circle is solid and round', px(160, 100) === 1 && px(140, 100) === 1 && px(180, 100) === 1 && px(139, 100) === 0 && px(160, 80) === 1 && Math.abs(area - Math.PI * 20.5 * 20.5) < 40, `area ${area}`);
    const glyph = [...roms.chargen.subarray(8, 16)];
    let big = true;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (px(x, 184 + y) !== ((glyph[y >> 1] >> (7 - (x >> 1))) & 1)) big = false;
    check('draw text: the C64\'s own letters, twice the size', big && (c.vic.regs[0x20] & 15) === 5, '');
  }
  compileError('asm: not an instruction', 'asm\n  lda #1\n  ldq #2\nend asm', /"ldq" isn't a 6502 instruction/, 3);
  compileError('asm: a branch to nowhere', 'asm\n  bne nowhere\nend asm', /no label "nowhere"/, 2);
  compileError('asm: a branch too far', 'asm\nl:\n' + '  sta $d020\n'.repeat(50) + '  jmp l\n  bne l\nend asm', /too far/, 54);
  compileError('asm: too big for a byte', 'asm\n  lda #300\nend asm', /doesn't fit in a byte/, 2);
  compileError('asm: no end', 'asm\n  lda #1', /missing its "end asm"/);
  compileError('byref needs a variable', 'procedure p(byref x)\nx = 1\nend procedure\np 5', /needs a variable/);
  compileError('byref on a function', 'function f(byref x)\nreturn 1\nend function\nprint f(a)', /for procedures/);
  compileError('read with no data', 'read a', /no data in this program/);
  compileError('swap of a number and a text', 'swap a, b$', /two numbers or two texts/);
  compileError('a range the wrong way round', 'select 3\ncase 9 to 5\nprint 1\nend select', /case 5 to 9/);
  compileError('read in a raster procedure', 'on raster 100 call p\ndata 1\nprocedure p\nread a\nend procedure', /can't read data/);
}
}

if (part('coming from C64 BASIC')) {
  // the old side, typed into the C64's own BASIC
  const typed = (lines: string): string => {
    const c = new C64();
    c.loadRoms(roms); c.hardReset(); c.updateTraps();
    frames(c, 150);
    c.typeText('\x93' + lines + '\n');
    frames(c, 60 + lines.length * 8);
    return screen(c);
  };
  for (const g of FROM_GROUPS) for (const r of g.rows) {
    const name = r.now.split('\n')[0];
    const src = (r.pre ?? '') + r.now + (/then$/.test(r.now) ? ' end' : '');
    let err = '';
    try { compile(src); } catch (e) { err = (e as Error).message; }
    check(`coming from C64 BASIC: ${name} compiles`, !err, err);
    if (r.see) check(`coming from C64 BASIC: ${name} has a page`, CATALOGUE.some((e) => e.name === r.see), r.see);
    if (!r.out) continue;
    const has = (s: string) => s.split('\n').some((l) => l === r.out);
    const old = typed('10 ' + r.old + '\nRUN');
    check(`coming from C64 BASIC: ${r.old} shows ${r.out}`, has(old), old);
    screenHas(`coming from C64 BASIC: ${name} shows ${r.out}`, 'cls\n' + src, [r.out]);
  }
  // old habits get told what to write instead
  const habits: [string, RegExp][] = [
    ['get a$', /wait key/], ['if x then get a$', /wait key/], ['on x goto 10, 20', /select x/], ['on x gosub 10', /select x/], ['def fn a(x) = x * 2', /function name/], ['clr', /cls/],
    ['open 1,8,2,"A"', /load "NAME"/], ['close 1', /load "NAME"/], ['print#1, "A"', /load "NAME"/], ['? "HI"', /Write print/], ['print 2 ^ 3', /no power sign/], ['print int(5)', /isn't needed/],
    ['print tab(5); "X"', /print at/], ['print spc(5); "X"', /repeat/], ['print fre(0)', /under the program/], ['print usr(1)', /sys address/], ['x = log(2)', /whole/], ['i% = 3', /leave it out/],
    ['goto 100', /label again/], ['gosub 100', /gosub again/], ['goto100', /label again/], ['if x = 1 then 100', /after then/], ['load "A",8,1', /Leave out the ,8/], ['input a, b', /second input/], ['list', /directory/],
  ];
  for (const [src, want] of habits) compileError(`old habit: ${src}`, src, want, 1);
  const warned = (src: string, want: RegExp) => { const w = compile(src).warnings.map((x) => x.message); check(`old habit: ${src}`, w.some((m) => want.test(m)), JSON.stringify(w)); };
  warned('print rnd(1)', /random\(1, 6\)/); warned('print ti', /timer/); warned('print ti$', /timer/);
  check('rnd(6) has no warning', !compile('print rnd(6)').warnings.length);
  screenHas('old words still work as your own names', 'cls\nget 5, 6\nopen = 3\nti = 4\nprint open + ti; int(2)\nprocedure get(a, b)\nprint a; b\nend procedure\nfunction int(x)\nreturn x * 2\nend function', ['56', '74']);
  compileError('a mistake after an old word is still its own', 'get 1\nprint )\nprocedure get(a)\nend procedure', /Expected|Didn't expect/, 2);

  // the differences the page lists: in C64 BASIC, then here
  const both = (name: string, old: string, was: string, now: string, is: string) => {
    const s = typed(old);
    check(`${name}, C64 BASIC`, s.split('\n').some((l) => l === was), s);
    const n = screen(run('cls\n' + now));
    check(`${name}, EMUL8R BASIC`, n.split('\n').some((l) => l === is), n);
  };
  both('spaces round numbers', 'S=10:PRINT "SCORE";S;"."', 'SCORE 10 .', 's = 10\nprint "SCORE"; s; "."', 'SCORE10.');
  both('for from 5 to 1', '10 FOR I=5 TO 1:PRINT "RAN":NEXT:PRINT "END"\nRUN', 'RAN', 'for i = 5 to 1\nprint "RAN"\nnext\nprint "END"', 'END');
  both('long names', '10 PLAYER=1:PLANET=2:PRINT PLAYER\nRUN', ' 2', 'player = 1\nplanet = 2\nprint player', '1');
  both('a name with OR inside', '10 SCORE=1\nRUN', '?SYNTAX  ERROR IN 10', 'score = 1\nprint score', '1');
  both('dividing', 'PRINT 7/2', ' 3.5', 'print 7 / 2', '3');
  both('past the end', 'PRINT 32767+1', ' 32768', 'x = 32767\nx = x + 1\nprint x', '-32768');
}

if (part('assembler files')) {
  const enc = (t: string) => new TextEncoder().encode(t);
  const files = new Map([['a.asm', enc('* = $C000\nadd: clc\n adc total\n sta total\n txa\n adc total+1\n sta total+1\n rts\nshow: jmp say\nplay: sta $c100\n stx $c101\n sty $c102\n rts')],
    ['b.asm', enc('hello: ldx #0\n- lda text,x\n beq +\n jsr $ffd2\n inx\n bne -\n+ inc list+2\n jmp show\ntext: .null "FROM A FILE"\nzp: lda #7\n sta $fb\n sta $57\n rts')]]);
  const c = boot(`cls
    dim list(3)
    total = 1000
    include asm "a.asm"
    include asm "b.asm"
    add 500
    hello
    print "T"; total; "L"; list(1)
    call play(1, 2, 3)
    print peek($c100); peek($c101); peek($c102)
    asm
        lda #5
        ldx #0
        jsr add
    end asm
    print "N"; total; "A"; address of add
    on raster 100 call r
    n = 0
    for i = 1 to 400
      n = n + i * 2 - i
    next
    print "SUM"; n
    procedure say
      print "/BASIC"
    end procedure
    procedure r
      zp
    end procedure`, files);
  frames(c, 120);
  const s = screen(c);
  for (const want of ['FROM A FILE/BASIC', 'T1500L1', '123', 'N1505A-16384', `SUM${(80200 << 16) >> 16}`]) check(`assembler files: ${want}`, s.includes(want), s);
}

if (part('fixes and additions of 0.4.61')) {
  // a constant can't be given another value, whichever way it's tried
  const no = /"lives" is a constant \(const lives = 3\), so it can't change/;
  for (const line of ['lives = 4', 'increase lives', 'decrease lives by 2', 'for lives = 1 to 3\nnext', 'input lives', 'read lives\ndata 1', 'a = 1\nswap a, lives', 'procedure p(lives)\nend procedure']) {
    compileError(`const can't change: ${line.split('\n').pop()}`, `const lives = 3\n${line}`, no);
  }
  compileError('a second const with another value', 'const lives = 3\nprint lives\nconst lives = 5', /already a constant with the value 3/, 3);
  screenHas('const: the same value twice is fine, and it can be watched', 'const lives = 3\nconst lives = 3\nwatch lives\nprint "L"; lives', ['L3']);
  // timer, tunes and frame rate on both video standards
  const at = (src: string, video: 'PAL' | 'NTSC', secs: number, files?: Map<string, Uint8Array>) => {
    const c = new C64();
    c.applyConfig({ video }); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 'test.prg', compile(src, { files }).prg, true);
    untilReady(c, 400);
    const get = () => c.ram[0xa2] + 256 * c.ram[0xa1], t = get(), n = c.ram[0xc002];
    frames(c, Math.round(secs * (video === 'PAL' ? 985248 / 19656 : 1022727 / 17095)));
    return { ticks: get() - t, calls: (c.ram[0xc002] - n) & 0xff, c };
  };
  // a tune that counts how often it's played
  const tune = (ntsc: boolean) => {
    const d = new Uint8Array(0x7c + 10);
    d.set([0x50, 0x53, 0x49, 0x44, 0, 2, 0, 0x7c, 0x10, 0, 0x10, 0, 0x10, 6, 0, 1, 0, 1]);
    d[0x77] = ntsc ? 8 : 4;
    d.set([0xa9, 0, 0x8d, 2, 0xc0, 0x60, 0xee, 2, 0xc0, 0x60], 0x7c);
    return new Map([['t.sid', d]]);
  };
  const go = 'poke 49152, 1\nforever\nend forever', play = `include music "t.sid" as t\nplay music t\n${go}`;
  for (const v of ['PAL', 'NTSC'] as const) {
    for (const [what, src] of [['alone', ''], ['with sprites', 'sprite on(0)\n'], ['with sound', 'sound zap\n']]) {
      const { ticks } = at(`${src}reset timer\n${go}`, v, 5);
      check(`timer counts 60 a second on ${v}, ${what}`, Math.abs(ticks - 300) <= 3, `${ticks} in 5 seconds`);
    }
    const { calls } = at(play, v, 4, tune(false));
    check(`a PAL tune plays 50 times a second on ${v}`, Math.abs(calls - 200) <= 2, `${calls} in 4 seconds`);
    const { c } = at(`poke 49155, frame rate\n${go}`, v, 0.1);
    check(`frame rate on ${v}`, c.ram[0xc003] === (v === 'PAL' ? 50 : 60), String(c.ram[0xc003]));
  }
  const { calls } = at(play, 'NTSC', 4, tune(true));
  check('an NTSC tune plays every frame on NTSC', Math.abs(calls - 240) <= 2, `${calls} in 4 seconds`);
}

if (part('option explicit, dim and the compile report (0.4.70)')) {
  const X = 'option explicit\n';
  screenHas('dim declares plain variables with first values', 'dim score = 40, name$ = "ADA", x, a(3)\na(1) = 2\nprint name$; score + a(1) + x', ['ADA42']);
  screenHas('dim without a first value does not reset', 'dim x\nfor i = 1 to 3\ndim y\ny = y + 2\nnext\nprint "Y"; y', ['Y6']);
  screenHas('dim in a procedure makes its own', 'x = 5\nprocedure p\ndim x = 9\nprint "P"; x\nend procedure\np\nprint "M"; x', ['P9', 'M5']);
  screenHas('option explicit: a program with everything declared', `const top = 3\n${X}dim total, i, t$\nprocedure add(n)\nshared total\ndim twice = n * 2\nincrease total by twice\nend procedure\nfor i = 1 to top\nadd i\nnext\nt$ = "SUM"\nprint t$; total`, ['SUM12']);
  screenHas('option explicit: a procedure above the dims, library commands, asm', `${X}procedure show\nprint "N"; n\nend procedure\ndim n = 7\nfill 0, 20, 3, 1, 42, 1\nasm\ninc n\nend asm\nshow`, ['N8', '***']);
  compileError('explicit: misspelt when set', `${X}dim score\nscroe = 1`, /"scroe" has no dim.*Did you mean score\?/, 3);
  compileError('explicit: misspelt when read', `${X}dim score\nprint scroe`, /"scroe" has no dim/, 3);
  compileError('explicit: text', `${X}n$ = "A"`, /"n\$" has no dim.*Add dim n\$/, 2);
  compileError('explicit: a loop variable', `${X}for i = 1 to 2\nnext`, /"i" has no dim/, 2);
  compileError('explicit: read, input, increase', `${X}increase i`, /"i" has no dim/, 2);
  compileError('explicit: used before its dim', `${X}x = 1\ndim x`, /before its dim/, 2);
  compileError('explicit: in a procedure', `${X}procedure p\nz = 1\nend procedure\np`, /"z" has no dim/, 3);
  compileError('explicit: the main program\'s variable set in a procedure', `${X}dim z\nprocedure p\nz = 1\nend procedure\np`, /add shared z/, 4);
  compileError('explicit: shared without a dim', `${X}procedure p\nshared z\nz = 1\nend procedure\np`, /"z" has no dim in the main program/, 3);
  compileError('explicit: in asm', `${X}asm\nlda zz\nend asm`, /"zz" has no dim/, 3);
  compileError('explicit: a colour without C_', `${X}border red`, /C_RED/, 2);
  compileError('two dims', 'dim x\ndim x', /already has a dim/, 2);
  compileError('dim of a parameter', 'procedure p(x)\ndim x\nend procedure\np 1', /already a parameter/, 2);
  compileError('a list and a variable', 'dim x(3)\ndim x', /list and a variable/, 2);
  compileError('dim of a shared variable', 'procedure p\nshared x\ndim x\nend procedure\np', /shared with the main program/, 3);
  compileError('dim with a type', 'dim x as integer', /don't need a type/);
  compileError('another option', 'option base 1', /only option is option explicit/);
  check('option is still a name', !compile('option = 4\nprint option').warnings.length);
  const proj = (...t: string[]): Project => ({ name: 'p', start: 0, scripts: t.map((text, i) => ({ name: `s${i}`, text })) });
  const fails = (p: Project): UBError | null => { try { compileProject(p); return null; } catch (e) { return e as UBError; } };
  check('project: a dim in another script counts', !fails(proj(`${X}print hp`, 'dim hp, mp')), fails(proj(`${X}print hp`, 'dim hp, mp'))?.message);
  const f1 = fails(proj(`${X}print 1`, 'procedure p\nhq = 1\nend procedure'));
  check('project: explicit covers every script', f1?.script === 1 && f1.line === 2 && /"hq" has no dim/.test(f1.message), f1?.message);
  check('project: other scripts can\'t give first values', /Only the start script/.test(fails(proj('print 1', 'dim hp = 3'))?.message ?? ''));

  // the report against the program itself
  const src = 'dim used = 1, idle, words$\ndim list(9), spare(4)\nlonely = 5\nprocedure hello(n)\ndim own = n\nprint own; list(1)\nend procedure\nfunction never(a)\nreturn a + 1\nend function\nprocedure onlynever\nx = never(2)\nend procedure\nhello used';
  const r = compileProject(proj(src), { report: true }), d = r.report!;
  const v = (n: string) => d.vars.find((x) => x.name === n), p = (n: string) => d.parts.find((x) => x.name === n);
  check('report: the pieces follow each other and make up the code', d.parts.every((x, i) => i === 0 || x.from >= d.parts[i - 1].to) && d.parts[0].from === r.start && d.parts[d.parts.length - 1].to === r.codeEnd, JSON.stringify([r.start, r.codeEnd, d.parts]));
  check('report: variables add up', d.vars.reduce((n, x) => n + x.size, 0) + d.work === r.end - r.codeEnd, JSON.stringify([d.work, r.end - r.codeEnd, d.vars]));
  check('report: sizes', v('used')?.size === 2 && v('words$')?.size === 81 && v('list(9)')?.size === 20 && v('own')?.owner === 'hello');
  check('report: addresses are the program\'s', r.labels.some((l) => l.name === 'used' && l.addr === v('used')!.from) && r.labels.some((l) => l.name === 'hello' && l.addr === p('hello')!.from));
  check('report: what is not used', v('idle')?.unused === 'never used' && v('words$')?.unused === 'never used' && v('spare(4)')?.unused === 'never used' && v('lonely')?.unused === 'set but never read'
    && !v('used')?.unused && !v('list(9)')?.unused && !v('own')?.unused && !v('n')?.unused, JSON.stringify(d.vars));
  check('report: procedures never called, also through each other', p('never')!.unused === true && p('onlynever')!.unused === true && p('hello')!.unused === false);
  const plain = compileProject(proj(src));
  check('the report changes nothing in the program', Buffer.from(plain.prg).equals(Buffer.from(r.prg)) && !plain.report);
  const u = compileProject(proj('asm\nlda seen\nend asm\nseen = 1\nswap a, b\nfor i = 1 to 3\nnext\non raster 100 call bars\nprocedure bars\nborder 1\nend procedure\nspeed 4'), { report: true }).report!;
  check('report: machine code, swap, loops and raster count as use', !u.vars.some((x) => x.unused) && !u.parts.some((x) => x.unused) && u.ultimate.join() === 'speed', JSON.stringify(u));
  const about = { name: 'game', path: 'C:/x/game.ub', date: new Date(2026, 0, 2, 3, 4, 5), version: '9.9', errors: [], warnings: [] };
  const text = compileReport(r, about);
  check('report: the text', ['game', 'C:/x/game.ub', '2 January 2026, 03:04:05', 'C64EMUL8R 9.9', 'any C64', 'onlynever', 'option explicit'].every((t) => text.includes(t)), text);
  check('report: a second SID is said', /second SID chip/.test(compileReport(compileProject(proj('voice note(4) = "C4"'), { report: true }), about)));
  check('report: a program with a mistake', /NOT compiled/.test(compileReport(null, { ...about, errors: ['Line 1: x'] })));
  // every example: the pieces add up there too
  const dir = 'examples/emul8r-basic', bad: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ub'))) {
    const t = readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n'), e = compile(t, { files: filesOf(t, dir), report: true }), q = e.report!;
    const vs = q.vars.reduce((n, x) => n + x.size, 0) + q.work, gap = e.end - e.codeEnd - (e.sprites && e.sprites.from >= e.codeEnd && e.sprites.to <= e.end ? e.sprites.to - e.codeEnd : 0);
    if (q.parts.some((x, i) => i > 0 && x.from < q.parts[i - 1].to) || (vs !== gap && !e.sprites)) bad.push(`${f}: ${vs} ${gap}`);
  }
  check('report: adds up for the examples', !bad.length, bad.join('\n'));
  // what the Limits page says
  let deep = 'p1\npoke 49152, 77\nforever\nend forever\n';
  for (let i = 1; i <= 100; i++) deep += `procedure p${i}\n${i < 100 ? `p${i + 1}` : 'wait frames 5'}\nend procedure\n`;
  check('limits: procedures 100 deep', run(deep, 60).ram[49152] === 77);
  let nest = '';
  for (let i = 0; i < 40; i++) nest += `for a${i} = 1 to 1\nif 1 then\n`;
  check('limits: blocks 80 deep', run(nest + 'poke 49152, 55\n' + 'end if\nnext\n'.repeat(40)).ram[49152] === 55);
  compileError('limits: a text list too big', 'dim t$(303)\nprint t$(1)', /make it smaller/);
  check('limits: the biggest text list', compile('dim t$(302)\nprint t$(1)').end > 0);
}

if (part('text on a bitmap (0.4.70)')) {
  const koala = new Uint8Array(10003), files = new Map([['p.koa', koala]]);
  const lines = (src: string) => compile('include picture "p.koa" as pic\n' + src, { files }).warnings.filter((w) => /shows a bitmap/.test(w.message)).map((w) => w.line - 1).join();
  const warns = (what: string, src: string, want: string) => { const got = lines(src); check(`text on a bitmap: ${what}`, got === want, `lines "${got}", not "${want}"`); };
  warns('print after show picture and bitmap clear', 'show picture pic\nwait key\nbitmap clear\nprint "SCORE"', '4');
  warns('print at, input, cls, directory', 'mode M_BITMAP\nprint at 0, 0, "A"\ninput n\ncls\ndirectory\nprint n', '2,3,4,5,6');
  warns('none after mode M_TEXT, before the picture, or with draw text', 'print "A"\nshow picture pic\ndraw text 0, 0, "B"\nmode M_TEXT\nprint "C"', '');
  warns('in a loop and a procedure', 'mode M_BITMAP\nforever\nscore\nwait frame\nend forever\nprocedure score\nprint "S"\nend procedure', '7');
  warns('a procedure that shows the picture', 'title\nprint "S"\nprocedure title\nshow picture pic\nend procedure', '2');
  warns('a procedure that goes back to text', 'mode M_BITMAP\nback\nprint "S"\nprocedure back\nmode M_TEXT\nend procedure', '');
  warns('after a goto', 'show picture pic\ngoto game\nlabel game\nprint "S"', '4');
  warns('after a gosub', 'gosub title\nprint "S"\nend\nlabel title\nshow picture pic\nreturn', '2');
  warns('none when it depends', 'a = key\nif a then\nmode M_BITMAP\nend if\nprint "S"', '');
  warns('none for a label reached both ways', 'print "T"\nlabel again\nprint "S"\nshow picture pic\nwait key\ngoto again', '');
  warns('none for a loop that comes round both ways', 'forever\nprint "S"\nshow picture pic\nwait key\nend forever', '');
  warns('none for a procedure called in both modes', 'score\nmode M_BITMAP\nscore\nprocedure score\nprint "S"\nend procedure', '');
  warns('none with a mode of its own', 'mode M_BITMAP\npoke $D011, $1B\nprint "S"', '');
  warns('none after machine code', 'mode M_BITMAP\nasm\nnop\nend asm\nprint "S"', '');
  warns('with the other commands of 0.4.70', 'type e\nx, y\nend type\ndim a(3) as e\nmode M_BITMAP\nsort a by y down\nfilled triangle 0, 0 to 9, 9 to 0, 9\na(1) = a(2)\nprint either(a(1).x, hex$(1), "B")\nmode M_TEXT\nprint "T"', '9');
  warns('none when the first value of a keep may go back to text', 'mode M_BITMAP\np\nprint "S"\nprocedure p\nkeep k = back()\nend procedure\nfunction back()\nmode M_TEXT\nreturn 1\nend function', '');
  {
    const p: Project = { name: 'p', start: 0, scripts: [{ name: 'main', text: 'mode M_BITMAP\nshow' }, { name: 'more', text: '// text\nprocedure show\nprint "S"\nend procedure' }] };
    const w = compileProject(p).warnings;
    check('text on a bitmap: in a project, at the script and line it is in', w.length === 1 && w[0].script === 1 && w[0].line === 3, JSON.stringify(w.map((x) => [x.script, x.line, x.message])));
  }
}

if (part('structures (0.4.70)')) {
  const T = 'type enemy\n  x, y // place\n  hp\n  name$\nend type\n';
  screenHas('fields of one and of a list', `${T}dim boss as enemy\ndim foes(3) as enemy\nboss.x = 7\nboss.name$ = "ZORG"\nfor i = 0 to 3\nfoes(i).x = i * 10\nfoes(i).name$ = "F" + str$(i)\nnext\nprint boss.name$; boss.x; "/"; foes(2).x + foes(3).x; foes(1).name$; foes(1).y`, ['ZORG7/50F10']);
  screenHas('copying whole ones', `${T}dim boss as enemy, foes(3) as enemy\nfoes(1).x = 5 : foes(1).hp = 6 : foes(1).name$ = "A"\nboss = foes(1)\nfoes(2) = boss\nboss.x = 1\nfoes(3) = foes(2)\nprint boss.x; boss.hp; boss.name$; foes(3).x; foes(3).hp; foes(3).name$`, ['16A56A']);
  screenHas('swapping whole ones', `${T}dim foes(3) as enemy\nfoes(1).x = 5 : foes(1).name$ = "A"\nfoes(2).x = 8 : foes(2).name$ = "B"\nswap foes(1), foes(2)\nprint foes(1).x; foes(1).name$; foes(2).x; foes(2).name$`, ['8B5A']);
  screenHas('the place is worked out once, also from a field that changes', `${T}dim boss as enemy, foes(3) as enemy\nfunction n()\nshared calls\nincrease calls\nreturn 2\nend function\nfoes(2).x = 1 : foes(2).y = 9 : foes(1).y = 4\nboss = foes(n())\nprint calls; boss.x; boss.y\nboss.x = 2\nboss = foes(boss.x)\nprint "K"; boss.x; boss.y`, ['119', 'K19']);
  screenHas('procedures use the main program\'s without shared, dim makes their own', `${T}dim boss as enemy, foes(3) as enemy\nprocedure hit(n)\ndecrease foes(n).hp by 2\nboss.hp = boss.hp + 1\nend procedure\nprocedure other\ndim boss as enemy\nboss.hp = 99\nend procedure\nfoes(1).hp = 10\nhit 1\nhit 1\nother\nprint foes(1).hp; "-"; boss.hp`, ['6-2']);
  screenHas('other commands on fields', `${T}dim b as enemy, f(3) as enemy\nread b.x, f(1).y, b.name$\nincrease f(1).y by b.x\nswap b.x, f(1).y\nfor b.hp = 1 to 3\nnext b.hp\nprint b.x; f(1).y; b.name$; b.hp; len(b.name$)\nif b.x > f(1).y and b.name$ = "HI" then print "YES"\ndata 3, 4, "HI"`, ['73HI42', 'YES']);
  screenHas('byref with fields', `${T}dim b as enemy, f(3) as enemy\nprocedure add(byref v, n)\nv = v + n\nend procedure\nadd b.x, 5\nadd f(2).x, 6\nprint b.x; f(2).x`, ['56']);
  screenHas('two sizes, option explicit, command words as fields', `option explicit\ntype cell\ncolour, speed, key, print, x\nend type\ndim g(4, 3) as cell, c as cell\ng(2, 1).colour = 3\ng(2, 1).print = 4\ng(2, 2) = g(2, 1)\nc = g(2, 2)\nc.key = 5\nprint g(2, 2).colour; c.print; c.key; g(1, 2).colour`, ['3450']);
  screenHas('names that are command words', `${T}dim line as enemy, fill(3) as enemy\nline.x = 4\nfill(1).x = 5\nfill(2) = line\nprint line.x; fill(1).x; fill(2).x`, ['454']);
  screenHas('fields in asm, address of', `${T}dim b as enemy, f(3) as enemy\nb.x = 5\nf(0).y = 8\nasm\ninc b.x\nlda f.y\nsta b.y\nlda b.x+1\nsta b.hp\nend asm\nprint b.x; b.y; b.hp; peek(address of f.y); size of f.y`, ['68088']);
  screenHas('type and as are still names', 'type = 4\nas = 5\nprint type; as', ['45']);
  screenHas('in a raster procedure', 'type bar\nline, col\nend type\ndim b as bar, c as bar\non raster 100 call show\nc.col = 7\nwait frames 3\nprint "R"; b.col\nprocedure show\nb = c\nend procedure', ['R7']);
  // no slower or bigger than lists
  const size = (s: string) => { const r = compile(s); return r.codeEnd - r.start; };
  check('a field costs what a list does', size('type t\nx\nend type\ndim f(9) as t\nfor i = 0 to 9\nf(i).x = i\nnext') === size('dim f(9)\nfor i = 0 to 9\nf(i) = i\nnext'));
  compileError('no such field', `${T}dim b as enemy\nb.z = 1`, /enemy has no field "z".*Its fields are x, y, hp, name\$/, 7);
  compileError('a text field without its $', `${T}dim b as enemy\nprint b.name`, /Did you mean name\$/, 7);
  compileError('no such structure', `${T}dim boss as enemy\nbos.x = 1`, /"bos" isn't a structure/, 7);
  compileError('a list without a place', `${T}dim f(3) as enemy\nf.x = 1`, /say which one, like f\(0\)\.x/, 7);
  compileError('one with a place', `${T}dim b as enemy\nb(1).x = 1`, /not a list: write b\.x/, 7);
  compileError('the place after the field', `${T}dim f(3) as enemy\nf.x(1) = 1`, /f\(0\)\.x/, 7);
  compileError('a whole one in print', `${T}dim b as enemy\nprint b`, /whole enemy/, 7);
  compileError('a whole one as a number', `${T}dim b as enemy\nb = 5`, /set its fields/, 7);
  compileError('a number from a whole one', `${T}dim b as enemy\nq = b`, /whole enemy/, 7);
  compileError('two types', `${T}type car\nx\nend type\ndim b as enemy, c as car\nb = c`, /same type/, 10);
  compileError('given to a procedure', `${T}dim f(3) as enemy\nprocedure p(n)\nend procedure\np f(1)`, /number of the place/, 9);
  compileError('no such type', `${T}dim b as enmy`, /no type called "enmy".*Did you mean enemy/, 6);
  compileError('dim as integer', 'dim b as integer', /don't need a type/);
  compileError('dim(…) as string', 'dim b(3) as string', /don't need a type/);
  compileError('type without end type', 'type enemy\nx\ny', /missing its "end type"/, 1);
  compileError('type with no fields', 'type enemy\nend type', /no fields/, 1);
  compileError('a field twice', 'type e\nx\nx\nend type', /twice/, 3);
  compileError('a field that is a list', 'type e\nx(3)\nend type', /can't be a list/, 2);
  compileError('two types of one name', 'type e\nx\nend type\ntype e\ny\nend type', /two types/, 4);
  compileError('dim twice', `${T}dim b as enemy\ndim b as enemy`, /already has a dim/, 7);
  compileError('a structure and a variable', `${T}dim b as enemy\ndim b`, /something else too/, 6);
  compileError('a place outside', `${T}dim f(3) as enemy\nf(4).x = 1`, /outside/, 7);
  compileError('a field nobody has, in asm', `${T}dim b as enemy\nasm\nlda b.q\nend asm`, /no field "q"/, 8);
  const p: Project = { name: 'p', start: 0, scripts: [{ name: 'main', text: 'foes(1).x = 4\nshow' }, { name: 'more', text: `${T}dim foes(3) as enemy\nprocedure show\nprint foes(1).x\nend procedure` }] };
  let bad = ''; try { compileProject(p); } catch (e) { bad = String(e); }
  check('project: the type and dim in another script', !bad, bad);
  const rep = compileProject({ name: 'p', start: 0, scripts: [{ name: 'a', text: `${T}dim b as enemy, f(3) as enemy\nb.x = f(1).x\nprint b.x` }] }, { report: true }).report!;
  check('report: each field by name', ['b.x', 'b.name$', 'f.x(3)'].every((n) => rep.vars.some((v) => v.name === n)) && rep.vars.find((v) => v.name === 'b.y')?.unused === 'never used' && !rep.vars.find((v) => v.name === 'b.x')?.unused, JSON.stringify(rep.vars));
}

if (part('sort, triangle, hex$, either, keep (0.4.70)')) {
  screenHas('hex$ and bin$', 'print hex$(53280); "/"; hex$(0); "/"; hex$(5, 4); "/"; hex$(-1); "/"; hex$(255); "/"; hex$(4096)\nprint bin$(5); "/"; bin$(5, 8); "/"; bin$(0, 2); "/"; bin$(-32768)', ['D020/0/0005/FFFF/FF/1000', '101/00000101/00/1000000000000000']);
  screenHas('either', 'l = 3\na$ = either(l > 5, "BIG", "SMALL")\nprint a$; either(l = 3, 7, 8); either(a$ = "SMALL", "Y", "N") + either(l > 9, "Y", "N"); 2 + either(l and 1, 10, 20) * 2', ['SMALL7YN22']);
  screenHas('either works out only the one it gives', 'function f(n)\nshared c\nincrease c\nreturn n\nend function\nx = either(1, f(4), f(5))\nprint x; c', ['41']);
  screenHas('either and hex$ give way to the program\'s own', 'function either(a, b, c)\nreturn 9\nend function\nfunction hex$(n)\nreturn "MINE"\nend function\nprint either(1, 2, 3); hex$(1)', ['9MINE']);
  compileError('either with a number and a text', 'print either(1, 2, "A")', /not one of each/);
  compileError('either with two values', 'print either(1, 2)', /takes 3/);
  screenHas('keep', 'procedure p()\nkeep n = 5, t$, m\ndim z\nincrease n : increase m : increase z\nt$ = t$ + "X"\nprint n; t$; m; z\nend procedure\np : p : p', ['6X11', '7XX21', '8XXX31']);
  screenHas('keep in a function, beside a main variable of that name', 'option explicit\ndim n = 100\nfunction next_id()\nkeep n\nincrease n\nreturn n\nend function\nprint next_id(); next_id(); n', ['12100']);
  screenHas('keep with a structure', 'type p\nx, y\nend type\nprocedure go\nkeep pos as p\nincrease pos.x by 2\nprint pos.x\nend procedure\ngo : go', ['2', '4']);
  compileError('keep in the main program', 'keep x', /for procedures/);
  compileError('keep a list', 'procedure p\nkeep a(3)\nend procedure\np', /always keeps/, 2);
  compileError('keep twice', 'procedure p\nkeep a\ndim a\nend procedure\np', /already has a dim/, 3);
  screenHas('keep, sort and triangle are still names', 'keep = 1\nsort = 2\ntriangle = 3\nprint keep; sort; triangle', ['123']);
  screenHas('and the program\'s own procedures', 'procedure sort(n)\nprint "S"; n\nend procedure\nprocedure triangle(n)\nprint "T"; n\nend procedure\nsort 1\ntriangle 2', ['S1', 'T2']);

  // sort against JavaScript's: the numbers go in and come out through $C000
  let seed = 7; const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const sorted = (list: number[], how: string, want: number[]) => {
    const n = list.length;
    const r = compile(`dim a(${n + 1})\nwhile peek(52999) <> 9\nend while\na(0) = 111\na(${n + 1}) = 222\nfor i = 1 to ${n}\na(i) = peekw(49150 + i * 2)\nnext\nsort a ${how}\nfor i = 0 to ${n + 1}\npokew 51198 + i * 2, a(i)\nnext\npoke 53000, 1\nforever\nend forever`);
    const c = new C64(); c.loadRoms(roms); c.hardReset(); c.updateTraps();
    attachMedia(c, 't.prg', r.prg, true);
    // starting the program clears memory: the numbers go in once it runs
    for (let i = 0; i < 150; i++) c.runFrame();
    list.forEach((v, i) => { c.ram[0xc000 + i * 2] = v & 255; c.ram[0xc001 + i * 2] = (v >> 8) & 255; });
    c.ram[53000] = 0; c.ram[52999] = 9;
    for (let i = 0; i < 1500 && !c.ram[53000]; i++) c.runFrame();
    const got = Array.from({ length: n + 2 }, (_, i) => ((c.ram[51198 + i * 2] | (c.ram[51199 + i * 2] << 8)) << 16) >> 16);
    return got.join() === [111, ...want, 222].join() || got.slice(0, 40).join();
  };
  const up = (l: number[]) => [...l].sort((a, b) => a - b);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 13, 100, 257, 500]) {
    const l = Array.from({ length: n }, () => rnd(65536) - 32768), few = l.map((v) => v & 3);
    const a = sorted(l, `from 1 to ${n}`, up(l)), b = sorted(few, `from 1 to ${n} down`, up(few).reverse());
    check(`sort ${n} numbers up and down, nothing else touched`, a === true && b === true, `${a}\n${b}`);
  }
  check('sort a list already in order, or the wrong way round', sorted(up([5, 4, 3, 2, 1, 0, -1]), 'from 1 to 7', [-1, 0, 1, 2, 3, 4, 5]) === true && sorted([9, 8, 7, 6, 5, 4], 'from 1 to 6', [4, 5, 6, 7, 8, 9]) === true);
  // variables that go past the ends: what lies beside the list stays as it was
  screenHas('sort and shuffle never leave the list', 'dim b(4), a(4), c(4)\nfor i = 0 to 4\na(i) = 5 - i\nb(i) = 9 - i\nc(i) = 9 - i\nnext\nm = -7\nn = 40\nsort a from m to n\nshow\nsort a from m to n down\nshow\nshuffle a from m to n\nsort a\nshow\nsort a from n to m\nsort a from 0 to m\nshow\nend\nprocedure show\nfor i = 0 to 4\nprint a(i);\nnext\nprint "/";\nfor i = 0 to 4\nprint b(i); c(i);\nnext\nprint\nend procedure', ['12345/9988776655\n54321/9988776655\n12345/9988776655\n12345/9988776655']);
  screenHas('sort texts', 'dim t$(5)\nfor i = 0 to 5\nread t$(i)\nnext\nsort t$\nshow\nsort t$ down\nshow\nsort t$ from 1 to 3\nshow\nprocedure show\nfor i = 0 to 5\nprint t$(i); ".";\nnext\nprint\nend procedure\ndata "PEAR", "FIG", "", "APPLE", "PEA", "FIG"', ['.APPLE.FIG.FIG.PEA.PEAR.', 'PEAR.PEA.FIG.FIG.APPLE..', 'PEAR.FIG.FIG.PEA.APPLE..']);
  screenHas('sort structures by a field', 'type e\nname$, s\nend type\ndim t(4) as e\nfor i = 0 to 4\nread t(i).name$, t(i).s\nnext\nsort t by s down\nshow\nsort t by name$\nshow\nprocedure show\nfor i = 0 to 4\nprint t(i).name$; t(i).s; " ";\nnext\nprint\nend procedure\ndata "D", 5, "A", -3, "C", 900, "B", 40, "E", 6', ['C900 B40 E6 D5 A-3', 'A-3 B40 C900 D5 E6']);
  screenHas('sort part worked out while running, or nothing', 'dim a(5)\nfor i = 0 to 5\na(i) = 9 - i\nnext\nn = 3\nsort a from n - 2 to n\nsort a from 5 to 4\nsort a from n to n\nfor i = 0 to 5\nprint a(i);\nnext', ['967854']);
  compileError('sort without a list', 'sort q', /no list called "q"/);
  compileError('sort a table', 'dim q(3, 3)\nsort q', /two sizes/, 2);
  compileError('sort outside', 'dim q(3)\nsort q from 0 to 4', /outside/, 2);
  compileError('sort structures needs a field', 'type e\nx\nend type\ndim t(4) as e\nsort t', /which field.*by x/, 5);
  compileError('sort by a field that is not there', 'type e\nx\nend type\ndim t(4) as e\nsort t by z', /no field "z"/, 5);
  compileError('sort a plain list by', 'dim t(4)\nsort t by x', /isn't one/, 2);
  compileError('sort in a raster procedure', 'dim q(3)\non raster 100 call p\nprocedure p\nsort q\nend procedure', /takes too long/, 4);

  // the built-in commands written in BASIC don't trip over the program's own names
  {
    const uses = ['mode M_BITMAP\ncircle 50, 50, 9', 'mode M_BITMAP\nfilled circle 50, 50, 9', 'mode M_BITMAP\nbox 1, 1 to 9, 9', 'mode M_BITMAP\nfilled box 1, 1 to 9, 9', 'fill 1, 1, 2, 2, 42, 1', 'print centre 1, "A"',
      'print distance(1, 2, 3, 4)', 'print digits$(1, 2)', 'print repeat$("A", 2)', 'mode M_BITMAP\ntriangle 1, 1 to 2, 2 to 3, 3', 'mode M_BITMAP\nfilled triangle 1, 1 to 2, 2 to 3, 3', 'print hex$(1)', 'print bin$(1)'];
    const bad: string[] = [];
    for (const n of 'a b d e h j l n r s t w x y xa xb ha hb da db sa sb ea eb x1 y1 x2 y2 x3 y3 cx cy ch col row t$ r$'.split(' ')) {
      for (const u of uses) for (const d of [`dim ${n}(3)\n`, ...(n.endsWith('$') ? [] : [`procedure ${n}\nend procedure\n`, `type z9\nq\nend type\ndim ${n} as z9\n`])]) try { compile(d + u); } catch (e) { bad.push(`${n}, ${u}: ${e}`); }
    }
    check('built-in commands and lists or procedures called x, y, t$...', !bad.length, bad.slice(0, 5).join('\n'));
  }
  screenHas('lists called x and t$ beside commands that use such names', 'text size 255\ndim x(3), t$(3), n(2)\nx(1) = 5\nt$(1) = "KEPT"\nn(1) = 8\nfill 0, 20, 3, 1, 42, 1\nprint repeat$("AB", 2); digits$(7, 3); hex$(255); x(1); t$(1); n(1)', ['ABAB007FF5KEPT8', '***']);
  compileError('a built-in command given text', 'print hex$("A")', /^hex\$ needs a number here/);

  // filled triangles: every pixel well inside is set, every one well outside is not, and no gaps in a row
  const pixels = (src: string) => { const c = run(`mode M_BITMAP\n${src}\npoke 53000, 1\nforever\nend forever`, 400); return { done: c.ram[53000] === 1, at: (x: number, y: number) => (c.ram[0x2000 + (y >> 3) * 320 + (x >> 3) * 8 + (y & 7)] >> (7 - (x & 7))) & 1 }; };
  for (const t of [[160, 20, 60, 180, 260, 120], [0, 0, 319, 199, 319, 0], [10, 10, 10, 190, 300, 100], [50, 100, 250, 100, 150, 20], [20, 150, 300, 150, 100, 150], [100, 50, 102, 190, 104, 51], [-40, 60, 200, -30, 380, 230], [30, 30, 30, 30, 30, 30]]) {
    const [x1, y1, x2, y2, x3, y3] = t, p = pixels(`filled triangle ${x1}, ${y1} to ${x2}, ${y2} to ${x3}, ${y3}`), o = pixels(`triangle ${x1}, ${y1} to ${x2}, ${y2} to ${x3}, ${y3}`);
    const side = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / (Math.hypot(bx - ax, by - ay) || 1);
    let bad = p.done && o.done ? '' : 'not finished';
    const turn = Math.sign((x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1));
    for (let y = 0; y < 200 && !bad; y++) {
      let runs = 0;
      for (let x = 0; x < 320 && !bad; x++) {
        const v = p.at(x, y), d = turn ? Math.min(side(x1, y1, x2, y2, x, y) * turn, side(x2, y2, x3, y3, x, y) * turn, side(x3, y3, x1, y1, x, y) * turn) : -1;
        if (d > 1.1 && !v) bad = `hole at ${x},${y}`;
        if (turn && d < -1.1 && v) bad = `outside at ${x},${y}`;
        if (o.at(x, y) && !v) bad = `outline missing at ${x},${y}`;
        if (v && (x === 0 || !p.at(x - 1, y))) runs++;
      }
      if (runs > 1) bad ||= `${runs} pieces in row ${y}`;
    }
    check(`filled triangle ${t.join(' ')}`, !bad, bad);
  }
}

if (part('fixes after the review of 0.4.70')) {
  const T = 'type enemy\nx, y\nname$\nend type\n';
  const bm = (src: string, files?: Map<string, Uint8Array>) => compile(src, { files }).warnings.filter((w) => /shows a bitmap/.test(w.message)).length;
  screenHas('text with dots in asm is no structure', `${T}dim b as enemy\nb.x = 6\nasm\njmp over\n.text "WWW.C64.COM b.q"\nover: inc b.x ; b.q too\nend asm\nprint "N"; b.x`, ['N7']);
  compileError('a whole structure in asm', `${T}dim b as enemy\nasm\nlda b\nend asm`, /whole enemy/, 7);
  check('a label in asm with a structure\'s name is fine', compile(`${T}dim loop as enemy\nasm\nldx #3\nloop: dex\nbne loop\nend asm`).end > 0);
  screenHas('defaults: a variable with its dim further down', 'option explicit\nprocedure p(a = score)\nprint "D"; a\nend procedure\ndim score = 5\np', ['D5']);
  compileError('defaults: still need a dim', 'option explicit\nprocedure p(a = scoer)\nprint a\nend procedure\ndim score\np', /"scoer" has no dim/);
  screenHas('defaults: either, hex$, sqr, fields', `${T}dim f(2) as enemy\nf(1).x = 3\nprocedure p(a = either(1, 2, 3), b$ = hex$(255), c = sqr(81), d = f(1).x)\nprint "D"; a; b$; c; d\nend procedure\np`, ['D2FF93']);
  compileError('asm: a colon at the end of an instruction', 'x = 1\nasm\ninc x:\nend asm', /only goes after a label/, 3);
  compileError('asm: a colon alone', 'asm\n:\nend asm', /only goes after a label/, 2);
  check('asm: labels with something after them, or not', compile('asm\nldx #2\nloop: dex\nbne loop\ndone:\nend asm').end > 0);
  compileError('defaults: a field that is not there', `${T}dim f(2) as enemy\nprocedure p(d = f(1).z)\nend procedure\np`, /no field "z"/);
  compileError('hints: choice is an ordinary name', 'option explicit\nchoice = 1', /Add dim choice/);
  compileError('hints: the real mistake is said', 'local = val(a$', /Expected "\)"/);
  // no warning about a bitmap when something else may change the mode
  const split = (body: string) => `mode M_BITMAP\non raster 150 call split\nprint "S"\nprocedure split\n${body}\nend procedure`;
  check('bitmap: none with a split screen in asm', bm(split('asm\nlda #$1b\nsta $d011\nend asm')) === 0);
  check('bitmap: none with a poke worked out, sys, or an interrupt of its own', bm('v = 53248\nmode M_BITMAP\npoke v + 17, 27\nprint "S"') === 0 && bm(split('sys 49152')) === 0
    && bm('asm\nlda #0\nsta $0314\nend asm\nmode M_BITMAP\nprint "S"') === 0);
  check('bitmap: still said beside pokes to the screen, colours and the border', bm('mode M_BITMAP\nfor i = 0 to 9\npoke 1024 + i, 16\npoke 55296 + i * 40 + 3, 1\npoke 53280, i\nnext\nprint "S"') === 1 && bm(split('border 1')) === 1);
  check('bitmap: a jump out of a procedure back in text mode', bm('mode M_BITMAP\nif key then p\nlabel menu\nprint "S"\nprocedure p\nmode M_TEXT\ngoto menu\nend procedure') === 0);
  // the report
  const rep = (text: string) => compileProject({ name: 'p', start: 0, scripts: [{ name: 'a', text }] }, { report: true }).report!;
  check('report: the Ultimate in a value', rep('print ultimate time$').ultimate.join() === 'ultimate commands' && rep('print is ultimate').ultimate.length === 0);
  const by = rep('procedure middle(byref x, byref y)\nx = 160\ny = 100\nend procedure\nmiddle a, b\nprint a; b');
  check('report: byref answers are used', !by.vars.some((v) => v.unused), JSON.stringify(by.vars));
  const df = rep('score = 4\nprocedure p(a = f(), b = score)\nprint a; b\nend procedure\nfunction f()\nreturn 2\nend function\np');
  check('report: what defaults use is used', !df.vars.some((v) => v.unused) && !df.parts.some((x) => x.unused), JSON.stringify(df));
  // assembler files' labels with the names of new commands
  const asm = (label: string) => new Map([['s.asm', new TextEncoder().encode(`${label}:\n  sta $c000\n  stx $c001\n  rts\n`)]]);
  const runs = (label: string, call: string) => { const c = boot(`include asm "s.asm"\nq = 9\n${call}`, asm(label)); for (let i = 0; i < 20; i++) c.runFrame(); return `${c.ram[0xc000]},${c.ram[0xc001]}`; };
  for (const [l, call, want] of [['sort', 'sort 1, 2', '1,2'], ['sort', 'sort q', '9,0'], ['triangle', 'triangle 5', '5,0'], ['keep', 'keep q', '9,0'], ['type', 'type q', '9,0'], ['option', 'option q', '9,0']]) {
    let got = ''; try { got = runs(l, call); } catch (e) { got = String(e); }
    check(`an assembler file's label: ${call}`, got === want, got);
  }
  { let got = ''; try { compile('include asm "s.asm"\ntriangle 5', { files: asm('other') }); } catch (e) { got = (e as Error).message; } check('without such a label the mistake is the command\'s', /between x and y/.test(got), got); }
  { let ok = false; try { const c = boot('include asm "s.asm"\ndim a(2)\na(0) = 5\nsort a\nprint a(2)', asm('other')); for (let i = 0; i < 20; i++) c.runFrame(); ok = screen(c).includes('5'); } catch (e) { console.log(String(e)); } check('sort itself works beside an assembler file', ok); }
}

console.log(failures ? `${failures} test(s) failed in "${arg}"` : `ok: ${arg}`);
process.exit(failures ? 1 : 0);
}

if (process.argv.includes('--prg')) writeFileSync('ubasic-test.prg', compile('border C_RED').prg);
if (arg) runPart(); else void runParts();
