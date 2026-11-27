import { formatUnits, hexToString, parseUnits, stringToHex, type Hex } from 'viem';

export const USDC_DECIMALS = 6;

/** $1,250 · $2.50 · −$180 */
export function usd(value: bigint, signed = false): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const [whole = '0', frac = ''] = formatUnits(abs, USDC_DECIMALS).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decimals = frac ? '.' + (frac.length < 2 ? frac.padEnd(2, '0') : frac) : '';
  const sign = negative ? '−' : signed ? '+' : '';
  return `${sign}$${grouped}${decimals}`;
}

/** Parses a user-typed amount. Returns null for anything that is not a plain non-negative USDC amount. */
export function parseUsd(input: string): bigint | null {
  const s = input.trim().replace(/,/g, '');
  if (!/^\d{1,12}(\.\d{0,6})?$|^\.\d{1,6}$/.test(s)) return null;
  return parseUnits(s as `${number}`, USDC_DECIMALS);
}

export const plainAmount = (value: bigint) => formatUnits(value, USDC_DECIMALS);
export const short = (s: string) => (s.length > 13 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s);

/** Obligation names are stored on-chain as bytes32, so at most 31 bytes of UTF-8. */
export const byteLength = (s: string) => new TextEncoder().encode(s).length;
export const encodeRef = (s: string): Hex => stringToHex(s, { size: 32 });
export const decodeRef = (h: Hex): string => hexToString(h, { size: 32 }).replace(/\0+$/, '');

export function dateTime(seconds: number | undefined): string {
  if (!seconds) return '—';
  const d = new Date(seconds * 1000);
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}
