// Localnet bootstrap: airdrop SOL to the builder, create a local mock-USDC mint, mint 100k to the builder,
// and record the mint in state/localnet.json. Also creates the pm-AMM protocol DAO's token account for the mint.
import fs from "fs";
import path from "path";
import { Connection, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { loadKeypair, LOCAL_STATE_FILE } from "../src/config";

const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");

(async () => {
  const conn = new Connection(process.env.RPC_URL ?? "http://127.0.0.1:8899", "confirmed");
  const kp = loadKeypair();
  const sig = await conn.requestAirdrop(kp.publicKey, 100 * LAMPORTS_PER_SOL);
  await conn.confirmTransaction(sig, "confirmed");
  const mint = await createMint(conn, kp, kp.publicKey, null, 6);
  const ata = await getOrCreateAssociatedTokenAccount(conn, kp, mint, kp.publicKey);
  await mintTo(conn, kp, mint, ata.address, kp, 100_000n * 1_000_000n);
  await getOrCreateAssociatedTokenAccount(conn, kp, mint, PROTOCOL_DAO, true);
  fs.mkdirSync(path.dirname(LOCAL_STATE_FILE), { recursive: true });
  fs.writeFileSync(LOCAL_STATE_FILE, JSON.stringify({ usdcMint: mint.toBase58(), builder: kp.publicKey.toBase58() }, null, 2));
  console.log(`localnet ready: builder ${kp.publicKey.toBase58()} · mUSDC mint ${mint.toBase58()}`);
})().catch((e) => { console.error(e); process.exit(1); });
