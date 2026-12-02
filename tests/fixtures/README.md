# Test fixtures

Raw response bodies, byte for byte what a server sent or would send. There are two kinds:

- **Hand-written** (the first table) follow the wire formats in the OpenAI streaming reference
  and OpenRouter's streaming docs (https://openrouter.ai/docs/api-reference/streaming). They
  cover edge cases on purpose.
- **Captured** (the second table) are unedited `--record` output from real runs through
  OpenRouter. `--record` removes the API key and the account's `user_id`.

To add a capture, run with `--record <dir>` and copy the file here.

| File | What it covers |
| --- | --- |
| `openai-basic.sse` | OpenAI-style stream: role chunk, multi-byte UTF-8 text, finish chunk, usage chunk with empty `choices`, `[DONE]` |
| `openrouter-comments.sse` | `: OPENROUTER PROCESSING` keep-alive comments, usage in a chunk that keeps one choice |
| `missing-done.sse` | Stream that stops without `[DONE]` and without a blank line after the last event |
| `midstream-error.sse` | Error after the stream started: top-level `error` and `finish_reason: "error"` |
| `tool-calls-out-of-order.sse` | Two parallel tool calls whose fragments interleave, index 1 first, two fragments in one chunk |

| Captured file | Source | What it shows |
| --- | --- | --- |
| `coreweave-tool-call.json` | `coreweave/bf16`, `meta-llama/llama-3.1-8b-instruct`, 2026-12-01 | `arguments` holds the same JSON object twice; the raw tool-call text leaks into `content` |
| `coreweave-tool-call-stream.sse` | same | The leaked text streams as `content`, then the full arguments object arrives in two fragments |
| `coreweave-tool-call-parallel.json` | same | The model wrote two calls (both are in the leaked `content`) but only one came back in `tool_calls` |

`.gitattributes` marks `*.sse` as binary-safe so git never rewrites their line endings.
