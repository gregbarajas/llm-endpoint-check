import { describe, expect, it } from "vitest";
import { StreamAssembler } from "../src/stream-assembler.js";
import { assembleFixture } from "./helpers.js";

describe("StreamAssembler on fixtures", () => {
  it("OpenAI-style stream: text equals the concatenated deltas, usage in an empty-choices chunk", async () => {
    const { result } = await assembleFixture("openai-basic.sse", 1);
    expect(result.text).toBe("Hello, wörld 👋 — done.");
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 });
    expect(result.usageChunkHadChoices).toBe(false);
    expect(result.sawDone).toBe(true);
    expect(result.ids).toEqual(["chatcmpl-1"]);
    expect(result.problems).toEqual([]);
  });

  it("OpenRouter-style stream: usage chunk keeps a choice and repeats finish_reason without a problem", async () => {
    const { result, stats } = await assembleFixture("openrouter-comments.sse");
    expect(result.text).toBe("1 2 3 4 5");
    expect(result.usageChunkHadChoices).toBe(true);
    expect(result.usage?.total_tokens).toBe(29);
    expect(result.provider).toBe("ExampleProvider");
    expect(result.problems).toEqual([]);
    expect(stats.comments).toBe(2);
  });

  it("missing [DONE]: keeps the text, reports sawDone false", async () => {
    const { result, stats } = await assembleFixture("missing-done.sse", 2);
    expect(result.text).toBe("Partial answer");
    expect(result.sawDone).toBe(false);
    expect(stats.unterminated).toBe(true);
  });

  it("mid-stream error: exposes the error and finish_reason error", async () => {
    const { result } = await assembleFixture("midstream-error.sse");
    expect(result.error).toEqual({ code: 502, message: "Provider disconnected unexpectedly" });
    expect(result.finishReason).toBe("error");
    expect(result.text).toBe("Starting");
  });
});

describe("StreamAssembler on a real CoreWeave capture", () => {
  // The server streams the raw tool-call text as content, then sends the full arguments object
  // in two separate fragments. Appending fragments is what the spec says to do, so the
  // duplication is the server's, not the assembler's.
  it("keeps the leaked content and appends both argument fragments", async () => {
    const { result } = await assembleFixture("coreweave-tool-call-stream.sse", 7);
    expect(result.text).toBe('{"name": "get_weather", "parameters": {"city": "Paris", "unit": "celsius');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0].arguments).toBe('{"city": "Paris", "unit": "celsius"}{"city": "Paris", "unit": "celsius"}');
    expect(result.finishReason).toBe("tool_calls");
    expect(result.usage?.total_tokens).toBe(257);
    expect(result.problems).toEqual([]);
  });
});

describe("StreamAssembler", () => {
  const chunk = (delta: object, finish: string | null = null) =>
    JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });

  it("marks only the first content or tool-call payload as firstOutput", () => {
    const asm = new StreamAssembler();
    expect(asm.push(chunk({ role: "assistant", content: "" })).firstOutput).toBe(false);
    expect(asm.push(chunk({ reasoning: "thinking" })).firstOutput).toBe(false);
    expect(asm.push(chunk({ content: "Hi" })).firstOutput).toBe(true);
    expect(asm.push(chunk({ content: "!" })).firstOutput).toBe(false);
    expect(asm.result().reasoningChars).toBe(8);
  });

  it("reports invalid JSON, data after [DONE] and a changing finish_reason", () => {
    const asm = new StreamAssembler();
    asm.push("{not json");
    asm.push(chunk({}, "stop"));
    asm.push(chunk({}, "length"));
    asm.push("[DONE]");
    asm.push(chunk({ content: "late" }));
    expect(asm.result().problems).toEqual([
      "chunk is not valid JSON: {not json",
      "finish_reason changed from stop to length",
      "data received after [DONE]",
    ]);
  });

  it("ignores choices other than index 0", () => {
    const asm = new StreamAssembler();
    asm.push(JSON.stringify({ choices: [{ index: 1, delta: { content: "other" } }, { index: 0, delta: { content: "mine" } }] }));
    expect(asm.result().text).toBe("mine");
  });
});
