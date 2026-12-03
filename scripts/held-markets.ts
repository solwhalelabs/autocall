// Read-only: for every expired, unresolved market of one keeper on devnet, find the first posted Pyth update at or after
// expiry from on-chain history (src/pyth-history.ts) and show how the market would settle. Sends nothing, needs no keypair.
//
//   npm run held:check                         # keeper address from web/.env.production (VITE_KEEPER)
//   npm run held:check -- --authority <address> --json
import fs from "fs";
import path from "path";
import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient, MarketAccount } from "@pm-amm/sdk";
import { PROGRAM_ID, PYTH_FEEDS } from "../src/config";
import { decodeName, nameFromBytes } from "../src/markets";
import { PYTH_FEED_IDS } from "../src/pyth-validate";
import { findSettlementUpdate, jsonRpc } from "../src/pyth-history";
import { decideSettlement, MAX_RESOLVE_LAG_SECS } from "../src/settle";

const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MUSDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const root = path.resolve(__dirname, "..");

function defaultAuthority(): string {
  const f = path.join(root, "web", ".env.production");
  const m = fs.existsSync(f) ? /^VITE_KEEPER=([1-9A-HJ-NP-Za-km-z]{32,44})\s*$/m.exec(fs.readFileSync(f, "utf8")) : null;
  if (!m) throw new Error("no --authority given and no VITE_KEEPER in web/.env.production");
  return m[1];
}

async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  const ai = argv.indexOf("--authority");
  if (ai >= 0 && !argv[ai + 1]) throw new Error("--authority needs a value");
  const authority = new PublicKey(ai >= 0 ? argv[ai + 1] : defaultAuthority());
  for (const a of argv) if (a.startsWith("--") && !["--json", "--authority"].includes(a)) throw new Error(`unknown option ${a}`);
  const url = process.env.RPC_URL ?? "https://api.devnet.solana.com";
  const rpc = jsonRpc(url);
  if ((await rpc("getGenesisHash", [])) !== DEVNET_GENESIS_HASH) throw new Error("refusing to run: RPC is not devnet");

  const client = PmAmmClient.readOnly(new Connection(url, "confirmed"), PROGRAM_ID, MUSDC);
  const all = (await (client as any).accounts.market.all([{ dataSize: 443 }, { memcmp: { offset: 8, bytes: authority.toBase58() } }])) as { publicKey: PublicKey; account: MarketAccount }[];
  const now = Math.floor(Date.now() / 1000);
  const held = all.filter((m) => !m.account.resolved && m.account.endTs.toNumber() <= now).sort((a, b) => a.account.endTs.toNumber() - b.account.endTs.toNumber());
  const rows: unknown[] = [];
  for (const m of held) {
    const name = nameFromBytes(m.account.name as unknown as number[]);
    const spec = decodeName(name);
    const endTs = m.account.endTs.toNumber();
    if (!spec || !PYTH_FEEDS[spec.asset]) { rows.push({ market: m.publicKey.toBase58(), name, status: "unknown-market" }); continue; }
    const r = await findSettlementUpdate(rpc, PYTH_FEEDS[spec.asset].toBase58(), PYTH_FEED_IDS[spec.asset], endTs, { maxLagSecs: MAX_RESOLVE_LAG_SECS });
    const row: any = { market: m.publicKey.toBase58(), name, endTs, endUtc: new Date(endTs * 1000).toISOString(), strike: spec.strike, status: r.status };
    if (r.status === "found") {
      const d = decideSettlement({ price: r.update.price, publishTime: r.update.publishTime }, spec.strike, endTs, r.update.blockTime);
      Object.assign(row, { side: d.action === "resolve" ? d.side : null, price: r.update.price, conf: r.update.conf, publishTime: r.update.publishTime, lagSecs: r.lagSecs, postedAt: r.update.blockTime, pythUpdateTx: r.update.sig, scannedTxs: r.scannedTxs });
    } else if (r.status === "late") {
      Object.assign(row, { firstAfter: r.firstAfter && { publishTime: r.firstAfter.publishTime, lagSecs: r.firstAfter.publishTime - endTs, sig: r.firstAfter.sig }, scannedTxs: r.scannedTxs });
    } else row.reason = r.reason;
    rows.push(row);
    if (!json) console.log(JSON.stringify(row));
  }
  if (json) console.log(JSON.stringify({ authority: authority.toBase58(), checkedAt: new Date(now * 1000).toISOString(), expiredUnresolved: held.length, markets: rows }, null, 2));
  else console.log(`${held.length} expired unresolved market(s) for ${authority.toBase58()}`);
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
