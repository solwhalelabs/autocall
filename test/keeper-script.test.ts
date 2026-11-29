// The durable supervisor (scripts/keeper-devnet.sh) must stop by recorded pids, never by command-line pattern, must
// check a recorded pid still looks like ours before signalling it, and must not retry a lock-held exit.
// Every test below runs the REAL script, copied byte-for-byte into a sandbox directory, against dummy processes:
// no devnet, no keys, no real keeper.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";
import { LOCK_HELD_EXIT_CODE } from "../src/lock";

const ROOT = path.resolve(__dirname, "..");
const SCRIPT = fs.readFileSync(path.join(ROOT, "scripts/keeper-devnet.sh"), "utf8");

/** <tmp>/root/scripts/keeper-devnet.sh is a copy of the real script; the script derives its log dir from <tmp>/root/.. */
function sandbox() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "autocall-kd-"));
  const root = path.join(tmp, "root");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/keeper-devnet.sh"), SCRIPT, { mode: 0o755 });
  const state = path.join(tmp, "state");
  fs.mkdirSync(state);
  return { tmp, root, state, script: path.join(root, "scripts/keeper-devnet.sh"), logs: path.join(tmp, "logs"), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitDead = async (pid: number, ms = 3000) => { const t0 = Date.now(); while (alive(pid) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 50)); return !alive(pid); };
const waitFor = async (f: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!f() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 25)); return f(); };

/** A dummy long-running process whose command line (argv0) is `title`. detached = its own session/process group (pid == pgid). */
function dummy(title: string, opts: { detached?: boolean; childPidFile?: string } = {}): ChildProcess {
  const child = opts.childPidFile ? `sleep 61 & echo $! > '${opts.childPidFile}'; ` : "";
  const p = spawn("bash", ["-c", `${child}exec -a '${title}' sleep 60`], { stdio: "ignore", detached: !!opts.detached });
  p.unref();
  return p;
}
const killAll = (...ps: (ChildProcess | undefined)[]) => ps.forEach((p) => { try { p && p.pid && process.kill(p.pid, "SIGKILL"); } catch {} });
const runScript = (sb: ReturnType<typeof sandbox>, arg: string, env: Record<string, string> = {}) =>
  spawnSync("bash", [sb.script, arg], { encoding: "utf8", timeout: 15_000, env: { ...process.env, STATE_DIR: sb.state, ...env } });

test("keeper-devnet.sh never uses pkill -f / pgrep -f, and treats lock-held exit as terminal", () => {
  const code = SCRIPT.replace(/^[ \t]*#.*$/gm, "");
  assert.doesNotMatch(code, /pkill\s+-f/);
  assert.doesNotMatch(code, /pgrep\s+-f/);
  assert.match(SCRIPT, /LOCK_HELD_EXIT=75/);
  assert.match(SCRIPT, /keeper\.lock/);
  assert.match(SCRIPT, /Not restarting/);
  assert.equal(LOCK_HELD_EXIT_CODE, 75);
});

test("the real supervisor (_run) exits 75 once when the keeper reports a held lock, and does not restart it", () => {
  const sb = sandbox();
  try {
    // The script runs ./node_modules/.bin/tsx src/keeper.ts from its root: give it a fake tsx that counts starts and exits 75.
    const bin = path.join(sb.root, "node_modules/.bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(sb.root, "src"));
    const starts = path.join(sb.tmp, "starts");
    fs.writeFileSync(path.join(bin, "tsx"), `#!/bin/sh\necho x >> '${starts}'\nexit 75\n`, { mode: 0o755 });
    const r = runScript(sb, "_run");
    assert.equal(r.status, 75);
    assert.equal(fs.readFileSync(starts, "utf8").trim(), "x", "the keeper must have been started exactly once");
    const log = fs.readFileSync(path.join(sb.logs, "keeper-devnet.log"), "utf8");
    assert.match(log, /lock already held \(exit 75\)\. Not restarting/);
    assert.doesNotMatch(log, /restarting in /);
  } finally { sb.cleanup(); }
});

test("the real `stop` signals only the pids recorded in the lock and the supervisor pid file (whole supervisor group), not a decoy", async () => {
  const sb = sandbox();
  const childFile = path.join(sb.tmp, "supervisor-child.pid");
  const keeper = dummy("node dummy/src/keeper.ts");
  const supervisor = dummy("bash scripts/keeper-devnet.sh _run", { detached: true, childPidFile: childFile });
  const decoy = dummy("sleep-decoy mentions src/keeper.ts and keeper-devnet.sh"); // not in any pid file
  try {
    assert.ok(await waitFor(() => fs.existsSync(childFile) && fs.readFileSync(childFile, "utf8").trim() !== ""));
    const supChild = Number(fs.readFileSync(childFile, "utf8").trim());
    fs.writeFileSync(path.join(sb.state, "keeper.lock"), JSON.stringify({ pid: keeper.pid, startTime: null, startedAt: "t" }));
    fs.mkdirSync(sb.logs, { recursive: true });
    fs.writeFileSync(path.join(sb.logs, "keeper-devnet.supervisor.pid"), String(supervisor.pid));
    assert.ok(alive(supChild), "the supervisor's child is running before stop");

    const r = runScript(sb, "stop");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stopped/);
    assert.ok(await waitDead(keeper.pid!), "keeper pid from the lock must be stopped");
    assert.ok(await waitDead(supervisor.pid!), "supervisor pid from the pid file must be stopped");
    assert.ok(await waitDead(supChild), "the supervisor's process group must be stopped with it");
    assert.ok(alive(decoy.pid!), "a process not recorded in a pid/lock file must survive, even if its command line looks like the keeper's");
    assert.equal(fs.existsSync(path.join(sb.logs, "keeper-devnet.supervisor.pid")), false, "pid file removed");
  } finally { killAll(keeper, supervisor, decoy); sb.cleanup(); }
});

test("the real `stop` refuses to signal a recorded pid that is no longer a keeper (pid reuse)", async () => {
  const sb = sandbox();
  const reusedA = dummy("an-unrelated-program --serve"); // recorded in the lock, but not a keeper
  const reusedB = dummy("another-unrelated-program", { detached: true }); // recorded as the supervisor, but not one
  try {
    fs.writeFileSync(path.join(sb.state, "keeper.lock"), JSON.stringify({ pid: reusedA.pid, startTime: null, startedAt: "t" }));
    fs.mkdirSync(sb.logs, { recursive: true });
    fs.writeFileSync(path.join(sb.logs, "keeper-devnet.supervisor.pid"), String(reusedB.pid));
    const r = runScript(sb, "stop");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /not a 'keeper\.ts' process/);
    assert.match(r.stderr, /not a keeper-devnet\.sh process/);
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(alive(reusedA.pid!), "unrelated process from the lock must survive");
    assert.ok(alive(reusedB.pid!), "unrelated process from the pid file must survive");
  } finally { killAll(reusedA, reusedB); sb.cleanup(); }
});

test("the real `stop` with nothing running is a clean no-op", () => {
  const sb = sandbox();
  try {
    const r = runScript(sb, "stop");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stopped/);
  } finally { sb.cleanup(); }
});
