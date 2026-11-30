import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { getMetrics, resetMetricsForTest } from '../cache/index.js';
import {
  callRecordStorage,
  flushCall,
  noteApiCall,
  noteDetail,
  noteOutcome,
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
    expect(m.getCounter('qase_mcp_tool_duration_seconds_sum', { tool: 'qase_api' })).toBeCloseTo(0.5);
    expect(m.getCounter('qase_mcp_tool_duration_seconds_count', { tool: 'qase_api' })).toBe(2);
    expect(m.getCounter('qase_mcp_tool_response_bytes_sum', { tool: 'qase_api' })).toBe(2400);
  });

  it('counts the qase_api route by method and template', () => {
    flushWith(() => noteApiCall('GET', '/v1/run/DEMO?limit=5'));
    expect(
      getMetrics().getCounter('qase_mcp_api_escape_total', { method: 'GET', route: '/v1/run/{code}' }),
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
