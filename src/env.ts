/**
 * Strict parsing of numeric / flag environment variables (fail closed).
 *
 * `Number(process.env.X ?? default)` turns a typo such as "30s" or "" into NaN, and NaN silently disables checks
 * (`lag > NaN` is always false, so a NaN MAX_RESOLVE_LAG_SECS would never hold a late price). These helpers return the
 * default when the variable is unset and throw a clear error for any value that is not a finite number in range.
 */

export class EnvConfigError extends Error {
  constructor(msg: string) { super(msg); this.name = "EnvConfigError"; }
}

export interface NumRule { min: number; max: number; integer?: boolean }

export function parseNumberEnv(name: string, raw: string | undefined, fallback: number, rule: NumRule): number {
  if (raw === undefined) return fallback;
  const t = raw.trim();
  const n = Number(t);
  const kind = rule.integer ? "an integer" : "a number";
  if (t === "" || !/^[0-9.]+$/.test(t) || !Number.isFinite(n)) throw new EnvConfigError(`${name} must be ${kind} between ${rule.min} and ${rule.max}, got ${JSON.stringify(raw)}`);
  if (rule.integer && !Number.isInteger(n)) throw new EnvConfigError(`${name} must be ${kind}, got ${JSON.stringify(raw)}`);
  if (n < rule.min || n > rule.max) throw new EnvConfigError(`${name} must be between ${rule.min} and ${rule.max}, got ${n}`);
  return n;
}

/** Only "1" (on) and "0" (off) are accepted; unset means off. Anything else ("true", "yes", " 1") is an error, not a silent off. */
export function parseFlagEnv(name: string, raw: string | undefined): boolean {
  if (raw === undefined || raw === "0") return false;
  if (raw === "1") return true;
  throw new EnvConfigError(`${name} must be 1 or 0, got ${JSON.stringify(raw)}`);
}

/** Comma-separated asset list: upper-cased, trimmed, non-empty, no duplicates, each one in `known`. */
export function parseAssetsEnv(raw: string | undefined, known: readonly string[], fallback = "SOL"): string[] {
  const list = (raw ?? fallback).split(",").map((s) => s.trim().toUpperCase());
  if (list.length === 0 || list.some((a) => a === "")) throw new EnvConfigError(`ASSETS must be a comma-separated list such as SOL,BTC, got ${JSON.stringify(raw)}`);
  const unknown = list.filter((a) => !known.includes(a));
  if (unknown.length) throw new EnvConfigError(`ASSETS has unsupported asset(s) ${unknown.join(",")}; supported: ${known.join(",")}`);
  if (new Set(list).size !== list.length) throw new EnvConfigError(`ASSETS lists an asset twice: ${list.join(",")}`);
  return list;
}

export type OracleKind = "pyth" | "mock";

/**
 * ORACLE must be pyth or mock. The mock source is a random walk for offline demos: settling a devnet market against it
 * would publish a made-up outcome, so it is refused unless NETWORK=localnet.
 */
export function parseOracleEnv(raw: string | undefined, networkName: string): OracleKind {
  const v = (raw ?? "pyth").trim();
  if (v !== "pyth" && v !== "mock") throw new EnvConfigError(`ORACLE must be pyth or mock, got ${JSON.stringify(raw)}`);
  if (v === "mock" && networkName !== "localnet") throw new EnvConfigError(`ORACLE=mock is only allowed with NETWORK=localnet (got NETWORK=${networkName}); devnet markets settle from Pyth`);
  return v;
}

/** BUDGET_UNTIL: unset or empty = no budget stretching (0); otherwise an ISO time that must parse. Returns unix seconds. */
export function parseBudgetUntil(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 0;
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) throw new EnvConfigError(`BUDGET_UNTIL must be an ISO time such as 2026-12-08T21:00:00Z, got ${JSON.stringify(raw)}`);
  return Math.floor(ms / 1000);
}
