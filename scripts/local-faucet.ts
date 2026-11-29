// Localnet-only faucet with the same API as Spark's devnet faucet, so the web app's burner wallets work locally.
//   POST http://127.0.0.1:8787/api/faucet {"wallet":"<pubkey>"} -> {"ok":true,"signature","amount":1000,"sol":0.05}
import http from "http";
import { Connection, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { loadKeypair, network } from "../src/config";

const net = network();
if (net.name !== "localnet") throw new Error("local faucet runs on localnet only");
const conn = new Connection(net.rpc, "confirmed");
const builder = loadKeypair();
const PORT = Number(process.env.FAUCET_PORT ?? 8787);

http
  .createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "content-type");
    if (req.method === "OPTIONS") return res.end();
    if (req.method !== "POST" || req.url !== "/api/faucet") { res.statusCode = 404; return res.end("{}"); }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      try {
        const owner = new PublicKey(JSON.parse(body).wallet);
        const from = getAssociatedTokenAddressSync(net.usdcMint, builder.publicKey);
        const to = getAssociatedTokenAddressSync(net.usdcMint, owner);
        const tx = new Transaction().add(
          SystemProgram.transfer({ fromPubkey: builder.publicKey, toPubkey: owner, lamports: 0.05 * LAMPORTS_PER_SOL }),
          createAssociatedTokenAccountIdempotentInstruction(builder.publicKey, to, owner, net.usdcMint),
          createTransferInstruction(from, to, builder.publicKey, 1000 * 1_000_000),
        );
        const signature = await sendAndConfirmTransaction(conn, tx, [builder]);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true, signature, amount: 1000, sol: 0.05 }));
      } catch (e) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: (e as Error).message }));
      }
    });
  })
  .listen(PORT, "127.0.0.1", () => console.log(`local faucet on http://127.0.0.1:${PORT}/api/faucet`));
