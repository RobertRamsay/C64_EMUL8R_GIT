// The two Ultimate Space Harrier launchers share these paths and a paired resource
// header. Recognise the disk contents, not a filename shared with older C64 games.
import { MemoryUciFs, normUciPath, type UltimateCfgOverride } from './uci';

const usb = '/USB0/Ultimate-Space-Harrier';
const reuName = 'MOS48_TITLE1.reu', binName = 'SH_ASSETS.BIN';

export function harrierLauncher(disk: Uint8Array): 'direct' | 'desktop' | null {
  const has = (s: string) => {
    for (let i = disk.indexOf(s.charCodeAt(0)); i >= 0; i = disk.indexOf(s.charCodeAt(0), i + 1)) {
      let j = 1;
      while (j < s.length && disk[i + j] === s.charCodeAt(j)) j++;
      if (j === s.length) return true;
    }
    return false;
  };
  if (!has(usb) || !has(binName) || !has(reuName.toUpperCase())) return null;
  return has('Space Harrier DeskTop') ? 'desktop' : 'direct';
}

export const harrierConfig: UltimateCfgOverride = {
  machine: { video: 'PAL', turbo: 48, turboControl: 'registers', badlines: false,
    trueDrive: false, reuSize: 16384, uci: true, ultimateAudio: true },
};

// Accept loose downloads and the original Ultimate storage layout. Only expose
// the two resources to the game, even when the disk lives in Downloads.
export async function harrierFiles(source: MemoryUciFs): Promise<MemoryUciFs | string> {
  const find = async (name: string) => {
    for (const dir of [source.homeDir, usb, '/USB0', '/USB1/Ultimate-Space-Harrier', '/USB2/Ultimate-Space-Harrier', '/SD/Ultimate-Space-Harrier']) {
      const f = await source.loadFile(normUciPath(dir, name));
      if (f) return f.data;
    }
    return null;
  };
  const [reu, bin] = await Promise.all([find(reuName), find(binName)]);
  if (!reu || !bin) return 'Could not read ' + [!reu && reuName, !bin && binName].filter(Boolean).join(' or ') + '.';
  if (reu.length !== 16777216) return reuName + ' must be exactly 16 MiB.';
  // The direct launcher compares the first 25 bytes against the copy at $0C6000.
  if (bin.length < 52 || String.fromCharCode(...bin.subarray(0, 8)) !== 'SHPACK03') return binName + ' has an invalid or unsupported header.';
  if (!bin.subarray(0, 25).every((v, i) => v === reu[0xc6000 + i])) return 'The REU and BIN files are from different builds.';
  // SHTITLE1 contains the file offset, REU destination and length of the title.
  const header = new DataView(bin.buffer, bin.byteOffset, 52);
  if (!header.getUint32(48, true) || header.getUint32(40, true) + header.getUint32(48, true) > bin.length)
    return binName + ' is missing title data. Download the complete file again.';
  const fs = new MemoryUciFs();
  fs.addFile(usb + '/' + reuName, reu);
  fs.addFile(usb + '/' + binName, bin);
  return fs;
}
