// EMUL8R BASIC command-line compiler: npm run ub -- game.ub [game.prg]
// (or a project: npm run ub -- game.ubp). Writes a .prg that runs on any C64
// (or drag it onto C64EMUL8R). Included files are found next to the source.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { neededFiles } from '../src/core/ubasic/asmfile';
import { UBError } from '../src/core/ubasic/parser';
import { compileProject, readProject, PROJECT_EXT, type Project } from '../src/core/ubasic/project';

const [src, out] = process.argv.slice(2);
if (!src) { console.error('Usage: npm run ub -- program.ub (or project.ubp) [program.prg]'); process.exit(2); }
const dest = out ?? src.replace(/\.(ub|ubp)$/i, '') + '.prg';
const text = readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
const isProject = src.toLowerCase().endsWith('.' + PROJECT_EXT);
const p: Project = isProject ? readProject(text) : { name: 'program', start: 0, scripts: [{ name: src, text }] };
const files = new Map<string, Uint8Array>();
// an assembler file can name more files: go round until there are no new ones
for (let more = true; more;) {
  more = false;
  for (const { path: f } of neededFiles(p.scripts.map((s) => s.text).join('\n'), files)) {
    const path = isAbsolute(f) ? f : join(dirname(src), f);
    if (!files.has(f) && existsSync(path)) { files.set(f, readFileSync(path)); more = true; }
  }
}
const where = (e: UBError) => `${isProject ? `${src} [${p.scripts[e.script ?? 0]?.name}]` : src}:${e.line}:${e.col}`;
try {
  const r = compileProject(p, { files });
  for (const w of r.warnings) console.warn(`${where(w)}: warning: ${w.message}`);
  writeFileSync(dest, r.prg);
  console.log(`${dest}: ${r.prg.length - 2} bytes, uses memory $0801-$${(r.end - 1).toString(16).toUpperCase().padStart(4, '0')}`);
} catch (e) {
  if (e instanceof UBError) { console.error(`${where(e)}: ${e.message}`); process.exit(1); }
  throw e;
}
