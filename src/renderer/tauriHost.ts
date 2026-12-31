// Tauri build: the same window.host API the Electron preload provides, over the
// commands in src-tauri/src/main.rs. Does nothing under Electron.

import type { HostApi } from '../main/preload';
import { mergePads, NativePad } from './nativePads';

type Filters = { name: string; extensions: string[] }[];
type DropEvent = { payload: { type: 'enter' | 'over' | 'drop' | 'leave'; paths?: string[]; position?: { x: number; y: number } } };
interface TauriGlobal {
  core: { invoke: (cmd: string, args?: unknown, opts?: { headers: Record<string, string> }) => Promise<any> };
  event: { listen: (ev: string, cb: (e: { payload: any }) => void) => Promise<() => void> };
  webview: { getCurrentWebview: () => { onDragDropEvent: (cb: (e: DropEvent) => void) => Promise<() => void> } };
}

const T = (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;

if (T && !(window as unknown as { host?: HostApi }).host) {
  const invoke = T.core.invoke;
  const readFile = async (path: string) => new Uint8Array(await invoke('read_file', { path }));
  const writeFile = (path: string, data: Uint8Array) =>
    invoke('write_file', data instanceof Uint8Array ? data : new Uint8Array(data), { headers: { 'x-path': encodeURIComponent(path) } });
  const dropPaths = new WeakMap<File, string>();

  const api: HostApi = {
    findRoms: async (preferredDir?: string) => {
      const paths: Record<string, string> = await invoke('roms_find', { preferred: preferredDir ?? null });
      const data: Record<string, Uint8Array> = {};
      for (const [k, p] of Object.entries(paths)) data[k] = await readFile(p);
      return { paths, data };
    },
    listPalettes: (romPath?: string) => invoke('roms_palettes', { romPath: romPath ?? null }),
    openFile: async (opts?: { filters?: Filters; defaultPath?: string }) => {
      const r = await invoke('open_file', { filters: opts?.filters ?? null, defaultPath: opts?.defaultPath ?? null });
      return r ? { path: r.path, name: r.name, data: await readFile(r.path) } : null;
    },
    readFile,
    readText: (path: string) => invoke('read_text', { path }),
    saveFile: async (name: string, data: Uint8Array, filters?: Filters) => {
      const p: string | null = await invoke('save_file', { defaultName: name, filters: filters ?? null });
      if (p) await writeFile(p, data);
      return p;
    },
    writeFile,
    chooseDir: (defaultPath?: string) => invoke('choose_dir', { defaultPath: defaultPath ?? null }),
    listDir: (path: string) => invoke('list_dir', { path }),
    makeDir: (path: string) => invoke('make_dir', { path }),
    renamePath: (from: string, to: string) => invoke('rename_path', { from, to }),
    trashPath: (path: string) => invoke('trash_path', { path }),
    reveal: (path: string) => invoke('reveal', { path }),
    openUrl: (url: string) => invoke('open_url', { url }),
    runTool: async (program: string, args: string[], cwd: string, timeout: number) => {
      const r: { code: number; output: number[]; ms: number } = await invoke('run_tool', { program, args, cwd, timeout });
      return { ...r, output: Uint8Array.from(r.output) };
    },
    joinPath: (...parts: string[]) => invoke('join_path', { parts }),
    dirname: (p: string) => invoke('dirname', { p }),
    homeDir: () => invoke('home_dir'),
    userDataDir: () => invoke('user_data_dir'),
    exePath: () => invoke('exe_path'),
    args: () => invoke('app_args'),
    loadSettings: () => invoke('settings_load'),
    saveSettings: (s: unknown) => invoke('settings_save', { s }),
    toggleFullscreen: () => invoke('toggle_fullscreen'),
    setFullscreen: (on: boolean) => invoke('set_fullscreen', { on }),
    setTitle: (t: string) => invoke('set_title', { t }),
    closeWindow: () => invoke('close_window'),
    pathForFile: (f: File) => dropPaths.get(f) ?? '',
    onLaunchArgs: (cb) => { void T.event.listen('launch-args', (e) => cb(e.payload)); },
    onClosing: (cb: () => void) => { void T.event.listen('app-closing', cb); },
    binmonListen: (address: string) => invoke('binmon_listen', { address }),
    binmonSend: (conn: number, data: Uint8Array) => invoke('binmon_send', data, { headers: { 'x-conn': String(conn) } }),
    c64uRequest: async (r) => {
      const h: Record<string, string> = { 'x-ip': encodeURIComponent(r.ip), 'x-method': r.method, 'x-path': encodeURIComponent(r.path), 'x-timeout': String(r.timeoutMs ?? 15000) };
      if (r.password) h['x-password'] = encodeURIComponent(r.password);
      if (r.contentType) h['x-ctype'] = encodeURIComponent(r.contentType);
      return invoke('c64u_request', r.body ?? new Uint8Array(0), { headers: h });
    },
    c64uScan: () => invoke('c64u_scan'),
    c64uFtpPut: async (r) => {
      // one raw body: the files back to back; x-files = JSON [[path, length], ...]
      const total = r.files.reduce((a, f) => a + f.data.length, 0);
      const body = new Uint8Array(total);
      let o = 0;
      for (const f of r.files) { body.set(f.data, o); o += f.data.length; }
      const h: Record<string, string> = { 'x-ip': encodeURIComponent(r.ip), 'x-files': encodeURIComponent(JSON.stringify(r.files.map((f) => [f.path, f.data.length]))), 'x-timeout': String(r.timeoutMs ?? 15000) };
      if (r.password) h['x-password'] = encodeURIComponent(r.password);
      await invoke('c64u_ftp_put', body, { headers: h });
    },
    c64uFtpClean: (r) => invoke('c64u_ftp_clean', { ip: r.ip, password: r.password ?? null, dir: r.dir, match: r.match, keep: r.keep ?? null, timeoutMs: r.timeoutMs ?? null }),
    onBinmon: (cb) => { void T.event.listen('binmon', (e) => cb(e.payload)); },
  } as HostApi;
  (window as unknown as { host: HostApi }).host = api;

  // Ctrl+Shift+F12 opens the web inspector, as in the Electron build
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F12' && e.ctrlKey && e.shiftKey) { e.preventDefault(); void invoke('toggle_devtools'); }
  }, true);

  // Native drag and drop delivers paths; replay them as the HTML drag events the
  // app listens for, with real File objects whose paths pathForFile() knows.
  let shift = false;
  const track = (e: KeyboardEvent) => { shift = e.shiftKey; };
  window.addEventListener('keydown', track, true);
  window.addEventListener('keyup', track, true);
  void T.webview.getCurrentWebview().onDragDropEvent(async ({ payload }) => {
    // on Windows the position is in screen pixels; on macOS and Linux wry already gives CSS ones (whatever its type says)
    const scale = /Windows/.test(navigator.userAgent) ? devicePixelRatio : 1;
    const at = { clientX: (payload.position?.x ?? -1) / scale, clientY: (payload.position?.y ?? -1) / scale, cancelable: true };
    if (payload.type === 'enter') window.dispatchEvent(new DragEvent('dragenter', { cancelable: true }));
    else if (payload.type === 'leave') window.dispatchEvent(new DragEvent('dragleave'));
    else if (payload.type === 'over') window.dispatchEvent(new DragEvent('dragover', at));
    else if (payload.type === 'drop') {
      const dt = new DataTransfer();
      for (const path of payload.paths ?? []) {
        let bytes = new Uint8Array(0);
        try { bytes = await readFile(path); } catch { /* directory drops are handled via listDir(path) */ }
        const f = new File([bytes], path.split(/[\\/]/).pop() ?? path);
        dropPaths.set(f, path);
        dt.items.add(f);
      }
      window.dispatchEvent(new DragEvent('drop', { ...at, dataTransfer: dt, shiftKey: shift }));
    }
  });

  // Native joysticks (macOS): the host reads USB joysticks the web view's
  // Gamepad API doesn't offer (DB9-to-USB adapters) and they join
  // navigator.getGamepads(), so the input code sees them like any gamepad.
  void (async () => {
    let native: NativePad[] = [];
    const unlisten = await T.event.listen('native-pads', (e) => { native = e.payload; });
    const first: NativePad[] | null = await invoke('native_pads');
    if (!first) { unlisten(); return; }
    native = first;
    const web = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : () => [];
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => mergePads(Array.from(web()), native) });
  })();

  // Developer aid, as C64EMUL8R_CAPTURE in the Electron build: run the JS steps,
  // then save the C64 screen canvas as a PNG and quit.
  void (async () => {
    const cap: { out: string; delay: number; js: string } | null = await invoke('capture_config');
    if (!cap) return;
    const log = (m: string) => void invoke('capture_log', { msg: m });
    const orig = console.log.bind(console);
    console.log = (...a: unknown[]) => { orig(...a); log('[renderer] ' + a.map(String).join(' ')); };
    if (document.readyState !== 'complete') await new Promise((r) => window.addEventListener('load', r, { once: true }));
    const steps = cap.js.split(';;').filter(Boolean);
    const each = cap.delay / (steps.length + 1);
    const wait = () => new Promise((r) => setTimeout(r, each));
    // The page's CSP forbids eval, so each step runs as a native script (like
    // Electron's executeJavaScript): first as an expression so its value can be
    // logged, and as plain statements if that does not parse.
    const w = window as unknown as { __capRan?: boolean; __capDone?: boolean };
    const tick = () => new Promise((r) => setTimeout(r, 50));
    const report = `window.__capDone = true; window.__TAURI__.core.invoke('capture_log', { msg: m })`;
    for (const s of steps) {
      await wait();
      w.__capRan = w.__capDone = false;
      // __capRan is set only if the expression form parsed
      await invoke('capture_eval', { code: `window.__capRan = true; (async () => { let m; try { m = '[eval] ' + JSON.stringify(await (${s}\n)); } catch (e) { m = '[eval error] ' + e; } ${report}; })();` });
      for (let i = 0; i < 6 && !w.__capRan; i++) await tick();
      if (!w.__capRan) await invoke('capture_eval', { code: `(async () => { let m = '[eval] undefined'; try { ${s}\n } catch (e) { m = '[eval error] ' + e; } ${report}; })();` });
      while (!w.__capDone) await tick();
    }
    await wait();
    const canvas = document.getElementById('screen') as HTMLCanvasElement;
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (blob) await writeFile(cap.out, new Uint8Array(await blob.arrayBuffer()));
    await invoke('capture_quit');
  })();
}
