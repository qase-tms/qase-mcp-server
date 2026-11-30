import { z } from 'zod';
import type { SharedParameterCreate } from 'qase-api-client';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';
import { changesOf } from './update-guard.js';

const CONTEXT = 'shared parameter operation';

const ParametersSchema = z
  .array(
    z.object({
      title: z.string().min(1).describe('Parameter name, e.g. "browser"'),
      values: z.array(z.string()).min(1).describe('Values to run with, e.g. ["chrome", "firefox"]'),
    }),
  )
  .min(1)
  .describe('One parameter for type "single"; several, varied together, for type "group"');

const IdSchema = z.string().min(1).describe('Shared parameter ID (a UUID)');

const CreateSchema = z.object({
  title: z.string().min(1).max(255).describe('Shared parameter title'),
  type: z.enum(['single', 'group']).describe('"single": one parameter; "group": several together'),
  parameters: ParametersSchema,
  is_enabled_for_all_projects: z
    .boolean()
    .optional()
    .describe('Available in every project (default false: only project_codes)'),
  project_codes: z.array(ProjectCodeSchema).optional().describe('Projects that can use it'),
});

const UpdateSchema = z.object({
  id: IdSchema,
  title: z.string().min(1).max(255).optional().describe('New title'),
  parameters: ParametersSchema.optional(),
  is_enabled_for_all_projects: z.boolean().optional().describe('Available in every project'),
  project_codes: z.array(ProjectCodeSchema).optional().describe('Projects that can use it'),
});

const DeleteSchema = z.object({ id: IdSchema });

const fail = (e: string): never => {
  throw createToolError(e, CONTEXT);
};

async function create(args: z.infer<typeof CreateSchema>) {
  const body = { ...args, is_enabled_for_all_projects: args.is_enabled_for_all_projects ?? false };
  const result = await toResultAsync(
    getApiClient().sharedParameters.createSharedParameter(body as SharedParameterCreate),
  );
  return result.match((r) => r.data.result, fail);
}

/**
 * The update endpoint rejects a body without `parameters` even when only the
 * title changes, so a partial update sends the current ones back unchanged.
 */
async function update(args: z.infer<typeof UpdateSchema>) {
  const { id, ...data } = changesOf(args, UpdateSchema, ['id'], 'qase_shared_parameter_update');
  const client = getApiClient().sharedParameters;
  if (data.parameters === undefined) {
    const current = await toResultAsync(client.getSharedParameter(id));
    data.parameters = current.match((r) => r.data.result?.parameters, fail);
  }
  const result = await toResultAsync(client.updateSharedParameter(id, data as any));
  return result.match((r) => r.data.result ?? { success: true, id }, fail);
}

async function del(args: z.infer<typeof DeleteSchema>) {
  const result = await toResultAsync(
    getApiClient().sharedParameters.deleteSharedParameter(args.id),
  );
  return result.match(() => ({ success: true, id: args.id }), fail);
}

toolRegistry.register({
  name: 'qase_shared_parameter_create',
  title: 'Create shared parameter',
  description:
    'Create a shared parameter — a named set of values (browsers, locales…) that parameterised cases reuse across projects. "single" holds one parameter, "group" several varied together. List existing ones with qase_list {entity: "shared_parameter"}. Cost: one API call, about 0.5s.',
  help:
    'Create a shared parameter: a named set of values that test cases reference instead of ' +
    'repeating the values in each case. Type "single" holds one parameter with its values; type ' +
    '"group" holds several that vary together, row by row. It is workspace-wide: limit it to ' +
    '`project_codes`, or set is_enabled_for_all_projects. List existing shared parameters with ' +
    'qase_list (entity "shared_parameter") before creating a duplicate. Cost: one API call, ' +
    'about 0.5s.',
  schema: CreateSchema,
  handler: create,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_shared_parameter_update',
  title: 'Update shared parameter',
  description:
    'Change a shared parameter by ID: its title, values or project scope. Every case that uses it sees the change. Only the fields you pass change; `parameters` replaces the whole set. Cost: one API call, two when `parameters` is left out, about 0.5s each.',
  help:
    'Change a shared parameter by its ID (a UUID, from qase_list). Only the fields you pass are ' +
    'sent; `parameters` replaces the whole set of parameters and values. Every case that uses the ' +
    'shared parameter sees the change on its next run. Its type cannot change. A call with ' +
    'nothing to change is refused before it reaches the API. The API will not accept an update ' +
    'without `parameters`, so when you leave them out the current ones are read and sent back ' +
    'unchanged. A null value counts as not passed. Cost: one API call, two when `parameters` is left out, about 0.5s each.',
  schema: UpdateSchema,
  handler: update,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_shared_parameter_delete',
  title: 'Delete shared parameter',
  description:
    'Delete a shared parameter by ID. Cases that use it lose those values, and this cannot be undone. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a shared parameter by its ID. Cases that reference it lose those parameter values, ' +
    'and this cannot be undone. Check which cases use it before deleting. Deletion asks the user ' +
    'for confirmation and does not proceed without it. Cost: one API call, about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
