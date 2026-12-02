// Rebuilds complete tool calls from streamed `delta.tool_calls` fragments.
//
// In a stream, each tool call arrives in pieces. The first fragment for a call usually carries
// `index`, `id`, `type` and `function.name`; later fragments carry only `index` and a slice of
// `function.arguments`. Fragments for different calls can interleave, and `index` (not the
// order of arrival, not `id`) says which call a fragment belongs to.
// Reference: https://platform.openai.com/docs/api-reference/chat-streaming

export interface ToolCallDelta {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

export interface ToolCall {
  index: number;
  id: string | undefined;
  type: string | undefined;
  name: string;
  /** The raw arguments string. Parsing and schema validation happen in the tool_call check. */
  arguments: string;
}

export class ToolCallAccumulator {
  private readonly calls = new Map<number, ToolCall>();
  private lastIndex: number | undefined;
  private warnedMissingIndex = false;
  /** Protocol oddities seen while accumulating. They don't stop accumulation. */
  readonly problems: string[] = [];

  add(delta: ToolCallDelta): void {
    const index = this.resolveIndex(delta);
    let call = this.calls.get(index);
    if (!call) {
      call = { index, id: undefined, type: undefined, name: "", arguments: "" };
      this.calls.set(index, call);
    }

    if (delta.id) {
      if (call.id === undefined) call.id = delta.id;
      else if (call.id !== delta.id) {
        this.problems.push(`tool call ${index}: id changed from ${call.id} to ${delta.id}`);
      }
    }

    if (delta.type) call.type = delta.type;

    // Some providers repeat the name on every fragment. Appending it would give
    // "get_weatherget_weather", so the name is set once and later copies are only compared.
    const name = delta.function?.name;
    if (name) {
      if (call.name === "") call.name = name;
      else if (call.name !== name) {
        this.problems.push(`tool call ${index}: name changed from ${call.name} to ${name}`);
      }
    }

    const args = delta.function?.arguments;
    if (typeof args === "string") call.arguments += args;

    this.lastIndex = index;
  }

  /** The accumulated calls, sorted by index. */
  result(): ToolCall[] {
    return [...this.calls.values()].sort((a, b) => a.index - b.index);
  }

  // The spec requires `index`, but some servers leave it out. Fall back to a reasonable guess
  // and record that it was needed: a new id starts a new call, anything else continues the
  // most recent call.
  private resolveIndex(delta: ToolCallDelta): number {
    if (typeof delta.index === "number") return delta.index;

    if (!this.warnedMissingIndex) {
      this.problems.push("tool call delta without an index");
      this.warnedMissingIndex = true;
    }

    if (delta.id) {
      for (const call of this.calls.values()) {
        if (call.id === delta.id) return call.index;
      }
      return this.calls.size === 0 ? 0 : Math.max(...this.calls.keys()) + 1;
    }
    return this.lastIndex ?? 0;
  }
}
