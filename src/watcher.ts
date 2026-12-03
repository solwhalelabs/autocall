/**
 * Settlement watcher: a loop of its own that polls each watched market from its expiry until it is resolved or held.
 * The keeper starts it once; it does not wait for the pass (creation, reclaims), so a slow or stuck pass cannot delay
 * settlement. A market whose attempt fails is retried with backoff (2, 4, 8 ... up to 60 s).
 */
export type SettleResult = "resolved" | "waiting" | "held" | "error" | "busy";
export interface Watched { key: string; endTs: number }

export interface WatcherOpts<W extends Watched> {
  /** Current watch list (re-read every round; the pass replaces it). */
  list: () => W[];
  /** Called when a market is finished (resolved or held). */
  done: (w: W) => void;
  isHeld: (key: string) => boolean;
  settle: (w: W) => Promise<SettleResult>;
  pollMs: number;
  log: (msg: string) => void;
  /** Stop condition (tests). */
  stopped?: () => boolean;
  nowSecs?: () => number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runWatcher<W extends Watched>(o: WatcherOpts<W>): Promise<void> {
  const now = o.nowSecs ?? (() => Date.now() / 1000);
  const errors = new Map<string, number>();
  const retryAt = new Map<string, number>();
  while (!o.stopped?.()) {
    try {
      const live = o.list().filter((w) => !o.isHeld(w.key));
      const t = now();
      const due = live.filter((w) => w.endTs <= t && (retryAt.get(w.key) ?? 0) <= t);
      for (const w of due) {
        const r = await o.settle(w);
        if (r === "resolved" || r === "held") { o.done(w); errors.delete(w.key); retryAt.delete(w.key); }
        else if (r === "error") { const n = (errors.get(w.key) ?? 0) + 1; errors.set(w.key, n); retryAt.set(w.key, now() + Math.min(60, 2 ** n)); }
        else errors.delete(w.key);
      }
      const next = live.filter((w) => w.endTs > now()).sort((a, b) => a.endTs - b.endTs)[0];
      await sleep(due.length ? o.pollMs : next ? Math.min(2000, Math.max(20, (next.endTs - now()) * 1000)) : Math.min(2000, o.pollMs));
    } catch (e) {
      o.log(`watcher error: ${(e as Error).message.split("\n")[0]}`);
      await sleep(o.pollMs);
    }
  }
}

/**
 * After a market is settled (live or recovered) or is already resolved on chain, it must leave the watch list and not
 * be settled again from the live feed. Clearing only the late-publish hold is not enough: the watcher would see the
 * market, read the now-late live feed, and hold it again.
 */
export function markSettled<W extends { key: string }>(list: W[], finished: Set<string>, key: string): W[] {
  finished.add(key);
  return list.filter((w) => w.key !== key);
}

/** Skip live-feed settlement when the market is held or has already been settled. */
export function skipLiveSettle(key: string, held: Set<string>, finished: Set<string>): boolean {
  return held.has(key) || finished.has(key);
}
