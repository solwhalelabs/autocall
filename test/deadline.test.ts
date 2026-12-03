// Client-side time limits (offline: a local HTTP server that accepts requests and never answers).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { AddressInfo } from "net";
import { Connection, PublicKey } from "@solana/web3.js";
import { DeadlineError, timedFetch, withDeadline } from "../src/deadline";

test("withDeadline passes results and errors through and rejects a call that never settles", async () => {
  assert.equal(await withDeadline(Promise.resolve(7), 1000, "x"), 7);
  await assert.rejects(withDeadline(Promise.reject(new Error("boom")), 1000, "x"), /boom/);
  const t = Date.now();
  await assert.rejects(withDeadline(new Promise(() => {}), 150, "resolve"), (e: Error) => e instanceof DeadlineError && /resolve: no result within/.test(e.message));
  assert.ok(Date.now() - t < 1000);
});

async function silentServer() {
  const sockets = new Set<import("net").Socket>();
  const srv = http.createServer(() => { /* accept and never answer */ });
  srv.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const close = () => { for (const s of sockets) s.destroy(); return new Promise<void>((r) => srv.close(() => r())); };
  return { url, close };
}

test("timedFetch gives up on a silent server", async () => {
  const s = await silentServer();
  try {
    const t = Date.now();
    await assert.rejects(timedFetch(300)(s.url, { method: "POST", body: "{}" }));
    assert.ok(Date.now() - t < 2000, "did not wait for Node's 300 s default");
  } finally { await s.close(); }
});

test("a web3.js Connection built with timedFetch fails fast instead of hanging the keeper loop", async () => {
  const s = await silentServer();
  try {
    const conn = new Connection(s.url, { commitment: "confirmed", fetch: timedFetch(300) as any, disableRetryOnRateLimit: true });
    const t = Date.now();
    await assert.rejects(conn.getBalance(new PublicKey("11111111111111111111111111111111")));
    assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  } finally { await s.close(); }
});
