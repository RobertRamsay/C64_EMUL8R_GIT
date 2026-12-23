// The list of included files (src/core/ubasic/assets.ts).   node build.mjs --tests && node dist/tests/assetstest.js
import { assetThumb, badAssetName, detectAsset, freeAssetName, freeFrames, includeLine, includeSpot, listAssets, missingFile, pathInside, whyNot, type AssetKind } from '../src/core/ubasic/assets';
import { compileProject } from '../src/core/ubasic/project';
import { writeSpd } from '../src/core/sprites';

let fails = 0, n = 0;
const ok = (c: boolean, what: string, got?: unknown) => { n++; if (!c) { fails++; console.log('FAIL', what, got === undefined ? '' : JSON.stringify(got)); } };
const is = (got: unknown, want: unknown, what: string) => ok(JSON.stringify(got) === JSON.stringify(want), what, got);
const zeros = (k: number) => new Uint8Array(k);

{ // reading the lines
  const a = listAssets(['cls\n  INCLUDE sprites "a b.spd" at SHIP // x: y\n\' include data "no.bin" as no\ninclude font "f.64c"', 'include map "m.bin" as Lvl width 32 : cls']);
  is(a.map((x) => [x.kind, x.path, x.script, x.line, x.name, x.frame, x.width, x.shared]),
    [['sprites', 'a b.spd', 0, 1, '', 'SHIP', undefined, false], ['charset', 'f.64c', 0, 3, 'font', undefined, undefined, false], ['map', 'm.bin', 1, 0, 'Lvl', undefined, 32, true]], 'list');
}
{ // what files are
  const spd = writeSpd({ sprites: [1, 2, 3].map(() => ({ data: zeros(64), mc: true, colour: 2 })), bg: 0, mc1: 1, mc2: 3 });
  const kind = (f: string, d: Uint8Array) => { const r = detectAsset(f, d); return 'no' in r ? 'no' : r.kind + (r.sure ? '!' : '?'); };
  is(kind('x.dat', spd), 'sprites!', 'spd by its head'); is(kind('f.64c', zeros(2050)), 'charset!', '64c'); is(kind('p.kla', zeros(10003)), 'picture!', 'koala');
  is(kind('p.kla', zeros(500)), 'no', 'koala of the wrong size'); is(kind('p.png', zeros(500)), 'no', 'png'); is(kind('c.ctm', zeros(500)), 'no', 'ctm');
  is(kind('m.asm', zeros(500)), 'no', 'asm that is not text'); is(kind('m.asm', new TextEncoder().encode('rts')), 'asm!', 'asm'); is(kind('x.bin', zeros(0)), 'no', 'empty'); is(kind('x.bin', zeros(70000)), 'no', 'too big');
  is(kind('maze.bin', zeros(1000)), 'map?', 'map guess'); is(kind('sprites.bin', zeros(128)), 'sprites?', 'sprite guess'); is(kind('x.bin', zeros(77)), 'data?', 'data guess'); is(kind('x.bin', zeros(2048)), 'charset?', 'charset guess');
  const v5 = spd.slice(); v5[3] = 5; is(kind('new.spd', v5), 'no', 'newer SpritePad');
  is(kind('t.sid', Uint8Array.from('PSID', (c) => c.charCodeAt(0))), 'music!', 'sid'); is(kind('w.wav', zeros(100)), 'no', 'broken wav');
  // frames
  const files = new Map([['a.spd', spd]]);
  is(freeFrames(['cls'], files, 2), 13, 'first frames'); is(freeFrames(['include sprites "a.spd" at 13\nsprite define 16\n#\nend define'], files, 2), 17, 'after a file and a define');
  is(freeFrames(['const S = 14\ninclude sprites "a.spd" at S'], files, 1), 13, 'fits before'); is(freeFrames(['const S = 14\ninclude sprites "a.spd" at S'], files, 2), 17, 'constant frame');
  is(freeFrames(['cls'], files, 243), 13, 'just fits from 13'); is(freeFrames(['cls'], files, 250), 0, 'only fits from 0'); is(freeFrames(['sprite define 100'], files, 200), -1, 'no room');
}
{ // names
  is(freeAssetName('C:\\x\\Level-1.bin', ''), 'level_1', 'name'); is(freeAssetName('level.bin', 'level = 1'), 'level2', 'name in use'); is(freeAssetName('level.bin', "' level\nprint \"level\""), 'level', 'only in a comment');
  is(freeAssetName('1942.sid', ''), 'file_1942', 'starts with a digit'); is(freeAssetName('print.bin', ''), 'print2', 'command word'); is(freeAssetName('c_red.bin', ''), 'my_c_red', 'colour name'); is(freeAssetName('日本.bin', ''), 'file', 'no letters');
  ok(!!badAssetName('print', '') && !!badAssetName('a b', '') && !!badAssetName('T', 'include data "x" as t') && !badAssetName('ok', ''), 'bad names');
}
{ // where the line goes
  is(includeSpot("' title\n\ncls"), 2, 'before the first command'); is(includeSpot('include data "a" as a\ncls\ninclude data "b" as b\ncls'), 3, 'after the last include');
  is(includeSpot('cls\nprocedure p()\ninclude sprites "x" at 1\nend procedure'), 0, 'not inside a procedure'); is(includeSpot("' only"), 1, 'only a comment'); is(includeSpot(''), 0, 'empty');
}
{ // paths
  is(pathInside('C:\\Games\\a\\gfx\\s.spd', 'c:/games/A'), 'gfx/s.spd', 'windows'); is(pathInside('/home/A/x', '/home/a'), '', 'case matters elsewhere'); is(pathInside('C:/ab/x', 'C:/a'), '', 'a longer folder name'); is(pathInside('/x', '/'), 'x', 'root');
}
{ // every line made compiles, wherever it's put
  const sid = zeros(0x7c + 2 + 10), text = 'PSID'; for (let i = 0; i < 4; i++) sid[i] = text.charCodeAt(i);
  sid.set([0, 2, 0, 0x7c, 0, 0, 0x10, 0, 0x10, 3, 0, 1, 0, 1], 4); sid.set([0, 0x10, 0x60, 0, 0, 0x60], 0x7c);
  const wav = zeros(44 + 64), dv = new DataView(wav.buffer), s4 = (o: number, s: string) => { for (let i = 0; i < 4; i++) wav[o + i] = s.charCodeAt(i); };
  s4(0, 'RIFF'); dv.setUint32(4, 100, true); s4(8, 'WAVE'); s4(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true); dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true); s4(36, 'data'); dv.setUint32(40, 64, true);
  const all: [AssetKind, string, Uint8Array][] = [['sprites', 'a.bin', zeros(128)], ['charset', 'b.64c', zeros(2050)], ['picture', 'c.koa', zeros(10003)], ['map', 'd.bin', zeros(1000)], ['music', 'e.sid', sid], ['sample', 'f.wav', wav], ['data', 'g.bin', zeros(9)], ['asm', 'h.asm', new TextEncoder().encode('go: rts')]];
  for (const [kind, file, data] of all) {
    is(whyNot(kind, file, data), null, `${kind} fits`);
    const src = "' hello\ncls\nprint 1".split('\n');
    src.splice(includeSpot(src.join('\n')), 0, includeLine(kind, file, { name: freeAssetName(file, src.join('\n')), frame: 13, width: 40 }));
    try { compileProject({ name: 'p', start: 0, scripts: [{ name: 'main', text: src.join('\n') }] }, { files: new Map([[file, data]]) }); ok(true, kind); } catch (e) { ok(false, `${kind} compiles`, (e as Error).message); }
    is(listAssets([src.join('\n')]).map((a) => [a.kind, a.path]), [[kind, file]], `${kind} listed`);
  }
}
{ // a file that isn't there
  const m = (p: string, names: string[] | null, dir = 'D:\\g') => missingFile(p, dir, names);
  ok(/isn't saved yet/.test(m('COWBOY.bitmap', null, '')), 'not saved', m('COWBOY.bitmap', null, ''));
  ok(/in D:\\g\. Did you mean "COWBOY\.bitmap\.koa"\?$/.test(m('COWBOY.bitmap', ['x.koa', 'COWBOY.bitmap.koa', 'cowboy.ub'])), 'a hidden ending', m('COWBOY.bitmap', ['COWBOY.bitmap.koa']));
  ok(/"gfx\/cowboy\.koa"\?$/.test(m('gfx/COWBOY.bitmap', ['cowboy.koa'])), 'another ending, in a folder', m('gfx/COWBOY.bitmap', ['cowboy.koa']));
  ok(/Did you mean "Cowboy\.koa"\?$/.test(m('COWBOY.KOA', ['Cowboy.koa', 'cowboy.koa.bak'])), 'capitals');
  ok(/Put the file there/.test(m('a.koa', ['cowboy.ub', 'a.ub'])), 'nothing like it'); ok(/no folder D:\\g/.test(m('a.koa', null)), 'no such folder');
}
{ // little pictures
  const k = zeros(10003); k[2] = 0b00011011; k[8002] = 0x25; k[9002] = 7; k[10002] = 6;
  is([...assetThumb('picture', 'k.koa', k)!.px.subarray(0, 9)], [6, 6, 2, 2, 5, 5, 7, 7, 6], 'koala colours');
  const s = zeros(64); s[0] = 0xa0; is([...assetThumb('sprites', 's.bin', s)!.px.subarray(0, 4)], [1, 255, 1, 255], 'sprite');
  ok(assetThumb('picture', 'x', zeros(5)) === null, 'no picture for a bad file');
}
console.log(fails ? `${fails} of ${n} FAILED` : `included files: all ${n} checks passed`);
process.exit(fails ? 1 : 0);
