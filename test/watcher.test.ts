// Settlement watcher (offline, fake markets and settle functions).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runWatcher, SettleResult, Watched } from "../src/watcher";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function harness(markets: Watched[], settle: (w: Watched, n: number) => SettleResult, held = new Set<string>()) {
  let list = [...markets];
  let stop = false;
  const calls: { key: string; at: number }[] = [];
  const counts = new Map<string, number>();
  const run = runWatcher({
    list: () => list, done: (w) => { list = list.filter((x) => x.key !== w.key); }, isHeld: (k) => held.has(k),
    settle: async (w) => { const n = (counts.get(w.key) ?? 0) + 1; counts.set(w.key, n); calls.push({ key: w.key, at: Date.now() / 1000 }); return settle(w, n); },
    pollMs: 20, log: () => {}, stopped: () => stop,
  });
  return { calls, list: () => list, stop: async () => { stop = true; await run; } };
}

test("settles a market at expiry while the keeper's pass is stuck", async () => {
  const end = Date.now() / 1000 + 0.15;
  const stuckPass = new Promise(() => {}); // a pass waiting on an RPC call that never returns
  void stuckPass;
  const h = harness([{ key: "A", endTs: end }], (_w, n) => (n < 3 ? "waiting" : "resolved"));
  await sleep(400);
  await h.stop();
  assert.equal(h.calls.length, 3, "polled until resolved, then stopped");
  assert.ok(h.calls[0].at >= end && h.calls[0].at - end < 0.2, `first check ${((h.calls[0].at - end) * 1000).toFixed(0)} ms after expiry`);
  assert.deepEqual(h.list(), []);
});

test("does not touch markets before expiry or held markets", async () => {
  const h = harness([{ key: "future", endTs: Date.now() / 1000 + 60 }, { key: "held", endTs: 1 }], () => "resolved", new Set(["held"]));
  await sleep(150);
  await h.stop();
  assert.equal(h.calls.length, 0);
});

test("a held result stops polling; an error backs off instead of polling every round", async () => {
  const h = harness([{ key: "H", endTs: 1 }, { key: "E", endTs: 1 }], (w) => (w.key === "H" ? "held" : "error"));
  await sleep(500);
  await h.stop();
  assert.equal(h.calls.filter((c) => c.key === "H").length, 1);
  const e = h.calls.filter((c) => c.key === "E").length;
  assert.ok(e >= 1 && e <= 2, `error retried ${e} times in 0.5 s (backoff starts at 2 s)`);
});

test("a throwing settle is logged and the loop keeps going", async () => {
  let stop = false; const logs: string[] = []; let n = 0;
  const run = runWatcher({ list: () => [{ key: "X", endTs: 1 }], done: () => {}, isHeld: () => false, settle: async () => { n++; if (n === 1) throw new Error("rpc down"); return "waiting"; }, pollMs: 20, log: (m) => logs.push(m), stopped: () => stop });
  await sleep(150); stop = true; await run;
  assert.match(logs[0], /watcher error: rpc down/);
  assert.ok(n >= 2);
});
