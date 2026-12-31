// "A new version is out": looks at latest.json in the public repository when the app starts, and from
// the Help menu. Only the version number is fetched; nothing about the user or the machine is sent.
// latest.json is changed once a release's files are on itch, never before. Test: tools/update-test.cjs

import type { App } from '../app';
import { btn, h, toast } from './dom';

const LATEST = 'https://raw.githubusercontent.com/RobertRamsay/C64_EMUL8R_GIT/main/latest.json';
export const PAGE = 'https://polytricity.itch.io/c64emul8r';

function isNewer(a: string, b: string): boolean {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

async function latestVersion(): Promise<string> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 10000);
  try {
    const r = await fetch(LATEST, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const v: unknown = (await r.json())?.version;
    if (typeof v !== 'string' || !/^\d+\.\d+\.\d+$/.test(v)) throw new Error('no version in the answer');
    return v;
  } finally { clearTimeout(timer); }
}

/** At the start: quiet unless there is a newer version that wasn't skipped. asked: from the Help menu, so always answers. */
export async function checkForUpdate(app: App, asked = false): Promise<void> {
  const ui = app.settings.ui;
  if (!asked && !ui.updateCheck) return;
  let v: string;
  try { v = await latestVersion(); } catch {
    if (asked) toast('Could not check for updates. Are you online?', true, 5000);
    return;
  }
  if (!isNewer(v, __APP_VERSION__)) { if (asked) toast(`You have the latest version, ${__APP_VERSION__}`); return; }
  // switched off while it was looking, skipped before, or the tour is being offered in the same place
  if (!asked && (!ui.updateCheck || ui.updateSkipped === v || document.querySelector('.tour-hello'))) return;
  document.querySelector('.tour-hello')?.remove();
  const close = () => card.remove();
  const card = h('div', { class: 'tour-hello update-note', role: 'status' },
    h('b', {}, `Version ${v} is out`),
    h('span', {}, `You have ${__APP_VERSION__}. \u201cGet it\u201d opens the download page. Installed with the itch app? It updates C64EMUL8R for you.`),
    h('div', { class: 'row' },
      btn('Get it', { cls: 'primary small', onClick: () => { close(); window.host.openUrl(PAGE).catch(() => toast(`Could not open ${PAGE}`, true, 6000)); } }),
      btn('Later', { cls: 'small', title: 'Tell me again next time', onClick: close }),
      btn('Skip it', { cls: 'small', title: `Don\u2019t tell me about ${v} again`, onClick: () => { ui.updateSkipped = v; app.persist(); close(); } })));
  document.body.append(card);
}
