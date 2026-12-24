// Project folders and KickAssembler (src/core/devproject.ts, devtemplates.ts).
//   node build.mjs --tests && node dist/tests/devprojecttest.js
// With KICKASS=<KickAss.jar> it also builds the templates with the real assembler (needs Java) and starts them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { badFileName, badKickOption, cleanMachine, countCode, decodeText, encodeText, guessMain, insidePath, joinArgs, kickCommand, kickComments, kickMessages, kickWrote, lineAddresses, newConfig, prgName, readConfig, readDbg, shiftLines, sourceAt, splitArgs, startAddress, writeConfig, CONFIG } from '../src/core/devproject';
import { TEMPLATES, templateFiles } from '../src/core/devtemplates';
import { compileProject } from '../src/core/ubasic/project';

let fails = 0, n = 0;
const ok = (c: boolean, what: string, got?: unknown) => { n++; if (!c) { fails++; console.log('FAIL', what, got === undefined ? '' : JSON.stringify(got)); } };
const is = (got: unknown, want: unknown, what: string) => ok(JSON.stringify(got) === JSON.stringify(want), what, got);
const throws = (f: () => unknown, re: RegExp, what: string) => { try { f(); ok(false, what + ': no error'); } catch (e) { ok(re.test((e as Error).message), what, (e as Error).message); } };

// ---- the project file
const c = newConfig('My game', 'src/main.asm');
c.args = ['-define', 'DEBUG']; c.machine = { video: 'NTSC', turbo: 4 }; c.todo.items.push({ text: 'Music' });
is(readConfig(writeConfig(c)), c, 'written and read back');
is(readConfig('{"format":"emul8r-project","version":1,"main":"a.ub","later":{"x":1}}').other, { later: { x: 1 } }, 'what a newer version wrote is kept');
ok(writeConfig(readConfig('{"format":"emul8r-project","later":5}')).includes('"later": 5'), 'and written again');
throws(() => readConfig('{'), /can't be read/, 'broken file'); throws(() => readConfig('[]'), /isn't a C64EMUL8R/, 'another file');
throws(() => readConfig('{"format":"emul8r-project","version":2}'), /newer/, 'newer version');
for (const p of ['../x.asm', 'C:/x.asm', 'C:x.asm', '/etc/x', '\\\\pc\\x', 'a/../../x', '', 5]) is(insidePath(p), '', `not inside: ${p}`);
is(insidePath('a\\b/../c.asm'), 'a/c.asm', 'path tidied');
is(cleanMachine({ video: 'X', turbo: 1000, reuSize: 3, sid2Address: 0xd420, sidModel: '8580', evil: 1 }), { sidModel: '8580', sid2Address: 0xd420 }, 'only settings that exist');
for (const b of ['', '..', 'a/../b', 'a?b', 'con', 'aux.asm', 'a.', 'a//b', 'x\\y']) ok(!!badFileName(b), `bad name ${b}`);
for (const g of ['a.asm', 'gfx/ship 2.spd', 'älv.ub']) ok(!badFileName(g), `good name ${g}`);
is(guessMain(['lib/main.asm', 'z.asm', 'main.asm', 'a.ub'], 'x'), 'main.asm', 'main.asm first');
is(guessMain(['a.asm', 'game.s'], 'Game'), 'game.s', 'named like the folder'); is(guessMain(['readme.txt', 'x.inc'], 'q'), '', 'nothing to start');

// ---- text
const l1 = Uint8Array.from([0x3b, 0xe9, 13, 10, 0x61]);
is(decodeText(l1), ';é\na', 'old letters read'); is([...encodeText(';éb\na', l1)], [0x3b, 0xe9, 0x62, 13, 10, 0x61], 'and written as they were');
is([...encodeText('é\n', new TextEncoder().encode('ö\n'))], [0xc3, 0xa9, 10], 'UTF-8 stays'); is([...encodeText('a', Uint8Array.from([0xef, 0xbb, 0xbf, 0x62]))], [0xef, 0xbb, 0xbf, 0x61], 'and its mark');

// ---- ; comments for KickAssembler, and lines of code
is(kickComments('; Code; for\n;; two\n  sta $d020   ; the border\n lda #1; sta $d020\n .text "a;b" ; and then more\n.for (var i=0;i<3;i++) { nop; nop }\n// a ; b\n/* x ; y\n; z */\n lda #\';\' ; semi\n rts;'),
  { text: '// Code; for\n// two\n  sta $d020   // the border\n lda #1; sta $d020\n .text "a;b" // and then more\n.for (var i=0;i<3;i++) { nop; nop }\n// a ; b\n/* x ; y\n; z */\n lda #\';\' // semi\n rts;', lines: [1, 2, 3, 5, 10] }, 'only comments are changed');
is(countCode("' hi\n\ncls\nasm\n  ; no\n  lda #1\n  rts\nend asm\nprint 1 ' x\n", false), { basic: 4, asm: 2 }, 'lines of a script');
is(countCode('// a\n; b\n/* c\n d */ nop\n\nx: .text "/*"\n rts // e\n', true), { basic: 0, asm: 3 }, 'lines of an assembler file');

is(kickComments('nop ; jmp loop\nnop; nop\n;lda #1\n rts ;\n').text, 'nop // jmp loop\nnop; nop\n//lda #1\n rts ;\n', 'code that was commented out stays out');
is(kickComments('nop ; jmp loop').lines, [], 'which alone is no reason to ask');
// words that are commands, in comments: they never count, in a file for BASIC, in asm ... end asm, or as a script's own comments
const words = 'for if .for #import * = $1000 lda #1 : jmp my_code: rts end asm {';
for (const m of [';', '//']) {
  const file = `${m} ${words}\n${m}${words}\nmy_code: ${m} ${words}\n  sta $d020 ${m} ${words}\n  rts ${m} jmp my_code\n`, bare = 'my_code:\n  sta $d020\n  rts\n';
  const made = (asm: string, line = '') => [...compileProject({ name: 'x', start: 0, scripts: [{ name: 'main', text: `include asm "code.asm"\nmy_code 5\nasm\n  nop${line}\nend asm\n` }] }, { files: new Map([['code.asm', new TextEncoder().encode(asm)]]) }).prg];
  is(made(file, ` ${m} ${words}\n  ${m} ${words}`), made(bare), `${m} comments make no code`);
}

// ---- options
is(splitArgs('-define X  -libdir "my lib"'), ['-define', 'X', '-libdir', 'my lib'], 'split'); is(joinArgs(['-libdir', 'my lib']), '-libdir "my lib"', 'joined');
for (const a of [['-define', 'A1'], [':x=5 6'], ['-libdir', 'lib', '-showmem'], []]) ok(!badKickOption(a), `allowed ${a}`, badKickOption(a));
for (const a of [['-execute', 'calc'], ['-afo'], ['-o', 'x'], ['-odir', '..'], ['-cfgfile', 'x'], ['-libdir', '../x'], ['-libdir'], ['-define', '-execute'], ['-define', 'a b'], ['other.asm'], ['constructor'], ['-executelog', 'x'], ['-libdir', 'C:\\']]) ok(!!badKickOption(a), `refused ${a}`);
throws(() => kickCommand({ jar: 'k', main: 'm', build: 'b', prg: 'p', args: ['-execute', 'x'], libdir: (p) => p }), /can't be used/, 'and never run');

// ---- what KickAssembler says (real output)
const R = 'D:\\p';
is(kickMessages("Got 2 errors and 0 warnings while executing:\r\n  (D:\\p\\src\\a.asm 2:7) Error: Unknown symbol 'foo'\r\n  (d:\\P\\lib\\b.asm 3:6) Error: Unknown symbol 'bar'\r\n\r\n lda #foo\r\n      ^\r\n\r\nError: Unknown symbol 'foo'\r\nat line 2, column 7 in a.asm\r\n", 1, R, 'src/a.asm'),
  [{ msg: "Unknown symbol 'foo'", kind: 'err', at: { file: 'src/a.asm', line: 2, col: 7 } }, { msg: "Unknown symbol 'bar'", kind: 'err', at: { file: 'lib/b.asm', line: 3, col: 6 } }], 'a list, each once');
is(kickMessages("parsing\n\n lda #zed\n\nError: Unknown symbol 'zed'\nat line 2, column 7 in lib\\bad.asm\n", 1, R, 'src/a.asm'), [{ msg: "Unknown symbol 'zed'", kind: 'err', at: { file: 'src/lib/bad.asm', line: 2, col: 7 } }], 'one, in a file of the main file');
is(kickMessages('Error: Unable to access jarfile D:/none.jar', 1, R, 'a.asm'), [{ msg: 'Unable to access jarfile D:/none.jar', kind: 'err' }], 'no place'); ok(kickMessages('Exception in thread "main" java.lang.X\n\tat a.b.C(D.java:1)\n', 1, R, 'a').length === 1, 'a crash is a mistake too');
is(kickMessages('all well', 0, R, 'a'), [], 'nothing wrong');
ok(kickWrote('Writing prg file: D:\\p\\build\\a.prg\r\n', 'D:/p/build/a.prg') && !kickWrote('Writing prg file: foo.prg\n', 'D:/p/build/a.prg'), 'which program it wrote');

// ---- the .dbg file
const dbg = readDbg(`<C64debugger version="1.0">\n <Sources values="INDEX,FILE">\n 0,KickAss.jar:/include/autoinclude.asm\n 1,D:\\p\\lib\\m.asm\n 2,D:\\p\\a.asm\n </Sources>\n <Segment name="Default" dest="" values="START">\n <Block name="Basic">\n $0801,$0802,0,56,2,56,6\n </Block>\n <Block name="Main">\n $1000,$1001,1,2,2,2,4\n $1002,$1004,1,3,2,3,4\n $1005,$1006,2,6,5,6,7\n $1007,$1009,2,6,13,6,15\n $100a,$100c,2,8,30,8,32\n $100d,$100f,2,8,30,8,32\n </Block>\n </Segment>\n <Labels values="S">\n Default,$1000,start,2,4,1,4,6\n </Labels>\n <Breakpoints values="S">\n Default,$1005,if a==5\n Default,$100a,\n </Breakpoints>\n <Watchpoints values="S">\n </Watchpoints>\n</C64debugger>`, 'D:\\p', 'a.asm');
is(sourceAt(dbg, 0x1003), { from: 0x1002, to: 0x1004, file: 'lib/m.asm', line: 3, col: 2 }, 'the line of an address'); is(sourceAt(dbg, 0x801), undefined, "KickAssembler's own code has none");
is(lineAddresses(dbg, 'A.asm', 6), { line: 6, addrs: [0x1005] }, 'a line with two instructions stops once'); is(lineAddresses(dbg, 'a.asm', 7), { line: 8, addrs: [0x100a, 0x100d] }, 'a line without code: the next, each time it was made'); is(lineAddresses(dbg, 'a.asm', 9), null, 'nothing after');
is(dbg.labels, [{ addr: 0x1000, name: 'start' }], 'labels'); is(dbg.breaks, [{ addr: 0x1005, condition: 'a==5' }, { addr: 0x100a }], '.break lines');
is(startAddress(Uint8Array.from([0, 0x10, 1, 2]), [{ addr: 0x1234, name: 'Start' }]), 0x1234, 'starts at start'); is(startAddress(Uint8Array.from([0, 0x10, 1, 2]), []), 0x1000, 'else where it loads');
is(startAddress(Uint8Array.from([1, 8, 11, 8, 10, 0, 0x9e, 0x34, 0, 0, 0]), [{ addr: 0x1234, name: 'start' }]), undefined, 'RUN starts a BASIC line');

// ---- breakpoints stay with their lines
is(shiftLines([1, 3, 5], 'a\nb\nc\nd\ne', 'a\nx\nb\nc\nd\ne'), [1, 4, 6], 'a line put in'); is(shiftLines([1, 3, 5], 'a\nb\nc\nd\ne', 'a\nc\nd\ne'), [1, 2, 4], 'one taken out');
is(shiftLines([2, 3], 'a\nb\nc\nd', 'a\nd'), [], 'their lines taken out'); is(shiftLines([2], 'a\nb', 'a\nbb'), [2], 'a change on the line');

// ---- templates
for (const t of TEMPLATES) {
  const f = templateFiles(t, 'Test');
  ok(!!f[t.main] || t.id === 'ub-empty', `${t.id}: has its main file`); is(readConfig(f[CONFIG]).main, t.main, `${t.id}: and names it`);
  if (!t.main.endsWith('.ub')) continue;
  const scripts = Object.entries(f).filter(([p]) => p.endsWith('.ub')).map(([p, text]) => ({ name: p.slice(0, -3), text }));
  try { const r = compileProject({ name: 'T', start: scripts.findIndex((s) => s.name === 'main'), scripts }); ok(r.warnings.length === 0, `${t.id}: no warnings`, r.warnings.map((w) => w.message)); } catch (e) { ok(false, `${t.id} compiles`, (e as Error).message); }
}
const jar = process.env.KICKASS;
if (jar) {
  const dir = mkdtempSync(join(tmpdir(), 'emul8r project ä '));
  for (const t of TEMPLATES.filter((x) => x.main.endsWith('.asm'))) {
    const root = join(dir, t.id), build = join(root, 'build'), prg = join(build, prgName(t.main));
    mkdirSync(build, { recursive: true });
    for (const [p, text] of Object.entries(templateFiles(t, 'Test'))) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); }
    const out = execFileSync('java', kickCommand({ jar, main: join(root, t.main), build, prg, args: ['-define', 'X'], libdir: (p) => join(root, p) }), { cwd: root }), said = decodeText(out);
    is(kickMessages(said, 0, root, t.main), [], `${t.id}: builds`); ok(kickWrote(said, prg), `${t.id}: wrote the program`, said);
    const d = readDbg(decodeText(readFileSync(prg.replace(/prg$/, 'dbg'))), root, t.main), bytes = readFileSync(prg);
    ok(d.spans.length > 0 && d.spans.every((s) => s.file === t.main || s.file === 'lib/screen.asm'), `${t.id}: lines known`, d.spans.slice(0, 2)); ok(d.labels.some((l) => l.name === 'start'), `${t.id}: labels`); is(startAddress(bytes, d.labels), undefined, `${t.id}: RUN starts it`);
  }
  // comments full of commands, with the real assembler: // as they are, ; once changed
  const made = ([';', '//', ''] as const).map((m, k) => {
    const root = join(dir, `c${k}`), prg = join(root, 'code.prg'), c = m && `${m} ${words}`;
    mkdirSync(root);
    writeFileSync(join(root, 'code.asm'), kickComments(`${c}\nmy_code: ${c}\n  sta $d020 ${c}\n  rts ${m && m + ' jmp my_code'}\n`).text);
    execFileSync('java', kickCommand({ jar, main: join(root, 'code.asm'), build: root, prg, args: [], libdir: (p) => p }), { cwd: root });
    return [...readFileSync(prg)];
  });
  is(made[0], made[2], 'KickAssembler: ; comments, changed, make no code'); is(made[1], made[2], 'KickAssembler: // comments make no code');
} else console.log('(KICKASS not set: the real assembler was not tried)');
console.log(fails ? `${fails} of ${n} FAILED` : `project folders: all ${n} passed`);
process.exit(fails ? 1 : 0);
