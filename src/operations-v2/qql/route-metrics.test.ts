/**
 * Every qql_search is counted by where it was answered (QQL itself or a list
 * the server read instead), the entity, the query shape and how it ended, so
 * the dashboard shows which QQL queries fail or are routed around, and why.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockSearch = jest.fn();
const mockGetSuites = jest.fn();
const mockGetCases = jest.fn();
jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    search: { search: mockSearch },
    suites: { getSuites: mockGetSuites },
    cases: { getCases: mockGetCases },
  }),
}));

import './index.js';
import { toolRegistry } from '../../utils/registry.js';
import { getMetrics, resetMetricsForTest } from '../../cache/index.js';

const search = (query: string) =>
  (toolRegistry.getHandler('qql_search')!({ query }) as Promise<unknown>).catch(() => undefined);

const count = (labels: Record<string, string>) =>
  getMetrics().getCounter('qase_mcp_qql_queries_total', labels);

describe('qase_mcp_qql_queries_total', () => {
  beforeEach(() => {
    resetMetricsForTest();
    mockSearch
      .mockReset()
      .mockResolvedValue({ data: { result: { total: 1, entities: [{ id: 1 }] } } });
    mockGetSuites.mockReset();
    mockGetCases.mockReset();
  });

  it('counts a query QQL answered, with its duration', async () => {
    await search('entity = "result" and project = "P" and runId = 3');
    const labels = { route: 'qql', entity: 'result', shape: 'filter' };
    expect(count({ ...labels, result: 'ok' })).toBe(1);
    expect(getMetrics().getCounter('qase_mcp_qql_duration_seconds_count', labels)).toBe(1);
  });

  it('counts a rejected query by error kind and shape', async () => {
    mockSearch.mockRejectedValue(
      new Error('Invalid request: Qase Query error: Your query is too complex to execute.'),
    );
    await search('SELECT (status, COUNT(id)) entity = "result" and project = "P" GROUP BY status');
    expect(
      count({ route: 'qql', entity: 'result', shape: 'aggregate', result: 'qql_too_complex' }),
    ).toBe(1);
  });

  it('counts a suite query answered from the suites list', async () => {
    mockGetSuites.mockResolvedValue({
      data: { result: { filtered: 1, entities: [{ id: 1, title: 'Login' }] } },
    });
    await search('entity = "suite" and project = "P"');
    expect(count({ route: 'suites_list', entity: 'suite', shape: 'filter', result: 'ok' })).toBe(1);
    expect(mockSearch).not.toHaveBeenCalled();
  });

  it('counts a failed list read, then the QQL attempt it fell back to', async () => {
    mockGetCases.mockRejectedValue(new Error('boom'));
    await search('entity = "case" and project = "P" and suiteId in (1, 2)');
    expect(
      count({ route: 'cases_list', entity: 'case', shape: 'filter', result: 'fallback_failed' }),
    ).toBe(1);
    expect(mockSearch).toHaveBeenCalled();
  });

  it('collapses an entity outside the fixed list', async () => {
    await search('entity = "spaceship" and project = "P"');
    expect(count({ route: 'qql', entity: 'other', shape: 'filter', result: 'ok' })).toBe(1);
  });
});

describe('qase_mcp_qql_queries_total — empty answers', () => {
  beforeEach(() => {
    resetMetricsForTest();
    mockSearch.mockReset().mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
  });

  it('counts a query that found nothing as empty, apart from ok', async () => {
    await search('entity = "case" and project = "P" and status = "Actual"');
    expect(count({ route: 'qql', entity: 'case', shape: 'filter', result: 'empty' })).toBe(1);
    expect(count({ route: 'qql', entity: 'case', shape: 'filter', result: 'ok' })).toBe(0);
  });

  it('puts the query shape and total on the call record, without values', async () => {
    const { callRecordStorage } = await import('../../utils/tool-telemetry.js');
    const record: { tool: string; qql?: { shape: string; total?: number } } = {
      tool: 'qql_search',
    };
    await callRecordStorage.run(record, () =>
      search('entity = "case" and project = "SECRET" and id = 42'),
    );
    expect(record.qql).toEqual({ shape: 'entity = "…" and project = "…" and id = N', total: 0 });
  });
});

// `~` matches its value as one case-insensitive substring (checked on DEVX,
// 2026-12-07): "login valid" finds nothing in "User can login with valid credentials".
describe('qql_search — empty result with a multi-word ~', () => {
  beforeEach(() => {
    mockSearch.mockReset().mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
  });
  type Out = { structuredContent: { hint?: string }; content: Array<{ text: string }> };
  const run = (query: string) => toolRegistry.getHandler('qql_search')!({ query }) as Promise<Out>;

  it('says ~ matches the phrase as written and shows the split', async () => {
    const r = await run('entity = "case" and project = "P" and title ~ "login valid"');
    expect(r.structuredContent.hint).toContain('title ~ "login" and title ~ "valid"');
    expect(r.content[0].text).toContain('title ~ "login" and title ~ "valid"');
  });

  it('says nothing when something was found', async () => {
    mockSearch.mockResolvedValue({ data: { result: { total: 1, entities: [{ id: 1 }] } } });
    expect(
      (await run('entity = "case" and title ~ "login valid"')).structuredContent.hint,
    ).toBeUndefined();
  });
});

// One-word `~` came back empty in 38% of searches (2026-12-07..10), and a third of those
// episodes ended there: agents retried other words in the same field instead of other fields.
describe('qql_search — empty result with a one-word ~', () => {
  beforeEach(() => {
    mockSearch.mockReset().mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
  });
  type Out = { structuredContent: { hint?: string } };
  const hint = async (query: string) =>
    ((await toolRegistry.getHandler('qql_search')!({ query })) as Out).structuredContent.hint;

  it('suggests the other text fields of a case, a shorter stem and fewer conditions', async () => {
    const h = await hint('entity = "case" and project = "P" and title ~ "logging"');
    expect(h).toContain('description ~ "logging"');
    expect(h).toContain('preconditions ~ "logging"');
    expect(h).not.toContain('title ~ "logging" or');
    expect(h).toMatch(/shorter/);
    expect(h).toMatch(/project/);
  });

  it('does not offer a field the query already searches', async () => {
    const h = await hint('entity = "case" and (title ~ "login" or description ~ "login")');
    expect(h).toMatch(/^Nothing has "login" in title or description\./);
    expect(h).not.toContain('description ~ "login"');
    expect(h).toContain('preconditions ~ "login"');
  });

  it('says the word is absent only when nothing else could have emptied the result', async () => {
    expect(await hint('entity = "case" and project = "P" and title ~ "login"')).toMatch(
      /^Nothing has "login" in title\./,
    );
    const h = await hint('entity = "case" and status = "Draft" and title ~ "login"');
    expect(h).toMatch(/^No match for title ~ "login" with these conditions\./);
    expect(h).not.toContain('Nothing has');
  });

  it('still offers a field another term searched for a different word', async () => {
    const h = await hint('entity = "case" and title ~ "login" and description ~ "oauth"');
    expect(h).toMatch(/^No match for title ~ "login" with these conditions\./);
    expect(h).toContain('description ~ "login"');
  });

  it("offers each entity's own text fields", async () => {
    const h = await hint('entity = "defect" and title ~ "crash"');
    expect(h).toContain('actual_result ~ "crash"');
    expect(h).not.toContain('description');
  });
});

describe('qql_search limit', () => {
  beforeEach(() => {
    resetMetricsForTest();
    mockSearch.mockReset().mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
  });

  it('asks for at most 100 and says so', async () => {
    const r: any = await toolRegistry.getHandler('qql_search')!({
      query: 'entity = "case" and project = "P"',
      limit: 500,
    });
    expect(mockSearch).toHaveBeenCalledWith('entity = "case" and project = "P"', 100, 0);
    expect(JSON.stringify(r)).toMatch(/limit 500 → 100/);
    expect(
      getMetrics().getCounter('qase_mcp_qql_corrections_total', { kind: 'limit_capped' }),
    ).toBe(1);
  });

  it.each([0, -5])('asks for at least 1 when limit is %s, which the API refuses', async (given) => {
    const r: any = await toolRegistry.getHandler('qql_search')!({
      query: 'entity = "case" and project = "P"',
      limit: given,
    });
    expect(mockSearch).toHaveBeenCalledWith('entity = "case" and project = "P"', 1, 0);
    expect(JSON.stringify(r)).toMatch(new RegExp(`limit ${given} → 1`));
  });
});
