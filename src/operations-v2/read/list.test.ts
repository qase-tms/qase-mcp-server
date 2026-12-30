/**
 * qase_list — one page of one entity, newest first by default.
 *
 * The Qase API lists oldest first and cannot sort, so "newest" is computed
 * from the count: a probe for the total, then the page at the end.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

/** A fake list endpoint over `rows`, honouring limit/offset, reporting `total`/`filtered`. */
function endpoint(rows: Array<Record<string, unknown>>, total = rows.length, limitAt = -2) {
  return jest.fn((...args: unknown[]) => {
    const limit = args.at(limitAt) as number;
    const offset = args.at(limitAt + 1) as number;
    const page = rows.slice(offset, offset + limit);
    return Promise.resolve({
      data: {
        status: true,
        result: { total, filtered: rows.length, count: page.length, entities: page },
      },
    });
  });
}

const rows = (n: number, extra: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({ id: i + 1, title: `t${i + 1}`, secret: 'x', ...extra }));

const api: Record<string, Record<string, jest.Mock>> = {};

jest.mock('../../client/index.js', () => ({ getApiClient: () => api }));

import './list.js';
import { toolRegistry } from '../../utils/registry.js';

type Listed = { structuredContent: Record<string, any>; content: Array<{ text: string }> };
const list = async (args: Record<string, unknown>) =>
  (await toolRegistry.getHandler('qase_list')!(args)) as Listed;

beforeEach(() => {
  for (const key of Object.keys(api)) delete api[key];
});

describe('qase_list ordering and paging', () => {
  it('lists newest first with two calls', async () => {
    api.cases = { getCases: endpoint(rows(60)) };
    const r = (await list({ entity: 'case', code: 'DEMO' })).structuredContent;

    expect(api.cases.getCases).toHaveBeenCalledTimes(2);
    expect(r.items.map((i: { id: number }) => i.id)).toEqual(
      Array.from({ length: 25 }, (_, i) => 60 - i),
    );
    expect(r).toMatchObject({
      entity: 'case',
      total: 60,
      count: 25,
      offset: 0,
      order: 'newest',
      next_offset: 25,
    });
  });

  it('continues newest-first paging from next_offset', async () => {
    api.cases = { getCases: endpoint(rows(60)) };
    const r = (await list({ entity: 'case', code: 'DEMO', offset: 50 })).structuredContent;

    expect(r.items.map((i: { id: number }) => i.id)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(r.next_offset).toBeNull();
  });

  it('lists oldest with one call', async () => {
    api.cases = { getCases: endpoint(rows(60)) };
    const r = (await list({ entity: 'case', code: 'DEMO', order: 'oldest', limit: 10 }))
      .structuredContent;

    expect(api.cases.getCases).toHaveBeenCalledTimes(1);
    expect(r.items[0].id).toBe(1);
    expect(r.next_offset).toBe(10);
  });

  it('newest with filters uses filtered, not total', async () => {
    api.cases = { getCases: endpoint(rows(3), 500) };
    const r = (await list({ entity: 'case', code: 'DEMO', filters: { severity: 'critical' } }))
      .structuredContent;

    expect(r.total).toBe(3);
    expect(r.items.map((i: { id: number }) => i.id)).toEqual([3, 2, 1]);
  });

  it('returns an empty page without a second call when offset is past the end', async () => {
    api.cases = { getCases: endpoint(rows(5)) };
    const r = (await list({ entity: 'case', code: 'DEMO', offset: 10 })).structuredContent;

    expect(api.cases.getCases).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ count: 0, items: [], next_offset: null });
  });
});

describe('qase_list past the API offset limit', () => {
  // The API refuses offset > 100000 ("The offset may not be greater than 100000"), verified live.
  it('refuses newest-first when the page lies beyond the API offset limit, and says what works', async () => {
    api.results = { getResults: endpoint(rows(3), 250_000) };
    api.results.getResults.mockImplementationOnce(() =>
      Promise.resolve({
        data: { status: true, result: { total: 250_000, filtered: 250_000, entities: [] } },
      }),
    );
    await expect(list({ entity: 'result', code: 'DEMO' })).rejects.toThrow(
      /100000.*(qql_search|filters)/s,
    );
    expect(api.results.getResults).toHaveBeenCalledTimes(1);
  });

  // From qase-api-client 1.1.18 the result counts are "counted up to the pagination
  // bound": at the bound the real count is unknown, so the newest page cannot be located.
  it('refuses newest-first when the count sits at the bound and may be capped', async () => {
    api.results = { getResults: endpoint(rows(3), 100_000) };
    api.results.getResults.mockImplementationOnce(() =>
      Promise.resolve({
        data: { status: true, result: { total: 100_000, filtered: 100_000, entities: [] } },
      }),
    );
    await expect(list({ entity: 'result', code: 'DEMO' })).rejects.toThrow(/100000/);
  });

  it('rejects a filter key that is an Object.prototype name as unknown', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await expect(
      list({ entity: 'case', code: 'DEMO', filters: { constructor: 1 } }),
    ).rejects.toThrow(/Unknown filter "constructor"/);
  });
});

describe('qase_list arguments', () => {
  it('unknown filter lists the allowed ones', async () => {
    api.cases = { getCases: endpoint(rows(5)) };
    await expect(list({ entity: 'case', code: 'DEMO', filters: { foo: 1 } })).rejects.toThrow(
      /Unknown filter "foo" for case\. Allowed: search, milestone_id, suite_id/,
    );
    expect(api.cases.getCases).not.toHaveBeenCalled();
  });

  it('rejects a filter value of the wrong type', async () => {
    api.runs = { getRuns: endpoint(rows(5), 5, 7) };
    await expect(
      list({ entity: 'run', code: 'DEMO', filters: { milestone: 'abc' } }),
    ).rejects.toThrow(/filter "milestone"/);
  });

  it('requires code for project entities', async () => {
    await expect(list({ entity: 'case' })).rejects.toThrow(/code is required/);
  });

  it('rejects an unknown entity', async () => {
    await expect(list({ entity: 'nope', code: 'DEMO' })).rejects.toThrow(/Unknown entity "nope"/);
  });

  it('clamps limit to 1-100', async () => {
    api.cases = { getCases: endpoint(rows(300)) };
    const r = (await list({ entity: 'case', code: 'DEMO', order: 'oldest', limit: 1000 }))
      .structuredContent;
    expect(r.count).toBe(100);
  });
});

describe('qase_list output', () => {
  it('projects default fields, and all with ["*"]', async () => {
    api.cases = { getCases: endpoint(rows(2)) };
    const compact = (await list({ entity: 'case', code: 'DEMO' })).structuredContent;
    expect(compact.items[0]).not.toHaveProperty('secret');
    expect(compact.items[0]).toHaveProperty('title');

    const full = (await list({ entity: 'case', code: 'DEMO', fields: ['*'] })).structuredContent;
    expect(full.items[0]).toHaveProperty('secret');
  });

  it('caps the payload and points next_offset at the first dropped item', async () => {
    api.cases = { getCases: endpoint(rows(100, { blob: 'y'.repeat(1000) })) };
    const r = (
      await list({ entity: 'case', code: 'DEMO', order: 'oldest', limit: 100, fields: ['*'] })
    ).structuredContent;

    expect(r.truncated).toBe(true);
    expect(r.count).toBeLessThan(100);
    expect(r.next_offset).toBe(r.count);
    expect(JSON.stringify(r.items).length).toBeLessThanOrEqual(50_000);
  });

  it('answers with a short table and the data', async () => {
    api.cases = { getCases: endpoint(rows(2)) };
    const r = await list({ entity: 'case', code: 'DEMO' });
    expect(r.content[0].text).toMatch(/\*\*2\*\* cases/);
    expect(r.content[0].text).toContain('t2');
  });
});

describe('qase_list filters reach the API', () => {
  it('maps run filters to getRuns positional args', async () => {
    api.runs = { getRuns: endpoint(rows(1), 1, 7) };
    await list({
      entity: 'run',
      code: 'DEMO',
      order: 'oldest',
      filters: {
        search: 's',
        status: 'active',
        milestone: 3,
        environment: 4,
        from_start_time: 10,
        to_start_time: 20,
      },
    });
    expect(api.runs.getRuns).toHaveBeenCalledWith(
      'DEMO',
      's',
      'active',
      3,
      4,
      10,
      20,
      25,
      0,
      undefined,
    );
  });

  it('maps case filters to getCases positional args', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await list({
      entity: 'case',
      code: 'DEMO',
      order: 'oldest',
      filters: { suite_id: 7, priority: 'high' },
    });
    expect(api.cases.getCases.mock.calls[0]).toEqual([
      'DEMO',
      undefined,
      undefined,
      7,
      undefined,
      'high',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      25,
      0,
    ]);
  });

  it('maps result and review filters', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({
      entity: 'result',
      code: 'DEMO',
      order: 'oldest',
      filters: { status: 'failed', run: '5' },
    });
    expect(api.results.getResults).toHaveBeenCalledWith(
      'DEMO',
      'failed',
      '5',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      25,
      0,
    );

    api.reviews = { getReviews: endpoint(rows(1)) };
    await list({ entity: 'review', code: 'DEMO', order: 'oldest', filters: { status: 'open' } });
    expect(api.reviews.getReviews).toHaveBeenCalledWith(
      'DEMO',
      'open',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      25,
      0,
    );
  });
});

describe('qase_list review comments', () => {
  // This endpoint alone lists newest first: rows(60)[0] is the newest comment.
  const comments = (args: Record<string, unknown> = {}) =>
    list({ entity: 'review_comment', code: 'DEMO', filters: { review_id: 12 }, ...args });
  const idsOf = (r: Listed) => r.structuredContent.items.map((i: { id: number }) => i.id);

  beforeEach(() => {
    api.reviews = { getReviewComments: endpoint(rows(60)) };
  });

  it('reads the newest page with one call, in the order the API gives', async () => {
    const r = await comments({ limit: 3, fields: ['id'] });

    expect(api.reviews.getReviewComments).toHaveBeenCalledTimes(1);
    expect(api.reviews.getReviewComments).toHaveBeenCalledWith('DEMO', 12, 3, 0);
    expect(idsOf(r)).toEqual([1, 2, 3]);
    expect(r.structuredContent).toMatchObject({ order: 'newest', total: 60, next_offset: 3 });
  });

  it('reads the oldest page from the end', async () => {
    const r = await comments({ order: 'oldest', limit: 3, offset: 3, fields: ['id'] });

    expect(api.reviews.getReviewComments).toHaveBeenCalledTimes(2);
    expect(idsOf(r)).toEqual([57, 56, 55]);
    expect(r.structuredContent.next_offset).toBe(6);
  });

  it('keeps the hash, text, author, date and attachments by default', async () => {
    const comment = {
      hash: 'h',
      content: 'Hi',
      author_uuid: 'u',
      created_at: 'd',
      attachments: [{ hash: 'a', filename: 'screen.png' }],
    };
    api.reviews.getReviewComments = endpoint([{ ...comment, updated_at: 'd' }]);

    expect((await comments()).structuredContent.items).toEqual([comment]);
  });

  it.each([[undefined], [{}]])('asks for review_id when filters are %p', async (filters) => {
    await expect(comments({ filters })).rejects.toThrow(
      'Listing review_comment needs filters: review_id.',
    );
    expect(api.reviews.getReviewComments).not.toHaveBeenCalled();
  });

  it.each([
    [{ review: 5, id: 1234 }, 'Pass either review or id for review_comment, not both.'],
    [{ review_id: 5, id: 1234 }, 'Pass either review_id or id for review_comment, not both.'],
  ])('refuses two names of one filter: %p', async (filters, message) => {
    await expect(comments({ filters })).rejects.toThrow(message);
    expect(api.reviews.getReviewComments).not.toHaveBeenCalled();
  });

  it('reads the review id under an alias', async () => {
    await comments({ filters: { review: 5 }, limit: 1 });
    expect(api.reviews.getReviewComments).toHaveBeenCalledWith('DEMO', 5, 1, 0);
  });

  it('marks review_id as required in the help', () => {
    expect(toolRegistry.getHelp('qase_list')).toContain(
      'review_comment (needs code; filters: review_id (required))',
    );
  });
});

describe('qase_list workspace records and unpaged lists', () => {
  const flat = (result: unknown) => jest.fn().mockResolvedValue({ data: { status: true, result } });

  it('lists projects, users and attachments without a code', async () => {
    api.projects = { getProjects: endpoint(rows(3)) };
    api.users = { getUsers: endpoint(rows(2)) };
    api.attachments = { getAttachments: endpoint(rows(1)) };

    expect((await list({ entity: 'project' })).structuredContent.total).toBe(3);
    expect((await list({ entity: 'user' })).structuredContent.total).toBe(2);
    expect((await list({ entity: 'attachment' })).structuredContent.total).toBe(1);
  });

  it('maps author and custom_field filters', async () => {
    api.authors = { getAuthors: endpoint(rows(1)) };
    await list({ entity: 'author', order: 'oldest', filters: { search: 'ann', type: 'user' } });
    expect(api.authors.getAuthors).toHaveBeenCalledWith('ann', 'user', 25, 0);

    api.customFieldsV2 = { getCustomFieldsV2: endpoint(rows(1)) };
    await list({
      entity: 'custom_field',
      order: 'oldest',
      filters: { entity: 'case', type: 'string' },
    });
    expect(api.customFieldsV2.getCustomFieldsV2).toHaveBeenCalledWith('case', 'string', 25, 0);
  });

  it('shared_parameter passes code as a project filter', async () => {
    api.sharedParameters = { getSharedParameters: endpoint(rows(1), 1, 0) };
    await list({
      entity: 'shared_parameter',
      code: 'DEMO',
      order: 'oldest',
      filters: { search: 'browser' },
    });
    expect(api.sharedParameters.getSharedParameters).toHaveBeenCalledWith(
      25,
      0,
      'browser',
      undefined,
      ['DEMO'],
    );
  });

  it('non-paginated entity pages locally without extra calls', async () => {
    api.configurations = {
      getConfigurations: flat({
        total: 2,
        entities: [
          {
            id: 1,
            title: 'Browser',
            configurations: [
              { id: 11, title: 'Chrome' },
              { id: 12, title: 'Firefox' },
            ],
          },
          { id: 2, title: 'OS', configurations: [{ id: 21, title: 'Linux' }] },
        ],
      }),
    };
    const r = (
      await list({ entity: 'configuration', code: 'DEMO', order: 'oldest', limit: 2, offset: 1 })
    ).structuredContent;

    expect(api.configurations.getConfigurations).toHaveBeenCalledTimes(1);
    expect(r.total).toBe(3);
    expect(r.items).toEqual([
      { group_id: 1, group_title: 'Browser', id: 12, title: 'Firefox' },
      { group_id: 2, group_title: 'OS', id: 21, title: 'Linux' },
    ]);
    expect(r.next_offset).toBeNull();
  });

  it('lists system fields from a bare array', async () => {
    api.systemFields = {
      getSystemFields: flat([{ title: 'Priority', slug: 'priority', options: [] }]),
    };
    const r = (await list({ entity: 'system_field' })).structuredContent;
    expect(r.items).toEqual([{ title: 'Priority', slug: 'priority', options: [] }]);
  });
});

describe('qase_list result api filter', () => {
  // The API takes filters[api] as 1 or 0 and refuses "true" / "false" (checked live).
  it.each([
    [true, 1],
    [false, 0],
  ])('sends api %s as %s', async (given, sent) => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({ entity: 'result', code: 'DEMO', order: 'oldest', filters: { api: given } });
    expect(api.results.getResults.mock.calls[0][5]).toBe(sent);
  });
});

describe('qase_list include', () => {
  it('passes include to the run list and keeps the included field', async () => {
    api.runs = { getRuns: endpoint([{ id: 1, title: 'r', cases: [5, 6], secret: 'x' }], 1, 7) };
    const r = (await list({ entity: 'run', code: 'DEMO', order: 'oldest', include: 'cases' }))
      .structuredContent;

    expect(api.runs.getRuns.mock.calls[0][9]).toBe('cases');
    expect(r.items[0]).toEqual({ id: 1, title: 'r', cases: [5, 6] });
  });

  it('passes include to the case list', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await list({ entity: 'case', code: 'DEMO', order: 'oldest', include: 'external_issues' });
    expect(api.cases.getCases.mock.calls[0][12]).toBe('external_issues');
  });

  // Seen in the logs (2026-12-09): the include as a one-element list, refused as "Allowed: cases".
  it('takes include as a one-element list', async () => {
    api.runs = { getRuns: endpoint(rows(1), 1, 7) };
    await list({ entity: 'run', code: 'DEMO', order: 'oldest', include: ['cases'] });
    expect(api.runs.getRuns.mock.calls[0][9]).toBe('cases');
  });

  it('refuses include on an entity whose list has none', async () => {
    api.suites = { getSuites: endpoint(rows(1)) };
    await expect(list({ entity: 'suite', code: 'DEMO', include: 'cases' })).rejects.toThrow(
      /include.*suite/,
    );
    expect(api.suites.getSuites).not.toHaveBeenCalled();
  });
});

describe('qase_list id filters on results', () => {
  // Agents pass a run id as a number; the API takes a comma-separated string (seen in prod logs).
  it.each([
    [363, '363'],
    ['363', '363'],
    [[361, 362], '361,362'],
  ])('sends run %j as %j', async (given, sent) => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({ entity: 'result', code: 'DEMO', order: 'oldest', filters: { run: given } });
    expect(api.results.getResults.mock.calls[0][2]).toBe(sent);
  });

  it('sends case_id given as a number as a string', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({ entity: 'result', code: 'DEMO', order: 'oldest', filters: { case_id: 7 } });
    expect(api.results.getResults.mock.calls[0][3]).toBe('7');
  });

  it('says what a filter takes when the value is wrong', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await expect(
      list({ entity: 'result', code: 'DEMO', filters: { run: { id: 1 } } }),
    ).rejects.toThrow(/filter "run" on result: \{"id":1\}\. Expected: .*id/);
  });
});

describe('qase_list entity names', () => {
  it.each([
    ['suites', 'suite'],
    ['environments', 'environment'],
    ['cases', 'case'],
  ])('accepts the plural %s for %s', async (plural) => {
    api.suites = { getSuites: endpoint(rows(1)) };
    api.environment = { getEnvironments: endpoint(rows(1)) };
    api.cases = { getCases: endpoint(rows(1)) };
    const r = await list({ entity: plural, code: 'DEMO', order: 'oldest' });
    expect(r.structuredContent.items).toHaveLength(1);
  });
});

describe('qase_list result end-time filters', () => {
  // The API takes only "Y-m-d H:i:s", read as UTC (checked live on 2026-12-01).
  it.each([
    ['2026-11-27 06:21:00', '2026-11-27 06:21:00'],
    ['2026-11-27 06:21', '2026-11-27 06:21:00'],
    ['2026-11-27', '2026-11-27 00:00:00'],
    ['2026-11-27T06:21:00Z', '2026-11-27 06:21:00'],
    ['2026-11-27T09:21:00+03:00', '2026-11-27 06:21:00'],
    [1796083200, '2026-12-01 00:00:00'],
    ['1796083200', '2026-12-01 00:00:00'],
  ])('sends from_end_time %j as %j', async (given, sent) => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({
      entity: 'result',
      code: 'DEMO',
      order: 'oldest',
      filters: { from_end_time: given, to_end_time: given },
    });
    const call = api.results.getResults.mock.calls[0];
    expect([call[6], call[7]]).toEqual([sent, sent]);
  });

  // The run list takes unix seconds; agents pass dates (seen 2026-12-09).
  it.each([
    ['2026-12-01', 1796083200],
    ['2026-12-01 00:00:00', 1796083200],
    ['2026-12-01T03:00:00+03:00', 1796083200],
    [1796083200, 1796083200],
  ])('sends run from_start_time %j as %j', async (given, sent) => {
    api.runs = { getRuns: endpoint(rows(1), 1, 7) };
    await list({
      entity: 'run',
      code: 'DEMO',
      order: 'oldest',
      filters: { from_start_time: given, to_start_time: given },
    });
    const call = api.runs.getRuns.mock.calls[0];
    expect([call[5], call[6]]).toEqual([sent, sent]);
  });

  it('refuses a date it cannot read and says the format', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await expect(
      list({ entity: 'result', code: 'DEMO', filters: { from_end_time: 'yesterday' } }),
    ).rejects.toThrow(/Expected: .*YYYY-MM-DD HH:MM:SS/);
  });
});

describe('qase_list custom fields through API v2', () => {
  const routeMissing = () =>
    Promise.reject(
      Object.assign(new Error('404'), {
        isAxiosError: true,
        response: {
          status: 404,
          data: { message: 'The route api/v2/custom_field could not be found.' },
        },
      }),
    );

  it('returns value as an array of options', async () => {
    const options = [{ id: 3, title: 'Val 1', slug: 'new' }];
    api.customFieldsV2 = {
      getCustomFieldsV2: endpoint([{ id: 1, title: 'Selectbox', value: options }]),
    };
    const r = await list({ entity: 'custom_field', order: 'oldest', fields: ['*'] });
    expect(r.structuredContent.items[0].value).toEqual(options);
  });

  it('falls back to v1 when /v2 is missing', async () => {
    api.customFieldsV2 = { getCustomFieldsV2: jest.fn(routeMissing) };
    api.customFields = { getCustomFields: endpoint(rows(2)) };
    const r = await list({ entity: 'custom_field', order: 'oldest' });
    expect(r.structuredContent.count).toBe(2);
  });
});

describe('qase_list filter aliases', () => {
  // Agents write run_id (the field name on a result) where the list filter is `run`.
  it('takes run_id on results as run', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({ entity: 'result', code: 'DEMO', order: 'oldest', filters: { run_id: 42 } });
    expect(api.results.getResults.mock.calls[0][2]).toBe('42');
  });

  it('refuses run_id together with run', async () => {
    api.results = { getResults: endpoint(rows(1)) };
    await expect(
      list({ entity: 'result', code: 'DEMO', filters: { run_id: 1, run: 2 } }),
    ).rejects.toThrow(/run_id.*run/);
  });
});

describe('qase_list cases by external issue', () => {
  it('passes the issue type and keys to the cases endpoint', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await list({
      entity: 'case',
      code: 'DEMO',
      filters: { external_issues_type: 'jira-cloud', external_issues_ids: ['QA-508', 'QA-9'] },
    });
    const args = api.cases.getCases.mock.calls[0];
    expect(args[10]).toBe('jira-cloud');
    expect(args[11]).toEqual(['QA-508', 'QA-9']);
  });

  it('takes a single issue key as a string', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await list({
      entity: 'case',
      code: 'DEMO',
      filters: { external_issues_type: 'jira-server', external_issues_ids: 'QA-508' },
    });
    expect(api.cases.getCases.mock.calls[0][11]).toEqual(['QA-508']);
  });

  it('refuses an unknown tracker', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await expect(
      list({
        entity: 'case',
        code: 'DEMO',
        filters: { external_issues_type: 'jira', external_issues_ids: 'QA-1' },
      }),
    ).rejects.toThrow(/filter "external_issues_type".*jira-cloud/s);
  });

  it('refuses issue keys without the tracker type, before calling the API', async () => {
    api.cases = { getCases: endpoint(rows(1)) };
    await expect(
      list({ entity: 'case', code: 'DEMO', filters: { external_issues_ids: 'QA-1' } }),
    ).rejects.toThrow(/external_issues_type/);
    expect(api.cases.getCases).not.toHaveBeenCalled();
  });
});

describe('qase_list — argument aliases', () => {
  it('reads `type` as the entity and `project_code` as the code', async () => {
    api.cases = { getCases: endpoint(rows(3)) };
    const r = (await list({ type: 'case', project_code: 'DEMO' })).structuredContent;
    expect(r.entity).toBe('case');
    expect(api.cases.getCases.mock.calls[0][0]).toBe('DEMO');
  });
});

describe('qase_list status filters', () => {
  // The run, result and defect lists take lower-case slugs only (checked on DEVX, 2026-12-18).
  it.each([
    ['Failed', 'failed'],
    ['In progress', 'in_progress'],
    [' Passed ', 'passed'],
  ])('sends result status %j as %s', async (given, sent) => {
    api.results = { getResults: endpoint(rows(1)) };
    await list({ entity: 'result', code: 'DEMO', order: 'oldest', filters: { status: given } });
    expect(api.results.getResults.mock.calls[0][1]).toBe(sent);
  });

  it('sends run status in lower case', async () => {
    api.runs = { getRuns: endpoint(rows(1), 1, 7) };
    await list({ entity: 'run', code: 'DEMO', order: 'oldest', filters: { status: 'Passed' } });
    expect(api.runs.getRuns.mock.calls[0][2]).toBe('passed');
  });

  it('takes a defect status as the UI writes it', async () => {
    api.defects = { getDefects: endpoint(rows(1)) };
    await list({
      entity: 'defect',
      code: 'DEMO',
      order: 'oldest',
      filters: { status: 'In Progress' },
    });
    expect(api.defects.getDefects.mock.calls[0][1]).toBe('in_progress');
  });

  it('names the defect statuses for one it does not know', async () => {
    await expect(
      list({ entity: 'defect', code: 'DEMO', filters: { status: 'closed' } }),
    ).rejects.toThrow(/open, resolved, in_progress, invalid/);
  });

  it('lists the result statuses when the API refuses one', async () => {
    api.results = {
      getResults: jest.fn(() => {
        const error: any = new Error('Data is invalid.');
        error.isAxiosError = true;
        error.response = {
          status: 400,
          data: {
            errorMessage: 'Data is invalid.',
            errorFields: [
              { field: 'filters.status', error: 'The selected filters.status is invalid.' },
            ],
          },
        };
        return Promise.reject(error);
      }),
    };
    const error = await list({
      entity: 'result',
      code: 'DEMO',
      order: 'oldest',
      filters: { status: 'flaky' },
    }).catch((e: { toUserMessage(): string }) => e);
    expect((error as { toUserMessage(): string }).toUserMessage()).toMatch(
      /passed, failed, blocked, skipped/,
    );
  });
});
