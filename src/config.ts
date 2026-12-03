import "dotenv/config";
import fs from "fs";
import path from "path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { parseAssetsEnv, parseNumberEnv, parseOracleEnv } from "./env";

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

/**
 * Keeper settings from the environment. Every value is range-checked and a bad value throws before the keeper touches
 * the network (src/env.ts). Pass `env` in tests.
 */
export const keeperCfg = (env: NodeJS.ProcessEnv = process.env) => ({
  assets: parseAssetsEnv(env.ASSETS, Object.keys(PYTH_FEEDS)),
  durationSecs: parseNumberEnv("MARKET_DURATION_SECS", env.MARKET_DURATION_SECS, 3600, { min: 300, max: 7 * 86400, integer: true }),
  marketsPerAsset: parseNumberEnv("MARKETS_PER_ASSET", env.MARKETS_PER_ASSET, 1, { min: 1, max: 10, integer: true }),
  seedUsdc: parseNumberEnv("SEED_LIQUIDITY_USDC", env.SEED_LIQUIDITY_USDC, 50, { min: 1, max: 10_000 }),
  intervalSecs: parseNumberEnv("KEEPER_INTERVAL_SECS", env.KEEPER_INTERVAL_SECS, 30, { min: 1, max: 3600, integer: true }),
  oracle: parseOracleEnv(env.ORACLE, env.NETWORK ?? "devnet"),
});
