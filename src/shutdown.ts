import type http from 'node:http';
import { trace } from '@opentelemetry/api';

const DEFAULT_TIMEOUT_MS = 10_000;

const DEFAULT_CONNECTION_GRACE_MS = 3000;

// The transports keep the server `app.listen()` returned on the app; resolve it
// at startup so a missing one fails there and not during shutdown.
export function httpServerOf(app: unknown): http.Server {
  const server = (app as { _httpServer?: http.Server })._httpServer;
  if (!server) {
    throw new Error('Transport did not expose its HTTP server; cannot install shutdown handlers');
  }
  return server;
}

export function closeHttpServer(
  server: http.Server,
  graceMs: number = DEFAULT_CONNECTION_GRACE_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => server.closeAllConnections(), graceMs);
    server.close((error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    });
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
  closeTimeoutMs?: number;
}

// The flush always runs: close gets half the time limit (or less), and a hung
// or failed close only turns the exit code into 1.
export async function shutdown(options: ShutdownOptions): Promise<void> {
  const { close, exit, flush = flushTracing, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const closeTimeoutMs = options.closeTimeoutMs ?? Math.floor(timeoutMs / 2);
  const timers: ReturnType<typeof setTimeout>[] = [];
  const after = (ms: number) =>
    new Promise<'timeout'>((resolve) => {
      timers.push(setTimeout(() => resolve('timeout'), ms));
    });

  const run = async (): Promise<number> => {
    let failed = false;
    try {
      const closed = await Promise.race([Promise.resolve(close()), after(closeTimeoutMs)]);
      if (closed === 'timeout') {
        console.error(`[shutdown] close not finished after ${closeTimeoutMs} ms`);
        failed = true;
      }
    } catch (error) {
      console.error('[shutdown] close failed:', error);
      failed = true;
    }
    try {
      await flush();
    } catch (error) {
      console.error('[shutdown] flush failed:', error);
      failed = true;
    }
    return failed ? 1 : 0;
  };

  const code = await Promise.race([run(), after(timeoutMs).then(() => 1)]);
  if (code === 1) {
    console.error('[shutdown] finished with errors or hit the time limit');
  }
  timers.forEach(clearTimeout);
  exit(code);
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
