// The reference window gives the keyboard back when it closes, and the compile report opens, in the
// real app. After npm run build: node tools/reference-test.cjs
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-test-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ ui: { newsSeen: '9.9.9' }, ub: { open: true } }));
  const p = require('node:child_process').spawn(require('electron'), [__filename], { windowsHide: true, stdio: 'inherit', env: { ...process.env, REF_DIR: dir, C64EMUL8R_WORKAREA: '1400,900', C64EMUL8R_CAPTURE: path.join(dir, 'x.png') + '|60000|0' } });
  p.on('close', (code) => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); process.exitCode = code ?? 1; });
  return;
}
const { app } = require('electron');
app.setPath('userData', process.env.REF_DIR);
async function test() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), out = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' ' + got}`);
  for (let i = 0; i < 200 && !window.app?.running; i++) await wait(50);
  await wait(300);
  $('.tour-hello')?.remove();
  const ed = window.app.ubEditor, ta = ed.ta, open = () => !!$('.ub-ref');
  const key = (k) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
  const at = () => document.activeElement?.className || document.activeElement?.tagName;
  ta.focus(); ta.setSelectionRange(3, 3);
  for (let i = 1; i <= 3; i++) {
    key('F1'); check(`F1 opens the reference (${i})`, open() && $('.ub-ref').contains(document.activeElement), at());
    key('Escape'); check(`Esc gives the program the keyboard back (${i})`, !open() && document.activeElement === ta && ta.selectionStart === 3, at());
  }
  key('F1'); $('.ub-ref .modal-head button:last-child').click();
  check('so does its close button', !open() && document.activeElement === ta, at());
  $('.ub-ref-btn').focus(); $('.ub-ref-btn').click(); key('Escape');
  check('opened with its button: Esc goes to the program', !open() && document.activeElement === ta, at());
  $('[data-tour="help"]').click(); [...document.querySelectorAll('.menu button')].find((b) => b.textContent.includes('BASIC reference')).click(); await wait(50); key('Escape');
  check('opened from the Help menu: too', !open() && document.activeElement === ta, at());
  // moved aside: it stays open while the program is typed in
  window.app.settings.ui.refBox = { x: 700, y: 40, w: 600, h: 500 };
  key('F1'); ta.focus(); key('F1'); check('F1 again while it is open beside the program', document.querySelectorAll('.ub-ref').length === 1, at());
  key('Escape'); check('Esc closes it and goes back', !open() && document.activeElement === ta, at());
  key('F1'); const screen = $('#screen-wrap'); screen.focus(); $('.ub-ref .modal-head button:last-child').click();
  check('closed while the C64 has the keyboard: it keeps it', !open() && document.activeElement === screen, at());
  window.app.settings.ui.refBox = null;
  ta.focus(); key('F1'); [...document.querySelectorAll('.ub-ref-nav button')].find((b) => b.textContent === 'Limits').click();
  check('the Limits page', $('.ub-from-title')?.textContent === 'Limits' && document.querySelectorAll('.ub-ref-detail li').length > 8);
  // typing in the search box leaves the page for the list
  const s = $('.ub-ref-search'); s.value = 'explicit'; s.dispatchEvent(new Event('input'));
  check('a search from there finds commands', [...document.querySelectorAll('.ub-ref-row')].some((r) => r.textContent === 'option explicit'));
  s.focus(); key('Escape');
  // structures: fields after the dot, types after as
  const type = (t) => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); for (const c of t) document.execCommand('insertText', false, c); };
  const offered = () => ($('.ub-ac')?.hidden ? [] : [...document.querySelectorAll('.ub-ac-row b')].map((x) => x.textContent));
  const before = ta.value;
  ta.setSelectionRange(0, ta.value.length); document.execCommand('insertText', false, 'type enemy\n  x, y // place\n  name$\nend type\ndim foes(7) as enemy\n');
  type('dim boss as '); check('types are offered after as', offered().join() === 'enemy', offered().join());
  type('enemy'); ta.setRangeText('\n', ta.value.length, ta.value.length, 'end');
  type('foes(min(1, 2)).'); check('fields are offered after a dot', offered().join() === 'x,y,name$', offered().join());
  type('na'); check('and while typing one', offered().join() === 'name$', offered().join());
  key('Tab'); check('Tab puts it in', ta.value.endsWith('foes(min(1, 2)).name$'), ta.value.slice(-30));
  ta.setSelectionRange(0, ta.value.length); document.execCommand('insertText', false, 'type car'); key('Enter');
  check('Enter after type goes in a step', ta.value === 'type car\n  ', JSON.stringify(ta.value));
  type('x'); key('Enter'); type('end type'); key('Enter');
  check('and end type comes back out', ta.value === 'type car\n  x\nend type\n', JSON.stringify(ta.value));
  ta.setSelectionRange(0, ta.value.length); document.execCommand('insertText', false, before);
  // in a project the type can be in another script
  await ed.mcpWrite({ name: 'p', start: 0, scripts: [{ name: 'main', text: 'print 1\n' }, { name: 'more', text: 'type car\n  speed, name$\nend type\ndim cars(3) as car\n' }] }, true);
  { const t = ed.ta; t.focus(); t.setSelectionRange(t.value.length, t.value.length); for (const c of 'cars(1).') document.execCommand('insertText', false, c);
    check('fields of a type in another script', offered().join() === 'speed,name$', offered().join()); }
  await ed.mcpWrite({ name: 'p', start: 0, scripts: [{ name: 'main', text: before }] }, false);
  await ed.report();
  check('the compile report', /Result +compiled/.test($('.ub-report')?.textContent) && $('.ub-report').textContent.includes('Main program'), $('.ub-report')?.textContent);
  const b = $('.ub-report-box').getBoundingClientRect();
  check('it fits the window', b.top >= 0 && b.bottom <= innerHeight, [b.top, b.bottom, innerHeight]);
  return out;
}
app.on('browser-window-created', (_e, win) => win.webContents.once('did-finish-load', async () => {
  let out;
  try {
    out = await win.webContents.executeJavaScript(`(${test})()`);
    if (process.env.REF_SHOT) await new Promise((r) => setTimeout(r, 600));
    if (process.env.REF_SHOT) fs.writeFileSync(process.env.REF_SHOT, (await win.webContents.capturePage()).toPNG());
    out.push(...await win.webContents.executeJavaScript(`(() => { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); return [(!document.querySelector('.ub-report') && document.activeElement === window.app.ubEditor.ta ? 'PASS' : 'FAIL') + '  Esc closes the report and goes back to the program']; })()`));
  } catch (e) { out = [`FAIL  ${e}`]; }
  console.log(out.join('\n'));
  app.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
}));
setTimeout(() => { console.log('FAIL  took too long'); app.exit(1); }, 45000);
require(path.resolve(__dirname, '..', 'dist', 'main', 'main.js'));
