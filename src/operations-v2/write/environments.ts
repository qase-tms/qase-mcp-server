import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const EnvironmentFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Environment title'),
  description: z.string().optional().describe('Free-form description of the environment'),
  slug: z.string().optional().describe('URL-friendly identifier'),
  host: z.string().optional().describe('Environment host/URL'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...EnvironmentFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Environment ID'),
  ...EnvironmentFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe('Environment ID — if provided, updates; if omitted, creates'),
  ...EnvironmentFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

export async function createEnvironment(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(
    getApiClient().environment.createEnvironment(code, data as any),
  );
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'environment operation');
    },
  );
}

export async function updateEnvironment(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(
    args,
    UpdateSchema,
    ['code', 'id'],
    'qase_environment_update',
  );
  const result = await toResultAsync(
    getApiClient().environment.updateEnvironment(code, id, data as any),
  );
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'environment operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createEnvironment, updateEnvironment);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.environment.deleteEnvironment(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'environment operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_environment_create',
  title: 'Create environment',
  description:
    'Create an environment — a named target such as staging or production that runs are attributed to. Existing environments come back from qase_project_context; to change one, use qase_environment_update. Cost: one API call, about 0.5s.',
  help: 'Create an environment — a named target that runs can be attributed to, such as staging or production; `slug` and `host` are optional. Attach the environment ID when opening a run so results can later be filtered by where they ran, which is how "did this fail only on staging" gets answered through qql_search. Existing environments come back from qase_project_context. Cost: one API call, about 0.5s.',
  schema: CreateSchema,
  handler: createEnvironment,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_environment_update',
  title: 'Update environment',
  description:
    'Change an existing environment by ID: title, description, slug or host. Only the fields you pass change; runs already attributed to it keep pointing at it. Cost: one API call, about 0.4s.',
  help: 'Change an existing environment by project code and environment ID. Only the fields you pass are sent; runs already attributed to it keep pointing at it. A call with nothing to change is refused before it reaches the API. A null value counts as not passed. The API cannot empty a text field here — it refuses both null and an empty string. Cost: one API call, about 0.4s.',
  schema: UpdateSchema,
  handler: updateEnvironment,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_environment_upsert',
  title: 'Create or update environment',
  description:
    'Create or update an environment — a named target such as staging or production that runs are attributed to. With `id` it updates, without it creates. Existing environments come back from qase_project_context. Cost: one API call, about 0.5s.',
  help:
    'Create or update an environment — a named target that runs can be attributed to, such as ' +
    'staging or production. Without `id` it creates, with `id` it updates; `slug` and `host` are ' +
    'optional. Attach the environment ID when opening a run so results can later be filtered by ' +
    'where they ran, which is how "did this fail only on staging" gets answered through ' +
    'qql_search. Existing environments come back from qase_project_context. Cost: one API call, ' +
    'about 0.5s.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('environment'),
});

toolRegistry.register({
  name: 'qase_environment_delete',
  title: 'Delete environment',
  description:
    'Delete an environment by project code and ID. Runs that referenced it lose the attribution, so filtering history by that environment stops working; this cannot be undone. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete an environment by project code and environment ID. Runs that referenced it are not ' +
    'deleted but lose the attribution, so "where did this run" becomes unanswerable for that ' +
    'history, and queries filtering by that environment stop matching. This cannot be undone. ' +
    'Deletion asks the user for confirmation and does not proceed without it. Cost: one API call, ' +
    'about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
