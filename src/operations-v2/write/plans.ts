import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const PlanFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Test plan title'),
  description: z.string().optional().describe('Free-form description of the plan'),
  cases: z.array(z.number().int().positive()).optional().describe('Case IDs to include'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...PlanFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Plan ID'),
  ...PlanFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe('Plan ID — if provided, updates; if omitted, creates'),
  ...PlanFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

export async function createPlan(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(getApiClient().plans.createPlan(code, data as any));
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'plan operation');
    },
  );
}

export async function updatePlan(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(args, UpdateSchema, ['code', 'id'], 'qase_plan_update');
  const result = await toResultAsync(getApiClient().plans.updatePlan(code, id, data as any));
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'plan operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createPlan, updatePlan);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.plans.deletePlan(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'plan operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_plan_create',
  title: 'Create plan',
  description:
    'Create a test plan — a named, reusable set of case IDs such as a smoke or regression pack. qase_regression_run turns a plan into a run in one call; to change a plan, use qase_plan_update. Cost: one API call, about 0.5s, growing with the number of cases.',
  help: 'Create a test plan — a named, reusable set of cases to run together, such as a smoke or regression pack. The case list is given explicitly. Once a plan exists, qase_regression_run turns it into a run in one call, which is the point of having one. Find the cases to put in it with qql_search rather than fetching them one by one. Cost: one API call, about 0.5s, growing with the number of cases in the plan.',
  schema: CreateSchema,
  handler: createPlan,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_plan_update',
  title: 'Update plan',
  description:
    'Change an existing test plan by ID: its title, description or case list. Only the fields you pass change; `cases` replaces the whole list. Cost: one API call, about 0.5s, growing with the number of cases.',
  help: "Change an existing test plan by project code and plan ID. Only the fields you pass are sent. Passing `cases` replaces the plan's whole case list with the one given, so read the plan with qase_get first when adding to it. A call with nothing to change is refused before it reaches the API. A null value counts as not passed, so it never wipes a field; to empty a text field, pass an empty string. Cost: one API call, about 0.5s, growing with the number of cases in the plan.",
  schema: UpdateSchema,
  handler: updatePlan,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_plan_upsert',
  title: 'Create or update test plan',
  description:
    'Create or update a test plan — a named, reusable set of case IDs such as a smoke or regression pack. With `id` it updates, without it creates. qase_regression_run turns a plan into a run in one call. Cost: one API call, about 0.5s, growing with the number of cases.',
  help:
    'Create or update a test plan — a named, reusable set of cases to run together, such as a ' +
    'smoke or regression pack. Without `id` it creates, with `id` it updates, and the case list ' +
    'is given explicitly. Once a plan exists, qase_regression_run turns it into a run in one ' +
    'call, which is the point of having one. Find the cases to put in it with qql_search rather ' +
    'than fetching them one by one. Cost: one API call, about 0.5s, growing with the number of ' +
    'cases in the plan.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('plan'),
});

toolRegistry.register({
  name: 'qase_plan_delete',
  title: 'Delete test plan',
  description:
    'Delete a test plan by project code and ID. Only the plan goes — its cases and the runs made from it stay — but anything launching it by ID breaks; this cannot be undone. To change its cases use qase_plan_update instead. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a test plan by project code and plan ID. Only the plan is removed — the cases it ' +
    'referenced stay, and runs already created from it are untouched — but anything that launches ' +
    'this plan by ID stops working. This cannot be undone. To change which cases a plan holds, ' +
    'use qase_plan_update with its `id` instead of deleting and recreating. Deletion asks the ' +
    'user for confirmation and does not proceed without it. Cost: one API call, about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
