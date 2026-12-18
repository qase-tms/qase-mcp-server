import { register } from 'node:module';
import { VERSION } from './version.js';

type Env = Record<string, string | undefined>;

const SHUTDOWN_TIMEOUT_MS = 5000;

export function isTracingEnabled(env: Env = process.env): boolean {
  return Boolean(env.OTEL_TRACES_EXPORTER) && env.OTEL_SDK_DISABLED?.toLowerCase() !== 'true';
}

// Started from instrumentation.ts, loaded with `node --import ./build/instrumentation.js`, before the app. The
// guard keeps the public npm/stdio package silent: NodeSDK would otherwise
// default to an OTLP exporter. Everything here goes to stderr, because stdout
// is the MCP stdio protocol.
export async function startTracing(hookParentUrl: string, env: Env = process.env): Promise<void> {
  if (!isTracingEnabled(env)) {
    return;
  }
  try {
    const { createAddHookMessageChannel } = await import('import-in-the-middle');
    const { NodeSDK } = await import('@opentelemetry/sdk-node');
    const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http');
    const { ExpressInstrumentation } = await import('@opentelemetry/instrumentation-express');
    const { IORedisInstrumentation } = await import('@opentelemetry/instrumentation-ioredis');
    const { resourceFromAttributes } = await import('@opentelemetry/resources');
    const { ATTR_SERVICE_VERSION } = await import('@opentelemetry/semantic-conventions');

    // The app is ESM and axios imports `http` through ESM, which
    // require-in-the-middle alone cannot patch; the loader hook must be
    // registered before the SDK starts and before the app modules load.
    const { registerOptions, waitForAllMessagesAcknowledged } = createAddHookMessageChannel();
    register('@opentelemetry/instrumentation/hook.mjs', hookParentUrl, registerOptions);

    const sdk = new NodeSDK({
      resource: resourceFromAttributes({ [ATTR_SERVICE_VERSION]: VERSION }),
      instrumentations: [
        new HttpInstrumentation({
          ignoreIncomingRequestHook: (request) =>
            request.url === '/health' ||
            request.url === '/metrics' ||
            request.url?.startsWith('/health?') === true ||
            request.url?.startsWith('/metrics?') === true,
        }),
        new ExpressInstrumentation(),
        new IORedisInstrumentation(),
      ],
    });
    sdk.start();
    await waitForAllMessagesAcknowledged();

    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      process.once(signal, () => {
        const timeout = new Promise<void>((resolve) =>
          setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref(),
        );
        void Promise.race([sdk.shutdown(), timeout])
          .catch((error: unknown) => console.error('[otel] shutdown failed:', error))
          .finally(() => {
            // Our listener replaced the default exit, and as PID 1 in a
            // container the default is ignored anyway; leave unless the app
            // installed its own handler, which then owns the exit.
            if (process.listenerCount(signal) === 0) {
              process.exit(0);
            }
          });
      });
    }
    console.error('[otel] tracing enabled');
  } catch (error) {
    console.error('[otel] tracing failed to start, continuing without it:', error);
  }
}
