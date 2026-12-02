import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { getSystemFieldSlugs } from '../../utils/case-enums.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema, IdSchema } from '../../utils/validation.js';
import { changesOf } from './update-guard.js';
import {
  ResultInputSchema,
  checkResults,
  needsCustomFieldTitles,
  normalizeStatuses,
  normalizeFieldValues,
  loadCustomFieldTitles,
  toResultCreate,
  sendResults,
} from './results-v2.js';

const CONTEXT = 'result operation';

/**
 * The bulk endpoint takes 200 results per request. Rejected here rather than
 * split into chunks: results are append-only, so a batch that fails half way
 * cannot be rolled back, and the obvious retry records the first chunk twice
 * and leaves the run with a wrong pass rate. qase_ci_report chunks instead,
 * because a retry there makes a new run rather than adding to a real one.
 */
const MAX_RESULTS = 200;

const ResultStepSchema = z.object({
  position: z.number().int().min(0),
  status: z.enum(['passed', 'failed', 'blocked', 'skipped']),
  comment: z.string().optional(),
  attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
});

const RecordSchema = z.object({
  code: ProjectCodeSchema,
  run_id: IdSchema.describe('Run ID to record results into'),
  results: z
    .array(ResultInputSchema)
    .min(1)
    .max(
      MAX_RESULTS,
      `A single call records at most ${MAX_RESULTS} results — split larger batches into ` +
        'consecutive calls.',
    )
    .describe(`Results to record, 1 to ${MAX_RESULTS} per call`),
});

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
  run_id: IdSchema,
  hash: z.string().min(1).describe('Result hash to delete'),
});

async function record(rawArgs: unknown) {
  // Tool handlers get raw MCP arguments — the registry only turns the schema
  // into JSON Schema for the protocol, so nothing has checked them yet. An
  // oversized batch has to fail here to fail at all.
  const parsed = RecordSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
      .join('; ');
    const noTitle = parsed.error.issues.some((i) => i.path.at(-1) === 'title');
    throw createToolError(
      `Invalid arguments — ${details}` +
        (noTitle
          ? ". title is required for every result: the test's name; for an existing case read it with qase_get, not qql_search, which misses cases created minutes ago"
          : ''),
      CONTEXT,
    );
  }

  const client = getApiClient();
  const { code, run_id } = parsed.data;
  const loaded = await toResultAsync(getSystemFieldSlugs());
  const dictionary = loaded.match(
    (m) => m,
    (e) => {
      throw createToolError(e, CONTEXT);
    },
  );
  const results = normalizeFieldValues(
    normalizeStatuses(parsed.data.results, dictionary.get('result_status') ?? new Map()),
    dictionary,
  );

  let titles = new Map<string, string>();
  if (needsCustomFieldTitles(results)) {
    const loaded = await toResultAsync(loadCustomFieldTitles(client));
    titles = loaded.match(
      (t) => t,
      (e) => {
        throw createToolError(e, CONTEXT);
      },
    );
  }
  // Refusals keep their own suggestion, so they are thrown outside toResultAsync.
  checkResults(results, titles);
  const models = results.map((r) => toResultCreate(r, titles));

  const res = await toResultAsync(sendResults(client, code, run_id, models));
  return res.match(
    (sent) => (results.length === 1 ? sent.single : { success: true, count: results.length }),
    (e) => {
      throw createToolError(e, CONTEXT);
    },
  );
}

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(
    client.results.deleteResult(args.code, args.run_id, args.hash),
  );
  return result.match(
    () => ({ success: true, hash: args.hash }),
    (e) => {
      throw createToolError(e, CONTEXT);
    },
  );
}

toolRegistry.register({
  name: 'qase_result_record',
  title: 'Record test results',
  description:
    "Record up to 200 results into an existing run in one call, not one per test. Each result needs `title` (the test's name; for an existing case read it with qase_get — qql_search misses cases created minutes ago) and a status; `case_id` links it to a case. In a project that updates cases from results, the case takes this title, steps and fields. Steps, fields, params and attachments are optional. For a finished CI job with no run yet, qase_ci_report creates, records and completes in one call. Cost: one API call for the whole list, about 0.5s.",
  help:
    `Record up to ${MAX_RESULTS} results into an existing run, through Qase API v2 as the Qase ` +
    'reporters do. A case says what should be tested; a result says what happened when it ran. ' +
    'Pass several results in one call rather than calling once per test. ' +
    `${MAX_RESULTS} is the ceiling for one call, and a longer list is refused before anything is ` +
    'written — split it into consecutive calls. Every result needs `title`, the name of the test: ' +
    'for an existing case pass its title, read with qase_get (qql_search misses cases created minutes ago). With the project setting that ' +
    'updates cases from results turned on, the case takes the title, steps and fields sent here; ' +
    "that is the project's choice, not this tool's. Without `case_id` the result finds or creates a " +
    'case by title when the project auto-creates cases from results; `suite` gives its suite path. ' +
    '`status` is a result status of the workspace — passed, failed, blocked, skipped, invalid, or ' +
    'one the workspace added (qase_list entity "system_field", field result_status); a title such ' +
    'as "Not ready" is sent as its slug, and an unknown status is refused before anything is ' +
    'written. `time_ms` is the duration. With `defect: true` on a failed result Qase files the ' +
    'defect itself, so do not also call qase_triage_defect. Steps carry ' +
    'their own `action` and a status (passed, failed, blocked, skipped, in_progress; invalid is ' +
    'sent as failed), and may nest. `fields` sets case fields by name — description, ' +
    'preconditions, postconditions, layer, severity, priority, behavior, type, muted, is_flaky, ' +
    'tags (comma-separated) — or a custom field by its title, with option slugs comma-separated; ' +
    '`custom_field` takes the same values keyed by custom field ID. `params` and `param_groups` ' +
    '(two or more names per group) record the parameters. Each result gets an idempotency `id` ' +
    'unless you pass one, so the same id is never recorded twice. If the run does not exist yet ' +
    'and this is a finished CI job, qase_ci_report creates, records and completes it in one call. ' +
    'Cost: one API call for the whole list, about 0.5s for a small batch.',
  schema: RecordSchema,
  handler: record,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_result_delete',
  title: 'Delete test result',
  description:
    'Delete one result from a run, by run ID and result hash. The case and the rest of the run are untouched; pass rates shift and this cannot be undone. To discard a whole run use qase_run_delete. Asks the user for confirmation first. Cost: one API call, about 0.4s.',
  help:
    'Delete a single result from a run, addressed by run ID and result hash. Use it to remove one ' +
    'wrong or duplicated execution record; the case itself and the rest of the run are untouched. ' +
    'This cannot be undone, and pass rates and any trend built on that run shift accordingly. ' +
    "Results are addressed by hash, not numeric ID. To discard a whole run's worth of results, " +
    'delete the run with qase_run_delete instead of looping here. Deletion asks the user for ' +
    'confirmation and does not proceed without it. Cost: one API call, about 0.4s.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'token-fallback',
});

const UpdateSchema = z.object({
  code: ProjectCodeSchema,
  run_id: IdSchema.describe('Run the result belongs to'),
  hash: z.string().min(1).describe('Result hash, from qase_list {entity: "result"}'),
  status: z
    .enum(['in_progress', 'passed', 'failed', 'blocked', 'skipped'])
    .optional()
    .describe('New status of the result'),
  comment: z.string().optional().describe('Comment shown on the result'),
  stacktrace: z.string().optional().describe('Stack trace of the failure'),
  time_ms: z.number().int().min(0).optional().describe('Execution time in milliseconds'),
  defect: z.boolean().optional().describe('Mark the result as a defect'),
  steps: z.array(ResultStepSchema).optional().describe('Replaces the step results'),
  attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
});

async function update(args: z.infer<typeof UpdateSchema>) {
  const { code, run_id, hash, ...data } = changesOf(
    args,
    UpdateSchema,
    ['code', 'run_id', 'hash'],
    'qase_result_update',
  );
  const result = await toResultAsync(
    getApiClient().results.updateResult(code, run_id, hash, data as any),
  );
  return result.match(
    (r) => r.data.result ?? { success: true, hash },
    (e) => {
      throw createToolError(e, CONTEXT);
    },
  );
}

toolRegistry.register({
  name: 'qase_result_update',
  title: 'Update test result',
  description:
    'Change a result already recorded in a run, by run ID and result hash: its status, comment, stack trace, time, step results or attachments. Only the fields you pass change. To record a new result, use qase_result_record. Cost: one API call, about 0.4s.',
  help:
    'Change a result already recorded in a run — correct a status after a re-check, add the stack ' +
    'trace or a comment, attach evidence. Results are addressed by run ID and hash; find the hash ' +
    'with qase_list (entity "result", filter `run`). Only the fields you pass are sent, but `steps` ' +
    'replaces the step results as a whole. Status is one of in_progress, passed, failed, blocked, ' +
    'skipped. A call with nothing to change is refused before it reaches the API. To record a new ' +
    'execution use qase_result_record instead. A null value counts as not passed, so it never wipes a field; to empty a text field, pass an empty string. Cost: one API call, about 0.4s.',
  schema: UpdateSchema,
  handler: update,
  effect: 'update',
});
