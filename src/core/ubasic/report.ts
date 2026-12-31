// The compile report: what a program is made of and where everything is, as plain text to read or
// keep. The compiler collects the facts (CompileOptions.report); this puts them into words.

import type { ProjectResult } from './project';

export interface ReportPart {
  kind: 'main' | 'procedure' | 'function' | 'library' | 'asm' | 'runtime' | 'text' | 'include';
  name: string;
  from: number;
  /** first address after it */
  to: number;
  /** a procedure or function nothing calls */
  unused?: boolean;
}

export interface ReportVar {
  name: string;
  /** the procedure or function it belongs to (none: the main program) */
  owner?: string;
  kind: 'number' | 'text' | 'list' | 'text list';
  from: number;
  size: number;
  unused?: 'never used' | 'set but never read';
}

export interface ReportData {
  parts: ReportPart[];
  vars: ReportVar[];
  /** bytes of the compiler's own work space among the variables */
  work: number;
  options: [string, string][];
  /** the C64 Ultimate features the program uses */
  ultimate: string[];
}

export interface ReportAbout {
  name: string;
  path?: string;
  date: Date;
  version: string;
  /** the machine the emulator is set to be */
  machine?: string;
  /** mistakes and warnings, as the editor words them */
  errors: string[];
  warnings: string[];
}

const hex = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');
const num = (v: number) => String(v).replace(/\B(?=(\d{3})+$)/g, ',');
const bytes = (v: number) => `${num(v)} byte${v === 1 ? '' : 's'}`;
const two = (v: number) => String(v).padStart(2, '0');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Rows in columns: the first to the left, sizes to the right (their heading starts with a space). */
function table(head: string[], rows: string[][]): string[] {
  const right = head.map((x) => x.startsWith(' ')), all = [head.map((x) => x.trim()), ...rows];
  const wide = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  return all.map((r) => ('  ' + r.map((c, i) => (right[i] ? c.padStart(wide[i]) : c.padEnd(wide[i]))).join('  ')).trimEnd());
}

/** result: null when the program has a mistake in it. */
export function compileReport(result: ProjectResult | null, about: ReportAbout): string {
  const d = about.date, out: string[] = [];
  const title = (t: string) => out.push('', t, '-'.repeat(t.length));
  out.push('EMUL8R BASIC compile report', '===========================');
  out.push(...[
    ['Program', about.name],
    ['File', about.path || 'not saved yet'],
    ['Compiled', `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`],
    ['Made with', `C64EMUL8R ${about.version}`],
    ...(about.machine ? [['Emulating', about.machine]] : []),
    ...(result?.report ? [['Runs on', result.report.ultimate.length ? `C64 Ultimate (it uses ${result.report.ultimate.join(', ')})` : result.sid2 ? 'a C64 with a second SID chip, or the C64 Ultimate' : 'any C64, and the C64 Ultimate']] : []),
    ['Result', result ? `compiled${about.warnings.length ? `, with ${about.warnings.length} warning${about.warnings.length === 1 ? '' : 's'}` : ', no problems'}` : 'NOT compiled'],
  ].map(([k, v]) => `${k.padEnd(10)} ${v}`));
  if (about.errors.length) { title('Mistakes'); out.push(...about.errors.map((x) => '  ' + x)); }
  if (about.warnings.length) { title('Warnings'); out.push(...about.warnings.map((x) => '  ' + x)); }
  const r = result?.report;
  if (!result || !r) return out.join('\n') + '\n';

  title('Size');
  const sum = (...kinds: ReportPart['kind'][]) => r.parts.filter((p) => kinds.includes(p.kind)).reduce((n, p) => n + p.to - p.from, 0);
  const vars = r.vars.reduce((n, v) => n + v.size, 0);
  const place = (from: number, to: number) => `${hex(from)}-${hex(to - 1)}`;
  const sizes: [string, number, string][] = [
    ['Your program', sum('main', 'procedure', 'function'), ''],
    ['Built-in commands it uses', sum('library', 'runtime'), ''],
    ['Assembler files', sum('asm'), ''],
    ['Text and data', sum('text'), ''],
    ...r.parts.filter((p) => p.kind === 'include').map((p): [string, number, string] => [`Included ${p.name}`, p.to - p.from, place(p.from, p.to)]),
    ...(result.sprites ? [[`Sprite pictures (${(result.sprites.to - result.sprites.from) / 64})`, result.sprites.to - result.sprites.from, place(result.sprites.from, result.sprites.to)] as [string, number, string]] : []),
    ...(result.blobs ?? []).map((b): [string, number, string] => [b.what[0].toUpperCase() + b.what.slice(1), b.to - b.from, place(b.from, b.to)]),
    ['Variables', vars + r.work, 'not in the file'],
    ...(result.bitmap ? [['Bitmap', 0x2000, '$2000-$3FFF, not in the file'] as [string, number, string]] : []),
  ];
  out.push(...table(['What', ' Bytes', 'Where'], sizes.filter(([, n]) => n).map(([a, n, w]) => [a, num(n), w])));
  out.push('', `  The .prg file is ${bytes(result.prg.length)} (${Math.ceil(result.prg.length / 254)} blocks on a disk).`,
    `  Code and data run from ${hex(result.start)} to ${hex(result.codeEnd - 1)}; with the variables the program ends at ${hex(result.end - 1)}.`);

  title('Main program, procedures and functions');
  const own = r.parts.filter((p) => p.kind === 'main' || p.kind === 'procedure' || p.kind === 'function');
  out.push(...table(['Name', 'Kind', 'Start', 'End', ' Bytes'], own.map((p) => [p.name, p.kind === 'main' ? '' : p.kind, hex(p.from), hex(p.to - 1), num(p.to - p.from)])));
  out.push('', `  Total: ${bytes(sum('main', 'procedure', 'function'))}`);

  title('Variables');
  const inside = (v: ReportVar) => v.owner ?? 'main program';
  if (r.vars.length) out.push(...table(['Name', 'Belongs to', 'Kind', 'Start', 'End', ' Bytes'], r.vars.map((v) => [v.name, inside(v), v.kind, hex(v.from), hex(v.from + v.size - 1), num(v.size)])));
  out.push(...(r.vars.length ? [''] : []), `  Total: ${bytes(vars)} in ${r.vars.length} variable${r.vars.length === 1 ? '' : 's'}, and ${bytes(r.work)} of work space for the program itself`);

  title('Not used');
  const idle = own.filter((p) => p.unused), waste = r.vars.filter((v) => v.unused && !idle.some((p) => p.name === v.owner));
  if (idle.length) out.push(...table(['Never called', 'Kind', ' Bytes'], idle.map((p) => [p.name, p.kind, num(p.to - p.from)])));
  if (idle.length && waste.length) out.push('');
  if (waste.length) out.push(...table(['Variable', 'Belongs to', 'Why', ' Bytes'], waste.map((v) => [v.name, inside(v), v.unused!, num(v.size)])));
  if (!idle.length && !waste.length) out.push('  Nothing: everything in the program is used.');
  else out.push('', `  Total: ${bytes([...idle.map((p) => p.to - p.from), ...waste.map((v) => v.size)].reduce((a, b) => a + b, 0))}`);

  title('Settings');
  out.push(...table(['Setting', 'Value'], r.options));
  return out.join('\n') + '\n';
}
