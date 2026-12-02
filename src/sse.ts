// Server-Sent Events parsing for streamed Chat Completions.
//
// Follows the parts of the WHATWG event-stream format that matter for LLM APIs:
// - a line ends in "\n", "\r\n" or a lone "\r", and a "\r\n" can be split across two reads
// - a blank line ends an event; several `data:` lines in one event are joined with "\n"
// - a line starting with ":" is a comment (OpenRouter sends ": OPENROUTER PROCESSING" keep-alives)
// - "data:x" and "data: x" mean the same thing (one leading space after the colon is dropped)
// Spec: https://html.spec.whatwg.org/multipage/server-sent-events.html#event-stream-interpretation
//
// The parser only knows about SSE. Interpreting "[DONE]" and the JSON chunks is the job of
// stream-assembler.ts.

export interface SseEvent {
  /** The `event:` field, if the server sent one. Chat Completions streams normally don't. */
  event?: string;
  data: string;
}

export interface SseStats {
  /** Comment lines seen, e.g. keep-alives. */
  comments: number;
  /** True when the stream ended with an event that was never closed by a blank line. */
  unterminated: boolean;
}

export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventName: string | undefined;
  comments = 0;

  /** Feed decoded text. Returns every event completed by this text. */
  feed(text: string): SseEvent[] {
    this.buffer += text;
    const events: SseEvent[] = [];
    let lineStart = 0;

    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i];
      if (ch !== "\n" && ch !== "\r") continue;

      // A "\r" at the very end might be the first half of "\r\n". Wait for the next read.
      if (ch === "\r" && i === this.buffer.length - 1) break;

      const line = this.buffer.slice(lineStart, i);
      if (ch === "\r" && this.buffer[i + 1] === "\n") i++;
      lineStart = i + 1;

      const event = this.processLine(line);
      if (event) events.push(event);
    }

    this.buffer = this.buffer.slice(lineStart);
    return events;
  }

  /**
   * Call once the stream has ended. The spec says to drop an event that was never closed by a
   * blank line; we return it anyway (so the text isn't lost) and report it as unterminated.
   */
  end(): { events: SseEvent[]; unterminated: boolean } {
    const events: SseEvent[] = [];
    if (this.buffer.length > 0) {
      const line = this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = "";
      const event = this.processLine(line);
      if (event) events.push(event);
    }
    const unterminated = this.dataLines.length > 0;
    const last = this.dispatch();
    if (last) events.push(last);
    return { events, unterminated };
  }

  private processLine(line: string): SseEvent | undefined {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) {
      this.comments++;
      return undefined;
    }

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") this.dataLines.push(value);
    else if (field === "event") this.eventName = value;
    // "id" and "retry" are valid SSE fields, but chat APIs don't use them. Unknown fields are
    // ignored, as the spec requires.
    return undefined;
  }

  private dispatch(): SseEvent | undefined {
    const eventName = this.eventName;
    this.eventName = undefined;
    if (this.dataLines.length === 0) return undefined;

    const event: SseEvent = { data: this.dataLines.join("\n") };
    if (eventName !== undefined) event.event = eventName;
    this.dataLines = [];
    return event;
  }
}

/**
 * Read SSE events from a byte stream, such as `response.body` from fetch.
 *
 * Bytes are decoded with a streaming TextDecoder, so a multi-byte UTF-8 character split across
 * two network reads still decodes correctly. TextDecoder also drops a leading byte-order mark.
 * `stats` is filled in as the stream is read; check it after the loop finishes.
 */
export async function* readSse(
  body: AsyncIterable<Uint8Array>,
  stats: SseStats = { comments: 0, unterminated: false },
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder("utf-8");
  const parser = new SseParser();

  for await (const bytes of body) {
    yield* parser.feed(decoder.decode(bytes, { stream: true }));
    stats.comments = parser.comments;
  }

  const tail = parser.feed(decoder.decode());
  const end = parser.end();
  stats.comments = parser.comments;
  stats.unterminated = end.unterminated;
  yield* tail;
  yield* end.events;
}
