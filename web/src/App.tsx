import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { MarketAccount } from "@pm-amm/sdk";
import { NET } from "./config";
import { useBurnerWallet } from "./useBurnerWallet";
import { decodeName, humanQuestion, nameFromBytes, type CallSpec } from "./markets";
import { marketState, minOutput, quoteSwap } from "./pm-amm-helpers";
import { pythPrice } from "./oracle";
import { StatsPanel } from "./Stats";
import { canTrade } from "./wallet-status";

const FOCUS = (() => { try { return new URLSearchParams(location.search).get("market"); } catch { return null; } })();
const shareUrl = (pda: string) => `${location.origin}${location.pathname}?market=${pda}`;

interface Row {
  pda: PublicKey;
  acc: MarketAccount;
  spec: CallSpec;
  yes: number;
  no: number;
}

const NETLABEL = NET.name === "devnet" ? "Solana devnet" : "local test network";

const STAKES = [1, 5, 25]; // mUSDC
const POLL_MS = 15_000; // devnet RPC rate-limits: keep reads sparse

const fmtLeft = (s: number) => (s <= 0 ? "settling…" : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);

export function App() {
  const w = useBurnerWallet({ storageKey: `autocall-${NET.name}` });
  const [rows, setRows] = useState<Row[]>([]);
  const [spot, setSpot] = useState<Record<string, number>>({});
  const [stake, setStake] = useState(5);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    if (!w.client || document.hidden) return;
    // RPC account filter on the market authority (account bytes 8..40): the program has 1,700+ markets and growing
    const all: Awaited<ReturnType<typeof w.client.fetchAllMarkets>> = await (w.client as any).accounts.market.all([{ dataSize: 443 }, { memcmp: { offset: 8, bytes: NET.keeper.toBase58() } }]);
    const ours = all
      .filter((m) => m.account.authority.equals(NET.keeper))
      .map((m) => ({ pda: m.publicKey as PublicKey, acc: m.account as MarketAccount, spec: decodeName(nameFromBytes(m.account.name)) }))
      .filter((m): m is Omit<Row, "yes" | "no"> & { spec: CallSpec } => m.spec !== null)
      .sort((a, b) => b.acc.endTs.toNumber() - a.acc.endTs.toNumber())
      .slice(0, 12);
    // shared link: make sure the linked market is shown (first), even if it is older than the newest 12
    if (FOCUS && !ours.some((m) => m.pda.toBase58() === FOCUS)) {
      try {
        const pda = new PublicKey(FOCUS);
        const acc = await w.client.fetchMarket(pda);
        const spec = acc ? decodeName(nameFromBytes(acc.name)) : null;
        if (acc && spec && acc.authority.equals(NET.keeper)) ours.unshift({ pda, acc: acc as MarketAccount, spec } as (typeof ours)[number]);
      } catch { /* bad link: ignore */ }
    }
    ours.sort((a, b) => (b.pda.toBase58() === FOCUS ? 1 : 0) - (a.pda.toBase58() === FOCUS ? 1 : 0));
    // positions: one batched read for all YES/NO token accounts
    const atas = w.publicKey
      ? ours.flatMap((m) => [getAssociatedTokenAddressSync(m.acc.yesMint, w.publicKey!), getAssociatedTokenAddressSync(m.acc.noMint, w.publicKey!)])
      : [];
    const infos = atas.length ? await w.connection.getMultipleParsedAccounts(atas) : { value: [] };
    const amt = (i: number) => {
      const a = infos.value[i] as any;
      return a?.data?.parsed?.info?.tokenAmount?.uiAmount ?? 0;
    };
    setRows(ours.map((m, i) => ({ ...m, yes: amt(2 * i), no: amt(2 * i + 1) })));
    const assets = [...new Set(ours.map((m) => m.spec.asset))];
    const px: Record<string, number> = {};
    for (const a of assets) {
      const p = await pythPrice(a);
      if (p) px[a] = p.price;
    }
    setSpot(px);
  }, [w.client, w.connection, w.publicKey]);

  useEffect(() => {
    load().catch((e) => setMsg(String(e)));
    const t = setInterval(() => load().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const trade = async (r: Row, side: "yes" | "no") => {
    if (!w.client) return;
    if (!canTrade(w.balances)) { setMsg("This wallet needs devnet SOL for the network fee before it can trade. See the notice above."); return; }
    setBusy(r.pda.toBase58() + side);
    setMsg(null);
    try {
      const dir = side === "yes" ? "usdcToYes" : "usdcToNo";
      const fresh = (await w.client.fetchMarket(r.pda))!;
      const q = quoteSwap(fresh, dir, stake * 1_000_000);
      await w.client.send.swap(r.pda, dir, stake * 1_000_000, minOutput(q));
      setMsg(`Done: ${(q.out / 1e6).toFixed(2)} ${side === "yes" ? "Higher" : "Lower"} tokens for ${stake} mUSDC. Each pays 1 mUSDC if you're right when the timer ends.`);
      await Promise.all([w.refresh(), load()]);
    } catch (e) {
      setMsg(`Trade failed: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      setBusy(null);
    }
  };

  const claim = async (r: Row) => {
    if (!w.client) return;
    setBusy(r.pda.toBase58() + "claim");
    try {
      await w.client.send.claimWinnings(r.pda);
      setMsg("Winnings claimed.");
      await Promise.all([w.refresh(), load()]);
    } catch (e) {
      setMsg(`Claim failed: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
    <main className="wrap">
      <header>
        <span className="badge-demo">Demo, test money only · {NETLABEL}</span>
        <div className="wallet">
          {w.status === "ready" && w.balances ? (
            <>Test wallet {w.publicKey?.toBase58().slice(0, 4)}…{w.publicKey?.toBase58().slice(-4)} · <b>{w.balances.usdc.toFixed(2)} mUSDC</b> · {w.balances.sol.toFixed(3)} SOL</>
          ) : w.status === "error" ? (
            <span className="err">Wallet funding failed: {w.error}</span>
          ) : (
            <>Setting up your test wallet (takes a few seconds)…</>
          )}
        </div>
        <div className="stakes">
          Stake:{" "}
          {STAKES.map((s) => (
            <button key={s} className={s === stake ? "on" : ""} onClick={() => setStake(s)}>{s} mUSDC</button>
          ))}
        </div>
      </header>
      {w.balances && w.balances.sol < 0.006 && w.publicKey && (
        <div className="msg">
          <b>Your test wallet needs a little devnet SOL for network fees</b> (about 0.01 SOL covers many trades). The play-money faucet only sends mUSDC right now, so
          copy your address, paste it into <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com</a> (choose Devnet; it asks for a quick human check, because the Solana devnet RPC no longer hands out airdrops), then reload this page.
          <div><code>{w.publicKey.toBase58()}</code>{" "}<button onClick={() => navigator.clipboard?.writeText(w.publicKey!.toBase58())}>Copy address</button></div>
        </div>
      )}
      {FOCUS && <div className="msg">Shared market. <a href={location.pathname}>See all markets</a></div>}
      {msg && <div className="msg">{msg}</div>}
      <StatsPanel />
      <section className="grid">
        {rows.length === 0 && <p>{w.status === "ready" ? "No open markets right now. The keeper opens a fresh one every couple of hours and settles each from Pyth when it ends; this page refreshes by itself." : "Loading markets…"}</p>}
        {rows.map((r) => {
          const st = marketState(r.acc, now);
          const left = r.acc.endTs.toNumber() - now;
          const live = !r.acc.resolved && left > 0;
          const s = spot[r.spec.asset];
          const k = r.pda.toBase58();
          return (
            <article key={k} className={(live ? "card live" : "card") + (k === FOCUS ? " focus" : "")}>
              <h2>{humanQuestion(r.spec)}<button className="link share" onClick={() => { navigator.clipboard?.writeText(shareUrl(k)); setMsg("Link to this market copied."); }}>Share</button></h2>
              <div className="row">
                <span>Pyth now: {s ? `$${s.toFixed(r.spec.strike >= 1000 ? 0 : 3)}` : "…"}</span>
                <span>{r.acc.resolved ? `Settled: ${st.winner === "yes" ? "Higher" : "Lower"} won` : fmtLeft(left)}</span>
              </div>
              <div className="bar"><div style={{ width: `${(st.price * 100).toFixed(1)}%` }} /></div>
              <div className="row"><span>Higher {(st.price * 100).toFixed(1)}%</span><span>Lower {((1 - st.price) * 100).toFixed(1)}%</span></div>
              {live && (
                <div className="actions">
                  <button className="yes" disabled={!!busy || w.status !== "ready" || !canTrade(w.balances)} title={canTrade(w.balances) ? undefined : "Needs devnet SOL for the network fee"} onClick={() => trade(r, "yes")}>{busy === k + "yes" ? "…" : `Higher · ${stake}`}</button>
                  <button className="no" disabled={!!busy || w.status !== "ready" || !canTrade(w.balances)} title={canTrade(w.balances) ? undefined : "Needs devnet SOL for the network fee"} onClick={() => trade(r, "no")}>{busy === k + "no" ? "…" : `Lower · ${stake}`}</button>
                </div>
              )}
              {(r.yes > 0 || r.no > 0) && (
                <div className="pos">
                  You hold {r.yes > 0 && `${r.yes.toFixed(2)} Higher `}{r.no > 0 && `${r.no.toFixed(2)} Lower`}
                  {r.acc.resolved && ((st.winner === "yes" && r.yes > 0) || (st.winner === "no" && r.no > 0)) && (
                    <button disabled={!!busy} onClick={() => claim(r)}>Claim</button>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </section>
    </main>
    </>
  );
}
