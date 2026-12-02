/**
 * Tests for qase_project_context — coverage reporting and full pagination.
 *
 * The tool fetches the first 100 entities of each collection by default. A
 * project larger than that used to be truncated silently, leaving the consumer
 * unable to tell a partial list from a complete one.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockGetProject = jest.fn();
const mockGetSuites = jest.fn();
const mockGetMilestones = jest.fn();
const mockGetEnvironments = jest.fn();
const mockGetCustomFields = jest.fn();
const mockGetCustomFieldsV1 = jest.fn();
const mockGetUsers = jest.fn();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    projects: { getProject: mockGetProject },
    suites: { getSuites: mockGetSuites },
    milestones: { getMilestones: mockGetMilestones },
    environment: { getEnvironments: mockGetEnvironments },
    customFieldsV2: { getCustomFieldsV2: mockGetCustomFields },
    customFields: { getCustomFields: mockGetCustomFieldsV1 },
    users: { getUsers: mockGetUsers },
  }),
}));

// In-memory cache stub — the real one would serve a stale entry across tests.
const cacheStore = new Map<string, unknown>();
jest.mock('../../cache/index.js', () => ({
  getCache: async () => ({
    get: async (k: string) => cacheStore.get(k),
    set: async (k: string, v: unknown) => {
      cacheStore.set(k, v);
    },
  }),
  buildCacheKey: (parts: Record<string, string>) => JSON.stringify(parts),
  hashToken: () => 'test-tenant',
}));

import './project-context.js';
import { toolRegistry } from '../../utils/registry.js';

/** A list response holding `count` synthetic entities out of `total`. */
function listPage(total: number, count: number, offset = 0) {
  const entities = Array.from({ length: count }, (_, i) => ({
    id: offset + i + 1,
    title: `Entity ${offset + i + 1}`,
  }));
  return Promise.resolve({ data: { status: true, result: { total, entities } } });
}

/** An endpoint serving `total` entities across pages of 100. */
function paged(total: number) {
  return (...args: unknown[]) => {
    // Suites/milestones: (code, search, limit, offset). Users: (limit, offset).
    const nums = args.filter((a): a is number => typeof a === 'number');
    const [limit, offset] = [nums[0] ?? 100, nums[1] ?? 0];
    return listPage(total, Math.max(0, Math.min(limit, total - offset)), offset);
  };
}

function invoke(args: Record<string, unknown>) {
  const handler = toolRegistry.getHandler('qase_project_context')!;
  return handler(args);
}

/** The structured payload richResult carries alongside the summary blocks. */
function structured(result: any) {
  return result.structuredContent ?? result;
}

function summaryText(result: any): string {
  return result.content.map((b: any) => b.text).join('\n');
}

beforeEach(() => {
  jest.clearAllMocks();
  cacheStore.clear();

  mockGetProject.mockReturnValue(
    Promise.resolve({ data: { status: true, result: { title: 'Dev Experience' } } }),
  );
  // Small collections that fit in a single page.
  mockGetSuites.mockImplementation(paged(3));
  mockGetMilestones.mockImplementation(paged(2));
  mockGetEnvironments.mockImplementation(paged(1));
  mockGetCustomFields.mockImplementation(paged(0));
  mockGetUsers.mockImplementation(paged(4));
});

describe('qase_project_context — coverage reporting', () => {
  it('reports every collection as complete when it fits in one page', async () => {
    const result = structured(await invoke({ code: 'DEMO' }));

    expect(result.coverage.suites).toEqual({ total: 3, loaded: 3, truncated: false });
    expect(result.coverage.users).toEqual({ total: 4, loaded: 4, truncated: false });
    expect(Object.values(result.coverage).every((c: any) => c.truncated === false)).toBe(true);
  });

  it('flags truncation instead of silently dropping entities', async () => {
    mockGetSuites.mockImplementation(paged(2711));

    const result = await invoke({ code: 'DEVX' });

    expect(structured(result).coverage.suites).toEqual({
      total: 2711,
      loaded: 100,
      truncated: true,
    });
  });

  it('states the truncation in the human-readable summary', async () => {
    mockGetSuites.mockImplementation(paged(2711));

    const summary = summaryText(await invoke({ code: 'DEVX' }));

    // The real total must be visible, not just the 100 that were loaded.
    expect(summary).toContain('100 of 2711');
    expect(summary).toContain('truncated');
    expect(summary).toContain('full: true');
  });

  it('does not describe loaded suites as the project total when truncated', async () => {
    mockGetSuites.mockImplementation(paged(2711));

    const summary = summaryText(await invoke({ code: 'DEVX' }));

    // Regression guard: the header used to read "N of 100 total", presenting a
    // 3.7% slice as the whole project.
    expect(summary).not.toContain('of 100 total');
    expect(summary).toContain('2711 in project');
  });

  it('falls back to the loaded count when the API omits total', async () => {
    mockGetSuites.mockReturnValue(
      Promise.resolve({ data: { status: true, result: { entities: [{ id: 1 }] } } }),
    );

    const result = structured(await invoke({ code: 'DEMO' }));

    expect(result.coverage.suites).toEqual({ total: 1, loaded: 1, truncated: false });
  });

  it('marks a failed collection as failed, not empty, and keeps the rest', async () => {
    mockGetSuites.mockReturnValue(Promise.reject(new Error('boom')));

    const result = await invoke({ code: 'DEMO' });
    const data = structured(result);

    expect(data.coverage.suites).toEqual({ total: 0, loaded: 0, truncated: false, failed: true });
    expect(data.coverage.users.loaded).toBe(4);
    expect(summaryText(result)).toContain('Could not load:** suites');
  });

  it('does not cache a context with a failed collection', async () => {
    mockGetSuites.mockReturnValueOnce(Promise.reject(new Error('boom')));

    await invoke({ code: 'DEMO' });
    expect(cacheStore.size).toBe(0);

    const retried = structured(await invoke({ code: 'DEMO' }));
    expect(retried.coverage.suites.failed).toBeUndefined();
    expect(retried.coverage.suites.loaded).toBe(3);
  });
});

// The project itself is what the context is about. A rejected token, a project
// the caller cannot see, a mistyped code: each used to come back as a
// successful, empty project and was cached for five minutes.
describe('qase_project_context — when the project cannot be read', () => {
  const apiError = (status: number, message: string) =>
    Promise.reject(
      Object.assign(new Error(`Request failed with status code ${status}`), {
        isAxiosError: true,
        response: { status, data: { status: false, errorMessage: message } },
      }),
    );

  it('fails on a rejected token instead of returning an empty project', async () => {
    for (const m of [mockGetProject, mockGetSuites, mockGetMilestones, mockGetUsers]) {
      m.mockReturnValue(apiError(401, 'Unauthenticated.'));
    }

    await expect(invoke({ code: 'DEMO' })).rejects.toThrow(/401|auth/i);
    expect(cacheStore.size).toBe(0);
  });

  it('fails on a project that does not exist', async () => {
    mockGetProject.mockReturnValue(apiError(404, 'Project not found'));

    await expect(invoke({ code: 'NOPE' })).rejects.toThrow(/404|not found/i);
    expect(cacheStore.size).toBe(0);
  });
});

describe('qase_project_context — full pagination', () => {
  it('fetches one page per collection by default', async () => {
    mockGetSuites.mockImplementation(paged(2711));

    await invoke({ code: 'DEVX' });

    expect(mockGetSuites).toHaveBeenCalledTimes(1);
    expect(mockGetSuites).toHaveBeenCalledWith('DEVX', undefined, 100, 0);
  });

  it('pages through everything when full is set', async () => {
    mockGetSuites.mockImplementation(paged(250));

    const result = structured(await invoke({ code: 'DEVX', full: true }));

    expect(mockGetSuites).toHaveBeenCalledTimes(3); // 100 + 100 + 50
    expect(result.coverage.suites).toEqual({ total: 250, loaded: 250, truncated: false });
    expect(result.suites.entities).toHaveLength(250);
  });

  it('advances the offset on each page', async () => {
    mockGetSuites.mockImplementation(paged(250));

    await invoke({ code: 'DEVX', full: true });

    const offsets = mockGetSuites.mock.calls.map((c) => c[3]);
    expect(offsets).toEqual([0, 100, 200]);
  });

  it('stops instead of looping when a page comes back empty', async () => {
    // Claims 5000 entities but serves nothing after the first page.
    mockGetSuites.mockImplementation((...args: unknown[]) => {
      const offset = args[3] as number;
      return offset === 0 ? listPage(5000, 100) : listPage(5000, 0, offset);
    });

    const result = structured(await invoke({ code: 'DEVX', full: true }));

    expect(mockGetSuites).toHaveBeenCalledTimes(2);
    // The unmet total stays visible rather than being reported as complete.
    expect(result.coverage.suites).toEqual({ total: 5000, loaded: 100, truncated: true });
  });

  it('caches full and partial responses separately', async () => {
    mockGetSuites.mockImplementation(paged(250));

    const partial = structured(await invoke({ code: 'DEVX' }));
    expect(partial.coverage.suites.loaded).toBe(100);

    // Must not be served the cached partial entry.
    const complete = structured(await invoke({ code: 'DEVX', full: true }));
    expect(complete.coverage.suites.loaded).toBe(250);
  });

  it('passes an explicit limit to getUsers, which previously had none', async () => {
    await invoke({ code: 'DEMO' });

    expect(mockGetUsers).toHaveBeenCalledWith(100, 0);
  });
});

describe('qase_project_context — custom fields', () => {
  const fieldsResponse = (total: number, entities: unknown[]) => () =>
    Promise.resolve({ data: { status: true, result: { total, entities } } });

  it('keeps only fields that apply to the project', async () => {
    // The endpoint lists the whole workspace; a field scoped to another project
    // would invite the model to set it here and get rejected.
    mockGetCustomFields.mockImplementation(
      fieldsResponse(3, [
        { id: 1, title: 'Everywhere', is_enabled_for_all_projects: true, projects_codes: [] },
        { id: 2, title: 'Here', is_enabled_for_all_projects: false, projects_codes: ['DEMO'] },
        { id: 3, title: 'Elsewhere', is_enabled_for_all_projects: false, projects_codes: ['WEB'] },
      ]),
    );

    const result = structured(await invoke({ code: 'DEMO' }));

    expect(result.custom_fields.entities.map((f: any) => f.id)).toEqual([1, 2]);
    expect(result.coverage.custom_fields).toEqual({ total: 2, loaded: 2, truncated: false });
  });

  it('still reports truncation when the workspace list was cut short', async () => {
    mockGetCustomFields.mockImplementation(
      fieldsResponse(250, [
        { id: 1, title: 'Here', is_enabled_for_all_projects: false, projects_codes: ['DEMO'] },
      ]),
    );

    const result = structured(await invoke({ code: 'DEMO' }));

    expect(result.coverage.custom_fields.truncated).toBe(true);
  });
});

describe('qase_project_context — custom fields through API v2', () => {
  it('falls back to v1 when /v2 is missing', async () => {
    mockGetCustomFields.mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error('404'), {
          isAxiosError: true,
          response: {
            status: 404,
            data: { message: 'The route api/v2/custom_field could not be found.' },
          },
        }),
      ),
    );
    mockGetCustomFieldsV1.mockImplementation(() =>
      Promise.resolve({
        data: {
          status: true,
          result: {
            total: 1,
            entities: [{ id: 9, title: 'V1', is_enabled_for_all_projects: true }],
          },
        },
      }),
    );

    const result = structured(await invoke({ code: 'DEMO' }));

    expect(result.custom_fields.entities.map((f: any) => f.id)).toEqual([9]);
  });
});
