/**
 * The replacement for a deprecated tool, told in the answer of every call.
 *
 * The tool list says it too, but a model that already picked the tool reads
 * the answer, not the list — so the answer carries the exact call to make next.
 */

import { DEPRECATION_META_KEY, type Deprecation } from './registry.js';

export function deprecationNotice(
  tool: string,
  dep: Deprecation,
  args: Record<string, unknown>,
): string {
  return `${tool} is deprecated and stops working in 4.0.0. Next time call: ${dep.hint(args)}`;
}

export function withDeprecation<R extends { content: unknown[]; _meta?: Record<string, unknown> }>(
  result: R,
  tool: string,
  dep: Deprecation,
  args: Record<string, unknown>,
): R & { _meta: Record<string, unknown> } {
  return {
    ...result,
    content: [...result.content, { type: 'text', text: deprecationNotice(tool, dep, args) }],
    _meta: {
      ...result._meta,
      [DEPRECATION_META_KEY]: { replaced_by: dep.replacedBy, hint: dep.hint(args) },
    },
  };
}
