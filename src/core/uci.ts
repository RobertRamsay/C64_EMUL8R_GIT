// Ultimate Command Interface ($DF1C-$DF1F) as found on the
// Ultimate-II+ / Ultimate 64. Supports identification commands, runtime palette
// commands of Ultimate 64 firmware 3.15 (control target $04):
//   $51 GET_PALETTE        -> 48 RGB bytes
//   $52 SET_PALETTE        + 48 RGB bytes (colour 0 R,G,B .. colour 15)
//   $53 SET_PALETTE_COLOR  + index r g b
//   $54 RESET_PALETTE      back to the palette chosen in the settings
// and Ultimate DOS targets ($01, $02): IDENTIFY, GET_TIME ($26), ECHO ($F0),
// and file/directory/REU commands ($02-$0C, $11-$16, $21-$22).
// Pure TypeScript, no Node / DOM.

import type { C64, MachineConfig } from './c64';

const enc = (s: string) => Array.from(s).map((c) => c.charCodeAt(0) & 0xff);
const dec = (b: number[]) => String.fromCharCode(...b).replace(/\0.*$/, '');
const u16le = (b: number[], o: number) => b[o] | (b[o + 1] << 8);
const u32le = (b: number[], o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export interface UciDirEntry {
  name: string;
  isDir: boolean;
  size?: number;
}

export interface UciHostHooks {
  listDir?: (dirPath: string) => Promise<UciDirEntry[] | null>;
  readFile?: (filePath: string) => Promise<Uint8Array | null>;
  writeFile?: (filePath: string, data: Uint8Array) => Promise<void>;
  deleteFile?: (filePath: string) => Promise<void>;
}

/** Normalize a POSIX-like virtual path, clamping '..' at '/'. */
export function normUciPath(cwd: string, rel: string): string {
  const raw = rel.startsWith('/') ? rel : (cwd === '/' ? '/' + rel : cwd + '/' + rel);
  const parts: string[] = [];
  for (const seg of raw.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}

function parentDir(p: string): string {
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

function baseName(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

/**
 * In-memory filesystem for Ultimate DOS targets ($01/$02), with optional lazy
 * host hooks so real folders (from Electron/Tauri) load on demand and persist saves.
 */
export class MemoryUciFs {
  homeDir = '/';
  private dirs = new Map<string, string>(); // lowerPath -> displayName (root '/' -> '')
  private files = new Map<string, { path: string; name: string; data: Uint8Array }>(); // lowerPath -> entry
  private loadedDirs = new Set<string>();
  private loadedFiles = new Set<string>();

  constructor(private hooks?: UciHostHooks) {
    this.dirs.set('/', '');
    if (!hooks?.listDir) this.loadedDirs.add('/');
  }

  private ensureDirs(dirPath: string): void {
    const n = normUciPath('/', dirPath);
    if (n === '/') return;
    const parts = n.slice(1).split('/');
    let cur = '';
    for (const seg of parts) {
      cur += '/' + seg;
      const key = cur.toLowerCase();
      if (!this.dirs.has(key)) this.dirs.set(key, seg);
    }
  }

  addDir(dirPath: string): void {
    this.ensureDirs(dirPath);
    if (!this.hooks?.listDir) this.loadedDirs.add(normUciPath('/', dirPath).toLowerCase());
  }

  addFile(filePath: string, data: Uint8Array): void {
    const n = normUciPath('/', filePath);
    if (n === '/') return;
    this.ensureDirs(parentDir(n));
    const key = n.toLowerCase();
    this.files.set(key, { path: n, name: baseName(n), data });
    this.loadedFiles.add(key);
  }

  putFile(filePath: string, data: Uint8Array, persist = true): void {
    const n = normUciPath('/', filePath);
    if (n === '/') return;
    this.ensureDirs(parentDir(n));
    const key = n.toLowerCase();
    const existing = this.files.get(key);
    const realPath = existing ? existing.path : n;
    this.files.set(key, { path: realPath, name: baseName(realPath), data });
    this.loadedFiles.add(key);
    // /Temp is the Ultimate's RAM disk: it never reaches a real folder
    if (persist && this.hooks?.writeFile && !key.startsWith('/temp/')) void this.hooks.writeFile(realPath, data).catch(() => {});
  }

  removeFile(filePath: string, persist = true): boolean {
    const key = normUciPath('/', filePath).toLowerCase();
    const entry = this.files.get(key);
    if (!entry) return false;
    this.files.delete(key);
    this.loadedFiles.delete(key);
    if (persist && this.hooks?.deleteFile) void this.hooks.deleteFile(entry.path).catch(() => {});
    return true;
  }

  renameFile(oldPath: string, newPath: string): boolean {
    const oldKey = normUciPath('/', oldPath).toLowerCase();
    const entry = this.files.get(oldKey);
    if (!entry) return false;
    this.files.delete(oldKey);
    this.loadedFiles.delete(oldKey);
    this.putFile(newPath, entry.data, true);
    if (this.hooks?.deleteFile) void this.hooks.deleteFile(entry.path).catch(() => {});
    return true;
  }

  /** Canonical display path for an existing dir, or null if not loaded/missing. */
  dirExistsSync(dirPath: string): 'yes' | 'no' | 'unloaded' {
    const n = normUciPath('/', dirPath);
    const key = n.toLowerCase();
    if (this.dirs.has(key)) return 'yes';
    if (!this.hooks?.listDir) return 'no';
    const pKey = parentDir(n).toLowerCase();
    return this.loadedDirs.has(pKey) ? 'no' : 'unloaded';
  }

  async ensureDirLoaded(dirPath: string): Promise<boolean> {
    const n = normUciPath('/', dirPath);
    const key = n.toLowerCase();
    if (!this.loadedDirs.has(key) && this.hooks?.listDir) {
      // Ensure parent chain is loaded first so real folder names are known
      if (n !== '/' && !this.dirs.has(key)) {
        await this.ensureDirLoaded(parentDir(n));
        if (!this.dirs.has(key)) return false;
      }
      const realDir = this.realPathOfDir(n);
      const list = await this.hooks.listDir(realDir);
      if (!list) return false;
      this.dirs.set(key, baseName(realDir));
      this.loadedDirs.add(key);
      for (const e of list) {
        const child = (realDir === '/' ? '/' : realDir + '/') + e.name;
        const cKey = child.toLowerCase();
        if (e.isDir) {
          if (!this.dirs.has(cKey)) this.dirs.set(cKey, e.name);
        } else if (!this.files.has(cKey)) {
          this.files.set(cKey, { path: child, name: e.name, data: new Uint8Array(0) });
        }
      }
    }
    return this.dirs.has(key);
  }

  private realPathOfDir(dirPath: string): string {
    const n = normUciPath('/', dirPath);
    if (n === '/') return '/';
    const parts = n.slice(1).split('/');
    let cur = '';
    for (const seg of parts) {
      cur += '/' + seg;
      const disp = this.dirs.get(cur.toLowerCase());
      if (disp) cur = parentDir(cur) === '/' ? '/' + disp : parentDir(cur) + '/' + disp;
    }
    return cur;
  }

  listDirSync(dirPath: string): UciDirEntry[] | null {
    const n = normUciPath('/', dirPath);
    const key = n.toLowerCase();
    if (!this.dirs.has(key)) return null;
    if (this.hooks?.listDir && !this.loadedDirs.has(key)) return null;
    const prefix = key === '/' ? '/' : key + '/';
    const out: UciDirEntry[] = [];
    for (const [dk, name] of this.dirs) {
      if (dk === '/' || !dk.startsWith(prefix)) continue;
      if (!dk.slice(prefix.length).includes('/')) out.push({ name, isDir: true });
    }
    for (const [fk, f] of this.files) {
      if (!fk.startsWith(prefix)) continue;
      if (!fk.slice(prefix.length).includes('/')) out.push({ name: f.name, isDir: false, size: f.data.length });
    }
    out.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })));
    return out;
  }

  getFileSync(filePath: string): { path: string; data: Uint8Array } | 'unloaded' | null {
    const n = normUciPath('/', filePath);
    const key = n.toLowerCase();
    const entry = this.files.get(key);
    if (!entry) {
      if (this.hooks?.readFile && !this.loadedDirs.has(parentDir(n).toLowerCase())) return 'unloaded';
      return null;
    }
    if (!this.loadedFiles.has(key) && this.hooks?.readFile) return 'unloaded';
    return { path: entry.path, data: entry.data };
  }

  async loadFile(filePath: string): Promise<{ path: string; data: Uint8Array } | null> {
    const n = normUciPath('/', filePath);
    const key = n.toLowerCase();
    if (!this.files.has(key) && this.hooks?.listDir) {
      await this.ensureDirLoaded(parentDir(n));
    }
    const entry = this.files.get(key);
    const realPath = entry ? entry.path : n;
    if (!this.loadedFiles.has(key) && this.hooks?.readFile) {
      const data = await this.hooks.readFile(realPath);
      if (data === null) return null;
      this.files.set(key, { path: realPath, name: baseName(realPath), data });
      this.loadedFiles.add(key);
    }
    const f = this.files.get(key);
    return f ? { path: f.path, data: f.data } : null;
  }
}

interface DosFile {
  path: string;
  data: Uint8Array;
  pos: number;
  flags: number;
  dirty: boolean;
}

interface DosTarget {
  cwd: string;
  openFile: DosFile | null;
  dirEntries: UciDirEntry[] | null;
}

interface UciPacket {
  resp: number[];
  stat: number[];
}

export interface UltimateCfgOverride {
  machine: Partial<Pick<MachineConfig, 'reuSize' | 'uci' | 'ultimateAudio' | 'turboControl' | 'turbo' | 'video' | 'badlines' | 'trueDrive'>>;
  mousePort?: 1 | 2;
}

const REU_CFG_SIZES_KB: Record<string, number> = {
  '128kb': 128, '256kb': 256, '512kb': 512, '1mb': 1024, '2mb': 2048, '4mb': 4096, '8mb': 8192, '16mb': 16384,
};

/** Parse an Ultimate 64 / C64 Ultimate `.cfg` file into temporary session overrides. */
export function parseUltimateCfg(text: string): UltimateCfgOverride {
  const machine: UltimateCfgOverride['machine'] = {};
  let mousePort: 1 | 2 | undefined;
  let reuEnabled: boolean | undefined;
  let reuSizeKB: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#') || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    const vlow = val.toLowerCase();
    if (key === 'ram expansion unit') reuEnabled = vlow === 'enabled' || vlow === 'on' || vlow === 'true';
    else if (key === 'reu size') {
      const kb = REU_CFG_SIZES_KB[vlow.replace(/\s+/g, '')];
      if (kb) reuSizeKB = kb;
    } else if (key === 'command interface') machine.uci = vlow === 'enabled' || vlow === 'on' || vlow === 'true';
    else if (key.startsWith('map ultimate audio')) machine.ultimateAudio = vlow === 'enabled' || vlow === 'on' || vlow === 'true';
    else if (key === 'badline timing' || key === 'true drive emulation') {
      const option = key === 'badline timing' ? 'badlines' : 'trueDrive';
      if (['enabled', 'on', 'true'].includes(vlow)) machine[option] = true;
      if (['disabled', 'off', 'false'].includes(vlow)) machine[option] = false;
    } else if (key === 'turbo control') {
      if (vlow.includes('turbo registers')) machine.turboControl = 'registers';
      else if (vlow.includes('enable bit') || vlow.includes('c128')) machine.turboControl = 'enableBit';
      else if (vlow === 'manual' || vlow === 'off' || vlow === 'disabled') machine.turboControl = 'manual';
    } else if (key === 'cpu speed') {
      const m = vlow.match(/^(\d+)\s*mhz/);
      if (m) machine.turbo = Math.max(1, Math.min(64, Number(m[1])));
    } else if (key === 'system mode') {
      if (vlow === 'pal') machine.video = 'PAL';
      else if (vlow === 'ntsc') machine.video = 'NTSC';
    } else if (key === 'mouse mode') {
      if (vlow === 'mouse') mousePort = 1;
    }
  }
  if (reuEnabled === false) machine.reuSize = 0;
  else if (reuSizeKB !== undefined) machine.reuSize = reuSizeKB;
  else if (reuEnabled === true) machine.reuSize = 16384;
  return { machine, mousePort };
}

export class UltimateCommandInterface {
  machine!: C64;
  private cmd: number[] = [];
  private resp: number[] = [];
  private stat: number[] = [];
  private packets: UciPacket[] = [];
  private state = 0; // 0 idle, 1 busy, 2 last data, 3 more data
  private error = false;
  private opGen = 0;
  fs: MemoryUciFs | null = null;
  private dos: Record<1 | 2, DosTarget> = {
    1: { cwd: '/', openFile: null, dirEntries: null },
    2: { cwd: '/', openFile: null, dirEntries: null },
  };
  /** Runtime palette set by SET_PALETTE / SET_PALETTE_COLOR (48 bytes), or null. */
  palette: number[] | null = null;
  /** Host hooks: the palette the screen uses without a runtime one, and change notification. */
  basePalette: () => number[] = () => new Array(48).fill(0);
  /** the clock GET_TIME reads (tests set a fixed one) */
  now: () => Date = () => new Date();
  onPalette: (rgb: number[] | null) => void = () => {};

  setFs(fs: MemoryUciFs | null): void {
    this.fs = fs;
    this.opGen++;
    const home = fs?.homeDir ?? '/';
    this.dos = {
      1: { cwd: home, openFile: null, dirEntries: null },
      2: { cwd: home, openFile: null, dirEntries: null },
    };
  }

  /** Set (48 RGB bytes) or clear the runtime palette, from the host or a snapshot. Notifies only on a change. */
  setPalette(p: number[] | null): void {
    const next = p ? p.slice(0, 48) : null;
    const cur = this.palette;
    if (cur === next || (cur && next && cur.length === next.length && cur.every((v, i) => v === next[i]))) return;
    this.palette = next;
    this.onPalette(next);
  }

  reset(): void {
    this.opGen++;
    this.cmd = []; this.resp = []; this.stat = []; this.packets = [];
    this.state = 0; this.error = false;
    const home = this.fs?.homeDir ?? '/';
    this.dos = {
      1: { cwd: home, openFile: null, dirEntries: null },
      2: { cwd: home, openFile: null, dirEntries: null },
    };
  }

  read(addr: number): number {
    switch (addr & 3) {
      case 0: // control/status
        return (this.resp.length ? 0x80 : 0) | (this.stat.length ? 0x40 : 0) | (this.state << 4) | (this.error ? 0x08 : 0);
      case 1: return 0xc9; // identification byte
      case 2: return this.resp.length ? this.resp.shift()! : 0;
      case 3: return this.stat.length ? this.stat.shift()! : 0;
    }
    return 0xff;
  }

  write(addr: number, v: number): void {
    switch (addr & 3) {
      case 0:
        if (v & 0x04) { this.opGen++; this.cmd = []; this.resp = []; this.stat = []; this.packets = []; this.state = 0; }
        if (v & 0x08) this.error = false;
        if (v & 0x02) {
          if (this.packets.length) {
            const next = this.packets.shift()!;
            this.resp = next.resp; this.stat = next.stat;
            this.state = this.packets.length ? 3 : 2;
          } else {
            this.resp = []; this.stat = []; this.state = 0;
          }
        }
        if (v & 0x01) this.execute();
        break;
      case 1:
        if (this.cmd.length < 896) this.cmd.push(v); else this.error = true;
        break;
    }
  }

  private finish(resp: number[], stat: string): void {
    this.resp = resp;
    this.stat = enc(stat);
    this.packets = [];
    this.state = 2;
  }

  private finishPackets(list: UciPacket[]): void {
    if (!list.length) { this.finish([], '00,OK'); return; }
    const first = list.shift()!;
    this.resp = first.resp;
    this.stat = first.stat;
    this.packets = list;
    this.state = this.packets.length ? 3 : 2;
  }

  private runAsync(fn: () => Promise<void>): void {
    const gen = this.opGen;
    this.resp = []; this.stat = []; this.packets = [];
    this.state = 1; // BUSY while host I/O runs
    void fn().catch(() => {
      if (this.opGen === gen) this.finish([], '80,DRIVE ERROR');
    });
  }

  private execute(): void {
    const msg = this.cmd;
    this.cmd = [];
    const [target, command] = msg;
    if (target === 4 && command >= 0x51 && command <= 0x54) { this.paletteCommand(msg); return; }
    if (target === 1 || target === 2) { this.dosCommand(target, msg); return; }
    if (target === 4 && command === 0x28) { this.finish(enc(msg[2] ? '' : 'C64EMUL8R'), msg[2] ? '81,INVALID PARAMS' : '00,OK'); return; } // GET_HWINFO
    if (target === 4 && command === 0x50) { this.loadConfig(msg); return; }
    if (command === 0x01) { this.finish(enc(target === 4 ? 'C64EMUL8R ULTIMATE CONTROL V1.0' : 'C64EMUL8R'), '00,OK'); return; }
    this.finish([], '21,UNKNOWN COMMAND');
  }

  private dosCommand(target: 1 | 2, msg: number[]): void {
    const d = this.dos[target];
    const cmd = msg[1];
    switch (cmd) {
      case 0x01: // IDENTIFY
        this.finish(enc('ULTIMATE-II DOS V1.2'), '00,OK');
        return;
      case 0x26: { // GET_TIME [format]
        const now = this.now(), p = (n: number) => String(n).padStart(2, '0');
        const t = `${now.getFullYear()}/${p(now.getMonth() + 1)}/${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
        this.finish(enc((msg[2] === 1 ? `${['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][now.getDay()]} ` : '') + t), '00,OK');
        return;
      }
      case 0xf0: // ECHO
        this.finish(msg.slice(), '00,OK');
        return;
      case 0x02: { // DOS_CMD_OPEN_FILE(flags, name)
        if (msg.length < 4) { this.finish([], '81,INVALID PARAMS'); return; }
        if (d.openFile) { this.finish([], '02,FILE ALREADY OPEN'); return; }
        const fs = this.fs;
        if (!fs) { this.finish([], '82,FILE NOT FOUND'); return; }
        const flags = msg[2];
        const path = normUciPath(d.cwd, dec(msg.slice(3)));
        const openWith = (existing: { path: string; data: Uint8Array } | null) => {
          if (flags & 0x04) { // FA_CREATE_NEW
            if (existing) { this.finish([], '84,FILE EXISTS'); return; }
            d.openFile = { path, data: new Uint8Array(0), pos: 0, flags, dirty: true };
            this.finish([], '00,OK');
            return;
          }
          if (flags & 0x08) { // FA_CREATE_ALWAYS
            d.openFile = { path: existing ? existing.path : path, data: new Uint8Array(0), pos: 0, flags, dirty: true };
            this.finish([], '00,OK');
            return;
          }
          if (!existing) {
            if (flags & 0x10) { // FA_OPEN_ALWAYS
              d.openFile = { path, data: new Uint8Array(0), pos: 0, flags, dirty: true };
              this.finish([], '00,OK');
            } else this.finish([], '82,FILE NOT FOUND');
            return;
          }
          d.openFile = { path: existing.path, data: (flags & 0x02) ? existing.data.slice() : existing.data, pos: 0, flags, dirty: false };
          this.finish([], '00,OK');
        };
        if (flags & 0x08) { openWith(null); return; }
        const hit = fs.getFileSync(path);
        if (hit !== 'unloaded') { openWith(hit); return; }
        const gen = this.opGen;
        this.runAsync(async () => {
          const loaded = await fs.loadFile(path);
          if (this.opGen === gen) openWith(loaded);
        });
        return;
      }
      case 0x03: { // DOS_CMD_CLOSE_FILE
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        if (d.openFile.dirty && this.fs) this.fs.putFile(d.openFile.path, d.openFile.data, true);
        d.openFile = null;
        this.finish([], '00,OK');
        return;
      }
      case 0x04: { // DOS_CMD_READ_DATA(u16 len)
        if (msg.length < 4) { this.finish([], '81,INVALID PARAMS'); return; }
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        const len = u16le(msg, 2);
        const f = d.openFile;
        const end = Math.min(f.data.length, f.pos + len);
        const slice = f.data.subarray(f.pos, end);
        f.pos = end;
        const pkts: UciPacket[] = [];
        for (let off = 0; off < slice.length; off += 512) {
          const chunk = Array.from(slice.subarray(off, Math.min(slice.length, off + 512)));
          const last = off + 512 >= slice.length;
          pkts.push({ resp: chunk, stat: last ? enc('00,OK') : [] });
        }
        this.finishPackets(pkts);
        return;
      }
      case 0x05: { // DOS_CMD_WRITE_DATA(2 bytes of filler, bytes...), as the real one: checked on a C64 Ultimate
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        if (!(d.openFile.flags & 0x02)) { this.finish([], '85,ACCESS DENIED'); return; }
        this.writeOpenFile(d.openFile, new Uint8Array(msg.slice(4)));
        this.finish([], '00,OK');
        return;
      }
      case 0x06: { // DOS_CMD_FILE_SEEK(u32 pos)
        if (msg.length < 6) { this.finish([], '81,INVALID PARAMS'); return; }
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        d.openFile.pos = Math.min(d.openFile.data.length, u32le(msg, 2));
        this.finish([], '00,OK');
        return;
      }
      case 0x07: { // DOS_CMD_FILE_INFO
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        const sz = d.openFile.data.length;
        const ext = (baseName(d.openFile.path).split('.').pop() ?? '').slice(0, 3).padEnd(3, ' ');
        this.finish([sz & 0xff, (sz >> 8) & 0xff, (sz >> 16) & 0xff, (sz >>> 24) & 0xff, 0, 0, 0, 0, ...enc(ext), 0x20], '00,OK');
        return;
      }
      case 0x08: { // DOS_CMD_DELETE_FILE(name)
        if (msg.length < 3) { this.finish([], '81,INVALID PARAMS'); return; }
        const path = normUciPath(d.cwd, dec(msg.slice(2)));
        if (this.fs?.removeFile(path, true)) this.finish([], '00,OK');
        else this.finish([], '82,FILE NOT FOUND');
        return;
      }
      case 0x09: { // DOS_CMD_RENAME_FILE(old\0new)
        const parts = dec(msg.slice(2));
        const nul = msg.indexOf(0, 2);
        if (nul < 0 || !parts) { this.finish([], '81,INVALID PARAMS'); return; }
        const oldP = normUciPath(d.cwd, dec(msg.slice(2, nul)));
        const newP = normUciPath(d.cwd, dec(msg.slice(nul + 1)));
        if (this.fs?.renameFile(oldP, newP)) this.finish([], '00,OK');
        else this.finish([], '82,FILE NOT FOUND');
        return;
      }
      case 0x0c: { // DOS_CMD_CREATE_DIR(name)
        if (msg.length < 3) { this.finish([], '81,INVALID PARAMS'); return; }
        this.fs?.addDir(normUciPath(d.cwd, dec(msg.slice(2))));
        this.finish([], '00,OK');
        return;
      }
      case 0x11: { // DOS_CMD_CHANGE_DIR(path)
        if (msg.length < 3) { this.finish([], '81,INVALID PARAMS'); return; }
        const next = normUciPath(d.cwd, dec(msg.slice(2)));
        const fs = this.fs;
        if (!fs) { d.cwd = next; this.finish([], '00,OK'); return; }
        const ex = fs.dirExistsSync(next);
        if (ex === 'yes') { d.cwd = next; this.finish([], '00,OK'); return; }
        if (ex === 'no') { this.finish([], '83,PATH NOT FOUND'); return; }
        const gen = this.opGen;
        this.runAsync(async () => {
          const ok = await fs.ensureDirLoaded(next);
          if (this.opGen !== gen) return;
          if (ok) { d.cwd = next; this.finish([], '00,OK'); }
          else this.finish([], '83,PATH NOT FOUND');
        });
        return;
      }
      case 0x12: // DOS_CMD_GET_PATH
        this.finish(enc(d.cwd), '00,OK');
        return;
      case 0x13: { // DOS_CMD_OPEN_DIR
        const fs = this.fs;
        if (!fs) { d.dirEntries = []; this.finish([], '00,OK'); return; }
        const list = fs.listDirSync(d.cwd);
        if (list !== null) { d.dirEntries = list; this.finish([], '00,OK'); return; }
        const gen = this.opGen;
        this.runAsync(async () => {
          await fs.ensureDirLoaded(d.cwd);
          if (this.opGen !== gen) return;
          d.dirEntries = fs.listDirSync(d.cwd) ?? [];
          this.finish([], '00,OK');
        });
        return;
      }
      case 0x14: { // DOS_CMD_READ_DIR
        if (!d.dirEntries) { this.finish([], '01,NO DIR OPEN'); return; }
        const pkts = d.dirEntries.map((e, i) => ({
          resp: [e.isDir ? 0x10 : 0x20, ...enc(e.name)],
          stat: i === d.dirEntries!.length - 1 ? enc('00,OK') : [],
        }));
        d.dirEntries = null;
        this.finishPackets(pkts);
        return;
      }
      case 0x15: // DOS_CMD_COPY_UI_PATH
      case 0x16: // DOS_CMD_COPY_HOME_PATH
        d.cwd = this.fs?.homeDir ?? '/';
        this.finish([], '00,OK');
        return;
      case 0x21: { // DOS_CMD_LOAD_REU(u32 reuAddr, u32 len)
        if (msg.length < 10) { this.finish([], '81,INVALID PARAMS'); return; }
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        const reu = this.machine?.reu;
        if (!reu) { this.finish([], '80,NO REU'); return; }
        const reuAddr = u32le(msg, 2), len = u32le(msg, 6);
        const f = d.openFile;
        const count = Math.min(len, f.data.length - f.pos);
        const mask = reu.mask;
        for (let i = 0; i < count; i++) reu.ram[(reuAddr + i) & mask] = f.data[f.pos + i];
        reu.markAllDirty();
        f.pos += count;
        // Ultimate DOS returns a text receipt. Some loaders verify it before continuing.
        const hex = (n: number) => n.toString(16).padStart(6, ' ');
        this.finish(enc('$' + hex(count) + ' BYTES LOADED TO REU $' + hex(reuAddr & 0xffffff)), '00,OK');
        return;
      }
      case 0x22: { // DOS_CMD_SAVE_REU(u32 reuAddr, u32 len)
        if (msg.length < 10) { this.finish([], '81,INVALID PARAMS'); return; }
        if (!d.openFile) { this.finish([], '01,NO FILE OPEN'); return; }
        if (!(d.openFile.flags & 0x02)) { this.finish([], '85,ACCESS DENIED'); return; }
        const reu = this.machine?.reu;
        if (!reu) { this.finish([], '80,NO REU'); return; }
        const reuAddr = u32le(msg, 2), len = u32le(msg, 6);
        const mask = reu.mask;
        const chunk = new Uint8Array(len);
        for (let i = 0; i < len; i++) chunk[i] = reu.ram[(reuAddr + i) & mask];
        this.writeOpenFile(d.openFile, chunk);
        this.finish([], '00,OK');
        return;
      }
      default:
        this.finish([], '21,UNKNOWN COMMAND');
    }
  }

  private writeOpenFile(f: DosFile, chunk: Uint8Array): void {
    const end = f.pos + chunk.length;
    if (end > f.data.length) {
      const grown = new Uint8Array(end);
      grown.set(f.data);
      f.data = grown;
    }
    f.data.set(chunk, f.pos);
    f.pos = end;
    f.dirty = true;
  }

  /** settings programs have loaded ("group/name" -> value). Kept, but they change nothing here. */
  readonly loadedSettings = new Map<string, string>();

  /** LOAD_CONFIG [file]: "[group]" lines with "name=value" lines after them, from a file. */
  private loadConfig(msg: number[]): void {
    const path = msg.length > 2 ? dec(msg.slice(2)) : '/temp/uci_config.cfg';
    const gen = this.opGen;
    const use = (f: { data: Uint8Array } | null) => {
      if (!f) { this.finish([], '88,CANNOT OPEN CONFIG FILE'); return; }
      let group = '', log = '';
      String.fromCharCode(...f.data.subarray(0, 16384)).split(/\r?\n/).forEach((line, i) => {
        const head = /^\[([^\]]+)\]/.exec(line), at = line.indexOf('=');
        if (head) group = head[1];
        else if (!line || line[0] === '#' || line[0] === ';') return;
        else if (!group) log += `Line ${i + 1}: Not inside valid store.\n`;
        else if (at < 1) log += `Line ${i + 1}: Syntax error.\n`;
        else this.loadedSettings.set(`${group}/${line.slice(0, at)}`, line.slice(at + 1));
      });
      this.finish(enc(log.slice(0, 511)), log ? '89,CONFIG FILE HAD ERRORS' : '00,OK');
    };
    const hit = this.fs ? this.fs.getFileSync(normUciPath('/', path)) : null;
    if (hit !== 'unloaded') { use(hit); return; }
    this.runAsync(async () => { const f = await this.fs!.loadFile(normUciPath('/', path)); if (this.opGen === gen) use(f); });
  }

  private paletteCommand(msg: number[]): void {
    const ok = () => this.finish([], '00,OK');
    const bad = () => this.finish([], '81,INVALID PARAMS');
    switch (msg[1]) {
      case 0x51: // GET_PALETTE
        if (msg.length !== 2) { bad(); return; }
        this.finish((this.palette ?? this.basePalette()).slice(0, 48), '00,OK');
        return;
      case 0x52: // SET_PALETTE
        if (msg.length !== 50) { bad(); return; }
        this.palette = msg.slice(2, 50);
        this.onPalette(this.palette);
        ok();
        return;
      case 0x53: { // SET_PALETTE_COLOR index r g b
        if (msg.length !== 6 || msg[2] >= 16) { bad(); return; }
        const p = (this.palette ?? this.basePalette()).slice(0, 48);
        p[msg[2] * 3] = msg[3]; p[msg[2] * 3 + 1] = msg[4]; p[msg[2] * 3 + 2] = msg[5];
        this.palette = p;
        this.onPalette(p);
        ok();
        return;
      }
      case 0x54: // RESET_PALETTE
        if (msg.length !== 2) { bad(); return; }
        this.palette = null;
        this.onPalette(null);
        ok();
        return;
    }
  }
}
