// Zip and 7-Zip archives dropped or opened as C64 media: unpacked in memory, and the file(s)
// to use picked the way the download is meant to be run.
// Pure TypeScript, no Node / DOM.

import { inflateRaw } from './inflate';
import { crc32, isSevenZip, unpackSevenZip } from './sevenzip';
import { detectMedia, type MediaKind } from './loaders';

export interface ArchiveFile { name: string; data: Uint8Array }

export const isZip = (b: Uint8Array) => b.length >= 22 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6);
export const isArchive = (b: Uint8Array) => isZip(b) || isSevenZip(b);
export const ARCHIVE_EXTENSIONS = ['zip', '7z'];

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const latin1 = (b: Uint8Array) => String.fromCharCode(...b);
const utf8 = (b: Uint8Array) => new TextDecoder().decode(b);

/** a zip archive's files (stored or deflated); folders left out */
export function unzip(z: Uint8Array, want?: (name: string) => boolean): ArchiveFile[] {
  let e = z.length - 22;
  while (e >= 0 && u32(z, e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip archive');
  const count = u16(z, e + 10);
  let p = u32(z, e + 16);
  const out: ArchiveFile[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > z.length || u32(z, p) !== 0x02014b50) throw new Error('a damaged zip archive');
    const flags = u16(z, p + 8), method = u16(z, p + 10), crc = u32(z, p + 16), csize = u32(z, p + 20), usize = u32(z, p + 24);
    const nlen = u16(z, p + 28), xlen = u16(z, p + 30), clen = u16(z, p + 32), off = u32(z, p + 42);
    const nb = z.subarray(p + 46, p + 46 + nlen);
    const name = flags & 0x800 ? utf8(nb) : latin1(nb);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    if (want && !want(name)) continue;
    if (flags & 1) throw new Error(`${name} is encrypted (a zip with a password)`);
    if (method !== 0 && method !== 8) throw new Error(`${name} is packed in a way C64EMUL8R can't unpack`);
    const at = off + 30 + u16(z, off + 26) + u16(z, off + 28);
    const raw = z.subarray(at, at + csize);
    const data = method === 0 ? raw.slice() : inflateRaw(raw, usize);
    if (crc32(data) !== crc) throw new Error(`${name} in the zip is damaged (its check sum is wrong)`);
    out.push({ name, data });
  }
  return out;
}

const isJunk = (n: string) => /(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$)/i.test(n);
const isMediaName = (n: string) => /\.(prg|p00|d64|g64|t64|tap|crt|sid|bin|reu|c64s)$/i.test(n);

/** Every non-junk, non-empty file in a .zip / .7z, in name order. */
export function unpackArchiveAll(data: Uint8Array): ArchiveFile[] {
  let files: ArchiveFile[];
  if (isSevenZip(data)) {
    files = unpackSevenZip(data).filter((f) => f.data).map((f) => ({ name: f.path, data: f.data! }));
  } else {
    files = unzip(data, (n) => !isJunk(n));
  }
  return files
    .filter((f) => !isJunk(f.name) && f.data.length)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Keep only C64 media files from an unpacked file list. */
export function filterMediaFiles(files: ArchiveFile[]): ArchiveFile[] {
  return files.filter((f) => isMediaName(f.name) || detectMedia(f.name, f.data) !== 'unknown');
}

/** the C64 media files in a .zip / .7z (by name, and anything else the loaders recognise), in name order */
export function unpackArchive(data: Uint8Array): ArchiveFile[] {
  return filterMediaFiles(unpackArchiveAll(data));
}

export const shortName = (n: string) => n.split('/').pop() ?? n;
export const archiveDir = (n: string) => { const i = n.lastIndexOf('/'); return i < 0 ? '' : n.slice(0, i); };

/** Find an Ultimate .cfg file next to `mainName` (matching stem first, else a single .cfg in that folder). */
export function findArchiveCfg(files: ArchiveFile[], mainName: string): ArchiveFile | null {
  const dir = archiveDir(mainName).toLowerCase();
  const stem = shortName(mainName).replace(/\.[^.]+$/, '').toLowerCase();
  const cfgs = files.filter((f) => archiveDir(f.name).toLowerCase() === dir && /\.cfg$/i.test(f.name));
  return cfgs.find((f) => shortName(f.name).replace(/\.[^.]+$/, '').toLowerCase() === stem) ?? (cfgs.length === 1 ? cfgs[0] : null);
}

/** How an archive is started: the file to run, the disks that go with it, an REU image to load first */
export interface ArchivePlan {
  /** the file to start (or attach) */
  main: ArchiveFile;
  kind: MediaKind;
  /** every disk image in the archive, in order (disk 1 first): for swapping while it runs */
  disks: ArchiveFile[];
  /** an REU image the program uses, loaded before it starts */
  reu: ArchiveFile | null;
}

// What to start, best first: a cartridge boots by itself; a disk keeps the whole game
// (loaders, extra parts, saving); then tapes and lone programs; music last.
const RANK: MediaKind[] = ['crt', 'd64', 'g64', 't64', 'tap', 'prg', 'bin', 'snapshot', 'sid'];

/** "Side 1", "Disk 1", "Part A"... sort before the later ones; a "save" / "data" disk is never disk 1 */
const diskOrder = (n: string) => (/(save|data|highscore|blank)/i.test(shortName(n)) ? 1 : 0);

export function planArchive(files: ArchiveFile[]): ArchivePlan | null {
  const typed = files.map((f) => ({ f, kind: detectMedia(shortName(f.name), f.data) }));
  const disks = typed.filter((t) => t.kind === 'd64' || t.kind === 'g64')
    .sort((a, b) => diskOrder(a.f.name) - diskOrder(b.f.name) || a.f.name.localeCompare(b.f.name, undefined, { numeric: true }))
    .map((t) => t.f);
  const reu = typed.find((t) => t.kind === 'reu')?.f ?? null;
  for (const k of RANK) {
    const hit = k === 'd64' || k === 'g64' ? (disks[0] && typed.find((t) => t.f === disks[0])) : typed.find((t) => t.kind === k);
    if (hit) return { main: hit.f, kind: hit.kind, disks, reu };
  }
  return reu ? { main: reu, kind: 'reu', disks, reu: null } : null;
}
