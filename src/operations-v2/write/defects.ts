import { z } from 'zod';
import type { DefectCreate } from 'qase-api-client';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';
import { normalizeEnumFields } from '../../utils/case-enums.js';

/**
 * The defect API takes severity as the numeric ID from the workspace's
 * `severity` system field and rejects the label with a bare "Data is invalid",
 * so a label has to be mapped before it goes out. Status is left alone: the API
 * takes that one as the label it is.
 */
const DEFECT_ENUM_FIELDS = ['severity'] as const;

const DefectFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Defect title'),
  actual_result: z
    .string()
    .optional()
    .describe('What actually happened — required when creating a defect'),
  severity: z
    .enum(['undefined', 'blocker', 'critical', 'major', 'normal', 'minor', 'trivial'])
    .optional()
    .describe('How bad the defect is — required when creating a defect'),
  status: z
    .enum(['open', 'in_progress', 'resolved', 'invalid'])
    .optional()
    .describe('Set to "resolved" to resolve the defect'),
  tags: z.array(z.string()).optional().describe('Tag names, e.g. ["regression", "payments"]'),
  attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
  custom_field: z
    .record(z.string(), z.any())
    .optional()
    .describe('Custom fields by ID, e.g. { "12": "value" }'),
});

const CreateSchema = z.object({
  code: ProjectCodeSchema,
  ...DefectFieldsSchema.shape,
  actual_result: z.string().describe('What actually happened'),
  severity: DefectFieldsSchema.shape.severity.unwrap().describe('How bad the defect is'),
});

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Defect ID'),
  ...DefectFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe('Defect ID — if provided, updates; if omitted, creates'),
  ...DefectFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

const fail = (e: string): never => {
  throw createToolError(e, 'defect operation');
};

export async function createDefect(args: z.infer<typeof CreateSchema>) {
  const { code, status, ...rest } = args;
  // Severity leaves normalisation as the workspace's numeric ID, which DefectCreate expects.
  const data: Record<string, unknown> = await normalizeEnumFields(rest, DEFECT_ENUM_FIELDS);
  const body = { ...data, ...(status && { status }) } as unknown as DefectCreate;
  const res = await toResultAsync(getApiClient().defects.createDefect(code, body));
  return res.match((r) => r.data.result, fail);
}

/**
 * Fields and status travel through different endpoints, and "resolved" through
 * a third; a call carrying both changes both, fields first.
 */
export async function updateDefect(args: z.infer<typeof UpdateSchema>) {
  const client = getApiClient();
  const { code, id, status, ...rest } = changesOf(
    args,
    UpdateSchema,
    ['code', 'id'],
    'qase_defect_update',
  );

  let updated: unknown = { success: true, id };
  if (Object.values(rest).some((v) => v !== undefined)) {
    const data = await normalizeEnumFields(rest, DEFECT_ENUM_FIELDS);
    const res = await toResultAsync(client.defects.updateDefect(code, id, data as any));
    updated = res.match((r) => r.data.result ?? updated, fail);
  }
  if (status === 'resolved') {
    const res = await toResultAsync(client.defects.resolveDefect(code, id));
    return res.match((r) => r.data.result ?? { success: true, id, status }, fail);
  }
  if (status) {
    const res = await toResultAsync(client.defects.updateDefectStatus(code, id, { status } as any));
    return res.match(() => ({ success: true, id, status }), fail);
  }
  return updated;
}

const upsert = routeUpsert(UpsertSchema, 'id', createDefect, updateDefect);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.defects.deleteDefect(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'defect operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_defect_create',
  title: 'Create defect',
  description:
    'File a defect: `title`, `actual_result` and `severity` are required. Severity and status are labels ("blocker", "open"…), mapped for you. For a defect born from a specific test failure use qase_triage_defect; search with qql_search before filing a duplicate. Cost: one API call, about 0.5s.',
  help:
    'File a defect — a tracked problem found by testing. `title`, `actual_result` and `severity` ' +
    'are required; the API rejects a defect missing any of the three. Severity is given as a ' +
    'label ("blocker", "critical", "major", "normal", "minor", "trivial") and the server maps it ' +
    'to the workspace\'s numeric ID, custom options included. Status is a label too ("open", ' +
    '"in_progress", "resolved", "invalid") and passes through as written. When the defect comes ' +
    'from a specific test failure, use qase_triage_defect instead. The API has no way to attach ' +
    'runs or results to a defect, so reference the failing results in the text rather than ' +
    'expecting a link. Find existing defects with qql_search before filing a duplicate. Cost: ' +
    'one API call, about 0.5s, plus a cached lookup of the severity options.',
  schema: CreateSchema,
  handler: createDefect,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_defect_update',
  title: 'Update defect',
  description:
    'Change an existing defect by ID: its fields, its status, or both — `status: "resolved"` resolves it. Only the fields you pass change; labels are mapped for you. Cost: one or two API calls, about 0.5s each.',
  help:
    'Change an existing defect by project code and defect ID. Only the fields you pass are sent. ' +
    'Fields and status go through different endpoints: the fields are updated first, then the ' +
    'status — and "resolved" goes through the dedicated resolve endpoint — so a call carrying ' +
    "both makes two requests. Severity is a label mapped to the workspace's numeric ID. A call " +
    'with nothing to change is refused before it reaches the API. A null value counts as not passed. The API cannot empty a text field here — it refuses both null and an empty string. Cost: one or two API calls, ' +
    'about 0.5s each.',
  schema: UpdateSchema,
  handler: updateDefect,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_defect_upsert',
  title: 'Create or update defect',
  description:
    'Create or update a defect: with `id` it updates, without it creates, and then `title`, `actual_result` and `severity` are required. Severity and status are labels ("blocker", "open"…), mapped for you. For a defect born from a specific test failure use qase_triage_defect; search with qql_search before filing a duplicate. Cost: one API call, about 0.5s.',
  help:
    'Create or update a defect — a tracked problem found by testing. Without `id` it creates, ' +
    'with `id` it updates. Creating one requires `title`, `actual_result` and `severity`; the ' +
    'API rejects a defect missing any of the three. Severity is given as a label ("blocker", ' +
    '"critical", "major", "normal", "minor", "trivial") and the server maps it to the ' +
    'workspace\'s numeric ID, custom options included. Status is a label too ("open", ' +
    '"in_progress", "resolved", "invalid") and passes through as written; setting it to ' +
    '"resolved" on an existing defect goes through the dedicated resolve endpoint. When the ' +
    'defect comes from a specific test failure, use qase_triage_defect instead. The API has no ' +
    'way to attach runs or results to a defect, so reference the failing results in the text ' +
    'rather than expecting a link. Find existing defects with qql_search before filing a ' +
    'duplicate. Cost: one API call, about 0.5s, plus a cached lookup of the severity options.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('defect'),
});

toolRegistry.register({
  name: 'qase_defect_delete',
  title: 'Delete defect',
  description:
    'Delete a defect by project code and ID; its links to results go with it and this cannot be undone. Usually resolving it through qase_defect_update is the right move, so the record survives. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a defect by project code and defect ID. The defect and its links to results ' +
    'disappear, and the failure history stops pointing anywhere. This cannot be undone. Usually ' +
    'the right move is to resolve or reopen the defect through qase_defect_update with its `id` ' +
    'rather than delete it, so the record of what was found survives. Deletion asks the user for ' +
    'confirmation and does not proceed without it. Cost: one API call, about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
