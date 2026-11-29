export interface RetryOpts {
  tries?: number;
  baseMs?: number;
  maxMs?: number;
  label?: string;
  /** Return false to stop retrying (non-transient errors, e.g. program errors). */
  retryable?: (e: Error) => boolean;
  log?: (...a: unknown[]) => void;
}

/** Errors that will not get better by retrying: on-chain program errors and bad input. */
const PERMANENT = /custom program error|SlippageExceeded|insufficient funds for rent|Insufficient|InvalidArgument|already resolved/i;

export const defaultRetryable = (e: Error) => !PERMANENT.test(e.message);

/** Exponential backoff with jitter: baseMs, 2x, 4x … capped at maxMs. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, o: RetryOpts = {}): Promise<T> {
  const { tries = 4, baseMs = 1500, maxMs = 20_000, label = "op", retryable = defaultRetryable, log = console.log } = o;
  let last: Error = new Error("no attempt");
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = e instanceof Error ? e : new Error(String(e));
      if (i === tries || !retryable(last)) break;
      const wait = Math.min(maxMs, baseMs * 2 ** (i - 1)) * (0.75 + Math.random() * 0.5);
      log(`${label}: attempt ${i}/${tries} failed (${last.message.split("\n")[0]}); retrying in ${Math.round(wait)}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw last;
}
