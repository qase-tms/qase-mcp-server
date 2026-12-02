import { getApiClient } from '../client/index.js';
import { getCache, buildCacheKey, hashToken } from '../cache/index.js';
import { getEffectiveToken } from './auth-context.js';

type CaseEnumField =
  | 'priority'
  | 'type'
  | 'behavior'
  | 'severity'
  | 'status'
  | 'layer'
  | 'automation'
  | 'is_flaky';

const caseEnumFields: CaseEnumField[] = [
  'priority',
  'type',
  'behavior',
  'severity',
  'status',
  'layer',
  'automation',
  'is_flaky',
];

interface SystemFieldOption {
  id: number;
  slug: string;
  title?: string;
}

interface SystemFieldResponse {
  slug: string;
  options?: SystemFieldOption[];
}

type SystemFieldMap = Record<string, Record<string, number>>;

// System fields are workspace-level config (priority, severity, status options,
// etc.) that change on the order of hours to days when an admin reconfigures
// the workspace. 5 minutes balances freshness against API call frequency; do
// not decrease below 1 minute without measuring.
const SYSTEM_FIELDS_TTL_MS = 5 * 60 * 1000;

function normalizeEnumValue(raw: unknown, lookup?: Record<string, number>): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') return raw;
  if (typeof raw !== 'string') return undefined;

  const trimmed = raw.trim();
  if (trimmed === '') return undefined;

  const parsed = Number(trimmed);
  if (Number.isInteger(parsed)) return parsed;

  const lower = trimmed.toLowerCase();
  return lookup?.[lower];
}

function buildFieldLookup(entry: SystemFieldResponse): Record<string, number> | undefined {
  if (!entry.options || entry.options.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const opt of entry.options) {
    out[opt.slug.toLowerCase()] = opt.id;
    if (opt.title) out[opt.title.toLowerCase()] = opt.id;
    out[opt.id.toString()] = opt.id;
  }
  return out;
}

function systemFieldsKey(): string {
  const token = getEffectiveToken();
  const host = process.env.QASE_API_DOMAIN || 'api.qase.io';
  return buildCacheKey({
    host,
    tenantId: hashToken(token),
    resource: 'system_fields',
  });
}

async function fetchSystemFieldMaps(): Promise<SystemFieldMap> {
  const client = getApiClient();
  const response = await client.systemFields.getSystemFields();
  const map: SystemFieldMap = {};

  for (const entry of response.data.result as SystemFieldResponse[]) {
    const slug = entry.slug.toLowerCase();
    const lookup = buildFieldLookup(entry);
    if (lookup) map[slug] = lookup;
  }
  return map;
}

/**
 * Resolve system-field metadata from cache, fetching from the API on miss.
 *
 * Note on concurrency: this function does not coalesce concurrent cache
 * misses. If two requests race past a cold cache simultaneously, both will
 * hit the API. This is deliberate — the axios-level in-flight deduplication
 * added in Task 12 of the Phase 1 plan coalesces identical GETs at the HTTP
 * layer, which is a more general fix that also covers other metadata
 * fetches, so there is no need to reimplement it here.
 */
async function getSystemFieldMaps(): Promise<SystemFieldMap> {
  const cache = await getCache();
  const key = systemFieldsKey();

  const cached = await cache.get<SystemFieldMap>(key);
  if (cached) return cached;

  const fresh = await fetchSystemFieldMaps();
  await cache.set(key, fresh, SYSTEM_FIELDS_TTL_MS);
  return fresh;
}

/**
 * Replace enum labels with the numeric IDs the API expects, for the named
 * fields, using the workspace's own system fields — so a workspace that has
 * added its own option is handled as well as the built-in ones.
 */
export async function normalizeEnumFields<T extends Record<string, unknown>>(
  data: T,
  fields: readonly string[],
): Promise<T> {
  const normalized = { ...data };
  const systemFields = await getSystemFieldMaps();

  for (const field of fields) {
    const raw = normalized[field];
    const lookup = systemFields[field];
    const mapped = normalizeEnumValue(raw, lookup);
    if (mapped !== undefined) {
      (normalized as Record<string, unknown>)[field] = mapped;
    }
  }
  return normalized;
}

/**
 * `is_flaky` is a dictionary field like the rest (0=No, 1=Yes), but its name
 * reads like a boolean and earlier versions declared it as one, so a caller
 * reaching for `true` is the expected mistake rather than an odd one. Map it
 * onto the matching option id.
 *
 * This is deliberately kept out of normalizeEnumValue: for the other enum
 * fields a boolean is a genuine caller mistake, and silently turning
 * `priority: true` into High would be worse than the API rejecting it.
 */
export function coerceFlakyBoolean(value: unknown): unknown {
  if (typeof value !== 'boolean') return value;
  return value ? '1' : '0';
}

export async function normalizeCaseEnums<T extends Record<string, unknown>>(
  caseData: T,
): Promise<T> {
  // qase_case_upsert and the review tools hand their arguments to the handler
  // without parsing them against the schema, so the coercion the schema
  // declares never runs for them — apply it here too.
  const data =
    typeof caseData.is_flaky === 'boolean'
      ? { ...caseData, is_flaky: coerceFlakyBoolean(caseData.is_flaky) }
      : caseData;

  return normalizeEnumFields(data, caseEnumFields);
}

/** @internal — used by tests to pre-populate the tenant-scoped shard. */
export async function __setCaseEnumCacheForTest(snapshot: SystemFieldMap): Promise<void> {
  const cache = await getCache();
  await cache.set(systemFieldsKey(), snapshot, SYSTEM_FIELDS_TTL_MS);
}

/** @internal — used by tests to clear the tenant-scoped shard. */
export async function resetCaseEnumCacheForTest(): Promise<void> {
  const cache = await getCache();
  await cache.delete(systemFieldsKey());
}

function dictionaryKey(): string {
  return buildCacheKey({
    host: process.env.QASE_API_DOMAIN || 'api.qase.io',
    tenantId: hashToken(getEffectiveToken()),
    resource: 'system_field_slugs',
  });
}

/**
 * Every system field with options: field slug → (option slug or title,
 * lower-cased → option slug). The v2 result API takes only option slugs.
 */
export async function getSystemFieldSlugs(): Promise<Map<string, Map<string, string>>> {
  const cache = await getCache();
  const key = dictionaryKey();
  let entries = await cache.get<Array<[string, Array<[string, string]>]>>(key);
  if (!entries) {
    const response = await getApiClient().systemFields.getSystemFields();
    entries = (response.data.result as SystemFieldResponse[]).map((field) => {
      const options: Array<[string, string]> = [];
      for (const opt of field.options ?? []) {
        options.push([opt.slug.toLowerCase(), opt.slug]);
        if (opt.title) options.push([opt.title.toLowerCase(), opt.slug]);
      }
      return [field.slug, options];
    });
    await cache.set(key, entries, SYSTEM_FIELDS_TTL_MS);
  }
  return new Map(entries.map(([field, options]) => [field, new Map(options)]));
}

/** The workspace's result statuses, slug or title (lower-cased) → slug. */
export async function getResultStatusSlugs(): Promise<Map<string, string>> {
  return (await getSystemFieldSlugs()).get('result_status') ?? new Map();
}
