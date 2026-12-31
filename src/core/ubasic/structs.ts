// Structures: type enemy ... end type, dim foes(7) as enemy, foes(i).x.
//
// The parser turns every field into a variable or a list of its own, named "foes.x", so a field is
// as quick to reach as any other variable or list. What is left to do here, before the program is
// compiled: check that every structure and field exists, and turn whole ones (foes(1) = foes(2),
// swap) into work on their fields. A structure always has a dim, so procedures use the main
// program's without shared, as they do lists; a dim in a procedure makes one of its own.

import { walk, walkExprs } from './codegen';
import { closest } from './hints';
import { UBError, type Expr, type Pos, type Program, type Routine, type Stmt, type Target } from './parser';

type Struct = Stmt & { k: 'dimStruct' };

const err = (msg: string, at: Pos): never => { throw new UBError(msg, at.line, at.col); };

export function expandStructs(prog: Program): void {
  const main = new Map<string, Struct>(), own = new Map<Routine, Map<string, Struct>>();
  const others = new Map<string, Pos>();
  const collect = (body: Stmt[], r: Routine | null) => {
    const mine = new Map<string, Struct>();
    if (r) own.set(r, mine);
    walk(body, (s) => {
      if ((s.k === 'dim' || s.k === 'dimVar') && !s.name.includes('.')) others.set(s.name, s);
      if (s.k === 'includeFile' && s.name) others.set(s.name, s);
      if (s.k !== 'dimStruct') return;
      // lists belong to the whole program, wherever they're made
      const to = r && !s.list ? mine : main;
      if (to.has(s.name)) err(`"${s.name}" already has a dim`, s);
      if (r?.params.some((p) => p.name === s.name)) err(`"${s.name}" is already a parameter of "${r.name}"`, s);
      to.set(s.name, s);
    });
  };
  collect(prog.main, null);
  for (const r of prog.routines) collect(r.body, r);
  for (const s of [...main.values(), ...[...own.values()].flatMap((m) => [...m.values()])]) {
    if (others.has(s.name)) err(`"${s.name}" is a structure and something else too: give one of them another name`, s);
    if (prog.routines.some((r) => r.name === s.name)) err(`"${s.name}" is already a function or procedure`, s);
  }

  const run = (body: Stmt[], r: Routine | null) => {
    const find = (n: string): Struct | undefined => own.get(r!)?.get(n) ?? (r?.params.some((p) => p.name === n) ? undefined : main.get(n));
    const like = (s: Struct, f: string) => `${s.name}${s.list ? '(0)' : ''}.${f}`;
    /** a name in the program: a field that exists, or something that isn't a structure */
    const check = (name: string, idx: boolean, at: Pos, anyIdx = false) => {
      const dot = name.indexOf('.');
      if (dot < 0) {
        const s = find(name);
        if (s) err(`"${name}" is a whole ${s.type}: use one of its fields, like ${like(s, s.fields[0])}`, at);
        return;
      }
      const base = name.slice(0, dot), f = name.slice(dot + 1), s = find(base) ?? own.get(r!)?.get(base) ?? main.get(base);
      if (!s) {
        const near = closest(base, [...(own.get(r!)?.keys() ?? []), ...main.keys()]);
        return err(`"${base}" isn't a structure${near ? `. Did you mean ${near}?` : `. Make one with type, and then dim ${base} as its name`}`, at);
      }
      if (!s.fields.includes(f)) {
        const near = s.fields.find((x) => x.replace('$', '') === f.replace('$', '')) ?? closest(f, s.fields);
        err(`${s.type} has no field "${f}". ${near ? `Did you mean ${near}?` : `Its fields are ${s.fields.join(', ')}`}`, at);
      }
      if (!anyIdx && s.list && !idx) err(`"${base}" is a list: say which one, like ${like(s, f)}`, at);
      if (idx && !s.list) err(`"${base}" is one ${s.type}, not a list: write ${base}.${f}`, at);
    };
    const place = (t: Target) => check(t.name, !!t.idx, t);
    /** a whole structure: boss, or foes(i) */
    const whole = (e: Expr | Target): { s: Struct; t: Target } | null => {
      const x = 'k' in e ? (e.k === 'var' ? { ...e, idx: undefined } : e.k === 'call' ? { ...e, idx: e.args } : null) : e;
      const s = x && find(x.name);
      if (!x || !s) return null;
      if (s.list && !x.idx) err(`"${s.name}" is a list: say which one, like ${s.name}(0)`, x);
      if (!s.list && x.idx) err(`"${s.name}" is one ${s.type}, not a list`, x);
      return { s, t: { line: x.line, col: x.col, name: x.name, idx: x.idx } };
    };
    const pair = (st: Stmt, a: { s: Struct; t: Target }, b: { s: Struct; t: Target }, swap: boolean) => {
      if (a.s.type !== b.s.type) err(`"${a.s.name}" is a ${a.s.type} and "${b.s.name}" is a ${b.s.type}: only two of the same type can be ${swap ? 'swapped' : 'copied'}`, b.t);
      const { line, col } = st;
      for (const k of Object.keys(st)) delete (st as unknown as Record<string, unknown>)[k];
      Object.assign(st, { line, col, k: 'copyStruct', a: a.t, b: b.t, fields: a.s.fields, swap });
    };
    walk(body, (s) => {
      switch (s.k) {
        case 'assign': {
          const a = whole(s.target);
          if (!a) { place(s.target); break; }
          const b = whole(s.e);
          if (!b) return err(`"${a.s.name}" is a whole ${a.s.type}: set its fields, like ${like(a.s, a.s.fields[0])} = 5, or copy another ${a.s.type} into it`, s);
          pair(s, a, b, false);
          break;
        }
        case 'swap': {
          const a = whole(s.a), b = whole(s.b);
          if (a && b) pair(s, a, b, true); else { place(s.a); place(s.b); }
          break;
        }
        case 'input': case 'increase': place(s.target); break;
        case 'for': place(s.v); break;
        case 'read': case 'watch': s.targets.forEach(place); break;
        case 'shuffle': if (find(s.name)) err(`shuffle works on a plain list. For structures, swap ${s.name}(i), ${s.name}(random(0, i)) in a loop`, s); break;
        case 'sort': {
          const w = find(s.name);
          if (!w) { if (s.by) err(`"by" is for a list of structures. "${s.name}" isn't one`, s); break; }
          if (!w.list) err(`"${s.name}" is one ${w.type}, not a list`, s);
          if (!s.by) return err(`Say which field to sort by, like sort ${s.name} by ${w.fields[0]}`, s);
          check(`${s.name}.${s.by}`, true, s);
          s.fields = w.fields;
          break;
        }
        case 'shared':
          for (const n of s.names) if (own.get(r!)?.has(n)) err(`"${n}" is shared with the main program here, so it can't have a dim of its own too`, s);
          s.names = s.names.filter((n) => !main.has(n));
          break;
        case 'call':
          if (find(s.name)) err(`"${s.name}" is a structure: to change it write ${like(find(s.name)!, find(s.name)!.fields[0])} = value`, s);
          for (const e of s.args) {
            const w = (e.k === 'var' || e.k === 'call') && find(e.name);
            if (w) err(`A whole ${w.type} can't be given to a procedure. ${w.list ? 'Give it the number of the place, and use the list there' : 'Procedures can use it as it is'}, or give single fields`, e);
          }
          break;
        case 'asm':
          {
            const labels = new Set(s.lines.flatMap((l) => /^\s*([a-z_][a-z0-9_]*)\s*:/i.exec(l.text)?.[1].toLowerCase() ?? []));
            for (const l of s.lines) {
              // what the instruction works on: not its label, its name, texts or the comment
              const text = l.text.replace(/"[^"]*"|'.'/g, (q) => ' '.repeat(q.length)).replace(/;.*$|\/\/.*$/, '').toLowerCase();
              const from = /^\s*(?:[a-z_][a-z0-9_]*\s*:)?\s*[.!]?[a-z]*/.exec(text)![0].length;
              for (const m of text.slice(from).matchAll(/(?<![a-z0-9_$%.])[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?\$?/g)) {
                if (m[0].includes('.') || !labels.has(m[0])) check(m[0], false, { line: l.line, col: from + m.index + 1 }, true);
              }
            }
          }
          break;
      }
      // address of foes.x and size of foes.x are about the whole list
      const free = new Set<Expr>();
      walkExprs(s, (e) => {
        if (e.k === 'call' && (e.name === '$address' || e.name === '$size')) { const a = e.args[0]; free.add(a); if (a.k === 'var') check(a.name, false, a, true); }
        if ((e.k === 'var' || e.k === 'call') && !free.has(e)) check(e.name, e.k === 'call', e);
      });
    });
  };
  run(prog.main, null);
  for (const r of prog.routines) {
    // a default value is worked out where the procedure is called: it uses the main program's
    for (const p of r.params) if (p.def) run([{ line: r.line, col: r.col, k: 'return', e: p.def }], null);
    run(r.body, r);
  }
}
