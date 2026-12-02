// Small helpers for working with untyped JSON from the wire.

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ParseResult = { ok: true; value: unknown } | { ok: false; error: string };

export function tryParseJson(text: string): ParseResult {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The message from an error body. OpenAI uses `{ error: { message, type, code } }` and
 * OpenRouter uses `{ error: { code, message, metadata } }`; both put a string at error.message.
 */
export function errorMessage(body: unknown): string | undefined {
  if (isObject(body) && isObject(body.error) && typeof body.error.message === "string") {
    return body.error.message;
  }
  return undefined;
}

/**
 * The upstream detail behind an OpenRouter provider error. OpenRouter's message is often just
 * "Provider returned error"; the provider's own text is in error.metadata.raw, and rate limits
 * add limit_source (e.g. "upstream_provider_shared_pool" when the limit is OpenRouter's shared
 * account with that provider). https://openrouter.ai/docs/api-reference/errors
 */
export function errorDetail(body: unknown): string | undefined {
  if (!isObject(body) || !isObject(body.error) || !isObject(body.error.metadata)) return undefined;
  const { raw, provider_name: provider, limit_source: limitSource } = body.error.metadata;
  // Short, structured fields first, so truncating a long raw message never cuts them off.
  const parts: string[] = [];
  if (typeof provider === "string") parts.push(provider);
  if (typeof limitSource === "string") parts.push(`limit_source ${limitSource}`);
  if (raw !== undefined && raw !== null) parts.push(typeof raw === "string" ? raw : JSON.stringify(raw));
  return parts.length > 0 ? parts.join("; ") : undefined;
}

export function truncate(text: string, max = 160): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
