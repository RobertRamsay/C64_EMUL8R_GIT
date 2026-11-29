// Host side of "Send to C64 Ultimate" (Electron): REST requests and FTP uploads
// to a real C64 Ultimate on the network. In the host, not the page: the
// Ultimate sends no CORS headers. The Tauri host mirrors these in
// src-tauri/src/main.rs (c64u_request, c64u_ftp_put).

import { request as httpRequest } from 'node:http';
import { connect as netConnect } from 'node:net';

export interface C64uRequest { ip: string; method: string; path: string; password?: string; contentType?: string; body?: Uint8Array; timeoutMs?: number }
export interface C64uFtpPut { ip: string; password?: string; files: { path: string; data: Uint8Array }[]; timeoutMs?: number }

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

// FTP upload to the Ultimate (USER anonymous / PASS <network password>, binary,
// passive mode), one session for all the files. The data socket is ended
// gracefully so all of a file is on the wire before the close (C64U answers 226
// for a cut-short file too), and SIZE checks it arrived whole.
// Mirrors c64u_ftp_put in src-tauri/src/main.rs.
export const c64uFtpPut = (r: C64uFtpPut) =>
  new Promise<void>((resolve, reject) => {
    const host = r.ip.trim().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
    const timeout = r.timeoutMs ?? 15000;
    const ctrl = netConnect({ host, port: 21 });
    let buf = '', done = false, timer: NodeJS.Timeout | undefined;
    const waiters: ((line: string) => void)[] = [];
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
        if (/^\d{3} /.test(line)) waiters.shift()?.(line);   // last line of a reply
      }
    });
    const reply = () => new Promise<string>((res) => { arm(); waiters.push(res); });
    const cmd = (c: string) => { ctrl.write(c + '\r\n'); return reply(); };
    const code = (l: string) => Number(l.slice(0, 3));
    const expect = (l: string, ...ok: number[]) => { if (!ok.includes(code(l))) throw new Error('FTP: ' + l); return l; };
    (async () => {
      expect(await reply(), 220);
      const l = expect(await cmd('USER anonymous'), 230, 331);
      if (code(l) === 331) expect(await cmd('PASS ' + (r.password ?? '')), 230, 202);
      expect(await cmd('TYPE I'), 200);
      for (const f of r.files) {
        const m = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(expect(await cmd('PASV'), 227));
        if (!m) throw new Error('FTP: bad PASV reply');
        const data = netConnect({ host, port: Number(m[5]) * 256 + Number(m[6]) });
        await new Promise<void>((res, rej) => { data.once('connect', () => res()); data.once('error', rej); });
        data.on('error', () => data.destroy());
        expect(await cmd('STOR ' + f.path), 150, 125);
        const stored = reply();
        data.end(Buffer.from(f.data));
        expect(await stored, 226, 250);
        const size = await cmd('SIZE ' + f.path);
        if (code(size) === 213 && Number(size.slice(4).trim()) !== f.data.length) throw new Error(`FTP: ${f.path} arrived short (${size.slice(4).trim()} of ${f.data.length} bytes)`);
      }
      done = true; clearTimeout(timer);
      ctrl.end('QUIT\r\n');
      resolve();
    })().catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
  });
