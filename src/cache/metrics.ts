import { formatLabels } from './prom-format.js';

type Labels = Record<string, string>;

/**
 * Order two label names by UTF-16 code unit, the same order a bare `sort()`
 * produces. Deliberately not `localeCompare`: a series key must hash the same
 * on every host, and locale-aware collation would make it depend on the
 * runtime's locale.
 */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

interface MetricDef {
  help: string;
  type: 'counter' | 'gauge';
}

/**
 * Minimal, dependency-free metrics registry.
 *
 * Supports Prometheus text-format rendering. Designed for a small fixed set
 * of metrics (cache hits/misses/errors, CB state, entry gauges); not a
 * general-purpose replacement for prom-client.
 */
export class Metrics {
  private readonly defs = new Map<string, MetricDef>();
  private readonly counters = new Map<string, Map<string, number>>();
  private readonly gauges = new Map<string, Map<string, number>>();

  registerCounter(name: string, help: string): void {
    this.defs.set(name, { help, type: 'counter' });
    if (!this.counters.has(name)) this.counters.set(name, new Map());
  }

  registerGauge(name: string, help: string): void {
    this.defs.set(name, { help, type: 'gauge' });
    if (!this.gauges.has(name)) this.gauges.set(name, new Map());
  }

  incCounter(name: string, labels: Labels, by = 1): void {
    const series = this.series(this.counters, name);
    const key = this.seriesKey(labels);
    series.set(key, (series.get(key) ?? 0) + by);
  }

  getCounter(name: string, labels: Labels): number {
    return this.counters.get(name)?.get(this.seriesKey(labels)) ?? 0;
  }

  setGauge(name: string, labels: Labels, value: number): void {
    this.series(this.gauges, name).set(this.seriesKey(labels), value);
  }

  getGauge(name: string, labels: Labels): number {
    return this.gauges.get(name)?.get(this.seriesKey(labels)) ?? 0;
  }

  /**
   * Render all registered metrics as Prometheus exposition text.
   * Series from unregistered metric names are rendered too (with no HELP/TYPE
   * lines) — this keeps `incCounter` safe to call even before `registerCounter`.
   */
  renderPrometheus(): string {
    const lines: string[] = [];

    const emit = (name: string, series: Map<string, number>, type: 'counter' | 'gauge'): void => {
      const def = this.defs.get(name);
      if (def) {
        lines.push(`# HELP ${name} ${def.help}`);
        lines.push(`# TYPE ${name} ${type}`);
      }
      for (const [labelKey, val] of series.entries()) {
        const labels = labelKey ? JSON.parse(labelKey) : {};
        lines.push(`${name}${formatLabels(labels)} ${val}`);
      }
    };

    for (const [name, series] of this.counters.entries()) emit(name, series, 'counter');
    for (const [name, series] of this.gauges.entries()) emit(name, series, 'gauge');

    return lines.join('\n') + '\n';
  }

  /** Get the series map for a metric, creating it on first use. */
  private series(metrics: Map<string, Map<string, number>>, name: string): Map<string, number> {
    let series = metrics.get(name);
    if (!series) {
      series = new Map();
      metrics.set(name, series);
    }
    return series;
  }

  private seriesKey(labels: Labels): string {
    const keys = Object.keys(labels);
    if (keys.length === 0) return '';
    keys.sort(compareCodeUnits);
    const sorted: Labels = {};
    for (const k of keys) sorted[k] = labels[k];
    return JSON.stringify(sorted);
  }
}

/**
 * Process-wide singleton accessor. Reset only from tests.
 */
let instance: Metrics | null = null;

export function getMetrics(): Metrics {
  if (!instance) {
    instance = new Metrics();
    registerDefaults(instance);
  }
  return instance;
}

/** @internal — used by tests to reset the registry. */
export function resetMetricsForTest(): void {
  instance = null;
}

function registerDefaults(m: Metrics): void {
  m.registerCounter('qase_mcp_cache_hits_total', 'Cache hits by tier (l1 or l2)');
  m.registerCounter('qase_mcp_cache_misses_total', 'Cache misses by tier');
  m.registerCounter('qase_mcp_cache_errors_total', 'Cache errors by tier');
  m.registerGauge('qase_mcp_cache_entries', 'Current cache entries by tier');
  m.registerGauge(
    'qase_mcp_circuit_breaker_state',
    'Circuit breaker state (0=closed, 1=half_open, 2=open) by name',
  );
  m.registerCounter(
    'qase_mcp_requests_total',
    'Requests served, by protocol revision and client name — the traffic that decides when the 2025 era can be dropped',
  );
  m.registerCounter('qase_mcp_tool_calls_total', 'Tool calls by tool, client and outcome');
  m.registerCounter('qase_mcp_tool_duration_seconds_sum', 'Total tool call time, by tool');
  m.registerCounter('qase_mcp_tool_duration_seconds_count', 'Timed tool calls, by tool');
  m.registerCounter(
    'qase_mcp_tool_duration_seconds_bucket',
    'Tool calls at or under each duration bound (le, seconds), by tool — for percentiles',
  );
  m.registerCounter('qase_mcp_tool_errors_total', 'Failed tool calls, by tool and error kind');
  m.registerCounter(
    'qase_mcp_error_followups_total',
    'What the next call of the same tool did after a failure (recovered or failed_again), by tool ' +
      'and error kind. Tracked per pod, so it samples follow-ups rather than counting all of them',
  );
  m.registerCounter('qase_mcp_qql_corrections_total', 'QQL corrections applied, by kind');
  m.registerCounter(
    'qase_mcp_upstream_requests_total',
    'Requests to the Qase API, by method, route template and status class',
  );
  m.registerCounter(
    'qase_mcp_upstream_duration_seconds_sum',
    'Total Qase API request time, by route',
  );
  m.registerCounter(
    'qase_mcp_upstream_duration_seconds_count',
    'Timed Qase API requests, by route',
  );
  m.registerCounter(
    'qase_mcp_tool_response_bytes_sum',
    'Total bytes of tool result content, by tool — the context each tool costs',
  );
  m.registerCounter(
    'qase_mcp_tool_detail_total',
    'Calls by a bounded per-tool detail: the entity qase_get read, the tool qase_tool_help explained',
  );
  m.registerCounter('qase_mcp_api_escape_total', 'qase_api calls by method and route template');
}
