// Ultimate BASIC's built-in library, written in Ultimate BASIC: commands that
// are easy to say in BASIC on top of a machine-code one (plot, char). Only the
// procedures a program uses are compiled in. Their names start with ub_.

import { parse, type CmdOp, type Routine } from './parser';

export const LIB_SOURCE = `
' fill x, y, w, h, char, colour: a block of the text screen
procedure ub_fill(x, y, w, h, ch, col)
  for j = y to y + h - 1
    for i = x to x + w - 1
      char(i, j) = ch
      charcolour(i, j) = col
    next
  next
end procedure

' box x1, y1 to x2, y2 (line is machine code: rt_line)
procedure ub_box(x1, y1, x2, y2)
  line x1, y1 to x2, y1
  line x2, y1 to x2, y2
  line x2, y2 to x1, y2
  line x1, y2 to x1, y1
end procedure

' filled box x1, y1 to x2, y2
procedure ub_fbox(x1, y1, x2, y2)
  xa = min(x1, x2)
  xb = max(x1, x2)
  for y = min(y1, y2) to max(y1, y2)
    for x = xa to xb
      plot x, y
    next
  next
end procedure

' circle x, y, r (midpoint: eight points at a time)
procedure ub_circle(cx, cy, r)
  x = r
  y = 0
  e = 1 - r
  while x >= y
    plot cx + x, cy + y
    plot cx + y, cy + x
    plot cx - y, cy + x
    plot cx - x, cy + y
    plot cx - x, cy - y
    plot cx - y, cy - x
    plot cx + y, cy - x
    plot cx + x, cy - y
    y = y + 1
    if e < 0 then
      e = e + y + y + 1
    else
      x = x - 1
      e = e + y + y - x - x + 1
    end if
  end while
end procedure
`;

/** the library procedure behind a command */
export const LIB_FOR: Partial<Record<CmdOp, string>> = { fill: 'ub_fill', box: 'ub_box', fbox: 'ub_fbox', circle: 'ub_circle' };

/** what the machine code view calls them */
export const LIB_NAMES: Record<string, string> = { ub_fill: 'fill (built in)', ub_box: 'box (built in)', ub_fbox: 'filled box (built in)', ub_circle: 'circle (built in)' };

let parsed: Routine[] | null = null;

/** A fresh copy of the library's procedures (marked lib). */
export function libRoutines(): Routine[] {
  parsed ??= parse(LIB_SOURCE).routines;
  // the tree is never changed by the code generator, so sharing it is fine
  return parsed.map((r) => ({ ...r, lib: true }));
}
