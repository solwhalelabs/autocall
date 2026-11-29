// End-to-end smoke test as a "player": fresh keypair, funded (localnet: from builder; devnet: pm-AMM faucet),
// buys YES on every open AutoCall market, then waits for the keeper to resolve and claims winnings.
//   NETWORK=localnet npx tsx scripts/player-smoke.ts [--claim-only]
import fs from "fs";
import path from "path";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { getOrCreateAssociatedTokenAccount, transfer, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient } from "@pm-amm/sdk";
import { PROGRAM_ID, loadKeypair, network } from "../src/config";
import { decodeName, humanQuestion, nameFromBytes } from "../src/markets";
import { quoteSwap, minOutput, marketState } from "../src/pm-amm-helpers";

const PLAYER_FILE = path.resolve(__dirname, "..", "state", "player-smoke.keypair.json");

(async () => {
  const net = network();
  const conn = new Connection(net.rpc, "confirmed");
  const builder = loadKeypair();
  let player: Keypair;
  if (fs.existsSync(PLAYER_FILE)) player = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(PLAYER_FILE, "utf8"))));
  else {
    player = Keypair.generate();
    fs.mkdirSync(path.dirname(PLAYER_FILE), { recursive: true });
    fs.writeFileSync(PLAYER_FILE, JSON.stringify(Array.from(player.secretKey)), { mode: 0o600 });
    if (net.name === "localnet") {
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: builder.publicKey, toPubkey: player.publicKey, lamports: 0.1 * LAMPORTS_PER_SOL })), [builder]);
      const from = getAssociatedTokenAddressSync(net.usdcMint, builder.publicKey);
      const to = await getOrCreateAssociatedTokenAccount(conn, builder, net.usdcMint, player.publicKey);
      await transfer(conn, builder, from, to.address, builder, 1000n * 1_000_000n);
    } else {
      const r = await fetch(net.faucetUrl!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: player.publicKey.toBase58(), role: "player" }) });
      console.log("faucet", r.status, await r.text());
    }
  }
  console.log("player", player.publicKey.toBase58());
  const client = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(player), { commitment: "confirmed" }), PROGRAM_ID, net.usdcMint);
  const all = await client.fetchAllMarkets(443);
  const now = Math.floor(Date.now() / 1000);
  const ours = all
    .filter((m) => m.account.authority.equals(builder.publicKey))
    .map((m) => ({ pda: m.publicKey as PublicKey, acc: m.account, spec: decodeName(nameFromBytes(m.account.name)) }))
    .filter((m) => m.spec);

  if (!process.argv.includes("--claim-only")) {
    for (const m of ours.filter((m) => !m.acc.resolved && m.acc.endTs.toNumber() > now)) {
      // buy both sides so one position always wins and the claim path gets exercised
      for (const dir of ["usdcToYes", "usdcToNo"] as const) {
        const cur = (await client.fetchMarket(m.pda))!;
        const q = quoteSwap(cur, dir, 5_000_000);
        const sig = await client.send.swap(m.pda, dir, 5_000_000, minOutput(q));
        const after = await client.fetchMarket(m.pda);
        console.log(`BUY ${dir.slice(6).toUpperCase()} 5 mUSDC · ${humanQuestion(m.spec!)} · got ${(q.out / 1e6).toFixed(3)} · YES now ${(marketState(after!).price * 100).toFixed(1)}% · ${sig}`);
      }
    }
  }
  for (const m of ours.filter((m) => m.acc.resolved)) {
    try {
      const sig = await client.send.claimWinnings(m.pda);
      console.log(`CLAIM ${nameFromBytes(m.acc.name)} winner=${m.acc.winningSide === 1 ? "YES" : "NO"} · ${sig}`);
    } catch (e) {
      const msg = (e as Error).message.split("\n")[0];
      if (!/AccountNotInitialized|NoWinningTokens|0x1|insufficient/i.test(msg)) console.log("claim skip:", msg);
    }
  }
})().catch((e) => { console.error(e); process.exit(1); });
