// A minimal Chat Completions client: plain fetch, no SDK, so every byte on the wire is ours.
//
// It adds three things on top of fetch: OpenRouter provider pinning, the retry policy in
// retry.ts, and the request budget in budget.ts. With --record it also saves raw response
// bodies, which is how new test fixtures are captured.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RequestBudget } from "./budget.js";
import { tryParseJson, type JsonObject } from "./json.js";
import { withRetry, type RetryOptions } from "./retry.js";
import { readSse, type SseEvent, type SseStats } from "./sse.js";

export interface ClientOptions {
  /** e.g. https://openrouter.ai/api/v1. "/chat/completions" is appended. */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** OpenRouter provider slug to pin, e.g. "deepinfra" or "deepinfra/fp8". OpenRouter only. */
  provider?: string;
  budget: RequestBudget;
  timeoutMs: number;
  retry: RetryOptions;
  /** Directory to save raw response bodies into. */
  recordDir?: string;
  /** Injected in tests. */
  fetch?: typeof fetch;
}

export interface RequestOptions {
  /** Short name for recordings, e.g. "tool_call-stream". */
  label: string;
  /** Overrides, used by the errors check. */
  apiKey?: string;
  model?: string;
}

export interface CompletionResponse {
  status: number;
  /** Parsed JSON body, or undefined when the body wasn't JSON. */
  body: unknown;
  rawText: string;
  requestId: string | undefined;
  latencyMs: number;
  attempts: number;
}

export interface StreamResponse {
  status: number;
  contentType: string | null;
  requestId: string | undefined;
  /** performance.now() just before the first attempt was sent. */
  startedAt: number;
  attempts: number;
  /** The parsed error body when status is not 200. */
  errorBody?: unknown;
  /** The SSE events. Empty when status is not 200. */
  events: AsyncGenerator<SseEvent>;
  /** Filled in while `events` is read. */
  stats: SseStats;
}

export function isOpenRouterUrl(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname;
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
}

/**
 * The id to quote when asking a provider about a request. OpenRouter returns the generation id
 * in the X-Generation-Id header (https://openrouter.ai/docs/api-reference/streaming); OpenAI and
 * many others use x-request-id. The body `id` is the fallback.
 */
export function requestIdFrom(headers: Headers, body: unknown): string | undefined {
  const fromHeader = headers.get("x-generation-id") ?? headers.get("x-request-id");
  if (fromHeader) return fromHeader;
  if (typeof body === "object" && body !== null && "id" in body && typeof body.id === "string") {
    return body.id;
  }
  return undefined;
}

export class ChatClient {
  readonly isOpenRouter: boolean;
  private readonly endpoint: string;

  constructor(private readonly options: ClientOptions) {
    this.isOpenRouter = isOpenRouterUrl(options.baseUrl);
    this.endpoint = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    if (options.provider && !this.isOpenRouter) {
      throw new Error("--provider only works with an OpenRouter base URL");
    }
  }

  get provider(): string | undefined {
    return this.options.provider;
  }

  async complete(body: JsonObject, request: RequestOptions): Promise<CompletionResponse> {
    const started = performance.now();
    const { response, attempts } = await this.send({ ...body, stream: false }, request);
    const rawText = this.redact(await response.text());
    const latencyMs = performance.now() - started;
    await this.record(request.label, "json", rawText);

    const parsed = tryParseJson(rawText);
    const parsedBody = parsed.ok ? parsed.value : undefined;
    return {
      status: response.status,
      body: parsedBody,
      rawText,
      requestId: requestIdFrom(response.headers, parsedBody),
      latencyMs,
      attempts,
    };
  }

  async stream(body: JsonObject, request: RequestOptions): Promise<StreamResponse> {
    const startedAt = performance.now();
    const { response, attempts } = await this.send({ ...body, stream: true }, request);
    const stats: SseStats = { comments: 0, unterminated: false };
    const common = {
      status: response.status,
      contentType: response.headers.get("content-type"),
      requestId: requestIdFrom(response.headers, undefined),
      startedAt,
      attempts,
      stats,
    };

    if (response.status !== 200 || !response.body) {
      const rawText = this.redact(await response.text());
      await this.record(request.label, "error.json", rawText);
      const parsed = tryParseJson(rawText);
      return { ...common, errorBody: parsed.ok ? parsed.value : rawText, events: noEvents() };
    }

    return { ...common, events: this.readEvents(response.body, request.label, stats) };
  }

  private async *readEvents(
    body: AsyncIterable<Uint8Array>,
    label: string,
    stats: SseStats,
  ): AsyncGenerator<SseEvent> {
    if (!this.options.recordDir) {
      yield* readSse(body, stats);
      return;
    }
    const raw: Uint8Array[] = [];
    try {
      yield* readSse(tap(body, raw), stats);
    } finally {
      await this.record(label, "sse", this.redact(Buffer.concat(raw).toString("utf8")));
    }
  }

  private send(body: JsonObject, request: RequestOptions) {
    const payload = this.withRouting({ model: request.model ?? this.options.model, ...body });
    const doFetch = this.options.fetch ?? fetch;

    return withRetry(() => {
      // Every attempt, retries included, counts against --max-requests.
      this.options.budget.take();
      return doFetch(this.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${request.apiKey ?? this.options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    }, this.options.retry);
  }

  // Provider routing: https://openrouter.ai/docs/features/provider-routing
  // - order + allow_fallbacks: false serves the request from this provider or fails it. With
  //   fallbacks on, OpenRouter would quietly use another provider and the comparison would be
  //   meaningless.
  // - require_parameters: true only routes to the provider if it supports every parameter we
  //   send. Without it, the docs say providers "will ignore unknown parameters", so a provider
  //   without structured output support could drop response_format and we'd blame the model.
  private withRouting(payload: JsonObject): JsonObject {
    if (!this.options.provider) return payload;
    return {
      ...payload,
      provider: {
        order: [this.options.provider],
        allow_fallbacks: false,
        require_parameters: true,
      },
    };
  }

  // Some servers echo part of a bad key in their error message. Never let the real key reach
  // a report or a recording.
  private redact(text: string): string {
    if (this.options.apiKey === "") return text;
    return text.split(this.options.apiKey).join("[redacted]");
  }

  // Recordings are meant to become public test fixtures. OpenRouter error bodies include the
  // account's user_id, so blank it out along with the key.
  private async record(label: string, extension: string, text: string): Promise<void> {
    if (!this.options.recordDir) return;
    text = text.replace(/"user_id"\s*:\s*"[^"]*"/g, '"user_id":"[redacted]"');
    const folder = join(this.options.recordDir, (this.options.provider ?? "default").replace(/\//g, "_"));
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, `${label}.${extension}`), text);
  }
}

async function* tap(
  source: AsyncIterable<Uint8Array>,
  sink: Uint8Array[],
): AsyncGenerator<Uint8Array> {
  for await (const chunk of source) {
    sink.push(chunk);
    yield chunk;
  }
}

async function* noEvents(): AsyncGenerator<SseEvent> {}
