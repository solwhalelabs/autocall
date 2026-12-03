/**
 * Pure decision helpers for the keeper (no I/O), so the settlement and reclaim rules can be unit tested.
 *
 * What the keeper can and cannot guarantee (see README "Oracle notes"):
 *  - The Pyth push-feed account only ever holds the LATEST posted update, and the pm-AMM's resolveMarket instruction does
 *    not reference it. So "the first Pyth update at or after expiry" cannot be proven from chain state afterwards.
 *  - What the keeper does: from endTs it polls the feed every FAST_POLL_SECS and settles on the first posted update whose
 *    publishTime >= endTs that it observes. It never settles on a price published more than MAX_RESOLVE_LAG_SECS after
 *    expiry (it holds the market instead, unless ALLOW_LATE_RESOLVE=1 is set by an operator).
 */

import { parseFlagEnv, parseNumberEnv } from "./env";

/** Hold a market (do not resolve) when the observed publish is later than this after expiry. */
export const MAX_RESOLVE_LAG_SECS = parseNumberEnv("MAX_RESOLVE_LAG_SECS", process.env.MAX_RESOLVE_LAG_SECS, 300, { min: 1, max: 86_400, integer: true });
/** Operator override: settle on a late price anyway (flagged lateFlag in the log). Off by default. */
export const ALLOW_LATE_RESOLVE = parseFlagEnv("ALLOW_LATE_RESOLVE", process.env.ALLOW_LATE_RESOLVE);
/** An observation made within this many seconds of the update's publishTime counts as "prompt" (the keeper was watching). */
export const PROMPT_OBSERVE_SECS = 20;

/**
 * The question players see ("... at HH:MM UTC") comes from the settle time in the market name, but the program and the
 * keeper settle at the on-chain endTs. If the two disagree by more than this, the keeper holds the market instead of
 * resolving it (measured skew on devnet: 0-3 s, from creation latency). Same limit as src/risk.ts.
 */
export const MAX_NAME_END_SKEW_SECS = 60;

/** Seconds between the on-chain endTs and the settle time in the name, or null when they agree within `maxSkew`. */
export function nameEndSkew(nameSettleTs: number, endTs: number, maxSkew = MAX_NAME_END_SKEW_SECS): number | null {
  const skew = endTs - nameSettleTs;
  return Number.isFinite(skew) && Math.abs(skew) <= maxSkew ? null : skew;
}

export interface PxLike { price: number; publishTime: number }

export type SettleDecision =
  | { action: "wait" }
  | { action: "hold"; lagSecs: number }
  | { action: "resolve"; side: "yes" | "no"; lagSecs: number; observeDelaySecs: number; promptObservation: boolean; lateFlag: boolean };

export function decideSettlement(
  px: PxLike, strike: number, endTs: number, nowSecs: number,
  maxLag = MAX_RESOLVE_LAG_SECS, allowLate = ALLOW_LATE_RESOLVE,
): SettleDecision {
  if (px.publishTime < endTs) return { action: "wait" };
  const lagSecs = px.publishTime - endTs;
  const lateFlag = lagSecs > maxLag;
  if (lateFlag && !allowLate) return { action: "hold", lagSecs };
  // "above $X": a tie settles Lower
  const side = px.price > strike ? "yes" : "no";
  const observeDelaySecs = Math.max(0, nowSecs - px.publishTime);
  return { action: "resolve", side, lagSecs, observeDelaySecs, promptObservation: observeDelaySecs <= PROMPT_OBSERVE_SECS, lateFlag };
}

/** Errors that retrying will not fix (the program rejected the instruction). */
const PROGRAM_REJECTION = /custom program error|AnchorError|Error Code:|Error Message:|already resolved|Insufficient|SlippageExceeded|InvalidArgument/i;
export const isProgramRejection = (message: string) => PROGRAM_REJECTION.test(message);

export interface StepResult { ok: boolean; error?: string }

/**
 * A reclaim step counts as finished when it succeeded or the program deliberately rejected it (nothing to claim, already
 * claimed). A transient failure (RPC, timeout, blockhash, rate limit) is NOT finished: the market must stay on the retry list.
 */
export function reclaimFinished(lp: StepResult, claim: StepResult): { done: boolean; lpStatus: string; claimStatus: string } {
  const st = (r: StepResult) => (r.ok ? "ok" : isProgramRejection(r.error ?? "") ? `rejected: ${(r.error ?? "").split("\n")[0].slice(0, 120)}` : `transient: ${(r.error ?? "").split("\n")[0].slice(0, 120)}`);
  const fin = (r: StepResult) => r.ok || isProgramRejection(r.error ?? "");
  return { done: fin(lp) && fin(claim), lpStatus: st(lp), claimStatus: st(claim) };
}

/** Recovery attempts for a held market whose Pyth history could not be read, before the keeper stops trying until restart. */
export const MAX_RECOVERY_ATTEMPTS = 5;

/** What the Pyth history said about a held market (src/pyth-history.ts findSettlementUpdate, reduced to what matters here). */
export type HistoryLookup =
  | { status: "found"; price: number; conf: number; publishTime: number }
  | { status: "late" }
  | { status: "unavailable"; reason: string };

export type RecoveryDecision =
  | { action: "resolve"; side: "yes" | "no"; lagSecs: number }
  | { action: "final-hold"; reason: "pyth-late" | "bad-update" }
  | { action: "retry"; attempt: number }
  | { action: "give-up"; attempts: number };

/**
 * Recovery for a market held because the keeper first observed the feed too late (reason "late-publish").
 * The posted update history decides, with the same rule as live settlement: the first update published at or after
 * expiry, within maxLag, settles it ("above $X": a tie settles Lower). If Pyth itself posted nothing in that window the
 * hold is final. If the history could not be read, try again on a later pass, up to maxAttempts.
 * `attempt` counts this lookup (1 = first).
 */
export function recoveryDecision(
  r: HistoryLookup, strike: number, endTs: number, attempt: number,
  maxLag = MAX_RESOLVE_LAG_SECS, maxAttempts = MAX_RECOVERY_ATTEMPTS, maxConfRatio = 0.05,
): RecoveryDecision {
  if (r.status === "late") return { action: "final-hold", reason: "pyth-late" };
  if (r.status === "unavailable") return attempt >= maxAttempts ? { action: "give-up", attempts: attempt } : { action: "retry", attempt };
  const lagSecs = r.publishTime - endTs;
  if (lagSecs < 0 || lagSecs > maxLag) return { action: "final-hold", reason: "pyth-late" };
  if (!(r.price > 0) || !Number.isFinite(r.conf) || r.conf / r.price > maxConfRatio) return { action: "final-hold", reason: "bad-update" };
  return { action: "resolve", side: r.price > strike ? "yes" : "no", lagSecs };
}
