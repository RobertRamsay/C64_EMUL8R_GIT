// Ultimate BASIC command-line compiler: npm run ub -- game.ub [game.prg]
// Writes a .prg that runs on any C64 (or drag it onto C64EMUL8R).

import { readFileSync, writeFileSync } from 'node:fs';
import { compile } from '../src/core/ubasic/codegen';
import { UBError } from '../src/core/ubasic/parser';

const [src, out] = process.argv.slice(2);
if (!src) { console.error('Usage: npm run ub -- program.ub [program.prg]'); process.exit(2); }
const dest = out ?? src.replace(/\.ub$/i, '') + '.prg';
try {
  const r = compile(readFileSync(src, 'utf8'));
  for (const w of r.warnings) console.warn(`${src}:${w.line}:${w.col}: warning: ${w.message}`);
  writeFileSync(dest, r.prg);
  console.log(`${dest}: ${r.prg.length - 2} bytes, uses memory $0801-$${(r.end - 1).toString(16).toUpperCase().padStart(4, '0')}`);
} catch (e) {
  if (e instanceof UBError) { console.error(`${src}:${e.line}:${e.col}: ${e.message}`); process.exit(1); }
  throw e;
}
