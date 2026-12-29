// The C64 machine: memory map / PLA, bus timing, chip wiring, media,
// "Ultimate" extensions (REU, turbo, dual SID, command interface) and
// the debugger hooks.

import { CPU6510, CpuBus } from './cpu';
import { VICII, PAL, NTSC, VicMemory } from './vic';
import { SID, SidModel } from './sid';
import { CIA6526 } from './cia';
import { Drive1541, IecBus } from './drive1541';
import { Datasette } from './tape';
import { Cartridge } from './cartridge';
import { REU } from './reu';
import { KeyboardMatrix } from './keyboard';
import { D64, asciiToPetscii } from './d64';
import { UltimateCommandInterface } from './uci';
import { UltimateAudio, SAMPLER_REU_BASE } from './sampler';
import { VirtualDrive } from './vdrive';

export interface RomSet { basic: Uint8Array; kernal: Uint8Array; chargen: Uint8Array; dos1541?: Uint8Array }

export interface MachineConfig {
  video: 'PAL' | 'NTSC';
  sidModel: SidModel;
  /** second SID base address (0 = none), e.g. 0xd420, 0xd500, 0xde00, 0xdf00 */
  sid2Address: number;
  sid2Model: SidModel;
  /** REU size in KB (0 = none) */
  reuSize: number;
  /** CPU speed multiplier (Ultimate 64 turbo) */
  turbo: number;
  /** turbo: the CPU halts while the VIC holds BA low (badlines, sprite DMA); 1 MHz always does */
  badlines: boolean;
  /**
   * How programs can change the turbo, as the Ultimate's Turbo Control setting:
   * 'manual' only the settings ($D030/$D031 read $FF), 'registers' $D031,
   * 'enableBit' $D031 and the $D030 turbo enable bit,
   * 'c128' no Ultimate but a C128 in C64 mode: $D030 bit 0 is its 2 MHz mode
   * (only while `turbo` is 1: a faster setting is the Ultimate's turbo)
   */
  turboControl: TurboControl;
  trueDrive: boolean;
  driveEnabled: boolean;
  /** Ultimate command interface at $DF1C */
  uci: boolean;
  /** Ultimate Audio sample player at $DF20-$DFFF (the Ultimate's "Map Ultimate Audio $DF20-DFFF") */
  ultimateAudio: boolean;
  /** turbo: real SID chips in the Ultimate's sockets, so $D400-$D7FF runs at 1 MHz (its built-in UltiSID keeps up) */
  sidSocket: boolean;
  sampleRate: number;
}

export type TurboControl = 'manual' | 'registers' | 'enableBit' | 'c128';

/** MHz for each $D031 speed index (the Ultimate 64 Elite-II and C64 Ultimate table) */
export const TURBO_INDEX_MHZ = [1, 2, 3, 4, 6, 8, 10, 12, 14, 16, 20, 24, 32, 40, 48, 64];

/**
 * CPU cycles per phi2 on a C64 Ultimate / U64 Elite-II. 64 MHz gives 63 (measured);
 * 48 MHz gives 47 (from software that checks it on the real machine, not measured here).
 */
export function turboCyclesPerPhi2(mhz: number): number { return mhz === 48 || mhz === 64 ? mhz - 1 : mhz; }

export const DEFAULT_CONFIG: MachineConfig = {
  video: 'PAL', sidModel: '6581', sid2Address: 0, sid2Model: '8580', reuSize: 0, turbo: 1, badlines: false, turboControl: 'manual',
  trueDrive: true, driveEnabled: true, uci: false, ultimateAudio: false, sidSocket: false, sampleRate: 44100,
};

// memory map segment types
const M_RAM = 0, M_BASIC = 1, M_KERNAL = 2, M_CHAR = 3, M_IO = 4, M_ROML = 5, M_ROMH = 6, M_OPEN = 7;

export type StopReason =
  | { kind: 'breakpoint'; addr: number }
  | { kind: 'watch'; addr: number; write: boolean; value: number }
  | { kind: 'raster'; line: number }
  | { kind: 'step' }
  | { kind: 'jam'; addr: number }
  | { kind: 'drive-breakpoint'; addr: number }
  | { kind: 'irq' }
  | { kind: 'user' };

export const enum BP { EXEC = 1, READ = 2, WRITE = 4 }

export interface Breakpoint {
  id: number;
  kind: 'exec' | 'read' | 'write' | 'access' | 'raster';
  start: number;
  end: number;
  enabled: boolean;
  /** optional condition e.g. "A == $10" */
  condition?: string;
  temporary?: boolean;
  hits: number;
  /** a log point: called when reached, and the machine keeps running (EMUL8R BASIC's debug print) */
  log?: () => void;
}

/** For a tool that remembers bytes of RAM (drawing in the debugger): when they are no longer what it knew. */
export interface MemoryWatcher {
  onReset(): void;
  onStateSaved(state: object): void;
  onStateLoaded(state: object): void;
  /** a file was put straight into RAM, not by the CPU */
  onRamLoaded(addr: number, length: number): void;
}

export class C64 implements CpuBus, VicMemory {
  memoryWatcher: MemoryWatcher | null = null;
  config: MachineConfig = { ...DEFAULT_CONFIG };
  ram = new Uint8Array(0x10000);
  colorRam = new Uint8Array(0x400);
  basic = new Uint8Array(0x2000);
  kernal = new Uint8Array(0x2000);
  chargen = new Uint8Array(0x1000);
  hasRoms = false;

  cpu: CPU6510;
  vic: VICII;
  sid: SID;
  sid2: SID | null = null;
  cia1: CIA6526;
  cia2: CIA6526;
  iec = new IecBus();
  drive: Drive1541;
  tape = new Datasette();
  cart: Cartridge | null = null;
  reu: REU | null = null;
  /**
   * Ultimate hardware the running program has used since the last reset: set
   * up an REU transfer ($DF02-$DF0A), written the U64 turbo register ($D031),
   * or sent the command interface something ($DF1C/$DF1D). Set whether or not
   * that hardware is switched on, so the UI can say a program wants it.
   */
  ultimateUse = { reu: false, turbo: false, uci: false, audio: false };
  /** sampler channels whose start address was set in REU memory (how a program playing samples looks) */
  private samplerArmed = 0;
  uci = new UltimateCommandInterface();
  sampler = new UltimateAudio();
  keyboard = new KeyboardMatrix();
  /** joystick bits: 1 up, 2 down, 4 left, 8 right, 16 fire */
  joy1 = 0; joy2 = 0;
  /** second fire button (C64GS style) held on each port: it ties POTX to +5V, so $D419 reads $00 */
  joy1Button2 = false; joy2Button2 = false;
  /**
   * 1351 mouse (proportional mode): the control port it is plugged into (0 = none)
   * and its position counters. The SID's POTX/POTY read bits 1-6 of them while
   * CIA1 port A bits 6/7 select that port; its buttons arrive as joy bits.
   */
  mousePort = 0;
  mouseX = 0; mouseY = 0;
  /** a pair of paddles: the control port they're in (0 = none) and where each is turned (0-255) */
  paddlePort = 0;
  paddleA = 128; paddleB = 128;

  cycles = 0;
  /** debugger: sees every SID register write (chip 0 = $D400, 1 = second SID) */
  sidTap?: (chip: number, reg: number, v: number) => void;
  /** CPU cycles per phi2 cycle */
  private turbo = 1;
  /** the speed as labelled (MHz) */
  private turboMhz = 1;
  /** the CPU halts while BA is low */
  private baStall = true;
  // turbo registers: $D031 speed (MHz, -1 = settings) and badline timing
  // (null = settings), and the $D030 turbo enable bit
  private regMhz = -1;
  private regBadlines: boolean | null = null;
  private regTurboOn = true;
  /** a C128 in C64 mode: its VIC-IIe has $D02F (keyboard lines) and $D030 (bit 0: 2 MHz) */
  private viciie = false;
  private reg2f = 0; private reg30 = 0;
  /** the C128's 2 MHz mode is on: see fastAccess */
  private fast128 = false;
  /** 2 MHz was switched off: the next phi2 cycle still runs at that speed */
  private slowNext = false;
  /** 2 MHz: the VIC has no memory cycles of its own and takes in whatever the CPU has on the bus */
  private cpuBus = 0xff;
  private busMem: VicMemory = { vicRead: () => this.cpuBus, colorRam: this.colorRam, vicAbs: () => -1 };
  /** interrupt lines changed since the CPU last sampled them */
  private linesChanged = true;
  private turboSub = 0;
  /** turbo: CPU cycles a write to the CIAs or IO1/IO2 keeps the CPU waiting after its phi2 cycle */
  private busWriteHold = 0;
  private driveTarget = 0;
  private driveRatio = 1000000 / 985248;
  cpuPortDir = 0x2f;
  cpuPortData = 0x37;
  private readMap = new Uint8Array(16);
  private ultimax = false;
  /** Ultimax as the VIC sees it */
  private vicUltimax = false;
  /** the freeze button is down and its NMI hasn't been taken yet: frames left until it's let go */
  private freezeWait = 0;
  /** the program keeps the NMI line busy, so the freeze button did nothing */
  onFreezeBlocked: () => void = () => {};
  /** a GMod2 in flash mode takes writes from $8000 up */
  private cartWrites = false;
  private vicBankBase = 0;
  private vicCharRom = true;

  /** Fast virtual drive (KERNAL traps) disk image. */
  vdisk: D64 | null = null;
  vdiskName = '';

  // ---- debugger ----
  bpFlags = new Uint8Array(0x10000);
  breakpoints: Breakpoint[] = [];
  private nextBpId = 1;
  watchActive = false;
  private execBpActive = false;
  stop: StopReason | null = null;
  private heat = false;
  get heatEnabled(): boolean { return this.heat; }
  set heatEnabled(v: boolean) { this.heat = v; this.updateMemHooks(); }
  private updateMemHooks(): void { this.memHooks = this.heat || this.watchActive || !!this.writeTrace; this.updateFastRam(); }
  /** turbo speed, and neither BA nor a watchpoint has a say in a read from RAM */
  private fastRam = false;
  private updateFastRam(): void { this.fastRam = this.turbo > 1 && !this.fast128 && !this.baStall && !this.watchActive; }
  /** watchpoints or the heatmap need to see every memory access */
  private memHooks = false;
  /** CPU writes that changed something so far (and interrupt line changes); a loop without any can be skipped (see runFrame) */
  private writes = 0;
  /** CPU reads so far of something that may change by itself (I/O, cartridge, open bus), $D011/$D012 counted apart */
  private liveReads = 0;
  private rasterReads = 0;
  heatRead = new Uint8Array(0x10000);
  heatWrite = new Uint8Array(0x10000);
  heatExec = new Uint8Array(0x10000);
  historyEnabled = false;
  historySize = 4096;
  history = new Uint32Array(4096 * 3); // pc|op, a|x|y|s, p|cycle
  historyPos = 0;
  historyCount = 0;
  rasterBreakLines = new Set<number>();
  /** stop when any interrupt sequence begins */
  breakOnIrq = false;
  breakOnJam = true;
  labels = new Map<number, string>();

  // ---- autostart / typing ----
  private typeQueue: number[] = [];
  /** direct: debug start - jump to this address ('auto' = the BASIC SYS target or the load address) instead of typing RUN/SYS */
  autostart: { stage: string; prg?: Uint8Array; loadName?: string; seenBusy?: boolean; frames: number; direct?: DirectStart } | null = null;
  /** true while autostart wants warp speed (load in progress) */
  autostartWarp = false;
  frameCount = 0;
  onLog: (msg: string) => void = () => {};

  constructor() {
    this.cpu = new CPU6510(this);
    this.vic = new VICII(this);
    this.sid = new SID();
    this.cia1 = new CIA6526('CIA1', {
      readA: (out) => {
        // port A: keyboard columns (reverse scan) + joystick 2
        const rows = this.cia1.portBOut() & ~this.joy1 & 0xff;
        return out & this.keyboard.scanCols(rows) & ~this.joy2 & 0xff;
      },
      readB: (out) => {
        const cols = this.cia1.portAOut() & ~this.joy2 & 0xff;
        return out & this.keyboard.scanRows(cols) & ~this.joy1 & 0xff;
      },
    });
    this.cia2 = new CIA6526('CIA2', {
      readA: (out) => {
        let v = out & 0x3f;
        // with the 1541 switched off (fast virtual drive) nothing else is on the bus: no device
        // answers ATN, so the KERNAL says DEVICE NOT PRESENT instead of waiting for ever
        const drive = this.drive.enabled;
        if (!(drive ? this.iec.clk : this.iec.c64Clk)) v |= 0x40;
        if (!(drive ? this.iec.data : this.iec.c64Data)) v |= 0x80;
        return v;
      },
      readB: (out) => out,
      writeA: (out) => {
        this.iec.c64Atn = !!(out & 0x08);
        this.iec.c64Clk = !!(out & 0x10);
        this.iec.c64Data = !!(out & 0x20);
        this.drive.via1.setCA1(this.iec.atn);
        const bank = 3 - (out & 3);
        this.vicBankBase = bank << 14;
        this.vicCharRom = (bank & 1) === 0;
      },
    });
    this.cia1.onIrq = (a) => this.setIrq(2, a);
    this.cia2.onIrq = (a) => this.setNmi(1, a);
    this.vic.onIrq = (a) => this.setIrq(1, a);
    this.drive = new Drive1541(this.iec);
    this.tape.onPulse = () => this.cia1.flag();
    this.uci.machine = this;
    this.vdrive.disk = () => this.vdisk;
    this.vdrive.onWrite = () => { this.vdiskDirty = true; };
    this.vdrive.onLog = (m) => this.onLog(m);
    this.sampler.onIrq = (a) => this.setIrq(8, a);
    this.sampler.mem = (a) => {
      const reu = this.reu;
      return reu && a >= SAMPLER_REU_BASE ? reu.ram[(a - SAMPLER_REU_BASE) & reu.mask] : 0;
    };
    this.updateMap();
  }

  /** Test harness hook: VICE's debug cartridge, where test programs write their exit code to $D7FF. */
  debugCart: ((v: number) => void) | null = null;

  setIrq(bit: number, active: boolean): void {
    if (active) this.cpu.irqLines |= bit; else this.cpu.irqLines &= ~bit;
    this.linesChanged = true; this.writes++;
  }
  setNmi(bit: number, active: boolean): void {
    if (active) this.cpu.nmiLines |= bit; else this.cpu.nmiLines &= ~bit;
    this.linesChanged = true; this.writes++;
  }

  loadRoms(r: RomSet): void {
    this.basic.set(r.basic.subarray(0, 0x2000));
    this.kernal.set(r.kernal.subarray(0, 0x2000));
    this.chargen.set(r.chargen.subarray(0, 0x1000));
    if (r.dos1541) this.drive.loadRom(r.dos1541);
    this.hasRoms = true;
  }

  applyConfig(c: Partial<MachineConfig>): void {
    const prev = this.config;
    this.config = { ...this.config, ...c };
    const cfg = this.config;
    this.turboSub = 0;
    if (prev.turbo !== cfg.turbo || prev.badlines !== cfg.badlines || prev.turboControl !== cfg.turboControl) this.clearTurboRegs();
    else this.applySpeed();
    if (prev.video !== cfg.video || !this.vic.model) this.vic.setModel(cfg.video === 'PAL' ? PAL : NTSC);
    const clock = this.clockHz;
    this.sid.model = cfg.sidModel;
    this.sid.configure(clock, cfg.sampleRate);
    if (cfg.sid2Address) {
      if (!this.sid2) { this.sid2 = new SID(); this.sid2.lastClock = this.cycles; }
      this.sid2.model = cfg.sid2Model;
      this.sid2.configure(clock, cfg.sampleRate);
    } else this.sid2 = null;
    this.sampler.configure(clock, cfg.sampleRate);
    if (prev.ultimateAudio && !cfg.ultimateAudio) this.sampler.reset();
    if (cfg.reuSize) {
      if (!this.reu || this.reu.sizeKB !== cfg.reuSize) {
        this.reu = new REU(cfg.reuSize);
        this.reu.onIrq = (a) => this.setIrq(4, a);
      }
    } else this.reu = null;
    this.driveRatio = 1000000 / clock;
    const todPeriod = Math.round(clock / 10);
    this.cia1.todPeriod = todPeriod; this.cia2.todPeriod = todPeriod;
    this.drive.enabled = cfg.driveEnabled && cfg.trueDrive && this.drive.hasRom;
  }

  /** CPU speed and badline timing from the settings, as changed by the turbo registers */
  private applySpeed(): void {
    const cfg = this.config;
    this.viciie = cfg.turboControl === 'c128' && cfg.turbo === 1;
    this.fast128 = this.viciie && !!(this.reg30 & 1);
    this.vic.mem = this.fast128 ? this.busMem : this;
    if (this.viciie) {
      this.turbo = this.turboMhz = this.fast128 ? 2 : 1; this.baStall = !this.fast128; this.updateFastRam();
      if (this.turboSub >= this.turbo) this.turboSub = 0;
      return;
    }
    if (!this.regTurboOn) { this.turbo = this.turboMhz = 1; this.baStall = true; this.updateFastRam(); return; }
    this.turboMhz = Math.max(1, this.regMhz > 0 ? this.regMhz : cfg.turbo);
    this.turbo = turboCyclesPerPhi2(this.turboMhz);
    this.busWriteHold = Math.max(0, Math.floor(this.turboMhz * 0.21) - (this.turboMhz - this.turbo));
    const badlines = this.regBadlines ?? cfg.badlines;
    this.baStall = this.turbo === 1 && this.regBadlines === null ? true : badlines;
    this.updateFastRam();
    if (this.turboSub >= this.turbo) this.turboSub = 0;
  }

  private clearTurboRegs(): void {
    // With the Turbo Enable Bit the Ultimate comes out of reset at 1 MHz, like a
    // C128 with $D030 = 0: the KERNAL (and its disk routines) run at normal speed
    // until a program sets $D030 bit 0. The other modes start at the set speed.
    this.regMhz = -1; this.regBadlines = null; this.regTurboOn = this.config.turboControl !== 'enableBit';
    this.reg2f = this.reg30 = 0; this.slowNext = false;
    this.applySpeed();
  }

  /** Current CPU speed in MHz (the setting, or what a program set through $D030/$D031). */
  get cpuMhz(): number { return this.turboMhz; }
  /** Whether this is a C128 in C64 mode, whose programs can switch to 2 MHz with $D030. */
  get isC128(): boolean { return this.viciie; }
  /** Whether the CPU currently halts for badlines and sprite DMA. */
  get badlineStalls(): boolean { return this.baStall; }

  /** $D030/$D031 read, or -1 when the turbo control setting doesn't map that register. */
  private readTurboReg(addr: number): number {
    const mode = this.config.turboControl;
    if (addr === 0xd031) {
      if (mode === 'manual' || mode === 'c128') return -1;
      let idx = 0;
      while (idx < 15 && TURBO_INDEX_MHZ[idx + 1] <= this.turboMhz) idx++;
      return idx | (this.baStall ? 0 : 0x80);
    }
    if (mode !== 'enableBit') return -1;
    return 0xfe | (this.turbo > 1 ? 1 : 0);
  }

  /** $D02F/$D030 on a C128, or -1: unused bits read 1. ($D030 bit 1, the VIC-IIe's test mode, is only stored.) */
  private readViciie(addr: number): number {
    const reg = addr & 0x3f;
    return reg === 0x30 ? 0xfc | this.reg30 : reg === 0x2f ? 0xf8 | this.reg2f : -1;
  }

  private writeTurboReg(addr: number, v: number): boolean {
    const mode = this.config.turboControl;
    if (addr === 0xd031) {
      if (mode === 'manual' || mode === 'c128') return false;
      this.regMhz = TURBO_INDEX_MHZ[v & 15];
      this.regBadlines = !(v & 0x80);
    } else {
      if (mode !== 'enableBit') return false;
      this.regTurboOn = !!(v & 1);
    }
    this.applySpeed();
    return true;
  }

  /**
   * One CPU access in the C128's 2 MHz mode. The CPU gets both halves of every phi2
   * cycle, the VIC's as well, so badlines and sprites don't halt it. It is held to
   * 1 MHz (the first half is lost) for I/O, and in cycles 11-15 of each line, where
   * the VIC refreshes the memory. What it has on the bus is what the VIC shows, so
   * programs do this in the border. As VICE's x128 and the tests in its testprogs
   * that were compared with a real C128 (c128/2mhztest).
   */
  private fastAccess(addr: number, write: boolean, v: number): number {
    if (this.turboSub === 0) {
      const c = this.vic.cycle;
      if ((c >= 11 && c <= 15) || (addr >> 12 === 0xd && this.readMap[0xd] === M_IO)) this.turboSub = 1;
    }
    this.cycle();
    if (this.memHooks) {
      if (this.watchActive) { if (write) this.writes++; this.checkWatch(addr, write, v); }
      if (this.heat) (write ? this.heatWrite : this.heatRead)[addr] = 255;
      if (write && this.writeTrace && this.writeTrace.addrs[addr]) { this.writes++; this.writeTrace.hit(addr, v, this.cpu.lastPc); }
    }
    if (!write) v = this.readMem(addr);
    this.cpuBus = v;
    if (this.turboSub === 0) {
      this.vic.cpuFetch(v, write && addr >> 10 === 0xd000 >> 10 && this.readMap[0xd] === M_IO ? v : 0xff);
      if (this.slowNext) { this.slowNext = false; this.applySpeed(); this.vic.restartBA(); }
    }
    return v;
  }

  get clockHz(): number { return this.config.video === 'PAL' ? 985248 : 1022727; }
  get fps(): number { return this.clockHz / (this.vic.model.cyclesPerLine * this.vic.model.lines); }

  hardReset(): void {
    // RAM power-on pattern (alternating $00/$FF blocks like real hardware)
    for (let i = 0; i < 0x10000; i++) this.ram[i] = (i & 0x40) ? 0xff : 0x00;
    for (let i = 0; i < 0x400; i++) this.colorRam[i] = (i * 7) & 0x0f;
    this.reset();
  }

  reset(): void {
    this.memoryWatcher?.onReset();
    this.codeMap?.fill(0);
    this.vdrive?.reset();
    this.ultimateUse = { reu: false, turbo: false, uci: false, audio: false };
    this.samplerArmed = 0;
    this.cpuPortDir = 0x2f; this.cpuPortData = 0x37;
    this.cia1.reset(); this.cia2.reset();
    this.cia2.ports.writeA!(this.cia2.portAOut());
    this.vic.reset();
    this.sid.reset(); this.sid2?.reset();
    this.reu?.reset();
    this.cart?.reset(); this.freezeWait = 0; this.cpu.onVector = null;
    this.uci.reset();
    this.sampler.reset();
    this.clearTurboRegs();
    this.cpu.irqLines = 0; this.cpu.nmiLines = 0; this.linesChanged = true;
    this.keyboard.clear();
    this.typeQueue = [];
    this.updateMap();
    this.cpu.reset();
    this.drive.reset();
    this.driveTarget = this.drive.clock;
    this.stop = null;
  }

  // ------------------------------------------------------------ memory map
  private updateMap(): void {
    const port = (this.cpuPortData | ~this.cpuPortDir) & 7;
    const loram = port & 1, hiram = port & 2, charen = port & 4;
    const exrom = this.cart ? this.cart.exrom : 1;
    const game = this.cart ? this.cart.game : 1;
    const m = this.readMap;
    m.fill(M_RAM);
    this.ultimax = !game && !!exrom;
    this.vicUltimax = this.ultimax && !this.cart!.vicSeesRam;
    this.cartWrites = !!this.cart?.flashWrite;
    if (this.ultimax) {
      for (let i = 1; i < 16; i++) m[i] = M_OPEN;
      m[8] = m[9] = M_ROML;
      m[0xd] = M_IO;
      m[0xe] = m[0xf] = M_ROMH;
      return;
    }
    if (!exrom && loram && hiram) m[8] = m[9] = M_ROML;
    if (!exrom && !game) { if (hiram) m[0xa] = m[0xb] = M_ROMH; }
    else if (loram && hiram) m[0xa] = m[0xb] = M_BASIC;
    if (hiram) m[0xe] = m[0xf] = M_KERNAL;
    if (loram || hiram) m[0xd] = charen ? M_IO : M_CHAR;
  }

  /** Cartridge EXROM/GAME changed */
  cartLinesChanged(): void { this.updateMap(); }

  attachCartridge(c: Cartridge | null): void {
    this.cart = c;
    if (c) { c.onLinesChanged = () => this.updateMap(); c.now = () => this.cycles; c.mhz = () => this.clockHz / 1e6; c.onStatusRead = () => { this.writes++; }; c.onNmi = (a) => this.setNmi(4, a); c.hostRam = this.ram; }
    this.freezeWait = 0; this.setNmi(4, false);
    this.updateMap();
  }

  /** The freeze button of an Action Replay or Final Cartridge III. False when no freezer is in. */
  freeze(): boolean {
    if (!this.cart?.canFreeze) return false;
    if (this.freezeWait || this.cart.nmi) return true;
    this.freezeWait = 3;
    this.setNmi(4, true);
    this.cpu.onVector = (vec) => {
      if (vec !== 0xfffa || !this.freezeWait) return;
      // the map changes only now: the program's last instruction and the stack writes see its own memory
      this.freezeWait = 0; this.cpu.onVector = null;
      if (this.cart) { this.cart.nmi = true; this.cart.freeze(); }
    };
    return true;
  }
  /** once a frame: an NMI that never comes (the line is held low by another source) is given up */
  private checkFreeze(): void {
    if (!this.freezeWait || --this.freezeWait) return;
    this.cpu.onVector = null;
    this.setNmi(4, false);
    this.onFreezeBlocked();
  }

  get kernalMapped(): boolean { return this.readMap[0xf] === M_KERNAL; }
  /**
   * Last frame: the 1541 motor ran while the CPU was mostly in KERNAL ROM, i.e. a
   * plain LOAD. Demo/game loaders run from RAM, often with music and effects going,
   * so auto warp keys off this rather than the motor alone.
   */
  kernalDiskLoad = false;
  private loadSamples = 0;
  private kernalLoadSamples = 0;

  // VIC memory interface
  vicAbs(addr: number): number {
    addr &= 0x3fff;
    if (!this.vicUltimax && this.vicCharRom && (addr & 0x3000) === 0x1000) return -1;
    return this.vicBankBase | addr;
  }
  vicRead(addr: number): number {
    addr &= 0x3fff;
    if (this.vicUltimax) {
      if ((addr & 0x3000) === 0x3000 && this.cart) return this.cart.readRomh(addr | 0x1000);
    } else if (this.vicCharRom && (addr & 0x3000) === 0x1000) {
      return this.chargen[addr & 0x0fff];
    }
    return this.ram[this.vicBankBase | addr];
  }

  // ---------------------------------------------------------------- timing
  /** Advance the whole machine by one phi2 cycle. */
  private cycle(): void {
    if (++this.turboSub < this.turbo) {
      // turbo cycles between phi2 cycles don't clock the chips, so the
      // interrupt lines only change when the CPU itself touches I/O; sampling
      // again with unchanged lines would give the same result
      // (turboSub < 0: a cycle from before that change, see passWait)
      if (this.linesChanged && this.turboSub > 0) { this.linesChanged = false; this.cpu.sampleInterrupts(); }
      return;
    }
    this.phi2();
  }

  /** The chips' part of a cycle. */
  private phi2(): void {
    this.turboSub = 0;
    this.cpu.sampleInterrupts();
    this.linesChanged = false;
    this.vic.clock();
    this.cia1.clock();
    this.cia2.clock();
    if (this.cart && this.cart.clocked) this.cart.clock();
    this.cycles++;
    if (this.drive.enabled) {
      this.driveTarget += this.driveRatio;
      // the CPU samples port inputs mid-cycle: drive writes from the second half of
      // this cycle are seen next cycle (fast 2-bit loaders rely on that half cycle)
      if (this.drive.clock < this.driveTarget - 0.5) this.drive.runTo(this.driveTarget - 0.5);
      if ((this.cycles & 63) === 0 && this.drive.motor) {
        this.loadSamples++;
        if (this.cpu.pc >= 0xe000 && this.kernalMapped) this.kernalLoadSamples++;
      }
    }
    if (this.tape.playing) {
      this.tape.motor = !(this.cpuPortData & this.cpuPortDir & 0x20);
      this.tape.clock(1);
    }
  }

  /**
   * Turbo: the CIAs and everything on the cartridge port (its ROM and IO1/IO2) sit
   * on the 1 MHz bus, so an access to them takes until the end of the phi2 cycle
   * (VIC, UltiSID and colour RAM answer at the turbo clock; a real SID in a socket
   * is on the 1 MHz bus too, see `sidSocket`). Measured on a C64 Ultimate, firmware
   * 1.2.1: the cartridge port and the SID sockets only take an access that comes in
   * the first half of the phi2 cycle, a later one waits for the next; the CIAs take
   * one at any point. A write to the CIAs or IO1/IO2 holds the CPU for another 0.21
   * phi2 cycle afterwards (`busWriteHold`). Stores to the RAM under a cartridge ROM,
   * and reads with the ROM banked out, run at full speed.
   */
  private busWait(): void { this.turboSub = this.turbo - 1; }
  private cartBusWait(write: boolean): void {
    if (this.turboSub * 2 > this.turboMhz) {
      do { this.turboSub = this.turbo - 1; this.cycle(); } while (!write && this.baStall && this.vic.ba);
    }
    this.turboSub = this.turbo - 1;
  }

  read(addr: number): number {
    // turbo: most reads are plain memory, and only the clock has to move
    if (this.fastRam && this.readMap[addr >> 12] === M_RAM && addr > 1) {
      if (++this.turboSub >= this.turbo) this.phi2();
      else if (this.linesChanged && this.turboSub > 0) { this.linesChanged = false; this.cpu.sampleInterrupts(); }
      if (this.heat) this.heatRead[addr] = 255;
      return this.ram[addr];
    }
    if (this.fast128) return this.fastAccess(addr, false, 0);
    // a read waits while BA is low; in turbo the rest of the phi2 cycle is lost too
    if (this.baStall && this.vic.ba) {
      this.turboSub = this.turbo - 1; this.cycle();
      // the CPU wants the IRQ state from the first waiting cycle (CLI / SEI timing)
      this.cpu.stalled = true; this.cpu.stallIrq = this.cpu.irqSampled;
      while (this.vic.ba) { this.turboSub = this.turbo - 1; this.cycle(); }
    }
    if (this.turbo > 1 && addr >= 0x8000) {
      const seg = this.readMap[addr >> 12];
      if (seg === M_ROML || seg === M_ROMH) this.cartBusWait(false);
      else if (seg === M_IO) {
        if (addr >= 0xdc00) { if (addr < 0xde00) this.busWait(); else this.cartBusWait(false); }
        else if (this.config.sidSocket && addr >= 0xd400 && addr < 0xd800) this.cartBusWait(false);
      }
    }
    this.cycle();
    if (this.memHooks) {
      if (this.watchActive) this.checkWatch(addr, false, 0);
      if (this.heat) this.heatRead[addr] = 255;
    }
    return this.readMem(addr);
  }

  write(addr: number, v: number): void {
    if (this.fast128) this.fastAccess(addr, true, v);
    else if (this.turbo > 1 && addr >= 0xd400 && addr < 0xe000 && this.readMap[0xd] === M_IO) {
      if (addr >= 0xdc00) { if (addr < 0xde00) this.busWait(); else this.cartBusWait(true); }
      else if (this.config.sidSocket && addr < 0xd800) this.cartBusWait(true);
      this.cycle();
      if (addr >= 0xdc00) this.turboSub = this.busWriteHold;
    } else this.cycle();
    if (this.memHooks && !this.fast128) {
      if (this.watchActive) { this.writes++; this.checkWatch(addr, true, v); }
      if (this.heat) this.heatWrite[addr] = 255;
      if (this.writeTrace && this.writeTrace.addrs[addr]) { this.writes++; this.writeTrace.hit(addr, v, this.cpu.lastPc); }
    }
    this.writeMem(addr, v);
    // REU $FF00 trigger: a command armed without bit 4 runs after the CPU's next
    // write to $FF00 (the write itself still lands), as on the 1700/1764/1750
    if (addr === 0xff00 && this.reu?.armed) { this.writes++; this.reuTransfer(); }
  }

  /** `peek`: the debugger is looking; a cartridge chip's status must not move on */
  private readMem(addr: number, peek = false): number {
    if (addr < 2) return addr === 0 ? this.cpuPortDir : this.readPort();
    switch (this.readMap[addr >> 12]) {
      case M_RAM: return this.ram[addr];
      case M_BASIC: return this.basic[addr & 0x1fff];
      case M_KERNAL: return this.kernal[addr & 0x1fff];
      case M_CHAR: return this.chargen[addr & 0x0fff];
      case M_IO: return this.readIO(addr);
      case M_ROML: this.liveReads++; return this.cart ? (peek ? this.cart.readRoml(addr) : this.cart.cpuRoml(addr)) : this.ram[addr];
      case M_ROMH: this.liveReads++; return this.cart ? (peek ? this.cart.readRomh(addr) : this.cart.cpuRomh(addr)) : this.ram[addr];
      default: this.liveReads++; return this.vic.lastBus;
    }
  }

  private readPort(): number {
    const sense = this.tape.senseLow ? 0 : 0x10;
    const inputs = 0x07 | sense;
    return ((this.cpuPortData & this.cpuPortDir) | (inputs & ~this.cpuPortDir)) & 0xff;
  }

  private writeMem(addr: number, v: number): void {
    const seg = this.readMap[addr >> 12];
    if (seg === M_RAM && !this.cartWrites && addr >= 2) {
      // storing what is there already (the same JSR again) changes nothing
      if (this.ram[addr] !== v) { this.writes++; this.ram[addr] = v; }
      return;
    }
    this.writes++;
    if (addr < 2) {
      if (addr === 0) this.cpuPortDir = v; else this.cpuPortData = v;
      this.ram[addr] = this.vic.lastBus; // writes to $00/$01 store the VIC's last fetched byte in RAM
      this.updateMap();
      this.tape.motor = !(this.cpuPortData & this.cpuPortDir & 0x20);
      return;
    }
    if (seg === M_IO) { this.writeIO(addr, v); return; }
    if (this.ultimax && seg !== M_RAM) { this.cart?.writeRom(addr, v); return; } // the cartridge's, or unmapped
    if (seg === M_ROML && this.cart!.hwType === 1) this.cart!.writeRom(addr, v); // reaches an Action Replay's RAM as well as the C64's
    if (this.cartWrites && addr >= 0x8000) { if (addr >> 12 === 0xd) this.writeIO(addr, v); else this.cart!.writeRom(addr, v); return; }
    this.ram[addr] = v;
  }

  private syncSid(): void {
    const d = this.cycles - this.sid.lastClock;
    if (d > 0) { this.sid.clock(d); this.sid.lastClock = this.cycles; }
    if (this.sid2) {
      const d2 = this.cycles - this.sid2.lastClock;
      if (d2 > 0) { this.sid2.clock(d2); this.sid2.lastClock = this.cycles; }
    }
    const d3 = this.cycles - this.sampler.lastClock;
    if (d3 > 0) { if (this.config.ultimateAudio) this.sampler.clock(d3); this.sampler.lastClock = this.cycles; }
  }

  /** Nothing in the cartridge port answers at $DExx/$DFxx: no cartridge, or a freezer that is switched off. */
  private get portFree(): boolean { return !this.cart || this.cart.disabled; }

  /** Ultimate Audio registers at this address? (only without a cartridge, like the UCI) */
  private isSampler(addr: number): boolean {
    return this.config.ultimateAudio && this.portFree && addr >= 0xdf20;
  }

  private isSid2(addr: number): boolean {
    return !!this.sid2 && (addr & 0xffe0) === this.config.sid2Address;
  }

  private readIO(addr: number): number {
    const page = addr >> 8;
    if (page === 0xd0 && ((addr & 0x3f) === 0x11 || (addr & 0x3f) === 0x12)) this.rasterReads++; else this.liveReads++;
    if (page <= 0xd3) {
      if (this.viciie) { const t = this.readViciie(addr); if (t >= 0) return t; }
      if (addr === 0xd030 || addr === 0xd031) { const t = this.readTurboReg(addr); if (t >= 0) return t; }
      return this.vic.read(addr);
    }
    if (page <= 0xd7) {
      this.syncSid();
      if (this.isSid2(addr)) return this.sid2!.read(addr);
      if ((addr & 0x1f) === 0x19 || (addr & 0x1f) === 0x1a) this.updatePots();
      return this.sid.read(addr);
    }
    if (page <= 0xdb) return (this.colorRam[addr & 0x3ff] & 0x0f) | (this.vic.lastBus & 0xf0);
    if (page === 0xdc) return this.cia1.read(addr);
    if (page === 0xdd) return this.cia2.read(addr);
    if (page === 0xde) {
      if (this.isSid2(addr)) { this.syncSid(); return this.sid2!.read(addr); }
      const v = this.cart?.readIO1(addr, this.vic.lastBus) ?? this.cart?.readEeprom(this.vic.lastBus);
      return v ?? this.vic.lastBus;
    }
    // $DFxx
    if (this.config.uci && this.portFree && addr >= 0xdf1c && addr <= 0xdf1f) {
      this.writes++; // reading the response queues consumes them, so a polling loop isn't idle
      return this.uci.read(addr);
    }
    if (this.isSid2(addr)) { this.syncSid(); return this.sid2!.read(addr); }
    // looking for Ultimate Audio: its version byte (EMUL8R BASIC checks these two before it plays a sample)
    if ((addr === 0xdf2b || addr === 0xdf3f) && this.portFree) this.ultimateUse.audio = true;
    if (this.isSampler(addr)) { this.syncSid(); return this.sampler.read(addr); }
    if (this.reu && !this.cart?.usesIO2) return this.reu.read(addr); // a cartridge that answers here comes before the REU, here and for writes
    const v = this.cart?.readIO2(addr);
    return v ?? this.vic.lastBus;
  }

  /** POTX/POTY of the first SID: the mouse, paddles or second fire button on the port CIA1 port A bits 6/7 select, else nothing ($FF). */
  private updatePots(): void {
    const sel = this.cia1.portAOut() >> 6 & 3; // bit 6 = port 1, bit 7 = port 2
    if (this.mousePort && sel & this.mousePort) {
      this.sid.potX = (this.mouseX & 0x3f) << 1;
      this.sid.potY = (this.mouseY & 0x3f) << 1;
    } else if (this.paddlePort && sel & this.paddlePort) {
      this.sid.potX = this.paddleA & 0xff;
      this.sid.potY = this.paddleB & 0xff;
    } else { this.sid.potX = 0xff; this.sid.potY = 0xff; }
    if ((sel & 1 && this.joy1Button2) || (sel & 2 && this.joy2Button2)) this.sid.potX = 0;
  }

  private writeIO(addr: number, v: number): void {
    if (this.ovActive) v = this.applyOverride(addr, v);
    const page = addr >> 8;
    if (page <= 0xd3) {
      if (this.viciie) {
        const reg = addr & 0x3f;
        if (reg === 0x2f) { this.reg2f = v & 7; return; }
        if (reg === 0x30) {
          // either way, the cycle after the write still runs at the old speed
          const was = this.fast128;
          this.reg30 = v & 3;
          this.slowNext = was && !(v & 1);
          if (!was && v & 1) { this.applySpeed(); this.turboSub = 1; }
          return;
        }
      }
      if (addr === 0xd030 || addr === 0xd031) {
        if (addr === 0xd031) this.ultimateUse.turbo = true;
        if (this.writeTurboReg(addr, v)) return;
      }
      // turbo: the write lands at the pixel of this phi2 cycle it was made in
      this.vic.patchFrom = this.turboSub ? 1 + ((this.turboSub * 8 / this.turbo) | 0) : 1;
      this.vic.write(addr, v);
      return;
    }
    if (page <= 0xd7) {
      if (addr === 0xd7ff && this.debugCart) this.debugCart(v);
      this.syncSid();
      const two = this.isSid2(addr);
      if (two) this.sid2!.write(addr, v); else this.sid.write(addr, v);
      if (this.sidTap) this.sidTap(two ? 1 : 0, addr & 0x1f, v);
      return;
    }
    if (page <= 0xdb) { this.colorRam[addr & 0x3ff] = v & 0x0f; return; }
    if (page === 0xdc) { this.cia1.write(addr, v); return; }
    if (page === 0xdd) {
      // an IEC line change takes effect at the end of this cycle: drive accesses
      // sampling before then (up to half a cycle on) must not see it yet
      if ((addr & 0x0d) === 0 && this.drive.enabled && this.drive.clock < this.driveTarget + 0.5) this.drive.runTo(this.driveTarget + 0.5);
      this.cia2.write(addr, v);
      return;
    }
    if (page === 0xde) {
      if (this.isSid2(addr)) { this.syncSid(); this.sid2!.write(addr, v); return; }
      this.cart?.writeIO1(addr, v);
      return;
    }
    if (addr <= 0xdf1d && !this.cart?.usesIO2) {
      if (addr >= 0xdf02 && addr <= 0xdf0a) this.ultimateUse.reu = true;
      else if (addr >= 0xdf1c) this.ultimateUse.uci = true;
    } else if (addr >= 0xdf20 && this.portFree && !this.isSid2(addr)) {
      // playing a sample: a channel's start address set in REU memory ($01xxxxxx), then its gate on
      const ch = 1 << ((addr >> 5) & 7), reg = addr & 0x1f;
      if (reg === 4) this.samplerArmed = v === 1 ? this.samplerArmed | ch : this.samplerArmed & ~ch;
      else if (reg === 0 && v & 1 && this.samplerArmed & ch) this.ultimateUse.audio = true;
    }
    if (this.config.uci && this.portFree && addr >= 0xdf1c && addr <= 0xdf1f) { this.uci.write(addr, v); return; }
    if (this.isSid2(addr)) { this.syncSid(); this.sid2!.write(addr, v); return; }
    if (this.isSampler(addr)) { this.syncSid(); this.sampler.write(addr, v); return; }
    if (this.reu && !this.cart?.usesIO2) {
      if (this.reu.write(addr, v)) this.reuTransfer();
      return;
    }
    this.cart?.writeIO2(addr, v);
  }

  private reuTransfer(): void {
    const reu = this.reu!;
    reu.execute(
      (a) => this.readMem(a),
      (a, val) => this.writeMem(a, val),
      () => { if (this.fast128) this.phi2(); else this.cycle(); }, // the C128's 2 MHz mode is the CPU's only
    );
  }

  // ---------------------------------------------------- debugger memory access
  /** Read without side effects, as the CPU currently sees memory. */
  peek(addr: number): number {
    addr &= 0xffff;
    if (addr < 2) return addr === 0 ? this.cpuPortDir : this.readPort();
    const seg = this.readMap[addr >> 12];
    if (seg === M_IO) {
      const page = addr >> 8;
      if (page <= 0xd3) {
        if (this.viciie) { const t = this.readViciie(addr); if (t >= 0) return t; }
        if (addr === 0xd030 || addr === 0xd031) { const t = this.readTurboReg(addr); if (t >= 0) return t; }
        return this.vic.peek(addr);
      }
      if (page <= 0xd7) return (this.isSid2(addr) ? this.sid2! : this.sid).regs[addr & 0x1f];
      if (page <= 0xdb) return this.colorRam[addr & 0x3ff] & 0x0f;
      if (page === 0xdc) return this.cia1.peek(addr);
      if (page === 0xdd) return this.cia2.peek(addr);
      if (page === 0xdf && this.isSampler(addr)) return this.sampler.read(addr);
      if (page === 0xdf && this.cart?.usesIO2) return this.cart.hwType === 32 ? this.cart.ram[addr & 0xff] : 0xff;
      if (page === 0xdf && this.reu) return this.reu.peek(addr);
      return 0xff;
    }
    return this.readMem(addr, true);
  }
  /** Write as the CPU would (including I/O) - used by the monitor. */
  poke(addr: number, v: number): void {
    addr &= 0xffff;
    const seg = this.readMap[addr >> 12];
    if (seg === M_IO || addr < 2) this.writeMem(addr, v & 0xff);
    else this.ram[addr] = v & 0xff;
  }

  /** Read a specific bank: 'cpu' | 'ram' | 'rom' | 'io' | 'drive' */
  peekBank(bank: string, addr: number): number {
    addr &= 0xffff;
    switch (bank) {
      case 'ram': return this.ram[addr];
      case 'rom':
        if (addr >= 0xa000 && addr < 0xc000) return this.basic[addr & 0x1fff];
        if (addr >= 0xe000) return this.kernal[addr & 0x1fff];
        if (addr >= 0xd000 && addr < 0xe000) return this.chargen[addr & 0x0fff];
        return this.ram[addr];
      case 'drive': return this.drive.peek(addr);
      case 'vic': return this.vicRead(addr);
      default: return this.peek(addr);
    }
  }
  pokeBank(bank: string, addr: number, v: number): void {
    if (bank === 'ram') this.ram[addr & 0xffff] = v & 0xff;
    else if (bank === 'drive') this.drive.poke(addr, v);
    else this.poke(addr, v);
  }

  // ------------------------------------------------------------ remote tweaks (MCP)
  /**
   * Instruction start addresses the CPU has executed since the last reset
   * (null = not recorded). Tells code from data before anything writes RAM.
   */
  codeMap: Uint8Array | null = null;

  /** Record which code writes the flagged addresses (see traceWrites). */
  private writeTrace: { addrs: Uint8Array; hit: (addr: number, v: number, pc: number) => void } | null = null;
  /** Call `hit` for every CPU write to one of `addrs`; null stops. */
  traceWrites(addrs: number[] | null, hit?: (addr: number, v: number, pc: number) => void): void {
    if (!addrs || !hit) this.writeTrace = null;
    else {
      const flags = new Uint8Array(0x10000);
      for (const a of addrs) flags[a & 0xffff] = 1;
      this.writeTrace = { addrs: flags, hit };
    }
    this.updateMemHooks();
  }

  /**
   * I/O register overrides: forced bits of VIC / SID registers. A CPU write
   * keeps its other bits, so the program runs exactly as before and nothing
   * in RAM changes; clearing one writes back what the program last wrote.
   * Keys: VIC $00-$3F, SID $400-$41F, second SID $500-$51F.
   */
  readonly overrides = new Map<number, { value: number; mask: number; program: number }>();
  private ovMask = new Uint8Array(0x600);
  private ovVal = new Uint8Array(0x600);
  private ovActive = false;

  /** Override key of an I/O address, or -1 if it can't be overridden. */
  overrideKey(addr: number): number {
    addr &= 0xffff;
    const page = addr >> 8;
    if (this.isSid2(addr)) return 0x500 | (addr & 0x1f);
    if (page >= 0xd0 && page <= 0xd3) return addr & 0x3f;
    if (page >= 0xd4 && page <= 0xd7) return 0x400 | (addr & 0x1f);
    return -1;
  }
  /** The I/O address of an override key. */
  overrideAddr(key: number): number {
    return key < 0x400 ? 0xd000 | key : key < 0x500 ? 0xd400 | (key & 0x1f) : this.config.sid2Address | (key & 0x1f);
  }
  private regAt(key: number): number {
    return key < 0x400 ? this.vic.regs[key] : key < 0x500 ? this.sid.regs[key & 0x1f] : this.sid2?.regs[key & 0x1f] ?? 0;
  }
  private applyOverride(addr: number, v: number): number {
    const k = this.overrideKey(addr);
    if (k < 0) return v;
    const m = this.ovMask[k];
    if (!m) return v;
    const o = this.overrides.get(k);
    if (o) o.program = v;
    return (v & ~m) | (this.ovVal[k] & m);
  }
  /** Force the `mask` bits of a VIC / SID register to `value`, at once and on every later write. */
  setOverride(addr: number, value: number, mask = 0xff): number {
    const k = this.overrideKey(addr);
    if (k < 0) throw new Error(`$${(addr & 0xffff).toString(16)} is not a VIC or SID register`);
    const old = this.overrides.get(k);
    const program = old ? old.program : this.regAt(k);
    this.overrides.set(k, { value: value & 0xff, mask: mask & 0xff, program });
    this.ovMask[k] = mask & 0xff; this.ovVal[k] = value & 0xff;
    this.ovActive = true;
    this.rewriteReg(k, program);
    return k;
  }
  /** Drop one override (by address) or all; the register gets back what the program last wrote. */
  clearOverride(addr?: number): void {
    const keys = addr === undefined ? [...this.overrides.keys()] : [this.overrideKey(addr)];
    for (const k of keys) {
      const o = this.overrides.get(k);
      if (!o) continue;
      this.overrides.delete(k);
      this.ovMask[k] = 0;
      this.rewriteReg(k, o.program);
    }
    this.ovActive = this.overrides.size > 0;
  }
  /** Rewrite a register (through the overrides) without clocking the CPU; skips registers where a write has side effects. */
  private rewriteReg(key: number, v: number): void {
    if (key === 0x12 || key === 0x19 || key === 0x1e || key === 0x1f) return; // raster compare, IRQ acknowledge, collisions
    if (key >= 0x400 && (key & 0x1f) >= 0x19) return; // SID read-only registers
    this.writeIO(this.overrideAddr(key), v);
    const o = this.overrides.get(key);
    if (o) o.program = v; // keep the program's own value, not the merged one
  }

  // ------------------------------------------------------------ breakpoints
  addBreakpoint(kind: Breakpoint['kind'], start: number, end = start, condition?: string, temporary = false): Breakpoint {
    const bp: Breakpoint = { id: this.nextBpId++, kind, start: start & 0xffff, end: end & 0xffff, enabled: true, condition, temporary, hits: 0 };
    this.breakpoints.push(bp);
    this.rebuildBpFlags();
    return bp;
  }
  removeBreakpoint(id: number): void {
    this.breakpoints = this.breakpoints.filter((b) => b.id !== id);
    this.rebuildBpFlags();
  }
  toggleExecBreakpoint(addr: number): void {
    const bp = this.breakpoints.find((b) => b.kind === 'exec' && b.start === addr && b.end === addr && !b.temporary && !b.log);
    if (bp) this.removeBreakpoint(bp.id); else this.addBreakpoint('exec', addr);
  }
  rebuildBpFlags(): void {
    this.bpFlags.fill(0);
    this.rasterBreakLines.clear();
    let watch = false;
    this.execBpActive = false;
    for (const b of this.breakpoints) {
      if (!b.enabled) continue;
      if (b.kind === 'raster') { this.rasterBreakLines.add(b.start); continue; }
      const flag = b.kind === 'exec' ? BP.EXEC : b.kind === 'read' ? BP.READ : b.kind === 'write' ? BP.WRITE : BP.READ | BP.WRITE;
      if (flag & (BP.READ | BP.WRITE)) watch = true;
      if (flag & BP.EXEC) this.execBpActive = true;
      for (let a = b.start; ; a = (a + 1) & 0xffff) { this.bpFlags[a] |= flag; if (a === b.end) break; }
    }
    this.watchActive = watch;
    this.updateMemHooks();
    this.vic.onLine = this.rasterBreakLines.size ? (line) => {
      if (this.rasterBreakLines.has(line) && !this.stop) this.stop = { kind: 'raster', line };
    } : null;
  }

  private checkWatch(addr: number, write: boolean, v: number): void {
    const f = this.bpFlags[addr];
    if (!(f & (write ? BP.WRITE : BP.READ))) return;
    for (const b of this.breakpoints) {
      if (!b.enabled || b.kind === 'exec' || b.kind === 'raster') continue;
      if (write && b.kind === 'read') continue;
      if (!write && b.kind === 'write') continue;
      if (!inRange(addr, b.start, b.end)) continue;
      if (b.condition && !this.evalCondition(b.condition, write ? v : this.peek(addr))) continue;
      b.hits++;
      this.stop = { kind: 'watch', addr, write, value: write ? v : this.peek(addr) };
      return;
    }
  }

  /**
   * Exec breakpoints at pc: true when one stops the machine (only when `canStop`). Log points run
   * every time the program gets here, but not again when an RTI comes back to the same place (an
   * interrupt taken just as the program got here: the check already ran then).
   */
  private checkExecBp(pc: number, canStop = true): boolean {
    const back = this.cpu.lastOpcode === 0x40 && !this.cpu.lastWasInterrupt;
    for (const b of this.breakpoints) {
      if (!b.enabled || b.kind !== 'exec' || !inRange(pc, b.start, b.end)) continue;
      if (b.log) {
        if (back || (b.condition && !this.evalCondition(b.condition, 0))) continue;
        b.hits++; b.log(); continue;
      }
      if (!canStop) continue;
      if (b.condition && !this.evalCondition(b.condition, 0)) continue;
      b.hits++;
      if (b.temporary) this.removeBreakpoint(b.id);
      return true;
    }
    return false;
  }

  /** the part of a condition evalCondition can't read (it treats those as true), or undefined if all is fine */
  static conditionError(cond: string): string | undefined {
    return cond.split('&&').map((p) => p.trim()).find((p) => !/^([A-Z]+|@\$?[0-9A-F]+)\s*(==|!=|<=|>=|<|>|=)\s*(\$[0-9A-F]+|%[01]+|\d+)$/i.test(p) ||
      !/^(A|X|Y|SP|S|P|RL|RASTER|CY|V|VALUE|PC|@.*)$/i.test(p.split(/[=!<>]/)[0].trim()));
  }

  /** Very small condition language: REG op VALUE [&& ...], REG in A X Y SP P RL(raster) CY(cycle) V(value) */
  evalCondition(cond: string, value: number): boolean {
    const regs: Record<string, number> = {
      A: this.cpu.a, X: this.cpu.x, Y: this.cpu.y, SP: this.cpu.s, S: this.cpu.s, P: this.cpu.p,
      RL: this.vic.beamLine, RASTER: this.vic.beamLine, CY: this.vic.cycle, V: value, VALUE: value, PC: this.cpu.pc,
    };
    return cond.split('&&').every((part) => {
      const m = part.trim().match(/^([A-Z]+|@\$?[0-9A-F]+)\s*(==|!=|<=|>=|<|>|=)\s*(\$?[0-9A-F]+|%[01]+|\d+)$/i);
      if (!m) return true;
      let lhs: number;
      const name = m[1].toUpperCase();
      if (name.startsWith('@')) lhs = this.peek(parseInt(name.replace(/[@$]/g, ''), 16));
      else lhs = regs[name] ?? 0;
      const r = m[3].startsWith('$') ? parseInt(m[3].slice(1), 16) : m[3].startsWith('%') ? parseInt(m[3].slice(1), 2) : parseInt(m[3], 10);
      switch (m[2]) {
        case '==': case '=': return lhs === r;
        case '!=': return lhs !== r;
        case '<': return lhs < r;
        case '>': return lhs > r;
        case '<=': return lhs <= r;
        case '>=': return lhs >= r;
      }
      return true;
    });
  }

  // ------------------------------------------------------------ execution
  private stepCount = 0; // >0: stop after N instructions
  stepOverTarget = -1;
  stepOutSp = -1;
  stepDrive = false;
  private trapMap = new Map<number, () => boolean>();
  /** 1 at trap addresses, so instructions skip the map lookup */
  private trapAt = new Uint8Array(0x10000);

  /** the instruction at pc comes next: into the history */
  private record(pc: number): void {
    const cpu = this.cpu, h = this.historyPos * 3, vic = this.vic;
    this.history[h] = (pc << 8) | (this.readMap[pc >> 12] === M_RAM && pc > 1 ? this.ram[pc] : this.peek(pc));
    this.history[h + 1] = (cpu.a << 24) | (cpu.x << 16) | (cpu.y << 8) | cpu.s;
    // cpu.p without its branches: this runs for every instruction
    const p = cpu.fn << 7 | cpu.fv << 6 | 0x30 | cpu.fd << 3 | cpu.fi << 2 | cpu.fz << 1 | cpu.fc;
    this.history[h + 2] = (p << 24) | (vic.beamLine << 12) | vic.cycle;
    if (++this.historyPos >= this.historySize) this.historyPos = 0;
    if (this.historyCount < this.historySize) this.historyCount++;
  }

  /** Execute a single instruction with all debug checks; sets `stop` when halted. */
  private execOne(): void {
    const cpu = this.cpu;
    const pc = cpu.pc;
    if (this.trapAt[pc] && this.kernalMapped) {
      const trap = this.trapMap.get(pc);
      if (trap && trap()) { this.writes++; return; }
    }
    if (this.historyEnabled) this.record(pc);
    if (this.heatEnabled) this.heatExec[pc] = 255;
    if (this.codeMap) this.codeMap[pc] = 1;
    cpu.step();
    if (cpu.lastWasInterrupt && this.breakOnIrq && !this.stop) this.stop = { kind: 'irq' };
    if (cpu.jammed && this.breakOnJam && !this.stop) { this.stop = { kind: 'jam', addr: cpu.pc }; return; }
    if (this.stepOutSp >= 0 && (cpu.lastOpcode === 0x60 || cpu.lastOpcode === 0x40) && !cpu.lastWasInterrupt && cpu.s > this.stepOutSp) {
      this.stepOutSp = -1; this.stop = { kind: 'step' };
    }
    if (this.stepCount > 0 && --this.stepCount === 0) this.stop = { kind: 'step' };
    if (this.drive.breakHit) { this.drive.breakHit = false; this.stop = { kind: 'drive-breakpoint', addr: this.drive.cpu.pc }; }
    if (this.bpFlags[cpu.pc] & BP.EXEC && this.checkExecBp(cpu.pc, !this.stop)) this.stop = { kind: 'breakpoint', addr: cpu.pc };
  }

  /** Run until the end of the current frame or a debugger stop. */
  runFrame(): StopReason | null {
    this.stop = null;
    this.writes++; // typed text, cheats or the debugger may have changed memory since the last frame
    const vic = this.vic;
    vic.frameReady = false;
    if (this.breakOnIrq || this.execBpActive || this.stepOutSp >= 0 || this.stepCount > 0) {
      // breakpoints or stepping: the same idle loop skipping as below, or a turbo
      // program waiting for its next frame runs every pass of its wait loop
      // (64 MHz: ~6x slower than real time); stepping still sees every instruction
      const cpu = this.cpu;
      while (!vic.frameReady) {
        const pc = cpu.pc;
        this.execOne();
        if (this.stop) return this.stop;
        if (this.turbo > 1 && cpu.pc <= pc && !cpu.lastWasInterrupt && this.idleLoopSkip
            && this.stepCount === 0 && this.stepOutSp < 0) { this.skipIdleLoop(); if (this.stop) return this.stop; }
      }
    } else {
      // execOne without the debugger features that are switched off; at high
      // turbo speeds the per-instruction checks cost as much as the instruction.
      // Passes skipped are identical, so the history keeps one of each
      const cpu = this.cpu, code = this.codeMap, history = this.historyEnabled, heat = this.heat ? this.heatExec : null;
      while (!vic.frameReady) {
        if (this.trapAt[cpu.pc] && this.kernalMapped) {
          const trap = this.trapMap.get(cpu.pc);
          if (trap && trap()) { this.writes++; if (this.stop) return this.stop; continue; }
        }
        const pc = cpu.pc;
        if (history) this.record(pc);
        if (heat) heat[pc] = 255;
        if (code) code[pc] = 1;
        cpu.step();
        if (cpu.jammed && this.breakOnJam && !this.stop) this.stop = { kind: 'jam', addr: cpu.pc };
        if (this.drive.breakHit) { this.drive.breakHit = false; this.stop ??= { kind: 'drive-breakpoint', addr: this.drive.cpu.pc }; }
        if (this.stop) return this.stop;
        if (this.turbo > 1 && cpu.pc <= pc && !cpu.lastWasInterrupt && this.idleLoopSkip) { this.skipIdleLoop(); if (this.stop) return this.stop; }
      }
    }
    this.endOfFrame();
    return null;
  }

  // Idle loop skipping. In turbo mode the chips only move every `turbo` CPU
  // cycles, so most programs spend much of a frame waiting for them. Skipped,
  // with the same result to the cycle:
  // - a loop that only looks at memory and the raster line (LDA $D012 / CMP /
  //   BNE): once a pass changed nothing, all passes are the same until the
  //   raster line steps or an interrupt line changes (passWait);
  // - a delay loop (DEX / BNE to the DEX): only the counter changes (delayLoop);
  // - a loop that polls other I/O: the same values on every pass until the next
  //   phi2 cycle, so once two passes in a row were the same and took the same
  //   number of cycles, the passes left before that cycle.
  /** off only to check that skipping changes nothing */
  idleLoopSkip = true;
  private loopPc = -1;
  private loopRegs = 0;
  private loopFlags = 0;
  private loopAt = 0;
  private loopLen = 0;
  private loopWrites = 0;
  private loopCycles = 0;
  private loopLive = 0;
  private loopRasterReads = 0;
  private loopRaster = 0;

  /** The CPU just jumped back, to cpu.pc. */
  private skipIdleLoop(): void {
    this.skipPasses();
    // the frame ended (or a raster breakpoint came) inside a pass: up to the end of that instruction, as without skipping
    if (this.vic.frameReady || this.stop) while (this.turboSub < 0) this.cpu.step();
  }

  private skipPasses(): void {
    const cpu = this.cpu;
    if (this.fast128) return; // a pass's length depends on where in the line it runs
    // JSR, RTS and JMP () to a lower address: a routine called in the loop (JSR GETIN / BEQ), not the loop's end
    if (cpu.lastOpcode === 0x20 || cpu.lastOpcode === 0x60 || cpu.lastOpcode === 0x6c) return;
    // an interrupt comes next, or passWait's last pass is still running
    if (cpu.nmiPending || (cpu.irqLines !== 0 && !cpu.fi) || this.turboSub < 0) return;
    if (cpu.lastOpcode === 0xd0 && cpu.pc === cpu.lastPc - 1) { this.delayLoop(); return; }
    const at = this.cycles * this.turbo + this.turboSub;
    const regs = (cpu.a << 24 | cpu.x << 16 | cpu.y << 8 | cpu.s) >>> 0;
    const flags = cpu.fc | cpu.fz << 1 | cpu.fi << 2 | cpu.fd << 3 | cpu.fv << 6 | cpu.fn << 7;
    const len = at - this.loopAt;
    if (cpu.pc === this.loopPc && regs === this.loopRegs && flags === this.loopFlags &&
        this.writes === this.loopWrites && !this.linesChanged) {
      const raster = this.rasterReads !== this.loopRasterReads;
      if (this.liveReads === this.loopLive && (!raster || this.vic.raster === this.loopRaster) && this.canPassWait()) {
        this.passWait(len, Infinity, raster);
      } else if (this.cycles === this.loopCycles && len === this.loopLen) {
        const passes = Math.floor((this.turbo - 1 - this.turboSub) / len);
        if (passes > 0) this.turboSub += passes * len;
      }
    } else {
      this.loopPc = cpu.pc; this.loopRegs = regs; this.loopFlags = flags;
      this.loopWrites = this.writes;
    }
    this.loopCycles = this.cycles;
    this.loopLive = this.liveReads; this.loopRasterReads = this.rasterReads; this.loopRaster = this.vic.raster;
    this.loopLen = len;
    this.loopAt = this.cycles * this.turbo + this.turboSub;
  }

  /** DEX, DEY, INX or INY and a BNE back to it, just taken: 5 cycles a pass. */
  private delayLoop(): void {
    const cpu = this.cpu, seg = this.readMap[cpu.pc >> 12];
    if (seg !== M_RAM && seg !== M_KERNAL && seg !== M_BASIC) return;
    if ((cpu.pc & 0xff) > 0xfc || this.linesChanged || !this.canPassWait()) return; // the branch crosses a page: 6 cycles
    const op = seg === M_RAM ? this.ram[cpu.pc] : this.readMem(cpu.pc);
    // the last pass is left to the CPU: its branch isn't taken
    if (op === 0xca) { cpu.x -= this.passWait(5, cpu.x - 1, false); cpu.fn = cpu.x >> 7; }
    else if (op === 0x88) { cpu.y -= this.passWait(5, cpu.y - 1, false); cpu.fn = cpu.y >> 7; }
    else if (op === 0xe8) { cpu.x += this.passWait(5, 255 - cpu.x, false); cpu.fn = cpu.x >> 7; }
    else if (op === 0xc8) { cpu.y += this.passWait(5, 255 - cpu.y, false); cpu.fn = cpu.y >> 7; }
  }

  /**
   * No interrupt is on its way and nothing makes a pass longer: the CPU can be left alone over
   * phi2 cycles. Not with breakpoints on instructions: a condition may ask for one of the passes.
   */
  private canPassWait(): boolean {
    const cpu = this.cpu, irq = cpu.irqLines !== 0;
    return !this.baStall && !this.execBpActive && !cpu.nmiPending && cpu.irqSampled === irq && (!irq || cpu.fi === 1) && !this.tape.playing;
  }

  /**
   * Run the chips over up to `max` passes of `len` CPU cycles that change nothing, and return
   * how many passes went by. Stops at the phi2 cycle that ends the frame or changes an interrupt
   * line, and with `raster` before the one that steps the raster line. A pass that such a cycle
   * falls into is not counted: turboSub goes below zero by the cycles it had run already, so the
   * CPU runs those again without the chips moving.
   */
  private passWait(len: number, max: number, raster: boolean): number {
    const turbo = this.turbo, vic = this.vic, budget = max * len;
    let run = 0, room = turbo - this.turboSub; // room: CPU cycles up to and with the next phi2 cycle
    if (budget < len) return 0;
    while (run + room <= budget && !(raster && vic.lineStepNext)) {
      this.phi2();
      run += room;
      room = turbo;
      if (this.linesChanged || vic.frameReady || this.stop || this.drive.breakHit) { room = 1; break; }
    }
    const passes = Math.min(max, Math.floor((run + room - 1) / len));
    this.turboSub += passes * len - run;
    return passes;
  }

  /** Run for at most `maxCycles` (used for stepping by raster line etc.) */
  runCycles(maxCycles: number): StopReason | null {
    this.stop = null;
    const end = this.cycles + maxCycles;
    this.vic.frameReady = false; // a frame finished by runFrame has had its endOfFrame
    while (this.cycles < end) {
      this.execOne();
      if (this.vic.frameReady) { this.vic.frameReady = false; this.endOfFrame(); }
      if (this.stop) return this.stop;
    }
    return null;
  }

  /**
   * phi2 cycles until the beam is next at `line`/`cycle` (cycle 1-based, as
   * vic.cycle); a whole frame when it is there now. runCycles() with this runs
   * to the first instruction boundary at or after that point.
   */
  cyclesToBeam(line: number, cycle: number): number {
    const m = this.vic.model, cpl = m.cyclesPerLine, total = cpl * m.lines;
    const now = this.vic.beamLine * cpl + this.vic.cycle - 1;
    const d = (line * cpl + cycle - 1 - now + total) % total;
    return d === 0 ? total : d;
  }

  stepInstruction(): StopReason | null {
    this.stepCount = 1;
    this.stop = null;
    while (!this.stop) {
      this.execOne();
      if (this.vic.frameReady) { this.vic.frameReady = false; this.endOfFrame(); }
    }
    this.stepCount = 0;
    return this.stop;
  }

  /** Step over JSR (and run whole subroutine). */
  stepOver(): StopReason | null {
    const op = this.peek(this.cpu.pc);
    if (op === 0x20) {
      const ret = (this.cpu.pc + 3) & 0xffff;
      this.addBreakpoint('exec', ret, ret, undefined, true);
      return null; // caller resumes running
    }
    return this.stepInstruction();
  }
  stepOut(): void { this.stepOutSp = this.cpu.s; }

  /** RAM bytes held at a value (debugger "freeze"): written back at the end of every frame */
  freezes = new Map<number, number>();

  private endOfFrame(): void {
    this.frameCount++;
    this.checkFreeze();
    if (this.freezes.size) for (const [a, v] of this.freezes) this.ram[a] = v;
    this.kernalDiskLoad = this.kernalLoadSamples * 2 > this.loadSamples;
    this.loadSamples = this.kernalLoadSamples = 0;
    this.syncSid();
    this.processTyping();
    this.processAutostart();
    if (this.heatEnabled) decayHeat(this.heatRead, this.heatWrite, this.heatExec);
  }

  // ---------------------------------------------------------------- typing
  /** Queue text to type through the KERNAL keyboard buffer (PETSCII). */
  typeText(text: string): void {
    for (const ch of text) {
      let c = ch.charCodeAt(0);
      if (ch === '\n') c = 13;
      else if (c >= 0x61 && c <= 0x7a) c -= 0x20;
      this.typeQueue.push(c & 0xff);
    }
  }
  typePetscii(codes: number[]): void { this.typeQueue.push(...codes); }

  private processTyping(): void {
    if (!this.typeQueue.length || !this.kernalMapped) return;
    const n = this.ram[0xc6];
    const max = Math.min(this.ram[0x289] || 10, 10);
    if (n >= max) return;
    let i = n;
    while (i < max && this.typeQueue.length) {
      this.ram[0x277 + i] = this.typeQueue.shift()!;
      i++;
      if (this.ram[0x277 + i - 1] === 13) break; // let the editor process each line
    }
    this.ram[0xc6] = i;
  }

  /** Is the KERNAL sitting in the "wait for key" loop of the screen editor? */
  get atReadyPrompt(): boolean {
    const pc = this.cpu.pc;
    return this.kernalMapped && pc >= 0xe5cd && pc <= 0xe5d5 && this.ram[0xc6] === 0 && this.typeQueue.length === 0;
  }

  private processAutostart(): void {
    const as = this.autostart;
    if (!as) return;
    as.frames++;
    if (as.frames > 50 * 600) { this.autostart = null; this.autostartWarp = false; return; } // give up after 10 minutes
    const ready = this.atReadyPrompt;
    if (!ready) as.seenBusy = true;
    switch (as.stage) {
      case 'boot':
        if (ready && as.frames > 10) {
          if (as.prg && as.direct !== undefined) {
            this.directStart(as.prg, as.direct);
            this.autostart = null; this.autostartWarp = false;
          } else if (as.prg) {
            this.injectPrg(as.prg, true);
            this.autostart = null; this.autostartWarp = false;
          } else if (this.tape.tap) {
            this.typeText('LOAD\n');
            this.tape.play();
            as.stage = 'loading'; as.seenBusy = false;
          } else {
            this.typeText(`LOAD"${as.loadName ?? '*'}",8,1\n`);
            as.stage = 'loading'; as.seenBusy = false;
          }
        }
        break;
      case 'loading':
        if (ready && as.seenBusy) {
          this.typeText('RUN\n');
          this.autostart = null; this.autostartWarp = false;
          // PLAY stays down, as on a real datasette: multi-part tapes (Mappy)
          // load the rest with their own turbo loader after RUN. The motor
          // ($01 bit 5) decides whether the tape moves.
        }
        break;
    }
  }

  /** Reset and automatically run a program / disk / tape. */
  startAutostart(prg?: Uint8Array, loadName?: string, direct?: DirectStart): void {
    this.hardReset();
    this.autostart = { stage: 'boot', prg, loadName, frames: 0, direct };
    this.autostartWarp = true;
  }

  /**
   * Debug start: load a PRG and jump straight to its code, typing nothing. Typing
   * SYS/RUN echoes into screen RAM ($0400) and the blinking cursor keeps writing
   * there, which clobbers programs or data loaded at the screen.
   * Called at the READY prompt. Returns the address jumped to (undefined if it fell back to RUN).
   */
  directStart(prg: Uint8Array, entry: DirectStart): number | undefined {
    // stop the cursor blink first, putting back the character under the cursor
    const ram = this.ram;
    ram[0xcc] = 1;
    if (ram[0xcf]) {
      const scr = ((ram[0xd1] | (ram[0xd2] << 8)) + ram[0xd3]) & 0xffff;
      ram[scr] = ram[0xce];
      ram[0xcf] = 0;
    }
    const load = this.injectPrg(prg, false);
    let pc = entry === 'auto' ? basicSysTarget(prg) ?? (load === 0x0801 ? undefined : load) : entry;
    if (pc === undefined) {
      this.onLog('Debug start: BASIC program without a SYS line - started with RUN instead');
      ram[0xcc] = 0;
      this.typeText('RUN\n');
      return undefined;
    }
    pc &= 0xffff;
    // as if called by SYS: an RTS from the program lands on BASIC's READY
    const cpu = this.cpu;
    const ret = 0xa474 - 1;
    ram[0x1ff] = ret >> 8; ram[0x1fe] = ret & 0xff;
    cpu.s = 0xfd;
    cpu.a = cpu.x = cpu.y = 0;
    cpu.p = (cpu.p & ~0x0c) | 0x20; // I and D clear
    cpu.pc = pc;
    this.onLog(`Debug start: jumped to $${pc.toString(16).padStart(4, '0')} (nothing typed)`);
    return pc;
  }

  /** Inject a PRG into memory; optionally RUN it. */
  injectPrg(prg: Uint8Array, run: boolean): number {
    const load = prg[0] | (prg[1] << 8);
    const data = prg.subarray(2);
    for (let i = 0; i < data.length; i++) this.ram[(load + i) & 0xffff] = data[i];
    this.memoryWatcher?.onRamLoaded(load, data.length);
    const end = (load + data.length) & 0xffff;
    if (load === 0x0801 || load === (this.ram[0x2b] | (this.ram[0x2c] << 8))) {
      // set BASIC pointers (VARTAB, ARYTAB, STREND)
      for (const zp of [0x2d, 0x2f, 0x31]) { this.ram[zp] = end & 0xff; this.ram[zp + 1] = end >> 8; }
      this.ram[0xae] = end & 0xff; this.ram[0xaf] = end >> 8;
      if (run) this.typeText('RUN\n');
    } else if (run) {
      // Self-starting loaders overwrite the BASIC idle vector ($0302); an
      // empty RETURN sends BASIC back to its main loop, which jumps through it.
      if (load <= 0x0302 && end > 0x0303) this.typeText('\n');
      else this.typeText(`SYS${load}\n`);
    }
    this.onLog(`Loaded PRG $${load.toString(16).padStart(4, '0')}-$${end.toString(16).padStart(4, '0')}`);
    return load;
  }

  // ------------------------------------------------------- virtual drive traps
  setVirtualDisk(d: D64 | null, name = ''): void {
    this.vdisk = d; this.vdiskName = name;
    this.updateTraps();
  }

  updateTraps(): void {
    this.trapMap.clear();
    this.trapAt.fill(0);
    const fastDrive = !this.drive.enabled;
    if (fastDrive) {
      this.trapMap.set(0xf4a5, () => this.trapLoad());
      this.trapMap.set(0xf5ed, () => this.trapSave());
      // drive 8 on the serial bus: the KERNAL's TALK/LISTEN/SECOND/TKSA/CIOUT/ACPTR/UNTLK/UNLSN
      // are answered by the virtual drive (vdrive.ts), so OPEN, GET#, INPUT#, PRINT#, CLOSE and the
      // command channel all work through the KERNAL's own code. Other devices go out on the bus.
      const bus = (fn: () => void) => () => { if (!this.vdrive.busy) return false; fn(); this.cpu.fc = 0; this.rts(); return true; };
      const address = (talk: boolean) => () => {
        if ((this.cpu.a & 0x1f) !== 8 || !this.vdisk) { if (this.vdrive.busy) { if (talk) this.vdrive.untalk(); else this.vdrive.unlisten(); } return false; }
        if (talk) this.vdrive.talk(); else this.vdrive.listen();
        this.cpu.fc = 0; this.rts(); return true;
      };
      this.trapMap.set(0xed09, address(true));
      this.trapMap.set(0xed0c, address(false));
      this.trapMap.set(0xedb9, bus(() => this.vdrive.second(this.cpu.a)));
      this.trapMap.set(0xedc7, bus(() => this.vdrive.tksa(this.cpu.a)));
      this.trapMap.set(0xeddd, bus(() => this.vdrive.ciout(this.cpu.a)));
      this.trapMap.set(0xedef, bus(() => this.vdrive.untalk()));
      this.trapMap.set(0xedfe, bus(() => this.vdrive.unlisten()));
      this.trapMap.set(0xee13, bus(() => {
        const [b, st] = this.vdrive.acptr();
        const cpu = this.cpu;
        cpu.a = b; cpu.fz = b === 0 ? 1 : 0; cpu.fn = b & 0x80 ? 1 : 0;
        this.ram[0x90] |= st;
      }));
    }
    for (const a of this.trapMap.keys()) this.trapAt[a] = 1;
  }

  private rts(): void {
    const cpu = this.cpu;
    cpu.s = (cpu.s + 1) & 0xff;
    let a = this.ram[0x100 | cpu.s];
    cpu.s = (cpu.s + 1) & 0xff;
    a |= this.ram[0x100 | cpu.s] << 8;
    cpu.pc = (a + 1) & 0xffff;
  }

  private fileName(): Uint8Array {
    const len = this.ram[0xb7];
    const ptr = this.ram[0xbb] | (this.ram[0xbc] << 8);
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) out[i] = this.peek((ptr + i) & 0xffff);
    return out;
  }

  /** the fast virtual drive's DOS (files, the command channel, its message) */
  readonly vdrive = new VirtualDrive();

  private trapLoad(): boolean {
    const dev = this.ram[0xba];
    if (dev < 8) return false;
    const cpu = this.cpu;
    const verify = cpu.a !== 0;
    this.ram[0x93] = cpu.a;
    this.ram[0x90] = 0;
    if (dev !== 8 || !this.vdisk) {
      this.ram[0x90] = 0x80;
      cpu.a = 5; cpu.fc = 1; this.rts(); return true; // DEVICE NOT PRESENT
    }
    let name = this.fileName();
    // strip "0:" drive prefix
    if (name.length > 2 && name[1] === 0x3a) name = name.subarray(2);
    let data: Uint8Array | null = null;
    if (name.length === 1 && name[0] === 0x24) data = this.vdisk.directoryListing();
    else {
      const e = this.vdisk.find(name);
      if (e) data = this.vdisk.readChain(e.track, e.sector);
    }
    if (!data || data.length < 2) {
      this.vdrive.setStatus('62,FILE NOT FOUND,00,00');
      cpu.a = 4; cpu.fc = 1; this.rts(); return true; // FILE NOT FOUND
    }
    this.vdrive.setStatus('00, OK,00,00');
    const sa = this.ram[0xb9];
    let addr = sa === 0 ? (this.ram[0xc3] | (this.ram[0xc4] << 8)) : (data[0] | (data[1] << 8));
    if (name.length === 1 && name[0] === 0x24 && sa === 0) addr = this.ram[0x2b] | (this.ram[0x2c] << 8);
    for (let i = 2; i < data.length; i++) {
      if (verify) { if (this.ram[addr] !== data[i]) this.ram[0x90] |= 0x10; }
      else this.ram[addr] = data[i];
      addr = (addr + 1) & 0xffff;
    }
    if (!verify) this.memoryWatcher?.onRamLoaded((addr - (data.length - 2)) & 0xffff, data.length - 2);
    this.ram[0x90] |= 0x40;
    this.ram[0xae] = addr & 0xff; this.ram[0xaf] = addr >> 8;
    cpu.x = addr & 0xff; cpu.y = addr >> 8;
    cpu.fc = 0; cpu.a = 0;
    this.rts();
    this.onLog(`Fast-loaded "${Array.from(name).map((c) => String.fromCharCode(c)).join('')}"`);
    return true;
  }

  private trapSave(): boolean {
    const dev = this.ram[0xba];
    if (dev < 8) return false;
    const cpu = this.cpu;
    if (dev !== 8 || !this.vdisk) { cpu.a = 5; cpu.fc = 1; this.rts(); return true; }
    let name = this.fileName();
    if (name.length > 2 && name[1] === 0x3a) name = name.subarray(2);
    if (name.length && name[0] === 0x40) name = name.subarray(1); // @ replace
    if (name.length > 1 && name[0] === 0x3a) name = name.subarray(1);
    // a 1541 refuses * and ? in a name to write (33, SYNTAX ERROR): nothing is saved
    if (name.some((b) => b === 0x2a || b === 0x3f)) {
      this.vdrive.setStatus('33,SYNTAX ERROR,00,00');
      cpu.fc = 0; cpu.a = 0; this.ram[0x90] = 0; this.rts();
      return true;
    }
    const start = this.ram[0xc1] | (this.ram[0xc2] << 8);
    const end = this.ram[0xae] | (this.ram[0xaf] << 8);
    const len = (end - start) & 0xffff;
    const data = new Uint8Array(len + 2);
    data[0] = start & 0xff; data[1] = start >> 8;
    for (let i = 0; i < len; i++) data[i + 2] = this.peek((start + i) & 0xffff);
    const err = this.vdisk.writeFile(name, data);
    this.vdrive.setStatus(err ? '72,DISK FULL,00,00' : '00, OK,00,00');
    cpu.fc = err ? 1 : 0; cpu.a = err ? 0x1c : 0;
    this.ram[0x90] = 0;
    this.vdiskDirty = !err;
    this.rts();
    return true;
  }
  vdiskDirty = false;

  // --------------------------------------------------------------- media
  insertDisk(data: Uint8Array, name: string): void {
    const isG64 = String.fromCharCode(...data.subarray(0, 8)) === 'GCR-1541';
    this.drive.insertDisk(data, name);
    this.vdisk = isG64 ? null : new D64(data.slice());
    this.vdiskName = name;
    this.vdiskDirty = false;
    this.updateTraps();
  }
  ejectDisk(): void {
    this.drive.ejectDisk();
    this.vdisk = null; this.vdiskName = '';
  }
  /** Current disk image contents (from the true drive if enabled). */
  currentDiskImage(): Uint8Array | null {
    if (this.drive.enabled && this.drive.disk) return this.drive.exportD64();
    return this.vdisk?.data ?? null;
  }

  pressRestore(down: boolean): void { this.setNmi(2, down); }

  /** Warp helpers: skip audio generation and (optionally) pixel output. */
  setFastForward(on: boolean, render = true): void {
    this.sid.fastForward = on;
    if (this.sid2) this.sid2.fastForward = on;
    this.sampler.fastForward = on;
    this.vic.skipRender = on && !render;
  }

  /** Pull samples from the SID(s), mixing stereo when a second SID is present, and the Ultimate Audio channels. */
  takeAudio(): { left: Float32Array; right: Float32Array } {
    this.syncSid();
    const a = this.sid.takeSamples();
    let left = a, right = a;
    if (this.sid2) {
      const b = this.sid2.takeSamples();
      const n = Math.min(a.length, b.length);
      left = a.subarray(0, n); right = b.subarray(0, n);
    }
    if (this.config.ultimateAudio) {
      if (left === right) right = left.slice();
      this.sampler.mixInto(left, right, left.length);
    }
    return { left, right };
  }

  // ---------------------------------------------------------------- state
  saveState(): any {
    const state = {
      version: 1,
      config: { ...this.config },
      ram: this.ram.slice(), colorRam: this.colorRam.slice(),
      cpu: this.cpu.getState(), cpuPortDir: this.cpuPortDir, cpuPortData: this.cpuPortData,
      cycles: this.cycles,
      vic: this.vic.saveState(), sid: this.sid.saveState(), sid2: this.sid2?.saveState(),
      cia1: this.cia1.saveState(), cia2: this.cia2.saveState(),
      drive: this.drive.enabled ? this.drive.saveState() : null,
      reu: this.reu ? { pages: this.reu.savePages() } : null,
      cart: this.cart ? this.cart.saveState() : null,
      tape: this.tape.saveState(),
      iec: { ...this.iec },
      turboRegs: { mhz: this.regMhz, badlines: this.regBadlines, on: this.regTurboOn, r2f: this.reg2f, r30: this.reg30, sub: this.fast128 ? this.turboSub : 0 },
      palette: this.uci.palette ? this.uci.palette.slice() : null,
      sampler: this.config.ultimateAudio ? this.sampler.saveState() : null,
      vdrive: this.vdrive.saveState(),
    };
    this.memoryWatcher?.onStateSaved(state);
    return state;
  }

  loadState(s: any): void {
    this.memoryWatcher?.onStateLoaded(s);
    this.applyConfig(s.config);
    this.ram.set(s.ram); this.colorRam.set(s.colorRam);
    this.cpu.setState(s.cpu); this.cpuPortDir = s.cpuPortDir; this.cpuPortData = s.cpuPortData;
    this.cycles = s.cycles;
    this.vic.loadState(s.vic);
    this.sid.loadState(s.sid); this.sid.lastClock = this.cycles;
    if (s.sid2 && this.sid2) { this.sid2.loadState(s.sid2); this.sid2.lastClock = this.cycles; }
    this.cpu.irqLines = 0; this.cpu.nmiLines = 0; this.linesChanged = true;
    this.cia1.loadState(s.cia1); this.cia2.loadState(s.cia2);
    this.cia2.ports.writeA!(this.cia2.portAOut());
    if (s.drive) { this.drive.loadState(s.drive); this.driveTarget = this.drive.clock; }
    if (s.reu && this.reu) this.reu.loadPages(s.reu.pages ?? s.reu.ram);
    if (s.sampler) this.sampler.loadState(s.sampler); else this.sampler.reset();
    this.vdrive.loadState(s.vdrive);
    this.sampler.lastClock = this.cycles;
    if (s.cart && this.cart) { this.cart.loadState(s.cart); if (this.cart.nmi) this.setNmi(4, true); }
    this.freezeWait = 0; this.cpu.onVector = null;
    this.tape.loadState(s.tape);
    Object.assign(this.iec, s.iec);
    const t = s.turboRegs ?? { mhz: -1, badlines: null, on: true };
    this.regMhz = t.mhz; this.regBadlines = t.badlines; this.regTurboOn = t.on;
    this.reg2f = t.r2f ?? 0; this.reg30 = t.r30 ?? 0; this.slowNext = false;
    // the runtime palette (Ultimate SET_PALETTE or the palette editor); older snapshots have none
    if ('palette' in s) this.uci.setPalette(s.palette ? Array.from(s.palette as number[]) : null);
    this.applySpeed();
    if (this.fast128) this.turboSub = t.sub ?? 0;
    this.updateMap();
  }
}

function inRange(a: number, s: number, e: number): boolean {
  return s <= e ? a >= s && a <= e : a >= s || a <= e;
}

function decayHeat(...arrs: Uint8Array[]): void {
  for (const arr of arrs) for (let i = 0; i < arr.length; i++) { const v = arr[i]; if (v) arr[i] = v > 8 ? v - 8 : 0; }
}

export { asciiToPetscii };

/** Where a debug start jumps: an address, or 'auto' (the BASIC SYS target, else the load address). */
export type DirectStart = number | 'auto';

/** The address in a BASIC upstart's first line (10 SYS 2061, SYS(4096)), if there is one. */
export function basicSysTarget(prg: Uint8Array): number | undefined {
  if (prg.length < 8 || prg[0] !== 0x01 || prg[1] !== 0x08) return undefined;
  const end = Math.min(prg.length, 6 + 80);
  let i = 6; // skip load address, next-line link and line number
  while (i < end && (prg[i] === 0x20 || prg[i] === 0x3a)) i++;
  if (prg[i] !== 0x9e) return undefined; // SYS token
  i++;
  while (i < end && (prg[i] === 0x20 || prg[i] === 0x28)) i++;
  let n = '';
  while (i < end && prg[i] >= 0x30 && prg[i] <= 0x39) n += String.fromCharCode(prg[i++]);
  const v = parseInt(n, 10);
  return n && v <= 0xffff ? v : undefined;
}
