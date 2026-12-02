// tool_call: the model calls a tool with arguments that are a JSON string matching the schema,
// both non-streaming and streaming. Parallel calls are tried too, and reported as unsupported
// rather than failed when the model makes only one call.

import type { ChatClient } from "../client.js";
import { isObject, truncate, tryParseJson } from "../json.js";
import { compileSchema, schemaErrors } from "../schema.js";
import type { ToolCall } from "../tool-calls.js";
import { aggregate, classifyHttpFailure, consumeStream, part, requestIdsOf, streamProblems } from "./common.js";
import type { Check, CheckResult, PartResult } from "./types.js";

const WEATHER_PARAMETERS = {
  type: "object",
  properties: {
    city: { type: "string" },
    unit: { type: "string", enum: ["celsius", "fahrenheit"] },
  },
  required: ["city", "unit"],
  additionalProperties: false,
};

const WEATHER_TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get the current weather for a city.",
    parameters: WEATHER_PARAMETERS,
  },
};

const validateWeatherArgs = compileSchema(WEATHER_PARAMETERS);

const SINGLE_PROMPT = "What is the weather in Paris in celsius? Use the get_weather tool.";
const PARALLEL_PROMPT =
  "Get the weather in Paris and in Tokyo, both in celsius. Call get_weather once per city, in parallel.";

function request(prompt: string, maxTokens: number) {
  return {
    messages: [{ role: "user", content: prompt }],
    tools: [WEATHER_TOOL],
    tool_choice: "auto",
    max_tokens: maxTokens,
    temperature: 0,
  };
}

/** Problems with one completed tool call. `rawArguments` is whatever the server sent. */
export function toolCallProblems(call: ToolCall, rawArguments: unknown = call.arguments): string[] {
  const problems: string[] = [];
  const label = `call ${call.index}`;
  if (!call.id) problems.push(`${label}: missing id`);
  if (call.type !== "function") problems.push(`${label}: type is ${JSON.stringify(call.type)}`);
  if (call.name !== "get_weather") problems.push(`${label}: name is ${JSON.stringify(call.name)}`);

  // The spec says arguments is a JSON-encoded string. Some servers send an object instead,
  // which breaks clients that JSON.parse it.
  if (typeof rawArguments !== "string") {
    problems.push(`${label}: arguments is ${typeof rawArguments}, not a JSON string`);
    return problems;
  }
  const parsed = tryParseJson(rawArguments);
  if (!parsed.ok) {
    problems.push(`${label}: arguments are not valid JSON (${parsed.error})`);
    return problems;
  }
  const errors = schemaErrors(validateWeatherArgs, parsed.value);
  if (errors) problems.push(`${label}: arguments don't match the schema: ${errors}`);
  return problems;
}

// The model's raw tool-call text, e.g. {"name": "get_weather", "parameters": {...}}. Servers
// parse this out of the model's output into `tool_calls`; finding it in `content` means the
// parsing leaked or failed.
const RAW_TOOL_CALL = /"name"\s*:\s*"get_weather"/g;

/**
 * Check the text that came alongside the tool calls. Plain prose ("Let me check that.") is
 * allowed by the spec and only noted. Raw tool-call JSON is a problem: clients would show it to
 * users. `rawCalls` is how many raw calls the text contains.
 */
export function contentAlongsideToolCalls(content: unknown): { problem?: string; note?: string; rawCalls: number } {
  if (typeof content !== "string" || content.trim() === "") return { rawCalls: 0 };
  const rawCalls = content.match(RAW_TOOL_CALL)?.length ?? 0;
  if (rawCalls > 0) return { problem: `content repeats the tool call as raw text: ${truncate(content, 80)}`, rawCalls };
  return { note: `content alongside tool calls: ${truncate(content, 80)}`, rawCalls };
}

/** Convert `message.tool_calls` from a non-streaming response, keeping the raw arguments. */
function readMessageToolCalls(message: unknown): { call: ToolCall; rawArguments: unknown }[] {
  if (!isObject(message) || !Array.isArray(message.tool_calls)) return [];
  return message.tool_calls.filter(isObject).map((raw, index) => {
    const fn = isObject(raw.function) ? raw.function : {};
    return {
      call: {
        index,
        id: typeof raw.id === "string" ? raw.id : undefined,
        type: typeof raw.type === "string" ? raw.type : undefined,
        name: typeof fn.name === "string" ? fn.name : "",
        arguments: typeof fn.arguments === "string" ? fn.arguments : "",
      },
      rawArguments: fn.arguments,
    };
  });
}

function firstChoice(body: unknown): { message: unknown; finishReason: unknown } {
  if (isObject(body) && Array.isArray(body.choices) && isObject(body.choices[0])) {
    return { message: body.choices[0].message, finishReason: body.choices[0].finish_reason };
  }
  return { message: undefined, finishReason: undefined };
}

async function nonStreamPart(client: ChatClient, maxTokens: number, notes: string[]): Promise<PartResult> {
  const res = await client.complete(request(SINGLE_PROMPT, maxTokens), { label: "tool_call-non_stream" });
  const extra = { requestId: res.requestId, latencyMs: res.latencyMs };
  if (res.status !== 200) {
    const failure = classifyHttpFailure(res.status, res.body, client);
    return part("non_stream", failure.status, failure.reason, extra);
  }

  const { message, finishReason } = firstChoice(res.body);
  const calls = readMessageToolCalls(message);
  if (calls.length === 0) {
    return part("non_stream", "fail", `no tool call (finish_reason ${String(finishReason)})`, extra);
  }
  const problems = calls.flatMap(({ call, rawArguments }) => toolCallProblems(call, rawArguments));
  const content = contentAlongsideToolCalls(isObject(message) ? message.content : undefined);
  if (content.problem) problems.push(content.problem);
  if (content.note) notes.push(`non_stream: ${content.note}`);
  // Clients branch on finish_reason to decide whether to run tools, so "stop" here is a bug.
  if (finishReason !== "tool_calls") problems.push(`finish_reason is ${String(finishReason)}, expected tool_calls`);
  return problems.length > 0
    ? part("non_stream", "fail", problems.join("; "), extra)
    : part("non_stream", "pass", `${calls.length} valid call(s)`, extra);
}

async function streamPart(client: ChatClient, maxTokens: number, notes: string[]): Promise<PartResult> {
  const res = await client.stream(request(SINGLE_PROMPT, maxTokens), { label: "tool_call-stream" });
  if (res.status !== 200) {
    const failure = classifyHttpFailure(res.status, res.errorBody, client);
    return part("stream", failure.status, failure.reason, { requestId: res.requestId });
  }

  const { result, totalMs } = await consumeStream(res);
  const extra = { requestId: res.requestId ?? result.ids[0], latencyMs: totalMs };
  const problems = streamProblems(res, result);
  if (result.toolCalls.length === 0) {
    problems.push(`no tool call (finish_reason ${result.finishReason ?? "missing"})`);
  }
  problems.push(...result.toolCalls.flatMap((call) => toolCallProblems(call)));
  if (result.toolCalls.length > 0) {
    const content = contentAlongsideToolCalls(result.text);
    if (content.problem) problems.push(content.problem);
    if (content.note) notes.push(`stream: ${content.note}`);
  }
  if (result.toolCalls.length > 0 && result.finishReason !== "tool_calls") {
    problems.push(`finish_reason is ${result.finishReason ?? "missing"}, expected tool_calls`);
  }
  return problems.length > 0
    ? part("stream", "fail", problems.join("; "), extra)
    : part("stream", "pass", `${result.toolCalls.length} valid call(s)`, extra);
}

async function parallelPart(client: ChatClient, maxTokens: number): Promise<PartResult> {
  const res = await client.complete(request(PARALLEL_PROMPT, maxTokens * 2), { label: "tool_call-parallel" });
  const extra = { requestId: res.requestId, latencyMs: res.latencyMs };
  if (res.status !== 200) {
    const failure = classifyHttpFailure(res.status, res.body, client);
    return part("parallel", failure.status, failure.reason, extra);
  }

  const { message } = firstChoice(res.body);
  const calls = readMessageToolCalls(message);
  if (calls.length < 2) {
    // If the text holds more raw calls than came back parsed, the model did make parallel
    // calls and the server dropped some. That's a server bug, not a missing feature.
    const content = contentAlongsideToolCalls(isObject(message) ? message.content : undefined);
    if (content.rawCalls > calls.length) {
      return part("parallel", "fail", `the model wrote ${content.rawCalls} calls but the server returned ${calls.length}`, extra);
    }
    return part("parallel", "unsupported", `${calls.length} tool call(s) for two cities`, extra);
  }
  const problems = calls.flatMap(({ call, rawArguments }) => toolCallProblems(call, rawArguments));
  const ids = calls.map(({ call }) => call.id);
  if (new Set(ids).size !== ids.length) problems.push("parallel calls share an id");
  return problems.length > 0
    ? part("parallel", "fail", problems.join("; "), extra)
    : part("parallel", "pass", `${calls.length} valid calls`, extra);
}

export const toolCallCheck: Check = {
  name: "tool_call",
  description: "Tool call with schema-valid JSON arguments, non-streaming and streaming; tries parallel calls",
  maxRequests: 3,

  async run({ client, maxTokens }): Promise<CheckResult> {
    const notes: string[] = [];
    const first = await nonStreamPart(client, maxTokens, notes);
    // If the endpoint refuses tools, the other two requests would be refused the same way.
    const parts =
      first.status === "unsupported"
        ? [first, part("stream", "unsupported", "skipped: non_stream was unsupported"), part("parallel", "unsupported", "skipped: non_stream was unsupported")]
        : [first, await streamPart(client, maxTokens, notes), await parallelPart(client, maxTokens)];
    return {
      ...aggregate("tool_call", parts, ["parallel"]),
      requestIds: requestIdsOf(parts),
      latencyMs: first.latencyMs,
      notes,
    };
  },
};
