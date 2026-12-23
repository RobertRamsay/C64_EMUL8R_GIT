// The files an EMUL8R BASIC program includes, as a list the editor can show and change.
//
// The include lines in the program are the only record of them: the list is read from the
// text, and adding, replacing or removing a file edits a line. Nothing extra is saved.
// Pure TypeScript (no DOM), so it's tested headless (tools/assetstest.ts).

import { readSpd, readSpriteFile } from '../sprites';
import { COMMAND_WORDS, NAMED, RESERVED } from './parser';
import { decodeSample } from './ultimate-rt';

export type AssetKind = 'sprites' | 'charset' | 'picture' | 'map' | 'music' | 'sample' | 'asm' | 'data';
export const ASSET_KINDS: [AssetKind, string][] = [['sprites', 'Sprites'], ['charset', 'Character set'], ['picture', 'Picture'], ['map', 'Map'],
  ['music', 'Music (SID)'], ['sample', 'Sound sample'], ['asm', 'Assembler code'], ['data', 'Data (any bytes)']];

export interface Asset {
  kind: AssetKind;
  /** the file as the program names it */
  path: string;
  /** which script, and the line in it (from 0) */
  script: number; line: number;
  /** the name after "as" ('' for sprites and assembler files) */
  name: string;
  /** sprites: what's written after "at" */
  frame?: string;
  /** maps: bytes to a row, when it's a plain number */
  width?: number;
  /** something else is on the line too (after a colon) */
  shared: boolean;
}

const KIND_WORDS: Record<string, AssetKind> = { sprite: 'sprites', sprites: 'sprites', charset: 'charset', font: 'charset', picture: 'picture', map: 'map', music: 'music', tune: 'music', sample: 'sample', asm: 'asm', data: 'data' };
const INCLUDE = /^\s*include\s+(sprites?|charset|font|picture|map|music|tune|sample|asm|data)\s+"([^"]+)"(.*)$/i;
/** a line without its comment and with its texts blanked */
const bare = (l: string) => l.replace(/"[^"]*"?|'.*$|\/\/.*$|\brem\b.*$/gi, (m) => (m[0] === '"' ? '""' : ''));

export function listAssets(scripts: string[]): Asset[] {
  const out: Asset[] = [];
  scripts.forEach((text, script) => text.split('\n').forEach((l, line) => {
    const m = INCLUDE.exec(l);
    if (!m) return;
    const kind = KIND_WORDS[m[1].toLowerCase()], rest = bare(m[3]);
    const width = /\bwidth\s+(\d+)/i.exec(rest);
    out.push({
      kind, path: m[2], script, line,
      name: kind === 'sprites' || kind === 'asm' ? '' : /\bas\s+([a-z_][a-z0-9_]*)/i.exec(rest)?.[1] ?? (kind === 'charset' ? 'font' : ''),
      ...(kind === 'sprites' ? { frame: (/\bat\s+([^:]+)/i.exec(rest)?.[1] ?? '').trim() } : {}),
      ...(width ? { width: Number(width[1]) } : {}),
      shared: rest.includes(':'),
    });
  }));
  return out;
}

// ------------------------------------------------------------- what a file is
const extOf = (n: string) => (/\.([^.\\/]+)$/.exec(n)?.[1] ?? '').toLowerCase();
const pictureSize = (n: number) => n === 10003 || n === 10001 || n === 9009 || n === 9007;

/** Why a file can't be included as this kind, or null when it can. */
export function whyNot(kind: AssetKind, name: string, data: Uint8Array): string | null {
  if (!data.length) return 'the file is empty';
  if (kind !== 'music' && kind !== 'sample' && data.length > 0x10000) return `it's ${data.length.toLocaleString('en')} bytes: more than the C64's 64 KB`;
  switch (kind) {
    case 'sprites': {
      let n: number;
      try { n = readSpriteFile(name, data).sprites.length; } catch (e) { return (e as Error).message; }
      return !n ? 'there are no sprites in it' : n > 256 ? `it has ${n} sprites: up to 256 fit` : null;
    }
    case 'charset': {
      const n = data.length > 2048 && data.length <= 2050 ? data.length - 2 : data.length;
      return n > 2048 || n % 8 ? 'a character set is up to 2048 bytes, 8 for each character' : null;
    }
    case 'picture': return pictureSize(data.length) ? null : 'a picture is a Koala (10003 bytes) or Art Studio (9009 bytes) file';
    case 'music': return /^[PR]SID/.test(String.fromCharCode(...data.subarray(0, 4))) ? null : 'it isn\'t a SID tune';
    case 'sample': { const d = decodeSample(data, undefined, name); return typeof d === 'string' ? `it ${d}` : null; }
    case 'asm': return data.includes(0) ? 'it isn\'t a text file' : null;
    default: return null;
  }
}

/** What a file looks like. sure: nothing to ask; no: it can't be used, and why. */
export function detectAsset(name: string, data: Uint8Array): { kind: AssetKind; sure: boolean } | { no: string } {
  const ext = extOf(name), n = data.length;
  const head = String.fromCharCode(...data.subarray(0, 4));
  if (!n) return { no: 'the file is empty' };
  if (/^(png|jpe?g|gif|bmp|webp)$/.test(ext)) return { no: 'pictures from a PC aren\'t converted yet: save it as a Koala (.koa) or Art Studio (.art) file' };
  if (ext === 'ctm') return { no: 'CharPad projects aren\'t read yet: export the character set and the map from CharPad as binary files' };
  const ok = (kind: AssetKind, sure: boolean) => {
    const why = sure ? whyNot(kind, name, data) : null;
    return why ? { no: why } : { kind, sure };
  };
  if (/^(asm|s|a|inc|a65|s65|asm65)$/.test(ext)) return ok('asm', true);
  if (head.startsWith('SPD')) return ok('sprites', true);
  if (head === 'PSID' || head === 'RSID') return ok('music', true);
  if (head === 'RIFF' || ext === 'wav') return ok('sample', true);
  if (ext === '64c') return ok('charset', true);
  if (/^(koa|kla|koala|art)$/.test(ext) || n === 10003 || n === 9009) return ok('picture', true);
  // plain bytes: a guess to start from
  if (n > 0x10000) return { no: whyNot('data', name, data)! };
  if (pictureSize(n)) return ok('picture', false);
  if (/spr/i.test(name) && !whyNot('sprites', name, data)) return ok('sprites', false);
  if (/map|level|maze|screen/i.test(name) || n === 1000) return ok('map', false);
  if (ext === 'chr' || /char|font/i.test(name) || n === 2048 || n === 2050) return ok(whyNot('charset', name, data) ? 'data' : 'charset', false);
  if (ext === 'prg' && n % 64 === 2) return ok('sprites', false);
  return ok('data', false);
}

/** A likely width for a map: a screen's 40 when that divides it. */
export function guessWidth(n: number): number { return [40, 32, 64, 80, 20, 16].find((w) => n % w === 0) ?? 40; }

// ------------------------------------------------------------- names and frame numbers
const usable = (n: string) => !RESERVED.has(n) && !COMMAND_WORDS.has(n) && NAMED[n] === undefined && !n.startsWith('c_');
const wordsIn = (text: string) => new Set(text.split('\n').flatMap((l) => bare(l).toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []));

/** Why a name can't be used for a new file, or null when it's fine. */
export function badAssetName(name: string, text: string): string | null {
  const n = name.toLowerCase();
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) return 'A name is letters, numbers and _, starting with a letter';
  if (!usable(n)) return `"${name}" already means something in EMUL8R BASIC`;
  if (listAssets([text]).some((a) => a.name.toLowerCase() === n)) return `There's already a file called "${name}"`;
  return null;
}

/** A name for a file that nothing in the program uses: level-1.bin gives level_1. */
export function freeAssetName(file: string, text: string): string {
  const used = wordsIn(text);
  let base = file.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[a-z]/.test(base)) base = `file_${base}`.replace(/_$/, '');
  if (base.startsWith('c_')) base = `my_${base}`;
  for (let k = 1; ; k++) { const n = k > 1 ? `${base}${k}` : base; if (usable(n) && !used.has(n)) return n; }
}

/** The first run of `count` free frame numbers (from 13, where the examples start), or -1. files: what's been read, by path. */
export function freeFrames(scripts: string[], files: ReadonlyMap<string, Uint8Array>, count: number): number {
  const text = scripts.join('\n'), taken = new Set<number>();
  const value = (t: string): number | undefined => {
    if (/^\d+$/.test(t)) return Number(t);
    if (/^\$[0-9a-f]+$/i.test(t)) return parseInt(t.slice(1), 16);
    if (!/^[a-z_][a-z0-9_]*$/i.test(t)) return undefined;
    const c = new RegExp(`^\\s*const\\s+${t}\\s*=\\s*(\\d+|\\$[0-9a-f]+)`, 'im').exec(text);
    return c ? value(c[1]) : undefined;
  };
  for (const m of text.matchAll(/^\s*sprite\s+define\s+([$\w]+)/gim)) { const f = value(m[1]); if (f !== undefined) taken.add(f); }
  for (const a of listAssets(scripts)) {
    const f = a.kind === 'sprites' ? value(a.frame ?? '') : undefined, d = files.get(a.path);
    if (f === undefined) continue;
    let n = 1;
    try { if (d) n = readSpriteFile(a.path, d).sprites.length; } catch { /* the compiler says so */ }
    for (let i = 0; i < n; i++) taken.add(f + i);
  }
  for (const from of [13, 0]) for (let f = from; f + count <= 256; f++) {
    let i = 0;
    while (i < count && !taken.has(f + i)) i++;
    if (i === count) return f;
    f += i;
  }
  return -1;
}

// ------------------------------------------------------------- lines
export function includeLine(kind: AssetKind, path: string, o: { name?: string; frame?: number; width?: number }): string {
  if (kind === 'sprites') return `include sprites "${path}" at ${o.frame ?? 13}`;
  if (kind === 'asm') return `include asm "${path}"`;
  return `include ${kind} "${path}" as ${o.name}${kind === 'map' ? ` width ${o.width ?? 40}` : ''}`;
}

/** Where a new include line goes in the start script: after the includes at its top, else before its first command. */
export function includeSpot(text: string): number {
  const lines = text.split('\n');
  let last = -1, first = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = bare(lines[i]).trim();
    if (/^(procedure|function)\b/i.test(l)) { if (first < 0) first = i; break; }
    if (INCLUDE.test(lines[i])) last = i;
    if (l && first < 0) first = i;
  }
  return last >= 0 ? last + 1 : first >= 0 ? first : lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

// ------------------------------------------------------------- paths
export const isFullPath = (p: string) => /^([a-z]:)?[\\/]/i.test(p);

/** The file as seen from a folder ("gfx/ship.spd"), or '' when it isn't in it. */
export function pathInside(file: string, dir: string): string {
  const f = file.replace(/\\/g, '/'), d = dir.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
  const same = /^([a-z]:|\/\/)/i.test(d) ? f.toLowerCase().startsWith(d.toLowerCase()) : f.startsWith(d);
  return same ? f.slice(d.length) : '';
}

/**
 * Why an included file can't be found, and what to do about it. folder: where it was looked for ('' = the program
 * isn't saved, so nowhere); names: the files in there (null = there's no such folder).
 */
export function missingFile(path: string, folder: string, names: string[] | null): string {
  if (!folder) return `Can't find "${path}": this program isn't saved yet, so there's no folder to look in. Save it, and put the file in the same folder`;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1, name = path.slice(cut).toLowerCase();
  if (!names) return `Can't find "${path}": there's no folder ${folder}`;
  // Windows hides the end of names (COWBOY.koa.png shows as COWBOY.koa), and one is easily left out or mixed up
  const stem = (n: string) => (n.indexOf('.') > 0 ? n.slice(0, n.indexOf('.')) : n), others = names.filter((n) => !/\.ubp?$/i.test(n));
  const near = [(n: string) => n === name, (n: string) => n.startsWith(name + '.'), (n: string) => stem(n) === stem(name)]
    .map((like) => others.filter((n) => like(n.toLowerCase()))).find((l) => l.length) ?? [];
  return `Can't find "${path}" in ${folder}. ${near.length ? `Did you mean ${near.slice(0, 3).map((n) => `"${path.slice(0, cut)}${n}"`).join(' or ')}?` : 'Put the file there, or write its full path'}`;
}

// ------------------------------------------------------------- little pictures
/** px: C64 colours, 255 = see-through */
export interface Thumb { w: number; h: number; px: Uint8Array }

export function assetThumb(kind: AssetKind, name: string, data: Uint8Array, width = 40): Thumb | null {
  if (whyNot(kind, name, data)) return null;
  const make = (w: number, h: number, at: (x: number, y: number) => number): Thumb => {
    const px = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = at(x, y);
    return { w, h, px };
  };
  const pair = (b: number, x: number) => (b >> (6 - (x & 6))) & 3, bit = (b: number, x: number) => (b >> (7 - (x & 7))) & 1;
  if (kind === 'sprites') {
    const spd = data[0] === 0x53 && data[1] === 0x50 && data[2] === 0x44 ? readSpd(data) : null;
    const d = readSpriteFile(name, data).sprites[0], s = spd?.sprites[0];
    return make(24, 21, (x, y) => {
      const b = d[y * 3 + (x >> 3)];
      return s?.mc ? [255, spd!.mc1, s.colour, spd!.mc2][pair(b, x)] : bit(b, x) ? s?.colour ?? 1 : 255;
    });
  }
  if (kind === 'charset') {
    const d = data.length > 2048 ? data.subarray(2) : data;
    return make(32, 24, (x, y) => (bit(d[(1 + (y >> 3) * 4 + (x >> 3)) * 8 + (y & 7)] ?? 0, x) ? 1 : 255));
  }
  if (kind === 'picture') {
    const d = data.length === 10003 || data.length === 9009 ? data.subarray(2) : data, koala = d.length === 10001;
    return make(320, 200, (x, y) => {
      const c = (y >> 3) * 40 + (x >> 3), b = d[c * 8 + (y & 7)], s = d[8000 + c];
      return koala ? [d[10000] & 15, s >> 4, s & 15, d[9000 + c] & 15][pair(b, x)] : bit(b, x) ? s >> 4 : s & 15;
    });
  }
  if (kind === 'map') return make(Math.min(width, 80), Math.max(1, Math.min(50, Math.ceil(data.length / width))), (x, y) => { const v = data[y * width + x]; return v === undefined ? 255 : v & 15; });
  return null;
}
