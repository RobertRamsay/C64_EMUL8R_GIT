# Handoff: Ultimate Audio sampler + 1351 mouse (2026-12-08)

From the Serfland session (D:\POLYTRICITY\Serfland, a C64 Ultimate game built in C64 Dev Machine).
Serfland now runs in C64EMUL8R from Dev Machine F5 (16 MB REU image, turbo, second SID at $D420 all work),
but two C64U features are missing. Please add them, then tell the user so the Serfland side can follow.

## 1. Ultimate Audio sampler ($DF20-$DFFF)

Not emulated today (nothing in src/ handles $DF20+). On the real C64U it is enabled in the menu under
C64 and Cartridge Settings, "Map Ultimate Audio $DF20-DFFF". It plays samples from REU memory by DMA,
mixed with the SID output; the CPU does nothing per sample.

What Serfland uses (src/sound.asm in the Serfland repo; check against the Ultimate firmware docs /
1541ultimate source before relying on it, this is the game's own notes):
- Voice v registers at $DF20 + v * $20, voices 0-3 used (4 overlapping effects).
- +0 control: bit 0 play (write 1 = start, mono 8-bit; write 0 = stop).
- +1 volume 0-63. +2 pan 0-15 (8 = centre).
- +4..+7 start address, big endian. REU memory is $01000000 + REU offset
  (Serfland writes $01, $3F, effect*$10, $00 for REU $3F0000 + effect * $1000).
- +9..+B length, big endian 24-bit (Serfland: $001000).
- +E/+F rate divider, big endian: sample rate = 6.25 MHz / value (Serfland: $030D = ~8 kHz).
- Samples are signed 8-bit.
- Check also: repeat/loop bits and registers, 16-bit mode, status/IRQ readback, what reads of the
  registers return, and whether the sampler can also read C64 RAM (not just REU).

Suggested scope:
- A setting (Settings -> Ultimate) "Ultimate Audio at $DF20", off by default like the real menu, plus a
  command-line flag. Turn it on and check it doesn't clash with the REU ($DF00-$DF0A) or UCI ($DF1C-$DF1F).
- Mix the voices into the audio worklet beside the SID(s), with volume and pan in stereo.
- Test: run the Serfland PRG (F5 in Dev Machine with D:\POLYTRICITY\Serfland\serfland.json, or
  build/latest.prg with -reu -reusize 16384 -reuimage build/serfland.reu). Effects play when serfs
  work (axe, saw, pick) and on menu clicks (effect 6 click, 7 accepted, 8 refused).
  Effect data is at REU $3F0000 in build/serfland.reu.

## 2. Mouse (1351)

README says "paddles and mouse" are not implemented, though sid.ts already has potX/potY ($D419/$D41A)
fixed at $FF. The C64U takes a USB mouse as a 1351. Please add:
- 1351 proportional mode: POTX/POTY carry X/Y position mod 64 in bits 1-6 (bit 0 noise, bit 7 unused);
  left button = joystick fire (bit 4), right button = joystick up (bit 0) on that port.
- Port 1 or 2 in the settings; the CIA1 $DC00 bits 6-7 select which port the SID reads its POTs from.
- Capture the host mouse in the C64 screen (pointer lock, click to grab, Esc or a hotkey to let go)
  so it doesn't clash with the debugger's beam-scrub crosshair.
- Optional: paddles on the same POT path.

## Afterwards (the Serfland side, not this repo)

Serfland's input is joystick-only (src/input.asm, port 2, the cursor moves on the hex map). Once the
emulator has a mouse, the Serfland session adds 1351 mouse control (cursor follows the mouse, left =
fire/place, right = menu) and tests it here and on the real C64U.

## Status (2026-12-08, C64EMUL8R 0.4.15, commit 69d192a) - both done

Ultimate Audio: Settings -> Ultimate -> "Map Ultimate Audio at $DF20-$DFFF" (off by default) or `-ultimateaudio`
on the command line. Checked against Gideon's Ultimate Audio Register API v0.2 + the firmware VHDL:
- Serfland's notes are right. 7 channels, channel c at $DF20 + c*$20. Rate = 6.25 MHz / (divider + 1).
- Extra: control bit 1 repeat (a-b loop, points at +$11-$13 / +$15-$17), bit 2 IRQ at end, bits 4-5 mode
  (00 8-bit, 01 16-bit little endian), bit 6 interleave. +$1F bit 0 clears the channel's IRQ ($FF all).
- Reads: even addresses = IRQ status (bit per channel), odd = version $10. A channel starts on a 0->1 gate
  edge (Serfland's write 0 then 1 is right); gate 0 without repeat stops it at once.
- Headless run of build/latest.prg + serfland.reu: effects 7/8 play from $3F7000/$3F8000 on voices 0-3.

1351 mouse: Settings -> Input -> tick "1351 mouse" under control port 1 or 2. Click the C64 screen (or Ctrl+M)
to capture the PC mouse; Esc or Ctrl+M releases. POTX $D419 / POTY $D41A = (counter & 63) << 1 (bit 0 = 0,
bit 7 = 0) while CIA1 $DC00 bit 6 (port 1) or bit 7 (port 2) selects that port, else $FF. Moving the mouse
right raises X, moving it away (up) raises Y. One count per C64 pixel of PC mouse motion. Left button = fire
(bit 4), right button = up (bit 0) on that port's joystick lines. Standard 1351 driver: read POTX/POTY each
frame, delta = (new - old) & $7F, sign-extend from bit 6, then shift right once.
