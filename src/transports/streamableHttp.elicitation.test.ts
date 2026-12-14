/**
 * The destructive gate over streamable-http, end to end.
 *
 * WHAT CHANGED. The gate used to ask through `elicitation/create` on the live
 * session and wait inside the call for the answer. Serving is per-request now,
 * so there is no session to wait on: the handler RETURNS an input-required
 * result and reads the answer off the client's retry (multi-round-trip). The
 * property under test is unchanged and is the one that must never regress:
 * NOTHING IS DELETED WITHOUT AN EXPLICIT YES.
 *
 * These tests drive a real SDK client against a real listening app, because
 * the round trip is the mechanism — the client fulfils the embedded
 * elicitation through its own registered handler and retries the call with the
 * answer and the echoed `requestState`, all inside one `callTool()`.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { ElicitResult } from '@modelcontextprotocol/client';
import { setTestEnv } from '../utils/test-helpers.js';

setTestEnv();
process.env.QASE_OAUTH_ENABLED = 'false';

// The single Qase API call a successful qase_case_delete makes.
const deleteCase = jest.fn<(code: string, id: number) => Promise<unknown>>();
const grantAccess = jest.fn<(code: string, body: unknown) => Promise<unknown>>();

jest.mock('../client/index.js', () => ({
  getApiClient: () => ({ cases: { deleteCase }, projects: { grantAccessToProject: grantAccess } }),
  resetApiClient: () => {},
}));

let app: { _httpServer?: http.Server };
let baseUrl: URL;
const openClients: Client[] = [];

/**
 * Connect a client.
 *
 * `modern: true` negotiates the 2026-07-28 era, on which the server can ask
 * for confirmation; without it the client runs the plain 2025 sequence and is
 * served by the handler's stateless legacy leg, which cannot be asked at all.
 *
 * `answer` is what the human says when the prompt arrives: registered as the
 * client's own `elicitation/create` handler, which is what the multi-round-trip
 * driver dispatches the embedded request to before retrying the call.
 */
async function connect(
  modern: boolean,
  answer?: 'accept' | 'decline' | 'cancel',
  options: { autoFulfill?: boolean; headers?: Record<string, string> } = {},
): Promise<Client> {
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    {
      capabilities: { elicitation: {} },
      ...(modern ? { versionNegotiation: { mode: 'auto' as const } } : {}),
      ...(options.autoFulfill === false ? { inputRequired: { autoFulfill: false } } : {}),
    },
  );

  if (answer !== undefined) {
    client.setRequestHandler(
      'elicitation/create',
      (): ElicitResult => ({ action: answer, ...(answer === 'accept' && { content: {} }) }),
    );
  }

  await client.connect(
    new StreamableHTTPClientTransport(baseUrl, {
      requestInit: { headers: { Authorization: 'Bearer test-token', ...options.headers } },
    }),
  );
  openClients.push(client);
  return client;
}

type DeleteResult = {
  isError?: boolean;
  content?: Array<{ type: string; text: string }>;
  resultType?: string;
  inputRequests?: Record<string, { method: string; params: { message: string } }>;
  requestState?: string;
};

async function callDelete(client: Client, options = {}): Promise<DeleteResult> {
  return (await client.callTool(
    { name: 'qase_case_delete', arguments: { code: 'TEST', id: 1 } },
    options,
  )) as DeleteResult;
}

beforeAll(async () => {
  const { createServer } = await import('../server.js');
  const { setupStreamableHttpTransport } = await import('./streamableHttp.js');
  app = setupStreamableHttpTransport(createServer, {
    port: 0,
    host: '127.0.0.1',
    endpoint: '/mcp',
  }) as unknown as { _httpServer?: http.Server };

  const httpServer = app._httpServer!;
  if (!httpServer.listening) {
    await new Promise<void>((resolve) => httpServer.once('listening', () => resolve()));
  }
  const address = httpServer.address() as AddressInfo;
  baseUrl = new URL(`http://127.0.0.1:${address.port}/mcp`);
  // Real listener on a real port: under a loaded parallel run this does not
  // fit in Jest's 5s default.
}, 30000);

beforeEach(() => {
  grantAccess.mockReset();
  grantAccess.mockResolvedValue({ data: { status: true } });
  deleteCase.mockReset();
  deleteCase.mockResolvedValue({ data: { status: true, result: { id: 1 } } });
});

afterAll(async () => {
  await Promise.all(openClients.map((c) => c.close().catch(() => {})));
  const httpServer = app._httpServer;
  if (!httpServer) return;
  // Streamed responses can outlive the clients; drop the sockets so close()
  // does not wait on them.
  httpServer.closeAllConnections?.();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
}, 30000);

describe('the destructive gate on the 2026-07-28 era', () => {
  // (a) The first round asks. It does not delete, and it does not refuse
  // either — the answer is still outstanding. Manual mode (`autoFulfill:
  // false` + `allowInputRequired`) hands the raw result back instead of
  // driving the round trip, which is the only way to see the first round on
  // its own.
  it('answers the first round with a request for confirmation, having deleted nothing', async () => {
    const client = await connect(true, undefined, { autoFulfill: false });

    const result = await callDelete(client, { allowInputRequired: true });

    expect(deleteCase).not.toHaveBeenCalled();
    expect(result.resultType).toBe('input_required');
    expect(result.inputRequests?.confirm?.method).toBe('elicitation/create');
    expect(result.inputRequests?.confirm?.params.message).toContain('qase_case_delete');
    // The state that carries the confirmation across the round trip. It is
    // signed and bound to this caller; without it the retry has nothing to
    // match the answer against.
    expect(typeof result.requestState).toBe('string');
  });

  // (b) The confirmation reaches the user and comes back: the delete happens.
  it('performs the deletion once the user accepts', async () => {
    const client = await connect(true, 'accept');

    const result = await callDelete(client);

    expect(deleteCase).toHaveBeenCalledWith('TEST', 1);
    expect(result.isError).toBeFalsy();
  });

  // (c) The user says no: nothing is deleted, and the refusal says so in
  // words the agent can relay.
  it('deletes nothing when the user declines, and says why', async () => {
    const client = await connect(true, 'decline');

    const result = await callDelete(client);

    expect(deleteCase).not.toHaveBeenCalled();
    expect(result.content?.[0].text).toContain('declined');
    expect(result.content?.[0].text).toContain('Nothing was deleted');
  });

  // (d) The client drops the prompt. Nothing is deleted either way, but it
  // must not be reported as a refusal: a cancel can reach here without any
  // person having seen the prompt, and calling that "declined by the user"
  // tells somebody they answered a question they were never asked.
  it('deletes nothing when the client cancels the prompt, and does not call it a decline', async () => {
    const client = await connect(true, 'cancel');

    const result = await callDelete(client);
    const text = result.content?.[0].text as string;

    expect(deleteCase).not.toHaveBeenCalled();
    expect(text).toContain('cancelled the confirmation request');
    expect(text).toContain('Nothing was deleted');
    expect(text).not.toContain('declined');
  });
});

// (d) A client on the older revision cannot be asked on a stateless leg. The
// gate used to refuse outright, which left deletion broken in every such
// client; now it holds the call and hands back a token. Still nothing is
// deleted on the first call — only the same call repeated with the token goes
// through.
describe('the destructive gate for a 2025-era client', () => {
  it('holds the call and returns a confirm token instead of deleting', async () => {
    const client = await connect(false, 'accept');

    const result = (await callDelete(client)) as DeleteResult & {
      structuredContent?: { confirm_token?: string; confirmation_required?: boolean };
    };

    expect(deleteCase).not.toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(result.content?.[0].text).toContain('Ask the user');
    expect(result.structuredContent?.confirmation_required).toBe(true);
    expect(typeof result.structuredContent?.confirm_token).toBe('string');
  });

  it('deletes when the same call is repeated with the token', async () => {
    const client = await connect(false, 'accept');
    const held = (await callDelete(client)) as { structuredContent?: { confirm_token?: string } };

    const result = (await client.callTool({
      name: 'qase_case_delete',
      arguments: { code: 'TEST', id: 1, confirm_token: held.structuredContent?.confirm_token },
    })) as DeleteResult;

    expect(result.isError).toBeFalsy();
    expect(deleteCase).toHaveBeenCalledTimes(1);
    expect(deleteCase).toHaveBeenCalledWith('TEST', 1);
  });

  it('records the held call and the confirmed one under their own outcomes', async () => {
    const { getMetrics } = await import('../cache/index.js');
    const outcome = (o: string) =>
      getMetrics().getCounter('qase_mcp_tool_calls_total', {
        tool: 'qase_case_delete',
        // A 2025-era client sends no name; the label comes from the User-Agent
        // of the request, which Node's fetch sets to `node`.
        client: 'ua-node',
        outcome: o,
      });
    const before = { held: outcome('confirm_token_issued'), ok: outcome('ok') };

    const client = await connect(false, 'accept');
    const held = (await callDelete(client)) as { structuredContent?: { confirm_token?: string } };
    await client.callTool({
      name: 'qase_case_delete',
      arguments: { code: 'TEST', id: 1, confirm_token: held.structuredContent?.confirm_token },
    });

    expect(outcome('confirm_token_issued')).toBe(before.held + 1);
    expect(outcome('ok')).toBe(before.ok + 1);
  });

  // The reason a call failed is a label of its own, so the dashboard needs no log parsing.
  it('counts a failed call by tool and error kind', async () => {
    const { getMetrics } = await import('../cache/index.js');
    deleteCase.mockImplementation(() => {
      const error: any = new Error('Request failed with status code 404');
      error.isAxiosError = true;
      error.response = { status: 404, data: { errorMessage: 'Test case not found' } };
      return Promise.reject(error);
    });
    const client = await connect(true, 'accept');

    const result = await callDelete(client);

    expect(result.isError).toBe(true);
    expect(
      getMetrics().getCounter('qase_mcp_tool_errors_total', {
        tool: 'qase_case_delete',
        kind: 'not_found',
      }),
    ).toBeGreaterThanOrEqual(1);
  });

  // The name comes off the wire: an unregistered one must not mint a series.
  it('counts an unknown tool under one shared label', async () => {
    const { getMetrics } = await import('../cache/index.js');
    const client = await connect(false);
    await client.callTool({ name: 'no_such_tool_xyz', arguments: {} }).catch(() => {});

    const text = getMetrics().renderPrometheus();
    expect(text).not.toContain('no_such_tool_xyz');
    expect(text).toMatch(
      /qase_mcp_tool_calls_total\{[^}]*outcome="unknown_tool"[^}]*tool="unknown"/,
    );
  });

  it('refuses the token for a different case', async () => {
    const client = await connect(false, 'accept');
    const held = (await callDelete(client)) as { structuredContent?: { confirm_token?: string } };

    const result = (await client.callTool({
      name: 'qase_case_delete',
      arguments: { code: 'TEST', id: 2, confirm_token: held.structuredContent?.confirm_token },
    })) as DeleteResult;

    expect(deleteCase).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content?.[0].text).toContain('does not match this call');
  });

  it('answers immediately, without waiting on a prompt timeout', async () => {
    const client = await connect(false, 'accept');

    const started = Date.now();
    await callDelete(client);

    expect(Date.now() - started).toBeLessThan(1000);
  });
});

// Granting access deletes nothing, but it opens a project to someone new, so a
// person has to say yes to each grant.
describe('the confirmation gate on granting project access', () => {
  async function callGrant(client: Client, options = {}): Promise<DeleteResult> {
    return (await client.callTool(
      { name: 'qase_project_access_grant', arguments: { code: 'TEST', member_id: 7 } },
      options,
    )) as DeleteResult;
  }

  it('asks first, in words about access rather than deletion', async () => {
    const client = await connect(true, undefined, { autoFulfill: false });

    const result = await callGrant(client, { allowInputRequired: true });

    expect(grantAccess).not.toHaveBeenCalled();
    expect(result.resultType).toBe('input_required');
    const message = result.inputRequests?.confirm?.params.message ?? '';
    expect(message).toContain('qase_project_access_grant');
    expect(message).toMatch(/access/i);
    expect(message).not.toMatch(/delet/i);
  });

  it('grants once the user accepts', async () => {
    const client = await connect(true, 'accept');

    const result = await callGrant(client);

    expect(grantAccess).toHaveBeenCalledWith('TEST', { member_id: 7 });
    expect(result.isError).toBeFalsy();
  });

  it('grants nothing when the user declines, and does not talk about deleting', async () => {
    const client = await connect(true, 'decline');

    const result = await callGrant(client);

    expect(grantAccess).not.toHaveBeenCalled();
    expect(result.content?.[0].text).toContain('declined');
    expect(result.content?.[0].text).not.toMatch(/delet/i);
  });

  it('refuses a client that cannot ask, without a token the model could spend', async () => {
    const client = await connect(false);

    const result = await callGrant(client);

    expect(grantAccess).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain('confirm_token');
    expect(result.content?.[0].text).not.toMatch(/delet/i);
  });
});

describe('what a client sends besides the call', () => {
  it('logs the names of its _meta fields and extra headers, never their values', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const client = await connect(true, 'accept', { headers: { 'X-Client-Model': 'model-x1' } });
      await client.callTool({
        name: 'qase_case_delete',
        arguments: { code: 'TEST', id: 1 },
        _meta: { 'vendor/model': 'model-y2' },
      });

      const line = log.mock.calls
        .map((c) => String(c[0]))
        .filter((l) => l.startsWith('{"evt":"tool_call"'))
        .map((l) => JSON.parse(l))
        .at(-1);
      expect(line.meta).toContain('vendor/model');
      expect(line.hdr).toContain('x-client-model');
      expect(line.hdr).not.toContain('authorization');
      expect(JSON.stringify(line)).not.toMatch(/model-x1|model-y2|test-token/);
    } finally {
      log.mockRestore();
    }
  });
});
