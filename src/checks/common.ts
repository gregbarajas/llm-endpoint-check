// Helpers shared by the checks.

import type { ChatClient, StreamResponse } from "../client.js";
import { errorDetail, errorMessage, truncate } from "../json.js";
import { StreamAssembler, type StreamResult } from "../stream-assembler.js";
import type { CheckResult, PartResult, Status } from "./types.js";

export function describeHttpError(status: number, body: unknown): string {
  const message = errorMessage(body) ?? (typeof body === "string" ? body : undefined);
  const detail = errorDetail(body);
  if (!message) return `HTTP ${status}`;
  return detail ? `HTTP ${status}: ${truncate(message)} (${truncate(detail, 240)})` : `HTTP ${status}: ${truncate(message)}`;
}

/**
 * When OpenRouter can't route a request, its 404 message lists each routing filter and the
 * endpoints it removed, e.g. "...removed during routing: Filter by Tool Compatibility removed
 * deepinfra/fp8, amazon-bedrock/us-east-1; Filter by Fallback removed groq, coreweave/bf16."
 * Returns the filter that removed `provider` ("Tool Compatibility"), if the message says.
 * Every other provider shows up under "Fallback" only because fallbacks are off.
 */
export function routingFilterFor(message: string, provider: string): string | undefined {
  for (const match of message.matchAll(/Filter by ([^;.]+?) removed ([^;]+)/g)) {
    const removed = match[2].split(",").map((slug) => slug.trim().replace(/\.$/, ""));
    if (removed.includes(provider)) return match[1];
  }
  return undefined;
}

/**
 * Decide whether a non-200 answer means "this endpoint doesn't support what we asked for"
 * (unsupported) or something else went wrong (error), and say who refused.
 *
 * With a pinned provider and require_parameters, OpenRouter rejects a request the provider
 * can't serve as sent with a 404 before it reaches the provider. That is based on what
 * OpenRouter lists for the provider, not on a test of the provider itself, so the reason says
 * so. Plain endpoints usually answer 400 with a message naming the parameter. A 503 is
 * reported as an error: OpenRouter also uses it when the pinned provider is simply down.
 */
export function classifyHttpFailure(
  status: number,
  body: unknown,
  client: ChatClient,
): { status: Status; reason: string } {
  const reason = describeHttpError(status, body);
  const message = errorMessage(body) ?? "";
  if (status === 404 && client.provider) {
    const filter = routingFilterFor(message, client.provider);
    return filter
      ? { status: "unsupported", reason: `OpenRouter routing refused it (filter: ${filter}); the request never reached ${client.provider}` }
      : { status: "unsupported", reason };
  }
  if (
    (status === 400 || status === 404 || status === 422) &&
    /not support|unsupported|unrecognized|unknown (field|param)|extra (inputs|fields)/i.test(message)
  ) {
    return { status: "unsupported", reason: `the endpoint refused it: ${reason}` };
  }
  return { status: "error", reason };
}

export interface ConsumedStream {
  result: StreamResult;
  ttftMs: number | undefined;
  totalMs: number;
}

/** Read a stream to the end, timing the first visible output. */
export async function consumeStream(response: StreamResponse): Promise<ConsumedStream> {
  const assembler = new StreamAssembler();
  let ttftMs: number | undefined;
  for await (const event of response.events) {
    const { firstOutput } = assembler.push(event.data);
    if (firstOutput && ttftMs === undefined) ttftMs = performance.now() - response.startedAt;
  }
  return { result: assembler.result(), ttftMs, totalMs: performance.now() - response.startedAt };
}

/** Problems every stream is checked for, whatever the check is about. */
export function streamProblems(response: StreamResponse, result: StreamResult): string[] {
  const problems = [...result.problems];
  if (result.error !== undefined) {
    problems.push(`mid-stream error: ${truncate(JSON.stringify(result.error))}`);
  }
  if (result.chunkCount === 0) problems.push("stream contained no chunks");
  if (!result.sawDone) problems.push("stream ended without data: [DONE]");
  if (response.stats.unterminated) problems.push("last event was not closed by a blank line");
  return problems;
}

/** A hint for the common false failure: a reasoning model spends max_tokens before answering. */
export function emptyOutputReason(finishReason: string | undefined, reasoningChars = 0): string {
  if (finishReason === "length") {
    return reasoningChars > 0
      ? "hit max_tokens while still reasoning; raise --max-tokens"
      : "hit max_tokens before any output; raise --max-tokens";
  }
  return `no output (finish_reason ${finishReason ?? "missing"})`;
}

export function part(
  name: string,
  status: Status,
  reason: string,
  extra: Partial<PartResult> = {},
): PartResult {
  return { name, status, reason, ...extra };
}

/**
 * Combine parts into a check status: any fail → fail, else any error → error, else if every
 * required part is unsupported → unsupported, else pass. Optional parts (like parallel tool
 * calls) can only make the check fail; "unsupported" on them is reported but not held against it.
 */
export function aggregate(
  check: string,
  parts: PartResult[],
  optional: string[] = [],
): Pick<CheckResult, "check" | "status" | "reason" | "parts"> {
  const failing = parts.filter((p) => p.status === "fail" || p.status === "error");
  const required = parts.filter((p) => !optional.includes(p.name));

  let status: Status;
  if (parts.some((p) => p.status === "fail")) status = "fail";
  else if (parts.some((p) => p.status === "error")) status = "error";
  else if (required.length > 0 && required.every((p) => p.status === "unsupported")) {
    status = "unsupported";
  } else status = "pass";

  const reason =
    failing.length > 0
      ? failing.map((p) => `${p.name}: ${p.reason}`).join("; ")
      : parts.map((p) => `${p.name}: ${p.status}`).join(", ");
  return { check, status, reason, parts };
}

export function requestIdsOf(parts: PartResult[]): string[] {
  return parts.map((p) => p.requestId).filter((id): id is string => id !== undefined);
}
