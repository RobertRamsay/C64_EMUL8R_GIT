// Lets a dialog be moved by its title bar and resized from its edges. It may hang past the window's
// sides (to uncover the C64 screen) but its title bar stays within reach. Double-click the title
// bar: back to the middle, at the style sheet's size.

/** h null: as tall as its contents */
export interface Box { x: number; y: number; w: number; h: number | null }

const MARGIN = 8;
/** how much of it stays in the window */
const KEEP_W = 160, KEEP_H = 220;

export interface Movable { readonly moved: boolean; stop(): void }

export function makeMovable(box: HTMLElement, handle: HTMLElement, min: { w: number; h: number }, saved: Box | null, changed: (b: Box | null) => void): Movable {
  let cur: Box | null = null;
  const between = (v: number, lo: number, hi: number) => Math.round(Math.max(lo, Math.min(hi, v)));

  /** puts it at b, within reach in the window as it is now; b itself is kept, for when the window grows again */
  const place = (b: Box) => {
    cur = b;
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = between(b.w, Math.min(min.w, vw - 2 * MARGIN), vw - 2 * MARGIN);
    const x = between(b.x, KEEP_W - w, vw - KEEP_W), y = between(b.y, 0, Math.max(0, vh - KEEP_H));
    Object.assign(box.style, {
      position: 'fixed', left: `${x}px`, top: `${y}px`, width: `${w}px`, maxWidth: 'none',
      height: b.h === null ? '' : `${Math.max(min.h, b.h)}px`, maxHeight: `${vh - y - MARGIN}px`,
    });
  };
  const unplace = () => {
    cur = null;
    for (const p of ['position', 'left', 'top', 'width', 'maxWidth', 'height', 'maxHeight'] as const) box.style[p] = '';
  };

  const drag = (el: HTMLElement, apply: (b: Box, dx: number, dy: number, height: number) => Box) => {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      const r = box.getBoundingClientRect();
      const start: Box = { x: r.left, y: r.top, w: r.width, h: cur?.h ?? null };
      let went = false;
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
        if (!went && Math.abs(dx) + Math.abs(dy) < 3) return; // a click, or half a double-click
        went = true;
        place(apply({ ...start }, dx, dy, r.height));
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        if (!went || !cur) return;
        // remember where it ended up, not how far past the limits the mouse went
        const q = box.getBoundingClientRect();
        cur = { x: q.left, y: q.top, w: q.width, h: cur.h === null ? null : q.height };
        changed(cur);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  };

  handle.classList.add('movable');
  handle.title = 'Drag to move, double-click to put it back in the middle';
  drag(handle, (b, dx, dy) => ({ ...b, x: b.x + dx, y: b.y + dy }));
  handle.addEventListener('dblclick', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    unplace(); changed(null);
  });

  const grip = (cls: string, dw: boolean, dh: boolean) => {
    const g = document.createElement('div');
    g.className = `resize-grip ${cls}`;
    drag(g, (b, dx, dy, height) => ({ ...b, w: dw ? Math.max(min.w, b.w + dx) : b.w, h: dh ? height + dy : b.h }));
    box.append(g);
  };
  grip('e', true, false); grip('s', false, true); grip('se', true, true);

  const onResize = () => { if (cur) place(cur); };
  window.addEventListener('resize', onResize);
  const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  if (saved && ok(saved.x) && ok(saved.y) && ok(saved.w) && (saved.h === null || ok(saved.h))) place(saved);
  return { get moved() { return !!cur; }, stop: () => window.removeEventListener('resize', onResize) };
}
