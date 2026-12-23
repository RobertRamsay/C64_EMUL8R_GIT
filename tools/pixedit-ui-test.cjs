// Drawing in the debugger's Graphics panel, in the real app: window off the screen, private profile.
//   npm run build && node tools/pixedit-ui-test.cjs [folder for screenshots]
const fs = require('node:fs'), path = require('node:path');
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.resolve('dist/pixedit-test-'));
  try {
    const r = require('node:child_process').spawnSync(require('electron'), [__filename, '--user-data-dir=' + profile, '--shots=' + path.resolve(process.argv[2] || profile)], { stdio: 'inherit', windowsHide: true, timeout: 90000, env: { ...process.env, C64EMUL8R_CAPTURE: '' } });
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
  } finally { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); }
  return;
}
const { app } = require('electron');
const dir = app.getPath('userData');
if (!path.basename(dir).startsWith('pixedit-test-')) throw Error('Run this test with node');
app.setPath('userData', dir);
for (const f of ['disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(f);
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
const shots = process.argv.find((a) => a.startsWith('--shots=')).slice(8);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.on('browser-window-created', (_e, w) => {
  // off the screen and without focus: a hidden window gets no frames, so the C64 would not run
  w.show = () => {}; w.focus = () => {}; w.maximize = () => {}; w.setSkipTaskbar(true); w.setPosition(-6000, 0); w.showInactive();
  w.webContents.setBackgroundThrottling(false);
  w.webContents.once('did-finish-load', () => void run(w).then(() => app.exit(0), (e) => { console.error('FAIL', e.message); app.exit(1); }));
});
async function run(w) {
  const js = (s) => w.webContents.executeJavaScript(s);
  const eq = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`${what}: ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`); console.log('PASS', what); };
  const until = async (s, what) => { for (let i = 0; i < 200; i++) { if (await js(s).catch(() => false)) return; await wait(50); } throw Error('timed out: ' + what); };
  w.setContentSize(1500, 950);
  await until('!!(window.app && app.c64.hasRoms)', 'ROMs');
  await js('window.C64EMUL8R_NO_NOTICE = true; document.getElementById("welcome") && (document.getElementById("welcome").hidden = true); 0');
  await until('[18, 5, 1, 4, 25].every((v, i) => app.c64.ram[0x0400 + 200 + i] === v)', 'READY.');
  await js(`(() => { const d = app.debugger; if (!d.els.gfx || !d.els.gfx.isConnected) {
    const t = () => [...document.querySelectorAll('button, .tab')].find((b) => b.textContent.trim() === 'Graphics');
    if (!t() || !t().offsetParent) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F12', key: 'F12', bubbles: true }));
    setTimeout(() => t().click(), 400); } })()`);
  await until('!!(app.debugger.els.gfx && app.debugger.els.gfx.isConnected && app.debugger.els.gfx.offsetWidth)', 'Graphics tab');
  const mode = (m) => js(`(() => { const s = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'charset-vic')); s.value = '${m}'; s.dispatchEvent(new Event('change')); })()`);
  const click = (label) => js(`(() => { const b = [...document.querySelectorAll('.panel-head button')].find((b) => b.textContent.trim() === '${label}' && b.offsetParent); if (!b) throw Error('no button ${label}'); if (b.disabled) throw Error('${label} is disabled'); b.click(); })()`);
  /** a real mouse drag between view pixels */
  const drag = async (pts, button = 'left') => {
    const r = await js('(() => { const c = app.debugger.els.gfx; c.scrollIntoView({block:"nearest"}); const r = c.getBoundingClientRect(); return [r.left, r.top, r.width / c.width, r.height / c.height]; })()');
    const at = ([x, y]) => ({ x: Math.round(r[0] + (x + 0.5) * r[2]), y: Math.round(r[1] + (y + 0.5) * r[3]) });
    const ev = (type, p, extra) => w.webContents.sendInputEvent({ type, button, clickCount: 1, ...at(p), ...extra });
    ev('mouseMove', pts[0]); await wait(30);
    ev('mouseDown', pts[0]); await wait(40);
    for (const p of pts.slice(1)) { ev('mouseMove', p, { modifiers: [button + 'ButtonDown'] }); await wait(40); }
    ev('mouseUp', pts[pts.length - 1]); await wait(120);
  };
  const ram = (a, n) => js(`Array.from(app.c64.ram.slice(${a}, ${a + n}))`);
  const shot = async (name) => { await wait(200); fs.writeFileSync(path.join(shots, name), (await w.webContents.capturePage()).toPNG()); };

  // the ROM charset cannot be drawn on
  await mode('charset-vic'); await click('Draw');
  const low = await ram(0x1000, 0x800);
  await drag([[4, 4], [12, 4]]);
  eq(await ram(0x1000, 0x800), low, 'the ROM charset is not drawn on, nor the RAM under it');

  // a RAM charset at $3000, shown by the running machine
  await js('(() => { const c = app.c64; for (let i = 0; i < 0x800; i++) c.ram[0x3000 + i] = c.chargen[i]; c.write(0xd018, 0x1c); return 0; })()');
  await wait(200);
  const before = await ram(0x3000, 0x800);
  await mode('charset-vic');
  await drag([[0, 0], [15, 0]]);              // the top row of characters 0 and 1
  eq((await ram(0x3000, 9)).filter((_, i) => i === 0 || i === 8), [255, 255], 'a drag draws a line in the charset');
  await drag([[0, 0], [7, 0]], 'right');
  eq((await ram(0x3000, 1)), [0], 'the right button draws the background');
  await click('Undo'); eq(await ram(0x3000, 1), [255], 'Undo');
  await click('Redo'); eq(await ram(0x3000, 1), [0], 'Redo');

  // the text screen: the character under the mouse changes, and the C64's own picture with it
  await mode('screen');
  const code = (await ram(0x0400 + 41, 1))[0], row = 0x3000 + code * 8 + 7;
  const jiffy = () => js('app.c64.ram[0xa2] + app.c64.ram[0xa1] * 256');
  const c0 = await jiffy();
  await drag([[8, 15], [15, 15]]);            // column 1, row 1, bottom line
  eq(await ram(row, 1), [255], `the screen view draws in character ${code}`);
  await shot('pixedit-screen.png');
  if ((await jiffy()) === c0) throw Error('the machine stopped');
  console.log('PASS the program runs on while drawing');

  // Ctrl+Z over the picture undoes drawing (and does not rewind the machine)
  w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Z', modifiers: ['control'] }); w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Z', modifiers: ['control'] });
  await wait(200);
  eq(await ram(row, 1), [before[code * 8 + 7]], 'Ctrl+Z undoes the stroke');
  eq(await ram(0x3000, 1), [0], 'Ctrl+Z did not rewind the machine');
  await click('Revert all');
  eq(await ram(0x3000, 0x800), before, 'Revert all puts every byte back');

  // a multicolour bitmap at $2000
  await js('(() => { const c = app.c64; c.ram.fill(0, 0x2000, 0x3f40); c.write(0xd018, 0x18); c.write(0xd011, 0x3b); c.write(0xd016, 0x18); })()');
  await wait(200); await mode('bitmap-vic'); await wait(100);
  await js("document.querySelectorAll('.gfx-pen')[2].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))");
  await drag([[0, 2], [7, 2]]);              // not line 0: its top edge lies under the panel's header
  eq(await ram(0x2002, 1), [0xaa], 'pen 2 in a multicolour bitmap');
  await click('1x'); await wait(200);
  await drag([[16, 8], [100, 40], [40, 60]]);
  await shot('pixedit-bitmap.png');
  await click('Revert all');
  eq((await ram(0x2000, 8000)).some(Boolean), false, 'Revert all on the bitmap');
  await click('4x').catch(() => click('2x')); await wait(100);
  for (let i = 0; i < 3 && await js("[...document.querySelectorAll('.panel-head button')].some((b) => /^[24]x$/.test(b.textContent.trim()))"); i++) await js("[...document.querySelectorAll('.panel-head button')].find((b) => /^[24]x$/.test(b.textContent.trim())).click()");
  await js("document.querySelectorAll('.gfx-pen')[3].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))");

  const key = async (keyCode, extra = []) => { for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode, modifiers: ['control', ...extra] }); await wait(200); };
  const state = () => js('[app.debugger.gfxEdits.canUndo, app.debugger.gfxEdits.canRedo, app.debugger.gfxEdits.changed]');
  const none = [false, false, 0];

  // Ctrl+Z right after the Undo button went grey and lost the focus: still not a rewind
  await drag([[0, 2], [7, 2]]);
  await click('Undo');
  await js('app.pause(); document.activeElement.blur(); 0'); await wait(100);
  let kept = await js('app.rewind.length');
  await key('Z');
  eq(await js('app.rewind.length'), kept, 'Ctrl+Z with nothing to undo does not rewind');
  await key('Y');
  eq(await ram(0x2002, 1), [255], 'Ctrl+Y redoes');

  // paused: drawing works, and the machine stays where it is
  const cyc = await js('app.c64.cycles');
  await drag([[8, 2], [15, 2]]);
  eq([await ram(0x200a, 1), await js('app.c64.cycles'), await js('app.running')], [[255], cyc, false], 'drawing while paused');
  await shot('pixedit-paused.png');

  // a saved state of the same program: what it has can be undone, the rest redone
  await js('window.testState = app.c64.saveState(); 0');
  await drag([[16, 2], [23, 2]]);
  await js('app.loadStateObj(window.testState); 0'); await wait(100);
  eq([await ram(0x2012, 1), await state()], [[0], [true, false, 2]], 'a saved state of this program keeps its drawing');
  await click('Revert all');
  eq([await ram(0x2002, 1), await ram(0x200a, 1), await state()], [[0], [0], none], 'Revert all after loading the state');

  // rewind
  await drag([[0, 2], [7, 2]]);
  await js('app.running = true; app.updatePauseUi(); 0'); await wait(1500);
  await drag([[8, 2], [15, 2]]);
  await js('app.doRewind(); 0'); await wait(200);
  await js('app.pause(); 0');
  const [r1, r2] = [(await ram(0x2002, 1))[0], (await ram(0x200a, 1))[0]];
  eq((await state())[2], (r1 ? 1 : 0) + (r2 ? 1 : 0), 'after a rewind the count matches the memory');
  await click('Revert all');
  eq([await ram(0x2002, 1), await ram(0x200a, 1)], [[0], [0]], 'Revert all after a rewind');
  await js('app.running = true; app.updatePauseUi(); 0');

  // a file loaded over the drawing, with the same byte in one place
  await drag([[0, 2], [15, 2]]);
  await js('app.c64.injectPrg(Uint8Array.of(0x02, 0x20, 0xff), false); 0'); await wait(150);
  await click('Revert all');
  eq([await ram(0x2002, 1), await ram(0x200a, 1)], [[255], [0]], 'a file loaded over the drawing is left alone');

  // another program's memory, as from a snapshot file: the same bytes are not put back
  await js("window.stranger = (() => { const s = app.c64.saveState(), t = { ...s, ram: s.ram.slice() }; return t; })(); 0");
  await drag([[0, 2], [15, 2]]);
  await js('window.stranger.ram.set(app.c64.ram); app.loadStateObj(window.stranger); 0'); await wait(150);
  await key('Z');
  eq([await ram(0x200a, 1), await state()], [[255], none], 'a state from elsewhere starts the history afresh');

  // the program switches bank in the middle of a stroke: no line across the new picture
  await js('(() => { const c = app.c64; c.ram.fill(0, 0x2000, 0x3f40); c.ram.fill(0, 0x6000, 0x7f40); return 0; })()');
  const box = await js('(() => { const c = app.debugger.els.gfx, r = c.getBoundingClientRect(); return [r.left, r.top, r.width / c.width, r.height / c.height]; })()');
  const mouse = (type, x, y) => w.webContents.sendInputEvent({ type, button: 'left', clickCount: 1, x: Math.round(box[0] + (x + 0.5) * box[2]), y: Math.round(box[1] + (y + 0.5) * box[3]), ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
  mouse('mouseDown', 8, 40); await wait(60); mouse('mouseMove', 60, 40); await wait(60);
  await js('app.c64.write(0xdd00, 0x96); 0'); await wait(150);
  mouse('mouseMove', 200, 40); await wait(60); mouse('mouseUp', 200, 40); await wait(150);
  const inked = (a) => js(`app.c64.ram.slice(${a}, ${a} + 8000).filter(Boolean).length`);
  eq([await inked(0x2000) >= 6, await inked(0x6000)], [true, 1], 'a bank switch in the middle of a stroke');
  await click('Undo');
  eq([await inked(0x2000), await inked(0x6000)], [0, 0], 'one Undo puts both banks back');

  // RAM under the I/O chips: a charset at $D000 in bank 3
  await js('(() => { const c = app.c64; c.write(0xdd00, 0x94); c.write(0xd011, 0x1b); c.write(0xd016, 0x08); c.write(0xd018, 0x34); window.regs = Array.from(c.vic.regs); c.ram.fill(0, 0xd000, 0xd800); return 0; })()');
  await wait(200); await mode('charset-vic'); await wait(100);
  await drag([[0, 2], [7, 2]]);
  eq([await ram(0xd002, 1), await js('app.c64.vic.regs[2] === window.regs[2]')], [[255], true], 'RAM under the I/O chips is drawn on, not the chips');

  // reset: the next program starts with a clean slate, even where it has the same byte
  await js('app.reset(false); 0'); await wait(300);
  eq([await ram(0xd002, 1), await state()], [[255], none], 'after a reset the old drawing is not put back');
  await js('app.c64.write(0xd018, 0x1c); 0'); await wait(150);
  await drag([[0, 2], [7, 2]]);
  await js('app.reset(true); 0');
  const cold = await ram(0x3000, 0x800); await wait(200);
  eq([await state(), await ram(0x3000, 0x800)], [none, cold], 'a power cycle too');
  await key('Z');
  eq(await ram(0x3000, 0x800), cold, 'Ctrl+Z then changes nothing');

  // the picture stays put while the text beside the buttons changes, however narrow the panel
  for (const width of [1500, 1100, 900]) {
    w.setContentSize(width, 950); await wait(400);
    const tops = await js(`(() => { const c = app.debugger.els.gfx, t = app.debugger.els.gfxInfo, old = t.textContent; const y = ['', 'x', 'char $20 · $3107 · 12 bytes changed', 'Changes a character everywhere it is used · 1234 bytes changed'].map((s) => { t.textContent = s; return c.getBoundingClientRect().top; }); t.textContent = old; return y; })()`);
    eq(new Set(tops).size, 1, `the picture stays put, window ${width} wide`);
  }
  w.setContentSize(1500, 950); await wait(300);

  // ECM text: codes 64-255 draw in the first 64 characters
  await until('[18, 5, 1, 4, 25].every((v, i) => app.c64.ram[0x0400 + 200 + i] === v)', 'READY. again');
  await js('(() => { const c = app.c64; c.ram.fill(0, 0x3000, 0x3800); c.write(0xd018, 0x1c); c.write(0xd011, 0x5b); c.ram[0x400 + 45] = 0xc3; return 0; })()');
  await wait(200); await mode('screen'); await wait(100);
  await drag([[40, 10], [47, 10]]);
  eq([await ram(0x3000 + 3 * 8 + 2, 1), await ram(0x3000 + 0xc3 * 8 + 2, 1)], [[255], [0]], 'ECM text');
  await shot('pixedit-ecm.png');
}
require(path.resolve(__dirname, '../dist/main/main.js'));
