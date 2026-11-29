import zod from "zod";
import { parseWithSchema } from "../utils/schema.js";

/**
 * Validates Versu configuration against Zod schema for type safety and correctness.
 * Ensures all configuration values conform to expected types and constraints,
 * providing detailed error messages for any validation failures.
 */
export class ConfigurationValidator<T> {
  constructor(private readonly configSchema: zod.ZodType<T>) {}

  /**
   * Validates configuration against the schema.
   * @param config - Configuration object to validate
   * @returns The same object, now typed
   * @throws {Error} If validation fails, listing each problem and its path
   */
  validate(config: unknown): T {
    parseWithSchema(
      this.configSchema,
      config,
      "Configuration validation failed:",
    );
    // Return the input, not the parsed result: for `z.function` fields
    // (changelog callbacks, plugin methods) Zod returns argument-checking
    // wrappers, and callers need the original functions.
    return config as T;
  }
}
