# Contributing to AutoCall

Thanks for helping. AutoCall is a devnet app: a keeper opens short-dated SOL price markets on the pm-AMM program and settles them from Pyth, and a small web app lets anyone look at them. Changes are easiest to review when they are small and come with a test.

## Ground rules

- Devnet and localnet only, with test tokens. Mainnet is rejected in `src/config.ts` and stays that way.
- No keys, seed phrases, keypair files or keyed RPC URLs in commits, tests, fixtures or logs. `.gitignore` covers `.env`, `keys/` and `state/`. `scripts/secret-scan.py` checks the published proof files, and `test/secret-scan.test.ts` covers it.
- Keep claims in the docs to what the on-chain data and `SETTLEMENTS.jsonl` show. Settlement is automated by the keeper key, not trustless; say so where it matters.
- If you change keeper behaviour, update `docs/ARCHITECTURE.md` or `docs/RISK-CHECKS.md` in the same pull request.

## Set up

Needs Node 22 or newer. Nothing here needs a wallet or a key.

```bash
git clone https://github.com/solwhalelabs/autocall.git
cd autocall
npm ci
cd web && npm ci && cd ..
```

## Run the checks

These are the same checks that run in CI (`.github/workflows/ci.yml`). They are offline and take about ten seconds:

```bash
npm run typecheck
npm test
```

If you change the web app, also build it:

```bash
cd web && npm run build
```

`npm run test:lifecycle` runs a full open, trade, settle and claim cycle against a local validator. It needs the Solana CLI; see the Localnet part of the Quick start in the README. It is not part of CI.

`npm run -s price` reads the Pyth devnet prices over RPC and is a quick way to check that your setup works.

## Where things are

- `src/` is the keeper: `keeper.ts` (main loop), `settle.ts`, `oracle.ts` and `pyth-validate.ts` (price reading and checks), `watcher.ts` (settlement at expiry), `risk.ts`, `env.ts` (range-checked settings).
- `web/src/` is the Vite and React app.
- `test/` uses Node's test runner through `tsx`. New test files must be added to the `test:unit` list in `package.json`.
- `scripts/` holds the CLI helpers (`price.ts`, `held-markets.ts`, `stats.ts`).

## Pull request checklist

- [ ] The change is small and does one thing.
- [ ] `npm run typecheck` and `npm test` pass.
- [ ] `cd web && npm run build` passes if you touched `web/`.
- [ ] New behaviour has a test. Bug fixes have a test that failed before the fix.
- [ ] No keys, seed phrases, `.env` files or RPC URLs with keys.
- [ ] Docs are updated if behaviour, settings or limits changed.
- [ ] Nothing in the change points at mainnet.

## Reporting a problem

Open an issue with what you ran, what you expected and what happened. For a security concern, email hello@solwhalelabs.com instead of opening an issue.

Good first issues are labelled `good first issue`.
