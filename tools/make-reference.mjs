// The EMUL8R BASIC command reference as a PDF, made from the catalogue behind the
// reference window (src/core/ubasic/catalogue.ts), so the two always say the same.
//
//   npm run reference:pdf   (after changing the catalogue; npm test says when it's needed)
//
// Writes assets/emul8r-basic-reference.pdf, which the app's reference window saves for the
// user, and a .sha256 of the catalogue it was made from.

import { app, BrowserWindow } from 'electron';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const id = (s) => 'c' + s.replace(/[^a-z0-9]/gi, '');

function page(CATALOGUE, CATEGORIES, FROM, INSIDE) {
  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const logo = readFileSync(join(root, 'assets', 'logo.svg'), 'utf8').replace(/<\?xml[^>]*>/, '');
  const of = (c) => CATALOGUE.filter((e) => e.cat === c);
  const entry = (e) => `<section class="e"><h3>${esc(e.name)}</h3><code class="syn">${esc(e.syntax)}</code><p>${esc(e.desc)}</p>
    ${e.range || e.reg ? `<p class="facts">${[e.range && `<b>Range</b> ${esc(e.range)}`, e.reg && `<b>Chip</b> ${esc(e.reg)}`].filter(Boolean).join(' &nbsp; ')}</p>` : ''}
    ${e.example ? `<pre>${esc(e.example.trimEnd())}</pre>` : ''}</section>`;
  // named values are short: a table
  const values = (list) => `<table>${list.map((e) => `<tr><td><code>${esc(e.name)}</code></td><td>${esc(e.desc)}</td></tr>`).join('')}</table>`;
  const from = `<div class="cat" id="from"><h2>Coming from C64 BASIC</h2><p>${esc(FROM.FROM_INTRO)}</p><h3 class="t">What works differently</h3><ul>${FROM.FROM_DIFFERENT.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>${FROM.FROM_GROUPS.map((g) => `<h3 class="t">${esc(g.title)}</h3><table class="from"><tr><th>C64 BASIC</th><th>EMUL8R BASIC</th></tr>${g.rows.map((r) => `<tr><td><pre>${esc(r.old)}</pre></td><td><pre>${esc(r.now)}</pre>${r.note ? `<small>${esc(r.note)}</small>` : ''}</td></tr>`).join('')}</table>`).join('')}</div>`;
  const points = (id, title, intro, groups) => `<div class="cat" id="${id}"><h2>${title}</h2><p>${esc(intro)}</p>${groups.map((g) => `<h3 class="t">${esc(g.title)}</h3><ul>${g.points.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`).join('')}</div>`;
  const inside = points('inside', 'How it works inside', INSIDE.INSIDE_INTRO, INSIDE.INSIDE_GROUPS), limits = points('limits', 'Limits', INSIDE.LIMITS_INTRO, INSIDE.LIMITS_GROUPS);
  const cats = CATEGORIES.filter((c) => of(c).length);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>EMUL8R BASIC command reference ${version}</title><style>
    body { font: 10pt/1.4 "Segoe UI", system-ui, sans-serif; color: #1b1b24; margin: 0; }
    .cover { height: 235mm; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; break-after: page; }
    .cover svg { width: 42mm; height: 42mm; } .cover h1 { font-size: 30pt; margin: 8mm 0 2mm; color: #352879; } .cover p { margin: 1mm 0; font-size: 12pt; color: #555; }
    .toc { break-after: auto; } .toc li { margin: 1.2mm 0; } .toc a { color: #352879; text-decoration: none; } .toc small { color: #777; }
    h2 { color: #352879; font-size: 17pt; border-bottom: .6mm solid #6c5eb5; padding-bottom: 1mm; margin: 0 0 4mm; break-after: avoid; }
    .cat { break-before: page; } .e { break-inside: avoid; margin: 0 0 5mm; }
    h3 { font: 600 12pt Consolas, Menlo, monospace; margin: 0 0 1mm; } p { margin: 1mm 0; } .facts { color: #555; font-size: 9pt; }
    code, pre { font-family: Consolas, Menlo, "DejaVu Sans Mono", monospace; font-size: 9pt; } .syn { color: #352879; }
    pre { background: #f3f2fa; border-left: .8mm solid #6c5eb5; margin: 1.5mm 0; padding: 1.5mm 3mm; white-space: pre-wrap; }
    .t { font-family: inherit; margin: 5mm 0 1mm; break-after: avoid; } li { margin: 1mm 0; } .from { table-layout: fixed; } .from th { text-align: left; font-size: 9pt; color: #555; } .from pre { background: none; border: 0; margin: 0; padding: 0; } .from small { color: #555; }
    table { border-collapse: collapse; width: 100%; } td { border-bottom: .2mm solid #ddd; padding: .8mm 3mm .8mm 0; vertical-align: top; } tr { break-inside: avoid; }
  </style></head><body>
  <div class="cover">${logo}<h1>EMUL8R BASIC</h1><p>Command reference</p><p>C64EMUL8R ${version} &middot; ${date}</p></div>
  <div class="toc"><h2>Contents</h2><p>In C64EMUL8R, press F1 on a word in the editor for its page, and Try it to run its example.</p>
    <ul><li><a href="#from">Coming from C64 BASIC</a></li>${cats.map((c) => `<li><a href="#${id(c)}">${esc(c)}</a> <small>${of(c).length}</small></li>`).join('')}<li><a href="#inside">How it works inside</a></li><li><a href="#limits">Limits</a></li></ul></div>
  ${from}
  ${cats.map((c) => `<div class="cat" id="${id(c)}"><h2>${esc(c)}</h2>${of(c).filter((e) => e.kind !== 'value').map(entry).join('')}${of(c).some((e) => e.kind === 'value') ? values(of(c).filter((e) => e.kind === 'value')) : ''}</div>`).join('')}
  ${inside}
  ${limits}
  </body></html>`;
}

app.whenReady().then(async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'emul8r-ref-'));
  try {
    await build({ entryPoints: ['catalogue', 'from-basic', 'inside'].map((n) => join(root, `src/core/ubasic/${n}.ts`)), bundle: true, format: 'esm', platform: 'node', outdir: tmp, outExtension: { '.js': '.mjs' }, logLevel: 'error' });
    const load = (n) => import(pathToFileURL(join(tmp, n + '.mjs')).href);
    const { CATALOGUE, CATEGORIES } = await load('catalogue'), FROM = await load('from-basic'), INSIDE = await load('inside');
    writeFileSync(join(tmp, 'ref.html'), page(CATALOGUE, CATEGORIES, FROM, INSIDE));
    const win = new BrowserWindow({ show: false });
    await win.loadFile(join(tmp, 'ref.html'));
    const pdf = await win.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', generateDocumentOutline: true, generateTaggedPDF: false,
      footerTemplate: `<div style="width:100%;font:8px sans-serif;color:#777;padding:0 15mm;display:flex;justify-content:space-between"><span>EMUL8R BASIC ${version}</span><span class="pageNumber"></span></div>`,
      margins: { top: 0.6, bottom: 0.7, left: 0.65, right: 0.65 },
    });
    const out = join(root, 'assets', 'emul8r-basic-reference.pdf');
    writeFileSync(out, pdf);
    writeFileSync(out + '.sha256', createHash('sha256').update(JSON.stringify([CATALOGUE, FROM.FROM_INTRO, FROM.FROM_DIFFERENT, FROM.FROM_GROUPS, INSIDE.INSIDE_INTRO, INSIDE.INSIDE_GROUPS, INSIDE.LIMITS_INTRO, INSIDE.LIMITS_GROUPS])).digest('hex') + '\n');
    console.log(`${out}: ${CATALOGUE.length} entries, ${Math.round(pdf.length / 1024)} KB`);
  } catch (e) { console.error(e); process.exitCode = 1; }
  rmSync(tmp, { recursive: true, force: true });
  app.exit(process.exitCode ?? 0);
});
