# Pitch video script (~2 min, screen capture + burned-in captions, no voice)

Target: under the hackathon's 3-minute limit. Recorded on 28 Nov 2026 against the Pages site as it stood that day, with headless Chrome + ffmpeg; captions are drawn on the page, so they are burned into the video. The hosted demo is now at https://solwhalelabs.com/autocall/ (devnet); you can also run the web app locally (see the README Quick start).
Tone: plain and honest. Test money, devnet, automated-not-trustless. No claims about users we don't have.

| # | Scene | On screen | Caption / text |
|---|---|---|---|
| 1 | Title (8 s) | Title card | **AutoCall. Call the price. Settled automatically from Pyth.** One-tap SOL price calls on pm-AMM markets that open and settle when the Pyth feed is on time. On Solana devnet, test tokens only. |
| 2 | Problem (13 s) | Card | Short-term price markets need a person at every step: someone creates and seeds each market; someone decides the outcome by hand (pm-AMM resolution is admin-only, no oracle); so "Will SOL be above $X in two hours?" never gets built. *A keeper opens the markets and settles them from the Pyth price.* |
| 3 | The app (30 s) | Live site, fresh burner wallet | Open the link. A test wallet is created in your browser: no extension, no sign-up. / A short intro explains it: pick Higher or Lower, the market settles itself, winners claim. / Each card is one question: will SOL be above $X at HH:MM UTC? The strike is the live Pyth price when the market opened. / The odds bar is the pm-AMM price. There is liquidity at every price from the first tap. |
| 4 | One-tap trade (28 s) | Click **Higher · 5** | One tap: Higher for 5 test mUSDC. No pop-ups, the burner wallet signs. / Done on-chain. The position shows up and the odds bar moves with the trade. / Every market has a share link that opens it directly. |
| 5 | Settle + claim (~30 s) | Hosted UI on a settled market, click **Claim** | When the clock hits zero the keeper reads the Pyth price over RPC and settles the market itself, with no human in the loop. / Winners claim in one tap. / Claimed: the winning tokens paid out 1 test mUSDC each, straight to the burner wallet. |
| 6 | Proof (14 s) | `SETTLEMENTS.jsonl` row | Every settlement is logged in SETTLEMENTS.jsonl: Pyth feed, price, publish time, lag, and the settlement transaction. / On-chain you can check only the resolved side and the signer. The price is the keeper's own log in SETTLEMENTS.jsonl, so this is automated, not trustless. |
| 7 | Stats (12 s) | Stats panel + leaderboard | Live stats come from on-chain data: markets opened and settled, trades, volume, settle lag. / Plus a P&L leaderboard. Our own test wallets are tagged "team" and never counted as users. |
| 8 | Close (14 s) | Card | **Why the pm-AMM:** price-vs-strike markets are the Gaussian case it was designed for; a market is liquid the moment it opens; the √(T−t) liquidity decay suits short markets run back to back. **Honest limits:** devnet only; settlement is automated, not trustless (the keeper key is the market authority). Links to the repo and to local-run instructions in the README. |

Rebuild: `videos/tooling/scenes.js` records each scene to `videos/scenes/*.mp4`; `videos/tooling/assemble.sh` joins them.
