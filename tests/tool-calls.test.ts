import { describe, expect, it } from "vitest";
import { ToolCallAccumulator } from "../src/tool-calls.js";
import { assembleFixture } from "./helpers.js";

describe("ToolCallAccumulator", () => {
  it("concatenates argument fragments for one call", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: "" } });
    acc.add({ index: 0, function: { arguments: '{"city":' } });
    acc.add({ index: 0, function: { arguments: '"Paris"}' } });
    expect(acc.result()).toEqual([
      { index: 0, id: "call_1", type: "function", name: "get_weather", arguments: '{"city":"Paris"}' },
    ]);
    expect(acc.problems).toEqual([]);
  });

  it("groups by index when calls interleave and returns them sorted", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 1, id: "b", function: { name: "f", arguments: "[1" } });
    acc.add({ index: 0, id: "a", function: { name: "f", arguments: "[0" } });
    acc.add({ index: 1, function: { arguments: "]" } });
    acc.add({ index: 0, function: { arguments: "]" } });
    expect(acc.result().map((c) => [c.index, c.id, c.arguments])).toEqual([
      [0, "a", "[0]"],
      [1, "b", "[1]"],
    ]);
  });

  it("does not repeat a name that is sent on every fragment", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 0, id: "a", function: { name: "get_weather", arguments: "{" } });
    acc.add({ index: 0, function: { name: "get_weather", arguments: "}" } });
    expect(acc.result()[0].name).toBe("get_weather");
    expect(acc.problems).toEqual([]);
  });

  it("records a name or id that changes mid-call", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 0, id: "a", function: { name: "one" } });
    acc.add({ index: 0, id: "b", function: { name: "two" } });
    expect(acc.problems).toEqual([
      "tool call 0: id changed from a to b",
      "tool call 0: name changed from one to two",
    ]);
  });

  it("falls back to ids and the last call when index is missing, and says so once", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ id: "a", function: { name: "f", arguments: "{" } });
    acc.add({ function: { arguments: "}" } });
    acc.add({ id: "b", function: { name: "f", arguments: "{}" } });
    expect(acc.result().map((c) => [c.index, c.id, c.arguments])).toEqual([
      [0, "a", "{}"],
      [1, "b", "{}"],
    ]);
    expect(acc.problems).toEqual(["tool call delta without an index"]);
  });
});

describe("tool calls from a stream fixture", () => {
  it("rebuilds two interleaved calls at every read size", async () => {
    for (const size of [1, 9, 1000]) {
      const { result } = await assembleFixture("tool-calls-out-of-order.sse", size);
      expect(result.toolCalls).toEqual([
        { index: 0, id: "call_a", type: "function", name: "get_weather", arguments: '{"city":"Paris","unit":"celsius"}' },
        { index: 1, id: "call_b", type: "function", name: "get_weather", arguments: '{"city":"Tokyo","unit":"celsius"}' },
      ]);
      expect(result.finishReason).toBe("tool_calls");
      expect(result.problems).toEqual([]);
    }
  });
});
