# 2026-12-02: meta-llama/llama-3.1-8b-instruct, three providers

The full output of the run summarized in the main README's "Sample report" section.

```bash
endpoint-check run --base-url https://openrouter.ai/api/v1 \
  --model meta-llama/llama-3.1-8b-instruct \
  --provider groq --provider deepinfra/fp8 --provider coreweave/bf16 \
  --md report.md --json report.json --record recordings
```

- `report.md`: every check, part, reason, note and request id.
- `report.json`: the same data, machine-readable.
- `recordings/<provider>/`: the raw response body behind each request, unedited except that
  `--record` replaces the account's `user_id` with `[redacted]` (the API key never appears in a
  response). `.sse` files are streams, `.json` files are complete responses, and
  `.error.json` files are refused streaming requests.

This is one run on one day. Providers change their deployments, so a re-run can differ.
