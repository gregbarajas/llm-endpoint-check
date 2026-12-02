# llm-endpoint-check

[![CI](https://github.com/gregbarajas/llm-endpoint-check/actions/workflows/ci.yml/badge.svg)](https://github.com/gregbarajas/llm-endpoint-check/actions/workflows/ci.yml)

A conformance checker for OpenAI-compatible Chat Completions endpoints. It runs a fixed set of
checks against an endpoint and prints a pass/fail report with latency. Pointed at OpenRouter,
it can run the same suite once per provider for one model, so you can compare those providers
side by side.

## Why

Two providers serving "the same model" often don't behave the same on the wire. One streams
usage and another doesn't. One returns tool-call arguments as a JSON string and another as an
object. One honors `response_format` and another quietly ignores it, or ends a tool call with
`finish_reason: "stop"`. Clients built against one provider then break on the other. This
tool sends each provider the same small requests, checks the responses against the spec and
records what differs, with request ids to quote when you report a problem.

## Install

Requires Node.js 20.19 or newer. The command it installs is `endpoint-check`.

```bash
git clone <this repo> llm-endpoint-check && cd llm-endpoint-check
npm install
npm run build
```

## Usage

The API key is read from an environment variable only (`OPENROUTER_API_KEY` by default). Copy
`.env.example` to `.env`, fill it in, and pass it with Node's `--env-file`:

```bash
node --env-file=.env dist/cli.js run \
  --base-url https://openrouter.ai/api/v1 \
  --model <model-id> \
  --provider <provider-slug> --provider <another-slug> \
  --json report.json --md report.md
```

Each `--provider` gets its own run, pinned to that provider with no fallbacks. Leave out
`--provider` to let OpenRouter route normally.

To check a provider's own endpoint directly, point `--base-url` at it and name the env var that
holds its key:

```bash
node --env-file=.env dist/cli.js run --base-url https://api.example.com/v1 \
  --model <model-id> --api-key-env EXAMPLE_API_KEY
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--base-url` | required | OpenAI-compatible base URL; `/chat/completions` is appended |
| `--model` | required | Model id |
| `--provider` | none | OpenRouter provider slug to pin; repeat for several providers |
| `--checks` | all | Comma-separated subset, e.g. `basic,streaming` |
| `--api-key-env` | `OPENROUTER_API_KEY` | Env var that holds the key |
| `--max-requests` | 50 | Hard cap on HTTP requests for the whole run, retries included |
| `--max-tokens` | 128 | `max_tokens` for each request |
| `--timeout` | 60 | Per-request timeout in seconds |
| `--retries` | 2 | Retries on 408, 429, 5xx and network errors |
| `--json`, `--md` | none | Write the report as JSON or Markdown |
| `--record` | none | Save raw response bodies to a folder, with the key and `user_id` removed (see Design notes) |
| `--dry-run` | off | Print the plan and request estimate, then exit |

Before sending anything, the tool prints how many requests the run can make at most. If that
estimate is over `--max-requests`, it stops without sending any. The exit code is 0 when
nothing failed, 1 when any check failed or errored, and 2 for usage errors.

Each latency in the report is a single request, so read it as a sample, not a benchmark. The
first request of a run also pays for connection setup, which inflates the first provider's
`basic` number.

`endpoint-check checks` lists the checks.

## Checks

Each check returns `pass`, `fail`, `unsupported` or `error`, with a short reason and the request
id (OpenRouter's `X-Generation-Id` header, else `x-request-id`, else the body `id`). Checks made
of several requests also report each part.

| Check | Requests | What it verifies |
| --- | --- | --- |
| `basic` | 1 | A non-streaming completion has `choices[0].message` with role `assistant`, string or null `content`, and a standard `finish_reason`. A 200 response that carries an `error` object fails. |
| `streaming` | 1 | The SSE stream parses, every chunk is JSON, the stream ends with `data: [DONE]`, text arrives, and a chunk has a `finish_reason`. Mid-stream errors (HTTP 200 plus an `error` chunk) fail. Records time to first token. |
| `tool_call` | 1–3 | The model calls `get_weather` with arguments that are a JSON string matching the schema, with `finish_reason: "tool_calls"`, both non-streaming and streaming (fragments accumulated by `index`). Raw tool-call JSON in `content` fails; plain text there is only noted. It also asks for two calls at once: one call back marks that part `unsupported` (which doesn't fail the check), unless the leaked text shows the model made two and the server dropped one. If the first request is refused, the other two are skipped. |
| `structured_output` | 1–2 | `response_format: json_schema` returns content that parses and matches the schema. If json_schema is rejected or its output is wrong, it also tries `json_object`. If json_schema was accepted but not honored, the check fails. |
| `usage` | 2 | `prompt_tokens`, `completion_tokens` and `total_tokens` are present, are non-negative integers, aren't zero where tokens were clearly used, and add up. Checked in a normal response and at the end of a stream. |
| `errors` | 2 | A nonexistent model returns 400 or 404, and a bad key returns 401, each with `error.message` in the body. |

The retry policy (honor `Retry-After` on 429 and 5xx, capped exponential backoff that starts at
2s for 429s and 0.5s otherwise and always waits at least half the computed delay, no retry on
other 4xx or on timeouts) can't be triggered on demand against a live endpoint, so the unit
tests in `tests/retry.test.ts` cover it.

`unsupported` means the request was refused, not that it was answered wrongly, and the reason
says who refused it. With a pinned provider, OpenRouter answers 404 when its routing filters
remove that provider, for example "Tool Compatibility" when the provider isn't listed as
supporting tools. Those requests never reach the provider, so the result reflects what
OpenRouter lists for it, not a test of the provider itself. Plain endpoints usually answer 400
with a message naming the parameter.

## Adding a check

1. Create `src/checks/my-check.ts` that exports a `Check` (`src/checks/types.ts`): a `name`, a
   `description`, `maxRequests` (used for the cost estimate) and `run(ctx)`, which returns a
   `CheckResult`.
2. Make requests with `ctx.client.complete(body, { label })` or `ctx.client.stream(body, { label })`.
   The client adds the model, provider pinning, retries and the request budget for you.
3. Reuse the helpers in `src/checks/common.ts`: `classifyHttpFailure` for non-200 answers,
   `consumeStream` and `streamProblems` for streams, `part` and `aggregate` for multi-part checks.
4. Add it to `ALL_CHECKS` in `src/checks/index.ts`.
5. Add a test in `tests/checks.test.ts` against the fake fetch, with a fixture if it streams.

## Sample report

One run on 2026-12-02 (UTC): `meta-llama/llama-3.1-8b-instruct` through OpenRouter, pinned to
three providers, 30 requests, `max_tokens` 128. It's a snapshot of those providers on that day,
not a lasting verdict. Each latency is a single request, so don't rank providers by it.

```bash
endpoint-check run --base-url https://openrouter.ai/api/v1 \
  --model meta-llama/llama-3.1-8b-instruct \
  --provider groq --provider deepinfra/fp8 --provider coreweave/bf16 --md report.md
```

| check | groq | deepinfra/fp8 | coreweave/bf16 |
| --- | --- | --- | --- |
| basic | PASS 236ms | PASS 161ms | PASS 139ms |
| streaming | PASS 335ms ttft 311ms | PASS 437ms ttft 333ms | PASS 227ms ttft 146ms |
| tool_call | PASS 246ms | UNSUPPORTED 42ms | FAIL 280ms |
| structured_output | UNSUPPORTED 39ms | UNSUPPORTED 29ms | PASS 308ms |
| usage | PASS 205ms | PASS 300ms | PASS 134ms |
| errors | PASS 57ms | PASS 27ms | PASS 28ms |

What it found:

- **coreweave/bf16 tool calls are broken.** `function.arguments` holds the same JSON object
  twice (`{"city": "Paris", "unit": "celsius"}{"city": "Paris", "unit": "celsius"}`), so
  `JSON.parse` fails. The model's raw tool-call text also leaks into `content`. For the parallel
  request, the leaked text holds two calls but `tool_calls` has only one. The same responses
  came back in three separate runs; they are saved as regression fixtures in `tests/fixtures/`.
- **coreweave/bf16 is also the only one of the three that took `json_schema`** structured output.
  On groq and deepinfra/fp8, OpenRouter's routing refused it before the request reached the
  provider; plain `json_object` mode worked on both.
- **deepinfra/fp8 doesn't offer tools** for this model: OpenRouter's routing refused the request
  (filter: Tool Compatibility).
- **groq passed tool calls**, including two calls in parallel.
- Streaming, usage and error responses passed on all three. All three put streamed usage in a
  final chunk that keeps one choice, which is OpenRouter's documented format.

So no single provider was best for this model: the one with schema support had broken tool
calls.

The full report, with every reason and request id, and the raw response behind each request are
in [`examples/2026-12-02-llama-3.1-8b/`](examples/2026-12-02-llama-3.1-8b/).

## Design notes

**The SSE parser** (`src/sse.ts`) follows the WHATWG event-stream rules instead of splitting on
`"\n\n"`. Lines can end in `\n`, `\r\n` or a lone `\r`. A `\r\n` can be split across two network
reads, so a trailing `\r` waits for the next read. A `data:` line may or may not have a space
after the colon. Several `data:` lines in one event are joined, and comment lines (`:` prefix,
which is how OpenRouter sends `: OPENROUTER PROCESSING` keep-alives) are counted and skipped. If
the stream ends with an event that was never closed by a blank line, the parser still returns
that event but marks the stream as unterminated. Bytes are decoded with a streaming
`TextDecoder`, so a multi-byte UTF-8 character split across reads doesn't turn into garbage.
`[DONE]` is not an SSE concept; `src/stream-assembler.ts` handles it, along with the JSON
chunks.

**Tool-call accumulation** (`src/tool-calls.ts`) groups fragments by `index`, never by arrival
order, because parallel calls interleave. The name is set once, not appended, because some
servers repeat it on every fragment. A missing `index` falls back to the `id` or the most recent
call, and that fallback is recorded as a problem.

**Fixtures.** The parser, accumulator and retry logic are tested on raw SSE bodies in
`tests/fixtures/` and on a fake `fetch`, so CI needs no key and no network. The fixtures cover
the cases that break naive clients: reads split at every byte size, CRLF endings, keep-alive
comments, a missing `[DONE]`, a mid-stream error and out-of-order tool-call indices. They are
hand-written to the documented formats. Real captures from `--record <dir>` (which removes the
key and OpenRouter's `user_id`) sit next to them as regression tests: the first real run turned
up a provider returning duplicated tool-call arguments, and that exact response is now a test.
`tests/fixtures/README.md` lists which fixtures are which.

**OpenRouter specifics**, each cited in the code next to where it's used:
- Pinning uses `provider: { order: [slug], allow_fallbacks: false, require_parameters: true }`.
  Without `require_parameters`, a provider may ignore a parameter it doesn't support, and an
  ignored `response_format` would look like a model problem.
  ([provider routing](https://openrouter.ai/docs/features/provider-routing))
- Usage is always returned. When streaming, it arrives in the last chunk before `[DONE]`, and
  that chunk keeps one choice instead of OpenAI's empty `choices`. `stream_options.include_usage`
  is deprecated there and has no effect, so it is only sent to other endpoints.
  ([usage accounting](https://openrouter.ai/docs/use-cases/usage-accounting),
  [streaming](https://openrouter.ai/docs/api-reference/streaming))
- An error after a stream starts arrives as a chunk with `error` and `finish_reason: "error"`,
  while the HTTP status stays 200. ([streaming](https://openrouter.ai/docs/api-reference/streaming))

**Cost guard.** Requests use `max_tokens` 128 by default (the parallel tool-call request gets
twice that). A check skips requests that would be refused the same way as an earlier one. Every attempt, retries included, counts against `--max-requests`, and the run
prints its request estimate before sending anything. A reasoning model can spend the whole
`max_tokens` on reasoning and return no text; the report says so and suggests raising
`--max-tokens` rather than calling it a failure of the endpoint without explanation.

**Out of scope:** multimodal input, embeddings, the Responses and Messages APIs, load or
throughput testing, and judging answer quality. The checks test the protocol, not the model.

## License

MIT
