/**
 * A per-day pseudonym for the caller, written on every tool_call log line so a
 * day's sequence of calls can be read back and studied — which tools agents
 * reach for, in what order, and where they go after a failure. Keyed from the
 * shared request-state secret so every replica derives the same id; the UTC
 * date is part of the input, so one caller's days cannot be linked. Logs only,
 * never a metric label.
 */

import { createHmac, randomBytes } from 'node:crypto';

const ID_HEX = 12;
const MAX_KEYS = 20;

export function createUsageTrace(secret: string | Buffer): (digest: string, now?: Date) => string {
  const key = createHmac('sha256', secret).update('usage-trace').digest();
  return (digest, now = new Date()) =>
    createHmac('sha256', key)
      .update(`${now.toISOString().slice(0, 10)}\0${digest}`)
      .digest('hex')
      .slice(0, ID_HEX);
}

let processTrace: ((digest: string, now?: Date) => string) | undefined;

/** Without the shared secret each replica has its own key, and chains split by replica. */
export function usageTraceId(digest: string | undefined): string | undefined {
  if (!digest) return undefined;
  processTrace ??= createUsageTrace(process.env.QASE_MCP_REQUEST_STATE_KEY || randomBytes(32));
  return processTrace(digest);
}

/** The argument names a call was given, never their values. */
export function argumentKeys(args: Record<string, unknown> | undefined): string[] {
  if (!args) return [];
  return Object.keys(args)
    .filter((k) => /^[A-Za-z_][\w.-]{0,40}$/.test(k))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_KEYS);
}
