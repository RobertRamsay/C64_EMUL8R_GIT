// The fast virtual drive's DOS, at the level of the serial bus: the KERNAL's own
// TALK/LISTEN/SECOND/TKSA/CIOUT/ACPTR/UNTLK/UNLSN calls for drive 8 are answered
// here instead of going out on the (empty) bus. So the KERNAL does everything else
// itself as usual: OPEN, CHKIN/CHKOUT, GET#, INPUT#, PRINT#, CLOSE, its file tables,
// CLR and RUN. (LOAD and SAVE are trapped higher up, in c64.ts, to be instant.)
//
// Channels 0-14 are files (reading, or writing: the file goes onto the disk when it's
// closed), 15 is the command channel: commands written to it (or given as the name
// when it's opened) run on UNLISTEN, and reading it gives the drive's message, then
// "00, OK,00,00" after the message has been read once.

import { D64, matchPattern } from './d64';

type Channel =
  | { mode: 'r'; data: Uint8Array; pos: number }
  | { mode: 'w'; name: number[]; type: number; out: number[] };

const OK = '00, OK,00,00';
const text = (t: string) => Array.from(t, (c) => c.charCodeAt(0));
const two = (n: number) => String(n).padStart(2, '0');

export class VirtualDrive {
  /** the disk in the drive (null: no disk, so nothing answers) */
  disk: () => D64 | null = () => null;
  /** the disk was written to */
  onWrite: () => void = () => {};
  onLog: (msg: string) => void = () => {};

  private ch = new Map<number, Channel>();
  private listening = false;
  private talking = false;
  /** the channel being talked or listened to, -1 for none */
  private sa = -1;
  /** a file name being sent (the channel is being opened) */
  private naming: number[] | null = null;
  /** a command being written to channel 15 */
  private cmd: number[] = [];
  /** the message, as channel 15 hands it out */
  private msg: number[] | null = null;
  private msgPos = 0;
  status = '73,CBM DOS V2.6 1541,00,00';

  setStatus(s: string): void { this.status = s; this.msg = null; }

  reset(): void {
    this.ch.clear(); this.listening = this.talking = false; this.sa = -1; this.naming = null; this.cmd = [];
    this.msg = null; this.status = '73,CBM DOS V2.6 1541,00,00';
  }

  // ------------------------------------------------------------ the bus
  listen(): void { this.listening = true; this.talking = false; this.sa = -1; this.naming = null; }
  talk(): void { this.talking = true; this.listening = false; this.sa = -1; }
  get busy(): boolean { return this.listening || this.talking; }

  /** SECOND: $60 + channel = data, $E0 + channel = close, $F0 + channel = open (the name follows) */
  second(a: number): void {
    if (!this.listening) return;
    const sa = a & 0x0f, op = a & 0xf0;
    if (op === 0xe0) { this.close(sa); this.sa = -1; return; }
    this.sa = sa;
    this.naming = op === 0xf0 ? [] : null;
  }

  tksa(a: number): void { if (this.talking) this.sa = a & 0x0f; }

  ciout(b: number): void {
    if (!this.listening || this.sa < 0) return;
    if (this.naming) { this.naming.push(b); return; }
    if (this.sa === 15) { this.cmd.push(b); return; }
    const c = this.ch.get(this.sa);
    if (c?.mode === 'w') c.out.push(b);
  }

  unlisten(): void {
    if (this.naming) this.open(this.sa, this.naming);
    else if (this.sa === 15 && this.cmd.length) { const c = this.cmd; this.cmd = []; this.command(c); }
    this.naming = null; this.listening = false; this.sa = -1;
  }

  untalk(): void { this.talking = false; this.sa = -1; }

  /** a byte from the channel being talked to, and the status bits: $40 with the last byte, $42 when there's nothing */
  acptr(): [number, number] {
    if (!this.talking) return [13, 0x42];
    if (this.sa === 15) {
      if (!this.msg || this.msgPos >= this.msg.length) { this.msg = text(this.status + '\r'); this.msgPos = 0; this.status = OK; }
      const b = this.msg[this.msgPos++];
      return [b, this.msgPos >= this.msg.length ? 0x40 : 0];
    }
    const c = this.ch.get(this.sa);
    if (!c || c.mode !== 'r' || c.pos >= c.data.length) return [13, 0x42];
    const b = c.data[c.pos++];
    return [b, c.pos >= c.data.length ? 0x40 : 0];
  }

  // ------------------------------------------------------------ the DOS
  private open(sa: number, nameBytes: number[]): void {
    this.ch.delete(sa);
    if (sa === 15) { if (nameBytes.length) this.command(nameBytes); return; }
    const d = this.disk();
    if (!d) return;
    let name = Uint8Array.from(nameBytes);
    let replace = false;
    if (name[0] === 0x40) { replace = true; name = name.subarray(1); } // @
    const colon = name.indexOf(0x3a);
    if (colon >= 0 && colon <= 2) name = name.subarray(colon + 1); // 0: drive
    // name,type,mode
    const parts = splitBytes(name, 0x2c);
    name = parts[0];
    let type = 0, mode = sa === 1 ? 'W' : 'R';
    for (const p of parts.slice(1)) {
      const k = String.fromCharCode(p[0] ?? 0);
      if ('PSUL'.includes(k) && k) type = 'PSUL'.indexOf(k) + 1;
      if ('RWAM'.includes(k) && k) mode = k;
    }
    if (name.length >= 1 && name[0] === 0x24 && mode === 'R') { // $: the directory
      this.ch.set(sa, { mode: 'r', data: d.directoryListing(), pos: 0 });
      this.setStatus(OK);
      return;
    }
    if (!name.length) { this.setStatus('34,SYNTAX ERROR,00,00'); return; }
    const found = d.find(name);
    if (mode === 'R' || mode === 'M') {
      if (!found) { this.setStatus('62,FILE NOT FOUND,00,00'); return; }
      this.ch.set(sa, { mode: 'r', data: d.readChain(found.track, found.sector), pos: 0 });
      this.setStatus(OK);
      return;
    }
    // writing (W) or adding to the end (A)
    if (mode === 'A') {
      if (!found) { this.setStatus('62,FILE NOT FOUND,00,00'); return; }
      this.ch.set(sa, { mode: 'w', name: [...found.name], type: found.type, out: [...d.readChain(found.track, found.sector)] });
    } else {
      if (name.some((b) => b === 0x2a || b === 0x3f)) { this.setStatus('33,SYNTAX ERROR,00,00'); return; }
      if (found && !replace) { this.setStatus('63,FILE EXISTS,00,00'); return; }
      this.ch.set(sa, { mode: 'w', name: [...name], type: type || (sa === 1 ? 2 : 1), out: [] });
    }
    this.setStatus(OK);
  }

  private close(sa: number): void {
    const c = this.ch.get(sa);
    this.ch.delete(sa);
    if (c?.mode !== 'w') return;
    const d = this.disk();
    if (!d) return;
    const err = d.writeFile(Uint8Array.from(c.name), Uint8Array.from(c.out), c.type);
    this.setStatus(err ? '72,DISK FULL,00,00' : OK);
    this.onWrite();
  }

  private command(bytes: number[]): void {
    while (bytes.length && (bytes[bytes.length - 1] === 13 || bytes[bytes.length - 1] === 0x0a)) bytes = bytes.slice(0, -1);
    const cmd = String.fromCharCode(...bytes);
    const d = this.disk();
    if (!cmd) return;
    if (!d) { this.setStatus('74,DRIVE NOT READY,00,00'); return; }
    const after = (c: string) => { const i = c.indexOf(':'); return i < 0 ? '' : c.slice(i + 1); };
    switch (cmd[0]) {
      case 'S': { // S0:name,name… (wildcards)
        let n = 0;
        for (const part of after(cmd).split(',')) {
          if (!part) continue;
          let e;
          while ((e = d.find(Uint8Array.from(text(part))))) { d.deleteFile(e); n++; if (n > 200) break; }
        }
        if (n) this.onWrite();
        this.setStatus(`01, FILES SCRATCHED,${two(n)},00`);
        return;
      }
      case 'R': { // R0:new=old
        const [nu, old] = after(cmd).split('=');
        if (!nu || !old) { this.setStatus('34,SYNTAX ERROR,00,00'); return; }
        const e = d.directory().find((x) => x.type !== 0 && matchPattern(Uint8Array.from(text(old)), x.name) && x.name.length === old.length);
        if (!e) { this.setStatus('62,FILE NOT FOUND,00,00'); return; }
        if (d.find(Uint8Array.from(text(nu)))) { this.setStatus('63,FILE EXISTS,00,00'); return; }
        const sec = d.sector(e.dirTrack, e.dirSector), at = e.dirIndex * 32 + 5;
        for (let i = 0; i < 16; i++) sec[at + i] = i < nu.length ? nu.charCodeAt(i) : 0xa0;
        this.onWrite();
        this.setStatus(OK);
        return;
      }
      case 'I': case 'V': this.setStatus(OK); return;
      case 'U':
        if (cmd[1] === 'J' || cmd[1] === ':' || cmd[1] === 'I') { this.setStatus('73,CBM DOS V2.6 1541,00,00'); return; }
        break;
    }
    this.onLog(`Fast drive: "${cmd.slice(0, 20)}" isn't something it does (switch the true 1541 on for programs that need it)`);
    this.setStatus('31,SYNTAX ERROR,00,00');
  }

  // ------------------------------------------------------------ snapshots
  saveState(): unknown {
    return {
      ch: [...this.ch].map(([n, c]) => [n, c.mode === 'r' ? { mode: 'r', data: c.data, pos: c.pos } : { mode: 'w', name: c.name.slice(), type: c.type, out: c.out.slice() }]),
      listening: this.listening, talking: this.talking, sa: this.sa, naming: this.naming?.slice() ?? null, cmd: this.cmd.slice(),
      msg: this.msg?.slice() ?? null, msgPos: this.msgPos, status: this.status,
    };
  }

  loadState(s: any): void {
    this.reset();
    if (!s) return;
    for (const [n, c] of s.ch ?? []) this.ch.set(n, c.mode === 'r' ? { mode: 'r', data: Uint8Array.from(c.data), pos: c.pos } : { mode: 'w', name: [...c.name], type: c.type, out: [...c.out] });
    this.listening = !!s.listening; this.talking = !!s.talking; this.sa = s.sa ?? -1; this.naming = s.naming ?? null; this.cmd = s.cmd ?? [];
    this.msg = s.msg ?? null; this.msgPos = s.msgPos ?? 0; this.status = s.status ?? this.status;
  }
}

function splitBytes(b: Uint8Array, sep: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  let from = 0;
  for (let i = 0; i <= b.length; i++) if (i === b.length || b[i] === sep) { out.push(b.subarray(from, i)); from = i + 1; }
  return out;
}
