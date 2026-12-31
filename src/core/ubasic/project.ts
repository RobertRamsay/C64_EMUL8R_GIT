// EMUL8R BASIC projects: a program made of several scripts, like Game Maker.
// The start script runs; the others hold functions, procedures, constants,
// arrays and sprites that every script can use. They're compiled together.
//
// A project is one text file (.ubp), so it's easy to keep and to pass around:
//
//   ' EMUL8R BASIC project
//   @project Catch the stars
//   @start main
//   @script main
//   ...the script's lines...
//   @script player
//   ...
//
// A script line that starts with @ is written as @@. The to-do list is '@todo lines above the
// first script (see todo.ts).

import { compileProgram, type CompileOptions, type CompileResult } from './codegen';
import { parse, SCRIPT_BREAK, UBError } from './parser';
import { isEmptyTodo, parseTodoLines, todoLines, type TodoList } from './todo';

export interface Script { name: string; text: string; /** a folder in the script list (only for keeping scripts tidy) */ folder?: string }
export interface Project { name: string; /** index of the script that runs */ start: number; scripts: Script[]; /** the to-do list, when there is one */ todo?: TodoList }

export const PROJECT_EXT = 'ubp';
const HEAD = "' EMUL8R BASIC project: open it in C64EMUL8R (EMUL8R BASIC, Open)";

export function writeProject(p: Project): string {
  const out = [HEAD, `@project ${p.name}`, `@start ${p.scripts[p.start]?.name ?? ''}`, ...todoLines(p.todo)];
  let folder = '';
  for (const s of p.scripts) {
    // @folder before the scripts that are in it (an empty @folder: the ones after are in none)
    if ((s.folder ?? '') !== folder) { folder = s.folder ?? ''; out.push(folder ? `@folder ${folder}` : '@folder'); }
    out.push(`@script ${s.name}`);
    out.push(...s.text.split('\n').map((l) => (l.startsWith('@') ? '@' + l : l)));
  }
  return out.join('\n') + '\n';
}

export function readProject(text: string): Project {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let name = 'project', startName = '', folder = '';
  const scripts: Script[] = [], tasks: string[] = [];
  let cur: string[] | null = null;
  const close = () => { if (cur && scripts.length) scripts[scripts.length - 1].text = cur.join('\n'); };
  lines.forEach((l, i) => {
    const m = /^@(project|start|script|folder)(?:\s+(.*))?$/.exec(l);
    if (m) {
      const v = (m[2] ?? '').trim();
      if (m[1] === 'project') name = v || name;
      else if (m[1] === 'start') startName = v;
      else if (m[1] === 'folder') folder = v;
      else { close(); scripts.push({ name: v || `script${scripts.length + 1}`, text: '', ...(folder ? { folder } : {}) }); cur = []; }
      return;
    }
    if (cur) cur.push(l.startsWith('@@') ? l.slice(1) : l);
    else if (l.startsWith("'@todo")) tasks.push(l);
    else if (l.trim() && !l.startsWith("'")) throw new Error(`This isn't an EMUL8R BASIC project (line ${i + 1})`);
  });
  close();
  if (!scripts.length) throw new Error('This project has no scripts');
  const start = Math.max(0, scripts.findIndex((s) => s.name.toLowerCase() === startName.toLowerCase()));
  const todo = parseTodoLines(tasks);
  return { name, start, scripts, ...(isEmptyTodo(todo) ? {} : { todo }) };
}

/** Why a script name can't be used, or null when it's fine. */
export function badScriptName(name: string, others: string[]): string | null {
  const n = name.trim();
  if (!n) return 'A script needs a name';
  if (n.length > 24) return 'Keep script names to 24 letters or fewer';
  if (!/^[a-z0-9_][a-z0-9_ -]*$/i.test(n)) return 'Use letters, numbers, spaces, - and _ in script names';
  if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `There's already a script called "${n}"`;
  return null;
}

/** Which commands may be outside a function or procedure in a script other than the start script. */
const DECLARATIONS = new Set(['dim', 'dimVar', 'dimStruct', 'spriteDefine', 'includeSprites', 'watch']);

export interface ProjectResult extends CompileResult {
  /** each script's first line in the joined program, less one (by script index) */
  offsets: number[];
}

/** The scripts in compile order (start first) joined, with where each begins. */
export function joinScripts(p: Project): { src: string; offsets: number[]; order: number[] } {
  const order = [p.start, ...p.scripts.map((_, i) => i).filter((i) => i !== p.start)];
  const offsets: number[] = new Array(p.scripts.length).fill(0);
  let line = 0;
  const parts: string[] = [];
  for (const i of order) {
    offsets[i] = line;
    const text = p.scripts[i].text;
    parts.push(text);
    line += text.split('\n').length;
  }
  return { src: parts.join(SCRIPT_BREAK + '\n'), offsets, order };
}

/** A line of the joined program -> the script it's in and its line there. */
function locate(line: number, offsets: number[], order: number[]): { script: number; line: number } {
  let script = order[0];
  for (const i of order) if (offsets[i] < line) script = i;
  return { script, line: line - offsets[script] };
}

function moved(e: UBError, offsets: number[], order: number[]): UBError {
  const at = locate(e.line, offsets, order);
  const out = new UBError(e.message, at.line, e.col);
  out.script = at.script;
  if (e.inFile) out.inFile = e.inFile;
  return out;
}

/** Compile all the scripts as one program. Mistakes come back as UBError with `script` set and the script's own line. */
export function compileProject(p: Project, opts: CompileOptions = {}): ProjectResult {
  const { src, offsets, order } = joinScripts(p);
  try {
    const prog = parse(src);
    // only the start script runs commands; elsewhere they'd never be reached
    const startEnd = offsets[order[1]] ?? Infinity;
    for (const s of prog.main.flatMap((x) => (x.k === 'group' ? x.body : [x]))) {
      if (s.line > startEnd && !DECLARATIONS.has(s.k)) {
        throw new UBError(`Only the start script (${p.scripts[p.start].name}) runs commands. In other scripts, put them inside a procedure or function`, s.line, s.col);
      }
    }
    const r = compileProgram(prog, opts);
    return {
      ...r,
      offsets,
      warnings: r.warnings.map((w) => moved(w, offsets, order)),
      lineMap: r.lineMap.map((m) => { const at = locate(m.line, offsets, order); return { ...m, script: at.script, line: at.line }; }),
      breakpoints: r.breakpoints?.map((b) => { const at = locate(b.line, offsets, order); return { ...b, script: at.script, line: at.line }; }),
      debug: r.debug && { ...r.debug, sites: r.debug.sites.map((d) => { const at = locate(d.line, offsets, order); return { ...d, script: at.script, line: at.line }; }) },
    };
  } catch (e) {
    if (e instanceof UBError) throw moved(e, offsets, order);
    throw e;
  }
}
