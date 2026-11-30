/**
 * Per-call telemetry: one record per tools/call, filled in by whoever learns
 * something about the call, flushed once at its end as a metric set and one
 * JSON log line.
 *
 * Every label here is bounded. A value that comes from the wire — a client
 * name, an API path, an entity — is either mapped onto a fixed vocabulary or
 * collapsed into `other`, because each distinct value is a series in an
 * in-process map that nothing evicts. Nothing identifies a user or workspace:
 * no decision this feeds depends on who called.
 */

import { AsyncLocalStorage } from 'async_hooks';
import { getMetrics } from '../cache/index.js';

export type CallOutcome =
  | 'ok'
  | 'tool_error'
  | 'exception'
  | 'unknown_tool'
  /** First leg of a confirmation prompt; the retry is counted on its own. */
  | 'input_required'
  | 'confirm_token_issued'
  | `refused_${string}`;

export interface CallRecord {
  tool: string;
  outcome?: CallOutcome;
  /** A bounded per-tool detail: the entity read, the tool asked about. */
  detail?: string;
  api?: { method: string; route: string };
}

export const callRecordStorage = new AsyncLocalStorage<CallRecord>();

/** The tool the current call is running, for tagging outbound API requests. */
export function currentTool(): string | undefined {
  return callRecordStorage.getStore()?.tool;
}

export function noteOutcome(outcome: CallOutcome): void {
  const record = callRecordStorage.getStore();
  if (record) record.outcome = outcome;
}

const DETAIL_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

/** Record a detail; callers pass only values they have already checked against a fixed set. */
export function noteDetail(detail: string): void {
  const record = callRecordStorage.getStore();
  if (record && DETAIL_PATTERN.test(detail)) record.detail = detail;
}

export function noteApiCall(method: string, path: string): void {
  const record = callRecordStorage.getStore();
  if (record) record.api = { method, route: routeTemplate(path) };
}

/** Resources whose second segment is a project code. */
const PROJECT_SCOPED = new Set([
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
  'review',
  'search',
  'attachment',
  'project',
]);

/** Resources the API serves outside a project. */
const GLOBAL = new Set(['author', 'user', 'custom_field', 'shared_parameter', 'system_field']);

/** Literal path words kept as they are; anything else is a value. */
const LITERALS = new Set([
  'access',
  'attach',
  'bulk',
  'complete',
  'detach',
  'external-issue',
  'group',
  'public',
  'resolve',
  'result',
  'results',
  'status',
]);

/**
 * `GET /v1/run/DEMO/12/public` → `/v1/run/{code}/{id}/public`.
 *
 * The output vocabulary is closed: a resource outside the API's known set, a
 * path that is not versioned, or a segment that is neither a known word nor a
 * recognisable value collapses into a placeholder, so whatever a model puts in
 * `path` cannot mint a new series.
 */
export function routeTemplate(path: string): string {
  const [pathOnly] = path.split('?');
  const segments = pathOnly.split('/').filter(Boolean);
  const [version, resource, ...rest] = segments;
  if (!version || !/^v\d+$/.test(version)) return 'other';
  if (!resource) return `/${version}`;

  // API v2 puts the project code first: /v2/{code}/run/{id}/result.
  if (!PROJECT_SCOPED.has(resource) && !GLOBAL.has(resource)) {
    if (rest.length === 0 || !PROJECT_SCOPED.has(rest[0])) return `/${version}/other`;
    return `/${[version, '{code}', rest[0], ...rest.slice(1).map(valueOrLiteral)].join('/')}`;
  }

  const out = [version, resource];
  rest.forEach((segment, i) => {
    const value = valueOrLiteral(segment);
    out.push(value === '{x}' && i === 0 && PROJECT_SCOPED.has(resource) ? '{code}' : value);
  });
  return `/${out.join('/')}`;
}

function valueOrLiteral(segment: string): string {
  if (LITERALS.has(segment)) return segment;
  if (/^\d+$/.test(segment)) return '{id}';
  if (/^[0-9a-f]{40}$/i.test(segment)) return '{hash}';
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment)) return '{uuid}';
  return '{x}';
}

/**
 * Close out a call: one counter per call with its outcome, running sums for
 * duration and response size (their averages come from dividing by the
 * count), and one log line carrying the same fields.
 */
export function flushCall(
  record: CallRecord,
  client: string,
  durationMs: number,
  responseBytes: number,
): void {
  const outcome = record.outcome ?? 'ok';
  const metrics = getMetrics();
  metrics.incCounter('qase_mcp_tool_calls_total', { tool: record.tool, client, outcome });
  metrics.incCounter(
    'qase_mcp_tool_duration_seconds_sum',
    { tool: record.tool },
    durationMs / 1000,
  );
  metrics.incCounter('qase_mcp_tool_duration_seconds_count', { tool: record.tool });
  metrics.incCounter('qase_mcp_tool_response_bytes_sum', { tool: record.tool }, responseBytes);
  if (record.detail) {
    metrics.incCounter('qase_mcp_tool_detail_total', { tool: record.tool, detail: record.detail });
  }
  if (record.api) {
    metrics.incCounter('qase_mcp_api_escape_total', {
      method: record.api.method,
      route: record.api.route,
    });
  }

  console.error(
    JSON.stringify({
      evt: 'tool_call',
      tool: record.tool,
      client,
      outcome,
      ms: Math.round(durationMs),
      bytes: responseBytes,
      ...(record.detail && { detail: record.detail }),
      ...(record.api && { api: record.api }),
    }),
  );
}
