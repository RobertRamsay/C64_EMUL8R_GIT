// The quick tour (one area of the window at a time), "What's new", and the small card that offers
// them: the tour to new users, what's new once after an update. All in the toolbar's Help menu.
// tools/tour-test.cjs checks that every step still finds its buttons, on small screens too.

import type { App } from '../app';
import { btn, h } from './dom';

/** The version NEWS is about. Change both together; a release with nothing to tell leaves them alone. */
const NEWS_VERSION = '0.4.70';
const NEWS: [string, string][] = [
  ['Structures', 'In EMUL8R BASIC, type keeps values that belong together under one name: foes(3).x, foes(3).y, foes(3).name$. Example 45 shows how.'],
  ['Sort a list', 'sort scores down puts numbers or texts in order, and sort table by score does it for structures. Example 46 is a high score table.'],
  ['More for BASIC', 'triangle and filled triangle, hex$ and bin$, either(condition, a, b) to pick one of two values, and keep for a procedure\u2019s variable that holds its value.'],
  ['Catch misspelt names', 'Put option explicit at the top of a BASIC program and every variable needs a dim first. A typing mistake is then an error, not a new variable.'],
  ['Print on a picture?', 'The BASIC editor now warns you when print would come out as coloured squares because a bitmap is on the screen, and says what to write instead.'],
  ['Go back', 'The BASIC editor keeps the last 10 versions of a program that compiled, with their time. Go back (the arrow beside Run) brings one back in a click, so you can try out an idea without saving first. What you had is kept too.'],
  ['How to update', 'In the Help menu: the steps for your copy, with the folder it is in and where your settings are.'],
  ['Compile report', 'In the editor, Save > Compile report lists sizes, addresses, every variable, and what your program never uses.'],
  ['Limits, in the reference', 'A new page says how big lists, texts, programs and everything else can get.'],
  ['C128 mode', 'Some C64 programs run at 2 MHz in the border when they find a C128. Switch on C128 mode in the speed button\u2019s menu and they do that here too.'],
  ['Hear about new versions', 'C64EMUL8R now looks for a new version when it starts, and tells you if there is one. You can switch that off in Settings > Machine.'],
  ['ROMs in different folders', 'Choosing VICE\u2019s C64 folder now finds the 1541 ROM beside it too. You can also pick each ROM file yourself in Settings > ROMs.'],
  ['Faster turbo', 'Programs that run at Ultimate turbo speeds need much less from your PC, because the time a program only spends waiting is skipped. The result is the same to the cycle.'],
  ['Better answers in the BASIC reference', 'Many commands say more, and a new page, How it works inside, explains interrupts, PAL and NTSC, machine code and the disk.'],
  ['PAL and NTSC', 'frame rate tells your program which one it runs on. timer and included tunes now keep the same time on both.'],
  ['Ultimate Space Harrier', 'Keep the game\u2019s D64, REU and BIN files in one folder and open the D64. C64EMUL8R recognises it, checks the files and sets up the machine for you.'],
  ['Names on the toolbar', 'Every button now says what it does. You can switch the names off in Settings > Video.'],
  ['C64 keys', 'A new menu for keys a PC doesn\u2019t have, like RUN/STOP, RESTORE and C=. It shows which PC key each one is on, and a click presses it.'],
  ['A window that fits', 'It opens to fit your screen, and then wherever you left it. Drag the line beside the debugger to share out the space.'],
  ['Coming from C64 BASIC?', 'The EMUL8R BASIC reference has a page that shows the BASIC you know beside the new one, and it can save a PDF to print. Type an old command and the editor tells you what to write instead.'],
  ['More room to write', 'Drag the panels under your code taller or shorter, or press Shrink. The reference can be moved aside while you type, and remembers your topic.'],
  ['Longer text', 'Put text size 255 at the top of a program for texts of up to 255 characters.'],
];

/** at: the data-tour names of the buttons to light up */
export const TOUR: { title: string; text: string; at: string[] }[] = [
  { title: 'Open something', at: ['open'], text: 'Load a game, disk, tape, cartridge or tune from here, or just drop the file on the window. The menu has some built-in demos to try.' },
  { title: 'While it runs', at: ['pause', 'reset', 'reboot', 'warp', 'speed', 'rewind', 'capture'], text: 'Pause it, reset the C64, or start the last file again. Warp skips slow loading, Rewind goes back a moment, and Capture saves pictures and your place in a game.' },
  { title: 'Keys and joysticks', at: ['joykeys', 'input', 'c64keys'], text: 'Input sets up a joystick, gamepad or keys to play with. Joy keys switches those keys off so you can type. C64 keys has the ones your keyboard is missing, like RUN/STOP and C=.' },
  { title: 'Write your own programs', at: ['code'], text: 'EMUL8R Code opens an editor beside the C64. Type in EMUL8R BASIC, which reads like plain English, or in assembler, and press Run. It has examples to start from and a reference for every command.' },
  { title: 'Look inside the C64', at: ['debugger'], text: 'The debugger shows what the machine is doing: its memory, sprites, sound and the code it is running. You can leave it closed until you need it.' },
  { title: 'C64 Ultimate', at: ['ultimate'], text: 'Extra features of the C64 Ultimate, like more memory and higher speeds. If you have a real one on your network, you can send programs to it from here.' },
  { title: 'Settings', at: ['settings'], text: 'The picture, sound, joysticks and everything else you can change.' },
  { title: 'Help, whenever you need it', at: ['help'], text: 'This tour is in here, with what\u2019s new, the BASIC reference and the keyboard shortcuts.' },
];

let closeTour: (() => void) | null = null;

export function startTour(app: App): void {
  closeTour?.();
  dismissGreeting();
  app.input.releaseAll();
  let step = 0;
  const light = h('div', { class: 'tour-light' });
  const card = h('div', { class: 'tour-card', role: 'dialog', 'aria-label': 'Quick tour' });
  const back = h('div', { class: 'modal-back tour' }, light, card);

  const place = () => {
    const rects = TOUR[step].at.map((t) => document.querySelector<HTMLElement>(`#toolbar [data-tour="${t}"]`)).filter((e) => e?.offsetWidth).map((e) => e!.getBoundingClientRect());
    light.hidden = !rects.length;
    const vw = window.innerWidth, vh = window.innerHeight, w = card.offsetWidth, tall = card.offsetHeight;
    if (!rects.length) { card.style.left = `${(vw - w) / 2}px`; card.style.top = `${(vh - tall) / 2}px`; return; }
    const l = Math.min(...rects.map((r) => r.left)) - 4, r = Math.max(...rects.map((x) => x.right)) + 4;
    const t = Math.min(...rects.map((x) => x.top)) - 4, b = Math.max(...rects.map((x) => x.bottom)) + 4;
    Object.assign(light.style, { left: `${l}px`, top: `${t}px`, width: `${r - l}px`, height: `${b - t}px` });
    card.style.left = `${Math.max(8, Math.min(vw - w - 8, (l + r - w) / 2))}px`;
    card.style.top = `${Math.max(8, Math.min(vh - tall - 8, b + 12))}px`;
  };
  const show = (n: number) => {
    step = n;
    light.dataset.at = TOUR[n].at.join(' ');
    const s = TOUR[n], last = n === TOUR.length - 1;
    const next = btn(last ? 'Done' : 'Next', { cls: 'primary', onClick: () => (last ? close() : show(n + 1)) });
    card.replaceChildren(h('small', {}, `${n + 1} of ${TOUR.length}`), h('h3', {}, s.title), h('p', {}, s.text),
      h('div', { class: 'row' }, last ? null : btn('Skip', { title: 'Close the tour (Esc). It stays in the Help menu', onClick: () => close() }), h('span', { class: 'tb-spacer' }),
        n ? btn('Back', { onClick: () => show(n - 1) }) : null, next));
    place();
    next.focus();
  };
  const keys = (e: KeyboardEvent) => {
    e.stopPropagation(); // not for the C64
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight' && step < TOUR.length - 1) { e.preventDefault(); show(step + 1); }
    else if (e.key === 'ArrowLeft' && step) { e.preventDefault(); show(step - 1); }
  };
  const close = () => {
    closeTour = null;
    back.remove();
    window.removeEventListener('resize', place);
    document.removeEventListener('keydown', keys, true);
    if (!app.ubEditor.isFull) document.getElementById('screen-wrap')?.focus();
  };
  closeTour = close;
  window.addEventListener('resize', place);
  document.addEventListener('keydown', keys, true);
  back.addEventListener('close', close);
  document.body.append(back);
  show(0);
}

export function showNews(app: App): void {
  dismissGreeting();
  document.querySelector('.modal-back.news')?.dispatchEvent(new Event('close'));
  const close = () => { back.remove(); if (!app.ubEditor.isFull) document.getElementById('screen-wrap')?.focus(); };
  const done = btn('Done', { cls: 'primary', onClick: close });
  const back = h('div', { class: 'modal-back news', onMousedown: (e: MouseEvent) => { if (e.target === back) close(); } },
    h('div', { class: 'modal tour-news' },
      h('div', { class: 'modal-head' }, h('h2', {}, `What\u2019s new in ${NEWS_VERSION}`), btn('', { icon: 'close', cls: 'icon small', title: 'Close (Esc)', onClick: close })),
      h('dl', {}, ...NEWS.flatMap(([t, d]) => [h('dt', {}, t), h('dd', {}, d)])),
      h('div', { class: 'modal-foot' }, btn('Take the quick tour', { onClick: () => { close(); startTour(app); } }), done)));
  back.addEventListener('close', close);
  document.body.append(back);
  done.focus();
}

function dismissGreeting(): void { document.querySelector('.tour-hello')?.remove(); }

/** Offered once: the tour to a new user, what's new after an update. It takes no keys from the C64. */
export function greet(app: App): void {
  const ui = app.settings.ui;
  if (ui.newsSeen === NEWS_VERSION) return;
  const fresh = ui.newsSeen === 'new';
  ui.newsSeen = NEWS_VERSION;
  app.persist();
  const go = btn(fresh ? 'Take the tour' : 'See what\u2019s new', { cls: 'primary small', onClick: () => (fresh ? startTour(app) : showNews(app)) });
  dismissGreeting(); // a note about a new version, while the ROMs were being found
  document.body.append(h('div', { class: 'tour-hello', role: 'status' },
    h('b', {}, fresh ? 'New here? Take a quick tour' : `Updated to ${NEWS_VERSION}`),
    h('span', {}, fresh ? 'One minute, and you can skip it. It\u2019s in the Help menu too.' : 'There are some new things to show you. They\u2019re in the Help menu too.'),
    h('div', { class: 'row' }, go, btn('No thanks', { cls: 'small', onClick: dismissGreeting }))));
}
