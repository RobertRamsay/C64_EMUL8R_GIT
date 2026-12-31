// Bridge between the sandboxed renderer and the main process.

import { contextBridge, ipcRenderer, webUtils } from 'electron';

/** A client connected, sent data or went away. */
export interface BinmonEvent { conn: number; open?: boolean; closed?: boolean; data?: Uint8Array | number[] }

/** What a program printed, as bytes (its letters depend on the system). */
export interface ToolResult { code: number; output: Uint8Array; ms: number }

const api = {
  findRoms: (preferredDir?: string) => ipcRenderer.invoke('roms:find', preferredDir),
  listPalettes: (romPath?: string) => ipcRenderer.invoke('roms:palettes', romPath),
  openFile: (opts?: { filters?: { name: string; extensions: string[] }[]; defaultPath?: string }) => ipcRenderer.invoke('file:open', opts),
  readFile: (path: string) => ipcRenderer.invoke('file:read', path),
  readText: (path: string) => ipcRenderer.invoke('file:readText', path),
  saveFile: (name: string, data: Uint8Array, filters?: { name: string; extensions: string[] }[]) => ipcRenderer.invoke('file:save', name, data, filters),
  writeFile: (path: string, data: Uint8Array) => ipcRenderer.invoke('file:write', path, data),
  chooseDir: (defaultPath?: string) => ipcRenderer.invoke('dir:choose', defaultPath),
  listDir: (path: string) => ipcRenderer.invoke('dir:list', path),
  makeDir: (path: string): Promise<void> => ipcRenderer.invoke('dir:make', path),
  /** never over another file */
  renamePath: (from: string, to: string): Promise<void> => ipcRenderer.invoke('file:rename', from, to),
  /** to the Recycle Bin / Trash */
  trashPath: (path: string): Promise<void> => ipcRenderer.invoke('file:trash', path),
  /** show it in Explorer / Finder */
  reveal: (path: string): Promise<void> => ipcRenderer.invoke('file:reveal', path),
  openUrl: (url: string): Promise<void> => ipcRenderer.invoke('app:openUrl', url),
  /** run a program without a window; fails when it isn't there or takes longer than `timeout` ms */
  runTool: (program: string, args: string[], cwd: string, timeout: number): Promise<ToolResult> => ipcRenderer.invoke('tool:run', program, args, cwd, timeout),
  joinPath: (...parts: string[]) => ipcRenderer.invoke('path:join', ...parts),
  dirname: (p: string) => ipcRenderer.invoke('path:dirname', p),
  homeDir: () => ipcRenderer.invoke('app:home'),
  /** the app's own data folder (settings, quick save) */
  userDataDir: (): Promise<string> => ipcRenderer.invoke('app:userData'),
  /** where this copy of the program is */
  exePath: (): Promise<string> => ipcRenderer.invoke('app:exe'),
  args: () => ipcRenderer.invoke('app:args'),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (s: unknown) => ipcRenderer.invoke('settings:save', s),
  toggleFullscreen: () => ipcRenderer.invoke('win:fullscreen'),
  /** fullscreen on/off; resolves to whether it was fullscreen before */
  setFullscreen: (on: boolean): Promise<boolean> => ipcRenderer.invoke('win:set-fullscreen', on),
  setTitle: (t: string) => ipcRenderer.invoke('win:title', t),
  /** close the window like its title-bar button (for systems that draw no title bar) */
  closeWindow: (): Promise<void> => ipcRenderer.invoke('win:close'),
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  /** VICE binary monitor: listen on "ip4://host:port"; resolves to an error message or null */
  binmonListen: (address: string): Promise<string | null> => ipcRenderer.invoke('binmon:listen', address),
  binmonSend: (conn: number, data: Uint8Array) => ipcRenderer.invoke('binmon:send', conn, data),
  onBinmon: (cb: (e: BinmonEvent) => void) => { ipcRenderer.on('binmon', (_e, ev) => cb(ev)); },
  /** REST request to a C64 Ultimate on the network (made by the host: no CORS there) */
  c64uRequest: (r: { ip: string; method: string; path: string; password?: string; contentType?: string; body?: Uint8Array; timeoutMs?: number }): Promise<{ status: number; body: string }> =>
    ipcRenderer.invoke('c64u:request', r),
  /** addresses on this computer's own network that have a web server (to find an Ultimate) */
  c64uScan: (): Promise<string[]> => ipcRenderer.invoke('c64u:scan'),
  /** FTP upload of files to a C64 Ultimate (one session); rejects with the reason */
  c64uFtpPut: (r: { ip: string; password?: string; files: { path: string; data: Uint8Array }[]; timeoutMs?: number }): Promise<void> =>
    ipcRenderer.invoke('c64u:ftpPut', r),
  /** delete the files in a folder on a C64 Ultimate whose names match (regex source, except keep); resolves to how many */
  c64uFtpClean: (r: { ip: string; password?: string; dir: string; match: string; keep?: string[]; timeoutMs?: number }): Promise<number> =>
    ipcRenderer.invoke('c64u:ftpClean', r),
  /** command line of a second launch (single instance) */
  onLaunchArgs: (cb: (a: { file?: string; reu?: number; reuImage?: string; sid2?: number; ultimateAudio?: boolean; warp?: boolean; attachOnly?: boolean; binmon?: boolean; binmonAddress?: string; debugStart?: boolean; entry?: number }) => void) =>
    ipcRenderer.on('launch-args', (_e, a) => cb(a)),
  /** the window is about to close: save, then closeWindow() */
  onClosing: (cb: () => void) => { ipcRenderer.on('app-closing', () => cb()); },
};

contextBridge.exposeInMainWorld('host', api);
export type HostApi = typeof api;
