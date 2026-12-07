import type { z } from 'zod';
import { ToolExecutionError } from '../../utils/errors.js';

/**
 * The fields an update actually changes, checked here and not in the schema:
 * tools/call hands raw arguments to the handler. A misspelt field is refused
 * by name instead of being sent and ignored, a null counts as not passed, and
 * an update left with nothing to change is refused — an empty PATCH is a
 * silent no-op or, on endpoints that replace the record, a wipe.
 */
export function changesOf<T extends Record<string, unknown>>(
  args: T,
  schema: z.ZodObject,
  identity: string[],
  context: string,
): T {
  const known = Object.keys(schema.shape);
  const unknown = Object.keys(args).filter((key) => !known.includes(key));
  if (unknown.length) {
    throw new ToolExecutionError(
      `Unknown field "${unknown[0]}" for ${context}. Fields: ${known.filter((k) => !identity.includes(k)).join(', ')}`,
    );
  }
  const kept = Object.fromEntries(
    Object.entries(args).filter(([key, value]) => identity.includes(key) || value != null),
  );
  if (Object.keys(kept).every((key) => identity.includes(key))) {
    throw new ToolExecutionError(
      `Nothing to update — pass at least one field besides ${identity.join(', ')} (${context})`,
    );
  }
  return kept as T;
}
