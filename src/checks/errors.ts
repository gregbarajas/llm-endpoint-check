// errors: a nonexistent model and a bad key get the right 4xx and an error body with
// error.message.
//
// OpenRouter's docs list 401 for an invalid key. For an invalid model they show both 400
// ("Invalid model specified") and a typed not_found error with 404, so either is accepted and
// the reason records which one came back. https://openrouter.ai/docs/api-reference/errors
//
// The retry policy (Retry-After on 429/5xx, capped backoff) can't be triggered on demand
// against a real endpoint, so it is covered by tests/retry.test.ts instead.

import type { ChatClient, CompletionResponse } from "../client.js";
import { errorMessage } from "../json.js";
import { aggregate, describeHttpError, part, requestIdsOf } from "./common.js";
import type { Check, CheckResult, PartResult } from "./types.js";

const BAD_KEY = "endpoint-check-invalid-key";

function judge(
  name: string,
  res: CompletionResponse,
  expected: number[],
  accepted: number[] = [],
): PartResult {
  const extra = { requestId: res.requestId, latencyMs: res.latencyMs };
  const described = describeHttpError(res.status, res.body);

  if (res.status === 200) return part(name, "fail", "request succeeded; expected an error", extra);
  if (!expected.includes(res.status) && !accepted.includes(res.status)) {
    return part(name, "fail", `${described} (expected ${expected.join(" or ")})`, extra);
  }
  if (errorMessage(res.body) === undefined) {
    return part(name, "fail", `HTTP ${res.status} but the body has no error.message`, extra);
  }
  const note = accepted.includes(res.status) ? ` (accepted, though ${expected.join("/")} is usual)` : "";
  return part(name, "pass", `${described}${note}`, extra);
}

async function badModel(client: ChatClient, maxTokens: number): Promise<PartResult> {
  const res = await client.complete(
    { messages: [{ role: "user", content: "hi" }], max_tokens: maxTokens },
    { label: "errors-bad_model", model: "endpoint-check/this-model-does-not-exist" },
  );
  return judge("bad_model", res, [400, 404], [422]);
}

async function badKey(client: ChatClient, maxTokens: number): Promise<PartResult> {
  const res = await client.complete(
    { messages: [{ role: "user", content: "hi" }], max_tokens: maxTokens },
    { label: "errors-bad_key", apiKey: BAD_KEY },
  );
  return judge("bad_key", res, [401], [403]);
}

export const errorsCheck: Check = {
  name: "errors",
  description: "Bad model id and bad key return the right 4xx with an error.message body",
  maxRequests: 2,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const parts = [await badModel(client, maxTokens), await badKey(client, maxTokens)];
    return { ...aggregate("errors", parts), requestIds: requestIdsOf(parts), latencyMs: parts[0].latencyMs, notes: [] };
  },
};
