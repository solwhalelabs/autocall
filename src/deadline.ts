/**
 * Client-side time limits for RPC and transaction calls.
 *
 * Settlement runs in its own loop, apart from the pass that opens markets and reclaims seed liquidity. An RPC request
 * with no client-side limit can wait minutes (Node's fetch only gives up on a silent server after 300 s), and web3.js
 * confirmation keeps polling the block height while every poll fails, so one stuck call can still delay that work.
 * These helpers bound each wait.
 */

export class DeadlineError extends Error {
  constructor(label: string, ms: number) { super(`${label}: no result within ${Math.round(ms / 1000)}s (deadline)`); this.name = "DeadlineError"; }
}

/**
 * Resolve or reject with `p`, or reject with DeadlineError after `ms`. The underlying call is not cancelled; callers must
 * be idempotent (the keeper re-reads chain state before every retry).
 */
export function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DeadlineError(label, ms)), ms); });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

/** fetch with a per-request timeout (keeps any caller signal too). For `new Connection(url, { fetch })`. */
export function timedFetch(ms: number, base: typeof fetch = fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const t = AbortSignal.timeout(ms);
    const signal = init?.signal ? AbortSignal.any([init.signal, t]) : t;
    return base(input, { ...init, signal });
  }) as typeof fetch;
}
