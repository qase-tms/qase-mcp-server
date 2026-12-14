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

const META_KEY = /^[A-Za-z_][\w./:-]{0,63}$/;

/** The `_meta` field names a call carried, never their values. */
export function metaKeys(meta: Record<string, unknown> | undefined): string[] {
  if (!meta) return [];
  return Object.keys(meta)
    .filter((k) => META_KEY.test(k))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_KEYS);
}

// Sent by every client or added by the proxies in front: they say nothing about the client.
const COMMON_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'accept-language',
  'cache-control',
  'connection',
  'content-length',
  'content-type',
  'forwarded',
  'host',
  'keep-alive',
  'last-event-id',
  'mcp-protocol-version',
  'origin',
  'pragma',
  'priority',
  'referer',
  'te',
  'traceparent',
  'tracestate',
  'user-agent',
  'via',
  'x-real-ip',
  'x-request-id',
  'x-scheme',
]);
const COMMON_PREFIXES = ['x-forwarded-', 'x-original-', 'x-amzn-', 'sec-', 'cf-'];
// Left out even by name, so the list can never point at a credential.
const SECRET_HEADER = /auth|cookie|token|key|secret|session|signature/;
const HEADER_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The HTTP header names a client sent beyond the usual ones, never their values. */
export function headerNames(headers: Record<string, unknown> | undefined): string[] {
  if (!headers) return [];
  return Object.keys(headers)
    .map((k) => k.toLowerCase())
    .filter(
      (k) =>
        HEADER_NAME.test(k) &&
        !COMMON_HEADERS.has(k) &&
        !COMMON_PREFIXES.some((p) => k.startsWith(p)) &&
        !SECRET_HEADER.test(k),
    )
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_KEYS);
}
