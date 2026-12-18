/**
 * Tests for qase_get — entity fetching with `include` support.
 *
 * Linked external issues are only returned by the Qase API when the request
 * asks for them via `include`, so qase_get requests them by default for cases
 * and runs.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockGetCase = jest.fn();
const mockGetRun = jest.fn();
const mockGetSuite = jest.fn();
const mockGetSharedParameter = jest.fn();
const mockGetCustomFieldV2 = jest.fn();
const mockGetCustomFieldV1 = jest.fn();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({
    cases: { getCase: mockGetCase },
    runs: { getRun: mockGetRun },
    suites: { getSuite: mockGetSuite },
    sharedParameters: { getSharedParameter: mockGetSharedParameter },
    customFieldsV2: { getCustomFieldV2: mockGetCustomFieldV2 },
    customFields: { getCustomField: mockGetCustomFieldV1 },
  }),
}));

import './get.js';
import { toolRegistry } from '../../utils/registry.js';

const ok = (result: unknown) => () => Promise.resolve({ data: { status: true, result } });

function invoke(args: Record<string, unknown>) {
  const handler = toolRegistry.getHandler('qase_get')!;
  return handler(args);
}

beforeEach(() => {
  mockGetCase.mockReset().mockImplementation(ok({ id: 1, external_issues: [] }));
  mockGetRun.mockReset().mockImplementation(ok({ id: 400, external_issue: null }));
  mockGetSuite.mockReset().mockImplementation(ok({ id: 5 }));
});

describe('qase_get — include parameter', () => {
  it('exposes an `include` field in its schema', () => {
    const tool = toolRegistry.getDefinitions().find((t) => t.name === 'qase_get');
    const props = (tool?.inputSchema as any)?.properties ?? {};
    expect(props.include).toBeDefined();
  });

  it('requests external_issues for a case by default', async () => {
    await invoke({ entity: 'case', code: 'DEMO', id: 1 });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues');
  });

  it('requests external_issue for a run by default', async () => {
    await invoke({ entity: 'run', code: 'DEMO', id: 400 });
    expect(mockGetRun).toHaveBeenCalledWith('DEMO', 400, 'external_issue');
  });

  it('returns the external issues in the result', async () => {
    mockGetCase.mockImplementation(ok({ id: 1, external_issues: [{ type: 'jira-cloud' }] }));
    const result = (await invoke({ entity: 'case', code: 'DEMO', id: 1 })) as any;
    expect(result.external_issues).toEqual([{ type: 'jira-cloud' }]);
  });

  it('uses an explicit include over the default', async () => {
    await invoke({ entity: 'case', code: 'DEMO', id: 1, include: 'external_issues,something' });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues,something');
  });

  it('does not send include for entities that do not support it', async () => {
    await invoke({ entity: 'suite', code: 'DEMO', id: 5 });
    expect(mockGetSuite).toHaveBeenCalledWith('DEMO', 5);
  });
});

describe('qase_get — include fallback', () => {
  it('retries without include when the default include is rejected', async () => {
    mockGetCase.mockImplementation((_code: string, _id: number, include?: string) => {
      if (include) {
        const error: any = new Error('Invalid include value');
        error.isAxiosError = true;
        error.response = { status: 400, data: { errorMessage: 'Invalid include value' } };
        return Promise.reject(error);
      }
      return Promise.resolve({ data: { status: true, result: { id: 1 } } });
    });

    const result = (await invoke({ entity: 'case', code: 'DEMO', id: 1 })) as any;

    expect(result).toEqual({ id: 1 });
    expect(mockGetCase).toHaveBeenNthCalledWith(1, 'DEMO', 1, 'external_issues');
    expect(mockGetCase).toHaveBeenNthCalledWith(2, 'DEMO', 1, undefined);
  });

  it('does not retry when the caller asked for include explicitly', async () => {
    mockGetCase.mockImplementation(() => {
      const error: any = new Error('Invalid include value');
      error.isAxiosError = true;
      error.response = { status: 400, data: { errorMessage: 'Invalid include value' } };
      return Promise.reject(error);
    });

    await expect(
      invoke({ entity: 'case', code: 'DEMO', id: 1, include: 'external_issues' }),
    ).rejects.toThrow(/Invalid include value/);

    expect(mockGetCase).toHaveBeenCalledTimes(1);
  });

  it('reports the original error when the case does not exist', async () => {
    mockGetCase.mockImplementation(() => {
      const error: any = new Error('Case not found');
      error.isAxiosError = true;
      error.response = { status: 404, data: { errorMessage: 'Case not found' } };
      return Promise.reject(error);
    });

    await expect(invoke({ entity: 'case', code: 'DEMO', id: 999 })).rejects.toThrow(
      /Case not found/,
    );
  });
});

const notFound = (message: string) => () => {
  const error: any = new Error(message);
  error.isAxiosError = true;
  error.response = { status: 404, data: { errorMessage: message } };
  return Promise.reject(error);
};

describe('qase_get — a record that is not there', () => {
  it('names the case and project and points to reading several at once', async () => {
    mockGetCase.mockReset().mockImplementation(notFound('TestCase not found'));
    const err = await invoke({ entity: 'case', code: 'DEMO', id: 999 }).catch((e) => e);
    expect(err.message).toMatch(/^Resource not found: case 999 in project DEMO/);
    expect(err.suggestion).toMatch(/qql_search/);
    expect(err.suggestion).toMatch(/id in \(/);
  });

  it('does not ask again without include when the record is missing', async () => {
    mockGetCase.mockReset().mockImplementation(notFound('TestCase not found'));
    await invoke({ entity: 'case', code: 'DEMO', id: 999 }).catch(() => undefined);
    expect(mockGetCase).toHaveBeenCalledTimes(1);
  });

  it('says the project is the missing part when the API says so', async () => {
    mockGetCase.mockReset().mockImplementation(notFound('Project not found'));
    const err = await invoke({ entity: 'case', code: 'NOPE', id: 1 }).catch((e) => e);
    expect(err.message).toMatch(/project NOPE/);
    expect(err.suggestion).toMatch(/qase_list \{entity: "project"\}/);
  });

  it('points to qase_list for an entity QQL cannot search', async () => {
    mockGetSuite.mockReset().mockImplementation(notFound('Suite not found'));
    const err = await invoke({ entity: 'suite', code: 'DEMO', id: 5 }).catch((e) => e);
    expect(err.message).toMatch(/suite 5 in project DEMO/);
    expect(err.suggestion).toMatch(/qase_list \{entity: "suite", code: "DEMO"\}/);
  });
});

describe('qase_get — workspace-wide records', () => {
  // Shared parameters belong to the workspace; the endpoint takes only the ID.
  it('reads a shared parameter without a project code', async () => {
    mockGetSharedParameter.mockReset().mockImplementation(ok({ id: 'u1' }));
    await invoke({ entity: 'shared_parameter', id: 'u1' });
    expect(mockGetSharedParameter).toHaveBeenCalledWith('u1');
  });
});

describe('qase_get — missing arguments', () => {
  it('shows how to pass the project code and where to find it', async () => {
    await expect(invoke({ entity: 'run', id: 400 })).rejects.toThrow(
      /Project code is required for entity type "run"/,
    );
    const error = await (invoke({ entity: 'run', id: 400 }) as Promise<unknown>).catch(
      (e: { toUserMessage(): string }) => e,
    );
    expect((error as { toUserMessage(): string }).toUserMessage()).toMatch(
      /code: "DEMO".*qase_list \{entity: "project"\}/s,
    );
    expect(mockGetRun).not.toHaveBeenCalled();
  });

  it('says id is required instead of the client library message', async () => {
    await expect(invoke({ entity: 'case', code: 'DEMO' })).rejects.toThrow(/^id is required/);
    expect(mockGetCase).not.toHaveBeenCalled();
  });
});

describe('qase_get — custom fields through API v2', () => {
  it('reads a custom field through v2', async () => {
    mockGetCustomFieldV2.mockReset().mockImplementation(ok({ id: 1, value: [{ id: 3 }] }));
    const r: any = await invoke({ entity: 'custom_field', id: 1 });
    expect(mockGetCustomFieldV2).toHaveBeenCalledWith(1);
    expect(JSON.stringify(r)).toContain('"value":[{"id":3}]');
  });

  it('falls back to v1 when /v2 is missing', async () => {
    mockGetCustomFieldV2.mockReset().mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error('404'), {
          isAxiosError: true,
          response: {
            status: 404,
            data: { message: 'The route api/v2/custom_field/1 could not be found.' },
          },
        }),
      ),
    );
    mockGetCustomFieldV1.mockReset().mockImplementation(ok({ id: 1, value: '[]' }));
    await invoke({ entity: 'custom_field', id: 1 });
    expect(mockGetCustomFieldV1).toHaveBeenCalledWith(1);
  });
});

describe('qase_get — no entity', () => {
  it('lists the entities and names the keys it was given', async () => {
    const error = await (invoke({ code: 'DEMO', id: 4, kind: 'case' }) as Promise<unknown>).catch(
      (e: { toUserMessage(): string }) => e,
    );
    const text = (error as { toUserMessage(): string }).toUserMessage();
    expect(text).toMatch(/entity is required/);
    expect(text).toMatch(/case, suite, run/);
    expect(text).toMatch(/got: code, id, kind/);
  });
});

// Seen in the server logs (2026-12-04): agents send {type, project_code, id}.
describe('qase_get — argument aliases', () => {
  it('reads `type` as the entity and `project_code` as the code', async () => {
    await invoke({ type: 'case', project_code: 'DEMO', id: 1 });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues');
  });

  it('prefers the real names when both are given', async () => {
    await invoke({ entity: 'case', type: 'run', code: 'DEMO', project_code: 'OTHER', id: 1 });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues');
  });
});

describe('qase_get — forms agents send', () => {
  it('reads `hash` as the id', async () => {
    await invoke({ entity: 'case', code: 'DEMO', hash: 'abc123' });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 'abc123', 'external_issues');
  });

  it('prefers `id` over `hash`', async () => {
    await invoke({ entity: 'case', code: 'DEMO', id: 1, hash: 'abc123' });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues');
  });

  it.each([
    [['cases', 'external_issues'], 'cases,external_issue'],
    ['cases, external_issue', 'cases,external_issue'],
    ['external_issues', 'external_issue'],
    [' cases ,,cases', 'cases'],
  ])('sends run include %j as %s', async (include, sent) => {
    await invoke({ entity: 'run', code: 'DEMO', id: 400, include });
    expect(mockGetRun).toHaveBeenCalledWith('DEMO', 400, sent);
  });

  it('spells the issue link the case way on a case', async () => {
    await invoke({ entity: 'case', code: 'DEMO', id: 1, include: ['external_issue'] });
    expect(mockGetCase).toHaveBeenCalledWith('DEMO', 1, 'external_issues');
  });

  it('lists the values a run takes when the API refuses one', async () => {
    mockGetRun.mockImplementation(() => {
      const error: any = new Error('The selected include is invalid.');
      error.isAxiosError = true;
      error.response = { status: 400, data: { message: 'The selected include is invalid.' } };
      return Promise.reject(error);
    });
    const error = await (
      invoke({ entity: 'run', code: 'DEMO', id: 400, include: 'results' }) as Promise<unknown>
    ).catch((e: { toUserMessage(): string }) => e);
    expect((error as { toUserMessage(): string }).toUserMessage()).toMatch(
      /cases, defects, external_issue/,
    );
  });
});
