// "How it works inside": what the compiled program does by itself, for people who mix in machine code
// or want exact timing. Shown in the reference window and in the PDF, after "Coming from C64 BASIC".

export const INSIDE_INTRO = 'You don\'t need any of this to write programs. It helps when you put machine code in one, or need exact timing.';

export const INSIDE_GROUPS: { title: string; points: string[] }[] = [
  {
    title: 'What runs by itself',
    points: [
      'Sprites that glide, bounce or animate, play "notes", sound effects, included tunes, the mouse and on raster procedures are looked after by one interrupt. A program that uses none of them has no interrupt of its own: the C64\'s normal one goes on.',
      'It is a raster interrupt (the VIC-II\'s, through the vector at $0314), not a CIA timer. The frame work starts at line 251, just below the picture, so sprites don\'t change while they are being drawn.',
      'Each frame it does, in this order: the mouse, sprites (collisions, movement, edges, animation), notes and sound effects, the included tune, then the C64\'s own work: the keyboard and the clock. Only the parts your program uses are in it.',
      'on raster adds more lines to the same interrupt. Each procedure runs at its own line, and the frame work still comes at line 251.',
      'wait frame doesn\'t use the interrupt: it watches the screen beam and goes on at line 251.',
    ],
  },
  {
    title: 'PAL and NTSC',
    points: [
      'Everything counted in frames follows the screen: 50 a second on PAL, 60 on NTSC. That is sprite speeds, wait frames, play "notes" and sound effects, so they run a fifth faster on NTSC. frame rate tells your program which it is.',
      'wait seconds and timer keep the same time on both, and so do included tunes made for PAL, as most are.',
    ],
  },
  {
    title: 'With asm',
    points: [
      'Interrupts still happen during your code, at any point, and take time from it. For exact timing put sei first and cli after.',
      'While interrupts are off, sprites stop moving, music holds its note, on raster procedures don\'t run, and the keyboard and timer stand still. They go on after cli. Keep it short: a frame is about 19656 cycles on PAL and 17095 on NTSC.',
      'A, X, Y and $FB-$FE are free to use. The interrupt puts back what it changes.',
      'Don\'t change $0314-$0315, $D01A or $DC0D in a program that uses sprites, sound, tunes or on raster: they belong to its interrupt.',
    ],
  },
  {
    title: 'The disk',
    points: [
      'load and save use the KERNAL\'s LOAD ($FFD5) and SAVE ($FFD8), and those jump through the vectors at $0330 and $0332. So JiffyDOS, fast loader cartridges and fast loaders in memory that use these vectors work as they do from BASIC.',
      'Your program doesn\'t switch interrupts off for the disk, but the KERNAL does for short moments while it talks to the drive, and a fast loader may for longer. Music can stutter and sprites can jerk, so load between scenes, with the tune stopped.',
    ],
  },
  {
    title: 'Values',
    points: [
      'A number variable takes two bytes, low byte first. A text takes its length and then its characters: 81 bytes, or 256 at text size 255.',
      'Procedures and functions get copies of what you give them. With byref, the value is copied back into your variable when the procedure ends.',
      'Random numbers start from a different place on each run. seed starts them from a place you choose, so the same numbers come again.',
    ],
  },
];

// "Limits": how much of everything there is. The tests check the ones that can be compiled.

export const LIMITS_INTRO = 'How big things can get. Most programs never come near these. The editor tells you when one does.';

export const LIMITS_GROUPS: { title: string; points: string[] }[] = [
  {
    title: 'Numbers, texts and lists',
    points: [
      'Numbers are whole, from -32768 to 32767. Going past the end wraps round. Only speeds and waits take fractions.',
      'A text holds up to 80 characters, or up to 255 with text size. A text in a data line holds up to 253, and input takes up to two screen lines.',
      'A list has one or two sizes, each up to 8000, so dim a(8000) has 8001 places. A number takes 2 bytes. A text takes 81, or its text size and one more, and one text list can take up to 24576 bytes.',
      'A structure (type) can have any number of fields, each a number or a text. A field can\'t be a list or another structure, and a whole structure can\'t be given to a procedure.',
      'sort takes about a second for 500 numbers. Texts and structures take longer, because whole ones are moved: 50 of them take about a second too.',
      'Names can be any length, and every letter counts. Capitals and small letters are the same.',
      'There is no limit on how many variables, constants, lists, procedures or labels you have, apart from memory.',
    ],
  },
  {
    title: 'The program',
    points: [
      'Code, texts, included data and variables all go between $0801 and $CFFF: 51199 bytes at most, less what is kept for a bitmap, character sets and tunes. Past $9FFF the BASIC ROM is switched off while the program runs.',
      'Loops, if and select can go inside each other as deep as you like. Procedures, functions and gosub can call one inside another about 100 deep.',
      'A procedure or function can\'t call itself, directly or through another one.',
    ],
  },
  {
    title: 'Pictures and sound',
    points: [
      '8 sprites (0-7) and 256 sprite pictures (frames 0-255) of 64 bytes each. The pictures must fit below $4000, or below $1000 together with a bitmap.',
      'The bitmap is 320 x 200 (160 wide in multicolour) and takes $2000-$3FFF. The text screen is 40 x 25.',
      'on raster can have up to 8 procedures, on lines 0 to 250.',
      '3 voices, or 6 with a second SID. A note in play lasts up to 255 frames.',
      'Samples (C64 Ultimate): up to 40000 bytes each and 64 KB together, on 7 channels.',
    ],
  },
];
