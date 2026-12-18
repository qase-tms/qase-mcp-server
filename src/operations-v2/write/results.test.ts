/**
 * Tests for qase_result_record — recording results into an existing run.
 *
 * The bulk endpoint takes at most 200 results per request. Nothing in the
 * schema said so and nothing enforced it, while the description told agents to
 * "pass several results in one call rather than calling once per test" — so a
 * thousand-result batch got an API error back with no hint of the ceiling.
 *
 * The cap is rejected locally rather than chunked. Results are append-only, so
 * a half-written batch cannot be rolled back and a retry records the first
 * chunk twice, leaving the run with a believable but wrong pass rate.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockCreateResult = jest.fn();
const mockCreateResultBulk = jest.fn();
const mockGetCustomFields = jest.fn();
const mockGetCase = jest.fn();

// Results are written through API v2; the v1 names stay for the v1 fallback.
jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    resultsV2: { createResultV2: mockCreateResult, createResultsV2: mockCreateResultBulk },
    results: {},
    systemFields: {
      getSystemFields: () =>
        Promise.resolve({
          data: {
            result: [
              {
                slug: 'priority',
                options: [{ id: 1, slug: 'high', title: 'High' }],
              },
              {
                slug: 'result_status',
                options: ['passed', 'failed', 'blocked', 'skipped', 'invalid', 'not_ready'].map(
                  (slug, id) => ({ id: id + 1, slug, title: slug.replace('_', ' ') }),
                ),
              },
            ],
          },
        }),
    },
    customFieldsV2: { getCustomFieldsV2: mockGetCustomFields },
    cases: { getCase: mockGetCase },
  }),
  isRouteMissing: () => false,
}));

import './results.js';
import { toolRegistry } from '../../utils/registry.js';

function invoke(args: Record<string, unknown>) {
  const handler = toolRegistry.getHandler('qase_result_record')!;
  return handler(args);
}

const passing = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    title: `Test ${i + 1}`,
    case_id: i + 1,
    status: 'passed',
  }));

const sentResults = () => mockCreateResultBulk.mock.calls[0][2].results as unknown[];

beforeEach(() => {
  mockCreateResult
    .mockReset()
    .mockImplementation(() => Promise.resolve({ data: { result: { hash: 'abc' } } }));
  mockCreateResultBulk.mockReset().mockImplementation(() => Promise.resolve({ data: {} }));
  mockGetCase
    .mockReset()
    .mockImplementation((_code: string, id: number) =>
      Promise.resolve({ data: { result: { id, title: `Case ${id}` } } }),
    );
  mockGetCustomFields
    .mockReset()
    .mockImplementation(() =>
      Promise.resolve({ data: { result: { total: 1, entities: [{ id: 58, title: 'Browser' }] } } }),
    );
});

describe('qase_result_record — batch ceiling', () => {
  it('accepts exactly 200 results in one bulk request', async () => {
    await invoke({ code: 'DEMO', run_id: 7, results: passing(200) });

    expect(mockCreateResultBulk).toHaveBeenCalledTimes(1);
    expect(sentResults()).toHaveLength(200);
  });

  it('rejects 201 results without calling the API', async () => {
    await expect(invoke({ code: 'DEMO', run_id: 7, results: passing(201) })).rejects.toThrow(/200/);

    expect(mockCreateResultBulk).not.toHaveBeenCalled();
    expect(mockCreateResult).not.toHaveBeenCalled();
  });

  it('tells the caller to split an oversized batch rather than leaving it guessing', async () => {
    await expect(invoke({ code: 'DEMO', run_id: 7, results: passing(500) })).rejects.toThrow(
      /split/i,
    );
  });
});

describe('qase_result_record — routing', () => {
  it('sends a single result to the single-result endpoint', async () => {
    await invoke({ code: 'DEMO', run_id: 7, results: passing(1) });

    expect(mockCreateResult).toHaveBeenCalledTimes(1);
    expect(mockCreateResultBulk).not.toHaveBeenCalled();
  });

  it('sends several results as one bulk request and reports the count', async () => {
    const result = await invoke({ code: 'DEMO', run_id: 7, results: passing(3) });

    expect(mockCreateResultBulk).toHaveBeenCalledTimes(1);
    expect(mockCreateResult).not.toHaveBeenCalled();
    expect(result).toEqual({ success: true, count: 3 });
  });

  // Seen in the logs (2026-12-09): one result's fields at the top level, retried up to five times.
  it('records one result passed at the top level, without `results`', async () => {
    await invoke({ code: 'DEMO', run_id: 7, case_id: 12, status: 'failed', comment: 'boom' });

    expect(mockCreateResult).toHaveBeenCalledTimes(1);
    expect(mockCreateResult.mock.calls[0][2]).toMatchObject({
      testops_ids: [12],
      execution: { status: 'failed' },
      message: 'boom',
    });
  });

  it('refuses top-level result fields next to `results`', async () => {
    await expect(
      invoke({ code: 'DEMO', run_id: 7, status: 'failed', results: passing(1) }),
    ).rejects.toThrow(/either/i);
    expect(mockCreateResult).not.toHaveBeenCalled();
  });
});

// DEVX-284: Qase matches project codes exactly, so a mixed-case code must reach
// the API as typed — it used to be refused before any request was made.
describe('qase_result_record — project code', () => {
  it('records into a project whose code has lower-case letters, passing the code unchanged', async () => {
    await invoke({ code: 'PDcatch', run_id: 7, results: [{ title: 'probe', status: 'skipped' }] });

    expect(mockCreateResult).toHaveBeenCalledTimes(1);
    expect(mockCreateResult.mock.calls[0][0]).toBe('PDcatch');
  });

  it('reads a case code of a mixed-case project as its id', async () => {
    await invoke({
      code: 'PDcatch',
      run_id: 7,
      results: [{ case_id: 'PDcatch-12', status: 'passed' }],
    });

    expect(mockCreateResult.mock.calls[0][2]).toMatchObject({ testops_ids: [12] });
  });
});

describe('qase_result_record — validation', () => {
  it('rejects an empty results array', async () => {
    await expect(invoke({ code: 'DEMO', run_id: 7, results: [] })).rejects.toThrow(/results/i);
    expect(mockCreateResultBulk).not.toHaveBeenCalled();
  });

  // Agents often send only case_id; the case's own title is the one a result needs.
  it("takes the case's own title for a result with only case_id", async () => {
    await invoke({
      code: 'DEMO',
      run_id: 7,
      results: [
        { case_id: 1, status: 'passed' },
        { case_id: 1, status: 'failed' },
        { case_id: 2, title: 'Own title', status: 'passed' },
      ],
    });

    expect(sentResults().map((r: any) => r.title)).toEqual(['Case 1', 'Case 1', 'Own title']);
    expect(mockGetCase).toHaveBeenCalledTimes(1);
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1);
  });

  it('refuses a result with neither title nor case_id before calling the API', async () => {
    await expect(
      invoke({ code: 'DEMO', run_id: 7, results: [{ status: 'passed' }] }),
    ).rejects.toThrow(/results\.0: pass title.*or case_id/);
    expect(mockCreateResult).not.toHaveBeenCalled();
  });

  it('says which case it could not read and asks for a title', async () => {
    mockGetCase.mockImplementation(() => {
      const error: any = new Error('Request failed with status code 404');
      error.isAxiosError = true;
      error.response = { status: 404, data: { errorMessage: 'Test case not found' } };
      return Promise.reject(error);
    });

    await expect(
      invoke({ code: 'DEMO', run_id: 7, results: [{ case_id: 99, status: 'passed' }] }),
    ).rejects.toThrow(/case 99.*pass title/i);
    expect(mockCreateResult).not.toHaveBeenCalled();
  });

  it('sends a custom status slug as is', async () => {
    await invoke({
      code: 'DEMO',
      run_id: 7,
      results: [{ title: 'T', case_id: 1, status: 'not_ready' }],
    });
    expect(mockCreateResult.mock.calls[0][2]).toMatchObject({
      title: 'T',
      testops_ids: [1],
      execution: { status: 'not_ready' },
    });
  });

  it('loads custom field titles only when custom_field is used', async () => {
    await invoke({ code: 'DEMO', run_id: 7, results: passing(1) });
    expect(mockGetCustomFields).not.toHaveBeenCalled();

    await invoke({
      code: 'DEMO',
      run_id: 7,
      results: [{ title: 'T', status: 'passed', custom_field: { '58': 'chrome' } }],
    });
    expect(mockGetCustomFields).toHaveBeenCalledTimes(1);
    expect(mockCreateResult.mock.calls[1][2].fields).toEqual({ Browser: 'chrome' });
  });
});

describe('qase_result_record — statuses', () => {
  it('refuses an unknown status before calling the API', async () => {
    await expect(
      invoke({ code: 'DEMO', run_id: 7, results: [{ title: 'T', status: 'pass' }] }),
    ).rejects.toThrow(/not a result status.*passed/);
    expect(mockCreateResult).not.toHaveBeenCalled();
  });
});

describe('qase_result_record — review of the benchmark', () => {
  it('sends a system field title in fields as its slug', async () => {
    await invoke({
      code: 'DEMO',
      run_id: 7,
      results: [{ title: 'T', case_id: 1, status: 'passed', fields: { priority: 'High' } }],
    });
    expect(mockCreateResult.mock.calls[0][2].fields).toEqual({ priority: 'high' });
  });
});

describe('qase_result_record — case id as a string', () => {
  it.each([
    ['12', 12],
    ['DEMO-12', 12],
    ['demo-12', 12],
  ])('reads case_id %j as %s', async (given, id) => {
    await invoke({ code: 'DEMO', run_id: 7, results: [{ case_id: given, status: 'passed' }] });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', id);
  });

  it('reads it in a result passed at the top level', async () => {
    await invoke({ code: 'DEMO', run_id: 7, case_id: '5', status: 'passed' });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 5);
  });

  it("refuses another project's case code", async () => {
    await expect(
      invoke({ code: 'DEMO', run_id: 7, results: [{ case_id: 'OTHER-12', status: 'passed' }] }),
    ).rejects.toThrow(/case_id/);
    expect(mockGetCase).not.toHaveBeenCalled();
  });
});
