import { Connection, PublicKey } from "@solana/web3.js";
import { PYTH_FEEDS } from "./config";
import { withRetry } from "./retry";
import { timedFetch } from "./deadline";
import { validatePriceUpdateV2, parseOracleMaxFutureSkewSecs } from "./pyth-validate";

export interface PricePoint {
  asset: string;
  price: number;
  conf: number;
  publishTime: number; // unix seconds
  source: "pyth" | "mock";
}

export interface PriceSource {
  latest(asset: string): Promise<PricePoint>;
}

/**
 * Reads a Pyth PriceUpdateV2 account (Pyth Solana Receiver, sponsored push feed).
 * Layout: 8 discriminator | 32 write_authority | verification_level (1 byte Full, or 2 bytes Partial)
 *         | feed_id 32 | price i64 | conf u64 | exponent i32 | publish_time i64 | prev_publish_time i64 | ...
 * Free: no API key (Hermes HTTP now returns 401 without one, so we avoid it).
 */
export function decodePriceUpdateV2(data: Buffer) {
  let o = 8 + 32;
  const vl = data[o];
  o += vl === 0 ? 2 : 1; // Partial{num_signatures:u8} vs Full
  o += 32; // feed id
  const price = data.readBigInt64LE(o);
  const conf = data.readBigUInt64LE(o + 8);
  const expo = data.readInt32LE(o + 16);
  const publishTime = Number(data.readBigInt64LE(o + 20));
  const scale = 10 ** expo;
  return { price: Number(price) * scale, conf: Number(conf) * scale, publishTime };
}

export class PythPushSource implements PriceSource {
  constructor(private conn: Connection) {}
  async latest(asset: string): Promise<PricePoint> {
    const feed = PYTH_FEEDS[asset];
    if (!feed) throw new Error(`no Pyth feed configured for ${asset}`);
    const acc = await withRetry(() => this.conn.getAccountInfo(feed, "confirmed"), { tries: 3, baseMs: 800, label: `pyth ${asset}` });
    if (!acc) throw new Error(`Pyth feed account ${feed.toBase58()} not found`);
    // F-02: owner, feed id, Full verification, price > 0, sane confidence, no future publish time. Staleness is handled by the
    // callers (keeper: MAX_CREATE_STALENESS_SECS at creation; a publish before expiry simply means "wait").
    const v = validatePriceUpdateV2(asset, acc.owner.toBase58(), acc.data, { maxFutureSkewSecs: parseOracleMaxFutureSkewSecs(process.env.ORACLE_MAX_FUTURE_SKEW_SECS) });
    return { asset, price: v.price, conf: v.conf, publishTime: v.publishTime, source: "pyth" };
  }
}

/** Deterministic random walk for offline demos and tests. */
export class MockSource implements PriceSource {
  private last: Record<string, number> = { SOL: 70, BTC: 90000, ETH: 3000 };
  async latest(asset: string): Promise<PricePoint> {
    const p = (this.last[asset] ?? 100) * (1 + (Math.random() - 0.5) * 0.004);
    this.last[asset] = p;
    return { asset, price: p, conf: p * 0.0005, publishTime: Math.floor(Date.now() / 1000), source: "mock" };
  }
}

export function makeSource(kind: "pyth" | "mock", oracleRpc: string, rpcTimeoutMs = 30_000): PriceSource {
  return kind === "mock" ? new MockSource() : new PythPushSource(new Connection(oracleRpc, { commitment: "confirmed", fetch: timedFetch(rpcTimeoutMs) as any }));
}

export const feedAddress = (asset: string): PublicKey | undefined => PYTH_FEEDS[asset];
