import { z } from 'zod';
import { withArgAliases } from '../../utils/arg-aliases.js';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError, ToolExecutionError } from '../../utils/errors.js';
import { withV1Fallback } from '../../client/v2-fallback.js';
import { ProjectCodeSchema, IdSchema, HashSchema } from '../../utils/validation.js';
import { projectFields } from '../../utils/response-shape.js';
import { noteDetail } from '../../utils/tool-telemetry.js';

const ENTITIES_REQUIRING_CODE = new Set([
  'case',
  'suite',
  'run',
  'result',
  'plan',
  'defect',
  'milestone',
  'environment',
  'shared_step',
  'configuration',
]);

const Schema = z.object({
  entity: z
    .enum([
      'case',
      'suite',
      'run',
      'result',
      'plan',
      'defect',
      'milestone',
      'environment',
      'shared_step',
      'shared_parameter',
      'configuration',
      'attachment',
      'author',
      'user',
      'review',
      'custom_field',
    ])
    .describe('Entity type to fetch'),
  code: ProjectCodeSchema.optional().describe('Project code (required for most entities)'),
  id: z.union([IdSchema, HashSchema]).describe('Entity ID (number) or hash (string)'),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      'Optional field projection — only return these top-level fields. Pass ["*"] for all fields.',
    ),
  include: z
    .string()
    .optional()
    .describe(
      'Comma-separated list of related entities to include in the response. ' +
        'Cases and runs already request their external issue links by default ' +
        '("external_issues" / "external_issue"); pass this only to override that.',
    ),
});

/**
 * Related entities requested automatically so linked issues are visible without
 * the caller knowing about the `include` query parameter. The Qase API omits
 * these fields entirely unless they are asked for.
 */
const DEFAULT_INCLUDE: Record<string, string> = {
  case: 'external_issues',
  run: 'external_issue',
};

/** `include` values the API accepts per entity (checked on DEVX); the others ignore it. */
const KNOWN_INCLUDE: Record<string, string[]> = {
  case: ['external_issues'],
  run: ['cases', 'defects', 'external_issue'],
};

/**
 * The API takes one comma-separated string with no spaces and spells the issue
 * link differently on a case and a run; agents send lists, spaces and the other
 * spelling. Unknown values still go to the API, which may know more of them.
 */
export function normaliseInclude(entity: string, raw: unknown): string | undefined {
  let given: unknown[] = [];
  if (Array.isArray(raw)) given = raw;
  else if (typeof raw === 'string') given = raw.split(',');
  const parts = given
    .map((v) => String(v).trim())
    .filter(Boolean)
    .map((v) => {
      if (/^external_issues?$/i.test(v))
        return entity === 'run' ? 'external_issue' : 'external_issues';
      return v;
    });
  return parts.length ? [...new Set(parts)].join(',') : undefined;
}

const FETCHERS: Record<
  string,
  (client: any, code: string, id: any, include?: string) => Promise<any>
> = {
  case: (c, code, id, include) => c.cases.getCase(code, id, include),
  suite: (c, code, id) => c.suites.getSuite(code, id),
  run: (c, code, id, include) => c.runs.getRun(code, id, include),
  result: (c, code, id) => c.results.getResult(code, id),
  plan: (c, code, id) => c.plans.getPlan(code, id),
  defect: (c, code, id) => c.defects.getDefect(code, id),
  milestone: (c, code, id) => c.milestones.getMilestone(code, id),
  environment: (c, code, id) => c.environment.getEnvironment(code, id),
  shared_step: (c, code, id) => c.sharedSteps.getSharedStep(code, id),
  shared_parameter: (c, _code, id) => c.sharedParameters.getSharedParameter(String(id)),
  configuration: (c, code, _id) => c.configurations.getConfigurations(code),
  attachment: (c, _code, id) => c.attachments.getAttachment(id),
  author: (c, _code, id) => c.authors.getAuthor(id),
  user: (c, _code, id) => c.users.getUser(id),
  custom_field: (c, _code, id) =>
    withV1Fallback(
      () => c.customFieldsV2.getCustomFieldV2(id),
      () => c.customFields.getCustomField(id),
    ),
  review: (c, code, id) => c.reviews.getReview(code, id),
};

/** Entities qql_search can read several of at once. */
const QQL_ENTITIES = new Set(['case', 'run', 'result', 'plan', 'defect']);

/**
 * A 404 names what is missing. Agents read lists of ids one by one and keep
 * going after a miss, so the hint points to reading them together.
 */
function notFoundError(entity: string, code: string | undefined, id: unknown, apiMessage: string) {
  const where = code ? ` in project ${code}` : '';
  const message = `Resource not found: ${entity} ${String(id)}${where} (${apiMessage.replace(/^Resource not found: /, '')})`;
  if (code && /project not found/i.test(apiMessage)) {
    return new ToolExecutionError(
      message,
      `Project ${code} does not exist or this token cannot see it. List the projects with qase_list {entity: "project"}.`,
    );
  }
  if (code && QQL_ENTITIES.has(entity)) {
    return new ToolExecutionError(
      message,
      `To read several ${entity}s, use one qql_search: entity = "${entity}" and project = "${code}" and id in (1, 2, 3) ` +
        `— it returns only the ones that exist. qase_list {entity: "${entity}", code: "${code}"} shows what is there.`,
    );
  }
  const scope = code ? `, code: "${code}"` : '';
  return new ToolExecutionError(
    message,
    `qase_list {entity: "${entity}"${scope}} shows the ${entity}s that exist.`,
  );
}

async function handler(rawArgs: z.infer<typeof Schema>) {
  const args = withArgAliases(rawArgs);
  const { entity, code, fields: fieldList } = args;
  // Agents read a result by its `hash`, the name the API gives it.
  const id = args.id ?? (args as { hash?: unknown }).hash;
  const include = normaliseInclude(entity, args.include);

  // Raw arguments are not validated; the keys show what the agent sent instead.
  if (!entity) {
    const keys =
      Object.keys(args)
        .sort((a, b) => a.localeCompare(b))
        .join(', ') || 'none';
    throw new ToolExecutionError(
      `entity is required: one of ${Object.keys(FETCHERS).join(', ')} (got: ${keys}).`,
      'e.g. {entity: "case", code: "DEMO", id: 12}.',
    );
  }

  if (ENTITIES_REQUIRING_CODE.has(entity) && !code) {
    throw new ToolExecutionError(
      `Project code is required for entity type "${entity}"`,
      `Pass it with the id, e.g. {entity: "${entity}", code: "DEMO", id: ${JSON.stringify(id ?? 1)}}. ` +
        'List the projects with qase_list {entity: "project"}.',
    );
  }
  // Raw arguments are not validated, and the client library's own message is cryptic.
  if (id === undefined || id === null || id === '') {
    throw new ToolExecutionError(
      'id is required: the number of the record, or the hash for a result.',
    );
  }

  const client = getApiClient();
  const fetcher = FETCHERS[entity];
  if (!fetcher) throw createToolError(`Unknown entity type: ${entity}`, 'get operation');
  if (Object.hasOwn(FETCHERS, entity)) noteDetail(entity);

  const effectiveInclude = include ?? DEFAULT_INCLUDE[entity];
  const isDefaultInclude = !include && effectiveInclude !== undefined;

  let result = await toResultAsync(fetcher(client, code || '', id, effectiveInclude));

  // Deployments that don't know the `include` value (older self-hosted
  // instances) reject the request outright — retry without it rather than
  // failing a plain get. An explicit `include` from the caller is never
  // silently dropped. A missing record is missing either way.
  if (result.isErr() && isDefaultInclude && !result.error.startsWith('Resource not found')) {
    result = await toResultAsync(fetcher(client, code || '', id, undefined));
  }

  return result.match(
    (response) => {
      const data = response.data.result;
      return fieldList ? projectFields(data, fieldList) : data;
    },
    (error) => {
      if (error.startsWith('Resource not found')) throw notFoundError(entity, code, id, error);
      if (include && /include is invalid/i.test(error) && KNOWN_INCLUDE[entity]) {
        throw new ToolExecutionError(
          error,
          `A ${entity} takes include values ${KNOWN_INCLUDE[entity].join(', ')}, comma-separated without spaces.`,
        );
      }
      throw createToolError(error, 'get operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_get',
  title: 'Get record',
  description:
    'Fetch one known record by type and ID — case, suite, run, result, plan, defect, milestone, environment, shared_step, review, custom_field and more. Use it only when you already have the ID and want that one record; for several, anything filtered, or a loop over IDs, use qql_search — one search returns the whole page. Cost: one API call, 0.3-0.5s; ten in sequence measured 5.3s against 1.2s for one qql_search.',
  help:
    'Fetch one known record by type and ID: case, suite, run, result, plan, defect, milestone, ' +
    'environment, shared_step, shared_parameter, configuration, attachment, author, user, review, ' +
    'or custom_field. `code` is required for project-scoped entities and can be omitted for ' +
    'global ones (user, author, attachment, custom_field, shared_parameter). Narrow the payload with `fields`, or ' +
    'pass ["*"] for everything. A review comes without its comments: list them with qase_list ' +
    '(entity "review_comment", filters {"review_id": …}). Use this only when you already know the ID and want a single ' +
    'record. For several records, for anything filtered or cross-project, or when you are about ' +
    'to call this in a loop, use qql_search instead — one search returns the whole page at once. ' +
    'Cost: one API call, 0.3-0.5s. Ten of these in sequence measured 5.3s against 1.2s for a ' +
    'single qql_search returning the same ten records, so a loop over IDs is roughly four times ' +
    'slower and ten times more calls.',
  schema: Schema,
  handler,
  effect: 'read',
});
