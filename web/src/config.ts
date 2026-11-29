import { PublicKey } from "@solana/web3.js";

const env = import.meta.env;
export const NET = {
  name: (env.VITE_NETWORK ?? "devnet") as "devnet" | "localnet",
  rpc: env.VITE_RPC_URL ?? "https://api.devnet.solana.com",
  programId: new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"),
  usdcMint: new PublicKey(env.VITE_USDC_MINT ?? "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"),
  faucetUrl: env.VITE_FAUCET_URL ?? "https://pm-amm-devnet.vercel.app/api/faucet",
  keeper: new PublicKey(env.VITE_KEEPER ?? "C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg"),
};
if (NET.name !== "devnet" && NET.name !== "localnet") throw new Error("AutoCall web is devnet/localnet only");

/** Pyth push feeds are read from devnet even when trading on localnet (localnet has no live Pyth). */
export const ORACLE_RPC = import.meta.env.VITE_ORACLE_RPC_URL ?? "https://api.devnet.solana.com";
export const PYTH_FEEDS: Record<string, PublicKey> = {
  SOL: new PublicKey("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE"),
  BTC: new PublicKey("4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo"),
  ETH: new PublicKey("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC"),
};
