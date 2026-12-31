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
