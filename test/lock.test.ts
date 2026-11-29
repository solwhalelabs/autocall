// F-05: keeper single-instance lock (offline, uses child processes and a temp dir).   npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";
import { acquireLock, isStale, LockHeldError, LOCK_HELD_EXIT_CODE, pidAlive, processStartTime } from "../src/lock";

const ROOT = path.resolve(__dirname, "..");
const TSX = path.join(ROOT, "node_modules/tsx/dist/cli.mjs");
const HOLDER = path.join(__dirname, "fixtures", "lock-holder.ts");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "autocall-lock-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function holder(file: string, holdMs?: number): Promise<{ proc: ChildProcess; first: string }> {
  const proc = spawn(process.execPath, ["--import", "tsx", HOLDER, file], { cwd: ROOT, env: { ...process.env, ...(holdMs ? { HOLD_MS: String(holdMs) } : {}) }, stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve) => {
    let buf = "";
    proc.stdout!.on("data", (d) => { buf += d; if (buf.includes("\n")) resolve({ proc, first: buf.split("\n")[0] }); });
    proc.on("exit", () => resolve({ proc, first: buf.split("\n")[0] || "EXITED" }));
  });
}
const exited = (p: ChildProcess) => new Promise<void>((r) => (p.exitCode !== null || p.signalCode !== null ? r() : p.on("exit", () => r())));
const deadPid = () => { const r = spawnSync(process.execPath, ["-e", "0"]); return r.pid!; };

test("acquire writes pid + start time, second acquire in a live process fails, release frees it", () => {
  const f = path.join(tmp(), "k.lock");
  const l = acquireLock(f, { installHandlers: false });
  const info = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(info.pid, process.pid);
  assert.equal(info.startTime, processStartTime(process.pid));
  assert.throws(() => acquireLock(f, { installHandlers: false }), (e: Error) => e instanceof LockHeldError && /already running/.test(e.message));
  l.release();
  assert.ok(!fs.existsSync(f));
  l.release(); // idempotent
  acquireLock(f, { installHandlers: false }).release();
});

test("release never deletes a lock another process owns", () => {
  const f = path.join(tmp(), "k.lock");
  const l = acquireLock(f, { installHandlers: false });
  fs.writeFileSync(f, JSON.stringify({ pid: process.ppid, startTime: null, startedAt: "x" }));
  l.release();
  assert.ok(fs.existsSync(f), "foreign lock must survive");
});

test("stale locks are taken over: dead pid, reused pid (start time differs), corrupt and empty files", () => {
  const dir = tmp(); const f = path.join(dir, "k.lock");
  fs.writeFileSync(f, JSON.stringify({ pid: deadPid(), startTime: "1", startedAt: "old" }));
  acquireLock(f, { installHandlers: false }).release();

  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, startTime: "definitely-not-my-start-time", startedAt: "old" }));
  assert.ok(isStale({ pid: process.pid, startTime: "nope", startedAt: "" }));
  acquireLock(f, { installHandlers: false }).release();

  fs.writeFileSync(f, "{not json");
  const old = new Date(Date.now() - 5000); fs.utimesSync(f, old, old);
  acquireLock(f, { installHandlers: false }).release();

  fs.writeFileSync(f, "");
  fs.utimesSync(f, old, old);
  acquireLock(f, { installHandlers: false }).release();
  assert.ok(!fs.existsSync(f) && !fs.existsSync(f + ".breaker"));
  assert.ok(pidAlive(process.pid) && !pidAlive(deadPid()));
});

test("a live holder in another process blocks a second keeper; SIGTERM / SIGINT release the lock", async () => {
  const f = path.join(tmp(), "k.lock");
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    const h = await holder(f);
    assert.equal(h.first, "READY");
    const second = await holder(f);
    assert.match(second.first, /^LOCKED:LockHeldError:another keeper is already running \(pid \d+/);
    h.proc.kill(sig);
    await exited(h.proc);
    assert.ok(!fs.existsSync(f), `${sig} must remove the lock file`);
    const again = await holder(f, 300);
    assert.equal(again.first, "READY", `lock is acquirable after ${sig}`);
    await exited(again.proc);
    assert.ok(!fs.existsSync(f), "normal exit removes the lock file");
  }
});

test("SIGKILL leaves a stale file that the next start safely replaces", async () => {
  const f = path.join(tmp(), "k.lock");
  const h = await holder(f);
  assert.equal(h.first, "READY");
  h.proc.kill("SIGKILL");
  await exited(h.proc);
  assert.ok(fs.existsSync(f), "SIGKILL cannot clean up");
  const next = await holder(f, 300);
  assert.equal(next.first, "READY");
  await exited(next.proc);
});

test("contention: 8 processes race for one stale lock, exactly one wins", async () => {
  const f = path.join(tmp(), "k.lock");
  fs.writeFileSync(f, JSON.stringify({ pid: deadPid(), startTime: "1", startedAt: "old" }));
  const hs = await Promise.all(Array.from({ length: 8 }, () => holder(f, 2500)));
  const winners = hs.filter((h) => h.first === "READY").length;
  assert.equal(winners, 1, hs.map((h) => h.first).join(" | "));
  for (const h of hs) if (h.first !== "READY") assert.match(h.first, /^LOCKED:LockHeldError/);
  await Promise.all(hs.map((h) => exited(h.proc)));
  assert.ok(!fs.existsSync(f));
});

test("contention: 8 processes race for a fresh (absent) lock, exactly one wins", async () => {
  const f = path.join(tmp(), "k.lock");
  const hs = await Promise.all(Array.from({ length: 8 }, () => holder(f, 2500)));
  assert.equal(hs.filter((h) => h.first === "READY").length, 1, hs.map((h) => h.first).join(" | "));
  await Promise.all(hs.map((h) => exited(h.proc)));
});

test("the real keeper refuses to start while the lock is held, before touching network or keys", async () => {
  const dir = tmp(); const f = path.join(dir, "keeper.lock");
  const h = await holder(f);
  assert.equal(h.first, "READY");
  const r = spawnSync(process.execPath, [TSX, "src/keeper.ts", "--once"], { cwd: ROOT, env: { ...process.env, STATE_DIR: dir, NETWORK: "devnet", RPC_URL: "http://127.0.0.1:1", BUILDER_KEYPAIR: "/nonexistent" }, encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, LOCK_HELD_EXIT_CODE, `expected exit ${LOCK_HELD_EXIT_CODE}, got ${r.status}\n${r.stdout}${r.stderr}`);
  assert.match(`${r.stdout}${r.stderr}`, /another keeper is already running/);
  assert.doesNotMatch(`${r.stdout}${r.stderr}`, /ENOENT|keeper on /);
  h.proc.kill("SIGTERM");
  await exited(h.proc);
  await sleep(50);
});
