; The machine code half of example 44: a band of moving colours.
; It's an ordinary assembler file: labels, values, tables and comments as in
; ACME, KickAssembler or 64tass (macros and loops of the assembler aren't there yet).

band = $d800 + 9 * 40           ; colour memory, ten lines down

; draw_wave: A = how far along the wave is
draw_wave:
    sta phase
    ldx #0
-   txa                         ; - is a label with no name: "bne -" goes back to it
    clc
    adc phase
    lsr
    lsr
    and #tend - table - 1       ; the length of the table, worked out here
    tay
    lda table,y
    sta band,x
    inx
    cpx #6 * 40
    bne -
    inc drawn                   ; a variable of the BASIC program
    rts

phase: .byte 0
table: .byte 6, 6, 14, 14, 3, 3, 1, 1, 1, 1, 3, 3, 14, 14, 6, 6
tend:
