// Go back (the versions of a program that compiled) and Help > How to update, in the real app.
// After npm run build: node tools/history-test.cjs
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-test-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ui: { newsSeen: '9.9.9', updateCheck: false }, ub: { open: true } }));
  fs.mkdirSync(path.join(dir, 'proj', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'proj', 'main.ub'), 'include asm "sub/a.asm"\nprint "ONE"\nflash\nhelper\n');
  fs.writeFileSync(path.join(dir, 'proj', 'more.ub'), 'procedure helper()\n  print "H"\nend procedure\n');
  fs.writeFileSync(path.join(dir, 'proj', 'sub', 'a.asm'), 'flash:\n  inc $d020\n  rts\n');
  fs.writeFileSync(path.join(dir, 'proj', 'emul8r-project.json'), JSON.stringify({ format: 'emul8r-project', version: 1, name: 'proj', main: 'main.ub' }));
  fs.writeFileSync(path.join(dir, 'other.ub'), 'print "OTHER"\n');
  const go = (round) => new Promise((done) => {
    const p = require('node:child_process').spawn(require('electron'), [__filename], { windowsHide: true, stdio: 'inherit', env: { ...process.env, H_DIR: dir, H_ROUND: round, C64EMUL8R_WORKAREA: '1400,900', C64EMUL8R_CAPTURE: path.join(dir, 'x.png') + '|60000|0' } });
    p.on('close', (code) => done(code ?? 1));
  });
  (async () => {
    const a = await go('1'), b = a ? 1 : await go('2');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    process.exitCode = a || b;
  })();
  return;
}
// HIST_SHOT=folder: pictures of the menu and of How to update
const { app, dialog } = require('electron');
const D = process.env.H_DIR;
app.setPath('userData', D);
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(D, 'game.ub') });
async function test(dir, round) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), out = (window.testOut = []);
  const check = (name, ok, got) => { out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' ' + JSON.stringify(got)}`); };
  for (let i = 0; i < 200 && !window.app?.running; i++) await wait(50);
  await wait(400);
  const ed = window.app.ubEditor, s = window.app.settings.ub;
  const type = (t) => { ed.ta.focus(); ed.ta.setSelectionRange(0, ed.ta.value.length); document.execCommand('insertText', false, t); };
  const run = async () => { const r = await ed.run(); await settled(); return r; };
  const menu = async () => { $('.ub-back-btn').click(); await settled(); await wait(80); return [...document.querySelectorAll('.menu .ub-version')].map((x) => x.textContent); };
  const shut = () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  const pick = async (n) => { const m = await menu(); if (!m[n]) { check('there is a version ' + n, false, m); shut(); return; } document.querySelectorAll('.menu .ub-version')[n].closest('button').click(); await wait(250); };
  const settled = async () => { await ed.keeping; await ed.history.ready(); };
  const kinds = () => ed.history.list.map((v) => (v.ok ? 'O' : 'N')).join('');
  if (round === '2') {
    check('after a restart the project\'s list is there', ed.folder && ed.history.list.length === 3, [!!ed.folder, kinds()]);
    await ed.openPath(dir + '/game.ub'); await wait(150);
    check('and the saved program\'s', ed.history.list.length === 15, kinds());
    return out;
  }
  check('nothing to go back to at first', (await menu()).length === 0 && /Nothing to go back/.test($('.menu').textContent), $('.menu')?.textContent); shut();
  type('print "A"\n'); await run();
  type('print "B"\nprint 2\n'); await run(); await run();
  check('two versions; the same one twice is there once', kinds() === 'OO', kinds());
  type('prnt "C\n'); await run();
  check('one with a mistake is not kept', kinds() === 'OO', kinds());
  let m = await menu(); shut();
  check('the menu says when, and how different', m.length === 2 && m.every((x) => /^COMPILE OK .*today · \d+ lines? different$/.test(x)), m);
  await pick(1);
  check('go back', ed.ta.value === 'print "A"\n', ed.ta.value);
  check('what was there is kept as NOT COMPILED', kinds() === 'NOO' && ed.history.list[0].files[''] === 'prnt "C\n', kinds());
  check('it is checked again', !ed.problems.some((p) => p.kind === 'err'), ed.problems);
  m = await menu(); shut();
  check('the one on the screen is marked', /what you have now/.test(m[2]) && /^NOT COMPILED/.test(m[0]), m);
  await pick(0);
  check('and back to what was typed', ed.ta.value === 'prnt "C\n' && kinds() === 'NOO', [ed.ta.value, kinds()]);
  for (let i = 0; i < 12; i++) { type(`print ${i}\n`); await run(); }
  check('the last 10 that compiled', kinds().replace(/N/g, '').length === 10, kinds());
  for (let i = 0; i < 7; i++) { type(`print ${i} +\n`); await pick([...ed.history.list].findIndex((v) => v.ok)); }
  check('5 not compiled beside them', kinds().replace(/O/g, '').length === 5 && kinds().replace(/N/g, '').length === 10, kinds());
  type('print "SAVED"\n'); await run(); await ed.save(true); await wait(150);
  check('saving it in a file keeps the list', ed.history.list.length === 15 && s.path.endsWith('game.ub'), [kinds(), s.path]);
  type('print "NEXT"\n'); await pick(0);
  check('going back leaves the file alone', ed.ta.value === 'print "SAVED"\n' && new TextDecoder().decode(await window.host.readFile(s.path)) === 'print "SAVED"\n');
  { const p = ed.openPath(dir + '/other.ub'); await wait(150); [...document.querySelectorAll('.modal-back .btn')].find((b) => /Don.t save/.test(b.textContent))?.click(); await p; await wait(120); }
  check('another program has its own list', s.path.endsWith('other.ub') && ed.history.list.length === 0, [s.path, kinds()]);
  // a project in one file, made from this program
  await ed.mcpWrite({ name: 'two', start: 0, scripts: [{ name: 'main', text: 'greet\n' }, { name: 'more', text: 'procedure greet()\nend procedure\n' }] }, true); await wait(120);
  check('a new program starts with an empty list', !ed.history.list.length, kinds());
  await run(); ed.proj.scripts[1].text = 'procedure greet()\n  print "HI"\nend procedure\n'; ed.buildTextareas(); await run();
  check('a project: two versions', kinds() === 'OO', [kinds(), ed.problems, ed.history.key, s.scratch]);
  ed.show(1); ed.ta.focus(); await pick(1);
  check('a project goes back with all its scripts', ed.isProject && ed.proj.name === 'two' && ed.proj.scripts.length === 2 && ed.proj.scripts[1].text === 'procedure greet()\nend procedure\n' && ed.cur === 1 && ed.ta.value === ed.proj.scripts[1].text, ed.proj);
  const snap = ed.mcpSnapshot(), had = kinds();
  await ed.mcpWrite({ name: 'program', start: 0, scripts: [{ name: 'main', text: 'cls\n' }] }, false); await wait(80);
  await ed.mcpRestore(snap); await wait(150);
  check('undoing what Claude wrote brings its list back', kinds() === had && had.length === 2, [kinds(), had]);
  // a project folder with an assembler file
  await ed.openFolder(dir + '/proj/emul8r-project.json'); await wait(250);
  await run();
  await ed.openAsm('sub/a.asm'); { const ta = ed.asm.ta; ta.focus(); ta.setSelectionRange(0, ta.value.length); document.execCommand('insertText', false, 'flash:\n  inc $d021\n  rts\n'); }
  await wait(50); ed.show(ed.scriptAt('main.ub')); type('include asm "sub/a.asm"\nprint "TWO"\nflash\nhelper\n'); await run();
  const read = async (p) => new TextDecoder().decode(await window.host.readFile(dir + '/proj/' + p));
  check('a project folder: both versions', kinds() === 'OO' && Object.keys(ed.history.list[0].files).sort().join() === 'main.ub,more.ub,sub/a.asm', [kinds(), ed.history.list[0]?.files]);
  type('oops(\n'); await pick(1);
  check('goes back, assembler file too', ed.ta.value.includes('"ONE"') && ed.textOf('sub/a.asm').includes('$d020') && ed.asm.boxes.get('sub/a.asm').value.includes('$d020'), [ed.ta.value, ed.textOf('sub/a.asm')]);
  check('the files on disk wait for a save', (await read('main.ub')).includes('"TWO"') && (await read('sub/a.asm')).includes('$d021'));
  const r = await run();
  check('and it runs', !!r.result && (await read('main.ub')).includes('"ONE"') && (await read('sub/a.asm')).includes('$d020'), r.problem);
  check('it still has its list', kinds() === 'ONO', kinds());
  // Help > How to update
  $('[data-tour="help"]').click(); [...document.querySelectorAll('.menu button')].find((b) => b.textContent === 'How to update').click(); await wait(200);
  const t = $('.howto-update')?.textContent ?? '', exe = await window.host.exePath();
  check('How to update shows where the program is', !!exe && t.includes(exe) && document.querySelectorAll('.howto-update li').length > 0, [exe, t]);
  check('and where the settings are', t.includes(await window.host.userDataDir()), t);
  const b = $('.howto-update .modal').getBoundingClientRect();
  check('it fits the window', b.top >= 0 && b.bottom <= innerHeight, [b.top, b.bottom]);
  document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  check('Esc closes it', !$('.howto-update'));
  await wait(500);
  return out;
}
app.on('browser-window-created', (_e, win) => win.webContents.once('did-finish-load', async () => {
  let out = [];
  try { out = await win.webContents.executeJavaScript(`(${test})(${JSON.stringify(D.replace(/\\/g, '/'))}, ${JSON.stringify(process.env.H_ROUND)})`); } catch (e) { out = [...await win.webContents.executeJavaScript('window.testOut'), `FAIL  ${e}`]; }
  console.log(out.join('\n'));
  app.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
}));
setTimeout(() => { console.log('FAIL  took too long'); app.exit(1); }, 60000);
require(path.resolve(__dirname, '..', 'dist', 'main', 'main.js'));
