// Retry policy for HTTP calls.
//
// - Retry on 408, 429 and 5xx gateway-style errors, and on network failures.
// - If the server sends Retry-After (seconds or an HTTP date), wait exactly that long.
//   If it asks for longer than maxDelayMs, give up and return the response instead of
//   stalling the run.
// - Otherwise use exponential backoff with jitter, capped at maxDelayMs. A 429 starts from a
//   longer base (rateLimitBaseDelayMs): a rate limit lasts seconds, so sub-second retries just
//   burn the request budget. The jitter keeps at least half the computed delay, so a retry can
//   never fire almost immediately.
// - Timeouts are not retried: a request that already took the full timeout would just double
//   the run time and the cost.
//
// Only the request itself is retried. Once a stream has started, a failure is reported, not
// retried, because the check is about what the stream did.

export interface RetryOptions {
  /** Retries after the first attempt. 0 disables retries. */
  maxRetries: number;
  baseDelayMs: number;
  /** Base delay for 429 responses without Retry-After. Defaults to baseDelayMs. */
  rateLimitBaseDelayMs?: number;
  /** Cap for computed backoff, and the longest Retry-After we are willing to honor. */
  maxDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void;
}

export const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/** Parse a Retry-After header into milliseconds. Returns undefined when absent or invalid. */
export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;

  // RFC 9110 says delay-seconds is an integer; a few servers send decimals, so accept those.
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed) * 1000);

  // An HTTP date always has a weekday and month name. Without this test Date.parse would
  // happily read "-1" as the year -1.
  if (!/[a-z]/i.test(trimmed)) return undefined;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - nowMs);
}

/**
 * Exponential backoff with "equal jitter": a random delay between half and all of
 * min(maxMs, baseMs * 2^attempt). The random half spreads out clients that retry together;
 * the fixed half guarantees a real wait.
 */
export function backoffDelay(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

// fetch() rejects with a TypeError for network failures (DNS, connection reset). Timeouts
// reject with a DOMException named "TimeoutError", and the request budget throws its own
// error type; neither of those is a TypeError.
function isRetryableError(error: unknown): boolean {
  return error instanceof TypeError;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry(
  attemptRequest: () => Promise<Response>,
  options: RetryOptions,
): Promise<{ response: Response; attempts: number }> {
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;

  for (let attempt = 0; ; attempt++) {
    const isLastAttempt = attempt >= options.maxRetries;

    let response: Response;
    try {
      response = await attemptRequest();
    } catch (error) {
      if (isLastAttempt || !isRetryableError(error)) throw error;
      const delayMs = backoffDelay(attempt, options.baseDelayMs, options.maxDelayMs, random);
      options.onRetry?.({ attempt: attempt + 1, delayMs, reason: String(error) });
      await sleep(delayMs);
      continue;
    }

    if (!RETRYABLE_STATUSES.has(response.status) || isLastAttempt) {
      return { response, attempts: attempt + 1 };
    }

    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"), now());
    if (retryAfterMs !== undefined && retryAfterMs > options.maxDelayMs) {
      return { response, attempts: attempt + 1 };
    }

    const baseMs =
      response.status === 429 ? (options.rateLimitBaseDelayMs ?? options.baseDelayMs) : options.baseDelayMs;
    const delayMs = retryAfterMs ?? backoffDelay(attempt, baseMs, options.maxDelayMs, random);
    // Release the connection before waiting; we never read this body.
    await response.body?.cancel();
    options.onRetry?.({ attempt: attempt + 1, delayMs, reason: `HTTP ${response.status}` });
    await sleep(delayMs);
  }
}
