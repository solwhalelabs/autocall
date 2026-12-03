/**
 * AutoCall keeper: keeps a rolling set of "Will <ASSET> be above $X at <time>?" pm-AMM markets
 * open, and resolves each one from Pyth after it expires (first post-expiry update the keeper observes; held if later than
 * MAX_RESOLVE_LAG_SECS). No human resolver in the loop. Settlement runs in its own watcher loop, apart from the pass that
 * opens markets and reclaims seed liquidity.
 *
 *   npm run keeper          # loop forever
 *   npm run keeper:once     # one pass (create missing + resolve expired), then exit
 */
import fs from "fs";
import path from "path";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PROGRAM_ID, PYTH_FEEDS, keeperCfg, loadKeypair, network } from "./config";
import { makeSource, PricePoint } from "./oracle";
import { parseOracleMaxFutureSkewSecs } from "./pyth-validate";
import { withRetry } from "./retry";
import { timedFetch, withDeadline } from "./deadline";
import { runWatcher, markSettled, skipLiveSettle } from "./watcher";
import { parseBudgetUntil, parseNumberEnv } from "./env";
import { acquireLock, LockHeldError, LOCK_HELD_EXIT_CODE } from "./lock";
import { decodeName, encodeName, humanQuestion, nameFromBytes } from "./markets";
import { MAX_RESOLVE_LAG_SECS, MAX_NAME_END_SKEW_SECS, ALLOW_LATE_RESOLVE, decideSettlement, nameEndSkew, reclaimFinished, recoveryDecision, MAX_RECOVERY_ATTEMPTS, StepResult } from "./settle";
import { findSettlementUpdate, jsonRpc } from "./pyth-history";
import { PYTH_FEED_IDS } from "./pyth-validate";

const MARKET_ACCOUNT_SIZE = 443;
/** Solana devnet genesis hash; the keeper refuses to send transactions to any other cluster when NETWORK=devnet. */
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
/** While a market is about to expire / waiting for its first post-expiry publish, poll the feed this often. */
const FAST_POLL_SECS = parseNumberEnv("FAST_POLL_SECS", process.env.FAST_POLL_SECS, 2, { min: 1, max: 60, integer: true });
/** A pass slower than this is logged, so a stalled loop shows up in the log (it used to be silent). */
const SLOW_PASS_SECS = 60;
/** A market first checked more than this long after expiry is logged as a late check. */
const LATE_CHECK_SECS = 30;
/** Give up retrying one market's seed reclaim after this many failed passes (until the keeper restarts). */
const MAX_RECLAIM_ATTEMPTS = 20;
/** Don't open a market on an asset whose feed is stale (devnet BTC/ETH push feeds update rarely). */
const MAX_CREATE_STALENESS_SECS = 120;
/** Measured on devnet: one createMarket costs ~0.0354 SOL (rent for market, mints, vault, metadata + fee). */
const COST_PER_MARKET_SOL = parseNumberEnv("COST_PER_MARKET_SOL", process.env.COST_PER_MARKET_SOL, 0.0354, { min: 0.001, max: 1 });
/** Keep this much SOL back for resolve txs, retries and the end-to-end checks. */
const RESERVE_SOL = parseNumberEnv("RESERVE_SOL", process.env.RESERVE_SOL, 0.25, { min: 0, max: 100 });
/** Spread the budget to this ISO time (the hackathon deadline). Unset = no stretching. */
const BUDGET_UNTIL = parseBudgetUntil(process.env.BUDGET_UNTIL);
const MAX_DURATION_SECS = parseNumberEnv("MAX_DURATION_SECS", process.env.MAX_DURATION_SECS, 4 * 3600, { min: 300, max: 7 * 86400, integer: true });
/** Open the next market this long before the current one ends, so the app is never empty. */
const ROLL_OVERLAP_SECS = parseNumberEnv("ROLL_OVERLAP_SECS", process.env.ROLL_OVERLAP_SECS, 300, { min: 0, max: 86400, integer: true });
/** Every RPC request is abandoned after this long (Node's own fetch waits up to 300 s on a silent server). */
const RPC_TIMEOUT_SECS = parseNumberEnv("RPC_TIMEOUT_SECS", process.env.RPC_TIMEOUT_SECS, 30, { min: 5, max: 300, integer: true });
/** One send-and-confirm (create, resolve, reclaim) is abandoned after this long; the retry re-reads chain state first. */
const TX_DEADLINE_SECS = parseNumberEnv("TX_DEADLINE_SECS", process.env.TX_DEADLINE_SECS, 120, { min: 30, max: 900, integer: true });
const STATE_DIR = process.env.STATE_DIR ? path.resolve(process.env.STATE_DIR) : path.resolve(__dirname, "..", "state");
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

function roundStrike(p: number): number {
  if (p >= 10000) return Math.round(p / 10) * 10;
  if (p >= 1000) return Math.round(p);
  if (p >= 10) return Math.round(p * 100) / 100;
  return Math.round(p * 10000) / 10000;
}

function appendJsonl(file: string, row: unknown) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.appendFileSync(path.join(STATE_DIR, file), JSON.stringify(row) + "\n");
}

async function main() {
  const once = process.argv.includes("--once");
  // F-05: one keeper per state dir (released on exit and on SIGINT/SIGTERM/SIGHUP; stale locks from a crash are taken over)
  acquireLock(path.join(STATE_DIR, "keeper.lock"));
  parseOracleMaxFutureSkewSecs(process.env.ORACLE_MAX_FUTURE_SKEW_SECS); // fail closed on a bad override, before any network use
  const net = network();
  const cfg = keeperCfg();
  const kp = loadKeypair();
  const conn = new Connection(net.rpc, { commitment: "confirmed", fetch: timedFetch(RPC_TIMEOUT_SECS * 1000) as any });
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, net.usdcMint);
  const prices = makeSource(cfg.oracle, net.oracleRpc, RPC_TIMEOUT_SECS * 1000);
  const tx = <T>(p: Promise<T>, label: string) => withDeadline(p, TX_DEADLINE_SECS * 1000, label);
  for (const a of cfg.assets) if (!PYTH_FEEDS[a]) throw new Error(`unsupported asset ${a}`);
  // fail closed: NETWORK=devnet must really be talking to devnet (RPC_URL could point anywhere)
  if (net.name === "devnet") {
    const genesis = await withRetry(() => conn.getGenesisHash(), { label: "genesis hash", log });
    if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`refusing to run: RPC genesis hash ${genesis} is not devnet (${DEVNET_GENESIS_HASH})`);
  }

  log(`keeper on ${net.name} as ${kp.publicKey.toBase58()} · assets ${cfg.assets} · ${cfg.durationSecs}s markets · oracle ${cfg.oracle}`);

  /** Only this keeper's markets: RPC account filter on authority (bytes 8..40), the program has thousands of markets. */
  const fetchMine = () => withDeadline((client as any).accounts.market.all([{ dataSize: MARKET_ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: kp.publicKey.toBase58() } }]) as ReturnType<typeof client.fetchAllMarkets>, RPC_TIMEOUT_SECS * 2000, "fetch markets");

  /** Market length that makes the SOL balance last until BUDGET_UNTIL (never shorter than MARKET_DURATION_SECS). */
  const effectiveDuration = (sol: number): number => {
    if (!BUDGET_UNTIL) return cfg.durationSecs;
    const now = Math.floor(Date.now() / 1000);
    const spendable = Math.max(sol - RESERVE_SOL, 0);
    const affordable = Math.floor(spendable / COST_PER_MARKET_SOL);
    if (affordable < 1) return MAX_DURATION_SECS;
    const cadence = Math.max(BUDGET_UNTIL - now, 3600) / affordable; // seconds between creations we can afford
    const d = Math.ceil((cadence + ROLL_OVERLAP_SECS) / 300) * 300;
    return Math.min(MAX_DURATION_SECS, Math.max(cfg.durationSecs, d));
  };

  /** Top up the builder's mUSDC (seed liquidity) from the pm-AMM faucet: 1,000 per wallet per hour. */
  const topUpUsdc = async () => {
    if (!net.faucetUrl || net.name !== "devnet") return;
    const ata = getAssociatedTokenAddressSync(net.usdcMint, kp.publicKey);
    const bal = await conn.getTokenAccountBalance(ata).then((b) => Number(b.value.uiAmount ?? 0)).catch(() => 0);
    if (bal >= cfg.seedUsdc * 2) return;
    try {
      const r = await fetch(net.faucetUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: kp.publicKey.toBase58() }), signal: AbortSignal.timeout(RPC_TIMEOUT_SECS * 1000) });
      log(`mUSDC ${bal.toFixed(0)} low, faucet → ${r.status} ${(await r.text()).slice(0, 120)}`);
    } catch (e) {
      log(`faucet error: ${(e as Error).message}`);
    }
  };

  /** Markets seen unresolved at the last pass; the settlement watcher polls each one from its expiry. */
  let watchList: { pda: PublicKey; spec: NonNullable<ReturnType<typeof decodeName>>; endTs: number }[] = [];
  const held = new Set<string>();
  const reclaimAttempts = new Map<string, number>();
  /** Markets with a settlement attempt in flight (the watcher and the pass must not both send one). */
  const inFlight = new Set<string>();
  /** Markets already checked once after expiry (to log late first checks). */
  const checked = new Set<string>();
  /** Markets already settled (live or recovered) or found resolved on chain: do not read the live feed or hold them again. */
  const finished = new Set<string>();
  const markMarketSettled = (key: string) => {
    watchList = markSettled(watchList.map((w) => ({ ...w, key: w.pda.toBase58() })), finished, key).map((w) => ({ pda: w.pda, spec: w.spec, endTs: w.endTs }));
    recovery.delete(key);
    held.delete(key);
  };
  /**
   * Markets held for "late-publish" (the keeper first looked too late), waiting for recovery from the Pyth update history.
   * In memory: after a restart the next look at a held market holds it again and queues it again.
   */
  const recovery = new Map<string, { pda: PublicKey; spec: NonNullable<ReturnType<typeof decodeName>>; endTs: number; attempts: number }>();
  const historyRpc = jsonRpc(net.oracleRpc, RPC_TIMEOUT_SECS * 1000);

  /** Send resolveMarket(side), unless the market is already resolved (a previous attempt may have landed). */
  const sendResolve = (pda: PublicKey, side: "yes" | "no", label: string) => withRetry(async () => {
    // re-check on every attempt: a previous attempt may have landed even though it errored client-side
    const cur = await client.fetchMarket(pda);
    if (cur?.resolved) return "already-resolved";
    return tx(client.send.resolveMarket(pda, side), "resolve");
  }, { label, log });

  /** tryResolve, at most one at a time per market; logs when the first check after expiry comes late. */
  const settleOnce = async (pda: PublicKey, spec: NonNullable<ReturnType<typeof decodeName>>, endTs: number): Promise<"resolved" | "waiting" | "held" | "error" | "busy"> => {
    const key = pda.toBase58();
    if (finished.has(key)) return "resolved";
    if (inFlight.has(key)) return "busy";
    if (!checked.has(key)) {
      checked.add(key);
      const late = Math.floor(Date.now() / 1000) - endTs;
      if (late > LATE_CHECK_SECS) log(`late check: ${key} first checked ${late}s after expiry`);
    }
    inFlight.add(key);
    try { return await tryResolve(pda, spec, endTs); } finally { inFlight.delete(key); }
  };

  /** One settlement attempt. Returns what happened so the fast watcher knows whether to keep polling. */
  const tryResolve = async (pda: PublicKey, spec: NonNullable<ReturnType<typeof decodeName>>, endTs: number): Promise<"resolved" | "waiting" | "held" | "error"> => {
    // the question players saw must be the one that settles: hold if the name's settle time and the on-chain endTs disagree
    const key = pda.toBase58();
    if (finished.has(key)) return "resolved";
    const skew = nameEndSkew(spec.settleTs, endTs);
    if (skew !== null) {
      if (!held.has(key)) {
        held.add(key);
        appendJsonl("holds.jsonl", { market: key, reason: "name-endts-mismatch", question: humanQuestion(spec), nameSettleTs: spec.settleTs, endTs, skewSecs: skew, maxSkewSecs: MAX_NAME_END_SKEW_SECS, heldAt: new Date().toISOString() });
        log(`HOLD ${key}: name settle time ${spec.settleTs} and on-chain endTs ${endTs} differ by ${skew}s (> ${MAX_NAME_END_SKEW_SECS}s). Not resolving; ALLOW_LATE_RESOLVE does not override this.`);
      }
      return "held";
    }
    let px: PricePoint;
    try {
      px = await prices.latest(spec.asset);
    } catch (e) {
      log(`oracle error for ${spec.asset}: ${(e as Error).message}`);
      return "error";
    }
    const observedAt = Math.floor(Date.now() / 1000);
    const d = decideSettlement(px, spec.strike, endTs, observedAt);
    if (d.action === "wait") {
      log(`waiting: ${spec.asset} price not yet published after expiry (${px.publishTime} < ${endTs})`);
      return "waiting";
    }
    if (d.action === "hold") {
      if (finished.has(key)) return "resolved";
      try {
        // a recovery or earlier attempt may have already resolved it; do not hold on the late live feed
        const cur = await client.fetchMarket(pda);
        if (cur?.resolved) { markMarketSettled(key); return "resolved"; }
      } catch { /* still treat as a hold if the re-check fails */ }
      if (!held.has(key)) {
        held.add(key);
        appendJsonl("holds.jsonl", { market: key, reason: "late-publish", question: humanQuestion(spec), endTs, publishTime: px.publishTime, lagSecs: d.lagSecs, maxLagSecs: MAX_RESOLVE_LAG_SECS, heldAt: new Date().toISOString() });
        log(`HOLD ${key}: first usable ${spec.asset} publish is ${d.lagSecs}s after expiry (> ${MAX_RESOLVE_LAG_SECS}s). Not resolving on it.${cfg.oracle === "pyth" ? " Queued for recovery from the Pyth update history." : ""}`);
        if (cfg.oracle === "pyth") recovery.set(key, { pda, spec, endTs, attempts: 0 });
      }
      return "held";
    }
    try {
      const sig = await sendResolve(pda, d.side, `resolve ${spec.asset}`);
      const row = {
        market: key, question: humanQuestion(spec), strike: spec.strike, endTs, settlePrice: px.price, conf: px.conf, publishTime: px.publishTime,
        lagSecs: d.lagSecs, lateFlag: d.lateFlag, observedAt: new Date(observedAt * 1000).toISOString(), observeDelaySecs: d.observeDelaySecs, promptObservation: d.promptObservation,
        source: px.source, feed: PYTH_FEEDS[spec.asset].toBase58(), side: d.side, sig,
      };
      appendJsonl("resolutions.jsonl", row);
      markMarketSettled(key);
      log(`resolved ${spec.asset}>${spec.strike} → ${d.side.toUpperCase()} at ${px.price.toFixed(4)} (publish +${d.lagSecs}s after expiry, observed ${d.observeDelaySecs}s after publish${d.promptObservation ? "" : ", NOT prompt"}) ${sig}`);
      return "resolved";
    } catch (e) {
      log(`resolve failed ${pda.toBase58()}: ${(e as Error).message}`);
      return "error";
    }
  };

  /**
   * Recovery for a market held for "late-publish": read the Pyth update history and settle on the first update published
   * at or after expiry (within MAX_RESOLVE_LAG_SECS), the same rule as live settlement. If Pyth itself posted nothing in
   * that window the hold is final ("pyth-late" row). If the history cannot be read, retry on later passes.
   */
  const recoverHeld = async (r: { pda: PublicKey; spec: NonNullable<ReturnType<typeof decodeName>>; endTs: number; attempts: number }) => {
    const key = r.pda.toBase58();
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      r.attempts++;
      const feed = PYTH_FEEDS[r.spec.asset].toBase58();
      const found = await withDeadline(findSettlementUpdate(historyRpc, feed, PYTH_FEED_IDS[r.spec.asset], r.endTs, { maxLagSecs: MAX_RESOLVE_LAG_SECS }), TX_DEADLINE_SECS * 1000, "pyth history")
        .catch((e) => ({ status: "unavailable" as const, reason: (e as Error).message }));
      const d = recoveryDecision(
        found.status === "found" ? { status: "found", price: found.update.price, conf: found.update.conf, publishTime: found.update.publishTime } : found.status === "late" ? { status: "late" } : { status: "unavailable", reason: found.reason },
        r.spec.strike, r.endTs, r.attempts,
      );
      if (d.action === "retry") { log(`recovery ${key}: Pyth history not readable yet (${(found as any).reason}); attempt ${d.attempt}, will retry`); return; }
      recovery.delete(key);
      if (d.action === "give-up") { log(`recovery ${key}: gave up after ${d.attempts} attempts (${(found as any).reason}); stays held until restart. See npm run held:check.`); return; }
      if (d.action === "final-hold") {
        const fa = found.status === "late" ? found.firstAfter : found.status === "found" ? found.update : null;
        appendJsonl("holds.jsonl", { market: key, reason: d.reason, question: humanQuestion(r.spec), endTs: r.endTs, firstPostedPublishTime: fa?.publishTime ?? null, firstPostedTx: fa?.sig ?? null, maxLagSecs: MAX_RESOLVE_LAG_SECS, heldAt: new Date().toISOString() });
        log(`HOLD ${key} final (${d.reason}): no usable Pyth update was posted within ${MAX_RESOLVE_LAG_SECS}s of expiry. Not resolving.`);
        return;
      }
      if (found.status !== "found") return; // unreachable: "resolve" needs a found update
      const u = found.update;
      const sig = await sendResolve(r.pda, d.side, `recover ${r.spec.asset}`);
      const now = Math.floor(Date.now() / 1000);
      appendJsonl("resolutions.jsonl", {
        market: key, question: humanQuestion(r.spec), strike: r.spec.strike, endTs: r.endTs, settlePrice: u.price, conf: u.conf, publishTime: u.publishTime,
        lagSecs: d.lagSecs, lateFlag: false, observedAt: new Date(now * 1000).toISOString(), observeDelaySecs: now - u.publishTime, promptObservation: false,
        source: "pyth-history", pythUpdateTx: u.sig, pythUpdateSlot: u.slot, recoveredFromHold: true, feed, side: d.side, sig,
      });
      markMarketSettled(key);
      log(`recovered ${key}: ${r.spec.asset}>${r.spec.strike} → ${d.side.toUpperCase()} at ${u.price.toFixed(4)} (posted update ${u.sig}, publish +${d.lagSecs}s after expiry) ${sig}`);
    } catch (e) {
      const again = r.attempts < MAX_RECOVERY_ATTEMPTS;
      log(`recovery ${key} failed to send: ${(e as Error).message.split("\n")[0]}; ${again ? "will retry" : "gave up, stays held until restart"}`);
      if (again) recovery.set(key, r);
    } finally {
      inFlight.delete(key);
    }
  };

  const pass = async () => {
    const sol = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
    const now = Math.floor(Date.now() / 1000);
    const all = await fetchMine();
    const mine = all
      .filter((m) => m.account.authority.equals(kp.publicKey))
      .map((m) => ({ pda: m.publicKey as PublicKey, acc: m.account, spec: decodeName(nameFromBytes(m.account.name)) }))
      .filter((m) => m.spec !== null);

    // 1) resolve expired markets from the oracle (first observed post-expiry publish; hold if it is too late)
    const unresolved = mine.filter((m) => !m.acc.resolved);
    for (const m of unresolved.filter((m) => m.acc.endTs.toNumber() <= now)) await settleOnce(m.pda, m.spec!, m.acc.endTs.toNumber());
    watchList = unresolved
      .filter((m) => !finished.has(m.pda.toBase58()))
      .map((m) => ({ pda: m.pda, spec: m.spec!, endTs: m.acc.endTs.toNumber() }));

    // 1a) recovery of held markets from the Pyth update history (two per pass, oldest first)
    for (const [key, r] of [...recovery].sort((a, b) => a[1].endTs - b[1].endTs).slice(0, 2)) {
      if (!unresolved.some((m) => m.pda.toBase58() === key)) { recovery.delete(key); continue; } // resolved meanwhile
      await recoverHeld(r);
    }

    // 1b) take the seed liquidity back from settled markets (claimLpResiduals, then claimWinnings on the builder's own tokens).
    // A market is only marked done when both steps succeeded or the program rejected them for good (nothing to claim);
    // a transient failure leaves it on the retry list.
    const doneFile = path.join(STATE_DIR, "reclaimed.json");
    const done: string[] = fs.existsSync(doneFile) ? JSON.parse(fs.readFileSync(doneFile, "utf8")) : [];
    for (const m of mine.filter((m) => m.acc.resolved && !done.includes(m.pda.toBase58()) && (reclaimAttempts.get(m.pda.toBase58()) ?? 0) < MAX_RECLAIM_ATTEMPTS).slice(0, 5)) {
      const key = m.pda.toBase58();
      const step = async (label: string, fn: () => Promise<string>): Promise<StepResult & { sig: string }> => {
        try { return { ok: true, sig: await withRetry(fn, { label, log }) }; } catch (e) { return { ok: false, sig: "", error: (e as Error).message }; }
      };
      const lp = await step("lp residuals", () => tx(client.send.claimLpResiduals(m.pda) as Promise<string>, "lp residuals"));
      const claim = await step("builder claim", () => tx(client.send.claimWinnings(m.pda) as Promise<string>, "builder claim"));
      const fin = reclaimFinished(lp, claim);
      appendJsonl("reclaims.jsonl", { market: key, lpResidualsSig: lp.sig, claimSig: claim.sig, lpStatus: fin.lpStatus, claimStatus: fin.claimStatus, done: fin.done, at: new Date().toISOString() });
      if (fin.done) {
        done.push(key);
        fs.mkdirSync(STATE_DIR, { recursive: true });
        fs.writeFileSync(doneFile + ".tmp", JSON.stringify(done));
        fs.renameSync(doneFile + ".tmp", doneFile); // atomic replace
        log(`reclaimed seed liquidity from ${key} ${claim.sig} (lp: ${fin.lpStatus}; claim: ${fin.claimStatus})`);
      } else {
        const n = (reclaimAttempts.get(key) ?? 0) + 1;
        reclaimAttempts.set(key, n);
        log(`reclaim NOT finished for ${key} (attempt ${n}/${MAX_RECLAIM_ATTEMPTS}; lp: ${fin.lpStatus}; claim: ${fin.claimStatus}) — will retry next pass`);
      }
    }

    // 2) top up open markets per asset
    for (const asset of cfg.assets) {
      const open = mine.filter((m) => m.spec!.asset === asset && !m.acc.resolved && m.acc.endTs.toNumber() > now + ROLL_OVERLAP_SECS);
      const durationSecs = effectiveDuration(sol);
      for (let i = open.length; i < cfg.marketsPerAsset; i++) {
        if (sol < 0.06 || (BUDGET_UNTIL && sol < RESERVE_SOL * 0.5)) {
          log(`low SOL (${sol.toFixed(3)}) — skipping market creation; fund ${kp.publicKey.toBase58()}`);
          break;
        }
        const px = await prices.latest(asset);
        const age = Math.floor(Date.now() / 1000) - px.publishTime;
        if (age > MAX_CREATE_STALENESS_SECS) {
          log(`skip ${asset}: oracle price is ${age}s old (feed not fresh enough to settle against)`);
          break;
        }
        const strike = roundStrike(px.price);
        const strikeDp = strike;
        try {
          const r = await withRetry(async () => {
            // A previous attempt may have landed even though it errored client-side: reuse a market we just opened
            // for this asset instead of creating a duplicate.
            const t = Math.floor(Date.now() / 1000);
            const fresh = (await fetchMine()).find((x) => {
              const sp = decodeName(nameFromBytes(x.account.name));
              return x.account.authority.equals(kp.publicKey) && sp?.asset === asset && !x.account.resolved && x.account.endTs.toNumber() > t + durationSecs - ROLL_OVERLAP_SECS - 180;
            });
            if (fresh) return { marketId: fresh.account.marketId.toNumber(), marketPda: (fresh.publicKey as PublicKey).toBase58(), signature: "existing", name: nameFromBytes(fresh.account.name) };
            const settleTs = t + durationSecs;
            await topUpUsdc();
            const name = encodeName({ asset, strike: strikeDp, settleTs });
            const out = await tx(client.send.createMarket({ name, durationSecs, initialPriceBps: 5000, depositUsdc: cfg.seedUsdc }), "create");
            return { ...out, name };
          }, { label: `create ${asset}`, log });
          appendJsonl("markets.jsonl", { ...r, asset, strike, durationSecs, solBefore: sol, spot: px.price, network: net.name, createdAt: new Date().toISOString() });
          const solAfter = (await conn.getBalance(kp.publicKey)) / LAMPORTS_PER_SOL;
          log(`created ${r.name} → ${r.marketPda} (id ${r.marketId}) · ${durationSecs}s · spent ${(sol - solAfter).toFixed(4)} SOL · balance ${solAfter.toFixed(3)} · tx ${r.signature}`);
        } catch (e) {
          log(`create gave up for ${asset}: ${(e as Error).message.split("\n")[0]} — will retry next pass`);
        }
      }
    }
  };

  if (!once) {
    // settlement watcher (src/watcher.ts): its own loop, so a slow pass cannot delay settlement
    void runWatcher({
      list: () => watchList.map((w) => ({ ...w, key: w.pda.toBase58() })),
      done: (w) => { watchList = watchList.filter((x) => !x.pda.equals(w.pda)); },
      isHeld: (key) => skipLiveSettle(key, held, finished),
      settle: (w) => settleOnce(w.pda, w.spec, w.endTs),
      pollMs: FAST_POLL_SECS * 1000,
      log,
    });
  }
  let failures = 0;
  do {
    const started = Date.now();
    try {
      await pass();
      failures = 0;
    } catch (e) {
      failures++;
      log(`pass error (${failures} in a row):`, (e as Error).message.split("\n")[0]);
    }
    const tookSecs = Math.round((Date.now() - started) / 1000);
    if (tookSecs > SLOW_PASS_SECS) log(`slow pass: ${tookSecs}s`);
    // back off the whole loop when the RPC is unhappy (devnet 429s), up to 5 min; the watcher keeps settling meanwhile
    const waitSecs = Math.min(300, cfg.intervalSecs * 2 ** Math.min(failures, 5));
    if (!once) await new Promise((r) => setTimeout(r, waitSecs * 1000));
  } while (!once);
}

main().catch((e) => {
  console.error(e);
  process.exit(e instanceof LockHeldError ? LOCK_HELD_EXIT_CODE : 1);
});
