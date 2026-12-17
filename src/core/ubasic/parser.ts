// Ultimate BASIC: lexer and parser. Source text -> program tree.
// Capitals don't matter; statements end at a new line or ':'; comments start
// with ' or rem. Errors are thrown as UBError with a line and column.

export class UBError extends Error {
  constructor(message: string, readonly line: number, readonly col: number) { super(message); }
}

// ------------------------------------------------------------------ lexer
export type Tok =
  | { t: 'num'; v: number; line: number; col: number }
  | { t: 'str'; v: string; line: number; col: number }
  | { t: 'id'; v: string; line: number; col: number }
  | { t: 'op'; v: string; line: number; col: number }
  | { t: 'nl'; v: '\n'; line: number; col: number }
  | { t: 'eof'; v: ''; line: number; col: number };

const OPS2 = ['<=', '>=', '<>', '<<', '>>'];

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1, lineStart = 0;
  const col = () => i - lineStart + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { out.push({ t: 'nl', v: '\n', line, col: col() }); i++; line++; lineStart = i; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    // comments: ' or // anywhere, ; as the first thing on a line (elsewhere ; joins things in print)
    if (c === "'" || (c === '/' && src[i + 1] === '/') || (c === ';' && !src.slice(lineStart, i).trim())) {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    const start = col();
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      if (src[j] === '.' && /[0-9]/.test(src[j + 1] ?? '')) throw new UBError('Only whole numbers for now (fractions come later)', line, start);
      out.push({ t: 'num', v: parseInt(src.slice(i, j), 10), line, col: start }); i = j; continue;
    }
    if (c === '$' || c === '%') {
      const re = c === '$' ? /[0-9a-f]/i : /[01]/;
      let j = i + 1;
      while (j < src.length && re.test(src[j])) j++;
      if (j === i + 1) throw new UBError(c === '$' ? 'Expected hex digits after $' : 'Expected binary digits after %', line, start);
      out.push({ t: 'num', v: parseInt(src.slice(i + 1, j), c === '$' ? 16 : 2), line, col: start }); i = j; continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"' && src[j] !== '\n') j++;
      if (src[j] !== '"') throw new UBError('This text is missing its closing "', line, start);
      out.push({ t: 'str', v: src.slice(i + 1, j), line, col: start }); i = j + 1; continue;
    }
    if (/[a-z_]/i.test(c)) {
      let j = i;
      while (j < src.length && /[a-z0-9_]/i.test(src[j])) j++;
      if (src[j] === '$') j++;
      const word = src.slice(i, j).toLowerCase();
      i = j;
      if (word === 'rem') { while (i < src.length && src[i] !== '\n') i++; continue; }
      out.push({ t: 'id', v: word, line, col: start }); continue;
    }
    const two = src.slice(i, i + 2);
    if (OPS2.includes(two)) { out.push({ t: 'op', v: two, line, col: start }); i += 2; continue; }
    if ('+-*/(),;:=<>'.includes(c)) { out.push({ t: 'op', v: c, line, col: start }); i++; continue; }
    throw new UBError(`Unexpected character "${c}"`, line, start);
  }
  out.push({ t: 'nl', v: '\n', line, col: col() });
  out.push({ t: 'eof', v: '', line, col: col() });
  return out;
}

// ------------------------------------------------------------------ tree
export interface Pos { line: number; col: number; /** for blocks: the line of their closing word (next, end while...) */ endLine?: number }

export type Expr = Pos & (
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'var'; name: string }
  | { k: 'un'; op: '-' | 'not'; e: Expr }
  | { k: 'bin'; op: string; l: Expr; r: Expr }
  /** a function call, an array element or a built-in like abs(x) */
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'seed' }
  | { k: 'reg'; which: 'border' | 'background' | 'ink'; idx?: Expr }
);

export type Target = { name: string; idx?: Expr[] } & Pos;

export type PrintItem = { e: Expr } | { sep: ';' | ',' };

export type Stmt = Pos & (
  | { k: 'assign'; target: Target; e: Expr }
  | { k: 'print'; at?: [Expr, Expr]; items: PrintItem[] }
  | { k: 'cls' }
  | { k: 'reg'; which: 'border' | 'background' | 'ink'; idx?: Expr; e: Expr }
  | { k: 'if'; cond: Expr; then: Stmt[]; elifs: { cond: Expr; body: Stmt[] }[]; else?: Stmt[] }
  | { k: 'for'; v: Target; from: Expr; to: Expr; step?: Expr; body: Stmt[] }
  | { k: 'repeatN'; count: Expr; body: Stmt[] }
  | { k: 'repeatUntil'; body: Stmt[]; cond: Expr }
  | { k: 'while'; cond: Expr; body: Stmt[] }
  | { k: 'forever'; body: Stmt[] }
  | { k: 'exit' }
  | { k: 'continue' }
  | { k: 'select'; e: Expr; cases: { values: Expr[]; body: Stmt[] }[]; else?: Stmt[] }
  | { k: 'label'; name: string }
  | { k: 'goto'; name: string }
  | { k: 'gosub'; name: string }
  | { k: 'return'; e?: Expr }
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'end' }
  | { k: 'poke'; addr: Expr; e: Expr }
  | { k: 'waitFrames'; n?: Expr }
  | { k: 'waitSeconds'; n: Expr }
  | { k: 'waitKey' }
  | { k: 'seed'; e: Expr }
  | { k: 'randomize' }
  | { k: 'dim'; name: string; dims: number[] }
  | { k: 'shared'; names: string[] }
);

export interface Param { name: string; def?: Expr }
export interface Routine extends Pos { name: string; isFunction: boolean; params: Param[]; body: Stmt[] }
export interface Program { main: Stmt[]; routines: Routine[]; /** where the machine code goes (code at $C000) */ codeAt?: { addr: number } & Pos }

// ------------------------------------------------------------------ names

export const COLOURS: Record<string, number> = {
  black: 0, white: 1, red: 2, cyan: 3, purple: 4, green: 5, blue: 6, yellow: 7, orange: 8, brown: 9,
  light_red: 10, dark_grey: 11, grey: 12, light_green: 13, light_blue: 14, light_grey: 15,
};

/** Built-in functions and how many values they take (-1 = any). */
export const BUILTINS: Record<string, [number, number]> = {
  abs: [1, 1], sgn: [1, 1], min: [2, 2], max: [2, 2], hi: [1, 1], lo: [1, 1], peek: [1, 1], peekw: [1, 1],
  rnd: [1, 1], random: [2, 2], chance: [1, 1], choose: [1, 255],
};

/** Words that can't be variable names. */
export const RESERVED = new Set([
  'if', 'then', 'else', 'elseif', 'end', 'endif', 'for', 'to', 'step', 'next', 'repeat', 'until', 'while', 'wend', 'forever',
  'exit', 'continue', 'select', 'case', 'goto', 'gosub', 'return', 'label', 'procedure', 'function', 'call', 'print',
  'cls', 'border', 'background', 'ink', 'poke', 'pokew', 'wait', 'randomize', 'dim', 'const', 'shared',
  'and', 'or', 'xor', 'not', 'mod', 'rem', ...Object.keys(BUILTINS),
]);

// ------------------------------------------------------------------ parser

type Ender = string; // 'end if', 'next', 'until', 'else', 'case', ...

export function parse(src: string): Program {
  return new Parser(lex(src)).program();
}

class Parser {
  private p = 0;
  private consts = new Map<string, number>();
  private routines: Routine[] = [];
  private codeAt?: { addr: number } & Pos;
  private statements = 0;
  private inRoutine: Routine | null = null;

  constructor(private toks: Tok[]) {}

  // --- token helpers
  private get tok(): Tok { return this.toks[this.p]; }
  /** the current token's kind (a method, so TypeScript doesn't narrow it across p++) */
  private kind(): Tok['t'] { return this.toks[this.p].t; }
  private peek(n = 1): Tok { return this.toks[Math.min(this.p + n, this.toks.length - 1)]; }
  private next(): Tok { return this.toks[this.p++]; }
  private isId(v?: string, t: Tok = this.tok): boolean { return t.t === 'id' && (v === undefined || t.v === v); }
  private isOp(v: string, t: Tok = this.tok): boolean { return t.t === 'op' && t.v === v; }
  private atEol(): boolean { return this.kind() === 'nl' || this.kind() === 'eof' || this.isOp(':'); }
  private err(msg: string, t: Tok = this.tok): never { throw new UBError(msg, t.line, t.col); }
  private desc(t: Tok): string {
    return t.t === 'nl' ? 'the end of the line' : t.t === 'eof' ? 'the end of the program' : t.t === 'str' ? `"${t.v}"` : `"${t.v}"`;
  }
  private expectOp(v: string, what?: string): void {
    if (!this.isOp(v)) this.err(`Expected ${what ?? `"${v}"`} but found ${this.desc(this.tok)}`);
    this.p++;
  }
  private acceptOp(v: string): boolean { if (this.isOp(v)) { this.p++; return true; } return false; }
  private acceptId(v: string): boolean { if (this.isId(v)) { this.p++; return true; } return false; }
  private expectId(v: string): void {
    if (!this.isId(v)) this.err(`Expected "${v}" but found ${this.desc(this.tok)}`);
    this.p++;
  }
  private name(what: string): Tok & { t: 'id' } {
    const t = this.tok;
    if (t.t !== 'id') this.err(`Expected ${what} but found ${this.desc(t)}`);
    if (RESERVED.has(t.v)) this.err(`"${t.v}" is a command word, so it can't be used as ${what}`);
    if (t.v.startsWith('c_')) this.err(`Names starting with C_ are colours, so "${t.v}" can't be used as ${what}`);
    if (t.v.endsWith('$')) this.err('Text variables come in a later version');
    this.p++;
    return t as Tok & { t: 'id' };
  }
  private skipNewlines(): void { while (this.kind() === 'nl' || this.isOp(':')) this.p++; }
  private endStatement(): void {
    if (!this.atEol()) this.err(`Didn't expect ${this.desc(this.tok)} here`);
  }
  private pos(t: Tok = this.tok): Pos { return { line: t.line, col: t.col }; }

  // --- program
  program(): Program {
    const main = this.block([]);
    if (this.tok.t !== 'eof') this.err(`Didn't expect ${this.desc(this.tok)} here`);
    return { main, routines: this.routines, codeAt: this.codeAt };
  }

  /** Is the next thing one of these block enders? ('end x' is two words.) */
  private atEnder(enders: Ender[]): Ender | null {
    const t = this.tok;
    if (t.t !== 'id') return null;
    for (const e of enders) {
      const [a, b] = e.split(' ');
      if (t.v !== a) continue;
      if (!b) return e;
      if (this.isId(b, this.peek())) return e;
    }
    // single-word spellings
    const alias: Record<string, Ender> = { endif: 'end if', wend: 'end while', elseif: 'else' };
    if (alias[t.v] && enders.includes(alias[t.v])) return alias[t.v];
    return null;
  }

  private block(enders: Ender[]): Stmt[] {
    const out: Stmt[] = [];
    for (;;) {
      this.skipNewlines();
      if (this.kind() === 'eof') {
        if (enders.length) this.err(`This block is missing its "${enders[enders.length - 1]}"`);
        return out;
      }
      if (this.atEnder(enders)) return out;
      // a stray ender, e.g. "next" with no "for"
      const stray = this.atEnder(['end if', 'end while', 'end repeat', 'end forever', 'end select', 'end function', 'end procedure', 'next', 'until', 'else', 'case']);
      if (stray) this.err(`"${stray}" without a matching start`);
      const s = this.statement();
      if (s) out.push(s);
      if (!this.atEol() && this.tok.t !== 'eof') this.endStatement();
    }
  }

  private statement(): Stmt | null {
    this.statements++;
    const t = this.tok;
    const at = this.pos(t);
    if (t.t !== 'id') this.err(`A line can't start with ${this.desc(t)}`);
    const w = t.v;
    switch (w) {
      case 'print': this.p++; return { ...at, ...this.print() };
      case 'cls': this.p++; return { ...at, k: 'cls' };
      case 'border': case 'ink': {
        this.p++; this.acceptOp('=');
        return { ...at, k: 'reg', which: w, e: this.expr() };
      }
      case 'background': {
        this.p++;
        let idx: Expr | undefined;
        if (this.acceptOp('(')) { idx = this.expr(); this.expectOp(')'); }
        this.acceptOp('=');
        return { ...at, k: 'reg', which: 'background', idx, e: this.expr() };
      }
      case 'if': this.p++; return { ...this.ifStmt(), ...at };
      case 'for': {
        this.p++;
        const v = this.target();
        this.expectOp('=', '"=" after the loop variable');
        const from = this.expr();
        this.expectId('to');
        const to = this.expr();
        const step = this.acceptId('step') ? this.expr() : undefined;
        const body = this.block(['next']);
        const endLine = this.tok.line;
        this.p++; // next
        if (this.kind() === 'id' && !this.atEol()) {
          if (this.tok.v !== v.name) this.err(`This "next" is for "${this.tok.v}", but the loop is for "${v.name}"`);
          this.p++;
        }
        return { ...at, endLine, k: 'for', v, from, to, step, body };
      }
      case 'repeat': {
        this.p++;
        if (this.atEol()) {
          const body = this.block(['until']);
          const endLine = this.tok.line;
          this.p++;
          return { ...at, endLine, k: 'repeatUntil', body, cond: this.expr() };
        }
        const count = this.expr();
        this.acceptId('times');
        if (this.acceptOp(':') && !(this.kind() === 'nl')) {
          // one-line form: repeat 3: a: b
          const body: Stmt[] = [];
          while (!(this.kind() === 'nl' || this.kind() === 'eof')) {
            if (this.atEnder(['end repeat'])) { this.p += 2; break; }
            const s = this.statement(); if (s) body.push(s);
            if (!this.acceptOp(':')) break;
          }
          return { ...at, k: 'repeatN', count, body };
        }
        const body = this.block(['end repeat']);
        const endLine = this.tok.line;
        this.p += 2;
        return { ...at, endLine, k: 'repeatN', count, body };
      }
      case 'while': {
        this.p++;
        const cond = this.expr();
        const body = this.block(['end while']);
        const endLine = this.tok.line;
        this.p += this.isId('wend') ? 1 : 2;
        return { ...at, endLine, k: 'while', cond, body };
      }
      case 'forever': {
        this.p++;
        const body = this.block(['end forever']);
        const endLine = this.tok.line;
        this.p += 2;
        return { ...at, endLine, k: 'forever', body };
      }
      case 'code':
        if (this.isId('at', this.peek())) {
          if (this.statements > 1 || this.inRoutine) this.err('"code at" must be the first line of the program (before any other command)');
          this.p += 2;
          this.codeAt = { ...at, addr: this.constExpr('the code address') & 0xffff };
          return null;
        }
        break;
      case 'exit': this.p++; return { ...at, k: 'exit' };
      case 'continue': this.p++; return { ...at, k: 'continue' };
      case 'select': {
        this.p++;
        this.acceptId('case');
        const e = this.expr();
        const cases: { values: Expr[]; body: Stmt[] }[] = [];
        let els: Stmt[] | undefined;
        this.skipNewlines();
        while (this.isId('case')) {
          this.p++;
          if (this.acceptId('else')) { els = this.block(['end select']); break; }
          const values = [this.expr()];
          while (this.acceptOp(',')) values.push(this.expr());
          cases.push({ values, body: this.block(['case', 'end select']) });
        }
        if (!this.atEnder(['end select'])) this.err('Expected "case" or "end select"');
        this.p += 2;
        return { ...at, k: 'select', e, cases, else: els };
      }
      case 'label': {
        this.p++;
        const n = this.name('a label name');
        this.acceptOp(':');
        return { ...at, k: 'label', name: n.v };
      }
      case 'goto': case 'gosub': {
        this.p++;
        const n = this.name('a label name');
        return { ...at, k: w, name: n.v };
      }
      case 'return': {
        this.p++;
        if (this.atEol()) return { ...at, k: 'return' };
        if (!this.inRoutine?.isFunction) this.err('Only a function can return a value');
        return { ...at, k: 'return', e: this.expr() };
      }
      case 'call': {
        this.p++;
        const n = this.name('a procedure name');
        const args = this.isOp('(') ? this.argList() : [];
        return { ...at, k: 'call', name: n.v, args };
      }
      case 'end': this.p++; return { ...at, k: 'end' };
      case 'stop': this.err('"stop" comes in a later version; use "end" to finish the program');
      // eslint-disable-next-line no-fallthrough
      case 'poke': {
        this.p++;
        const addr = this.expr(); this.expectOp(',');
        return { ...at, k: 'poke', addr, e: this.expr() };
      }
      case 'wait': {
        this.p++;
        if (this.acceptId('frame')) return { ...at, k: 'waitFrames' };
        if (this.acceptId('frames')) return { ...at, k: 'waitFrames', n: this.expr() };
        if (this.acceptId('key')) return { ...at, k: 'waitKey' };
        const n = this.expr();
        if (this.acceptId('seconds') || this.acceptId('second')) return { ...at, k: 'waitSeconds', n };
        if (this.acceptId('frames') || this.acceptId('frame')) return { ...at, k: 'waitFrames', n };
        this.err('Expected "wait frame", "wait frames n", "wait n seconds" or "wait key"');
      }
      // eslint-disable-next-line no-fallthrough
      case 'random': {
        if (this.isId('seed', this.peek())) {
          this.p += 2; this.acceptOp('=');
          return { ...at, k: 'seed', e: this.expr() };
        }
        this.err('Did you mean "random seed n"? random(a, b) gives a number to use in a sum');
      }
      // eslint-disable-next-line no-fallthrough
      case 'randomize': this.p++; return { ...at, k: 'randomize' };
      case 'dim': {
        this.p++;
        const n = this.name('an array name');
        this.expectOp('(');
        const dims = [this.constExpr('an array size')];
        if (this.acceptOp(',')) dims.push(this.constExpr('an array size'));
        if (this.isOp(',')) this.err('Arrays can have one or two sizes, like dim map(40, 25)');
        this.expectOp(')');
        if (dims.some((d) => d < 0 || d > 8000)) this.err('An array size must be between 0 and 8000');
        return { ...at, k: 'dim', name: n.v, dims };
      }
      case 'const': {
        this.p++;
        const n = this.name('a constant name');
        this.expectOp('=');
        this.consts.set(n.v, this.constExpr('a constant value'));
        return null;
      }
      case 'shared': {
        this.p++;
        if (!this.inRoutine) this.err('"shared" is only for inside a function or procedure');
        const names = [this.name('a variable name').v];
        while (this.acceptOp(',')) names.push(this.name('a variable name').v);
        return { ...at, k: 'shared', names };
      }
      case 'function': case 'procedure': {
        if (this.inRoutine) this.err(`A ${w} can't be inside another function or procedure`);
        this.p++;
        const n = this.name(`a ${w} name`);
        const params: Param[] = [];
        if (this.acceptOp('(') && !this.acceptOp(')')) {
          do {
            if (this.isId('byref')) this.err('"byref" comes in a later version');
            const pn = this.name('a parameter name').v;
            const def = this.acceptOp('=') ? this.expr() : undefined;
            if (!def && params.some((q) => q.def)) this.err('Parameters with a default value must come last');
            params.push({ name: pn, def });
          } while (this.acceptOp(','));
          this.expectOp(')');
        }
        const r: Routine = { ...at, name: n.v, isFunction: w === 'function', params, body: [] };
        this.inRoutine = r;
        r.body = this.block([`end ${w}`]);
        r.endLine = this.tok.line;
        this.inRoutine = null;
        this.p += 2;
        this.routines.push(r);
        return null;
      }
      case 'byte': case 'word': case 'number': case 'text':
        if (this.peek().t === 'id') this.err('Variable types come in a later version: all numbers are whole numbers from -32768 to 32767');
        break;
      case 'include': this.err('"include" comes with projects in a later version');
      // eslint-disable-next-line no-fallthrough
      case 'asm': this.err('"asm" blocks come in a later version');
    }
    if (w === 'else' || w === 'next' || w === 'until' || w === 'case') this.err(`"${w}" without a matching start`);
    if (RESERVED.has(w) && !BUILTINS[w]) this.err(`"${w}" can't start a line`);
    // assignment, array assignment or procedure call
    const nameTok = this.name('a variable or procedure name');
    if (this.isOp('=')) { this.p++; return { ...at, k: 'assign', target: { ...at, name: nameTok.v }, e: this.expr() }; }
    if (this.isOp('(')) {
      // a(1) = 5  or  proc(1, 2)
      const save = this.p;
      const args = this.argList();
      if (this.acceptOp('=')) return { ...at, k: 'assign', target: { ...at, name: nameTok.v, idx: args }, e: this.expr() };
      if (this.atEol()) return { ...at, k: 'call', name: nameTok.v, args };
      this.p = save;
    }
    // proc 1, 2   or   proc
    const args: Expr[] = [];
    if (!this.atEol()) {
      args.push(this.expr(true));
      while (this.acceptOp(',')) args.push(this.expr(true));
    }
    return { ...at, k: 'call', name: nameTok.v, args };
  }

  private target(): Target {
    const t = this.name('a variable name');
    return { line: t.line, col: t.col, name: t.v };
  }

  private print(): { k: 'print'; at?: [Expr, Expr]; items: PrintItem[] } {
    let at: [Expr, Expr] | undefined;
    if (this.acceptId('at')) {
      const x = this.expr(); this.expectOp(',', '"," between the column and the row');
      const y = this.expr();
      at = [x, y];
      if (!this.atEol()) { if (!this.acceptOp(',')) this.expectOp(';', '"," after the row'); }
      else return { k: 'print', at, items: [{ sep: ';' }] };
    }
    const items: PrintItem[] = [];
    while (!this.atEol() && !this.isId('else')) {
      if (this.isOp(';') || this.isOp(',')) { items.push({ sep: this.next().v as ';' | ',' }); continue; }
      if (items.length && !('sep' in items[items.length - 1])) this.err('Put ";" or "," between the things to print');
      items.push({ e: this.expr(true) });
    }
    return { k: 'print', at, items };
  }

  private ifStmt(): Stmt & { k: 'if' } {
    const cond = this.expr();
    const hasThen = this.acceptId('then');
    const pos = { line: 0, col: 0 };
    // one-line form: if c then a : b else c : d
    if (hasThen && !(this.kind() === 'nl')) {
      const then: Stmt[] = [];
      let els: Stmt[] | undefined;
      let into = then;
      for (;;) {
        if (this.isId('else')) { this.p++; els = into = []; continue; }
        if (this.kind() === 'nl' || this.kind() === 'eof') break;
        // "if x then label" is not supported: be explicit
        const s = this.statement(); if (s) into.push(s);
        if (!this.acceptOp(':')) {
          if (this.isId('else')) continue;
          if (!(this.kind() === 'nl' || this.kind() === 'eof')) this.endStatement();
          break;
        }
      }
      return { ...pos, k: 'if', cond, then, elifs: [], else: els };
    }
    const then = this.block(['else', 'end if']);
    const elifs: { cond: Expr; body: Stmt[] }[] = [];
    let els: Stmt[] | undefined;
    while (this.atEnder(['else', 'end if']) === 'else') {
      if (this.isId('elseif')) { this.p++; }
      else {
        this.p++; // else
        if (!this.isId('if')) { els = this.block(['end if']); break; }
        this.p++;
      }
      const c = this.expr();
      this.acceptId('then');
      elifs.push({ cond: c, body: this.block(['else', 'end if']) });
    }
    this.p += this.isId('endif') ? 1 : 2;
    return { ...pos, k: 'if', cond, then, elifs, else: els };
  }

  private argList(): Expr[] {
    this.expectOp('(');
    const args: Expr[] = [];
    if (this.acceptOp(')')) return args;
    do args.push(this.expr()); while (this.acceptOp(','));
    this.expectOp(')', '")" or ","');
    return args;
  }

  private constExpr(what: string): number {
    const t = this.tok;
    const v = foldConst(this.expr());
    if (v === undefined) this.err(`${what[0].toUpperCase() + what.slice(1)} must be a fixed number`, t);
    return v;
  }

  // --- expressions, lowest precedence first
  expr(allowText = false): Expr {
    const e = this.orExpr();
    if (e.k === 'str' && !allowText) throw new UBError('Text can only be printed for now (text variables come later)', e.line, e.col);
    return e;
  }
  private binLevel(ops: string[], nextLevel: () => Expr): Expr {
    let l = nextLevel();
    for (;;) {
      const t = this.tok;
      const op = (t.t === 'op' || t.t === 'id') && ops.includes(t.v) ? t.v : null;
      if (!op) return l;
      this.p++;
      const r = nextLevel();
      l = { line: t.line, col: t.col, k: 'bin', op, l, r };
    }
  }
  private orExpr(): Expr { return this.binLevel(['or', 'xor'], () => this.andExpr()); }
  private andExpr(): Expr { return this.binLevel(['and'], () => this.notExpr()); }
  private notExpr(): Expr {
    const t = this.tok;
    if (this.acceptId('not')) return { line: t.line, col: t.col, k: 'un', op: 'not', e: this.notExpr() };
    return this.cmpExpr();
  }
  private cmpExpr(): Expr { return this.binLevel(['=', '<>', '<', '>', '<=', '>='], () => this.shiftExpr()); }
  private shiftExpr(): Expr { return this.binLevel(['<<', '>>'], () => this.addExpr()); }
  private addExpr(): Expr { return this.binLevel(['+', '-'], () => this.mulExpr()); }
  private mulExpr(): Expr { return this.binLevel(['*', '/', 'mod'], () => this.unary()); }
  private unary(): Expr {
    const t = this.tok;
    if (this.acceptOp('-')) return { line: t.line, col: t.col, k: 'un', op: '-', e: this.unary() };
    if (this.acceptOp('+')) return this.unary();
    return this.primary();
  }
  private primary(): Expr {
    const t = this.tok;
    const at = this.pos(t);
    if (t.t === 'num') {
      this.p++;
      if (t.v > 65535) this.err('Numbers go up to 65535');
      return { ...at, k: 'num', v: t.v };
    }
    if (t.t === 'str') { this.p++; return { ...at, k: 'str', v: t.v }; }
    if (this.acceptOp('(')) { const e = this.expr(); this.expectOp(')'); return e; }
    if (t.t !== 'id') this.err(`Expected a number or a name but found ${this.desc(t)}`);
    const w = t.v;
    if (w.startsWith('c_')) {
      const c = COLOURS[w.slice(2).replace('gray', 'grey')];
      if (c === undefined) this.err(`There's no colour called ${w.toUpperCase()}. The colours are C_BLACK, C_WHITE, C_RED, C_CYAN, C_PURPLE, C_GREEN, C_BLUE, C_YELLOW, C_ORANGE, C_BROWN, C_LIGHT_RED, C_DARK_GREY, C_GREY, C_LIGHT_GREEN, C_LIGHT_BLUE and C_LIGHT_GREY`);
      this.p++;
      return { ...at, k: 'num', v: c };
    }
    if (w === 'random' && this.isId('seed', this.peek())) { this.p += 2; return { ...at, k: 'seed' }; }
    if (w === 'border' || w === 'ink') { this.p++; return { ...at, k: 'reg', which: w }; }
    if (w === 'background') {
      this.p++;
      let idx: Expr | undefined;
      if (this.acceptOp('(')) { idx = this.expr(); this.expectOp(')'); }
      return { ...at, k: 'reg', which: 'background', idx };
    }
    if (BUILTINS[w]) {
      this.p++;
      if (!this.isOp('(')) this.err(`"${w}" needs its value in brackets, like ${w}(10)`);
      const args = this.argList();
      const [lo, hi] = BUILTINS[w];
      if (args.length < lo || args.length > hi) this.err(lo === hi ? `"${w}" takes ${lo} value${lo > 1 ? 's' : ''}` : `"${w}" takes at least ${lo} value${lo > 1 ? 's' : ''}`, t);
      return { ...at, k: 'call', name: w, args };
    }
    if (this.consts.has(w)) { this.p++; return { ...at, k: 'num', v: this.consts.get(w)! }; }
    const n = this.name('a value');
    if (this.isOp('(')) return { ...at, k: 'call', name: n.v, args: this.argList() };
    return { ...at, k: 'var', name: n.v };
  }
}

/** The value of an expression made only of fixed numbers, else undefined. Wraps to 16 bits like the C64 does. */
export function foldConst(e: Expr): number | undefined {
  const w = (v: number) => ((v & 0xffff) ^ 0x8000) - 0x8000;
  switch (e.k) {
    case 'num': return w(e.v);
    case 'un': {
      const v = foldConst(e.e);
      if (v === undefined) return undefined;
      return e.op === '-' ? w(-v) : w(~v);
    }
    case 'bin': {
      const a = foldConst(e.l), b = foldConst(e.r);
      if (a === undefined || b === undefined) return undefined;
      switch (e.op) {
        case '+': return w(a + b);
        case '-': return w(a - b);
        case '*': return w(Math.imul(a, b));
        case '/': return b === 0 ? undefined : w(Math.trunc(a / b));
        case 'mod': return b === 0 ? undefined : w(a % b);
        case 'and': return w(a & b);
        case 'or': return w(a | b);
        case 'xor': return w(a ^ b);
        case '<<': return w(a << (b & 15));
        case '>>': return w(a >> (b & 15));
        case '=': return a === b ? -1 : 0;
        case '<>': return a !== b ? -1 : 0;
        case '<': return a < b ? -1 : 0;
        case '>': return a > b ? -1 : 0;
        case '<=': return a <= b ? -1 : 0;
        case '>=': return a >= b ? -1 : 0;
      }
      return undefined;
    }
    case 'call': {
      if (e.name === 'hi' || e.name === 'lo' || e.name === 'abs' || e.name === 'sgn') {
        const v = foldConst(e.args[0]);
        if (v === undefined) return undefined;
        if (e.name === 'hi') return ((v & 0xffff) >> 8);
        if (e.name === 'lo') return v & 0xff;
        if (e.name === 'abs') return w(Math.abs(v));
        return Math.sign(v);
      }
      if (e.name === 'min' || e.name === 'max') {
        const a = foldConst(e.args[0]), b = foldConst(e.args[1]);
        if (a === undefined || b === undefined) return undefined;
        return e.name === 'min' ? Math.min(a, b) : Math.max(a, b);
      }
      return undefined;
    }
  }
  return undefined;
}
