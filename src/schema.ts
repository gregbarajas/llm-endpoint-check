// JSON Schema validation for tool arguments and structured output. The schemas we send to the
// model are the same objects we validate the answers against.

import { Ajv, type ValidateFunction } from "ajv";

const ajv = new Ajv({ allErrors: true });

export function compileSchema(schema: object): ValidateFunction {
  return ajv.compile(schema);
}

/** Validate a value and return a readable error string, or undefined when it's valid. */
export function schemaErrors(validate: ValidateFunction, value: unknown): string | undefined {
  if (validate(value)) return undefined;
  return ajv.errorsText(validate.errors, { dataVar: "value" });
}
