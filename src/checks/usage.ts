// usage: token counts are present and plausible, in a normal response and at the end of a
// stream.
//
// Getting usage in a stream differs by endpoint:
// - OpenAI-compatible endpoints send it only when asked with stream_options.include_usage, in
//   a final chunk with an empty choices array.
// - OpenRouter always sends it, in the last chunk before [DONE], and that chunk keeps one
//   choice. On Chat Completions, `usage: { include: true }` and
//   `stream_options: { include_usage: true }` "are deprecated and have no effect".
//   https://openrouter.ai/docs/use-cases/usage-accounting
//   https://openrouter.ai/docs/api-reference/streaming
// So stream_options is only sent to non-OpenRouter endpoints.

import { isObject } from "../json.js";
import { checkUsage } from "../shape.js";
import { aggregate, classifyHttpFailure, consumeStream, part, requestIdsOf, streamProblems } from "./common.js";
import type { Check, CheckResult, PartResult } from "./types.js";

const MESSAGES = [{ role: "user", content: "Name three primary colors, comma separated." }];

export const usageCheck: Check = {
  name: "usage",
  description: "Token usage is present and adds up, non-streaming and at the end of a stream",
  maxRequests: 2,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const notes: string[] = [];
    const parts: PartResult[] = [];

    const res = await client.complete({ messages: MESSAGES, max_tokens: maxTokens, temperature: 0 }, { label: "usage-non_stream" });
    const extra = { requestId: res.requestId, latencyMs: res.latencyMs };
    if (res.status !== 200) {
      const failure = classifyHttpFailure(res.status, res.body, client);
      parts.push(part("non_stream", failure.status, failure.reason, extra));
    } else {
      const body = isObject(res.body) ? res.body : {};
      const report = checkUsage(body.usage, { maxTokens, expectCompletionTokens: hasContent(body) });
      notes.push(...report.notes.map((n) => `non_stream: ${n}`));
      parts.push(
        report.problems.length > 0
          ? part("non_stream", "fail", report.problems.join("; "), extra)
          : part("non_stream", "pass", describeUsage(body.usage), extra),
      );
    }

    const streamBody = {
      messages: MESSAGES,
      max_tokens: maxTokens,
      temperature: 0,
      ...(client.isOpenRouter ? {} : { stream_options: { include_usage: true } }),
    };
    const stream = await client.stream(streamBody, { label: "usage-stream" });
    if (stream.status !== 200) {
      const failure = classifyHttpFailure(stream.status, stream.errorBody, client);
      parts.push(part("stream", failure.status, failure.reason, { requestId: stream.requestId }));
    } else {
      const { result, totalMs } = await consumeStream(stream);
      const streamExtra = { requestId: stream.requestId ?? result.ids[0], latencyMs: totalMs };
      const problems = streamProblems(stream, result);
      const report = checkUsage(result.usage, {
        maxTokens,
        expectCompletionTokens: result.text.length > 0 || result.toolCalls.length > 0,
      });
      problems.push(...report.problems.map((p) => (p === "usage is missing" ? "no usage in the stream" : p)));
      notes.push(...report.notes.map((n) => `stream: ${n}`));
      if (result.usageChunkHadChoices !== undefined) {
        notes.push(`usage chunk ${result.usageChunkHadChoices ? "had choices (OpenRouter style)" : "had empty choices (OpenAI style)"}`);
      }
      parts.push(
        problems.length > 0
          ? part("stream", "fail", problems.join("; "), streamExtra)
          : part("stream", "pass", describeUsage(result.usage), streamExtra),
      );
    }

    return { ...aggregate("usage", parts), requestIds: requestIdsOf(parts), latencyMs: parts[0].latencyMs, notes };
  },
};

function hasContent(body: Record<string, unknown>): boolean {
  const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
  const content = isObject(choice) && isObject(choice.message) ? choice.message.content : undefined;
  return typeof content === "string" && content.length > 0;
}

function describeUsage(usage: unknown): string {
  if (!isObject(usage)) return "";
  return `prompt ${usage.prompt_tokens}, completion ${usage.completion_tokens}, total ${usage.total_tokens}`;
}
