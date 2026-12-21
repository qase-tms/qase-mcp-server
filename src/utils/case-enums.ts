import { getApiClient } from '../client/index.js';
import { getCache, buildCacheKey, hashToken } from '../cache/index.js';
import { getEffectiveToken } from './auth-context.js';
import { ToolExecutionError } from './errors.js';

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

/** "Not_set", "not-set" and "NOT  SET" all read as the "Not set" label. */
const labelKey = (value: string) =>
  value
    .toLowerCase()
    .replace(/[-_\s]+/g, ' ')
    .trim();

function normalizeEnumValue(raw: unknown, lookup?: Record<string, number>): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') return raw;
  if (typeof raw !== 'string') return undefined;

  const trimmed = raw.trim();
  if (trimmed === '') return undefined;

  const parsed = Number(trimmed);
  if (Number.isInteger(parsed)) return parsed;

  return lookup?.[labelKey(trimmed)];
}

/** The workspace's labels for a field, for an error that says what to send instead. */
function labelsOf(lookup: Record<string, number>): string[] {
  // Keys go slug, title, id per option, so the last non-numeric key is the title.
  const byId = new Map<number, string>();
  for (const [key, id] of Object.entries(lookup)) {
    if (!/^\d+$/.test(key) && key !== 'undefined') byId.set(id, key);
  }
  return [...byId.values()];
}

/**
 * The value as the option id the workspace has, or an error naming the labels
 * it does have: the API answers an unknown value with bare ids ("Allowed
 * values: 1, 2, 3, 4"), which tells the agent nothing it can send.
 */
function resolveEnumValue(
  field: string,
  raw: unknown,
  lookup: Record<string, number> | undefined,
  where: string | undefined,
): number | undefined {
  const mapped = normalizeEnumValue(raw, lookup);
  const checkable = typeof raw === 'string' ? raw.trim() !== '' : typeof raw === 'number';
  if (!lookup || !checkable) return mapped;
  if (mapped !== undefined && Object.values(lookup).includes(mapped)) return mapped;
  const name = where ? `${where}.${field}` : field;
  throw new ToolExecutionError(
    `${name}: "${String(raw).trim()}" is not a value of this workspace. Use one of: ` +
      `${labelsOf(lookup).join(', ')}.`,
    'Pass the label or its numeric ID; qase_list entity "system_field" lists them.',
  );
}

function buildFieldLookup(entry: SystemFieldResponse): Record<string, number> | undefined {
  if (!entry.options || entry.options.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const opt of entry.options) {
    out[labelKey(opt.slug)] = opt.id;
    if (opt.title) out[labelKey(opt.title)] = opt.id;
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
    // v2: labels are stored normalised (labelKey), so entries cached by earlier versions differ.
    resource: 'system_fields_v2',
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
  where?: string,
): Promise<T> {
  const normalized = { ...data };
  const systemFields = await getSystemFieldMaps();

  for (const field of fields) {
    const raw = normalized[field];
    const lookup = systemFields[field];
    const mapped = resolveEnumValue(field, raw, lookup, where);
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

/**
 * `is_muted` is a JSON boolean, unlike `is_flaky`. Agents also write it as
 * "true"/"false", "yes"/"no" or 1/0, so read those as the boolean; anything
 * else is left as it is, for the schema or normalizeCaseEnums to refuse.
 */
export function coerceMutedBoolean(value: unknown): unknown {
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  const v = String(value).trim().toLowerCase();
  if (v === 'true' || v === 'yes' || v === '1') return true;
  if (v === 'false' || v === 'no' || v === '0') return false;
  return value;
}

export async function normalizeCaseEnums<T extends Record<string, unknown>>(
  caseData: T,
  where?: string,
): Promise<T> {
  // The review tools hand their arguments to the handler
  // without parsing them against the schema, so the coercion the schema
  // declares never runs for them — apply it here too.
  let data: Record<string, unknown> = caseData;
  if (typeof data.is_flaky === 'boolean') {
    data = { ...data, is_flaky: coerceFlakyBoolean(data.is_flaky) };
  }
  if (data.is_muted !== undefined && typeof data.is_muted !== 'boolean') {
    data = { ...data, is_muted: coerceMutedBoolean(data.is_muted) };
    // The schema would refuse what is still not a boolean; do the same here
    // rather than leave it to the API.
    if (typeof data.is_muted !== 'boolean') {
      const name = where ? `${where}.is_muted` : 'is_muted';
      throw new ToolExecutionError(
        `${name}: ${JSON.stringify(data.is_muted)} is not a boolean.`,
        'Pass true or false.',
      );
    }
  }

  return normalizeEnumFields(data as T, caseEnumFields, where);
}

/** @internal — used by tests to pre-populate the tenant-scoped shard. */
export async function __setCaseEnumCacheForTest(snapshot: SystemFieldMap): Promise<void> {
  const cache = await getCache();
  const stored: SystemFieldMap = {};
  for (const [field, lookup] of Object.entries(snapshot)) {
    stored[field] = Object.fromEntries(Object.entries(lookup).map(([k, id]) => [labelKey(k), id]));
  }
  await cache.set(systemFieldsKey(), stored, SYSTEM_FIELDS_TTL_MS);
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
