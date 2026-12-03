# AutoCall architecture

This describes the system as implemented in this repository (devnet / localnet only). It is the longer form of the diagram in the [README](../README.md).

## Pieces

| Piece | Where | Role |
|---|---|---|
| pm-AMM program | Solana program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (same ID on devnet and mainnet; AutoCall never targets mainnet) | Binary prediction markets: create, swap, resolve, claim winnings, claim LP residuals |
| Keeper | `src/keeper.ts`, run with `npm run keeper` or `bash scripts/keeper-devnet.sh` | Opens markets, resolves them from Pyth, reclaims seed liquidity, writes a settlement log |
| Oracle adapter | `src/oracle.ts` | Reads a Pyth `PriceUpdateV2` account over RPC, or a mock random walk |
| Market names | `src/markets.ts` | Encodes `AC <ASSET>><strike> @<unix-end-ts>` (≤ 64 bytes) and turns it into a human question |
| Web app | `web/` (Vite + React) | Burner wallet, lists this keeper's markets, one-tap Higher/Lower, claim, share links, stats |
| Faucet | Spark's `https://pm-amm-devnet.vercel.app/api/faucet` on devnet; `npm run local-faucet` on localnet | mUSDC is funded automatically. SOL for fees comes only from Spark faucet events |
| Proofs | `SETTLEMENTS.jsonl`, `web/public/stats.json`, produced by `scripts/stats.ts` | Reproducible record of settlements and (tagged) volume |

There is no application backend. The web app talks to a Solana RPC and reads static files (`stats.json`, `SETTLEMENTS.jsonl`) from GitHub Pages.

## Market life cycle

```mermaid
sequenceDiagram
  participant Pyth as Pyth PriceUpdateV2
  participant Keeper as Keeper
  participant Program as pm-AMM program
  participant Player as Browser burner
  participant Log as resolutions.jsonl

  Keeper->>Pyth: latest SOL/USD (RPC, no API key)
  Note over Keeper: Refuse feed older than 120s
  Keeper->>Program: createMarket(name, duration, 50/50, 50 mUSDC)
  Player->>Player: load or create keypair in localStorage
  Player->>Player: faucet mUSDC if needed
  Player->>Program: swap USDC → Higher or Lower (close quote, ~0.005% in tests, 2% fee)
  Note over Keeper: After endTs, poll Pyth every 2s; settle on first post-expiry update; hold if >300s late
  Keeper->>Pyth: latest SOL/USD
  Keeper->>Program: resolveMarket(yes if price > strike else no)
  Keeper->>Log: feed, price, conf, publishTime, lag, tx
  Player->>Program: claimWinnings
  Keeper->>Program: claimLpResiduals then claimWinnings
```

- **Open.** Strike is `roundStrike(live Pyth price)`. Initial implied probability is 5,000 bps (50/50). Liquidity is `SEED_LIQUIDITY_USDC` (default 50). The durable runner may lengthen the market so the builder's SOL lasts until `BUDGET_UNTIL`, and it starts the next market a few minutes before the current one ends (`ROLL_OVERLAP_SECS`, default 300) so the app is not empty.
- **Trade.** The web app quotes with `quoteSwap` / `minOutput` in `web/src/pm-amm-helpers.ts` (same helpers as the keeper) and calls `swap`. Quotes are close, not exact (within about 0.005% in tests), and sit inside a 1% slippage guard. Stakes in the UI are 1, 5 or 25 mUSDC.
- **Resolve.** From `endTs` the keeper polls the feed every 2 s (`FAST_POLL_SECS`) and settles on the first post-expiry update it observes (`publishTime >= endTs`). A market whose first usable publish is more than 300 s after expiry is held, not resolved (`holds.jsonl`, unless `ALLOW_LATE_RESOLVE=1`, which marks the log row `lateFlag`). The program itself does not read Pyth; only the authority can resolve. The keeper re-fetches the market before each retry so it will not double-send. Settlement runs in its own loop (`src/watcher.ts`), apart from creation and reclaims, and RPC requests and transactions have time limits (`src/deadline.ts`). A market held because the keeper looked too late is recovered from the update transactions posted to the feed account (`src/pyth-history.ts`): it settles on the first update published within 300 s of expiry, or stays held for good (`pyth-late`) if Pyth posted none.
- **Claim and reclaim.** Winners call `claimWinnings` (1 mUSDC per winning token). The keeper then attempts `claimLpResiduals` and `claimWinnings` on its own inventory so the seed can be reused, and retries a failed reclaim until both steps succeed or the program rejects them. How much of the 50 mUSDC seed comes back depends on trading and should not be assumed to be a full return.

## Trust model

The pm-AMM program trusts the market authority for the outcome. AutoCall's authority is the keeper keypair. That is why settlement is described as **automated, not trustless**. Price, confidence and publish time in `SETTLEMENTS.jsonl` are the keeper's own log. On-chain you can check the resolved side and that the authority signed `ResolveMarket`; that instruction does not record the Pyth account or price. The live PriceUpdateV2 account is overwritten every few seconds, and Hermes history needs an API key, so the logged tick cannot be re-derived from on-chain state alone. The intended next step is an on-chain resolver that reads the PriceUpdateV2 account and holds the authority.

## What the web app filters

The program can have thousands of markets. Both the keeper and the web app request only accounts of size 443 bytes whose authority (offset 8) is this keeper (`VITE_KEEPER` / `C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg` in production). A `?market=<address>` link will also load that market if it belongs to the same keeper.

## Networks

`NETWORK` / `VITE_NETWORK` may be `devnet` or `localnet`. Mainnet is rejected. On localnet, the validator clones the real pm-AMM and Metaplex programs from devnet (`scripts/localnet.sh`); the oracle RPC still points at devnet so strikes and settlements can use a live Pyth feed.
