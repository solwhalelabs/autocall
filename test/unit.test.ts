// Fast, offline unit tests (no validator, no network):   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodePriceUpdateV2 } from "../src/oracle";
import { decodeName, encodeName, humanQuestion, nameFromBytes } from "../src/markets";
import { quoteSwap, minOutput, marketState } from "../src/pm-amm-helpers";
import { patchPriceUpdate, snapshotData, FEEDS } from "./helpers";
import { BN } from "@anchor-lang/core";
import { decideSettlement, reclaimFinished, isProgramRejection, nameEndSkew, MAX_NAME_END_SKEW_SECS, recoveryDecision, MAX_RECOVERY_ATTEMPTS } from "../src/settle";

test("decodes the real devnet SOL/USD PriceUpdateV2 snapshot", () => {
  const d = decodePriceUpdateV2(snapshotData());
  // values read independently from the snapshot bytes: price 7077377305e-8, conf 1889797e-8, publish 1795865799
  assert.ok(Math.abs(d.price - 70.77377305) < 1e-9);
  assert.ok(Math.abs(d.conf - 0.01889797) < 1e-9);
  assert.equal(d.publishTime, 1795865799);
});

test("decodes Full and Partial verification layouts", () => {
  for (const partial of [false, true]) {
    const d = decodePriceUpdateV2(patchPriceUpdate({ price: 7012345678n, conf: 1_000_000n, expo: -8, publishTime: 1_800_000_000, feedId: FEEDS.SOL.feedId, partial }));
    assert.ok(Math.abs(d.price - 70.12345678) < 1e-9, `partial=${partial}`);
    assert.ok(Math.abs(d.conf - 0.01) < 1e-12);
    assert.equal(d.publishTime, 1_800_000_000);
  }
});

test("market name round-trips and fits the 64-byte on-chain limit", () => {
  for (const s of [{ asset: "SOL", strike: 70.87, settleTs: 1795859551 }, { asset: "BTC", strike: 91230, settleTs: 1795859551 }, { asset: "ETH", strike: 3001, settleTs: 1795859551 }, { asset: "SOL", strike: 7.1234, settleTs: 1795859551 }]) {
    const n = encodeName(s);
    assert.ok(Buffer.byteLength(n) <= 64, n);
    assert.deepEqual(decodeName(n), s);
    const padded = Array.from(Buffer.concat([Buffer.from(n), Buffer.alloc(64 - n.length)]));
    assert.equal(nameFromBytes(padded), n);
  }
  assert.equal(decodeName("Will X ship?"), null);
  assert.equal(humanQuestion({ asset: "SOL", strike: 70.87, settleTs: 1795859551 }), "Will SOL be above $70.87 at 09:52 UTC?");
});

/** A synthetic 50/50 market account shaped like the program's (only fields the helpers read). */
function fakeMarket(now: number, secsLeft: number) {
  return {
    startTs: new BN(now - 10), endTs: new BN(now + secsLeft), lastAccrualTs: new BN(now), lZero: new BN(1).shln(48).muln(1_000_000),
    reserveYes: new BN(20_000_000), reserveNo: new BN(20_000_000), resolved: false, winningSide: 0, initialPriceBps: 5000,
  } as any;
}

test("quoteSwap refuses resolved / expired markets and minOutput applies slippage", () => {
  const now = 1_800_000_000;
  const m = fakeMarket(now, 600);
  assert.throws(() => quoteSwap({ ...m, resolved: true }, "usdcToYes", 5_000_000, now), /resolved or expired/);
  assert.throws(() => quoteSwap(m, "usdcToYes", 5_000_000, now + 601), /resolved or expired/);
  assert.equal(minOutput({ out: 10_000, fee: 0, avgPrice: 0 }), 9_900);
  assert.equal(minOutput({ out: 10_000, fee: 0, avgPrice: 0 }, 0), 10_000);
  assert.ok(marketState(m, now).expired === false);
});

// ---- F1: settlement timing -------------------------------------------------------------------------------------------
test("settlement waits for a publish at or after expiry", () => {
  assert.deepEqual(decideSettlement({ price: 71, publishTime: 999 }, 70, 1000, 1005, 300, false), { action: "wait" });
  assert.equal(decideSettlement({ price: 71, publishTime: 1000 }, 70, 1000, 1001, 300, false).action, "resolve");
});

test("settlement resolves Higher/Lower, a tie settles Lower", () => {
  const d = (price: number) => decideSettlement({ price, publishTime: 1010 }, 70, 1000, 1012, 300, false) as any;
  assert.equal(d(70.01).side, "yes");
  assert.equal(d(69.99).side, "no");
  assert.equal(d(70).side, "no");
});

test("settlement flags whether the keeper observed the update promptly", () => {
  const prompt = decideSettlement({ price: 71, publishTime: 1010 }, 70, 1000, 1015, 300, false) as any;
  assert.equal(prompt.lagSecs, 10); assert.equal(prompt.observeDelaySecs, 5); assert.equal(prompt.promptObservation, true); assert.equal(prompt.lateFlag, false);
  const slow = decideSettlement({ price: 71, publishTime: 1010 }, 70, 1000, 1200, 300, false) as any;
  assert.equal(slow.action, "resolve"); assert.equal(slow.promptObservation, false);
});

test("settlement HOLDS when the publish is more than 300 s after expiry (F1), unless an operator allows it", () => {
  assert.equal(decideSettlement({ price: 71, publishTime: 1300 }, 70, 1000, 1301, 300, false).action, "resolve", "exactly 300 s is still allowed");
  assert.deepEqual(decideSettlement({ price: 71, publishTime: 1301 }, 70, 1000, 1302, 300, false), { action: "hold", lagSecs: 301 });
  assert.deepEqual(decideSettlement({ price: 71, publishTime: 1000 + 6886 }, 70, 1000, 1000 + 6890, 300, false), { action: "hold", lagSecs: 6886 });
  const forced = decideSettlement({ price: 71, publishTime: 1000 + 6886 }, 70, 1000, 1000 + 6890, 300, true) as any;
  assert.equal(forced.action, "resolve"); assert.equal(forced.lateFlag, true);
});

// ---- F2: seed reclaim bookkeeping ------------------------------------------------------------------------------------
test("a failed (transient) seed reclaim is NOT marked done (F2)", () => {
  const ok = { ok: true };
  assert.equal(reclaimFinished(ok, ok).done, true);
  for (const msg of ["fetch failed", "Blockhash not found", "429 Too Many Requests", "Transaction was not confirmed in 30.00 seconds", "Simulation failed. Message: Blockhash not found"]) {
    assert.equal(reclaimFinished(ok, { ok: false, error: msg }).done, false, msg);
    assert.equal(reclaimFinished({ ok: false, error: msg }, ok).done, false, msg);
  }
});

test("a deliberate program rejection (nothing to claim) counts as finished", () => {
  const nothing = { ok: false, error: "Simulation failed. Message: Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1771" };
  assert.equal(isProgramRejection(nothing.error), true);
  const r = reclaimFinished(nothing, { ok: true });
  assert.equal(r.done, true); assert.match(r.lpStatus, /^rejected/);
  assert.equal(reclaimFinished(nothing, { ok: false, error: "fetch failed" }).done, false, "one transient failure keeps it on the list");
});

// ---- name / endTs agreement before resolving ------------------------------------------------------------------------
test("the keeper only resolves when the name's settle time matches the on-chain endTs", () => {
  assert.equal(MAX_NAME_END_SKEW_SECS, 60);
  for (const d of [0, 1, 3, 60, -60]) assert.equal(nameEndSkew(1_800_000_000, 1_800_000_000 + d), null, String(d));
  assert.equal(nameEndSkew(1_800_000_000, 1_800_000_061), 61);
  assert.equal(nameEndSkew(1_800_000_000, 1_799_996_400), -3600);
  assert.equal(nameEndSkew(1_800_000_000, NaN), NaN, "a non-number is never treated as matching");
  assert.equal(nameEndSkew(1_800_000_000, 1_800_000_100, 120), null, "limit is a parameter");
});

test("recovery of a held market settles on the first posted update within the lag limit, tie settles Lower", () => {
  const E = 1_000_000;
  assert.deepEqual(recoveryDecision({ status: "found", price: 101, conf: 0.1, publishTime: E + 4 }, 100, E, 1), { action: "resolve", side: "yes", lagSecs: 4 });
  assert.deepEqual(recoveryDecision({ status: "found", price: 100, conf: 0.1, publishTime: E }, 100, E, 1), { action: "resolve", side: "no", lagSecs: 0 });
  assert.deepEqual(recoveryDecision({ status: "found", price: 99, conf: 0.1, publishTime: E + 300 }, 100, E, 1), { action: "resolve", side: "no", lagSecs: 300 });
});

test("recovery keeps the hold when Pyth itself was late or the update is unusable", () => {
  const E = 1_000_000;
  assert.deepEqual(recoveryDecision({ status: "late" }, 100, E, 1), { action: "final-hold", reason: "pyth-late" });
  assert.deepEqual(recoveryDecision({ status: "found", price: 101, conf: 0.1, publishTime: E + 301 }, 100, E, 1), { action: "final-hold", reason: "pyth-late" });
  assert.deepEqual(recoveryDecision({ status: "found", price: 101, conf: 0.1, publishTime: E - 1 }, 100, E, 1), { action: "final-hold", reason: "pyth-late" });
  assert.deepEqual(recoveryDecision({ status: "found", price: 101, conf: 6, publishTime: E + 2 }, 100, E, 1), { action: "final-hold", reason: "bad-update" });
  assert.deepEqual(recoveryDecision({ status: "found", price: 0, conf: 0, publishTime: E + 2 }, 100, E, 1), { action: "final-hold", reason: "bad-update" });
});

test("recovery retries unreadable history, then gives up until restart", () => {
  const u = { status: "unavailable" as const, reason: "rpc" };
  assert.deepEqual(recoveryDecision(u, 100, 0, 1), { action: "retry", attempt: 1 });
  assert.deepEqual(recoveryDecision(u, 100, 0, MAX_RECOVERY_ATTEMPTS - 1), { action: "retry", attempt: MAX_RECOVERY_ATTEMPTS - 1 });
  assert.deepEqual(recoveryDecision(u, 100, 0, MAX_RECOVERY_ATTEMPTS), { action: "give-up", attempts: MAX_RECOVERY_ATTEMPTS });
});
