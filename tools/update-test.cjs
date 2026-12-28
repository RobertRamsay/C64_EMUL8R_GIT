// The "new version is out" note in the real app, with made-up answers from the server.
// After npm run build: node tools/update-test.cjs
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const own = require('../package.json').version;
if (!process.versions.electron) {
  const { spawn } = require('node:child_process');
  const seen = (ui) => ({ ui: { newsSeen: own, ...ui } });
  // name, the server's answer, settings, should the note show at the start?
  const cases = [['newer', '{"version":"9.10.0"}', seen(), true], ['same', `{"version":"${own}"}`, seen(), false], ['older', '{"version":"0.4.9"}', seen(), false],
    ['skipped', '{"version":"9.10.0"}', seen({ updateSkipped: '9.10.0' }), false], ['off', '{"version":"9.10.0"}', seen({ updateCheck: false }), false],
    ['offline', 'OFFLINE', seen(), false], ['nonsense', '{"version":"<b>9.9.9</b>"}', seen(), false], ['first run', '{"version":"9.10.0"}', null, false]];
  const run = ([name, answer, settings, want]) => new Promise((done) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'update-test-'));
    if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
    const p = spawn(require('electron'), [__filename], { windowsHide: true, env: { ...process.env, UP_DIR: dir, UP_NAME: name, UP_ANSWER: answer, UP_WANT: want ? '1' : '', C64EMUL8R_CAPTURE: path.join(dir, 'x.png') + '|60000|0' } });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', (code) => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); console.log(`${name}:\n${out.split('\n').filter((l) => /^(PASS|FAIL)/.test(l)).join('\n')}`); done(code); });
  });
  (async () => {
    let bad = 0;
    for (let i = 0; i < cases.length; i += 4) bad += (await Promise.all(cases.slice(i, i + 4).map(run))).filter((c) => c !== 0).length;
    console.log(bad ? `update: ${bad} run(s) failed` : 'update: all passed'); process.exitCode = bad ? 1 : 0;
  })();
  return;
}
const { app, session, shell } = require('electron');
app.setPath('userData', process.env.UP_DIR);
const asked = [], opened = [];
shell.openExternal = async (u) => { opened.push(u); };
async function test(name, want, own) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)), $ = (q) => document.querySelector(q), out = [];
  const check = (n, ok, got) => out.push(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok ? '' : ' ' + JSON.stringify(got)}`);
  const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await wait(50); return !!f(); };
  for (let i = 0; i < 200 && !window.app?.running; i++) await wait(50);
  await wait(1000);
  const note = () => $('.update-note'), button = (t) => [...note().querySelectorAll('button')].find((b) => b.textContent === t);
  check('the note at the start', !!note() === want, note()?.textContent);
  if (name === 'first run') check('the tour is offered instead', !!$('.tour-hello'));
  const menu = () => { $('[data-tour="help"]').click(); [...document.querySelectorAll('.menu button')].find((b) => b.textContent.includes('Check for updates')).click(); };
  menu();
  if (name === 'same' || name === 'older') check('asked: says it is the latest', await until(() => document.body.textContent.includes('You have the latest version, ' + own)) && !note());
  else if (name === 'offline' || name === 'nonsense') check('asked: says it could not check', await until(() => document.body.textContent.includes('Could not check for updates')) && !note());
  else {
    check('asked: the note', await until(note) && document.querySelectorAll('.tour-hello').length === 1 && note().textContent.includes('9.10.0') && note().textContent.includes(own) && note().textContent.includes('itch app'), note()?.textContent);
    const r = note().getBoundingClientRect();
    check('it fits', r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && [...note().querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= r.right), r);
    window.shot = true; await wait(name === 'newer' ? 600 : 0);
    if (name === 'newer') { button('Skip it').click(); check('skipped', !note() && window.app.settings.ui.updateSkipped === '9.10.0'); }
    else if (name === 'skipped') { button('Get it').click(); await wait(200); check('Get it closes it', !note()); }
    else { button('Later').click(); check('Later closes it, skips nothing', !note() && window.app.settings.ui.updateSkipped === ''); }
  }
  return out;
}
app.on('browser-window-created', (_e, win) => {
  session.defaultSession.protocol.handle('https', (req) => {
    asked.push(req.url);
    return process.env.UP_ANSWER === 'OFFLINE' ? Response.error() : new Response(process.env.UP_ANSWER, { headers: { 'access-control-allow-origin': '*' } });
  });
  win.webContents.once('did-finish-load', async () => {
    const name = process.env.UP_NAME;
    let out;
    if (process.env.UP_SHOT && name === 'newer') { const t = setInterval(async () => { if (await win.webContents.executeJavaScript('window.shot')) { clearInterval(t); fs.writeFileSync(process.env.UP_SHOT, (await win.webContents.capturePage()).toPNG()); } }, 50); }
    try { out = await win.webContents.executeJavaScript(`(${test})(${JSON.stringify(name)}, ${!!process.env.UP_WANT}, ${JSON.stringify(own)})`); } catch (e) { out = [`FAIL  ${e}`]; }
    // one look at the start and one when asked; none at the start when it is switched off
    const n = name === 'off' ? 1 : 2, ok = asked.length === n && asked.every((u) => u.endsWith('/C64_EMUL8R_GIT/main/latest.json'));
    out.push(`${ok ? 'PASS' : 'FAIL'}  the server was asked ${n} time(s)${ok ? '' : ' ' + JSON.stringify(asked)}`);
    if (name === 'skipped') out.push(`${opened.length === 1 && opened[0] === 'https://polytricity.itch.io/c64emul8r' ? 'PASS' : 'FAIL'}  the itch page opens`);
    console.log(out.join('\n'));
    app.exit(out.some((l) => l.startsWith('FAIL')) ? 1 : 0);
  });
});
setTimeout(() => { console.log('FAIL  took too long'); app.exit(1); }, 25000);
require(path.resolve(__dirname, '..', 'dist', 'main', 'main.js'));
