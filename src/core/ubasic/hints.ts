// Friendlier mistakes: "did you mean", and what to write here instead of habits from other languages.

const FILES = 'Files aren\'t opened here: load "NAME" to address, and save "NAME" from address length n';
const FRACTIONS = 'Numbers are whole here. There are sin, cos and sqr';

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
  ['local', 'A variable you set in a procedure is its own already. To say so write dim name'],
  ['static', 'To keep a value between calls write keep name'],
  ['iif', 'To pick one of two values write either(condition, a, b)'],
  ['choice', 'To pick one of two values write either(condition, a, b)'],
  ['def', 'Write function name(a) ... end function, or procedure name ... end procedure'],
  ['true', 'Write 1 for true (anything but 0 counts as true)'],
  ['false', 'Write 0 for false'],
  ['inkey', 'The key just pressed is key: if key = K_SPACE then ...'],
  ['inkey$', 'The key just pressed is key: if key = K_SPACE then ...'],
  // the C64's own BASIC (see also from-basic.ts)
  ['get', 'To wait for a key write wait key. The key just pressed is key: if key = K_Q then ...'],
  ['on', 'To choose where to go write select x, then case 1, case 2 ... end select'],
  ['clr', 'Variables start empty here, so it isn\'t needed. To clear the screen write cls'],
  ['new', 'To start a new program use New above the editor'],
  ['list', 'The program is in the editor. To list a disk write directory'],
  ['run', 'To run the program press Ctrl+Enter or F5. To start again from the top, use label and goto'],
  ['cont', 'After a stop the program can\'t go on. To wait for the player write wait key'],
  ['open', FILES], ['close', FILES], ['cmd', FILES],
  ['verify', 'After a save, disk error says whether it went wrong'],
  ['int', 'Numbers are whole here, so it isn\'t needed: 7 / 2 is 3'],
  ['tab', 'To print at a place write print at column, row, "TEXT"'],
  ['spc', 'For spaces write repeat$(" ", 5), or print at column, row, "TEXT"'],
  ['fre', 'The free memory is shown under the program'],
  ['fn', 'Call a function by its own name: print double(5)'],
  ['usr', 'To run machine code write sys address, or put it between asm and end asm'],
  ['log', FRACTIONS], ['exp', FRACTIONS], ['tan', FRACTIONS], ['atn', FRACTIONS],
  ['ti', 'The clock is timer: 60 a second, and reset timer sets it to 0'],
  ['ti$', 'The clock is timer: 60 a second, and reset timer sets it to 0'],
  ['ntsc', 'To tell PAL from NTSC use frame rate: 50 on PAL, 60 on NTSC'],
  ['pal', 'To tell PAL from NTSC use frame rate: 50 on PAL, 60 on NTSC'],
  ['st', 'After load or save, disk error says whether it went wrong'],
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

/** What to write instead of a word of another language. */
export const otherWord = (word: string): string | undefined =>
  (/^(goto|gosub)\d+$/.test(word) ? 'Lines have no numbers here: to jump, write label again and goto again' : OTHER.get(word));

/** What to add to "Unknown command" or "never set" about a word, or undefined. */
export function hintFor(word: string, names: Iterable<string>): string | undefined {
  const other = otherWord(word);
  if (other) return other;
  const c = closest(word, names);
  return c && `Did you mean ${c}?`;
}
