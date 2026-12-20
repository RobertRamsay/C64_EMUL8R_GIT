// Zip / 7z unpacking and the pick of what to start: node dist/tests/archivetest.js [archive...]
// With archives named, prints what C64EMUL8R would start from each.
import { deflateRawSync, constants } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRaw } from '../src/core/inflate';
import { findArchiveCfg, isArchive, planArchive, shortName, unpackArchive, unpackArchiveAll } from '../src/core/archive';
import { crc32 } from '../src/core/sevenzip';

let fails = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fails++; };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

if (process.argv.length > 2) {
  for (const p of process.argv.slice(2)) {
    const files = unpackArchive(new Uint8Array(readFileSync(p)));
    const plan = planArchive(files);
    console.log(`${p}\n  files: ${files.map((f) => `${f.name} (${f.data.length})`).join(', ')}`);
    console.log(plan ? `  start: ${plan.main.name} [${plan.kind}]  disks: ${plan.disks.map((d) => shortName(d.name)).join(', ') || '-'}  reu: ${plan.reu?.name ?? '-'}` : '  nothing to start');
  }
  process.exit(0);
}

// ---- inflate against zlib: random, repetitive and mixed data, every level and strategy
let seed = 1;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
const samples: Uint8Array[] = [
  new Uint8Array(0),
  new Uint8Array(70000).map(rnd),
  new Uint8Array(100000).map((_, i) => (i % 37) ^ (i >> 9)),
  new Uint8Array(200000).map((_, i) => (i % 1000 < 500 ? rnd() & 3 : 65)),
];
for (const [n, s] of samples.entries()) {
  for (const level of [0, 1, 6, 9]) {
    for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FIXED, constants.Z_HUFFMAN_ONLY]) {
      const z = new Uint8Array(deflateRawSync(s, { level, strategy }));
      let ok = false;
      try { ok = same(inflateRaw(z, n & 1 ? s.length : 0), s); } catch { /* fail */ }
      if (!ok) check(false, `inflate sample ${n} level ${level} strategy ${strategy}`);
    }
  }
}
check(fails === 0, 'inflate matches zlib on every sample, level and strategy');

// ---- a zip made here: stored and deflated members, a folder, macOS junk
function makeZip(entries: { name: string; data: Uint8Array; deflate: boolean }[]): Uint8Array {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const body = e.deflate ? deflateRawSync(e.data) : Buffer.from(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(crc32(e.data), 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(crc32(e.data), 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, name, body); central.push(ch, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

const d64 = (tag: number) => new Uint8Array(174848).map((_, i) => (i * tag) & 255);
const prg = new Uint8Array([0x01, 0x08, 0x0b, 0x08, 0x0a, 0x00, 0x9e, 0x32, 0x30, 0x36, 0x31, 0, 0, 0, 0x60]);
const reu = new Uint8Array(128 * 1024).fill(7);
const readme = new TextEncoder().encode('READ ME');

const game = makeZip([
  { name: 'GAME/', data: new Uint8Array(0), deflate: false },
  { name: 'GAME/README.txt', data: readme, deflate: true },
  { name: 'GAME/game.prg', data: prg, deflate: false },
  { name: 'GAME/game.d64', data: d64(3), deflate: true },
  { name: '__MACOSX/GAME/._game.d64', data: new Uint8Array(200), deflate: false },
]);
check(isArchive(game), 'a zip is seen as an archive');
let files = unpackArchive(game);
check(files.map((f) => f.name).join() === 'GAME/game.d64,GAME/game.prg', `zip: only the media, junk left out (${files.map((f) => f.name)})`);
check(same(files[0].data, d64(3)) && same(files[1].data, prg), 'zip: stored and deflated members unpack exactly');
let plan = planArchive(files);
check(plan?.main.name === 'GAME/game.d64' && plan.kind === 'd64', 'disk + program: the disk starts (saves go to it)');

plan = planArchive(unpackArchive(makeZip([
  { name: 'Game (Side 2).d64', data: d64(5), deflate: true },
  { name: 'Game Save Disk.d64', data: d64(9), deflate: true },
  { name: 'Game (Side 1).d64', data: d64(7), deflate: true },
])));
check(plan?.main.name === 'Game (Side 1).d64' && plan.disks.map((d) => d.name).join('|') === 'Game (Side 1).d64|Game (Side 2).d64|Game Save Disk.d64', 'disk set: side 1 first, the save disk last');

plan = planArchive(unpackArchive(makeZip([{ name: 'demo.prg', data: prg, deflate: false }, { name: 'demo.reu', data: reu, deflate: true }])));
check(plan?.main.name === 'demo.prg' && plan.reu?.name === 'demo.reu', 'program + REU image: REU loaded, program started');

check(planArchive(unpackArchive(makeZip([{ name: 'readme.txt', data: readme, deflate: true }]))) === null, 'nothing to start: null');

// ---- 7z, when 7-Zip is installed
const sevenZip = ['C:/Program Files/7-Zip/7z.exe', '/usr/bin/7z', '/opt/homebrew/bin/7z'].find(existsSync);
if (sevenZip) {
  const dir = mkdtempSync(join(tmpdir(), 'c64arc-'));
  try {
    writeFileSync(join(dir, 'tape.tap'), Buffer.concat([Buffer.from('C64-TAPE-RAW'), Buffer.alloc(5000, 0x30)]));
    writeFileSync(join(dir, 'intro.prg'), prg);
    for (const m of ['-m0=LZMA', '-m0=LZMA2', '-m0=Copy']) {
      const out = join(dir, `t${m.slice(4)}.7z`);
      execFileSync(sevenZip, ['a', '-bd', '-y', m, out, join(dir, 'tape.tap'), join(dir, 'intro.prg')], { stdio: 'ignore' });
      const a = new Uint8Array(readFileSync(out));
      files = unpackArchive(a);
      plan = planArchive(files);
      check(isArchive(a) && files.length === 2 && plan?.main.name === 'tape.tap' && same(files[0].data, prg), `7z ${m}: unpacked, the tape starts before the lone program`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
} else console.log('skip 7z (no 7-Zip installed)');

const cfgBytes = new TextEncoder().encode('REU Size=16 MB\n');
const u64Bytes = new Uint8Array([0x46, 0x55, 0x36, 0x34]);
const ultZip = makeZip([
  { name: 'GAME/game.prg', data: prg, deflate: false },
  { name: 'GAME/game.u64', data: u64Bytes, deflate: true },
  { name: 'GAME/game.cfg', data: cfgBytes, deflate: true },
  { name: 'GAME/README.txt', data: readme, deflate: true },
]);
const ultAll = unpackArchiveAll(ultZip);
const ultPlan = planArchive(unpackArchive(ultZip));
check(ultAll.length === 4 && ultPlan?.main.name === 'GAME/game.prg' && findArchiveCfg(ultAll, ultPlan.main.name)?.name === 'GAME/game.cfg', 'unpackArchiveAll keeps .u64/.cfg and findArchiveCfg matches .cfg');

console.log(fails ? `${fails} FAILED` : 'archive tests passed');
process.exit(fails ? 1 : 0);
