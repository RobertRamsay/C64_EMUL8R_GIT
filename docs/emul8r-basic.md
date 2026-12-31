# EMUL8R BASIC — design proposal

Named EMUL8R BASIC on 2026-12-22 (called "Ultimate BASIC" up to 0.4.41). Status (2026-12-20): stages 1-6f built (compiler, editor, sprites/input/sound, suggestions and reference, projects, graphics/text/includes/raster/mouse/disk/Ultimate/samples/debugging); see section 13.

A BASIC for the C64 that reads as close to plain English as possible and
turns the hardware registers into simple words: `border C_WHITE`,
`sprite x(0) = 100`, `joy fire(2)`. Part of C64EMUL8R, **free**, with no
features held back. Programs made with it belong to their authors: share or
sell them, no credit needed (welcome, though).

## 1. How it works

- An **EMUL8R BASIC** button to the right of the Ultimate button opens the
  editor beside the C64 screen.
- **Run** (Ctrl+Enter) compiles the program to 6510 machine code and starts it.
  With the program already running, Ctrl+Enter recompiles and restarts it.
- The result is an ordinary `.prg`: it runs on a real C64, goes over with
  Send to C64 Ultimate, and the debugger steps through it.
- Compiling (not interpreting) keeps it fast enough for games.

## 2. Ground rules of the language

1. **English first.** Commands are full words (`background`, `colour`,
   `multicolour`), with no short forms like `back` or `bkg` that could clash
   with variable names; autocomplete saves the typing. American spellings
   (`color`, `gray`) are accepted; help and examples show the British ones.
2. **Numbered things use brackets:** `sprite x(0)`, `background(1)`,
   `voice wave(1)`, `joy fire(2)`.
3. **Named values have a prefix**, so they never clash with variables, and
   typing the prefix lists the whole family in autocomplete:

   | Prefix | Family | Examples |
   |---|---|---|
   | `C_` | colours | `C_WHITE`, `C_LIGHT_BLUE` |
   | `W_` | SID waveforms | `W_TRIANGLE`, `W_SAW`, `W_PULSE`, `W_NOISE` |
   | `F_` | filter types | `F_LOWPASS`, `F_BANDPASS`, `F_HIGHPASS` |
   | `K_` | keys | `K_SPACE`, `K_RETURN`, `K_F1`, `K_A` |
   | `E_` | sprite edge rules | `E_STOP`, `E_WRAP`, `E_BOUNCE`, `E_HIDE` |
   | `M_` | screen modes | `M_TEXT`, `M_BITMAP`, `M_MULTICOLOUR_BITMAP` |

4. **Numbers always work** wherever a named value does.
5. **`=` is optional** for simple settings: `border C_WHITE` = `border = C_WHITE`.
6. No line numbers; capitals don't matter. Comments: `//` or `'` anywhere on a line, `;` as the
   first thing on a line (elsewhere `;` joins things in `print`), or `rem`.

## 3. Colours

| No. | Name | No. | Name |
|---|---|---|---|
| 0 | `C_BLACK` | 8 | `C_ORANGE` |
| 1 | `C_WHITE` | 9 | `C_BROWN` |
| 2 | `C_RED` | 10 | `C_LIGHT_RED` |
| 3 | `C_CYAN` | 11 | `C_DARK_GREY` |
| 4 | `C_PURPLE` | 12 | `C_GREY` |
| 5 | `C_GREEN` | 13 | `C_LIGHT_GREEN` |
| 6 | `C_BLUE` | 14 | `C_LIGHT_BLUE` |
| 7 | `C_YELLOW` | 15 | `C_LIGHT_GREY` |

`GRAY` spellings are accepted. Colours are only ever `C_` names or numbers:
no bare names like `white`, and no `ground` for background, so ordinary
words stay free for variables.

## 4. Command list

### Program structure
| Command | Meaning |
|---|---|
| `label name:` / `goto name` | jump to a named label |
| `gosub name` … `return` | subroutine |
| `procedure name(a, b)` … `end procedure` | named routine, no result; call as `name 1, 2` or `call name(1, 2)` |
| `function name(a, b)` … `return value` … `end function` | named routine that gives a result: `d = distance(x1, y1, x2, y2)` (see section 5) |
| `end` / `stop` | end the program (to pause in the debugger: `breakpoint`) |
| `code at $C000` | first line only: where the machine code goes (see section 14) |
| `asm` … `end asm` | inline 6502 assembly; variables, lists, constants, labels and procedures work as names |

### Variables, data and maths
| Command | Meaning |
|---|---|
| `x = 5` | no declaring needed; whole numbers −32768…32767 by default |
| `name$ = "text"` | text: names ending in `$` (up to 80 characters, or up to 255 with `text size 255`); no types to declare |
| `const speed = 3` | fixed value (giving it another value is an error) |
| `dim map(40, 25)` | arrays (several on one line: `dim a(5), b(5)`) |
| `dim score = 10, name$` | declares plain variables; only needed with `option explicit` |
| `type enemy` … `end type`, `dim foes(7) as enemy`, `foes(i).x` | structures: fields are numbers or texts; `foes(1) = foes(2)` and `swap` do all of them (each field is a variable or list of its own: `structs.ts`) |
| `option explicit` | every variable needs a `dim` before it is used (in a project: in all scripts) |
| `data`, `read`, `restore [label]`, `data left` | value lists (numbers and texts) |
| `increase x by 5`, `decrease x`, `swap a, b` | change variables or list places |
| `sort list [by field] [from a to b] [down]` | in order: numbers (machine code), texts, or structures by a field |
| `either(condition, a, b)` | one of two numbers or texts |
| `keep times = 10` | in a procedure: a variable that holds its value until the next call |
| `+ - * / mod`, `and or xor not`, `<< >>` | operators |
| `abs sgn min max hi lo sqr` | maths functions |
| `sin(angle[, size])`, `cos(…)` | degrees; -size to size (100 unless said) |
| `distance(x1, y1, x2, y2)`, `limit(n, low, high)` | how far apart; kept between two numbers |
| `hex$(n[, width])`, `bin$(n[, width])` | a number in hex or binary |
| `digits$(n, width)`, `repeat$(t$, n)` | zeros in front; the same text over and over |
| `len left$ right$ mid$ instr str$ val chr$ asc`, `+` joins, `= <> < >` compare | text functions |

### Random numbers
| Command | Meaning |
|---|---|
| `rnd(n)` | 0 to n−1 |
| `random(a, b)` | a to b, both included: `random(1, 6)` |
| `choose(a, b, c, …)` | one of the values at random; numbers, colours, text, variables |
| `chance(25)` | true 25 % of the time |
| `shuffle list [from a to b]` | mix up an array (it starts at 0) |
| `random seed 1234` | same sequence every run (levels, testing) |
| `s = random seed` | read the current seed (level codes) |
| `randomize` | unpredictable seed; mixes in the moment of the player's first key/fire press, because an emulator starts on the same cycle every run |

A small 16-bit generator, a few cycles per number.

### Decisions and loops
| Command | Meaning |
|---|---|
| `if … then …` / `if` … `else if` … `else` … `end if` | one-line or block |
| `for i = 1 to 10 step 2` … `next` | counted loop with a counter |
| `repeat 5` … `end repeat` | run 5 times (count may be a variable; `times` optional; one-line `repeat 3: sound beep`) |
| `repeat` … `until cond` | loop until true (bare `repeat` = this form) |
| `while cond` … `end while` | loop while true |
| `forever` … `end forever` | endless (game loops) |
| `exit` / `continue` | leave the loop / next round |
| `select x` … `case 1, 2` … `case 5 to 9` … `case else` … `end select` | pick a case (numbers or text) |

### Screen and text
| Command | Meaning |
|---|---|
| `border n` | border colour ($D020) |
| `background n` (= `background(0)`) | background colour ($D021) |
| `background(1..3) = n` | extra background colours ($D022–$D024) |
| `cls` | clear screen |
| `print …` / `print at x, y, …` / `print centre row, …` | text |
| `ink n` | text colour |
| `reverse on/off` | reversed text |
| `char(x, y) = code` / `charcolour(x, y) = c`, `char(x, y)` / `charcolour(x, y)` | write/read a screen cell / its colour (-1 off the screen) |
| `fill x, y, w, h, char, colour` | fill an area |
| `charset upper/lower` | character set; with `lower` in the program, texts keep their capitals and small letters (`charset at addr`: with `include charset`, 6c) |
| `screen on/off` | blanking |
| `screen at $0C00` | the text screen somewhere else ($0400/$0800/$0C00, $2000-$3C00); the code moves out of its way, BASIC gets $0400 back at the end |

### Graphics
| Command | Meaning |
|---|---|
| `mode M_TEXT / M_MULTICOLOUR_TEXT / M_EXTENDED / M_BITMAP / M_MULTICOLOUR_BITMAP` | screen mode |
| `plot`, `unplot`, `line x1, y1 to x2, y2` | pixels, lines |
| `box`, `filled box`, `circle x, y, r`, `filled circle`, `pen n` | shapes, drawing colour |
| `draw text x, y, … [size n]` | the C64's letters on the bitmap, at any pixel, 1-25 times the size |
| `triangle x1, y1 to x2, y2 to x3, y3`, `filled triangle …` | outline or solid |
| `bitmap clear`, `point(x, y)`, `unplot x, y`, `filled box` | bitmap helpers (pictures: `include picture`, 6c). After `bitmap clear` the screen is still a bitmap: write with `draw text`, or `mode M_TEXT` first for `print` (the compiler warns) |

### Scrolling and raster
| Command | Meaning |
|---|---|
| `scroll x n` / `scroll y n` (0-7) | fine scroll |
| `columns 38/40`, `rows 24/25` | narrow screen for scrolling |
| `shift screen left/right/up/down` | move the screen (and its colours) one cell; what's left behind is cleared |
| `wait frame` / `wait frames n` | sync to the refresh (50/s PAL, 60/s NTSC) |
| `wait raster n`, `raster` | wait for / read the beam line |
| `on raster n call proc` | raster interrupt: the procedure runs at line n (0-250) every frame, up to 8 |
| `stop raster [proc]` | stop one raster procedure, or all |

### Including graphics, sound and data files

Sprites, character sets, pictures, maps and music are made in their own editors
(the emulator's sprite editor, the C64 Dev Machine) and included by file, so the
program text stays readable:

| Command | Meaning |
|---|---|
| `include sprites "ship.spd" at 13` | sprite frames from a sprite file (SpritePad .spd, raw 64-byte frames, or the sprite editor's files), first frame number 13 |
| `include charset "font.bin"` / `include charset "font.64c"` | a character set |
| `include picture "title.koa"` | a Koala multicolour picture (also hires .art/.bin) |
| `include map "level1.bin" as level1` | a screen or tile map, read with `level1(x, y)` |
| `include music "tune.sid"` | a SID tune, played with `play sid` |
| `include data "table.bin" as table` | any bytes, read with `table(i)` |
| `include asm "player.asm"` | a file of 6502 assembler; its labels work as commands |

**The Files list.** Drop files on the editor, or use New > Add a file, and the include line is
written for you at the top of the start script: the editor works out what the file is (and
asks when it can't tell), picks a free name or the next free sprite frames, and shows it under
the scripts with a small picture. Click a file to go to its line; its menu replaces it or takes
it out of the program (the file itself is never deleted). A missing file has a red cross.

A file from outside the program's folder can be **copied** in (the project still works when you
move or share it) or **linked** (used where it is, marked with an arrow; its menu can copy it in
later). The editor asks, and Settings > EMUL8R BASIC keeps a choice. The list is read from the
include lines, so writing them by hand does the same. Disk images and archives dropped on the
editor still go to the C64. Not read yet: PNG and other PC pictures, CharPad .ctm, SpritePad
files newer than 1.x.

**Assembler files.** `include asm "player.asm"` puts a file of machine code in the program. Click it
in Files to edit it in the editor; mistakes in it show like the program's own, and Run saves it.

- *From BASIC:* a label is a command, with up to three numbers for A, X and Y (`draw_wave 5`; with one
  number X has its high byte). `call play` is for labels that are command words, `address of table`
  says where one is, and `asm` blocks can use them too.
- *From the file:* the program's constants, variables (two bytes, low one first), lists, procedures and
  included files work by name, and so do the labels of every other assembler file. A variable has to be
  used in the BASIC program for it to be there. Capitals make no difference.
- *Where it goes:* with the program, wherever there's room; after `* = $C000`, at that address
  ($0900-$9FFF or $C000-$CFFF). `$FB-$FE` are free to use, but the program uses them too between calls.
- *What's understood:* the instructions (also the undocumented ones); `name = value` (also `.const`,
  `.label`, `.var`, `!addr`, `equ`); sums with `+ - * / % & | ^ ~ << >> < >` and `*` for this address; labels with a
  colon (or without, at the edge), `@local` to the label above, `.local` to the `!zone`, nameless `-` `+` and
  `!:` `!-` `!+`; `.byte .word .text .fill .align .incbin .include` and the names ACME (`!byte`),
  KickAssembler (`.import binary`, `.encoding`), 64tass, ca65 and DASM (`dc.b`) have for them. `.text` and `.byte "..."` are PETSCII, `.scr`/`!scr`
  screen codes (small letters for the usual capitals). Files named inside are found from that file's folder.
- *Not there:* macros, functions, loops, conditions and `{ }` blocks: each says so. `;` starts a comment, also in
  KickAssembler files. A whole program with its own `* = $0801` can't be included.

**The to-do list.** The To do button shows a list of tasks for the program (the number is what's
left). Type a task and press Enter; click one to tick it. Rest the pointer on a task to add a
subtask (+), change it or delete it. The ⋯ menu makes groups, which fold, and tasks are dragged into
them, out of them and up and down; removing a group keeps its tasks. "Clear N ticked" tidies up, and
a ticked task keeps the subtasks that aren't ticked yet. Ctrl+Z / Ctrl+Y over the list undo and redo
its changes. The list is saved in the program's own file, as `'@todo` comment lines the compiler
passes over. It can also be saved as a file of its own (.ubtodo), and lists from C64 Dev Machine and
Amiga Dev Machine load too (merged or in place of this one).

The compiler places each file in memory where the VIC-II can see it (sprites
and character sets must sit in the same 16 KB bank as the screen) and shows it
in the memory bar; a file that doesn't fit, or a place the VIC-II can't see,
is reported in plain English.

### Sprites (0–7)
| Command | Meaning |
|---|---|
| `sprite on(n)` / `sprite off(n)` | show / hide |
| `sprite x(n)`, `sprite y(n)` | position (X over 255 handled) |
| `sprite colour(n)`, `sprite shape(n)` | colour, frame |
| `sprite multicolour(n)`, `sprite colour1`/`colour2` | multicolour |
| `sprite wide(n)`, `sprite tall(n)`, `sprite behind(n)` | expand, priority |
| `sprite define 13` … `end define` | frame drawn in `.`/`#` rows (opens in the sprite editor) |
| `animate sprite n frames a to b speed s` | runs by itself |
| `move sprite n to x, y` | jump there now |
| `move sprite n to x, y speed s` | glide at s pixels per frame in a straight line, by itself; s may be a variable or a fraction (`0.5`) |
| `sprite moving(n)`, `wait sprite n`, `stop sprite n` | glide state |
| `sprite speed x(n) = s`, `sprite speed y(n) = s` | steady drift per frame |
| `sprite edge(n) = E_STOP/E_WRAP/E_BOUNCE/E_HIDE`, `sprite at edge(n)` | screen edge rule and test |
| `sprite hit(n)`, `sprite hits(a, b)`, `background hit(n)` | collisions |

Fractions use a whole part plus a hidden 1/256 part per sprite. At 50 frames/s,
`speed 2` crosses 320 pixels in 3.2 s (NTSC is 20 % faster).

### Input
| Command | Meaning |
|---|---|
| `joy up/down/left/right/fire(p)` | joystick port 1 or 2 |
| `joy x(p)`, `joy y(p)` | -1, 0 or 1: `x = x + joy x(2)` |
| `wait fire(p)` | wait for fire (also stirs the random seed) |
| `key`, `wait key`, `keydown(K_SPACE)` | keyboard |
| `input "prompt"; v` | type a value |
| `mouse x`, `mouse y`, `mouse left button` (or `mouse button`), `mouse right button` | 1351 mouse (x 0-319, y 0-199) |
| `mouse port 1/2` | where the mouse is (port 1 unless said) |
| `paddle(n)`, `paddle fire(n)` | paddles 1-4 (1, 2 in port 1; 3, 4 in port 2), 0-255 |

### Sound
| Command | Meaning |
|---|---|
| `sid2 at $D420` | a second SID: its voices are voices 4-6 (volume and filter set both chips) |
| `volume n` | master volume |
| `voice wave(v) = W_PULSE` | waveform |
| `voice envelope(v) = a, d, s, r` | ADSR |
| `voice pulse(v) = n`, `voice note(v) = "C4"`, `voice frequency(v) = n` | pulse width, pitch |
| `voice on(v)` / `voice off(v)` | gate |
| `play "C4 E4 G4"` | music string in the background |
| `filter cutoff n`, `filter resonance n`, `filter type F_LOWPASS`, `filter voice(v) on` | filter |
| `sound beep / zap / explosion / pickup` | ready-made effects |
| `include music "x.sid" as tune`, `play music tune`, `stop music` | SID tunes (see Included files) |

Voices 1–3 use the first SID and 4–6 use the second. A fixed voice of 4–6 or a variable
voice number enables the second chip at `$D420`. To choose another address, put
`sid2 at $D500` once in the main program. Valid addresses run from `$D420` to `$D7E0`
or `$DE00` to `$DFE0` in steps of `$20`. Avoid addresses used by other hardware.
The editor sets the address for Run. A standalone PRG needs the same hardware configuration.
Volume, filter cutoff, resonance and type apply to both chips. Use `filter voice(v) on`
to route just that voice. Out-of-range constants are errors and invalid runtime voice numbers
are ignored. See example 34 for a six-voice chord and a filter sweep.

### Time and memory
| Command | Meaning |
|---|---|
| `wait 0.5 seconds`, `timer`, `reset timer` | timing (`timer` counts 60 a second on PAL and NTSC) |
| `frame rate` | 50 on PAL, 60 on NTSC |
| `peek`, `poke`, `peekw`, `pokew` | raw memory (`w`: two bytes) |
| `copy a to b length n`, `fill memory at a length n with v` | block moves |
| `sys addr` | call machine code (bytes free: the editor's memory bar) |

### Disk
`load "x" [to addr]`, `save "x" from addr length n` (replaces), `directory`, `file exists("x")`,
`disk error` (the drive's number: 0 fine, 62 not found, 5 no drive), `disk message$`,
`disk device n`.

### Ultimate features
`speed 48`, `badlines on/off`, `reu store a to bank, place length n`, `reu fetch bank, place
to a length n`, `reu swap a with bank, place length n`, `reu size` (64 KB banks), `is ultimate`;
`include sample "f.wav" as s [rate r]`, `play sample s [channel n] [volume v] [pan p] [rate r]
[loop]`, `stop sample n / name`, `stop samples` (Ultimate Audio); `ultimate command target,
command, …` with `ultimate reply$`, `ultimate reply(n)`, `ultimate reply size`,
`ultimate status$`, `ultimate error`; `ultimate time$`, `ultimate model$`, `ultimate lights "Green"`,
`ultimate setting "group", "name", value`, `palette colour(c) = r, g, b`,
`palette reset` (command interface).
Using these marks the program as needing an Ultimate 64 (the existing
"needs an Ultimate 64" pop-up).

### Debugging
`debug print …` (the editor's Debug print box and the debugger log), `breakpoint` (the
debugger stops on that line), `watch x, list(3)` (the debugger's watch list). Nothing on a real
C64: breakpoint and watch make no code, debug print is a JSR to an RTS.

## 5. Functions and procedures

```
function distance(x1, y1, x2, y2)
  dx = abs(x2 - x1)
  dy = abs(y2 - y1)
  return max(dx, dy)
end function

procedure explode(n)
  sound explosion
  animate sprite n frames 20 to 27 speed 3
end procedure

if distance(px, py, ex, ey) < 12 then explode 1
```

- **Functions** give a result and can be used inside any expression;
  **procedures** don't. Both take parameters.
- **Local by default.** Variables first set inside a function belong to it;
  `shared score` uses the program-wide one.
- **Optional parameters** with defaults: `procedure flash(n, times = 3)`.
- **Several results** through `byref`: `procedure get_pos(n, byref x, byref y)`. The values are
  copied in, and back to the caller's variables (or list places) when the procedure ends.
  Procedures only: a function has its `return`.
- Functions can be passed to `on raster … call` and used from any script in
  the project.
- Locals live in fixed memory per function (fast on a 6510), so a function
  can't call itself (the compiler says so). A `recursive` mark is an idea for later.

## 6. Projects and scripts

Like Game Maker scripts: a program is a **project** made of several
**scripts**. Built in stage 5 (`src/core/ubasic/project.ts`, the editor's
script list).

- **A project is one text file** (`.ubp`), not a folder: one thing to keep,
  send or attach, nothing to get out of step. Each script is a section:

  ```
  ' EMUL8R BASIC project: open it in C64EMUL8R (EMUL8R BASIC, Open)
  @project Catch the stars
  @start main
  @script main
  ...the script's lines...
  @script player
  ...
  ```

  A script line starting with `@` is stored as `@@`. Included files (sprites)
  are found next to the `.ubp`. Single `.ub` files still open on their own for
  quick experiments; New > Add a script turns one into a project (saved as a
  new `.ubp`; the `.ub` stays as it was).
- **The start script runs** (★ in the list). Other scripts hold procedures,
  functions, `const`, `dim`, `sprite define` and `include sprites`; any other
  command outside a procedure there is an error that says so (it would never
  run). Everything is compiled together: any script can use what another
  makes, and constants can be used before the line that makes them.
- Compiling joins the scripts (start script first) with a break between them
  that nothing can run across: a block left open is reported at the end of its
  own script. Every mistake, warning and machine code line knows its script
  and that script's own line number.
- **Script list** beside the code: click to edit, double-click to rename,
  `⋯` for rename, duplicate, make it the start script, move up/down, delete;
  `+` adds one. Scripts with a mistake are marked.
- **Ctrl+P** jumps to a script, procedure, function or label by name.
- **Undo history per script** (each has its own text box); the whole project
  is kept between sessions; **recent files** on the Open menu.
- Example: `examples/emul8r-basic/21-project-catch.ubp` (the catch game
  as five scripts, Examples menu).
- **Folders** (built): a script's ⋯ menu moves it to a folder (`@folder name` lines in the .ubp,
  before the scripts in it); folder headings fold up. **Drag a script** to reorder it, or onto
  another folder's script or heading to move it there. **Run on Ultimate** (Ctrl+Shift+Enter) compiles
  and starts the program on a real Ultimate (its address from Settings > Ultimate).
- Later: templates (text adventure, shooter).

### Project folders (0.4.48)

A project can also be a **folder of ordinary files**, for bigger programs and for assembler
(New > New project, or Open > Open a project folder):

```
mygame/
  emul8r-project.json   name, main file, assembler options, the C64 it wants, to-do list
  main.ub / main.asm    the main file: it runs (★ in the list)
  player.ub
  music.asm
  gfx/ship.spd
  build/                what an assembler makes
```

- **New project** starts from a template (EMUL8R BASIC or KickAssembler) in an empty folder. **Open a
  project folder** on a folder of sources asks which file is the main one, and adds only the `.json`.
  A project in one file (`.ubp`, or a `.ub`) still works as before; Save > Convert to a project folder
  copies it into a folder and leaves the original alone.
- **The list** has every file and folder. Right-click (or ⋯) makes, renames, moves and deletes them (to the
  Recycle Bin), makes one the main file, includes one in the program, runs a .prg or .d64, or shows it in
  Explorer. Include lines follow a file that's renamed.
- **Tabs** for scripts, assembler and text files. Run, Save and closing a tab save; what isn't saved yet is
  kept if the app closes. Files changed by another program are read again, and if both changed it asks.
- With an `.ub` main file, every `.ub` in the folder is part of the program, as the scripts of a `.ubp`
  are. `include` lines name files from the project's folder.
- **Project settings** (click `emul8r-project.json`): PAL or NTSC, SIDs, REU and speed, used while the
  project's program runs. The user's own settings don't change.
- The last project opens again with its tabs; Open lists recent projects with where they are.

**KickAssembler.** With an `.asm` main file, F5 builds it with the real KickAssembler and runs it. It isn't
part of C64EMUL8R: the first time, a window asks for its `KickAss.jar` (from theweb.dk/KickAssembler) and
needs Java. Those are the user's settings, not the project's.

- Mistakes are listed; a click goes to the line, also in imported files.
- **Click beside a line number** for a breakpoint. When the C64 stops there (or at a `.break`, or with F9),
  the line is marked in the source, and F10 / F11 step along it. Labels show in the debugger. In a macro or
  a loop the breakpoint is at every copy. Breakpoints move with their lines.
- A program that isn't at `$0801` starts at a label called `start`, `main`, `init`, `entry` or `begin`, else
  where it loads.
- Extra options are a short list on purpose (`-define`, `-libdir`, `:name=value`, `-showmem`, `-bytedump`,
  `-symbolfile`, `-warningsoff`): KickAssembler has others that run programs or write files anywhere, and a
  project can come from anyone.
- Core code: `src/core/devproject.ts`, `devtemplates.ts`; test: `tools/devprojecttest.ts` (with
  `KICKASS=<KickAss.jar>` it builds the templates with the real assembler). Window code: `ubFolder.ts`.
  Next: ACME, 64tass, DASM, ca65.

## 7. Editor

### Autocomplete (as in VS Code)
- A list opens while typing: each entry shows its full form and a one-line
  description, e.g. `sprite x(n) = value` — "Sets sprite n's X position, 0–511".
- **Knows where you are:** after `sprite` only sprite properties; after
  `border` the `C_` colours with swatches; after `joy fire(` 1 or 2; your own
  variables, functions, procedures and labels from every script.
- Ignores capitals and matches mid-word (`edg` → `sprite edge(n)`,
  `lb` → `C_LIGHT_BLUE`).
- **Tab / Enter** accept, **Esc** closes, **↑/↓** move, **Ctrl+Space** opens,
  **Ctrl+Shift+Space** shows the parameter hint again.
- **Templates**: `for`, `if`, `function`, `procedure`, `sprite define`,
  `move sprite … speed` fill in with Tab stops.
- **Parameter hints** while typing inside brackets.
- **Hover** shows description, range, hardware register and a tiny example.

### Also
Syntax colouring; errors underlined as you type in plain English; outline of
functions and labels; Ctrl+click goes to a definition; source-level stepping
in the debugger with variables by name in the Watch tab.

## 8. Built-in reference

- On the EMUL8R BASIC menu: **Command reference**, a searchable document of
  every command — an expanded form of what autocomplete shows.
- Each entry: syntax, description, parameters with ranges, the hardware
  register it touches, an example with a **Try it** button (runs it in the
  emulator), and related commands.
- Search box (as you type, matches names and descriptions), category list
  matching section 4, A–Z index.
- **F1** in the editor opens the entry for the word under the cursor.
- Also: a Getting started guide and the example programs (move a sprite with
  the joystick, colour bars, bouncing balls, play a tune, a tiny game).
- **One catalogue drives everything**: a single data file of commands
  (syntax, description, ranges, register, example) feeds autocomplete, hover,
  parameter hints, the reference and an exported web/PDF manual, so they never
  disagree.

## 9. Learning aids (built)

- **Machine code view** (editor button "Machine code"): the 6502 code made from
  the line the cursor is on, as soon as the line compiles: address, bytes,
  instruction, and a plain note ("; prints a number", "; border colour").
  Loop counting and jumping back are shown on the closing line (`next`, `end while`).
- **Go back** (beside Run): the last 10 versions of each program that compiled when it was run, sent
  or built, with their time. Going back keeps what was there as NOT COMPILED (the last 5 of those).
  The program's own file isn't changed; in a project folder, running saves as always. The lists are in
  `history/` in the app's data folder (`src/renderer/ui/ubHistory.ts`).
- **Compile report** (Save menu; `npm run ub -- game.ub --report`): sizes, addresses of the
  procedures and variables, what is never used, and the settings, as text to copy or save
  (`src/core/ubasic/report.ts`).
- **Memory bar**: the whole 64 KB, with the C64's own areas, the screen, ROMs,
  I/O, your code and your variables, plus bytes used and free.
- **Examples**: 01 Hello … 12 Code at, and a dice game, each fully commented,
  covering every command built so far (Examples menu; files in
  `examples/emul8r-basic`). New commands get an example as they are added.

## 9b. Extras

- Claude link (built): MCP tools `ub_reference` (the command catalogue), `ub_get_program`,
  `ub_compile` (any source, nothing runs), `ub_write_program` (refused over unsaved work unless
  forced, undoable with `c64_undo`) and `ub_run`. Commands in `src/renderer/mcp.ts`, tool list in
  `tools/c64-mcp/bridge.mjs`.
- Picture editors (built): with the cursor in a `sprite define` block the editor's **Draw frame n**
  button opens a pixel editor (hires or multicolour, the same bytes either way) and writes the rows
  back; on an `include charset` line **Edit character set** opens the set (256 characters, sheet
  plus a big 8 x 8 editor, copy/paste, flips, shifts, start again from the C64's own letters) and
  saves it back to its file (raw 2048 bytes, or 2050 with the load address it had). New, New
  character set… makes one and adds the `include charset` line. `src/renderer/ui/ubPixels.ts`.

## 10. Free

Free with everything included. Support without limits: pay what you want on
itch, a supporter link in About and the examples, optional paid extras around
it (tutorial pack building a full game, asset packs, printed/PDF manual).
Choose **Save → Export for C64 Dev Machine…** to export a program or a multi-script project.
In C64 Dev Machine, press **Ctrl+L** and select the saved JSON file. Keep the original `.ub` or `.ubp`
for further BASIC edits. The JSON contains editable 6502 assembly blocks for the main program,
procedures, functions, runtime and data. Character sets appear as CHAR_SET assets.

The Dev Machine BASIC line enters at $080E. For relocated code, START transfers control to its
ORG block and switches out BASIC ROM when necessary. SYSTEM INIT stays empty. VARIABLES
holds fixed addresses, so check for overlaps if you extend the assembly.

After running `node build.mjs --tests`, run `node dist/tests/ub-devmachine.js input.ubp out.json`
to export from the command line. Add `--build <path-to-C64DevMachine.exe>` to compare the
assembled program and fixed data with the compiler output. This uses the Dev Machine headless
build and may update its recent files.

## 11. Open questions

1. Compile (recommended) or interpret.
2. Final name: settled, EMUL8R BASIC (the itch page says the emulator isn't affiliated with the C64
   Ultimate makers).

## 12. First version

Language: structure, functions/procedures, variables, loops (incl.
`repeat n`), random helpers, screen and text, sprites with movement,
joystick and keys, simple sound. Editor: projects and scripts, autocomplete,
hover, errors, command reference with search. Then graphics modes, raster
interrupts, disk, Ultimate commands, source-level debugging.

## 13. Progress

- Stage 1, compiler: done (`src/core/ubasic`, tests in `tools/ubasic-test.ts`,
  `npm run ub -- file.ub` builds a .prg from the command line).
- Stage 2, editor: done (Ctrl+E), plus the learning aids in section 9.
- Stage 3, sprites, input and sound: done.
  - Sprites: `sprite on/off(n)`, `x/y/colour/shape/multicolour/wide/tall/behind/edge(n)`,
    `colour1/2`, `sprite define N` (`.`/`#` rows, or `.123` multicolour rows),
    `include sprites "file" at N` (SpritePad .spd, raw 64-byte frames, .prg),
    `move sprite n to x, y [speed s]`, `sprite speed x/y(n)` (fractions like 0.5 allowed for
    speeds), `E_STOP/E_WRAP/E_BOUNCE/E_HIDE`, `wait sprite`, `stop sprite`, `sprite moving(n)`,
    `animate sprite n frames a to b [speed s]` / `off`, `sprite hit(n)`, `sprite hits(a, b)`,
    `background hit(n)`, `sprite at edge(n)`. Positions are screen pixels (0,0 = top-left of
    the text area). A raster interrupt at line 251 does the per-frame work.
  - Frame numbers are the program's own; pictures go at $0840 before the code when they fit
    below $1000 (31 frames), else after the code (skipping $1000-$1FFF, below $4000), or after
    the loader with `code at $4000+`.
  - Input: `joy up/down/left/right/fire(p)`, `wait fire(p)`, `key`, `keydown(K_...)`.
  - Sound: `volume`, `voice wave/envelope/pulse/note/frequency(v)`, `voice on/off(v)`,
    `play "C4 E4:20 R G4"` (voice 1, in the background), `wait music`, `stop music`,
    `sound beep/zap/explosion/pickup/jump/hit` (voice 3), `filter cutoff/resonance/type`,
    `filter voice(v) on/off`.
  - Examples 13-20, including a complete game (catch the stars).
- Second SID support includes `sid2 at`, voices 4–6 and per-chip filter routing (example 34).
- `screen at` / `shift screen` (example 35), `line` in machine code, project folders, drag to
  reorder and Send to C64 Ultimate: done (December 2026).
- Stage 4, suggestions and reference: done. One catalogue (`src/core/ubasic/catalogue.ts`,
  about 200 entries, every example compiles in the tests) feeds all of it:
  - Suggestions while typing (`src/renderer/ui/ubAssist.ts`), with the syntax and description
    beside them; Tab or Enter puts it in, Esc closes, Ctrl+Space asks. They follow the words
    before the cursor: after `sprite ` the sprite commands, after `border =` the `C_` colours
    (with swatches), `wave(v) =` gives `W_`, `edge(n) =` `E_`, `keydown(` `K_`, `sound ` the
    effects. Your own variables, functions and labels are offered too.
  - Templates with Tab stops: `move sprite ${1:0} to ...` selects each value in turn.
  - Hint line under the code: the syntax of the command on the cursor's line, with the value
    being typed in bold inside brackets.
  - Hover help after half a second; F1 opens the word's page in the reference.
  - Reference window (`ubReference.ts`, Reference button): search, categories, range, chip
    register, example, "Try it" (runs just the example) and "Put in my program", see also.
- Stage 5, projects and scripts: done (section 6).
- Stage 6 is in parts: 6a screen and graphics, 6b text variables, 6c includes (charset, picture,
  map, data, SID), 6d raster interrupts, mouse, paddles, 6e disk, Ultimate features, debugging,
  6f samples and Ultimate commands (all done).
- Stage 6a, screen and graphics: done.
  - Text screen: `char(x, y)`, `charcolour(x, y)` (set and read), `fill x, y, w, h, char, colour`,
    `reverse on/off`, `screen on/off`, `charset upper/lower`.
  - Graphics: `mode M_TEXT / M_MULTICOLOUR_TEXT / M_EXTENDED / M_BITMAP / M_MULTICOLOUR_BITMAP`,
    `pen`, `plot`, `unplot`, `point(x, y)`, `line … to …`, `box … to …`, `filled box`,
    `circle x, y, r`, `bitmap clear`. The bitmap is at $2000-$3FFF with its colours in the
    screen at $0400 (and colour RAM for multicolour). Hires: the pen colours the pixel's 8x8
    cell. Multicolour: a pen the cell already has keeps its bit pair, otherwise a free one
    (still the background colour), otherwise the colour RAM one is replaced.
    Plot and the screen cells are machine code (`gfx-rt.ts`); line, box, filled box, circle and
    fill are a small library written in EMUL8R BASIC (`lib.ts`), compiled in only when used
    (`ub_` names, kept out of the line map). Speed: plot about 300 cycles; `line` is
    machine code now (rt_line, Bresenham with 16-bit values calling plot): about 440 cycles a
    pixel, against 670 for the BASIC library version (box uses it too). A hires fast path that steps
    the bitmap address instead of working it out for each pixel could roughly halve that again.
  - Layout: a program that would reach $2000 is built again with its code at $4000 (the
    loader moves it), and its sprite pictures go between the loader and the moved code
    (up to 30); `code at` inside $2000-$3FFF with a bitmap is refused. The memory bar shows
    the bitmap. At the end of a program that changed the screen, the text screen comes back.
  - Raster and scrolling: `wait raster n`, `raster`, `scroll x n`, `scroll y n`, `columns 38/40`,
    `rows 24/25`. Time and memory: `timer` (60 a second), `reset timer`, `copy a to b length n`,
    `fill memory at a length n with v`, `sys addr`.
  - The new command words stay usable as variable names (a command only when not followed by
    `=` or `(`); `raster`, `timer`, `char`, `charcolour` and `point` are reserved.
  - Examples 22 (text screen), 23 (bitmap), 24 (raster bars and smooth scrolling).
- Stage 6b, text: done.
  - Names ending in `$` hold text, up to 80 characters: variables, lists (`dim words$(10)`),
    procedure and function parameters (`procedure greet(name$)`), and functions that give
    text (`function shout$(t$)`). `+` joins (cut at 80), `= <> < >` compare (alphabetical).
  - `len`, `left$`, `right$`, `mid$(t$, start[, n])`, `instr(t$, find$)`, `str$`, `val`, `chr$`,
    `asc`; `choose(...)` with texts gives text; `input "question"; v` (text or number, adds
    "? ").
  - Each text is a fixed 81-byte buffer (length + characters): nothing is allocated while
    running, so there's no garbage collection and no pauses. Each routine has its own text
    work buffers, so a function used inside a text sum can't overwrite its caller's.
    Machine code in `text-rt.ts`.
  - Mixing text and numbers is an error that says what to use (`str$`, `val`).
  - Example 25: guess the word.
- Stage 6c, included files: done.
  - `include data "f" as name` (read with `name(i)`), `include map "f" as name width w`
    (`name(x, y)`), `include charset "f" [as name]` (2048 bytes, or 2050 with a load address;
    on from the start; `charset name` / `charset upper` / `charset lower`), `include picture
    "f" as name` + `show picture name` (Koala 10003 bytes multicolour, Art Studio 9009 hires),
    `include music "f.sid" as name` + `play music name [song n]` + `stop music` (PSID with a
    play address; RSID refused). `address of name` and `size of name` (also for lists).
  - Data, maps and pictures sit with the program. Character sets and tunes have fixed places:
    a character set on a free 2 KB boundary in $2000-$3FFF (not with a bitmap), a tune at its
    own load address ($0900-$9FFF or $C000-$CFFF). They go into the .prg at those addresses
    (zero bytes between); when the code would sit on one, it's built again in the first free
    gap (SYS, or a JMP at $080D when the address has 5 digits). No loader copying.
  - The tune's play routine runs in the frame interrupt; the interrupt saves the zero page the
    program works in ($FB-$FE, $22-$27, $57-$58) around it.
  - The memory bar shows the fixed files. Example 26 (a maze from a map file, with maze.bin and
    colours.bin made for it).
- Stage 6d, raster interrupts, mouse and paddles: done.
  - `on raster line call proc` (lines 0-250, up to 8 procedures, no parameters) and `stop raster
    [proc]`. A sorted table of lines (rt_rll/rt_rpl/rt_rph) with the frame work as its own entry
    at line 251, so sprites, sound, tunes and the KERNAL's keys and clock still run once a frame.
    `on raster` again moves a procedure, also from inside itself (moving bars). Each interrupt
    sets up the next line first; a procedure that ran past the next entry's line runs that one
    straight away instead of losing a frame.
  - Around a raster procedure the interrupt saves the program's zero page work space and the
    argument slots (rt_av). Compiled `SEI ... CLI` pairs became `PHP SEI ... PLP`, so nothing
    turns interrupts back on inside one.
  - Checked when compiling: a raster procedure (and what it calls) can't print, wait, use text,
    draw, make sounds, glide or animate sprites, loop forever or end, use `fill` (a library
    procedure whose work space the interrupt doesn't see), `mode` (it clears the screen) or
    `goto`; and nothing it calls may also be called by the rest of the program (fixed places
    for parameters and locals).
  - Review fixes (after 6f): a procedure that moves itself is left out when the next entry is
    chosen from inside it, so it runs once a frame wherever it goes (moving down used to stop
    the frame work or run it many times a frame); `on raster` from the main program keeps an
    interrupt that came due while the table was being changed (it used to be dropped); a
    worked-out line past 255 is 250, not its low byte; `mouse … button` and `paddle fire` have
    their own temporaries (the frame interrupt shared one).
  - Lines above 250 are refused: the frame work starts at 251 and would make later lines miss.
    $D011 writes keep bit 7 (the raster compare's top bit) at 0, so lines are 0-255.
  - Mouse: the frame interrupt reads the SID's POTX/POTY with the 1351's movement rule (the
    change in bits 1-6), adds it up and keeps the pointer on the screen. `mouse port 2` switches
    CIA 1 $DC00 bits 6/7; a change waits ~1100 cycles for the SID to measure again.
  - Paddles: read when asked (choose the port, wait if it changed, read, put $DC00 back). The
    wait (~1100 cycles) runs with interrupts on, so raster procedures stay on their lines; the
    jiffy clock ($A2) tells whether the KERNAL's key scan (which picks port 1 every frame) came
    during the wait, and then it waits again. A port that stayed chosen since the last read,
    with no key scan since, is read at once. A port-2 mouse still waits inside the frame
    interrupt every frame.
  - The emulator got paddles: Settings > Input > "Paddles (PC mouse)" in port 1 or 2; the PC
    mouse turns them (across: first paddle, up and down: second), buttons are their fire buttons.
  - Machine code in `input-rt.ts`. Examples 27 (moving colour bars with `on raster`) and 28
    (paint with the mouse).
- Stage 6e, disk, Ultimate 64 and debugging: done.
  - Disk through the KERNAL (any drive): LOAD/SAVE, and OPEN/CHKIN/CHRIN for the directory, the
    command channel (`disk error`, `disk message$`, scratch before save) and `file exists`.
    Before reading from a drive the runtime asks it to LISTEN: reading from a missing one would
    wait for ever in the KERNAL's talk turnaround.
  - The emulator's fast virtual drive now also handles OPEN/CHKIN/CHRIN/CLRCHN/CLOSE (reading
    files, "$", the command channel, S: scratch) and LISTEN/SECOND/UNLSN for drive 8, and with
    the 1541 switched off the serial bus no longer acts as if a drive answered (DEVICE NOT
    PRESENT instead of a hang).
  - Ultimate: `speed` writes $D031 bits 0-3 (the nearest speed down), `badlines` bit 7 (both
    read-modify-write); REU DMA through $DF01-$DF0A; `reu size` finds where REU addresses wrap
    (bytes put back); `is ultimate` = command interface ID $C9 at $DF1D, or $D031 reading back.
  - Debugging: the compile result lists breakpoints (addresses + lines), watches (names +
    addresses) and debug print items (Y = which value, A/X = number or text buffer). The editor
    sets them in the debugger when it runs the program: breakpoints stop and show the line, a
    log point (new: breakpoints with `log`, which don't stop) feeds the Debug print box, and the
    program's names go into the debugger's labels.
  - Machine code in `disk-rt.ts`. Examples 29 (high scores on disk), 30 (Ultimate 64 speed and
    REU), 31 (debugging).
- Stage 6f, samples and Ultimate commands: done.
  - `include sample`: WAV (8/16/24/32-bit PCM or float, mono or stereo, mixed) or raw signed
    8-bit, made signed 8-bit mono; `rate r` resamples (linear). Up to 40000 bytes each, 64 KB
    in all. The bytes sit with the program and the startup code copies them into REU bank 0
    (one after another), where the sample player reads them ($01000000 + offset).
  - `play sample`: channel registers at $DF20 + (c - 1) * 32: stop (control 0, so the gate edge
    restarts it), volume, pan, start, length, divider (6.25 MHz / rate - 1; a rate in a variable
    is divided at run time), loop points A = 0 and B = the length, then control = gate (+ repeat).
    No channel = the next one round (1-7). Before touching the registers the runtime checks the
    player is there (odd registers read $10): an REU's registers mirror through $DF20-$DFFF, and
    writing them would start transfers. No "is it still playing": the player only tells through
    its interrupt, which a running program can't take.
  - Commands: the runtime gathers the bytes (up to 255) and sends them by the register handshake
    (idle, bytes to $DF1D, push, wait while busy, read data and status, accept; "more data" goes
    round again). The reply keeps 255 bytes; `ultimate error` is the status's number, 255 with no
    command interface, 254 when it didn't answer. Letters a-z in replies are shown as capitals.
  - The emulator's command interface also answers the DOS targets' GET_TIME ($26, the PC's
    clock) and ECHO ($F0). Reading or writing $DF20-$DFFF marks the program as wanting Ultimate
    Audio: the status bar says NEEDS ULTIMATE and Ultimate 64 mode switches it on too.
  - Machine code in `ultimate-rt.ts`. Examples 32 (samples: boom.wav, laser.wav, hum.wav, made
    for it) and 33 (the clock, the palette, any command).
- Fixes after a review of 6d-6f (0.4.38):
  - The fast virtual drive is now a small DOS on the serial bus (`src/core/vdrive.ts`): the
    KERNAL's TALK/LISTEN/SECOND/TKSA/CIOUT/ACPTR/UNTLK/UNLSN for drive 8 are answered there, so
    the KERNAL's own OPEN, CHKIN/CHKOUT, GET#, INPUT#, PRINT#, CLOSE, file tables, CLR and RUN
    work as with a real drive. Files can be read, written (",S,W", ",P,W", "@0:" replaces,
    ",A" adds to the end) and read as "$"; channel 15 takes S (scratch), R (rename), I, V, UI/UJ
    and hands out each message once; anything else answers 31,SYNTAX ERROR (and says in the
    log that the true 1541 is needed). Its channels are in snapshots. The old traps at OPEN,
    CHKIN, CHRIN, CLRCHN and CLOSE (6e) gave GET# garbage, a stale command-channel message,
    no PRINT#, and files that outlived CLR.
  - Log points run once per visit (an interrupt taken just as the program got there used to
    run them again on the way back) and also while stepping; F9 doesn't remove one. A program
    starting (not from the editor) takes the editor's breakpoints and debug print out of the
    debugger. Debug print keeps each line's values apart (one in a raster procedure can come
    in between).
  - `speed` also sets $D030 bit 0 (the Ultimate's "Turbo Enable Bit" mode); a negative speed
    worked out while running is 1 MHz.
  - Ultimate commands: waits are timed in frames (about 10 seconds at any speed), a command
    the interface refuses gives 253 COMMAND REFUSED, one over 255 bytes 252 COMMAND TOO LONG;
    `ultimate time$` inside `ultimate command` is a compile error (it sent a command of its
    own); `palette` is only the command when `reset` or `colour` follows (a procedure can be
    called palette). Samples: other sound files (MP3, AIFF, Ogg, FLAC) are refused, raw bytes
    need a raw name (.raw, .pcm, .sam, .s8, .bin), `stop sample n` with n worked out as 0 stops
    nothing, `reu store`/`swap` to bank 0 warns when there are samples. The emulator marks a
    program as wanting Ultimate Audio only for the version check or a channel started from REU
    memory (any $DF20+ access used to), and Ultimate 64 mode off turns Ultimate Audio off.

## 14. Where the code goes (`code at`)

Without it, the code starts at $080D, right after `10 SYS2061`. With
`code at $xxxx` as the first line, the code is built for that address and a
loader at $080D copies it there and calls it.

| Area | |
|---|---|
| below $0900 | refused: zero page, stack, KERNAL work area, screen, the loader |
| $0900-$9FFF | fine: free BASIC memory |
| $A000-$BFFF | allowed with a warning: under the BASIC ROM, switched off while running and back on at the end |
| $C000-$CFFF | fine: 4 KB that BASIC never uses |
| $D000-$DFFF | refused: VIC-II, SID, CIA chips |
| $E000-$FFFF | refused: under the KERNAL ROM, which programs need |

A program whose code or variables run past $9FFF switches BASIC off by itself
(with the same warning); past $CFFF it is too big.
- Vetting, December 2026 (0.4.42): every command promised in section 4 was tried against the
  compiler, about 3000 random sums were compared with the right answers, and the gaps were filled.
  - New: `data/read/restore/data left`, `shuffle`, `swap`, `increase/decrease`, `sqr`, `sin`, `cos`,
    `distance`, `limit`, `digits$`, `repeat$`, `pokew`, `byref`, `asm … end asm`, `stop`,
    `wait 0.5 seconds`, `print centre`, `case 5 to 9`, `select` with text, several lists in one
    `dim`, `filled circle`, `draw text`, `joy x/y`. Examples 36-42 (40 is a complete shooter).
  - The new words give way to a program's own names: a program with its own `distance` function,
    `swap` procedure or `data` variable compiles as before (`LATER_FUNCS`, `LATER_WORDS`).
  - Fixed: a text function used inside its own values (`join$("A", join$("B", "C"))`) lost the
    first one; `for i = 1 to 32767` never ended; `random(rnd(9), 9)` could leave its range; the
    bitmap's colours went to $0400 with `screen at`; a `return` with no `gosub` left the frame
    interrupt running after the program; fixed shifts of 16 or more; capitals showed as small
    letters with `charset lower`.
  - Faster: `fill` about 5 times, `filled box` about 5 times (whole bitmap bytes at once, `rt_hspan`),
    `copy` and `fill memory` a page at a time.
  - Editor: with suggestions open, Enter after a whole word (a variable of yours, a full command)
    starts a new line instead of putting a suggestion in.
  - `node dist/tests/ubasic.js` runs its parts side by side (`--part "name"` runs one).
- 0.4.43:
  - **Run on Ultimate** has its own button and Ctrl+Shift+Enter (it was in the Save menu); Ctrl+Shift+U
    works while typing too, and sends the program in the editor.
  - Mistakes say more (`hints.ts`): "Did you mean print?" for a misspelt command, variable or function,
    and what to write instead of habits from other languages (`==`, `!=`, `+=`, `let`, `break`, `0xD020`,
    line numbers, `end for`, curly quotes, `border red`).
  - Editor: find and replace (Ctrl+F, Ctrl+H, F3) through all scripts, Ctrl+/ makes lines comments,
    `next`, `end if`, `else` and the like go back to their block's indent on Enter, Enter after a one-letter
    name no longer puts a suggestion in, and Esc closes boxes that open over the editor.
  - Comments in `asm` and `sprite define` blocks work in files with Windows line ends.
  - New for the Ultimate: `ultimate lights "Green"` (case and keyboard), `ultimate setting "group", "name", value`
    (any setting in its menu, until it is switched off), `ultimate model$`; example 43. They write a settings
    file to /Temp and load it (control target $50), checked on a C64 Ultimate with firmware 1.2.1.
  - **New > New palette** opens the palette editor; **Put in my program** writes it as `palette colour` lines.
  - **Ultimate > Set up your C64 Ultimate**: a guide through Wi-Fi, its services, finding it on the network,
    its firmware and the settings programs need, and a test program.
  - The emulator's Ultimate DOS write command skips two bytes of filler, as the real one does, and /Temp
    stays in memory.
