# AutoCall

**Call the price. Settled automatically from Pyth.**

[![CI](https://github.com/solwhalelabs/autocall/actions/workflows/ci.yml/badge.svg)](https://github.com/solwhalelabs/autocall/actions/workflows/ci.yml)

> Devnet / localnet only. All tokens are test tokens with no value. Mainnet is deliberately unsupported in config.

**What is real today**
> Devnet only. [SETTLEMENTS.jsonl](SETTLEMENTS.jsonl) documents **2** settlements. **0** external users.
> Headline evidence: `npm run verify:proof` (read-only). A real `ResolveMarket` line from that run: `TX {"sig":"3FimoVug","found":true,"slot":527188896,"blockTime":1795859619,"utc":"2026-11-28T09:53:39.000Z","err":null,"signers":["C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg"],"invokesPmAmm":true,"touchesPythFeed":false,"accountsIncl":["D1sEa1H5"],"ixNames":["ResolveMarket"],"feeSol":0.000005,"solDeltaSigner0":-0.000005}`
> [Pitch video (~2 min 34 s)](docs/autocall-pitch.mp4)

![The AutoCall UI after a one-tap trade (local test network; test tokens only)](docs/ui-after.png)

**Source:** [https://github.com/solwhalelabs/autocall](https://github.com/solwhalelabs/autocall) (Solana devnet, test tokens). Hosted demo: [https://solwhalelabs.com/autocall/](https://solwhalelabs.com/autocall/) (devnet only, test tokens). You can also run the web app locally with the Quick start below.
The demo uses a devnet-only burner wallet. After judging, AutoCall moves to its own address.
**Devnet proof (transactions checked against the Solana devnet RPC):** [docs/DEVNET-PROOF.md](docs/DEVNET-PROOF.md)
**Settlement log:** [SETTLEMENTS.jsonl](SETTLEMENTS.jsonl) · **Stats snapshot:** [web/public/stats.json](web/public/stats.json)
**Architecture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
**Static review status (this is not an independent review):** [docs/STATIC-REVIEW-STATUS.md](docs/STATIC-REVIEW-STATUS.md)
**Hackathon form draft (not submitted):** [SUBMISSION.md](SUBMISSION.md)
**Technical walkthrough (~2 min 42 s):** [docs/autocall-technical.mp4](docs/autocall-technical.mp4)
**Pitch video (~2 min 34 s):** [docs/autocall-pitch.mp4](docs/autocall-pitch.mp4)

## Try it

The hosted demo is at [solwhalelabs.com/autocall](https://solwhalelabs.com/autocall/) (Solana devnet, test tokens). Markets and stats load without a wallet.

![The hosted demo on 4 Dec 2026: a row of stats and live devnet markets with their Higher and Lower odds](docs/hosted-demo.png)

To run the code yourself you need Node 22 or newer. The package is not on npm, so clone it:

```bash
git clone https://github.com/solwhalelabs/autocall.git && cd autocall && npm ci
npm run -s price                # print the Pyth devnet prices AutoCall reads; needs no wallet and no key
npm run typecheck && npm test   # offline unit tests
```

![Terminal output of npm run price (SOL, BTC and ETH prices with publish times) and the unit test summary: 108 passed, 0 failed](docs/quickstart.png)

Both screenshots are real output from 4 Dec 2026. A feed that has not updated lately shows an old publish time: in that run the ETH feed was about five hours old, and the keeper will not open a market on a feed older than 120 s. To run the keeper and the web app, see [Quick start](#quick-start). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Summary

AutoCall is a prediction-market app on Solana, built on the [pm-AMM](https://predict-pm-amm.dev) (Paradigm's prediction-market AMM, deployed by Spark/PREDICT). A keeper keeps a short-dated "Will SOL be above $X at HH:MM UTC?" market open on a rolling cadence and, after expiry, polls the Pyth SOL/USD feed every 2 s and settles on the first post-expiry update it observes. A market whose first usable publish is more than 300 s late is held, not settled. Visitors trade in one tap with a burner wallet created in the browser — no wallet extension and no sign-up. Only mUSDC is funded automatically; SOL for fees comes only from Spark faucet events. Settlement is automated, not trustless: the keeper key is the market authority. Price, confidence, publish time and lag in `SETTLEMENTS.jsonl` are the keeper's own log. On-chain you can check the resolved side and that the market authority signed the resolve transaction; `ResolveMarket` does not record the Pyth account or price, and Hermes price history needs an API key.

## Problem and who it's for

Short-dated "will the price be above $X at time T?" markets are awkward to run by hand. The pm-AMM program lets only a market's authority resolve it, and it has no built-in oracle, so someone has to create, seed and settle every market. AutoCall is for people who want to try that kind of market with no setup (hackathon judges and testers on devnet today), and it is a starting point for a self-running venue once resolution itself moves on-chain.

## Why this fits the hackathon (Solana "Perps and Prediction Markets", 1–8 Dec 2026)

- **Prediction markets on Solana.** Every market is a pm-AMM binary market (program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`).
- **It fills the gap pm-AMM lists itself.** Resolution today is manual, with no oracle. AutoCall adds an oracle-driven resolver, with a keeper-attested log of the price, publish time and feed account behind every settlement.
- **Why the pm-AMM.** Price-vs-strike markets are exactly the Gaussian case the pm-AMM paper is built for: price = Φ((spot−strike)/σ√(T−t)). The dynamic pm-AMM's √(T−t) liquidity decay keeps LP losses uniform up to expiry, so the same engine can run short markets back to back. An order book needs market makers for every new strike; a pm-AMM market is live the moment it opens.
- **Designed to be easy to try.** Markets open and settle on a rolling cadence, there is no wallet-extension friction, and there are 1/5/25 mUSDC one-tap stakes. Each trade, fee and settlement is an on-chain event. External usage is still zero in the published snapshot; see [Traction](#traction-on-chain-reproducible).
- **Sponsor track.** "Best use of the pm-AMM" (PREDICT/Spark): the pm-AMM is the core, not a side feature.

## How it works

```mermaid
flowchart LR
  subgraph Keeper["Keeper — Node, src/keeper.ts"]
    ReadPyth["Read Pyth PriceUpdateV2 over RPC"]
    OpenMkt["createMarket: strike from spot, 50/50 seed"]
    ResolveMkt["resolveMarket on first post-expiry Pyth update (2 s poll; hold if >300 s late)"]
    Reclaim["claimLpResiduals then claimWinnings"]
    Log["Append state/.../resolutions.jsonl"]
  end
  subgraph Chain["Solana devnet"]
    Program["pm-AMM program"]
    Feed["Pyth SOL/USD push feed"]
    Markets["Market accounts and mUSDC vault"]
  end
  subgraph Web["Web app — Vite + React, GitHub Pages"]
    Burner["Burner wallet in localStorage"]
    UI["List this keeper's markets, Higher/Lower swap, Claim"]
    Proofs["stats.json and SETTLEMENTS.jsonl"]
  end
  Faucet["pm-AMM faucet — mUSDC"]
  ReadPyth --> Feed
  OpenMkt --> Program
  ResolveMkt --> Program
  Reclaim --> Program
  Program --> Markets
  Burner --> Faucet
  UI --> Program
  Log --> Proofs
```

The market spec lives in the on-chain name, for example `AC SOL>70.87 @1795859551`, so the front end needs no backend. A longer walkthrough is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

### Judges: try the hosted demo or run it locally

The hosted demo is at [https://solwhalelabs.com/autocall/](https://solwhalelabs.com/autocall/) (Solana devnet, test tokens). Markets and stats load without a wallet, and any test trade is opt-in. To run it yourself, clone [the repo](https://github.com/solwhalelabs/autocall) and run the web app locally (Solana devnet, test tokens) with the **Devnet (keeper host)** steps below (`cd web && npm run dev`, then open http://127.0.0.1:5173). A test wallet is created in your browser. Only mUSDC is funded automatically (by the pm-AMM faucet, when it is available). SOL for fees comes only from Spark faucet events; otherwise the app shows how to get SOL from [faucet.solana.com](https://faucet.solana.com).

1. Open the local app at http://127.0.0.1:5173.
2. Read the one-card intro, pick a stake (1, 5 or 25 mUSDC), and tap **Higher** or **Lower** on a live market. The odds bar moves with your trade.
3. When the countdown hits zero, the keeper polls Pyth every 2 s from expiry and settles on the first post-expiry update it observes (a market whose first usable publish is more than 300 s late is held, not settled). Documented devnet settles landed 68 s and 29 s after expiry, while the keeper was still on a 30 s loop; it now polls every 2 s from expiry, so expect roughly Pyth's publish lag plus a few seconds. That faster loop has not been measured yet. **Claim** appears on winning positions.
4. Check the proof: [SETTLEMENTS.jsonl](SETTLEMENTS.jsonl) (also served from the app) is the keeper's own log of each settlement (Pyth account, price, confidence, publish time, lag and transaction). It is keeper-attested and cannot be re-checked from chain state alone: the resolve transaction carries only the winning side and does not reference the Pyth account. On-chain you can check the resolved side and the authority signer. A worked example with Solscan links is in [docs/DEVNET-PROOF.md](docs/DEVNET-PROOF.md).

A trade needs a little devnet SOL for fees (~0.003 SOL the first time, when two token accounts are created). Only mUSDC is funded automatically. SOL for fees comes only from Spark faucet events; otherwise the app shows your test-wallet address and links [faucet.solana.com](https://faucet.solana.com) (a web faucet with a human check; the Solana devnet RPC no longer serves airdrops), and the Higher and Lower buttons stay disabled until the wallet has enough SOL. No wallet extension, no sign-up, no real money.

### Localnet (no devnet SOL needed)

The real pm-AMM program is cloned from devnet into a local validator. Prices still come from live Pyth on devnet. Requires the Solana CLI (Agave): `sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"`.

```bash
npm install && (cd web && npm install)
npm run localnet                          # terminal 1: local validator with pm-AMM + Metaplex cloned
NETWORK=localnet npm run localnet:setup   # local mUSDC mint, funds the builder
cp .env.example .env                      # set NETWORK=localnet, MARKET_DURATION_SECS=300 for fast cycles
npm run keeper                            # terminal 2: opens + resolves markets
npm run local-faucet                      # terminal 3: burner-wallet faucet
cd web && cp .env.example .env.local      # set VITE_NETWORK=localnet, RPC http://127.0.0.1:8899, mint, faucet http://127.0.0.1:8787/api/faucet
npm run dev                               # http://127.0.0.1:5173
npm run smoke                             # optional CLI player (localnet testing)
```

Checks that do not need funds or secrets (re-run 28 Nov 2026, Asia/Nicosia):

```bash
npm install
npm run typecheck      # tsc --noEmit
npm run test:retry     # unit tests for exponential backoff in src/retry.ts
```

### Devnet (keeper host)

```bash
cp .env.example .env                  # NETWORK=devnet; point BUILDER_KEYPAIR at a gitignored keypair
npm run keeper
cd web && cp .env.example .env.local && npm run dev
```

**Durable keeper** (what keeps devnet markets open while you run the web app locally): `bash scripts/keeper-devnet.sh start|stop|restart|status|logs`. It runs under `nohup` with an auto-respawn supervisor and logs to `../logs/keeper-devnet.log`. The keeper stretches market length so the builder's SOL lasts until `BUDGET_UNTIL` (default `2026-12-15T21:00:00Z`, which is 15 Dec 23:00 Asia/Nicosia): each market costs about 0.0354 devnet SOL (account rent for market, mints, vault and metadata), so with a limited balance it opens fewer, longer markets instead of hourly ones. On 28 Nov 2026 the on-chain names showed a roughly two-hour gap between successive expiries. The keeper reclaims seed liquidity after settlement (`claimLpResiduals` + `claimWinnings`) and retries a failed reclaim until both steps succeed or the program rejects them; how much of the seed comes back depends on trading and should not be assumed to be a full return. mUSDC is topped up from the pm-AMM faucet when low. See `docs/DEVNET-PROOF.md` for a documented open → trade → settle → claim round trip, and `scripts/e2e-devnet.ts` for the scripted burner path.

Creating a market needs devnet SOL in the builder wallet (≈0.04 SOL). The Solana devnet RPC airdrop is closed. Use https://faucet.solana.com, or Spark's faucet (`POST https://pm-amm-devnet.vercel.app/api/faucet`), which gives 1,000 mUSDC per wallet per hour and may drip SOL during events (otherwise it can answer `solSkipped: reserve`). No API keys are required by AutoCall. An optional `RPC_URL` (your own Solana RPC endpoint) avoids devnet RPC 429s.

**Stats, leaderboard, proofs.** `npx tsx scripts/stats.ts` rebuilds `web/public/stats.json` (shown in the app) and the published `SETTLEMENTS.jsonl` from on-chain market transactions plus the keeper's `state/devnet/resolutions.jsonl`. Team test wallets are tagged "team" and never counted as external users. `bash scripts/publish-proof.sh [--commit|--push]` refreshes those files and only commits when the change is meaningful (6+ new settlements, 5+ new trades, or a new external wallet). Every market card has a **Share** button; `?market=<market address>` opens the app focused on that market.

**Fees for players:** a trade needs ~0.003 SOL. Spark's faucet only drips SOL during events (it answers `solSkipped: reserve` otherwise), so the app shows the burner address and a link to faucet.solana.com when a wallet has too little SOL.

## Devnet proof

A documented open → trade → Pyth settle → claim round trip from 28 Nov 2026 is in [docs/DEVNET-PROOF.md](docs/DEVNET-PROOF.md). Every signature in that file was re-checked the same day against `https://api.devnet.solana.com` (`getSignatureStatuses` / `getTransaction`). All nine transactions exist, are finalized, and match the step they are cited for, with these honest limits:

- The resolve transaction proves the keeper called `resolveMarket` and the program logged `winning_side=Yes` (Higher), signed by the market authority. It does **not** include the Pyth feed account or price. The price, confidence, publish time and lag in `SETTLEMENTS.jsonl` are the keeper's own log. Hermes price history needs an API key, so those numbers cannot be re-derived from on-chain state or from Hermes without a key. The resolve transaction for that market landed 68 s after expiry; a later settle on another market landed 29 s after expiry. Those two settles ran while the keeper was still on a 30 s loop; it now polls every 2 s from expiry.
- Seed liquidity returned to the builder was **50.310229 mUSDC** in that one market, slightly above the 50 mUSDC seed — not 50.41 mUSDC as an earlier draft said. How much comes back depends on trading and should not be assumed to be a full return.

Cluster-pinned accounts:

- pm-AMM program: [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)
- Keeper / market authority: [`C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg`](https://solscan.io/account/C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg?cluster=devnet)
- Pyth SOL/USD push feed: [`7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`](https://solscan.io/account/7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE?cluster=devnet)

## Current status and limitations

**Working today (28 Nov 2026, Asia/Nicosia):** the web app is a static Vite build (since 4 Dec 2026 also served as a hosted demo at https://solwhalelabs.com/autocall/; or run it locally, see Quick start); the keeper has been opening and settling SOL markets on devnet; burner trading, claim, share links, a stats panel and a P&L leaderboard are in the app; retry/backoff and idempotent market creation are in the keeper; from expiry the keeper polls Pyth every 2 s and holds a market whose first usable publish is more than 300 s late; technical walkthrough and pitch videos are in the repo; unit, localnet lifecycle and read-only proof-check tests are in the repo.

**Honest limits:**

- Devnet / localnet and test tokens only. Nothing here has real value. Mainnet is rejected in config.
- Settlement is automated, not trustless. Only the market authority can resolve, and that authority is the keeper key. A compromised or buggy keeper could settle wrongly. Mitigations today: every resolution is written to the keeper's log (`SETTLEMENTS.jsonl`) with the Pyth feed, price, confidence and publish time (those price fields are keeper-attested and cannot be re-checked from chain state alone); the keeper refuses stale feeds before opening a market; from expiry it polls Pyth every 2 s and settles on the first post-expiry update it observes; a market whose first usable publish is more than 300 s late is held, not settled; it re-checks state before each retry so a settlement is never double-sent; it holds a market whose name and on-chain end time disagree by more than 60 s; and it checks every setting at start, so a typo stops it instead of switching a check off. `npm run risk:report` lists overdue, stale-oracle, odds and liquidity flags for the keeper's markets ([docs/RISK-CHECKS.md](docs/RISK-CHECKS.md)). On-chain you can check the resolved side and the authority signer, not the historical Pyth tick, except for a market recovered from the update history, whose log row names the Pyth update transaction it settled on. Roadmap: an on-chain resolver that reads the PriceUpdateV2 account itself and holds the resolution authority.
- Only the SOL/USD devnet push feed has been observed updating every few seconds. BTC and ETH feeds were stale for hours to days when checked on 28 Nov 2026. The keeper will not open a market on a feed older than 120 s.
- The Spark faucet may not drip devnet SOL except during events. Players can be blocked from trading until they get SOL from another faucet, and that faucet asks for a human check, so a brand-new visitor cannot complete a first trade with no extra step. The UI shows the burner address and a link to faucet.solana.com in that case, and the trade buttons are disabled until the wallet can pay the fee.
- Devnet RPC rate limits (HTTP 429) can make the app feel broken. The web app polls every 15 s and pauses when the tab is hidden.
- The keeper is a long-running process on a host machine. If it stops, markets will not open or settle until it is started again. Builder keypairs are gitignored and must never be committed.
- This is not an independent review; use at your own risk. An automated static review found no exposed secrets and listed open items; each item's status is in [docs/STATIC-REVIEW-STATUS.md](docs/STATIC-REVIEW-STATUS.md). Pyth account validation (owner, feed id, verification level, confidence and future-skew checks) is now done in the keeper and web app. Prices in the log are still keeper-attested and there is no on-chain resolver yet.
- **Informed late trading.** The pm-AMM price follows trades, not spot, so anyone watching the Pyth price can buy the cheap side shortly before expiry; the seed LP (the builder) bears that. Harmless with test tokens, but it means trade and volume numbers are not organic demand.
- **Keeper after the deadline.** The keeper's SOL budget is planned to last until `BUDGET_UNTIL` (15 Dec 23:00 Asia/Nicosia, the end of judging); judges who run the app after that time may see "No open markets right now".
- Published stats can lag the live chain until `scripts/stats.ts` is run again. See the snapshot below.

## Traction (on-chain, reproducible)

These figures are from the committed `web/public/stats.json`, generated at **2026-11-28T12:14:32.783Z** (14:14 Asia/Nicosia) by `npx tsx scripts/stats.ts`. Team test wallets are listed separately and are not counted as users. P&L is mark-to-market in test mUSDC. Refresh before submission.

| Metric | Snapshot |
|---|---|
| Markets opened / settled / open | 3 / 2 / 1 |
| Trades | 7 |
| Volume | 35 mUSDC |
| Fees (2% of the USDC trade leg) | 0.7 mUSDC |
| Unique wallets | 4 (all team test wallets) |
| External wallets / external trades / external volume | **0 / 0 / 0** |
| Claims | 2 |
| Median / max settle lag (Pyth publish time minus expiry) | 40.5 s / 63 s |

A read-only `getProgramAccounts` call at 13:44 Asia/Nicosia the same day also listed three markets for this keeper, matching the snapshot's opened count. The values are unchanged from the 13:49 snapshot; the file was regenerated at 14:14.

The user-acquisition plan (nothing has been posted or sent) is in [TRACTION.md](TRACTION.md).

## Roadmap

- [x] Keeper: open + Pyth-resolve markets; resolution log; seed reclaim; budget-aware cadence
- [x] Web: burner wallet, list, one-tap trade, positions, claim, first-visit intro, test-money labelling
- [x] Hosted demo: https://solwhalelabs.com/autocall/ (devnet). Keeper running on devnet
- [x] Retry/backoff hardening and idempotent market creation
- [x] Settlement log with Solscan links (`SETTLEMENTS.jsonl`); stats panel and P&L leaderboard
- [x] Shareable per-market link (`?market=<address>`); Open Graph title and description tags
- [x] Technical walkthrough video (≤5 min): [docs/autocall-technical.mp4](docs/autocall-technical.mp4)
- [ ] Open Graph image; Telegram mini-app wrapper
- [x] Pitch video (≤3 min): [docs/autocall-pitch.mp4](docs/autocall-pitch.mp4)
- [ ] On-chain resolver program (read PriceUpdateV2 on-chain; hold resolution authority)
- [ ] More assets, when a fresh push feed (or another oracle) is available
- [ ] Outreach and real (non-team) usage — plan only, see [TRACTION.md](TRACTION.md)

## Config

| Var | Default | Meaning |
|---|---|---|
| `NETWORK` | devnet | devnet or localnet (mainnet is rejected) |
| `RPC_URL` | Solana devnet | trading RPC |
| `ORACLE_RPC_URL` | devnet | where Pyth push feeds are read (localnet still reads devnet Pyth) |
| `BUILDER_KEYPAIR` | path to a local keypair file (gitignored) | market creator / resolver (devnet only). **Never commit this file.** |
| `ORACLE` | pyth | pyth, or mock (offline random walk) with `NETWORK=localnet` only |
| `ASSETS` | SOL | SOL / BTC / ETH are configured. Only SOL's devnet push feed has been observed to stay fresh; the keeper refuses a feed older than 120 s |
| `MARKET_DURATION_SECS` | 3600 | minimum market life (≥300). The durable runner may stretch this up to `MAX_DURATION_SECS` to fit `BUDGET_UNTIL` |
| `MARKETS_PER_ASSET` | 1 | open markets kept per asset (a short overlap is used when rolling) |
| `SEED_LIQUIDITY_USDC` | 50 | builder liquidity per market |
| `KEEPER_INTERVAL_SECS` | 30 | regular keeper loop interval (backs off up to 5 min when the RPC is unhealthy) |
| `FAST_POLL_SECS` | 2 | after expiry, how often the keeper re-reads the Pyth feed until it sees a post-expiry update |
| `MAX_RESOLVE_LAG_SECS` | 300 | if the first usable publish is later than this, the market is held, not settled |
| `ALLOW_LATE_RESOLVE` | unset | `1` settles a market held for a late publish anyway (the log row is marked `lateFlag`); only `1` or `0` is accepted. It does not override a name/end-time mismatch hold |
| `RPC_TIMEOUT_SECS` | 30 | time limit for each RPC request (fetching all of the keeper's markets gets twice this) |
| `TX_DEADLINE_SECS` | 120 | time limit for sending and confirming one transaction, and for one Pyth history lookup |
| `BUDGET_UNTIL` | `2026-12-15T21:00:00Z` in `scripts/keeper-devnet.sh` | stretch cadence so builder SOL lasts until this time |

Every keeper setting is range-checked at start and a bad value stops the keeper before it uses the network; allowed ranges are in [docs/RISK-CHECKS.md](docs/RISK-CHECKS.md).

Client web settings live in `web/.env.production` (RPC, mUSDC mint, faucet URL, keeper pubkey — no secrets).

## Oracle notes

- Pyth Hermes HTTP (`hermes.pyth.network/v2/updates/...`) now returns **401 without an API key**. AutoCall does not use it.
- Pyth **push-feed accounts** (Pyth Solana Receiver, shard 0) can be read over RPC with no API key. On devnet the SOL/USD account is updated at irregular intervals (in our two measured settlements the first update after expiry arrived 63 s and 18 s later). BTC and ETH were stale for hours to days when checked on 28 Nov 2026, on both devnet and mainnet.
- Alternatives for more assets (roadmap): Switchboard On-Demand (pull feeds, needs a crank transaction per update), or the `mock` source for offline demos.
- **Trust model (honest):** the pm-AMM program lets only a market's *authority* resolve it, and the authority here is the keeper's key. So settlement is **automated, not trustless**: the keeper reads Pyth over RPC and calls `resolveMarket`; nothing on-chain forces it to report the Pyth price faithfully, and a compromised or buggy keeper could settle wrongly.
- **What is and isn't verifiable (keeper-attested prices).** The price, confidence and publish time in `SETTLEMENTS.jsonl` and the proof docs are the keeper's own log. They **cannot be re-checked from chain state**: the `resolveMarket` transaction carries only the winning side and does not reference the Pyth account, the push-feed account is overwritten by later updates, and Pyth's historical APIs need a key. What a third party can check on-chain: who resolved (the keeper key), when the transaction landed, the strike and end time, and the outcome. A price could be cross-checked against Pyth historical prices (with an API key) or archived Pyth Receiver update transactions; we have not done that.
- **Settlement timing (what the keeper actually does).** The push-feed account only ever holds the *latest* posted update; earlier prices exist only in the update transactions posted to that account. From `endTs` the keeper polls the feed every 2 s (`src/keeper.ts`, `FAST_POLL_SECS`) and settles on the **first post-expiry update it observes** (`publishTime >= endTs`). Each log row records `lagSecs` (publish time minus expiry), `observeDelaySecs` and `promptObservation` (observed within 20 s of the update's publish time). A market whose first usable publish is **more than 300 s after expiry is held, not resolved** (`holds.jsonl`, log line `HOLD`; operator override `ALLOW_LATE_RESOLVE=1`, which marks the row `lateFlag`). A market held because the keeper itself looked too late is queued for recovery: the keeper reads the update transactions posted to the feed account around expiry, takes the first update published at or after expiry, and settles on it if that publish is within 300 s (resolution row `source: "pyth-history"` with `pythUpdateTx`, the transaction anyone can look up). If Pyth posted nothing usable in that window, the hold is final (`holds.jsonl` row `reason: "pyth-late"`). `npm run held:check` runs the same lookup read-only for every unresolved expired market. Settlement runs in its own loop, apart from market creation and reclaims, and every RPC request and transaction has a time limit (`RPC_TIMEOUT_SECS`, `TX_DEADLINE_SECS`), so one stuck call cannot delay it. A market held for good, or one whose feed stops publishing, stays unresolved and players' funds stay in it: there is no void or refund path. A price tie settles Lower ("above $X"). Rules and tests: `src/settle.ts`, `test/unit.test.ts`.
- **Settlement speed (measured, n = 2).** In the two settlements measured so far, the resolve transaction landed **68 s** and **29 s** after expiry (Pyth's next update arrived 63 s and 18 s after expiry; the keeper then ran on a 30 s loop). The keeper now polls every 2 s from expiry, so the delay should now be roughly Pyth's publish lag plus a few seconds; that has not been measured with the new loop yet.
- **Seed liquidity may not all come back.** The keeper reclaims its 50 mUSDC seed after settlement (`claimLpResiduals` then `claimWinnings`) and retries a failed reclaim on later passes (a market is only marked done when both steps succeeded or the program rejected them, e.g. nothing to claim). What comes back depends on trading: it was 50.310229 mUSDC from the LP claim in the documented test market (a later note in `docs/DEVNET-PROOF.md` counts 0.10 mUSDC of creator fees paid at swap time on top of that). Other markets may return more or less.
- Mitigations today: the keeper refuses stale feeds before opening a market, waits for a Pyth publish at or after expiry, holds markets whose publish is too late, and re-checks state before each retry so a settlement is never double-sent. Next step: an on-chain resolver program that reads the PriceUpdateV2 account itself and holds the resolution authority.
- **Retries and failure handling:** all RPC and transaction calls use exponential backoff with jitter (`src/retry.ts`, tested with `npm run test:retry` and `npm run test:unit`). Program errors are not retried. Creation is idempotent, so a retry after an ambiguous failure reuses the market it already opened instead of duplicating it. The whole keeper loop backs off (up to 5 min) when the RPC is unhealthy. With `NETWORK=devnet` the keeper checks the RPC's genesis hash at startup and refuses to run on any other cluster, and it writes `reclaimed.json` atomically (write to a temp file, then rename).

## Tests

```bash
npm run test:unit        # offline: Pyth decoding, market names, quote guards, settlement/hold rules, reclaim bookkeeping
npm run test:lifecycle   # ~6 min: real pm-AMM program on a local validator, drives the real keeper end to end (no devnet transactions)
npm run verify:proof     # read-only devnet check of every account/transaction cited in docs/DEVNET-PROOF.md
npm run test:retry       # unit tests for exponential backoff in src/retry.ts
npm run risk:report      # read-only devnet risk flags for the keeper's markets (docs/RISK-CHECKS.md)
npm run typecheck
```

The tests and an independent claims review were contributed by a second reviewer.

## GitHub Pages

The hosted demo is served at https://solwhalelabs.com/autocall/. The workflow `.github/workflows/pages.yml` can also build `web/` with `PAGES_BASE=/autocall/` (see `web/vite.config.ts`) and publish `web/dist`. Devnet settings for a Pages build live in `web/.env.production` (RPC, mUSDC mint, faucet URL, keeper pubkey — no secrets).

Pages is served from the **Deploy GitHub Pages** GitHub Actions workflow (Settings → Pages → Source: GitHub Actions). A push to `main` redeploys it. A 404 on assets usually means `PAGES_BASE` does not match the repo name — change it in `web/package.json` (`build:pages`) and in the workflow. Local equivalent: `cd web && npm run build:pages`.

The keeper is not part of the static site. It runs on a host with a builder keypair that is never committed. Setup notes, including a branch-based fallback that must **not** overwrite `docs/`, are in [pages.md](pages.md).

![First-visit intro on the local test network](docs/ui-intro.png)

## License and contact

MIT License — see [LICENSE](LICENSE). Copyright (c) 2026 SolWhale Labs. Source and issues: [github.com/solwhalelabs/autocall](https://github.com/solwhalelabs/autocall).

## Videos and submission draft

- Pitch script: `docs/PITCH-VIDEO-SCRIPT.md`. Technical script: `docs/TECHNICAL-WALKTHROUGH-SCRIPT.md`. Videos are silent screen captures with burned-in captions (no voice).
- Pitch video (~2 min 34 s): [docs/autocall-pitch.mp4](docs/autocall-pitch.mp4).
- Technical walkthrough (~2 min 42 s): [docs/autocall-technical.mp4](docs/autocall-technical.mp4).
- A filled-in draft of the hackathon form is in [SUBMISSION.md](SUBMISSION.md). **Nothing has been submitted.** The form opens 1 Dec 2026.

## Credits

pm-AMM engine, SDK, burner kit and helpers by Spark / PREDICT contributors (MIT). `web/src/burner.ts`, `web/src/useBurnerWallet.ts` and `*/pm-amm-helpers.ts` are adapted from predict-pm-amm.dev. Prices by Pyth Network.
