/**
 * The API v2 client is built beside v1 on the same axios instance, so every
 * v2 call carries the same host, credential and attribution as a v1 call.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTestEnv, clearTestEnv } from '../utils/test-helpers.js';

jest.mock('../utils/auth-context.js', () => ({
  requestTokenStorage: { getStore: jest.fn(() => undefined) },
  getEffectiveToken: jest.fn(() => process.env.QASE_API_TOKEN ?? 'test-token'),
}));

type Seen = { path: string; headers: http.IncomingHttpHeaders };
let server: http.Server;
let received: Seen[] = [];

jest.setTimeout(30000);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    received.push({ path: req.url ?? '', headers: req.headers });
    // A case id in the 4xx range answers with that status.
    const failing = /\/v1\/case\/DEMO\/(4\d\d)\b/.exec(req.url ?? '');
    if (failing) {
      res.writeHead(Number(failing[1]), { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: false, errorMessage: 'no' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: true, result: { entities: [], total: 0 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  setTestEnv();
  received = [];
  const { port } = server.address() as AddressInfo;
  process.env.QASE_API_DOMAIN = `127.0.0.1:${port}`;
  process.env.QASE_API_PROTOCOL = 'http';
});

afterEach(() => {
  clearTestEnv();
  jest.resetModules();
});

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlLXNpZ25hdHVyZQ';

describe('API v2 client', () => {
  it('sends v2 calls to /v2 on the configured host', async () => {
    const { getApiClient } = await import('./index.js');
    await getApiClient().customFieldsV2.getCustomFieldsV2();
    expect(received[0].path).toMatch(/^\/v2\/custom_field/);
  });

  it('sends the token header on v2 calls', async () => {
    const { getApiClient } = await import('./index.js');
    await getApiClient().customFieldsV2.getCustomFieldsV2();
    expect(received[0].headers.token).toBe(process.env.QASE_API_TOKEN);
  });

  it('sends a JWT as Bearer on v2 calls', async () => {
    process.env.QASE_API_TOKEN = JWT;
    const { getApiClient } = await import('./index.js');
    await getApiClient().customFieldsV2.getCustomFieldsV2();
    expect(received[0].headers.authorization).toBe(`Bearer ${JWT}`);
    expect(received[0].headers.token).toBeUndefined();
  });

  it('sends the MCP User-Agent on v2 calls', async () => {
    const { getApiClient } = await import('./index.js');
    await getApiClient().resultsV2.createResultV2('DEMO', 1, {
      title: 't',
      execution: { status: 'passed' },
    });
    expect(received[0].path).toBe('/v2/DEMO/run/1/result');
    expect(received[0].headers['user-agent']).toMatch(/^qase-mcp\//);
  });

  // Every Qase API request is counted by route and status, so backend failures
  // and slow endpoints show apart from the tool errors that wrap them.
  it('counts each Qase API request by method, route and status class', async () => {
    const { getMetrics, resetMetricsForTest } = await import('../cache/index.js');
    resetMetricsForTest();
    const { getApiClient } = await import('./index.js');
    await getApiClient().resultsV2.createResultV2('DEMO', 1, {
      title: 't',
      execution: { status: 'passed' },
    });

    const labels = {
      method: 'POST',
      route: '/v2/{code}/run/{id}/result',
      status_class: '2xx',
      status: '2xx',
    };
    expect(getMetrics().getCounter('qase_mcp_upstream_requests_total', labels)).toBe(1);
    expect(
      getMetrics().getCounter('qase_mcp_upstream_duration_seconds_count', {
        route: '/v2/{code}/run/{id}/result',
      }),
    ).toBe(1);
  });

  // The class alone hides whether a 4xx was a permission, a missing record or a limit.
  it.each([
    [403, '403'],
    [404, '404'],
    [418, '4xx'],
  ])('labels a %i answer with its status %s', async (code, status) => {
    const { getMetrics, resetMetricsForTest } = await import('../cache/index.js');
    resetMetricsForTest();
    const { getApiClient } = await import('./index.js');
    await getApiClient()
      .cases.getCase('DEMO', code)
      .catch(() => undefined);
    const labels = { method: 'GET', route: '/v1/case/{code}/{id}', status_class: '4xx', status };
    expect(getMetrics().getCounter('qase_mcp_upstream_requests_total', labels)).toBe(1);
  });
});
