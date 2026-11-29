import assert from "assert";
import { withRetry } from "../src/retry";
(async () => {
  let n = 0;
  const v = await withRetry(async () => { if (++n < 3) throw new Error("Unknown action 'undefined'"); return "ok"; }, { baseMs: 10, log: () => {} });
  assert.equal(v, "ok"); assert.equal(n, 3);
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error("custom program error: 0x1777"); }, { baseMs: 10, log: () => {} }));
  assert.equal(n, 1, "program errors are not retried");
  n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error("fetch failed"); }, { tries: 3, baseMs: 10, log: () => {} }));
  assert.equal(n, 3);
  console.log("retry tests ok");
})();
