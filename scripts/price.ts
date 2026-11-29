// Print the current Pyth prices AutoCall would use (reads devnet push feeds; no API key).
import { makeSource } from "../src/oracle";
import { PYTH_FEEDS } from "../src/config";
(async () => {
  const src = makeSource("pyth", process.env.ORACLE_RPC_URL ?? "https://api.devnet.solana.com");
  for (const a of Object.keys(PYTH_FEEDS)) {
    const p = await src.latest(a);
    console.log(a.padEnd(4), p.price.toFixed(4), "±", p.conf.toFixed(4), new Date(p.publishTime * 1000).toISOString());
  }
})();
