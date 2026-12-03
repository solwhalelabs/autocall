// Recovering the settlement price from posted Pyth updates (offline: a real devnet update transaction and a mocked RPC).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { utils } from "@anchor-lang/core";
import { decodeUpdatePriceFeedIx, findSettlementUpdate, updateFromTransaction, PYTH_PUSH_ORACLE, Rpc } from "../src/pyth-history";
import { FEEDS } from "./helpers";

const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "pyth-update-tx-devnet.json"), "utf8"));
const SIG = FIX.transaction.signatures[0];
const SOL = FEEDS.SOL;
const ixData = (tx: any) => Buffer.from(utils.bytes.bs58.decode(tx.transaction.message.instructions.find((i: any) => i.programId === PYTH_PUSH_ORACLE).data));
const clone = (x: any) => JSON.parse(JSON.stringify(x));

/** A copy of the real update transaction with a chosen publish time, price, block time and slot. */
function makeUpdateTx(o: { publishTime: number; price?: bigint; blockTime: number; slot?: number; err?: unknown }) {
  const tx = clone(FIX);
  const d = ixData(tx);
  d.writeBigInt64BE(o.price ?? 7_000_000_000n, 12 + 33);
  d.writeBigInt64BE(BigInt(o.publishTime), 12 + 53);
  tx.transaction.message.instructions.find((i: any) => i.programId === PYTH_PUSH_ORACLE).data = utils.bytes.bs58.encode(d);
  tx.blockTime = o.blockTime; tx.slot = o.slot ?? 1; tx.meta.err = o.err ?? null;
  return tx;
}

test("decodes the real devnet update_price_feed instruction", () => {
  const u = updateFromTransaction(FIX, SIG, SOL.address, SOL.feedId)!;
  assert.ok(u);
  // values read independently from the instruction bytes: price 6326762125e-8, conf 4317592e-8, publish 1796301289
  assert.ok(Math.abs(u.price - 63.26762125) < 1e-9);
  assert.ok(Math.abs(u.conf - 0.04317592) < 1e-9);
  assert.equal(u.expo, -8);
  assert.equal(u.publishTime, 1796301289);
  assert.equal(u.prevPublishTime, 1796301288);
  assert.equal(u.blockTime, 1796301293);
  assert.equal(u.sig, SIG);
});

test("rejects other feeds, failed transactions, a read-only feed account and altered instruction data", () => {
  assert.equal(updateFromTransaction(FIX, SIG, SOL.address, FEEDS.BTC.feedId), null, "feed id mismatch");
  assert.equal(updateFromTransaction(FIX, SIG, FEEDS.BTC.address, SOL.feedId), null, "feed account not in the transaction");
  const failed = clone(FIX); failed.meta.err = { InstructionError: [0, "Custom"] };
  assert.equal(updateFromTransaction(failed, SIG, SOL.address, SOL.feedId), null, "failed transaction");
  const ro = clone(FIX); ro.transaction.message.accountKeys.find((k: any) => k.pubkey === SOL.address).writable = false;
  assert.equal(updateFromTransaction(ro, SIG, SOL.address, SOL.feedId), null, "feed account not written");
  const other = clone(FIX); other.transaction.message.instructions.forEach((i: any) => { if (i.programId === PYTH_PUSH_ORACLE) i.programId = "11111111111111111111111111111111"; });
  assert.equal(updateFromTransaction(other, SIG, SOL.address, SOL.feedId), null, "not the push oracle");
  const d = ixData(FIX);
  const bad = (f: (b: Buffer) => void) => { const b = Buffer.from(d); f(b); return decodeUpdatePriceFeedIx(b, SOL.feedId); };
  assert.ok(decodeUpdatePriceFeedIx(d, SOL.feedId));
  assert.equal(bad((b) => { b[0] ^= 1; }), null, "discriminator");
  assert.equal(bad((b) => { b.writeUInt32LE(84, 8); }), null, "message length");
  assert.equal(bad((b) => { b[12] = 1; }), null, "message type");
  assert.equal(bad((b) => { b[b.length - 1] ^= 1; }), null, "trailing feed id argument");
  assert.equal(bad((b) => { b.writeBigInt64BE(0n, 12 + 33); }), null, "zero price");
  assert.equal(bad((b) => { b.writeInt32BE(3, 12 + 49); }), null, "positive exponent");
  assert.equal(decodeUpdatePriceFeedIx(d.subarray(0, 40), SOL.feedId), null, "truncated");
});

/** A tiny fake devnet: slot s has block time T0 + 0.4 s, slot 7 is skipped, the feed has the given transactions. */
function fakeChain(feedTxs: { sig: string; tx: any }[], opts: { historyFrom?: number } = {}) {
  feedTxs = [noise("old", 1_796_010_000 - 600), ...feedTxs];
  const T0 = 1_796_000_000;
  const timeOf = (slot: number) => T0 + Math.floor(slot * 0.4);
  const slotOf = (t: number) => Math.ceil((t - T0) / 0.4);
  const head = slotOf(T0 + 20_000);
  const sigs = feedTxs.map((f) => ({ signature: f.sig, blockTime: f.tx.blockTime, slot: slotOf(f.tx.blockTime), err: f.tx.meta.err })).sort((a, b) => b.slot - a.slot || (a.signature < b.signature ? 1 : -1));
  const calls: Record<string, number> = {};
  const rpcErr = (m: string) => Object.assign(new Error(m), { rpc: true });
  const rpc: Rpc = async (method, params: any[]) => {
    calls[method] = (calls[method] ?? 0) + 1;
    if (method === "getSlot") return head;
    if (method === "getBlockTime") { if (params[0] === 7 || params[0] > head) throw rpcErr("skipped"); return timeOf(params[0]); }
    if (method === "getBlock") return { blockTime: timeOf(params[0]), signatures: [`anchor-${params[0]}`] };
    if (method === "getSignaturesForAddress") {
      const before: string = params[1].before;
      const limit: number = params[1].limit;
      const fromSlot = before.startsWith("anchor-") ? Number(before.slice(7)) : sigs.find((s) => s.signature === before)!.slot;
      const strictlyBefore = before.startsWith("anchor-") ? sigs.filter((s) => s.slot <= fromSlot) : sigs.slice(sigs.findIndex((s) => s.signature === before) + 1);
      return strictlyBefore.filter((s) => opts.historyFrom === undefined || s.blockTime >= opts.historyFrom).slice(0, limit);
    }
    if (method === "getTransaction") return feedTxs.find((f) => f.sig === params[0])?.tx ?? null;
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls, T0 };
}

const E = 1_796_010_000; // market end time inside the fake chain
const noise = (sig: string, blockTime: number) => { const tx = clone(FIX); tx.blockTime = blockTime; tx.transaction.message.instructions = [{ programId: "5cE5Kc42mwvg931PfNfs224RuBr47JRk3VqgTSyEV7MS", accounts: [SOL.address], data: "1" }]; tx.transaction.message.accountKeys.find((k: any) => k.pubkey === SOL.address).writable = false; return { sig, tx }; };
const upd = (sig: string, publishTime: number, blockTime: number, price?: bigint) => ({ sig, tx: makeUpdateTx({ publishTime, blockTime, price }) });

test("finds the first posted update at or after expiry and ignores earlier posts and other programs' reads", async () => {
  const txs = [upd("u0", E - 9, E - 6), noise("n1", E - 3), upd("u1", E - 1, E + 2), noise("n2", E + 4), upd("u2", E + 8, E + 11, 7_123_000_000n), upd("u3", E + 17, E + 20), noise("n3", E + 400)];
  const { rpc, calls } = fakeChain(txs);
  const r = await findSettlementUpdate(rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r.status, "found", JSON.stringify(r));
  if (r.status !== "found") return;
  assert.equal(r.update.sig, "u2"); assert.equal(r.lagSecs, 8); assert.ok(Math.abs(r.update.price - 71.23) < 1e-9);
  assert.ok(!(calls.getTransaction > 6), `read only the window, got ${calls.getTransaction}`);
});

test("a lower publish posted a few seconds later still wins", async () => {
  const txs = [upd("late-post-high", E + 30, E + 32), upd("low-posted-after", E + 3, E + 35)];
  const r = await findSettlementUpdate(fakeChain(txs).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r.status, "found"); if (r.status === "found") assert.equal(r.update.sig, "low-posted-after");
});

test("no update within the lag limit is reported as late (Pyth itself was late), not settled", async () => {
  const r1 = await findSettlementUpdate(fakeChain([upd("u0", E - 5, E - 2), noise("n", E + 100)]).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.deepEqual(r1.status, "late");
  const r2 = await findSettlementUpdate(fakeChain([upd("u0", E - 5, E - 2), upd("u1", E + 301, E + 303)]).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r2.status, "late"); if (r2.status === "late") assert.equal(r2.firstAfter?.sig, "u1");
});

test("history that does not reach back to expiry, a missing transaction or an RPC failure is 'unavailable'", async () => {
  const txs = [upd("u0", E - 5, E - 2), upd("u1", E + 8, E + 11)];
  const short = await findSettlementUpdate(fakeChain(txs, { historyFrom: E + 5 }).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(short.status, "unavailable");
  const chain = fakeChain(txs);
  const missing: Rpc = (m, p: any[]) => (m === "getTransaction" ? Promise.resolve(null) : chain.rpc(m, p));
  assert.equal((await findSettlementUpdate(missing, SOL.address, SOL.feedId, E, { maxLagSecs: 300 })).status, "unavailable");
  const down: Rpc = async () => { throw new Error("fetch failed"); };
  const r = await findSettlementUpdate(down, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r.status, "unavailable"); if (r.status === "unavailable") assert.match(r.reason, /fetch failed/);
});

test("a failed update transaction is skipped", async () => {
  const bad = upd("bad", E + 2, E + 4); bad.tx.meta.err = { InstructionError: [0, "Custom"] };
  const r = await findSettlementUpdate(fakeChain([bad, upd("good", E + 9, E + 12)]).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r.status, "found"); if (r.status === "found") assert.equal(r.update.sig, "good");
});

test("a feed with no posted history at all (localnet) is 'unavailable', not 'late'", async () => {
  const r = await findSettlementUpdate(fakeChain([upd("u1", E + 3, E + 5)], { historyFrom: E + 100_000 }).rpc, SOL.address, SOL.feedId, E, { maxLagSecs: 300 });
  assert.equal(r.status, "unavailable");
  assert.match((r as any).reason, /no signature history/);
});
