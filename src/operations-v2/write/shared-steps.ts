import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, HashSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const StepContentSchema = z.object({
  action: z.string().describe('Step action description'),
  expected_result: z.string().optional().describe('Expected result'),
  data: z.string().optional().describe('Test data'),
  attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
});

const SharedStepFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Shared step title'),
  steps: z.array(StepContentSchema).optional().describe('Array of step definitions'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...SharedStepFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  hash: HashSchema.describe('Shared step hash'),
  ...SharedStepFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  hash: HashSchema.optional().describe(
    'Shared step hash — if provided, updates; if omitted, creates',
  ),
  ...SharedStepFieldsSchema.shape,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  hash: HashSchema.describe('Shared step hash identifier'),
});

export async function createSharedStep(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(
    getApiClient().sharedSteps.createSharedStep(code, data as any),
  );
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'shared step operation');
    },
  );
}

interface CurrentStep {
  action?: string;
  expected_result?: string;
  data?: string;
  attachments?: Array<{ hash?: string } | string>;
}

/** A step as read back, in the shape the write endpoint takes. */
function writable(step: CurrentStep) {
  return {
    action: step.action,
    expected_result: step.expected_result,
    data: step.data,
    attachments: (step.attachments ?? []).map((a) => (typeof a === 'string' ? a : a.hash)),
  };
}

/**
 * The endpoint rejects a change to the title alone ("The steps field is
 * required") and to the steps alone ("The title field is required"), so the
 * half left out is read from the current shared step and sent back unchanged.
 */
export async function updateSharedStep(args: z.infer<typeof UpdateSchema>) {
  const { code, hash, ...data } = changesOf(
    args,
    UpdateSchema,
    ['code', 'hash'],
    'qase_shared_step_update',
  );
  const client = getApiClient().sharedSteps;
  if (data.title === undefined || data.steps === undefined) {
    const current = await toResultAsync(client.getSharedStep(code, hash));
    const step = current.match(
      (r) => r.data.result as { title?: string; steps?: CurrentStep[] } | undefined,
      (e) => {
        throw createToolError(e, 'shared step operation');
      },
    );
    data.title ??= step?.title;
    data.steps ??= (step?.steps ?? []).map(writable) as z.infer<typeof UpdateSchema>['steps'];
  }
  const result = await toResultAsync(client.updateSharedStep(code, hash, data as any));
  return result.match(
    () => ({ success: true, hash }),
    (e) => {
      throw createToolError(e, 'shared step operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'hash', createSharedStep, updateSharedStep);

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.sharedSteps.deleteSharedStep(args.code, args.hash));
  return result.match(
    () => ({ success: true, hash: args.hash }),
    (e) => {
      throw createToolError(e, 'shared step operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_shared_step_create',
  title: 'Create shared step',
  description:
    'Create a shared step — a block of steps written once and reused across cases. It is identified by the hash returned, which a case step references in its `shared` field. To change one, use qase_shared_step_update. Cost: one API call, about 0.5s.',
  help: "Create a shared step — a block of steps written once and reused across many cases, so a change to a login flow is made in one place. Shared steps are identified by hash, not by numeric ID; the hash returned here is what qase_case_create and qase_case_update take in a step's `shared` field. Cost: one API call, about 0.5s.",
  schema: CreateSchema,
  handler: createSharedStep,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_shared_step_update',
  title: 'Update shared step',
  description:
    'Change an existing shared step by hash: its title or its steps. Every case that references it changes with it. Only the fields you pass change; `steps` replaces the whole list. Cost: one API call, two when only one of title and steps is passed, about 0.5s each.',
  help: 'Change an existing shared step by project code and hash. `steps` replaces the whole list. The API takes the title and the steps together, so when you pass only one the other is read from the current shared step and sent back unchanged. Every case that references the shared step changes with it, which is the point, and also the risk. A call with nothing to change is refused before it reaches the API. A null value counts as not passed. Cost: one API call, two when only one of title and steps is passed, about 0.5s each.',
  schema: UpdateSchema,
  handler: updateSharedStep,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_shared_step_upsert',
  title: 'Create or update shared step',
  description:
    "Create or update a shared step — a block of steps written once and reused across cases. With `hash` it updates, without it creates; shared steps are identified by hash, which qase_case_upsert takes in a step's `shared` field. Updating changes every referencing case. Cost: one API call, about 0.5s.",
  help:
    'Create or update a shared step — a block of steps written once and reused across many cases, ' +
    'so a change to a login flow is made in one place. Without `hash` it creates, with `hash` it ' +
    'updates. Shared steps are identified by hash, not by numeric ID, and that hash is what ' +
    "qase_case_upsert takes in a step's `shared` field. Updating a shared step changes every case " +
    'that references it, which is the point, and also the risk. Cost: one API call, about 0.5s.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('shared_step', 'hash'),
});

toolRegistry.register({
  name: 'qase_shared_step_delete',
  title: 'Delete shared step',
  description:
    'Delete a shared step by project code and hash. Every case referencing it loses those steps, so the reach is far wider than one record; check references first. Cannot be undone; to change content use qase_shared_step_update instead. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a shared step by project code and hash. Every case that referenced it loses those ' +
    'steps, so the deletion reaches much further than the one record named here — check what ' +
    'references it before calling. This cannot be undone. To change the content instead, use ' +
    'qase_shared_step_update with the same hash. Identified by hash, not numeric ID. Deletion ' +
    'asks the user for confirmation and does not proceed without it. Cost: one API call, about ' +
    '0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});
