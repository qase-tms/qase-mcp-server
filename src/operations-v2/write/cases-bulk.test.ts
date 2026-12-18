/**
 * Tests for qase_case_bulk_create — creating many test cases in one request.
 */

import { describe, it, expect, beforeEach, beforeAll } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockBulk = jest.fn();
const mockCreateCase = jest.fn();
const mockGetCustomFields = jest.fn();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    cases: { bulk: mockBulk, createCase: mockCreateCase },
    customFieldsV2: { getCustomFieldsV2: mockGetCustomFields },
    customFields: {},
  }),
}));

import './cases-bulk.js';
import { toolRegistry } from '../../utils/registry.js';
import { __setCaseEnumCacheForTest } from '../../utils/case-enums.js';

const ok = (ids: number[]) => () => Promise.resolve({ data: { status: true, result: { ids } } });

function invoke(args: Record<string, unknown>) {
  const handler = toolRegistry.getHandler('qase_case_bulk_create')!;
  return handler(args);
}

const sentCases = () => mockBulk.mock.calls[0][1].cases as Record<string, unknown>[];

beforeAll(async () => {
  // Real enum normalisation runs against this snapshot instead of the API.
  await __setCaseEnumCacheForTest({
    priority: { high: 1, medium: 2, low: 3 },
    severity: { blocker: 1, minor: 5 },
    automation: { 'is-not-automated': 0, 'to-be-automated': 1, automated: 2 },
    is_flaky: { no: 0, yes: 1, '0': 0, '1': 1 },
  });
});

beforeEach(() => {
  mockBulk.mockReset().mockImplementation(ok([1, 2]));
  mockCreateCase.mockReset();
});

describe('qase_case_bulk_create — registration', () => {
  // Core, not discoverable: qase_case_upsert tells the agent to come here for
  // more than one case, and a client that never re-reads tools/list after
  // discovery cannot dispatch a tool it was not given up front.
  it('is registered as a core tool, listed without discovery', () => {
    expect(toolRegistry.hasTool('qase_case_bulk_create')).toBe(true);
    expect(toolRegistry.getTools().map((t) => t.name)).toContain('qase_case_bulk_create');
  });

  it('is findable by searching for "bulk"', () => {
    expect(toolRegistry.searchTools('bulk').map((t) => t.name)).toContain('qase_case_bulk_create');
  });
});

describe('qase_case_bulk_create — request shape', () => {
  it('sends every case in a single bulk request', async () => {
    await invoke({
      code: 'DEMO',
      cases: [{ title: 'Login' }, { title: 'Logout' }, { title: 'Reset password' }],
    });

    expect(mockBulk).toHaveBeenCalledTimes(1);
    expect(mockBulk.mock.calls[0][0]).toBe('DEMO');
    expect(sentCases().map((c) => c.title)).toEqual(['Login', 'Logout', 'Reset password']);
  });

  it('never falls back to per-case creation', async () => {
    await invoke({ code: 'DEMO', cases: [{ title: 'A' }, { title: 'B' }] });
    expect(mockCreateCase).not.toHaveBeenCalled();
  });

  it('returns the created count and ids', async () => {
    mockBulk.mockImplementation(ok([220, 221, 222]));

    const result = await invoke({
      code: 'DEMO',
      cases: [{ title: 'A' }, { title: 'B' }, { title: 'C' }],
    });

    expect(result).toEqual({ created: 3, ids: [220, 221, 222] });
  });

  it('keeps case fields such as suite_id and steps intact', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        {
          title: 'With steps',
          suite_id: 3,
          steps: [{ action: 'open page', expected_result: 'page opens' }],
        },
      ],
    });

    expect(sentCases()[0]).toMatchObject({
      title: 'With steps',
      suite_id: 3,
      steps: [{ action: 'open page', expected_result: 'page opens' }],
    });
  });
});

describe('qase_case_bulk_create — shared step references', () => {
  const HASH = '9f8f0ce2660523589bfd34889c47e0647a1460c0';

  it('passes `shared` through for each case', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', steps: [{ shared: HASH }] },
        { title: 'B', steps: [{ action: 'inline' }] },
      ],
    });

    expect(sentCases()[0].steps).toEqual([{ shared: HASH }]);
    expect(sentCases()[1].steps).toEqual([{ action: 'inline' }]);
  });

  it('translates the `shared_step_hash` alias, including nested steps', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        {
          title: 'A',
          steps: [{ shared_step_hash: HASH }, { action: 'p', steps: [{ shared_step_hash: HASH }] }],
        },
      ],
    });

    expect(sentCases()[0].steps).toEqual([
      { shared: HASH },
      { action: 'p', steps: [{ shared: HASH }] },
    ]);
  });
});

describe('qase_case_bulk_create — enum normalisation', () => {
  it('resolves string labels to numeric IDs for every case', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', priority: 'high', severity: 'blocker' },
        { title: 'B', priority: 'low', severity: 'minor' },
      ],
    });

    expect(sentCases()[0]).toMatchObject({ priority: 1, severity: 1 });
    expect(sentCases()[1]).toMatchObject({ priority: 3, severity: 5 });
  });

  it('maps the automation label onto isManual/isToBeAutomated', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', automation: 'automated' },
        { title: 'B', automation: 'to-be-automated' },
      ],
    });

    expect(sentCases()[0]).toMatchObject({ isManual: 0 });
    expect(sentCases()[0].automation).toBeUndefined();
    expect(sentCases()[1]).toMatchObject({ isManual: 1, isToBeAutomated: 1 });
  });

  it('accepts numeric IDs as-is', async () => {
    await invoke({ code: 'DEMO', cases: [{ title: 'A', priority: '2' }] });
    expect(sentCases()[0]).toMatchObject({ priority: 2 });
  });

  // The descriptions say "label or numeric ID", so a JSON number must pass the schema.
  it('accepts a numeric ID sent as a number', async () => {
    await invoke({ code: 'DEMO', cases: [{ title: 'A', priority: 2, severity: 1 }] });
    expect(sentCases()[0]).toMatchObject({ priority: 2, severity: 1 });
  });

  it('refuses an unknown value before the API, naming the case and the labels', async () => {
    await expect(
      invoke({ code: 'DEMO', cases: [{ title: 'A' }, { title: 'B', priority: 'urgent' }] }),
    ).rejects.toThrow(
      /cases\.1\.priority: "urgent" is not a value of this workspace\. Use one of: high, medium, low/,
    );
    expect(mockBulk).not.toHaveBeenCalled();
  });
});

describe('qase_case_bulk_create — validation', () => {
  it('rejects a missing `cases` argument', async () => {
    await expect(invoke({ code: 'DEMO' })).rejects.toThrow(/cases/i);
    expect(mockBulk).not.toHaveBeenCalled();
  });

  it('rejects an empty `cases` array', async () => {
    await expect(invoke({ code: 'DEMO', cases: [] })).rejects.toThrow(/cases/i);
    expect(mockBulk).not.toHaveBeenCalled();
  });

  it('rejects a case without a title', async () => {
    await expect(
      invoke({ code: 'DEMO', cases: [{ title: 'A' }, { priority: 'high' }] }),
    ).rejects.toThrow(/title/i);
    expect(mockBulk).not.toHaveBeenCalled();
  });

  it('accepts exactly 100 cases', async () => {
    const cases = Array.from({ length: 100 }, (_, i) => ({ title: `Case ${i + 1}` }));
    await invoke({ code: 'DEMO', cases });
    expect(sentCases()).toHaveLength(100);
  });

  it('rejects more than 100 cases without calling the API', async () => {
    const cases = Array.from({ length: 101 }, (_, i) => ({ title: `Case ${i + 1}` }));

    await expect(invoke({ code: 'DEMO', cases })).rejects.toThrow(/100/);
    expect(mockBulk).not.toHaveBeenCalled();
  });
});

describe('qase_case_bulk_create — errors', () => {
  it('surfaces API failures as tool errors', async () => {
    mockBulk.mockImplementation(() => {
      const error: any = new Error('Suite not found');
      error.isAxiosError = true;
      error.response = { status: 404, data: { errorMessage: 'Suite not found' } };
      return Promise.reject(error);
    });

    await expect(invoke({ code: 'DEMO', cases: [{ title: 'A', suite_id: 999 }] })).rejects.toThrow(
      /Suite not found/,
    );
  });
});

describe('qase_case_bulk_create — is_flaky', () => {
  // The bulk tool validates its arguments against the schema before sending, so
  // it is the path that proves both spellings are actually accepted, not just
  // normalised afterwards.
  it('normalises the label on every case', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', is_flaky: 'yes' },
        { title: 'B', is_flaky: 'no' },
      ],
    });

    expect(sentCases().map((c) => c.is_flaky)).toEqual([1, 0]);
  });

  it('accepts a boolean and sends the option id', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', is_flaky: true },
        { title: 'B', is_flaky: false },
      ],
    });

    expect(sentCases().map((c) => c.is_flaky)).toEqual([1, 0]);
  });
});

describe('qase_case_bulk_create — is_muted', () => {
  // The bulk case schema is TestCase.create plus id, so it carries is_muted as
  // a JSON boolean; the forms agents write for a boolean are read as one.
  it('sends is_muted as a boolean on every case', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', is_muted: true },
        { title: 'B', is_muted: 'false' },
        { title: 'C', is_muted: 'yes' },
        { title: 'D', is_muted: 0 },
      ],
    });

    expect(sentCases().map((c) => c.is_muted)).toEqual([true, false, true, false]);
  });

  it('leaves the field out of a case that does not give it', async () => {
    await invoke({
      code: 'DEMO',
      cases: [{ title: 'A', is_muted: true }, { title: 'B' }],
    });

    expect(sentCases()[0].is_muted).toBe(true);
    expect(sentCases()[1]).not.toHaveProperty('is_muted');
  });

  it('refuses a value that is not a boolean without calling the API', async () => {
    await expect(
      invoke({ code: 'DEMO', cases: [{ title: 'A', is_muted: 'maybe' }] }),
    ).rejects.toThrow(/is_muted/);
    expect(mockBulk).not.toHaveBeenCalled();
  });

  it('advertises is_muted as a boolean in the input schema', () => {
    const cases = toolRegistry.getTool('qase_case_bulk_create')!.inputSchema.properties!.cases as {
      items: { properties: Record<string, { type?: string }> };
    };
    expect(cases.items.properties.is_muted.type).toBe('boolean');
  });
});

describe('qase_case_bulk_create — parameters', () => {
  it('normalises parameters on every case in the batch', async () => {
    await invoke({
      code: 'DEMO',
      cases: [
        { title: 'A', parameters: [{ type: 'single', item: { title: 'os', values: ['mac'] } }] },
        { title: 'B' },
      ],
    });

    expect(sentCases()[0].parameters).toEqual([{ title: 'os', values: ['mac'] }]);
    expect(sentCases()[1]).not.toHaveProperty('parameters');
  });
});

// Seen in the logs (2026-12-09): the API names a required field only by its id.
describe('qase_case_bulk_create — required custom fields', () => {
  const required = (ids: number[]) =>
    Promise.reject({
      isAxiosError: true,
      message: 'Request failed',
      response: {
        status: 422,
        data: {
          message: 'This custom field is required',
          errors: Object.fromEntries(
            ids.map((id) => [`custom_field.${id}`, ['This custom field is required']]),
          ),
        },
      },
    });

  beforeEach(() => {
    mockGetCustomFields.mockReset().mockImplementation(() =>
      Promise.resolve({
        data: {
          result: {
            total: 2,
            entities: [
              { id: 49, title: 'Component' },
              { id: 50, title: 'Team' },
            ],
          },
        },
      }),
    );
  });

  it('names each required field by its title and says how to pass it', async () => {
    mockBulk.mockImplementation(() => required([49, 50]));

    const error = (await invoke({ code: 'DEMO', cases: [{ title: 'A' }] }).catch(
      (e: unknown) => e,
    )) as { message: string; suggestion?: string };

    expect(error.message).toMatch(/^Validation error/);
    expect(error.suggestion).toContain('"Component" (49), "Team" (50)');
    expect(error.suggestion).toContain('custom_field');
  });

  it('keeps the API error when the field titles cannot be read', async () => {
    mockBulk.mockImplementation(() => required([49]));
    mockGetCustomFields.mockImplementation(() => Promise.reject(new Error('down')));

    await expect(invoke({ code: 'DEMO', cases: [{ title: 'A' }] })).rejects.toThrow(
      /custom_field\.49/,
    );
  });
});
