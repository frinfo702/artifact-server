/**
 * Lexicographical Base-62 fractional indexing for O(1) block ordering.
 * Keys compare strictly via ASCII code units (a < b ? -1 : a > b ? 1 : 0),
 * matching SQLite's default BINARY collation. Never use localeCompare.
 */

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length; // 62
const MID = DIGITS[Math.floor(BASE / 2)]; // 'V'

export function compareSortKey(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function midpoint(a: string, b: string | null): string {
  if (b !== null && a >= b) {
    throw new Error(`Invalid fractional bounds: "${a}" >= "${b}"`);
  }
  if (a === "") {
    if (b === null) return "a0";
    // Find midpoint between "" and b
    let i = 0;
    while (i < b.length && b[i] === DIGITS[0]) i++;
    if (i === b.length) {
      return b + MID;
    }
    const digit = DIGITS.indexOf(b[i]);
    if (digit > 1) {
      return b.slice(0, i) + DIGITS[Math.floor(digit / 2)];
    }
    return b.slice(0, i) + DIGITS[0] + MID;
  }

  // Pad virtual trailing '0's up to common prefix where a and b differ
  let i = 0;
  while (true) {
    const ca = i < a.length ? DIGITS.indexOf(a[i]) : 0;
    const cb = b !== null && i < b.length ? DIGITS.indexOf(b[i]) : BASE;
    if (ca === -1 || cb === -1) {
      throw new Error(`Invalid character in sort_key: a="${a}" b="${b}"`);
    }
    if (ca + 1 < cb) {
      const mid = Math.floor((ca + cb) / 2);
      return a.slice(0, i) + DIGITS[mid];
    }
    if (ca === cb) {
      i++;
      continue;
    }
    // ca + 1 === cb: prefix up to i matches a, extend past a[i]
    const prefix = a.slice(0, i) + DIGITS[ca];
    let j = i + 1;
    while (true) {
      const restA = j < a.length ? DIGITS.indexOf(a[j]) : 0;
      if (restA < BASE - 1) {
        const mid = Math.floor((restA + BASE) / 2);
        return prefix + a.slice(i + 1, j) + DIGITS[mid];
      }
      j++;
    }
  }
}

export function generateKeyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null) {
    if (a === b) {
      // Concurrent insertion tie-break fallback: append '0V' which is > a
      return a + DIGITS[0] + MID;
    }
    if (a > b) {
      throw new Error(`Invalid order: "${a}" > "${b}"`);
    }
  }
  if (a === null && b === null) return "a0";
  if (a === null) {
    // Before b: keep keys in clean 'a...' range when possible, else midpoint from ""
    const first = DIGITS.indexOf(b![0]);
    if (first > 1) {
      return DIGITS[Math.floor(first / 2)] + "0";
    }
    return midpoint("", b);
  }
  if (b === null) {
    // After a: step up cleanly without exploding key length
    const last = DIGITS.indexOf(a[a.length - 1]);
    if (last < BASE - 2 && a.length <= 4) {
      return a.slice(0, -1) + DIGITS[last + 2];
    }
    return midpoint(a, null);
  }
  return midpoint(a, b);
}

export function generateNKeysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [generateKeyBetween(a, b)];
  if (b === null) {
    const out: string[] = [];
    let cur = a;
    for (let i = 0; i < n; i++) {
      cur = generateKeyBetween(cur, null);
      out.push(cur);
    }
    return out;
  }
  if (a === null) {
    const out: string[] = [];
    let cur = b;
    for (let i = 0; i < n; i++) {
      cur = generateKeyBetween(null, cur);
      out.unshift(cur);
    }
    return out;
  }
  const mid = Math.floor(n / 2);
  const pivot = generateKeyBetween(a, b);
  return [
    ...generateNKeysBetween(a, pivot, mid),
    pivot,
    ...generateNKeysBetween(pivot, b, n - mid - 1),
  ];
}
