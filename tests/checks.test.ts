// Checks run end to end against a fake fetch, so no key or network is needed.

import { describe, expect, it } from "vitest";
import { RequestBudget } from "../src/budget.js";
import { basicCheck } from "../src/checks/basic.js";
import { errorsCheck } from "../src/checks/errors.js";
import { streamingCheck } from "../src/checks/streaming.js";
import { structuredOutputCheck } from "../src/checks/structured-output.js";
import { toolCallCheck } from "../src/checks/tool-call.js";
import type { CheckContext } from "../src/checks/types.js";
import { usageCheck } from "../src/checks/usage.js";
import { ChatClient } from "../src/client.js";
import { runChecks } from "../src/runner.js";
import { fixtureBytes } from "./helpers.js";

type Handler = (body: Record<string, unknown>, headers: Headers) => Response;

const KEY = "sk-test-secret";

function setup(handler: Handler, options: { baseUrl?: string; provider?: string; maxRequests?: number } = {}) {
  const requests: Record<string, unknown>[] = [];
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push(body);
    return handler(body, new Headers(init?.headers));
  }) as typeof fetch;

  const budget = new RequestBudget(options.maxRequests ?? 20);
  const client = new ChatClient({
    baseUrl: options.baseUrl ?? "https://openrouter.ai/api/v1",
    apiKey: KEY,
    model: "test/model",
    provider: options.provider,
    budget,
    timeoutMs: 5000,
    retry: { maxRetries: 0, baseDelayMs: 1, maxDelayMs: 1 },
    fetch: fakeFetch,
  });
  const ctx: CheckContext = { client, maxTokens: 64 };
  return { ctx, requests, budget };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const sse = (bytes: Uint8Array) =>
  new Response(bytes, { status: 200, headers: { "content-type": "text/event-stream" } });

const completion = (message: object, finishReason: string, extra: object = {}) => ({
  id: "gen-1",
  object: "chat.completion",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finishReason }],
  usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
  ...extra,
});

describe("basic", () => {
  it("passes a well-formed response and records the request id and provider", async () => {
    const { ctx } = setup(() =>
      json(200, completion({ content: "pong" }, "stop", { provider: "ExampleProvider" }), { "x-generation-id": "gen-42" }),
    );
    const result = await basicCheck.run(ctx);
    expect(result).toMatchObject({ status: "pass", requestIds: ["gen-42"], servedBy: "ExampleProvider" });
  });

  it("fails a non-standard finish_reason and a 200 that carries an error", async () => {
    const { ctx } = setup(() => json(200, { ...completion({ content: "pong" }, "eos"), error: { message: "upstream" } }));
    const result = await basicCheck.run(ctx);
    expect(result.status).toBe("fail");
    expect(result.reason).toContain("upstream");
    expect(result.reason).toContain('non-standard finish_reason "eos"');
  });

  it("explains empty output caused by max_tokens", async () => {
    const { ctx } = setup(() => json(200, completion({ content: "" }, "length")));
    expect((await basicCheck.run(ctx)).reason).toContain("raise --max-tokens");
  });
});

describe("provider pinning", () => {
  it("sends order, no fallbacks and require_parameters", async () => {
    const { ctx, requests } = setup(() => json(200, completion({ content: "pong" }, "stop")), { provider: "deepinfra" });
    await basicCheck.run(ctx);
    expect(requests[0].provider).toEqual({ order: ["deepinfra"], allow_fallbacks: false, require_parameters: true });
  });

  it("refuses a provider pin on a non-OpenRouter URL", () => {
    expect(() => setup(() => json(200, {}), { baseUrl: "https://api.example.com/v1", provider: "x" })).toThrow(
      /OpenRouter/,
    );
  });
});

describe("streaming", () => {
  it("passes the OpenAI-style fixture", async () => {
    const { ctx, requests } = setup(() => sse(fixtureBytes("openai-basic.sse")));
    const result = await streamingCheck.run(ctx);
    expect(result.status).toBe("pass");
    expect(result.ttftMs).toBeGreaterThanOrEqual(0);
    expect(requests[0].stream).toBe(true);
  });

  it("fails a stream without [DONE]", async () => {
    const { ctx } = setup(() => sse(fixtureBytes("missing-done.sse")));
    const result = await streamingCheck.run(ctx);
    expect(result.status).toBe("fail");
    expect(result.reason).toContain("without data: [DONE]");
    expect(result.reason).toContain("not closed by a blank line");
  });

  it("fails a mid-stream error even though the status was 200", async () => {
    const { ctx } = setup(() => sse(fixtureBytes("midstream-error.sse")));
    const result = await streamingCheck.run(ctx);
    expect(result.status).toBe("fail");
    expect(result.reason).toContain("Provider disconnected unexpectedly");
  });
});

describe("tool_call", () => {
  const call = (id: string, city: string, args: unknown = JSON.stringify({ city, unit: "celsius" })) => ({
    id,
    type: "function",
    function: { name: "get_weather", arguments: args },
  });

  it("passes valid calls and marks parallel as unsupported when only one call comes back", async () => {
    const { ctx } = setup((body) =>
      body.stream ? sse(fixtureBytes("tool-calls-out-of-order.sse")) : json(200, completion({ content: null, tool_calls: [call("c1", "Paris")] }, "tool_calls")),
    );
    const result = await toolCallCheck.run(ctx);
    expect(result.status).toBe("pass");
    expect(result.parts.map((p) => [p.name, p.status])).toEqual([
      ["non_stream", "pass"],
      ["stream", "pass"],
      ["parallel", "unsupported"],
    ]);
  });

  it("fails arguments sent as an object, a schema mismatch and finish_reason stop", async () => {
    const { ctx } = setup((body) =>
      body.stream
        ? sse(fixtureBytes("tool-calls-out-of-order.sse"))
        : json(200, completion({ content: null, tool_calls: [call("c1", "Paris", { city: "Paris" }), call("c2", "Rome", '{"city":"Rome"}')] }, "stop")),
    );
    const nonStream = (await toolCallCheck.run(ctx)).parts[0];
    expect(nonStream.status).toBe("fail");
    expect(nonStream.reason).toContain("arguments is object, not a JSON string");
    expect(nonStream.reason).toContain("must have required property 'unit'");
    expect(nonStream.reason).toContain("finish_reason is stop, expected tool_calls");
  });
});

describe("structured_output", () => {
  const city = JSON.stringify({ city: "Tokyo", country: "Japan", population_millions: 14 });

  it("passes when json_schema is honored, without a fallback request", async () => {
    const { ctx, requests } = setup(() => json(200, completion({ content: city }, "stop")));
    expect((await structuredOutputCheck.run(ctx)).status).toBe("pass");
    expect(requests).toHaveLength(1);
  });

  it("is unsupported when the pinned provider can't take json_schema but json_object works", async () => {
    const { ctx } = setup(
      (body) =>
        (body.response_format as { type: string }).type === "json_schema"
          ? json(404, { error: { code: 404, message: "No endpoints found that can handle the requested parameters." } })
          : json(200, completion({ content: city }, "stop")),
      { provider: "someprovider" },
    );
    const result = await structuredOutputCheck.run(ctx);
    expect(result.status).toBe("unsupported");
    expect(result.reason).toContain("json_object fallback returned valid JSON");
  });

  it("fails when json_schema is accepted but the answer is fenced", async () => {
    const { ctx } = setup(() => json(200, completion({ content: "```json\n" + city + "\n```" }, "stop")));
    const result = await structuredOutputCheck.run(ctx);
    expect(result.status).toBe("fail");
    expect(result.reason).toContain("code fence");
  });
});

describe("usage", () => {
  it("only sends stream_options to non-OpenRouter endpoints", async () => {
    const handler: Handler = (body) => (body.stream ? sse(fixtureBytes("openai-basic.sse")) : json(200, completion({ content: "red" }, "stop")));
    const direct = setup(handler, { baseUrl: "https://api.example.com/v1" });
    expect((await usageCheck.run(direct.ctx)).status).toBe("pass");
    expect(direct.requests[1].stream_options).toEqual({ include_usage: true });

    const openrouter = setup(handler);
    await usageCheck.run(openrouter.ctx);
    expect(openrouter.requests[1].stream_options).toBeUndefined();
  });

  it("fails counts that don't add up and a stream without usage", async () => {
    const { ctx } = setup((body) =>
      body.stream
        ? sse(fixtureBytes("tool-calls-out-of-order.sse"))
        : json(200, { ...completion({ content: "red" }, "stop"), usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 12 } }),
    );
    const result = await usageCheck.run(ctx);
    expect(result.parts[0].reason).toContain("completion_tokens is 0");
    expect(result.parts[0].reason).toContain("total_tokens 12 != prompt_tokens 10 + completion_tokens 0");
    expect(result.parts[1].reason).toContain("no usage in the stream");
  });
});

describe("errors", () => {
  it("passes 404 for a bad model and 401 for a bad key, using the override key", async () => {
    const { ctx } = setup((body, headers) =>
      headers.get("authorization") !== `Bearer ${KEY}`
        ? json(401, { error: { code: 401, message: "No auth credentials found" } })
        : json(404, { error: { code: 404, message: `Model ${String(body.model)} not found` } }),
    );
    const result = await errorsCheck.run(ctx);
    expect(result.status).toBe("pass");
  });

  it("fails a 200 for a bad model and an error body without error.message", async () => {
    const { ctx } = setup((_body, headers) =>
      headers.get("authorization") !== `Bearer ${KEY}` ? json(401, { detail: "nope" }) : json(200, completion({ content: "hi" }, "stop")),
    );
    const result = await errorsCheck.run(ctx);
    expect(result.parts.map((p) => p.status)).toEqual(["fail", "fail"]);
    expect(result.parts[1].reason).toContain("no error.message");
  });

  it("never puts the real key in a reason", async () => {
    const { ctx } = setup(() => json(400, { error: { message: `Incorrect API key provided: ${KEY}` } }));
    const result = await errorsCheck.run(ctx);
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(result.parts[0].reason).toContain("[redacted]");
  });
});

describe("runner and budget", () => {
  it("turns an exhausted budget into error results instead of crashing", async () => {
    const { ctx, budget } = setup(() => json(200, completion({ content: "pong" }, "stop")), { maxRequests: 1 });
    const results = await runChecks([basicCheck, basicCheck], ctx);
    expect(results.map((r) => r.status)).toEqual(["pass", "error"]);
    expect(results[1].reason).toContain("--max-requests 1");
    expect(budget.used).toBe(1);
  });
});
