// Electron main process: window, file access, settings and ROM discovery.

import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import { promises as fs, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { c64uFtpClean, c64uFtpPut, c64uRequest, c64uScan, type C64uFtpClean, type C64uFtpPut, type C64uRequest } from './c64u';
import { fitWindow, minSize, type WindowState } from './windowFit';
import { join, basename, dirname, delimiter, isAbsolute, resolve } from 'node:path';

let win: BrowserWindow | null = null;
const settingsFile = () => join(app.getPath('userData'), 'settings.json');

// ---------------------------------------------------------------- command line
/** Launch options. VICE's spellings are accepted so tools that drive x64sc
 *  (e.g. C64 Dev Machine) can pass the same arguments. */
export interface LaunchArgs { file?: string; reu?: number; reuImage?: string; sid2?: number; ultimateAudio?: boolean; warp?: boolean; attachOnly?: boolean; romDirs?: string[]; binmon?: boolean; binmonAddress?: string; debugStart?: boolean; entry?: number }

function parseArgs(argv: string[]): LaunchArgs {
  const a: LaunchArgs = {};
  const num = (s: string | undefined) => (s === undefined ? NaN : s.toLowerCase().startsWith('0x') || s.startsWith('$') ? parseInt(s.replace(/^\$|^0x/i, ''), 16) : parseInt(s, 10));
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const k = t.replace(/^--?/, '').toLowerCase();
    if (!t.startsWith('-')) {
      if (/\.(prg|p00|d64|g64|t64|tap|crt|sid|bin|c64s|zip|7z)$/i.test(t) && existsSync(t)) a.file = t;
      continue;
    }
    switch (k) {
      case 'autostart': if (argv[i + 1]) a.file = argv[++i]; break;
      case 'attach': if (argv[i + 1]) { a.file = argv[++i]; a.attachOnly = true; } break;
      case 'reu': if (a.reu === undefined) a.reu = 512; if (argv[i + 1] && /^\d+$/.test(argv[i + 1])) a.reu = num(argv[++i]); break;
      case 'reusize': a.reu = num(argv[++i]); break;
      case 'reuimage': case 'reu-image': a.reuImage = argv[++i]; if (a.reu === undefined) a.reu = 16384; break;
      case 'sid2': case 'sid2address': a.sid2 = num(argv[++i]); break;
      // the Ultimate's sample player at $DF20-$DFFF (C64 and Cartridge Settings > Map Ultimate Audio)
      case 'ultimateaudio': case 'uaudio': a.ultimateAudio = true; break;
      case 'warp': a.warp = true; break;
      // debug start: load the PRG and jump to its code without typing SYS/RUN (which writes to the screen at $0400)
      case 'debugstart': a.debugStart = true; break;
      case 'entry': case 'startaddress': { const v = num(argv[++i]); if (v >= 0 && v <= 0xffff) { a.entry = v; a.debugStart = true; } break; }
      // VICE binary monitor: -binarymonitor [-binarymonitoraddress ip4://127.0.0.1:6502]
      case 'binarymonitor': a.binmon = true; break;
      case 'binarymonitoraddress': a.binmonAddress = argv[++i]; a.binmon = true; break;
      // VICE's ROM search path (';' on Windows, ':' elsewhere). The Dev Machine
      // passes its bundled vice folder here on macOS.
      case 'directory': case 'romdir': a.romDirs = (argv[++i] ?? '').split(delimiter).filter(Boolean); break;
      default: break; // unknown VICE options (e.g. -sidextra 1) are ignored
    }
  }
  return a;
}
// macOS hands files opened from Finder or `open -a C64EMUL8R x.prg` over as
// open-file events instead of argv; one that arrives before the window waits here.
let openedFile: string | undefined;
const cliArgs = () => {
  const a = parseArgs(process.argv.slice(app.isPackaged ? 1 : 2));
  if (!a.file && openedFile) a.file = openedFile;
  return a;
};
app.on('open-file', (e, path) => {
  e.preventDefault();
  if (win && !win.webContents.isLoading()) win.webContents.send('launch-args', { file: path } satisfies LaunchArgs);
  else openedFile = path;
});

// One window: launching again (e.g. after every build) hands the file to the
// running emulator instead of starting a second copy.
if (!process.env.C64EMUL8R_CAPTURE && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const args = parseArgs(argv.slice(app.isPackaged ? 1 : 2));
  win.webContents.send('launch-args', args);
});

// The window's size and place, kept between runs. Not in settings.json: the page owns that one.
const windowFile = () => join(app.getPath('userData'), 'window.json');
function savedWindow(): WindowState | null {
  try { return JSON.parse(readFileSync(windowFile(), 'utf8')) as WindowState; } catch { return null; }
}
function saveWindow(w: BrowserWindow): void {
  try {
    mkdirSync(dirname(windowFile()), { recursive: true });
    writeFileSync(windowFile(), JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() } satisfies WindowState));
  } catch { /* the folder is not writable: it opens at the first-run size next time */ }
}

let closing = false;
function createWindow(): void {
  const capture = !!process.env.C64EMUL8R_CAPTURE;
  const main = screen.getPrimaryDisplay();
  let areas = [main, ...screen.getAllDisplays().filter((d) => d.id !== main.id)].map((d) => d.workArea);
  // Developer aid: C64EMUL8R_WORKAREA="1280,680" opens the window as if the display had only that much room
  const [aw, ah] = (process.env.C64EMUL8R_WORKAREA ?? '').split(',').map(Number);
  if (aw > 0 && ah > 0) areas = [{ x: 0, y: 0, width: aw, height: ah }];
  const at = fitWindow(areas, capture ? null : savedWindow());
  const min = minSize(aw > 0 && ah > 0 ? areas[0] : screen.getDisplayMatching(at).workArea);
  win = new BrowserWindow({
    x: at.x, y: at.y, width: at.width, height: at.height, minWidth: min.width, minHeight: min.height,
    backgroundColor: '#15171c',
    title: 'C64EMUL8R',
    icon: join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  if (at.maximized) win.maximize();
  // macOS needs an app menu for Cmd+Q and for Cmd+C / Cmd+V in text fields
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    : null);
  // the page saves settings and a changed disk before the window goes; a second close, or 5 s, closes it anyway
  win.on('close', (e) => {
    if (win && !capture) saveWindow(win);
    if (closing || !win || process.env.C64EMUL8R_CAPTURE || win.webContents.isLoading()) return;
    e.preventDefault();
    closing = true;
    win.webContents.send('app-closing');
    setTimeout(() => win?.destroy(), 5000);
  });
  win.on('closed', () => { win = null; });
  win.loadFile(join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && input.control && input.shift) win?.webContents.toggleDevTools();
  });
  // Developer aid: C64EMUL8R_CAPTURE="out.png|delayMs|optional js" saves a screenshot and quits
  const cap = process.env.C64EMUL8R_CAPTURE;
  if (cap) {
    const [out, delay, js] = cap.split('|');
    win.webContents.on('console-message', (_e, _lvl, msg) => console.log('[renderer]', msg));
    win.webContents.once('did-finish-load', async () => {
      const steps = (js ?? '').split(';;').filter(Boolean);
      const each = Number(delay || 3000) / (steps.length + 1);
      for (const s of steps) {
        await new Promise((r) => setTimeout(r, each));
        try { console.log('[eval]', JSON.stringify(await win!.webContents.executeJavaScript(s))); } catch (e) { console.log('[eval error]', e); }
      }
      await new Promise((r) => setTimeout(r, each));
      const img = await win!.webContents.capturePage();
      await fs.writeFile(out, img.toPNG());
      app.quit();
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

// ---------------------------------------------------------------- ROMs
const ROM_PATTERNS: Record<string, RegExp> = {
  basic: /^(basic|basic[-_. ].*|.*901226-01.*)(\.bin|\.rom)?$/i,
  kernal: /^(kernal|kernal[-_. ].*|.*901227-0[1-3].*)(\.bin|\.rom)?$/i,
  chargen: /^(chargen|char|characters|chargen[-_. ].*|.*901225-01.*)(\.bin|\.rom)?$/i,
  dos1541: /^(dos1541|d1541ii|1541|dos1541[-_. ].*|.*325302-01.*|.*901229-0[3-6].*)(\.bin|\.rom)?$/i,
};
const ROM_SIZES: Record<string, number[]> = { basic: [8192], kernal: [8192], chargen: [4096], dos1541: [16384, 32768] };
// VICE 3.6+ keeps every KERNAL and character set side by side by part number
// (kernal-251104-04.bin is the SX-64's), so try the standard C64 ones first.
const ROM_PREFERRED = /901227-03|901226-01|901225-01|325302-01\+901229-05/i;

/** Where a macOS app bundle keeps ROMs: VICE under share/vice, C64 Dev Machine
 *  under vice (its Included Files), older VICE builds under ROM. */
const bundleRomDirs = (bundle: string) =>
  ['share/vice', 'vice', 'ROM', ''].map((d) => join(bundle, 'Contents', 'Resources', d));

function viceDirs(): string[] {
  const out: string[] = [];
  const home = app.getPath('home');
  const mac = process.platform === 'darwin';
  // Bundled with C64 Dev Machine (Windows): <dm>/c64emul8r/C64EMUL8R.exe next to <dm>/vice/win
  if (app.isPackaged && process.platform === 'win32') {
    const dm = dirname(dirname(process.execPath));
    out.push(join(dm, 'vice', 'win'), join(dm, 'vice'));
  }
  const roots = mac ? ['/Applications', join(home, 'Applications'), join(home, 'Desktop'), join(home, 'Downloads')]
    : process.platform === 'win32' ? ['C:/Program Files', 'C:/Program Files (x86)', join(home, 'Desktop'), join(home, 'Downloads'), 'C:/']
    : ['/usr/share', '/usr/local/share', '/usr/lib', '/usr/local/lib', join(home, 'Desktop'), join(home, 'Downloads')];
  const add = (d: string) => { if (mac && /\.app$/i.test(d)) out.push(...bundleRomDirs(d)); else out.push(d, join(d, 'vice')); };
  for (const root of roots) {
    let entries: string[] = [];
    try { entries = readdirSync(root); } catch { continue; }
    for (const e of entries) {
      if (!/vice|c64|commodore/i.test(e)) continue;
      const d = join(root, e);
      add(d);
      // VICE's macOS download is a folder of apps (x64sc.app, vsid.app, ...)
      try { for (const sub of readdirSync(d)) if (/vice/i.test(sub) || (mac && /\.app$/i.test(sub))) add(join(d, sub)); } catch { /* ignore */ }
    }
  }
  return out;
}

async function findRomsIn(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const search = [dir, join(dir, 'C64'), join(dir, 'DRIVES'), join(dir, 'roms'), join(dir, 'ROM')];
  // VICE's own C64 or DRIVES folder was chosen: the other ROMs are in the one beside it
  if (/^(c64|drives)$/i.test(basename(dir))) search.push(join(dirname(dir), 'C64'), join(dirname(dir), 'DRIVES'));
  for (const d of search) {
    let entries: string[] = [];
    try { entries = readdirSync(d); } catch { continue; }
    entries.sort((a, b) => Number(!ROM_PREFERRED.test(a)) - Number(!ROM_PREFERRED.test(b)));
    for (const name of entries) {
      for (const [kind, re] of Object.entries(ROM_PATTERNS)) {
        if (found[kind] || !re.test(name)) continue;
        const p = join(d, name);
        try { if (ROM_SIZES[kind].includes(statSync(p).size)) found[kind] = p; } catch { /* ignore */ }
      }
    }
  }
  return found;
}

ipcMain.handle('roms:find', async (_e, preferred?: string) => {
  const dirs = [preferred, ...(cliArgs().romDirs ?? []), join(app.getPath('userData'), 'roms'), ...viceDirs()].filter(Boolean) as string[];
  const result: Record<string, string> = {};
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    const f = await findRomsIn(d);
    for (const k of Object.keys(f)) if (!result[k]) result[k] = f[k];
    if (result.basic && result.kernal && result.chargen && result.dos1541) break;
  }
  const data: Record<string, Uint8Array> = {};
  for (const [k, p] of Object.entries(result)) data[k] = new Uint8Array(await fs.readFile(p));
  return { paths: result, data };
});

ipcMain.handle('roms:palettes', async (_e, romPath?: string) => {
  const out: { name: string; text: string }[] = [];
  const dirs = new Set<string>();
  if (romPath) { dirs.add(dirname(romPath)); }
  for (const d of dirs) {
    try {
      for (const f of readdirSync(d)) if (f.toLowerCase().endsWith('.vpl')) out.push({ name: basename(f, '.vpl'), text: await fs.readFile(join(d, f), 'utf8') });
    } catch { /* ignore */ }
  }
  return out;
});

// ---------------------------------------------------------------- files
const MEDIA_FILTERS = [
  { name: 'C64 media', extensions: ['prg', 'p00', 'd64', 'g64', 'tap', 't64', 'crt', 'sid', 'bin', 'c64s', 'reu', 'zip', '7z'] },
  { name: 'All files', extensions: ['*'] },
];

ipcMain.handle('file:open', async (_e, opts?: { filters?: Electron.FileFilter[]; defaultPath?: string }) => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: opts?.filters ?? MEDIA_FILTERS, defaultPath: opts?.defaultPath });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  return { path: p, name: basename(p), data: new Uint8Array(await fs.readFile(p)) };
});

ipcMain.handle('file:read', async (_e, p: string) => new Uint8Array(await fs.readFile(p)));
ipcMain.handle('file:readText', async (_e, p: string) => fs.readFile(p, 'utf8'));

ipcMain.handle('file:save', async (_e, defaultName: string, data: Uint8Array, filters?: Electron.FileFilter[]) => {
  if (!win) return null;
  const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, data);
  return r.filePath;
});

ipcMain.handle('file:write', async (_e, p: string, data: Uint8Array) => { await fs.mkdir(dirname(p), { recursive: true }); await fs.writeFile(p, data); });

ipcMain.handle('dir:choose', async (_e, defaultPath?: string) => {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dir:list', async (_e, p: string) => {
  const entries = await fs.readdir(p, { withFileTypes: true });
  const out = [] as { name: string; isDir: boolean; size: number }[];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    let size = 0;
    if (!e.isDirectory()) { try { size = (await fs.stat(join(p, e.name))).size; } catch { /* ignore */ } }
    out.push({ name: e.name, isDir: e.isDirectory(), size });
  }
  return out;
});

// ---------------------------------------------------------------- project folders
ipcMain.handle('dir:make', async (_e, p: string) => { await fs.mkdir(p, { recursive: true }); });
/** Rename or move, never over another file (a change of capitals only is fine: it's the same file). */
ipcMain.handle('file:rename', async (_e, from: string, to: string) => {
  const there = await fs.stat(to).catch(() => null);
  if (there) {
    const self = await fs.stat(from);
    if (resolve(from).toLowerCase() !== resolve(to).toLowerCase() || self.ino !== there.ino || self.dev !== there.dev) throw new Error(`${basename(to)} is there already`);
  }
  await fs.mkdir(dirname(to), { recursive: true });
  await fs.rename(from, to);
});
/** To the Recycle Bin / Trash, never gone for good. */
ipcMain.handle('file:trash', (_e, p: string) => shell.trashItem(resolve(p)));
ipcMain.handle('file:reveal', (_e, p: string) => shell.showItemInFolder(resolve(p)));
ipcMain.handle('app:openUrl', async (_e, url: string) => { if (!/^https?:\/\//i.test(url)) throw new Error('not a web address'); await shell.openExternal(url); });
/** Where a program given by name only (java) is. Windows would look in the working folder first, and that's a project's: it could bring its own java.exe. */
function findProgram(name: string): string | null {
  if (process.platform !== 'win32' || /[\\/]/.test(name)) return name;
  const file = /\.exe$/i.test(name) ? name : `${name}.exe`;
  const dirs = (process.env.PATH ?? '').split(delimiter).map((d) => d.replace(/"/g, '').trim()).filter((d) => isAbsolute(d));
  return dirs.map((d) => join(d, file)).find((p) => existsSync(p)) ?? null;
}
/** Run a program (an assembler) without a window and give back what it printed. The words go to it as they are: no shell. */
ipcMain.handle('tool:run', (_e, program: string, args: string[], cwd: string, timeout: number) => new Promise((ok, fail) => {
  const t = Date.now(), path = findProgram(program);
  if (!path) { fail(new Error(`${program} wasn't found`)); return; }
  const child = execFile(path, args, { cwd, timeout, maxBuffer: 8 << 20, windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
    const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
    if (e?.code === 'ENOENT') { fail(new Error(`${program} wasn't found`)); return; }
    if (e && typeof e.code !== 'number') { fail(new Error(e.killed ? 'it took too long and was stopped' : e.message)); return; }
    ok({ code: e ? e.code : 0, output: new Uint8Array(Buffer.concat([stdout, stderr])), ms: Date.now() - t });
  });
  child.stdin?.end();
}));

ipcMain.handle('path:join', (_e, ...parts: string[]) => join(...parts));
ipcMain.handle('path:dirname', (_e, p: string) => dirname(p));
ipcMain.handle('app:home', () => app.getPath('home'));
ipcMain.handle('app:userData', () => app.getPath('userData'));
/** the program itself, as the user sees it: the .app on a Mac, the .AppImage on Linux */
ipcMain.handle('app:exe', () => process.env.APPIMAGE || app.getPath('exe').replace(/(\.app)\/Contents\/MacOS\/[^/]*$/, '$1'));
ipcMain.handle('app:args', () => cliArgs());

// ---------------------------------------------------------------- settings
ipcMain.handle('settings:load', async () => {
  try { return JSON.parse(await fs.readFile(settingsFile(), 'utf8')); } catch { return null; }
});
let settingsWrites: Promise<void> = Promise.resolve();
ipcMain.handle('settings:save', async (_e, s: unknown) => {
  const text = JSON.stringify(s, null, 2), file = settingsFile();
  // one at a time, through a second file: a crash halfway must not lose every setting
  settingsWrites = settingsWrites.catch(() => {}).then(async () => {
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file + '.new', text);
    await fs.rename(file + '.new', file).catch(() => fs.writeFile(file, text));
  });
  await settingsWrites;
});

ipcMain.handle('win:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });
ipcMain.handle('win:set-fullscreen', (_e, on: boolean) => { const was = !!win?.isFullScreen(); if (win && was !== !!on) win.setFullScreen(!!on); return was; });
ipcMain.handle('win:title', (_e, t: string) => { win?.setTitle(t); });
ipcMain.handle('win:close', () => { closing = true; win?.close(); });

// ---------------------------------------------------------------- binary monitor
// TCP side of the VICE binary monitor: bytes are relayed to the renderer, which
// speaks the protocol (src/core/binmon.ts).
let binmonServer: Server | null = null;
const binmonConns = new Map<number, Socket>();
let binmonNext = 1;
ipcMain.handle('binmon:listen', (_e, address: string) => new Promise<string | null>((resolve) => {
  if (binmonServer) { resolve(null); return; }
  const m = /^(?:ip4:\/\/)?([^:]*):?(\d*)$/.exec(address.trim());
  const host = m?.[1] || '127.0.0.1', port = Number(m?.[2] || 6502);
  const server = createServer((sock) => {
    const id = binmonNext++;
    binmonConns.set(id, sock);
    sock.setNoDelay(true);
    win?.webContents.send('binmon', { conn: id, open: true });
    sock.on('data', (d) => win?.webContents.send('binmon', { conn: id, data: new Uint8Array(d) }));
    sock.on('close', () => { binmonConns.delete(id); win?.webContents.send('binmon', { conn: id, closed: true }); });
    sock.on('error', () => sock.destroy());
  });
  server.once('error', (err) => resolve(err.message));
  server.listen(port, host, () => { binmonServer = server; resolve(null); });
}));
ipcMain.handle('binmon:send', (_e, conn: number, data: Uint8Array) => { binmonConns.get(conn)?.write(data); });

// ---------------------------------------------------------------- C64 Ultimate
// "Send to C64 Ultimate": REST and FTP to a real Ultimate (src/main/c64u.ts).
ipcMain.handle('c64u:request', (_e, r: C64uRequest) => c64uRequest(r));
ipcMain.handle('c64u:scan', () => c64uScan());
ipcMain.handle('c64u:ftpPut', (_e, r: C64uFtpPut) => c64uFtpPut(r));
ipcMain.handle('c64u:ftpClean', (_e, r: C64uFtpClean) => c64uFtpClean(r));

app.whenReady().then(() => {
  createWindow();
  // Let other tools (C64 Dev Machine) find the installed executable.
  if (app.isPackaged) fs.writeFile(join(app.getPath('userData'), 'install-path.txt'), process.execPath).catch(() => {});
});
app.on('window-all-closed', () => app.quit());
