import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { setupStreamableHttpTransport } from './transports/streamableHttp.js';
import { createServer } from './server.js';
import {
  isTracingEnabled,
  defaultResourceAttributes,
  isUntracedPath,
  startTracing,
} from './tracing.js';
import { setTestEnv } from './utils/test-helpers.js';

describe('tracing guard', () => {
  it('is off without OTEL_TRACES_EXPORTER', () => {
    expect(isTracingEnabled({})).toBe(false);
  });

  it('is off when the SDK is disabled', () => {
    expect(isTracingEnabled({ OTEL_TRACES_EXPORTER: 'otlp', OTEL_SDK_DISABLED: 'true' })).toBe(
      false,
    );
  });

  it('is on when an exporter is set', () => {
    expect(isTracingEnabled({ OTEL_TRACES_EXPORTER: 'otlp' })).toBe(true);
  });
});

describe('MCP spans', () => {
  const exporter = new InMemorySpanExporter();
  const previousOAuth = process.env.QASE_OAUTH_ENABLED;
  let app: ReturnType<typeof setupStreamableHttpTransport>;
  let client: Client;

  beforeAll(async () => {
    setTestEnv();
    process.env.QASE_OAUTH_ENABLED = 'false';
    trace.setGlobalTracerProvider(
      new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
    );
    app = setupStreamableHttpTransport(createServer, {
      port: 0,
      host: '127.0.0.1',
      endpoint: '/mcp',
    });
    const httpServer = (app as unknown as { _httpServer: http.Server })._httpServer;
    if (!httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.once('listening', () => resolve());
        httpServer.once('error', reject);
      });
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
    trace.disable();
    if (previousOAuth === undefined) delete process.env.QASE_OAUTH_ENABLED;
    else process.env.QASE_OAUTH_ENABLED = previousOAuth;
  }, 30000);

  it('records one tools/call span per tool call', async () => {
    exporter.reset();
    await client.callTool({ name: 'qase_tool_help', arguments: { tool: 'qase_tool_help' } });
    const spans = exporter.getFinishedSpans().filter((s) => s.name === 'tools/call qase_tool_help');
    expect(spans).toHaveLength(1);
  });
});

describe('default resource attributes', () => {
  it('names the service qase-mcp-server and carries the version', () => {
    expect(defaultResourceAttributes({})).toMatchObject({ 'service.name': 'qase-mcp-server' });
    expect(defaultResourceAttributes({})['service.version']).toBeTruthy();
  });

  it('leaves the name to OTEL_SERVICE_NAME', () => {
    expect(defaultResourceAttributes({ OTEL_SERVICE_NAME: 'x' })).not.toHaveProperty(
      'service.name',
    );
  });

  it('leaves the name to OTEL_RESOURCE_ATTRIBUTES', () => {
    const env = { OTEL_RESOURCE_ATTRIBUTES: 'k8s.pod.name=a,service.name=y' };
    expect(defaultResourceAttributes(env)).not.toHaveProperty('service.name');
  });
});

describe('health and metrics filter', () => {
  it('skips /health and /metrics, with or without a query', () => {
    expect(isUntracedPath('/health')).toBe(true);
    expect(isUntracedPath('/health?x=1')).toBe(true);
    expect(isUntracedPath('/metrics')).toBe(true);
  });

  it('traces everything else', () => {
    expect(isUntracedPath('/mcp')).toBe(false);
    expect(isUntracedPath('/healthz')).toBe(false);
    expect(isUntracedPath(undefined)).toBe(false);
  });
});

describe('startTracing failure', () => {
  it('continues without tracing when setup fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      startTracing('not a url', { OTEL_TRACES_EXPORTER: 'console' }),
    ).resolves.toBeUndefined();
    expect(error.mock.calls.flat().join(' ')).toContain('[otel] tracing failed to start');
    error.mockRestore();
  });
});
