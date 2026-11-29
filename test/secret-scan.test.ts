// F-10: the publish-proof secret scan must catch real key formats and let transaction signatures through.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { Keypair } from "@solana/web3.js";
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const bs58 = {
  encode(buf: Uint8Array): string {
    let n = BigInt("0x" + Buffer.from(buf).toString("hex"));
    let out = "";
    while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
    for (const b of buf) { if (b === 0) out = "1" + out; else break; }
    return out;
  },
};

const ROOT = path.resolve(__dirname, "..");
const SCAN = path.join(ROOT, "scripts/secret-scan.py");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autocall-scan-"));
const run = (name: string, body: string) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, body);
  const r = spawnSync("python3", [SCAN, f], { encoding: "utf8" });
  return { code: r.status, out: r.stdout };
};
// A throwaway key generated here; never a real one.
const kp = Keypair.generate();
const sigLike = bs58.encode(Buffer.alloc(64, 7)); // 64 bytes -> 87/88 chars, the size of a signature and of a secret key

test("clean: the real published proof files pass", () => {
  const files = ["SETTLEMENTS.jsonl", "web/public/SETTLEMENTS.jsonl", "web/public/stats.json"].map((f) => path.join(ROOT, f));
  const r = spawnSync("python3", [SCAN, ...files], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
});

test("a transaction signature under a signature key is allowed", () => {
  assert.equal(run("ok.jsonl", JSON.stringify({ market: "x", resolveTx: sigLike, sig: sigLike }) + "\n").code, 0);
});

test("an explorer transaction link is allowed", () => {
  assert.equal(run("l.json", JSON.stringify({ resolveLink: `https://solscan.io/tx/${sigLike}?cluster=devnet` })).code, 0);
});

test("a secret key as a base58 string is caught, also under a non-signature key", () => {
  const b58 = bs58.encode(kp.secretKey);
  assert.equal(run("a.json", JSON.stringify({ note: b58 })).code, 2);
  assert.equal(run("b.json", JSON.stringify({ resolveTx: sigLike, wallet: b58 })).code, 2);
  assert.equal(run("c.md", `key: ${b58}\n`).code, 2);
});

test("a keypair JSON byte array, a 128-hex secret and key words are caught", () => {
  assert.equal(run("d.json", JSON.stringify(Array.from(kp.secretKey))).code, 2);
  assert.equal(run("e.txt", Buffer.from(kp.secretKey).toString("hex")).code, 2);
  assert.equal(run("f.txt", "-----BEGIN PRIVATE KEY-----").code, 2);
  assert.equal(run("g.txt", "seed phrase: foo").code, 2);
  assert.equal(run("h.txt", "https://rpc.example/?api-key=abcd1234efgh").code, 2);
});

test("scan output names the file and the rule, never the matched value", () => {
  const b58 = bs58.encode(kp.secretKey);
  const r = run("i.json", JSON.stringify({ note: b58 }));
  assert.match(r.out, /base58-secret/);
  assert.ok(!r.out.includes(b58));
});
