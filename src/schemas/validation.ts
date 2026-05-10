import { Ajv, type ErrorObject } from "ajv";

const ajv = new Ajv({
  allErrors: true,
  allowUnionTypes: true
});

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  if (!errors || errors.length === 0) {
    return "unknown validation error";
  }

  return errors
    .map((error) => {
      const path = error.instancePath || "/";
      return `${path} ${error.message ?? "is invalid"}`;
    })
    .join("; ");
}

export function validateJson<T>(schema: object, value: unknown): T {
  const validate = ajv.compile(schema);
  if (!validate(value)) {
    throw new Error(`JSON schema validation failed: ${formatErrors(validate.errors)}`);
  }

  return value as T;
}
