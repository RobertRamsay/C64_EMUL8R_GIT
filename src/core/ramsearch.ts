// RAM value search ("cheat finder") and watch values, byte or 16-bit word
// (low byte first, as the 6502 stores them). Pure functions, no DOM.

export type ValueSize = 1 | 2;

export type SearchTest =
  | 'equals'        // current value == value
  | 'decreased1'    // went down by exactly 1 since the last snapshot
  | 'increased1'
  | 'decreasedBy'   // went down by exactly `value`
  | 'increasedBy'
  | 'decreased'     // went down by any amount
  | 'increased'
  | 'changed'
  | 'same';

/** tests that compare with the previous snapshot (the others need none) */
export const NEEDS_BASELINE: ReadonlySet<SearchTest> = new Set(['decreased1', 'increased1', 'decreasedBy', 'increasedBy', 'decreased', 'increased', 'changed', 'same']);
/** tests that take a number */
export const NEEDS_VALUE: ReadonlySet<SearchTest> = new Set(['equals', 'decreasedBy', 'increasedBy']);

export function readValue(mem: ArrayLike<number>, addr: number, size: ValueSize): number {
  return size === 1 ? mem[addr & 0xffff] : mem[addr & 0xffff] | (mem[(addr + 1) & 0xffff] << 8);
}

/** every address a value of this size can start at */
export function allAddresses(size: ValueSize): number[] {
  return Array.from({ length: size === 1 ? 0x10000 : 0xffff }, (_, a) => a);
}

/**
 * Candidates that pass the test, comparing `now` with the `before` snapshot.
 * Differences wrap like the CPU's arithmetic, so a byte counter going $00 -> $FF
 * decreased by one; "decreased"/"increased" (any amount) take the shorter way round.
 */
export function filterCandidates(now: ArrayLike<number>, before: ArrayLike<number>, candidates: readonly number[],
    test: SearchTest, size: ValueSize, value = 0): number[] {
  const mask = size === 1 ? 0xff : 0xffff, half = (mask + 1) >> 1;
  return candidates.filter((a) => {
    const v = readValue(now, a, size);
    if (test === 'equals') return v === (value & mask);
    const diff = (v - readValue(before, a, size)) & mask; // how far it went up, modulo the size
    switch (test) {
      case 'decreased1': return diff === mask;
      case 'increased1': return diff === 1;
      case 'decreasedBy': return value > 0 && diff === ((mask + 1 - (value & mask)) & mask);
      case 'increasedBy': return value > 0 && diff === (value & mask);
      case 'decreased': return diff >= half;
      case 'increased': return diff > 0 && diff < half;
      case 'changed': return diff !== 0;
      default: return diff === 0;
    }
  });
}
