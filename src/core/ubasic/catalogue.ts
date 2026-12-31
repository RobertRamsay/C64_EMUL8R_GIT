// EMUL8R BASIC command catalogue: one list that feeds autocomplete, hover
// help, parameter hints and the command reference, so they never disagree.
// A test compiles every example in here.
//
// name     the words that identify it ("sprite x", "print at"); used for lookup and matching
// syntax   how it's written, with placeholder names
// desc     what it does, in plain English
// snip     what autocomplete inserts: ${1:text} are places Tab jumps through (default: the name)

import { COLOURS, NAMED } from './parser';
import { EFFECTS } from './sound-rt';

export type Category =
  | 'Program' | 'Variables and maths' | 'Random numbers' | 'Decisions and loops' | 'Screen and text'
  | 'Text' | 'Included files' | 'Graphics' | 'Raster and scrolling' | 'Sprites' | 'Sprite movement' | 'Collisions' | 'Input' | 'Sound' | 'Time and memory' | 'Disk' | 'Ultimate 64' | 'Debugging' | 'Named values';

export const CATEGORIES: Category[] = ['Program', 'Variables and maths', 'Random numbers', 'Decisions and loops', 'Screen and text',
  'Text', 'Included files', 'Graphics', 'Raster and scrolling', 'Sprites', 'Sprite movement', 'Collisions', 'Input', 'Sound', 'Time and memory', 'Disk', 'Ultimate 64', 'Debugging', 'Named values'];

export interface Entry {
  name: string;
  syntax: string;
  desc: string;
  cat: Category;
  kind: 'command' | 'function' | 'value';
  range?: string;
  reg?: string;
  example?: string;
  snip?: string;
  /** for named values: the colour to show next to it */
  swatch?: number;
}

const e = (kind: Entry['kind'], cat: Category, name: string, syntax: string, desc: string, more: Partial<Entry> = {}): Entry =>
  ({ kind, cat, name, syntax, desc, ...more });
const cmd = (cat: Category, name: string, syntax: string, desc: string, more: Partial<Entry> = {}) => e('command', cat, name, syntax, desc, more);
const fn = (cat: Category, name: string, syntax: string, desc: string, more: Partial<Entry> = {}) => e('function', cat, name, syntax, desc, more);

export const CATALOGUE: Entry[] = [
  // ---------------------------------------------------------------- program
  cmd('Program', "'", "' comment", 'A comment: notes for people, ignored by the C64. Also // anywhere, ; at the start of a line, or rem.', { example: "' this is a note\nprint \"HI\" // so is this", snip: "' " }),
  cmd('Program', 'rem', 'rem comment', 'A comment line, as in classic C64 BASIC.', { example: 'rem my first program' }),
  cmd('Program', 'end', 'end', 'Stops the program; the C64 goes back to READY.', { example: 'print "BYE"\nend' }),
  cmd('Program', 'stop', 'stop', 'The same as end. (stop sprite, stop music, stop sample and stop raster stop just that.)', { example: 'print "BYE"\nstop' }),
  cmd('Program', 'procedure', 'procedure name(a, b = 1) … end procedure', 'Gives a piece of code a name, to run it from anywhere with: name 1, 2. Parameters can have a default value. Variables set inside belong to it.', { example: 'procedure hello(n)\n  print "HELLO "; n\nend procedure\nhello 3', snip: 'procedure ${1:name}(${2:a})\n  ${3}\nend procedure' }),
  cmd('Program', 'function', 'function name(a, b) … return value … end function', 'Like a procedure, but works out a value and gives it back with "return", to use in sums: x = name(1, 2).', { example: 'function double(n)\n  return n * 2\nend function\nprint double(21)', snip: 'function ${1:name}(${2:a})\n  return ${3:a}\nend function' }),
  cmd('Program', 'return', 'return [value]', 'Leaves a function (giving back the value) or procedure, or comes back from a gosub.', { example: 'function three()\n  return 3\nend function\nprint three()' }),
  cmd('Program', 'call', 'call name(a, b)', 'Runs a procedure. Writing just: name a, b does the same.', { example: 'procedure beep2()\n  sound beep\nend procedure\ncall beep2()' }),
  cmd('Program', 'byref', 'procedure name(byref a)', 'A parameter that changes the caller\'s own variable: when the procedure ends, what it holds goes back there. A way to give back several answers. Without byref the procedure gets a copy, so changing it leaves the caller\'s variable as it was. For procedures only: a function gives its answer with return.', { example: 'procedure middle(byref x, byref y)\n  x = 160\n  y = 100\nend procedure\nmiddle a, b\nprint a; ","; b', snip: 'byref ${1:x}' }),
  cmd('Program', 'shared', 'shared name, name', 'Inside a function or procedure: use the program\'s own variables with these names instead of new ones.', { example: 'score = 5\nprocedure add()\n  shared score\n  score = score + 1\nend procedure\nadd\nprint score' }),
  cmd('Program', 'label', 'label name', 'Marks a place in the program for goto and gosub.', { example: 'label top\nprint "ONCE"', snip: 'label ${1:name}' }),
  cmd('Program', 'goto', 'goto name', 'Jumps to a label.', { example: 'goto skip\nprint "NOT SHOWN"\nlabel skip\nprint "SHOWN"', snip: 'goto ${1:name}' }),
  cmd('Program', 'gosub', 'gosub name', 'Jumps to a label; "return" comes back to the line after the gosub.', { example: 'gosub greet\nend\nlabel greet\nprint "HI"\nreturn', snip: 'gosub ${1:name}' }),
  cmd('Program', 'code at', 'code at $C000', 'First line only: where the machine code goes. $0900-$9FFF and $C000-$CFFF are fine; under the BASIC ROM ($A000-$BFFF) is allowed with a warning; lower, I/O ($D000) and KERNAL ($E000) addresses are refused.', { range: '$0900-$CFFF', example: 'code at $C000\nprint "RUNNING AT $C000"', snip: 'code at ${1:$C000}' }),
  cmd('Program', 'asm', 'asm … end asm', '6502 machine code in the program, one instruction to a line. Your variables (two bytes: name and name+1), lists, constants, labels and procedures work as addresses; loop: makes a label; .byte and .word hold data. A, X, Y and $FB-$FE are free to use. Interrupts still happen during your code and take time from it: for exact timing put sei before and cli after, and keep it short, because sprites, music and the keyboard stand still meanwhile. More under How it works inside.', { example: 'count = 0\nasm\n    ldx #10\n  loop:\n    inc count\n    dex\n    bne loop\nend asm\nprint count', snip: 'asm\n    ${1:lda #1}\nend asm' }),
  cmd('Program', 'include sprites', 'include sprites "file" at frame', 'Reads sprite pictures from a file (SpritePad .spd, raw 64-byte frames, or a .prg of them) as frames from this number on. The file sits next to the program.', { range: 'frame: 0-255', snip: 'include sprites "${1:ship.spd}" at ${2:20}' }),

  // ---------------------------------------------------------------- variables
  cmd('Variables and maths', '=', 'name = value', 'Sets a variable: a named box holding a whole number from -32768 to 32767. It exists as soon as it is set (starting at 0).', { range: '-32768 to 32767', example: 'score = 100\nscore = score + 50\nprint score' }),
  cmd('Variables and maths', 'const', 'const name = value', 'A fixed value with a name. It can\'t change while the program runs: a line that tries to is an error when you press Run.', { example: 'const lives = 3\nprint lives', snip: 'const ${1:name} = ${2:0}' }),
  cmd('Variables and maths', 'dim', 'dim name(size) / dim name(width, height) / dim name [= value]', 'Makes an array: many numbers under one name. dim a(10) holds a(0) to a(10). Without brackets it declares a plain variable, with a first value if you like. Variables don\'t need that unless the program says option explicit, but in a procedure it is a way to say that the variable is the procedure\'s own.', { range: 'sizes up to 8000', example: 'dim a(10)\na(3) = 7\ndim score = 100, name$ = "ADA"\nprint a(3); " "; score; " "; name$', snip: 'dim ${1:name}(${2:10})' }),
  cmd('Variables and maths', 'option explicit', 'option explicit', 'Every variable then needs a dim before it is used, so a misspelt name is a mistake the editor shows you and not a new variable that is always 0. Put it at the top; in a project once, for all scripts. A procedure changes a variable of the main program with shared, and has its own with dim. Parameters and constants need nothing.', { example: 'option explicit\ndim score = 10, i\nfor i = 1 to 3\n  increase score by i\nnext\nprint score' }),
  cmd('Variables and maths', 'increase', 'increase name [by n]', 'Adds to a variable or a place in a list: 1, or as much as you say. Whole numbers only, like all variables: 2 works, 1.2 doesn\'t.', { example: 'score = 100\nincrease score by 50\nincrease score\nprint score', snip: 'increase ${1:score} by ${2:10}' }),
  cmd('Variables and maths', 'decrease', 'decrease name [by n]', 'Takes away from a variable or a place in a list: 1, or as much as you say. Whole numbers only, like all variables.', { example: 'lives = 3\ndecrease lives\nprint lives', snip: 'decrease ${1:lives}' }),
  cmd('Variables and maths', 'swap', 'swap a, b', 'Each of the two gets the other\'s value. Numbers, texts or places in a list.', { example: 'a = 1 : b = 2\nswap a, b\nprint a; b', snip: 'swap ${1:a}, ${2:b}' }),
  cmd('Variables and maths', 'data', 'data value, value, "text"', 'Values kept in the program, for read. They can be anywhere, also after the end.', { example: 'read a, name$\nprint name$; a\ndata 64, "COMMODORE "', snip: 'data ${1:1, 2, 3}' }),
  cmd('Variables and maths', 'read', 'read name, name$', 'Puts the next data values into variables: numbers into numbers, texts into names ending in $. After the last one it gives 0 (or empty text).', { example: 'for i = 1 to 3\n  read n\n  print n\nnext\ndata 10, 20, 30', snip: 'read ${1:a}' }),
  cmd('Variables and maths', 'restore', 'restore [label]', 'The next read starts from the first data again, or from the data after a label.', { example: 'restore levels\nread n\nprint n\ndata 1, 2\nlabel levels\ndata 3, 4' }),
  fn('Variables and maths', 'data left', 'data left', 'True while there is more data to read.', { example: 'while data left\n  read n\n  print n\nend while\ndata 5, 6, 7' }),
  fn('Variables and maths', 'sqr', 'sqr(n)', 'The square root, rounded down (0 for a negative number).', { range: 'gives 0-181', example: 'print sqr(144)', snip: 'sqr(${1:n})' }),
  fn('Variables and maths', 'sin', 'sin(angle [, size])', 'The sine of an angle in degrees, from -size to size (100 unless you say). Good for waves and circles: y = 100 + sin(a, 40).', { range: 'any angle; 360 is all the way round', example: 'for a = 0 to 360 step 45\n  print sin(a)\nnext', snip: 'sin(${1:angle}, ${2:100})' }),
  fn('Variables and maths', 'cos', 'cos(angle [, size])', 'The cosine: like sin, a quarter turn further on. cos for x and sin for y goes round in a circle.', { range: 'any angle; 360 is all the way round', example: 'mode M_BITMAP\nfor a = 0 to 359 step 5\n  plot 160 + cos(a, 80), 100 + sin(a, 80)\nnext\nwait key', snip: 'cos(${1:angle}, ${2:100})' }),
  fn('Variables and maths', 'distance', 'distance(x1, y1, x2, y2)', 'How far apart two places are, in a straight line (to within 2 or 3 when they are more than 180 apart).', { example: 'print distance(0, 0, 30, 40)', snip: 'distance(${1:x1}, ${2:y1}, ${3:x2}, ${4:y2})' }),
  fn('Variables and maths', 'limit', 'limit(n, lowest, highest)', 'The number, kept between two others: limit(x, 0, 296) never leaves the screen.', { example: 'print limit(500, 0, 296)', snip: 'limit(${1:x}, ${2:0}, ${3:296})' }),
  fn('Variables and maths', 'abs', 'abs(n)', 'The number without its minus sign.', { example: 'print abs(-7)', snip: 'abs(${1:n})' }),
  fn('Variables and maths', 'sgn', 'sgn(n)', '-1 for a negative number, 0 for 0, 1 for a positive one.', { example: 'print sgn(-7)', snip: 'sgn(${1:n})' }),
  fn('Variables and maths', 'min', 'min(a, b)', 'The smaller of two numbers.', { example: 'print min(4, 9)', snip: 'min(${1:a}, ${2:b})' }),
  fn('Variables and maths', 'max', 'max(a, b)', 'The bigger of two numbers.', { example: 'print max(4, 9)', snip: 'max(${1:a}, ${2:b})' }),
  fn('Variables and maths', 'hi', 'hi(n)', 'The high byte of a number (n / 256).', { example: 'print hi($1234)', snip: 'hi(${1:n})' }),
  fn('Variables and maths', 'lo', 'lo(n)', 'The low byte of a number (n and 255).', { example: 'print lo($1234)', snip: 'lo(${1:n})' }),
  e('value', 'Variables and maths', 'mod', 'a mod b', 'The remainder after dividing: 17 mod 5 is 2.', { example: 'print 17 mod 5' }),
  e('value', 'Variables and maths', 'and', 'a and b', 'Both true (or the bits both numbers have).', { example: 'if 1 < 2 and 3 < 4 then print "BOTH"' }),
  e('value', 'Variables and maths', 'or', 'a or b', 'Either true (or the bits either number has).', { example: 'if 1 > 2 or 3 < 4 then print "ONE OF THEM"' }),
  e('value', 'Variables and maths', 'xor', 'a xor b', 'One or the other but not both (bits that differ).', { example: 'print 12 xor 10' }),
  e('value', 'Variables and maths', 'not', 'not value', 'The opposite: true becomes false and false true.', { example: 'if not 0 then print "TRUE"' }),

  // ---------------------------------------------------------------- random
  fn('Random numbers', 'rnd', 'rnd(n)', 'A random whole number from 0 to n - 1.', { example: 'print rnd(10)', snip: 'rnd(${1:10})' }),
  fn('Random numbers', 'random', 'random(a, b)', 'A random whole number from a to b, both included: random(1, 6) is a dice roll.', { example: 'print random(1, 6)', snip: 'random(${1:1}, ${2:6})' }),
  fn('Random numbers', 'choose', 'choose(a, b, c …)', 'Picks one of the values at random. Numbers, colours or variables.', { example: 'border choose(C_RED, C_GREEN, C_BLUE)', snip: 'choose(${1:a}, ${2:b})' }),
  fn('Random numbers', 'chance', 'chance(percent)', 'True this many times in a hundred: chance(25) is true about a quarter of the time.', { range: '0-100', example: 'if chance(50) then print "HEADS" else print "TAILS"', snip: 'chance(${1:25})' }),
  cmd('Random numbers', 'random seed', 'random seed n', 'Starts the random numbers from n: the same seed always gives the same numbers. "random seed" on its own in a sum reads the seed.', { example: 'random seed 1234\nprint rnd(100)', snip: 'random seed ${1:1234}' }),
  cmd('Random numbers', 'randomize', 'randomize', 'An unpredictable seed. Wait for a key or fire first: people never press it at the same moment twice.', { example: 'wait key\nrandomize\nprint rnd(1000)' }),
  cmd('Random numbers', 'shuffle', 'shuffle list [from a to b]', 'Mixes up a list, like a pack of cards. It uses the same random numbers as rnd, which start from a different place on each run; for the best mix, wait for a key and use randomize first. A list starts at 0: use from 1 to n when you count from 1.', { example: 'dim card(5)\nfor i = 1 to 5\n  card(i) = i\nnext\nshuffle card from 1 to 5\nprint card(1)', snip: 'shuffle ${1:list}' }),

  // ---------------------------------------------------------------- decisions and loops
  cmd('Decisions and loops', 'if', 'if condition then … [else …] / if … else if … else … end if', 'Does something only when the condition is true. On one line everything after "then" is done; or use a block up to "end if". See also else.', { example: 'x = 5\nif x > 3 then print "BIG" else print "SMALL"\n\nif x = 5 then\n  print "FIVE"\n  x = 0\nelse\n  print "NOT FIVE"\nend if', snip: 'if ${1:x > 0} then\n  ${2}\nend if' }),
  cmd('Decisions and loops', 'else', 'else / else if condition', 'Inside an if block: what to do otherwise, or another test.', { example: 'x = 2\nif x = 1 then\n  print "ONE"\nelse if x = 2\n  print "TWO"\nelse\n  print "MORE"\nend if' }),
  cmd('Decisions and loops', 'select', 'select value … case a, b … case else … end select', 'Picks one of many cases by a value: a number, several, a range (case 1 to 5), or text.', { example: 'd = 2\nselect d\n  case 1\n    print "ONE"\n  case 2, 3\n    print "TWO OR THREE"\n  case 4 to 9\n    print "FOUR TO NINE"\n  case else\n    print "OTHER"\nend select', snip: 'select ${1:x}\n  case ${2:1}\n    ${3}\n  case else\n    \nend select' }),
  cmd('Decisions and loops', 'for', 'for v = a to b [step s] … next', 'Counts a variable from a to b (in steps of s), doing the lines up to "next" each time.', { example: 'for i = 1 to 5\n  print i\nnext', snip: 'for ${1:i} = ${2:1} to ${3:10}\n  ${4}\nnext' }),
  cmd('Decisions and loops', 'repeat', 'repeat n … end repeat / repeat … until condition', 'Does the lines n times; or, without a number, until the condition is true (at least once).', { example: 'repeat 3\n  print "HIP"\nend repeat', snip: 'repeat ${1:3}\n  ${2}\nend repeat' }),
  cmd('Decisions and loops', 'while', 'while condition … end while', 'Does the lines as long as the condition is true (maybe not at all).', { example: 'n = 1\nwhile n < 100\n  n = n * 2\nend while\nprint n', snip: 'while ${1:x < 10}\n  ${2}\nend while' }),
  cmd('Decisions and loops', 'forever', 'forever … end forever', 'Does the lines for ever, until "exit" (the usual game loop).', { example: 'n = 0\nforever\n  n = n + 1\n  if n = 10 then exit\nend forever', snip: 'forever\n  ${1}\n  wait frame\nend forever' }),
  cmd('Decisions and loops', 'exit', 'exit', 'Leaves the loop it is in.', { example: 'for i = 1 to 100\n  if i = 5 then exit\nnext' }),
  cmd('Decisions and loops', 'continue', 'continue', 'Skips the rest of this round of the loop and starts the next.', { example: 'for i = 1 to 6\n  if i mod 2 = 0 then continue\n  print i\nnext' }),

  // ---------------------------------------------------------------- screen and text
  cmd('Screen and text', 'print', 'print value; value, value', 'Shows text and numbers. ; joins them, , puts a space between; ; at the end stays on the same line.', { example: 'print "SCORE "; 100', snip: 'print "${1:HELLO}"' }),
  cmd('Screen and text', 'print at', 'print at column, row, value', 'Prints at a place on the screen: columns 0-39, rows 0-24. It doesn\'t move to a new line.', { range: 'column 0-39, row 0-24', example: 'print at 10, 12, "MIDDLE"', snip: 'print at ${1:0}, ${2:0}, "${3:TEXT}"' }),
  cmd('Screen and text', 'print centre', 'print centre row, value', 'Prints in the middle of a row (0-24). Also spelt print center.', { range: 'row 0-24', example: 'print centre 12, "GAME OVER"', snip: 'print centre ${1:12}, "${2:GAME OVER}"' }),
  cmd('Screen and text', 'cls', 'cls', 'Clears the screen.', { example: 'cls' }),
  cmd('Screen and text', 'border', 'border colour', 'The colour of the frame round the screen. Read it back with: border.', { range: '0-15 or C_ colour', reg: '$D020', example: 'border C_RED', snip: 'border ${1:C_BLACK}' }),
  cmd('Screen and text', 'background', 'background colour / background(n) = colour', 'The colour behind the text. background(1) to background(3) are the extra colours of the multicolour modes.', { range: 'n 0-3, colour 0-15', reg: '$D021-$D024', example: 'background C_BLUE', snip: 'background ${1:C_BLUE}' }),
  cmd('Screen and text', 'ink', 'ink colour', 'The colour of text printed from now on.', { range: '0-15', reg: '$0286', example: 'ink C_YELLOW\nprint "YELLOW"', snip: 'ink ${1:C_WHITE}' }),

  // ---------------------------------------------------------------- sprites
  cmd('Sprites', 'sprite define', 'sprite define frame … end define', 'Draws a sprite picture as rows: . see-through, # a pixel (24 wide, up to 21 rows). Multicolour rows are 12 wide with 1, 2, 3 for the three colours.', { range: 'frame 0-255', example: 'sprite define 1\n  ..####..\n  .######.\n  ..####..\nend define', snip: 'sprite define ${1:1}\n  ........................\n  .........######.........\n  ........################\nend define' }),
  cmd('Sprites', 'sprite on', 'sprite on(n)', 'Shows sprite n.', { range: 'n 0-7', reg: '$D015', example: 'sprite on(0)', snip: 'sprite on(${1:0})' }),
  cmd('Sprites', 'sprite off', 'sprite off(n)', 'Hides sprite n.', { range: 'n 0-7', reg: '$D015', example: 'sprite off(0)', snip: 'sprite off(${1:0})' }),
  cmd('Sprites', 'sprite x', 'sprite x(n) = value', 'Where sprite n is across, in screen pixels: 0 is the left edge of the text area, 296 puts it against the right edge. Read it with sprite x(n).', { range: 'n 0-7, about -24 to 343', reg: '$D000-$D00E, $D010', example: 'sprite x(0) = 160', snip: 'sprite x(${1:0}) = ${2:160}' }),
  cmd('Sprites', 'sprite y', 'sprite y(n) = value', 'Where sprite n is down: 0 is the top of the text area, 179 the bottom.', { range: 'n 0-7, about -21 to 205', reg: '$D001-$D00F', example: 'sprite y(0) = 100', snip: 'sprite y(${1:0}) = ${2:100}' }),
  cmd('Sprites', 'sprite colour', 'sprite colour(n) = colour', 'The colour of sprite n (its "2" pixels when multicolour).', { range: '0-15', reg: '$D027-$D02E', example: 'sprite colour(0) = C_YELLOW', snip: 'sprite colour(${1:0}) = ${2:C_YELLOW}' }),
  cmd('Sprites', 'sprite shape', 'sprite shape(n) = frame', 'Which picture sprite n shows (a frame from sprite define or include sprites).', { range: 'frame 0-255', reg: '$07F8-$07FF', example: 'sprite define 1\n  ##\nend define\nsprite shape(0) = 1', snip: 'sprite shape(${1:0}) = ${2:1}' }),
  cmd('Sprites', 'sprite multicolour', 'sprite multicolour(n) on/off', 'Multicolour mode: pixels twice as wide, three colours.', { reg: '$D01C', example: 'sprite multicolour(0) on', snip: 'sprite multicolour(${1:0}) on' }),
  cmd('Sprites', 'sprite wide', 'sprite wide(n) on/off', 'Twice as wide.', { reg: '$D01D', example: 'sprite wide(0) on', snip: 'sprite wide(${1:0}) on' }),
  cmd('Sprites', 'sprite tall', 'sprite tall(n) on/off', 'Twice as tall.', { reg: '$D017', example: 'sprite tall(0) on', snip: 'sprite tall(${1:0}) on' }),
  cmd('Sprites', 'sprite behind', 'sprite behind(n) on/off', 'The sprite goes behind the text instead of in front.', { reg: '$D01B', example: 'sprite behind(0) on', snip: 'sprite behind(${1:0}) on' }),
  cmd('Sprites', 'sprite colour1', 'sprite colour1 = colour', 'The "1" colour shared by all multicolour sprites.', { reg: '$D025', example: 'sprite colour1 = C_WHITE', snip: 'sprite colour1 = ${1:C_WHITE}' }),
  cmd('Sprites', 'sprite colour2', 'sprite colour2 = colour', 'The "3" colour shared by all multicolour sprites.', { reg: '$D026', example: 'sprite colour2 = C_RED', snip: 'sprite colour2 = ${1:C_RED}' }),
  cmd('Sprites', 'animate sprite', 'animate sprite n frames a to b [speed s] / animate sprite n off', 'Flips sprite n through pictures a to b, one every s frames (normally 4), round and round, by itself.', { example: 'sprite define 1\n  #\nend define\nsprite define 2\n  ##\nend define\nanimate sprite 0 frames 1 to 2 speed 6', snip: 'animate sprite ${1:0} frames ${2:1} to ${3:2} speed ${4:4}' }),

  // ---------------------------------------------------------------- sprite movement
  cmd('Sprite movement', 'move sprite', 'move sprite n to x, y [speed s]', 'Puts sprite n at x, y now; with speed, glides there by itself at s pixels a frame, in a straight line. Fractions like 0.5 work.', { range: 'speed -127 to 127', example: 'move sprite 0 to 200, 100 speed 2', snip: 'move sprite ${1:0} to ${2:160}, ${3:100} speed ${4:2}' }),
  cmd('Sprite movement', 'sprite speed x', 'sprite speed x(n) = s', 'Keeps sprite n drifting across by s pixels a frame (negative = left). Fractions like 0.5 work.', { example: 'sprite speed x(0) = 2', snip: 'sprite speed x(${1:0}) = ${2:2}' }),
  cmd('Sprite movement', 'sprite speed y', 'sprite speed y(n) = s', 'Keeps sprite n drifting down by s pixels a frame (negative = up).', { example: 'sprite speed y(0) = -1.5', snip: 'sprite speed y(${1:0}) = ${2:1}' }),
  cmd('Sprite movement', 'sprite edge', 'sprite edge(n) = E_STOP / E_WRAP / E_BOUNCE / E_HIDE', 'What a drifting sprite does at the screen edge: stop, come back on the other side, bounce, or disappear. E_NONE lets it carry on.', { example: 'sprite edge(0) = E_BOUNCE', snip: 'sprite edge(${1:0}) = ${2:E_BOUNCE}' }),
  cmd('Sprite movement', 'wait sprite', 'wait sprite n', 'Waits until sprite n has finished its glide.', { example: 'move sprite 0 to 100, 100 speed 3\nwait sprite 0', snip: 'wait sprite ${1:0}' }),
  cmd('Sprite movement', 'stop sprite', 'stop sprite n', 'Stops sprite n where it is (glide or drift).', { example: 'stop sprite 0', snip: 'stop sprite ${1:0}' }),
  fn('Sprite movement', 'sprite moving', 'sprite moving(n)', 'True while sprite n is gliding or drifting.', { example: 'if sprite moving(0) then print "MOVING"', snip: 'sprite moving(${1:0})' }),

  // ---------------------------------------------------------------- collisions
  fn('Collisions', 'sprite hits', 'sprite hits(a, b)', 'True while sprites a and b touch (checked pixel by pixel by the VIC-II).', { reg: '$D01E', example: 'if sprite hits(0, 1) then sound hit', snip: 'sprite hits(${1:0}, ${2:1})' }),
  fn('Collisions', 'sprite hit', 'sprite hit(n)', 'Has sprite n touched any other sprite since you last asked?', { reg: '$D01E', example: 'if sprite hit(0) then print "OUCH"', snip: 'sprite hit(${1:0})' }),
  fn('Collisions', 'background hit', 'background hit(n)', 'Has sprite n touched text or graphics since you last asked?', { reg: '$D01F', example: 'if background hit(0) then print "WALL"', snip: 'background hit(${1:0})' }),
  fn('Collisions', 'sprite at edge', 'sprite at edge(n)', 'Did sprite n reach the screen edge (by its edge rule) since you last asked?', { example: 'if sprite at edge(0) then sound beep', snip: 'sprite at edge(${1:0})' }),

  // ---------------------------------------------------------------- input
  fn('Input', 'joy up', 'joy up(port)', 'True while the joystick in port 1 or 2 is pushed up.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'if joy up(2) then print "UP"', snip: 'joy up(${1:2})' }),
  fn('Input', 'joy down', 'joy down(port)', 'True while the joystick is pulled down.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'if joy down(2) then print "DOWN"', snip: 'joy down(${1:2})' }),
  fn('Input', 'joy left', 'joy left(port)', 'True while the joystick is pushed left.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'if joy left(2) then print "LEFT"', snip: 'joy left(${1:2})' }),
  fn('Input', 'joy right', 'joy right(port)', 'True while the joystick is pushed right.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'if joy right(2) then print "RIGHT"', snip: 'joy right(${1:2})' }),
  fn('Input', 'joy fire', 'joy fire(port)', 'True while the fire button is held.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'if joy fire(2) then sound zap', snip: 'joy fire(${1:2})' }),
  fn('Input', 'joy x', 'joy x(port)', 'Left or right in one number: -1 left, 1 right, 0 neither. Moving is one line: x = x + joy x(2).', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'sprite on(0)\nx = 160\nforever\n  x = limit(x + joy x(2) * 2, 0, 296)\n  sprite x(0) = x\n  wait frame\nend forever', snip: 'joy x(${1:2})' }),
  fn('Input', 'joy y', 'joy y(port)', 'Up or down in one number: -1 up, 1 down, 0 neither.', { range: 'port 1 or 2', reg: '$DC00 / $DC01', example: 'print joy y(2)', snip: 'joy y(${1:2})' }),
  fn('Input', 'mouse x', 'mouse x', 'Where a 1351 mouse has moved the pointer across: 0 (left) to 319 (right). It starts in the middle and is followed by itself, 50 times a second. Put a sprite there for a pointer: sprite x(0) = mouse x.', { range: '0-319', reg: 'SID POTX $D419 (port chosen by $DC00 bits 6/7)', example: 'sprite on(0)\nforever\n  sprite x(0) = mouse x\n  sprite y(0) = mouse y\nend forever' }),
  fn('Input', 'mouse y', 'mouse y', 'Where a 1351 mouse has moved the pointer up and down: 0 (top) to 199 (bottom).', { range: '0-199', reg: 'SID POTY $D41A', example: 'print mouse y' }),
  fn('Input', 'mouse left button', 'mouse left button', 'True while the mouse\'s left button is held. "mouse button" is the same. In port 1 the buttons also look like keys to "key" (the port shares the keyboard\'s wires): use keydown() for keys then.', { reg: '$DC01 bit 4 (port 1)', example: 'if mouse left button then print "CLICK"' }),
  fn('Input', 'mouse right button', 'mouse right button', 'True while the mouse\'s right button is held.', { reg: '$DC01 bit 0 (port 1)', example: 'if mouse right button then print "RIGHT"' }),
  cmd('Input', 'mouse port', 'mouse port 1/2', 'Which control port the mouse is in. Port 1 unless you say (in the emulator: Settings > Input, then click the screen to use the PC mouse).', { range: '1 or 2', reg: '$DC00 bits 6/7', example: 'mouse port 2', snip: 'mouse port ${1:1}' }),
  fn('Input', 'paddle', 'paddle(n)', 'Where a paddle is turned: 0 to 255. Paddles come in pairs: 1 and 2 in port 1, 3 and 4 in port 2. (In the emulator the PC mouse turns them: Settings > Input > Paddles.)', { range: 'n 1-4, value 0-255', reg: 'SID POTX/POTY $D419/$D41A', example: 'print paddle(1)', snip: 'paddle(${1:1})' }),
  fn('Input', 'paddle fire', 'paddle fire(n)', 'True while that paddle\'s button is held.', { range: 'n 1-4', reg: '$DC01 / $DC00 bits 2 and 3', example: 'if paddle fire(1) then sound zap', snip: 'paddle fire(${1:1})' }),
  cmd('Input', 'wait fire', 'wait fire(port)', 'Waits until fire is pressed and let go.', { example: 'print "PRESS FIRE"\nwait fire(2)', snip: 'wait fire(${1:2})' }),
  fn('Input', 'key', 'key', 'The key just pressed, as a K_ value (0 if none). Compare it: if key = K_SPACE.', { example: 'k = key\nif k = K_Q then end' }),
  fn('Input', 'keydown', 'keydown(K_key)', 'True while that key is held down: good for game controls.', { reg: '$DC00 / $DC01', example: 'if keydown(K_SPACE) then print "SPACE"', snip: 'keydown(${1:K_SPACE})' }),
  cmd('Input', 'wait key', 'wait key', 'Waits until a key is pressed.', { example: 'print "PRESS A KEY"\nwait key' }),

  // ---------------------------------------------------------------- sound
  cmd('Sound', 'sid2 at', 'sid2 at $D420', 'Where a second SID chip is: its voices are voices 4, 5 and 6. Once, in the main program. A variable voice number or a fixed voice of 4-6 defaults to $D420. volume and filter cutoff / resonance / type set both chips; Run switches the emulator\'s second SID on there.', { range: '$D420-$D7E0, $DE00-$DFE0, steps of $20', example: 'sid2 at $D420\nvoice note(4) = "C4"\nvoice on(4)', snip: 'sid2 at ${1:$D420}' }),
  cmd('Sound', 'volume', 'volume n', 'The loudness of all the voices (both chips with a second SID).', { range: '0-15', reg: '$D418', example: 'volume 15', snip: 'volume ${1:15}' }),
  cmd('Sound', 'voice wave', 'voice wave(v) = W_TRIANGLE / W_SAW / W_PULSE / W_NOISE', 'The kind of sound voice v makes.', { range: 'v 1-6 (4-6 on the second SID)', reg: '$D404 / $D40B / $D412', example: 'voice wave(1) = W_SAW', snip: 'voice wave(${1:1}) = ${2:W_PULSE}' }),
  cmd('Sound', 'voice envelope', 'voice envelope(v) = attack, decay, sustain, release', 'How the sound fades in and out: attack and decay times, the sustain level while held, the release time after.', { range: 'each 0-15', reg: '$D405-$D406', example: 'voice envelope(1) = 0, 9, 0, 0', snip: 'voice envelope(${1:1}) = ${2:0}, ${3:9}, ${4:0}, ${5:0}' }),
  cmd('Sound', 'voice note', 'voice note(v) = "C4" / note number', 'The pitch: a note name (letter, # or b, octave 0-7) or a number (0 = C0, 48 = C4).', { range: '0-95', reg: '$D400-$D401', example: 'voice note(1) = "C4"', snip: 'voice note(${1:1}) = "${2:C4}"' }),
  cmd('Sound', 'voice frequency', 'voice frequency(v) = n', 'The SID\'s own number for the pitch.', { range: '0-65535', reg: '$D400-$D401', example: 'voice frequency(1) = 4291', snip: 'voice frequency(${1:1}) = ${2:4291}' }),
  cmd('Sound', 'voice pulse', 'voice pulse(v) = n', 'How square the pulse wave is: 2048 is a square wave.', { range: '0-4095', reg: '$D402-$D403', example: 'voice pulse(1) = 1024', snip: 'voice pulse(${1:1}) = ${2:2048}' }),
  cmd('Sound', 'voice on', 'voice on(v)', 'Starts the note on voice v.', { range: 'v 1-6 (4-6 on the second SID)', example: 'voice on(1)', snip: 'voice on(${1:1})' }),
  cmd('Sound', 'voice off', 'voice off(v)', 'Lets the note go: it fades by its release.', { range: 'v 1-6 (4-6 on the second SID)', example: 'voice off(1)', snip: 'voice off(${1:1})' }),
  cmd('Sound', 'play', 'play "C4 E4:20 R G4"', 'Plays a tune on voice 1 by itself. Notes like C4, F#3, Bb2; :20 = lasts 20 frames (normally 10); R = rest. A frame is 1/50 of a second on PAL, 1/60 on NTSC.', { example: 'play "C4 E4 G4 C5:20"', snip: 'play "${1:C4 E4 G4}"' }),
  cmd('Sound', 'wait music', 'wait music', 'Waits for the tune to finish.', { example: 'play "C4 E4"\nwait music' }),
  cmd('Sound', 'stop music', 'stop music', 'Stops the tune now (a play "notes" tune or an included SID tune).', { example: 'stop music' }),
  cmd('Sound', 'sound', `sound ${Object.keys(EFFECTS).join(' / ')}`, 'A ready-made sound effect, on voice 3.', { example: 'sound zap', snip: 'sound ${1:zap}' }),
  cmd('Sound', 'filter cutoff', 'filter cutoff n', 'Where the filter cuts the sound.', { range: '0-2047', reg: '$D415-$D416', example: 'filter cutoff 800', snip: 'filter cutoff ${1:1000}' }),
  cmd('Sound', 'filter resonance', 'filter resonance n', 'How much the filter rings at the cutoff.', { range: '0-15', reg: '$D417', example: 'filter resonance 10', snip: 'filter resonance ${1:8}' }),
  cmd('Sound', 'filter type', 'filter type F_LOWPASS / F_BANDPASS / F_HIGHPASS', 'Which sounds the filter lets through.', { reg: '$D418', example: 'filter type F_LOWPASS', snip: 'filter type ${1:F_LOWPASS}' }),
  cmd('Sound', 'filter voice', 'filter voice(v) on/off', 'Sends voice v through the filter (voices 4-6 through the second SID\'s).', { range: 'v 1-6, fixed or variable', reg: '$D417', example: 'filter voice(1) on', snip: 'filter voice(${1:1}) on' }),

  // ---------------------------------------------------------------- time and memory
  cmd('Time and memory', 'wait frame', 'wait frame', 'Waits for the next screen refresh: 50 a second on PAL (60 NTSC). Use it once per round of a game loop.', { example: 'wait frame' }),
  fn('Time and memory', 'frame rate', 'frame rate', 'How many frames the screen shows a second: 50 on a PAL C64, 60 on NTSC. Use it to make a game run at the same speed on both.', { range: '50 or 60', reg: '$02A6 (the KERNAL\'s PAL/NTSC flag)', example: 'if frame rate = 60 then print "NTSC" else print "PAL"\nwait frames frame rate * 2 // two seconds on both' }),
  cmd('Time and memory', 'wait frames', 'wait frames n', 'Waits n screen refreshes.', { example: 'wait frames 25', snip: 'wait frames ${1:25}' }),
  cmd('Time and memory', 'wait seconds', 'wait n seconds', 'Waits this many seconds. A fixed number can have a fraction: wait 0.5 seconds.', { example: 'wait 0.5 seconds', snip: 'wait ${1:1} seconds' }),
  cmd('Time and memory', 'poke', 'poke address, value', 'Puts a byte (0-255) into memory.', { range: 'address 0-65535, value 0-255', example: 'poke 53280, 2', snip: 'poke ${1:address}, ${2:value}' }),
  cmd('Time and memory', 'pokew', 'pokew address, value', 'Puts a number of two bytes into memory (low byte first), as peekw reads it.', { range: 'address 0-65535', example: 'pokew 49152, 1000\nprint peekw(49152)', snip: 'pokew ${1:address}, ${2:value}' }),
  fn('Time and memory', 'peek', 'peek(address)', 'Reads a byte from memory.', { example: 'print peek(53280) and 15', snip: 'peek(${1:address})' }),
  fn('Time and memory', 'peekw', 'peekw(address)', 'Reads two bytes as one number (low byte first).', { example: 'print peekw(43)', snip: 'peekw(${1:address})' }),
  fn('Time and memory', 'timer', 'timer', 'A clock that counts 60 a second (on PAL and NTSC) since the C64 was switched on or since reset timer. It goes round after 65535 (about 18 minutes).', { reg: '$A1-$A2 (the KERNAL clock)', example: 'reset timer\nwait key\nprint "YOU TOOK "; timer / 60; " SECONDS"' }),
  cmd('Time and memory', 'reset timer', 'reset timer', 'Starts timer again from 0.', { example: 'reset timer' }),
  cmd('Time and memory', 'copy', 'copy from to to length n', 'Copies n bytes of memory from one address to another (overlapping is fine).', { range: 'addresses 0-65535, n 0-65535', example: "' copy the top line of the screen to the line below\ncopy 1024 to 1064 length 40", snip: 'copy ${1:from} to ${2:to} length ${3:n}' }),
  cmd('Time and memory', 'fill memory', 'fill memory at address length n with value', 'Fills n bytes of memory with one value.', { range: 'value 0-255', example: 'fill memory at 1024 length 40 with 81', snip: 'fill memory at ${1:address} length ${2:n} with ${3:value}' }),
  cmd('Time and memory', 'sys', 'sys address', 'Runs machine code at an address (it must end with RTS, $60, to come back).', { example: "poke 49152, 96   ' 96 is RTS: machine code that does nothing\nsys 49152", snip: 'sys ${1:address}' }),

  // ---------------------------------------------------------------- disk
  cmd('Disk', 'load', 'load "name" [to address]', 'Loads a file from the disk: to the address it was saved from, or to the one you give. Any drive works (8 unless you say: disk device). Afterwards disk error says whether it went well. Fast loaders that use the C64\'s load vector work. Music can stutter while it loads.', { reg: 'KERNAL LOAD $FFD5, through the vector at $0330', example: 'dim scores(9)\nload "scores" to address of scores\nif disk error then print disk message$', snip: 'load "${1:name}" to ${2:address}' }),
  cmd('Disk', 'save', 'save "name" from address length n', 'Saves n bytes of memory as a file. A file with the same name is replaced. With address of and size of, a list saves in one line. n is the number of bytes, exactly: don\'t add 1, as the save command of many machine code monitors needs.', { reg: 'KERNAL SAVE $FFD8, through the vector at $0332', example: 'dim scores(9)\nscores(0) = 500\nsave "scores" from address of scores length size of scores\nprint disk message$', snip: 'save "${1:name}" from ${2:address} length ${3:n}' }),
  cmd('Disk', 'directory', 'directory', 'Lists the disk on the screen: blocks, name and type of each file, as LOAD "$" and LIST would.', { example: 'directory' }),
  fn('Disk', 'file exists', 'file exists("name")', 'True when the disk has a file of that name (* and ? work as wildcards).', { example: 'if file exists("scores") then print "FOUND"', snip: 'file exists("${1:name}")' }),
  fn('Disk', 'disk error', 'disk error', 'The drive\'s message number: 0 = all fine, 62 = file not found, 72 = disk full, 26 = write protected, 5 = no drive answers. Reading it clears it.', { reg: 'the drive\'s command channel (15)', example: 'load "nothing"\nprint disk error' }),
  fn('Disk', 'disk message$', 'disk message$', 'The drive\'s whole message as text, like "62,FILE NOT FOUND,00,00".', { example: 'load "nothing"\nprint disk message$' }),
  cmd('Disk', 'disk device', 'disk device n', 'Which drive load, save, directory and the rest use: 8 unless you say.', { range: '8-30', example: 'disk device 9', snip: 'disk device ${1:8}' }),

  // ---------------------------------------------------------------- Ultimate 64
  cmd('Ultimate 64', 'speed', 'speed MHz', 'How fast an Ultimate 64 runs: 1 (a normal C64) up to 64 MHz. Other numbers go down to the nearest it has (1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64). Its Turbo Control must be set to "C64U Turbo Registers" ("U64 Turbo Registers" on an Ultimate 64). A normal C64 ignores it.', { range: '1-64', reg: '$D031 bits 0-3', example: 'speed 48\nfor i = 1 to 30000\nnext\nspeed 1', snip: 'speed ${1:48}' }),
  cmd('Ultimate 64', 'badlines', 'badlines on/off', 'With badlines off, an Ultimate 64 doesn\'t pause the CPU on the lines where the VIC-II reads the screen: smoother timing at turbo speeds.', { reg: '$D031 bit 7', example: 'speed 48\nbadlines off' }),
  cmd('Ultimate 64', 'reu store', 'reu store address to bank, place length n', 'Copies n bytes of C64 memory into the REU (RAM Expansion Unit: up to 16 MB in 64 KB banks, 0-255). Very fast: it doesn\'t use the CPU.', { range: 'bank 0-255, place 0-65535', reg: '$DF00-$DF0A (REU)', example: "' keep a copy of the screen\nreu store 1024 to 0, 0 length 1000", snip: 'reu store ${1:address} to ${2:bank}, ${3:0} length ${4:n}' }),
  cmd('Ultimate 64', 'reu fetch', 'reu fetch bank, place to address length n', 'Copies n bytes from the REU back into C64 memory.', { range: 'bank 0-255, place 0-65535', reg: '$DF00-$DF0A (REU)', example: "reu store 1024 to 0, 0 length 1000\ncls\nreu fetch 0, 0 to 1024 length 1000", snip: 'reu fetch ${1:bank}, ${2:0} to ${3:address} length ${4:n}' }),
  cmd('Ultimate 64', 'reu swap', 'reu swap address with bank, place length n', 'Swaps n bytes of C64 memory with the REU: each gets the other\'s.', { reg: '$DF00-$DF0A (REU)', example: 'reu swap 1024 with 1, 0 length 1000', snip: 'reu swap ${1:address} with ${2:bank}, ${3:0} length ${4:n}' }),
  fn('Ultimate 64', 'reu size', 'reu size', 'How big the REU is, in 64 KB banks (16 MB = 256), or 0 when there isn\'t one.', { example: 'print reu size * 64; " KB REU"' }),
  fn('Ultimate 64', 'is ultimate', 'is ultimate', 'True on an Ultimate 64 (its command interface or turbo registers answer), false on a normal C64.', { example: 'if is ultimate then speed 48' }),
  cmd('Ultimate 64', 'play sample', 'play sample name [channel n] [volume v] [pan p] [rate r] [loop]', 'Plays an included sample on the Ultimate\'s sample player (Ultimate Audio): 7 channels that play by themselves from the REU while the program goes on, mixed with the SID. Without a channel it takes the next one round, so quick sounds overlap. Volume 0-63 (32 is the sample as it is), pan 0 (left) to 15 (right, 8 is the middle), rate in samples a second (the file\'s own unless you say: higher is faster and higher), loop plays it round until stopped. Needs an Ultimate with "Ultimate Audio" on and an REU (in C64EMUL8R: Ultimate 64 mode, which switches it on when a program asks). Elsewhere it does nothing.', { range: 'channel 1-7, volume 0-63, pan 0-15, rate 100-65535', reg: '$DF20-$DFFF (Ultimate Audio)', example: 'include sample "boom.wav" as boom\nplay sample boom\nwait frames 30\nplay sample boom pan 0 rate 6000\nwait frames 30\nplay sample boom pan 15 rate 11000', snip: 'play sample ${1:boom}' }),
  cmd('Ultimate 64', 'stop sample', 'stop sample n / stop sample name', 'Stops a sample channel (1-7), or with a sample\'s name, the channels playing it.', { range: 'channel 1-7', example: 'include sample "hum.wav" as hum\nplay sample hum loop\nwait 2 seconds\nstop sample hum', snip: 'stop sample ${1:hum}' }),
  cmd('Ultimate 64', 'stop samples', 'stop samples', 'Stops every sample channel.', { example: 'include sample "hum.wav" as hum\nplay sample hum channel 1 loop\nplay sample hum channel 2 rate 12000 loop\nwait 2 seconds\nstop samples' }),
  cmd('Ultimate 64', 'ultimate command', 'ultimate command target, command, …', 'Sends a command to the Ultimate\'s command interface: bytes (0-255) and text, as in the Ultimate\'s command interface documentation. The first byte is the target (1 or 2 its DOS, 4 its control), the second the command. Then ultimate reply$, ultimate reply(n), ultimate reply size, ultimate status$ and ultimate error tell what came back. The "Command Interface" has to be on in the Ultimate\'s menu (in C64EMUL8R: Ultimate 64 mode).', { reg: '$DF1C-$DF1F', example: '// ask the control target who it is\nultimate command 4, 1\nprint ultimate reply$\nprint ultimate status$', snip: 'ultimate command ${1:4}, ${2:1}' }),
  fn('Ultimate 64', 'ultimate reply$', 'ultimate reply$', 'What the last ultimate command answered, as text (its first 80 characters).', { example: 'ultimate command 4, 1\nprint ultimate reply$' }),
  fn('Ultimate 64', 'ultimate reply', 'ultimate reply(n)', 'Byte n of the last command\'s answer (0 is the first; 0 past its end): for answers that are numbers rather than text. Up to 255 bytes are kept.', { range: '0-254', example: '// the palette: 3 bytes (red, green, blue) for each colour\nultimate command 4, $51\nprint "BLUE IS "; ultimate reply(18); ultimate reply(19); ultimate reply(20)' }),
  fn('Ultimate 64', 'ultimate reply size', 'ultimate reply size', 'How many bytes the last command answered.', { example: 'ultimate command 4, 1\nprint ultimate reply size' }),
  fn('Ultimate 64', 'ultimate status$', 'ultimate status$', 'The status of the last command, like "00,OK" or "21,UNKNOWN COMMAND". "NO COMMAND INTERFACE" when there isn\'t one.', { example: 'ultimate command 4, 1\nprint ultimate status$' }),
  fn('Ultimate 64', 'ultimate error', 'ultimate error', 'The number at the start of the status: 0 when the last command went well. 255 means there\'s no command interface, 254 that it didn\'t answer.', { example: 'palette reset\nif ultimate error then print "NOT ON AN ULTIMATE 64: "; ultimate status$' }),
  fn('Ultimate 64', 'ultimate time$', 'ultimate time$', 'The date and time from the Ultimate\'s clock: "2026/12/18 14:30:05" (year/month/day hours:minutes:seconds). Empty when there\'s no command interface.', { example: 'print ultimate time$\nt$ = ultimate time$\nprint "THE HOUR IS "; mid$(t$, 12, 2)' }),
  fn('Ultimate 64', 'ultimate model$', 'ultimate model$', 'Which machine it is, like "C64 ULTIMATE". Empty when there\'s no command interface.', { example: 'print "RUNNING ON: "; ultimate model$' }),
  cmd('Ultimate 64', 'ultimate lights', 'ultimate lights "colour"', 'Sets the lights in a C64 Ultimate\'s case and keyboard: a colour (Red, Orange, Yellow, Lime, Green, Cyan, Blue, Violet, Magenta, White and more) or a pattern (Off, SID Music, Rainbow, Rainbow Sparkle, Default). They stay like that until they are changed or it is switched off. The emulator has no lights, so nothing shows there.', { reg: 'command interface, control target $50', example: 'ultimate lights "Green"\nwait 1 seconds\nultimate lights "Rainbow"', snip: 'ultimate lights "${1:Green}"' }),
  cmd('Ultimate 64', 'ultimate setting', 'ultimate setting "group", "name", value', 'Changes one of the Ultimate\'s own settings from a program: the group and name as they are in its menu (capitals and small letters count), and the new value: text in quotes, or a number. It holds until the Ultimate is switched off. ultimate error is 0 when it worked; ultimate reply$ says what was wrong. Needs the Command Interface on, and new firmware (1.2.1 has it). C64EMUL8R accepts it, but changes nothing.', { reg: 'command interface, control target $50', example: 'ultimate setting "LED Strip Settings", "Strip Intensity", 20\nif ultimate error then print ultimate reply$', snip: 'ultimate setting "${1:LED Strip Settings}", "${2:Strip Intensity}", ${3:20}' }),
  cmd('Ultimate 64', 'palette colour', 'palette colour(c) = red, green, blue', 'Changes how an Ultimate 64 shows colour c (0-15): red, green and blue each 0-255. Everything in that colour changes at once, so it\'s good for fades and flashes. Only the screen\'s picture changes, not the program. Needs the command interface (Ultimate 64 mode in C64EMUL8R).', { range: 'colour 0-15, red/green/blue 0-255', reg: 'command interface, control target $53', example: 'background C_BLUE\nfor i = 0 to 255 step 5\n  palette colour(C_BLUE) = 0, 0, i\n  wait frame\nnext\npalette reset', snip: 'palette colour(${1:C_BLUE}) = ${2:0}, ${3:0}, ${4:255}' }),
  cmd('Ultimate 64', 'palette reset', 'palette reset', 'Puts the Ultimate 64\'s colours back as they were.', { example: 'palette colour(C_BLACK) = 80, 0, 0\nwait 1 seconds\npalette reset' }),

  // ---------------------------------------------------------------- debugging
  cmd('Debugging', 'breakpoint', 'breakpoint', 'Run in the emulator, the program stops here and the debugger opens, showing this line. F9 carries on. On a real C64 it does nothing.', { example: 'x = 5\nbreakpoint\nprint x' }),
  cmd('Debugging', 'watch', 'watch name[, name]', 'Puts variables (or fixed places in lists, like scores(0)) in the debugger\'s watch list, with their names, to see them change while the program runs. Nothing on a real C64.', { example: 'dim scores(9)\nwatch lives, scores(0)\nlives = 3', snip: 'watch ${1:name}' }),
  cmd('Debugging', 'debug print', 'debug print things', 'Like print, but the values go to the editor\'s Debug print box (and the debugger\'s log) instead of the screen, with the line number. The C64\'s screen stays as it is. On a real C64 it does nothing.', { example: 'for i = 1 to 3\n  debug print "i = "; i\nnext', snip: 'debug print ${1:"x = "; x}' }),

  // ---------------------------------------------------------------- screen extras
  cmd('Screen and text', 'char', 'char(x, y) = code  /  char(x, y)', 'A character on the text screen at column x (0-39), row y (0-24): put one there, or read which one is there (a screen code: 1 is A, 81 is a ball, 160 a solid block). Off the screen, reading gives -1.', { range: 'x 0-39, y 0-24, code 0-255', reg: '$0400-$07E7 (screen memory)', example: 'cls\nchar(20, 12) = 81', snip: 'char(${1:x}, ${2:y}) = ${3:81}' }),
  cmd('Screen and text', 'charcolour', 'charcolour(x, y) = colour  /  charcolour(x, y)', 'The colour of one screen cell (also charcolor).', { range: 'x 0-39, y 0-24, colour 0-15', reg: '$D800-$DBE7 (colour memory)', example: 'cls\nchar(20, 12) = 81\ncharcolour(20, 12) = C_YELLOW', snip: 'charcolour(${1:x}, ${2:y}) = ${3:C_YELLOW}' }),
  cmd('Screen and text', 'fill', 'fill x, y, width, height, character, colour', 'Fills a block of the text screen with one character in one colour.', { example: 'cls\nfill 5, 5, 10, 3, 160, C_RED', snip: 'fill ${1:x}, ${2:y}, ${3:width}, ${4:height}, ${5:160}, ${6:C_RED}' }),
  cmd('Screen and text', 'reverse', 'reverse on/off', 'Prints in reverse (the colours swapped) until reverse off or the end of the line.', { example: 'reverse on\nprint "IMPORTANT"\nreverse off', snip: 'reverse ${1:on}' }),
  cmd('Screen and text', 'screen', 'screen on/off', 'Blanks the screen (just the border colour) or shows it again. Drawing while it\'s off is a little faster.', { reg: '$D011 bit 4', example: 'screen off\nwait 1 seconds\nscreen on', snip: 'screen ${1:off}' }),
  cmd('Screen and text', 'screen at', 'screen at $0C00', 'Moves the text screen somewhere else in memory: print, char() and the sprites follow it, and the code moves out of its way. Once, in the main program; it starts cleared, and BASIC gets its screen at $0400 back at the end.', { range: '$0400, $0800, $0C00, $2000-$3C00 (steps of $0400)', reg: '$D018 bits 4-7, $0288', example: 'screen at $0C00\nprint "A SCREEN OF ITS OWN"', snip: 'screen at ${1:$0C00}' }),
  cmd('Screen and text', 'charset', 'charset upper/lower/name', 'Which letters show: upper = capitals and graphics (the C64 starts like this), lower = small and capital letters, or the name of an included character set.', { reg: '$D018 bit 1', example: 'charset lower\nprint "Hello"', snip: 'charset ${1:lower}' }),

  // ---------------------------------------------------------------- text
  cmd('Text', 'text size', 'text size characters', 'How many characters every text in the program can hold: 80 unless you say so, up to 255. Once, in the main program. Longer texts take more memory: 256 bytes for each text and each place in a text list at 255, instead of 81. Typing with input still stops at two screen lines, and a text in data at 253.', { range: '80-255', example: 'text size 255\na$ = repeat$("C64 ", 50)\nprint len(a$)\nprint a$', snip: 'text size ${1:255}' }),
  cmd('Text', 'text variables', 'name$ = "text"', 'A name ending in $ holds text instead of a number: up to 80 letters, digits and symbols (text size allows up to 255). Join texts with +. A text that was never set is empty ("").', { range: '0-80 characters (255 with text size)', example: 'name$ = "ADA"\ngreeting$ = "HELLO " + name$ + "!"\nprint greeting$', snip: '${1:name}$ = "${2:HELLO}"' }),
  cmd('Text', 'input', 'input "question"; variable', 'Asks a question (it adds "? ") and waits for an answer typed on the keyboard, ended with RETURN. Into a text variable it goes as typed; into a number variable it\'s read as a number.', { example: 'input "WHAT IS YOUR NAME"; name$\ninput "HOW OLD ARE YOU"; age\nprint "HELLO "; name$; ", NEXT YEAR YOU\'LL BE "; age + 1', snip: 'input "${1:YOUR NAME}"; ${2:name$}' }),
  fn('Text', 'len', 'len(text$)', 'How many characters a text has.', { range: '0-80 (255 with text size)', example: 'print len("COMMODORE")', snip: 'len(${1:text$})' }),
  fn('Text', 'left$', 'left$(text$, n)', 'The first n characters.', { example: 'print left$("COMMODORE", 3)', snip: 'left$(${1:text$}, ${2:n})' }),
  fn('Text', 'right$', 'right$(text$, n)', 'The last n characters.', { example: 'print right$("COMMODORE", 4)', snip: 'right$(${1:text$}, ${2:n})' }),
  fn('Text', 'mid$', 'mid$(text$, start, n)', 'Characters from the middle: from position start (1 = the first), n of them (leave n out for all the rest).', { example: 'print mid$("COMMODORE", 4, 3)\nprint mid$("COMMODORE", 7)', snip: 'mid$(${1:text$}, ${2:start}, ${3:n})' }),
  fn('Text', 'instr', 'instr(text$, find$)', 'Where find$ first appears in text$ (1 = at the start), or 0 when it isn\'t there.', { example: 'print instr("HELLO WORLD", "WORLD")', snip: 'instr(${1:text$}, ${2:find$})' }),
  fn('Text', 'str$', 'str$(number)', 'A number as text, to join it to other text.', { example: 'score = 120\nline$ = "SCORE: " + str$(score)\nprint line$', snip: 'str$(${1:n})' }),
  fn('Text', 'digits$', 'digits$(number, width)', 'A number as text with zeros in front, for scores and clocks: digits$(42, 6) is 000042.', { range: 'width 1-80 (255 with text size)', example: 'print digits$(42, 6)', snip: 'digits$(${1:score}, ${2:6})' }),
  fn('Text', 'repeat$', 'repeat$(text$, times)', 'The same text several times over (up to 80 characters, or the text size).', { example: 'print repeat$("-", 40)', snip: 'repeat$("${1:-}", ${2:40})' }),
  fn('Text', 'val', 'val(text$)', 'The number at the start of a text (spaces and a - are fine; 0 when there isn\'t one).', { example: 'print val("42 APPLES") + 1', snip: 'val(${1:text$})' }),
  fn('Text', 'chr$', 'chr$(code)', 'The character with this code (PETSCII: 65 is A, 13 is RETURN, 147 clears the screen).', { range: '0-255', example: 'print chr$(65) + chr$(66) + chr$(67)', snip: 'chr$(${1:65})' }),
  fn('Text', 'asc', 'asc(text$)', 'The code of the first character (0 for empty text).', { example: 'print asc("A")', snip: 'asc(${1:text$})' }),

  // ---------------------------------------------------------------- included files
  cmd('Included files', 'include data', 'include data "file" as name', 'Puts a file\'s bytes into the program. Read them with name(i), i from 0. The file sits next to the program.', { snip: 'include data "${1:table.bin}" as ${2:table}' }),
  cmd('Included files', 'include map', 'include map "file" as name width w', 'A map or level: a file of bytes, w to a row. Read it with name(x, y). Made in a map editor (raw bytes) or by any program that writes bytes.', { range: 'width 1-1024', snip: 'include map "${1:level.bin}" as ${2:level} width ${3:40}' }),
  cmd('Included files', 'include charset', 'include charset "file" as name', 'A character set of your own (up to 256 characters of 8 x 8, 2048 bytes; a .64c with its load address is fine too). It goes where the VIC-II can see it and is switched on from the start; charset name, charset upper and charset lower switch between them.', { reg: '$D018 bits 1-3; the set at $2000-$3FFF', snip: 'include charset "${1:font.64c}" as ${2:font}' }),
  cmd('Included files', 'include picture', 'include picture "file" as name', 'A picture: Koala (multicolour, .koa, 10003 bytes) or Art Studio (hires, .art, 9009 bytes). Show it with show picture name.', { snip: 'include picture "${1:title.koa}" as ${2:title}' }),
  cmd('Included files', 'show picture', 'show picture name', 'Puts an included picture on the screen (it switches to the right bitmap mode). At the end of the program the text screen comes back.', { reg: 'bitmap $2000-$3FFF, colours $0400 and $D800', snip: 'show picture ${1:title}' }),
  cmd('Included files', 'include music', 'include music "file.sid" as name', 'A SID tune (a PSID .sid file). It sits at the address it was made for (often $1000) and the program\'s code finds a free place around it. Play it with play music name.', { snip: 'include music "${1:tune.sid}" as ${2:tune}' }),
  cmd('Included files', 'include asm', 'include asm "file"', 'A file of 6502 assembler (.asm), in the way ACME, KickAssembler, 64tass, ca65 and DASM have in common; macros, loops and conditions aren\'t there yet. Its labels work as commands, with up to three numbers for A, X and Y: draw_wave 5. Use call for a label that\'s a command word (call play), and address of for where one is. The file can use the program\'s variables (two bytes each), constants, lists, procedures and included files by name, and other files\' labels. The code goes where there\'s room, or where * = $C000 in the file says. $FB-$FE are free to use, but the program uses them too between calls.', { example: 'include asm "44-wave.asm"\ndrawn = 0\ncls\nprint "HELLO"\ndraw_wave 5', snip: 'include asm "${1:code.asm}"' }),
  cmd('Included files', 'include sample', 'include sample "file.wav" as name [rate r]', 'A sound for the Ultimate\'s sample player: a WAV file (any rate, 8 or 16-bit, mono or stereo) or raw signed 8-bit bytes. It\'s turned into 8-bit mono; rate makes it that many samples a second (8000 is plenty for effects and halves a 16000 one). Up to 40000 bytes each, 64 KB in all. When the program starts the samples are copied into REU bank 0 (so keep your own reu store to banks 1 and up). Play it with play sample name.', { range: 'rate 1000-48000', snip: 'include sample "${1:boom.wav}" as ${2:boom}' }),
  cmd('Included files', 'play music', 'play music name [song n]', 'Starts an included SID tune (song 1 unless you say). It plays by itself while the program goes on, at the same speed on PAL and NTSC (50 times a second; a tune marked as made for NTSC runs once a frame). Sound effects and play "notes" use the same SID chip, so they can mix in oddly.', { snip: 'play music ${1:tune}' }),
  fn('Included files', 'address of', 'address of name', 'Where an included file (or a list) is in memory, for copy, peek and poke.', { example: 'dim scores(9)\nprint address of scores', snip: 'address of ${1:name}' }),
  fn('Included files', 'size of', 'size of name', 'How many bytes an included file (or a list) takes.', { example: 'dim scores(9)\nprint size of scores', snip: 'size of ${1:name}' }),

  // ---------------------------------------------------------------- graphics
  cmd('Graphics', 'mode', 'mode M_TEXT / M_MULTICOLOUR_TEXT / M_EXTENDED / M_BITMAP / M_MULTICOLOUR_BITMAP', 'The screen mode. The bitmap modes draw pixels (plot, line, circle...): M_BITMAP is 320 x 200 with one pen colour per 8 x 8 block, M_MULTICOLOUR_BITMAP is 160 x 200 wide pixels with up to 3 colours per 4 x 8 block. Switching to a bitmap clears it; at the end of the program the text screen comes back.', { reg: '$D011, $D016, $D018; bitmap $2000-$3FFF', example: 'mode M_BITMAP\ncircle 160, 100, 50\nwait key', snip: 'mode ${1:M_BITMAP}' }),
  cmd('Graphics', 'pen', 'pen colour', 'The colour plot, line, box and circle draw in.', { range: '0-15 or a C_ colour', example: 'mode M_BITMAP\npen C_YELLOW\nline 0, 0 to 319, 199\nwait key', snip: 'pen ${1:C_YELLOW}' }),
  cmd('Graphics', 'plot', 'plot x, y', 'Sets one pixel in the pen colour. In M_BITMAP, the pen colours the pixel\'s whole 8 x 8 block (the C64 has one pen colour per block). Off the picture: nothing happens.', { range: 'x 0-319 (0-159 in multicolour), y 0-199', example: 'mode M_BITMAP\nfor x = 0 to 319\n  plot x, 100 + x / 4\nnext\nwait key', snip: 'plot ${1:x}, ${2:y}' }),
  cmd('Graphics', 'unplot', 'unplot x, y', 'Clears one pixel.', { example: 'mode M_BITMAP\nplot 10, 10\nunplot 10, 10', snip: 'unplot ${1:x}, ${2:y}' }),
  fn('Graphics', 'point', 'point(x, y)', 'Is this pixel set? 1 = yes, 0 = no (or off the picture).', { example: 'mode M_BITMAP\nplot 5, 5\nif point(5, 5) then border C_GREEN\nwait key', snip: 'point(${1:x}, ${2:y})' }),
  cmd('Graphics', 'line', 'line x1, y1 to x2, y2', 'Draws a straight line in the pen colour.', { example: 'mode M_BITMAP\nline 0, 0 to 319, 199\nline 319, 0 to 0, 199\nwait key', snip: 'line ${1:x1}, ${2:y1} to ${3:x2}, ${4:y2}' }),
  cmd('Graphics', 'box', 'box x1, y1 to x2, y2', 'Draws the outline of a box from one corner to the other.', { example: 'mode M_BITMAP\nbox 50, 50 to 270, 150\nwait key', snip: 'box ${1:x1}, ${2:y1} to ${3:x2}, ${4:y2}' }),
  cmd('Graphics', 'filled box', 'filled box x1, y1 to x2, y2', 'Draws a solid box.', { example: 'mode M_BITMAP\nfilled box 100, 60 to 220, 140\nwait key', snip: 'filled box ${1:x1}, ${2:y1} to ${3:x2}, ${4:y2}' }),
  cmd('Graphics', 'filled circle', 'filled circle x, y, radius', 'Draws a solid circle.', { example: 'mode M_BITMAP\npen C_YELLOW\nfilled circle 160, 100, 50\nwait key', snip: 'filled circle ${1:160}, ${2:100}, ${3:40}' }),
  cmd('Graphics', 'draw text', 'draw text x, y, value [size n]', 'Writes on the bitmap at any pixel, in the pen colour, with letters up to 25 times as big. ; joins values as in print. The letters are always the C64\'s own capitals and graphics signs, not an included character set.', { range: 'size 1-25', example: 'mode M_BITMAP\npen C_YELLOW\ndraw text 40, 80, "HELLO" size 6\nwait key', snip: 'draw text ${1:x}, ${2:y}, "${3:HELLO}" size ${4:2}' }),
  cmd('Graphics', 'circle', 'circle x, y, radius', 'Draws a circle around x, y. (In multicolour the pixels are twice as wide, so it looks wider.)', { example: 'mode M_BITMAP\nfor r = 10 to 90 step 20\n  circle 160, 100, r\nnext\nwait key', snip: 'circle ${1:160}, ${2:100}, ${3:50}' }),
  cmd('Graphics', 'bitmap clear', 'bitmap clear', 'Clears the bitmap (mode M_BITMAP already does).', { reg: '$2000-$3FFF, colours in $0400-$07E7', example: 'mode M_BITMAP\nplot 10, 10\nbitmap clear' }),

  // ---------------------------------------------------------------- raster and scrolling
  cmd('Raster and scrolling', 'wait raster', 'wait raster line', 'Waits until the screen beam reaches a line (0-311 on PAL, 0-262 NTSC; the picture is lines 51-250). Change colours right after it for a colour bar.', { reg: '$D012 and $D011 bit 7', example: "' a split screen: blue at the top, red from line 150\nforever\n  wait raster 50\n  border C_BLUE\n  wait raster 150\n  border C_RED\nend forever", snip: 'wait raster ${1:100}' }),
  cmd('Raster and scrolling', 'on raster', 'on raster line call name', 'From now on the procedure runs every time the screen beam reaches that line, by itself, while the rest of the program goes on: colour bars, split screens, a scrolling strip under a still one. Up to 8 procedures, on lines 0-250 (the picture is lines 51-250). Run it again with another line to move it, also from inside the procedure. Moved from inside itself, it runs once a frame at its new line. They must be quick: no print, wait, text, sounds, fill, mode or goto, and the rest of the program can\'t call them (or anything they call). For a split screen, poke the VIC-II\'s registers ($D011, $D016, $D018) in them.', { range: 'line 0-250, up to 8 procedures', reg: '$D012, $D019, $D01A (raster interrupt)', example: "' blue border at the top, red from line 150\non raster 50 call top\non raster 150 call bottom\nwait 5 seconds\nprocedure top\n  border C_BLUE\nend procedure\nprocedure bottom\n  border C_RED\nend procedure", snip: 'on raster ${1:100} call ${2:name}' }),
  cmd('Raster and scrolling', 'stop raster', 'stop raster [name]', 'Stops a raster procedure (or, with no name, all of them).', { example: "on raster 100 call bar\nwait 2 seconds\nstop raster bar\nprocedure bar\n  background C_RED\nend procedure", snip: 'stop raster ${1:name}' }),
  fn('Raster and scrolling', 'raster', 'raster', 'The line the screen beam is drawing now.', { reg: '$D012, $D011 bit 7', example: 'print raster' }),
  cmd('Raster and scrolling', 'shift screen', 'shift screen left / right / up / down', 'Moves everything on the screen (and its colours) one character that way; the row or column left behind is cleared to spaces in the text colour. With scroll x / scroll y this makes smooth scrolling.', { example: 'print "MOVE ME"\nfor i = 1 to 10\n  shift screen right\n  wait frames 5\nnext', snip: 'shift screen ${1:left}' }),
  cmd('Raster and scrolling', 'scroll x', 'scroll x n', 'Moves the whole screen 0-7 pixels to the right: smooth sideways scrolling, one pixel at a time (then move the characters a whole column).', { range: '0-7', reg: '$D016 bits 0-2', example: 'columns 38\nfor s = 7 to 0 step -1\n  scroll x s\n  wait frames 5\nnext', snip: 'scroll x ${1:0}' }),
  cmd('Raster and scrolling', 'scroll y', 'scroll y n', 'Moves the whole screen 0-7 pixels down (3 is normal).', { range: '0-7', reg: '$D011 bits 0-2', example: 'rows 24\nscroll y 7\nwait 1 seconds\nscroll y 3', snip: 'scroll y ${1:3}' }),
  cmd('Raster and scrolling', 'columns', 'columns 38/40', 'Narrows the screen to 38 columns, hiding the edges while scrolling sideways.', { reg: '$D016 bit 3', example: 'columns 38', snip: 'columns ${1:38}' }),
  cmd('Raster and scrolling', 'rows', 'rows 24/25', 'Shortens the screen to 24 rows, hiding the edge while scrolling up or down.', { reg: '$D011 bit 3', example: 'rows 24', snip: 'rows ${1:24}' }),
];

// ---------------------------------------------------------------- named values
const colourEntries: Entry[] = Object.entries(COLOURS).map(([n, v]) => e('value', 'Named values', 'C_' + n.toUpperCase(), 'C_' + n.toUpperCase(), `Colour ${v}.`, { swatch: v, range: String(v), example: `border C_${n.toUpperCase()}` }));
const NAMED_DESC: Record<string, string> = { w_: 'waveform', f_: 'filter type', e_: 'sprite edge rule', k_: 'key', m_: 'screen mode, for mode' };
const namedEntries: Entry[] = Object.entries(NAMED).filter(([n]) => n !== 'w_sawtooth' && !n.includes('multicolor')).map(([n, v]) => {
  const kind = NAMED_DESC[n.slice(0, 2)] ?? '';
  return e('value', 'Named values', n.toUpperCase(), n.toUpperCase(), kind === 'key' ? `The ${n.slice(2).replace('_', ' ')} key (code ${v}), for key and keydown.` : `A ${kind} (${v}).`, { range: String(v) });
});
CATALOGUE.push(...colourEntries, ...namedEntries);

/** Entry by name (case-insensitive) */
const BY_NAME = new Map(CATALOGUE.map((x) => [x.name.toLowerCase(), x] as const));
export function lookup(name: string): Entry | undefined { return BY_NAME.get(name.toLowerCase()); }

/** The entry for a word, trying it with the word before it first ("sprite" + "x" -> "sprite x"). */
export function entryFor(word: string, before = '', before2 = ''): Entry | undefined {
  const w = word.toLowerCase(), b = before.toLowerCase(), b2 = before2.toLowerCase();
  return lookup(`${b2} ${b} ${w}`) ?? lookup(`${b} ${w}`) ?? lookup(w) ?? (w === 'seconds' ? lookup('wait seconds') : undefined);
}

/** Text a snippet inserts and where its Tab stops are (offsets into the text). */
export function expandSnippet(snip: string): { text: string; stops: [number, number][] } {
  let text = '';
  const stops: [number, number, number][] = [];
  const re = /\$\{(\d+)(?::([^}]*))?\}/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(snip))) {
    text += snip.slice(last, m.index);
    const start = text.length;
    text += m[2] ?? '';
    stops.push([+m[1], start, text.length]);
    last = re.lastIndex;
  }
  text += snip.slice(last);
  stops.sort((a, b) => a[0] - b[0]);
  return { text, stops: stops.map(([, s, e2]) => [s, e2]) };
}
