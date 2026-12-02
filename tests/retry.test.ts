import { describe, expect, it } from "vitest";
import { backoffDelay, parseRetryAfter, withRetry, type RetryOptions } from "../src/retry.js";

const NOW = Date.parse("2026-01-01T00:00:00Z");

describe("parseRetryAfter", () => {
  it("reads delay-seconds, including decimals", () => {
    expect(parseRetryAfter("3", NOW)).toBe(3000);
    expect(parseRetryAfter(" 1.5 ", NOW)).toBe(1500);
  });

  it("reads an HTTP date relative to now, never negative", () => {
    expect(parseRetryAfter("Thu, 01 Jan 2026 00:00:10 GMT", NOW)).toBe(10_000);
    expect(parseRetryAfter("Wed, 31 Dec 2025 23:59:00 GMT", NOW)).toBe(0);
  });

  it("returns undefined for missing or invalid values", () => {
    expect(parseRetryAfter(null, NOW)).toBeUndefined();
    expect(parseRetryAfter("", NOW)).toBeUndefined();
    expect(parseRetryAfter("soon", NOW)).toBeUndefined();
    expect(parseRetryAfter("-1", NOW)).toBeUndefined();
  });
});

describe("backoffDelay", () => {
  it("grows exponentially and is capped", () => {
    const max = () => 1; // random() at its maximum shows the ceiling
    expect([0, 1, 2, 3, 10].map((a) => backoffDelay(a, 500, 3000, max))).toEqual([500, 1000, 2000, 3000, 3000]);
  });

  it("keeps at least half the delay when jittering", () => {
    expect(backoffDelay(2, 500, 3000, () => 0.5)).toBe(1500);
    expect(backoffDelay(2, 500, 3000, () => 0)).toBe(1000);
  });
});

function harness(responses: (Response | Error)[], overrides: Partial<RetryOptions> = {}) {
  const sleeps: number[] = [];
  let calls = 0;
  const options: RetryOptions = {
    maxRetries: 3,
    baseDelayMs: 100,
    maxDelayMs: 5000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => NOW,
    random: () => 1,
    ...overrides,
  };
  const attempt = async () => {
    const next = responses[Math.min(calls, responses.length - 1)];
    calls++;
    if (next instanceof Error) throw next;
    return next;
  };
  return { sleeps, calls: () => calls, run: () => withRetry(attempt, options) };
}

const status = (code: number, headers: Record<string, string> = {}) => new Response("{}", { status: code, headers });

describe("withRetry", () => {
  it("honors Retry-After on 429", async () => {
    const h = harness([status(429, { "retry-after": "2" }), status(200)]);
    const { response, attempts } = await h.run();
    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
    expect(h.sleeps).toEqual([2000]);
  });

  it("honors Retry-After on 503 too", async () => {
    const h = harness([status(503, { "retry-after": "1" }), status(200)]);
    await h.run();
    expect(h.sleeps).toEqual([1000]);
  });

  it("uses capped exponential backoff when there is no Retry-After", async () => {
    const h = harness([status(502), status(500), status(504), status(200)]);
    await h.run();
    expect(h.sleeps).toEqual([100, 200, 400]);
  });

  it("starts 429s without Retry-After from the longer rate-limit base", async () => {
    const h = harness([status(429), status(429), status(503), status(200)], { rateLimitBaseDelayMs: 1000, random: () => 0 });
    await h.run();
    // 429s: half of 1000*2^0 and 1000*2^1. The 503 uses the normal base: half of 100*2^2.
    expect(h.sleeps).toEqual([500, 1000, 200]);
  });

  it("stops after maxRetries and returns the last response", async () => {
    const h = harness([status(500)], { maxRetries: 2 });
    const { response, attempts } = await h.run();
    expect(response.status).toBe(500);
    expect(attempts).toBe(3);
    expect(h.sleeps).toHaveLength(2);
  });

  it("does not retry other 4xx statuses", async () => {
    for (const code of [400, 401, 404]) {
      const h = harness([status(code), status(200)]);
      const { response } = await h.run();
      expect(response.status).toBe(code);
      expect(h.calls()).toBe(1);
    }
  });

  it("gives up instead of waiting when Retry-After is over the cap", async () => {
    const h = harness([status(429, { "retry-after": "3600" }), status(200)]);
    const { response } = await h.run();
    expect(response.status).toBe(429);
    expect(h.sleeps).toEqual([]);
  });

  it("retries network errors but not timeouts or other errors", async () => {
    const network = harness([new TypeError("fetch failed"), status(200)]);
    expect((await network.run()).response.status).toBe(200);

    const timeout = new DOMException("timed out", "TimeoutError");
    const timedOut = harness([timeout, status(200)]);
    await expect(timedOut.run()).rejects.toBe(timeout);
    expect(timedOut.calls()).toBe(1);
  });

  it("disables retries with maxRetries 0", async () => {
    const h = harness([status(503), status(200)], { maxRetries: 0 });
    expect((await h.run()).response.status).toBe(503);
  });
});
