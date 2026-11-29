/**
 * Single-instance lock for the keeper (audit F-05). Two keepers on the same state dir would race on create / resolve /
 * reclaim and could double-create markets (about 0.0354 SOL each).
 *
 * Mechanism: an exclusive-create (O_EXCL, "wx") lock file holding { pid, startTime, startedAt }.
 *  - If the file exists and its owner is alive, acquisition fails with a clear message.
 *  - If the owner is dead (kill(pid, 0) says ESRCH), or the pid now belongs to a different process (Linux /proc start time
 *    differs: pid reuse), the lock is stale and is taken over. Take-over is serialised through a second O_EXCL file so two
 *    contenders cannot both delete-and-recreate.
 *  - The lock is released on normal exit, uncaught errors (process 'exit'), SIGINT, SIGTERM and SIGHUP, and only if this
 *    process still owns it. SIGKILL / power loss leave a stale file, which the next start detects and replaces.
 */
import fs from "fs";
import path from "path";

export interface LockInfo { pid: number; startTime: string | null; startedAt: string }
export interface Lock { file: string; release(): void }

/** Distinct exit code so the devnet supervisor can stop retrying instead of looping. EX_TEMPFAIL. */
export const LOCK_HELD_EXIT_CODE = 75;

export class LockHeldError extends Error {
  constructor(public file: string, public holder: LockInfo) {
    super(`another keeper is already running (pid ${holder.pid}, started ${holder.startedAt}); lock file ${file}. Stop it first, or use a different STATE_DIR.`);
    this.name = "LockHeldError";
  }
}

/** Process start time from /proc (Linux), used to tell a reused pid from the original holder. null when unavailable. */
export function processStartTime(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    // field 22 (starttime); the comm field (2) may contain spaces/parens, so split after the last ')'
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
  } catch { return null; }
}

export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } // EPERM: exists but not ours
}

function readLock(file: string): LockInfo | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    return Number.isInteger(j?.pid) && j.pid > 0 ? { pid: j.pid, startTime: j.startTime ?? null, startedAt: String(j.startedAt ?? "?") } : null;
  } catch { return null; } // missing, empty (being written) or corrupt
}

export function isStale(info: LockInfo | null): boolean {
  if (!info) return true;
  if (!pidAlive(info.pid)) return true;
  if (info.startTime !== null) {
    const now = processStartTime(info.pid);
    if (now !== null && now !== info.startTime) return true; // pid reused by another process
  }
  return false;
}

function tryCreate(file: string, info: LockInfo): boolean {
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    try { fs.writeSync(fd, JSON.stringify(info)); } finally { fs.closeSync(fd); }
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

export function acquireLock(file: string, opts: { installHandlers?: boolean } = {}): Lock {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const me: LockInfo = { pid: process.pid, startTime: processStartTime(process.pid), startedAt: new Date().toISOString() };
  const breaker = file + ".breaker";
  let got = false;
  for (let attempt = 0; attempt < 5 && !got; attempt++) {
    if (tryCreate(file, me)) { got = true; break; }
    const holder = readLock(file);
    if (holder && !isStale(holder)) throw new LockHeldError(file, holder);
    if (holder === null && fs.existsSync(file)) {
      // empty / corrupt file: could be a writer between open and write. Give it a moment, then treat it as stale.
      const age = Date.now() - fs.statSync(file).mtimeMs;
      if (age < 1000) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); continue; }
    }
    // stale: take over under the breaker lock so only one contender removes and recreates
    if (!tryCreate(breaker, me)) {
      const b = readLock(breaker);
      if (isStale(b)) fs.rmSync(breaker, { force: true }); // abandoned breaker
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      continue;
    }
    try {
      const again = readLock(file);
      if (again === null || isStale(again)) { fs.rmSync(file, { force: true }); got = tryCreate(file, me); }
      else throw new LockHeldError(file, again);
    } finally { fs.rmSync(breaker, { force: true }); }
  }
  if (!got) throw new Error(`could not acquire keeper lock ${file}`);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const cur = readLock(file);
    if (cur && cur.pid === process.pid) fs.rmSync(file, { force: true });
  };
  if (opts.installHandlers !== false) {
    process.on("exit", release);
    for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
      process.on(sig, () => { release(); process.exit(code); });
    }
  }
  return { file, release };
}
