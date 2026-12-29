// Headless smoke tests: boots the machine with ROMs from a VICE install and
// checks BASIC, PRG injection, the fast virtual drive and the true 1541.
// Usage: npm test   (ROM folder via C64_ROMS env or auto-detected VICE dir)

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { C64, basicSysTarget } from '../src/core/c64';
import { D64 } from '../src/core/d64';
import { attachMedia, detectMedia, parseSid, reuCompanion, siblingReu, startSid } from '../src/core/loaders';
import { BinaryMonitor } from '../src/core/binmon';
import { Monitor, disassemblyRange, resolvePath } from '../src/core/monitor';
import { lineNote, notesFileName, parseNotes, regionAt } from '../src/core/notes';
import { exportSource, viceLabels, kickLabels } from '../src/core/source';
import { diffRuns, findReferences } from '../src/core/xref';
import { allAddresses, filterCandidates, readValue } from '../src/core/ramsearch';
import { SidRecorder, buildPsid, toTicks } from '../src/core/sidrecord';
import { WavRecorder } from '../src/core/wav';
import { decodeSprite, encodeSprite, getPixel, readSpd, readSpriteFile, setPixel, spritesToAsm, transformSprite, writeSpd } from '../src/core/sprites';
import { SPRITES_ONLY_KEY, SCREEN_W } from '../src/core/vic';
import { VIA6522 } from '../src/core/via';
import { serializeState, deserializeState } from '../src/core/snapshot';
import { PALETTES, parseVpl } from '../src/core/palettes';
import { toVpl } from '../src/renderer/ui/paletteEditor';
import { engineInfo, chromiumYear } from '../src/renderer/perf';
import { Cartridge } from '../src/core/cartridge';
import { InputManager, hatDirs } from '../src/renderer/input';
import { DEFAULT_SETTINGS } from '../src/renderer/settings';
import { findPrevInstr, opLength } from '../src/core/disasm';
import { mergePads } from '../src/renderer/nativePads';
import { isMovedOnly, findActors } from '../src/core/framediff';
import { codeOverlap, immediateSource, parseColour, resolveField, rowsToSprite, spriteRows } from '../src/core/inspect';
import { MemoryUciFs, parseUltimateCfg } from '../src/core/uci';
import { harrierFiles, harrierLauncher } from '../src/core/harrier';

const candidates = [
  process.env.C64_ROMS,
  'C:/Program Files (x86)/C64 Dev Machine/vice',
  'C:/Program Files/GTK3VICE/',
  'C:/Program Files/VICE',
].filter(Boolean) as string[];

function findRoms() {
  for (const dir of candidates) {
    const k = join(dir, 'C64', 'kernal');
    if (existsSync(k)) {
      return {
        basic: readFileSync(join(dir, 'C64', 'basic')),
        kernal: readFileSync(k),
        chargen: readFileSync(join(dir, 'C64', 'chargen')),
        dos1541: existsSync(join(dir, 'DRIVES', 'dos1541')) ? readFileSync(join(dir, 'DRIVES', 'dos1541')) : undefined,
      };
    }
  }
  throw new Error('No ROMs found; set C64_ROMS to a VICE directory');
}

const roms = findRoms();

function screenText(c: C64): string {
  const lines: string[] = [];
  for (let r = 0; r < 25; r++) {
    let s = '';
    for (let col = 0; col < 40; col++) {
      const sc = c.ram[0x400 + r * 40 + col] & 0x7f;
      s += sc < 0x20 ? String.fromCharCode(sc + 0x40) : sc < 0x40 ? String.fromCharCode(sc) : sc === 0x40 ? '-' : '#';
    }
    lines.push(s.trimEnd());
  }
  return lines.join('\n');
}

function machine(trueDrive: boolean): C64 {
  const c = new C64();
  c.loadRoms(roms);
  c.applyConfig({ trueDrive });
  c.hardReset();
  c.updateTraps();
  return c;
}

function runFrames(c: C64, n: number): void {
  for (let i = 0; i < n; i++) {
    const r = c.runFrame();
    if (r) throw new Error('stopped: ' + JSON.stringify(r));
  }
}

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '\n' + detail}`);
  if (!ok) failures++;
}

// 1. boot
{
  const c = machine(false);
  const t0 = Date.now();
  runFrames(c, 150);
  const ms = Date.now() - t0;
  const s = screenText(c);
  check('boots to READY', s.includes('READY.') && s.includes('64K RAM SYSTEM'), s);
  console.log(`      150 frames in ${ms} ms (${((150 / c.fps) * 1000 / ms * 100).toFixed(0)}% realtime, no drive)`);

  // 2. BASIC typing
  c.typeText('PRINT 6*7\n');
  runFrames(c, 30);
  check('BASIC PRINT 6*7', screenText(c).includes(' 42'), screenText(c));

  // 3. raster IRQ / timer program: a loop that changes border colour
  c.typeText('POKE 53280,2:PRINT PEEK(53280) AND 15\n');
  runFrames(c, 30);
  check('VIC register write/read', screenText(c).includes(' 2'), screenText(c));
}

// 4. PRG autostart: tiny program "10 PRINT "HELLO"" stored as tokens
{
  const c = machine(false);
  // 10 PRINT"HELLO"
  const prog = [0x01, 0x08, 0x0f, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x48, 0x45, 0x4c, 0x4c, 0x4f, 0x22, 0x00, 0x00, 0x00];
  attachMedia(c, 'hello.prg', new Uint8Array(prog), true);
  runFrames(c, 200);
  check('PRG autostart', screenText(c).includes('HELLO'), screenText(c));
}

// 4a. debug start: a PRG loaded over the screen ($0400, 1000 bytes) survives -
// nothing is typed and the cursor stops blinking. Normal autostart (SYS1024) stomps it.
{
  const code = [0xa9, 0x05, 0x8d, 0x20, 0xd0, 0x4c, 0x05, 0x04]; // LDA #5 / STA $D020 / loop
  const body = new Uint8Array(1000).map((_, i) => (i < code.length ? code[i] : (i * 7 + 3) & 0xff));
  const prg = new Uint8Array([0x00, 0x04, ...body]);
  const run = (direct?: 'auto' | number) => {
    const c = machine(false);
    attachMedia(c, 'screen.prg', prg, true, direct);
    runFrames(c, 200);
    return c;
  };
  const d = run('auto');
  const intact = (c: C64) => body.every((b, i) => c.ram[0x400 + i] === b);
  check('debug start keeps a PRG at $0400 intact', intact(d) && (d.vic.regs[0x20] & 15) === 5 && d.cpu.pc >= 0x405 && d.cpu.pc <= 0x407,
    `pc=$${d.cpu.pc.toString(16)} border=${d.vic.regs[0x20] & 15}`);
  check('normal autostart writes over the screen (why debug start exists)', !intact(run()), '');
  // explicit entry: data first, code later in the same PRG
  const prg2 = new Uint8Array([0x00, 0x40, ...new Uint8Array(0x100).fill(0xee), 0xa9, 0x07, 0x8d, 0x20, 0xd0, 0x4c, 0x05, 0x41]);
  const c2 = machine(false);
  attachMedia(c2, 'entry.prg', prg2, true, 0x4100);
  runFrames(c2, 200);
  check('debug start at an explicit entry address', (c2.vic.regs[0x20] & 15) === 7 && c2.cpu.pc >= 0x4105 && c2.cpu.pc <= 0x4107, `pc=$${c2.cpu.pc.toString(16)}`);
  // BASIC upstart: the SYS target is the entry
  const up = new Uint8Array([0x01, 0x08, 0x0c, 0x08, 0x0a, 0x00, 0x9e, 0x20, 0x28, 0x32, 0x30, 0x36, 0x32, 0x29, 0x00, 0x00, 0x00]);
  check('BASIC SYS line target', basicSysTarget(up) === 2062 && basicSysTarget(prg) === undefined, String(basicSysTarget(up)));
}

// 4b. sprite colour written mid-line: sprite 0 (x-expanded, solid, X=100 Y=100)
// is red; on raster line 110 the program turns it green while the beam is
// inside it and back to red at the start of line 111
{
  const c = machine(false);
  const prog = [
    0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0x00, 0x00, 0x00, 0x78, 0xa9, 0x7f, 0x8d, 0x0d, 0xdc,
    0xa9, 0xff, 0xa2, 0x3e, 0x9d, 0xc0, 0x3f, 0xca, 0x10, 0xfa, 0xa9, 0xff, 0x8d, 0xf8, 0x07, 0xa9, 0x64, 0x8d, 0x00, 0xd0,
    0x8d, 0x01, 0xd0, 0xa9, 0x01, 0x8d, 0x15, 0xd0, 0x8d, 0x1d, 0xd0, 0xa9, 0x02, 0x8d, 0x27, 0xd0, 0xa9, 0x6e, 0xcd, 0x12,
    0xd0, 0xd0, 0xfb, 0xa2, 0x03, 0xca, 0xd0, 0xfd, 0xa9, 0x05, 0x8d, 0x27, 0xd0, 0xa9, 0x6f, 0xcd, 0x12, 0xd0, 0xd0, 0xfb,
    0x4c, 0x32, 0x08,
  ];
  attachMedia(c, 'midline.prg', new Uint8Array(prog), true);
  runFrames(c, 200);
  const W = 384, first = c.vic.model.firstVisibleLine;
  const spriteRow = (line: number) => Array.from(c.vic.framebuffer.slice((line - first) * W + 108, (line - first) * W + 156));
  const mid = spriteRow(110);
  const split = mid.indexOf(5);
  const ok = split > 0 && mid.slice(0, split).every((v) => v === 2) && mid.slice(split).every((v) => v === 5)
    && spriteRow(109).every((v) => v === 2) && spriteRow(111).every((v) => v === 2);
  check('sprite colour changed mid-line', ok, `line 109: ${spriteRow(109).join('')}\nline 110: ${mid.join(' ')}\nline 111: ${spriteRow(111).join('')}`);

  // sprites-only view: the same sprite, and everything else (text, background, border) as the key
  c.vic.spritesOnly = true;
  runFrames(c, 2);
  const row = (line: number) => Array.from(c.vic.framebuffer.slice((line - first) * W, (line - first + 1) * W));
  const r109 = row(109), r60 = row(60);
  const only = r109.slice(108, 156).every((v) => v === 2) && r109.slice(0, 108).every((v) => v === SPRITES_ONLY_KEY)
    && r109.slice(156).every((v) => v === SPRITES_ONLY_KEY) && r60.every((v) => v === SPRITES_ONLY_KEY);
  check('sprites-only view keeps sprites, keys out the rest', only, `line 109: ${r109.join(',')}\nline 60: ${r60.join(',')}`);
  // background override fills the empty part, the sprite stays
  c.vic.bgOverride = 7;
  runFrames(c, 2);
  const o109 = row(109);
  check('background override behind sprites-only', o109.slice(108, 156).every((v) => v === 2) && o109.slice(0, 108).every((v) => v === 7) && row(60).every((v) => v === 7), o109.join(','));
  c.vic.spritesOnly = false;
  runFrames(c, 2);
  // normal view: $D021 pixels (blue, 6) show as 7, the border (light blue, 14) does not change
  const n109 = row(109), d021 = c.peek(0xd021) & 15;
  check('background override replaces $D021 on screen only', d021 === 6 && n109.includes(7) && !n109.includes(6) && n109[0] === 14, `d021=${d021} ${n109.join(',')}`);
  c.vic.bgOverride = -1;
  runFrames(c, 2);
  check('sprites-only view turns off again', spriteRow(109).every((v) => v === 2) && row(60).every((v) => v < 16), row(60).join(','));
}

// 4c. VICE binary monitor protocol, driven as a TCP client would drive it
{
  const c = machine(false);
  runFrames(c, 150); // READY prompt
  const out: { type: number; err: number; id: number; body: Uint8Array }[] = [];
  let running = true;
  const mon: BinaryMonitor = new BinaryMonitor({
    c64: c,
    isRunning: () => running,
    stop: () => { running = false; mon.paused(); },
    go: () => { running = true; mon.resumed(); },
    refresh: () => {},
    reset: (hard) => (hard ? c.hardReset() : c.reset()),
    autostart: async () => false,
    palette: () => Array.from({ length: 16 }, () => [0, 0, 0]),
  }, (_conn, d) => {
    // split the stream back into responses
    let p = 0;
    while (p < d.length) {
      const len = d[p + 2] | (d[p + 3] << 8) | (d[p + 4] << 16) | (d[p + 5] << 24);
      out.push({ type: d[p + 6], err: d[p + 7], id: (d[p + 8] | (d[p + 9] << 8) | (d[p + 10] << 16) | (d[p + 11] << 24)) >>> 0, body: d.slice(p + 12, p + 12 + len) });
      p += 12 + len;
    }
  });
  let reqId = 100;
  const send = (cmd: number, body: number[], api = 2) => {
    const id = ++reqId;
    const f = [0x02, api, body.length & 0xff, (body.length >> 8) & 0xff, 0, 0, id & 0xff, id >> 8, 0, 0, cmd, ...body];
    // deliver in two pieces to exercise reassembly
    mon.receive(1, new Uint8Array(f.slice(0, 5)));
    mon.receive(1, new Uint8Array(f.slice(5)));
    return id;
  };
  const reply = (id: number) => out.find((o) => o.id === id);
  const runUntilStop = (frames: number) => {
    for (let i = 0; i < frames && running; i++) {
      const r = c.runFrame();
      if (r && mon.stopReason(r)) { running = false; mon.paused(); }
    }
  };
  mon.opened(1);

  const ping = send(0x81, []);
  const stoppedOnCmd = out.some((o) => o.type === 0x62 && o.id === 0xffffffff);
  check('binmon: ping stops the machine and replies', reply(ping)?.type === 0x81 && reply(ping)?.err === 0 && !running && stoppedOnCmd,
    JSON.stringify(out.map((o) => [o.type.toString(16), o.err, o.id])));

  const set = send(0x02, [0, 0x00, 0xc0, 0x03, 0xc0, 0, 0, 0, 0xde, 0xad, 0xbe, 0xef]);
  const get = send(0x01, [0, 0x00, 0xc0, 0x03, 0xc0, 0, 0, 0]);
  const g = reply(get)!;
  check('binmon: memory set + get', reply(set)?.err === 0 && g.err === 0 && g.body[0] === 4 && [...g.body.slice(2)].join() === '222,173,190,239',
    `set ${reply(set)?.err} get ${g?.err} ${[...(g?.body ?? [])]}`);

  // set PC via registers set, read back with registers get
  const rset = send(0x32, [0, 1, 0, 3, 0x03, 0x00, 0xc0]);
  const rget = send(0x31, [0]);
  const regs = reply(rget)!.body;
  const regVal = (rid: number) => { for (let i = 2; i < regs.length; i += regs[i] + 1) if (regs[i + 1] === rid) return regs[i + 2] | (regs[i + 3] << 8); return -1; };
  check('binmon: registers set + get', reply(rset)?.type === 0x31 && regVal(0x03) === 0xc000 && c.cpu.pc === 0xc000, `PC=${regVal(0x03).toString(16)}`);
  c.cpu.pc = 0xe5cd; // back into the READY loop

  const banks = reply(send(0x82, []))!;
  check('binmon: banks available', new TextDecoder().decode(banks.body).includes('ram'));

  // exec checkpoint inside the KERNAL's wait-for-key loop, then exit (resume)
  const cpSet = send(0x12, [0xcf, 0xe5, 0xcf, 0xe5, 1, 1, 4, 0, 0]);
  const cpId = reply(cpSet)!.body[0];
  out.length = 0;
  send(0xaa, []);
  const resumed = out.some((o) => o.type === 0x63);
  runUntilStop(50);
  const hit = out.find((o) => o.type === 0x11 && o.id === 0xffffffff);
  const stopped = out.find((o) => o.type === 0x62 && o.id === 0xffffffff);
  check('binmon: checkpoint hit reports and stops', resumed && !running && hit?.body[0] === cpId && hit.body[4] === 1
    && !!stopped && (stopped.body[0] | (stopped.body[1] << 8)) === 0xe5cf,
    JSON.stringify(out.map((o) => [o.type.toString(16), o.id.toString(16), [...o.body.slice(0, 6)]])));

  const pc0 = c.cpu.pc;
  out.length = 0;
  const adv = send(0x71, [0, 1, 0]);
  check('binmon: advance one instruction', reply(adv)?.err === 0 && c.cpu.pc !== pc0 && out.some((o) => o.type === 0x62), `pc ${pc0.toString(16)} -> ${c.cpu.pc.toString(16)}`);

  const bad = send(0x81, [], 9);
  check('binmon: rejects unknown API version', reply(bad)?.err === 0x82);
}

// 4d. SID player with a tune under the BASIC ROM ($A000): its play routine
// must still be called every frame (it counts calls at $C800)
{
  const c = machine(false);
  runFrames(c, 150);
  const hdr = new Uint8Array(0x7c);
  hdr.set([0x50, 0x53, 0x49, 0x44], 0);                 // PSID
  hdr[5] = 2; hdr[7] = 0x7c;                            // version 2, data at $7C
  hdr[8] = 0xa0; hdr[9] = 0x00;                         // load $A000
  hdr[10] = 0xa0; hdr[11] = 0x00;                       // init $A000
  hdr[12] = 0xa0; hdr[13] = 0x01;                       // play $A001
  hdr[15] = 1; hdr[17] = 1;                             // 1 song, start at 1
  const code = [0x60, 0xee, 0x00, 0xc8, 0x60];          // init: RTS / play: INC $C800, RTS
  const sid = new Uint8Array(hdr.length + code.length);
  sid.set(hdr); sid.set(code, hdr.length);
  c.ram[0xc800] = 0;
  startSid(c, parseSid(sid), 0);
  runFrames(c, 50);
  check('SID player calls play for a tune under BASIC', c.ram[0xc800] >= 40, `play calls in 50 frames: ${c.ram[0xc800]}`);
}

// 4e. turbo idle loop skipping must not change what the machine does. The
// program waits for line $30 with CPX $D012 / BNE (an idle loop), then counts
// how many INY passes fit in each raster line, which depends on the exact turbo
// cycle the wait ended on, and stores the counts at $C100
{
  const counts = (turbo: number, skip: boolean) => {
    const c = machine(false);
    c.applyConfig({ turbo });
    c.idleLoopSkip = skip;
    runFrames(c, 150);
    c.ram.set([
      0x78,             // SEI
      0xa2, 0x30,       // top: LDX #$30
      0xec, 0x12, 0xd0, // w: CPX $D012
      0xd0, 0xfb,       // BNE w
      0xa0, 0x00,       // LDY #0
      0xc8,             // c: INY
      0xec, 0x12, 0xd0, // CPX $D012
      0xf0, 0xfa,       // BEQ c
      0x98,             // TYA
      0x9d, 0x00, 0xc1, // STA $C100,X
      0xe8,             // INX
      0xe0, 0xc0,       // CPX #$C0
      0xd0, 0xea,       // BNE w
      0x4c, 0x01, 0xc0, // JMP top
    ], 0xc000);
    c.cpu.pc = 0xc000;
    const out: number[] = [];
    for (let f = 0; f < 10; f++) { runFrames(c, 1); out.push(...c.ram.subarray(0xc130, 0xc1c0)); }
    return out;
  };
  const res = [16, 48].map((t) => {
    const on = counts(t, true), off = counts(t, false);
    return { t, same: on.every((v, i) => v === off[i]), sample: on.slice(0, 4) };
  });
  check('turbo idle loop skipping keeps cycle timing', res.every((r) => r.same && r.sample[1] > 0), JSON.stringify(res));
}

// 4e2. the same for waits over many cycles: raster loops, delay loops, a loop with a JSR and one
// that only watches memory, with raster and timer interrupts coming in at any point. Everything
// is compared on every frame: memory, picture, registers and the cycle the frame ended on
{
  // a raster interrupt every 7 lines and a CIA 1 timer both count and write a colour
  const irq = [
    0x48, 0xee, 0x00, 0xc2,             // PHA / INC $C200
    0xad, 0x19, 0xd0, 0x8d, 0x19, 0xd0, // LDA $D019 / STA $D019
    0xad, 0x0d, 0xdc,                   // LDA $DC0D
    0xad, 0x12, 0xd0, 0x8d, 0x21, 0xd0, // LDA $D012 / STA $D021
    0x18, 0x69, 0x07, 0x8d, 0x12, 0xd0, // CLC / ADC #7 / STA $D012
    0x68, 0x40,                         // PLA / RTI
  ];
  const main = [
    0xad, 0x11, 0xd0, 0x30, 0xfb,       // w: LDA $D011 / BMI w
    0xad, 0x12, 0xd0, 0xc9, 0x40, 0xd0, 0xf4, // LDA $D012 / CMP #$40 / BNE w
    0x8d, 0x20, 0xd0,                   // STA $D020
    0xa2, 0x35, 0xca, 0xd0, 0xfd,       // LDX #$35 / DEX / BNE
    0x8e, 0x20, 0xd0,                   // STX $D020
    0xa0, 0x00, 0x88, 0xd0, 0xfd,       // LDY #0 / DEY / BNE (256 passes)
    0xa2, 0x90, 0xe8, 0xd0, 0xfd,       // LDX #$90 / INX / BNE
    0xa0, 0xf7, 0xc8, 0xd0, 0xfd,       // LDY #$F7 / INY / BNE
    0xee, 0x20, 0xd0,                   // INC $D020
    0xad, 0x00, 0xc2,                   // LDA $C200
    0xcd, 0x00, 0xc2, 0xf0, 0xfb,       // m: CMP $C200 / BEQ m (until the next interrupt)
    0xee, 0x21, 0xd0,                   // INC $D021
    0xad, 0x00, 0xc2, 0x8d, 0x01, 0xc2, // LDA $C200 / STA $C201
    0x20, 0x80, 0xc0, 0xcd, 0x01, 0xc2, 0xf0, 0xf8, // j: JSR $C080 / CMP $C201 / BEQ j
    0xee, 0x20, 0xd0,                   // INC $D020
    0xad, 0x04, 0xdc, 0x9d, 0x00, 0xc3, // LDA $DC04 / STA $C300,X: the exact cycle
    0x78, 0xa2, 0x60, 0xca, 0xd0, 0xfd, 0x58, // SEI / LDX #$60 / DEX / BNE / CLI
    0x4c, 0x00, 0xc0,                   // JMP w
  ];
  const go = (turbo: number, timer: number, badlines: boolean, skip: boolean) => {
    const c = machine(false);
    c.applyConfig({ turbo, badlines });
    c.idleLoopSkip = skip;
    c.ram.set(main, 0xc000);
    // line $130 too (no BMI, CMP #$30): the waits after it run over the end of the frame
    if (timer === 1009) c.ram.set([0xea, 0xea, 0xad, 0x12, 0xd0, 0xc9, 0x30], 0xc003);
    c.ram.set([0xad, 0x00, 0xc2, 0x60], 0xc080); // LDA $C200 / RTS
    c.ram.set(irq, 0xc100);
    c.ram.set([0x78, 0xa9, 0x2f, 0x85, 0x00, 0xa9, 0x35, 0x85, 0x01, 0xa9, 0x1b, 0x8d, 0x11, 0xd0, 0xa9, 0x00, 0x8d, 0xfe, 0xff, 0xa9, 0xc1, 0x8d, 0xff, 0xff,
      0xa9, 0x81, 0x8d, 0x0d, 0xdc, 0x8d, 0x1a, 0xd0, 0xa9, timer & 255, 0x8d, 0x04, 0xdc, 0xa9, timer >> 8, 0x8d, 0x05, 0xdc,
      0xa9, 0x11, 0x8d, 0x0e, 0xdc, 0x58, 0x4c, 0x00, 0xc0], 0xc400);
    c.cpu.pc = 0xc400;
    const out: string[] = [];
    const sum = (b: Uint8Array) => { let h = 1; for (const v of b) h = Math.imul(h ^ v, 16777619); return h; };
    for (let f = 0; f < 6; f++) {
      runFrames(c, 1);
      const p = c.cpu;
      out.push([sum(c.ram), sum(c.vic.framebuffer), c.cycles, p.pc, p.a, p.x, p.y, p.s, p.p].join());
    }
    return { out, irqs: c.ram[0xc200] };
  };
  const bad: string[] = [];
  let irqs = 0;
  for (const turbo of [2, 3, 8, 20, 48, 64]) for (const timer of [211, 1009, 7919]) for (const badlines of [false, true]) {
    const on = go(turbo, timer, badlines, true), off = go(turbo, timer, badlines, false);
    const f = on.out.findIndex((v, i) => v !== off.out[i]);
    if (f >= 0) bad.push(`${turbo} MHz, timer ${timer}, badlines ${badlines}, frame ${f}: ${on.out[f]} / ${off.out[f]}`);
    irqs += on.irqs;
  }
  check('skipping raster waits, delay loops and memory waits changes nothing', !bad.length && irqs > 0, bad.slice(0, 4).join('\n') || 'no interrupts came');
}

// 4e3. breakpoints stop in the middle of a wait that would be skipped, at the same place as without skipping
{
  const stopAt = (skip: boolean, kind: 'exec' | 'raster', at: number, cond?: string) => {
    const c = machine(false);
    c.applyConfig({ turbo: 48 });
    c.idleLoopSkip = skip;
    // SEI / $D011 = $1B / o: LDX #0 / DEX / BNE / w: LDA $D012 / CMP #$80 / BNE w / JMP o
    c.ram.set([0x78, 0xa9, 0x1b, 0x8d, 0x11, 0xd0, 0xa2, 0x00, 0xca, 0xd0, 0xfd, 0xad, 0x12, 0xd0, 0xc9, 0x80, 0xd0, 0xf9, 0x4c, 0x06, 0xc0], 0xc000);
    c.cpu.pc = 0xc000;
    runFrames(c, 2);
    c.addBreakpoint(kind, at, at, cond);
    for (let f = 0; f < 3; f++) { const r = c.runFrame(); if (r) return `${r.kind} pc ${c.cpu.pc.toString(16)} x ${c.cpu.x} line ${c.vic.beamLine} cycle ${c.cycles}`; }
    return 'none';
  };
  const cases: ['exec' | 'raster', number, string?][] = [['exec', 0xc008, 'X == $55'], ['raster', 0x40], ['raster', 0x90], ['exec', 0xc012]];
  const res = cases.map((k) => [stopAt(true, ...k), stopAt(false, ...k)]);
  check('breakpoints stop inside skipped waits', res.every(([a, b]) => a === b && a !== 'none') && res[0][0].includes('x 85'), JSON.stringify(res));
}

// 4f. REU save states share the 64 KB pages that weren't written, and restore
{
  const c = machine(false);
  c.applyConfig({ reuSize: 512 });
  runFrames(c, 150);
  const s1 = c.saveState(), s2 = c.saveState();
  for (let i = 0; i < 16; i++) c.ram[0xc000 + i] = 0x40 + i;
  // DMA 16 bytes from $C000 to REU $010000
  [[0xdf02, 0x00], [0xdf03, 0xc0], [0xdf04, 0x00], [0xdf05, 0x00], [0xdf06, 0x01], [0xdf07, 16], [0xdf08, 0], [0xdf01, 0x90]].forEach(([a, v]) => c.poke(a, v));
  const s3 = c.saveState();
  const shared = s1.reu.pages[1] === s2.reu.pages[1] && s3.reu.pages[0] === s2.reu.pages[0] && s3.reu.pages[1] !== s2.reu.pages[1];
  c.reu!.ram[0x10000] = 0;
  c.loadState(s3);
  const restored = c.reu!.ram[0x10000] === 0x40 && c.reu!.ram[0x1000f] === 0x4f;
  c.loadState(s1);
  const rewound = c.reu!.ram[0x10000] !== 0x40;
  check('REU save states share unwritten pages and restore', shared && restored && rewound, `shared ${shared}, restored ${restored}, rewound ${rewound}`);
}

// 4f0. Ultimate hardware use is noticed (for the status bar), whether or not it
// is switched on; booting BASIC touches none of it; a reset clears it
{
  const c = machine(false);
  c.applyConfig({ reuSize: 0, turboControl: 'manual', uci: false });
  runFrames(c, 150);
  const quiet = !c.ultimateUse.reu && !c.ultimateUse.turbo && !c.ultimateUse.uci;
  // SEI / LDA #$00 / STA $DF04 (REU address) / STA $D031 (turbo) / STA $DF1D (UCI command) / JMP *
  c.ram.set([0x78, 0xa9, 0x00, 0x8d, 0x04, 0xdf, 0x8d, 0x31, 0xd0, 0x8d, 0x1d, 0xdf, 0x4c, 0x0c, 0xc1], 0xc100);
  c.cpu.pc = 0xc100;
  runFrames(c, 1);
  const seen = c.ultimateUse.reu && c.ultimateUse.turbo && c.ultimateUse.uci;
  c.reset();
  const cleared = !c.ultimateUse.reu && !c.ultimateUse.turbo && !c.ultimateUse.uci;
  check('Ultimate hardware use noticed (REU, $D031 turbo, command interface)', quiet && seen && cleared, `quiet ${quiet}, seen ${seen}, cleared ${cleared}`);
}

// 4f1. REU $FF00 trigger: a command without bit 4 waits for the CPU's next write
// to $FF00 (Mappy's REU check stashes its data this way), then runs
{
  const c = machine(false);
  c.applyConfig({ reuSize: 512 });
  runFrames(c, 150);
  for (let i = 0; i < 16; i++) c.ram[0xc000 + i] = 0x60 + i;
  // stash $C000 -> REU $020000, 16 bytes, command $80 (execute, $FF00 trigger)
  [[0xdf02, 0x00], [0xdf03, 0xc0], [0xdf04, 0x00], [0xdf05, 0x00], [0xdf06, 0x02], [0xdf07, 16], [0xdf08, 0], [0xdf01, 0x80]].forEach(([a, v]) => c.poke(a, v));
  const waited = c.reu!.ram[0x20000] === 0 && c.reu!.armed;
  // SEI / LDA $FF00 / STA $FF00 / JMP *
  c.ram.set([0x78, 0xad, 0x00, 0xff, 0x8d, 0x00, 0xff, 0x4c, 0x07, 0xc1], 0xc100);
  c.cpu.pc = 0xc100;
  runFrames(c, 1);
  const ran = c.reu!.ram[0x20000] === 0x60 && c.reu!.ram[0x2000f] === 0x6f && !c.reu!.armed;
  check('REU $FF00 trigger runs the waiting transfer', waited && ran, `waited ${waited}, ran ${ran}`);
}

// 4f2. .reu memory images: the REU switches on at the smallest size the file fits
// in (a bigger one already on is kept), filled from the file, the rest cleared
{
  const c = machine(false);
  const img = new Uint8Array(300 * 1024).map((_, i) => (i * 7 + 3) & 0xff);
  const desc = attachMedia(c, 'data.reu', img, true);
  const fits = c.reu?.sizeKB === 512 && c.reu.ram[0] === 3 && c.reu.ram[img.length - 1] === img[img.length - 1] && c.reu.ram[img.length] === 0;
  c.applyConfig({ reuSize: 16384 });
  attachMedia(c, 'small.REU', new Uint8Array(1000).fill(0x55), false);
  const kept = c.reu?.sizeKB === 16384 && c.reu.ram[999] === 0x55 && c.reu.ram[1000] === 0;
  // which program goes with an image, and which image goes with a program
  const pairs = {
    same: reuCompanion('Game.reu', ['readme.txt', 'other.prg', 'game.d64', 'GAME.PRG', 'game.reu']) === 'GAME.PRG',
    sameDisk: reuCompanion('demo.reu', ['demo.d64', 'intro.prg', 'demo.reu']) === 'demo.d64',
    only: reuCompanion('data.reu', ['data.reu', 'start.prg', 'notes.txt']) === 'start.prg',
    several: reuCompanion('data.reu', ['a.prg', 'b.prg', 'data.reu']) === null,
    none: reuCompanion('data.reu', ['data.reu']) === null,
    sibling: siblingReu('Game.PRG', ['game.reu', 'other.reu']) === 'game.reu' && siblingReu('x.prg', ['game.reu']) === null,
  };
  check('REU image and program found next to each other', Object.values(pairs).every(Boolean), JSON.stringify(pairs));
  check('REU image loads into an REU that fits', detectMedia('x.reu', img) === 'reu' && fits && kept && desc.includes('512 KB'), JSON.stringify({ desc, fits, kept }));
}

// 4g. Ultimate turbo registers: $D031 speed index + badline bit, $D030 turbo enable
{
  const c = machine(false);
  c.applyConfig({ turbo: 8, turboControl: 'manual' });
  runFrames(c, 10);
  c.poke(0xd031, 0x8f);
  const manual = c.peek(0xd031) === 0xff && c.cpuMhz === 8;

  c.applyConfig({ turboControl: 'registers' });
  c.poke(0xd031, 0x8f);
  const fast = c.cpuMhz === 64 && !c.badlineStalls && c.peek(0xd031) === 0x8f && c.peek(0xd030) === 0xff;
  c.poke(0xd031, 0x05);
  const slow = c.cpuMhz === 8 && c.badlineStalls && c.peek(0xd031) === 0x05;

  c.applyConfig({ turboControl: 'enableBit' });
  c.poke(0xd031, 0x0e);
  c.poke(0xd030, 0x00);
  const off = c.cpuMhz === 1 && c.badlineStalls && c.peek(0xd030) === 0xfe;
  c.poke(0xd030, 0x01);
  const on = c.cpuMhz === 48 && c.peek(0xd030) === 0xff;
  // Like the Ultimate: out of reset the enable bit is clear (1 MHz, badlines,
  // so the KERNAL's disk routines work) until a program sets $D030 bit 0.
  c.reset();
  const reset = c.cpuMhz === 1 && c.badlineStalls && c.peek(0xd030) === 0xfe;
  c.poke(0xd030, 0x01);
  const resetOn = c.cpuMhz === 8 && !c.badlineStalls;
  // The other modes still come out of reset at the set speed.
  c.applyConfig({ turboControl: 'registers' });
  c.reset();
  const resetRegs = c.cpuMhz === 8;
  check('turbo registers $D030/$D031', manual && fast && slow && off && on && reset && resetOn && resetRegs,
    JSON.stringify({ manual, fast, slow, off, on, reset, resetOn, resetRegs }));
}

// 4g1. C128 mode: $D030 bit 0 is the 2 MHz mode of a C128 in C64 mode
{
  const detect = (turboControl: 'manual' | 'c128') => { const c = machine(false); c.applyConfig({ turboControl }); c.reset(); return [c.peek(0xd030), c.peek(0xd02f), c.peek(0xd031)].join(); };
  check('C128 mode: only there when it is on', detect('manual') === '255,255,255' && detect('c128') === '252,248,255', detect('c128'));

  // memory reads a whole number of lines takes, from the same place in the frame
  const c = machine(false);
  c.applyConfig({ turboControl: 'c128' });
  c.reset(); runFrames(c, 120);
  const reads = (line: number, lines: number, addr = 0x1000) => {
    while (!(c.vic.raster === line && c.vic.cycle === 20)) c.read(0x1000);
    const end = c.cycles + lines * 63; let n = 0;
    while (c.cycles < end) { c.read(addr); n++; }
    return n;
  };
  const slowBorder = reads(260, 8), slowText = reads(100, 8);
  c.write(0xd030, 1);
  const on = c.peek(0xd030) === 0xfd && c.cpuMhz === 2;
  // 2 per cycle but for the 5 refresh cycles of a line; badlines don't stop the CPU; I/O stays at 1 MHz
  const fastBorder = reads(260, 8), fastText = reads(100, 8), io = reads(260, 8, 0xd012);
  const snap = c.saveState(); c.write(0xd030, 0); c.read(0x1000); c.read(0x1000);
  const off = c.cpuMhz === 1 && c.peek(0xd030) === 0xfc; // from the cycle after next
  c.loadState(snap); const kept = c.cpuMhz === 2;
  c.reset(); const reset = c.cpuMhz === 1 && c.peek(0xd030) === 0xfc;
  c.applyConfig({ turbo: 8 }); const turbo = c.cpuMhz === 8 && !c.isC128 && c.peek(0xd030) === 0xff;
  const got = [slowBorder, slowText < slowBorder, fastBorder, fastText, io, on, off, kept, reset, turbo].join();
  check('C128 mode: 2 MHz timing, snapshot, reset', got === '504,true,968,968,504,true,true,true,true,true', got);

  // a program that goes fast below the screen only: more done per frame, and the picture stays as it was
  const run = (turboControl: 'manual' | 'c128') => {
    const m = machine(false); m.applyConfig({ turboControl }); m.reset(); runFrames(m, 120);
    // SEI / LDA #$FB: CMP $D012 / BNE -5 / LDA #1 / STA $D030 / LDX #0 / LDY #0 / INX / BNE +1 / INY / BIT $D011 / BMI -8 (line 256 on)
    const code = [0x78, 0xa9, 0xfb, 0xcd, 0x12, 0xd0, 0xd0, 0xfb, 0xa9, 1, 0x8d, 0x30, 0xd0, 0xa2, 0, 0xa0, 0, 0x2c, 0x11, 0xd0, 0x10, 0xfb,
      0xe8, 0xd0, 1, 0xc8, 0x2c, 0x11, 0xd0, 0x30, 0xf7, 0xa9, 0, 0x8d, 0x30, 0xd0, 0x8e, 0, 0x10, 0x8c, 1, 0x10, 0x4c, 1, 0xc0];
    code.forEach((b, i) => { m.ram[0xc000 + i] = b; }); m.cpu.pc = 0xc000; runFrames(m, 10);
    return { n: m.ram[0x1000] | m.ram[0x1001] << 8, pic: Buffer.from(m.vic.framebuffer).toString('base64') };
  };
  const a = run('manual'), b = run('c128');
  check('C128 mode: 2 MHz in the border', b.n > a.n * 1.4 && b.pic === a.pic, JSON.stringify([a.n, b.n, a.pic === b.pic]));
}

// 4g2. Ultimate "64 MHz" as measured: 63 CPU cycles per phi2, and CIA accesses
// wait for the 1 MHz bus. A CIA timer around a ~6300 cycle delay loop (the speed
// check of racing-the-beam demos for the C64 Ultimate) counts 99-101 ticks there.
{
  const ticks = (turbo: number) => {
    const c = machine(false);
    c.applyConfig({ turbo });
    runFrames(c, 10);
    // SEI / LDA #$FF / STA $DD04 / STA $DD05 / LDA #$11 / STA $DD0E / LDA $DD04 / STA $05
    // LDY #6 / LDX #$C8 / DEX / BNE / DEY / BNE / LDX #$33 / DEX / BNE / CLC / BCC / NOP
    // LDA $05 / SEC / SBC $DD04 / STA $C000 / JMP *
    c.ram.set([0x78, 0xa9, 0xff, 0x8d, 0x04, 0xdd, 0x8d, 0x05, 0xdd, 0xa9, 0x11, 0x8d, 0x0e, 0xdd, 0xad, 0x04, 0xdd, 0x85, 0x05,
      0xa0, 0x06, 0xa2, 0xc8, 0xca, 0xd0, 0xfd, 0x88, 0xd0, 0xf8, 0xa2, 0x33, 0xca, 0xd0, 0xfd, 0x18, 0x90, 0x00, 0xea,
      0xa5, 0x05, 0x38, 0xed, 0x04, 0xdd, 0x8d, 0x00, 0xc0, 0x4c, 0x2f, 0xc1], 0xc100);
    c.cpu.pc = 0xc100;
    runFrames(c, 2);
    return c.ram[0xc000];
  };
  const t64 = ticks(64), t32 = ticks(32);
  const t48 = ticks(48);
  check('turbo 48 MHz runs 47x with CIA bus waits', t48 >= 133 && t48 <= 135, `48 MHz ${t48} ticks`);
  check('turbo 64 MHz runs 63x with CIA bus waits', t64 >= 99 && t64 <= 101 && t32 > 190 && t32 < 200, `64 MHz ${t64} ticks, 32 MHz ${t32}`);
}

// 4g2b. The cartridge port runs at 1 MHz in turbo: phi2 cycles for 256 passes of
// one access plus n CPU cycles in RAM, as measured on a C64 Ultimate (firmware
// 1.2.1). An access in the second half of a phi2 cycle waits for the next one.
{
  const h = new Uint8Array(0x50 + 0x4000), dv = new DataView(h.buffer);
  const text = (p: number, s: string) => { for (let i = 0; i < s.length; i++) h[p + i] = s.charCodeAt(i); };
  text(0, 'C64 CARTRIDGE   '); dv.setUint32(0x10, 0x40); text(0x40, 'CHIP'); dv.setUint32(0x44, 0x4010); dv.setUint16(0x4c, 0x8000); dv.setUint16(0x4e, 0x4000);
  const c = new C64(); c.loadRoms(roms); c.attachCartridge(Cartridge.parse(h)); c.hardReset();
  const time = (turbo: number, addr: number, n: number, write = false) => {
    c.applyConfig({ turbo, badlines: false });
    c.read(0xdc02); // start on a phi2 cycle
    const from = c.cycles;
    for (let i = 0; i < 256; i++) { if (write) c.write(addr, 0); else c.read(addr); for (let k = 0; k < n; k++) c.read(0x0400); }
    return c.cycles - from;
  };
  const got = [time(4, 0x8000, 8), time(16, 0x8000, 8), time(16, 0xa000, 9), time(48, 0x8000, 23), time(48, 0x8000, 25), time(64, 0x8000, 8), time(64, 0x8000, 33),
    time(16, 0xde00, 8), time(16, 0xde00, 9), time(16, 0xdc02, 15), time(16, 0xe000, 8), time(16, 0x9000, 8, true)];
  c.write(1, 0x35); got.push(time(16, 0x8000, 8)); // the ROM banked out: RAM
  const want = [770, 256, 512, 256, 512, 256, 512, 256, 512, 256, 144, 144, 144];
  c.write(1, 0x37);
  const late = [time(16, 0xdc05, 12, true), time(16, 0xdc05, 13, true), time(64, 0xdc05, 49, true), time(64, 0xdc05, 51, true), time(16, 0xdf80, 5, true), time(16, 0xdf80, 8, true)];
  check('turbo: CIA and IO1/IO2 writes hold the CPU a little longer', [256, 512, 256, 512, 256, 512].every((v, i) => Math.abs(v - late[i]) <= 3), late.join());
  const sid = (sidSocket: boolean) => { c.applyConfig({ sidSocket }); return [time(16, 0xd41b, 8), time(16, 0xd41b, 9), time(16, 0xd405, 8, true), time(16, 0xd7e5, 9, true), time(16, 0xd800, 8)]; };
  const ulti = sid(false), socket = sid(true);
  check('turbo: SID at full speed, or 1 MHz with chips in the sockets', [144, 160, 144, 160, 144].every((v, i) => Math.abs(v - ulti[i]) <= 3)
    && [256, 512, 256, 512, 144].every((v, i) => Math.abs(v - socket[i]) <= 3), `${ulti.join()} / ${socket.join()}`);
  check('turbo: cartridge ROM and IO1/IO2 run at 1 MHz', got.every((v, i) => Math.abs(v - want[i]) <= 3), got.join());
}

// 4g3. turbo colour stores land at the pixel they were made in: alternating
// $D020 writes every 4 CPU cycles at 64 MHz give several colours per 8 pixels
{
  const c = machine(false);
  c.applyConfig({ turbo: 64 });
  runFrames(c, 10);
  // SEI / LDA #$0B / STA $D011 / LDA #1 / LDX #2 / loop: STA $D020 / STX $D020 / JMP loop
  c.ram.set([0x78, 0xa9, 0x0b, 0x8d, 0x11, 0xd0, 0xa9, 0x01, 0xa2, 0x02, 0x8d, 0x20, 0xd0, 0x8e, 0x20, 0xd0, 0x4c, 0x0a, 0xc1], 0xc100);
  c.cpu.pc = 0xc100;
  runFrames(c, 3);
  const fb = c.vic.framebuffer, row = 150 * SCREEN_W;
  let mixed = 0;
  for (let x = 0; x + 8 <= SCREEN_W; x += 8) {
    const cols = new Set<number>();
    for (let p = 1; p < 8; p++) cols.add(fb[row + x + p] & 15);
    if (cols.has(1) && cols.has(2)) mixed++;
  }
  check('turbo colour stores land mid-cycle', mixed > SCREEN_W / 8 / 2, `${mixed} of ${SCREEN_W / 8} spans show both colours`);
}

// 4h. badline timing costs the CPU cycles in turbo: count INC passes in a frame
{
  const passes = (badlines: boolean) => {
    const c = machine(false);
    c.applyConfig({ turbo: 8, badlines });
    runFrames(c, 150);
    // SEI / loop: INC $C000 / BNE loop / INC $C001 / JMP loop
    c.ram.set([0x78, 0xee, 0x00, 0xc0, 0xd0, 0xfb, 0xee, 0x01, 0xc0, 0x4c, 0x01, 0xc1], 0xc100);
    c.cpu.pc = 0xc100;
    runFrames(c, 1);
    c.ram[0xc000] = c.ram[0xc001] = 0;
    runFrames(c, 1);
    return c.ram[0xc000] | (c.ram[0xc001] << 8);
  };
  const on = passes(true), off = passes(false);
  check('badline timing halts the CPU in turbo', on < off && off - on > 50, `passes with badlines ${on}, without ${off}`);
}

// 4i. beam scrubbing: run to a beam position, and a restored state replays exactly
{
  const c = machine(false);
  runFrames(c, 150);
  c.typeText('10 POKE 53280,PEEK(53266):GOTO 10\nRUN\n');
  runFrames(c, 20);
  c.runCycles(c.cyclesToBeam(100, 30));
  const v = c.vic, landed = v.raster === 100 && v.cycle >= 30 && v.cycle < 38;
  const s = c.saveState(), fb = v.framebuffer.slice();
  const hash = () => { let h = 0; for (const x of v.framebuffer) h = (Math.imul(h, 31) + x) | 0; for (const x of c.ram) h = (Math.imul(h, 31) + x) | 0; return h; };
  c.runCycles(c.cyclesToBeam(200, 40) + 2 * 63 * 312);
  const h1 = hash(), pos1 = [v.raster, v.cycle, c.cycles];
  c.loadState(s); v.framebuffer.set(fb);
  c.runCycles(c.cyclesToBeam(200, 40) + 2 * 63 * 312);
  const replay = hash() === h1 && v.raster === pos1[0] && v.cycle === pos1[1] && c.cycles === pos1[2];
  check('beam scrub: run to beam position, exact replay from a state', landed && replay, JSON.stringify({ landed, at: [v.raster, v.cycle], replay }));
}

// 5. fast virtual drive: save + load + directory
{
  const c = machine(false);
  const d = D64.blank('TESTDISK', 'T1');
  c.insertDisk(d.data, 'test.d64');
  runFrames(c, 150);
  c.typeText('10 PRINT"SAVED OK"\nSAVE"PROG",8\n');
  runFrames(c, 60);
  c.typeText('NEW\nLOAD"PROG",8\n');
  runFrames(c, 60);
  c.typeText('RUN\n');
  runFrames(c, 30);
  check('virtual drive SAVE/LOAD', screenText(c).includes('SAVED OK'), screenText(c));
  c.typeText('LOAD"$",8\n');
  runFrames(c, 40);
  c.typeText('LIST\n');
  runFrames(c, 40);
  check('virtual drive directory', screenText(c).includes('TESTDISK') && screenText(c).includes('"PROG"'), screenText(c));
}

// 6. true drive: load from a D64 through the emulated 1541
if (roms.dos1541) {
  const c = machine(true);
  const d = D64.blank('TRUEDRIVE', 'TD');
  const prog = new Uint8Array([0x01, 0x08, 0x10, 0x08, 0x0a, 0x00, 0x99, 0x22, 0x31, 0x35, 0x34, 0x31, 0x4f, 0x4b, 0x22, 0x00, 0x00, 0x00]);
  d.writeFile(new Uint8Array([0x54, 0x45, 0x53, 0x54]), prog);
  c.insertDisk(d.data, 'td.d64');
  runFrames(c, 150);
  c.typeText('LOAD"TEST",8\n');
  const t0 = Date.now();
  let ok = false;
  for (let i = 0; i < 50 * 60 && !ok; i++) {
    runFrames(c, 1);
    if (screenText(c).includes('READY.') && screenText(c).split('\n').filter((l) => l.includes('READY.')).length >= 2) ok = true;
  }
  const ms = Date.now() - t0;
  c.typeText('RUN\n');
  runFrames(c, 30);
  check('true drive LOAD', screenText(c).includes('1541OK'), screenText(c));
  console.log(`      true-drive load took ${(c.frameCount / c.fps).toFixed(1)} s emulated, ${ms} ms host`);
  // save through true drive
  c.typeText('SAVE"COPY",8\n');
  runFrames(c, 50 * 20);
  const img = c.currentDiskImage();
  const names = img ? new D64(img).directory().map((e) => e.nameStr) : [];
  check('true drive SAVE (GCR write + decode)', names.includes('COPY'), names.join(',') + '\n' + screenText(c));
}



// ---- debugger: sprites as displayed, through a mid-frame VIC bank switch
{
  const c = machine(false);
  runFrames(c, 120);
  // wait line $30: bank 0, sprite Y 64 / wait line $90: bank 1, sprite Y 160 / loop
  const code = [0x78, 0xa9, 0x30, 0xcd, 0x12, 0xd0, 0xd0, 0xfb, 0xa9, 0x03, 0x8d, 0x00, 0xdd, 0xa9, 0x40, 0x8d, 0x01, 0xd0,
    0xa9, 100, 0x8d, 0x00, 0xd0, 0xa9, 0x90, 0xcd, 0x12, 0xd0, 0xd0, 0xfb, 0xa9, 0x02, 0x8d, 0x00, 0xdd, 0xa9, 0xa0, 0x8d, 0x01, 0xd0, 0xa9, 180, 0x8d, 0x00, 0xd0, 0x4c, 0x01, 0xc0];
  c.ram.set(code, 0xc000);
  c.ram[0x07f8] = 0x80; c.ram[0x47f8] = 0x81;
  c.poke(0xd015, 1); c.poke(0xd000, 100); c.poke(0xd017, 1); c.poke(0xd027, 7);
  c.poke(0xd01d, 1);
  c.vic.setSpriteBoundsTracing(true);
  c.cpu.pc = 0xc000;
  runFrames(c, 3);
  const seen = c.vic.spSeen.map((s) => `${s.n}:${s.addr.toString(16)}:${s.y}:${s.ye ? 'ye' : ''}`);
  check('sprites as displayed across a bank split', seen.join(' ') === '0:2000:64:ye 0:6040:160:ye', seen.join(' '));
  const spriteRow = (line: number) => {
    const i = (line - c.vic.model.firstVisibleLine) * 16;
    return c.vic.spriteBounds.subarray(i, i + 2).join(',');
  };
  check('sprite outline records both expanded multiplex positions', spriteRow(80) === '108,156' &&
    spriteRow(120) === '0,0' && spriteRow(180) === '188,236', [80, 120, 180].map(spriteRow).join(' / '));
}


// ---- Export SID: record a playing tune, build a PSID, play that back, compare
{
  // synthetic tune: init sets volume (and a 2x CIA timer when asked), play changes freq/pulse/gate
  const tune = (cia2x: boolean) => {
    const init = [0xa9, 0x0f, 0x8d, 0x18, 0xd4, 0xa9, 0x00, 0x8d, 0x00, 0x11, 0xa9, 0x09, 0x8d, 0x05, 0xd4,
      ...(cia2x ? [0xa9, 0x64, 0x8d, 0x04, 0xdc, 0xa9, 0x26, 0x8d, 0x05, 0xdc] : []), 0x60];
    const play = [0xee, 0x00, 0x11, 0xad, 0x00, 0x11, 0x8d, 0x01, 0xd4, 0x0a, 0x8d, 0x02, 0xd4,
      0x29, 0x08, 0x4a, 0x4a, 0x4a, 0x09, 0x40, 0x8d, 0x04, 0xd4, 0x60];
    const body = [...init, ...new Array(0x40 - init.length).fill(0xea), ...play];
    const h = new Uint8Array(0x7c + 2 + body.length);
    const dv = new DataView(h.buffer);
    h.set([0x50, 0x53, 0x49, 0x44]); dv.setUint16(4, 2); dv.setUint16(6, 0x7c);
    dv.setUint16(0x0a, 0x1000); dv.setUint16(0x0c, 0x1040); dv.setUint16(0x0e, 1); dv.setUint16(0x10, 1);
    dv.setUint32(0x12, cia2x ? 1 : 0); dv.setUint16(0x76, 0x14);
    h[0x7c] = 0x00; h[0x7d] = 0x10; h.set(body, 0x7e);
    return h;
  };
  const statesOf = (rec: SidRecorder, frame: number) => {
    const st = rec.startRegs.slice();
    return toTicks(rec.writes, frame).ticks.map((t) => { for (const w of t) st[w.r] = w.v; return Array.from(st).join(','); });
  };
  const record = (psid: Uint8Array, frames: number) => {
    const c = machine(false);
    runFrames(c, 100);
    startSid(c, parseSid(psid), 0);
    runFrames(c, 20);
    const rec = new SidRecorder(c);
    runFrames(c, frames);
    rec.stop();
    return { c, rec, frame: c.vic.model.cyclesPerLine * c.vic.model.lines };
  };
  for (const cia of [false, true]) {
    const a = record(tune(cia), 150);
    const built = buildPsid(a.rec, a.frame, { name: 'Test', author: 'C64EMUL8R', released: '2026', ntsc: false, model: '6581' });
    check(`export SID detects ${cia ? '2x CIA' : '1x'} speed`, built.speed === (cia ? 2 : 1), `speed ${built.speed}`);
    const b = record(built.psid, 150);
    const sa = statesOf(a.rec, a.frame), sb = statesOf(b.rec, b.frame);
    // B starts recording 20 frames into the replay, so A's states from tick ~20 on appear in B in order
    const skip = 20 * built.speed;
    const want = sa.slice(skip, skip + 100).join('|');
    check(`export SID replays the same register states (${cia ? '2x' : '1x'})`, sb.join('|').includes(want), `a ${sa.length} ticks, b ${sb.length}; ${sa[1]} / ${sb[1]}`);
  }
}


// ---- WAV export: header, samples, silence trimmed, real SID audio
{
  const w = new WavRecorder(44100);
  w.add(new Float32Array(100), new Float32Array(100));                 // leading silence
  w.add(Float32Array.from([0.5, -0.5, 1.2]), Float32Array.from([0.25, 0, -2]));
  w.add(new Float32Array(50), new Float32Array(50));                    // trailing silence
  const d = w.encode();
  const dv = new DataView(d.buffer);
  const txt = (o: number) => String.fromCharCode(...d.subarray(o, o + 4));
  check('WAV header', txt(0) === 'RIFF' && txt(8) === 'WAVE' && txt(36) === 'data' && dv.getUint16(22, true) === 2 && dv.getUint32(24, true) === 44100 && dv.getUint16(34, true) === 16 && dv.getUint32(4, true) === d.length - 8);
  const smp = Array.from({ length: (d.length - 44) / 2 }, (_v, i) => dv.getInt16(44 + i * 2, true));
  check('WAV samples interleaved, clipped, silence trimmed', smp.join(',') === '16384,8192,-16383,0,32767,-32767', smp.join(','));
  // real audio: a machine playing the synthetic tune produces a non-silent recording
  const c = machine(false);
  runFrames(c, 100);
  c.poke(0xd418, 15); c.poke(0xd405, 0x09); c.poke(0xd406, 0xf0); c.poke(0xd401, 0x20); c.poke(0xd404, 0x21);
  c.takeAudio();
  const rec = new WavRecorder(c.config.sampleRate);
  for (let i = 0; i < 25; i++) { runFrames(c, 1); const a = c.takeAudio(); rec.add(a.left, a.right); }
  const wav = rec.encode(false), wv = new DataView(wav.buffer);
  let peak = 0; for (let o = 44; o < wav.length; o += 2) peak = Math.max(peak, Math.abs(wv.getInt16(o, true)));
  check('WAV records SID output', Math.abs(rec.seconds - 0.5) < 0.02 && peak > 1000, `${rec.seconds.toFixed(3)} s, peak ${peak}`);
}

// ---- runtime palette: kept in snapshots, VICE .vpl round trip
{
  const c = machine(false);
  let notified = 0;
  c.uci.onPalette = () => notified++;
  const pal = Array.from({ length: 48 }, (_, i) => (i * 5) & 255);
  c.uci.setPalette(pal);
  c.uci.setPalette(pal.slice()); // same colours: no second notification
  const snap = deserializeState(serializeState(c.saveState()));
  c.uci.setPalette(null);
  c.loadState(snap);
  check('palette editor: snapshot keeps the edited palette', !!c.uci.palette && c.uci.palette.every((v, i) => v === pal[i]) && notified === 3, `notified ${notified}`);
  const old = c.saveState(); delete old.palette;
  c.loadState(old);
  check('palette editor: older snapshots leave the palette alone', !!c.uci.palette && c.uci.palette[5] === pal[5]);
  const cleared = c.saveState(); cleared.palette = null;
  c.loadState(cleared);
  check('palette editor: snapshot without edits clears them', c.uci.palette === null);
  const back = parseVpl(toVpl(PALETTES.Pepto));
  check('palette editor: .vpl save/load round trip', !!back && back.join() === PALETTES.Pepto.join(), String(back));
}

// ---- Ultimate Audio sampler at $DF20 (REU memory, pan, end IRQ, snapshots) and the 1351 mouse on the SID POTs
{
  const c = machine(false);
  c.applyConfig({ reuSize: 512, ultimateAudio: true });
  runFrames(c, 5);
  const reu = c.reu!;
  for (let i = 0; i < 4096; i++) reu.ram[0x10000 + i] = (i >> 3) & 1 ? 100 : 0x9c; // +100 / -100 square
  const regs = (ch: number, vals: [number, number][]) => { for (const [o, v] of vals) c.poke(0xdf20 + ch * 0x20 + o, v); };
  // channel 0: REU $010000, 4096 bytes, 8 kHz ($030D), full volume, hard left, IRQ at the end
  regs(0, [[0, 0], [4, 0x01], [5, 0x01], [6, 0x00], [7, 0x00], [9, 0], [10, 0x10], [11, 0], [14, 0x03], [15, 0x0d], [1, 63], [2, 0], [0, 0x05]]);
  c.takeAudio();
  const peakOf = (a: Float32Array) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  let l = 0, r = 0;
  for (let i = 0; i < 10; i++) { runFrames(c, 1); const a = c.takeAudio(); l = Math.max(l, peakOf(a.left)); r = Math.max(r, peakOf(a.right)); }
  const sid = machine(false); sid.applyConfig({ reuSize: 512 }); runFrames(sid, 15); sid.takeAudio(); runFrames(sid, 1);
  const quiet = peakOf(sid.takeAudio().left);
  check('Ultimate Audio: a channel plays REU samples, panned hard left', l > quiet + 0.2 && r < quiet + 0.05 && c.sampler.playing, `left ${l.toFixed(3)} right ${r.toFixed(3)} sid ${quiet.toFixed(3)}`);
  const snap = deserializeState(serializeState(c.saveState()));
  const pos = c.sampler.ch[0].pos;
  runFrames(c, 30); // 4096 samples at 8 kHz = 0.51 s
  check('Ultimate Audio: end of sample stops the channel and raises its IRQ', !c.sampler.playing && c.peek(0xdf20) === 1 && (c.cpu.irqLines & 8) !== 0 && c.peek(0xdf21) === 0x10,
    `playing ${c.sampler.playing} status ${c.peek(0xdf20)}`);
  c.poke(0xdf3f, 1);
  check('Ultimate Audio: IRQ clear register', c.peek(0xdf20) === 0 && (c.cpu.irqLines & 8) === 0);
  c.loadState(snap);
  check('Ultimate Audio: snapshot keeps a playing channel', c.sampler.playing && c.sampler.ch[0].pos === pos);
  // repeat: with gate and repeat set the channel loops between A and B and never ends
  regs(1, [[0, 0], [4, 1], [5, 1], [6, 0], [7, 0], [9, 0], [10, 0x10], [11, 0], [17, 0], [18, 0], [19, 0x10], [21, 0], [22, 0x02], [23, 0], [14, 0], [15, 130], [0, 0x03]]);
  runFrames(c, 30);
  const loop = c.sampler.ch[1];
  check('Ultimate Audio: a-b repeat loops while gated', loop.active && loop.pos >= 0x10 && loop.pos < 0x200, `pos ${loop.pos.toString(16)}`);
  c.poke(0xdf40, 0x02); // gate off with repeat: plays on to the end
  runFrames(c, 10);
  check('Ultimate Audio: releasing the gate in repeat mode plays to the end', !loop.active);
  c.poke(0xdf00 + 2, 0x34);
  check('Ultimate Audio: REU registers at $DF00-$DF1F still work', c.reu!.c64Addr === 0x34 && c.peek(0xdf02) === 0x34);
  c.applyConfig({ ultimateAudio: false });
  c.poke(0xdf20, 1);
  check('Ultimate Audio off: $DF20 is the REU mirror again', !c.sampler.playing && c.peek(0xdf22) === c.peek(0xdf02));

  // 1351 mouse: POTX/POTY carry the counters (bits 1-6) on the port CIA1 port A bits 6/7 select
  const pot = () => [c.read(0xd419), c.read(0xd41a)];
  c.mousePort = 2; c.mouseX = 5; c.mouseY = 70;
  c.poke(0xdc02, 0xff); c.poke(0xdc00, 0x80); // port 2 selected
  const [x2, y2] = pot();
  c.poke(0xdc00, 0x40); // port 1
  const [x1, y1] = pot();
  c.mousePort = 0; c.poke(0xdc00, 0x80);
  const [x0] = pot();
  check('1351 mouse: POTX/POTY on the selected port', x2 === 10 && y2 === 12 && x1 === 0xff && y1 === 0xff && x0 === 0xff, [x2, y2, x1, y1, x0].join(' '));

  // C64GS second fire button: POTX reads $00 while held, on its own port only; the joystick lines don't move
  const potx = (sel: number) => { c.poke(0xdc00, sel); return c.read(0xd419); };
  const idle = [potx(0x40), potx(0x80)];
  c.joy2Button2 = true; const b2 = [potx(0x40), potx(0x80), c.read(0xd41a), c.read(0xdc00) & 0x1f];
  c.joy2Button2 = false; c.joy1Button2 = true; const b1 = [potx(0x40), potx(0x80)];
  c.joy1Button2 = false;
  check('second fire button: POTX $00 when held, $FF when not', idle.join() === '255,255' && b2.slice(0, 3).join() === '255,0,255' && b1.join() === '0,255', JSON.stringify([idle, b2, b1]));

  // the same through the app's input code: pad button 4 and a keyset key, one per port
  const st = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  st.input.ports = { 1: ['keysetB'], 2: ['gamepad0'] };
  const im = new InputManager(c, st);
  const pad = { id: 'Pad', index: 0, connected: true, axes: [0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false })) };
  const oldNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [pad] } });
  try {
    const key = { code: 'KeyH', key: 'h', preventDefault() {} } as unknown as KeyboardEvent;
    const state = () => { im.poll(); return [c.joy1, c.joy2, +c.joy1Button2, +c.joy2Button2].join(); };
    const s0 = state();
    pad.buttons[4].pressed = true; const s1 = state();
    pad.buttons[0].pressed = true; const s2 = state();
    pad.buttons[4].pressed = pad.buttons[0].pressed = false; im.keyDown(key); const s3 = state();
    im.keyUp(key); const s4 = state();
    // a stick with no standard layout has its D-pad on axis 9; at rest that's 9/7, or 0 before the first report
    const p = pad as any; p.mapping = ''; p.axes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 3 / 7]; const h1 = state();
    p.axes[9] = 9 / 7; const h2 = state(); p.axes[9] = 0; const h3 = state();
    p.mapping = 'standard'; p.axes[9] = -1; const h4 = state(); p.axes = [0, 0];
    check('hat switch D-pad on a non-standard stick', h1 === '0,6,0,0' && [h2, h3, h4].every((h) => h === s0) && [0, 1, 2, 3, 4, 5, 6, 7].map((n) => hatDirs(n * 2 / 7 - 1)).join() === '1,9,8,10,2,6,4,5', [h1, h2, h3, h4].join(' | '));
    st.input.autofire = ['gamepad0']; let fired = 0; for (let i = 0; i < 24; i++) { im.poll(); if (c.joy2 & 16) fired++; } st.input.autofire = [];
    check('autofire from the settings', fired > 4 && fired < 20, String(fired));
    // German keyboard: AltGr+Q arrives as left Ctrl, right Alt, '@'; the C64 must get @ alone, and a real Ctrl still counts
    const ev = (code: string, k: string, altGr: boolean) => ({ code, key: k, preventDefault() {}, getModifierState: (m: string) => altGr && m === 'AltGraph' }) as unknown as KeyboardEvent;
    im.keyDown(ev('ControlLeft', 'Control', false)); const ctrl = [...c.keyboard.matrix].join();
    im.keyDown(ev('AltRight', 'AltGraph', true)); im.keyDown(ev('KeyQ', '@', true)); const at = [...c.keyboard.matrix].join();
    im.releaseAll();
    check('AltGr characters do not hold CTRL', ctrl === '0,0,0,0,0,0,0,4' && at === '0,0,0,0,0,64,0,0', `${ctrl} | ${at}`);
    check('second fire button: pad button and keyset key', s0 === '0,0,0,0' && s1 === '0,0,0,1' && s2 === '0,16,0,1' && s3 === '0,0,1,0' && s4 === s0, [s0, s1, s2, s3, s4].join(' | '));
  } finally { if (oldNav) Object.defineProperty(globalThis, 'navigator', oldNav); else delete (globalThis as any).navigator; }
}

// ---- a breakpoint set after a snapshot was taken still stops once the snapshot is loaded
{
  const b = new C64(); b.loadRoms(roms); b.hardReset(); for (let i = 0; i < 150; i++) b.runFrame();
  b.ram.set([0x78, 0xea, 0x4c, 0x01, 0x10], 0x1000);
  const s = deserializeState(serializeState(b.saveState()));
  b.addBreakpoint('exec', 0x1001);
  b.loadState(s); b.cpu.pc = 0x1000;
  let r: any = null;
  for (let i = 0; i < 5 && !r; i++) r = b.runFrame();
  check('breakpoints survive loading a snapshot', r?.kind === 'breakpoint' && r.addr === 0x1001, JSON.stringify(r));
}
{
  const t = (n: number) => { const x = new Cartridge(); x.hwType = n; return x.supported; };
  check('cartridge types that are not emulated are known', t(0) && t(32) && t(60) && t(1) && t(3) && !t(9) && !t(86));
}

// ---- freezers: Action Replay and Final Cartridge III, with ROMs made here
{
  // handler: save A, show it ran, end the freeze and go back
  const rom = (type: number): Uint8Array => {
    const fc = type === 3, size = fc ? 0x4000 : 0x2000, out = new Uint8Array(0x40 + 4 * (size + 0x10)), dv = new DataView(out.buffer);
    const text = (p: number, s: string) => { for (let i = 0; i < s.length; i++) out[p + i] = s.charCodeAt(i); };
    text(0, 'C64 CARTRIDGE   '); dv.setUint32(0x10, 0x40); dv.setUint16(0x16, type);
    for (let b = 0; b < 4; b++) {
      const p = 0x40 + b * (size + 0x10), d = p + 0x10, hi = fc ? 0x2000 : 0;
      text(p, 'CHIP'); dv.setUint32(p + 4, size + 0x10); dv.setUint16(p + 10, b); dv.setUint16(p + 12, 0x8000); dv.setUint16(p + 14, size);
      out.fill(0xa0 + b, d, d + size);
      // $E100: PHA / INC $0300 / STA into the cartridge's RAM / JMP $0340 (the way out runs from C64 RAM)
      out.set([0x48, 0xee, 0x00, 0x03, 0x8d, 0x10, 0x80, 0x4c, 0x40, 0x03], d + hi + 0x100);
      out.set([0x00, 0xe1, 0x00, 0xe1, 0x00, 0xe1], d + hi + 0x1ffa);
    }
    return out;
  };
  const out = { 1: [0xa9, 0x46, 0x8d, 0x00, 0xde, 0x68, 0x40], 3: [0xa9, 0xf0, 0x8d, 0xff, 0xdf, 0x68, 0x40] } as Record<number, number[]>;
  // the program: SEI, KERNAL off, counts in $0400 and copies $8000 (its own RAM) to $0401
  const start = (type: number, reuSize = 0): C64 => {
    const m = new C64(); m.loadRoms(roms); m.applyConfig({ reuSize }); const k = Cartridge.parse(rom(type)); m.attachCartridge(k); k.startOff = true; m.hardReset();
    for (let i = 0; i < 150; i++) m.runFrame();
    m.ram.set([0x78, 0xa9, 0x35, 0x85, 0x01, 0xa9, 0x77, 0xee, 0x00, 0x04, 0xae, 0x00, 0x80, 0x8e, 0x01, 0x04, 0x4c, 0x07, 0x10], 0x1000);
    m.ram.set(out[type], 0x0340); m.ram[0x8000] = 0x5c; m.ram[0x8010] = 0x33; m.ram[0x0300] = 0; m.cpu.pc = 0x1000; m.runFrame();
    return m;
  };
  for (const type of [1, 3]) for (const reu of [0, 512]) {
    const m = start(type, reu), name = `${m.cart!.typeName}${reu ? ' with an REU' : ''}`;
    const ready = m.atReadyPrompt !== undefined && m.cart!.disabled && m.ram[0x401] === 0x5c && (reu ? (m.write(0xdf02, 0x12), m.read(0xdf02) === 0x12) : true);
    const seen: number[] = []; let bad = 0; m.onFreezeBlocked = () => { bad++; };
    for (let n = 1; n <= 3; n++) {
      m.freeze(); for (let i = 0; i < 3; i++) m.runFrame();
      const c0 = m.ram[0x400]; m.runFrame(); seen.push(m.ram[0x300], +(m.ram[0x400] !== c0), m.cpu.a);
    }
    check(`${name}: freezes a program and lets it go on, three times`, ready && !bad && seen.join() === '1,1,119,2,1,119,3,1,119' && m.ram[0x401] === 0x5c && m.ram[0x8010] === 0x33, `${ready} ${bad} ${seen.join()} ${m.ram[0x8010]}`);
  }
  // frozen, saved, loaded: the way back still works
  for (const type of [1, 3]) {
    const m = start(type); m.ram.set([0x4c, 0x40, 0x03], 0x0340); m.freeze(); m.runFrame();
    const s = deserializeState(serializeState(m.saveState())); const n = start(type); n.loadState(s);
    const held = n.ram[0x300] === 1 && !n.cart!.disabled && n.cart!.game === 0 && n.cart!.exrom === 1 && n.cart!.nmi;
    n.ram.set(out[type], 0x0340); n.runFrame(); const c0 = n.ram[0x400]; n.runFrame();
    check(`${n.cart!.typeName}: a snapshot taken while frozen`, held && !n.cart!.nmi && n.ram[0x400] !== c0, `${held}`);
  }
  // the program holds the NMI line (a CIA 2 timer it never acknowledges): nothing happens, and it is said
  {
    const m = start(1); let blocked = 0; m.onFreezeBlocked = () => { blocked++; };
    m.ram.set([0x40], 0x0380); m.ram.set([0x80, 0x03], 0xfffa); m.write(0xdd04, 10); m.write(0xdd05, 0); m.write(0xdd0d, 0x81); m.write(0xdd0e, 0x19); m.runFrame();
    m.freeze(); for (let i = 0; i < 5; i++) m.runFrame(); const c0 = m.ram[0x400]; m.runFrame();
    check('freezing a program that blocks NMIs does no harm', blocked === 1 && m.cart!.disabled && m.ram[0x300] === 0 && m.ram[0x400] !== c0, `${blocked}`);
  }
  // registers
  {
    const m = new C64(); m.loadRoms(roms); m.attachCartridge(Cartridge.parse(rom(1))); m.hardReset();
    const r0 = m.read(0x8000); m.write(0xde00, 0x08); const r1 = [m.read(0x8000), m.read(0xdf00)];
    m.write(0xde00, 0x20); m.write(0x8005, 0x99); m.write(0xdf07, 0x98); const r2 = [m.read(0x8005), m.ram[0x8005], m.read(0x9f07)];
    m.write(0xde00, 0x09); const hi = m.read(0xa000);
    m.write(0xde00, 0x06); m.write(0xde00, 0x00); const off = m.read(0x8005);
    check('Action Replay: banks, RAM, 16K mode, switching off', r0 === 0xa0 && r1.join() === '161,161' && r2.join() === '153,153,152' && hi === 0xa1 && off === 0x99 && m.cart!.disabled, [r0, ...r1, ...r2, hi, off].join());
    const f = new C64(); f.loadRoms(roms); f.attachCartridge(Cartridge.parse(rom(3))); f.hardReset();
    const f0 = [f.read(0x8000), f.read(0xa000)]; f.write(0xdfff, 0x42); const f1 = [f.read(0x8000), f.read(0xde10), f.read(0xdf10)];
    f.write(0xdfff, 0xf0); f.write(0xdfff, 0x40); f.ram[0x8000] = 0x21;
    check('Final Cartridge III: banks, I/O pages, hidden register', f0.join() === '160,160' && f1.join() === '162,162,162' && f.read(0x8000) === 0x21 && f.read(0xde10) === 0xa0, [...f0, ...f1].join());
  }
}

// ---- cartridges that save: flash commands and the GMod2's EEPROM, driven over the CPU's bus
{
  const image = (type: number): Uint8Array => {
    const out = new Uint8Array(0x40 + 0x2010), dv = new DataView(out.buffer);
    const text = (p: number, s: string) => { for (let i = 0; i < s.length; i++) out[p + i] = s.charCodeAt(i); };
    text(0, 'C64 CARTRIDGE   '); dv.setUint32(0x10, 0x40); dv.setUint16(0x16, type); out[0x18] = type === 32 ? 1 : 0; out[0x19] = type === 32 ? 0 : 1;
    text(0x40, 'CHIP'); dv.setUint32(0x44, 0x2010); dv.setUint16(0x4c, 0x8000); dv.setUint16(0x4e, 0x2000); out.fill(0x11, 0x50);
    return out;
  };
  const machine = (type: number): C64 => { const m = new C64(); m.loadRoms(roms); m.attachCartridge(Cartridge.parse(image(type))); m.hardReset(); return m; };
  const wait = (m: C64, cycles: number) => { const end = m.cycles + cycles; while (m.cycles < end) m.read(0x0400); };

  const m = machine(32);
  const cmd = (v: number) => { m.write(0x8555, 0xaa); m.write(0x82aa, 0x55); m.write(0x8555, v); };
  const program = (bank: number, a: number, v: number) => { m.write(0xde00, 0); cmd(0xa0); m.write(0xde00, bank); m.write(a, v); };
  m.write(0xde02, 5); // Ultimax: writes reach the flash
  cmd(0x90); const ids = [m.read(0x8000), m.read(0x8001), m.read(0x8002), m.peek(0x8000)]; m.write(0x8000, 0xf0);
  check('EasyFlash: chip ids, not seen by the debugger', ids.join() === '1,164,0,17' && m.read(0x8000) === 0x11, ids.join());
  program(9, 0x8123, 0x5a); const prog = m.read(0x8123);
  m.write(0x8123, 0x77); const plain = m.read(0x8123); // without the command nothing is written
  program(9, 0x8123, 0xff); const s1 = m.read(0x8123), s2 = m.read(0x8123); m.write(0x8000, 0xf0); // 0 to 1 can't be programmed
  check('EasyFlash: programs a byte, clears bits only', prog === 0x5a && plain === 0x5a && (s1 ^ s2) === 0x40 && !!(s1 & 0x20) && m.read(0x8123) === 0x5a, [prog, plain, s1, s2].join());
  const save = m.cart!.exportSave();
  m.write(0xde00, 0); cmd(0x80); m.write(0x8555, 0xaa); m.write(0x82aa, 0x55); m.write(0xde00, 9); m.write(0x8000, 0x30);
  const b1 = m.read(0x8123), b2 = m.read(0x8123); wait(m, 500000); const st = m.saveState(); const mid = m.read(0x8123) ^ m.read(0x8123); wait(m, 600000);
  const erased = m.read(0x8123); m.write(0xde00, 0);
  check('EasyFlash: sector erase takes its time and leaves the other sectors', (b1 ^ b2) === 0x40 && mid === 0x40 && erased === 0xff && m.read(0x8000) === 0x11, [b1, b2, mid, erased].join());
  m.loadState(deserializeState(serializeState(st))); const again = m.read(0x8123) ^ m.read(0x8123); wait(m, 600000);
  check('EasyFlash: a snapshot keeps an erase going', again === 0x40 && m.read(0x8123) === 0xff);
  const n = machine(32); const ok = n.cart!.importSave(save); n.write(0xde02, 5); n.write(0xde00, 9);
  check('EasyFlash: the save file brings it back', ok && n.read(0x8123) === 0x5a && n.cart!.changes === 0 && n.cart!.exportSave().join() === save.join());
  check('cartridge saves: damaged or foreign files are refused', !n.cart!.importSave(save.slice(0, 5000)) && !n.cart!.importSave(new Uint8Array(20)) && n.read(0x8123) === 0x5a);

  const r = machine(32); r.applyConfig({ reuSize: 512 }); r.write(0xdf80, 0x4c); r.write(0xdf02, 0x60);
  check('EasyFlash RAM at $DF00 is there with an REU switched on', !!r.reu && r.read(0xdf80) === 0x4c && r.read(0xdf02) === 0x60 && r.peek(0xdf80) === 0x4c);

  const g = machine(60);
  const cs = 0x40, clk = 0x20, di = 0x10;
  const send = (v: number, bits: number) => { for (let i = bits - 1; i >= 0; i--) { const d = v >> i & 1 ? di : 0; g.write(0xde00, cs | d); g.write(0xde00, cs | d | clk); } g.write(0xde00, cs); };
  const op = (v: number, bits: number, data?: number) => { g.write(0xde00, 0); g.write(0xde00, cs); send(v, bits); if (data !== undefined) send(data, 16); g.write(0xde00, 0); g.write(0xde00, cs); const busy = g.read(0xde00) >> 7; wait(g, 3000); return [busy, g.read(0xde00) >> 7].join(''); };
  const get = (a: number, words = 1) => { g.write(0xde00, 0); g.write(0xde00, cs); send(0b110 << 10 | a, 13); const dummy = g.read(0xde00) >> 7; const r: number[] = []; for (let w = 0; w < words; w++) { let v = 0; for (let i = 0; i < 16; i++) { g.write(0xde00, cs | clk); g.write(0xde00, cs); v = v << 1 | g.read(0xde00) >> 7; } r.push(v); } g.write(0xde00, 0); return dummy ? [-1] : r; };
  op(0b101 << 10 | 5, 13, 0x1234); const locked = get(5)[0];
  op(0b10011 << 8, 13); const w = op(0b101 << 10 | 5, 13, 0x1234); op(0b101 << 10 | 6, 13, 0xabcd); const two = get(5, 2).join();
  op(0b111 << 10 | 5, 13); const er = get(5, 2).join(); op(0b10000 << 8, 13); op(0b101 << 10 | 6, 13, 0); const wds = get(6)[0];
  check('GMod2 EEPROM: write enable, write, read on, erase, busy', locked === 0xffff && w === '01' && two === '4660,43981' && er === '65535,43981' && wds === 0xabcd, [locked, w, two, er, wds].join(' | '));
  g.write(0xde00, 0); const rom0 = g.read(0x8000); const ram = g.ram[0xe555];
  const fl = (bank: number, a: number, v: number) => { g.write(0xde00, 0xc0 | bank); g.write(a, v); };
  fl(0, 0xe555, 0xaa); fl(0, 0xe2aa, 0x55); fl(0, 0xe555, 0xa0); fl(3, 0xe010, 0x42); g.write(0xde00, 3); const v3 = g.read(0x8010);
  check('GMod2: ROM at $8000 and flash writes at $E000, RAM untouched', rom0 === 0x11 && v3 === 0x42 && g.ram[0xe555] === ram, [rom0, v3].join());
  const g2 = machine(60); g2.cart!.importSave(g.cart!.exportSave()); g2.write(0xde00, 3);
  check('GMod2: the save file holds flash and EEPROM', g2.read(0x8010) === 0x42 && g2.cart!.exportSave().join() === g.cart!.exportSave().join() && !g2.cart!.importSave(save.slice(0, 8 + 6)));
  g.write(0xde00, 0x40); g.hardReset(); check('GMod2 starts its ROM after a reset', g.read(0x8000) === 0x11);
}

// ---- EasyFlash bank decoding: 1 MB wraps at 64 banks, bigger images use 128 / 256 (2 / 4 MB, as on the Ultimate)
{
  const crt = (banks: number[]): Uint8Array => {
    const out = new Uint8Array(0x40 + banks.length * 2 * 0x2010), dv = new DataView(out.buffer);
    const text = (p: number, s: string) => { for (let i = 0; i < s.length; i++) out[p + i] = s.charCodeAt(i); };
    text(0, 'C64 CARTRIDGE   '); dv.setUint32(0x10, 0x40); dv.setUint16(0x14, 0x100); dv.setUint16(0x16, 32); out[0x18] = 1;
    let p = 0x40;
    for (const b of banks) for (const addr of [0x8000, 0xa000]) {
      text(p, 'CHIP'); dv.setUint32(p + 4, 0x2010); dv.setUint16(p + 8, 2); dv.setUint16(p + 10, b); dv.setUint16(p + 12, addr); dv.setUint16(p + 14, 0x2000);
      out.fill(b, p + 16, p + 16 + 0x2000); out[p + 17] = addr >> 8; p += 0x2010;
    }
    return out;
  };
  const all = (n: number) => Array.from({ length: n }, (_, i) => i);
  const seen = (banks: number[]) => {
    const c = new C64();
    c.attachCartridge(Cartridge.parse(crt(banks)));
    c.write(0xde02, 7); // 16K mode
    return all(256).map((b) => {
      c.write(0xde00, b);
      return c.read(0x8001) === (c.read(0x8000) === 0xff && c.read(0xa001) === 0xff ? 0xff : 0x80) && c.read(0x8000) === c.read(0xa000) ? c.read(0x8000) : -1;
    });
  };
  const wraps = (n: number) => seen(all(n)).every((v, b) => v === b % n);
  check('EasyFlash: 1, 2 and 4 MB images bank through $DE00', wraps(64) && wraps(128) && wraps(256));
  const sparse = seen([0, 1, 200]);
  check('EasyFlash: a bank missing from the image reads $FF', sparse[1] === 1 && sparse[200] === 200 && sparse[2] === 0xff && sparse[72] === 0xff, [sparse[1], sparse[200], sparse[2], sparse[72]].join(' '));
}

// ---- web engine check (pure)
{
  const modern = { structuredClone: () => 0, OffscreenCanvas: function () {} };
  const wv = (v: number) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36 Edg/${v}.0.0.0`;
  const cur = engineInfo(wv(157), modern), old = engineInfo(wv(96), {}), mid = engineInfo(wv(124), modern);
  check('engine: current WebView2 is fine', !cur.old && cur.name === 'Microsoft Edge WebView2' && cur.chromium === 157, JSON.stringify(cur));
  check('engine: WebView2 96 is old (no structuredClone)', old.old && old.chromium === 96 && old.year === 2021 && old.missing.includes('structuredClone'), JSON.stringify(old));
  check('engine: WebView2 below the threshold is old', mid.old && mid.missing.length === 0, JSON.stringify(mid));
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  check('engine: old macOS WebKit is flagged by missing features', engineInfo(mac, {}).old && engineInfo(mac, {}).chromium === null && !engineInfo(mac, modern).old);
  check('engine: Chromium release years', chromiumYear(98) === 2022 && chromiumYear(120) === 2023 && chromiumYear(157) === 2026, `${chromiumYear(98)} ${chromiumYear(120)} ${chromiumYear(157)}`);
}

// ---- performance paths that must match the cycle-by-cycle models (pure)
{
  // VIA timers advanced in one go (the drive does this lazily) against clock() per cycle
  let seed = 7;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const ports = { readA: () => 0xff, readB: () => 0xff };
  let bad = '';
  for (let run = 0; run < 400 && !bad; run++) {
    const a = new VIA6522('A', ports), b = new VIA6522('B', ports);
    const setup = (v: VIA6522) => {
      v.write(0xb, [0, 0x40, 0x20, 0x60][run & 3]); // ACR: one-shot / free run, T2 timed / counting
      v.write(0xe, 0xff);
      v.write(0x4, run % 7); v.write(0x5, run % 3); // T1 latch + start
      v.write(0x8, run % 11); v.write(0x9, run % 2); // T2 start
    };
    setup(a); setup(b);
    const irqs: number[][] = [[], []];
    let t = 0;
    a.onIrq = (on) => { if (on) irqs[0].push(t); };
    b.onIrq = (on) => { if (on) irqs[1].push(t); };
    for (let step = 0; step < 60; step++) {
      // b jumps to its next flag (or a random distance), as the drive does; a clocks every cycle
      const n = Math.min(1 + rnd(3000), b.eventIn());
      for (let i = 0; i < n; i++) { t++; a.clock(); }
      b.advance(n);
      if (a.t1c !== b.t1c || a.t2c !== b.t2c || a.t1Armed !== b.t1Armed || a.t2Armed !== b.t2Armed || a.ifr !== b.ifr) {
        bad = `run ${run} step ${step}: t1 ${a.t1c}/${b.t1c} t2 ${a.t2c}/${b.t2c} armed ${a.t1Armed}/${b.t1Armed} ${a.t2Armed}/${b.t2Armed} ifr ${a.ifr}/${b.ifr}`;
        break;
      }
      // the program acknowledges the flags, and sometimes restarts a timer
      for (const v of [a, b]) v.write(0xd, 0x7f);
      const r = rnd(6), val = rnd(256);
      if (r === 0) { a.write(0x5, val & 3); b.write(0x5, val & 3); }
      if (r === 1) { a.write(0x9, val & 1); b.write(0x9, val & 1); }
    }
    if (!bad && irqs[0].join() !== irqs[1].join()) bad = `run ${run}: IRQ cycles ${irqs[0].slice(0, 6)} vs ${irqs[1].slice(0, 6)}`;
  }
  check('VIA advance(n) matches n cycles of clock()', !bad, bad);
}

// ---- frame capture: sprites that only moved (pure)
{
  const W = 40, H = 30, E = SPRITES_ONLY_KEY;
  const frame = (x: number, y: number, col = 2, notch = false) => {
    const f = new Uint8Array(W * H).fill(E);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) f[(y + r) * W + x + c] = col;
    if (notch) f[(y + 2) * W + x + 3] = E;
    f[(y + 1) * W + x + 1] = 1; // an eye, so the shape isn't symmetric
    return f;
  };
  check('moved-only: same sprite elsewhere', isMovedOnly(frame(3, 4), frame(20, 15), W, H, E));
  check('moved-only: shape change is kept', !isMovedOnly(frame(3, 4), frame(5, 4, 2, true), W, H, E));
  check('moved-only: colour change is kept', !isMovedOnly(frame(3, 4), frame(5, 4, 7), W, H, E));
  check('moved-only: unmoved change is kept', !isMovedOnly(frame(3, 4), frame(3, 4, 2, true), W, H, E));
  const pair = (dx: number) => { const f = frame(3, 4); const g = frame(20 + dx, 4); for (let i = 0; i < f.length; i++) if (g[i] !== E) f[i] = g[i]; return f; };
  check('moved-only: two sprites moving apart are kept', !isMovedOnly(pair(0), pair(4), W, H, E));
  check('moved-only: empty frames are not "moved"', !isMovedOnly(new Uint8Array(W * H).fill(E), new Uint8Array(W * H).fill(E), W, H, E));
  // auto-crop: two 6x5 blocks 2 px apart, and an L-shape whose box wraps a dot of another actor
  {
    const f = new Uint8Array(W * H).fill(E);
    const block = (x: number, y: number, col: number) => { for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) f[(y + r) * W + x + c] = col; };
    block(2, 2, 2); block(10, 2, 5); // gap of 2 empty columns (8, 9)
    const g1 = findActors(f, W, H, E, 1), g2 = findActors(f, W, H, E, 2), all = findActors(f, W, H, E, -1);
    check('auto-crop: 2 px apart isolates with gap 1', g1.length === 2 && g1[0].x === 2 && g1[0].w === 6 && g1[1].x === 10 && g1[1].pixels.every((v) => v === 5), JSON.stringify(g1.map(({ pixels, ...b }) => b)));
    check('auto-crop: 2 px apart joins with gap 2', g2.length === 1 && g2[0].w === 14 && g2[0].h === 5);
    check('auto-crop: off gives one crop', all.length === 1 && all[0].x === 2 && all[0].w === 14);
    // an L around (20..29, 15..24) and a dot inside its box but 3 px from it
    for (let i = 0; i < 10; i++) { f[15 * W + 20 + i] = 7; f[(15 + i) * W + 20] = 7; }
    f[22 * W + 27] = 1;
    const l = findActors(f, W, H, E, 1);
    const L = l.find((a) => a.x === 20)!;
    check('auto-crop: crop holds only its own actor', l.length === 4 && !!L && !L.pixels.includes(1), JSON.stringify(l.map(({ pixels, ...b }) => b)));
    // more than 8 specks are merged down to 8
    const g = new Uint8Array(W * H).fill(E);
    for (let i = 0; i < 12; i++) g[(i * 2) * W + (i * 3)] = 1;
    check('auto-crop: at most 8 actors', findActors(g, W, H, E, 0, 8).length === 8);
  }
  check('moved-only: works with a background colour', isMovedOnly(frame(3, 4).map((v) => (v === E ? 6 : v)), frame(9, 9).map((v) => (v === E ? 6 : v)), W, H, 6));
}

// ---- sprite editor helpers (pure)
{
  const d = new Uint8Array(64);
  setPixel(d, 0, 0, 2, false); setPixel(d, 23, 20, 2, false);
  check('sprite hires set/get', d[0] === 0x80 && d[62] === 0x01 && getPixel(d, 23, 20, false) === 2 && getPixel(d, 1, 0, false) === 0);
  const m = new Uint8Array(64);
  setPixel(m, 0, 0, 1, true); setPixel(m, 3, 0, 3, true); setPixel(m, 22, 1, 2, true);
  check('sprite multicolour set/get', m[0] === 0x70 && m[5] === 0x02 && getPixel(m, 2, 0, true) === 3 && getPixel(m, 23, 1, true) === 2, [...m.subarray(0, 6)].join(','));
  check('sprite decode/encode round trip', encodeSprite(decodeSprite(m, true), true).subarray(0, 63).every((v, i) => v === m[i]));
  const f = d.slice(); transformSprite(f, 'flipH', false);
  check('sprite flip H', f[2] === 0x01 && f[60] === 0x80, [...f].join(','));
  const mf = m.slice(); transformSprite(mf, 'flipH', true);
  check('sprite flip H multicolour keeps pairs', getPixel(mf, 22, 0, true) === 1 && getPixel(mf, 20, 0, true) === 3 && getPixel(mf, 0, 1, true) === 2);
  const sh = d.slice(); transformSprite(sh, 'right', false);
  check('sprite shift right wraps', sh[0] === 0x40 && getPixel(sh, 0, 20, false) === 2);
  const spd = writeSpd({ sprites: [{ data: d, mc: false, colour: 7 }, { data: m, mc: true, colour: 2 }], bg: 6, mc1: 11, mc2: 15 });
  const back = readSpd(spd);
  check('SpritePad write/read', back.sprites.length === 2 && back.bg === 6 && back.mc1 === 11 && back.mc2 === 15 && back.sprites[1].mc && back.sprites[1].colour === 2 && !back.sprites[0].mc && back.sprites[0].colour === 7 && back.sprites[1].data[0] === 0x70);
  const prg = new Uint8Array(2 + 128); prg[0] = 0x00; prg[1] = 0x20; prg[2] = 0xaa;
  const rf = readSpriteFile('x.prg', prg);
  check('sprite PRG import strips load address', rf.loadAddr === 0x2000 && rf.sprites.length === 2 && rf.sprites[0][0] === 0xaa);
  const asm = spritesToAsm([m], 0x2000, true, 'acme');
  check('sprite ACME source', asm.includes('!byte $70, $00, $00') && asm.includes('sprite_0:') && asm.includes('pointer $80'), asm.slice(0, 300));
  check('sprite KickAss source', spritesToAsm([d], 0x3000, false, 'kick').includes('.byte $80, $00, $00  // #.......'));
}

// ---- MCP link: register overrides, field names, sprite text grids, code detection
{
  const c = machine(false);
  runFrames(c, 120);
  // a loop that writes the border and sprite 0 colour every pass: LDA #2 / STA $D020 / LDA #5 / STA $D027 / JMP
  const prog = [0xa9, 0x02, 0x8d, 0x20, 0xd0, 0xa9, 0x05, 0x8d, 0x27, 0xd0, 0x4c, 0x00, 0xc0];
  c.ram.set(prog, 0xc000);
  const before = c.ram.slice(0xc000, 0xc000 + prog.length);
  c.codeMap = new Uint8Array(0x10000);
  c.cpu.pc = 0xc000;
  runFrames(c, 2);
  check('mcp: program sets the border', (c.vic.regs[0x20] & 15) === 2);
  c.setOverride(0xd020, 0x00, 0x0f);
  runFrames(c, 2);
  check('mcp: override wins over program writes', (c.vic.regs[0x20] & 15) === 0, `border ${c.vic.regs[0x20] & 15}`);
  check('mcp: override changes no RAM', c.ram.slice(0xc000, 0xc000 + prog.length).every((v, i) => v === before[i]));
  c.setOverride(0xd067, 0x0e, 0x0f); // mirror of $D027
  runFrames(c, 1);
  check('mcp: VIC mirrors share an override', (c.vic.regs[0x27] & 15) === 14);
  c.clearOverride();
  runFrames(c, 1);
  check('mcp: clearing gives the program its registers back', (c.vic.regs[0x20] & 15) === 2 && (c.vic.regs[0x27] & 15) === 5);
  // a SID waveform override keeps the gate bit the program writes
  c.setOverride(0xd404, 0x40, 0xf0);
  c.poke(0xd404, 0x21);
  check('mcp: SID waveform override keeps the gate', c.sid.regs[4] === 0x41, `$${c.sid.regs[4].toString(16)}`);
  c.clearOverride();
  const f = resolveField(c, 'voice2_pulse_width', 0x123);
  check('mcp: 12-bit field splits over two registers', JSON.stringify(f.sets) === JSON.stringify([{ addr: 0xd409, value: 0x23, mask: 0xff }, { addr: 0xd40a, value: 0x01, mask: 0x0f }]), JSON.stringify(f.sets));
  check('mcp: colour names', resolveField(c, 'sprite3_colour', 'Light Blue').sets[0].value === 14 && parseColour('dark grey') === 11 && parseColour('gray') === 12);
  let bad = false; try { resolveField(c, 'border', 'mauve'); } catch { bad = true; }
  check('mcp: unknown colour refused', bad);
  // writers: who stores to $D027, and the LDA #nn that feeds it
  const pcs = new Set<number>();
  c.traceWrites([0xd027], (_a, _v, pc) => pcs.add(pc));
  runFrames(c, 1);
  c.traceWrites(null);
  check('mcp: write trace finds the store', pcs.has(0xc007), [...pcs].map((p) => p.toString(16)).join(','));
  check('mcp: immediate load before the store', immediateSource(c, 0xc007) === 0xc005);
  check('mcp: code detected, operand bytes included', codeOverlap(c, 0xc006, 1).includes(0xc005) && codeOverlap(c, 0xc100, 16).length === 0);
  // sprite text round trip
  const d = new Uint8Array(64);
  setPixel(d, 0, 0, 2, false); setPixel(d, 23, 20, 2, false);
  const rows = spriteRows(d, false);
  check('mcp: sprite rows', rows.length === 21 && rows[0] === '#' + '.'.repeat(23) && rowsToSprite(rows, false, d).every((v, i) => v === d[i]));
  const m = new Uint8Array(64);
  setPixel(m, 4, 3, 3, true);
  check('mcp: multicolour sprite rows', spriteRows(m, true)[3] === '..3.........' && rowsToSprite(spriteRows(m, true), true, m).every((v, i) => v === m[i]));
}

async function testTextMonitor(): Promise<void> {
  const c = machine(false);
  const files = new Map<string, Uint8Array>([
    ['sample code.prg', Uint8Array.of(0x00, 0xc0, 0xea, 0x60)],
    ['bad.prg', Uint8Array.of(0x00)],
  ]);
  const m = new Monitor(c, {
    go() {}, stepInto() {}, stepOver() {}, stepOut() {}, reset() {},
    loadFile: async (path) => files.get(path)!,
    saveFile: async (path, data) => { files.set(path, data); },
    loadLabels: async () => 0,
  });
  await m.exec('bank ram');
  await m.exec('load "sample code.prg" 0');
  await m.exec('load "sample code.prg" 0 C:FFFE');
  await m.exec('save "relocated code.prg" 0 FFFE FFFF');
  await m.exec('bsave "range.bin" 0 FFFE FFFF');
  await m.exec('bload "range.bin" 0 FFFF');
  await m.exec('l "range.bin" C100');
  c.ram[0xc000] = 0; await m.exec('l "sample code.prg" 0');
  check('text monitor l "file" 0 loads the PRG at its header (VICE device 0)', c.ram[0xc000] === 0xea && c.ram[0xc001] === 0x60);
  const resolved = [resolvePath('D:\\games\\demo', 'part2.prg'), resolvePath('D:\\games\\demo', '..\\x.bin'),
    resolvePath('/home/a', 'b/c.prg'), resolvePath('D:\\games', 'C:\\abs.prg'), resolvePath('', 'plain.prg')];
  check('text monitor resolves relative file names against its folder', resolved.join('|') ===
    'D:\\games\\demo\\part2.prg|D:\\games\\x.bin|/home/a/b/c.prg|C:\\abs.prg|plain.prg', resolved.join('|'));
  const eq = (path: string, values: number[]) => files.get(path)?.join(',') === values.join(',');
  check('text monitor PRG load, relocation, and inclusive save', c.ram[0xc000] === 0xea &&
    c.ram[0xc001] === 0x60 && eq('relocated code.prg', [0xfe, 0xff, 0xea, 0x60]));
  check('text monitor raw save, wrapping load, and legacy command', eq('range.bin', [0xea, 0x60]) &&
    c.ram[0xffff] === 0xea && c.ram[0] === 0x60 && c.ram[0xc100] === 0xea);
  const invalid = await m.exec('load "bad.prg" 0');
  const badRange = await m.exec('f FFFE $nothex 12');
  check('text monitor rejects invalid files and ranges before writing', invalid.startsWith('ERROR') &&
    badRange.startsWith('ERROR') && c.ram[0xfffe] === 0xea);
  const notes = parseNotes('$0340 | possible lives\n0810: main loop\n$C000-$C002 table\nadd 12 more\ndead beef\n$0340 = also lives\n$1000-1001 pair');
  const w = notes.within;
  check('notes: address lines parsed, free text ignored', w.get(0x340) === 'possible lives / also lives' &&
    w.get(0x810) === 'main loop' && w.get(0xc002) === 'table' && !w.has(0xc003) && !w.has(0xadd) &&
    !w.has(0xdead) && w.get(0x1001) === 'pair' && w.size === 7 && notes.at.size === 4, [...w].map(([a, t]) => a.toString(16) + '=' + t).join(' '));
  check('notes: range note once at its start, used addresses inside it, both shown together',
    lineNote(notes, 0xc000) === 'table' && lineNote(notes, 0xc001) === undefined &&
    lineNote(notes, 0x2000, 0xc001) === '$C001: table' && lineNote(notes, 0xc000, 0x340) === 'table · $0340: possible lives / also lives',
    [lineNote(notes, 0xc000), lineNote(notes, 0xc001), lineNote(notes, 0x2000, 0xc001), lineNote(notes, 0xc000, 0x340)].join(' | '));
  check('notes: file names per program path', notesFileName() === 'untitled.txt' &&
    notesFileName('D:\\games\\My Game.prg') !== notesFileName('D:\\other\\My Game.prg') &&
    notesFileName('D:\\games\\My Game.prg').startsWith('My_Game.prg-'));
  c.ram.set([0xce, 0x40, 0x03], 0x2000);
  const noted = disassemblyRange((a) => c.ram[a], new Map(), 0x2000, 0x2000, 10, notes).lines[0];
  check('notes: comment on an instruction that uses the address', noted.endsWith('; $0340: possible lives / also lives') && noted.includes('DEC $0340'), noted);
  {
    const before = new Uint8Array(0x10000), now = new Uint8Array(0x10000);
    before[0x10] = 3; now[0x10] = 2;          // lives 3 -> 2
    before[0x20] = 0; now[0x20] = 0xff;       // byte wraps down
    before[0x30] = 5; now[0x30] = 9;          // up by 4
    before[0x40] = 0x00; before[0x41] = 0x01; now[0x40] = 0xff; now[0x41] = 0x00; // word $0100 -> $00FF
    const all = allAddresses(1);
    const dec1 = filterCandidates(now, before, all, 'decreased1', 1);
    const eq2 = filterCandidates(now, before, all, 'equals', 1, 2);
    const up4 = filterCandidates(now, before, all, 'increasedBy', 1, 4);
    const down = filterCandidates(now, before, all, 'decreased', 1);
    const wdec = filterCandidates(now, before, allAddresses(2), 'decreased1', 2);
    check('RAM search: byte, wrap, equals, by value, word', dec1.join() === '16,32,64,65' && eq2.join() === '16' &&
      up4.join() === '48' && down.join() === '16,32,64,65' && wdec.includes(0x40) && readValue(now, 0x40, 2) === 0xff &&
      allAddresses(2).length === 0xffff, [dec1, eq2, up4, down, wdec.slice(0, 4)].map((x) => x.join(',')).join(' / '));
  }
  {
    const n2 = parseNotes('$0340 .lives possible lives\n$C100-$C107 [words] .ptrs jump table\n$C108-$C10A [sprite]\n$C10B-$C10B [code]\n$0002 .zp_tmp');
    check('notes: labels and data tags', n2.labels.get(0x340) === 'lives' && n2.at.get(0x340) === 'possible lives' &&
      n2.labels.get(0xc100) === 'ptrs' && regionAt(n2, 0xc104)?.kind === 'words' && regionAt(n2, 0xc109)?.kind === 'sprite' &&
      regionAt(n2, 0xc10b) === undefined && n2.at.get(0xc100) === 'jump table' && !n2.at.has(0xc108) && n2.labels.get(2) === 'zp_tmp');
    // a little program: self-modifying store, branch, external label, data
    const prog = [0xa2, 0x00, 0xbd, 0x00, 0xc1, 0x8d, 0x0e, 0xc0, 0xce, 0x40, 0x03, 0xd0, 0xf3, 0xa5, 0x02, 0x0a, 0x60,
      0x00, 0x80, 0x34, 0x12];
    const m2 = new Uint8Array(0x10000); m2.set(prog, 0xc000); m2.set([1, 2, 3, 4, 5, 6, 7, 8, 0x18, 0x3c, 0x7e, 0xea], 0xc100);
    const src = exportSource((a) => m2[a], new Map([[0xc000, 'start']]), n2, 0xc000, 0xc014, 'kickass');
    check('source export: labels, self-modifying reference, externals', src.includes('start:') && src.includes('.label lives = $0340') &&
      src.includes('dec lives') && src.includes('sta L_C00D+1') && src.includes('bne start') && src.includes('lda zp_tmp') && src.includes('asl'), src);
    check('label files', viceLabels(new Map([[0x340, 'lives']])) === 'al C:0340 .lives\n' && kickLabels(new Map([[0x340, 'lda']])) === '.label lda_=$0340\n');
  }
  {
    const m3 = new Uint8Array(0x10000);
    m3.set([0xce, 0x40, 0x03, 0xbd, 0x00, 0x03, 0x20, 0x40, 0x03, 0x6c, 0x3f, 0x03, 0xad, 0x40, 0x03], 0x1000);
    const ran = new Uint8Array(0x10000); ran[0x1000] = ran[0x1003] = 1;
    const refs = findReferences((a) => m3[a], 0x340, ran);
    const at = (a: number) => refs.find((r) => r.from === a);
    check('references: kinds, indexed base, pointer high byte, ran first', refs[0].from === 0x1000 && refs[0].kind === 'modify' && refs[0].executed &&
      at(0x1003)?.offset === 0x40 && at(0x1006)?.kind === 'call' && at(0x1009)?.kind === 'pointer' && !at(0x1009)?.exact && at(0x100c)?.kind === 'read',
      refs.map((r) => `${r.from.toString(16)}:${r.kind}:${r.exact}:${r.executed}`).join(' '));
    const d1 = new Uint8Array(32), d2 = new Uint8Array(32); d2[3] = 1; d2[4] = 1; d2[9] = 1; d2[20] = 5;
    check('snapshot diff runs, joined gaps, skip', JSON.stringify(diffRuns(d1, d2)) === '[{"start":3,"end":4},{"start":9,"end":9},{"start":20,"end":20}]' &&
      diffRuns(d1, d2, 4).length === 2 && diffRuns(d1, d2, 0, (a) => a === 20).length === 2);
  }
  {
    const cf = machine(false);
    cf.ram.set([0xce, 0x40, 0x03, 0x4c, 0x00, 0xc0], 0xc000); // DEC $0340 : JMP $C000
    cf.ram[0x0340] = 3; cf.cpu.pc = 0xc000;
    cf.freezes.set(0x0340, 3);
    runFrames(cf, 2);
    const held = cf.ram[0x0340];
    cf.freezes.clear();
    const bp = cf.addBreakpoint('write', 0x0340, 0x0340, 'V==$10');
    let stop = '';
    try { runFrames(cf, 1); } catch (e) { stop = (e as Error).message; }
    const stoppedAt = cf.ram[0x0340];
    check('freeze holds a byte each frame; conditional write watchpoint stops on the value', held === 3 && stoppedAt === 0x10 && stop.includes('"value":16') &&
      C64.conditionError('V==0') === undefined && C64.conditionError('V==FF') === 'V==FF' && C64.conditionError('Q==1') === 'Q==1' &&
      C64.conditionError('A==$20 && RL>100') === undefined, `held ${held} stopped ${stoppedAt.toString(16)} hits ${bp.hits}`);
  }
  c.labels.set(0xffff, 'test_label');
  const listing = disassemblyRange((a) => c.ram[a], c.labels, 0xffff, 0);
  check('expanded disassembly crosses the address boundary with labels', listing.next === 1 &&
    listing.lines[0] === 'test_label:' && listing.lines[2].startsWith('.C:0000'));
}

// Native joysticks (macOS host) join the web view's gamepads in the first free
// slot; one the web view already offers is not added twice
{
  const xbox = { id: 'Xbox Wireless Controller', index: 0, connected: true, axes: [0, 0], buttons: [] } as unknown as Gamepad;
  const adapter = { id: 7, name: 'Retro Joystick Adapter', vendor: 0x16c0, product: 0x05e1, axes: [0, -1, 0, 0], buttons: [true] };
  const twin = { id: 8, name: 'Xbox Wireless Controller', vendor: 0x045e, product: 0x0b13, axes: [0, 0, 0, 0], buttons: [false] };
  const byIds = { id: 9, name: 'Pad', vendor: 0x054c, product: 0x09cc, axes: [0, 0, 0, 0], buttons: [false] };
  const merged = mergePads([xbox, null], [adapter, twin, byIds], 0);
  const m1 = merged[1] as Gamepad;
  const ok = merged.length === 3 && (merged[2] as Gamepad).id === 'Pad' && merged[0] === xbox && m1.id === 'Retro Joystick Adapter' && m1.index === 1 && m1.axes[1] === -1 && m1.buttons[0].pressed;
  const ids = mergePads([{ id: '54c-9cc-Wireless Controller', index: 0, connected: true, axes: [], buttons: [] } as unknown as Gamepad], [byIds], 0).length === 1;
  check('native joysticks merge into the gamepad list without duplicates', ok && ids, JSON.stringify(merged.map((p) => p?.id)));
}

async function testHarrier(): Promise<void> {
  const signature = '/USB0/Ultimate-Space-Harrier\0MOS48_TITLE1.REU\0SH_ASSETS.BIN';
  check('Harrier recognises both launchers by content only',
    harrierLauncher(Buffer.from(signature)) === 'direct' &&
    harrierLauncher(Buffer.from(signature + '\0Space Harrier DeskTop')) === 'desktop' &&
    harrierLauncher(Buffer.from('SPACE HARRIER\0SH_ASSETS.BIN')) === null);
  const source = new MemoryUciFs();
  const reu = new Uint8Array(16777216), bin = new Uint8Array(64);
  bin.set(Buffer.from('SHPACK03'));
  bin[40] = 52; bin[48] = 12;
  source.addFile('/mos48_title1.REU', reu);
  const missing = await harrierFiles(source);
  check('Harrier names the missing companion', typeof missing === 'string' && missing.includes('SH_ASSETS.BIN') && !missing.includes('MOS48'));
  source.addFile('/sh_assets.bin', bin);
  check('Harrier rejects mixed builds', typeof await harrierFiles(source) === 'string');
  reu.set(bin.subarray(0, 25), 0xc6000);
  source.addFile('/private.txt', new Uint8Array(1));
  const mounted = await harrierFiles(source);
  check('Harrier maps loose files without exposing the host folder',
    mounted instanceof MemoryUciFs && (await mounted.loadFile('/USB0/Ultimate-Space-Harrier/SH_ASSETS.BIN'))?.data === bin &&
    !await mounted.loadFile('/private.txt') && await harrierFiles(mounted) instanceof MemoryUciFs);
  bin[48]++;
  check('Harrier rejects a truncated title', typeof await harrierFiles(source) === 'string');
}

async function testUciDos(): Promise<void> {
  const c = machine(false);
  c.applyConfig({ reuSize: 512, uci: true });
  const fs = new MemoryUciFs();
  const payload = new Uint8Array(700).map((_, i) => (i * 7 + 3) & 0xff);
  fs.addFile('/sub/data.u64', payload);
  fs.homeDir = '/sub';
  c.uci.setFs(fs);

  const call = (bytes: number[]) => {
    const packets: { resp: number[]; stat: string }[] = [];
    for (const b of bytes) c.uci.write(0xdf1d, b);
    c.uci.write(0xdf1c, 0x01); // PUSH_CMD
    for (;;) {
      const st = c.uci.read(0xdf1c);
      const resp: number[] = [];
      const stat: number[] = [];
      while (c.uci.read(0xdf1c) & 0x80) resp.push(c.uci.read(0xdf1e));
      while (c.uci.read(0xdf1c) & 0x40) stat.push(c.uci.read(0xdf1f));
      packets.push({ resp, stat: String.fromCharCode(...stat) });
      c.uci.write(0xdf1c, 0x02); // DATA_ACC
      if ((st & 0x30) !== 0x30) break;
    }
    return packets;
  };
  const str = (s: string) => Array.from(s).map((ch) => ch.charCodeAt(0));

  // a settings file on the RAM disk: written with 2 bytes of filler (as on a real C64 Ultimate), then loaded
  const wrote: string[] = [];
  c.uci.setFs(new MemoryUciFs({ writeFile: async (p) => { wrote.push(p); } }));
  call([1, 0x02, 0x0a, ...str('/Temp/t.cfg')]);
  call([1, 0x05, 0, 0, ...str('[LED Strip Settings]\nFixed Color=Green\n')]);
  call([1, 0x03]);
  check('UCI: LOAD_CONFIG reads a settings file', call([4, 0x50, ...str('/Temp/t.cfg')])[0].stat === '00,OK' && c.uci.loadedSettings.get('LED Strip Settings/Fixed Color') === 'Green');
  check('UCI: LOAD_CONFIG without the file', call([4, 0x50, ...str('/Temp/none.cfg')])[0].stat.startsWith('88'));
  check('UCI: /Temp stays off the host\'s disk', wrote.length === 0, wrote.join());
  c.uci.setFs(fs);

  // GET_PATH, CD /, OPEN_DIR + READ_DIR multi-packet, CD sub, OPEN_FILE + LOAD_REU + READ_DATA (>512) + SAVE_REU
  const p0 = call([1, 0x12]);
  check('UCI DOS: initial cwd is homeDir', p0[0].stat === '00,OK' && String.fromCharCode(...p0[0].resp) === '/sub');
  check('UCI DOS: CD / and OPEN_DIR + READ_DIR',
    call([1, 0x11, 0x2f])[0].stat === '00,OK' &&
    call([1, 0x13])[0].stat === '00,OK' &&
    call([1, 0x14]).some((p) => p.resp[0] === 0x10 && String.fromCharCode(...p.resp.slice(1)) === 'sub'));

  check('UCI DOS: CD sub + OPEN_FILE + LOAD_REU',
    call([1, 0x11, ...str('sub')])[0].stat === '00,OK' &&
    call([1, 0x02, 0x01, ...str('data.u64')])[0].stat === '00,OK' &&
    call([1, 0x21, 0x00, 0x01, 0, 0, 100, 0, 0, 0]).some(p =>
      p.stat === '00,OK' && String.fromCharCode(...p.resp) === '$    64 BYTES LOADED TO REU $   100') &&
    c.reu!.ram[0x100] === payload[0] && c.reu!.ram[0x100 + 99] === payload[99]);

  // Seek back to 0 and READ_DATA 700 bytes -> 2 packets (512 + 188)
  call([1, 0x06, 0, 0, 0, 0]);
  const rd = call([1, 0x04, 700 & 0xff, 700 >> 8]);
  const rdAll = rd.flatMap((p) => p.resp);
  check('UCI DOS: READ_DATA splits >512 bytes across DATA_MORE packets',
    rd.length === 2 && rd[0].resp.length === 512 && rd[1].resp.length === 188 && rd[1].stat === '00,OK' &&
    rdAll.every((v, i) => v === payload[i]));
  call([1, 0x03]); // CLOSE_FILE

  // SAVE_REU writes back to file and persists on CLOSE_FILE
  call([1, 0x02, 0x0a, ...str('save.sta')]);
  call([1, 0x22, 0x00, 0x01, 0, 0, 64, 0, 0, 0]);
  call([1, 0x03]);
  const saved = fs.getFileSync('/sub/save.sta');
  check('UCI DOS: SAVE_REU writes file on close',
    saved !== null && saved !== 'unloaded' && saved.data.length === 64 && saved.data[0] === payload[0] && saved.data[63] === payload[63]);

  // Async host hook enters state=1 (BUSY) and transitions to state=2 once resolved
  const remote = new Uint8Array([9, 8, 7, 6]);
  const asyncFs = new MemoryUciFs({
    listDir: async () => [{ name: 'async.u64', isDir: false, size: 4 }],
    readFile: async (p) => (p === '/async.u64' ? remote : null),
  });
  c.uci.setFs(asyncFs);
  for (const b of [1, 0x02, 0x01, ...str('async.u64')]) c.uci.write(0xdf1d, b);
  c.uci.write(0xdf1c, 0x01);
  const busyState = c.uci.read(0xdf1c) & 0x30;
  await new Promise((r) => setTimeout(r, 20));
  const doneState = c.uci.read(0xdf1c) & 0x30;
  const openStat: number[] = [];
  while (c.uci.read(0xdf1c) & 0x40) openStat.push(c.uci.read(0xdf1f));
  c.uci.write(0xdf1c, 0x02);
  const rdAsync = call([1, 0x04, 4, 0]);
  check('UCI DOS: async host read sets BUSY then DATA_LAST',
    busyState === 0x10 && doneState === 0x20 && String.fromCharCode(...openStat) === '00,OK' && rdAsync[0].resp.join() === '9,8,7,6');

  // parseUltimateCfg
  const cfg = parseUltimateCfg('[C64 and Cartridge Settings]\nRAM Expansion Unit=Enabled\nREU Size=16 MB\nCommand Interface=Enabled\nMap Ultimate Audio $DF20-DFFF=Enabled\n[U64 Specific Settings]\nTurbo Control=U64 Turbo Registers\nSystem Mode=PAL\nMouse Mode=Mouse\n');
  check('parseUltimateCfg parses Ultimate 64 .cfg settings',
    cfg.machine.reuSize === 16384 && cfg.machine.uci === true && cfg.machine.ultimateAudio === true &&
    cfg.machine.turboControl === 'registers' && cfg.machine.video === 'PAL' && cfg.mousePort === 1);
  const timing = parseUltimateCfg('CPU Speed=48 MHz\nBadline Timing=Disabled\nTrue Drive Emulation=Disabled');
  check('session config can disable badline timing and use the virtual drive',
    timing.machine.turbo === 48 && timing.machine.badlines === false && timing.machine.trueDrive === false);
}

{
  // the debugger's code list: the instructions before an address, in known runs of KERNAL code
  const k = roms.kernal!, peek = (a: number) => (a >= 0xe000 ? k[a - 0xe000] : 0xea);
  let wrong = 0;
  for (const [s, e] of [[0xe5ca, 0xe632], [0xe716, 0xe8c9], [0xea31, 0xeb47], [0xf6bc, 0xf6ec], [0xfe47, 0xfe6e], [0xff48, 0xff58]]) {
    const at: number[] = [];
    for (let a = s; a < e; a += opLength(peek(a))) at.push(a);
    for (let i = 1; i < at.length; i++) for (let n = 1; n <= Math.min(8, i); n++) if (findPrevInstr(peek, at[i], n) !== at[i - n]) wrong++;
  }
  check('disassembly finds where earlier instructions start', wrong === 0, `${wrong} wrong`);
}

testTextMonitor().then(testUciDos).then(testHarrier).then(() => {
  if (process.argv.includes('--dump')) writeFileSync('screen.txt', '');
  console.log(failures ? `${failures} test(s) failed` : 'all tests passed');
  process.exit(failures ? 1 : 0);
}, (e) => {
  console.error(e);
  process.exit(1);
});
