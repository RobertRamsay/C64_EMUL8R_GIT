// Colours for assembler sources in a project folder (KickAssembler's language), one line at a time.
// Strings in, HTML out: no DOM, so it can be tested on its own.

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const OPS = new Set(('adc and asl bcc bcs beq bit bmi bne bpl brk bvc bvs clc cld cli clv cmp cpx cpy dec dex dey eor inc inx iny jmp jsr lda ldx ldy lsr nop ora pha php pla plp rol ror rti rts sbc sec sed sei sta stx sty tax tay tsx txa txs tya '
  + 'slo rla sre rra sax lax dcp isc anc asr arr sbx xaa tas shy shx ahx las alr axs isb').split(' '));
const COLOURS = new Set('black white red cyan purple green blue yellow orange brown light_red dark_gray dark_grey gray grey light_green light_blue light_gray light_grey'.split(' '));

/** Is the text still inside a block comment after this line? */
export function commentAfter(line: string, inside: boolean): boolean {
  for (let i = 0; i < line.length; i++) {
    if (inside) { const e = line.indexOf('*/', i); if (e < 0) return true; i = e + 1; inside = false; continue; }
    const c = line[i];
    if (c === '"') { const e = line.indexOf('"', i + 1); if (e < 0) return false; i = e; }
    else if (c === '/' && line[i + 1] === '/') return false;
    else if (c === '/' && line[i + 1] === '*') { inside = true; i++; }
  }
  return inside;
}

/** One line as HTML. `errCol` (1-based) marks the word with the mistake. */
export function highlightKick(line: string, inside = false, errCol?: number): string {
  let out = '', i = 0;
  const put = (end: number, cls: string) => {
    let t = esc(line.slice(i, end));
    if (errCol !== undefined && errCol - 1 >= i && errCol - 1 < end) t = `<span class="errtok">${t}</span>`;
    out += cls ? `<span class="${cls}">${t}</span>` : t;
    i = end;
  };
  while (i < line.length) {
    const rest = line.slice(i);
    let m: RegExpExecArray | null;
    if (inside) { const e = line.indexOf('*/', i); put(e < 0 ? line.length : e + 2, 'com'); inside = false; }
    else if (rest.startsWith('//')) put(line.length, 'com');
    else if (rest.startsWith('/*')) { const e = line.indexOf('*/', i + 2); put(e < 0 ? line.length : e + 2, 'com'); }
    else if ((m = /^"[^"]*"?|^'.'/.exec(rest))) put(i + m[0].length, 'str');
    else if ((m = /^\$[0-9a-f]+|^%[01]+|^\d+(\.\d+)?/i.exec(rest))) put(i + m[0].length, 'num');
    else if ((m = /^[.#][a-z]\w*/i.exec(rest)) && (rest[0] === '.' ? !/[\w)]$/.test(line.slice(0, i)) : !line.slice(0, i).trim())) put(i + m[0].length, 'fn');
    else if ((m = /^!?[a-z_]\w*/i.exec(rest))) {
      const w = m[0].toLowerCase(), end = i + m[0].length;
      const label = line[end] === ':' && !/[\w.]$/.test(line.slice(0, i));
      put(end, OPS.has(w) && !label && !/\.$/.test(line.slice(0, i)) ? 'kw' : label || COLOURS.has(w) ? 'named' : '');
    } else put(i + 1, '');
  }
  if (errCol !== undefined && errCol - 1 >= line.length) out += '<span class="errtok"> </span>';
  return out;
}

export const plainLine = (line: string) => esc(line);
