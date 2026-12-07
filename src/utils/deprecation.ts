/**
 * The answer to a call of a removed tool: nothing runs, and the answer carries
 * the exact call to make instead, built from the arguments the caller sent.
 *
 * It is an error so the agent does not take the step as done, but it is
 * counted as `removed` rather than `tool_error`: nothing failed, and the error
 * rate should not move because old prompts still name these tools.
 */

import { DEPRECATION_META_KEY, type Deprecation } from './registry.js';
import { callRecordStorage } from './tool-telemetry.js';

export function removalAnswer(tool: string, removed: Deprecation, args: Record<string, unknown>) {
  const hint = removed.hint(args);
  removed.observe?.(args);
  const record = callRecordStorage.getStore();
  if (record) {
    record.outcome = 'removed';
    // The next call shows whether the agent took the replacement.
    record.errorKind = 'tool_removed';
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: `${tool} was removed in 4.0.0 and did nothing. Call instead: ${hint}`,
      },
    ],
    isError: true,
    _meta: {
      [DEPRECATION_META_KEY]: { removed: true, replaced_by: removed.replacedBy, hint },
    },
  };
}
