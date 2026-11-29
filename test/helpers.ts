// Shared helpers for the AutoCall test suite. Nothing here touches devnet or any real wallet.
import fs from "fs";
import path from "path";

export const FEEDS = {
  SOL: { address: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d" },
  BTC: { address: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo", feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43" },
  ETH: { address: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC", feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace" },
} as const;

/** Real PriceUpdateV2 account snapshot of the devnet SOL/USD push feed (on-chain data, `solana account --output json`). */
export const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "pyth-sol-usd-devnet.json"), "utf8"));
export const snapshotData = (): Buffer => Buffer.from(SNAPSHOT.account.data[0], "base64");

export interface PricePatch { price: bigint; conf: bigint; expo: number; publishTime: number; feedId?: string; partial?: boolean }

/**
 * Builds PriceUpdateV2 bytes from the real snapshot with chosen price / publish time.
 * Layout: 8 disc | 32 write_authority | verification_level (0x00 num_sigs = Partial, 0x01 = Full) | feed_id 32 |
 *         price i64 | conf u64 | exponent i32 | publish_time i64 | prev_publish_time i64 | ema_price i64 | ema_conf u64 | posted_slot u64
 */
export function patchPriceUpdate(p: PricePatch): Buffer {
  const src = snapshotData();
  if (src[40] !== 1) throw new Error("snapshot expected to be Full verification");
  const head = src.subarray(0, 40);
  const vl = p.partial ? Buffer.from([0, 5]) : Buffer.from([1]);
  const rest = Buffer.from(src.subarray(41)); // feed_id onwards, Full layout
  if (p.feedId) Buffer.from(p.feedId, "hex").copy(rest, 0);
  rest.writeBigInt64LE(p.price, 32);
  rest.writeBigUInt64LE(p.conf, 40);
  rest.writeInt32LE(p.expo, 48);
  rest.writeBigInt64LE(BigInt(p.publishTime), 52);
  rest.writeBigInt64LE(BigInt(p.publishTime - 1), 60);
  const out = Buffer.concat([head, vl, rest]);
  // keep the account size constant (Partial is 1 byte longer, drop trailing padding byte)
  return out.subarray(0, src.length);
}

/** Writes a solana-test-validator `--account` JSON file for a patched feed account. */
export function writeAccountFile(file: string, address: string, data: Buffer) {
  const a = SNAPSHOT.account;
  fs.writeFileSync(file, JSON.stringify({ pubkey: address, account: { lamports: a.lamports, data: [data.toString("base64"), "base64"], owner: a.owner, executable: false, rentEpoch: 0, space: data.length } }));
}
