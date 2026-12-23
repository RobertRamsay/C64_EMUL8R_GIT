// Assembler files in EMUL8R BASIC (src/core/ubasic/asmfile.ts).   node build.mjs --tests && node dist/tests/asmfiletest.js
import { neededFiles, pathFrom } from '../src/core/ubasic/asmfile';
import { compile, type CompileOptions } from '../src/core/ubasic/codegen';
import { compileProject } from '../src/core/ubasic/project';
import { assembleSource, toSource } from '../src/core/ubasic/source';
import { UBError } from '../src/core/ubasic/parser';

let fails = 0, n = 0;
const ok = (c: boolean, what: string, got?: unknown) => { n++; if (!c) { fails++; console.log('FAIL', what, got === undefined ? '' : got); } };
const enc = (s: string) => new TextEncoder().encode(s);
const set = (f: Record<string, string | Uint8Array>) => new Map(Object.entries(f).map(([k, v]) => [k, typeof v === 'string' ? enc(v) : v]));
const hex = (b: ArrayLike<number>) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join(' ');
const at = (prg: Uint8Array, addr: number, len: number) => prg.subarray(2 + addr - 0x801, 2 + addr - 0x801 + len);

/** The file's bytes at $C000 (or where it says), and the same source with the program: both must be right. */
const bytes = (what: string, src: string, want: string, o: { basic?: string; files?: Record<string, string | Uint8Array> } = {}) => {
  try {
    const r = compile((o.basic ?? '') + '\ninclude asm "a.asm"', { files: set({ 'a.asm': '* = $C000\n' + src, ...o.files }) });
    const w = want.trim().split(/\s+/).length;
    ok(hex(at(r.prg, 0xc000, w)) === want && r.prg.length === 2 + 0xc000 - 0x801 + w, what, hex(r.prg.subarray(2 + 0xc000 - 0x801)));
  } catch (e) { ok(false, what, (e as Error).message); }
};
const error = (what: string, src: string, want: RegExp, line?: number, o: { basic?: string; files?: Record<string, string> } = {}) => {
  try { compile((o.basic ?? 'cls') + '\ninclude asm "a.asm"', { files: set({ 'a.asm': src, ...o.files }) }); ok(false, what + ': compiled'); }
  catch (e) { ok(e instanceof UBError && want.test(e.message) && (line === undefined || e.inFile?.line === line), what, `${(e as Error).message} ${JSON.stringify((e as UBError).inFile)}`); }
};

// ---- instructions and addresses
bytes('addressing modes', 'lda #1\nlda 2\nlda 2,x\nldx 2,y\nlda $1234\nlda $1234,X\nlda $1234 , y\nlda ($fb,x)\nlda ($fb),y\njmp ($0314)\nasl\nasl a\nnop',
  'a9 01 a5 02 b5 02 b6 02 ad 34 12 bd 34 12 b9 34 12 a1 fb b1 fb 6c 14 03 0a 0a ea');
bytes('zero page or not', 'zp = $02\nlda zp\nlda zp,y\nlda+2 zp\nlda.abs zp\nlda.z zp\nlda (zp+1)*2\nlda later\nlater = 5', 'a5 02 b9 02 00 ad 02 00 ad 02 00 a5 02 a5 06 a5 05');
bytes('expressions', '.byte 1+2*3, (1+2)*3, 7/2, 7%4, $f0|$0f, 6&3, 5^1, 1<<4, $80>>3, -1, ~0&255, 10-3-2, %1010, 0x1f\n.word $1234+1, -2', '07 09 03 03 ff 02 04 10 10 ff ff 05 0a 1f 35 12 fe ff');
bytes('halves', 'v = $1234\nlda #<v\nlda #>v+1\nlda #<v+256\n.byte <here, >here\nhere:', 'a9 34 a9 12 a9 34 08 c0');
bytes('* is this address', 'jmp *\nbne *+4\nlda *-1,x\nt = *\n.word t, *', '4c 00 c0 d0 02 bd 04 c0 08 c0 08 c0');
bytes('* = * + n, fill, align', '.byte 1\n* = * + 3\n.byte 2\n.align 8\n.byte 3\n.fill 2, 9\n!align 3, 0\n.byte 4', '01 00 00 00 02 00 00 00 03 09 09 ea 04');
// ---- labels
bytes('labels in any order, capitals the same', 'Start: jmp end\nloop inc $d020\n jmp LOOP\nEND: rts', '4c 09 c0 ee 20 d0 4c 03 c0 60');
bytes('nameless labels (ACME)', '-  dex\n bne -\n beq +\n nop\n+ rts\n-- iny\n- dey\n bne -\n bne --', 'ca d0 fd f0 01 ea 60 c8 88 d0 fd d0 fa');
bytes('nameless labels (KickAssembler)', '!: dex\n bne !-\n beq !+\n!: rts\n!loop: inx\n!loop: iny\n bne !loop-\n bne !loop--', 'ca d0 fd f0 00 60 e8 c8 d0 fd d0 fa');
bytes('local labels', 'a1: ldx #1\n@l: dex\n bne @l\na2: ldx #2\n@l: dex\n bne @l\n!zone one\n.x nop\n beq .x\n!zone two\n.x nop\n beq .x', 'a2 01 ca d0 fd a2 02 ca d0 fd ea f0 fd ea f0 fd');
bytes('several to a line', 'lda #0 : sta $d020 : rts', 'a9 00 8d 20 d0 60');
bytes('comments', '/* one\n lda #1 */ lda #2 ; three\n lda #\';\' // four\n.byte ";", "//"', 'a9 02 a9 3b 3b 2f 2f');
// ---- each assembler's way of writing it
bytes('ACME', '!cpu 6510\n!to "x.prg", cbm\n!addr ptr = $fb\n!byte 1, 2\n!word $1234\n!by <$1234\n!08 7\n!16 8\n!fill 2, 5\n!scr "aB@"\n!pet "aB"\n!text "aB"', '01 02 34 12 34 07 08 00 05 05 01 42 00 41 c2 61 42');
bytes('KickAssembler', '.const RED = 2\n.label spot = $0400\n.var n = 3\nlda #RED\nsta spot\n.byte n\n.encoding "screencode_upper"\n.text "AB"\n.encoding "screencode_mixed"\n.text "aB"', 'a9 02 8d 00 04 03 01 02 01 42');
bytes('64tass, ca65, DASM', 'k equ 4\n.null "AB"\n.asciiz "C"\n.addr $1234\n.res 2, k\n processor 6502\n dc.b 1,2\n dc.w 3\n.db 4\n.dw 5', '41 42 00 43 00 34 12 04 04 01 02 03 00 04 05 00');
bytes('files in files', '.include "sub/b.asm"\nlda #two\n!bin "raw.bin", 2, 1\n.incbin "raw.bin", 2\n.import c64 "raw.bin"', 'a9 01 09 08 07 a9 02 08 07 07 06 07 06', { files: { 'sub/b.asm': 'lda #1\n#import "../c.asm"\n.binary "x.bin"', 'c.asm': 'two = 2', 'sub/x.bin': Uint8Array.of(9, 8, 7), 'raw.bin': Uint8Array.of(9, 8, 7, 6) } });
// ---- with the program
bytes('the program\'s constants and variables', 'lda #SPEED\n.byte SPEED*2', 'a9 05 0a', { basic: 'const speed = 5' });
bytes('illegal instructions', 'lax $fb\nsax $fb', 'a7 fb 87 fb');
{
  const files = set({ 'a.asm': '* = $C000\nplay: inc count\n jsr helper\n rts\n', 'b.asm': 'helper: lda #<table\n ldx #>table\n lda table,x\n bne helper\n rts\ntable: .byte 1, <table, >table, tend-table\n .word table, play\ntend:' });
  const src = 'count = 1\ninclude asm "a.asm"\ninclude asm "b.asm"\ncall play\nhelper 1, 2, 3\nprint count; address of helper; address of play\nasm\n jsr play\n lda table+1\n jmp out\nout:\nend asm';
  const r = compile(src, { files }), l = (x: string) => r.labels.find((q) => q.name === x)!.addr, w = (v: number) => hex([v & 255, v >> 8]);
  ok(hex(at(r.prg, 0xc000, 7)) === `ee ${w(l('count'))} 20 ${w(l('helper'))} 60`, 'code at $C000 finds the program\'s variable and another file\'s label', hex(at(r.prg, 0xc000, 7)));
  const t = l('table'); ok(hex(at(r.prg, t, 8)) === `01 ${w(t)} 08 ${w(t)} 00 c0` && l('play') === 0xc000, 'a table of addresses', hex(at(r.prg, t, 8)));
  ok(r.asmMap!.some((x) => x.file === 'b.asm' && x.line === 1 && x.addr === l('helper')) && r.warnings.length === 0, 'where the lines are; no warnings', r.warnings.map((x) => x.message));
  for (const opts of [{}, { devMachine: true }] as CompileOptions[]) {
    const s = compile(src, { files, source: true, ...opts }), again = assembleSource(toSource(s.source!, 't', opts).text);
    ok(hex(again.bytes) === hex(s.source!.bytes), `written out as source and assembled again: the same bytes${opts.devMachine ? ' (Dev Machine)' : ''}`);
  }
}
{ // values that hang on where things end up: built again until they stay the same
  const r = compile('include asm "a.asm"\nx = 1\nprint x', { files: set({ 'a.asm': 'a: .fill e - s, 1\ns: .byte <(s/64), 2, 3\ne: .align 256\npage: .byte page/256, >page' }) });
  const l = (x: string) => r.labels.find((q) => q.name === x)!.addr;
  ok(l('s') - l('a') === 3 && r.prg[2 + l('s') - 0x801] === (Math.floor(l('s') / 64) & 255) && !(l('page') & 255) && r.prg[2 + l('page') - 0x801] === l('page') >> 8, 'sizes and values from addresses');
  // big enough to be moved (a bitmap in the way): everything follows
  const m = compile('mode M_BITMAP\nplot 1, 1\ngo\ninclude asm "a.asm"', { files: set({ 'a.asm': 'go: jmp far\n.fill 7000\nfar: rts\nt: .word far, far/2' }) });
  const f = m.labels.find((q) => q.name === 'far')!.addr; ok(m.start === 0x4000 && hex(m.image.subarray(f + 1 - m.start, f + 5 - m.start)) === hex([f & 255, f >> 8, (f >> 1) & 255, f >> 9]), 'code moved above a bitmap');
}
{ // a project, and files found by name
  const files = set({ 'gfx/a.asm': '.include "b.inc"\n.incbin "../m.bin"', 'gfx/b.inc': 'k = 1', 'm.bin': Uint8Array.of(1) });
  ok(neededFiles('include asm "gfx/a.asm"\ninclude data "d" as d', files).map((x) => x.path).join() === 'gfx/a.asm,gfx/b.inc,m.bin,d', 'files needed', neededFiles('include asm "gfx/a.asm"', files));
  ok(neededFiles('include asm "gfx/a.asm"', new Map()).length === 1 && pathFrom('C:/x/a.asm', '..\\b') === 'C:/b' && pathFrom('a.asm', '/b') === '/b' && pathFrom('a.asm', '../b') === '../b' && pathFrom('/x/a', 'b') === '/x/b', 'paths');
  const looped = set({ a: '.include "b"', b: '.include "a"' }); ok(neededFiles('include asm "a"', looped).length === 2, 'a loop of files is no trouble here');
  try { compileProject({ name: 'p', start: 1, scripts: [{ name: 'x', text: 'procedure q()\nend procedure' }, { name: 'main', text: 'cls\ninclude asm "a.asm"' }] }, { files: set({ 'a.asm': 'nop\nldq #1' }) }); ok(false, 'project error'); }
  catch (e) { const u = e as UBError; ok(u.script === 1 && u.line === 2 && u.inFile?.file === 'a.asm' && u.inFile.line === 2, 'project: the mistake keeps both places', u); }
}
// ---- mistakes
error('unknown instruction', 'nop\n  ldq #2', /a\.asm, line 2: "ldq" isn't a 6502 instruction/, 2);
error('unknown name', 'lda nowhere', /nothing called "nowhere"/, 1);
error('unknown name at a fixed place', '* = $c000\nnop\nlda nowhere', /nothing called "nowhere"/, 3);
error('no nameless label', 'bne +', /no label for "\+"/, 1); error('twice', 'a1: nop\nA1: nop', /already in line 1 as "a1"/, 2);
error('made from itself', 'q = r\nr = q\nlda q', /made from itself/); error('too far', 'q: .fill 200\nbne q', /too far/, 2); error('too far at a fixed place', '* = $c000\nq: .fill 200\nbne q', /too far/, 3);
error('byte', 'lda #300', /300 doesn't fit in a byte/, 1); error('address as a byte', 'q: lda #q', /use < for its low half/, 1); error('not zero page', 'q: lda (q),y', /zero page/, 1); error('mode', 'stx $1234,y', /can't be used like this/, 1);
error('macro', '.macro x() {', /Macros aren't supported/, 1); error('macro use', ' +border 2', /Macros \(border\)/, 1); error('if', '!if x {', /Conditions/, 1); error('loop', '.for (var i=0;i<3;i++) {', /Loops/, 1); error('braces', 'a1: {', /\{ \}/, 1);
{
  // a library two files import, inside one include asm and across two
  const lib = '#importonce\nlib: rts', two = '#import "l.asm"\nbee: jmp lib', files = set({ 'a.asm': '#import "l.asm"\n#import "b.asm"\ngo: jmp lib', 'b.asm': two, 'c.asm': '#import "l.asm"\nsea: jmp lib', 'l.asm': lib });
  const good = (src: string, what: string) => { try { compile(src, { files }); ok(true, what); } catch (e) { ok(false, what, (e as Error).message); } };
  good('include asm "a.asm"\ngo\nbee', '#importonce in one file'); good('include asm "a.asm"\ninclude asm "c.asm"\ngo\nsea', '#importonce across files');
  error('imported twice without it', '#import "l.asm"\n#import "l.asm"', /"lib" is already in/, 1, { files: { 'l.asm': 'lib: rts' } });
}
error('no file', '.include "z.asm"', /Can't find the file "z\.asm"/, 1); error('in the file in the file', '.include "z.asm"', /z\.asm, line 2: "ldq"/, 2, { files: { 'z.asm': '\nldq' } }); error('round and round', '.include "a.asm"', /includes itself/, 1);
error('a whole program', '* = $0801\n.byte 1', /program of its own/, 1); error('under BASIC', '* = $a000\nnop', /BASIC ROM/, 1); error('over the chips', '* = $cfff\nnop\nnop', /CFFF-\$D000/); error('two in one place', '* = $c000\nnop\nnop\n* = $c001\nnop', /same memory/);
error('address not plain', 'q: nop\n* = q+$1000', /plain number/, 2); error('back', 'nop\n* = * - 1', /goes back/, 2); error('quote', '.byte "abc', /closing quote/, 1); error('directive', '.wibble 3', /don't know "\.wibble"/, 1); error('divide', 'q = 1/0\nlda #q', /divides by 0/);
error('same name as a procedure', 'go: rts', /already a procedure/, 1, { basic: 'procedure go()\nend procedure' }); error('incbin range', '.incbin "b", 5', /has 3 bytes/, 1, { files: { b: 'abc' } });
{
  const bad = (src: string, want: RegExp, files = set({ 'a.asm': 'go: rts' })) => { try { compile(src, { files }); ok(false, src + ': compiled'); } catch (e) { ok(want.test((e as Error).message), src, (e as Error).message); } };
  bad('include asm "a.asm"\ngo 1, 2, 3, 4', /up to 3 values/); bad('include asm "a.asm"\ngo "x"', /numbers, not text/); bad('include asm "a.asm" as x', /needs no name/); bad('include asm "b.asm"', /Can't find/); bad('include asm "a.asm"\ninclude asm "a.asm"', /twice/); bad('include asm "a.asm"\ngoo', /Unknown command/);
  const w = compile('include asm "a.asm"\ngo = 1\nprint go', { files: set({ 'a.asm': 'go: rts // kick\n lda #1; sta $d020' }) }).warnings.map((x) => x.message).join('|');
  ok(/different places/.test(w) && /"sta \$d020" is left out/.test(w), 'warnings', w);
}
console.log(fails ? `${fails} of ${n} FAILED` : `assembler files: all ${n} checks passed`);
process.exit(fails ? 1 : 0);
