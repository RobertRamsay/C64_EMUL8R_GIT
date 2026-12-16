// Native joysticks from the Tauri host (macOS), merged into the web view's
// gamepad list. Pure: no DOM beyond the Gamepad type, tested headless.

export interface NativePad { id: number; name: string; vendor: number | null; product: number | null; axes: number[]; buttons: boolean[] }

/**
 * The web view's gamepads plus the host's native ones, each native pad in the
 * first free slot. A native pad the web view already offers (same name, or
 * same vendor and product id in its id) is left out so it isn't there twice.
 */
export function mergePads(web: (Gamepad | null)[], native: NativePad[], now = performance.now()): (Gamepad | null)[] {
  const out = web.slice();
  const ids = web.filter((p): p is Gamepad => !!p && p.connected).map((p) => p.id.toLowerCase());
  const hex = (n: number | null) => (n === null ? '' : n.toString(16).padStart(4, '0'));
  for (const n of native) {
    const name = n.name.toLowerCase().trim();
    const dup = ids.some((id) => (name.length > 2 && (id.includes(name) || (id.length > 2 && name.includes(id))))
      || (n.vendor !== null && n.product !== null && (id.includes(hex(n.vendor)) || id.includes(n.vendor.toString(16))) && (id.includes(hex(n.product)) || id.includes(n.product.toString(16)))));
    if (dup) continue;
    let slot = out.findIndex((p) => !p || !p.connected);
    if (slot < 0) slot = out.length;
    out[slot] = {
      id: n.name || 'USB joystick', index: slot, connected: true, mapping: '', timestamp: now,
      axes: n.axes, buttons: n.buttons.map((b) => ({ pressed: b, touched: b, value: b ? 1 : 0 })),
      hapticActuators: [], vibrationActuator: null,
    } as unknown as Gamepad;
  }
  return out;
}
