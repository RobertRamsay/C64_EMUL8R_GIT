// The CRT filter (Settings > Video > CRT filter): a WebGL2 canvas laid over the plain picture, which
// stays underneath untouched (screenshots, the mouse and the debugger use that one). The shader and
// the looks come from AMULET (src/renderer/video.ts).

/** the filter's look: a Commodore monitor, a home TV, crisp, a studio monitor or phosphor dots
 *  (CRT_LOOKS), custom: the user's own (Settings.video.crtCustom), or no filter */
export type CrtLook = 'off' | 'monitor' | 'tv' | 'crisp' | 'pvm' | 'phosphor' | 'custom';
export const CRT_LOOK_NAMES: [CrtLook, string][] = [
  ['off', 'Off'], ['monitor', 'Commodore monitor'], ['tv', 'Home TV'], ['crisp', 'Crisp'],
  ['pvm', 'Studio monitor'], ['phosphor', 'Phosphor'], ['custom', 'Custom (your own)'],
];
/** what a CRT look is made of (the sliders under Settings > Video > Adjust the look) */
export interface CrtParams {
  /** across the picture: -1 a TV's soft blend .. 0 a monitor .. 1 crisp */
  sharp: number;
  /** the scanlines' beams: 1 = a 1084S's; thinner beams leave darker gaps */
  thick: number;
  /** the mask's strength 0..1, and its kind: aperture grille, slot mask, round phosphor dots or none */
  mask: number; maskType: 'grille' | 'slot' | 'dots' | 'none';
  /** the phosphor dots' size: 1 = about a third of an C64 pixel across (0.5..4) */
  dotScale: number;
  /** light spread round bright parts 0..0.3 */
  glow: number;
  /** a Gaussian blur across, in C64 pixels 0..1.5 */
  blur: number;
  /** red and blue a little to either side 0..2 */
  fringe: number;
  /** 0.5..2, black and white kept */
  contrast: number;
  /** darker corners 0..1 */
  vignette: number;
  /** brightness wobbling at 60 Hz 0..0.1, and noise 0..0.1 */
  flicker: number; noise: number;
  /** the look's own brightness (the CRT brightness slider multiplies it) */
  level: number;
}
/** a custom CRT look from the settings file or a configuration (an object, or its JSON): every value in range */
export function readCrtParams(v: unknown): CrtParams | null {
  let cc: any = v;
  if (typeof cc === 'string') { try { cc = JSON.parse(cc); } catch { return null; } }
  if (!cc || typeof cc !== 'object') return null;
  const out: any = { maskType: ['grille', 'slot', 'dots', 'none'].includes(cc.maskType) ? cc.maskType : 'grille' };
  for (const [k, [lo, hi]] of Object.entries(CRT_RANGES)) out[k] = Math.max(lo, Math.min(hi, Number.isFinite(cc[k]) ? cc[k] : k === 'thick' || k === 'contrast' || k === 'level' || k === 'dotScale' ? 1 : 0));
  return out as CrtParams;
}
/** the ranges each CRT slider allows */
export const CRT_RANGES: Record<Exclude<keyof CrtParams, 'maskType'>, [number, number]> = {
  sharp: [-1, 1], thick: [0.5, 1.6], mask: [0, 1], glow: [0, 0.3], blur: [0, 1.5], fringe: [0, 2],
  contrast: [0.5, 2], vignette: [0, 1], flicker: [0, 0.1], noise: [0, 0.1], level: [0.5, 1.5], dotScale: [0.5, 4],
};
/** The CRT filter's looks, as the sliders under Settings → Video → Adjust the look hold them (CrtParams). */
export const CRT_LOOKS: Record<Exclude<CrtLook, 'off' | 'custom'>, CrtParams> = {
  /** a Commodore 1084S style RGB monitor: aperture grille, a little softness, some glow */
  monitor: { sharp: 0, thick: 1, mask: 0.47, maskType: 'grille', glow: 0.07, blur: 0, fringe: 0, contrast: 1, vignette: 0, flicker: 0, noise: 0, level: 1, dotScale: 1 },
  /** a home TV over SCART: softer across, wider beams, a slot mask, more glow and a touch of colour fringe */
  tv: { sharp: -0.16, thick: 1.17, mask: 0.53, maskType: 'slot', glow: 0.14, blur: 0.2, fringe: 0.4, contrast: 1, vignette: 0.3, flicker: 0, noise: 0, level: 1.04, dotScale: 1 },
  /** crisp: sharp pixels across with soft scanlines and a light mask, bright (easy on the eyes) */
  crisp: { sharp: 0.18, thick: 1.12, mask: 0.2, maskType: 'grille', glow: 0.04, blur: 0, fringe: 0, contrast: 1, vignette: 0, flicker: 0, noise: 0, level: 1.05, dotScale: 1 },
  /** a studio monitor (PVM): sharp, thin beams, deep scanlines and a strong grille */
  pvm: { sharp: 0.12, thick: 0.78, mask: 0.5, maskType: 'grille', glow: 0.05, blur: 0, fringe: 0, contrast: 1.05, vignette: 0, flicker: 0, noise: 0, level: 1.08, dotScale: 1 },
  /** phosphor: round phosphor dots in a honeycomb, a soft pixel blur and colour fringe (Painterly Processor's CRT) */
  phosphor: { sharp: -0.06, thick: 1.05, mask: 0.55, maskType: 'dots', glow: 0.1, blur: 0.45, fringe: 0.6, contrast: 1.05, vignette: 0.4, flicker: 0, noise: 0, level: 1.12, dotScale: 1 },
};
const MASK_TYPE: Record<CrtParams['maskType'], number> = { grille: 0, slot: 1, dots: 2, none: 3 };


/** the parameters of a look; null when the filter is off */
export function crtParamsOf(look: CrtLook, custom: CrtParams | null): CrtParams | null {
  if (look === 'off') return null;
  return look === 'custom' ? custom ?? CRT_LOOKS.monitor : CRT_LOOKS[look];
}

export const CURVATURE = 0.06;
/** where the curved picture shows the point under (u, v), both 0..1 across the canvas; can fall outside 0..1 */
export function curvePoint(u: number, v: number): [number, number] {
  const x = u * 2 - 1, y = v * 2 - 1;
  return [x * (1 + CURVATURE * y * y) * 0.5 + 0.5, y * (1 + CURVATURE * x * x) * 0.5 + 0.5];
}

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; vUv.y = 1.0 - vUv.y; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uTex;
uniform ivec2 uLog;    // picture size in C64 pixels
uniform vec2 uOut;     // output size in device pixels
uniform float uScan;   // scanline strength 0..0.8
uniform float uCurve;  // curvature, 0 = flat
uniform vec4 uCrtA;    // horizontal sharpness (-1 soft .. 1 crisp), thinnest and widest beam, beam gain
uniform vec4 uCrtB;    // mask strength, mask type (0 grille, 1 slot, 2 phosphor dots, 3 none), glow, brightness
uniform vec4 uCrtC;    // pixel blur (C64 pixels), colour fringe, contrast, vignette
uniform vec4 uCrtD;    // flicker, noise, time (seconds), phosphor dot size
in vec2 vUv;
out vec4 outColor;

vec3 px(ivec2 p) { return texelFetch(uTex, clamp(p, ivec2(0), uLog - 1), 0).rgb; }

// bilinear in C64 pixels; pixel i has its centre at i + 0.5
vec3 bil(vec2 p) {
  p -= 0.5;
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
  return mix(mix(px(i), px(i + ivec2(1, 0)), f.x), mix(px(i + ivec2(0, 1)), px(i + ivec2(1, 1)), f.x), f.y);
}

// ---------------------------------------------------------------- CRT
// An RGB monitor: a little horizontal softness (it blends dithering, as the
// artists expected), lines drawn as beams that widen with brightness, an
// aperture-grille mask and some glow. Worked in linear light.
vec3 lin(vec3 c) { return c * c; }
vec3 beam(float d, vec3 c) {
  vec3 w = mix(vec3(uCrtA.y), vec3(uCrtA.z), sqrt(c));
  vec3 x = d / w;
  return exp(-0.5 * x * x);
}
// one line of the picture at x (C64 pixels), in linear light, with the horizontal sharpness
vec3 rowAt(int j, float x) {
  x -= 0.5; float ix = floor(x); float fx = x - ix;
  // below 0 towards a plain blend (a TV's softness), above 0 towards a step
  float hs = uCrtA.x;
  fx = clamp((fx - 0.5) * (1.0 + 4.0 * max(hs, 0.0) * max(hs, 0.0)) + 0.5, 0.0, 1.0);
  fx = mix(fx, smoothstep(0.0, 1.0, fx), 0.6 * max(0.0, 1.0 + min(hs, 0.0)));
  int i0 = int(ix);
  return lin(mix(px(ivec2(i0, j)), px(ivec2(i0 + 1, j)), fx));
}
// the line blurred across (a Gaussian over 9 taps a quarter of uCrtC.x C64 pixels apart, sigma half of it)
vec3 rowBlur(int j, float x) {
  if (uCrtC.x < 0.001) return rowAt(j, x);
  vec3 c = vec3(0.0); float t = 0.0;
  for (int k = -4; k <= 4; k++) { float w = exp(-0.125 * float(k * k)); c += rowAt(j, x + float(k) * 0.25 * uCrtC.x) * w; t += w; }
  return c / t;
}
// with colour fringe: red and blue a little to either side, as a TV's colour phasing
vec3 row(int j, float x) {
  if (uCrtC.y < 0.001) return rowBlur(j, x);
  float ph = 0.15 * uCrtC.y;
  return vec3(rowBlur(j, x + ph).r, rowBlur(j, x).g, rowBlur(j, x - ph).b);
}
// round phosphor dots in a honeycomb, red / green / blue side by side (Painterly Processor's phosphor mask)
vec3 phosphorLight(vec2 q) {
  vec2 cell = floor(q); vec3 light = vec3(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 centre = cell + vec2(float(x), float(y)) + 0.5;
    centre.x += mod(centre.y - 0.5, 2.0) * 0.5;
    vec2 d = q - centre;
    vec3 dx = vec3(d.x + 0.24, d.x, d.x - 0.24);
    vec3 dy = vec3(d.y - 0.10, d.y + 0.10, d.y - 0.10);
    light += exp(-(dx * dx / 0.115 + dy * dy / 0.065)) * 1.20;
  }
  return light;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 crt(vec2 p) {
  float y = p.y - 0.5; float iy = floor(y); float fy = y - iy;
  int j0 = int(iy);
  vec3 a = row(j0, p.x);
  vec3 b = row(j0 + 1, p.x);
  vec3 beamed = (a * beam(fy, a) + b * beam(1.0 - fy, b)) * uCrtA.w;
  vec3 flat_ = fy < 0.5 ? a : b;
  float s = clamp(0.45 + uScan, 0.0, 1.0);
  vec3 c = mix(flat_, beamed, s);
  c += lin(bil(p)) * uCrtB.z;                            // glow
  float ppx = uOut.x / float(uLog.x);                    // device pixels per C64 pixel
  float room = clamp((ppx - 2.0) * 0.5, 0.0, 1.0);       // the mask needs room to show
  float ms = room * uCrtB.x;
  if (uCrtB.y < 1.5) {
    int m = int(mod(gl_FragCoord.x, 3.0));
    vec3 mask = vec3(1.0 - ms); mask[m] = 1.0;
    if (uCrtB.y > 0.5) {
      // slot mask: each column of triads broken every 4 rows, neighbouring columns staggered
      float tri = floor(gl_FragCoord.x / 3.0);
      if (mod(gl_FragCoord.y + 2.0 * mod(tri, 2.0), 4.0) < 1.0) mask *= 1.0 - ms * 0.9;
    }
    c *= mask * (1.0 + ms * 0.6);
  } else if (uCrtB.y < 2.5) {
    // dots about a third of an C64 pixel across (times the dot size), at least 3 device pixels (2 when made smaller); each colour's dots average about 0.33 of full light: lifted most of the way (all the way would clip)
    vec3 light = phosphorLight(gl_FragCoord.xy / max(2.0, max(3.0, ppx * 0.34) * uCrtD.w)) / 0.4;
    c *= mix(vec3(1.0), light, room * min(1.0, uCrtB.x * 1.6));
  }
  c *= uCrtB.w;
  c *= 1.0 - uCrtD.x * (0.5 + 0.5 * sin(uCrtD.z * 60.0)); // flicker
  vec3 g = sqrt(max(c, 0.0));
  // vignette: darker towards the corners
  vec2 v = gl_FragCoord.xy / uOut * 2.0 - 1.0;
  g *= 1.0 - uCrtC.w * 0.35 * dot(v * v, vec2(0.5));
  g += uCrtD.y * (hash(gl_FragCoord.xy + fract(uCrtD.z) * vec2(97.0, 13.0)) - 0.5); // noise
  g = clamp(g, 0.0, 1.0);
  // contrast that keeps black black and white white
  if (abs(uCrtC.z - 1.0) > 0.001) { vec3 hi = pow(g, vec3(uCrtC.z)), lo = pow(1.0 - g, vec3(uCrtC.z)); g = hi / max(hi + lo, vec3(1e-5)); }
  return g;
}

void main() {
  vec2 uv = vUv;
  float vig = 1.0;
  if (uCurve > 0.0) {
    vec2 c = uv * 2.0 - 1.0;
    c *= 1.0 + uCurve * c.yx * c.yx;   // curvePoint() below does the same for the mouse
    uv = c * 0.5 + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    vec2 v = uv * (1.0 - uv);
    vig = clamp(pow(v.x * v.y * 40.0, 0.25), 0.0, 1.0);
  }
  outColor = vec4(crt(uv * vec2(uLog)) * vig, 1.0);
}`;

const UNIFORMS = ['uTex', 'uLog', 'uOut', 'uScan', 'uCurve', 'uCrtA', 'uCrtB', 'uCrtC', 'uCrtD'] as const;
interface Gl { gl: WebGL2RenderingContext; u: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null> }

export interface CrtOptions {
  params: CrtParams;
  /** 0..0.8 */
  scanlines: number;
  /** 1 = as the look has it */
  bright: number;
  curvature: boolean;
}

export class CrtScreen {
  readonly canvas = document.createElement('canvas');
  private g: Gl | null;
  private texW = 0;
  private texH = 0;

  /** onRestored: the graphics driver came back after a reset, the picture must be drawn again */
  constructor(onRestored: () => void) {
    this.canvas.id = 'crt-canvas';
    this.g = this.initGl();
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.g = null; onRestored(); });
    this.canvas.addEventListener('webglcontextrestored', () => { this.g = this.initGl(); this.texW = this.texH = 0; onRestored(); });
  }

  /** false: no WebGL2 here (or the driver is resetting), the plain picture shows instead */
  get ok(): boolean { return !!this.g; }

  private initGl(): Gl | null {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true });
    if (!gl) return null;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    try {
      const prog = gl.createProgram()!;
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const u = {} as Gl['u'];
      for (const n of UNIFORMS) u[n] = gl.getUniformLocation(prog, n);
      gl.uniform1i(u.uTex, 0);
      return { gl, u };
    } catch (e) {
      console.error('CRT filter unavailable', e);
      return null;
    }
  }

  /** size in device pixels */
  resize(w: number, h: number): void {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  }

  /** pixels: w x h, RGBA */
  draw(pixels: Uint32Array, w: number, h: number, o: CrtOptions): void {
    if (!this.g || this.g.gl.isContextLost()) return;
    const { gl, u } = this.g, k = o.params;
    const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, w * h * 4);
    if (this.texW !== w || this.texH !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      this.texW = w; this.texH = h;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform2i(u.uLog, w, h);
    gl.uniform2f(u.uOut, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uScan, o.scanlines);
    gl.uniform1f(u.uCurve, o.curvature ? CURVATURE : 0);
    // sharpness: past the soft end (-0.2) it blurs across, up to 3.2 C64 pixels more
    const hs = 5 * k.sharp, soft = Math.max(0, -hs - 1) * 0.8;
    // thicker lines are wider beams, and the gaps between thinner ones need brighter beams
    gl.uniform4f(u.uCrtA, hs, 0.30 * k.thick, 0.52 * k.thick, 1.35 * Math.pow(k.thick, -0.68));
    gl.uniform4f(u.uCrtB, k.mask * 0.6, MASK_TYPE[k.maskType], k.glow, k.level * o.bright);
    gl.uniform4f(u.uCrtC, k.blur + soft, k.fringe, k.contrast, k.vignette);
    gl.uniform4f(u.uCrtD, k.flicker, k.noise, (performance.now() / 1000) % 1000, k.dotScale);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
