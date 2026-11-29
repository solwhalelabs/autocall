// Pure wallet-readiness rules for the burner wallet. No imports on purpose: the unit tests load this file directly.

/** Below this much devnet SOL a trade cannot pay its network fee (about 0.003 SOL the first time, when two token accounts are created). */
export const MIN_SOL_FOR_TRADE = 0.003;

export interface WalletBalances { sol: number; usdc: number }
/** What the faucet said, or null when no faucet call was needed. */
export type FaucetOutcome = { funded: boolean; reason?: string } | null;

/**
 * The wallet is in an error state only when it holds no mUSDC and the faucet refused to send any.
 * A wallet that has mUSDC but no SOL is not an error: the page shows its balance and a notice
 * that explains where to get devnet SOL.
 */
export function walletStatus(b: WalletBalances, fund: FaucetOutcome): { status: "ready" | "error"; error: string | null } {
  if (fund && !fund.funded && b.usdc === 0) return { status: "error", error: fund.reason ?? "the faucet refused" };
  return { status: "ready", error: null };
}

/** A trade needs mUSDC to stake and SOL for the fee. */
export function canTrade(b: WalletBalances | null): boolean {
  return !!b && b.usdc > 0 && b.sol >= MIN_SOL_FOR_TRADE;
}
