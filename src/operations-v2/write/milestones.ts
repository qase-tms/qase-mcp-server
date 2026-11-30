import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const MilestoneFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Milestone title'),
  description: z.string().optional().describe('Free-form description of the milestone'),
  status: z.enum(['active', 'completed']).optional().describe('active (default) or completed'),
  due_date: z.number().optional().describe('Due date as Unix timestamp'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...MilestoneFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Milestone ID'),
  ...MilestoneFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe('Milestone ID — if provided, updates; if omitted, creates'),
  ...MilestoneFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

export async function createMilestone(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(getApiClient().milestones.createMilestone(code, data as any));
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'milestone operation');
    },
  );
}

export async function updateMilestone(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(
    args,
    UpdateSchema,
    ['code', 'id'],
    'qase_milestone_update',
  );
  const result = await toResultAsync(
    getApiClient().milestones.updateMilestone(code, id, data as any),
  );
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'milestone operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createMilestone, updateMilestone);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.milestones.deleteMilestone(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'milestone operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_milestone_create',
  title: 'Create milestone',
  description:
    'Create a milestone — a dated marker, typically a release, that runs and cases are grouped under. Existing milestones come back from qase_project_context; to change one, use qase_milestone_update. Cost: one API call, about 0.5s.',
  help: 'Create a milestone — a dated marker that runs and cases can be grouped under, typically a release. Use the milestone ID when opening a run to tie that execution to the release, which is what makes "is this release ready" answerable later through qql_search. Existing milestones for a project come back from qase_project_context. Cost: one API call, about 0.5s.',
  schema: CreateSchema,
  handler: createMilestone,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_milestone_update',
  title: 'Update milestone',
  description:
    'Change an existing milestone by ID: title, description, due date, or mark it completed with `status`. Only the fields you pass change. Cost: one API call, about 0.4s.',
  help: 'Change an existing milestone by project code and milestone ID. Only the fields you pass are sent. Closing a release is `status: "completed"`. A call with nothing to change is refused before it reaches the API. A null value counts as not passed. The API cannot empty a text field here — it refuses both null and an empty string. Cost: one API call, about 0.4s.',
  schema: UpdateSchema,
  handler: updateMilestone,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_milestone_upsert',
  title: 'Create or update milestone',
  description:
    'Create or update a milestone — a dated marker, typically a release, that runs and cases are grouped under. With `id` it updates, without it creates. Existing milestones come back from qase_project_context. Cost: one API call, about 0.5s.',
  help:
    'Create or update a milestone — a dated marker that runs and cases can be grouped under, ' +
    'typically a release. Without `id` it creates, with `id` it updates. Use the milestone ID ' +
    'when opening a run to tie that execution to the release, which is what makes "is this ' +
    'release ready" answerable later through qql_search. Existing milestones for a project come ' +
    'back from qase_project_context. Cost: one API call, about 0.5s.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('milestone'),
});

toolRegistry.register({
  name: 'qase_milestone_delete',
  title: 'Delete milestone',
  description:
    'Delete a milestone by project code and ID. Runs and cases keep existing but lose the association, so release reporting built on it stops working; this cannot be undone. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a milestone by project code and milestone ID. The milestone disappears and runs and ' +
    'cases that referenced it lose the association, though they are not deleted themselves — ' +
    'release reporting built on that milestone stops working. This cannot be undone. Deletion ' +
    'asks the user for confirmation and does not proceed without it. Cost: one API call, about ' +
    '0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
