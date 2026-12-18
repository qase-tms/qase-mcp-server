/**
 * Results through Qase API v2, the way the Qase reporters send them
 * (qase-javascript-commons ResultTransformer): the caller names the test, a
 * case is linked through testops_ids, steps carry their own action, and every
 * result has an idempotency id.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ResultCreate, ResultStep, ResultStepStatus } from 'qase-api-v2-client';
import { ToolExecutionError, toResultAsync, createToolError } from '../../utils/errors.js';
import { getSystemFieldSlugs } from '../../utils/case-enums.js';
import type { ResultCreate as ResultCreateV1 } from 'qase-api-client';
import type { QaseApiClient } from '../../client/index.js';
import { isRouteMissing, withV1Fallback } from '../../client/v2-fallback.js';

const STEP_STATUSES = ['passed', 'failed', 'blocked', 'skipped', 'in_progress', 'invalid'] as const;

export type StepInput = {
  action: string;
  expected_result?: string;
  input_data?: string;
  status: (typeof STEP_STATUSES)[number];
  comment?: string;
  attachments?: string[];
  steps?: StepInput[];
};

export const StepInputSchema: z.ZodType<StepInput> = z.lazy(() =>
  z.object({
    action: z.string().min(1).describe('What the step did'),
    expected_result: z.string().optional(),
    input_data: z.string().optional(),
    status: z.enum(STEP_STATUSES),
    comment: z.string().optional(),
    attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
    steps: z.array(StepInputSchema).optional().describe('Nested steps, same shape'),
  }),
);

/**
 * Agents pass a case id as a string, "12" or the case code "DEMO-12" from the
 * UI. Only a code of this project is read as an id; anything else stays for
 * the schema to refuse.
 */
export function withNumericCaseIds(args: unknown): unknown {
  if (!args || typeof args !== 'object') return args;
  const { code, results } = args as { code?: unknown; results?: unknown };
  if (!Array.isArray(results)) return args;
  const ofProject = typeof code === 'string' ? code.toUpperCase() : undefined;
  const asNumber = (v: string): number | undefined => {
    const m = /^(?:(\w+)-)?(\d+)$/.exec(v.trim());
    if (!m || (m[1] !== undefined && m[1].toUpperCase() !== ofProject)) return undefined;
    return Number(m[2]);
  };
  return {
    ...args,
    results: results.map((r) => {
      const id = (r as { case_id?: unknown } | null)?.case_id;
      const n = typeof id === 'string' ? asNumber(id) : undefined;
      return n === undefined ? r : { ...r, case_id: n };
    }),
  };
}

export const ResultInputSchema = z.object({
  title: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "The test's name. Leave it out with case_id and the case's own title is used; pass it " +
        'for a result without case_id. In a project that updates cases from results, the case ' +
        'takes this title.',
    ),
  case_id: z.number().int().positive().optional().describe('Case the result belongs to'),
  status: z
    .string()
    .min(1)
    .describe(
      'Result status, slug or title: passed, failed, blocked, skipped, invalid, or one the workspace added ' +
        '(qase_list entity "system_field", field result_status)',
    ),
  comment: z.string().optional(),
  stacktrace: z.string().optional(),
  time_ms: z.number().int().min(0).optional().describe('Duration in milliseconds'),
  defect: z
    .boolean()
    .optional()
    .describe(
      'For a failed result, Qase files the defect itself — do not also call qase_triage_defect',
    ),
  attachments: z.array(z.string()).optional().describe('Hashes from qase_attachment_upload'),
  steps: z.array(StepInputSchema).optional(),
  fields: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'Case fields by name: description, preconditions, postconditions, layer, severity, ' +
        'priority, behavior, type, muted, is_flaky, tags (comma-separated), or a case custom ' +
        'field by its title, option slugs comma-separated. Stored with the result; system fields ' +
        'also update the case where the project updates cases from results, custom fields never ' +
        'do (qase_case_update sets them on the case)',
    ),
  custom_field: z
    .record(z.string(), z.string())
    .optional()
    .describe('Custom field values keyed by custom field ID; sent by title'),
  params: z.record(z.string(), z.string()).optional().describe('Parameter name to value'),
  param_groups: z
    .array(z.array(z.string()))
    .optional()
    .describe('Groups of parameter names, two or more per group'),
  suite: z
    .array(z.string())
    .optional()
    .describe('Suite path from the root, for a case created from this result'),
  id: z.string().optional().describe('Idempotency key; generated when omitted'),
});

export type ResultInput = z.infer<typeof ResultInputSchema>;

export function needsCustomFieldTitles(inputs: ResultInput[]): boolean {
  return inputs.some((r) => r.custom_field && Object.keys(r.custom_field).length > 0);
}

/**
 * The API checks the status against the workspace's slugs and rejects the whole
 * batch on one miss; checked here so qase_ci_report refuses before a run exists.
 * `slugs` maps a slug or an option title, lower-cased, to the slug.
 */
export function normalizeStatuses(
  inputs: ResultInput[],
  slugs: Map<string, string>,
): ResultInput[] {
  return inputs.map((r, i) => {
    const slug = slugs.get(r.status.trim().toLowerCase());
    if (!slug) {
      const valid = [...new Set(slugs.values())].join(', ');
      throw new ToolExecutionError(
        `results.${i}.status: "${r.status}" is not a result status of this workspace. Use one of: ${valid}.`,
      );
    }
    return slug === r.status ? r : { ...r, status: slug };
  });
}

/** The case fields in `fields` that v2 checks against the option slugs. */
const DICTIONARY_FIELDS = ['priority', 'severity', 'layer', 'type', 'behavior'];

/**
 * Agents write option titles ("High"), v2 takes only slugs ("high"). A value
 * that matches no option is left for the API to reject with its own message.
 */
export function normalizeFieldValues(
  inputs: ResultInput[],
  dictionary: Map<string, Map<string, string>>,
): ResultInput[] {
  return inputs.map((r) => {
    if (!r.fields) return r;
    let fields = r.fields;
    for (const name of DICTIONARY_FIELDS) {
      const value = r.fields[name];
      const slug = value === undefined ? undefined : dictionary.get(name)?.get(value.toLowerCase());
      if (slug !== undefined && slug !== value) fields = { ...fields, [name]: slug };
    }
    return fields === r.fields ? r : { ...r, fields };
  });
}

/** Refusals the API would answer with a 500 or by dropping the whole batch. */
export function checkResults(inputs: ResultInput[], customFieldTitles: Map<string, string>): void {
  inputs.forEach((r, i) => {
    const where = `results.${i}`;
    for (const key of Object.keys(r.fields ?? {})) {
      // The API takes a numeric name for a custom field ID and fails with a 500.
      if (/^\d+$/.test(key)) {
        throw new ToolExecutionError(
          `${where}.fields: "${key}" looks like a custom field ID; name a custom field by its title.`,
          'Pass the ID in custom_field instead, or the title in fields (qase_list entity "custom_field").',
        );
      }
    }
    for (const id of Object.keys(r.custom_field ?? {})) {
      if (!customFieldTitles.has(id)) {
        throw new ToolExecutionError(
          `${where}.custom_field: no custom field with ID ${id} in this workspace.`,
          'List them with qase_list {entity: "custom_field"}.',
        );
      }
    }
    const params = r.params ?? {};
    if (Object.keys(params).some((name) => name.trim() === '')) {
      throw new ToolExecutionError(`${where}.params: a parameter has an empty name.`);
    }
    if (r.param_groups?.length && !r.params) {
      throw new ToolExecutionError(
        `${where}.param_groups needs params: give each grouped parameter its value in params.`,
      );
    }
    for (const group of r.param_groups ?? []) {
      const missing = group.find((name) => !Object.hasOwn(params, name));
      if (missing !== undefined) {
        throw new ToolExecutionError(
          `${where}.param_groups names "${missing}", which params does not have.`,
        );
      }
      if (group.length < 2) {
        throw new ToolExecutionError(
          `${where}.param_groups: a group needs at least two parameter names, got ${JSON.stringify(group)}.`,
          'A single parameter belongs in params alone.',
        );
      }
    }
  });
}

function toStep(step: StepInput): ResultStep {
  const data: ResultStep['data'] = { action: step.action };
  if (step.expected_result !== undefined) data.expected_result = step.expected_result;
  if (step.input_data !== undefined) data.input_data = step.input_data;

  // v2 has no "invalid" step status and rejects the whole result on it.
  const status = (step.status === 'invalid' ? 'failed' : step.status) as ResultStepStatus;
  const execution: NonNullable<ResultStep['execution']> = { status };
  if (step.comment !== undefined) execution.comment = step.comment;
  if (step.attachments !== undefined) execution.attachments = step.attachments;

  const out: ResultStep = { data, execution };
  if (step.steps?.length) out.steps = step.steps.map(toStep);
  return out;
}

export function toResultCreate(
  input: ResultInput,
  customFieldTitles: Map<string, string>,
): ResultCreate {
  const execution: ResultCreate['execution'] = { status: input.status };
  if (input.time_ms !== undefined) execution.duration = input.time_ms;
  if (input.stacktrace !== undefined) execution.stacktrace = input.stacktrace;

  const model: ResultCreate = {
    id: input.id ?? randomUUID(),
    title: input.title ?? '',
    execution,
    defect: input.defect ?? false,
  };
  if (input.case_id !== undefined) model.testops_ids = [input.case_id];
  if (input.comment !== undefined) model.message = input.comment;
  if (input.attachments !== undefined) model.attachments = input.attachments;
  if (input.steps?.length) model.steps = input.steps.map(toStep);

  const legacy = Object.fromEntries(
    Object.entries(input.custom_field ?? {}).map(([id, value]) => [
      customFieldTitles.get(id) ?? id,
      value,
    ]),
  );
  const fields = { ...legacy, ...input.fields };
  if (Object.keys(fields).length) model.fields = fields;

  if (input.params !== undefined) model.params = input.params;
  if (input.param_groups !== undefined) model.param_groups = input.param_groups;
  if (input.suite?.length) {
    model.relations = { suite: { data: input.suite.map((title) => ({ title })) } };
  }
  return model;
}

/**
 * Case custom fields, ID → title, for the legacy `custom_field` argument. Only
 * case fields: v2 resolves a name in `fields` against them alone.
 */
export async function loadCustomFieldTitles(
  client: Pick<QaseApiClient, 'customFieldsV2' | 'customFields'>,
  pageSize = 100,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  for (let offset = 0; ; offset += pageSize) {
    const { data } = await withV1Fallback<{
      data: { result?: { total?: number; entities?: Array<{ id?: number; title?: string }> } };
    }>(
      () => client.customFieldsV2.getCustomFieldsV2('case', undefined, pageSize, offset),
      () => client.customFields.getCustomFields('case', undefined, pageSize, offset),
    );
    const entities = data.result?.entities ?? [];
    for (const f of entities) {
      if (f.id !== undefined && f.title) titles.set(String(f.id), f.title);
    }
    if (!entities.length || offset + entities.length >= (data.result?.total ?? 0)) break;
  }
  return titles;
}

/** The v1 body for a v2 model, for a host that serves no API v2. */
export function toV1Result(model: ResultCreate): ResultCreateV1 {
  const caseId = model.testops_ids?.[0];
  if (caseId === undefined) {
    throw new ToolExecutionError(
      'This Qase host has no API v2, and a result without case_id needs it.',
      'Pass case_id for every result.',
    );
  }
  const out: ResultCreateV1 = {
    case_id: caseId,
    status: model.execution.status,
    defect: model.defect ?? false,
  };
  if (model.message != null) out.comment = model.message;
  if (model.execution.stacktrace != null) out.stacktrace = model.execution.stacktrace;
  if (model.execution.duration != null) out.time_ms = model.execution.duration;
  if (model.attachments?.length) out.attachments = model.attachments;
  if (model.steps?.length) {
    out.steps = model.steps.map((s, i) => {
      const step: NonNullable<ResultCreateV1['steps']>[number] = {
        position: i + 1,
        status: s.execution?.status as unknown as NonNullable<
          ResultCreateV1['steps']
        >[number]['status'],
      };
      if (s.execution?.comment !== undefined) step.comment = s.execution.comment;
      if (s.execution?.attachments?.length) step.attachments = s.execution.attachments;
      return step;
    });
  }
  return out;
}

type ResultClient = Pick<QaseApiClient, 'resultsV2' | 'results'>;

/** One model to the single endpoint, several to bulk; v1 only when the host lacks v2. */
export async function sendResults(
  client: ResultClient,
  code: string,
  runId: number,
  models: ResultCreate[],
): Promise<{ single?: { case_id?: number | null; hash?: string } }> {
  try {
    if (models.length === 1) {
      const { data } = await client.resultsV2.createResultV2(code, runId, models[0]);
      return { single: data.result ?? {} };
    }
    await client.resultsV2.createResultsV2(code, runId, { results: models });
    return {};
  } catch (error) {
    if (!isRouteMissing(error)) throw error;
  }
  const v1 = models.map(toV1Result);
  if (v1.length === 1) {
    const { data } = await client.results.createResult(code, runId, v1[0]);
    return { single: (data.result ?? {}) as { case_id?: number; hash?: string } };
  }
  await client.results.createResultBulk(code, runId, { results: v1 });
  return {};
}

/** The error for arguments the result schema refused, with the title hint when it applies. */
export function invalidArguments(issues: z.core.$ZodIssue[], context: string): ToolExecutionError {
  const details = issues
    .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
    .join('; ');
  return createToolError(`Invalid arguments — ${details}`, context);
}

async function unwrap<T>(promise: Promise<T>, context: string): Promise<T> {
  const result = await toResultAsync(promise);
  return result.match(
    (value) => value,
    (e) => {
      throw createToolError(e, context);
    },
  );
}

/**
 * Everything that can refuse results before one is written: statuses and
 * field values to slugs, legacy custom field IDs to titles, the batch-killing
 * checks, then the v2 models.
 */
/** Cases read at once while filling titles: enough to be quick, few enough not to flood the API. */
const CASE_READS_AT_ONCE = 5;

/**
 * A result needs a title, and agents mostly send only case_id: fill the
 * missing ones with the case's own title, which is also the title that leaves
 * the case unchanged in a project that updates cases from results.
 */
async function fillTitles(
  client: Pick<QaseApiClient, 'cases'>,
  code: string,
  inputs: ResultInput[],
  context: string,
): Promise<ResultInput[]> {
  inputs.forEach((r, i) => {
    if (r.title === undefined && r.case_id === undefined) {
      throw createToolError(
        `results.${i}: pass title (the test's name) or case_id — a result needs one of them`,
        context,
      );
    }
  });
  const ids = [...new Set(inputs.filter((r) => r.title === undefined).map((r) => r.case_id!))];
  const titles = new Map<number, string>();
  for (let i = 0; i < ids.length; i += CASE_READS_AT_ONCE) {
    await Promise.all(
      ids.slice(i, i + CASE_READS_AT_ONCE).map(async (id) => {
        const read = await toResultAsync(client.cases.getCase(code, id));
        const title = read.isOk() ? read.value.data.result?.title : undefined;
        if (!title) {
          const why = read.isErr() ? ` (${read.error})` : '';
          throw createToolError(
            `Could not read case ${id} in ${code} to take its title${why} — pass title, the test's name, for that result`,
            context,
          );
        }
        titles.set(id, title);
      }),
    );
  }
  return inputs.map((r) =>
    r.title === undefined && r.case_id !== undefined ? { ...r, title: titles.get(r.case_id) } : r,
  );
}

export async function prepareResults(
  client: Pick<QaseApiClient, 'customFieldsV2' | 'customFields' | 'cases'>,
  code: string,
  inputs: ResultInput[],
  context: string,
): Promise<{ results: ResultInput[]; models: ResultCreate[] }> {
  const dictionary = await unwrap(getSystemFieldSlugs(), context);
  const withTitles = await fillTitles(client, code, inputs, context);
  const results = normalizeFieldValues(
    normalizeStatuses(withTitles, dictionary.get('result_status') ?? new Map()),
    dictionary,
  );
  const titles = needsCustomFieldTitles(results)
    ? await unwrap(loadCustomFieldTitles(client), context)
    : new Map<string, string>();
  checkResults(results, titles);
  return { results, models: results.map((r) => toResultCreate(r, titles)) };
}
