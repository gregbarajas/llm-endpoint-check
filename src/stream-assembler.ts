// Turns the `data:` payloads of a Chat Completions stream into one result: the text, the tool
// calls, the finish reason, usage, and anything that broke the protocol along the way.
//
// What a stream should look like (OpenAI's format, which OpenRouter and most providers copy):
//   data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hel"}}]}
//   data: {"object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}
//   data: {"object":"chat.completion.chunk","choices":[],"usage":{...}}   <- only if requested
//   data: [DONE]
// Known variations, which are accepted:
// - OpenRouter's usage chunk has one choice that repeats the finish_reason instead of an
//   empty `choices` array. https://openrouter.ai/docs/api-reference/streaming
// - OpenRouter reports a failure after the stream has started as a chunk with a top-level
//   `error` and finish_reason "error", while the HTTP status stays 200 (same page).

import { isObject, truncate, type JsonObject } from "./json.js";
import { ToolCallAccumulator, type ToolCall, type ToolCallDelta } from "./tool-calls.js";

export interface StreamResult {
  text: string;
  /** Characters of `delta.reasoning` / `delta.reasoning_content`, which some models stream first. */
  reasoningChars: number;
  toolCalls: ToolCall[];
  finishReason: string | undefined;
  usage: JsonObject | undefined;
  /** Whether the chunk that carried usage also had a non-empty `choices` array. */
  usageChunkHadChoices: boolean | undefined;
  chunkCount: number;
  sawDone: boolean;
  /** The `error` object from a mid-stream error chunk, if any. */
  error: unknown;
  /** Distinct chunk ids. A well-behaved stream uses one id for every chunk. */
  ids: string[];
  /** The `provider` field some routers add to chunks. */
  provider: string | undefined;
  problems: string[];
}

export class StreamAssembler {
  private text = "";
  private reasoningChars = 0;
  private finishReason: string | undefined;
  private usage: JsonObject | undefined;
  private usageChunkHadChoices: boolean | undefined;
  private chunkCount = 0;
  private sawDone = false;
  private error: unknown;
  private readonly ids = new Set<string>();
  private provider: string | undefined;
  private hasOutput = false;
  private readonly toolCalls = new ToolCallAccumulator();
  private readonly problems: string[] = [];

  /**
   * Add one SSE `data` payload. `firstOutput` is true for the payload that carried the first
   * visible output (content or a tool call), which is what time-to-first-token measures.
   */
  push(data: string): { firstOutput: boolean } {
    const none = { firstOutput: false };

    if (this.sawDone) {
      this.problems.push("data received after [DONE]");
      return none;
    }
    if (data.trim() === "[DONE]") {
      this.sawDone = true;
      return none;
    }

    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      this.problems.push(`chunk is not valid JSON: ${truncate(data, 80)}`);
      return none;
    }
    if (!isObject(chunk)) {
      this.problems.push("chunk is not a JSON object");
      return none;
    }
    this.chunkCount++;

    if (chunk.error !== undefined) this.error = chunk.error;
    if (typeof chunk.id === "string") this.ids.add(chunk.id);
    if (typeof chunk.provider === "string") this.provider = chunk.provider;
    if (chunk.object !== undefined && chunk.object !== "chat.completion.chunk") {
      this.problems.push(`chunk object is ${JSON.stringify(chunk.object)}`);
    }

    if (isObject(chunk.usage)) {
      this.usage = chunk.usage;
      this.usageChunkHadChoices = Array.isArray(chunk.choices) && chunk.choices.length > 0;
    }

    if (!Array.isArray(chunk.choices)) {
      if (chunk.error === undefined) this.problems.push("chunk has no choices array");
      return none;
    }

    let producedOutput = false;
    for (const choice of chunk.choices) {
      if (!isObject(choice)) continue;
      // We always request one choice; ignore any others rather than mixing their text in.
      if (choice.index !== undefined && choice.index !== 0) continue;
      if (this.readChoice(choice)) producedOutput = true;
    }

    const firstOutput = producedOutput && !this.hasOutput;
    if (producedOutput) this.hasOutput = true;
    return { firstOutput };
  }

  result(): StreamResult {
    return {
      text: this.text,
      reasoningChars: this.reasoningChars,
      toolCalls: this.toolCalls.result(),
      finishReason: this.finishReason,
      usage: this.usage,
      usageChunkHadChoices: this.usageChunkHadChoices,
      chunkCount: this.chunkCount,
      sawDone: this.sawDone,
      error: this.error,
      ids: [...this.ids],
      provider: this.provider,
      problems: [...this.problems, ...this.toolCalls.problems],
    };
  }

  /** Returns true when the choice carried visible output. */
  private readChoice(choice: JsonObject): boolean {
    let output = false;
    const delta = choice.delta;

    if (isObject(delta)) {
      if (typeof delta.content === "string" && delta.content.length > 0) {
        this.text += delta.content;
        output = true;
      }
      for (const key of ["reasoning", "reasoning_content"]) {
        const value = delta[key];
        if (typeof value === "string") this.reasoningChars += value.length;
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const toolDelta of delta.tool_calls) {
          if (isObject(toolDelta)) this.toolCalls.add(toolDelta as ToolCallDelta);
        }
        output = delta.tool_calls.length > 0 || output;
      }
    }

    if (typeof choice.finish_reason === "string") {
      if (this.finishReason !== undefined && this.finishReason !== choice.finish_reason) {
        this.problems.push(
          `finish_reason changed from ${this.finishReason} to ${choice.finish_reason}`,
        );
      }
      this.finishReason = choice.finish_reason;
    }
    return output;
  }
}
