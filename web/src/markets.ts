/**
 * AutoCall market naming. The full spec of a market lives in its on-chain name so the
 * front end can list and explain markets with no backend:
 *   "AC SOL>71.05 @1764320400"   (asset, strike, settlement unix time)  <= 64 bytes
 */
export interface CallSpec {
  asset: string;
  strike: number;
  settleTs: number;
}

/**
 * Strict name grammar (audit F-07): asset 2-6 capitals; strike is a plain decimal (no leading zeros, no sign, no exponent,
 * no second dot) with <= 8 decimals; settle time 9-11 digits.
 */
const RE = /^AC ([A-Z]{2,6})>((?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,8})?) @([0-9]{9,11})$/;
/** Sanity bounds: strikes are positive prices below 1e9; settle times fall between 2001 and 2100. */
export const MAX_STRIKE = 1e9;
const MIN_SETTLE_TS = 1_000_000_000;
const MAX_SETTLE_TS = 4_102_444_800;

/**
 * Parse a strike from its decimal text. Returns null unless the value is finite, > 0, <= MAX_STRIKE, has at most 15
 * significant digits (so it is represented exactly: the decimal text round-trips through a double unchanged).
 */
export function parseStrike(text: string): number | null {
  if (!/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,8})?$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_STRIKE) return null;
  const frac = text.includes(".") ? text.length - text.indexOf(".") - 1 : 0;
  const sig = text.replace(".", "").replace(/^0+/, "").length; // significant digits
  if (sig > 15 || n.toFixed(frac) !== text) return null; // a double only holds 15 decimal digits exactly
  return n;
}

export function encodeName(s: CallSpec): string {
  const dp = s.strike >= 1000 ? 0 : s.strike >= 10 ? 2 : 4;
  const name = `AC ${s.asset}>${Number.isFinite(s.strike) ? s.strike.toFixed(dp) : s.strike} @${s.settleTs}`;
  // never create a market whose own name the keeper / app would refuse to parse (e.g. strike 0.00004 rounds to 0.0000)
  if (decodeName(name) === null) throw new Error(`refusing to create market: invalid spec ${JSON.stringify(s)} -> "${name}"`);
  return name;
}

export function decodeName(name: string): CallSpec | null {
  const m = RE.exec(name.trim());
  if (!m) return null;
  const strike = parseStrike(m[2]);
  const settleTs = Number(m[3]);
  if (strike === null || !Number.isSafeInteger(settleTs) || settleTs < MIN_SETTLE_TS || settleTs > MAX_SETTLE_TS) return null;
  return { asset: m[1], strike, settleTs };
}

export function nameFromBytes(bytes: number[]): string {
  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(/\0+$/, "");
}

export function humanQuestion(s: CallSpec): string {
  const t = new Date(s.settleTs * 1000).toISOString().slice(11, 16);
  return `Will ${s.asset} be above $${s.strike.toLocaleString("en-US")} at ${t} UTC?`;
}
