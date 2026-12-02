// The check registry. Checks run in this order.

import { basicCheck } from "./basic.js";
import { errorsCheck } from "./errors.js";
import { streamingCheck } from "./streaming.js";
import { structuredOutputCheck } from "./structured-output.js";
import { toolCallCheck } from "./tool-call.js";
import type { Check } from "./types.js";
import { usageCheck } from "./usage.js";

export const ALL_CHECKS: Check[] = [
  basicCheck,
  streamingCheck,
  toolCallCheck,
  structuredOutputCheck,
  usageCheck,
  errorsCheck,
];

/** Pick checks by name, e.g. "basic,streaming". Throws on an unknown name. */
export function selectChecks(names: string | undefined): Check[] {
  if (!names) return ALL_CHECKS;
  const wanted = names.split(",").map((n) => n.trim()).filter(Boolean);
  return wanted.map((name) => {
    const check = ALL_CHECKS.find((c) => c.name === name);
    if (!check) {
      throw new Error(`unknown check "${name}" (available: ${ALL_CHECKS.map((c) => c.name).join(", ")})`);
    }
    return check;
  });
}
