// Host side of "Send to C64 Ultimate" (Electron): REST requests and FTP uploads
// to a real C64 Ultimate on the network. In the host, not the page: the
// Ultimate sends no CORS headers. The Tauri host mirrors these in
// src-tauri/src/main.rs (c64u_request, c64u_ftp_put, c64u_ftp_clean).

import { request as httpRequest } from 'node:http';
import { connect as netConnect, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

export interface C64uRequest { ip: string; method: string; path: string; password?: string; contentType?: string; body?: Uint8Array; timeoutMs?: number }
export interface C64uFtpPut { ip: string; password?: string; files: { path: string; data: Uint8Array }[]; timeoutMs?: number }
/** match: regex source (case-insensitive) for the names to delete in dir; keep: names to leave */
export interface C64uFtpClean { ip: string; password?: string; dir: string; match: string; keep?: string[]; timeoutMs?: number }

/** One REST request; resolves to the HTTP status and body. */
export const c64uRequest = (r: C64uRequest) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const m = /^(?:https?:\/\/)?([^/:]+)(?::(\d+))?\/?$/.exec(r.ip.trim());
    if (!m) { reject(new Error('Bad address: ' + r.ip)); return; }
    const headers: Record<string, string | number> = { 'Content-Length': r.body?.length ?? 0 };
    if (r.contentType) headers['Content-Type'] = r.contentType;
    if (r.password) headers['X-Password'] = r.password;
    const req = httpRequest({ host: m[1], port: Number(m[2] || 80), method: r.method, path: r.path, headers, timeout: r.timeoutMs ?? 15000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (d: Buffer) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('No answer from ' + m[1])));
    req.on('error', (err) => reject(err));
    req.end(r.body ? Buffer.from(r.body) : undefined);
  });

/** Addresses on this computer's own networks (the 254 next to each of its own) that have a web server. */
export async function c64uScan(): Promise<string[]> {
  const nets = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) nets.add(a.address.replace(/\d+$/, ''));
  }
  const todo = [...nets].slice(0, 4).flatMap((n) => Array.from({ length: 254 }, (_, i) => `${n}${i + 1}`));
  const found: string[] = [];
  const probe = (host: string) => new Promise<void>((resolve) => {
    const s = netConnect({ host, port: 80 });
    const end = (ok: boolean) => { clearTimeout(timer); s.destroy(); if (ok) found.push(host); resolve(); };
    const timer = setTimeout(() => end(false), 900);
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
  await Promise.all(Array.from({ length: 64 }, async () => { for (let h = todo.shift(); h; h = todo.shift()) await probe(h); }));
  return found;
}

// FTP session with the Ultimate (USER anonymous / PASS <network password>,
// binary, passive mode). Used by c64uFtpPut and c64uFtpClean; mirrors the Ftp
// struct in src-tauri/src/main.rs.
interface FtpSession {
  /** send a command; resolves to the last line of the reply, which must have one of the codes in ok (any when empty) */
  cmd(c: string, ...ok: number[]): Promise<string>;
  /** last line of the next reply */
  reply(...ok: number[]): Promise<string>;
  /** PASV and connect the data socket */
  pasv(): Promise<Socket>;
}

const ftpCode = (l: string) => Number(l.slice(0, 3));

function ftpSession<T>(ip: string, password: string | undefined, timeout: number, work: (s: FtpSession) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const host = ip.trim().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
    const ctrl = netConnect({ host, port: 21 });
    let buf = '', done = false, timer: NodeJS.Timeout | undefined;
    const waiters: ((line: string) => void)[] = [], early: string[] = [];   // early: replies nobody waited for yet
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => fail(new Error('FTP: no answer')), timeout); };
    const fail = (err: Error) => { if (done) return; done = true; clearTimeout(timer); ctrl.destroy(); reject(err); };
    ctrl.on('error', (err) => fail(new Error('FTP: ' + err.message)));
    ctrl.on('close', () => fail(new Error('FTP: connection closed')));
    ctrl.on('data', (d: Buffer) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (/^\d{3} /.test(line)) { const w = waiters.shift(); if (w) w(line); else early.push(line); }   // last line of a reply
      }
    });
    const check = (l: string, ok: number[]) => { if (ok.length && !ok.includes(ftpCode(l))) throw new Error('FTP: ' + l); return l; };
    const reply = (...ok: number[]) => new Promise<string>((res) => {
      const l = early.shift();
      if (l !== undefined) res(l); else { arm(); waiters.push((x) => { clearTimeout(timer); res(x); }); }
    }).then((l) => check(l, ok));
    const cmd = (c: string, ...ok: number[]) => { ctrl.write(c + '\r\n'); return reply(...ok); };
    const pasv = async () => {
      const m = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(await cmd('PASV', 227));
      if (!m) throw new Error('FTP: bad PASV reply');
      const data = netConnect({ host, port: Number(m[5]) * 256 + Number(m[6]) });
      await new Promise<void>((res, rej) => { data.once('connect', () => res()); data.once('error', rej); });
      data.on('error', () => data.destroy());
      return data;
    };
    (async () => {
      await reply(220);
      const l = await cmd('USER anonymous', 230, 331);
      if (ftpCode(l) === 331) await cmd('PASS ' + (password ?? ''), 230, 202);
      await cmd('TYPE I', 200);
      const out = await work({ cmd, reply, pasv });
      done = true; clearTimeout(timer);
      ctrl.end('QUIT\r\n');
      resolve(out);
    })().catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

/**
 * FTP upload of files in one session. The data socket is ended gracefully so
 * all of a file is on the wire before the close (C64U answers 226 for a
 * cut-short file too), and SIZE checks it arrived whole.
 */
export const c64uFtpPut = (r: C64uFtpPut) => ftpSession(r.ip, r.password, r.timeoutMs ?? 15000, async (s) => {
  for (const f of r.files) {
    const data = await s.pasv();
    await s.cmd('STOR ' + f.path, 150, 125);
    const stored = s.reply(226, 250);
    data.end(Buffer.from(f.data));
    await stored;
    const size = await s.cmd('SIZE ' + f.path);
    if (ftpCode(size) === 213 && Number(size.slice(4).trim()) !== f.data.length) throw new Error(`FTP: ${f.path} arrived short (${size.slice(4).trim()} of ${f.data.length} bytes)`);
  }
});

/** Delete the files in a folder whose names match (except keep); resolves to how many. */
export const c64uFtpClean = (r: C64uFtpClean) => ftpSession(r.ip, r.password, r.timeoutMs ?? 15000, async (s) => {
  const data = await s.pasv();
  const chunks: Buffer[] = [];
  data.on('data', (d: Buffer) => chunks.push(d));
  const closed = new Promise<void>((res) => data.once('close', () => res()));
  const l = await s.cmd('NLST ' + r.dir);
  if (ftpCode(l) === 550) { data.destroy(); return 0; }   // no such folder: nothing there
  if (![150, 125].includes(ftpCode(l))) throw new Error('FTP: ' + l);
  await closed;
  await s.reply(226, 250);
  const names = Buffer.concat(chunks).toString('latin1').split(/\r?\n/).map((n) => n.trim().split('/').pop() ?? '');
  const match = new RegExp(r.match, 'i'), keep = new Set((r.keep ?? []).map((k) => k.toLowerCase()));
  let n = 0;
  for (const name of names) {
    if (!name || !match.test(name) || keep.has(name.toLowerCase())) continue;
    await s.cmd(`DELE ${r.dir.replace(/\/$/, '')}/${name}`, 250, 226, 200);
    n++;
  }
  return n;
});
