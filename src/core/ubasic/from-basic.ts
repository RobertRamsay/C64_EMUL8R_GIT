// "Coming from C64 BASIC": the BASIC built into the C64 beside EMUL8R BASIC. Shown in the
// reference window and at the front of the PDF. The tests compile every `now`, check that every
// `see` is in the catalogue, and run both sides of each row with `out` on the emulated C64.

export interface FromRow {
  /** in C64 BASIC (without line numbers, unless they're the point) */
  old: string;
  now: string;
  note?: string;
  /** its page in the reference */
  see?: string;
  /** what both print: the tests run them */
  out?: string;
  /** lines the tests put before `now` to make a whole program of it */
  pre?: string;
}

export const FROM_INTRO = 'EMUL8R BASIC will look familiar, but it is a new language: programs written for the C64\'s own BASIC need changing before they run here. It is turned into machine code first, so it is much faster.';

/** what works differently, the things most likely to catch you out first */
export const FROM_DIFFERENT: string[] = [
  'There are no line numbers. To jump to a place, name it with label and use goto or gosub with that name. A loop or a procedure is often clearer.',
  'Numbers are whole numbers from -32768 to 32767. 7 / 2 is 3, and going past the end wraps round: 32767 + 1 is -32768. Only speeds and waits take fractions, like wait 0.5 seconds.',
  'print puts no spaces round numbers: print "SCORE";s shows SCORE10. Add your own: print "SCORE "; s.',
  'A for loop checks before it starts, so for i = 5 to 1 does nothing. In C64 BASIC it runs once.',
  'Every letter of a name counts, so player and planet are two variables. C64 BASIC only looks at the first two letters. Names like score are fine too: C64 BASIC trips over the OR inside.',
  'Variables set inside a procedure or function belong to it. Use shared to change one of the main program\'s.',
  'dim comes before you use a list, even a small one.',
  'Command words can be typed in capitals or small letters, and need a space after them.',
];

export const FROM_GROUPS: { title: string; rows: FromRow[] }[] = [
  { title: 'Screen and colours', rows: [
    { old: 'PRINT CHR$(147)', now: 'cls', see: 'cls' },
    { old: 'POKE 53280,2', now: 'border C_RED', note: 'The poke works too.', see: 'border' },
    { old: 'POKE 53281,0', now: 'background C_BLACK', see: 'background' },
    { old: 'POKE 646,1', now: 'ink C_WHITE', see: 'ink' },
    { old: 'PRINT TAB(5);"HI"', now: 'print "     HI"', note: 'There is no TAB or SPC. To print at an exact place, use print at.', out: '     HI', see: 'print at' },
    { old: 'POKE 1024,1', now: 'char(0, 0) = 1', note: 'Column, then row, both from 0.', see: 'char' },
    { old: '? "HI"', now: 'print "HI"', note: 'No short forms, but the editor finishes words for you.', out: 'HI', see: 'print' },
  ] },
  { title: 'Jumps, loops and decisions', rows: [
    { old: '10 PRINT "HI"\n20 GOTO 10', now: 'label again\nprint "HI"\ngoto again', see: 'label' },
    { old: '10 PRINT "HI"\n20 GOTO 10', now: 'forever\n  print "HI"\nend forever', note: 'The same again, as a loop.', see: 'forever' },
    { old: 'FOR I=1 TO 3:PRINT "*";:NEXT', now: 'for i = 1 to 3\n  print "*";\nnext', out: '***', see: 'for' },
    { old: 'IF A=1 THEN PRINT "ONE"', now: 'if a = 1 then print "ONE"', see: 'if' },
    { old: 'GOSUB 100', now: 'hello\nprocedure hello\n  print "HI"\nend procedure', note: 'gosub with a label works too.', see: 'procedure' },
    { old: 'ON X GOTO 100,200', now: 'select x\n  case 1\n    print "ONE"\n  case 2\n    print "TWO"\nend select', see: 'select' },
    { old: 'DEF FN D(X)=X*2', now: 'function double(x)\n  return x * 2\nend function', see: 'function' },
  ] },
  { title: 'Numbers and text', rows: [
    { old: 'LET A=5', now: 'a = 5', see: '=' },
    { old: 'PRINT INT(7/2)', now: 'print 7 / 2', note: 'Dividing always gives a whole number, so INT isn\'t needed.' },
    { old: 'INT(RND(1)*6)+1', now: 'random(1, 6)', pre: 'x = ', see: 'random' },
    { old: 'A$=LEFT$("HELLO",2):PRINT A$', now: 'a$ = left$("HELLO", 2)\nprint a$', note: 'left$, right$, mid$, len, val, str$, chr$ and asc are all here.', out: 'HE', see: 'left$' },
    { old: 'READ A$:PRINT A$:DATA CAT', now: 'read a$\nprint a$\ndata "CAT"', note: 'Text in data needs quotes.', out: 'CAT', see: 'data' },
    { old: 'DIM A(20)', now: 'dim a(20)', note: 'Places 0 to 20, as before.', see: 'dim' },
  ] },
  { title: 'Keys, joystick and time', rows: [
    { old: 'GET A$:IF A$="" THEN 10', now: 'wait key', see: 'wait key' },
    { old: 'GET A$:IF A$="Q" THEN END', now: 'if key = K_Q then end', see: 'key' },
    { old: 'INPUT "NAME";N$', now: 'input "NAME"; n$', note: 'One answer for each input.', see: 'input' },
    { old: 'IF (PEEK(56320)AND16)=0 THEN', now: 'if joy fire(2) then', pre: '', note: 'Joystick in port 2.', see: 'joy fire' },
    { old: 'FOR T=1 TO 1000:NEXT', now: 'wait 1 seconds', note: 'Empty loops are far too fast to wait with.', see: 'wait seconds' },
    { old: 'PRINT TI/60', now: 'print timer / 60', note: 'reset timer sets it back to 0.', see: 'timer' },
  ] },
  { title: 'Sprites, sound, memory and disk', rows: [
    { old: 'V=53248:POKE V+21,1\nPOKE V,100:POKE V+1,80', now: 'sprite on(0)\nsprite x(0) = 76\nsprite y(0) = 30', note: 'x 0, y 0 is the corner of the picture, not of the border.', see: 'sprite x' },
    { old: 'POKE 54296,15', now: 'volume 15', see: 'volume' },
    { old: 'POKE 49152,7:PRINT PEEK(49152)', now: 'poke 49152, 7\nprint peek(49152)', note: 'The same, and sys too.', see: 'poke' },
    { old: 'LOAD "$",8 then LIST', now: 'directory', see: 'directory' },
    { old: 'OPEN 1,8,2,"SCORES,S,W"', now: 'save "SCORES" from 49152 length 100', note: 'There is no OPEN, PRINT# or INPUT#. load and save move a piece of memory.', see: 'save' },
  ] },
];
