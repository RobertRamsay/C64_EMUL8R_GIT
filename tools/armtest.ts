// The ARM emulation (src/core/mpe/arm.ts) against the PC's own processor: tools/arm/armtest.c, compiled for both.
//   CLANG=<folder with clang, ld.lld and llvm-objcopy> node dist/tests/armtest.js      (after node build.mjs --tests)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArmCpu, DTCM } from '../src/core/mpe/arm';

const dir = process.env.CLANG;
if (!dir) { console.log('(CLANG not set: the ARM emulation was not compared with a real processor)'); process.exit(0); }
const out = mkdtempSync(join(tmpdir(), 'armtest-')), tool = (n: string, a: string[]) => execFileSync(join(dir, n), a, { stdio: ['ignore', 'pipe', 'inherit'] });
const src = 'tools/arm/armtest.c', same = ['-ffreestanding', '-fwrapv', '-fno-strict-aliasing', '-ffp-contract=off', '-w'];
tool('clang', [...same, '-O1', '-fno-builtin', src, '-o', join(out, 'pc.exe')]);
const want = execFileSync(join(out, 'pc.exe')).toString().trim().split(/\r?\n/).map((l) => l.split(' '));
writeFileSync(join(out, 'm.ld'), 'SECTIONS { . = 0x18000; .text : { KEEP(*(.entry)) *(.text*) *(.rodata*) . = ALIGN(8); } .data 0x20014000 : { *(.data*) . = ALIGN(8); } .bss (NOLOAD) : { *(.bss*) *(COMMON) } /DISCARD/ : { *(.ARM.*) *(.comment) } }');
let fails = 0, n = 0;
for (const level of ['-O0', '-O1', '-O2', '-O3', '-Os']) {
  const o = join(out, 'a.o'), elf = join(out, 'a.elf');
  tool('clang', ['--target=thumbv7em-none-eabihf', '-mcpu=cortex-m7', '-mfpu=fpv5-d16', '-mthumb', ...same, level, '-c', src, '-o', o]);
  tool('clang', ['--target=thumbv7em-none-eabihf', '-mcpu=cortex-m7', '-ffreestanding', '-O2', '-fno-builtin', '-w', '-c', 'tools/arm/runtime.c', '-o', join(out, 'r.o')]);
  tool('ld.lld', ['-e', 'entry', '-T', join(out, 'm.ld'), o, join(out, 'r.o'), '-o', elf]);
  const part = (s: string) => { const f = join(out, 'p.bin'); tool('llvm-objcopy', ['-O', 'binary', `--only-section=${s}`, elf, f]); return new Uint8Array(readFileSync(f)); };
  const cpu = new ArmCpu();
  cpu.loadCode(0x18000, part('.text')); cpu.view(DTCM + 0x14000, 0x30000, true).set(part('.data'));
  const started = performance.now(), bad: string[] = [];
  want.forEach(([name, v], k) => {
    cpu.r[13] = DTCM + 0x50000; n++;
    try {
      const at = cpu.call(0x18001, [k, 3000, DTCM + 0x50000]), got = cpu.ld32(DTCM + 0x50000) >>> 0;
      if (!at || cpu.text(at) !== name) bad.push(`${name}: not run`); else if (String(got) !== v) bad.push(name);
      if (cpu.r[13] !== DTCM + 0x50000) bad.push(`${name}: stack`);
    } catch (e) { bad.push(`${name}: ${(e as Error).message}`); }
  });
  const ms = performance.now() - started;
  fails += bad.length;
  console.log(`${level}: ${bad.length ? 'FAIL ' + bad.join(', ') : 'the same'} · ${(cpu.count / 1e6).toFixed(0)} million instructions, ${(cpu.count / ms / 1000).toFixed(0)} a microsecond`);
}
console.log(fails ? `${fails} of ${n} FAILED` : `ARM emulation: all ${n} results as on the PC`);
process.exit(fails ? 1 : 0);
