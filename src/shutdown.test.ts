import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { trace } from '@opentelemetry/api';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { flushTracing, shutdown } from './shutdown.js';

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

  it('exits 1 when closing throws', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = jest.fn();
    await shutdown({
      close: async () => {
        throw new Error('boom');
      },
      exit,
    });
    expect(exit).toHaveBeenCalledWith(1);
  });
});
