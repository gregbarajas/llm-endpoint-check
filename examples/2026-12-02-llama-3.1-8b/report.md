# endpoint-check report

- Model: `meta-llama/llama-3.1-8b-instruct`
- Base URL: https://openrouter.ai/api/v1
- Run: 2026-12-02T04:20:53.753Z to 2026-12-02T04:20:59.824Z
- Requests used: 30 of 50, max_tokens 128
- Latency is one sample: the check's first request (ttft = time to first streamed token). The run's first request also includes connection setup.

| check | groq | deepinfra/fp8 | coreweave/bf16 |
| --- | --- | --- | --- |
| basic | PASS 236ms | PASS 161ms | PASS 139ms |
| streaming | PASS 335ms ttft 311ms | PASS 437ms ttft 333ms | PASS 227ms ttft 146ms |
| tool_call | PASS 246ms | UNSUPPORTED 42ms | FAIL 280ms |
| structured_output | UNSUPPORTED 39ms | UNSUPPORTED 29ms | PASS 308ms |
| usage | PASS 205ms | PASS 300ms | PASS 134ms |
| errors | PASS 57ms | PASS 27ms | PASS 28ms |

## groq

- **basic**: pass. finish_reason stop
  - served by: Groq
  - request id: `gen-1796185253-ZC8dEMj9MKnngB49YWCE`
- **streaming**: pass. 29 characters streamed
  - served by: Groq
  - note: 21 chunks
  - request id: `gen-1796185254-y71NIKyUVGPtwOrsfnaX`
- **tool_call**: pass. non_stream: pass, stream: pass, parallel: pass
  - non_stream: pass. 1 valid call(s) (`gen-1796185254-NjkA0bEnuGI30q1oaS1q`)
  - stream: pass. 1 valid call(s) (`gen-1796185254-F1wZC2T6oxqNZwZc6buN`)
  - parallel: pass. 2 valid calls (`gen-1796185254-kI0wnv0It5LP2NghnJRv`)
- **structured_output**: unsupported. json_schema unsupported; json_object fallback returned valid JSON
  - json_schema: unsupported. OpenRouter routing refused it (filter: Parameters); the request never reached groq (`gen-1796185255-xqbrbZFAZyGfHt13ll9u`)
  - json_object: pass. valid JSON matching the schema (`gen-1796185255-6154OZN31U6iCC0z9kNq`)
- **usage**: pass. non_stream: pass, stream: pass
  - non_stream: pass. prompt 43, completion 7, total 50 (`gen-1796185255-DM0melENeeKZZM5maVhA`)
  - stream: pass. prompt 43, completion 7, total 50 (`gen-1796185255-OWUZUUsa1z5Q5k4FHXNW`)
  - note: usage chunk had choices (OpenRouter style)
- **errors**: pass. bad_model: pass, bad_key: pass
  - bad_model: pass. HTTP 400: endpoint-check/this-model-does-not-exist is not a valid model ID (`gen-1796185255-t1gWYrwlndTpzX3Jv70W`)
  - bad_key: pass. HTTP 401: Missing Authentication header

## deepinfra/fp8

- **basic**: pass. finish_reason stop
  - served by: DeepInfra
  - request id: `gen-1796185255-J4k4cBMdtnCK9TQ3TDP8`
- **streaming**: pass. 20 characters streamed
  - served by: DeepInfra
  - note: 8 chunks
  - request id: `gen-1796185256-x90PJz25T0HGpwQ1bPzj`
- **tool_call**: unsupported. non_stream: unsupported, stream: unsupported, parallel: unsupported
  - non_stream: unsupported. OpenRouter routing refused it (filter: Tool Compatibility); the request never reached deepinfra/fp8 (`gen-1796185256-7uk6DNGjhmPkmUlP22TK`)
  - stream: unsupported. skipped: non_stream was unsupported
  - parallel: unsupported. skipped: non_stream was unsupported
- **structured_output**: unsupported. json_schema unsupported; json_object fallback returned valid JSON
  - json_schema: unsupported. OpenRouter routing refused it (filter: Parameters); the request never reached deepinfra/fp8 (`gen-1796185256-Te5V46NiX2CjvaICwSE4`)
  - json_object: pass. valid JSON matching the schema (`gen-1796185256-tB58fBe16WAjhol4Wq5C`)
- **usage**: pass. non_stream: pass, stream: pass
  - non_stream: pass. prompt 18, completion 6, total 24 (`gen-1796185257-1HCHC5eOvxfle7dadM3t`)
  - stream: pass. prompt 18, completion 6, total 24 (`gen-1796185257-zUA1f0iUJvgC1GTbq1Vx`)
  - note: usage chunk had choices (OpenRouter style)
- **errors**: pass. bad_model: pass, bad_key: pass
  - bad_model: pass. HTTP 400: endpoint-check/this-model-does-not-exist is not a valid model ID (`gen-1796185257-7fHlhV41Rf5yviCC38tD`)
  - bad_key: pass. HTTP 401: Missing Authentication header

## coreweave/bf16

- **basic**: pass. finish_reason stop
  - served by: CoreWeave
  - request id: `gen-1796185257-y1lXQ2EfMCs5zdAVtZRX`
- **streaming**: pass. 29 characters streamed
  - served by: CoreWeave
  - note: 13 chunks
  - request id: `gen-1796185257-0wsAh5jLhekh7Z94OgQ1`
- **tool_call**: fail. non_stream: call 0: arguments are not valid JSON (Unexpected non-whitespace character after JSON at position 36 (line 1 column 37)); content repeats the tool call as raw text: {"name": "get_weather", "parameters": {"city": "Paris", "unit": "celsius; stream: call 0: arguments are not valid JSON (Unexpected non-whitespace character after JSON at position 36 (line 1 column 37)); content repeats the tool call as raw text: {"name": "get_weather", "parameters": {"city": "Paris", "unit": "celsius; parallel: the model wrote 2 calls but the server returned 1
  - non_stream: fail. call 0: arguments are not valid JSON (Unexpected non-whitespace character after JSON at position 36 (line 1 column 37)); content repeats the tool call as raw text: {"name": "get_weather", "parameters": {"city": "Paris", "unit": "celsius (`gen-1796185258-m7706m0U0Izt6pcqGtEP`)
  - stream: fail. call 0: arguments are not valid JSON (Unexpected non-whitespace character after JSON at position 36 (line 1 column 37)); content repeats the tool call as raw text: {"name": "get_weather", "parameters": {"city": "Paris", "unit": "celsius (`gen-1796185258-i2R2rtT6lWVThapzTRh8`)
  - parallel: fail. the model wrote 2 calls but the server returned 1 (`gen-1796185258-NYoIbFtL7Tp266Ec7ln4`)
- **structured_output**: pass. json_schema honored
  - json_schema: pass. valid JSON matching the schema (`gen-1796185259-f34U8RBlK5O9fYLZXnga`)
- **usage**: pass. non_stream: pass, stream: pass
  - non_stream: pass. prompt 19, completion 6, total 25 (`gen-1796185259-PBjWBX2HOtLIhmVf9XgS`)
  - stream: pass. prompt 19, completion 6, total 25 (`gen-1796185259-mlBN1vYuFWbgI2IswUF4`)
  - note: usage chunk had choices (OpenRouter style)
- **errors**: pass. bad_model: pass, bad_key: pass
  - bad_model: pass. HTTP 400: endpoint-check/this-model-does-not-exist is not a valid model ID (`gen-1796185259-oSE8jROx7Ks4lXhE5ely`)
  - bad_key: pass. HTTP 401: Missing Authentication header
