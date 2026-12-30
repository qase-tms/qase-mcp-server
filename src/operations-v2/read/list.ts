import { z } from 'zod';
import { withArgAliases } from '../../utils/arg-aliases.js';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError, ToolExecutionError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';
import { projectFields } from '../../utils/response-shape.js';
import { richResult, summaryBlock, dataBlock, markdownTable } from '../../utils/rich-response.js';
import { ListOutput } from '../../utils/output-schemas.js';
import { noteDetail } from '../../utils/tool-telemetry.js';
import { LIST_ENTITIES, type ListEntity, type Page } from './list-entities.js';

const CONTEXT = 'list operation';
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
/** Past this the listing stops adding records and says where to continue. */
const MAX_ITEMS_BYTES = 50_000;
const TABLE_ROWS = 25;
/** The API refuses a larger offset ("The offset may not be greater than 100000") and caps result counts there. */
const API_MAX_OFFSET = 100_000;

const ENTITY_NAMES = Object.keys(LIST_ENTITIES) as [string, ...string[]];

const Schema = z.object({
  entity: z.enum(ENTITY_NAMES).describe('Record type to list'),
  code: ProjectCodeSchema.optional().describe('Project code; required for project records'),
  filters: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Simple filters the API supports for this entity, e.g. {"status":"failed"}; see qase_tool_help',
    ),
  order: z.enum(['newest', 'oldest']).optional().describe('newest (default) or oldest first'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .optional()
    .describe('Records per page, 1-100, default 25'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Records to skip; pass next_offset to continue'),
  fields: z
    .array(z.string())
    .optional()
    .describe('Top-level fields to keep; omitted = a compact set, ["*"] = everything'),
  include: z
    .string()
    .optional()
    .describe('Related records to embed: "cases" for run, "external_issues" for case'),
});

type Args = z.infer<typeof Schema>;

/** The entity's own name; agents often write the plural ("suites"). */
function entityName(raw: unknown): string {
  if (typeof raw === 'string') {
    if (Object.hasOwn(LIST_ENTITIES, raw)) return raw;
    const singular = raw.replace(/s$/, '');
    if (Object.hasOwn(LIST_ENTITIES, singular)) return singular;
  }
  throw new ToolExecutionError(
    `Unknown entity "${String(raw)}". Listable: ${ENTITY_NAMES.join(', ')}`,
  );
}

function entityOf(name: string): ListEntity {
  return LIST_ENTITIES[name as keyof typeof LIST_ENTITIES];
}

/** What a filter takes, for the error that refuses a value. */
function expected(schema: z.ZodType): string {
  if (schema.description) return schema.description;
  if (schema instanceof z.ZodEnum) return `one of ${schema.options.join(', ')}`;
  return `a ${schema.def.type === 'number' ? 'whole number' : schema.def.type}`;
}

function checkPairs(name: string, entity: ListEntity, checked: Record<string, unknown>): void {
  for (const [key, needed] of Object.entries(entity.requires ?? {})) {
    if (key in checked && !(needed in checked)) {
      throw new ToolExecutionError(`Filter "${key}" on ${name} needs "${needed}" as well.`);
    }
  }
}

function checkMandatory(name: string, entity: ListEntity, checked: Record<string, unknown>): void {
  const missing = (entity.mandatory ?? []).filter((key) => !(key in checked));
  if (missing.length) {
    const wanted = missing.map((key) => `${key} (${expected(entity.filters[key])})`);
    throw new ToolExecutionError(
      `Listing ${name} needs filters: ${missing.join(', ')}.`,
      `Pass in \`filters\`: ${wanted.join(', ')}.`,
    );
  }
}

/** The filters under their own names; two names for one filter are refused. */
function resolveAliases(
  name: string,
  entity: ListEntity,
  filters: object,
): Record<string, unknown> {
  const aliases = entity.aliases ?? {};
  const given: Record<string, unknown> = {};
  const writtenAs: Record<string, string> = {};
  for (const [raw, value] of Object.entries(filters)) {
    const key = Object.hasOwn(aliases, raw) ? aliases[raw] : raw;
    if (Object.hasOwn(writtenAs, key)) {
      throw new ToolExecutionError(
        `Pass either ${writtenAs[key]} or ${raw} for ${name}, not both.`,
      );
    }
    writtenAs[key] = raw;
    given[key] = value;
  }
  return given;
}

/** Checked here, not by the schema: tools/call hands the handler raw arguments. */
function checkFilters(
  name: string,
  entity: ListEntity,
  filters: unknown = {},
): Record<string, unknown> {
  if (filters === null || typeof filters !== 'object' || Array.isArray(filters)) {
    throw new ToolExecutionError('filters must be an object of filter name to value');
  }
  const allowed = Object.keys(entity.filters);
  const checked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(resolveAliases(name, entity, filters))) {
    const schema = Object.hasOwn(entity.filters, key) ? entity.filters[key] : undefined;
    if (!schema) {
      throw new ToolExecutionError(
        `Unknown filter "${key}" for ${name}. Allowed: ${allowed.join(', ') || 'none'}`,
        'For conditions the list endpoint cannot express, use qql_search.',
      );
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new ToolExecutionError(
        `Invalid value for filter "${key}" on ${name}: ${JSON.stringify(value)}. ` +
          `Expected: ${expected(schema)}`,
      );
    }
    checked[key] = parsed.data;
  }
  checkPairs(name, entity, checked);
  checkMandatory(name, entity, checked);
  return checked;
}

/** Checked here, not by the schema, like the filters. */
function checkInclude(name: string, entity: ListEntity, include: unknown): string | undefined {
  if (include === undefined) return undefined;
  if (Array.isArray(include) && include.length === 1) include = include[0];
  const allowed = entity.include ?? [];
  if (typeof include !== 'string' || !allowed.includes(include)) {
    throw new ToolExecutionError(
      `Cannot include ${JSON.stringify(include)} when listing ${name}. ` +
        (allowed.length ? `Allowed: ${allowed.join(', ')}` : `The ${name} list embeds nothing.`),
    );
  }
  return include;
}

/** The fields to keep: what was asked for, or the compact set — plus anything included. */
function fieldsFor(entity: ListEntity, fields: string[] | undefined, include?: string): string[] {
  const chosen = fields?.length ? fields : entity.defaultFields;
  if (!include || chosen.includes('*') || chosen.includes(include)) return chosen;
  return [...chosen, include];
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** What a listing asks the API for, whatever page it is on. */
interface ListQuery {
  name: string;
  entity: ListEntity;
  code: string | undefined;
  filters: Record<string, unknown>;
  include: string | undefined;
}

/** Status values the list endpoints take (checked on DEVX); results also take the workspace's own. */
const STATUS_VALUES: Record<string, string> = {
  result:
    'passed, failed, blocked, skipped, retest, in_progress, invalid, or a status the workspace ' +
    'added, by its slug (qase_list {entity: "system_field"})',
  run: 'in_progress, passed, failed, aborted',
};

async function fetchPage(q: ListQuery, limit: number, offset: number): Promise<Page> {
  const result = await toResultAsync(
    q.entity.fetch(getApiClient(), q.code, q.filters, limit, offset, q.include),
  );
  return result.match(
    (p) => p,
    (e) => {
      const error = createToolError(e, CONTEXT);
      if (/filters\.status/.test(e) && STATUS_VALUES[q.name]) {
        error.suggestion = `A ${q.name} status filter takes ${STATUS_VALUES[q.name]}.`;
      }
      throw error;
    },
  );
}

/**
 * One page in the requested order. The API lists in one fixed order — oldest
 * first, except the entities marked `newestFirst` — and cannot sort, so the
 * opposite order is read from the end: a probe for the count, then the slice
 * that ends `offset` records before the last one, reversed.
 */
async function readPage(
  q: ListQuery,
  order: 'newest' | 'oldest',
  limit: number,
  offset: number,
): Promise<Page> {
  const { name, entity } = q;
  if (!entity.paginated) {
    const all = await fetchPage(q, limit, offset);
    const ordered = order === 'newest' ? [...all.items].reverse() : all.items;
    return { total: all.items.length, items: ordered.slice(offset, offset + limit) };
  }
  const apiOrder = entity.newestFirst ? 'newest' : 'oldest';
  if (order === apiOrder) return fetchPage(q, limit, offset);

  const { total } = await fetchPage(q, 1, 0);
  // Past the bound the API neither pages nor counts exactly (results are
  // "counted up to the pagination bound"), so the end of the list is unknown.
  if (total >= API_MAX_OFFSET) {
    throw new ToolExecutionError(
      `At least ${total} ${name}s match — past ${API_MAX_OFFSET}, the furthest the Qase API pages and counts, so the ${order} cannot be located. ` +
        'Narrow them with filters — a run, a status, a time range — or use qql_search, which sorts by date.',
    );
  }
  const end = Math.max(0, total - offset);
  if (end === 0) return { total, items: [] };
  const start = Math.max(0, end - limit);
  const slice = await fetchPage(q, end - start, start);
  return { total, items: [...slice.items].reverse() };
}

/** Keep records while the page stays under the byte cap. */
function capItems(items: unknown[]): { kept: unknown[]; truncated: boolean } {
  let bytes = 2;
  const kept: unknown[] = [];
  for (const item of items) {
    bytes += JSON.stringify(item).length + 1;
    if (bytes > MAX_ITEMS_BYTES && kept.length > 0) return { kept, truncated: true };
    kept.push(item);
  }
  return { kept, truncated: false };
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').substring(0, 50);
}

function summary(name: string, total: number, items: unknown[], offset: number): string {
  const lines = [`**${total}** ${name}s, showing ${items.length} from offset ${offset}`];
  const rows = items
    .slice(0, TABLE_ROWS)
    .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object');
  if (rows.length) {
    const headers = Object.keys(rows[0]).slice(0, 6);
    lines.push(
      '',
      markdownTable(
        headers,
        rows.map((r) => headers.map((h) => cell(r[h]))),
      ),
    );
  }
  return lines.join('\n');
}

async function handler(rawArgs: Args) {
  const args = withArgAliases(rawArgs);
  const name = entityName(args.entity);
  const entity = entityOf(name);
  if (entity.scope === 'project' && !args.code) {
    throw new ToolExecutionError(`Project code is required to list ${name} records`);
  }
  const filters = checkFilters(name, entity, args.filters);
  const include = checkInclude(name, entity, args.include);
  const order = args.order === 'oldest' ? 'oldest' : 'newest';
  const limit = clamp(args.limit, 1, MAX_LIMIT, DEFAULT_LIMIT);
  const offset = clamp(args.offset, 0, Number.MAX_SAFE_INTEGER, 0);
  noteDetail(name);

  const query = { name, entity, code: args.code, filters, include };
  const { total, items } = await readPage(query, order, limit, offset);
  const projected = projectFields(items, fieldsFor(entity, args.fields, include));
  const { kept, truncated } = capItems(projected);
  const count = kept.length;

  const structured = {
    entity: name,
    total,
    count,
    offset,
    order,
    next_offset: offset + count < total ? offset + count : null,
    ...(truncated && { truncated: true }),
    items: kept,
  };
  return richResult(
    [summaryBlock(summary(name, total, kept, offset)), dataBlock(structured)],
    structured,
  );
}

const ENTITY_HELP = Object.entries(LIST_ENTITIES as Record<string, ListEntity>)
  .map(([name, e]) => {
    const filters = Object.keys(e.filters).map((f) =>
      e.mandatory?.includes(f) ? `${f} (required)` : f,
    );
    const where = e.scope === 'global' ? 'workspace' : 'needs code';
    const filtered = filters.length ? `; filters: ${filters.join(', ')}` : '';
    return `${name} (${where}${filtered})`;
  })
  .join('; ');

toolRegistry.register({
  name: 'qase_list',
  title: 'List records',
  description:
    'List records of one type, newest first, with the simple filters the API offers — cases, runs, results, defects, suites, plans, milestones, environments, shared steps, reviews, review comments and more. Page with `offset` = `next_offset`. For one known record use qase_get; for conditions across fields or projects use qql_search. Cost: one or two API calls, 0.3-1s.',
  help:
    'List records of one type in a project or the workspace. Order is newest first by default — ' +
    'the API itself lists oldest first, so newest costs one extra call to count — or pass ' +
    '`order: "oldest"`. The review_comment endpoint is the reverse: it lists newest first, so there ' +
    'oldest costs the extra call. `limit` is 1-100 (default 25); continue with `offset` set to the ' +
    '`next_offset` returned, which is null on the last page. Records come back with a compact set ' +
    'of fields; name the ones you need in `fields`, or pass ["*"] for everything. A page is capped ' +
    'at about 50 KB: when it is cut short, `truncated` is true and `next_offset` points at the ' +
    'first record left out. `filters` takes only what the list endpoint supports, named as the API ' +
    'names them; an unknown filter is refused with the list of allowed ones. `include` embeds ' +
    'related records where the list endpoint can: "cases" on run lists (one entry per result), ' +
    '"external_issues" on case lists. For anything else — ' +
    'several conditions, ranges, other projects, aggregation — use qql_search; for one record by ' +
    `ID, qase_get. Entities: ${ENTITY_HELP}. Cost: one API call for oldest-first, two for ` +
    'newest-first (the other way round for review_comment), about 0.3-1s.',
  schema: Schema,
  handler,
  effect: 'read',
  outputSchema: ListOutput,
});
