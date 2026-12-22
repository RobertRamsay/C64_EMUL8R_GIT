// Friendlier mistakes: "did you mean", and what to write here instead of habits from other languages.

/** Commands and values of other languages, and what does it in EMUL8R BASIC. */
const OTHER = new Map<string, string>([
  ['let', 'Leave out "let": a = 5 is enough'],
  ['color', 'For the text colour write ink C_WHITE; see also border and background'],
  ['colour', 'For the text colour write ink C_WHITE; see also border and background'],
  ['break', 'To leave a loop write exit'],
  ['locate', 'To print at a place write print at column, row, "TEXT"'],
  ['gotoxy', 'To print at a place write print at column, row, "TEXT"'],
  ['sleep', 'To wait write wait 1 seconds or wait 50 frames'],
  ['delay', 'To wait write wait 1 seconds or wait 50 frames'],
  ['pause', 'To wait write wait 1 seconds or wait key'],
  ['sub', 'Write procedure name ... end procedure'],
  ['def', 'Write function name(a) ... end function, or procedure name ... end procedure'],
  ['true', 'Write 1 for true (anything but 0 counts as true)'],
  ['false', 'Write 0 for false'],
  ['inkey', 'The key just pressed is key: if key = K_SPACE then ...'],
  ['inkey$', 'The key just pressed is key: if key = K_SPACE then ...'],
]);

/** How many letters to add, drop, change or swap to make b out of a. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The closest of some names to a misspelt one, if one is close enough to be likely. */
export function closest(word: string, names: Iterable<string>): string | undefined {
  if (word.length < 3) return undefined;
  let best: string | undefined;
  let least = word.length < 6 ? 2 : 3; // one slip in a short word, two in a longer one
  for (const n of names) {
    if (n === word || n.length < 3 || n.endsWith('$') !== word.endsWith('$')) continue;
    const d = distance(word, n);
    if (d < least) { best = n; least = d; }
  }
  return best;
}

/** What to add to "Unknown command" or "never set" about a word, or undefined. */
export function hintFor(word: string, names: Iterable<string>): string | undefined {
  const other = OTHER.get(word);
  if (other) return other;
  const c = closest(word, names);
  return c && `Did you mean ${c}?`;
}
