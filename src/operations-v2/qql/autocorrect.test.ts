/**
 * Corrections applied to a QQL query before it is sent. Each covers a mistake
 * agents made on the hosted server (2026-12-01/02) that the API rejects but
 * whose intended meaning is unambiguous. The accepted forms were checked on a
 * live workspace (DEVX, 2026-12-02).
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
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
import {
  correctFields,
  correctSuiteIds,
  correctSyntax,
  queryShape,
  suiteQuery,
} from './autocorrect.js';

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
    ['run', 'created >= now("-7d")', 'started >= now("-7d")'],
    ['run', 'createdAt >= now("-7d")', 'started >= now("-7d")'],
    ['result', 'created >= now("-7d")', 'ended >= now("-7d")'],
    ['result', 'created_at >= "2026-12-01"', 'ended >= "2026-12-01"'],
  ])('on %s rewrites %s to %s', (entity, from, to) => {
    const r = correctFields(`entity = "${entity}" and project = "DEVX" and ${from}`);
    expect(r.query).toBe(`entity = "${entity}" and project = "DEVX" and ${to}`);
    expect(r.corrections).toHaveLength(1);
  });

  it('leaves created alone on a case, which has it', () => {
    const q = 'entity = "case" and project = "DEVX" and created >= now("-7d")';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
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
    // `updated` on a result has no equivalent: the hint explains it instead.
    const q = 'entity = "result" and updated >= now("-1d")';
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

  it('counts each applied correction by kind', async () => {
    const { getMetrics, resetMetricsForTest } = await import('../../cache/index.js');
    resetMetricsForTest();
    await search('entity = "case" and project = "DEVX" and tag = "a" and tags ~ "b"');
    const count = (kind: string) =>
      getMetrics().getCounter('qase_mcp_qql_corrections_total', { kind });
    expect(count('field_alias')).toBe(1);
    expect(count('tags_operator')).toBe(1);
  });

  it('resolves a suite id on a case through the suite API', async () => {
    mockGetSuite.mockResolvedValue({ data: { result: { id: 2872, title: 'Bench' } } });
    mockGetSuites.mockResolvedValue({
      data: { result: { filtered: 2, entities: [{ title: 'Bench' }, { title: 'Bench 2' }] } },
    });

    await search('entity = "case" and project = "DEVX" and suite = 2872 and status = "Actual"');

    expect(mockGetSuites).toHaveBeenCalledWith('DEVX', 'Bench', 100, 0);
    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = "Bench" and status = "Actual"',
    );
  });

  it('keeps the id when another suite has the same title', async () => {
    mockGetSuite.mockResolvedValue({ data: { result: { id: 2872, title: 'features' } } });
    mockGetSuites.mockResolvedValue({
      data: { result: { filtered: 2, entities: [{ title: 'features' }, { title: 'features' }] } },
    });

    await search('entity = "case" and project = "DEVX" and suite = 2872 and status = "Actual"');

    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = 2872 and status = "Actual"',
    );
  });

  it('keeps the id when the suite lookup fails', async () => {
    mockGetSuite.mockRejectedValue(new Error('404'));

    await search('entity = "case" and project = "DEVX" and suite = 2872 and status = "Actual"');

    expect(mockSearch.mock.calls[0][0]).toBe(
      'entity = "case" and project = "DEVX" and suite = 2872 and status = "Actual"',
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

describe('correctFields — 3.5.3 additions', () => {
  it.each([
    ['result', 'run = 1050', 'runId = 1050'],
    ['result', 'run in (1, 2)', 'runId in (1, 2)'],
    ['result', 'case = 7', 'caseId = 7'],
    ['case', 'project.code = "DEVX"', 'project = "DEVX"'],
    ['case', 'created_at >= now("-1d")', 'created >= now("-1d")'],
    ['defect', 'updated_at >= now("-1d")', 'updated >= now("-1d")'],
  ])('on %s rewrites %s to %s', (entity, from, to) => {
    const r = correctFields(`entity = "${entity}" and ${from}`);
    expect(r.query).toBe(`entity = "${entity}" and ${to}`);
    expect(r.corrections).toHaveLength(1);
  });

  it('leaves run compared to a title alone', () => {
    const q = 'entity = "result" and run = "Nightly"';
    expect(correctFields(q).query).toBe(q);
  });
});

describe('correctSuiteIds — square brackets', () => {
  const lookup = async (_code: string, id: number) => ({ 1: 'A', 2: 'B' })[id as 1 | 2];

  it('resolves a list in square brackets', async () => {
    const r = await correctSuiteIds(
      'entity = "case" and project = "P" and suiteId in [1, 2]',
      lookup,
    );
    expect(r.query).toBe('entity = "case" and project = "P" and suite in ["A", "B"]');
  });
});

describe('correctSyntax', () => {
  it.each([
    [
      'SELECT COUNT(id) WHERE entity = "case" and project = "P" GROUP BY priority',
      'SELECT (COUNT(id)) entity = "case" and project = "P" GROUP BY priority',
    ],
    [
      'SELECT suite, COUNT(id) FROM case WHERE project = "P" GROUP BY suite',
      'SELECT (suite, COUNT(id)) entity = "case" and project = "P" GROUP BY suite',
    ],
    ['SELECT * FROM cases WHERE id IN (1, 2)', 'entity = "case" and id IN (1, 2)'],
    [
      'SELECT COUNT(id) entity = "case" and project = "P"',
      'SELECT (COUNT(id)) entity = "case" and project = "P"',
    ],
  ])('rewrites %s', (from, to) => {
    const r = correctSyntax(from);
    expect(r.query).toBe(to);
    expect(r.corrections).toHaveLength(1);
  });

  it('moves a trailing limit into the limit argument', () => {
    const r = correctSyntax('entity = "case" and title ~ "a limit 5" limit 5');
    expect(r.query).toBe('entity = "case" and title ~ "a limit 5"');
    expect(r.limit).toBe(5);
  });

  it('leaves a valid aggregation alone', () => {
    const q = 'SELECT (COUNT(id)) entity = "case" and project = "P"';
    expect(correctSyntax(q)).toEqual({ query: q, corrections: [] });
  });
});

describe('suiteQuery', () => {
  it.each([
    [
      'entity = "suite" and project = "P" and title ~ "login"',
      { code: 'P', titles: [{ op: '~', value: 'login' }] },
    ],
    [
      'entity = "suite" and project = "P" and (title ~ "a" or title = "b")',
      {
        code: 'P',
        titles: [
          { op: '~', value: 'a' },
          { op: '=', value: 'b' },
        ],
      },
    ],
    ['entity = "suite" and project = "P" and id in (1, 2)', { code: 'P', ids: [1, 2] }],
    ['entity = "suite" and project = "P" and parent_id = 7', { code: 'P', parent: 7 }],
  ])('reads %s', (query, expected) => {
    expect(suiteQuery(query)).toMatchObject(expected);
  });

  it.each([
    'entity = "case" and project = "P"',
    'entity = "suite" and title ~ "a"',
    'entity = "suite" and project = "P" and description ~ "a"',
    'entity = "suite" and project = "P" and (title ~ "a" or id = 3)',
  ])('does not take %s', (query) => {
    expect(suiteQuery(query)).toBeUndefined();
  });
});

// Forms checked against QQL on DEVX (2026-12-04): each rejected as written, accepted as corrected.
describe('correctSyntax — values (3.5.6)', () => {
  it.each([
    [
      'entity = "case" and updated >= "2026-11-01T00:00:00Z"',
      'entity = "case" and updated >= "2026-11-01 00:00:00"',
      'datetime_format',
    ],
    [
      'entity = "result" and ended < "2026-11-01T10:20:30.123Z" and ended >= "2026-10-01T10:20"',
      'entity = "result" and ended < "2026-11-01 10:20:30" and ended >= "2026-10-01 10:20"',
      'datetime_format',
    ],
    [
      'entity = "result" and ended >= now("-48h")',
      'entity = "result" and ended >= now("-2d")',
      'relative_date',
    ],
    ['entity = case and project = "P"', 'entity = "case" and project = "P"', 'unquoted_value'],
    [
      'entity = "case" and project = DEVX1',
      'entity = "case" and project = "DEVX1"',
      'unquoted_value',
    ],
    // DEVX-284: a code changed in Project Settings keeps its case, and QQL matches it exactly.
    [
      'entity = "case" and project = PDcatch',
      'entity = "case" and project = "PDcatch"',
      'unquoted_value',
    ],
    [
      'entity = "run" and project != pdcatch',
      'entity = "run" and project != "pdcatch"',
      'unquoted_value',
    ],
    [
      'entity = "result" and runId = "12" and caseId != "3"',
      'entity = "result" and runId = 12 and caseId != 3',
      'quoted_number',
    ],
  ])('corrects %s', (from, to, kind) => {
    const r = correctSyntax(from);
    expect(r.query).toBe(to);
    expect(r.corrections.map((c) => c.kind)).toContain(kind);
  });

  it.each([
    // An offset changes the instant; QQL takes no zone, so it is left for the hint.
    'entity = "case" and updated >= "2026-11-01T00:00:00+03:00"',
    'entity = "case" and title ~ "runId = \\"12\\" at 2026-11-01T00:00:00Z"',
    'entity = "case" and project = "P" and title ~ "entity = case"',
    'entity = "case" and project = "P" and status = Actual',
    // QQL's own bare literals after project, with = and with !=.
    'entity = "case" and project = true',
    'entity = "case" and project = false',
    'entity = "case" and project = null',
    'entity = "case" and project = empty',
    'entity = "case" and project != true',
    'entity = "case" and project != empty',
  ])('leaves %s alone', (q) => {
    expect(correctSyntax(q)).toEqual({ query: q, corrections: [] });
  });
});

// Seen in the logs (2026-12-09): now("-30h"), now("-3h"), now("-1h"). QQL compares to the second (DEVX/CVT, 2026-12-10).
describe('correctSyntax — hours that are not whole days', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-10T12:34:56.789Z') });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    [
      'entity = "result" and ended >= now("-6h")',
      'entity = "result" and ended >= "2026-12-10 06:34:56"',
    ],
    [
      'entity = "run" and started >= now( "-30h" )',
      'entity = "run" and started >= "2026-12-09 06:34:56"',
    ],
  ])('turns %s into the UTC time', (from, to) => {
    const r = correctSyntax(from);
    expect(r.query).toBe(to);
    expect(r.corrections.map((c) => c.kind)).toEqual(['relative_date']);
  });

  it('keeps whole days as days', () => {
    expect(correctSyntax('entity = "result" and ended >= now("-24h")').query).toBe(
      'entity = "result" and ended >= now("-1d")',
    );
  });
});

describe('queryShape — word counts (3.5.8)', () => {
  it('keeps how many words a value has, never the words', () => {
    expect(queryShape('entity = "case" and title ~ "can login valid" and id = 5')).toBe(
      'entity = "…" and title ~ "…×3" and id = N',
    );
  });
});

// "Unknown field 'suite_id' in SELECT clause" on the hosted server (2026-12-04).
describe('correctFields — SELECT and GROUP BY (3.5.8)', () => {
  it('renames a wrong field in the SELECT list and in GROUP BY', () => {
    const r = correctFields(
      'SELECT (suite_id, COUNT(id)) entity = "case" and project = "P" GROUP BY suite_id',
    );
    expect(r.query).toBe(
      'SELECT (suite, COUNT(id)) entity = "case" and project = "P" GROUP BY suite',
    );
    expect(r.corrections.map((c) => c.kind)).toContain('field_alias');
  });

  it('renames a field inside an aggregate', () => {
    const r = correctFields('SELECT (MAX(end_time)) entity = "run" and project = "P"');
    expect(r.query).toBe('SELECT (MAX(ended)) entity = "run" and project = "P"');
  });

  it('leaves a valid SELECT alone', () => {
    const q = 'SELECT (suite, COUNT(id)) entity = "case" and project = "P" GROUP BY suite';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });
});

describe('correctFields — is_muted and ORDER BY (4.2.0)', () => {
  it.each([
    ['is_muted = true', 'isMuted = true'],
    ['is_muted is false', 'isMuted is false'],
    ['muted = true', 'isMuted = true'],
  ])('on a case rewrites %s to %s', (from, to) => {
    const r = correctFields(`entity = "case" and project = "DEVX" and ${from}`);
    expect(r.query).toBe(`entity = "case" and project = "DEVX" and ${to}`);
    expect(r.corrections.map((c) => c.kind)).toEqual(['field_alias']);
  });

  it('renames a wrong field in ORDER BY', () => {
    const r = correctFields('entity = "case" and project = "DEVX" ORDER BY is_muted DESC');
    expect(r.query).toBe('entity = "case" and project = "DEVX" ORDER BY isMuted DESC');
    expect(r.corrections.map((c) => c.kind)).toEqual(['field_alias']);
  });

  // The live API refuses a second ORDER BY field ("Query is invalid"), and
  // qql_help says so. Renaming every field still makes the error the API's
  // own, about the field count, not a wrong field name.
  it('renames every field of a multi-field ORDER BY and keeps the directions', () => {
    const r = correctFields(
      'entity = "case" and project = "DEVX" ORDER BY is_muted DESC, created_at ASC',
    );
    expect(r.query).toBe('entity = "case" and project = "DEVX" ORDER BY isMuted DESC, created ASC');
  });

  it('uses the entity aliases in ORDER BY: a run sorts by started, not created', () => {
    const r = correctFields('entity = "run" and project = "DEVX" ORDER BY created DESC');
    expect(r.query).toBe('entity = "run" and project = "DEVX" ORDER BY started DESC');
  });

  it('leaves a correct ORDER BY alone', () => {
    const q = 'entity = "case" and project = "DEVX" and isMuted = true ORDER BY isMuted DESC';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });

  it('keeps grouping aliases out of ORDER BY: suite_id is not sorted as the suite title', () => {
    const q = 'entity = "case" and project = "DEVX" ORDER BY suite_id ASC';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });

  it('does not rename is_muted on an entity without it', () => {
    const q = 'entity = "defect" and project = "DEVX" ORDER BY is_muted DESC';
    expect(correctFields(q)).toEqual({ query: q, corrections: [] });
  });
});
