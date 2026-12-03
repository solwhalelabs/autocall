// Read-only market risk checks (offline).   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { BN } from "@anchor-lang/core";
import { assessMarket, buyImpactBps, oracleFreshness, viewFromAccount, worstSeverity, MarketView } from "../src/risk";

const T = 1_800_000_000; // settle time used in names
const NAME = `AC SOL>70.87 @${T}`;
const codes = (f: { code: string }[]) => f.map((x) => x.code).sort();
const open = (over: Partial<MarketView> = {}): MarketView => ({ name: NAME, endTs: T + 4, resolved: false, yesPrice: 0.5, buyImpactBps: 40, ...over });
const px = (price: number, publishTime: number, conf = price * 0.0003) => ({ price, conf, publishTime });

/** I80F48 fixed point, as the program stores L0 and the reserves. */
const fx = (n: number) => new BN(Math.round(n)).shln(48);
/**
 * A synthetic 50/50 market account shaped like the program's (only the fields the helpers read): at 50/50 the pm-AMM
 * curve has x = y = L_eff * phi(0), with L_eff = L0 * sqrt(seconds left).
 */
function fakeMarket(now: number, secsLeft: number, l0 = 1_000_000) {
  const r = 0.3989422804014327 * l0 * Math.sqrt(secsLeft);
  return {
    startTs: new BN(now - 10), endTs: new BN(now + secsLeft), lastAccrualTs: new BN(now), lZero: fx(l0),
    reserveYes: fx(r), reserveNo: fx(r), resolved: false, winningSide: 0, initialPriceBps: 5000,
  } as any;
}

test("a healthy open market has no flags", () => {
  const now = T - 3000;
  assert.deepEqual(assessMarket(open(), px(70.9, now - 5), now), []);
  assert.equal(worstSeverity([]), "none");
});

test("name / endTs mismatch is high; a few seconds of creation latency is not", () => {
  const now = T - 3000;
  assert.deepEqual(assessMarket(open({ endTs: T + 60 }), px(70.9, now), now), []);
  assert.deepEqual(assessMarket(open({ endTs: T - 60 }), px(70.9, now), now), []);
  const f = assessMarket(open({ endTs: T + 61 }), px(70.9, now), now);
  assert.deepEqual(codes(f), ["name-endts-mismatch"]);
  assert.equal(worstSeverity(f), "high");
  assert.equal(codes(assessMarket(open({ endTs: T + 3600 }), px(70.9, now), now, { maxNameEndSkewSecs: 3600 })).length, 0, "limit is configurable");
});

test("a name that is not an AutoCall name is high and stops further checks", () => {
  const f = assessMarket(open({ name: "Will SOL moon?" }), null, T);
  assert.deepEqual(codes(f), ["name-unparsed"]);
});

test("expired and unresolved: pending inside the lag window, overdue after it", () => {
  const endTs = T + 4;
  assert.deepEqual(codes(assessMarket(open(), px(70.9, endTs - 1), endTs + 30)), ["resolution-pending"]);
  assert.deepEqual(codes(assessMarket(open(), px(70.9, endTs - 1), endTs + 300)), ["resolution-pending"]);
  const late = assessMarket(open(), px(70.9, endTs - 1), endTs + 301);
  assert.deepEqual(codes(late), ["resolution-overdue"]);
  assert.match(late[0].message, /no refund path/);
});

test("resolved markets only get the name checks", () => {
  assert.deepEqual(assessMarket(open({ resolved: true, yesPrice: 1, buyImpactBps: undefined }), null, T + 9999), []);
  assert.deepEqual(codes(assessMarket(open({ resolved: true, endTs: T + 999 }), null, T + 9999)), ["name-endts-mismatch"]);
});

test("oracle: missing, stale, future and wide confidence", () => {
  const now = T - 3000;
  assert.deepEqual(codes(assessMarket(open(), null, now)), ["oracle-unavailable"]);
  assert.deepEqual(codes(assessMarket(open(), px(70.9, now - 120), now)), []);
  assert.deepEqual(codes(assessMarket(open(), px(70.9, now - 121), now)), ["oracle-stale"]);
  const fut = assessMarket(open(), px(70.9, now + 61), now);
  assert.deepEqual(codes(fut), ["oracle-future"]); assert.equal(fut[0].severity, "high");
  assert.deepEqual(codes(assessMarket(open(), px(70.9, now, 0.71), now)), ["oracle-wide-confidence"]);
  assert.deepEqual(codes(assessMarket(open(), px(70.9, now, 0.7), now)), []);
});

test("oracleFreshness classifies by age", () => {
  assert.deepEqual(oracleFreshness(100, 150, 60), { status: "fresh", ageSecs: 50 });
  assert.deepEqual(oracleFreshness(100, 161, 60), { status: "stale", ageSecs: 61 });
  assert.deepEqual(oracleFreshness(200, 100, 60), { status: "future", ageSecs: -100 });
  assert.equal(oracleFreshness(130, 100, 60).status, "fresh", "30 s ahead is inside the skew allowance");
});

test("extreme odds are info, and only when plenty of time is left", () => {
  const now = T - 3000;
  const f = assessMarket(open({ yesPrice: 0.015 }), px(70.9, now), now);
  assert.deepEqual(codes(f), ["odds-extreme"]); assert.equal(f[0].severity, "info");
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.99 }), px(70.9, now), now)), ["odds-extreme"]);
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.015 }), px(70.9, T - 100), T - 100)), [], "near expiry extreme odds are normal");
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 1.2 }), px(70.9, now), now)), ["odds-invalid"]);
  assert.deepEqual(codes(assessMarket(open({ yesPrice: NaN }), px(70.9, now), now)), ["odds-invalid"]);
});

test("odds that disagree with the oracle near expiry are flagged both ways", () => {
  const now = T - 120; // 124 s left
  // spot 2% above strike but YES only 20% → NO priced at 80%
  const up = assessMarket(open({ yesPrice: 0.2 }), px(72.3, now), now);
  assert.deepEqual(codes(up), ["odds-disagree-oracle"]); assert.match(up[0].message, /prices NO at 80.0%/);
  // spot 2% below strike but YES at 90%
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.9 }), px(69.4, now), now)), ["odds-disagree-oracle"]);
  // agreeing odds, a small move, or far from expiry: no flag
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.9 }), px(72.3, now), now)), []);
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.2 }), px(71.2, now), now)), [], "0.47% move is under the 1% minimum");
  assert.deepEqual(codes(assessMarket(open({ yesPrice: 0.2 }), px(72.3, T - 3000), T - 3000)), []);
});

test("thin liquidity is flagged from the buy impact", () => {
  const now = T - 3000;
  assert.deepEqual(codes(assessMarket(open({ buyImpactBps: 501 }), px(70.9, now), now)), ["thin-liquidity"]);
  assert.deepEqual(codes(assessMarket(open({ buyImpactBps: 500 }), px(70.9, now), now)), []);
  assert.deepEqual(codes(assessMarket(open({ buyImpactBps: undefined }), px(70.9, now), now)), []);
});

test("flags come out sorted high, warn, info", () => {
  const now = T - 3000;
  const f = assessMarket(open({ endTs: T + 999, yesPrice: 0.01, buyImpactBps: 900 }), px(70.9, now - 500), now);
  assert.deepEqual(f.map((x) => x.severity), ["high", "warn", "warn", "info"]);
});

test("buyImpactBps: a deep market barely moves, a shallow one moves a lot, expired gives undefined", () => {
  const now = T;
  const deep = buyImpactBps(fakeMarket(now, 3600, 100_000_000), 10, now)!; // L_eff 6,000 mUSDC
  const shallow = buyImpactBps(fakeMarket(now, 3600, 100_000), 10, now)!; // L_eff 6 mUSDC
  assert.ok(deep >= 0 && deep < 50, `deep ${deep}`);
  assert.ok(shallow > 500, `shallow ${shallow}`);
  assert.ok(shallow > deep);
  assert.equal(buyImpactBps(fakeMarket(now, 3600), 10, now + 3601), undefined);
  assert.equal(buyImpactBps({ ...fakeMarket(now, 3600), resolved: true, winningSide: 1 }, 10, now), undefined);
});

test("viewFromAccount reads endTs, resolved and a 50/50 price from the account", () => {
  const v = viewFromAccount(NAME, fakeMarket(T - 3600, 3604), T - 3600);
  assert.equal(v.endTs, T + 4); assert.equal(v.resolved, false);
  assert.ok(Math.abs(v.yesPrice - 0.5) < 1e-9);
  assert.equal(typeof v.buyImpactBps, "number");
});

test("risk-report CLI arguments are validated", async () => {
  const { parseArgs } = await import("../scripts/risk-report");
  assert.deepEqual(parseArgs([]), { resolved: 3, json: false });
  assert.deepEqual(parseArgs(["--authority", "C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg", "--resolved", "0", "--json", "--fail-on", "warn"]),
    { authority: "C3cL9wmWG62cgpSSYvJNucfMz24dtWFHAn75CDVE1Rg", resolved: 0, json: true, failOn: "warn" });
  for (const bad of [["--authority"], ["--authority", "xyz"], ["--resolved", "-1"], ["--resolved", "1e3"], ["--fail-on", "medium"], ["--bogus"], ["--authority", "--json"]]) {
    assert.throws(() => parseArgs(bad), Error, bad.join(" "));
  }
});
