// F-07: strict strike / market-name parsing (offline).   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import * as keeperMk from "../src/markets";
import * as webMk from "../web/src/markets";

for (const [label, mk] of [["src", keeperMk], ["web", webMk]] as const) {
  const T = 1795859551;
  test(`[${label}] valid names decode exactly`, () => {
    assert.deepEqual(mk.decodeName(`AC SOL>70.87 @${T}`), { asset: "SOL", strike: 70.87, settleTs: T });
    assert.deepEqual(mk.decodeName(`AC BTC>91230 @${T}`), { asset: "BTC", strike: 91230, settleTs: T });
    assert.deepEqual(mk.decodeName(`AC SOL>0.0001 @${T}`), { asset: "SOL", strike: 0.0001, settleTs: T });
    assert.deepEqual(mk.decodeName(`AC SOL>0.5 @${T}`), { asset: "SOL", strike: 0.5, settleTs: T });
    assert.deepEqual(mk.decodeName(`AC SOL>999999999 @${T}`), { asset: "SOL", strike: 999999999, settleTs: T });
  });

  test(`[${label}] garbage, NaN, negative, zero, exponent, sign and malformed numbers are rejected`, () => {
    const bad = ["1.2.3", "NaN", "Infinity", "-5", "+5", "1e5", "1E5", "0x10", "0", "0.0", "0.0000", "00.5", "007", "1.", ".5", "", "1,5", "1 2", "5.0.", "٣",
      "1000000000", "12345678901", "0.123456789", "123456789.12345678", "99999999.12345678", "70.87abc", "--1"];
    for (const s of bad) assert.equal(mk.decodeName(`AC SOL>${s} @${T}`), null, `strike text "${s}" must be rejected`);
    for (const s of ["NaN", "1.2.3", "-1", "Infinity", "1e5", ""]) assert.equal(mk.parseStrike(s), null, s);
  });

  test(`[${label}] bad asset / settle time / shape are rejected`, () => {
    for (const n of [`AC sol>70.87 @${T}`, `AC S>70.87 @${T}`, `AC SOLANAX>70.87 @${T}`, `AC SOL>70.87 @${T}9999`, "AC SOL>70.87 @99999999", "AC SOL>70.87 @999999999", `AC SOL>70.87 @4102444801`, `AC SOL>70.87 @1e9999999`,
      `AC SOL>70.87  @${T}`, `AC SOL >70.87 @${T}`, `XX SOL>70.87 @${T}`, `AC SOL>70.87 @${T}\n`.replace("\n", "x"), "Will X ship?", "", "AC"]) assert.equal(mk.decodeName(n), null, n);
    assert.ok(mk.decodeName("AC SOL>70.87 @1000000000"));
    assert.ok(mk.decodeName("AC SOL>70.87 @4102444800"));
  });

  test(`[${label}] decimal handling is exact: text round-trips and values equal the literal`, () => {
    for (const s of ["70.12", "70.13", "0.1", "0.2", "0.3", "1.005", "12345.6789", "0.00000001", "99999.99999999", "9999999.12345678"]) {
      const n = mk.parseStrike(s);
      assert.ok(n !== null, s);
      assert.equal(n, Number(s));
      assert.equal(n.toFixed(s.includes(".") ? s.split(".")[1].length : 0), s);
    }
    assert.equal(mk.parseStrike("0.1"), 0.1);
    assert.equal(mk.parseStrike("0.00000001"), 1e-8);
  });

  test(`[${label}] encodeName refuses specs it cannot decode and round-trips valid ones`, () => {
    for (const strike of [NaN, Infinity, -Infinity, -5, 0, 0.00004, 1e9, 5e12]) assert.throws(() => mk.encodeName({ asset: "SOL", strike, settleTs: T }), /refusing to create market/, String(strike));
    assert.throws(() => mk.encodeName({ asset: "sol", strike: 70, settleTs: T }), /refusing/);
    assert.throws(() => mk.encodeName({ asset: "SOL", strike: 70, settleTs: NaN }), /refusing/);
    for (const strike of [0.0001, 0.5, 7.1234, 10, 70.87, 999.99, 1000, 91230, 123456, 999999999]) {
      const name = mk.encodeName({ asset: "ETH", strike, settleTs: T });
      assert.ok(Buffer.byteLength(name) <= 64);
      const back = mk.decodeName(name)!;
      assert.equal(back.asset, "ETH"); assert.equal(back.settleTs, T);
      assert.ok(Math.abs(back.strike - strike) <= (strike >= 1000 ? 0.5 : strike >= 10 ? 0.005 : 0.00005) + 1e-12);
    }
  });
}

test("every strike the keeper can produce (its roundStrike) decodes back to the same value", () => {
  const roundStrike = (p: number) => (p >= 10000 ? Math.round(p / 10) * 10 : p >= 1000 ? Math.round(p) : p >= 10 ? Math.round(p * 100) / 100 : Math.round(p * 10000) / 10000);
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  let checked = 0;
  for (let i = 0; i < 20000; i++) {
    const p = Math.exp(rnd() * Math.log(5e6)) + 0.0002; // 0.0002 .. 5e6
    const s = roundStrike(p);
    const name = keeperMk.encodeName({ asset: "SOL", strike: s, settleTs: 1795859551 });
    assert.equal(keeperMk.decodeName(name)!.strike, s, `${p} -> ${s} -> ${name}`);
    assert.deepEqual(webMk.decodeName(name), keeperMk.decodeName(name));
    checked++;
  }
  assert.equal(checked, 20000);
});

test("decodeName tolerates the on-chain NUL padding via nameFromBytes (both copies)", () => {
  const bytes = Array.from(Buffer.concat([Buffer.from("AC SOL>70.87 @1795859551"), Buffer.alloc(40)]));
  assert.equal(keeperMk.nameFromBytes(bytes), "AC SOL>70.87 @1795859551");
  assert.equal(webMk.nameFromBytes(bytes), "AC SOL>70.87 @1795859551");
});
