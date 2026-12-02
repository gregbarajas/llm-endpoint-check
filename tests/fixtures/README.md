# Test fixtures

Hand-written raw SSE bodies, byte for byte what a server would send. They follow the wire
formats in the OpenAI streaming reference and OpenRouter's streaming docs
(https://openrouter.ai/docs/api-reference/streaming). They are not captured from a live
provider. To add a real capture, run with `--record <dir>` and copy the `.sse` file here.

| File | What it covers |
| --- | --- |
| `openai-basic.sse` | OpenAI-style stream: role chunk, multi-byte UTF-8 text, finish chunk, usage chunk with empty `choices`, `[DONE]` |
| `openrouter-comments.sse` | `: OPENROUTER PROCESSING` keep-alive comments, usage in a chunk that keeps one choice |
| `missing-done.sse` | Stream that stops without `[DONE]` and without a blank line after the last event |
| `midstream-error.sse` | Error after the stream started: top-level `error` and `finish_reason: "error"` |
| `tool-calls-out-of-order.sse` | Two parallel tool calls whose fragments interleave, index 1 first, two fragments in one chunk |

`.gitattributes` marks `*.sse` as binary-safe so git never rewrites their line endings.
