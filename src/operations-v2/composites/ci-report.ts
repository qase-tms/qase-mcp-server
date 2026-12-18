import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';
import { CiReportOutput } from '../../utils/output-schemas.js';
import { richResult, summaryBlock, dataBlock, markdownTable } from '../../utils/rich-response.js';
import type { ResultCreate } from 'qase-api-v2-client';
import {
  ResultInputSchema,
  invalidArguments,
  prepareResults,
  sendResults,
  withNumericCaseIds,
  type ResultInput,
} from '../write/results-v2.js';

const CONTEXT = 'CI report';

/** What the bulk results endpoint accepts in one request. */
const RESULTS_PER_CALL = 200;

/**
 * A ceiling on one tool call: ten requests, not an open-ended loop. Past this
 * the call risks outliving the client's timeout, and a timeout is the one
 * failure that tells the model nothing about how far the recording got.
 */
const MAX_RESULTS = 2000;

const Schema = z.object({
  code: ProjectCodeSchema,
  title: z.string().min(1).max(255).describe('Run title (e.g., "CI Build #1234")'),
  environment_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('ID of the environment the build ran against'),
  results: z
    .array(ResultInputSchema)
    .min(1)
    .max(
      MAX_RESULTS,
      `One CI report covers at most ${MAX_RESULTS} results — report a larger suite as several ` +
        'runs, or create the run with qase_run_create and record the results in batches.',
    )
    .describe(`Test results to record, 1 to ${MAX_RESULTS} per call`),
  complete: z
    .boolean()
    .optional()
    .default(true)
    .describe('Complete the run after recording results (default: true)'),
  is_autotest: z
    .boolean()
    .optional()
    .default(true)
    .describe('Mark as automated run (default: true)'),
});

type ParsedReport = z.infer<typeof Schema>;
type Client = ReturnType<typeof getApiClient>;

async function openRun(
  client: Client,
  report: ParsedReport,
  results: ResultInput[],
): Promise<number> {
  const cases = [...new Set(results.flatMap((r) => (r.case_id === undefined ? [] : [r.case_id])))];
  const payload: {
    title: string;
    is_autotest: boolean;
    cases?: number[];
    environment_id?: number;
  } = { title: report.title, is_autotest: report.is_autotest };
  if (cases.length) payload.cases = cases;
  if (report.environment_id) payload.environment_id = report.environment_id;

  const res = await toResultAsync(client.runs.createRun(report.code, payload));
  return res.match(
    (r) => (r.data.result as { id: number }).id,
    (e) => {
      throw createToolError(e, `${CONTEXT}: run creation failed`);
    },
  );
}

/**
 * Record in batches of what the endpoint accepts. Split rather than refused: a
 * finished suite of more than RESULTS_PER_CALL tests is the ordinary case.
 */
async function recordInBatches(
  client: Client,
  code: string,
  runId: number,
  models: ResultCreate[],
): Promise<{ recorded: number; batches: number }> {
  let recorded = 0;
  let batches = 0;
  for (let i = 0; i < models.length; i += RESULTS_PER_CALL) {
    const batch = models.slice(i, i + RESULTS_PER_CALL);
    batches += 1;
    const res = await toResultAsync(sendResults(client, code, runId, batch));
    if (res.isErr()) {
      // The run already holds what was recorded and cannot be unwound; repeating
      // this call would build a second run rather than finishing this one.
      throw createToolError(
        `${res.error} — recorded ${recorded} of ${models.length} results before this batch failed. ` +
          `Run ${runId} exists and holds those ${recorded}. Record the remaining ` +
          `${models.length - recorded} with qase_result_record into run ${runId}, ` +
          `${RESULTS_PER_CALL} at a time; calling qase_ci_report again would create a ` +
          'second run instead of completing this one.',
        `${CONTEXT}: result recording failed`,
      );
    }
    recorded += batch.length;
  }
  return { recorded, batches };
}

async function completeRun(client: Client, code: string, runId: number): Promise<string> {
  const res = await toResultAsync(client.runs.completeRun(code, runId));
  // Non-critical: the run exists and holds the results either way.
  return res.isOk() ? 'complete' : 'complete_failed';
}

function summary(
  report: ParsedReport,
  results: ResultInput[],
  runId: number,
  runStatus: string,
  batches: number,
): string {
  const count = (status: string) => results.filter((r) => r.status === status).length;
  const passed = count('passed');
  const failed = count('failed') + count('invalid');
  const blocked = count('blocked');
  const skipped = count('skipped');
  const other = results.length - passed - failed - blocked - skipped;

  let icon = '🟢';
  if (failed > 0) icon = '🔴';
  else if (blocked > 0 || other > 0) icon = '🟡';

  const lines = [
    `## ${icon} CI Report: ${report.title}`,
    '',
    `- **Run ID:** ${runId}`,
    `- **Project:** ${report.code}`,
    `- **Status:** ${runStatus}`,
    `- **Total:** ${results.length}` + (batches > 1 ? ` (recorded in ${batches} requests)` : ''),
    '',
    markdownTable(
      ['Passed', 'Failed', 'Blocked', 'Skipped', 'Other'],
      [[String(passed), String(failed), String(blocked), String(skipped), String(other)]],
      ['r', 'r', 'r', 'r', 'r'],
    ),
  ];
  const failures = results.filter((r) => r.status === 'failed' || r.status === 'invalid');
  if (failures.length) lines.push('', '**Failed cases:**');
  for (const r of failures) {
    const caseRef = r.case_id === undefined ? '' : ` (#${r.case_id})`;
    const comment = r.comment ? ` — ${r.comment}` : '';
    lines.push(`- ${r.title}${caseRef}${comment}`);
  }
  return lines.join('\n');
}

async function handler(rawArgs: unknown) {
  // Raw MCP arguments are not validated by the registry: parsing here applies the
  // defaults and stops an oversized report before a run is created for it.
  const parsed = Schema.safeParse(withNumericCaseIds(rawArgs));
  if (!parsed.success) throw invalidArguments(parsed.error.issues, CONTEXT);
  const report = parsed.data;
  const client = getApiClient();

  // Everything that can refuse the report does so before a run exists.
  const { results, models } = await prepareResults(client, report.code, report.results, CONTEXT);
  const runId = await openRun(client, report, results);
  const { recorded, batches } = await recordInBatches(client, report.code, runId, models);
  const runStatus = report.complete ? await completeRun(client, report.code, runId) : 'active';

  const structured = { run_id: runId, run_status: runStatus, results_recorded: recorded };
  return richResult(
    [summaryBlock(summary(report, results, runId, runStatus, batches)), dataBlock(structured)],
    structured,
  );
}

toolRegistry.register({
  name: 'qase_ci_report',
  title: 'Report CI results',
  description:
    'Report a whole finished CI run in one call: creates the run, records every result, completes it. Use qase_result_record instead when the run already exists and results arrive in stages. Each result needs a status and `case_id` to link a case or `title` (the name of the test); with only `case_id` the case title is used; batches over 200 are split for you, up to 2000. Cost: three API operations behind one call, about 0.7s for a small run.',
  help:
    'Report a whole CI run in one call: creates the run, records every result, and completes it. ' +
    'This is the tool for a pipeline that has just finished — it replaces qase_run_create, then ' +
    'qase_result_record, then qase_run_complete, and leaves no half-open run behind if the agent ' +
    'stops early. Results take the same shape as in qase_result_record: `title` (the name of the ' +
    "test; leave it out with `case_id` and the case's own title is used), a status, `case_id` to " +
    'link a case, and optionally duration, comment, stacktrace, steps, fields, params and ' +
    'attachment hashes. A result without `case_id` finds or creates a case by title when the ' +
    'project auto-creates cases from results. The run is opened on the cases the results name. ' +
    'Use qase_result_record instead when the run ' +
    'already exists and results arrive in stages; use qase_run_create when you need the run left ' +
    `open. A batch larger than ${RESULTS_PER_CALL} is split across requests for you, up to ` +
    `${MAX_RESULTS} results in one report. Cost: one tool call covering three API operations, ` +
    `plus one extra request per ${RESULTS_PER_CALL} results. A run with two results measured ` +
    'about 0.7s, against roughly 1.5s for the same work as three separate calls, and it grows ' +
    'with the number of results rather than with the number of round trips.',
  schema: Schema,
  handler,
  effect: 'upsert',
  outputSchema: CiReportOutput,
});
