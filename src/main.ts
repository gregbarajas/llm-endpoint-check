// endpoint-check command line. Argument parsing uses node:util parseArgs, so there's no CLI
// dependency. cli.ts is the executable entry point.

import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { RequestBudget } from "./budget.js";
import { ALL_CHECKS, selectChecks } from "./checks/index.js";
import type { Check } from "./checks/types.js";
import { ChatClient, isOpenRouterUrl } from "./client.js";
import { renderConsole, renderMarkdown } from "./report.js";
import { hasFailures, runChecks, type RunReport, type TargetReport } from "./runner.js";
import { VERSION } from "./version.js";

const USAGE = `endpoint-check ${VERSION}

Usage:
  endpoint-check run --base-url <url> --model <id> [options]
  endpoint-check checks

Options for run:
  --base-url <url>        OpenAI-compatible base URL, e.g. https://openrouter.ai/api/v1
  --model <id>            Model id to test
  --provider <slug>       OpenRouter provider to pin (repeatable; one run per provider)
  --checks <a,b>          Run only these checks (default: all)
  --api-key-env <name>    Env var holding the API key (default: OPENROUTER_API_KEY)
  --max-requests <n>      Hard cap on HTTP requests, retries included (default: 50)
  --max-tokens <n>        max_tokens for each request (default: 128)
  --timeout <seconds>     Per-request timeout (default: 60)
  --retries <n>           Retries on 408/429/5xx and network errors (default: 2)
  --json <path>           Write the full report as JSON
  --md <path>             Write the report as Markdown
  --record <dir>          Save raw response bodies (for building test fixtures)
  --dry-run               Print the plan and request estimate, then exit
`;

export interface RunArgs {
  baseUrl: string;
  model: string;
  providers: string[];
  checks: Check[];
  apiKeyEnv: string;
  maxRequests: number;
  maxTokens: number;
  timeoutMs: number;
  retries: number;
  jsonPath?: string;
  mdPath?: string;
  recordDir?: string;
  dryRun: boolean;
}

class UsageError extends Error {}

function positiveInt(name: string, value: string | undefined, fallback: number, allowZero = false): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < (allowZero ? 0 : 1)) throw new UsageError(`--${name} must be a ${allowZero ? "non-negative" : "positive"} integer`);
  return n;
}

export function parseRunArgs(args: string[]): RunArgs {
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      "base-url": { type: "string" },
      model: { type: "string" },
      provider: { type: "string", multiple: true },
      checks: { type: "string" },
      "api-key-env": { type: "string" },
      "max-requests": { type: "string" },
      "max-tokens": { type: "string" },
      timeout: { type: "string" },
      retries: { type: "string" },
      json: { type: "string" },
      md: { type: "string" },
      record: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });

  const baseUrl = values["base-url"];
  const model = values.model;
  if (!baseUrl) throw new UsageError("--base-url is required");
  if (!model) throw new UsageError("--model is required");
  try {
    new URL(baseUrl);
  } catch {
    throw new UsageError(`--base-url is not a valid URL: ${baseUrl}`);
  }

  const providers = values.provider ?? [];
  if (providers.length > 0 && !isOpenRouterUrl(baseUrl)) {
    throw new UsageError("--provider only works with an OpenRouter base URL");
  }

  let checks: Check[];
  try {
    checks = selectChecks(values.checks);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }

  return {
    baseUrl,
    model,
    providers,
    checks,
    apiKeyEnv: values["api-key-env"] ?? "OPENROUTER_API_KEY",
    maxRequests: positiveInt("max-requests", values["max-requests"], 50),
    maxTokens: positiveInt("max-tokens", values["max-tokens"], 128),
    timeoutMs: positiveInt("timeout", values.timeout, 60) * 1000,
    retries: positiveInt("retries", values.retries, 2, true),
    jsonPath: values.json,
    mdPath: values.md,
    recordDir: values.record,
    dryRun: values["dry-run"] ?? false,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** The most requests a run can make before retries. */
export function estimateRequests(checks: Check[], targetCount: number): number {
  return checks.reduce((sum, check) => sum + check.maxRequests, 0) * targetCount;
}

async function run(args: RunArgs): Promise<number> {
  const targets: (string | undefined)[] = args.providers.length > 0 ? args.providers : [undefined];
  const estimate = estimateRequests(args.checks, targets.length);

  console.log(
    `Plan: ${plural(args.checks.length, "check")} x ${plural(targets.length, "target")} = up to ${plural(estimate, "request")} ` +
      `(max_tokens ${args.maxTokens}; retries also count against --max-requests ${args.maxRequests}).`,
  );
  if (estimate > args.maxRequests) {
    console.error(`The estimate is over --max-requests ${args.maxRequests}. Raise it or run fewer checks or providers.`);
    return 2;
  }
  if (args.dryRun) return 0;

  const apiKey = process.env[args.apiKeyEnv];
  if (!apiKey) {
    console.error(`Set ${args.apiKeyEnv} to your API key (see .env.example).`);
    return 2;
  }

  const budget = new RequestBudget(args.maxRequests);
  const startedAt = new Date().toISOString();
  const targetReports: TargetReport[] = [];

  for (const provider of targets) {
    console.log(`\nRunning against ${provider ?? args.baseUrl}...`);
    const client = new ChatClient({
      baseUrl: args.baseUrl,
      apiKey,
      model: args.model,
      provider,
      budget,
      timeoutMs: args.timeoutMs,
      recordDir: args.recordDir,
      retry: {
        maxRetries: args.retries,
        baseDelayMs: 500,
        rateLimitBaseDelayMs: 2000,
        maxDelayMs: 20_000,
        onRetry: ({ attempt, delayMs, reason }) =>
          console.log(`  retry ${attempt} after ${reason}, waiting ${delayMs}ms`),
      },
    });
    const results = await runChecks(args.checks, { client, maxTokens: args.maxTokens }, (r) =>
      console.log(`  ${r.check}: ${r.status}`),
    );
    targetReports.push({ provider, results });
  }

  const report: RunReport = {
    tool: "endpoint-check",
    version: VERSION,
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: args.baseUrl,
    model: args.model,
    maxTokens: args.maxTokens,
    requestsUsed: budget.used,
    requestBudget: budget.max,
    targets: targetReports,
  };

  console.log(`\n${renderConsole(report)}`);
  if (args.jsonPath) await writeFile(args.jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  if (args.mdPath) await writeFile(args.mdPath, renderMarkdown(report));
  return hasFailures(report) ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "checks") {
      for (const check of ALL_CHECKS) console.log(`${check.name.padEnd(18)} ${check.description}`);
      return 0;
    }
    if (command === "run") return await run(parseRunArgs(rest));
    if (command === "--help" || command === "-h" || command === undefined) {
      console.log(USAGE);
      return command === undefined ? 2 : 0;
    }
    throw new UsageError(`unknown command "${command}"`);
  } catch (error) {
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`${(error as Error).message}\n\n${USAGE}`);
      return 2;
    }
    throw error;
  }
}
