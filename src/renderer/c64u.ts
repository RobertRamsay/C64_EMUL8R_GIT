// "Send to C64 Ultimate": start the program the emulator is running on a real
// C64 Ultimate / Ultimate 64 / Ultimate-II+ over the network (its REST API), the
// way C64 Dev Machine's RUN FILE panel does. The host makes the requests
// (window.host.c64uRequest): the Ultimate sends no CORS headers.
//
// Routes, by file type (each started by path after an FTP upload, see below;
// the old POST with the file in the body when FTP fails):
//   PRG / P00 / T64   runners:run_prg (P00 header stripped, T64 first file)
//   CRT               runners:run_crt
//   SID               runners:sidplay, songnr = the song playing here
//   D64               mounted on drive A, then the first PRG on the disk is run
//                     with run_prg (the disk stays mounted for the game's loads)
//   G64               mounted on drive A, machine reset
//   TAP, BIN          not supported by the Ultimate's REST API

import { D64 } from '../core/d64';
import { detectMedia, prgData, t64ToPrg } from '../core/loaders';

export interface C64uTarget { ip: string; password: string }
export interface C64uFile { name: string; data: Uint8Array; sidSong?: number }

export class C64uError extends Error {}

async function rest(t: C64uTarget, method: string, path: string, body?: Uint8Array, contentType?: string, timeoutMs?: number): Promise<string> {
  let r: { status: number; body: string };
  try {
    r = await window.host.c64uRequest({ ip: t.ip, method, path, password: t.password || undefined, body, contentType, timeoutMs });
  } catch (e) {
    throw new C64uError(`No answer from ${t.ip}: check the address and that the Ultimate's web remote control is on`);
  }
  if (r.status === 403) throw new C64uError('The Ultimate wants a network password: set it in Settings > Ultimate');
  let errors: string[] = [];
  try { errors = JSON.parse(r.body).errors ?? []; } catch { /* not JSON */ }
  if (r.status < 200 || r.status >= 300) throw new C64uError(`Ultimate answered HTTP ${r.status}${errors.length ? ': ' + errors.join(', ') : ''}`);
  if (errors.length) throw new C64uError('Ultimate: ' + errors.join(', '));
  return r.body;
}

/** GET /v1/version: resolves to the API version, throws a C64uError if not there. */
export async function c64uPing(t: C64uTarget): Promise<string> {
  const b = await rest(t, 'GET', '/v1/version', undefined, undefined, 4000);
  try { return JSON.parse(b).version ?? '?'; } catch { return '?'; }
}

// ---------------------------------------------------------------------------
// The setup guide (ui/ultimateSetup.ts): finding it, what it is, its settings.

export interface C64uFound { ip: string; product: string; hostname: string; firmware: string; /** it wants a network password first */ locked?: boolean }

/** GET /v1/info: which machine this is and its firmware. */
export async function c64uInfo(t: C64uTarget, timeoutMs = 5000): Promise<C64uFound> {
  const b = await rest(t, 'GET', '/v1/info', undefined, undefined, timeoutMs);
  let j: Record<string, string> = {};
  try { j = JSON.parse(b); } catch { /* something else that has a web page */ }
  if (!j.product) throw new C64uError(`The device at ${t.ip} is not an Ultimate (or its firmware is too old to say so)`);
  return { ip: t.ip, product: j.product, hostname: j.hostname ?? '', firmware: j.firmware_version ?? '?' };
}

/** Every Ultimate on this computer's own network. */
export async function c64uFind(password: string): Promise<C64uFound[]> {
  const ips = await window.host.c64uScan();
  const all = await Promise.all(ips.map(async (ip): Promise<C64uFound | null> => {
    try { return await c64uInfo({ ip, password }, 3000); } catch { /* not one, or locked */ }
    try {
      const r = await window.host.c64uRequest({ ip, method: 'GET', path: '/v1/version', timeoutMs: 3000 });
      if (r.status === 403 && /"errors"/.test(r.body)) return { ip, product: 'Ultimate', hostname: '', firmware: '?', locked: true };
    } catch { /* no */ }
    return null;
  }));
  return all.filter((x): x is C64uFound => !!x);
}

/** Below 0 when version a ("1.1.0") is older than b, 0 when the same, above 0 when newer. */
export function c64uCompareVersions(a: string, b: string): number {
  const n = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const x = n(a), y = n(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const settingPath = (group: string, item: string) => `/v1/configs/${q(group)}/${q(item)}`;

/** One of its settings: how it is and what it can be. */
export async function c64uGetSetting(t: C64uTarget, group: string, item: string): Promise<{ current: string; values: string[] }> {
  const s = JSON.parse(await rest(t, 'GET', settingPath(group, item), undefined, undefined, 5000))[group]?.[item];
  if (!s) throw new C64uError(`This Ultimate has no setting called ${item}`);
  return { current: String(s.current), values: (s.values ?? []).map(String) };
}

/** Change a setting (until it is switched off, unless c64uSaveSettings follows). */
export async function c64uSetSetting(t: C64uTarget, group: string, item: string, value: string): Promise<void> {
  await rest(t, 'PUT', `${settingPath(group, item)}?value=${q(value)}`, undefined, undefined, 5000);
}

/** Keep the settings as they are now, also after it is switched off. */
export async function c64uSaveSettings(t: C64uTarget): Promise<void> {
  await rest(t, 'PUT', '/v1/configs:save_to_flash', undefined, undefined, 8000);
}

/** The text on its screen (at $0400), capitals only. */
export async function c64uReadScreen(t: C64uTarget): Promise<string> {
  const b = await rest(t, 'GET', '/v1/machine:readmem?address=0400&length=1000', undefined, undefined, 5000);
  return Array.from(b, (c) => { const v = c.charCodeAt(0) & 0x7f; return v < 32 ? String.fromCharCode(64 + v) : v < 64 ? String.fromCharCode(v) : ' '; }).join('');
}

/** The disk image as a multipart form (fields file, mode, type), as C64 Dev Machine sends it. */
function mountForm(data: Uint8Array, type: string): { body: Uint8Array; contentType: string } {
  const boundary = '----C64EMUL8R' + Math.random().toString(16).slice(2);
  const enc = new TextEncoder();
  const pre = enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="program.${type}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const field = (n: string, v: string) => `\r\n--${boundary}\r\nContent-Disposition: form-data; name="${n}"\r\n\r\n${v}`;
  const post = enc.encode(field('mode', 'readwrite') + field('type', type) + `\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(pre.length + data.length + post.length);
  body.set(pre, 0); body.set(data, pre.length); body.set(post, pre.length + data.length);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** The first PRG in a D64's directory (what LOAD"*",8,1 loads). */
function firstPrg(d64data: Uint8Array): { name: string; data: Uint8Array } | null {
  const e = new D64(d64data).directory().find((x) => x.type === 2 && x.closed);
  if (!e) return null;
  const data = new D64(d64data).readChain(e.track, e.sector);
  return data.length > 2 ? { name: e.nameStr, data } : null;
}

const OCTET = 'application/octet-stream';
const q = encodeURIComponent;

/** What to send for a file: the program/disk itself, and for a D64 the PRG to boot. */
interface Plan { kind: 'prg' | 'crt' | 'sid' | 'd64' | 'g64'; data: Uint8Array; boot?: { name: string; data: Uint8Array } | null }

function plan(f: C64uFile): Plan {
  const kind = detectMedia(f.name, f.data);
  switch (kind) {
    case 'prg': return { kind, data: prgData(f.data) };
    case 't64': return { kind: 'prg', data: t64ToPrg(f.data) };
    case 'crt': case 'sid': case 'g64': return { kind, data: f.data };
    case 'd64': return { kind, data: f.data, boot: firstPrg(f.data) };
    case 'tap': throw new C64uError('Tape images cannot be sent to the Ultimate');
    case 'bin': throw new C64uError('Raw .bin cartridges cannot be sent: use a .crt');
    default: throw new C64uError(`Cannot send ${f.name} to the Ultimate`);
  }
}

const RUNNER = { prg: 'run_prg', crt: 'run_crt', sid: 'sidplay' } as const;

function describe(f: C64uFile, p: Plan): string {
  if (p.kind === 'prg') return `Running ${f.name}`;
  if (p.kind === 'crt') return `Cartridge ${f.name} started`;
  if (p.kind === 'sid') return `Playing ${f.name} (song ${(f.sidSong ?? 0) + 1})`;
  return p.boot ? `${f.name} on drive A, running "${p.boot.name}"` : `${f.name} on drive A, machine reset`;
}

// ---------------------------------------------------------------------------
// FTP first. On C64U firmware 1.1.0 every upload in a REST request body (POST
// runners:* / drives:mount) leaves a /Temp/tempNNNN copy that is never deleted;
// after ~230 sends the RAM disk is full and every send fails until a power
// cycle. Starting a file by path (PUT runners:<runner>?file=, PUT
// drives/a:mount?image=) leaves nothing, so the file goes up by FTP to
// /Temp/emu_<send|boot>_<a|b>.<ext> first. The a/b set alternates per send, so
// an upload never overwrites the disk image that is still mounted, and /Temp
// holds at most two of each. Any FTP failure (FTP service off, password,
// time-out) sends that file the old way and skips FTP for 60 seconds; the old
// way's leftovers are cleared up afterwards (clearLeftovers).
// Same scheme as C64 Dev Machine (scr_c64u_send_file), with its own file names.

class FtpFailed extends Error {}

let ftpSet: 'a' | 'b' = 'b';
let ftpRetryAt = 0;

async function sendByFtp(t: C64uTarget, f: C64uFile, p: Plan): Promise<void> {
  ftpSet = ftpSet === 'a' ? 'b' : 'a';
  const remote = `/Temp/emu_send_${ftpSet}.${p.kind}`;
  const bootRemote = `/Temp/emu_boot_${ftpSet}.prg`;
  const files = [{ path: remote, data: p.data }];
  if (p.boot) files.push({ path: bootRemote, data: p.boot.data });
  // FTP failures are C64uErrors tagged ftp, so the caller can fall back
  try {
    await window.host.c64uFtpPut({ ip: t.ip, password: t.password || undefined, files, timeoutMs: 15000 });
  } catch (e) {
    throw new FtpFailed(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
  }
  if (p.kind === 'd64' || p.kind === 'g64') {
    await rest(t, 'PUT', `/v1/drives/a:mount?image=${q(remote)}&type=${p.kind}&mode=readwrite`);
    if (p.boot) await rest(t, 'PUT', `/v1/runners:run_prg?file=${q(bootRemote)}`);
    else await rest(t, 'PUT', '/v1/machine:reset');
  } else {
    const song = p.kind === 'sid' ? `&songnr=${(f.sidSong ?? 0) + 1}` : '';
    await rest(t, 'PUT', `/v1/runners:${RUNNER[p.kind]}?file=${q(remote)}${song}`);
  }
}


/** The old way: the file in the body of a POST (leaves a temp file on firmware 1.1.0). */
async function sendByPost(t: C64uTarget, f: C64uFile, p: Plan): Promise<void> {
  if (p.kind === 'd64' || p.kind === 'g64') {
    const form = mountForm(p.data, p.kind);
    await rest(t, 'POST', '/v1/drives/a:mount', form.body, form.contentType, 30000);
    if (p.boot) await rest(t, 'POST', '/v1/runners:run_prg', p.boot.data, OCTET);
    else await rest(t, 'PUT', '/v1/machine:reset');
  } else {
    const song = p.kind === 'sid' ? `?songnr=${(f.sidSong ?? 0) + 1}` : '';
    await rest(t, 'POST', `/v1/runners:${RUNNER[p.kind]}${song}`, p.data, OCTET);
  }
}

// The old way leaves its copies in /Temp/cache/upload: tempNNNN (hex) for every
// upload, and program.d64, program_1.d64, ... for every disk mount. They can be
// deleted over FTP; a disk image a drive still has mounted stays. Each old-way
// send clears them straight after; when that fails too (the old way usually
// means FTP is not working) the next send that gets through by FTP does it.
const UPLOAD_DIR = '/Temp/cache/upload';
const LEFTOVER = String.raw`^(temp[0-9a-f]+|program(_\d+)?\.[dg](64|71|81))$`;
let leftovers = false;

async function clearLeftovers(t: C64uTarget): Promise<void> {
  try {
    // the images the drives have mounted from there (GET /v1/drives)
    const drives: Record<string, { image_file?: string }>[] = JSON.parse(await rest(t, 'GET', '/v1/drives', undefined, undefined, 5000)).drives ?? [];
    const keep = drives.flatMap((d) => Object.values(d)).map((d) => d.image_file ?? '')
      .filter((p) => p.toLowerCase().startsWith(UPLOAD_DIR.toLowerCase() + '/')).map((p) => p.slice(UPLOAD_DIR.length + 1));
    const n = await window.host.c64uFtpClean({ ip: t.ip, password: t.password || undefined, dir: UPLOAD_DIR, match: LEFTOVER, keep, timeoutMs: 8000 });
    leftovers = false;
    if (n) console.info(`C64U: deleted ${n} leftover upload${n > 1 ? 's' : ''} in ${UPLOAD_DIR}`);
  } catch (e) {
    leftovers = true;
    console.warn('C64U: could not clear the old-way leftovers yet:', (e as Error).message ?? e);
  }
}

/**
 * Send a file to the Ultimate and start it there. Resolves to a short
 * description of what was done; throws a C64uError with a readable reason.
 */
export async function c64uSend(t: C64uTarget, f: C64uFile): Promise<string> {
  const p = plan(f);
  if (Date.now() >= ftpRetryAt) {
    try {
      await sendByFtp(t, f, p);
      if (leftovers) void clearLeftovers(t);
      return describe(f, p);
    } catch (e) {
      if (!(e instanceof FtpFailed)) throw e;
      ftpRetryAt = Date.now() + 60000;
      console.warn('C64U FTP failed, sending the old way:', e.message);
      await sendByPost(t, f, p);
      void clearLeftovers(t);
      return `${describe(f, p)} (FTP failed: ${e.message}; sent the old way)`;
    }
  }
  await sendByPost(t, f, p);
  void clearLeftovers(t);
  return describe(f, p);
}
