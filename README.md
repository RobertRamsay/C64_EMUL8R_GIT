# C64EMUL8R

An emulator for the C64, C128 (its 2 MHz mode, for C64 programs) and C64 Ultimate, with a built-in debugger in the style of C64 Debugger and the VICE monitor. It runs on Electron and TypeScript.

## Running

```bash
npm install
npm start
```

`npm run package` builds a standalone Windows app in `release/C64EMUL8R-win32-x64/C64EMUL8R.exe`. On start the packaged app writes its location to `%APPDATA%\c64emul8r\install-path.txt` so other tools can find it.

### macOS
`npm run package:mac` builds a signed, notarized app on a Mac and wraps it in a DMG: `release/C64EMUL8R-<version>-mac-universal.dmg`. It signs with the hardened runtime (entitlements in `build/entitlements.mac.plist`), notarizes and staples both the app and the DMG. It needs Xcode's command line tools, the *Developer ID Application* certificate in the keychain, and a notarytool profile, stored once:

```bash
xcrun notarytool store-credentials c64emul8r-notary --apple-id <apple-id> --team-id 6N9SMK537V
```

`C64EMUL8R_ARCH` picks `universal` (default), `arm64` or `x64`. `C64EMUL8R_SIGN=0` makes an unsigned build for local testing, and `C64EMUL8R_NOTARIZE=0` signs without notarizing. A `build/icon.icns` is used when present. The app records its location in `~/Library/Application Support/c64emul8r/install-path.txt`.

From Windows, `npm run package:mac:remote` (or `package:mac-tauri:remote`) does the same on the Mac over SSH: `tools/mac/package_mac_remote.sh` unpacks `git archive HEAD` into `~/C64EMUL8R-mac`, runs `npm install` there only when the lockfile changed, runs the build in a Terminal window of the logged-in Mac session through `tools/mac/mac_terminal_run.sh` (signing needs the unlocked login keychain, which plain SSH lacks) and copies the `.dmg` and `.zip` back into `release/`. `C64EMUL8R_*` settings pass through, e.g. `C64EMUL8R_NOTARY_PROFILE=polytricity-notary`.

### Tauri build (in progress)
`npm run tauri:build` builds the same app on Tauri instead of Electron: one `src-tauri/target/release/C64EMUL8R.exe` of about 5 MB that uses the system's WebView2. The emulator and UI are shared; `src-tauri/src/main.rs` ports the Electron main process, and `src/renderer/tauriHost.ts` provides the same `window.host` API on top of it. It keeps the command line, the single window, the ROM search, `settings.json`, `install-path.txt` and the `C64EMUL8R_CAPTURE` hook (which saves the C64 screen canvas in this build).

It needs Rust (`rustup`). Without the Visual Studio C++ tools, `tools/tauri.mjs` links with Rust's `rust-lld` against the installed MSVC and Windows SDK libraries, and `src-tauri/patches/vswhom` removes the one C++ build step. WebView2 ships with Windows 11 and current Windows 10; older systems need Microsoft's WebView2 Runtime. `npm run bundle:devmachine-tauri` puts the Tauri exe into the Dev Machine in place of the Electron bundle; `npm run bundle:devmachine` puts Electron back.

On a Mac, `npm run package:mac-tauri` builds the Tauri app as `release/C64EMUL8R-<version>-mac-<arch>-tauri.zip` and `.dmg`, uses WKWebView instead of WebView2 and is signed and notarized the same way as `package:mac` (same identity, notary profile and `C64EMUL8R_*` settings). Tauri builds the app unsigned, from `src-tauri/tauri.macos.conf.json`, and the script signs it with the hardened runtime. The app needs no entitlements, since WKWebView runs its JIT in Apple's own processes. It needs Rust (`curl https://sh.rustup.rs -sSf | sh`) and Xcode's command line tools; the script adds the `aarch64-apple-darwin` and `x86_64-apple-darwin` targets for the universal build. `npm run bundle:devmachine-mac-tauri` builds it and puts it into the Mac Dev Machine in place of the Electron zip.

### Command line
C64EMUL8R accepts VICE's x64sc options, so tools that drive VICE can use it unchanged:

```bash
C64EMUL8R.exe -reu -reusize 16384 -reuimage data.reu -sidextra 1 -sid2address 0xd420 -autostart game.d64
```

It runs as a single window. Launching it again hands the new file to the running emulator, which resets and autostarts it. That makes the edit → build → run loop quick.

### Debug start
Autostarting a PRG normally types `RUN` or `SYS` at the READY prompt, like VICE. That echoes into screen RAM at $0400 and leaves the cursor blinking there, so code or data loaded at the screen gets overwritten. Debug start loads the PRG and jumps straight to its code instead, with nothing typed and the cursor blink stopped:

```bash
C64EMUL8R.exe -debugstart game.prg     # jump to the BASIC SYS address, or the load address
C64EMUL8R.exe -entry $1000 game.prg    # jump to $1000 (also 0x1000 or 4096)
```

The command-line flags apply to that file (and rebooting it). *Open → Debug start PRGs* or *Settings → Machine → Debug start* turns it on for every PRG, with an optional fixed start address. An RTS from the program returns to BASIC's READY prompt, as after SYS.

### Binary monitor
`-binarymonitor` (optionally with `-binarymonitoraddress ip4://127.0.0.1:6502`, VICE's default) accepts VICE binary monitor clients, so IDE debuggers written for VICE can drive C64EMUL8R. *Settings → Machine → Binary monitor* turns it on at every start. As in VICE, any command stops the emulation until the Exit command. Supported: memory get/set (main CPU and drive 8), checkpoints (exec, load, store, temporary, count-only) with conditions, registers get/set, advance instructions, execute until return, keyboard feed, reset, autostart, ping, banks and registers available, display get, palette get and VICE info, plus the stopped, resumed, JAM and checkpoint-hit events. Snapshots, resources, joyport and userport commands reply "not supported". `python tools/binmon_client.py` checks a running instance end to end.

### C64 Dev Machine
C64EMUL8R ships inside C64 Dev Machine next to VICE. `npm run bundle:devmachine` packages it and copies it into the Dev Machine project as Included Files (`datafiles/c64emul8r`), so every Dev Machine build carries it. The bundled copy reads its ROMs from the Dev Machine's own VICE folder. Pass a different project path with `node tools/bundle-devmachine.mjs <path>`. The Dev Machine repo stores the bundle with Git LFS because `C64EMUL8R.exe` is over GitHub's 100 MB file limit. Run the command again after an emulator change.

In C64 Dev Machine, **OPTIONS → EMULATOR** switches between VICE (the default) and C64EMUL8R for F5 / Build & Run and the RUN FILE panel. The Dev Machine uses the bundled copy unless `[emulator] c64emul8r_path` in `c64devmachine.ini` overrides it. Without a bundled copy, it falls back to the recorded install path, then to a file picker.

The Mac Dev Machine bundles it too, as one zip of the signed app. On a Mac, `npm run bundle:devmachine-mac` runs `package:mac`, then copies `release/C64EMUL8R-<version>-mac-<arch>.zip` into the Mac Dev Machine project as `datafiles/c64emul8r/C64EMUL8R-mac.zip` and lists it in the `.yyp`. Pass a different project path with `node tools/bundle-devmachine-mac.mjs <path>` or `C64DM_MAC_DIR`. `npm run bundle:devmachine-mac-tauri` (or `bundle-devmachine-mac.mjs --tauri`) bundles the Tauri zip under the same name instead. The Electron zip is over 100 MB, so commit it with Git LFS installed (`brew install git-lfs`, then `git lfs install`). The first time C64EMUL8R is picked, the Dev Machine unpacks the zip into its own support folder. It unpacks again when a different zip ships. It passes its bundled VICE ROM folder with `-directory`. A zip keeps the app's framework symlinks and signature intact, which loose Included Files would not. Without a bundled zip, the Mac Dev Machine falls back to `C64EMUL8R.app` in `/Applications`, `~/Applications` or the recorded install path, then to a file picker.

Exported `_run.bat` launchers always use VICE.

`npm test` runs the headless smoke tests: boot, BASIC, PRG autostart, a mid-line sprite register change, the binary monitor protocol, fast-drive save/load/directory, and true-1541 load/save.

### Updates
When it starts, the app looks up the latest version number (`latest.json` in this repository) and says so if there is a newer one. Nothing about you is sent. Switch it off in *Settings → Machine*; *Help → Check for updates* looks right away.

The easiest way to stay up to date is the free [itch app](https://itch.io/app): install C64EMUL8R from there and it fetches new versions itself. It looks when it starts and every 30 minutes. On Windows, pick the zip rather than the setup version. Settings are kept either way.

### ROMs
The Commodore ROMs are copyrighted, so they are **not** included. Don't commit them. When the app starts it looks for `basic`, `kernal`, `chargen` and `dos1541` in these places:
- files picked one by one in *Settings → ROMs* (*Choose file…*)
- the folder chosen in *Settings → ROMs*: the VICE folder, or its `C64` or `DRIVES` folder
- folders passed with `-directory` (VICE's option; `;`-separated on Windows, `:` on macOS)
- the app data folder `roms/`
- any VICE installation: under Program Files on Windows; in `/Applications`, `~/Applications`, Desktop or Downloads on macOS, including inside `.app` bundles and the C64 Dev Machine app (VICE keeps them in `C64/` and `DRIVES/`)

Palettes (`.vpl`) found next to the VICE ROMs are added to the palette list.

## Features

**Emulation**
- 6510 CPU: every bus access is timed to the cycle (dummy reads/writes, RMW double writes, all undocumented opcodes, IRQ/NMI latency).
- VIC-II: emulated cycle by cycle in PAL 6569 and NTSC 6567R8 timing. Covers badlines and BA stalls, all graphics modes, sprite DMA, priorities and collisions, the border state machine, raster IRQs and mid-line register changes, sprite registers included.
- SID 6581/8580: cycle-clocked oscillators and ADSR, ring mod, sync, combined waveforms, and a modelled filter. Supports an optional second SID for stereo.
- Two CIA 6526 chips: timers, TOD, ICR, keyboard matrix and joysticks.
- 1541 true drive emulation: drive 6502, two VIA chips, IEC bus and GCR disk rotation. It reads and writes, so fast loaders work. A fast virtual drive using KERNAL traps is also available.
- Media: PRG/P00, D64/G64, T64, TAP (datasette), CRT cartridges (normal, Action Replay 4.2/5/6, Final Cartridge III, Ocean, Fun Play, Super Games, Epyx FastLoad, System 3, Dinamic, Magic Desk, EasyFlash up to 4 MB as on the Ultimate, GMod2), and SID files.
- Freezers: open an Action Replay (4.2, 5, 6) or Final Cartridge III `.crt`, and its menu comes up as on the real one. A program started afterwards runs with the freezer in the port but switched off; the snowflake button (or Ctrl+Shift+F) freezes it. A reset brings the freezer's menu back. *Open → Remove cartridge* takes it out.
- Cartridge saves: games that store scores and saved games in the cartridge (EasyFlash flash, GMod2 flash and EEPROM) keep them between runs. They go into `cartsaves` in the app's data folder, one file per cartridge image, about a second after the game has stored them; the `.crt` is never changed, and a rebuilt `.crt` starts with nothing saved. Loading a snapshot or rewinding leaves them as they are. *Open → Erase this cartridge's saved games…* starts over.
- CRT filter (*Settings → Video → CRT filter*): Commodore monitor, Home TV, Crisp, Studio monitor or Phosphor, with brightness and a curved screen; *Adjust the look* has every part of it on a slider (mask, beams, glow, blur, colour fringe and more). It needs WebGL 2. Screenshots and captured frames stay unfiltered. Drag the Settings window aside by its title bar to watch the picture change as you adjust it.
- Sound effects (*Settings → Audio → Adjust the sound*): stereo width for two SIDs, a 5-band equaliser with ready-made curves, echo and reverb. WAV recordings leave them out unless you tick the box.
- Autostart, drag & drop, warp, snapshots, rewind (Ctrl+Z) and clipboard typing.

**C64 Ultimate features**
- **[Ultimate Space Harrier](https://beyond64.org/release/db-145#files)** — Keep `SPACE_HARRIER.D64`, `MOS48_TITLE1.reu` and `SH_ASSETS.BIN` from the same release in one folder. Open or drop the D64 in C64EMUL8R. It checks the pair, maps the files to a virtual USB drive and applies the game settings for this session. If prompted, add the missing files and click **Check again**. Press **Return** on **Start Title**, then press Fire on joystick port 2. The default controls are the arrow keys and right Ctrl. For the optional SegaOS desktop, open `space_harrier_os.d64` instead and double-click Space Harrier.
- REU from 128 KB to 16 MB, with DMA. *Open → Load REU image (.reu)…* (or open / drop a `.reu`, or `-reuimage file.reu`) loads a memory image: the REU switches on at the smallest size the file fits in, then the program next to it starts (the one with the same name, e.g. `game.reu` → `game.prg` / `game.d64`, or the only program in the folder). Starting a program that has a `.reu` of the same name next to it loads that image first. To swap images while a program runs (REU 1 → REU 2 …), click the REU icon in the status bar: it lists the other `.reu` files in the folder, and has *Change REU image…*, *Save REU contents as…* and *Clear REU*. Nothing is reset.
- CPU turbo up to 77 MHz (above 48 MHz, programs that compute without waiting can run below full speed)
- Ultimate turbo registers (*Settings → Ultimate → Turbo control*): `$D031` bits 0–3 select the speed (the Ultimate 64 Elite-II table, index 15 = 64 MHz) and bit 7 turns badline timing off; with *Turbo Enable Bit*, the machine comes out of reset at 1 MHz, as the Ultimate does, and `$D030` bit 0 switches the turbo on (1) and off (0, 1 MHz with badlines). *Badline timing* halts the CPU for badlines and sprite DMA in turbo too. A reset returns to the settings.
- C128 mode (*speed button → C128 mode*, or *Settings → Ultimate → Turbo control → C128*): C64 programs that use a C128's 2 MHz mode in the border get it. `$D030` bit 0 switches it on and off, and `$D02F`/`$D030` read as on a C128, so programs that look for one find it. Timed as the real machine: I/O and the 5 memory refresh cycles of each line stay at 1 MHz, badlines and sprites don't halt the CPU, and the VIC shows whatever is on the CPU's bus while it is on. Checked against VICE's `c128/2mhztest`. It is off by default, and only the 2 MHz mode is there: no C128 ROMs, MMU, VDC or Z80, and `$D030` bit 1 (test mode) does nothing.
- Cartridge ROM and `$DE00–$DFFF` run at 1 MHz whatever the turbo speed, as on the Ultimate (timed against a C64 Ultimate): copy code and data to RAM to run them at full speed. An Ultimate with real SID chips in its sockets slows down for `$D400–$D7FF` in the same way: tick *Settings → Ultimate → SID sockets* to match one.
- Dual SID at configurable addresses
- Ultimate Command Interface ID at `$DF1C`
- Ultimate Audio (*Settings → Ultimate*, or `-ultimateaudio` on the command line; off by default, as in the Ultimate's *C64 and Cartridge Settings*): the 7-channel sample player at `$DF20–$DFFF`. Each channel plays 8 or 16-bit samples from REU memory (start address `$01000000` + REU offset) at 6.25 MHz / (divider + 1), with volume, pan, a–b looping and an end-of-sample IRQ, mixed in stereo with the SID(s). The REU keeps `$DF00–$DF1F`.
- SID player
- Ultimate-style menu/file browser (Ctrl+U): drawn with the C64 character ROM, it lets you look inside D64s and run or mount files.

**Debugger** (F12)
- CPU registers and flags, both editable
- Disassembly that follows PC, with labels, breakpoint gutter, run-to-cursor and set-PC. Use **Expand** for a large, editable listing of any range: find and replace (match case, whole word), copy, save as `.asm`, and a **Notes** pane beside it.
- Step into/over/out, run one raster line or one frame, and a raster beam marker on the screen
- Beam scrub (crosshair button): a crosshair follows the mouse and shows the raster line, cycle and region under it. Left click runs to that beam position, right click goes back to it a frame earlier. The debugger keeps the last 5 seconds of frames, so stepping back is exact.
- Breakpoints on exec, read, write or access ranges and on raster lines. They can take conditions (`A==$20 && RL>100`). The debugger can also break on IRQ or JAM.
- Memory editor with views for each bank (CPU, RAM, ROM, VIC, 1541), highlighting changed bytes and reads/writes/execution. Enter an exact address or choose a row offset from 0 to 15.
- **Memory map** shows recent reads, writes and execution. Use **Expand** for a larger map and click a pixel to open its RAM address.
- **Watch** shows bytes or 16-bit words (hex and decimal) with their previous value, label or note, CPU read/write watchpoints that can stop only on a condition (`V==0`, `V<$03`, `A==$20 && RL>100`), click-to-edit values, and **freeze** to hold a value every frame like a trainer; the list is saved with each program. **Find RAM values** narrows addresses down by equals value, decreased/increased by 1 or by a value, decreased, increased, changed or unchanged (with undo), for example to find a lives counter.
- **Notes** (bottom tab and the expanded disassembly), saved automatically for each program. A line such as `$0340 | possible lives` or `$C000-$C0FF sprite table` appears as a comment on that code and on every instruction that uses the address.
- Notes also hold **labels** (`$0340 .lives`) and **data ranges** (`$C000-$C0FF [sprite]`, also `[bytes]` `[words]` `[text]` `[code]`), shown as `.byte`/`.word` lines in the disassembly. The expanded disassembly has **Label this line**, **Mark as** for highlighted lines, and **Export source** for Kick Assembler or 64tass that rebuilds the same bytes. The Labels menu exports VICE `.lbl` and Kick Assembler `.sym` files.
- **References**: every instruction that reads, writes, calls, branches to or points at an address (also indexed tables), with code the CPU has really run listed first. Open it from the expanded disassembly, a watch row, or **Go to**.
- **Go to** lists every address with a note or label as a bookmark, and can bookmark the current view.
- Memory **Snapshot** / **Compare** lists every RAM byte that changed since the snapshot (old → new), optionally hiding the stack and screen.
- CPU history of the last 4096 instructions
- Machine-code monitor with VICE-style commands and a **Load / save memory** dialog for PRG and raw binaries. Use host device `0` with `load`, `save`, `bload`, and `bsave`. Other commands include `m d a > f t c h r g z n ret break watch raster del bank l s ll al io sp screen cpuhistory`, and so on
- VICE binary monitor protocol over TCP for IDE debuggers (`-binarymonitor`)
- The disassembly **Labels** menu imports VICE and Kick Assembler symbols, remembers a file to load at startup, or loads matching sidecars automatically (for example `demo.lbl` beside `demo.prg`).
- Viewers for VIC state, sprites, and graphics (charset, screen, bitmap and sprites at any address). **Sprites** > **Screen outlines** shows boxes from the last traced frame. Move over the picture to show the boxes crossing that raster line and a list of those sprites (X, Y, data address), including multiplexed positions.
- **Graphics** > **Draw**: draw straight into the charset, text screen or bitmap a running program shows, with a pen on each mouse button. **Undo**, **Redo**, and **Revert all**, which puts back every byte you drew over (bytes the program has rewritten since are left alone). A rewind or a quick load takes the history back too; a reset, another program or an opened snapshot starts it afresh. `npm test` covers the drawing; `node tools/pixedit-ui-test.cjs` tries it in the app.
- SID voice scopes with mute, CIA timers and ports, and 1541 CPU/VIA/head state with drive breakpoints

**Input**
- Joystick ports, each fed by one or more sources (two keysets, up to four gamepads, a 1351 mouse), with autofire
- 1351 mouse in proportional mode: plug *1351 mouse* into port 1 or 2 (*Settings → Input*), then click the C64 screen (or press Ctrl+M) to capture the PC mouse; Esc or Ctrl+M lets it go. Movement goes to POTX/POTY (`$D419/$D41A`) while CIA1 port A bits 6/7 select that port; the left button is fire, the right button is up. While the debugger's beam scrub is on, clicks go to the scrub instead.
- Second fire button (C64GS style) on either port, from a pad button (default B4, the left shoulder) or a keyset key: POTX (`$D419`) reads `$00` while it is held and `$FF` when not, while CIA1 port A bits 6/7 select that port (`$DC00` = `$40` for port 1, `$80` for port 2)
- Key and pad button redefinition by press-to-bind, and pad buttons mapped to C64 keys
- Symbolic or positional keyboard mapping

## Layout
- `src/core`: the emulator. It has no DOM dependencies and also runs headless in Node.
- `src/renderer`: the UI (video, audio worklet, input, debugger, dialogs, Ultimate menu)
- `src/main`: the Electron main process and preload (files, ROM discovery, settings)
- `tools/headless.ts`: smoke tests

## Known limitations / next steps
- The SID filter is our own cycle-clocked model rather than a reSID-accurate one.
- Not implemented yet: 1541 shift register, VIA2 pulse counting, a non-1541 drive (1571/1581).
- Cartridge types not listed under Media aren't emulated; opening one says so.
