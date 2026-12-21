// Ultimate BASIC -> C64 Dev Machine project (the "step up": the same program as
// assembly code blocks, to carry on in the Dev Machine's node editor).
//
// The program is compiled with devMachine: true, so its code starts at $080E, where
// the Dev Machine's own BASIC line (10 SYS 2062) jumps. The project has:
//  - SYSTEM INIT with no code (the program needs the machine as BASIC left it: ROMs on, interrupts on)
//  - a VARIABLES block: the variables' addresses (equates) and the @asset lines
//  - the program's parts (main program, each procedure, the runtime, text and data) as code
//    blocks down the spine, each starting where the one above ends
//  - "code at" programs: a JMP on the spine and the code under an ORG at its address
//  - things at fixed addresses (tunes, sprite pictures before "code at" code) as data blocks
//    under their own ORG; character sets as CHAR_SET assets, editable in the Dev Machine
// Pure TypeScript (no DOM): the shape follows the Dev Machine's own C64 Engine importer
// (C64DevMachine_GIT/tools/c64engine_import/convert.mjs).

import type { CompileResult } from './codegen';
import { DM_START } from './codegen';
import { toSource } from './source';

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return 'b64:' + btoa(s);
};
const h4 = (v: number) => '$' + v.toString(16).toUpperCase().padStart(4, '0');
const dataLines = (b: Uint8Array) => {
  const out: string[] = [];
  for (let i = 0; i < b.length; i += 16) out.push('    .byte ' + Array.from(b.subarray(i, i + 16), (v) => '$' + v.toString(16).toUpperCase().padStart(2, '0')).join(','));
  return out.join('\n');
};

export interface DevMachineExport {
  project: Record<string, unknown>;
  /** what's in it, in a few words */
  summary: string;
}

/** Build the project from a program compiled with { source: true, devMachine: true }. */
export function devMachineProject(r: CompileResult, title: string): DevMachineExport {
  const src = r.source;
  if (!src) throw new Error('internal: compile with source: true');
  // When the compiler moved the program past an asset, its PRG padding
  // contains that asset too. Emit it only once, in its own column or asset.
  const moved = src.org === 0x0801 && src.fixed.some((f) => f.from < r.start);
  const codeAt = src.org !== 0x0801 || moved;
  const from = codeAt ? r.start : DM_START;
  const main = moved ? src.items.findIndex((i) => i.k === 'section' && i.title === 'main program') : 0;
  if (main < 0 || from < DM_START) throw new Error('Missing Dev Machine entry point');
  const out = toSource(moved ? { ...src, org: from, items: src.items.slice(main) } : src, title, { devMachine: true, from });

  let uid = 700100;
  const H: Record<string, number> = { INIT: 80, MACRO_CODE: 100, COMMENT: 100, ORG: 80 };
  const node = (type: string, code: unknown[], x: number, y: number, extra: Record<string, unknown> = {}) => ({
    comment_arrows: [], code, x, y, comment_h: 0, comment_w: 0, comment_w_mult: 1, x_indent: 0,
    code_descriptor: type === 'MACRO_CODE' ? 'Code Block' : '', proxy: true, collapsed: false, pc_address: 0, connected: type !== 'COMMENT',
    org_parent_x: -1, org_parent_y: -1, has_org_parent: false, binary_blob: '', type,
    title: type === 'INIT' ? 'SYSTEM INIT' : type === 'COMMENT' ? 'COMMENT' : type === 'ORG' ? 'ORG BLOCK' : 'CODE BLOCK',
    stable_uid: ++uid, end_address: 0, height: H[type] ?? 100, params: [], custom_title: '', wire_in_source: -1, wire_out_target: -1,
    org_uid: -1, show_only_used: false, scroll_alias: '', anim_alias: '', helper_text: '', ...extra,
  });
  const X = 400, TOP = 340, COL = 280, SPINE_GAP = 560;
  const nodes: Record<string, unknown>[] = [];
  const assets: Record<string, unknown>[] = [];
  const blockTitle = (t: string) => t.toUpperCase().replace(/[^A-Z0-9 :_-]/g, '').slice(0, 30);

  // character sets become assets (the Dev Machine places them at their address when an @asset line names them)
  const assetLines: string[] = [];
  const base = { reu_filename: '', reu_size: 0, reu_used: 0, linked_assets: [], reu_base_file: '', in_build: '', file: '', order: -1, load_later: false, d64_filename: '' };
  const fixed: { from: number; bytes: Uint8Array; what: string }[] = [];
  if (moved && r.sprites && r.sprites.to <= from) {
    const s = r.sprites;
    fixed.push({ from: s.from, bytes: src.bytes.slice(s.from - src.org, s.to - src.org), what: 'sprite pictures' });
  }
  let fonts = 0;
  for (const f of src.fixed) {
    if (/^character set/i.test(f.what)) {
      const name = fonts++ ? `FONT${fonts}` : 'FONT';
      assetLines.push(`; @asset ${name}`);
      assets.push({ ...base, group: 'GRAPHICS', name, type: 'CHAR_SET', address: f.from, blob: b64(f.bytes.subarray(0, 2048)),
        meta: { tone_sorted: false, char_count: Math.floor(Math.min(2048, f.bytes.length) / 8), mc_fg: 1, mc_col1: 1, mc_bg: 6, mc_col2: 2, mc_mode: 0,
          ecm_bg3: 3, ecm_bg2: 14, ecm_bg1: 6, format: 'RAW', tile_types: new Array(256).fill(0), bmp_mode: 'HR', total_size: Math.min(2048, f.bytes.length) } });
    } else fixed.push(f);
  }

  // the spine: INIT (empty), VARIABLES, then the program's parts (or a JMP to "code at" code)
  let y = TOP;
  nodes.push(node('INIT', [], X, y)); y += H.INIT;
  const spine = (t: string, text: string) => {
    nodes.push(node('MACRO_CODE', [['code_block', text]], X, y, { title: blockTitle(t), custom_title: blockTitle(t) }));
    y += H.MACRO_CODE;
  };
  spine('VARIABLES', [
    '; the program\'s variables: they sit after the code and are cleared when it starts',
    ...(out.equates ? [out.equates] : ['; (none)']),
    ...assetLines,
  ].join('\n'));
  let col = 0;
  const orgColumn = (at: number, parts: { title: string; text: string }[]) => {
    col++;
    const cx = X + SPINE_GAP + (col - 1) * COL;
    nodes.push(node('ORG', [['org', 0]], cx, TOP, { proxy: false, connected: false, pc_address: at, org_uid: col, title: 'ORG BLOCK' }));
    let cy = TOP + H.ORG;
    for (const p of parts) {
      nodes.push(node('MACRO_CODE', [['code_block', p.text]], cx, cy, { title: blockTitle(p.title), custom_title: blockTitle(p.title), has_org_parent: true, org_parent_x: cx, org_parent_y: TOP }));
      cy += H.MACRO_CODE;
    }
  };
  if (codeAt) {
    // The PRG loader normally does the banking. Dev Machine places the
    // code directly at its destination, so the return must be in low RAM.
    const start = r.basicOff && !moved
      ? ['LDA #$36', 'STA $01', `JSR ${h4(from)}`, 'LDA #$37', 'STA $01', 'RTS']
      : [`JMP ${h4(from)}`];
    spine('START', [`; the program runs at ${h4(from)}`, ...start.map((s) => '    ' + s)].join('\n'));
    orgColumn(from, out.blocks.map((b) => ({ title: b.title, text: b.text })));
  } else {
    for (const b of out.blocks) spine(b.title, b.text);
  }
  for (const f of fixed) orgColumn(f.from, [{ title: f.what, text: `; ${f.what.replace(/[{}!@]/g, '')}, at its fixed address\n${dataLines(f.bytes)}` }]);

  const readme = [
    `${title}: made by Ultimate BASIC in C64EMUL8R.`,
    'This is the compiled program as assembly: the main program, each procedure and function, the runtime library, then the text and data. Names come from your program.',
    'SYSTEM INIT is left empty on purpose: the program wants the C64 as BASIC leaves it (ROMs on, interrupts on).',
    'VARIABLES holds the variables\' addresses: they sit after the code, so keep room there if the code grows.',
    ...(assets.length ? ['The character set is the FONT asset: edit it in the asset list.'] : []),
  ].join('\n\n');
  nodes.push(node('COMMENT', [['Comment', readme]], X - 640, TOP, { comment_w_mult: 2, collapsed: false, connected: false }));

  const project = {
    basic_unlocked: false, kernal_unlocked: false, creator_locked: false, build_target: 0, code_editor_font_index: 1,
    next_stable_uid: uid + 10, map_global_mixed: 1,
    asset_groups: assets.length ? ['GRAPHICS'] : [], asset_sort_mode: 'ADDR', ignored_conflicts: [],
    map_tile_bank_sel: -1, map_tile_bank: [], nodes, assets, boxes: [],
  };
  const parts = out.blocks.length;
  const summary = `${parts} code block${parts === 1 ? '' : 's'}${fixed.length ? `, ${fixed.length} at fixed addresses` : ''}${assets.length ? `, ${assets.length} character set asset${assets.length === 1 ? '' : 's'}` : ''}`;
  return { project, summary };
}
