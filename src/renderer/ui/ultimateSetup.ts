// "Set up your C64 Ultimate": a step-by-step guide from the box to a program
// running on it. Menu names and steps follow the C64 Ultimate User's Guide
// (chapters 2 and 11). It finds the Ultimate on the network, reads its firmware
// and settings over its REST API, and can switch on what programs need.

import type { App } from '../app';
import { C64uError, c64uCompareVersions, c64uFind, c64uGetSetting, c64uInfo, c64uReadScreen, c64uSaveSettings, c64uSetSetting, type C64uFound, type C64uTarget } from '../c64u';
import { compile } from '../../core/ubasic/codegen';
import { btn, clear, h, toast } from './dom';

/** The newest C64 Ultimate firmware when this version came out (commodore.net/downloads, November 2026). */
export const C64U_FIRMWARE = '1.2.1';
const DOWNLOADS = 'commodore.net/downloads';

const HELLO = `// the test program of the setup guide
cls
border C_BLACK
background C_BLACK
ink C_LIGHT_GREEN
print at 8, 10, "HELLO FROM C64EMUL8R!"
ink C_WHITE
print at 4, 13, "YOUR C64 ULTIMATE IS CONNECTED."
for i = 1 to 150
  border i mod 16
  wait frame
next
border C_BLACK
forever
  wait frame
end forever
`;

const STEPS = ['Connect it', 'Switch on remote control', 'Find it', 'Check it over', 'Try it'];

/** What programs can use, and the setting that has to be on for it. `want` picks the value from the ones the machine offers. */
const FEATURES: { name: string; why: string; group: string; item: string; want: RegExp; ok?: RegExp }[] = [
  { name: 'Command Interface', why: 'Programs can talk to the Ultimate: its clock, palette, lights and files.', group: 'C64 and Cartridge Settings', item: 'Command Interface', want: /^Enabled$/ },
  { name: 'Turbo registers', why: 'Programs can set the CPU speed, up to 64 MHz (speed 48).', group: 'U64 Specific Settings', item: 'Turbo Control', want: /Turbo Registers/, ok: /Turbo Registers|Turbo ?Enable/ },
  { name: 'RAM Expansion Unit', why: 'Up to 16 MB of extra memory (reu store, reu fetch).', group: 'C64 and Cartridge Settings', item: 'RAM Expansion Unit', want: /^Enabled$/ },
  { name: 'Ultimate Audio', why: 'Sampled sounds next to the SID (play sample).', group: 'C64 and Cartridge Settings', item: 'Map Ultimate Audio $DF20-DFFF', want: /^Enabled$/ },
  { name: 'FTP File Service', why: 'Used to send programs: quicker, and leaves nothing behind on the Ultimate.', group: 'Network Settings', item: 'FTP File Service', want: /^Enabled$/ },
];

const steps = (...items: (string | Node)[]) => h('ol', { class: 'us-steps' }, ...items.map((x) => h('li', {}, x)));
const menuName = (t: string) => h('b', {}, t);
const line = (...x: (string | Node)[]) => h('span', {}, ...x);

export function openUltimateSetup(app: App, start = app.settings.ultimate.device ? 3 : 0): void {
  document.querySelector('.modal-back.us-back')?.dispatchEvent(new Event('close'));
  const u = app.settings.ultimate;
  let step = start, alive = true, turn = 0;
  const nav = h('div', { class: 'modal-nav' });
  const page = h('div', { class: 'modal-page us-page' });
  const prev = btn('Back', { onClick: () => show(step - 1) });
  const next = btn('Next', { cls: 'primary', onClick: () => (step === STEPS.length - 1 ? close() : show(step + 1)) });
  const close = () => { alive = false; back.remove(); };
  const back = h('div', { class: 'modal-back us-back' },
    h('div', { class: 'modal us' },
      h('div', { class: 'modal-head' }, h('h2', {}, 'Set up your C64 Ultimate'), btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: close })),
      h('div', { class: 'modal-body' }, nav, page),
      h('div', { class: 'modal-foot' }, prev, next)));
  back.addEventListener('close', close);
  STEPS.forEach((s, i) => nav.append(h('button', { onClick: () => show(i) }, `${i + 1}  ${s}`)));
  document.body.append(back);

  const target = (): C64uTarget => ({ ip: u.device.trim(), password: u.password });
  const say = (e: unknown) => (e instanceof C64uError ? e.message : String((e as Error).message ?? e));
  const use = (ip: string) => { u.device = ip; app.persist(); };

  function show(i: number): void {
    step = Math.max(0, Math.min(STEPS.length - 1, i));
    turn++;
    nav.querySelectorAll('button').forEach((b, k) => b.classList.toggle('active', k === step));
    prev.disabled = step === 0;
    next.querySelector('span')!.textContent = step === STEPS.length - 1 ? 'Done' : 'Next';
    clear(page);
    [connect, services, find, check, tryIt][step]();
    next.focus();
  }
  /** still showing the page this started on? (answers from the network can come late) */
  const still = (t: number) => alive && t === turn;

  function connect(): void {
    page.append(
      h('div', { class: 'page-title' }, 'Put your C64 Ultimate on your network'),
      h('p', {}, 'It has to be on the same home network as this computer. Wi-Fi and cable both work.'),
      h('h4', {}, 'With Wi-Fi'),
      steps(
        line('Push the ', menuName('Multi Function Switch'), ' up: the Ultimate\'s menu opens.'),
        line('Go to ', menuName('Wi-Fi Network Setup'), ' (W and S move up and down) and press RETURN.'),
        line('Choose ', menuName('Select AP from list'), '. It looks for networks for a moment.'),
        line('Pick yours, choose ', menuName('Connect'), ', type your Wi-Fi password and press RETURN.'),
        line('Press RUN/STOP to go back. At the bottom, ', menuName('Status'), ' should say ', menuName('Link Up'), '.')),
      h('p', { class: 'hint' }, 'Your network isn\'t listed? Hidden networks don\'t show: choose "Enter AP manually" and type its name. Most use WPA2 PSK.'),
      h('h4', {}, 'With a cable'),
      steps(line('Plug a network cable from your router into the back of the Ultimate. That\'s usually all: ', menuName('Wired Network Setup'), ' shows its address.')));
  }

  function services(): void {
    page.append(
      h('div', { class: 'page-title' }, 'Let this computer talk to it'),
      h('p', {}, 'The Ultimate only listens to other computers when you say so. This needs doing once.'),
      steps(
        line('In the Ultimate\'s menu, open ', menuName('Network Services & Timezone'), '.'),
        line('Set ', menuName('Web Remote Control Service'), ' to ', menuName('Enabled'), '.'),
        line('Set ', menuName('FTP File Service'), ' to ', menuName('Enabled'), ' as well.'),
        line('Leave the menu, and say yes when it asks to save the settings.')),
      h('p', { class: 'hint' }, 'Anyone on your home network can then reach the Ultimate. You can set a network password in the same menu; if you do, type it on the next page.'));
  }

  function find(): void {
    const t = turn;
    const list = h('div', { class: 'us-list' });
    const state = h('p', {});
    const ip = h('input', { class: 'inp', type: 'text', value: u.device, placeholder: '192.168.0.64', spellcheck: 'false', 'aria-label': 'IP address' }) as HTMLInputElement;
    const pass = h('input', { class: 'inp', type: 'password', value: u.password, 'aria-label': 'Network password' }) as HTMLInputElement;
    pass.addEventListener('change', () => { u.password = pass.value; app.persist(); });
    const row = (f: C64uFound) => h('div', { class: 'us-row' + (f.ip === u.device ? ' ok' : '') },
      h('span', { class: 'us-mark' }, f.ip === u.device ? '✓' : ''),
      h('span', { class: 'us-what' }, h('b', {}, f.locked ? 'An Ultimate with a network password' : f.product), h('span', {}, [f.hostname, f.ip].filter(Boolean).join(' · '))),
      f.ip === u.device ? h('span', {}, 'This one is used') : btn('Use this one', { cls: 'small primary', onClick: () => { use(f.ip); ip.value = f.ip; show(3); } }));
    const look = async () => {
      go.disabled = true;
      clear(list);
      state.textContent = 'Looking on your network… (a few seconds)';
      let found: C64uFound[] = [];
      let why = '';
      try { found = await c64uFind(u.password); } catch (e) { why = say(e); }
      if (!still(t)) return;
      go.disabled = false;
      // only one: that's it
      if (found.length === 1 && !u.device) { use(found[0].ip); ip.value = found[0].ip; }
      state.textContent = found.length ? (found.length === 1 ? 'Found it:' : `Found ${found.length}:`)
        : `None found${why ? ` (${why})` : ''}. Is it switched on, connected, and is Web Remote Control on (step 2)? Some networks keep Wi-Fi and cable devices apart: then type its address below.`;
      list.append(...found.map(row));
    };
    const go = btn('Find my Ultimate', { cls: 'primary', onClick: () => void look() });
    const connectTo = async () => {
      const at = ip.value.trim();
      if (!at) { toast('Type the address the Ultimate shows', true); return; }
      u.password = pass.value;
      state.textContent = `Asking ${at}…`;
      try {
        const f = await c64uInfo({ ip: at, password: u.password });
        if (!still(t)) return;
        use(at);
        clear(list).append(row(f));
        state.textContent = 'Connected:';
      } catch (e) { if (still(t)) state.textContent = say(e); }
    };
    ip.addEventListener('keydown', (e) => { if (e.key === 'Enter') void connectTo(); });
    page.append(
      h('div', { class: 'page-title' }, 'Find it on the network'),
      h('div', { class: 'us-go' }, go), state, list,
      h('h4', {}, 'Or type its address'),
      h('p', {}, 'The Ultimate shows it as "Active IP address" in its Wi-Fi or Wired Network Setup.'),
      h('div', { class: 'us-form' }, h('label', {}, 'IP address'), ip, h('label', {}, 'Network password'), pass, btn('Connect', { onClick: () => void connectTo() })),
      h('p', { class: 'hint' }, 'Leave the password empty unless you set one on the Ultimate.'));
    if (!u.device) void look();
    else void connectTo();
  }

  function check(): void {
    const t = turn;
    const list = h('div', { class: 'us-list' });
    const foot = h('div', {});
    page.append(h('div', { class: 'page-title' }, 'Check it over'));
    if (!u.device) { page.append(h('p', {}, 'No Ultimate chosen yet.'), btn('Find it first', { cls: 'primary', onClick: () => show(2) })); return; }
    page.append(list, foot);
    const row = (kind: 'ok' | 'warn' | 'wait', name: string, text: string, button?: HTMLElement) => h('div', { class: 'us-row ' + kind },
      h('span', { class: 'us-mark' }, kind === 'ok' ? '✓' : kind === 'warn' ? '!' : '…'), h('span', { class: 'us-what' }, h('b', {}, name), h('span', {}, text)), button);
    let changed = false;
    const offerSave = () => {
      if (changed) return;
      changed = true;
      const keep = btn('Keep these settings', { cls: 'primary', onClick: async () => {
        try { await c64uSaveSettings(target()); clear(foot).append(h('p', {}, '✓ Saved: the Ultimate keeps them after it is switched off.')); } catch (e) { toast(say(e), true, 5000); }
      } });
      clear(foot).append(h('p', {}, 'These are on until the Ultimate is switched off. To keep them for good, save its settings (this saves everything as it is set now):'), keep);
    };
    void (async () => {
      const wait = row('wait', 'Connecting', u.device);
      list.append(wait);
      let info: C64uFound;
      try { info = await c64uInfo(target()); } catch (e) {
        if (still(t)) wait.replaceWith(row('warn', 'No connection', say(e), btn('Find it again', { cls: 'small', onClick: () => show(2) })));
        return;
      }
      if (!still(t)) return;
      wait.replaceWith(row('ok', info.product, `Connected at ${info.ip}`));
      // the Ultimate 64 and II+ count their versions differently (3.x), so only a C64 Ultimate is compared
      const c64u = /^C64 Ultimate/i.test(info.product), old = c64u && c64uCompareVersions(info.firmware, C64U_FIRMWARE) < 0;
      list.append(row(old ? 'warn' : 'ok', `Firmware ${info.firmware}`,
        old ? `Version ${C64U_FIRMWARE} is out. It's worth updating: some features here need it.`
          : c64u ? (c64uCompareVersions(info.firmware, C64U_FIRMWARE) > 0 ? 'Newer than this version of C64EMUL8R knows.' : `Up to date (the newest known here is ${C64U_FIRMWARE}).`)
            : 'For this model, see ultimate64.com/Firmware for the newest.'));
      if (old) {
        list.append(h('div', { class: 'us-update' }, h('b', {}, 'How to update'), steps(
          line('On this computer, go to ', h('code', {}, DOWNLOADS), ' and download the Commodore 64 Ultimate firmware.'),
          'Unpack the .zip and copy the firmware file to a USB stick.',
          line('Put the stick in the Ultimate, open its ', menuName('Disk File Browser'), ' and go to the stick.'),
          line('Choose the firmware file, press RETURN and take ', menuName('Run Update'), '.'),
          line(menuName('Don\'t switch it off while it updates.'), ' It switches itself off at the end: switch it on again and come back here.'))));
      }
      for (const f of FEATURES) {
        const el = row('wait', f.name, f.why);
        list.append(el);
        let s: { current: string; values: string[] } | null = null;
        try { s = await c64uGetSetting(target(), f.group, f.item); } catch { /* this model hasn't got it */ }
        if (!still(t)) return;
        const value = s?.values.find((v) => f.want.test(v));
        if (!s || (!value && !(f.ok ?? f.want).test(s.current))) { el.remove(); continue; }
        const good = (f.ok ?? f.want).test(s.current);
        const on: HTMLButtonElement = btn('Switch on', { cls: 'small primary', onClick: async () => {
          on.disabled = true;
          try {
            await c64uSetSetting(target(), f.group, f.item, value!);
            if ((await c64uGetSetting(target(), f.group, f.item)).current !== value) throw new C64uError('The Ultimate did not take the setting: switch it on in its menu');
            if (!still(t)) return;
            shown.replaceWith(row('ok', f.name, f.why));
            offerSave();
          } catch (e) { on.disabled = false; toast(say(e), true, 5000); }
        } });
        const shown = row(good ? 'ok' : 'warn', f.name, good ? f.why : `Off. ${f.why}`, good ? undefined : on);
        el.replaceWith(shown);
      }
    })();
  }

  function tryIt(): void {
    const t = turn;
    const state = h('p', {});
    const go = btn('Run a test program on it', { icon: 'ultimate', cls: 'primary', onClick: async () => {
      if (!u.device) { show(2); return; }
      go.disabled = true;
      state.textContent = 'Sending…';
      const ok = await app.sendToUltimate({ name: 'hello.prg', data: compile(HELLO).prg });
      let seen = false;
      // look at its screen memory: is the program really running?
      for (let i = 0; ok && i < 8 && !seen && still(t); i++) {
        await new Promise((r) => setTimeout(r, 500));
        try { seen = (await c64uReadScreen(target())).includes('HELLO FROM C64EMUL8R!'); } catch { /* an older firmware can't be asked */ break; }
      }
      if (!still(t)) return;
      go.disabled = false;
      state.textContent = seen ? '✓ It works: the program is running on your Ultimate right now.'
        : ok ? 'Sent. Look at the Ultimate\'s screen: it should say HELLO.' : 'That didn\'t work. The message says why; step 4 checks the connection.';
    } });
    page.append(
      h('div', { class: 'page-title' }, 'Try it'),
      h('p', {}, 'This starts a small program on the Ultimate. Whatever it is doing now stops.'),
      go, state,
      h('h4', {}, 'From now on'),
      h('ul', { class: 'us-steps' },
        h('li', {}, 'In the EMUL8R BASIC editor, ', menuName('Run on Ultimate'), ' (Ctrl+Shift+Enter) compiles your program and starts it there.'),
        h('li', {}, 'Ctrl+Shift+U sends whatever runs in the emulator: games, demos, SID tunes and disks.'),
        h('li', {}, 'Examples 30, 32, 33 and 43 in the editor show what only an Ultimate can do.')),
      btn('Open the EMUL8R BASIC editor', { icon: 'code', onClick: () => { close(); app.ubEditor.toggle(true); } }));
  }

  show(start);
}
