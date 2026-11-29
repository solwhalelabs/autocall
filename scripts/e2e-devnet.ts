// Devnet end-to-end: mimics the hosted UI path with a fresh burner wallet.
//   npx tsx scripts/e2e-devnet.ts trade   -> new burner, faucet (role: player), buys Higher + Lower on the open market
//   npx tsx scripts/e2e-devnet.ts claim   -> after the keeper settled it, claims the winning side
// Saves tx signatures + Solscan links to state/devnet/e2e.json
import fs from "fs";
import path from "path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import { PmAmmClient, solscanTxUrl } from "@pm-amm/sdk";
import { PROGRAM_ID, network } from "../src/config";
import { decodeName, humanQuestion, nameFromBytes } from "../src/markets";
import { quoteSwap, minOutput, marketState } from "../src/pm-amm-helpers";

const dir = path.resolve(__dirname, "..", "state", "devnet");
const file = path.join(dir, "e2e.json");
const link = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
(async () => {
  const mode = process.argv[2] ?? "trade";
  const net = network();
  if (net.name !== "devnet") throw new Error("devnet only");
  const keeper = new PublicKey(process.env.KEEPER_PUBKEY ?? "C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg");
  fs.mkdirSync(dir, { recursive: true });
  const st = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { txs: [] };
  const kpFile = path.join(dir, "e2e-player.keypair.json"); // gitignored (state/)
  let player: Keypair;
  if (fs.existsSync(kpFile)) player = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(kpFile, "utf8"))));
  else { player = Keypair.generate(); fs.writeFileSync(kpFile, JSON.stringify(Array.from(player.secretKey)), { mode: 0o600 }); }
  const conn = new Connection(net.rpc, "confirmed");
  const client = PmAmmClient.fromProvider(new AnchorProvider(conn, new Wallet(player), { commitment: "confirmed" }), PROGRAM_ID, net.usdcMint);
  console.log("burner", player.publicKey.toBase58());
  const save = () => fs.writeFileSync(file, JSON.stringify(st, null, 2));
  st.burner = player.publicKey.toBase58();

  const markets = async () => (await client.fetchAllMarkets(443))
    .filter((m) => m.account.authority.equals(keeper))
    .map((m) => ({ pda: m.publicKey as PublicKey, acc: m.account, spec: decodeName(nameFromBytes(m.account.name)) }))
    .filter((m) => m.spec);

  if (mode === "trade") {
    if (!st.fund) {
      const r = await fetch(net.faucetUrl!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: player.publicKey.toBase58(), role: "player" }) });
      const body = await r.json().catch(() => ({}));
      console.log("faucet", r.status, JSON.stringify(body));
      if (!r.ok) throw new Error("faucet refused");
      await conn.confirmTransaction(body.signature, "confirmed");
      st.fund = { signature: body.signature, link: link(body.signature), usdc: body.amount, sol: body.sol }; save();
    }
    console.log("player SOL", (await conn.getBalance(player.publicKey)) / 1e9);
    const now = Math.floor(Date.now() / 1000);
    const open = (await markets()).filter((m) => !m.acc.resolved && m.acc.endTs.toNumber() > now + 30);
    if (!open.length) throw new Error("no open AutoCall market");
    const m = open.sort((a, b) => a.acc.endTs.toNumber() - b.acc.endTs.toNumber())[0];
    st.market = { pda: m.pda.toBase58(), name: nameFromBytes(m.acc.name), question: humanQuestion(m.spec!), endTs: m.acc.endTs.toNumber() };
    for (const dir of ["usdcToYes", "usdcToNo"] as const) {
      const cur = (await client.fetchMarket(m.pda))!;
      const q = quoteSwap(cur, dir, 5_000_000);
      const sig = await client.send.swap(m.pda, dir, 5_000_000, minOutput(q));
      const after = await client.fetchMarket(m.pda);
      console.log(`BUY ${dir === "usdcToYes" ? "Higher" : "Lower"} 5 mUSDC · got ${(q.out / 1e6).toFixed(3)} · YES now ${(marketState(after!).price * 100).toFixed(1)}%`, link(sig));
      st.txs.push({ kind: dir === "usdcToYes" ? "buy-higher" : "buy-lower", signature: sig, link: link(sig) }); save();
    }
  } else {
    const m = (await markets()).find((x) => x.pda.toBase58() === st.market?.pda);
    if (!m) throw new Error("market not found");
    if (!m.acc.resolved) throw new Error(`market not resolved yet (ends ${new Date(m.acc.endTs.toNumber() * 1000).toISOString()})`);
    const sig = await client.send.claimWinnings(m.pda);
    console.log(`CLAIM winner=${m.acc.winningSide === 1 ? "Higher" : "Lower"}`, link(sig));
    st.txs.push({ kind: "claim", signature: sig, link: link(sig), winner: m.acc.winningSide === 1 ? "Higher" : "Lower" }); save();
  }
})().catch((e) => { console.error(e.message ?? e); process.exit(1); });
