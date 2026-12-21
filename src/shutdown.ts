import type http from 'node:http';
import { trace } from '@opentelemetry/api';

const DEFAULT_TIMEOUT_MS = 10_000;

export function httpServerOf(app: unknown): http.Server {
  return (app as { _httpServer: http.Server })._httpServer;
}

export function closeHttpServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeIdleConnections();
  });
}

// Only the global API is used, so this works without the SDK packages
// installed: with no SDK registered the delegate is a no-op without shutdown().
export async function flushTracing(): Promise<void> {
  const provider = trace.getTracerProvider() as {
    getDelegate?: () => { shutdown?: () => Promise<void> };
  };
  const delegate = provider.getDelegate?.() ?? (provider as { shutdown?: () => Promise<void> });
  if (typeof delegate.shutdown === 'function') {
    await delegate.shutdown();
  }
}

export interface ShutdownOptions {
  close: () => Promise<void> | void;
  exit: (code: number) => void;
  flush?: () => Promise<void>;
  timeoutMs?: number;
}

export async function shutdown(options: ShutdownOptions): Promise<void> {
  const { close, exit, flush = flushTracing, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  try {
    const outcome = await Promise.race([
      (async () => {
        await close();
        await flush();
        return 'done' as const;
      })(),
      timedOut,
    ]);
    if (outcome === 'timeout') {
      console.error(`[shutdown] not finished after ${timeoutMs} ms`);
    }
    exit(outcome === 'done' ? 0 : 1);
  } catch (error) {
    console.error('[shutdown] failed:', error);
    exit(1);
  } finally {
    clearTimeout(timer);
  }
}

export function installShutdownHandlers(close: ShutdownOptions['close']): void {
  let started = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (started) return;
      started = true;
      void shutdown({ close, exit: (code) => process.exit(code) });
    });
  }
}
