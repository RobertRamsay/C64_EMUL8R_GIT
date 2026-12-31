// "Go back": the program as it was each time it compiled. The last 10 of every program are kept, with
// their time, in files of their own in the app's data folder (history/). Going back first keeps what
// was there as NOT COMPILED, so nothing typed is lost. The program's own file isn't touched.
// Test: tools/history-test.cjs

/** a program as it was. files: '' = the program or one-file project as it would be saved (without its to-do list); other names are files beside it, or a project folder's */
export interface Version { at: number; ok: boolean; files: Record<string, string> }

import { CONFIG } from '../../core/devproject';

export const KEEP_OK = 10, KEEP_OTHER = 5;

const sameFiles = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const k = Object.keys(a);
  return k.length === Object.keys(b).length && k.every((n) => a[n] === b[n]);
};
export const sameVersion = (a: Version, b: Record<string, string>): boolean => sameFiles(a.files, b);

/** Newest first. The same text is in the list once, with its latest time; what compiled stays COMPILE OK. */
export function addVersion(list: Version[], v: Version): Version[] {
  const was = list.find((x) => sameFiles(x.files, v.files));
  if (was?.ok && !v.ok) return list;
  let ok = 0, other = 0;
  return [v, ...list.filter((x) => x !== was)].filter((x) => (x.ok ? ++ok <= KEEP_OK : ++other <= KEEP_OTHER));
}

/** How many lines are different: the ones only in one of them, wherever they are. */
export function linesApart(a: Record<string, string>, b: Record<string, string>): number {
  let n = 0;
  for (const f of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const count = new Map<string, number>();
    for (const l of a[f] === undefined ? [] : a[f].split('\n')) count.set(l, (count.get(l) ?? 0) + 1);
    let more = 0, less = 0;
    for (const l of b[f] === undefined ? [] : b[f].split('\n')) { const c = count.get(l) ?? 0; if (c) count.set(l, c - 1); else more++; }
    for (const c of count.values()) less += c;
    n += Math.max(more, less);
  }
  return n;
}

/** A name for a program's file: readable, and its own for every path. */
function fileName(key: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < key.length; i++) { const c = key.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  const parts = key.split(/[\\/]/), last = parts.pop()!, name = last === CONFIG ? parts.pop() ?? last : last;
  return `${name.replace(/\.[^.]*$/, '').replace(/[^a-z0-9_-]/gi, '_').slice(0, 40)}-${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}.json`;
}

const good = (v: unknown): v is Version => {
  const x = v as Version;
  return !!x && typeof x.at === 'number' && typeof x.ok === 'boolean' && !!x.files && typeof x.files === 'object' && Object.values(x.files).every((t) => typeof t === 'string');
};

export class UBHistory {
  list: Version[] = [];
  private key = '';
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private failed: (e: unknown) => void) {}

  private dir = '';
  private async path(key: string): Promise<string> {
    if (!this.dir) {
      const dir = await window.host.joinPath(await window.host.userDataDir(), 'history');
      await window.host.makeDir(dir);
      this.dir = dir;
    }
    return window.host.joinPath(this.dir, fileName(key));
  }

  /** the list, when everything asked for so far is in it */
  ready(): Promise<Version[]> { return this.next(async () => this.list); }

  private async read(key: string): Promise<Version[]> {
    try {
      const d = JSON.parse(new TextDecoder().decode(await window.host.readFile(await this.path(key))));
      return d.key === key && Array.isArray(d.list) ? d.list.filter(good) : [];
    } catch { return []; }   // none yet
  }

  private next<T>(f: () => Promise<T>): Promise<T> { const p = this.queue.then(f); this.queue = p.catch(() => {}); return p; }

  /** Another program is in the editor. carry: it's the same one under a new name, so its versions come along. */
  open(key: string, carry = false): Promise<void> {
    // Windows: D:\Games\x.ub and d:/games/x.ub are one file
    if (/^[a-z]:|\\/i.test(key)) key = key.replace(/\\/g, '/').toLowerCase();
    if (key === this.key) return this.next(async () => {});
    const from = this.key;
    this.key = key;
    if (!carry) this.list = [];
    return this.next(async () => {
      if (!carry) { const l = await this.read(key); if (this.key === key) this.list = l; return; }
      const l = await this.read(from);
      if (l.length) await this.write(key, l);
      if (this.key === key) this.list = l;
    });
  }

  private async write(key: string, list: Version[]): Promise<void> {
    try { await window.host.writeFile(await this.path(key), new TextEncoder().encode(JSON.stringify({ key, list }))); } catch (e) { this.failed(e); }
  }

  /** Read again first: the same program can be open in another C64EMUL8R. */
  add(v: Version): Promise<void> {
    const key = this.key;
    return this.next(async () => {
      const onDisk = await this.read(key), list = addVersion(onDisk.length || this.key !== key ? onDisk : this.list, v);
      if (this.key === key) this.list = list;
      if (list !== onDisk) await this.write(key, list);
    });
  }
}
