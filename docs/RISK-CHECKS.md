# Risk checks

AutoCall settles its markets with a keeper key, not with an on-chain oracle read (see the README, "Oracle notes"). The checks below make the main ways a market can go wrong visible. They are read-only: they flag, they never change a market, and a market with no flags can still settle wrongly if the keeper key is compromised or buggy.

Rules: `src/risk.ts` (pure functions, no RPC, no keys). Tests: `test/risk.test.ts`. Report: `npm run risk:report`.

## What is flagged

| Code | Severity | When | Why it matters |
|---|---|---|---|
| `name-unparsed` | high | The on-chain name is not an `AC <ASSET>><strike> @<time>` name | The question, strike and settle time cannot be shown or checked |
| `name-endts-mismatch` | high | The settle time in the name and the on-chain `endTs` differ by more than 60 s | Players read the question from the name, but the market settles at `endTs`. Measured skew on 119 devnet markets of the keeper: 0 to 3 s |
| `resolution-pending` | info | Expired, unresolved, at most 300 s past expiry | Normal: the keeper is waiting for the first Pyth publish at or after expiry |
| `resolution-overdue` | warn | Expired and still unresolved more than 300 s later | The keeper holds publishes later than 300 s, or it is not running. Player funds stay in the market and there is no refund path |
| `oracle-unavailable` | warn | The Pyth account could not be read or failed validation (`src/pyth-validate.ts`) | Nothing to settle against |
| `oracle-stale` | warn | Open market, latest Pyth publish older than 120 s | The market may not settle on time |
| `oracle-future` | high | Publish time more than 60 s ahead of the local clock | Clock skew or a bad account |
| `oracle-wide-confidence` | warn | Pyth confidence wider than 1% of the price | A close call could go either way inside the confidence band (the validator rejects above 5%) |
| `odds-invalid` | high | Implied YES price outside [0, 1] or not a number | Bad account data or a math error |
| `odds-extreme` | info | YES below 2% or above 98% with more than 600 s left | Unusual pricing this early; worth a look |
| `odds-disagree-oracle` | warn | Inside 600 s of expiry, spot is 1% or more past the strike, yet the market prices the losing side at 75% or more | The pool and the oracle tell different stories; a player could act on stale odds |
| `thin-liquidity` | warn | Buying YES with 10 mUSDC moves the average price by more than 5% (fee excluded) | Large slippage for players. Markets seeded with 50 mUSDC are expected to hit this |

Limits are the `DEFAULT_LIMITS` in `src/risk.ts`; every check takes overrides. The keeper itself acts on one of them: it **holds** (does not resolve) a market whose name and `endTs` disagree by more than 60 s, writes a `holds.jsonl` row with `reason: "name-endts-mismatch"`, and `ALLOW_LATE_RESOLVE=1` does not override this. Late-publish holds now carry `reason: "late-publish"`.

## Held and overdue markets

A `late-publish` hold means the keeper's first look at the feed after expiry came more than `MAX_RESOLVE_LAG_SECS` late, so the price it saw was late. That says nothing yet about Pyth. The keeper queues such a market and, two per pass, reads the update transactions posted to the feed account around expiry (`src/pyth-history.ts`):

- an update published at or after expiry and within the limit was posted: the keeper settles on the earliest such publish, the same rule as live settlement, and writes a resolution row with `source: "pyth-history"` and the update transaction (`pythUpdateTx`);
- nothing usable was posted in that window: the hold is final, with a `holds.jsonl` row `reason: "pyth-late"`;
- the history could not be read: it tries again on later passes, up to 5 times, then leaves the market held until the next restart.

`npm run held:check` (`scripts/held-markets.ts`) runs the same lookup read-only for every unresolved expired market of an authority (`--authority`, `--json`) and prints the side each would settle on. It sends nothing and refuses a non-devnet RPC.

Why markets were held on devnet (3 Dec 2026): the keeper ran settlement inside the same loop as market creation and reclaims, and its RPC calls and transaction confirmations had no time limit. When devnet stalled, the loop stalled with it and first looked at some markets 5 to 58 minutes after expiry. `held:check` found a posted Pyth update 0 to 25 s after expiry for all 20 held markets. Settlement now runs in its own loop (`src/watcher.ts`), every RPC request and transaction has a time limit (`src/deadline.ts`), and the keeper logs `slow pass` (over 60 s) and `late check` (first look more than 30 s after expiry).

The odds checks are heuristics, not a pricing model: they compare the pool price with where spot sits against the strike.

## Running the report

```bash
npm run risk:report                                   # keeper address from web/.env.production
npm run risk:report -- --authority <address> --resolved 5
npm run risk:report -- --json                         # machine-readable
npm run risk:report -- --fail-on high                 # exit code 2 if any market has a high flag
```

It lists every unresolved market of that authority plus the latest resolved ones (`--resolved`, default 3), reads the Pyth feed once per asset through the same validator the keeper uses, and prints the flags. It sends no transactions, needs no keypair, and refuses any RPC whose genesis hash is not devnet. `RPC_URL` overrides the default devnet RPC.

### First run (3 Dec 2026, 14:14 Asia/Nicosia)

Against the keeper address in `web/.env.production`: 119 markets found, 21 unresolved. 20 of those were `resolution-overdue` (expired between about 4 hours and 4.7 days earlier). One open market was `thin-liquidity` (7.06% for a 10 mUSDC buy). No name, oracle or odds flags. The overdue markets are a real open issue for the running keeper; this change only makes them visible.

## Keeper settings are checked at start

`src/env.ts` parses every keeper setting strictly. A value that is not a number in range (for example `KEEPER_INTERVAL_SECS=30s`) stops the keeper before it uses the network, instead of turning into `NaN` and quietly switching a check off. `ALLOW_LATE_RESOLVE` accepts only `1` or `0`. `ORACLE=mock` (a random walk for offline demos) is refused unless `NETWORK=localnet`, so a devnet market cannot be settled against made-up prices.

| Variable | Default | Allowed |
|---|---|---|
| `ASSETS` | `SOL` | comma list of SOL, BTC, ETH; no repeats |
| `MARKET_DURATION_SECS` | 3600 | integer 300 to 604800 (the program's minimum is 300) |
| `MARKETS_PER_ASSET` | 1 | integer 1 to 10 |
| `SEED_LIQUIDITY_USDC` | 50 | 1 to 10000 |
| `KEEPER_INTERVAL_SECS` | 30 | integer 1 to 3600 |
| `ORACLE` | `pyth` | `pyth`, or `mock` on localnet only |
| `MAX_RESOLVE_LAG_SECS` | 300 | integer 1 to 86400 |
| `ALLOW_LATE_RESOLVE` | off | `1` or `0` |
| `FAST_POLL_SECS` | 2 | integer 1 to 60 |
| `RPC_TIMEOUT_SECS` | 30 | integer 5 to 300 |
| `TX_DEADLINE_SECS` | 120 | integer 30 to 900 |
| `MAX_DURATION_SECS` | 14400 | integer 300 to 604800 |
| `ROLL_OVERLAP_SECS` | 300 | integer 0 to 86400 |
| `COST_PER_MARKET_SOL` | 0.0354 | 0.001 to 1 |
| `RESERVE_SOL` | 0.25 | 0 to 100 |
| `BUDGET_UNTIL` | unset | empty, or an ISO time such as `2026-12-08T21:00:00Z` |
