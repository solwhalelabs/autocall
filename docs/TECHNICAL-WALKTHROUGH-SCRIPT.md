# Technical walkthrough script (~3 min, screen capture + burned-in captions, no voice)

Target: under the hackathon's 5-minute limit. Code slides are rendered from the real files in this repo at record time (no mock-ups); the keeper log slide is the real log of the running keeper.

| # | Scene | File shown | Caption |
|---|---|---|---|
| 1 | Architecture (23 s) | diagram card | AutoCall is a keeper, a static web app and the existing pm-AMM program. No server in between. Keeper reads Pyth over plain RPC, opens and resolves markets, logs every settlement. Web: no backend, the market spec lives in the on-chain market name. Static web app (hosted demo at https://solwhalelabs.com/autocall/, or run it locally), keeper on one always-on box. |
| 2 | Settlement (25 s) | `src/settle.ts` | From expiry the keeper polls Pyth and settles on the first post-expiry update it sees, compared to the strike. / A publish more than 300 s late is held, not settled. Retries re-check market state first, so a settlement is never sent twice. |
| 3 | Oracle (21 s) | `src/oracle.ts` | Prices come from Pyth's on-chain PriceUpdateV2 account. Readable over any RPC, no API key. / Pyth's HTTP API now needs a key, so this is the dependable path on devnet. |
| 4 | Market naming (19 s) | `src/markets.ts` | The question, strike and settle time are encoded in the market name, e.g. "AC SOL>70.87 @1795866458". / The front end lists markets by reading accounts: no database, no API. |
| 5 | SOL budget + seed reclaim (21 s) | `src/keeper.ts` | Each market costs about 0.035 devnet SOL in rent, so the keeper stretches market length to fit its balance. / The seed liquidity is reclaimed after each settlement and failed reclaims are retried; what comes back depends on trading. |
| 6 | Running keeper (13 s) | `logs/keeper-devnet.log` | The keeper runs under nohup with a supervisor that restarts it. This is its real log. |
| 7 | One-tap trade (14 s) | `web/src/App.tsx` | A trade quotes the pm-AMM curve with the 2% fee, then sends one swap signed by the burner wallet. |
| 8 | Stats pipeline (14 s) | `scripts/stats.ts` | Stats are rebuilt from on-chain transactions plus the settlement log, then published as stats.json and SETTLEMENTS.jsonl. |
| 9 | Trust model + next (18 s) | card | Automated, not trustless: the pm-AMM only lets a market's authority resolve it, and that is the keeper key. Every settlement is logged with feed, price and time, but that log is the keeper's own record and can't be re-checked from chain state. Next: an on-chain resolver program that reads the Pyth account itself and holds the authority; more assets when their Pyth feeds are fresh; share cards; Telegram mini-app. |
