/**
 * AutoCall stats + leaderboard, built from on-chain data (market accounts and their transactions on devnet)
 * plus state/devnet/resolutions.jsonl (the keeper's settlement log).
 *
 *   npx tsx scripts/stats.ts            # writes web/public/stats.json and SETTLEMENTS.jsonl, prints a summary
 *
 * Per-wallet P&L is mark-to-market: net mUSDC cash flow of the wallet's transactions on our markets, plus the value of
 * the YES/NO tokens it still holds (settled markets: 1 mUSDC per winning token; open markets: current pm-AMM price).
 * Transactions are cached in state/devnet/txcache.json (finalized transactions never change), so reruns are cheap.
 */
import fs from "fs";
import path from "path";
import { Connection, PublicKey } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { Keypair } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import { PROGRAM_ID, network } from "../src/config";
import { decodeName, humanQuestion, nameFromBytes } from "../src/markets";
import { marketState } from "../src/pm-amm-helpers";
import { withRetry } from "../src/retry";

const ROOT = path.resolve(__dirname, "..");
const STATE = path.join(ROOT, "state", "devnet");
const KEEPER = process.env.KEEPER_PUBKEY ?? "C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg";
/** Wallets the team used for testing the product (burners). Counted separately, never as "users". */
const TEAM_WALLETS = new Set([
  "35TnRioNLxujwdu5V7tp3pZDGpabRnWF3ZUfacNH8bY3", // scripted end-to-end burner
  "DahbdhwyPRqxomygtoGoaC3gLtXHGFHzXi2F63vxf9sV", // headless-Chrome UI test burner #1
  "GJLJHbzHX8tjsxomKeANpnfGxMm6ahxSK6W46VaMqucY", // headless-Chrome UI test burner #2 (hosted-UI claim test)
  "A97XPpy1j7Feucu2Wbzrs9vpRdQHWJBitbgokgi2us4P", // headless-Chrome burner used to record the demo videos
  ...(process.env.TEAM_WALLETS ?? "").split(",").filter(Boolean),
]);
const sol = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface TxRec {
  sig: string; blockTime: number; kind: string; wallet: string; err: boolean;
  usdc: number; yes: number; no: number; // wallet deltas, human units (mUSDC / YES tokens / NO tokens)
}

async function main() {
  process.env.NETWORK = "devnet"; // this script never touches anything else (a local .env may say localnet)
  const net = network();
  if (net.name !== "devnet") throw new Error("devnet only");
  const conn = new Connection(net.rpc, "confirmed");
  const client: any = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(Keypair.generate()), {}), PROGRAM_ID, net.usdcMint);
  const mUSDC = net.usdcMint.toBase58();

  const accs = (await client.accounts.market.all([{ dataSize: 443 }, { memcmp: { offset: 8, bytes: KEEPER } }])) as any[];
  const markets = accs
    .map((m) => ({ pda: (m.publicKey as PublicKey).toBase58(), acc: m.account, spec: decodeName(nameFromBytes(m.account.name)) }))
    .filter((m) => m.spec)
    .sort((a, b) => a.acc.startTs.toNumber() - b.acc.startTs.toNumber());

  fs.mkdirSync(STATE, { recursive: true });
  const cacheFile = path.join(STATE, "txcache.json");
  const cache: Record<string, TxRec> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, "utf8")) : {};
  const txs: Array<TxRec & { market: string }> = [];

  for (const m of markets) {
    const mints = { yes: m.acc.yesMint.toBase58(), no: m.acc.noMint.toBase58() };
    let before: string | undefined;
    const sigs: { signature: string; err: any; blockTime?: number | null }[] = [];
    for (;;) {
      const page = await withRetry(() => conn.getSignaturesForAddress(new PublicKey(m.pda), { before, limit: 1000 }, "confirmed"), { label: "sigs" });
      sigs.push(...page);
      if (page.length < 1000) break;
      before = page[page.length - 1].signature;
    }
    for (const s of sigs) {
      const key = `${m.pda}:${s.signature}`;
      if (!cache[key]) {
        const t = await withRetry(() => conn.getParsedTransaction(s.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }), { label: "tx" });
        await sleep(120);
        if (!t || !t.meta) continue;
        const logs = (t.meta.logMessages ?? []).join("\n");
        const kind = /Instruction: Swap/.test(logs) ? "swap" : /Instruction: ClaimWinnings/.test(logs) ? "claim" : /Instruction: InitializeMarket/.test(logs) ? "create" : /Instruction: ResolveMarket/.test(logs) ? "resolve" : /Instruction: ClaimLpResiduals/.test(logs) ? "lp-residuals" : "other";
        const wallet = t.transaction.message.accountKeys[0].pubkey.toBase58();
        const delta = (mint: string) => {
          const f = (arr: any[] | null | undefined) => (arr ?? []).filter((b) => b.owner === wallet && b.mint === mint).reduce((a, b) => a + Number(b.uiTokenAmount.amount), 0);
          return (f(t.meta!.postTokenBalances) - f(t.meta!.preTokenBalances)) / 1e6;
        };
        cache[key] = { sig: s.signature, blockTime: t.blockTime ?? 0, kind, wallet, err: !!t.meta.err, usdc: delta(mUSDC), yes: delta(mints.yes), no: delta(mints.no) };
      }
      txs.push({ ...cache[key], market: m.pda });
    }
  }
  fs.writeFileSync(cacheFile, JSON.stringify(cache));

  const ok = txs.filter((t) => !t.err);
  const swaps = ok.filter((t) => t.kind === "swap" && t.wallet !== KEEPER);
  const volume = swaps.reduce((a, t) => a + Math.abs(t.usdc), 0);
  const isTeam = (w: string) => TEAM_WALLETS.has(w);

  // per-wallet mark-to-market P&L over every non-keeper transaction on our markets
  const byWallet = new Map<string, { pnl: number; volume: number; trades: number; markets: Set<string>; claims: number }>();
  const mkt = new Map(markets.map((m) => [m.pda, m]));
  const holdings = new Map<string, { yes: number; no: number }>(); // `${wallet}:${market}`
  for (const t of ok.filter((t) => t.wallet !== KEEPER && (t.kind === "swap" || t.kind === "claim"))) {
    const w = byWallet.get(t.wallet) ?? { pnl: 0, volume: 0, trades: 0, markets: new Set<string>(), claims: 0 };
    w.pnl += t.usdc;
    if (t.kind === "swap") { w.volume += Math.abs(t.usdc); w.trades++; } else w.claims++;
    w.markets.add(t.market);
    byWallet.set(t.wallet, w);
    const h = holdings.get(`${t.wallet}:${t.market}`) ?? { yes: 0, no: 0 };
    h.yes += t.yes; h.no += t.no; holdings.set(`${t.wallet}:${t.market}`, h);
  }
  const now = Math.floor(Date.now() / 1000);
  for (const [k, h] of holdings) {
    const [wallet, market] = k.split(":");
    const st = marketState(mkt.get(market)!.acc, now);
    byWallet.get(wallet)!.pnl += h.yes * st.price + h.no * (1 - st.price);
  }
  const leaderboard = [...byWallet.entries()]
    .map(([wallet, w]) => ({ wallet, pnl: +w.pnl.toFixed(3), volume: +w.volume.toFixed(2), trades: w.trades, markets: w.markets.size, claims: w.claims, team: isTeam(wallet) }))
    .sort((a, b) => b.pnl - a.pnl);

  // settlements: keeper log (resolutions.jsonl) joined with create transactions found on-chain
  const resFile = path.join(STATE, "resolutions.jsonl");
  const resRows: any[] = fs.existsSync(resFile) ? fs.readFileSync(resFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const createSig = new Map(ok.filter((t) => t.kind === "create").map((t) => [t.market, t.sig]));
  const seen = new Set<string>();
  const settlements = resRows.filter((r) => !seen.has(r.market) && seen.add(r.market)).map((r) => ({
    market: r.market, question: r.question, strike: r.strike, endTs: r.endTs, endUtc: new Date(r.endTs * 1000).toISOString(),
    outcome: r.side === "yes" ? "Higher" : "Lower", settlePrice: +Number(r.settlePrice).toFixed(4), conf: +Number(r.conf).toFixed(4),
    publishTime: r.publishTime, lagSecs: r.lagSecs, lateFlag: r.lateFlag, observeDelaySecs: r.observeDelaySecs ?? null, promptObservation: r.promptObservation ?? null, oracle: "pyth", feed: r.feed,
    createTx: createSig.get(r.market) ?? null, resolveTx: r.sig, resolveLink: sol(r.sig), marketLink: `https://solscan.io/account/${r.market}?cluster=devnet`,
  })).sort((a, b) => a.endTs - b.endTs);

  const lags = settlements.map((s) => s.lagSecs).sort((a, b) => a - b);
  const median = lags.length ? (lags.length % 2 ? lags[(lags.length - 1) / 2] : (lags[lags.length / 2 - 1] + lags[lags.length / 2]) / 2) : null;
  const wallets = new Set(swaps.map((t) => t.wallet));
  const external = [...wallets].filter((w) => !isTeam(w));
  const extSwaps = swaps.filter((t) => !isTeam(t.wallet));

  const stats = {
    generatedAt: new Date().toISOString(), network: "devnet", keeper: KEEPER, program: PROGRAM_ID.toBase58(),
    markets: { opened: markets.length, settled: markets.filter((m) => m.acc.resolved).length, open: markets.filter((m) => !m.acc.resolved).length },
    trades: swaps.length, volumeMusdc: +volume.toFixed(2), feesMusdc: +(volume * 0.02).toFixed(2),
    uniqueWallets: wallets.size, externalWallets: external.length, teamTestWallets: wallets.size - external.length,
    externalTrades: extSwaps.length, externalVolumeMusdc: +extSwaps.reduce((a, t) => a + Math.abs(t.usdc), 0).toFixed(2),
    claims: ok.filter((t) => t.kind === "claim" && t.wallet !== KEEPER).length,
    medianSettleLagSecs: median, maxSettleLagSecs: lags.length ? lags[lags.length - 1] : null,
    note: "Team test wallets are listed separately and never counted as external users. P&L is mark-to-market in test mUSDC.",
    leaderboard: leaderboard.slice(0, 25),
  };
  fs.writeFileSync(path.join(ROOT, "web", "public", "stats.json"), JSON.stringify(stats, null, 1) + "\n");
  const lines = settlements.map((s) => JSON.stringify(s)).join("\n") + (settlements.length ? "\n" : "");
  fs.writeFileSync(path.join(ROOT, "SETTLEMENTS.jsonl"), lines);
  fs.copyFileSync(path.join(ROOT, "SETTLEMENTS.jsonl"), path.join(ROOT, "web", "public", "SETTLEMENTS.jsonl"));
  console.log(JSON.stringify({ ...stats, leaderboard: leaderboard.slice(0, 8) }, null, 1));
}
main().catch((e) => { console.error(e); process.exit(1); });
