// CRT cartridge images and bank switching mappers.

import { MpeHost } from './mpe/host';
import { isMpe, MpePackage } from './mpe/package';
import { Eeprom93C86, Flash040, SavePart, packSave, unpackSave } from './cartsave';

export interface CrtChip { type: number; bank: number; addr: number; data: Uint8Array }

export const CART_NAMES: Record<number, string> = {
  0: 'Normal cartridge', 1: 'Action Replay', 3: 'Final Cartridge III', 4: 'Simons BASIC', 5: 'Ocean type 1',
  7: 'Fun Play', 8: 'Super Games', 10: 'Epyx FastLoad', 15: 'C64 Game System / System 3', 17: 'Dinamic',
  19: 'Magic Desk / Domark / HES', 32: 'EasyFlash', 51: 'MACH 5', 60: 'GMod2',
};

/** Types whose bank switching is emulated; any other starts as a plain ROM and mostly won't run. */
const SUPPORTED = new Set([0, 1, 3, 5, 7, 8, 10, 15, 17, 19, 32, 60]);

export class Cartridge {
  name = '';
  hwType = 0;
  exrom = 1; // 1 = inactive (line high)
  game = 1;
  romlBanks: Uint8Array[] = [];
  romhBanks: Uint8Array[] = [];
  bank = 0;
  ram = new Uint8Array(256); // EasyFlash RAM at $DF00
  /** Epyx FastLoad capacitor timer */
  private epyxCycles = 0;
  /** EasyFlash: bank bits decoded. 64 banks (1 MB) on the real cartridge; a bigger image gets 128 or 256 (2 / 4 MB) like the Ultimate. */
  private efMask = 0x3f;
  /** Action Replay, Final Cartridge III: off the bus until the freeze button or a reset brings it back */
  disabled = false;
  /** the next reset leaves a freezer switched off, so a program starts as if it wasn't there */
  startOff = false;
  /** Action Replay: 8 KB of RAM, shown at $8000 and $DF00 instead of the ROM */
  private arRam = new Uint8Array(0x2000);
  private arReg = 0;
  /** Final Cartridge III: its register at $DFFF is hidden */
  private fcHidden = false;
  /** frozen by a Final Cartridge III: the VIC still sees the C64's memory */
  vicSeesRam = false;
  /** the cartridge pulls the NMI line */
  nmi = false;
  onNmi: (active: boolean) => void = () => {};
  /** the C64's RAM (Action Replay register value $22 puts it and the cartridge's on the bus together) */
  hostRam: Uint8Array | null = null;
  /** the flash chips at $8000 and $A000/$E000, and the EEPROM, of cartridges that can save */
  private flashLo: Flash040 | null = null;
  private flashHi: Flash040 | null = null;
  private eeprom: Eeprom93C86 | null = null;
  /** TeensyROM+ with a program for its ARM (.mpe) */
  mpe: MpeHost | null = null;
  /** clock() is needed every cycle */
  clocked = false;
  /** the C64's clock, in MHz */
  mhz: () => number = () => 0.985248;
  /** GMod2 with bits 6 and 7 set: writes from $8000 up go to the cartridge as in Ultimax mode, reads don't */
  flashWrite = false;
  /** the machine's cycle counter, for how long erasing and writing take */
  now: () => number = () => 0;
  /** a read that gave a chip's status or data line, which can differ on the next read */
  onStatusRead: () => void = () => {};
  /** called when EXROM/GAME change */
  onLinesChanged: () => void = () => {};

  static parse(data: Uint8Array): Cartridge {
    const sig = String.fromCharCode(...data.subarray(0, 16));
    if (!sig.startsWith('C64 CARTRIDGE')) throw new Error('Not a CRT file');
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const hdrLen = dv.getUint32(0x10);
    const c = new Cartridge();
    c.hwType = dv.getUint16(0x16);
    c.exrom = data[0x18] ? 1 : 0;
    c.game = data[0x19] ? 1 : 0;
    c.name = String.fromCharCode(...data.subarray(0x20, 0x40)).replace(/\0.*$/, '').trim();
    let p = hdrLen;
    while (p + 16 <= data.length) {
      if (String.fromCharCode(...data.subarray(p, p + 4)) !== 'CHIP') break;
      const len = dv.getUint32(p + 4);
      const bank = dv.getUint16(p + 0x0a);
      const addr = dv.getUint16(p + 0x0c);
      const size = dv.getUint16(p + 0x0e);
      const chip = data.slice(p + 0x10, p + 0x10 + size);
      if (addr === 0x8000) {
        c.romlBanks[bank] = pad(chip.subarray(0, 0x2000));
        if (size > 0x2000) c.romhBanks[bank] = pad(chip.subarray(0x2000));
      } else {
        c.romhBanks[bank] = pad(chip);
      }
      p += len;
    }
    c.clocked = c.hwType === 10;
    if (isMpe(data)) {
      const pkg = new MpePackage(data);
      c.name = pkg.title || c.name;
      c.mpe = new MpeHost(pkg, c.ram, () => c.now(), () => c.mhz());
      c.clocked = true;
    } else if (c.hwType === 32) {
      const banks = Math.max(c.romlBanks.length, c.romhBanks.length);
      c.efMask = banks > 128 ? 0xff : banks > 64 ? 0x7f : 0x3f;
      c.flashLo = new Flash040(c.romlBanks, c.efMask + 1, () => c.now());
      c.flashHi = new Flash040(c.romhBanks, c.efMask + 1, () => c.now());
    }
    if (c.hwType === 60) {
      c.flashLo = new Flash040(c.romlBanks, 64, () => c.now());
      c.eeprom = new Eeprom93C86(() => c.now());
    }
    return c;
  }

  /** Raw 8K/16K binary without header. */
  static fromBin(data: Uint8Array): Cartridge {
    const c = new Cartridge();
    c.romlBanks[0] = pad(data.subarray(0, 0x2000));
    if (data.length > 0x2000) { c.romhBanks[0] = pad(data.subarray(0x2000, 0x4000)); c.game = 0; }
    c.exrom = 0;
    c.name = 'Binary cartridge';
    return c;
  }

  get supported(): boolean { return SUPPORTED.has(this.hwType); }
  get typeName(): string { return this.mpe ? 'TeensyROM+' : CART_NAMES[this.hwType] ?? `Type ${this.hwType}`; }

  reset(): void {
    this.bank = 0;
    this.disabled = false;
    this.ram.fill(0);
    this.mpe?.reset();
    if (this.hwType === 32) { this.exrom = 1; this.game = 0; } // EasyFlash boots in Ultimax
    if (this.hwType === 10) { this.exrom = 0; this.game = 1; this.epyxCycles = 0; }
    if (this.hwType === 19 || this.hwType === 60) { this.exrom = 0; this.game = 1; }
    if (this.hwType === 1 || this.hwType === 3) {
      this.disabled = this.startOff;
      this.exrom = this.disabled ? 1 : 0; this.game = this.disabled || this.hwType === 1 ? 1 : 0;
      this.arReg = 0; this.fcHidden = this.disabled; this.vicSeesRam = false; this.nmi = false;
    }
    this.startOff = false;
    this.flashWrite = false;
    this.flashLo?.reset(); this.flashHi?.reset(); this.eeprom?.reset();
    this.onLinesChanged();
  }

  // ---- freezing
  get canFreeze(): boolean { return this.hwType === 1 || this.hwType === 3; }
  /** The freeze button's NMI is being taken: the cartridge comes in, in Ultimax mode, so the vector is its own. */
  freeze(): void {
    this.disabled = false;
    this.exrom = 1; this.game = 0;
    if (this.hwType === 1) { this.bank = 0; this.arReg = 0x23; } else { this.fcHidden = false; this.vicSeesRam = true; }
    this.onLinesChanged();
  }
  private setNmi(v: boolean): void { if (v !== this.nmi) { this.nmi = v; this.onNmi(v); } }
  private get arRamOn(): boolean { return this.hwType === 1 && !!(this.arReg & 0x20); }
  /** Action Replay's register, all of $DE00-$DEFF: GAME, EXROM (inverted), off, bank (2), RAM, end of freeze. */
  private writeAr(v: number): void {
    if (this.disabled) return;
    this.arReg = v;
    this.bank = v >> 3 & 3;
    const both = (v & 0x23) === 0x22; // a fault of the hardware: works as an 8K cartridge with both RAMs on the bus
    this.game = !both && v & 1 ? 0 : 1;
    this.exrom = !both && v & 2 ? 1 : 0;
    if (v & 4) this.disabled = true;
    this.onLinesChanged();
    if (v & 0x40) { this.nmi = false; this.onNmi(false); }
  }

  // ---- saving
  get canSave(): boolean { return !!this.flashLo; }
  /** goes up with every change to what the cartridge has stored */
  get changes(): number {
    this.flashLo?.settle(); this.flashHi?.settle();
    return (this.flashLo?.changes ?? 0) + (this.flashHi?.changes ?? 0) + (this.eeprom?.changes ?? 0);
  }
  /** Everything stored that isn't in the image, as a save file. */
  exportSave(): Uint8Array {
    const parts: SavePart[] = [];
    [this.flashLo, this.flashHi].forEach((f, kind) => { for (const s of [...f?.touched ?? []].sort((a, b) => a - b)) parts.push({ kind, index: s, data: f!.sector(s) }); });
    if (this.eeprom?.touched) parts.push({ kind: 2, index: 0, data: this.eeprom.data.slice() });
    return packSave(parts);
  }
  /** Put a save file's contents in; false (and nothing changed) when it isn't one for this cartridge. */
  importSave(d: Uint8Array): boolean {
    const parts = unpackSave(d), chips = [this.flashLo, this.flashHi];
    if (!parts || parts.some((p) => (p.kind === 2 ? !this.eeprom : p.index >= (chips[p.kind]?.sectorCount ?? 0)))) return false;
    for (const p of parts) if (p.kind === 2) this.eeprom!.load(p.data); else chips[p.kind]!.load(p.index, p.data);
    return true;
  }
  saveState(): any {
    return { bank: this.bank, exrom: this.exrom, game: this.game, ram: this.ram.slice(), flashWrite: this.flashWrite,
      ...(this.canFreeze ? { disabled: this.disabled, arRam: this.arRam.slice(), arReg: this.arReg, fcHidden: this.fcHidden, vicSeesRam: this.vicSeesRam, nmi: this.nmi } : {}),
      mpe: this.mpe?.saveState(), lo: this.flashLo?.saveState(), hi: this.flashHi?.saveState(), eeprom: this.eeprom?.saveState() };
  }
  loadState(s: any): void {
    this.bank = s.bank; this.exrom = s.exrom; this.game = s.game; this.ram.set(s.ram); this.flashWrite = !!s.flashWrite;
    if (this.canFreeze) {
      this.disabled = !!s.disabled; this.arReg = s.arReg ?? 0; this.fcHidden = !!s.fcHidden; this.vicSeesRam = !!s.vicSeesRam; this.nmi = !!s.nmi;
      if (s.arRam) this.arRam.set(s.arRam);
    }
    if (s.mpe) this.mpe?.loadState(s.mpe);
    this.flashLo?.loadState(s.lo); this.flashHi?.loadState(s.hi); this.eeprom?.loadState(s.eeprom);
  }

  /** What the CPU reads: a flash chip busy with a command answers with its status or ids. */
  cpuRoml(addr: number): number {
    if (this.flashLo && !this.flashLo.plain) { this.onStatusRead(); return this.flashLo.read(this.bank, addr & 0x1fff); }
    return this.readRoml(addr);
  }
  cpuRomh(addr: number): number {
    if (this.flashHi && !this.flashHi.plain) { this.onStatusRead(); return this.flashHi.read(this.bank, addr & 0x1fff); }
    return this.readRomh(addr);
  }
  /** Writes the cartridge port sees: $8000-$9FFF and $E000-$FFFF in Ultimax mode. */
  writeRom(addr: number, v: number): void {
    if (this.hwType === 1) { if (addr < 0xa000 && this.arRamOn) this.arRam[addr & 0x1fff] = v; return; }
    if (this.hwType === 60) { if (this.flashWrite && addr >= 0xe000) this.flashLo!.write(this.bank, addr & 0x1fff, v); return; }
    if (addr < 0xa000) this.flashLo?.write(this.bank, addr & 0x1fff, v);
    else if (addr >= 0xe000) this.flashHi?.write(this.bank, addr & 0x1fff, v);
  }

  readRoml(addr: number): number {
    if (this.hwType === 10) { this.epyxCycles = 512; if (this.exrom) { this.exrom = 0; this.onLinesChanged(); } }
    if (this.arRamOn) return this.arRam[addr & 0x1fff] | ((this.arReg & 0x23) === 0x22 && this.hostRam ? this.hostRam[addr] : 0);
    // an EasyFlash bank missing from the image is erased flash, not bank 0
    const b = this.romlBanks[this.bank] ?? (this.hwType === 32 ? undefined : this.romlBanks[0]);
    return b ? b[addr & 0x1fff] : 0xff;
  }
  readRomh(addr: number): number {
    // Ocean/Dinamic/System3: banks are 8K at $8000 only, but 16K Ocean carts mirror ROMH
    let b = this.romhBanks[this.bank] ?? (this.hwType === 32 ? undefined : this.romhBanks[0]);
    if ((this.hwType === 5 || this.hwType === 1) && !this.romhBanks[this.bank]) b = this.romlBanks[this.bank];
    return b ? b[addr & 0x1fff] : 0xff;
  }

  /** Called every cycle, when `clocked`. */
  clock(): void {
    if (this.mpe) { this.mpe.clock(); return; }
    if (this.hwType === 10 && this.epyxCycles > 0 && --this.epyxCycles === 0) {
      this.exrom = 1; this.onLinesChanged();
    }
  }

  readIO1(addr: number, bus = 0xff): number | undefined {
    // Action Replay doesn't look at read/write: a read puts what is on the bus into the register
    if (this.hwType === 1) { this.writeAr(bus); return undefined; }
    if (this.hwType === 3) return this.disabled ? undefined : this.romlBanks[this.bank]?.[0x1e00 | (addr & 0xff)];
    if (this.hwType === 10) { this.epyxCycles = 512; if (this.exrom) { this.exrom = 0; this.onLinesChanged(); } return undefined; }
    if (this.hwType === 15) { this.bank = addr & 0x3f; return undefined; }
    if (this.hwType === 17) { this.bank = addr & 0x0f; return undefined; }
    return undefined;
  }
  /** GMod2: the EEPROM's data line, on bit 7 of $DE00 while it is selected; the other bits are open. */
  readEeprom(bus: number): number | undefined {
    if (!this.eeprom || !this.exrom) return undefined;
    this.onStatusRead();
    return this.eeprom.dataOut << 7 | (bus & 0x7f);
  }
  /** Does this cartridge answer at $DFxx (IO2)? Then writes there are the cartridge's, not an REU's. */
  get usesIO2(): boolean { return (this.canFreeze && !this.disabled) || this.hwType === 8 || this.hwType === 10 || this.hwType === 32; }

  readIO2(addr: number): number | undefined {
    if (this.canFreeze) return this.disabled ? undefined : (this.arRamOn ? this.arRam : this.romlBanks[this.bank])?.[0x1f00 | (addr & 0xff)];
    if (this.hwType === 10) { const b = this.romlBanks[0]; return b ? b[0x1f00 | (addr & 0xff)] : undefined; }
    if (this.mpe) this.onStatusRead(); // it changes on its own
    if (this.hwType === 32) return this.ram[addr & 0xff];
    return undefined;
  }

  writeIO1(addr: number, v: number): void {
    switch (this.hwType) {
      case 1: this.writeAr(v); break;
      case 4: break;
      case 5: this.bank = v & 0x3f; break; // Ocean
      case 7: this.bank = ((v >> 3) & 7) | ((v & 1) << 3); break; // Fun Play
      case 15: this.bank = addr & 0x3f; break; // System 3
      case 19: // Magic Desk
        this.bank = v & 0x3f;
        { const ex = v & 0x80 ? 1 : 0; if (ex !== this.exrom) { this.exrom = ex; this.onLinesChanged(); } }
        break;
      case 32: // EasyFlash
        if (this.mpe && (addr & 2) === 0) this.mpe.bank(v); // a TeensyROM+ shows an .mpe's 16 KB in every bank
        else if ((addr & 2) === 0) this.bank = v & this.efMask;
        else {
          // bit2 M: GAME from bit0 (else boot jumper = asserted), bit1 X: EXROM asserted
          this.game = v & 4 ? (v & 1 ? 0 : 1) : 0;
          this.exrom = v & 2 ? 0 : 1;
          this.onLinesChanged();
        }
        break;
      case 60: { // GMod2: bits 0-5 bank, bit 6 disables ROM (EXROM high) and selects the EEPROM (clock bit 5, data in bit 4)
        this.eeprom?.lines(v >> 6 & 1, v >> 5 & 1, v >> 4 & 1);
        this.bank = v & 0x3f;
        const ex = v & 0x40 ? 1 : 0, fw = (v & 0xc0) === 0xc0;
        if (ex !== this.exrom || fw !== this.flashWrite) { this.exrom = ex; this.flashWrite = fw; this.onLinesChanged(); }
        break;
      }
    }
  }
  writeIO2(addr: number, v: number): void {
    if (this.hwType === 1) { if (this.arRamOn && !this.disabled) this.arRam[0x1f00 | (addr & 0xff)] = v; return; }
    if (this.hwType === 3) { // register at $DFFF: bank, EXROM, GAME and NMI lines, hide
      if ((addr & 0xff) !== 0xff || this.fcHidden) return;
      this.bank = v & (this.romlBanks.length > 4 ? 15 : 3);
      this.exrom = v >> 4 & 1; this.game = v >> 5 & 1;
      this.fcHidden = !!(v & 0x80); this.vicSeesRam = false;
      this.onLinesChanged();
      this.setNmi(!(v & 0x40));
      return;
    }
    if (this.hwType === 8) { // Super Games
      this.bank = v & 3;
      if (v & 4) { this.exrom = 1; this.game = 1; } else { this.exrom = 0; this.game = 0; }
      this.onLinesChanged();
    } else if (this.mpe) this.mpe.write(addr, v);
    else if (this.hwType === 32) this.ram[addr & 0xff] = v;
  }
}

function pad(b: Uint8Array): Uint8Array {
  const r = new Uint8Array(0x2000).fill(0xff);
  r.set(b.subarray(0, 0x2000));
  return r;
}
