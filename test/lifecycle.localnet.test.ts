/**
 * End-to-end market lifecycle on a LOCAL validator, driving the real keeper (`src/keeper.ts --once`) as a subprocess:
 *   create (keeper) -> trade Higher + Lower (player) -> expiry -> settle from a Pyth PriceUpdateV2 account (keeper)
 *   -> seed reclaim (keeper) -> claim (player)
 * plus negative paths: stale feed refuses to open, no settlement before a post-expiry publish, no trading after expiry,
 * only the authority can resolve, no double claim.
 *
 * The real pm-AMM + Metaplex programs are cloned from devnet when the validator starts (read-only, no devnet tx).
 * The Pyth SOL/BTC/ETH push-feed accounts are loaded at their real addresses from a real devnet snapshot with the
 * price / publish time patched, so outcomes are deterministic. All keypairs are generated fresh in a temp dir outside
 * the repo; no devnet SOL and no real wallet is used.
 *
 *   npm run test:lifecycle      (~7 min: the pm-AMM program enforces a 300 s minimum market duration)
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, getOrCreateAssociatedTokenAccount, transfer } from "@solana/spl-token";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { FEEDS, patchPriceUpdate, writeAccountFile } from "./helpers";
import { PROGRAM_ID } from "../src/config";
import { decodeName, nameFromBytes } from "../src/markets";
import { quoteSwap, minOutput } from "../src/pm-amm-helpers";

const ROOT = path.resolve(__dirname, "..");
const RPC_PORT = Number(process.env.TEST_RPC_PORT ?? 18899);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "autocall-test-"));
const STATE_DIR = path.join(TMP, "keeper-state");
const BUILDER_FILE = path.join(TMP, "builder.json");
const LOCAL_STATE = path.join(ROOT, "state", "localnet.json");
const LOCAL_STATE_BAK = LOCAL_STATE + ".bak-test";
const SOLANA_BIN = path.join(os.homedir(), ".local/share/solana/install/active_release/bin");
const T0 = Math.floor(Date.now() / 1000);
// SOL: fresh and dated after expiry -> full lifecycle. 70.12345678 > strike 70.12 -> Higher (YES) wins.
// Published ~500 s after the test starts: after the market expires (about 300 s after creation) but well inside the
// keeper's 300 s hold limit, whatever the validator start-up time.
const SOL_PRICE = 7012345678n, SOL_PUBLISH = T0 + 500;
// ETH: fresh at creation but published BEFORE expiry -> keeper must wait, not settle.
const ETH_PUBLISH = T0 + 120;
// BTC: an hour stale -> keeper must refuse to open a market.
const BTC_PUBLISH = T0 - 3600;

let validator: ChildProcess | undefined;
const conn = new Connection(RPC, "confirmed");
const builder = Keypair.generate();
const player = Keypair.generate();
let usdcMint: PublicKey;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const logs: string[] = [];

function keeperOnce(label: string, extraEnv: Record<string, string> = {}): string {
  const env = {
    ...process.env, ...extraEnv, PATH: `${SOLANA_BIN}:${process.env.PATH}`,
    NETWORK: "localnet", RPC_URL: RPC, ORACLE_RPC_URL: RPC, BUILDER_KEYPAIR: BUILDER_FILE, STATE_DIR, ORACLE: "pyth",
    ASSETS: "SOL,ETH,BTC", MARKET_DURATION_SECS: "300", MARKETS_PER_ASSET: "1", SEED_LIQUIDITY_USDC: "50", KEEPER_INTERVAL_SECS: "1", BUDGET_UNTIL: "",
    // The fixture feeds are dated up to 2 h in the FUTURE (the validator clock cannot be moved), so the keeper is started with a
    // widened future-skew allowance; the real default (60 s) is exercised in "pass 0" below, which must reject them.
    ORACLE_MAX_FUTURE_SKEW_SECS: "86400",
    ...extraEnv,
  };
  const r = spawnSync(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), "src/keeper.ts", "--once"], { cwd: ROOT, env, encoding: "utf8", timeout: 240_000 });
  const out = `${r.stdout}\n${r.stderr}`;
  logs.push(`--- keeper ${label} (exit ${r.status}) ---\n${out}`);
  assert.equal(r.status, 0, `keeper ${label} exited ${r.status}:\n${out}`);
  return out;
}

const readJsonl = (f: string) => (fs.existsSync(path.join(STATE_DIR, f)) ? fs.readFileSync(path.join(STATE_DIR, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const tokenBal = async (mint: PublicKey, owner: PublicKey) => {
  const info = await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner)).catch(() => null);
  return info ? BigInt(info.value.amount) : null; // null = account does not exist (closed)
};
const client = (kp: Keypair) => PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" }), PROGRAM_ID, usdcMint);
async function ourMarkets() {
  const all = await (client(builder) as any).accounts.market.all([{ dataSize: 443 }, { memcmp: { offset: 8, bytes: builder.publicKey.toBase58() } }]);
  return all.map((m: any) => ({ pda: m.publicKey as PublicKey, acc: m.account, spec: decodeName(nameFromBytes(m.account.name))! }));
}
async function chainNow() { return (await conn.getBlockTime(await conn.getSlot("confirmed")))!; }

before(async () => {
  if (fs.existsSync(LOCAL_STATE)) fs.renameSync(LOCAL_STATE, LOCAL_STATE_BAK);
  fs.writeFileSync(BUILDER_FILE, JSON.stringify(Array.from(builder.secretKey)), { mode: 0o600 });
  const accFiles: string[] = [];
  for (const [asset, publishTime, price] of [["SOL", SOL_PUBLISH, SOL_PRICE], ["ETH", ETH_PUBLISH, 300050000000n], ["BTC", BTC_PUBLISH, 9123400000000n]] as const) {
    const f = path.join(TMP, `${asset}.json`);
    const feed = FEEDS[asset as keyof typeof FEEDS];
    writeAccountFile(f, feed.address, patchPriceUpdate({ price, conf: 1_000_000n, expo: -8, publishTime, feedId: feed.feedId }));
    accFiles.push("--account", feed.address, f);
  }
  validator = spawn(path.join(SOLANA_BIN, "solana-test-validator"), [
    "--reset", "--ledger", path.join(TMP, "ledger"), "--url", "https://api.devnet.solana.com",
    "--clone-upgradeable-program", PROGRAM_ID.toBase58(), "--clone-upgradeable-program", "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
    ...accFiles, "--rpc-port", String(RPC_PORT), "--faucet-port", String(RPC_PORT + 1001), "--gossip-port", String(RPC_PORT - 898),
    "--dynamic-port-range", `${RPC_PORT - 897}-${RPC_PORT - 860}`, "--quiet",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  validator.stderr!.on("data", (d) => logs.push(`validator: ${d}`));
  for (let i = 0; i < 120; i++) {
    try { await conn.getSlot(); if ((await conn.getAccountInfo(PROGRAM_ID))?.executable) break; } catch {}
    await sleep(1000);
  }
  assert.ok((await conn.getAccountInfo(PROGRAM_ID))?.executable, "pm-AMM program not available on the local validator");
  // real bootstrap script: airdrop to builder, local mUSDC mint, protocol DAO ATA, writes state/localnet.json
  const r = spawnSync(process.execPath, [path.join(ROOT, "node_modules/tsx/dist/cli.mjs"), "scripts/localnet-setup.ts"], { cwd: ROOT, env: { ...process.env, RPC_URL: RPC, BUILDER_KEYPAIR: BUILDER_FILE }, encoding: "utf8", timeout: 120_000 });
  assert.equal(r.status, 0, `localnet-setup failed: ${r.stdout}\n${r.stderr}`);
  usdcMint = new PublicKey(JSON.parse(fs.readFileSync(LOCAL_STATE, "utf8")).usdcMint);
  // fund the player from the builder (SOL for fees/rent + 1,000 mUSDC), like scripts/player-smoke.ts on localnet
  await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: builder.publicKey, toPubkey: player.publicKey, lamports: LAMPORTS_PER_SOL })), [builder]);
  const to = await getOrCreateAssociatedTokenAccount(conn, builder, usdcMint, player.publicKey);
  await transfer(conn, builder, getAssociatedTokenAddressSync(usdcMint, builder.publicKey), to.address, builder, 1000n * 1_000_000n);
});

after(() => {
  validator?.kill("SIGTERM");
  if (process.env.TEST_LOG) fs.writeFileSync(process.env.TEST_LOG, logs.join("\n"));
  fs.rmSync(LOCAL_STATE, { force: true });
  if (fs.existsSync(LOCAL_STATE_BAK)) fs.renameSync(LOCAL_STATE_BAK, LOCAL_STATE);
  fs.rmSync(TMP, { recursive: true, force: true });
});

test("market lifecycle: create -> trade -> settle from Pyth -> reclaim -> claim", { timeout: 15 * 60_000 }, async (t) => {
  let sol: any, eth: any;
  const builderUsdc0 = (await tokenBal(usdcMint, builder.publicKey))!;
  let builderUsdcAfterCreate = 0n;

  await t.test("keeper pass 0 (default oracle validation) rejects the future-dated feed and opens nothing; lock is released", async () => {
    const out = keeperOnce("pass 0 (validation)", { ORACLE_MAX_FUTURE_SKEW_SECS: "60" });
    assert.match(out, /oracle account rejected \(future\)/);
    assert.equal((await ourMarkets()).length, 0, "no market may be opened from a rejected oracle account");
    assert.ok(!fs.existsSync(path.join(STATE_DIR, "keeper.lock")), "keeper lock released on exit");
  });

  await t.test("keeper pass 1 opens SOL + ETH markets and refuses the stale BTC feed", async () => {
    const out = keeperOnce("pass 1 (create)");
    assert.match(out, /skip BTC: oracle price is \d+s old/);
    assert.ok(!fs.existsSync(path.join(STATE_DIR, "keeper.lock")), "keeper lock released on exit");
    const ms = await ourMarkets();
    assert.equal(ms.filter((m: any) => m.spec.asset === "BTC").length, 0, "no BTC market on a stale feed");
    sol = ms.find((m: any) => m.spec.asset === "SOL");
    eth = ms.find((m: any) => m.spec.asset === "ETH");
    assert.ok(sol && eth, "SOL and ETH markets created");
    assert.equal(sol.spec.strike, 70.12, "strike = Pyth spot rounded to 2 dp");
    assert.equal(eth.spec.strike, 3001, "strike = Pyth spot rounded to 1");
    assert.equal(sol.acc.authority.toBase58(), builder.publicKey.toBase58());
    assert.equal(sol.acc.resolved, false);
    const dur = sol.acc.endTs.toNumber() - sol.acc.startTs.toNumber();
    assert.ok(dur >= 300 && dur <= 302, `duration ${dur}`);
    assert.ok(Math.abs(sol.spec.settleTs - sol.acc.endTs.toNumber()) <= 5, "name time ~ on-chain endTs");
    builderUsdcAfterCreate = (await tokenBal(usdcMint, builder.publicKey))!;
    assert.equal(builderUsdc0 - builderUsdcAfterCreate, 100n * 1_000_000n, "50 mUSDC seed per market");
    assert.equal(readJsonl("markets.jsonl").length, 2);
  });

  const pos = { yes: 0n, no: 0n };
  await t.test("player buys Higher and Lower; on-chain output matches the client quote", async () => {
    const c = client(player);
    for (const dir of ["usdcToYes", "usdcToNo"] as const) {
      const mint = dir === "usdcToYes" ? sol.acc.yesMint : sol.acc.noMint;
      const before = (await tokenBal(mint, player.publicKey)) ?? 0n;
      const cur = (await c.fetchMarket(sol.pda))!;
      const q = quoteSwap(cur, dir, 5_000_000, await chainNow());
      await c.send.swap(sol.pda, dir, 5_000_000, minOutput(q));
      const got = (await tokenBal(mint, player.publicKey))! - before;
      assert.ok(got >= BigInt(minOutput(q)), `${dir}: got ${got} < minOutput ${minOutput(q)}`);
      const diff = Number(got) - q.out;
      assert.ok(Math.abs(diff) <= Math.max(2, q.out * 0.001), `${dir}: quote ${q.out} vs on-chain ${got} (diff ${diff})`);
      if (dir === "usdcToYes") pos.yes = got; else pos.no = got;
      t.diagnostic(`${dir}: quote ${q.out} on-chain ${got} diff ${diff}`);
    }
    assert.ok(pos.yes > 0n && pos.no > 0n);
  });

  await t.test("wait for expiry (validator clock)", { timeout: 10 * 60_000 }, async () => {
    const end = Math.max(sol.acc.endTs.toNumber(), eth.acc.endTs.toNumber());
    while ((await chainNow()) < end + 2 || Date.now() / 1000 < end + 2) await sleep(5000);
  });

  await t.test("no trading after expiry, even with minOutput 0", async () => {
    const e = await client(player).send.swap(sol.pda, "usdcToYes", 1_000_000, 0).then(() => null, (x: Error) => x);
    assert.ok(e, "swap after expiry must be rejected");
    t.diagnostic(`swap after expiry rejected: ${e.message.split("\n")[0].slice(0, 160)}`);
  });

  await t.test("only the market authority can resolve", async () => {
    const e = await client(player).send.resolveMarket(eth.pda, "no").then(() => null, (x: Error) => x);
    assert.ok(e, "non-authority resolve must be rejected");
    t.diagnostic(`non-authority resolve rejected: ${e.message.split("\n")[0].slice(0, 160)}`);
    assert.equal((await client(player).fetchMarket(eth.pda))!.resolved, false);
  });

  await t.test("F1: with a tiny hold limit the keeper HOLDS the SOL market instead of settling on a late publish", async () => {
    const out = keeperOnce("pass 2a (hold)", { MAX_RESOLVE_LAG_SECS: "5" });
    assert.match(out, /HOLD .*first usable SOL publish is \d+s after expiry.*Queued for recovery from the Pyth update history/);
    // the local validator has no posted Pyth update history: recovery must keep the hold and retry, never settle or hold for good
    assert.match(out, /recovery \S+: Pyth history not readable yet .*attempt 1, will retry/);
    assert.doesNotMatch(out, /recovered |HOLD \S+ final/);
    assert.equal((await client(player).fetchMarket(sol.pda))!.resolved, false, "held market stays unresolved");
    assert.equal(readJsonl("resolutions.jsonl").length, 0);
    const holds = readJsonl("holds.jsonl");
    assert.equal(holds.length, 1);
    assert.equal(holds[0].market, sol.pda.toBase58());
    assert.ok(holds[0].lagSecs > 5);
  });

  await t.test("keeper pass 2b settles SOL from the Pyth account and waits on ETH (no post-expiry publish)", async () => {
    const out = keeperOnce("pass 2b (resolve)");
    assert.match(out, /waiting: ETH price not yet published after expiry/);
    const s = (await client(player).fetchMarket(sol.pda))!;
    assert.equal(s.resolved, true);
    assert.equal(s.winningSide, 1, "70.12345678 > 70.12 -> YES / Higher");
    assert.equal((await client(player).fetchMarket(eth.pda))!.resolved, false, "ETH stays open: no Pyth publish at/after expiry");
    const rows = readJsonl("resolutions.jsonl");
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.equal(r.market, sol.pda.toBase58());
    assert.equal(r.feed, FEEDS.SOL.address);
    assert.equal(r.side, "yes");
    assert.equal(r.publishTime, SOL_PUBLISH);
    assert.ok(Math.abs(r.settlePrice - 70.12345678) < 1e-9);
    assert.equal(r.lagSecs, SOL_PUBLISH - sol.acc.endTs.toNumber());
    assert.ok(r.lagSecs >= 0 && r.lagSecs <= 300, `lag ${r.lagSecs} is within the 300 s hold limit`);
    assert.equal(r.lateFlag, false);
    assert.equal(typeof r.observeDelaySecs, "number");
    assert.equal(readJsonl("reclaims.jsonl").length, 0, "reclaim happens on the next pass (pass uses the pre-resolve snapshot)");
  });

  await t.test("keeper pass 3 reclaims the seed liquidity and does not re-resolve", async () => {
    keeperOnce("pass 3 (reclaim)");
    assert.equal(readJsonl("resolutions.jsonl").length, 1, "no double resolution");
    const rc = readJsonl("reclaims.jsonl");
    const row = rc.find((x: any) => x.market === sol.pda.toBase58());
    assert.ok(row, "SOL market reclaimed");
    assert.ok(row.lpResidualsSig && row.claimSig, `both reclaim txs landed: ${JSON.stringify(row)}`);
    assert.equal(row.done, true);
    const tx = await conn.getTransaction(row.claimSig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    const amt = (b: any[] | undefined) => BigInt(b?.find((x) => x.mint === usdcMint.toBase58() && x.owner === builder.publicKey.toBase58())?.uiTokenAmount.amount ?? "0");
    const back = amt(tx!.meta!.postTokenBalances!) - amt(tx!.meta!.preTokenBalances!);
    t.diagnostic(`builder claim on SOL market paid back ${Number(back) / 1e6} mUSDC of the 50 mUSDC seed (creator fees are paid separately at swap time)`);
    assert.ok(back > 45n * 1_000_000n, `seed mostly returned, got ${back}`);
  });

  await t.test("player claims: 1 mUSDC per winning token, losing side burned, no double claim", async () => {
    const before = (await tokenBal(usdcMint, player.publicKey))!;
    await client(player).send.claimWinnings(sol.pda);
    const after = (await tokenBal(usdcMint, player.publicKey))!;
    assert.equal(after - before, pos.yes, "payout == YES tokens held");
    const yesLeft = await tokenBal(sol.acc.yesMint, player.publicKey);
    const noLeft = await tokenBal(sol.acc.noMint, player.publicKey);
    assert.ok(!yesLeft && !noLeft, `positions closed/burned (yes=${yesLeft}, no=${noLeft})`);
    await assert.rejects(client(player).send.claimWinnings(sol.pda), "second claim must fail");
    assert.equal((await tokenBal(usdcMint, player.publicKey))!, after);
  });
});
