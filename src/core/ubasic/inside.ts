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
