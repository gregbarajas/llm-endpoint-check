// structured_output: response_format json_schema returns JSON that parses and matches the
// schema. If json_schema isn't supported, or its output is wrong, json_object is tried too.
//
// Outcomes:
// - json_schema output valid                         → pass
// - json_schema rejected, json_object output valid    → unsupported (JSON mode works, schemas don't)
// - json_schema accepted but output invalid           → fail. This is the dangerous case: the
//   provider took the parameter and didn't honor it.
// Request shape: https://openrouter.ai/docs/features/structured-outputs

import type { ChatClient } from "../client.js";
import { isObject, tryParseJson } from "../json.js";
import { compileSchema, schemaErrors } from "../schema.js";
import { classifyHttpFailure, part, requestIdsOf } from "./common.js";
import type { Check, CheckResult, PartResult } from "./types.js";

const CITY_SCHEMA = {
  type: "object",
  properties: {
    city: { type: "string" },
    country: { type: "string" },
    population_millions: { type: "number" },
  },
  required: ["city", "country", "population_millions"],
  additionalProperties: false,
};

const validateCity = compileSchema(CITY_SCHEMA);

// OpenAI's json_object mode requires the word "JSON" in the messages, so the prompt says it.
const PROMPT =
  "Give facts about Tokyo as a JSON object with exactly these keys: city (string), " +
  "country (string), population_millions (number). Output only the JSON.";

/** Problems with the content of a structured-output answer. */
export function structuredContentProblems(content: unknown): string[] {
  if (typeof content !== "string" || content.trim() === "") return ["no content"];
  const parsed = tryParseJson(content);
  if (!parsed.ok) {
    const fenced = content.trim().startsWith("```");
    return [fenced ? "JSON is wrapped in a markdown code fence" : `content is not valid JSON (${parsed.error})`];
  }
  const errors = schemaErrors(validateCity, parsed.value);
  return errors ? [`JSON doesn't match the schema: ${errors}`] : [];
}

async function attempt(
  client: ChatClient,
  name: string,
  responseFormat: object,
  maxTokens: number,
): Promise<PartResult> {
  const res = await client.complete(
    {
      messages: [{ role: "user", content: PROMPT }],
      response_format: responseFormat,
      max_tokens: maxTokens,
      temperature: 0,
    },
    { label: `structured_output-${name}` },
  );
  const extra = { requestId: res.requestId, latencyMs: res.latencyMs };
  if (res.status !== 200) {
    const failure = classifyHttpFailure(res.status, res.body, client);
    return part(name, failure.status, failure.reason, extra);
  }

  const choice = isObject(res.body) && Array.isArray(res.body.choices) ? res.body.choices[0] : undefined;
  const content = isObject(choice) && isObject(choice.message) ? choice.message.content : undefined;
  const problems = structuredContentProblems(content);
  return problems.length > 0
    ? part(name, "fail", problems.join("; "), extra)
    : part(name, "pass", "valid JSON matching the schema", extra);
}

export const structuredOutputCheck: Check = {
  name: "structured_output",
  description: "response_format json_schema (with json_object fallback) returns schema-valid JSON",
  maxRequests: 2,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const schemaPart = await attempt(
      client,
      "json_schema",
      { type: "json_schema", json_schema: { name: "city_facts", strict: true, schema: CITY_SCHEMA } },
      maxTokens,
    );
    const parts = [schemaPart];
    if (schemaPart.status !== "pass") {
      parts.push(await attempt(client, "json_object", { type: "json_object" }, maxTokens));
    }
    const objectPart = parts[1];

    const base = { check: "structured_output", parts, requestIds: requestIdsOf(parts), latencyMs: schemaPart.latencyMs, notes: [] };
    if (schemaPart.status === "pass") return { ...base, status: "pass", reason: "json_schema honored" };
    if (schemaPart.status === "fail") return { ...base, status: "fail", reason: `json_schema accepted but ${schemaPart.reason}` };
    if (schemaPart.status === "unsupported") {
      return objectPart?.status === "pass"
        ? { ...base, status: "unsupported", reason: "json_schema unsupported; json_object fallback returned valid JSON" }
        : { ...base, status: "unsupported", reason: `json_schema unsupported; json_object: ${objectPart?.reason}` };
    }
    return { ...base, status: "error", reason: schemaPart.reason };
  },
};
