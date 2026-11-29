// Read-only check of every transaction / account cited in docs/DEVNET-PROOF.md and SETTLEMENTS.jsonl against devnet RPC.
// Sends nothing, needs no keypair.   npx tsx scripts/verify-devnet-proof.ts [--json]
import fs from "fs";
import path from "path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient } from "@pm-amm/sdk";
import { PROGRAM_ID } from "../src/config";
import { nameFromBytes } from "../src/markets";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MUSDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const root = path.resolve(__dirname, "..");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const conn = new Connection(RPC, "confirmed");
  const client = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(Keypair.generate()), {}), PROGRAM_ID, MUSDC);
  const doc = fs.readFileSync(path.join(root, "docs/DEVNET-PROOF.md"), "utf8");
  const txs = [...new Set([...doc.matchAll(/solscan\.io\/tx\/([1-9A-HJ-NP-Za-km-z]{60,90})/g)].map((m) => m[1]))];
  const accs = [...new Set([...doc.matchAll(/solscan\.io\/account\/([1-9A-HJ-NP-Za-km-z]{32,44})/g)].map((m) => m[1]))];
  const out: any = { rpc: RPC, accounts: [], transactions: [] };

  for (const a of accs) {
    const info = await conn.getAccountInfo(new PublicKey(a));
    const row: any = { address: a, exists: !!info, owner: info?.owner.toBase58(), executable: info?.executable, lamports: info?.lamports, dataLen: info?.data.length };
    if (info?.owner.equals(PROGRAM_ID) && info.data.length === 443) {
      const m = await client.fetchMarket(new PublicKey(a));
      if (m) Object.assign(row, { market: { name: nameFromBytes(m.name), authority: m.authority.toBase58(), startTs: m.startTs.toNumber(), endTs: m.endTs.toNumber(), resolved: m.resolved, winningSide: m.winningSide } });
    }
    out.accounts.push(row);
    await sleep(250);
  }
  for (const sig of txs) {
    const tx = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    if (!tx) { out.transactions.push({ sig, found: false }); continue; }
    const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
    const all = [...Array(keys.length).keys()].map((i) => keys.get(i)!.toBase58());
    const signers = all.slice(0, tx.transaction.message.header.numRequiredSignatures);
    const ixNames = (tx.meta?.logMessages ?? []).filter((l) => /Program log: Instruction: /.test(l)).map((l) => l.replace("Program log: Instruction: ", ""));
    out.transactions.push({
      sig: sig.slice(0, 8), found: true, slot: tx.slot, blockTime: tx.blockTime, utc: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      err: tx.meta?.err ?? null, signers, invokesPmAmm: all.includes(PROGRAM_ID.toBase58()), touchesPythFeed: all.includes("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
      accountsIncl: all.filter((k) => ["D1sEa1H52ctzSsuzzJs4agnmWJFMnnH7hwxrkhLrxP9p", "59XQtEcSjS3qrsq1BbEK9Qe2jfWZbQC5ZWp2WMQk4fbw"].includes(k)).map((k) => k.slice(0, 8)),
      ixNames, feeSol: (tx.meta?.fee ?? 0) / 1e9,
      solDeltaSigner0: tx.meta ? (tx.meta.postBalances[0] - tx.meta.preBalances[0]) / 1e9 : null,
    });
    await sleep(250);
  }
  if (process.argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else {
    for (const a of out.accounts) console.log("ACCOUNT", JSON.stringify(a));
    for (const t of out.transactions) console.log("TX", JSON.stringify(t));
  }
})().catch((e) => { console.error(e); process.exit(1); });
