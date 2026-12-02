// basic: one non-streaming completion with the expected response shape.

import { checkCompletionShape } from "../shape.js";
import { classifyHttpFailure, emptyOutputReason } from "./common.js";
import type { Check, CheckResult } from "./types.js";

export const basicCheck: Check = {
  name: "basic",
  description: "Non-streaming completion returns choices[0].message and a finish_reason",
  maxRequests: 1,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const res = await client.complete(
      {
        messages: [{ role: "user", content: "Reply with the single word: pong" }],
        max_tokens: maxTokens,
        temperature: 0,
      },
      { label: "basic" },
    );

    const base = {
      check: "basic",
      parts: [],
      requestIds: res.requestId ? [res.requestId] : [],
      latencyMs: res.latencyMs,
      notes: [] as string[],
      servedBy: servedBy(res.body),
    };

    if (res.status !== 200) {
      return { ...base, ...classifyHttpFailure(res.status, res.body, client) };
    }

    const shape = checkCompletionShape(res.body);
    base.notes.push(...shape.notes);
    if (shape.problems.length > 0) {
      return { ...base, status: "fail", reason: shape.problems.join("; ") };
    }

    const content = typeof shape.message?.content === "string" ? shape.message.content : "";
    if (content.trim() === "") {
      return { ...base, status: "fail", reason: emptyOutputReason(shape.finishReason) };
    }
    // The model not following the instruction is a model trait, not an endpoint bug.
    if (!/pong/i.test(content)) base.notes.push(`answer did not contain "pong": ${content.slice(0, 40)}`);

    return { ...base, status: "pass", reason: `finish_reason ${shape.finishReason}` };
  },
};

/** OpenRouter adds a `provider` field naming who served the request. */
export function servedBy(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null && "provider" in body) {
    return typeof body.provider === "string" ? body.provider : undefined;
  }
  return undefined;
}
