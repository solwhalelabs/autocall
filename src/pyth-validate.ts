/**
 * Strict validation of a Pyth PriceUpdateV2 account (audit finding F-02). Pure and dependency-free so the SAME file is
 * used by the keeper (src/) and the web app (web/src/); `test/oracle-validate.test.ts` fails if the two copies drift apart.
 *
 * Checks, in order: account owner is the Pyth Solana Receiver program, 8-byte account discriminator, data long enough,
 * verification level is Full, feed id equals the expected feed for the asset, price > 0, confidence sane,
 * publish time not in the future (beyond a small clock skew) and, if `maxAgeSecs` is given, not stale.
 * It throws OracleValidationError with a precise reason; it never "repairs" or guesses.
 */

/** Pyth Solana Receiver program: the owner of every sponsored push-feed (PriceUpdateV2) account. */
export const PYTH_RECEIVER_PROGRAM = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
/** Pyth price feed ids (hex, 32 bytes) the app expects at its pinned push-feed addresses. */
export const PYTH_FEED_IDS: Record<string, string> = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  BTC: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};
/** Anchor discriminator of the PriceUpdateV2 account. */
const DISCRIMINATOR_HEX = "22f123639d7ef4cd";
/** Publish times up to this far ahead of the local clock are tolerated (clock skew between publisher and this machine). */
export const DEFAULT_MAX_FUTURE_SKEW_SECS = 60;

/**
 * Parse ORACLE_MAX_FUTURE_SKEW_SECS. Unset → the 60 s default. If the variable is set, it must be a finite number ≥ 0;
 * otherwise this throws (fail closed). A non-numeric value used to become NaN and silently disable the future-time check.
 */
export function parseOracleMaxFutureSkewSecs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_MAX_FUTURE_SKEW_SECS;
  const t = raw.trim();
  const n = Number(t);
  if (t === "" || !Number.isFinite(n) || n < 0) {
    throw new Error(`ORACLE_MAX_FUTURE_SKEW_SECS must be a finite number ≥ 0, got ${JSON.stringify(raw)}`);
  }
  return n;
}
/** Reject a price whose confidence interval is wider than this fraction of the price. */
export const MAX_CONF_RATIO = 0.05;
/** Full verification level byte (Partial is 0 followed by num_signatures). */
const VERIFICATION_FULL = 1;
const MIN_LEN = 8 + 32 + 1 + 32 + 8 + 8 + 4 + 8; // up to and including publish_time (Full layout)

export class OracleValidationError extends Error {
  constructor(public reason: string, msg: string) { super(`oracle account rejected (${reason}): ${msg}`); this.name = "OracleValidationError"; }
}

export interface ValidatedPrice { price: number; conf: number; publishTime: number; feedId: string }
export interface ValidateOpts {
  /** Reject if now - publishTime exceeds this (omit to skip the staleness check). */
  maxAgeSecs?: number;
  maxFutureSkewSecs?: number;
  /** Local clock, unix seconds (injectable for tests). */
  nowSecs?: number;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function validatePriceUpdateV2(asset: string, owner: string, data: Uint8Array, o: ValidateOpts = {}): ValidatedPrice {
  const expected = PYTH_FEED_IDS[asset];
  if (!expected) throw new OracleValidationError("unknown-asset", `no expected feed id for ${asset}`);
  if (owner !== PYTH_RECEIVER_PROGRAM) throw new OracleValidationError("owner", `owned by ${owner}, expected the Pyth receiver ${PYTH_RECEIVER_PROGRAM}`);
  if (data.length < MIN_LEN) throw new OracleValidationError("length", `${data.length} bytes, need at least ${MIN_LEN}`);
  if (hex(data.subarray(0, 8)) !== DISCRIMINATOR_HEX) throw new OracleValidationError("discriminator", "not a PriceUpdateV2 account");
  const level = data[40];
  if (level !== VERIFICATION_FULL) throw new OracleValidationError("verification", level === 0 ? "Partial verification (not all guardian signatures checked)" : `unknown verification level ${level}`);
  const feedId = hex(data.subarray(41, 73));
  if (feedId !== expected) throw new OracleValidationError("feed-id", `feed id ${feedId} is not the expected ${asset}/USD feed ${expected}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const rawPrice = dv.getBigInt64(73, true);
  const rawConf = dv.getBigUint64(81, true);
  const expo = dv.getInt32(89, true);
  const publishTime = Number(dv.getBigInt64(93, true));
  if (rawPrice <= 0n) throw new OracleValidationError("price", `non-positive price ${rawPrice}`);
  if (expo > 0 || expo < -18) throw new OracleValidationError("exponent", `implausible exponent ${expo}`);
  const price = Number(rawPrice) * 10 ** expo;
  const conf = Number(rawConf) * 10 ** expo;
  if (!Number.isFinite(price) || price <= 0) throw new OracleValidationError("price", `unusable price ${price}`);
  if (!Number.isFinite(conf) || conf / price > MAX_CONF_RATIO) throw new OracleValidationError("confidence", `confidence ${conf} is more than ${MAX_CONF_RATIO * 100}% of price ${price}`);
  const now = o.nowSecs ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(publishTime) || publishTime <= 0) throw new OracleValidationError("publish-time", `invalid publish time ${publishTime}`);
  const skew = o.maxFutureSkewSecs ?? DEFAULT_MAX_FUTURE_SKEW_SECS;
  if (!Number.isFinite(skew) || skew < 0) throw new OracleValidationError("skew", `invalid maxFutureSkewSecs ${skew}`);
  if (publishTime > now + skew) throw new OracleValidationError("future", `publish time ${publishTime} is ${publishTime - now}s in the future (max skew ${skew}s)`);
  if (o.maxAgeSecs !== undefined && now - publishTime > o.maxAgeSecs) throw new OracleValidationError("stale", `publish time is ${now - publishTime}s old (max ${o.maxAgeSecs}s)`);
  return { price, conf, publishTime, feedId };
}
