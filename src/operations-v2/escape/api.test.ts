/**
 * Tests for the qase_api escape hatch.
 *
 * The tool is annotated destructiveHint: false, because most calls through it
 * are reads and requiring confirmation for a GET would be absurd. That leaves
 * DELETE unguarded — and a DELETE here can remove an entire project — so the
 * handler asks for confirmation itself, based on the method actually used.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConfirm =
  jest.fn<
    (
      ...args: unknown[]
    ) => Promise<{ allowed: true } | { allowed: false; reason: 'declined' | 'unsupported' }>
  >();

jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({ request: mockRequest }),
}));

jest.mock('../../utils/server-context.js', () => {
  const actual = jest.requireActual('../../utils/server-context.js') as Record<string, unknown>;
  return { ...actual, confirmDestructiveAction: mockConfirm };
});

import './api.js';
import { toolRegistry } from '../../utils/registry.js';
import { ToolExecutionError } from '../../utils/errors.js';
import { callRecordStorage, type CallRecord } from '../../utils/tool-telemetry.js';

function invoke(args: Record<string, unknown>) {
  return toolRegistry.getHandler('qase_api')!(args);
}

beforeEach(() => {
  mockRequest.mockReset().mockResolvedValue({ data: { status: true } });
  mockConfirm.mockReset().mockResolvedValue({ allowed: true });
});

describe('reads and writes that are not deletions', () => {
  it('does not ask for confirmation on a GET', async () => {
    await invoke({ method: 'GET', path: '/v1/project' });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRequest).toHaveBeenCalled();
  });

  it('does not ask for confirmation on a POST', async () => {
    await invoke({ method: 'POST', path: '/v1/project', body: { title: 'X', code: 'X' } });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRequest).toHaveBeenCalled();
  });
});

describe('a call without a method', () => {
  // The schema's default is not applied at runtime: tools/call hands raw arguments over.
  it('is a GET, for the API and for the telemetry label', async () => {
    const record: CallRecord = { tool: 'qase_api' };
    await callRecordStorage.run(record, () => invoke({ path: '/v1/case/DEMO' }));

    expect(record.api).toEqual({ method: 'GET', route: '/v1/case/{code}' });
    expect(mockRequest).toHaveBeenCalledWith(
      '/v1/case/DEMO',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('paths that could leave the Qase host', () => {
  // tools/call hands a handler the client's arguments without parsing them
  // against the advertised schema, so these have to be refused by the handler
  // itself — a client that skips validation would otherwise pass them straight
  // through, and every request carries the Qase credential.
  const hostile = [
    ['userinfo prefix', '@evil.example/v1/project'],
    ['protocol-relative', '//evil.example/v1/project'],
    ['protocol-relative, backslashes', '\\\\evil.example/v1/project'],
    ['absolute URL', 'https://evil.example/v1/project'],
    ['no leading slash', 'v1/project'],
    ['outside the v1 API', '/internal/admin'],
  ] satisfies Array<[string, string]>;

  it.each(hostile)('refuses a %s without calling the API', async (_label, path) => {
    await expect(invoke({ method: 'GET', path })).rejects.toBeInstanceOf(ToolExecutionError);

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('refuses a bad path before asking for confirmation on a DELETE', async () => {
    await expect(
      invoke({ method: 'DELETE', path: '@evil.example/v1/project/DEMO' }),
    ).rejects.toBeInstanceOf(ToolExecutionError);

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('still accepts an endpoint path with a query string', async () => {
    await invoke({ method: 'GET', path: '/v1/result/DEMO?filters[run]=1' });

    expect(mockRequest).toHaveBeenCalled();
  });

  // The prefix rule is about the shape of the path, not about which API version
  // the endpoint belongs to: this tool is the way to reach endpoints no dedicated
  // tool covers, so pinning it to v1 would refuse a later version for no security
  // gain. A version segment is still required, because that is what stops a path
  // from opening an authority component.
  it.each([
    ['v2', '/v2/DEMO/result'],
    ['v3', '/v3/project'],
  ] satisfies Array<[string, string]>)('accepts an endpoint on API %s', async (_label, path) => {
    await invoke({ method: 'GET', path });

    expect(mockRequest).toHaveBeenCalledWith(path, expect.anything());
  });

  it('still refuses a versioned-looking path that names another host', async () => {
    await expect(invoke({ method: 'GET', path: '//evil.example/v2/x' })).rejects.toBeInstanceOf(
      ToolExecutionError,
    );

    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('a method that is not upper case', () => {
  // axios sends `delete` as DELETE, so the gate has to see the method the request will use.
  it.each(['delete', 'Delete'])('treats %s as a DELETE and asks for confirmation', async (method) => {
    await invoke({ method, path: '/v1/project/DEMO' });

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith(
      '/v1/project/DEMO',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('does not delete a lower-case DELETE the user declined', async () => {
    mockConfirm.mockResolvedValue({ allowed: false, reason: 'declined' });

    await invoke({ method: 'delete', path: '/v1/suite/DEMO/1' });

    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('sends a lower-case get as a GET without asking', async () => {
    await invoke({ method: 'get', path: '/v1/project' });

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockRequest).toHaveBeenCalledWith('/v1/project', expect.objectContaining({ method: 'GET' }));
  });

  it.each([['PURGE'], [' DELETE '], [42]])(
    'refuses %p before asking or calling the API',
    async (method) => {
      await expect(invoke({ method, path: '/v1/project/DEMO' })).rejects.toThrow(ToolExecutionError);

      expect(mockConfirm).not.toHaveBeenCalled();
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );
});

describe('DELETE', () => {
  it('asks for confirmation before deleting, naming the path', async () => {
    await invoke({ method: 'DELETE', path: '/v1/project/DEMO' });

    expect(mockConfirm).toHaveBeenCalledTimes(1);
    const [toolName, args] = mockConfirm.mock.calls[0] as unknown as [string, unknown];
    expect(toolName).toBe('qase_api');
    expect(JSON.stringify(args)).toContain('/v1/project/DEMO');
  });

  // The confirmation is pinned to the arguments it was shown, so everything
  // that decides which records go has to be among them. On this tool a filter
  // in `query` or a list of ids in `body` selects the records just as much as
  // the path does — leaving them out would let one confirmed DELETE be
  // replayed against a different set.
  it('confirms the query and body too, not just the path', async () => {
    await invoke({
      method: 'DELETE',
      path: '/v1/result/DEMO',
      query: { 'filters[run]': '7' },
      body: { ids: [1, 2] },
    });

    const [, args] = mockConfirm.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(args.query).toEqual({ 'filters[run]': '7' });
    expect(args.body).toEqual({ ids: [1, 2] });
  });

  it('makes the request once confirmed', async () => {
    await invoke({ method: 'DELETE', path: '/v1/project/DEMO' });

    expect(mockRequest).toHaveBeenCalled();
  });

  it('does not touch the API when the user declines, and does not call it a failure', async () => {
    mockConfirm.mockResolvedValue({ allowed: false, reason: 'declined' });

    const result = (await invoke({ method: 'DELETE', path: '/v1/project/DEMO' })) as {
      cancelled?: boolean;
      message?: string;
    };

    expect(mockRequest).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(true);
    expect(result.message).toContain('declined');
  });

  // Throwing is what earns `isError: true` from the tools/call handler; a
  // returned object would be serialised as an ordinary successful result.
  it('throws instead of deleting when the client cannot be asked', async () => {
    mockConfirm.mockResolvedValue({ allowed: false, reason: 'unsupported' });

    // What is asserted has not changed — the refusal is thrown and explains
    // itself — but it names BOTH ways a client can become askable, the
    // protocol revision and the elicitation capability. Measured on the wire,
    // Claude Desktop has neither, and a message naming only the revision sent
    // people hunting for a new client when a capability would have done.
    await expect(invoke({ method: 'DELETE', path: '/v1/project/DEMO' })).rejects.toThrow(
      /speaks MCP 2025-11-25 and does not support elicitation/,
    );
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('throws a ToolExecutionError, the class the handler turns into isError', async () => {
    mockConfirm.mockResolvedValue({ allowed: false, reason: 'unsupported' });

    await expect(invoke({ method: 'DELETE', path: '/v1/project/DEMO' })).rejects.toBeInstanceOf(
      ToolExecutionError,
    );
  });
});
