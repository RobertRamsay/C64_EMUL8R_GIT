// What a new project folder starts with.

import { CONFIG, newConfig, writeConfig } from './devproject';

export interface Template { id: string; group: string; label: string; about: string; main: string; files: Record<string, string> }

const EMPTY_ASM = `// KickAssembler: http://theweb.dk/KickAssembler

BasicUpstart2(start)

* = $1000 "Main"
start:
    rts
`;

const RASTER = `// Colour bars, drawn by a raster interrupt.  F5 builds and runs it.
// Click beside a line number for a breakpoint; F11 steps, F9 carries on.

.const LINE = 100               // where the bars start

BasicUpstart2(start)

* = $1000 "Main"
start:
    sei
    lda #$7f                    // no timer interrupts
    sta $dc0d
    lda $dc0d
    lda #1                      // raster interrupts instead
    sta $d01a
    lda #LINE
    sta $d012
    lda $d011
    and #$7f
    sta $d011
    lda #<irq
    sta $0314
    lda #>irq
    sta $0315
    cli
    rts                         // back to BASIC: the bars stay

irq:
    ldx #0
bar:
    lda $d012                   // wait for the next line
wait:
    cmp $d012
    beq wait
    lda colours,x
    sta $d020
    sta $d021
    inx
    cpx #coloursEnd - colours
    bne bar
    asl $d019                   // ready for the next one
    jmp $ea31

colours:
    .byte 6, 6, 14, 14, 3, 3, 1, 1, 3, 3, 14, 14, 6, 6
    .byte 14, 6                 // the last two: the border and the screen again
coloursEnd:
`;

const SPRITE_MAIN = `// A sprite moved with a joystick in port 2.  F5 builds and runs it.

#import "lib/screen.asm"

.const SPEED = 2

BasicUpstart2(start)

* = $1000 "Main"
start:
    clearScreen(BLACK)
    lda #sprite / 64
    sta $07f8                   // sprite 0 shows this picture
    lda #LIGHT_GREEN
    sta $d027
    lda #1
    sta $d015                   // sprite 0 on
    lda #172
    sta $d000
    lda #140
    sta $d001

loop:
    waitLine(251)
    jsr move
    jmp loop

move:
    lda $dc00                   // 0 = pushed
    lsr
    bcs !+
    dec $d001
    dec $d001
!:  lsr
    bcs !+
    inc $d001
    inc $d001
!:  lsr
    bcs !+
    pha
    lda $d000
    sec
    sbc #SPEED
    sta $d000
    pla
!:  lsr
    bcs !+
    lda $d000
    clc
    adc #SPEED
    sta $d000
!:  rts

* = $2000 "Sprite"
sprite:
    .fill 63, i < 6 || i > 56 ? $ff : (mod(i, 3) == 1 ? 0 : (mod(i, 3) == 0 ? $c0 : $03))
`;

const SPRITE_LIB = `// Bits every program needs.  Used with:  #import "lib/screen.asm"
#importonce

.macro clearScreen(colour) {
    lda #colour
    sta $d020
    sta $d021
    jsr $e544
}

// Wait for a line of the screen: once a frame
.macro waitLine(line) {
!:  lda $d012
    cmp #line
    beq !-
!:  lda $d012
    cmp #line
    bne !-
}
`;

const UB_MAIN = `' This script starts. Every .ub file in the project's folder works with it.
' Press F5 (or Ctrl+Enter) to run.

border C_BLACK
background C_BLACK
cls

forever
  for c = 1 to 15
    draw_title(c)
    wait 5 frames
  next
end forever
`;
const UB_MORE = `' Procedures and functions here can be used from every script.

procedure draw_title(colour)
  ink colour
  print at 14, 12, "HELLO C64!"
end procedure
`;

export const TEMPLATES: Template[] = [
  { id: 'ub', group: 'EMUL8R BASIC', label: 'Program with two scripts', about: 'A main script and one with a procedure it uses', main: 'main.ub', files: { 'main.ub': UB_MAIN, 'title.ub': UB_MORE } },
  { id: 'ub-empty', group: 'EMUL8R BASIC', label: 'Empty', about: 'One empty script', main: 'main.ub', files: { 'main.ub': '' } },
  { id: 'kick-raster', group: 'KickAssembler', label: 'Raster bars', about: 'A raster interrupt that draws colour bars', main: 'main.asm', files: { 'main.asm': RASTER } },
  { id: 'kick-sprite', group: 'KickAssembler', label: 'Sprite and joystick', about: 'A sprite to move about, with macros in a file of their own', main: 'main.asm', files: { 'main.asm': SPRITE_MAIN, 'lib/screen.asm': SPRITE_LIB } },
  { id: 'kick-empty', group: 'KickAssembler', label: 'Empty', about: 'Only the line that starts it from BASIC', main: 'main.asm', files: { 'main.asm': EMPTY_ASM } },
];

/** A new project's files, by path. */
export const templateFiles = (t: Template, name: string): Record<string, string> => ({ ...t.files, [CONFIG]: writeConfig(newConfig(name, t.main)) });
