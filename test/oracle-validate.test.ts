// F-02: oracle account validation (offline).   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { PublicKey } from "@solana/web3.js";
import { PythPushSource } from "../src/oracle";
import { validatePriceUpdateV2, OracleValidationError, PYTH_RECEIVER_PROGRAM, PYTH_FEED_IDS, MAX_CONF_RATIO, parseOracleMaxFutureSkewSecs, DEFAULT_MAX_FUTURE_SKEW_SECS } from "../src/pyth-validate";
import { PYTH_FEEDS } from "../src/config";
import { FEEDS, patchPriceUpdate, snapshotData } from "./helpers";

const NOW = 1_800_000_000;
const good = (over: Partial<Parameters<typeof patchPriceUpdate>[0]> = {}) =>
  patchPriceUpdate({ price: 7012345678n, conf: 1_000_000n, expo: -8, publishTime: NOW - 5, feedId: FEEDS.SOL.feedId, ...over });
const reason = (fn: () => unknown) => { try { fn(); } catch (e) { assert.ok(e instanceof OracleValidationError, String(e)); return e.reason; } assert.fail("expected rejection"); };

test("expected constants match the pinned feeds and the real devnet snapshot", () => {
  assert.equal(PYTH_RECEIVER_PROGRAM, "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
  for (const a of ["SOL", "BTC", "ETH"] as const) assert.equal(PYTH_FEED_IDS[a], FEEDS[a].feedId);
  assert.equal(snapshotData().subarray(41, 73).toString("hex"), PYTH_FEED_IDS.SOL);
  const snap = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "pyth-sol-usd-devnet.json"), "utf8"));
  assert.equal(snap.account.owner, PYTH_RECEIVER_PROGRAM);
  assert.equal(PYTH_FEEDS.SOL.toBase58(), FEEDS.SOL.address);
});

test("accepts the real devnet snapshot (as of its own publish time) and a patched good account", () => {
  const snap = snapshotData();
  const v = validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, snap, { nowSecs: 1795865800, maxAgeSecs: 120 });
  assert.ok(Math.abs(v.price - 70.77377305) < 1e-9);
  assert.equal(v.publishTime, 1795865799);
  const g = validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good(), { nowSecs: NOW, maxAgeSecs: 120 });
  assert.ok(Math.abs(g.price - 70.12345678) < 1e-9);
  assert.equal(g.feedId, PYTH_FEED_IDS.SOL);
});

test("rejects the wrong account owner", () => {
  assert.equal(reason(() => validatePriceUpdateV2("SOL", "11111111111111111111111111111111", good(), { nowSecs: NOW })), "owner");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PublicKey.default.toBase58(), good(), { nowSecs: NOW })), "owner");
});

test("rejects wrong discriminator, truncated data, unknown asset", () => {
  const d = good(); d[0] ^= 0xff;
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, d, { nowSecs: NOW })), "discriminator");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good().subarray(0, 90), { nowSecs: NOW })), "length");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, new Uint8Array(0), { nowSecs: NOW })), "length");
  assert.equal(reason(() => validatePriceUpdateV2("DOGE", PYTH_RECEIVER_PROGRAM, good(), { nowSecs: NOW })), "unknown-asset");
});

test("requires Full verification (Partial and unknown levels rejected)", () => {
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ partial: true }), { nowSecs: NOW })), "verification");
  const d = good(); d[40] = 7;
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, d, { nowSecs: NOW })), "verification");
});

test("feed id must match the asset (BTC data is not accepted as SOL, and vice versa)", () => {
  const btc = good({ feedId: FEEDS.BTC.feedId });
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, btc, { nowSecs: NOW })), "feed-id");
  assert.equal(reason(() => validatePriceUpdateV2("ETH", PYTH_RECEIVER_PROGRAM, good(), { nowSecs: NOW })), "feed-id");
  assert.equal(validatePriceUpdateV2("BTC", PYTH_RECEIVER_PROGRAM, btc, { nowSecs: NOW }).feedId, FEEDS.BTC.feedId);
});

test("rejects zero / negative price, bad exponent and wide confidence", () => {
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ price: 0n }), { nowSecs: NOW })), "price");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ price: -7012345678n }), { nowSecs: NOW })), "price");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ expo: 3 }), { nowSecs: NOW })), "exponent");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ expo: -40 }), { nowSecs: NOW })), "exponent");
  // conf just over / just under the cap (price 70.12345678 -> cap ~3.506)
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ conf: 400_000_000n }), { nowSecs: NOW })), "confidence");
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ conf: BigInt(Math.floor(7012345678 * MAX_CONF_RATIO * 0.99)) }), { nowSecs: NOW });
});

test("rejects future-dated publish times (beyond the skew) and accepts within the skew", () => {
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 7200 }), { nowSecs: NOW })), "future");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 61 }), { nowSecs: NOW })), "future");
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 60 }), { nowSecs: NOW });
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 5 }), { nowSecs: NOW, maxFutureSkewSecs: 5 });
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 6 }), { nowSecs: NOW, maxFutureSkewSecs: 5 })), "future");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: 0 }), { nowSecs: NOW })), "publish-time");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: -50 }), { nowSecs: NOW })), "publish-time");
});

test("rejects stale prices when a max age is given, and only then", () => {
  const old = good({ publishTime: NOW - 121 });
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, old, { nowSecs: NOW, maxAgeSecs: 120 })), "stale");
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW - 120 }), { nowSecs: NOW, maxAgeSecs: 120 });
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, old, { nowSecs: NOW }); // no limit requested: settlement logic decides
});

const fakeConn = (owner: string, data: Buffer | null) => ({ getAccountInfo: async () => (data ? { owner: new PublicKey(owner), data, lamports: 1, executable: false } : null) }) as any;

test("PythPushSource.latest returns validated prices and throws on bad accounts", async () => {
  const now = Math.floor(Date.now() / 1000);
  const ok = await new PythPushSource(fakeConn(PYTH_RECEIVER_PROGRAM, good({ publishTime: now - 3 }))).latest("SOL");
  assert.equal(ok.source, "pyth");
  assert.ok(Math.abs(ok.price - 70.12345678) < 1e-9);
  assert.equal(ok.publishTime, now - 3);
  await assert.rejects(new PythPushSource(fakeConn("11111111111111111111111111111111", good({ publishTime: now }))).latest("SOL"), /\(owner\)/);
  await assert.rejects(new PythPushSource(fakeConn(PYTH_RECEIVER_PROGRAM, good({ publishTime: now + 7200 }))).latest("SOL"), /\(future\)/);
  await assert.rejects(new PythPushSource(fakeConn(PYTH_RECEIVER_PROGRAM, good({ publishTime: now, feedId: FEEDS.ETH.feedId }))).latest("SOL"), /\(feed-id\)/);
  await assert.rejects(new PythPushSource(fakeConn(PYTH_RECEIVER_PROGRAM, null)).latest("SOL"), /not found/);
});

test("the web copy of the validator is byte-identical to the keeper copy", () => {
  const a = fs.readFileSync(path.join(__dirname, "../src/pyth-validate.ts"), "utf8");
  const b = fs.readFileSync(path.join(__dirname, "../web/src/pyth-validate.ts"), "utf8");
  assert.equal(a, b, "src/pyth-validate.ts and web/src/pyth-validate.ts must stay identical");
});

test("web/src/oracle.ts uses the shared validator and a staleness limit", () => {
  const w = fs.readFileSync(path.join(__dirname, "../web/src/oracle.ts"), "utf8");
  assert.match(w, /validatePriceUpdateV2\(asset, acc\.owner\.toBase58\(\), acc\.data, \{ maxAgeSecs: MAX_AGE_SECS \}\)/);
  assert.match(w, /MAX_AGE_SECS = 120/);
});

test("parseOracleMaxFutureSkewSecs: unset uses the default; a set value must be a finite number ≥ 0 (fail closed)", () => {
  assert.equal(parseOracleMaxFutureSkewSecs(undefined), DEFAULT_MAX_FUTURE_SKEW_SECS);
  assert.equal(parseOracleMaxFutureSkewSecs("60"), 60);
  assert.equal(parseOracleMaxFutureSkewSecs("0"), 0);
  assert.equal(parseOracleMaxFutureSkewSecs(" 15.5 "), 15.5);
  for (const bad of ["", "   ", "abc", "NaN", "Infinity", "+Infinity", "-Infinity", "-1", "-0.1", "1e309"]) {
    assert.throws(() => parseOracleMaxFutureSkewSecs(bad), /must be a finite number/, bad);
  }
});

test("validatePriceUpdateV2 rejects a non-finite or negative maxFutureSkewSecs instead of skipping the future check", () => {
  const d = good();
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, d, { nowSecs: NOW, maxFutureSkewSecs: Number("nope") })), "skew");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, d, { nowSecs: NOW, maxFutureSkewSecs: Infinity })), "skew");
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, d, { nowSecs: NOW, maxFutureSkewSecs: -1 })), "skew");
  // 0 is valid: any publish time strictly in the future is rejected
  assert.equal(reason(() => validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW + 1 }), { nowSecs: NOW, maxFutureSkewSecs: 0 })), "future");
  validatePriceUpdateV2("SOL", PYTH_RECEIVER_PROGRAM, good({ publishTime: NOW }), { nowSecs: NOW, maxFutureSkewSecs: 0 });
});

test("PythPushSource.latest refuses to start a read when ORACLE_MAX_FUTURE_SKEW_SECS is unusable", async () => {
  const prev = process.env.ORACLE_MAX_FUTURE_SKEW_SECS;
  process.env.ORACLE_MAX_FUTURE_SKEW_SECS = "nope";
  try {
    const now = Math.floor(Date.now() / 1000);
    await assert.rejects(
      new PythPushSource(fakeConn(PYTH_RECEIVER_PROGRAM, good({ publishTime: now }))).latest("SOL"),
      /ORACLE_MAX_FUTURE_SKEW_SECS must be a finite number/,
    );
  } finally {
    if (prev === undefined) delete process.env.ORACLE_MAX_FUTURE_SKEW_SECS;
    else process.env.ORACLE_MAX_FUTURE_SKEW_SECS = prev;
  }
});
