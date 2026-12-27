// Where the window opens: fitted to the display on a first run, as it was left after that.
// No Electron in here, so tools/windowtest.ts can check it. src-tauri/src/window_fit.rs does the same.

export interface Rect { x: number; y: number; width: number; height: number }
export interface WindowState extends Rect { maximized?: boolean }

const FIRST_W = 1400, FIRST_H = 900, MIN_W = 800, MIN_H = 600;

/** The smallest size allowed: 800x600, or the whole work area of a display with less room. */
export const minSize = (area: Rect) => ({ width: Math.min(MIN_W, area.width), height: Math.min(MIN_H, area.height) });

/** The first of `areas` (the displays' work areas, main one first) is used unless `saved` is mostly on another. */
export function fitWindow(areas: Rect[], saved?: Partial<WindowState> | null): WindowState {
  const ok = !!saved && [saved.x, saved.y, saved.width, saved.height].every((v) => typeof v === 'number' && Number.isFinite(v));
  const s = ok ? saved as WindowState : null;
  let area = areas[0], most = 0;
  if (s) for (const a of areas) {
    const w = Math.min(s.x + s.width, a.x + a.width) - Math.max(s.x, a.x), h = Math.min(s.y + s.height, a.y + a.height) - Math.max(s.y, a.y);
    if (w > 0 && h > 0 && w * h > most) { most = w * h; area = a; }
  }
  const min = minSize(area);
  const width = Math.max(min.width, Math.min(s?.width ?? FIRST_W, area.width)), height = Math.max(min.height, Math.min(s?.height ?? FIRST_H, area.height));
  const maximized = saved?.maximized === true;
  // its display is gone, or a first run: in the middle
  if (!s || !most) return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height, maximized };
  return {
    x: Math.max(area.x, Math.min(s.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(s.y, area.y + area.height - height)), width, height, maximized,
  };
}
