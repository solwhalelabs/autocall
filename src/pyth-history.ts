/**
 * Recover the Pyth price that settles a market from on-chain history, read-only.
 *
 * The Pyth push-feed account only holds the latest update, so a keeper that looks late (it was stalled, or restarted)
 * sees a publish long after expiry and has to hold the market. But every update was posted by a Solana transaction:
 * the Pyth push oracle's `update_price_feed` instruction carries the Wormhole-attested price message, and a successful
 * transaction means the receiver program accepted it for that feed account. This module finds the first such posted
 * update with publishTime >= endTs and decodes its price, so anyone can re-check a settlement from the transaction id.
 *
 * Only reads: getSlot, getBlockTime, getBlock (signatures only), getSignaturesForAddress, getTransaction.
 */
import { utils } from "@anchor-lang/core";

/** Pyth push oracle program (owner of the sponsored push-feed update instruction). */
export const PYTH_PUSH_ORACLE = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT";
/** Anchor discriminator of `update_price_feed` = sha256("global:update_price_feed")[0..8]. */
export const UPDATE_PRICE_FEED_DISC = "1c095d965699bc73";
/** PriceFeedMessage: type 0 | feed_id 32 | price i64 | conf u64 | expo i32 | publish_time i64 | prev_publish_time i64 | ema_price i64 | ema_conf u64 (big-endian). */
const PRICE_FEED_MESSAGE_LEN = 85;

export interface DecodedMessage { price: number; conf: number; expo: number; publishTime: number; prevPublishTime: number }
export interface HistoricalUpdate extends DecodedMessage { sig: string; slot: number; blockTime: number }

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/**
 * Decode `update_price_feed` instruction data: disc 8 | message: u32 LE length + bytes | proof ... | shard u16 | feed_id 32.
 * Returns null unless the discriminator, message type, length and feed id all match.
 */
export function decodeUpdatePriceFeedIx(data: Uint8Array, expectedFeedIdHex: string): DecodedMessage | null {
  const d = Buffer.from(data);
  if (d.length < 12 || hex(d.subarray(0, 8)) !== UPDATE_PRICE_FEED_DISC) return null;
  const len = d.readUInt32LE(8);
  if (len !== PRICE_FEED_MESSAGE_LEN || d.length < 12 + len) return null;
  const m = d.subarray(12, 12 + len);
  if (m[0] !== 0 || hex(m.subarray(1, 33)) !== expectedFeedIdHex) return null;
  // the instruction's trailing feed_id argument must name the same feed
  if (hex(d.subarray(d.length - 32)) !== expectedFeedIdHex) return null;
  const rawPrice = m.readBigInt64BE(33);
  const rawConf = m.readBigUInt64BE(41);
  const expo = m.readInt32BE(49);
  const publishTime = Number(m.readBigInt64BE(53));
  const prevPublishTime = Number(m.readBigInt64BE(61));
  if (rawPrice <= 0n || expo > 0 || expo < -18 || !Number.isSafeInteger(publishTime) || publishTime <= 0) return null;
  return { price: Number(rawPrice) * 10 ** expo, conf: Number(rawConf) * 10 ** expo, expo, publishTime, prevPublishTime };
}

/**
 * The price update a transaction posted to `feedAddress`, or null. The transaction must have succeeded, write the feed
 * account, and have a top-level Pyth push-oracle `update_price_feed` instruction naming that account and feed id.
 * `tx` is a getTransaction result with encoding "jsonParsed".
 */
export function updateFromTransaction(tx: any, sig: string, feedAddress: string, feedIdHex: string): HistoricalUpdate | null {
  if (!tx || !tx.meta || tx.meta.err !== null || typeof tx.blockTime !== "number") return null;
  const keys: { pubkey: string; writable: boolean }[] = tx.transaction?.message?.accountKeys ?? [];
  if (!keys.some((k) => k.pubkey === feedAddress && k.writable)) return null;
  for (const ix of tx.transaction.message.instructions ?? []) {
    if (ix.programId !== PYTH_PUSH_ORACLE || typeof ix.data !== "string" || !(ix.accounts ?? []).includes(feedAddress)) continue;
    let data: Uint8Array;
    try { data = utils.bytes.bs58.decode(ix.data); } catch { continue; }
    const msg = decodeUpdatePriceFeedIx(data, feedIdHex);
    if (msg) return { ...msg, sig, slot: tx.slot, blockTime: tx.blockTime };
  }
  return null;
}

export type Rpc = (method: string, params: unknown[]) => Promise<any>;

/** JSON-RPC over fetch with a per-request timeout and a few retries on 429 / network errors. */
export function jsonRpc(url: string, timeoutMs = 20_000, tries = 5): Rpc {
  return async (method, params) => {
    let last: Error = new Error("no attempt");
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        if (r.status === 429) throw new Error("429");
        const j: any = await r.json();
        if (j.error) {
          if (j.error.code === 429 || /too many/i.test(j.error.message ?? "")) throw new Error("429");
          const e = new Error(`${method}: ${j.error.message ?? JSON.stringify(j.error)}`); (e as any).rpc = true; throw e;
        }
        return j.result;
      } catch (e) {
        last = e as Error;
        if ((e as any).rpc) throw e; // a real RPC error (skipped slot, missing tx): retrying will not help
        await new Promise((res) => setTimeout(res, 500 * 2 ** i));
      }
    }
    throw last;
  };
}

/** A confirmed slot whose block time is close to (at or just after) `targetTs`, found by secant steps on getBlockTime. */
export async function slotNear(rpc: Rpc, targetTs: number, maxSteps = 12): Promise<number> {
  const s1 = await rpc("getSlot", [{ commitment: "confirmed" }]);
  const t1 = await blockTimeOf(rpc, s1);
  let est = s1 - Math.round((t1.time - targetTs) / 0.4);
  let ref = { slot: t1.slot, time: t1.time };
  for (let i = 0; i < maxSteps; i++) {
    const cur = await blockTimeOf(rpc, est);
    if (Math.abs(cur.time - targetTs) <= 15) return cur.slot;
    const rate = cur.slot !== ref.slot ? (cur.time - ref.time) / (cur.slot - ref.slot) : 0.4;
    ref = cur;
    est = cur.slot + Math.round((targetTs - cur.time) / (rate > 0.05 && rate < 5 ? rate : 0.4));
  }
  throw new Error(`could not find a slot near ${targetTs}`);
}

async function blockTimeOf(rpc: Rpc, slot: number): Promise<{ slot: number; time: number }> {
  for (let s = slot; s < slot + 30; s++) {
    try {
      const t = await rpc("getBlockTime", [s]);
      if (typeof t === "number") return { slot: s, time: t };
    } catch (e) {
      if (!(e as any).rpc) throw e; // skipped slot: try the next one
    }
  }
  throw new Error(`no block time found from slot ${slot}`);
}

export type FindResult =
  | { status: "found"; update: HistoricalUpdate; lagSecs: number; scannedTxs: number }
  | { status: "late"; firstAfter: HistoricalUpdate | null; scannedTxs: number }
  | { status: "unavailable"; reason: string };

export interface FindOpts { maxLagSecs: number; /** Extra seconds scanned after the first match, to catch a lower publish posted a little later. */ settleSecs?: number; maxTxs?: number }

/**
 * Find the first posted Pyth update for `feedAddress` with publishTime >= endTs.
 *  - "found": its publish is within maxLagSecs of expiry (the market can be settled on it).
 *  - "late": no posted update in [endTs, endTs + maxLagSecs] (Pyth itself was late; keep the market held).
 *  - "unavailable": history could not be read completely (keep the market held; try again later).
 * An update cannot be published after it was posted, so only transactions from endTs - 5 s on are read.
 */
export async function findSettlementUpdate(rpc: Rpc, feedAddress: string, feedIdHex: string, endTs: number, o: FindOpts): Promise<FindResult> {
  const settle = o.settleSecs ?? 20;
  const maxTxs = o.maxTxs ?? 400;
  const windowEnd = endTs + o.maxLagSecs + settle;
  try {
    // anchor: a signature from a block just after the window, so the backwards walk starts there instead of "now"
    const slot = await slotNear(rpc, windowEnd + 30);
    let anchor: string | undefined;
    for (let s = slot; s < slot + 30 && !anchor; s++) {
      try {
        const b = await rpc("getBlock", [s, { transactionDetails: "signatures", rewards: false, maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
        if (b?.signatures?.length && typeof b.blockTime === "number" && b.blockTime >= windowEnd) anchor = b.signatures[0];
      } catch (e) {
        if (!(e as any).rpc) throw e;
      }
    }
    if (!anchor) return { status: "unavailable", reason: "no anchor block after the window" };

    const sigs: { signature: string; blockTime: number; err: unknown }[] = [];
    let before = anchor;
    for (let page = 0; page < 20; page++) {
      const batch = await rpc("getSignaturesForAddress", [feedAddress, { before, limit: 1000, commitment: "confirmed" }]);
      if (!batch.length) break;
      sigs.push(...batch);
      before = batch[batch.length - 1].signature;
      if ((batch[batch.length - 1].blockTime ?? 0) < endTs - 5) break;
      if (page === 19) return { status: "unavailable", reason: "signature history too long to walk" };
    }
    // a feed with no posted history at all (localnet, a new feed): nothing to decide from, not evidence that Pyth was late
    if (!sigs.length) return { status: "unavailable", reason: "no signature history for the feed" };
    const inWindow = sigs.filter((s) => s.err === null && typeof s.blockTime === "number" && s.blockTime >= endTs - 5 && s.blockTime <= windowEnd).reverse();
    if ((sigs[sigs.length - 1].blockTime ?? 0) >= endTs - 5) return { status: "unavailable", reason: "signature history does not reach back to expiry" };

    let best: HistoricalUpdate | null = null;
    let scanned = 0;
    for (const s of inWindow) {
      if (best && s.blockTime > best.blockTime + settle) break;
      if (++scanned > maxTxs) return { status: "unavailable", reason: `more than ${maxTxs} transactions to read` };
      const tx = await rpc("getTransaction", [s.signature, { maxSupportedTransactionVersion: 1, encoding: "jsonParsed", commitment: "confirmed" }]);
      if (!tx) return { status: "unavailable", reason: `transaction ${s.signature} not returned` };
      const u = updateFromTransaction(tx, s.signature, feedAddress, feedIdHex);
      if (u && u.publishTime >= endTs && (!best || u.publishTime < best.publishTime)) best = u;
    }
    if (!best) return { status: "late", firstAfter: null, scannedTxs: scanned };
    const lagSecs = best.publishTime - endTs;
    if (lagSecs > o.maxLagSecs) return { status: "late", firstAfter: best, scannedTxs: scanned };
    return { status: "found", update: best, lagSecs, scannedTxs: scanned };
  } catch (e) {
    return { status: "unavailable", reason: (e as Error).message.split("\n")[0].slice(0, 200) };
  }
}
