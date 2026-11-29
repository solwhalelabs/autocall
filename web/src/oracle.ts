import { Connection } from "@solana/web3.js";
import { ORACLE_RPC, PYTH_FEEDS } from "./config";
import { validatePriceUpdateV2 } from "./pyth-validate";

const conn = new Connection(ORACLE_RPC, "confirmed");
/** Same staleness limit as the keeper uses before opening a market (src/keeper.ts MAX_CREATE_STALENESS_SECS). */
const MAX_AGE_SECS = 120;

/**
 * Read a Pyth PriceUpdateV2 account and validate it (owner, feed id, Full verification, price > 0, confidence,
 * no future / stale publish time; see pyth-validate.ts, shared with the keeper). Returns null when the account is
 * missing or fails validation, so the UI shows no spot price rather than a wrong one.
 */
export async function pythPrice(asset: string): Promise<{ price: number; publishTime: number } | null> {
  const feed = PYTH_FEEDS[asset];
  if (!feed) return null;
  const acc = await conn.getAccountInfo(feed);
  if (!acc) return null;
  try {
    const v = validatePriceUpdateV2(asset, acc.owner.toBase58(), acc.data, { maxAgeSecs: MAX_AGE_SECS });
    return { price: v.price, publishTime: v.publishTime };
  } catch (e) {
    console.warn(`Pyth ${asset}: ${(e as Error).message}`);
    return null;
  }
}
