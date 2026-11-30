import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const SuiteFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Suite title'),
  description: z
    .string()
    .optional()
    .describe('What this suite groups — shown under the suite title in the tree'),
  preconditions: z
    .string()
    .optional()
    .describe('Setup every case in this suite assumes, inherited by its child suites'),
  parent_id: z.number().int().positive().optional().describe('Parent suite ID for nesting'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...SuiteFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Suite ID'),
  ...SuiteFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe('Suite ID — if provided, updates; if omitted, creates'),
  ...SuiteFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
  delete_cases: z
    .boolean()
    .optional()
    .describe(
      'Has no effect today: the server sends a field this endpoint does not accept, so the ' +
        'cases are deleted either way. Kept so existing callers do not break.',
    ),
});

export async function createSuite(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(getApiClient().suites.createSuite(code, data as any));
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'suite operation');
    },
  );
}

export async function updateSuite(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(args, UpdateSchema, ['code', 'id'], 'qase_suite_update');
  const result = await toResultAsync(getApiClient().suites.updateSuite(code, id, data as any));
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'suite operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createSuite, updateSuite);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const { code, id, delete_cases } = args;
  const suiteDelete = delete_cases !== undefined ? { after_delete_case: delete_cases } : undefined;
  const result = await toResultAsync(client.suites.deleteSuite(code, id, suiteDelete as any));
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'suite operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_suite_create',
  title: 'Create suite',
  description:
    'Create a test suite — the folder cases live in; nest it with `parent_id`. The existing tree comes back from qase_project_context, so read it rather than guess parent IDs. To change a suite, use qase_suite_update. Cost: one API call, about 0.5s.',
  help:
    'Create a test suite — the folder cases live in. Nest it under another suite by passing ' +
    '`parent_id`; the whole existing tree comes back from qase_project_context, so read that first ' +
    'rather than guessing at parent IDs. Building a deep tree means one call per node, so create ' +
    'parents before children and reuse the IDs returned. Cost: one API call, about 0.5s.',
  schema: CreateSchema,
  handler: createSuite,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_suite_update',
  title: 'Update suite',
  description:
    'Change an existing test suite by ID: title, description, preconditions, or move it under another parent with `parent_id`. Only the fields you pass change. Cost: one API call, about 0.4s.',
  help:
    'Change an existing test suite by project code and suite ID. Only the fields you pass are ' +
    'sent; everything else stays as it is. Moving a suite is a `parent_id` change, and its cases ' +
    'and child suites move with it. A call with nothing to change is refused before it reaches ' +
    'the API. A null value counts as not passed, so it never wipes a field; to empty a text field, pass an empty string. Cost: one API call, about 0.4s.',
  schema: UpdateSchema,
  handler: updateSuite,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_suite_upsert',
  title: 'Create or update suite',
  description:
    'Create or update a test suite — the folder cases live in. With `id` it updates, without it creates; nest with `parent_id`. The existing tree comes back from qase_project_context, so read it rather than guess parent IDs. Cost: one API call, about 0.5s.',
  help:
    'Create or update a test suite — the folder cases live in. Without `id` it creates, with `id` ' +
    'it updates. Nest a suite by passing `parent_id`; the whole existing tree comes back from ' +
    'qase_project_context, so read that first rather than guessing at parent IDs. Building a deep ' +
    'tree means one call per node, so create parents before children and reuse the IDs returned. ' +
    'Cost: one API call, about 0.5s.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('suite'),
  // Core: a case needs a suite to live in, so this is part of the first write
  // any project needs, not a secondary operation.
});

toolRegistry.register({
  name: 'qase_suite_delete',
  title: 'Delete suite',
  description:
    'Delete a test suite by project code and ID. WARNING: the cases inside, and any child suites, are deleted with it along with their history, and `delete_cases` currently has no effect. Read the tree from qase_project_context and move what matters first. Asks the user for confirmation. Cost: one API call, about 0.4s.',
  help:
    'Delete a test suite by project code and suite ID. WARNING: the cases inside are deleted with ' +
    'it, along with their history, and this cannot be undone. Deleting a suite with children ' +
    'takes the whole subtree and everything in it, so read the tree from qase_project_context and ' +
    'move anything worth keeping — qase_case_update with a different suite_id — before calling. ' +
    'The `delete_cases` parameter currently has no effect: the server sends a field this endpoint ' +
    'does not accept, so cases are deleted whether it is true, false, or omitted. Verified ' +
    "against the live API. The endpoint's own mechanism for sparing them is a destination suite " +
    'to move them into, which this tool does not expose yet. Deletion asks the user for ' +
    'confirmation and does not proceed without it. Cost: one API call, about 0.4s, longer for a ' +
    'large subtree.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
