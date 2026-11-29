// F-14: the keeper, the web app and vendor/ carry copies of a few files. Fail loudly if they drift apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";

const ROOT = path.resolve(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("pm-AMM helpers: src, web/src and vendor copies are byte-identical", () => {
  assert.equal(read("web/src/pm-amm-helpers.ts"), read("src/pm-amm-helpers.ts"));
  assert.equal(read("vendor/pm-amm-helpers.ts"), read("src/pm-amm-helpers.ts"));
});

test("pyth-validate: keeper and web copies are byte-identical", () => {
  assert.equal(read("web/src/pyth-validate.ts"), read("src/pyth-validate.ts"));
});

test("markets: keeper and web copies differ only in the NUL-padding decoder line (Buffer vs TextDecoder)", () => {
  const a = read("src/markets.ts").split("\n");
  const b = read("web/src/markets.ts").split("\n");
  assert.equal(a.length, b.length, "line counts differ");
  const diff = a.map((l, i) => [l, b[i]] as const).filter(([x, y]) => x !== y);
  assert.equal(diff.length, 1, `expected exactly one differing line, got ${diff.length}`);
  assert.match(diff[0][0], /Buffer\.from\(bytes\)\.toString\("utf8"\)/);
  assert.match(diff[0][1], /new TextDecoder\(\)\.decode\(Uint8Array\.from\(bytes\)\)/);
});
