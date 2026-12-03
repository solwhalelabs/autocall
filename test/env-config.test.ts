// Strict environment parsing for the keeper (offline).   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "child_process";
import path from "path";
import { EnvConfigError, parseAssetsEnv, parseBudgetUntil, parseFlagEnv, parseNumberEnv, parseOracleEnv } from "../src/env";
import { keeperCfg } from "../src/config";

const rule = { min: 1, max: 100, integer: true };

test("parseNumberEnv: unset gives the default, valid values parse", () => {
  assert.equal(parseNumberEnv("X", undefined, 30, rule), 30);
  assert.equal(parseNumberEnv("X", "45", 30, rule), 45);
  assert.equal(parseNumberEnv("X", " 7 ", 30, rule), 7);
  assert.equal(parseNumberEnv("X", "2.5", 1, { min: 1, max: 10 }), 2.5);
});

test("parseNumberEnv: typos, NaN, signs, exponents, hex, out of range and fractions are rejected", () => {
  for (const raw of ["", " ", "30s", "NaN", "Infinity", "-5", "+5", "1e2", "0x10", "abc", "1,000", "0", "101", "1.5"]) {
    assert.throws(() => parseNumberEnv("X", raw, 30, rule), EnvConfigError, JSON.stringify(raw));
  }
});

test("parseFlagEnv: only 1 and 0 are accepted", () => {
  assert.equal(parseFlagEnv("F", undefined), false);
  assert.equal(parseFlagEnv("F", "0"), false);
  assert.equal(parseFlagEnv("F", "1"), true);
  for (const raw of ["true", "yes", " 1", "on", "", "2"]) assert.throws(() => parseFlagEnv("F", raw), EnvConfigError, raw);
});

test("parseAssetsEnv: known assets only, no blanks, no duplicates", () => {
  const known = ["SOL", "BTC", "ETH"];
  assert.deepEqual(parseAssetsEnv(undefined, known), ["SOL"]);
  assert.deepEqual(parseAssetsEnv(" sol , btc", known), ["SOL", "BTC"]);
  for (const raw of ["", "SOL,", "SOL,,BTC", "DOGE", "SOL,DOGE", "SOL,sol"]) assert.throws(() => parseAssetsEnv(raw, known), EnvConfigError, raw);
});

test("parseBudgetUntil: empty means off, garbage throws", () => {
  assert.equal(parseBudgetUntil(undefined), 0);
  assert.equal(parseBudgetUntil(""), 0);
  assert.equal(parseBudgetUntil("2026-12-08T21:00:00Z"), 1796763600);
  for (const raw of ["next friday", "2026-13-45", "soon"]) assert.throws(() => parseBudgetUntil(raw), EnvConfigError, raw);
});

test("parseOracleEnv: mock is refused outside localnet", () => {
  assert.equal(parseOracleEnv(undefined, "devnet"), "pyth");
  assert.equal(parseOracleEnv("pyth", "devnet"), "pyth");
  assert.equal(parseOracleEnv("mock", "localnet"), "mock");
  assert.throws(() => parseOracleEnv("mock", "devnet"), /only allowed with NETWORK=localnet/);
  assert.throws(() => parseOracleEnv("Pyth", "devnet"), EnvConfigError);
  assert.throws(() => parseOracleEnv("chainlink", "localnet"), EnvConfigError);
});

test("keeperCfg: defaults match .env.example and bad values throw", () => {
  assert.deepEqual(keeperCfg({}), { assets: ["SOL"], durationSecs: 3600, marketsPerAsset: 1, seedUsdc: 50, intervalSecs: 30, oracle: "pyth" });
  // the settings the localnet lifecycle test uses must stay valid
  assert.deepEqual(keeperCfg({ NETWORK: "localnet", ORACLE: "pyth", ASSETS: "SOL,ETH,BTC", MARKET_DURATION_SECS: "300", MARKETS_PER_ASSET: "1", SEED_LIQUIDITY_USDC: "50", KEEPER_INTERVAL_SECS: "1" }),
    { assets: ["SOL", "ETH", "BTC"], durationSecs: 300, marketsPerAsset: 1, seedUsdc: 50, intervalSecs: 1, oracle: "pyth" });
  for (const env of [{ MARKET_DURATION_SECS: "1h" }, { MARKET_DURATION_SECS: "30" }, { MARKET_DURATION_SECS: "299" }, { MARKETS_PER_ASSET: "0" }, { SEED_LIQUIDITY_USDC: "-1" }, { KEEPER_INTERVAL_SECS: "" }, { ORACLE: "mock" }, { ASSETS: "SOL,XRP" }]) {
    assert.throws(() => keeperCfg(env), EnvConfigError, JSON.stringify(env));
  }
});

test("settle.ts fails closed on a bad MAX_RESOLVE_LAG_SECS / ALLOW_LATE_RESOLVE at import", () => {
  const root = path.resolve(__dirname, "..");
  const run = (env: Record<string, string>) => spawnSync(process.execPath, ["--import", "tsx", "-e", "require('./src/settle.ts')"], { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
  assert.equal(run({}).status, 0, run({}).stderr);
  const bad: Record<string, string>[] = [{ MAX_RESOLVE_LAG_SECS: "5m" }, { MAX_RESOLVE_LAG_SECS: "" }, { ALLOW_LATE_RESOLVE: "true" }];
  for (const env of bad) {
    const r = run(env);
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.match(r.stderr, /EnvConfigError|must be/, JSON.stringify(env));
  }
});
