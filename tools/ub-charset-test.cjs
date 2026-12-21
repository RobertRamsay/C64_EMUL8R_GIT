const fs = require('node:fs');
const path = require('node:path');
// Run with node tools/ub-charset-test.cjs after npm run build. Use a private
// profile so neither the real editor nor its recent files are touched.
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.resolve('dist/charset-test-'));
  try {
    const result = require('node:child_process').spawnSync(require('electron'), [__filename, '--user-data-dir=' + profile], {
      stdio: 'inherit', windowsHide: true, env: { ...process.env, C64EMUL8R_CAPTURE: '' },
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
  return;
}
const { app, dialog } = require('electron');
const dir = app.getPath('userData');
if (!path.basename(dir).startsWith('charset-test-')) throw Error('Run this test with node');
app.setPath('userData', dir);
const destinations = ['copy.64c', 'new.64c'];
dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(dir, destinations.shift()) });
async function test(root) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const assert = (v, msg) => { if (!v) throw Error(msg); console.log('PASS', msg); };
  const until = async (fn, msg) => {
    for (let i = 0; i < 150; i++) { if (fn()) return; await wait(20); }
    throw Error(msg);
  };
  await until(() => window.app?.ubEditor && app.c64.hasRoms, 'ROMs or editor unavailable');
  const ed = app.ubEditor;
  ed.setOpen(true, false);
  const file = name => root + '/' + name;
  const open = async name => {
    const text = 'include charset "' + name + '" as letters\ncharset letters\nprint "A"';
    await ed.replace({name:'program',start:0,scripts:[{name:'main',text}]},false,file('test.ub'),'test',text,false);
    assert(!ed.drawBtn.hidden && ed.drawBtn.textContent.includes('Edit character set'), 'editor link ' + name);
    ed.drawBtn.click();
    await until(() => document.querySelector('.ubpx-modal'), 'no dialog for ' + name);
  };
  const click = label => {
    const b = [...document.querySelectorAll('.ubpx-tools button, .ubpx-modal .modal-foot button')].find(b => b.textContent === label);
    if (!b) throw Error('missing ' + label);
    b.click();
  };
  const save = async (as = false) => {
    click(as ? 'Save as…' : 'Save');
    await until(() => !document.querySelector('.ubpx-status').textContent.match(/changed|not saved/), 'save failed');
    await wait(80);
    click('Close');
    await until(() => !document.querySelector('.ubpx-modal'), 'close failed');
    await wait(100);
  };
  const bytes = new Uint8Array(2048);
  bytes[8] = 0x1b;
  for (const [name, action, expected] of [['flip','Flip ↔',0xe4],['left','←',0x6c],['right','→',0xc6],['hires','Flip ↔',0xd8]]) {
    await window.host.writeFile(file(name),bytes);
    await open(name);
    if (name !== 'hires') click('Hires');
    click(action);
    click('Copy');
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));
    click('Paste');
    click('Clear');
    click('Undo');
    await save();
    const b = await window.host.readFile(file(name));
    assert(b.length === 2048 && b[8] === expected && b[16] === expected, name + ' pixels, copy/paste, undo and raw save ' + b[8] + '/' + b[16]);
  }
  const withHeader = new Uint8Array([0,0x38,...bytes]);
  await window.host.writeFile(file('old.64c'),withHeader);
  await open('old.64c');
  click('Invert');
  await save(true);
  const copy = await window.host.readFile(file('copy.64c'));
  assert(copy.length === 2050 && copy[1] === 0x38 && copy[10] === 0xe4 && (await window.host.readFile(file('old.64c')))[10] === 0x1b, 'Save as preserves header and original');
  assert(ed.ta.value.includes('"copy.64c"') && (await ed.mcpCompile()).ok, 'relative include compiles after Save as');
  await open('copy.64c');
  click('Clear');
  const grid = document.querySelector('.ubpx-grid');
  const rect = grid.getBoundingClientRect();
  grid.dispatchEvent(new MouseEvent('mousedown', {clientX:rect.left+16, clientY:rect.top+16}));
  window.dispatchEvent(new MouseEvent('mouseup'));
  await save();
  const edited = await window.host.readFile(file('copy.64c'));
  assert(edited[10] === 0x80 && edited[1] === 0x38, 'reopen, draw and save in place');
  await open('missing.64c');
  click('Clear');
  await save();
  const created = await window.host.readFile(file('missing.64c'));
  assert(created.length === 2050 && created[1] === 0x30 && created.slice(10,18).every(x => x === 0), 'create missing set');
  await window.host.writeFile(file('invalid'),new Uint8Array(2051));
  await ed.openCharset('invalid',0);
  assert(!document.querySelector('.ubpx-modal'), 'invalid size refused');
  const add = ed.newCharset();
  await until(() => document.querySelector('.ubpx-modal'), 'new dialog');
  click('Lower + upper case');
  await save();
  await add;
  assert(ed.ta.value.includes('include charset "new.64c" as font'), 'new include inserted');
  const fresh = await window.host.readFile(file('new.64c'));
  assert(fresh.length === 2050 && fresh.slice(2).every((b,i) => b === app.c64.chargen[2048+i]), 'lowercase ROM data');
  return 'done';
}
app.on('browser-window-created', (_,win) => {
  const wc = win.webContents;
  wc.on('console-message',(_,level,msg) => { if(msg.startsWith('PASS') || level >= 3) console.log(msg); });
  wc.once('did-finish-load', async () => {
    try {
      console.log(await wc.executeJavaScript('('+test.toString()+')('+JSON.stringify(dir.replaceAll('\\','/'))+')'));
      app.exit(0);
    } catch(e) { console.error(e); app.exit(1); }
  });
});
setTimeout(() => {console.error('timeout');app.exit(1)},20000);
require('../dist/main/main.js');
