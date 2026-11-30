import { ToolExecutionError } from '../../utils/errors.js';

/**
 * Refuse an update that changes nothing. Checked here and not in the schema:
 * tools/call hands raw arguments to the handler, and an empty PATCH is either
 * a silent no-op or, on endpoints that replace the record, a wipe.
 */
export function requireChanges(
  args: Record<string, unknown>,
  identity: string[],
  context: string,
): void {
  const changes = Object.entries(args).filter(
    ([key, value]) => !identity.includes(key) && value !== undefined,
  );
  if (changes.length === 0) {
    throw new ToolExecutionError(
      `Nothing to update — pass at least one field besides ${identity.join(', ')} (${context})`,
    );
  }
}
