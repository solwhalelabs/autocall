# AutoCall v0.1.0

**Devnet only; 0 external users.** Test tokens, no value. Mainnet is unsupported.

This is the first tagged release of AutoCall, a prediction-market app on Solana built on the third-party pm-AMM program. A keeper opens short-dated "Will SOL be above $X at HH:MM UTC?" markets and, after expiry, reads the Pyth SOL/USD price over RPC and settles the market. Settlement is automated, not trustless: the keeper key is the market authority.

## What is real in this release

- Network: Solana devnet only.
- Documented settlements: **2**, counted from [SETTLEMENTS.jsonl](../SETTLEMENTS.jsonl) (do not treat the live keeper log as the published count until it is refreshed into that file).
- External users / external trades / external volume: **0 / 0 / 0** (team test wallets only; see [web/public/stats.json](../web/public/stats.json)).
- Headline evidence: `npm run verify:proof` (read-only check of every transaction and account cited in the proof against the Solana devnet RPC). A real `ResolveMarket` line from a 28 Nov 2026 run (Asia/Nicosia):

```
TX {"sig":"3FimoVug","found":true,"slot":527188896,"blockTime":1795859619,"utc":"2026-11-28T09:53:39.000Z","err":null,"signers":["C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg"],"invokesPmAmm":true,"touchesPythFeed":false,"accountsIncl":["D1sEa1H5"],"ixNames":["ResolveMarket"],"feeSol":0.000005,"solDeltaSigner0":-0.000005}
```

The resolve transaction invokes pm-AMM and does not reference the Pyth feed account (`touchesPythFeed: false`). On-chain you can check the resolved side and the authority signer, not the historical Pyth tick.

## Known limits of the web app

- The in-browser test wallet receives mUSDC from the pm-AMM faucet, but not SOL (that faucet only sends SOL during events). A new visitor needs about 0.01 devnet SOL for network fees from a web faucet such as faucet.solana.com, which asks for a human check, before the first trade. The page shows the wallet address and the link, and the Higher and Lower buttons stay disabled until the wallet can pay the fee.
- There is no external-wallet connection (no Phantom or Wallet Standard); the wallet is a throwaway key kept in the browser's local storage. It must never hold real funds.
- The stats panel is a static snapshot (`web/public/stats.json`) refreshed by `scripts/publish-proof.sh`; it can lag the live keeper.

## Links

- Source / run locally: [https://github.com/solwhalelabs/autocall](https://github.com/solwhalelabs/autocall) (no hosted demo at the moment; see the README Quick start)
- Devnet proof: [DEVNET-PROOF.md](DEVNET-PROOF.md)
- Pitch video (~2 min 34 s): [autocall-pitch.mp4](autocall-pitch.mp4)
- Technical walkthrough (~2 min 42 s): [autocall-technical.mp4](autocall-technical.mp4)
- Settlement log: [SETTLEMENTS.jsonl](../SETTLEMENTS.jsonl)
- Stats snapshot: [web/public/stats.json](../web/public/stats.json)

The `v0.1.0` tag is applied after review. This file is the draft release notes; it does not itself create the tag.
