// Shape checks for non-streaming responses and usage objects. Each returns `problems` (the
// endpoint is wrong) and `notes` (worth knowing, not wrong).
// Reference: https://platform.openai.com/docs/api-reference/chat/object

import { errorMessage, isObject, type JsonObject } from "./json.js";

// OpenAI's values, plus "error", which OpenRouter uses for a failed generation.
// https://openrouter.ai/docs/api-reference/overview
export const FINISH_REASONS = new Set([
  "stop",
  "length",
  "tool_calls",
  "content_filter",
  "function_call",
  "error",
]);

export interface ShapeReport {
  problems: string[];
  notes: string[];
}

export interface CompletionShape extends ShapeReport {
  message: JsonObject | undefined;
  finishReason: string | undefined;
}

export function checkCompletionShape(body: unknown): CompletionShape {
  const problems: string[] = [];
  const notes: string[] = [];
  const empty = { problems, notes, message: undefined, finishReason: undefined };

  if (!isObject(body)) {
    problems.push("response body is not a JSON object");
    return empty;
  }
  // OpenRouter can return 200 with only an error object: "Check the body for an `error` field
  // even on a `200`." https://openrouter.ai/docs/api-reference/errors
  if (body.error !== undefined) {
    problems.push(`200 response carries an error: ${errorMessage(body) ?? JSON.stringify(body.error)}`);
  }
  if (typeof body.id !== "string") notes.push("response has no id");
  if (body.object !== "chat.completion") {
    notes.push(`object is ${JSON.stringify(body.object)}, expected "chat.completion"`);
  }

  if (!Array.isArray(body.choices) || body.choices.length === 0) {
    problems.push("choices is missing or empty");
    return empty;
  }
  const choice = body.choices[0];
  if (!isObject(choice)) {
    problems.push("choices[0] is not an object");
    return empty;
  }

  const message = isObject(choice.message) ? choice.message : undefined;
  if (!message) {
    problems.push("choices[0].message is missing");
  } else {
    if (message.role !== "assistant") {
      problems.push(`message.role is ${JSON.stringify(message.role)}, expected "assistant"`);
    }
    if (typeof message.content !== "string" && message.content !== null) {
      problems.push("message.content is neither a string nor null");
    }
  }

  const finishReason = typeof choice.finish_reason === "string" ? choice.finish_reason : undefined;
  if (finishReason === undefined) problems.push("choices[0].finish_reason is missing");
  else if (!FINISH_REASONS.has(finishReason)) {
    problems.push(`non-standard finish_reason "${finishReason}"`);
  }

  return { problems, notes, message, finishReason };
}

const USAGE_FIELDS = ["prompt_tokens", "completion_tokens", "total_tokens"] as const;

/**
 * Usage should be present, made of non-negative integers, non-zero where tokens were clearly
 * used, and add up. Reasoning tokens are part of completion_tokens in OpenAI's format, so
 * total = prompt + completion still holds for reasoning models.
 */
export function checkUsage(
  usage: unknown,
  options: { maxTokens: number; expectCompletionTokens: boolean },
): ShapeReport {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!isObject(usage)) {
    problems.push("usage is missing");
    return { problems, notes };
  }

  for (const field of USAGE_FIELDS) {
    const value = usage[field];
    if (!Number.isInteger(value) || (value as number) < 0) {
      problems.push(`usage.${field} is ${JSON.stringify(value)}`);
    }
  }
  if (problems.length > 0) return { problems, notes };

  const prompt = usage.prompt_tokens as number;
  const completion = usage.completion_tokens as number;
  const total = usage.total_tokens as number;

  if (prompt === 0) problems.push("prompt_tokens is 0");
  if (options.expectCompletionTokens && completion === 0) {
    problems.push("completion_tokens is 0 although the response has output");
  }
  if (total !== prompt + completion) {
    problems.push(`total_tokens ${total} != prompt_tokens ${prompt} + completion_tokens ${completion}`);
  }
  if (completion > options.maxTokens) {
    notes.push(`completion_tokens ${completion} exceeds max_tokens ${options.maxTokens}`);
  }
  return { problems, notes };
}
