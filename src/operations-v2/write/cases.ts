import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';
import { normalizeCaseEnums } from '../../utils/case-enums.js';
import {
  CaseFieldsSchema,
  PARAMETERS_HELP,
  applyAutomationMapping,
  normalizeParameters,
  resolveSharedStepRefs,
  withStepsType,
} from './case-fields.js';

const CreateSchema = z.object({ code: ProjectCodeSchema, ...CaseFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Case ID'),
  ...CaseFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe(
    'Case ID — if provided, updates the case; if omitted, creates a new one',
  ),
  ...CaseFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

/** Labels to IDs, automation to flags, shared step refs and parameters to the API's shape. */
async function toApiFields(data: Record<string, unknown>) {
  const normalized = applyAutomationMapping(await normalizeCaseEnums(withStepsType(data)));
  if (normalized.steps !== undefined) {
    normalized.steps = resolveSharedStepRefs(normalized.steps);
  }
  if (normalized.parameters !== undefined) {
    normalized.parameters = normalizeParameters(normalized.parameters);
  }
  return normalized;
}

export async function createCase(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(
    getApiClient().cases.createCase(code, (await toApiFields(data)) as any),
  );
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'case operation');
    },
  );
}

export async function updateCase(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(args, UpdateSchema, ['code', 'id'], 'qase_case_update');
  const result = await toResultAsync(
    getApiClient().cases.updateCase(code, id, (await toApiFields(data)) as any),
  );
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'case operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createCase, updateCase);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.cases.deleteCase(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'case operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_case_create',
  title: 'Create test case',
  description:
    'Create a single test case. Enum fields accept a label such as "high" or the project\'s numeric ID. Writing more than one case? Use qase_case_bulk_create — one request instead of one per case. To change a case, use qase_case_update. If the project has "Test case review" enabled, writes may need a review — run qase_discover_tools with "review". Cost: one API call, about 0.6s.',
  help:
    'Create a single test case. Enum fields (priority, severity, type, layer, behavior, automation, ' +
    'is_flaky) accept either a label such as "high" or "blocker" or the project\'s numeric ID — ' +
    'the server normalizes both. Steps can be classic action/expected pairs or Gherkin, and may ' +
    `reference shared steps by hash. ${PARAMETERS_HELP} ` +
    'Writing more than one case? Use qase_case_bulk_create instead: it takes a list and sends one ' +
    'request. If the project has "Test case review" enabled, direct writes may need to go through ' +
    'a review — run qase_discover_tools with "review" for those tools. Cost: one API call, about ' +
    '0.6s. Ten sequential calls measured 5.6s against 1.2s for one qase_case_bulk_create writing ' +
    'the same ten, so a loop is roughly four times slower.',
  schema: CreateSchema,
  handler: createCase,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_case_update',
  title: 'Update test case',
  description:
    'Change an existing test case by ID. Only the fields you pass change; `steps` replaces the whole step list. Enum fields accept a label or the numeric ID. Mark an obsolete case deprecated here rather than deleting its history. Cost: one API call, about 0.4s.',
  help:
    'Change an existing test case by project code and case ID. Only the fields you pass are sent; ' +
    'everything else stays as it is. Passing `steps` replaces the whole step list, so read the ' +
    "case with qase_get first when editing one step. Enum fields accept a label or the project's " +
    `numeric ID, the same as qase_case_create. ${PARAMETERS_HELP} ` +
    'A case that has become obsolete is better marked deprecated here than deleted: deleting ' +
    'takes its execution history with it. If the project has "Test case review" enabled, direct ' +
    'edits may need to go through a review — see qase_review_create. A call with nothing to ' +
    'change is refused before it reaches the API. A null value counts as not passed, so it never wipes a field; to empty a text field, pass an empty string. Cost: one API call, about 0.4s.',
  schema: UpdateSchema,
  handler: updateCase,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_case_upsert',
  title: 'Create or update test case',
  description:
    'Create or update a single test case: with `id` it updates, without it creates. Enum fields accept a label such as "high" or the project\'s numeric ID. Writing more than one case? Use qase_case_bulk_create — one request instead of one per case. If the project has "Test case review" enabled, writes may need a review — run qase_discover_tools with "review". Cost: one API call, about 0.6s to create, 0.4s to update.',
  help:
    'Create or update a single test case. With `id` it updates that case, without `id` it creates ' +
    'a new one. Enum fields (priority, severity, type, layer, behavior, automation, is_flaky) ' +
    'accept either a label such as "high" or "blocker" or the project\'s numeric ID — the server ' +
    'normalizes both. Steps can be classic action/expected pairs or Gherkin, and may reference ' +
    `shared steps by hash. ${PARAMETERS_HELP} ` +
    'Writing more than one case? Use qase_case_bulk_create instead: it takes ' +
    'a list and sends one request. If the project has "Test case review" enabled, direct writes ' +
    'may need to go through a review — run qase_discover_tools with "review" for those tools. ' +
    'Cost: one API call, about 0.6s to create and 0.4s to update. Ten sequential calls measured ' +
    '5.6s against 1.2s for one qase_case_bulk_create writing the same ten, so a loop is roughly ' +
    'four times slower.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('case'),
});

toolRegistry.register({
  name: 'qase_case_delete',
  title: 'Delete test case',
  description:
    'Delete a test case by project code and ID. Its execution history goes with it and this cannot be undone; consider marking it deprecated through qase_case_update instead. No bulk delete — one call each, each asking the user for confirmation. Cost: one API call, about 0.4s.',
  help:
    'Delete a test case by project code and case ID. The case goes, and so does its execution ' +
    'history — every result recorded against it stops being reachable. This cannot be undone. ' +
    'Before deleting a case that has simply become obsolete, consider marking it deprecated ' +
    'through qase_case_update instead, which keeps the history intact. There is no bulk delete: ' +
    'removing many cases means one call each, and each one asks for confirmation. Deletion asks ' +
    'the user for confirmation and does not proceed without it. Cost: one API call, about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
