import "dotenv/config";
import fs from "fs";
import path from "path";
import { Keypair, PublicKey } from "@solana/web3.js";

/** pm-AMM program — same ID on devnet and mainnet. AutoCall only ever targets devnet / localnet. */
export const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

/** Pyth sponsored push-feed accounts (shard 0). Free to read over any Solana RPC, no API key. */
export const PYTH_FEEDS: Record<string, PublicKey> = {
  SOL: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  BTC: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
  ETH: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
};

export type NetworkName = "devnet" | "localnet";

export interface NetworkConfig {
  name: NetworkName;
  rpc: string;
  /** RPC used to read Pyth prices (localnet has no live Pyth, so it reads devnet). */
  oracleRpc: string;
  usdcMint: PublicKey;
  faucetUrl?: string;
  appUrl?: string;
}

const LOCAL_STATE = path.resolve(__dirname, "..", "state", "localnet.json");

export function network(): NetworkConfig {
  const name = (process.env.NETWORK ?? "devnet") as NetworkName;
  if (name === "devnet") {
    const rpc = process.env.RPC_URL ?? "https://api.devnet.solana.com";
    return {
      name,
      rpc,
      oracleRpc: rpc,
      usdcMint: new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"), // mUSDC, 6 dp
      faucetUrl: "https://pm-amm-devnet.vercel.app/api/faucet",
      appUrl: "https://pm-amm-devnet.vercel.app",
    };
  }
  if (name === "localnet") {
    if (!fs.existsSync(LOCAL_STATE)) throw new Error("run `npm run localnet:setup` first");
    const st = JSON.parse(fs.readFileSync(LOCAL_STATE, "utf8"));
    return {
      name,
      rpc: process.env.RPC_URL ?? "http://127.0.0.1:8899",
      oracleRpc: process.env.ORACLE_RPC_URL ?? "https://api.devnet.solana.com",
      usdcMint: new PublicKey(st.usdcMint),
    };
  }
  throw new Error(`NETWORK must be devnet or localnet (mainnet is intentionally unsupported), got ${name}`);
}

export const LOCAL_STATE_FILE = LOCAL_STATE;

export function loadKeypair(file = process.env.BUILDER_KEYPAIR ?? "../keys/devnet-builder.json"): Keypair {
  const p = path.resolve(__dirname, "..", file);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(p, "utf8"))));
}

export const keeperCfg = () => ({
  assets: (process.env.ASSETS ?? "SOL").split(",").map((s) => s.trim().toUpperCase()),
  durationSecs: Number(process.env.MARKET_DURATION_SECS ?? 3600),
  marketsPerAsset: Number(process.env.MARKETS_PER_ASSET ?? 1),
  seedUsdc: Number(process.env.SEED_LIQUIDITY_USDC ?? 50),
  intervalSecs: Number(process.env.KEEPER_INTERVAL_SECS ?? 30),
  oracle: (process.env.ORACLE ?? "pyth") as "pyth" | "mock",
});
