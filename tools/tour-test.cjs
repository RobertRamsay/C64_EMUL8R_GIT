// The quick tour and what's new, in the real app: every step must light up its buttons and keep its
// card in view and off them, on small screens too. After npm run build: node tools/tour-test.cjs
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.versions.electron) {
  const { spawn } = require('node:child_process');
  // first run / update / already seen, at different window sizes and with the toolbar's names on or off
  const cases = [['new', '1280,680', null], ['new', '800,600', null], ['update', '1366,728', { ui: { debugger: true }, ub: { open: true } }],
    ['new', '1280,680', { ui: { newsSeen: 'new', toolbarLabels: false } }], ['seen', '1600,850', { ui: { newsSeen: '0.4.62' } }]];
  Promise.all(cases.map(([want, area, settings]) => new Promise((done) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tour-test-'));
    if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
    // capture mode only so the runs don't hand over to each other; it is ended from here
    const p = spawn(require('electron'), [__filename], { windowsHide: true, env: { ...process.env, TOUR_DIR: dir, TOUR_WANT: want, C64EMUL8R_WORKAREA: area, C64EMUL8R_CAPTURE: path.join(dir, 'x.png') + '|60000|0' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (code) => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); console.log(`${want} at ${area}:\n${out.split('\n').filter((l) => /^(PASS|FAIL)/.test(l)).join('\n')}`); done(code); });
  }))).then((codes) => { const bad = codes.filter((c) => c !== 0).length; console.log(bad ? `tour: ${bad} run(s) failed` : 'tour: all passed'); process.exitCode = bad ? 1 : 0; });
  return;
}
const { app } = require('electron');
app.setPath('userData', process.env.TOUR_DIR);
async function test(want) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), out = [];
  const check = (name, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ' ' + JSON.stringify(got)}`);
  for (let i = 0; i < 200 && !window.app?.running; i++) await wait(50);
  await wait(300);
  // measured where it ends up, not while it slides there
  document.head.append(Object.assign(document.createElement('style'), { textContent: '.tour-light { transition: none !important; }' }));
  const hello = $('.tour-hello');
  check('the right greeting', want === 'seen' ? !hello : !!hello && hello.textContent.includes(want === 'new' ? 'quick tour' : 'Updated'), hello?.textContent);
  const menu = async (text) => { $('[data-tour="help"]').click(); [...document.querySelectorAll('.menu button')].find((b) => b.textContent.includes(text)).click(); await wait(50); };
  if (want === 'update') {
    hello.querySelector('button').click();
    check('what is new opens', !!$('.tour-news') && !$('.tour-hello'));
    const r = $('.tour-news').getBoundingClientRect();
    check('what is new fits', r.top >= 0 && r.bottom <= innerHeight, [r.top, r.bottom, innerHeight]);
    [...document.querySelectorAll('.tour-news button')].find((b) => b.textContent.includes('tour')).click();
  } else if (hello) hello.querySelector('button').click();
  else await menu('Quick tour');
  check('the tour opens', !!$('.tour-card') && !$('.tour-hello') && !$('.tour-news'));
  let steps = 0;
  for (; steps < 20 && $('.tour-card'); steps++) {
    await wait(60);
    const c = $('.tour-card').getBoundingClientRect(), l = $('.tour-light').getBoundingClientRect(), title = $('.tour-card h3').textContent;
    check(`${title}: card in view`, c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, [c.left, c.top, c.right, c.bottom]);
    check(`${title}: buttons lit, card off them`, l.width > 20 && l.right <= innerWidth + 4 && c.top >= l.bottom, [l.left, l.right, l.bottom, c.top]);
    const lost = $('.tour-light').dataset.at.split(' ').filter((t) => { const r = $(`#toolbar [data-tour="${t}"]`)?.getBoundingClientRect(); return !r?.width || r.left < l.left || r.right > l.right || r.top < l.top || r.bottom > l.bottom; });
    check(`${title}: every button is there and lit`, !lost.length, lost);
    [...document.querySelectorAll('.tour-card button')].pop().click();
  }
  check('eight steps, then it closes', steps === 8 && !$('.modal-back'), steps);
  await menu('Quick tour');
  const key = (k) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
  key('ArrowRight'); check('the right arrow goes on', $('.tour-card small').textContent.startsWith('2'), $('.tour-card small').textContent);
  key('Escape'); check('Esc closes it', !$('.tour-card'));
  check('no key reached the C64', !window.app.input.down.size);
  await menu('Coming from C64 BASIC'); check('Help opens the C64 BASIC page', $('.ub-from-title')?.textContent === 'Coming from C64 BASIC');
  check('greeted only once', window.app.settings.ui.newsSeen !== 'new' && window.app.settings.ui.newsSeen !== '', window.app.settings.ui.newsSeen);
  return out;
}
app.on('browser-window-created', (_e, win) => win.webContents.once('did-finish-load', async () => {
  let out;
  try { out = await win.webContents.executeJavaScript(`(${test})(${JSON.stringify(process.env.TOUR_WANT)})`); } catch (e) { out = [`FAIL  ${e}`]; }
  console.log(out.join('\n'));
  if (process.env.TOUR_SHOT) require('node:fs').writeFileSync(process.env.TOUR_SHOT, (await win.webContents.capturePage()).toPNG());
  app.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
}));
setTimeout(() => { console.log('FAIL  took too long'); app.exit(1); }, 45000);
require(path.resolve(__dirname, '..', 'dist', 'main', 'main.js'));
