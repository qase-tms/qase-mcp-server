/**
 * Rejects a request that claims a protocol revision this server does not
 * serve, on every message of a stdio connection rather than only the first.
 *
 * Why this exists. On the 2026-07-28 era every request carries its revision
 * in a `_meta` envelope (`io.modelcontextprotocol/protocolVersion`), and a
 * request naming a revision the server does not support must be answered with
 * -32022 (UnsupportedProtocolVersion), with `data.supported` (what to retry
 * with) and `data.requested` (what was asked for). The SDK's `serveStdio`
 * does that for the opening exchange only. Once a valid modern request has
 * pinned the connection, it hands every later message straight to the pinned
 * instance, and the instance checks the envelope's shape but not the revision
 * it names. So a request claiming `2099-01-01` on a pinned connection is
 * served as if it said `2026-07-28`. The HTTP entry has no such gap: it
 * classifies every request on its own.
 *
 * This wrapper sits between the stdio wire and `serveStdio` and gives the
 * pinned connection the answer the opening exchange already gives. It only
 * looks at requests that carry an envelope claim:
 *
 * - No claim at all (every 2025-era message, including `initialize`): passed
 *   through. The 2025 era negotiates its version in `initialize`, so a legacy
 *   client is never refused here.
 * - A claim naming a supported modern revision: passed through.
 * - A claim naming anything else: answered here with -32022, never delivered.
 *
 * Notifications are passed through: they have no response to carry the error.
 */

import { PROTOCOL_VERSION_META_KEY, ProtocolErrorCode } from '@modelcontextprotocol/server';
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/server';

/**
 * The modern revisions this server serves, which is what `server/discover`
 * names and what the SDK lists in its own -32022 on the opening exchange.
 * The SDK keeps its list internal, so it is repeated here; a test compares the
 * two, so an SDK upgrade that adds a revision fails the build instead of
 * leaving this list behind.
 */
export const SUPPORTED_MODERN_PROTOCOL_VERSIONS: readonly string[] = ['2026-07-28'];

/** The revision a request's envelope claims: a string, `'unknown'` for a non-string claim, or `undefined` for no claim. */
function claimedVersion(message: JSONRPCMessage): string | undefined {
  if (!('method' in message) || !('id' in message)) return undefined;
  const params = (message as { params?: unknown }).params;
  if (params === null || typeof params !== 'object') return undefined;
  const meta = (params as { _meta?: unknown })._meta;
  if (meta === null || typeof meta !== 'object' || !(PROTOCOL_VERSION_META_KEY in meta)) {
    return undefined;
  }
  const value = (meta as Record<string, unknown>)[PROTOCOL_VERSION_META_KEY];
  return typeof value === 'string' ? value : 'unknown';
}

/**
 * Wrap a transport so that a request claiming an unsupported revision is
 * answered with -32022 and never reaches whatever reads `onmessage`.
 */
export function guardProtocolVersion(
  inner: Transport,
  supported: readonly string[] = SUPPORTED_MODERN_PROTOCOL_VERSIONS,
): Transport {
  const guarded: Transport = {
    start: () => inner.start(),
    send: (message, options) => inner.send(message, options),
    close: () => inner.close(),
  };

  inner.onmessage = (message, extra) => {
    const requested = claimedVersion(message);
    if (requested === undefined || supported.includes(requested)) {
      guarded.onmessage?.(message, extra);
      return;
    }
    const id = (message as { id: string | number }).id;
    inner
      .send({
        jsonrpc: '2.0',
        id,
        error: {
          code: ProtocolErrorCode.UnsupportedProtocolVersion,
          message: `Unsupported protocol version: ${requested}`,
          data: { supported: [...supported], requested },
        },
      })
      .catch((error: unknown) =>
        guarded.onerror?.(error instanceof Error ? error : new Error(String(error))),
      );
  };
  inner.onerror = (error) => guarded.onerror?.(error);
  inner.onclose = () => guarded.onclose?.();

  return guarded;
}
