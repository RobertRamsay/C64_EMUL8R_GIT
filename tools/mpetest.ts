// .mpe programs (src/core/mpe): the file reader, and with MPE=<file.mpe> that program itself, started on a C64.
//   node build.mjs --tests && MPE=... node dist/tests/mpetest.js [seconds]
// LOG=1 lists what the C64 does with the window at $DF00; PPM=<file> writes the picture.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { C64 } from '../src/core/c64';
import { Cartridge } from '../src/core/cartridge';
import { lz4Block, MpePackage } from '../src/core/mpe/package';
import { missingServices } from '../src/core/mpe/host';
import { PALETTES } from '../src/core/palettes';
import { deserializeState, serializeState } from '../src/core/snapshot';

let fails = 0, n = 0;
const ok = (c: boolean, what: string, got?: unknown) => { n++; if (!c) { fails++; console.log('FAIL', what, got === undefined ? '' : JSON.stringify(got)); } };
const throws = (f: () => unknown, re: RegExp, what: string) => { try { f(); ok(false, what + ': no error'); } catch (e) { ok(re.test((e as Error).message), what, (e as Error).message); } };

const over = lz4Block(Uint8Array.from([0x32, 1, 2, 3, 3, 0, 0x10, 9]), 10);
ok(String(over) === '1,2,3,1,2,3,1,2,3,9', 'LZ4: a copy that overlaps itself', String(over));
ok(lz4Block(Uint8Array.from([0x10, 1, 2, 0]), 9) === null && lz4Block(Uint8Array.from([0x20, 1]), 2) === null, 'LZ4: damaged');
throws(() => new MpePackage(new Uint8Array(100)), /Not an .mpe/, 'another file');

const file = process.env.MPE;
const dir = [process.env.C64_ROMS, 'C:/Program Files (x86)/C64 Dev Machine/vice', 'C:/Program Files/GTK3VICE/', 'C:/Program Files/VICE'].find((d) => d && existsSync(join(d, 'C64', 'kernal')));

function screen(c: C64): string {
  const d018 = c.vic.peek(0xd018), base = (~c.cia2.peek(0xdd00) & 3) << 14 | (d018 & 0xf0) << 6, out: string[] = [];
  for (let y = 0; y < 25; y++) {
    let s = '';
    for (let x = 0; x < 40; x++) { const v = c.ram[base + y * 40 + x] & 127; s += v < 27 ? '@ABCDEFGHIJKLMNOPQRSTUVWXYZ'[v] : v >= 32 && v < 64 ? String.fromCharCode(v) : '.'; }
    out.push(s.trimEnd());
  }
  return out.join('\n');
}

if (file && dir) {
  const d = new Uint8Array(readFileSync(file)), p = new MpePackage(d), rom = (f: string) => readFileSync(join(dir, 'C64', f));
  for (const e of p.entries) ok(p.read(e.name)!.length === e.bytes, `${e.name} read`);
  const hurt = d.slice(); hurt[p.entries[0].offset + 9] ^= 1;
  throws(() => { const q = new MpePackage(hurt); for (const e of q.entries) q.read(e.name); }, /damaged/, 'a damaged file says so');
  console.log(`${p.title}: ${p.entries.map((e) => `${e.name} ${e.bytes}`).join(', ')}; needs ${missingServices(p).join(', ') || 'nothing that is missing'}`);
  const c = new C64(); c.loadRoms({ basic: rom('basic'), kernal: rom('kernal'), chargen: rom('chargen') });
  const cart = Cartridge.parse(d), m = cart.mpe!;
  if (process.env.LOG) { // each thing the C64 does with the window, the first time it does it
    const seen = new Set<string>(), log = (k: string) => { if (!seen.has(k)) { seen.add(k); console.log(`  ${c.cycles} ${k}`); } };
    const w = cart.writeIO2.bind(cart), r = cart.readIO2.bind(cart), b = cart.writeIO1.bind(cart);
    cart.writeIO2 = (a, v) => { if ((a & 255) >= 0xf0) log(`write ${a.toString(16)} = ${v}`); w(a, v); };
    cart.readIO2 = (a) => { const v = r(a); if ((a & 255) >= 0xf0) log(`read ${a.toString(16)} = ${v}`); return v; };
    cart.writeIO1 = (a, v) => { log(`write ${a.toString(16)} = ${v}`); b(a, v); };
  }
  c.attachCartridge(cart); c.hardReset();
  const t = performance.now(), secs = +(process.argv[2] ?? 6);
  while (c.cycles < secs * 985248) c.runFrame();
  const ms = performance.now() - t;
  console.log(screen(c));
  console.log(`status ${cart.ram[0xf5]}, ${m.error || 'no error'}, packet ${cart.ram[0xf7]}, ${m.instructions} ARM instructions, ${(secs * 1000 / ms).toFixed(1)} times real speed, PC $${c.cpu.pc.toString(16)}`);
  if (process.env.PPM) {
    const f = c.vic.framebuffer, W = 384, H = f.length / W | 0, o = Buffer.alloc(W * H * 3);
    for (let i = 0; i < W * H; i++) o.writeUIntBE(parseInt(PALETTES.Colodore[f[i] & 15], 16), i * 3, 3);
    writeFileSync(process.env.PPM, Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), o])); console.log(`picture ${W}x${H}`);
  }
  ok(!m.error && m.running, 'it runs', m.error);
  const frames = (k: number) => { while (k--) c.runFrame(); };
  if (/HOST DEMO/i.test(p.title)) {
    const s = screen(c);
    ok(/CONTENT CHECK: +PASS/.test(s), 'it read its file'); ok(/SAVE . READBACK: PASS/.test(s), 'it saved and read back'); ok(m.written.size > 0, 'the save is there', [...m.written.keys()]);
    c.joy2 = 0x10; frames(30); const fire = screen(c); c.joy2 = 0; frames(30);
    ok(/BITS: \$10 +FIRE: 1/.test(fire) && /BITS: \$00 +FIRE: 1/.test(screen(c)), 'the joystick gets there, and lets go', fire.split('\n').slice(10, 13));
    c.keyboard.set('A', true); frames(30); c.keyboard.set('A', false); frames(10);
    ok(!/LAST KEY: \$00/.test(screen(c)), 'and a key', screen(c).split('\n').slice(10, 13));
  }
  // the same from a snapshot, also through a file
  const state = c.saveState(), file2 = serializeState(state), again = () => { c.joy2 = 0x10; frames(20); c.joy2 = 0; frames(40); return screen(c) + c.cycles + ' ' + m.instructions + ' ' + cart.ram.join(); };
  const one = again(); c.loadState(state); const two = again(); c.loadState(deserializeState(file2)); const three = again();
  ok(one === two && one === three, 'the same again from a snapshot', [one === two, one === three]);
  const a = c.saveState().cart.mpe.cpu.pages, b = c.saveState().cart.mpe.cpu.pages;
  ok(a.every((x: Uint8Array, k: number) => x === b[k]), 'snapshots share what did not change');
  const ts = performance.now(); for (let k = 0; k < 20; k++) c.saveState(); console.log(`a snapshot takes ${((performance.now() - ts) / 20).toFixed(1)} ms`);
  c.hardReset(); frames(200); ok(!m.error && m.running, 'and after a reset', m.error);
} else console.log('(MPE not set: no .mpe program was tried)');
console.log(fails ? `${fails} of ${n} FAILED` : `.mpe: all ${n} passed`);
process.exit(fails ? 1 : 0);
