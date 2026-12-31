// Finds text written while a bitmap is on the screen. The text screen then holds the bitmap's
// colours, so each printed letter shows as a coloured square (or not at all) - and nothing in the
// program looks wrong. This follows the screen mode through the program and only reports a line
// when the bitmap is on every way there: with any doubt it says nothing.

import { walk, walkExprs } from './codegen';
import { foldConst, UBError, type Expr, type Program, type Stmt } from './parser';

/** what is on the screen: undefined = the program never gets here, 'either' = it depends */
type Screen = 'text' | 'bitmap' | 'either' | undefined;

const join = (a: Screen, b: Screen): Screen => (a === undefined ? b : b === undefined || a === b ? a : 'either');

/** the statements that write on the text screen, and what to say about them */
function writes(s: Stmt): string | undefined {
  const letters = (what: string) => `The screen shows a bitmap here, so ${what} makes coloured squares (or nothing) instead of letters. ` +
    'To write on the bitmap use draw text. For the text screen write mode M_TEXT first';
  switch (s.k) {
    case 'print': case 'printCentre': return s.items.length ? letters('print') : undefined;
    case 'input': return letters('input');
    case 'cls': return 'The screen shows a bitmap here, and cls spoils its colours. To clear it use bitmap clear. For the text screen write mode M_TEXT first';
    case 'disk': return s.op === 'directory' ? letters('directory') : undefined;
  }
  return undefined;
}

/** Is this address certainly not one that changes the mode or an interrupt? Screen + i and colours + i are the usual ones. */
function harmless(addr: Expr): boolean {
  const to = foldConst(addr);
  if (to !== undefined) return ![0xd011, 0xd018, 0xdd00, 0x0314, 0x0315, 0x0316, 0x0317, 0xfffe, 0xffff].includes(to & 0xffff);
  if (addr.k !== 'bin' || addr.op !== '+') return false;
  const part = (e: Expr): boolean => { const c = foldConst(e); return c !== undefined ? ((c & 0xffff) >= 0x0400 && (c & 0xffff) < 0xc000) || ((c & 0xffff) >= 0xd019 && (c & 0xffff) < 0xdc00) : e.k === 'bin' && e.op === '+' && (part(e.l) || part(e.r)); };
  return part(addr);
}

/** Might something change the VIC-II's mode behind the program's back (a split screen, say)? Then the mode isn't known here. */
function ownModes(p: Program): boolean {
  let own = false;
  const look = (body: Stmt[]) => walk(body, (s) => {
    if ((s.k === 'poke' || s.k === 'pokew') && !harmless(s.addr)) own = true;
    if (s.k === 'includeFile' && s.kind === 'asm') own = true;
    // machine code that sets up an interrupt or the mode; sys to anything but the KERNAL might
    if (s.k === 'asm' && s.lines.some((l) => /\$0?31[4-7]\b|\$fff[ef]\b|\$d01[18]\b|\$dd00\b|\b(78[89]|79[01]|53265|53272|56576)\b/i.test(l.text))) own = true;
    if (s.k === 'cmd' && s.op === 'sys') { const to = foldConst(s.args[0]); if (to === undefined || (to & 0xffff) < 0xe000) own = true; }
    if (s.k === 'onRaster') split.add(s.name);
  });
  const split = new Set<string>();
  look(p.main);
  p.routines.forEach((r) => look(r.body));
  // what runs on a raster line can do it at any moment, also through what it calls
  for (const n of split) {
    const r = p.routines.find((x) => x.name === n);
    if (r) walk(r.body, (s) => { if (s.k === 'asm') own = true; if (s.k === 'call') split.add(s.name); });
  }
  return own;
}

export function bitmapTextWarnings(p: Program): UBError[] {
  if (ownModes(p)) return [];
  const routines = new Map(p.routines.map((r) => [r.name, r]));
  /** the screen at each statement that writes, all ways there together */
  const seen = new Map<Stmt, Screen>();
  /** the screen after a routine that starts with this one, and at labels (from anywhere: a procedure can jump out to one); these
   *  only ever go from unknown to 'either', so going round until nothing changes comes to an end */
  const after = new Map<string, Screen>(), labels = new Map<string, Screen>();
  let changed = true;
  const add = (m: Map<string, Screen>, key: string, v: Screen) => {
    const now = join(m.get(key), v);
    if (now !== m.get(key)) { m.set(key, now); changed = true; }
  };
  let done = new Set<string>();

  const call = (name: string, at: Screen): Screen => {
    const r = routines.get(name);
    if (!r || at === undefined) return at;
    const key = `${name}|${at}`;
    if (!done.has(key)) {
      done.add(key);
      add(after, key, run(r.body, at, { name, out: (v) => add(after, key, v), leave: [] }));
    }
    return after.get(key);
  };

  interface Where { name: string; /** return */ out: (v: Screen) => void; /** the loops round this */ leave: { exit: Screen; next: Screen }[] }

  const loop = (body: Stmt[], at: Screen, w: Where, endless: boolean, once: boolean): Screen => {
    let start = at;
    for (;;) {
      const l = { exit: undefined as Screen, next: undefined as Screen };
      w.leave.push(l);
      const end = join(run(body, start, w), l.next);
      w.leave.pop();
      const again = join(start, end);
      if (again === start) return endless ? l.exit : join(l.exit, once ? end : again);
      start = again;
    }
  };

  const run = (body: Stmt[], start: Screen, w: Where): Screen => {
    let at = start;
    for (const s of body) {
      if (s.k === 'label') { at = join(at, labels.get(s.name)); continue; }
      // (a label inside a block can be reached even when the block's start can't: look anyway)
      walkExprs(s, (e) => { if (e.k === 'call' && routines.has(e.name)) at = call(e.name, at); });
      if (writes(s)) seen.set(s, join(seen.get(s), at));
      switch (s.k) {
        case 'showPicture': if (at) at = 'bitmap'; break;
        case 'cmd':
          if (s.op === 'mode' && at) { const m = foldConst(s.args[0]); at = m === undefined ? 'either' : m === 3 || m === 4 ? 'bitmap' : 'text'; }
          else if (s.op === 'sys' && at) at = 'either';
          break;
        // machine code can do anything
        case 'asm': if (at) at = 'either'; break;
        case 'call': at = routines.has(s.name) ? call(s.name, at) : at && 'either'; break;
        case 'goto': add(labels, s.name, at); at = undefined; break;
        case 'gosub': add(labels, s.name, at); if (at) at = after.get('gosub'); break;
        case 'return': w.out(at); at = undefined; break;
        case 'end': at = undefined; break;
        case 'exit': { const l = w.leave[w.leave.length - 1]; if (l) l.exit = join(l.exit, at); at = undefined; break; }
        case 'continue': { const l = w.leave[w.leave.length - 1]; if (l) l.next = join(l.next, at); at = undefined; break; }
        case 'group': at = run(s.body, at, w); break;
        // the first value of a keep: done one time, not the others
        case 'once': at = join(at, run(s.body, at, w)); break;
        case 'if': case 'select': {
          let out = s.else ? run(s.else, at, w) : at;
          const ways = s.k === 'if' ? [s.then, ...s.elifs.map((e) => e.body)] : s.cases.map((c) => c.body);
          for (const b of ways) out = join(out, run(b, at, w));
          at = out;
          break;
        }
        case 'forever': at = loop(s.body, at, w, true, true); break;
        case 'repeatUntil': at = loop(s.body, at, w, false, true); break;
        case 'for': case 'while': case 'repeatN': at = loop(s.body, at, w, false, false); break;
      }
    }
    return at;
  };

  while (changed) {
    changed = false;
    done = new Set();
    seen.clear();
    run(p.main, 'text', { name: '', out: (v) => add(after, 'gosub', v), leave: [] });
  }
  return [...seen].filter(([, at]) => at === 'bitmap').map(([s]) => new UBError(writes(s)!, s.line, s.col));
}
