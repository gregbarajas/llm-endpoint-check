// streaming: an SSE stream that parses cleanly, ends with [DONE] and carries text.

import { FINISH_REASONS } from "../shape.js";
import { classifyHttpFailure, consumeStream, emptyOutputReason, streamProblems } from "./common.js";
import type { Check, CheckResult } from "./types.js";

export const streamingCheck: Check = {
  name: "streaming",
  description: "SSE stream parses, ends with [DONE], has text and a finish_reason; records TTFT",
  maxRequests: 1,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const res = await client.stream(
      {
        messages: [{ role: "user", content: "Count from 1 to 10, separated by spaces." }],
        max_tokens: maxTokens,
        temperature: 0,
      },
      { label: "streaming" },
    );
    const notes: string[] = [];
    const base = { check: "streaming", parts: [], notes };

    if (res.status !== 200) {
      return {
        ...base,
        requestIds: res.requestId ? [res.requestId] : [],
        ...classifyHttpFailure(res.status, res.errorBody, client),
      };
    }

    const { result, ttftMs, totalMs } = await consumeStream(res);
    const requestId = res.requestId ?? result.ids[0];
    const problems = streamProblems(res, result);

    if (!res.contentType?.includes("text/event-stream")) {
      notes.push(`content-type is ${res.contentType ?? "missing"}, expected text/event-stream`);
    }
    if (result.finishReason === undefined) problems.push("no chunk had a finish_reason");
    else if (!FINISH_REASONS.has(result.finishReason)) {
      problems.push(`non-standard finish_reason "${result.finishReason}"`);
    }
    if (result.text.trim() === "" && result.error === undefined) {
      problems.push(emptyOutputReason(result.finishReason, result.reasoningChars));
    }
    if (result.ids.length > 1) notes.push(`chunks used ${result.ids.length} different ids`);
    if (res.stats.comments > 0) notes.push(`${res.stats.comments} SSE comment line(s)`);
    if (result.reasoningChars > 0) notes.push(`${result.reasoningChars} reasoning characters before/with the answer`);
    notes.push(`${result.chunkCount} chunks`);

    return {
      ...base,
      status: problems.length > 0 ? "fail" : "pass",
      reason: problems.length > 0 ? problems.join("; ") : `${result.text.length} characters streamed`,
      requestIds: requestId ? [requestId] : [],
      latencyMs: totalMs,
      ttftMs,
      servedBy: result.provider,
    };
  },
};
