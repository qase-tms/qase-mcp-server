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
  /** A tool removed in 4.0.0, answered with its replacement (utils/deprecation.ts). */
  | 'removed'
  | `refused_${string}`;

/** Why a call failed, from a fixed list: a label of the errors metric. */
export type ErrorKind =
  | 'invalid_args'
  | 'not_found'
  | 'unauthorized'
  | 'plan_forbidden'
  | 'forbidden'
  | 'rate_limited'
  | 'api_4xx'
  | 'api_5xx'
  | 'network'
  | 'confirmation_refused'
  | 'qql_unknown_field'
  | 'qql_invalid_value'
  | 'qql_unsupported_entity'
  | 'qql_too_complex'
  | 'qql_invalid'
  | 'tool_removed'
  | 'other';

export interface CallRecord {
  tool: string;
  outcome?: CallOutcome;
  errorKind?: ErrorKind;
  /** A bounded per-tool detail: the entity read, the tool asked about. */
  detail?: string;
  api?: { method: string; route: string };
  /** Usage trace (usage-trace.ts): a per-day caller pseudonym, for the log line only. */
  trace?: string;
  /** Argument names, without values. */
  args?: string[];
  /** Whether the client sent W3C trace context in `_meta`. */
  traceparent?: boolean;
  /** A qql_search query with its values replaced, and how many records it found. */
  qql?: { shape: string; total?: number };
}

const MAX_SHAPE = 300;

export function noteQqlQuery(shape: string, total?: number): void {
  const record = callRecordStorage.getStore();
  if (record) {
    record.qql = { shape: shape.slice(0, MAX_SHAPE), ...(total === undefined ? {} : { total }) };
  }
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

export function noteErrorKind(kind: ErrorKind): void {
  const record = callRecordStorage.getStore();
  if (record) record.errorKind = kind;
}

/** Message patterns, checked in order; QQL first, since its errors also read "Invalid request". */
const ERROR_KINDS: Array<[RegExp, ErrorKind]> = [
  [/Qase Query error: unavailable attribute/, 'qql_unknown_field'],
  [/Qase Query error: invalid value/, 'qql_invalid_value'],
  [/Qase Query error: Unsupported entity/, 'qql_unsupported_entity'],
  [/Qase Query error: .*too complex/, 'qql_too_complex'],
  [/Qase Query error/, 'qql_invalid'],
  [/^Invalid arguments|is not a value of this workspace|^results\.\d+:|pass title/, 'invalid_args'],
  [/^(?:Project code|id|entity) is required/, 'invalid_args'],
  [/^Authentication failed/, 'unauthorized'],
  [/Plan restriction|subscription is required/i, 'plan_forbidden'],
  [/^Access forbidden/, 'forbidden'],
  [/^Resource not found/, 'not_found'],
  [/^Rate limit exceeded/, 'rate_limited'],
  [/^Qase API server error/, 'api_5xx'],
  [/^(?:Invalid request|Validation error|Insufficient storage)/, 'api_4xx'],
  [/timeout|ETIMEDOUT|ECONNABORTED|ECONNRESET|ENOTFOUND/i, 'network'],
  [/^Refused .*confirmation/, 'confirmation_refused'],
];

/** The kind of a failure, read from the message the agent was given. */
export function classifyError(message: string): ErrorKind {
  return ERROR_KINDS.find(([pattern]) => pattern.test(message))?.[1] ?? 'other';
}

/** A failure waits this long for the next call of the same tool by the same caller. */
const FOLLOWUP_WINDOW_MS = 10 * 60 * 1000;
/** Bound on failures waiting for a follow-up, so a burst cannot grow the map without limit. */
const MAX_PENDING_FOLLOWUPS = 10_000;

const pendingFollowups = new Map<string, { kind: ErrorKind; at: number }>();
/** The last failure per caller, whatever tool comes next: shows where agents go after it. */
const lastFailures = new Map<string, { tool: string; kind: ErrorKind; at: number }>();

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= MAX_PENDING_FOLLOWUPS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Whether the hint on a failure helped: the next call of the same tool by the
 * same caller either succeeds (recovered) or fails again. Kept in this pod's
 * memory — there is no shared store — so a follow-up served by another pod is
 * missed and the counts are a sample. `callerKey` is a hash, never a label.
 */
export function trackFollowup(
  callerKey: string | undefined,
  record: Pick<CallRecord, 'tool' | 'errorKind'>,
): void {
  if (!callerKey) return;
  const now = Date.now();
  const last = lastFailures.get(callerKey);
  if (last && now - last.at <= FOLLOWUP_WINDOW_MS) {
    getMetrics().incCounter('qase_mcp_error_next_tool_total', {
      from_tool: last.tool,
      kind: last.kind,
      next_tool: record.tool,
      result: record.errorKind ? 'failed' : 'ok',
    });
  }
  lastFailures.delete(callerKey);
  if (record.errorKind) {
    remember(lastFailures, callerKey, { tool: record.tool, kind: record.errorKind, at: now });
  }

  const key = `${callerKey}:${record.tool}`;
  const previous = pendingFollowups.get(key);
  if (previous && now - previous.at <= FOLLOWUP_WINDOW_MS) {
    getMetrics().incCounter('qase_mcp_error_followups_total', {
      tool: record.tool,
      kind: previous.kind,
      result: record.errorKind ? 'failed_again' : 'recovered',
    });
  }
  pendingFollowups.delete(key);
  if (record.errorKind) remember(pendingFollowups, key, { kind: record.errorKind, at: now });
}

/** @internal — used by tests. */
export function resetFollowupsForTest(): void {
  pendingFollowups.clear();
  lastFailures.clear();
}

/** Upper bounds of the tool duration buckets, in seconds. */
const DURATION_BUCKETS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

/** A Prometheus-style histogram: `_sum`, `_count` and cumulative `_bucket` counters. */
export function observeDuration(
  name: string,
  labels: Record<string, string>,
  seconds: number,
): void {
  const metrics = getMetrics();
  metrics.incCounter(`${name}_sum`, labels, seconds);
  metrics.incCounter(`${name}_count`, labels);
  for (const le of DURATION_BUCKETS) {
    if (seconds <= le) metrics.incCounter(`${name}_bucket`, { ...labels, le: String(le) });
  }
  metrics.incCounter(`${name}_bucket`, { ...labels, le: '+Inf' });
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
  // Cumulative buckets, as Prometheus histograms are, so histogram_quantile gives p95 per tool.
  observeDuration('qase_mcp_tool_duration_seconds', { tool: record.tool }, durationMs / 1000);
  if (record.errorKind) {
    metrics.incCounter('qase_mcp_tool_errors_total', { tool: record.tool, kind: record.errorKind });
  }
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
      ...(record.trace && { trace: record.trace }),
      ...(record.args?.length && { args: record.args }),
      ...(record.traceparent && { traceparent: true }),
      ...(record.qql && { qql: record.qql }),
    }),
  );
}
