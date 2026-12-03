/**
 * Read-only risk checks for AutoCall markets. Pure functions (no RPC, no keys): they take what was read from chain and
 * from the oracle and return a list of flags, so the same rules run in the keeper, in `npm run risk:report` and in tests.
 *
 * Flags are warnings for a person to look at. They do not change a market and they cannot prove a market is sound:
 * settlement is still attested by the keeper key (see README "Oracle notes").
 */
import type { MarketAccount } from "@pm-amm/sdk";
import { decodeName } from "./markets";
import { marketState, quoteSwap } from "./pm-amm-helpers";
import { MAX_NAME_END_SKEW_SECS } from "./settle";

export type Severity = "high" | "warn" | "info";
export interface RiskFlag { code: string; severity: Severity; message: string }

/** What the checks need to know about one market (all read from chain, or derived with src/pm-amm-helpers.ts). */
export interface MarketView {
  /** On-chain market name, e.g. "AC SOL>70.87 @1795859551". */
  name: string;
  /** On-chain end time (unix seconds). The program uses this, not the time in the name. */
  endTs: number;
  resolved: boolean;
  /** pm-AMM implied YES price in [0, 1] (marketState().price). */
  yesPrice: number;
  /** Price impact, in basis points and excluding the 2% fee, of buying YES with `impactProbeUsdc` mUSDC. Omit if unknown. */
  buyImpactBps?: number;
}

export interface OracleView { price: number; conf: number; publishTime: number }

export interface RiskLimits {
  /** The settle time written in the name may differ from the on-chain endTs by at most this (creation latency; 0-3 s measured on 119 devnet markets). */
  maxNameEndSkewSecs: number;
  /** An expired market still unresolved after this long is overdue (the keeper holds publishes later than this). */
  maxResolveLagSecs: number;
  /** An oracle price older than this is stale for an open market. */
  maxOracleAgeSecs: number;
  /** Confidence wider than this fraction of the price is flagged (the validator itself rejects above 5%). */
  wideConfRatio: number;
  /** YES price below this, or above 1 minus this, is "extreme" ... */
  extremeOdds: number;
  /** ... when more than this many seconds are left. */
  extremeMinSecondsLeft: number;
  /** Inside this many seconds of expiry, odds that clearly disagree with the oracle are flagged ... */
  disagreeWindowSecs: number;
  /** ... if spot is at least this fraction away from the strike ... */
  disagreeMinMove: number;
  /** ... and the market still prices the losing side at or above this. */
  disagreeMinOdds: number;
  /** Buying with `impactProbeUsdc` mUSDC moving the price by more than this (bps, fee excluded) is thin liquidity. */
  maxBuyImpactBps: number;
  impactProbeUsdc: number;
}

export const DEFAULT_LIMITS: RiskLimits = {
  maxNameEndSkewSecs: MAX_NAME_END_SKEW_SECS,
  maxResolveLagSecs: 300,
  maxOracleAgeSecs: 120,
  wideConfRatio: 0.01,
  extremeOdds: 0.02,
  extremeMinSecondsLeft: 600,
  disagreeWindowSecs: 600,
  disagreeMinMove: 0.01,
  disagreeMinOdds: 0.75,
  maxBuyImpactBps: 500,
  impactProbeUsdc: 10,
};

const SEVERITY_RANK: Record<Severity, number> = { high: 0, warn: 1, info: 2 };

/** Oracle freshness on its own: "future" (clock skew or a bad account), "stale" or "fresh". */
export function oracleFreshness(publishTime: number, nowSecs: number, maxAgeSecs: number, maxFutureSkewSecs = 60): { status: "fresh" | "stale" | "future"; ageSecs: number } {
  const ageSecs = nowSecs - publishTime;
  if (ageSecs < -maxFutureSkewSecs) return { status: "future", ageSecs };
  return { status: ageSecs > maxAgeSecs ? "stale" : "fresh", ageSecs };
}

/**
 * All checks for one market at `nowSecs`. `oracle` is the latest validated price for the market's asset, or null when
 * it could not be read. Returned flags are sorted high → warn → info.
 */
export function assessMarket(m: MarketView, oracle: OracleView | null, nowSecs: number, limits: Partial<RiskLimits> = {}): RiskFlag[] {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const flags: RiskFlag[] = [];
  const add = (code: string, severity: Severity, message: string) => flags.push({ code, severity, message });

  const spec = decodeName(m.name);
  if (!spec) {
    add("name-unparsed", "high", `name ${JSON.stringify(m.name)} is not an AutoCall market name; its question, strike and settle time are unknown`);
    return flags;
  }
  const skew = m.endTs - spec.settleTs;
  if (Math.abs(skew) > L.maxNameEndSkewSecs) {
    add("name-endts-mismatch", "high", `the name says it settles at ${spec.settleTs} but on-chain endTs is ${m.endTs} (${skew > 0 ? "+" : ""}${skew}s, max ${L.maxNameEndSkewSecs}s): the question shown to players is not the one that resolves`);
  }

  if (m.resolved) return sortFlags(flags);

  const secondsLeft = m.endTs - nowSecs;
  if (secondsLeft <= 0) {
    const late = -secondsLeft;
    if (late > L.maxResolveLagSecs) add("resolution-overdue", "warn", `expired ${late}s ago and still unresolved (keeper holds publishes later than ${L.maxResolveLagSecs}s); player funds stay in the market and there is no refund path`);
    else add("resolution-pending", "info", `expired ${late}s ago; waiting for the first Pyth publish at or after expiry`);
  }

  if (!oracle) {
    add("oracle-unavailable", "warn", `no valid ${spec.asset} price could be read`);
  } else {
    const fr = oracleFreshness(oracle.publishTime, nowSecs, L.maxOracleAgeSecs);
    if (fr.status === "future") add("oracle-future", "high", `${spec.asset} publish time is ${-fr.ageSecs}s in the future`);
    else if (fr.status === "stale" && secondsLeft > 0) add("oracle-stale", "warn", `${spec.asset} price is ${fr.ageSecs}s old (max ${L.maxOracleAgeSecs}s); the market may not settle on time`);
    if (oracle.price > 0 && oracle.conf / oracle.price > L.wideConfRatio) {
      add("oracle-wide-confidence", "warn", `${spec.asset} confidence is ${((oracle.conf / oracle.price) * 100).toFixed(2)}% of the price (flag above ${(L.wideConfRatio * 100).toFixed(2)}%)`);
    }
  }

  if (secondsLeft > 0) {
    if (!(m.yesPrice >= 0 && m.yesPrice <= 1)) {
      add("odds-invalid", "high", `implied YES price ${m.yesPrice} is outside [0, 1]`);
    } else {
      if ((m.yesPrice < L.extremeOdds || m.yesPrice > 1 - L.extremeOdds) && secondsLeft > L.extremeMinSecondsLeft) {
        add("odds-extreme", "info", `YES is priced at ${(m.yesPrice * 100).toFixed(1)}% with ${secondsLeft}s left`);
      }
      if (oracle && secondsLeft <= L.disagreeWindowSecs) {
        const move = oracle.price / spec.strike - 1;
        const losingSideOdds = move > 0 ? 1 - m.yesPrice : m.yesPrice;
        if (Math.abs(move) >= L.disagreeMinMove && losingSideOdds >= L.disagreeMinOdds) {
          add("odds-disagree-oracle", "warn", `${secondsLeft}s left, spot ${oracle.price} is ${(move * 100).toFixed(2)}% ${move > 0 ? "above" : "below"} the strike ${spec.strike}, but the market prices ${move > 0 ? "NO" : "YES"} at ${(losingSideOdds * 100).toFixed(1)}%`);
        }
      }
    }
    if (m.buyImpactBps !== undefined && m.buyImpactBps > L.maxBuyImpactBps) {
      add("thin-liquidity", "warn", `buying YES with ${L.impactProbeUsdc} mUSDC moves the price by ${(m.buyImpactBps / 100).toFixed(2)}% (flag above ${(L.maxBuyImpactBps / 100).toFixed(2)}%)`);
    }
  }
  return sortFlags(flags);
}

export function sortFlags(flags: RiskFlag[]): RiskFlag[] {
  return [...flags].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/** Highest severity in a list, or "none". */
export function worstSeverity(flags: RiskFlag[]): Severity | "none" {
  return flags.length ? sortFlags(flags)[0].severity : "none";
}

/**
 * Price impact (bps, 2% fee excluded) of buying YES with `usdc` mUSDC, from the exact swap quote. Returns undefined
 * for a resolved or expired market (no swaps).
 */
export function buyImpactBps(m: MarketAccount, usdc: number, nowSecs: number): number | undefined {
  const s = marketState(m, nowSecs);
  if (s.resolved || s.expired || s.price <= 0) return undefined;
  const raw = Math.round(usdc * 1_000_000);
  const q = quoteSwap(m, "usdcToYes", raw, nowSecs);
  if (q.out <= 0) return Number.POSITIVE_INFINITY;
  const avgPrice = (raw - Math.floor(raw * 0.02)) / q.out; // mUSDC paid per YES token, fee excluded
  return Math.max(0, (avgPrice / s.price - 1) * 10_000);
}

/** A MarketView from a decoded on-chain account (name bytes already turned into text). */
export function viewFromAccount(name: string, m: MarketAccount, nowSecs: number, probeUsdc = DEFAULT_LIMITS.impactProbeUsdc): MarketView {
  const s = marketState(m, nowSecs);
  return { name, endTs: m.endTs.toNumber(), resolved: m.resolved, yesPrice: s.price, buyImpactBps: buyImpactBps(m, probeUsdc, nowSecs) };
}
