// Screen output: palette conversion, border cropping, integer/fit scaling and pixel blend modes.

import { SCREEN_W } from '../core/vic';
import { paletteToU32 } from '../core/palettes';
import { CrtScreen, curvePoint, type CrtOptions } from './crt';

export interface Crop { x: number; y: number; w: number; h: number }

/**
 * Pixel blend modes. They only take effect when each C64 pixel covers at least 2x2 device pixels,
 * so there is room to draw the shapes.
 * - ang: staircase corners are chamfered at 45° (bevelled edges)
 * - arc: staircase corners are cut with a corner-to-corner quarter circle (rounded edges)
 * - scale2x: classic Scale2x/EPX, 2x2 per pixel
 */
export type BlendMode = 'none' | 'ang' | 'arc' | 'scale2x';

const MAX_FACTOR = 4;

/** coverage masks (0..256) for the four corners TL, TR, BL, BR at factor f */
function cornerMasks(mode: BlendMode, f: number): Uint16Array[] {
  const SS = 4; // supersamples per axis for anti-aliased edges
  const inside = (u: number, v: number): boolean => {
    // u, v measured from the corner being filled, 0..1 across the pixel
    if (mode === 'ang') return u + v < 0.5; // 45° chamfer across the corner
    if (mode === 'arc') return (1 - u) * (1 - u) + (1 - v) * (1 - v) > 1;
    return u < 0.5 && v < 0.5; // scale2x quadrant
  };
  return [0, 1, 2, 3].map((c) => {
    const m = new Uint16Array(f * f);
    for (let sy = 0; sy < f; sy++) {
      for (let sx = 0; sx < f; sx++) {
        let hits = 0;
        for (let j = 0; j < SS; j++) {
          for (let i = 0; i < SS; i++) {
            let u = (sx + (i + 0.5) / SS) / f, v = (sy + (j + 0.5) / SS) / f;
            if (c & 1) u = 1 - u;
            if (c & 2) v = 1 - v;
            if (inside(u, v)) hits++;
          }
        }
        m[sy * f + sx] = Math.round((hits * 256) / (SS * SS));
      }
    }
    return m;
  });
}

function mix(a: number, b: number, t: number): number {
  if (t === 0) return a;
  if (t >= 256) return b;
  const s = 256 - t;
  const r = ((a & 0xff) * s + (b & 0xff) * t) >> 8;
  const g = (((a >>> 8) & 0xff) * s + ((b >>> 8) & 0xff) * t) >> 8;
  const bl = (((a >>> 16) & 0xff) * s + ((b >>> 16) & 0xff) * t) >> 8;
  return (0xff000000 | (bl << 16) | (g << 8) | r) >>> 0;
}

const KEY_A = 0xff3a3330, KEY_B = 0xff2a2522; // ABGR: dim blue-greys

export class Video {
  private ctx: CanvasRenderingContext2D;
  private img!: ImageData;
  private u32!: Uint32Array;
  /** 1x RGB frame (before blending) */
  private base = new Uint32Array(0);
  palette = new Uint32Array(16);
  crop: Crop = { x: 0, y: 0, w: SCREEN_W, h: 272 };
  scale = 0; // 0 = fit
  /** width / height of a C64 pixel on a TV: PAL 0.936, NTSC 0.75 (its 200 lines fill more of the screen) */
  pixelAspect = 0.936;
  blend: BlendMode = 'none';
  /** device pixels per C64 pixel used for blending (1 = blending inactive) */
  factor = 1;
  private masks: Uint16Array[] = [];
  private lastFb: Uint8Array | null = null;
  private edges = new Int32Array(0);
  /** draw a raster beam marker at this framebuffer line (debugger) */
  beamLine = -1;
  beamX = -1;
  /** beam scrub crosshair at this framebuffer position (debugger; -1 = none) */
  cursorX = -1;
  cursorY = -1;
  spriteBounds: (() => Int16Array) | null = null;
  spriteRasterRow = -1;
  /** the CRT filter (null = off) and its canvas, made when first switched on */
  private crt: CrtOptions | null = null;
  private crtScreen: CrtScreen | null = null;

  constructor(public canvas: HTMLCanvasElement, private wrap: HTMLElement) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }

  setPalette(hex: string[]): void { this.palette = paletteToU32(hex); }

  /** call before setGeometry / layout, which size its canvas and draw */
  setCrt(o: CrtOptions | null): void {
    this.crt = o;
    if (o && !this.crtScreen) {
      this.crtScreen = new CrtScreen(() => { this.factor = 0; this.layout(); });
      // over the picture and its scanlines, under the Ultimate menu and the badges
      document.getElementById('scanlines')!.after(this.crtScreen.canvas);
    }
  }

  /** the CRT filter can work here (known once it has been switched on) */
  get crtOk(): boolean { return !this.crtScreen || this.crtScreen.ok; }

  /** the filter is on, works, and the debugger's sprite outlines (which need the plain pixels) are off */
  private get crtShown(): boolean { return !!this.crt && !!this.crtScreen?.ok && !this.spriteBounds; }

  redraw(): void { if (this.lastFb) this.draw(this.lastFb); }

  /** Framebuffer position under a point on screen, or null outside the picture. */
  fbPos(clientX: number, clientY: number): { x: number; y: number } | null {
    const r = this.canvas.getBoundingClientRect();
    let u = (clientX - r.left) / r.width, v = (clientY - r.top) / r.height;
    if (this.crtShown && this.crt!.curvature) [u, v] = curvePoint(u, v);
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return null;
    return { x: this.crop.x + Math.floor(u * this.crop.w), y: this.crop.y + Math.floor(v * this.crop.h) };
  }

  /** border: 'full' = everything rendered, 'normal' = 32px side / 35px top borders, 'none' = 320x200 */
  setGeometry(border: 'full' | 'normal' | 'none', visibleLines: number, firstLine: number): void {
    const displayTop = 51 - firstLine; // framebuffer row of first display line
    if (border === 'full') this.crop = { x: 0, y: 0, w: SCREEN_W, h: visibleLines };
    else if (border === 'none') this.crop = { x: 32, y: displayTop, w: 320, h: 200 };
    else this.crop = { x: 0, y: Math.max(0, displayTop - 35), w: SCREEN_W, h: Math.min(visibleLines, 200 + 35 + 37) };
    this.base = new Uint32Array(this.crop.w * this.crop.h);
    this.factor = 0; // force canvas resize in layout()
    this.layout();
  }

  /** size the canvas element inside its container and pick the blend factor for that size */
  /** full screen with no UI: fill the whole pane, ignoring the fixed scale setting */
  fill = false;
  /** the joystick keys are drawn over the pane's top right corner */
  joyPad = false;

  layout(): void {
    const pane = this.wrap.parentElement!;
    const pad = this.fill ? 0 : 24;
    const availW = pane.clientWidth - pad;
    let availH = pane.clientHeight - pad;
    const w = this.crop.w * this.pixelAspect, h = this.crop.h;
    const fit = this.scale === 0 || this.fill;
    // the pad goes under the picture when there's no empty space for it beside or above
    const full = fit ? Math.min(availW / w, availH / h) : this.scale;
    const low = this.joyPad && !this.fill && (pane.clientWidth - w * full) / 2 < 118 && (pane.clientHeight - h * full) / 2 < 92;
    pane.classList.toggle('joy-low', low);
    if (low) availH -= 26;
    let s = fit ? Math.min(availW / w, availH / h) : this.scale;
    if (fit && s >= 1) s = Math.max(1, s);
    const cw = Math.max(1, Math.floor(w * s)), ch = Math.max(1, Math.floor(h * s));
    this.canvas.style.width = cw + 'px';
    this.canvas.style.height = ch + 'px';
    this.wrap.style.setProperty('--scan-h', `${Math.max(2, (ch / h) )}px`);

    // blending needs room: at least 2 device pixels per C64 pixel in both directions
    const dpr = window.devicePixelRatio || 1;
    const room = Math.floor(Math.min((cw * dpr) / this.crop.w, (ch * dpr) / h));
    const crt = !!this.crt && !!this.crtScreen?.ok; // the filter works on the C64's own pixels
    const f = crt || this.blend === 'none' || room < 2 ? 1 : this.blend === 'scale2x' ? 2 : Math.min(MAX_FACTOR, room);
    let redraw = false;
    if (crt) {
      const c = this.crtScreen!.canvas, dw = Math.round(cw * dpr), dh = Math.round(ch * dpr);
      redraw = c.width !== dw || c.height !== dh; // a resized canvas is blank
      this.crtScreen!.resize(dw, dh);
    }
    if (f !== this.factor) {
      this.factor = f;
      this.canvas.width = this.crop.w * f;
      this.canvas.height = this.crop.h * f;
      this.img = this.ctx.createImageData(this.canvas.width, this.canvas.height);
      this.u32 = new Uint32Array(this.img.data.buffer);
      this.masks = f > 1 ? cornerMasks(this.blend, f) : [];
      redraw = true;
    }
    if (redraw) this.redraw();
  }

  /**
   * A PNG of cropped colour indices (from cropOf) at 1 C64 pixel per pixel.
   * Sprites-only empty pixels are fully transparent.
   */
  async png(data: Uint8Array, w: number, h: number): Promise<Uint8Array> {
    // a plain canvas, not OffscreenCanvas: macOS WebKit before Safari 16.4 has no 2D OffscreenCanvas
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    const out = new Uint32Array(img.data.buffer), pal = this.palette;
    for (let i = 0; i < w * h; i++) { const v = data[i]; out[i] = v < 16 ? pal[v] : 0; }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/png'));
    if (!blob) throw new Error('PNG encoding failed');
    return new Uint8Array(await blob.arrayBuffer());
  }

  /** The cropped part of a framebuffer, for comparing frames. */
  cropOf(fb: Uint8Array, into?: Uint8Array): Uint8Array {
    const { x, y, w, h } = this.crop;
    const out = into && into.length === w * h ? into : new Uint8Array(w * h);
    for (let row = 0; row < h; row++) out.set(fb.subarray((y + row) * SCREEN_W + x, (y + row) * SCREEN_W + x + w), row * w);
    return out;
  }

  setBlend(mode: BlendMode): void {
    this.blend = mode;
    this.factor = 0;
    this.layout();
  }

  draw(fb: Uint8Array): void {
    this.lastFb = fb;
    const { x, y, w, h } = this.crop;
    const pal = this.palette, out = this.factor > 1 ? this.base : this.u32;
    let o = 0;
    for (let row = 0; row < h; row++) {
      let i = (y + row) * SCREEN_W + x;
      for (let col = 0; col < w; col++) {
        const v = fb[i++];
        // sprites-only mode: show empty pixels as a dim 8x8 checkerboard
        out[o++] = v < 16 ? pal[v] : (((x + col) ^ (y + row)) & 8 ? KEY_A : KEY_B);
      }
    }
    if (this.beamLine >= 0) {
      const r = this.beamLine - y;
      if (r >= 0 && r < h) {
        for (let col = 0; col < w; col++) {
          const p = r * w + col;
          out[p] = col + x < this.beamX ? 0xff4040ff : (out[p] & 0xff7f7f7f) | 0xff303000;
        }
      }
    }
    if (this.cursorX >= 0) {
      // dotted cyan crosshair
      const cx = this.cursorX - x, cy = this.cursorY - y;
      if (cx >= 0 && cx < w) for (let row = 0; row < h; row += 2) out[row * w + cx] = 0xffffff00;
      if (cy >= 0 && cy < h) for (let col = 0; col < w; col += 2) out[cy * w + col] = 0xffffff00;
    }
    if (this.factor > 1) this.upscale();
    this.ctx.putImageData(this.img, 0, 0);
    const crt = this.crtShown;
    this.wrap.classList.toggle('crt', crt);
    if (crt) this.crtScreen!.draw(this.u32, w, h, this.crt!);
    if (this.spriteBounds) this.drawSpriteBounds(this.spriteBounds());
  }

  private drawSpriteBounds(spans: Int16Array): void {
    const { x, y, w, h } = this.crop;
    const ctx = this.ctx, f = this.factor;
    const colours = ['#fff', '#5ff', '#ff5', '#f9f', '#9f9', '#fa6', '#9bf', '#f99'];
    const numbers: [number, number, number][] = [];
    ctx.save();
    ctx.scale(f, f);
    ctx.lineWidth = 1;
    for (let sprite = 0; sprite < 8; sprite++) {
      ctx.strokeStyle = ctx.fillStyle = colours[sprite];
      for (let row = 0; row < y + h;) {
        const idx = row * 16 + sprite * 2;
        const left = spans[idx], right = spans[idx + 1];
        let bottom = row + 1;
        if (right > left) {
          while (bottom < spans.length / 16 && spans[bottom * 16 + sprite * 2] === left && spans[bottom * 16 + sprite * 2 + 1] === right) bottom++;
          const hit = this.spriteRasterRow < 0 || (this.spriteRasterRow >= row && this.spriteRasterRow < bottom);
          if (hit && left < x + w && right > x && bottom > y) {
            if (bottom === row + 1) ctx.fillRect(left - x, row - y, right - left, 1);
            else {
              ctx.strokeRect(left - x + 0.5, row - y + 0.5, right - left - 1, bottom - row - 1);
              numbers.push([sprite, left - x, Math.max(row, y) - y]);
            }
          }
        }
        row = bottom;
      }
    }
    ctx.restore();
    // sprite numbers in screen pixels, so they stay readable at any scale
    ctx.font = 'bold 10px monospace';
    ctx.textBaseline = 'top';
    for (const [sprite, bx, by] of numbers) {
      const px = bx * f + 2, py = by * f + 2;
      ctx.fillStyle = '#000';
      ctx.fillRect(px - 1, py - 1, 8, 11);
      ctx.fillStyle = colours[sprite];
      ctx.fillText(String(sprite), px, py);
    }
  }

  /**
   * Scale2x-style corner detection, with each detected corner filled using the mode's shape.
   * Each source row is written as one output row, copied down f-1 times, then the few
   * edge pixels are redrawn in full.
   */
  private upscale(): void {
    const { w, h } = this.crop;
    const f = this.factor, src = this.base, out = this.u32, ow = w * f;
    const [mTL, mTR, mBL, mBR] = this.masks;
    const edges = this.edges.length >= w ? this.edges : (this.edges = new Int32Array(w));
    for (let row = 0; row < h; row++) {
      const r = row * w, ru = row > 0 ? r - w : r, rd = row < h - 1 ? r + w : r;
      const o0 = row * f * ow;
      let n = 0, o = o0;
      for (let col = 0; col < w; col++) {
        const E = src[r + col];
        for (let sx = 0; sx < f; sx++) out[o++] = E;
        const B = src[ru + col], H = src[rd + col];
        const D = src[r + (col > 0 ? col - 1 : col)], F = src[r + (col < w - 1 ? col + 1 : col)];
        if ((B === E && H === E) || (D === E && F === E) || B === H || D === F) continue; // no corner can trigger
        edges[n++] = col;
      }
      for (let sy = 1; sy < f; sy++) out.copyWithin(o0 + sy * ow, o0, o0 + ow);
      for (let e = 0; e < n; e++) {
        const col = edges[e];
        const E = src[r + col], B = src[ru + col], H = src[rd + col];
        const D = src[r + (col > 0 ? col - 1 : col)], F = src[r + (col < w - 1 ? col + 1 : col)];
        const tl = D === B && D !== E, tr = B === F && F !== E, bl = D === H && D !== E, br = H === F && F !== E;
        if (!(tl || tr || bl || br)) continue;
        for (let sy = 0, k = 0, p = o0 + col * f; sy < f; sy++, p += ow) {
          for (let sx = 0; sx < f; sx++, k++) {
            let c = E;
            if (tl) c = mix(c, D, mTL[k]);
            if (tr) c = mix(c, F, mTR[k]);
            if (bl) c = mix(c, D, mBL[k]);
            if (br) c = mix(c, F, mBR[k]);
            out[p + sx] = c;
          }
        }
      }
    }
  }
}
