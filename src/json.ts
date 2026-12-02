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

export function truncate(text: string, max = 160): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
