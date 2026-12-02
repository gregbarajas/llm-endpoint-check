// Renders a RunReport as a console table and as Markdown. The JSON report is the RunReport
// itself.

import type { CheckResult } from "./checks/types.js";
import type { RunReport, TargetReport } from "./runner.js";

// Each number is one request, so it's a sample, not a benchmark. The very first request of a
// run also pays for DNS, TCP and TLS setup, which inflates the first target's basic latency.
const LATENCY_LEGEND =
  "Latency is one sample: the check's first request (ttft = time to first streamed token). " +
  "The run's first request also includes connection setup.";

export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "";
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function targetName(target: TargetReport): string {
  return target.provider ?? "(no provider pin)";
}

function cell(result: CheckResult | undefined): string {
  if (!result) return "";
  const parts = [result.status.toUpperCase(), formatMs(result.latencyMs)];
  if (result.ttftMs !== undefined) parts.push(`ttft ${formatMs(result.ttftMs)}`);
  return parts.filter(Boolean).join(" ");
}

/** Rows are checks, columns are targets. */
function matrix(report: RunReport): string[][] {
  const checkNames = [...new Set(report.targets.flatMap((t) => t.results.map((r) => r.check)))];
  const header = ["check", ...report.targets.map(targetName)];
  const rows = checkNames.map((name) => [
    name,
    ...report.targets.map((t) => cell(t.results.find((r) => r.check === name))),
  ]);
  return [header, ...rows];
}

export function renderConsole(report: RunReport): string {
  const table = matrix(report);
  const widths = table[0].map((_, col) => Math.max(...table.map((row) => row[col].length)));
  const lines = table.map((row) => row.map((value, col) => value.padEnd(widths[col])).join("   ").trimEnd());
  lines.splice(1, 0, widths.map((w) => "-".repeat(w)).join("   "));

  const out = [
    `model ${report.model} at ${report.baseUrl}`,
    `requests used: ${report.requestsUsed} of ${report.requestBudget}`,
    LATENCY_LEGEND,
    "",
    ...lines,
    "",
  ];

  for (const target of report.targets) {
    out.push(`${targetName(target)}:`);
    for (const result of target.results) {
      out.push(`  ${result.check}: ${result.status} - ${result.reason}`);
      if (result.status !== "pass") {
        for (const p of result.parts) out.push(`    ${p.name}: ${p.status} - ${p.reason}`);
      }
      if (result.servedBy) out.push(`    served by: ${result.servedBy}`);
      for (const note of result.notes) out.push(`    note: ${note}`);
      if (result.status !== "pass" && result.requestIds.length > 0) {
        out.push(`    request ids: ${result.requestIds.join(", ")}`);
      }
    }
  }
  return out.join("\n");
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

export function renderMarkdown(report: RunReport): string {
  const table = matrix(report);
  const out = [
    "# endpoint-check report",
    "",
    `- Model: \`${report.model}\``,
    `- Base URL: ${report.baseUrl}`,
    `- Run: ${report.startedAt} to ${report.finishedAt}`,
    `- Requests used: ${report.requestsUsed} of ${report.requestBudget}, max_tokens ${report.maxTokens}`,
    `- ${LATENCY_LEGEND}`,
    "",
    `| ${table[0].map(escapeCell).join(" | ")} |`,
    `| ${table[0].map(() => "---").join(" | ")} |`,
    ...table.slice(1).map((row) => `| ${row.map(escapeCell).join(" | ")} |`),
    "",
  ];

  for (const target of report.targets) {
    out.push(`## ${targetName(target)}`, "");
    for (const result of target.results) {
      out.push(`- **${result.check}**: ${result.status}. ${result.reason}`);
      for (const p of result.parts) {
        const id = p.requestId ? ` (\`${p.requestId}\`)` : "";
        out.push(`  - ${p.name}: ${p.status}. ${p.reason}${id}`);
      }
      if (result.servedBy) out.push(`  - served by: ${result.servedBy}`);
      for (const note of result.notes) out.push(`  - note: ${note}`);
      if (result.parts.length === 0 && result.requestIds.length > 0) {
        out.push(`  - request id: \`${result.requestIds.join("`, `")}\``);
      }
    }
    out.push("");
  }
  return out.join("\n");
}
