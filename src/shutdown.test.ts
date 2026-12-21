import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { trace } from '@opentelemetry/api';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeHttpServer, flushTracing, httpServerOf, shutdown } from './shutdown.js';

afterEach(() => {
  trace.disable();
  jest.restoreAllMocks();
});

describe('shutdown', () => {
  it('exits 0 and skips the flush when no SDK is registered', async () => {
    const exit = jest.fn();
    await expect(flushTracing()).resolves.toBeUndefined();
    await shutdown({ close: async () => {}, exit });
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('exports pending spans before it exits', async () => {
    const exported: string[] = [];
    const exporter = {
      export: (spans: { name: string }[], done: (result: { code: number }) => void) => {
        exported.push(...spans.map((span) => span.name));
        done({ code: 0 });
      },
      shutdown: async () => {},
    };
    trace.setGlobalTracerProvider(
      new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter })] }),
    );
    trace.getTracer('t').startSpan('pending').end();
    expect(exported).toEqual([]);

    const exit = jest.fn((_code: number) => {
      expect(exported).toEqual(['pending']);
    });
    await shutdown({ close: async () => {}, exit });
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('closes the server before it flushes', async () => {
    const order: string[] = [];
    await shutdown({
      close: async () => void order.push('close'),
      flush: async () => void order.push('flush'),
      exit: () => void order.push('exit'),
    });
    expect(order).toEqual(['close', 'flush', 'exit']);
  });

  it('still flushes when close hangs, and exits 1', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const flush = jest.fn(async () => {});
    const exit = jest.fn();
    await shutdown({
      close: () => new Promise<void>(() => {}),
      flush,
      exit,
      timeoutMs: 200,
      closeTimeoutMs: 20,
    });
    expect(flush).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('exits 1 when the flush hangs past the time limit', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = jest.fn();
    await shutdown({
      close: async () => {},
      flush: () => new Promise<void>(() => {}),
      exit,
      timeoutMs: 20,
    });
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('still flushes when closing throws, and exits 1', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const flush = jest.fn(async () => {});
    const exit = jest.fn();
    await shutdown({
      close: async () => {
        throw new Error('boom');
      },
      flush,
      exit,
    });
    expect(flush).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });
});

describe('closeHttpServer', () => {
  it('closes a long-lived stream after the grace period', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': open\n\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const streamEnded = new Promise<void>((resolve) => {
      http.get({ port, host: '127.0.0.1' }, (res) => {
        res.resume();
        res.on('close', () => resolve());
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    await closeHttpServer(server, 50);
    await streamEnded;
    expect(server.listening).toBe(false);
  });
});

describe('httpServerOf', () => {
  it('returns the server the transport kept', () => {
    const server = http.createServer();
    expect(httpServerOf({ _httpServer: server })).toBe(server);
  });

  it('fails clearly when there is none', () => {
    expect(() => httpServerOf({})).toThrow(/did not expose its HTTP server/);
  });
});
