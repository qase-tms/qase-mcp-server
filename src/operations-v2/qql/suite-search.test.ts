/**
 * QQL has no suite entity, but agents search suites with it (~40 failures a
 * day on the hosted server, 2026-12-02). Simple suite queries are answered
 * from the suites list instead of being sent to fail.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockSearch = jest.fn();
const mockGetSuite = jest.fn();
const mockGetSuites = jest.fn();
const mockGetCases = jest.fn();
jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    search: { search: mockSearch },
    suites: { getSuite: mockGetSuite, getSuites: mockGetSuites },
    cases: { getCases: mockGetCases },
  }),
}));

import './index.js';
import { toolRegistry } from '../../utils/registry.js';

const SUITES = [
  { id: 1, title: 'Login', parent_id: null },
  { id: 2, title: 'Login errors', parent_id: 1 },
  { id: 3, title: 'Checkout', parent_id: null },
];

const page = (entities: unknown[]) => ({
  data: { result: { filtered: entities.length, count: entities.length, entities } },
});

type Out = {
  structuredContent: { total: number; entities: Array<{ id: number }>; corrections?: string[] };
};
const search = (query: string, extra: Record<string, unknown> = {}) =>
  toolRegistry.getHandler('qql_search')!({ query, ...extra }) as Promise<Out>;

beforeEach(() => {
  mockSearch.mockReset();
  mockGetSuites
    .mockReset()
    .mockImplementation((_code: string, text?: string) =>
      Promise.resolve(
        page(SUITES.filter((s) => !text || s.title.toLowerCase().includes(text.toLowerCase()))),
      ),
    );
  mockGetSuite
    .mockReset()
    .mockImplementation((_code: string, id: number) =>
      Promise.resolve({ data: { result: SUITES.find((s) => s.id === id) } }),
    );
});

describe('qql_search — suites', () => {
  it('answers a title search from the suites list, without calling QQL', async () => {
    const r = await search('entity = "suite" and project = "P" and title ~ "login"');

    expect(mockSearch).not.toHaveBeenCalled();
    expect(mockGetSuites).toHaveBeenCalledWith('P', 'login', 100, 0);
    expect(r.structuredContent.entities.map((s) => s.id)).toEqual([1, 2]);
    expect(r.structuredContent.total).toBe(2);
    expect(r.structuredContent.corrections?.[0]).toMatch(/no suite entity/);
  });

  it('joins OR-ed titles and applies = exactly', async () => {
    const r = await search(
      'entity = "suite" and project = "P" and (title = "Login" or title ~ "check")',
    );
    expect(r.structuredContent.entities.map((s) => s.id)).toEqual([1, 3]);
  });

  it('filters by parent', async () => {
    const r = await search(
      'entity = "suite" and project = "P" and title ~ "login" and parent_id = 1',
    );
    expect(r.structuredContent.entities.map((s) => s.id)).toEqual([2]);
  });

  it('reads suites by id', async () => {
    const r = await search('entity = "suite" and project = "P" and id in (3, 1)');
    expect(mockGetSuite).toHaveBeenCalledTimes(2);
    expect(r.structuredContent.entities.map((s) => s.id)).toEqual([1, 3]);
  });

  it('pages the answer with limit and offset', async () => {
    const r = await search('entity = "suite" and project = "P" and title ~ "o"', {
      limit: 1,
      offset: 1,
    });
    expect(r.structuredContent.total).toBe(3);
    expect(r.structuredContent.entities.map((s) => s.id)).toEqual([2]);
  });

  it('sends a suite query it cannot read to the API as written', async () => {
    mockSearch.mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
    await search('entity = "suite" and project = "P" and description ~ "x"').catch(() => {});
    expect(mockSearch).toHaveBeenCalled();
  });
});

/**
 * A case has no suite id field, and a suite id resolves to a title only when
 * no other suite shares it. Agents filter by a list of suite ids
 * (`suiteId in (36, 325, …)`, ~15 failures a day on 3.5.4, 2026-12-04), so
 * the simple form is answered from the cases list, one request per suite.
 */
describe('qql_search — cases by suite id', () => {
  const CASES: Record<number, Array<{ id: number; title: string; suite_id: number }>> = {
    36: [
      { id: 5, title: 'a', suite_id: 36 },
      { id: 9, title: 'b', suite_id: 36 },
    ],
    325: [{ id: 7, title: 'c', suite_id: 325 }],
  };

  beforeEach(() => {
    mockGetCases.mockReset().mockImplementation((...args: unknown[]) => {
      const suite = Number(args[3]);
      const limit = args[13] as number;
      const offset = args[14] as number;
      const all = CASES[suite] ?? [];
      return Promise.resolve({
        data: { result: { filtered: all.length, entities: all.slice(offset, offset + limit) } },
      });
    });
  });

  it.each([
    'suiteId in (36, 325)',
    'suite_id in [36, 325]',
    'suite.id in (325, 36)',
    'suite in (36, 325)',
  ])('answers %s from the cases list, without calling QQL', async (clause) => {
    const r = await search(`entity = "case" and project = "P" and ${clause}`);

    expect(mockSearch).not.toHaveBeenCalled();
    expect(mockGetSuite).not.toHaveBeenCalled();
    expect(mockGetCases.mock.calls.map((c) => [c[0], c[3]])).toEqual(
      expect.arrayContaining([
        ['P', 36],
        ['P', 325],
      ]),
    );
    expect(r.structuredContent.total).toBe(3);
    expect(r.structuredContent.entities.map((c) => c.id)).toEqual([5, 7, 9]);
    expect(r.structuredContent.corrections?.[0]).toMatch(/suite_id/);
  });

  it('answers a single suite id', async () => {
    const r = await search('entity = "case" and project = "P" and suite_id = 36');
    expect(r.structuredContent.entities.map((c) => c.id)).toEqual([5, 9]);
  });

  it('pages the merged answer with limit and offset', async () => {
    const r = await search('entity = "case" and project = "P" and suiteId in (36, 325)', {
      limit: 1,
      offset: 1,
    });
    expect(r.structuredContent.total).toBe(3);
    expect(r.structuredContent.entities.map((c) => c.id)).toEqual([7]);
  });

  it('leaves a query with other conditions to QQL', async () => {
    mockSearch.mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
    await search(
      'entity = "case" and project = "P" and suiteId in (36, 325) and status = "Actual"',
    ).catch(() => {});
    expect(mockGetCases).not.toHaveBeenCalled();
  });

  it('leaves a list of more than 30 suites to QQL', async () => {
    mockSearch.mockResolvedValue({ data: { result: { total: 0, entities: [] } } });
    const ids = Array.from({ length: 31 }, (_, i) => i + 1).join(', ');
    await search(`entity = "case" and project = "P" and suiteId in (${ids})`).catch(() => {});
    expect(mockGetCases).not.toHaveBeenCalled();
  });
});
