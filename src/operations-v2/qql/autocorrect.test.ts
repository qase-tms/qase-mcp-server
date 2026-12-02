/**
 * Corrections applied to a QQL query before it is sent. Each covers a mistake
 * agents made on the hosted server (2026-12-01/02) that the API rejects but
 * whose intended meaning is unambiguous. The accepted forms were checked on a
 * live workspace (DEVX, 2026-12-02).
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockSearch = jest.fn();
const mockGetSuite = jest.fn();
const mockGetSuites = jest.fn();
jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    search: { search: mockSearch },
    suites: { getSuite: mockGetSuite, getSuites: mockGetSuites },
  }),
}));

import './index.js';
import { toolRegistry } from '../../utils/registry.js';
import { correctFields, correctSuiteIds, queryShape } from './autocorrect.js';

describe('correctFields', () => {
  it.each([
    ['result', 'run_id = 1050', 'runId = 1050'],
    ['result', 'run.id = 1050', 'runId = 1050'],
    ['result', 'case_id in (1, 2)', 'caseId in (1, 2)'],
    ['result', 'suite_id = 7', 'suite = 7'],
    ['result', 'suiteId = 7', 'suite = 7'],
    ['case', 'case_id = 5', 'id = 5'],
    ['case', 'tag = "smoke"', 'tags = "smoke"'],
    ['run', 'startTime >= now("-7d")', 'started >= now("-7d")'],
    ['run', 'start_time >= now("-7d")', 'started >= now("-7d")'],
    ['run', 'end_time < now("-1d")', 'ended < now("-1d")'],
  ])('on %s rewrites %s to %s', (entity, from, to) => {
    const r = correctFields(`entity = "${entity}" and project = "DEVX" and ${from}`);
    expect(r.query).toBe(`entity = "${entity}" and project = "DEVX" and ${to}`);
    expect(r.corrections).toHaveLength(1);
  });

  it('turns ~ on tags into = and !~ into !=', () => {
    const r = correctFields('entity = "case" and tags ~ "smoke" and tags !~ "slow"');
    expect(r.query).toBe('entity = "case" and tags = "smoke" and tags != "slow"');
    expect(r.corrections).toHaveLength(2);
  });

  it('leaves names inside a string alone', () => {
    const q = 'entity = "case" and title ~ "tag = run_id" and description ~ \'case_id = 1\'';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });

  it('leaves a correct query alone', () => {
    const q = 'entity = "result" and runId = 1 and caseId = 2 and suite = 3 and tags = "a"';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });

  it('does not rename a field the entity does not alias', () => {
    // `created` on a result has no exact equivalent: the hint explains it instead.
    const q = 'entity = "result" and created >= now("-1d")';
    expect(correctFields(q).query).toBe(q);
  });

  it('does nothing without an entity', () => {
    expect(correctFields('run_id = 1').query).toBe('run_id = 1');
  });
});

describe('correctSuiteIds', () => {
  const titles: Record<number, string | undefined> = {
    2872: 'MCP results bench (DEVX-256)',
    10: 'Say "hi"',
    11: `Say "hi" it's`,
  };
  const lookup = async (_code: string, id: number) => titles[id];

  it.each([
    ['suite = 2872', 'suite = "MCP results bench (DEVX-256)"'],
    ['suite_id = 2872', 'suite = "MCP results bench (DEVX-256)"'],
    ['suiteId = 2872', 'suite = "MCP results bench (DEVX-256)"'],
    ['suite.id = 2872', 'suite = "MCP results bench (DEVX-256)"'],
    ['suite != 2872', 'suite != "MCP results bench (DEVX-256)"'],
    ['suiteTree = 2872', 'suiteTree = "MCP results bench (DEVX-256)"'],
    ['suite in (2872, 10)', `suite in ("MCP results bench (DEVX-256)", 'Say "hi"')`],
  ])('on a case resolves %s to %s', async (from, to) => {
    const r = await correctSuiteIds(`entity = "case" and project = "DEVX" and ${from}`, lookup);
    expect(r.query).toBe(`entity = "case" and project = "DEVX" and ${to}`);
    expect(r.corrections).toHaveLength(1);
  });

  it('leaves the clause when a suite is not uniquely named', async () => {
    const q = 'entity = "case" and project = "DEVX" and suite = 99';
    expect((await correctSuiteIds(q, lookup)).query).toBe(q);
  });

  it('leaves the whole list when one suite in it is not uniquely named', async () => {
    const q = 'entity = "case" and project = "DEVX" and suite in (2872, 99)';
    expect((await correctSuiteIds(q, lookup)).query).toBe(q);
  });

  it('leaves a title with both kinds of quote', async () => {
    const q = 'entity = "case" and project = "DEVX" and suite = 11';
    expect((await correctSuiteIds(q, lookup)).query).toBe(q);
  });

  it('needs exactly one project', async () => {
    const q = 'entity = "case" and project in ("A", "B") and suite = 2872';
    expect((await correctSuiteIds(q, lookup)).query).toBe(q);
  });

  it('leaves a result alone: its suite already is the id', async () => {
    const q = 'entity = "result" and project = "DEVX" and suite = 2872';
    expect((await correctSuiteIds(q, lookup)).query).toBe(q);
  });
});

describe('queryShape', () => {
  it('keeps the structure and drops every value', () => {
    expect(
      queryShape('entity = "case" and project = \'ACME\' and suite = 70 and cf["Team"] = "Core"'),
    ).toBe('entity = "…" and project = "…" and suite = N and cf["…"] = "…"');
  });
});

describe('qql_search with corrections', () => {
  beforeEach(() => {
    mockSearch.mockReset().mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
    mockGetSuite.mockReset();
    mockGetSuites.mockReset();
  });

  const search = (query: string) =>
    toolRegistry.getHandler('qql_search')!({ query }) as Promise<{
      structuredContent: { corrected_query?: string; corrections?: string[] };
    }>;

  it('sends the corrected query and says what it changed', async () => {
    const r = await search('entity = "result" and project = "DEVX" and run_id = 1050');

    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "result" and project = "DEVX" and runId = 1050',
    );
    expect(r.structuredContent.corrected_query).toBe(
      'entity = "result" and project = "DEVX" and runId = 1050',
    );
    expect(r.structuredContent.corrections?.[0]).toMatch(/run_id.*runId/);
  });

  it('resolves a suite id on a case through the suite API', async () => {
    mockGetSuite.mockResolvedValue({ data: { result: { id: 2872, title: 'Bench' } } });
    mockGetSuites.mockResolvedValue({
      data: { result: { filtered: 2, entities: [{ title: 'Bench' }, { title: 'Bench 2' }] } },
    });

    await search('entity = "case" and project = "DEVX" and suite = 2872');

    expect(mockGetSuites).toHaveBeenCalledWith('DEVX', 'Bench', 100, 0);
    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = "Bench"',
    );
  });

  it('keeps the id when another suite has the same title', async () => {
    mockGetSuite.mockResolvedValue({ data: { result: { id: 2872, title: 'features' } } });
    mockGetSuites.mockResolvedValue({
      data: { result: { filtered: 2, entities: [{ title: 'features' }, { title: 'features' }] } },
    });

    await search('entity = "case" and project = "DEVX" and suite = 2872');

    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = 2872',
    );
  });

  it('keeps the id when the suite lookup fails', async () => {
    mockGetSuite.mockRejectedValue(new Error('404'));

    await search('entity = "case" and project = "DEVX" and suite = 2872');

    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = 2872',
    );
  });

  it('logs the shape of a rejected query, without its values', async () => {
    mockSearch.mockImplementation(() => {
      const error: any = new Error('Request failed with status code 400');
      error.isAxiosError = true;
      error.response = {
        status: 400,
        data: { errorMessage: 'Qase Query error: Query is invalid' },
      };
      return Promise.reject(error);
    });
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});

    await search('entity = "case" and project = "ACME" and title ~ "secret"').catch(() => {});

    const lines = log.mock.calls.map((c) => c.join(' '));
    log.mockRestore();
    expect(lines).toContain(
      '[QQL] rejected query shape: entity = "…" and project = "…" and title ~ "…"',
    );
    expect(lines.join('\n')).not.toMatch(/ACME|secret/);
  });

  it('adds nothing when the query needed no correction', async () => {
    const r = await search('entity = "case" and project = "DEVX"');

    expect(r.structuredContent.corrected_query).toBeUndefined();
    expect(r.structuredContent.corrections).toBeUndefined();
  });
});
