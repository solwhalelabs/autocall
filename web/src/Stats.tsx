import { useEffect, useState } from "react";

interface Stats {
  generatedAt: string;
  markets: { opened: number; settled: number; open: number };
  trades: number;
  volumeMusdc: number;
  feesMusdc: number;
  uniqueWallets: number;
  externalWallets: number;
  teamTestWallets: number;
  externalTrades: number;
  externalVolumeMusdc: number;
  medianSettleLagSecs: number | null;
  leaderboard: { wallet: string; pnl: number; volume: number; trades: number; markets: number; team: boolean }[];
}

const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 1 ? "just now" : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/** Small stats + leaderboard panel. Reads stats.json, published by scripts/stats.ts (on-chain data + the keeper's settlement log). */
export function StatsPanel() {
  const [s, setS] = useState<Stats | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}stats.json`, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).then(setS).catch(() => {});
  }, []);
  if (!s) return null;
  const tile = (k: string, v: string) => (
    <div className="tile"><b>{v}</b><span>{k}</span></div>
  );
  return (
    <section className="stats">
      <div className="tiles">
        {tile("markets opened", String(s.markets.opened))}
        {tile("settled", String(s.markets.settled))}
        {tile("trades", String(s.trades))}
        {tile("volume (mUSDC)", s.volumeMusdc.toLocaleString("en-US", { maximumFractionDigits: 0 }))}
        {tile("wallets", `${s.externalWallets} + ${s.teamTestWallets} team`)}
        {tile("median Pyth lag after expiry", s.medianSettleLagSecs == null ? "–" : `${s.medianSettleLagSecs}s`)}
      </div>
      <div className="fine">
        On-chain devnet data, {ago(s.generatedAt)}. "team" = our own test wallets, never counted as users.{" "}
        <button className="link" onClick={() => setOpen(!open)}>{open ? "Hide leaderboard" : "Show leaderboard"}</button>{" · "}
        <a href={`${import.meta.env.BASE_URL}SETTLEMENTS.jsonl`} target="_blank" rel="noreferrer">settlement log (keeper-attested)</a>
      </div>
      {open && (
        <table className="lb">
          <thead><tr><th>#</th><th>Wallet</th><th>P&amp;L (mUSDC)</th><th>Volume</th><th>Trades</th></tr></thead>
          <tbody>
            {s.leaderboard.slice(0, 10).map((r, i) => (
              <tr key={r.wallet}>
                <td>{i + 1}</td>
                <td><a href={`https://solscan.io/account/${r.wallet}?cluster=devnet`} target="_blank" rel="noreferrer">{short(r.wallet)}</a>{r.team ? " (team)" : ""}</td>
                <td className={r.pnl >= 0 ? "up" : "down"}>{r.pnl >= 0 ? "+" : ""}{r.pnl.toFixed(2)}</td>
                <td>{r.volume.toFixed(0)}</td>
                <td>{r.trades}</td>
              </tr>
            ))}
            {s.leaderboard.length === 0 && <tr><td colSpan={5}>No trades yet.</td></tr>}
          </tbody>
        </table>
      )}
    </section>
  );
}
