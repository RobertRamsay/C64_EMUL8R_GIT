// "Send to C64 Ultimate": start the program the emulator is running on a real
// C64 Ultimate / Ultimate 64 / Ultimate-II+ over the network (its REST API), the
// way C64 Dev Machine's RUN FILE panel does. The host makes the requests
// (window.host.c64uRequest): the Ultimate sends no CORS headers.
//
// Routes, by file type:
//   PRG / P00 / T64   POST runners:run_prg (P00 header stripped, T64 first file)
//   CRT               POST runners:run_crt
//   SID               POST runners:sidplay?songnr=<the song playing here>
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

/**
 * Send a file to the Ultimate and start it there. Resolves to a short
 * description of what was done; throws a C64uError with a readable reason.
 */
export async function c64uSend(t: C64uTarget, f: C64uFile): Promise<string> {
  const kind = detectMedia(f.name, f.data);
  switch (kind) {
    case 'prg':
      await rest(t, 'POST', '/v1/runners:run_prg', prgData(f.data), OCTET);
      return `Running ${f.name}`;
    case 't64':
      await rest(t, 'POST', '/v1/runners:run_prg', t64ToPrg(f.data), OCTET);
      return `Running ${f.name}`;
    case 'crt':
      await rest(t, 'POST', '/v1/runners:run_crt', f.data, OCTET);
      return `Cartridge ${f.name} started`;
    case 'sid': {
      const song = (f.sidSong ?? 0) + 1;
      await rest(t, 'POST', `/v1/runners:sidplay?songnr=${song}`, f.data, OCTET);
      return `Playing ${f.name} (song ${song})`;
    }
    case 'd64': case 'g64': {
      const form = mountForm(f.data, kind);
      await rest(t, 'POST', '/v1/drives/a:mount', form.body, form.contentType, 30000);
      const boot = kind === 'd64' ? firstPrg(f.data) : null;
      if (boot) {
        await rest(t, 'POST', '/v1/runners:run_prg', boot.data, OCTET);
        return `${f.name} on drive A, running "${boot.name}"`;
      }
      await rest(t, 'PUT', '/v1/machine:reset');
      return `${f.name} on drive A, machine reset`;
    }
    case 'tap': throw new C64uError('Tape images cannot be sent to the Ultimate');
    case 'bin': throw new C64uError('Raw .bin cartridges cannot be sent: use a .crt');
    default: throw new C64uError(`Cannot send ${f.name} to the Ultimate`);
  }
}
