import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../web/index.html"), "utf8");

test("index.html has a static H1, one footer NFA, and a self canonical", () => {
  assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
  assert.match(html, /<h1 id="hero-title">AutoCall<\/h1>/);
  const nfa = [...html.matchAll(/not financial advice/gi)];
  assert.equal(nfa.length, 1, "NFA only once, got " + nfa.length);
  assert.match(html, /<p class="nfa">Not financial advice\.<\/p>/);
  assert.match(html, /rel="canonical" href="https:\/\/github.com\/solwhalelabs\/autocall"/);
});
