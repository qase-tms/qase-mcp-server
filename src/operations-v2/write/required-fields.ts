import { ToolExecutionError, createToolError } from '../../utils/errors.js';
import type { QaseApiClient } from '../../client/index.js';
import { loadCustomFieldTitles } from './results-v2.js';

/**
 * The API names a required case custom field only by id ("custom_field.49:
 * This custom field is required"); the agent needs its title to pass it.
 */
export async function withRequiredFieldNames(
  client: Pick<QaseApiClient, 'customFieldsV2' | 'customFields'>,
  message: string,
  context: string,
): Promise<ToolExecutionError> {
  const ids = [
    ...new Set(
      [...message.matchAll(/custom_field\.(\d+): This custom field is required/g)].map((m) => m[1]),
    ),
  ];
  const error = createToolError(message, context);
  if (!ids.length) return error;
  let titles: Map<string, string>;
  try {
    titles = await loadCustomFieldTitles(client);
  } catch {
    return error;
  }
  const named = ids.map((id) => `"${titles.get(id) ?? '?'}" (${id})`).join(', ');
  return new ToolExecutionError(
    message,
    `Required case fields in this project: ${named}. Pass each in custom_field by id, ` +
      `e.g. {"${ids[0]}": "value"}; qase_project_context lists their options.`,
  );
}
