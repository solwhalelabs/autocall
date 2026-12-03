# Changelog

All times are Asia/Nicosia (UTC+2).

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
