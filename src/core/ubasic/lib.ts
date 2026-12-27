// EMUL8R BASIC's built-in library, written in EMUL8R BASIC: commands that
// are easy to say in BASIC on top of a machine-code one (plot, char). Only the
// procedures a program uses are compiled in. Their names start with ub_.

import { parse, type CmdOp, type Routine } from './parser';

export const LIB_SOURCE = `
' fill x, y, w, h, char, colour: a block of the text screen
procedure ub_fill(x, y, w, h, ch, col)
  n = min(x + w, 40) - max(x, 0)
  x = max(x, 0)
  if n > 0 then
    for j = max(y, 0) to min(y + h, 25) - 1
      fill memory at ub_screen() + j * 40 + x length n with ch
      fill memory at 55296 + j * 40 + x length n with col
    next
  end if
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
  xa = max(min(x1, x2), 0)
  xb = min(max(x1, x2), 319)
  if xa <= xb then
    for y = max(min(y1, y2), 0) to min(max(y1, y2), 199)
      ub_span xa, xb, y
    next
  end if
end procedure

' filled circle x, y, r (the same points as circle, joined across)
procedure ub_fcircle(cx, cy, r)
  x = r
  y = 0
  e = 1 - r
  while x >= y
    filled box cx - x, cy + y to cx + x, cy + y
    filled box cx - x, cy - y to cx + x, cy - y
    if e >= 0 or x = y then
      filled box cx - y, cy + x to cx + y, cy + x
      filled box cx - y, cy - x to cx + y, cy - x
    end if
    y = y + 1
    if e < 0 then
      e = e + y + y + 1
    else
      x = x - 1
      e = e + y + y - x - x + 1
    end if
  end while
end procedure

' print centre row, text
procedure ub_centre(row, t$)
  print at max(40 - len(t$), 0) / 2, row, t$
end procedure

' distance(x1, y1, x2, y2): halved until the squares fit, then doubled back
function ub_distance(x1, y1, x2, y2)
  a = abs(x2 - x1)
  b = abs(y2 - y1)
  s = 1
  while a > 180 or b > 180
    a = (a + 1) / 2
    b = (b + 1) / 2
    s = s + s
  end while
  return ub_usqr(a * a + b * b) * s
end function

' digits$(n, width): zeros in front
function ub_digits$(n, w)
  t$ = str$(abs(n))
  w = min(w, TEXTMAX)
  if n < 0 then w = w - 1
  while len(t$) < w
    t$ = "0" + t$
  end while
  if n < 0 then t$ = "-" + t$
  return t$
end function

' repeat$(text, n)
function ub_repeat$(t$, n)
  while n > 0 and len(r$) < TEXTMAX
    r$ = r$ + t$
    n = n - 1
  end while
  return r$
end function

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
export const LIB_FOR: Partial<Record<CmdOp, string>> = { fill: 'ub_fill', box: 'ub_box', fbox: 'ub_fbox', circle: 'ub_circle', fcircle: 'ub_fcircle' };

/** the library function behind a built-in function */
export const LIB_FUNCS: Record<string, string> = { distance: 'ub_distance', 'digits$': 'ub_digits$', 'repeat$': 'ub_repeat$' };

/** what the machine code view calls them */
export const LIB_NAMES: Record<string, string> = { ub_fill: 'fill (built in)', ub_box: 'box (built in)', ub_fbox: 'filled box (built in)', ub_circle: 'circle (built in)', ub_fcircle: 'filled circle (built in)', ub_centre: 'print centre (built in)',
  ub_distance: 'distance (built in)', 'ub_digits$': 'digits$ (built in)', 'ub_repeat$': 'repeat$ (built in)' };

const parsed = new Map<number, Routine[]>();

/** A fresh copy of the library's procedures (marked lib), for texts of up to textMax characters. */
export function libRoutines(textMax = 80): Routine[] {
  let lib = parsed.get(textMax);
  if (!lib) parsed.set(textMax, lib = parse(LIB_SOURCE.replace(/TEXTMAX/g, String(textMax))).routines);
  // the tree is never changed by the code generator, so sharing it is fine
  return lib.map((r) => ({ ...r, lib: true }));
}
