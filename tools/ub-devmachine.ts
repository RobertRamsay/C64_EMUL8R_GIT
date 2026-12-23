/** Export a .ub program or .ubp project. Optionally check it using Dev Machine's own assembler.
 * node dist/tests/ub-devmachine.js <input> <out.json> [--build <C64DevMachine.exe>]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DM_START } from '../src/core/ubasic/codegen';
import { neededFiles } from '../src/core/ubasic/asmfile';
import { compileProject, readProject } from '../src/core/ubasic/project';
import { devMachineProject } from '../src/core/ubasic/devmachine';

const [input, output, flag, exe, extra] = process.argv.slice(2);
if (!input || !output || extra || (flag !== undefined && (flag !== '--build' || !exe))) {
  throw new Error('Usage: ub-devmachine.js <program.ub|project.ubp> <out.json> [--build <C64DevMachine.exe>]');
}
const file = resolve(input), out = resolve(output);
if (file === out || !/\.json$/i.test(out)) throw new Error('Choose a separate .json output file');
const text = readFileSync(file, 'utf8');
const program = /\.ubp$/i.test(file) ? readProject(text) : { name: basename(file), start: 0, scripts: [{ name: 'main', text }] };
const files = new Map<string, Uint8Array>();
for (let more = true; more;) {
  more = false;
  for (const { path } of neededFiles(program.scripts.map((s) => s.text).join('\n'), files)) {
    if (!files.has(path)) { files.set(path, new Uint8Array(readFileSync(resolve(dirname(file), path)))); more = true; }
  }
}
const r = compileProject(program, { files, source: true, devMachine: true });
const { project, summary } = devMachineProject(r, program.name);
writeFileSync(out, JSON.stringify(project));
console.log(out + ': ' + summary);
if (exe) {
  // A failed build must never pass by reading a previous .prg or log.
  const dir = mkdtempSync(join(dirname(out), 'cdm-check-'));
  try {
    const prg = join(dir, 'check.prg');
    execFileSync(resolve(exe), ['--cdm-buildtest', out, prg], { cwd: dir, windowsHide: true, timeout: 120000 });
    if (existsSync(prg + '.log')) console.log(readFileSync(prg + '.log', 'utf8').split('\n')[0]);
    const built = readFileSync(prg);
    const load = built.readUInt16LE(0);
    const compare = (what: string, at: number, want: Uint8Array) => {
      const diff = want.findIndex((v, i) => at + i < load || built[2 + at + i - load] !== v);
      if (diff >= 0) throw new Error(what + ' differs at $' + (at + diff).toString(16));
    };
    const src = r.source!;
    if (load !== 0x0801) throw new Error('Expected a BASIC program at $0801');
    if (src.org !== 0x0801) {
      const target = [src.org & 255, src.org >> 8];
      compare('Entry', DM_START, Uint8Array.from(r.basicOff
        ? [0xa9, 0x36, 0x85, 1, 0x20, ...target, 0xa9, 0x37, 0x85, 1, 0x60] : [0x4c, ...target]));
    }
    const at = src.org === 0x0801 ? DM_START : src.org;
    compare('Program', at, src.bytes.subarray(at - src.org));
    for (const f of src.fixed) compare(f.what, f.from, f.bytes);
    writeFileSync(out + '.prg', built);
    console.log('Program and fixed data match the compiler');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
