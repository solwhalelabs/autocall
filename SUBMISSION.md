# AutoCall: hackathon submission (submitted 4 Dec 2026)

Hackathon: **Perps and Prediction Markets** (Solana Foundation, hackathons.solana.com). Opens 1 Dec 2026 15:30 Asia/Nicosia; submissions close 8 Dec 2026 23:00 Asia/Nicosia.
The submission form was not open when this was drafted (it says "Not yet open for submissions"). The field list below follows the platform's "How it works → What to submit" page (GitHub repo, live demo, pitch video, technical video, team members, sponsor tracks) plus the usual name and description fields. Re-check against the real form on 1 Dec. Claim wording was checked against the repo, `SETTLEMENTS.jsonl`, and the Solana devnet RPC on 28 Nov 2026 (Asia/Nicosia).

## Project name
AutoCall

## Tagline (one line)
Call the price. Settled automatically from Pyth.

## Short description (~280 characters)
One-tap SOL price calls on Solana: "Will SOL be above $X at HH:MM UTC?" A keeper opens pm-AMM markets around the clock and settles each one automatically using the Pyth price. Burner wallets mean no extension and no sign-up. Live on devnet with a published, keeper-attested settlement log.

## Long description
**The problem.** Short-term price markets need a person at every step. Someone creates and seeds each market, and someone decides the outcome by hand: the pm-AMM's resolution is admin-only, with no oracle. So a market like "Will SOL be above $71 in two hours?" rarely gets built.

**What AutoCall does.** A keeper keeps a short-dated SOL price market open (one at a time, with a short overlap when the next one starts). It sets the strike from the live Pyth price, seeds the pm-AMM with liquidity, and when the market ends the keeper reads the Pyth SOL/USD price account over RPC (in the keeper process, not inside a transaction) and sends the resolve transaction with the winning side, signed by the keeper key. Every settlement is written to the published log (`SETTLEMENTS.jsonl`) with the feed, price, confidence, publish time, lag and the settlement transaction. That log is the keeper's own record: it can't be re-checked from chain state. Players use a web app with a burner wallet created in the browser: tap Higher or Lower, watch the odds move, and claim after settlement.

**How it works.**
- Markets: pm-AMM binary markets (program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`). The question, strike and settle time are encoded in the on-chain market name, so the web app needs no backend.
- Oracle: Pyth SOL/USD push-feed account, read over plain RPC (no API key; Pyth's HTTP API now requires one).
- Keeper (`src/keeper.ts`, rules in `src/settle.ts`): opens markets; from expiry polls Pyth every 2 s and settles on the first post-expiry update it observes; holds (does not settle) a market whose first usable publish is over 300 s late; never double-sends a settlement; reclaims the seed liquidity and retries failed reclaims; stretches market length to fit its SOL budget.
- Web (`web/`, Vite + React on GitHub Pages): burner wallet, pm-AMM quotes with the 2% fee (within about 0.005% of the on-chain result in tests), one-tap trade, positions, claim, share links per market, live stats and a P&L leaderboard.
- Settlement log and stats: `SETTLEMENTS.jsonl`, `web/public/stats.json` (rebuilt by `scripts/stats.ts` from on-chain transactions), and `docs/DEVNET-PROOF.md` with a full open → trade → settle → claim round trip.

**Honest limits.** Devnet and test tokens only. Settlement is automated but not trustless: the pm-AMM lets only a market's authority resolve it, and the authority is the keeper key. The prices in our log are keeper-attested: the resolve transaction carries only the side and doesn't reference the Pyth account, so a price can't be re-checked from chain state. Settlement lands shortly after expiry; the two settlements measured so far took 29 s and 68 s, both on the old 30 s keeper loop (the keeper now polls from expiry, so the delay should now be mainly how soon Pyth's push feed next updates, which is irregular). A market whose first usable Pyth publish is over 300 s late is held, not settled, and a stalled feed leaves funds in that market (no void path). Seed liquidity is reclaimed after settlement but how much comes back depends on trading. A new wallet is funded with test mUSDC only; trades need ~0.003 devnet SOL, which the pm-AMM faucet drips only during events. The next step is an on-chain resolver program that reads the Pyth account itself and holds the authority. Only the SOL feed is fresh on devnet; BTC and ETH feeds were stale.

## Links
| Field | Value |
|---|---|
| GitHub repo | https://github.com/solwhalelabs/autocall (open, MIT) |
| Live demo | https://solwhalelabs.com/autocall/ (devnet only, test tokens). It can also be run locally from https://github.com/solwhalelabs/autocall (see README Quick start). |
| Pitch video (≤3 min) | [`docs/autocall-pitch.mp4`](https://github.com/solwhalelabs/autocall/blob/main/docs/autocall-pitch.mp4) (~2 min 34 s, in the repo) |
| Technical video (≤5 min) | [`docs/autocall-technical.mp4`](https://github.com/solwhalelabs/autocall/blob/main/docs/autocall-technical.mp4) (~2 min 42 s, in the repo) |
| Settlement log (keeper-attested) | https://github.com/solwhalelabs/autocall/blob/main/SETTLEMENTS.jsonl |
| Stats (machine-readable) | https://github.com/solwhalelabs/autocall/blob/main/web/public/stats.json |
| Example round trip | https://github.com/solwhalelabs/autocall/blob/main/docs/DEVNET-PROOF.md |
| Architecture | https://github.com/solwhalelabs/autocall/blob/main/docs/ARCHITECTURE.md |
| pm-AMM program (devnet) | https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet |
| Keeper / market authority | https://solscan.io/account/C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg?cluster=devnet |

## Team members
Builder: SolWhale Labs (github.com/solwhalelabs, owner of the repo). Team-member field: platform username solwhalelabs (display name SolWhale Labs, profile https://hackathons.solana.com/u/solwhalelabs). Confirm it matches the signed-in submitting account on the day.

## Sponsor tracks (pick up to 3)
1. **Best use of the pm-AMM by PREDICT Spark** ($1,000 investment + Backable support): yes, the pm-AMM is the core of the product, not a side feature or a mock. Working open repo and demo.
2. OrbitFlare Free RPC: not a competing track ("nothing to judge here"). We are not entering this track and do not claim OrbitFlare usage as a judging point.
The main track ($50k / $30k / $20k) needs no selection.

## Answers for the pm-AMM track's judging criteria
- **Traction.** Numbers below are on-chain and reproducible with `npx tsx scripts/stats.ts` (run 28 Nov 2026 14:14 Asia/Nicosia; `generatedAt` 2026-11-28T12:14:32.783Z). Devnet test tokens only. 3 markets opened, 2 settled, 1 still open; 7 trades, 35 mUSDC volume, 0.7 mUSDC in fees; 4 unique wallets, all team test wallets, 0 external users; 2 claims; median settle lag 40.5 s, max 63 s. [REFRESH on submission day from stats.json, and say plainly what they are.]
- **Why the pm-AMM.** Price-vs-strike markets are the Gaussian case the pm-AMM was designed for: price = Φ((spot−strike)/σ√(T−t)). The dynamic pm-AMM's √(T−t) liquidity decay keeps LP losses uniform up to expiry, so the same engine runs short markets back to back. An order book needs market makers for every new strike, LMSR's loss bound doesn't track time decay, and a constant-product AMM misprices near-certain outcomes. A pm-AMM market is liquid the moment it opens.
- **Narrative.** Prediction markets on prices people already watch, with settlement done by an automated keeper instead of by hand (trusting the keeper key for now, not trustless), and a first trade in seconds with no wallet extension or sign-up.
- **Depth of integration.** createMarket, swap with fee-aware quotes, resolveMarket, claimWinnings, claimLpResiduals and fetchMarket accounts via `@pm-amm/sdk`; the web app reads markets with RPC account filters (no backend) and re-implements the program's quote maths in the browser (within about 0.005% of the on-chain result in our tests).
- **Product today.** Works end to end on devnet: markets open and settle without manual steps when the Pyth feed is on time (a market whose first post-expiry publish is over 300 s late is held for an operator), burner-wallet trading, claim, share links, stats and leaderboard. Hosted demo at https://solwhalelabs.com/autocall/ (devnet); it can also be run locally from the repo (README Quick start). See `docs/DEVNET-PROOF.md`.
- **Standalone potential.** Recurring short markets on any asset with a fresh Pyth feed, plus an on-chain resolver, would make it a self-running prediction-market venue. That resolver is roadmap, not built.

## Open items before submitting
- Pitch and technical videos are in the repo (`docs/autocall-pitch.mp4`, `docs/autocall-technical.mp4`). If the form needs a URL other than the GitHub file link, a copy still needs hosting somewhere (not done).
- Refresh traction numbers; run `bash scripts/publish-proof.sh --push` first so the repo's `SETTLEMENTS.jsonl` and `stats.json` are current.
- Players need a little devnet SOL for fees; the pm-AMM faucet only drips SOL during events. Check on 1 Dec whether it does, otherwise judges' fresh wallets can't trade (the app shows how to get SOL).
- Keeper SOL: top up (faucet.solana.com allows another request after about 19:40 Nicosia on 28 Nov) and restart the keeper with `bash scripts/keeper-devnet.sh restart`.
- Exact time-zone check of the deadline (the hackathon page says 8 Dec 23:00 Nicosia).
- Re-check this draft against the live form on 1 Dec.
