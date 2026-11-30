/**
 * Tool search meta-tool.
 *
 * Every tool is listed from the start; this searches the catalogue by what
 * the agent is trying to do and returns the matching tools with their
 * descriptions, so a model that does not know the name of the right tool can
 * find it without reading the whole list again.
 */

import { z } from 'zod';
import { toolRegistry } from '../../utils/registry.js';
import { DiscoverToolsOutput } from '../../utils/output-schemas.js';

const Schema = z.object({
  query: z
    .string()
    .optional()
    .describe(
      'Search query to find tools by name or description. ' +
        'Examples: "delete", "milestone", "attachment", "suite"',
    ),
  category: z
    .enum(['read', 'write', 'delete', 'composite', 'all'])
    .optional()
    .describe('Filter by tool category'),
});

async function handler(args: z.infer<typeof Schema>) {
  const { query, category } = args;
  let matches = query ? toolRegistry.searchTools(query) : toolRegistry.getDefinitions();

  // By declared effect, not by annotation: an overwrite is destructive too,
  // and filtering on `destructiveHint` would list every upsert as a deletion.
  if (category && category !== 'all') {
    matches = matches.filter((t) => {
      const effect = toolRegistry.getEffect(t.name);
      switch (category) {
        case 'delete':
          return effect === 'delete';
        case 'read':
          return effect === 'read';
        case 'write':
          return effect === 'create' || effect === 'update' || effect === 'upsert';
        case 'composite':
          return (
            t.name.startsWith('qase_ci_') ||
            t.name.startsWith('qase_triage_') ||
            t.name.startsWith('qase_regression_')
          );
        default:
          return true;
      }
    });
  }

  return {
    found: matches.length,
    tools: matches.map((t) => ({
      name: t.name,
      description: t.description,
      destructive: t.annotations?.destructiveHint ?? false,
      ...deprecationOf(t.name),
    })),
  };
}

function deprecationOf(name: string) {
  const deprecated = toolRegistry.getDeprecation(name);
  return deprecated ? { deprecated: true, replaced_by: deprecated.replacedBy } : {};
}

toolRegistry.register({
  name: 'qase_discover_tools',
  title: 'Discover more tools',
  description:
    'Search the tool catalogue by what you are trying to do — "delete", "milestone", "review", "custom field" — and get back the matching tools with their descriptions. Every tool is already listed and callable; use this when you do not know which one fits, rather than re-reading the whole list. Cost: no API call, matching happens in memory, about 3ms.',
  help:
    'Searches tool names and descriptions. Tools containing every word of the query come first; ' +
    'when none does, the closest partial matches come back instead, the most words first, so two ' +
    'or three words still beat a sentence. `category` narrows the result ' +
    'to read, write, delete or composite tools. Since 3.0.0 nothing is hidden: the full catalogue ' +
    'is in your tool list from the first request, so a match here is callable at once — there is ' +
    'no activation step and no notification to wait for. Read qase_tool_help for the full ' +
    'documentation of a tool before calling it for the first time.',
  schema: Schema,
  handler,
  effect: 'read',
  outputSchema: DiscoverToolsOutput,
});
