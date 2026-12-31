// Help > How to update: the steps for the kind of copy this is, where it is, and where the settings are.

import type { App } from '../app';
import { btn, h, toast } from './dom';
import { checkForUpdate, PAGE } from './update';

export type Copy = 'itch' | 'devmachine' | 'setup' | 'zip' | 'mac' | 'appimage' | 'deb' | 'other';

/** What kind of copy the program at this path is. beside: the names of the files in its folder. */
export function kindOfCopy(exe: string, beside: string[]): Copy {
  const p = exe.replace(/\\/g, '/').toLowerCase();
  if (/\/itch\/apps\//.test(p) || beside.includes('.itch')) return 'itch';
  if (/dev ?machine/.test(p)) return 'devmachine';
  if (p.endsWith('.app')) return 'mac';
  if (p.endsWith('.appimage')) return 'appimage';
  if (p.startsWith('/usr/') || p.startsWith('/opt/')) return 'deb';
  if (p.endsWith('.exe')) return beside.some((n) => /^uninstall\.exe$/i.test(n)) ? 'setup' : 'zip';
  return 'other';
}

const STEPS: Record<Copy, string[]> = {
  itch: ['This copy was installed with the itch app, which updates it by itself. To do it now, open the itch app, find C64EMUL8R in your library and choose Check for update.'],
  devmachine: ['This copy came with C64 Dev Machine and is updated together with it.', 'For the newest version on its own, download C64EMUL8R from its itch.io page.'],
  setup: ['Download the new setup (-win64-setup.exe) from the itch.io page.', 'Close C64EMUL8R.', 'Run the setup and keep the folder it suggests, so it replaces this copy. If it offers to uninstall the old version first, that\u2019s fine: your settings and programs stay.'],
  zip: ['Download the new zip (-win64.zip) from the itch.io page.', 'Close C64EMUL8R.', 'Unzip it, and copy everything in it into the folder shown here. Choose to replace the files that are there. Your shortcuts keep working, because the place stays the same.'],
  mac: ['Download the new .dmg from the itch.io page.', 'Quit C64EMUL8R.', 'Open the .dmg, drag C64EMUL8R to the folder shown here (usually Applications), and choose Replace.'],
  appimage: ['Download the new .AppImage from the itch.io page.', 'Close C64EMUL8R.', 'Put the new file in the folder shown here and allow it to run (its Properties, or chmod +x). Then you can delete the old one. If you start it with a shortcut, check that it points to the new file.'],
  deb: ['Download the new .deb from the itch.io page.', 'Close C64EMUL8R.', 'Open the file to install it over this version, or use: sudo apt install ./ and the file\u2019s name.'],
  other: ['Download the new version from the itch.io page.', 'Close C64EMUL8R.', 'Put the new version in the place of this one, shown here.'],
};

export async function howToUpdate(app: App): Promise<void> {
  const host = window.host;
  let exe = '', data = '', beside: string[] = [];
  try { exe = await host.exePath(); } catch { /* shown as not known */ }
  try { data = await host.userDataDir(); } catch { /* the same */ }
  try { beside = (await host.listDir(await host.dirname(exe))).map((x: { name: string }) => x.name); } catch { /* not needed */ }
  document.querySelector('.modal-back.howto-update')?.dispatchEvent(new Event('close'));
  const close = () => { back.remove(); if (!app.ubEditor.isFull) document.getElementById('screen-wrap')?.focus(); };
  const show = (p: string) => host.reveal(p).catch((e: unknown) => toast(`Could not show it: ${(e as Error).message ?? e}`, true, 5000));
  const place = (title: string, p: string, open: string) => [h('dt', {}, title),
    h('dd', {}, h('code', { class: 'howto-path' }, p || 'not known'), p ? btn('Show', { cls: 'small', title: open, onClick: () => void show(p) }) : null)];
  const done = btn('Done', { cls: 'primary', onClick: close });
  const back = h('div', { class: 'modal-back howto-update', onMousedown: (e: MouseEvent) => { if (e.target === back) close(); } },
    h('div', { class: 'modal tour-news' },
      h('div', { class: 'modal-head' }, h('h2', {}, 'How to update'), btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: close })),
      h('div', { class: 'howto-page' },
        h('ol', {}, ...STEPS[kindOfCopy(exe, beside)].map((s) => h('li', {}, s))),
        h('p', {}, 'Nothing of yours is lost. Your settings are in a folder of their own, and your programs stay where you saved them. A program you haven\u2019t saved yet is kept with the settings, but save it in a file to be safe.'),
        h('dl', {},
          h('dt', {}, 'This version'), h('dd', {}, __APP_VERSION__),
          ...place('This copy is here', exe, 'Show it in its folder'),
          ...place('Your settings are here', data, 'Show the folder'))),
      h('div', { class: 'modal-foot' },
        btn('Check for updates', { onClick: () => void checkForUpdate(app, true) }),
        btn('Open the download page', { onClick: () => { host.openUrl(PAGE).catch(() => toast(`Could not open ${PAGE}`, true, 6000)); } }), done)));
  back.addEventListener('close', close);
  document.body.append(back);
  done.focus();
}
