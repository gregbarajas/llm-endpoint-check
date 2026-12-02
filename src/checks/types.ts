import type { ChatClient } from "../client.js";

export type Status = "pass" | "fail" | "unsupported" | "error";

/** One sub-test inside a check, e.g. the streaming half of tool_call. */
export interface PartResult {
  name: string;
  status: Status;
  reason: string;
  requestId?: string;
  latencyMs?: number;
}

export interface CheckResult {
  check: string;
  status: Status;
  reason: string;
  parts: PartResult[];
  requestIds: string[];
  /** Latency of the check's first request, in ms. */
  latencyMs?: number;
  /** Time to first token, for checks that stream. */
  ttftMs?: number;
  /** Observations that don't change the status. */
  notes: string[];
  /** The provider the response said served it, when the endpoint reports one. */
  servedBy?: string;
}

export interface CheckContext {
  client: ChatClient;
  maxTokens: number;
}

export interface Check {
  name: string;
  description: string;
  /** The most requests one run of this check makes, retries not counted. Used for the cost estimate. */
  maxRequests: number;
  run(ctx: CheckContext): Promise<CheckResult>;
}
