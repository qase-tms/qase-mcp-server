/**
 * Stage two of retiring qase_api, qase_review_list and the nine upserts (4.0.0):
 * the tools stay listed, but a call reaches no API and answers with the call
 * to make instead, driven here through the real server.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { setTestEnv } from './utils/test-helpers.js';

setTestEnv();

const getApiClient = jest.fn(() => {
  throw new Error('a removed tool must not reach the API');
});
jest.mock('./client/index.js', () => {
  const actual = jest.requireActual('./client/index.js') as Record<string, unknown>;
  return { ...actual, getApiClient };
});

import { setupStreamableHttpTransport } from './transports/streamableHttp.js';
import { createServer } from './server.js';

const previousOAuth = process.env.QASE_OAUTH_ENABLED;
let app: ReturnType<typeof setupStreamableHttpTransport>;
let client: Client;

beforeAll(async () => {
  process.env.QASE_OAUTH_ENABLED = 'false';
  app = setupStreamableHttpTransport(createServer, {
    port: 0,
    host: '127.0.0.1',
    endpoint: '/mcp',
  });
  const httpServer = (app as unknown as { _httpServer: http.Server })._httpServer;
  if (!httpServer.listening) {
    await new Promise<void>((resolve) => httpServer.once('listening', () => resolve()));
  }
  const url = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  client = new Client({ name: 't', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: 'Bearer test-token' } },
    }),
  );
}, 30000);

afterAll(async () => {
  await client.close().catch(() => {});
  const httpServer = (app as unknown as { _httpServer?: http.Server })._httpServer;
  if (httpServer) {
    httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
  if (previousOAuth === undefined) delete process.env.QASE_OAUTH_ENABLED;
  else process.env.QASE_OAUTH_ENABLED = previousOAuth;
}, 30000);

let logged: string[];
beforeEach(() => {
  getApiClient.mockClear();
  logged = [];
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});

const callLog = () =>
  logged
    .filter((l) => l.startsWith('{"evt":"tool_call"'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('a removed tool on the wire', () => {
  it('answers an upsert with the update call to make, without touching the API', async () => {
    const result = await client.callTool({
      name: 'qase_case_upsert',
      arguments: { code: 'DEMO', id: 7, title: 'New title' },
    });

    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toBe(
      'qase_case_upsert was removed in 4.0.0 and did nothing. Call instead: ' +
        'qase_case_update {"code":"DEMO","id":7} with the fields to change (title)',
    );
    expect(getApiClient).not.toHaveBeenCalled();
  });

  it('answers qase_api with the dedicated tool for the route', async () => {
    const result = await client.callTool({
      name: 'qase_api',
      arguments: { method: 'DELETE', path: '/v1/defect/DEMO/3' },
    });

    expect(result.isError).toBe(true);
    expect((result.content as Array<{ text: string }>)[0].text).toContain(
      'Call instead: qase_defect_delete {"code":"DEMO","id":3}',
    );
    expect(result._meta).toMatchObject({
      'io.qase/deprecated': {
        removed: true,
        replaced_by: ['qase_list', 'qase_get'],
        hint: 'qase_defect_delete {"code":"DEMO","id":3}',
      },
    });
    expect(getApiClient).not.toHaveBeenCalled();
  });

  it('is logged as removed, not as a tool error', async () => {
    await client.callTool({ name: 'qase_review_list', arguments: { code: 'DEMO' } });

    expect(callLog()).toEqual([
      expect.objectContaining({ tool: 'qase_review_list', outcome: 'removed' }),
    ]);
    expect(logged.some((l) => l.includes('execution error'))).toBe(false);
  });

  it('stays in the tool list, read-only and titled removed', async () => {
    const { tools } = await client.listTools();
    const upsert = tools.find((t) => t.name === 'qase_suite_upsert')!;

    expect(upsert.title).toBe('Create or update suite (removed)');
    expect(upsert.description).toMatch(
      /^REMOVED in 4\.0\.0 — calling it changes nothing\. Use qase_suite_create or qase_suite_update\./,
    );
    expect(upsert.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});
