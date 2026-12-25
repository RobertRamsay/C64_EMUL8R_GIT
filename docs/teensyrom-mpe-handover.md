# TeensyROM+ / .mpe support: handover (written 2026-12-25, at 0.4.54)

Feasibility only: **nothing is built or decided.** Possible, but a big job, with one closed part and one
unknown (speed). Two sessions looked at it on 2026-12-25; this note holds both sets of findings.

## Who asked

**mm7777** (itch comments, 2026-12-24): an option to select TeensyROM+, which then opens the `.mpe` file, with
https://meanhamster.com/games/mpe-power-engine#c64. They were asked to remind us after Christmas; dev work
resumes on 2026-12-28. Nothing has been promised.

## What it is

- **TeensyROM+**: a C64 / C128 cartridge with a Teensy 4.1 on it (600 MHz ARM Cortex-M7) that can take the bus.
- **MPE** (Mean Hamster Power Engine): an extension for it. The game or console player runs on the ARM; the C64
  does the display, SID and controls.
- **An `.mpe` file** (MGC1 container): a CRT-like C64 client (EasyFlash type 32, `MGC1` descriptor at `$4070`),
  a directory with files stored plain or as LZ4 blocks, and `engine.mvm` (`MVM1`: 64-byte header, then compiled
  ARMv7E-M hard-float code). It must be told from an ordinary `.crt` by its descriptor.

So this is not one more mapper in `cartridge.ts`: it needs an ARM CPU, plus the services the cartridge's host lends
the engine. Those services can be written in TypeScript; emulating the whole Teensy board is not needed.

## What the public packages need (read from their headers)

| Package | Engine code | Services | Closed code needed? |
|---|---|---|---|
| MPE-DEMO.MPE | 2 KB | FILES, PACKETS, WRITE | no |
| HAMSTEROS.MPE | 128 KB | base, SD_ROOT, DESKTOP, C64_TRANSFER, CODE128 | no, but many desktop calls |
| NESVM.MPE | 95 KB | FILES, CLOCK, PACKETS, GUEST_RAM, VIDEO, INDEXED_VIDEO | **yes** |
| DOOMVM.MPE | 96 KB | FILES, CLOCK, GUEST_RAM, INDEXED_VIDEO, RAM2_RO | **yes** |

INDEXED_VIDEO is the picture converter (Prism+) inside `MPE.TRH`. Its source is private and its licence forbids
modified versions. The interface is public, so our own converter is conceivable, but the packet format its C64
client expects has not been found documented. Packages of the players' own games: not checked.

## Where the specs are

- `github.com/SensoriumEmbedded/TeensyROM` (MIT): `vm/abi/README.md` (the contract: memory map, callbacks, packets,
  client registers), `vm/hello/` (a small example engine), `vm/tests/native_host.h` (a complete base host to compare with).
- `github.com/ziggystar12/MHS-GAME-SUPPORT`: `interfaces/teensy/` (`VMABI.h`, `VMGameCart.h` the container reader,
  `VMC64Transfer.h`; MIT), `integration/teensy/VMC64TransferHost.h`, `docs/MPE.md`, `docs/CONTROLS-AND-TRANSFERS.md`.
- **The two hosts are not the same.** At `$DFF0` TeensyROM's takes a grant write, MPE's shows the signature `M3TP`;
  MPE has command 5 (border grant) at `$DFF4`; service bits and `VmHost` past the base differ. For `.mpe`, follow MHS.
- Samples already here: `D:\tmp\mpe`, header dump `D:\tmp\mpehdr.py`.

## Suggested order

1. **Ask Mean Hamster** (contact form on their site, or issues on MHS-GAME-SUPPORT): are they happy with an emulator
   running `.mpe`, and would they share or describe the INDEXED_VIDEO part? The user sends it, not Claude.
2. **Prototype, headless:** container reader with its CRC checks, a Thumb-2 + FPU interpreter in `src/core/`, the base
   services, the packet mailbox at `$DF00-$DFFF` (opened by EasyFlash bank 58). Target: MPE-DEMO.MPE on screen.
3. **Measure the ARM speed** beside the C64 before anything else. Not measured yet, and the main risk: an interpreter
   may be far short of 600 MHz, and a WebAssembly recompiler would be a project of its own.
4. **Decide.** Only then the DMA transfers, HamsterOS or NES / Doom, and the menu entry.

Where it touches the core: `cartridge.ts` (type 32, `readIO2` / `writeIO2`, `usesIO2`), `c64.ts` (`$DFxx` goes to the
cartridge before the REU; DMA writes), `loaders.ts` / `app.ts` (opening the file), snapshots (ARM and its RAM too).

## Rules

- Do not bundle `MPE.TRH`, `.mpe` files or game data: the user supplies them.
- Do not disassemble or copy the Prism+ code; work from the published interfaces only.
- Promise mm7777 nothing until step 3 has a number.
