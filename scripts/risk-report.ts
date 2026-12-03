// Read-only risk report for one keeper's AutoCall markets on devnet. Sends nothing, needs no keypair.
//
//   npm run risk:report                          # keeper key from web/.env.production (VITE_KEEPER)
//   npm run risk:report -- --authority <pubkey> --resolved 5 --json
//   npm run risk:report -- --fail-on high        # exit 2 if any market has a flag of that severity or worse
//
// Rules live in src/risk.ts (see docs/RISK-CHECKS.md). RPC_URL overrides the devnet RPC; the script refuses any RPC whose
// genesis hash is not devnet.
import fs from "fs";
import path from "path";
import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient, MarketAccount } from "@pm-amm/sdk";
import { PROGRAM_ID } from "../src/config";
import { nameFromBytes, decodeName } from "../src/markets";
import { makeSource, PricePoint } from "../src/oracle";
import { assessMarket, viewFromAccount, worstSeverity, RiskFlag, Severity } from "../src/risk";
import { withRetry } from "../src/retry";

const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MUSDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const MARKET_ACCOUNT_SIZE = 443;
const root = path.resolve(__dirname, "..");

export interface Args { authority?: string; resolved: number; json: boolean; failOn?: Severity }

export function parseArgs(argv: string[]): Args {
  const a: Args = { resolved: 3, json: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith("--")) throw new Error(`${k} needs a value`); return v; };
    if (k === "--authority") a.authority = val();
    else if (k === "--resolved") { const v = val(); if (!/^[0-9]{1,3}$/.test(v)) throw new Error(`--resolved must be 0-999, got ${v}`); a.resolved = Number(v); }
    else if (k === "--json") a.json = true;
    else if (k === "--fail-on") { const v = val(); if (v !== "high" && v !== "warn" && v !== "info") throw new Error(`--fail-on must be high, warn or info, got ${v}`); a.failOn = v; }
    else throw new Error(`unknown option ${k}`);
  }
  if (a.authority !== undefined) {
    try { new PublicKey(a.authority); } catch { throw new Error(`--authority is not a valid public key: ${a.authority}`); }
  }
  return a;
}

/** The keeper public key the web app is built with (an on-chain address, not a secret). */
function defaultAuthority(): string {
  const f = path.join(root, "web", ".env.production");
  const m = fs.existsSync(f) ? /^VITE_KEEPER=([1-9A-HJ-NP-Za-km-z]{32,44})\s*$/m.exec(fs.readFileSync(f, "utf8")) : null;
  if (!m) throw new Error("no --authority given and no VITE_KEEPER in web/.env.production");
  return m[1];
}

const RANK: Record<Severity | "none", number> = { high: 0, warn: 1, info: 2, none: 3 };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const authority = new PublicKey(args.authority ?? defaultAuthority());
  const rpc = process.env.RPC_URL ?? "https://api.devnet.solana.com";
  const conn = new Connection(rpc, "confirmed");
  const genesis = await withRetry(() => conn.getGenesisHash(), { label: "genesis hash", log: () => {} });
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`refusing to run: RPC genesis hash ${genesis} is not devnet`);

  const client = PmAmmClient.readOnly(conn, PROGRAM_ID, MUSDC);
  const all = (await withRetry(() => (client as any).accounts.market.all([{ dataSize: MARKET_ACCOUNT_SIZE }, { memcmp: { offset: 8, bytes: authority.toBase58() } }]), { label: "markets", log: () => {} })) as { publicKey: PublicKey; account: MarketAccount }[];
  const byEnd = all.sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber());
  const picked = [...byEnd.filter((m) => !m.account.resolved), ...byEnd.filter((m) => m.account.resolved).slice(0, args.resolved)];

  const prices = makeSource("pyth", rpc);
  const oracle = new Map<string, PricePoint | null>();
  const oracleErr = new Map<string, string>();
  const now = Math.floor(Date.now() / 1000);
  const rows: { market: string; name: string; endTs: number; resolved: boolean; yesPrice: number; worst: Severity | "none"; flags: RiskFlag[] }[] = [];
  for (const m of picked) {
    const name = nameFromBytes(m.account.name as unknown as number[]);
    const asset = decodeName(name)?.asset;
    if (asset && !oracle.has(asset)) {
      try { oracle.set(asset, await prices.latest(asset)); } catch (e) { oracle.set(asset, null); oracleErr.set(asset, (e as Error).message); }
    }
    const view = viewFromAccount(name, m.account, now);
    const flags = assessMarket(view, asset ? oracle.get(asset) ?? null : null, now);
    rows.push({ market: m.publicKey.toBase58(), name, endTs: view.endTs, resolved: view.resolved, yesPrice: Number(view.yesPrice.toFixed(4)), worst: worstSeverity(flags), flags });
  }

  const summary = { rpc: new URL(rpc).host, authority: authority.toBase58(), checkedAt: new Date(now * 1000).toISOString(), marketsFound: all.length, marketsChecked: rows.length,
    oracle: Object.fromEntries([...oracle].map(([k, v]) => [k, v ? { price: v.price, conf: v.conf, publishTime: v.publishTime, ageSecs: now - v.publishTime } : { error: oracleErr.get(k) }])) };
  if (args.json) console.log(JSON.stringify({ ...summary, markets: rows }, null, 2));
  else {
    console.log(`risk report · ${summary.authority} · ${summary.marketsChecked}/${summary.marketsFound} markets · ${summary.checkedAt}`);
    for (const [k, v] of Object.entries(summary.oracle)) console.log(`  oracle ${k}: ${JSON.stringify(v)}`);
    for (const r of rows) {
      console.log(`${r.worst.toUpperCase().padEnd(4)} ${r.market} "${r.name}" ${r.resolved ? "resolved" : r.endTs <= now ? "expired, unresolved" : `open, YES ${(r.yesPrice * 100).toFixed(1)}%`}`);
      for (const f of r.flags) console.log(`     - [${f.severity}] ${f.code}: ${f.message}`);
    }
  }
  if (args.failOn && rows.some((r) => RANK[r.worst] <= RANK[args.failOn!])) process.exit(2);
}

if (require.main === module) main().catch((e) => { console.error((e as Error).message); process.exit(1); });
