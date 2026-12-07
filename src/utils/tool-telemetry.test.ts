import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { getMetrics, resetMetricsForTest } from '../cache/index.js';
import {
  callRecordStorage,
  flushCall,
  noteApiCall,
  noteDetail,
  noteOutcome,
  noteErrorKind,
  classifyError,
  trackFollowup,
  resetFollowupsForTest,
  routeTemplate,
} from './tool-telemetry.js';

describe('routeTemplate', () => {
  it.each([
    ['/v1/run/DEMO', '/v1/run/{code}'],
    ['/v1/run/DEMO/12/public', '/v1/run/{code}/{id}/public'],
    ['/v1/case/DEMO/7?include=external_issues', '/v1/case/{code}/{id}'],
    ['/v1/result/DEMO/5/860d687e199926be4ba69570ec1e4ab68c5504a4', '/v1/result/{code}/{id}/{hash}'],
    ['/v1/project/DEMO/access', '/v1/project/{code}/access'],
    ['/v1/project', '/v1/project'],
    ['/v1/system_field', '/v1/system_field'],
    ['/v1/user/42', '/v1/user/{id}'],
    ['/v1/shared_parameter/0198ad2c-d802-70ff-82ac-b1ff13ddd576', '/v1/shared_parameter/{uuid}'],
    ['/v1/attachment/DEMO', '/v1/attachment/{code}'],
    ['/v1/attachment/9f272384476139c36f8f66227c792caca0712d3e', '/v1/attachment/{hash}'],
    ['/v2/DEMO/run/3/results', '/v2/{code}/run/{id}/results'],
  ])('%s → %s', (path, template) => {
    expect(routeTemplate(path)).toBe(template);
  });

  // `path` is written by the model, so nothing in it may mint a new label.
  it.each([
    ['/v1/anything-a-model-invents/x', '/v1/other'],
    ['/v1/case/DEMO/<script>', '/v1/case/{code}/{x}'],
    ['not-a-path', 'other'],
    ['/v2/DEMO/whatever', '/v2/other'],
  ])('collapses %s to a placeholder', (path, template) => {
    expect(routeTemplate(path)).toBe(template);
  });
});

describe('flushCall', () => {
  beforeEach(() => {
    resetMetricsForTest();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  const flushWith = (fill: () => void) => {
    const record = { tool: 'qase_api' };
    callRecordStorage.run(record, fill);
    flushCall(record, 'claude-code', 250, 1200);
  };

  it('counts the call by tool, client and outcome', () => {
    flushWith(() => noteOutcome('tool_error'));
    expect(
      getMetrics().getCounter('qase_mcp_tool_calls_total', {
        tool: 'qase_api',
        client: 'claude-code',
        outcome: 'tool_error',
      }),
    ).toBe(1);
  });

  it('defaults the outcome to ok', () => {
    flushWith(() => {});
    expect(
      getMetrics().getCounter('qase_mcp_tool_calls_total', {
        tool: 'qase_api',
        client: 'claude-code',
        outcome: 'ok',
      }),
    ).toBe(1);
  });

  it('adds duration and response size as running sums', () => {
    flushWith(() => {});
    flushWith(() => {});
    const m = getMetrics();
    expect(m.getCounter('qase_mcp_tool_duration_seconds_sum', { tool: 'qase_api' })).toBeCloseTo(
      0.5,
    );
    expect(m.getCounter('qase_mcp_tool_duration_seconds_count', { tool: 'qase_api' })).toBe(2);
    expect(m.getCounter('qase_mcp_tool_response_bytes_sum', { tool: 'qase_api' })).toBe(2400);
  });

  it('counts the qase_api route by method and template', () => {
    flushWith(() => noteApiCall('GET', '/v1/run/DEMO?limit=5'));
    expect(
      getMetrics().getCounter('qase_mcp_api_escape_total', {
        method: 'GET',
        route: '/v1/run/{code}',
      }),
    ).toBe(1);
  });

  it('counts a detail, and ignores one that is not a plain identifier', () => {
    flushWith(() => noteDetail('run'));
    flushWith(() => noteDetail('Run; DROP'));
    const m = getMetrics();
    expect(m.getCounter('qase_mcp_tool_detail_total', { tool: 'qase_api', detail: 'run' })).toBe(1);
    expect(m.renderPrometheus()).not.toContain('DROP');
  });

  it('writes one JSON log line with the same fields', () => {
    const log = console.error as unknown as jest.Mock;
    flushWith(() => noteApiCall('DELETE', '/v1/case/DEMO/1'));
    const line = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(line).toEqual({
      evt: 'tool_call',
      tool: 'qase_api',
      client: 'claude-code',
      outcome: 'ok',
      ms: 250,
      bytes: 1200,
      api: { method: 'DELETE', route: '/v1/case/{code}/{id}' },
    });
  });
});

describe('flushCall — error kinds and duration buckets', () => {
  beforeEach(() => {
    resetMetricsForTest();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('counts a failed call by tool and error kind', () => {
    const record = { tool: 'qql_search' };
    callRecordStorage.run(record, () => {
      noteOutcome('tool_error');
      noteErrorKind('qql_unknown_field');
    });
    flushCall(record, 'claude-code', 250, 10);
    expect(
      getMetrics().getCounter('qase_mcp_tool_errors_total', {
        tool: 'qql_search',
        kind: 'qql_unknown_field',
      }),
    ).toBe(1);
  });

  it('puts the duration into cumulative buckets', () => {
    flushCall({ tool: 'qase_get' }, 'claude-code', 700, 10);
    const bucket = (le: string) =>
      getMetrics().getCounter('qase_mcp_tool_duration_seconds_bucket', { tool: 'qase_get', le });
    expect(bucket('0.5')).toBe(0);
    expect(bucket('1')).toBe(1);
    expect(bucket('30')).toBe(1);
    expect(bucket('+Inf')).toBe(1);
  });
});

describe('classifyError', () => {
  it.each([
    [
      'Invalid request: Qase Query error: unavailable attribute: run_id on offset 4',
      'qql_unknown_field',
    ],
    ['Invalid request: Qase Query error: invalid value: 70 on offset 28', 'qql_invalid_value'],
    ['Invalid request: Qase Query error: Unsupported entity type: suite', 'qql_unsupported_entity'],
    ['Invalid request: Qase Query error: Your query is too complex to execute.', 'qql_too_complex'],
    ['Invalid request: Qase Query error: Query is invalid', 'qql_invalid'],
    ['Invalid arguments — results.0.title: Invalid input', 'invalid_args'],
    [
      'cases.1.priority: "urgent" is not a value of this workspace. Use one of: high',
      'invalid_args',
    ],
    ['Authentication failed: Unauthenticated. The access token is invalid', 'unauthorized'],
    ['Access forbidden: Business plan subscription is required to use API.', 'plan_forbidden'],
    ["Access forbidden: You are not allowed. You don't have permission", 'forbidden'],
    ['Resource not found: Project not found', 'not_found'],
    ['Rate limit exceeded: API rate limit exceeded.. Please try again later.', 'rate_limited'],
    ['Qase API server error: Unable to create test case. Internal error.', 'api_5xx'],
    ['Validation error: The selected field value is invalid.', 'api_4xx'],
    ['Invalid request: Test run is not active', 'api_4xx'],
    ['timeout of 30000ms exceeded', 'network'],
    [
      'Refused "qase_api (DELETE /v1/suite/X/1)": destructive actions need confirmation',
      'confirmation_refused',
    ],
    ['Project code is required for entity type "case"', 'invalid_args'],
    ['id is required: the number of the record, or the hash for a result.', 'invalid_args'],
    ['Something nobody expected', 'other'],
  ])('%s → %s', (message, kind) => {
    expect(classifyError(message)).toBe(kind);
  });
});

describe('trackFollowup', () => {
  beforeEach(() => {
    resetMetricsForTest();
    resetFollowupsForTest();
  });

  const followups = (result: string) =>
    getMetrics().getCounter('qase_mcp_error_followups_total', {
      tool: 'qql_search',
      kind: 'qql_unknown_field',
      result,
    });

  it('counts a success after a failure as recovered', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_unknown_field' });
    trackFollowup('user-a', { tool: 'qql_search' });
    expect(followups('recovered')).toBe(1);
  });

  it('counts a failure after a failure as failed_again, then follows the new one', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_unknown_field' });
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_unknown_field' });
    trackFollowup('user-a', { tool: 'qql_search' });
    expect(followups('failed_again')).toBe(1);
    expect(followups('recovered')).toBe(1);
  });

  it('keeps callers and tools apart', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_unknown_field' });
    trackFollowup('user-b', { tool: 'qql_search' });
    trackFollowup('user-a', { tool: 'qase_get' });
    expect(followups('recovered')).toBe(0);
  });

  it('ignores a call with no caller key', () => {
    trackFollowup(undefined, { tool: 'qql_search', errorKind: 'qql_unknown_field' });
    trackFollowup(undefined, { tool: 'qql_search' });
    expect(followups('recovered')).toBe(0);
  });
});

describe('trackFollowup — next tool after a failure', () => {
  beforeEach(() => {
    resetMetricsForTest();
    resetFollowupsForTest();
  });

  const next = (next_tool: string, result: string) =>
    getMetrics().getCounter('qase_mcp_error_next_tool_total', {
      from_tool: 'qql_search',
      kind: 'qql_too_complex',
      next_tool,
      result,
    });

  it('counts the next call of any tool by the same caller', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_too_complex' });
    trackFollowup('user-a', { tool: 'qase_list' });
    expect(next('qase_list', 'ok')).toBe(1);
  });

  it('counts a retry of the same tool, and a failure of the next one', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_too_complex' });
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_invalid' });
    expect(next('qql_search', 'failed')).toBe(1);
  });

  it('counts only the first call after the failure', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_too_complex' });
    trackFollowup('user-a', { tool: 'qase_list' });
    trackFollowup('user-a', { tool: 'qase_get' });
    expect(next('qase_get', 'ok')).toBe(0);
  });

  it('keeps callers apart', () => {
    trackFollowup('user-a', { tool: 'qql_search', errorKind: 'qql_too_complex' });
    trackFollowup('user-b', { tool: 'qase_list' });
    expect(next('qase_list', 'ok')).toBe(0);
  });
});

describe('flushCall — usage trace fields', () => {
  beforeEach(() => {
    resetMetricsForTest();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('writes the trace id, argument names, trace context flag and QQL shape', () => {
    const log = console.error as unknown as jest.Mock;
    flushCall(
      {
        tool: 'qql_search',
        trace: 'abc123def456',
        args: ['limit', 'query'],
        traceparent: true,
        qql: { shape: 'entity = "…" and id = N', total: 0 },
      },
      'claude-code',
      40,
      10,
    );
    const line = JSON.parse(String(log.mock.calls.at(-1)?.[0]));
    expect(line).toMatchObject({
      trace: 'abc123def456',
      args: ['limit', 'query'],
      traceparent: true,
      qql: { shape: 'entity = "…" and id = N', total: 0 },
    });
  });
});

describe('classifyError — 3.5.8', () => {
  it('counts a missing entity as invalid_args', () => {
    expect(classifyError('entity is required: one of case, suite (got: id, type).')).toBe(
      'invalid_args',
    );
  });
});
