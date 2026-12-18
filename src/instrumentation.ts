import { startTracing } from './tracing.js';

await startTracing(import.meta.url);
