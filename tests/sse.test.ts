import { describe, expect, it } from "vitest";
import { SseParser } from "../src/sse.js";
import { collectSse, fixtureBytes } from "./helpers.js";

const FIXTURES = [
  "openai-basic.sse",
  "openrouter-comments.sse",
  "missing-done.sse",
  "midstream-error.sse",
  "tool-calls-out-of-order.sse",
  "coreweave-tool-call-stream.sse",
];

describe("SseParser", () => {
  it("parses data lines, joins multi-line data and skips comments", () => {
    const parser = new SseParser();
    const events = parser.feed(": keep-alive\ndata: one\ndata: two\n\ndata: three\n\n");
    expect(events).toEqual([{ data: "one\ntwo" }, { data: "three" }]);
    expect(parser.comments).toBe(1);
  });

  it("treats 'data:x' and 'data: x' the same and keeps further spaces", () => {
    const parser = new SseParser();
    expect(parser.feed("data:x\n\ndata:  y\n\n")).toEqual([{ data: "x" }, { data: " y" }]);
  });

  it("keeps the event name and ignores id, retry and unknown fields", () => {
    const parser = new SseParser();
    const events = parser.feed("event: error\nid: 7\nretry: 100\nfoo: bar\ndata: {}\n\n");
    expect(events).toEqual([{ event: "error", data: "{}" }]);
  });

  it("does not dispatch an event with no data lines", () => {
    const parser = new SseParser();
    expect(parser.feed("event: ping\n\n")).toEqual([]);
  });

  it("handles CRLF and lone CR line endings", () => {
    const parser = new SseParser();
    expect(parser.feed("data: a\r\n\r\ndata: b\r\rdata: c\n\n")).toEqual([
      { data: "a" },
      { data: "b" },
      { data: "c" },
    ]);
  });

  it("waits when a read ends between \\r and \\n", () => {
    const parser = new SseParser();
    expect(parser.feed("data: a\r")).toEqual([]);
    expect(parser.feed("\n\r")).toEqual([]);
    expect(parser.feed("\n")).toEqual([{ data: "a" }]);
  });

  it("returns an unterminated final event at end of stream and says so", () => {
    const parser = new SseParser();
    expect(parser.feed("data: complete\n\ndata: partial")).toEqual([{ data: "complete" }]);
    expect(parser.end()).toEqual({ events: [{ data: "partial" }], unterminated: true });
  });

  it("reports a clean end when everything was terminated", () => {
    const parser = new SseParser();
    parser.feed("data: a\n\n");
    expect(parser.end()).toEqual({ events: [], unterminated: false });
  });
});

describe("readSse on fixtures", () => {
  // The main property: how the bytes are split across reads never changes the result. Size 1
  // splits every multi-byte UTF-8 character (ö, —, 👋) and every "\r\n".
  for (const name of FIXTURES) {
    it(`${name} parses the same at every read size`, async () => {
      const bytes = fixtureBytes(name);
      const whole = await collectSse(bytes);
      for (const size of [1, 2, 3, 5, 7, 13, 64]) {
        expect(await collectSse(bytes, size)).toEqual(whole);
      }
    });
  }

  it("parses the same with CRLF line endings", async () => {
    const lf = fixtureBytes("openai-basic.sse");
    const crlf = new TextEncoder().encode(new TextDecoder().decode(lf).replaceAll("\n", "\r\n"));
    expect((await collectSse(crlf, 3)).events).toEqual((await collectSse(lf)).events);
  });

  it("counts keep-alive comments", async () => {
    const { stats } = await collectSse(fixtureBytes("openrouter-comments.sse"), 4);
    expect(stats.comments).toBe(2);
  });

  it("flags a stream whose last event has no blank line", async () => {
    const { events, stats } = await collectSse(fixtureBytes("missing-done.sse"), 5);
    expect(stats.unterminated).toBe(true);
    expect(events).toHaveLength(3);
  });

  it("drops a leading byte-order mark", async () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("data: x\n\n")]);
    expect((await collectSse(bytes, 1)).events).toEqual([{ data: "x" }]);
  });
});
