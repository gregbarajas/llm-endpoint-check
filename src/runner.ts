// Runs checks in order and turns anything a check throws into an "error" result, so one
// broken check never stops the rest of the report.

import { BudgetExceededError } from "./budget.js";
import type { Check, CheckContext, CheckResult } from "./checks/types.js";

export interface TargetReport {
  /** The pinned OpenRouter provider, or undefined for an unpinned or direct run. */
  provider?: string;
  results: CheckResult[];
}

export interface RunReport {
  tool: "endpoint-check";
  version: string;
  startedAt: string;
  finishedAt: string;
  baseUrl: string;
  model: string;
  maxTokens: number;
  requestsUsed: number;
  requestBudget: number;
  targets: TargetReport[];
}

export async function runChecks(
  checks: Check[],
  ctx: CheckContext,
  onResult?: (result: CheckResult) => void,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    let result: CheckResult;
    try {
      result = await check.run(ctx);
    } catch (error) {
      result = errorResult(check.name, error);
    }
    results.push(result);
    onResult?.(result);
  }
  return results;
}

export function errorResult(check: string, error: unknown): CheckResult {
  let reason: string;
  if (error instanceof BudgetExceededError) reason = error.message;
  else if (error instanceof Error && error.name === "TimeoutError") reason = "request timed out (--timeout)";
  else if (error instanceof Error) reason = error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
  else reason = String(error);
  return { check, status: "error", reason, parts: [], requestIds: [], notes: [] };
}

export function hasFailures(report: RunReport): boolean {
  return report.targets.some((t) => t.results.some((r) => r.status === "fail" || r.status === "error"));
}
