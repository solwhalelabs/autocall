import test from "node:test";
import assert from "node:assert/strict";
import { MIN_SOL_FOR_TRADE, canTrade, walletStatus } from "../web/src/wallet-status";

test("a wallet with mUSDC but no SOL is ready, not an error, even when the faucet refused a second claim", () => {
  const w = walletStatus({ sol: 0, usdc: 1000 }, { funded: false, reason: "This wallet already used the faucet" });
  assert.deepEqual(w, { status: "ready", error: null });
});

test("a wallet with no mUSDC whose faucet claim was refused is an error that carries the reason", () => {
  assert.deepEqual(walletStatus({ sol: 0.05, usdc: 0 }, { funded: false, reason: "try again in 52 min" }), { status: "error", error: "try again in 52 min" });
  assert.equal(walletStatus({ sol: 0, usdc: 0 }, { funded: false }).status, "error");
});

test("no faucet call, or a successful one, is ready", () => {
  assert.equal(walletStatus({ sol: 1, usdc: 50 }, null).status, "ready");
  assert.equal(walletStatus({ sol: 0, usdc: 1000 }, { funded: true }).status, "ready");
});

test("canTrade needs both mUSDC and enough SOL for the fee", () => {
  assert.equal(canTrade(null), false);
  assert.equal(canTrade({ sol: 0, usdc: 1000 }), false);
  assert.equal(canTrade({ sol: MIN_SOL_FOR_TRADE - 0.0001, usdc: 1000 }), false);
  assert.equal(canTrade({ sol: MIN_SOL_FOR_TRADE, usdc: 0 }), false);
  assert.equal(canTrade({ sol: MIN_SOL_FOR_TRADE, usdc: 1 }), true);
});

test("the SOL threshold matches the funding threshold used by the burner (LOW.sol)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../web/src/burner.ts", import.meta.url), "utf8");
  assert.match(src, /LOW = \{ sol: 0\.003,/);
  assert.equal(MIN_SOL_FOR_TRADE, 0.003);
});
