# Changelog

All times are Asia/Nicosia (UTC+2).

## Unreleased: no live-feed re-hold after recovery (4 Dec 2026)

In the same hackathon window, after the 4 Dec restart of the devnet keeper.

### Fixed

- After a market was recovered (or was already resolved on chain), the settlement watcher could still read the now-late live feed and write another `late-publish` hold. That happened after each of the 23 recoveries on 4 Dec: the market stayed resolved on chain, but an extra row was appended to `holds.jsonl`. The keeper now drops a settled market from the watch list and skips live-feed settlement for it. Two tests: one reproduces the re-hold, one checks the fix.

### Changed

- `.env.example` lists `RPC_TIMEOUT_SECS` (default 30) and `TX_DEADLINE_SECS` (default 120).
- The comment on `src/deadline.ts` now describes settlement as its own loop, not as the only loop the keeper runs.

### Found

- On 4 Dec 2026 the running keeper was updated and restarted. It recovered the 20 markets held at the 15:02 check on 3 Dec, plus 3 more that expired later on 3 Dec (23 in total). `npm run held:check` then listed 0 expired unresolved markets.

## Unreleased: held-market recovery (3 Dec 2026)

In the same hackathon window. Why 20 devnet markets were held and never resolved, and the fix. Devnet and localnet only; no on-chain program change.

### Found

- The keeper ran settlement in the same loop as market creation and reclaims, and its RPC requests and transaction confirmations had no time limit. When devnet stalled, the whole loop stalled, so it first looked at some markets 5 to 58 minutes after expiry. The hold rule then compared that late price with expiry and held the market, and the hold had no way out except `ALLOW_LATE_RESOLVE=1`, which settles on the late price. A read of the Pyth update transactions found a posted update 0 to 25 s after expiry for all 20 held markets: Pyth was on time, the keeper was not.

### Added

- `src/pyth-history.ts`: reads the `update_price_feed` transactions posted to a Pyth feed account and finds the first update published at or after a given time (`found`, `late` or `unavailable`). Tested on a real devnet transaction and a fake chain (8 tests). (`5c2f433`, 3 Dec 14:50)
- `npm run held:check` (`scripts/held-markets.ts`): read-only list of an authority's unresolved expired markets, with the posted update each would settle on and its side. (`5c2f433`)
- `src/deadline.ts`: time limits for every keeper RPC request (`RPC_TIMEOUT_SECS`, default 30 s) and transaction (`TX_DEADLINE_SECS`, default 120 s), 3 tests against a silent local server. (`a754b9f`, 3 Dec 14:51)
- `src/watcher.ts`: settlement in its own loop, apart from creation and reclaims, one attempt at a time per market, backoff after errors. The keeper logs `slow pass` (over 60 s) and `late check` (first look more than 30 s after expiry). 4 tests. (`7d00209`, 3 Dec 14:53)
- Recovery of markets held for a late first look: the keeper settles them on the first posted update within `MAX_RESOLVE_LAG_SECS` of expiry (`source: "pyth-history"` with the update transaction), makes the hold final (`reason: "pyth-late"`) when Pyth posted nothing usable, and retries up to 5 times when the history cannot be read. Pure rule `recoveryDecision` in `src/settle.ts` with 3 tests. (`403b539`, 3 Dec 15:01)

### Changed

- A feed with no posted history reads as `unavailable`, not `late`, so it never makes a hold final. (`403b539`)
- README, `docs/RISK-CHECKS.md` and `docs/ARCHITECTURE.md` describe the watcher, time limits, recovery and `held:check`.

### Since this section

- The 20 held devnet markets (and 3 more that expired later on 3 Dec) were recovered on 4 Dec 2026 after the keeper was updated to this code and restarted. See the 4 Dec section above.

### Tests

- Unit tests: 106, all passing. Localnet lifecycle: 11 of 11 passing on `403b539`, including a held market being queued for recovery and kept held when no history exists.

## Unreleased: risk checks (from 3 Dec 2026)

Work done during the Solana "Perps and Prediction Markets" hackathon window, which opened on 1 Dec 2026 at 15:30. Only changes made in that window are listed here. Each line names its commit. Devnet and localnet only, as before.

### Added

- `src/risk.ts`: read-only risk flags per market: name/end-time mismatch, overdue resolution, missing, stale, future or wide-confidence oracle prices, invalid or extreme odds, odds that contradict the oracle near expiry, and thin liquidity (price impact of a 10 mUSDC buy). Pure functions with 13 offline tests in `test/risk.test.ts`. (`8d41aff`, 3 Dec 14:13)
- `npm run risk:report` (`scripts/risk-report.ts`): read-only devnet report of one keeper's markets with those flags, as text or `--json`, with `--fail-on` for an exit code. Sends nothing, needs no keypair, refuses a non-devnet RPC. Its argument parsing has one more test in `test/risk.test.ts`. (`0cc0fdc`, 3 Dec 14:14)
- `src/env.ts`: strict parsing of every keeper setting, with 8 tests in `test/env-config.test.ts`. A value that is not a number in range now stops the keeper before it uses the network instead of becoming `NaN` and quietly switching a check off (a `NaN` `MAX_RESOLVE_LAG_SECS` would never hold a late price). (`c010e36`, 3 Dec 14:11)
- `docs/RISK-CHECKS.md`: every flag with its severity and limit, how to run the report, the allowed range of each setting, and the first devnet run. README limits, config table and test list link to it. (`b7fbd45`, 3 Dec 14:24)
- This changelog.

### Changed

- `ORACLE=mock` is refused unless `NETWORK=localnet`, and `ALLOW_LATE_RESOLVE` accepts only `1` or `0`. (`c010e36`)
- The keeper holds a market whose name settle time and on-chain `endTs` differ by more than 60 s, instead of resolving it; `ALLOW_LATE_RESOLVE` does not override this. Rows in `holds.jsonl` now carry a `reason` (`name-endts-mismatch` or `late-publish`). (`85e2411`, 3 Dec 14:23)
- The name/end-time tolerance in the report is 60 s (first written as 180 s): the measured skew across 119 devnet markets of the keeper was 0 to 3 s. (`0cc0fdc`)
- `MARKET_DURATION_SECS` and `MAX_DURATION_SECS` below 300 s fail at start, matching the program's 300 s minimum, instead of failing at `createMarket`. (`52428c9`, 3 Dec 14:23)

### Found

- The first `risk:report` run (3 Dec 14:14) against the keeper address in `web/.env.production` listed 119 markets, 21 unresolved. 20 of them were expired and overdue by about 4 hours to 4.7 days. This change makes them visible; it does not resolve them.

### Tests

- Unit tests: 65 at v0.1.0, 88 now, all passing. Localnet lifecycle: 11 of 11 passing on `85e2411`.

## v0.1.0 (29 Nov 2026), pre-existing base

Commit `df98df9`, tagged `v0.1.0`. Built before the hackathon window opened and not part of the entry's in-window work: the keeper that opens and settles SOL markets on devnet, the web app, Pyth account validation, retry and backoff, the localnet lifecycle test and the devnet proof. See [docs/RELEASE-v0.1.0.md](docs/RELEASE-v0.1.0.md).
