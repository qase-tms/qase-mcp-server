import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { upsertDeprecation } from './upsert-deprecation.js';
import { changesOf, routeUpsert } from './update-guard.js';

const RunFieldsSchema = z.object({
  title: z.string().min(1).max(255).describe('Run title'),
  description: z.string().optional().describe('What this run covers'),
  environment_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('ID of the environment the run executes against'),
  milestone_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('ID of the milestone the run belongs to'),
  plan_id: z.number().int().positive().optional().describe('Test plan to base run on'),
  cases: z.array(z.number().int().positive()).optional().describe('Case IDs to include'),
  tags: z.array(z.string()).optional().describe('Tag names, e.g. ["nightly", "smoke"]'),
  is_autotest: z
    .boolean()
    .optional()
    .describe('True when the run is produced by automation rather than a person'),
  start_time: z.string().optional().describe('RFC3339 start time'),
  end_time: z.string().optional().describe('RFC3339 end time'),
  custom_field: z
    .record(z.string(), z.any())
    .optional()
    .describe('Custom fields by ID, e.g. { "12": "value" }'),
});

const CreateSchema = z.object({ code: ProjectCodeSchema, ...RunFieldsSchema.shape });

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Run ID'),
  ...RunFieldsSchema.partial().shape,
});

const UpsertSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.optional().describe(
    'Run ID — if provided, this is an update (note: Qase API has limited run update support)',
  ),
  ...RunFieldsSchema.shape,
});

const CompleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema,
});

export async function createRun(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(getApiClient().runs.createRun(code, data as any));
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'run operation');
    },
  );
}

export async function updateRun(args: z.infer<typeof UpdateSchema>) {
  const { code, id, ...data } = changesOf(args, UpdateSchema, ['code', 'id'], 'qase_run_update');
  const result = await toResultAsync(getApiClient().runs.updateRun(code, id, data as any));
  return result.match(
    () => ({ success: true, id }),
    (e) => {
      throw createToolError(e, 'run operation');
    },
  );
}

const upsert = routeUpsert(UpsertSchema, 'id', createRun, updateRun);

async function complete(args: z.infer<typeof CompleteSchema>) {
  const client = getApiClient();
  const { code, id } = args;
  const result = await toResultAsync(client.runs.completeRun(code, id));
  return result.match(
    () => ({ success: true, id, status: 'complete' }),
    (e) => {
      throw createToolError(e, 'run operation');
    },
  );
}

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.runs.deleteRun(args.code, args.id));
  return result.match(
    () => ({ success: true, id: args.id }),
    (e) => {
      throw createToolError(e, 'run operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_run_create',
  title: 'Create test run',
  description:
    'Open a test run — the container results are recorded into, so open it before qase_result_record. Scope it to a milestone, environment, plan or case list. To build one from a suite or plan use qase_regression_run; for a finished CI job use qase_ci_report, which opens, records and closes in one call. Cost: one API call, about 0.5s.',
  help:
    'Open a new test run. A run is the container results are recorded into, so open it before ' +
    'calling qase_result_record. Optionally scope it to a milestone, an environment, a plan, or an ' +
    'explicit list of case IDs. To build a run from a suite or plan without listing cases ' +
    'yourself, use qase_regression_run. For a CI job that has already finished, use ' +
    'qase_ci_report instead — it opens the run, files the results and closes it in one call, so ' +
    'no half-finished run is left behind. Cost: one API call, about 0.5s.',
  schema: CreateSchema,
  handler: createRun,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_run_update',
  title: 'Update test run',
  description:
    'Change an existing test run by ID: title, description, milestone, environment, tags and the like. Only the fields you pass change. To close it, use qase_run_complete. Cost: one API call, about 0.5s.',
  help:
    'Change an existing test run by project code and run ID. Only the fields you pass are sent. ' +
    'The Qase API supports only part of a run being changed after it opens; fields it does not ' +
    'accept come back as an API error. Closing a run is qase_run_complete, and sharing it ' +
    'publicly is qase_run_publicity. A call with nothing to change is refused before it reaches ' +
    'the API. A null value counts as not passed, so it never wipes a field; to empty a text field, pass an empty string. Cost: one API call, about 0.5s.',
  schema: UpdateSchema,
  handler: updateRun,
  effect: 'update',
});

toolRegistry.register({
  name: 'qase_run_upsert',
  title: 'Create or update test run',
  description:
    'Create or update a test run — the container results are recorded into, so open it before qase_result_record. Scope it to a milestone, environment, plan or case list. To build one from a suite or plan use qase_regression_run; for a finished CI job use qase_ci_report, which opens, records and closes in one call. Cost: one API call, about 0.5s.',
  help:
    'Create or update a test run. Without `id` it opens a new run; with `id` it updates that one. ' +
    'A run is the container results are recorded into, so open it before calling ' +
    'qase_result_record. Optionally scope it to a milestone, an environment, a plan, or an ' +
    'explicit list of case IDs. To build a run from a suite or plan without listing cases ' +
    'yourself, use qase_regression_run. For a CI job that has already finished, use ' +
    'qase_ci_report instead — it opens the run, files the results and closes it in one call, so ' +
    'no half-finished run is left behind. Cost: one API call, about 0.5s.',
  schema: UpsertSchema,
  handler: upsert,
  effect: 'upsert',
  deprecated: upsertDeprecation('run'),
});

toolRegistry.register({
  name: 'qase_run_complete',
  title: 'Complete test run',
  description:
    'Mark a test run complete so it reports as finished. It is a reporting state, not a lock — results recorded afterwards still land and change its counts. If all results are in hand at once, qase_ci_report does this as its final step. Cost: one API call, about 0.4s.',
  help:
    'Mark a test run as complete so it reports as finished rather than in progress. Call it once ' +
    'the results are in; a run left open keeps showing as running and skews dashboards and any ' +
    '"is the release ready" question asked later. Note that completing does not seal the run: the ' +
    'API still accepts results recorded into it afterwards, and they change its counts, so ' +
    'completion is a reporting state rather than a lock. If the results are all in hand at once, ' +
    'qase_ci_report does this as its final step and you do not need this call. Cost: one API ' +
    'call, about 0.4s.',
  schema: CompleteSchema,
  handler: complete,
  effect: 'update',
  // Core: it closes the run loop whose other two steps — qase_run_upsert and
  // qase_result_record — are core, and qase_ci_report's description names it.
});

toolRegistry.register({
  name: 'qase_run_delete',
  title: 'Delete test run',
  description:
    'Delete a test run by project code and ID, together with every result in it; this cannot be undone. Rarely what you want: to stop accepting results use qase_run_complete, to fix one result use qase_result_delete. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a test run by project code and run ID. This removes the run together with every ' +
    'result recorded into it, and cannot be undone — the execution history for those cases goes ' +
    'with it. Deleting is rarely what you want: to stop a run from accepting results use ' +
    'qase_run_complete, and to correct a single wrong result use qase_result_delete. Deletion ' +
    'asks the user for confirmation and does not proceed without it. Cost: one API call, about ' +
    '0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});

const PublicitySchema = z.object({
  code: ProjectCodeSchema,
  id: IdSchema.describe('Run ID'),
  public: z.boolean().describe('true shares the run by a public link; false withdraws it'),
});

async function publicity(args: z.infer<typeof PublicitySchema>) {
  const { code, id } = args;
  const result = await toResultAsync(
    getApiClient().runs.updateRunPublicity(code, id, { status: args.public === true }),
  );
  return result.match(
    (r) => r.data.result ?? { success: true, id, public: args.public },
    (e) => {
      throw createToolError(e, 'run operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_run_publicity',
  title: 'Share test run publicly',
  description:
    'Turn the public link of a test run on or off. With `public: true` anyone with the returned URL can view the run report without a Qase account; `false` withdraws the link. Cost: one API call, about 0.4s.',
  help:
    'Turn the public report link of a test run on or off. With `public: true` the API returns a URL ' +
    'anyone can open without a Qase account — useful for sharing results with people outside the ' +
    'workspace, and a disclosure to weigh before doing so. `public: false` withdraws the link; a ' +
    'link handed out before stops working. Cost: one API call, about 0.4s.',
  schema: PublicitySchema,
  handler: publicity,
  effect: 'update',
});
