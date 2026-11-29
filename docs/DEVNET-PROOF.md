# Devnet proof run (28 Nov 2026)

Everything below is on **Solana devnet** (test tokens, no value). Cluster-pinned Solscan links.

Signatures were re-checked on 28 Nov 2026 (Asia/Nicosia) against the Solana devnet RPC `https://api.devnet.solana.com` using read-only `getSignatureStatuses` and `getTransaction` (jsonParsed, `maxSupportedTransactionVersion: 0`). No keys were used. Every signature below was **finalized** with `err: null`.

- pm-AMM program: [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet) (executable account, BPF loader)
- Keeper / market authority: [`C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg`](https://solscan.io/account/C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg?cluster=devnet)
- Oracle: Pyth SOL/USD push feed [`7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`](https://solscan.io/account/7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE?cluster=devnet) (owner: Pyth Solana Receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`; read over RPC, no API key)

> **Keeper-attested prices.** The Pyth prices and publish times quoted below come from the keeper's own log (`state/devnet/resolutions.jsonl`, published as `SETTLEMENTS.jsonl`). The `ResolveMarket` transaction carries only the winning side and does not reference the Pyth account, and the push-feed account has since been overwritten, so these numbers can't be re-checked from chain state. What the chain does show: who resolved (the keeper key), when, and the outcome. Settlement landed 68 s and 29 s after expiry in the two markets below. Those two settles ran while the keeper was still on a 30 s loop; it now polls every 2 s from expiry.

## Round trip: open → trade → settle from Pyth → claim

Market [`D1sEa1H52ctzSsuzzJs4agnmWJFMnnH7hwxrkhLrxP9p`](https://solscan.io/account/D1sEa1H52ctzSsuzzJs4agnmWJFMnnH7hwxrkhLrxP9p?cluster=devnet): **"Will SOL be above $70.87 at 09:52 UTC?"**

On-chain market name: `AC SOL>70.87 @1795859551` (endTs 2026-11-28T09:52:31Z). The market was opened by the keeper at 09:42:33Z, so it ran for 598 s (~10 minutes). This is a short test market; the durable runner's default minimum length is one hour, stretched if needed to fit the SOL budget. The create path is the same `createMarket` instruction the keeper uses (`initialPriceBps: 5000` and a 50 mUSDC seed in `src/keeper.ts`). The open transaction does not include the Pyth feed account, so the strike of $70.87 is checked against the encoded name, not as a historical Pyth tick retrieved independently.

| Step | What the chain shows | Transaction |
|---|---|---|
| Market opened | Signer = keeper. Logs: `InitializeMarket`, `DepositLiquidity`. 50 mUSDC moved from the keeper (1,000 → 950) into the market vault. Cost **0.03538216 SOL**. | [5vXef7zt…](https://solscan.io/tx/5vXef7ztPGA41vR3u7x4QRzQ23tS3xHvYcBq2Ndmn3VhGJbo5oPGZdxLj1aKqwEQ5M61BWiFGg7Ruj4E6HmVMeNq?cluster=devnet) |
| Fresh burner funded by the pm-AMM faucet (mUSDC) | Faucet authority minted **1,000 mUSDC** to burner [`35TnRioN…`](https://solscan.io/account/35TnRioNLxujwdu5V7tp3pZDGpabRnWF3ZUfacNH8bY3?cluster=devnet) (a team test wallet). This transaction does not transfer SOL to the burner. | [47XCGBtT…](https://solscan.io/tx/47XCGBtTZDhzKUBUXxfaShJuupBs1byk9pnbV74mFyAd6abPqnHmKonXHgGPnf5oMSGokQwtTN6anvDeunwLYNqo?cluster=devnet) |
| Burner buys **Higher**, 5 mUSDC | `Swap`. Burner mUSDC 1,000 → 995. Received **9.489769** Higher tokens. First-trade SOL cost **0.00298188 SOL** (two associated token accounts). Fee on the USDC leg is 2% (0.05 + 0.05 mUSDC). | [BavrxKgS…](https://solscan.io/tx/BavrxKgSkppRCX9USKHP5UJGJtcStRYPrJLNQCXXRdJTUsxTvKGNRRjD5q5Q453j5NvrxKsRGGJRZn5iGYfYKp3?cluster=devnet) |
| Burner buys **Lower**, 5 mUSDC | `Swap`. Burner mUSDC 995 → 990. Received **10.107179** Lower tokens. Fee only 5,000 lamports (accounts already exist). | [5KB7VKFg…](https://solscan.io/tx/5KB7VKFgZMGe4PcLcb9BbDd4ZRd3QoYxdw7mUo1miKeHEk1tZSWcL2LAkxfP2Vtu6xyJ4bE8w1MrexKNHPabAL8b?cluster=devnet) |
| **Keeper settled the market** | Signer = keeper (the market authority). Log: `Instruction: ResolveMarket` and `Market 70656459275714 resolved: winning_side=Yes` (Higher won). Block time 2026-11-28T09:53:39Z, **68 s after endTs**. The Pyth feed account is **not** a key in this transaction; on-chain you can check the resolved side and the authority signer, not the Pyth tick. | [3FimoVug…](https://solscan.io/tx/3FimoVugGYtTR2chVwVAkMPkd6eqfQsttZPtgjsysPDL2WqDY52itPoA5XuV2jjVyG2LQ7514Z9YgaERmhWpHrME?cluster=devnet) |
| Burner **claimed** the winning side | `ClaimWinnings`. Burner received **9.489769 mUSDC** (the Higher token amount); Lower tokens were closed. | [553CEaDs…](https://solscan.io/tx/553CEaDsjctfi5yZXeP9dfYvhuh8umy6ULM1qKMTAfo5UF7TpfnsRNeELeNQtWfZkqCHk3ihCLYpRMuQR2xNC592?cluster=devnet) |
| Builder reclaims seed liquidity (the keeper now does this automatically) | `ClaimLpResiduals` then `ClaimWinnings`. Builder mUSDC rose by **50.310229** (900.1 → 950.410229; the 900.1 balance already reflected a 50 mUSDC seed on a later market). Net SOL for resolve + reclaim ≈ **0.000015 SOL**. | [5j39Jyz…](https://solscan.io/tx/5j39JyzMzcp15f2DLANkwxvSNgR3fbHPbYyjg2nvudQujSray8rSjcx9MRdN4pnj21WbZtCQdZbUmVnjXzXpexaX?cluster=devnet), [3qarzwMi…](https://solscan.io/tx/3qarzwMiNEpQjB4Cm6TeeBT6UqK6HicKwSPcz7ZF6hWpJcm3DTXAJmdoVX1vDdTPGTZasrWEgJzeYmUdEZQsPpcF?cluster=devnet) |

Settlement record (the keeper's own log, published in [`SETTLEMENTS.jsonl`](../SETTLEMENTS.jsonl); originally written to `state/devnet/resolutions.jsonl`): feed `7UVimffx…`, price 70.9557269, conf 0.0170, publishTime 1795859614 (2026-11-28T09:53:34Z), endTs 1795859551, lag 63 s, outcome Higher. **These price fields are the keeper's own log.** `ResolveMarket` records only the winning side, not the Pyth account or price. The live PriceUpdateV2 account is overwritten every few seconds, and Hermes history needs an API key, so the tick cannot be re-derived from on-chain state. On-chain you can check `winning_side=Yes` and that the market authority signed the resolve transaction, which landed 68 s after endTs. At the time of these two settlements the keeper was on a 30 s loop; it now polls every 2 s from expiry. A later settle on another market landed 29 s after expiry. The logged 70.9557 is consistent with Higher winning (70.9557 > 70.87), but that consistency is not an on-chain proof of the tick.

## Hosted UI path

The built web app (same `web/.env.production` as GitHub Pages) was opened in headless Chrome: it created a burner, listed a live keeper market, and a tap on **Higher · 5** bought **9.500142** Higher tokens (documented as 9.50): [dCWgqjgb…](https://solscan.io/tx/dCWgqjgbBbraC3NsDLNHUMqodd8Xmm5enA92UqKzFnJ26YzvTqoTaeJw1jDu3E8bcnqbuFCTpK8J5nwJuSQKMSj?cluster=devnet) (market [`59XQtEcS…`](https://solscan.io/account/59XQtEcSjS3qrsq1BbEK9Qe2jfWZbQC5ZWp2WMQk4fbw?cluster=devnet), on-chain name `AC SOL>70.87 @1795866458`, created by the keeper). The swap is signed by team test wallet [`Dahbdhwy…`](https://solscan.io/account/DahbdhwyPRqxomygtoGoaC3gLtXHGFHzXi2F63vxf9sV?cluster=devnet), spends 5 mUSDC, and costs 0.00298188 SOL.

The in-browser UI used for the claim below was the hosted app as it stood on 28 Nov 2026. As of 29 Nov 2026 (Asia/Nicosia) no hosted URL serves the app; run it locally (see the README Quick start).


## Hosted UI claim (same market, after Pyth settlement)

Market [`59XQtEcSjS3qrsq1BbEK9Qe2jfWZbQC5ZWp2WMQk4fbw`](https://solscan.io/account/59XQtEcSjS3qrsq1BbEK9Qe2jfWZbQC5ZWp2WMQk4fbw?cluster=devnet): **"Will SOL be above $70.87 at 11:47 UTC?"** (2-hour keeper market). It expired at 11:47:39 UTC (13:47:39 Asia/Nicosia). The keeper settled it from Pyth 18 s later: spot 70.8660 < strike 70.87, so **Lower** won.

| Step | Transaction |
|---|---|
| **Keeper settled** (keeper's log of the Pyth price: 70.8660 ± 0.0172, published 18 s after expiry; resolve tx landed 29 s after expiry) → Lower won | [NM2nDZrJ…](https://solscan.io/tx/NM2nDZrJCLaxMyZAtmRtdGd1UmmUb5Y9hpxtLXoR4C4Edsp7tp9M3iDsaSChpyN8vRHNvxdDspWVduu58cCg5A8?cluster=devnet) |
| Builder reclaims seed liquidity | [57HND5v8…](https://solscan.io/tx/57HND5v8JzDTBTCbc6ctQgoQ8aPmVtF3tAfvCcmEEZo9s4pPKv4MGvEQ8m1NxU8ZJZXf7jCC3BYDvjUiJLFSmGGG?cluster=devnet) |
| Hosted UI **Claim** (headless Chrome on the live Pages app, burner [`GJLJHbzH…`](https://solscan.io/account/GJLJHbzHX8tjsxomKeANpnfGxMm6ahxSK6W46VaMqucY?cluster=devnet)): winning Lower tokens paid **20.674316 mUSDC**; losing Higher tokens were burned in the same transaction | [2cU8YEuy…](https://solscan.io/tx/2cU8YEuyZmWG9f8qAqGBFp8Wpfusv759RqqTJVhxN2ARD9TED42mtxPuyscad74yMENjyjwsbABUw4stbHLsbVyM?cluster=devnet) |

The claim was a real `ClaimWinnings` on devnet, clicked in the hosted UI at 11:48:47 UTC (13:48:47 Asia/Nicosia). This burner had bought both sides in earlier UI tests (8.962996 Higher, 20.674316 Lower).

Settlement record (also in `SETTLEMENTS.jsonl`): feed `7UVimffx…`, price 70.86600457, conf 0.0172, publishTime 1795866477, endTs 1795866459, lag 18 s.

## Costs measured (this run)

- One market (account rent for market, YES/NO mints, vault, metadata, plus fee): **0.03538216 SOL** (≈ 0.0354 SOL).
- Resolve + reclaim, net: **≈ 0.000015 SOL** (about 0.00002 SOL).
- Seed liquidity: 50 mUSDC per market. In this one market **50.310229 mUSDC** was returned after settlement from the LP claim (slightly above the seed). Counting 0.10 mUSDC of creator fees paid at swap time on top of that gives the 50.41 mUSDC figure used in an earlier draft. How much comes back depends on trading and should not be assumed to be a full return.
- A player's first trade (creates two token accounts): **0.00298188 SOL** (≈ 0.003 SOL).

## How to re-check a signature

```bash
# Replace SIG with a full signature from the table.
curl -s https://api.devnet.solana.com -H 'Content-Type: application/json' -d '{
  "jsonrpc":"2.0","id":1,"method":"getTransaction",
  "params":["SIG",{"encoding":"jsonParsed","maxSupportedTransactionVersion":0,"commitment":"confirmed"}]
}'
```

Look at `meta.err` (should be null), `meta.logMessages` (instruction names), token balance changes, and `transaction.message.accountKeys`. Do not send any key or signed transaction.
