// Drawing into the graphics a running program shows: finds the byte and bits behind a pixel of the
// debugger's charset / screen / bitmap views, and keeps the edits so they can be undone one by one
// or all put back at once.

/** What the Graphics panel shows. charset: 32 x 8 characters; screen, bitmap: 40 x 25 cells. */
export interface PixelView {
  kind: 'charset' | 'screen' | 'bitmap';
  charset: number; screen: number; bitmap: number;
  /** multicolour (on a text screen only the cells whose colour RAM has bit 3 set) */
  mc: boolean;
  ecm: boolean;
}

/** The byte behind a pixel, and its colour's place in it: 1 bit, or 2 in multicolour (then the pixel is 2 wide). */
export interface PixelSpot { addr: number; shift: number; bits: 1 | 2; cell: number; /** character code (charset, screen) */ code?: number }

export const viewSize = (v: Pick<PixelView, 'kind'>): [number, number] => (v.kind === 'charset' ? [256, 64] : [320, 200]);

export function locatePixel(v: PixelView, x: number, y: number, read: (a: number) => number, colorRam: ArrayLike<number>): PixelSpot | null {
  const [w, h] = viewSize(v);
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  if (v.ecm && v.mc) return null; // the VIC shows black
  const cell = (y >> 3) * (w >> 3) + (x >> 3), row = y & 7;
  let addr: number, code: number | undefined, mc = v.mc;
  if (v.kind === 'bitmap') {
    if (v.ecm) return null;
    addr = v.bitmap + cell * 8 + row;
  } else {
    code = v.kind === 'charset' ? cell : read((v.screen + cell) & 0xffff);
    if (v.kind === 'screen') {
      if (v.ecm) code &= 63;
      mc = v.mc && !!(colorRam[cell] & 8);
    }
    addr = v.charset + code * 8 + row;
  }
  return { addr: addr & 0xffff, shift: mc ? 6 - (x & 6) : 7 - (x & 7), bits: mc ? 2 : 1, cell, code };
}

export const spotValue = (s: PixelSpot, byte: number): number => (byte >> s.shift) & (s.bits === 2 ? 3 : 1);
export function withSpot(s: PixelSpot, byte: number, slot: number): number {
  const m = s.bits === 2 ? 3 : 1;
  return (byte & ~(m << s.shift) & 0xff) | ((slot & m) << s.shift);
}

/** never changed once its stroke has ended: snapshots share it */
type Step = Map<number, { before: number; after: number }>;
export interface EditsSnapshot { undo: Step[]; redo: Step[]; stroke: Step | null; touched: Map<number, { orig: number; now: number }> }

/** The edits made to a program's memory. A byte the program itself has changed since is left alone by
 *  undo, redo and revert: putting an old value there would damage what the program is doing. */
export class PixelEdits {
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private stroke: Step | null = null;
  /** every byte that differs from the program's own: its value then, and the one drawn */
  private touched = new Map<number, { orig: number; now: number }>();
  private snap: EditsSnapshot | null = null;

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  /** bytes that are not as the program left them */
  get changed(): number { return this.touched.size; }

  begin(): void { this.end(); this.snap = null; this.stroke = new Map(); }

  set(ram: Uint8Array, addr: number, value: number): void {
    const before = ram[addr];
    if (before === value) return;
    this.snap = null;
    if (!this.stroke) this.stroke = new Map();
    const s = this.stroke.get(addr);
    // rewritten by the program in the middle of a stroke: undo goes back to the newer value
    if (s && s.after === before) s.after = value; else this.stroke.set(addr, { before, after: value });
    this.put(ram, addr, value);
  }

  /** Ends the stroke: one undo step. */
  end(): void {
    const s = this.stroke;
    this.stroke = null;
    if (!s) return;
    this.snap = null;
    for (const [a, e] of s) if (e.before === e.after) s.delete(a);
    if (!s.size) return;
    this.undoStack.push(s);
    if (this.undoStack.length > 500) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  /** Both return how many bytes were put back and how many the program had changed (left alone); null = nothing to do. */
  undo(ram: Uint8Array): { done: number; skipped: number } | null { this.end(); return this.move(ram, this.undoStack, this.redoStack, true); }
  redo(ram: Uint8Array): { done: number; skipped: number } | null { this.end(); return this.move(ram, this.redoStack, this.undoStack, false); }

  /** Puts every drawn byte back as the program had it, and forgets the history. */
  revert(ram: Uint8Array): { done: number; skipped: number } {
    this.end();
    let done = 0, skipped = 0;
    for (const [a, t] of this.touched) { if (ram[a] === t.now) { ram[a] = t.orig; done++; } else skipped++; }
    this.forget();
    return { done, skipped };
  }

  /** Forgets everything without touching memory (another program was loaded). */
  forget(): void { this.snap = null; this.touched.clear(); this.undoStack.length = 0; this.redoStack.length = 0; this.stroke = null; }

  /** A file was loaded over this stretch of memory: what was drawn there is gone. */
  drop(addr: number, length: number): void {
    const rest = <T>(m: Map<number, T>) => new Map([...m].filter(([a]) => ((a - addr) & 0xffff) >= length));
    this.snap = null;
    this.touched = rest(this.touched);
    if (this.stroke) this.stroke = rest(this.stroke);
    this.undoStack = this.undoStack.map(rest).filter((s) => s.size);
    this.redoStack = this.redoStack.map(rest).filter((s) => s.size);
  }

  /** The history as it is now, to go with a saved state of the memory (made anew only after a change). */
  snapshot(): EditsSnapshot {
    return this.snap ??= {
      undo: this.undoStack.slice(), redo: this.redoStack.slice(), touched: new Map(this.touched),
      stroke: this.stroke && new Map([...this.stroke].map(([a, e]) => [a, { ...e }])),
    };
  }
  /** The memory went back to a saved state: so does the history. A stroke cut off there is a step of its own. */
  restore(s: EditsSnapshot): void {
    this.undoStack = s.undo.slice(); this.redoStack = s.redo.slice(); this.touched = new Map(s.touched);
    this.stroke = s.stroke && new Map([...s.stroke].map(([a, e]) => [a, { ...e }]));
    this.snap = null;
    this.end();
  }

  private move(ram: Uint8Array, from: Step[], to: Step[], back: boolean): { done: number; skipped: number } | null {
    const s = from.pop();
    if (!s) return null;
    this.snap = null;
    let done = 0, skipped = 0;
    for (const [a, e] of s) {
      if (ram[a] !== (back ? e.after : e.before)) { skipped++; continue; }
      this.put(ram, a, back ? e.before : e.after); done++;
    }
    to.push(s);
    return { done, skipped };
  }

  private put(ram: Uint8Array, a: number, v: number): void {
    const t = this.touched.get(a);
    const orig = t && t.now === ram[a] ? t.orig : ram[a];
    ram[a] = v;
    if (v === orig) this.touched.delete(a); else this.touched.set(a, { orig, now: v });
  }
}
