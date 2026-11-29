import { z } from "zod";

/**
 * Parses a value with a Zod schema.
 * @param schema - Schema the value must match
 * @param value - Value to parse
 * @param message - Start of the error message, e.g. `"Invalid prepare options:"`
 * @returns The parsed value
 * @throws {Error} If the value doesn't match: `message` followed by each problem and its path
 */
export function parseWithSchema<T extends z.ZodType>(
  schema: T,
  value: unknown,
  message: string,
): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(`${message}\n${z.prettifyError(result.error)}`, {
      cause: result.error,
    });
  }
  return result.data;
}
