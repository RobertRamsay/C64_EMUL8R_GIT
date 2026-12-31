// Where the window opens (src/main/windowFit.ts): it must fit the display.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CATALOGUE } from '../src/core/ubasic/catalogue';
import { FROM_DIFFERENT, FROM_GROUPS, FROM_INTRO } from '../src/core/ubasic/from-basic';
import { INSIDE_GROUPS, INSIDE_INTRO, LIMITS_GROUPS, LIMITS_INTRO } from '../src/core/ubasic/inside';
import { fitWindow, type Rect } from '../src/main/windowFit';
let bad = 0;
const check = (name: string, ok: boolean, got?: unknown) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(got)}`); if (!ok) bad++; };
const inside = (r: Rect, a: Rect) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;
const area = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const same = (r: Rect, a: Rect) => r.x === a.x && r.y === a.y && r.width === a.width && r.height === a.height;

for (const [name, a] of [['1600x900 at 125%', area(0, 0, 1280, 680)], ['1366x768', area(0, 0, 1366, 728)], ['1366x768 at 150%', area(0, 0, 910, 472)], ['taskbar on the left', area(48, 0, 1232, 720)]] as const) {
  const r = fitWindow([a]); check(`first run fits ${name}`, inside(r, a), r);
}
const main = area(0, 0, 1920, 1040), second = area(1920, 0, 1280, 680), left = area(2000, 40, 1100, 600);
let r = fitWindow([area(0, 0, 2560, 1400)]); check('first run on a big display is 1400x900, centred', same(r, area(580, 250, 1400, 900)), r);
r = fitWindow([main, second], left); check('opens where it was left, second display', same(r, left), r);
r = fitWindow([main], left); check('that display is gone: centred', same(r, area(410, 220, 1100, 600)), r);
r = fitWindow([main], area(0, 0, 3000, 2000)); check('a size too big for the display is cut to it', same(r, main), r);
r = fitWindow([main], { width: 5 } as never); check('a damaged file counts as a first run', r.width === 1400, r);
check('the PDF reference matches the catalogue (if not: npm run reference:pdf)',
  readFileSync('assets/emul8r-basic-reference.pdf.sha256', 'utf8').trim() === createHash('sha256').update(JSON.stringify([CATALOGUE, FROM_INTRO, FROM_DIFFERENT, FROM_GROUPS, INSIDE_INTRO, INSIDE_GROUPS, LIMITS_INTRO, LIMITS_GROUPS])).digest('hex'));
if (bad) process.exit(1);
