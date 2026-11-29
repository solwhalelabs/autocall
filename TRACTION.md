# AutoCall — traction plan (for the hosted demo)

Status: **the demo is hosted; outreach is still plan and drafts only. Nothing has been posted or sent.** Every post or message below needs the repo owner's explicit OK for the exact text and account before it goes out.

Source: https://github.com/solwhalelabs/autocall (no hosted demo at the moment; run the web app locally — see the README Quick start).

## Why traction matters here
The pm-AMM sponsor track says traction is "the biggest weight", judged on real on-chain numbers: users, trades, volume, fees. The main track's criteria aren't published, but people actually using a running demo would likely count there too.

## Ground rules (non-negotiable)
- **Real users only.** No self-trading, no scripts or extra wallets that trade to inflate numbers, no paying people to click. The CLI player (`npm run smoke`) is for testing on localnet only and is never pointed at the hosted demo. `scripts/e2e-devnet.ts`, headless UI checks and demo-video burners use wallets listed as "team" in `scripts/stats.ts` and are not counted as users.
- Always say it's **test money on devnet**. No promises of rewards, airdrops or prizes we can't deliver.
- Don't spam. One post per channel, answer replies, respect each community's rules.
- Devnet only. No mainnet, no real funds.

## What we can measure (honest numbers for the submission)
The keeper writes `state/markets.jsonl` and `state/resolutions.jsonl`. `scripts/stats.ts` (done; output in the app's stats panel, `web/public/stats.json` and `SETTLEMENTS.jsonl`) scans pm-AMM swap transactions on our markets and reports:
- distinct wallets that traded (excluding the builder/keeper wallet; our own test wallets are listed in `TEAM_WALLETS` in the script and shown separately as "team")
- number of trades, volume in mUSDC, fees generated (2% of USDC leg)
- markets created / settled, settlement lag (median, max)

Publish the numbers plus the script so judges can reproduce them from the chain. Refresh with `npx tsx scripts/stats.ts` (and `bash scripts/publish-proof.sh` when it is time to commit) before submission.

### Snapshot (committed `web/public/stats.json`, generated 2026-11-28T12:14:32.783Z / 14:14 Asia/Nicosia)

| Metric | Value |
|---|---|
| Markets opened / settled / open | 3 / 2 / 1 |
| Trades | 7 |
| Volume | 35 mUSDC |
| Fees | 0.7 mUSDC |
| Unique wallets | 4, all team |
| External wallets, trades, volume | **0, 0, 0** |
| Claims | 2 |
| Median / max settle lag (Pyth publish time minus expiry) | 40.5 s / 63 s |

A read-only RPC listing at 13:44 Asia/Nicosia the same day also found three markets for the keeper, matching the earlier opened count. The values are unchanged from the 13:49 snapshot; the file was regenerated at 14:14. Do not treat the file as a live counter after that. Present small honest numbers; do not inflate them.

## Plan
**Before launch — mostly done**
1. Live URL (GitHub Pages) with burner wallets so a first-time visitor can trade within ~10 s, if they have a little devnet SOL for fees. Phone testing is still worth doing before asking people to try it.
2. Per-market share links (done: `?market=<market address>`) and Open Graph tags (done; an image is still to do) so links look good when pasted.
3. Run the keeper continuously through 15 Dec on devnet. The durable runner (`scripts/keeper-devnet.sh`) stretches market length to fit the SOL budget until `BUDGET_UNTIL` (default 15 Dec 23:00 Asia/Nicosia). The original idea of "1-hour SOL markets plus a few 15-minute ones at peak hours" is still a possible cadence if the builder wallet is topped up; today the runner may open fewer, longer markets so the SOL lasts (on 28 Nov 2026, successive expiries were about two hours apart).
4. Confirm the devnet faucet (Spark's, 1,000 mUSDC/hr/wallet) still funds new burner wallets under load. If it's rate-limited, the app already shows the error. As of the 28 Nov 2026 UI copy, the faucet may only send mUSDC (no SOL), and the app then points at faucet.solana.com.

**Launch window (target: as soon as the demo is stable, ideally 2–3 Dec Nicosia, to leave 5 days of data)**
1. **Hackathon page / the organisers' channels.** The page links Spark's Telegram (t.me/sparkdotfun/4496) for pm-AMM questions and OrbitFlare's Discord. Read the rules first; post the demo link only where self-promotion is welcome. (Needs approval: this is contacting a third party.)
2. **Solana community.** The Solana Discord/Tech Discord and the Solana subreddit: check for a hackathon, showcase or "built on Solana" channel and follow its rules. One post each.
3. **X.** One post from an account the repo owner approves, tagging @Predict_PM_AMM and the hackathon account. Short video/GIF of one-tap trading + a settlement. Draft below.
4. **Prediction-market and Solana-dev communities** (e.g. pm-AMM / Spark builders, other hackathon participants): trade each other's demos. Offer to try theirs.
5. **Direct invites.** The repo owner can send the link to friends who'd try it. This is the highest-quality traffic we can get. Ask each to trade on at least two markets and say what confused them.

**During the week**
- Check the stats daily; fix whatever blocks first-trade (funding errors, confusing copy). A "what happened" box after each settlement (Pyth price at expiry vs strike) is still a useful addition.
- The leaderboard by P&L over burner wallets is in the app (wallets are abbreviated; team wallets are labelled). An opt-in nickname is still to do.
- Post one results update mid-week with real numbers.

**Submission (by 8 Dec 23:00 Asia/Nicosia; aim for 7 Dec)**
- README with live URL, repo, stats script and output, settlement log — see `SUBMISSION.md`.
- Technical walkthrough and pitch videos are in the repo (`docs/autocall-technical.mp4`, `docs/autocall-pitch.mp4`).
- Pick the "Best use of pm-AMM" sponsor track.

## Draft copy (not posted)

**X post (draft)**
> Built AutoCall for the @solana perps & prediction markets hackathon: bet Higher/Lower on where SOL will be at the top of the hour. Markets open and settle automatically from Pyth, on @Predict_PM_AMM's pm-AMM. No wallet needed, one tap, devnet test money.
> Try it: clone https://github.com/solwhalelabs/autocall and run the web app locally (README Quick start). There is no hosted demo at the moment.
> Tell me what breaks 👇

**Reply / follow-up (draft)**
> Each market settles itself: the keeper reads Pyth after expiry and logs the price + time it used. That log is the keeper's own record, not something you can re-check from chain state, so it's automated, not trustless; next step is an on-chain resolver that verifies the oracle account.

**Discord / Telegram post (draft)**
> Hi all, sharing a hackathon project in case anyone wants to try it: AutoCall, short SOL price markets on the pm-AMM (devnet, test tokens only). It makes a throwaway wallet in your browser, so there's nothing to install. Would love feedback on first-trade friction. Source: https://github.com/solwhalelabs/autocall — run the web app locally (README Quick start); there is no hosted demo at the moment. Happy to try yours too.

**Ask to friends (draft)**
> Can you spend two minutes on this? It's a test-token prediction market I'm building for a hackathon. Clone https://github.com/solwhalelabs/autocall, run the web app locally (README Quick start), tap Higher or Lower on two markets, and tell me anything that confused you. There is no hosted demo at the moment.

## Risks
- Devnet SOL for the keeper is limited (~0.04 SOL per market). Plan cadence around what we can fund.
- Devnet RPC rate limits can make the app feel broken under load. Fallback: an optional `RPC_URL` endpoint, if needed.
- Few users is likely; present small honest numbers and the quality of feedback rather than inflated ones. As of the 28 Nov 2026 snapshot, external wallets are zero.
- Players without devnet SOL cannot trade even if mUSDC arrives from the faucet.
